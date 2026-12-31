import { execFile, spawn, type ChildProcess } from "node:child_process";
import { X509Certificate } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { withoutAgentEnv } from "@omp-ui/core/child-env";
import {
  parseCloudflaredLoginUrl,
  scrubManagedShareLogLine,
} from "@omp-ui/core/managed-share";
import { stopCloudflaredChild } from "./cloudflared-shared";

export type CloudflaredNamedErrorCode =
  | "dns_conflict"
  | "zone_mismatch"
  | "auth_invalid"
  | "route_failed"
  | "tunnel_missing"
  | "provision_failed"
  | "login_failed"
  | "cancelled";

export class CloudflaredNamedError extends Error {
  readonly code: CloudflaredNamedErrorCode;
  readonly recoveryHint: string;

  constructor(code: CloudflaredNamedErrorCode, message: string, recoveryHint: string) {
    super(message);
    this.name = "CloudflaredNamedError";
    this.code = code;
    this.recoveryHint = recoveryHint;
  }
}

export interface ParsedOriginCert {
  accountId: string;
  zoneId: string;
  apiToken: string;
  zoneHint: string | null;
}

const ARGO_TOKEN_BLOCK_RE =
  /-----BEGIN ARGO TUNNEL TOKEN-----([\s\S]*?)-----END ARGO TUNNEL TOKEN-----/;
const X509_CERT_BLOCK_RE =
  /(-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----)/;

/**
 * Parses a Cloudflare `cert.pem` origin certificate. Requires an
 * `ARGO TUNNEL TOKEN` PEM block containing base64 JSON with `accountID`,
 * `zoneID`, and `apiToken`. Extracts an optional `zoneHint` from any legacy
 * X.509 `CERTIFICATE` SAN DNS entry.
 */
export function parseOriginCertPem(pem: string): ParsedOriginCert {
  const tokenMatch = ARGO_TOKEN_BLOCK_RE.exec(pem);
  if (!tokenMatch) {
    throw new CloudflaredNamedError(
      "login_failed",
      "Cloudflare origin certificate is missing the ARGO TUNNEL TOKEN block.",
      "Click Sign in with Cloudflare again to generate a fresh origin certificate.",
    );
  }
  const b64 = tokenMatch[1].replace(/\s+/g, "");
  let parsed: Record<string, unknown>;
  try {
    const jsonText = Buffer.from(b64, "base64").toString("utf8");
    const raw = JSON.parse(jsonText) as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error("not an object");
    }
    parsed = raw as Record<string, unknown>;
  } catch {
    throw new CloudflaredNamedError(
      "login_failed",
      "Cloudflare origin certificate token could not be decoded.",
      "Click Sign in with Cloudflare again to generate a fresh origin certificate.",
    );
  }

  const accountId = typeof parsed.accountID === "string" ? parsed.accountID.trim() : "";
  const zoneId = typeof parsed.zoneID === "string" ? parsed.zoneID.trim() : "";
  const apiToken = typeof parsed.apiToken === "string" ? parsed.apiToken.trim() : "";
  if (!accountId || !zoneId || !apiToken) {
    throw new CloudflaredNamedError(
      "login_failed",
      "Cloudflare origin certificate is missing required accountID, zoneID, or apiToken fields.",
      "Click Sign in with Cloudflare again and authorize a domain in your Cloudflare account.",
    );
  }

  let zoneHint: string | null = null;
  const certMatch = X509_CERT_BLOCK_RE.exec(pem);
  if (certMatch) {
    try {
      const cert = new X509Certificate(certMatch[1]);
      const san = cert.subjectAltName ?? "";
      const dnsEntries = san
        .split(",")
        .map((part) => part.trim())
        .filter((part) => part.startsWith("DNS:"))
        .map((part) => part.slice(4).trim().toLowerCase());
      const nonWildcard = dnsEntries.find((d) => d.length > 0 && !d.startsWith("*."));
      if (nonWildcard) {
        zoneHint = nonWildcard;
      } else {
        const wildcard = dnsEntries.find((d) => d.startsWith("*."));
        if (wildcard) zoneHint = wildcard.slice(2);
      }
    } catch {
      zoneHint = null;
    }
  }

  return { accountId, zoneId, apiToken, zoneHint };
}

