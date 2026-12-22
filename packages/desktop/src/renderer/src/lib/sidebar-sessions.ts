import type { BackendState, PlanReviewSummary, SessionSummary, SwarmSummary } from "@omp-ui/core/types";
import type { SidebarSessionState } from "../store/types";
import type { UnreadMark } from "../store/slices/unread";
import { ephemeralProjectFace, projectFaceFor, projectIconUrl, type ProjectFace } from "./repository-members";
import { NO_HANDOFF, resolveSessionHandoffs, type SessionHandoff } from "./session-handoffs";
import { NO_DISPATCH, resolveDispatchLinks, type SessionDispatch } from "./dispatched-sessions";
import {
  CHATS_PROJECT_SEED,
  LOCAL_MACHINE_ID,
  NO_PROJECT_SEED,
  type SidebarFlagFilter,
  type SidebarGroupBy,
  type SidebarKindFilter,
  type SidebarPrFilter,
  type SidebarSort,
  type SidebarStateFilter,
  type SidebarView,
} from "./sidebar-view";

export interface SidebarEntry {
  session: SessionSummary;
  /** Owning instance; null = this app. */
  instanceId: string | null;
  /** Owning instance's nickname; null = this app. */
  nickname: string | null;
  /** The project's face; null for a chat. */
  project: ProjectFace | null;
  /** False while the owning instance's status is not "joined": the row dims and opens no menu. */
  reachable: boolean;
  handoff: SessionHandoff;
  /** Dispatch tether links (#1226): the dispatching session and the sessions this one dispatched. */
  dispatch: SessionDispatch;
}

export interface SidebarGroup {
  /** Stable identifier within a section + groupBy (e.g. ProjectFace.seed, "__chats__", "local", instanceId, "today", "native", or "__all__" when ungrouped). */
  key: string;
  /** Visible heading label, or null when groupBy === "none". */
  label: string | null;
  /** Optional monogram face when groupBy === "project" (null for Chats / other group modes). */
  project: ProjectFace | null;
  /** False only for an unreachable remote machine group under groupBy === "machine". */
  reachable?: boolean;
  entries: SidebarEntry[];
}

export interface SidebarLists {
  /** Unsettled, non-snoozed pinned sessions — flat, earliest pin first (ADR-0068, #981). */
  pinned: SidebarEntry[];
  /** Unsettled, non-working, non-pinned, non-snoozed sessions — grouped when groupBy !== "none". */
  active: SidebarGroup[];
  /** Live sessions with running turn / swarm / planReview / background work and not blocked on user — grouped. */
  working: SidebarGroup[];
  /** Snoozed sessions — flat, ordered by active sort (ADR-0068). */
  snoozed: SidebarEntry[];
  /** Settled / archived / missing, non-snoozed sessions — grouped. */
  settled: SidebarGroup[];
  /** Precomputed row counts across each section's groups so callers avoid repeated reductions. */
  counts: {
    active: number;
    working: number;
    settled: number;
    total: number;
  };
}

export interface BuildSidebarOptions {
  backgroundWorkTabIds?: ReadonlySet<string>;
  /** Rows surfaced as attention-stack cards (#1038): suppressed from every
   *  list while their card heads the stack, so a flagged session reads once. */
  suppressTabIds?: ReadonlySet<string>;
  /** Renderer-local derived states for mounted live tabs (covers stalled/error/extensionQueue for the State facet). */
  derivedStateByTabId?: ReadonlyMap<string, SidebarSessionState>;
  /** Current timestamp in ms for Opened filter and Date opened grouping; defaults to Date.now(). */
  nowMs?: number;
  /**
   * Frozen rowKey -> rank map captured while pointer or focus sits inside the sidebar
   * under sort === "activity". Existing rows keep their captured rank; newly appearing
   * rows sort above frozen rows by live activity descending.
   */
  frozenActivityOrder?: ReadonlyMap<string, number> | null;
}

/** Stable sidebar row identifier shared by DOM keys, FLIP, and activity-sort freeze. */
export function sidebarRowKey(entry: Pick<SidebarEntry, "instanceId" | "session">): string {
  return `${entry.instanceId ?? LOCAL_MACHINE_ID}:${entry.session.tabId}`;
}

/** Open-order key (#921): when omp-ui opened the session. An unparseable stamp sorts last. */
function openOrderOf(s: SessionSummary): number {
  const t = Date.parse(s.launchedAt);
  return Number.isNaN(t) ? Number.NEGATIVE_INFINITY : t;
}

