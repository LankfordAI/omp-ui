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
import * as path from "node:path";
import type { RemoteAuthContext } from "@omp-ui/server";
import {
  reviewBody, reviewHash, type ReviewAck, type ReviewBinding, type ReviewEdit,
  type ReviewRange, type ReviewResolution, type ReviewSelection, type ReviewSnapshot,
} from "@omp-ui/core/native-share-review";
import { NativeReviewCollection, STALE_REVIEW } from "./native-review-collection";
import type { SharedSketchAction } from "./shared-sketches";
import {
  MEMBER_INVITE_DEFAULT_TTL_MS,
  MEMBER_INVITE_MAX_TTL_MS,
  MEMBER_SESSION_COOKIE_MAX_AGE_MS,
  NATIVE_SHARE_DEFAULT_TTL_MS,
  NATIVE_SHARE_INVITE_PATH_PREFIX,
  NATIVE_SHARE_MAX_CHAT_CHARS,
  NATIVE_SHARE_MAX_CHAT_MESSAGES,
  NATIVE_SHARE_MAX_GUESTS_PER_TAB,
  NATIVE_SHARE_MAX_LINKS_PER_TAB,
  NATIVE_SHARE_MAX_RECORDS_PER_SHARE,
  NATIVE_SHARE_MAX_TTL_MS,
  NATIVE_SHARE_MEMBER_TOKEN_PREFIX,
  NATIVE_SHARE_MIN_TTL_MS,
  NATIVE_SHARE_PATH_PREFIX,
  NATIVE_SHARE_TOKEN_PREFIX,
  effectiveTabCapabilities,
  formatChatDigest,
  isUsableShareLink,
  parseGuestDisplayName,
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
import {
  DEFAULT_SHARE_PROJECT_LAUNCH_POLICY,
  normalizeShareCapabilities,
  normalizeShareLaunchPolicy,
  normalizeShareSessionRestriction,
  resolvePersonEffectiveAccess,
  type MemberCredentialType,
  type ShareProjectLaunchPolicy,
  type MemberServerGrantSnapshot,
  type ShareAccessCatalog,
  type ShareCapability,
  type ShareGrantsPatch,
  type ShareGroupCreateInput,
  type ShareGroupSummary,
  type ShareGroupUpdateInput,
  type ShareMemberDeviceSummary,
  type ShareMemberInviteSummary,
  type SharePeopleSnapshot,
  type SharePersonCreateInput,
  type SharePersonIssueInviteOptions,
  type SharePersonPresenceState,
  type SharePersonSummary,
  type SharePersonUpdateInput,
} from "@omp-ui/core/share-people";
import {
  resolveWebAuthnRpId,
  verifyWebAuthnAssertion,
  verifyWebAuthnRegistration,
  WebAuthnChallengeStore,
  type WebAuthnAlgorithm,
} from "@omp-ui/server/webauthn";
import { NativeShareQueueLedger } from "@omp-ui/core/native-share-queue";
import {
  applyUndoEntry,
  atomsToText,
  hostApplySharedDocOp,
  sharedDocHash,
  verifySharedDocSendSelection,
  type DocAuthor,
  type DocSyncCursor,
  type SharedDocAck,
  type SharedDocCursor,
  type SharedDocEdit,
  type SharedDocGrant,
  type SharedDocId,
  type SharedDocOp,
  type SharedDocRevision,
  type SharedDocSendPayload,
  type SharedDocSendSelection,
  type SharedDocSyncResult,
  type UndoEntry,
} from "@omp-ui/core/native-share-docs";
import {
  SharedDocumentStore,
  makeInitialDocAtoms,
  mintDocEpoch,
  mintSharedDocId,
  toSharedDocRevision,
  type StoredSharedDoc,
} from "./shared-document-store";
import {
  artifactUtf8Bytes,
  type ArtifactCodeRevision,
  type ArtifactDataSnapshot,
  type ArtifactJsonObject,
  type ArtifactLibraryChanged,
  type ArtifactPatchUserStateRequest,
  type ArtifactRecord,
} from "@omp-ui/core/artifacts";
import {
  SHARED_ARTIFACT_HOST_AUTHOR,
  SHARED_ARTIFACT_MAX_HISTORY,
  SHARED_ARTIFACT_MAX_PER_TAB,
  computeSharedArtifactDefinitionHash,
  diffSharedArtifactStates,
  evaluateSharedArtifactPatch,
  isSharedArtifactInteractive,
  sharedArtifactUnsupportedReason,
  validateSharedArtifactPatchOp,
  type SharedArtifactAccess,
  type SharedArtifactAuthor,
  type SharedArtifactDatasetView,
  type SharedArtifactEditEntry,
  type SharedArtifactEpoch,
  type SharedArtifactGrant,
  type SharedArtifactId,
  type SharedArtifactOwnerEdit,
  type SharedArtifactOwnerGrantEntry,
  type SharedArtifactPatchAck,
  type SharedArtifactPatchOp,
  type SharedArtifactPublishPreview,
  type SharedArtifactRevisionStatus,
  type SharedArtifactSnapshot,
  type SharedArtifactSyncCursor,
  type SharedArtifactSyncResult,
} from "@omp-ui/core/native-share-artifacts";
import {
  SharedArtifactStore,
  mintSharedArtifactEpoch,
  mintSharedArtifactId,
  trimOpReceipts,
  type StoredSharedArtifact,
} from "./shared-artifact-store";
import {
  clearAllGuestUploads,
  clearTabGuestUploads,
  writeGuestUpload,
  type GuestUploadDiskEntry,
} from "@omp-ui/core";
import type { RemoteState, SharedLaunchActor } from "@omp-ui/core/types";
import type {
  NativeShareGuestTokenStatus,
  NativeShareLookupInfo,
  NativeShareRedeemResult,
} from "@omp-ui/server";
import {
  loadNativeShares,
  saveNativeShares,
  type NativeSharesFile,
  type PersistedMemberDevice,
  type PersistedMemberInvite,
  type PersistedMemberPasskey,
  type PersistedNativeShareGuest,
  type PersistedNativeShareLink,
  type PersistedShareGroup,
  type PersistedSharePerson,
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
 * Classifies an `OwnedSessionRecord` + optional live entry kind for Native Multiplayer.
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
  allowStartSession?: boolean;
  allowResumeSession?: boolean;
  launchPolicy?: ShareProjectLaunchPolicy;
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
  guestDisplayName?: string;
  secretHash: Buffer;
  maxUses: number | null;
  usesCount: number;
  createdAtMs: number;
  expiresAtMs: number;
  allowStartSession?: boolean;
  allowResumeSession?: boolean;
  launchPolicy?: ShareProjectLaunchPolicy;
}

export interface NativeShareProjectInfo {
  projectCwd: string;
  instanceId: string | null;
  projectName: string;
  /** Currently live eligible tabIds in this project (for ADR-0038 write pinning). */
  liveEligibleTabIds: string[];
  hostLabel?: string;
  hostStatus?: "online" | "offline";
}

export type CollaboratorLaunchAuthResult =
  | {
      ok: true;
      projectCwd: string;
      instanceId: string | null;
      projectKey: string;
      projectName: string;
      launchPolicy: ShareProjectLaunchPolicy;
      actor: SharedLaunchActor;
    }
  | {
      ok: false;
      code: "revoked" | "forbidden" | "not_found" | "ineligible";
      message: string;
    };

export interface NativeShareManagerDeps {
  enabled(): boolean;
  remoteState(): RemoteState;
  /** Public origin seam for Phase 2 relay: given remote URLs, returns the base origin. */
  managedShareState?: () => { status: string; publicOrigin: string | null };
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
  resolveReviewSources?: (tabId: string, ranges: ReviewRange[]) => Promise<ReviewResolution>;
  reviewBindingCurrent?: (tabId: string, binding: ReviewBinding) => boolean;
  onReviewChanged?: (tabId: string, epoch: string, version: number) => void;
  publishChatDelivered?: (tabId: string, messageIds: string[]) => void;
  publishQueueOwners?: (tabId: string, owners: NativeShareQueueOwners) => void;
  /** Optional path to `native-shares.json` for atomic 0600 persistence. */
  storeFile?: string;
  /** Catalog of all local + joined remote projects and eligible sessions for member effective access. */
  listAllEligibleCatalog?: () => ShareAccessCatalog;
  /** Disconnects every WS belonging to `personId` across all devices. */
  disconnectMember?: (personId: string, reason?: string) => void;
  /** Recomputes live WS auth for every socket of `personId` and pushes fresh projected state. */
  refreshMemberAuth?: (
    personId: string,
    resolveForDevice: (deviceId: string) => NativeShareGuestAuth | null,
  ) => void;
  /** Publishes owner-only People & Groups state snapshot to desktop renderers. */
  publishPeopleState?: (state: SharePeopleSnapshot) => void;
  /** Unicast an event to one guest's sockets (bypasses tab fan-out). */
  sendToGuest?: (guestId: string, channel: string, args: unknown[]) => void;
  /** Current session lineage binding for restart/ineligibility validation. */
  sessionBindingCurrent?: (tabId: string, epoch: string) => boolean;
  /** Publishes document changes to host and authorized guest sockets. */
  onSharedDocChanged?: (tabId: string, docId: SharedDocId, epoch: string, revision: number) => void;
  onSharedDocPresence?: (tabId: string, docId: SharedDocId, cursors: SharedDocCursor[]) => void;
  onSharedDocGrants?: (tabId: string, generation: number) => void;
  /** Host-internal ArtifactService adapter for explicitly shared Kept artifacts (#1936). */
  artifacts?: SharedArtifactHostAdapter;
  /** Publishes shared-artifact state/revision changes to host and subscribed authorized guests. */
  onSharedArtifactChanged?: (
    tabId: string,
    shareArtifactId: SharedArtifactId,
    epoch: SharedArtifactEpoch,
    stateRevision: number,
    dataSnapshotId: string,
    revisionStatus: SharedArtifactRevisionStatus,
  ) => void;
  /** Publishes shared-artifact grant list changes (zero artifact metadata). */
  onSharedArtifactGrants?: (tabId: string, generation: number) => void;
}

export interface SharedArtifactCurrentSource {
  record: ArtifactRecord;
  code: ArtifactCodeRevision;
  snapshot: ArtifactDataSnapshot;
}

export interface SharedArtifactHostAdapter {
  enabled(): boolean;
  readCurrent(artifactId: string): SharedArtifactCurrentSource;
  readCode(artifactId: string, codeRevisionId: string): ArtifactCodeRevision | null;
  readApprovedDatasets(
    artifactId: string,
    currentSnapshotId: string,
    pinnedSnapshotId: string,
    approvedDatasetIds: readonly string[],
    approvedDatasetHeads: Readonly<Record<string, string>>,
  ): {
    datasets: Record<string, SharedArtifactDatasetView>;
    datasetsUpdateAvailable: boolean;
  };
  patchUserState(
    request: ArtifactPatchUserStateRequest,
    authorizeCommit: () => void,
  ): ArtifactRecord;
}

interface PendingApprovalRecord {
  requestId: string;
  personId: string;
  deviceId: string;
  label: string;
  credentialType: MemberCredentialType;
  passkey?: PersistedMemberPasskey;
  userAgent: string;
  remoteAddress: string;
  verificationCode: string;
  pollSecretHashHex: string;
  createdAtMs: number;
  expiresAtMs: number;
  decision: "pending" | "approved" | "denied";
  /** One-time claimable token minted when the owner clicks Approve. */
  approvedToken?: string;
  approvedMaxAgeSeconds?: number;
}

type WebAuthnChallengeMeta =
  | { kind: "enroll"; inviteId: string; personId: string; origin: string; rpId: string }
  | { kind: "signin"; origin: string; rpId: string };

const MEMBER_INVITE_SECRET_PREFIX = "ompui_enr_";
const PENDING_APPROVAL_TTL_MS = 10 * 60 * 1000;

function memberGuestId(personId: string, deviceId: string): string {
  return `mbr:${personId}:${deviceId}`;
}

function generateVerificationCode(): string {
  // 6 unambiguous uppercase alphanumeric characters
  const alphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
  const bytes = randomBytes(6);
  let out = "";
  for (let i = 0; i < 6; i++) {
    out += alphabet[bytes[i]! % alphabet.length];
  }
  return out;
}

export class NativeShareManager {
  readonly #links = new Map<string, LinkRecord>();
  /** Copyable `#secret` values for links created during this process run only (never persisted). */
  readonly #liveSecrets = new Map<string, string>();
  /** Bounded in-memory human chat messages per tab (never persisted to session .jsonl). */
  readonly #chatByTab = new Map<string, NativeShareChatMessage[]>();
  readonly #reviews = new Map<string, NativeReviewCollection>();
  readonly #reviewReads = new Map<string, {
    collection?: NativeReviewCollection;
    version: number;
    order: number[];
    readers: number;
    promise: Promise<ReviewResolution>;
  }>();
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
  /** Host-authoritative shared Markdown documents and per-document presence. */
  readonly #sharedDocs = new Map<SharedDocId, StoredSharedDoc>();
  readonly #sharedDocPresence = new Map<SharedDocId, Map<string, SharedDocCursor>>();
  readonly #sharedDocReceipts = new Map<string, Record<string, SharedDocAck>>();
  readonly #sharedDocUndo = new Map<string, { undo: UndoEntry[]; redo: UndoEntry[] }>();
  #sharedDocGrantsGeneration = 1;
  #sharedDocStore: SharedDocumentStore | null = null;
  readonly #sharedDocDirty = new Set<string>();
  #sharedDocSaveTimer: ReturnType<typeof setTimeout> | undefined;
  /** Host-authoritative shared Kept artifact publication bindings (#1936). */
  readonly #sharedArtifacts = new Map<SharedArtifactId, StoredSharedArtifact>();
  #sharedArtifactGrantsGeneration = 1;
  /** Cached summary metadata per binding (invalidated on every library/share mutation) so hot-path grant checks perform zero SQLite reads. */
  readonly #sharedArtifactSummaryCache = new Map<
    SharedArtifactId,
    {
      title: string;
      revisionStatus: SharedArtifactRevisionStatus;
      stateRevision: number;
      dataSnapshotId: string;
      latestRevisionNumber?: number;
      datasetsUpdateAvailable: boolean;
      revisionUpdateAvailable: boolean;
    }
  >();
  #sharedArtifactStore: SharedArtifactStore | null = null;
  readonly #sharedArtifactDirty = new Set<string>();
  #sharedArtifactSaveTimer: ReturnType<typeof setTimeout> | undefined;
  #inFlightPatchShareArtifactId: SharedArtifactId | null = null;
  #expiryTimer: ReturnType<typeof setTimeout> | null = null;
  /** True when initial load hit a non-ENOENT I/O read error; prevents clobbering an unreadable file. */
  #loadUnreadable = false;

  // ── Named Membership & Groups state ─────────────────────────────────────
  readonly #people = new Map<string, PersistedSharePerson>();
  readonly #groups = new Map<string, PersistedShareGroup>();
  readonly #memberSessionTokens = new Map<string, { personId: string; deviceId: string }>();
  readonly #passkeyCredentials = new Map<string, { personId: string; deviceId: string }>();
  readonly #inviteIndex = new Map<string, string>(); // inviteId -> personId
  readonly #liveInviteSecrets = new Map<string, string>(); // inviteId -> raw secret (RAM-only)
  readonly #pendingApprovals = new Map<string, PendingApprovalRecord>(); // requestId -> record
  readonly #connectedMemberDevices = new Map<string, { personId: string; deviceId: string; viewedTabId: string | null }>();
  readonly #webauthnChallenges = new WebAuthnChallengeStore<WebAuthnChallengeMeta>({
    now: () => this.now(),
  });
  #requireApprovalByDefault = false;
  #memberAuthVersion = 1;
  readonly #memberSnapshotCache = new Map<
    string,
    { authVersion: number; cachedAtMs: number; snapshot: MemberServerGrantSnapshot }
  >();

  constructor(private readonly deps: NativeShareManagerDeps) {
    if (deps.storeFile) {
      this.#loadFromDisk(deps.storeFile);
      this.#sharedDocStore = new SharedDocumentStore(
        path.join(path.dirname(deps.storeFile), "native-shared-docs"),
      );
      this.#rehydrateSharedDocs();
      this.#sharedArtifactStore = new SharedArtifactStore(
        path.join(path.dirname(deps.storeFile), "native-shared-artifacts"),
      );
      this.#rehydrateSharedArtifacts();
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
        ...(l.guestDisplayName !== undefined ? { guestDisplayName: l.guestDisplayName } : {}),
        secretHash: Buffer.from(l.secretHashHex, "hex"),
        maxUses: l.maxUses,
        usesCount: l.usesCount,
        createdAtMs: l.createdAtMs,
        expiresAtMs: l.expiresAtMs,
        ...(l.allowStartSession === true ? { allowStartSession: true } : {}),
        ...(l.allowResumeSession === true ? { allowResumeSession: true } : {}),
        ...(l.launchPolicy !== undefined ? { launchPolicy: normalizeShareLaunchPolicy(l.launchPolicy) } : {}),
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
        ...(g.allowStartSession === true ? { allowStartSession: true } : {}),
        ...(g.allowResumeSession === true ? { allowResumeSession: true } : {}),
        ...(g.launchPolicy !== undefined ? { launchPolicy: normalizeShareLaunchPolicy(g.launchPolicy) } : {}),
      });
      this.#tokens.set(g.tokenHashHex, g.guestId);
    }
    this.#requireApprovalByDefault = loaded.requireApprovalByDefault === true;
    for (const p of loaded.people ?? []) {
      this.#people.set(p.personId, p);
      if (p.activeInvite) {
        this.#inviteIndex.set(p.activeInvite.inviteId, p.personId);
      }
      for (const d of p.devices) {
        if (d.status === "active" && d.credentialEpoch === p.credentialEpoch) {
          this.#memberSessionTokens.set(d.sessionTokenHashHex, {
            personId: p.personId,
            deviceId: d.deviceId,
          });
          if (d.passkey) {
            this.#passkeyCredentials.set(d.passkey.credentialId, {
              personId: p.personId,
              deviceId: d.deviceId,
            });
          }
        }
      }
    }
    for (const g of loaded.groups ?? []) {
      this.#groups.set(g.groupId, g);
    }
    this.#scheduleExpiryTimer();
  }

  #persist(force = false, throwOnError = false): void {
    const file = this.deps.storeFile;
    if (!file) return;
    if (this.#loadUnreadable && !force) {
      if (throwOnError) {
        throw new Error("Native sharing access file could not be read.");
      }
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
        ...(l.guestDisplayName !== undefined ? { guestDisplayName: l.guestDisplayName } : {}),
        secretHashHex: l.secretHash.toString("hex"),
        maxUses: l.maxUses,
        usesCount: l.usesCount,
        createdAtMs: l.createdAtMs,
        expiresAtMs: l.expiresAtMs,
        ...(l.scopeKind === "project" && l.allowStartSession === true ? { allowStartSession: true } : {}),
        ...(l.scopeKind === "project" && l.allowResumeSession === true
          ? { allowResumeSession: true }
          : {}),
        ...(l.scopeKind === "project" && l.launchPolicy !== undefined
          ? { launchPolicy: l.launchPolicy }
          : {}),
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
        ...(g.scopeKind === "project" && g.allowStartSession === true ? { allowStartSession: true } : {}),
        ...(g.scopeKind === "project" && g.allowResumeSession === true
          ? { allowResumeSession: true }
          : {}),
        ...(g.scopeKind === "project" && g.launchPolicy !== undefined
          ? { launchPolicy: g.launchPolicy }
          : {}),
      });
    }
    const data: NativeSharesFile = {
      schemaVersion: 3,
      links,
      guests,
      requireApprovalByDefault: this.#requireApprovalByDefault,
      people: Array.from(this.#people.values()),
      groups: Array.from(this.#groups.values()),
    };
    try {
      saveNativeShares(file, data);
      this.#loadUnreadable = false;
    } catch (err) {
      console.error(
        `[native-share] failed to persist ${file}: ${err instanceof Error ? err.message : String(err)}`,
      );
      if (throwOnError) throw err;
    }
  }

  /** implements NativeShareAuth.enabled */
  enabled(): boolean {
    if (!this.deps.enabled()) return false;
    if (this.deps.remoteState().status === "listening") return true;
    return this.deps.managedShareState?.().status === "reachable";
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

  #isMemberActive(personId: string | undefined, deviceId: string | undefined): boolean {
    if (!personId || !deviceId) return false;
    const person = this.#people.get(personId);
    if (!person || person.status !== "active") return false;
    const now = this.now();
    if (person.expiresAtMs !== null && person.expiresAtMs <= now) return false;
    const device = person.devices.find((d) => d.deviceId === deviceId);
    return device !== undefined && device.status === "active" && device.credentialEpoch === person.credentialEpoch;
  }

  /** implements NativeShareAuth.isGuestActive — re-checks guest/member expiry, record, and live eligibility. */
  isGuestActive(auth: NativeShareGuestAuth): boolean {
    if (!this.enabled()) return false;
    if (auth.scopeKind === "member") {
      return this.#isMemberActive(auth.personId, auth.deviceId);
    }
    const guest = this.#guests.get(auth.guestId);
    if (guest === undefined) return false;
    if (guest.scopeKind === "tab" && guest.tabId !== auth.tabId) return false;
    return this.#isGuestValidLive(guest);
  }

  /** implements NativeShareAuth.isGuestSocketAllowed — true when active OR paused/hibernated. */
  isGuestSocketAllowed(auth: NativeShareGuestAuth): boolean {
    if (!this.enabled()) return false;
    if (auth.scopeKind === "member") {
      return this.#isMemberActive(auth.personId, auth.deviceId);
    }
    const guest = this.#guests.get(auth.guestId);
    if (guest === undefined) return false;
    if (guest.scopeKind === "tab" && guest.tabId !== auth.tabId) return false;
    return this.#isGuestSocketPermitted(guest);
  }

  /** implements NativeShareAuth.canConnectGuest — enforces per-scope connected guest cap on WS upgrade. */
  canConnectGuest(guestId: string): boolean {
    if (!this.enabled()) return false;
    if (guestId.startsWith("mbr:")) {
      const parts = guestId.split(":");
      if (parts.length !== 3) return false;
      return this.#isMemberActive(parts[1], parts[2]);
    }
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
        hasBoundDisplayName: Boolean(link.guestDisplayName),
        allowStartSession: Boolean(link.allowStartSession),
        allowResumeSession: Boolean(link.allowResumeSession),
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
      hasBoundDisplayName: Boolean(link.guestDisplayName),
    };
  }

  /** implements NativeShareAuth.previewShare — verifies `#secret` without consuming the link. */
  previewShare(req: {
    shareId: string;
    secret: string;
  }):
    | {
        shareId: string;
        hostLabel: string;
        sessionTitle: string;
        role: NativeShareRole;
        guestDisplayName: string | null;
      }
    | { status: 401 | 404 | 410; error: string } {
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
    if (!this.#isLinkValidLive(link)) {
      return { status: 404, error: "This session is no longer shareable." };
    }
    const sessionTitle =
      link.scopeKind === "project"
        ? (this.#isProjectEligible(link.projectCwd, link.instanceId)?.projectName ?? link.projectName ?? "Shared project")
        : this.deps.sessionTitle(link.tabId);
    return {
      shareId: link.shareId,
      hostLabel: this.deps.hostLabel(),
      sessionTitle,
      role: link.role,
      guestDisplayName: link.guestDisplayName ?? null,
    };
  }

  /** implements NativeShareAuth.redeem */
  redeem(req: {
    shareId: string;
    secret: string;
    displayName?: string;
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
    let effectiveDisplayName: string;
    if (link.guestDisplayName !== undefined) {
      effectiveDisplayName = link.guestDisplayName;
    } else {
      const parsed = parseGuestDisplayName(req.displayName);
      if (parsed === null) {
        return { status: 400, error: "Display name must be 1–48 characters with no control characters." };
      }
      effectiveDisplayName = parsed;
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
      displayName: effectiveDisplayName,
      hostLabel: this.deps.hostLabel(),
      tokenHash,
      connected: false,
      joinedAtMs: this.now(),
      expiresAtMs: link.expiresAtMs,
      ...(link.scopeKind === "project" && link.allowStartSession === true
        ? { allowStartSession: true }
        : {}),
      ...(link.scopeKind === "project" && link.allowResumeSession === true
        ? { allowResumeSession: true }
        : {}),
      ...(link.scopeKind === "project" && link.launchPolicy !== undefined
        ? { launchPolicy: link.launchPolicy }
        : {}),
    };
    link.usesCount += 1;
    if (link.maxUses !== null && link.usesCount >= link.maxUses) {
      this.#liveSecrets.delete(link.shareId);
    }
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

  /** Tracks which tab a project-scoped guest or named member is currently viewing (for per-tab presence). */
  setGuestViewedTab(guestId: string, tabId: string): void {
    const memberConn = this.#connectedMemberDevices.get(guestId);
    if (memberConn !== undefined) {
      if (memberConn.viewedTabId === tabId) return;
      const prev = memberConn.viewedTabId;
      memberConn.viewedTabId = tabId;
      if (prev) this.publishTabPresence(prev);
      this.publishTabPresence(tabId);
      return;
    }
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
    if (guestId.startsWith("mbr:")) {
      const parts = guestId.split(":");
      if (parts.length === 3) {
        const personId = parts[1]!;
        const deviceId = parts[2]!;
        const existing = this.#connectedMemberDevices.get(guestId);
        if (!existing) {
          this.#connectedMemberDevices.set(guestId, { personId, deviceId, viewedTabId: null });
        }
        const person = this.#people.get(personId);
        const device = person?.devices.find((d) => d.deviceId === deviceId);
        if (device) device.lastSeenAtMs = this.now();
        this.publishPeopleState();
      }
      return;
    }
    const guest = this.#guests.get(guestId);
    if (guest === undefined) return;
    guest.connected = true;
    this.publishAll();
  }

  /** implements NativeShareAuth.onGuestDisconnected */
  onGuestDisconnected(guestId: string): void {
    this.#clearSharedDocPresenceForGuest(guestId);
    if (guestId.startsWith("mbr:")) {
      const conn = this.#connectedMemberDevices.get(guestId);
      this.#connectedMemberDevices.delete(guestId);
      if (conn?.viewedTabId) {
        this.publishTabPresence(conn.viewedTabId);
      }
      this.publishPeopleState();
      return;
    }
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
    let guestDisplayName: string | undefined;
    if (opts?.guestDisplayName !== undefined) {
      const parsedName = parseGuestDisplayName(opts.guestDisplayName);
      if (parsedName === null) {
        throw new Error("Invitee name must be 1–48 characters with no control characters.");
      }
      guestDisplayName = parsedName;
    }
    const rawLabel = parseShareLabel(opts?.label);
    if (rawLabel === null) {
      throw new Error("Share label must be at most 64 characters with no control characters.");
    }
    const label = rawLabel === "" && guestDisplayName !== undefined ? guestDisplayName : rawLabel;
    const parsedMaxUses = parseShareMaxUses(opts?.maxUses);
    if (parsedMaxUses === "invalid") {
      throw new Error("Use limit must be empty (unlimited) or a whole number from 1 to 1000.");
    }
    const maxUses = guestDisplayName !== undefined ? 1 : parsedMaxUses;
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
      ...(guestDisplayName !== undefined ? { guestDisplayName } : {}),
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
        throw new Error("Project is not available for Multiplayer.");
      }
      let guestDisplayName: string | undefined;
      if (opts?.guestDisplayName !== undefined) {
        const parsedName = parseGuestDisplayName(opts.guestDisplayName);
        if (parsedName === null) {
          throw new Error("Invitee name must be 1–48 characters with no control characters.");
        }
        guestDisplayName = parsedName;
      }
      const rawLabel = parseShareLabel(opts?.label);
      if (rawLabel === null) {
        throw new Error("Share label must be at most 64 characters with no control characters.");
      }
      const label = rawLabel === "" && guestDisplayName !== undefined ? guestDisplayName : rawLabel;
      const parsedMaxUses = parseShareMaxUses(opts?.maxUses);
      if (parsedMaxUses === "invalid") {
        throw new Error("Use limit must be empty (unlimited) or a whole number from 1 to 1000.");
      }
      const maxUses = guestDisplayName !== undefined ? 1 : parsedMaxUses;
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
        ...(guestDisplayName !== undefined ? { guestDisplayName } : {}),
        secretHash: digest(secret),
        maxUses,
        usesCount: 0,
        createdAtMs: now,
        ...(opts?.allowStartSession === true ? { allowStartSession: true } : {}),
        ...(opts?.allowResumeSession === true ? { allowResumeSession: true } : {}),
        ...(opts?.launchPolicy !== undefined
          ? { launchPolicy: normalizeShareLaunchPolicy(opts.launchPolicy) }
          : {}),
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
      this.revokeSharedDocAccess(guestId, link.scopeKind === "tab" ? link.tabId : null, "link-revoked");
      this.revokeSharedArtifactAccess(guestId, link.scopeKind === "tab" ? link.tabId : null, "link-revoked");
      this.#clearSharedDocPresenceForGuest(guestId);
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
        throw new Error("Project is no longer available for Multiplayer.");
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
      if (nextRole === "viewer") {
        this.#downgradeSharedArtifactInteract(guestId, null, "guest");
      }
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
    if (nextRole === "viewer") {
      this.#downgradeSharedArtifactInteract(guestId, tabId, "guest");
    }
    this.#persist();
    this.deps.refreshGuestRole(guestId, nextRole);
    this.publishAll();
  }

  #clearTabEphemeral(tabId: string): void {
    this.#reconcileReview(tabId);
    this.#chatByTab.delete(tabId);
    this.#pendingDigestsByTab.delete(tabId);
    this.#uploadsByTab.delete(tabId);
    this.#uploadBytesByTab.delete(tabId);
    this.queueLedger.clearTab(tabId);
    clearTabGuestUploads(tabId);
  }

  #freshMemberScope(person: PersistedSharePerson, now: number) {
    return resolvePersonEffectiveAccess(
      person, Array.from(this.#groups.values()), this.#catalog(), now, (k) => this.projectHandleForKey(k),
    ).snapshot;
  }

  /** True when `tabId` has any active share audience (links, guests, or effective named/group access). */
  hasSessionAudience(tabId: string): boolean {
    return this.#reviewCovered(tabId);
  }

  #reviewCovered(tabId: string): boolean {
    if (!this.deps.enabled() || this.deps.sessionStatus(tabId) === "ineligible") return false;
    const session = this.deps.sessionEligibility(tabId);
    if (!session || !session.owned || !session.local || session.private || session.chat || session.mode !== "rpc") return false;
    const now = this.now();
    const covers = (record: LinkRecord | GuestRecord) => record.expiresAtMs > now && (
      record.scopeKind === "tab" ? record.tabId === tabId :
        record.projectCwd !== undefined && session.projectKey === makeProjectKey(record.instanceId ?? null, record.projectCwd) &&
        this.#isProjectEligible(record.projectCwd, record.instanceId) !== null
    );
    for (const link of this.#links.values()) {
      if ((link.maxUses === null || link.usesCount < link.maxUses) && covers(link)) return true;
    }
    for (const guest of this.#guests.values()) if (covers(guest)) return true;
    for (const person of this.#people.values()) {
      if (person.status !== "active" || (person.expiresAtMs !== null && person.expiresAtMs <= now)) continue;
      const scope = this.#freshMemberScope(person, now);
      const entry = Object.hasOwn(scope.sessionOverrides, tabId)
        ? scope.sessionOverrides[tabId] : session.projectKey && scope.projects[session.projectKey];
      if (entry && entry.capabilities.includes("view")) return true;
    }
    return false;
  }

  #dropReview(tabId: string): void {
    this.#reviewReads.delete(tabId);
    if (this.#reviews.delete(tabId)) this.deps.onReviewChanged?.(tabId, randomUUID(), 0);
  }

  #reconcileReview(tabId: string): void {
    const collection = this.#reviews.get(tabId);
    if (!collection && !this.#reviewReads.has(tabId)) return;
    if (!this.#reviewCovered(tabId) ||
        (collection && collection.owner !== (this.deps.sessionEligibility(tabId)?.remoteInstanceId ?? null))) {
      this.#dropReview(tabId);
    } else if (this.deps.sessionStatus(tabId) === "dormant-eligible") {
      this.#reviewReads.delete(tabId);
      if (collection) collection.dormant = true;
    } else if (collection && !collection.dormant && this.deps.reviewBindingCurrent?.(tabId, collection.binding) === false) {
      this.#dropReview(tabId);
    }
  }

  #reconcileReviews(): void {
    for (const tabId of this.#reviews.keys()) this.#reconcileReview(tabId);
    for (const tabId of this.#reviewReads.keys()) if (!this.#reviews.has(tabId)) this.#reconcileReview(tabId);
  }

  /** Rebuild authority at the point of use; neither role nor cached scopes are proof. */
  authorizeReview(auth: RemoteAuthContext | null, tabId: string, action: "read" | "edit" | "send"): NativeShareGuestAuth | null {
    if (!this.isEligibleSession(tabId)?.live) throw new Error("Review access denied.");
    if (auth?.kind !== "guest") {
      if (!this.#reviewCovered(tabId)) throw new Error("Review access denied.");
      return null;
    }
    let current: NativeShareGuestAuth;
    if (auth.scopeKind === "member") {
      const now = this.now();
      const person = auth.personId ? this.#people.get(auth.personId) : undefined;
      const device = person?.devices.find((d) => d.deviceId === auth.deviceId);
      if (!person || !device || person.status !== "active" ||
          (person.expiresAtMs !== null && person.expiresAtMs <= now) ||
          device.status !== "active" || device.credentialEpoch !== person.credentialEpoch ||
          auth.guestId !== memberGuestId(person.personId, device.deviceId) ||
          !safeEqualHex(auth.credentialDigest, device.sessionTokenHashHex)) throw new Error("Review access denied.");
      current = { ...auth, displayName: person.displayName, principalKind: "member",
        memberScope: this.#freshMemberScope(person, now) };
    } else {
      const guest = this.#guests.get(auth.guestId);
      if (!guest || guest.expiresAtMs <= this.now() ||
          !safeEqualHex(auth.credentialDigest, guest.tokenHash.toString("hex")) ||
          (guest.scopeKind === "project" && !this.#isProjectEligible(guest.projectCwd, guest.instanceId))) throw new Error("Review access denied.");
      current = this.#guestAuth(guest);
    }
    const caps = effectiveTabCapabilities(current, tabId, this.isEligibleSession);
    const participant = caps.includes("participate");
    if (!caps.includes("view") || (action !== "read" && (!participant || this.deps.needsWriteApprovalPin(tabId)))) throw new Error("Review access denied.");
    return { ...current, role: participant ? "participant" : "viewer" };
  }

  async #resolveReview(tabId: string, ranges: ReviewRange[]): Promise<ReviewResolution> {
    const result = await this.deps.resolveReviewSources?.(tabId, ranges).catch(() => null);
    if (!result || result.results.length !== ranges.length) throw new Error("Review source unavailable.");
    return result;
  }

  #acceptBinding(tabId: string, collection: NativeReviewCollection, binding: ReviewBinding): void {
    if (this.#reviews.get(tabId) !== collection) throw new Error(STALE_REVIEW);
    const previous = collection.binding;
    if (this.deps.reviewBindingCurrent?.(tabId, binding) === false ||
        collection.owner !== (this.deps.sessionEligibility(tabId)?.remoteInstanceId ?? null) ||
        previous.sessionId !== binding.sessionId || previous.root !== binding.root) {
      this.#dropReview(tabId);
      throw new Error(STALE_REVIEW);
    }
    // A hibernated session can resume on a fresh runtime, with the same logical identity.
    collection.binding = binding;
    collection.dormant = false;
  }

  async getReview(auth: RemoteAuthContext | null, tabId: string): Promise<ReviewSnapshot | null> {
    this.#reconcileReview(tabId);
    if (auth?.kind !== "guest" && !this.#reviewCovered(tabId)) return null;
    this.authorizeReview(auth, tabId, "read");
    const collection = this.#reviews.get(tabId);
    const version = collection?.version ?? 0;
    let read = this.#reviewReads.get(tabId);
    if (!read || read.collection !== collection || read.version !== version) {
      const { ranges, order } = collection?.batch() ?? { ranges: [], order: [] };
      read = { collection, version, order, readers: 0, promise: this.#resolveReview(tabId, ranges) };
      this.#reviewReads.set(tabId, read);
    }
    read.readers++;
    try {
      const { binding, results } = await read.promise;
      this.authorizeReview(auth, tabId, "read");
      if (!collection && this.#reviewReads.get(tabId) !== read) throw new Error(STALE_REVIEW);
      let current = this.#reviews.get(tabId);
      if (!current) {
        if (collection) throw new Error(STALE_REVIEW);
        current = new NativeReviewCollection(binding, this.deps.sessionEligibility(tabId)?.remoteInstanceId ?? null);
        this.#reviews.set(tabId, current);
      }
      if ((collection && collection !== current) || current.version !== version) throw new Error(STALE_REVIEW);
      this.#acceptBinding(tabId, current, binding);
      return current.snapshot(results, read.order);
    } finally {
      if (--read.readers === 0 && this.#reviewReads.get(tabId) === read) this.#reviewReads.delete(tabId);
    }
  }

  checkReviewResponse(auth: RemoteAuthContext | null, tabId: string, epoch: string, version: number): boolean {
    try {
      this.#reconcileReview(tabId);
      this.authorizeReview(auth, tabId, "read");
      const current = this.#reviews.get(tabId);
      return current?.epoch === epoch && current.version === version && !current.dormant;
    } catch {
      return false;
    }
  }

  async editReview(auth: RemoteAuthContext | null, tabId: string, edit: ReviewEdit): Promise<ReviewAck> {
    this.#reconcileReview(tabId);
    const principal = this.authorizeReview(auth, tabId, "edit");
    const collection = this.#reviews.get(tabId);
    if (!collection || collection.epoch !== edit.epoch) throw new Error(STALE_REVIEW);
    const op = collection.operation(collection.author(principal), edit);
    const retry = collection.receipt(op);
    const { binding, results } = await this.#resolveReview(tabId, retry ? [] : [collection.target(edit)]);
    const actor = collection.author(this.authorizeReview(auth, tabId, "edit"));
    this.#acceptBinding(tabId, collection, binding);
    const committed = collection.receipt(op);
    if (committed) return committed;
    let availableBytes = 32 * 1024 * 1024;
    let count = 0;
    for (const other of this.#reviews.values()) {
      if (!other.bytes || other === collection) continue;
      availableBytes -= other.bytes;
      count++;
    }
    if (count >= 64) throw new Error("Host review collection limit reached.");
    const ack = collection.commit(edit, actor, op, results[0]!, this.now(), availableBytes);
    this.deps.onReviewChanged?.(tabId, collection.epoch, ack.version);
    return ack;
  }

  async prepareReview(auth: RemoteAuthContext | null, tabId: string, selection: ReviewSelection) {
    this.#reconcileReview(tabId);
    this.authorizeReview(auth, tabId, "send");
    const collection = this.#reviews.get(tabId);
    if (!collection || collection.epoch !== selection.epoch) throw new Error(STALE_REVIEW);
    // A polling read might predate Send. Require a fresh owner proof after the click.
    const version = collection.version;
    const { ranges, order } = collection.batch();
    const { binding, results } = await this.#resolveReview(tabId, ranges);
    const principal = this.authorizeReview(auth, tabId, "send");
    this.#acceptBinding(tabId, collection, binding);
    if (collection.version !== version) throw new Error(STALE_REVIEW);
    const snapshot = collection.snapshot(results, order);
    const body = reviewBody(snapshot, selection.messageIds);
    if (reviewHash(body) !== selection.previewHash) throw new Error(STALE_REVIEW);
    return { body, actor: collection.author(principal), binding: collection.binding,
      epoch: snapshot.epoch, version: snapshot.version };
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
    this.revokeSharedDocAccess(null, tabId, "share-stopped");
    this.revokeSharedArtifactAccess(null, tabId, "share-stopped");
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
    const guest = this.#guests.get(guestId)!;
    this.revokeSharedDocAccess(guestId, guest.scopeKind === "tab" ? guest.tabId : null, "guest-kicked");
    this.revokeSharedArtifactAccess(guestId, guest.scopeKind === "tab" ? guest.tabId : null, "guest-kicked");
    this.#deleteGuest(guestId);
    this.#clearSharedDocPresenceForGuest(guestId);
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
  #markAllDisconnected(): boolean {
    let hadConnected = false;
    for (const guest of this.#guests.values()) {
      if (guest.connected) {
        guest.connected = false;
        hadConnected = true;
      }
    }
    if (this.#connectedMemberDevices.size > 0) {
      this.#connectedMemberDevices.clear();
      hadConnected = true;
    }
    return hadConnected;
  }

  suspendAll(): void {
    this.#flushSharedDocSaves();
    this.#flushSharedArtifactSaves();
    this.#clearExpiryTimer();
    const hadConnected = this.#markAllDisconnected();
    this.deps.disconnectAllGuests("going-away");
    if (hadConnected || this.#publishedPresenceTabs.size > 0) {
      this.publishAll();
    }
  }

  /**
   * Reversible pause when the user turns Native Multiplayer off in Settings → Experimental.
   * Disconnects guests on both transports and clears transient state while preserving
   * saved documents, publications, memberships, grants, and temporary access records.
   */
  pauseSharing(): void {
    this.#globalGeneration += 1;
    this.#clearExpiryTimer();
    this.deps.disconnectAllGuests("sharing-disabled");
    const hadConnected = this.#markAllDisconnected();
    this.#pendingApprovals.clear();
    this.#webauthnChallenges.clear();
    this.#sharedDocPresence.clear();
    this.#reviewReads.clear();
    for (const tabId of [...this.#reviews.keys()]) this.#dropReview(tabId);
    for (const tabId of new Set([...this.#chatByTab.keys(), ...this.#uploadsByTab.keys()])) {
      this.#clearTabEphemeral(tabId);
    }
    clearAllGuestUploads();
    this.#flushSharedDocSaves();
    this.#flushSharedArtifactSaves();
    if (hadConnected || this.#publishedPresenceTabs.size > 0) {
      this.publishAll();
    }
    this.publishPeopleState();
  }

  /** Called when Remote access or Managed Share becomes reachable, or when Multiplayer is re-enabled. */
  resumeAll(): void {
    if (!this.deps.enabled()) return;
    this.#flushSharedDocSaves();
    this.#flushSharedArtifactSaves();
    this.#pruneExpired();
    this.revokeIneligible();
    this.#scheduleExpiryTimer();
    this.publishAll();
    this.publishPeopleState();
  }

  /** Retries flushing dirty shared documents and publications independently. */
  retryDirtySaves(): void {
    this.#flushSharedDocSaves();
    this.#flushSharedArtifactSaves();
  }

  /** Strict inventory of manager-owned shared work and access records for purge preview. */
  inspectInventory(): {
    documents: number;
    publications: number;
    usableLinks: number;
    temporaryGuests: number;
    activeMembers: number;
    unsaved: number;
    tokens: string[];
  } {
    if (this.#loadUnreadable) {
      throw new Error("Native sharing access file could not be read.");
    }
    const now = this.now();
    const docEntries = this.#sharedDocStore?.inspectDiskEntries() ?? [];
    const artEntries = this.#sharedArtifactStore?.inspectDiskEntries() ?? [];

    const docIds = new Set<string>(docEntries.map((e) => e.docId));
    for (const docId of this.#sharedDocDirty) docIds.add(docId);

    const artIds = new Set<string>(artEntries.map((e) => e.shareArtifactId));
    for (const artId of this.#sharedArtifactDirty) artIds.add(artId);

    let usableLinks = 0;
    const tokens: string[] = [`gen:${this.#globalGeneration}`];
    for (const l of this.#links.values()) {
      if (isUsableShareLink(l, now)) {
        usableLinks += 1;
        tokens.push(`link:${l.shareId}:${l.usesCount}:${l.expiresAtMs}`);
      }
    }
    let temporaryGuests = 0;
    for (const g of this.#guests.values()) {
      if (g.expiresAtMs > now) {
        temporaryGuests += 1;
        tokens.push(`guest:${g.guestId}:${g.expiresAtMs}`);
      }
    }
    let activeMembers = 0;
    for (const p of this.#people.values()) {
      const expired = p.expiresAtMs !== null && p.expiresAtMs <= now;
      if (p.status === "active" && !expired) {
        activeMembers += 1;
      }
    }
    for (const e of docEntries) {
      tokens.push(`doc:${e.docId}:${e.size}:${Math.trunc(e.mtimeMs)}`);
    }
    for (const docId of this.#sharedDocDirty) {
      const doc = this.#sharedDocs.get(docId);
      tokens.push(`doc-dirty:${docId}:${doc?.revision ?? 0}`);
    }
    for (const e of artEntries) {
      tokens.push(`art:${e.shareArtifactId}:${e.size}:${Math.trunc(e.mtimeMs)}`);
    }
    for (const artId of this.#sharedArtifactDirty) {
      const art = this.#sharedArtifacts.get(artId);
      tokens.push(`art-dirty:${artId}:${art?.lastKnownStateRevision ?? 0}`);
    }
    tokens.sort();
    return {
      documents: docIds.size,
      publications: artIds.size,
      usableLinks,
      temporaryGuests,
      activeMembers,
      unsaved: this.#sharedDocDirty.size + this.#sharedArtifactDirty.size,
      tokens,
    };
  }

  /** Permanent purge: deletes temporary links/guests, shared documents and publications. Preserves people/groups. */
  clearAll(): void {
    clearTimeout(this.#sharedDocSaveTimer);
    this.#sharedDocSaveTimer = undefined;
    clearTimeout(this.#sharedArtifactSaveTimer);
    this.#sharedArtifactSaveTimer = undefined;
    this.#globalGeneration += 1;
    this.#clearExpiryTimer();
    this.deps.disconnectAllGuests("sharing-disabled");
    this.#connectedMemberDevices.clear();
    this.#pendingApprovals.clear();
    this.#webauthnChallenges.clear();
    this.#sharedDocPresence.clear();
    this.#reviewReads.clear();
    for (const tabId of [...this.#reviews.keys()]) this.#dropReview(tabId);
    for (const tabId of new Set([...this.#chatByTab.keys(), ...this.#uploadsByTab.keys()])) {
      this.#clearTabEphemeral(tabId);
    }
    clearAllGuestUploads();

    const errors: unknown[] = [];
    try {
      this.#sharedDocStore?.deleteAll();
      this.#sharedDocDirty.clear();
      this.#sharedDocs.clear();
      this.#sharedDocReceipts.clear();
      this.#sharedDocUndo.clear();
    } catch (err) {
      errors.push(err);
      this.#sharedDocDirty.clear();
      this.#sharedDocs.clear();
      if (this.#sharedDocStore) {
        for (const doc of this.#sharedDocStore.loadAll()) {
          this.#sharedDocs.set(doc.docId, doc);
        }
      }
    }

    for (const binding of this.#sharedArtifacts.values()) {
      this.#notifyAllGrantedArtifactGuestsRevoked(binding, "sharing-disabled");
    }
    try {
      this.#sharedArtifactStore?.deleteAll();
      this.#sharedArtifactDirty.clear();
      this.#sharedArtifacts.clear();
      this.#sharedArtifactSummaryCache.clear();
    } catch (err) {
      errors.push(err);
      this.#sharedArtifactDirty.clear();
      this.#sharedArtifacts.clear();
      this.#sharedArtifactSummaryCache.clear();
      if (this.#sharedArtifactStore) {
        for (const binding of this.#sharedArtifactStore.loadAll()) {
          this.#sharedArtifacts.set(binding.shareArtifactId, binding);
        }
      }
    }

    const hadAny =
      this.#links.size > 0 ||
      this.#guests.size > 0 ||
      this.#publishedPresenceTabs.size > 0;
    const prevLinks = new Map(this.#links);
    const prevLiveSecrets = new Map(this.#liveSecrets);
    const prevGuests = new Map(this.#guests);
    const prevTokens = new Map(this.#tokens);
    this.#links.clear();
    this.#liveSecrets.clear();
    this.#guests.clear();
    this.#tokens.clear();
    try {
      this.#persist(false, true);
    } catch (err) {
      for (const [k, v] of prevLinks) this.#links.set(k, v);
      for (const [k, v] of prevLiveSecrets) this.#liveSecrets.set(k, v);
      for (const [k, v] of prevGuests) this.#guests.set(k, v);
      for (const [k, v] of prevTokens) this.#tokens.set(k, v);
      errors.push(err);
    }

    if (hadAny) this.publishAll();
    this.publishPeopleState();
    if (errors.length > 0) {
      const first = errors[0];
      throw first instanceof Error ? first : new Error(String(first));
    }
  }

  /** Re-evaluates all tabs and projects against live/dormant/ineligible status and approval posture. */
  revokeIneligible(): void {
    this.#reconcileReviews();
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
    for (const binding of this.#sharedArtifacts.values()) {
      tabIds.add(binding.tabId);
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
        this.#deleteSharedArtifactsForTab(tabId, "session-unavailable");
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
            this.revokeSharedArtifactAccess(g.guestId, tabId, "approval-unpinned");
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
    this.#reconcileReviews();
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
    const now = this.now();
    for (const person of this.#people.values()) {
      if (person.expiresAtMs !== null && person.expiresAtMs > now) soonest = Math.min(soonest, person.expiresAtMs);
    }
    if (!Number.isFinite(soonest)) return;
    const delay = Math.min(2_147_483_647, Math.max(0, soonest - now));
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

  readonly #projectHandleSalt = randomBytes(16);
  readonly #handleToProjectKey = new Map<string, string>();
  readonly #projectKeyToHandle = new Map<string, string>();

  projectHandleForKey(projectKey: string): string {
    const existing = this.#projectKeyToHandle.get(projectKey);
    if (existing !== undefined) return existing;
    const digestHex = createHash("sha256")
      .update(this.#projectHandleSalt)
      .update("\0")
      .update(projectKey)
      .digest("hex")
      .slice(0, 16);
    const handle = `proj_${digestHex}`;
    this.#projectKeyToHandle.set(projectKey, handle);
    this.#handleToProjectKey.set(handle, projectKey);
    return handle;
  }

  resolveProjectHandle(
    handle: string,
  ): { projectCwd: string; instanceId: string | null; projectKey: string } | null {
    const projectKey = this.#handleToProjectKey.get(handle);
    if (!projectKey) return null;
    const sep = projectKey.indexOf("\0");
    if (sep < 0) return null;
    const rawInstance = projectKey.slice(0, sep);
    const projectCwd = projectKey.slice(sep + 1);
    return {
      projectKey,
      instanceId: rawInstance === "local" ? null : rawInstance,
      projectCwd,
    };
  }

  verifyCollaboratorStartAuth(
    auth: NativeShareGuestAuth,
    projectHandle: string,
  ): CollaboratorLaunchAuthResult {
    if (!this.enabled()) {
      return { ok: false, code: "revoked", message: "Multiplayer is disabled on this host." };
    }
    const now = this.now();
    const resolvedHandle = this.resolveProjectHandle(projectHandle);
    if (!resolvedHandle) {
      return { ok: false, code: "not_found", message: "Shared project not found." };
    }
    const scopeKind = auth.scopeKind ?? "tab";
    if (scopeKind === "tab") {
      return { ok: false, code: "forbidden", message: "Single-session links cannot start new sessions." };
    }
    if (scopeKind === "project") {
      const guest = this.#guests.get(auth.guestId);
      if (!guest || guest.expiresAtMs <= now) {
        return { ok: false, code: "revoked", message: "Your guest access has expired or been revoked." };
      }
      const guestKey =
        guest.projectCwd !== undefined
          ? makeProjectKey(guest.instanceId ?? null, guest.projectCwd)
          : null;
      if (guestKey !== resolvedHandle.projectKey || guest.allowStartSession !== true) {
        return { ok: false, code: "forbidden", message: "Starting sessions is not enabled for this link." };
      }
      const proj = this.#isProjectEligible(resolvedHandle.projectCwd, resolvedHandle.instanceId);
      return {
        ok: true,
        projectCwd: resolvedHandle.projectCwd,
        instanceId: resolvedHandle.instanceId,
        projectKey: resolvedHandle.projectKey,
        projectName: proj?.projectName ?? guest.projectName ?? resolvedHandle.projectCwd,
        launchPolicy: guest.launchPolicy ?? { ...DEFAULT_SHARE_PROJECT_LAUNCH_POLICY },
        actor: {
          name: guest.displayName,
          principalKind: "guest",
          principalId: guest.guestId,
          at: new Date(now).toISOString(),
        },
      };
    }

    // Named member
    const person = auth.personId ? this.#people.get(auth.personId) : undefined;
    const device = person?.devices.find((d) => d.deviceId === auth.deviceId);
    if (
      !person ||
      person.status !== "active" ||
      (person.expiresAtMs !== null && person.expiresAtMs <= now) ||
      !device ||
      device.status !== "active" ||
      device.credentialEpoch !== person.credentialEpoch
    ) {
      return { ok: false, code: "revoked", message: "Your access has been revoked or expired." };
    }
    const { snapshot } = resolvePersonEffectiveAccess(
      person,
      Array.from(this.#groups.values()),
      this.#catalog(),
      now,
      (k) => this.projectHandleForKey(k),
    );
    const projectEntry = snapshot.projects[resolvedHandle.projectKey];
    if (!projectEntry || !projectEntry.capabilities.includes("start_session")) {
      return { ok: false, code: "forbidden", message: "You do not have permission to start sessions in this project." };
    }
    return {
      ok: true,
      projectCwd: resolvedHandle.projectCwd,
      instanceId: resolvedHandle.instanceId,
      projectKey: resolvedHandle.projectKey,
      projectName: projectEntry.projectName,
      launchPolicy: projectEntry.launchPolicy,
      actor: {
        name: person.displayName,
        principalKind: "member",
        principalId: person.personId,
        at: new Date(now).toISOString(),
      },
    };
  }

  verifyCollaboratorResumeAuth(
    auth: NativeShareGuestAuth,
    tabId: string,
  ): CollaboratorLaunchAuthResult {
    if (!this.enabled()) {
      return { ok: false, code: "revoked", message: "Multiplayer is disabled on this host." };
    }
    const now = this.now();
    const session = this.deps.sessionEligibility(tabId);
    if (
      !session ||
      !session.owned ||
      !session.local ||
      session.private ||
      session.chat ||
      session.mode !== "rpc" ||
      !session.projectKey
    ) {
      return { ok: false, code: "ineligible", message: "This session cannot be resumed by collaborators." };
    }
    const sep = session.projectKey.indexOf("\0");
    if (sep < 0) {
      return { ok: false, code: "ineligible", message: "This session cannot be resumed by collaborators." };
    }
    const rawInstance = session.projectKey.slice(0, sep);
    const instanceId = rawInstance === "local" ? null : rawInstance;
    const projectCwd = session.projectKey.slice(sep + 1);

    const scopeKind = auth.scopeKind ?? "tab";
    if (scopeKind === "tab") {
      return { ok: false, code: "forbidden", message: "Single-session links cannot resume hibernated sessions." };
    }
    if (scopeKind === "project") {
      const guest = this.#guests.get(auth.guestId);
      if (!guest || guest.expiresAtMs <= now) {
        return { ok: false, code: "revoked", message: "Your guest access has expired or been revoked." };
      }
      const guestKey =
        guest.projectCwd !== undefined
          ? makeProjectKey(guest.instanceId ?? null, guest.projectCwd)
          : null;
      if (guestKey !== session.projectKey || guest.allowResumeSession !== true) {
        return { ok: false, code: "forbidden", message: "Resuming sessions is not enabled for this link." };
      }
      const proj = this.#isProjectEligible(projectCwd, instanceId);
      return {
        ok: true,
        projectCwd,
        instanceId,
        projectKey: session.projectKey,
        projectName: proj?.projectName ?? guest.projectName ?? projectCwd,
        launchPolicy: guest.launchPolicy ?? { ...DEFAULT_SHARE_PROJECT_LAUNCH_POLICY },
        actor: {
          name: guest.displayName,
          principalKind: "guest",
          principalId: guest.guestId,
          at: new Date(now).toISOString(),
        },
      };
    }

    // Named member
    const person = auth.personId ? this.#people.get(auth.personId) : undefined;
    const device = person?.devices.find((d) => d.deviceId === auth.deviceId);
    if (
      !person ||
      person.status !== "active" ||
      (person.expiresAtMs !== null && person.expiresAtMs <= now) ||
      !device ||
      device.status !== "active" ||
      device.credentialEpoch !== person.credentialEpoch
    ) {
      return { ok: false, code: "revoked", message: "Your access has been revoked or expired." };
    }
    const snapshot = this.#freshMemberScope(person, now);
    const hasOverride = Object.prototype.hasOwnProperty.call(snapshot.sessionOverrides, tabId);
    const projectEntry = snapshot.projects[session.projectKey];
    const effectiveCaps = hasOverride
      ? snapshot.sessionOverrides[tabId]!.capabilities
      : (projectEntry?.capabilities ?? []);
    if (!effectiveCaps.includes("resume_session")) {
      return { ok: false, code: "forbidden", message: "You do not have permission to resume this session." };
    }
    return {
      ok: true,
      projectCwd,
      instanceId,
      projectKey: session.projectKey,
      projectName: projectEntry?.projectName ?? projectCwd,
      launchPolicy: projectEntry?.launchPolicy ?? { ...DEFAULT_SHARE_PROJECT_LAUNCH_POLICY },
      actor: {
        name: person.displayName,
        principalKind: "member",
        principalId: person.personId,
        at: new Date(now).toISOString(),
      },
    };
  }

  #guestAuth(guest: GuestRecord): NativeShareGuestAuth {
    const projectKey =
      guest.scopeKind === "project" && guest.projectCwd !== undefined
        ? makeProjectKey(guest.instanceId ?? null, guest.projectCwd)
        : undefined;
    const projInfo =
      guest.scopeKind === "project" && guest.projectCwd !== undefined
        ? this.#isProjectEligible(guest.projectCwd, guest.instanceId ?? null)
        : null;
    return {
      kind: "guest",
      guestId: guest.guestId,
      shareId: guest.shareId,
      scopeKind: guest.scopeKind,
      tabId: guest.tabId,
      ...(guest.projectName !== undefined ? { projectName: guest.projectName } : {}),
      ...(projectKey !== undefined
        ? {
            projectKey,
            projectHandle: this.projectHandleForKey(projectKey),
            projectHostLabel: projInfo?.hostLabel ?? guest.hostLabel,
            projectHostStatus: projInfo?.hostStatus ?? "online",
          }
        : {}),
      ...(guest.scopeKind === "project" && guest.allowStartSession === true
        ? { allowStartSession: true }
        : {}),
      ...(guest.scopeKind === "project" && guest.allowResumeSession === true
        ? { allowResumeSession: true }
        : {}),
      ...(guest.scopeKind === "project" && guest.launchPolicy !== undefined
        ? { launchPolicy: guest.launchPolicy }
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
      ...(link.guestDisplayName !== undefined ? { guestDisplayName: link.guestDisplayName } : {}),
      url: this.#computeLinkUrl(link.shareId),
      maxUses: link.maxUses,
      usesCount: link.usesCount,
      createdAtMs: link.createdAtMs,
      expiresAtMs: link.expiresAtMs,
      ...(link.scopeKind === "project" && link.allowStartSession === true
        ? { allowStartSession: true }
        : {}),
      ...(link.scopeKind === "project" && link.allowResumeSession === true
        ? { allowResumeSession: true }
        : {}),
      ...(link.scopeKind === "project" && link.launchPolicy !== undefined
        ? { launchPolicy: link.launchPolicy }
        : {}),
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
      ...(guest.scopeKind === "project" && guest.allowStartSession === true
        ? { allowStartSession: true }
        : {}),
      ...(guest.scopeKind === "project" && guest.allowResumeSession === true
        ? { allowResumeSession: true }
        : {}),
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
    this.#reconcileReviews();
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
        principalKind: "guest",
      });
    }
    // Deduplicate connected member devices by personId
    const seenPersons = new Set<string>();
    for (const [gId, conn] of this.#connectedMemberDevices) {
      if (conn.viewedTabId !== tabId || seenPersons.has(conn.personId)) continue;
      const person = this.#people.get(conn.personId);
      if (!person || person.status !== "active") continue;
      if (person.expiresAtMs !== null && person.expiresAtMs <= now) continue;
      const snapshot = this.#getMemberSnapshot(person, now);
      const sessionInfo = this.deps.sessionEligibility(tabId);
      const override = Object.prototype.hasOwnProperty.call(snapshot.sessionOverrides, tabId)
        ? snapshot.sessionOverrides[tabId]!.capabilities
        : sessionInfo?.projectKey
          ? (snapshot.projects[sessionInfo.projectKey]?.capabilities ?? [])
          : [];
      if (!override.includes("view")) continue;
      seenPersons.add(conn.personId);
      entries.push({
        guestId: gId,
        displayName: person.displayName,
        role: override.includes("participate") ? "participant" : "viewer",
        principalKind: "member",
        personId: person.personId,
      });
    }
    if (entries.length > 0) this.#publishedPresenceTabs.add(tabId);
    else this.#publishedPresenceTabs.delete(tabId);
    this.deps.publishPresence(tabId, entries);
  }

  // ── Named Membership & Groups implementation ────────────────────────────

  hostLabel(): string {
    return this.deps.hostLabel();
  }

  #catalog(): ShareAccessCatalog {
    return this.deps.listAllEligibleCatalog?.() ?? { projects: [], sessions: [] };
  }

  #getMemberSnapshot(person: PersistedSharePerson, now: number): MemberServerGrantSnapshot {
    const cached = this.#memberSnapshotCache.get(person.personId);
    if (
      cached !== undefined &&
      cached.authVersion === this.#memberAuthVersion &&
      now - cached.cachedAtMs < 2000
    ) {
      return cached.snapshot;
    }
    const snapshot = this.#freshMemberScope(person, now);
    this.#memberSnapshotCache.set(person.personId, {
      authVersion: this.#memberAuthVersion,
      cachedAtMs: now,
      snapshot,
    });
    return snapshot;
  }

  #buildMemberAuth(person: PersistedSharePerson, device: PersistedMemberDevice, tokenHashHex: string): NativeShareGuestAuth | null {
    const now = this.now();
    if (!this.deps.enabled()) return null;
    if (person.status !== "active") return null;
    if (person.expiresAtMs !== null && person.expiresAtMs <= now) return null;
    if (device.status !== "active" || device.credentialEpoch !== person.credentialEpoch) return null;

    const snapshot = this.#getMemberSnapshot(person, now);
    const hasAnyParticipate =
      Object.values(snapshot.projects).some((p) => p.capabilities.includes("participate")) ||
      Object.values(snapshot.sessionOverrides).some((s) => s.capabilities.includes("participate"));

    return {
      kind: "guest",
      guestId: memberGuestId(person.personId, device.deviceId),
      shareId: null,
      scopeKind: "member",
      principalKind: "member",
      personId: person.personId,
      deviceId: device.deviceId,
      tabId: "",
      role: hasAnyParticipate ? "participant" : "viewer",
      displayName: person.displayName,
      hostLabel: this.deps.hostLabel(),
      credentialDigest: tokenHashHex,
      memberScope: snapshot,
      authVersion: this.#memberAuthVersion,
    };
  }

  #buildPersonSummary(person: PersistedSharePerson): SharePersonSummary {
    const now = this.now();
    const allGroups = Array.from(this.#groups.values());
    const { report } = resolvePersonEffectiveAccess(
      person,
      allGroups,
      this.#catalog(),
      now,
      (k) => this.projectHandleForKey(k),
    );
    const groupIds = allGroups
      .filter((g) => g.memberPersonIds.includes(person.personId))
      .map((g) => g.groupId);

    const origin = this.deps.resolveShareOrigin(this.deps.remoteState());
    let activeInvite: ShareMemberInviteSummary | null = null;
    if (person.activeInvite && person.activeInvite.expiresAtMs > now) {
      const liveSecret = this.#liveInviteSecrets.get(person.activeInvite.inviteId);
      const url =
        origin && liveSecret
          ? `${origin}${NATIVE_SHARE_INVITE_PATH_PREFIX}${encodeURIComponent(person.activeInvite.inviteId)}#${liveSecret}`
          : null;
      activeInvite = {
        inviteId: person.activeInvite.inviteId,
        url,
        createdAtMs: person.activeInvite.createdAtMs,
        expiresAtMs: person.activeInvite.expiresAtMs,
        requireApproval: person.activeInvite.requireApproval,
        reissueCount: person.activeInvite.reissueCount,
      };
    }

    const devices: ShareMemberDeviceSummary[] = person.devices.map((d) => ({
      deviceId: d.deviceId,
      label: d.label,
      credentialType: d.credentialType,
      status: d.status,
      createdAtMs: d.createdAtMs,
      lastSeenAtMs: d.lastSeenAtMs,
      connected: this.#connectedMemberDevices.has(memberGuestId(person.personId, d.deviceId)),
      userAgent: d.userAgent,
      remoteAddress: d.remoteAddress,
    }));

    const pendingDevices: ShareMemberDeviceSummary[] = [];
    for (const pending of this.#pendingApprovals.values()) {
      if (pending.personId !== person.personId || pending.decision !== "pending" || pending.expiresAtMs <= now) {
        continue;
      }
      pendingDevices.push({
        deviceId: pending.deviceId,
        label: pending.label,
        credentialType: pending.credentialType,
        status: "pending_approval",
        createdAtMs: pending.createdAtMs,
        lastSeenAtMs: pending.createdAtMs,
        connected: false,
        userAgent: pending.userAgent,
        remoteAddress: pending.remoteAddress,
        verificationCode: pending.verificationCode,
        approvalExpiresAtMs: pending.expiresAtMs,
      });
    }

    let presenceState: SharePersonPresenceState;
    if (person.status === "suspended") {
      presenceState = "suspended";
    } else if (person.expiresAtMs !== null && person.expiresAtMs <= now) {
      presenceState = "expired";
    } else if (devices.some((d) => d.connected)) {
      presenceState = "online";
    } else if (devices.length === 0 && activeInvite !== null) {
      presenceState = "invited";
    } else {
      presenceState = "offline";
    }

    return {
      personId: person.personId,
      displayName: person.displayName,
      note: person.note,
      status: person.status,
      presenceState,
      defaultPreset: person.defaultPreset,
      expiresAtMs: person.expiresAtMs,
      credentialEpoch: person.credentialEpoch,
      createdAtMs: person.createdAtMs,
      updatedAtMs: person.updatedAtMs,
      groupIds,
      projectGrants: person.projectGrants.map((g) => ({ ...g, capabilities: [...g.capabilities] })),
      sessionGrants: person.sessionGrants.map((g) => ({ ...g, capabilities: [...g.capabilities] })),
      sessionRestrictions: person.sessionRestrictions.map((r) => ({ ...r })),
      activeInvite,
      devices,
      pendingDevices,
      effectiveAccess: report,
    };
  }

  #buildGroupSummary(group: PersistedShareGroup): ShareGroupSummary {
    return {
      groupId: group.groupId,
      name: group.name,
      description: group.description,
      memberPersonIds: [...group.memberPersonIds],
      projectGrants: group.projectGrants.map((g) => ({ ...g, capabilities: [...g.capabilities] })),
      sessionGrants: group.sessionGrants.map((g) => ({ ...g, capabilities: [...g.capabilities] })),
      sessionRestrictions: group.sessionRestrictions.map((r) => ({ ...r })),
      createdAtMs: group.createdAtMs,
      updatedAtMs: group.updatedAtMs,
    };
  }

  getPeopleState(): SharePeopleSnapshot {
    const people = Array.from(this.#people.values())
      .map((p) => this.#buildPersonSummary(p))
      .sort((a, b) => a.displayName.localeCompare(b.displayName));
    const groups = Array.from(this.#groups.values())
      .map((g) => this.#buildGroupSummary(g))
      .sort((a, b) => a.name.localeCompare(b.name));
    const pendingApprovalCount = people.reduce((sum, p) => sum + p.pendingDevices.length, 0);
    return {
      enabled: this.deps.enabled(),
      requireApprovalByDefault: this.#requireApprovalByDefault,
      people,
      groups,
      pendingApprovalCount,
    };
  }

  publishPeopleState(): void {
    this.#reconcileReviews();
    this.#scheduleExpiryTimer();
    this.deps.publishPeopleState?.(this.getPeopleState());
  }

  #syncMemberSockets(personIds: Iterable<string>): void {
    this.#memberAuthVersion += 1;
    this.#memberSnapshotCache.clear();
    for (const personId of personIds) {
      const person = this.#people.get(personId);
      if (!person || person.status !== "active" || (person.expiresAtMs !== null && person.expiresAtMs <= this.now())) {
        this.deps.disconnectMember?.(personId, "member-revoked");
        continue;
      }
      this.deps.refreshMemberAuth?.(personId, (deviceId) => {
        const device = person.devices.find((d) => d.deviceId === deviceId);
        if (!device) return null;
        return this.#buildMemberAuth(person, device, device.sessionTokenHashHex);
      });
      this.#reconcileMemberSharedArtifactAccess(personId);
    }
  }

  refreshAllMembers(): void {
    if (this.#people.size === 0) return;
    this.#syncMemberSockets(this.#people.keys());
  }

  async #pinWriteApprovalForGrants(grants: ShareGrantsPatch): Promise<void> {
    const tabIds = new Set<string>();
    for (const pg of grants.projectGrants) {
      if (!pg.capabilities.includes("participate")) continue;
      const info = this.deps.resolveProject?.(pg.projectCwd, pg.instanceId);
      if (info) {
        for (const tabId of info.liveEligibleTabIds) tabIds.add(tabId);
      }
    }
    for (const sg of grants.sessionGrants) {
      if (sg.capabilities.includes("participate")) tabIds.add(sg.tabId);
    }
    for (const tabId of tabIds) {
      if (this.deps.needsWriteApprovalPin(tabId)) {
        await this.deps.pinWriteApproval(tabId);
      }
    }
  }

  setRequireApprovalByDefault(requireApproval: boolean): SharePeopleSnapshot {
    this.#requireApprovalByDefault = Boolean(requireApproval);
    this.#persist();
    const state = this.getPeopleState();
    this.deps.publishPeopleState?.(state);
    return state;
  }

  async createPerson(input: SharePersonCreateInput): Promise<SharePersonSummary> {
    const displayName = parseGuestDisplayName(input.displayName);
    if (!displayName) throw new Error("Invalid display name");
    const now = this.now();
    if (input.expiresAtMs !== undefined && input.expiresAtMs !== null && input.expiresAtMs <= now) {
      throw new Error("Expiration time must be in the future");
    }
    const personId = `per_${randomBytes(16).toString("hex")}`;
    const projectGrants = (input.projectGrants ?? []).map((g) => ({
      ...g,
      grantId: g.grantId || `gr_${randomUUID().slice(0, 8)}`,
      capabilities: normalizeShareCapabilities(g.capabilities),
    })).filter((g) => g.capabilities.length > 0);
    const sessionGrants = (input.sessionGrants ?? []).map((g) => ({
      ...g,
      grantId: g.grantId || `gr_${randomUUID().slice(0, 8)}`,
      capabilities: normalizeShareCapabilities(g.capabilities),
    })).filter((g) => g.capabilities.length > 0);
    const sessionRestrictions = (input.sessionRestrictions ?? []).map((r) => ({
      ...r,
      restrictionId: r.restrictionId || `rs_${randomUUID().slice(0, 8)}`,
      restriction: normalizeShareSessionRestriction(r.restriction),
    }));

    const pinProjectGrants = [...projectGrants];
    const pinSessionGrants = [...sessionGrants];
    for (const groupId of input.groupIds ?? []) {
      const group = this.#groups.get(groupId);
      if (group) {
        pinProjectGrants.push(...group.projectGrants);
        pinSessionGrants.push(...group.sessionGrants);
      }
    }
    await this.#pinWriteApprovalForGrants({
      projectGrants: pinProjectGrants,
      sessionGrants: pinSessionGrants,
      sessionRestrictions,
    });

    const commitNow = this.now();
    const person: PersistedSharePerson = {
      personId,
      displayName,
      note: (input.note ?? "").slice(0, 256),
      status: "active",
      defaultPreset: input.defaultPreset ?? "viewer",
      expiresAtMs: input.expiresAtMs ?? null,
      credentialEpoch: 1,
      projectGrants,
      sessionGrants,
      sessionRestrictions,
      activeInvite: null,
      devices: [],
      createdAtMs: commitNow,
      updatedAtMs: commitNow,
    };
    this.#people.set(personId, person);

    for (const groupId of input.groupIds ?? []) {
      const group = this.#groups.get(groupId);
      if (group && !group.memberPersonIds.includes(personId)) {
        group.memberPersonIds.push(personId);
        group.updatedAtMs = commitNow;
      }
    }

    this.#persist();
    this.publishPeopleState();
    return this.#buildPersonSummary(person);
  }

  updatePerson(personId: string, patch: SharePersonUpdateInput): SharePersonSummary {
    const person = this.#people.get(personId);
    if (!person) throw new Error("Person not found");
    if (patch.displayName !== undefined) {
      const parsed = parseGuestDisplayName(patch.displayName);
      if (!parsed) throw new Error("Invalid display name");
      person.displayName = parsed;
    }
    if (patch.note !== undefined) person.note = patch.note.slice(0, 256);
    if (patch.defaultPreset !== undefined) person.defaultPreset = patch.defaultPreset;
    if (patch.expiresAtMs !== undefined) {
      if (patch.expiresAtMs !== null && patch.expiresAtMs <= this.now()) {
        throw new Error("Expiration time must be in the future");
      }
      person.expiresAtMs = patch.expiresAtMs;
    }
    person.updatedAtMs = this.now();
    this.#persist();
    this.#syncMemberSockets([personId]);
    this.publishPeopleState();
    return this.#buildPersonSummary(person);
  }

  deletePerson(personId: string): void {
    const person = this.#people.get(personId);
    if (!person) return;
    if (person.activeInvite) {
      this.#inviteIndex.delete(person.activeInvite.inviteId);
      this.#liveInviteSecrets.delete(person.activeInvite.inviteId);
    }
    for (const d of person.devices) {
      this.#memberSessionTokens.delete(d.sessionTokenHashHex);
      if (d.passkey) this.#passkeyCredentials.delete(d.passkey.credentialId);
      this.#connectedMemberDevices.delete(memberGuestId(personId, d.deviceId));
    }
    for (const [reqId, pending] of this.#pendingApprovals) {
      if (pending.personId === personId) this.#pendingApprovals.delete(reqId);
    }
    for (const group of this.#groups.values()) {
      const idx = group.memberPersonIds.indexOf(personId);
      if (idx >= 0) {
        group.memberPersonIds.splice(idx, 1);
        group.updatedAtMs = this.now();
      }
    }
    this.revokeSharedArtifactAccess(personId, null, "member-revoked", "person");
    this.#people.delete(personId);
    this.#persist();
    this.deps.disconnectMember?.(personId, "member-revoked");
    this.publishPeopleState();
  }

  suspendPerson(personId: string): SharePersonSummary {
    const person = this.#people.get(personId);
    if (!person) throw new Error("Person not found");
    person.status = "suspended";
    person.updatedAtMs = this.now();
    this.#persist();
    this.revokeSharedArtifactAccess(personId, null, "member-suspended", "person");
    this.deps.disconnectMember?.(personId, "member-suspended");
    this.publishPeopleState();
    return this.#buildPersonSummary(person);
  }

  restorePerson(personId: string): SharePersonSummary {
    const person = this.#people.get(personId);
    if (!person) throw new Error("Person not found");
    person.status = "active";
    person.updatedAtMs = this.now();
    this.#persist();
    this.publishPeopleState();
    return this.#buildPersonSummary(person);
  }

  revokePersonAccess(personId: string): SharePersonSummary {
    const person = this.#people.get(personId);
    if (!person) throw new Error("Person not found");
    person.projectGrants = [];
    person.sessionGrants = [];
    person.sessionRestrictions = [];
    for (const group of this.#groups.values()) {
      const idx = group.memberPersonIds.indexOf(personId);
      if (idx >= 0) {
        group.memberPersonIds.splice(idx, 1);
        group.updatedAtMs = this.now();
      }
    }
    this.#revokeAllPersonCredentials(person);
    person.updatedAtMs = this.now();
    this.#persist();
    this.revokeSharedDocAccess(personId, null, "member-revoked", "person");
    this.revokeSharedArtifactAccess(personId, null, "member-revoked", "person");
    this.deps.disconnectMember?.(personId, "member-revoked");
    this.publishPeopleState();
    return this.#buildPersonSummary(person);
  }

  #revokeAllPersonCredentials(person: PersistedSharePerson): void {
    person.credentialEpoch += 1;
    if (person.activeInvite) {
      this.#inviteIndex.delete(person.activeInvite.inviteId);
      this.#liveInviteSecrets.delete(person.activeInvite.inviteId);
      person.activeInvite = null;
    }
    for (const d of person.devices) {
      this.#memberSessionTokens.delete(d.sessionTokenHashHex);
      if (d.passkey) this.#passkeyCredentials.delete(d.passkey.credentialId);
      this.#connectedMemberDevices.delete(memberGuestId(person.personId, d.deviceId));
    }
    person.devices = [];
    for (const [reqId, pending] of this.#pendingApprovals) {
      if (pending.personId === person.personId) this.#pendingApprovals.delete(reqId);
    }
  }

  rotatePersonCredentials(personId: string): SharePersonSummary {
    const person = this.#people.get(personId);
    if (!person) throw new Error("Person not found");
    this.#revokeAllPersonCredentials(person);
    person.updatedAtMs = this.now();
    this.#persist();
    this.deps.disconnectMember?.(personId, "member-credentials-rotated");
    this.publishPeopleState();
    return this.#buildPersonSummary(person);
  }

  issuePersonInvite(
    personId: string,
    options?: SharePersonIssueInviteOptions,
  ): ShareMemberInviteSummary {
    const person = this.#people.get(personId);
    if (!person) throw new Error("Person not found");
    const now = this.now();
    const rawTtl = options?.ttlMs ?? MEMBER_INVITE_DEFAULT_TTL_MS;
    const ttlMs = Math.max(NATIVE_SHARE_MIN_TTL_MS, Math.min(MEMBER_INVITE_MAX_TTL_MS, rawTtl));
    const requireApproval = options?.requireApproval ?? this.#requireApprovalByDefault;
    const prevCount = person.activeInvite ? person.activeInvite.reissueCount + 1 : 0;

    if (person.activeInvite) {
      this.#inviteIndex.delete(person.activeInvite.inviteId);
      this.#liveInviteSecrets.delete(person.activeInvite.inviteId);
    }

    const inviteId = `inv_${randomBytes(12).toString("base64url")}`;
    const secret = randomSecret(MEMBER_INVITE_SECRET_PREFIX);
    const invite: PersistedMemberInvite = {
      inviteId,
      secretHashHex: digestHex(secret),
      createdAtMs: now,
      expiresAtMs: now + ttlMs,
      requireApproval,
      reissueCount: prevCount,
    };
    person.activeInvite = invite;
    person.updatedAtMs = now;
    this.#inviteIndex.set(inviteId, personId);
    this.#liveInviteSecrets.set(inviteId, secret);
    this.#persist();
    this.publishPeopleState();

    const origin = this.deps.resolveShareOrigin(this.deps.remoteState());
    return {
      inviteId,
      url: origin
        ? `${origin}${NATIVE_SHARE_INVITE_PATH_PREFIX}${encodeURIComponent(inviteId)}#${secret}`
        : null,
      createdAtMs: invite.createdAtMs,
      expiresAtMs: invite.expiresAtMs,
      requireApproval: invite.requireApproval,
      reissueCount: invite.reissueCount,
    };
  }

  revokePersonInvite(personId: string): void {
    const person = this.#people.get(personId);
    if (!person || !person.activeInvite) return;
    this.#inviteIndex.delete(person.activeInvite.inviteId);
    this.#liveInviteSecrets.delete(person.activeInvite.inviteId);
    person.activeInvite = null;
    person.updatedAtMs = this.now();
    this.#persist();
    this.publishPeopleState();
  }

  approveMemberDevice(personId: string, deviceId: string): SharePersonSummary {
    const person = this.#people.get(personId);
    if (!person) throw new Error("Person not found");
    let pending: PendingApprovalRecord | undefined;
    for (const p of this.#pendingApprovals.values()) {
      if (p.personId === personId && p.deviceId === deviceId && p.decision === "pending") {
        pending = p;
        break;
      }
    }
    if (!pending) throw new Error("Pending approval not found");

    const now = this.now();
    const token = randomSecret(NATIVE_SHARE_MEMBER_TOKEN_PREFIX);
    const tokenHashHex = digestHex(token);
    const device: PersistedMemberDevice = {
      deviceId: pending.deviceId,
      label: pending.label,
      credentialType: pending.credentialType,
      status: "active",
      credentialEpoch: person.credentialEpoch,
      sessionTokenHashHex: tokenHashHex,
      ...(pending.passkey ? { passkey: pending.passkey } : {}),
      createdAtMs: pending.createdAtMs,
      lastSeenAtMs: now,
      userAgent: pending.userAgent,
      remoteAddress: pending.remoteAddress,
    };
    person.devices.push(device);
    person.updatedAtMs = now;
    this.#memberSessionTokens.set(tokenHashHex, { personId, deviceId: device.deviceId });
    if (device.passkey) {
      this.#passkeyCredentials.set(device.passkey.credentialId, { personId, deviceId: device.deviceId });
    }
    pending.decision = "approved";
    pending.approvedToken = token;
    pending.approvedMaxAgeSeconds = this.#memberCookieMaxAgeSeconds(person, now);

    this.#persist();
    this.publishPeopleState();
    return this.#buildPersonSummary(person);
  }

  denyMemberDevice(personId: string, deviceId: string): SharePersonSummary {
    const person = this.#people.get(personId);
    if (!person) throw new Error("Person not found");
    for (const p of this.#pendingApprovals.values()) {
      if (p.personId === personId && p.deviceId === deviceId && p.decision === "pending") {
        p.decision = "denied";
        break;
      }
    }
    this.publishPeopleState();
    return this.#buildPersonSummary(person);
  }

  revokeMemberDevice(personId: string, deviceId: string): SharePersonSummary {
    const person = this.#people.get(personId);
    if (!person) throw new Error("Person not found");
    const idx = person.devices.findIndex((d) => d.deviceId === deviceId);
    if (idx >= 0) {
      const [removed] = person.devices.splice(idx, 1);
      if (removed) {
        this.#memberSessionTokens.delete(removed.sessionTokenHashHex);
        if (removed.passkey) this.#passkeyCredentials.delete(removed.passkey.credentialId);
      }
      const gId = memberGuestId(personId, deviceId);
      this.#connectedMemberDevices.delete(gId);
      for (const binding of this.#sharedArtifacts.values()) {
        if (binding.grants[`person:${personId}`]) {
          this.deps.sendToGuest?.(gId, "shared-artifact:revoked", [
            binding.tabId,
            binding.shareArtifactId,
            "device-revoked",
          ]);
        }
      }
      person.updatedAtMs = this.now();
      this.#persist();
      this.deps.disconnectGuest(gId, "device-revoked");
      this.publishPeopleState();
    }
    return this.#buildPersonSummary(person);
  }

  async setPersonGrants(personId: string, grants: ShareGrantsPatch): Promise<SharePersonSummary> {
    if (!this.#people.has(personId)) throw new Error("Person not found");
    const nextProjectGrants = grants.projectGrants
      .map((g) => ({
        ...g,
        grantId: g.grantId || `gr_${randomUUID().slice(0, 8)}`,
        capabilities: normalizeShareCapabilities(g.capabilities),
      }))
      .filter((g) => g.capabilities.length > 0);
    const nextSessionGrants = grants.sessionGrants
      .map((g) => ({
        ...g,
        grantId: g.grantId || `gr_${randomUUID().slice(0, 8)}`,
        capabilities: normalizeShareCapabilities(g.capabilities),
      }))
      .filter((g) => g.capabilities.length > 0);
    const nextSessionRestrictions = grants.sessionRestrictions.map((r) => ({
      ...r,
      restrictionId: r.restrictionId || `rs_${randomUUID().slice(0, 8)}`,
      restriction: normalizeShareSessionRestriction(r.restriction),
    }));
    await this.#pinWriteApprovalForGrants({
      projectGrants: nextProjectGrants,
      sessionGrants: nextSessionGrants,
      sessionRestrictions: nextSessionRestrictions,
    });
    const person = this.#people.get(personId);
    if (!person) throw new Error("Person not found");
    person.projectGrants = nextProjectGrants;
    person.sessionGrants = nextSessionGrants;
    person.sessionRestrictions = nextSessionRestrictions;
    person.updatedAtMs = this.now();
    this.#persist();
    this.#syncMemberSockets([personId]);
    this.publishPeopleState();
    return this.#buildPersonSummary(person);
  }

  async createGroup(input: ShareGroupCreateInput): Promise<ShareGroupSummary> {
    const name = input.name.trim().slice(0, 64);
    if (!name) throw new Error("Group name required");
    const groupId = `grp_${randomBytes(12).toString("hex")}`;
    const projectGrants = (input.projectGrants ?? [])
      .map((g) => ({
        ...g,
        grantId: g.grantId || `gr_${randomUUID().slice(0, 8)}`,
        capabilities: normalizeShareCapabilities(g.capabilities),
      }))
      .filter((g) => g.capabilities.length > 0);
    const sessionGrants = (input.sessionGrants ?? [])
      .map((g) => ({
        ...g,
        grantId: g.grantId || `gr_${randomUUID().slice(0, 8)}`,
        capabilities: normalizeShareCapabilities(g.capabilities),
      }))
      .filter((g) => g.capabilities.length > 0);
    const sessionRestrictions = (input.sessionRestrictions ?? []).map((r) => ({
      ...r,
      restrictionId: r.restrictionId || `rs_${randomUUID().slice(0, 8)}`,
      restriction: normalizeShareSessionRestriction(r.restriction),
    }));
    await this.#pinWriteApprovalForGrants({ projectGrants, sessionGrants, sessionRestrictions });
    const now = this.now();
    const memberPersonIds = Array.from(
      new Set((input.memberPersonIds ?? []).filter((id) => this.#people.has(id))),
    );
    const group: PersistedShareGroup = {
      groupId,
      name,
      description: (input.description ?? "").slice(0, 256),
      memberPersonIds,
      projectGrants,
      sessionGrants,
      sessionRestrictions,
      createdAtMs: now,
      updatedAtMs: now,
    };
    this.#groups.set(groupId, group);
    this.#persist();
    this.#syncMemberSockets(memberPersonIds);
    this.publishPeopleState();
    return this.#buildGroupSummary(group);
  }

  updateGroup(groupId: string, patch: ShareGroupUpdateInput): ShareGroupSummary {
    const group = this.#groups.get(groupId);
    if (!group) throw new Error("Group not found");
    if (patch.name !== undefined) {
      const name = patch.name.trim().slice(0, 64);
      if (!name) throw new Error("Group name required");
      group.name = name;
    }
    if (patch.description !== undefined) group.description = patch.description.slice(0, 256);
    group.updatedAtMs = this.now();
    this.#persist();
    this.publishPeopleState();
    return this.#buildGroupSummary(group);
  }

  deleteGroup(groupId: string): void {
    const group = this.#groups.get(groupId);
    if (!group) return;
    const affected = [...group.memberPersonIds];
    this.#groups.delete(groupId);
    this.#persist();
    this.#syncMemberSockets(affected);
    this.publishPeopleState();
  }

  async setGroupMembers(groupId: string, memberPersonIds: string[]): Promise<ShareGroupSummary> {
    const initial = this.#groups.get(groupId);
    if (!initial) throw new Error("Group not found");
    await this.#pinWriteApprovalForGrants({
      projectGrants: initial.projectGrants,
      sessionGrants: initial.sessionGrants,
      sessionRestrictions: initial.sessionRestrictions,
    });
    const group = this.#groups.get(groupId);
    if (!group) throw new Error("Group not found");
    const next = Array.from(new Set(memberPersonIds.filter((id) => this.#people.has(id))));
    const affected = new Set([...group.memberPersonIds, ...next]);
    group.memberPersonIds = next;
    group.updatedAtMs = this.now();
    this.#persist();
    this.#syncMemberSockets(affected);
    this.publishPeopleState();
    return this.#buildGroupSummary(group);
  }

  async setGroupGrants(groupId: string, grants: ShareGrantsPatch): Promise<ShareGroupSummary> {
    if (!this.#groups.has(groupId)) throw new Error("Group not found");
    const nextProjectGrants = grants.projectGrants
      .map((g) => ({
        ...g,
        grantId: g.grantId || `gr_${randomUUID().slice(0, 8)}`,
        capabilities: normalizeShareCapabilities(g.capabilities),
      }))
      .filter((g) => g.capabilities.length > 0);
    const nextSessionGrants = grants.sessionGrants
      .map((g) => ({
        ...g,
        grantId: g.grantId || `gr_${randomUUID().slice(0, 8)}`,
        capabilities: normalizeShareCapabilities(g.capabilities),
      }))
      .filter((g) => g.capabilities.length > 0);
    const nextSessionRestrictions = grants.sessionRestrictions.map((r) => ({
      ...r,
      restrictionId: r.restrictionId || `rs_${randomUUID().slice(0, 8)}`,
      restriction: normalizeShareSessionRestriction(r.restriction),
    }));
    await this.#pinWriteApprovalForGrants({
      projectGrants: nextProjectGrants,
      sessionGrants: nextSessionGrants,
      sessionRestrictions: nextSessionRestrictions,
    });
    const group = this.#groups.get(groupId);
    if (!group) throw new Error("Group not found");
    group.projectGrants = nextProjectGrants;
    group.sessionGrants = nextSessionGrants;
    group.sessionRestrictions = nextSessionRestrictions;
    group.updatedAtMs = this.now();
    this.#persist();
    this.#syncMemberSockets(group.memberPersonIds);
    this.publishPeopleState();
    return this.#buildGroupSummary(group);
  }

  // ── NativeShareAuth server hooks for Named Members ──────────────────────

  #memberCookieMaxAgeSeconds(person: PersistedSharePerson, now: number): number {
    const defaultSec = Math.floor(MEMBER_SESSION_COOKIE_MAX_AGE_MS / 1000);
    if (person.expiresAtMs === null) return defaultSec;
    const remainingSec = Math.floor((person.expiresAtMs - now) / 1000);
    return Math.max(60, Math.min(defaultSec, remainingSec));
  }

  #validateActiveInvite(inviteId: string, secret: string):
    | { ok: true; person: PersistedSharePerson; invite: PersistedMemberInvite }
    | { ok: false; status: 401 | 404 | 410; error: string } {
    if (!this.deps.enabled()) return { ok: false, status: 404, error: "Sharing is disabled" };
    const personId = this.#inviteIndex.get(inviteId);
    if (!personId) return { ok: false, status: 410, error: "Invite link is no longer valid" };
    const person = this.#people.get(personId);
    if (!person || !person.activeInvite || person.activeInvite.inviteId !== inviteId) {
      return { ok: false, status: 410, error: "Invite link is no longer valid" };
    }
    const now = this.now();
    if (person.activeInvite.expiresAtMs <= now) {
      return { ok: false, status: 410, error: "Invite link has expired" };
    }
    if (person.status !== "active" || (person.expiresAtMs !== null && person.expiresAtMs <= now)) {
      return { ok: false, status: 410, error: "Membership is not active" };
    }
    if (!safeEqualHex(digestHex(secret), person.activeInvite.secretHashHex)) {
      return { ok: false, status: 401, error: "Invalid invite secret" };
    }
    return { ok: true, person, invite: person.activeInvite };
  }

  lookupMemberInvite(inviteId: string): { hostLabel: string } | null {
    if (!this.deps.enabled()) return null;
    const personId = this.#inviteIndex.get(inviteId);
    if (!personId) return null;
    const person = this.#people.get(personId);
    if (!person || !person.activeInvite || person.activeInvite.inviteId !== inviteId) return null;
    const now = this.now();
    if (person.activeInvite.expiresAtMs <= now) return null;
    if (person.status !== "active" || (person.expiresAtMs !== null && person.expiresAtMs <= now)) {
      return null;
    }
    return { hostLabel: this.deps.hostLabel() };
  }

  previewMemberInvite(req: { inviteId: string; secret: string; origin: string }):
    | {
        displayName: string;
        hostLabel: string;
        requireApproval: boolean;
        passkeySupported: boolean;
        accessSummary: string;
      }
    | { status: 400 | 401 | 403 | 404 | 410; error: string } {
    const check = this.#validateActiveInvite(req.inviteId, req.secret);
    if (!check.ok) return { status: check.status, error: check.error };
    const { report } = resolvePersonEffectiveAccess(
      check.person,
      Array.from(this.#groups.values()),
      this.#catalog(),
      this.now(),
      (k) => this.projectHandleForKey(k),
    );
    const projCount = report.projects.length;
    return {
      displayName: check.person.displayName,
      hostLabel: this.deps.hostLabel(),
      requireApproval: check.invite.requireApproval,
      passkeySupported: resolveWebAuthnRpId(req.origin) !== null,
      accessSummary:
        projCount === 0
          ? "No projects granted yet"
          : `${projCount} project${projCount === 1 ? "" : "s"}`,
    };
  }

  beginMemberWebAuthnEnroll(req: { inviteId: string; secret: string; origin: string }):
    | {
        challenge: string;
        rpId: string;
        rpName: string;
        userId: string;
        userName: string;
        userDisplayName: string;
        pubKeyCredParams: Array<{ type: "public-key"; alg: number }>;
      }
    | { status: 400 | 401 | 403 | 404 | 410; error: string } {
    const check = this.#validateActiveInvite(req.inviteId, req.secret);
    if (!check.ok) return { status: check.status, error: check.error };
    const rpId = resolveWebAuthnRpId(req.origin);
    if (!rpId) return { status: 400, error: "WebAuthn passkeys are not supported on this origin" };
    const challenge = this.#webauthnChallenges.issue({
      kind: "enroll",
      inviteId: req.inviteId,
      personId: check.person.personId,
      origin: req.origin,
      rpId,
    });
    return {
      challenge,
      rpId,
      rpName: this.deps.hostLabel(),
      userId: Buffer.from(check.person.personId, "utf8").toString("base64url"),
      userName: check.person.displayName,
      userDisplayName: check.person.displayName,
      pubKeyCredParams: [
        { type: "public-key", alg: -7 },
        { type: "public-key", alg: -8 },
        { type: "public-key", alg: -257 },
      ],
    };
  }

  redeemMemberInvite(req: {
    inviteId: string;
    secret: string;
    deviceLabel: string;
    origin: string;
    userAgent: string;
    remoteAddress: string;
    webauthn?: {
      challenge: string;
      clientDataJSON: string;
      attestationObject: string;
    } | null;
  }):
    | { status: "active"; token: string; maxAgeSeconds: number; auth: NativeShareGuestAuth }
    | { status: "pending_approval"; requestId: string; verificationCode: string; pollSecret: string }
    | { status: 400 | 401 | 403 | 404 | 409 | 410 | 429; error: string } {
    const check = this.#validateActiveInvite(req.inviteId, req.secret);
    if (!check.ok) return { status: check.status, error: check.error };

    const { person, invite } = check;
    let credentialType: MemberCredentialType = "device-token";
    let passkey: PersistedMemberPasskey | undefined;

    if (req.webauthn) {
      const meta = this.#webauthnChallenges.consume(req.webauthn.challenge);
      if (!meta || meta.kind !== "enroll" || meta.inviteId !== invite.inviteId || meta.personId !== person.personId) {
        return { status: 401, error: "Invalid or expired passkey challenge" };
      }
      try {
        const verified = verifyWebAuthnRegistration({
          response: {
            clientDataJSON: req.webauthn.clientDataJSON,
            attestationObject: req.webauthn.attestationObject,
          },
          expectedChallenge: req.webauthn.challenge,
          expectedOrigin: meta.origin,
          expectedRpId: meta.rpId,
        });
        credentialType = "passkey";
        passkey = {
          credentialId: verified.credentialId,
          spkiBase64: verified.spkiBase64,
          alg: verified.alg as WebAuthnAlgorithm,
          signCount: verified.signCount,
        };
      } catch (err) {
        return { status: 400, error: err instanceof Error ? err.message : "Passkey verification failed" };
      }
    }

    // Atomically consume the single-use invite synchronously before creating device/pending record
    this.#inviteIndex.delete(invite.inviteId);
    this.#liveInviteSecrets.delete(invite.inviteId);
    person.activeInvite = null;

    const now = this.now();
    const deviceId = `dev_${randomBytes(16).toString("hex")}`;
    const label = (req.deviceLabel || "Browser").trim().slice(0, 64) || "Browser";

    if (invite.requireApproval) {
      const requestId = `apr_${randomBytes(12).toString("base64url")}`;
      const pollSecret = randomSecret("ompui_pol_");
      const verificationCode = generateVerificationCode();
      this.#pendingApprovals.set(requestId, {
        requestId,
        personId: person.personId,
        deviceId,
        label,
        credentialType,
        ...(passkey ? { passkey } : {}),
        userAgent: req.userAgent.slice(0, 256),
        remoteAddress: req.remoteAddress.slice(0, 128),
        verificationCode,
        pollSecretHashHex: digestHex(pollSecret),
        createdAtMs: now,
        expiresAtMs: now + PENDING_APPROVAL_TTL_MS,
        decision: "pending",
      });
      person.updatedAtMs = now;
      this.#persist();
      this.publishPeopleState();
      return {
        status: "pending_approval",
        requestId,
        verificationCode,
        pollSecret,
      };
    }

    const token = randomSecret(NATIVE_SHARE_MEMBER_TOKEN_PREFIX);
    const tokenHashHex = digestHex(token);
    const device: PersistedMemberDevice = {
      deviceId,
      label,
      credentialType,
      status: "active",
      credentialEpoch: person.credentialEpoch,
      sessionTokenHashHex: tokenHashHex,
      ...(passkey ? { passkey } : {}),
      createdAtMs: now,
      lastSeenAtMs: now,
      userAgent: req.userAgent.slice(0, 256),
      remoteAddress: req.remoteAddress.slice(0, 128),
    };
    person.devices.push(device);
    person.updatedAtMs = now;
    this.#memberSessionTokens.set(tokenHashHex, { personId: person.personId, deviceId });
    if (passkey) {
      this.#passkeyCredentials.set(passkey.credentialId, { personId: person.personId, deviceId });
    }
    this.#persist();
    this.publishPeopleState();

    const auth = this.#buildMemberAuth(person, device, tokenHashHex);
    if (!auth) return { status: 403, error: "Membership is not active" };
    return {
      status: "active",
      token,
      maxAgeSeconds: this.#memberCookieMaxAgeSeconds(person, now),
      auth,
    };
  }

  claimApprovedMemberDevice(req: { requestId: string; pollSecret: string }):
    | { status: "pending" }
    | { status: "denied" }
    | { status: "expired" }
    | { status: "approved"; token: string; maxAgeSeconds: number; auth: NativeShareGuestAuth } {
    const pending = this.#pendingApprovals.get(req.requestId);
    if (!pending) return { status: "expired" };
    if (!safeEqualHex(digestHex(req.pollSecret), pending.pollSecretHashHex)) {
      return { status: "expired" };
    }
    const now = this.now();
    if (pending.expiresAtMs <= now) {
      this.#pendingApprovals.delete(req.requestId);
      return { status: "expired" };
    }
    if (pending.decision === "pending") return { status: "pending" };
    if (pending.decision === "denied") {
      this.#pendingApprovals.delete(req.requestId);
      return { status: "denied" };
    }
    // One-time claim
    const token = pending.approvedToken;
    const maxAgeSeconds = pending.approvedMaxAgeSeconds ?? 86400;
    this.#pendingApprovals.delete(req.requestId);
    if (!token) return { status: "expired" };
    const person = this.#people.get(pending.personId);
    const device = person?.devices.find((d) => d.deviceId === pending.deviceId);
    if (!person || !device) return { status: "expired" };
    const auth = this.#buildMemberAuth(person, device, device.sessionTokenHashHex);
    if (!auth) return { status: "denied" };
    return { status: "approved", token, maxAgeSeconds, auth };
  }

  beginMemberPasskeySignIn(req: { origin: string }):
    | { challenge: string; rpId: string }
    | { status: 400 | 403 | 404; error: string } {
    if (!this.deps.enabled()) return { status: 404, error: "Sharing is disabled" };
    const rpId = resolveWebAuthnRpId(req.origin);
    if (!rpId) return { status: 400, error: "Passkey sign-in is not supported on this origin" };
    const challenge = this.#webauthnChallenges.issue({
      kind: "signin",
      origin: req.origin,
      rpId,
    });
    return { challenge, rpId };
  }

  authenticateMemberPasskey(req: {
    challenge: string;
    credentialId: string;
    clientDataJSON: string;
    authenticatorData: string;
    signature: string;
    origin: string;
    userAgent: string;
    remoteAddress: string;
  }):
    | { token: string; maxAgeSeconds: number; auth: NativeShareGuestAuth }
    | { status: 400 | 401 | 403 | 404 | 410; error: string } {
    if (!this.deps.enabled()) return { status: 404, error: "Sharing is disabled" };
    const meta = this.#webauthnChallenges.consume(req.challenge);
    if (!meta || meta.kind !== "signin") {
      return { status: 401, error: "Invalid or expired sign-in challenge" };
    }
    const ref = this.#passkeyCredentials.get(req.credentialId);
    if (!ref) return { status: 401, error: "Unknown passkey" };
    const person = this.#people.get(ref.personId);
    const device = person?.devices.find((d) => d.deviceId === ref.deviceId);
    if (!person || !device || !device.passkey) return { status: 401, error: "Unknown passkey" };

    const now = this.now();
    if (person.status !== "active" || (person.expiresAtMs !== null && person.expiresAtMs <= now)) {
      return { status: 403, error: "Membership is not active" };
    }
    if (device.status !== "active" || device.credentialEpoch !== person.credentialEpoch) {
      return { status: 401, error: "Device credentials were rotated or revoked" };
    }

    try {
      const verified = verifyWebAuthnAssertion({
        response: {
          credentialId: req.credentialId,
          clientDataJSON: req.clientDataJSON,
          authenticatorData: req.authenticatorData,
          signature: req.signature,
        },
        expectedChallenge: req.challenge,
        expectedOrigin: meta.origin,
        expectedRpId: meta.rpId,
        spkiBase64: device.passkey.spkiBase64,
        alg: device.passkey.alg,
        storedSignCount: device.passkey.signCount,
      });
      device.passkey.signCount = verified.signCount;
    } catch (err) {
      return { status: 401, error: err instanceof Error ? err.message : "Passkey assertion failed" };
    }

    // Rotate device's session token on fresh passkey sign-in
    this.#memberSessionTokens.delete(device.sessionTokenHashHex);
    const token = randomSecret(NATIVE_SHARE_MEMBER_TOKEN_PREFIX);
    const tokenHashHex = digestHex(token);
    device.sessionTokenHashHex = tokenHashHex;
    device.lastSeenAtMs = now;
    device.userAgent = req.userAgent.slice(0, 256);
    device.remoteAddress = req.remoteAddress.slice(0, 128);
    this.#memberSessionTokens.set(tokenHashHex, { personId: person.personId, deviceId: device.deviceId });
    this.#persist();
    this.publishPeopleState();

    const auth = this.#buildMemberAuth(person, device, tokenHashHex);
    if (!auth) return { status: 403, error: "Membership is not active" };
    return {
      token,
      maxAgeSeconds: this.#memberCookieMaxAgeSeconds(person, now),
      auth,
    };
  }

  resolveMemberToken(token: string): NativeShareGuestAuth | null {
    if (!this.deps.enabled()) return null;
    if (!token.startsWith(NATIVE_SHARE_MEMBER_TOKEN_PREFIX)) return null;
    const tokenHashHex = digestHex(token);
    const ref = this.#memberSessionTokens.get(tokenHashHex);
    if (!ref) return null;
    const person = this.#people.get(ref.personId);
    const device = person?.devices.find((d) => d.deviceId === ref.deviceId);
    if (!person || !device) return null;
    return this.#buildMemberAuth(person, device, tokenHashHex);
  }

  // ── Explicitly shared, session-scoped Markdown documents (#1934) ────────

  #rehydrateSharedDocs(): void {
    const store = this.#sharedDocStore;
    if (store === null) return;
    const eligible = new Set<string>();
    for (const [tabId] of this.#tabGeneration) eligible.add(tabId);
    const restored = store.loadAll();
    for (const doc of restored) {
      const status = this.deps.sessionStatus(doc.tabId);
      // Documents whose tab is not yet resolvable during boot are kept in
      // memory and on disk; a later authoritative prune removes true orphans.
      const unresolved = status === "ineligible" && !this.#tabGeneration.has(doc.tabId);
      eligible.add(doc.tabId);
      if (unresolved) {
        this.#sharedDocs.set(doc.docId, doc);
        continue;
      }
      if (status === "live-eligible" &&
          this.deps.sessionBindingCurrent?.(doc.tabId, doc.epoch) === false) {
        doc.epoch = mintDocEpoch();
        doc.hash = sharedDocHash(doc.epoch, doc.revision, doc.text);
        doc.atoms = { ...doc.atoms, epoch: doc.epoch };
        store.save(doc);
      }
      this.#sharedDocs.set(doc.docId, doc);
    }
    store.pruneInvalid(eligible);
    this.#sharedDocPresence.clear();
    this.#sharedDocReceipts.clear();
    this.#sharedDocUndo.clear();
  }

  /** Rebuilds current authority from `#guests` or `#people`/`#devices` at point of use. */
  authorizeSharedDoc(
    auth: RemoteAuthContext | null,
    tabId: string,
    docId: SharedDocId,
    action: "read" | "edit" | "send",
  ): { auth: NativeShareGuestAuth | null; doc: StoredSharedDoc; author: DocAuthor; principalKey: string } {
    if (!this.enabled() || this.deps.sessionStatus(tabId) !== "live-eligible") {
      throw new Error("Forbidden");
    }
    const doc = this.#sharedDocs.get(docId);
    if (!doc || doc.tabId !== tabId) throw new Error("Forbidden");
    const verified = this.authorizeSharedDocGuest(auth, tabId, action);
    if (verified === null) {
      return {
        auth: null,
        doc,
        author: { key: "host", name: "Host", kind: "host" },
        principalKey: "host",
      };
    }
    const { current, principalKey } = verified;
    const access = doc.grants[principalKey];
    if (access !== "read" && access !== "edit") throw new Error("Forbidden");
    if (action !== "read" && (access !== "edit" || this.deps.needsWriteApprovalPin(tabId))) {
      throw new Error("Forbidden");
    }
    return {
      auth: current,
      doc,
      author: {
        key: principalKey,
        name: current.displayName || "Participant",
        kind: current.principalKind === "member" ? "member" : "guest",
      },
      principalKey,
    };
  }

  /** Verifies the guest/member identity, capabilities and grant for a document action. */
  private authorizeSharedDocGuest(
    auth: RemoteAuthContext | null,
    tabId: string,
    action: "read" | "edit" | "send",
  ): { current: NativeShareGuestAuth; principalKey: string } | null {
    if (auth?.kind !== "guest") return null;
    let current: NativeShareGuestAuth;
    let principalKey: string;
    if (auth.scopeKind === "member") {
      const now = this.now();
      const person = auth.personId ? this.#people.get(auth.personId) : undefined;
      const device = person?.devices.find((d) => d.deviceId === auth.deviceId);
      if (!person || !device || person.status !== "active" ||
          (person.expiresAtMs !== null && person.expiresAtMs <= now) ||
          device.status !== "active" || device.credentialEpoch !== person.credentialEpoch ||
          auth.guestId !== memberGuestId(person.personId, device.deviceId) ||
          !safeEqualHex(auth.credentialDigest, device.sessionTokenHashHex)) {
        throw new Error("Forbidden");
      }
      current = { ...auth, displayName: person.displayName, principalKind: "member",
        memberScope: this.#freshMemberScope(person, now) };
      principalKey = `person:${person.personId}`;
    } else {
      const guest = this.#guests.get(auth.guestId);
      if (!guest || guest.expiresAtMs <= this.now() ||
          !safeEqualHex(auth.credentialDigest, guest.tokenHash.toString("hex")) ||
          (guest.scopeKind === "project" && !this.#isProjectEligible(guest.projectCwd, guest.instanceId))) {
        throw new Error("Forbidden");
      }
      current = this.#guestAuth(guest);
      principalKey = `guest:${guest.guestId}`;
    }

    const caps = effectiveTabCapabilities(current, tabId, this.isEligibleSession);
    if (!caps.includes("view")) throw new Error("Forbidden");
    if (action !== "read" && !caps.includes("edit_shared_content")) throw new Error("Forbidden");
    return { current, principalKey };
  }

  /** Checks one shared-sketch call and names its author. Throws "Forbidden". */
  authorizeSharedSketch(auth: RemoteAuthContext | null, tabId: string, action: SharedSketchAction): DocAuthor {
    const guest = auth?.kind === "guest";
    // The host keeps its sheets while Remote access is off, or the session sleeps.
    if (!guest && (!this.deps.enabled() || this.deps.sessionStatus(tabId) === "ineligible")) throw new Error("Forbidden");
    if (guest && (action === "host" || (action === "edit" && this.deps.needsWriteApprovalPin(tabId)))) {
      throw new Error("Forbidden");
    }
    const verified = this.authorizeSharedDocGuest(auth, tabId, action === "edit" ? "edit" : "read");
    if (verified === null) return { key: "host", name: "Host", kind: "host" };
    return {
      key: verified.principalKey,
      name: verified.current.displayName || "Participant",
      kind: verified.current.principalKind === "member" ? "member" : "guest",
    };
  }

  /** Grants visible to one guest (or member device) on `tabId`, opaque ids only. */
  sharedDocGrantsForAuth(auth: NativeShareGuestAuth, tabId: string): SharedDocGrant[] {
    const principalKey = auth.principalKind === "member" && auth.personId
      ? `person:${auth.personId}`
      : `guest:${auth.guestId}`;
    const out: SharedDocGrant[] = [];
    for (const doc of this.#sharedDocs.values()) {
      if (doc.tabId !== tabId) continue;
      const access = doc.grants[principalKey];
      if (access === "read" || access === "edit") {
        out.push({ docId: doc.docId, tabId: doc.tabId, title: doc.title, access });
      }
    }
    return out;
  }

  /** Channel wrapper hook: live per-document grants re-read on every frame. */
  resolveSharedDocGrants = (auth: NativeShareGuestAuth, tabId: string): SharedDocGrant[] =>
    this.sharedDocGrantsForAuth(auth, tabId);

  /** Server response recheck hook: returns false if grant/content changed before reply. */
  checkSharedDocResponse(
    auth: RemoteAuthContext | null,
    tabId: string,
    docId: SharedDocId,
    epoch: string,
    revision: number,
  ): boolean {
    try {
      const authorized = this.authorizeSharedDoc(auth, tabId, docId, "read");
      return authorized.doc.epoch === epoch && authorized.doc.revision === revision;
    } catch {
      return false;
    }
  }

  /** Owner-only create/rename/grant/revoke/delete. */
  ownerEditSharedDoc(edit: SharedDocEdit): SharedDocGrant | null {
    if (!this.enabled()) throw new Error("Enable native sharing and Remote access first.");
    if (edit.kind === "create") {
      const tabId = edit.tabId ?? this.#firstEligibleTabId();
      const docId = mintSharedDocId();
      const epoch = edit.epoch;
      const atoms = makeInitialDocAtoms(epoch, edit.text);
      const doc: StoredSharedDoc = {
        docId,
        tabId,
        title: edit.title,
        epoch,
        revision: atoms.revision,
        text: edit.text,
        hash: sharedDocHash(epoch, atoms.revision, edit.text),
        grants: {},
        updatedBy: { key: "host", name: "Host", kind: "host" },
        updatedAtMs: this.now(),
        saved: true,
        atoms,
      };
      this.#sharedDocs.set(docId, doc);
      this.#sharedDocStore?.save(doc);
      this.#bumpSharedDocGrants(tabId);
      return { docId, tabId, title: doc.title, access: "read" };
    }
    const doc = this.#sharedDocs.get(edit.docId);
    if (!doc) return null;
    switch (edit.kind) {
      case "rename": {
        doc.title = edit.title;
        this.#sharedDocStore?.save(doc);
        this.#bumpSharedDocGrants(doc.tabId);
        return { docId: doc.docId, tabId: doc.tabId, title: doc.title, access: "read" };
      }
      case "grant": {
        const key = `${edit.principal}:${edit.principalId}`;
        doc.grants[key] = edit.access;
        this.#sharedDocStore?.save(doc);
        this.#bumpSharedDocGrants(doc.tabId);
        return { docId: doc.docId, tabId: doc.tabId, title: doc.title, access: edit.access };
      }
      case "revoke": {
        const key = `${edit.principal}:${edit.principalId}`;
        delete doc.grants[key];
        const affectedGuestIds = this.#guestIdsForPrincipal(edit.principal, edit.principalId);
        this.#revokeSharedDocForPrincipal(doc, affectedGuestIds, `${edit.principal}:${edit.principalId}`);
        this.#sharedDocStore?.save(doc);
        this.#bumpSharedDocGrants(doc.tabId);
        break;
      }
      case "delete": {
        this.#sharedDocs.delete(edit.docId);
        this.#sharedDocPresence.delete(edit.docId);
        for (const key of [...this.#sharedDocReceipts.keys()]) {
          if (key.startsWith(`${edit.docId}\0`)) this.#sharedDocReceipts.delete(key);
        }
        for (const key of [...this.#sharedDocUndo.keys()]) {
          if (key.startsWith(`${edit.docId}\0`)) this.#sharedDocUndo.delete(key);
        }
        this.#sharedDocStore?.delete(edit.docId);
        this.#bumpSharedDocGrants(doc.tabId);
        break;
      }
    }
    return null;
  }

  sharedDocList(auth: RemoteAuthContext | null, tabId: string): SharedDocGrant[] {
    if (auth?.kind === "guest") {
      const verified = this.authorizeSharedDocGuest(auth, tabId, "read");
      return verified ? this.sharedDocGrantsForAuth(verified.current, tabId) : [];
    }
    const out: SharedDocGrant[] = [];
    for (const doc of this.#sharedDocs.values()) {
      if (doc.tabId === tabId) {
        out.push({ docId: doc.docId, tabId, title: doc.title, access: "edit" });
      }
    }
    return out;
  }

  /** Owner-only per-principal grant matrix (opaque docIds, no content or host paths). */
  sharedDocOwnerGrants(tabId: string): Array<SharedDocGrant & { principal: "guest" | "person"; principalId: string }> {
    const out: Array<SharedDocGrant & { principal: "guest" | "person"; principalId: string }> = [];
    for (const doc of this.#sharedDocs.values()) {
      if (doc.tabId !== tabId) continue;
      for (const [key, access] of Object.entries(doc.grants)) {
        if (access !== "read" && access !== "edit") continue;
        const sep = key.indexOf(":");
        const principal = key.slice(0, sep) === "person" ? "person" : "guest";
        out.push({ docId: doc.docId, tabId, title: doc.title, access, principal, principalId: key.slice(sep + 1) });
      }
    }
    return out;
  }

  sharedDocOpen(auth: RemoteAuthContext | null, tabId: string, docId: SharedDocId): SharedDocRevision | null {
    const { doc } = this.authorizeSharedDoc(auth, tabId, docId, "read");
    return toSharedDocRevision(doc);
  }

  sharedDocSync(
    auth: RemoteAuthContext | null,
    tabId: string,
    docId: SharedDocId,
    cursor: DocSyncCursor,
  ): SharedDocSyncResult {
    const authorized = this.authorizeSharedDoc(auth, tabId, docId, "read");
    const doc = authorized.doc;
    if (cursor.cursor && authorized.auth) {
      this.setSharedDocPresence(authorized.auth, tabId, docId, cursor.cursor);
    }
    return {
      revision: toSharedDocRevision(doc),
      cursors: this.#visiblePresence(docId),
    };
  }

  sharedDocApply(
    auth: RemoteAuthContext | null,
    tabId: string,
    docId: SharedDocId,
    op: SharedDocOp,
  ): SharedDocAck {
    const authorized = this.authorizeSharedDoc(auth, tabId, docId, "edit");
    const { doc, author, principalKey } = authorized;
    const receiptKey = `${docId}\0${principalKey}`;
    const receipts = this.#sharedDocReceipts.get(receiptKey) ?? {};
    const prior = receipts[op.opId];
    if (prior) {
      return {
        ...prior,
        epoch: doc.epoch,
        revision: doc.revision,
        text: doc.text,
        hash: doc.hash,
      };
    }
    if (op.epoch !== doc.epoch) {
      return {
        docId,
        epoch: doc.epoch,
        revision: doc.revision,
        appliedOpIds: [],
        text: doc.text,
        hash: doc.hash,
        conflict: { reason: "rejected", message: "Document epoch expired" },
      };
    }
    const result = hostApplySharedDocOp(doc.atoms, op, {
      siteId: principalKey,
      author,
    });
    if (!result.ok) {
      return {
        docId,
        epoch: doc.epoch,
        revision: doc.revision,
        appliedOpIds: [],
        text: doc.text,
        hash: doc.hash,
        conflict: {
          reason: result.reason === "diverged" ? "diverged" : "rejected",
          message: result.message ?? "Document edit rejected",
        },
      };
    }
    const undoKey = `${docId}\0${principalKey}`;
    if (op.undoGroup) {
      const entry: UndoEntry = {
        groupId: op.undoGroup.groupId,
        authorKey: author.key,
        insertedIds: result.insertedIds ?? [],
        deletedIds: result.deletedIds ?? [],
      };
      const stack = this.#sharedDocUndo.get(undoKey) ?? { undo: [], redo: [] };
      if (!stack.undo.some((e) => e.groupId === entry.groupId)) {
        stack.undo.push(entry);
        if (stack.undo.length > 100) stack.undo.splice(0, stack.undo.length - 100);
        stack.redo = [];
      }
      this.#sharedDocUndo.set(undoKey, stack);
    }
    doc.atoms = result.state;
    doc.revision = result.state.revision;
    doc.text = atomsToText(result.state);
    doc.hash = sharedDocHash(doc.epoch, doc.revision, doc.text);
    doc.updatedBy = author;
    doc.updatedAtMs = this.now();
    this.#queueSharedDocSave(doc);
    const ack: SharedDocAck = {
      docId,
      epoch: doc.epoch,
      revision: doc.revision,
      appliedOpIds: [op.opId],
      text: doc.text,
      hash: doc.hash,
    };
    receipts[op.opId] = ack;
    const ids = Object.keys(receipts);
    for (const stale of ids.slice(0, Math.max(0, ids.length - 64))) delete receipts[stale];
    this.#sharedDocReceipts.set(receiptKey, receipts);
    this.deps.onSharedDocChanged?.(tabId, docId, doc.epoch, doc.revision);
    return ack;
  }

  sharedDocUndo(
    auth: RemoteAuthContext | null,
    tabId: string,
    docId: SharedDocId,
    groupId: string,
    direction: "undo" | "redo",
  ): SharedDocAck {
    const authorized = this.authorizeSharedDoc(auth, tabId, docId, "edit");
    const { doc, author, principalKey } = authorized;
    const undoKey = `${docId}\0${principalKey}`;
    const stack = this.#sharedDocUndo.get(undoKey);
    if (!stack) {
      return { docId, epoch: doc.epoch, revision: doc.revision, appliedOpIds: [], text: doc.text, hash: doc.hash,
        conflict: { reason: "rejected", message: "Nothing to undo" } };
    }
    const source = direction === "undo" ? stack.undo : stack.redo;
    const index = source.findIndex((e) => e.groupId === groupId);
    if (index === -1) {
      return { docId, epoch: doc.epoch, revision: doc.revision, appliedOpIds: [], text: doc.text, hash: doc.hash,
        conflict: { reason: "rejected", message: "Undo group not found" } };
    }
    const entry = source[index]!;
    const result = applyUndoEntry(doc.atoms, entry, direction, { siteId: principalKey, author });
    if (!result.ok) {
      return { docId, epoch: doc.epoch, revision: doc.revision, appliedOpIds: [], text: doc.text, hash: doc.hash,
        conflict: { reason: "rejected", message: result.message ?? "Nothing to undo" } };
    }
    source.splice(index, 1);
    (direction === "undo" ? stack.redo : stack.undo).push(entry);
    this.#sharedDocUndo.set(undoKey, stack);
    doc.atoms = result.state;
    doc.revision = result.state.revision;
    doc.text = atomsToText(result.state);
    doc.hash = sharedDocHash(doc.epoch, doc.revision, doc.text);
    doc.updatedBy = author;
    doc.updatedAtMs = this.now();
    this.#queueSharedDocSave(doc);
    this.deps.onSharedDocChanged?.(tabId, docId, doc.epoch, doc.revision);
    return { docId, epoch: doc.epoch, revision: doc.revision, appliedOpIds: [], text: doc.text, hash: doc.hash };
  }

  #queueSharedDocSave(doc: StoredSharedDoc): void {
    if (this.#sharedDocStore === null) return;
    this.#sharedDocDirty.add(doc.docId);
    if (this.#sharedDocSaveTimer !== undefined) return;
    this.#sharedDocSaveTimer = setTimeout(() => {
      this.#sharedDocSaveTimer = undefined;
      this.#flushSharedDocSaves();
    }, 250);
  }

  #flushSharedDocSaves(): void {
    clearTimeout(this.#sharedDocSaveTimer);
    this.#sharedDocSaveTimer = undefined;
    const store = this.#sharedDocStore;
    if (store === null) return;
    for (const docId of [...this.#sharedDocDirty]) {
      const doc = this.#sharedDocs.get(docId);
      if (!doc) {
        this.#sharedDocDirty.delete(docId);
        continue;
      }
      try {
        store.save(doc);
        this.#sharedDocDirty.delete(docId);
      } catch (err) {
        console.error(
          `[native-share] failed to save shared document ${docId}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  setSharedDocPresence(
    auth: RemoteAuthContext | null,
    tabId: string,
    docId: SharedDocId,
    cursor: SharedDocCursor | null,
  ): void {
    if (cursor === null || cursor.hidePresence) return;
    let verified: ReturnType<typeof this.authorizeSharedDoc>;
    try {
      verified = this.authorizeSharedDoc(auth, tabId, docId, "read");
    } catch {
      return;
    }
    const key = verified.principalKey;
    const attributed: SharedDocCursor = {
      ...cursor,
      author: { key, name: verified.author.name, kind: verified.author.kind },
    };
    const byAuthor = this.#sharedDocPresence.get(docId) ?? new Map<string, SharedDocCursor>();
    byAuthor.set(key, attributed);
    this.#sharedDocPresence.set(docId, byAuthor);
    this.deps.onSharedDocPresence?.(tabId, docId, this.#visiblePresence(docId));
  }

  /** Removes only the authenticated principal's cursor from `docId`. */
  clearSharedDocPresence(auth: RemoteAuthContext | null, tabId: string, docId: SharedDocId): void {
    let verified: ReturnType<typeof this.authorizeSharedDoc>;
    try {
      verified = this.authorizeSharedDoc(auth, tabId, docId, "read");
    } catch {
      return;
    }
    const byAuthor = this.#sharedDocPresence.get(docId);
    if (!byAuthor?.delete(verified.principalKey)) return;
    this.deps.onSharedDocPresence?.(tabId, docId, this.#visiblePresence(docId));
  }

  /** Host-verified attribution for explicit send-to-agent. */
  prepareSharedDocSend(
    auth: RemoteAuthContext | null,
    tabId: string,
    selection: SharedDocSendSelection,
  ): SharedDocSendPayload {
    const authorized = this.authorizeSharedDoc(auth, tabId, selection.docId, "send");
    const doc = authorized.doc;
    const verified = verifySharedDocSendSelection(toSharedDocRevision(doc), selection);
    if (!verified.ok) throw new Error(verified.message);
    return {
      docId: doc.docId,
      revision: doc.revision,
      hash: doc.hash,
      quote: verified.quote.slice(0, 8 * 1024),
      author: authorized.author,
      ...(selection.note !== undefined ? { note: selection.note } : {}),
    };
  }

  /** Emits a unicast revocation to affected guests and clears their presence. */
  revokeSharedDocAccess(principalId: string | null, tabId: string | null, reason: string, principal: "guest" | "person" = "guest"): void {
    const tabIds = new Set<string>();
    for (const doc of this.#sharedDocs.values()) {
      if (tabId !== null && doc.tabId !== tabId) continue;
      const removed = Object.keys(doc.grants).filter(
        (key) => principalId === null || key === `${principal}:${principalId}`,
      );
      if (removed.length === 0) continue;
      const cursors = this.#sharedDocPresence.get(doc.docId);
      let cursorsChanged = false;
      for (const key of removed) {
        delete doc.grants[key];
        if (cursors?.delete(key)) cursorsChanged = true;
        const kind = key.startsWith("person:") ? "person" : "guest";
        for (const guestId of this.#guestIdsForPrincipal(kind, key.slice(key.indexOf(":") + 1))) {
          this.deps.sendToGuest?.(guestId, "shared-doc:revoked", [doc.tabId, doc.docId, reason]);
        }
      }
      if (cursorsChanged) this.deps.onSharedDocPresence?.(doc.tabId, doc.docId, this.#visiblePresence(doc.docId));
      this.#sharedDocStore?.save(doc);
      tabIds.add(doc.tabId);
    }
    for (const id of tabIds) this.#bumpSharedDocGrants(id);
  }

  #firstEligibleTabId(): string {
    for (const [tabId] of this.#tabGeneration) {
      if (this.deps.sessionStatus(tabId) === "live-eligible") return tabId;
    }
    for (const tabId of this.#eligibleTabIds()) return tabId;
    throw new Error("No live eligible session available.");
  }

  #eligibleTabIds(): string[] {
    const catalog = this.deps.listAllEligibleCatalog?.();
    if (!catalog) return [];
    return Object.keys(catalog.sessions).filter(
      (id) => this.deps.sessionStatus(id) === "live-eligible",
    );
  }

  #bumpSharedDocGrants(tabId: string): void {
    this.#sharedDocGrantsGeneration += 1;
    this.deps.onSharedDocGrants?.(tabId, this.#sharedDocGrantsGeneration);
  }

  #visiblePresence(docId: SharedDocId): SharedDocCursor[] {
    const byAuthor = this.#sharedDocPresence.get(docId);
    return byAuthor ? [...byAuthor.values()] : [];
  }

  #clearSharedDocPresenceForGuest(guestId: string): void {
    const key = guestId.startsWith("mbr:")
      ? `person:${guestId.slice("mbr:".length).split(":")[0]}`
      : `guest:${guestId}`;
    for (const [docId, byAuthor] of this.#sharedDocPresence) {
      if (!byAuthor.delete(key)) continue;
      const doc = this.#sharedDocs.get(docId);
      if (doc) this.deps.onSharedDocPresence?.(doc.tabId, docId, this.#visiblePresence(docId));
    }
  }

  #revokeSharedDocForPrincipal(doc: StoredSharedDoc, guestIds: string[], revokedKey: string): void {
    for (const guestId of guestIds) {
      this.deps.sendToGuest?.(guestId, "shared-doc:revoked", [doc.tabId, doc.docId, "grant-revoked"]);
    }
    const byAuthor = this.#sharedDocPresence.get(doc.docId);
    if (!byAuthor) return;
    for (const key of [...byAuthor.keys()]) {
      if (key === revokedKey || guestIds.some((id) => key === `guest:${id}`)) byAuthor.delete(key);
    }
    this.deps.onSharedDocPresence?.(doc.tabId, doc.docId, this.#visiblePresence(doc.docId));
  }

  #principalKeyOf(auth: NativeShareGuestAuth): string {
    return auth.principalKind === "member" && auth.personId
      ? `person:${auth.personId}`
      : `guest:${auth.guestId}`;
  }

  // ── Explicitly shared, session-scoped Kept artifacts (#1936) ────────────

  #rehydrateSharedArtifacts(): void {
    const store = this.#sharedArtifactStore;
    if (store === null) return;
    const eligible = new Set<string>();
    const restored = store.loadAll();
    for (const binding of restored) {
      const status = this.deps.sessionStatus(binding.tabId);
      const unresolved = status === "ineligible" && !this.#tabGeneration.has(binding.tabId);
      if (unresolved) {
        eligible.add(binding.tabId);
        this.#sharedArtifacts.set(binding.shareArtifactId, binding);
        continue;
      }
      if (status === "ineligible") continue;
      eligible.add(binding.tabId);
      this.#sharedArtifacts.set(binding.shareArtifactId, binding);
    }
    store.pruneInvalid(eligible);
  }

  #verifySharedArtifactGuestAuth(
    auth: NativeShareGuestAuth,
    tabId: string,
  ): { current: NativeShareGuestAuth; principalKey: string; caps: readonly ShareCapability[] } {
    let current: NativeShareGuestAuth;
    let principalKey: string;
    if (auth.scopeKind === "member") {
      const now = this.now();
      const person = auth.personId ? this.#people.get(auth.personId) : undefined;
      const device = person?.devices.find((d) => d.deviceId === auth.deviceId);
      if (
        !person ||
        !device ||
        person.status !== "active" ||
        (person.expiresAtMs !== null && person.expiresAtMs <= now) ||
        device.status !== "active" ||
        device.credentialEpoch !== person.credentialEpoch ||
        auth.guestId !== memberGuestId(person.personId, device.deviceId) ||
        !safeEqualHex(auth.credentialDigest, device.sessionTokenHashHex)
      ) {
        throw new Error("Forbidden");
      }
      current = {
        ...auth,
        displayName: person.displayName,
        principalKind: "member",
        memberScope: this.#freshMemberScope(person, now),
      };
      principalKey = `person:${person.personId}`;
    } else {
      const guest = this.#guests.get(auth.guestId);
      if (
        !guest ||
        guest.expiresAtMs <= this.now() ||
        !safeEqualHex(auth.credentialDigest, guest.tokenHash.toString("hex")) ||
        (guest.scopeKind === "project" && !this.#isProjectEligible(guest.projectCwd, guest.instanceId))
      ) {
        throw new Error("Forbidden");
      }
      current = this.#guestAuth(guest);
      principalKey = `guest:${guest.guestId}`;
    }
    const caps = effectiveTabCapabilities(current, tabId, this.isEligibleSession);
    if (!caps.includes("view")) throw new Error("Forbidden");
    return { current, principalKey, caps };
  }

  authorizeSharedArtifact(
    auth: RemoteAuthContext | null,
    tabId: string,
    shareArtifactId: SharedArtifactId,
    required: "view" | "interact",
  ): {
    auth: NativeShareGuestAuth | null;
    binding: StoredSharedArtifact;
    author: SharedArtifactAuthor;
    principalKey: string;
    effectiveAccess: SharedArtifactAccess;
  } {
    if (!this.enabled() || this.deps.sessionStatus(tabId) !== "live-eligible") {
      throw new Error("Forbidden");
    }
    if (!this.deps.artifacts?.enabled()) {
      throw new Error("Forbidden");
    }
    const binding = this.#sharedArtifacts.get(shareArtifactId);
    if (!binding || binding.tabId !== tabId) throw new Error("Forbidden");
    const interactiveSupported = isSharedArtifactInteractive(
      binding.publishedFormat,
      binding.publishedManaged,
    );
    if (auth?.kind !== "guest") {
      if (required === "interact" && !interactiveSupported) {
        throw new Error("Interactive editing is not supported for this artifact in shared sessions");
      }
      return {
        auth: null,
        binding,
        author: SHARED_ARTIFACT_HOST_AUTHOR,
        principalKey: "host",
        effectiveAccess: interactiveSupported ? "interact" : "view",
      };
    }
    const { current, principalKey, caps } = this.#verifySharedArtifactGuestAuth(auth, tabId);
    const rawGrant = binding.grants[principalKey];
    if (rawGrant !== "view" && rawGrant !== "interact") throw new Error("Forbidden");
    const canInteract = rawGrant === "interact" && interactiveSupported && caps.includes("edit_shared_content");
    if (required === "interact") {
      if (rawGrant !== "interact" || !caps.includes("edit_shared_content")) {
        throw new Error("Forbidden");
      }
      if (!interactiveSupported) {
        throw new Error("Interactive editing is not supported for this artifact in shared sessions");
      }
    }
    return {
      auth: current,
      binding,
      author: {
        key: principalKey,
        name: current.displayName || "Collaborator",
        kind: current.principalKind === "member" ? "member" : "guest",
      },
      principalKey,
      effectiveAccess: canInteract ? "interact" : "view",
    };
  }

  #inspectBindingLiveStatus(binding: StoredSharedArtifact): {
    revisionStatus: SharedArtifactRevisionStatus;
    stateRevision: number;
    dataSnapshotId: string;
    latestRevisionNumber?: number;
    datasetsUpdateAvailable: boolean;
    revisionUpdateAvailable: boolean;
    current: SharedArtifactCurrentSource | null;
  } {
    const artifacts = this.deps.artifacts;
    if (!artifacts || !artifacts.enabled()) {
      return {
        revisionStatus: "disabled",
        stateRevision: binding.lastKnownStateRevision,
        dataSnapshotId: binding.lastKnownDataSnapshotId,
        datasetsUpdateAvailable: false,
        revisionUpdateAvailable: false,
        current: null,
      };
    }
    let current: SharedArtifactCurrentSource;
    try {
      current = artifacts.readCurrent(binding.artifactId);
    } catch {
      return {
        revisionStatus: "deleted",
        stateRevision: binding.lastKnownStateRevision,
        dataSnapshotId: binding.lastKnownDataSnapshotId,
        datasetsUpdateAvailable: false,
        revisionUpdateAvailable: false,
        current: null,
      };
    }
    const liveFormat = current.code.format ?? current.record.format ?? "html";
    const liveDefHash = computeSharedArtifactDefinitionHash(liveFormat, current.code.definition);
    const incompatible =
      current.record.currentCodeRevisionId !== binding.publishedCodeRevisionId ||
      liveDefHash !== binding.publishedDefinitionHash;
    const currentHeadById = new Map(current.snapshot.datasets.map((d) => [d.id, d.head]));
    let datasetsUpdateAvailable = false;
    for (const dsId of binding.approvedDatasetIds) {
      const curHead = currentHeadById.get(dsId);
      if (curHead !== undefined && curHead !== binding.approvedDatasetHeads[dsId]) {
        datasetsUpdateAvailable = true;
        break;
      }
    }
    return {
      revisionStatus: incompatible ? "incompatible" : "current",
      stateRevision: current.snapshot.stateRevision,
      dataSnapshotId: current.record.currentDataSnapshotId,
      ...(incompatible ? { latestRevisionNumber: current.code.revisionNumber } : {}),
      datasetsUpdateAvailable,
      revisionUpdateAvailable: incompatible,
      current,
    };
  }

  #cachedLiveSummary(binding: StoredSharedArtifact) {
    const cached = this.#sharedArtifactSummaryCache.get(binding.shareArtifactId);
    if (cached !== undefined) return cached;
    const live = this.#inspectBindingLiveStatus(binding);
    const summary = {
      title: live.current?.record.title ?? binding.title,
      revisionStatus: live.revisionStatus,
      stateRevision: live.stateRevision,
      dataSnapshotId: live.dataSnapshotId,
      ...(live.latestRevisionNumber !== undefined
        ? { latestRevisionNumber: live.latestRevisionNumber }
        : {}),
      datasetsUpdateAvailable: live.datasetsUpdateAvailable,
      revisionUpdateAvailable: live.revisionUpdateAvailable,
    };
    this.#sharedArtifactSummaryCache.set(binding.shareArtifactId, summary);
    return summary;
  }

  #toGrantSummary(
    binding: StoredSharedArtifact,
    access: SharedArtifactAccess,
    includeOwnerHints: boolean,
  ): SharedArtifactGrant {
    const live = this.#cachedLiveSummary(binding);
    const interactiveSupported = isSharedArtifactInteractive(
      binding.publishedFormat,
      binding.publishedManaged,
    );
    return {
      shareArtifactId: binding.shareArtifactId,
      tabId: binding.tabId,
      title: live.title,
      format: binding.publishedFormat,
      managed: binding.publishedManaged,
      interactiveSupported,
      access: interactiveSupported ? access : "view",
      revisionNumber: binding.publishedRevisionNumber,
      stateRevision: live.stateRevision,
      revisionStatus: live.revisionStatus,
      ...(includeOwnerHints
        ? {
            datasetsUpdateAvailable: live.datasetsUpdateAvailable,
            revisionUpdateAvailable: live.revisionUpdateAvailable,
            artifactId: binding.artifactId,
          }
        : {}),
    };
  }

  sharedArtifactGrantsForAuth(auth: NativeShareGuestAuth, tabId: string): SharedArtifactGrant[] {
    if (!this.enabled() || !this.deps.artifacts?.enabled()) return [];
    const caps = effectiveTabCapabilities(auth, tabId, this.isEligibleSession);
    if (!caps.includes("view")) return [];
    const principalKey = this.#principalKeyOf(auth);
    const canEditShared = caps.includes("edit_shared_content");
    const out: SharedArtifactGrant[] = [];
    for (const binding of this.#sharedArtifacts.values()) {
      if (binding.tabId !== tabId) continue;
      const raw = binding.grants[principalKey];
      if (raw !== "view" && raw !== "interact") continue;
      const effective: SharedArtifactAccess =
        raw === "interact" && canEditShared ? "interact" : "view";
      out.push(this.#toGrantSummary(binding, effective, false));
    }
    return out;
  }

  /** Channel wrapper hook: live per-artifact grants re-read on every request/event. */
  resolveSharedArtifactGrants = (
    auth: NativeShareGuestAuth,
    tabId: string,
  ): SharedArtifactGrant[] => this.sharedArtifactGrantsForAuth(auth, tabId);

  /** Server response recheck hook: returns false if grant, library, or epoch changed before reply. */
  checkSharedArtifactResponse(
    auth: RemoteAuthContext | null,
    tabId: string,
    shareArtifactId: SharedArtifactId,
    expectedEpoch: string,
  ): boolean {
    try {
      const authorized = this.authorizeSharedArtifact(auth, tabId, shareArtifactId, "view");
      return authorized.binding.epoch === expectedEpoch;
    } catch {
      return false;
    }
  }

  /** Owner-only pre-publication disclosure preview. */
  previewSharedArtifactPublish(tabId: string, artifactId: string): SharedArtifactPublishPreview {
    if (!this.enabled()) throw new Error("Enable native sharing and Remote access first.");
    if (this.deps.sessionStatus(tabId) !== "live-eligible") {
      throw new Error("Sharing an artifact requires a live eligible native session.");
    }
    const artifacts = this.deps.artifacts;
    if (!artifacts || !artifacts.enabled()) {
      throw new Error("Artifact library is disabled.");
    }
    const { record, code, snapshot } = artifacts.readCurrent(artifactId);
    const format = code.format ?? record.format ?? "html";
    const managed = record.managed;
    const interactiveSupported = isSharedArtifactInteractive(format, managed);
    const unsupportedReason = sharedArtifactUnsupportedReason(format, managed);
    const stateKeys = Object.keys(snapshot.userState).sort();
    const preview: ArtifactJsonObject = {};
    for (const key of stateKeys.slice(0, 24)) {
      preview[key] = snapshot.userState[key]!;
    }
    const stateBytes = artifactUtf8Bytes(JSON.stringify(snapshot.userState));
    const datasets = snapshot.datasets.map((ds) => ({
      id: ds.id,
      title: ds.title,
      schema: ds.schema,
      head: ds.head,
      valueBytes: artifactUtf8Bytes(JSON.stringify(ds.value)),
      provenanceSourceLabel: ds.provenance.source.label,
      provenanceCapturedAt: ds.provenance.capturedAt ?? null,
    }));

    let existingShare: SharedArtifactPublishPreview["existingShare"] = null;
    for (const binding of this.#sharedArtifacts.values()) {
      if (binding.tabId === tabId && binding.artifactId === artifactId) {
        const live = this.#inspectBindingLiveStatus(binding);
        existingShare = {
          shareArtifactId: binding.shareArtifactId,
          publishedRevisionNumber: binding.publishedRevisionNumber,
          approvedDatasetIds: [...binding.approvedDatasetIds],
          revisionMismatch: live.revisionUpdateAvailable,
          datasetsUpdateAvailable: live.datasetsUpdateAvailable,
        };
        break;
      }
    }

    return {
      artifactId: record.artifactId,
      title: record.title,
      format,
      managed,
      interactiveSupported,
      unsupportedReason,
      codeRevisionId: record.currentCodeRevisionId,
      revisionNumber: code.revisionNumber,
      dataSnapshotId: record.currentDataSnapshotId,
      stateRevision: snapshot.stateRevision,
      definition: code.definition,
      stateSummary: {
        keyCount: stateKeys.length,
        keys: stateKeys,
        bytes: stateBytes,
        preview,
      },
      datasets,
      existingShare,
    };
  }

  /** Owner-only publish / updatePublication / grant / revoke / unpublish. */
  ownerEditSharedArtifact(edit: SharedArtifactOwnerEdit): SharedArtifactGrant | null {
    if (!this.enabled()) throw new Error("Enable native sharing and Remote access first.");
    const artifacts = this.deps.artifacts;
    if (edit.kind === "publish") {
      if (this.deps.sessionStatus(edit.tabId) !== "live-eligible") {
        throw new Error("Sharing an artifact requires a live eligible native session.");
      }
      if (!artifacts || !artifacts.enabled()) {
        throw new Error("Artifact library is disabled.");
      }
      let countForTab = 0;
      for (const existing of this.#sharedArtifacts.values()) {
        if (existing.tabId === edit.tabId) {
          if (existing.artifactId === edit.artifactId) {
            throw new Error("This artifact is already shared in this session. Use Update publication instead.");
          }
          countForTab += 1;
        }
      }
      if (countForTab >= SHARED_ARTIFACT_MAX_PER_TAB) {
        throw new Error(`At most ${SHARED_ARTIFACT_MAX_PER_TAB} shared artifacts are allowed per session.`);
      }
      const { record, code, snapshot } = artifacts.readCurrent(edit.artifactId);
      if (
        record.currentCodeRevisionId !== edit.expectedCodeRevisionId ||
        record.currentDataSnapshotId !== edit.expectedDataSnapshotId
      ) {
        throw new Error("Artifact changed since disclosure preview. Review the updated preview and try again.");
      }
      const format = code.format ?? record.format ?? "html";
      const interactiveSupported = isSharedArtifactInteractive(format, record.managed);
      const datasetById = new Map(snapshot.datasets.map((d) => [d.id, d]));
      const approvedDatasetIds: string[] = [];
      const approvedDatasetHeads: Record<string, string> = {};
      const seenDatasets = new Set<string>();
      for (const dsId of edit.approvedDatasetIds) {
        if (seenDatasets.has(dsId)) continue;
        const ds = datasetById.get(dsId);
        if (!ds) throw new Error(`Unknown dataset in disclosure approval: ${dsId}`);
        seenDatasets.add(dsId);
        approvedDatasetIds.push(dsId);
        approvedDatasetHeads[dsId] = ds.head;
      }
      const grants: Record<string, SharedArtifactAccess> = {};
      for (const g of edit.initialGrants) {
        if (g.access === "interact" && !interactiveSupported) {
          throw new Error("Interactive grants are only supported for Managed OpenUI artifacts (ADR-0082).");
        }
        grants[`${g.principal}:${g.principalId}`] = g.access;
      }
      const now = this.now();
      const binding: StoredSharedArtifact = {
        shareArtifactId: mintSharedArtifactId(),
        tabId: edit.tabId,
        artifactId: record.artifactId,
        title: record.title,
        epoch: mintSharedArtifactEpoch(),
        publishedCodeRevisionId: record.currentCodeRevisionId,
        publishedDataSnapshotId: record.currentDataSnapshotId,
        publishedRevisionNumber: code.revisionNumber,
        publishedFormat: format,
        publishedManaged: record.managed,
        publishedDefinitionHash: computeSharedArtifactDefinitionHash(format, code.definition),
        publishedDefinition: code.definition,
        approvedDatasetIds,
        approvedDatasetHeads,
        grants,
        lastKnownDataSnapshotId: record.currentDataSnapshotId,
        lastKnownStateRevision: snapshot.stateRevision,
        lastKnownState: { ...snapshot.userState },
        keyAttribution: {},
        history: [],
        recentOpReceipts: {},
        createdAtMs: now,
        updatedAtMs: now,
      };
      this.#sharedArtifacts.set(binding.shareArtifactId, binding);
      this.#sharedArtifactSummaryCache.set(binding.shareArtifactId, {
        title: binding.title,
        revisionStatus: "current",
        stateRevision: binding.lastKnownStateRevision,
        dataSnapshotId: binding.lastKnownDataSnapshotId,
        datasetsUpdateAvailable: false,
        revisionUpdateAvailable: false,
      });
      this.#sharedArtifactStore?.save(binding);
      this.#bumpSharedArtifactGrants(edit.tabId);
      return this.#toGrantSummary(binding, interactiveSupported ? "interact" : "view", true);
    }

    const binding = this.#sharedArtifacts.get(edit.shareArtifactId);
    if (!binding) return null;

    switch (edit.kind) {
      case "updatePublication": {
        if (!artifacts || !artifacts.enabled()) {
          throw new Error("Artifact library is disabled.");
        }
        const { record, code, snapshot } = artifacts.readCurrent(binding.artifactId);
        if (
          record.currentCodeRevisionId !== edit.expectedCodeRevisionId ||
          record.currentDataSnapshotId !== edit.expectedDataSnapshotId
        ) {
          throw new Error("Artifact changed since disclosure preview. Review the updated preview and try again.");
        }
        const format = code.format ?? record.format ?? "html";
        const interactiveSupported = isSharedArtifactInteractive(format, record.managed);
        const datasetById = new Map(snapshot.datasets.map((d) => [d.id, d]));
        const approvedDatasetIds: string[] = [];
        const approvedDatasetHeads: Record<string, string> = {};
        const seenDatasets = new Set<string>();
        for (const dsId of edit.approvedDatasetIds) {
          if (seenDatasets.has(dsId)) continue;
          const ds = datasetById.get(dsId);
          if (!ds) throw new Error(`Unknown dataset in disclosure approval: ${dsId}`);
          seenDatasets.add(dsId);
          approvedDatasetIds.push(dsId);
          approvedDatasetHeads[dsId] = ds.head;
        }
        binding.epoch = mintSharedArtifactEpoch();
        binding.title = record.title;
        binding.publishedCodeRevisionId = record.currentCodeRevisionId;
        binding.publishedDataSnapshotId = record.currentDataSnapshotId;
        binding.publishedRevisionNumber = code.revisionNumber;
        binding.publishedFormat = format;
        binding.publishedManaged = record.managed;
        binding.publishedDefinitionHash = computeSharedArtifactDefinitionHash(format, code.definition);
        binding.publishedDefinition = code.definition;
        binding.approvedDatasetIds = approvedDatasetIds;
        binding.approvedDatasetHeads = approvedDatasetHeads;
        binding.lastKnownDataSnapshotId = record.currentDataSnapshotId;
        binding.lastKnownStateRevision = snapshot.stateRevision;
        binding.lastKnownState = { ...snapshot.userState };
        binding.recentOpReceipts = {};
        binding.updatedAtMs = this.now();
        if (!interactiveSupported) {
          for (const key of Object.keys(binding.grants)) {
            if (binding.grants[key] === "interact") {
              binding.grants[key] = "view";
            }
          }
        }
        this.#sharedArtifactSummaryCache.set(binding.shareArtifactId, {
          title: binding.title,
          revisionStatus: "current",
          stateRevision: binding.lastKnownStateRevision,
          dataSnapshotId: binding.lastKnownDataSnapshotId,
          datasetsUpdateAvailable: false,
          revisionUpdateAvailable: false,
        });
        this.#sharedArtifactStore?.save(binding);
        this.deps.onSharedArtifactChanged?.(
          binding.tabId,
          binding.shareArtifactId,
          binding.epoch,
          binding.lastKnownStateRevision,
          binding.lastKnownDataSnapshotId,
          "current",
        );
        this.#bumpSharedArtifactGrants(binding.tabId);
        return this.#toGrantSummary(binding, interactiveSupported ? "interact" : "view", true);
      }
      case "grant": {
        const interactiveSupported = isSharedArtifactInteractive(
          binding.publishedFormat,
          binding.publishedManaged,
        );
        if (edit.access === "interact" && !interactiveSupported) {
          throw new Error("Interactive grants are only supported for Managed OpenUI artifacts (ADR-0082).");
        }
        const key = `${edit.principal}:${edit.principalId}`;
        const prev = binding.grants[key];
        binding.grants[key] = edit.access;
        binding.updatedAtMs = this.now();
        this.#sharedArtifactStore?.save(binding);
        this.#bumpSharedArtifactGrants(binding.tabId);
        if (prev === "interact" && edit.access === "view") {
          const live = this.#inspectBindingLiveStatus(binding);
          this.deps.onSharedArtifactChanged?.(
            binding.tabId,
            binding.shareArtifactId,
            binding.epoch,
            live.stateRevision,
            live.dataSnapshotId,
            live.revisionStatus,
          );
        }
        return this.#toGrantSummary(binding, edit.access, true);
      }
      case "revoke": {
        const key = `${edit.principal}:${edit.principalId}`;
        delete binding.grants[key];
        binding.updatedAtMs = this.now();
        for (const guestId of this.#guestIdsForPrincipal(edit.principal, edit.principalId)) {
          this.deps.sendToGuest?.(guestId, "shared-artifact:revoked", [
            binding.tabId,
            binding.shareArtifactId,
            "artifact-access-revoked",
          ]);
        }
        this.#sharedArtifactStore?.save(binding);
        this.#bumpSharedArtifactGrants(binding.tabId);
        return null;
      }
      case "unpublish": {
        this.#notifyAllGrantedArtifactGuestsRevoked(binding, "artifact-unpublished");
        this.#sharedArtifacts.delete(binding.shareArtifactId);
        this.#sharedArtifactSummaryCache.delete(binding.shareArtifactId);
        this.#sharedArtifactDirty.delete(binding.shareArtifactId);
        this.#sharedArtifactStore?.delete(binding.shareArtifactId);
        this.#bumpSharedArtifactGrants(binding.tabId);
        return null;
      }
    }
  }

  sharedArtifactList(auth: RemoteAuthContext | null, tabId: string): SharedArtifactGrant[] {
    if (auth?.kind === "guest") {
      const verified = this.#verifySharedArtifactGuestAuth(auth, tabId);
      return this.sharedArtifactGrantsForAuth(verified.current, tabId);
    }
    if (!this.deps.artifacts?.enabled()) return [];
    const out: SharedArtifactGrant[] = [];
    for (const binding of this.#sharedArtifacts.values()) {
      if (binding.tabId !== tabId) continue;
      const interactiveSupported = isSharedArtifactInteractive(
        binding.publishedFormat,
        binding.publishedManaged,
      );
      out.push(this.#toGrantSummary(binding, interactiveSupported ? "interact" : "view", true));
    }
    return out;
  }

  sharedArtifactOwnerGrants(tabId: string): SharedArtifactOwnerGrantEntry[] {
    const out: SharedArtifactOwnerGrantEntry[] = [];
    for (const binding of this.#sharedArtifacts.values()) {
      if (binding.tabId !== tabId) continue;
      const grantEntries = Object.entries(binding.grants).filter(
        (entry): entry is [string, SharedArtifactAccess] =>
          entry[1] === "view" || entry[1] === "interact",
      );
      if (grantEntries.length === 0) continue;
      for (const [key, access] of grantEntries) {
        const sep = key.indexOf(":");
        const principal = key.slice(0, sep) === "person" ? "person" : "guest";
        const principalId = key.slice(sep + 1);
        out.push({
          ...this.#toGrantSummary(binding, access, true),
          principal,
          principalId,
        });
      }
    }
    return out;
  }

  #buildSharedArtifactSnapshot(
    binding: StoredSharedArtifact,
    effectiveAccess: SharedArtifactAccess,
  ): SharedArtifactSnapshot {
    const artifacts = this.deps.artifacts!;
    const live = this.#inspectBindingLiveStatus(binding);
    if (live.revisionStatus === "deleted" || live.current === null) {
      throw new Error("Shared artifact was deleted");
    }
    const { record, code: currentCode, snapshot } = live.current;
    // Serve ONLY the published revision's code. If the published revision was pruned or is
    // unreadable during an incompatible-revision pause, fail closed (empty code) rather than
    // falling back to the newer unreviewed library revision.
    const publishedCode =
      live.revisionStatus === "current"
        ? currentCode
        : artifacts.readCode(binding.artifactId, binding.publishedCodeRevisionId);
    const approved = artifacts.readApprovedDatasets(
      binding.artifactId,
      record.currentDataSnapshotId,
      binding.publishedDataSnapshotId,
      binding.approvedDatasetIds,
      binding.approvedDatasetHeads,
    );
    const approvedIdSet = new Set(Object.keys(approved.datasets));
    const filteredDefinition = binding.publishedDefinition
      ? {
          protocolVersion: binding.publishedDefinition.protocolVersion,
          stateSchema: binding.publishedDefinition.stateSchema,
          datasets: binding.publishedDefinition.datasets
            .filter((d) => approvedIdSet.has(d.id))
            .map((d) => ({ ...d })),
        }
      : null;
    const totalDeclaredDatasets = binding.publishedDefinition?.datasets.length ?? snapshot.datasets.length;
    const withheldDatasetCount = Math.max(
      0,
      totalDeclaredDatasets - Object.keys(approved.datasets).length,
    );
    const interactiveSupported = isSharedArtifactInteractive(
      binding.publishedFormat,
      binding.publishedManaged,
    );
    return {
      shareArtifactId: binding.shareArtifactId,
      tabId: binding.tabId,
      title: record.title,
      epoch: binding.epoch,
      format: binding.publishedFormat,
      managed: binding.publishedManaged,
      interactiveSupported,
      unsupportedReason: sharedArtifactUnsupportedReason(
        binding.publishedFormat,
        binding.publishedManaged,
      ),
      access: interactiveSupported ? effectiveAccess : "view",
      code: publishedCode?.html ?? "",
      codeRevisionId: binding.publishedCodeRevisionId,
      revisionNumber: binding.publishedRevisionNumber,
      dataSnapshotId: record.currentDataSnapshotId,
      stateRevision: snapshot.stateRevision,
      revisionStatus: live.revisionStatus,
      ...(live.latestRevisionNumber !== undefined
        ? { latestRevisionNumber: live.latestRevisionNumber }
        : {}),
      definition: filteredDefinition,
      state: { ...snapshot.userState },
      datasets: approved.datasets,
      withheldDatasetCount,
      keyAttribution: { ...binding.keyAttribution },
      recentEdits: binding.history.slice(-SHARED_ARTIFACT_MAX_HISTORY),
      updatedAtMs: binding.updatedAtMs,
    };
  }

  sharedArtifactOpen(
    auth: RemoteAuthContext | null,
    tabId: string,
    shareArtifactId: SharedArtifactId,
  ): SharedArtifactSnapshot | null {
    const authorized = this.authorizeSharedArtifact(auth, tabId, shareArtifactId, "view");
    return this.#buildSharedArtifactSnapshot(authorized.binding, authorized.effectiveAccess);
  }

  sharedArtifactSync(
    auth: RemoteAuthContext | null,
    tabId: string,
    shareArtifactId: SharedArtifactId,
    cursor: SharedArtifactSyncCursor,
  ): SharedArtifactSyncResult {
    const authorized = this.authorizeSharedArtifact(auth, tabId, shareArtifactId, "view");
    const live = this.#inspectBindingLiveStatus(authorized.binding);
    if (
      live.revisionStatus === "current" &&
      cursor.epoch === authorized.binding.epoch &&
      cursor.stateRevision === live.stateRevision &&
      cursor.dataSnapshotId === live.dataSnapshotId
    ) {
      return { upToDate: true, snapshot: null };
    }
    return {
      upToDate: false,
      snapshot: this.#buildSharedArtifactSnapshot(authorized.binding, authorized.effectiveAccess),
    };
  }

  sharedArtifactSubscribe(
    auth: RemoteAuthContext | null,
    tabId: string,
    shareArtifactId: SharedArtifactId,
    subscribed: boolean,
  ): { ok: true } {
    if (subscribed) {
      this.authorizeSharedArtifact(auth, tabId, shareArtifactId, "view");
      return { ok: true };
    }
    // Unsubscribe cleanup is allowed on tab even if the grant was already removed.
    if (auth?.kind === "guest") {
      this.#verifySharedArtifactGuestAuth(auth, tabId);
    }
    return { ok: true };
  }

  sharedArtifactPatchState(
    auth: RemoteAuthContext | null,
    tabId: string,
    shareArtifactId: SharedArtifactId,
    op: SharedArtifactPatchOp,
  ): SharedArtifactPatchAck {
    const authorized = this.authorizeSharedArtifact(auth, tabId, shareArtifactId, "interact");
    const { binding, author, effectiveAccess } = authorized;
    const validationErr = validateSharedArtifactPatchOp(op);
    if (validationErr !== null) throw new Error(validationErr);

    const artifacts = this.deps.artifacts!;
    let current: SharedArtifactCurrentSource;
    try {
      current = artifacts.readCurrent(binding.artifactId);
    } catch {
      this.#handleDeletedLibraryArtifact(binding.artifactId);
      throw new Error("Shared artifact was deleted");
    }

    const receipt = binding.recentOpReceipts[op.opId];
    if (receipt && receipt.authorKey === author.key) {
      return {
        status: "accepted",
        opId: op.opId,
        idempotent: true,
        epoch: binding.epoch,
        codeRevisionId: binding.publishedCodeRevisionId,
        dataSnapshotId: current.record.currentDataSnapshotId,
        stateRevision: current.snapshot.stateRevision,
        state: { ...current.snapshot.userState },
        keyAttribution: { ...binding.keyAttribution },
        edit: receipt.edit,
      };
    }

    const liveFormat = current.code.format ?? current.record.format ?? "html";
    const liveDefHash = computeSharedArtifactDefinitionHash(liveFormat, current.code.definition);
    const libraryChanged =
      current.record.currentCodeRevisionId !== binding.publishedCodeRevisionId ||
      liveDefHash !== binding.publishedDefinitionHash;
    if (
      libraryChanged ||
      op.epoch !== binding.epoch ||
      op.baseCodeRevisionId !== binding.publishedCodeRevisionId
    ) {
      return {
        status: "incompatible_revision",
        opId: op.opId,
        message: libraryChanged
          ? `Shared artifact paused: the host accepted revision v${current.code.revisionNumber}. Owner must review and update the publication before interactive edits resume.`
          : "Shared artifact publication epoch changed. Syncing latest revision.",
        currentEpoch: binding.epoch,
        currentCodeRevisionId: current.record.currentCodeRevisionId,
        currentRevisionNumber: current.code.revisionNumber,
        revisionStatus: libraryChanged ? "incompatible" : "current",
      };
    }

    if (!isSharedArtifactInteractive(binding.publishedFormat, binding.publishedManaged)) {
      throw new Error("Interactive editing is not supported for this artifact in shared sessions");
    }

    const evaluation = evaluateSharedArtifactPatch(
      current.snapshot.userState,
      op,
      binding.keyAttribution,
      binding.updatedAtMs,
    );
    if (evaluation.kind === "conflict") {
      return {
        status: "conflict",
        opId: op.opId,
        conflicts: evaluation.conflicts,
        snapshot: this.#buildSharedArtifactSnapshot(binding, effectiveAccess),
      };
    }

    const now = this.now();
    if (evaluation.kind === "noop") {
      binding.recentOpReceipts[op.opId] = {
        authorKey: author.key,
        dataSnapshotId: current.record.currentDataSnapshotId,
        stateRevision: current.snapshot.stateRevision,
        epoch: binding.epoch,
        edit: null,
        recordedAtMs: now,
      };
      binding.recentOpReceipts = trimOpReceipts(binding.recentOpReceipts);
      this.#queueSharedArtifactSave(binding);
      return {
        status: "accepted",
        opId: op.opId,
        idempotent: false,
        epoch: binding.epoch,
        codeRevisionId: binding.publishedCodeRevisionId,
        dataSnapshotId: current.record.currentDataSnapshotId,
        stateRevision: current.snapshot.stateRevision,
        state: { ...current.snapshot.userState },
        keyAttribution: { ...binding.keyAttribution },
        edit: null,
      };
    }

    const expectedEpoch = binding.epoch;
    this.#inFlightPatchShareArtifactId = binding.shareArtifactId;
    let updatedRecord: ArtifactRecord;
    try {
      updatedRecord = artifacts.patchUserState(
        {
          artifactId: binding.artifactId,
          expectedCodeRevisionId: binding.publishedCodeRevisionId,
          expectedDataSnapshotId: current.record.currentDataSnapshotId,
          expectedStateRevision: current.snapshot.stateRevision,
          set: evaluation.set,
          remove: evaluation.remove,
        },
        () => {
          this.authorizeSharedArtifact(auth, tabId, shareArtifactId, "interact");
          const liveBinding = this.#sharedArtifacts.get(shareArtifactId);
          if (!liveBinding || liveBinding.epoch !== expectedEpoch) {
            throw new Error("Forbidden");
          }
        },
      );
    } finally {
      this.#inFlightPatchShareArtifactId = null;
    }

    const nextState: ArtifactJsonObject = { ...current.snapshot.userState };
    for (const key of evaluation.remove) delete nextState[key];
    for (const [key, value] of Object.entries(evaluation.set)) nextState[key] = value;
    const nextStateRevision = current.snapshot.stateRevision + 1;
    const nextSnapshotId = updatedRecord.currentDataSnapshotId;
    const changedKeys = Object.keys(evaluation.set).sort();
    const removedKeys = [...evaluation.remove].sort();

    for (const key of removedKeys) delete binding.keyAttribution[key];
    for (const key of changedKeys) {
      binding.keyAttribution[key] = {
        author,
        stateRevision: nextStateRevision,
        updatedAtMs: now,
      };
    }

    const editEntry: SharedArtifactEditEntry = {
      stateRevision: nextStateRevision,
      dataSnapshotId: nextSnapshotId,
      opId: op.opId,
      author,
      changedKeys,
      removedKeys,
      updatedAtMs: now,
    };
    binding.history.push(editEntry);
    if (binding.history.length > SHARED_ARTIFACT_MAX_HISTORY) {
      binding.history.splice(0, binding.history.length - SHARED_ARTIFACT_MAX_HISTORY);
    }
    binding.lastKnownDataSnapshotId = nextSnapshotId;
    binding.lastKnownStateRevision = nextStateRevision;
    binding.lastKnownState = nextState;
    binding.updatedAtMs = now;
    binding.recentOpReceipts[op.opId] = {
      authorKey: author.key,
      dataSnapshotId: nextSnapshotId,
      stateRevision: nextStateRevision,
      epoch: binding.epoch,
      edit: editEntry,
      recordedAtMs: now,
    };
    binding.recentOpReceipts = trimOpReceipts(binding.recentOpReceipts);
    const prevCached = this.#sharedArtifactSummaryCache.get(binding.shareArtifactId);
    this.#sharedArtifactSummaryCache.set(binding.shareArtifactId, {
      title: binding.title,
      revisionStatus: "current",
      stateRevision: nextStateRevision,
      dataSnapshotId: nextSnapshotId,
      datasetsUpdateAvailable: prevCached?.datasetsUpdateAvailable ?? false,
      revisionUpdateAvailable: false,
    });
    this.#queueSharedArtifactSave(binding);
    this.deps.onSharedArtifactChanged?.(
      tabId,
      shareArtifactId,
      binding.epoch,
      nextStateRevision,
      nextSnapshotId,
      "current",
    );

    return {
      status: "accepted",
      opId: op.opId,
      idempotent: false,
      epoch: binding.epoch,
      codeRevisionId: binding.publishedCodeRevisionId,
      dataSnapshotId: nextSnapshotId,
      stateRevision: nextStateRevision,
      state: nextState,
      keyAttribution: { ...binding.keyAttribution },
      edit: editEntry,
    };
  }

  /** Observes ArtifactService library mutations so host library edits, revisions, deletes, and disables propagate live. */
  onArtifactLibraryChanged(event: ArtifactLibraryChanged): void {
    if (this.#sharedArtifacts.size === 0) return;
    if (event.kind === "thumbnail") return;
    if (event.kind === "disabled") {
      this.#sharedArtifactSummaryCache.clear();
      const affectedTabs = new Set<string>();
      for (const binding of this.#sharedArtifacts.values()) {
        this.#notifyAllGrantedArtifactGuestsRevoked(binding, "library-disabled");
        this.deps.onSharedArtifactChanged?.(
          binding.tabId,
          binding.shareArtifactId,
          binding.epoch,
          binding.lastKnownStateRevision,
          binding.lastKnownDataSnapshotId,
          "disabled",
        );
        affectedTabs.add(binding.tabId);
      }
      for (const tabId of affectedTabs) this.#bumpSharedArtifactGrants(tabId);
      return;
    }
    if (event.kind === "deleted") {
      for (const artifactId of event.artifactIds) {
        this.#handleDeletedLibraryArtifact(artifactId);
      }
      return;
    }
    const targetIds = event.artifactIds.length > 0 ? new Set(event.artifactIds) : null;
    for (const binding of [...this.#sharedArtifacts.values()]) {
      if (binding.shareArtifactId === this.#inFlightPatchShareArtifactId) continue;
      if (targetIds !== null && !targetIds.has(binding.artifactId)) continue;
      this.#sharedArtifactSummaryCache.delete(binding.shareArtifactId);
      const live = this.#inspectBindingLiveStatus(binding);
      if (live.revisionStatus === "deleted" || live.current === null) {
        this.#handleDeletedLibraryArtifact(binding.artifactId);
        continue;
      }
      this.#sharedArtifactSummaryCache.set(binding.shareArtifactId, {
        title: live.current.record.title,
        revisionStatus: live.revisionStatus,
        stateRevision: live.stateRevision,
        dataSnapshotId: live.dataSnapshotId,
        ...(live.latestRevisionNumber !== undefined
          ? { latestRevisionNumber: live.latestRevisionNumber }
          : {}),
        datasetsUpdateAvailable: live.datasetsUpdateAvailable,
        revisionUpdateAvailable: live.revisionUpdateAvailable,
      });
      const { record, snapshot } = live.current;
      let dirty = false;
      if (record.title !== binding.title) {
        binding.title = record.title;
        dirty = true;
      }
      if (live.revisionStatus === "incompatible") {
        if (dirty) this.#queueSharedArtifactSave(binding);
        this.deps.onSharedArtifactChanged?.(
          binding.tabId,
          binding.shareArtifactId,
          binding.epoch,
          snapshot.stateRevision,
          record.currentDataSnapshotId,
          "incompatible",
        );
        this.#bumpSharedArtifactGrants(binding.tabId);
        continue;
      }
      if (record.currentDataSnapshotId !== binding.lastKnownDataSnapshotId) {
        const now = this.now();
        const { changedKeys, removedKeys } = diffSharedArtifactStates(
          binding.lastKnownState,
          snapshot.userState,
        );
        if (changedKeys.length > 0 || removedKeys.length > 0) {
          for (const key of removedKeys) delete binding.keyAttribution[key];
          for (const key of changedKeys) {
            binding.keyAttribution[key] = {
              author: SHARED_ARTIFACT_HOST_AUTHOR,
              stateRevision: snapshot.stateRevision,
              updatedAtMs: now,
            };
          }
          binding.history.push({
            stateRevision: snapshot.stateRevision,
            dataSnapshotId: record.currentDataSnapshotId,
            opId: null,
            author: SHARED_ARTIFACT_HOST_AUTHOR,
            changedKeys,
            removedKeys,
            updatedAtMs: now,
          });
          if (binding.history.length > SHARED_ARTIFACT_MAX_HISTORY) {
            binding.history.splice(0, binding.history.length - SHARED_ARTIFACT_MAX_HISTORY);
          }
        }
        binding.lastKnownDataSnapshotId = record.currentDataSnapshotId;
        binding.lastKnownStateRevision = snapshot.stateRevision;
        binding.lastKnownState = { ...snapshot.userState };
        binding.updatedAtMs = now;
        dirty = true;
        this.deps.onSharedArtifactChanged?.(
          binding.tabId,
          binding.shareArtifactId,
          binding.epoch,
          snapshot.stateRevision,
          record.currentDataSnapshotId,
          "current",
        );
        if (live.datasetsUpdateAvailable) {
          this.#bumpSharedArtifactGrants(binding.tabId);
        }
      } else if (dirty) {
        this.#bumpSharedArtifactGrants(binding.tabId);
      }
      if (dirty) this.#queueSharedArtifactSave(binding);
    }
  }

  #deleteSharedArtifactsForTab(tabId: string, reason: string): void {
    let removed = false;
    for (const binding of [...this.#sharedArtifacts.values()]) {
      if (binding.tabId !== tabId) continue;
      this.#notifyAllGrantedArtifactGuestsRevoked(binding, reason);
      this.#sharedArtifacts.delete(binding.shareArtifactId);
      this.#sharedArtifactSummaryCache.delete(binding.shareArtifactId);
      this.#sharedArtifactDirty.delete(binding.shareArtifactId);
      this.#sharedArtifactStore?.delete(binding.shareArtifactId);
      removed = true;
    }
    if (removed) this.#bumpSharedArtifactGrants(tabId);
  }

  #handleDeletedLibraryArtifact(artifactId: string): void {
    const affectedTabs = new Set<string>();
    for (const binding of [...this.#sharedArtifacts.values()]) {
      if (binding.artifactId !== artifactId) continue;
      this.#notifyAllGrantedArtifactGuestsRevoked(binding, "artifact-deleted");
      this.#sharedArtifacts.delete(binding.shareArtifactId);
      this.#sharedArtifactSummaryCache.delete(binding.shareArtifactId);
      this.#sharedArtifactDirty.delete(binding.shareArtifactId);
      this.#sharedArtifactStore?.delete(binding.shareArtifactId);
      affectedTabs.add(binding.tabId);
    }
    for (const tabId of affectedTabs) this.#bumpSharedArtifactGrants(tabId);
  }

  revokeSharedArtifactAccess(
    principalId: string | null,
    tabId: string | null,
    reason: string,
    principal: "guest" | "person" = "guest",
  ): void {
    const affectedTabs = new Set<string>();
    for (const binding of this.#sharedArtifacts.values()) {
      if (tabId !== null && binding.tabId !== tabId) continue;
      if (principalId === null) {
        if (Object.keys(binding.grants).length === 0) continue;
        this.#notifyAllGrantedArtifactGuestsRevoked(binding, reason);
        binding.grants = {};
        binding.updatedAtMs = this.now();
        this.#sharedArtifactStore?.save(binding);
        affectedTabs.add(binding.tabId);
        continue;
      }
      const keys = [`guest:${principalId}`, `person:${principalId}`];
      let removed = false;
      for (const key of keys) {
        if (key in binding.grants) {
          delete binding.grants[key];
          removed = true;
        }
      }
      if (!removed) continue;
      for (const guestId of this.#guestIdsForPrincipal(principal, principalId)) {
        this.deps.sendToGuest?.(guestId, "shared-artifact:revoked", [
          binding.tabId,
          binding.shareArtifactId,
          reason,
        ]);
      }
      binding.updatedAtMs = this.now();
      this.#sharedArtifactStore?.save(binding);
      affectedTabs.add(binding.tabId);
    }
    for (const t of affectedTabs) this.#bumpSharedArtifactGrants(t);
  }

  #downgradeSharedArtifactInteract(
    principalId: string,
    tabId: string | null,
    principal: "guest" | "person",
  ): void {
    const key = `${principal}:${principalId}`;
    const affectedTabs = new Set<string>();
    for (const binding of this.#sharedArtifacts.values()) {
      if (tabId !== null && binding.tabId !== tabId) continue;
      if (binding.grants[key] !== "interact") continue;
      binding.grants[key] = "view";
      binding.updatedAtMs = this.now();
      this.#sharedArtifactStore?.save(binding);
      const live = this.#inspectBindingLiveStatus(binding);
      this.deps.onSharedArtifactChanged?.(
        binding.tabId,
        binding.shareArtifactId,
        binding.epoch,
        live.stateRevision,
        live.dataSnapshotId,
        live.revisionStatus,
      );
      affectedTabs.add(binding.tabId);
    }
    for (const t of affectedTabs) this.#bumpSharedArtifactGrants(t);
  }

  #reconcileMemberSharedArtifactAccess(personId: string): void {
    const person = this.#people.get(personId);
    if (!person || person.status !== "active" || (person.expiresAtMs !== null && person.expiresAtMs <= this.now())) {
      this.revokeSharedArtifactAccess(personId, null, "member-revoked", "person");
      return;
    }
    const key = `person:${personId}`;
    const scope = this.#freshMemberScope(person, this.now());
    const probeAuth: NativeShareGuestAuth = {
      kind: "guest",
      guestId: `mbr:${personId}:probe`,
      shareId: "",
      scopeKind: "member",
      tabId: "",
      role: "viewer",
      displayName: person.displayName,
      hostLabel: "",
      principalKind: "member",
      personId,
      credentialDigest: "",
      memberScope: scope,
    };
    const affectedTabs = new Set<string>();
    for (const binding of this.#sharedArtifacts.values()) {
      const currentGrant = binding.grants[key];
      if (!currentGrant) continue;
      const caps = effectiveTabCapabilities(probeAuth, binding.tabId, this.isEligibleSession);
      if (!caps.includes("view")) {
        delete binding.grants[key];
        for (const guestId of this.#guestIdsForPrincipal("person", personId)) {
          this.deps.sendToGuest?.(guestId, "shared-artifact:revoked", [
            binding.tabId,
            binding.shareArtifactId,
            "member-access-changed",
          ]);
        }
        binding.updatedAtMs = this.now();
        this.#sharedArtifactStore?.save(binding);
        affectedTabs.add(binding.tabId);
      } else if (currentGrant === "interact" && !caps.includes("edit_shared_content")) {
        binding.grants[key] = "view";
        binding.updatedAtMs = this.now();
        this.#sharedArtifactStore?.save(binding);
        const live = this.#inspectBindingLiveStatus(binding);
        this.deps.onSharedArtifactChanged?.(
          binding.tabId,
          binding.shareArtifactId,
          binding.epoch,
          live.stateRevision,
          live.dataSnapshotId,
          live.revisionStatus,
        );
        affectedTabs.add(binding.tabId);
      }
    }
    for (const t of affectedTabs) this.#bumpSharedArtifactGrants(t);
  }

  #guestIdsForPrincipal(principal: "guest" | "person", principalId: string): string[] {
    if (principal === "guest") return [principalId];
    const out = new Set<string>();
    const person = this.#people.get(principalId);
    if (person) {
      for (const d of person.devices) out.add(memberGuestId(person.personId, d.deviceId));
    }
    for (const [gId, conn] of this.#connectedMemberDevices) {
      if (conn.personId === principalId) out.add(gId);
    }
    return [...out];
  }

  #notifyAllGrantedArtifactGuestsRevoked(binding: StoredSharedArtifact, reason: string): void {
    const guestIds = new Set<string>();
    for (const key of Object.keys(binding.grants)) {
      const sep = key.indexOf(":");
      if (sep < 0) continue;
      const principal = key.slice(0, sep) === "person" ? "person" : "guest";
      const id = key.slice(sep + 1);
      for (const gId of this.#guestIdsForPrincipal(principal, id)) {
        guestIds.add(gId);
      }
    }
    for (const gId of guestIds) {
      this.deps.sendToGuest?.(gId, "shared-artifact:revoked", [
        binding.tabId,
        binding.shareArtifactId,
        reason,
      ]);
    }
  }

  #bumpSharedArtifactGrants(tabId: string): void {
    this.#sharedArtifactGrantsGeneration += 1;
    this.deps.onSharedArtifactGrants?.(tabId, this.#sharedArtifactGrantsGeneration);
  }

  #queueSharedArtifactSave(binding: StoredSharedArtifact): void {
    if (this.#sharedArtifactStore === null) return;
    this.#sharedArtifactDirty.add(binding.shareArtifactId);
    if (this.#sharedArtifactSaveTimer !== undefined) return;
    this.#sharedArtifactSaveTimer = setTimeout(() => {
      this.#sharedArtifactSaveTimer = undefined;
      this.#flushSharedArtifactSaves();
    }, 250);
  }

  #flushSharedArtifactSaves(): void {
    clearTimeout(this.#sharedArtifactSaveTimer);
    this.#sharedArtifactSaveTimer = undefined;
    const store = this.#sharedArtifactStore;
    if (store === null) return;
    for (const shareArtifactId of [...this.#sharedArtifactDirty]) {
      const binding = this.#sharedArtifacts.get(shareArtifactId);
      if (!binding) {
        this.#sharedArtifactDirty.delete(shareArtifactId);
        continue;
      }
      try {
        store.save(binding);
        this.#sharedArtifactDirty.delete(shareArtifactId);
      } catch (err) {
        console.error(
          `[native-share] failed to save shared artifact ${shareArtifactId}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }
}

/** Picks the best shareable origin from RemoteState (configured publicOrigin > non-loopback > loopback). */
export function resolveShareOrigin(remoteState: RemoteState): string | null {
  return resolveShareOriginFromState(remoteState);
}
