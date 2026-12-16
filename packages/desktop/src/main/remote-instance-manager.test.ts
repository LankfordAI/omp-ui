import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CH,
  FLEET_PEER_TOKEN_PREFIX,
  RemoteInstanceStore,
  type ChannelTable,
  type KeyCipher,
  type FleetReturnInviteOffer,
  type ProjectGroup,
  type RemoteInstanceSummary,
  type SpawnRequest,
} from "@omp-ui/core";
import {
  generateSelfSignedCert,
  hashRemotePassword,
  InstanceConnectError,
  mintRemoteToken,
  passwordSessionCredential,
  startRemoteServer,
  withRemoteAuth,
  type FleetPeerAuth,
  connectInstanceClient,
  type redeemFleetPairingCode,
  type RemoteHost,
  type RemoteServerHandle,
} from "@omp-ui/server";
import { RemoteInstanceManager } from "./remote-instance-manager";
import { routeByTab } from "./remote-route";
import { ownedSessionRecord } from "./test/fixtures";

// Real servers, real sockets, injected clocks: every wait below is on an observed transition
// (a broadcast showing a status, a host-side handler firing), never a sleep.

const TOKEN = mintRemoteToken();
const REMOTE_INSTANCE_ID = "remote-app-id";
const REMOTE_VERSION = "9.9.9";

const fakeCipher: KeyCipher = {
  available: true,
  backend: "fake",
  encrypt: (s) => Buffer.from(s, "utf8"),
  decrypt: (b) => b.toString("utf8"),
};

function projectGroups(paths: string[]): ProjectGroup[] {
  return paths.map((p, i) => ({
    project: {
      path: p,
      name: path.basename(p),
      addedAt: "2026-08-01T00:00:00.000Z",
      lastModel: null,
      lastThinkingLevel: null,
      lastAdvisor: null,
      lastAdvisorModel: null,
      defaultModel: null,
      defaultAdvisorModel: null,
      browserClock: false,
      councilRoster: null,
      knowledgeHome: null,
      repositoryKey: null,
      icon: null,
    },
    sessions: [
      {
        ...ownedSessionRecord({ tabId: i === 0 ? "t-remote" : `t-remote-${i}`, projectCwd: p }),
        title: "remote session",
        status: null,
        live: "live",
        pendingPlan: null,
        planSettle: null,
        streamStalled: false,
      },
    ],
  }));
}

interface FakeHost extends RemoteHost {
  readonly requests: Array<{ ch: string; args: unknown[] }>;
  readonly notified: Array<{ ch: string; args: unknown[] }>;
  /** Resolves with the next notify on `ch`; register before triggering it. */
  nextNotify(ch: string): Promise<unknown[]>;
  emit(channel: string, args: unknown[]): void;
  projects: ProjectGroup[];
  /** Optional override for `session:spawn` reply tabId (defaults to `"t-remote"`). */
  nextSpawnTabId?: string;
  /** What `state:get` answers as `modelFavorites`; raw values exercise malformed input (#440). */
  favorites: unknown;
  agentState?: Record<string, unknown>;
  agentPage?: unknown;
  routinesEnabled: boolean;
  swarmEnabled: boolean;
  swarmModels: Record<string, string | null>;
  swarms: unknown[];
  /** Makes the next `state:get` hang unanswered (refresh watchdog test, #658). */
  holdNextStateGet(): void;
}

function fakeHost(
  opts: {
    identity?: boolean;
    instanceId?: string;
    favorites?: unknown;
    routinesEnabled?: boolean;
    swarmEnabled?: boolean;
    swarmModels?: Record<string, string | null>;
    swarms?: unknown[];
  } = {},
): FakeHost {
  const requests: FakeHost["requests"] = [];
  const notified: FakeHost["notified"] = [];
  const notifyWaiters: Array<{ ch: string; resolve: (args: unknown[]) => void }> = [];
  const sinks = new Set<(channel: string, args: unknown[]) => void>();
  let holdStateGet = false;
  const host: FakeHost = {
    requests,
    notified,
    projects: projectGroups(["/remote/a"]),
    favorites: opts.favorites ?? [],
    routinesEnabled: opts.routinesEnabled ?? false,
    swarmEnabled: opts.swarmEnabled ?? false,
    swarmModels: opts.swarmModels ?? {},
    swarms: opts.swarms ?? [],
    handlers: () => table,
    addSink(sink) {
      sinks.add(sink);
      return () => sinks.delete(sink);
    },
    emit(channel, args) {
      for (const sink of sinks) sink(channel, args);
    },
    nextNotify(ch) {
      return new Promise((resolve) => notifyWaiters.push({ ch, resolve }));
    },
    holdNextStateGet() {
      holdStateGet = true;
    },
  };
  const record = (ch: string, args: unknown[]): void => {
    notified.push({ ch, args });
    const i = notifyWaiters.findIndex((w) => w.ch === ch);
    if (i !== -1) notifyWaiters.splice(i, 1)[0]!.resolve(args);
  };
  const table = {
    request: {
      ...(opts.identity === false
        ? {}
        : {
            [CH.getInstanceIdentity]: () => {
              requests.push({ ch: CH.getInstanceIdentity, args: [] });
              return { instanceId: opts.instanceId ?? REMOTE_INSTANCE_ID, version: REMOTE_VERSION };
            },
          }),
      [CH.getState]: () => {
        if (!holdStateGet) {
          return {
            projects: host.projects,
            modelFavorites: host.favorites,
            routinesEnabled: host.routinesEnabled,
            swarmEnabled: host.swarmEnabled,
            swarmModels: host.swarmModels,
            swarms: host.swarms,
            ...host.agentState,
          };
        }
        holdStateGet = false;
        return new Promise<never>(() => {});
      },
      [CH.getAgents]: (query: unknown) => {
        requests.push({ ch: CH.getAgents, args: [query] });
        return host.agentPage;
      },
      [CH.commandAgent]: (command: unknown) => {
        requests.push({ ch: CH.commandAgent, args: [command] });
        return { status: "accepted" };
      },
      [CH.toggleFavorite]: (key: string) => {
        requests.push({ ch: CH.toggleFavorite, args: [key] });
      },
      [CH.settleSession]: (tabId: string) => {
        requests.push({ ch: CH.settleSession, args: [tabId] });
        return true;
      },
      [CH.spawnSession]: (req: SpawnRequest) => {
        requests.push({ ch: CH.spawnSession, args: [req] });
        return { tabId: host.nextSpawnTabId ?? "t-remote" };
      },
      [CH.setProjectKnowledgeHome]: (projectPath: string, home: unknown) => {
        requests.push({ ch: CH.setProjectKnowledgeHome, args: [projectPath, home] });
      },
      [CH.vaultNames]: () => {
        requests.push({ ch: CH.vaultNames, args: [] });
        return ["Remote"];
      },
    },
    notify: {
      [CH.tabViewed]: (clientId: string, tabId: string | null) => record(CH.tabViewed, [clientId, tabId]),
      [CH.ptyWrite]: (tabId: string, data: string) => record(CH.ptyWrite, [tabId, data]),
      [CH.rpcSend]: (tabId: string, command: unknown) => record(CH.rpcSend, [tabId, command]),
      [CH.browserPaneSubscribe]: (tabId: string, clientId: string, on: boolean) =>
        record(CH.browserPaneSubscribe, [tabId, clientId, on]),
    },
  } as unknown as ChannelTable;
  return host;
}

const servers: RemoteServerHandle[] = [];

async function serve(
  host: FakeHost,
  opts: {
    port?: number;
    password?: { salt: string; hash: string };
    tls?: { cert: string; key: string } | null;
    fleetPeers?: FleetPeerAuth;
  } = {},
): Promise<RemoteServerHandle> {
  const handle = await startRemoteServer({
    host,
    token: TOKEN,
    bind: "localhost",
    port: opts.port ?? 0,
    webRoot: "/nonexistent-web-root",
    password: opts.password ?? null,
    tls: opts.tls ?? null,
    fleetPeers: opts.fleetPeers ?? null,
  });
  servers.push(handle);
  return handle;
}

interface FakeTimer {
  fn: () => void;
  ms: number;
  cleared: boolean;
}

interface Harness {
  manager: RemoteInstanceManager;
  store: RemoteInstanceStore;
  file: string;
  sent: Array<{ channel: string; args: unknown[] }>;
  /** Events delivered to local renderers only (#498) — never mirrored into sinks. */
  rendered: Array<{ channel: string; args: unknown[] }>;
  timers: FakeTimer[];
  broadcasts: number;
  /** Resolves once a broadcast shows summaries satisfying `pred` (or immediately if they already do). */
  until(pred: (s: RemoteInstanceSummary[]) => boolean): Promise<RemoteInstanceSummary[]>;
  /** Resolves with the next mirrored event on `channel`. */
  nextSent(channel: string): Promise<unknown[]>;
  /** Resolves with the next window-only delivery on `channel` (#498). */
  nextWindow(channel: string): Promise<unknown[]>;
  /** Fires the most recent pending retry timer. */
  fireTimer(): void;
}

let base = "";
const managers: RemoteInstanceManager[] = [];

