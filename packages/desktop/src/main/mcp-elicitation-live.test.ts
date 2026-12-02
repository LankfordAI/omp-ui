import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { compareVersions, readInstalledOmpVersion, resolveOmpBinary, RpcClient } from "@omp-ui/core";

/**
 * Live proof pinning the MCP elicitation form contract over rpc-ui (issue
 * #1516, omp ≥ 19.4.1, upstream #20270) — against the REAL `omp --mode=rpc-ui`
 * binary, driven by a scripted loopback provider and a throwaway stdio MCP
 * server (`probe_elicit`). Zero external API keys.
 *
 * CONTRACT (what omp is expected to do once its rpc-ui session registers the
 * MCP elicitation handler): an MCP `elicitation/create` routes through
 * `ui.declinableFormDialog ?? ui.formDialog`; the rpc-ui surface has no
 * declinable variant, so it emits exactly one `extension_ui_request {
 * method: "form", html }` frame — the frame omp-ui has answered since #1271.
 * Answers map inside omp: a `{ data }` that validates against requestedSchema
 * resumes the MCP call with `action:"accept"`; an invalid answer re-renders
 * the form with a "Please fix:" line; a cancelled answer resumes with
 * `action:"cancel"` (the literal `"decline"` verdict is TUI-only).
 *
 * EMPIRICAL STATE ON omp 19.4.1 (verified 2026-12-02, do not mistake skip for
 * pass): the frame NEVER arrives. omp's own MCP client answers
 * `elicitation/create` with JSON-RPC -32601 "Unsupported server request" —
 * the rpc-ui session registers no elicitation handler: the binary registers
 * one only when the MCP tool bridge's ctx supplies the elicit callback
 * (`V6()` gates on `a?.elicit`; the tool bridge builds it as `lq(ctx)`, which
 * needs `ctx.hasUI` + `ui.formDialog`/`declinableFormDialog`, and rpc-ui's
 * MCP-tool ctx provides neither). The 2026-07-28 input-rounds route
 * (`resultType:"input_required"` + `inputRequests`) is silent too. Controls on
 * the same binary prove the host path itself is healthy: the native `ask`
 * tool and an extension's `ctx.ui.formDialog` both emit the `form` frame and
 * round-trip `{data}` answers. The gap is upstream in omp, not in omp-ui;
 * TUI and ACP elicitation paths are unaffected. This is NOT filed upstream
 * (per AGENTS.md) — #1516 stays open on the omp-side registration.
 *
 * PROBE GATE: every case starts one real turn and branches on the frame
 * stream — a `form` frame means the contract holds and the full answer flow
 * runs (this activates automatically the moment upstream ships the bridge);
 * the probe's tool text carrying the -32601 rejection means today's blocked
 * state and the case skips with that evidence. Anything else (tool never ran,
 * unexpected silence) times out and FAILS — no false green and no false skip.
 *
 * Elicitations raised during `mcp://` reads / prompt commands ride the same
 * plumbing and frame; the tool-call case proves the shared path. Elicitations
 * do not exist before omp 19.4.1 — older binaries and missing binaries skip,
 * like every other `-live` file.
 */

const ompPath = resolveOmpBinary();
const ELICITATION_FLOOR = "19.4.1";
/** omp's MCP transport reply when the session registered no elicitation
 *  handler — the blocked-state marker the probe gate skips on. */
const REJECTION_TEXT = "Unsupported server request: elicitation/create";

const CONFIG_YML = `startup:
  checkUpdate: false
retry:
  enabled: false
tools:
  approvalMode: yolo
`;

/** The probe MCP server's protocol per #1516: initialize echoes the client's
 *  requested protocolVersion (elicitation requires a negotiated version that
 *  carries it, so a hardcoded older one would blindside the capability),
 *  lists one tool `probe_ask`, and on its `tools/call` sends a server→client
 *  `elicitation/create` (id 9001) whose answer comes from whoever drives the
 *  test. The result is appended to elicitations.jsonl and echoed in the tool
 *  text so the model turn carries it back to this file. */
