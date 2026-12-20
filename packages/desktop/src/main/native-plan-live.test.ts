import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn } from "node:child_process";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  NATIVE_PLAN_MIN_OMP,
  RpcClient,
  compareVersions,
  parseNativePlanApproval,
  readInstalledOmpVersion,
  resolveOmpBinary,
} from "@omp-ui/core";

/**
 * Live proof of omp's native RPC plan mode (issue #1837, ADR-0111) against
 * the REAL `omp --mode=rpc-ui`: `/plan on|off` prompts flip
 * `get_state.planModeEnabled`. A hermetic HOME with an inert model keeps
 * every turn away from a real provider; plan approval requires a model turn,
 * so the approval wire shape is pinned by the core parser unit tests.
 * Skips below 19.8.3 (CI pins 19.8.2 until the floor rises).
 */

const ompPath = resolveOmpBinary();

const MODELS_YML = `providers:
  planprobe:
    baseUrl: http://127.0.0.1:9/v1
    api: openai-completions
    apiKey: none
    models:
      - id: inert
        name: inert
        contextWindow: 4096
        maxTokens: 128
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
  success?: boolean;
  data?: Record<string, unknown>;
}

interface Scope {
  base: string;
  frames: Frame[];
  client: RpcClient;
  exited: Promise<void>;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

function spawnScope(): Scope {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-native-plan-live-"));
  const home = path.join(base, "home");
  fs.mkdirSync(path.join(home, ".omp", "agent"), { recursive: true });
  fs.writeFileSync(path.join(home, ".omp", "agent", "models.yml"), MODELS_YML);
  fs.writeFileSync(path.join(home, ".omp", "agent", "config.yml"), CONFIG_YML);
  const project = path.join(base, "proj");
  const lineage = path.join(base, "lin");
  fs.mkdirSync(lineage, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  const frames: Frame[] = [];
  let markExited!: () => void;
  const exited = new Promise<void>((resolve) => {
    markExited = resolve;
  });
  const client = new RpcClient({
    cwd: project,
    lineageDir: lineage,
    ompPath: ompPath!,
    model: "planprobe/inert",
    spawnProcess: (bin, args, extra) => {
      const proc = spawn(bin, args, {
        stdio: ["pipe", "pipe", "pipe"],
        env: {
          ...extra,
          HOME: home,
          XDG_CONFIG_HOME: path.join(home, ".config"),
          XDG_DATA_HOME: path.join(home, ".local", "share"),
        },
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
  return { base, frames, client, exited };
}

async function killScope(scope: Scope): Promise<void> {
  scope.client.kill();
  const exitedNow = await Promise.race([
    scope.exited.then(() => true),
    sleep(8_000).then(() => false),
  ]);
  if (!exitedNow) scope.client.kill("SIGKILL");
  await sleep(150);
  fs.rmSync(scope.base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

let sequence = 0;
async function request(scope: Scope, command: Record<string, unknown>): Promise<Frame> {
  sequence += 1;
  const id = `native-plan-live-${sequence}`;
  scope.client.send({ ...command, id } as never);
  return waitFor(
    () => scope.frames.find((f) => f.type === "response" && f.id === id),
    30_000,
    `the response to ${JSON.stringify(command)}`,
  );
}

async function planModeEnabled(scope: Scope): Promise<boolean> {
  const state = await request(scope, { type: "get_state" });
  expect(state.success).toBe(true);
  return state.data?.planModeEnabled === true;
}

let scope: Scope | null = null;
afterEach(async () => {
  if (scope !== null) {
    await killScope(scope);
    scope = null;
  }
});

describe.skipIf(ompPath === null)("omp native RPC plan mode on the real runtime", () => {
  let version: string | null = null;
  beforeAll(async () => {
    version = await readInstalledOmpVersion(ompPath!);
  });
  const needsNativePlan = (ctx: { skip: (note?: string) => void }): void => {
    if (version === null || compareVersions(version, NATIVE_PLAN_MIN_OMP) < 0) {
      ctx.skip(`omp ${version ?? "unknown"} predates native RPC plan mode (${NATIVE_PLAN_MIN_OMP})`);
    }
  };

  it("flips get_state.planModeEnabled via /plan on and /plan off", async (ctx) => {
    needsNativePlan(ctx);
    scope = spawnScope();
    await waitFor(
      () => (scope!.frames.some((f) => f.type === "ready" || f.type === "response") ? true : undefined),
      60_000,
      "omp ready",
    );
    expect(await planModeEnabled(scope)).toBe(false);
    await request(scope, { type: "prompt", message: "/plan on" });
    expect(await planModeEnabled(scope)).toBe(true);
    await request(scope, { type: "prompt", message: "/plan off" });
    expect(await planModeEnabled(scope)).toBe(false);
  }, 180_000);

  it("parses the native approval wire shape omp 19.8.3 emits", (ctx) => {
    needsNativePlan(ctx);
    const review = parseNativePlanApproval({
      type: "extension_ui_request",
      id: "approval-1",
      method: "select",
      approval: true,
      title: 'Approve plan "Live probe" and start implementation?\n## Plan\nDo it',
      options: ["Approve and execute", "Refine plan"],
      planFilePath: "/tmp/session-1/local/live-probe-plan.md",
    });
    expect(review).toMatchObject({
      title: "Live probe",
      planFilePath: "local://live-probe-plan.md",
      planAbsPath: "/tmp/session-1/local/live-probe-plan.md",
      native: true,
    });
  });
});