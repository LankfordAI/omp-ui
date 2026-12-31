import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { KeyCipher } from "@omp-ui/core";
import type { ChannelTable } from "@omp-ui/core/backend-channels";
import type { ManagedShareState } from "@omp-ui/core/managed-share";
import { ManagedShareController, type ManagedShareControllerDeps } from "./controller";
import type { ManagedShareProvider, ManagedShareProviderCallbacks } from "./provider";

function makeCipher(available: boolean): KeyCipher {
  return {
    available,
    backend: available ? "test" : "unavailable",
    encrypt: (s) => Buffer.from(`enc:${s}`, "utf8"),
    decrypt: (b) => b.toString("utf8").replace(/^enc:/, ""),
  };
}

describe("ManagedShareController", () => {
  let tmpDir: string | null = null;
  let controller: ManagedShareController | null = null;

  /** A controller whose Quick Tunnel comes up at once, so tests start at the DNS wait. */
  function makeCloudflaredController(
    patch: Partial<ManagedShareControllerDeps>,
  ): ManagedShareController {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ms-cf-"));
    controller = new ManagedShareController({
      dataDir: tmpDir,
      cipher: makeCipher(true),
      host: {
        handlers: () => ({ request: {}, notify: {} }) as unknown as ChannelTable,
        addSink: () => () => {},
      },
      webRoot: "",
      nativeShare: {
        enabled: () => true,
        lookupShare: () => null,
        redeem: () => ({ status: 404, error: "not found" }),
        resolveGuestToken: () => null,
      },
      onStateChanged: () => {},
      createProvider: () => ({
        kind: "cloudflared",
        async start() {
          return { publicOrigin: "https://demo.trycloudflare.com" };
        },
        async stop() {},
      }),
      livenessIntervalMs: 0,
      ...patch,
    });
    return controller;
  }

  afterEach(async () => {
    if (controller) {
      await controller.stop();
      controller = null;
    }
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      tmpDir = null;
    }
  });

  it("drives stopped -> connecting -> reachable -> interrupted -> reachable -> stopped and tracks guest port", async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ms-ctrl-"));
    const states: ManagedShareState[] = [];
    const ports: Array<number | null> = [];
    let savedCallbacks: ManagedShareProviderCallbacks | null = null;

    const fakeProvider: ManagedShareProvider = {
      kind: "relay",
      async start(_guestPort, callbacks) {
        savedCallbacks = callbacks;
        callbacks.onPhase("Connecting fake relay…");
        callbacks.onReady("https://share.example.com");
        return { publicOrigin: "https://share.example.com" };
      },
      async stop() {},
    };

    controller = new ManagedShareController({
      dataDir: tmpDir,
      cipher: makeCipher(true),
      host: {
        handlers: () => ({ request: {}, notify: {} }) as unknown as ChannelTable,
        addSink: () => () => {},
      },
      webRoot: "",
      nativeShare: {
        enabled: () => true,
        lookupShare: () => null,
        redeem: () => ({ status: 404, error: "not found" }),
        resolveGuestToken: () => null,
      },
      onStateChanged: (s) => states.push(s),
      onGuestPortChanged: (p) => ports.push(p),
      createProvider: () => fakeProvider,
      verifyOrigin: async () => ({
        ok: true,
        verification: { guestPage: "ok", redeemPath: "ok", liveSocket: "ok" },
      }),
      livenessIntervalMs: 0,
    });

    await controller.configureRelay({
      url: "https://share.example.com",
      routingMode: "single-host",
      token: "ompui_rly_testtoken",
    });

    const started = await controller.start({ provider: "relay", disclosureAccepted: true });
    expect(started.status).toBe("reachable");
    expect(started.publicOrigin).toBe("https://share.example.com");
    expect(ports.some((p) => typeof p === "number" && p > 0)).toBe(true);

    // Simulate interruption
    savedCallbacks!.onInterrupted("network dropped", "Check your connection");
    expect(controller.getState().status).toBe("interrupted");
    expect(controller.getState().error).toBe("network dropped");

    // Simulate reconnect -> re-verifies -> reachable
    savedCallbacks!.onReconnected("https://share.example.com");
    await new Promise((r) => setTimeout(r, 20));
    expect(controller.getState().status).toBe("reachable");

    // Stop -> clears port and returns to stopped
    const stopped = await controller.stop();
    expect(stopped.status).toBe("stopped");
    expect(stopped.publicOrigin).toBeNull();
    expect(ports[ports.length - 1]).toBeNull();
  });

  it("refuses plaintext persistence when OS keyring is unavailable unless sessionOnlyToken is set", async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ms-nokey-"));
    controller = new ManagedShareController({
      dataDir: tmpDir,
      cipher: makeCipher(false),
      host: {
        handlers: () => ({ request: {}, notify: {} }) as unknown as ChannelTable,
        addSink: () => () => {},
      },
      webRoot: "",
      nativeShare: {
        enabled: () => true,
        lookupShare: () => null,
        redeem: () => ({ status: 404, error: "not found" }),
        resolveGuestToken: () => null,
      },
      onStateChanged: () => {},
      livenessIntervalMs: 0,
    });

    await expect(
      controller.configureRelay({
        url: "https://share.example.com",
        routingMode: "single-host",
        token: "ompui_rly_secret",
      }),
    ).rejects.toThrow(/OS credential store is unavailable/i);

    const sessionState = await controller.configureRelay({
      url: "https://share.example.com",
      routingMode: "single-host",
      token: "ompui_rly_secret",
      sessionOnlyToken: true,
    });
    expect(sessionState.relayConfig.hasToken).toBe(true);
    expect(sessionState.relayConfig.sessionOnlyToken).toBe(true);

    // Verify no plaintext token was written to disk
    const onDisk = fs.readFileSync(path.join(tmpDir, "managed-share.json"), "utf8");
    expect(onDisk).not.toContain("ompui_rly_secret");
  });

  it("ignores stale reconnect verification if stop() runs while reconnect is queued or in-flight", async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ms-race-"));
    let savedCallbacks: ManagedShareProviderCallbacks | null = null;
    let verifyCount = 0;
    const gate: { release: (() => void) | null; entered: (() => void) | null } = {
      release: null,
      entered: null,
    };
    const enteredSecondVerify = new Promise<void>((r) => {
      gate.entered = r;
    });

    const fakeProvider: ManagedShareProvider = {
      kind: "relay",
      async start(_guestPort, callbacks) {
        savedCallbacks = callbacks;
        return { publicOrigin: "https://share.example.com" };
      },
      async stop() {},
    };

    controller = new ManagedShareController({
      dataDir: tmpDir,
      cipher: makeCipher(true),
      host: {
        handlers: () => ({ request: {}, notify: {} }) as unknown as ChannelTable,
        addSink: () => () => {},
      },
      webRoot: "",
      nativeShare: {
        enabled: () => true,
        lookupShare: () => null,
        redeem: () => ({ status: 404, error: "not found" }),
        resolveGuestToken: () => null,
      },
      onStateChanged: () => {},
      createProvider: () => fakeProvider,
      verifyOrigin: async () => {
        verifyCount += 1;
        if (verifyCount === 2) {
          await new Promise<void>((r) => {
            gate.release = r;
            gate.entered?.();
          });
        }
        return {
          ok: true,
          verification: { guestPage: "ok", redeemPath: "ok", liveSocket: "ok" },
        };
      },
      livenessIntervalMs: 0,
    });

    await controller.configureRelay({
      url: "https://share.example.com",
      routingMode: "single-host",
      token: "ompui_rly_test",
    });
    const started = await controller.start({ provider: "relay", disclosureAccepted: true });
    expect(started.status).toBe("reachable");

    // Fire reconnect, wait until reconnect verification is actively in flight, then stop()
    savedCallbacks!.onInterrupted("drop", "retry");
    savedCallbacks!.onReconnected("https://share.example.com");
    await enteredSecondVerify;
    const stopPromise = controller.stop();
    gate.release?.();
    await stopPromise;
    expect(controller.getState().status).toBe("stopped");
    expect(controller.getState().publicOrigin).toBeNull();
  });

  it("aborts start() immediately without running verification when stop() is called during provider.start()", async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ms-cancel-start-"));
    let verifyCalled = false;
    let providerStopped = false;
    const gate: { entered: (() => void) | null; finishStart: (() => void) | null } = {
      entered: null,
      finishStart: null,
    };
    const enteredStart = new Promise<void>((r) => {
      gate.entered = r;
    });

    const slowProvider: ManagedShareProvider = {
      kind: "relay",
      async start() {
        await new Promise<void>((r) => {
          gate.finishStart = r;
          gate.entered?.();
        });
        return { publicOrigin: "https://share.example.com" };
      },
      async stop() {
        providerStopped = true;
        gate.finishStart?.();
      },
    };

    controller = new ManagedShareController({
      dataDir: tmpDir,
      cipher: makeCipher(true),
      host: {
        handlers: () => ({ request: {}, notify: {} }) as unknown as ChannelTable,
        addSink: () => () => {},
      },
      webRoot: "",
      nativeShare: {
        enabled: () => true,
        lookupShare: () => null,
        redeem: () => ({ status: 404, error: "not found" }),
        resolveGuestToken: () => null,
      },
      onStateChanged: () => {},
      createProvider: () => slowProvider,
      verifyOrigin: async () => {
        verifyCalled = true;
        return {
          ok: true,
          verification: { guestPage: "ok", redeemPath: "ok", liveSocket: "ok" },
        };
      },
      livenessIntervalMs: 0,
    });

    await controller.configureRelay({
      url: "https://share.example.com",
      routingMode: "single-host",
      token: "ompui_rly_test",
    });

    const startPromise = controller.start({ provider: "relay", disclosureAccepted: true });
    await enteredStart;
    const stopped = await controller.stop();
    await startPromise;

    expect(providerStopped).toBe(true);
    expect(verifyCalled).toBe(false);
    expect(stopped.status).toBe("stopped");
    expect(controller.getState().status).toBe("stopped");
  });

  it("aborts cloudflared DNS wait immediately and transitions to stopped when provider exits mid-startup", async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ms-cf-exit-"));
    let savedCallbacks: ManagedShareProviderCallbacks | null = null;
    let dnsWaitAborted = false;
    const enteredDnsWait = Promise.withResolvers<void>();

    const fakeProvider: ManagedShareProvider = {
      kind: "cloudflared",
      async start(_guestPort, callbacks) {
        savedCallbacks = callbacks;
        callbacks.onReady("https://crash-mid-dns.trycloudflare.com");
        return { publicOrigin: "https://crash-mid-dns.trycloudflare.com" };
      },
      async stop() {},
    };

    controller = new ManagedShareController({
      dataDir: tmpDir,
      cipher: makeCipher(true),
      host: {
        handlers: () => ({ request: {}, notify: {} }) as unknown as ChannelTable,
        addSink: () => () => {},
      },
      webRoot: "",
      nativeShare: {
        enabled: () => true,
        lookupShare: () => null,
        redeem: () => ({ status: 404, error: "not found" }),
        resolveGuestToken: () => null,
      },
      onStateChanged: () => {},
      createProvider: () => fakeProvider,
      waitForCloudflaredDns: async (_origin, opts) => {
        enteredDnsWait.resolve();
        const done = Promise.withResolvers<void>();
        opts?.signal?.addEventListener(
          "abort",
          () => {
            dnsWaitAborted = true;
            done.resolve();
          },
          { once: true },
        );
        await done.promise;
        return { status: "aborted", elapsedMs: 10 };
      },
      livenessIntervalMs: 0,
    });

    const startPromise = controller.start({ provider: "cloudflared", disclosureAccepted: true });
    await enteredDnsWait.promise;

    savedCallbacks!.onInterrupted(
      "Cloudflare Quick Tunnel exited unexpectedly (code=1)",
      "Click Start new tunnel to generate a new link.",
    );

    const finalState = await startPromise;
    expect(dnsWaitAborted).toBe(true);
    expect(finalState.status).toBe("stopped");
    expect(finalState.error).toBe("Cloudflare Quick Tunnel exited unexpectedly (code=1)");
    expect(finalState.recoveryHint).toBe("Click Start new tunnel to generate a new link.");
  });

  it("surfaces Cloudflare DNS timeout error cleanly when waitForCloudflaredDns times out", async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ms-cf-timeout-"));
    const phases: Array<string | null> = [];

    const fakeProvider: ManagedShareProvider = {
      kind: "cloudflared",
      async start(_guestPort, callbacks) {
        callbacks.onReady("https://slow-dns.trycloudflare.com");
        return { publicOrigin: "https://slow-dns.trycloudflare.com" };
      },
      async stop() {},
    };

    controller = new ManagedShareController({
      dataDir: tmpDir,
      cipher: makeCipher(true),
      host: {
        handlers: () => ({ request: {}, notify: {} }) as unknown as ChannelTable,
        addSink: () => () => {},
      },
      webRoot: "",
      nativeShare: {
        enabled: () => true,
        lookupShare: () => null,
        redeem: () => ({ status: 404, error: "not found" }),
        resolveGuestToken: () => null,
      },
      onStateChanged: (s) => phases.push(s.phaseDetail),
      createProvider: () => fakeProvider,
      waitForCloudflaredDns: async (_origin, opts) => {
        opts?.onProgress?.({ checks: 1, lastCheckedAtMs: Date.now(), lastAnswer: "unpublished" });
        return { status: "timeout", elapsedMs: 1_800_000 };
      },
      livenessIntervalMs: 0,
    });

    const finalState = await controller.start({
      provider: "cloudflared",
      disclosureAccepted: true,
    });
    expect(phases).toContain("Waiting for Cloudflare DNS to publish hostname…");
    expect(finalState.status).toBe("stopped");
    expect(finalState.error).toBe(
      "Cloudflare had not published this tunnel's hostname after 30 minutes",
    );
    expect(finalState.recoveryHint).toContain("starts a new tunnel with a new hostname");
    expect(finalState.cloudflaredStartup).toBeNull();
  });

  it("publishes DNS progress, then stop() during the wait settles as stopped without an error", async () => {
    const states: ManagedShareState[] = [];
    const lines: string[] = [];
    const waiting = Promise.withResolvers<void>();
    const ctrl = makeCloudflaredController({
      onStateChanged: (s) => states.push(s),
      log: (line) => lines.push(line),
      waitForCloudflaredDns: async (_origin, opts) => {
        opts?.onProgress?.({ checks: 1, lastCheckedAtMs: 111, lastAnswer: "unpublished" });
        opts?.onProgress?.({ checks: 2, lastCheckedAtMs: 222, lastAnswer: "unreachable" });
        const aborted = Promise.withResolvers<void>();
        opts?.signal?.addEventListener("abort", () => aborted.resolve(), { once: true });
        waiting.resolve();
        await aborted.promise;
        return { status: "aborted", elapsedMs: 10 };
      },
    });

    const started = ctrl.start({ provider: "cloudflared", disclosureAccepted: true });
    await waiting.promise;
    // Earlier emissions keep the values they were sent with.
    expect(
      states.flatMap((s) => (s.cloudflaredStartup?.dns ? [s.cloudflaredStartup.dns] : [])),
    ).toMatchObject([
      { source: "authoritative", checks: 0, lastAnswer: null },
      { checks: 1, lastCheckedAtMs: 111, lastAnswer: "unpublished" },
      { checks: 2, lastCheckedAtMs: 222, lastAnswer: "unreachable" },
    ]);

    const stopped = await ctrl.stop();
    await started;
    expect(stopped).toMatchObject({ status: "stopped", error: null, cloudflaredStartup: null });
    expect(lines).toEqual([
      "[managed-share] tunnel ready provider=cloudflared origin=https://demo.trycloudflare.com",
      "[managed-share] dns aborted origin=https://demo.trycloudflare.com elapsedMs=10 checks=2",
    ]);
  });

  it("clears startup progress once the tunnel is reachable", async () => {
    const states: ManagedShareState[] = [];
    const ctrl = makeCloudflaredController({
      onStateChanged: (s) => states.push(s),
      verifyOrigin: async () => ({
        ok: true,
        verification: { guestPage: "ok", redeemPath: "ok", liveSocket: "ok" },
      }),
    });

    const reachable = await ctrl.start({ provider: "cloudflared", disclosureAccepted: true });
    expect(states[0].cloudflaredStartup).toEqual({
      tunnel: "starting",
      edgeLocation: null,
      dns: null,
    });
    expect(reachable).toMatchObject({ status: "reachable", cloudflaredStartup: null });
  });

  it("gives the system DNS path the rest of the 30 minutes", async () => {
    const ctrl = makeCloudflaredController({
      waitForCloudflaredDns: async () => ({ status: "fallback", elapsedMs: 10_000 }),
    });
    const activeProbe = (): { expiresAtMs: number } | null =>
      (ctrl as unknown as { activeProbe: { expiresAtMs: number } | null }).activeProbe;

    const started = ctrl.start({ provider: "cloudflared", disclosureAccepted: true });
    // The 5s initial delay is running, so nothing has touched the network yet.
    await vi.waitFor(() => expect(activeProbe()).not.toBeNull());
    expect(activeProbe()!.expiresAtMs - Date.now()).toBeGreaterThan(29 * 60_000);
    expect(ctrl.getState().cloudflaredStartup?.dns?.source).toBe("system");
    await ctrl.stop();
    await started;
  });

  it("mints probe challenge only after cloudflared DNS wait completes", async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ms-cf-challenge-"));
    let activeProbeDuringDnsWait = false;

    const fakeProvider: ManagedShareProvider = {
      kind: "cloudflared",
      async start(_guestPort, callbacks) {
        callbacks.onReady("https://nonexistent.invalid");
        return { publicOrigin: "https://nonexistent.invalid" };
      },
      async stop() {},
    };

    controller = new ManagedShareController({
      dataDir: tmpDir,
      cipher: makeCipher(true),
      host: {
        handlers: () => ({ request: {}, notify: {} }) as unknown as ChannelTable,
        addSink: () => () => {},
      },
      webRoot: "",
      nativeShare: {
        enabled: () => true,
        lookupShare: () => null,
        redeem: () => ({ status: 404, error: "not found" }),
        resolveGuestToken: () => null,
      },
      onStateChanged: () => {},
      createProvider: () => fakeProvider,
      waitForCloudflaredDns: async () => {
        activeProbeDuringDnsWait =
          (controller as unknown as { activeProbe: unknown }).activeProbe !== null;
        return { status: "timeout", elapsedMs: 5 };
      },
      livenessIntervalMs: 0,
    });

    await controller.start({ provider: "cloudflared", disclosureAccepted: true });
    expect(activeProbeDuringDnsWait).toBe(false);
  });

  it("skips waitForCloudflaredDns for cloudflared-named and supports login, configure, and disconnect", async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ms-cf-named-"));
    const waitForDns = vi.fn(async () => ({ status: "ready" as const, elapsedMs: 1 }));
    const deleteRemote = vi.fn(async () => {});
    const fakeProvider: ManagedShareProvider = {
      kind: "cloudflared-named",
      async start(_guestPort, callbacks) {
        callbacks.onReady("https://share.example.com");
        return { publicOrigin: "https://share.example.com" };
      },
      async stop() {},
    };

    controller = new ManagedShareController({
      dataDir: tmpDir,
      cipher: makeCipher(true),
      host: {
        handlers: () => ({ request: {}, notify: {} }) as unknown as ChannelTable,
        addSink: () => () => {},
      },
      webRoot: "",
      nativeShare: {
        enabled: () => true,
        lookupShare: () => null,
        redeem: () => ({ status: 404, error: "not found" }),
        resolveGuestToken: () => null,
      },
      onStateChanged: () => {},
      createProvider: () => fakeProvider,
      verifyOrigin: async () => ({
        ok: true,
        verification: { guestPage: "ok", redeemPath: "ok", liveSocket: "ok" },
      }),
      waitForCloudflaredDns: waitForDns,
      resolveCloudflaredBinaryImpl: () => ({ path: "/usr/bin/cloudflared", source: "system" }),
      runCloudflaredLoginImpl: async () => ({
        certPem: "cert-pem-body",
        accountId: "acc-1",
        zoneId: "zone-1",
        zoneHint: "example.com",
      }),
      deleteCloudflaredTunnelImpl: deleteRemote,
      livenessIntervalMs: 0,
    });

    const loggedIn = await controller.startCloudflaredLogin({});
    expect(loggedIn.cloudflaredNamedConfig.signedIn).toBe(true);
    expect(loggedIn.cloudflaredNamedConfig.zoneHint).toBe("example.com");

    const configured = await controller.configureCloudflaredNamed({
      hostname: "share.example.com",
      overwriteDns: false,
    });
    expect(configured.cloudflaredNamedConfig.hostname).toBe("share.example.com");

    const started = await controller.start({
      provider: "cloudflared-named",
      disclosureAccepted: true,
    });
    expect(started.status).toBe("reachable");
    expect(started.activeProvider).toBe("cloudflared-named");
    expect(started.publicOrigin).toBe("https://share.example.com");
    expect(waitForDns).not.toHaveBeenCalled();

    const disconnected = await controller.disconnectCloudflared({ scope: "account" });
    expect(disconnected.status).toBe("stopped");
    expect(disconnected.cloudflaredNamedConfig.signedIn).toBe(false);
    expect(disconnected.cloudflaredNamedConfig.accountId).toBeNull();
  });

  it("resets sticky sessionOnlyNamedSecrets when signing in with an available keyring", async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ms-cf-sticky-"));
    controller = new ManagedShareController({
      dataDir: tmpDir,
      cipher: makeCipher(true),
      host: {
        handlers: () => ({ request: {}, notify: {} }) as unknown as ChannelTable,
        addSink: () => () => {},
      },
      webRoot: "",
      nativeShare: {
        enabled: () => true,
        lookupShare: () => null,
        redeem: () => ({ status: 404, error: "not found" }),
        resolveGuestToken: () => null,
      },
      onStateChanged: () => {},
      resolveCloudflaredBinaryImpl: () => ({ path: "/usr/bin/cloudflared", source: "system" }),
      runCloudflaredLoginImpl: async () => ({
        certPem: "cert-pem-body",
        accountId: "acc-1",
        zoneId: "zone-1",
        zoneHint: "example.com",
      }),
      livenessIntervalMs: 0,
    });

    const ramOnly = await controller.startCloudflaredLogin({ sessionOnlySecrets: true });
    expect(ramOnly.cloudflaredNamedConfig.sessionOnlySecrets).toBe(true);

    const persisted = await controller.startCloudflaredLogin({ sessionOnlySecrets: false });
    expect(persisted.cloudflaredNamedConfig.sessionOnlySecrets).toBe(false);
    expect(persisted.cloudflaredNamedConfig.signedIn).toBe(true);
  });

  it("refuses to create an orphaned tunnel when saved tunnel credentials cannot be decrypted", async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ms-cf-unreadable-creds-"));
    const goodCipher = makeCipher(true);
    const certBlob = goodCipher.encrypt("cert-pem").toString("base64");
    const badCredsBlob = Buffer.from("corrupted-blob", "utf8").toString("base64");
    fs.writeFileSync(
      path.join(tmpDir, "managed-share.json"),
      JSON.stringify({
        version: 1,
        selectedProvider: "cloudflared-named",
        relay: { url: "", routingMode: "single-host", subdomain: "", encryptedToken: null },
        cloudflaredNamed: {
          hostname: "share.example.com",
          overwriteDns: false,
          accountId: "acc-1",
          zoneId: "zone-1",
          zoneHint: null,
          tunnelId: "tid-old",
          tunnelName: "omp-ui-old",
          routedHostname: "share.example.com",
          encryptedOriginCert: certBlob,
          encryptedTunnelCreds: badCredsBlob,
        },
      }),
      "utf8",
    );

    const selectiveCipher: KeyCipher = {
      ...goodCipher,
      available: true,
      encrypt: (plain) => goodCipher.encrypt(plain),
      decrypt: (buf) => {
        if (buf.toString("utf8") === "corrupted-blob") {
          throw new Error("decryption failed");
        }
        return goodCipher.decrypt(buf);
      },
    };

    controller = new ManagedShareController({
      dataDir: tmpDir,
      cipher: selectiveCipher,
      host: {
        handlers: () => ({ request: {}, notify: {} }) as unknown as ChannelTable,
        addSink: () => () => {},
      },
      webRoot: "",
      nativeShare: {
        enabled: () => true,
        lookupShare: () => null,
        redeem: () => ({ status: 404, error: "not found" }),
        resolveGuestToken: () => null,
      },
      onStateChanged: () => {},
      livenessIntervalMs: 0,
    });

    const state = await controller.start({
      provider: "cloudflared-named",
      disclosureAccepted: true,
    });
    expect(state.status).toBe("stopped");
    expect(state.error).toContain("Saved Cloudflare tunnel credentials could not be decrypted");
    expect(state.recoveryHint).toContain("Reset tunnel");
  });

  it("refuses login while a tunnel is active and best-effort deletes old remote tunnel on account switch", async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ms-cf-switch-"));
    const deleteRemote = vi.fn(async () => {});
    let loginCount = 0;
    const fakeProvider: ManagedShareProvider = {
      kind: "cloudflared-named",
      async start(_guestPort, callbacks) {
        callbacks.onReady("https://share.example.com");
        return { publicOrigin: "https://share.example.com" };
      },
      async stop() {},
    };

    controller = new ManagedShareController({
      dataDir: tmpDir,
      cipher: makeCipher(true),
      host: {
        handlers: () => ({ request: {}, notify: {} }) as unknown as ChannelTable,
        addSink: () => () => {},
      },
      webRoot: "",
      nativeShare: {
        enabled: () => true,
        lookupShare: () => null,
        redeem: () => ({ status: 404, error: "not found" }),
        resolveGuestToken: () => null,
      },
      onStateChanged: () => {},
      createProvider: () => fakeProvider,
      verifyOrigin: async () => ({
        ok: true,
        verification: { guestPage: "ok", redeemPath: "ok", liveSocket: "ok" },
      }),
      resolveCloudflaredBinaryImpl: () => ({ path: "/usr/bin/cloudflared", source: "system" }),
      runCloudflaredLoginImpl: async () => {
        loginCount += 1;
        return {
          certPem: `cert-pem-${loginCount}`,
          accountId: `acc-${loginCount}`,
          zoneId: `zone-${loginCount}`,
          zoneHint: null,
        };
      },
      deleteCloudflaredTunnelImpl: deleteRemote,
      livenessIntervalMs: 0,
    });

    await controller.startCloudflaredLogin({});
    await controller.configureCloudflaredNamed({ hostname: "share.example.com" });
    await controller.start({ provider: "cloudflared-named", disclosureAccepted: true });

    // Login while active fails fast instead of stalling
    const blocked = await controller.startCloudflaredLogin({});
    expect(blocked.cloudflaredLogin.error).toContain("Stop active public HTTPS");

    await controller.stop();

    // Seed a tunnelId on acc-1 then switch to acc-2 via login
    (
      controller as unknown as {
        store: { saveCloudflaredTunnel: (i: { tunnelId: string; tunnelName: string; credsJson: string }) => void };
      }
    ).store.saveCloudflaredTunnel({
      tunnelId: "tid-old",
      tunnelName: "omp-ui-old",
      credsJson: '{"TunnelID":"tid-old"}',
    });

    const switched = await controller.startCloudflaredLogin({});
    expect(deleteRemote).toHaveBeenCalledWith(
      expect.objectContaining({ certPem: "cert-pem-1", tunnelId: "tid-old" }),
    );
    expect(switched.cloudflaredNamedConfig.accountId).toBe("acc-2");
    expect(switched.cloudflaredNamedConfig.tunnelId).toBeNull();
  });
});
