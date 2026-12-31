import * as path from "node:path";
import {
  fleetMachineName,
  sessionToolDispatchRequest,
  formatFleetMachines,
  DEVICE_TOOL_NAME,
  THEME_LIST_TOOL_NAME,
  THEME_SET_TOOL_NAME,
  THEME_TOOL_NAME,
  ISSUE_DRAFT_TOOL_NAME,
  ISSUE_FILE_TOOL_NAME,
  parseThemeSetArgs,
  parseThemeToolArgs,
  type SaveStoredThemeResult,
  type ThemeApplyResult,
  type ThemeGateFailure,
  type ThemeList,
  type ThemeSetArgs,
  type ThemeSetOutcome,
  type ThemeSource,
  type ThemeToolArgs,
  type ThemeWriteSlot,
  HOST_NOTIFY_TOOL_NAME,
  ARTIFACT_CAPTURE_TOOL_NAME,
  ARTIFACTS_SPEC_RESOURCE_PATH,
  artifactsSpecDocument,
  type HostToolCall,
  HTML_ARTIFACT_TOOL_NAME,
  htmlArtifactResultText,
  parseHtmlArtifactArgs,
  OPENUI_SPEC_SECTIONS,
  OPENUI_TOOL_NAME,
  openUiResultText,
  openUiSpecDocument,
  openUiSpecSectionDocument,
  openUiSpecSectionResourcePath,
  parseOpenUiArgs,
  parseOpenUiSpecResourcePath,
  validateOpenUiProgram,
  GUIDE_SLUGS,
  parseGuideResourcePath,
  type GuideSlug,
  HOST_URI_SCHEME,
  hostToolErrorResult,
  hostToolTextResult,
  hostToolResult,
  hostUriErrorResult,
  hostUriReadResult,
  normalizeControlFrame,
  parseHostToolCall,
  parseHostToolCancel,
  parseHostUriCancel,
  parseHostUriRequest,
  parseFleetToolArguments,
  parseProjectToolArguments,
  parseSessionToolArguments,
  fleetChoiceText,
  parseHostUrl,
  parseDayParam,
  parseNativePlanApproval,
  parsePlanReviewTitle,
  parsePlanStatus,
  PLAN_STATUS_KEY,
  renderDayIndex,
  renderSessionSummary,
  obsidianIdFor,
  scanSecrets,
  validateVaultRoot,
  vaultAppend,
  vaultCreate,
  vaultDelete,
  vaultEdit,
  vaultLink,
  vaultList,
  vaultRead,
  vaultRefactor,
  type HostToolContent,
  vaultRename,
  vaultSearch,
  VAULT_WRITE_TOOLS,
  type FleetAgentUpdateAnswer,
  type FleetDispatchRequest,
  type FleetDispatchResult,
  type FleetDetachedExecStartOutcome,
  type FleetExecOutcome,
  type FleetExecPollOutcome,
  type FleetProjectManageOutcome,
  type FleetSendOutcome,
  type FleetFinishOutcome,
  type FleetSettleOutcome,
  type FleetStopOutcome,
  type FleetPullBranchOptions,
  type FleetPullBranchResult,
  fleetFinishText,
  type FleetToolExecArgs,
  type FleetToolExecPollArgs,
  type FleetToolProjectArgs,
  type ProjectAddToolArgs,
  type FleetToolSendArgs,
  type FleetToolFinishArgs,
  type FleetToolUpdateArgs,
  type FleetMachine,
  type ObsidianListEntry,
  type RootGuard,
  type VaultAction,
  type VaultCallContext,
  type VaultOutcome,
  type VaultRegistry,
  type VaultProjectIdentity,
  type VaultRegistryEntry,
  type VaultToolDetails,
  type SessionsResourceDeps,
  type HostUriContentType,
  type RpcFrame,
  ROUTINE_CREATE_TOOL_NAME,
  ROUTINE_UPDATE_TOOL_NAME,
  ROUTINE_LIST_TOOL_NAME,
  ROUTINE_REMOVE_TOOL_NAME,
  ROUTINE_RUN_NOW_TOOL_NAME,
  ROUTINE_DRY_RUN_TOOL_NAME,
  ROUTINE_TOOL_CATALOG_TOOL_NAME,
  ROUTINE_TEST_SCRIPT_TOOL_NAME,
  AGENTS_PROPOSE_CREATE_TOOL_NAME,
  AGENTS_UPDATE_TOOL_NAME,
  AGENTS_LIST_TOOL_NAME,
  parseAgentToolCreateArgs,
  parseAgentToolUpdateArgs,
  parseAgentToolListArgs,
  type AgentToolCreateArgs,
  type AgentToolUpdateArgs,
  type AgentToolListArgs,
  type AgentToolListEntry,
  type AgentToolUpdateOutcome,
  parseRoutineAgentCreateArgs,
  parseRoutineAgentUpdateArgs,
  parseRoutineAgentListArgs,
  parseRoutineAgentIdArgs,
  parseRoutineAgentDryRunArgs,
  parseRoutineTestScriptRequest,
  parseRoutineFocusUri,
  routineActiveRunTabIds,
  routineFocusUri,
  type RoutineAgentCreateArgs,
  type RoutineAgentUpdateArgs,
  type RoutineCatalogSnapshot,
  type RoutineDryRunRequest,
  type RoutineDryRunResult,
  type RoutineTestScriptRequest,
  type RoutineTestScriptResult,
  type RoutinesState,
  SWARM_COORDINATOR_TOOL_NAME,
  SWARM_POST_TOOL_NAME,
  SWARM_READ_TOOL_NAME,
  PLAN_ASK_PLANNER_TOOL_NAME,
  PLAN_SEND_BUILDER_TOOL_NAME,
  PLAN_REVIEW_COMPLETE_TOOL_NAME,
  SECRET_EXEC_TOOL_NAME,
  SECRET_HTTP_TOOL_NAME,
  parseSecretExecArgs,
  parseSecretHttpArgs,
  type SecretExecToolArgs,
  type SecretHttpToolArgs,
} from "@omp-ui/core";
import type { ConfinedPlanRead } from "./plan-file";
import type { ArtifactService } from "./artifact-service";
import { readArtifactDatasetFile } from "./artifact-dataset-file";
import type { IssueBridgeDeps } from "./issue-bridge";
import { FIREFOX_TOOL_NAME } from "@omp-ui/core/firefox-companion";
import { isSoloCanvasToolName } from "@omp-ui/core/solo-canvas-tools";

/**
 * omp 18.6.1 has no host-tool timer of its own: a request settles on a result,
 * abort, or stdin EOF. This watchdog is the UI's 60-second bound on a stuck
 * answerer. The pending map makes the watchdog and real answer exclusive.
 */
export const HOST_ANSWER_WATCHDOG_MS = 60_000;

/** Cap on remembered answered ids per tab (FIFO). The set fences the renderer's fallback stub out of double-answering; the cap keeps a long-lived process from growing it without bound. */
const ANSWERED_ID_CAP = 512;

export interface VaultTabContext {
  projectName: string | null;
  project: VaultProjectIdentity;
  pinnedVault: string | null;
  lineage: string;
}

export interface VaultBridgeDeps {
  context(tabId: string): VaultTabContext | null;
  registry(): VaultRegistry;
  guard(): RootGuard;
  obsidianList(): Promise<ObsidianListEntry[]>;
  appVersion: string;
  now(): Date;
  mainLog(line: string): void;
}

/** Session scheduling host-tool answerers (`omp-ui_session_*`, issues #899, #959, #978, #1400, #1629). */
export interface SessionDispatchBridgeDeps {
  /** Call-time authorization check: true when `tabId` is live with session tools registered. */
  isAllowed(tabId: string): boolean;
  machines(): Promise<FleetMachine[]>;
  /** Dispatches on behalf of the agent in `tabId`; the caller bounds it inside the answer watchdog. */
  dispatch(tabId: string, req: FleetDispatchRequest): Promise<FleetDispatchResult>;
  /** Status for a batch or dispatch; `waitMs` > 0 long-polls for a working session's next state change (issue #958). */
  status(sel: { batchId: string } | { dispatchId: string }, waitMs: number): Promise<string>;
  /** Sends one message into a session this tab dispatched (issue #959); refusals ride the outcome. */
  send(tabId: string, args: FleetToolSendArgs): Promise<FleetSendOutcome>;
  /** Cleans up an already-landed worktree session this tab dispatched (issue #978); refusals ride the outcome. */
  finish(tabId: string, args: FleetToolFinishArgs): Promise<FleetFinishOutcome>;
  /** Aborts the running turn of a session this tab dispatched (issue #1400); refusals ride the outcome. */
  stop(tabId: string, dispatchId: string): Promise<FleetStopOutcome>;
  /** Reaps a session this tab dispatched (issue #1400); refusals ride the outcome. */
  settle(tabId: string, dispatchId: string): Promise<FleetSettleOutcome>;
  /** Pulls a remote fleet session's worktree branch into the matching local checkout (Phase 6). */
  pull?: (
    dispatchId: string,
    localBranch?: string | null,
    opts?: FleetPullBranchOptions,
  ) => Promise<FleetPullBranchResult>;
}

/** Local project host-tool answerers (`omp-ui_project_*`, issues #1228, #1629; ADR-0099, ADR-0107). */
export interface ProjectBridgeDeps {
  /** Call-time authorization check: true when `tabId` is live with session/project tools registered. */
  isAllowed(tabId: string): boolean;
  /** Formats registered projects on this computer (and ready remote repository keys when remotes exist). */
  list(): Promise<string>;
  /** Card-gated register/clone on this computer (#1228, ADR-0099). */
  add(tabId: string, args: ProjectAddToolArgs, control: HostCallControl): Promise<FleetProjectManageOutcome>;
}

/** Remote fleet host management answerers (`omp-ui_fleet_*`, issues #901, #905, #1393, #1629; ADR-0062/0065/0107). */
export interface FleetBridgeDeps {
  /** Call-time authorization check: true when `tabId` is live with remote fleet host tools registered. */
  isAllowed(tabId: string): boolean;
  machines(): Promise<FleetMachine[]>;
  /** One bounded command on a member (issue #901); refusals ride the outcome. */
  exec(tabId: string, args: FleetToolExecArgs): Promise<FleetExecOutcome>;
  /** Starts a detached exec on a member (issue #905); refusals ride the outcome. */
  execDetach(tabId: string, args: FleetToolExecArgs): Promise<FleetDetachedExecStartOutcome>;
  /** Polls, or cancels, one detached exec this app started (issue #905). */
  execPoll(tabId: string, args: FleetToolExecPollArgs): Promise<FleetExecPollOutcome>;
  /** Rung-3 clone/register on a remote member (issue #901, #1629); refuses this computer. */
  projectManage(tabId: string, args: FleetToolProjectArgs): Promise<FleetProjectManageOutcome>;
  /** Fleet maintenance on a member (fleet remote version update); refusals ride the answer. */
  update(tabId: string, args: FleetToolUpdateArgs): Promise<FleetAgentUpdateAnswer>;
}

/** Card-gated ephemeral session secret answerers (ADR-0105). */
export interface SecretBridgeDeps {
  exec(
    tabId: string,
    args: SecretExecToolArgs,
    control: HostCallControl,
  ): Promise<{ ok: true; text: string } | { ok: false; error: string }>;
  http(
    tabId: string,
    args: SecretHttpToolArgs,
    control: HostCallControl,
  ): Promise<{ ok: true; text: string } | { ok: false; error: string }>;
}

export type GuideReadResult =
  | { ok: true; content: string }
  | { ok: false; error: string };

