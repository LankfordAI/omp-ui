/**
 * Experimental single-session native sharing: the pure, browser-safe half.
 * Zero `node:` imports; the renderer and @omp-ui/server both consume this subpath.
 *
 * A guest is always bound to exactly one tabId and one role. Every request and
 * event crossing the guest's WebSocket is default-denied unless explicitly
 * allowlisted here, and the projection strips every other session and every
 * owner-only setting.
 */

import type { BackendState, ProjectRecord, SessionSummary } from "./types";

export type NativeShareRole = "viewer" | "participant";

export const NATIVE_SHARE_COOKIE = "omp_ui_guest";
export const NATIVE_SHARE_TOKEN_PREFIX = "ompui_gst_";
export const NATIVE_SHARE_PATH_PREFIX = "/share/";
export const NATIVE_SHARE_REDEEM_PATH = "/share/redeem";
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

export interface NativeShareCreateOptions {
  label?: string;
  /** null or omitted = unlimited uses; integer 1..1000 caps redemptions. */
  maxUses?: number | null;
}

/** Identity a guest browser receives in `state:get` (never includes a token or secret). */
export interface NativeShareGuestView {
  guestId: string;
  /** Originating link id; may be null if that link was revoked with keep-guests. */
  shareId: string | null;
  tabId: string;
  role: NativeShareRole;
  displayName: string;
  hostLabel: string;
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
}

export interface NativeShareLinkSummary {
  shareId: string;
  tabId: string;
  role: NativeShareRole;
  label: string;
  /** Non-null only for links created in the current process run; null after restart. */
  url: string | null;
  maxUses: number | null;
  usesCount: number;
  createdAtMs: number;
  expiresAtMs: number;
}

/** Per-tab aggregate published to the owner desktop renderer. */
export interface NativeShareTabSummary {
  tabId: string;
  links: NativeShareLinkSummary[];
  guests: NativeShareGuestSummary[];
}

export interface NativeShareCreateResult {
  link: NativeShareLinkSummary;
  /** Always non-null on creation so the dialog can copy and render a QR immediately. */
  url: string;
}

export interface NativeSharePresenceEntry {
  guestId: string;
  displayName: string;
  role: NativeShareRole;
}

/** Guest identity resolved from the HttpOnly cookie on each WS upgrade. */
export interface NativeShareGuestAuth extends NativeShareGuestView {
  kind: "guest";
  credentialDigest: string;
}

/** Auth object handed to `authorizeGuestChannelTable` by @omp-ui/server. */
export interface GuestAuthSource {
  getAuth(): NativeShareGuestAuth | null;
}

/** Read-only view of one shared session's eligibility, used by the gate. */
export interface GuestSessionResolver {
  (tabId: string): {
    live: boolean;
    owned: boolean;
    local: boolean;
    private: boolean;
    chat: boolean;
    mode: string;
  } | null;
}

/** Request channels a guest may invoke on their own bound tab (verified against CH). */
export const GUEST_READ_CHANNELS: ReadonlySet<string> = new Set([
  "plan:read",
]);

/** Fire-and-forget notifies a guest may invoke on their own bound tab (verified against CH). */
export const GUEST_CONTROL_NOTIFIES: ReadonlySet<string> = new Set([
  "tab:viewed",
  "browser-pane:subscribe",
]);

/** Server→client events a guest may receive (verified against CH). */
export const GUEST_ALLOWED_EVENTS: ReadonlySet<string> = new Set([
  "state:changed",
  "rpc:frame",
  "worktree:setupState",
  "browser-pane:state",
  "browser-pane:frame",
  "native-share:presence",
]);

/** Read-only RPC query command types both viewers and participants may send for transcript boot. */
export const GUEST_READ_RPC_TYPES: ReadonlySet<string> = new Set([
  "get_state",
  "get_messages",
  "get_available_models",
  "get_available_commands",
  "get_session_stats",
]);

/** Mutating RPC command types a participant may send; everything else is owner-only. */
export const GUEST_PARTICIPANT_RPC_TYPES: ReadonlySet<string> = new Set([
  "prompt",
  "follow_up",
  "steer",
  "abort",
  "abort_and_restore_queue",
  "abort_and_prompt",
]);

/** Alias kept for participant write-command checks. */
export const GUEST_ALLOWED_RPC_TYPES: ReadonlySet<string> = GUEST_PARTICIPANT_RPC_TYPES;

/** Incoming WebSocket frame byte cap for guest connections (1 MiB). */
export const GUEST_MAX_FRAME_BYTES = 1024 * 1024;

/** Maximum message string length a participant may submit in one RPC command. */
export const GUEST_MAX_MESSAGE_CHARS = 256 * 1024;

const GUEST_RPC_ID_MAX = 128;

