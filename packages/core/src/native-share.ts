/**
 * Experimental single-session native sharing: the pure, browser-safe half.
 * Zero `node:` imports; the renderer and @omp-ui/server both consume this subpath.
 *
 * A guest is always bound to exactly one tabId and one role. Every request and
 * event crossing the guest's WebSocket is default-denied unless explicitly
 * allowlisted here, and the projection strips every other session and every
 * owner-only setting.
 */

import type {
  BackendState,
  ProjectGroup,
  ProjectRecord,
  RemoteState,
  SessionSummary,
  SharedLaunchRecord,
} from "./types";
import type { ReviewSelection } from "./native-share-review";
import { parseModelPresetsState } from "./model-presets";
import { isSoloCanvasToolName } from "./canvas-tools";
import {
  DOC_PROSE,
  isDocEpoch,
  isSharedDocHash,
  isSharedDocId,
  SHARED_DOC_NOTE_MAX,
  SHARED_DOC_TEXT_MAX,
  type SharedDocGrant,
  type SharedDocSendSelection,
} from "./native-share-docs";
import {
  isSharedArtifactId,
  type SharedArtifactGrant,
} from "./native-share-artifacts";
import {
  makeShareProjectKey,
  type MemberEffectiveAccessView,
  type MemberEffectiveProjectView,
  type MemberEffectiveSessionView,
  type MemberServerGrantSnapshot,
  type ShareCapability,
  type SharePrincipalKind,
  type ShareProjectLaunchPolicy,
} from "./share-people";

export type NativeShareRole = "viewer" | "participant";
export type NativeShareScopeKind = "tab" | "project" | "member";

export type ShareOriginReachability =
  | "public-https"
  | "public-http"
  | "lan"
  | "loopback";

/**
 * Validates and normalizes an optional Public share URL.
 * - null / undefined / "" / whitespace-only => null (unset)
 * - http(s)://host[:port][/] with no userinfo, no subpath, no query, no hash => url.origin
 * - anything else => "invalid"
 */
export function parsePublicShareOrigin(value: unknown): string | null | "invalid" {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") return "invalid";
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return "invalid";
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "invalid";
  if (parsed.username !== "" || parsed.password !== "") return "invalid";
  if (parsed.pathname !== "/" && parsed.pathname !== "") return "invalid";
  if (parsed.search !== "" || parsed.hash !== "") return "invalid";
  if (!parsed.hostname) return "invalid";
  return parsed.origin;
}

/**
 * Picks the effective share origin from RemoteState:
 * 1. remoteState.status !== "listening" => null
 * 2. remoteState.publicOrigin (if valid http/https origin) => normalized origin
 * 3. first non-loopback URL in remoteState.urls, else remoteState.urls[0] => url.origin
 */
export function resolveShareOriginFromState(
  remoteState: Pick<RemoteState, "status" | "urls" | "publicOrigin">,
): string | null {
  if (remoteState.status !== "listening") return null;
  const configured = parsePublicShareOrigin(remoteState.publicOrigin);
  if (configured !== null && configured !== "invalid") return configured;
  if (remoteState.urls.length === 0) return null;
  const parsedOrigins: string[] = [];
  for (const raw of remoteState.urls) {
    try {
      const u = new URL(raw);
      if (u.protocol === "http:" || u.protocol === "https:") {
        parsedOrigins.push(u.origin);
      }
    } catch {
      // skip malformed entries
    }
  }
  if (parsedOrigins.length === 0) return null;
  const nonLoopback = parsedOrigins.find(
    (origin) => classifyShareOriginReachability(origin) !== "loopback",
  );
  return nonLoopback ?? parsedOrigins[0]!;
}

/**
 * Picks the primary share origin across Managed Share (preferred when reachable
 * with a public HTTPS origin) and Remote access (`resolveShareOriginFromState`).
 */
export function resolveEffectiveShareOrigin(
  remoteState: Pick<RemoteState, "status" | "urls" | "publicOrigin"> | null | undefined,
  managedShare?: { status: string; publicOrigin: string | null } | null,
): string | null {
  if (managedShare?.status === "reachable" && managedShare.publicOrigin) {
    const parsed = parsePublicShareOrigin(managedShare.publicOrigin);
    if (parsed !== null && parsed !== "invalid") return parsed;
  }
  return remoteState ? resolveShareOriginFromState(remoteState) : null;
}

/** True when a share link is unexpired and either unlimited or below its use cap. */
export function isUsableShareLink(
  link: Pick<NativeShareLinkSummary, "expiresAtMs" | "maxUses" | "usesCount">,
  nowMs: number,
): boolean {
  if (link.expiresAtMs <= nowMs) return false;
  return link.maxUses === null || link.usesCount < link.maxUses;
}

/**
 * Single source of truth for the permission disclosure shown to both the host
 * creating an invite and the guest before clicking Join.
 */
export function nativeShareDisclosure(
  scope: "tab" | "project",
  role: NativeShareRole,
  start: boolean,
  resume: boolean,
): string[] {
  const lines: string[] = [];
  if (scope === "project") {
    lines.push(
      "Scope: eligible current and future sessions in this project — including transcript, plans, read-only Files and Changes within the project/worktree, browser view where available, and all shared canvases.",
    );
  } else {
    lines.push(
      "Scope: this session — including transcript, plans, read-only Files and Changes within the project/worktree, browser view where available, and all shared canvases.",
    );
  }
  lines.push("Shared documents and artifact publications require separate grants from the host.");
  if (role === "participant") {
    lines.push(
      "Collaborate: can send prompts, steer, interrupt, post People messages, and draw on shared canvases when allowed. The host still answers tool approvals.",
    );
  } else {
    lines.push("View only: can read and follow along, but cannot prompt, message, or draw.");
  }
  if (scope === "project") {
    if (start && resume) {
      lines.push("Project sessions: can start new sessions and resume hibernated sessions.");
    } else if (start) {
      lines.push("Project sessions: can start new sessions, but cannot resume hibernated sessions.");
    } else if (resume) {
      lines.push("Project sessions: can resume hibernated sessions, but cannot start new sessions.");
    } else {
      lines.push("Project sessions: cannot start new sessions or resume hibernated sessions.");
    }
  }
  return lines;
}

function parseIpv4Octets(host: string): [number, number, number, number] | null {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    octets.push(n);
  }
  return [octets[0]!, octets[1]!, octets[2]!, octets[3]!];
}

function classifyIpv4(octets: [number, number, number, number]): "loopback" | "lan" | "public" {
  const [a, b] = octets;
  if (a === 127 || a === 0) return "loopback";
  if (a === 10) return "lan";
  if (a === 172 && b >= 16 && b <= 31) return "lan";
  if (a === 192 && b === 168) return "lan";
  if (a === 169 && b === 254) return "lan";
  if (a === 100 && b >= 64 && b <= 127) return "lan";
  return "public";
}

/** Classifies a normalized origin for honest reachability UX in NativeShareDialog. */
export function classifyShareOriginReachability(origin: string): ShareOriginReachability {
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return "loopback";
  }
  const protocol = parsed.protocol;
  let host = parsed.hostname.toLowerCase();
  if (host.startsWith("[") && host.endsWith("]")) {
    host = host.slice(1, -1);
  }
  if (host === "localhost" || host.endsWith(".localhost")) {
    return "loopback";
  }
  if (host === "::1" || host === "::" || host === "0:0:0:0:0:0:0:1" || host === "0:0:0:0:0:0:0:0") {
    return "loopback";
  }
  // IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
  if (host.startsWith("::ffff:")) {
    const rest = host.slice("::ffff:".length);
    const dotted = parseIpv4Octets(rest);
    if (dotted) {
      const cls = classifyIpv4(dotted);
      if (cls === "loopback") return "loopback";
      if (cls === "lan") return "lan";
      return protocol === "https:" ? "public-https" : "public-http";
    }
    const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(rest);
    if (hexMatch) {
      const hi = parseInt(hexMatch[1]!, 16);
      const lo = parseInt(hexMatch[2]!, 16);
      const cls = classifyIpv4([(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff]);
      if (cls === "loopback") return "loopback";
      if (cls === "lan") return "lan";
      return protocol === "https:" ? "public-https" : "public-http";
    }
  }
  const ipv4 = parseIpv4Octets(host);
  if (ipv4) {
    const cls = classifyIpv4(ipv4);
    if (cls === "loopback") return "loopback";
    if (cls === "lan") return "lan";
    return protocol === "https:" ? "public-https" : "public-http";
  }
  if (host.includes(":")) {
    // IPv6: ULA fc00::/7 (fc.. or fd..) or link-local fe80::/10 (fe80..febf)
    const firstHextet = host.split(":")[0] ?? "";
    if (/^f[cd][0-9a-f]{0,2}$/.test(firstHextet) || /^fe[89ab][0-9a-f]{0,1}$/.test(firstHextet)) {
      return "lan";
    }
    return protocol === "https:" ? "public-https" : "public-http";
  }
  if (
    !host.includes(".") ||
    host.endsWith(".local") ||
    host.endsWith(".lan") ||
    host.endsWith(".home.arpa") ||
    host.endsWith(".internal")
  ) {
    return "lan";
  }
  return protocol === "https:" ? "public-https" : "public-http";
}

/**
 * Validates a guest-supplied relative path before forwarding to any local or
 * remote file/diff handler. Rejects empty paths, NUL bytes, leading slashes,
 * Windows drive prefixes, and any `..` traversal segment.
 */
export function validateStrictGuestRelPath(filePath: string): string {
  if (typeof filePath !== "string" || filePath.length === 0) {
    throw new Error("Invalid file path");
  }
  if (filePath.includes("\0")) {
    throw new Error("Invalid file path");
  }
  if (filePath.startsWith("/") || filePath.startsWith("\\") || /^[A-Za-z]:/.test(filePath)) {
    throw new Error("Invalid file path");
  }
  const normalized = filePath.replace(/\\/g, "/");
  for (const seg of normalized.split("/")) {
    if (seg === "..") {
      throw new Error("Invalid file path");
    }
  }
  return normalized;
}

export const NATIVE_SHARE_COOKIE = "omp_ui_guest";
export const NATIVE_SHARE_TOKEN_PREFIX = "ompui_gst_";
export const NATIVE_SHARE_MEMBER_COOKIE = "omp_ui_member";
export const NATIVE_SHARE_MEMBER_TOKEN_PREFIX = "ompui_mbr_";
export const NATIVE_SHARE_PATH_PREFIX = "/share/";
export const NATIVE_SHARE_PREVIEW_PATH = "/share/preview";
export const NATIVE_SHARE_REDEEM_PATH = "/share/redeem";
export const NATIVE_SHARE_INVITE_PATH_PREFIX = "/share/invite/";
export const NATIVE_SHARE_INVITE_PREVIEW_PATH = "/share/invite/preview";
export const NATIVE_SHARE_INVITE_BEGIN_PATH = "/share/invite/begin";
export const NATIVE_SHARE_INVITE_REDEEM_PATH = "/share/invite/redeem";
export const NATIVE_SHARE_INVITE_APPROVAL_PATH = "/share/invite/approval-status";
export const NATIVE_SHARE_SIGNIN_PATH = "/share/signin";
export const NATIVE_SHARE_SIGNIN_BEGIN_PATH = "/share/signin/begin";
export const NATIVE_SHARE_SIGNIN_FINISH_PATH = "/share/signin/finish";
export const MEMBER_INVITE_DEFAULT_TTL_MS = 15 * 60 * 1000;
export const MEMBER_INVITE_MAX_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const MEMBER_SESSION_COOKIE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
export const NATIVE_SHARE_DEFAULT_TTL_MS = 4 * 60 * 60 * 1000;
export const NATIVE_SHARE_MAX_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const NATIVE_SHARE_MAX_LINKS_PER_TAB = 16;
export const NATIVE_SHARE_LABEL_MAX = 64;
export const NATIVE_SHARE_MAX_USES_LIMIT = 1000;
export const NATIVE_SHARE_MAX_GUESTS_PER_TAB = 16;
/** Cap on retained guest records per tab, including disconnected ones. */
export const NATIVE_SHARE_MAX_RECORDS_PER_SHARE = 64;
/** Maximum concurrent WebSockets one redeemed guest token may hold open. */
export const NATIVE_SHARE_MAX_SOCKETS_PER_GUEST = 4;
export const NATIVE_SHARE_MIN_TTL_MS = 60 * 1000;
export const NATIVE_SHARE_DISPLAY_NAME_MAX = 48;