export interface RunCloudflaredLoginOptions {
  binaryPath: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  onLoginUrl?: (url: string) => void;
  openExternal?: (url: string) => Promise<void>;
  platform?: NodeJS.Platform;
  spawnImpl?: typeof spawn;
}

export interface RunCloudflaredLoginResult {
  certPem: string;
  accountId: string;
  zoneId: string;
  zoneHint: string | null;
}

function buildIsolatedLoginEnv(stagingDir: string, platform: NodeJS.Platform): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...withoutAgentEnv() };
  if (platform === "win32") {
    env.USERPROFILE = stagingDir;
    const root = path.parse(stagingDir).root.replace(/\\$/, "");
    if (root.length >= 2 && root[1] === ":") {
      env.HOMEDRIVE = root;
      env.HOMEPATH = stagingDir.slice(2);
    }
  } else {
    env.HOME = stagingDir;
  }
  if (platform === "linux") {
    delete env.DISPLAY;
    delete env.WAYLAND_DISPLAY;
    delete env.BROWSER;
    delete env.XDG_CURRENT_DESKTOP;
  }
  return env;
}

/**
 * Runs `cloudflared tunnel --no-autoupdate login` in an isolated 0700 temp
 * directory so the user's `~/.cloudflared/cert.pem` is never read or modified.
 */
export async function runCloudflaredLogin(
  opts: RunCloudflaredLoginOptions,
): Promise<RunCloudflaredLoginResult> {
  const platform = opts.platform ?? process.platform;
  const spawnFn = opts.spawnImpl ?? spawn;
  const timeoutMs = opts.timeoutMs ?? 5 * 60_000;
  const stagingDir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-cf-login-"));
  try {
    fs.chmodSync(stagingDir, 0o700);
  } catch {
    // Windows chmod is a no-op
  }

  let child: ChildProcess | null = null;
  try {
    if (opts.signal?.aborted) {
      throw new CloudflaredNamedError(
        "cancelled",
        "Cloudflare sign-in was cancelled.",
        "Click Sign in with Cloudflare to try again.",
      );
    }

    const env = buildIsolatedLoginEnv(stagingDir, platform);
    const spawned = spawnFn(opts.binaryPath, ["tunnel", "--no-autoupdate", "login"], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    child = spawned;

    const { promise, resolve, reject } = Promise.withResolvers<void>();
    let settled = false;
    let urlHandled = false;
    let lastScrubbedLine = "";

    const cleanup = (): void => {
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
    };

    const onAbort = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(
        new CloudflaredNamedError(
          "cancelled",
          "Cloudflare sign-in was cancelled.",
          "Click Sign in with Cloudflare to try again.",
        ),
      );
    };
    opts.signal?.addEventListener("abort", onAbort, { once: true });

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(
        new CloudflaredNamedError(
          "login_failed",
          "Timed out waiting for Cloudflare browser sign-in.",
          "Click Sign in with Cloudflare again and complete authorization in your browser.",
        ),
      );
    }, timeoutMs);

    const handleLine = (rawLine: string): void => {
      const scrubbed = scrubManagedShareLogLine(rawLine.trim());
      if (scrubbed) lastScrubbedLine = scrubbed;
      if (!urlHandled) {
        const loginUrl = parseCloudflaredLoginUrl(rawLine);
        if (loginUrl) {
          urlHandled = true;
          opts.onLoginUrl?.(loginUrl);
          if (platform === "linux" && opts.openExternal) {
            void opts.openExternal(loginUrl).catch(() => {});
          }
        }
      }
    };

    const attachReader = (stream: NodeJS.ReadableStream | null): void => {
      if (!stream) return;
      let buf = "";
      stream.setEncoding("utf8");
      stream.on("data", (chunk: string) => {
        buf += chunk;
        let idx = buf.indexOf("\n");
        while (idx !== -1) {
          handleLine(buf.slice(0, idx));
          buf = buf.slice(idx + 1);
          idx = buf.indexOf("\n");
        }
      });
      stream.on("end", () => {
        if (buf.trim()) handleLine(buf);
      });
    };

    attachReader(spawned.stdout);
    attachReader(spawned.stderr);

    spawned.on("error", (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(
        new CloudflaredNamedError(
          "login_failed",
          `Failed to start cloudflared login: ${scrubManagedShareLogLine(err.message)}`,
          "Verify cloudflared is installed and try signing in again.",
        ),
      );
    });

    spawned.on("exit", (code, signal) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (code === 0) {
        resolve();
      } else {
        reject(
          new CloudflaredNamedError(
            "login_failed",
            `cloudflared login exited (code=${code ?? "null"}, signal=${signal ?? "null"})${lastScrubbedLine ? `: ${lastScrubbedLine}` : ""}`,
            "Click Sign in with Cloudflare to try again.",
          ),
        );
      }
    });

    await promise;

    const certPath = path.join(stagingDir, ".cloudflared", "cert.pem");
    let certPem: string;
    try {
      certPem = fs.readFileSync(certPath, "utf8");
    } catch {
      throw new CloudflaredNamedError(
        "login_failed",
        "cloudflared login finished without writing cert.pem.",
        "Click Sign in with Cloudflare again and authorize a domain in your browser.",
      );
    }

    const parsed = parseOriginCertPem(certPem);
    return {
      certPem,
      accountId: parsed.accountId,
      zoneId: parsed.zoneId,
      zoneHint: parsed.zoneHint,
    };
  } finally {
    if (child) {
      await stopCloudflaredChild(child).catch(() => {});
    }
    try {
      fs.rmSync(stagingDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    } catch {
      // Best-effort cleanup so a filesystem error never masks cancellation/login errors.
    }
  }
}