function harness(
  opts: {
    localInstanceId?: string;
    localLabel?: () => string;
    file?: string;
    onBroadcast?: () => Promise<void>;
    connect?: typeof connectInstanceClient;
    redeemPair?: typeof redeemFleetPairingCode;
    createReturnInvite?: () => FleetReturnInviteOffer | null;
  } = {},
): Harness {
  const file = opts.file ?? path.join(base, "remote-instances.json");
  const store = new RemoteInstanceStore(file, fakeCipher);
  const sent: Harness["sent"] = [];
  const timers: FakeTimer[] = [];
  const waiters: Array<{ pred: (s: RemoteInstanceSummary[]) => boolean; resolve: (s: RemoteInstanceSummary[]) => void }> = [];
  const sentWaiters: Array<{ channel: string; resolve: (args: unknown[]) => void }> = [];
  const rendered: Harness["rendered"] = [];
  const windowWaiters: Array<{ channel: string; resolve: (args: unknown[]) => void }> = [];
  const h = {
    store,
    file,
    sent,
    rendered,
    timers,
    broadcasts: 0,
  } as Harness;
  const manager = new RemoteInstanceManager({
    store,
    localInstanceId: () => opts.localInstanceId ?? "local-app-id",
    ...(opts.localLabel ? { localLabel: opts.localLabel } : {}),
    ...(opts.connect ? { connect: opts.connect } : {}),
    ...(opts.redeemPair ? { redeemPair: opts.redeemPair } : {}),
    ...(opts.createReturnInvite ? { createReturnInvite: opts.createReturnInvite } : {}),
    localVersion: "1.0.0",
    send: (channel, args) => {
      sent.push({ channel, args });
      const i = sentWaiters.findIndex((w) => w.channel === channel);
      if (i !== -1) sentWaiters.splice(i, 1)[0]!.resolve(args);
    },
    sendToRenderers: (channel, args) => {
      rendered.push({ channel, args });
      const i = windowWaiters.findIndex((w) => w.channel === channel);
      if (i !== -1) windowWaiters.splice(i, 1)[0]!.resolve(args);
    },
    broadcast: async () => {
      if (opts.onBroadcast) await opts.onBroadcast();
      h.broadcasts += 1;
      const s = manager.summaries();
      for (const w of waiters.splice(0)) {
        if (w.pred(s)) w.resolve(s);
        else waiters.push(w);
      }
    },
    setTimer: (fn, ms) => {
      const timer: FakeTimer = { fn, ms, cleared: false };
      timers.push(timer);
      return timer as unknown as NodeJS.Timeout;
    },
    clearTimer: (timer) => {
      (timer as unknown as FakeTimer).cleared = true;
    },
  });
  managers.push(manager);
  h.manager = manager;
  h.until = (pred) => {
    const now = manager.summaries();
    if (pred(now)) return Promise.resolve(now);
    return new Promise((resolve) => waiters.push({ pred, resolve }));
  };
  h.nextSent = (channel) => new Promise((resolve) => sentWaiters.push({ channel, resolve }));
  h.nextWindow = (channel) => new Promise((resolve) => windowWaiters.push({ channel, resolve }));
  h.fireTimer = () => {
    const pending = timers.filter((t) => !t.cleared).at(-1);
    if (!pending) throw new Error("no pending retry timer");
    pending.cleared = true;
    pending.fn();
  };
  return h;
}

const status = (s: RemoteInstanceSummary["status"]) => (all: RemoteInstanceSummary[]) =>
  all.length > 0 && all.every((x) => x.status === s);

async function join(h: Harness, port: number, nickname = ""): Promise<RemoteInstanceSummary> {
  await h.manager.add({
    url: `http://127.0.0.1:${port}`,
    nickname,
    secret: { kind: "token", value: TOKEN },
  });
  const [summary] = await h.until((s) => s.some((x) => x.status !== "connecting"));
  return summary!;
}

beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-remote-instances-"));
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(async () => {
  for (const m of managers.splice(0)) m.stop();
  for (const s of servers.splice(0)) await s.close();
  vi.restoreAllMocks();
  fs.rmSync(base, { recursive: true, force: true });
});

describe("joining", () => {
  it("adopts a token URL: default nickname, joined, version, projects, owned tabs, encrypted file", async () => {
    const host = fakeHost();
    const server = await serve(host);
    const h = harness();

    await h.manager.add({
      url: `http://127.0.0.1:${server.port}/?t=${TOKEN}`,
      nickname: "",
      secret: { kind: "token", value: "" },
    });
    const [summary] = await h.until(status("joined"));
    expect(summary).toMatchObject({
      nickname: `127.0.0.1:${server.port}`,
      url: `http://127.0.0.1:${server.port}`,
      status: "joined",
      error: null,
      version: REMOTE_VERSION,
    });
    expect(summary!.projects.map((g) => g.project.path)).toEqual(["/remote/a"]);
    expect(h.manager.ownerOf("t-remote")).toBe(summary!.id);
    expect(h.manager.ownerOf("t-local")).toBeNull();

    // The store asks for 0600; NTFS has no POSIX mode bits, where stat reports
    // 0o666 for every file, so the mode proves nothing on Windows (issue #425).
    if (process.platform !== "win32") {
      expect(fs.statSync(h.file).mode & 0o777).toBe(0o600);
    }
    const raw = fs.readFileSync(h.file, "utf8");
    expect(raw).not.toContain(TOKEN);
    const parsed = JSON.parse(raw) as { instances: Array<{ credential: string; url: string }> };
    expect(Buffer.from(parsed.instances[0]!.credential, "base64").toString("utf8")).toBe(TOKEN);
    expect(parsed.instances[0]!.url).toBe(`http://127.0.0.1:${server.port}`);
  });

  it("signs in with a password and stores the derived credential, never the password", async () => {
    const password = hashRemotePassword("correct horse battery");
    const host = fakeHost();
    const server = await serve(host, { password });
    const h = harness();

    await h.manager.add({
      url: `http://127.0.0.1:${server.port}`,
      nickname: "box",
      secret: { kind: "password", value: "correct horse battery" },
    });
    await h.until(status("joined"));
    const [record] = h.store.list();
    expect(h.store.credential(record!.id)).toBe(passwordSessionCredential(password.hash));
    expect(fs.readFileSync(h.file, "utf8")).not.toContain("correct horse battery");
  });

  it("rejects a wrong password with the server's message and stores nothing", async () => {
    const host = fakeHost();
    const server = await serve(host, { password: hashRemotePassword("correct horse battery") });
    const h = harness();

    await expect(
      h.manager.add({
        url: `http://127.0.0.1:${server.port}`,
        nickname: "",
        secret: { kind: "password", value: "nope nope nope" },
      }),
    ).rejects.toThrow("Wrong password.");
    expect(h.store.list()).toEqual([]);
    expect(h.manager.summaries()).toEqual([]);
    expect(fs.existsSync(h.file)).toBe(false);
  });

  it("marks its own instance as self, closes, and never retries", async () => {
    const host = fakeHost({ instanceId: "local-app-id" });
    const server = await serve(host);
    const h = harness({ localInstanceId: "local-app-id" });

    const summary = await join(h, server.port);
    expect(summary.status).toBe("self");
    expect(summary.error).toBeNull();
    expect(summary.projects).toEqual([]);
    expect(h.timers.filter((t) => !t.cleared)).toEqual([]);
    expect(h.manager.ownerOf("t-remote")).toBeNull();
  });

  it("marks a remote without instance:identity as incompatible and never retries", async () => {
    const host = fakeHost({ identity: false });
    const server = await serve(host);
    const h = harness();

    const summary = await join(h, server.port);
    expect(summary.status).toBe("incompatible");
    expect(summary.error).toContain("older than this app");
    expect(h.timers.filter((t) => !t.cleared)).toEqual([]);
  });

  it("refuses a duplicate nickname case-insensitively and leaves the store untouched", async () => {
    const host = fakeHost();
    const server = await serve(host);
    const h = harness();

    await join(h, server.port, "Box");
    await expect(
      h.manager.add({
        url: `http://127.0.0.1:${server.port}`,
        nickname: "box",
        secret: { kind: "token", value: TOKEN },
      }),
    ).rejects.toThrow('an instance named "Box" already exists');
    expect(h.store.list()).toHaveLength(1);
  });

  it("goes unreachable with a retry scheduled when the remote is down at join time", async () => {
    const host = fakeHost();
    const server = await serve(host);
    const port = server.port;
    await server.close();
    servers.pop();
    const h = harness();

    const summary = await join(h, port);
    expect(summary.status).toBe("unreachable");
    expect(summary.error).not.toBeNull();
    expect(h.timers.map((t) => t.ms)).toEqual([1000]);
    expect(h.store.list()).toHaveLength(1);
  });
});