/** Strips `credentialDigest` and `kind` before returning guest identity to a browser. */
export function toGuestView(auth: NativeShareGuestAuth): NativeShareGuestView {
  return {
    guestId: auth.guestId,
    shareId: auth.shareId,
    tabId: auth.tabId,
    role: auth.role,
    displayName: auth.displayName,
    hostLabel: auth.hostLabel,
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
 * Peels a leading `[From <displayName>]\n` guest attribution prefix injected by
 * `sanitizeGuestRpcCommand`. Returns `{ sender: null, text }` when the text does
 * not begin with a canonical guest attribution line followed by non-empty body text.
 */
export function splitGuestPromptPrefix(text: string): { sender: string | null; text: string } {
  if (!text.startsWith("[From ")) return { sender: null, text };
  const nl = text.indexOf("\n");
  if (nl === -1 || text.charCodeAt(nl - 1) !== 0x5d) {
    return { sender: null, text };
  }
  const rawName = text.slice(6, nl - 1);
  const parsed = parseGuestDisplayName(rawName);
  if (parsed === null || parsed !== rawName) return { sender: null, text };
  const body = text.slice(nl + 1);
  if (body.trim().length === 0) return { sender: null, text };
  return { sender: parsed, text: body };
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

  if (GUEST_READ_RPC_TYPES.has(type)) {
    return id !== undefined ? { type, id } : { type };
  }

  if (role !== "participant") return null;

  if (type === "abort" || type === "abort_and_restore_queue") {
    return id !== undefined ? { type, id } : { type };
  }

  if (
    type === "prompt" ||
    type === "follow_up" ||
    type === "steer" ||
    type === "abort_and_prompt"
  ) {
    if (typeof raw.message !== "string") return null;
    if (raw.message.trim().length === 0 || raw.message.length > GUEST_MAX_MESSAGE_CHARS) {
      return null;
    }
    if (GUEST_FORBIDDEN_BRIDGE_COMMAND_RE.test(raw.message.trimStart())) {
      return null;
    }
    const prefix = displayName ? `[From ${displayName}]\n` : "";
    const message =
      prefix !== "" && !raw.message.startsWith(prefix)
        ? `${prefix}${raw.message}`
        : raw.message;
    const out: Record<string, unknown> = id !== undefined ? { type, id, message } : { type, message };
    if (type === "prompt" && (raw.streamingBehavior === "steer" || raw.streamingBehavior === "followUp")) {
      out.streamingBehavior = raw.streamingBehavior;
    }
    return out;
  }

  return null;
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

/** True when the session summary describes a shareable live local native session. */
function isSessionEligible(
  tabId: string,
  resolveSession: GuestSessionResolver,
): boolean {
  const session = resolveSession(tabId);
  return (
    session !== null &&
    session.live &&
    session.owned &&
    session.local &&
    !session.private &&
    !session.chat &&
    session.mode === "rpc"
  );
}

/**
 * Returns true when a read channel's arguments target one eligible shared
 * native session: args[0] === guest.tabId and the session is live/owned,
 * local, non-private, non-chat, native (`mode === "rpc"`).
 */
export function guestReadAllowed(
  channel: string,
  args: unknown[],
  guest: NativeShareGuestAuth,
  resolveSession: GuestSessionResolver,
): boolean {
  if (!GUEST_READ_CHANNELS.has(channel) && channel !== "rpc:send") return false;
  if (args[0] !== guest.tabId) return false;
  return isSessionEligible(guest.tabId, resolveSession);
}

/**
 * Wraps a ChannelTable so guest sockets fail closed to their one bound tab.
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
): T {
  const initial = getAuth();
  if (initial?.kind !== "guest") return table;

  const activeGuest = (): NativeShareGuestAuth | null => {
    const auth = getAuth();
    if (auth?.kind !== "guest") return null;
    if (isGuestActive !== undefined && !isGuestActive(auth)) return null;
    if (!isSessionEligible(auth.tabId, resolveSession)) return null;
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
        if (activeGuest() === null) throw new Error("Forbidden");
        return local();
      };
      continue;
    }
    if (GUEST_READ_CHANNELS.has(channel)) {
      request[channel] = (...args) => {
        const auth = activeGuest();
        if (auth === null || args[0] !== auth.tabId) throw new Error("Forbidden");
        return local(...args);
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
        const auth = activeGuest();
        if (auth === null || args[0] !== auth.tabId) return;
        const sanitized = sanitizeGuestRpcCommand(args[1], auth.role, auth.displayName);
        if (sanitized === null) return;
        local(auth.tabId, sanitized);
      };
      continue;
    }
    if (GUEST_CONTROL_NOTIFIES.has(channel)) {
      notify[channel] = (...args) => {
        const auth = activeGuest();
        if (auth === null) return;
        // `tab:viewed` carries [clientId, tabId]; `browser-pane:subscribe` carries [tabId, ...].
        const tabId = channel === "tab:viewed" ? args[1] : args[0];
        if (tabId !== auth.tabId) return;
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
export function projectStateForGuest(
  state: BackendState,
  guest: NativeShareGuestAuth,
): BackendState {
  const project = state.projects.find((group) =>
    group.sessions.some((session) => session.tabId === guest.tabId),
  );
  const session = project?.sessions.find((s) => s.tabId === guest.tabId) ?? null;
  const safeSession = session === null ? null : projectGuestSession(session);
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
    guestSession: toGuestView(guest),
    projects:
      project !== null && project !== undefined && safeSession !== null
        ? [{ project: projectGuestProject(project.project), sessions: [safeSession] }]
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
