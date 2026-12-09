import type { IncomingMessage } from "node:http";
import { WebSocket } from "ws";
import {
  decodeBinaryEvent,
  decodeFrameDelivery,
  makeFrameAck,
  makeClientNotifyFrame,
  makeClientRequestFrame,
  parseServerFrame,
  REMOTE_COOKIE,
  REMOTE_CLOSE_REVOKED,
  REMOTE_FRAME_KEY_PARAM,
  REMOTE_FRAME_WS_PATH,
  REMOTE_WS_PATH,
} from "./protocol";
import {
  REMOTE_CONNECT_TIMEOUT_MS,
  REMOTE_FRAME_RETRY_INITIAL_MS,
  dispatchRemoteListeners,
  isCredentialClose,
  nextFrameRetryDelay,
} from "./transport-core";
import {
  FLEET_PAIR_PATH,
  FLEET_PEER_TOKEN_PREFIX,
  type FleetPairRedeemRequest,
  type FleetPairRedeemResponse,
} from "@omp-ui/core/fleet-peers";
import { FLEET_RUNGS, type FleetRung } from "@omp-ui/core/fleet";
import {
  createPinnedHttpsAgent,
  pinnedHttpsRequest,
  TlsFingerprintMismatchError,
} from "./tls";

/**
 * The dial-out half of the remote transport (issue #416): one omp-ui's main
 * process joining another's embedded server. A Node port of the browser client
 * in desktop/src/web/remote-backend.ts — same frames, same pending map, same
 * close semantics — with the credential carried as a Bearer header instead of
 * a cookie or query parameter.
 */

export interface InstanceClient {
  request<Result>(channel: string, args: unknown[]): Promise<Result>;
  notify(channel: string, args: unknown[]): void;
  /** Every event the remote fans out, JSON or binary-decoded; binary payloads arrive as Uint8Array. */
  onEvent(cb: (channel: string, args: unknown[]) => void | Promise<void>): void;
  /** Fires once, after open. `code` is the WS close code; `reason` its text. */
  onClose(cb: (code: number, reason: string) => void): void;
  close(): void;
}

export type InstanceConnectFailure =
  | { kind: "unauthorized" }
  | { kind: "unreachable"; message: string }
  | { kind: "tls-mismatch"; message: string; expected: string; actual: string | null };

const TLS_MISMATCH_MESSAGE = "certificate fingerprint changed — re-verify in Edit";

export class InstanceConnectError extends Error {
  constructor(readonly failure: InstanceConnectFailure) {
    super(failure.kind === "unauthorized" ? "credential rejected" : failure.message);
    this.name = "InstanceConnectError";
  }
}

function tlsMismatchFailure(err: unknown): InstanceConnectFailure | null {
  if (err instanceof TlsFingerprintMismatchError) {
    return {
      kind: "tls-mismatch",
      message: TLS_MISMATCH_MESSAGE,
      expected: err.expected,
      actual: err.actual,
    };
  }
  return null;
}

const DEFAULT_CONNECT_TIMEOUT_MS = REMOTE_CONNECT_TIMEOUT_MS;

/**
 * Dials the reliable and paired frame streams with `Authorization: Bearer credential`.
 * Resolves once both are open; rejects with InstanceConnectError. Never throws synchronously.
 */
