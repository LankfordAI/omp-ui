import { randomUUID } from "node:crypto";
import {
  LIMITS_STATUS_KEY,
  LOCAL_MACHINE_KEY,
  SESSION_SPEND_STATUS_KEY,
  SWARM_COORDINATOR_TOOL_NAME,
  SWARM_LIMITS,
  SWARM_POST_TOOL_NAME,
  SWARM_READ_TOOL_NAME,
  SwarmStore,
  agentEndAwaitsAsyncWork,
  buildSwarmModelsReport,
  collectSyncPauseFallbacks,
  checkSwarmPostCaps,
  checkSwarmSpendCap,
  checkSwarmWakeCaps,
  deriveSwarmSummary,
  deriveSwarmTitle,
  fleetWakeAcknowledgedId,
  formatSwarmCoordinatorKickoff,
  formatSwarmMemberBriefPrompt,
  formatSwarmReopenPrompt,
  formatSwarmRosterSummary,
  formatSwarmModelsReport,
  formatSwarmWakeDigest,
  isNonTerminalAgentEnd,
  isObject,
  isSwarmReopenable,
  isUsageLimitError,
  mergeSwarmRoleModelOverrides,
  normalizeControlFrame,
  modelSelectorProvider,
  observedFrameModel,
  observedFrameThinkingLevel,
  normalizeSwarmActivityLabel,
  normalizeSwarmHandle,
  normalizeSwarmTarget,
  parseLimits,
  parseSessionSpendSnapshot,
  parseSwarmAddMemberArgs,
  parseProjectSwarmRoleModels,
  resolveSwarmTargets,
  sanitizeSwarmTitle,
  swarmActivityLabel,
  swarmMemberMachineKey,
  swarmStateLabel,
  swarmWakeArmMessage,
  swarmWakeCommandId,
  swarmWakeDeliveredCard,
  swarmsRootDir,
  usageResetMs,
  validateSwarmPostBody,
  type ApprovalMode,
  type FleetEphemeralWorkspace,
  type HostToolCall,
  type LimitsView,
  type ModelCatalogSnapshot,
  type NewRpcSpawnRequest,
  type OwnedSessionRecord,
  type RpcFrame,
  type ResolvedSwarmRoleModel,
  type SessionWorktree,
  type SwarmActivityEntry,
  type SwarmCloseReason,
  type SwarmDetail,
  type SwarmEvent,
  type SwarmMember,
  type SwarmMeta,
  type SwarmPost,
  type SwarmPostsPage,
  type SwarmResumeOptions,
  type SwarmRole,
  type SwarmRoleModels,
  type SwarmStartOptions,
  type SwarmSummary,
  type SwarmWakeCard,
  type SwarmWakeKind,
  type SwarmWorkerToolCallPayload,
} from "@omp-ui/core";
import type { SwarmNotificationPayload } from "./desktop-notifier";
import type { FrameObserver } from "./frame-observer";
import type { HostCallControl } from "./host-bridge";

const RESUME_RETRY_BACKOFF_MS = [2_000, 5_000, 15_000] as const;
const HOST_UNREACHABLE_PAUSE_REASON = "host unreachable";

// Mirrors the untitled check in session-manager.ts: a missing title or the
// placeholder "New session" counts as untitled, so an explicit swarm title may
// claim it. Any other cachedTitle (a user rename, an omp-native title) wins.
function isUntitledSessionTitle(title: string | null | undefined): boolean {
  const trimmed = title?.trim();
  return !trimmed || trimmed.toLowerCase() === "new session";
}

/** Collapse whitespace and cap an OS-notification body at 160 chars. */
function truncateSwarmNotifyBody(text: string): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  return collapsed.length > 160 ? `${collapsed.slice(0, 159)}…` : collapsed;
}

export interface SwarmLimitsConfig {
  maxMembers: number;
  maxConcurrentLive: number;
  maxPostsPerSwarm: number;
  maxPostBodyBytes: number;
  maxWakesPerMember: number;
  maxWakesPerSwarm: number;
  wakeDebounceMs: number;
  quiescenceMs: number;
  warmParkGraceMs: number;
  defaultReadLimit: number;
  maxReadLimit: number;
  maxActivityEntries: number;
  activityLabelMaxChars: number;
  activityThrottleMs: number;
}

export interface SwarmManagerDeps {
  registryFile: string;
  isEnabled: () => boolean;
  getRoleModels?: (projectCwd: string) => Record<SwarmRole, ResolvedSwarmRoleModel | null>;
  getDefaultSpendCapUsd?: () => number | null;
  getFavorites?: () => readonly string[];
  getModelCatalog?: () => Promise<ModelCatalogSnapshot>;
  isProviderReachable?: (provider: string) => Promise<boolean>;
  getSessions: () => readonly OwnedSessionRecord[];
  getSession: (tabId: string) => OwnedSessionRecord | undefined;
  updateSession: (
    tabId: string,
    patch: Partial<Omit<OwnedSessionRecord, "tabId">>,
  ) => unknown;
  isLive: (tabId: string) => boolean;
  isTurnRunning: (tabId: string) => boolean;
  isTurnAwaitingAsyncWork: (tabId: string) => boolean;
  awaitingHumanAnswer: (tabId: string) => boolean;
  isViewed: (tabId: string) => boolean;
  getSessionSpendCost?: (tabId: string) => number | null;
  /** Returns a user-facing refusal reason if the tab is in Plan, Vibe, or unfinished Goal mode. */
  activeModeConflict: (tabId: string) => string | null;
  setCoordinatorHostTools: (tabId: string, role: "coordinator" | "none") => Promise<boolean>;
  sendRpc: (tabId: string, cmd: RpcFrame) => void;
  spawnWorker: (opts: {
    request: NewRpcSpawnRequest;
    initialCommands?: RpcFrame[];
    buildInitialCommands?: (worktree: SessionWorktree | null) => RpcFrame[];
    onSpawnRegistered?: (tabId: string, record: OwnedSessionRecord) => void;
    model: string | null;
    thinkingLevel: string | null;
    approvalMode: ApprovalMode | null;
  }) => Promise<{ tabId: string }>;
  resumeWorker: (tabId: string, initialCommands: RpcFrame[]) => Promise<void>;
  parkWorker: (tabId: string) => Promise<boolean>;
  settleMember: (tabId: string) => Promise<boolean>;
  abortMember: (tabId: string) => void;
  cancelPendingHumanGates?: (tabId: string) => void;
  setSessionModel: (
    tabId: string,
    model: string,
    thinkingLevel: string | null,
  ) => Promise<void>;
  resolveModelChoice: (
    model: string,
    thinkingLevel: string | null,
    projectCwd: string,
    opts?: { allowEmbeddedLevel?: boolean },
  ) => Promise<
    | { ok: true; model: string; thinkingLevel: string | null }
    | { ok: false; reason: string }
  >;
  checkCheckoutDirty: (projectCwd: string) => Promise<boolean | null>;
  getHeadRef: (projectCwd: string) => Promise<{ baseRef: string | null; baseBranch: string | null }>;
  landedFinishWorktree: (
    tabId: string,
    landedOn?: string,
  ) => Promise<{ ok: true; destination: string } | { ok: false; reason: string }>;
  /** Cross-host /swarm worker hooks (Phase 8); all optional so local-only setups work unchanged. */
  resolveRemotePlacement?: (opts: {
    projectCwd: string;
    machine?: string;
    requires?: string[];
    branch?: string;
  }) => Promise<
    | {
        ok: true;
        machineKey: string;
        machineLabel: string;
        projectCwd: string;
        syncBaseRef?: string | null;
        ephemeralWorkspace?: FleetEphemeralWorkspace | null;
      }
    | { ok: false; reason: string }
  >;
  spawnRemoteWorker?: (
    machineKey: string,
    req: NewRpcSpawnRequest,
    opts: {
      model: string | null;
      thinkingLevel: string | null;
      approvalMode: ApprovalMode | null;
    },
  ) => Promise<{ tabId: string }>;
  resumeRemoteWorker?: (
    machineKey: string,
    tabId: string,
    initialCommands: RpcFrame[],
  ) => Promise<void>;
  parkRemoteWorker?: (machineKey: string, tabId: string) => Promise<boolean>;
  settleRemoteMember?: (machineKey: string, tabId: string) => Promise<boolean>;
  abortRemoteMember?: (machineKey: string, tabId: string) => void;
  setRemoteSessionModel?: (
    machineKey: string,
    tabId: string,
    model: string,
    thinkingLevel: string | null,
  ) => Promise<void>;
  sendRemoteRpc?: (machineKey: string, tabId: string, cmd: RpcFrame) => void;
  pullRemoteWorkerBranch?: (
    tabId: string,
  ) => Promise<{ ok: true; localBranch: string } | { ok: false; reason: string }>;
  isMachineJoined?: (machineKey: string) => boolean;
  localInstanceId?: () => string;
  broadcast: () => void;
  emitEvent: (event: SwarmEvent) => void;
  notifySwarm?: (payload: SwarmNotificationPayload) => void;
  clearSwarmNotification?: (tabId: string) => void;
  now?: () => number;
  limits?: Partial<SwarmLimitsConfig>;
}

interface PendingWakeBatch {
  fromSeq: number;
  toSeq: number;
  kind: SwarmWakeKind;
  timer: ReturnType<typeof setTimeout> | null;
  inFlightWakeId: string | null;
  retryAttempt: number;
  retryTimer: ReturnType<typeof setTimeout> | null;
}

interface MemberRuntime {
  limits: LimitsView | null;
  failedOnLimit: boolean;
  lastErrorMessage: string | null;
  stallAborted: boolean;
  /** Set on reopen when the coordinator is dormant: the next spend snapshot rebases its baseline instead of counting closed-interval spend. */
  pendingSpendRebase: boolean;
  spendUsd: number;
  warmParkTimer: ReturnType<typeof setTimeout> | null;
  pendingWake: PendingWakeBatch | null;
  /** True from the moment a wake/steer prompt is dispatched until the member's turn starts or the dispatch fails. */
  wakingPromptSent: boolean;
  lastActivity: SwarmActivityEntry | null;
  lastLabelAtMs: number;
  pendingLabel: string | null;
  activityTimer: ReturnType<typeof setTimeout> | null;
}

interface SwarmRuntime {
  meta: SwarmMeta;
  initialTitle: string;
  activityGen: number;
  quiescenceTimer: ReturnType<typeof setTimeout> | null;
  spendFlushTimer: ReturnType<typeof setTimeout> | null;
  postIds: Set<string>;
  opChain: Promise<unknown>;
  statusWaiters: Set<() => void>;
  posts: SwarmPost[] | null;
  activity: SwarmActivityEntry[] | null;
}

export class SwarmManager implements FrameObserver {
  private readonly store: SwarmStore;
  private readonly limits: SwarmLimitsConfig;
  private readonly now: () => number;
  private readonly swarms = new Map<string, SwarmRuntime>();
  private readonly tabToSwarm = new Map<string, { swarmId: string; memberId: string }>();
  private readonly memberRuntime = new Map<string, MemberRuntime>();
  private readonly wakeIdToMember = new Map<string, { swarmId: string; memberId: string; toSeq: number }>();
  private readonly pendingStartTabs = new Set<string>();
  private readonly suppressNextTurnEndTabs = new Set<string>();
  private disposed = false;

  constructor(private readonly deps: SwarmManagerDeps) {
    this.store = new SwarmStore(swarmsRootDir(deps.registryFile));
    this.limits = { ...SWARM_LIMITS, ...deps.limits };
    this.now = deps.now ?? Date.now;
  }

  /** Hydrate existing swarms from disk and prune orphaned directories whose coordinator no longer exists. */
  loadFromDisk(): void {
    const sessions = this.deps.getSessions();
    const validTabs = new Set(sessions.map((s) => s.tabId));
    this.store.pruneOrphanedSwarms(validTabs);

    const loaded: SwarmMeta[] = [];
    for (const swarmId of this.store.listSwarmIds()) {
      const meta = this.store.readMeta(swarmId);
      if (meta) loaded.push(meta);
    }
    // Hydrate closed/older swarms before active/newer ones so tabToSwarm always resolves to the latest swarm for a coordinator tab.
    loaded.sort((a, b) => {
      const aClosed = a.status === "closed" ? 0 : 1;
      const bClosed = b.status === "closed" ? 0 : 1;
      if (aClosed !== bClosed) return aClosed - bClosed;
      return a.createdAtMs - b.createdAtMs;
    });
    for (const meta of loaded) {
      const swarmId = meta.swarmId;
      const isClosed = meta.status === "closed";
      let hadInFlight = false;
      let changed = false;
      for (const m of meta.members) {
        if ((m.state === "booting" || m.state === "active") && !this.deps.isLive(m.tabId)) {
          m.state = "waiting";
          hadInFlight = true;
          changed = true;
        }
      }
      const posts = isClosed ? null : this.store.readPosts(swarmId);
      const activity = isClosed ? null : this.store.readActivity(swarmId);
      let hasUndeliveredMentions = false;
      if (meta.status === "active" && posts !== null) {
        for (const m of meta.members) {
          if (m.state === "retired" || m.state === "paused") continue;
          if (posts.some((p) => p.seq > m.deliveredSeq && p.resolvedMemberIds.includes(m.memberId))) {
            hasUndeliveredMentions = true;
            break;
          }
        }
        if (hadInFlight || hasUndeliveredMentions) {
          meta.status = "paused";
          meta.pauseReason = "App restarted while swarm was active — click Resume to continue.";
          changed = true;
        }
      }
      if (changed) this.store.writeMeta(meta);
      const firstPost = posts?.find((p) => p.seq === 1);
      const runtime: SwarmRuntime = {
        meta,
        initialTitle: firstPost ? deriveSwarmTitle(firstPost.body) : meta.title,
        activityGen: 0,
        quiescenceTimer: null,
        spendFlushTimer: null,
        postIds: new Set(posts ? posts.map((p) => p.postId) : []),
        opChain: Promise.resolve(),
        statusWaiters: new Set(),
        posts,
        activity,
      };
      this.swarms.set(swarmId, runtime);
      const memberIds = new Set(meta.members.map((m) => m.memberId));
      for (const m of meta.members) {
        this.tabToSwarm.set(m.tabId, { swarmId, memberId: m.memberId });
        if (typeof m.spendUsd === "number" && Number.isFinite(m.spendUsd) && m.spendUsd > 0) {
          this.getMemberRuntime(m.memberId).spendUsd = m.spendUsd;
        }
      }
      if (activity !== null) {
        for (const entry of activity) {
          if (memberIds.has(entry.memberId)) {
            this.getMemberRuntime(entry.memberId).lastActivity = entry;
          }
        }
      }
      if (!isClosed) {
        for (const m of meta.members) {
          this.syncMemberActivity(runtime, m, false);
        }
        if (meta.status === "active") {
          this.maybeArmQuiescence(runtime);
        }
      }
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const runtime of this.swarms.values()) {
      this.flushPendingSpend(runtime);
      if (runtime.quiescenceTimer !== null) {
        clearTimeout(runtime.quiescenceTimer);
        runtime.quiescenceTimer = null;
      }
      this.notifyStatusWaiters(runtime);
    }
    for (const rt of this.memberRuntime.values()) {
      this.clearMemberTimers(rt);
    }
    this.memberRuntime.clear();
    this.wakeIdToMember.clear();
    this.suppressNextTurnEndTabs.clear();
  }

  /** Experimental /swarm gate toggled in Settings: pause active swarms and cancel timers when disabled. */
  onEnabledChanged(enabled: boolean): void {
    if (enabled || this.disposed) return;
    for (const runtime of this.swarms.values()) {
      for (const m of runtime.meta.members) {
        const rt = this.memberRuntime.get(m.memberId);
        if (rt) this.clearMemberTimers(rt);
      }
      if (runtime.meta.status === "active") {
        this.tripSwarmPause(runtime, "/swarm orchestration was disabled in Settings.");
      } else {
        this.cancelQuiescenceTimer(runtime);
      }
    }
  }

  private getMemberRuntime(memberId: string): MemberRuntime {
    let rt = this.memberRuntime.get(memberId);
    if (!rt) {
      rt = {
        limits: null,
        failedOnLimit: false,
        lastErrorMessage: null,
        stallAborted: false,
        pendingSpendRebase: false,
        spendUsd: 0,
        warmParkTimer: null,
        pendingWake: null,
        wakingPromptSent: false,
        lastActivity: null,
        lastLabelAtMs: 0,
        pendingLabel: null,
        activityTimer: null,
      };
      this.memberRuntime.set(memberId, rt);
    }
    return rt;
  }

  private ensurePostsLoaded(runtime: SwarmRuntime): SwarmPost[] {
    if (runtime.posts === null) {
      const posts = this.store.readPosts(runtime.meta.swarmId);
      runtime.posts = posts;
      for (const p of posts) runtime.postIds.add(p.postId);
    }
    return runtime.posts;
  }

  private ensureActivityLoaded(runtime: SwarmRuntime): SwarmActivityEntry[] {
    if (runtime.activity === null) {
      runtime.activity = this.store.readActivity(runtime.meta.swarmId);
    }
    return runtime.activity;
  }

  private flushPendingSpend(runtime: SwarmRuntime): void {
    if (runtime.spendFlushTimer !== null) {
      clearTimeout(runtime.spendFlushTimer);
      runtime.spendFlushTimer = null;
      this.store.writeMeta(runtime.meta);
    }
  }

  private clearMemberTimers(rt: MemberRuntime): void {
    if (rt.warmParkTimer !== null) {
      clearTimeout(rt.warmParkTimer);
      rt.warmParkTimer = null;
    }
    if (rt.pendingWake !== null) {
      if (rt.pendingWake.timer !== null) clearTimeout(rt.pendingWake.timer);
      if (rt.pendingWake.retryTimer !== null) clearTimeout(rt.pendingWake.retryTimer);
      rt.pendingWake = null;
    }
    if (rt.activityTimer !== null) {
      clearTimeout(rt.activityTimer);
      rt.activityTimer = null;
    }
    rt.pendingLabel = null;
    rt.wakingPromptSent = false;
  }

  private notifyStatusWaiters(runtime: SwarmRuntime): void {
    if (runtime.statusWaiters.size === 0) return;
    const waiters = [...runtime.statusWaiters];
    runtime.statusWaiters.clear();
    for (const wake of waiters) wake();
  }

  private serializeSwarmOp<T>(runtime: SwarmRuntime, work: () => Promise<T>): Promise<T> {
    const run = runtime.opChain.catch(() => undefined).then(work);
    runtime.opChain = run.catch(() => undefined);
    return run;
  }

  private trackWakeId(wakeId: string, entry: { swarmId: string; memberId: string; toSeq: number }): void {
    if (this.wakeIdToMember.has(wakeId)) this.wakeIdToMember.delete(wakeId);
    this.wakeIdToMember.set(wakeId, entry);
    while (this.wakeIdToMember.size > 512) {
      const oldest = this.wakeIdToMember.keys().next().value;
      if (oldest === undefined) break;
      this.wakeIdToMember.delete(oldest);
    }
  }

  private pruneWakeIdsForMember(memberId: string): void {
    for (const [wakeId, entry] of this.wakeIdToMember) {
      if (entry.memberId === memberId) this.wakeIdToMember.delete(wakeId);
    }
  }

