/**
 * Experimental single-session native sharing: the pure, browser-safe half.
 * Zero `node:` imports; the renderer and @omp-ui/server both consume this subpath.
 *
 * A guest is always bound to exactly one tabId and one role. Every request and
 * event crossing the guest's WebSocket is default-denied unless explicitly
 * allowlisted here, and the projection strips every other session and every
 * owner-only setting.
 */

import type { BackendState, SessionSummary } from "./types";

export type NativeShareRole = "viewer" | "participant";

export const NATIVE_SHARE_COOKIE = "omp_ui_guest";
export const NATIVE_SHARE_TOKEN_PREFIX = "ompui_gst_";
export const NATIVE_SHARE_PATH_PREFIX = "/share/";
export const NATIVE_SHARE_REDEEM_PATH = "/share/redeem";
export const NATIVE_SHARE_DEFAULT_TTL_MS = 4 * 60 * 60 * 1000;
export const NATIVE_SHARE_MAX_TTL_MS = 24 * 60 * 60 * 1000;
export const NATIVE_SHARE_MAX_GUESTS_PER_TAB = 16;
/** Cap on retained guest records per share, including disconnected ones. */
export const NATIVE_SHARE_MAX_RECORDS_PER_SHARE = 64;
export const NATIVE_SHARE_MIN_TTL_MS = 60 * 1000;
export const NATIVE_SHARE_DISPLAY_NAME_MAX = 48;

/** Identity a guest browser receives in `state:get` (never includes a token or secret). */
export interface NativeShareGuestView {
  guestId: string;
  shareId: string;
  tabId: string;
  role: NativeShareRole;
  displayName: string;
  hostLabel: string;
}

