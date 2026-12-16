import * as net from "node:net";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { CH, type ChannelTable } from "@omp-ui/core";
import {
  FLEET_PAIR_PATH,
  FLEET_PEER_TOKEN_PREFIX,
  type FleetPairRedeemRequest,
  type FleetPairRedeemResponse,
} from "@omp-ui/core/fleet-peers";
import {
  credentialDigest,
  currentRemoteAuth,
  currentRemoteCredentialDigest,
  redeemFleetPairingCode,
  startRemoteServer,
  withRemoteAuth,
  withRemoteCredentialDigest,
  type FleetPeerAuth,
  type RemoteAuthContext,
  type RemoteHost,
  type RemoteServerHandle,
} from "./index";
import {
  decodeBinaryEvent,
  decodeFrameDelivery,
  makeFrameAck,
  parseServerFrame,
  REMOTE_CLOSE_REVOKED,
  REMOTE_FRAME_KEY_PARAM,
  REMOTE_FRAME_WS_PATH,
  REMOTE_WS_PATH,
  type FrameDelivery,
} from "./protocol";
import {
  hashRemotePassword,
  mintRemoteToken,
  passwordSessionCredential,
} from "./token";

const TOKEN = mintRemoteToken();

interface FakeHost extends RemoteHost {
  /** Every notify the table received, in order. */
  readonly notified: Array<{ ch: string; args: unknown[] }>;
  /** Fires every registered sink, as MainBackend.send() does. */
  emit(channel: string, args: unknown[]): void;
}

function fakeHost(): FakeHost {
  const notified: Array<{ ch: string; args: unknown[] }> = [];
  const sinks = new Set<(channel: string, args: unknown[]) => void>();
  const table = {
    request: {
      [CH.getState]: () => ({ ok: 1 }),
      [CH.setPersistentAgentsEnabled]: () => true,
      [CH.getRemoteState]: () => {
        throw new Error("nope");
      },
      [CH.getBranchDiff]: function (_project: string, base?: string | null) {
        return { base, argumentLength: arguments.length };
      },
    },
    notify: {
      [CH.ptyWrite]: (tabId: string, data: string) => {
        notified.push({ ch: CH.ptyWrite, args: [tabId, data] });
      },
      [CH.browserPaneSubscribe]: (tabId: string, clientId: string, on: boolean) => {
        notified.push({ ch: CH.browserPaneSubscribe, args: [tabId, clientId, on] });
      },
      [CH.devicePaneSubscribe]: (tabId: string, clientId: string, on: boolean) => {
        notified.push({ ch: CH.devicePaneSubscribe, args: [tabId, clientId, on] });
      },
    },
  } as unknown as ChannelTable;
  return {
    notified,
    handlers: () => table,
    addSink(sink) {
      sinks.add(sink);
      return () => sinks.delete(sink);
    },
    emit(channel, args) {
      for (const sink of sinks) sink(channel, args);
    },
  };
}

const open: RemoteServerHandle[] = [];
const sockets: WebSocket[] = [];
const frameKeys = new WeakMap<WebSocket, string>();

afterEach(async () => {
  for (const ws of sockets.splice(0)) ws.close();
  for (const h of open.splice(0)) await h.close();
});

async function serve(
  overrides: Partial<Parameters<typeof startRemoteServer>[0]> = {},
): Promise<{ handle: RemoteServerHandle; host: FakeHost; base: string }> {
  const host = (overrides.host as FakeHost | undefined) ?? fakeHost();
  const handle = await startRemoteServer({
    host,
    token: TOKEN,
    bind: "localhost",
    port: 0,
    // Deliberately absent: the static route's 503 branch is not what these cases exercise.
    webRoot: "/nonexistent-web-root",
    ...overrides,
  });
  open.push(handle);
  return { handle, host, base: `http://127.0.0.1:${handle.port}` };
}

/** Waits for the reliable socket's pairing handshake, consuming it before request assertions. */
function connect(
  base: string,
  token: string | null,
  headers?: Record<string, string>,
): Promise<WebSocket> {
  const url = `${base.replace("http://", "ws://")}${REMOTE_WS_PATH}${token === null ? "" : `?t=${token}`}`;
  const ws = new WebSocket(url, { headers });
  sockets.push(ws);
  return new Promise((resolve, reject) => {
    ws.once("message", (raw: Buffer) => {
      const frame = parseServerFrame(JSON.parse(raw.toString("utf8")));
      if (frame?.t !== "frames") {
        reject(new Error("missing frame pairing handshake"));
        return;
      }
      frameKeys.set(ws, frame.key);
      resolve(ws);
    });
    ws.once("close", () => reject(new Error("closed before open")));
    ws.once("error", () => {
      /* the close handler is the one that settles */
    });
  });
}

/** Next text frame as parsed JSON. */
function nextJson(ws: WebSocket): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    ws.once("message", (raw: Buffer) => resolve(JSON.parse(raw.toString("utf8"))));
  });
}

function nextBinary(ws: WebSocket): Promise<Buffer> {
  return new Promise((resolve) => {
    const onMessage = (raw: Buffer, isBinary: boolean): void => {
      if (!isBinary) {
        ws.once("message", onMessage);
        return;
      }
      resolve(raw);
    };
    ws.once("message", onMessage);
  });
}

interface FramePeer {
  ws: WebSocket;
  deliveries: FrameDelivery[];
}

function connectFrames(
  base: string,
  key: string | null,
  token: string | null = TOKEN,
  headers?: Record<string, string>,
): Promise<FramePeer> {
  const url = new URL(`${base.replace("http://", "ws://")}${REMOTE_FRAME_WS_PATH}`);
  if (key !== null) url.searchParams.set(REMOTE_FRAME_KEY_PARAM, key);
  if (token !== null) url.searchParams.set("t", token);
  const ws = new WebSocket(url, { headers });
  sockets.push(ws);
  const deliveries: FramePeer["deliveries"] = [];
  ws.on("message", (raw: Buffer, isBinary: boolean) => {
    expect(isBinary).toBe(true);
    const frame = decodeFrameDelivery(new Uint8Array(raw));
    expect(frame).not.toBeNull();
    if (frame !== null) deliveries.push(frame);
  });
  return new Promise<FramePeer>((resolve, reject) => {
    ws.once("open", () => resolve({ ws, deliveries }));
    ws.once("error", reject);
    ws.once("close", () => reject(new Error("closed before open")));
  });
}

async function reliableBarrier(ws: WebSocket): Promise<void> {
  const response = nextJson(ws);
  ws.send(JSON.stringify({ t: "req", id: 999, ch: CH.getState, args: [] }));
  expect(await response).toMatchObject({ t: "res", id: 999, ok: true });
}

/** Same-socket ping/pong proves prior ACKs and their outgoing deliveries have been processed. */
function frameBarrier(ws: WebSocket): Promise<void> {
  return new Promise<void>((resolve) => {
    ws.once("pong", () => resolve());
    ws.ping();
  });
}

async function subscribe(
  ws: WebSocket,
  tabId: string,
  clientId = "viewer",
  on = true,
  channel: string = CH.browserPaneSubscribe,
): Promise<void> {
  ws.send(JSON.stringify({ t: "notify", ch: channel, args: [tabId, clientId, on] }));
  await reliableBarrier(ws);
}

async function ack(peer: FramePeer, id: number): Promise<void> {
  peer.ws.send(JSON.stringify(makeFrameAck(id)));
  await frameBarrier(peer.ws);
}

function closeSocket(ws: WebSocket): Promise<number> {
  return new Promise<number>((resolve) => {
    ws.once("close", (code) => resolve(code));
    ws.close();
  });
}

