/**
 * Experimental single-session native sharing, owned by MainBackend.
 *
 * Shares and redeemed guest sessions live in memory only: invite secrets and
 * guest tokens are retained solely as SHA-256 digests. Disabling the flag,
 * quitting, or disabling Remote access drops every share and disconnects every
 * guest socket immediately.
 */

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  NATIVE_SHARE_DEFAULT_TTL_MS,
  NATIVE_SHARE_MAX_GUESTS_PER_TAB,
  NATIVE_SHARE_MAX_RECORDS_PER_SHARE,
  NATIVE_SHARE_MAX_TTL_MS,
  NATIVE_SHARE_MIN_TTL_MS,
  NATIVE_SHARE_PATH_PREFIX,
  NATIVE_SHARE_TOKEN_PREFIX,
  type GuestSessionResolver,
  type NativeShareGuestAuth,
  type NativeSharePresenceEntry,
  type NativeShareRole,
  type NativeShareSummary,
} from "@omp-ui/core/native-share";
import type { RemoteState } from "@omp-ui/core/types";
import type { NativeShareRedeemResult } from "@omp-ui/server";

/** Secret bytes per invite and per guest token (256 random bits, base64url). */
const SECRET_BYTES = 32;

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

function digestHex(value: string): string {
  return digest(value).toString("hex");
}

function safeEqual(a: string, b: string): boolean {
  const left = digest(a);
  const right = digest(b);
  return timingSafeEqual(left, right);
}

function randomSecret(prefix: string): string {
  return `${prefix}${randomBytes(SECRET_BYTES).toString("base64url")}`;
}

interface GuestRecord {
  guestId: string;
  shareId: string;
  tabId: string;
  role: NativeShareRole;
  displayName: string;
  hostLabel: string;
  tokenHash: Buffer;
  connected: boolean;
  joinedAtMs: number;
}

interface ShareRecord {
  shareId: string;
  tabId: string;
  role: NativeShareRole;
  secretHash: Buffer;
  url: string;
  createdAtMs: number;
  expiresAtMs: number;
  guestIds: Set<string>;
}

export interface NativeShareManagerDeps {
  enabled(): boolean;
  remoteState(): RemoteState;
  /** Public origin seam for Phase 2 relay: given remote URLs, returns the base origin. */
  resolveShareOrigin(remoteState: RemoteState): string | null;
  hostLabel(): string;
  sessionTitle(tabId: string): string;
  /** Read-only session eligibility check, also used by the server's request gate. */
  sessionEligibility(tabId: string): ReturnType<GuestSessionResolver>;
  /** Pins approvalMode: "write" for participant shares (ADR-0038). */
  pinWriteApproval(tabId: string): Promise<void>;
  /** True when the current native session is live and has no approval gate. */
  needsWriteApprovalPin(tabId: string): boolean;
  disconnectGuest(guestId: string): void;
  disconnectShare(shareId: string): void;
  disconnectAllGuests(): void;
  publishState(shares: NativeShareSummary[]): void;
  publishPresence(tabId: string, guests: NativeSharePresenceEntry[]): void;
  /** Notifies the server to close sockets when a share or guest is revoked at the manager. */
  onRevoked?(guestIds: string[], shareIds: string[]): void;
}

export class NativeShareManager {
  readonly #shares = new Map<string, ShareRecord>();
  /** Injectable clock for deterministic expiry tests; defaults to wall time. */
  now: () => number = () => Date.now();
  readonly #guests = new Map<string, GuestRecord>();
  readonly #tokens = new Map<string, string>(); // tokenHashHex -> guestId

  constructor(private readonly deps: NativeShareManagerDeps) {}

  /** implements NativeShareAuth.enabled */
  enabled(): boolean {
    return this.deps.enabled() && this.deps.remoteState().status === "listening";
  }

  /** implements NativeShareAuth.isEligibleSession */
  readonly isEligibleSession: GuestSessionResolver = (tabId) => {
    if (!this.enabled()) return null;
    const session = this.deps.sessionEligibility(tabId);
    if (
      session === null ||
      !session.live ||
      !session.owned ||
      !session.local ||
      session.private ||
      session.chat ||
      session.mode !== "rpc"
    ) return null;
    return session;
  };

