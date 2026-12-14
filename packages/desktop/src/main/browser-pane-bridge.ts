import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer, type RawData } from "ws";
import {
  BROWSER_PANE_MAX_CDP_CLIENTS,
  BROWSER_PANE_ROOT_VERSION_WINDOW_MS,
  isAllowedBrowserPaneTopLevelUrl,
  isObject,
} from "@omp-ui/core";
import { tokenMatches } from "@omp-ui/server";
import type { PaneContents, PaneDebugger } from "./browser-pane-contents";

// Loopback CDP bridge for one browser pane (issue #519, ADR-0029, spec 5.4).
// Chrome-flavoured CDP clients (omp's browser tools through puppeteer-core)
// expect a *browser* endpoint: `/json/version`, a root session that answers the
// `Target` domain, and a tab target they can auto-attach to. Electron's
// `webContents.debugger` is a *page*-level session with a root that only
// partially speaks `Target`. The root shim below papers over exactly that gap
// and forwards everything else verbatim — session ids included — except screenshot
// clips, which `zoomScreenshotParams` maps from CSS to DIP by the page zoom, so the pane
// stays a plain Chromium page as far as the client can tell.
//
// Two layers, split so the shim is testable without sockets:
//   createBridgeSession — the pure-ish protocol shim over one `PaneDebugger`,
//                         generic over the client handle type;
//   createBridgeListener — node:http + ws transport, gated by the pure
//                          `gateBridgeRequest` decision.

export interface BridgeListenerDeps {
  token: string;
  /** host.ensurePage — awaited before the first client is admitted or a tokened `/json/version` answers. */
  onFirstClient: () => Promise<void>;
  /** Null until the page exists. */
  pane: () => PaneContents | null;
  onClientCount: (n: number) => void;
  /** Every client command the bridge forwards to Electron (agent-state derivation). */
  onCommand: (method: string) => void;
  /** Runs after Electron answers; awaited before replying so pane geometry can be restored. */
  onCommandSettled: (method: string, params: object) => void | Promise<void>;
  /**
   * Rewrites a successful `Page.captureScreenshot` result before the client
   * sees it (the browser clock stamp). A throw becomes the command's CDP error.
   * Absent: results pass through verbatim.
   */
  transformScreenshot?: (result: unknown, params: object) => Promise<unknown>;
  /** The page's zoom, which is its rasterization scale; `Page.captureScreenshot` clips are mapped by it. Default 1. */
  pageZoom?: () => number;
  /** See BridgeSessionDeps.inlineHint — per-tab, resolved when a navigation is refused. */
  inlineHint?: () => string | null;
  appVersion?: string;
  now?: () => number;
}

export interface BridgeListener {
  readonly port: number;
  /** `http://127.0.0.1:PORT/TOKEN` — the endpoint handed to the agent. */
  readonly url: string;
  close(): void;
  clientCount(): number;
}

export type CreateBridgeListener = (deps: BridgeListenerDeps) => Promise<BridgeListener>;

export interface BridgeRequest {
  remoteAddress: string | undefined;
  host: string | undefined;
  origin: string | undefined;
  url: string;
  port: number;
  token: string;
  tokenHitAt: number | null;
  now: number;
  clients: number;
}

export type BridgeGate =
  | { kind: "forbidden" }
  | { kind: "not-found" }
  | { kind: "version"; tokened: boolean }
  | { kind: "upgrade" }
  | { kind: "busy" };

/**
 * Pure decision for one HTTP request or upgrade (#531). Anything not from
 * loopback, not addressed to `127.0.0.1:PORT`, or carrying an `Origin` (a
 * browser page probing the port) is forbidden. The bare `/json/version` that
 * puppeteer insists on fetching is only answered inside a short window after
 * the tokened one, so a port scan never learns the debugger URL.
 */
