import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CH, Registry, dispatchRequest, type BackendState } from "@omp-ui/core";
import type { AgentPage, Command } from "@omp-ui/core/agents/types";
import { withRemoteAuth } from "@omp-ui/server";
import { MainBackend } from "./backend";
import { probeAgentIsolation } from "./agents/isolation";
import { registerEarlyBootIpc } from "./early-boot-ipc";
import { NO_GATE } from "./spawn-gate";
import { ownedSessionRecord, seedRegistry } from "./test/fixtures";

// Use the real operator codecs, owner, SQLite store and registry, but never launch omp.
vi.mock("./agents/isolation", () => ({ probeAgentIsolation: vi.fn() }));
vi.mock("@omp-ui/core", async (importOriginal) => ({
  ...(await importOriginal() as object),
  resolveOmpBinary: () => "fixture-omp",
  watchLineageDir: () => () => {},
  watchGitHead: async () => () => {},
}));
const ipc = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
vi.mock("electron", () => ({
  app: { isPackaged: false, getVersion: () => "0.0.0", getPath: () => os.tmpdir() },
  safeStorage: { isEncryptionAvailable: () => false },
  ipcMain: {
    handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => ipc.set(channel, fn),
    removeHandler: (channel: string) => ipc.delete(channel),
    on: () => {},
  },
}));
const win = {
  isDestroyed: () => false,
  webContents: { mainFrame: {}, isDestroyed: () => false, isCrashed: () => false, send: () => {} },
};
const root = { sender: win.webContents, senderFrame: win.webContents.mainFrame };
const proof = { key: "fixture", version: "1", transport: "rpc-host-tools" as const };
const probe = vi.mocked(probeAgentIsolation);
const shared = { kind: "shared" as const, credentialDigest: "fixture" };
const peer = { kind: "peer" as const, peerId: "peer", instanceId: "remote", label: "peer", credentialDigest: "peer" };
const roster = { page: "roster" };
const create = (): Command => ({
  requestId: randomUUID(), target: null, expectedRevision: 0,
  intent: { kind: "create", name: "Personal-only name", avatar: "", purpose: "Private notes", timeZone: "UTC", modelId: null },
});
let dir: string;
let file: string;
let backend: MainBackend | undefined;

function start(registry?: Registry): MainBackend {
  backend = new MainBackend(win as never, file, { registry });
  backend.registerIpc();
  return backend;
}

async function invoke<T = unknown>(channel: string, ...args: unknown[]): Promise<T> {
  return ipc.get(channel)!(root, ...args) as T;
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-desktop-agents-"));
  file = path.join(dir, "registry.json");
  vi.stubEnv("PI_CODING_AGENT_DIR", path.join(dir, "agent"));
  vi.stubEnv("OMP_UI_AGENT_MODELS", "");
  probe.mockReset().mockResolvedValue(proof);
});