export interface HostBridgeDeps {
  /** Confined read of one plan artifact under the tab's lineage root. */
  readPlanFile: (root: string, absPath: string) => Promise<ConfinedPlanRead>;
  /** The validated snapshot while an HTML gate holds the plan (§5.4); null when no snapshot is held. */
  planSnapshot: (tabId: string, absPath: string) => { text: string; sourceHash: string } | null;
  /** The lineage confinement root for one tab; null when its record is gone. */
  planRoot: (tabId: string) => string | null;
  /** Posts one OS notification; returns the text the tool result reports back to the model. */
  notify: (tabId: string, title: string | null, message: string) => string;
  /** The tab's last capability-roster session id; null while no roster was published. */
  capabilitySessionId: (tabId: string) => string | null;
  log: (message: string) => void;
  vault?: VaultBridgeDeps;
  /** Owned-session records behind omp-ui://sessions; absent means the index is off. */
  sessions?: SessionsResourceDeps;
  /** The session scheduling tools' answerers (`omp-ui_session_*`); absent means they answer as unavailable. */
  sessionDispatch?: SessionDispatchBridgeDeps;
  /** The local project tools' answerers (`omp-ui_project_*`); absent means they answer as unavailable. */
  projects?: ProjectBridgeDeps;
  /** Call-time guards for `omp-ui_render_ui` and `omp-ui_render_html` (#1740); absent means allowed. */
  renderTools?: {
    isUiAllowed(tabId: string): boolean;
    isHtmlAllowed(tabId: string): boolean;
  };
  /** The remote fleet host tools' answerers (`omp-ui_fleet_*`); absent means they answer as unavailable. */
  fleet?: FleetBridgeDeps;
  /** The device host tool's answerer (#1006); absent means the device tool answers as unavailable. */
  device?: { run(tabId: string, args: unknown): Promise<{ content: HostToolContent[]; isError: boolean }> };
  firefox?: {
    run(
      tabId: string,
      args: unknown,
      signal: AbortSignal,
    ): Promise<{ content: HostToolContent[]; details: Record<string, unknown>; isError: boolean }>;
  };
  soloCanvas?: {
    run(
      tabId: string,
      call: HostToolCall,
      signal: AbortSignal,
    ): Promise<{ content: HostToolContent[]; details: Record<string, unknown>; isError?: boolean }>;
  };
  /** The theme host tools' answerers (#1168, #1175); absent means they answer as unavailable. */
  theme?: {
    save(tabId: string, args: ThemeToolArgs): Promise<SaveStoredThemeResult>;
    /** Paints a just-saved stored theme; null when it vanished from the registry. */
    apply(source: ThemeSource): Promise<ThemeApplyResult | null>;
    list(): Promise<ThemeList>;
    set(args: ThemeSetArgs): Promise<ThemeSetOutcome>;
  };
  /** The issue host tools' answerer (ADR-0095); absent means both answer as unavailable. */
  issues?: IssueBridgeDeps;
  /** The routine host tools' answerers (ADR-0100 amendments, #1311); absent means they answer as unavailable. */
  routines?: {
    create(tabId: string, args: RoutineAgentCreateArgs): Promise<{ id: string; name: string }>;
    update(tabId: string, args: RoutineAgentUpdateArgs): Promise<{ id: string; name: string; wasEnabled: boolean; enabled: boolean }>;
    /** Full host state behind `omp-ui_routines_list` (rides routines:getState). */
    state(): Promise<RoutinesState> | RoutinesState;
    /** Delete behind `omp-ui_routines_remove` (rides routines:remove). */
    remove(id: string): Promise<{ releasedSessions: number }> | { releasedSessions: number };
    /** Fire once behind `omp-ui_routines_run_now` (rides routines:runNow and its guards). */
    runNow(id: string): Promise<{ tabId: string; runId: string }>;
    /** Compiled-policy preview behind `omp-ui_routines_dry_run` (rides routines:dryRun). */
    dryRun(req: RoutineDryRunRequest): Promise<RoutineDryRunResult>;
    /** Exact tool keys behind `omp-ui_routines_tool_catalog` (rides routines:toolCatalog). */
    toolCatalog(projectCwd: string): Promise<RoutineCatalogSnapshot>;
    /** Attended hook test behind `omp-ui_routines_test_script` (rides routines:testScript). */
    testScript(input: RoutineTestScriptRequest): Promise<RoutineTestScriptResult>;
  };
  /** The agent-authoring tools' answerers (`omp-ui_agents_*`); absent means they answer as unavailable. Create is proposal-only: nothing writes until the human presses Create in the dialog. */
  agents?: {
    /** Stage a create proposal for the tab; refuses when the session is ineligible. */
    proposeCreate(tabId: string, args: AgentToolCreateArgs): Promise<{ ok: true } | { ok: false; error: string }>;
    /** Fenced identity edit on the local owner; returns the receipt fields the tool reports. */
    update(tabId: string, args: AgentToolUpdateArgs): Promise<AgentToolUpdateOutcome>;
    /** Read-only roster projection for the tool; refuses when the session is ineligible. */
    list(tabId: string, args: AgentToolListArgs): Promise<AgentToolListEntry[]>;
  };
  artifacts?: ArtifactService;
  /** Experimental /swarm host tools (ADR-0103, #1492); absent means swarm tools answer as unavailable. */
  swarm?: (
    tabId: string,
    sessionId: string | null,
    call: HostToolCall,
    control: HostCallControl,
  ) => Promise<{ ok: true; text: string } | { ok: false; error: string }>;
  /** Experimental linked plan-to-build review host tools (issue #1690). */
  planReview?: (
    tabId: string,
    sessionId: string | null,
    call: HostToolCall,
  ) => Promise<{ ok: true; text: string } | { ok: false; error: string }>;
  /** Card-gated ephemeral session secrets (ADR-0105); absent means secret tools answer as unavailable. */
  secrets?: SecretBridgeDeps;
  /** Session-aware on-demand guides behind `omp-ui://guide/<slug>` (#1656). */
  guide?: (tabId: string, slug: GuideSlug) => Promise<GuideReadResult> | GuideReadResult;
}

/** One line per gate failure, in English: the agent reads it to adjust and call again (#1168). */
function themeGateFailureLine(failure: ThemeGateFailure): string {
  switch (failure.kind) {
    case "contrast":
      return `${failure.label}: ${failure.ratio.toFixed(2)}:1, needs ${failure.min}:1`;
    case "planes":
      return `${failure.label}: two planes are the same colour`;
    case "signal":
      return `Agent activity colour must be a green (its hue is ${Math.round(failure.hue)}°; 100° to 200° is allowed).`;
  }
}

/** Outcome of this call's apply request (#1169): the write plus the post-write read for an honest reply. */
type ThemeApplyOutcome = "none" | { wrote: ThemeApplyResult; list: ThemeList } | "refused";

/**
 * What one paint actually shows, per #1176: fixed mode repaints everywhere; a
 * system-slot write only shows when its slot is the scheme's pick. Remote
 * clients follow their own prefers-color-scheme, which main cannot see, hence
 * "This host" for system writes — never "every window".
 */
function paintSentence(list: ThemeList, slot: ThemeWriteSlot, painting: boolean): string {
  if (slot === "themeId") return "Every connected client now paints it.";
  if (painting) return "This host shows it now; clients whose OS is in the other scheme keep their matching pick.";
  return `The OS on this host is in ${list.scheme} mode, so windows still show ${list.effectiveLabel}; pass mode:"fixed" to paint it now.`;
}

/** The omp-ui_theme_save answer for one save result: success text, or an error frame. */
function themeSaveAnswer(id: string, result: SaveStoredThemeResult, applied: ThemeApplyOutcome): RpcFrame {
  if (result.ok) {
    const applyText =
      applied === "refused"
        ? " apply refused: the theme is saved but was not applied."
        : applied === "none"
          ? " It is in Settings, Appearance; the user picks it to apply it."
          : ` ${paintSentence(applied.list, applied.wrote.slot, applied.wrote.painting)}`;
    return hostToolTextResult(id, `Saved theme "${result.source.label}" (id ${result.source.id}).${applyText}`);
  }
  if (result.reason === "gate") return hostToolErrorResult(id, result.failures.map(themeGateFailureLine).join("\n"));
  return hostToolErrorResult(id, `theme_save refused: ${result.message}`);
}

/** The omp-ui_theme_list body: the current appearance, then every theme on one line each. */
function renderThemeList(list: ThemeList): string {
  // A pre-existing pick naming an unresolvable id falls back to the raw id.
  const slotLine = (name: string, id: string | null): string =>
    `${name}: ${id === null ? "none" : `${id} — ${list.themes.find((theme) => theme.id === id)?.label ?? id}`}`;
  const lines = [
    `Mode: ${list.mode}; showing ${list.effectiveLabel} (this host's OS is ${list.scheme}).`,
    slotLine("fixed pick", list.slots.themeId),
    slotLine("light pick", list.slots.lightThemeId),
    slotLine("dark pick", list.slots.darkThemeId),
    `Backdrop motion: ${list.motion ? "on" : "off"}.`,
    "",
    ...list.themes.map(
      (theme) => `${theme.id} — ${theme.label} (${theme.dark ? "dark" : "light"}${theme.backdrop ? ", backdrop" : ""})`,
    ),
  ];
  return lines.join("\n");
}

/** The motion sentence, cost included while on (the #1168 floor is honest). */
function motionSentence(motion: boolean): string {
  return motion
    ? "Backdrop motion is on — animated scenes cost about 7 points of GPU while the window is visible."
    : "Backdrop motion is off.";
}

/** The omp-ui_theme_set answer for one outcome. */
function themeSetAnswer(id: string, outcome: ThemeSetOutcome): RpcFrame {
  if (!outcome.ok) return hostToolErrorResult(id, `theme_set refused: ${outcome.reason}`);
  const { list } = outcome;
  const parts: string[] = [];
  if (outcome.modeChanged) parts.push(`Theme mode is now ${list.mode}; showing ${list.effectiveLabel}.`);
  for (const slot of outcome.wrote) {
    const writtenId = list.slots[slot];
    // A system pick paints exactly when it is the current scheme's slot.
    const painting = slot === "themeId" || slot === (list.scheme === "dark" ? "darkThemeId" : "lightThemeId");
    parts.push(
      `Wrote ${writtenId ?? "none"} to the ${slot === "themeId" ? "fixed" : `${slot === "darkThemeId" ? "dark" : "light"} system`} pick. ${paintSentence(list, slot, painting)}`,
    );
  }
  if (outcome.motion !== null) parts.push(motionSentence(outcome.motion));
  return hostToolTextResult(id, parts.join("\n"));
}

interface PendingHostAnswer {
  tabId: string;
  timer: NodeJS.Timeout;
  /** Builds the kind's error result: a watchdog answer must pass omp's matching result guard. */
  buildError: (message: string) => RpcFrame;
  /** Aborted when omp stops waiting (cancel, exit) or the watchdog answers; never by a real answer. */
  abort: AbortController;
}

/**
 * One held host call's lifetime controls (#1228, ADR-0099): a request that
 * waits on a human answer suspends the 60 s watchdog, then rearms it for the
 * work that follows.
 */
export interface HostCallControl {
  /** Aborts when omp stops waiting: `host_tool_cancel`, tab exit, or a watchdog answer. */
  readonly signal: AbortSignal;
  /** Clears the 60 s watchdog while a human answers; no-op once settled. */
  suspendWatchdog(): void;
  /** Arms a fresh watchdog of `ms` with the same error builder; no-op once settled. */
  rearmWatchdog(ms: number): void;
}

/**
 * The main-process answerer for host frames (issue #688, ADR-0043). omp
 * routes `host_tool_call` / `host_uri_request` frames to the RPC client's
 * stdin reader, so whoever owns that process — main, never the renderer —
 * must answer each request exactly once. The bridge keeps the per-tab
 * answer bookkeeping: the pending map with its watchdog, the answered-id
 * set that fences the renderer's fallback stub, and the last observed plan
 * path `omp-ui://plan` resolves against; `omp-ui://sessions` reads the
 * owned-session records through `deps.sessions`.
 */
export class HostBridge {
  private readonly pending = new Map<string, PendingHostAnswer>();
  private readonly answered = new Map<string, Set<string>>();
  private readonly answeredOrder = new Map<string, string[]>();
  /** The plan path the tab last proposed, captured from its frames; absent until one does. */
  private readonly planPaths = new Map<string, string>();
  private readonly vaultTokens = new Map<string, Map<string, string>>();
  private readonly vaultWrites = new Map<string, number>();
  private readonly vaultCalls = new Map<string, Partial<Record<VaultAction, number>>>();
  private readonly directCalls = new Map<string, Map<string, string>>();
  private readonly consumedDirectCalls = new Map<string, Set<string>>();

  constructor(private readonly deps: HostBridgeDeps) {}

  /** Captures per-tab answer context from a frame BEFORE it is delivered or claimed. */
  noteFrame(tabId: string, frame: RpcFrame): void {
    if (frame.type === "turn_start") {
      this.vaultWrites.delete(tabId);
      this.resetDirectCalls(tabId);
    }
    if (frame.type === "response" && typeof frame.id === "string") {
      // A rejected registration means the model never sees the tool/scheme —
      // surface it once per spawn instead of letting the silence read as
      // success (the commands ride initialCommands, so this lands early).
      if (
        (frame.id === "omp-ui-host-tools-1" || frame.id === "omp-ui-host-uri-1") &&
        frame.success === false
      ) {
        this.deps.log(
          `host registration "${frame.id}" rejected: ${
            typeof frame.error === "string" ? frame.error : "unknown error"
          }`,
        );
      }
      return;
    }
    if (frame.type === "session_info_update" || frame.type === "config_update") {
      // The live session changed identity in place (`/new`, `/switch`,
      // `/branch`): the plan this tab proposed belongs to the predecessor,
      // exactly the roster-retirement rule of issue #374 — same frames, same
      // comparison, so the two can never disagree about what "changed" means.
      const observed = typeof frame.sessionId === "string" ? frame.sessionId : null;
      const retained = this.deps.capabilitySessionId(tabId);
      if (observed !== null && retained !== null && retained !== observed) {
        this.planPaths.delete(tabId);
        this.resetDirectCalls(tabId);
      }
      return;
    }
    const control = normalizeControlFrame(frame);
    if (control === null || control.kind !== "ext_request") return;
    if (control.method === "setStatus" && control.frame.statusKey === PLAN_STATUS_KEY) {
      // The arm's status publish carries the CURRENT plan path — the capture
      // that survives hibernate/resume, where no review frame replays.
      const status = parsePlanStatus(
        typeof control.frame.statusText === "string" ? control.frame.statusText : undefined,
      );
      if (status !== null && status.planAbsPath !== null) this.planPaths.set(tabId, status.planAbsPath);
      return;
    }
    if (control.method !== "select") return;
    const title = control.frame.title;
    if (typeof title !== "string") return;
    const review =
      parsePlanReviewTitle(title) ?? parseNativePlanApproval(control.frame);
    if (review === null || review.planAbsPath === null) return;
    this.planPaths.set(tabId, review.planAbsPath);
  }