export function gateBridgeRequest(req: BridgeRequest): BridgeGate {
  const addr = req.remoteAddress;
  const loopback = addr === "127.0.0.1" || addr === "::ffff:127.0.0.1" || addr === "::1";
  if (!loopback || req.host !== `127.0.0.1:${req.port}` || req.origin !== undefined) {
    return { kind: "forbidden" };
  }
  if (req.url === "/json/version") {
    const fresh =
      req.tokenHitAt !== null && req.now - req.tokenHitAt <= BROWSER_PANE_ROOT_VERSION_WINDOW_MS;
    return fresh ? { kind: "version", tokened: false } : { kind: "not-found" };
  }
  if (!req.url.startsWith("/")) return { kind: "not-found" };
  const slash = req.url.indexOf("/", 1);
  const first = slash === -1 ? req.url.slice(1) : req.url.slice(1, slash);
  const rest = slash === -1 ? "" : req.url.slice(slash);
  if (!tokenMatches(req.token, first)) return { kind: "not-found" };
  if (rest === "/json/version") return { kind: "version", tokened: true };
  if (rest === "") {
    return req.clients >= BROWSER_PANE_MAX_CDP_CLIENTS ? { kind: "busy" } : { kind: "upgrade" };
  }
  return { kind: "not-found" };
}

// ---------------------------------------------------------------- protocol shim

/** One CDP frame in either direction; only the keys present are serialised. */
export interface BridgeFrame {
  id?: number;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string };
  sessionId?: string;
}

export interface BridgeSessionDeps<T> {
  debugger: PaneDebugger;
  onCommand: (method: string) => void;
  /** Runs after Electron answers; awaited before replying so pane geometry can be restored. */
  onCommandSettled: (method: string, params: object) => void | Promise<void>;
  /**
   * Rewrites a successful `Page.captureScreenshot` result before the client
   * sees it (the browser clock stamp). A throw becomes the command's CDP error.
   * Absent: results pass through verbatim.
   */
  transformScreenshot?: (result: unknown, params: object) => Promise<unknown>;
  /** The page's zoom, which is its rasterization scale; `Page.captureScreenshot` clips are mapped by it. Default 1. */
  pageZoom?: () => number;
  /**
   * Names where session-authored HTML goes instead of the pane, appended to the
   * `Page.navigate` rejection for a non-http(s) URL so the agent renders an
   * inline artifact rather than starting a throwaway server. Absent or null: a
   * tool-neutral hint.
   */
  inlineHint?: () => string | null;
  send: (client: T, frame: BridgeFrame) => void;
  /** Close the client's transport; the transport then calls `removeClient`. */
  close: (client: T) => void;
}

export interface BridgeSession<T> {
  addClient(client: T): void;
  handleClientMessage(client: T, raw: string): Promise<void>;
  /** Detaches the client's sessions from Electron; errors ignored (nested sessions die with their parent). */
  removeClient(client: T): Promise<void>;
  /** Closes every client transport (debugger detached / pane gone). */
  closeAll(): void;
}

interface TargetIds {
  pageId: string;
  /** Null when Electron's root exposes no `tab` target; auto-attach then fails loudly. */
  tabId: string | null;
}

/** How long a tab probe waits for the tab to report its page before it is dropped. */
const TAB_PROBE_MS = 1_000;

interface SessionInfo {
  targetId: string | null;
  type: string | null;
  /** Envelope session the attach event arrived under; null for root-level attaches. */
  parent: string | null;
}

interface ClientState<T> {
  readonly handle: T;
  discovering: boolean;
  /** Insertion-ordered: the tab session first, nested page sessions after it. */
  readonly owned: Set<string>;
}

const BRIDGE_BROWSER_TARGET = {
  targetId: "omp-ui-bridge-browser",
  type: "browser",
  title: "omp-ui",
  url: "",
  attached: true,
  canAccessOpener: false,
} as const;

const TARGET_RANK: Readonly<Record<string, number>> = { tab: 0, page: 1 };

function field(value: unknown, key: string): unknown {
  return isObject(value) ? value[key] : undefined;
}