/** Activity-order key (#1807): cachedModified falling back to launchedAt; unparseable sorts last. */
function activityOrderOf(s: SessionSummary): number {
  if (typeof s.cachedModified === "string" && s.cachedModified.length > 0) {
    const t = Date.parse(s.cachedModified);
    if (!Number.isNaN(t)) return t;
  }
  return openOrderOf(s);
}

/** Compare two finite-or-negInfinity numbers descending without subtracting (-Infinity - -Infinity === NaN). */
function compareDesc(a: number, b: number): number {
  return a === b ? 0 : b > a ? 1 : -1;
}

export function sidebarKindOf(s: SessionSummary): SidebarKindFilter {
  if (s.chat === true) return "chat";
  return s.mode === "pty" ? "terminal" : "native";
}

export function sidebarStateBucket(
  s: SessionSummary,
  backgroundWorkTabIds: ReadonlySet<string>,
  derivedStateByTabId?: ReadonlyMap<string, SidebarSessionState>,
): SidebarStateFilter {
  if (s.live !== "live") return "dormant";
  const derived = derivedStateByTabId?.get(s.tabId);
  if (
    s.pendingPlan !== null ||
    s.awaitingHumanAnswer === true ||
    derived === "awaiting-answer" ||
    derived === "stalled" ||
    derived === "error" ||
    (typeof s.reminderAtMs === "number" && !isSessionSettled(s))
  ) {
    return "needs-you";
  }
  if (
    s.planReviewWorking === true ||
    s.turnRunning === true ||
    s.swarmWorking === true ||
    backgroundWorkTabIds.has(s.tabId) ||
    derived === "working" ||
    derived === "awaiting-work"
  ) {
    return "working";
  }
  return "ready";
}

function matchesFlag(s: SessionSummary, flag: SidebarFlagFilter): boolean {
  switch (flag) {
    case "pinned":
      return typeof s.pinnedAtMs === "number";
    case "private":
      return s.private === true;
    case "worktree":
      return s.worktree !== null;
    case "fork":
      return typeof s.forkSourceTabId === "string" && s.forkSourceTabId.length > 0;
    case "snoozed":
      return s.snoozed === true;
  }
}

function matchesPr(s: SessionSummary, values: readonly SidebarPrFilter[]): boolean {
  const first = (s.pullRequests ?? [])[0];
  if (first === undefined) return false;
  for (const v of values) {
    if (v === "any") return true;
    if (v === "failing") {
      if ((first.state === "open" || first.state === "draft") && first.checks === "failing") return true;
    } else if (first.state === v) {
      return true;
    }
  }
  return false;
}

const DAY_MS = 86_400_000;

interface FilterContext {
  q: string;
  backgroundWorkTabIds: ReadonlySet<string>;
  derivedStateByTabId?: ReadonlyMap<string, SidebarSessionState>;
  todayStartMs: number;
}

function matchesView(entry: SidebarEntry, view: SidebarView, ctx: FilterContext): boolean {
  const s = entry.session;
  if (ctx.q.length > 0) {
    // Saved plan metadata is unvalidated on disk; read the title only when it is a string.
    const planTitle = s.planImplementationSource?.planTitle;
    const textHit =
      s.title.toLowerCase().includes(ctx.q) ||
      (typeof planTitle === "string" && planTitle.toLowerCase().includes(ctx.q)) ||
      (entry.project?.name.toLowerCase().includes(ctx.q) ?? false) ||
      (entry.nickname?.toLowerCase().includes(ctx.q) ?? false);
    if (!textHit) return false;
  }

  const f = view.filters;
  if (f.state.length > 0) {
    const bucket = sidebarStateBucket(s, ctx.backgroundWorkTabIds, ctx.derivedStateByTabId);
    if (!f.state.includes(bucket)) return false;
  }
  if (f.kind.length > 0 && !f.kind.includes(sidebarKindOf(s))) return false;
  if (f.project.length > 0) {
    const seed =
      entry.project !== null
        ? entry.project.seed
        : s.chat === true
          ? CHATS_PROJECT_SEED
          : NO_PROJECT_SEED;
    if (!f.project.includes(seed)) return false;
  }
  if (f.machine.length > 0) {
    const machineId = entry.instanceId ?? LOCAL_MACHINE_ID;
    if (!f.machine.includes(machineId)) return false;
  }
  if (f.flags.length > 0) {
    for (const flag of f.flags) {
      if (!matchesFlag(s, flag)) return false;
    }
  }
  if (f.pr.length > 0 && !matchesPr(s, f.pr)) return false;
  if (f.opened !== "any") {
    const t = openOrderOf(s);
    if (!Number.isFinite(t)) return false;
    const cutoff =
      f.opened === "today"
        ? ctx.todayStartMs
        : f.opened === "7d"
          ? ctx.todayStartMs - 6 * DAY_MS
          : ctx.todayStartMs - 29 * DAY_MS;
    if (t < cutoff) return false;
  }
  return true;
}