describe("startRemoteServer auth", () => {
  it("rejects every route without a token, manifest included", async () => {
    const { base } = await serve();
    for (const route of ["/", "/manifest.webmanifest", "/healthz"]) {
      const res = await fetch(`${base}${route}`);
      expect(res.status).toBe(401);
      expect(await res.text()).toBe("unauthorized");
    }
  });

  it("accepts a query token, sets the cookie, and then accepts the cookie alone", async () => {
    const { base } = await serve();
    const res = await fetch(`${base}/?t=${TOKEN}`, { redirect: "manual" });
    // No bundle on disk, so the static route answers 503 — the point is that auth passed.
    expect(res.status).toBe(503);
    const cookie = res.headers.get("set-cookie");
    expect(cookie).toContain("omp_ui_token=");
    expect(cookie).toContain("HttpOnly");

    const jar = cookie!.split(";")[0];
    const second = await fetch(`${base}/healthz`, { headers: { cookie: jar } });
    expect(second.status).toBe(200);
    expect(await second.text()).toBe("ok");
  });

  it("accepts a bearer header", async () => {
    const { base } = await serve();
    const res = await fetch(`${base}/healthz`, { headers: { authorization: `Bearer ${TOKEN}` } });
    expect(res.status).toBe(200);
  });

  it("rejects a wrong token", async () => {
    const { base } = await serve();
    const res = await fetch(`${base}/healthz?t=${mintRemoteToken()}`);
    expect(res.status).toBe(401);
  });

  it("serves the manifest with the token in start_url", async () => {
    const { base } = await serve();
    // The query token authenticates only `/` now (finding 9); the manifest is
    // fetched with the header (or the cookie the pairing page set).
    const res = await fetch(`${base}/manifest.webmanifest`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/manifest+json");
    const body = (await res.json()) as { start_url: string; display: string };
    expect(body.start_url).toContain(TOKEN);
    expect(body.display).toBe("standalone");
  });

  it("marks the session cookie Secure only behind X-Forwarded-Proto: https", async () => {
    // Login redirect path.
    const withTls = await serve({ password: PW_HASH });
    const login = await postLogin(withTls.base, PW, { "X-Forwarded-Proto": "https" });
    expect(login.status).toBe(302);
    expect(login.headers.get("set-cookie")).toContain("; Secure");

    const plain = await serve({ password: PW_HASH });
    const plainLogin = await postLogin(plain.base, PW);
    expect(plainLogin.status).toBe(302);
    expect(plainLogin.headers.get("set-cookie")).not.toContain("Secure");

    // Pairing query-hit re-set path.
    const { base } = await serve();
    const paired = await fetch(`${base}/?t=${TOKEN}`, {
      headers: { "X-Forwarded-Proto": "https" },
      redirect: "manual",
    });
    expect(paired.status).toBe(503);
    expect(paired.headers.get("set-cookie")).toContain("; Secure");

    const plainPair = await fetch(`${base}/?t=${TOKEN}`, { redirect: "manual" });
    expect(plainPair.status).toBe(503);
    expect(plainPair.headers.get("set-cookie")).not.toContain("Secure");
  });

  it("ignores the query token off the pairing surface", async () => {
    const { base } = await serve();
    // The landing page still pairs via ?t=, and it sets the cookie the rest
    // of the session uses.
    const paired = await fetch(`${base}/?t=${TOKEN}`, { redirect: "manual" });
    expect(paired.status).toBe(503);
    expect(paired.headers.get("set-cookie")).toContain("omp_ui_token=");

    // A tokened deep link (bookmarked asset URL, pasted healthz link) can no
    // longer ride the query parameter: 401, the client re-pairs via /login
    // redirect or a fresh pairing link.
    for (const route of ["/manifest.webmanifest", "/healthz", "/whatever.js"]) {
      const res = await fetch(`${base}${route}?t=${TOKEN}`);
      expect(res.status).toBe(401);
    }

    // The cookie from the pairing hit authenticates everything.
    const jar = paired.headers.get("set-cookie")!.split(";")[0];
    expect((await fetch(`${base}/healthz`, { headers: { cookie: jar } })).status).toBe(200);
  });
});

const PW = "correct-horse-battery";
const PW_HASH = hashRemotePassword(PW);

/** Native form POST to /login, following no redirects. */
function postLogin(base: string, password: string, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(`${base}/login`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", ...headers },
    body: `password=${encodeURIComponent(password)}`,
    redirect: "manual",
  });
}

/** Opens a socket authenticated only by the given cookie header. */
function connectWithCookie(base: string, cookie: string): Promise<WebSocket> {
  return connect(base, null, { cookie });
}

