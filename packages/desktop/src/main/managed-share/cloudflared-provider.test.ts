import type { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import {
  CloudflaredManagedShareProvider,
  type CloudflaredProviderOptions,
} from "./cloudflared-provider";
import type { ManagedShareProviderCallbacks } from "./provider";

interface FakeChild extends EventEmitter {
  stdout: PassThrough;
  stderr: PassThrough;
  exitCode: number | null;
  killed: boolean;
  kill: (signal?: NodeJS.Signals | number) => boolean;
}

function createFakeChild(): FakeChild {
  const emitter = new EventEmitter() as FakeChild;
  emitter.stdout = new PassThrough();
  emitter.stderr = new PassThrough();
  emitter.exitCode = null;
  emitter.killed = false;
  emitter.kill = (signal?: NodeJS.Signals | number) => {
    emitter.killed = true;
    if (emitter.exitCode === null) {
      emitter.exitCode = 0;
      emitter.emit("exit", null, typeof signal === "string" ? signal : "SIGTERM");
    }
    return true;
  };
  return emitter;
}

function makeCallbacks() {
  const phases: string[] = [];
  const ready: string[] = [];
  const interrupted: Array<{ reason: string; hint: string }> = [];
  const callbacks: ManagedShareProviderCallbacks = {
    onPhase: (detail) => phases.push(detail),
    onReady: (origin) => ready.push(origin),
    onInterrupted: (reason, hint) => interrupted.push({ reason, hint }),
    onReconnected: () => {},
  };
  return { callbacks, phases, ready, interrupted };
}

describe("CloudflaredManagedShareProvider", () => {
  it("waits for Registered tunnel connection after URL is printed before resolving", async () => {
    const child = createFakeChild();
    const { callbacks, phases, ready } = makeCallbacks();
    const provider = new CloudflaredManagedShareProvider({
      startupTimeoutMs: 5_000,
      registrationGraceMs: 5_000,
      resolveBinary: () => ({ path: "/usr/bin/cloudflared", source: "system" }),
      spawnImpl: (() => child) as unknown as typeof spawn,
    });

    let settled = false;
    const startPromise = provider.start(4321, callbacks).then((res) => {
      settled = true;
      return res;
    });

    child.stderr.write(
      "2026-12-28T00:00:00Z INF |  https://demo-tunnel.trycloudflare.com  |\n",
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(settled).toBe(false);
    expect(ready).toEqual([]);
    expect(phases).toContain("Registering Cloudflare Quick Tunnel connection…");

    child.stderr.write("2026-12-28T00:00:01Z INF Registered tunnel connection connIndex=0\n");
    const result = await startPromise;
    expect(result).toEqual({ publicOrigin: "https://demo-tunnel.trycloudflare.com" });
    expect(ready).toEqual(["https://demo-tunnel.trycloudflare.com"]);

    await provider.stop();
  });

  it("resolves immediately when Registered tunnel connection is logged before the URL", async () => {
    const child = createFakeChild();
    const { callbacks, ready } = makeCallbacks();
    const provider = new CloudflaredManagedShareProvider({
      startupTimeoutMs: 5_000,
      registrationGraceMs: 5_000,
      resolveBinary: () => ({ path: "/usr/bin/cloudflared", source: "system" }),
      spawnImpl: (() => child) as unknown as typeof spawn,
    });

    const startPromise = provider.start(4321, callbacks);
    child.stderr.write("2026-12-28T00:00:00Z INF Registered tunnel connection connIndex=0\n");
    child.stderr.write(
      "2026-12-28T00:00:01Z INF |  https://out-of-order.trycloudflare.com  |\n",
    );

    const result = await startPromise;
    expect(result).toEqual({ publicOrigin: "https://out-of-order.trycloudflare.com" });
    expect(ready).toEqual(["https://out-of-order.trycloudflare.com"]);

    await provider.stop();
  });

  it("falls back to resolving after registrationGraceMs if registration line never prints", async () => {
    const child = createFakeChild();
    const { callbacks, ready } = makeCallbacks();
    const provider = new CloudflaredManagedShareProvider({
      startupTimeoutMs: 5_000,
      registrationGraceMs: 40,
      resolveBinary: () => ({ path: "/usr/bin/cloudflared", source: "system" }),
      spawnImpl: (() => child) as unknown as typeof spawn,
    });

    const startPromise = provider.start(4321, callbacks);
    child.stderr.write(
      "2026-12-28T00:00:00Z INF |  https://grace-fallback.trycloudflare.com  |\n",
    );

    const result = await startPromise;
    expect(result).toEqual({ publicOrigin: "https://grace-fallback.trycloudflare.com" });
    expect(ready).toEqual(["https://grace-fallback.trycloudflare.com"]);

    await provider.stop();
  });

  it("reports the edge location with a registered connection", async () => {
    const child = createFakeChild();
    const { callbacks } = makeCallbacks();
    const onTunnelState = vi.fn<NonNullable<CloudflaredProviderOptions["onTunnelState"]>>();
    const provider = new CloudflaredManagedShareProvider({
      onTunnelState,
      resolveBinary: () => ({ path: "/usr/bin/cloudflared", source: "system" }),
      spawnImpl: (() => child) as unknown as typeof spawn,
    });

    const startPromise = provider.start(4321, callbacks);
    child.stderr.write("2026-12-28T00:00:00Z INF |  https://edge.trycloudflare.com  |\n");
    child.stderr.write(
      "2026-12-28T00:00:01Z INF Registered tunnel connection connIndex=0 ip=198.41.200.1 location=iad15 protocol=quic\n",
    );
    await startPromise;
    expect(onTunnelState.mock.calls.map(([s]) => s)).toEqual([
      { tunnel: "registering", edgeLocation: null },
      { tunnel: "registered", edgeLocation: "iad15" },
    ]);

    await provider.stop();
  });

  it("reports unconfirmed after the grace period, then registered if the line arrives later", async () => {
    const child = createFakeChild();
    const { callbacks } = makeCallbacks();
    const onTunnelState = vi.fn<NonNullable<CloudflaredProviderOptions["onTunnelState"]>>();
    const provider = new CloudflaredManagedShareProvider({
      registrationGraceMs: 10,
      onTunnelState,
      resolveBinary: () => ({ path: "/usr/bin/cloudflared", source: "system" }),
      spawnImpl: (() => child) as unknown as typeof spawn,
    });

    const startPromise = provider.start(4321, callbacks);
    child.stderr.write("2026-12-28T00:00:00Z INF |  https://late.trycloudflare.com  |\n");
    await startPromise;
    expect(onTunnelState).toHaveBeenLastCalledWith({ tunnel: "unconfirmed", edgeLocation: null });

    child.stderr.write("2026-12-28T00:00:20Z INF Registered tunnel connection location=iad15\n");
    await vi.waitFor(() =>
      expect(onTunnelState).toHaveBeenLastCalledWith({
        tunnel: "registered",
        edgeLocation: "iad15",
      }),
    );

    await provider.stop();
  });

  it("surfaces HTTP 429 rate-limit error on early exit", async () => {
    const child = createFakeChild();
    const { callbacks } = makeCallbacks();
    const provider = new CloudflaredManagedShareProvider({
      startupTimeoutMs: 5_000,
      resolveBinary: () => ({ path: "/usr/bin/cloudflared", source: "system" }),
      spawnImpl: (() => child) as unknown as typeof spawn,
    });

    const startPromise = provider.start(4321, callbacks);
    child.stderr.write(
      "2026-12-28T00:00:00Z ERR failed to request quick Tunnel: 429 Too Many Requests\n",
    );
    child.exitCode = 1;
    child.emit("exit", 1, null);

    await expect(startPromise).rejects.toThrow(
      /rate-limited \(HTTP 429\):.*429 Too Many Requests/i,
    );
  });

  it("includes lastScrubbedLine on generic early exit", async () => {
    const child = createFakeChild();
    const { callbacks } = makeCallbacks();
    const provider = new CloudflaredManagedShareProvider({
      startupTimeoutMs: 5_000,
      resolveBinary: () => ({ path: "/usr/bin/cloudflared", source: "system" }),
      spawnImpl: (() => child) as unknown as typeof spawn,
    });

    const startPromise = provider.start(4321, callbacks);
    child.stderr.write("2026-12-28T00:00:00Z ERR failed to connect to edge\n");
    child.exitCode = 1;
    child.emit("exit", 1, null);

    await expect(startPromise).rejects.toThrow(
      /cloudflared exited before publishing a tunnel URL \(code=1, signal=null\):.*failed to connect to edge/,
    );
  });

  it("cancels cleanly when stop() is called while waiting for registration", async () => {
    const child = createFakeChild();
    const { callbacks, ready } = makeCallbacks();
    const onReadySpy = vi.fn(callbacks.onReady);
    callbacks.onReady = onReadySpy;

    const provider = new CloudflaredManagedShareProvider({
      startupTimeoutMs: 5_000,
      registrationGraceMs: 5_000,
      resolveBinary: () => ({ path: "/usr/bin/cloudflared", source: "system" }),
      spawnImpl: (() => child) as unknown as typeof spawn,
    });

    const startPromise = provider.start(4321, callbacks);
    child.stderr.write(
      "2026-12-28T00:00:00Z INF |  https://cancel-me.trycloudflare.com  |\n",
    );
    await new Promise((r) => setTimeout(r, 15));

    await provider.stop();
    await expect(startPromise).rejects.toThrow(/cloudflared exited before publishing a tunnel URL/);
    expect(ready).toEqual([]);
    expect(onReadySpy).not.toHaveBeenCalled();
  });
});