  private pruneWakeIdsForSwarm(swarmId: string): void {
    for (const [wakeId, entry] of this.wakeIdToMember) {
      if (entry.swarmId === swarmId) this.wakeIdToMember.delete(wakeId);
    }
  }

  private pendingApprovalsFor(meta: SwarmMeta): string[] {
    const out: string[] = [];
    for (const m of meta.members) {
      if (m.state === "retired") continue;
      if (this.deps.isLive(m.tabId) && this.deps.awaitingHumanAnswer(m.tabId)) {
        out.push(m.tabId);
      }
    }
    return out;
  }

  private buildSummary(meta: SwarmMeta): SwarmSummary {
    let unlandedWorktreeCount = 0;
    for (const m of meta.members) {
      if (m.role !== "coordinator" && m.workspace === "worktree" && this.deps.getSession(m.tabId)?.worktree != null) {
        unlandedWorktreeCount++;
      }
    }
    return deriveSwarmSummary(meta, this.pendingApprovalsFor(meta), unlandedWorktreeCount);
  }

  private buildDetail(meta: SwarmMeta): SwarmDetail {
    return {
      meta: structuredClone(meta),
      summary: this.buildSummary(meta),
    };
  }

  private memberAwaitingHuman(member: SwarmMember): boolean {
    return (
      member.state !== "retired" &&
      this.deps.isLive(member.tabId) &&
      this.deps.awaitingHumanAnswer(member.tabId)
    );
  }

  private cancelPendingActivityLabel(rt: MemberRuntime): void {
    if (rt.activityTimer !== null) {
      clearTimeout(rt.activityTimer);
      rt.activityTimer = null;
    }
    rt.pendingLabel = null;
  }

  private appendActivity(
    runtime: SwarmRuntime,
    member: SwarmMember,
    rawLabel: string,
    emit = true,
  ): void {
    const activity = this.ensureActivityLoaded(runtime);
    if (activity.length >= this.limits.maxActivityEntries + 500) return;
    const label = normalizeSwarmActivityLabel(rawLabel);
    const seq = (activity.at(-1)?.seq ?? 0) + 1;
    const entry: SwarmActivityEntry = {
      seq,
      memberId: member.memberId,
      atMs: this.now(),
      state: member.state,
      awaitingHuman: this.memberAwaitingHuman(member),
      label,
    };
    this.store.appendActivity(runtime.meta.swarmId, entry);
    activity.push(entry);
    this.getMemberRuntime(member.memberId).lastActivity = entry;
    if (emit) {
      this.deps.emitEvent({
        tabId: member.tabId,
        swarmId: runtime.meta.swarmId,
        revision: runtime.meta.revision,
        kind: "activity",
        activity: entry,
      });
    }
  }

  private syncMemberActivity(runtime: SwarmRuntime, member: SwarmMember, emit = true): void {
    if (runtime.meta.status === "closed" && member.state !== "retired") return;
    const awaiting = this.memberAwaitingHuman(member);
    const rt = this.getMemberRuntime(member.memberId);
    const prev = rt.lastActivity;
    if (prev !== null && prev.state === member.state && prev.awaitingHuman === awaiting) return;
    this.cancelPendingActivityLabel(rt);
    this.appendActivity(
      runtime,
      member,
      awaiting ? "Waiting on you" : swarmStateLabel(member.state, member.pauseReason),
      emit,
    );
  }

  private noteMemberLabel(runtime: SwarmRuntime, member: SwarmMember, rawLabel: string): void {
    if (runtime.meta.status === "closed") return;
    const label = normalizeSwarmActivityLabel(rawLabel);
    this.syncMemberActivity(runtime, member);
    const rt = this.getMemberRuntime(member.memberId);
    const prev = rt.lastActivity;
    if (prev !== null && prev.awaitingHuman) return;
    if (prev !== null && prev.label === label) {
      this.cancelPendingActivityLabel(rt);
      return;
    }
    if (this.ensureActivityLoaded(runtime).length >= this.limits.maxActivityEntries) return;
    const gap = this.now() - rt.lastLabelAtMs;
    if (rt.lastLabelAtMs === 0 || gap >= this.limits.activityThrottleMs) {
      this.cancelPendingActivityLabel(rt);
      this.appendActivity(runtime, member, label);
      rt.lastLabelAtMs = this.now();
      return;
    }
    rt.pendingLabel = label;
    if (rt.activityTimer === null) {
      const delay = Math.max(0, this.limits.activityThrottleMs - gap);
      rt.activityTimer = setTimeout(() => {
        rt.activityTimer = null;
        const pending = rt.pendingLabel;
        rt.pendingLabel = null;
        if (
          this.disposed ||
          pending === null ||
          runtime.meta.status === "closed" ||
          member.state !== "active"
        ) {
          return;
        }
        this.syncMemberActivity(runtime, member);
        if (rt.lastActivity?.awaitingHuman || rt.lastActivity?.label === pending) return;
        if (this.ensureActivityLoaded(runtime).length >= this.limits.maxActivityEntries) return;
        this.appendActivity(runtime, member, pending);
        rt.lastLabelAtMs = this.now();
      }, delay);
      rt.activityTimer.unref?.();
    }
  }

  private persistAndEmitMeta(runtime: SwarmRuntime, tabId?: string): void {
    if (runtime.spendFlushTimer !== null) {
      clearTimeout(runtime.spendFlushTimer);
      runtime.spendFlushTimer = null;
    }
    runtime.meta.revision++;
    this.store.writeMeta(runtime.meta);
    const detail = this.buildDetail(runtime.meta);
    this.deps.emitEvent({
      tabId: tabId ?? runtime.meta.coordinatorTabId,
      swarmId: runtime.meta.swarmId,
      revision: runtime.meta.revision,
      kind: "meta",
      detail,
    });
    for (const m of runtime.meta.members) {
      this.syncMemberActivity(runtime, m);
    }
    this.deps.broadcast();
  }

  // ── Public queries & hooks ────────────────────────────────────────────────

  listSummaries(): SwarmSummary[] {
    for (const runtime of this.swarms.values()) {
      if (runtime.meta.status === "closed") continue;
      for (const m of runtime.meta.members) {
        this.syncMemberActivity(runtime, m);
      }
    }
    return [...this.swarms.values()]
      .sort((a, b) => b.meta.createdAtMs - a.meta.createdAtMs)
      .map((r) => this.buildSummary(r.meta));
  }

  /** True when `tabId` is registered as any member (local or remote) of a tracked swarm. */
  ownsTab(tabId: string): boolean {
    return this.tabToSwarm.has(tabId);
  }

  /** Alias for `onFrame` used by remote `rpc:frame` forwarding in MainBackend. */
  onRpcFrame(tabId: string, frame: RpcFrame): void {
    this.onFrame(tabId, frame);
  }

  private isRemoteMember(member: Pick<SwarmMember, "machineKey">): boolean {
    return swarmMemberMachineKey(member) !== LOCAL_MACHINE_KEY;
  }

  private sendRpcToMember(member: SwarmMember, cmd: RpcFrame): void {
    const machineKey = swarmMemberMachineKey(member);
    if (machineKey !== LOCAL_MACHINE_KEY && this.deps.sendRemoteRpc) {
      this.deps.sendRemoteRpc(machineKey, member.tabId, cmd);
      return;
    }
    this.deps.sendRpc(member.tabId, cmd);
  }

  private resumeMemberSession(member: SwarmMember, initialCommands: RpcFrame[]): Promise<void> {
    const machineKey = swarmMemberMachineKey(member);
    if (machineKey !== LOCAL_MACHINE_KEY && this.deps.resumeRemoteWorker) {
      return this.deps.resumeRemoteWorker(machineKey, member.tabId, initialCommands);
    }
    return this.deps.resumeWorker(member.tabId, initialCommands);
  }

  private parkMemberSession(member: SwarmMember): Promise<boolean> {
    const machineKey = swarmMemberMachineKey(member);
    if (machineKey !== LOCAL_MACHINE_KEY && this.deps.parkRemoteWorker) {
      return this.deps.parkRemoteWorker(machineKey, member.tabId);
    }
    return this.deps.parkWorker(member.tabId);
  }

  private settleMemberSession(member: SwarmMember): Promise<boolean> {
    const machineKey = swarmMemberMachineKey(member);
    if (machineKey !== LOCAL_MACHINE_KEY && this.deps.settleRemoteMember) {
      return this.deps.settleRemoteMember(machineKey, member.tabId);
    }
    return this.deps.settleMember(member.tabId);
  }

  private abortMemberSession(member: SwarmMember): void {
    const machineKey = swarmMemberMachineKey(member);
    if (machineKey !== LOCAL_MACHINE_KEY && this.deps.abortRemoteMember) {
      this.deps.abortRemoteMember(machineKey, member.tabId);
      return;
    }
    this.deps.abortMember(member.tabId);
  }

  private setMemberSessionModel(
    member: SwarmMember,
    model: string,
    thinkingLevel: string | null,
  ): Promise<void> {
    const machineKey = swarmMemberMachineKey(member);
    if (machineKey !== LOCAL_MACHINE_KEY && this.deps.setRemoteSessionModel) {
      return this.deps.setRemoteSessionModel(machineKey, member.tabId, model, thinkingLevel);
    }
    return this.deps.setSessionModel(member.tabId, model, thinkingLevel);
  }

  getDetailByTab(tabId: string): SwarmDetail | null {
    const ref = this.tabToSwarm.get(tabId);
    if (!ref) return null;
    const runtime = this.swarms.get(ref.swarmId);
    if (!runtime) return null;
    return this.buildDetail(runtime.meta);
  }

  listPostsByTab(tabId: string, afterSeq: number, limit: number): SwarmPostsPage {
    const ref = this.tabToSwarm.get(tabId);
    if (!ref) return { posts: [], hasMore: false, headSeq: 0 };
    const runtime = this.swarms.get(ref.swarmId);
    if (!runtime) return { posts: [], hasMore: false, headSeq: 0 };
    const all = this.ensurePostsLoaded(runtime);
    const headSeq = all.length > 0 ? all[all.length - 1]!.seq : 0;
    const capped = Math.max(1, Math.min(200, Math.floor(Number.isFinite(limit) ? limit : 50)));
    if (afterSeq < 0) {
      const beforeSeq = -afterSeq;
      const older = all.filter((p) => p.seq < beforeSeq);
      const hasMore = older.length > capped;
      return { posts: hasMore ? older.slice(older.length - capped) : older, hasMore, headSeq };
    }
    if (afterSeq > 0) {
      const newer = all.filter((p) => p.seq > afterSeq);
      const hasMore = newer.length > capped;
      return { posts: hasMore ? newer.slice(0, capped) : newer, hasMore, headSeq };
    }
    const hasMore = all.length > capped;
    return { posts: hasMore ? all.slice(all.length - capped) : all, hasMore, headSeq };
  }

  listActivityByTab(
    tabId: string,
    swarmId: string,
    afterSeq: number,
    limit: number,
  ): SwarmActivityEntry[] {
    const ref = this.tabToSwarm.get(tabId);
    if (!ref || ref.swarmId !== swarmId) return [];
    const runtime = this.swarms.get(ref.swarmId);
    if (!runtime) return [];
    const capped = Math.max(1, Math.min(500, Math.floor(Number.isFinite(limit) ? limit : 500)));
    return this.ensureActivityLoaded(runtime).filter((e) => e.seq > afterSeq).slice(0, capped);
  }

  /** Returns active member identity when `tabId` is a non-retired member of a non-closed swarm. */
  isActiveMember(tabId: string): { role: SwarmRole; handle: string } | null {
    const ref = this.tabToSwarm.get(tabId);
    if (!ref) return null;
    const runtime = this.swarms.get(ref.swarmId);
    if (!runtime || runtime.meta.status === "closed") return null;
    const member = runtime.meta.members.find((m) => m.memberId === ref.memberId);
    if (!member || member.state === "retired") return null;
    return { role: member.role, handle: member.handle };
  }

  /** True when `tabId` is a non-retired member of a non-closed swarm (blocks settle-hibernation). */
  preventsSettleHibernation(tabId: string): boolean {
    if (!this.deps.isEnabled()) return false;
    const ref = this.tabToSwarm.get(tabId);
    if (!ref) return false;
    const runtime = this.swarms.get(ref.swarmId);
    if (!runtime || runtime.meta.status === "closed") return false;
    const member = runtime.meta.members.find((m) => m.memberId === ref.memberId);
    return member !== undefined && member.state !== "retired";
  }

  /** True when `tabId` belongs to a non-closed swarm and must veto Plan/Vibe/Goal entry. */
  preventsModeTransition(tabId: string): boolean {
    return this.preventsSettleHibernation(tabId);
  }

  /**
   * Suppress per-member desktop turnEnded notifications (and intermediate
   * unread marks) while the swarm is active/paused — for workers AND the
   * coordinator. `suppressNextTurnEndTabs` keeps suppression alive for the
   * closing/aborted turn after a close, until its terminal agent_end lands
   * (HibernationTracker runs before SwarmManager in observer order).
   */
  suppressesTurnEnded(tabId: string): boolean {
    if (this.suppressNextTurnEndTabs.has(tabId)) return true;
    const ref = this.tabToSwarm.get(tabId);
    if (!ref) return false;
    const runtime = this.swarms.get(ref.swarmId);
    if (!runtime || runtime.meta.status === "closed") return false;
    const member = runtime.meta.members.find((m) => m.memberId === ref.memberId);
    return member !== undefined && member.state !== "retired";
  }

  /**
   * True while `tabId` is the coordinator of an active swarm and at least one
   * non-retired, non-paused member is in flight (booting, active turn,
   * awaiting async work, or holding a queued/dispatched wake) and not blocked
   * on human input. Drives the ephemeral `SessionSummary.swarmWorking` badge.
   */
  hasInFlightWork(tabId: string): boolean {
    const ref = this.tabToSwarm.get(tabId);
    if (!ref) return false;
    const runtime = this.swarms.get(ref.swarmId);
    if (!runtime || runtime.meta.status !== "active") return false;
    if (runtime.meta.coordinatorTabId !== tabId) return false;
    for (const m of runtime.meta.members) {
      if (m.state === "retired" || m.state === "paused") continue;
      const live = this.deps.isLive(m.tabId);
      const blocked = live && this.deps.awaitingHumanAnswer(m.tabId);
      if (blocked) continue;
      const rt = this.memberRuntime.get(m.memberId);
      if (
        m.state === "booting" ||
        m.state === "active" ||
        (live && (this.deps.isTurnRunning(m.tabId) || this.deps.isTurnAwaitingAsyncWork(m.tabId))) ||
        rt?.pendingWake != null ||
        rt?.wakingPromptSent === true
      ) {
        return true;
      }
    }
    return false;
  }

  /** Host tool role a fresh/resumed rpc-ui process should receive on spawn. */
  hostToolRoleForRecord(record: OwnedSessionRecord): "none" | "coordinator" | "member" {
    if (!this.deps.isEnabled()) return "none";
    const membership = record.swarm ?? null;
    if (!membership) return "none";
    const runtime = this.swarms.get(membership.swarmId);
    if (!runtime || runtime.meta.status === "closed") return "none";
    const member = runtime.meta.members.find((m) => m.tabId === record.tabId);
    if (member) {
      if (member.state === "retired") return "none";
      return member.role === "coordinator" ? "coordinator" : "member";
    }
    // Freshly spawned worker reaching protocol ready before post-spawn member registration:
    return membership.role === "coordinator" ? "coordinator" : "member";
  }

  // ── Admission ─────────────────────────────────────────────────────────────

  private assertStartEligible(tabId: string): {
    record: OwnedSessionRecord;
    prevTabRef: { swarmId: string; memberId: string } | undefined;
    prevSwarm: OwnedSessionRecord["swarm"];
  } {
    if (!this.deps.isEnabled()) {
      throw new Error(
        "/swarm orchestration is disabled. Enable it in Settings → Swarm.",
      );
    }
    const record = this.deps.getSession(tabId);
    if (!record) throw new Error("Session not found.");
    if (record.chat) throw new Error("/swarm is not supported in a Chat session; open a project session.");
    if (record.routine != null) throw new Error("/swarm cannot start inside a Routine run.");
    if (record.mode !== "rpc-ui") throw new Error("/swarm requires a native (rpc-ui) session.");
    if (!this.deps.isLive(tabId)) throw new Error("/swarm requires a live session.");
    const prevTabRef = this.tabToSwarm.get(tabId);
    const prevSwarm = record.swarm ?? null;
    if (prevSwarm !== null || prevTabRef !== undefined) {
      const existingRuntime = prevTabRef ? this.swarms.get(prevTabRef.swarmId) : undefined;
      const canRestartClosedCoordinator =
        existingRuntime?.meta.status === "closed" &&
        (prevSwarm === null || prevSwarm.role === "coordinator");
      if (!canRestartClosedCoordinator) {
        throw new Error("This session already belongs to a swarm.");
      }
    }
    if (this.deps.isTurnRunning(tabId)) {
      throw new Error("Wait for the current turn to finish before starting /swarm.");
    }
    if (this.deps.awaitingHumanAnswer(tabId)) {
      throw new Error("Answer the pending dialog or plan review before starting /swarm.");
    }
    const modeConflict = this.deps.activeModeConflict(tabId);
    if (modeConflict !== null) {
      throw new Error(modeConflict);
    }
    return { record, prevTabRef, prevSwarm };
  }

  private effectiveRoleModels(
    projectCwd: string,
    runModels?: SwarmRoleModels | null,
  ): Record<SwarmRole, ResolvedSwarmRoleModel | null> {
    return mergeSwarmRoleModelOverrides(this.deps.getRoleModels?.(projectCwd), runModels);
  }

