import { execFileSync } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { withoutAgentEnv } from "@omp-ui/core/child-env";
import {
  FLEET_RUNGS,
  isUnsafeFleetId,
  type FleetPairingInviteView,
  type FleetPeerView,
  type FleetRung,
  type RoutinesState,
} from "@omp-ui/core";
import { ensureLiteHome } from "./config";
import type { LiteAccessControl, LiteAccessStatus, LiteAgentsControl, LiteAgentsStatus, LiteRoutinesControl } from "./seams";

/**
 * OS-user-protected local control endpoint (issue #1368, ADR-0100).
 *
 * Persistent Agent gate changes and host-local Routines mutations NEVER sit on
 * `LiteBackend`'s LAN WebSocket table. Instead, `omp-ui-lite serve` listens
 * on an OS-user-only local endpoint inside the 0700 data dir:
 *  - POSIX: Unix domain socket `<dataDir>/control.sock` chmodded `0600`.
 *  - Windows: loopback-only ephemeral HTTP (`127.0.0.1:0`) paired with a
 *    `0600` `<dataDir>/control.json` holding `{ port, secret }`.
 */

const MAX_BODY_BYTES = 16 * 1024;
const CLIENT_TIMEOUT_MS = 5_000;
const CONTROL_SOCK_NAME = "control.sock";
const CONTROL_JSON_NAME = "control.json";

export interface LocalControlServer {
  readonly endpoint: string;
  close(): Promise<void>;
}

export interface LocalControlSpendPatch {
  warnUsd?: number;
  maxUsd?: number;
}

export class LocalControlHttpError extends Error {
  readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.name = "LocalControlHttpError";
    this.statusCode = statusCode;
  }
}

export class LocalControlUnavailableError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "LocalControlUnavailableError";
  }
}

export function controlSocketPath(dataDir: string): string {
  return path.join(dataDir, CONTROL_SOCK_NAME);
}

export function controlMetadataPath(dataDir: string): string {
  return path.join(dataDir, CONTROL_JSON_NAME);
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

async function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : (chunk as Buffer);
    total += buf.length;
    if (total > MAX_BODY_BYTES) {
      throw new LocalControlHttpError(413, "request body too large");
    }
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (text === "") return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new LocalControlHttpError(400, "invalid JSON body");
  }
}

function parseOptionalSpendPatch(raw: unknown): LocalControlSpendPatch {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new LocalControlHttpError(400, "request body must be a JSON object");
  }
  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (key !== "warnUsd" && key !== "maxUsd") {
      throw new LocalControlHttpError(400, `unknown field "${key}"`);
    }
  }
  const patch: LocalControlSpendPatch = {};
  if (obj.warnUsd !== undefined) {
    if (typeof obj.warnUsd !== "number" || !Number.isFinite(obj.warnUsd)) {
      throw new LocalControlHttpError(400, "warnUsd must be a finite number");
    }
    patch.warnUsd = obj.warnUsd;
  }
  if (obj.maxUsd !== undefined) {
    if (typeof obj.maxUsd !== "number" || !Number.isFinite(obj.maxUsd)) {
      throw new LocalControlHttpError(400, "maxUsd must be a finite number");
    }
    patch.maxUsd = obj.maxUsd;
  }
  return patch;
}

function parseJsonObject(raw: unknown): Record<string, unknown> {
  if (raw === null || raw === undefined || typeof raw !== "object" || Array.isArray(raw)) {
    throw new LocalControlHttpError(400, "request body must be a JSON object");
  }
  return raw as Record<string, unknown>;
}

function parseCeilingBody(raw: unknown): FleetRung {
  const obj = parseJsonObject(raw);
  const ceiling = obj.ceiling;
  if (typeof ceiling !== "string" || !(FLEET_RUNGS as readonly string[]).includes(ceiling)) {
    throw new LocalControlHttpError(400, `ceiling must be one of ${FLEET_RUNGS.join(", ")}`);
  }
  return ceiling as FleetRung;
}

