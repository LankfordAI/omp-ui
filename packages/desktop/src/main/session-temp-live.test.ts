import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CH,
  ProviderKeys,
  Registry,
  resolveOmpBinary,
  sessionTempDirPath,
  supportsSessionTempIsolation,
  type RpcFrame,
} from "@omp-ui/core";
import { SessionManager } from "./session-manager";
import { seedRegistry } from "./test/fixtures";

/**
 * End-to-end proof of per-session temp isolation and settle cleanup against
 * the REAL `omp --mode=rpc-ui` binary (issue #1710):
 *
 * Uses an isolated HOME with a hermetic `models.yml` (pointing `tmpprobe/inert`
 * at port 9, discard) and `config.yml` (`checkUpdate: false`) so CI runners
 * with no configured real provider still boot `omp --mode=rpc-ui` to `ready`
 * immediately without waiting on an external auth broker.
 *
 * 1. A spawned session boots with TMPDIR (or TEMP/TMP on win32) pointed at its
 *    isolated `ou-<12hex>` dir under `tempBaseDir` and runs a real bash command
 *    writing inside it.
 * 2. Settling the session removes `ou-<12hex>` completely from disk.
 * 3. Spawning a second session immediately afterward reaches `ready` and runs
 *    a command cleanly, confirming the worker daemon / next session is healthy.
 */

const ompPath = resolveOmpBinary();
const cleanupDirs: string[] = [];
const managers: SessionManager[] = [];

