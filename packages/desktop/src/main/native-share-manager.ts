/**
 * Experimental single-session native sharing, owned by MainBackend.
 *
 * Invite links and redeemed guest sessions persist in `native-shares.json`
 * (mode 0600) storing ONLY SHA-256 hex digests of invite secrets and guest
 * tokens. Copyable `#secret` URLs live in RAM only for links created during the
 * current process run and are never written to disk or broadcast to remote WS
 * sinks.
 */

import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import {
  NATIVE_SHARE_DEFAULT_TTL_MS,
  NATIVE_SHARE_MAX_CHAT_CHARS,
  NATIVE_SHARE_MAX_CHAT_MESSAGES,
  NATIVE_SHARE_MAX_GUESTS_PER_TAB,
  NATIVE_SHARE_MAX_LINKS_PER_TAB,
  NATIVE_SHARE_MAX_RECORDS_PER_SHARE,
  NATIVE_SHARE_MAX_TTL_MS,
  NATIVE_SHARE_MIN_TTL_MS,
  NATIVE_SHARE_PATH_PREFIX,
  NATIVE_SHARE_TOKEN_PREFIX,
  formatChatDigest,
  parseShareLabel,
  parseShareMaxUses,
  resolveShareOriginFromState,
  type GuestSessionResolver,
  type GuestUploadHandle,
  type GuestUploadRequest,
  type NativeShareChatMessage,
  type NativeShareCreateOptions,
  type NativeShareCreateResult,
  type NativeShareGuestAuth,
  type NativeShareGuestSummary,
  type NativeShareLinkSummary,
  type NativeSharePresenceEntry,
  type NativeShareProjectSummary,
  type NativeShareQueueOwners,
  type NativeShareRole,
  type NativeShareScopeKind,
  type NativeShareTabSummary,
} from "@omp-ui/core/native-share";
import { NativeShareQueueLedger } from "@omp-ui/core/native-share-queue";
import {
  clearAllGuestUploads,
  clearTabGuestUploads,
  writeGuestUpload,
  type GuestUploadDiskEntry,
} from "@omp-ui/core";
import type { RemoteState } from "@omp-ui/core/types";
import type {
  NativeShareGuestTokenStatus,
  NativeShareLookupInfo,
  NativeShareRedeemResult,
} from "@omp-ui/server";
import {
  loadNativeShares,
  saveNativeShares,
  type NativeSharesFile,
  type PersistedNativeShareGuest,
  type PersistedNativeShareLink,
} from "./native-share-store";

/** Secret bytes per invite and per guest token (256 random bits, base64url). */
const SECRET_BYTES = 32;

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

function digestHex(value: string): string {
  return digest(value).toString("hex");
}

function safeEqualHex(a: string, b: string): boolean {
  const left = digest(a);
  const right = digest(b);
  return timingSafeEqual(left, right);
}

function randomSecret(prefix: string): string {
  return `${prefix}${randomBytes(SECRET_BYTES).toString("base64url")}`;
}

export type NativeShareSessionStatus = "live-eligible" | "dormant-eligible" | "ineligible";

/**
 * Classifies an `OwnedSessionRecord` + optional live entry kind for Native Live Share.
 * Uses loose null checks on optional fields (`movedTo`, `settledAtMs`) because freshly
 * spawned sessions omit `movedTo` (`undefined`) until `Registry.load()` normalizes it.
 */
export function classifyNativeShareSessionStatus(
  record:
    | {
        mode: string;
        private?: boolean;
        chat?: boolean;
        movedTo?: unknown;
        settledAtMs?: number | null;
      }
    | undefined,
  liveEntryKind: string | undefined,
): NativeShareSessionStatus {
  if (
    record === undefined ||
    record.mode !== "rpc-ui" ||
    record.private === true ||
    record.chat === true ||
    record.movedTo != null ||
    record.settledAtMs != null
  ) {
    return "ineligible";
  }
  return liveEntryKind === "rpc-ui" ? "live-eligible" : "dormant-eligible";
}

function makeProjectKey(instanceId: string | null, projectCwd: string): string {
  return `${instanceId ?? "local"}\0${projectCwd}`;
}

interface GuestRecord {
  guestId: string;
  shareId: string | null;
  scopeKind: NativeShareScopeKind;
  tabId: string;
  projectCwd?: string;
  instanceId?: string | null;
  projectName?: string;
  /** Last tab viewed by a project-scoped guest (for per-tab presence). */
  viewedTabId?: string | null;
  role: NativeShareRole;
  displayName: string;
  hostLabel: string;
  tokenHash: Buffer;
  connected: boolean;
  joinedAtMs: number;
  expiresAtMs: number;
}

interface LinkRecord {
  shareId: string;
  scopeKind: NativeShareScopeKind;
  tabId: string;
  projectCwd?: string;
  instanceId?: string | null;
  projectName?: string;
  role: NativeShareRole;
  label: string;
  secretHash: Buffer;
  maxUses: number | null;
  usesCount: number;
  createdAtMs: number;
  expiresAtMs: number;
}

export interface NativeShareProjectInfo {
  projectCwd: string;
  instanceId: string | null;
  projectName: string;
  /** Currently live eligible tabIds in this project (for ADR-0038 write pinning). */
  liveEligibleTabIds: string[];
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
  /** 3-state session status distinguishing live, dormant (post-restart), and ineligible tabs. */
  sessionStatus(tabId: string): NativeShareSessionStatus;
  /** Pins approvalMode: "write" for participant shares/promotions (ADR-0038). */
  pinWriteApproval(tabId: string): Promise<void>;
  /** True when the current native session is live and has no approval gate. */
  needsWriteApprovalPin(tabId: string): boolean;
  /** Disconnects a guest's sockets. Pass `reason = "going-away"` for temporary 1001 close. */
  disconnectGuest(guestId: string, reason?: string): void;
  /** Disconnects all guest sockets. Pass `reason = "going-away"` for temporary 1001 close. */
  disconnectAllGuests(reason?: string): void;
  /** Updates live WS auth context for `guestId` and pushes a newly projected state frame. */
  refreshGuestRole(guestId: string, role: NativeShareRole): void;
  /** Clears `shareId` on live WS auth contexts for `guestId` when its link is revoked with keep-guests. */
  detachGuestLink?: (guestId: string) => void;
  /** Resolves a registered project (local or joined remote) for project-scoped shares. */
  resolveProject?: (projectCwd: string, instanceId: string | null) => NativeShareProjectInfo | null;
  publishState(tabs: NativeShareTabSummary[]): void;
  publishProjectsState?: (projects: NativeShareProjectSummary[]) => void;
  publishPresence(tabId: string, guests: NativeSharePresenceEntry[]): void;
  publishChat?: (tabId: string, message: NativeShareChatMessage) => void;
  publishChatDelivered?: (tabId: string, messageIds: string[]) => void;
  publishQueueOwners?: (tabId: string, owners: NativeShareQueueOwners) => void;
  /** Optional path to `native-shares.json` for atomic 0600 persistence. */
  storeFile?: string;
}

