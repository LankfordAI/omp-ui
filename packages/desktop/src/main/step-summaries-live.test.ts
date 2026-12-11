import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { RpcClient, resolveOmpBinary, writeStepSummariesExtension } from "@omp-ui/core";
import {
  STEP_SUMMARIES_COMMAND,
  STEP_SUMMARIES_STATUS_KEY,
  STEP_SUMMARY_USAGE_PURPOSE,
  parseStepSummariesSnapshot,
  type StepSummariesSnapshot,
} from "@omp-ui/core/step-summaries";

/**
 * Live proof for the step-summaries bridge (issue #1689) against the REAL
 * `omp --mode=rpc-ui` binary (v19.4.11+), with a scripted loopback provider
 * so no real provider is ever billed.
 */

const ompPath = resolveOmpBinary();

const MODELS_YML = (baseUrl: string): string => `providers:
  stepprobe:
    baseUrl: ${baseUrl}
    api: openai-completions
    apiKey: none
    models:
      - id: inert
        name: inert
        contextWindow: 131072
        maxTokens: 512
        reasoning: false
`;

const CONFIG_YML = (stepSummaries: boolean): string => `startup:
  checkUpdate: false
retry:
  enabled: false
tools:
  approvalMode: yolo
modelRoles:
  default: stepprobe/inert
  tiny: stepprobe/inert
display:
  stepSummaries: ${stepSummaries ? "true" : "false"}
`;

const CAPTION_REPLY = "Ran echo probe and verified stdout output";

interface Frame {
  type: string;
  id?: string;
  success?: boolean;
  method?: string;
  statusKey?: string;
  statusText?: string;
}

