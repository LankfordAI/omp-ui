import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { RpcClient, readInstalledOmpVersion, resolveOmpBinary, writeContextBreakdownExtension } from "@omp-ui/core";
import { CONTEXT_BREAKDOWN_COMMAND, CONTEXT_BREAKDOWN_STATUS_KEY, parseContextBreakdown } from "@omp-ui/core/context-breakdown";

/**
 * Live drift guard for the context-breakdown bridge (issue #1611) against the
 * REAL `omp --mode=rpc-ui` binary — the same skip-when-no-binary discipline
 * as limits-live.test.ts. Real timers throughout: the awaited actor is an OS
 * process, and every wait polls an observed frame, never a guessed duration.
 *
 * The scope's models.yml points `bdprobe/inert` at port 9 (discard) with an
 * isolated HOME, so no provider is reached. What the test proves is the
 * integration surface the renderer depends on — omp loads the generated
 * extension without a startup error, the slash command dispatches (the runner
 * hands the handler a context carrying both `ui` and the breakdown reader),
 * and the bridge publishes a parseable snapshot over
 * `omp-ui:contextBreakdown`. Whether that snapshot is `available:true` with
 * categories (omp ≥ 19.4.7) or an `available:false` reason (an older binary
 * without `ctx.getContextBreakdown`) depends on the installed version; both
 * are honest outcomes the HUD renders correctly.
 */

const ompPath = resolveOmpBinary();

const MODELS_YML = `providers:
  bdprobe:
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
  statusKey?: string;
  statusText?: string;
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

async function spawnScope(): Promise<Scope> {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-breakdown-live-"));
  const project = path.join(base, "proj");
  const lineage = path.join(base, "lin");
  const home = path.join(base, "home");
  fs.mkdirSync(path.join(home, ".omp", "agent"), { recursive: true });
  fs.mkdirSync(lineage, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(home, ".omp", "agent", "models.yml"), MODELS_YML);
  fs.writeFileSync(path.join(home, ".omp", "agent", "config.yml"), CONFIG_YML);
  const frames: Frame[] = [];
  let markExited!: () => void;
  const exited = new Promise<void>((resolve) => {
    markExited = resolve;
  });
  const env = {
    ...process.env,
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, ".config"),
    XDG_DATA_HOME: path.join(home, ".local", "share"),
  };
  const client = new RpcClient({
    cwd: project,
    lineageDir: lineage,
    ompPath: ompPath!,
    model: "bdprobe/inert",
    extensions: [writeContextBreakdownExtension(lineage, await readInstalledOmpVersion(ompPath!))],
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
  return { base, frames, client, exited };
}

async function kill(scope: Scope): Promise<void> {
  scope.client.kill();
  await Promise.race([scope.exited, sleep(5_000)]);
  fs.rmSync(scope.base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

const disposers: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const dispose of disposers.splice(0)) await dispose();
});

describe.skipIf(!ompPath)("context-breakdown bridge live (real omp)", () => {
  it("loads the extension, dispatches the command, and publishes a parseable snapshot", { timeout: 180_000 }, async () => {
    const scope = await spawnScope();
    disposers.push(() => kill(scope));
    await waitFor(
      () => (scope.frames.some((f) => f.type === "response") ? true : undefined),
      60_000,
      "the first rpc response",
    );
    const from = scope.frames.length;
    scope.client.send({ type: "prompt", message: `/${CONTEXT_BREAKDOWN_COMMAND}` } as never);
    const frame = await waitFor(
      () =>
        scope.frames.find(
          (f, i) => i >= from && f.type === "extension_ui_request" && f.statusKey === CONTEXT_BREAKDOWN_STATUS_KEY,
        ),
      30_000,
      "an omp-ui:contextBreakdown setStatus frame",
    );
    const view = parseContextBreakdown(frame.statusText);
    expect(view, `unparseable snapshot: ${frame.statusText}`).not.toBeNull();
    // The inert probe model never sends a reply, so no server-measured anchor
    // exists: the bridge must not claim occupancySource "server" (issue #1900).
    expect(view!.occupancySource, `unexpected source in ${frame.statusText}`).not.toBe("server");
    if (view!.available) {
      // omp ≥ 19.4.7: the coarse split with a usable window.
      expect(Array.isArray(view!.categories)).toBe(true);
      expect(typeof view!.usedTokens).toBe("number");
      expect(typeof view!.fetchedAtMs).toBe("number");
    } else {
      expect(typeof view!.unavailable).toBe("string");
    }
  });
});