function stringField(value: unknown, key: string): string | null {
  const v = field(value, key);
  return typeof v === "string" ? v : null;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function readTargetInfos(result: unknown): unknown[] {
  const infos = field(result, "targetInfos");
  return Array.isArray(infos) ? infos : [];
}

/**
 * CDP clips (`Page.Viewport`) are DIP, and Chromium maps them through the
 * widget's device scale only (1 in the pane, whose density is page zoom), so a
 * client's CSS clip would land on the wrong region (#646). Scales a clip
 * by the zoom; a clipless `captureBeyondViewport` (puppeteer fullPage), which
 * Chromium would size in CSS px, becomes an explicit clip over the CSS content
 * size. Everything else, and zoom 1, passes through untouched.
 */
export async function zoomScreenshotParams(
  params: object,
  zoom: number,
  cssContentSize: () => Promise<{ width: number; height: number } | null>,
): Promise<object> {
  if (zoom === 1 || field(params, "fromSurface") === false) return params;
  const clip = field(params, "clip");
  if (isObject(clip)) {
    const { x, y, width, height } = clip;
    if (typeof x !== "number" || typeof y !== "number" || typeof width !== "number" || typeof height !== "number") {
      return params;
    }
    return { ...params, clip: { ...clip, x: x * zoom, y: y * zoom, width: width * zoom, height: height * zoom } };
  }
  if (field(params, "captureBeyondViewport") !== true) return params;
  const size = await cssContentSize();
  if (size === null) return params;
  return { ...params, clip: { x: 0, y: 0, width: size.width * zoom, height: size.height * zoom, scale: 1 } };
}

export function createBridgeSession<T>(deps: BridgeSessionDeps<T>): BridgeSession<T> {
  const dbg = deps.debugger;
  const clients = new Map<T, ClientState<T>>();
  const owner = new Map<string, ClientState<T>>();
  const sessions = new Map<string, SessionInfo>();
  /** Root `Target.attachedToTarget` params seen before the attach reply that names their owner. */
  const unowned = new Map<string, unknown>();
  let ids: Promise<TargetIds> | null = null;
  /** Resolved ids, for synchronous event filtering; null until discovery finishes. */
  let known: TargetIds | null = null;
  /** Tab sessions opened by `tabOwnsPage`; their events settle the probe and reach no client. */
  const probes = new Map<string, (pageTargetId: string | null) => void>();
  let detached = false;

  function cmd(method: string, params: object, sessionId?: string): Promise<unknown> {
    // Electron rejects an explicit `undefined` third argument; only pass it when scoped.
    return sessionId === undefined
      ? dbg.sendCommand(method, params)
      : dbg.sendCommand(method, params, sessionId);
  }

  /** A client command going to Electron verbatim. */
  async function forward(method: string, params: object, sessionId?: string): Promise<unknown> {
    deps.onCommand(method);
    try {
      return await cmd(method, params, sessionId);
    } finally {
      await deps.onCommandSettled(method, params);
    }
  }

  /** `Page.getLayoutMetrics().cssContentSize` on the capturing session; null when unreadable. */
  async function cssContentSize(sessionId?: string): Promise<{ width: number; height: number } | null> {
    let metrics: unknown;
    try {
      metrics = await cmd("Page.getLayoutMetrics", {}, sessionId);
    } catch {
      return null;
    }
    const size = field(metrics, "cssContentSize");
    const width = field(size, "width");
    const height = field(size, "height");
    return typeof width === "number" && typeof height === "number" && width > 0 && height > 0
      ? { width, height }
      : null;
  }

  /** A client command forwarded to Electron; screenshots are zoom-mapped on the way in and stamped on the way out. */
  async function forwardClient(method: string, params: object, sessionId?: string): Promise<unknown> {
    if (method !== "Page.captureScreenshot") return forward(method, params, sessionId);
    const sent = await zoomScreenshotParams(params, deps.pageZoom?.() ?? 1, () => cssContentSize(sessionId));
    const result = await forward(method, sent, sessionId);
    // The stamp sizes its badge off the CSS clip the client asked for.
    return deps.transformScreenshot === undefined ? result : deps.transformScreenshot(result, params);
  }

  /**
   * Electron's root `Target.getTargets` lists every target in the app — the
   * omp-ui renderer included — so the pane's tab is found by browser context
   * (the pane partition is its own context), then by URL, and, when panes share
   * both, by probing which tab reports this page under auto-attach. Nothing
   * outside {tab, page} is ever named to a client (#531).
   */
  async function learnIds(): Promise<TargetIds> {
    if (!dbg.isAttached()) dbg.attach("1.3");
    const page = field(await cmd("Target.getTargetInfo", {}), "targetInfo");
    const pageId = stringField(page, "targetId");
    if (pageId === null) throw new Error("the browser pane reported no page target");
    // Turns on the root target-event stream the discovering clients are fed from.
    await cmd("Target.setDiscoverTargets", { discover: true, filter: [{}] });
    const context = stringField(page, "browserContextId");
    const tabs = readTargetInfos(await cmd("Target.getTargets", {})).filter(
      (t) =>
        stringField(t, "type") === "tab" &&
        (context === null || stringField(t, "browserContextId") === context),
    );
    const sameUrl = tabs.filter((t) => stringField(t, "url") === stringField(page, "url"));
    const candidates = sameUrl.length > 0 ? sameUrl : tabs;
    let tabId: string | null = candidates.length === 1 ? stringField(candidates[0], "targetId") : null;
    if (candidates.length > 1) {
      for (const candidate of candidates) {
        const id = stringField(candidate, "targetId");
        if (id !== null && (await tabOwnsPage(id, pageId))) {
          tabId = id;
          break;
        }
      }
    }
    known = { pageId, tabId };
    return known;
  }

  /** Attaches to a candidate tab and asks it to auto-attach: the page it reports settles ownership. */
  async function tabOwnsPage(candidateTabId: string, pageId: string): Promise<boolean> {
    const sid = stringField(
      await cmd("Target.attachToTarget", { targetId: candidateTabId, flatten: true }),
      "sessionId",
    );
    if (sid === null) return false;
    const reported = new Promise<string | null>((resolve) => {
      const timer = setTimeout(() => resolve(null), TAB_PROBE_MS);
      probes.set(sid, (id) => {
        clearTimeout(timer);
        resolve(id);
      });
    });
    try {
      await cmd(
        "Target.setAutoAttach",
        { autoAttach: true, waitForDebuggerOnStart: false, flatten: true },
        sid,
      );
      return (await reported) === pageId;
    } finally {
      probes.delete(sid);
      await cmd("Target.detachFromTarget", { sessionId: sid }).catch(() => {});
    }
  }

  function isOwnTarget(targetId: string | null): boolean {
    return targetId !== null && known !== null && (targetId === known.pageId || targetId === known.tabId);
  }

  /** The pane's own tab and page infos from Electron's list, tab first. */
  async function ownTargetInfos(): Promise<unknown[]> {
    const infos = readTargetInfos(await cmd("Target.getTargets", {}));
    const rank = (t: unknown): number => TARGET_RANK[stringField(t, "type") ?? ""] ?? 2;
    return infos.filter((t) => isOwnTarget(stringField(t, "targetId"))).sort((a, b) => rank(a) - rank(b));
  }

  function targetIds(): Promise<TargetIds> {
    ids ??= learnIds().catch((err: unknown) => {
      ids = null;
      throw err;
    });
    return ids;
  }

  function send(c: ClientState<T>, frame: BridgeFrame): void {
    if (clients.has(c.handle)) deps.send(c.handle, frame);
  }

  function claim(c: ClientState<T>, sid: string, targetInfo: unknown, parent: string | null): void {
    owner.set(sid, c);
    c.owned.add(sid);
    sessions.set(sid, {
      targetId: stringField(targetInfo, "targetId"),
      type: stringField(targetInfo, "type"),
      parent,
    });
  }

  function release(sid: string): void {
    owner.get(sid)?.owned.delete(sid);
    owner.delete(sid);
    sessions.delete(sid);
    unowned.delete(sid);
  }

  /** Deliver the buffered root attach event for `sid` now that `c` owns it. */
  function flushUnowned(c: ClientState<T>, sid: string): void {
    const params = unowned.get(sid);
    if (params === undefined) return;
    unowned.delete(sid);
    claim(c, sid, field(params, "targetInfo"), null);
    send(c, { method: "Target.attachedToTarget", params });
  }

  async function detachOwned(c: ClientState<T>): Promise<void> {
    for (const sid of [...c.owned]) {
      // Released first so Electron's own detach notification finds no owner and is
      // dropped — the client either asked for this or is already gone.
      release(sid);
      if (detached) continue;
      try {
        await cmd("Target.detachFromTarget", { sessionId: sid });
      } catch {
        // "No session with given id": a nested page session died with its tab.
      }
    }
  }

  /** `Target.closeTarget` / `Page.close`: the client sees its targets die; the pane lives on. */
  async function fakeClose(c: ClientState<T>): Promise<void> {
    const { pageId, tabId } = await targetIds();
    for (const sid of [...c.owned].reverse()) {
      const info = sessions.get(sid);
      const frame: BridgeFrame = {
        method: "Target.detachedFromTarget",
        params: { sessionId: sid, targetId: info?.targetId ?? pageId },
      };
      if (info?.parent != null) frame.sessionId = info.parent;
      send(c, frame);
    }
    send(c, { method: "Target.targetDestroyed", params: { targetId: pageId } });
    if (tabId !== null) send(c, { method: "Target.targetDestroyed", params: { targetId: tabId } });
    await detachOwned(c);
  }

  async function handleRoot(
    c: ClientState<T>,
    method: string,
    params: object,
    reply: (result: unknown) => void,
  ): Promise<void> {
    switch (method) {
      case "Target.getBrowserContexts":
        reply({ browserContextIds: [] });
        return;
      case "Target.setDiscoverTargets": {
        c.discovering = field(params, "discover") === true;
        if (!c.discovering) {
          // Never forwarded: Electron's discovery is shared by every client.
          reply({});
          return;
        }
        await forward(method, params);
        send(c, { method: "Target.targetCreated", params: { targetInfo: BRIDGE_BROWSER_TARGET } });
        for (const targetInfo of await ownTargetInfos()) {
          send(c, { method: "Target.targetCreated", params: { targetInfo } });
        }
        reply({});
        return;
      }
      case "Target.getTargets":
        deps.onCommand(method);
        reply({ targetInfos: [BRIDGE_BROWSER_TARGET, ...(await ownTargetInfos())] });
        return;
      case "Target.setAutoAttach": {
        // Not forwarded: a root auto-attach on Electron's page-level session would
        // spawn duplicate, paused worker sessions no client owns. The client wants
        // the tab; attach it on the client's behalf and hand over the event first.
        if (field(params, "autoAttach") !== true) {
          await detachOwned(c);
          reply({});
          return;
        }
        const ownsTab = [...c.owned].some((sid) => sessions.get(sid)?.type === "tab");
        if (!ownsTab) {
          const { tabId } = await targetIds();
          if (tabId === null) throw new Error("the browser pane exposes no tab target");
          const result = await cmd("Target.attachToTarget", { targetId: tabId, flatten: true });
          const sid = stringField(result, "sessionId");
          if (sid === null) throw new Error("Target.attachToTarget returned no sessionId");
          if (!owner.has(sid)) claim(c, sid, { targetId: tabId, type: "tab" }, null);
          flushUnowned(c, sid);
        }
        reply({});
        return;
      }
      case "Target.attachToTarget": {
        if (!isOwnTarget(stringField(params, "targetId"))) throw new Error("No target with given id found");
        const result = await forward(method, params);
        const sid = stringField(result, "sessionId");
        if (sid !== null) {
          if (!owner.has(sid)) claim(c, sid, { targetId: stringField(params, "targetId") }, null);
          flushUnowned(c, sid);
        }
        reply(result);
        return;
      }
      case "Target.detachFromTarget": {
        const result = await forward(method, params);
        const sid = stringField(params, "sessionId");
        if (sid !== null) release(sid);
        reply(result);
        return;
      }
      case "Target.createTarget":
        reply({ targetId: (await targetIds()).pageId });
        return;
      case "Target.closeTarget":
        await fakeClose(c);
        reply({ success: true });
        return;
      case "Browser.close":
        reply({});
        deps.close(c.handle);
        return;
      default:
        // A root command naming a target the pane does not own (the omp-ui
        // renderer, another pane) is refused with Chrome's own wording.
        if (typeof field(params, "targetId") === "string" && !isOwnTarget(stringField(params, "targetId"))) {
          throw new Error("No target with given id found");
        }
        reply(await forwardClient(method, params));
    }
  }

  function onElectronMessage(_event: unknown, method: string, params: unknown, sessionId?: string): void {
    const envelope = sessionId === undefined || sessionId === "" ? null : sessionId;
    if (envelope !== null) {
      const probe = probes.get(envelope);
      if (probe !== undefined) {
        if (method === "Target.attachedToTarget") probe(stringField(field(params, "targetInfo"), "targetId"));
        return;
      }
      const c = owner.get(envelope);
      if (c === undefined) return;
      const sid = stringField(params, "sessionId");
      if (method === "Target.attachedToTarget" && sid !== null) {
        claim(c, sid, field(params, "targetInfo"), envelope);
      }
      send(c, { method, params, sessionId: envelope });
      if (method === "Target.detachedFromTarget" && sid !== null) release(sid);
      return;
    }
    switch (method) {
      case "Target.attachedToTarget": {
        const sid = stringField(params, "sessionId");
        if (sid === null || probes.has(sid)) return;
        const c = owner.get(sid);
        if (c === undefined) {
          unowned.set(sid, params);
          return;
        }
        claim(c, sid, field(params, "targetInfo"), null);
        send(c, { method, params });
        return;
      }
      case "Target.detachedFromTarget": {
        const sid = stringField(params, "sessionId");
        if (sid === null || probes.has(sid)) return;
        const c = owner.get(sid);
        if (c !== undefined) send(c, { method, params });
        release(sid);
        return;
      }
      case "Target.targetCreated":
      case "Target.targetInfoChanged": {
        // Only the pane's own tab and page exist for a client; the app's other
        // targets (the omp-ui renderer, other panes) are never announced.
        if (!isOwnTarget(stringField(field(params, "targetInfo"), "targetId"))) return;
        for (const c of clients.values()) if (c.discovering) send(c, { method, params });
        return;
      }
      case "Target.targetDestroyed":
        if (!isOwnTarget(stringField(params, "targetId"))) return;
        for (const c of clients.values()) if (c.discovering) send(c, { method, params });
        return;
      default:
        return;
    }
  }

  dbg.on("message", onElectronMessage);
  dbg.on("detach", () => {
    detached = true;
    closeAll();
  });

  function closeAll(): void {
    for (const c of clients.values()) deps.close(c.handle);
  }

  return {
    addClient(handle) {
      clients.set(handle, { handle, discovering: false, owned: new Set() });
      // Overlaps target discovery with the client's first round trip; a failure
      // is retried (and surfaced) by the first command instead.
      targetIds().catch(() => {});
    },

    async handleClientMessage(handle, raw) {
      const c = clients.get(handle);
      if (c === undefined) return;
      let msg: unknown;
      try {
        msg = JSON.parse(raw);
      } catch {
        return;
      }
      const id = field(msg, "id");
      if (typeof id !== "number") return;
      const method = field(msg, "method");
      const scoped = stringField(msg, "sessionId");
      const sid = scoped === null || scoped === "" ? undefined : scoped;
      const reply = (result: unknown): void => {
        send(c, sid === undefined ? { id, result } : { id, result, sessionId: sid });
      };
      const fail = (code: number, message: string): void => {
        const error = { code, message };
        send(c, sid === undefined ? { id, error } : { id, error, sessionId: sid });
      };
      if (typeof method !== "string") {
        fail(-32600, "Message must have a string 'method' property");
        return;
      }
      const rawParams = field(msg, "params");
      const params = typeof rawParams === "object" && rawParams !== null ? rawParams : {};
      // Turn the silent Electron-side cancel of a file:// or data: navigation
      // into an explicit CDP error on the agent path, with a hint naming where
      // session-authored HTML goes instead (the Electron stop in
      // browser-pane-contents.ts and the request-layer guard stay as-is).
      if (method === "Page.navigate") {
        const navUrl = stringField(params, "url");
        if (navUrl !== null && !isAllowedBrowserPaneTopLevelUrl(navUrl)) {
          const hint = deps.inlineHint?.() ?? null;
          fail(
            -32000,
            `the browser pane only loads http(s) pages (${navUrl} refused); ${hint ?? "render authored HTML inline in your reply."}`,
          );
          return;
        }
      }
      try {
        await targetIds();
        if (sid !== undefined) {
          if (method === "Page.close" || method === "Target.closeTarget") {
            await fakeClose(c);
            reply(method === "Page.close" ? {} : { success: true });
            return;
          }
          reply(await forwardClient(method, params, sid));
          return;
        }
        await handleRoot(c, method, params, reply);
      } catch (err) {
        fail(-32000, errorMessage(err));
      }
    },

    async removeClient(handle) {
      const c = clients.get(handle);
      if (c === undefined) return;
      clients.delete(handle);
      await detachOwned(c);
    },

    closeAll,
  };
}

// ---------------------------------------------------------------- transport

function rawText(data: RawData): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString("utf8");
  return Buffer.isBuffer(data) ? data.toString("utf8") : Buffer.from(data).toString("utf8");
}