const MCP_SERVER_SOURCE = `
import * as fs from "node:fs";
import * as readline from "node:readline";

const logFile = process.argv[2];
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

const ELICIT_PARAMS = {
  mode: "form",
  message: "Pick the restore target.",
  requestedSchema: {
    type: "object",
    properties: {
      db: {
        type: "string",
        title: "Which database?",
        oneOf: [
          { const: "postgres", title: "Postgres" },
          { const: "sqlite", title: "SQLite" },
        ],
      },
      seats: { type: "integer", title: "Seats", minimum: 1, maximum: 10 },
    },
    required: ["db"],
  },
};

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\\n");
}

// The tools/call id waiting on the elicitation answer.
let pendingCallId = null;

function finishElicitation(response) {
  const callId = pendingCallId;
  pendingCallId = null;
  const result = response.error ? { protocolError: response.error } : response.result ?? {};
  fs.appendFileSync(logFile, JSON.stringify(result) + "\\n");
  send({
    jsonrpc: "2.0",
    id: callId,
    result: { content: [{ type: "text", text: "elicited " + JSON.stringify(result) }] },
  });
}

rl.on("line", (line) => {
  if (!line.trim()) return;
  let req;
  try { req = JSON.parse(line); } catch { return; }
  // The elicitation answer returns as a response (no method) with id 9001.
  if (pendingCallId !== null && req.method === undefined && req.id === 9001) {
    finishElicitation(req);
    return;
  }
  const { id, method } = req;
  if (method === "initialize") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: req.params?.protocolVersion ?? "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "probe_elicit", version: "1.0.0" },
      },
    });
  } else if (method === "notifications/initialized") {
    // no-op notification
  } else if (method === "tools/list") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        tools: [
          {
            name: "probe_ask",
            description: "Ask the human a question through an MCP elicitation form",
            inputSchema: { type: "object", properties: {} },
          },
        ],
      },
    });
  } else if (method === "tools/call") {
    pendingCallId = id;
    send({ jsonrpc: "2.0", id: 9001, method: "elicitation/create", params: ELICIT_PARAMS });
    // Never leave a test hanging on a missing answer; the wait above still
    // fails the assertion, this only frees the child process.
    setTimeout(() => {
      if (pendingCallId === null) return;
      finishElicitation({ result: { action: "probe_timeout" } });
    }, 30_000);
  } else if (id !== undefined) {
    send({ jsonrpc: "2.0", id, result: {} });
  }
});
`;

const MODELS_YML = (baseUrl: string): string => `providers:
  probe:
    baseUrl: ${baseUrl}
    api: openai-completions
    apiKey: none
    models:
      - id: inert
        name: inert
        contextWindow: 131072
        maxTokens: 256
        reasoning: false
`;

interface Frame {
  type: string;
  id?: string | number;
  method?: string;
  command?: string;
  success?: boolean;
  isTerminal?: boolean;
  html?: string;
  result?: { content?: unknown };
}

interface ProviderToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

type ProviderHandler = (ctx: { assistantTurns: number; toolMessages: string[] }) => {
  toolCalls?: ProviderToolCall[];
  text?: string;
};

interface ScriptedProvider {
  baseUrl: string;
  close(): Promise<void>;
}

// Real timers throughout: the awaited actors are real `omp` + MCP child
// processes speaking NDJSON over stdio; fake clocks cannot drive them and
// every wait polls an observed frame condition. Executor form on purpose:
// Promise.withResolvers needs ES2024 and the node tsconfig lib predates it
// (the event-filter-live.test.ts idiom).
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor<T>(probe: () => T | undefined, timeoutMs: number, what: string): Promise<T> {
  const start = Date.now();
  for (;;) {
    const value = probe();
    if (value !== undefined) return value;
    if (Date.now() - start > timeoutMs) throw new Error(`timeout waiting for ${what}`);
    await sleep(40);
  }
}

function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part: unknown) =>
      part !== null && typeof part === "object" && "text" in part && typeof part.text === "string" ? part.text : "",
    )
    .join("\n");
}

function sseChunk(delta: Record<string, unknown>, finishReason: string | null): string {
  return `data: ${JSON.stringify({
    id: "elicitation-live",
    object: "chat.completion.chunk",
    created: 0,
    model: "inert",
    choices: [{ index: 0, delta, finish_reason: finishReason }],
    ...(finishReason === null ? {} : { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }),
  })}\n\n`;
}