afterEach(async () => {
  await backend?.killAll();
  backend = undefined;
  ipc.clear();
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("desktop persistent agent owner", () => {
  it("stays dormant by default and refuses subframes, remote enablement and manual work", async () => {
    const remote = start().handlers("remote");
    const state = await invoke<BackendState>(CH.getState);
    expect(state.persistentAgentsEnabled).toBe(false);
    expect(state.agentsProtocol).toBeUndefined();
    expect(() => ipc.get(CH.setPersistentAgentsEnabled)!({ ...root, senderFrame: {} }, true)).toThrow(/root main frame/);
    await expect(withRemoteAuth(shared, () => dispatchRequest(remote, CH.setPersistentAgentsEnabled, [true])))
      .rejects.toThrow(/desktop app/);
    await expect(invoke(CH.commandAgent, create())).rejects.toThrow(/disabled/i);
    await expect(invoke(CH.getAgents, roster)).rejects.toThrow(/disabled/i);
    expect(probe).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(dir, "agents"))).toBe(false);
    expect(Registry.load(file).getSetting("persistentAgentsEnabled")).toBe(false);
  });

  it("publishes only the saved gate during hydration and fences a pending boot before persisting off", async () => {
    seedRegistry(file, { settings: { persistentAgentsEnabled: true } });
    const early = registerEarlyBootIpc({
      win: win as never, registryFile: file, appVersion: "1", spawnGate: NO_GATE,
      getBackend: () => null, waitForBackend: async () => { throw new Error("unexpected backend access"); },
    });
    const state = await invoke<BackendState>(CH.getState);
    expect(state.persistentAgentsEnabled).toBe(true);
    expect(state.agentsProtocol).toBeUndefined();
    expect(state.agentFeatures).toBeUndefined();
    early.dispose();
    const pending = Promise.withResolvers<typeof proof>();
    let consentAtAbort: boolean | undefined;
    probe.mockImplementationOnce((_binary, signal) => {
      signal.addEventListener("abort", () => { consentAtAbort = early.registry.getSetting("persistentAgentsEnabled"); });
      return pending.promise;
    });
    start(early.registry);
    try {
      const checking = await invoke<BackendState>(CH.getState);
      expect(checking.agentFeatures?.isolation).toBe("checking");
      expect(checking.agentsProtocol).toBeUndefined();
      await expect(invoke(CH.commandAgent, create())).rejects.toThrow(/not ready/i);
      const off = invoke(CH.setPersistentAgentsEnabled, false);
      expect(consentAtAbort).toBe(true);
      expect(Registry.load(file).getSetting("persistentAgentsEnabled")).toBe(false);
      pending.resolve(proof);
      await off;
      expect((await invoke<BackendState>(CH.getState)).agentsProtocol).toBeUndefined();
      await expect(invoke(CH.getAgents, roster)).rejects.toThrow(/disabled/i);
    } finally {
      pending.resolve(proof);
    }
  });

  it("reauthorizes each request, invalidates without broadcasting content and retains records across off/on", async () => {
    const host = start();
    const remote = host.handlers("remote");
    const events: unknown[][] = [];
    host.addSink((channel, args) => events.push([channel, ...args]));
    await invoke(CH.setPersistentAgentsEnabled, true);
    const state = await invoke<BackendState>(CH.getState);
    const hostId = Registry.load(file).getSetting("instanceId");
    expect(state).toMatchObject({ persistentAgentsEnabled: true, agentsProtocol: 1, agentFeatures: { hostId, isolation: "verified" } });
    const command = create();
    await expect(invoke(CH.commandAgent, { ...command, actor: { kind: "operator", id: "other" } })).rejects.toThrow(/invalid/);
    await expect(dispatchRequest(remote, CH.getAgents, [roster])).rejects.toThrow(/operator/);
    await expect(withRemoteAuth(peer, () => dispatchRequest(remote, CH.commandAgent, [command]))).rejects.toThrow(/operator/);
    await expect(withRemoteAuth(shared, () => dispatchRequest(remote, CH.commandAgent, [command])))
      .resolves.toMatchObject({ status: "accepted" });
    await expect(withRemoteAuth(peer, () => dispatchRequest(remote, CH.getAgents, [roster]))).rejects.toThrow(/operator/);
    const page = await invoke<AgentPage>(CH.getAgents, roster);
    expect(page.agents).toMatchObject([{ name: "Personal-only name" }]);
    expect(events).toContainEqual([CH.onAgentsChanged, hostId, page.seq]);
    await invoke(CH.setPersistentAgentsEnabled, false);
    await expect(invoke(CH.getAgents, roster)).rejects.toThrow(/disabled/i);
    await invoke(CH.setPersistentAgentsEnabled, true);
    expect((await invoke<AgentPage>(CH.getAgents, roster)).agents[0]?.agentId).toBe(page.agents[0]!.agentId);
    expect(JSON.stringify([events, await invoke(CH.getState)])).not.toContain("Personal-only name");
  });

  it("allows inspection after failed isolation, but refuses Private and unknown promotion sources", async () => {
    const privateId = randomUUID();
    seedRegistry(file, { sessions: [ownedSessionRecord({ private: true, sessionId: privateId })] });
    probe.mockRejectedValueOnce(new Error("untrusted detail"));
    start();
    await invoke(CH.setPersistentAgentsEnabled, true);
    const state = await invoke<BackendState>(CH.getState);
    expect(state).toMatchObject({ agentsProtocol: 1, agentFeatures: { isolation: "blocked" } });
    expect(state.agentFeatures?.reason).not.toContain("untrusted detail");
    for (const sessionId of [privateId, randomUUID()]) {
      await expect(invoke(CH.commandAgent, {
        ...create(), intent: { kind: "promote", sessionId, name: "New", messageIds: [], knowledgeIds: [], suggestions: [] },
      })).resolves.toMatchObject({ status: "blocked", reason: expect.stringMatching(/private|missing/i) });
    }
    expect((await invoke<AgentPage>(CH.getAgents, roster)).agents).toEqual([]);
  });

  it("withholds protocol and exposes a reason instead of an empty roster on corrupt storage", async () => {
    fs.mkdirSync(path.join(dir, "agents"));
    const db = path.join(dir, "agents", "state.sqlite");
    fs.writeFileSync(db, "corrupt database");
    start();
    await invoke(CH.setPersistentAgentsEnabled, true);
    const state = await invoke<BackendState>(CH.getState);
    expect(state.agentsProtocol).toBeUndefined();
    expect(state.agentFeatures?.reason).toMatch(/database/i);
    await expect(invoke(CH.getAgents, roster)).rejects.toThrow(/database/i);
    expect(probe).not.toHaveBeenCalled();
    expect(fs.readFileSync(db, "utf8")).toBe("corrupt database");
  });

  it("fences synchronously on quit, waits for pending startup to settle and does not disable on exit", async () => {
    seedRegistry(file, { settings: { persistentAgentsEnabled: true } });
    const pending = Promise.withResolvers<typeof proof>();
    probe.mockReturnValueOnce(pending.promise);
    const host = start();
    try {
      await invoke(CH.getState);
      const drain = host.drainAgents();
      expect(probe.mock.calls[0]![1].aborted).toBe(true);
      let settled = false;
      void drain.then(() => { settled = true; });
      await expect(invoke(CH.setPersistentAgentsEnabled, false)).rejects.toThrow(/closed/i);
      expect(settled).toBe(false);
      pending.resolve(proof);
      await drain;
      expect(Registry.load(file).getSetting("persistentAgentsEnabled")).toBe(true);
      await expect(invoke(CH.commandAgent, create())).rejects.toThrow();
    } finally {
      pending.resolve(proof);
    }
  });

  it("refuses remoteInstanceRequest agent forwarding when local controller has Persistent Agents OFF", async () => {
    const host = start();
    const remote = host.handlers("remote");
    const fakeInstanceId = randomUUID();
    // Gate OFF on controller: both desktop IPC and authenticated remote clients MUST be rejected before forwarding
    expect(Registry.load(file).getSetting("persistentAgentsEnabled")).toBe(false);
    await expect(invoke(CH.remoteInstanceRequest, fakeInstanceId, CH.getAgents, [roster])).rejects.toThrow(/disabled/i);
    await expect(invoke(CH.remoteInstanceRequest, fakeInstanceId, CH.commandAgent, [create()])).rejects.toThrow(/disabled/i);
    await expect(
      withRemoteAuth(shared, () => dispatchRequest(remote, CH.remoteInstanceRequest, [fakeInstanceId, CH.getAgents, [roster]])),
    ).rejects.toThrow(/disabled/i);
  });
});
