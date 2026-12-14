import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn } from "node:child_process";
import { createServer, type ServerResponse } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import {
  RpcClient,
  browserPaneStandingGuidance,
  formatStandingGuidanceBlock,
  knowledgeVaultGuidance,
  openUiGuidance,
  projectScopeGuidance,
  resolveOmpBinary,
  standingGuidanceSetMessage,
  writeStandingGuidanceExtension,
  type StandingGuidanceSections,
} from "@omp-ui/core";

/**
 * Live proof for the consolidated standing-guidance bridge (#1655, ADR-0108)
 * against the REAL `omp --mode=rpc-ui` binary.
 *
 * Because `before_agent_start` appends to `event.systemPrompt` per turn rather
 * than persisting hidden custom messages into the transcript, this suite
 * captures the real HTTP JSON body omp sends to a local loopback
 * OpenAI-compatible `/v1/chat/completions` SSE server and inspects both the
 * wire system prompt and `get_messages`:
 *
 * 1. System-prompt delivery & zero transcript clutter: both turns carry the
 *    user's `.omp/APPEND_SYSTEM.md` sentinel AND all four standing guidance
 *    sections in canonical order, byte-identical across turns, with zero
 *    `custom` messages in `get_messages` and zero warning toasts / RPC errors.
 * 2. Compaction & resume survival: a resumed session after a compaction
 *    boundary receives exactly one copy of the standing block on the wire
 *    without duplicating or adding custom messages.
 * 3. Steering turn carries the block: a `steer` message queued mid-turn still
 *    receives the identical standing block on the wire.
 * 4. No redundant tool-command catalog notice on omp >= 19.4.9 when
 *    `before_agent_start` returns an appended `systemPrompt` array.
 */

const ompPath = resolveOmpBinary();

const MODELS_YML = `providers:
  guidanceprobe:
    baseUrl: http://127.0.0.1:9/v1
    api: openai-completions
    apiKey: none
    models:
      - id: inert
        name: inert
        contextWindow: 131072
        maxTokens: 128
        reasoning: false
`;

const CONFIG_YML = `startup:
  checkUpdate: false
retry:
  enabled: false
`;

interface Frame {
  type: string;
  id?: string;
  command?: string;
  method?: string;
  success?: boolean;
  data?: {
    messages?: SessionMessage[];
    sessionId?: string;
  };
}

interface SessionMessage {
  role: string;
  customType?: string;
  content?: unknown;
  display?: boolean;
}

interface WireMessage {
  role?: string;
  content?: string | Array<{ type?: string; text?: string }>;
}

interface WireRequest {
  body: {
    messages?: WireMessage[];
  };
  response: ServerResponse;
}

interface Dirs {
  base: string;
  project: string;
  lineage: string;
  home: string;
}

interface Scope {
  dirs: Dirs;
  frames: Frame[];
  client: RpcClient;
  exited: Promise<void>;
}

interface CaptureProvider {
  baseUrl: string;
  requests: WireRequest[];
  complete(index: number, reply?: string): void;
  close(): Promise<void>;
}

// Real timers throughout: the awaited actor is a real OS `omp` process speaking
// NDJSON and loopback HTTP, which no fake clock can advance.
function sleep(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  return promise;
}

async function waitFor<T>(probe: () => T | undefined, timeoutMs: number, what: string): Promise<T> {
  const start = Date.now();
  for (;;) {
    const value = probe();
    if (value !== undefined) return value;
    if (Date.now() - start > timeoutMs) throw new Error(`timeout waiting for ${what}`);
    await sleep(25);
  }
}

