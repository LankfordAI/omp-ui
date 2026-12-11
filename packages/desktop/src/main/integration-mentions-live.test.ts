import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import {
  RpcClient,
  readInstalledOmpVersion,
  resolveOmpBinary,
  writeCapabilitiesExtension,
} from "@omp-ui/core";
import { compareVersions } from "@omp-ui/core/semver";
import {
  CAPABILITIES_STATUS_KEY,
  capabilitiesMessage,
  parseCapabilitySnapshot,
  type CapabilitySnapshot,
} from "@omp-ui/core/capabilities";
import { writeInertLiveModel } from "./test/live-model";

/**
 * Runtime proof for composer integration mentions (issue #1720) against the
 * REAL `omp --mode=rpc-ui` binary (v19.5.0+):
 *
 * 1. The capabilities bridge snapshot publishes a valid `mcpResources` section
 *    under the live runtime.
 * 2. Sending a prompt containing `help://eval/computer` (with `computer.enabled:
 *    false` in config) triggers omp 19.5.0's `#authorizeMentions()` and emits
 *    the session notice `"Computer use enabled for this session."` (or
 *    `"Computer use is unavailable in this session."` if eval is absent — never
 *    silent). With default tools enabled, omp emits `"Computer use enabled for
 *    this session."`.
 */

const ompPath = resolveOmpBinary();

interface Frame {
  type: string;
  level?: string;
  method?: string;
  message?: string | { role?: string; customType?: string };
  notifyType?: string;
  statusKey?: string;
  statusText?: string;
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

interface Scope {
  base: string;
  frames: Frame[];
  client: RpcClient;
  exited: Promise<void>;
}

function spawnScope(): Scope {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-int-mention-"));
  const lineage = path.join(base, "lin");
  const home = path.join(base, "home");
  fs.mkdirSync(lineage, { recursive: true });
  const model = writeInertLiveModel(home);
  // Explicitly start with computer use off so enabling via help://eval/computer
  // proves the mention itself flips the prelude on.
  const configPath = path.join(home, ".omp", "agent", "config.yml");
  fs.appendFileSync(configPath, "computer:\n  enabled: false\n");
  const capExt = writeCapabilitiesExtension(lineage);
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
    cwd: base,
    lineageDir: lineage,
    ompPath: ompPath!,
    model,
    extensions: [capExt],
    initialCommands: [{ type: "prompt", message: capabilitiesMessage() }],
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

function latestSnapshot(scope: Scope): CapabilitySnapshot | undefined {
  for (let i = scope.frames.length - 1; i >= 0; i--) {
    const f = scope.frames[i]!;
    if (f.type !== "extension_ui_request" || f.statusKey !== CAPABILITIES_STATUS_KEY) continue;
    const parsed = parseCapabilitySnapshot(f.statusText);
    if (parsed !== null) return parsed;
  }
  return undefined;
}

describe.skipIf(ompPath === null)("integration mentions live proof against real omp 19.5.0 (#1720)", () => {
  const scopes: Scope[] = [];

  afterEach(async () => {
    for (const scope of scopes.splice(0)) {
      scope.client.kill();
      await Promise.race([scope.exited, sleep(3_000)]);
      fs.rmSync(scope.base, { recursive: true, force: true });
    }
  });

  it("publishes valid mcpResources on the capabilities bridge and enables Computer use on help://eval/computer", async () => {
    const version = await readInstalledOmpVersion(ompPath!);
    if (version !== null && compareVersions(version, "19.5.0") < 0) return;

    const scope = spawnScope();
    scopes.push(scope);

    // Wait for the capabilities bridge snapshot to land and validate mcpResources.
    const snapshot = await waitFor(
      () => {
        const s = latestSnapshot(scope);
        return s !== undefined && s.tools.status === "available" ? s : undefined;
      },
      25_000,
      "armed capabilities snapshot",
    );
    expect(snapshot.mcpResources.status === "available" || snapshot.mcpResources.status === "unavailable").toBe(true);

    // Send a prompt carrying help://eval/computer; omp 19.5.0 parses the URL in
    // #authorizeMentions() before the model request hits the inert loopback URL.
    const before = scope.frames.length;
    scope.client.send({
      type: "prompt",
      message: "Check help://eval/computer right now",
    } as never);

    const notice = await waitFor(
      () =>
        scope.frames
          .slice(before)
          .find(
            (f) =>
              f.type === "notice" &&
              typeof f.message === "string" &&
              f.message.includes("Computer use enabled for this session."),
          ),
      25_000,
      "Computer use enabled session notice",
    );
    expect(notice.message).toBe("Computer use enabled for this session.");
  }, 60_000);
});