/**
 * Materializes `cert.pem` into a fresh `0700` temp directory with mode `0600`
 * for the duration of `fn`, removing the entire directory in `finally`.
 */
export async function withTempOriginCert<T>(
  certPem: string,
  fn: (certPath: string, tempDir: string) => Promise<T>,
): Promise<T> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-cf-cert-"));
  try {
    try {
      fs.chmodSync(tempDir, 0o700);
    } catch {
      // Windows chmod is a no-op
    }
    const certPath = path.join(tempDir, "cert.pem");
    fs.writeFileSync(certPath, certPem, { encoding: "utf8", mode: 0o600 });
    return await fn(certPath, tempDir);
  } finally {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    } catch {
      // Best-effort cleanup so a locked-file error never masks operation results or CloudflaredNamedError.
    }
  }
}

type ExecFileResult = { stdout: string; stderr: string };
export type CloudflaredExecFileImpl = (
  file: string,
  args: string[],
  options: { env?: NodeJS.ProcessEnv; timeout?: number; signal?: AbortSignal },
) => Promise<ExecFileResult>;

function defaultExecFile(
  file: string,
  args: string[],
  options: { env?: NodeJS.ProcessEnv; timeout?: number; signal?: AbortSignal },
): Promise<ExecFileResult> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      {
        env: options.env,
        timeout: options.timeout,
        signal: options.signal,
        encoding: "utf8",
        maxBuffer: 4 * 1024 * 1024,
      },
      (err, stdout, stderr) => {
        if (err) {
          const enriched = err as Error & { stdout?: string; stderr?: string };
          enriched.stdout = typeof stdout === "string" ? stdout : "";
          enriched.stderr = typeof stderr === "string" ? stderr : "";
          reject(enriched);
          return;
        }
        resolve({
          stdout: typeof stdout === "string" ? stdout : "",
          stderr: typeof stderr === "string" ? stderr : "",
        });
      },
    );
  });
}