  /** Drops every trace of one tab (exit, hibernate, delete). Pending answers are abandoned, never sent: the pipe is already gone. */
  forget(tabId: string): void {
    for (const [id, answer] of this.pending) {
      if (answer.tabId !== tabId) continue;
      clearTimeout(answer.timer);
      this.pending.delete(id);
      answer.abort.abort();
    }
    this.answered.delete(tabId);
    this.answeredOrder.delete(tabId);
    this.planPaths.delete(tabId);
    this.vaultTokens.delete(tabId);
    this.vaultWrites.delete(tabId);
    this.vaultCalls.delete(tabId);
    this.deps.issues?.forget?.(tabId);
    this.resetDirectCalls(tabId);
  }

  /** The ids already answered on this tab — the renderer fence's source. */
  answeredIds(tabId: string): ReadonlySet<string> {
    return this.answered.get(tabId) ?? new Set();
  }

  /** The last plan path observed for the tab; null when the tab never proposed one. */
  planPath(tabId: string): string | null {
    return this.planPaths.get(tabId) ?? null;
  }

  /** Detached lifetime action counts, safe for diagnostics consumers to mutate. */
  vaultCallCounts(): Record<string, Partial<Record<VaultAction, number>>> {
    return Object.fromEntries(Array.from(this.vaultCalls, ([tabId, counts]) => [tabId, { ...counts }]));
  }

  /**
   * Routes one inbound frame. Returns true when it was host traffic; every
   * branch answers, settles, or deliberately ignores exactly once. `send`
   * writes to THIS process's stdin — never the generic rpcSend seam, which
   * carries the renderer fence this bridge feeds.
   */
  route(tabId: string, frame: RpcFrame, send: (frame: RpcFrame) => void): boolean {
    this.observeDirectCalls(tabId, frame);
    const toolCall = parseHostToolCall(frame);
    if (toolCall !== null) {
      this.track(tabId, toolCall.id, send, (message) => hostToolErrorResult(toolCall.id, message));
      void this.answerTool(tabId, toolCall, send);
      return true;
    }
    const uriRequest = parseHostUriRequest(frame);
    if (uriRequest !== null) {
      this.track(tabId, uriRequest.id, send, (message) => hostUriErrorResult(uriRequest.id, message));
      void this.answerUri(tabId, uriRequest, send);
      return true;
    }
    const cancelId = parseHostToolCancel(frame) ?? parseHostUriCancel(frame);
    if (cancelId !== null) {
      this.settle(cancelId);
      return true;
    }
    return false;
  }

  private resetDirectCalls(tabId: string): void {
    this.directCalls.delete(tabId);
    this.consumedDirectCalls.delete(tabId);
  }

  /** Only model-visible root assistant toolCall blocks establish direct-call admission (#1127, ADR-0105). */
  private observeDirectCalls(tabId: string, frame: RpcFrame): void {
    if (frame.type === "turn_start") this.resetDirectCalls(tabId);
    if (frame.type === "session_info_update" || frame.type === "config_update") {
      const retained = this.deps.capabilitySessionId(tabId);
      if (typeof frame.sessionId === "string" && retained !== null && retained !== frame.sessionId) {
        this.resetDirectCalls(tabId);
      }
    }
    const remember = (raw: unknown): void => {
      if (
        !isArgumentRecord(raw) ||
        raw.type !== "toolCall" ||
        typeof raw.id !== "string" ||
        raw.id === "" ||
        (raw.name !== HTML_ARTIFACT_TOOL_NAME &&
          raw.name !== OPENUI_TOOL_NAME &&
          raw.name !== ARTIFACT_CAPTURE_TOOL_NAME &&
          raw.name !== SECRET_EXEC_TOOL_NAME &&
          raw.name !== SECRET_HTTP_TOOL_NAME &&
          raw.name !== FIREFOX_TOOL_NAME &&
          (typeof raw.name !== "string" || !isSoloCanvasToolName(raw.name)))
      ) {
        return;
      }
      const identity = JSON.stringify([raw.id, raw.name]);
      if (this.consumedDirectCalls.get(tabId)?.has(identity)) return;
      let calls = this.directCalls.get(tabId);
      if (calls === undefined) {
        calls = new Map();
        this.directCalls.set(tabId, calls);
      }
      calls.set(raw.id, raw.name);
    };
    if (frame.type === "message_start" || frame.type === "message_end") {
      const message = frame.message;
      if (!isArgumentRecord(message) || message.role !== "assistant" || !Array.isArray(message.content)) return;
      for (const block of message.content) remember(block);
    } else if (frame.type === "message_update") {
      const event = frame.assistantMessageEvent;
      if (!isArgumentRecord(event) || typeof event.contentIndex !== "number" || event.contentIndex < 0) return;
      if (event.type !== "toolcall_start" && event.type !== "toolcall_delta" && event.type !== "toolcall_end") return;
      const partial = isArgumentRecord(event.partial) ? event.partial : null;
      const content = Array.isArray(partial?.content) ? partial.content : [];
      remember(event.type === "toolcall_end" && isArgumentRecord(event.toolCall)
        ? event.toolCall
        : content[event.contentIndex] ?? (event.type === "toolcall_start" ? event.block : undefined));
    }
  }

  private consumeDirectCall(tabId: string, call: HostToolCall): boolean {
    if (call.toolCallId === null || this.directCalls.get(tabId)?.get(call.toolCallId) !== call.toolName) return false;
    this.directCalls.get(tabId)!.delete(call.toolCallId);
    let consumed = this.consumedDirectCalls.get(tabId);
    if (consumed === undefined) {
      consumed = new Set();
      this.consumedDirectCalls.set(tabId, consumed);
    }
    consumed.add(JSON.stringify([call.toolCallId, call.toolName]));
    return true;
  }

  /**
   * Marks the request main-owned and arms its watchdog. The ownership mark
   * is SYNCHRONOUS and precedes any await: the renderer's fallback stub
   * answers the instant the frame reaches it, so the rpcSend fence must see
   * the id before the stub's send can arrive — never only after main's real
   * (possibly file-reading) answer lands.
   */
  private track(
    tabId: string,
    id: string,
    send: (frame: RpcFrame) => void,
    buildError: (message: string) => RpcFrame,
  ): void {
    this.rememberAnswered(tabId, id);
    const entry: PendingHostAnswer = {
      tabId,
      timer: this.watchdog(id, send, HOST_ANSWER_WATCHDOG_MS),
      buildError,
      abort: new AbortController(),
    };
    this.pending.set(id, entry);
  }

  private watchdog(id: string, send: (frame: RpcFrame) => void, ms: number): NodeJS.Timeout {
    const timer = setTimeout(() => {
      const answer = this.pending.get(id);
      if (answer === undefined) return;
      this.pending.delete(id);
      answer.abort.abort();
      // The watchdog answers on the SAME send seam as every real answer, so
      // "exactly one result" holds even when a real answerer is stuck.
      send(answer.buildError("omp-ui could not answer this request in time"));
    }, ms);
    timer.unref();
    return timer;
  }

  /** The control for one tracked call; every method is a no-op once the entry is gone. */
  private callControl(id: string, send: (frame: RpcFrame) => void): HostCallControl {
    const entry = this.pending.get(id);
    const live = (): PendingHostAnswer | undefined => {
      const current = this.pending.get(id);
      return current !== undefined && current === entry ? current : undefined;
    };
    return {
      signal: entry?.abort.signal ?? AbortSignal.abort(),
      suspendWatchdog: () => {
        const current = live();
        if (current !== undefined) clearTimeout(current.timer);
      },
      rearmWatchdog: (ms) => {
        const current = live();
        if (current === undefined) return;
        clearTimeout(current.timer);
        current.timer = this.watchdog(id, send, ms);
      },
    };
  }

  /** Settles a pending request with its answer frame — once, by construction: the map entry is gone first, and only the taker reaches it. */
  private answer(id: string, frame: RpcFrame, send: (frame: RpcFrame) => void): void {
    const answer = this.pending.get(id);
    if (answer === undefined) return;
    clearTimeout(answer.timer);
    this.pending.delete(id);
    send(frame);
  }

  private settle(id: string): void {
    const answer = this.pending.get(id);
    if (answer === undefined) return;
    clearTimeout(answer.timer);
    this.pending.delete(id);
    answer.abort.abort();
    // A cancelled request is NOT answered — omp already stopped waiting.
    // The ownership mark from `track` still fences the renderer stub out.
  }

  private rememberAnswered(tabId: string, id: string): void {
    let ids = this.answered.get(tabId);
    if (ids === undefined) {
      ids = new Set();
      this.answered.set(tabId, ids);
      this.answeredOrder.set(tabId, []);
    }
    if (ids.has(id)) return;
    ids.add(id);
    const order = this.answeredOrder.get(tabId);
    if (order === undefined) return; // unreachable: every set has its order list
    order.push(id);
    while (order.length > ANSWERED_ID_CAP) {
      const oldest = order.shift();
      if (oldest !== undefined) ids.delete(oldest);
    }
  }

