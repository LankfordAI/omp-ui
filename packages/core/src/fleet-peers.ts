/**
 * Fleet per-peer identities & one-time pairing invites: the shared, pure half.
 * Zero `node:` imports — the renderer imports this module through the
 * `@omp-ui/core/fleet-peers` subpath; the persisted peer store and in-memory
 * pairing invite manager live in `fleet-peer-store.ts`.
 */

import {
  CONTROL_CHARS,
  FLEET_LABEL_MAX,
  FLEET_RUNGS,
  isUnsafeFleetId,
  type FleetRung,
} from "./fleet";

export const FLEET_PEER_TOKEN_PREFIX = "ompui_peer_";
export const FLEET_PAIR_PATH = "/fleet/pair/redeem";
export const FLEET_PAIR_QUERY_PARAM = "pair";
export const FLEET_PAIR_DEFAULT_TTL_MS = 10 * 60 * 1000;
export const FLEET_PAIR_MIN_TTL_MS = 30 * 1000;
export const FLEET_PAIR_MAX_TTL_MS = 24 * 60 * 60 * 1000;

/** Peer ids are 128 random bits, base64url (22 characters). */
export const FLEET_PEER_ID_PATTERN = /^[A-Za-z0-9_-]{22}$/;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;
const INSTANCE_ID_MAX = 128;
const PAIRING_CODE_MAX = 256;
const RETURN_INVITE_URL_MAX = 2048;

export interface FleetPeerRecord {
  peerId: string;           // 128-bit base64url id (22 chars)
  instanceId: string;       // bound dispatcher instanceId
  label: string;            // dispatcher hostname/nickname
  tokenHash: string;        // sha256 hex of peer token; never broadcast
  /** This credential cannot open a regular Fleet, browser or renderer socket. */
  agentOnly?: true;
  rung: FleetRung;          // granted rung (effective = min(rung, ceiling))
  createdAt: string;
  lastSeenAt: string | null;
  revokedAt: string | null;
}

/** Broadcast-safe projection of a peer (never includes tokenHash). */
export type FleetPeerView = Omit<FleetPeerRecord, "tokenHash">;

export interface FleetPairingInviteView {
  presetRung: FleetRung;
  expiresAt: string;
  code: string;
  urls: string[];
}

export interface FleetReturnInviteOffer {
  url: string; // pairing URL with ?pair=CODE on the joiner
  label: string;
  instanceId: string;
}

export interface FleetPendingReturnInvite extends FleetReturnInviteOffer {
  id: string;
  receivedAt: string;
}

export interface FleetPairRedeemRequest {
  pairingCode: string;
  instanceId: string;
  agentOnly?: true;
  label: string;
  returnInvite?: FleetReturnInviteOffer | null;
}

export interface FleetPairRedeemResponse {
  peerToken: string;
  peerId: string;
  agentOnly?: true;
  memberInstanceId: string;
  effectiveRung: FleetRung;
  ceiling: FleetRung;
}

/** Local-only redemption result. Only the host's credential store accepts this. */
export interface RedeemedFleetCredential {
  localId: string;
  receipt: FleetPairRedeemResponse;
}

/** Non-secret selector for one owner's protected direct connection. */
export interface PeerCredentialRef {
  credentialRef: string;
  hostId: string;
  origin: string;
  tlsFingerprint: string;
}

/** Strips `tokenHash` so peer rows can be broadcast safely. */
export function redactFleetPeer(record: FleetPeerRecord): FleetPeerView {
  return {
    peerId: record.peerId,
    ...(record.agentOnly ? { agentOnly: true } : {}),
    instanceId: record.instanceId,
    label: record.label,
    rung: record.rung,
    createdAt: record.createdAt,
    lastSeenAt: record.lastSeenAt,
    revokedAt: record.revokedAt,
  };
}

const PEER_RECORD_KEYS: readonly string[] = [
  "peerId",
  "instanceId",
  "label",
  "tokenHash",
  "agentOnly",
  "rung",
  "createdAt",
  "lastSeenAt",
  "revokedAt",
];

function isNonEmptyBoundedString(value: unknown, maxLen: number): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= maxLen &&
    !CONTROL_CHARS.test(value)
  );
}

/** Strict shape guard for a persisted peer record; anything else is dropped on load. */
export function isFleetPeerRecord(value: unknown): value is FleetPeerRecord {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  if (Object.keys(v).some((k) => !PEER_RECORD_KEYS.includes(k))) return false;
  if (typeof v.peerId !== "string" || !FLEET_PEER_ID_PATTERN.test(v.peerId)) return false;
  if (!isNonEmptyBoundedString(v.instanceId, INSTANCE_ID_MAX) || isUnsafeFleetId(v.instanceId)) return false;
  if (typeof v.label !== "string" || CONTROL_CHARS.test(v.label) || [...v.label].length > FLEET_LABEL_MAX) {
    return false;
  }
  if (typeof v.tokenHash !== "string" || !SHA256_HEX_PATTERN.test(v.tokenHash)) return false;
  if (v.agentOnly !== undefined && v.agentOnly !== true) return false;
  if (typeof v.rung !== "string" || !FLEET_RUNGS.includes(v.rung as FleetRung)) return false;
  if (typeof v.createdAt !== "string" || v.createdAt === "") return false;
  if (v.lastSeenAt !== null && (typeof v.lastSeenAt !== "string" || v.lastSeenAt === "")) return false;
  if (v.revokedAt !== null && (typeof v.revokedAt !== "string" || v.revokedAt === "")) return false;
  return true;
}