function sortEntries(
  entries: SidebarEntry[],
  sort: SidebarSort,
  frozenActivityOrder?: ReadonlyMap<string, number> | null,
): void {
  if (sort === "open") {
    entries.sort((a, b) => compareDesc(openOrderOf(a.session), openOrderOf(b.session)));
    return;
  }
  if (sort === "title") {
    entries.sort((a, b) => {
      const cmp = a.session.title.localeCompare(b.session.title, undefined, {
        sensitivity: "base",
        numeric: true,
      });
      return cmp !== 0 ? cmp : compareDesc(openOrderOf(a.session), openOrderOf(b.session));
    });
    return;
  }
  // sort === "activity"
  if (frozenActivityOrder != null && frozenActivityOrder.size > 0) {
    entries.sort((a, b) => {
      const ra = frozenActivityOrder.get(sidebarRowKey(a));
      const rb = frozenActivityOrder.get(sidebarRowKey(b));
      if (ra !== undefined && rb !== undefined) return ra - rb;
      // Newly appearing rows sort above frozen rows by live activity descending.
      if (ra === undefined && rb !== undefined) return -1;
      if (ra !== undefined && rb === undefined) return 1;
      return compareDesc(activityOrderOf(a.session), activityOrderOf(b.session));
    });
    return;
  }
  entries.sort((a, b) => compareDesc(activityOrderOf(a.session), activityOrderOf(b.session)));
}

const DATE_BUCKETS: readonly { key: string; label: string }[] = [
  { key: "today", label: "Today" },
  { key: "yesterday", label: "Yesterday" },
  { key: "week", label: "This week" },
  { key: "older", label: "Older" },
];

const KIND_BUCKETS: readonly { key: SidebarKindFilter; label: string }[] = [
  { key: "native", label: "Native" },
  { key: "terminal", label: "Terminal" },
  { key: "chat", label: "Chats" },
];

function dateBucketOf(s: SessionSummary, todayStartMs: number): string {
  const t = openOrderOf(s);
  if (!Number.isFinite(t)) return "older";
  if (t >= todayStartMs) return "today";
  if (t >= todayStartMs - DAY_MS) return "yesterday";
  if (t >= todayStartMs - 6 * DAY_MS) return "week";
  return "older";
}

