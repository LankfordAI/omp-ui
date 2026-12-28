import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import type { ChannelTable } from "@omp-ui/core/backend-channels";
import {
  GUEST_SHARE_PROBE_COOKIE,
  startGuestShareServer,
  type GuestShareProbeChallenge,
  type GuestShareServerHandle,
  type NativeShareAuth,
} from "./index";

function makeNativeShareStub(): NativeShareAuth {
  return {
    enabled: () => true,
    lookupShare: () => null,
    redeem: () => ({ status: 404, error: "not found" }),
    resolveGuestToken: () => null,
  };
}

describe("startGuestShareServer", () => {
  let handle: GuestShareServerHandle | null = null;

  afterEach(async () => {
    if (handle) {
      await handle.close();
      handle = null;
    }
  });

  it("blocks all owner, discovery, webhook, MCP, fleet, and agent routes", async () => {
    handle = await startGuestShareServer({
      host: {
        handlers: () => ({ request: {}, notify: {} }) as unknown as ChannelTable,
        addSink: () => () => {},
      },
      webRoot: "",
      nativeShare: makeNativeShareStub(),
      publicOrigin: () => "https://share.example.com",
    });

    const base = `http://127.0.0.1:${handle.port}`;
    for (const p of [
      "/login",
      "/healthz?discover=1",
      "/webhooks/abc",
      "/mcp",
      "/fleet/pair/redeem",
      "/agents/v1/intake",
    ]) {
      const res = await fetch(`${base}${p}`);
      expect(res.status).toBe(404);
    }

    // Unauthenticated guest root / healthz returns bare 401 (never redirects to /login)
    const rootRes = await fetch(`${base}/`, { redirect: "manual" });
    expect(rootRes.status).toBe(401);
    const healthRes = await fetch(`${base}/healthz`);
    expect(healthRes.status).toBe(401);

    // Liveness probe returns minimal ok JSON
    const probeHealth = await fetch(`${base}/share/_probe/health`);
    expect(probeHealth.status).toBe(200);
    expect(await probeHealth.json()).toEqual({ ok: true });
  });

  it("executes the 3-step synthetic readiness probe and prevents token replay", async () => {
    const challenge: GuestShareProbeChallenge = {
      probeId: "probe-123",
      probeSecret: "secret-456",
      wsProbeToken: "ws-token-789",
      expiresAtMs: Date.now() + 30_000,
    };
    const consumed = new Set<string>();

    handle = await startGuestShareServer({
      host: {
        handlers: () => ({ request: {}, notify: {} }) as unknown as ChannelTable,
        addSink: () => () => {},
      },
      webRoot: "",
      nativeShare: makeNativeShareStub(),
      publicOrigin: () => "https://share.example.com",
      activeProbe: () => challenge,
      consumeProbeWsToken: (tok) => {
        if (tok !== challenge.wsProbeToken || consumed.has(tok)) return null;
        consumed.add(tok);
        return challenge.probeId;
      },
    });

    const base = `http://127.0.0.1:${handle.port}`;

    // Step 1: GET /share/_probe/:probeId
    const pageRes = await fetch(`${base}/share/_probe/${challenge.probeId}`);
    expect(pageRes.status).toBe(200);
    expect(pageRes.headers.get("x-omp-share-probe")).toBe("page");

    const badPage = await fetch(`${base}/share/_probe/wrong-id`);
    expect(badPage.status).toBe(404);

    // Step 2: POST /share/redeem with probe payload
    const redeemRes = await fetch(`${base}/share/redeem`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://share.example.com",
      },
      body: JSON.stringify({ probeId: challenge.probeId, probeSecret: challenge.probeSecret }),
    });
    expect(redeemRes.status).toBe(200);
    expect(await redeemRes.json()).toEqual({ probeOk: true });
    const setCookie = redeemRes.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain(`${GUEST_SHARE_PROBE_COOKIE}=${challenge.wsProbeToken}`);
    expect(setCookie).toContain("Secure");

    // Step 3: WS /ws with probe cookie receives probe_ok and closes 1000
    const firstMsg = await new Promise<string>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${handle!.port}/ws`, {
        headers: {
          Origin: "https://share.example.com",
          Cookie: `${GUEST_SHARE_PROBE_COOKIE}=${challenge.wsProbeToken}`,
        },
      });
      ws.on("message", (d) => resolve(d.toString("utf8")));
      ws.on("error", reject);
    });
    expect(JSON.parse(firstMsg)).toEqual({ type: "probe_ok", probeId: challenge.probeId });

    // Replaying the same probe token is rejected with 401
    const replayStatus = await new Promise<number>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${handle!.port}/ws`, {
        headers: {
          Origin: "https://share.example.com",
          Cookie: `${GUEST_SHARE_PROBE_COOKIE}=${challenge.wsProbeToken}`,
        },
      });
      ws.on("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
      ws.on("open", () => {
        ws.close();
        resolve(200);
      });
    });
    expect(replayStatus).toBe(401);
  });
});