function parseRootsBody(raw: unknown): { action: "add" | "remove" | "set"; paths: string[] } {
  const obj = parseJsonObject(raw);
  const action = obj.action;
  if (action !== "add" && action !== "remove" && action !== "set") {
    throw new LocalControlHttpError(400, 'action must be "add", "remove", or "set"');
  }
  const paths = obj.paths;
  if (!Array.isArray(paths) || !paths.every((p): p is string => typeof p === "string")) {
    throw new LocalControlHttpError(400, "paths must be an array of strings");
  }
  return { action, paths };
}

function parseGrantBody(raw: unknown): { dispatcherId: string; rung: FleetRung | null } {
  const obj = parseJsonObject(raw);
  const dispatcherId = obj.dispatcherId;
  if (typeof dispatcherId !== "string" || dispatcherId.trim() === "" || isUnsafeFleetId(dispatcherId)) {
    throw new LocalControlHttpError(400, "dispatcherId must be a non-empty safe identifier");
  }
  const rung = obj.rung;
  if (rung !== null && (typeof rung !== "string" || !(FLEET_RUNGS as readonly string[]).includes(rung))) {
    throw new LocalControlHttpError(400, `rung must be null or one of ${FLEET_RUNGS.join(", ")}`);
  }
  return { dispatcherId, rung: rung as FleetRung | null };
}

function parsePairBody(raw: unknown): { rung?: FleetRung; ttlMs?: number } {
  const obj = parseJsonObject(raw);
  const opts: { rung?: FleetRung; ttlMs?: number } = {};
  if (obj.rung !== undefined) {
    if (typeof obj.rung !== "string" || !(FLEET_RUNGS as readonly string[]).includes(obj.rung)) {
      throw new LocalControlHttpError(400, `rung must be one of ${FLEET_RUNGS.join(", ")}`);
    }
    opts.rung = obj.rung as FleetRung;
  }
  if (obj.ttlMs !== undefined) {
    if (typeof obj.ttlMs !== "number" || !Number.isFinite(obj.ttlMs) || obj.ttlMs <= 0) {
      throw new LocalControlHttpError(400, "ttlMs must be a positive finite number");
    }
    opts.ttlMs = obj.ttlMs;
  }
  return opts;
}

function parsePeerRevokeBody(raw: unknown): string {
  const obj = parseJsonObject(raw);
  const peerId = obj.peerId;
  if (typeof peerId !== "string" || peerId.trim() === "") {
    throw new LocalControlHttpError(400, "peerId must be a non-empty string");
  }
  return peerId.trim();
}
function parseTagsBody(raw: unknown): string[] {
  const obj = parseJsonObject(raw);
  const tags = obj.tags;
  if (!Array.isArray(tags) || !tags.every((t): t is string => typeof t === "string")) {
    throw new LocalControlHttpError(400, "tags must be an array of strings");
  }
  return tags;
}


function isDisabledError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.toLowerCase().includes("disabled");
}

function isValidationError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    msg.includes("warnUsd") ||
    msg.includes("maxUsd") ||
    msg.includes("routine spend defaults") ||
    msg.includes("invalid project root") ||
    msg.includes("dispatcher id") ||
    msg.includes("dispatcherId") ||
    msg.includes("pairing invite") ||
    msg.includes("preset rung") ||
    msg.includes("peerId") ||
    msg.includes("invalid machine tag")
  );
}

function verifySecret(header: string | undefined, expected: string): boolean {
  if (header === undefined || !header.startsWith("Bearer ")) return false;
  const presented = Buffer.from(header.slice("Bearer ".length), "utf8");
  const target = Buffer.from(expected, "utf8");
  if (presented.length !== target.length) return false;
  return timingSafeEqual(presented, target);
}

/**
 * Starts the OS-local control server inside `dataDir`. Call only AFTER holding
 * `DataDirLock`, so unlinking any stale `control.sock` is safe.
 */
