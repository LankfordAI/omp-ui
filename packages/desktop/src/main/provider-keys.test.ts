import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProviderKeysSnapshot, ProviderOAuthStatus } from "@omp-ui/core";
import { seedRegistry } from "./test/fixtures";

/**
 * The provider-key IPC surface: what the settings page can actually do, and the
 * guarantee that key material never crosses the boundary to reach it.
 */

const handlers = new Map<string, (e: unknown, ...args: unknown[]) => unknown>();
vi.mock("electron", () => ({
  app: { isPackaged: false, getVersion: () => "0.0.0", getPath: () => os.tmpdir() },
  dialog: { showOpenDialog: vi.fn() },
  safeStorage: {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => "test_stub",
    encryptString: (s: string) => Buffer.from(`enc:${s}`, "utf8"),
    decryptString: (b: Buffer) => b.toString("utf8").replace(/^enc:/, ""),
  },
  ipcMain: {
    handle: (ch: string, fn: (e: unknown, ...args: unknown[]) => unknown) => handlers.set(ch, fn),
    on: () => {},
  },
}));
// No omp binary in the IPC tests: the subscription read must answer from the
// catalog alone (empty credentials) without spawning anything real.
vi.mock("@omp-ui/core", async (importOriginal) => {
  const core = await importOriginal<typeof import("@omp-ui/core")>();
  return { ...core, resolveOmpBinary: () => null };
});

const { MainBackend } = await import("./backend");
const { CH } = await import("@omp-ui/core");
const { electronKeyCipher } = await import("./key-cipher");

const win = {
  isDestroyed: () => false,
  webContents: { mainFrame: {}, isDestroyed: () => false, isCrashed: () => false, send: () => {} },
};

const KEY = "OPENROUTER_API_KEY";
const VALUE = "sk-or-v1-0123456789abcdef";

let base: string;
let keysFile: string;

function setup(): void {
  base = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-provkeys-"));
  process.env.PI_CODING_AGENT_DIR = path.join(base, "agent");
  delete process.env.XDG_DATA_HOME;
  vi.stubEnv(KEY, undefined);
  vi.stubEnv("ANTHROPIC_API_KEY", undefined);

  const registryFile = path.join(base, "registry.json");
  seedRegistry(registryFile);
  keysFile = path.join(base, "provider-keys.json");

  handlers.clear();
  new MainBackend(win as never, registryFile, { providerKeysFile: keysFile }).registerIpc();
}

const invoke = async (ch: string, ...args: unknown[]): Promise<unknown> =>
  handlers.get(ch)!({ sender: win.webContents, senderFrame: win.webContents.mainFrame }, ...args);
const snapshot = (result: unknown): ProviderKeysSnapshot => result as ProviderKeysSnapshot;
const row = (snap: ProviderKeysSnapshot, id: string) => {
  const found = snap.providers.find((p) => p.id === id);
  if (found === undefined) throw new Error(`no such provider row: ${id}`);
  return found;
};

beforeEach(setup);

afterEach(() => {
  vi.unstubAllEnvs();
  if (base) fs.rmSync(base, { recursive: true, force: true });
});