export interface NativeShareSummary {
  shareId: string;
  tabId: string;
  role: NativeShareRole;
  url: string;
  createdAtMs: number;
  expiresAtMs: number;
  guests: Array<{
    guestId: string;
    displayName: string;
    connected: boolean;
    joinedAtMs: number;
  }>;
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

export const GUEST_READ_CHANNELS: ReadonlySet<string> = new Set([
  "rpc:getState",
  "rpc:getMessages",
  "plan:read",
  "session:readDiff",
  "session:readDiffStat",
  "session:readFileLines",
]);

export const GUEST_CONTROL_NOTIFIES: ReadonlySet<string> = new Set([
  "tab:viewed",
  "browser-pane:subscribe",
]);

export const GUEST_ALLOWED_EVENTS: ReadonlySet<string> = new Set([
  "state:changed",
  "rpc:frame",
  "session:title",
  "worktree:setupState",
  "browser:state",
  "browser:frame",
  "native-share:presence",
]);

/** RPC command types a participant may send; everything else is owner-only. */
export const GUEST_ALLOWED_RPC_TYPES: ReadonlySet<string> = new Set([
  "prompt",
  "follow_up",
  "steer",
  "abort",
]);

export const GUEST_MAX_FRAME_BYTES = 32 * 1024 * 1024;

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

/** True when the tab-scoped args name the guest's bound session. */
function isOwnTab(args: unknown[], tabId: string): boolean {
  return args[0] === tabId;
}

/** Allowlisted RPC command types for a participant on their own tab. */
export function isGuestAllowedRpcCommand(cmd: unknown): boolean {
  if (typeof cmd !== "object" || cmd === null) return false;
  const type = (cmd as Record<string, unknown>).type;
  return typeof type === "string" && GUEST_ALLOWED_RPC_TYPES.has(type);
}

/** Message field on the allowed prompt/steer/follow_up commands. */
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
  if (!isOwnTab(args, guest.tabId)) return false;
  const session = resolveSession(guest.tabId);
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
 * Wraps a ChannelTable so guest sockets fail closed to their one bound tab.
 * Follows `routeByTab`: returns a new table with copies of request/notify maps,
 * leaving non-guest callers untouched.
 */
export function authorizeGuestChannelTable<T extends ChannelTableShape>(
  table: T,
  getAuth: () => NativeShareGuestAuth | null,
  resolveSession: GuestSessionResolver,
): T {
  const auth = getAuth();
  if (auth?.kind !== "guest") return table;

  const request: Record<string, (...args: unknown[]) => unknown> = { ...(table.request as Record<string, (...args: unknown[]) => unknown>) };
  const notify: Record<string, (...args: unknown[]) => void> = { ...(table.notify as Record<string, (...args: unknown[]) => void>) };
  const eligible = (channel: string, args: unknown[]): boolean =>
    guestReadAllowed(channel, args, auth, resolveSession);

  for (const channel of Object.keys(request)) {
    const local = request[channel]!;
    if (channel === "state:get") {
      request[channel] = () => {
        if (!guestReadAllowed("rpc:send", [auth.tabId], auth, resolveSession)) throw new Error("Forbidden");
        return local();
      };
      continue;
    }
    if (GUEST_READ_CHANNELS.has(channel)) {
      request[channel] = (...args) => {
        if (!eligible(channel, args)) throw new Error("Forbidden");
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
    if (channel === "rpc:send" && auth.role === "participant") {
      notify[channel] = (...args) => {
        if (!eligible(channel, args) || !isGuestAllowedRpcCommand(args[1])) return;
        local(...args);
      };
      continue;
    }
    if (GUEST_CONTROL_NOTIFIES.has(channel)) {
      notify[channel] = (...args) => {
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
 * remote instances, fleet state, and every other host-wide surface.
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
  // Browser-safe default settings: enough of BackendBroadcastSettings for the
  // renderer's theme/font/feature init, without importing registry.ts's
  // node:fs/child_process parsers into the web bundle.
  const defaults = {
    defaultMode: "rpc-ui",
    defaultAgentMode: "build",
    workspacePolicy: "auto",
    defaultCompactionMethod: null,
    planFormat: "markdown",
    hibernateIdleMinutes: 0,
    streamStallAbortSeconds: 600,
    advisorAutoReply: true,
    stallAutoContinue: true,
    desktopNotifications: true,
    desktopNotificationSounds: true,
    // Guest browsers inherit the owner's settings defaults except gates that
    // execute content or expose native capabilities — those fail closed.
    htmlArtifactScripts: false,
    artifactLibraryEnabled: false,
    deviceAgentAccess: false,
    themeAgentAccess: true,
    issueAgentAccess: false,
    secretAgentAccess: false,
    editorAllowOutsideProject: false,
    telemetryModelsEnabled: true,
    telemetryThemesConsentId: null,
    defaultAdvisor: false,
    defaultAutoThinking: true,
    modelFavorites: [],
    mcpDisabled: [],
    themeMode: "fixed",
    themeId: "graphite",
    lightThemeId: "versal-light",
    darkThemeId: "graphite",
    storedThemes: [],
    themeRepositories: [],
    officialThemes: true,
    fontFamilyId: "default",
    transcriptWidth: "standard",
    transcriptStyle: "clean",
    experimentsEnabled: false,
    autoresearchEnabled: false,
    routinesEnabled: true,
    persistentAgentsEnabled: false,
    agentsProtocol: 1,
    agentFeatures: {},
    swarmEnabled: true,
    swarmModels: {},
    chatToolOverrides: {},
    mcpDisabledServers: [],
    swarmDefaultSpendCapUsd: null,
    planReviewLoopMode: "off",
    routineWarnCostUsd: 1,
    routineMaxCostUsd: 5,
    councilEnabled: true,
    autoSettleMergedPullRequests: false,
    settledRetentionDays: 14,
    settledRetentionGraceFloorMs: 0,
    settledRetentionNoticeSeen: true,
    remoteVsCodeEnabled: false,
    voiceInputEnabled: true,
    sttModel: null,
    audioInputDevice: null,
    audioOutputDevice: null,
    glassChrome: true,
    keybindings: {},
    appUpdateCheckOnLaunch: true,
    appUpdateTrain: "stable",
    ompUpdateCheckOnLaunch: true,
    ompAutoUpgrade: false,
    dismissedAppUpdateVersion: null,
    dismissedOmpUpdateVersion: null,
    spawnGate: { model: null, advisorModel: null },
    fleetPlacement: "auto",
    renderUiAgentAccess: true,
    renderHtmlAgentAccess: true,
    sessionToolsAgentAccess: true,
    projectToolsAgentAccess: true,
    chatHostToolOverrides: {},
    fleetAgentHostTools: {},
    fleetExecEnabled: false,
    fleetExecCeiling: "off",
    fleetGrants: {},
    fleetPeers: [],
    fleetPendingReturnInvites: [],
    fleetProjectRoots: [],
    fleetMachineTags: {},
    fleetPending: [],
    fleetTerminals: [],
    swarms: [],
    planReviews: [],
  };
  const projected: BackendState = {
    ...(defaults as unknown as BackendState),
    telemetryThemesEnabled: false,
    nativeSharingEnabled: false,
    guestSession: {
      guestId: guest.guestId,
      shareId: guest.shareId,
      tabId: guest.tabId,
      role: guest.role,
      displayName: guest.displayName,
      hostLabel: guest.hostLabel,
    },
    projects:
      project !== null && project !== undefined && safeSession !== null
        ? [{ project: project.project, sessions: [safeSession] }]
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

function projectGuestSession(session: SessionSummary): SessionSummary {
  return {
    ...session,
    private: false,
    pinnedAtMs: null,
    snoozed: false,
    snoozedUntilMs: null,
    reminderAtMs: null,
    settledAtMs: null,
    routine: null,
    scheduledPrompt: null,
    heldPrompt: null,
    pullRequests: [],
    forkSourceTabId: null,
    movedTo: null,
    movedFrom: null,
  } as SessionSummary;
}