/** Local OpenAI-compatible SSE server that captures full request JSON bodies and holds responses until released. */
async function captureProvider(options: { autoComplete?: boolean } = {}): Promise<CaptureProvider> {
  const requests: WireRequest[] = [];
  const chunk = (index: number, delta: { role?: string; content?: string }, finishReason: "stop" | null) =>
    `data: ${JSON.stringify({
      id: `guidanceprobe-${index}`,
      object: "chat.completion.chunk",
      created: 0,
      model: "inert",
      choices: [{ index: 0, delta, finish_reason: finishReason }],
      ...(finishReason === "stop" ? { usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } } : {}),
    })}\n\n`;

  const complete = (index: number, reply = "ok"): void => {
    const entry = requests[index];
    if (entry === undefined || entry.response.writableEnded) {
      throw new Error(`no held request ${index}`);
    }
    entry.response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
    entry.response.write(chunk(index, { role: "assistant", content: reply }, null));
    entry.response.end(chunk(index, {}, "stop") + "data: [DONE]\n\n");
  };

  const server = createServer((request, response) => {
    if (request.method !== "POST" || request.url !== "/v1/chat/completions") {
      response.writeHead(404).end();
      return;
    }
    const chunks: Buffer[] = [];
    request.on("data", (buf: Buffer) => chunks.push(buf));
    request.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const body = JSON.parse(raw) as WireRequest["body"];
      const index = requests.length;
      requests.push({ body, response });
      if (options.autoComplete) {
        complete(index, `reply-${index}`);
      } else {
        response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
        response.write(chunk(index, { role: "assistant", content: `held-${index}` }, null));
      }
    });
  });

  const listening = Promise.withResolvers<void>();
  server.once("error", listening.reject);
  server.listen(0, "127.0.0.1", listening.resolve);
  await listening.promise;
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no loopback provider port");

  return {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    requests,
    complete: (index, reply = "ok") => {
      const entry = requests[index];
      if (entry === undefined || entry.response.writableEnded) {
        throw new Error(`no held request ${index}`);
      }
      if (!entry.response.headersSent) {
        complete(index, reply);
      } else {
        entry.response.end(chunk(index, {}, "stop") + "data: [DONE]\n\n");
      }
    },
    close: () => {
      const closed = Promise.withResolvers<void>();
      server.closeAllConnections();
      server.close((error) => (error ? closed.reject(error) : closed.resolve()));
      return closed.promise;
    },
  };
}

function wireMessageText(message: WireMessage): string {
  if (typeof message.content === "string") return message.content;
  if (Array.isArray(message.content)) {
    return message.content.map((part) => (typeof part.text === "string" ? part.text : "")).join("\n");
  }
  return "";
}

function systemPromptFromRequest(req: WireRequest): string {
  return (req.body.messages ?? [])
    .filter((m) => m.role === "system" || m.role === "developer")
    .map(wireMessageText)
    .join("\n\n");
}

function nonSystemWireTexts(req: WireRequest): string[] {
  return (req.body.messages ?? [])
    .filter((m) => m.role !== "system" && m.role !== "developer")
    .map(wireMessageText);
}