describe("startRemoteServer password auth", () => {
  it("redirects an unauthenticated GET / to /login, but /healthz stays a bare 401", async () => {
    const { base } = await serve({ password: PW_HASH });
    const res = await fetch(`${base}/`, { redirect: "manual" });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/login");

    const health = await fetch(`${base}/healthz`);
    expect(health.status).toBe(401);
    expect(health.headers.get("location")).toBeNull();
    expect(await health.text()).toBe("unauthorized");
  });

  it("serves the login form at GET /login", async () => {
    const { base } = await serve({ password: PW_HASH });
    const res = await fetch(`${base}/login`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const body = await res.text();
    expect(body).toContain('name="password"');
    expect(body).toContain('<form method="post" action="/login">');
  });

  it("answers a wrong password with 401 and an empty password with 400", async () => {
    const { base } = await serve({ password: PW_HASH });
    const wrong = await postLogin(base, "wrong-horse-battery");
    expect(wrong.status).toBe(401);
    expect(await wrong.text()).toContain("Wrong password");

    const empty = await fetch(`${base}/login`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "password=",
      redirect: "manual",
    });
    expect(empty.status).toBe(400);
    expect(await empty.text()).toContain("Password is required");
  });

  it("refuses a cross-site Origin with 403, no cookie, and no throttle entry", async () => {
    const { base } = await serve({ password: PW_HASH });
    // Send 5 cross-site attempts (the full throttle lockout threshold) and
    // prove none are ingested as password guesses.
    for (let i = 0; i < 5; i++) {
      const res = await postLogin(base, PW, { Origin: "http://evil.example" });
      expect(res.status).toBe(403);
      expect(res.headers.get("set-cookie")).toBeNull();
    }
    const crossSiteFetch = await postLogin(base, PW, { "Sec-Fetch-Site": "cross-site" });
    expect(crossSiteFetch.status).toBe(403);
    const sameOrigin = await postLogin(base, PW, { Origin: new URL(base).origin });
    expect(sameOrigin.status).toBe(302);
  });

  it("accepts a same-origin Origin (case-insensitive host) and a missing Origin", async () => {
    const { base } = await serve({ password: PW_HASH });
    const parsed = new URL(base);
    expect((await postLogin(base, PW, { Origin: parsed.origin })).status).toBe(302);
    // No Origin header at all: the CLI/curl path.
    expect((await postLogin(base, PW)).status).toBe(302);
  });

  it("answers a correct password with a redirect and a session cookie that then works", async () => {
    const { base } = await serve({ password: PW_HASH });
    const res = await postLogin(base, PW);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/");
    const cookie = res.headers.get("set-cookie");
    expect(cookie).toContain("omp_ui_token=");
    expect(cookie).toContain("HttpOnly");

    const jar = cookie!.split(";")[0];
    const health = await fetch(`${base}/healthz`, { headers: { cookie: jar } });
    expect(health.status).toBe(200);
    expect(await health.text()).toBe("ok");
  });

  it("keeps the token working as a fallback while a password is set", async () => {
    const { base } = await serve({ password: PW_HASH });
    const query = await fetch(`${base}/?t=${TOKEN}`, { redirect: "manual" });
    // No bundle on disk, so the static route answers 503 — the point is that auth passed.
    expect(query.status).toBe(503);
    expect(query.headers.get("set-cookie")).toContain("omp_ui_token=");

    const bearer = await fetch(`${base}/healthz`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(bearer.status).toBe(200);
  });

  it("accepts a WS upgrade carrying only the session cookie, and rejects one with none", async () => {
    const { base } = await serve({ password: PW_HASH });
    const cred = passwordSessionCredential(PW_HASH.hash);
    const ws = await connectWithCookie(base, `omp_ui_token=${cred}`);
    expect(ws.readyState).toBe(WebSocket.OPEN);
    await expect(connectWithCookie(base, "omp_ui_token=nope")).rejects.toThrow(
      "closed before open",
    );
  });

  it("locks an IP out after five failed logins and a fresh server is not locked", async () => {
    const { base } = await serve({ password: PW_HASH });
    for (let i = 0; i < 5; i++) {
      const res = await postLogin(base, "wrong-horse-battery");
      expect(res.status, `attempt ${i + 1}`).toBe(401);
    }
    const locked = await postLogin(base, "wrong-horse-battery");
    expect(locked.status).toBe(429);
    expect(Number(locked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await locked.text()).toContain("Too many attempts");
    // Even the right password is refused while locked.
    const stillLocked = await postLogin(base, PW);
    expect(stillLocked.status).toBe(429);

    // Lockout state is per-server: a fresh listener answers normally.
    const fresh = await serve({ password: PW_HASH });
    const ok = await postLogin(fresh.base, PW);
    expect(ok.status).toBe(302);
  });

  it("serves a bare manifest start_url in password mode", async () => {
    const { base } = await serve({ password: PW_HASH });
    const res = await fetch(`${base}/manifest.webmanifest`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { start_url: string };
    expect(body.start_url).toBe("./");
  });

  it("revokes old session cookies when the server restarts with a different password", async () => {
    const first = await serve({ password: PW_HASH });
    const cred = passwordSessionCredential(PW_HASH.hash);
    const health = await fetch(`${first.base}/healthz`, {
      headers: { cookie: `omp_ui_token=${cred}` },
    });
    expect(health.status).toBe(200);
    const port = first.handle.port;
    open.splice(open.indexOf(first.handle), 1);
    await first.handle.close();

    const second = await startRemoteServer({
      host: fakeHost(),
      token: TOKEN,
      bind: "localhost",
      port,
      webRoot: "/nonexistent-web-root",
      password: hashRemotePassword("some-other-passphrase"),
    });
    open.push(second);
    const stale = await fetch(`http://127.0.0.1:${port}/healthz`, {
      headers: { cookie: `omp_ui_token=${cred}` },
    });
    expect(stale.status).toBe(401);
  });
});

describe("startRemoteServer websocket", () => {
  it("refuses an upgrade without a token and accepts one with it", async () => {
    const { base } = await serve();
    await expect(connect(base, null)).rejects.toThrow("closed before open");
    const ws = await connect(base, TOKEN);
    expect(ws.readyState).toBe(WebSocket.OPEN);
  });

  it("refuses an upgrade on a path other than /ws", async () => {
    const { base } = await serve();
    const ws = new WebSocket(`${base.replace("http://", "ws://")}/nope?t=${TOKEN}`);
    sockets.push(ws);
    await expect(
      new Promise((resolve, reject) => {
        ws.once("open", () => resolve(null));
        ws.once("close", () => reject(new Error("closed before open")));
        ws.once("error", () => {});
      }),
    ).rejects.toThrow("closed before open");
  });

  it("answers a request from the host's table", async () => {
    const { base } = await serve();
    const ws = await connect(base, TOKEN);
    const reply = nextJson(ws);
    ws.send(JSON.stringify({ t: "req", id: 1, ch: CH.getState, args: [] }));
    expect(await reply).toEqual({ t: "res", id: 1, ok: true, value: { ok: 1 } });
  });

  it("reports a throwing handler as ok:false with its message", async () => {
    const { base } = await serve();
    const ws = await connect(base, TOKEN);
    const reply = nextJson(ws);
    ws.send(JSON.stringify({ t: "req", id: 7, ch: CH.getRemoteState, args: [] }));
    expect(await reply).toEqual({ t: "res", id: 7, ok: false, message: "nope" });
  });

  it("returns a static decoder error for malformed request arguments", async () => {
    const { base } = await serve();
    const ws = await connect(base, TOKEN);
    const reply = nextJson(ws);
    ws.send(JSON.stringify({ t: "req", id: 8, ch: CH.getState, args: ["do-not-echo"] }));
    expect(await reply).toEqual({
      t: "res",
      id: 8,
      ok: false,
      message: `invalid arguments for ${CH.getState}: expected at most 0`,
    });
  });

  it("normalizes a WebSocket-null trailing optional argument", async () => {
    const { base } = await serve();
    const ws = await connect(base, TOKEN);
    const reply = nextJson(ws);
    ws.send(JSON.stringify({ t: "req", id: 9, ch: CH.getBranchDiff, args: ["/project", null] }));
    expect(await reply).toEqual({
      t: "res",
      id: 9,
      ok: true,
      value: { argumentLength: 2 },
    });
  });

  it("does not expose the desktop agent switch even to an authenticated operator", async () => {
    const { base } = await serve();
    const ws = await connect(base, TOKEN);
    const reply = nextJson(ws);
    ws.send(JSON.stringify({ t: "req", id: 3, ch: CH.setPersistentAgentsEnabled, args: [true] }));
    expect(await reply).toMatchObject({ ok: false, message: `unknown channel ${CH.setPersistentAgentsEnabled}` });
  });

  it("reports an unknown channel by name", async () => {
    const { base } = await serve();
    const ws = await connect(base, TOKEN);
    const reply = nextJson(ws);
    ws.send(JSON.stringify({ t: "req", id: 2, ch: "nope:nope", args: [] }));
    expect(await reply).toEqual({
      t: "res",
      id: 2,
      ok: false,
      message: "unknown channel nope:nope",
    });
  });

  it("routes a notify to the notify table and replies nothing", async () => {
    const { base, host } = await serve();
    const ws = await connect(base, TOKEN);
    let replied = false;
    ws.on("message", () => {
      replied = true;
    });
    ws.send(JSON.stringify({ t: "notify", ch: CH.ptyWrite, args: ["tab", "x"] }));
    // A round-trip through a known request proves the notify was processed first.
    const reply = nextJson(ws);
    ws.send(JSON.stringify({ t: "req", id: 3, ch: CH.getState, args: [] }));
    await reply;
    expect(host.notified).toEqual([{ ch: CH.ptyWrite, args: ["tab", "x"] }]);
    // The only frame seen was the request's own reply.
    expect(replied).toBe(true);
  });

  it("drops malformed notifications and keeps the socket usable", async () => {
    const { base, host } = await serve();
    const ws = await connect(base, TOKEN);
    ws.send(JSON.stringify({ t: "notify", ch: CH.ptyWrite, args: ["tab", 42] }));
    const reply = nextJson(ws);
    ws.send(JSON.stringify({ t: "req", id: 4, ch: CH.getState, args: [] }));
    expect(await reply).toMatchObject({ id: 4, ok: true });
    expect(host.notified).toEqual([]);
    expect(ws.readyState).toBe(WebSocket.OPEN);
  });

  it("accepts an Attachment-sized remote notification", async () => {
    const { base, host } = await serve();
    const ws = await connect(base, TOKEN);
    const payload = "x".repeat(2 * 1024 * 1024);
    ws.send(JSON.stringify({ t: "notify", ch: "pty:write", args: ["tab", payload] }));

    const reply = nextJson(ws);
    ws.send(JSON.stringify({ t: "req", id: 5, ch: "state:get", args: [] }));
    await reply;
    expect(host.notified).toEqual([{ ch: "pty:write", args: ["tab", payload] }]);
  });

  it("closes an over-limit client without taking down the server", async () => {
    const { base } = await serve();
    const ws = await connect(base, TOKEN);
    const closed = new Promise<number>((resolve) => ws.once("close", resolve));
    ws.send("x".repeat(64 * 1024 * 1024 + 1));
    expect(await closed).toBe(1009);

    const replacement = await connect(base, TOKEN);
    const reply = nextJson(replacement);
    replacement.send(JSON.stringify({ t: "req", id: 6, ch: "state:get", args: [] }));
    expect(await reply).toMatchObject({ id: 6, ok: true });
  }, 15_000);

  it("ignores non-JSON and unshaped frames without closing the socket", async () => {
    const { base } = await serve();
    const ws = await connect(base, TOKEN);
    ws.send("{not json");
    ws.send(JSON.stringify({ t: "req" }));
    ws.send(JSON.stringify([1, 2, 3]));
    const reply = nextJson(ws);
    ws.send(JSON.stringify({ t: "req", id: 4, ch: "state:get", args: [] }));
    expect(await reply).toMatchObject({ id: 4, ok: true });
    expect(ws.readyState).toBe(WebSocket.OPEN);
  });


});
describe("startRemoteServer keepalive (issue #890)", () => {
  // Real timers: the keepalive is a setInterval on the platform clock, so these
  // cases run against real time (fake timers would never let sockets exchange
  // ping/pong frames). Awaits are on real socket events; setTimeout only guards
  // regressions from hanging. Executor form (not Promise.withResolvers): the
  // node tsconfig lib is ES2022.
  const withGuard = <T>(promise: Promise<T>, ms: number, message: string): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(message)), ms);
      timer.unref();
      promise.then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        (error: unknown) => {
          clearTimeout(timer);
          reject(error as Error);
        },
      );
    });

  it("terminates a reliable client that never answers the second ping", async () => {
    const { base } = await serve({ keepAliveIntervalMs: 30 });
    // `autoPong: false` (ws >= 8.14, verified in node_modules/ws) stops the
    // client library from answering server pings, simulating a half-open phone
    // socket that still holds TCP open.
    const ws = new WebSocket(`${base.replace("http://", "ws://")}${REMOTE_WS_PATH}?t=${TOKEN}`, {
      autoPong: false,
    });
    sockets.push(ws);
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });

    // First tick marks alive and pings (no pong ever comes back), second tick
    // terminates: await the close event inside a 2s guard.
    const closed = new Promise<number>((resolve) => ws.once("close", (code) => resolve(code)));
    expect(await withGuard(closed, 2_000, "keepalive never terminated the silent client")).toBe(1006);
    expect(ws.readyState).toBe(WebSocket.CLOSED);
  });

  it("keeps a pinging client and its frame socket open across intervals and keeps answering requests", async () => {
    const { base } = await serve({ keepAliveIntervalMs: 30 });
    const ws = await connect(base, TOKEN);
    const frames = await connectFrames(base, frameKeys.get(ws)!);

    // The ws client answers every server ping automatically; wait for four
    // real keepalive pings (>=4 intervals) to land instead of a guessed sleep.
    const fourPings = withGuard(
      new Promise<void>((resolve) => {
        let seen = 0;
        ws.on("ping", () => {
          seen += 1;
          if (seen >= 4) resolve();
        });
      }),
      2_000,
      "keepalive pings never reached the healthy client",
    );
    await fourPings;
    expect(ws.readyState).toBe(WebSocket.OPEN);
    expect(frames.ws.readyState).toBe(WebSocket.OPEN);

    const reply = nextJson(ws);
    ws.send(JSON.stringify({ t: "req", id: 1, ch: CH.getState, args: [] }));
    expect(await reply).toEqual({ t: "res", id: 1, ok: true, value: { ok: 1 } });
  });
});