export const NATIVE_SHARE_TTL_CHOICES = [
  { label: "1h", ms: 60 * 60 * 1000 },
  { label: "4h", ms: 4 * 60 * 60 * 1000 },
  { label: "24h", ms: 24 * 60 * 60 * 1000 },
  { label: "7d", ms: 7 * 24 * 60 * 60 * 1000 },
  { label: "30d", ms: 30 * 24 * 60 * 60 * 1000 },
] as const;

export const MEMBER_INVITE_TTL_CHOICES = [
  { label: "15m", ms: 15 * 60 * 1000 },
  { label: "1h", ms: 60 * 60 * 1000 },
  { label: "4h", ms: 4 * 60 * 60 * 1000 },
  { label: "24h", ms: 24 * 60 * 60 * 1000 },
] as const;

export const MEMBER_ACCESS_TTL_CHOICES = [
  { label: "Never", ms: null },
  { label: "7d", ms: 7 * 24 * 60 * 60 * 1000 },
  { label: "30d", ms: 30 * 24 * 60 * 60 * 1000 },
  { label: "90d", ms: 90 * 24 * 60 * 60 * 1000 },
] as const;

export type GuestSessionLaunchFailureCode =
  | "forbidden"
  | "revoked"
  | "host_offline"
  | "limit_reached"
  | "ineligible"
  | "not_found"
  | "launch_failed";

export type GuestSessionLaunchResult =
  | { ok: true; tabId: string }
  | { ok: false; code: GuestSessionLaunchFailureCode; message: string };

export interface NativeShareCreateOptions {
  label?: string;
  /** Host-preconfigured display name bound to this one-time link. */
  guestDisplayName?: string;
  /** null or omitted = unlimited uses; integer 1..1000 caps redemptions. */
  maxUses?: number | null;
  /** Project-scoped links only: allow collaborators to start new sessions (off by default). */
  allowStartSession?: boolean;
  /** Project-scoped links only: allow collaborators to resume hibernated sessions (off by default). */
  allowResumeSession?: boolean;
  /** Project-scoped links only: owner-approved launch limits. */
  launchPolicy?: ShareProjectLaunchPolicy;
}

/** Identity a guest or member browser receives in `state:get` (never includes a token or secret). */
export interface NativeShareGuestView {
  guestId: string;
  /** Originating link id; may be null if that link was revoked with keep-guests or for members. */
  shareId: string | null;
  /** Defaults to "tab" for single-session shares; "project" for project-scoped invites; "member" for named members. */
  scopeKind?: NativeShareScopeKind;
  /** Distinguishes authenticated named members from temporary guest links. */
  principalKind?: SharePrincipalKind;
  /** Stable personId for named members. */
  personId?: string;
  /** Stable deviceId for named members. */
  deviceId?: string;
  /** Bound tabId for tab scope; "" (or initial live tabId) for project/member scope. */
  tabId: string;
  /** Safe display name of the shared project (NEVER a filesystem path). */
  projectName?: string;
  /** Server-issued opaque project handle for `scopeKind === "project"`. */
  projectHandle?: string;
  /** Safe display label of the owning host for `scopeKind === "project"`. */
  projectHostLabel?: string;
  /** Online/offline status of the owning host for `scopeKind === "project"`. */
  projectHostStatus?: "online" | "offline";
  /** Project-scoped links only: whether starting sessions is allowed. */
  allowStartSession?: boolean;
  /** Project-scoped links only: whether resuming hibernated sessions is allowed. */
  allowResumeSession?: boolean;
  role: NativeShareRole;
  displayName: string;
  hostLabel: string;
  /** Per-project and per-session effective access for `scopeKind === "member"`, aligned 1:1 with `BackendState.projects[]`. */
  memberAccess?: MemberEffectiveAccessView;
}

export interface NativeShareGuestSummary {
  guestId: string;
  /** Originating link id; may be null if that link was revoked with keep-guests. */
  shareId: string | null;
  tabId: string;
  role: NativeShareRole;
  displayName: string;
  connected: boolean;
  joinedAtMs: number;
  expiresAtMs: number;
  allowStartSession?: boolean;
  allowResumeSession?: boolean;
}

export interface NativeShareLinkSummary {
  shareId: string;
  tabId: string;
  role: NativeShareRole;
  label: string;
  /** Host-preconfigured display name bound to this one-time link. */
  guestDisplayName?: string;
  /** Non-null only for links created in the current process run; null after restart. */
  url: string | null;
  maxUses: number | null;
  usesCount: number;
  createdAtMs: number;
  expiresAtMs: number;
  allowStartSession?: boolean;
  allowResumeSession?: boolean;
  launchPolicy?: ShareProjectLaunchPolicy;
}

/** Per-tab aggregate published to the owner desktop renderer. */
export interface NativeShareTabSummary {
  tabId: string;
  links: NativeShareLinkSummary[];
  guests: NativeShareGuestSummary[];
}

/** Per-project aggregate published to the owner desktop renderer. */
export interface NativeShareProjectSummary {
  projectCwd: string;
  instanceId: string | null;
  projectName: string;
  links: NativeShareLinkSummary[];
  guests: NativeShareGuestSummary[];
}

export interface NativeShareCreateResult {
  link: NativeShareLinkSummary;
  /** Always non-null on creation so the dialog can copy and render a QR immediately. */
  url: string;
}

/** Host-side inventory of retained shared work and active access records. */
export interface NativeShareInventory {
  canvases: number;
  documents: number;
  publications: number;
  usableLinks: number;
  temporaryGuests: number;
  activeMembers: number;
  unsaved: number;
  revision: string;
}

export interface NativeSharePresenceEntry {
  guestId: string;
  displayName: string;
  role: NativeShareRole;
  principalKind?: SharePrincipalKind;
  personId?: string;
}

/** Guest or member identity resolved from the HttpOnly cookie on each WS upgrade. */
export interface NativeShareGuestAuth extends NativeShareGuestView {
  kind: "guest";
  credentialDigest: string;
  /** Server-only opaque scope key (`${instanceId ?? "local"}\0${projectCwd}`); stripped by toGuestView(). */
  projectKey?: string;
  /** Server-only O(1) member grant snapshot; stripped by toGuestView(). */
  memberScope?: MemberServerGrantSnapshot;
  /** Server-only owner launch policy for project-scoped links; stripped by toGuestView(). */
  launchPolicy?: ShareProjectLaunchPolicy;
  /** Monotonic auth revision for cache invalidation on live permission changes. */
  authVersion?: number;
}

/** Auth object handed to `authorizeGuestChannelTable` by @omp-ui/server. */
export interface GuestAuthSource {
  getAuth(): NativeShareGuestAuth | null;
}

export interface GuestSessionInfo {
  live: boolean;
  owned: boolean;
  /** True for local host sessions OR sessions on a joined remote Fleet instance. */
  local: boolean;
  /** Non-null when hosted on a joined remote Fleet instance. */
  remoteInstanceId?: string | null;
  /** Opaque internal project key (`${instanceId ?? "local"}\0${projectCwd}`); never sent to guests. */
  projectKey?: string;
  /** True when approvalMode is null or "yolo" (blocks participant writes under ADR-0038). */
  needsWriteApprovalPin?: boolean;
  private: boolean;
  chat: boolean;
  mode: string;
}

/** Read-only view of one shared session's eligibility, used by the gate. */
export interface GuestSessionResolver {
  (tabId: string): GuestSessionInfo | null;
}

/** Request channels a guest may invoke on their own bound tab (verified against CH). */
export const GUEST_READ_CHANNELS: ReadonlySet<string> = new Set([
  "plan:read",
  "native-share:getChat",
  "native-share:getReview",
  "native-share:getQueueOwners",
  "native-share:diff",
  "native-share:diffStat",
  "native-share:diffFileLines",
  "native-share:readFile",
  "native-share:readFileBytes",
  "native-share:checkFiles",
  "native-share:listFiles",
  "shared-doc:list",
  "shared-doc:open",
  "shared-doc:sync",
  "shared-artifact:list",
  "shared-artifact:open",
  "shared-artifact:sync",
  "shared-artifact:subscribe",
  "shared-sketch:list",
  "shared-sketch:open",
  "shared-sketch:base",
  "shared-sketch:agentAccess",
]);

/** Request channels for mutating a shared artifact (requires edit_shared_content + interact grant). */
export const GUEST_SHARED_ARTIFACT_MUTATE_CHANNELS: ReadonlySet<string> = new Set([
  "shared-artifact:patchState",
]);

/** Request channels only a participant guest may invoke on their own bound tab (verified against CH). */
export const GUEST_PARTICIPANT_REQUEST_CHANNELS: ReadonlySet<string> = new Set([
  "native-share:sendChat",
  "native-share:editReview",
  "native-share:uploadAttachment",
  "native-share:abort",
  "shared-doc:apply",
  "shared-doc:undo",
  "shared-doc:sendToAgent",
  "shared-sketch:edit",
]);

/** Request channels for collaborator session start/resume (gated by start_session / resume_session). */
export const GUEST_SESSION_LIFECYCLE_CHANNELS: ReadonlySet<string> = new Set([
  "native-share:startSession",
  "native-share:resumeSession",
]);

/** Fire-and-forget notifies a guest may invoke on their own bound tab (verified against CH). */
export const GUEST_CONTROL_NOTIFIES: ReadonlySet<string> = new Set([
  "tab:viewed",
  "browser-pane:subscribe",
  "shared-doc:presence",
  "shared-doc:clearPresence",
  "shared-sketch:pointer",
]);

/** Server→client events a guest may receive (verified against CH). */
export const GUEST_ALLOWED_EVENTS: ReadonlySet<string> = new Set([
  "state:changed",
  "rpc:frame",
  "worktree:setupState",
  "browser-pane:state",
  "browser-pane:frame",
  "native-share:presence",
  "native-share:chat",
  "native-share:reviewChanged",
  "native-share:chatDelivered",
  "native-share:queueOwners",
  "native-share:diffChanged",
  "native-share:restoredDrafts",
  "shared-doc:changed",
  "shared-doc:presenceChanged",
  "shared-doc:grantsChanged",
  "shared-doc:revoked",
  "shared-artifact:changed",
  "shared-artifact:grantsChanged",
  "shared-artifact:revoked",
  "shared-sketch:edited",
  "shared-sketch:listChanged",
  "shared-sketch:pointerMoved",
  "shared-sketch:save",
  "shared-sketch:agentAccessChanged",
  "shared-sketch:openRequested",
]);

export const REVIEW_PROSE = "Please address the selected review feedback.";

/** Pure predicate for the document-scoped channel family. */
export function isSharedDocChannel(channel: string): boolean {
  return channel.startsWith("shared-doc:") && (
    GUEST_READ_CHANNELS.has(channel) ||
    GUEST_PARTICIPANT_REQUEST_CHANNELS.has(channel) ||
    channel === "shared-doc:presence" ||
    channel === "shared-doc:clearPresence"
  );
}

/** One caller's live, opaque shared-document grants for a tab (no bytes, no paths). */
export interface SharedDocGrantResolver {
  (auth: NativeShareGuestAuth, tabId: string): readonly SharedDocGrant[];
}

/** Whether `auth` holds the required live grant on `docId` for `tabId`. */
export function guestHasSharedDocGrant(
  auth: NativeShareGuestAuth,
  tabId: string,
  docId: unknown,
  action: "read" | "edit",
  resolveGrants?: SharedDocGrantResolver,
): boolean {
  if (!isSharedDocId(docId) || resolveGrants === undefined) return false;
  const grants = resolveGrants(auth, tabId);
  return grants.some(
    (grant) => grant.docId === docId && grant.tabId === tabId &&
      (action === "read" || grant.access === "edit"),
  );
}

