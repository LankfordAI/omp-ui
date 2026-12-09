import { once } from "node:events";
import * as fs from "node:fs";
import * as os from "node:os";
import { createServer } from "node:net";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import type { RemoteState } from "@omp-ui/core/types";

// The real MainBackend imports electron; stub the surfaces it touches (shell.test.ts's pattern).
const handlers = new Map<string, (e: unknown, ...args: unknown[]) => unknown>();
vi.mock("electron", () => ({
  app: { isPackaged: false, getVersion: () => "0.0.0", getPath: () => os.tmpdir() },
  dialog: { showOpenDialog: vi.fn() },
  safeStorage: {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => "test_stub",
    encryptString: (s: string) => Buffer.from(`enc:${s}`, "utf8"),
    decryptString: (b: Buffer) => b.toString("utf8").replace(/^enc:/, ""),
  },
  ipcMain: {
    handle: (ch: string, fn: (e: unknown, ...args: unknown[]) => unknown) => handlers.set(ch, fn),
    on: (ch: string, fn: (e: unknown, ...args: unknown[]) => unknown) => handlers.set(ch, fn),
  },
}));

const { MainBackend } = await import("./backend");
const { CH } = await import("@omp-ui/core");
const { isValidTlsFingerprint, pinnedHttpsRequest } = await import("@omp-ui/server");
const { REMOTE_WS_PATH } = await import("@omp-ui/server/protocol");
const sent: Array<{ channel: string; args: unknown[] }> = [];
const win = {
  isDestroyed: () => false,
  webContents: {
    mainFrame: {},
    isDestroyed: () => false,
    isCrashed: () => false,
    send: (channel: string, ...args: unknown[]) => sent.push({ channel, args }),
  },
};

let base: string;
let backend: InstanceType<typeof MainBackend>;
let registryFile: string;
let port: number;

/** Invokes a `request` channel exactly as ipcMain.handle would. */
function invoke(channel: string, ...args: unknown[]): Promise<unknown> {
  const fn = handlers.get(channel);
  if (!fn) throw new Error(`no handler registered for ${channel}`);
  return Promise.resolve(fn({ sender: win.webContents, senderFrame: win.webContents.mainFrame }, ...args));
}

/** Every remote:state push so far, newest last. */
function pushes(): RemoteState[] {
  return sent.filter((s) => s.channel === CH.onRemoteState).map((s) => s.args[0] as RemoteState);
}

function lastPush(): RemoteState {
  const all = pushes();
  const last = all.at(-1);
  if (!last) throw new Error("no remote:state push observed");
  return last;
}

function registryToken(): string {
  const raw = JSON.parse(fs.readFileSync(registryFile, "utf8")) as {
    settings: { remoteToken: string };
  };
  return raw.settings.remoteToken;
}

const openSockets: WebSocket[] = [];

function connect(port: number, token: string): Promise<WebSocket> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}${REMOTE_WS_PATH}?t=${token}`);
  openSockets.push(ws);
  return new Promise((resolve, reject) => {
    ws.once("open", () => resolve(ws));
    ws.once("close", () => reject(new Error("closed before open")));
    ws.once("error", () => {});
  });
}

/** Lets the OS select a currently free listener port instead of colliding with ephemeral clients. */
async function availablePort(): Promise<number> {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string") {
    await server[Symbol.asyncDispose]();
    throw new Error("test listener has no TCP address");
  }
  await server[Symbol.asyncDispose]();
  return address.port;
}

/** Native form POST to /login on the given port, following no redirects. */
function postLogin(port: number, password: string): Promise<Response> {
  return fetch(`http://127.0.0.1:${port}/login`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      // Not pooled: a password set/clear restarts the server, and a keep-alive socket into the
      // old listener would race its closeAllConnections() on the next request.
      connection: "close",
    },
    body: `password=${encodeURIComponent(password)}`,
    redirect: "manual",
  });
}

