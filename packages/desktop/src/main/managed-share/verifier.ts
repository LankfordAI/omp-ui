import { randomBytes } from "node:crypto";
import dns from "node:dns";
import https from "node:https";
import { WebSocket } from "ws";
import type {
  ManagedShareDnsAnswer,
  ManagedShareProviderKind,
  ManagedShareVerification,
} from "@omp-ui/core/managed-share";
import { GUEST_SHARE_PROBE_COOKIE, type GuestShareProbeChallenge } from "@omp-ui/server";

export const CLOUDFLARED_DNS_WAIT_BUDGET_MS = 30 * 60_000;

export const CLOUDFLARED_DNS_RECOVERY_HINT =
  "Cloudflare is publishing new trycloudflare.com hostnames slowly. Trying again starts a new tunnel with a new hostname, so wait a while first, or switch to Self-hosted relay or a stable Public share URL.";

/** Step 1 deadline for failures that waiting on DNS cannot fix, such as HTTP 502. */
const NON_DNS_RETRY_MS = 30_000;

export interface ProbeVerifyOptions {
  publicOrigin: string;
  challenge: GuestShareProbeChallenge;
  provider?: ManagedShareProviderKind;
  /** Optional custom CA for tests with self-signed TLS certificates. */
  ca?: string | Buffer | Array<string | Buffer>;
  /** Optional initial delay before Step 1's first HTTPS request (default 0ms). */
  initialDelayMs?: number;
  /** Total deadline for Step 1 retries (default 30s). Failures unrelated to DNS stop after 30s regardless. */
  dnsBudgetMs?: number;
  /** Retry interval for Step 1 (default 1000ms). */
  retryIntervalMs?: number;
  signal?: AbortSignal;
  onUpdate?: (verification: ManagedShareVerification, phaseDetail: string) => void;
}

export interface TryCloudflareDnsProgress {
  checks: number;
  lastCheckedAtMs: number;
  lastAnswer: ManagedShareDnsAnswer;
}

export interface TryCloudflareDnsWaitOptions {
  /** Total wait budget for authoritative DNS publication (default 30 minutes). */
  budgetMs?: number;
  /** Interval between authoritative NS polls (default 2s for the first minute, then 5s). */
  pollIntervalMs?: number;
  /** Per-query UDP timeout in ms (default 3_000ms). */
  queryTimeoutMs?: number;
  /** Transport errors before degrading to OS-resolver fallback, if no query was ever answered (default 3). */
  maxTransportErrors?: number;
  signal?: AbortSignal;
  onProgress?: (progress: TryCloudflareDnsProgress) => void;
  /** Test seam: resolve authoritative NS IP addresses for trycloudflare.com. */
  resolveAuthNsIps?: () => Promise<string[]>;
  /** Test seam: query authoritative NS for hostname records (throws NodeJS.ErrnoException on failure). */
  queryAuthoritative?: (
    hostname: string,
    servers: string[],
    signal?: AbortSignal,
  ) => Promise<string[]>;
}

export type TryCloudflareDnsWaitResult =
  | { status: "ready"; elapsedMs: number }
  | { status: "fallback"; elapsedMs: number }
  | { status: "timeout"; elapsedMs: number }
  | { status: "aborted"; elapsedMs: number };

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) return Promise.resolve();
  const { promise, resolve } = Promise.withResolvers<void>();
  const onAbort = (): void => {
    clearTimeout(timer);
    resolve();
  };
  const timer = setTimeout(() => {
    signal?.removeEventListener("abort", onAbort);
    resolve();
  }, ms);
  signal?.addEventListener("abort", onAbort, { once: true });
  return promise;
}