export async function startLocalControlServer(opts: {
  dataDir: string;
  routinesControl?: LiteRoutinesControl;
  agentsControl?: LiteAgentsControl;
  accessControl?: LiteAccessControl;
  platform?: NodeJS.Platform;
}): Promise<LocalControlServer> {
  const platform = opts.platform ?? process.platform;
  const winSecret = platform === "win32" ? randomBytes(32).toString("hex") : null;

  const server = http.createServer((req, res) => {
    void (async () => {
      try {
        if (winSecret !== null && !verifySecret(req.headers.authorization, winSecret)) {
          sendJson(res, 401, { error: "unauthorized" });
          return;
        }
        const method = req.method ?? "GET";
        const pathname = new URL(req.url ?? "/", "http://localhost").pathname;

        if (pathname.startsWith("/agents/")) {
          const control = opts.agentsControl;
          if (!control) throw new LocalControlHttpError(501, "agents control is not available on this host");
          if (method === "GET" && pathname === "/agents/status") {
            sendJson(res, 200, control.state());
            return;
          }
          if (method === "POST") {
            const body = parseJsonObject(await readJsonBody(req));
            if (Object.keys(body).length !== 0) throw new LocalControlHttpError(400, "agent controls take no arguments");
            switch (pathname) {
              case "/agents/enable": return sendJson(res, 200, await control.enable());
              case "/agents/disable": return sendJson(res, 200, await control.disable());
              case "/agents/stop-all": return sendJson(res, 200, await control.stopAll());
            }
          }
          throw new LocalControlHttpError(404, `unknown control route ${method} ${pathname}`);
        }

        if (pathname.startsWith("/routines/")) {
          const control = opts.routinesControl;
          if (control === undefined) {
            sendJson(res, 501, { error: "routines control is not available on this session seam" });
            return;
          }
          if (method === "GET" && pathname === "/routines/status") {
            sendJson(res, 200, control.state());
            return;
          }
          if (method === "POST" && pathname === "/routines/enable") {
            const patch = parseOptionalSpendPatch(await readJsonBody(req));
            const state = await control.enable(patch);
            sendJson(res, 200, state);
            return;
          }
          if (method === "POST" && pathname === "/routines/disable") {
            await readJsonBody(req);
            const state = await control.disable();
            sendJson(res, 200, state);
            return;
          }
          if (method === "POST" && pathname === "/routines/spend") {
            const patch = parseOptionalSpendPatch(await readJsonBody(req));
            if (patch.warnUsd === undefined && patch.maxUsd === undefined) {
              sendJson(res, 400, { error: "spend requires at least one of warnUsd or maxUsd" });
              return;
            }
            const state = await control.setSpendDefaults(patch);
            sendJson(res, 200, state);
            return;
          }
          sendJson(res, 404, { error: `unknown control route ${method} ${pathname}` });
          return;
        }

        if (pathname.startsWith("/access/")) {
          const access = opts.accessControl;
          if (access === undefined) {
            sendJson(res, 501, { error: "access control is not available on this server" });
            return;
          }
          if (method === "GET" && pathname === "/access/status") {
            sendJson(res, 200, access.status());
            return;
          }
          if (method === "POST" && pathname === "/access/ceiling") {
            const ceiling = parseCeilingBody(await readJsonBody(req));
            sendJson(res, 200, await access.setCeiling(ceiling));
            return;
          }
          if (method === "POST" && pathname === "/access/roots") {
            const { action, paths } = parseRootsBody(await readJsonBody(req));
            sendJson(res, 200, await access.updateRoots(action, paths));
            return;
          }
          if (method === "POST" && pathname === "/access/grants") {
            const { dispatcherId, rung } = parseGrantBody(await readJsonBody(req));
            sendJson(res, 200, await access.setGrant(dispatcherId, rung));
            return;
          }
          if (method === "POST" && pathname === "/access/tags") {
            const tags = parseTagsBody(await readJsonBody(req));
            sendJson(res, 200, await access.setTags(tags));
            return;
          }
          if (method === "POST" && pathname === "/access/pair") {
            const pairOpts = parsePairBody(await readJsonBody(req));
            sendJson(res, 200, access.createPairingInvite(pairOpts));
            return;
          }
          if (method === "GET" && pathname === "/access/peers") {
            sendJson(res, 200, access.listPeers());
            return;
          }
          if (method === "POST" && pathname === "/access/peers/revoke") {
            const peerId = parsePeerRevokeBody(await readJsonBody(req));
            const revoked = await access.revokePeer(peerId);
            sendJson(res, 200, { revoked });
            return;
          }
          sendJson(res, 404, { error: `unknown control route ${method} ${pathname}` });
          return;
        }

        sendJson(res, 404, { error: `unknown control route ${method} ${pathname}` });
      } catch (err) {
        if (err instanceof LocalControlHttpError) {
          sendJson(res, err.statusCode, { error: err.message });
          return;
        }
        if (isDisabledError(err) || (err instanceof Error && err.message.includes("OMP_UI_LITE_AGENTS"))) {
          sendJson(res, 409, { error: err instanceof Error ? err.message : String(err) });
          return;
        }
        if (isValidationError(err)) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
          return;
        }
        sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
      }
    })();
  });

  if (platform === "win32") {
    const listening = Promise.withResolvers<void>();
    server.once("error", listening.reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", listening.reject);
      listening.resolve();
    });
    await listening.promise;
    const addr = server.address();
    const port = typeof addr === "object" && addr !== null ? addr.port : 0;
    const metaPath = controlMetadataPath(opts.dataDir);
    fs.writeFileSync(metaPath, `${JSON.stringify({ port, secret: winSecret })}\n`, { mode: 0o600 });
    // On Windows, POSIX mode bits do not set NTFS ACLs; restrict the secret
    // file to the current user via icacls so other local users cannot read it.
    try {
      const username = os.userInfo().username;
      execFileSync("icacls", [metaPath, "/inheritance:r", "/grant:r", `${username}:(R,W)`], {
        env: withoutAgentEnv(),
        stdio: "ignore",
        timeout: 5_000,
      });
    } catch (err) {
      console.warn(`[host-lite] failed to harden NTFS ACL on ${metaPath}:`, err);
    }
    let closed = false;
    return {
      endpoint: `http://127.0.0.1:${port}`,
      close: async () => {
        if (closed) return;
        closed = true;
        try {
          fs.unlinkSync(metaPath);
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
            console.warn(`[host-lite] failed to unlink ${metaPath}:`, err);
          }
        }
        const done = Promise.withResolvers<void>();
        server.close(() => done.resolve());
        await done.promise;
      },
    };
  }

  // Ensure the parent data dir is 0700 BEFORE binding control.sock so no other
  // local user can traverse into the dir during socket creation, and tighten
  // umask around listen() so the socket is created 0600 atomically.
  ensureLiteHome(opts.dataDir);
  const sockPath = controlSocketPath(opts.dataDir);
  try {
    fs.unlinkSync(sockPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }

  const listening = Promise.withResolvers<void>();
  server.once("error", listening.reject);
  const prevUmask = process.umask(0o177);
  try {
    server.listen(sockPath, () => {
      server.off("error", listening.reject);
      listening.resolve();
    });
    await listening.promise;
  } finally {
    process.umask(prevUmask);
  }
  fs.chmodSync(sockPath, 0o600);

  let closed = false;
  return {
    endpoint: sockPath,
    close: async () => {
      if (closed) return;
      closed = true;
      const done = Promise.withResolvers<void>();
      server.close(() => done.resolve());
      await done.promise;
      try {
        fs.unlinkSync(sockPath);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
          console.warn(`[host-lite] failed to unlink ${sockPath}:`, err);
        }
      }
    },
  };
}