/** Pure predicate for the shared-artifact guest channel family. */
export function isSharedArtifactChannel(channel: string): boolean {
  return (
    channel.startsWith("shared-artifact:") &&
    (GUEST_READ_CHANNELS.has(channel) || GUEST_SHARED_ARTIFACT_MUTATE_CHANNELS.has(channel))
  );
}

/** One caller's live, opaque shared-artifact grants for a tab (no code, state, or library IDs). */
export interface SharedArtifactGrantResolver {
  (auth: NativeShareGuestAuth, tabId: string): readonly SharedArtifactGrant[];
}

/** Whether `auth` holds the required live grant on `shareArtifactId` for `tabId`. */
export function guestHasSharedArtifactGrant(
  auth: NativeShareGuestAuth,
  tabId: string,
  shareArtifactId: unknown,
  action: "view" | "interact",
  resolveGrants?: SharedArtifactGrantResolver,
): boolean {
  if (!isSharedArtifactId(shareArtifactId) || resolveGrants === undefined) return false;
  const grants = resolveGrants(auth, tabId);
  return grants.some(
    (grant) =>
      grant.shareArtifactId === shareArtifactId &&
      grant.tabId === tabId &&
      (action === "view" || (grant.access === "interact" && grant.interactiveSupported)),
  );
}

/** Validates a shared-document selection for the fixed explicit-send prose. */
export function isSharedDocSendSelection(value: unknown): value is SharedDocSendSelection {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const raw = value as Record<string, unknown>;
  return (
    isSharedDocId(raw.docId) &&
    isDocEpoch(raw.epoch) &&
    typeof raw.revision === "number" && Number.isSafeInteger(raw.revision) && raw.revision >= 0 &&
    isSharedDocHash(raw.hash) &&
    typeof raw.from === "number" && Number.isSafeInteger(raw.from) && raw.from >= 0 && raw.from <= SHARED_DOC_TEXT_MAX &&
    typeof raw.to === "number" && Number.isSafeInteger(raw.to) && raw.to >= raw.from && raw.to <= SHARED_DOC_TEXT_MAX &&
    isSharedDocHash(raw.quoteHash) &&
    (raw.note === undefined || (typeof raw.note === "string" && raw.note.length <= SHARED_DOC_NOTE_MAX)) &&
    Object.keys(raw).every((k) => ["docId", "epoch", "revision", "hash", "from", "to", "quoteHash", "note"].includes(k))
  );
}

export function isReviewId(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
}

export function isReviewHash(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

export function isReviewSelection(value: unknown): value is ReviewSelection {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const { epoch, messageIds, previewHash } = value as Record<string, unknown>;
  if (Object.keys(value).length !== 3 || !isReviewId(epoch) || !isReviewHash(previewHash) ||
      !Array.isArray(messageIds) || messageIds.length < 1 || messageIds.length > 50) return false;
  const ids = new Set<string>();
  for (const id of messageIds) {
    if (!isReviewId(id) || ids.has(id)) return false;
    ids.add(id);
  }
  return true;
}

/** Read-only RPC query command types both viewers and participants may send for transcript boot. */
export const GUEST_READ_RPC_TYPES: ReadonlySet<string> = new Set([
  "get_state",
  "get_messages",
  "get_available_models",
  "get_available_commands",
  "get_session_stats",
  "get_subagents",
  "get_subagent_messages",
]);

/** Mutating RPC command types a participant may send; everything else is owner-only. */
export const GUEST_PARTICIPANT_RPC_TYPES: ReadonlySet<string> = new Set([
  "prompt",
  "follow_up",
  "steer",
  "abort",
  "abort_and_prompt",
  "remove_queued_message",
  "promote_queued_message",
]);

/** Alias kept for participant write-command checks. */
export const GUEST_ALLOWED_RPC_TYPES: ReadonlySet<string> = GUEST_PARTICIPANT_RPC_TYPES;

/** Incoming WebSocket frame byte cap for guest connections (8 MiB — fits one 5 MiB base64 upload + JSON overhead). */
export const GUEST_MAX_FRAME_BYTES = 8 * 1024 * 1024;

/** Maximum message string length a participant may submit in one RPC command. */
export const GUEST_MAX_MESSAGE_CHARS = 256 * 1024;

export const NATIVE_SHARE_MAX_CHAT_MESSAGES = 200;
export const NATIVE_SHARE_MAX_CHAT_CHARS = 16 * 1024;
export const NATIVE_SHARE_DIGEST_MAX_MESSAGES = 25;
export const NATIVE_SHARE_DIGEST_MAX_CHARS = 8 * 1024;

export const GUEST_MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
export const GUEST_MAX_ATTACHMENTS_PER_PROMPT = 4;
export const GUEST_MAX_SESSION_UPLOAD_BYTES = 50 * 1024 * 1024;
export const GUEST_MAX_SESSION_UPLOAD_COUNT = 64;

export const GUEST_ALLOWED_IMAGE_MIMES: ReadonlySet<string> = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);

export const GUEST_ALLOWED_FILE_MIMES: ReadonlySet<string> = new Set([
  "application/pdf",
  "text/plain",
  "text/markdown",
  "text/csv",
  "application/json",
  "application/xml",
  "text/xml",
  "text/yaml",
  "application/x-yaml",
]);

export const GUEST_UPLOAD_ID_RE = /^gst_upl_[A-Za-z0-9_-]{8,64}$/;

export interface NativeShareChatMessage {
  id: string;
  tabId: string;
  senderKind: "host" | "guest";
  senderPrincipalKind?: SharePrincipalKind;
  senderId: string;
  senderName: string;
  text: string;
  timestamp: number;
  deliveredToAgent: boolean;
}

export interface QueueEntryOwner {
  senderKind: "host" | "guest";
  senderPrincipalKind?: SharePrincipalKind;
  senderId: string;
  senderName: string;
}

export interface NativeShareQueueOwners {
  steering: QueueEntryOwner[];
  followUp: QueueEntryOwner[];
}

export interface NativeShareRestoredEntry {
  text: string;
  images: Array<{ type: "image"; data: string; mimeType: string }>;
}

export interface NativeShareRestoredDrafts {
  steering: NativeShareRestoredEntry[];
  followUp: NativeShareRestoredEntry[];
  imagesDropped: boolean;
  truncated: boolean;
}

export interface GuestBranchDiff {
  isRepo: boolean;
  branch: string | null;
  baseRef: string | null;
  mergeBase: string | null;
  diff: string;
  untracked: Array<{ path: string; text: string; binary: boolean }>;
}

export interface GuestBranchDiffStat {
  isRepo: boolean;
  added: number;
  removed: number;
  uncommittedFiles: number;
}

export interface GuestUploadRequest {
  kind: "image" | "file";
  name: string;
  mimeType: string;
  dataBase64: string;
}

export interface GuestUploadHandle {
  uploadId: string;
  kind: "image" | "file";
  name: string;
  mimeType: string;
  size: number;
}

const GUEST_RPC_ID_MAX = 128;

/** Strips `credentialDigest`, `kind`, `projectKey`, `memberScope`, `launchPolicy`, and `authVersion` before returning guest identity to a browser. */
export function toGuestView(auth: NativeShareGuestAuth): NativeShareGuestView {
  return {
    guestId: auth.guestId,
    shareId: auth.shareId,
    scopeKind: auth.scopeKind ?? "tab",
    ...(auth.principalKind !== undefined ? { principalKind: auth.principalKind } : {}),
    ...(auth.personId !== undefined ? { personId: auth.personId } : {}),
    ...(auth.deviceId !== undefined ? { deviceId: auth.deviceId } : {}),
    tabId: auth.tabId,
    ...(auth.projectName !== undefined ? { projectName: auth.projectName } : {}),
    ...(auth.projectHandle !== undefined ? { projectHandle: auth.projectHandle } : {}),
    ...(auth.projectHostLabel !== undefined ? { projectHostLabel: auth.projectHostLabel } : {}),
    ...(auth.projectHostStatus !== undefined ? { projectHostStatus: auth.projectHostStatus } : {}),
    ...(auth.allowStartSession === true ? { allowStartSession: true } : {}),
    ...(auth.allowResumeSession === true ? { allowResumeSession: true } : {}),
    role: auth.role,
    displayName: auth.displayName,
    hostLabel: auth.hostLabel,
    ...(auth.memberAccess !== undefined ? { memberAccess: auth.memberAccess } : {}),
  };
}

/** Validates `displayName` for redemption: trimmed, 1..48 chars, no control chars. */
export function parseGuestDisplayName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > NATIVE_SHARE_DISPLAY_NAME_MAX) return null;
  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return null;
  }
  return trimmed;
}

/** Validates an optional share link label: trimmed, 0..64 chars, no ASCII control chars. */
export function parseShareLabel(value: unknown): string | null {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length > NATIVE_SHARE_LABEL_MAX) return null;
  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return null;
  }
  return trimmed;
}

/** Validates an optional use cap: null/undefined (unlimited) or integer in 1..NATIVE_SHARE_MAX_USES_LIMIT. */
export function parseShareMaxUses(value: unknown): number | null | "invalid" {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isInteger(value)) return "invalid";
  if (value < 1 || value > NATIVE_SHARE_MAX_USES_LIMIT) return "invalid";
  return value;
}

/**
 * Peels a leading `[From <displayName>]\n` (guest) or `[Member <displayName>]\n` (member)
 * attribution prefix injected by `sanitizeGuestRpcCommand`. Returns `{ sender: null, text }`
 * when the text does not begin with a canonical attribution line followed by non-empty body text.
 */
export function splitGuestPromptPrefix(text: string): {
  sender: string | null;
  principalKind?: SharePrincipalKind;
  text: string;
} {
  let prefixLen: number;
  let principalKind: SharePrincipalKind;
  if (text.startsWith("[From ")) {
    prefixLen = 6;
    principalKind = "guest";
  } else if (text.startsWith("[Member ")) {
    prefixLen = 8;
    principalKind = "member";
  } else {
    return { sender: null, text };
  }
  const nl = text.indexOf("\n");
  if (nl === -1 || text.charCodeAt(nl - 1) !== 0x5d) {
    return { sender: null, text };
  }
  const rawName = text.slice(prefixLen, nl - 1);
  const parsed = parseGuestDisplayName(rawName);
  if (parsed === null || parsed !== rawName) return { sender: null, text };
  const body = text.slice(nl + 1);
  if (body.trim().length === 0) return { sender: null, text };
  return { sender: parsed, principalKind, text: body };
}

/** Internal omp-ui extension bridge slash commands — owner-only, never valid guest prompts. */
const GUEST_FORBIDDEN_BRIDGE_COMMAND_RE = /^\/omp-ui-[a-z0-9-]+(?:\s|$)/i;

/**
 * Validates and rebuilds a guest `rpc:send` payload from a strict allowlist.
 * Returns `null` when the command is forbidden for `role` or malformed.
 * Strips all unallowlisted properties (e.g., images, extra flags) and prefixes
 * participant prompt-bearing messages with `[From <displayName>]\n` when supplied.
 */