describe("proxy and routing", () => {
  it("routes a tab-scoped request to the owning instance and keeps local tabs local", async () => {
    const host = fakeHost();
    const server = await serve(host);
    const h = harness();
    const instance = await join(h, server.port);

    const local = vi.fn(() => true);
    const spawnLocal = vi.fn(() => ({ tabId: "t-local-new" }));
    const table = {
      request: { [CH.settleSession]: local, [CH.spawnSession]: spawnLocal },
      notify: {},
    } as unknown as ChannelTable;
    const routed = routeByTab(table, (id) => h.manager.ownerOf(id), h.manager);
    const request = routed.request as unknown as Record<string, (...a: unknown[]) => unknown>;

    await request[CH.settleSession]!("t-remote");
    expect(host.requests.filter((r) => r.ch === CH.settleSession)).toEqual([
      { ch: CH.settleSession, args: ["t-remote"] },
    ]);
    expect(local).not.toHaveBeenCalled();

    await request[CH.settleSession]!("t-local");
    expect(local).toHaveBeenCalledWith("t-local");

    const resume: SpawnRequest = { origin: "resume", resumeTabId: "t-remote", cols: 80, rows: 24 };
    await expect(request[CH.spawnSession]!(resume)).resolves.toEqual({ tabId: "t-remote" });
    expect(host.requests.filter((r) => r.ch === CH.spawnSession)).toHaveLength(1);
    expect(spawnLocal).not.toHaveBeenCalled();

    const fresh: SpawnRequest = {
      origin: "new",
      mode: "rpc-ui",
      projectCwd: "/remote/a",
      advisor: false,
      cols: 80,
      rows: 24,
      worktree: null,
    };
    await request[CH.spawnSession]!(fresh);
    expect(spawnLocal).toHaveBeenCalledOnce();

    expect(instance.id).toBe(h.manager.ownerOf("t-remote"));
  });

  it("refuses channels outside the allowlist and instances that are not joined", async () => {
    const host = fakeHost();
    const server = await serve(host);
    const h = harness();
    const instance = await join(h, server.port);

    await expect(h.manager.request(instance.id, CH.setThemeId, ["nord"])).rejects.toThrow(
      `channel ${CH.setThemeId} is not proxied`,
    );
    await expect(h.manager.request("nope", CH.getState, [])).rejects.toThrow("unknown instance nope");
    await expect(h.manager.request(instance.id, CH.getState, [])).resolves.toMatchObject({
      projects: [{ project: { path: "/remote/a" } }],
    });

    await server.close();
    servers.pop();
    await h.until(status("unreachable"));
    await expect(h.manager.request(instance.id, CH.getState, [])).rejects.toThrow(
      `${instance.nickname} is not joined`,
    );
  });

  it("never forwards a chat spawn to a joined instance (issue #894)", async () => {
    const host = fakeHost();
    const server = await serve(host);
    const h = harness();
    const instance = await join(h, server.port);

    const chat: SpawnRequest = { origin: "new", chat: true, mode: "rpc-ui", advisor: false, cols: 80, rows: 24 };
    await expect(h.manager.request(instance.id, CH.spawnSession, [chat])).rejects.toThrow(
      "chats are host-local",
    );
    expect(host.requests.filter((r) => r.ch === CH.spawnSession)).toEqual([]);
  });

  it("mirrors tab events unchanged, folds state:changed, and drops app-scoped events", async () => {
    const host = fakeHost();
    const server = await serve(host);
    const h = harness();
    await join(h, server.port);

    const bytes = new Uint8Array([1, 2, 3]);
    const mirrored = h.nextSent(CH.onPtyData);
    host.emit(CH.onAppUpdateState, [{ status: "idle" }]);
    host.emit(CH.onPtyData, ["t-remote", bytes]);
    const args = await mirrored;
    expect(args[0]).toBe("t-remote");
    expect(Array.from(args[1] as Uint8Array)).toEqual([1, 2, 3]);
    // Same socket, in order: the app event went by before the pty bytes and was dropped.
    expect(h.sent.map((s) => s.channel)).toEqual([CH.onPtyData]);

    const before = h.broadcasts;
    const groups = projectGroups(["/remote/a", "/remote/b"]);
    // #436: the host's published human-answer level must survive the fold verbatim.
    groups[0]!.sessions[0] = { ...groups[0]!.sessions[0]!, awaitingHumanAnswer: true };
    host.emit(CH.onStateChanged, [{ projects: groups }]);
    const [summary] = await h.until((s) => s[0]!.projects.length === 2);
    expect(summary!.projects.map((g) => g.project.path)).toEqual(["/remote/a", "/remote/b"]);
    expect(summary!.projects[0]!.sessions[0]!.awaitingHumanAnswer).toBe(true);
    expect(h.manager.ownerOf("t-remote-1")).toBe(summary!.id);
    expect(h.broadcasts).toBeGreaterThan(before);
    expect(h.sent.map((s) => s.channel)).toEqual([CH.onPtyData]);
  });

  // #532: the browser pane crosses the relay like a shell — its subscribe
  // notify follows the owning tab and its frames are mirrored byte-for-byte,
  // header included, so nothing is re-encoded on the way through.
  it("routes browser-pane:subscribe by its owning tab and mirrors frame bytes unchanged", async () => {
    const host = fakeHost();
    const server = await serve(host);
    const h = harness();
    await join(h, server.port);

    const local = vi.fn();
    const table = {
      request: {},
      notify: { [CH.browserPaneSubscribe]: local },
    } as unknown as ChannelTable;
    const routed = routeByTab(table, (id) => h.manager.ownerOf(id), h.manager);
    const notify = routed.notify as unknown as Record<string, (...a: unknown[]) => void>;

    const subscribed = host.nextNotify(CH.browserPaneSubscribe);
    notify[CH.browserPaneSubscribe]!("t-remote", "c1", true);
    expect(await subscribed).toEqual(["t-remote", "c1", true]);
    expect(local).not.toHaveBeenCalled();

    notify[CH.browserPaneSubscribe]!("t-local", "c1", true);
    expect(local).toHaveBeenCalledWith("t-local", "c1", true);
    expect(host.notified.filter((n) => n.ch === CH.browserPaneSubscribe)).toHaveLength(1);

    // Header (1280×800 at dsf 1) plus two JPEG bytes: a lossy frame, mirrored intact.
    const bytes = new Uint8Array([0x05, 0x00, 0x03, 0x20, 0x00, 0x64, 0x00, 0x00, 0xff, 0xd8]);
    const mirrored = h.nextSent(CH.onBrowserPaneFrame);
    host.emit(CH.onBrowserPaneFrame, ["t-remote", bytes]);
    const args = await mirrored;
    expect(args[0]).toBe("t-remote");
    expect(Array.from(args[1] as Uint8Array)).toEqual(Array.from(bytes));

    // One joined socket carries multiple viewers; closing one must not stop the other.
    const secondSubscriber = host.nextNotify(CH.browserPaneSubscribe);
    notify[CH.browserPaneSubscribe]!("t-remote", "c2", true);
    await secondSubscriber;
    const firstClosed = host.nextNotify(CH.browserPaneSubscribe);
    notify[CH.browserPaneSubscribe]!("t-remote", "c1", false);
    await firstClosed;
    const nextBytes = new Uint8Array([...bytes, 2]);
    const stillMirrored = h.nextSent(CH.onBrowserPaneFrame);
    host.emit(CH.onBrowserPaneFrame, ["t-remote", nextBytes]);
    const [, nextFrame] = await stillMirrored;
    expect(Array.from(nextFrame as Uint8Array)).toEqual(Array.from(nextBytes));
  });

  // #498: a host branch:changed is host-scoped (instanceId null). The joiner
  // re-stamps it with the entry id and delivers to local renderers only —
  // mirroring it into sinks would relay it back over the socket and loop on
  // a mutual join.
  it("re-stamps a host branch:changed for local renderers and never relays it", async () => {
    const host = fakeHost();
    const server = await serve(host);
    const h = harness();
    const instance = await join(h, server.port);

    const delivered = h.nextWindow(CH.onBranchChanged);
    host.emit(CH.onBranchChanged, ["/remote/a", null]);
    expect(await delivered).toEqual(["/remote/a", instance.id]);

    // Same socket, in order: the round trip proves the conversion ran before
    // the reply — and no sink mirror means nothing reached a relay.
    await h.manager.request(instance.id, CH.getState, []);
    expect(h.sent.map((s) => s.channel)).toEqual([]);
    expect(h.rendered).toEqual([{ channel: CH.onBranchChanged, args: ["/remote/a", instance.id] }]);
  });

  it("forwards viewed-tab reports to the owning instance and clears them on switch-away", async () => {
    const host = fakeHost();
    const server = await serve(host);
    const h = harness();
    await join(h, server.port);

    let viewed = host.nextNotify(CH.tabViewed);
    h.manager.forwardViewed("c1", "t-remote");
    expect(await viewed).toEqual(["c1", "t-remote"]);

    viewed = host.nextNotify(CH.tabViewed);
    h.manager.forwardViewed("c1", "t-local");
    expect(await viewed).toEqual(["c1", null]);

    // Local → null: nothing to tell any instance. A round trip proves the socket is drained.
    h.manager.forwardViewed("c1", null);
    await h.manager.request(h.manager.summaries()[0]!.id, CH.getState, []);
    expect(host.notified.filter((n) => n.ch === CH.tabViewed)).toHaveLength(2);
  });

  it("provisionally tracks a proxied session:spawn tabId before state:changed arrives and routes rpc:send to the remote (issue #1636)", async () => {
    const host = fakeHost();
    const server = await serve(host);
    const h = harness();
    const instance = await join(h, server.port);

    const localRpcSend = vi.fn();
    const table = {
      request: {},
      notify: { [CH.rpcSend]: localRpcSend },
    } as unknown as ChannelTable;
    const routed = routeByTab(table, (id) => h.manager.ownerOf(id), h.manager);
    const notify = routed.notify as unknown as Record<string, (...a: unknown[]) => void>;

    host.nextSpawnTabId = "t-cold-fresh";
    const fresh: SpawnRequest = {
      origin: "new",
      mode: "rpc-ui",
      projectCwd: "/remote/a",
      advisor: false,
      cols: 80,
      rows: 24,
      worktree: null,
    };
    const spawned = await h.manager.request(instance.id, CH.spawnSession, [fresh]);
    expect(spawned).toEqual({ tabId: "t-cold-fresh" });
    expect(h.manager.ownerOf("t-cold-fresh")).toBe(instance.id);

    // Simulate cold omp emitting `ready` before any `state:changed` lands:
    // the renderer's `get_state` over `rpc:send` must still route to the remote host.
    const mirroredReady = h.nextSent(CH.onRpcFrame);
    host.emit(CH.onRpcFrame, ["t-cold-fresh", { type: "ready" }]);
    expect(await mirroredReady).toEqual(["t-cold-fresh", { type: "ready" }]);

    const forwarded = host.nextNotify(CH.rpcSend);
    notify[CH.rpcSend]!("t-cold-fresh", { type: "get_state", id: "boot-1" });
    expect(await forwarded).toEqual(["t-cold-fresh", { type: "get_state", id: "boot-1" }]);
    expect(localRpcSend).not.toHaveBeenCalled();
  });

  it("preserves provisional ownership across a stale state:changed, promotes on adoption, and removes on later deletion (issue #1636)", async () => {
    const host = fakeHost();
    const server = await serve(host);
    const h = harness();
    const instance = await join(h, server.port);

    host.nextSpawnTabId = "t-cold-provisional";
    const fresh: SpawnRequest = {
      origin: "new",
      mode: "rpc-ui",
      projectCwd: "/remote/a",
      advisor: false,
      cols: 80,
      rows: 24,
      worktree: null,
    };
    await h.manager.request(instance.id, CH.spawnSession, [fresh]);
    expect(h.manager.ownerOf("t-cold-provisional")).toBe(instance.id);

    // Stale state:changed that predates the new tab must not erase provisional ownership.
    const staleGroups = projectGroups(["/remote/a", "/remote/b"]);
    host.emit(CH.onStateChanged, [{ projects: staleGroups }]);
    await h.until((s) => s[0]!.projects.length === 2);
    expect(h.manager.ownerOf("t-cold-provisional")).toBe(instance.id);

    // Post-spawn state:changed containing the tab promotes it into tabIds.
    const withTab = projectGroups(["/remote/a"]);
    withTab[0]!.sessions.push({
      ...ownedSessionRecord({ tabId: "t-cold-provisional", projectCwd: "/remote/a" }),
      title: "cold fresh",
      status: null,
      live: "live",
      pendingPlan: null,
      planSettle: null,
      streamStalled: false,
    });
    host.emit(CH.onStateChanged, [{ projects: withTab }]);
    await h.until((s) => s[0]!.projects[0]!.sessions.some((x) => x.tabId === "t-cold-provisional"));
    expect(h.manager.ownerOf("t-cold-provisional")).toBe(instance.id);

    // Once promoted out of provisionalTabIds, a later deletion removes ownership normally.
    host.emit(CH.onStateChanged, [{ projects: projectGroups(["/remote/a"]) }]);
    await h.until((s) => s[0]!.projects[0]!.sessions.every((x) => x.tabId !== "t-cold-provisional"));
    expect(h.manager.ownerOf("t-cold-provisional")).toBeNull();
  });

  it("clears stale provisional tab ids on reconnect state:get adoption (issue #1636)", async () => {
    const host = fakeHost();
    const server = await serve(host);
    const port = server.port;
    const h = harness();
    const instance = await join(h, port);

    host.nextSpawnTabId = "t-vanished-before-broadcast";
    const fresh: SpawnRequest = {
      origin: "new",
      mode: "rpc-ui",
      projectCwd: "/remote/a",
      advisor: false,
      cols: 80,
      rows: 24,
      worktree: null,
    };
    await h.manager.request(instance.id, CH.spawnSession, [fresh]);
    expect(h.manager.ownerOf("t-vanished-before-broadcast")).toBe(instance.id);

    // Drop and reconnect: host's authoritative state:get never lists the vanished tab.
    await server.close();
    servers.pop();
    await h.until(status("unreachable"));
    await serve(host, { port });
    await h.manager.reconnect(instance.id);
    expect(h.manager.summaries()[0]!.status).toBe("joined");
    expect(h.manager.ownerOf("t-vanished-before-broadcast")).toBeNull();
    expect(h.manager.ownerOf("t-remote")).toBe(instance.id);
  });

  it("awaits local broadcast on proxied session:spawn and projects provisionalTabIds until adoption (#1647)", async () => {
    const broadcastRelease = Promise.withResolvers<void>();
    let seenDuringBroadcast: string[] | undefined;
    let gateNextBroadcast = false;
    const broadcastEntered = Promise.withResolvers<void>();
    const host = fakeHost();
    const server = await serve(host);
    const h = harness({
      onBroadcast: async () => {
        if (!gateNextBroadcast) return;
        gateNextBroadcast = false;
        seenDuringBroadcast = h.manager.summaries()[0]?.provisionalTabIds;
        broadcastEntered.resolve();
        await broadcastRelease.promise;
      },
    });
    const instance = await join(h, server.port);
    expect(h.manager.summaries()[0]!.provisionalTabIds).toBeUndefined();

    host.nextSpawnTabId = "t-cold-fresh";
    const fresh: SpawnRequest = {
      origin: "new",
      mode: "rpc-ui",
      projectCwd: "/remote/a",
      advisor: false,
      cols: 80,
      rows: 24,
      worktree: null,
    };
    gateNextBroadcast = true;
    let resolved: unknown = null;
    const req = h.manager.request(instance.id, CH.spawnSession, [fresh]).then((res) => {
      resolved = res;
      return res;
    });

    await broadcastEntered.promise;
    expect(seenDuringBroadcast).toEqual(["t-cold-fresh"]);
    // Request must stay pending while the post-spawn local broadcast is in flight.
    await Promise.resolve();
    expect(resolved).toBeNull();

    broadcastRelease.resolve();
    expect(await req).toEqual({ tabId: "t-cold-fresh" });
    expect(h.manager.summaries()[0]!.provisionalTabIds).toEqual(["t-cold-fresh"]);

    // Once state:changed adopts the tab, provisionalTabIds disappears from the summary.
    const withTab = projectGroups(["/remote/a"]);
    withTab[0]!.sessions.push({
      ...ownedSessionRecord({ tabId: "t-cold-fresh", projectCwd: "/remote/a" }),
      title: "cold fresh",
      status: null,
      live: "live",
      pendingPlan: null,
      planSettle: null,
      streamStalled: false,
    });
    host.emit(CH.onStateChanged, [{ projects: withTab }]);
    await h.until((s) => s[0]!.projects[0]!.sessions.some((x) => x.tabId === "t-cold-fresh"));
    expect(h.manager.summaries()[0]!.provisionalTabIds).toBeUndefined();
  });

  it("does not reject a succeeded remote session:spawn when post-spawn broadcast fails (#1647)", async () => {
    let failNextBroadcast = false;
    const host = fakeHost();
    const server = await serve(host);
    const h = harness({
      onBroadcast: async () => {
        if (!failNextBroadcast) return;
        failNextBroadcast = false;
        throw new Error("transient broadcast failure");
      },
    });
    const instance = await join(h, server.port);

    host.nextSpawnTabId = "t-broadcast-fail";
    const fresh: SpawnRequest = {
      origin: "new",
      mode: "rpc-ui",
      projectCwd: "/remote/a",
      advisor: false,
      cols: 80,
      rows: 24,
      worktree: null,
    };
    failNextBroadcast = true;
    await expect(h.manager.request(instance.id, CH.spawnSession, [fresh])).resolves.toEqual({
      tabId: "t-broadcast-fail",
    });
    expect(h.manager.ownerOf("t-broadcast-fail")).toBe(instance.id);
    expect(h.manager.summaries()[0]!.provisionalTabIds).toEqual(["t-broadcast-fail"]);
  });
});

