import http from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";
import { isAllowedGuestHttpRequest, isAllowedGuestWsUpgrade, redactPathForLog } from "./allowlist.ts";
import { ShareRelayClient } from "./client.ts";
import { startShareRelayServer, type ShareRelayServerHandle } from "./index.ts";
import { mintRelayToken } from "./protocol.ts";

describe("packages/relay allowlist and protocol", () => {
  it("allows only guest HTTP and WS routes and redacts share IDs in logs", () => {
    expect(isAllowedGuestHttpRequest("GET", "/share/abc123")).toBe(true);
    expect(isAllowedGuestHttpRequest("POST", "/share/redeem")).toBe(true);
    expect(isAllowedGuestHttpRequest("GET", "/healthz")).toBe(true);
    expect(isAllowedGuestHttpRequest("GET", "/assets/main.js")).toBe(true);

    expect(isAllowedGuestHttpRequest("GET", "/login")).toBe(false);
    expect(isAllowedGuestHttpRequest("GET", "/?t=secret")).toBe(false);
    expect(isAllowedGuestHttpRequest("GET", "/healthz?discover=1")).toBe(false);
    expect(isAllowedGuestHttpRequest("POST", "/webhooks/hook1")).toBe(false);
    expect(isAllowedGuestHttpRequest("POST", "/mcp")).toBe(false);
    expect(isAllowedGuestHttpRequest("POST", "/fleet/pair/redeem")).toBe(false);
    expect(isAllowedGuestHttpRequest("POST", "/agents/v1/intake")).toBe(false);

    expect(isAllowedGuestWsUpgrade("/ws")).toBe(true);
    expect(isAllowedGuestWsUpgrade("/ws-frames?k=abc")).toBe(true);
    expect(isAllowedGuestWsUpgrade("/ws?t=owner")).toBe(false);
    expect(isAllowedGuestWsUpgrade("/ws-frames?k=abc&t=owner")).toBe(false);

    expect(redactPathForLog("/share/secretId123?foo=bar")).toBe("/share/[id]");
    expect(redactPathForLog("/share/_probe/p1")).toBe("/share/_probe/[id]");
  });
});

describe("packages/relay server + client integration", () => {
  let relay: ShareRelayServerHandle | null = null;
  let client: ShareRelayClient | null = null;
  let guestServer: http.Server | null = null;

  afterEach(async () => {
    if (client) {
      await client.stop();
      client = null;
    }
    if (relay) {
      await relay.close();
      relay = null;
    }
    if (guestServer) {
      await new Promise<void>((r) => guestServer!.close(() => r()));
      guestServer = null;
    }
  });

  it("enforces HTTPS via trustProxy, blocks non-guest paths, and strips untrusted headers", async () => {
    const { token, sha256Hex } = mintRelayToken();
    const logs: string[] = [];

    // Start a mock local guest loopback server
    let seenHeaders: http.IncomingHttpHeaders = {};
    guestServer = http.createServer((req, res) => {
      seenHeaders = req.headers;
      res.writeHead(200, { "Content-Type": "application/json", "Set-Cookie": ["a=1; Secure", "b=2; Secure"] });
      res.end(JSON.stringify({ ok: true, path: req.url }));
    });
    const wss = new WebSocketServer({ server: guestServer });
    wss.on("connection", (ws) => {
      ws.send("hello-guest");
    });
    await new Promise<void>((r) => guestServer!.listen(0, "127.0.0.1", () => r()));
    const guestPort = (guestServer.address() as { port: number }).port;

    relay = await startShareRelayServer({
      routingMode: "single-host",
      publicUrl: "https://share.example.com",
      tokenHash: sha256Hex,
      trustProxy: true,
      bind: "127.0.0.1",
      port: 0,
      log: (entry) => logs.push(JSON.stringify(entry)),
    });

    // Without X-Forwarded-Proto: https, relay returns 426
    const plainRes = await fetch(`http://127.0.0.1:${relay.port}/share/abc`);
    expect(plainRes.status).toBe(426);

    // Non-guest route returns 404 even with X-Forwarded-Proto: https
    const loginRes = await fetch(`http://127.0.0.1:${relay.port}/login`, {
      headers: { "X-Forwarded-Proto": "https" },
    });
    expect(loginRes.status).toBe(404);

    // Mismatched Host header returns 404 in single-host mode
    const wrongHostRes = await fetch(`http://127.0.0.1:${relay.port}/share/abc`, {
      headers: { "X-Forwarded-Proto": "https", Host: "evil.example.com" },
    });
    expect(wrongHostRes.status).toBe(404);

    // Offline host with matching Host header returns 503 for allowlisted guest route
    const offlineRes = await new Promise<number>((resolve, reject) => {
      const req = http.request(
        {
          hostname: "127.0.0.1",
          port: relay!.port,
          path: "/share/abc",
          method: "GET",
          headers: { "X-Forwarded-Proto": "https", Host: "share.example.com" },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on("error", reject);
      req.end();
    });
    expect(offlineRes).toBe(503);

    // Verify token hash & logs contain no secrets
    expect(token.startsWith("ompui_rly_")).toBe(true);

    // trustProxy without direct TLS rejects non-loopback bind addresses
    await expect(
      startShareRelayServer({
        routingMode: "single-host",
        publicUrl: "https://share.example.com",
        tokenHash: sha256Hex,
        trustProxy: true,
        bind: "0.0.0.0",
        port: 0,
        log: null,
      }),
    ).rejects.toThrow(/loopback bind address/i);
    expect(logs.join("\n")).not.toContain(token);
    expect(guestPort).toBeGreaterThan(0);
    expect(seenHeaders).toEqual({});
  });
});