function registryPassword(): { hash: string; salt: string } {
  const raw = JSON.parse(fs.readFileSync(registryFile, "utf8")) as {
    settings: { remotePasswordHash: string; remotePasswordSalt: string };
  };
  return { hash: raw.settings.remotePasswordHash, salt: raw.settings.remotePasswordSalt };
}

beforeEach(async () => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-remote-"));
  process.env.PI_CODING_AGENT_DIR = path.join(base, "agent");
  delete process.env.XDG_DATA_HOME;
  registryFile = path.join(base, "registry.json");
  handlers.clear();
  sent.length = 0;
  port = await availablePort();
  // No webRoot: the transport is what this suite exercises, and the 503 static branch is
  // covered by packages/server's own suite.
  backend = new MainBackend(win as never, registryFile);
  backend.registerIpc();
  // Existing tests in this file exercise plain HTTP/WS transport directly; fresh registries
  // default to self-signed TLS (covered by the dedicated TLS tests below).
  await invoke(CH.setRemoteTlsMode, "off");
  sent.length = 0;
});
afterEach(async () => {
  for (const ws of openSockets.splice(0)) ws.close();
  // killAll settles the gitdir and repository-key probes addProject fired without awaiting (#498,
  // #903): the `git` children they spawn run with cwd = `base`, and Windows refuses to remove a live
  // process's cwd — POSIX unlinks it regardless, which is why only the Windows lane ever saw this
  // (#503) (#909). killAll also fires remote.stop() without awaiting; drain the manager's chain so
  // the next test does not race a closing listener onto its own port.
  await backend.killAll();
  await invoke(CH.setRemoteEnabled, false);
  // Tail guard for the instant between the probe exiting and the handle dropping; the budget
  // advisor-stats-live.test.ts and capability-control-live.test.ts use.
  fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe("remote server lifecycle", () => {
  it("reports stopped with a minted token on a fresh registry", async () => {
    const state = (await invoke(CH.getRemoteState)) as RemoteState;
    expect(state.status).toBe("stopped");
    expect(state.enabled).toBe(false);
    expect(state.bind).toBe("localhost");
    expect(state.port).toBe(4677);
    // Minted at construction so the settings page always has one to reveal.
    expect(state.token).not.toBe("");
    expect(state.token).toBe(registryToken());
    expect(state.urls).toEqual([]);
  });

  it("starts listening on enable and answers /healthz with the token", async () => {
    await invoke(CH.setRemotePort, port);
    await invoke(CH.setRemoteEnabled, true);

    const state = lastPush();
    expect(state.status).toBe("listening");
    expect(state.enabled).toBe(true);
    expect(state.urls[0]).toContain("127.0.0.1");
    expect(state.urls[0]).toContain(state.token);

    const res = await fetch(`http://127.0.0.1:${port}/healthz`, { headers: { authorization: `Bearer ${state.token}` } });
    expect(res.status).toBe(200);
    // The starting→listening transition is published, never skipped.
    expect(pushes().map((p) => p.status)).toContain("starting");
  });

  it("restarts onto a new port without touching sessions", async () => {
    await invoke(CH.setRemotePort, port);
    await invoke(CH.setRemoteEnabled, true);
    const token = lastPush().token;
    const before = backend.liveCount;

    const movedPort = await availablePort();
    await invoke(CH.setRemotePort, movedPort);
    expect(lastPush().port).toBe(movedPort);
    expect(lastPush().status).toBe("listening");

    const moved = await fetch(`http://127.0.0.1:${movedPort}/healthz`, { headers: { authorization: `Bearer ${token}` } });
    expect(moved.status).toBe(200);
    // The old port is genuinely released.
    await expect(fetch(`http://127.0.0.1:${port}/healthz`, { headers: { authorization: `Bearer ${token}` } })).rejects.toThrow();
    expect(backend.liveCount).toBe(before);
  });

  it("rejects an out-of-range port and keeps the server where it was", async () => {
    await invoke(CH.setRemotePort, port);
    await invoke(CH.setRemoteEnabled, true);
    const token = lastPush().token;

    await expect(invoke(CH.setRemotePort, 80)).rejects.toThrow(
      "port must be a whole number between 1024 and 65535",
    );
    expect(lastPush().port).toBe(port);
    const still = await fetch(`http://127.0.0.1:${port}/healthz`, { headers: { authorization: `Bearer ${token}` } });
    expect(still.status).toBe(200);
  });

  it("regenerating the token drops connected clients and 401s the old token", async () => {
    await invoke(CH.setRemotePort, port);
    await invoke(CH.setRemoteEnabled, true);
    const oldToken = lastPush().token;

    const ws = await connect(port, oldToken);
    const closed = new Promise<void>((resolve) => ws.once("close", () => resolve()));

    await invoke(CH.regenerateRemoteToken);
    await closed;

    const newToken = lastPush().token;
    expect(newToken).not.toBe(oldToken);
    expect(newToken).toBe(registryToken());

    const stale = await fetch(`http://127.0.0.1:${port}/healthz`, { headers: { authorization: `Bearer ${oldToken}` } });
    expect(stale.status).toBe(401);
    const fresh = await fetch(`http://127.0.0.1:${port}/healthz`, { headers: { authorization: `Bearer ${newToken}` } });
    expect(fresh.status).toBe(200);
  });

  it("mirrors a state broadcast to a connected remote client", async () => {
    await invoke(CH.setRemotePort, port);
    await invoke(CH.setRemoteEnabled, true);
    const token = lastPush().token;
    const ws = await connect(port, token);

    const frame = new Promise<Record<string, unknown>>((resolve) => {
      const onMessage = (raw: Buffer): void => {
        const parsed = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
        if (parsed.ch === CH.onStateChanged) resolve(parsed);
        else ws.once("message", onMessage);
      };
      ws.once("message", onMessage);
    });

    // Any registry mutation broadcasts; addProject is the cheapest one that spawns no session. It
    // does start the project's gitdir and repository-key probes (#498, #903), whose git children
    // the afterEach must outwait (#503, #909).
    await invoke(CH.addProject, base);
    const ev = await frame;
    expect(ev.t).toBe("ev");
    expect(ev.ch).toBe(CH.onStateChanged);
  });

  it("serves a request from the shared handler table over the socket", async () => {
    await invoke(CH.setRemotePort, port);
    await invoke(CH.setRemoteEnabled, true);
    const token = lastPush().token;
    const ws = await connect(port, token);

    const reply = new Promise<Record<string, unknown>>((resolve) => {
      ws.once("message", (raw: Buffer) =>
        resolve(JSON.parse(raw.toString("utf8")) as Record<string, unknown>),
      );
    });
    ws.send(JSON.stringify({ t: "req", id: 1, ch: CH.getState, args: [] }));

    const res = await reply;
    expect(res).toMatchObject({ t: "res", id: 1, ok: true });
    // The remote client sees the same BackendState the desktop window does.
    expect(res.value).toHaveProperty("projects");
  });

  it("refuses theme consent changes over the authenticated socket", async () => {
    await invoke(CH.setTelemetryThemesEnabled, true);
    const consent = () => JSON.parse(fs.readFileSync(registryFile, "utf8")).settings.telemetryThemesConsentId;
    const id = consent();
    expect(id).toEqual(expect.any(String));
    await invoke(CH.setRemotePort, port);
    await invoke(CH.setRemoteEnabled, true);
    const ws = await connect(port, lastPush().token);
    const request = (id: number, ch: string, args: unknown[]) => {
      const reply = Promise.withResolvers<Record<string, unknown>>();
      const onMessage = (raw: Buffer) => {
        const frame = JSON.parse(raw.toString("utf8"));
        if (frame.t === "res" && frame.id === id) {
          ws.off("message", onMessage);
          reply.resolve(frame);
        }
      };
      ws.on("message", onMessage);
      ws.send(JSON.stringify({ t: "req", id, ch, args }));
      return reply.promise;
    };
    const state = await request(1, CH.getState, []);
    expect(state.value).toHaveProperty("telemetryThemesEnabled", true);
    expect(JSON.stringify(state)).not.toContain(id);
    expect(await request(2, CH.setTelemetryThemesEnabled, [false])).toMatchObject({
      ok: false, message: "Theme usage sharing can only be changed in the desktop app.",
    });
    expect(consent()).toBe(id);
    await invoke(CH.setTelemetryThemesEnabled, false);
    expect(await request(3, CH.setTelemetryThemesEnabled, [true])).toMatchObject({ ok: false });
    expect(consent()).toBeNull();
  });

  it("returns the app-update restart handshake over the remote socket", async () => {
    await invoke(CH.setRemotePort, port);
    await invoke(CH.setRemoteEnabled, true);
    const ws = await connect(port, lastPush().token);
    const reply = new Promise<Record<string, unknown>>((resolve) => {
      ws.once("message", (raw: Buffer) =>
        resolve(JSON.parse(raw.toString("utf8")) as Record<string, unknown>),
      );
    });

    ws.send(JSON.stringify({ t: "req", id: 138, ch: CH.restartForAppUpdate, args: [false] }));

    expect(await reply).toMatchObject({
      t: "res",
      id: 138,
      ok: true,
      value: "unavailable",
    });
  });

  it("disabling stops the listener and frees the port", async () => {
    await invoke(CH.setRemotePort, port);
    await invoke(CH.setRemoteEnabled, true);
    const token = lastPush().token;
    expect((await fetch(`http://127.0.0.1:${port}/healthz`, { headers: { authorization: `Bearer ${token}` } })).status).toBe(200);

    await invoke(CH.setRemoteEnabled, false);
    expect(lastPush().status).toBe("stopped");
    expect(lastPush().urls).toEqual([]);
    await expect(fetch(`http://127.0.0.1:${port}/healthz`, { headers: { authorization: `Bearer ${token}` } })).rejects.toThrow();
  });

  it("publishes an error status when the port is already taken", async () => {
    await invoke(CH.setRemotePort, port);
    await invoke(CH.setRemoteEnabled, true);
    const token = lastPush().token;

    // A second backend against the same port is the realistic collision.
    const other = new MainBackend(win as never, path.join(base, "other.json"));
    const otherState: RemoteState[] = [];
    // Its handlers overwrote ours in the shared map, so drive it directly and restore after.
    const ourHandlers = new Map(handlers);
    sent.length = 0;
    other.registerIpc();
    await invoke(CH.setRemoteTlsMode, "off");
    await invoke(CH.setRemotePort, port);
    await invoke(CH.setRemoteEnabled, true);
    otherState.push(lastPush());

    expect(otherState[0].status).toBe("error");
    expect(otherState[0].error).toBe(`port ${port} is already in use`);
    other.killAll();

    // The original listener is untouched by the failed start.
    for (const [ch, fn] of ourHandlers) handlers.set(ch, fn);
    expect((await fetch(`http://127.0.0.1:${port}/healthz`, { headers: { authorization: `Bearer ${token}` } })).status).toBe(200);
  });

  it("keeps serving remote clients after the desktop window is gone", async () => {
    await invoke(CH.setRemotePort, port);
    await invoke(CH.setRemoteEnabled, true);
    const token = lastPush().token;
    const ws = await connect(port, token);

    // broadcast() must not early-return on a destroyed window, or remote clients starve.
    const destroyed = { isDestroyed: () => true, webContents: { mainFrame: {}, isDestroyed: () => true, send: () => {} } };
    Object.assign(win, destroyed);
    try {
      const frame = new Promise<Record<string, unknown>>((resolve) => {
        const onMessage = (raw: Buffer): void => {
          const parsed = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
          if (parsed.ch === CH.onStateChanged) resolve(parsed);
          else ws.once("message", onMessage);
        };
        ws.once("message", onMessage);
      });
      ws.send(JSON.stringify({t: "req", id: 77, ch: CH.addProject, args: [base]}));
      expect((await frame).ch).toBe(CH.onStateChanged);
    } finally {
      Object.assign(win, {
        isDestroyed: () => false,
        webContents: {
          mainFrame: {},
          isDestroyed: () => false,
          isCrashed: () => false,
          send: (channel: string, ...args: unknown[]) => sent.push({ channel, args }),
        },
      });
    }
  });
});

describe("remote password sign-in", () => {
  it("setting a password switches primary URLs to bare and stops advertising the token fallback", async () => {
    await invoke(CH.setRemotePort, port);
    await invoke(CH.setRemoteEnabled, true);
    await invoke(CH.setRemotePassword, "correct-horse-battery");

    const state = lastPush();
    expect(state.status).toBe("listening");
    expect(state.hasPassword).toBe(true);
    expect(state.urls[0]).toBe(`http://127.0.0.1:${port}/`);
    expect(state.urls[0]).not.toContain("?t=");
    // The token fallback is no longer advertised once a password exists: the
    // manifest already omits the token in password mode (finding 1).
    expect(state.tokenUrls).toEqual([]);

    // Only the salted hash is persisted — never the password itself.
    const { hash, salt } = registryPassword();
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(salt).toMatch(/^[0-9a-f]{32}$/);
    expect(fs.readFileSync(registryFile, "utf8")).not.toContain("correct-horse-battery");
  });

  it("does not relay the bearer token into non-renderer sinks", async () => {
    await invoke(CH.setRemotePort, port);
    await invoke(CH.setRemoteEnabled, true);
    const token = lastPush().token;

    // A sink standing in for the remote WS relay — anything but the local
    // window mirror must never see the credential.
    const relayed: Array<{ channel: string; args: unknown[] }> = [];
    const off = backend.addSink((channel, args) => relayed.push({ channel, args }));

    await invoke(CH.setRemoteEnabled, false);
    await invoke(CH.setRemoteEnabled, true);
    off();

    const relayState = relayed
      .filter((s) => s.channel === CH.onRemoteState)
      .map((s) => s.args[0] as RemoteState)
      .at(-1);
    expect(relayState).toBeTruthy();
    expect(relayState!.token).toBe("");
    expect(relayState!.tokenUrls).toEqual([]);
    // No password: token-bearing pairing URLs are the same leak by another name.
    expect(relayState!.urls).toEqual([]);
    expect(token).not.toBe("");

    // The local window still got the full state, token included.
    const local = pushes().at(-1)!;
    expect(local.token).toBe(token);
    expect(local.tokenUrls.length).toBeGreaterThan(0);
  });

  it("rejects a too-short password without persisting", async () => {
    await expect(invoke(CH.setRemotePassword, "short")).rejects.toThrow(/at least 8 characters/);
    const state = (await invoke(CH.getRemoteState)) as RemoteState;
    expect(state.hasPassword).toBe(false);
    expect(registryPassword().hash).toBe("");
  });

  it("password login works end to end", async () => {
    await invoke(CH.setRemotePort, port);
    await invoke(CH.setRemoteEnabled, true);
    await invoke(CH.setRemotePassword, "correct-horse-battery");

    const res = await postLogin(port, "correct-horse-battery");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/");
    const cookie = res.headers.get("set-cookie");
    expect(cookie).toContain("omp_ui_token=");
    const jar = cookie!.split(";")[0];
    expect(
      (await fetch(`http://127.0.0.1:${port}/healthz`, { headers: { cookie: jar } })).status,
    ).toBe(200);

    const anon = await fetch(`http://127.0.0.1:${port}/`, { redirect: "manual" });
    expect(anon.status).toBe(302);
    expect(anon.headers.get("location")).toBe("/login");
  });

  it("clearing the password restores token-only behavior", async () => {
    await invoke(CH.setRemotePort, port);
    await invoke(CH.setRemoteEnabled, true);
    await invoke(CH.setRemotePassword, "correct-horse-battery");
    expect(lastPush().hasPassword).toBe(true);

    await invoke(CH.clearRemotePassword);
    const cleared = lastPush();
    expect(cleared.hasPassword).toBe(false);
    expect(cleared.urls[0]).toContain(cleared.token);
    expect(cleared.tokenUrls[0]).toContain(cleared.token);
    expect(registryPassword().hash).toBe("");

    const anon = await fetch(`http://127.0.0.1:${port}/`, { redirect: "manual" });
    expect(anon.status).toBe(401);
    expect(anon.headers.get("location")).toBeNull();
  });

  it("changing the password drops connected clients and revokes old cookies", async () => {
    await invoke(CH.setRemotePort, port);
    await invoke(CH.setRemoteEnabled, true);
    await invoke(CH.setRemotePassword, "correct-horse-battery");

    const login = await postLogin(port, "correct-horse-battery");
    const jar = login.headers.get("set-cookie")!.split(";")[0];
    expect(
      (
        await fetch(`http://127.0.0.1:${port}/healthz`, {
          headers: { cookie: jar, connection: "close" },
        })
      ).status,
    ).toBe(200);

    const ws = await connect(port, lastPush().token);
    const closed = new Promise<void>((resolve) => ws.once("close", () => resolve()));

    await invoke(CH.setRemotePassword, "some-other-passphrase");
    await closed;
    expect(lastPush().hasPassword).toBe(true);

    // The first password's session credential is dead; the token still works.
    const stale = await fetch(`http://127.0.0.1:${port}/healthz`, { headers: { cookie: jar } });
    expect(stale.status).toBe(401);
    const token = lastPush().token;
    expect(
      (
        await fetch(`http://127.0.0.1:${port}/healthz`, {
          headers: { authorization: `Bearer ${token}` },
        })
      ).status,
    ).toBe(200);
  });
});

describe("remote TLS lifecycle", () => {
  it("defaults a fresh registry to self-signed TLS and serves HTTPS with a valid SPKI fingerprint", async () => {
    const freshFile = path.join(base, "fresh-tls", "registry.json");
    const freshBackend = new MainBackend(win as never, freshFile);
    const ourHandlers = new Map(handlers);
    sent.length = 0;
    freshBackend.registerIpc();
    try {
      const initial = (await invoke(CH.getRemoteState)) as RemoteState;
      expect(initial.tlsMode).toBe("self-signed");
      expect(initial.advertiseLan).toBe(true);
      expect(initial.tlsFingerprint).toBeNull();

      const tlsPort = await availablePort();
      await invoke(CH.setRemotePort, tlsPort);
      await invoke(CH.setRemoteEnabled, true);

      const state = lastPush();
      expect(state.status).toBe("listening");
      expect(state.tlsMode).toBe("self-signed");
      expect(typeof state.tlsFingerprint).toBe("string");
      expect(isValidTlsFingerprint(state.tlsFingerprint!)).toBe(true);
      expect(state.urls[0]).toMatch(new RegExp(`^https://127\\.0\\.0\\.1:${tlsPort}/`));
      expect(state.urls[0]).toContain(`fp=${encodeURIComponent(state.tlsFingerprint!)}`);

      const res = await pinnedHttpsRequest(
        `https://127.0.0.1:${tlsPort}/healthz`,
        state.tlsFingerprint!,
        { headers: { authorization: `Bearer ${state.token}` } },
      );
      expect(res.status).toBe(200);
    } finally {
      await freshBackend.killAll();
      await invoke(CH.setRemoteEnabled, false);
      for (const [ch, fn] of ourHandlers) handlers.set(ch, fn);
    }
  });
});