// Issue #440: a palette owned by a remote instance must follow that instance's
// favorites, so the manager mirrors them into the summary and the proxy
// allowlist admits favorites:toggle — and still nothing else app-scoped.
describe("remote model favorites", () => {
  it("hydrates only string favorites at join", async () => {
    const host = fakeHost({ favorites: ["anthropic/claude-opus-5", 42, "openai/gpt-4o"] });
    const server = await serve(host);
    const h = harness();

    const instance = await join(h, server.port);
    expect(instance.modelFavorites).toEqual(["anthropic/claude-opus-5", "openai/gpt-4o"]);
    expect(instance.projects.map((g) => g.project.path)).toEqual(["/remote/a"]);
  });

  it("joins with [] when the remote's first favorites payload is malformed", async () => {
    const host = fakeHost({ favorites: 42 });
    const server = await serve(host);
    const h = harness();

    const instance = await join(h, server.port);
    expect(instance.modelFavorites).toEqual([]);
    expect(instance.projects.map((g) => g.project.path)).toEqual(["/remote/a"]);
  });

  it("folds a favorites-only state:changed without replacing projects, and vice versa", async () => {
    const host = fakeHost({ favorites: ["openai/gpt-4o"] });
    const server = await serve(host);
    const h = harness();
    const instance = await join(h, server.port);

    host.emit(CH.onStateChanged, [{ modelFavorites: ["anthropic/claude-opus-5"] }]);
    // Same socket, in order: a round trip proves the change was folded before the reply.
    await h.manager.request(instance.id, CH.getState, []);
    const favoritesOnly = h.manager.summaries()[0]!;
    expect(favoritesOnly.modelFavorites).toEqual(["anthropic/claude-opus-5"]);
    expect(favoritesOnly.projects.map((g) => g.project.path)).toEqual(["/remote/a"]);
    expect(h.manager.ownerOf("t-remote")).toBe(instance.id);

    host.emit(CH.onStateChanged, [{ projects: projectGroups(["/remote/a", "/remote/b"]) }]);
    const [projectsOnly] = await h.until((s) => s[0]!.projects.length === 2);
    expect(projectsOnly!.modelFavorites).toEqual(["anthropic/claude-opus-5"]);
    expect(projectsOnly!.projects.map((g) => g.project.path)).toEqual(["/remote/a", "/remote/b"]);
  });

  it("keeps the last good favorites when a later payload's favorites are malformed", async () => {
    const host = fakeHost({ favorites: ["openai/gpt-4o"] });
    const server = await serve(host);
    const h = harness();
    await join(h, server.port);

    host.emit(CH.onStateChanged, [
      { projects: projectGroups(["/remote/a", "/remote/b"]), modelFavorites: 42 },
    ]);
    const [summary] = await h.until((s) => s[0]!.projects.length === 2);
    expect(summary!.modelFavorites).toEqual(["openai/gpt-4o"]);
    expect(summary!.projects.map((g) => g.project.path)).toEqual(["/remote/a", "/remote/b"]);
  });

  it("forwards favorites:toggle to the owning instance and still refuses settings:setTheme", async () => {
    const host = fakeHost();
    const server = await serve(host);
    const h = harness();
    const instance = await join(h, server.port);

    await h.manager.request(instance.id, CH.toggleFavorite, ["anthropic/claude-opus-5"]);
    expect(host.requests.filter((r) => r.ch === CH.toggleFavorite)).toEqual([
      { ch: CH.toggleFavorite, args: ["anthropic/claude-opus-5"] },
    ]);

    await expect(h.manager.request(instance.id, CH.setThemeId, ["nord"])).rejects.toThrow(
      `channel ${CH.setThemeId} is not proxied`,
    );
  });
});