describe("startRemoteServer event fan-out", () => {
  it("mirrors one host event to every connected client", async () => {
    const { base, host } = await serve();
    const a = await connect(base, TOKEN);
    const b = await connect(base, TOKEN);
    const both = Promise.all([nextJson(a), nextJson(b)]);
    host.emit("state:changed", [{ projects: [] }]);
    expect(await both).toEqual([
      { t: "ev", ch: "state:changed", args: [{ projects: [] }] },
      { t: "ev", ch: "state:changed", args: [{ projects: [] }] },
    ]);
  });

  it("sends a byte payload as a binary frame decodeBinaryEvent resolves", async () => {
    const { base, host } = await serve();
    const ws = await connect(base, TOKEN);
    const frame = nextBinary(ws);
    host.emit("pty:data", ["tab-1", Buffer.from([1, 2, 3])]);
    const decoded = decodeBinaryEvent(new Uint8Array(await frame));
    expect(decoded?.channel).toBe("pty:data");
    expect(decoded?.tabId).toBe("tab-1");
    expect([...(decoded?.payload ?? [])]).toEqual([1, 2, 3]);
  });

});

describe("startRemoteServer paired frame stream", () => {
  it("requires both authentication and a live pairing key, and rejects duplicate companions", async () => {
    const { base } = await serve();
    const reliable = await connect(base, TOKEN);
    const other = await connect(base, TOKEN);
    const key = frameKeys.get(reliable)!;
    expect(key).toMatch(/^[a-f0-9]{64}$/);
    expect(frameKeys.get(other)).not.toBe(key);
    await expect(connectFrames(base, null)).rejects.toThrow("401");
    await expect(connectFrames(base, "bad-key")).rejects.toThrow("401");
    await expect(connectFrames(base, "0".repeat(64))).rejects.toThrow("401");
    await expect(connectFrames(base, key, null)).rejects.toThrow("401");
    await expect(connectFrames(base, key, mintRemoteToken())).rejects.toThrow("401");
    const frames = await connectFrames(base, key);
    await expect(connectFrames(base, key)).rejects.toThrow("409");
    await frameBarrier(frames.ws);
    await reliableBarrier(reliable);
  });

  it("accepts the same bearer and password-cookie authentication on both sockets", async () => {
    const { base } = await serve({ password: PW_HASH });
    const bearer = { authorization: `Bearer ${TOKEN}` };
    const node = await connect(base, null, bearer);
    const nodeFrames = await connectFrames(base, frameKeys.get(node)!, null, bearer);
    const cookie = `omp_ui_token=${passwordSessionCredential(PW_HASH.hash)}`;
    const browser = await connectWithCookie(base, cookie);
    const browserFrames = await connectFrames(base, frameKeys.get(browser)!, null, { cookie });
    await Promise.all([frameBarrier(nodeFrames.ws), frameBarrier(browserFrames.ws)]);
  });

  it("keeps PTY, shell, and control delivery reliable while a viewer withholds its image ACK", async () => {
    const { base, host } = await serve();
    const slow = await connect(base, TOKEN);
    const fast = await connect(base, TOKEN);
    const slowFrames = await connectFrames(base, frameKeys.get(slow)!);
    const fastFrames = await connectFrames(base, frameKeys.get(fast)!);
    await Promise.all([subscribe(slow, "tab"), subscribe(fast, "tab")]);
    const reliableChannels: string[] = [];
    slow.on("message", (raw: Buffer, binary: boolean) => {
      if (binary) reliableChannels.push(decodeBinaryEvent(new Uint8Array(raw))?.channel ?? "invalid");
    });
    host.emit(CH.onBrowserPaneFrame, ["tab", Uint8Array.of(1)]);
    await Promise.all([frameBarrier(slowFrames.ws), frameBarrier(fastFrames.ws)]);
    expect(slowFrames.deliveries[0]).toEqual(fastFrames.deliveries[0]);
    await ack(fastFrames, fastFrames.deliveries[0]!.id);
    for (let i = 2; i <= 100; i++) host.emit(CH.onBrowserPaneFrame, ["tab", Uint8Array.of(i)]);
    const pty = nextBinary(slow);
    host.emit(CH.onPtyData, ["tab", Uint8Array.of(7)]);
    expect(decodeBinaryEvent(new Uint8Array(await pty))?.payload).toEqual(Uint8Array.of(7));
    const shell = nextBinary(slow);
    host.emit(CH.onShellData, ["tab", Uint8Array.of(8)]);
    expect(decodeBinaryEvent(new Uint8Array(await shell))?.payload).toEqual(Uint8Array.of(8));
    const event = nextJson(slow);
    host.emit("state:changed", [{ projects: [] }]);
    expect(await event).toEqual({ t: "ev", ch: "state:changed", args: [{ projects: [] }] });
    await reliableBarrier(slow);
    await Promise.all([frameBarrier(slowFrames.ws), frameBarrier(fastFrames.ws)]);
    expect(reliableChannels).toEqual([CH.onPtyData, CH.onShellData]);
    expect(slowFrames.deliveries.map((frame) => frame.payload[0])).toEqual([1]);
    expect(fastFrames.deliveries.map((frame) => frame.payload[0])).toEqual([1, 2]);
    await ack(fastFrames, fastFrames.deliveries[1]!.id);
    expect(fastFrames.deliveries.map((frame) => frame.payload[0])).toEqual([1, 2, 100]);
    await ack(slowFrames, slowFrames.deliveries[0]!.id);
    expect(slowFrames.deliveries.map((frame) => frame.payload[0])).toEqual([1, 100]);
  });

  it("retains only the latest pending frame per tab and serves tabs fairly after matching ACKs", async () => {
    const { base, host } = await serve();
    const reliable = await connect(base, TOKEN);
    const frames = await connectFrames(base, frameKeys.get(reliable)!);
    await subscribe(reliable, "a");
    await subscribe(reliable, "b");
    host.emit(CH.onBrowserPaneFrame, ["a", Uint8Array.of(1)]);
    host.emit(CH.onBrowserPaneFrame, ["a", Uint8Array.of(2)]);
    host.emit(CH.onBrowserPaneFrame, ["b", Uint8Array.of(3)]);
    for (let i = 4; i <= 100; i++) host.emit(CH.onBrowserPaneFrame, ["a", Uint8Array.of(i)]);
    host.emit(CH.onBrowserPaneFrame, ["b", Uint8Array.of(101)]);
    host.emit(CH.onBrowserPaneFrame, ["unwatched", Uint8Array.of(255)]);
    await frameBarrier(frames.ws);
    const first = frames.deliveries[0]!.id;
    // A valid but non-current id, malformed ids, and an ACK on /ws give no credit.
    await ack(frames, first + 500);
    frames.ws.send(JSON.stringify({ t: "ack", id: String(first) }));
    frames.ws.send(JSON.stringify({ t: "ack", id: first + 0.5 }));
    reliable.send(JSON.stringify(makeFrameAck(first)));
    await reliableBarrier(reliable);
    await frameBarrier(frames.ws);
    expect(frames.deliveries.map((frame) => frame.payload[0])).toEqual([1]);
    await ack(frames, first);
    expect(frames.deliveries.map((frame) => [frame.tabId, frame.payload[0]])).toEqual([["a", 1], ["a", 100]]);
    host.emit(CH.onBrowserPaneFrame, ["a", Uint8Array.of(102)]);
    await ack(frames, first); // duplicate ACK must not release the second in-flight frame.
    expect(frames.deliveries.map((frame) => frame.payload[0])).toEqual([1, 100]);
    await ack(frames, frames.deliveries[1]!.id);
    expect(frames.deliveries.map((frame) => [frame.tabId, frame.payload[0]])).toEqual([
      ["a", 1], ["a", 100], ["b", 101],
    ]);
    await ack(frames, frames.deliveries[2]!.id);
    await ack(frames, frames.deliveries[3]!.id);
    expect(frames.deliveries.map((frame) => [frame.tabId, frame.payload[0]])).toEqual([
      ["a", 1], ["a", 100], ["b", 101], ["a", 102],
    ]);
  });

  it("captures synchronous subscription replay before a companion opens without leaking onto /ws", async () => {
    const host = fakeHost();
    const originalTable = host.handlers();
    host.handlers = () => ({
      ...originalTable,
      notify: {
        ...originalTable.notify,
        [CH.browserPaneSubscribe]: (tabId, clientId, on) => {
          originalTable.notify[CH.browserPaneSubscribe](tabId, clientId, on);
          if (on) host.emit(CH.onBrowserPaneFrame, [tabId, Uint8Array.of(42)]);
        },
      },
    });
    const { base } = await serve({ host });
    const reliable = await connect(base, TOKEN);
    const binary: Buffer[] = [];
    reliable.on("message", (raw: Buffer, isBinary: boolean) => {
      if (isBinary) binary.push(raw);
    });
    await subscribe(reliable, "cached");
    const frames = await connectFrames(base, frameKeys.get(reliable)!);
    await frameBarrier(frames.ws);
    expect(frames.deliveries.map((frame) => [frame.tabId, frame.payload[0]])).toEqual([["cached", 42]]);
    expect(binary).toEqual([]);
  });

  it("tracks joined client identities independently and drops pending bytes only on the last unsubscribe", async () => {
    const { base, host } = await serve();
    const reliable = await connect(base, TOKEN);
    const frames = await connectFrames(base, frameKeys.get(reliable)!);
    await subscribe(reliable, "tab", "one");
    await subscribe(reliable, "tab", "two");
    await subscribe(reliable, "tab", "one", false);
    await subscribe(reliable, "tab", "unknown", false);
    host.emit(CH.onBrowserPaneFrame, ["tab", Uint8Array.of(1)]);
    await frameBarrier(frames.ws);
    host.emit(CH.onBrowserPaneFrame, ["tab", Uint8Array.of(2)]);
    await subscribe(reliable, "tab", "two", false);
    await subscribe(reliable, "other");
    host.emit(CH.onBrowserPaneFrame, ["tab", Uint8Array.of(3)]);
    host.emit(CH.onBrowserPaneFrame, ["other", Uint8Array.of(4)]);
    await frameBarrier(frames.ws);
    // Unsubscribing cannot grant another send before the old image settles.
    expect(frames.deliveries.map((frame) => frame.payload[0])).toEqual([1]);
    await ack(frames, frames.deliveries[0]!.id);
    expect(frames.deliveries.map((frame) => [frame.tabId, frame.payload[0]])).toEqual([["tab", 1], ["other", 4]]);
    await ack(frames, frames.deliveries[1]!.id);
    expect(frames.deliveries.map((frame) => frame.payload[0])).toEqual([1, 4]);
  });

  it("keys pane subscriptions per frame channel so one tab's browser and device frames stay independent", async () => {
    const { base, host } = await serve();
    const reliable = await connect(base, TOKEN);
    const frames = await connectFrames(base, frameKeys.get(reliable)!);
    await subscribe(reliable, "tab", "viewer", true, CH.browserPaneSubscribe);
    await subscribe(reliable, "tab", "viewer", true, CH.devicePaneSubscribe);
    host.emit(CH.onBrowserPaneFrame, ["tab", Uint8Array.of(1)]);
    // A device frame for the same tab never replaces the pending browser frame.
    host.emit(CH.onDevicePaneFrame, ["tab", Uint8Array.of(2)]);
    host.emit(CH.onBrowserPaneFrame, ["tab", Uint8Array.of(3)]);
    await frameBarrier(frames.ws);
    await ack(frames, frames.deliveries[0]!.id);
    await ack(frames, frames.deliveries[1]!.id);
    expect(frames.deliveries.map((frame) => [frame.channel, frame.tabId, frame.payload[0]])).toEqual([
      [CH.onBrowserPaneFrame, "tab", 1],
      [CH.onDevicePaneFrame, "tab", 2],
      [CH.onBrowserPaneFrame, "tab", 3],
    ]);
    await ack(frames, frames.deliveries[2]!.id);

    await subscribe(reliable, "tab", "viewer", false, CH.browserPaneSubscribe);
    expect(host.notified).toEqual([
      { ch: CH.browserPaneSubscribe, args: ["tab", "viewer", true] },
      { ch: CH.devicePaneSubscribe, args: ["tab", "viewer", true] },
      { ch: CH.browserPaneSubscribe, args: ["tab", "viewer", false] },
    ]);
    host.emit(CH.onBrowserPaneFrame, ["tab", Uint8Array.of(4)]);
    host.emit(CH.onDevicePaneFrame, ["tab", Uint8Array.of(5)]);
    await frameBarrier(frames.ws);
    expect(frames.deliveries.slice(3).map((frame) => [frame.channel, frame.payload[0]])).toEqual([
      [CH.onDevicePaneFrame, 5],
    ]);

    // Closing the pair releases the remaining device viewer upstream, not the browser one again;
    // the companion's 1001 follows the release loop in the same close handler.
    const closed = new Promise<number>((resolve) => frames.ws.once("close", (code) => resolve(code)));
    await closeSocket(reliable);
    expect(await closed).toBe(1001);
    expect(host.notified.slice(3)).toEqual([{ ch: CH.devicePaneSubscribe, args: ["tab", "viewer", false] }]);
  });

  it("rejects malformed subscription tuples without widening frame delivery", async () => {
    const { base, host } = await serve();
    const reliable = await connect(base, TOKEN);
    const frames = await connectFrames(base, frameKeys.get(reliable)!);
    for (const args of [["tab", "viewer", 1], ["tab", "viewer", true, "extra"], ["tab", 1, true]]) {
      reliable.send(JSON.stringify({ t: "notify", ch: CH.browserPaneSubscribe, args }));
    }
    await reliableBarrier(reliable);
    host.emit(CH.onBrowserPaneFrame, ["tab", Uint8Array.of(9)]);
    await frameBarrier(frames.ws);
    expect(host.notified).toEqual([]);
    expect(frames.deliveries).toEqual([]);
    await subscribe(reliable, "tab");
    host.emit(CH.onBrowserPaneFrame, ["tab", Uint8Array.of(10)]);
    await frameBarrier(frames.ws);
    expect(frames.deliveries.map((frame) => frame.payload[0])).toEqual([10]);
  });

  it("replays an unacknowledged frame on reconnect, but prefers newer pending bytes", async () => {
    const { base, host } = await serve();
    const reliable = await connect(base, TOKEN);
    const key = frameKeys.get(reliable)!;
    const first = await connectFrames(base, key);
    await subscribe(reliable, "tab");
    host.emit(CH.onBrowserPaneFrame, ["tab", Uint8Array.of(1)]);
    await frameBarrier(first.ws);
    await closeSocket(first.ws);
    const second = await connectFrames(base, key);
    await frameBarrier(second.ws);
    expect(second.deliveries).toEqual(first.deliveries);
    host.emit(CH.onBrowserPaneFrame, ["tab", Uint8Array.of(2)]);
    await closeSocket(second.ws);
    host.emit(CH.onBrowserPaneFrame, ["tab", Uint8Array.of(3)]);
    const third = await connectFrames(base, key);
    await frameBarrier(third.ws);
    expect(third.deliveries.map((frame) => frame.payload[0])).toEqual([3]);
    await ack(third, first.deliveries[0]!.id);
    host.emit(CH.onBrowserPaneFrame, ["tab", Uint8Array.of(4)]);
    await frameBarrier(third.ws);
    expect(third.deliveries.map((frame) => frame.payload[0])).toEqual([3]);
    await ack(third, third.deliveries[0]!.id);
    expect(third.deliveries.map((frame) => frame.payload[0])).toEqual([3, 4]);
    await reliableBarrier(reliable);
  });

  it("does not resurrect an unsubscribed in-flight image when that tab is subscribed again", async () => {
    const { base, host } = await serve();
    const reliable = await connect(base, TOKEN);
    const key = frameKeys.get(reliable)!;
    const first = await connectFrames(base, key);
    await subscribe(reliable, "tab");
    host.emit(CH.onBrowserPaneFrame, ["tab", Uint8Array.of(1)]);
    await frameBarrier(first.ws);
    await subscribe(reliable, "tab", "viewer", false);
    await subscribe(reliable, "tab");
    await closeSocket(first.ws);
    const second = await connectFrames(base, key);
    await frameBarrier(second.ws);
    expect(second.deliveries).toEqual([]);
    host.emit(CH.onBrowserPaneFrame, ["tab", Uint8Array.of(2)]);
    await frameBarrier(second.ws);
    expect(second.deliveries.map((frame) => frame.payload[0])).toEqual([2]);
  });

  it("never dispatches calls from the ACK-only socket and isolates its payload limit", async () => {
    const { base, host } = await serve();
    const reliable = await connect(base, TOKEN);
    const key = frameKeys.get(reliable)!;
    const frames = await connectFrames(base, key);
    frames.ws.send(JSON.stringify({ t: "notify", ch: CH.ptyWrite, args: ["tab", "bad"] }));
    frames.ws.send(JSON.stringify({ t: "req", id: 1, ch: CH.getState, args: [] }));
    frames.ws.send(Buffer.from("binary"));
    frames.ws.send("{bad-json");
    await frameBarrier(frames.ws);
    expect(host.notified).toEqual([]);
    expect(frames.deliveries).toEqual([]);
    const closed = new Promise<number>((resolve) => frames.ws.once("close", (code) => resolve(code)));
    frames.ws.send("x".repeat(1025));
    expect(await closed).toBe(1009);
    await reliableBarrier(reliable);
    const replacement = await connectFrames(base, key);
    await frameBarrier(replacement.ws);
  });

  it("retires the pairing key and companion without releasing a subscription another live pair holds", async () => {
    const { base, host } = await serve();
    const old = await connect(base, TOKEN);
    const key = frameKeys.get(old)!;
    const oldFrames = await connectFrames(base, key);
    await subscribe(old, "tab", "stable-client");
    const newer = await connect(base, TOKEN);
    const newerFrames = await connectFrames(base, frameKeys.get(newer)!);
    await subscribe(newer, "tab", "stable-client");
    const closed = new Promise<number>((resolve) => oldFrames.ws.once("close", (code) => resolve(code)));
    await closeSocket(old);
    expect(await closed).toBe(1001);
    await expect(connectFrames(base, key)).rejects.toThrow("401");
    expect(host.notified).toEqual([
      { ch: CH.browserPaneSubscribe, args: ["tab", "stable-client", true] },
      { ch: CH.browserPaneSubscribe, args: ["tab", "stable-client", true] },
    ]);
    host.emit(CH.onBrowserPaneFrame, ["tab", Uint8Array.of(5)]);
    await frameBarrier(newerFrames.ws);
    expect(newerFrames.deliveries.map((frame) => frame.payload[0])).toEqual([5]);
  });

  it("releases host subscriptions upstream when the reliable connection departs", async () => {
    const { base, host } = await serve();
    const reliable = await connect(base, TOKEN);
    const frames = await connectFrames(base, frameKeys.get(reliable)!);
    await subscribe(reliable, "a");
    await subscribe(reliable, "b");
    // The server closes the companion synchronously after the release loop in the same close
    // handler, so the companion's 1001 proves every notify has already been recorded.
    const closed = new Promise<number>((resolve) => frames.ws.once("close", (code) => resolve(code)));
    await closeSocket(reliable);
    expect(await closed).toBe(1001);
    expect(host.notified).toEqual([
      { ch: CH.browserPaneSubscribe, args: ["a", "viewer", true] },
      { ch: CH.browserPaneSubscribe, args: ["b", "viewer", true] },
      { ch: CH.browserPaneSubscribe, args: ["a", "viewer", false] },
      { ch: CH.browserPaneSubscribe, args: ["b", "viewer", false] },
    ]);
  });

  it("holds a shared-client subscription upstream until the last pair releases it", async () => {
    const { base, host } = await serve();
    const first = await connect(base, TOKEN);
    const second = await connect(base, TOKEN);
    await subscribe(first, "tab", "shared");
    await subscribe(second, "tab", "shared");
    await subscribe(first, "tab", "shared", false);
    expect(host.notified.filter((n) => n.args[2] === false)).toEqual([]);
    await subscribe(second, "tab", "shared", false);
    expect(host.notified.at(-1)).toEqual({ ch: CH.browserPaneSubscribe, args: ["tab", "shared", false] });
    expect(host.notified.filter((n) => n.args[2] === false)).toHaveLength(1);
    await closeSocket(first);
    await closeSocket(second);
  });
});

