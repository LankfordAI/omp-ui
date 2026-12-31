import dns from "node:dns";
import { EventEmitter } from "node:events";
import type { ClientRequest } from "node:http";
import https from "node:https";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type TryCloudflareDnsProgress,
  mintGuestShareProbeChallenge,
  verifyManagedSharePublicOrigin,
  waitForTryCloudflareDns,
} from "./verifier";

function dnsErr(code: string, message = code): NodeJS.ErrnoException {
  const err = new Error(message) as NodeJS.ErrnoException;
  err.code = code;
  return err;
}

/** Every request ends in this error, or in a response with this status. */
function mockHttps(outcome: NodeJS.ErrnoException | number) {
  return vi.spyOn(https, "request").mockImplementation(((_opts: unknown, cb?: unknown) => {
    const req = new EventEmitter() as unknown as ClientRequest;
    req.end = (() => {
      queueMicrotask(() => {
        if (typeof outcome !== "number") {
          req.emit("error", outcome);
          return;
        }
        const res = Object.assign(new EventEmitter(), {
          statusCode: outcome,
          headers: {},
          complete: true,
        });
        if (typeof cb === "function") cb(res);
        res.emit("end");
      });
      return req;
    }) as typeof req.end;
    req.destroy = (() => req) as typeof req.destroy;
    return req;
  }) as typeof https.request);
}

describe("waitForTryCloudflareDns", () => {
  it("returns ready immediately for non-trycloudflare.com origins", async () => {
    const queryAuthoritative = vi.fn();
    const res = await waitForTryCloudflareDns("https://relay.example.com", {
      queryAuthoritative,
    });
    expect(res).toEqual({ status: "ready", elapsedMs: 0 });
    expect(queryAuthoritative).not.toHaveBeenCalled();
  });

  it("retries on ENOTFOUND and returns ready once records publish", async () => {
    let calls = 0;
    const progress: TryCloudflareDnsProgress[] = [];
    const res = await waitForTryCloudflareDns("https://demo.trycloudflare.com", {
      budgetMs: 2_000,
      pollIntervalMs: 5,
      onProgress: (p) => progress.push(p),
      resolveAuthNsIps: async () => ["108.162.192.1", "108.162.193.1"],
      queryAuthoritative: async () => {
        calls += 1;
        if (calls < 3) throw dnsErr("ENOTFOUND");
        return ["104.16.1.1"];
      },
    });
    expect(res.status).toBe("ready");
    expect(calls).toBe(3);
    expect(progress.map((p) => [p.checks, p.lastAnswer])).toEqual([
      [1, "unpublished"],
      [2, "unpublished"],
      [3, "published"],
    ]);
  });

  it("retries on ENODATA and resolves when AAAA record appears", async () => {
    let calls = 0;
    const res = await waitForTryCloudflareDns("https://v6only.trycloudflare.com", {
      budgetMs: 2_000,
      pollIntervalMs: 5,
      resolveAuthNsIps: async () => ["108.162.192.1"],
      queryAuthoritative: async () => {
        calls += 1;
        if (calls === 1) throw dnsErr("ENODATA");
        return ["2606:4700::1"];
      },
    });
    expect(res.status).toBe("ready");
    expect(calls).toBe(2);
  });

  it("returns fallback after 3 transport errors when the nameservers never answered", async () => {
    const answers: string[] = [];
    const res = await waitForTryCloudflareDns("https://blocked-udp.trycloudflare.com", {
      budgetMs: 5_000,
      pollIntervalMs: 5,
      resolveAuthNsIps: async () => ["108.162.192.1"],
      onProgress: (p) => answers.push(p.lastAnswer),
      queryAuthoritative: async () => {
        throw dnsErr("ETIMEOUT");
      },
    });
    expect(res.status).toBe("fallback");
    expect(answers).toEqual(["unreachable", "unreachable", "unreachable"]);
  });

  it("keeps asking the nameservers through transport errors once they have answered", async () => {
    const sequence = [
      dnsErr("ENOTFOUND"),
      dnsErr("ETIMEOUT"),
      dnsErr("ETIMEOUT"),
      dnsErr("ECONNREFUSED"),
      dnsErr("ESERVFAIL"),
      dnsErr("ETIMEOUT"),
    ];
    let idx = 0;
    const res = await waitForTryCloudflareDns("https://network-drop.trycloudflare.com", {
      budgetMs: 5_000,
      pollIntervalMs: 5,
      resolveAuthNsIps: async () => ["108.162.192.1"],
      queryAuthoritative: async () => {
        const err = sequence[idx++];
        if (err) throw err;
        return ["104.16.1.1"];
      },
    });
    expect(res.status).toBe("ready");
    expect(idx).toBe(7);
  });

  it("returns fallback when resolveAuthNsIps fails or returns empty", async () => {
    const res1 = await waitForTryCloudflareDns("https://no-ns.trycloudflare.com", {
      resolveAuthNsIps: async () => {
        throw new Error("NS lookup failed");
      },
    });
    expect(res1.status).toBe("fallback");

    const res2 = await waitForTryCloudflareDns("https://empty-ns.trycloudflare.com", {
      resolveAuthNsIps: async () => [],
    });
    expect(res2.status).toBe("fallback");
  });

  it("aborts immediately when AbortSignal fires during poll sleep", async () => {
    const ac = new AbortController();
    let calls = 0;
    const res = await waitForTryCloudflareDns("https://abort-me.trycloudflare.com", {
      budgetMs: 10_000,
      pollIntervalMs: 5_000,
      signal: ac.signal,
      resolveAuthNsIps: async () => ["108.162.192.1"],
      queryAuthoritative: async () => {
        calls += 1;
        queueMicrotask(() => ac.abort());
        throw dnsErr("ENOTFOUND");
      },
    });
    expect(res.status).toBe("aborted");
    expect(calls).toBe(1);
    expect(res.elapsedMs).toBeLessThan(1_000);
  });

  it("returns timeout on deadline exhaustion", async () => {
    const res = await waitForTryCloudflareDns("https://never-publishes.trycloudflare.com", {
      budgetMs: 30,
      pollIntervalMs: 10,
      resolveAuthNsIps: async () => ["108.162.192.1"],
      queryAuthoritative: async () => {
        throw dnsErr("ENOTFOUND");
      },
    });
    expect(res.status).toBe("timeout");
  });
});