describe("provider-keys IPC", () => {
  it("reads every catalogued provider, unconfigured, with no key material", async () => {
    const snap = snapshot(await invoke(CH.readProviderKeys, null));
    expect(snap.providers.length).toBeGreaterThan(10);
    expect(row(snap, "openrouter")).toMatchObject({ source: "none", masked: null });
    expect(snap.encryptionAvailable).toBe(true);
    expect(snap.backend).toBe(process.platform === "win32" ? "windows-dpapi" : "test_stub");
  });

  it("a saved key resolves as stored and never lands in main's env", async () => {
    const snap = snapshot(await invoke(CH.setProviderKey, null, KEY, VALUE));
    // Finding 9: the key no longer lands in main's process.env; the omp
    // spawn overlay (providerKeyEnv over the sanitized base env) is the
    // only delivery path. The stored row proves the save committed.
    expect(KEY in process.env).toBe(false);
    expect(row(snap, "openrouter")).toMatchObject({ source: "stored", masked: "••••cdef" });
  });

  it("answers a write with the refreshed snapshot, so no re-read is needed", async () => {
    const snap = snapshot(await invoke(CH.setProviderKey, null, KEY, VALUE));
    expect(row(snap, "openrouter")).toMatchObject({ source: "stored", masked: "••••cdef" });
  });

  it("never returns the key itself over IPC, only a masked tail", async () => {
    const snap = snapshot(await invoke(CH.setProviderKey, null, KEY, VALUE));
    expect(JSON.stringify(snap)).not.toContain(VALUE);
  });

  it("clearing removes the key from the environment and the store", async () => {
    await invoke(CH.setProviderKey, null, KEY, VALUE);
    const snap = snapshot(await invoke(CH.clearProviderKey, null, KEY));
    expect(KEY in process.env).toBe(false);
    expect(row(snap, "openrouter").source).toBe("none");
  });

  it("survives a restart: a stored key reloads from disk without landing in process.env", async () => {
    await invoke(CH.setProviderKey, null, KEY, VALUE);
    expect(KEY in process.env).toBe(false);
    // Construct a fresh backend on the same keys file to prove boot-time load.
    handlers.clear();
    new MainBackend(win as never, path.join(base, "registry.json"), {
      providerKeysFile: keysFile,
    }).registerIpc();
    expect(KEY in process.env).toBe(false);
    const snap = snapshot(await invoke(CH.readProviderKeys, null));
    expect(row(snap, "openrouter").source).toBe("stored");
    expect(JSON.stringify(snap)).not.toContain(VALUE);
  });

  it("rejects a variable outside the provider catalog", async () => {
    await expect(invoke(CH.setProviderKey, null, "LD_PRELOAD", "/tmp/evil.so")).rejects.toThrow(
      /unknown provider variable/,
    );
  });

  it("reports a project .env key without injecting it — omp loads those itself", async () => {
    const project = path.join(base, "proj");
    fs.mkdirSync(project);
    fs.writeFileSync(path.join(project, ".env"), `${KEY}=${VALUE}\n`);
    const snap = snapshot(await invoke(CH.readProviderKeys, project));
    expect(row(snap, "openrouter").source).toBe("dotenv");
    expect(KEY in process.env).toBe(false);
  });

  it("preserves the project dotenv scope in a write response", async () => {
    const project = path.join(base, "proj");
    fs.mkdirSync(project);
    fs.writeFileSync(path.join(project, ".env"), `ANTHROPIC_API_KEY=project-only\n`);
    const snap = snapshot(await invoke(CH.setProviderKey, project, KEY, VALUE));
    expect(row(snap, "anthropic").source).toBe("dotenv");
    expect(row(snap, "openrouter").source).toBe("stored");
  });
});

describe("provider-oauth IPC", () => {
  it("reads the subscription rows — catalog text and credentials, no key material", async () => {
    const rows = (await invoke(CH.readProviderOAuth)) as ProviderOAuthStatus[];
    // The boundary: exactly the catalog fields plus omp's own credential list.
    expect(Object.keys(rows[0]!).sort()).toEqual([
      "accountsUnsupported",
      "credentials",
      "hint",
      "id",
      "label",
      "providerId",
    ]);
    expect(rows).toEqual([
      {
        id: "stencil",
        providerId: "stencil",
        label: "Stencil (omp pass)",
        hint: "omp pass — models appear as stencil/…",
        credentials: [],
        accountsUnsupported: false,
      },
      {
        id: "google-ai-ultra",
        providerId: "google-ai-ultra",
        label: "Google AI Ultra",
        hint: "AI Ultra plan — models appear as google-ai-ultra/…",
        credentials: [],
        accountsUnsupported: false,
      },
      {
        id: "openai-codex",
        providerId: "openai-codex",
        label: "ChatGPT Plus/Pro",
        hint: "Codex subscription — models appear as openai-codex/…",
        credentials: [],
        accountsUnsupported: false,
      },
      {
        id: "subq",
        providerId: "subq",
        label: "SubQ",
        hint: "SubQ API key — models appear as subq/…",
        credentials: [],
        accountsUnsupported: false,
      },
      {
        id: "sarvam",
        providerId: "sarvam",
        label: "Sarvam",
        hint: "Sarvam Token Factory — models appear as sarvam/…",
        credentials: [],
        accountsUnsupported: false,
      },
      {
        id: "neuralwatt",
        providerId: "neuralwatt",
        label: "Neuralwatt",
        hint: "Neuralwatt energy-metered models — models appear as neuralwatt/…",
        credentials: [],
        accountsUnsupported: false,
      },
      {
        id: "fireworks-nexus",
        providerId: "fireworks-nexus",
        label: "Fireworks Nexus",
        hint: "Fireworks Nexus plan (Pro, Team, Ultra, Enterprise) — models appear as fireworks-nexus/…",
        credentials: [],
        accountsUnsupported: false,
      },
    ]);
    expect(JSON.stringify(rows)).not.toContain(VALUE);
  });

  it("seeds late-joining clients with the idle flow state", async () => {
    expect(await invoke(CH.getProviderOAuthState)).toEqual({
      providerId: null,
      phase: "idle",
      url: null,
      instructions: null,
      prompt: null,
      error: null,
    });
  });
});

describe("Windows credential backend", () => {
  it("reports DPAPI and round-trips stored provider credentials", async () => {
    expect(electronKeyCipher("win32").backend).toBe("windows-dpapi");
    await invoke(CH.setProviderKey, null, KEY, VALUE);
    // Since finding 9 the boot apply is gone; the saved file must still load
    // as "stored" and the value must never ride IPC.
    expect(KEY in process.env).toBe(false);
    expect(row(snapshot(await invoke(CH.readProviderKeys, null)), "openrouter").source).toBe(
      "stored",
    );
  });
});
