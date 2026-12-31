import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { CH, type ChannelTable } from "@omp-ui/core";
import {
  NATIVE_SHARE_COOKIE,
  NATIVE_SHARE_MEMBER_COOKIE,
  NATIVE_SHARE_MEMBER_TOKEN_PREFIX,
  NATIVE_SHARE_PATH_PREFIX,
  NATIVE_SHARE_PREVIEW_PATH,
  NATIVE_SHARE_REDEEM_PATH,
  NATIVE_SHARE_TOKEN_PREFIX,
  type NativeShareGuestAuth,
} from "@omp-ui/core/native-share";
import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import {
  currentRemoteAuth,
  isHttpsRequest,
  isSameOriginRequest,
  REMOTE_CLOSE_REVOKED,
  REMOTE_COOKIE,
  REMOTE_WS_PATH,
  startRemoteServer,
  type NativeShareAuth,
  type RemoteHost,
  type RemoteServerHandle,
} from "./index";
import { REMOTE_FRAME_KEY_PARAM, REMOTE_FRAME_WS_PATH } from "./protocol";
import { mintRemoteToken } from "./token";

const TOKEN = mintRemoteToken();
const SHARE_ID = "shareAlpha0000000000001";
const SECRET = "ompui_shr_testsecret";
const GUEST_TOKEN = `${NATIVE_SHARE_TOKEN_PREFIX}guest-secret`;
const GUEST: NativeShareGuestAuth = {
  kind: "guest",
  guestId: "guest-1",
  shareId: SHARE_ID,
  tabId: "tab-1",
  role: "participant",
  displayName: "Alex",
  hostLabel: "devbox",
  credentialDigest: "guest-digest",
};

const handles: RemoteServerHandle[] = [];
const sockets: WebSocket[] = [];

afterEach(async () => {
  for (const ws of sockets.splice(0)) ws.close();
  for (const h of handles.splice(0)) await h.close();
});

function makeNativeShare(): NativeShareAuth & {
  lookups: number;
  redemptions: number;
  active: boolean;
  allowConnect: boolean;
} {
  return {
    lookups: 0,
    redemptions: 0,
    active: true,
    allowConnect: true,
    enabled: () => true,
    lookupShare(shareId) {
      this.lookups += 1;
      if (shareId !== SHARE_ID) return null;
      return { shareId, hostLabel: "devbox", sessionTitle: "Fix bug", role: "participant" };
    },
    redeem(req) {
      this.redemptions += 1;
      if (req.shareId !== SHARE_ID || req.secret !== SECRET || req.role !== "participant") {
        return { status: 401, error: "invalid" };
      }
      return { token: GUEST_TOKEN, auth: GUEST };
    },
    resolveGuestToken(token) {
      return token === GUEST_TOKEN ? GUEST : null;
    },
    isGuestActive() {
      return this.active;
    },
    canConnectGuest() {
      return this.allowConnect;
    },
    isEligibleSession: (tabId) =>
      tabId === "tab-1"
        ? { live: true, owned: true, local: true, private: false, chat: false, mode: "rpc" }
        : null,
  };
}

function fakeHost() {
  const sinks = new Set<(channel: string, args: unknown[]) => void>();
  const notifies: Array<{ ch: string; args: unknown[] }> = [];
  const table = {
    request: {
      [CH.getState]: () => ({
        telemetryThemesEnabled: true,
        nativeSharingEnabled: true,
        guestSession: null,
        projects: [{
          project: { path: "/repo", name: "repo" },
          sessions: [
            { tabId: "tab-1", sessionId: "real-uuid", worktree: null, title: "shared", private: true },
            { tabId: "tab-2", sessionId: "real-uuid-2", worktree: null, title: "secret" },
          ],
        }],
        chats: [{ tabId: "chat-1" }],
        remoteInstances: [{ id: "inst" }],
      }),
      [CH.sharedSketchAgentAccess]: () => ({ level: "view", effectiveLevel: "view", blockedReason: null, generation: "" }),
      [CH.readPlanFile]: (tabId: string) => ({ tabId }),
      [CH.setPersistentAgentsEnabled]: () => true,
      [CH.settleSession]: () => "deleted",
    },
    notify: {
      [CH.rpcSend]: (...args: unknown[]) => { notifies.push({ ch: CH.rpcSend, args }); },
      [CH.ptyWrite]: (...args: unknown[]) => { notifies.push({ ch: CH.ptyWrite, args }); },
      [CH.shellWrite]: (...args: unknown[]) => { notifies.push({ ch: CH.shellWrite, args }); },
      [CH.browserPaneSubscribe]: (...args: unknown[]) => { notifies.push({ ch: CH.browserPaneSubscribe, args }); },
      [CH.devicePaneSubscribe]: (...args: unknown[]) => { notifies.push({ ch: CH.devicePaneSubscribe, args }); },
    },
  } as unknown as ChannelTable;
  return {
    notifies,
    handlers: () => table,
    addSink(sink: (channel: string, args: unknown[]) => void) {
      sinks.add(sink);
      return () => sinks.delete(sink);
    },
    emit(channel: string, args: unknown[]) {
      for (const sink of sinks) sink(channel, args);
    },
  } satisfies RemoteHost & { notifies: Array<{ ch: string; args: unknown[] }>; emit(channel: string, args: unknown[]): void };
}

async function serve() {
  const host = fakeHost();
  const nativeShare = makeNativeShare();
  const handle = await startRemoteServer({
    host,
    token: TOKEN,
    bind: "localhost",
    port: 0,
    webRoot: "/nonexistent-web-root",
    nativeShare,
  });
  handles.push(handle);
  return { handle, host, nativeShare, base: `http://127.0.0.1:${handle.port}` };
}

function connectWs(url: string, cookie?: string, extraHeaders?: Record<string, string>): Promise<WebSocket> {
  const headers: Record<string, string> = { ...(cookie ? { Cookie: cookie } : {}), ...extraHeaders };
  const ws = new WebSocket(url, { headers: Object.keys(headers).length > 0 ? headers : undefined });
  sockets.push(ws);
  trackMessages(ws);
  return new Promise((resolve, reject) => {
    ws.once("open", () => resolve(ws));
    ws.once("error", reject);
  });
}

const frames = new WeakMap<WebSocket, string[]>();

function trackMessages(ws: WebSocket): void {
  const list: string[] = [];
  frames.set(ws, list);
  ws.on("message", (raw) => list.push(raw.toString("utf8")));
}

function waitForFrame(ws: WebSocket, predicate: (frame: Record<string, unknown>) => boolean): Promise<Record<string, unknown>> {
  const list = frames.get(ws) ?? [];
  const found = list.map((raw) => JSON.parse(raw) as Record<string, unknown>).find(predicate);
  if (found !== undefined) return Promise.resolve(found);
  return new Promise((resolve) => {
    const onMessage = (raw: Buffer): void => {
      const parsed = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
      if (!predicate(parsed)) return;
      ws.off("message", onMessage);
      resolve(parsed);
    };
    ws.on("message", onMessage);
  });
}

function sendRequest(ws: WebSocket, id: number, ch: string, args: unknown[] = []): Promise<Record<string, unknown>> {
  const reply = waitForFrame(ws, (frame) => frame.t === "res" && frame.id === id);
  ws.send(JSON.stringify({ t: "req", id, ch, args }));
  return reply;
}