async function resolveDefaultTryCloudflareAuthNsIps(): Promise<string[]> {
  const nsHosts = await dns.promises.resolveNs("trycloudflare.com");
  const ips: string[] = [];
  const seen = new Set<string>();
  const addIps = (list: string[]): void => {
    for (const ip of list) {
      if (!seen.has(ip)) {
        seen.add(ip);
        ips.push(ip);
        if (ips.length >= 4) return;
      }
    }
  };

  for (const host of nsHosts) {
    if (ips.length >= 4) break;
    try {
      addIps(await dns.promises.resolve4(host));
    } catch {
      // try next NS host
    }
  }

  if (ips.length === 0) {
    for (const host of nsHosts) {
      if (ips.length >= 4) break;
      try {
        addIps(await dns.promises.resolve6(host));
      } catch {
        // try next NS host
      }
    }
  }

  return ips.slice(0, 4);
}

async function queryAuthoritativeDefault(
  hostname: string,
  servers: string[],
  queryTimeoutMs: number,
  signal?: AbortSignal,
): Promise<string[]> {
  const resolver = new dns.promises.Resolver({ timeout: queryTimeoutMs, tries: 1 });
  resolver.setServers(servers);
  const onAbort = (): void => {
    resolver.cancel();
  };
  if (signal?.aborted) {
    const err = new Error("DNS query cancelled") as NodeJS.ErrnoException;
    err.code = "ECANCELLED";
    throw err;
  }
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    try {
      const v4 = await resolver.resolve4(hostname);
      if (v4.length > 0) return v4;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code ?? "";
      if (code === "ENODATA") {
        return await resolver.resolve6(hostname);
      }
      throw err;
    }
    return await resolver.resolve6(hostname);
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
}

export async function waitForTryCloudflareDns(
  publicOrigin: string,
  opts: TryCloudflareDnsWaitOptions = {},
): Promise<TryCloudflareDnsWaitResult> {
  let parsed: URL;
  try {
    parsed = new URL(publicOrigin);
  } catch {
    return { status: "ready", elapsedMs: 0 };
  }
  if (!parsed.hostname.endsWith(".trycloudflare.com")) {
    return { status: "ready", elapsedMs: 0 };
  }

  const startedAt = Date.now();
  if (opts.signal?.aborted) {
    return { status: "aborted", elapsedMs: 0 };
  }

  let servers: string[];
  try {
    servers = await (opts.resolveAuthNsIps ?? resolveDefaultTryCloudflareAuthNsIps)();
  } catch {
    return { status: "fallback", elapsedMs: Date.now() - startedAt };
  }
  if (servers.length === 0) {
    return { status: "fallback", elapsedMs: Date.now() - startedAt };
  }

  const budgetMs = opts.budgetMs ?? CLOUDFLARED_DNS_WAIT_BUDGET_MS;
  const queryTimeoutMs = opts.queryTimeoutMs ?? 3_000;
  const maxTransportErrors = opts.maxTransportErrors ?? 3;
  const deadline = startedAt + budgetMs;
  const queryFn =
    opts.queryAuthoritative ??
    ((hostname: string, srv: string[], sig?: AbortSignal) =>
      queryAuthoritativeDefault(hostname, srv, queryTimeoutMs, sig));

  let transportErrors = 0;
  let answered = false;
  let checks = 0;
  const report = (lastAnswer: ManagedShareDnsAnswer): void => {
    checks += 1;
    opts.onProgress?.({ checks, lastCheckedAtMs: Date.now(), lastAnswer });
  };

  while (Date.now() <= deadline) {
    if (opts.signal?.aborted) {
      return { status: "aborted", elapsedMs: Date.now() - startedAt };
    }
    try {
      const records = await queryFn(parsed.hostname, servers, opts.signal);
      if (records.length > 0) {
        report("published");
        return { status: "ready", elapsedMs: Date.now() - startedAt };
      }
      answered = true;
      report("unpublished");
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code ?? "";
      if (opts.signal?.aborted || code === "ECANCELLED") {
        return { status: "aborted", elapsedMs: Date.now() - startedAt };
      }
      if (code === "ENOTFOUND" || code === "ENODATA") {
        answered = true;
        report("unpublished");
      } else {
        report("unreachable");
        transportErrors += 1;
        // Fall back only when this network never reached the nameservers.
        if (!answered && transportErrors >= maxTransportErrors) {
          return { status: "fallback", elapsedMs: Date.now() - startedAt };
        }
      }
    }

    const pollIntervalMs =
      opts.pollIntervalMs ?? (Date.now() - startedAt < 60_000 ? 2_000 : 5_000);
    if (Date.now() + pollIntervalMs > deadline) break;
    await sleepAbortable(pollIntervalMs, opts.signal);
  }

  return {
    status: opts.signal?.aborted ? "aborted" : "timeout",
    elapsedMs: Date.now() - startedAt,
  };
}