const REDEEM_REQUEST_KEYS: readonly string[] = [
  "pairingCode",
  "instanceId",
  "agentOnly",
  "label",
  "returnInvite",
];

const RETURN_INVITE_KEYS: readonly string[] = ["url", "label", "instanceId"];

function assertPlainObject(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function rejectUnknownKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  label: string,
): void {
  const unknown = Object.keys(value).find((k) => !allowed.includes(k));
  if (unknown !== undefined) throw new Error(`${label} contains unknown field ${unknown}`);
}

function parseInstanceId(value: unknown, field: string): string {
  if (typeof value !== "string") throw new Error(`${field} must be a string`);
  const trimmed = value.trim();
  if (
    trimmed === "" ||
    trimmed.length > INSTANCE_ID_MAX ||
    CONTROL_CHARS.test(trimmed) ||
    isUnsafeFleetId(trimmed)
  ) {
    throw new Error(`${field} must be a valid non-empty instance id`);
  }
  return trimmed;
}

function parseLabel(value: unknown, field: string): string {
  if (typeof value !== "string") throw new Error(`${field} must be a string`);
  const trimmed = value.trim();
  if (trimmed === "" || CONTROL_CHARS.test(trimmed) || [...trimmed].length > FLEET_LABEL_MAX) {
    throw new Error(`${field} must be 1 to ${FLEET_LABEL_MAX} characters without control characters`);
  }
  return trimmed;
}

function parseReturnInviteOffer(value: unknown): FleetReturnInviteOffer {
  const raw = assertPlainObject(value, "returnInvite");
  rejectUnknownKeys(raw, RETURN_INVITE_KEYS, "returnInvite");
  if (typeof raw.url !== "string") throw new Error("returnInvite.url must be a string");
  const urlText = raw.url.trim();
  if (urlText === "" || urlText.length > RETURN_INVITE_URL_MAX || CONTROL_CHARS.test(urlText)) {
    throw new Error("returnInvite.url must be a valid http(s) pairing URL");
  }
  let parsed: URL;
  try {
    parsed = new URL(urlText);
  } catch {
    throw new Error("returnInvite.url must be a valid http(s) pairing URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("returnInvite.url must start with http:// or https://");
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new Error("returnInvite.url must not carry credentials");
  }
  if (parsed.hostname === "") {
    throw new Error("returnInvite.url must name a host");
  }
  const pairParam = parsed.searchParams.get(FLEET_PAIR_QUERY_PARAM);
  if (pairParam === null || pairParam === "" || pairParam.length > PAIRING_CODE_MAX || CONTROL_CHARS.test(pairParam)) {
    throw new Error(`returnInvite.url must include a non-empty ?${FLEET_PAIR_QUERY_PARAM}= code`);
  }
  const instanceId = parseInstanceId(raw.instanceId, "returnInvite.instanceId");
  const label = parseLabel(raw.label, "returnInvite.label");
  return { url: urlText, label, instanceId };
}

/** Strict parser for `POST /fleet/pair/redeem` JSON bodies. */
export function parseFleetPairRedeemRequest(value: unknown): FleetPairRedeemRequest {
  const raw = assertPlainObject(value, "pairing redeem request");
  rejectUnknownKeys(raw, REDEEM_REQUEST_KEYS, "pairing redeem request");
  if (typeof raw.pairingCode !== "string") {
    throw new Error("pairingCode must be a string");
  }
  const pairingCode = raw.pairingCode.trim();
  if (pairingCode === "" || pairingCode.length > PAIRING_CODE_MAX || CONTROL_CHARS.test(pairingCode)) {
    throw new Error("pairingCode must be a non-empty string without control characters");
  }
  const instanceId = parseInstanceId(raw.instanceId, "instanceId");
  const label = parseLabel(raw.label, "label");
  if (raw.agentOnly !== undefined) {
    if (raw.agentOnly !== true || raw.returnInvite !== undefined) throw new Error("invalid agent-only pairing");
    return { pairingCode, instanceId, label, agentOnly: true };
  }
  if (raw.returnInvite === undefined) {
    return { pairingCode, instanceId, label };
  }
  if (raw.returnInvite === null) {
    return { pairingCode, instanceId, label, returnInvite: null };
  }
  return {
    pairingCode,
    instanceId,
    label,
    returnInvite: parseReturnInviteOffer(raw.returnInvite),
  };
}