export interface ProvisionCloudflaredTunnelOptions {
  binaryPath: string;
  certPem: string;
  tunnelName: string;
  signal?: AbortSignal;
  execFileImpl?: CloudflaredExecFileImpl;
}

export interface ProvisionCloudflaredTunnelResult {
  tunnelId: string;
  tunnelName: string;
  credsJson: string;
}

export async function provisionCloudflaredTunnel(
  opts: ProvisionCloudflaredTunnelOptions,
): Promise<ProvisionCloudflaredTunnelResult> {
  const execFn = opts.execFileImpl ?? defaultExecFile;
  return withTempOriginCert(opts.certPem, async (certPath, tempDir) => {
    const credsPath = path.join(tempDir, "creds.json");
    let stdout: string;
    try {
      const res = await execFn(
        opts.binaryPath,
        [
          "tunnel",
          "--no-autoupdate",
          "--origincert",
          certPath,
          "create",
          "--credentials-file",
          credsPath,
          "--output",
          "json",
          opts.tunnelName,
        ],
        {
          env: withoutAgentEnv(),
          timeout: 30_000,
          signal: opts.signal,
        },
      );
      stdout = res.stdout;
    } catch (err) {
      const { full, summary } = extractExecError(err);
      if (isAuthInvalidOutput(full)) {
        throw new CloudflaredNamedError(
          "auth_invalid",
          `Cloudflare rejected the origin certificate while creating a tunnel: ${summary}`,
          "Your Cloudflare origin certificate may have been revoked. Click Sign out and sign in with Cloudflare again.",
        );
      }
      throw new CloudflaredNamedError(
        "provision_failed",
        `Failed to create Cloudflare Named Tunnel: ${summary}`,
        "Verify your Cloudflare account and network connectivity, then try again.",
      );
    }

    let credsJson: string;
    try {
      credsJson = fs.readFileSync(credsPath, "utf8");
    } catch {
      throw new CloudflaredNamedError(
        "provision_failed",
        "cloudflared tunnel create did not produce a credentials file.",
        "Try enabling public HTTPS again or click Reset tunnel.",
      );
    }

    let creds: Record<string, unknown>;
    try {
      const raw = JSON.parse(credsJson) as unknown;
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new Error("invalid json");
      }
      creds = raw as Record<string, unknown>;
    } catch {
      throw new CloudflaredNamedError(
        "provision_failed",
        "cloudflared tunnel credentials file was not valid JSON.",
        "Try enabling public HTTPS again or click Reset tunnel.",
      );
    }

    const accountTag = typeof creds.AccountTag === "string" ? creds.AccountTag.trim() : "";
    const tunnelSecret = typeof creds.TunnelSecret === "string" ? creds.TunnelSecret.trim() : "";
    const tunnelId = typeof creds.TunnelID === "string" ? creds.TunnelID.trim() : "";
    if (!accountTag || !tunnelSecret || !tunnelId) {
      throw new CloudflaredNamedError(
        "provision_failed",
        "cloudflared tunnel credentials JSON is missing AccountTag, TunnelSecret, or TunnelID.",
        "Try enabling public HTTPS again or click Reset tunnel.",
      );
    }

    // Cross-check TunnelID against stdout JSON `id` when present.
    const trimmedOut = stdout.trim();
    if (trimmedOut.startsWith("{")) {
      try {
        const outJson = JSON.parse(trimmedOut) as Record<string, unknown>;
        if (typeof outJson.id === "string" && outJson.id.trim() && outJson.id.trim() !== tunnelId) {
          throw new CloudflaredNamedError(
            "provision_failed",
            "cloudflared tunnel ID in stdout did not match credentials file.",
            "Click Reset tunnel and try again.",
          );
        }
      } catch (err) {
        if (err instanceof CloudflaredNamedError) throw err;
      }
    }

    return { tunnelId, tunnelName: opts.tunnelName, credsJson };
  });
}