export interface ProbeVerifyFailure {
  ok: false;
  verification: ManagedShareVerification;
  error: string;
  recoveryHint: string;
}

export interface ProbeVerifySuccess {
  ok: true;
  verification: ManagedShareVerification;
}

export type ProbeVerifyResult = ProbeVerifySuccess | ProbeVerifyFailure;

export function mintGuestShareProbeChallenge(ttlMs = 60_000): GuestShareProbeChallenge {
  return {
    probeId: randomBytes(12).toString("base64url"),
    probeSecret: randomBytes(18).toString("base64url"),
    wsProbeToken: randomBytes(18).toString("base64url"),
    expiresAtMs: Date.now() + ttlMs,
  };
}

interface HttpResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

function httpsRequest(
  urlStr: string,
  opts: {
    method: "GET" | "POST";
    headers?: Record<string, string>;
    body?: string;
    ca?: string | Buffer | Array<string | Buffer>;
    timeoutMs?: number;
    signal?: AbortSignal;
  },
): Promise<HttpResponse> {
  const parsed = new URL(urlStr);
  if (parsed.protocol !== "https:") {
    return Promise.reject(new Error("HTTPS is required for managed share verification"));
  }
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const { promise, resolve, reject } = Promise.withResolvers<HttpResponse>();
  let settled = false;
  const finishResolve = (res: HttpResponse): void => {
    if (settled) return;
    settled = true;
    clearTimeout(overallTimer);
    resolve(res);
  };
  const finishReject = (err: Error): void => {
    if (settled) return;
    settled = true;
    clearTimeout(overallTimer);
    reject(err);
  };

  let resolving = false;
  const timeoutError = (): Error => {
    const err: NodeJS.ErrnoException = new Error("Request timed out");
    // A lookup that never returned is a DNS failure, not an unreachable origin.
    if (resolving) err.code = "EAI_AGAIN";
    return err;
  };

  const req = https.request(
    {
      protocol: "https:",
      hostname: parsed.hostname,
      port: parsed.port || 443,
      path: `${parsed.pathname}${parsed.search}`,
      method: opts.method,
      headers: opts.headers,
      ca: opts.ca,
      rejectUnauthorized: true,
      timeout: timeoutMs,
      lookup: (hostname, options, callback) => {
        resolving = true;
        dns.lookup(hostname, options, (err, address, family) => {
          resolving = false;
          callback(err, address, family);
        });
      },
    },
    (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("error", (err) => finishReject(err));
      res.on("aborted", () => finishReject(new Error("Response aborted before completion")));
      res.on("close", () => {
        if (!res.complete) {
          finishReject(new Error("Connection closed before response completed"));
        }
      });
      res.on("end", () => {
        finishResolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: Buffer.concat(chunks).toString("utf8"),
        });
      });
    },
  );
  const overallTimer = setTimeout(() => {
    const err = timeoutError();
    req.destroy(err);
    finishReject(err);
  }, timeoutMs);
  req.on("timeout", () => {
    const err = timeoutError();
    req.destroy(err);
    finishReject(err);
  });
  req.on("error", (err) => finishReject(err));
  if (opts.signal) {
    if (opts.signal.aborted) {
      const err = new Error("Verification cancelled");
      req.destroy(err);
      finishReject(err);
      return promise;
    }
    opts.signal.addEventListener(
      "abort",
      () => {
        const err = new Error("Verification cancelled");
        req.destroy(err);
        finishReject(err);
      },
      { once: true },
    );
  }
  if (opts.body !== undefined) req.write(opts.body);
  req.end();
  return promise;
}