function rejectUpgrade(socket: Duplex, status: string): void {
  socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
  socket.destroy();
}

const REJECT_STATUS: Readonly<Record<Exclude<BridgeGate["kind"], "upgrade">, string>> = {
  forbidden: "403 Forbidden",
  "not-found": "404 Not Found",
  version: "404 Not Found",
  busy: "503 Service Unavailable",
};

export const createBridgeListener: CreateBridgeListener = (deps) =>
  new Promise<BridgeListener>((resolve, reject) => {
    const now = deps.now ?? Date.now;
    const wss = new WebSocketServer({ noServer: true });
    const sockets = new Set<WebSocket>();
    /** The shim is bound to one pane instance; a recreated pane gets a fresh one. */
    let active: { pane: PaneContents; session: BridgeSession<WebSocket> } | null = null;
    let tokenHitAt: number | null = null;
    let pendingUpgrades = 0;
    let port = 0;
    let closed = false;

    const gate = (req: IncomingMessage): BridgeGate =>
      gateBridgeRequest({
        remoteAddress: req.socket.remoteAddress,
        host: req.headers.host,
        origin: req.headers.origin,
        url: req.url ?? "",
        port,
        token: deps.token,
        tokenHitAt,
        now: now(),
        clients: sockets.size + pendingUpgrades,
      });

    /** The page, created on demand; null when the host could not create it. */
    async function ensurePane(): Promise<PaneContents | null> {
      const pane = deps.pane();
      if (pane !== null) return pane;
      try {
        await deps.onFirstClient();
      } catch {
        return null;
      }
      return deps.pane();
    }

    function sessionFor(pane: PaneContents): BridgeSession<WebSocket> {
      if (active === null || active.pane !== pane) {
        active = {
          pane,
          session: createBridgeSession<WebSocket>({
            debugger: pane.debugger,
            onCommand: deps.onCommand,
            onCommandSettled: deps.onCommandSettled,
            transformScreenshot: deps.transformScreenshot,
            pageZoom: deps.pageZoom,
            inlineHint: deps.inlineHint,
            send: (ws, frame) => {
              if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(frame));
            },
            close: (ws) => ws.close(),
          }),
        };
      }
      return active.session;
    }

    async function handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
      const decision = gate(req);
      if (decision.kind === "forbidden") {
        res.writeHead(403);
        res.end();
        return;
      }
      if (decision.kind !== "version" || req.method !== "GET") {
        res.writeHead(404);
        res.end();
        return;
      }
      if (decision.tokened) tokenHitAt = now();
      const pane = await ensurePane();
      if (pane === null) {
        res.writeHead(503);
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          Browser: `omp-ui-browser-pane/${deps.appVersion ?? "0.0.0"}`,
          "Protocol-Version": "1.3",
          "User-Agent": pane.userAgent,
          webSocketDebuggerUrl: `ws://127.0.0.1:${port}/${deps.token}`,
        }),
      );
    }

    async function acceptUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
      pendingUpgrades += 1;
      let pane: PaneContents | null;
      try {
        pane = await ensurePane();
      } finally {
        pendingUpgrades -= 1;
      }
      if (socket.destroyed) return;
      if (pane === null || closed) {
        rejectUpgrade(socket, REJECT_STATUS.busy);
        return;
      }
      const session = sessionFor(pane);
      wss.handleUpgrade(req, socket, head, (ws) => {
        sockets.add(ws);
        session.addClient(ws);
        deps.onClientCount(sockets.size);
        ws.on("message", (data) => {
          session.handleClientMessage(ws, rawText(data)).catch(() => {});
        });
        ws.on("close", () => {
          sockets.delete(ws);
          if (!closed) deps.onClientCount(sockets.size);
          session.removeClient(ws).catch(() => {});
        });
        ws.on("error", () => {});
      });
    }

    const server = createServer((req, res) => {
      handleHttp(req, res).catch(() => {
        if (!res.headersSent) res.writeHead(500);
        res.end();
      });
    });
    server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      const decision = gate(req);
      if (decision.kind !== "upgrade") {
        rejectUpgrade(socket, REJECT_STATUS[decision.kind]);
        return;
      }
      acceptUpgrade(req, socket, head).catch(() => socket.destroy());
    });

    const onEarlyError = (err: Error): void => reject(err);
    server.on("error", onEarlyError);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", onEarlyError);
      server.on("error", () => {});
      const address = server.address();
      port = typeof address === "object" && address !== null ? address.port : 0;
      resolve({
        port,
        url: `http://127.0.0.1:${port}/${deps.token}`,
        clientCount: () => sockets.size,
        close: () => {
          closed = true;
          for (const ws of sockets) ws.terminate();
          wss.close();
          server.close();
          // Upgraded sockets are never "idle" to the HTTP server; keep-alive ones are.
          server.closeAllConnections();
        },
      });
    });
  });