interface Scope {
  base: string;
  lineage: string;
  frames: Frame[];
  client: RpcClient;
  exited: Promise<void>;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function pollUntil<T>(probe: () => T | undefined, timeoutMs: number, what: string): Promise<T> {
  const start = Date.now();
  for (;;) {
    const value = probe();
    if (value !== undefined) return value;
    if (Date.now() - start > timeoutMs) throw new Error(`timeout waiting for ${what}`);
    await sleep(25);
  }
}

const chunk = (index: number, delta: Record<string, unknown>, finishReason: string | null): string =>
  `data: ${JSON.stringify({
    id: `stepprobe-${index}`,
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model: "inert",
    choices: [{ index: 0, delta, finish_reason: finishReason }],
    ...(finishReason === null ? {} : { usage: { prompt_tokens: 15, completion_tokens: 6, total_tokens: 21 } }),
  })}\n\n`;

interface ScriptedProvider {
  baseUrl: string;
  captionRequests(): number;
  totalRequests(): number;
  close(): Promise<void>;
}

async function scriptedProvider(): Promise<ScriptedProvider> {
  let reqCount = 0;
  let captionCount = 0;
  let mainTurnStage = 0;

  const server = createServer((request, response) => {
    if (request.method !== "POST" || request.url !== "/v1/chat/completions") {
      response.writeHead(404).end();
      return;
    }
    let body = "";
    request.on("data", (piece) => {
      body += piece;
    });
    request.on("end", () => {
      const index = reqCount++;
      response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });

      // Detect the step-summary side request by its system prompt.
      if (body.includes("coding-agent step") || body.includes("plain-English caption")) {
        captionCount += 1;
        response.end(
          chunk(index, { role: "assistant", content: CAPTION_REPLY }, null) +
            chunk(index, {}, "stop") +
            "data: [DONE]\n\n",
        );
        return;
      }

      if (mainTurnStage === 0) {
        mainTurnStage += 1;
        // Emit one bash tool call
        response.end(
          chunk(
            index,
            {
              role: "assistant",
              content: null,
              tool_calls: [
                {
                  index: 0,
                  id: "call_step_1",
                  type: "function",
                  function: { name: "bash", arguments: JSON.stringify({ command: "echo step-ok" }) },
                },
              ],
            },
            null,
          ) +
            chunk(index, {}, "tool_calls") +
            "data: [DONE]\n\n",
        );
        return;
      }

      // Final reply after tool result
      mainTurnStage += 1;
      response.end(
        chunk(index, { role: "assistant", content: "Done." }, null) +
          chunk(index, {}, "stop") +
          "data: [DONE]\n\n",
      );
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  if (addr === null || typeof addr === "string") throw new Error("unexpected address");
  return {
    baseUrl: `http://127.0.0.1:${addr.port}/v1`,
    captionRequests: () => captionCount,
    totalRequests: () => reqCount,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function spawnProbe(
  omp: string,
  base: string,
  lineage: string,
  resumeSessionId?: string,
): Scope {
  const home = path.join(base, "home");
  const project = path.join(base, "proj");
  fs.mkdirSync(project, { recursive: true });
  const extPath = writeStepSummariesExtension(lineage);
  const frames: Frame[] = [];
  let markExited!: () => void;
  const exited = new Promise<void>((resolve) => {
    markExited = resolve;
  });
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, ".config"),
    XDG_DATA_HOME: path.join(home, ".local", "share"),
  };
  const client = new RpcClient({
    cwd: project,
    lineageDir: lineage,
    ompPath: omp,
    model: "stepprobe/inert",
    resumeSessionId,
    extensions: [extPath],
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
  return { base, lineage, frames, client, exited };
}

function latestSnapshot(frames: Frame[]): StepSummariesSnapshot | undefined {
  for (let i = frames.length - 1; i >= 0; i--) {
    const f = frames[i]!;
    if (
      f.type === "extension_ui_request" &&
      f.method === "setStatus" &&
      f.statusKey === STEP_SUMMARIES_STATUS_KEY
    ) {
      const parsed = parseStepSummariesSnapshot(f.statusText);
      if (parsed !== null) return parsed;
    }
  }
  return undefined;
}

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

describe.skipIf(ompPath === null)("step-summaries live proof (#1689)", () => {
  it("captions tool-calling steps when enabled, journals model_usage, and replays on resume without re-billing", async () => {
    const provider = await scriptedProvider();
    cleanups.push(() => provider.close());

    const base = fs.mkdtempSync(path.join(os.tmpdir(), "omp-step-live-on-"));
    cleanups.push(() => fs.rmSync(base, { recursive: true, force: true }));
    const home = path.join(base, "home");
    const agentDir = path.join(home, ".omp", "agent");
    const lineage = path.join(base, "lineage");
    fs.mkdirSync(agentDir, { recursive: true });
    fs.mkdirSync(lineage, { recursive: true });
    fs.writeFileSync(path.join(agentDir, "models.yml"), MODELS_YML(provider.baseUrl));
    fs.writeFileSync(path.join(agentDir, "config.yml"), CONFIG_YML(true));

    const scope1 = spawnProbe(ompPath!, base, lineage);
    cleanups.push(async () => {
      scope1.client.kill();
      await scope1.exited;
    });

    await pollUntil(() => scope1.frames.find((f) => f.type === "ready"), 15_000, "ready");
    scope1.client.send({ type: "prompt", message: `/${STEP_SUMMARIES_COMMAND}` });

    const armed = await pollUntil(() => latestSnapshot(scope1.frames), 15_000, "arm snapshot");
    expect(armed.available).toBe(true);
    expect(armed.enabled).toBe(true);

    // Run a tool-calling turn.
    scope1.client.send({ type: "prompt", message: "Run echo" });
    await pollUntil(() => scope1.frames.find((f) => f.type === "agent_end"), 20_000, "agent_end");

    const captioned = await pollUntil(
      () => {
        const snap = latestSnapshot(scope1.frames);
        return snap && Object.keys(snap.captions).length > 0 ? snap : undefined;
      },
      15_000,
      "step summary caption publish",
    );
    expect(Object.values(captioned.captions)).toContain(CAPTION_REPLY);
    expect(provider.captionRequests()).toBe(1);

    // Verify model_usage entry landed in the session .jsonl
    const jsonlFiles = fs.readdirSync(lineage).filter((f) => f.endsWith(".jsonl"));
    expect(jsonlFiles.length).toBeGreaterThanOrEqual(1);
    const journalText = jsonlFiles
      .map((f) => fs.readFileSync(path.join(lineage, f), "utf8"))
      .join("\n");
    expect(journalText).toContain(`"purpose":"${STEP_SUMMARY_USAGE_PURPOSE}"`);

    // Shut down process 1 and resume in a fresh process: replay must restore caption with 0 new caption calls.
    scope1.client.kill();
    await scope1.exited;

    const captionCountBeforeResume = provider.captionRequests();
    const scope2 = spawnProbe(ompPath!, base, lineage, captioned.sessionId ?? undefined);
    cleanups.push(async () => {
      scope2.client.kill();
      await scope2.exited;
    });

    await pollUntil(() => scope2.frames.find((f) => f.type === "ready"), 15_000, "resume ready");
    scope2.client.send({ type: "prompt", message: `/${STEP_SUMMARIES_COMMAND}` });
    const replayed = await pollUntil(() => latestSnapshot(scope2.frames), 15_000, "replayed snapshot");
    expect(replayed.available).toBe(true);
    expect(replayed.enabled).toBe(true);
    expect(Object.values(replayed.captions)).toContain(CAPTION_REPLY);
    expect(provider.captionRequests()).toBe(captionCountBeforeResume);
  }, 60_000);

  it("bills zero caption requests and writes no journal entries when display.stepSummaries is false", async () => {
    const provider = await scriptedProvider();
    cleanups.push(() => provider.close());

    const base = fs.mkdtempSync(path.join(os.tmpdir(), "omp-step-live-off-"));
    cleanups.push(() => fs.rmSync(base, { recursive: true, force: true }));
    const home = path.join(base, "home");
    const agentDir = path.join(home, ".omp", "agent");
    const lineage = path.join(base, "lineage");
    fs.mkdirSync(agentDir, { recursive: true });
    fs.mkdirSync(lineage, { recursive: true });
    fs.writeFileSync(path.join(agentDir, "models.yml"), MODELS_YML(provider.baseUrl));
    fs.writeFileSync(path.join(agentDir, "config.yml"), CONFIG_YML(false));

    const scope = spawnProbe(ompPath!, base, lineage);
    cleanups.push(async () => {
      scope.client.kill();
      await scope.exited;
    });

    await pollUntil(() => scope.frames.find((f) => f.type === "ready"), 15_000, "ready");
    scope.client.send({ type: "prompt", message: `/${STEP_SUMMARIES_COMMAND}` });

    const armed = await pollUntil(() => latestSnapshot(scope.frames), 15_000, "arm snapshot");
    expect(armed.enabled).toBe(false);

    scope.client.send({ type: "prompt", message: "Run echo" });
    await pollUntil(() => scope.frames.find((f) => f.type === "agent_end"), 20_000, "agent_end");
    await sleep(300);

    expect(provider.captionRequests()).toBe(0);
    const jsonlFiles = fs.readdirSync(lineage).filter((f) => f.endsWith(".jsonl"));
    const journalText = jsonlFiles
      .map((f) => fs.readFileSync(path.join(lineage, f), "utf8"))
      .join("\n");
    expect(journalText).not.toContain(`"purpose":"${STEP_SUMMARY_USAGE_PURPOSE}"`);
  }, 60_000);
});