  private async answerTool(
    tabId: string,
    call: HostToolCall,
    send: (frame: RpcFrame) => void,
  ): Promise<void> {
    if ((call.toolName === HTML_ARTIFACT_TOOL_NAME || call.toolName === ARTIFACT_CAPTURE_TOOL_NAME) &&
        !this.consumeDirectCall(tabId, call)) {
      const label = call.toolName === HTML_ARTIFACT_TOOL_NAME ? "render_html" : "artifact_capture";
      this.answer(call.id, hostToolErrorResult(call.id,
        `${label} refused: call ${call.toolName} directly as its own tool call; calls from eval or subagents get no transcript card and cannot be kept.`), send);
      return;
    }
    if (call.toolName === FIREFOX_TOOL_NAME) {
      if (!this.consumeDirectCall(tabId, call)) {
        this.answer(
          call.id,
          hostToolErrorResult(
            call.id,
            `${FIREFOX_TOOL_NAME} refused: call ${FIREFOX_TOOL_NAME} directly as its own tool call; calls from eval, subagents, or wrappers are not permitted.`,
          ),
          send,
        );
        return;
      }
      const firefox = this.deps.firefox;
      if (firefox === undefined) {
        this.answer(call.id, hostToolErrorResult(call.id, "Firefox Companion is unavailable"), send);
        return;
      }
      const control = this.callControl(call.id, send);
      try {
        const res = await firefox.run(tabId, call.args, control.signal);
        this.answer(call.id, hostToolResult(call.id, res.content, res.details, res.isError), send);
      } catch (err) {
        this.answer(
          call.id,
          hostToolErrorResult(call.id, err instanceof Error ? err.message : String(err)),
          send,
        );
      }
      return;
    }
    if (isSoloCanvasToolName(call.toolName)) {
      if (!this.consumeDirectCall(tabId, call)) {
        this.answer(
          call.id,
          hostToolErrorResult(
            call.id,
            `${call.toolName} refused: call ${call.toolName} directly as its own tool call; calls from eval, subagents, or wrappers are not permitted.`,
          ),
          send,
        );
        return;
      }
      const soloCanvas = this.deps.soloCanvas;
      if (soloCanvas === undefined) {
        this.answer(call.id, hostToolErrorResult(call.id, "You + agent canvas is unavailable"), send);
        return;
      }
      const control = this.callControl(call.id, send);
      try {
        const res = await soloCanvas.run(tabId, call, control.signal);
        this.answer(call.id, hostToolResult(call.id, res.content, res.details, res.isError), send);
      } catch (err) {
        this.answer(
          call.id,
          hostToolErrorResult(call.id, err instanceof Error ? err.message : String(err)),
          send,
        );
      }
      return;
    }
    if (call.toolName === SECRET_EXEC_TOOL_NAME || call.toolName === SECRET_HTTP_TOOL_NAME) {
      if (!this.consumeDirectCall(tabId, call)) {
        this.answer(
          call.id,
          hostToolErrorResult(
            call.id,
            `${call.toolName} refused: call ${call.toolName} directly as its own tool call; calls from eval, subagents, or wrappers are not permitted.`,
          ),
          send,
        );
        return;
      }
      const secrets = this.deps.secrets;
      if (secrets === undefined) {
        this.answer(call.id, hostToolErrorResult(call.id, "session secret tools are unavailable"), send);
        return;
      }
      if (call.toolName === SECRET_EXEC_TOOL_NAME) {
        const parsed = parseSecretExecArgs(call.args);
        if (!parsed.ok) {
          this.answer(call.id, hostToolErrorResult(call.id, parsed.error), send);
          return;
        }
        try {
          const outcome = await secrets.exec(tabId, parsed.value, this.callControl(call.id, send));
          this.deps.log(
            `${SECRET_EXEC_TOOL_NAME} from ${tabId}: label=${parsed.value.name} cmd=${parsed.value.argv[0]} ${outcome.ok ? "ok" : "refused"}`,
          );
          this.answer(
            call.id,
            outcome.ok ? hostToolTextResult(call.id, outcome.text) : hostToolErrorResult(call.id, outcome.error),
            send,
          );
        } catch (error) {
          this.deps.log(`${SECRET_EXEC_TOOL_NAME} from ${tabId}: label=${parsed.value.name} error`);
          this.answer(
            call.id,
            hostToolErrorResult(call.id, error instanceof Error ? error.message : "secret exec failed"),
            send,
          );
        }
        return;
      }
      const parsed = parseSecretHttpArgs(call.args);
      if (!parsed.ok) {
        this.answer(call.id, hostToolErrorResult(call.id, parsed.error), send);
        return;
      }
      try {
        const outcome = await secrets.http(tabId, parsed.value, this.callControl(call.id, send));
        this.deps.log(
          `${SECRET_HTTP_TOOL_NAME} from ${tabId}: label=${parsed.value.name} target=${parsed.value.method} ${parsed.value.origin} ${outcome.ok ? "ok" : "refused"}`,
        );
        this.answer(
          call.id,
          outcome.ok ? hostToolTextResult(call.id, outcome.text) : hostToolErrorResult(call.id, outcome.error),
          send,
        );
      } catch (error) {
        this.deps.log(`${SECRET_HTTP_TOOL_NAME} from ${tabId}: label=${parsed.value.name} error`);
        this.answer(
          call.id,
          hostToolErrorResult(call.id, error instanceof Error ? error.message : "secret http failed"),
          send,
        );
      }
      return;
    }
    if (call.toolName.startsWith("omp-ui_vault_")) {
      const action = vaultAction(call.toolName);
      if (action === null) {
        this.answer(call.id, hostToolErrorResult(call.id, `unknown host tool "${call.toolName}"`), send);
        return;
      }
      await this.answerVault(tabId, call, action, send);
      return;
    }
    if (call.toolName.startsWith("omp-ui_session_")) {
      await this.answerSessionDispatch(tabId, call, send);
      return;
    }
    if (call.toolName.startsWith("omp-ui_project_")) {
      await this.answerProject(tabId, call, send);
      return;
    }
    if (call.toolName.startsWith("omp-ui_fleet_")) {
      await this.answerFleet(tabId, call, send);
      return;
    }
    if (call.toolName === DEVICE_TOOL_NAME) {
      const device = this.deps.device;
      if (device === undefined) {
        this.answer(call.id, hostToolErrorResult(call.id, "device tools are unavailable"), send);
        return;
      }
      const { content, isError } = await device.run(tabId, call.args);
      this.answer(call.id, hostToolResult(call.id, content, {}, isError), send);
      return;
    }
    if (call.toolName === ARTIFACT_CAPTURE_TOOL_NAME) {
      try {
        if (!this.deps.artifacts?.enabled) throw new Error("Artifact library is disabled");
        const capture = this.deps.artifacts.stageCapture({ tabId, toolCallId: call.toolCallId, args: call.args });
        const details = capture.status === "captured"
          ? {version: 1, status: "captured", captureId: capture.captureId, artifactId: capture.artifactId, refreshRequestId: capture.refreshRequestId}
          : {version: 1, status: "failed", artifactId: capture.artifactId, refreshRequestId: capture.refreshRequestId, message: capture.message};
        this.answer(call.id, hostToolResult(call.id, [{type: "text", text: capture.status === "captured"
          ? "Capture staged for human review. No accepted data was changed."
          : `Capture failed. Last accepted data and capture dates are unchanged: ${capture.message}`}], {artifactCapture: details}), send);
      } catch (error) {
        this.answer(call.id, hostToolErrorResult(call.id, `artifact_capture refused: ${error instanceof Error ? error.message : "unavailable"}`), send);
      }
      return;
    }
    if (call.toolName === HTML_ARTIFACT_TOOL_NAME) {
      if (this.deps.renderTools && !this.deps.renderTools.isHtmlAllowed(tabId)) {
        this.answer(
          call.id,
          hostToolErrorResult(call.id, "render_html refused: HTML artifacts are disabled for this session"),
          send,
        );
        return;
      }
      const pending = this.pending.get(call.id);
      const parsed = parseHtmlArtifactArgs(call.args);
      if (!parsed.ok) {
        this.answer(call.id, hostToolErrorResult(call.id, `render_html refused: ${parsed.reason}`), send);
        return;
      }
      try {
        if (this.deps.artifacts?.enabled) {
          const authorizeRequest = (): void => {
            if (pending === undefined || this.pending.get(call.id) !== pending) throw new Error("Artifact request is no longer pending");
          };
          const draft = await this.deps.artifacts.stageRender({ tabId, toolCallId: call.toolCallId, args: call.args,
            materialize: (args, localRoot, context) => this.materializeRenderArgs(args, localRoot, context, "html"), authorizeRequest });
          if (pending === undefined || this.pending.get(call.id) !== pending) return;
          this.answer(call.id, hostToolResult(call.id, [{ type: "text", text: htmlArtifactResultText(parsed.args) }],
            { artifactDraft: { version: 1, draftId: draft.draftId, sourceHash: draft.source.sourceHash } }), send);
        } else if (call.args !== null && typeof call.args === "object" && "artifact" in call.args) {
          this.answer(call.id, hostToolErrorResult(call.id, "render_html refused: Artifact library is disabled"), send);
        } else {
          this.answer(call.id, hostToolTextResult(call.id, htmlArtifactResultText(parsed.args)), send);
        }
      } catch (error) {
        if (pending === undefined || this.pending.get(call.id) !== pending) return;
        this.answer(call.id, hostToolErrorResult(call.id, `render_html refused: ${error instanceof Error ? error.message : "unavailable"}`), send);
      }
      return;
    }
    if (call.toolName === OPENUI_TOOL_NAME) {
      if (this.deps.renderTools && !this.deps.renderTools.isUiAllowed(tabId)) {
        this.answer(
          call.id,
          hostToolErrorResult(call.id, "render_ui refused: OpenUI cards are disabled for this session"),
          send,
        );
        return;
      }
      const pending = this.pending.get(call.id);
      if (!this.consumeDirectCall(tabId, call)) {
        this.answer(
          call.id,
          hostToolErrorResult(
            call.id,
            "render_ui refused: call omp-ui_render_ui directly as its own tool call; calls from eval or subagents get no transcript card.",
          ),
          send,
        );
        return;
      }
      try {
        const parsed = parseOpenUiArgs(call.args);
        if (!parsed.ok) {
          this.answer(call.id, hostToolErrorResult(call.id, `render_ui refused: ${parsed.reason}`), send);
          return;
        }
        const allowedQueryTools = parsed.args.artifact
          ? parsed.args.artifact.datasets.map((d) => d.id)
          : undefined;
        const validated = validateOpenUiProgram(
          parsed.args.ui,
          allowedQueryTools !== undefined ? { allowedQueryTools } : undefined,
        );
        if (!validated.ok) {
          this.answer(call.id, hostToolErrorResult(call.id, `render_ui refused: ${validated.reason}`), send);
          return;
        }
        if (this.deps.artifacts?.enabled) {
          const authorizeRequest = (): void => {
            if (pending === undefined || this.pending.get(call.id) !== pending) throw new Error("Artifact request is no longer pending");
          };
          const draft = await this.deps.artifacts.stageRender({
            tabId,
            toolCallId: call.toolCallId,
            args: call.args,
            format: "openui",
            materialize: (args, localRoot, context) => this.materializeRenderArgs(args, localRoot, context, "openui"),
            authorizeRequest,
          });
          if (pending === undefined || this.pending.get(call.id) !== pending) return;
          this.answer(
            call.id,
            hostToolResult(
              call.id,
              [{ type: "text", text: openUiResultText(parsed.args, validated.warnings.length) }],
              { artifactDraft: { version: 1, draftId: draft.draftId, sourceHash: draft.source.sourceHash } },
            ),
            send,
          );
        } else if (parsed.args.artifact !== undefined) {
          this.answer(call.id, hostToolErrorResult(call.id, "render_ui refused: Artifact library is disabled"), send);
        } else {
          this.answer(call.id, hostToolTextResult(call.id, openUiResultText(parsed.args, validated.warnings.length)), send);
        }
      } catch (error) {
        if (pending === undefined || this.pending.get(call.id) !== pending) return;
        this.answer(
          call.id,
          hostToolErrorResult(call.id, `render_ui refused: ${error instanceof Error ? error.message : "validation failed"}`),
          send,
        );
      }
      return;
    }
    if (call.toolName === THEME_TOOL_NAME) {
      const pending = this.pending.get(call.id);
      const parsed = parseThemeToolArgs(call.args);
      if (!parsed.ok) {
        this.answer(call.id, hostToolErrorResult(call.id, `theme_save refused: ${parsed.reason}`), send);
        return;
      }
      const theme = this.deps.theme;
      if (theme === undefined) {
        this.answer(call.id, hostToolErrorResult(call.id, "theme tools are unavailable"), send);
        return;
      }
      let frame: RpcFrame;
      try {
        const result = await theme.save(tabId, parsed.args);
        // The agent's apply flag (#1169) is consented in conversation; main
        // only paints a theme the gate just accepted. A failed apply still
        // reports the save: the theme exists, the user can pick it by hand.
        let applied: ThemeApplyOutcome = "none";
        if (result.ok && parsed.args.apply === true) {
          const wrote = await theme.apply(result.source).catch(() => null);
          applied = wrote === null ? "refused" : { wrote, list: await theme.list() };
        }
        frame = themeSaveAnswer(call.id, result, applied);
      } catch (error) {
        frame = hostToolErrorResult(call.id, `theme_save refused: ${error instanceof Error ? error.message : "unavailable"}`);
      }
      if (pending === undefined || this.pending.get(call.id) !== pending) return;
      this.answer(call.id, frame, send);
      return;
    }
    if (call.toolName === THEME_LIST_TOOL_NAME || call.toolName === THEME_SET_TOOL_NAME) {
      const label = call.toolName === THEME_LIST_TOOL_NAME ? "theme_list" : "theme_set";
      let parsed: { ok: true; args: ThemeSetArgs } | null = null;
      if (call.toolName === THEME_SET_TOOL_NAME) {
        const result = parseThemeSetArgs(call.args);
        if (!result.ok) {
          this.answer(call.id, hostToolErrorResult(call.id, `theme_set refused: ${result.reason}`), send);
          return;
        }
        parsed = result;
      }
      const theme = this.deps.theme;
      if (theme === undefined) {
        this.answer(call.id, hostToolErrorResult(call.id, "theme tools are unavailable"), send);
        return;
      }
      let frame: RpcFrame;
      try {
        frame =
          parsed === null
            ? hostToolTextResult(call.id, renderThemeList(await theme.list()))
            : themeSetAnswer(call.id, await theme.set(parsed.args));
      } catch (error) {
        frame = hostToolErrorResult(call.id, `${label} refused: ${error instanceof Error ? error.message : "unavailable"}`);
      }
      this.answer(call.id, frame, send);
      return;
    }
    if (call.toolName === ISSUE_DRAFT_TOOL_NAME || call.toolName === ISSUE_FILE_TOOL_NAME) {
      const issues = this.deps.issues;
      if (issues === undefined) {
        this.answer(call.id, hostToolErrorResult(call.id, "issue tools are unavailable"), send);
        return;
      }
      const label = call.toolName === ISSUE_DRAFT_TOOL_NAME ? "issue_draft" : "issue_file";
      let frame: RpcFrame;
      try {
        const outcome =
          call.toolName === ISSUE_DRAFT_TOOL_NAME
            ? await issues.draft(tabId, call.args)
            : await issues.file(tabId, call.args);
        frame = outcome.ok
          ? hostToolTextResult(call.id, outcome.text)
          : hostToolErrorResult(call.id, `${label} refused: ${outcome.reason}`);
      } catch (error) {
        frame = hostToolErrorResult(call.id, `${label} refused: ${error instanceof Error ? error.message : "unavailable"}`);
      }
      this.answer(call.id, frame, send);
      return;
    }
    if (
      call.toolName === ROUTINE_CREATE_TOOL_NAME ||
      call.toolName === ROUTINE_UPDATE_TOOL_NAME ||
      call.toolName === ROUTINE_LIST_TOOL_NAME ||
      call.toolName === ROUTINE_REMOVE_TOOL_NAME ||
      call.toolName === ROUTINE_RUN_NOW_TOOL_NAME ||
      call.toolName === ROUTINE_DRY_RUN_TOOL_NAME ||
      call.toolName === ROUTINE_TOOL_CATALOG_TOOL_NAME ||
      call.toolName === ROUTINE_TEST_SCRIPT_TOOL_NAME
    ) {
      const routines = this.deps.routines;
      if (routines === undefined) {
        this.answer(call.id, hostToolErrorResult(call.id, "routine tools are unavailable"), send);
        return;
      }
      const label = call.toolName.replace("omp-ui_", "");
      let frame: RpcFrame;
      try {
        if (call.toolName === ROUTINE_UPDATE_TOOL_NAME) {
          const args = parseRoutineAgentUpdateArgs(call.args);
          // routinePatchFromAgentUpdate forces enabled:false unless the user explicitly asked to arm.
          const updated = await routines.update(tabId, args);
          frame = hostToolTextResult(call.id, [
            updated.wasEnabled && !updated.enabled
              ? `Updated routine "${updated.name}" (id ${updated.id}). This routine was enabled and is now disabled.`
              : `Updated routine "${updated.name}" (id ${updated.id}).`,
            `[Review "${updated.name}" in Routines](${routineFocusUri(updated.id)})`,
            updated.enabled
              ? "It is enabled and will fire on schedule — the user asked to arm it."
              : "It was saved disabled — tell the user any agent edit without an explicit enabled field disarms scheduled firing and they must turn the enable switch back on (or ask you to pass enabled:true).",
          ].join("\n"));
        } else if (call.toolName === ROUTINE_CREATE_TOOL_NAME) {
          const args = parseRoutineAgentCreateArgs(call.args);
          const created = await routines.create(tabId, args);
          // The create path forces enabled: false (core routineInputFromAgentCreate).
          frame = hostToolTextResult(call.id, [
            `Created routine "${created.name}" (id ${created.id}) as a disabled draft.`,
            `[Review "${created.name}" in Routines](${routineFocusUri(created.id)})`,
            "It will not run until the user opens it and turns on the enable switch. Tell the user routine authoring always lands disabled and they must review and enable it.",
          ].join("\n"));
        } else if (call.toolName === ROUTINE_LIST_TOOL_NAME) {
          const args = parseRoutineAgentListArgs(call.args);
          const state = await routines.state();
          frame = hostToolTextResult(
            call.id,
            JSON.stringify(
              args.id === undefined
                ? state
                : {
                    routine: state.routines.find((routine) => routine.id === args.id) ?? null,
                    runs: state.runs.filter((row) => row.routineId === args.id),
                    activeRunTabId: state.activeRunTabId,
                    activeRunTabIds: routineActiveRunTabIds(state),
                  },
            ),
          );
        } else if (call.toolName === ROUTINE_REMOVE_TOOL_NAME) {
          const id = parseRoutineAgentIdArgs(call.args, "remove");
          const { releasedSessions } = await routines.remove(id);
          frame = hostToolTextResult(
            call.id,
            `Deleted routine ${id}.${releasedSessions > 0 ? ` Released the routine marker on ${releasedSessions} surviving session(s).` : ""}`,
          );
        } else if (call.toolName === ROUTINE_RUN_NOW_TOOL_NAME) {
          const id = parseRoutineAgentIdArgs(call.args, "runNow");
          const { tabId: runTabId, runId } = await routines.runNow(id);
          frame = hostToolTextResult(call.id, `Started routine ${id} now: run ${runId} in session ${runTabId}.`);
        } else if (call.toolName === ROUTINE_DRY_RUN_TOOL_NAME) {
          const args = parseRoutineAgentDryRunArgs(call.args);
          frame = hostToolTextResult(call.id, JSON.stringify(await routines.dryRun(args)));
        } else if (call.toolName === ROUTINE_TOOL_CATALOG_TOOL_NAME) {
          const record: Record<string, unknown> =
            call.args !== null && typeof call.args === "object" ? (call.args as Record<string, unknown>) : {};
          if (Object.keys(record).some((key) => key !== "projectCwd")) {
            throw new Error("routine tool-catalog arguments only accept projectCwd");
          }
          if (typeof record.projectCwd !== "string" || record.projectCwd.trim() === "") {
            throw new Error("projectCwd must be a non-empty path");
          }
          frame = hostToolTextResult(call.id, JSON.stringify(await routines.toolCatalog(record.projectCwd)));
        } else {
          const req = parseRoutineTestScriptRequest(call.args);
          frame = hostToolTextResult(call.id, JSON.stringify(await routines.testScript(req)));
        }
      } catch (error) {
        frame = hostToolErrorResult(call.id, `${label} refused: ${error instanceof Error ? error.message : "unavailable"}`);
      }
      this.answer(call.id, frame, send);
      return;
    }
    if (
      call.toolName === AGENTS_PROPOSE_CREATE_TOOL_NAME ||
      call.toolName === AGENTS_UPDATE_TOOL_NAME ||
      call.toolName === AGENTS_LIST_TOOL_NAME
    ) {
      const agents = this.deps.agents;
      if (agents === undefined) {
        this.answer(call.id, hostToolErrorResult(call.id, "persistent agent tools are unavailable"), send);
        return;
      }
      const label = call.toolName.replace("omp-ui_", "");
      let frame: RpcFrame;
      try {
        if (call.toolName === AGENTS_PROPOSE_CREATE_TOOL_NAME) {
          const args = parseAgentToolCreateArgs(call.args);
          const staged = await agents.proposeCreate(tabId, args);
          if (!staged.ok) {
            frame = hostToolErrorResult(call.id, `agent proposal refused: ${staged.error}`);
          } else {
            frame = hostToolTextResult(call.id, [
              `Staged a proposal for agent "${args.name}" — the New agent form opens with your draft filled in as soon as this session is active.`,
              "Nothing exists yet: the user must review and press Create in the Team view. Never claim an agent was created until the user says they did.",
            ].join("\n"));
          }
        } else if (call.toolName === AGENTS_UPDATE_TOOL_NAME) {
          const args = parseAgentToolUpdateArgs(call.args);
          const outcome = await agents.update(tabId, args);
          if (!outcome.ok) {
            frame = hostToolErrorResult(call.id, `agent update refused: ${outcome.error}`);
          } else {
            frame = hostToolTextResult(call.id, [
              `Updated agent "${outcome.name}" (id ${outcome.agentId}); it is now at revision ${outcome.revision}.`,
              outcome.forcedPause
                ? "This changed behavioral fields, so the agent was paused; the user must resume it deliberately in Team."
                : outcome.state === "paused"
                  ? "The agent is paused; the user must resume it deliberately in Team."
                  : "The agent stays active.",
            ].join("\n"));
          }
        } else {
          const args = parseAgentToolListArgs(call.args);
          const entries = await agents.list(tabId, args);
          frame = hostToolTextResult(call.id, JSON.stringify(entries));
        }
      } catch (error) {
        frame = hostToolErrorResult(call.id, `${label} refused: ${error instanceof Error ? error.message : "unavailable"}`);
      }
      this.answer(call.id, frame, send);
      return;
    }
    if (
      call.toolName === SWARM_COORDINATOR_TOOL_NAME ||
      call.toolName === SWARM_POST_TOOL_NAME ||
      call.toolName === SWARM_READ_TOOL_NAME
    ) {
      const swarm = this.deps.swarm;
      if (swarm === undefined) {
        this.answer(call.id, hostToolErrorResult(call.id, "swarm tools are unavailable"), send);
        return;
      }
      let frame: RpcFrame;
      try {
        const outcome = await swarm(tabId, this.deps.capabilitySessionId(tabId), call, this.callControl(call.id, send));
        frame = outcome.ok
          ? hostToolTextResult(call.id, outcome.text)
          : hostToolErrorResult(call.id, outcome.error);
      } catch (error) {
        frame = hostToolErrorResult(
          call.id,
          error instanceof Error ? error.message : "swarm tool failed",
        );
      }
      this.answer(call.id, frame, send);
      return;
    }
    if (
      call.toolName === PLAN_ASK_PLANNER_TOOL_NAME ||
      call.toolName === PLAN_SEND_BUILDER_TOOL_NAME ||
      call.toolName === PLAN_REVIEW_COMPLETE_TOOL_NAME
    ) {
      const planReview = this.deps.planReview;
      if (planReview === undefined) {
        this.answer(call.id, hostToolErrorResult(call.id, "linked plan review tools are unavailable"), send);
        return;
      }
      let frame: RpcFrame;
      try {
        const outcome = await planReview(tabId, this.deps.capabilitySessionId(tabId), call);
        frame = outcome.ok
          ? hostToolTextResult(call.id, outcome.text)
          : hostToolErrorResult(call.id, outcome.error);
      } catch (error) {
        frame = hostToolErrorResult(
          call.id,
          error instanceof Error ? error.message : "linked plan review tool failed",
        );
      }
      this.answer(call.id, frame, send);
      return;
    }
    if (call.toolName !== HOST_NOTIFY_TOOL_NAME) {
      this.answer(call.id, hostToolErrorResult(call.id, `unknown host tool "${call.toolName}"`), send);
      return;
    }
    const record: Record<string, unknown> =
      call.args !== null && typeof call.args === "object" ? (call.args as Record<string, unknown>) : {};
    const message = typeof record.message === "string" ? record.message : "";
    if (message.trim() === "") {
      this.answer(call.id, hostToolErrorResult(call.id, "notify requires a non-empty message"), send);
      return;
    }
    const title = typeof record.title === "string" && record.title.trim() !== "" ? record.title : null;
    let text: string;
    try {
      text = this.deps.notify(tabId, title, message);
    } catch (error) {
      this.deps.log(`host notify failed: ${String(error)}`);
      this.answer(call.id, hostToolErrorResult(call.id, "omp-ui could not post the notification"), send);
      return;
    }
    this.answer(call.id, hostToolTextResult(call.id, text), send);
  }