export function connectInstanceClient(
  origin: string,
  credential: string,
  opts: { timeoutMs?: number; tlsFingerprint?: string | null } = {},
): Promise<InstanceClient> {
  return new Promise<InstanceClient>((resolve, reject) => {
    const headers = { authorization: `Bearer ${credential}` };
    const base = origin.replace(/^http/, "ws");
    const usePinnedTls =
      origin.startsWith("https://") &&
      typeof opts.tlsFingerprint === "string" &&
      opts.tlsFingerprint.length > 0;
    const makeWsOpts = () =>
      usePinnedTls
        ? { headers, agent: createPinnedHttpsAgent(opts.tlsFingerprint!) }
        : { headers };
    let ws: WebSocket;
    try {
      ws = new WebSocket(`${base}${REMOTE_WS_PATH}`, makeWsOpts());
    } catch (err) {
      reject(new InstanceConnectError({
        kind: "unreachable",
        message: err instanceof Error ? err.message : String(err),
      }));
      return;
    }
    const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
    const eventCbs: Array<(channel: string, args: unknown[]) => void | Promise<void>> = [];
    const closeCbs: Array<(code: number, reason: string) => void> = [];
    let nextId = 1;
    let opened = false;
    let stopped = false;
    let failure: InstanceConnectFailure | null = null;
    let frameKey: string | null = null;
    let frames: WebSocket | null = null;
    let retry: NodeJS.Timeout | undefined;
    let frameTimer: NodeJS.Timeout | undefined;
    let retryDelay = REMOTE_FRAME_RETRY_INITIAL_MS;

    const stopFrames = (): void => {
      clearTimeout(retry);
      clearTimeout(frameTimer);
      retry = undefined;
      const socket = frames;
      frames = null;
      if (socket !== null && socket.readyState !== WebSocket.CLOSED) socket.terminate();
    };

    const stop = (): void => {
      stopped = true;
      clearTimeout(timer);
      stopFrames();
      if (ws.readyState !== WebSocket.CLOSED) ws.terminate();
    };

    const timer = setTimeout(() => {
      failure = { kind: "unreachable", message: "timed out waiting for remote frame stream" };
      stop();
    }, opts.timeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS);

    // Invoke local sinks together. Relay sinks hand off synchronously; each downstream
    // server pair owns its own credit, rather than lending it to this upstream socket.
    const dispatch = (channel: string, args: unknown[]): void | Promise<void> =>
      dispatchRemoteListeners(eventCbs, (cb) => cb(channel, args));

    const ready = (): void => {
      if (opened || stopped || ws.readyState !== WebSocket.OPEN || frames?.readyState !== WebSocket.OPEN) return;
      opened = true;
      clearTimeout(timer);
      resolve({
        request<Result>(channel: string, args: unknown[]): Promise<Result> {
          return new Promise<Result>((res, rej) => {
            if (stopped || ws.readyState !== WebSocket.OPEN) {
              rej(new Error("remote connection lost"));
              return;
            }
            const id = nextId++;
            // Like IPC, requests have no arbitrary timeout; close settles every outstanding call.
            pending.set(id, { resolve: (value) => res(value as Result), reject: rej });
            ws.send(JSON.stringify(makeClientRequestFrame(id, channel, args)));
          });
        },
        notify(channel, args) {
          if (!stopped && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify(makeClientNotifyFrame(channel, args)));
          }
        },
        onEvent(cb) {
          eventCbs.push(cb);
        },
        onClose(cb) {
          closeCbs.push(cb);
        },
        close() {
          stopped = true;
          stopFrames();
          if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.close(1000);
        },
      });
    };

    const scheduleFrames = (): void => {
      if (stopped || ws.readyState !== WebSocket.OPEN || retry !== undefined) return;
      retry = setTimeout(() => {
        retry = undefined;
        connectFrames();
      }, retryDelay);
      retryDelay = nextFrameRetryDelay(retryDelay);
    };

    const connectFrames = (): void => {
      if (stopped || ws.readyState !== WebSocket.OPEN || frameKey === null || frames !== null) return;
      const socket = new WebSocket(
        `${base}${REMOTE_FRAME_WS_PATH}?${REMOTE_FRAME_KEY_PARAM}=${frameKey}`,
        makeWsOpts(),
      );
      frames = socket;
      frameTimer = setTimeout(() => socket.terminate(), DEFAULT_CONNECT_TIMEOUT_MS);
      socket.on("open", () => {
        if (stopped || frames !== socket) {
          socket.terminate();
          return;
        }
        clearTimeout(frameTimer);
        retryDelay = REMOTE_FRAME_RETRY_INITIAL_MS;
        ready();
      });
      socket.on("message", (raw: Buffer, isBinary: boolean) => {
        if (!isBinary || stopped || frames !== socket) return;
        const decoded = decodeFrameDelivery(raw);
        if (decoded === null) return;
        void Promise.resolve(dispatch(decoded.channel, [decoded.tabId, decoded.payload])).then(() => {
          if (!stopped && frames === socket && ws.readyState === WebSocket.OPEN && socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify(makeFrameAck(decoded.id)));
          }
        });
      });
      socket.on("unexpected-response", (_req, res: IncomingMessage) => {
        res.resume();
        // Only the initial pairing proves the credential. Afterwards the server also
        // answers 401 for a retired pairing key (its reliable socket closed first), so
        // retry and let the reliable socket's own close report a real revocation.
        if (res.statusCode === 401 && frames === socket && !opened) {
          failure = { kind: "unauthorized" };
          stop();
        } else {
          socket.terminate();
        }
      });
      socket.on("error", (err: Error) => {
        const mismatch = tlsMismatchFailure(err);
        if (mismatch !== null) {
          failure = mismatch;
          stop();
        }
        // Otherwise close schedules an independent retry; an HTTP 401 above instead tears down the pair.
      });
      socket.on("close", (code) => {
        if (frames !== socket) return;
        clearTimeout(frameTimer);
        frames = null;
        if (isCredentialClose(code)) {
          failure = { kind: "unauthorized" };
          stop();
          return;
        }
        scheduleFrames();
      });
    };

    ws.on("unexpected-response", (_req, res: IncomingMessage) => {
      failure = res.statusCode === 401
        ? { kind: "unauthorized" }
        : { kind: "unreachable", message: `HTTP ${res.statusCode ?? "?"}` };
      res.resume();
      stop();
    });

    ws.on("error", (err: Error) => {
      const mismatch = tlsMismatchFailure(err);
      if (mismatch !== null) {
        failure = mismatch;
        return;
      }
      if (failure === null) failure = { kind: "unreachable", message: err.message };
    });

    ws.on("message", (raw: Buffer, isBinary: boolean) => {
      if (stopped) return;
      if (isBinary) {
        const decoded = decodeBinaryEvent(raw);
        if (decoded) void dispatch(decoded.channel, [decoded.tabId, decoded.payload]);
        return;
      }
      let frame: unknown;
      try {
        frame = JSON.parse(raw.toString("utf8"));
      } catch {
        return;
      }
      const parsed = parseServerFrame(frame);
      if (parsed === null) return;
      if (parsed.t === "frames") {
        if (frameKey === null) {
          frameKey = parsed.key;
          connectFrames();
        }
        return;
      }
      if (parsed.t === "ev") {
        void dispatch(parsed.ch, parsed.args);
        return;
      }
      const entry = pending.get(parsed.id);
      if (!entry) return;
      pending.delete(parsed.id);
      if (parsed.ok === true) entry.resolve(parsed.value);
      else entry.reject(new Error(parsed.message));
    });

    ws.on("close", (code: number, reasonBuf: Buffer) => {
      stopped = true;
      clearTimeout(timer);
      stopFrames();
      for (const [, entry] of pending) entry.reject(new Error("remote connection lost"));
      pending.clear();
      if (!opened) {
        reject(new InstanceConnectError(failure ?? { kind: "unreachable", message: `closed before paired open (${code})` }));
        return;
      }
      const unauthorized = failure?.kind === "unauthorized";
      for (const cb of closeCbs) cb(unauthorized ? REMOTE_CLOSE_REVOKED : code, unauthorized ? "credential rejected" : reasonBuf.toString("utf8"));
    });

    ws.on("open", ready);
  });
}

