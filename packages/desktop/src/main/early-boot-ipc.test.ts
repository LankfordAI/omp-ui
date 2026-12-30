import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CH, dispatchRequest, type BackendState, type ChannelTable } from "@omp-ui/core";
import { MainBackend } from "./backend";
import { probeAgentIsolation } from "./agents/isolation";
import { registerEarlyBootIpc, type EarlyBootBackendProxy } from "./early-boot-ipc";
import { NO_GATE } from "./spawn-gate";
import { registerOwnedIpcHandler } from "./ipc-handler-registry";

vi.mock("./agents/isolation", () => ({ probeAgentIsolation: vi.fn() }));
vi.mock("@omp-ui/core", async (importOriginal) => ({
  ...(await importOriginal() as object),
  resolveOmpBinary: () => "fixture-omp",
  watchLineageDir: () => () => {},
  watchGitHead: async () => () => {},
}));

const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
let handleFailure: Error | undefined;
vi.mock("electron", () => ({
  app: { isPackaged: false, getVersion: () => "0.0.0", getPath: () => os.tmpdir() },
  safeStorage: { isEncryptionAvailable: () => false },
  ipcMain: {
    handle(channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) {
      if (handleFailure !== undefined) {
        const error = handleFailure;
        handleFailure = undefined;
        throw error;
      }
      if (handlers.has(channel)) throw new Error(`Attempted to register a second handler for '${channel}'`);
      handlers.set(channel, handler);
    },
    removeHandler(channel: string) { handlers.delete(channel); },
    on: () => {},
  },
}));

const win = {
  isDestroyed: () => false,
  webContents: { mainFrame: {}, isDestroyed: () => false, isCrashed: () => false, send: () => {} },
};
const root = { sender: win.webContents, senderFrame: win.webContents.mainFrame };
let dir: string;
let registryFile: string;
let backend: MainBackend | undefined;
let backendIpcRegistered = false;

function invoke<T = unknown>(channel: string, ...args: unknown[]): Promise<T> {
  return Promise.resolve(handlers.get(channel)!(root, ...args) as T);
}

function proxy(table: MainBackend): EarlyBootBackendProxy {
  return { request: (channel, args) => dispatchRequest(table.handlers(), channel, args) };
}

function startEarly(ready: Promise<EarlyBootBackendProxy>) {
  const waitForBackend = vi.fn(() => ready);
  const early = registerEarlyBootIpc({
    win: win as never,
    registryFile,
    appVersion: "1",
    spawnGate: NO_GATE,
    getBackend: () =>
      backendIpcRegistered && backend !== undefined ? proxy(backend) : null,
    waitForBackend,
  });
  return { early, waitForBackend };
}

beforeEach(() => {
  backend = undefined;
  backendIpcRegistered = false;
  handleFailure = undefined;
  handlers.clear();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-early-ipc-"));
  registryFile = path.join(dir, "registry.json");
  vi.stubEnv("PI_CODING_AGENT_DIR", path.join(dir, "agent"));
  vi.stubEnv("OMP_UI_AGENT_MODELS", "");
  vi.mocked(probeAgentIsolation).mockResolvedValue({
    key: "fixture", version: "1", transport: "rpc-host-tools",
  });
});