export interface RouteCloudflaredDnsOptions {
  binaryPath: string;
  certPem: string;
  tunnelId: string;
  hostname: string;
  overwriteDns: boolean;
  signal?: AbortSignal;
  execFileImpl?: CloudflaredExecFileImpl;
}

export async function routeCloudflaredDns(opts: RouteCloudflaredDnsOptions): Promise<void> {
  const execFn = opts.execFileImpl ?? defaultExecFile;
  await withTempOriginCert(opts.certPem, async (certPath) => {
    const args = [
      "tunnel",
      "--no-autoupdate",
      "--origincert",
      certPath,
      "route",
      "dns",
      ...(opts.overwriteDns ? ["--overwrite-dns"] : []),
      opts.tunnelId,
      opts.hostname,
    ];
    try {
      await execFn(opts.binaryPath, args, {
        env: withoutAgentEnv(),
        timeout: 30_000,
        signal: opts.signal,
      });
    } catch (err) {
      const { full, summary } = extractExecError(err);
      if (/\bcode:\s*1003\b|already exists/i.test(full)) {
        throw new CloudflaredNamedError(
          "dns_conflict",
          `A DNS record for ${opts.hostname} already exists in Cloudflare.`,
          "Pick another subdomain, remove the conflicting record in Cloudflare DNS, or enable 'Replace existing DNS record' and retry.",
        );
      }
      if (
        /outside|not in zone|different zone|does not belong|zone.*mismatch|invalid hostname.*zone/i.test(
          full,
        )
      ) {
        throw new CloudflaredNamedError(
          "zone_mismatch",
          `Hostname ${opts.hostname} is outside the Cloudflare domain authorized during sign-in.`,
          "Click Sign out, sign in with Cloudflare again, and authorize the domain matching this hostname.",
        );
      }
      if (isAuthInvalidOutput(full)) {
        throw new CloudflaredNamedError(
          "auth_invalid",
          `Cloudflare rejected the origin certificate while routing DNS: ${summary}`,
          "Your Cloudflare origin certificate may have been revoked. Click Sign out and sign in with Cloudflare again.",
        );
      }
      throw new CloudflaredNamedError(
        "route_failed",
        `Failed to route Cloudflare DNS for ${opts.hostname}: ${summary}`,
        "Verify the hostname belongs to your authorized Cloudflare domain and try again.",
      );
    }
  });
}

export interface DeleteCloudflaredTunnelOptions {
  binaryPath: string;
  certPem: string;
  tunnelId: string;
  signal?: AbortSignal;
  execFileImpl?: CloudflaredExecFileImpl;
}

export async function deleteCloudflaredTunnel(opts: DeleteCloudflaredTunnelOptions): Promise<void> {
  const execFn = opts.execFileImpl ?? defaultExecFile;
  await withTempOriginCert(opts.certPem, async (certPath) => {
    await execFn(
      opts.binaryPath,
      [
        "tunnel",
        "--no-autoupdate",
        "--origincert",
        certPath,
        "delete",
        "-f",
        opts.tunnelId,
      ],
      {
        env: withoutAgentEnv(),
        timeout: 10_000,
        signal: opts.signal,
      },
    );
  });
}

function isAuthInvalidOutput(text: string): boolean {
  return /\b(?:401|403|10000)\b|authentication|invalid token|unauthorized/i.test(text);
}

function extractExecError(err: unknown): { full: string; summary: string } {
  const e = err as { stderr?: string; stdout?: string; message?: string };
  const combined = [e?.stderr, e?.stdout, e?.message]
    .filter((part): part is string => typeof part === "string" && part.trim().length > 0)
    .join("\n")
    .trim();
  const raw = combined || String(err);
  const full = scrubManagedShareLogLine(raw);
  const primary = (e?.stderr || e?.stdout || e?.message || String(err)).trim();
  const lastLine =
    primary
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .pop() ?? primary;
  return { full, summary: scrubManagedShareLogLine(lastLine) };
}