function groupEntries(
  entries: SidebarEntry[],
  groupBy: SidebarGroupBy,
  todayStartMs: number,
): SidebarGroup[] {
  if (entries.length === 0) return [];
  if (groupBy === "none") {
    return [{ key: "__all__", label: null, project: null, entries }];
  }
  if (groupBy === "project") {
    const map = new Map<string, SidebarGroup>();
    for (const entry of entries) {
      const isChat = entry.session.chat === true;
      const key =
        entry.project !== null
          ? entry.project.seed
          : isChat
            ? CHATS_PROJECT_SEED
            : NO_PROJECT_SEED;
      let grp = map.get(key);
      if (grp === undefined) {
        grp = {
          key,
          label:
            entry.project !== null
              ? entry.project.name
              : isChat
                ? "Chats"
                : "No project",
          project: entry.project,
          entries: [],
        };
        map.set(key, grp);
      }
      grp.entries.push(entry);
    }
    return [...map.values()].sort((a, b) => {
      const rank = (k: string): number =>
        k === CHATS_PROJECT_SEED ? 2 : k === NO_PROJECT_SEED ? 1 : 0;
      const ra = rank(a.key);
      const rb = rank(b.key);
      if (ra !== rb) return ra - rb;
      return (a.label ?? "").localeCompare(b.label ?? "", undefined, { sensitivity: "base" });
    });
  }
  if (groupBy === "machine") {
    const map = new Map<string, SidebarGroup>();
    for (const entry of entries) {
      const key = entry.instanceId ?? LOCAL_MACHINE_ID;
      let grp = map.get(key);
      if (grp === undefined) {
        grp = {
          key,
          label: entry.instanceId === null ? "This computer" : (entry.nickname ?? entry.instanceId),
          project: null,
          reachable: entry.reachable,
          entries: [],
        };
        map.set(key, grp);
      }
      grp.entries.push(entry);
    }
    return [...map.values()].sort((a, b) => {
      if (a.key === LOCAL_MACHINE_ID) return -1;
      if (b.key === LOCAL_MACHINE_ID) return 1;
      const aReach = a.reachable !== false;
      const bReach = b.reachable !== false;
      if (aReach !== bReach) return aReach ? -1 : 1;
      return (a.label ?? "").localeCompare(b.label ?? "", undefined, { sensitivity: "base" });
    });
  }
  if (groupBy === "date") {
    const map = new Map<string, SidebarEntry[]>();
    for (const entry of entries) {
      const key = dateBucketOf(entry.session, todayStartMs);
      const list = map.get(key);
      if (list === undefined) map.set(key, [entry]);
      else list.push(entry);
    }
    const out: SidebarGroup[] = [];
    for (const bucket of DATE_BUCKETS) {
      const list = map.get(bucket.key);
      if (list !== undefined && list.length > 0) {
        out.push({ key: bucket.key, label: bucket.label, project: null, entries: list });
      }
    }
    return out;
  }
  // groupBy === "kind"
  const map = new Map<SidebarKindFilter, SidebarEntry[]>();
  for (const entry of entries) {
    const key = sidebarKindOf(entry.session);
    const list = map.get(key);
    if (list === undefined) map.set(key, [entry]);
    else list.push(entry);
  }
  const out: SidebarGroup[] = [];
  for (const bucket of KIND_BUCKETS) {
    const list = map.get(bucket.key);
    if (list !== undefined && list.length > 0) {
      out.push({ key: bucket.key, label: bucket.label, project: null, entries: list });
    }
  }
  return out;
}

const EMPTY_TAB_IDS: ReadonlySet<string> = new Set();

/**
 * Content signature of backend inputs read by `buildAttentionEntries`,
 * `buildSidebarLists`, and the row renderers: per-session summaries in full,
 * project faces (name, repository key, icon), remote instance metadata
 * (nickname, reachability, dispatch), and background-work ids. View state
 * (`query`, `sort`, `groupBy`, `filters`, `dayKey`, `frozenActivityOrder`) and
 * `suppressTabIds` are intentionally excluded so toggling sidebar view controls
 * never recomputes `buildAttentionEntries`.
 */
export function sidebarListsSignature(
  state: BackendState,
  backgroundWorkTabIds: ReadonlySet<string>,
): string {
  const parts: string[] = [
    // Membership is all the builder tests, so sorted ids are a faithful encoding.
    [...backgroundWorkTabIds].sort().join(","),
  ];
  const visit = (s: SessionSummary): void => {
    parts.push(JSON.stringify(s));
  };
  for (const group of state.projects) {
    const p = group.project;
    parts.push(
      `p\u0000${p.path}\u0000${p.name}\u0000${p.repositoryKey ?? ""}\u0000${projectIconUrl(p.icon) ?? ""}`,
    );
    for (const s of group.sessions) visit(s);
  }
  for (const s of state.chats) visit(s);
  for (const s of state.ephemeralSessions ?? []) visit(s);
  // Swarm status flips move the coordinator's attention placement without any
  // per-session summary changing (ADR-0103), so the summaries ride the signature.
  for (const sw of state.swarms) parts.push(`sw\u0000${sw.swarmId}\u0000${sw.status}`);
  for (const pr of state.planReviews ?? []) {
    parts.push(`pr\u0000${pr.linkId}\u0000${pr.phase}\u0000${pr.exchanges}\u0000${pr.maxExchanges}`);
  }
  for (const instance of state.remoteInstances) {
    parts.push(`i\u0000${instance.id}\u0000${instance.nickname ?? ""}\u0000${instance.status}`);
    if (instance.status === "self") continue;
    for (const sw of instance.swarms ?? []) parts.push(`sw\u0000${instance.id}\u0000${sw.swarmId}\u0000${sw.status}`);
    for (const group of instance.projects) {
      const p = group.project;
      parts.push(
        `p\u0000${instance.id}\u0000${p.path}\u0000${p.name}\u0000${p.repositoryKey ?? ""}\u0000${projectIconUrl(p.icon) ?? ""}`,
      );
      for (const s of group.sessions) visit(s);
    }
    for (const s of instance.ephemeralSessions ?? []) visit(s);
  }
  return parts.join("\u0002");
}

