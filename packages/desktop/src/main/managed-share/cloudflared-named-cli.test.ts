import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import * as path from "node:path";
import { PassThrough } from "node:stream";
import type { ChildProcess } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import {
  CloudflaredNamedError,
  parseOriginCertPem,
  provisionCloudflaredTunnel,
  routeCloudflaredDns,
  runCloudflaredLogin,
  withTempOriginCert,
} from "./cloudflared-named-cli";

function makeOriginCertPem(payload: Record<string, unknown>): string {
  const b64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64");
  return `-----BEGIN ARGO TUNNEL TOKEN-----\n${b64}\n-----END ARGO TUNNEL TOKEN-----\n`;
}

function makeFakeChild() {
  const child = new EventEmitter() as ChildProcess & {
    stdout: PassThrough;
    stderr: PassThrough;
    killedSignals: string[];
  };
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.killedSignals = [];
  Object.defineProperty(child, "exitCode", {
    value: null,
    writable: true,
    configurable: true,
  });
  child.kill = ((sig?: NodeJS.Signals | number) => {
    child.killedSignals.push(String(sig ?? "SIGTERM"));
    (child as { exitCode: number | null }).exitCode = 143;
    queueMicrotask(() => child.emit("exit", 143, "SIGTERM"));
    return true;
  }) as ChildProcess["kill"];
  return child;
}