  /** implements NativeShareAuth.lookupShare — read-only, safe for unfurlers. */
  lookupShare(shareId: string): {
    shareId: string;
    hostLabel: string;
    sessionTitle: string;
    role: NativeShareRole;
  } | null {
    if (!this.enabled()) return null;
    const share = this.#shares.get(shareId);
    if (share === undefined || share.expiresAtMs <= this.now()) return null;
    if (this.isEligibleSession(share.tabId) === null) return null;
    return {
      shareId,
      hostLabel: this.deps.hostLabel(),
      sessionTitle: this.deps.sessionTitle(share.tabId),
      role: share.role,
    };
  }

  /** implements NativeShareAuth.redeem */
  redeem(req: {
    shareId: string;
    secret: string;
    displayName: string;
    role: NativeShareRole;
  }): NativeShareRedeemResult {
    if (!this.enabled()) return { status: 404, error: "Sharing is not available" };
    const share = this.#shares.get(req.shareId);
    if (share === undefined || share.expiresAtMs <= this.now() || !safeEqual(digestHex(req.secret), share.secretHash.toString("hex"))) {
      return { status: 401, error: "This share link is invalid or expired." };
    }
    if (share.role !== req.role) {
      return { status: 403, error: "This link grants a different access level." };
    }
    if (this.isEligibleSession(share.tabId) === null) {
      return { status: 404, error: "This session is no longer shareable." };
    }
    const connected = [...share.guestIds].filter((id) => this.#guests.get(id)?.connected === true).length;
    if (connected >= NATIVE_SHARE_MAX_GUESTS_PER_TAB) {
      return { status: 429, error: "This session has reached its guest limit." };
    }
    // Bound total retained records (including disconnected guests) so a
    // guest with the invite link cannot grow #guests/#tokens without limit.
    // Evict oldest disconnected records first while leaving connected ones intact.
    if (share.guestIds.size >= NATIVE_SHARE_MAX_RECORDS_PER_SHARE) {
      const evictable = [...share.guestIds]
        .map((id) => this.#guests.get(id))
        .filter((g): g is GuestRecord => g !== undefined && !g.connected)
        .sort((a, b) => a.joinedAtMs - b.joinedAtMs);
      if (evictable.length === 0) {
        return { status: 429, error: "This session has reached its guest limit." };
      }
      for (let i = 0; i < Math.max(1, evictable.length - NATIVE_SHARE_MAX_RECORDS_PER_SHARE + 2); i++) {
        this.deleteGuest(evictable[i]!.guestId);
      }
    }
    const token = randomSecret(NATIVE_SHARE_TOKEN_PREFIX);
    const guestId = randomBytes(16).toString("base64url");
    const tokenHash = digest(token);
    const guest: GuestRecord = {
      guestId,
      shareId: share.shareId,
      tabId: share.tabId,
      role: share.role,
      displayName: req.displayName,
      hostLabel: this.deps.hostLabel(),
      tokenHash,
      connected: false,
      joinedAtMs: this.now(),
    };
    this.#guests.set(guestId, guest);
    this.#tokens.set(tokenHash.toString("hex"), guestId);
    share.guestIds.add(guestId);
    this.publishAll();
    return { token, auth: this.guestAuth(guest) };
  }

  /** implements NativeShareAuth.resolveGuestToken; always re-checks session eligibility. */
  resolveGuestToken(token: string): NativeShareGuestAuth | null {
    if (!this.enabled()) return null;
    const guestId = this.#tokens.get(digestHex(token));
    if (guestId === undefined) return null;
    const guest = this.#guests.get(guestId);
    if (guest === undefined) return null;
    const share = this.#shares.get(guest.shareId);
    if (share === undefined || share.expiresAtMs <= this.now() || this.isEligibleSession(guest.tabId) === null) {
      this.revokeGuest(guestId);
      return null;
    }
    return this.guestAuth(guest);
  }

  /** implements NativeShareAuth.onGuestConnected */
  onGuestConnected(guestId: string): void {
    const guest = this.#guests.get(guestId);
    if (guest === undefined) return;
    guest.connected = true;
    this.publishAll();
  }

  /** implements NativeShareAuth.onGuestDisconnected */
  onGuestDisconnected(guestId: string): void {
    const guest = this.#guests.get(guestId);
    if (guest === undefined) return;
    guest.connected = false;
    this.publishAll();
  }

  /** Per-tab creation lock: serialize the async write-approval pin before rotating a share. */
  readonly #creating = new Map<string, Promise<unknown>>();

  /** Owner channel: create a share for one eligible native Owned session. */
  async createShare(tabId: string, role: NativeShareRole, ttlMs: number): Promise<NativeShareSummary> {
    const prior = this.#creating.get(tabId) ?? Promise.resolve();
    let release!: () => void;
    const tail = new Promise<void>((resolve) => { release = resolve; });
    const chain = prior.then(() => tail);
    this.#creating.set(tabId, chain);
    await prior;
    try {
      return await this.#createShareLocked(tabId, role, ttlMs);
    } finally {
      release();
      if (this.#creating.get(tabId) === chain) this.#creating.delete(tabId);
    }
  }

  async #createShareLocked(tabId: string, role: NativeShareRole, ttlMs: number): Promise<NativeShareSummary> {
    if (!this.enabled()) throw new Error("Enable native sharing and Remote access first.");
    const eligibility = this.isEligibleSession(tabId);
    if (eligibility === null) {
      throw new Error("Sharing requires a live, local, non-private native session.");
    }
    const effectiveTtl = Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : NATIVE_SHARE_DEFAULT_TTL_MS;
    if (effectiveTtl < NATIVE_SHARE_MIN_TTL_MS || effectiveTtl > NATIVE_SHARE_MAX_TTL_MS) {
      throw new Error("Expiry must be between 1 minute and 24 hours.");
    }
    const origin = this.deps.resolveShareOrigin(this.deps.remoteState());
    if (origin === null) throw new Error("No shareable Remote access URL is available.");
    if (role === "participant" && this.deps.needsWriteApprovalPin(tabId)) {
      await this.deps.pinWriteApproval(tabId);
    }
    // One active share per tab: re-sharing rotates the secret and drops old guests.
    this.stopShare(tabId);
    const now = this.now();
    const shareId = randomBytes(16).toString("base64url");
    const secret = randomSecret("ompui_shr_");
    const share: ShareRecord = {
      shareId,
      tabId,
      role,
      secretHash: digest(secret),
      url: `${origin.replace(/\/+$/, "")}${NATIVE_SHARE_PATH_PREFIX}${shareId}#${secret}`,
      createdAtMs: now,
      expiresAtMs: now + effectiveTtl,
      guestIds: new Set(),
    };
    this.#shares.set(shareId, share);
    this.publishAll();
    return this.summary(share);
  }

  /** Owner channel: stop all shares on one tab. */
  stopShare(tabId: string): void {
    let changed = false;
    const revokedShares: string[] = [];
    const revokedGuests: string[] = [];
    for (const share of [...this.#shares.values()]) {
      if (share.tabId !== tabId) continue;
      revokedShares.push(share.shareId);
      this.#shares.delete(share.shareId);
      for (const guestId of share.guestIds) {
        revokedGuests.push(guestId);
        this.deleteGuest(guestId);
      }
      changed = true;
    }
    for (const guestId of revokedGuests) this.deps.disconnectGuest(guestId);
    for (const shareId of revokedShares) this.deps.disconnectShare(shareId);
    this.deps.onRevoked?.(revokedGuests, revokedShares);
    if (changed) this.publishAll();
  }

  /** Owner channel: revoke one guest and close its sockets. */
  kickGuest(guestId: string): void {
    const guest = this.#guests.get(guestId);
    if (guest === undefined) return;
    this.deps.disconnectGuest(guestId);
    this.revokeGuest(guestId);
    this.publishAll();
  }

  /** Lists active shares (owner only). */
  list(): NativeShareSummary[] {
    this.pruneExpired();
    return [...this.#shares.values()].map((share) => this.summary(share));
  }

  /** Called when the flag is turned off, Remote access stops, or the app quits. */
  clearAll(): void {
    if (this.#shares.size === 0 && this.#guests.size === 0) return;
    this.deps.disconnectAllGuests();
    this.#shares.clear();
    this.#guests.clear();
    this.#tokens.clear();
    this.publishAll();
  }

  /** Revokes any share whose session became ineligible or expired. */
  revokeIneligible(): void {
    let changed = false;
    const revokedShares: string[] = [];
    const revokedGuests: string[] = [];
    for (const share of [...this.#shares.values()]) {
      if (share.expiresAtMs > this.now() && this.isEligibleSession(share.tabId) !== null) continue;
      revokedShares.push(share.shareId);
      this.#shares.delete(share.shareId);
      for (const guestId of share.guestIds) {
        revokedGuests.push(guestId);
        this.deleteGuest(guestId);
      }
      changed = true;
    }
    for (const guest of [...this.#guests.values()]) {
      if (this.#shares.has(guest.shareId)) continue;
      revokedGuests.push(guest.guestId);
      this.deleteGuest(guest.guestId);
      changed = true;
    }
    for (const guestId of revokedGuests) this.deps.disconnectGuest(guestId);
    for (const shareId of revokedShares) this.deps.disconnectShare(shareId);
    this.deps.onRevoked?.(revokedGuests, revokedShares);
    if (changed) this.publishAll();
  }

  private pruneExpired(): void {
    const revokedShares: string[] = [];
    const revokedGuests: string[] = [];
    for (const share of [...this.#shares.values()]) {
      if (share.expiresAtMs > this.now()) continue;
      revokedShares.push(share.shareId);
      this.deps.disconnectShare(share.shareId);
      this.#shares.delete(share.shareId);
      for (const guestId of share.guestIds) {
        revokedGuests.push(guestId);
        this.deleteGuest(guestId);
      }
    }
    if (revokedShares.length === 0) return;
    this.deps.onRevoked?.(revokedGuests, revokedShares);
    this.publishAll();
  }

  private deleteGuest(guestId: string): void {
    const guest = this.#guests.get(guestId);
    if (guest === undefined) return;
    this.#guests.delete(guestId);
    this.#tokens.delete(guest.tokenHash.toString("hex"));
    this.#shares.get(guest.shareId)?.guestIds.delete(guestId);
  }

  private revokeGuest(guestId: string): void {
    this.deps.disconnectGuest(guestId);
    this.deleteGuest(guestId);
    this.publishAll();
  }

  private guestAuth(guest: GuestRecord): NativeShareGuestAuth {
    return {
      kind: "guest",
      guestId: guest.guestId,
      shareId: guest.shareId,
      tabId: guest.tabId,
      role: guest.role,
      displayName: guest.displayName,
      hostLabel: guest.hostLabel,
      credentialDigest: guest.tokenHash.toString("hex"),
    };
  }

  private summary(share: ShareRecord): NativeShareSummary {
    return {
      shareId: share.shareId,
      tabId: share.tabId,
      role: share.role,
      url: share.url,
      createdAtMs: share.createdAtMs,
      expiresAtMs: share.expiresAtMs,
      guests: [...share.guestIds]
        .map((id) => this.#guests.get(id))
        .filter((guest): guest is GuestRecord => guest !== undefined)
        .map((guest) => ({
          guestId: guest.guestId,
          displayName: guest.displayName,
          connected: guest.connected,
          joinedAtMs: guest.joinedAtMs,
        })),
    };
  }

  private publishAll(): void {
    const shares = this.list();
    this.deps.publishState(shares);
    const byTab = new Map<string, NativeSharePresenceEntry[]>();
    for (const share of shares) {
      byTab.set(
        share.tabId,
        share.guests.map((g) => ({
          guestId: g.guestId,
          displayName: g.displayName,
          role: share.role,
        })),
      );
    }
    for (const [tabId, guests] of byTab) this.deps.publishPresence(tabId, guests);
  }

  /** Sends current presence for one tab (used on WS connect/disconnect). */
  publishTabPresence(tabId: string): void {
    const entries: NativeSharePresenceEntry[] = [];
    for (const share of this.#shares.values()) {
      if (share.tabId !== tabId) continue;
      for (const guestId of share.guestIds) {
        const guest = this.#guests.get(guestId);
        if (guest !== undefined) {
          entries.push({ guestId, displayName: guest.displayName, role: share.role });
        }
      }
    }
    this.deps.publishPresence(tabId, entries);
  }
}

/** Origin seam: scheme+host of the primary remote URL, with no token query. */
export function resolveShareOrigin(remoteState: RemoteState, publicBaseUrlOverride?: string | null): string | null {
  const raw = publicBaseUrlOverride ?? (remoteState.status === "listening" ? remoteState.urls[0] : null);
  if (!raw) return null;
  try {
    return new URL(raw).origin;
  } catch {
    return null;
  }
}

export const NATIVE_SHARE_TTL_CHOICES = {
  "1h": 60 * 60 * 1000,
  "4h": NATIVE_SHARE_DEFAULT_TTL_MS,
  "24h": NATIVE_SHARE_MAX_TTL_MS,
} as const;