export function sanitizeGuestRpcCommand(
  cmd: unknown,
  role: NativeShareRole,
  displayName?: string,
  principalKind?: SharePrincipalKind,
): Record<string, unknown> | null {
  if (typeof cmd !== "object" || cmd === null || Array.isArray(cmd)) return null;
  const raw = cmd as Record<string, unknown>;
  const type = raw.type;
  if (typeof type !== "string") return null;

  let id: string | undefined;
  if (raw.id !== undefined) {
    if (typeof raw.id !== "string" || raw.id.length === 0 || raw.id.length > GUEST_RPC_ID_MAX) {
      return null;
    }
    id = raw.id;
  }

  // Both admission passes must preserve the selector. Attribution belongs on the
  // reconstructed body, never the fixed prose, which cannot be sent by itself.
  if ("reviewSelection" in raw) {
    if (role !== "participant" || type !== "prompt" || raw.message !== REVIEW_PROSE ||
        (raw.streamingBehavior !== undefined && raw.streamingBehavior !== "followUp") ||
        !isReviewSelection(raw.reviewSelection) ||
        Object.keys(raw).some(key => !["type", "id", "message", "streamingBehavior", "reviewSelection"].includes(key))) {
      return null;
    }
    return {
      type, ...(id === undefined ? {} : { id }), message: REVIEW_PROSE,
      streamingBehavior: "followUp", reviewSelection: raw.reviewSelection,
    };
  }

  if ("sharedDocSelection" in raw) {
    if (role !== "participant" || type !== "prompt" || raw.message !== DOC_PROSE ||
        (raw.streamingBehavior !== undefined && raw.streamingBehavior !== "followUp") ||
        !isSharedDocSendSelection(raw.sharedDocSelection) ||
        Object.keys(raw).some(key => !["type", "id", "message", "streamingBehavior", "sharedDocSelection"].includes(key))) {
      return null;
    }
    return {
      type, ...(id === undefined ? {} : { id }), message: DOC_PROSE,
      streamingBehavior: "followUp", sharedDocSelection: raw.sharedDocSelection,
    };
  }

  if (GUEST_READ_RPC_TYPES.has(type)) {
    if (type === "get_subagent_messages") {
      if (typeof raw.subagentId !== "string" || raw.subagentId.length === 0 || raw.subagentId.length > 128) {
        return null;
      }
      for (let i = 0; i < raw.subagentId.length; i++) {
        const code = raw.subagentId.charCodeAt(i);
        if (code < 0x20 || code === 0x7f) return null;
      }
      return id !== undefined
        ? { type, id, subagentId: raw.subagentId }
        : { type, subagentId: raw.subagentId };
    }
    return id !== undefined ? { type, id } : { type };
  }

  if (role !== "participant") return null;

  if (type === "abort") {
    return id !== undefined ? { type, id } : { type };
  }

  if (type === "remove_queued_message") {
    if (typeof raw.message !== "string" || raw.message.length === 0 || raw.message.length > GUEST_MAX_MESSAGE_CHARS) {
      return null;
    }
    if (raw.queue !== "steering" && raw.queue !== "followUp") return null;
    return id !== undefined
      ? { type, id, message: raw.message, queue: raw.queue }
      : { type, message: raw.message, queue: raw.queue };
  }

  if (type === "promote_queued_message") {
    if (typeof raw.message !== "string" || raw.message.length === 0 || raw.message.length > GUEST_MAX_MESSAGE_CHARS) {
      return null;
    }
    return id !== undefined
      ? { type, id, message: raw.message }
      : { type, message: raw.message };
  }

  if (
    type === "prompt" ||
    type === "follow_up" ||
    type === "steer" ||
    type === "abort_and_prompt"
  ) {
    if (typeof raw.message !== "string") return null;
    if (raw.message.length > GUEST_MAX_MESSAGE_CHARS) return null;

    let guestAttachmentIds: string[] | undefined;
    if (raw.guestAttachmentIds !== undefined) {
      if (
        !Array.isArray(raw.guestAttachmentIds) ||
        raw.guestAttachmentIds.length === 0 ||
        raw.guestAttachmentIds.length > GUEST_MAX_ATTACHMENTS_PER_PROMPT
      ) {
        return null;
      }
      const validated: string[] = [];
      for (const item of raw.guestAttachmentIds) {
        if (typeof item !== "string" || !GUEST_UPLOAD_ID_RE.test(item)) return null;
        validated.push(item);
      }
      guestAttachmentIds = validated;
    }

    const hasText = raw.message.trim().length > 0;
    if (!hasText && (!guestAttachmentIds || guestAttachmentIds.length === 0)) {
      return null;
    }
    if (hasText && GUEST_FORBIDDEN_BRIDGE_COMMAND_RE.test(raw.message.trimStart())) {
      return null;
    }
    const prefixTag = principalKind === "member" ? "Member" : "From";
    const prefix = displayName ? `[${prefixTag} ${displayName}]\n` : "";
    const message =
      prefix !== "" && !raw.message.startsWith(prefix)
        ? `${prefix}${raw.message}`
        : raw.message;
    const out: Record<string, unknown> = id !== undefined ? { type, id, message } : { type, message };
    if (type === "prompt" && (raw.streamingBehavior === "steer" || raw.streamingBehavior === "followUp")) {
      out.streamingBehavior = raw.streamingBehavior;
    }
    if (guestAttachmentIds !== undefined) {
      out.guestAttachmentIds = guestAttachmentIds;
    }
    return out;
  }

  return null;
}

/**
 * Formats up to the latest `NATIVE_SHARE_DIGEST_MAX_MESSAGES` unread human chat
 * messages capped at `NATIVE_SHARE_DIGEST_MAX_CHARS` as `<chat>\n[Sender]: text\n</chat>`.
 * Escapes any literal `</chat>` inside message bodies as `<\/chat>`.
 */
export function formatChatDigest(messages: readonly NativeShareChatMessage[]): string {
  if (messages.length === 0) return "";
  const escapedLines = messages.map((m) => {
    const safeText = m.text.replace(/<\/chat>/gi, "<\\/chat>");
    return `[${m.senderName}]: ${safeText}`;
  });
  const total = escapedLines.length;
  const startIdx = Math.max(0, total - NATIVE_SHARE_DIGEST_MAX_MESSAGES);
  let omitted = startIdx;
  const kept: string[] = [];
  let charBudget = NATIVE_SHARE_DIGEST_MAX_CHARS - "<chat>\n\n</chat>".length;

  for (let i = total - 1; i >= startIdx; i--) {
    const line = escapedLines[i]!;
    const cost = line.length + (kept.length > 0 ? 1 : 0);
    if (kept.length > 0 && cost > charBudget) {
      omitted += i - startIdx + 1;
      break;
    }
    if (kept.length === 0 && line.length > charBudget) {
      kept.push(line.slice(0, Math.max(1, charBudget - 1)) + "…");
      omitted += i - startIdx;
      break;
    }
    kept.push(line);
    charBudget -= cost;
  }
  kept.reverse();
  const header = omitted > 0 ? `… ${omitted} earlier chat message${omitted === 1 ? "" : "s"} omitted\n` : "";
  return `<chat>\n${header}${kept.join("\n")}\n</chat>`;
}

/**
 * Peels a proven leading `<chat>\n…\n</chat>(?:\n\n|$)` block from user prompt text.
 */
export function splitChatDigestContext(text: string): {
  digest: string | null;
  messageCount: number;
  text: string;
} {
  if (!text.startsWith("<chat>\n")) {
    return { digest: null, messageCount: 0, text };
  }
  const closeIdx = text.indexOf("\n</chat>");
  if (closeIdx === -1) {
    return { digest: null, messageCount: 0, text };
  }
  const afterClose = closeIdx + "\n</chat>".length;
  const next = text.slice(afterClose);
  if (next !== "" && !next.startsWith("\n\n") && !next.startsWith("\n")) {
    return { digest: null, messageCount: 0, text };
  }
  const body = text.slice("<chat>\n".length, closeIdx);
  const lines = body.split("\n").filter((l) => l.startsWith("[") && l.includes("]: "));
  const rest = next.startsWith("\n\n") ? next.slice(2) : next.startsWith("\n") ? next.slice(1) : "";
  return {
    digest: body,
    messageCount: Math.max(1, lines.length),
    text: rest,
  };
}