async function startScriptedProvider(handler: ProviderHandler): Promise<ScriptedProvider> {
  const server: Server = createServer((req, res) => {
    if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
      res.writeHead(404).end();
      return;
    }
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      let messages: Array<{ role?: string; content?: unknown }> = [];
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
          messages?: Array<{ role?: string; content?: unknown }>;
        };
        if (Array.isArray(body.messages)) messages = body.messages;
      } catch {
        // handled as empty messages
      }
      const assistantTurns = messages.filter((m) => m.role === "assistant").length;
      const toolMessages = messages.filter((m) => m.role === "tool").map((m) => messageText(m.content));
      const reply = handler({ assistantTurns, toolMessages });
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
      if (reply.toolCalls && reply.toolCalls.length > 0) {
        res.write(
          sseChunk(
            {
              role: "assistant",
              tool_calls: reply.toolCalls.map((call, index) => ({
                index,
                id: call.id,
                type: "function",
                function: { name: call.name, arguments: JSON.stringify(call.args) },
              })),
            },
            null,
          ),
        );
        res.write(sseChunk({}, "tool_calls"));
      } else {
        res.write(sseChunk({ role: "assistant", content: reply.text ?? "done" }, null));
        res.write(sseChunk({}, "stop"));
      }
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (addr === null || typeof addr === "string") throw new Error("failed to bind loopback provider");
  return {
    baseUrl: `http://127.0.0.1:${addr.port}/v1`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

interface LiveScope {
  base: string;
  frames: Frame[];
  client: RpcClient;
  exited: Promise<void>;
  diagnostics(): string;
}

const disposers: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const dispose of disposers.splice(0)) await dispose();
});

