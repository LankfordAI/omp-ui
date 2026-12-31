import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import {
  RpcClient,
  resolveOmpBinary,
  writeCapabilitiesExtension,
  compareVersions,
  readInstalledOmpVersion,
} from "@omp-ui/core";
import {
  CAPABILITIES_STATUS_KEY,
  capabilitiesMessage,
  parseCapabilitySnapshot,
  type CapabilitySnapshot,
} from "@omp-ui/core/capabilities";
import { MODEL_PRESETS_MIN_OMP, modelPresetsStateFromFrame } from "@omp-ui/core/model-presets";
import { writeInertLiveModel } from "./test/live-model";

const ompPath = resolveOmpBinary();
const ompVersion = ompPath ? await readInstalledOmpVersion(ompPath) : null;
const supported = ompPath !== null && ompVersion !== null && compareVersions(ompVersion, MODEL_PRESETS_MIN_OMP) >= 0;

interface Frame {
  type: string;
  command?: string;
  statusKey?: string;
  statusText?: string;
  message?: { role?: string };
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

const scopes: Array<{ base: string; client: RpcClient; exited: Promise<void> }> = [];

afterEach(async () => {
  for (const s of scopes.splice(0)) {
    s.client.kill();
    await Promise.race([s.exited, sleep(3_000)]);
    fs.rmSync(s.base, { recursive: true, force: true });
  }
});

describe.skipIf(!supported)("media.enabled & saved model presets live (#1989/#1990)", () => {
  it("reports effective media.enabled setting and switches/clears presets without running a model turn", async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-media-presets-"));
    const lineage = path.join(base, "lin");
    const home = path.join(base, "home");
    const agentDir = path.join(home, ".omp", "agent");
    fs.mkdirSync(lineage, { recursive: true });
    fs.mkdirSync(agentDir, { recursive: true });

    const model = writeInertLiveModel(home);
    // Write two saved presets pointing at the same inert model.
    fs.writeFileSync(
      path.join(agentDir, "config.yml"),
      [
        "modelPresets:",
        "  alpha:",
        "    modelRoles:",
        `      default: ${model}`,
        "  beta:",
        "    modelRoles:",
        `      default: ${model}`,
        "media:",
        "  enabled: false",
        "",
      ].join("\n"),
    );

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
    scopes.push({ base, client, exited });

    const snap = await waitFor<CapabilitySnapshot>(
      () =>
        frames
          .filter((f) => f.type === "extension_ui_request" && f.statusKey === CAPABILITIES_STATUS_KEY)
          .map((f) => parseCapabilitySnapshot(f.statusText))
          .find((s): s is CapabilitySnapshot => s !== null),
      25_000,
      "initial capabilities snapshot",
    );
    expect(snap.mediaEnabled).toBe(false);

    const beforeStateCount = frames.length;
    client.send({ type: "get_state" });
    const initialPresets = await waitFor(
      () =>
        frames
          .slice(beforeStateCount)
          .map((f) => modelPresetsStateFromFrame(f))
          .find((p) => p !== undefined),
      10_000,
      "initial get_state modelPresets",
    );
    expect(initialPresets?.names).toEqual(expect.arrayContaining(["alpha", "beta"]));

    const beforeSwitch = frames.length;
    client.send({ type: "prompt", message: "/modelpreset switch alpha" });
    const switchResp = await waitFor(
      () =>
        frames
          .slice(beforeSwitch)
          .find((f) => f.type === "response" && f.command === "prompt"),
      10_000,
      "prompt response for /modelpreset switch alpha",
    );
    expect(switchResp, JSON.stringify(frames.slice(beforeSwitch))).toMatchObject({ success: true });
    const afterSwitchPoll = frames.length;
    client.send({ type: "get_state" });
    const afterSwitch = await waitFor(
      () =>
        frames
          .slice(afterSwitchPoll)
          .map((f) => modelPresetsStateFromFrame(f))
          .find((p) => p !== undefined),
      10_000,
      `get_state after switch (saw: ${JSON.stringify(frames.slice(beforeSwitch))})`,
    );
    expect(afterSwitch?.active, JSON.stringify(frames.slice(beforeSwitch))).toBe("alpha");

    const assistantTurns = frames
      .slice(beforeSwitch)
      .filter((f) => f.type === "message_start" && f.message?.role === "assistant");
    expect(assistantTurns).toHaveLength(0);

    const beforeClear = frames.length;
    client.send({ type: "prompt", message: "/modelpreset clear" });
    await waitFor(
      () =>
        frames
          .slice(beforeClear)
          .find((f) => f.type === "response" && f.command === "prompt"),
      10_000,
      "prompt response for /modelpreset clear",
    );
    const afterClearPoll = frames.length;
    client.send({ type: "get_state" });
    const afterClear = await waitFor(
      () =>
        frames
          .slice(afterClearPoll)
          .map((f) => modelPresetsStateFromFrame(f))
          .find((p) => p !== undefined),
      10_000,
      "get_state with cleared preset",
    );
    expect(afterClear?.active).toBeNull();
  }, 60_000);
});