const MODELS_YML = `providers:
  tmpprobe:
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

function sleep(ms: number): Promise<void> {
  // Real OS omp process readiness and bash execution cannot advance under a fake clock.
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor<T>(probe: () => T | undefined, timeoutMs: number, what: string): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const val = probe();
    if (val !== undefined) return val;
    if (Date.now() > deadline) throw new Error(`Timed out after ${timeoutMs}ms waiting for ${what}`);
    await sleep(50);
  }
}

function isResponseForId(frame: RpcFrame, id: string): frame is RpcFrame & { success?: boolean } {
  return frame.type === "response" && "id" in frame && frame.id === id;
}

afterEach(() => {
  vi.unstubAllEnvs();
  for (const m of managers.splice(0)) m.killAll();
  for (const dir of cleanupDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("session temp isolation live proof (issue #1710)", () => {
  it("isolates real omp session TMPDIR, removes it on settle, and keeps subsequent session healthy", async () => {
    if (ompPath === null) {
      throw new Error("Live proof requires an installed omp binary.");
    }

    const root = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-tmp-live-"));
    cleanupDirs.push(root);
    const home = path.join(root, "home");
    const agentDir = path.join(home, ".omp", "agent");
    const project = path.join(root, "project");
    const tempBase = path.join(root, "tmp");
    fs.mkdirSync(agentDir, { recursive: true });
    fs.mkdirSync(project);
    fs.mkdirSync(tempBase);
    fs.writeFileSync(path.join(agentDir, "models.yml"), MODELS_YML);
    fs.writeFileSync(path.join(agentDir, "config.yml"), CONFIG_YML);

    vi.stubEnv("HOME", home);
    vi.stubEnv("XDG_CONFIG_HOME", path.join(home, ".config"));
    vi.stubEnv("XDG_DATA_HOME", path.join(home, ".local", "share"));

    const registryFile = path.join(root, "registry.json");
    seedRegistry(registryFile, {
      settings: {
        defaultAgentMode: "build",
        councilEnabled: false,
        autoresearchEnabled: false,
      },
    });
    const registry = Registry.load(registryFile);
    registry.addProject(project);
    registry.setProjectDefaultModel(project, "tmpprobe/inert");

    const frames = new Map<string, RpcFrame[]>();
    const manager = new SessionManager({
      registry,
      registryFile,
      providerKeys: new ProviderKeys(
        path.join(root, "keys.json"),
        {
          available: true,
          backend: "live-test",
          encrypt: (plain) => Buffer.from(plain),
          decrypt: (blob) => blob.toString("utf8"),
        },
        {},
      ),
      getOmpPath: () => ompPath,
      hasConfiguredModelsFileProvider: () => true,
      getSessionsRoot: () => path.join(root, "sessions"),
      getArchiveRoot: () => path.join(root, "archive"),
      getWorktreesRoot: () => path.join(root, "worktrees"),
      getChatsRoot: () => path.join(root, "chats"),
      getTempBaseDir: () => tempBase,
      broadcast: async () => {},
      send: (channel, ...args) => {
        if (channel !== CH.onRpcFrame || typeof args[0] !== "string") return;
        const list = frames.get(args[0]) ?? [];
        list.push(args[1] as RpcFrame);
        frames.set(args[0], list);
      },
      devicePane: {
        encodeJpeg: () => new Uint8Array(),
        agentDeviceBin: () => null,
        stateDir: () => path.join(root, "devices"),
      },
      collabCli: { exec: async () => ({ stdout: "", stderr: "unused", code: 1 }) },
      warmRpc: false,
    });
    managers.push(manager);

    // 1. Spawn session 1 and wait for real `ready`.
    const first = await manager.spawn({
      origin: "new",
      projectCwd: project,
      mode: "rpc-ui",
      advisor: false,
      cols: 80,
      rows: 24,
      worktree: null,
      planMode: false,
    });
    const rec1 = registry.findSession(first.tabId)!;
    const tempDir1 = sessionTempDirPath(rec1.lineageDir, tempBase);

    await waitFor(
      () => frames.get(first.tabId)?.find((f) => f.type === "ready"),
      60_000,
      "session 1 ready",
    );

    if (!supportsSessionTempIsolation()) {
      // On Windows (#1739), per-session temp isolation is disabled: no ou-* dir is
      // created and the child inherits the system TEMP unchanged.
      expect(fs.existsSync(tempDir1)).toBe(false);
      const outFile = path.join(root, "win-temp-probe.txt");
      manager.rpcSend(first.tabId, {
        type: "bash",
        id: "tmp-probe-win",
        command: `printf '%s' "$TEMP" > "${outFile.replaceAll("\\", "/")}"`,
      });
      const bashResp = await waitFor(
        () => frames.get(first.tabId)?.find((f) => isResponseForId(f, "tmp-probe-win")),
        30_000,
        "session 1 win32 bash response",
      );
      expect(bashResp.success).toBe(true);
      const observedTemp = fs.readFileSync(outFile, "utf8").trim();
      expect(observedTemp).not.toContain("ou-");
      expect(path.resolve(observedTemp).toLowerCase()).toBe(path.resolve(os.tmpdir()).toLowerCase());
      await expect(manager.settleSession(first.tabId)).resolves.toBe(true);
      return;
    }

    expect(fs.existsSync(tempDir1)).toBe(true);

    const markerFile = "live-proof.txt";
    const probeCmd = `printf isolated > "$TMPDIR/${markerFile}"`;
    manager.rpcSend(first.tabId, {
      type: "bash",
      id: "tmp-probe-1",
      command: probeCmd,
    });
    const bashResp1 = await waitFor(
      () => frames.get(first.tabId)?.find((f) => isResponseForId(f, "tmp-probe-1")),
      30_000,
      "session 1 bash response",
    );
    expect(bashResp1.success).toBe(true);
    expect(fs.readFileSync(path.join(tempDir1, markerFile), "utf8").trim()).toBe("isolated");

    // 2. Settle session 1 and verify tempDir1 is completely removed.
    await expect(manager.settleSession(first.tabId)).resolves.toBe(true);
    expect(fs.existsSync(tempDir1)).toBe(false);

    // 3. Spawn session 2 immediately afterward to verify worker/daemon health.
    const second = await manager.spawn({
      origin: "new",
      projectCwd: project,
      mode: "rpc-ui",
      advisor: false,
      cols: 80,
      rows: 24,
      worktree: null,
      planMode: false,
    });
    const rec2 = registry.findSession(second.tabId)!;
    const tempDir2 = sessionTempDirPath(rec2.lineageDir, tempBase);
    expect(tempDir2).not.toBe(tempDir1);
    expect(fs.existsSync(tempDir2)).toBe(true);

    await waitFor(
      () => frames.get(second.tabId)?.find((f) => f.type === "ready"),
      60_000,
      "session 2 ready",
    );

    manager.rpcSend(second.tabId, {
      type: "bash",
      id: "tmp-probe-2",
      command: probeCmd,
    });
    const bashResp2 = await waitFor(
      () => frames.get(second.tabId)?.find((f) => isResponseForId(f, "tmp-probe-2")),
      30_000,
      "session 2 bash response",
    );
    expect(bashResp2.success).toBe(true);
    expect(fs.readFileSync(path.join(tempDir2, markerFile), "utf8").trim()).toBe("isolated");

    await expect(manager.settleSession(second.tabId)).resolves.toBe(true);
    expect(fs.existsSync(tempDir2)).toBe(false);
  }, 120_000);
});