export interface LocalControlRequestOptions {
  dataDir: string;
  method: "GET" | "POST";
  path: string;
  body?: unknown;
  timeoutMs?: number;
  platform?: NodeJS.Platform;
}

/**
 * Calls the live daemon's OS-local control endpoint.
 * Throws `LocalControlUnavailableError` when no live endpoint answers (absent
 * socket/metadata, ECONNREFUSED, ENOENT, timeout), and `LocalControlHttpError`
 * when the live daemon explicitly answered with a non-2xx HTTP status.
 */
export async function requestLocalControl<T>(opts: LocalControlRequestOptions): Promise<T> {
  const platform = opts.platform ?? process.platform;
  const timeoutMs = opts.timeoutMs ?? CLIENT_TIMEOUT_MS;
  const payload = opts.body === undefined ? null : JSON.stringify(opts.body);

  let reqOpts: http.RequestOptions;
  if (platform === "win32") {
    const metaPath = controlMetadataPath(opts.dataDir);
    let parsed: { port?: unknown; secret?: unknown };
    try {
      parsed = JSON.parse(fs.readFileSync(metaPath, "utf8")) as { port?: unknown; secret?: unknown };
    } catch (err) {
      throw new LocalControlUnavailableError("local control metadata unavailable", err);
    }
    if (typeof parsed.port !== "number" || typeof parsed.secret !== "string") {
      throw new LocalControlUnavailableError("local control metadata malformed");
    }
    reqOpts = {
      hostname: "127.0.0.1",
      port: parsed.port,
      path: opts.path,
      method: opts.method,
      headers: {
        authorization: `Bearer ${parsed.secret}`,
        ...(payload === null
          ? {}
          : {
              "content-type": "application/json",
              "content-length": Buffer.byteLength(payload),
            }),
      },
    };
  } else {
    const sockPath = controlSocketPath(opts.dataDir);
    if (!fs.existsSync(sockPath)) {
      throw new LocalControlUnavailableError(`local control socket absent at ${sockPath}`);
    }
    reqOpts = {
      socketPath: sockPath,
      path: opts.path,
      method: opts.method,
      headers:
        payload === null
          ? {}
          : {
              "content-type": "application/json",
              "content-length": Buffer.byteLength(payload),
            },
    };
  }

  const settled = Promise.withResolvers<T>();
  const req = http.request(reqOpts, (res) => {
    const chunks: Buffer[] = [];
    res.on("data", (chunk: Buffer | string) => {
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk);
    });
    res.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      const status = res.statusCode ?? 500;
      let parsed: unknown = null;
      if (text.trim() !== "") {
        try {
          parsed = JSON.parse(text) as unknown;
        } catch {
          // Fall through with raw text below.
        }
      }
      if (status >= 200 && status < 300) {
        settled.resolve(parsed as T);
        return;
      }
      const message =
        parsed !== null && typeof parsed === "object" && "error" in parsed && typeof parsed.error === "string"
          ? parsed.error
          : text.trim() || `HTTP ${status}`;
      settled.reject(new LocalControlHttpError(status, message));
    });
    res.on("error", (err) => settled.reject(new LocalControlUnavailableError(err.message, err)));
  });
  req.setTimeout(timeoutMs, () => {
    req.destroy(new Error("local control request timed out"));
  });
  req.on("error", (err) => {
    settled.reject(new LocalControlUnavailableError(err.message, err));
  });
  if (payload !== null) req.write(payload);
  req.end();
  return settled.promise;
}