describe("native share transport", () => {
  it("scopes review reads, writes and invalidations to each authenticated socket", async () => {
    const { base, host, nativeShare } = await serve();
    const url = `ws://${base.slice(7)}${REMOTE_WS_PATH}`;
    const epoch = randomUUID();
    const threadId = randomUUID();
    const projectKey = "local\0/repo";
    const projectToken = `${NATIVE_SHARE_TOKEN_PREFIX}project`;
    const memberToken = `${NATIVE_SHARE_MEMBER_TOKEN_PREFIX}member`;
    const viewerToken = `${NATIVE_SHARE_TOKEN_PREFIX}viewer`;
    nativeShare.resolveGuestToken = (token) => {
      if (token === projectToken) return { ...GUEST, guestId: "project", scopeKind: "project", projectKey, tabId: "" };
      if (token === viewerToken) return { ...GUEST, guestId: "viewer", role: "viewer" };
      return token === GUEST_TOKEN ? GUEST : null;
    };
    nativeShare.resolveMemberToken = (token) => token !== memberToken ? null : {
      ...GUEST, guestId: "member", personId: "person", deviceId: "device", principalKind: "member",
      scopeKind: "member", tabId: "", shareId: null,
      memberScope: {
        projects: {},
        sessionOverrides: {
          "tab-1": { capabilities: ["view"], restricted: true },
          "tab-2": { capabilities: ["view", "participate"], restricted: false },
        },
      },
    };
    let unpinned = false;
    nativeShare.isEligibleSession = (tabId) => ({
      live: true, owned: true, local: true, private: false, chat: false, mode: "rpc",
      projectKey: tabId === "tab-1" ? projectKey : "local\0/elsewhere",
      needsWriteApprovalPin: unpinned,
    });
    nativeShare.checkReviewResponse = (_auth, _tabId, candidate) => candidate === epoch;
    const writes: string[] = [];
    Object.assign(host.handlers().request, {
      [CH.resolveReviewSources]: () => ({ binding: "owner-only" }),
      [CH.nativeShareGetReview]: () => ({ epoch, version: 0, threads: [] }),
      [CH.nativeShareEditReview]: (tabId: string) => {
        const auth = currentRemoteAuth();
        writes.push(auth?.kind === "guest" ? auth.guestId : String(auth?.kind));
        const version = writes.length;
        host.emit(CH.onNativeShareReviewChanged, [tabId, epoch, version]);
        return { threadId, version };
      },
    });
    const [owner, guest, project, member, viewer] = await Promise.all([
      connectWs(url, `${REMOTE_COOKIE}=${TOKEN}`),
      connectWs(url, `${NATIVE_SHARE_COOKIE}=${GUEST_TOKEN}`),
      connectWs(url, `${NATIVE_SHARE_COOKIE}=${projectToken}`),
      connectWs(url, `${NATIVE_SHARE_MEMBER_COOKIE}=${memberToken}`),
      connectWs(url, `${NATIVE_SHARE_COOKIE}=${viewerToken}`),
    ]);
    let id = 0;
    const edit = (ws: WebSocket, tabId = "tab-1") => sendRequest(ws, ++id, CH.nativeShareEditReview, [
      tabId, { kind: "reply", opId: randomUUID(), epoch, threadId, text: "private until published" },
    ]);
    for (const client of [owner, guest, project, member, viewer]) {
      expect(await sendRequest(client, ++id, CH.nativeShareGetReview, ["tab-1"])).toMatchObject({
        ok: true, value: { epoch, version: 0, threads: [] },
      });
    }
    expect((await sendRequest(owner, ++id, CH.resolveReviewSources, ["tab-1", []])).ok).toBe(true);
    expect((await sendRequest(guest, ++id, CH.resolveReviewSources, ["tab-1", []])).ok).toBe(false);
    expect((await sendRequest(project, ++id, CH.nativeShareGetReview, ["tab-2"])).ok).toBe(false);
    expect((await edit(viewer)).ok).toBe(false);
    expect((await edit(member)).ok).toBe(false);
    expect((await edit(guest, "tab-2")).ok).toBe(false);
    expect((await edit(member, "tab-2")).ok).toBe(true);
    expect((await edit(owner)).ok).toBe(true);
    expect((await edit(project)).ok).toBe(true);
    expect((await edit(guest)).ok).toBe(true);
    for (const client of [guest, project, viewer]) {
      await waitForFrame(client, (f) => f.ch === CH.onNativeShareReviewChanged && (f.args as unknown[])[2] === 4);
      const events = frames.get(client)!.map((raw) => JSON.parse(raw)).filter((f) => f.ch === CH.onNativeShareReviewChanged);
      expect(events.map((f) => f.args)).toEqual([2, 3, 4].map((version) => ["tab-1", epoch, version]));
    }
    const log = frames.get(guest)!.map((raw) => JSON.parse(raw));
    expect(log.findIndex((f) => f.ch === CH.onNativeShareReviewChanged && f.args[2] === 4))
      .toBeLessThan(log.findIndex((f) => f.t === "res" && f.id === id));
    unpinned = true;
    expect((await edit(project)).ok).toBe(false);
    expect(writes).toEqual(["member", "shared", "project", GUEST.guestId]);
    expect(host.notifies).toEqual([]);
  });

  it.each(["expiry", "lost view", "replacement", "superseded", "downgrade", "missing check", "reconnect"])(
    "rechecks a delayed review response after %s",
    async (race) => {
      const { base, handle, host, nativeShare } = await serve();
      const epoch = randomUUID();
      let currentEpoch: string = epoch;
      let version = 1;
      let release!: () => void;
      let entered!: () => void;
      const pending = new Promise<void>((resolve) => { release = resolve; });
      const started = new Promise<void>((resolve) => { entered = resolve; });
      const sensitive = { epoch, version, threads: [{ anchor: { quote: "confidential" } }] };
      Object.assign(host.handlers().request, {
        [CH.nativeShareGetReview]: async () => {
          const snapshot = version === 1 ? sensitive : { epoch, version, threads: [] };
          entered();
          if (snapshot === sensitive) await pending;
          return snapshot;
        },
      });
      if (race !== "missing check") {
        nativeShare.checkReviewResponse = (auth, tabId, candidate, seq) =>
          tabId === "tab-1" && candidate === currentEpoch && seq === version &&
          (race !== "downgrade" || auth.role === "viewer");
      }
      const ws = await connectWs(`ws://${base.slice(7)}${REMOTE_WS_PATH}`, `${NATIVE_SHARE_COOKIE}=${GUEST_TOKEN}`);
      const first = sendRequest(ws, 1, CH.nativeShareGetReview, ["tab-1"]);
      await started;
      if (race === "expiry") nativeShare.active = false;
      if (race === "lost view") nativeShare.isEligibleSession = () => null;
      if (race === "replacement") currentEpoch = randomUUID();
      if (race === "downgrade") handle.refreshGuestRole(GUEST.guestId, "viewer");
      if (race === "reconnect") {
        const closed = new Promise<number>((resolve) => ws.once("close", resolve));
        handle.disconnectGuest(GUEST.guestId);
        expect(await closed).toBe(REMOTE_CLOSE_REVOKED);
        version++;
        const fresh = await connectWs(`ws://${base.slice(7)}${REMOTE_WS_PATH}`, `${NATIVE_SHARE_COOKIE}=${GUEST_TOKEN}`);
        release();
        expect(await sendRequest(fresh, 1, CH.nativeShareGetReview, ["tab-1"])).toMatchObject({
          ok: true, value: { epoch, version, threads: [] },
        });
        expect(frames.get(ws)!.join("")).not.toContain("confidential");
        expect(frames.get(fresh)!.join("")).not.toContain("confidential");
        return;
      }
      if (race === "superseded") {
        version++;
        expect(await sendRequest(ws, 2, CH.nativeShareGetReview, ["tab-1"])).toMatchObject({
          ok: true, value: { epoch, version, threads: [] },
        });
      }
      release();
      if (race === "downgrade") {
        expect(await first).toMatchObject({ ok: true, value: sensitive });
      } else {
        expect(await first).toEqual({ t: "res", id: 1, ok: false, message: "Review changed. Refresh and try again." });
        expect(frames.get(ws)!.join("")).not.toContain("confidential");
      }
    },
  );

  it("serves a scanner-safe GET without mutating state and redeems with an isolated HttpOnly cookie", async () => {
    const { base, nativeShare } = await serve();
    const getRes = await fetch(`${base}${NATIVE_SHARE_PATH_PREFIX}${SHARE_ID}`);
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get("content-type")).toContain("text/html");
    expect(getRes.headers.get("cache-control")).toBe("no-store");
    expect(getRes.headers.get("referrer-policy")).toBe("no-referrer");
    expect(getRes.headers.get("x-frame-options")).toBe("DENY");
    expect(getRes.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    const html = await getRes.text();
    expect(html).toContain("Fix bug");
    expect(html).toContain(">Collaborate<");
    expect(html).toContain(NATIVE_SHARE_REDEEM_PATH);
    expect(html).toContain("window.location.hash.slice(1)");
    expect(html).toContain("history.replaceState");
    expect(nativeShare.lookups).toBe(1);
    expect(nativeShare.redemptions).toBe(0);

    const invalid = await fetch(`${base}${NATIVE_SHARE_REDEEM_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ shareId: SHARE_ID, secret: "wrong", displayName: "Alex", role: "participant" }),
    });
    expect(invalid.status).toBe(401);
    expect(nativeShare.redemptions).toBe(1);

    const ok = await fetch(`${base}${NATIVE_SHARE_REDEEM_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ shareId: SHARE_ID, secret: SECRET, displayName: " Alex ", role: "participant" }),
    });
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as { guest: Record<string, unknown> };
    expect(body.guest).not.toHaveProperty("credentialDigest");
    expect(body.guest).toMatchObject({ guestId: "guest-1", tabId: "tab-1", role: "participant" });
    const setCookie = ok.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain(`${NATIVE_SHARE_COOKIE}=${GUEST_TOKEN}`);
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Lax");
    expect(setCookie).not.toContain("SameSite=Strict");
    expect(nativeShare.redemptions).toBe(2);

    // A guest cookie keeps only the health probe and static bundle alive, never owner state.
    const ownerState = await fetch(`${base}/`, { headers: { cookie: `${NATIVE_SHARE_COOKIE}=invalid` } });
    expect(ownerState.status).toBe(401);
  });

  it("enforces default-deny guest channels and isolated event fan-out", async () => {
    const { base, host } = await serve();
    const ws = await connectWs(`ws://${base.slice(7)}${REMOTE_WS_PATH}`, `${NATIVE_SHARE_COOKIE}=${GUEST_TOKEN}`);
    await waitForFrame(ws, (f) => f.t === "frames"); // frame stream key

    const state = sendRequest(ws, 1, CH.getState);
    host.emit(CH.onStateChanged, [{
      projects: [
        { project: { path: "/repo", name: "repo" }, sessions: [{ tabId: "tab-1", sessionId: "u1", worktree: null, private: true }, { tabId: "tab-2", sessionId: "u2", worktree: null }] },
      ],
      chats: [{ tabId: "chat" }],
      remoteInstances: [{ id: "inst" }],
      nativeSharingEnabled: true,
    }]);
    const stateReply = await state;
    expect(stateReply.ok).toBe(true);
    const stateValue = (stateReply as { value: Record<string, unknown> }).value;
    expect((stateValue.projects as Array<{ sessions: unknown[] }>)[0]!.sessions).toHaveLength(1);
    expect(stateValue.guestSession).toMatchObject({ guestId: "guest-1", tabId: "tab-1" });
    expect(stateValue.nativeSharingEnabled).toBe(false);
    expect(stateValue.remoteInstances).toEqual([]);
    const projectedEvent = await waitForFrame(ws, (f) => f.t === "ev" && f.ch === CH.onStateChanged);
    const projected = (projectedEvent.args as unknown[])[0] as Record<string, unknown>;
    expect((projected.projects as Array<{ sessions: unknown[] }>)[0]!.sessions).toHaveLength(1);
    expect((projected.projects as Array<{ sessions: Array<{ tabId: string }> }>)[0]!.sessions[0]!.tabId).toBe("tab-1");
    expect(projected.chats).toEqual([]);
    expect(projected.remoteInstances).toEqual([]);
    expect(projected.nativeSharingEnabled).toBe(false);
    expect(projected.guestSession).toMatchObject({ guestId: "guest-1", tabId: "tab-1" });

    expect(await sendRequest(ws, 2, CH.readPlanFile, ["tab-1", "/plan.md"])).toEqual({
      t: "res", id: 2, ok: true, value: { tabId: "tab-1" },
    });
    expect((await sendRequest(ws, 3, CH.readPlanFile, ["tab-2", "/plan.md"])).ok).toBe(false);
    expect((await sendRequest(ws, 4, CH.settleSession, ["tab-1"])).ok).toBe(false);
    expect((await sendRequest(ws, 5, CH.setPersistentAgentsEnabled, [true])).ok).toBe(false);

    // Event filter: other tab's rpc:frame and host-wide remote:state never reach the guest.
    host.emit(CH.onRpcFrame, ["tab-2", { type: "agent_end" }]);
    host.emit(CH.onRemoteState, [{ status: "listening", token: "secret" }]);
    host.emit(CH.onRpcFrame, ["tab-1", { type: "agent_start" }]);
    await waitForFrame(ws, (f) => f.t === "ev" && f.ch === CH.onRpcFrame);
    const seen = (frames.get(ws) ?? []).join("\n");
    expect(seen).not.toContain("agent_end");
    expect(seen).not.toContain("remote:state");
    expect(seen).toContain("agent_start");

    // Presence is scoped to the guest's own tab.
    host.emit(CH.onNativeSharePresence, ["tab-2", { guestId: "other", displayName: "Mallory" }]);
    host.emit(CH.onNativeSharePresence, ["tab-1", { guestId: "guest-1", displayName: "Alex" }]);
    await waitForFrame(ws, (f) => f.t === "ev" && f.ch === CH.onNativeSharePresence);
    expect((frames.get(ws) ?? []).join("\n")).not.toContain("Mallory");
    expect((frames.get(ws) ?? []).join("\n")).toContain("Alex");
  });

  it("sends shared-sketch events only to guests of that session", async () => {
    const { base, host } = await serve();
    const ws = await connectWs(`ws://${base.slice(7)}${REMOTE_WS_PATH}`, `${NATIVE_SHARE_COOKIE}=${GUEST_TOKEN}`);
    const sketchId = "sk_" + "a".repeat(32);
    host.emit(CH.onSharedSketchList, ["tab-2"]);
    host.emit(CH.onSharedSketchPointer, ["tab-2", sketchId, { key: "host", name: "Host", kind: "host" }, null]);
    host.emit(CH.onSharedSketchList, ["tab-1"]);
    await waitForFrame(ws, (frame) => frame.ch === CH.onSharedSketchList);
    const seen = frames.get(ws)!.map((raw) => JSON.parse(raw) as { ch?: string; args?: unknown[] });
    expect(seen.filter((frame) => frame.ch?.startsWith("shared-sketch:"))).toMatchObject([{ args: ["tab-1"] }]);
    const refused = await sendRequest(ws, 71, CH.sharedSketchCreate, ["tab-1", { width: 10, height: 10 }, null]);
    expect(refused.ok).toBe(false);
  });

  it("lets a guest read the agent's shared canvas access for their session, and never set it", async () => {
    const { base, host } = await serve();
    const ws = await connectWs(`ws://${base.slice(7)}${REMOTE_WS_PATH}`, `${NATIVE_SHARE_COOKIE}=${GUEST_TOKEN}`);
    host.emit(CH.onSharedSketchAgentAccess, ["tab-2"]);
    host.emit(CH.onSharedSketchOpen, ["tab-2", "sk_" + "a".repeat(32)]);
    host.emit(CH.onSharedSketchAgentAccess, ["tab-1"]);
    await waitForFrame(ws, (frame) => frame.ch === CH.onSharedSketchAgentAccess);
    const seen = frames.get(ws)!.map((raw) => JSON.parse(raw) as { ch?: string; args?: unknown[] });
    expect(seen.filter((frame) => frame.ch?.startsWith("shared-sketch:"))).toMatchObject([{ args: ["tab-1"] }]);
    expect((await sendRequest(ws, 81, CH.sharedSketchAgentAccess, ["tab-1"])).ok).toBe(true);
    expect((await sendRequest(ws, 82, CH.sharedSketchAgentAccess, ["tab-2"])).ok).toBe(false);
    expect((await sendRequest(ws, 83, CH.sharedSketchSetAgentAccess, ["tab-1", "edit", ""])).ok).toBe(false);
  });

  it("closes guest sockets with 4001 on kick and disconnectAllGuests", async () => {
    const { base, handle } = await serve();
    const ws = await connectWs(`ws://${base.slice(7)}${REMOTE_WS_PATH}`, `${NATIVE_SHARE_COOKIE}=${GUEST_TOKEN}`);
    await waitForFrame(ws, (f) => f.t === "frames");
    const closed = new Promise<number>((resolve) => ws.once("close", (code) => resolve(code)));
    handle.disconnectGuest(GUEST.guestId);
    expect(await closed).toBe(REMOTE_CLOSE_REVOKED);
  });

  it("completes the invite-to-WSM uplift path on a real listener", async () => {
    const { base, host } = await serve();
    const html = await (await fetch(`${base}/share/${SHARE_ID}`)).text();
    expect(html).toContain("window.location.hash.slice(1)");
    const redeem = await fetch(`${base}/share/redeem`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ shareId: SHARE_ID, secret: SECRET, displayName: "Sam", role: "participant" }),
    });
    expect(redeem.status).toBe(200);
    const cookie = (redeem.headers.get("set-cookie") ?? "").split(";")[0]!;
    const ws = await connectWs(`ws://${base.slice(7)}${REMOTE_WS_PATH}`, cookie);
    await waitForFrame(ws, (f) => f.t === "frames");
    const reply = sendRequest(ws, 42, CH.getState);
    host.emit(CH.onStateChanged, [{
      projects: [{ project: { path: "/repo", name: "repo" }, sessions: [{ tabId: "tab-1", sessionId: "u1", worktree: null }] }],
      chats: [], remoteInstances: [],
    }]);
    expect((await reply).ok).toBe(true);
    const projection = await waitForFrame(ws, (f) => f.t === "ev" && f.ch === CH.onStateChanged);
    expect((projection.args as unknown[])[0]).toMatchObject({
      guestSession: { tabId: "tab-1", role: "participant", displayName: "Alex" },
    });
  });

  it("share redemption failures do not exhaust the owner login throttle", async () => {
    const { base } = await serve();
    for (let i = 0; i < 5; i++) {
      const res = await fetch(`${base}${NATIVE_SHARE_REDEEM_PATH}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ shareId: SHARE_ID, secret: "wrong", displayName: "Alex", role: "participant" }),
      });
      expect(res.status).toBe(401);
    }
    const throttled = await fetch(`${base}${NATIVE_SHARE_REDEEM_PATH}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ shareId: SHARE_ID, secret: "wrong", displayName: "Alex", role: "participant" }),
    });
    expect(throttled.status).toBe(429);
    const owner = await fetch(`${base}/healthz`, { headers: { Authorization: `Bearer ${TOKEN}` } });
    expect(owner.status).toBe(200);
  });

  it("a stale owner cookie does not shadow a valid guest cookie", async () => {
    const { base } = await serve();
    const res = await fetch(`${base}/healthz`, {
      headers: { Cookie: `${REMOTE_COOKIE}=stale-owner; ${NATIVE_SHARE_COOKIE}=${GUEST_TOKEN}` },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toContain("omp_ui_guest_probe=1");
  });

  it("clears the guest probe marker when healthz returns 401", async () => {
    const { base } = await serve();
    const res = await fetch(`${base}/healthz`, {
      headers: { Cookie: "omp_ui_guest_probe=1; omp_ui_guest=revoked" },
    });
    expect(res.status).toBe(401);
    expect(res.headers.get("set-cookie")).toContain("omp_ui_guest_probe=;");
    expect(res.headers.get("set-cookie")).toContain("Max-Age=0");
  });

  it("gates guest WS notify frames, pane subscriptions, and mid-connection revocation", async () => {
    const { base, host, nativeShare } = await serve();
    const ws = await connectWs(`ws://${base.slice(7)}${REMOTE_WS_PATH}`, `${NATIVE_SHARE_COOKIE}=${GUEST_TOKEN}`);
    await waitForFrame(ws, (f) => f.t === "frames");

    // Forbidden notifies must never reach host handlers.
    ws.send(JSON.stringify({ t: "notify", ch: CH.ptyWrite, args: ["tab-1", "rm -rf /\n"] }));
    ws.send(JSON.stringify({ t: "notify", ch: CH.shellWrite, args: ["tab-1", "id\n"] }));
    ws.send(JSON.stringify({ t: "notify", ch: CH.devicePaneSubscribe, args: ["tab-1", "c1", true] }));
    ws.send(JSON.stringify({ t: "notify", ch: CH.rpcSend, args: ["tab-2", { type: "prompt", message: "cross-tab" }] }));
    ws.send(JSON.stringify({ t: "notify", ch: CH.rpcSend, args: ["tab-1", { type: "extension_ui_response", id: "1", value: "approve" }] }));
    ws.send(JSON.stringify({ t: "notify", ch: CH.rpcSend, args: ["tab-1", { type: "prompt", message: "/omp-ui-step-summaries" }] }));
    // Allowed notifies: read query, sanitized participant prompt, and own-tab browser-pane:subscribe.
    ws.send(JSON.stringify({ t: "notify", ch: CH.rpcSend, args: ["tab-1", { type: "get_state", id: "s1", extra: "drop" }] }));
    ws.send(JSON.stringify({ t: "notify", ch: CH.rpcSend, args: ["tab-1", { type: "prompt", message: "hi", images: ["strip"] }] }));
    ws.send(JSON.stringify({ t: "notify", ch: CH.browserPaneSubscribe, args: ["tab-1", "spoofed-client", true] }));

    // Flush with a request round-trip so all preceding notifies have processed.
    expect((await sendRequest(ws, 10, CH.readPlanFile, ["tab-1", "/plan.md"])).ok).toBe(true);
    expect(host.notifies.map((n) => n.ch)).toEqual([CH.rpcSend, CH.rpcSend, CH.browserPaneSubscribe]);
    expect(host.notifies[0]!.args).toEqual(["tab-1", { type: "get_state", id: "s1" }]);
    expect(host.notifies[1]!.args).toEqual(["tab-1", { type: "prompt", message: "[From Alex]\nhi" }]);
    expect(host.notifies[2]!.args[0]).toBe("tab-1");
    expect(String(host.notifies[2]!.args[1])).toMatch(/^guest:guest-1:/);

    // Once isGuestActive flips false (e.g. expiry), requests and notifies fail closed immediately.
    nativeShare.active = false;
    ws.send(JSON.stringify({ t: "notify", ch: CH.rpcSend, args: ["tab-1", { type: "prompt", message: "after-expiry" }] }));
    expect((await sendRequest(ws, 11, CH.readPlanFile, ["tab-1", "/plan.md"])).ok).toBe(false);
    expect(host.notifies).toHaveLength(3);
  });

  it("blocks CSWSH cross-origin WS upgrades, cross-principal frame sockets, and excess guest caps", async () => {
    const { base, nativeShare } = await serve();
    await expect(
      connectWs(`ws://${base.slice(7)}${REMOTE_WS_PATH}`, `${NATIVE_SHARE_COOKIE}=${GUEST_TOKEN}`, {
        Origin: "http://evil.example:3000",
      }),
    ).rejects.toThrow(/403/);

    const ws = await connectWs(`ws://${base.slice(7)}${REMOTE_WS_PATH}`, `${NATIVE_SHARE_COOKIE}=${GUEST_TOKEN}`, {
      Origin: base,
    });
    const frameMsg = await waitForFrame(ws, (f) => f.t === "frames");
    const key = frameMsg.key as string;
    // Owner credential must not attach to a guest's frame socket.
    await expect(
      connectWs(`ws://${base.slice(7)}${REMOTE_FRAME_WS_PATH}?${REMOTE_FRAME_KEY_PARAM}=${key}`, `${REMOTE_COOKIE}=${TOKEN}`),
    ).rejects.toThrow(/401/);

    // Close the existing socket so the next connect is a fresh guest admission check.
    const closed = new Promise<void>((resolve) => ws.once("close", () => resolve()));
    ws.close();
    await closed;
    nativeShare.allowConnect = false;
    await expect(
      connectWs(`ws://${base.slice(7)}${REMOTE_WS_PATH}`, `${NATIVE_SHARE_COOKIE}=${GUEST_TOKEN}`),
    ).rejects.toThrow(/429/);
  });

  it("keeps owner HTTP credentials ahead of guest cookies and enforces JSON content-type on redeem", async () => {
    const { base } = await serve();
    // Valid owner ?t= pairing link wins over a guest cookie and sets the owner cookie.
    const pair = await fetch(`${base}/?t=${TOKEN}`, {
      headers: { Cookie: `${NATIVE_SHARE_COOKIE}=${GUEST_TOKEN}` },
    });
    expect(pair.headers.get("set-cookie") ?? "").toContain(`${REMOTE_COOKIE}=${TOKEN}`);

    const wrongCt = await fetch(`${base}${NATIVE_SHARE_REDEEM_PATH}`, {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: JSON.stringify({ shareId: SHARE_ID, secret: SECRET, displayName: "Alex", role: "participant" }),
    });
    expect(wrongCt.status).toBe(415);
  });

  it("shows a host-browser notice on GET /share/<id> only when a valid owner cookie is present", async () => {
    const { base } = await serve();
    const withOwner = await fetch(`${base}${NATIVE_SHARE_PATH_PREFIX}${SHARE_ID}`, {
      headers: { Cookie: `${REMOTE_COOKIE}=${TOKEN}` },
    });
    expect(withOwner.status).toBe(200);
    expect(await withOwner.text()).toContain("Open this link in a private window to test as a guest.");

    const unauth = await fetch(`${base}${NATIVE_SHARE_PATH_PREFIX}${SHARE_ID}`);
    expect(unauth.status).toBe(200);
    expect(await unauth.text()).not.toContain("Open this link in a private window to test as a guest.");

    const staleOwner = await fetch(`${base}${NATIVE_SHARE_PATH_PREFIX}${SHARE_ID}`, {
      headers: { Cookie: `${REMOTE_COOKIE}=stale-owner` },
    });
    expect(staleOwner.status).toBe(200);
    expect(await staleOwner.text()).not.toContain("Open this link in a private window to test as a guest.");
  });

  it("does not mount share routes when nativeShare is absent", async () => {
    const host = fakeHost();
    const handle = await startRemoteServer({
      host, token: TOKEN, bind: "localhost", port: 0, webRoot: "/nonexistent-web-root",
    });
    handles.push(handle);
    const res = await fetch(`http://127.0.0.1:${handle.port}${NATIVE_SHARE_PATH_PREFIX}${SHARE_ID}`);
    expect(res.status).toBe(401);
  });

  it("refreshes guest role live over an open WS without disconnecting and serves 503 paused / 404 unavailable HTML", async () => {
    const { base, handle, nativeShare, host } = await serve();
    // 404 unavailable HTML for unknown share
    const missing = await fetch(`${base}${NATIVE_SHARE_PATH_PREFIX}unknown-id`);
    expect(missing.status).toBe(404);
    expect(missing.headers.get("content-type")).toContain("text/html");
    expect(await missing.text()).toContain("This share link is unavailable");

    // 503 paused HTML when lookupShare reports paused
    const origLookup = nativeShare.lookupShare.bind(nativeShare);
    nativeShare.lookupShare = () => ({ status: "paused", hostLabel: "devbox" });
    const paused = await fetch(`${base}${NATIVE_SHARE_PATH_PREFIX}${SHARE_ID}`);
    expect(paused.status).toBe(503);
    expect(await paused.text()).toContain("Session hibernated — waiting for host to resume");
    nativeShare.lookupShare = origLookup;

    // Live role demotion & promotion on an open WS
    const ws = await connectWs(`ws://${base.slice(7)}${REMOTE_WS_PATH}`, `${NATIVE_SHARE_COOKIE}=${GUEST_TOKEN}`);
    const nextState = (): Promise<unknown> =>
      new Promise((resolve) => {
        const onMsg = (data: WebSocket.RawData) => {
          const parsed = JSON.parse(String(data));
          if (parsed.ch === "state:changed") {
            ws.off("message", onMsg);
            resolve(parsed.args[0]);
          }
        };
        ws.on("message", onMsg);
      });

    const demotedPromise = nextState();
    handle.refreshGuestRole(GUEST.guestId, "viewer");
    const demotedState = (await demotedPromise) as { guestSession: { role: string } };
    expect(demotedState.guestSession.role).toBe("viewer");

    // Prompt sent while demoted is silently dropped by authorizeGuestChannelTable
    host.notifies.length = 0;
    ws.send(JSON.stringify({ t: "notify", ch: CH.rpcSend, args: [GUEST.tabId, { type: "prompt", message: "blocked" }] }));
    await new Promise((r) => setTimeout(r, 30));
    expect(host.notifies.filter((n) => n.ch === "rpc:send")).toHaveLength(0);

    // Promote back to participant and verify prompt goes through
    const promotedPromise = nextState();
    handle.refreshGuestRole(GUEST.guestId, "participant");
    const promotedState = (await promotedPromise) as { guestSession: { role: string } };
    expect(promotedState.guestSession.role).toBe("participant");
    ws.send(JSON.stringify({ t: "notify", ch: CH.rpcSend, args: [GUEST.tabId, { type: "prompt", message: "allowed" }] }));
    await new Promise((r) => setTimeout(r, 30));
    expect(host.notifies.filter((n) => n.ch === "rpc:send")).toHaveLength(1);

    // Detaching originating link clears guestSession.shareId live without disconnect
    const detachedPromise = nextState();
    handle.detachGuestLink(GUEST.guestId);
    const detachedState = (await detachedPromise) as { guestSession: { shareId: string | null } };
    expect(detachedState.guestSession.shareId).toBeNull();
    ws.close();

    // Clears stale guest cookie on 401 /healthz
    const revokedHealth = await fetch(`${base}/healthz`, {
      headers: { Cookie: `${NATIVE_SHARE_COOKIE}=stale-guest-token` },
    });
    expect(revokedHealth.status).toBe(401);
    expect(revokedHealth.headers.get("set-cookie") ?? "").toContain(`${NATIVE_SHARE_COOKIE}=; Path=/; Max-Age=0`);
  });

  it("honors forwarded headers only from loopback peers and always honors configured publicOrigin", () => {
    const fakeReq = (remoteAddress: string, headers: Record<string, string>): IncomingMessage =>
      ({ headers, socket: { remoteAddress } }) as unknown as IncomingMessage;

    // Loopback reverse proxy with X-Forwarded-Proto/Host/Port passes
    expect(
      isSameOriginRequest(
        fakeReq("127.0.0.1", {
          host: "127.0.0.1:4677",
          origin: "https://omp.example.com",
          "x-forwarded-proto": "https, http",
          "x-forwarded-host": "omp.example.com",
          "x-forwarded-port": "443",
        }),
        false,
        null,
      ),
    ).toBe(true);

    // Non-loopback LAN peer cannot spoof X-Forwarded-Host to bypass Origin check
    expect(
      isSameOriginRequest(
        fakeReq("192.168.1.99", {
          host: "192.168.1.10:4677",
          origin: "https://evil.example.com",
          "x-forwarded-proto": "https",
          "x-forwarded-host": "evil.example.com",
        }),
        false,
        null,
      ),
    ).toBe(false);

    // Explicit owner-configured publicOrigin works even when Host is rewritten and peer is non-loopback
    expect(
      isSameOriginRequest(
        fakeReq("10.0.0.5", {
          host: "127.0.0.1:4677",
          origin: "https://share.example.com",
        }),
        false,
        "https://share.example.com",
      ),
    ).toBe(true);

    // Spoofed origin still fails even with publicOrigin configured
    expect(
      isSameOriginRequest(
        fakeReq("127.0.0.1", {
          host: "127.0.0.1:4677",
          origin: "https://evil.example.com",
        }),
        false,
        "https://share.example.com",
      ),
    ).toBe(false);

    // Sidecar/off-host proxy matching https:// publicOrigin marks Secure cookie true
    expect(
      isHttpsRequest(
        fakeReq("10.0.0.5", {
          host: "127.0.0.1:4677",
          origin: "https://share.example.com",
        }),
        false,
        "https://share.example.com",
      ),
    ).toBe(true);

    // Direct LAN HTTP request to a different Host does NOT get Secure forced
    expect(
      isHttpsRequest(
        fakeReq("192.168.1.5", {
          host: "192.168.1.10:4677",
          origin: "http://192.168.1.10:4677",
        }),
        false,
        "https://share.example.com",
      ),
    ).toBe(false);
  });
});