describe("knowledge home proxy (issue #766)", () => {
  it("forwards project:setKnowledgeHome and vault:names to the owning instance and still refuses vault:open", async () => {
    const host = fakeHost();
    const server = await serve(host);
    const h = harness();
    const instance = await join(h, server.port);

    await h.manager.request(instance.id, CH.setProjectKnowledgeHome, ["/remote/a", { home: "vault" }]);
    await expect(h.manager.request(instance.id, CH.vaultNames, [])).resolves.toEqual(["Remote"]);
    expect(
      host.requests.filter((r) => r.ch === CH.setProjectKnowledgeHome || r.ch === CH.vaultNames),
    ).toEqual([
      { ch: CH.setProjectKnowledgeHome, args: ["/remote/a", { home: "vault" }] },
      { ch: CH.vaultNames, args: [] },
    ]);

    await expect(h.manager.request(instance.id, CH.openVault, ["Remote", null])).rejects.toThrow(
      "channel vault:open is not proxied",
    );
  });
});

describe("loss and recovery", () => {
  it("keeps projects while unreachable, rejoins on the retry timer, and resets the backoff", async () => {
    const host = fakeHost();
    let server = await serve(host);
    const port = server.port;
    const h = harness();
    const instance = await join(h, port);

    await server.close();
    servers.pop();
    const [down] = await h.until(status("unreachable"));
    expect(down!.error).toBe("connection lost");
    expect(down!.projects.map((g) => g.project.path)).toEqual(["/remote/a"]);
    expect(h.manager.ownerOf("t-remote")).toBe(instance.id);
    expect(h.timers.filter((t) => !t.cleared).map((t) => t.ms)).toEqual([1000]);

    // The remote stays down through the first retry: backoff doubles.
    h.fireTimer();
    await h.until(status("connecting"));
    await h.until(status("unreachable"));
    expect(h.timers.filter((t) => !t.cleared).map((t) => t.ms)).toEqual([2000]);

    server = await serve(host, { port });
    h.fireTimer();
    const [up] = await h.until(status("joined"));
    expect(up!.error).toBeNull();
    expect(up!.version).toBe(REMOTE_VERSION);
    expect(h.timers.filter((t) => !t.cleared)).toEqual([]);

    // Attempt counter reset by the join: the next loss starts the schedule over at 1s.
    await server.close();
    servers.pop();
    await h.until(status("unreachable"));
    expect(h.timers.filter((t) => !t.cleared).map((t) => t.ms)).toEqual([1000]);
  });

  it("reconnect() cancels the pending retry and dials at once from unreachable", async () => {
    const host = fakeHost();
    const server = await serve(host);
    const port = server.port;
    const h = harness();
    const instance = await join(h, port);
    await server.close();
    servers.pop();
    await h.until(status("unreachable"));
    const pending = h.timers.at(-1)!;

    await serve(host, { port });
    await h.manager.reconnect(instance.id);
    expect(pending.cleared).toBe(true);
    expect(h.manager.summaries()[0]!.status).toBe("joined");
  });

  it("stop() closes the socket and schedules nothing", async () => {
    const host = fakeHost();
    const server = await serve(host);
    const h = harness();
    await join(h, server.port);

    h.manager.stop();
    // The 1000 close the manager sent must not be read back as a loss that schedules a retry.
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(h.timers.filter((t) => !t.cleared)).toEqual([]);
    expect(h.manager.summaries()[0]!.status).toBe("joined");
  });
});

describe("editing", () => {
  it("renames in place: same id, still joined, no second handshake", async () => {
    const host = fakeHost();
    const server = await serve(host);
    const h = harness();
    const instance = await join(h, server.port, "old");
    const handshakes = host.requests.filter((r) => r.ch === CH.getInstanceIdentity).length;

    await h.manager.update(instance.id, { nickname: "new" });
    const [summary] = h.manager.summaries();
    expect(summary).toMatchObject({ id: instance.id, nickname: "new", status: "joined" });
    expect(h.store.list()[0]!.nickname).toBe("new");
    expect(host.requests.filter((r) => r.ch === CH.getInstanceIdentity)).toHaveLength(handshakes);
  });

  it("a secret change stores the new credential and reconnects", async () => {
    const host = fakeHost();
    const server = await serve(host);
    const h = harness();
    const instance = await join(h, server.port);
    const handshakes = host.requests.filter((r) => r.ch === CH.getInstanceIdentity).length;

    await h.manager.update(instance.id, { secret: { kind: "token", value: "stale-token" } });
    expect(h.store.credential(instance.id)).toBe("stale-token");
    expect(h.manager.summaries()[0]!.status).toBe("needs-sign-in");
    expect(h.timers.filter((t) => !t.cleared)).toEqual([]);

    await h.manager.update(instance.id, { secret: { kind: "token", value: TOKEN } });
    expect(h.manager.summaries()[0]!.status).toBe("joined");
    expect(host.requests.filter((r) => r.ch === CH.getInstanceIdentity)).toHaveLength(handshakes + 1);
  });

  it("remove() forgets the record and credential and stops owning its tabs", async () => {
    const host = fakeHost();
    const server = await serve(host);
    const h = harness();
    const instance = await join(h, server.port);

    await h.manager.remove(instance.id);
    expect(h.manager.summaries()).toEqual([]);
    expect(h.store.list()).toEqual([]);
    expect(h.manager.ownerOf("t-remote")).toBeNull();
    await expect(h.manager.request(instance.id, CH.getState, [])).rejects.toThrow("unknown instance");
  });

  it("start() dials stored records, flagging one whose credential no longer decrypts", async () => {
    const host = fakeHost();
    const server = await serve(host);
    const seeded = harness();
    await join(seeded, server.port, "kept");
    seeded.manager.stop();

    // Second instance record with a blob the cipher cannot read.
    const raw = JSON.parse(fs.readFileSync(seeded.file, "utf8")) as {
      instances: Array<Record<string, unknown>>;
    };
    raw.instances.push({
      id: "broken",
      nickname: "broken",
      url: "http://127.0.0.1:1",
      addedAt: "2026-08-01T00:00:00.000Z",
      credential: "",
    });
    fs.writeFileSync(seeded.file, JSON.stringify(raw));

    const h = harness({ file: seeded.file });
    expect(h.manager.summaries().map((s) => s.status)).toEqual(["connecting", "connecting"]);
    h.manager.start();
    const all = await h.until(
      (s) => s[0]!.status === "joined" && s[1]!.status === "needs-sign-in",
    );
    expect(all[1]!.error).toBe("stored credential could not be read");
    expect(h.timers.filter((t) => !t.cleared)).toEqual([]);
  });
});

describe("duplicate tab ids", () => {
  it("resolves to the first joined instance and warns once per id", async () => {
    const hostA = fakeHost({ instanceId: "a" });
    const hostB = fakeHost({ instanceId: "b" });
    const serverA = await serve(hostA);
    const serverB = await serve(hostB);
    const h = harness();
    await join(h, serverA.port, "a");
    await h.manager.add({
      url: `http://127.0.0.1:${serverB.port}`,
      nickname: "b",
      secret: { kind: "token", value: TOKEN },
    });
    await h.until((s) => s.length === 2 && s.every((x) => x.status === "joined"));

    const [a] = h.manager.summaries();
    expect(h.manager.ownerOf("t-remote")).toBe(a!.id);
    const warnings = vi.mocked(console.warn).mock.calls.filter((c) =>
      String(c[0]).includes("t-remote"),
    );
    expect(warnings).toHaveLength(1);

    // A refresh from B re-adopts the same id: no second warning.
    hostB.emit(CH.onStateChanged, [{ projects: projectGroups(["/remote/a", "/remote/z"]) }]);
    await h.until((s) => s[1]!.projects.length === 2);
    expect(
      vi.mocked(console.warn).mock.calls.filter((c) => String(c[0]).includes("t-remote")),
    ).toHaveLength(1);
  });
});

