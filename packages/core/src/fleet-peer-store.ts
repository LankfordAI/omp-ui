import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import * as fs from "node:fs";
import { writeTextAtomic } from "./atomic-write";
import {
  CONTROL_CHARS,
  FLEET_LABEL_MAX,
  FLEET_RUNGS,
  fleetRungRank,
  isUnsafeFleetId,
  type FleetRung,
} from "./fleet";
import {
  FLEET_PAIR_DEFAULT_TTL_MS,
  FLEET_PAIR_MAX_TTL_MS,
  FLEET_PAIR_MIN_TTL_MS,
  FLEET_PEER_TOKEN_PREFIX,
  isFleetPeerRecord,
  redactFleetPeer,
  type FleetPeerRecord,
  type FleetPeerView,
} from "./fleet-peers";

/**
 * Persisted Fleet peer identities (`fleet-peers.json`, mode 0600) and the
 * in-memory one-time pairing invite manager.
 *
 * Only SHA-256 digests of peer tokens are persisted; raw tokens are returned
 * once at creation/redemption. Pairing invite codes live strictly in memory
 * and are single-use and TTL-bounded.
 */

interface FleetPeersFile {
  schemaVersion: 1;
  peers: FleetPeerRecord[];
}

interface PeerEntry {
  record: FleetPeerRecord;
  /** SHA-256 of the peer token, raw bytes. */
  hash: Buffer;
}

const LAST_SEEN_THROTTLE_MS = 60_000;