describe("startRemoteServer lifecycle", () => {
  it("close() ends every connection and frees the port", async () => {
    const { handle, base } = await serve();
    const ws = await connect(base, TOKEN);
    const frames = await connectFrames(base, frameKeys.get(ws)!);
    const closed = new Promise<number>((resolve) => ws.once("close", (code) => resolve(code)));
    const framesClosed = new Promise<number>((resolve) => frames.ws.once("close", (code) => resolve(code)));
    const port = handle.port;
    await handle.close();
    open.length = 0;
    expect(await closed).toBe(1001);
    expect(await framesClosed).toBe(1001);

    // The port is genuinely free: a fresh server binds the same number.
    const second = await startRemoteServer({
      host: fakeHost(),
      token: TOKEN,
      bind: "localhost",
      port,
      webRoot: "/nonexistent-web-root",
    });
    open.push(second);
    expect(second.port).toBe(port);
  });

  it("rejects with a port-in-use message when the port is taken", async () => {
    const { handle } = await serve();
    await expect(
      startRemoteServer({
        host: fakeHost(),
        token: TOKEN,
        bind: "localhost",
        port: handle.port,
        webRoot: "/nonexistent-web-root",
      }),
    ).rejects.toThrow(`port ${handle.port} is already in use`);
  });

  it("reports webBundleMissing and answers the static route with a build hint", async () => {
    const { handle, base } = await serve();
    expect(handle.webBundleMissing).toBe(true);
    const res = await fetch(`${base}/?t=${TOKEN}`);
    expect(res.status).toBe(503);
    expect(await res.text()).toBe('omp-ui web bundle not built — run "npm run build:web"');
  });

  it("puts the bare loopback URL first and keeps the token in tokenUrls", async () => {
    const { handle } = await serve();
    expect(handle.urls).toEqual([`http://127.0.0.1:${handle.port}/`]);
    expect(handle.tokenUrls).toEqual([`http://127.0.0.1:${handle.port}/?t=${TOKEN}`]);
  });
});