describe("state refresh (#658)", () => {
  it("joined: re-reads state:get on the live socket and re-projects projects and favorites", async () => {
    const host = fakeHost();
    const server = await serve(host);
    const h = harness();
    const instance = await join(h, server.port);

    // A session appeared remotely with no event delivered — the stale case.
    host.projects = projectGroups(["/remote/a", "/remote/b"]);
    host.favorites = ["anthropic/claude-opus-5"];
    await h.manager.refresh(instance.id);
    const [summary] = await h.until((s) => s[0]!.projects.length === 2);
    expect(summary!.projects.map((g) => g.project.path)).toEqual(["/remote/a", "/remote/b"]);
    expect(summary!.modelFavorites).toEqual(["anthropic/claude-opus-5"]);
    expect(summary!.status).toBe("joined");
    // The re-adopt rebuilt ownership: the new session's tab routes to this instance.
    expect(h.manager.ownerOf("t-remote-1")).toBe(instance.id);
    // No reconnect happened: same socket, no second handshake.
    expect(host.requests.filter((r) => r.ch === CH.getInstanceIdentity)).toHaveLength(1);
  });

  it("unreachable: cancels the pending retry and dials at once", async () => {
    const host = fakeHost();
    const server = await serve(host);
    const port = server.port;
    const h = harness();
    const instance = await join(h, port);
    await server.close();
    servers.pop();
    await h.until(status("unreachable"));
    const pending = h.timers.at(-1)!;

    await serve(host, { port });
    await h.manager.refresh(instance.id);
    expect(pending.cleared).toBe(true);
    expect(h.manager.summaries()[0]!.status).toBe("joined");
  });

  it("self: resolves without dialing, requesting, or scheduling", async () => {
    const host = fakeHost({ instanceId: "local-app-id" });
    const server = await serve(host);
    const h = harness({ localInstanceId: "local-app-id" });
    const instance = await join(h, server.port);
    expect(instance.status).toBe("self");
    const requests = host.requests.length;

    await h.manager.refresh(instance.id);
    expect(h.manager.summaries()[0]!.status).toBe("self");
    expect(h.timers.filter((t) => !t.cleared)).toEqual([]);
    expect(host.requests).toHaveLength(requests);
  });

  it("zombie socket: the 5s watchdog settles unreachable, arms the base-delay retry, and the rejoin heals", async () => {
    const host = fakeHost();
    const server = await serve(host);
    const h = harness();
    const instance = await join(h, server.port);

    // The socket never closes and never answers: only the watchdog can end this.
    host.holdNextStateGet();
    const refreshing = h.manager.refresh(instance.id);
    const watchdog = h.timers.at(-1)!;
    expect(watchdog.ms).toBe(5000);
    h.fireTimer();
    await refreshing;

    const [down] = await h.until(status("unreachable"));
    expect(down!.error).toBe("connection lost");
    // Projects survive the loss, and the retry starts at the base delay.
    expect(down!.projects.map((g) => g.project.path)).toEqual(["/remote/a"]);
    expect(h.timers.filter((t) => !t.cleared).map((t) => t.ms)).toEqual([1000]);

    h.fireTimer();
    const [up] = await h.until(status("joined"));
    expect(up!.projects.map((g) => g.project.path)).toEqual(["/remote/a"]);
    expect(h.timers.filter((t) => !t.cleared)).toEqual([]);
  });

  it("unknown instance: rejects like every other admin channel", async () => {
    const h = harness();
    await expect(h.manager.refresh("nope")).rejects.toThrow("unknown instance nope");
  });
});

describe("direct agent owners", () => {
  const hostId = randomUUID();
  const other = randomUUID();
  const features = { hostId, isolation: "verified", override: null, reason: null, pendingStops: 0 };
  const ready = { persistentAgentsEnabled: true, agentsProtocol: 1, agentFeatures: features };
  const query = { page: "roster" };
  const stop = { requestId: randomUUID(), target: { hostId, agentId: randomUUID() }, expectedRevision: 1, intent: { kind: "stop" } };
  const peer = { peerId: "peer", instanceId: other, label: "machine" };

  it("binds requests and returned rosters to the socket identity, not nested hosts or caller identities", async () => {
    const host = fakeHost({ instanceId: hostId });
    host.agentState = { ...ready, agentFeatures: { ...features, privateContent: "not public" },
      remoteInstances: [{ ...ready, agentFeatures: { ...features, hostId: other } }] };
    host.agentPage = { hostId, agents: [{ hostId }], seq: 1 };
    const h = harness();
    const joined = await join(h, (await serve(host)).port);
    expect(joined).toMatchObject(ready);
    expect(joined.agentFeatures).toEqual(features);
    expect(h.manager.isAgentOwner(hostId)).toBe(true);
    expect(h.manager.isAgentOwner(joined.id)).toBe(false);
    expect(h.manager.isAgentOwner(other)).toBe(false);
    await expect(h.manager.request(joined.id, CH.getAgents, [query])).resolves.toEqual(host.agentPage);
    await expect(h.manager.request(joined.id, CH.commandAgent, [stop])).resolves.toMatchObject({ status: "accepted" });
    host.requests.length = 0;
    const ref = { ...stop.target, hostId: other };
    await expect(h.manager.request(joined.id, CH.commandAgent, [{ ...stop, target: ref }])).rejects.toThrow(/owner/i);
    await expect(h.manager.request(joined.id, CH.getAgents, [{ ...query, ref }])).rejects.toThrow(/owner/i);
    await expect(h.manager.request(joined.id, CH.commandAgent, [{ ...stop, actor: peer }])).rejects.toThrow(/invalid/i);
    await expect(h.manager.request(joined.id, CH.setPersistentAgentsEnabled, [true])).rejects.toThrow(/not proxied/);
    for (const [ch, payload] of [[CH.getAgents, query], [CH.commandAgent, stop]] as const) {
      await expect(withRemoteAuth({ ...peer, kind: "peer", credentialDigest: "machine" }, () =>
        h.manager.request(joined.id, ch, [payload]))).rejects.toThrow(/operator/i);
    }
    expect(host.requests).toEqual([]);
    host.agentPage = { hostId: other, agents: [] };
    await expect(h.manager.request(joined.id, CH.getAgents, [query])).rejects.toThrow(/owner/i);
    host.agentPage = { hostId, agents: [{ hostId: other }] };
    await expect(h.manager.request(joined.id, CH.getAgents, [query])).rejects.toThrow(/owner/i);
  });

  it("withdraws mismatched, disabled and missing capabilities, including during an in-flight read", async () => {
    const host = fakeHost({ instanceId: hostId });
    host.agentState = { ...ready, agentFeatures: { ...features, hostId: other } };
    const h = harness();
    const { id } = await join(h, (await serve(host)).port);
    expect(h.manager.isAgentOwner(other)).toBe(false);
    expect(h.manager.isAgentOwner(hostId)).toBe(false);
    await expect(h.manager.request(id, CH.getAgents, [query])).rejects.toThrow(/unavailable/i);
    host.agentState = ready;
    await h.manager.refresh(id);
    expect(h.manager.isAgentOwner(hostId)).toBe(true);
    host.emit(CH.onStateChanged, [{ agentFeatures: { ...features, pendingStops: 2 } }]);
    await h.until(([s]) => s?.agentFeatures?.pendingStops === 2);
    expect(h.manager.isAgentOwner(hostId)).toBe(true);
    const page = Promise.withResolvers<unknown>();
    host.agentPage = page.promise;
    const pending = h.manager.request(id, CH.getAgents, [query]);
    host.emit(CH.onStateChanged, [{ persistentAgentsEnabled: false }]);
    await h.until(([s]) => s?.persistentAgentsEnabled === false);
    expect(h.manager.isAgentOwner(hostId)).toBe(false);
    await expect(h.manager.request(id, CH.commandAgent, [stop])).rejects.toThrow(/unavailable/i);
    host.emit(CH.onStateChanged, [ready]);
    await h.until(([s]) => s?.agentsProtocol === 1);
    page.resolve({ hostId, agents: [] });
    await expect(pending).rejects.toThrow(/disconnected/i);
    host.emit(CH.onStateChanged, [{ agentsProtocol: 2 }]);
    await h.until(([s]) => s?.agentsProtocol === undefined);
    expect(h.manager.isAgentOwner(hostId)).toBe(false);
    await h.manager.refresh(id);
    host.emit(CH.onStateChanged, [{ projects: [], remoteInstances: [], persistentAgentsEnabled: true, agentFeatures: features }]);
    await h.until(([s]) => s?.agentsProtocol === undefined);
    expect(h.manager.isAgentOwner(hostId)).toBe(false);
    await h.manager.refresh(id);
    delete host.agentState;
    await h.manager.refresh(id);
    expect(h.manager.isAgentOwner(hostId)).toBe(false);
    expect(h.manager.summaries()[0]?.agentFeatures).toBeUndefined();
  });

  it("relays only direct invalidations and drops live availability on loss, reconnect and removal", async () => {
    const host = fakeHost({ instanceId: hostId });
    host.agentState = ready;
    const server = await serve(host);
    const h = harness();
    const { id } = await join(h, server.port);
    const event = h.nextSent(CH.onRemoteAgentsChanged);
    host.emit(CH.onRemoteAgentsChanged, [hostId, 1]);
    host.emit(CH.onAgentsChanged, [other, 2]);
    host.emit(CH.onAgentsChanged, [hostId, -1]);
    host.emit(CH.onAgentsChanged, [hostId, 1.5]);
    host.emit(CH.onAgentsChanged, [hostId, 3, { message: "private" }]);
    host.emit(CH.onAgentsChanged, [hostId, 4]);
    expect(await event).toEqual([id, 4]);
    expect(h.sent).toEqual([{ channel: CH.onRemoteAgentsChanged, args: [id, 4] }]);
    await server.close();
    servers.pop();
    const [down] = await h.until(status("unreachable"));
    expect(down?.agentsProtocol).toBeUndefined();
    expect(down?.agentFeatures).toBeUndefined();
    expect(h.manager.isAgentOwner(hostId)).toBe(false);
    await serve(host, { port: server.port });
    h.fireTimer();
    await h.until(status("joined"));
    expect(h.manager.isAgentOwner(hostId)).toBe(true);
    await h.manager.remove(id);
    expect(h.manager.isAgentOwner(hostId)).toBe(false);
  });

  it("never grants the operator proxy on a Fleet token, and treats revocation as terminal", async () => {
    const host = fakeHost({ instanceId: hostId });
    host.agentState = ready;
    const token = `${FLEET_PEER_TOKEN_PREFIX}fixture`;
    const server = await serve(host, { fleetPeers: {
      verifyPeerToken: (value) => value === token ? peer : null,
      redeemInvite: () => ({ status: 403, error: "disabled" }),
    } });
    // A machine bypassing the manager altogether still cannot reach the human handlers.
    const url = `http://127.0.0.1:${server.port}`;
    const machine = await connectInstanceClient(url, token);
    try {
      await expect(machine.request(CH.getAgents, [query])).rejects.toThrow(/unknown channel/);
      await expect(machine.request(CH.commandAgent, [stop])).rejects.toThrow(/unknown channel/);
    } finally {
      machine.close();
    }
    expect(host.requests).toEqual([]);
    const h = harness();
    await h.manager.add({ url, nickname: "worker", secret: { kind: "token", value: token } });
    const [joined] = await h.until(status("joined"));
    expect(joined?.agentsProtocol).toBeUndefined();
    expect(h.manager.isAgentOwner(hostId)).toBe(false);
    await expect(h.manager.request(joined!.id, CH.commandAgent, [stop])).rejects.toThrow(/unavailable/i);
    await expect(h.manager.request(joined!.id, CH.getAgents, [query])).rejects.toThrow(/unavailable/i);
    host.emit(CH.onStateChanged, [ready]);
    host.emit(CH.onAgentsChanged, [hostId, 1]);
    await h.manager.refresh(joined!.id);
    expect(h.sent).toEqual([]);
    expect(h.manager.isAgentOwner(hostId)).toBe(false);
    server.disconnectPeer(peer.peerId);
    await h.until(status("needs-sign-in"));
    expect(h.timers.filter((t) => !t.cleared)).toEqual([]);
  });
});