/**
 * Whether a session is a Routine run (ADR-0100, #1255, #1304): attention-only
 * on every host (local or joined remote), so it never files into a coding
 * section or the footer live/working counts. An older remote host that
 * publishes no `routine` key reads as no run.
 */
export function isRoutineRun(s: SessionSummary): boolean {
  return s.routine != null;
}

/**
 * Whether a session is a non-coordinator /swarm worker (ADR-0103, #1492):
 * omitted from top-level sidebar sections and footer live/working counts,
 * surfaced only via the coordinator's Swarm tether, the Attention stack while
 * live and awaiting human input, and the session card's Swarm page.
 */
export function isSwarmWorker(s: SessionSummary): boolean {
  return s.swarm != null && s.swarm.role !== "coordinator";
}

/**
 * Whether a session is a nested planner in a linked plan-to-build review loop (issue #1690):
 * omitted from top-level sidebar sections, footer live/working counts, and CommandPalette;
 * shown exclusively inside the builder's `PlanReviewTether` and in the Attention stack while
 * live and awaiting human input.
 */
export function isLinkedPlanPlanner(s: SessionSummary): boolean {
  return s.planReview?.role === "planner";
}

/** The active or non-closed PlanReviewSummary for `plannerTabId`, or undefined. */
export function findPlanReviewForPlanner(
  state: BackendState | null,
  plannerTabId: string,
): PlanReviewSummary | undefined {
  if (state === null) return undefined;
  return state.planReviews?.find(
    (pr) => pr.plannerTabId === plannerTabId && pr.phase !== "closed",
  );
}

/** The active or non-closed PlanReviewSummary for `builderTabId`, or undefined. */
export function findPlanReviewForBuilder(
  state: BackendState | null,
  builderTabId: string,
): PlanReviewSummary | undefined {
  if (state === null) return undefined;
  return state.planReviews?.find(
    (pr) => pr.builderTabId === builderTabId && pr.phase !== "closed",
  );
}

/** Whether `s` is a builder whose linked review loop is actively iterating (suppresses intermediate unread marks). */
export function isActivePlanReviewSession(state: BackendState | null, s: SessionSummary): boolean {
  if (s.planReview?.role !== "builder") return false;
  const pr = findPlanReviewForBuilder(state, s.tabId);
  return pr !== undefined && (pr.phase === "building" || pr.phase === "awaiting-planner" || pr.phase === "reviewing");
}

/** The swarm summary for `swarmId`, local first, then joined remote hosts. */
export function findSwarmSummary(
  state: BackendState | null,
  swarmId: string,
): SwarmSummary | undefined {
  if (state === null) return undefined;
  const local = state.swarms.find((sw) => sw.swarmId === swarmId);
  if (local !== undefined) return local;
  for (const inst of state.remoteInstances) {
    const remote = inst.swarms?.find((sw) => sw.swarmId === swarmId);
    if (remote !== undefined) return remote;
  }
  return undefined;
}

/** Whether the session belongs to a swarm that has not closed (ADR-0103):
 *  its coordinator carries unread-worthy attention while the swarm lives. */
export function isActiveSwarmSession(state: BackendState | null, s: SessionSummary): boolean {
  if (s.swarm == null) return false;
  const sw = findSwarmSummary(state, s.swarm.swarmId);
  return sw !== undefined && sw.status !== "closed";
}

/**
 * Whether a session belongs to Settled (issue #1137):
 * - A live session is never settled.
 * - Archived and missing transcripts cannot run in place and always file to Settled.
 * - On hosts that publish `settledAtMs`, a numeric stamp marks a settled session,
 *   while `settledAtMs === null` keeps a dormant session in the active/pinned lists.
 * - On an older remote host where `settledAtMs` is `undefined`, fall back to `s.live !== "live"`.
 */
export function isSessionSettled(s: SessionSummary): boolean {
  if (s.live === "live") return false;
  if (s.live === "archived" || s.live === "missing") return true;
  if (s.settledAtMs !== undefined) return s.settledAtMs !== null;
  return true;
}