  async start(
    tabId: string,
    rawTask: string,
    opts: SwarmStartOptions = {},
  ): Promise<SwarmSummary> {
    const task = rawTask.trim();
    if (!task) {
      throw new Error("Usage: /swarm <task>");
    }
    if (this.pendingStartTabs.has(tabId)) {
      throw new Error("A swarm start is already in progress for this session.");
    }
    this.pendingStartTabs.add(tabId);
    try {
      let { record, prevTabRef, prevSwarm } = this.assertStartEligible(tabId);

      const runRoleModels = parseProjectSwarmRoleModels(opts.roleModels);
      const roleModels = this.effectiveRoleModels(record.projectCwd, runRoleModels);
      let coordModel = record.model;
      let coordThinking = record.thinkingLevel;
      if (
        roleModels.coordinator !== null &&
        (roleModels.coordinator.source === "run" || opts.preserveSessionModel !== true)
      ) {
        const configured = roleModels.coordinator;
        const choice = await this.deps.resolveModelChoice(
          configured.selector,
          null,
          record.projectCwd,
          { allowEmbeddedLevel: true },
        );
        if (!choice.ok) {
          throw new Error(
            configured.source === "run"
              ? `Selected swarm coordinator model "${configured.selector}" failed: ${choice.reason}`
              : `Configured ${configured.source} swarm coordinator model "${configured.selector}" failed: ${choice.reason}`,
          );
        }
        // Re-verify all admission guards after the async model probe so a
        // concurrent prompt, turn, mode change, or session exit is caught.
        const rechecked = this.assertStartEligible(tabId);
        record = rechecked.record;
        prevTabRef = rechecked.prevTabRef;
        prevSwarm = rechecked.prevSwarm;
        coordModel = choice.model;
        coordThinking =
          choice.thinkingLevel ?? (choice.model === record.model ? record.thinkingLevel : null);
      }

      const now = this.now();
    const swarmId = `sw-${randomUUID().slice(0, 12)}`;
    const coordinatorMemberId = `m-${randomUUID().slice(0, 12)}`;
    const explicitSwarmTitle =
      typeof opts.title === "string" ? sanitizeSwarmTitle(opts.title) : null;
    const title = explicitSwarmTitle ?? deriveSwarmTitle(task);
    const rawCoordSpend = this.deps.getSessionSpendCost?.(tabId) ?? null;
    const initialCoordSpend =
      typeof rawCoordSpend === "number" && Number.isFinite(rawCoordSpend) && rawCoordSpend > 0
        ? Math.round(rawCoordSpend * 10_000) / 10_000
        : 0;
    const coordinator: SwarmMember = {
      memberId: coordinatorMemberId,
      handle: "coordinator",
      group: null,
      role: "coordinator",
      tabId,
      sessionId: record.sessionId,
      workspace: "shared",
      worktreeBranch: null,
      worktreePath: null,
      model: coordModel,
      thinkingLevel: coordThinking,
      state: "active",
      pauseReason: null,
      resetsAtMs: null,
      briefPostSeq: 1,
      lastReadSeq: 1,
      deliveredSeq: 1,
      lastPostSeq: 0,
      wakeCount: 0,
      lastActivityMs: now,
      retiredAtMs: null,
      ...(initialCoordSpend > 0 ? { baselineSpendUsd: initialCoordSpend } : {}),
      spendUsd: 0,
    };

    const meta: SwarmMeta = {
      schemaVersion: 1,
      swarmId,
      title,
      ...(explicitSwarmTitle !== null ? { titleLocked: true } : {}),
      projectCwd: record.projectCwd,
      baseCwd: record.worktree?.path ?? record.projectCwd,
      coordinatorTabId: tabId,
      status: "active",
      pauseReason: null,
      revision: 1,
      postCount: 1,
      totalWakes: 0,
      totalSpendUsd: 0,
      spendCapUsd: opts.spendCapUsd !== undefined ? opts.spendCapUsd : (this.deps.getDefaultSpendCapUsd?.() ?? null),
      approvalMode: opts.approvalMode !== undefined ? opts.approvalMode : record.approvalMode,
      ...(runRoleModels !== null ? { roleModels: runRoleModels } : {}),
      lastQuiescencePostSeq: 0,
      members: [coordinator],
      deliveredWakeIds: [],
      createdAtMs: now,
      closedAtMs: null,
    };

    const initialPost: SwarmPost = {
      seq: 1,
      postId: `brief-${swarmId}-1`,
      fromMemberId: null,
      fromHandle: "user",
      to: ["coordinator"],
      resolvedMemberIds: [coordinatorMemberId],
      kind: "brief",
      body: task,
      createdAtMs: now,
    };

    const runtime: SwarmRuntime = {
      meta,
      initialTitle: title,
      activityGen: 1,
      quiescenceTimer: null,
      spendFlushTimer: null,
      postIds: new Set([initialPost.postId]),
      opChain: Promise.resolve(),
      statusWaiters: new Set(),
      posts: [initialPost],
      activity: [],
    };

    // Persist and register before upgrading host tools; roll back cleanly on failure.
    this.store.writeMeta(meta);
    this.store.appendPost(swarmId, initialPost);
    this.swarms.set(swarmId, runtime);
    this.tabToSwarm.set(tabId, { swarmId, memberId: coordinatorMemberId });
    this.deps.updateSession(tabId, {
      swarm: {
        swarmId,
        role: "coordinator",
        handle: "coordinator",
        group: null,
        coordinatorTabId: tabId,
      },
    });

    const rollbackStart = (): void => {
      this.swarms.delete(swarmId);
      this.memberRuntime.delete(coordinatorMemberId);
      if (prevTabRef !== undefined) {
        this.tabToSwarm.set(tabId, prevTabRef);
      } else {
        this.tabToSwarm.delete(tabId);
      }
      this.deps.updateSession(tabId, { swarm: prevSwarm });
      this.store.deleteSwarm(swarmId);
      this.deps.broadcast();
    };

    const toolsAcked = await this.deps.setCoordinatorHostTools(tabId, "coordinator");
    if (!toolsAcked) {
      rollbackStart();
      throw new Error("OMP rejected or timed out registering swarm coordinator host tools.");
    }

    if (
      coordModel !== null &&
      (coordModel !== record.model || coordThinking !== record.thinkingLevel)
    ) {
      try {
        await this.deps.setSessionModel(tabId, coordModel, coordThinking);
      } catch (err) {
        await this.deps.setCoordinatorHostTools(tabId, "none").catch(() => false);
        rollbackStart();
        throw err;
      }
    }

    // Claim an untitled session with the explicit swarm title (plan implementation
    // or dispatcher-provided) after all host-tool/model awaits succeed, so no
    // rollback path has to restore a title. Re-read the record here so a manual
    // rename landing during those awaits wins over us.
    const latestRecord = this.deps.getSession(tabId) ?? record;
    const explicitTitle =
      (typeof opts.title === "string" && opts.title.trim()) ||
      latestRecord.planImplementationSource?.planTitle?.trim() ||
      null;
    const applyExplicitSessionTitle =
      explicitTitle !== null && isUntitledSessionTitle(latestRecord.cachedTitle);
    if (applyExplicitSessionTitle) {
      this.deps.updateSession(tabId, { cachedTitle: explicitTitle });
    }

    const detail = this.buildDetail(meta);
    this.deps.emitEvent({
      tabId,
      swarmId,
      revision: meta.revision,
      kind: "meta",
      detail,
    });
    this.deps.emitEvent({
      tabId,
      swarmId,
      revision: meta.revision,
      kind: "post",
      post: initialPost,
      detail,
    });
    for (const m of runtime.meta.members) {
      this.syncMemberActivity(runtime, m);
    }
    this.deps.broadcast();

    // Deliver coordinator kickoff prompt
    const kickoffContext =
      typeof opts.kickoffContext === "string" && opts.kickoffContext.trim().length > 0
        ? opts.kickoffContext
        : null;
    if (applyExplicitSessionTitle) {
      this.deps.sendRpc(tabId, {
        id: `omp-ui-swarm-title-${swarmId}`,
        type: "set_session_name",
        name: explicitTitle,
      });
    }
    this.deps.sendRpc(tabId, {
      id: `omp-ui-swarm-kickoff-${swarmId}`,
      type: "prompt",
      message: formatSwarmCoordinatorKickoff(swarmId, title, task, roleModels, kickoffContext),
    });

      return detail.summary;
    } finally {
      this.pendingStartTabs.delete(tabId);
    }
  }

  // ── Host Tool Dispatch ────────────────────────────────────────────────────

  async handleHostToolCall(
    tabId: string,
    sessionId: string | null,
    call: HostToolCall,
    control?: HostCallControl,
  ): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
    if (!this.deps.isEnabled()) {
      return { ok: false, error: "/swarm orchestration is currently disabled." };
    }
    const ref = this.tabToSwarm.get(tabId);
    if (!ref) {
      return { ok: false, error: "This session does not belong to an active swarm." };
    }
    const runtime = this.swarms.get(ref.swarmId);
    if (!runtime) {
      return { ok: false, error: "Swarm state is no longer available." };
    }
    const member = runtime.meta.members.find((m) => m.memberId === ref.memberId);
    if (!member || member.state === "retired") {
      return { ok: false, error: "This member has been retired from the swarm." };
    }
    // Session identity fence: /new or /switch invalidates swarm authority
    const record = this.deps.getSession(tabId);
    const effectiveSessionId = sessionId ?? record?.sessionId ?? null;
    if (member.sessionId === null && effectiveSessionId !== null) {
      member.sessionId = effectiveSessionId;
      this.store.writeMeta(runtime.meta);
    } else if (
      member.sessionId !== null &&
      effectiveSessionId !== null &&
      member.sessionId !== effectiveSessionId
    ) {
      return {
        ok: false,
        error: "Session identity changed (/new or /switch); swarm authority is fenced.",
      };
    }

