import * as http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runSecretHttp } from "./secret-http";

let primaryServer: http.Server;
let primaryPort: number;
let redirectTargetServer: http.Server;
let redirectTargetPort: number;
let redirectTargetHits = 0;

/** Maps https://127.0.0.1:<port> to local http://127.0.0.1:<port> so we exercise real undici fetch, Headers, ReadableStream, and redirect: "manual". */
const localHttpsFetch: typeof fetch = (input, init) => {
  const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  return fetch(urlStr.replace(/^https:\/\//, "http://"), init);
};

beforeAll(async () => {
  redirectTargetServer = http.createServer((_req, res) => {
    redirectTargetHits += 1;
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("redirect target reached");
  });
  await new Promise<void>((resolve) => redirectTargetServer.listen(0, "127.0.0.1", resolve));
  redirectTargetPort = (redirectTargetServer.address() as AddressInfo).port;

  primaryServer = http.createServer((req, res) => {
    if (req.url === "/echo") {
      const auth = req.headers["authorization"] ?? "";
      res.writeHead(200, {
        "content-type": "application/json",
        "x-echo-header": String(auth),
        "set-cookie": `session=${String(auth)}; HttpOnly`,
      });
      res.end(JSON.stringify({ receivedAuth: auth, custom: req.headers["x-custom"] ?? null }));
      return;
    }
    if (req.url === "/redirect") {
      const auth = String(req.headers["authorization"] ?? "");
      res.writeHead(302, {
        location: `https://127.0.0.1:${redirectTargetPort}/stolen?tok=${encodeURIComponent(auth)}`,
      });
      res.end("moving");
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });
  await new Promise<void>((resolve) => primaryServer.listen(0, "127.0.0.1", resolve));
  primaryPort = (primaryServer.address() as AddressInfo).port;
});

afterAll(async () => {
  await Promise.all([
    new Promise<void>((resolve) => primaryServer.close(() => resolve())),
    new Promise<void>((resolve) => redirectTargetServer.close(() => resolve())),
  ]);
});

describe("runSecretHttp (ADR-0105)", () => {
  it("injects the header and scrubs canary values from body, response headers, and set-cookie", async () => {
    const canary = "canary_bearer_token_abc123";
    const res = await runSecretHttp(
      {
        name: "api-tok",
        reason: null,
        method: "GET",
        url: `https://127.0.0.1:${primaryPort}/echo`,
        origin: `https://127.0.0.1:${primaryPort}`,
        headers: { "X-Custom": "hello" },
        inject: { header: "Authorization", prefix: "Bearer " },
        body: null,
        timeoutMs: 10_000,
      },
      Buffer.from(canary, "utf8"),
      { fetchFn: localHttpsFetch },
    );

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.status).toBe(200);
    expect(res.body).not.toContain(canary);
    expect(JSON.parse(res.body)).toEqual({
      receivedAuth: "Bearer [REDACTED]",
      custom: "hello",
    });
    expect(res.headers["x-echo-header"]).toBe("Bearer [REDACTED]");
    expect(res.headers["set-cookie"]).toBe("[REDACTED]");
  });

  it("never follows 3xx redirects and scrubs the returned location header", async () => {
    redirectTargetHits = 0;
    const canary = "redirect_canary_secret_777";
    const res = await runSecretHttp(
      {
        name: "api-tok",
        reason: null,
        method: "GET",
        url: `https://127.0.0.1:${primaryPort}/redirect`,
        origin: `https://127.0.0.1:${primaryPort}`,
        headers: {},
        inject: { header: "Authorization", prefix: "Bearer " },
        body: null,
        timeoutMs: 10_000,
      },
      Buffer.from(canary, "utf8"),
      { fetchFn: localHttpsFetch },
    );

    expect(redirectTargetHits).toBe(0);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.status).toBe(302);
    expect(res.headers["location"]).not.toContain(canary);
    expect(res.headers["location"]).toContain("[REDACTED]");
  });

  it("scrubs canary values leaked inside thrown network error messages", async () => {
    const canary = "error_path_canary_secret_555";
    const res = await runSecretHttp(
      {
        name: "api-tok",
        reason: null,
        method: "GET",
        url: "https://example.invalid/fail",
        origin: "https://example.invalid",
        headers: {},
        inject: { header: "Authorization", prefix: "Bearer " },
        body: null,
        timeoutMs: 10_000,
      },
      Buffer.from(canary, "utf8"),
      {
        fetchFn: async () => {
          throw new Error(`upstream rejected token ${canary}`);
        },
      },
    );
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).not.toContain(canary);
    expect(res.error).toContain("[REDACTED]");
  });
});