/**
 * The sidebar's session lists: every local project session, chat, and ephemeral
 * session plus every non-self remote instance's sessions, filtered by `view`
 * (plain text query + structured facets), sorted by `view.sort` (open order by
 * default, or opt-in activity/title; pinned always keeps pin-time order), and
 * partitioned into five sections — pinned, active, working, snoozed, settled —
 * with active, working, and settled optionally grouped by `view.groupBy`.
 * Handoffs resolve per host over that host's full session set, before any
 * filtering or partitioning, so a live implementation still finds its settled
 * planning session.
 */
export function buildSidebarLists(
  state: BackendState,
  view: SidebarView,
  options?: BuildSidebarOptions,
): SidebarLists {
  const backgroundWorkTabIds = options?.backgroundWorkTabIds ?? EMPTY_TAB_IDS;
  const suppressTabIds = options?.suppressTabIds ?? EMPTY_TAB_IDS;
  const derivedStateByTabId = options?.derivedStateByTabId;
  const now = new Date(options?.nowMs ?? Date.now());
  const todayStartMs = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const entries: SidebarEntry[] = [];
  const dispatch = resolveDispatchLinks(state);

  const local: SessionSummary[] = [];
  for (const group of state.projects) local.push(...group.sessions);
  local.push(...state.chats);
  local.push(...(state.ephemeralSessions ?? []));
  const localHandoffs = resolveSessionHandoffs(local);
  for (const group of state.projects) {
    for (const session of group.sessions) {
      if (isRoutineRun(session) || isSwarmWorker(session) || isLinkedPlanPlanner(session)) continue;
      entries.push({
        session,
        instanceId: null,
        nickname: null,
        project: projectFaceFor(state, null, group.project),
        reachable: true,
        handoff: localHandoffs.get(session.tabId) ?? NO_HANDOFF,
        dispatch: dispatch.get(session.tabId) ?? NO_DISPATCH,
      });
    }
  }
  for (const session of state.chats) {
    if (isRoutineRun(session) || isSwarmWorker(session) || isLinkedPlanPlanner(session)) continue;
    entries.push({
      session,
      instanceId: null,
      nickname: null,
      project: null,
      reachable: true,
      handoff: localHandoffs.get(session.tabId) ?? NO_HANDOFF,
      dispatch: dispatch.get(session.tabId) ?? NO_DISPATCH,
    });
  }
  for (const session of state.ephemeralSessions ?? []) {
    if (isRoutineRun(session) || isSwarmWorker(session) || isLinkedPlanPlanner(session)) continue;
    entries.push({
      session,
      instanceId: null,
      nickname: null,
      project: session.ephemeralWorkspace ? ephemeralProjectFace(state, null, session.ephemeralWorkspace) : null,
      reachable: true,
      handoff: localHandoffs.get(session.tabId) ?? NO_HANDOFF,
      dispatch: dispatch.get(session.tabId) ?? NO_DISPATCH,
    });
  }

  for (const instance of state.remoteInstances) {
    if (instance.status === "self") continue;
    const handoffs = resolveSessionHandoffs([
      ...instance.projects.flatMap((group) => group.sessions),
      ...(instance.ephemeralSessions ?? []),
    ]);
    const reachable = instance.status === "joined";
    for (const group of instance.projects) {
      for (const session of group.sessions) {
        if (isRoutineRun(session) || isSwarmWorker(session) || isLinkedPlanPlanner(session)) continue;
        entries.push({
          session,
          instanceId: instance.id,
          nickname: instance.nickname,
          project: projectFaceFor(state, instance.id, group.project),
          reachable,
          handoff: handoffs.get(session.tabId) ?? NO_HANDOFF,
          dispatch: dispatch.get(session.tabId) ?? NO_DISPATCH,
        });
      }
    }
    for (const session of instance.ephemeralSessions ?? []) {
      if (isRoutineRun(session) || isSwarmWorker(session) || isLinkedPlanPlanner(session)) continue;
      entries.push({
        session,
        instanceId: instance.id,
        nickname: instance.nickname,
        project: session.ephemeralWorkspace ? ephemeralProjectFace(state, instance.id, session.ephemeralWorkspace) : null,
        reachable,
        handoff: handoffs.get(session.tabId) ?? NO_HANDOFF,
        dispatch: dispatch.get(session.tabId) ?? NO_DISPATCH,
      });
    }
  }
  const ctx: FilterContext = {
    q: view.query.trim().toLowerCase(),
    backgroundWorkTabIds,
    derivedStateByTabId,
    todayStartMs,
  };
  const kept = entries.filter((entry) => matchesView(entry, view, ctx));
  sortEntries(kept, view.sort, options?.frozenActivityOrder);

  const pinned: SidebarEntry[] = [];
  const activeFlat: SidebarEntry[] = [];
  const workingFlat: SidebarEntry[] = [];
  const snoozed: SidebarEntry[] = [];
  const settledFlat: SidebarEntry[] = [];
  for (const entry of kept) {
    const s = entry.session;
    // A flagged session reads once (#1038): the caller suppresses exactly the
    // tabIds whose card heads the stack, so the row returns when the mark
    // clears. Marked-but-working sessions are not in the set — no card, row
    // stays where its state puts it.
    if (suppressTabIds.has(s.tabId)) continue;
    // Snoozed outranks every other placement, including Pinned (#1323): a
    // pinned session keeps its `pinnedAtMs` while snoozed so waking or
    // unsnoozing restores its exact slot in Pinned.
    if (s.snoozed === true) {
      snoozed.push(entry);
      continue;
    }
    // An unsettled pinned session stays in Pinned mid-turn and across app
    // restarts/reboots: the pin is the user's "keep this in view" (issues
    // #981, #1137). Settled still wins — a settled pin files below with the
    // rest, and returns on resume. An older remote host publishes no
    // pinnedAtMs; absent reads as unpinned.
    const isSettled = isSessionSettled(s);
    if (!isSettled && typeof s.pinnedAtMs === "number") {
      pinned.push(entry);
      continue;
    }
    if (isSettled) {
      settledFlat.push(entry);
      continue;
    }
    // Working is for sessions that need nothing from the user (issue #944).
    const needsUser = s.pendingPlan !== null || s.awaitingHumanAnswer === true;
    const workInFlight =
      s.planReviewWorking === true ||
      (s.live === "live" &&
        (s.turnRunning === true || s.swarmWorking === true || backgroundWorkTabIds.has(s.tabId)));
    if (workInFlight && !needsUser) workingFlat.push(entry);
    else activeFlat.push(entry);
  }
  // Pin time is a fixed rule, not a hand-kept order (ADR-0067 rejects manual
  // reordering). Stable sort: equal stamps keep active sort tie-break.
  pinned.sort((a, b) => (a.session.pinnedAtMs as number) - (b.session.pinnedAtMs as number));

  const active = groupEntries(activeFlat, view.groupBy, todayStartMs);
  const working = groupEntries(workingFlat, view.groupBy, todayStartMs);
  const settled = groupEntries(settledFlat, view.groupBy, todayStartMs);

  return {
    pinned,
    active,
    working,
    snoozed,
    settled,
    counts: {
      active: activeFlat.length,
      working: workingFlat.length,
      settled: settledFlat.length,
      total: pinned.length + activeFlat.length + workingFlat.length + snoozed.length + settledFlat.length,
    },
  };
}