function classifyTlsOrNetworkError(
  err: unknown,
  provider?: ManagedShareProviderKind,
): { error: string; recoveryHint: string } {
  const msg = err instanceof Error ? err.message : String(err);
  const code = (err as NodeJS.ErrnoException)?.code ?? "";
  if (
    code.includes("CERT") ||
    code.includes("TLS") ||
    /certificate|self-signed|unable to verify/i.test(msg)
  ) {
    return {
      error: `TLS certificate verification failed: ${msg}`,
      recoveryHint:
        "Ensure your public HTTPS endpoint serves a valid certificate trusted by the OS (no self-signed certs).",
    };
  }
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") {
    if (provider === "cloudflared") {
      return {
        error: `Cloudflare Quick Tunnel hostname could not be resolved (${code})`,
        recoveryHint: CLOUDFLARED_DNS_RECOVERY_HINT,
      };
    }
    if (provider === "cloudflared-named") {
      return {
        error: `Cloudflare Named Tunnel hostname could not be resolved (${code})`,
        recoveryHint:
          "Wait a few seconds for your domain's DNS record to propagate, or verify the hostname belongs to the Cloudflare domain you authorized.",
      };
    }
    return {
      error: `Public hostname could not be resolved (${code})`,
      recoveryHint:
        "Wait a few seconds for DNS propagation and try again, or verify your relay domain's DNS record.",
    };
  }
  return {
    error: `Public HTTPS probe failed: ${msg}`,
    recoveryHint: "Check that your relay or tunnel is reachable over HTTPS from this machine.",
  };
}

/**
 * Runs the 3-step public HTTPS/WSS readiness probe:
 * 1. GET /share/_probe/:probeId (retries for DNS propagation, rejects HTTP downgrade redirects)
 * 2. POST /share/redeem with Origin + probeId/probeSecret (verifies 200, Secure HttpOnly Set-Cookie, probeOk)
 * 3. WSS /ws with Origin + probe cookie (verifies probe_ok frame & clean 1000 close)
 */
