import { execFile } from "node:child_process";
import * as fs from "node:fs";
import { promisify } from "node:util";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ChannelTable, FleetRequester } from "@omp-ui/core";
import { CH, dispatchRequest } from "@omp-ui/core";
import { createExecLegs } from "./adapters-node";
import { registerFleetLegs } from "./register-fleet-legs";
import type { FleetExecLegs, FleetLegsSettings, FleetLegsSettingKey } from "./types";

const execFileP = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.join(here, "..", "..");
// The artifact under test lives in a gitignored .build dir and is removed in
// afterAll (the same contract bundle.test.ts keeps): dist/ only exists after an
// explicit build, so the test must not depend on that side effect — and a
// built bundle left inside src/ would be swept up by the repo's eslint pass.
const outDir = path.join(here, ".build");
const smokeBundle = path.join(outDir, "smoke-session-bundle.mjs");
const env = { ...process.env, OMP_UI_AGENT_KEY_TEST: "private", OMP_UI_AGENT_SOURCES: "private" };
let legs: FleetExecLegs | undefined;

beforeAll(async () => {
  if (process.platform === "win32") return; // the only consumer skips there
  await execFileP(process.execPath, [path.join(pkgRoot, "scripts/bundle-session.mjs"), "--outfile", smokeBundle], {
    cwd: pkgRoot,
  });
  legs = await createExecLegs({ commandDeps: { homeDir: () => "/tmp", env }, bundlePath: smokeBundle });
}, 120_000);

afterAll(() => {
  try {
    legs?.dispose();
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});

const WHO: FleetRequester = { instanceId: "m-1", label: "desk", kind: "agent", sourceTabId: null };

// The fixed-shell commands are POSIX (mirrors backend-fleet-exec.test.ts's guard).
describe("production exec adapter through the member wiring", () => {
  it("runs bounded and detached commands for real", { skip: process.platform === "win32", timeout: 15_000 }, async () => {
    if (!legs) throw new Error("exec fixture was not initialized in beforeAll");
    const store: Record<string, unknown> = {
      instanceId: "host-1", modelFavorites: [], remoteToken: "", remotePasswordHash: "", remotePasswordSalt: "",
      fleetExecEnabled: true, fleetExecCeiling: "full",
      fleetGrants: { "m-1": { rung: "full", label: "desk", updatedAt: "t" } },
      fleetProjectRoots: [],
    };
    const registry = {
      getSetting: <K extends FleetLegsSettingKey>(k: K) => store[k] as never,
      setSetting: <K extends FleetLegsSettingKey>(k: K, v: FleetLegsSettings[K]) => { store[k] = v; },
      projects: [],
    };
    const table = registerFleetLegs({ registry: registry as never, host: {
      resources: async () => ({ cpuCount: 1, cpuUtilization: null, totalMemoryBytes: 1, availableMemoryBytes: 1 }),
      projects: async () => [], activity: () => ({ liveSessions: 0, runningTurns: 0 }),
    }, exec: legs }) as unknown as ChannelTable;

    const guard = 'test -z "${OMP_UI_AGENT_KEY_TEST+x}${OMP_UI_AGENT_SOURCES+x}" || exit 42; ';
    const bounded = await dispatchRequest(table, CH.fleetExec, [{ requester: WHO, command: guard + "printf fleet-ok", cwd: null, timeoutMs: 5_000 }]) as { status: string; stdout?: string; exitCode?: number; timedOut?: boolean };
    expect(bounded).toMatchObject({ status: "accepted", exitCode: 0, stdout: "fleet-ok", timedOut: false });

    const started = await dispatchRequest(table, CH.fleetExecDetach, [{ requester: WHO, command: guard + "printf slow; sleep 15", cwd: null, timeoutMs: 10_000 }]) as { status?: string; execId?: string };
    expect(started.status).toBe("accepted");
    const deadline = performance.now() + 3_000;
    let last: { status?: string; state?: string; stdout?: string; stderr?: string } | undefined;
    for (;;) {
      last = await dispatchRequest(table, CH.fleetExecPoll, [{ requester: WHO, execId: started.execId, waitMs: 100, cancel: false }]) as { status?: string; state?: string; stdout?: string; stderr?: string };
      expect(last.status).toBe("accepted");
      expect(last.state).toBe("running");
      if (last.stdout?.includes("slow")) break;
      if (performance.now() >= deadline) {
        throw new Error(`detached command did not emit "slow" within 3000ms (last state=${last.state}, stdout=${JSON.stringify(last.stdout)}, stderr=${JSON.stringify(last.stderr)})`);
      }
    }
    expect(env.OMP_UI_AGENT_KEY_TEST).toBe("private");
    const cancelled = await dispatchRequest(table, CH.fleetExecPoll, [{ requester: WHO, execId: started.execId, waitMs: 1_000, cancel: true }]) as { state?: string };
    expect(cancelled.state).toBe("cancelled");
    // A different dispatcher cannot see it (seam ownership rule survives the wiring).
    const stranger = await dispatchRequest(table, CH.fleetExecPoll, [{ requester: { ...WHO, instanceId: "other" }, execId: started.execId, waitMs: 0, cancel: false }]) as { status?: string };
    expect(stranger).toMatchObject({ status: "refused" });
  });
});