export class NativeShareManager {
  readonly #links = new Map<string, LinkRecord>();
  /** Copyable `#secret` values for links created during this process run only (never persisted). */
  readonly #liveSecrets = new Map<string, string>();
  /** Bounded in-memory human chat messages per tab (never persisted to session .jsonl). */
  readonly #chatByTab = new Map<string, NativeShareChatMessage[]>();
  /** In-flight `<chat>` digests awaiting omp RPC response ack, keyed by tabId -> cmdId -> { messageIds, expiresAtMs }. */
  readonly #pendingDigestsByTab = new Map<string, Map<string, { messageIds: string[]; expiresAtMs: number }>>();
  /** Per-tab session-scoped guest uploads. */
  readonly #uploadsByTab = new Map<string, Map<string, GuestUploadDiskEntry>>();
  readonly #uploadBytesByTab = new Map<string, number>();
  /** Per-tab FIFO queue ownership ledger. */
  readonly queueLedger = new NativeShareQueueLedger();
  /** Injectable clock for deterministic expiry tests; defaults to wall time. */
  now: () => number = () => Date.now();
  readonly #guests = new Map<string, GuestRecord>();
  readonly #tokens = new Map<string, string>(); // tokenHashHex -> guestId
  /** Per-tab lock serializing async write-approval pinning across createShare / setGuestRole. */
  readonly #creating = new Map<string, Promise<unknown>>();
  /** Per-tab stop/clear generation to cancel in-flight async operations. */
  readonly #tabGeneration = new Map<string, number>();
  #globalGeneration = 0;
  /** Tracks tabs whose presence was last published as non-empty so stop/expiry clears them. */
  readonly #publishedPresenceTabs = new Set<string>();
  #expiryTimer: ReturnType<typeof setTimeout> | null = null;
  /** True when initial load hit a non-ENOENT I/O read error; prevents clobbering an unreadable file. */
  #loadUnreadable = false;

  constructor(private readonly deps: NativeShareManagerDeps) {
    if (deps.storeFile) {
      this.#loadFromDisk(deps.storeFile);
    }
  }