const AGENT_MENTION_RE = /(?:^|[\s([{<"'`])@omp(?=$|[\s)\]}>.,;:!?"'`])/i;
const LEADING_AGENT_MENTION_RE = /^\s*@omp(?:\s+|[,:]\s*)/i;

/** True when `text` contains a boundary-preceded `@omp` mention (case-insensitive). */
export function hasAgentMention(text: string): boolean {
  return AGENT_MENTION_RE.test(text);
}

/** Strips a leading `@omp ` mention when routing a People-mode draft to the agent. */
export function stripLeadingAgentMention(text: string): string {
  const stripped = text.replace(LEADING_AGENT_MENTION_RE, "");
  return stripped.trim().length > 0 ? stripped : text;
}

const ROUTING_SUFFIX_RE = /\[omp-ui attachment routing:[^\]]*\]/g;
const DOC_PATH_ATTR_RE = /(<document\b[^>]*?\bpath=")([^"]+)(")/g;
const ATTACHED_DOCS_BLOCK_RE = /(<attached documents>\r?\n)([\s\S]*?)(\r?\n<\/attached documents>|$)/g;
const GUEST_UPLOAD_BASENAME_RE = /^(gst_upl_[A-Za-z0-9_-]{8,64})(?:\.[A-Za-z0-9]+)?$/;

function basenameOfPath(p: string): string {
  const idx = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  return idx >= 0 ? p.slice(idx + 1) : p;
}

function redactUploadTarget(rawPath: string): string {
  const base = basenameOfPath(rawPath.trim());
  const m = GUEST_UPLOAD_BASENAME_RE.exec(base);
  return m ? `upload://${m[1]!}` : `upload://${base}`;
}

function redactAttachedDocumentsBlock(text: string): string {
  return text.replace(
    ATTACHED_DOCS_BLOCK_RE,
    (_m, open: string, body: string, close: string) => {
      const redactedLines = body.split("\n").map((line) => {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("<document ")) return line;
        const sep = line.lastIndexOf(": ");
        if (sep <= 0) return line;
        const name = line.slice(0, sep);
        const rawPath = line.slice(sep + 2);
        if (!rawPath.trim()) return line;
        return `${name}: ${redactUploadTarget(rawPath)}`;
      });
      return `${open}${redactedLines.join("\n")}${close}`;
    },
  );
}

/** Redacts host absolute paths inside attachment routing hints and `<attached documents>` blocks. */
export function redactGuestAttachmentPaths(text: string): string {
  let out = text;
  if (out.includes("[omp-ui attachment routing:")) {
    out = out.replace(ROUTING_SUFFIX_RE, "[omp-ui attachment routing: upload://redacted]");
  }
  if (out.includes("<attached documents>")) {
    out = redactAttachedDocumentsBlock(out);
  }
  if (out.includes("<document ")) {
    out = out.replace(DOC_PATH_ATTR_RE, (_m, pre: string, absPath: string, post: string) => {
      return `${pre}${redactUploadTarget(absPath)}${post}`;
    });
  }
  return out;
}

const SHARE_UPLOAD_PATH_RE = /(?:[A-Za-z]:)?[^\s"'`<>]*[/\\]omp-ui-share-uploads(?:-[A-Za-z0-9_-]+)?[/\\][^\s"'`<>]+/g;

function redactGuestStringsDeep(value: unknown, depth = 0): unknown {
  if (depth > 8) return value;
  if (typeof value === "string") {
    let out = redactGuestAttachmentPaths(value);
    if (out.includes("omp-ui-share-uploads")) {
      out = out.replace(SHARE_UPLOAD_PATH_RE, (m) => redactUploadTarget(m));
    }
    return out;
  }
  if (Array.isArray(value)) {
    let changed = false;
    const next = value.map((item) => {
      const r = redactGuestStringsDeep(item, depth + 1);
      if (r !== item) changed = true;
      return r;
    });
    return changed ? next : value;
  }
  if (value && typeof value === "object") {
    const rec = value as Record<string, unknown>;
    let changed = false;
    const next: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rec)) {
      const r = redactGuestStringsDeep(v, depth + 1);
      if (r !== v) changed = true;
      next[k] = r;
    }
    return changed ? next : value;
  }
  return value;
}

function redactMessageContent(content: unknown): unknown {
  if (typeof content === "string") {
    return redactGuestStringsDeep(content);
  }
  if (!Array.isArray(content)) return content;
  let changed = false;
  const next = content.map((block) => {
    if (!block || typeof block !== "object") return block;
    const rec = block as Record<string, unknown>;
    if (rec.type === "text" && typeof rec.text === "string") {
      const redacted = redactGuestStringsDeep(rec.text);
      if (redacted !== rec.text) {
        changed = true;
        return { ...rec, text: redacted };
      }
    } else if (rec.type === "tool_use" || rec.type === "toolCall") {
      if (typeof rec.name === "string" && isSoloCanvasToolName(rec.name)) {
        changed = true;
        return {
          ...rec,
          ...(rec.input !== undefined ? { input: {} } : {}),
          ...(rec.arguments !== undefined ? { arguments: {} } : {}),
        };
      }
      const nextInput = redactGuestStringsDeep(rec.input);
      const nextArgs = redactGuestStringsDeep(rec.arguments);
      if (nextInput !== rec.input || nextArgs !== rec.arguments) {
        changed = true;
        return {
          ...rec,
          ...(rec.input !== undefined ? { input: nextInput } : {}),
          ...(rec.arguments !== undefined ? { arguments: nextArgs } : {}),
        };
      }
    } else if (rec.type === "image") {
      if ("original" in rec) {
        changed = true;
        const { original: _omitted, ...rest } = rec;
        return rest;
      }
    } else if (rec.type === "tool_result") {
      const nextSub = Array.isArray(rec.content)
        ? redactMessageContent(rec.content)
        : redactGuestStringsDeep(rec.content);
      if (nextSub !== rec.content) {
        changed = true;
        return { ...rec, content: nextSub };
      }
    }
    return block;
  });
  return changed ? next : content;
}

function stripMediaPathsFromDetails(details: unknown): unknown {
  if (!details || typeof details !== "object" || Array.isArray(details)) return details;
  const d = details as Record<string, unknown>;
  if (!("mediaPaths" in d)) return details;
  const { mediaPaths: _omitted, ...rest } = d;
  return rest;
}

const SOLO_CANVAS_REDACTED_TEXT = "You + agent canvas";

function redactMessageObject(msg: unknown): unknown {
  if (!msg || typeof msg !== "object" || Array.isArray(msg)) return msg;
  if ("providerPayload" in msg) {
    // OMP's raw provider copy repeats everything redacted below, and no client reads it.
    const { providerPayload: _raw, ...shown } = msg;
    return redactMessageObject(shown);
  }
  const rec = msg as Record<string, unknown>;
  if (rec.role === "toolResult" && typeof rec.toolName === "string" && isSoloCanvasToolName(rec.toolName)) {
    const out: Record<string, unknown> = {
      ...rec,
      content: [{ type: "text", text: SOLO_CANVAS_REDACTED_TEXT }],
    };
    delete out.details;
    return out;
  }
  const nextContent = redactMessageContent(rec.content);
  const nextDetails =
    rec.role === "toolResult" ? stripMediaPathsFromDetails(rec.details) : rec.details;
  if (nextContent === rec.content && nextDetails === rec.details) return msg;
  return {
    ...rec,
    ...(nextContent !== rec.content ? { content: nextContent } : {}),
    ...(nextDetails !== rec.details ? { details: nextDetails } : {}),
  };
}

/**
 * Transient per-source-tab correlation for suppressing streaming solo-canvas
 * tool execution and argument-delta frames before iterating guest sockets.
 */
export class GuestRpcRedactionTracker {
  readonly #soloToolCallIds = new Set<string>();
  readonly #soloContentIndices = new Set<number>();

  reset(): void {
    this.#soloToolCallIds.clear();
    this.#soloContentIndices.clear();
  }

  hasToolCallId(id: string): boolean {
    return this.#soloToolCallIds.has(id);
  }

  hasContentIndex(index: number): boolean {
    return this.#soloContentIndices.has(index);
  }

  observe(frame: unknown): void {
    if (!frame || typeof frame !== "object" || Array.isArray(frame)) return;
    const rec = frame as Record<string, unknown>;
    const type = rec.type;
    if (
      type === "turn_start" ||
      type === "turn_end" ||
      type === "agent_start" ||
      type === "agent_end" ||
      type === "session_switch" ||
      (type === "response" && rec.command === "switch_session")
    ) {
      this.reset();
      return;
    }
    if (type === "message_start" || type === "message_end") {
      this.#soloContentIndices.clear();
      return;
    }
    if (type === "host_tool_call") {
      if (typeof rec.name === "string" && isSoloCanvasToolName(rec.name) && typeof rec.id === "string") {
        this.#soloToolCallIds.add(rec.id);
      }
      return;
    }
    if (type === "tool_execution_start" || type === "tool_execution_update" || type === "tool_execution_end") {
      if (typeof rec.toolName === "string" && isSoloCanvasToolName(rec.toolName) && typeof rec.toolCallId === "string") {
        this.#soloToolCallIds.add(rec.toolCallId);
      }
      return;
    }
    if (type === "message_update" && rec.assistantMessageEvent && typeof rec.assistantMessageEvent === "object") {
      const ev = rec.assistantMessageEvent as Record<string, unknown>;
      const idx = typeof ev.contentIndex === "number" ? ev.contentIndex : null;
      if (ev.toolCall && typeof ev.toolCall === "object") {
        const tc = ev.toolCall as Record<string, unknown>;
        if (typeof tc.name === "string" && isSoloCanvasToolName(tc.name)) {
          if (typeof tc.id === "string") this.#soloToolCallIds.add(tc.id);
          if (idx !== null) this.#soloContentIndices.add(idx);
        }
      }
      if (ev.partial && typeof ev.partial === "object") {
        const partial = ev.partial as Record<string, unknown>;
        if (Array.isArray(partial.content) && idx !== null) {
          const block = partial.content[idx];
          if (block && typeof block === "object") {
            const b = block as Record<string, unknown>;
            if (typeof b.name === "string" && isSoloCanvasToolName(b.name)) {
              this.#soloContentIndices.add(idx);
              if (typeof b.id === "string") this.#soloToolCallIds.add(b.id);
            }
          }
        }
      }
    }
  }
}

/**
 * Projects an outbound `rpc:frame` for one guest recipient.
 * Returns `null` when the frame must NOT be delivered to `recipientGuestId`,
 * or the (possibly redacted) frame to send.
 */
export function projectGuestRpcFrame(
  frame: unknown,
  recipientGuestId: string,
  rpcRequestOwner: (id: string) => string | null,
  tracker?: GuestRpcRedactionTracker,
): unknown | null {
  if (!frame || typeof frame !== "object" || Array.isArray(frame)) return frame;
  const rec = frame as Record<string, unknown>;
  const type = rec.type;

  // Suppress raw host tool frames for solo canvas tools.
  if (type === "host_tool_call") {
    if (typeof rec.name === "string" && isSoloCanvasToolName(rec.name)) return null;
    return frame;
  }
  if (type === "host_tool_cancel" || type === "host_tool_result") {
    if (typeof rec.id === "string" && tracker?.hasToolCallId(rec.id)) return null;
    return frame;
  }

  // Suppress tool execution frames for solo canvas tools.
  if (type === "tool_execution_start" || type === "tool_execution_update" || type === "tool_execution_end") {
    const isSoloName = typeof rec.toolName === "string" && isSoloCanvasToolName(rec.toolName);
    const isTracked = typeof rec.toolCallId === "string" && tracker?.hasToolCallId(rec.toolCallId) === true;
    if (isSoloName || isTracked) return null;
  }

  if (type === "message_update") {
    const ev =
      rec.assistantMessageEvent && typeof rec.assistantMessageEvent === "object"
        ? (rec.assistantMessageEvent as Record<string, unknown>)
        : null;
    if (ev) {
      const evType = ev.type;
      if (evType === "toolcall_start" || evType === "toolcall_delta" || evType === "toolcall_end") {
        const idx = typeof ev.contentIndex === "number" ? ev.contentIndex : null;
        const tc = ev.toolCall && typeof ev.toolCall === "object" ? (ev.toolCall as Record<string, unknown>) : null;
        const isSoloTc =
          (tc && typeof tc.name === "string" && isSoloCanvasToolName(tc.name)) ||
          (tc && typeof tc.id === "string" && tracker?.hasToolCallId(tc.id) === true) ||
          (idx !== null && tracker?.hasContentIndex(idx) === true);
        if (isSoloTc) return null;
      }
    }
    const nextMsg = rec.message !== undefined ? redactMessageObject(rec.message) : rec.message;
    const nextPartial = ev && ev.partial !== undefined ? redactMessageObject(ev.partial) : ev?.partial;
    if (nextMsg !== rec.message || (ev && nextPartial !== ev.partial)) {
      return {
        ...rec,
        ...(nextMsg !== rec.message ? { message: nextMsg } : {}),
        ...(ev && nextPartial !== ev.partial ? { assistantMessageEvent: { ...ev, partial: nextPartial } } : {}),
      };
    }
    return frame;
  }

  if (type === "extension_ui_request" && rec.method === "setStatus" && rec.statusKey === "omp-ui:side-thinking") {
    return null;
  }

  if (type === "subagent_event" && rec.event !== undefined) {
    const nextEvent = projectGuestRpcFrame(rec.event, recipientGuestId, rpcRequestOwner, tracker);
    if (nextEvent === null) return null;
    if (nextEvent !== rec.event) {
      return { ...rec, event: nextEvent };
    }
    return frame;
  }

  if (type === "response") {
    const command = rec.command;
    if (
      command === "abort_and_restore_queue" ||
      command === "get_entries" ||
      command === "get_messages_page" ||
      command === "get_local_files" ||
      command === "resolve_local_file" ||
      command === "get_forge_items" ||
      command === "set_paused" ||
      command === "set_sleep_prevention"
    ) {
      return null;
    }
    if (command === "remove_queued_message") {
      const id = typeof rec.id === "string" ? rec.id : null;
      if (id === null || rpcRequestOwner(id) !== recipientGuestId) {
        return null;
      }
      if (rec.data && typeof rec.data === "object" && !Array.isArray(rec.data)) {
        const data = rec.data as Record<string, unknown>;
        if (typeof data.text === "string") {
          const redacted = redactGuestAttachmentPaths(data.text);
          if (redacted !== data.text) {
            return { ...rec, data: { ...data, text: redacted } };
          }
        }
      }
      return frame;
    }
    if (command === "get_state" && rec.data && typeof rec.data === "object" && !Array.isArray(rec.data)) {
      const data = { ...(rec.data as Record<string, unknown>) };
      delete data.sessionFile;
      if (typeof data.sessionId === "string" && data.sessionId.length > 0) {
        data.sessionId = "shared";
      }
      if (data.queuedMessages && typeof data.queuedMessages === "object") {
        const q = data.queuedMessages as Record<string, unknown>;
        data.queuedMessages = {
          ...q,
          steering: Array.isArray(q.steering)
            ? q.steering.map((s) => (typeof s === "string" ? redactGuestAttachmentPaths(s) : s))
            : q.steering,
          followUp: Array.isArray(q.followUp)
            ? q.followUp.map((s) => (typeof s === "string" ? redactGuestAttachmentPaths(s) : s))
            : q.followUp,
        };
      }
      if ("modelPresets" in data) {
        const parsed = parseModelPresetsState(data.modelPresets);
        if (parsed !== null) {
          data.modelPresets = parsed;
        } else {
          delete data.modelPresets;
        }
      }
      return { ...rec, data };
    }
    if (
      (command === "get_messages" || command === "get_subagent_messages") &&
      rec.data &&
      typeof rec.data === "object" &&
      !Array.isArray(rec.data)
    ) {
      const data = rec.data as Record<string, unknown>;
      if (Array.isArray(data.messages)) {
        let changed = false;
        const messages = data.messages.map((m) => {
          const next = redactMessageObject(m);
          if (next !== m) changed = true;
          return next;
        });
        if (changed) {
          return { ...rec, data: { ...data, messages } };
        }
      }
      return frame;
    }
    return frame;
  }

  if (type === "message_start" || type === "message_end") {
    const nextMsg = redactMessageObject(rec.message);
    if (nextMsg !== rec.message) {
      return { ...rec, message: nextMsg };
    }
    return frame;
  }

  if (type === "agent_end" && Array.isArray(rec.messages)) {
    let changed = false;
    const messages = rec.messages.map((m) => {
      const next = redactMessageObject(m);
      if (next !== m) changed = true;
      return next;
    });
    if (changed) {
      return { ...rec, messages };
    }
    return frame;
  }

  if (type === "turn_end") {
    let changed = false;
    let nextMessage = rec.message;
    if (rec.message !== undefined) {
      nextMessage = redactMessageObject(rec.message);
      if (nextMessage !== rec.message) changed = true;
    }
    let nextToolResults = rec.toolResults;
    if (Array.isArray(rec.toolResults)) {
      nextToolResults = rec.toolResults.map((m) => {
        const next = redactMessageObject(m);
        if (next !== m) changed = true;
        return next;
      });
    }
    if (changed) {
      return { ...rec, message: nextMessage, toolResults: nextToolResults };
    }
    return frame;
  }

  if (type === "tool_execution_update" && rec.partialResult && typeof rec.partialResult === "object" && !Array.isArray(rec.partialResult)) {
    const partial = rec.partialResult as Record<string, unknown>;
    const nextDetails = stripMediaPathsFromDetails(partial.details);
    const nextContent = redactMessageContent(partial.content);
    if (nextDetails !== partial.details || nextContent !== partial.content) {
      return {
        ...rec,
        partialResult: {
          ...partial,
          ...(nextDetails !== partial.details ? { details: nextDetails } : {}),
          ...(nextContent !== partial.content ? { content: nextContent } : {}),
        },
      };
    }
    return frame;
  }

  if (type === "tool_execution_end" && rec.result && typeof rec.result === "object" && !Array.isArray(rec.result)) {
    const result = rec.result as Record<string, unknown>;
    const nextDetails = stripMediaPathsFromDetails(result.details);
    const nextContent = redactMessageContent(result.content);
    if (nextDetails !== result.details || nextContent !== result.content) {
      return {
        ...rec,
        result: {
          ...result,
          ...(nextDetails !== result.details ? { details: nextDetails } : {}),
          ...(nextContent !== result.content ? { content: nextContent } : {}),
        },
      };
    }
    return frame;
  }

  if (type === "queue_update") {
    let changed = false;
    const steering = Array.isArray(rec.steering)
      ? rec.steering.map((s) => {
          if (typeof s !== "string") return s;
          const r = redactGuestAttachmentPaths(s);
          if (r !== s) changed = true;
          return r;
        })
      : rec.steering;
    const followUp = Array.isArray(rec.followUp)
      ? rec.followUp.map((s) => {
          if (typeof s !== "string") return s;
          const r = redactGuestAttachmentPaths(s);
          if (r !== s) changed = true;
          return r;
        })
      : rec.followUp;
    if (changed) {
      return { ...rec, steering, followUp };
    }
    return frame;
  }

  return frame;
}

/** Allowlisted RPC command types for a guest role on their own tab. */
export function isGuestAllowedRpcCommand(
  cmd: unknown,
  role: NativeShareRole = "participant",
): boolean {
  return sanitizeGuestRpcCommand(cmd, role) !== null;
}

/** Message field on the allowed prompt/steer/follow_up/abort_and_prompt commands. */
export function guestCommandMessage(cmd: unknown): string | null {
  if (typeof cmd !== "object" || cmd === null) return null;
  const message = (cmd as Record<string, unknown>).message;
  return typeof message === "string" ? message : null;
}

export function withGuestCommandMessage(cmd: unknown, message: string): unknown {
  if (typeof cmd !== "object" || cmd === null) return cmd;
  return { ...(cmd as Record<string, unknown>), message };
}

/**
 * Resolves the effective capabilities `guest` holds on `tabId`.
 * Always returns `[]` when the session is missing, ineligible, private, chat, or dormant (unless `allowDormant`).
 */
export function effectiveTabCapabilities(
  guest: NativeShareGuestAuth,
  tabId: string,
  resolveSession: GuestSessionResolver,
  opts?: { allowDormant?: boolean },
): readonly ShareCapability[] {
  if (typeof tabId !== "string" || tabId.length === 0) return [];
  const session = resolveSession(tabId);
  if (session === null) return [];
  if (!opts?.allowDormant && !session.live) return [];
  if (
    !session.owned ||
    !session.local ||
    session.private ||
    session.chat ||
    session.mode !== "rpc"
  ) {
    return [];
  }

  const scopeKind = guest.scopeKind ?? "tab";
  if (scopeKind === "member") {
    const scope = guest.memberScope;
    if (!scope) return [];
    const override = Object.hasOwn(scope.sessionOverrides, tabId) ? scope.sessionOverrides[tabId] : undefined;
    const caps =
      override?.capabilities ?? (session.projectKey ? scope.projects[session.projectKey]?.capabilities : undefined) ?? [];
    // Collaborate includes shared content for members too, as it does for link guests.
    return caps.includes("participate") && !caps.includes("edit_shared_content")
      ? [...caps, "edit_shared_content"]
      : caps;
  }

  if (scopeKind === "tab") {
    if (tabId !== guest.tabId) return [];
    return guest.role === "participant"
      ? ["view", "participate", "edit_shared_content"]
      : ["view"];
  }

  if (!guest.projectKey || session.projectKey !== guest.projectKey) return [];
  const caps: ShareCapability[] = ["view"];
  if (guest.role === "participant") caps.push("participate", "edit_shared_content");
  if (guest.allowStartSession === true) caps.push("start_session");
  if (guest.allowResumeSession === true) caps.push("resume_session");
  return caps;
}

/**
 * Returns true when `guest` is authorized to start a new session in the project
 * identified by the opaque server-issued `projectHandle`.
 */
export function guestCanStartSessionInProject(
  guest: NativeShareGuestAuth,
  projectHandle: string,
): boolean {
  if (typeof projectHandle !== "string" || projectHandle.length === 0) return false;
  const scopeKind = guest.scopeKind ?? "tab";
  if (scopeKind === "tab") return false;
  if (scopeKind === "project") {
    return guest.allowStartSession === true && guest.projectHandle === projectHandle;
  }
  const scope = guest.memberScope;
  if (!scope) return false;
  for (const entry of Object.values(scope.projects)) {
    if (entry.projectHandle === projectHandle) {
      return entry.capabilities.includes("start_session");
    }
  }
  return false;
}

/** Browser-safe UI helper: whether `guestView` can start a new session in `projectHandle`. */
export function guestViewCanStartInProject(
  guestView: NativeShareGuestView | null | undefined,
  projectHandle: string | null | undefined,
): boolean {
  if (!guestView || !projectHandle) return false;
  const scopeKind = guestView.scopeKind ?? "tab";
  if (scopeKind === "tab") return false;
  if (scopeKind === "project") {
    return guestView.allowStartSession === true && guestView.projectHandle === projectHandle;
  }
  const proj = guestView.memberAccess?.projects.find((p) => p.projectHandle === projectHandle);
  return proj ? proj.capabilities.includes("start_session") : false;
}

/** Browser-safe UI helper: whether `guestView` can resume a hibernated `tabId`. */
export function guestViewCanResumeTab(
  guestView: NativeShareGuestView | null | undefined,
  tabId: string | null | undefined,
): boolean {
  if (!guestView || !tabId) return false;
  const scopeKind = guestView.scopeKind ?? "tab";
  if (scopeKind === "tab") return false;
  if (scopeKind === "project") {
    return guestView.allowResumeSession === true;
  }
  const sessionView = guestView.memberAccess?.sessions[tabId];
  return sessionView ? sessionView.capabilities.includes("resume_session") : false;
}

/**
 * Returns true when `guest` is authorized to access (view) `tabId` under its scope
 * (`"tab"`, `"project"`, or `"member"`) and the session is eligible.
 */
export function guestCanAccessTab(
  guest: NativeShareGuestAuth,
  tabId: string,
  resolveSession: GuestSessionResolver,
  opts?: { allowDormant?: boolean },
): boolean {
  return effectiveTabCapabilities(guest, tabId, resolveSession, opts).includes("view");
}

/**
 * Returns true when `guest` is authorized to participate in `tabId` (and the
 * session does not require ADR-0038 write-approval pinning).
 */
export function guestCanParticipateTab(
  guest: NativeShareGuestAuth,
  tabId: string,
  resolveSession: GuestSessionResolver,
  opts?: { allowDormant?: boolean },
): boolean {
  const caps = effectiveTabCapabilities(guest, tabId, resolveSession, opts);
  if (!caps.includes("participate")) return false;
  if (resolveSession(tabId)?.needsWriteApprovalPin === true) return false;
  return true;
}

/**
 * Browser-safe helper for UI components to read the effective `"viewer" | "participant"`
 * role for any active tab from `guestSession`.
 */
export function effectiveGuestViewRole(
  guestView: NativeShareGuestView | null | undefined,
  tabId: string | null | undefined,
): NativeShareRole {
  if (!guestView) return "viewer";
  if (guestView.scopeKind !== "member" || !guestView.memberAccess) {
    return guestView.role;
  }
  if (!tabId) return "viewer";
  const sessionView = guestView.memberAccess.sessions[tabId];
  if (!sessionView) return "viewer";
  return sessionView.capabilities.includes("participate") ? "participant" : "viewer";
}

/**
 * Returns true when a read channel's arguments target one eligible shared
 * native session within the guest's scope.
 */
export function guestReadAllowed(
  channel: string,
  args: unknown[],
  guest: NativeShareGuestAuth,
  resolveSession: GuestSessionResolver,
): boolean {
  if (!GUEST_READ_CHANNELS.has(channel) && channel !== "rpc:send") return false;
  const tabId = args[0];
  if (typeof tabId !== "string") return false;
  return guestCanAccessTab(guest, tabId, resolveSession);
}

/**
 * Wraps a ChannelTable so guest sockets fail closed to their authorized scope.
 * Follows `routeByTab`: returns a new table with copies of request/notify maps,
 * leaving non-guest callers untouched.
 *
 * Re-reads `getAuth()` and checks `isGuestActive` + `resolveSession` on EVERY
 * invocation so an expired, kicked, or ineligible guest cannot slip frames
 * through on an already-open socket.
 */
export function authorizeGuestChannelTable<T extends ChannelTableShape>(
  table: T,
  getAuth: () => NativeShareGuestAuth | null,
  resolveSession: GuestSessionResolver,
  isGuestActive?: (auth: NativeShareGuestAuth) => boolean,
  resolveSharedDocGrants?: SharedDocGrantResolver,
  resolveSharedArtifactGrants?: SharedArtifactGrantResolver,
): T {
  const initial = getAuth();
  if (initial?.kind !== "guest") return table;

  const connectedGuest = (): NativeShareGuestAuth | null => {
    const auth = getAuth();
    if (auth?.kind !== "guest") return null;
    if (isGuestActive !== undefined && !isGuestActive(auth)) return null;
    return auth;
  };

  const request: Record<string, (...args: unknown[]) => unknown> = {
    ...(table.request as Record<string, (...args: unknown[]) => unknown>),
  };
  const notify: Record<string, (...args: unknown[]) => void> = {
    ...(table.notify as Record<string, (...args: unknown[]) => void>),
  };

  for (const channel of Object.keys(request)) {
    const local = request[channel]!;
    if (channel === "state:get") {
      request[channel] = () => {
        if (connectedGuest() === null) throw new Error("Forbidden");
        return local();
      };
      continue;
    }
    if (GUEST_READ_CHANNELS.has(channel)) {
      request[channel] = (...args) => {
        const auth = connectedGuest();
        const tabId = args[0];
        const requiresArtifactGrant =
          isSharedArtifactChannel(channel) &&
          channel !== "shared-artifact:list" &&
          !(channel === "shared-artifact:subscribe" && args[2] === false);
        if (
          auth === null ||
          typeof tabId !== "string" ||
          !guestCanAccessTab(auth, tabId, resolveSession) ||
          (isSharedDocChannel(channel) && channel !== "shared-doc:list" &&
            !guestHasSharedDocGrant(auth, tabId, args[1], "read", resolveSharedDocGrants)) ||
          (requiresArtifactGrant &&
            !guestHasSharedArtifactGrant(auth, tabId, args[1], "view", resolveSharedArtifactGrants))
        ) {
          throw new Error("Forbidden");
        }
        return local(...args);
      };
      continue;
    }
    if (GUEST_SHARED_ARTIFACT_MUTATE_CHANNELS.has(channel)) {
      request[channel] = (...args) => {
        const auth = connectedGuest();
        const tabId = args[0];
        const caps =
          auth !== null && typeof tabId === "string"
            ? effectiveTabCapabilities(auth, tabId, resolveSession)
            : [];
        if (
          auth === null ||
          typeof tabId !== "string" ||
          !caps.includes("view") ||
          !caps.includes("edit_shared_content") ||
          !guestHasSharedArtifactGrant(auth, tabId, args[1], "interact", resolveSharedArtifactGrants)
        ) {
          throw new Error("Forbidden");
        }
        return local(...args);
      };
      continue;
    }
    if (GUEST_PARTICIPANT_REQUEST_CHANNELS.has(channel)) {
      request[channel] = (...args) => {
        const auth = connectedGuest();
        const tabId = args[0];
        const caps = auth !== null && typeof tabId === "string"
          ? effectiveTabCapabilities(auth, tabId, resolveSession)
          : [];
        if (
          auth === null ||
          typeof tabId !== "string" ||
          !caps.includes("participate")
        ) {
          throw new Error("Forbidden");
        }
        if (isSharedDocChannel(channel)) {
          if (
            !guestHasSharedDocGrant(auth, tabId, channel === "shared-doc:sendToAgent" ? (args[1] as { docId?: unknown } | undefined)?.docId : args[1], "edit", resolveSharedDocGrants) ||
            !caps.includes("edit_shared_content")
          ) {
            throw new Error("Forbidden");
          }
        }
        if (resolveSession(tabId)?.needsWriteApprovalPin === true) {
          throw new Error(
            "Collaborate access on this session requires write-approval pinning on the host.",
          );
        }
        return local(...args);
      };
      continue;
    }
    if (GUEST_SESSION_LIFECYCLE_CHANNELS.has(channel)) {
      request[channel] = (...args) => {
        const auth = connectedGuest();
        const target = args[0];
        if (auth === null || typeof target !== "string") {
          throw new Error("Forbidden");
        }
        if (channel === "native-share:startSession") {
          if (!guestCanStartSessionInProject(auth, target)) {
            throw new Error("Forbidden");
          }
          return local(...args);
        }
        if (channel === "native-share:resumeSession") {
          if (
            !effectiveTabCapabilities(auth, target, resolveSession, { allowDormant: true }).includes(
              "resume_session",
            )
          ) {
            throw new Error("Forbidden");
          }
          return local(...args);
        }
        throw new Error("Forbidden");
      };
      continue;
    }
    request[channel] = () => {
      throw new Error("Forbidden");
    };
  }

  for (const channel of Object.keys(notify)) {
    const local = notify[channel]!;
    if (channel === "rpc:send") {
      notify[channel] = (...args) => {
        const auth = connectedGuest();
        const tabId = args[0];
        if (auth === null || typeof tabId !== "string") return;
        const caps = effectiveTabCapabilities(auth, tabId, resolveSession);
        if (!caps.includes("view")) return;
        const tabRole: NativeShareRole = caps.includes("participate") ? "participant" : "viewer";
        const sanitized = sanitizeGuestRpcCommand(
          args[1],
          tabRole,
          auth.displayName,
          auth.principalKind,
        );
        if (sanitized === null) return;
        if (
          GUEST_PARTICIPANT_RPC_TYPES.has(String(sanitized.type)) &&
          resolveSession(tabId)?.needsWriteApprovalPin === true
        ) {
          return;
        }
        local(tabId, sanitized);
      };
      continue;
    }
    if (GUEST_CONTROL_NOTIFIES.has(channel)) {
      notify[channel] = (...args) => {
        const auth = connectedGuest();
        if (auth === null) return;
        // `tab:viewed` carries [clientId, tabId]; `browser-pane:subscribe` carries [tabId, ...].
        const tabId = channel === "tab:viewed" ? args[1] : args[0];
        if (
          typeof tabId !== "string" ||
          !guestCanAccessTab(auth, tabId, resolveSession, {
            allowDormant: channel === "tab:viewed",
          })
        ) {
          return;
        }
        if (isSharedDocChannel(channel)) {
          if (!guestHasSharedDocGrant(auth, tabId, args[1], "read", resolveSharedDocGrants)) return;
          const cursor = args[2] as { hidePresence?: unknown } | null | undefined;
          if (cursor?.hidePresence === true) return;
        }
        local(...args);
      };
      continue;
    }
    notify[channel] = () => {};
  }

  return {
    request,
    notify,
  } as unknown as T;
}

/** Minimal structural type so core's pure module never imports the full channel table. */
export interface ChannelTableShape {
  readonly request: Record<string, (...args: never[]) => unknown>;
  readonly notify: Record<string, (...args: never[]) => void>;
}

/**
 * Projects full backend state for one guest into a single project with one
 * tab: the shared session. Strips private/chat/other tabs, owner settings,
 * host paths, shell hooks, secrets metadata, remote instances, fleet state,
 * and every other host-wide surface.
 */
function isProjectScopeEligibleSession(session: SessionSummary): boolean {
  return (
    session.mode === "rpc-ui" &&
    !session.private &&
    !session.chat &&
    session.movedTo == null &&
    session.settledAtMs == null
  );
}

function findGuestProjectGroup(
  state: BackendState,
  guest: NativeShareGuestAuth,
): { group: ProjectGroup; sessions: SessionSummary[]; hostOffline?: boolean } | null {
  const scopeKind = guest.scopeKind ?? "tab";
  if (scopeKind === "project") {
    const key = guest.projectKey;
    if (!key) return null;
    const sep = key.indexOf("\0");
    if (sep < 0) return null;
    const instanceId = key.slice(0, sep);
    const projectCwd = key.slice(sep + 1);
    let matched: ProjectGroup | undefined;
    let hostOffline = false;
    if (instanceId === "local") {
      matched = state.projects.find((g) => g.project.path === projectCwd);
    } else {
      const inst = state.remoteInstances.find(
        (r) =>
          r.id === instanceId &&
          (r.status === "joined" || r.status === "connecting" || r.status === "unreachable"),
      );
      if (inst) {
        hostOffline = inst.status !== "joined";
        matched = inst.projects.find((g) => g.project.path === projectCwd);
        if (!matched && hostOffline) {
          matched = {
            project: projectGuestProject({
              path: "",
              name: guest.projectName ?? "Shared project",
              addedAt: "",
            } as ProjectRecord),
            sessions: [],
          };
        }
      }
    }
    if (!matched) return null;
    const eligible = matched.sessions
      .filter(isProjectScopeEligibleSession)
      .map((s) => {
        const projected = projectGuestSession(s);
        if (hostOffline) {
          projected.live = "dormant";
          projected.turnRunning = false;
        }
        return projected;
      });
    return { group: matched, sessions: eligible, hostOffline };
  }

  const localProject = state.projects.find((group) =>
    group.sessions.some((session) => session.tabId === guest.tabId),
  );
  if (localProject) {
    const session = localProject.sessions.find((s) => s.tabId === guest.tabId) ?? null;
    if (!session) return null;
    return { group: localProject, sessions: [projectGuestSession(session)] };
  }

  for (const inst of state.remoteInstances) {
    if (inst.status !== "joined" && inst.status !== "connecting" && inst.status !== "unreachable") {
      continue;
    }
    const remoteProject = inst.projects.find((group) =>
      group.sessions.some((session) => session.tabId === guest.tabId),
    );
    if (!remoteProject) continue;
    const session = remoteProject.sessions.find((s) => s.tabId === guest.tabId) ?? null;
    if (!session) continue;
    const projected = projectGuestSession(session);
    if (inst.status !== "joined") {
      projected.live = "dormant";
      projected.turnRunning = false;
    }
    return { group: remoteProject, sessions: [projected] };
  }
  return null;
}

function projectMemberProjects(
  state: BackendState,
  guest: NativeShareGuestAuth,
): {
  projects: ProjectGroup[];
  memberAccess: MemberEffectiveAccessView;
} {
  const scope = guest.memberScope;
  if (!scope) {
    return { projects: [], memberAccess: { projects: [], sessions: {} } };
  }

  const allGroups: Array<{
    group: ProjectGroup;
    instanceId: string | null;
    hostLabel: string;
    hostStatus: "online" | "offline";
  }> = [];
  for (const g of state.projects) {
    allGroups.push({
      group: g,
      instanceId: null,
      hostLabel: guest.hostLabel,
      hostStatus: "online",
    });
  }
  for (const inst of state.remoteInstances) {
    if (inst.status !== "joined" && inst.status !== "connecting" && inst.status !== "unreachable") {
      continue;
    }
    const hostStatus: "online" | "offline" = inst.status === "joined" ? "online" : "offline";
    for (const g of inst.projects) {
      allGroups.push({
        group: g,
        instanceId: inst.id,
        hostLabel: inst.nickname,
        hostStatus,
      });
    }
  }

  const projects: ProjectGroup[] = [];
  const accessProjects: MemberEffectiveProjectView[] = [];
  const accessSessions: Record<string, MemberEffectiveSessionView> = {};
  const seenProjectKeys = new Set<string>();

  for (const { group, instanceId, hostLabel, hostStatus } of allGroups) {
    const projectKey = makeShareProjectKey(group.project.path, instanceId);
    const projectGrant = scope.projects[projectKey];
    const projectCaps: ShareCapability[] = projectGrant?.capabilities ?? [];

    const visibleSessions: SessionSummary[] = [];
    for (const session of group.sessions) {
      if (!isProjectScopeEligibleSession(session)) continue;
      const hasOverride = Object.prototype.hasOwnProperty.call(
        scope.sessionOverrides,
        session.tabId,
      );
      const override = hasOverride ? scope.sessionOverrides[session.tabId]! : null;
      const effectiveCaps = override ? override.capabilities : projectCaps;
      if (!effectiveCaps.includes("view")) continue;

      const projected = projectGuestSession(session);
      if (hostStatus === "offline") {
        projected.live = "dormant";
        projected.turnRunning = false;
      }
      visibleSessions.push(projected);
      accessSessions[session.tabId] = {
        tabId: session.tabId,
        capabilities: [...effectiveCaps],
        restricted: override?.restricted ?? false,
      };
    }

    const hasProjectView = projectCaps.includes("view");
    if (!hasProjectView && visibleSessions.length === 0) continue;

    seenProjectKeys.add(projectKey);
    projects.push({
      project: projectGuestProject(group.project),
      sessions: visibleSessions,
    });
    accessProjects.push({
      projectHandle: projectGrant?.projectHandle ?? "",
      projectName: group.project.name,
      hostLabel: projectGrant?.hostLabel ?? hostLabel,
      hostStatus,
      capabilities: [...projectCaps],
    });
  }

  // Emit synthetic empty offline ProjectGroups for remote project grants whose host
  // has been offline since boot (so no cached ProjectGroup exists in remoteInstances).
  for (const [projectKey, projectGrant] of Object.entries(scope.projects)) {
    if (seenProjectKeys.has(projectKey)) continue;
    if (!projectGrant.capabilities.includes("view")) continue;
    const sep = projectKey.indexOf("\0");
    if (sep < 0) continue;
    const instanceId = projectKey.slice(0, sep);
    if (instanceId === "local") continue;
    const inst = state.remoteInstances.find(
      (r) =>
        r.id === instanceId &&
        (r.status === "connecting" || r.status === "unreachable"),
    );
    if (!inst) continue;
    projects.push({
      project: projectGuestProject({
        path: "",
        name: projectGrant.projectName,
        addedAt: "",
      } as ProjectRecord),
      sessions: [],
    });
    accessProjects.push({
      projectHandle: projectGrant.projectHandle,
      projectName: projectGrant.projectName,
      hostLabel: projectGrant.hostLabel || inst.nickname,
      hostStatus: "offline",
      capabilities: [...projectGrant.capabilities],
    });
  }

  return {
    projects,
    memberAccess: {
      projects: accessProjects,
      sessions: accessSessions,
    },
  };
}

export function projectStateForGuest(
  state: BackendState,
  guest: NativeShareGuestAuth,
  resolveSharedDocGrantsForGuest?: (guest: NativeShareGuestAuth) => readonly SharedDocGrant[],
  resolveSharedArtifactGrantsForGuest?: (guest: NativeShareGuestAuth) => readonly SharedArtifactGrant[],
): BackendState {
  const isMember = (guest.scopeKind ?? "tab") === "member";
  const memberProjection = isMember ? projectMemberProjects(state, guest) : null;
  const matched = isMember ? null : findGuestProjectGroup(state, guest);
  const guestView = toGuestView(guest);
  if (memberProjection) {
    guestView.memberAccess = memberProjection.memberAccess;
  }
  // Strictly typed browser-safe BackendState: every required field is checked
  // at compile time without importing registry.ts's node:fs parsers, and every
  // script-executing or native-capability gate fails closed for guest browsers.
  const projected: BackendState = {
    defaultMode: "rpc-ui",
    defaultAgentMode: "build",
    workspacePolicy: "auto",
    defaultCompactionMethod: null,
    planFormat: "md",
    hibernateIdleMinutes: 0,
    streamStallAbortSeconds: 600,
    advisorAutoReply: false,
    stallAutoContinue: false,
    desktopNotifications: false,
    desktopNotificationSounds: false,
    htmlArtifactScripts: false,
    artifactLibraryEnabled: false,
    deviceAgentAccess: false,
    themeAgentAccess: false,
    issueAgentAccess: false,
    secretAgentAccess: false,
    editorAllowOutsideProject: false,
    telemetryModelsEnabled: false,
    telemetryThemesEnabled: false,
    defaultAdvisor: false,
    defaultAutoThinking: true,
    modelFavorites: [],
    mcpDisabled: [],
    subagentModelInheritByDefault: false,
    agentRoster: [],
    skipDeleteConfirmation: false,
    skipTerminateConfirmation: false,
    gettingStartedSeen: true,
    experimentsEnabled: false,
    autoresearchEnabled: false,
    routinesEnabled: false,
    persistentAgentsEnabled: false,
    nativeSharingEnabled: false,
    swarmEnabled: false,
    swarmModels: { coordinator: null, worker: null, verifier: null },
    planReviewLoopMode: "off",
    planReviewLoopMaxExchanges: 5,
    chatToolOverrides: {},
    swarmDefaultSpendCapUsd: null,
    routineWarnCostUsd: 1,
    routineMaxCostUsd: 5,
    councilEnabled: false,
    autoSettleMergedPullRequests: false,
    settledRetentionDays: 14,
    settledRetentionGraceFloorMs: 0,
    settledRetentionNoticeSeen: true,
    voiceInputEnabled: false,
    sttModel: null,
    audioInputDevice: null,
    audioOutputDevice: null,
    dismissedAppUpdateVersion: null,
    dismissedOmpUpdateVersion: null,
    themeMode: "fixed",
    themeId: "graphite",
    lightThemeId: "versal-light",
    darkThemeId: "graphite",
    storedThemes: [],
    themeRepositories: [],
    officialThemes: true,
    customizationsSources: { githubMcp: false, skillsSh: false, skillshare: false },
    fontFamilyId: "default",
    transcriptWidth: "wide",
    transcriptStyle: "clean",
    glassChrome: "subtle",
    backdropMotion: false,
    keybindings: {},
    appUpdateCheckOnLaunch: false,
    appUpdateTrain: "stable",
    vaultRegistry: { vaults: [], defaultWriteVault: null },
    vaultNoteVoice: "user",
    ompUpdateCheckOnLaunch: false,
    ompAutoUpgrade: false,
    fleetPlacement: {},
    renderUiAgentAccess: false,
    renderHtmlAgentAccess: false,
    sessionToolsAgentAccess: false,
    projectToolsAgentAccess: false,
    chatHostToolOverrides: null,
    fleetAgentHostTools: false,
    fleetExecEnabled: false,
    fleetExecCeiling: "observe",
    fleetGrants: {},
    fleetProjectRoots: [],
    fleetMachineTags: [],
    remoteVsCodeEnabled: false,
    guestSession: guestView,
    projects:
      memberProjection !== null
        ? memberProjection.projects
        : matched !== null
          ? [{ project: projectGuestProject(matched.group.project), sessions: matched.sessions }]
          : [],
    chats: [],
    ephemeralSessions: [],
    spawnGate: { model: null, advisorModel: null },
    remoteInstances: [],
    fleetPending: [],
    fleetTerminals: [],
    fleetPeers: [],
    fleetPendingReturnInvites: [],
    swarms: [],
    planReviews: [],
  };
  // Only the caller's own opaque grants (titles + access), never text or host paths.
  (projected as BackendState & { sharedDocGrants?: SharedDocGrant[] }).sharedDocGrants =
    resolveSharedDocGrantsForGuest !== undefined
      ? [...resolveSharedDocGrantsForGuest(guest)]
      : [];
  // Only the caller's own opaque shared-artifact grants (never code, state, or library IDs).
  (projected as BackendState & { sharedArtifactGrants?: SharedArtifactGrant[] }).sharedArtifactGrants =
    resolveSharedArtifactGrantsForGuest !== undefined
      ? [...resolveSharedArtifactGrantsForGuest(guest)]
      : [];
  return projected;
}

/** Strict allowlist projection of a host ProjectRecord — strips paths, shell hooks, vault, council, MCP/tool overrides. */
function projectGuestProject(project: ProjectRecord): ProjectRecord {
  return {
    path: "",
    name: project.name,
    addedAt: "",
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
    workspacePolicy: null,
    lastFinishOutcome: null,
    worktreeSetup: null,
    swarmModels: null,
    mcpOverrides: null,
    hostToolOverrides: null,
  };
}

function projectGuestSharedLaunch(raw: SharedLaunchRecord | null | undefined): SharedLaunchRecord | null {
  if (!raw) return null;
  return {
    startedBy: raw.startedBy
      ? {
          name: raw.startedBy.name,
          principalKind: raw.startedBy.principalKind,
          principalId: "",
          at: raw.startedBy.at,
        }
      : null,
    lastResumedBy: raw.lastResumedBy
      ? {
          name: raw.lastResumedBy.name,
          principalKind: raw.lastResumedBy.principalKind,
          principalId: "",
          at: raw.lastResumedBy.at,
        }
      : null,
    maxCostUsd: null,
    warnCostUsd: null,
  };
}

/** Strict allowlist projection of a shared SessionSummary — strips host paths, secrets, pending owner dialogs, spend, and cross-session IDs. */
function projectGuestSession(session: SessionSummary): SessionSummary {
  return {
    tabId: session.tabId,
    // Keep a truthy opaque marker when history exists so bootRpcTab runs get_messages
    // without leaking the real host session UUID.
    sessionId: session.sessionId !== null ? "shared" : null,
    lineageDir: "",
    projectCwd: "",
    worktree: session.worktree !== null
      ? { path: "", branch: session.worktree.branch, base: null }
      : null,
    planImplementationSource: null,
    experiment: null,
    launchedAt: session.launchedAt,
    mode: session.mode,
    agentMode: session.agentMode,
    compactionMethod: null,
    approvalMode: session.approvalMode,
    serviceTier: null,
    model: session.model,
    thinkingLevel: session.thinkingLevel,
    advisor: session.advisor,
    advisorModel: null,
    subagentModels: null,
    proposedPlans: [],
    private: false,
    chat: false,
    askSource: null,
    fleet: null,
    autoTitled: session.autoTitled,
    snoozed: false,
    snoozedUntilMs: null,
    reminderAtMs: null,
    pinnedAtMs: null,
    settledAtMs: null,
    heldPrompt: null,
    scheduledPrompt: null,
    routine: null,
    swarm: null,
    planReview: null,
    ephemeralWorkspace: null,
    pullRequests: [],
    autoSettleOnMerge: null,
    capabilityOverrides: null,
    cachedTitle: session.cachedTitle,
    cachedModified: session.cachedModified,
    movedTo: null,
    movedFrom: null,
    sharedLaunch: projectGuestSharedLaunch(session.sharedLaunch),
    title: session.title,
    status: session.status,
    live: session.live,
    pendingPlan: null,
    planSettle: null,
    plan: session.plan,
    bridgeAvailability: session.bridgeAvailability,
    streamStalled: session.streamStalled,
    turnRunning: session.turnRunning,
    turnAwaitingAsyncWork: session.turnAwaitingAsyncWork,
    awaitingHumanAnswer: session.awaitingHumanAnswer,
    pendingDialogs: [],
    projectRequest: null,
    cloneProgress: null,
    secretRequest: null,
    heldSecrets: undefined,
    goal: session.goal,
    loop: session.loop,
    modelHold: null,
    forkSourceTabId: null,
    spend: null,
  };
}

export interface MentionablePerson {
  id: string;
  displayName: string;
  kind: "host" | "guest" | "agent";
  role?: NativeShareRole;
}

export interface PersonMentionMatch {
  from: number;
  to: number;
  name: string;
}

/** Formats a display name as an `@person` token, quoting names that contain spaces or quotes. */
export function formatPersonMentionToken(displayName: string): string {
  const trimmed = displayName.trim();
  if (!/[\s"']/.test(trimmed)) return `@${trimmed}`;
  return `@"${trimmed.replace(/"/g, "")}"`;
}

const MENTION_BEFORE_RE = /[\s([{<"'`]/;
const MENTION_AFTER_BLOCK_RE = /[\w-]/;

/**
 * Extracts `@person` mentions matching `knownNames` (case-insensitive) outside
 * fenced code blocks and inline backtick spans. Emails like `a@b.com` are ignored.
 */
export function extractPersonMentions(
  text: string,
  knownNames: readonly string[],
): PersonMentionMatch[] {
  if (!text.includes("@") || knownNames.length === 0) return [];

  // Deduplicate case-insensitively and sort longest-first for greedy prefix matching.
  const canonicalByLower = new Map<string, string>();
  for (const raw of knownNames) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const lower = trimmed.toLowerCase();
    if (!canonicalByLower.has(lower)) canonicalByLower.set(lower, trimmed);
  }
  if (canonicalByLower.size === 0) return [];

  const sortedEntries = [...canonicalByLower.entries()].sort((a, b) => b[0].length - a[0].length);
  const matches: PersonMentionMatch[] = [];
  const len = text.length;
  let i = 0;

  while (i < len) {
    // Skip fenced code blocks (``` ... ```).
    if (text[i] === "`" && text[i + 1] === "`" && text[i + 2] === "`") {
      const close = text.indexOf("```", i + 3);
      i = close === -1 ? len : close + 3;
      continue;
    }
    // Skip inline code spans (` ... `).
    if (text[i] === "`") {
      const close = text.indexOf("`", i + 1);
      if (close !== -1) {
        i = close + 1;
        continue;
      }
      i += 1;
      continue;
    }

    if (text[i] !== "@") {
      i += 1;
      continue;
    }

    // Must be preceded by start-of-string or a boundary char (excludes emails like a@b.com).
    if (i > 0 && !MENTION_BEFORE_RE.test(text[i - 1]!)) {
      i += 1;
      continue;
    }

    const next = text[i + 1];
    if (next === '"' || next === "'") {
      const close = text.indexOf(next, i + 2);
      if (close !== -1 && !text.slice(i + 2, close).includes("\n")) {
        const candidate = text.slice(i + 2, close).trim().toLowerCase();
        const canonical = canonicalByLower.get(candidate);
        if (canonical !== undefined) {
          matches.push({ from: i, to: close + 1, name: canonical });
          i = close + 1;
          continue;
        }
      }
      i += 1;
      continue;
    }

    let matched = false;
    for (const [lowerName, canonical] of sortedEntries) {
      const end = i + 1 + lowerName.length;
      if (end > len) continue;
      if (text.slice(i + 1, end).toLowerCase() === lowerName) {
        const after = text[end];
        if (after === undefined || !MENTION_AFTER_BLOCK_RE.test(after)) {
          matches.push({ from: i, to: end, name: canonical });
          i = end;
          matched = true;
          break;
        }
      }
    }
    if (!matched) i += 1;
  }

  return matches;
}