export function requestLocalAgents(
  dataDir: string,
  action: "status" | "enable" | "disable" | "stop-all",
  platform?: NodeJS.Platform,
): Promise<LiteAgentsStatus> {
  return requestLocalControl<LiteAgentsStatus>({
    dataDir,
    method: action === "status" ? "GET" : "POST",
    path: `/agents/${action}`,
    // A cold native probe can perform three bounded 90s turns before settling.
    timeoutMs: action === "enable" ? 300_000 : CLIENT_TIMEOUT_MS,
    platform,
  });
}

export function fetchLocalRoutinesStatus(dataDir: string, platform?: NodeJS.Platform): Promise<RoutinesState> {
  return requestLocalControl<RoutinesState>({
    dataDir,
    method: "GET",
    path: "/routines/status",
    platform,
  });
}

export function enableLocalRoutines(
  dataDir: string,
  caps: LocalControlSpendPatch = {},
  platform?: NodeJS.Platform,
): Promise<RoutinesState> {
  return requestLocalControl<RoutinesState>({
    dataDir,
    method: "POST",
    path: "/routines/enable",
    body: caps,
    platform,
  });
}

export function disableLocalRoutines(dataDir: string, platform?: NodeJS.Platform): Promise<RoutinesState> {
  return requestLocalControl<RoutinesState>({
    dataDir,
    method: "POST",
    path: "/routines/disable",
    body: {},
    platform,
  });
}