describe("remote routines projection and event relay (issue #1306)", () => {
  it("projects routinesEnabled from state:get and state:changed into summaries", async () => {
    const host = fakeHost({ routinesEnabled: true });
    const server = await serve(host);
    const h = harness();
    const instance = await join(h, server.port);
    expect(instance.routinesEnabled).toBe(true);

    host.emit(CH.onStateChanged, [{ routinesEnabled: false }]);
    const [off] = await h.until((s) => s[0]!.routinesEnabled === false);
    expect(off!.routinesEnabled).toBe(false);

    host.routinesEnabled = true;
    await h.manager.refresh(instance.id);
    const [on] = await h.until((s) => s[0]!.routinesEnabled === true);
    expect(on!.routinesEnabled).toBe(true);
  });

  it("relays remote routines:state as remote-routines:state into sinks and drops incoming remote-routines:state (mutual-join loop guard)", async () => {
    const host = fakeHost({ routinesEnabled: true });
    const server = await serve(host);
    const h = harness();
    const instance = await join(h, server.port);

    const sampleState = {
      enabled: true,
      machineLabel: "remote-box",
      routines: [],
      runs: [],
      activeRunTabId: "tab-1",
      activeRunTabIds: ["tab-1", "tab-2"],
      defaultWarnCostUsd: 2,
      defaultMaxCostUsd: 5,
    };
    host.emit(CH.onRoutinesState, [sampleState]);
    await vi.waitFor(() => {
      expect(h.sent).toContainEqual({
        channel: CH.onRemoteRoutinesState,
        args: [instance.id, sampleState],
      });
    });

    // Older remote host omitting activeRunTabIds relays cleanly as well.
    const legacyState = {
      enabled: true,
      machineLabel: "remote-box",
      routines: [],
      runs: [],
      activeRunTabId: "tab-legacy",
      defaultWarnCostUsd: 2,
      defaultMaxCostUsd: 5,
    };
    host.emit(CH.onRoutinesState, [legacyState]);
    await vi.waitFor(() => {
      expect(h.sent).toContainEqual({
        channel: CH.onRemoteRoutinesState,
        args: [instance.id, legacyState],
      });
    });
    // Mutual join guard: an incoming remote-routines:state from B must never be re-relayed.
    const beforeCount = h.sent.length;
    host.emit(CH.onRemoteRoutinesState, ["some-other-id", sampleState]);
    host.emit(CH.onStateChanged, [{ routinesEnabled: false }]);
    await h.until((s) => s[0]!.routinesEnabled === false);
    expect(h.sent).toHaveLength(beforeCount);
  });
});

describe("remote swarm projection and event relay", () => {
  it("syncs swarmEnabled, swarmModels, and swarms on refresh()", async () => {
    const host = fakeHost({ swarmEnabled: false, swarmModels: {}, swarms: [] });
    const server = await serve(host);
    const h = harness();
    const instance = await join(h, server.port);
    expect(instance.swarmEnabled).toBe(false);
    expect(instance.swarms).toEqual([]);

    const sampleSwarm = {
      id: "swarm-1",
      title: "Test Swarm",
      status: "running",
      projectCwd: "/remote/a",
      createdAt: "2026-12-03T00:00:00.000Z",
      updatedAt: "2026-12-03T00:00:00.000Z",
      memberCount: 2,
      postCount: 1,
    };
    host.swarmEnabled = true;
    host.swarmModels = { coordinator: "openai/gpt-5", worker: "anthropic/claude-sonnet-4" };
    host.swarms = [sampleSwarm];

    await h.manager.refresh(instance.id);
    const [updated] = await h.until((s) => s[0]!.swarmEnabled === true && (s[0]!.swarms?.length ?? 0) === 1);
    expect(updated!.swarmEnabled).toBe(true);
    expect(updated!.swarmModels).toMatchObject({
      coordinator: "openai/gpt-5",
      worker: "anthropic/claude-sonnet-4",
    });
    expect(updated!.swarms).toEqual([sampleSwarm]);
  });

  it("relays remote swarm:event as remote-swarm:event and drops incoming remote-swarm:event (mutual-join loop guard)", async () => {
    const host = fakeHost({ swarmEnabled: true });
    const server = await serve(host);
    const h = harness();
    const instance = await join(h, server.port);

    const sampleEvent = { type: "swarm:updated", swarmId: "swarm-42" };
    host.emit(CH.onSwarmEvent, [sampleEvent]);
    await vi.waitFor(() => {
      expect(h.sent).toContainEqual({
        channel: CH.onRemoteSwarmEvent,
        args: [instance.id, sampleEvent],
      });
    });

    // Mutual join guard: an incoming remote-swarm:event from B must never be re-relayed.
    const beforeCount = h.sent.length;
    host.emit(CH.onRemoteSwarmEvent, ["some-other-id", sampleEvent]);
    host.emit(CH.onStateChanged, [{ swarmEnabled: false }]);
    await h.until((s) => s[0]!.swarmEnabled === false);
    expect(h.sent).toHaveLength(beforeCount);
  });
});

describe("one-time Fleet pairing redemption", () => {
  it("redeems a ?pair= URL via redeemPair, stores the returned peerToken, and connects", async () => {
    const host = fakeHost();
    const server = await serve(host);
    const redeemPair = vi.fn<typeof redeemFleetPairingCode>(async () => ({
      peerToken: TOKEN,
      peerId: "peerId1234567890123456",
      memberInstanceId: REMOTE_INSTANCE_ID,
      effectiveRung: "dispatch",
      ceiling: "full",
    }));
    const h = harness({
      localInstanceId: "local-dispatcher-id",
      localLabel: () => "workstation-1",
      redeemPair,
    });

    await h.manager.add({
      url: `http://127.0.0.1:${server.port}/?pair=one-time-code-xyz`,
      nickname: "paired-node",
      secret: { kind: "token", value: "" },
    });

    expect(redeemPair).toHaveBeenCalledWith(`http://127.0.0.1:${server.port}`, {
      pairingCode: "one-time-code-xyz",
      instanceId: "local-dispatcher-id",
      label: "workstation-1",
      returnInvite: null,
    });
    const [summary] = await h.until(status("joined"));
    expect(summary).toMatchObject({
      nickname: "paired-node",
      url: `http://127.0.0.1:${server.port}`,
      status: "joined",
    });
    const raw = fs.readFileSync(h.file, "utf8");
    const parsed = JSON.parse(raw) as { instances: Array<{ credential: string; url: string }> };
    expect(Buffer.from(parsed.instances[0]!.credential, "base64").toString("utf8")).toBe(TOKEN);
    expect(parsed.instances[0]!.url).toBe(`http://127.0.0.1:${server.port}`);
  });

  it("includes returnInvite when pairing with mutualJoin: true", async () => {
    const host = fakeHost();
    const server = await serve(host);
    const offer: FleetReturnInviteOffer = {
      url: "https://workstation.tail.ts.net/?pair=return-code-999",
      label: "workstation-1",
      instanceId: "local-dispatcher-id",
    };
    const createReturnInvite = vi.fn(() => offer);
    const redeemPair = vi.fn<typeof redeemFleetPairingCode>(async () => ({
      peerToken: TOKEN,
      peerId: "peerId1234567890123456",
      memberInstanceId: REMOTE_INSTANCE_ID,
      effectiveRung: "dispatch",
      ceiling: "dispatch",
    }));
    const h = harness({
      localInstanceId: "local-dispatcher-id",
      localLabel: () => "workstation-1",
      redeemPair,
      createReturnInvite,
    });

    await h.manager.add({
      url: `http://127.0.0.1:${server.port}`,
      nickname: "mutual-node",
      secret: { kind: "pair", value: "explicit-code-123" },
      mutualJoin: true,
    });

    expect(createReturnInvite).toHaveBeenCalledTimes(1);
    expect(redeemPair).toHaveBeenCalledWith(`http://127.0.0.1:${server.port}`, {
      pairingCode: "explicit-code-123",
      instanceId: "local-dispatcher-id",
      label: "workstation-1",
      returnInvite: offer,
    });
    const [summary] = await h.until(status("joined"));
    expect(summary?.status).toBe("joined");
  });
});