    if (call.toolName === SWARM_READ_TOOL_NAME) {
      return this.handleReadTool(runtime, member, call.args);
    }
    if (call.toolName === SWARM_POST_TOOL_NAME) {
      return this.handlePostTool(runtime, member, call.args);
    }
    if (call.toolName === SWARM_COORDINATOR_TOOL_NAME) {
      if (member.role !== "coordinator") {
        return { ok: false, error: "Only @coordinator may invoke omp-ui_swarm." };
      }
      return this.handleCoordinatorTool(runtime, member, call.args, control);
    }
    return { ok: false, error: `Unknown swarm tool: ${call.toolName}` };
  }

  /**
   * Executes a relayed board tool call (`omp-ui_swarm_post` / `omp-ui_swarm_read`)
   * from a remote worker hosted on `machineKey` (Phase 8).
   */
  async handleRemoteWorkerToolCall(
    machineKey: string,
    payload: SwarmWorkerToolCallPayload,
  ): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
    if (!this.deps.isEnabled()) {
      return { ok: false, error: "/swarm orchestration is currently disabled." };
    }
    const runtime = this.swarms.get(payload.swarmId);
    if (!runtime) {
      return { ok: false, error: "Swarm state is no longer available." };
    }
    const member = runtime.meta.members.find((m) => m.memberId === payload.memberId);
    if (!member) {
      return { ok: false, error: "Unknown swarm member." };
    }
    if (swarmMemberMachineKey(member) !== machineKey) {
      return {
        ok: false,
        error: `Swarm member @${member.handle} is not hosted on ${machineKey}.`,
      };
    }
    if (member.role === "coordinator") {
      return { ok: false, error: "Coordinator cannot invoke remote worker relay." };
    }
    if (member.state === "retired") {
      return { ok: false, error: "This member has been retired from the swarm." };
    }
    if (payload.tabId && member.tabId && payload.tabId !== member.tabId) {
      return { ok: false, error: "Tab identity mismatch for remote swarm member." };
    }
    // Bind materialized sessionId on first call; refuse on mismatch (/new or /switch fence).
    const effectiveSessionId = payload.sessionId ?? null;
    if (member.sessionId === null && effectiveSessionId !== null) {
      member.sessionId = effectiveSessionId;
      this.store.writeMeta(runtime.meta);
    } else if (
      member.sessionId !== null &&
      effectiveSessionId !== null &&
      member.sessionId !== effectiveSessionId
    ) {
      return {
        ok: false,
        error: "Session identity changed (/new or /switch); swarm authority is fenced.",
      };
    }

    if (payload.tool === SWARM_READ_TOOL_NAME) {
      return this.handleReadTool(runtime, member, payload.args);
    }
    if (payload.tool === SWARM_POST_TOOL_NAME) {
      return this.handlePostTool(runtime, member, payload.args);
    }
    return { ok: false, error: `Remote workers may only invoke board tools, not ${String(payload.tool)}.` };
  }

  /**
   * Handles remote host connectivity transitions (Phase 8).
   * - Offline: pause non-retired workers on `machineKey` with `pauseReason = "host unreachable"`
   *   and pause quiescence while offline without retiring or closing the swarm.
   * - Online: restore host-unreachable workers to `"waiting"`, re-sync read cursors / pending
   *   unread mentions, flush pending wakes, and re-arm quiescence.
   */
  onRemoteHostStatusChanged(machineKey: string, online: boolean): void {
    if (this.disposed || machineKey === LOCAL_MACHINE_KEY) return;
    for (const runtime of this.swarms.values()) {
      if (runtime.meta.status === "closed") continue;
      const affected = runtime.meta.members.filter(
        (m) => m.state !== "retired" && m.role !== "coordinator" && swarmMemberMachineKey(m) === machineKey,
      );
      if (affected.length === 0) continue;

      if (!online) {
        let changed = false;
        for (const m of affected) {
          const rt = this.getMemberRuntime(m.memberId);
          if (rt.warmParkTimer !== null) {
            clearTimeout(rt.warmParkTimer);
            rt.warmParkTimer = null;
          }
          if (rt.pendingWake !== null) {
            if (rt.pendingWake.timer !== null) {
              clearTimeout(rt.pendingWake.timer);
              rt.pendingWake.timer = null;
            }
            if (rt.pendingWake.retryTimer !== null) {
              clearTimeout(rt.pendingWake.retryTimer);
              rt.pendingWake.retryTimer = null;
            }
          }
          rt.wakingPromptSent = false;
          if (m.state !== "paused") {
            m.state = "paused";
            m.pauseReason = HOST_UNREACHABLE_PAUSE_REASON;
            m.lastActivityMs = this.now();
            changed = true;
          }
        }
        this.cancelQuiescenceTimer(runtime);
        if (changed) {
          runtime.activityGen++;
          this.persistAndEmitMeta(runtime, runtime.meta.coordinatorTabId);
          this.notifyStatusWaiters(runtime);
        }
        continue;
      }

      // Host rejoined: restore workers paused due to host unreachability and flush pending wakes.
      const restored: SwarmMember[] = [];
      for (const m of affected) {
        if (m.state === "paused" && m.pauseReason === HOST_UNREACHABLE_PAUSE_REASON) {
          this.clearMemberPause(m);
          m.lastActivityMs = this.now();
          restored.push(m);
        }
      }
      if (restored.length === 0) continue;
      runtime.activityGen++;
      this.persistAndEmitMeta(runtime, runtime.meta.coordinatorTabId);
      this.notifyStatusWaiters(runtime);

      if (runtime.meta.status === "active" && this.deps.isEnabled()) {
        const posts = this.ensurePostsLoaded(runtime);
        for (const m of restored) {
          const rt = this.getMemberRuntime(m.memberId);
          // Ensure any unread mentions that arrived while offline are queued for wake.
          let maxUnreadSeq = 0;
          for (const p of posts) {
            if (p.seq > m.deliveredSeq && p.seq > m.lastReadSeq && p.resolvedMemberIds.includes(m.memberId)) {
              if (p.seq > maxUnreadSeq) maxUnreadSeq = p.seq;
            }
          }
          if (rt.pendingWake !== null) {
            if (maxUnreadSeq > rt.pendingWake.toSeq) rt.pendingWake.toSeq = maxUnreadSeq;
            void this.flushWake(runtime, m);
          } else if (maxUnreadSeq > 0) {
            this.queueMentionWake(runtime, m.memberId, maxUnreadSeq, "mention");
            void this.flushWake(runtime, m);
          }
        }
        this.maybeArmQuiescence(runtime);
      }
    }
  }

  private handleReadTool(
    runtime: SwarmRuntime,
    member: SwarmMember,
    rawArgs: unknown,
  ): { ok: true; text: string } | { ok: false; error: string } {
    const args = isObject(rawArgs) ? rawArgs : {};
    const sinceSeq =
      typeof args.sinceSeq === "number" && Number.isInteger(args.sinceSeq) && args.sinceSeq >= 0
        ? args.sinceSeq
        : undefined;
    const from = typeof args.from === "string" ? args.from : undefined;
    const to = typeof args.to === "string" ? args.to : undefined;
    const limit =
      typeof args.limit === "number" && Number.isInteger(args.limit)
        ? Math.max(1, Math.min(this.limits.maxReadLimit, args.limit))
        : this.limits.defaultReadLimit;

    const allPosts = this.ensurePostsLoaded(runtime);
    const headSeq = allPosts.length > 0 ? allPosts[allPosts.length - 1]!.seq : 0;
    const fromNorm = from ? normalizeSwarmHandle(from) : null;
    const toNorm = to ? normalizeSwarmTarget(to) : null;
    const filtered = allPosts.filter((p) => {
      if (sinceSeq !== undefined && p.seq <= sinceSeq) return false;
      if (fromNorm && p.fromHandle !== fromNorm) return false;
      if (toNorm && !p.to.includes(toNorm)) return false;
      return true;
    });
    const hasMore = filtered.length > limit;
    const page = {
      posts: hasMore ? filtered.slice(0, limit) : filtered,
      hasMore,
      headSeq,
    };
    const highest = page.posts.length > 0 ? page.posts[page.posts.length - 1].seq : member.lastReadSeq;
    if (highest > member.lastReadSeq) {
      member.lastReadSeq = highest;
      this.persistAndEmitMeta(runtime, member.tabId);
    }
    const unread = Math.max(0, page.headSeq - member.lastReadSeq);
    const roster = formatSwarmRosterSummary(runtime.meta);
    const formattedPosts =
      page.posts.length === 0
        ? "(no matching posts)"
        : page.posts
            .map((p) => {
              const targets = p.to.map((t) => (t.startsWith("@") ? t : `@${t}`)).join(", ");
              return `#${p.seq} [${p.kind}] @${p.fromHandle} -> ${targets}:\n${p.body}`;
            })
            .join("\n\n---\n\n");

    return {
      ok: true,
      text: `${roster}\n\nShowing ${page.posts.length} post(s) (head=#${page.headSeq}, unread=${unread}, hasMore=${page.hasMore}):\n\n${formattedPosts}`,
    };
  }

  private handlePostTool(
    runtime: SwarmRuntime,
    member: SwarmMember,
    rawArgs: unknown,
  ): { ok: true; text: string } | { ok: false; error: string } {
    if (runtime.meta.status === "closed") {
      return { ok: false, error: "Swarm is closed; no further posts are accepted." };
    }
    if (runtime.meta.status === "paused") {
      return {
        ok: false,
        error: `Swarm is paused (${runtime.meta.pauseReason ?? "circuit breaker tripped"}); user intervention required.`,
      };
    }
    if (!isObject(rawArgs)) {
      return { ok: false, error: "omp-ui_swarm_post requires { to, body }." };
    }
    const rawTo = rawArgs.to;
    if (!Array.isArray(rawTo) || rawTo.length === 0 || !rawTo.every((v) => typeof v === "string")) {
      return { ok: false, error: "to must be a non-empty array of handles, group:<name>, or all." };
    }
    const validBody = validateSwarmPostBody(rawArgs.body);
    if (!validBody.ok) {
      return { ok: false, error: validBody.reason };
    }

    const postId =
      typeof rawArgs.postId === "string" && rawArgs.postId.trim().length > 0
        ? rawArgs.postId.trim().slice(0, 128)
        : `post-${randomUUID().slice(0, 12)}`;

    // Idempotency check
    if (runtime.postIds.has(postId)) {
      const existing = this.ensurePostsLoaded(runtime).find((p) => p.postId === postId);
      if (existing) {
        return {
          ok: true,
          text: `Already posted as #${existing.seq} (idempotent postId=${postId}).`,
        };
      }
    }

    // Circuit breakers
    const spendCheck = checkSwarmSpendCap(runtime.meta);
    if (!spendCheck.ok) {
      this.tripSwarmPause(runtime, spendCheck.reason);
      return { ok: false, error: spendCheck.reason };
    }
    const capCheck = checkSwarmPostCaps(runtime.meta, validBody.body);
    if (!capCheck.ok) {
      if (capCheck.swarmWide) this.tripSwarmPause(runtime, capCheck.reason);
      return { ok: false, error: capCheck.reason };
    }

    const resolution = resolveSwarmTargets(rawTo, runtime.meta.members, member.memberId);
    if (resolution.normalizedTargets.length === 0) {
      return {
        ok: false,
        error: `No valid recipients in to: ${rawTo.join(", ")}`,
      };
    }

    const post = this.appendPost(runtime, {
      postId,
      fromMemberId: member.memberId,
      fromHandle: member.handle,
      to: resolution.normalizedTargets,
      resolvedMemberIds: resolution.resolvedMemberIds,
      kind: "message",
      body: validBody.body,
    });
    member.lastPostSeq = post.seq;
    if (member.lastReadSeq === post.seq - 1) member.lastReadSeq = post.seq;
    member.lastActivityMs = this.now();
    runtime.activityGen++;
    this.cancelQuiescenceTimer(runtime);

    // Queue coalesced mention wakes for resolved targets
    for (const targetMemberId of resolution.resolvedMemberIds) {
      this.queueMentionWake(runtime, targetMemberId, post.seq, "mention");
    }

    const unknownNote =
      resolution.unknownTargets.length > 0
        ? ` (ignored unknown/retired targets: ${resolution.unknownTargets.join(", ")})`
        : "";
    return {
      ok: true,
      text: `Posted #${post.seq} to ${resolution.normalizedTargets.map((t) => `@${t}`).join(", ")}${unknownNote}.`,
    };
  }

  private hasUnreadExternalPosts(runtime: SwarmRuntime, member: SwarmMember): boolean {
    return this.ensurePostsLoaded(runtime).some(
      (p) => p.seq > member.lastReadSeq && p.fromMemberId !== member.memberId,
    );
  }

  private countUnreadExternalPosts(runtime: SwarmRuntime, member: SwarmMember): number {
    let count = 0;
    for (const p of this.ensurePostsLoaded(runtime)) {
      if (p.seq > member.lastReadSeq && p.fromMemberId !== member.memberId) count++;
    }
    return count;
  }

  private hasWorkingMember(runtime: SwarmRuntime): boolean {
    return runtime.meta.members.some((m) => {
      if (m.role === "coordinator" || m.state === "retired" || m.state === "paused") return false;
      if (m.state === "active" || m.state === "booting") return true;
      const rt = this.memberRuntime.get(m.memberId);
      if (rt?.pendingWake != null || rt?.wakingPromptSent === true) return true;
      return (
        this.deps.isLive(m.tabId) &&
        (this.deps.isTurnRunning(m.tabId) || this.deps.isTurnAwaitingAsyncWork(m.tabId))
      );
    });
  }

  private async handleCoordinatorTool(
    runtime: SwarmRuntime,
    coordinator: SwarmMember,
    rawArgs: unknown,
    control?: HostCallControl,
  ): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
    if (!isObject(rawArgs) || typeof rawArgs.action !== "string") {
      return { ok: false, error: "omp-ui_swarm requires an action." };
    }
    const runMutating = (
      fn: () => Promise<{ ok: true; text: string } | { ok: false; error: string }>,
    ): Promise<{ ok: true; text: string } | { ok: false; error: string }> => {
      control?.rearmWatchdog(180_000);
      return this.serializeSwarmOp(runtime, async () => {
        if (control?.signal.aborted) {
          return { ok: false, error: "Swarm tool call was cancelled before execution." };
        }
        return fn();
      });
    };
    switch (rawArgs.action) {
      case "status":
        return this.coordinatorStatus(runtime, coordinator, rawArgs, control?.signal);
      case "models":
        return this.coordinatorModels(runtime, rawArgs);
      case "title":
        return runMutating(() => this.coordinatorSetTitle(runtime, coordinator, rawArgs));
      case "add_member":
        return runMutating(() => this.coordinatorAddMember(runtime, coordinator, rawArgs));
      case "set_model":
        return runMutating(() => this.coordinatorSetModel(runtime, rawArgs));
      case "remove_member":
        return runMutating(() => this.coordinatorRemoveMember(runtime, rawArgs));
      case "close":
        return runMutating(() => this.coordinatorClose(runtime, rawArgs));
      default:
        return { ok: false, error: `Unknown omp-ui_swarm action: ${String(rawArgs.action)}` };
    }
  }

  private async coordinatorStatus(
    runtime: SwarmRuntime,
    coordinator: SwarmMember,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<{ ok: true; text: string }> {
    const rawWait =
      typeof args.waitMs === "number" && Number.isFinite(args.waitMs)
        ? Math.max(0, Math.min(45_000, Math.floor(args.waitMs)))
        : 0;

    if (rawWait > 0 && !this.disposed && !signal?.aborted) {
      const hasUnread = this.hasUnreadExternalPosts(runtime, coordinator);
      const isActive = runtime.meta.status === "active";
      const hasWorkingMember = this.hasWorkingMember(runtime);
      if (!hasUnread && isActive && hasWorkingMember) {
        const { promise, resolve } = Promise.withResolvers<void>();
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          runtime.statusWaiters.delete(done);
          signal?.removeEventListener("abort", done);
          resolve();
        };
        const timer = setTimeout(done, rawWait);
        timer.unref?.();
        runtime.statusWaiters.add(done);
        signal?.addEventListener("abort", done, { once: true });
        await promise;
      }
    }

    const unread = this.countUnreadExternalPosts(runtime, coordinator);
    return {
      ok: true,
      text: `${formatSwarmRosterSummary(runtime.meta)}\nUnread posts for @coordinator: ${unread}`,
    };
  }

  private nextWorkerBranchName(meta: SwarmMeta, handle: string): string {
    const base = `swarm/${meta.swarmId.slice(-6)}-${handle}`;
    const used = new Set(
      meta.members.map((m) => m.worktreeBranch).filter((b): b is string => b !== null),
    );
    if (!used.has(base)) return base;
    let suffix = 2;
    while (used.has(`${base}-${suffix}`)) suffix++;
    return `${base}-${suffix}`;
  }

  private async coordinatorAddMember(
    runtime: SwarmRuntime,
    coordinator: SwarmMember,
    args: Record<string, unknown>,
  ): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
    if (runtime.meta.status !== "active") {
      return { ok: false, error: `Cannot add members while swarm is ${runtime.meta.status}.` };
    }
    const parsedAdd = parseSwarmAddMemberArgs(args);
    if (!parsedAdd.ok) return { ok: false, error: parsedAdd.reason };
    const {
      handle,
      group,
      role,
      brief: briefBody,
      workspace,
      model: requestedModel,
      thinkingLevel: thinkingArg,
      machine: requestedMachine,
      requires: requestedRequires,
    } = parsedAdd.args;

    // Idempotent on (swarmId, handle) for non-retired member
    const existing = runtime.meta.members.find(
      (m) => m.handle === handle && m.state !== "retired",
    );
    if (existing) {
      return {
        ok: true,
        text: `Member @${existing.handle} already exists (${existing.role}, ${existing.workspace}, state=${existing.state}, tabId=${existing.tabId}).`,
      };
    }

    const activeMembers = runtime.meta.members.filter((m) => m.state !== "retired");
    if (activeMembers.length >= this.limits.maxMembers) {
      return {
        ok: false,
        error: `Swarm member limit reached (${this.limits.maxMembers} active members including coordinator).`,
      };
    }

    const spendCheck = checkSwarmSpendCap(runtime.meta);
    if (!spendCheck.ok) {
      this.tripSwarmPause(runtime, spendCheck.reason);
      return { ok: false, error: spendCheck.reason };
    }

    const postCap = checkSwarmPostCaps(runtime.meta, briefBody, this.limits);
    if (!postCap.ok) {
      if (postCap.swarmWide) this.tripSwarmPause(runtime, postCap.reason);
      return { ok: false, error: postCap.reason };
    }

    let resolvedModel: string | null = null;
    let resolvedThinking: string | null = null;
    if (requestedModel !== null) {
      const choice = await this.deps.resolveModelChoice(
        requestedModel,
        thinkingArg,
        runtime.meta.projectCwd,
      );
      if (!choice.ok) return { ok: false, error: choice.reason };
      resolvedModel = choice.model;
      resolvedThinking = choice.thinkingLevel;
    } else {
      const configured = this.effectiveRoleModels(runtime.meta.projectCwd, runtime.meta.roleModels)[role];
      if (configured !== null) {
        const choice = await this.deps.resolveModelChoice(
          configured.selector,
          thinkingArg,
          runtime.meta.projectCwd,
          { allowEmbeddedLevel: true },
        );
        if (!choice.ok) {
          return {
            ok: false,
            error:
              configured.source === "run"
                ? `Selected swarm ${role} model "${configured.selector}" failed: ${choice.reason}`
                : `Configured ${configured.source} swarm ${role} model "${configured.selector}" failed: ${choice.reason}`,
          };
        }
        resolvedModel = choice.model;
        resolvedThinking = choice.thinkingLevel;
      }
    }
    const memberId = `m-${randomUUID().slice(0, 12)}`;
    const baseCwd = runtime.meta.baseCwd ?? runtime.meta.projectCwd;
    const coordRecord = this.deps.getSession(runtime.meta.coordinatorTabId);

    // Resolve optional cross-host placement (Phase 8).
    const isExplicitLocal =
      requestedMachine !== undefined &&
      (requestedMachine.toLowerCase() === "this computer" ||
        requestedMachine.toLowerCase() === LOCAL_MACHINE_KEY);
    const wantsPlacement =
      (requestedMachine !== undefined && !isExplicitLocal) ||
      (requestedRequires !== undefined && requestedRequires.length > 0);
    let targetMachineKey = LOCAL_MACHINE_KEY;
    let targetMachineLabel: string | null = null;
    let targetProjectCwd = runtime.meta.projectCwd;
    let remoteSyncBaseRef: string | null = null;
    let remoteEphemeralWorkspace: FleetEphemeralWorkspace | null = null;
    let branchName: string | null = workspace === "worktree" ? this.nextWorkerBranchName(runtime.meta, handle) : null;
    if (wantsPlacement) {
      if (!this.deps.resolveRemotePlacement) {
        return { ok: false, error: "Cross-host swarm placement is unavailable." };
      }
      const placed = await this.deps.resolveRemotePlacement({
        projectCwd: baseCwd,
        ...(requestedMachine !== undefined ? { machine: requestedMachine } : {}),
        ...(requestedRequires !== undefined ? { requires: requestedRequires } : {}),
        ...(branchName !== null ? { branch: branchName } : {}),
      });
      if (!placed.ok) {
        return { ok: false, error: placed.reason };
      }
      targetMachineKey = placed.machineKey;
      if (targetMachineKey !== LOCAL_MACHINE_KEY) {
        if (!this.deps.spawnRemoteWorker) {
          return { ok: false, error: "Remote swarm worker spawning is unavailable." };
        }
        targetMachineLabel = placed.machineLabel;
        targetProjectCwd = placed.projectCwd;
        remoteSyncBaseRef = placed.syncBaseRef ?? null;
        remoteEphemeralWorkspace = placed.ephemeralWorkspace ?? null;
        if (remoteEphemeralWorkspace !== null) {
          branchName = remoteEphemeralWorkspace.branch;
        }
      }
    }
    const isRemote = targetMachineKey !== LOCAL_MACHINE_KEY;

    let dirtyWarning = "";
    if (workspace === "worktree") {
      const dirtyState = await this.deps.checkCheckoutDirty(baseCwd);
      if (dirtyState === true) {
        dirtyWarning =
          " Warning: the coordinator checkout has uncommitted changes that are NOT present in the new worktree (cut from HEAD).";
      } else if (dirtyState === null) {
        dirtyWarning =
          " Warning: could not verify whether the coordinator checkout has uncommitted changes; the new worktree was cut from HEAD.";
      }
    }

    let spawnWorktree: NewRpcSpawnRequest["worktree"] = null;
    if (remoteEphemeralWorkspace !== null) {
      // Ephemeral workspace directory is already the worker's isolated branch checkout.
      spawnWorktree = null;
    } else if (workspace === "worktree") {
      branchName ??= this.nextWorkerBranchName(runtime.meta, handle);
      if (isRemote) {
        spawnWorktree = {
          mint: {
            branch: branchName,
            baseRef: remoteSyncBaseRef,
            baseBranch: null,
          },
        };
      } else {
        const head = await this.deps.getHeadRef(baseCwd);
        spawnWorktree = {
          mint: {
            branch: branchName,
            baseRef: head.baseBranch ?? head.baseRef,
            baseBranch: null,
          },
        };
      }
    } else if (!isRemote && coordRecord?.worktree != null) {
      spawnWorktree = { reuse: { ...coordRecord.worktree } };
    }
    // Re-verify state and caps after async model resolution / placement / git checks.
    if (this.disposed || !this.deps.isEnabled()) {
      return { ok: false, error: "/swarm orchestration is currently disabled." };
    }
    if (runtime.meta.status !== "active") {
      return { ok: false, error: `Cannot add members while swarm is ${runtime.meta.status}.` };
    }
    if (runtime.meta.members.filter((m) => m.state !== "retired").length >= this.limits.maxMembers) {
      return {
        ok: false,
        error: `Swarm member limit reached (${this.limits.maxMembers} active members including coordinator).`,
      };
    }
    const recheckSpend = checkSwarmSpendCap(runtime.meta);
    if (!recheckSpend.ok) {
      this.tripSwarmPause(runtime, recheckSpend.reason);
      return { ok: false, error: recheckSpend.reason };
    }
    const recheckPost = checkSwarmPostCaps(runtime.meta, briefBody, this.limits);
    if (!recheckPost.ok) {
      if (recheckPost.swarmWide) this.tripSwarmPause(runtime, recheckPost.reason);
      return { ok: false, error: recheckPost.reason };
    }

    const now = this.now();
    const expectedBriefSeq = runtime.meta.postCount + 1;
    const newMember: SwarmMember = {
      memberId,
      handle,
      group,
      role,
      tabId: "", // filled after spawn acceptance
      sessionId: null,
      workspace,
      worktreeBranch: branchName,
      worktreePath: null,
      model: resolvedModel,
      thinkingLevel: resolvedThinking,
      state: "booting",
      pauseReason: null,
      resetsAtMs: null,
      briefPostSeq: expectedBriefSeq,
      lastReadSeq: expectedBriefSeq,
      deliveredSeq: expectedBriefSeq,
      lastPostSeq: 0,
      wakeCount: 0,
      lastActivityMs: now,
      retiredAtMs: null,
      ...(isRemote
        ? {
            machineKey: targetMachineKey,
            machineLabel: targetMachineLabel,
            projectCwd: targetProjectCwd,
          }
        : {}),
    };

    const remoteInitialBrief = isRemote
      ? formatSwarmMemberBriefPrompt(runtime.meta, newMember, briefBody)
      : briefBody;
    const coordinatorInstanceId = this.deps.localInstanceId?.() ?? LOCAL_MACHINE_KEY;

    const spawnRequest: NewRpcSpawnRequest = {
      origin: "new",
      mode: "rpc-ui",
      projectCwd: targetProjectCwd,
      planMode: false,
      advisor: false,
      cols: 120,
      rows: 36,
      worktree: spawnWorktree,
      private: coordRecord?.private === true,
      ...(coordRecord?.untrusted === true ? { untrusted: true } : {}),
      swarm: {
        swarmId: runtime.meta.swarmId,
        memberId,
        role,
        handle,
        group,
        coordinatorTabId: runtime.meta.coordinatorTabId,
        initialBrief: remoteInitialBrief,
        ...(isRemote
          ? {
              remoteCoordinator: {
                instanceId: coordinatorInstanceId,
                swarmId: runtime.meta.swarmId,
                memberId,
              },
            }
          : {}),
        ...(remoteEphemeralWorkspace !== null ? { ephemeralWorkspace: remoteEphemeralWorkspace } : {}),
      },
    };

    let registered = false;
    let briefPost: SwarmPost | null = null;
    const registerSpawnedMember = (spawnedTabId: string, spawnedRecord: OwnedSessionRecord | undefined): void => {
      if (registered) return;
      registered = true;
      const post = this.appendPost(runtime, {
        postId: `brief-${runtime.meta.swarmId}-${memberId}`,
        fromMemberId: coordinator.memberId,
        fromHandle: coordinator.handle,
        to: [handle],
        resolvedMemberIds: [memberId],
        kind: "brief",
        body: briefBody,
      });
      briefPost = post;
      if (coordinator.lastReadSeq === post.seq - 1) coordinator.lastReadSeq = post.seq;

      newMember.tabId = spawnedTabId;
      newMember.sessionId = spawnedRecord?.sessionId ?? null;
      newMember.worktreeBranch =
        workspace === "worktree" ? (spawnedRecord?.worktree?.branch ?? newMember.worktreeBranch ?? branchName) : null;
      newMember.worktreePath =
        workspace === "worktree" ? (spawnedRecord?.worktree?.path ?? newMember.worktreePath ?? null) : null;
      newMember.model = spawnedRecord?.model ?? resolvedModel;
      newMember.thinkingLevel = spawnedRecord?.thinkingLevel ?? resolvedThinking;
      newMember.briefPostSeq = post.seq;
      newMember.lastReadSeq = post.seq;
      newMember.deliveredSeq = post.seq;

      runtime.meta.members.push(newMember);
      this.tabToSwarm.set(spawnedTabId, { swarmId: runtime.meta.swarmId, memberId });
      runtime.activityGen++;
      this.cancelQuiescenceTimer(runtime);
      this.persistAndEmitMeta(runtime, spawnedTabId);
    };

    // Spawn before appending to the board so a failed spawn never leaves an orphan brief post.
    const spawned = isRemote
      ? await this.deps.spawnRemoteWorker!(targetMachineKey, spawnRequest, {
          model: resolvedModel,
          thinkingLevel: resolvedThinking,
          approvalMode: runtime.meta.approvalMode,
        })
      : await this.deps.spawnWorker({
          request: spawnRequest,
          onSpawnRegistered: (spawnedTabId, spawnedRecord) => {
            registerSpawnedMember(spawnedTabId, spawnedRecord);
          },
          buildInitialCommands: (wt) => {
            if (workspace === "worktree") {
              newMember.worktreeBranch = wt?.branch ?? newMember.worktreeBranch ?? branchName;
              newMember.worktreePath = wt?.path ?? newMember.worktreePath ?? null;
            }
            const briefPrompt = formatSwarmMemberBriefPrompt(runtime.meta, newMember, briefBody);
            return [
              {
                id: `omp-ui-swarm-brief-${memberId}`,
                type: "prompt",
                message: briefPrompt,
              },
            ];
          },
          model: resolvedModel,
          thinkingLevel: resolvedThinking,
          approvalMode: runtime.meta.approvalMode,
        });

    if (!registered) {
      registerSpawnedMember(spawned.tabId, this.deps.getSession(spawned.tabId));
    }

    // Enforce live worker concurrency ceiling by parking oldest idle waiting worker
    void this.enforceLiveWorkerCap(runtime);

    const hostNote = isRemote ? ` on ${targetMachineLabel ?? targetMachineKey}` : "";
    return {
      ok: true,
      text: `Added @${handle} (${role}, ${workspace}${newMember.worktreeBranch ? ` branch ${newMember.worktreeBranch}` : ""}${hostNote}) with brief #${briefPost!.seq}.${dirtyWarning}`,
    };
  }

  private async coordinatorModels(
    runtime: SwarmRuntime,
    args: Record<string, unknown>,
  ): Promise<{ ok: true; text: string }> {
    const providerFilter =
      typeof args.provider === "string" && args.provider.trim().length > 0 ? args.provider.trim() : null;
    const excludeProvider =
      typeof args.excludeProvider === "string" && args.excludeProvider.trim().length > 0
        ? args.excludeProvider.trim()
        : null;
    const query =
      typeof args.query === "string" && args.query.trim().length > 0 ? args.query.trim() : null;
    const limit =
      typeof args.limit === "number" && Number.isFinite(args.limit) ? args.limit : undefined;

    let catalog: ModelCatalogSnapshot;
    if (this.deps.getModelCatalog) {
      try {
        catalog = await this.deps.getModelCatalog();
      } catch (err) {
        catalog = {
          models: [],
          discovered: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    } else {
      catalog = { models: [], discovered: false, error: "model catalog unavailable" };
    }

    let reachableProviders: Map<string, boolean> | undefined;
    if (catalog.discovered && this.deps.isProviderReachable) {
      const providerFilterLower = providerFilter?.toLowerCase() ?? null;
      const excludeProviderLower = excludeProvider?.toLowerCase() ?? null;
      const queryLower = query?.toLowerCase() ?? null;
      const uniqueProviders = new Map<string, string>();
      for (const row of catalog.models) {
        const providerLower = row.provider.toLowerCase();
        if (excludeProviderLower !== null && providerLower === excludeProviderLower) continue;
        if (providerFilterLower !== null && providerLower !== providerFilterLower) continue;
        if (queryLower !== null) {
          const selector = `${row.provider}/${row.id}`.toLowerCase();
          const name = (row.name ?? "").toLowerCase();
          if (!selector.includes(queryLower) && !name.includes(queryLower)) continue;
        }
        if (!uniqueProviders.has(providerLower)) {
          uniqueProviders.set(providerLower, row.provider);
        }
      }
      const probe = this.deps.isProviderReachable;
      reachableProviders = new Map<string, boolean>();
      const results = await Promise.all(
        [...uniqueProviders.entries()].map(async ([providerLower, rawProvider]) => {
          let reachable: boolean;
          try {
            reachable = await probe(rawProvider);
          } catch {
            reachable = false;
          }
          return [providerLower, reachable] as const;
        }),
      );
      for (const [providerLower, reachable] of results) {
        reachableProviders.set(providerLower, reachable);
      }
    }

    const favorites = this.deps.getFavorites?.() ?? [];
    const roleModels = this.effectiveRoleModels(runtime.meta.projectCwd, runtime.meta.roleModels);
    const report = buildSwarmModelsReport({
      catalog,
      favorites,
      roleModels,
      members: runtime.meta.members,
      providerFilter,
      excludeProvider,
      query,
      limit,
      reachableProviders,
    });
    return { ok: true, text: formatSwarmModelsReport(report) };
  }

  private async coordinatorSetTitle(
    runtime: SwarmRuntime,
    coordinator: SwarmMember,
    args: Record<string, unknown>,
  ): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
    if (runtime.meta.status === "closed") {
      return { ok: false, error: "Cannot change title of a closed swarm." };
    }
    const clean = typeof args.title === "string" ? sanitizeSwarmTitle(args.title) : null;
    if (clean === null) {
      return { ok: false, error: "title must be a non-empty string." };
    }
    if (clean === runtime.meta.title && runtime.meta.titleLocked === true) {
      return { ok: true, text: `Swarm title unchanged ("${clean}").` };
    }
    runtime.meta.title = clean;
    runtime.meta.titleLocked = true;
    this.persistAndEmitMeta(runtime, coordinator.tabId);
    return { ok: true, text: `Swarm title updated to "${clean}".` };
  }

  private async coordinatorSetModel(
    runtime: SwarmRuntime,
    args: Record<string, unknown>,
  ): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
    const handle = normalizeSwarmHandle(args.handle);
    if (!handle) return { ok: false, error: "handle is required." };
    const member = runtime.meta.members.find((m) => m.handle === handle && m.state !== "retired");
    if (!member) return { ok: false, error: `No active member @${handle}.` };

    let targetModel: string;
    if (typeof args.model === "string" && args.model.trim().length > 0) {
      targetModel = args.model.trim();
    } else if (member.role !== "coordinator") {
      const coord = runtime.meta.members.find((m) => m.role === "coordinator");
      if (coord?.model && coord.model.trim().length > 0 && coord.state !== "paused") {
        targetModel = coord.model.trim();
      } else {
        return {
          ok: false,
          error: "model (provider/id) is required (coordinator has no active model to inherit).",
        };
      }
    } else {
      return { ok: false, error: "model (provider/id) is required." };
    }

    const thinkingLevel =
      typeof args.thinkingLevel === "string" && args.thinkingLevel.trim() !== ""
        ? args.thinkingLevel.trim()
        : null;
    const wasPaused = member.state === "paused";

    try {
      const updated = await this.setMemberModelInternal(runtime, member, targetModel, thinkingLevel, {
        grantWakeHeadroom: false,
      });
      const resumeHint =
        wasPaused && updated.state === "waiting"
          ? ` Cleared pause (state=waiting); post a mention to @${updated.handle} on the board to resume withheld work.`
          : "";
      return {
        ok: true,
        text: `Updated @${updated.handle} to ${updated.model}${updated.thinkingLevel ? `:${updated.thinkingLevel}` : ""} (state=${updated.state}).${resumeHint}`,
      };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  private async coordinatorRemoveMember(
    runtime: SwarmRuntime,
    args: Record<string, unknown>,
  ): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
    const handle = normalizeSwarmHandle(args.handle);
    if (!handle) return { ok: false, error: "handle is required." };
    const member = runtime.meta.members.find((m) => m.handle === handle && m.state !== "retired");
    if (!member) return { ok: false, error: `No active member @${handle}.` };
    if (member.role === "coordinator") {
      return { ok: false, error: "Cannot remove @coordinator; use action: \"close\" instead." };
    }
    const landedOn = typeof args.landedOn === "string" && args.landedOn.trim() !== ""
      ? args.landedOn.trim()
      : undefined;
    const forceKeepWorktree = args.preserveWorktree === true;

    try {
      const retired = await this.removeMemberInternal(runtime, member, {
        landedOn,
        forceKeepWorktree,
      });
      return {
        ok: true,
        text: forceKeepWorktree
          ? `Retired @${retired.handle} and preserved its worktree for manual finish.`
          : `Retired @${retired.handle}${retired.workspace === "worktree" ? " and cleaned up its landed worktree" : ""}.`,
      };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  private async coordinatorClose(
    runtime: SwarmRuntime,
    args: Record<string, unknown>,
  ): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
    const summary =
      typeof args.summary === "string" && args.summary.trim().length > 0
        ? args.summary.trim()
        : "Swarm completed.";
    const landedOn =
      typeof args.landedOn === "string" && args.landedOn.trim() !== ""
        ? args.landedOn.trim()
        : undefined;
    const wasClosed = runtime.meta.status === "closed";
    const { cleanedWorktrees, unlandedWorktrees } = await this.closeSwarmInternal(
      runtime,
      summary,
      false,
      "completed",
      { landedOn },
    );
    const cleanedNote =
      cleanedWorktrees.length > 0
        ? ` Cleaned up landed worker worktrees: ${cleanedWorktrees.join(", ")}.`
        : "";
    const unlandedNote =
      unlandedWorktrees.length > 0
        ? ` Unlanded worker worktrees preserved for user review/Finish: ${unlandedWorktrees.join(", ")}.`
        : "";
    if (!wasClosed) {
      this.deps.notifySwarm?.({
        tabId: runtime.meta.coordinatorTabId,
        title: runtime.meta.title,
        body: truncateSwarmNotifyBody(summary),
        cue: "turn",
      });
    }
    return {
      ok: true,
      text: `Closed swarm "${runtime.meta.title}".${cleanedNote}${unlandedNote}`,
    };
  }

  // ── Shared Mutation Helpers (used by Tools + UI IPC) ──────────────────────

  private async setMemberModelInternal(
    runtime: SwarmRuntime,
    member: SwarmMember,
    model: string,
    thinkingLevel: string | null,
    opts?: { grantWakeHeadroom?: boolean },
  ): Promise<SwarmMember> {
    if (member.state === "retired") {
      throw new Error(`Member @${member.handle} is retired.`);
    }
    if (
      this.deps.isLive(member.tabId) &&
      (this.deps.isTurnRunning(member.tabId) || this.deps.awaitingHumanAnswer(member.tabId))
    ) {
      throw new Error(
        `Member @${member.handle} is busy or awaiting human input; retry set_model once it is idle.`,
      );
    }
    const choice = await this.deps.resolveModelChoice(model, thinkingLevel, runtime.meta.projectCwd);
    if (!choice.ok) throw new Error(choice.reason);
    if ((member.state as SwarmMember["state"]) === "retired") {
      throw new Error(`Member @${member.handle} is retired.`);
    }
    if (
      this.deps.isLive(member.tabId) &&
      (this.deps.isTurnRunning(member.tabId) || this.deps.awaitingHumanAnswer(member.tabId))
    ) {
      throw new Error(
        `Member @${member.handle} is busy or awaiting human input; retry set_model once it is idle.`,
      );
    }

    await this.setMemberSessionModel(member, choice.model, choice.thinkingLevel);
    member.model = choice.model;
    member.thinkingLevel = choice.thinkingLevel;

    const wasPaused = member.state === "paused";
    const allowClear =
      wasPaused &&
      (opts?.grantWakeHeadroom === true || !/wake limit/i.test(member.pauseReason ?? ""));
    if (allowClear) {
      this.clearMemberPause(member, opts);
    }
    member.lastActivityMs = this.now();
    this.persistAndEmitMeta(runtime, member.tabId);
    this.notifyStatusWaiters(runtime);
    if (allowClear) {
      this.maybeArmQuiescence(runtime);
    }
    return structuredClone(member);
  }

  private async removeMemberInternal(
    runtime: SwarmRuntime,
    member: SwarmMember,
    opts: { landedOn?: string; forceKeepWorktree: boolean },
  ): Promise<SwarmMember> {
    if (member.role === "coordinator") {
      throw new Error("Cannot remove the coordinator; stop the swarm instead.");
    }
    if (member.state === "retired") return structuredClone(member);
    if (
      this.deps.isLive(member.tabId) &&
      (this.deps.isTurnRunning(member.tabId) || this.deps.awaitingHumanAnswer(member.tabId))
    ) {
      throw new Error(
        `Member @${member.handle} is still working or awaiting human input; wait or stop it before retiring.`,
      );
    }

    if (this.isRemoteMember(member)) {
      if (member.workspace === "worktree" && !opts.forceKeepWorktree && this.deps.pullRemoteWorkerBranch) {
        const pulled = await this.deps.pullRemoteWorkerBranch(member.tabId);
        if (!pulled.ok && !pulled.reason.includes("no new commits")) {
          throw new Error(
            `Refusing to remove remote @${member.handle}'s worktree: failed to pull branch (${pulled.reason})`,
          );
        }
      }
      await this.settleMemberSession(member);
    } else if (member.workspace === "worktree" && !opts.forceKeepWorktree) {
      const landed = await this.deps.landedFinishWorktree(member.tabId, opts.landedOn);
      if (!landed.ok) {
        throw new Error(
          `Refusing to remove @${member.handle}'s worktree: ${landed.reason}`,
        );
      }
    } else {
      await this.settleMemberSession(member);
    }

    const rt = this.memberRuntime.get(member.memberId);
    if (rt) this.clearMemberTimers(rt);
    this.pruneWakeIdsForMember(member.memberId);

    member.state = "retired";
    member.pauseReason = null;
    member.resetsAtMs = null;
    member.retiredAtMs = this.now();
    runtime.activityGen++;
    this.appendPost(runtime, {
      postId: `retire-${runtime.meta.swarmId}-${member.memberId}`,
      fromMemberId: null,
      fromHandle: "system",
      to: ["coordinator"],
      resolvedMemberIds: [],
      kind: "system",
      body: `Retired @${member.handle}${opts.forceKeepWorktree && member.workspace === "worktree" ? " (worktree preserved for manual finish)" : ""}.`,
    });
    this.persistAndEmitMeta(runtime, member.tabId);
    this.notifyStatusWaiters(runtime);
    this.maybeArmQuiescence(runtime);
    return structuredClone(member);
  }

  private async closeSwarmInternal(
    runtime: SwarmRuntime,
    summary: string,
    abortRunning: boolean,
    closeReason: SwarmCloseReason,
    opts?: { landedOn?: string },
  ): Promise<{ cleanedWorktrees: string[]; unlandedWorktrees: string[] }> {
    if (runtime.meta.status === "closed") return { cleanedWorktrees: [], unlandedWorktrees: [] };
    this.flushPendingSpend(runtime);
    this.cancelQuiescenceTimer(runtime);
    runtime.meta.status = "closed";
    runtime.meta.closedAtMs = this.now();
    runtime.meta.pauseReason = null;
    runtime.meta.closeReason = closeReason;

    // Fence all pending wakes and timers
    for (const m of runtime.meta.members) {
      const rt = this.memberRuntime.get(m.memberId);
      if (rt) this.clearMemberTimers(rt);
      // The status flips to closed before the closing/aborted turn's terminal
      // agent_end arrives; latch those tabs so suppressesTurnEnded keeps
      // silencing the swarm turn through its end.
      if (this.deps.isLive(m.tabId) && this.deps.isTurnRunning(m.tabId)) {
        this.suppressNextTurnEndTabs.add(m.tabId);
      }
      this.deps.clearSwarmNotification?.(m.tabId);
    }
    this.pruneWakeIdsForSwarm(runtime.meta.swarmId);

    this.appendPost(runtime, {
      postId: `close-${runtime.meta.swarmId}-${this.now()}-${randomUUID().slice(0, 6)}`,
      fromMemberId: null,
      fromHandle: "system",
      to: ["all"],
      resolvedMemberIds: [],
      kind: "system",
      body: summary,
    });

    const cleanedWorktrees: string[] = [];
    const unlandedWorktrees: string[] = [];
    for (const m of runtime.meta.members) {
      if (m.role === "coordinator") continue;
      try {
        if (m.state !== "retired") {
          if (this.deps.isLive(m.tabId) && this.deps.isTurnRunning(m.tabId)) {
            this.abortMemberSession(m);
          }
          this.deps.cancelPendingHumanGates?.(m.tabId);
        }
        if (this.isRemoteMember(m)) {
          if (
            m.workspace === "worktree" &&
            m.worktreeBranch &&
            (closeReason === "completed" || closeReason === "stopped") &&
            this.deps.pullRemoteWorkerBranch
          ) {
            const pulled = await this.deps.pullRemoteWorkerBranch(m.tabId).catch(() => ({
              ok: false as const,
              reason: "pull failed",
            }));
            const label = `@${m.handle} (${m.worktreeBranch})`;
            if (!pulled.ok && !pulled.reason.includes("no new commits")) unlandedWorktrees.push(label);
          }
          if (m.state !== "retired" && this.deps.isLive(m.tabId)) {
            await this.settleMemberSession(m).catch(() => {});
          }
        } else {
          const rec =
            m.workspace === "worktree" && m.worktreeBranch ? this.deps.getSession(m.tabId) : undefined;
          if (m.workspace === "worktree" && m.worktreeBranch && rec?.worktree != null) {
            const label = `@${m.handle} (${rec.worktree.branch})`;
            if (closeReason === "completed" || closeReason === "stopped") {
              let cleaned = false;
              try {
                const landed = await this.deps.landedFinishWorktree(m.tabId, opts?.landedOn);
                cleaned = landed.ok;
              } catch {
                cleaned = false;
              }
              if (cleaned) {
                cleanedWorktrees.push(label);
              } else {
                if (this.deps.isLive(m.tabId)) {
                  await this.settleMemberSession(m).catch(() => {});
                }
                unlandedWorktrees.push(label);
              }
            } else {
              if (this.deps.isLive(m.tabId)) {
                await this.settleMemberSession(m).catch(() => {});
              }
              unlandedWorktrees.push(label);
            }
          } else if (m.state !== "retired" && this.deps.isLive(m.tabId)) {
            await this.settleMemberSession(m).catch(() => {});
          }
        }
        if (m.state !== "retired") {
          m.state = "retired";
          m.retiredAtMs = this.now();
        }
      } catch {
        // Per-member failure must not abort settling remaining members or finalization.
      }
    }

    if (abortRunning) {
      if (this.deps.isLive(runtime.meta.coordinatorTabId) && this.deps.isTurnRunning(runtime.meta.coordinatorTabId)) {
        this.deps.abortMember(runtime.meta.coordinatorTabId);
      }
      this.deps.cancelPendingHumanGates?.(runtime.meta.coordinatorTabId);
    }

    // Best-effort remove coordinator swarm tools when closed
    if (this.deps.isLive(runtime.meta.coordinatorTabId)) {
      void this.deps.setCoordinatorHostTools(runtime.meta.coordinatorTabId, "none").catch(() => {});
    }

    this.persistAndEmitMeta(runtime, runtime.meta.coordinatorTabId);
    this.notifyStatusWaiters(runtime);
    return { cleanedWorktrees, unlandedWorktrees };
  }

  // ── UI IPC Entry Points ───────────────────────────────────────────────────

  async setMemberModelFromUi(
    tabId: string,
    memberId: string,
    model: string,
    thinkingLevel: string | null,
  ): Promise<SwarmMember> {
    const ref = this.tabToSwarm.get(tabId);
    if (!ref) throw new Error("No swarm for this session.");
    const runtime = this.swarms.get(ref.swarmId);
    if (!runtime) throw new Error("Swarm not found.");
    return this.serializeSwarmOp(runtime, () => {
      const member = runtime.meta.members.find((m) => m.memberId === memberId);
      if (!member) throw new Error("Swarm member not found.");
      return this.setMemberModelInternal(runtime, member, model, thinkingLevel, {
        grantWakeHeadroom: true,
      });
    });
  }

  async removeMemberFromUi(
    tabId: string,
    memberId: string,
    forceKeepWorktree = false,
  ): Promise<SwarmMember> {
    const ref = this.tabToSwarm.get(tabId);
    if (!ref) throw new Error("No swarm for this session.");
    const runtime = this.swarms.get(ref.swarmId);
    if (!runtime) throw new Error("Swarm not found.");
    return this.serializeSwarmOp(runtime, () => {
      const member = runtime.meta.members.find((m) => m.memberId === memberId);
      if (!member) throw new Error("Swarm member not found.");
      return this.removeMemberInternal(runtime, member, { forceKeepWorktree });
    });
  }

  async messageMemberFromUi(tabId: string, memberId: string, rawText: string): Promise<void> {
    const text = rawText.trim();
    if (!text) throw new Error("Message must not be empty.");
    const ref = this.tabToSwarm.get(tabId);
    if (!ref) throw new Error("No swarm for this session.");
    const runtime = this.swarms.get(ref.swarmId);
    if (!runtime) throw new Error("Swarm not found.");
    return this.serializeSwarmOp(runtime, async () => {
      if (runtime.meta.status === "closed") {
        throw new Error("Swarm is closed.");
      }
      const member = runtime.meta.members.find((m) => m.memberId === memberId);
      if (!member || member.state === "retired") {
        throw new Error("Swarm member is retired or not found.");
      }

      // Clear quota/cap/error pause on explicit user message
      if (member.state === "paused") {
        this.clearMemberPause(member, { grantWakeHeadroom: true });
      }

      await this.steerInternal(runtime, [member], [member.handle], text);
    });
  }

  async steerFromUi(tabId: string, rawTo: string, rawText: string): Promise<void> {
    if (!this.deps.isEnabled()) {
      throw new Error("Swarm orchestration is disabled.");
    }
    const validated = validateSwarmPostBody(rawText);
    if (!validated.ok) throw new Error(validated.reason);
    const ref = this.tabToSwarm.get(tabId);
    if (!ref) throw new Error("No swarm for this session.");
    const runtime = this.swarms.get(ref.swarmId);
    if (!runtime) throw new Error("Swarm not found.");
    return this.serializeSwarmOp(runtime, async () => {
      if (!this.deps.isEnabled()) {
        throw new Error("Swarm orchestration is disabled.");
      }
      if (runtime.meta.status === "closed") {
        return this.reopenClosedSwarmInternal(runtime, rawTo, validated.body);
      }
      const target = normalizeSwarmTarget(rawTo);
      if (target === null) {
        throw new Error("Unknown recipient.");
      }
      if (target !== "all" && !target.startsWith("group:")) {
        const direct = runtime.meta.members.find(
          (m) => m.handle === target && m.state !== "retired",
        );
        if (direct && direct.state === "paused") {
          this.clearMemberPause(direct, { grantWakeHeadroom: true });
        }
      }
      const resolution = resolveSwarmTargets([rawTo], runtime.meta.members, null);
      if (resolution.resolvedMemberIds.length === 0) {
        throw new Error(`No eligible recipients for @${target}.`);
      }
      const byId = new Map(runtime.meta.members.map((m) => [m.memberId, m]));
      const targets = resolution.resolvedMemberIds
        .map((id) => byId.get(id))
        .filter((m): m is SwarmMember => m !== undefined);
      await this.steerInternal(runtime, targets, resolution.normalizedTargets, validated.body);
    });
  }

  /**
   * Admission for a reopen. Runs before the coordinator is booted/re-armed and again
   * after those awaits, because identity, turn, dialog, mode, and swarm membership
   * can each change while OMP negotiates.
   */
  private assertReopenAdmissible(
    runtime: SwarmRuntime,
    opts: { holdsStartFence: boolean },
  ): { coord: SwarmMember; live: boolean } {
    if (!this.deps.isEnabled()) {
      throw new Error("Swarm orchestration is disabled.");
    }
    if (runtime.meta.status !== "closed" || !isSwarmReopenable(runtime.meta.status, runtime.meta.closeReason)) {
      throw new Error("Closed swarm cannot be reopened.");
    }
    const coord = runtime.meta.members.find((m) => m.role === "coordinator");
    if (!coord || coord.state === "retired") {
      throw new Error("Swarm coordinator is retired; start a new swarm instead.");
    }
    if (this.tabToSwarm.get(coord.tabId)?.swarmId !== runtime.meta.swarmId) {
      throw new Error("This session no longer belongs to the swarm; start a new swarm instead.");
    }
    const record = this.deps.getSession(coord.tabId);
    if (!record) throw new Error("Coordinator session not found.");
    if (record.chat) throw new Error("/swarm is not supported in a Chat session; open a project session.");
    if (record.routine != null) throw new Error("/swarm cannot run inside a Routine run.");
    if (record.mode !== "rpc-ui") throw new Error("/swarm requires a native (rpc-ui) session.");
    if (record.swarm?.swarmId !== runtime.meta.swarmId || record.swarm.role !== "coordinator") {
      throw new Error("This session no longer belongs to the swarm; start a new swarm instead.");
    }
    if (coord.sessionId !== null && record.sessionId !== null && coord.sessionId !== record.sessionId) {
      throw new Error("Session identity changed (/new or /switch); start a new swarm instead.");
    }
    if (!opts.holdsStartFence && this.pendingStartTabs.has(coord.tabId)) {
      throw new Error("A swarm start is already in progress for this session.");
    }
    const live = this.deps.isLive(coord.tabId);
    if (live && (this.deps.isTurnRunning(coord.tabId) || this.deps.isTurnAwaitingAsyncWork(coord.tabId))) {
      throw new Error("Wait for @coordinator's current turn to finish before continuing the swarm.");
    }
    if (live && this.deps.awaitingHumanAnswer(coord.tabId)) {
      throw new Error("Answer the pending dialog or plan review before continuing the swarm.");
    }
    const modeConflict = this.deps.activeModeConflict(coord.tabId);
    if (modeConflict !== null) throw new Error(modeConflict);
    const spendCheck = checkSwarmSpendCap(runtime.meta);
    if (!spendCheck.ok) {
      throw new Error(`${spendCheck.reason}. Start a new swarm or adjust spend cap settings to continue.`);
    }

    return { coord, live };
  }

  /**
   * Explicit user follow-up on a swarm closed as `completed`/`stopped`: boot the
   * coordinator if dormant, wait for OMP to acknowledge its swarm host tools, and
   * only then flip the swarm back to `active` and deliver the follow-up as a
   * framed prompt. Until that acknowledgment the swarm stays closed and nothing is
   * persisted, so a failed boot or refused registration leaves the closed fence intact.
   */
  private async reopenClosedSwarmInternal(
    runtime: SwarmRuntime,
    rawTo: string,
    body: string,
  ): Promise<void> {
    if (!isSwarmReopenable(runtime.meta.status, runtime.meta.closeReason)) {
      throw new Error("Closed swarm cannot be reopened.");
    }
    if (normalizeSwarmTarget(rawTo) !== "coordinator") {
      throw new Error("Closed swarms can only be reopened by messaging @coordinator.");
    }
    // Reserve the coordinator tab for the whole transaction: start() refuses while the
    // tab is in pendingStartTabs, so a New swarm cannot replace this tab's swarm mid-reopen.
    const { coord, live } = this.assertReopenAdmissible(runtime, { holdsStartFence: false });
    this.pendingStartTabs.add(coord.tabId);
    try {
      await this.reopenReservedCoordinator(runtime, coord, live, body);
    } finally {
      this.pendingStartTabs.delete(coord.tabId);
    }
  }

  private async reopenReservedCoordinator(
    runtime: SwarmRuntime,
    coord: SwarmMember,
    live: boolean,
    body: string,
  ): Promise<void> {
    // Post-restart closed swarms load lazily; hydrate board and activity before writing.
    this.ensurePostsLoaded(runtime);
    const activity = this.ensureActivityLoaded(runtime);
    for (const m of runtime.meta.members) {
      const mrt = this.getMemberRuntime(m.memberId);
      if (mrt.lastActivity !== null) continue;
      for (let i = activity.length - 1; i >= 0; i--) {
        if (activity[i].memberId === m.memberId) {
          mrt.lastActivity = activity[i];
          break;
        }
      }
    }

    // Make the coordinator ready BEFORE touching swarm state: the swarm stays
    // closed (no active publication, no board write) until OMP has acknowledged
    // the coordinator host tools, so a failed boot or refusal needs no rollback.
    try {
      if (!live) {
        // Boots the process to protocol ready; hostToolRoleForRecord is still "none"
        // here, so the real registration is the acknowledged hot upgrade below.
        await this.deps.resumeWorker(coord.tabId, []);
      }
      if (!(await this.deps.setCoordinatorHostTools(coord.tabId, "coordinator"))) {
        throw new Error("OMP rejected or timed out re-registering swarm coordinator host tools.");
      }
      const after = this.assertReopenAdmissible(runtime, { holdsStartFence: true });
      if (after.coord !== coord || !this.deps.isLive(coord.tabId)) {
        throw new Error("Coordinator session changed while continuing the swarm; try again.");
      }
    } catch (err) {
      // The swarm stays closed; do not leave a closed swarm's coordinator holding swarm tools
      // (unless the tab has since been claimed by another swarm, whose tools must stay).
      if (
        runtime.meta.status === "closed" &&
        this.tabToSwarm.get(coord.tabId)?.swarmId === runtime.meta.swarmId &&
        this.deps.isLive(coord.tabId)
      ) {
        void this.deps.setCoordinatorHostTools(coord.tabId, "none").catch(() => {});
      }
      throw err;
    }

    const rt = this.getMemberRuntime(coord.memberId);
    const meta = runtime.meta;
    // Rebase the coordinator's spend baseline over the closed interval so spend
    // accrued while closed (other tab activity, /new costs) never trips the cap.
    // A freshly booted process has no trustworthy snapshot yet: absorb its first one.
    const currentCost = live ? (this.deps.getSessionSpendCost?.(coord.tabId) ?? null) : null;
    if (currentCost !== null && Number.isFinite(currentCost) && currentCost >= 0) {
      coord.baselineSpendUsd = Math.max(
        0,
        Math.round((currentCost - (coord.spendUsd ?? 0)) * 10_000) / 10_000,
      );
      rt.pendingSpendRebase = false;
    } else {
      rt.pendingSpendRebase = true;
    }

    // Bounded headroom top-up so the follow-up turn cannot immediately re-trip a cap.
    if (this.limits.maxPostsPerSwarm + (meta.extraPostHeadroom ?? 0) - meta.postCount < 20) {
      meta.extraPostHeadroom = (meta.extraPostHeadroom ?? 0) + 60;
    }
    if (this.limits.maxWakesPerSwarm + (meta.extraWakeHeadroom ?? 0) - meta.totalWakes < 10) {
      meta.extraWakeHeadroom = (meta.extraWakeHeadroom ?? 0) + 40;
    }
    if (this.limits.maxWakesPerMember + (coord.extraWakes ?? 0) - coord.wakeCount < 5) {
      coord.extraWakes = (coord.extraWakes ?? 0) + 20;
    }

    meta.status = "active";
    meta.closedAtMs = null;
    meta.closeReason = null;
    meta.pauseReason = null;
    coord.state = "waiting";
    coord.pauseReason = null;
    coord.resetsAtMs = null;
    rt.failedOnLimit = false;
    rt.lastErrorMessage = null;
    rt.stallAborted = false;
    this.suppressNextTurnEndTabs.delete(coord.tabId);

    this.deps.clearSwarmNotification?.(coord.tabId);
    await this.steerInternal(
      runtime,
      [coord],
      [coord.handle],
      body,
      formatSwarmReopenPrompt(meta, body),
    );
  }

  private async steerInternal(
    runtime: SwarmRuntime,
    targets: SwarmMember[],
    to: string[],
    text: string,
    deliveryText?: string,
  ): Promise<void> {
    const message = deliveryText ?? text;
    // Append user-steer marker on board
    const post = this.appendPost(runtime, {
      postId: `steer-${runtime.meta.swarmId}-${randomUUID().slice(0, 10)}`,
      fromMemberId: null,
      fromHandle: "user",
      to,
      resolvedMemberIds: targets.map((m) => m.memberId),
      kind: "user-steer",
      body: text,
    });
    const now = this.now();
    for (const target of targets) {
      target.lastActivityMs = now;
      if (this.getMemberRuntime(target.memberId).pendingWake === null) {
        target.lastReadSeq = Math.max(target.lastReadSeq, post.seq);
        target.deliveredSeq = Math.max(target.deliveredSeq, post.seq);
      }
      const rt = this.getMemberRuntime(target.memberId);
      rt.wakingPromptSent = true;
    }
    runtime.activityGen++;
    this.cancelQuiescenceTimer(runtime);
    this.persistAndEmitMeta(
      runtime,
      targets.length === 1 ? targets[0].tabId : runtime.meta.coordinatorTabId,
    );

    const resumeTargets: SwarmMember[] = [];
    const resumePromises: Promise<void>[] = [];
    for (const target of targets) {
      // For live members, always use prompt + streamingBehavior: "steer" rather than
      // branching on isTurnRunning: between omp accepting a prior prompt and emitting
      // agent_start, isTurnRunning is still false, so a bare prompt is rejected as
      // "Agent is already processing". streamingBehavior: "steer" steers if busy and
      // starts a turn if idle.
      if (this.deps.isLive(target.tabId)) {
        const cmd: RpcFrame = {
          id: `omp-ui-swarm-steer-${post.seq}`,
          type: "prompt",
          message,
          streamingBehavior: "steer",
        };
        this.sendRpcToMember(target, cmd);
      } else {
        // A resumed member starts from a cold turn, so it needs a plain prompt
        // rather than the atomic steer used for live members (#1889 follow-up).
        const resumeCmd: RpcFrame = {
          id: `omp-ui-swarm-steer-${post.seq}`,
          type: "prompt",
          message,
        };
        resumeTargets.push(target);
        resumePromises.push(this.resumeMemberSession(target, [resumeCmd]));
      }
    }
    if (resumePromises.length > 0) {
      const settled = await Promise.allSettled(resumePromises);
      const failedHandles: string[] = [];
      let firstReason = "";
      for (let i = 0; i < settled.length; i++) {
        const res = settled[i];
        if (res.status === "rejected") {
          failedHandles.push(`@${resumeTargets[i].handle}`);
          const rt = this.getMemberRuntime(resumeTargets[i].memberId);
          rt.wakingPromptSent = false;
          if (!firstReason) {
            firstReason = res.reason instanceof Error ? res.reason.message : String(res.reason);
          }
        }
      }
      if (failedHandles.length > 0) {
        this.deps.broadcast();
        this.appendPost(runtime, {
          postId: `steer-fail-${runtime.meta.swarmId}-${post.seq}-${randomUUID().slice(0, 6)}`,
          fromMemberId: null,
          fromHandle: "system",
          to: [],
          resolvedMemberIds: [],
          kind: "system",
          body: `Steer #${post.seq} did not reach ${failedHandles.join(", ")}: ${firstReason}`,
        });
      }
    }
  }

  async stopFromUi(tabId: string): Promise<SwarmSummary> {
    const ref = this.tabToSwarm.get(tabId);
    if (!ref) throw new Error("No swarm for this session.");
    const runtime = this.swarms.get(ref.swarmId);
    if (!runtime) throw new Error("Swarm not found.");
    return this.serializeSwarmOp(runtime, async () => {
      await this.closeSwarmInternal(runtime, "Swarm stopped by user.", true, "stopped");
      return this.buildSummary(runtime.meta);
    });
  }
  async pauseFromUi(tabId: string): Promise<SwarmSummary> {
    const ref = this.tabToSwarm.get(tabId);
    if (!ref) throw new Error("No swarm for this session.");
    const runtime = this.swarms.get(ref.swarmId);
    if (!runtime) throw new Error("Swarm not found.");
    return this.serializeSwarmOp(runtime, async () => {
      if (runtime.meta.status !== "active") {
        throw new Error(`Swarm is ${runtime.meta.status}, not active.`);
      }
      this.tripSwarmPause(runtime, "Swarm paused by user.");
      return this.buildSummary(runtime.meta);
    });
  }

  async abortMemberFromUi(tabId: string, memberId: string): Promise<void> {
    const ref = this.tabToSwarm.get(tabId);
    if (!ref) throw new Error("No swarm for this session.");
    const runtime = this.swarms.get(ref.swarmId);
    if (!runtime) throw new Error("Swarm not found.");
    if (runtime.meta.status === "closed") {
      throw new Error("Swarm is closed.");
    }
    const member = runtime.meta.members.find((m) => m.memberId === memberId);
    if (!member || member.state === "retired") {
      throw new Error("Swarm member is retired or not found.");
    }
    const rt = this.getMemberRuntime(member.memberId);
    this.clearMemberTimers(rt);
    rt.wakingPromptSent = false;
    if (this.deps.isLive(member.tabId)) {
      this.abortMemberSession(member);
    }
    this.deps.cancelPendingHumanGates?.(member.tabId);
    this.deps.broadcast();
  }

  async unpauseMemberFromUi(tabId: string, memberId: string): Promise<SwarmMember> {
    const ref = this.tabToSwarm.get(tabId);
    if (!ref) throw new Error("No swarm for this session.");
    const runtime = this.swarms.get(ref.swarmId);
    if (!runtime) throw new Error("Swarm not found.");
    return this.serializeSwarmOp(runtime, async () => {
      if (runtime.meta.status === "closed") {
        throw new Error("Swarm is closed.");
      }
      const member = runtime.meta.members.find((m) => m.memberId === memberId);
      if (!member || member.state !== "paused") {
        throw new Error("Swarm member is not paused.");
      }
      this.clearMemberPause(member, { grantWakeHeadroom: true });
      member.lastActivityMs = this.now();
      this.persistAndEmitMeta(runtime, member.tabId);
      this.notifyStatusWaiters(runtime);
      this.maybeArmQuiescence(runtime);
      return structuredClone(member);
    });
  }

  private clearMemberPause(member: SwarmMember, opts?: { grantWakeHeadroom?: boolean }): void {
    if (opts?.grantWakeHeadroom === true && /wake limit/i.test(member.pauseReason ?? "")) {
      member.extraWakes = (member.extraWakes ?? 0) + 20;
    }
    member.state = "waiting";
    member.pauseReason = null;
    member.resetsAtMs = null;
    const rt = this.getMemberRuntime(member.memberId);
    rt.failedOnLimit = false;
    rt.lastErrorMessage = null;
    rt.stallAborted = false;
    this.deps.clearSwarmNotification?.(member.tabId);
  }

  async resumeFromUi(tabId: string, opts?: SwarmResumeOptions): Promise<SwarmSummary> {
    if (!this.deps.isEnabled()) {
      throw new Error(
        "/swarm orchestration is disabled. Enable it in Settings → Swarm.",
      );
    }
    const ref = this.tabToSwarm.get(tabId);
    if (!ref) throw new Error("No swarm for this session.");
    const runtime = this.swarms.get(ref.swarmId);
    if (!runtime) throw new Error("Swarm not found.");
    return this.serializeSwarmOp(runtime, async () => {
      if (runtime.meta.status !== "paused") {
        throw new Error(`Swarm is ${runtime.meta.status}, not paused.`);
      }
      const nextSpendCap =
        opts?.spendCapUsd !== undefined ? opts.spendCapUsd : runtime.meta.spendCapUsd;
      const spendCheck = checkSwarmSpendCap({ ...runtime.meta, spendCapUsd: nextSpendCap });
      if (!spendCheck.ok) {
        throw new Error(
          `${spendCheck.reason}. Raise or clear the spend cap to resume this swarm.`,
        );
      }
      runtime.meta.spendCapUsd = nextSpendCap;

      const reason = runtime.meta.pauseReason ?? "";
      if (/post limit/i.test(reason)) {
        runtime.meta.extraPostHeadroom = (runtime.meta.extraPostHeadroom ?? 0) + 60;
      } else if (/wake budget/i.test(reason)) {
        runtime.meta.extraWakeHeadroom = (runtime.meta.extraWakeHeadroom ?? 0) + 40;
      } else if (/wake limit/i.test(reason)) {
        const coord = runtime.meta.members.find((m) => m.role === "coordinator");
        if (coord) {
          coord.extraWakes = (coord.extraWakes ?? 0) + 20;
        }
        if (runtime.meta.totalWakes >= this.limits.maxWakesPerSwarm) {
          runtime.meta.extraWakeHeadroom = (runtime.meta.extraWakeHeadroom ?? 0) + 20;
        }
      }

      runtime.meta.status = "active";
      runtime.meta.pauseReason = null;
      runtime.activityGen++;
      this.appendPost(runtime, {
        postId: `resume-${runtime.meta.swarmId}-${this.now()}`,
        fromMemberId: null,
        fromHandle: "system",
        to: ["all"],
        resolvedMemberIds: [],
        kind: "system",
        body: "Swarm resumed by user.",
      });
      // Replay any undelivered mentions for non-retired, non-paused members.
      const posts = this.ensurePostsLoaded(runtime);
      for (const m of runtime.meta.members) {
        if (m.state === "retired" || m.state === "paused") continue;
        let maxSeq = 0;
        for (const p of posts) {
          if (p.seq > m.deliveredSeq && p.resolvedMemberIds.includes(m.memberId)) {
            if (p.seq > maxSeq) maxSeq = p.seq;
          }
        }
        if (maxSeq > 0) {
          this.queueMentionWake(runtime, m.memberId, maxSeq, "mention");
        }
      }
      this.notifyStatusWaiters(runtime);
      this.deps.clearSwarmNotification?.(runtime.meta.coordinatorTabId);
      this.maybeArmQuiescence(runtime);
      return this.buildSummary(runtime.meta);
    });
  }

  onHumanAnswerPending(tabId: string, hasDialog = false): void {
    if (this.disposed) return;
    const ref = this.tabToSwarm.get(tabId);
    if (!ref) return;
    const runtime = this.swarms.get(ref.swarmId);
    if (!runtime) return;
    const member = runtime.meta.members.find((m) => m.memberId === ref.memberId);
    if (!member) return;
    this.syncMemberActivity(runtime, member);
    this.deps.broadcast();
    if (hasDialog && runtime.meta.status !== "closed" && member.state !== "retired") {
      this.deps.notifySwarm?.({
        tabId: member.tabId,
        title: runtime.meta.title,
        body: `@${member.handle} needs your input`,
        cue: "plan",
      });
    }
  }

  onHumanAnswerCleared(tabId: string): void {
    if (this.disposed) return;
    const ref = this.tabToSwarm.get(tabId);
    if (!ref) return;
    const runtime = this.swarms.get(ref.swarmId);
    if (!runtime) return;
    const member = runtime.meta.members.find((m) => m.memberId === ref.memberId);
    if (member) {
      this.syncMemberActivity(runtime, member);
      this.deps.broadcast();
    }
    this.deps.clearSwarmNotification?.(tabId);
    if (!this.deps.isEnabled()) return;
    if (runtime.meta.status !== "active") return;
    if (!member || member.state === "retired" || member.state === "paused") return;
    const rt = this.memberRuntime.get(member.memberId);
    if (
      rt?.pendingWake !== null &&
      rt?.pendingWake !== undefined &&
      rt.pendingWake.timer === null &&
      rt.pendingWake.retryTimer === null &&
      !this.deps.isTurnRunning(tabId) &&
      !this.deps.awaitingHumanAnswer(tabId)
    ) {
      void this.flushWake(runtime, member);
      return;
    }
    this.maybeArmQuiescence(runtime);
  }

  onCoordinatorTitleChanged(tabId: string, rawTitle: string): void {
    if (this.disposed) return;
    const clean = sanitizeSwarmTitle(rawTitle);
    if (!clean) return;
    const ref = this.tabToSwarm.get(tabId);
    if (!ref) return;
    const runtime = this.swarms.get(ref.swarmId);
    if (!runtime || runtime.meta.coordinatorTabId !== tabId) return;
    if (runtime.meta.titleLocked === true || runtime.meta.title !== runtime.initialTitle) return;
    if (clean === runtime.meta.title) return;
    runtime.meta.title = clean;
    runtime.meta.titleLocked = true;
    this.persistAndEmitMeta(runtime, tabId);
  }

  async onCoordinatorDeletedOrArchived(tabId: string): Promise<void> {
    const ref = this.tabToSwarm.get(tabId);
    if (!ref) return;
    const runtime = this.swarms.get(ref.swarmId);
    if (!runtime) return;
    if (runtime.meta.coordinatorTabId !== tabId) return;
    // Close swarm, fence wakes, settle live workers, preserve any unlanded worktrees.
    await this.serializeSwarmOp(runtime, () =>
      this.closeSwarmInternal(runtime, "Coordinator session deleted or archived.", true, "deleted"),
    );
  }

  // ── Board Append & Coalesced Mention Routing ──────────────────────────────

  private appendPost(
    runtime: SwarmRuntime,
    input: Omit<SwarmPost, "seq" | "createdAtMs">,
  ): SwarmPost {
    const seq = runtime.meta.postCount + 1;
    const post: SwarmPost = {
      ...input,
      seq,
      createdAtMs: this.now(),
    };
    this.store.appendPost(runtime.meta.swarmId, post);
    if (runtime.posts !== null) runtime.posts.push(post);
    runtime.postIds.add(post.postId);
    runtime.meta.postCount = seq;
    runtime.meta.revision++;
    this.store.writeMeta(runtime.meta);
    const detail = this.buildDetail(runtime.meta);
    this.deps.emitEvent({
      tabId: runtime.meta.coordinatorTabId,
      swarmId: runtime.meta.swarmId,
      revision: runtime.meta.revision,
      kind: "post",
      post,
      detail,
    });
    this.deps.broadcast();
    this.notifyStatusWaiters(runtime);
    return post;
  }

  private queueMentionWake(
    runtime: SwarmRuntime,
    targetMemberId: string,
    seq: number,
    kind: SwarmWakeKind,
  ): void {
    if (this.disposed || !this.deps.isEnabled() || runtime.meta.status !== "active") return;
    const member = runtime.meta.members.find((m) => m.memberId === targetMemberId);
    if (!member || member.state === "retired" || member.state === "paused") return;

    const rt = this.getMemberRuntime(targetMemberId);
    if (rt.warmParkTimer !== null) {
      clearTimeout(rt.warmParkTimer);
      rt.warmParkTimer = null;
    }

    if (rt.pendingWake === null) {
      rt.pendingWake = {
        fromSeq: seq,
        toSeq: seq,
        kind,
        timer: null,
        inFlightWakeId: null,
        retryAttempt: 0,
        retryTimer: null,
      };
      this.deps.broadcast();
    } else {
      rt.pendingWake.fromSeq = Math.min(rt.pendingWake.fromSeq, seq);
      rt.pendingWake.toSeq = Math.max(rt.pendingWake.toSeq, seq);
      if (kind === "quota-pause" || kind === "quiescence") {
        rt.pendingWake.kind = kind;
      }
    }

    if (rt.pendingWake.timer !== null) clearTimeout(rt.pendingWake.timer);
    rt.pendingWake.timer = setTimeout(() => {
      if (rt.pendingWake) rt.pendingWake.timer = null;
      void this.flushWake(runtime, member);
    }, this.limits.wakeDebounceMs);
    rt.pendingWake.timer.unref?.();
  }

  private async flushWake(runtime: SwarmRuntime, member: SwarmMember): Promise<void> {
    if (this.disposed || !this.deps.isEnabled() || runtime.meta.status !== "active") return;
    if (member.state === "retired" || member.state === "paused") return;

    const rt = this.getMemberRuntime(member.memberId);
    const batch = rt.pendingWake;
    if (!batch) return;

    // Collect unread posts up to batch.toSeq
    const allPosts = this.ensurePostsLoaded(runtime);
    const floorSeq = Math.max(member.deliveredSeq, batch.fromSeq - 1);
    const relevantPosts = allPosts.filter(
      (p) =>
        p.seq > floorSeq &&
        p.seq <= batch.toSeq &&
        (p.resolvedMemberIds.includes(member.memberId) || p.kind === "system"),
    );
    const postsToSend =
      relevantPosts.length > 0
        ? relevantPosts
        : allPosts.filter((p) => p.seq >= batch.fromSeq && p.seq <= batch.toSeq);

    if (postsToSend.length === 0) {
      rt.pendingWake = null;
      this.deps.broadcast();
      return;
    }

    const fromSeq = postsToSend[0].seq;
    const toSeq = postsToSend[postsToSend.length - 1].seq;

    // Drop if the member already read through toSeq (e.g. via omp-ui_swarm_read).
    if (member.lastReadSeq >= toSeq) {
      rt.pendingWake = null;
      this.deps.broadcast();
      return;
    }

    // Defer and coalesce while the live member is mid-turn or awaiting human input (#1502).
    if (
      this.deps.isLive(member.tabId) &&
      (this.deps.isTurnRunning(member.tabId) || this.deps.awaitingHumanAnswer(member.tabId))
    ) {
      if (batch.timer !== null) {
        clearTimeout(batch.timer);
        batch.timer = null;
      }
      return;
    }

    const wakeId = `swarm.${runtime.meta.swarmId}.${member.memberId}.${toSeq}`;

    if (runtime.meta.deliveredWakeIds.includes(wakeId)) {
      rt.pendingWake = null;
      this.deps.broadcast();
      return;
    }

    // Spend & wake circuit breakers
    const spendCheck = checkSwarmSpendCap(runtime.meta);
    if (!spendCheck.ok) {
      rt.pendingWake = null;
      this.tripSwarmPause(runtime, spendCheck.reason);
      return;
    }
    const wakeCheck = checkSwarmWakeCaps(runtime.meta, member, this.limits);
    if (!wakeCheck.ok) {
      rt.pendingWake = null;
      if (wakeCheck.swarmWide || member.role === "coordinator") {
        this.tripSwarmPause(runtime, wakeCheck.reason);
      } else {
        // Pause the member so subsequent mentions are actually withheld instead of re-posting notices
        member.state = "paused";
        member.pauseReason = wakeCheck.reason;
        this.persistAndEmitMeta(runtime, member.tabId);
        this.notifyStatusWaiters(runtime);
        const coord = runtime.meta.members.find((m) => m.role === "coordinator");
        const notice = this.appendPost(runtime, {
          postId: `wake-cap-${runtime.meta.swarmId}-${member.memberId}-${member.wakeCount}`,
          fromMemberId: null,
          fromHandle: "system",
          to: ["coordinator"],
          resolvedMemberIds: coord ? [coord.memberId] : [],
          kind: "system",
          body: `${wakeCheck.reason}. Future automatic mentions to @${member.handle} are withheld.`,
        });
        if (coord) this.queueMentionWake(runtime, coord.memberId, notice.seq, "system");
      }
      return;
    }

    const card: SwarmWakeCard = {
      wakeId,
      swarmId: runtime.meta.swarmId,
      swarmTitle: runtime.meta.title,
      memberId: member.memberId,
      handle: member.handle,
      fromSeq,
      toSeq,
      postCount: postsToSend.length,
      kind: batch.kind,
    };
    const digest = formatSwarmWakeDigest(runtime.meta, member, postsToSend);
    const cmd: RpcFrame = {
      id: swarmWakeCommandId(wakeId),
      type: "prompt",
      message: swarmWakeArmMessage(digest, card),
    };

    batch.inFlightWakeId = wakeId;
    this.trackWakeId(wakeId, {
      swarmId: runtime.meta.swarmId,
      memberId: member.memberId,
      toSeq,
    });

    if (this.deps.isLive(member.tabId)) {
      member.wakeCount++;
      runtime.meta.totalWakes++;
      member.lastActivityMs = this.now();
      runtime.activityGen++;
      this.cancelQuiescenceTimer(runtime);
      rt.pendingWake = null;
      rt.wakingPromptSent = true;
      this.persistAndEmitMeta(runtime, member.tabId);
      this.sendRpcToMember(member, cmd);
      return;
    }

    // Dormant-parked member: resume immediately (exponential backoff only on spawn failure).
    // Count the wake only once resume succeeds so failed retries never double-count wake budgets.
    try {
      member.state = "booting";
      this.persistAndEmitMeta(runtime, member.tabId);
      await this.resumeMemberSession(member, [cmd]);
      member.wakeCount++;
      runtime.meta.totalWakes++;
      member.lastActivityMs = this.now();
      runtime.activityGen++;
      this.cancelQuiescenceTimer(runtime);
      rt.pendingWake = null;
      rt.wakingPromptSent = true;
      this.persistAndEmitMeta(runtime, member.tabId);
      void this.enforceLiveWorkerCap(runtime);
    } catch (err) {
      rt.wakingPromptSent = false;
      this.wakeIdToMember.delete(wakeId);
      const attempt = batch.retryAttempt;
      if (attempt < RESUME_RETRY_BACKOFF_MS.length) {
        const delay = RESUME_RETRY_BACKOFF_MS[attempt]!;
        batch.retryAttempt++;
        batch.inFlightWakeId = null;
        member.state = "waiting";
        this.persistAndEmitMeta(runtime, member.tabId);
        batch.retryTimer = setTimeout(() => {
          if (rt.pendingWake) rt.pendingWake.retryTimer = null;
          void this.flushWake(runtime, member);
        }, delay);
        batch.retryTimer.unref?.();
      } else {
        rt.pendingWake = null;
        member.state = "paused";
        member.pauseReason = `Failed to resume: ${err instanceof Error ? err.message : String(err)}`;
        this.persistAndEmitMeta(runtime, member.tabId);
        this.notifyStatusWaiters(runtime);
        this.alertCoordinatorPaused(runtime, member);
      }
    }
  }

  private tripSwarmPause(runtime: SwarmRuntime, reason: string): void {
    this.flushPendingSpend(runtime);
    if (runtime.meta.status !== "active") return;
    runtime.meta.status = "paused";
    runtime.meta.pauseReason = reason;
    this.cancelQuiescenceTimer(runtime);
    for (const m of runtime.meta.members) {
      const rt = this.memberRuntime.get(m.memberId);
      if (rt?.pendingWake) {
        if (rt.pendingWake.timer) clearTimeout(rt.pendingWake.timer);
        if (rt.pendingWake.retryTimer) clearTimeout(rt.pendingWake.retryTimer);
        rt.pendingWake = null;
      }
    }
    this.appendPost(runtime, {
      postId: `pause-${runtime.meta.swarmId}-${this.now()}`,
      fromMemberId: null,
      fromHandle: "system",
      to: ["coordinator"],
      resolvedMemberIds: [],
      kind: "system",
      body: `Swarm paused automatically: ${reason}. All automatic wakes are fenced.`,
    });
    this.notifyStatusWaiters(runtime);
    this.deps.notifySwarm?.({
      tabId: runtime.meta.coordinatorTabId,
      title: `Swarm paused: ${runtime.meta.title}`,
      body: reason,
      cue: "alert",
    });
  }

  private alertCoordinatorPaused(runtime: SwarmRuntime, member: SwarmMember): void {
    const coord = runtime.meta.members.find((m) => m.role === "coordinator");
    const reason = member.pauseReason ?? "usage limit";
    const resetNote = member.resetsAtMs
      ? ` (resets at ${new Date(member.resetsAtMs).toISOString()})`
      : "";
    let body: string;
    if (member.role === "coordinator") {
      body = `@coordinator paused (${reason})${resetNote}. Incoming mentions are withheld; switch @coordinator's model in the Swarm UI to resume.`;
    } else {
      const fallbacks = collectSyncPauseFallbacks({
        members: runtime.meta.members,
        roleModels: this.effectiveRoleModels(runtime.meta.projectCwd, runtime.meta.roleModels),
        favorites: this.deps.getFavorites?.(),
        pausedMember: member,
      });
      const pausedProvider = modelSelectorProvider(member.model);
      const fallbackNote =
        fallbacks.length > 0
          ? ` Suggested alternatives (different provider; quota not verified): ${fallbacks.join(", ")}.`
          : "";
      const modelsHint = pausedProvider
        ? `omp-ui_swarm action="models" excludeProvider="${pausedProvider}"`
        : `omp-ui_swarm action="models"`;
      body = `@${member.handle} paused (${reason})${resetNote}. Incoming mentions to @${member.handle} are withheld.${fallbackNote} Call ${modelsHint} to inspect available models and thinking levels, then call action="set_model" (or omit model to copy @coordinator's model), and post a mention to @${member.handle} afterwards because set_model clears the pause into waiting without replaying withheld work.`;
    }
    const post = this.appendPost(runtime, {
      postId: `quota-${runtime.meta.swarmId}-${member.memberId}-${this.now()}`,
      fromMemberId: null,
      fromHandle: "system",
      to: ["coordinator"],
      resolvedMemberIds: coord && coord.memberId !== member.memberId ? [coord.memberId] : [],
      kind: "system",
      body,
    });
    if (coord && coord.memberId !== member.memberId) {
      this.queueMentionWake(runtime, coord.memberId, post.seq, "quota-pause");
    }
  }

  // ── Warm Parking & Live Worker Cap ────────────────────────────────────────

  private armWarmParkTimer(runtime: SwarmRuntime, member: SwarmMember): void {
    if (this.disposed || !this.deps.isEnabled() || member.role === "coordinator" || member.state !== "waiting") return;
    const rt = this.getMemberRuntime(member.memberId);
    if (rt.warmParkTimer !== null) clearTimeout(rt.warmParkTimer);
    rt.warmParkTimer = setTimeout(() => {
      rt.warmParkTimer = null;
      void this.tryParkWorker(runtime, member);
    }, this.limits.warmParkGraceMs);
    rt.warmParkTimer.unref?.();
  }

  private async tryParkWorker(runtime: SwarmRuntime, member: SwarmMember): Promise<boolean> {
    if (this.disposed || !this.deps.isEnabled() || member.role === "coordinator" || member.state !== "waiting") return false;
    if (!this.deps.isLive(member.tabId)) return false;
    if (this.deps.isViewed(member.tabId)) return false;
    if (this.deps.isTurnRunning(member.tabId) || this.deps.isTurnAwaitingAsyncWork(member.tabId)) return false;
    if (this.deps.awaitingHumanAnswer(member.tabId)) return false;
    const rt = this.memberRuntime.get(member.memberId);
    if (rt?.pendingWake !== null && rt?.pendingWake !== undefined) return false;
    if (rt?.wakingPromptSent === true) return false;
    return this.parkMemberSession(member);
  }

  private async enforceLiveWorkerCap(runtime: SwarmRuntime): Promise<void> {
    if (this.disposed || !this.deps.isEnabled()) return;
    const liveWorkers = runtime.meta.members.filter(
      (m) => m.role !== "coordinator" && m.state !== "retired" && this.deps.isLive(m.tabId),
    );
    if (liveWorkers.length <= this.limits.maxConcurrentLive) return;
    const candidates = liveWorkers
      .filter((m) => m.state === "waiting")
      .sort((a, b) => a.lastActivityMs - b.lastActivityMs);
    let excess = liveWorkers.length - this.limits.maxConcurrentLive;
    for (const candidate of candidates) {
      if (excess <= 0) break;
      if (await this.tryParkWorker(runtime, candidate)) {
        excess--;
      }
    }
  }

  // ── Deterministic Quiescence Watchdog ─────────────────────────────────────

  private cancelQuiescenceTimer(runtime: SwarmRuntime): void {
    if (runtime.quiescenceTimer !== null) {
      clearTimeout(runtime.quiescenceTimer);
      runtime.quiescenceTimer = null;
    }
  }

  private isSwarmQuiet(runtime: SwarmRuntime): boolean {
    if (runtime.meta.status !== "active") return false;
    for (const m of runtime.meta.members) {
      if (m.state === "retired") continue;
      if (m.state === "active" || m.state === "booting") return false;
      if (m.state === "paused" && m.pauseReason === HOST_UNREACHABLE_PAUSE_REASON) return false;
      if (this.deps.isLive(m.tabId)) {
        if (this.deps.isTurnRunning(m.tabId)) return false;
        if (this.deps.isTurnAwaitingAsyncWork(m.tabId)) return false;
        if (this.deps.awaitingHumanAnswer(m.tabId)) return false;
      }
      const rt = this.memberRuntime.get(m.memberId);
      if (rt?.pendingWake !== null && rt?.pendingWake !== undefined) return false;
      if (rt?.wakingPromptSent === true) return false;
    }
    return true;
  }

  private maybeArmQuiescence(runtime: SwarmRuntime): void {
    if (this.disposed) return;
    this.cancelQuiescenceTimer(runtime);
    if (!this.isSwarmQuiet(runtime)) return;
    if (runtime.meta.postCount <= runtime.meta.lastQuiescencePostSeq) return;
    // Require at least one non-coordinator member or multiple posts so an idle brand-new swarm doesn't fire spuriously
    const hasNonCoordinator = runtime.meta.members.some(
      (m) => m.role !== "coordinator" && m.state !== "retired",
    );
    if (!hasNonCoordinator && runtime.meta.postCount <= 1) return;

    const snapshotGen = runtime.activityGen;
    runtime.quiescenceTimer = setTimeout(() => {
      runtime.quiescenceTimer = null;
      if (this.disposed) return;
      if (runtime.activityGen !== snapshotGen) return;
      if (!this.isSwarmQuiet(runtime)) return;
      if (runtime.meta.postCount <= runtime.meta.lastQuiescencePostSeq) return;

      const coord = runtime.meta.members.find((m) => m.role === "coordinator");
      if (!coord || coord.state === "retired" || coord.state === "paused") return;
      runtime.meta.lastQuiescencePostSeq = runtime.meta.postCount;

      const digestLines = runtime.meta.members
        .filter((m) => m.state !== "retired")
        .map((m) => `- @${m.handle} (${m.role}): ${m.state}, lastPost=#${m.lastPostSeq}, lastRead=#${m.lastReadSeq}`);
      const post = this.appendPost(runtime, {
        postId: `quiescence-${runtime.meta.swarmId}-${runtime.meta.postCount}`,
        fromMemberId: null,
        fromHandle: "system",
        to: ["coordinator"],
        resolvedMemberIds: [coord.memberId],
        kind: "system",
        body: `Swarm quiescence detected after ${Math.round(this.limits.quiescenceMs / 1000)}s with all members idle:\n${digestLines.join("\n")}\n\nReview remaining work, wake any member that should continue, or close the swarm with omp-ui_swarm action="close".`,
      });
      // Advance lastQuiescencePostSeq to include the quiescence post itself so it never fires twice for the same silence
      runtime.meta.lastQuiescencePostSeq = post.seq;
      this.store.writeMeta(runtime.meta);
      this.queueMentionWake(runtime, coord.memberId, post.seq, "quiescence");
    }, this.limits.quiescenceMs);
    runtime.quiescenceTimer.unref?.();
  }

  // ── Spend Tracking ────────────────────────────────────────────────────────

  onSpendChanged(tabId: string, totalCostUsd: number): void {
    if (!this.deps.isEnabled()) return;
    const ref = this.tabToSwarm.get(tabId);
    if (!ref) return;
    const runtime = this.swarms.get(ref.swarmId);
    if (!runtime || runtime.meta.status === "closed") return;
    const member = runtime.meta.members.find((m) => m.memberId === ref.memberId);
    if (!member) return;
    const rt = this.getMemberRuntime(ref.memberId);
    if (rt.pendingSpendRebase) {
      member.baselineSpendUsd = Math.max(
        0,
        Math.round((totalCostUsd - (member.spendUsd ?? 0)) * 10_000) / 10_000,
      );
      rt.pendingSpendRebase = false;
    }
    const delta = Math.max(0, totalCostUsd - (member.baselineSpendUsd ?? 0));
    const nextMemberSpend = Math.max(member.spendUsd ?? 0, rt.spendUsd, delta);
    if (rt.spendUsd === nextMemberSpend && member.spendUsd === nextMemberSpend) return;
    rt.spendUsd = nextMemberSpend;
    member.spendUsd = nextMemberSpend;

    let sum = 0;
    for (const m of runtime.meta.members) {
      sum += Math.max(m.spendUsd ?? 0, this.memberRuntime.get(m.memberId)?.spendUsd ?? 0);
    }
    const rounded = Math.round(sum * 10_000) / 10_000;
    runtime.meta.totalSpendUsd = Math.max(runtime.meta.totalSpendUsd, rounded);

    const spendCheck = checkSwarmSpendCap(runtime.meta);
    if (!spendCheck.ok && runtime.meta.status === "active") {
      this.flushPendingSpend(runtime);
      for (const m of runtime.meta.members) {
        if (m.state === "retired") continue;
        if (this.deps.isLive(m.tabId) && this.deps.isTurnRunning(m.tabId)) {
          this.abortMemberSession(m);
        }
      }
      this.tripSwarmPause(runtime, spendCheck.reason);
    } else {
      if (runtime.spendFlushTimer === null) {
        runtime.spendFlushTimer = setTimeout(() => {
          runtime.spendFlushTimer = null;
          if (!this.disposed) this.store.writeMeta(runtime.meta);
        }, 2_000);
        runtime.spendFlushTimer.unref?.();
      }
      this.deps.broadcast();
    }
  }

  onStallAbort(tabId: string): void {
    const ref = this.tabToSwarm.get(tabId);
    if (!ref) return;
    this.getMemberRuntime(ref.memberId).stallAborted = true;
  }

  private alertCoordinatorMemberError(runtime: SwarmRuntime, member: SwarmMember): void {
    const reason = member.pauseReason ?? "unexpected error";
    const coord = runtime.meta.members.find((m) => m.role === "coordinator");
    const isCoord = member.role === "coordinator";
    const post = this.appendPost(runtime, {
      postId: `member-error-${runtime.meta.swarmId}-${member.memberId}-${this.now()}`,
      fromMemberId: null,
      fromHandle: "system",
      to: ["coordinator"],
      resolvedMemberIds: !isCoord && coord ? [coord.memberId] : [],
      kind: "system",
      body: `@${member.handle} paused: ${reason}.`,
    });
    if (!isCoord && coord) {
      this.queueMentionWake(runtime, coord.memberId, post.seq, "system");
    }
    if (isCoord && runtime.meta.status !== "closed") {
      this.deps.notifySwarm?.({
        tabId: runtime.meta.coordinatorTabId,
        title: `Swarm paused: ${runtime.meta.title}`,
        body: `@${member.handle} paused (${reason})`,
        cue: "alert",
      });
    }
  }

  // ── FrameObserver Implementation ──────────────────────────────────────────

  onFrame(tabId: string, frame: RpcFrame): void {
    const ref = this.tabToSwarm.get(tabId);
    if (!ref) return;
    const runtime = this.swarms.get(ref.swarmId);
    if (!runtime) return;
    const member = runtime.meta.members.find((m) => m.memberId === ref.memberId);
    if (!member) return;
    const rt = this.getMemberRuntime(member.memberId);

    // 1. Confirmed swarm wake delivery on message_end
    const wakeCard = swarmWakeDeliveredCard(frame);
    if (wakeCard && wakeCard.swarmId === runtime.meta.swarmId && wakeCard.memberId === member.memberId) {
      this.confirmWakeDelivered(runtime, member, wakeCard.wakeId, wakeCard.toSeq);
      return;
    }


    // 1b. Live model / thinking-level sync across config_update, get_state, set_model, set_thinking_level (#1505)
    const observedModel = observedFrameModel(frame);
    const observedThinking = observedFrameThinkingLevel(frame);
    if (observedModel !== null || observedThinking !== null) {
      let modelChanged = false;
      if (observedModel !== null && observedModel !== member.model) {
        member.model = observedModel;
        modelChanged = true;
      }
      if (observedThinking !== null && observedThinking !== member.thinkingLevel) {
        member.thinkingLevel = observedThinking;
        modelChanged = true;
      }
      if (modelChanged) {
        this.persistAndEmitMeta(runtime, tabId);
      }
    }
    // 2. Control frames: setStatus (limits or dedupe wake ack)
    const control = normalizeControlFrame(frame);
    if (control !== null) {
      if (control.kind === "ext_request" && control.method === "setStatus") {
        if (control.frame.statusKey === LIMITS_STATUS_KEY) {
          const parsed = parseLimits(
            typeof control.frame.statusText === "string" ? control.frame.statusText : undefined,
          );
          if (parsed !== null) rt.limits = parsed;
        }
        if (control.frame.statusKey === SESSION_SPEND_STATUS_KEY) {
          const snap = parseSessionSpendSnapshot(
            typeof control.frame.statusText === "string" ? control.frame.statusText : undefined,
          );
          if (snap?.available === true) {
            this.onSpendChanged(tabId, snap.total.cost);
          }
        }
        const ackedWakeId = fleetWakeAcknowledgedId(control);
        if (ackedWakeId !== null) {
          const tracked = this.wakeIdToMember.get(ackedWakeId);
          if (tracked && tracked.swarmId === runtime.meta.swarmId && tracked.memberId === member.memberId) {
            this.confirmWakeDelivered(runtime, member, ackedWakeId, tracked.toSeq);
          }
        }
      }
      return;
    }

    // 3. Assistant message_end usage-limit error detection (ADR-0074)
    if (frame.type === "omp_ui_notice" && frame.reason === "stall-abort") {
      rt.stallAborted = true;
      return;
    }

    // 3. Assistant message_end usage-limit and error detection (ADR-0074)
    if (frame.type === "message_end" && isObject(frame.message)) {
      const msg = frame.message;
      if (msg.role === "assistant") {
        if (isUsageLimitError(msg.stopReason, msg.errorId)) {
          rt.failedOnLimit = true;
        } else if (msg.stopReason === "error") {
          const rawMsg =
            (typeof msg.errorMessage === "string" && msg.errorMessage.trim()) ||
            (typeof msg.errorId === "string" && msg.errorId.trim()) ||
            "Assistant turn ended with an error";
          rt.lastErrorMessage = rawMsg;
        } else {
          rt.failedOnLimit = false;
          rt.lastErrorMessage = null;
        }
      }
      return;
    }

    if (frame.type === "tool_execution_start") {
      const label = swarmActivityLabel(frame);
      if (label !== null && member.state === "active") this.noteMemberLabel(runtime, member, label);
      return;
    }

    // 4. Turn lifecycle edges
    if (frame.type === "agent_start") {
      // Observer order: HibernationTracker (observer 0) consults
      // suppressesTurnEnded before SwarmManager (observer 16) runs, so the
      // suppress-set cleanup must happen here — even for retired/closed
      // members — so post-swarm turns resume normal notifications.
      this.suppressNextTurnEndTabs.delete(tabId);
      rt.wakingPromptSent = false;
      rt.failedOnLimit = false;
      rt.lastErrorMessage = null;
      rt.stallAborted = false;
      if (rt.warmParkTimer !== null) {
        clearTimeout(rt.warmParkTimer);
        rt.warmParkTimer = null;
      }
      if (member.state !== "retired") {
        member.state = "active";
        member.pauseReason = null;
        member.resetsAtMs = null;
        member.lastActivityMs = this.now();
        runtime.activityGen++;
        this.cancelQuiescenceTimer(runtime);
        this.persistAndEmitMeta(runtime, tabId);
        this.notifyStatusWaiters(runtime);
      }
      return;
    }

    if (frame.type === "agent_end") {
      // Non-terminal loop pause or awaiting async work keeps member active and resets quiescence.
      if (isNonTerminalAgentEnd(frame) || agentEndAwaitsAsyncWork(frame)) {
        runtime.activityGen++;
        this.cancelQuiescenceTimer(runtime);
        return;
      }
      // Terminal agent_end: clear the close-time suppress latch and the wake
      // handoff flag before any retired/closed early return (observer order,
      // see agent_start above).
      this.suppressNextTurnEndTabs.delete(tabId);
      rt.wakingPromptSent = false;
      if (member.state === "retired") return;

      // Bind materialized sessionId if available
      const rec = this.deps.getSession(tabId);
      if (member.sessionId === null && rec?.sessionId) {
        member.sessionId = rec.sessionId;
      }

      if (rt.failedOnLimit) {
        rt.failedOnLimit = false;
        member.state = "paused";
        member.pauseReason = "Provider usage limit reached";
        member.resetsAtMs = usageResetMs(rt.limits, true, this.now());
        member.lastActivityMs = this.now();
        // Cancel any queued wakes to this paused member
        if (rt.pendingWake) {
          if (rt.pendingWake.timer) clearTimeout(rt.pendingWake.timer);
          if (rt.pendingWake.retryTimer) clearTimeout(rt.pendingWake.retryTimer);
          rt.pendingWake = null;
        }
        runtime.activityGen++;
        this.persistAndEmitMeta(runtime, tabId);
        this.notifyStatusWaiters(runtime);
        this.alertCoordinatorPaused(runtime, member);
        if (member.role === "coordinator" && runtime.meta.status !== "closed") {
          this.deps.notifySwarm?.({
            tabId: runtime.meta.coordinatorTabId,
            title: `Swarm paused: ${runtime.meta.title}`,
            body: `@${member.handle} paused (${member.pauseReason ?? "usage limit"})`,
            cue: "alert",
          });
        }
        this.maybeArmQuiescence(runtime);
        return;
      }

      if (rt.stallAborted) {
        rt.stallAborted = false;
        rt.lastErrorMessage = null;
        member.state = "paused";
        member.pauseReason = "Stream stalled and aborted by watchdog";
        member.lastActivityMs = this.now();
        if (rt.pendingWake) {
          clearTimeout(rt.pendingWake.timer ?? undefined);
          clearTimeout(rt.pendingWake.retryTimer ?? undefined);
          rt.pendingWake = null;
        }
        runtime.activityGen++;
        this.persistAndEmitMeta(runtime, tabId);
        this.notifyStatusWaiters(runtime);
        this.alertCoordinatorMemberError(runtime, member);
        this.maybeArmQuiescence(runtime);
        return;
      }

      if (rt.lastErrorMessage !== null) {
        const errText = rt.lastErrorMessage;
        rt.lastErrorMessage = null;
        member.state = "paused";
        member.pauseReason = truncateSwarmNotifyBody(errText);
        member.lastActivityMs = this.now();
        if (rt.pendingWake) {
          clearTimeout(rt.pendingWake.timer ?? undefined);
          clearTimeout(rt.pendingWake.retryTimer ?? undefined);
          rt.pendingWake = null;
        }
        runtime.activityGen++;
        this.persistAndEmitMeta(runtime, tabId);
        this.notifyStatusWaiters(runtime);
        this.alertCoordinatorMemberError(runtime, member);
        this.maybeArmQuiescence(runtime);
        return;
      }

      member.state = "waiting";
      member.lastActivityMs = this.now();
      runtime.activityGen++;
      this.persistAndEmitMeta(runtime, tabId);
      this.notifyStatusWaiters(runtime);
      if (rt.pendingWake !== null) {
        if (
          rt.pendingWake.timer === null &&
          rt.pendingWake.retryTimer === null &&
          !this.deps.isTurnRunning(tabId) &&
          !this.deps.awaitingHumanAnswer(tabId)
        ) {
          void this.flushWake(runtime, member);
        }
        return;
      }
      this.armWarmParkTimer(runtime, member);
      void this.enforceLiveWorkerCap(runtime);
      this.maybeArmQuiescence(runtime);
    }
  }

  onExit(tabId: string, info?: { exitCode: number; intentional: boolean }): void {
    const ref = this.tabToSwarm.get(tabId);
    if (!ref) return;
    this.suppressNextTurnEndTabs.delete(tabId);
    const runtime = this.swarms.get(ref.swarmId);
    if (!runtime) return;
    const member = runtime.meta.members.find((m) => m.memberId === ref.memberId);
    if (member) this.syncMemberActivity(runtime, member);
    this.pruneWakeIdsForMember(ref.memberId);
    if (!member || member.state === "retired" || member.state === "paused") return;
    const wasActive = member.state === "active" || member.state === "booting";
    const rt = this.memberRuntime.get(member.memberId);
    const wasWaking = rt?.wakingPromptSent === true;
    if (rt) {
      rt.wakingPromptSent = false;
    }
    if (
      info?.intentional !== true &&
      runtime.meta.status === "active" &&
      (wasActive || wasWaking)
    ) {
      member.state = "paused";
      member.pauseReason = `Process exited unexpectedly (code ${info?.exitCode ?? "unknown"})`;
      member.lastActivityMs = this.now();
      if (rt?.pendingWake) {
        clearTimeout(rt.pendingWake.timer ?? undefined);
        clearTimeout(rt.pendingWake.retryTimer ?? undefined);
        rt.pendingWake = null;
      }
      runtime.activityGen++;
      this.persistAndEmitMeta(runtime, tabId);
      this.notifyStatusWaiters(runtime);
      this.alertCoordinatorMemberError(runtime, member);
      this.maybeArmQuiescence(runtime);
      return;
    }
    if (wasActive) {
      member.state = "waiting";
      member.lastActivityMs = this.now();
      runtime.activityGen++;
      this.persistAndEmitMeta(runtime, tabId);
      this.notifyStatusWaiters(runtime);
    } else if (wasWaking) {
      this.deps.broadcast();
    }
    if (
      runtime.meta.status === "active" &&
      rt?.pendingWake !== null &&
      rt?.pendingWake !== undefined
    ) {
      if (rt.pendingWake.timer === null && rt.pendingWake.retryTimer === null) {
        void this.flushWake(runtime, member);
      }
      return;
    }
    if (wasActive) {
      this.maybeArmQuiescence(runtime);
    }
  }

  private confirmWakeDelivered(
    runtime: SwarmRuntime,
    member: SwarmMember,
    wakeId: string,
    toSeq: number,
  ): void {
    this.wakeIdToMember.delete(wakeId);
    let changed = false;
    if (!runtime.meta.deliveredWakeIds.includes(wakeId)) {
      runtime.meta.deliveredWakeIds.push(wakeId);
      if (runtime.meta.deliveredWakeIds.length > 512) {
        runtime.meta.deliveredWakeIds.splice(0, runtime.meta.deliveredWakeIds.length - 512);
      }
      changed = true;
    }
    if (toSeq > member.deliveredSeq) {
      member.deliveredSeq = toSeq;
      changed = true;
    }
    if (toSeq > member.lastReadSeq) {
      member.lastReadSeq = toSeq;
      changed = true;
    }
    if (changed) {
      this.persistAndEmitMeta(runtime, member.tabId);
    }
  }
}