  private async materializeRenderArgs(
    args: unknown,
    localRoot: string,
    context: { signal: AbortSignal; authorize(): void },
    format: "html" | "openui",
  ): Promise<unknown> {
    const parsed = format === "openui" ? parseOpenUiArgs(args) : parseHtmlArtifactArgs(args);
    if (!parsed.ok) throw new Error(parsed.reason);
    const artifact = parsed.args.artifact;
    if (artifact === undefined) return args;
    const datasets = [];
    for (const dataset of artifact.datasets) {
      if (typeof dataset.valueFile === "string") {
        const { valueFile, ...inline } = dataset;
        const value = await readArtifactDatasetFile(localRoot, valueFile, context);
        datasets.push({ ...inline, value });
      } else datasets.push(dataset);
    }
    return { ...args as Record<string, unknown>, artifact: { ...artifact, datasets } };
  }

  private async answerSessionDispatch(
    tabId: string,
    call: { id: string; toolName: string; args: unknown },
    send: (frame: RpcFrame) => void,
  ): Promise<void> {
    const pending = this.pending.get(call.id);
    const retained = (): boolean => pending !== undefined && this.pending.get(call.id) === pending;
    const reply = (frame: RpcFrame): void => {
      if (retained()) this.answer(call.id, frame, send);
    };
    const deps = this.deps.sessionDispatch;
    if (deps === undefined || !deps.isAllowed(tabId)) {
      reply(hostToolErrorResult(call.id, "session dispatch tools are not available in this session"));
      return;
    }
    const parsed = parseSessionToolArguments(call.toolName, call.args);
    if (!parsed.ok) {
      reply(hostToolErrorResult(call.id, parsed.reason));
      return;
    }
    try {
      if (parsed.tool === "status") {
        const text = await deps.status(parsed.selector, parsed.waitMs);
        reply(hostToolTextResult(call.id, text));
        return;
      }
      if (parsed.tool === "send") {
        const outcome = await deps.send(tabId, parsed.args);
        // Dispatch id and status only — the message never reaches the log.
        this.deps.log(`omp-ui_session_send from ${tabId}: ${parsed.args.dispatchId} ${outcome.status}`);
        const text =
          outcome.status === "delivered"
            ? `delivered to dispatch ${parsed.args.dispatchId}`
            : outcome.status === "queued"
              ? `queued — ${outcome.detail}`
              : `refused — ${outcome.reason}`;
        reply(hostToolTextResult(call.id, text));
        return;
      }
      if (parsed.tool === "finish") {
        const outcome = await deps.finish(tabId, parsed.args);
        this.deps.log(`omp-ui_session_finish from ${tabId}: ${parsed.args.dispatchId} ${outcome.status}`);
        reply(hostToolTextResult(call.id, fleetFinishText(`dispatch ${parsed.args.dispatchId}`, outcome)));
        return;
      }
      if (parsed.tool === "stop") {
        const outcome = await deps.stop(tabId, parsed.args.dispatchId);
        this.deps.log(`omp-ui_session_stop from ${tabId}: ${parsed.args.dispatchId} ${outcome.status}`);
        reply(hostToolTextResult(call.id, outcome.status === "refused" ? `refused — ${outcome.reason}` : `stopped: ${outcome.status}`));
        return;
      }
      if (parsed.tool === "settle") {
        const outcome = await deps.settle(tabId, parsed.args.dispatchId);
        this.deps.log(`omp-ui_session_settle from ${tabId}: ${parsed.args.dispatchId} ${outcome.status}`);
        reply(hostToolTextResult(call.id, outcome.status === "refused" ? `refused — ${outcome.reason}` : `settled`));
        return;
      }
      if (parsed.tool === "pull") {
        if (deps.pull === undefined) {
          reply(hostToolErrorResult(call.id, "branch pull is not available in this session"));
          return;
        }
        const outcome = await deps.pull(parsed.args.dispatchId, parsed.args.localBranch, {
          includeDirty: parsed.args.includeDirty,
        });
        this.deps.log(`omp-ui_session_pull from ${tabId}: ${parsed.args.dispatchId} ${outcome.ok ? "ok" : "refused"}`);
        if (!outcome.ok) {
          reply(hostToolTextResult(call.id, `refused — ${outcome.reason}`));
          return;
        }
        const lines = [
          `Pulled branch ${outcome.localBranch} (${outcome.headSha.slice(0, 12)}) into ${outcome.localCheckout}.`,
        ];
        if (outcome.warning !== null) lines.push(`Warning: ${outcome.warning}`);
        reply(hostToolTextResult(call.id, lines.join("\n")));
        return;
      }
      const machines = await deps.machines();
      if (!retained()) return;
      const translated = sessionToolDispatchRequest(parsed.args, machines);
      if (!translated.ok) {
        reply(hostToolErrorResult(call.id, translated.reason));
        return;
      }
      const result = await deps.dispatch(tabId, translated.request);
      // Ids and statuses only — the prompt never reaches the log.
      this.deps.log(
        `omp-ui_session_dispatch from ${tabId}: ${result.outcomes.map((o) => `${o.machineKey}=${o.status}`).join(", ") || "no targets"}`,
      );
      const autoCheckout = parsed.args.workspace === null && translated.request.workspace === "checkout";
      const lines = result.outcomes.map((o) => {
        const machine = machines.find((m) => m.key === o.machineKey);
        const name = machine === undefined ? o.machineKey : fleetMachineName(machine);
        const detail =
          o.status === "started"
            ? `tab ${o.tabId}${fleetChoiceText(o.choice)}${autoCheckout ? "; project directory (not a git repo)" : ""}`
            : o.message;
        return `- ${name}: ${o.status} (${detail}); dispatchId ${o.dispatchId}`;
      });
      const poll = `omp-ui wakes this session with a Fleet result when each dispatched session finishes; you may end your turn. To check sooner, call omp-ui_session_status with ${result.batchId !== null ? `batchId ${result.batchId}` : "the dispatchId"} and waitMs. Do not dispatch again.`;
      reply(
        hostToolTextResult(
          call.id,
          [`Batch: ${result.batchId ?? "none (single dispatch)"}`, ...lines, "", poll].join("\n"),
        ),
      );
    } catch (error) {
      reply(hostToolErrorResult(call.id, `omp-ui could not complete the session call (${error instanceof Error ? error.message : String(error)})`));
    }
  }

