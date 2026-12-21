import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as crypto from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import {
  FIREFOX_PROTOCOL_VERSION,
  FIREFOX_WS_PATH,
} from "@omp-ui/core/firefox-companion";
import type { KeyCipher } from "@omp-ui/core";
import { FirefoxPairingStore } from "./pairings";
import { FirefoxRelayServer } from "./relay";
import { FirefoxCompanionHost } from "./host";

const testCipher: KeyCipher = {
  available: true,
  backend: "test-cipher",
  encrypt: (plain: string) => Buffer.from(plain, "utf8"),
  decrypt: (buf: Buffer) => buf.toString("utf8"),
};

function tmpFile(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ff-test-"));
  return path.join(dir, "firefox-companion.json");
}

describe("FirefoxPairingStore & FirefoxRelayServer", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    for (const fn of cleanups.splice(0)) {
      await fn();
    }
  });

  it("persists enabled state, port, and encrypted profiles, and supports memory-only mode", () => {
    const file = tmpFile();
    const store = new FirefoxPairingStore(file, testCipher);
    store.setEnabled(true);
    store.setPort(44123);
    const secret = crypto.randomBytes(32);
    store.addPairing({
      pairingId: "pair-1",
      installationId: "inst-1",
      label: "Work",
      secret,
    });

    const reloaded = new FirefoxPairingStore(file, testCipher);
    expect(reloaded.enabled).toBe(true);
    expect(reloaded.port).toBe(44123);
    expect(reloaded.listProfiles()).toHaveLength(1);
    expect(reloaded.getByPairingId("pair-1")?.label).toBe("Work");

    // Memory-only cipher never writes secrets to disk
    const memFile = tmpFile();
    const memCipher: KeyCipher = {
      available: false,
      backend: "basic_text",
      encrypt: () => Buffer.alloc(0),
      decrypt: () => "",
    };
    const memStore = new FirefoxPairingStore(memFile, memCipher);
    memStore.addPairing({
      pairingId: "pair-mem",
      installationId: "inst-mem",
      label: "Temp",
      secret: crypto.randomBytes(32),
    });
    expect(memStore.getByPairingId("pair-mem")?.inMemoryOnly).toBe(true);
    const reloadedMem = new FirefoxPairingStore(memFile, memCipher);
    expect(reloadedMem.listProfiles()).toHaveLength(0);
  });

  it("rejects WebSocket upgrades with invalid origin or wrong path", async () => {
    const file = tmpFile();
    const store = new FirefoxPairingStore(file, testCipher);
    const relay = new FirefoxRelayServer(store, {
      onChange: () => {},
      onEnvelope: () => {},
      onPeerDisconnected: () => {},
    });
    cleanups.push(() => relay.stop());

    const started = await relay.start();
    expect(started.ok).toBe(true);
    const port = started.port!;

    // Bad web origin
    await expect(
      new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}${FIREFOX_WS_PATH}`, {
          origin: "https://evil.example.com",
        });
        ws.on("open", () => {
          ws.close();
          resolve();
        });
        ws.on("error", (err) => reject(err));
      }),
    ).rejects.toThrow();

    // Wrong path even with valid moz-extension UUID origin
    await expect(
      new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/wrong`, {
          origin: "moz-extension://123e4567-e89b-12d3-a456-426614174000",
        });
        ws.on("open", () => {
          ws.close();
          resolve();
        });
        ws.on("error", (err) => reject(err));
      }),
    ).rejects.toThrow();
  });

  it("enforces not_shared and invalid-arg errors on FirefoxCompanionHost.run", async () => {
    const file = tmpFile();
    const host = new FirefoxCompanionHost(file, testCipher, {
      onChange: () => {},
      onFrame: () => {},
    });
    cleanups.push(() => host.dispose());

    const invalid = await host.run({ tabId: "t1", runtimeKey: "rk1" }, { op: "eval" });
    expect(invalid.isError).toBe(true);
    expect(invalid.details.error).toBe("unsupported");

    const unshared = await host.run({ tabId: "t1", runtimeKey: "rk1" }, { op: "state" });
    expect(unshared.isError).toBe(true);
    expect(unshared.details.error).toBe("not_shared");

    expect(host.getSettingsProjection().enabled).toBe(false);
    expect(host.getSessionProjection("t1").phase).toBe("unpaired");
    expect(FIREFOX_PROTOCOL_VERSION).toBe(1);
  });
});