/**
 * POSTs the password form exactly as the login page does and returns the
 * credential the server set in its cookie. 401 → "Wrong password."; 429 →
 * "Too many attempts. Try again in Ns."; anything else → the status text.
 */
interface HttpPostResult {
  status: number;
  statusText: string;
  contentType: string;
  retryAfter: string | null;
  setCookies: string[];
  bodyText: string;
}

async function postToOrigin(
  origin: string,
  urlPath: string,
  contentType: string,
  body: string,
  tlsFingerprint?: string | null,
): Promise<HttpPostResult> {
  const fullUrl = `${origin}${urlPath}`;
  const usePinnedTls =
    origin.startsWith("https://") &&
    typeof tlsFingerprint === "string" &&
    tlsFingerprint.length > 0;
  if (usePinnedTls) {
    const res = await pinnedHttpsRequest(fullUrl, tlsFingerprint, {
      method: "POST",
      headers: { "content-type": contentType },
      body,
    });
    const rawCt = res.headers["content-type"];
    const rawRetry = res.headers["retry-after"];
    const rawSetCookie = res.headers["set-cookie"];
    return {
      status: res.status,
      statusText: res.statusText,
      contentType: Array.isArray(rawCt) ? (rawCt[0] ?? "") : (rawCt ?? ""),
      retryAfter: Array.isArray(rawRetry) ? (rawRetry[0] ?? null) : (rawRetry ?? null),
      setCookies: Array.isArray(rawSetCookie) ? rawSetCookie : rawSetCookie ? [rawSetCookie] : [],
      bodyText: res.body.toString("utf8"),
    };
  }
  const response = await fetch(fullUrl, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": contentType },
    body,
  });
  return {
    status: response.status,
    statusText: response.statusText,
    contentType: response.headers.get("content-type") ?? "",
    retryAfter: response.headers.get("retry-after"),
    setCookies: response.headers.getSetCookie(),
    bodyText: await response.text(),
  };
}