describe("verifyManagedSharePublicOrigin provider-aware error copy", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("fails repeated HTTP 502 within a minute even with a 30-minute DNS budget", async () => {
    vi.useFakeTimers();
    mockHttps(502);
    let error: string | null = null;
    void verifyManagedSharePublicOrigin({
      publicOrigin: "https://bad-gateway.trycloudflare.com",
      challenge: mintGuestShareProbeChallenge(),
      provider: "cloudflared",
      dnsBudgetMs: 30 * 60_000,
      retryIntervalMs: 15_000,
    }).then((res) => {
      error = res.ok ? null : res.error;
    });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(error).toBe("Guest page check returned HTTP 502");
  });

  it("keeps retrying past a minute when the system DNS lookup hangs", async () => {
    vi.useFakeTimers();
    const lookup = vi.spyOn(dns, "lookup").mockImplementation((() => {}) as never);
    const abort = new AbortController();
    let settled = false;
    const verify = verifyManagedSharePublicOrigin({
      publicOrigin: "https://hung-lookup.trycloudflare.com",
      challenge: mintGuestShareProbeChallenge(),
      provider: "cloudflared",
      dnsBudgetMs: 30 * 60_000,
      retryIntervalMs: 15_000,
      signal: abort.signal,
    }).finally(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(61_000);
    expect(lookup).toHaveBeenCalledTimes(3);
    expect(settled).toBe(false);
    abort.abort();
    await verify;
  });

  it("keeps retrying ENOTFOUND past a minute with a 30-minute DNS budget", async () => {
    vi.useFakeTimers();
    const request = mockHttps(dnsErr("ENOTFOUND"));
    const abort = new AbortController();
    let settled = false;
    const verify = verifyManagedSharePublicOrigin({
      publicOrigin: "https://unresolved.trycloudflare.com",
      challenge: mintGuestShareProbeChallenge(),
      provider: "cloudflared",
      dnsBudgetMs: 30 * 60_000,
      retryIntervalMs: 15_000,
      signal: abort.signal,
    }).finally(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(61_000);
    expect(settled).toBe(false);
    expect(request).toHaveBeenCalledTimes(5);
    abort.abort();
    await verify;
  });

  it("produces Cloudflare-specific ENOTFOUND error and hint when provider is cloudflared", async () => {
    mockHttps(dnsErr("ENOTFOUND", "getaddrinfo ENOTFOUND"));

    const challenge = mintGuestShareProbeChallenge(60_000);
    const cfResult = await verifyManagedSharePublicOrigin({
      publicOrigin: "https://missing.trycloudflare.com",
      challenge,
      provider: "cloudflared",
      dnsBudgetMs: 10,
      retryIntervalMs: 20,
    });
    expect(cfResult.ok).toBe(false);
    if (!cfResult.ok) {
      expect(cfResult.error).toBe(
        "Cloudflare Quick Tunnel hostname could not be resolved (ENOTFOUND)",
      );
      expect(cfResult.recoveryHint).toContain("trycloudflare.com");
      expect(cfResult.recoveryHint).not.toContain("relay domain's DNS record");
    }

    const relayResult = await verifyManagedSharePublicOrigin({
      publicOrigin: "https://missing.example.com",
      challenge,
      provider: "relay",
      dnsBudgetMs: 10,
      retryIntervalMs: 20,
    });
    expect(relayResult.ok).toBe(false);
    if (!relayResult.ok) {
      expect(relayResult.error).toBe("Public hostname could not be resolved (ENOTFOUND)");
      expect(relayResult.recoveryHint).toContain("relay domain's DNS record");
    }
  });

  it("produces Cloudflare-specific HTTP 530 error and hint when provider is cloudflared", async () => {
    mockHttps(530);

    const challenge = mintGuestShareProbeChallenge(60_000);
    const cfResult = await verifyManagedSharePublicOrigin({
      publicOrigin: "https://origin-err.trycloudflare.com",
      challenge,
      provider: "cloudflared",
      dnsBudgetMs: 10,
      retryIntervalMs: 20,
    });
    expect(cfResult.ok).toBe(false);
    if (!cfResult.ok) {
      expect(cfResult.error).toBe("Cloudflare edge returned HTTP 530 (Origin DNS error)");
      expect(cfResult.recoveryHint).toContain("Cloudflare Quick Tunnel routing is still propagating");
      expect(cfResult.recoveryHint).not.toContain("relay forwards /share/*");
    }
  });

  it("produces Named Tunnel-specific HTTP 530 and HTTP 502 copy when provider is cloudflared-named", async () => {
    mockHttps(530);
    const challenge = mintGuestShareProbeChallenge(60_000);
    const r530 = await verifyManagedSharePublicOrigin({
      publicOrigin: "https://share.example.com",
      challenge,
      provider: "cloudflared-named",
      dnsBudgetMs: 10,
      retryIntervalMs: 20,
    });
    expect(r530.ok).toBe(false);
    if (!r530.ok) {
      expect(r530.error).toBe("Cloudflare edge returned HTTP 530 (Origin DNS error)");
      expect(r530.recoveryHint).toContain("Reset tunnel");
    }

    mockHttps(502);
    const r502 = await verifyManagedSharePublicOrigin({
      publicOrigin: "https://share.example.com",
      challenge,
      provider: "cloudflared-named",
      dnsBudgetMs: 10,
      retryIntervalMs: 20,
    });
    expect(r502.ok).toBe(false);
    if (!r502.ok) {
      expect(r502.error).toBe("Guest page check returned HTTP 502");
      expect(r502.recoveryHint).toContain("Cloudflare Named Tunnel");
    }
  });
});
