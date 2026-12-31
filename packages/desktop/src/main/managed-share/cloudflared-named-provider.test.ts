import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import { PassThrough } from "node:stream";
import type { ChildProcess } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import { CloudflaredNamedManagedShareProvider } from "./cloudflared-named-provider";

const VALID_CERT_PEM = `-----BEGIN ARGO TUNNEL TOKEN-----\n${Buffer.from(
  JSON.stringify({ accountID: "acc-1", zoneID: "zone-1", apiToken: "tok-1" }),
).toString("base64")}\n-----END ARGO TUNNEL TOKEN-----\n`;

const VALID_CREDS_JSON = JSON.stringify({
  AccountTag: "acc-1",
  TunnelSecret: "secret-abc",
  TunnelID: "tid-1111",
});

function makeFakeChild() {
  const child = new EventEmitter() as ChildProcess & {
    stdout: PassThrough;
    stderr: PassThrough;
  };
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  Object.defineProperty(child, "exitCode", {
    value: null,
    writable: true,
    configurable: true,
  });
  child.kill = (() => {
    (child as { exitCode: number | null }).exitCode = 0;
    queueMicrotask(() => child.emit("exit", 0, null));
    return true;
  }) as ChildProcess["kill"];
  return child;
}

describe("CloudflaredNamedManagedShareProvider", () => {
  it("provisions, routes DNS, and spawns run with TUNNEL_CRED_CONTENTS on first start", async () => {
    const execCalls: string[][] = [];
    const onTunnelProvisioned = vi.fn();
    const onHostnameRouted = vi.fn();
    const onTunnelState = vi.fn();
    let spawnedEnv: NodeJS.ProcessEnv = {};
    let spawnedArgs: readonly string[] = [];

    const provider = new CloudflaredNamedManagedShareProvider({
      hostname: "share.example.com",
      overwriteDns: false,
      originCertPem: VALID_CERT_PEM,
      tunnelId: null,
      tunnelCredsJson: null,
      routedHostname: null,
      resolveBinary: () => ({ path: "/usr/bin/cloudflared", source: "system" }),
      execFileImpl: async (_file, args) => {
        execCalls.push(args);
        if (args.includes("create")) {
          const credsPath = args[args.indexOf("--credentials-file") + 1];
          fs.writeFileSync(credsPath, VALID_CREDS_JSON, "utf8");
          return { stdout: JSON.stringify({ id: "tid-1111" }), stderr: "" };
        }
        return { stdout: "", stderr: "" };
      },
      spawnImpl: ((_bin: string, args: readonly string[], opts: { env?: NodeJS.ProcessEnv }) => {
        spawnedArgs = args;
        spawnedEnv = opts.env ?? {};
        const child = makeFakeChild();
        queueMicrotask(() => {
          child.stderr.write("INF Registered tunnel connection connIndex=0 location=iad15\n");
        });
        return child;
      }) as unknown as typeof import("node:child_process").spawn,
      onTunnelProvisioned,
      onHostnameRouted,
      onTunnelState,
    });

    const onReady = vi.fn();
    const result = await provider.start(4321, {
      onPhase: () => {},
      onReady,
      onInterrupted: () => {},
      onReconnected: () => {},
    });

    expect(result).toEqual({ publicOrigin: "https://share.example.com" });
    expect(onReady).toHaveBeenCalledWith("https://share.example.com");
    expect(execCalls.length).toBe(2);
    expect(onTunnelProvisioned).toHaveBeenCalledTimes(1);
    expect(onHostnameRouted).toHaveBeenCalledWith("share.example.com");
    expect(spawnedEnv.TUNNEL_CRED_CONTENTS).toBe(VALID_CREDS_JSON);
    expect(spawnedArgs).toContain("http://127.0.0.1:4321");
    expect(spawnedArgs).toContain("tid-1111");
    expect(onTunnelState).toHaveBeenCalledWith({ tunnel: "registered", edgeLocation: "iad15" });
    await provider.stop();
  });

  it("skips create and route dns on second start when tunnel and hostname match", async () => {
    const execFileImpl = vi.fn(async () => ({ stdout: "", stderr: "" }));
    const provider = new CloudflaredNamedManagedShareProvider({
      hostname: "share.example.com",
      overwriteDns: false,
      originCertPem: null,
      tunnelId: "tid-1111",
      tunnelCredsJson: VALID_CREDS_JSON,
      routedHostname: "share.example.com",
      resolveBinary: () => ({ path: "/usr/bin/cloudflared", source: "system" }),
      execFileImpl,
      spawnImpl: (() => {
        const child = makeFakeChild();
        queueMicrotask(() => {
          child.stderr.write("INF Registered tunnel connection connIndex=0 location=ord02\n");
        });
        return child;
      }) as unknown as typeof import("node:child_process").spawn,
    });

    const result = await provider.start(5555, {
      onPhase: () => {},
      onReady: () => {},
      onInterrupted: () => {},
      onReconnected: () => {},
    });

    expect(result).toEqual({ publicOrigin: "https://share.example.com" });
    expect(execFileImpl).not.toHaveBeenCalled();
    await provider.stop();
  });

  it("runs only route dns when hostname changes on an existing tunnel", async () => {
    const execCalls: string[][] = [];
    const provider = new CloudflaredNamedManagedShareProvider({
      hostname: "new.example.com",
      overwriteDns: false,
      originCertPem: VALID_CERT_PEM,
      tunnelId: "tid-1111",
      tunnelCredsJson: VALID_CREDS_JSON,
      routedHostname: "old.example.com",
      resolveBinary: () => ({ path: "/usr/bin/cloudflared", source: "system" }),
      execFileImpl: async (_file, args) => {
        execCalls.push(args);
        return { stdout: "", stderr: "" };
      },
      spawnImpl: (() => {
        const child = makeFakeChild();
        queueMicrotask(() => {
          child.stderr.write("INF Registered tunnel connection connIndex=0 location=iad15\n");
        });
        return child;
      }) as unknown as typeof import("node:child_process").spawn,
    });

    await provider.start(5555, {
      onPhase: () => {},
      onReady: () => {},
      onInterrupted: () => {},
      onReconnected: () => {},
    });

    expect(execCalls.length).toBe(1);
    expect(execCalls[0]).toContain("route");
    expect(execCalls[0]).toContain("new.example.com");
    await provider.stop();
  });

  it("classifies early tunnel-not-found exit as tunnel_missing and unexpected exit as interrupted", async () => {
    const missingProvider = new CloudflaredNamedManagedShareProvider({
      hostname: "share.example.com",
      overwriteDns: false,
      originCertPem: null,
      tunnelId: "tid-deleted",
      tunnelCredsJson: VALID_CREDS_JSON,
      routedHostname: "share.example.com",
      resolveBinary: () => ({ path: "/usr/bin/cloudflared", source: "system" }),
      spawnImpl: (() => {
        const child = makeFakeChild();
        queueMicrotask(() => {
          child.stderr.write("ERR tunnel not found\nINF Tunnel server stopped\n");
          (child as { exitCode: number | null }).exitCode = 1;
          child.emit("exit", 1, null);
        });
        return child;
      }) as unknown as typeof import("node:child_process").spawn,
    });

    await expect(
      missingProvider.start(5555, {
        onPhase: () => {},
        onReady: () => {},
        onInterrupted: () => {},
        onReconnected: () => {},
      }),
    ).rejects.toMatchObject({ code: "tunnel_missing" });

    let activeChild: ReturnType<typeof makeFakeChild> | null = null;
    const onInterrupted = vi.fn();
    const dropProvider = new CloudflaredNamedManagedShareProvider({
      hostname: "share.example.com",
      overwriteDns: false,
      originCertPem: null,
      tunnelId: "tid-1111",
      tunnelCredsJson: VALID_CREDS_JSON,
      routedHostname: "share.example.com",
      resolveBinary: () => ({ path: "/usr/bin/cloudflared", source: "system" }),
      spawnImpl: (() => {
        activeChild = makeFakeChild();
        queueMicrotask(() => {
          activeChild!.stderr.write("INF Registered tunnel connection connIndex=0 location=iad15\n");
        });
        return activeChild;
      }) as unknown as typeof import("node:child_process").spawn,
    });

    await dropProvider.start(5555, {
      onPhase: () => {},
      onReady: () => {},
      onInterrupted,
      onReconnected: () => {},
    });

    activeChild!.emit("exit", 1, null);
    expect(onInterrupted).toHaveBeenCalledWith(
      expect.stringContaining("Cloudflare Named Tunnel exited unexpectedly"),
      expect.stringContaining("Reconnect"),
    );
  });

  it("does not misclassify unrelated 404 startup noise as tunnel_missing and stops signal-killed child without hanging", async () => {
    const noisyProvider = new CloudflaredNamedManagedShareProvider({
      hostname: "share.example.com",
      overwriteDns: false,
      originCertPem: null,
      tunnelId: "tid-1111",
      tunnelCredsJson: VALID_CREDS_JSON,
      routedHostname: "share.example.com",
      resolveBinary: () => ({ path: "/usr/bin/cloudflared", source: "system" }),
      spawnImpl: (() => {
        const child = makeFakeChild();
        queueMicrotask(() => {
          child.stderr.write("WRN metrics fetch returned 404\n");
          (child as { exitCode: number | null }).exitCode = 1;
          child.emit("exit", 1, null);
        });
        return child;
      }) as unknown as typeof import("node:child_process").spawn,
    });

    await expect(
      noisyProvider.start(5555, {
        onPhase: () => {},
        onReady: () => {},
        onInterrupted: () => {},
        onReconnected: () => {},
      }),
    ).rejects.not.toMatchObject({ code: "tunnel_missing" });

    // Signal-killed child (exitCode === null, signalCode === "SIGKILL") resolves stop() immediately
    const { stopCloudflaredChild } = await import("./cloudflared-shared");
    const killedChild = makeFakeChild();
    Object.defineProperty(killedChild, "signalCode", { value: "SIGKILL", configurable: true });
    killedChild.kill = vi.fn(() => false) as unknown as ChildProcess["kill"];
    await stopCloudflaredChild(killedChild, 5_000);
    expect(killedChild.kill).not.toHaveBeenCalled();
  });
});