  #loadFromDisk(file: string): void {
    const { data: loaded, error, errorKind } = loadNativeShares(file, this.now());
    if (error !== null) {
      if (errorKind === "read") this.#loadUnreadable = true;
      console.error(`[native-share] failed to load ${file}: ${error}`);
      return;
    }
    for (const l of loaded.links) {
      this.#links.set(l.shareId, {
        shareId: l.shareId,
        scopeKind: l.scopeKind ?? "tab",
        tabId: l.tabId,
        projectCwd: l.projectCwd,
        instanceId: l.instanceId,
        projectName: l.projectName,
        role: l.role,
        label: l.label,
        secretHash: Buffer.from(l.secretHashHex, "hex"),
        maxUses: l.maxUses,
        usesCount: l.usesCount,
        createdAtMs: l.createdAtMs,
        expiresAtMs: l.expiresAtMs,
      });
    }
    for (const g of loaded.guests) {
      const tokenHash = Buffer.from(g.tokenHashHex, "hex");
      this.#guests.set(g.guestId, {
        guestId: g.guestId,
        shareId: g.shareId,
        scopeKind: g.scopeKind ?? "tab",
        tabId: g.tabId,
        projectCwd: g.projectCwd,
        instanceId: g.instanceId,
        projectName: g.projectName,
        viewedTabId: null,
        role: g.role,
        displayName: g.displayName,
        hostLabel: g.hostLabel,
        tokenHash,
        connected: false,
        joinedAtMs: g.joinedAtMs,
        expiresAtMs: g.expiresAtMs,
      });
      this.#tokens.set(g.tokenHashHex, g.guestId);
    }
    this.#scheduleExpiryTimer();
  }

  #persist(force = false): void {
    const file = this.deps.storeFile;
    if (!file) return;
    if (this.#loadUnreadable && !force) {
      return;
    }
    const links: PersistedNativeShareLink[] = [];
    for (const l of this.#links.values()) {
      links.push({
        shareId: l.shareId,
        scopeKind: l.scopeKind,
        tabId: l.tabId,
        ...(l.projectCwd !== undefined
          ? { projectCwd: l.projectCwd, instanceId: l.instanceId ?? null }
          : {}),
        ...(l.projectName !== undefined ? { projectName: l.projectName } : {}),
        role: l.role,
        label: l.label,
        secretHashHex: l.secretHash.toString("hex"),
        maxUses: l.maxUses,
        usesCount: l.usesCount,
        createdAtMs: l.createdAtMs,
        expiresAtMs: l.expiresAtMs,
      });
    }
    const guests: PersistedNativeShareGuest[] = [];
    for (const g of this.#guests.values()) {
      guests.push({
        guestId: g.guestId,
        shareId: g.shareId,
        scopeKind: g.scopeKind,
        tabId: g.tabId,
        ...(g.projectCwd !== undefined
          ? { projectCwd: g.projectCwd, instanceId: g.instanceId ?? null }
          : {}),
        ...(g.projectName !== undefined ? { projectName: g.projectName } : {}),
        role: g.role,
        displayName: g.displayName,
        hostLabel: g.hostLabel,
        tokenHashHex: g.tokenHash.toString("hex"),
        joinedAtMs: g.joinedAtMs,
        expiresAtMs: g.expiresAtMs,
      });
    }
    const data: NativeSharesFile = { schemaVersion: 2, links, guests };
    try {
      saveNativeShares(file, data);
      this.#loadUnreadable = false;
    } catch (err) {
      console.error(
        `[native-share] failed to persist ${file}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /** implements NativeShareAuth.enabled */
  enabled(): boolean {
    return this.deps.enabled() && this.deps.remoteState().status === "listening";
  }

  /**
   * implements NativeShareAuth.isEligibleSession
   * Reports both live-eligible (`live: true`) and dormant-eligible (`live: false`)
   * sessions so `guestCanAccessTab(..., { allowDormant: true })` can authorize
   * `tab:viewed` on sleeping project tabs while all live channels stay denied.
   */
  readonly isEligibleSession: GuestSessionResolver = (tabId) => {
    if (!this.enabled()) return null;
    const status = this.deps.sessionStatus(tabId);
    if (status !== "live-eligible" && status !== "dormant-eligible") return null;
    const session = this.deps.sessionEligibility(tabId);
    if (
      session === null ||
      !session.owned ||
      !session.local ||
      session.private ||
      session.chat ||
      session.mode !== "rpc"
    ) {
      return null;
    }
    return { ...session, live: status === "live-eligible" && session.live };
  };

  #scopeKeyOf(record: { scopeKind: NativeShareScopeKind; tabId: string; projectCwd?: string; instanceId?: string | null }): string {
    return record.scopeKind === "project"
      ? `project:${makeProjectKey(record.instanceId ?? null, record.projectCwd ?? "")}`
      : `tab:${record.tabId}`;
  }

  #isProjectEligible(projectCwd: string | undefined, instanceId: string | null | undefined): NativeShareProjectInfo | null {
    if (!projectCwd) return null;
    return this.deps.resolveProject?.(projectCwd, instanceId ?? null) ?? null;
  }

  #isGuestValidLive(guest: GuestRecord): boolean {
    if (guest.expiresAtMs <= this.now()) return false;
    if (guest.scopeKind === "project") {
      return this.#isProjectEligible(guest.projectCwd, guest.instanceId) !== null;
    }
    const session = this.isEligibleSession(guest.tabId);
    if (session === null || !session.live) return false;
    if (guest.role === "participant" && this.deps.needsWriteApprovalPin(guest.tabId)) return false;
    return true;
  }

  #isGuestSocketPermitted(guest: GuestRecord): boolean {
    if (guest.expiresAtMs <= this.now()) return false;
    if (guest.scopeKind === "project") {
      return this.#isProjectEligible(guest.projectCwd, guest.instanceId) !== null;
    }
    const status = this.deps.sessionStatus(guest.tabId);
    if (status === "dormant-eligible") {
      return true;
    }
    const session = this.isEligibleSession(guest.tabId);
    if (status !== "live-eligible" || session === null || !session.live) return false;
    if (guest.role === "participant" && this.deps.needsWriteApprovalPin(guest.tabId)) return false;
    return true;
  }

  #isLinkValidLive(link: LinkRecord): boolean {
    if (link.expiresAtMs <= this.now()) return false;
    if (link.maxUses !== null && link.usesCount >= link.maxUses) return false;
    if (link.scopeKind === "project") {
      return this.#isProjectEligible(link.projectCwd, link.instanceId) !== null;
    }
    const session = this.isEligibleSession(link.tabId);
    if (session === null || !session.live) return false;
    if (link.role === "participant" && this.deps.needsWriteApprovalPin(link.tabId)) return false;
    return true;
  }

  #connectedCountForScope(scopeKey: string): number {
    let count = 0;
    for (const g of this.#guests.values()) {
      if (this.#scopeKeyOf(g) === scopeKey && g.connected) count += 1;
    }
    return count;
  }

  #guestsForScope(scopeKey: string): GuestRecord[] {
    const out: GuestRecord[] = [];
    for (const g of this.#guests.values()) {
      if (this.#scopeKeyOf(g) === scopeKey) out.push(g);
    }
    return out;
  }

  #usableLinksForScope(scopeKey: string): LinkRecord[] {
    const out: LinkRecord[] = [];
    for (const l of this.#links.values()) {
      if (this.#scopeKeyOf(l) === scopeKey && (l.maxUses === null || l.usesCount < l.maxUses)) {
        out.push(l);
      }
    }
    return out;
  }

  /** implements NativeShareAuth.isGuestActive — re-checks guest expiry, record, and live eligibility. */
  isGuestActive(auth: NativeShareGuestAuth): boolean {
    if (!this.enabled()) return false;
    const guest = this.#guests.get(auth.guestId);
    if (guest === undefined) return false;
    if (guest.scopeKind === "tab" && guest.tabId !== auth.tabId) return false;
    return this.#isGuestValidLive(guest);
  }

  /** implements NativeShareAuth.isGuestSocketAllowed — true when active OR paused/hibernated. */
  isGuestSocketAllowed(auth: NativeShareGuestAuth): boolean {
    if (!this.enabled()) return false;
    const guest = this.#guests.get(auth.guestId);
    if (guest === undefined) return false;
    if (guest.scopeKind === "tab" && guest.tabId !== auth.tabId) return false;
    return this.#isGuestSocketPermitted(guest);
  }

  /** implements NativeShareAuth.canConnectGuest — enforces per-scope connected guest cap on WS upgrade. */
  canConnectGuest(guestId: string): boolean {
    if (!this.enabled()) return false;
    const guest = this.#guests.get(guestId);
    if (guest === undefined || !this.#isGuestSocketPermitted(guest)) return false;
    if (guest.connected) return true;
    return this.#connectedCountForScope(this.#scopeKeyOf(guest)) < NATIVE_SHARE_MAX_GUESTS_PER_TAB;
  }

  /** implements NativeShareAuth.lookupShare — read-only, safe for unfurlers. */
  lookupShare(shareId: string): NativeShareLookupInfo | null {
    if (!this.enabled()) return null;
    const link = this.#links.get(shareId);
    if (link === undefined) return null;
    if (link.expiresAtMs <= this.now()) return null;
    if (link.maxUses !== null && link.usesCount >= link.maxUses) return null;
    if (link.scopeKind === "project") {
      const proj = this.#isProjectEligible(link.projectCwd, link.instanceId);
      if (proj === null) return null;
      return {
        status: "active",
        shareId,
        hostLabel: this.deps.hostLabel(),
        sessionTitle: proj.projectName,
        role: link.role,
        scopeKind: "project",
      };
    }
    const status = this.deps.sessionStatus(link.tabId);
    if (status === "dormant-eligible") {
      return {
        status: "paused",
        hostLabel: this.deps.hostLabel(),
        sessionTitle: this.deps.sessionTitle(link.tabId),
        scopeKind: "tab",
      };
    }
    if (status !== "live-eligible" || !this.isEligibleSession(link.tabId)?.live) return null;
    if (link.role === "participant" && this.deps.needsWriteApprovalPin(link.tabId)) return null;
    return {
      status: "active",
      shareId,
      hostLabel: this.deps.hostLabel(),
      sessionTitle: this.deps.sessionTitle(link.tabId),
      role: link.role,
      scopeKind: "tab",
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
    const link = this.#links.get(req.shareId);
    if (
      link === undefined ||
      link.expiresAtMs <= this.now() ||
      !safeEqualHex(digestHex(req.secret), link.secretHash.toString("hex"))
    ) {
      return { status: 401, error: "This share link is invalid or expired." };
    }
    if (link.maxUses !== null && link.usesCount >= link.maxUses) {
      return { status: 410, error: "This share link has reached its use limit." };
    }
    if (link.role !== req.role) {
      return { status: 403, error: "This link grants a different access level." };
    }
    if (!this.#isLinkValidLive(link)) {
      return { status: 404, error: "This session is no longer shareable." };
    }
    const scopeKey = this.#scopeKeyOf(link);
    if (this.#connectedCountForScope(scopeKey) >= NATIVE_SHARE_MAX_GUESTS_PER_TAB) {
      return { status: 429, error: "This share has reached its guest limit." };
    }
    const scopeGuests = this.#guestsForScope(scopeKey);
    if (scopeGuests.length >= NATIVE_SHARE_MAX_RECORDS_PER_SHARE) {
      const evictable = scopeGuests
        .filter((g) => !g.connected)
        .sort((a, b) => a.joinedAtMs - b.joinedAtMs);
      const evictCount = scopeGuests.length - NATIVE_SHARE_MAX_RECORDS_PER_SHARE + 1;
      if (evictable.length < evictCount) {
        return { status: 429, error: "This share has reached its guest limit." };
      }
      for (let i = 0; i < evictCount; i++) {
        this.#deleteGuest(evictable[i]!.guestId);
      }
    }

    const projInfo =
      link.scopeKind === "project"
        ? this.#isProjectEligible(link.projectCwd, link.instanceId)
        : null;
    const token = randomSecret(NATIVE_SHARE_TOKEN_PREFIX);
    const guestId = randomBytes(16).toString("base64url");
    const tokenHash = digest(token);
    const guest: GuestRecord = {
      guestId,
      shareId: link.shareId,
      scopeKind: link.scopeKind,
      tabId: link.tabId,
      projectCwd: link.projectCwd,
      instanceId: link.instanceId,
      projectName: projInfo?.projectName ?? link.projectName,
      viewedTabId: null,
      role: link.role,
      displayName: req.displayName,
      hostLabel: this.deps.hostLabel(),
      tokenHash,
      connected: false,
      joinedAtMs: this.now(),
      expiresAtMs: link.expiresAtMs,
    };
    link.usesCount += 1;
    this.#guests.set(guestId, guest);
    this.#tokens.set(tokenHash.toString("hex"), guestId);
    this.#persist();
    this.#scheduleExpiryTimer();
    this.publishAll();
    return { token, auth: this.#guestAuth(guest) };
  }

  /** implements NativeShareAuth.resolveGuestTokenStatus; distinguishes active, paused/hibernated, and invalid. */
  resolveGuestTokenStatus(token: string): NativeShareGuestTokenStatus | null {
    if (!this.enabled()) return null;
    const guestId = this.#tokens.get(digestHex(token));
    if (guestId === undefined) return null;
    const guest = this.#guests.get(guestId);
    if (guest === undefined) return null;
    if (guest.expiresAtMs <= this.now()) {
      this.#deleteGuest(guestId);
      this.#persist();
      this.deps.disconnectGuest(guestId, "share-expired");
      this.publishAll();
      return null;
    }
    if (guest.scopeKind === "project") {
      if (this.#isProjectEligible(guest.projectCwd, guest.instanceId) === null) return null;
      return { status: "active", auth: this.#guestAuth(guest) };
    }
    const status = this.deps.sessionStatus(guest.tabId);
    if (status === "dormant-eligible") {
      return {
        status: "paused",
        auth: this.#guestAuth(guest),
        hostLabel: guest.hostLabel,
        sessionTitle: this.deps.sessionTitle(guest.tabId),
      };
    }
    if (status !== "live-eligible" || !this.isEligibleSession(guest.tabId)?.live) {
      return null;
    }
    if (guest.role === "participant" && this.deps.needsWriteApprovalPin(guest.tabId)) {
      return null;
    }
    return { status: "active", auth: this.#guestAuth(guest) };
  }

  /** implements NativeShareAuth.resolveGuestToken; always re-checks guest expiry and session eligibility. */
  resolveGuestToken(token: string): NativeShareGuestAuth | null {
    const resolved = this.resolveGuestTokenStatus(token);
    return resolved?.status === "active" ? resolved.auth : null;
  }

  /** Tracks which tab a project-scoped guest is currently viewing (for per-tab presence). */
  setGuestViewedTab(guestId: string, tabId: string): void {
    const guest = this.#guests.get(guestId);
    if (guest === undefined || guest.scopeKind !== "project") return;
    if (guest.viewedTabId === tabId) return;
    const prev = guest.viewedTabId;
    guest.viewedTabId = tabId;
    if (prev) this.publishTabPresence(prev);
    this.publishTabPresence(tabId);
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

  async #withTabLock<T>(tabId: string, fn: () => Promise<T>): Promise<T> {
    const prior = this.#creating.get(tabId) ?? Promise.resolve();
    let release!: () => void;
    const tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chain = prior.then(() => tail);
    this.#creating.set(tabId, chain);
    await prior;
    try {
      return await fn();
    } finally {
      release();
      if (this.#creating.get(tabId) === chain) this.#creating.delete(tabId);
    }
  }

  /** Owner channel: create an invite link for one eligible native Owned session. */
  async createShare(
    tabId: string,
    role: NativeShareRole,
    ttlMs: number,
    opts?: NativeShareCreateOptions,
  ): Promise<NativeShareCreateResult> {
    return this.#withTabLock(tabId, () => this.#createShareLocked(tabId, role, ttlMs, opts));
  }

  async #createShareLocked(
    tabId: string,
    role: NativeShareRole,
    ttlMs: number,
    opts?: NativeShareCreateOptions,
  ): Promise<NativeShareCreateResult> {
    if (!this.enabled()) throw new Error("Enable native sharing and Remote access first.");
    const initialStatus = this.deps.sessionStatus(tabId);
    if (initialStatus !== "live-eligible" && initialStatus !== "dormant-eligible") {
      throw new Error("Sharing requires a non-private, non-chat native session on this computer or a joined Fleet host.");
    }
    const label = parseShareLabel(opts?.label);
    if (label === null) {
      throw new Error("Share label must be at most 64 characters with no control characters.");
    }
    const maxUses = parseShareMaxUses(opts?.maxUses);
    if (maxUses === "invalid") {
      throw new Error("Use limit must be empty (unlimited) or a whole number from 1 to 1000.");
    }
    const effectiveTtl = Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : NATIVE_SHARE_DEFAULT_TTL_MS;
    if (effectiveTtl < NATIVE_SHARE_MIN_TTL_MS || effectiveTtl > NATIVE_SHARE_MAX_TTL_MS) {
      throw new Error("Expiry must be between 1 minute and 30 days.");
    }
    this.#pruneExpired();
    const scopeKey = `tab:${tabId}`;
    if (this.#usableLinksForScope(scopeKey).length >= NATIVE_SHARE_MAX_LINKS_PER_TAB) {
      throw new Error(`A session can have at most ${NATIVE_SHARE_MAX_LINKS_PER_TAB} active share links.`);
    }
    if (this.deps.resolveShareOrigin(this.deps.remoteState()) === null) {
      throw new Error("No shareable Remote access URL is available.");
    }
    const tabGen = this.#tabGeneration.get(tabId) ?? 0;
    const globalGen = this.#globalGeneration;
    if (role === "participant" && this.deps.needsWriteApprovalPin(tabId)) {
      await this.deps.pinWriteApproval(tabId);
    }
    const postStatus = this.deps.sessionStatus(tabId);
    if (
      !this.enabled() ||
      this.#globalGeneration !== globalGen ||
      (this.#tabGeneration.get(tabId) ?? 0) !== tabGen ||
      (postStatus !== "live-eligible" && postStatus !== "dormant-eligible") ||
      (role === "participant" && postStatus === "live-eligible" && this.deps.needsWriteApprovalPin(tabId))
    ) {
      throw new Error("Native sharing was disabled while creating the share.");
    }
    const origin = this.deps.resolveShareOrigin(this.deps.remoteState());
    if (origin === null) throw new Error("No shareable Remote access URL is available.");
    if (this.#usableLinksForScope(scopeKey).length >= NATIVE_SHARE_MAX_LINKS_PER_TAB) {
      throw new Error(`A session can have at most ${NATIVE_SHARE_MAX_LINKS_PER_TAB} active share links.`);
    }

    const now = this.now();
    const shareId = randomBytes(16).toString("base64url");
    const secret = randomSecret("ompui_shr_");
    const link: LinkRecord = {
      shareId,
      scopeKind: "tab",
      tabId,
      role,
      label,
      secretHash: digest(secret),
      maxUses,
      usesCount: 0,
      createdAtMs: now,
      expiresAtMs: now + effectiveTtl,
    };
    this.#links.set(shareId, link);
    this.#liveSecrets.set(shareId, secret);
    this.#persist();
    this.#scheduleExpiryTimer();
    this.publishAll();
    const url = this.#computeLinkUrl(shareId) ?? `${origin.replace(/\/+$/, "")}${NATIVE_SHARE_PATH_PREFIX}${shareId}#${secret}`;
    return { link: this.#linkSummary(link), url };
  }

  /** Owner channel: create a project-scoped invite link (host-started sessions only). */
  async createProjectShare(
    projectCwd: string,
    instanceId: string | null,
    role: NativeShareRole,
    ttlMs: number,
    opts?: NativeShareCreateOptions,
  ): Promise<NativeShareCreateResult> {
    const lockKey = `project:${makeProjectKey(instanceId, projectCwd)}`;
    return this.#withTabLock(lockKey, async () => {
      if (!this.enabled()) throw new Error("Enable native sharing and Remote access first.");
      const proj = this.#isProjectEligible(projectCwd, instanceId);
      if (proj === null) {
        throw new Error("Project is not available for live sharing.");
      }
      const label = parseShareLabel(opts?.label);
      if (label === null) {
        throw new Error("Share label must be at most 64 characters with no control characters.");
      }
      const maxUses = parseShareMaxUses(opts?.maxUses);
      if (maxUses === "invalid") {
        throw new Error("Use limit must be empty (unlimited) or a whole number from 1 to 1000.");
      }
      const effectiveTtl = Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : NATIVE_SHARE_DEFAULT_TTL_MS;
      if (effectiveTtl < NATIVE_SHARE_MIN_TTL_MS || effectiveTtl > NATIVE_SHARE_MAX_TTL_MS) {
        throw new Error("Expiry must be between 1 minute and 30 days.");
      }
      this.#pruneExpired();
      if (this.#usableLinksForScope(lockKey).length >= NATIVE_SHARE_MAX_LINKS_PER_TAB) {
        throw new Error(`A project can have at most ${NATIVE_SHARE_MAX_LINKS_PER_TAB} active share links.`);
      }
      if (this.deps.resolveShareOrigin(this.deps.remoteState()) === null) {
        throw new Error("No shareable Remote access URL is available.");
      }
      const globalGen = this.#globalGeneration;
      if (role === "participant") {
        for (const tabId of proj.liveEligibleTabIds) {
          if (this.deps.needsWriteApprovalPin(tabId)) {
            await this.deps.pinWriteApproval(tabId);
          }
        }
      }
      const postProj = this.#isProjectEligible(projectCwd, instanceId);
      if (!this.enabled() || this.#globalGeneration !== globalGen || postProj === null) {
        throw new Error("Native sharing was disabled while creating the share.");
      }
      const origin = this.deps.resolveShareOrigin(this.deps.remoteState());
      if (origin === null) throw new Error("No shareable Remote access URL is available.");
      const now = this.now();
      const shareId = randomBytes(16).toString("base64url");
      const secret = randomSecret("ompui_shr_");
      const link: LinkRecord = {
        shareId,
        scopeKind: "project",
        tabId: "",
        projectCwd,
        instanceId,
        projectName: postProj.projectName,
        role,
        label,
        secretHash: digest(secret),
        maxUses,
        usesCount: 0,
        createdAtMs: now,
        expiresAtMs: now + effectiveTtl,
      };
      this.#links.set(shareId, link);
      this.#liveSecrets.set(shareId, secret);
      this.#persist();
      this.#scheduleExpiryTimer();
      this.publishAll();
      const url = this.#computeLinkUrl(shareId) ?? `${origin.replace(/\/+$/, "")}${NATIVE_SHARE_PATH_PREFIX}${shareId}#${secret}`;
      return { link: this.#linkSummary(link), url };
    });
  }

  /** Owner channel: stop all project-scoped links and kick all guests for one project. */
  stopProjectShare(projectCwd: string, instanceId: string | null): void {
    const scopeKey = `project:${makeProjectKey(instanceId, projectCwd)}`;
    let changed = false;
    const revokedGuests: string[] = [];
    for (const link of [...this.#links.values()]) {
      if (this.#scopeKeyOf(link) !== scopeKey) continue;
      this.#links.delete(link.shareId);
      this.#liveSecrets.delete(link.shareId);
      changed = true;
    }
    for (const guest of [...this.#guests.values()]) {
      if (this.#scopeKeyOf(guest) !== scopeKey) continue;
      revokedGuests.push(guest.guestId);
      this.#deleteGuest(guest.guestId);
      changed = true;
    }
    if (!changed) return;
    this.#persist();
    this.#scheduleExpiryTimer();
    for (const guestId of revokedGuests) {
      this.deps.disconnectGuest(guestId, "share-stopped");
    }
    this.publishAll();
  }

  /** Lists active project-scoped shares (owner only). */
  listProjects(): NativeShareProjectSummary[] {
    this.#pruneExpired();
    return this.#buildProjectSummaries();
  }

  /** Owner channel: revoke one invite link, optionally kicking guests who joined via it. */
  revokeLink(shareId: string, removeGuests: boolean): void {
    const link = this.#links.get(shareId);
    if (link === undefined) return;
    this.#links.delete(shareId);
    this.#liveSecrets.delete(shareId);
    const kicked: string[] = [];
    const detached: string[] = [];
    for (const guest of [...this.#guests.values()]) {
      if (guest.shareId !== shareId) continue;
      if (removeGuests) {
        this.#deleteGuest(guest.guestId);
        kicked.push(guest.guestId);
      } else {
        guest.shareId = null;
        detached.push(guest.guestId);
      }
    }
    this.#persist();
    this.#scheduleExpiryTimer();
    for (const guestId of kicked) {
      this.deps.disconnectGuest(guestId, "share-stopped");
    }
    for (const guestId of detached) {
      this.deps.detachGuestLink?.(guestId);
    }
    this.publishAll();
  }

  /** Owner channel: promote or demote an existing guest in place. */
  async setGuestRole(guestId: string, nextRole: NativeShareRole): Promise<void> {
    if (!this.enabled()) throw new Error("Enable native sharing and Remote access first.");
    const initial = this.#guests.get(guestId);
    if (initial === undefined || initial.expiresAtMs <= this.now()) {
      throw new Error("Guest session not found or expired.");
    }
    if (initial.role === nextRole) return;
    if (initial.scopeKind === "project") {
      const proj = this.#isProjectEligible(initial.projectCwd, initial.instanceId);
      if (proj === null) {
        throw new Error("Project is no longer available for live sharing.");
      }
      if (nextRole === "participant") {
        for (const tabId of proj.liveEligibleTabIds) {
          if (this.deps.needsWriteApprovalPin(tabId)) {
            await this.deps.pinWriteApproval(tabId);
          }
        }
      }
      const current = this.#guests.get(guestId);
      if (!this.enabled() || current === undefined || current.expiresAtMs <= this.now()) {
        throw new Error("Guest session not found or expired.");
      }
      current.role = nextRole;
      this.#persist();
      this.deps.refreshGuestRole(guestId, nextRole);
      this.publishAll();
      return;
    }
    const tabId = initial.tabId;
    const status = this.deps.sessionStatus(tabId);
    if (status !== "live-eligible" && status !== "dormant-eligible") {
      throw new Error("Sharing requires a non-private, non-chat native session.");
    }

    if (nextRole === "participant" && this.deps.needsWriteApprovalPin(tabId)) {
      await this.#withTabLock(tabId, async () => {
        const tabGen = this.#tabGeneration.get(tabId) ?? 0;
        const globalGen = this.#globalGeneration;
        if (this.deps.needsWriteApprovalPin(tabId)) {
          await this.deps.pinWriteApproval(tabId);
        }
        const current = this.#guests.get(guestId);
        if (
          !this.enabled() ||
          current === undefined ||
          current.expiresAtMs <= this.now() ||
          this.#globalGeneration !== globalGen ||
          (this.#tabGeneration.get(tabId) ?? 0) !== tabGen ||
          this.isEligibleSession(tabId) === null ||
          this.deps.needsWriteApprovalPin(tabId)
        ) {
          throw new Error("Could not promote guest: session approval state changed.");
        }
        current.role = nextRole;
        this.#persist();
        this.deps.refreshGuestRole(guestId, nextRole);
        this.publishAll();
      });
      return;
    }

    initial.role = nextRole;
    this.#persist();
    this.deps.refreshGuestRole(guestId, nextRole);
    this.publishAll();
  }

  #clearTabEphemeral(tabId: string): void {
    this.#chatByTab.delete(tabId);
    this.#pendingDigestsByTab.delete(tabId);
    this.#uploadsByTab.delete(tabId);
    this.#uploadBytesByTab.delete(tabId);
    this.queueLedger.clearTab(tabId);
    clearTabGuestUploads(tabId);
  }

  /** True when `tabId` has any active links, guests, chat messages, or uploads. */
  hasTabActivity(tabId: string): boolean {
    if (this.#chatByTab.has(tabId) || this.#uploadsByTab.has(tabId)) return true;
    for (const l of this.#links.values()) {
      if (l.tabId === tabId) return true;
    }
    for (const g of this.#guests.values()) {
      if (g.tabId === tabId) return true;
    }
    return false;
  }

  /** Returns all tabIds that currently have connected guests. */
  activeSharedTabIds(): string[] {
    const out = new Set<string>();
    for (const g of this.#guests.values()) {
      if (g.connected) out.add(g.tabId);
    }
    return [...out];
  }

  /** Lowercased names of active participants + `"omp"` for mention-resolve `skipNames`. */
  activeParticipantSkipNames(tabId: string): ReadonlySet<string> {
    const names = new Set<string>(["omp", this.deps.hostLabel().trim().toLowerCase()]);
    for (const g of this.#guests.values()) {
      if (g.tabId === tabId && g.connected) {
        names.add(g.displayName.trim().toLowerCase());
      }
    }
    return names;
  }

  /** Appends one human chat message to `tabId`'s bounded ring buffer and broadcasts it. */
  appendChatMessage(
    tabId: string,
    sender: { kind: "host" | "guest"; id: string; name: string },
    rawText: string,
  ): NativeShareChatMessage {
    const cleaned = rawText.replace(/\0/g, "").trim();
    if (cleaned.length === 0 || cleaned.length > NATIVE_SHARE_MAX_CHAT_CHARS) {
      throw new Error(`Chat message must be 1..${NATIVE_SHARE_MAX_CHAT_CHARS} characters.`);
    }
    let list = this.#chatByTab.get(tabId);
    if (!list) {
      list = [];
      this.#chatByTab.set(tabId, list);
    }
    const msg: NativeShareChatMessage = {
      id: `chat_${randomUUID().replace(/-/g, "")}`,
      tabId,
      senderKind: sender.kind,
      senderId: sender.id,
      senderName: sender.name,
      text: cleaned,
      timestamp: this.now(),
      deliveredToAgent: false,
    };
    list.push(msg);
    if (list.length > NATIVE_SHARE_MAX_CHAT_MESSAGES) {
      list.splice(0, list.length - NATIVE_SHARE_MAX_CHAT_MESSAGES);
    }
    this.deps.publishChat?.(tabId, msg);
    return msg;
  }

  /** Returns a shallow copy of the in-memory human chat history for `tabId`. */
  getChatMessages(tabId: string): NativeShareChatMessage[] {
    const list = this.#chatByTab.get(tabId);
    return list ? list.map((m) => ({ ...m })) : [];
  }

  /**
   * Phase 1 of two-phase unread chat digest drain: peeks unread messages without
   * marking them delivered so a refused prompt (`modelHold`, swarm lock) never drops them.
   */
  peekUnreadChatDigest(tabId: string): {
    digest: string;
    messageIds: string[];
    upToTimestamp: number;
  } | null {
    const list = this.#chatByTab.get(tabId);
    if (!list || list.length === 0) return null;
    const pending = this.#pendingDigestsByTab.get(tabId);
    const inFlightIds = new Set<string>();
    if (pending) {
      const now = this.now();
      for (const [cmdId, entry] of pending) {
        if (entry.expiresAtMs <= now) {
          pending.delete(cmdId);
          continue;
        }
        for (const id of entry.messageIds) inFlightIds.add(id);
      }
      if (pending.size === 0) this.#pendingDigestsByTab.delete(tabId);
    }
    const unread = list.filter((m) => !m.deliveredToAgent && !inFlightIds.has(m.id));
    if (unread.length === 0) return null;
    const digest = formatChatDigest(unread);
    if (!digest) return null;
    return {
      digest,
      messageIds: unread.map((m) => m.id),
      upToTimestamp: unread[unread.length - 1]!.timestamp,
    };
  }

  /** Marks peeked message IDs in-flight for `cmdId` until omp's RPC response settles (30s TTL). */
  markChatDigestInFlight(tabId: string, cmdId: string, messageIds: readonly string[]): void {
    if (messageIds.length === 0) return;
    let map = this.#pendingDigestsByTab.get(tabId);
    if (!map) {
      map = new Map();
      this.#pendingDigestsByTab.set(tabId, map);
    }
    map.set(cmdId, { messageIds: [...messageIds], expiresAtMs: this.now() + 30_000 });
  }

  /**
   * Settles an in-flight `<chat>` digest on omp's RPC `response` frame:
   * commits delivery when `accepted` is true, or releases the IDs back to unread when false.
   */
  settleChatDigest(tabId: string, cmdId: string, accepted: boolean): void {
    const map = this.#pendingDigestsByTab.get(tabId);
    if (!map) return;
    const entry = map.get(cmdId);
    if (!entry) return;
    map.delete(cmdId);
    if (map.size === 0) this.#pendingDigestsByTab.delete(tabId);
    if (accepted) {
      this.commitChatDigestDelivered(tabId, entry.messageIds);
    }
  }

  /** Phase 2 of two-phase unread chat digest drain: commits delivery and notifies clients. */
  commitChatDigestDelivered(tabId: string, messageIds: readonly string[]): void {
    const list = this.#chatByTab.get(tabId);
    if (!list || messageIds.length === 0) return;
    const idSet = new Set(messageIds);
    const marked: string[] = [];
    for (const msg of list) {
      if (!msg.deliveredToAgent && idSet.has(msg.id)) {
        msg.deliveredToAgent = true;
        marked.push(msg.id);
      }
    }
    if (marked.length > 0) {
      this.deps.publishChatDelivered?.(tabId, marked);
    }
  }

  /** Reconciles omp's authoritative queue arrays and publishes owner updates. */
  reconcileQueue(
    tabId: string,
    queued: { steering: readonly string[]; followUp: readonly string[] },
  ): NativeShareQueueOwners {
    const owners = this.queueLedger.reconcile(tabId, queued, this.deps.hostLabel());
    this.deps.publishQueueOwners?.(tabId, owners);
    return owners;
  }

  /** Returns the latest reconciled queue owners for `tabId`. */
  getQueueOwners(tabId: string): NativeShareQueueOwners {
    return this.queueLedger.getOwners(tabId);
  }

  /** Validates and stores one session-scoped guest upload, returning an opaque handle. */
  uploadGuestAttachment(
    tabId: string,
    guestId: string,
    req: GuestUploadRequest,
  ): GuestUploadHandle {
    if (this.deps.sessionStatus(tabId) !== "live-eligible") {
      throw new Error("Session is not eligible for guest uploads.");
    }
    let map = this.#uploadsByTab.get(tabId);
    if (!map) {
      map = new Map();
      this.#uploadsByTab.set(tabId, map);
    }
    const bytes = this.#uploadBytesByTab.get(tabId) ?? 0;
    const entry = writeGuestUpload(tabId, guestId, req, { bytes, count: map.size });
    map.set(entry.uploadId, entry);
    this.#uploadBytesByTab.set(tabId, bytes + entry.size);
    return {
      uploadId: entry.uploadId,
      kind: entry.kind,
      name: entry.name,
      mimeType: entry.mimeType,
      size: entry.size,
    };
  }

  /**
   * Resolves a list of `uploadId`s for `(tabId, guestId)`. Throws if any id is
   * missing or belongs to another tab or guest.
   */
  resolveGuestUploads(
    tabId: string,
    guestId: string,
    uploadIds: readonly string[],
  ): GuestUploadDiskEntry[] {
    const map = this.#uploadsByTab.get(tabId);
    if (!map) throw new Error("Unknown guest upload.");
    const entries: GuestUploadDiskEntry[] = [];
    for (const id of uploadIds) {
      const entry = map.get(id);
      if (!entry || entry.tabId !== tabId || entry.guestId !== guestId) {
        throw new Error("Unknown or unauthorized guest upload.");
      }
      entries.push(entry);
    }
    return entries;
  }

  /** Owner channel: stop all links and kick all guests on one tab. */
  stopShare(tabId: string): void {
    this.#tabGeneration.set(tabId, (this.#tabGeneration.get(tabId) ?? 0) + 1);
    let changed = false;
    const revokedGuests: string[] = [];
    for (const link of [...this.#links.values()]) {
      if (link.scopeKind !== "tab" || link.tabId !== tabId) continue;
      this.#links.delete(link.shareId);
      this.#liveSecrets.delete(link.shareId);
      changed = true;
    }
    for (const guest of [...this.#guests.values()]) {
      if (guest.scopeKind !== "tab" || guest.tabId !== tabId) continue;
      revokedGuests.push(guest.guestId);
      this.#deleteGuest(guest.guestId);
      changed = true;
    }
    this.#clearTabEphemeral(tabId);
    if (!changed) return;
    this.#persist();
    this.#scheduleExpiryTimer();
    for (const guestId of revokedGuests) {
      this.deps.disconnectGuest(guestId, "share-stopped");
    }
    this.publishAll();
  }

  /** Owner channel: revoke one guest and close its sockets. */
  kickGuest(guestId: string): void {
    if (!this.#guests.has(guestId)) return;
    this.#deleteGuest(guestId);
    this.#persist();
    this.#scheduleExpiryTimer();
    this.deps.disconnectGuest(guestId, "guest-kicked");
    this.publishAll();
  }

  /** Lists active shares grouped by tab (owner only). */
  list(): NativeShareTabSummary[] {
    this.#pruneExpired();
    return this.#buildTabSummaries();
  }

  /**
   * Temporary suspension on app shutdown or Remote access stop:
   * disconnects guest sockets with 1001 going-away, cancels timers, and
   * preserves persisted links/guests on disk.
   */
  suspendAll(): void {
    this.#clearExpiryTimer();
    let hadConnected = false;
    for (const guest of this.#guests.values()) {
      if (guest.connected) {
        guest.connected = false;
        hadConnected = true;
      }
    }
    this.deps.disconnectAllGuests("going-away");
    if (hadConnected || this.#publishedPresenceTabs.size > 0) {
      this.publishAll();
    }
  }

  /** Called when Remote access transitions back to listening. */
  resumeAll(): void {
    this.#pruneExpired();
    this.revokeIneligible();
    this.#scheduleExpiryTimer();
    this.publishAll();
  }

  /** Called only when the user disables Native session sharing in Settings → Experimental. */
  clearAll(): void {
    this.#globalGeneration += 1;
    this.#clearExpiryTimer();
    const hadAny =
      this.#links.size > 0 ||
      this.#guests.size > 0 ||
      this.#publishedPresenceTabs.size > 0;
    for (const tabId of new Set([...this.#chatByTab.keys(), ...this.#uploadsByTab.keys()])) {
      this.#clearTabEphemeral(tabId);
    }
    clearAllGuestUploads();
    this.#links.clear();
    this.#liveSecrets.clear();
    this.#guests.clear();
    this.#tokens.clear();
    this.#persist(true);
    this.deps.disconnectAllGuests("sharing-disabled");
    if (hadAny) this.publishAll();
  }

  /** Re-evaluates all tabs and projects against live/dormant/ineligible status and approval posture. */
  revokeIneligible(): void {
    const tabIds = new Set<string>();
    const projectScopes = new Map<string, { projectCwd: string; instanceId: string | null }>();
    for (const l of this.#links.values()) {
      if (l.scopeKind === "project" && l.projectCwd) {
        projectScopes.set(this.#scopeKeyOf(l), {
          projectCwd: l.projectCwd,
          instanceId: l.instanceId ?? null,
        });
      } else if (l.scopeKind === "tab") {
        tabIds.add(l.tabId);
      }
    }
    for (const g of this.#guests.values()) {
      if (g.scopeKind === "project" && g.projectCwd) {
        projectScopes.set(this.#scopeKeyOf(g), {
          projectCwd: g.projectCwd,
          instanceId: g.instanceId ?? null,
        });
      } else if (g.scopeKind === "tab") {
        tabIds.add(g.tabId);
      }
    }

    let persistedChanged = false;
    const disconnects: Array<{ guestId: string; reason: string }> = [];

    for (const [scopeKey, target] of projectScopes) {
      if (this.#isProjectEligible(target.projectCwd, target.instanceId) !== null) continue;
      for (const l of [...this.#links.values()]) {
        if (this.#scopeKeyOf(l) === scopeKey) {
          this.#links.delete(l.shareId);
          this.#liveSecrets.delete(l.shareId);
          persistedChanged = true;
        }
      }
      for (const g of [...this.#guests.values()]) {
        if (this.#scopeKeyOf(g) === scopeKey) {
          this.#deleteGuest(g.guestId);
          disconnects.push({ guestId: g.guestId, reason: "session-unavailable" });
          persistedChanged = true;
        }
      }
    }

    for (const tabId of tabIds) {
      const status = this.deps.sessionStatus(tabId);
      if (status === "ineligible") {
        for (const l of [...this.#links.values()]) {
          if (l.scopeKind === "tab" && l.tabId === tabId) {
            this.#links.delete(l.shareId);
            this.#liveSecrets.delete(l.shareId);
            persistedChanged = true;
          }
        }
        for (const g of [...this.#guests.values()]) {
          if (g.scopeKind === "tab" && g.tabId === tabId) {
            this.#deleteGuest(g.guestId);
            disconnects.push({ guestId: g.guestId, reason: "session-unavailable" });
            persistedChanged = true;
          }
        }
        this.#clearTabEphemeral(tabId);
        continue;
      }
      if (status === "dormant-eligible") {
        // Keep links, guests, and guest WebSockets open across hibernation so
        // state:changed delivers the paused state cleanly without wiping cookies.
        continue;
      }
      // live-eligible: if approvalMode was unpinned (e.g. switched to yolo),
      // revoke only participant links & guests, leaving viewer links & guests intact.
      if (this.deps.needsWriteApprovalPin(tabId)) {
        for (const l of [...this.#links.values()]) {
          if (l.scopeKind === "tab" && l.tabId === tabId && l.role === "participant") {
            this.#links.delete(l.shareId);
            this.#liveSecrets.delete(l.shareId);
            persistedChanged = true;
          }
        }
        for (const g of [...this.#guests.values()]) {
          if (g.scopeKind === "tab" && g.tabId === tabId && g.role === "participant") {
            this.#deleteGuest(g.guestId);
            disconnects.push({ guestId: g.guestId, reason: "approval-unpinned" });
            persistedChanged = true;
          }
        }
      }
    }

    if (persistedChanged) {
      this.#persist();
      this.#scheduleExpiryTimer();
    }
    for (const { guestId, reason } of disconnects) {
      this.deps.disconnectGuest(guestId, reason);
    }
    if (persistedChanged) {
      this.publishAll();
    }
  }

  #pruneExpired(): void {
    const now = this.now();
    let changed = false;
    const expiredGuests: string[] = [];
    for (const link of [...this.#links.values()]) {
      if (link.expiresAtMs > now) continue;
      this.#links.delete(link.shareId);
      this.#liveSecrets.delete(link.shareId);
      changed = true;
    }
    for (const guest of [...this.#guests.values()]) {
      if (guest.expiresAtMs > now) continue;
      this.#deleteGuest(guest.guestId);
      expiredGuests.push(guest.guestId);
      changed = true;
    }
    this.#scheduleExpiryTimer();
    if (!changed) return;
    this.#persist();
    for (const guestId of expiredGuests) {
      this.deps.disconnectGuest(guestId, "share-expired");
    }
    this.publishAll();
  }

  #clearExpiryTimer(): void {
    if (this.#expiryTimer !== null) {
      clearTimeout(this.#expiryTimer);
      this.#expiryTimer = null;
    }
  }

  #scheduleExpiryTimer(): void {
    this.#clearExpiryTimer();
    let soonest = Infinity;
    for (const link of this.#links.values()) {
      if (link.expiresAtMs < soonest) soonest = link.expiresAtMs;
    }
    for (const guest of this.#guests.values()) {
      if (guest.expiresAtMs < soonest) soonest = guest.expiresAtMs;
    }
    if (!Number.isFinite(soonest)) return;
    const delay = Math.max(0, soonest - this.now());
    this.#expiryTimer = setTimeout(() => {
      this.#expiryTimer = null;
      this.#pruneExpired();
    }, delay);
    this.#expiryTimer.unref?.();
  }

  #deleteGuest(guestId: string): void {
    const guest = this.#guests.get(guestId);
    if (guest === undefined) return;
    this.#guests.delete(guestId);
    this.#tokens.delete(guest.tokenHash.toString("hex"));
  }

  #computeLinkUrl(shareId: string): string | null {
    const secret = this.#liveSecrets.get(shareId);
    if (secret === undefined) return null;
    const origin = this.deps.resolveShareOrigin(this.deps.remoteState());
    if (origin === null) return null;
    return `${origin.replace(/\/+$/, "")}${NATIVE_SHARE_PATH_PREFIX}${shareId}#${secret}`;
  }

  #guestAuth(guest: GuestRecord): NativeShareGuestAuth {
    return {
      kind: "guest",
      guestId: guest.guestId,
      shareId: guest.shareId,
      scopeKind: guest.scopeKind,
      tabId: guest.tabId,
      ...(guest.projectName !== undefined ? { projectName: guest.projectName } : {}),
      ...(guest.scopeKind === "project" && guest.projectCwd !== undefined
        ? { projectKey: makeProjectKey(guest.instanceId ?? null, guest.projectCwd) }
        : {}),
      role: guest.role,
      displayName: guest.displayName,
      hostLabel: guest.hostLabel,
      credentialDigest: guest.tokenHash.toString("hex"),
    };
  }

  #linkSummary(link: LinkRecord): NativeShareLinkSummary {
    return {
      shareId: link.shareId,
      tabId: link.tabId,
      role: link.role,
      label: link.label,
      url: this.#computeLinkUrl(link.shareId),
      maxUses: link.maxUses,
      usesCount: link.usesCount,
      createdAtMs: link.createdAtMs,
      expiresAtMs: link.expiresAtMs,
    };
  }

  #guestSummary(guest: GuestRecord): NativeShareGuestSummary {
    return {
      guestId: guest.guestId,
      shareId: guest.shareId,
      tabId: guest.tabId,
      role: guest.role,
      displayName: guest.displayName,
      connected: guest.connected,
      joinedAtMs: guest.joinedAtMs,
      expiresAtMs: guest.expiresAtMs,
    };
  }

  #buildTabSummaries(): NativeShareTabSummary[] {
    const now = this.now();
    const byTab = new Map<string, NativeShareTabSummary>();
    const ensure = (tabId: string): NativeShareTabSummary => {
      let row = byTab.get(tabId);
      if (row === undefined) {
        row = { tabId, links: [], guests: [] };
        byTab.set(tabId, row);
      }
      return row;
    };
    for (const link of this.#links.values()) {
      if (link.scopeKind !== "tab" || link.expiresAtMs <= now) continue;
      ensure(link.tabId).links.push(this.#linkSummary(link));
    }
    for (const guest of this.#guests.values()) {
      if (guest.scopeKind !== "tab" || guest.expiresAtMs <= now) continue;
      ensure(guest.tabId).guests.push(this.#guestSummary(guest));
    }
    return [...byTab.values()];
  }

  #buildProjectSummaries(): NativeShareProjectSummary[] {
    const now = this.now();
    const byKey = new Map<string, NativeShareProjectSummary>();
    const ensure = (
      projectCwd: string,
      instanceId: string | null,
      fallbackName?: string,
    ): NativeShareProjectSummary => {
      const key = makeProjectKey(instanceId, projectCwd);
      let row = byKey.get(key);
      if (row === undefined) {
        const liveInfo = this.#isProjectEligible(projectCwd, instanceId);
        row = {
          projectCwd,
          instanceId,
          projectName: liveInfo?.projectName ?? fallbackName ?? projectCwd,
          links: [],
          guests: [],
        };
        byKey.set(key, row);
      }
      return row;
    };
    for (const link of this.#links.values()) {
      if (link.scopeKind !== "project" || !link.projectCwd || link.expiresAtMs <= now) continue;
      ensure(link.projectCwd, link.instanceId ?? null, link.projectName).links.push(
        this.#linkSummary(link),
      );
    }
    for (const guest of this.#guests.values()) {
      if (guest.scopeKind !== "project" || !guest.projectCwd || guest.expiresAtMs <= now) continue;
      ensure(guest.projectCwd, guest.instanceId ?? null, guest.projectName).guests.push(
        this.#guestSummary(guest),
      );
    }
    return [...byKey.values()];
  }

  publishAll(): void {
    const tabs = this.#buildTabSummaries();
    this.deps.publishState(tabs);
    this.deps.publishProjectsState?.(this.#buildProjectSummaries());
    const now = this.now();
    const byTab = new Map<string, NativeSharePresenceEntry[]>();
    for (const tab of tabs) {
      byTab.set(tab.tabId, []);
    }
    for (const guest of this.#guests.values()) {
      if (guest.expiresAtMs <= now || !guest.connected) continue;
      const targetTabId = guest.scopeKind === "project" ? guest.viewedTabId : guest.tabId;
      if (!targetTabId) continue;
      let list = byTab.get(targetTabId);
      if (list === undefined) {
        list = [];
        byTab.set(targetTabId, list);
      }
      list.push({
        guestId: guest.guestId,
        displayName: guest.displayName,
        role: guest.role,
      });
    }
    for (const tabId of [...this.#publishedPresenceTabs]) {
      if (!byTab.has(tabId)) {
        this.#publishedPresenceTabs.delete(tabId);
        this.deps.publishPresence(tabId, []);
      }
    }
    for (const [tabId, guests] of byTab) {
      if (guests.length > 0) this.#publishedPresenceTabs.add(tabId);
      else this.#publishedPresenceTabs.delete(tabId);
      this.deps.publishPresence(tabId, guests);
    }
  }

  /** Sends current connected presence for one tab (used on WS connect/disconnect). */
  publishTabPresence(tabId: string): void {
    const now = this.now();
    const entries: NativeSharePresenceEntry[] = [];
    for (const guest of this.#guests.values()) {
      if (guest.expiresAtMs <= now || !guest.connected) continue;
      const targetTabId = guest.scopeKind === "project" ? guest.viewedTabId : guest.tabId;
      if (targetTabId !== tabId) continue;
      entries.push({
        guestId: guest.guestId,
        displayName: guest.displayName,
        role: guest.role,
      });
    }
    if (entries.length > 0) this.#publishedPresenceTabs.add(tabId);
    else this.#publishedPresenceTabs.delete(tabId);
    this.deps.publishPresence(tabId, entries);
  }
}

/** Picks the best shareable origin from RemoteState (configured publicOrigin > non-loopback > loopback). */
export function resolveShareOrigin(remoteState: RemoteState): string | null {
  return resolveShareOriginFromState(remoteState);
}