describe("TLS SPKI fingerprint pinning and mismatch handling", () => {
  it("parses ?fp= from URL, stores tlsFingerprint, passes it to connect, and joins HTTPS self-signed host", async () => {
    const cert = generateSelfSignedCert();
    const host = fakeHost();
    const server = await serve(host, { tls: { cert: cert.certPem, key: cert.keyPem } });
    const h = harness();

    await h.manager.add({
      url: `https://127.0.0.1:${server.port}/?t=${encodeURIComponent(TOKEN)}&fp=${encodeURIComponent(cert.fingerprint)}`,
      nickname: "tls-node",
      secret: { kind: "token", value: "" },
    });

    const [summary] = await h.until(status("joined"));
    expect(summary).toMatchObject({
      nickname: "tls-node",
      url: `https://127.0.0.1:${server.port}`,
      status: "joined",
      tlsFingerprint: cert.fingerprint,
    });
    const stored = JSON.parse(fs.readFileSync(h.file, "utf8")) as {
      instances: Array<{ url: string; tlsFingerprint?: string | null }>;
    };
    expect(stored.instances[0]?.url).toBe(`https://127.0.0.1:${server.port}`);
    expect(stored.instances[0]?.tlsFingerprint).toBe(cert.fingerprint);
  });

  it("passes ?fp= from a pairing URL to redeemPair", async () => {
    const cert = generateSelfSignedCert();
    const host = fakeHost();
    const server = await serve(host, { tls: { cert: cert.certPem, key: cert.keyPem } });
    const redeemPair = vi.fn<typeof redeemFleetPairingCode>(async () => ({
      peerToken: TOKEN,
      peerId: "peerId1234567890123456",
      memberInstanceId: REMOTE_INSTANCE_ID,
      effectiveRung: "dispatch",
      ceiling: "full",
    }));
    const h = harness({
      localInstanceId: "local-dispatcher-id",
      localLabel: () => "workstation-1",
      redeemPair,
    });

    await h.manager.add({
      url: `https://127.0.0.1:${server.port}/?pair=one-time-tls&fp=${encodeURIComponent(cert.fingerprint)}`,
      nickname: "paired-tls-node",
      secret: { kind: "token", value: "" },
    });

    expect(redeemPair).toHaveBeenCalledWith(
      `https://127.0.0.1:${server.port}`,
      {
        pairingCode: "one-time-tls",
        instanceId: "local-dispatcher-id",
        label: "workstation-1",
        returnInvite: null,
      },
      { tlsFingerprint: cert.fingerprint },
    );
    const [summary] = await h.until(status("joined"));
    expect(summary?.tlsFingerprint).toBe(cert.fingerprint);
  });

  it("treats tls-mismatch as terminal needs-sign-in without scheduling retries", async () => {
    const expectedFp = "sha256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
    const actualFp = "sha256:BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
    const connect = vi.fn<typeof connectInstanceClient>(async () => {
      throw new InstanceConnectError({
        kind: "tls-mismatch",
        message: "certificate fingerprint changed — re-verify in Edit",
        expected: expectedFp,
        actual: actualFp,
      });
    });
    const h = harness({ connect });

    await h.manager.add({
      url: `https://127.0.0.1:4677/?t=${encodeURIComponent(TOKEN)}&fp=${encodeURIComponent(expectedFp)}`,
      nickname: "mismatched-tls",
      secret: { kind: "token", value: "" },
    });

    const [summary] = await h.until(status("needs-sign-in"));
    expect(summary).toMatchObject({
      nickname: "mismatched-tls",
      status: "needs-sign-in",
      error: "certificate fingerprint changed — re-verify in Edit",
      tlsFingerprint: expectedFp,
      tlsHint: { kind: "tls-mismatch", observedFingerprint: actualFp },
    });
    expect(connect).toHaveBeenCalledWith(
      "https://127.0.0.1:4677",
      TOKEN,
      { tlsFingerprint: expectedFp },
    );
    // Terminal status: no retry timer was scheduled.
    expect(h.timers).toHaveLength(0);
  });

  it("settles http:// peer upgraded to HTTPS as terminal needs-sign-in with tlsHint and joins after update", async () => {
    const cert = generateSelfSignedCert();
    const host = fakeHost();
    const server = await serve(host, { tls: { cert: cert.certPem, key: cert.keyPem } });
    const h = harness();

    await h.manager.add({
      url: `http://127.0.0.1:${server.port}/?t=${encodeURIComponent(TOKEN)}`,
      nickname: "upgraded-https-node",
      secret: { kind: "token", value: "" },
    });

    const [needsSignIn] = await h.until(status("needs-sign-in"));
    expect(needsSignIn).toMatchObject({
      nickname: "upgraded-https-node",
      status: "needs-sign-in",
      tlsHint: {
        kind: "https-required",
        suggestedUrl: `https://127.0.0.1:${server.port}`,
        observedFingerprint: cert.fingerprint,
      },
    });
    expect(h.timers).toHaveLength(0);

    await h.manager.update(needsSignIn!.id, {
      url: needsSignIn!.tlsHint!.suggestedUrl,
      tlsFingerprint: needsSignIn!.tlsHint!.observedFingerprint,
    });

    const [joined] = await h.until(status("joined"));
    expect(joined).toMatchObject({
      id: needsSignIn!.id,
      status: "joined",
      url: `https://127.0.0.1:${server.port}`,
      tlsFingerprint: cert.fingerprint,
      error: null,
    });
    expect(joined?.tlsHint).toBeUndefined();
  });

  it("settles unpinned https:// self-signed peer as terminal needs-sign-in with tls-untrusted hint", async () => {
    const cert = generateSelfSignedCert();
    const host = fakeHost();
    const server = await serve(host, { tls: { cert: cert.certPem, key: cert.keyPem } });
    const h = harness();

    await h.manager.add({
      url: `https://127.0.0.1:${server.port}/?t=${encodeURIComponent(TOKEN)}`,
      nickname: "unpinned-https-node",
      secret: { kind: "token", value: "" },
    });

    const [needsSignIn] = await h.until(status("needs-sign-in"));
    expect(needsSignIn).toMatchObject({
      nickname: "unpinned-https-node",
      status: "needs-sign-in",
      tlsHint: {
        kind: "tls-untrusted",
        observedFingerprint: cert.fingerprint,
      },
    });
    expect(h.timers).toHaveLength(0);
  });

  it("rejects malformed tlsFingerprint strings on add and update before writing to store", async () => {
    const h = harness();
    await expect(
      h.manager.add({
        url: `https://127.0.0.1:4677/?t=${encodeURIComponent(TOKEN)}`,
        nickname: "bad-fp",
        secret: { kind: "token", value: "" },
        tlsFingerprint: "sha256:not+valid+base64==",
      }),
    ).rejects.toThrow(/sha256:/);
    expect(h.manager.summaries()).toHaveLength(0);

    const host = fakeHost();
    const server = await serve(host);
    await h.manager.add({
      url: `http://127.0.0.1:${server.port}/?t=${encodeURIComponent(TOKEN)}`,
      nickname: "good-node",
      secret: { kind: "token", value: "" },
    });
    const [joined] = await h.until(status("joined"));
    await expect(
      h.manager.update(joined!.id, { tlsFingerprint: "sha256:short" }),
    ).rejects.toThrow(/sha256:/);
    expect(h.manager.summaries()[0]?.tlsFingerprint).toBeNull();
  });

  it("probeTls returns https:// origin and certificate metadata for a live HTTPS server", async () => {
    const cert = generateSelfSignedCert({ commonName: "omp-ui-manager-probe" });
    const host = fakeHost();
    const server = await serve(host, { tls: { cert: cert.certPem, key: cert.keyPem } });
    const h = harness();

    const probed = await h.manager.probeTls(`http://127.0.0.1:${server.port}`);
    expect(probed.origin).toBe(`https://127.0.0.1:${server.port}`);
    expect(probed.fingerprint).toBe(cert.fingerprint);
    expect(probed.subject).toContain("CN=omp-ui-manager-probe");
    expect(probed.selfSigned).toBe(true);
  });

  it("projects remote global host-tool booleans and omits them cleanly for older peers (#1740)", async () => {
    const modernHost = fakeHost();
    const modernServer = await serve(modernHost);
    const legacyHost = fakeHost();
    const legacyServer = await serve(legacyHost);

    const h = harness();
    await h.manager.add({
      url: `http://127.0.0.1:${modernServer.port}/?t=${encodeURIComponent(TOKEN)}`,
      nickname: "modern",
      secret: { kind: "token", value: "" },
    });
    await h.manager.add({
      url: `http://127.0.0.1:${legacyServer.port}/?t=${encodeURIComponent(TOKEN)}`,
      nickname: "legacy",
      secret: { kind: "token", value: "" },
    });
    await h.until((list) => list.length === 2 && list.every((i) => i.status === "joined"));

    // Legacy peer never emits the 4 fields -> omitted from summary.
    const legacySummary = h.manager.summaries().find((s) => s.nickname === "legacy")!;
    expect("renderUiAgentAccess" in legacySummary).toBe(false);
    expect("renderHtmlAgentAccess" in legacySummary).toBe(false);
    expect("sessionToolsAgentAccess" in legacySummary).toBe(false);
    expect("projectToolsAgentAccess" in legacySummary).toBe(false);

    // Modern peer emits the 4 fields via state:changed -> projected onto summary.
    modernHost.emit("state:changed", [{
      renderUiAgentAccess: false,
      renderHtmlAgentAccess: true,
      sessionToolsAgentAccess: true,
      projectToolsAgentAccess: false,
    }]);
    await h.until((list) => list.find((i) => i.nickname === "modern")?.renderUiAgentAccess === false);

    const modernSummary = h.manager.summaries().find((s) => s.nickname === "modern")!;
    expect(modernSummary.renderUiAgentAccess).toBe(false);
    expect(modernSummary.renderHtmlAgentAccess).toBe(true);
    expect(modernSummary.sessionToolsAgentAccess).toBe(true);
    expect(modernSummary.projectToolsAgentAccess).toBe(false);
  });
});
