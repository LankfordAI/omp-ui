import { EventEmitter } from "node:events";
import https from "node:https";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  mintGuestShareProbeChallenge,
  verifyManagedSharePublicOrigin,
  waitForTryCloudflareDns,
} from "./verifier";

function dnsErr(code: string, message = code): NodeJS.ErrnoException {
  const err = new Error(message) as NodeJS.ErrnoException;
  err.code = code;
  return err;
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
    const phases: string[] = [];
    const res = await waitForTryCloudflareDns("https://demo.trycloudflare.com", {
      budgetMs: 2_000,
      pollIntervalMs: 5,
      onPhase: (d) => phases.push(d),
      resolveAuthNsIps: async () => ["108.162.192.1", "108.162.193.1"],
      queryAuthoritative: async () => {
        calls += 1;
        if (calls < 3) throw dnsErr("ENOTFOUND");
        return ["104.16.1.1"];
      },
    });
    expect(res.status).toBe("ready");
    expect(calls).toBe(3);
    expect(phases[0]).toBe("Waiting for Cloudflare DNS to publish hostname…");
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

  it("returns fallback after 3 consecutive transport errors and resets counter on ENOTFOUND", async () => {
    const sequence = [
      dnsErr("ETIMEOUT"),
      dnsErr("ETIMEOUT"),
      dnsErr("ENOTFOUND"), // resets consecutive transport error counter
      dnsErr("ETIMEOUT"),
      dnsErr("ECONNREFUSED"),
      dnsErr("ESERVFAIL"),
    ];
    let idx = 0;
    const res = await waitForTryCloudflareDns("https://blocked-udp.trycloudflare.com", {
      budgetMs: 5_000,
      pollIntervalMs: 5,
      maxTransportErrors: 3,
      resolveAuthNsIps: async () => ["108.162.192.1"],
      queryAuthoritative: async () => {
        const err = sequence[idx++];
        if (err) throw err;
        return ["104.16.1.1"];
      },
    });
    expect(res.status).toBe("fallback");
    expect(idx).toBe(6);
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

  it("returns timeout on deadline exhaustion and emits slow-notice phase updates", async () => {
    const phases: string[] = [];
    const res = await waitForTryCloudflareDns("https://never-publishes.trycloudflare.com", {
      budgetMs: 30,
      pollIntervalMs: 10,
      slowNoticeThresholdMs: 0,
      onPhase: (d) => phases.push(d),
      resolveAuthNsIps: async () => ["108.162.192.1"],
      queryAuthoritative: async () => {
        throw dnsErr("ENOTFOUND");
      },
    });
    expect(res.status).toBe("timeout");
    expect(phases.some((p) => p.includes("trycloudflare.com propagation can take a few minutes"))).toBe(
      true,
    );
  });
});

describe("verifyManagedSharePublicOrigin provider-aware error copy", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("produces Cloudflare-specific ENOTFOUND error and hint when provider is cloudflared", async () => {
    vi.spyOn(https, "request").mockImplementation((() => {
      const req = new EventEmitter() as unknown as ReturnType<typeof https.request>;
      req.end = (() => {
        queueMicrotask(() => req.emit("error", dnsErr("ENOTFOUND", "getaddrinfo ENOTFOUND")));
        return req;
      }) as typeof req.end;
      req.destroy = (() => req) as typeof req.destroy;
      return req;
    }) as typeof https.request);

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
    vi.spyOn(https, "request").mockImplementation(((_opts: unknown, cb?: unknown) => {
      const req = new EventEmitter() as unknown as ReturnType<typeof https.request>;
      req.end = (() => {
        queueMicrotask(() => {
          const res = new EventEmitter() as EventEmitter & {
            statusCode: number;
            headers: Record<string, string>;
            complete: boolean;
          };
          res.statusCode = 530;
          res.headers = {};
          res.complete = true;
          if (typeof cb === "function") cb(res);
          res.emit("end");
        });
        return req;
      }) as typeof req.end;
      req.destroy = (() => req) as typeof req.destroy;
      return req;
    }) as typeof https.request);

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
});