function sha256Buffer(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

function clampRungToCeiling(rung: FleetRung, ceiling: FleetRung): FleetRung {
  return fleetRungRank(rung) <= fleetRungRank(ceiling) ? rung : ceiling;
}

export interface CreateFleetPeerInput {
  instanceId: string;
  label: string;
  rung: FleetRung;
}

export class FleetPeerStore {
  private readonly entries: PeerEntry[] = [];
  private readonly lastSeenWrittenMs = new Map<string, number>();

  constructor(private readonly file: string) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      return;
    }
    const peers = (parsed as Partial<FleetPeersFile> | null)?.peers;
    if (!Array.isArray(peers)) return;
    for (const raw of peers) {
      if (!isFleetPeerRecord(raw)) continue;
      if (this.entries.some((e) => e.record.peerId === raw.peerId)) continue;
      const record: FleetPeerRecord = { ...raw };
      this.entries.push({ record, hash: Buffer.from(record.tokenHash, "hex") });
    }
  }

  /** 0600: hashes open nothing on their own, but peer records stay private to the user. */
  private save(): void {
    const data: FleetPeersFile = {
      schemaVersion: 1,
      peers: this.entries.map((e) => ({ ...e.record })),
    };
    writeTextAtomic(this.file, `${JSON.stringify(data, null, 2)}\n`, 0o600);
  }

  private entry(peerId: string): PeerEntry {
    const found = this.entries.find((e) => e.record.peerId === peerId);
    if (!found) throw new Error(`unknown fleet peer ${peerId}`);
    return found;
  }

  /** Active (non-revoked) peers by default; pass `{ includeRevoked: true }` for audit views. */
  list(opts?: { includeRevoked?: boolean }): FleetPeerView[] {
    const includeRevoked = opts?.includeRevoked === true;
    const out: FleetPeerView[] = [];
    for (const e of this.entries) {
      if (!includeRevoked && e.record.revokedAt !== null) continue;
      out.push(redactFleetPeer(e.record));
    }
    return out;
  }

  /** Returns the active (non-revoked) peer with `peerId`, or null. */
  get(peerId: string): FleetPeerView | null {
    const found = this.entries.find((e) => e.record.peerId === peerId);
    if (!found || found.record.revokedAt !== null) return null;
    return redactFleetPeer(found.record);
  }

  /** Returns the most recently created active peer for `instanceId`, or null. */
  getByInstanceId(instanceId: string): FleetPeerView | null {
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const rec = this.entries[i].record;
      if (rec.revokedAt === null && rec.instanceId === instanceId) {
        return redactFleetPeer(rec);
      }
    }
    return null;
  }

  /**
   * Constant-time match over SHA-256 digests across ALL entries (including revoked).
   * Returns null if no entry matches or the matched peer is revoked.
   * Updates `lastSeenAt` (throttled to avoid disk churn).
   */
  match(token: string, nowMs: number = Date.now()): FleetPeerView | null {
    if (token === "") return null;
    const given = sha256Buffer(token);
    let found: PeerEntry | null = null;
    for (const e of this.entries) {
      if (timingSafeEqual(e.hash, given) && found === null) {
        found = e;
      }
    }
    if (found === null || found.record.revokedAt !== null) return null;
    this.touchLastSeen(found.record.peerId, nowMs);
    return redactFleetPeer(found.record);
  }

  /** Adds a pre-built peer record (validated). */
  add(record: FleetPeerRecord): FleetPeerView {
    if (!isFleetPeerRecord(record)) {
      throw new Error("invalid fleet peer record");
    }
    if (this.entries.some((e) => e.record.peerId === record.peerId)) {
      throw new Error(`fleet peer ${record.peerId} already exists`);
    }
    const copy: FleetPeerRecord = { ...record };
    this.entries.push({ record: copy, hash: Buffer.from(copy.tokenHash, "hex") });
    this.save();
    return redactFleetPeer(copy);
  }

  /** Mints a new peer id + token, persists only the SHA-256 hash, and returns the raw token once. */
  createPeer(input: CreateFleetPeerInput, nowMs: number = Date.now()): { peer: FleetPeerView; token: string } {
    const instanceId = input.instanceId.trim();
    if (
      instanceId === "" ||
      instanceId.length > 128 ||
      CONTROL_CHARS.test(instanceId) ||
      isUnsafeFleetId(instanceId)
    ) {
      throw new Error("invalid peer instanceId");
    }
    const label = [...input.label.trim()].slice(0, FLEET_LABEL_MAX).join("");
    if (label === "" || CONTROL_CHARS.test(label)) {
      throw new Error("invalid peer label");
    }
    if (!FLEET_RUNGS.includes(input.rung)) {
      throw new Error(`invalid fleet rung ${String(input.rung)}`);
    }
    const peerId = randomBytes(16).toString("base64url");
    const token = `${FLEET_PEER_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
    const hash = sha256Buffer(token);
    const record: FleetPeerRecord = {
      peerId,
      instanceId,
      label,
      tokenHash: hash.toString("hex"),
      rung: input.rung,
      createdAt: new Date(nowMs).toISOString(),
      lastSeenAt: null,
      revokedAt: null,
    };
    this.entries.push({ record, hash });
    this.save();
    return { peer: redactFleetPeer(record), token };
  }

  setRung(peerId: string, rung: FleetRung): FleetPeerView {
    if (!FLEET_RUNGS.includes(rung)) {
      throw new Error(`invalid fleet rung ${String(rung)}`);
    }
    const entry = this.entry(peerId);
    if (entry.record.revokedAt !== null) {
      throw new Error(`fleet peer ${peerId} is revoked`);
    }
    entry.record = { ...entry.record, rung };
    this.save();
    return redactFleetPeer(entry.record);
  }

  /** Marks a peer revoked, persists, and returns the redacted record (or null if unknown). */
  revoke(peerId: string, nowMs: number = Date.now()): FleetPeerView | null {
    const found = this.entries.find((e) => e.record.peerId === peerId);
    if (!found) return null;
    if (found.record.revokedAt === null) {
      found.record = { ...found.record, revokedAt: new Date(nowMs).toISOString() };
      this.lastSeenWrittenMs.delete(peerId);
      this.save();
    }
    return redactFleetPeer(found.record);
  }

  /** Updates `lastSeenAt`, throttled to at most once per minute per peer to avoid disk churn. */
  touchLastSeen(peerId: string, nowMs: number = Date.now()): void {
    const found = this.entries.find((e) => e.record.peerId === peerId);
    if (!found || found.record.revokedAt !== null) return;
    const prev = this.lastSeenWrittenMs.get(peerId);
    if (prev !== undefined && nowMs - prev < LAST_SEEN_THROTTLE_MS) return;
    this.lastSeenWrittenMs.set(peerId, nowMs);
    found.record = { ...found.record, lastSeenAt: new Date(nowMs).toISOString() };
    this.save();
  }
}

interface FleetPairingInvite {
  codeHash: Buffer;
  presetRung: FleetRung;
  expiresAtMs: number;
  singleUse: true;
  used: boolean;
}

export interface CreatePairingInviteOptions {
  presetRung: FleetRung;
  ceiling: FleetRung;
  ttlMs?: number | null;
  nowMs?: number;
}

export interface CreatedPairingInvite {
  code: string;
  presetRung: FleetRung;
  expiresAtMs: number;
}

export type RedeemPairingInviteResult =
  | { ok: true; rung: FleetRung }
  | { ok: false; status: 401 | 403; reason: string };

/**
 * In-memory-only single-use pairing invite manager.
 * Invite codes are never written to disk; digests are compared in constant time.
 */
export class FleetPairingInviteManager {
  private readonly invites: FleetPairingInvite[] = [];

  private sweep(nowMs: number): void {
    for (let i = this.invites.length - 1; i >= 0; i--) {
      if (this.invites[i].used || this.invites[i].expiresAtMs <= nowMs) {
        this.invites.splice(i, 1);
      }
    }
  }

  create(opts: CreatePairingInviteOptions): CreatedPairingInvite {
    if (!FLEET_RUNGS.includes(opts.presetRung)) {
      throw new Error(`invalid preset rung ${String(opts.presetRung)}`);
    }
    if (!FLEET_RUNGS.includes(opts.ceiling)) {
      throw new Error(`invalid ceiling rung ${String(opts.ceiling)}`);
    }
    const nowMs = opts.nowMs ?? Date.now();
    this.sweep(nowMs);

    const rawTtl = opts.ttlMs ?? FLEET_PAIR_DEFAULT_TTL_MS;
    if (typeof rawTtl !== "number" || !Number.isFinite(rawTtl)) {
      throw new Error("pairing invite ttlMs must be a finite number");
    }
    const ttlMs = Math.min(FLEET_PAIR_MAX_TTL_MS, Math.max(FLEET_PAIR_MIN_TTL_MS, Math.floor(rawTtl)));
    const presetRung = clampRungToCeiling(opts.presetRung, opts.ceiling);
    const code = randomBytes(32).toString("base64url");
    const expiresAtMs = nowMs + ttlMs;

    this.invites.push({
      codeHash: sha256Buffer(code),
      presetRung,
      expiresAtMs,
      singleUse: true,
      used: false,
    });

    return { code, presetRung, expiresAtMs };
  }

  redeem(code: string, currentCeiling: FleetRung, nowMs: number = Date.now()): RedeemPairingInviteResult {
    this.sweep(nowMs);
    if (code === "") {
      return { ok: false, status: 401, reason: "invalid or expired pairing code" };
    }
    const given = sha256Buffer(code);
    let matchedIndex = -1;
    for (let i = 0; i < this.invites.length; i++) {
      if (timingSafeEqual(this.invites[i].codeHash, given) && matchedIndex === -1) {
        matchedIndex = i;
      }
    }
    if (matchedIndex === -1) {
      return { ok: false, status: 401, reason: "invalid or expired pairing code" };
    }
    const invite = this.invites[matchedIndex];
    if (invite.used || invite.expiresAtMs <= nowMs) {
      this.invites.splice(matchedIndex, 1);
      return { ok: false, status: 401, reason: "invalid or expired pairing code" };
    }
    invite.used = true;
    this.invites.splice(matchedIndex, 1);
    const rung = clampRungToCeiling(invite.presetRung, currentCeiling);
    return { ok: true, rung };
  }

  /** Number of currently live, unexpired invites (useful for diagnostics/tests). */
  size(nowMs: number = Date.now()): number {
    this.sweep(nowMs);
    return this.invites.length;
  }
}