afterEach(async () => {
  await backend?.killAll();
  backend = undefined;
  handlers.clear();
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("early boot IPC request forwarding", () => {
  it("keeps the immediate state response and hydrates early", async () => {
    const ready = Promise.withResolvers<EarlyBootBackendProxy>();
    const { early, waitForBackend } = startEarly(ready.promise);
    const state = await invoke<BackendState>(CH.getState);
    expect(state.projects).toEqual([]);
    await expect(early.hydrated).resolves.toBeUndefined();
    expect(waitForBackend).not.toHaveBeenCalled();
    early.dispose();
  });

  it.each([
    CH.nativeShareList,
    CH.nativeShareListProjects,
    CH.sharePeopleGetState,
    CH.managedShareGetState,
    CH.collabList,
  ])("defers the startup hydration request %s", async (channel) => {
    const ready = Promise.withResolvers<EarlyBootBackendProxy>();
    const { early, waitForBackend } = startEarly(ready.promise);
    let settled = false;
    const request = invoke(channel).finally(() => { settled = true; });
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(waitForBackend).toHaveBeenCalledOnce();
    const table = { request: { [channel]: () => [] }, notify: {} } as unknown as ChannelTable;
    ready.resolve({ request: (ch, args) => dispatchRequest(table, ch, args) });
    await expect(request).resolves.toEqual([]);
    early.dispose();
  });

  it("retains normal argument decoding after forwarding", async () => {
    const ready = Promise.withResolvers<EarlyBootBackendProxy>();
    const { early } = startEarly(ready.promise);
    const table = { request: { [CH.nativeShareList]: () => [] }, notify: {} } as unknown as ChannelTable;
    ready.resolve({ request: (channel, args) => dispatchRequest(table, channel, args) });
    await expect(invoke(CH.nativeShareList, "too many")).rejects.toThrow(
      `invalid arguments for ${CH.nativeShareList}: expected at most 0`,
    );
    early.dispose();
  });

  it("guards the root main frame before waiting for backend", async () => {
    const ready = Promise.withResolvers<EarlyBootBackendProxy>();
    const { early, waitForBackend } = startEarly(ready.promise);
    expect(() => handlers.get(CH.nativeShareList)!({ ...root, sender: {} })).toThrow(
      "backend requests require the app root main frame",
    );
    expect(waitForBackend).not.toHaveBeenCalled();
    early.dispose();
  });

  it("preserves an existing backend artifact fast path", async () => {
    backendIpcRegistered = true;
    backend = {
      handlers: () => ({ request: { [CH.artifactList]: () => ({ items: [], nextCursor: null }) }, notify: {} }),
      killAll: vi.fn(),
    } as never;
    const ready = Promise.withResolvers<EarlyBootBackendProxy>();
    const { early, waitForBackend } = startEarly(ready.promise);
    await invoke(CH.artifactList, {});
    expect(waitForBackend).not.toHaveBeenCalled();
    early.dispose();
  });

  it("defers through backend readiness until full IPC registration completes", async () => {
    const ready = Promise.withResolvers<EarlyBootBackendProxy>();
    const { early, waitForBackend } = startEarly(ready.promise);
    backend = {
      handlers: () => ({ request: { [CH.artifactList]: () => ({ items: [], nextCursor: null }) }, notify: {} }),
      killAll: vi.fn(),
    } as never;
    const request = invoke(CH.artifactList, {});
    await Promise.resolve();
    expect(waitForBackend).toHaveBeenCalledOnce();
    ready.resolve(proxy(backend));
    await expect(request).resolves.toEqual({ items: [], nextCursor: null });
    early.dispose();
  });

  it("disposes already installed handlers if registration fails", () => {
    handlers.set(CH.nativeShareList, () => []);
    expect(() => startEarly(Promise.resolve({ request: vi.fn() }))).toThrow(
      "Attempted to register a second handler",
    );
    expect(handlers.has(CH.getState)).toBe(false);
    expect(handlers.get(CH.nativeShareList)).toBeDefined();
  });

  it("restores the previous early handler when replacement registration fails", () => {
    const earlyHandler = () => [];
    const disposeEarly = registerOwnedIpcHandler(CH.nativeShareList, earlyHandler, true);
    handleFailure = new Error("injected registration failure");
    expect(() => registerOwnedIpcHandler(CH.nativeShareList, () => [])).toThrow(
      "injected registration failure",
    );
    expect(handlers.get(CH.nativeShareList)).toBe(earlyHandler);
    disposeEarly();
    expect(handlers.has(CH.nativeShareList)).toBe(false);
  });

  it("does not remove a full handler installed before early disposal", () => {
    const ready = Promise.withResolvers<EarlyBootBackendProxy>();
    const { early } = startEarly(ready.promise);
    const fullHandler = () => [];
    registerOwnedIpcHandler(CH.nativeShareList, fullHandler);
    early.dispose();
    expect(handlers.get(CH.nativeShareList)).toBe(fullHandler);
    early.dispose();
  });

  it("resolves a pending request in production order without removing full handlers", async () => {
    const ready = Promise.withResolvers<EarlyBootBackendProxy>();
    const { early, waitForBackend } = startEarly(ready.promise);
    const pending = invoke(CH.nativeShareList);
    expect(waitForBackend).toHaveBeenCalledOnce();
    backend = new MainBackend(win as never, registryFile, { registry: early.registry });
    early.dispose();
    backend.registerIpc();
    backendIpcRegistered = true;
    ready.resolve(proxy(backend));
    await expect(pending).resolves.toEqual([]);
    expect(await invoke(CH.nativeShareList)).toEqual([]);
    expect(handlers.has(CH.nativeShareList)).toBe(true);
    early.dispose();
    expect(handlers.has(CH.nativeShareList)).toBe(true);
  });
});