export function setLocalRoutineSpend(
  dataDir: string,
  caps: LocalControlSpendPatch,
  platform?: NodeJS.Platform,
): Promise<RoutinesState> {
  return requestLocalControl<RoutinesState>({
    dataDir,
    method: "POST",
    path: "/routines/spend",
    body: caps,
    platform,
  });
}

export function fetchLocalAccessStatus(dataDir: string, platform?: NodeJS.Platform): Promise<LiteAccessStatus> {
  return requestLocalControl<LiteAccessStatus>({
    dataDir,
    method: "GET",
    path: "/access/status",
    platform,
  });
}

export function setLocalAccessCeiling(
  dataDir: string,
  ceiling: FleetRung,
  platform?: NodeJS.Platform,
): Promise<LiteAccessStatus> {
  return requestLocalControl<LiteAccessStatus>({
    dataDir,
    method: "POST",
    path: "/access/ceiling",
    body: { ceiling },
    platform,
  });
}

export function updateLocalAccessRoots(
  dataDir: string,
  action: "add" | "remove" | "set",
  paths: string[],
  platform?: NodeJS.Platform,
): Promise<LiteAccessStatus> {
  return requestLocalControl<LiteAccessStatus>({
    dataDir,
    method: "POST",
    path: "/access/roots",
    body: { action, paths },
    platform,
  });
}

export function setLocalAccessGrant(
  dataDir: string,
  dispatcherId: string,
  rung: FleetRung | null,
  platform?: NodeJS.Platform,
): Promise<LiteAccessStatus> {
  return requestLocalControl<LiteAccessStatus>({
    dataDir,
    method: "POST",
    path: "/access/grants",
    body: { dispatcherId, rung },
    platform,
  });
}
export function setLocalAccessTags(
  dataDir: string,
  tags: string[],
  platform?: NodeJS.Platform,
): Promise<LiteAccessStatus> {
  return requestLocalControl<LiteAccessStatus>({
    dataDir,
    method: "POST",
    path: "/access/tags",
    body: { tags },
    platform,
  });
}


export function createLocalPairingInvite(
  dataDir: string,
  opts: { rung?: FleetRung; ttlMs?: number } = {},
  platform?: NodeJS.Platform,
): Promise<FleetPairingInviteView> {
  return requestLocalControl<FleetPairingInviteView>({
    dataDir,
    method: "POST",
    path: "/access/pair",
    body: opts,
    platform,
  });
}

export function fetchLocalPeers(dataDir: string, platform?: NodeJS.Platform): Promise<FleetPeerView[]> {
  return requestLocalControl<FleetPeerView[]>({
    dataDir,
    method: "GET",
    path: "/access/peers",
    platform,
  });
}

export function revokeLocalPeer(
  dataDir: string,
  peerId: string,
  platform?: NodeJS.Platform,
): Promise<{ revoked: boolean }> {
  return requestLocalControl<{ revoked: boolean }>({
    dataDir,
    method: "POST",
    path: "/access/peers/revoke",
    body: { peerId },
    platform,
  });
}