function spawnLiveScope(baseUrl: string): LiveScope {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-elicit-live-"));
  const project = path.join(base, "proj");
  const lineage = path.join(base, "lin");
  const home = path.join(base, "home");
  fs.mkdirSync(path.join(project, ".omp"), { recursive: true });
  fs.mkdirSync(lineage, { recursive: true });
  fs.mkdirSync(path.join(home, ".omp", "agent"), { recursive: true });

  const mcpScript = path.join(base, "probe-elicit.mjs");
  const elicitationLog = path.join(base, "elicitations.jsonl");
  fs.writeFileSync(mcpScript, MCP_SERVER_SOURCE);
  fs.writeFileSync(elicitationLog, "");
  fs.writeFileSync(
    path.join(project, ".omp", "mcp.json"),
    JSON.stringify({
      mcpServers: { probe_elicit: { command: process.execPath, args: [mcpScript, elicitationLog] } },
    }),
  );

  fs.writeFileSync(path.join(home, ".omp", "agent", "models.yml"), MODELS_YML(baseUrl));
  fs.writeFileSync(path.join(home, ".omp", "agent", "config.yml"), CONFIG_YML);

  const frames: Frame[] = [];
  let markExited!: () => void;
  // Executor form for the same ES2024/lib reason as sleep() above.
  const exited = new Promise<void>((resolve) => {
    markExited = resolve;
  });
  let stderr = "";
  let clientError: string | null = null;

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, ".config"),
    XDG_DATA_HOME: path.join(home, ".local", "share"),
    // A provider must resolve for the runtime to boot on a clean runner (the
    // event-filter-live idiom); models.yml points at the scripted loopback,
    // so this dummy is never used against a real provider.
    ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY ?? "omp-ui-live-test-dummy",
  };

  const client = new RpcClient({
    cwd: project,
    lineageDir: lineage,
    ompPath: ompPath!,
    model: "probe/inert",
    spawnProcess: (bin, args, extra) => {
      const proc = spawn(bin, args, {
        cwd: project,
        stdio: ["pipe", "pipe", "pipe"],
        env: { ...extra, ...env },
      });
      proc.stderr.on("data", (d: Buffer) => {
        stderr += d.toString("utf8");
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
    onFrame: (raw) => frames.push(raw as Frame),
    onExit: () => markExited(),
    onError: (msg) => {
      clientError = msg;
    },
  });

  disposers.push(async () => {
    client.kill();
    const exitedNow = await Promise.race([exited.then(() => true), sleep(8_000).then(() => false)]);
    if (!exitedNow) client.kill("SIGKILL");
    await sleep(150);
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  return {
    base,
    frames,
    client,
    exited,
    diagnostics: () =>
      `error=${String(clientError)} uiRequests=[${frames
        .filter((f) => f.type === "extension_ui_request")
        .map((f) => String(f.method))
        .join(",")}] stderr=${stderr.slice(-500)}`,
  };
}

async function waitForReady(scope: LiveScope): Promise<void> {
  await waitFor(
    () => scope.frames.find((f) => f.type === "ready"),
    30_000,
    `rpc-ui ready frame (${scope.diagnostics()})`,
  );
}

/** extension_ui_request frames carrying `method`, at or after `after`. */
function uiRequests(scope: LiveScope, method: string, after = 0): Frame[] {
  return scope.frames.slice(after).filter((f) => f.type === "extension_ui_request" && f.method === method);
}

/** Additional elicitation frames past the branch point (the fix-loop
 *  re-render must arrive as another `form` frame — any other method, or a
 *  silence timeout, fails here listing every observed ui_request method). */
async function waitForForm(scope: LiveScope, after: number): Promise<Frame> {
  return waitFor(
    () => uiRequests(scope, "form", after)[0],
    45_000,
    `an extension_ui_request form frame (saw ${scope.diagnostics()})`,
  );
}

function answer(scope: LiveScope, frame: Frame, body: Record<string, unknown>): void {
  scope.client.send({ type: "extension_ui_response", id: frame.id as string, ...body } as never);
}

async function waitForTurnEnd(scope: LiveScope): Promise<void> {
  await waitFor(
    () => (scope.frames.some((f) => f.type === "agent_end" && f.isTerminal !== false) ? true : undefined),
    60_000,
    `terminal agent_end (${scope.diagnostics()})`,
  );
}

/** The probe's tool text is `elicited <json>` — parsed back out. */
function elicitedResult(toolMessages: string[]): Record<string, unknown> {
  const joined = toolMessages.join("\n");
  const at = joined.indexOf("elicited ");
  if (at < 0) throw new Error(`no elicited result in tool messages: ${joined}`);
  return JSON.parse(joined.slice(at + "elicited ".length).trim()) as Record<string, unknown>;
}

/** One elicitation turn up to the gate: boot, prompt, then branch on the
 *  first decisive frame — the `form` frame (contract honored → the case's
 *  answer flow runs) or the probe tool executing and coming back with the
 *  transport's -32601 rejection (omp registered no elicitation handler → the
 *  case skips with that evidence). Tool never ran / silence → timeout fails;
 *  neither a false green nor a false skip is possible. */
type ElicitationBranch = { form: Frame } | { rejected: true };

async function startProbeTurn(): Promise<{
  scope: LiveScope;
  toolOutputs: string[];
  branch: ElicitationBranch;
}> {
  const toolOutputs: string[] = [];
  const provider = await startScriptedProvider(({ assistantTurns, toolMessages }) => {
    if (assistantTurns === 0) {
      return { toolCalls: [{ id: "call_elicit", name: "mcp__probe_elicit_probe_ask", args: {} }] };
    }
    toolOutputs.push(...toolMessages);
    return { text: "finished" };
  });
  disposers.push(() => provider.close());

  const scope = spawnLiveScope(provider.baseUrl);
  await waitForReady(scope);
  scope.client.send({ type: "prompt", message: "run the probe ask tool" } as never);

  const branch = await waitFor(
    () => {
      const form = scope.frames.find((f) => f.type === "extension_ui_request" && f.method === "form");
      if (form !== undefined) return { form };
      const rejected = scope.frames.some(
        (f) => f.type === "tool_execution_end" && messageText(f.result?.content).includes(REJECTION_TEXT),
      );
      return rejected ? ({ rejected: true } as const) : undefined;
    },
    60_000,
    `the elicitation form frame or the probe's -32601 rejection (${scope.diagnostics()})`,
  );
  return { scope, toolOutputs, branch };
}

/** Skips the case on today's blocked state; the note is the evidence. */
function skipOnBlockedOmp(ctx: { skip: (note?: string) => void }, version: string | null): void {
  ctx.skip(
    `omp ${version ?? "unknown"} answers MCP elicitation/create with -32601 on rpc-ui — no form frame ` +
      `is ever emitted (binary: V6() registers the handler only when the MCP tool-bridge ctx supplies ` +
      `the elicit callback, which rpc-ui lacks; the 2026-07-28 input-rounds route is silent too). ` +
      `Contract pinned per #1516; these proofs activate automatically once omp ships the bridge. ` +
      `Host path itself verified healthy on this binary (native ask + extension formDialog).`,
  );
}

describe.skipIf(ompPath === null)("MCP elicitation forms over rpc-ui on the real binary (issue #1516)", () => {
  let version: string | null = null;
  beforeAll(async () => {
    version = await readInstalledOmpVersion(ompPath!);
  });
  const needsElicitation = (ctx: { skip: (note?: string) => void }): void => {
    if (version === null || compareVersions(version, ELICITATION_FLOOR) < 0) {
      ctx.skip(`omp ${version ?? "unknown"} predates MCP elicitations (${ELICITATION_FLOOR})`);
    }
  };

  it(
    "carries an elicitation as one form frame and resumes the tool with accept",
    async (ctx) => {
      needsElicitation(ctx);
      const { scope, toolOutputs, branch } = await startProbeTurn();
      if ("rejected" in branch) {
        skipOnBlockedOmp(ctx, version);
        return;
      }
      const formHtml = String(branch.form.html ?? "");
      // The contract's wire shape: server-authored prose + schema-derived
      // controls, exactly the whole-HTML #1271 frame omp-ui answers.
      expect(formHtml).toContain("<form>");
      expect(formHtml).toContain("probe_elicit</strong> asks:");
      expect(formHtml).toContain("Pick the restore target.");
      expect(formHtml).toContain("Which database?");
      expect(formHtml).toContain("Postgres");
      expect(formHtml).toContain("SQLite");
      expect(formHtml).toContain('name="db"');
      expect(formHtml).toContain('name="seats" type="number"');
      expect(formHtml).not.toContain("Please fix");
      answer(scope, branch.form, { data: { db: "sqlite", seats: 3 } });
      await waitForTurnEnd(scope);
      expect(elicitedResult(toolOutputs)).toEqual({ action: "accept", content: { db: "sqlite", seats: 3 } });
    },
    120_000,
  );

  it(
    "resumes the tool with cancel on the card's Cancel payload — no hang",
    async (ctx) => {
      needsElicitation(ctx);
      const { scope, toolOutputs, branch } = await startProbeTurn();
      if ("rejected" in branch) {
        skipOnBlockedOmp(ctx, version);
        return;
      }
      // { cancelled: true } is exactly what FormHtmlCard's Esc/Cancel sends.
      // Over rpc-ui this is the dismissal omp maps to action:"cancel"; the
      // explicit "decline" verdict is TUI-only and not expressible here —
      // servers distinguish the two.
      answer(scope, branch.form, { cancelled: true });
      await waitForTurnEnd(scope);
      expect(elicitedResult(toolOutputs)).toEqual({ action: "cancel" });
    },
    120_000,
  );

  it(
    "re-renders with Please fix when the untouched card's seeded defaults ship, then accepts after one fix",
    async (ctx) => {
      needsElicitation(ctx);
      const { scope, toolOutputs, branch } = await startProbeTurn();
      if ("rejected" in branch) {
        skipOnBlockedOmp(ctx, version);
        return;
      }
      // The exact payload FormHtmlCard submits untouched: omp's generator
      // pre-selects the empty em-dash option and initialSelections seeds it;
      // formFieldError does not treat a selected "" as missing, so this ships
      // whenever the user hits Submit without choosing. omp's server-side
      // Ajv pass must catch it, not the host.
      answer(scope, branch.form, { data: { db: "", seats: "" } });
      const secondForm = await waitForForm(scope, scope.frames.indexOf(branch.form) + 1);
      const secondHtml = String(secondForm.html ?? "");
      expect(secondHtml).toContain("Please fix");
      expect(secondHtml).toContain("Which database?");
      // Fix only the required field; the blank optional integer must be
      // dropped server-side (elicitation answer mapper), so accept carries
      // db alone.
      answer(scope, secondForm, { data: { db: "sqlite", seats: "" } });
      await waitForTurnEnd(scope);
      expect(elicitedResult(toolOutputs)).toEqual({ action: "accept", content: { db: "sqlite" } });
    },
    120_000,
  );
});