  private async answerProject(
    tabId: string,
    call: { id: string; toolName: string; args: unknown },
    send: (frame: RpcFrame) => void,
  ): Promise<void> {
    const pending = this.pending.get(call.id);
    const retained = (): boolean => pending !== undefined && this.pending.get(call.id) === pending;
    const reply = (frame: RpcFrame): void => {
      if (retained()) this.answer(call.id, frame, send);
    };
    const deps = this.deps.projects;
    if (deps === undefined || !deps.isAllowed(tabId)) {
      reply(hostToolErrorResult(call.id, "project tools are not available in this session"));
      return;
    }
    const parsed = parseProjectToolArguments(call.toolName, call.args);
    if (!parsed.ok) {
      reply(hostToolErrorResult(call.id, parsed.reason));
      return;
    }
    try {
      if (parsed.tool === "list") {
        const text = await deps.list();
        reply(hostToolTextResult(call.id, text));
        return;
      }
      const outcome = await deps.add(tabId, parsed.args, this.callControl(call.id, send));
      this.deps.log(
        `omp-ui_project_add from ${tabId}: ${parsed.args.verb} ${outcome.status}${outcome.status === "refused" ? ` (${outcome.reason})` : ""}`,
      );
      if (outcome.status === "refused") {
        reply(hostToolTextResult(call.id, `refused — ${outcome.reason}`));
        return;
      }
      reply(
        hostToolTextResult(
          call.id,
          `${parsed.args.verb} accepted: ${outcome.path}${outcome.headCommit === null ? "" : ` (HEAD ${outcome.headCommit})`}`,
        ),
      );
    } catch (error) {
      reply(hostToolErrorResult(call.id, `omp-ui could not complete the project call (${error instanceof Error ? error.message : String(error)})`));
    }
  }

  private async answerFleet(
    tabId: string,
    call: { id: string; toolName: string; args: unknown },
    send: (frame: RpcFrame) => void,
  ): Promise<void> {
    const pending = this.pending.get(call.id);
    const retained = (): boolean => pending !== undefined && this.pending.get(call.id) === pending;
    const reply = (frame: RpcFrame): void => {
      if (retained()) this.answer(call.id, frame, send);
    };
    const deps = this.deps.fleet;
    if (deps === undefined || !deps.isAllowed(tabId)) {
      reply(hostToolErrorResult(call.id, "fleet host tools are not available in this session"));
      return;
    }
    const parsed = parseFleetToolArguments(call.toolName, call.args);
    if (!parsed.ok) {
      reply(hostToolErrorResult(call.id, parsed.reason));
      return;
    }
    try {
      if (parsed.tool === "machines") {
        const machines = await deps.machines();
        reply(hostToolTextResult(call.id, formatFleetMachines(machines)));
        return;
      }
      if (parsed.tool === "exec" && parsed.args.detach) {
        const outcome = await deps.execDetach(tabId, parsed.args);
        const machine = parsed.args.machine;
        // Never the command: it rides the owner's audit log.
        this.deps.log(
          `omp-ui_fleet_exec (detached) from ${tabId}: ${machine} ${outcome.status === "accepted" ? `execId=${outcome.execId}` : `refused (${outcome.reason})`}`,
        );
        if (outcome.status === "refused") {
          reply(hostToolTextResult(call.id, `refused — ${outcome.reason}`));
          return;
        }
        reply(
          hostToolTextResult(
            call.id,
            `detached exec started on ${machine}: execId ${outcome.execId}. Poll omp-ui_fleet_exec_poll with machine "${machine}" and execId "${outcome.execId}"; each poll waits up to 25 s. Do not start the command again.`,
          ),
        );
        return;
      }
      if (parsed.tool === "execPoll") {
        const outcome = await deps.execPoll(tabId, parsed.args);
        this.deps.log(
          `omp-ui_fleet_exec_poll from ${tabId}: ${parsed.args.machine} ${parsed.args.execId} ${outcome.status === "accepted" ? outcome.state : `refused (${outcome.reason})`}`,
        );
        if (outcome.status === "refused") {
          reply(hostToolTextResult(call.id, `refused — ${outcome.reason}`));
          return;
        }
        const s = Math.round(outcome.elapsedMs / 1000);
        const head =
          outcome.state === "running"
            ? `running (${s} s)`
            : outcome.state === "exited"
              ? `exit ${outcome.exitCode ?? "null"} after ${s} s`
              : outcome.state === "timed-out"
                ? `timed out after ${s} s`
                : outcome.state === "cancelled"
                  ? `cancelled after ${s} s`
                  : `revoked by the member's owner after ${s} s`;
        const body: string[] = [head];
        if (outcome.stdout !== "") body.push("", outcome.stdout);
        if (outcome.stderr !== "") body.push("", `stderr:\n${outcome.stderr}`);
        if (outcome.truncated) {
          body.push("", outcome.state === "running" ? "[earlier output not shown]" : "[truncated: earlier output dropped]");
        }
        reply(hostToolTextResult(call.id, body.join("\n")));
        return;
      }
      if (parsed.tool === "exec") {
        const outcome = await deps.exec(tabId, parsed.args);
        // The command text rides the owner's audit log; here only the machine,
        // status, and exit code.
        this.deps.log(
          `omp-ui_fleet_exec from ${tabId}: ${parsed.args.machine} ${outcome.status === "accepted" ? `exit=${outcome.exitCode ?? "null"}${outcome.timedOut ? " timed-out" : ""}` : `refused (${outcome.reason})`}`,
        );
        if (outcome.status === "refused") {
          // A refusal is an answer, not an error frame.
          reply(hostToolTextResult(call.id, `refused — ${outcome.reason}`));
          return;
        }
        const body: string[] = [outcome.timedOut ? "timed out" : `exit ${outcome.exitCode ?? "null"}`];
        if (outcome.stdout !== "") body.push("", outcome.stdout);
        if (outcome.stderr !== "") body.push("", `stderr:\n${outcome.stderr}`);
        if (outcome.truncated) body.push("", "[truncated]");
        reply(hostToolTextResult(call.id, body.join("\n")));
        return;
      }
      if (parsed.tool === "project") {
        const outcome = await deps.projectManage(tabId, parsed.args);
        this.deps.log(
          `omp-ui_fleet_project from ${tabId}: ${parsed.args.machine} ${parsed.args.verb} ${outcome.status}${outcome.status === "refused" ? ` (${outcome.reason})` : ""}`,
        );
        if (outcome.status === "refused") {
          reply(hostToolTextResult(call.id, `refused — ${outcome.reason}`));
          return;
        }
        reply(hostToolTextResult(call.id, `${parsed.args.verb} accepted: ${outcome.path}${outcome.headCommit === null ? "" : ` (HEAD ${outcome.headCommit})`}`));
        return;
      }
      const answer = await deps.update(tabId, parsed.args);
      // Machine, target/action, and answer kind only — versions and refusal
      // reasons stay out of the log; they ride the tool answer.
      this.deps.log(
        `omp-ui_fleet_update from ${tabId}: ${parsed.args.machine} ${parsed.args.target}/${parsed.args.action} ${answer.kind}`,
      );
      reply(hostToolTextResult(call.id, fleetUpdateAnswerText(parsed.args.machine, answer)));
    } catch (error) {
      reply(hostToolErrorResult(call.id, `omp-ui could not complete the fleet call (${error instanceof Error ? error.message : String(error)})`));
    }
  }