export async function verifyManagedSharePublicOrigin(
  opts: ProbeVerifyOptions,
): Promise<ProbeVerifyResult> {
  const verification: ManagedShareVerification = {
    guestPage: "pending",
    redeemPath: "pending",
    liveSocket: "pending",
  };
  const emit = (detail: string): void => {
    opts.onUpdate?.({ ...verification }, detail);
  };

  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(opts.publicOrigin);
    if (parsedOrigin.protocol !== "https:") {
      throw new Error("not https");
    }
  } catch {
    verification.guestPage = "failed";
    return {
      ok: false,
      verification,
      error: "Public origin must be a valid https:// URL",
      recoveryHint: "Configure an https:// relay URL or retry starting the tunnel.",
    };
  }

  // Step 1: GET /share/_probe/:probeId (retry for DNS propagation)
  emit("Verifying public guest page over HTTPS…");
  if (opts.initialDelayMs && opts.initialDelayMs > 0) {
    await sleepAbortable(opts.initialDelayMs, opts.signal);
    if (opts.signal?.aborted) {
      verification.guestPage = "failed";
      return {
        ok: false,
        verification,
        error: "Verification cancelled",
        recoveryHint: "Try enabling public HTTPS again when ready.",
      };
    }
  }
  const deadline = Date.now() + (opts.dnsBudgetMs ?? 30_000);
  const retryInterval = opts.retryIntervalMs ?? 1_000;
  let step1Ok = false;
  let lastStep1Err: { error: string; recoveryHint: string } | null = null;
  let otherFailureDeadline: number | null = null;

  while (Date.now() <= deadline) {
    let awaitingDns = false;
    if (opts.signal?.aborted) {
      verification.guestPage = "failed";
      return {
        ok: false,
        verification,
        error: "Verification cancelled",
        recoveryHint: "Try enabling public HTTPS again when ready.",
      };
    }
    try {
      const res = await httpsRequest(`${parsedOrigin.origin}/share/_probe/${opts.challenge.probeId}`, {
        method: "GET",
        ca: opts.ca,
        signal: opts.signal,
      });
      if (res.status >= 300 && res.status < 400) {
        const loc = String(res.headers.location ?? "");
        verification.guestPage = "failed";
        return {
          ok: false,
          verification,
          error: loc.startsWith("http://")
            ? "Public endpoint attempted an HTTP downgrade redirect"
            : `Public endpoint returned unexpected redirect (${res.status})`,
          recoveryHint: "Configure your relay or reverse proxy to serve HTTPS directly without redirecting guest routes.",
        };
      }
      if (res.status === 200 && res.headers["x-omp-share-probe"] === "page") {
        step1Ok = true;
        break;
      }
      if (opts.provider === "cloudflared") {
        awaitingDns = res.status === 530;
        lastStep1Err =
          res.status === 530
            ? {
                error: "Cloudflare edge returned HTTP 530 (Origin DNS error)",
                recoveryHint:
                  "Cloudflare Quick Tunnel routing is still propagating. Try again later, or switch to Self-hosted relay.",
              }
            : {
                error: `Guest page check returned HTTP ${res.status}`,
                recoveryHint:
                  "Cloudflare Quick Tunnel could not reach the local guest ingress. Try starting a new tunnel, or switch to Self-hosted relay.",
              };
      } else if (opts.provider === "cloudflared-named") {
        awaitingDns = res.status === 530;
        lastStep1Err =
          res.status === 530
            ? {
                error: "Cloudflare edge returned HTTP 530 (Origin DNS error)",
                recoveryHint:
                  "The DNS route for your Cloudflare Named Tunnel may still be propagating or points to a deleted tunnel. Retry in a moment, or click Reset tunnel.",
              }
            : {
                error: `Guest page check returned HTTP ${res.status}`,
                recoveryHint:
                  "Cloudflare Named Tunnel could not reach the local guest ingress. Check Cloudflare Access/WAF rules on this hostname or click Reconnect.",
              };
      } else {
        lastStep1Err = {
          error: `Guest page check returned HTTP ${res.status}`,
          recoveryHint: "Confirm your relay forwards /share/* requests to omp-ui without rewriting paths.",
        };
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      awaitingDns = code === "ENOTFOUND" || code === "EAI_AGAIN";
      lastStep1Err = classifyTlsOrNetworkError(err, opts.provider);
    }
    otherFailureDeadline = awaitingDns
      ? null
      : (otherFailureDeadline ?? Date.now() + NON_DNS_RETRY_MS);
    if (Date.now() + retryInterval > Math.min(deadline, otherFailureDeadline ?? deadline)) break;
    await sleepAbortable(retryInterval, opts.signal);
  }

  if (!step1Ok) {
    verification.guestPage = "failed";
    return {
      ok: false,
      verification,
      error: lastStep1Err?.error ?? "Guest page verification timed out",
      recoveryHint: lastStep1Err?.recoveryHint ?? "Check DNS and HTTPS reachability and try again.",
    };
  }
  verification.guestPage = "ok";

  // Step 2: POST /share/redeem
  emit("Verifying share redemption path and cookies…");
  let probeCookieValue: string | null = null;
  try {
    const res = await httpsRequest(`${parsedOrigin.origin}/share/redeem`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: parsedOrigin.origin,
      },
      body: JSON.stringify({
        probeId: opts.challenge.probeId,
        probeSecret: opts.challenge.probeSecret,
      }),
      ca: opts.ca,
      signal: opts.signal,
    });
    if (res.status !== 200) {
      verification.redeemPath = "failed";
      return {
        ok: false,
        verification,
        error: `Redemption path check failed with HTTP ${res.status}`,
        recoveryHint:
          res.status === 403
            ? "Your reverse proxy may be stripping the Origin or X-Forwarded-Proto header."
            : "Confirm POST /share/redeem is forwarded cleanly through your relay or proxy.",
      };
    }
    const parsedBody = JSON.parse(res.body) as { probeOk?: boolean };
    const setCookies = res.headers["set-cookie"];
    const cookieList = Array.isArray(setCookies) ? setCookies : setCookies ? [setCookies] : [];
    const probeCookieLine = cookieList.find((c) => c.startsWith(`${GUEST_SHARE_PROBE_COOKIE}=`));
    if (!parsedBody.probeOk || !probeCookieLine || !/;\s*Secure\b/i.test(probeCookieLine)) {
      verification.redeemPath = "failed";
      return {
        ok: false,
        verification,
        error: "Redemption response did not preserve the Secure probe cookie",
        recoveryHint: "Ensure your reverse proxy does not strip Set-Cookie headers or Secure attributes.",
      };
    }
    probeCookieValue = probeCookieLine.split(";")[0] ?? null;
  } catch (err) {
    verification.redeemPath = "failed";
    const classified = classifyTlsOrNetworkError(err, opts.provider);
    return { ok: false, verification, ...classified };
  }
  verification.redeemPath = "ok";

  // Step 3: WSS /ws
  emit("Verifying live WebSocket connection…");
  const wsUrl = `wss://${parsedOrigin.host}/ws`;
  const wsResult = await new Promise<{ ok: true } | { ok: false; error: string; recoveryHint: string }>((resolve) => {
    const ws = new WebSocket(wsUrl, {
      headers: {
        Origin: parsedOrigin.origin,
        Cookie: probeCookieValue!,
      },
      ca: opts.ca,
      rejectUnauthorized: true,
    });
    let done = false;
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        ws.terminate();
        resolve({
          ok: false,
          error: "Live WebSocket verification timed out",
          recoveryHint: "Ensure your relay or reverse proxy supports WebSocket Upgrade on /ws.",
        });
      }
    }, 10_000);

    ws.on("message", (raw) => {
      if (done) return;
      try {
        const msg = JSON.parse(raw.toString("utf8")) as { type?: string; probeId?: string };
        if (msg.type === "probe_ok" && msg.probeId === opts.challenge.probeId) {
          done = true;
          clearTimeout(timer);
          ws.close(1000);
          resolve({ ok: true });
        }
      } catch {
        // ignore
      }
    });
    ws.on("unexpected-response", (_req, res) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({
        ok: false,
        error: `WebSocket upgrade rejected (HTTP ${res.statusCode ?? 0})`,
        recoveryHint: "Ensure your reverse proxy forwards Upgrade/Connection headers and Cookie/Origin on /ws.",
      });
    });
    ws.on("error", (err) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      const classified = classifyTlsOrNetworkError(err, opts.provider);
      resolve({ ok: false, ...classified });
    });
    ws.on("close", () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({
        ok: false,
        error: "WebSocket closed before completing readiness handshake",
        recoveryHint: "Check relay WebSocket forwarding and try again.",
      });
    });
  });

  if (!wsResult.ok) {
    verification.liveSocket = "failed";
    return {
      ok: false,
      verification,
      error: wsResult.error,
      recoveryHint: wsResult.recoveryHint,
    };
  }

  verification.liveSocket = "ok";
  emit("Public HTTPS link verified and ready");
  return { ok: true, verification };
}

/**
 * Lightweight periodic liveness check against `GET https://<origin>/share/_probe/health`.
 */
export async function checkManagedShareLiveness(
  publicOrigin: string,
  ca?: string | Buffer | Array<string | Buffer>,
): Promise<boolean> {
  try {
    const parsed = new URL(publicOrigin);
    if (parsed.protocol !== "https:") return false;
    const res = await httpsRequest(`${parsed.origin}/share/_probe/health`, {
      method: "GET",
      ca,
      timeoutMs: 8_000,
    });
    if (res.status !== 200) return false;
    const body = JSON.parse(res.body) as { ok?: boolean };
    return body.ok === true;
  } catch {
    return false;
  }
}