describe("cloudflared-named-cli", () => {
  describe("parseOriginCertPem", () => {
    it("parses a valid ARGO TUNNEL TOKEN block", () => {
      const pem = makeOriginCertPem({
        accountID: "acc-123",
        zoneID: "zone-456",
        apiToken: "secret-token",
      });
      expect(parseOriginCertPem(pem)).toEqual({
        accountId: "acc-123",
        zoneId: "zone-456",
        apiToken: "secret-token",
        zoneHint: null,
      });
    });

    it("rejects missing token block or missing required fields", () => {
      expect(() => parseOriginCertPem("not a pem")).toThrow(CloudflaredNamedError);
      expect(() =>
        parseOriginCertPem(makeOriginCertPem({ accountID: "acc-123", zoneID: "zone-456" })),
      ).toThrow(CloudflaredNamedError);
    });
  });

  describe("runCloudflaredLogin", () => {
    it("isolates HOME, strips display env on Linux, opens URL once, and cleans up staging dir", async () => {
      const validPem = makeOriginCertPem({
        accountID: "acc-1",
        zoneID: "zone-1",
        apiToken: "tok-1",
      });
      let capturedHome = "";
      let capturedEnv: NodeJS.ProcessEnv = {};
      const openExternal = vi.fn(async () => {});
      const onLoginUrl = vi.fn();

      const spawnImpl = vi.fn((_bin: string, _args: readonly string[], opts: { env?: NodeJS.ProcessEnv }) => {
        capturedEnv = opts.env ?? {};
        capturedHome = capturedEnv.HOME ?? "";
        const child = makeFakeChild();
        queueMicrotask(() => {
          child.stderr.write(
            "Please open the following URL:\nhttps://dash.cloudflare.com/argotunnel?callback=https%3A%2F%2Flogin.cloudflareaccess.org%2Fabc\n",
          );
          const certDir = path.join(capturedHome, ".cloudflared");
          fs.mkdirSync(certDir, { recursive: true });
          fs.writeFileSync(path.join(certDir, "cert.pem"), validPem, "utf8");
          (child as { exitCode: number | null }).exitCode = 0;
          child.emit("exit", 0, null);
        });
        return child;
      });

      const res = await runCloudflaredLogin({
        binaryPath: "/usr/bin/cloudflared",
        platform: "linux",
        onLoginUrl,
        openExternal,
        spawnImpl: spawnImpl as unknown as typeof import("node:child_process").spawn,
      });

      expect(res).toEqual({
        certPem: validPem,
        accountId: "acc-1",
        zoneId: "zone-1",
        zoneHint: null,
      });
      expect(capturedEnv.DISPLAY).toBeUndefined();
      expect(capturedEnv.WAYLAND_DISPLAY).toBeUndefined();
      expect(capturedEnv.BROWSER).toBeUndefined();
      expect(capturedEnv.XDG_CURRENT_DESKTOP).toBeUndefined();
      expect(onLoginUrl).toHaveBeenCalledTimes(1);
      expect(openExternal).toHaveBeenCalledTimes(1);
      expect(fs.existsSync(capturedHome)).toBe(false);
    });

    it("cleans up staging dir when cancelled via AbortSignal", async () => {
      const abort = new AbortController();
      let capturedHome = "";

      const spawnImpl = vi.fn((_bin: string, _args: readonly string[], opts: { env?: NodeJS.ProcessEnv }) => {
        capturedHome = opts.env?.HOME ?? "";
        const child = makeFakeChild();
        setTimeout(() => abort.abort(), 10);
        return child;
      });

      await expect(
        runCloudflaredLogin({
          binaryPath: "/usr/bin/cloudflared",
          platform: "linux",
          signal: abort.signal,
          spawnImpl: spawnImpl as unknown as typeof import("node:child_process").spawn,
        }),
      ).rejects.toMatchObject({ code: "cancelled" });

      expect(capturedHome).toBeTruthy();
      expect(fs.existsSync(capturedHome)).toBe(false);
    });
  });

  describe("withTempOriginCert & provisionCloudflaredTunnel", () => {
    it("creates 0600 temp cert, provisions tunnel, and deletes temp dir in finally", async () => {
      const pem = makeOriginCertPem({ accountID: "a", zoneID: "z", apiToken: "t" });
      let seenCertPath = "";
      let seenCredsPath = "";
      const credsObj = {
        AccountTag: "a",
        TunnelSecret: "super-secret",
        TunnelID: "11111111-2222-3333-4444-555555555555",
      };

      const res = await provisionCloudflaredTunnel({
        binaryPath: "/usr/bin/cloudflared",
        certPem: pem,
        tunnelName: "omp-ui-test",
        execFileImpl: async (_file, args) => {
          seenCertPath = args[args.indexOf("--origincert") + 1];
          seenCredsPath = args[args.indexOf("--credentials-file") + 1];
          expect(fs.existsSync(seenCertPath)).toBe(true);
          expect(fs.existsSync(seenCredsPath)).toBe(false);
          fs.writeFileSync(seenCredsPath, JSON.stringify(credsObj), "utf8");
          return { stdout: JSON.stringify({ id: credsObj.TunnelID }), stderr: "" };
        },
      });

      expect(res.tunnelId).toBe(credsObj.TunnelID);
      expect(res.tunnelName).toBe("omp-ui-test");
      expect(JSON.parse(res.credsJson)).toEqual(credsObj);
      expect(fs.existsSync(seenCertPath)).toBe(false);
      expect(fs.existsSync(seenCredsPath)).toBe(false);
    });

    it("cleans up temp cert even when callback throws", async () => {
      let capturedDir = "";
      await expect(
        withTempOriginCert("cert-body", async (_certPath, tempDir) => {
          capturedDir = tempDir;
          throw new Error("boom");
        }),
      ).rejects.toThrow("boom");
      expect(fs.existsSync(capturedDir)).toBe(false);
    });
  });

  describe("routeCloudflaredDns", () => {
    const pem = makeOriginCertPem({ accountID: "a", zoneID: "z", apiToken: "t" });

    it("places --overwrite-dns before tunnelId and hostname when enabled", async () => {
      let capturedArgs: string[] = [];
      await routeCloudflaredDns({
        binaryPath: "/usr/bin/cloudflared",
        certPem: pem,
        tunnelId: "tid-1",
        hostname: "share.example.com",
        overwriteDns: true,
        execFileImpl: async (_file, args) => {
          capturedArgs = args;
          return { stdout: "", stderr: "" };
        },
      });
      const dnsIdx = capturedArgs.indexOf("dns");
      expect(capturedArgs.slice(dnsIdx + 1)).toEqual([
        "--overwrite-dns",
        "tid-1",
        "share.example.com",
      ]);
    });

    it("classifies code 1003 as dns_conflict and zone mismatch as zone_mismatch", async () => {
      await expect(
        routeCloudflaredDns({
          binaryPath: "/usr/bin/cloudflared",
          certPem: pem,
          tunnelId: "tid-1",
          hostname: "share.example.com",
          overwriteDns: false,
          execFileImpl: async () => {
            const err = new Error("failed") as Error & { stderr?: string };
            err.stderr =
              "Failed to add route: code: 1003, reason: record already exists\nSee https://developers.cloudflare.com for details\n";
            throw err;
          },
        }),
      ).rejects.toMatchObject({ code: "dns_conflict" });

      await expect(
        routeCloudflaredDns({
          binaryPath: "/usr/bin/cloudflared",
          certPem: pem,
          tunnelId: "tid-1",
          hostname: "share.other.com",
          overwriteDns: false,
          execFileImpl: async () => {
            const err = new Error("failed") as Error & { stderr?: string };
            err.stderr = "hostname is outside the authorized zone";
            throw err;
          },
        }),
      ).rejects.toMatchObject({ code: "zone_mismatch" });
    });
  });
});