  private async answerVault(
    tabId: string,
    call: { id: string; toolName: string; args: unknown },
    action: VaultAction,
    send: (frame: RpcFrame) => void,
  ): Promise<void> {
    let counts = this.vaultCalls.get(tabId);
    if (counts === undefined) {
      counts = {};
      this.vaultCalls.set(tabId, counts);
    }
    counts[action] = (counts[action] ?? 0) + 1;
    let tokens = this.vaultTokens.get(tabId);
    if (tokens === undefined) {
      tokens = new Map();
      this.vaultTokens.set(tabId, tokens);
    }
    const pending = this.pending.get(call.id);
    const retained = (): boolean => pending !== undefined && this.pending.get(call.id) === pending &&
      this.vaultCalls.get(tabId) === counts && this.vaultTokens.get(tabId) === tokens;
    const deps = this.deps.vault;
    const isWrite = VAULT_WRITE_TOOLS.some((name) => name === call.toolName);
    let selectedName = isArgumentRecord(call.args) && typeof call.args.vault === "string" ? call.args.vault : "(unselected)";
    let entry: VaultRegistryEntry | undefined;
    let rel: string | null = null;
    let obsidianId: string | null = null;
    const refusal = (reason: string): void => {
      if (!retained()) return;
      const details: VaultToolDetails | undefined = entry === undefined ? undefined : {
        vaultName: entry.name, vaultId: obsidianId, path: rel, action, createdByOmpUi: null,
      };
      const text = entry === undefined ? reason : `Vault ${entry.name}${rel === null ? "" : ` · ${rel}`}\n\n${reason}`;
      if (isWrite) deps?.mainLog(vaultLog(selectedName, action, `refused: ${reason}`));
      this.answer(call.id, hostToolResult(call.id, [{ type: "text", text }], details === undefined ? {} : { ...details }, true), send);
    };
    if (deps === undefined) {
      refusal("the knowledge vault is not available in this session");
      return;
    }
    const parsed = parseVaultArguments(call.toolName, action, call.args);
    if (!parsed.ok) {
      refusal(parsed.reason);
      return;
    }
    const args = parsed.args;
    try {
      const context = deps.context(tabId);
      if (context === null) {
        refusal("this session's record is gone");
        return;
      }
      const tabContext = { ...context };
      const currentRegistry = deps.registry();
      const registry = { vaults: currentRegistry.vaults.map((row) => ({ ...row })), defaultWriteVault: currentRegistry.defaultWriteVault };
      if (registry.vaults.length === 0) {
        refusal("no vault is registered; add one in Settings, Knowledge vault");
        return;
      }
      const selected = args.vault ?? tabContext.pinnedVault ?? registry.defaultWriteVault;
      selectedName = selected ?? "(unselected)";
      entry = registry.vaults.find((row) => row.name === selected);
      if (entry === undefined) {
        const registered = registry.vaults.map((row) => row.name).join(", ");
        refusal(args.vault === undefined && tabContext.pinnedVault !== null
          ? `this project's knowledge home names vault "${selected}", which is no longer registered; registered: ${registered}`
          : `unknown vault "${selected}"; registered: ${registered}`);
        return;
      }
      const guard = { ...deps.guard() };
      const root = await validateVaultRoot(entry.path, guard);
      if (!retained()) return;
      if (!root.ok) {
        refusal(root.code === "unreachable"
          ? `vault ${entry.name} is unreachable at its registered folder; check that the drive is mounted`
          : root.reason.replace(/^omp-ui cannot use [\s\S]* as a vault: /, "omp-ui cannot use this vault: "));
        return;
      }
      if (isWrite) {
        const writes = this.vaultWrites.get(tabId) ?? 0;
        if (writes >= 25) {
          refusal("vault write limit reached for this turn (25); continue in the next turn");
          return;
        }
        // Reserve before the token gate and without yielding. Refusals after
        // this point consume one slot; concurrent calls cannot overbook it.
        this.vaultWrites.set(tabId, writes + 1);
      }
      // `entry` is a mutable local; TS cannot carry its narrowing into a
      // closure, so the token key prefix is captured once here.
      const vaultKey = `${entry.name}\0`;
      // Latest-read authorization, shared by every gated write (#757, #912-#914).
      const gate = (rawPath: string, baseHash: string | undefined): string | null => {
        const source = normalizeTokenPath(rawPath);
        if (!source.ok) return source.reason;
        const latest = tokens.get(`${vaultKey}${source.rel}`);
        if (baseHash === undefined || latest === undefined) {
          return `read ${source.rel} first; omp-ui_vault_${args.action} needs the baseHash from your latest omp-ui_vault_read of that path`;
        }
        if (baseHash !== latest) return `baseHash is not from your latest read of ${source.rel}; read it again`;
        return null;
      };
      if (args.action === "edit" || args.action === "link" || args.action === "rename" || args.action === "delete") {
        const source = normalizeTokenPath(args.path);
        if (!source.ok) {
          refusal(source.reason);
          return;
        }
        rel = source.rel;
        const gateReason = gate(args.path, args.baseHash);
        if (gateReason !== null) {
          refusal(gateReason);
          return;
        }
      } else if (args.action === "refactor") {
        const target = normalizeTokenPath(args.into);
        if (target.ok) rel = target.rel;
        // into gates when this session holds a token for it — the only
        // on-disk-free signal that it names an existing note — or when the
        // caller supplied a baseHash at all. A brand-new title has no token
        // and is created instead; core re-checks the disk either way.
        if (target.ok && (args.baseHash !== undefined || tokens.has(`${entry.name}\0${target.rel}`))) {
          const gateReason = gate(args.into, args.baseHash);
          if (gateReason !== null) {
            refusal(gateReason);
            return;
          }
        }
        for (const source of args.sources) {
          const gateReason = gate(source.path, source.baseHash);
          if (gateReason !== null) {
            refusal(gateReason);
            return;
          }
        }
      } else if ("path" in args) {
        const source = normalizeTokenPath(args.path);
        if (source.ok) rel = source.rel;
      } else if (args.action === "list") {
        const folder = args.folder ?? entry.homeFolder;
        if (!/^[/\\]|^[A-Za-z]:/.test(folder) && folder.split(/[/\\]+/).every((segment) => !segment.startsWith("."))) {
          rel = folder.split(/[/\\]+/).filter(Boolean).join("/");
        }
      }
      const list = await deps.obsidianList();
      if (!retained()) return;
      obsidianId = obsidianIdFor(root.real, list);
      const withoutProject = (args.action === "create" || args.action === "refactor") && args.project === false;
      const ctx: VaultCallContext = {
        entry, obsidianId, project: withoutProject ? null : tabContext.project,
        projectName: withoutProject ? null : tabContext.projectName, lineage: tabContext.lineage,
        appVersion: deps.appVersion, now: () => deps.now(), guard,
      };
      // All awaited setup is complete. Cancellation here must not start I/O.
      if (!retained()) return;
      const outcome = await dispatchVault(ctx, args);
      if (!retained()) return;
      if (outcome.ok) {
        // A renamed note's old-path token must not authorize a path that no
        // longer exists; deleted paths lose their tokens the same way.
        if (outcome.details.movedFrom !== undefined) tokens.delete(`${entry.name}\0${outcome.details.movedFrom}`);
        if (outcome.details.deletedPath !== undefined) tokens.delete(`${entry.name}\0${outcome.details.deletedPath}`);
        for (const deleted of outcome.details.deletedSources ?? []) tokens.delete(`${entry.name}\0${deleted}`);
      }
      if (outcome.ok && outcome.details.baseHash !== undefined && outcome.details.path !== null &&
          (action === "read" || isWrite)) {
        tokens.set(`${entry.name}\0${outcome.details.path}`, outcome.details.baseHash);
      }
      if (isWrite) {
        deps.mainLog(vaultLog(entry.name, action, outcome.ok
          ? outcome.details.path ?? "(unknown path)"
          : `refused: ${vaultRefusalReason(outcome.text)}`));
        const adopted = outcome.details.adopted;
        if (adopted !== undefined && adopted.length > 0) {
          deps.mainLog(vaultLog(entry.name, action, `adopted ${adopted.length} notes into ${path.posix.dirname(adopted[0]!)}`));
        }
      }
      const content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }> = [
        { type: "text", text: outcome.text },
      ];
      if (outcome.image !== undefined) content.push({ type: "image", ...outcome.image });
      this.answer(call.id, hostToolResult(call.id, content, { ...outcome.details }, !outcome.ok), send);
    } catch (error) {
      refusal(`omp-ui could not complete the vault call (${vaultExceptionReason(error, rel)})`);
    }
  }

  private async answerUri(
    tabId: string,
    request: { id: string; operation: "read" | "write"; url: string },
    send: (frame: RpcFrame) => void,
  ): Promise<void> {
    if (request.operation === "write") {
      this.answer(
        request.id,
        hostUriErrorResult(request.id, `the ${HOST_URI_SCHEME}:// scheme is read-only`),
        send,
      );
      return;
    }
    const parsed = parseHostUrl(request.url);
    if (parsed === null || parsed.scheme !== HOST_URI_SCHEME) {
      const scheme = parsed !== null ? parsed.scheme : request.url;
      this.answer(
        request.id,
        hostUriErrorResult(request.id, `omp-ui registers no scheme "${scheme}://"`),
        send,
      );
      return;
    }
    const queryAt = parsed.resource.indexOf("?");
    const rawResourcePath = queryAt === -1 ? parsed.resource : parsed.resource.slice(0, queryAt);
    const query = queryAt === -1 ? "" : parsed.resource.slice(queryAt + 1);
    if (rawResourcePath === "sessions" || SESSION_SUMMARY_RESOURCE.test(rawResourcePath)) {
      await this.answerSessions(request.id, rawResourcePath, query, send);
      return;
    }
    if (rawResourcePath.startsWith("artifacts/reference/")) {
      try {
        if (this.deps.artifacts === undefined) throw new Error("Artifact library is unavailable");
        const content = this.deps.artifacts.readHostUri({ tabId, url: request.url });
        this.answer(request.id, hostUriReadResult(request.id, content, "application/json"), send);
      } catch (error) {
        this.answer(request.id, hostUriErrorResult(request.id, error instanceof Error ? error.message : "Artifact read refused"), send);
      }
      return;
    }
    const { resourcePath, lineRange, invalidSelector } = splitDocLineSelector(rawResourcePath);
    const answerMarkdownDoc = (doc: string): void => {
      if (invalidSelector !== null) {
        this.answer(request.id, hostUriErrorResult(request.id, invalidSelector), send);
        return;
      }
      const content = lineRange === null ? doc : sliceMarkdownLines(doc, lineRange.start, lineRange.end);
      this.answer(request.id, hostUriReadResult(request.id, content, "text/markdown"), send);
    };
    const openUiSpecMatch = parseOpenUiSpecResourcePath(resourcePath);
    if (openUiSpecMatch !== null) {
      if (openUiSpecMatch.kind === "core") {
        answerMarkdownDoc(openUiSpecDocument());
        return;
      }
      if (openUiSpecMatch.known === null) {
        this.answer(
          request.id,
          hostUriErrorResult(
            request.id,
            `unknown openui/spec section "${openUiSpecMatch.slug}"; available: ${OPENUI_SPEC_SECTIONS.join(", ")}`,
          ),
          send,
        );
        return;
      }
      answerMarkdownDoc(openUiSpecSectionDocument(openUiSpecMatch.known));
      return;
    }
    if (resourcePath === ARTIFACTS_SPEC_RESOURCE_PATH) {
      answerMarkdownDoc(artifactsSpecDocument());
      return;
    }
    const guideMatch = parseGuideResourcePath(resourcePath);
    if (guideMatch !== null) {
      if (guideMatch.known === null) {
        this.answer(
          request.id,
          hostUriErrorResult(
            request.id,
            `unknown guide "${guideMatch.slug}"; available: ${GUIDE_SLUGS.join(", ")}`,
          ),
          send,
        );
        return;
      }
      if (this.deps.guide === undefined) {
        this.answer(
          request.id,
          hostUriErrorResult(
            request.id,
            `guide "${guideMatch.known}" is not available in this session`,
          ),
          send,
        );
        return;
      }
      try {
        const res = await this.deps.guide(tabId, guideMatch.known);
        if (!this.pending.has(request.id)) return;
        if (res.ok) {
          answerMarkdownDoc(res.content);
        } else {
          this.answer(request.id, hostUriErrorResult(request.id, res.error), send);
        }
      } catch (error) {
        if (!this.pending.has(request.id)) return;
        this.answer(
          request.id,
          hostUriErrorResult(
            request.id,
            error instanceof Error ? error.message : `failed to read guide "${guideMatch.known}"`,
          ),
          send,
        );
      }
      return;
    }
    if (parseRoutineFocusUri(request.url) !== null) {
      this.answer(
        request.id,
        hostUriErrorResult(request.id, "omp-ui://routine links are clickable chat links for the user; there is nothing to read"),
        send,
      );
      return;
    }
    if (resourcePath !== "plan") {
      this.answer(
        request.id,
        hostUriErrorResult(
          request.id,
          `unknown ${HOST_URI_SCHEME} resource "${parsed.resource}"; available: plan, sessions, guide/dispatch, guide/vault, guide/browser-pane, openui/spec, ${OPENUI_SPEC_SECTIONS.map(openUiSpecSectionResourcePath).join(", ")}, artifacts/spec`,
        ),
        send,
      );
      return;
    }
    const absPath = this.planPaths.get(tabId);
    if (absPath === undefined) {
      this.answer(
        request.id,
        hostUriErrorResult(request.id, "no plan has been proposed for this session yet"),
        send,
      );
      return;
    }
    // While an HTML gate holds the plan, the VALIDATED bytes answer — the
    // same §5.4 rule the review pane follows, so model and user read one doc.
    const snapshot = this.deps.planSnapshot(tabId, absPath);
    if (snapshot !== null) {
      this.answer(request.id, hostUriReadResult(request.id, snapshot.text, planContentType(absPath)), send);
      return;
    }
    const root = this.deps.planRoot(tabId);
    if (root === null) {
      this.answer(
        request.id,
        hostUriErrorResult(request.id, "the plan file could not be read (unreadable)"),
        send,
      );
      return;
    }
    const read = await this.deps.readPlanFile(root, absPath);
    if (!read.ok) {
      this.answer(
        request.id,
        hostUriErrorResult(request.id, `the plan file could not be read (${read.reason})`),
        send,
      );
      return;
    }
    this.answer(request.id, hostUriReadResult(request.id, read.text, planContentType(absPath)), send);
  }

  private async answerSessions(
    id: string,
    resourcePath: string,
    query: string,
    send: (frame: RpcFrame) => void,
  ): Promise<void> {
    const sessions = this.deps.sessions;
    if (sessions === undefined) {
      this.answer(id, hostUriErrorResult(id, "the session index is not available in this session"), send);
      return;
    }
    const summary = SESSION_SUMMARY_RESOURCE.exec(resourcePath);
    if (summary === null) {
      const day = parseDayParam(new URLSearchParams(query).get("day"), sessions.now());
      if (!day.ok) {
        this.answer(id, hostUriErrorResult(id, day.error), send);
        return;
      }
      this.answer(
        id,
        hostUriReadResult(id, renderDayIndex(sessions.records(), sessions.projects(), day.day), "text/markdown"),
        send,
      );
      return;
    }
    const sessionId = summary[1] as string;
    const record = sessions.records().find((candidate) => candidate.sessionId === sessionId);
    if (record === undefined) {
      this.answer(id, hostUriErrorResult(id, `no omp-ui session has id "${sessionId}"`), send);
      return;
    }
    const text = await renderSessionSummary(record, sessions.projects(), (dir, sid) => sessions.locate(dir, sid));
    this.answer(id, hostUriReadResult(id, text, "text/markdown"), send);
  }
}