export async function signInForCredential(
  origin: string,
  password: string,
  opts: { tlsFingerprint?: string | null } = {},
): Promise<string> {
  let response: HttpPostResult;
  try {
    response = await postToOrigin(
      origin,
      "/login",
      "application/x-www-form-urlencoded",
      new URLSearchParams({ password }).toString(),
      opts.tlsFingerprint,
    );
  } catch (err) {
    const mismatch = tlsMismatchFailure(err);
    if (mismatch !== null) throw new InstanceConnectError(mismatch);
    throw new Error(
      `could not reach ${origin}: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    );
  }
  if (response.status === 401) {
    // A password-enabled remote answers the form with its login page; a token-only remote has
    // no /login route and falls through to the bare text 401 (server/index.ts).
    const html = response.contentType.includes("text/html");
    throw new Error(
      html ? "Wrong password." : "the remote has no sign-in password — join with its access token instead",
    );
  }
  if (response.status === 429) {
    const retryAfter = response.retryAfter ?? "?";
    throw new Error(`Too many attempts. Try again in ${retryAfter}s.`);
  }
  if (response.status !== 302) {
    throw new Error(
      `sign-in failed: HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ""}`,
    );
  }
  for (const cookie of response.setCookies) {
    if (!cookie.startsWith(`${REMOTE_COOKIE}=`)) continue;
    const raw = cookie.slice(REMOTE_COOKIE.length + 1);
    const end = raw.indexOf(";");
    return decodeURIComponent(end === -1 ? raw : raw.slice(0, end));
  }
  throw new Error("sign-in succeeded but the remote set no credential cookie");
}

function isFleetRung(value: unknown): value is FleetRung {
  return typeof value === "string" && (FLEET_RUNGS as readonly string[]).includes(value);
}

function parseRedeemResponse(body: unknown): FleetPairRedeemResponse | null {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return null;
  const r = body as Record<string, unknown>;
  if (
    typeof r.peerToken !== "string" ||
    !r.peerToken.startsWith(FLEET_PEER_TOKEN_PREFIX) ||
    r.peerToken.length <= FLEET_PEER_TOKEN_PREFIX.length
  ) {
    return null;
  }
  if (typeof r.peerId !== "string" || r.peerId === "") return null;
  if (typeof r.memberInstanceId !== "string" || r.memberInstanceId === "") return null;
  if (!isFleetRung(r.effectiveRung) || !isFleetRung(r.ceiling)) return null;
  return {
    peerToken: r.peerToken,
    peerId: r.peerId,
    memberInstanceId: r.memberInstanceId,
    effectiveRung: r.effectiveRung,
    ceiling: r.ceiling,
  };
}

function readErrorField(bodyText: string): string | null {
  try {
    const parsed: unknown = JSON.parse(bodyText);
    if (parsed !== null && typeof parsed === "object" && "error" in parsed && typeof parsed.error === "string") {
      const msg = parsed.error.trim();
      return msg === "" ? null : msg;
    }
  } catch {
    // Non-JSON error body (e.g., older remote returning plain text 401/404).
  }
  return null;
}

/**
 * Exchanges a one-time Fleet pairing code for a per-peer token via
 * `POST /fleet/pair/redeem`. Maps HTTP and network errors into clear messages.
 */
export async function redeemFleetPairingCode(
  origin: string,
  req: FleetPairRedeemRequest,
  opts: { tlsFingerprint?: string | null } = {},
): Promise<FleetPairRedeemResponse> {
  let response: HttpPostResult;
  try {
    response = await postToOrigin(
      origin,
      FLEET_PAIR_PATH,
      "application/json",
      JSON.stringify(req),
      opts.tlsFingerprint,
    );
  } catch (err) {
    const mismatch = tlsMismatchFailure(err);
    if (mismatch !== null) throw new InstanceConnectError(mismatch);
    throw new Error(
      `could not reach ${origin}: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    );
  }
  if (response.status === 429) {
    const retryAfter = response.retryAfter ?? "?";
    throw new Error(`Too many attempts. Try again in ${retryAfter}s.`);
  }
  if (response.status === 404) {
    throw new Error("this remote does not support one-time Fleet pairing codes — upgrade it or join with a token/password");
  }
  if (response.status === 401) {
    if (!response.contentType.includes("application/json")) {
      // An older peer without /fleet/pair/redeem falls through to the unauthenticated plain-text 401.
      throw new Error("this remote does not support one-time Fleet pairing codes — upgrade it or join with a token/password");
    }
    const reason = readErrorField(response.bodyText);
    throw new Error(reason ?? "Pairing code invalid or expired.");
  }
  if (response.status === 403) {
    const reason = readErrorField(response.bodyText);
    throw new Error(reason ?? "Pairing was refused by the remote.");
  }
  if (response.status !== 200) {
    const reason = readErrorField(response.bodyText);
    throw new Error(
      reason ?? `pairing failed: HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ""}`,
    );
  }
  let body: unknown;
  try {
    body = JSON.parse(response.bodyText);
  } catch {
    throw new Error("pairing failed: remote returned a malformed JSON response");
  }
  const parsed = parseRedeemResponse(body);
  if (parsed === null) {
    throw new Error("pairing failed: remote returned an unexpected pairing payload");
  }
  return parsed;
}