function makeDirs(providerBaseUrl: string, projectFiles: Record<string, string> = {}): Dirs {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-standing-live-"));
  const dirs = {
    base,
    project: path.join(base, "proj"),
    lineage: path.join(base, "lin"),
    home: path.join(base, "home"),
  };
  fs.mkdirSync(path.join(dirs.home, ".omp", "agent"), { recursive: true });
  fs.mkdirSync(dirs.lineage, { recursive: true });
  fs.mkdirSync(dirs.project, { recursive: true });
  fs.writeFileSync(
    path.join(dirs.home, ".omp", "agent", "models.yml"),
    MODELS_YML.replace("http://127.0.0.1:9/v1", providerBaseUrl),
  );
  fs.writeFileSync(path.join(dirs.home, ".omp", "agent", "config.yml"), CONFIG_YML);
  for (const [rel, content] of Object.entries(projectFiles)) {
    const abs = path.join(dirs.project, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }
  return dirs;
}

function sampleSections(projectDir: string): StandingGuidanceSections {
  return {
    projectScope: projectScopeGuidance({
      kind: "project",
      projectName: "standing-probe",
      projectCwd: projectDir,
      checkoutPath: projectDir,
      role: "no-dispatch",
      fences: {
        agentDir: "/tmp/agent",
        userData: "/tmp/user-data",
        sessionsRoot: "/tmp/sessions",
        archiveRoot: "/tmp/archive",
      },
    }),
    knowledgeVault: knowledgeVaultGuidance({
      write: { vault: "ProbeVault", both: false },
      dayWriteUp: true,
      voice: "user",
    })!,
    browserPane: browserPaneStandingGuidance({ renderHtml: true, renderUi: true }),
    openUi: openUiGuidance("project"),
  };
}

function spawnScope(
  dirs: Dirs,
  options: {
    sections: StandingGuidanceSections;
    resumeSessionId?: string;
  },
): Scope {
  const frames: Frame[] = [];
  const { promise: exited, resolve: markExited } = Promise.withResolvers<void>();
  const env = {
    ...process.env,
    HOME: dirs.home,
    XDG_CONFIG_HOME: path.join(dirs.home, ".config"),
    XDG_DATA_HOME: path.join(dirs.home, ".local", "share"),
  };
  const client = new RpcClient({
    cwd: dirs.project,
    lineageDir: dirs.lineage,
    ompPath: ompPath!,
    model: "guidanceprobe/inert",
    ...(options.resumeSessionId !== undefined ? { resumeSessionId: options.resumeSessionId } : {}),
    extensions: [writeStandingGuidanceExtension(dirs.lineage)],
    initialCommands: [
      {
        type: "prompt",
        id: "standing-arm",
        message: standingGuidanceSetMessage(options.sections),
      },
    ],
    spawnProcess: (bin, args, extra) => {
      const proc = spawn(bin, args, {
        stdio: ["pipe", "pipe", "pipe"],
        env: { ...extra, ...env },
      });
      return {
        stdin: proc.stdin,
        stdout: proc.stdout,
        stderr: proc.stderr,
        kill: (signal) => void proc.kill(signal),
        onExit: (cb) => proc.on("exit", (code) => cb(code)),
        onSpawnError: (cb) => proc.on("error", cb),
      };
    },
    onFrame: (frame) => frames.push(frame as Frame),
    onExit: () => markExited(),
    onError: () => {},
  });
  return { dirs, frames, client, exited };
}

async function stopScope(scope: Scope): Promise<void> {
  scope.client.kill();
  const exitedNow = await Promise.race([
    scope.exited.then(() => true),
    sleep(8_000).then(() => false),
  ]);
  if (!exitedNow) scope.client.kill("SIGKILL");
  await sleep(150);
  fs.rmSync(scope.dirs.base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

function agentEndCount(scope: Scope): number {
  return scope.frames.filter((f) => f.type === "agent_end").length;
}

function expectQuietSession(scope: Scope): void {
  expect(scope.frames.filter((f) => f.type === "omp_ui_error")).toEqual([]);
  expect(scope.frames.filter((f) => f.type === "extension_ui_request" && f.method === "notify")).toEqual([]);
}

describe.skipIf(ompPath === null)("standing guidance via before_agent_start on the real runtime (#1655)", () => {
  const scopes: Scope[] = [];
  const providers: CaptureProvider[] = [];

  afterEach(async () => {
    for (const scope of scopes.splice(0)) await stopScope(scope);
    for (const provider of providers.splice(0)) await provider.close();
  });

  it(
    "delivers all four sections in canonical order alongside APPEND_SYSTEM.md, byte-identical across turns, with zero custom messages or spurious catalog notices",
    { timeout: 120_000 },
    async () => {
      const provider = await captureProvider({ autoComplete: true });
      providers.push(provider);
      const dirs = makeDirs(provider.baseUrl, {
        ".omp/APPEND_SYSTEM.md": "APPENDSYS-SENTINEL-1655\n",
      });
      const sections = sampleSections(dirs.project);
      const expectedBlock = formatStandingGuidanceBlock(sections)!;

      const scope = spawnScope(dirs, { sections });
      scopes.push(scope);

      await waitFor(
        () => scope.frames.find((f) => f.type === "response" && f.id === "standing-arm"),
        30_000,
        "standing guidance arm response",
      );

      // Turn 1
      scope.client.send({ type: "prompt", id: "turn-1", message: "first ping" } as never);
      await waitFor(() => (agentEndCount(scope) >= 1 ? true : undefined), 30_000, "turn 1 completion");

      // Turn 2
      scope.client.send({ type: "prompt", id: "turn-2", message: "second ping" } as never);
      await waitFor(() => (agentEndCount(scope) >= 2 ? true : undefined), 30_000, "turn 2 completion");

      expect(provider.requests.length).toBeGreaterThanOrEqual(2);
      const sys1 = systemPromptFromRequest(provider.requests[0]!);
      const sys2 = systemPromptFromRequest(provider.requests[1]!);

      // Both user's APPEND_SYSTEM.md and all four standing sections in canonical order.
      expect(sys1).toContain("APPENDSYS-SENTINEL-1655");
      expect(sys1).toContain(expectedBlock);
      const idxScope = sys1.indexOf("omp-ui project scope.");
      const idxVault = sys1.indexOf('Obsidian vault "ProbeVault"');
      const idxPane = sys1.indexOf("[omp-ui browser pane]");
      const idxOpenUi = sys1.indexOf("omp-ui OpenUI guidance.");
      expect(idxScope).toBeGreaterThan(-1);
      expect(idxVault).toBeGreaterThan(idxScope);
      expect(idxPane).toBeGreaterThan(idxVault);
      expect(idxOpenUi).toBeGreaterThan(idxPane);

      // Compact standing block (#1656): all four pointers fit comfortably under 2.2 KB (down from ~8 KB).
      expect(expectedBlock.length).toBeLessThan(2_200);
      // Prompt cache stability: byte-identical system prompt across turns.
      expect(sys2).toBe(sys1);

      // No spurious tool-command catalog re-delivery notice on omp >= 19.4.9.
      const turn1UserTexts = nonSystemWireTexts(provider.requests[0]!).join("\n");
      expect(turn1UserTexts).not.toMatch(/tool[- ]command/i);

      // Zero custom messages in transcript history.
      scope.client.send({ type: "get_messages", id: "msgs" } as never);
      const messages = await waitFor(
        () => scope.frames.find((f) => f.type === "response" && f.id === "msgs")?.data?.messages,
        15_000,
        "get_messages response",
      );
      expect(messages.filter((m) => m.role === "custom")).toEqual([]);
      expectQuietSession(scope);
    },
  );

  it(
    "survives compaction and --resume without re-sending or duplicating standing guidance",
    { timeout: 120_000 },
    async () => {
      const provider = await captureProvider({ autoComplete: true });
      providers.push(provider);
      const dirs = makeDirs(provider.baseUrl);
      const sessionId = "019faa64-fdcd-7000-acfd-0123456789c1";
      const now = "2026-12-09T00:00:00.000Z";
      const seeded = [
        JSON.stringify({ type: "session", version: 3, id: sessionId, timestamp: now, cwd: dirs.project }),
        JSON.stringify({
          type: "message",
          id: "u1a2b3c4",
          parentId: null,
          timestamp: now,
          message: { role: "user", content: [{ type: "text", text: "prior question" }], timestamp: 1 },
        }),
        JSON.stringify({
          type: "compaction",
          id: "c1d2e3f4",
          parentId: "u1a2b3c4",
          timestamp: now,
          summary: "Earlier conversation summary.",
          firstKeptEntryId: "u1a2b3c4",
          tokensBefore: 1000,
        }),
      ].join("\n") + "\n";
      fs.writeFileSync(path.join(dirs.lineage, `2026-12-09T00-00-00-000Z_${sessionId}.jsonl`), seeded, "utf8");

      const sections = sampleSections(dirs.project);
      const expectedBlock = formatStandingGuidanceBlock(sections)!;

      const scope = spawnScope(dirs, { sections, resumeSessionId: sessionId });
      scopes.push(scope);

      await waitFor(
        () => scope.frames.find((f) => f.type === "response" && f.id === "standing-arm"),
        30_000,
        "resumed standing guidance arm response",
      );

      scope.client.send({ type: "prompt", id: "post-compact", message: "after compaction" } as never);
      await waitFor(() => (agentEndCount(scope) >= 1 ? true : undefined), 30_000, "post-compaction turn completion");

      const sys = systemPromptFromRequest(provider.requests[0]!);
      // Appears exactly once in the system prompt.
      expect(sys.split(expectedBlock)).toHaveLength(2);

      scope.client.send({ type: "get_messages", id: "msgs-compact" } as never);
      const messages = await waitFor(
        () => scope.frames.find((f) => f.type === "response" && f.id === "msgs-compact")?.data?.messages,
        15_000,
        "post-compaction get_messages response",
      );
      expect(messages.filter((m) => m.role === "custom")).toEqual([]);
      expectQuietSession(scope);
    },
  );

  it(
    "keeps the identical standing block on a steered turn",
    { timeout: 120_000 },
    async () => {
      const provider = await captureProvider({ autoComplete: false });
      providers.push(provider);
      const dirs = makeDirs(provider.baseUrl);
      const sections = sampleSections(dirs.project);
      const expectedBlock = formatStandingGuidanceBlock(sections)!;

      const scope = spawnScope(dirs, { sections });
      scopes.push(scope);

      await waitFor(
        () => scope.frames.find((f) => f.type === "response" && f.id === "standing-arm"),
        30_000,
        "standing guidance arm response",
      );

      // Start turn 1 and hold its SSE stream open while queueing a steer message.
      scope.client.send({ type: "prompt", id: "turn-held", message: "first turn" } as never);
      await waitFor(() => (provider.requests.length >= 1 ? true : undefined), 30_000, "first held model request");

      scope.client.send({ type: "steer", id: "steer-msg", message: "steered follow-up" } as never);
      await waitFor(
        () => scope.frames.find((f) => f.type === "response" && f.id === "steer-msg"),
        15_000,
        "steer ack",
      );

      // Release turn 1 so omp immediately issues the steered request.
      provider.complete(0);
      await waitFor(() => (provider.requests.length >= 2 ? true : undefined), 30_000, "steered model request");
      provider.complete(1);
      await waitFor(() => (agentEndCount(scope) >= 1 ? true : undefined), 30_000, "steered turn completion");

      const sys1 = systemPromptFromRequest(provider.requests[0]!);
      const sys2 = systemPromptFromRequest(provider.requests[1]!);
      expect(sys1).toContain(expectedBlock);
      expect(sys2).toBe(sys1);
      expectQuietSession(scope);
    },
  );
});