/** One attention-stack card (#1037): a flagged session, its mark, and the
 *  derived state the filter proved it in. */
export interface AttentionEntry {
  entry: SidebarEntry;
  mark: UnreadMark;
  /** Derived sidebar state at build time; guaranteed ready, awaiting-answer, or reminder. */
  state: "ready" | "awaiting-answer" | "reminder";
}

/**
 * The attention stack (issues #1037, #1323):
 * - Every flagged local session whose derived state is `ready` or `awaiting-answer`
 *   — a mark on a session that went back to work (or settled/died) waits for the next unseen reply.
 * - Every unsettled, non-snoozed session (local or joined remote, including dormant)
 *   whose timed snooze expired (`reminderAtMs !== null`), surfaced as `"reminder"`
 *   unless a higher-priority live `awaiting-answer` state applies.
 * - Every live, non-snoozed Routine run waiting on user interaction (local or
 *   joined remote, `derive(session) === "awaiting-answer"`) as `awaiting-answer`
 *   without needing a mark; completed Routine runs never enter the stack (ADR-0100, #1304).
 * The stack is unfiltered by the sidebar search query on purpose — a flagged
 * session surfaces even while the user is filtering or a section is collapsed.
 * Newest mark first.
 */
export function buildAttentionEntries(
  state: BackendState,
  unread: Readonly<Record<string, UnreadMark>>,
  derive: (s: SessionSummary) => string,
): AttentionEntry[] {
  const out: AttentionEntry[] = [];
  const dispatch = resolveDispatchLinks(state);
  const visit = (
    session: SessionSummary,
    project: ProjectFace | null,
    instanceId: string | null,
    nickname: string | null,
  ): void => {
    // A snoozed row never sits in Needs attention (#1323).
    if (session.snoozed === true) return;
    // A Routine run surfaces in Needs attention only while live and waiting on
    // user interaction (Approval card, blocking dialog, or pending plan gate) —
    // never on a completed reply or during its 60 s self-Settle grace (ADR-0100).
    if (isRoutineRun(session) || isSwarmWorker(session) || isLinkedPlanPlanner(session)) {
      if (session.live !== "live") return;
      if (derive(session) !== "awaiting-answer") return;
      out.push({
        entry: {
          session,
          instanceId,
          nickname,
          project,
          reachable: true,
          handoff: NO_HANDOFF,
          dispatch: dispatch.get(session.tabId) ?? NO_DISPATCH,
        },
        mark: {
          atMs: Number.isFinite(openOrderOf(session)) ? openOrderOf(session) : 0,
          snippet: null,
        },
        state: "awaiting-answer",
      });
      return;
    }
    // An active swarm coordinator waiting on the user surfaces without an
    // unread mark (ADR-0103): swarm work has no unseen assistant reply of the
    // coordinator's own to stamp, but the wait still needs a person.
    const swarmAwaiting =
      session.live === "live" &&
      isActiveSwarmSession(state, session) &&
      derive(session) === "awaiting-answer";
    // A host-persisted timed-snooze reminder surfaces even while dormant (#1323).
    const reminderDue = !isSessionSettled(session) && typeof session.reminderAtMs === "number";
    const unreadMark = instanceId === null ? unread[session.tabId] : undefined;
    const mark =
      unreadMark ??
      (swarmAwaiting
        ? { atMs: Number.isFinite(openOrderOf(session)) ? openOrderOf(session) : 0, snippet: null }
        : undefined) ??
      (reminderDue
        ? { atMs: session.reminderAtMs as number, snippet: null }
        : undefined);
    if (mark === undefined) return;
    const derived = derive(session);
    let kept: AttentionEntry["state"] | null;
    let entryMark: UnreadMark = mark;
    if (derived === "awaiting-answer") {
      kept = "awaiting-answer";
    } else if (reminderDue) {
      kept = "reminder";
      entryMark = { atMs: session.reminderAtMs as number, snippet: null };
    } else if (derived === "ready") {
      kept = "ready";
    } else {
      kept = null;
    }
    if (kept === null) return;
    out.push({
      entry: {
        session,
        instanceId,
        nickname,
        project,
        reachable: true,
        handoff: NO_HANDOFF,
        dispatch: dispatch.get(session.tabId) ?? NO_DISPATCH,
      },
      mark: entryMark,
      state: kept,
    });
  };
  for (const group of state.projects) {
    for (const session of group.sessions) visit(session, projectFaceFor(state, null, group.project), null, null);
  }
  for (const session of state.chats) visit(session, null, null, null);
  for (const session of state.ephemeralSessions ?? []) {
    visit(
      session,
      session.ephemeralWorkspace ? ephemeralProjectFace(state, null, session.ephemeralWorkspace) : null,
      null,
      null,
    );
  }
  for (const instance of state.remoteInstances) {
    if (instance.status !== "joined") continue;
    const visitRemote = (session: SessionSummary, project: ProjectFace | null): void => {
      if (isRoutineRun(session) || isSwarmWorker(session) || isLinkedPlanPlanner(session)) {
        if (session.live !== "live") return;
      } else {
        const reminderDue =
          !isSessionSettled(session) &&
          session.snoozed !== true &&
          typeof session.reminderAtMs === "number";
        const swarmAwaiting = session.live === "live" && isActiveSwarmSession(state, session);
        if (!reminderDue && !swarmAwaiting) return;
      }
      visit(session, project, instance.id, instance.nickname);
    };
    for (const group of instance.projects) {
      const face = projectFaceFor(state, instance.id, group.project);
      for (const session of group.sessions) visitRemote(session, face);
    }
    for (const session of instance.ephemeralSessions ?? []) {
      const face = session.ephemeralWorkspace
        ? ephemeralProjectFace(state, instance.id, session.ephemeralWorkspace)
        : null;
      visitRemote(session, face);
    }
  }
  out.sort((a, b) => b.mark.atMs - a.mark.atMs);
  return out;
}