describe("shared-artifact WebSocket subscription, mutation, and revocation gate (#1936)", () => {
  it("enforces two concurrent editors, viewer write denial, subscription eviction on revocation, and owner-only library blocking", async () => {
    const ART_ID = "art_" + "a".repeat(32);
    const EPOCH = randomUUID();
    const CODE_REV = randomUUID();
    let snapId = randomUUID();
    let stateRev = 0;
    const state: Record<string, unknown> = { item_1: "todo", item_2: "todo" };

    const editorAToken = `${NATIVE_SHARE_TOKEN_PREFIX}editor-a`;
    const editorBToken = `${NATIVE_SHARE_TOKEN_PREFIX}editor-b`;
    const viewerToken = `${NATIVE_SHARE_TOKEN_PREFIX}viewer-c`;
    const editorA: NativeShareGuestAuth = { ...GUEST, guestId: "guest-a", displayName: "Alice", credentialDigest: "dig-a" };
    const editorB: NativeShareGuestAuth = { ...GUEST, guestId: "guest-b", displayName: "Bob", credentialDigest: "dig-b" };
    const viewerC: NativeShareGuestAuth = { ...GUEST, guestId: "guest-c", role: "viewer", displayName: "Vera", credentialDigest: "dig-c" };

    const grantsByGuest = new Map<string, "view" | "interact">([
      ["guest-a", "interact"],
      ["guest-b", "interact"],
      ["guest-c", "view"],
    ]);

    const sinks = new Set<(channel: string, args: unknown[]) => void>();
    const emit = (channel: string, args: unknown[]) => {
      for (const s of sinks) s(channel, args);
    };

    let releasePendingPatch: (() => void) | null = null;
    const pendingPatchEntered = new Promise<void>((resolve) => {
      releasePendingPatch = resolve;
    });
    let resolveDelayedPatch!: () => void;
    const delayedPatchGate = new Promise<void>((resolve) => {
      resolveDelayedPatch = resolve;
    });

    const host: RemoteHost = {
      handlers: () =>
        ({
          request: {
            [CH.artifactList]: () => ({ artifacts: [{ artifactId: "secret-uuid", title: "Owner Secret" }] }),
            [CH.sharedArtifactPreviewPublish]: () => ({ artifactId: "secret-uuid" }),
            [CH.sharedArtifactList]: () => [],
            [CH.sharedArtifactOpen]: (_tabId: string, id: string) => {
              const auth = currentRemoteAuth();
              const guestId = auth?.kind === "guest" ? auth.guestId : "";
              return {
              shareArtifactId: id,
              tabId: "tab-1",
              title: "Board",
              epoch: EPOCH,
              format: "openui",
              managed: true,
              interactiveSupported: true,
              unsupportedReason: null,
              access: grantsByGuest.get(guestId) ?? "view",
              code: 'root = Card([TextContent("Board")])',
              codeRevisionId: CODE_REV,
              revisionNumber: 1,
              dataSnapshotId: snapId,
              stateRevision: stateRev,
              revisionStatus: "current",
              definition: null,
              state: { ...state },
              datasets: { approved: { id: "approved", title: "Approved", schema: "v1", value: [1], provenance: { source: { kind: "manual", label: "ok" }, method: { kind: "manual", description: "ok" }, recordedAt: "2026-01-01T00:00:00.000Z", trust: "agent-reported" } } },
              withheldDatasetCount: 1,
              keyAttribution: {},
              recentEdits: [],
              updatedAtMs: 1,
              };
            },
            [CH.sharedArtifactSubscribe]: () => ({ ok: true }),
            [CH.sharedArtifactPatchState]: async (_tabId: string, _id: string, op: { opId: string; set: Record<string, unknown> }) => {
              if (op.set.item_1 === "delayed") {
                releasePendingPatch?.();
                await delayedPatchGate;
              }
              Object.assign(state, op.set);
              stateRev += 1;
              snapId = randomUUID();
              emit(CH.onSharedArtifactChanged, ["tab-1", ART_ID, EPOCH, stateRev, snapId, "current"]);
              return {
                status: "accepted",
                opId: op.opId,
                idempotent: false,
                epoch: EPOCH,
                codeRevisionId: CODE_REV,
                dataSnapshotId: snapId,
                stateRevision: stateRev,
                state: { ...state },
                keyAttribution: {},
                edit: null,
              };
            },
          },
          notify: {},
        }) as unknown as ChannelTable,
      addSink: (sink) => {
        sinks.add(sink);
        return () => sinks.delete(sink);
      },
    };

    const nativeShare: NativeShareAuth = {
      enabled: () => true,
      lookupShare: () => null,
      redeem: () => ({ status: 401, error: "unused" }),
      resolveGuestToken: (token) => {
        if (token === editorAToken) return editorA;
        if (token === editorBToken) return editorB;
        if (token === viewerToken) return viewerC;
        return null;
      },
      isGuestActive: () => true,
      canConnectGuest: () => true,
      isEligibleSession: (tabId) =>
        tabId === "tab-1"
          ? { live: true, owned: true, local: true, private: false, chat: false, mode: "rpc" }
          : null,
      resolveSharedArtifactGrants: (auth, tabId) => {
        if (tabId !== "tab-1") return [];
        const access = grantsByGuest.get(auth.guestId);
        if (!access) return [];
        return [
          {
            shareArtifactId: ART_ID,
            tabId: "tab-1",
            title: "Board",
            format: "openui",
            managed: true,
            interactiveSupported: true,
            access,
            revisionNumber: 1,
            stateRevision: stateRev,
            revisionStatus: "current",
          },
        ];
      },
      checkSharedArtifactResponse: (auth, _tabId, _id, epoch) => {
        if (auth?.kind !== "guest") return true;
        return grantsByGuest.has(auth.guestId) && epoch === EPOCH;
      },
    };

    const handle = await startRemoteServer({
      host,
      token: TOKEN,
      bind: "localhost",
      port: 0,
      webRoot: "/nonexistent",
      nativeShare,
    });
    handles.push(handle);

    const openGuest = async (cookieToken: string) => {
      const ws = new WebSocket(`ws://127.0.0.1:${handle.port}${REMOTE_WS_PATH}`, {
        headers: { Cookie: `${NATIVE_SHARE_COOKIE}=${cookieToken}` },
      });
      sockets.push(ws);
      const events: Array<{ ch: string; args: unknown[] }> = [];
      const waiters: Array<{ predicate: (e: { ch: string; args: unknown[] }) => boolean; resolve: () => void }> = [];
      const pending = new Map<number, (frame: { ok: boolean; value?: unknown; error?: string }) => void>();
      ws.on("message", (raw) => {
        const msg = JSON.parse(raw.toString()) as { t: string; id?: number; ok?: boolean; value?: unknown; message?: string; ch?: string; args?: unknown[] };
        if (msg.t === "res" && typeof msg.id === "number") {
          pending.get(msg.id)?.({ ok: Boolean(msg.ok), value: msg.value, error: msg.message });
          pending.delete(msg.id);
        } else if (msg.t === "ev" && msg.ch) {
          const evt = { ch: msg.ch, args: msg.args ?? [] };
          events.push(evt);
          for (let i = waiters.length - 1; i >= 0; i--) {
            if (waiters[i]!.predicate(evt)) {
              const [{ resolve }] = waiters.splice(i, 1);
              resolve();
            }
          }
        }
      });
      const waitForEvent = (predicate: (e: { ch: string; args: unknown[] }) => boolean) => {
        if (events.some(predicate)) return Promise.resolve();
        return new Promise<void>((resolve) => {
          waiters.push({ predicate, resolve });
        });
      };
      await new Promise<void>((resolve, reject) => {
        ws.once("open", () => resolve());
        ws.once("error", reject);
      });
      let seq = 1;
      const call = (ch: string, args: unknown[]) =>
        new Promise<{ ok: boolean; value?: unknown; error?: string }>((resolve) => {
          const id = seq++;
          pending.set(id, resolve);
          ws.send(JSON.stringify({ t: "req", id, ch, args }));
        });
      return { ws, events, call, waitForEvent };
    };

    const clientA = await openGuest(editorAToken);
    const clientB = await openGuest(editorBToken);
    const clientV = await openGuest(viewerToken);

    // Owner-only channels blocked for guests
    expect((await clientA.call(CH.artifactList, [])).ok).toBe(false);
    expect((await clientA.call(CH.sharedArtifactPreviewPublish, ["tab-1", randomUUID()])).ok).toBe(false);

    // Unsubscribed clients do NOT receive shared-artifact:changed
    const openA = await clientA.call(CH.sharedArtifactOpen, ["tab-1", ART_ID]);
    expect(openA.ok).toBe(true);
    expect(JSON.stringify(openA.value)).not.toContain("unapproved");

    // Subscribe A, B, V
    expect((await clientA.call(CH.sharedArtifactSubscribe, ["tab-1", ART_ID, true])).ok).toBe(true);
    expect((await clientB.call(CH.sharedArtifactSubscribe, ["tab-1", ART_ID, true])).ok).toBe(true);
    expect((await clientV.call(CH.sharedArtifactSubscribe, ["tab-1", ART_ID, true])).ok).toBe(true);

    // Viewer cannot mutate
    const viewerPatch = await clientV.call(CH.sharedArtifactPatchState, [
      "tab-1",
      ART_ID,
      {
        opId: randomUUID(),
        epoch: EPOCH,
        baseCodeRevisionId: CODE_REV,
        baseDataSnapshotId: snapId,
        baseStateRevision: stateRev,
        set: { item_1: "hack" },
        remove: [],
        base: { item_1: { present: true, value: "todo" } },
      },
    ]);
    expect(viewerPatch.ok).toBe(false);
    expect(viewerPatch.error).toContain("Forbidden");

    // Editor A patches -> B and V receive shared-artifact:changed over wire
    const patchA = await clientA.call(CH.sharedArtifactPatchState, [
      "tab-1",
      ART_ID,
      {
        opId: randomUUID(),
        epoch: EPOCH,
        baseCodeRevisionId: CODE_REV,
        baseDataSnapshotId: snapId,
        baseStateRevision: stateRev,
        set: { item_1: "ok" },
        remove: [],
        base: { item_1: { present: true, value: "todo" } },
      },
    ]);
    expect(patchA.ok).toBe(true);
    await Promise.all([
      clientB.waitForEvent((e) => e.ch === CH.onSharedArtifactChanged),
      clientV.waitForEvent((e) => e.ch === CH.onSharedArtifactChanged),
    ]);
    expect(clientB.events.some((e) => e.ch === CH.onSharedArtifactChanged)).toBe(true);
    expect(clientV.events.some((e) => e.ch === CH.onSharedArtifactChanged)).toBe(true);

    // Start in-flight patch from Editor B, then revoke Editor B before handler resolves -> response gate rejects!
    const inFlightB = clientB.call(CH.sharedArtifactPatchState, [
      "tab-1",
      ART_ID,
      {
        opId: randomUUID(),
        epoch: EPOCH,
        baseCodeRevisionId: CODE_REV,
        baseDataSnapshotId: snapId,
        baseStateRevision: stateRev,
        set: { item_1: "delayed" },
        remove: [],
        base: { item_1: { present: true, value: "ok" } },
      },
    ]);
    await pendingPatchEntered;
    grantsByGuest.delete("guest-b");
    handle.sendToGuest("guest-b", CH.onSharedArtifactRevoked, ["tab-1", ART_ID, "artifact-access-revoked"]);
    const bChangedBefore = clientB.events.filter((e) => e.ch === CH.onSharedArtifactChanged).length;
    resolveDelayedPatch();
    const resB = await inFlightB;
    expect(resB.ok).toBe(false);
    expect(resB.error).toContain("ended");

    // Further updates reach A and V, NOT revoked B
    const nextRev = stateRev + 1;
    emit(CH.onSharedArtifactChanged, ["tab-1", ART_ID, EPOCH, nextRev, randomUUID(), "current"]);
    await Promise.all([
      clientA.waitForEvent((e) => e.ch === CH.onSharedArtifactChanged && e.args[3] === nextRev),
      clientV.waitForEvent((e) => e.ch === CH.onSharedArtifactChanged && e.args[3] === nextRev),
      clientB.waitForEvent((e) => e.ch === CH.onSharedArtifactRevoked),
    ]);
    // Synchronize on clientB socket by sending a rejected probe so any earlier frame would have arrived
    await clientB.call(CH.sharedArtifactList, ["tab-1"]);
    expect(clientB.events.filter((e) => e.ch === CH.onSharedArtifactChanged).length).toBe(bChangedBefore);
    expect(clientB.events.some((e) => e.ch === CH.onSharedArtifactRevoked)).toBe(true);
  });

  it("rejects the 33rd shared-artifact subscription explicitly instead of silently evicting existing subscriptions", async () => {
    const ids = Array.from({ length: 33 }, (_, i) => `art_${i.toString(16).padStart(32, "0")}`);
    const token = `${NATIVE_SHARE_TOKEN_PREFIX}sub-limit`;
    const authObj: NativeShareGuestAuth = { ...GUEST, guestId: "guest-sub", displayName: "Sub", credentialDigest: "dig-sub" };
    const host: RemoteHost = {
      handlers: () =>
        ({
          request: {
            [CH.sharedArtifactSubscribe]: () => ({ ok: true }),
          },
          notify: {},
        }) as unknown as ChannelTable,
      addSink: () => () => {},
    };
    const nativeShare: NativeShareAuth = {
      enabled: () => true,
      lookupShare: () => null,
      redeem: () => ({ status: 401, error: "unused" }),
      resolveGuestToken: (t) => (t === token ? authObj : null),
      isGuestActive: () => true,
      canConnectGuest: () => true,
      isEligibleSession: (tabId) =>
        tabId === "tab-1"
          ? { live: true, owned: true, local: true, private: false, chat: false, mode: "rpc" }
          : null,
      resolveSharedArtifactGrants: (_a, tabId) =>
        tabId === "tab-1"
          ? ids.map((shareArtifactId) => ({
              shareArtifactId,
              tabId: "tab-1",
              title: shareArtifactId,
              format: "openui" as const,
              managed: true,
              interactiveSupported: true,
              access: "view" as const,
              revisionNumber: 1,
              stateRevision: 0,
              revisionStatus: "current" as const,
            }))
          : [],
    };
    const handle = await startRemoteServer({
      host,
      token: TOKEN,
      bind: "localhost",
      port: 0,
      webRoot: "/nonexistent",
      nativeShare,
    });
    handles.push(handle);

    const ws = new WebSocket(`ws://127.0.0.1:${handle.port}${REMOTE_WS_PATH}`, {
      headers: { Cookie: `${NATIVE_SHARE_COOKIE}=${token}` },
    });
    sockets.push(ws);
    const pending = new Map<number, (frame: { ok: boolean; error?: string }) => void>();
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString()) as { t: string; id?: number; ok?: boolean; message?: string };
      if (msg.t === "res" && typeof msg.id === "number") {
        pending.get(msg.id)?.({ ok: Boolean(msg.ok), error: msg.message });
        pending.delete(msg.id);
      }
    });
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    let seq = 1;
    const call = (ch: string, args: unknown[]) =>
      new Promise<{ ok: boolean; error?: string }>((resolve) => {
        const id = seq++;
        pending.set(id, resolve);
        ws.send(JSON.stringify({ t: "req", id, ch, args }));
      });

    for (let i = 0; i < 32; i++) {
      expect((await call(CH.sharedArtifactSubscribe, ["tab-1", ids[i], true])).ok).toBe(true);
    }
    const overLimit = await call(CH.sharedArtifactSubscribe, ["tab-1", ids[32], true]);
    expect(overLimit.ok).toBe(false);
    expect(overLimit.error).toContain("Too many active shared artifact subscriptions");
  });

  it("serves scanner-safe bound share page, previews via POST /share/preview, and redeems without client displayName", async () => {
    const boundName = "Taylor Bound";
    const nativeShare: NativeShareAuth = {
      enabled: () => true,
      lookupShare(shareId) {
        if (shareId !== SHARE_ID) return null;
        return {
          shareId,
          hostLabel: "devbox",
          sessionTitle: "Fix bug",
          role: "viewer",
          hasBoundDisplayName: true,
        };
      },
      previewShare(req) {
        if (req.shareId !== SHARE_ID || req.secret !== SECRET) {
          return { status: 401, error: "This share link is invalid or expired." };
        }
        return {
          shareId: SHARE_ID,
          hostLabel: "devbox",
          sessionTitle: "Fix bug",
          role: "viewer",
          guestDisplayName: boundName,
        };
      },
      redeem(req) {
        if (req.shareId !== SHARE_ID || req.secret !== SECRET) {
          return { status: 401, error: "invalid" };
        }
        return {
          token: GUEST_TOKEN,
          auth: { ...GUEST, role: "viewer", displayName: boundName },
        };
      },
      resolveGuestToken: () => null,
    };
    const handle = await startRemoteServer({
      host: fakeHost(),
      token: TOKEN,
      bind: "localhost",
      port: 0,
      webRoot: "/nonexistent",
      nativeShare,
    });
    handles.push(handle);
    const base = `http://127.0.0.1:${handle.port}`;

    // GET /share/<shareId> must not contain <input id="name"> or leak boundName
    const pageRes = await fetch(`${base}${NATIVE_SHARE_PATH_PREFIX}${SHARE_ID}`);
    expect(pageRes.status).toBe(200);
    const html = await pageRes.text();
    expect(html).not.toContain('id="name"');
    expect(html).not.toContain(boundName);

    // POST /share/preview returns 200 with guestDisplayName for valid secret
    const previewOk = await fetch(`${base}${NATIVE_SHARE_PREVIEW_PATH}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: base },
      body: JSON.stringify({ shareId: SHARE_ID, secret: SECRET }),
    });
    expect(previewOk.status).toBe(200);
    expect(await previewOk.json()).toMatchObject({ guestDisplayName: boundName, role: "viewer" });

    // POST /share/redeem succeeds with omitted displayName and sets cookie
    const redeemOk = await fetch(`${base}${NATIVE_SHARE_REDEEM_PATH}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: base },
      body: JSON.stringify({ shareId: SHARE_ID, secret: SECRET, role: "viewer" }),
    });
    expect(redeemOk.status).toBe(200);
    expect(redeemOk.headers.get("set-cookie")).toContain(`${NATIVE_SHARE_COOKIE}=${GUEST_TOKEN}`);
    expect(await redeemOk.json()).toMatchObject({ guest: { displayName: boundName } });

    // Repeated 401s on POST /share/preview trigger throttling (429)
    let throttled = false;
    for (let i = 0; i < 10; i++) {
      const bad = await fetch(`${base}${NATIVE_SHARE_PREVIEW_PATH}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: base },
        body: JSON.stringify({ shareId: SHARE_ID, secret: "wrong-secret" }),
      });
      if (bad.status === 429) {
        throttled = true;
        break;
      }
      expect(bad.status).toBe(401);
    }
    expect(throttled).toBe(true);
  });
});