describe("startRemoteServer malformed requests", () => {
  // One malformed escape anywhere in attacker-controlled text must never crash main: the
  // process installs no uncaughtException handler, so a throw here would kill the whole app.

  function tempWebRoot(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-malformed-"));
    fs.writeFileSync(path.join(dir, "index.html"), "<!doctype html><div id=root></div>");
    return dir;
  }

  it("401s a cookie with a malformed percent-escape and keeps serving", async () => {
    const root = tempWebRoot();
    try {
      const { handle } = await serve({ webRoot: root });
      // Cookie-only (no query token): the malformed value must fail as a credential, not throw.
      const bad = await rawGetWithHeader(handle.port, "/", "Cookie: omp_ui_token=%ZZ");
      expect(bad.status).toBe(401);
      const good = await rawGetWithHeader(handle.port, "/healthz", `Authorization: Bearer ${TOKEN}`);
      expect(good.status).toBe(200);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("400s a malformed percent-escape in the path and keeps serving", async () => {
    const root = tempWebRoot();
    try {
      const { handle } = await serve({ webRoot: root });
      const bad = await rawGetWithHeader(handle.port, "/%ZZ", `Authorization: Bearer ${TOKEN}`);
      expect(bad.status).toBe(400);
      expect(bad.body).toBe("bad request");
      const good = await rawGetWithHeader(handle.port, "/healthz", `Authorization: Bearer ${TOKEN}`);
      expect(good.status).toBe(200);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("400s a target Node's parser accepts but WHATWG URL rejects", async () => {
    // An invalid bracketed IPv6 authority in absolute form: llhttp keeps it verbatim in
    // req.url (verified), `new URL` then throws TypeError inside requestUrl().
    const { handle } = await serve();
    const bad = await rawGet(handle.port, "http://[bad/");
    expect(bad.status).toBe(400);
    expect(bad.body).toBe("bad request");
    const good = await rawGetWithHeader(handle.port, "/healthz", `Authorization: Bearer ${TOKEN}`);
    expect(good.status).toBe(200);
  });

  it("destroys the socket on an upgrade whose target WHATWG URL rejects", async () => {
    const { handle } = await serve();
    // The upgrade handler's catch path: no 401 write, no TypeError escaping — just a dead socket.
    await expect(rawUpgrade(handle.port, "http://[bad/")).rejects.toThrow();
    const good = await rawGetWithHeader(handle.port, "/healthz", `Authorization: Bearer ${TOKEN}`);
    expect(good.status).toBe(200);
  });
});

describe("startRemoteServer static bundle", () => {
  const roots: string[] = [];

  afterEach(() => {
    for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  function webRoot(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-web-"));
    roots.push(dir);
    fs.writeFileSync(path.join(dir, "index.html"), "<!doctype html><div id=root></div>");
    fs.mkdirSync(path.join(dir, "assets"));
    fs.writeFileSync(path.join(dir, "assets", "app.js"), "export const x = 1;\n");
    fs.writeFileSync(path.join(dir, "icon.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    return dir;
  }

  it("serves a late first build on the original listener using the issued cookie", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-web-"));
    roots.push(root);
    const { base } = await serve({ webRoot: root });

    // The landing page is the pairing surface: it pairs via ?t= and issues the
    // cookie the rest of the session rides.
    const missing = await fetch(`${base}/?t=${TOKEN}`);
    expect(missing.status).toBe(503);
    expect(await missing.text()).toBe('omp-ui web bundle not built — run "npm run build:web"');
    const cookie = missing.headers.get("set-cookie");
    expect(cookie).toContain("omp_ui_token=");
    const headers = { cookie: cookie!.split(";")[0] };

    const html = "<!doctype html><div id=root>late first build</div>";
    const asset = 'export const build = "late-first-build";\n';
    fs.writeFileSync(path.join(root, "index.html"), html);
    fs.mkdirSync(path.join(root, "assets"));
    fs.writeFileSync(path.join(root, "assets", "app.js"), asset);

    for (const route of ["/", "/some/spa/route", "/index.html"]) {
      const index = await fetch(`${base}${route}`, { headers });
      expect(index.status).toBe(200);
      expect(await index.text()).toBe(html);
    }
    const js = await fetch(`${base}/assets/app.js`, { headers });
    expect(js.status).toBe(200);
    expect(js.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(Buffer.from(await js.arrayBuffer())).toEqual(Buffer.from(asset));
  });

  it("recovers from a missing entry during a rebuild on the original listener", async () => {
    const root = webRoot();
    const { base } = await serve({ webRoot: root });

    const original = await fetch(`${base}/?t=${TOKEN}`);
    expect(original.status).toBe(200);
    expect(await original.text()).toBe("<!doctype html><div id=root></div>");

    fs.rmSync(path.join(root, "index.html"));
    const missing = await fetch(`${base}/?t=${TOKEN}`);
    expect(missing.status).toBe(503);
    expect(await missing.text()).toBe('omp-ui web bundle not built — run "npm run build:web"');

    const html = "<!doctype html><div id=root>replacement build</div>";
    fs.writeFileSync(path.join(root, "index.html"), html);
    const headers = { authorization: `Bearer ${TOKEN}` };
    for (const route of ["/", "/some/spa/route"]) {
      const replacement = await fetch(`${base}${route}`, { headers });
      expect(replacement.status).toBe(200);
      expect(await replacement.text()).toBe(html);
    }
  });

  it("answers with the build hint when index.html is a directory", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-web-"));
    roots.push(root);
    fs.mkdirSync(path.join(root, "index.html"));
    const { base } = await serve({ webRoot: root });

    const res = await fetch(`${base}/?t=${TOKEN}`);
    expect(res.status).toBe(503);
    expect(await res.text()).toBe('omp-ui web bundle not built — run "npm run build:web"');
  });

  it("serves index.html, hashed assets, and the icon with correct MIME", async () => {
    const { base, handle } = await serve({ webRoot: webRoot() });
    expect(handle.webBundleMissing).toBe(false);

    const headers = { authorization: `Bearer ${TOKEN}` };
    const index = await fetch(`${base}/`, { headers });
    expect(index.status).toBe(200);
    expect(index.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(await index.text()).toContain('id=root');

    const js = await fetch(`${base}/assets/app.js`, { headers });
    expect(js.status).toBe(200);
    expect(js.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(js.headers.get("content-length")).toBe(String(Buffer.byteLength("export const x = 1;\n")));
    expect(await js.text()).toBe("export const x = 1;\n");
    const png = await fetch(`${base}/icon.png`, { headers });
    expect(png.status).toBe(200);
    expect(png.headers.get("content-type")).toBe("image/png");
  });

  it.skipIf(
    process.platform === "win32" || typeof process.getuid !== "function" || process.getuid() === 0,
  )("404s when a statted asset cannot be opened before headers", async () => {
    const root = webRoot();
    const file = path.join(root, "assets", "app.js");
    fs.chmodSync(file, 0o000);
    try {
      const { base } = await serve({ webRoot: root });
      const res = await fetch(`${base}/assets/app.js`, {
        headers: { authorization: `Bearer ${TOKEN}` },
      });
      expect(res.status).toBe(404);
      expect(await res.text()).toBe("not found");
    } finally {
      fs.chmodSync(file, 0o600);
    }
  });

  it("falls back to index.html for an extensionless client route", async () => {
    const { base } = await serve({ webRoot: webRoot() });
    const res = await fetch(`${base}/some/spa/route`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("id=root");
  });

  it("404s a missing asset rather than serving index.html", async () => {
    const { base } = await serve({ webRoot: webRoot() });
    const res = await fetch(`${base}/assets/gone.js`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(res.status).toBe(404);
  });

  it("refuses to escape webRoot", async () => {
    const root = webRoot();
    // The secret sits beside the bundle, exactly where a traversal would aim.
    fs.writeFileSync(path.join(root, "..", "outside.txt"), "secret");
    const { handle } = await serve({ webRoot: root });
    // `%2f` is the traversal that survives: WHATWG URL collapses a literal `/../`, but leaves an
    // encoded slash alone, so `..` only reappears at the decodeURIComponent the static route does.
    // Raw http because fetch rewrites the request-target before it hits the wire.
    const res = await rawGetWithHeader(
      handle.port,
      "/%2e%2e%2foutside.txt",
      `Authorization: Bearer ${TOKEN}`,
    );
    expect(res.status).toBe(403);
    expect(res.body).not.toContain("secret");
  });

  it("normalizes a literal parent segment instead of leaking through it", async () => {
    const root = webRoot();
    fs.writeFileSync(path.join(root, "..", "outside.txt"), "secret");
    const { handle } = await serve({ webRoot: root });
    const res = await rawGet(handle.port, `/../outside.txt?t=${TOKEN}`);
    expect(res.body).not.toContain("secret");
  });
});

describe("startRemoteServer fleet peer auth & pairing", () => {
  interface PeerEntry {
    peerId: string;
    instanceId: string;
    label: string;
    token: string;
  }

  function makePeerAuth(opts: {
    codes?: Set<string>;
    peers?: PeerEntry[];
    memberInstanceId?: string;
  } = {}): { auth: FleetPeerAuth; peers: PeerEntry[]; codes: Set<string>; redeemed: FleetPairRedeemRequest[] } {
    const codes = opts.codes ?? new Set(["pair-code-once"]);
    const peers = opts.peers ?? [];
    const redeemed: FleetPairRedeemRequest[] = [];
    const memberInstanceId = opts.memberInstanceId ?? "member-inst-1";
    let seq = 0;
    const auth: FleetPeerAuth = {
      verifyPeerToken(token) {
        const hit = peers.find((p) => p.token === token);
        return hit ? { peerId: hit.peerId, instanceId: hit.instanceId, label: hit.label } : null;
      },
      redeemInvite(req) {
        if (!codes.has(req.pairingCode)) {
          return { status: 401, error: "Pairing code invalid or expired." };
        }
        codes.delete(req.pairingCode);
        redeemed.push(req);
        seq += 1;
        const peerId = `peer-id-${String(seq).padStart(14, "0")}`;
        const peerToken = `${FLEET_PEER_TOKEN_PREFIX}secret-token-${seq}`;
        peers.push({ peerId, instanceId: req.instanceId, label: req.label, token: peerToken });
        const body: FleetPairRedeemResponse = {
          peerToken,
          peerId,
          memberInstanceId,
          effectiveRung: "dispatch",
          ceiling: "full",
        };
        return { status: 200, body };
      },
    };
    return { auth, peers, codes, redeemed };
  }

  it("redeems a pairing code once, rejects replays with 401, and rate-limits repeated invalid attempts", async () => {
    const { auth, redeemed } = makePeerAuth({ codes: new Set(["one-time-code"]) });
    const { base } = await serve({ fleetPeers: auth });

    const first = await redeemFleetPairingCode(base, {
      pairingCode: "one-time-code",
      instanceId: "dispatcher-1",
      label: "laptop",
    });
    expect(first).toMatchObject({
      memberInstanceId: "member-inst-1",
      effectiveRung: "dispatch",
      ceiling: "full",
    });
    expect(first.peerToken.startsWith(FLEET_PEER_TOKEN_PREFIX)).toBe(true);
    expect(redeemed).toHaveLength(1);

    // Replay of the already-redeemed code returns 401.
    const replay = await fetch(`${base}${FLEET_PAIR_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pairingCode: "one-time-code", instanceId: "dispatcher-1", label: "laptop" }),
    });
    expect(replay.status).toBe(401);
    await expect(
      redeemFleetPairingCode(base, {
        pairingCode: "one-time-code",
        instanceId: "dispatcher-1",
        label: "laptop",
      }),
    ).rejects.toThrow("Pairing code invalid or expired.");

    // 3 more invalid attempts reach the 5-failure lockout threshold; the 6th is 429.
    for (let i = 0; i < 3; i++) {
      const bad = await fetch(`${base}${FLEET_PAIR_PATH}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pairingCode: `bad-${i}`, instanceId: "dispatcher-1", label: "laptop" }),
      });
      expect(bad.status).toBe(401);
    }
    const throttled = await fetch(`${base}${FLEET_PAIR_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pairingCode: "bad-after-lock", instanceId: "dispatcher-1", label: "laptop" }),
    });
    expect(throttled.status).toBe(429);
    expect(Number(throttled.headers.get("retry-after"))).toBeGreaterThan(0);
    await expect(
      redeemFleetPairingCode(base, {
        pairingCode: "bad-after-lock",
        instanceId: "dispatcher-1",
        label: "laptop",
      }),
    ).rejects.toThrow(/Too many attempts\. Try again in \d+s\./);
  });

  it("does not expose /fleet/pair/redeem when fleetPeers is absent", async () => {
    const { base } = await serve();
    const res = await fetch(`${base}${FLEET_PAIR_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pairingCode: "anything", instanceId: "dispatcher-1", label: "laptop" }),
    });
    expect(res.status).toBe(401);
    await expect(
      redeemFleetPairingCode(base, {
        pairingCode: "anything",
        instanceId: "dispatcher-1",
        label: "laptop",
      }),
    ).rejects.toThrow(/does not support one-time Fleet pairing codes/);
  });

  it("authenticates a peer token over WS and exposes RemoteAuthContext inside handlers", async () => {
    const peerToken = `${FLEET_PEER_TOKEN_PREFIX}peer-alpha-token`;
    const { auth } = makePeerAuth({
      peers: [{ peerId: "peerAlpha0000000000001", instanceId: "inst-alpha", label: "Alpha", token: peerToken }],
    });
    let seenAuth: RemoteAuthContext | null = null;
    let seenDigest: string | null = null;
    const baseHost = fakeHost();
    const baseTable = baseHost.handlers();
    const host: FakeHost = {
      ...baseHost,
      handlers: () => ({
        ...baseTable,
        request: {
          ...baseTable.request,
          [CH.getState]: () => {
            seenAuth = currentRemoteAuth();
            seenDigest = currentRemoteCredentialDigest();
            return { ok: 1 };
          },
        },
      }) as unknown as ChannelTable,
    };
    const { base } = await serve({ host, fleetPeers: auth });

    // Peer token does NOT open HTTP web routes.
    const httpRes = await fetch(`${base}/healthz`, {
      headers: { authorization: `Bearer ${peerToken}` },
    });
    expect(httpRes.status).toBe(401);

    // Peer token connects over WS and populates currentRemoteAuth().
    const peerWs = await connect(base, null, { authorization: `Bearer ${peerToken}` });
    const peerReply = nextJson(peerWs);
    peerWs.send(JSON.stringify({ t: "req", id: 1, ch: CH.getState, args: [] }));
    expect(await peerReply).toEqual({ t: "res", id: 1, ok: true, value: { ok: 1 } });
    expect(seenAuth).toEqual({
      kind: "peer",
      peerId: "peerAlpha0000000000001",
      instanceId: "inst-alpha",
      label: "Alpha",
      credentialDigest: credentialDigest(peerToken),
    });
    expect(seenDigest).toBe(credentialDigest(peerToken));

    // Shared token still reports kind: "shared".
    const sharedWs = await connect(base, TOKEN);
    const sharedReply = nextJson(sharedWs);
    sharedWs.send(JSON.stringify({ t: "req", id: 2, ch: CH.getState, args: [] }));
    expect(await sharedReply).toEqual({ t: "res", id: 2, ok: true, value: { ok: 1 } });
    expect(seenAuth).toEqual({
      kind: "shared",
      credentialDigest: credentialDigest(TOKEN),
    });
    expect(seenDigest).toBe(credentialDigest(TOKEN));

    // Test helpers preserve backward compatibility.
    expect(withRemoteCredentialDigest("abc", () => currentRemoteAuth())).toEqual({
      kind: "shared",
      credentialDigest: "abc",
    });
    expect(
      withRemoteAuth(
        { kind: "peer", peerId: "p", instanceId: "i", label: "l", credentialDigest: "d" },
        () => currentRemoteCredentialDigest(),
      ),
    ).toBe("d");
  });

  it("disconnectPeer closes only the target peer's sockets with REMOTE_CLOSE_REVOKED (4001)", async () => {
    const tokenA = `${FLEET_PEER_TOKEN_PREFIX}peer-a-secret`;
    const tokenB = `${FLEET_PEER_TOKEN_PREFIX}peer-b-secret`;
    const { auth } = makePeerAuth({
      peers: [
        { peerId: "peerA00000000000000001", instanceId: "inst-a", label: "Host A", token: tokenA },
        { peerId: "peerB00000000000000002", instanceId: "inst-b", label: "Host B", token: tokenB },
      ],
    });
    const { handle, base } = await serve({ fleetPeers: auth });

    const wsA = await connect(base, null, { authorization: `Bearer ${tokenA}` });
    const framesA = await connectFrames(base, frameKeys.get(wsA)!, null, { authorization: `Bearer ${tokenA}` });
    const wsB = await connect(base, null, { authorization: `Bearer ${tokenB}` });
    const wsShared = await connect(base, TOKEN);

    const closedA = new Promise<{ code: number; reason: string }>((resolve) => {
      wsA.once("close", (code, reason) => resolve({ code, reason: reason.toString("utf8") }));
    });
    const framesAClosed = new Promise<number>((resolve) => {
      framesA.ws.once("close", (code) => resolve(code));
    });

    handle.disconnectPeer("peerA00000000000000001");

    expect(await closedA).toEqual({ code: REMOTE_CLOSE_REVOKED, reason: "peer revoked" });
    expect(await framesAClosed).toBe(1001);

    // Peer B and the shared-token client remain healthy and responsive.
    await reliableBarrier(wsB);
    await reliableBarrier(wsShared);
    expect(wsB.readyState).toBe(WebSocket.OPEN);
    expect(wsShared.readyState).toBe(WebSocket.OPEN);
  });

  it("keeps a valid peer token working across shared remoteToken and password rotation", async () => {
    const peerToken = `${FLEET_PEER_TOKEN_PREFIX}survives-rotation`;
    const { auth } = makePeerAuth({
      peers: [{ peerId: "peerRot000000000000001", instanceId: "inst-rot", label: "Rot", token: peerToken }],
    });

    // First server with TOKEN + PW_HASH.
    const first = await serve({ token: TOKEN, password: PW_HASH, fleetPeers: auth });
    const ws1 = await connect(first.base, null, { authorization: `Bearer ${peerToken}` });
    await reliableBarrier(ws1);
    ws1.close();
    await first.handle.close();

    // Rotated server with a brand-new shared token and password, same peer store.
    const rotatedToken = mintRemoteToken();
    const rotatedPwHash = hashRemotePassword("rotated-horse-battery");
    const second = await serve({ token: rotatedToken, password: rotatedPwHash, fleetPeers: auth });

    // Old shared token is rejected.
    await expect(connect(second.base, TOKEN)).rejects.toThrow("closed before open");
    // Peer token still connects and dispatches requests.
    const ws2 = await connect(second.base, null, { authorization: `Bearer ${peerToken}` });
    await reliableBarrier(ws2);
  });
});

/**
 * A GET with the request-target written by hand. `fetch` resolves `..` client-side, so this is
 * the only way to put a traversal on the wire for the server's guard to reject.
 */
function rawGet(port: number, target: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, "127.0.0.1", () => {
      socket.write(`GET ${target} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`);
    });
    let raw = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      raw += chunk;
    });
    socket.on("error", reject);
    socket.on("close", () => {
      const status = Number(raw.slice(9, 12));
      resolve({ status, body: raw.slice(raw.indexOf("\r\n\r\n") + 4) });
    });
  });
}

/** `rawGet` with one extra header line (used to forge a cookie without a fetch credential store). */
function rawGetWithHeader(
  port: number,
  target: string,
  header: string,
): Promise<{ status: number; body: string }> {
  // Executor form (not Promise.withResolvers): the node tsconfig lib is ES2022.
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, "127.0.0.1", () => {
      socket.write(
        `GET ${target} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n${header}\r\nConnection: close\r\n\r\n`,
      );
    });
    let raw = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      raw += chunk;
    });
    socket.on("error", reject);
    socket.on("close", () => {
      const status = Number(raw.slice(9, 12));
      resolve({ status, body: raw.slice(raw.indexOf("\r\n\r\n") + 4) });
    });
  });
}

/**
 * An upgrade request whose socket the server is expected to destroy without a response.
 * Resolves only if bytes arrive (a leaked reply); rejects when the socket dies silent.
 */
function rawUpgrade(port: number, target: string): Promise<never> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, "127.0.0.1", () => {
      socket.write(
        `GET ${target} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n` +
          "Upgrade: websocket\r\nConnection: Upgrade\r\n\r\n",
      );
    });
    let raw = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      raw += chunk;
    });
    socket.on("error", () => {
      /* destroyed by the server: the expected path; close settles */
    });
    socket.on("close", () => {
      if (raw.length > 0) resolve(raw as never);
      else reject(new Error("socket destroyed without a response"));
    });
  });
}