/** `omp-ui://sessions/<id>/summary`: one owned session's summary (#768). */
const SESSION_SUMMARY_RESOURCE = /^sessions\/([^/?#]+)\/summary$/;

interface DocLineRange {
  start: number;
  end: number | null;
}

function splitDocLineSelector(rawResourcePath: string): {
  resourcePath: string;
  lineRange: DocLineRange | null;
  invalidSelector: string | null;
} {
  const colonAt = rawResourcePath.indexOf(":");
  if (colonAt === -1) {
    return { resourcePath: rawResourcePath, lineRange: null, invalidSelector: null };
  }
  const resourcePath = rawResourcePath.slice(0, colonAt);
  const selector = rawResourcePath.slice(colonAt + 1);
  const match = /^([1-9]\d*)(?:-([1-9]\d*)?)?$/.exec(selector);
  if (match === null) {
    return {
      resourcePath,
      lineRange: null,
      invalidSelector: `invalid line selector ":${selector}" on "${resourcePath}"`,
    };
  }
  const start = Number.parseInt(match[1]!, 10);
  const hasDash = selector.includes("-");
  const end = hasDash
    ? match[2] !== undefined
      ? Number.parseInt(match[2], 10)
      : null
    : start;
  if (end !== null && end < start) {
    return {
      resourcePath,
      lineRange: null,
      invalidSelector: `invalid line range ":${selector}" on "${resourcePath}"`,
    };
  }
  return { resourcePath, lineRange: { start, end }, invalidSelector: null };
}

function sliceMarkdownLines(doc: string, start: number, end: number | null): string {
  const lines = doc.split("\n");
  const from = Math.max(0, start - 1);
  const to = end === null ? lines.length : Math.min(lines.length, end);
  return lines.slice(from, to).join("\n");
}

/** The plan's content type follows its file extension. HTML plans serve as markdown here: omp's InternalResource contentType has no html member (verified against omp 18.4.3), and the document's own markup rides through as text. */
function planContentType(absPath: string): HostUriContentType {
  const ext = absPath.slice(absPath.lastIndexOf(".")).toLowerCase();
  return ext === ".json" ? "application/json" : "text/markdown";
}

/** Render one omp-ui_fleet_update answer (fleet remote version update, §8); pure render data from the dispatcher. */
function fleetUpdateAnswerText(machine: string, answer: FleetAgentUpdateAnswer): string {
  if (answer.kind === "refused") return `refused — ${answer.reason}`;
  if (answer.kind === "started") {
    return `maintenance job started on ${machine}: jobId ${answer.jobId}. Poll omp-ui_fleet_update with the same arguments; do not start it twice.`;
  }
  if (answer.kind === "applied") return answer.detail;
  if (answer.kind === "poll") {
    const progress = answer.progress;
    const head =
      answer.state === "running"
        ? progress === null
          ? "running"
          : `running (${progress.percent === null ? progress.phase : `${progress.phase} ${progress.percent}%`})`
        : answer.state === "succeeded"
          ? `succeeded${answer.detail === null ? "" : `: ${answer.detail}`}`
          : answer.state === "failed"
            ? `failed${answer.detail === null ? "" : `: ${answer.detail}`}`
            : "revoked by the member's owner";
    return head;
  }
  const check = answer.check;
  if (check.target === "omp") {
    const lines = [
      `omp on ${machine}:`,
      `- installed: ${check.installedVersion ?? "unknown"}${check.installPath === null ? "" : ` at ${check.installPath}`}`,
      `- latest: ${check.latestVersion ?? "unknown"}`,
      `- ${check.updateAvailable ? "update available" : "up to date"}`,
    ];
    if (check.pinned) lines.push("- pinned by OMP_UI_OMP_PATH on that machine");
    if (check.belowMinimum) lines.push("- below the minimum supported omp version");
    return lines.join("\n");
  }
  const lines = [
    `omp-ui on ${machine}:`,
    `- current: ${check.currentVersion ?? "unknown"}`,
    `- latest: ${check.latestVersion ?? "unknown"}`,
    `- package format: ${check.format ?? "unknown"}`,
    `- update staged: ${check.staged ? "yes" : "no"}${check.installOnQuit ? " (armed to apply at that machine's next quit)" : ""}`,
    `- live sessions: ${check.liveSessions}`,
  ];
  return lines.join("\n");
}

type VaultArguments = { vault?: string } & (
  | { action: "search"; query: string; limit?: number }
  | { action: "read"; path: string }
  | { action: "list"; folder?: string }
  | { action: "create"; title: string; body: string; tags?: string[]; project?: boolean }
  | { action: "append"; path: string; text: string }
  | { action: "edit"; path: string; content: string; baseHash?: string }
  | { action: "link"; path: string; to: string; baseHash?: string }
  | { action: "rename"; path: string; to: string; baseHash?: string }
  | { action: "delete"; path: string; baseHash?: string }
  | { action: "refactor"; into: string; content: string; baseHash?: string; sources: Array<{ path: string; baseHash: string }>; tags?: string[]; project?: boolean }
);

function vaultAction(name: string): VaultAction | null {
  switch (name) {
    case "omp-ui_vault_search": return "search";
    case "omp-ui_vault_read": return "read";
    case "omp-ui_vault_list": return "list";
    case "omp-ui_vault_create": return "create";
    case "omp-ui_vault_append": return "append";
    case "omp-ui_vault_edit": return "edit";
    case "omp-ui_vault_link": return "link";
    case "omp-ui_vault_rename": return "rename";
    case "omp-ui_vault_delete": return "delete";
    case "omp-ui_vault_refactor": return "refactor";
    default: return null;
  }
}

function isArgumentRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function parseVaultArguments(tool: string, action: VaultAction, raw: unknown):
  { ok: true; args: VaultArguments } | { ok: false; reason: string } {
  const fail = (field: string, type: string): { ok: false; reason: string } => ({
    ok: false, reason: `${tool} requires ${field} (${type})`,
  });
  if (!isArgumentRecord(raw)) return fail("arguments", "object");
  const vault = raw.vault;
  if ("vault" in raw && typeof vault !== "string") return fail("vault", "string");
  const chosen = typeof vault === "string" ? { vault } : {};
  if (action === "search") {
    const query = raw.query;
    const limit = raw.limit;
    if (typeof query !== "string" || query.trim() === "") return fail("query", "non-empty string");
    if ("limit" in raw && (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 50)) {
      return fail("limit", "integer 1..50");
    }
    return { ok: true, args: { action, ...chosen, query, ...(typeof limit === "number" ? { limit } : {}) } };
  }
  if (action === "list") {
    const folder = raw.folder;
    if ("folder" in raw && typeof folder !== "string") return fail("folder", "string");
    return { ok: true, args: { action, ...chosen, ...(typeof folder === "string" ? { folder } : {}) } };
  }
  if (action === "create") {
    const title = raw.title;
    const body = raw.body;
    let tags: string[] | undefined;
    const project = raw.project;
    if (typeof title !== "string" || title.trim() === "") return fail("title", "non-empty string");
    if (typeof body !== "string") return fail("body", "string");
    if ("tags" in raw) {
      if (!isStringArray(raw.tags)) return fail("tags", "string array");
      tags = raw.tags;
    }
    if ("project" in raw && typeof project !== "boolean") return fail("project", "boolean");
    return { ok: true, args: { action, ...chosen, title, body,
      ...(tags === undefined ? {} : { tags }),
      ...(typeof project === "boolean" ? { project } : {}),
    } };
  }
  if (action === "refactor") {
    const into = raw.into;
    const content = raw.content;
    const sources = raw.sources;
    const baseHash = raw.baseHash;
    let tags: string[] | undefined;
    const project = raw.project;
    if (typeof into !== "string" || into.trim() === "") return fail("into", "non-empty string");
    if (typeof content !== "string") return fail("content", "string");
    if ("baseHash" in raw && typeof baseHash !== "string") return fail("baseHash", "string");
    if (!Array.isArray(sources) || sources.length < 1 || sources.length > 20) return fail("sources", "array of 1 to 20 items");
    const entries: Array<{ path: string; baseHash: string }> = [];
    for (const item of sources) {
      if (!isArgumentRecord(item)) return fail("sources item", "object");
      if (typeof item.path !== "string" || item.path.trim() === "") return fail("sources item path", "non-empty string");
      if (typeof item.baseHash !== "string") return fail("sources item baseHash", "string");
      entries.push({ path: item.path, baseHash: item.baseHash });
    }
    if ("tags" in raw) {
      if (!isStringArray(raw.tags)) return fail("tags", "string array");
      tags = raw.tags;
    }
    if ("project" in raw && typeof project !== "boolean") return fail("project", "boolean");
    return { ok: true, args: { action, ...chosen, into, content,
      ...(typeof baseHash === "string" ? { baseHash } : {}),
      sources: entries,
      ...(tags === undefined ? {} : { tags }),
      ...(typeof project === "boolean" ? { project } : {}),
    } };
  }
  const sourcePath = raw.path;
  if (typeof sourcePath !== "string" || sourcePath.trim() === "") return fail("path", "non-empty string");
  if (action === "read") return { ok: true, args: { action, ...chosen, path: sourcePath } };
  if (action === "append") {
    const text = raw.text;
    if (typeof text !== "string") return fail("text", "string");
    return { ok: true, args: { action, ...chosen, path: sourcePath, text } };
  }
  const baseHash = raw.baseHash;
  if ("baseHash" in raw && typeof baseHash !== "string") return fail("baseHash", "string");
  const hash = typeof baseHash === "string" ? { baseHash } : {};
  if (action === "edit") {
    const content = raw.content;
    if (typeof content !== "string") return fail("content", "string");
    return { ok: true, args: { action, ...chosen, ...hash, path: sourcePath, content } };
  }
  if (action === "delete") return { ok: true, args: { action, ...chosen, ...hash, path: sourcePath } };
  const to = raw.to;
  if (typeof to !== "string" || to.trim() === "") return fail("to", "non-empty string");
  return { ok: true, args: { action, ...chosen, ...hash, path: sourcePath, to } };
}

function normalizeTokenPath(value: string): { ok: true; rel: string } | { ok: false; reason: string } {
  value = value.trim();
  if (/^[/\\]/.test(value) || /^[A-Za-z]:/.test(value)) return { ok: false, reason: "absolute paths are refused" };
  const segments = value.split(/[/\\]+/).filter((segment) => segment !== "");
  if (segments.length === 0) return { ok: false, reason: "empty path" };
  if (segments.some((segment) => segment === "..")) return { ok: false, reason: '".." segments are refused' };
  if (segments.some((segment) => segment.startsWith("."))) return { ok: false, reason: 'hidden segments (starting with ".") are refused' };
  const rel = segments.join("/");
  return { ok: true, rel: path.posix.extname(rel) === "" ? `${rel}.md` : rel };
}

function dispatchVault(ctx: VaultCallContext, args: VaultArguments): Promise<VaultOutcome> {
  switch (args.action) {
    case "search": return vaultSearch(ctx, args.query, args.limit);
    case "read": return vaultRead(ctx, args.path);
    case "list": return vaultList(ctx, args.folder);
    case "create": return vaultCreate(ctx, { title: args.title, body: args.body, ...(args.tags === undefined ? {} : { tags: args.tags }) });
    case "append": return vaultAppend(ctx, args.path, args.text);
    // The caller has already checked presence and latest-read authorization;
    // core re-checks the on-disk hash before every mutation.
    case "edit": return vaultEdit(ctx, args.path, args.content, args.baseHash!);
    case "link": return vaultLink(ctx, args.path, args.to, args.baseHash!);
    case "rename": return vaultRename(ctx, args.path, args.to, args.baseHash!);
    case "delete": return vaultDelete(ctx, args.path, args.baseHash!);
    case "refactor": return vaultRefactor(ctx, { into: args.into, content: args.content, sources: args.sources,
      ...(args.baseHash === undefined ? {} : { baseHash: args.baseHash }),
      ...(args.tags === undefined ? {} : { tags: args.tags }),
    });
  }
}

function vaultRefusalReason(text: string): string {
  const lines = text.split(/\r?\n/);
  if (lines[0]?.startsWith("Vault ")) lines.shift();
  return lines.filter((line) => line.trim() !== "").join("; ");
}

function vaultLog(name: string, action: VaultAction, message: string): string {
  const line = `[vault] ${name} ${action} ${message}`.replace(/\r/g, "\\r").replace(/\n/g, "\\n");
  return scanSecrets(line) === null ? line : `[vault] (redacted) ${action} refused: secret-shaped metadata`;
}

function vaultExceptionReason(error: unknown, rel: string | null): string {
  if (error !== null && typeof error === "object" && "code" in error && typeof error.code === "string" && /^E[A-Z0-9]+$/.test(error.code)) {
    return `${error.code}${rel === null ? "" : `: ${rel}`}`;
  }
  // Unexpected dependency errors can contain arguments or arbitrary note
  // bytes. Never forward their message or retain unknown argument fields.
  return "unexpected error";
}
