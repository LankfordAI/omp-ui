import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn } from "node:child_process";
import { createServer, type ServerResponse } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import {
  RpcClient,
  resolveOmpBinary,
  setHostToolsCommand,
  writeFleetWakeExtension,
  type SwarmWakeCard,
} from "@omp-ui/core";
import {
  FLEET_WAKE_STATUS_KEY,
  SWARM_WAKE_CUSTOM_TYPE,
  swarmWakeArmMessage,
  swarmWakeCommandId,
} from "@omp-ui/core/fleet-wake";

/**
 * Live real-OMP integration proof for experimental /swarm (ADR-0103):
 * 1. Mid-session `set_host_tools` swap registers `omp-ui_swarm`, `omp-ui_swarm_post`,
 *    and `omp-ui_swarm_read` (essential) so the model receives them on the very next turn.
 * 2. Idle swarm wake delivers an `omp-ui:swarm-wake` custom message and starts a turn.
 * 3. Streaming swarm wake queues as a follow-up and runs after the current completion ends.
 * 4. Dormant resume delivers a fresh swarm wake and deduplicates an already-delivered
 *    `wakeId` across the branch via `setStatus` acknowledgement without duplicating it.
 */

const ompPath = resolveOmpBinary();

const MODELS_YML = `providers:
  swarmprobe:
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
  method?: string;
  success?: boolean;
  data?: { sessionId?: string; isStreaming?: boolean };
  statusKey?: string;
  statusText?: string;
  message?: {
    role?: string;
    customType?: string;
    display?: boolean;
    content?: unknown;
    details?: unknown;
  };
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

interface CapturedRequest {
  body: Record<string, unknown>;
  response: ServerResponse;
}

interface ControlledProvider {
  baseUrl: string;
  requests: CapturedRequest[];
  complete(index: number): void;
  close(): Promise<void>;
}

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

function makeDirs(providerBaseUrl: string): Dirs {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-swarmwake-"));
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
  return dirs;
}

async function controlledProvider(): Promise<ControlledProvider> {
  const requests: CapturedRequest[] = [];
  const chunk = (index: number, delta: { role?: string; content?: string }, finishReason: "stop" | null) =>
    `data: ${JSON.stringify({
      id: `swarmprobe-${index}`,
      object: "chat.completion.chunk",
      created: 0,
      model: "inert",
      choices: [{ index: 0, delta, finish_reason: finishReason }],
      ...(finishReason === "stop" ? { usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } } : {}),
    })}\n\n`;

  const server = createServer((request, response) => {
    if (request.method !== "POST" || request.url !== "/v1/chat/completions") {
      response.writeHead(404).end();
      return;
    }
    const chunks: Buffer[] = [];
    request.on("data", (c: Buffer) => chunks.push(c));
    request.on("end", () => {
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
      } catch {
        // leave empty
      }
      const index = requests.length;
      requests.push({ body, response });
      response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
      response.write(chunk(index, { role: "assistant", content: "ok" }, null));
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no loopback provider port");
  return {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    requests,
    complete(index: number) {
      const entry = requests[index];
      if (!entry || entry.response.writableEnded) throw new Error(`no held request ${index}`);
      entry.response.end(chunk(index, {}, "stop") + "data: [DONE]\n\n");
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

function spawnScope(
  dirs: Dirs,
  options: { initialCommands?: object[]; resumeSessionId?: string } = {},
): Scope {
  const frames: Frame[] = [];
  const { promise: exited, resolve: markExited } = Promise.withResolvers<void>();
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: dirs.home,
    XDG_CONFIG_HOME: path.join(dirs.home, ".config"),
    XDG_DATA_HOME: path.join(dirs.home, ".local", "share"),
  };
  delete env.PI_CODING_AGENT_DIR;

  const client = new RpcClient({
    cwd: dirs.project,
    lineageDir: dirs.lineage,
    ompPath: ompPath!,
    model: "swarmprobe/inert",
    ...(options.resumeSessionId !== undefined ? { resumeSessionId: options.resumeSessionId } : {}),
    extensions: [writeFleetWakeExtension(dirs.lineage)],
    initialCommands: options.initialCommands ?? [],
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

let reqSeq = 0;
async function sendReq(scope: Scope, command: Record<string, unknown>): Promise<Frame> {
  const id = `swarm-live-${++reqSeq}`;
  scope.client.send({ ...command, id } as never);
  return waitFor(
    () => scope.frames.find((f) => f.type === "response" && f.id === id),
    25_000,
    `response to ${String(command.type)}`,
  );
}

async function stopScope(scope: Scope): Promise<void> {
  scope.client.kill();
  const exitedNow = await Promise.race([scope.exited.then(() => true), sleep(8_000).then(() => false)]);
  if (!exitedNow) scope.client.kill("SIGKILL");
  await sleep(150);
}

function swarmCard(wakeId: string, fromSeq: number, toSeq: number): SwarmWakeCard {
  return {
    wakeId,
    swarmId: "sw-live-1",
    swarmTitle: "Live Swarm Probe",
    memberId: "m-coord",
    handle: "coordinator",
    fromSeq,
    toSeq,
    postCount: toSeq - fromSeq + 1,
    kind: "mention",
  };
}

const armSwarmWake = (wakeId: string, fromSeq: number, toSeq: number, text: string) => ({
  type: "prompt" as const,
  id: swarmWakeCommandId(wakeId),
  message: swarmWakeArmMessage(text, swarmCard(wakeId, fromSeq, toSeq)),
});

function swarmWakeEnds(scope: Scope, fromIndex = 0): Frame[] {
  return scope.frames.slice(fromIndex).filter(
    (f) =>
      f.type === "message_end" &&
      f.message?.role === "custom" &&
      f.message.customType === SWARM_WAKE_CUSTOM_TYPE,
  );
}

function extractToolNames(reqBody: Record<string, unknown>): string[] {
  const tools = reqBody.tools;
  if (!Array.isArray(tools)) return [];
  const names: string[] = [];
  for (const t of tools) {
    if (typeof t === "object" && t !== null && "function" in t) {
      const fn = (t as { function?: { name?: unknown } }).function;
      if (typeof fn?.name === "string") names.push(fn.name);
    }
  }
  return names;
}

describe.skipIf(ompPath === null)("swarm wake + mid-session set_host_tools live proof", () => {
  const cleanupDirs: string[] = [];
  const scopes: Scope[] = [];
  let provider: ControlledProvider | null = null;

  afterEach(async () => {
    for (const scope of scopes.splice(0)) await stopScope(scope);
    if (provider !== null) {
      await provider.close();
      provider = null;
    }
    for (const dir of cleanupDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it(
    "registers coordinator swarm tools mid-session, delivers idle + streaming follow-up + dormant resume wakes, and dedupes wakeId across restart",
    async () => {
      provider = await controlledProvider();
      const dirs = makeDirs(provider.baseUrl);
      cleanupDirs.push(dirs.base);

      // Start with swarmRole: "none" (zero swarm tools initially)
      const baseHostOpts = {
        vault: false,
        sessions: false,
        fleet: false,
        device: false,
        theme: false,
        issues: false,
        artifacts: false,
        routines: false,
      };
      const initialToolsCmd = setHostToolsCommand({ ...baseHostOpts, swarmRole: "none" }, "init-tools-none");
      const scope1 = spawnScope(dirs, { initialCommands: [initialToolsCmd] });
      scopes.push(scope1);

      await waitFor(() => scope1.frames.find((f) => f.type === "ready"), 30_000, "ready");
      await waitFor(
        () => scope1.frames.find((f) => f.type === "response" && f.id === "init-tools-none"),
        20_000,
        "initial set_host_tools ack",
      );

      // Mid-session upgrade to swarmRole: "coordinator"
      const upgradeResp = await sendReq(
        scope1,
        setHostToolsCommand({ ...baseHostOpts, swarmRole: "coordinator" }, "upgrade-swarm") as Record<string, unknown>,
      );
      expect(upgradeResp.success).toBe(true);

      // 1. Idle swarm wake -> starts turn 0, model receives omp-ui_swarm + post + read
      scope1.client.send(armSwarmWake("swarm.sw1.coord.2", 1, 2, "Board #2 from @parser") as never);
      await waitFor(() => (provider!.requests.length >= 1 ? true : undefined), 25_000, "idle wake model request");
      const turn0Tools = extractToolNames(provider.requests[0]!.body);
      expect(turn0Tools).toContain("omp-ui_swarm");
      expect(turn0Tools).toContain("omp-ui_swarm_post");
      expect(turn0Tools).toContain("omp-ui_swarm_read");
      await waitFor(() => (swarmWakeEnds(scope1).length >= 1 ? true : undefined), 15_000, "idle wake message_end");

      // 2. Streaming follow-up wake while turn 0 is still held open
      scope1.client.send(armSwarmWake("swarm.sw1.coord.3", 3, 3, "Board #3 from @verifier") as never);
      await sleep(300);
      // Must NOT start a second model request until turn 0 finishes
      expect(provider.requests.length).toBe(1);

      provider.complete(0);
      await waitFor(() => (provider!.requests.length >= 2 ? true : undefined), 25_000, "follow-up wake request");
      await waitFor(() => (swarmWakeEnds(scope1).length >= 2 ? true : undefined), 15_000, "follow-up wake message_end");
      provider.complete(1);

      // Wait for turn 1 to settle and grab sessionId
      const stateResp = await sendReq(scope1, { type: "get_state" });
      const sessionId = stateResp.data?.sessionId;
      expect(typeof sessionId).toBe("string");

      await stopScope(scope1);
      scopes.pop();

      // 3. Dormant resume: re-arm ALREADY delivered wake (deduped via setStatus) + deliver a NEW wake #4
      const scope2 = spawnScope(dirs, {
        resumeSessionId: sessionId!,
        initialCommands: [
          setHostToolsCommand({ ...baseHostOpts, swarmRole: "coordinator" }, "resume-tools"),
          armSwarmWake("swarm.sw1.coord.2", 1, 2, "Duplicate board #2"),
          armSwarmWake("swarm.sw1.coord.4", 4, 4, "Board #4 after resume"),
        ],
      });
      scopes.push(scope2);

      await waitFor(() => scope2.frames.find((f) => f.type === "ready"), 30_000, "resume ready");
      // Duplicate wake acknowledged via setStatus without starting an extra model turn
      const dedupeAck = await waitFor(
        () =>
          scope2.frames.find(
            (f) =>
              f.type === "extension_ui_request" &&
              f.method === "setStatus" &&
              f.statusKey === FLEET_WAKE_STATUS_KEY &&
              typeof f.statusText === "string" &&
              f.statusText.includes("swarm.sw1.coord.2"),
          ),
        25_000,
        "branch-wide wakeId dedupe ack",
      );
      expect(dedupeAck).toBeDefined();

      // Fresh wake #4 lands as turn 2
      await waitFor(() => (provider!.requests.length >= 3 ? true : undefined), 25_000, "resume fresh wake request");
      const resumedWakes = swarmWakeEnds(scope2);
      expect(resumedWakes).toHaveLength(1);
      expect((resumedWakes[0]!.message?.details as { wakeId?: string })?.wakeId).toBe("swarm.sw1.coord.4");
      provider.complete(2);
    },
    90_000,
  );
});
