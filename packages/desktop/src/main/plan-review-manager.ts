import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import {
  PLAN_ASK_PLANNER_TOOL_NAME,
  PLAN_REVIEW_COMPLETE_TOOL_NAME,
  PLAN_SEND_BUILDER_TOOL_NAME,
  git,
  isActivePlanReviewPhase,
  isModeLockingPlanReviewPhase,
  isNonTerminalAgentEnd,
  isObject,
  planReviewBuildFinishedText,
  planReviewBuilderQuestionText,
  planReviewPlannerMessageText,
  planReviewWakeArmMessage,
  planReviewWakeCommandId,
  writeTextAtomic,
  type ApprovalMode,
  type HostToolCall,
  type NewRpcSpawnRequest,
  type OwnedSessionRecord,
  type PlanReviewHostToolRole,
  type PlanReviewPhase,
  type PlanReviewSummary,
  type PlanReviewWakeCard,
  type RpcFrame,
  type SessionStatus,
  type SessionWorktree,
  type StartLinkedPlanBuildRequest,
  type StartLinkedPlanBuildResult,
} from "@omp-ui/core";
import type { SwarmNotificationPayload } from "./desktop-notifier";

const HANDOFF_SOURCE_GRACE_MS = 10_000;
const PLANNER_PARK_IDLE_MS = 15_000;
const BUILDER_PARK_IDLE_MS = 30_000;
const SUMMARY_TIMEOUT_MS = 5_000;
const DIFF_STAT_MAX_CHARS = 3_500;
const GIT_STATUS_MAX_CHARS = 2_000;

export interface PendingPlanReviewWake {
  target: "planner" | "builder";
  card: PlanReviewWakeCard;
  text: string;
  stagedAt: string;
}

export interface PersistedPlanReviewLink {
  version: 1;
  linkId: string;
  plannerTabId: string;
  builderTabId: string;
  plannerSessionId: string | null;
  builderSessionId: string | null;
  planTitle: string;
  planFilePath: string;
  phase: PlanReviewPhase;
  exchanges: number;
  maxExchanges: number;
  openQuestion: { question: string; context?: string } | null;
  pendingWake: PendingPlanReviewWake | null;
  reason: string | null;
  verdictSummary: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PlanReviewManagerDeps {
  registryFile: string;
  isEnabled: () => boolean;
  getMaxExchanges: () => number;
  getSessions: () => readonly OwnedSessionRecord[];
  getSession: (tabId: string) => OwnedSessionRecord | undefined;
  updateSession: (tabId: string, patch: Partial<Omit<OwnedSessionRecord, "tabId">>) => unknown;
  isLive: (tabId: string) => boolean;
  isTurnRunning: (tabId: string) => boolean;
  awaitingHumanAnswer: (tabId: string) => boolean;
  isSwarmActive: (tabId: string) => boolean;
  getLaunchedCwd: (tabId: string) => string | null;
  isWakeBridgeLoaded: (tabId: string) => boolean;
  isWakeAlreadySent: (tabId: string, wakeId: string) => boolean;
  markWakeSent: (tabId: string, wakeId: string) => void;
  attachWorktreeToPlanner: (
    plannerTabId: string,
    mint: NonNullable<StartLinkedPlanBuildRequest["worktreeMint"]>,
  ) => Promise<SessionWorktree>;
  spawnBuilder: (opts: {
    request: NewRpcSpawnRequest;
    approvalMode: ApprovalMode | null;
  }) => Promise<{ tabId: string }>;
  setPlanReviewRole: (tabId: string, role: PlanReviewHostToolRole) => Promise<boolean>;
  sendRpc: (tabId: string, cmd: RpcFrame) => void;
  resumeTab: (tabId: string, initialCommands: RpcFrame[], opts?: { planMode?: boolean }) => Promise<void>;
  relaunchTab: (tabId: string, initialCommands: RpcFrame[], opts?: { planMode?: boolean }) => Promise<void>;
  parkTab: (tabId: string) => Promise<boolean>;
  settleTab: (tabId: string, opts?: { reclaimWorktree?: boolean; allowPlanReviewPartner?: boolean }) => Promise<boolean>;
  readSessionSummary: (tabId: string) => Promise<string>;
  readSessionStatus: (tabId: string) => Promise<SessionStatus | null>;
  readGitDiffSummary?: (checkoutPath: string, baseRef: string | null) => Promise<{ diffStat: string; gitStatus: string }>;
  broadcast: () => void;
  notifyAttention: (payload: SwarmNotificationPayload) => void;
  onPlannerAttention?: (plannerTabId: string, phase: "approved" | "needs-human") => void;
  now?: () => number;
}

export function planReviewsRootDir(registryFile: string): string {
  return path.join(path.dirname(registryFile), "plan-reviews");
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function clipBlock(text: string, limit: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= limit) return trimmed;
  return `${trimmed.slice(0, limit - 12)}\n…(truncated)`;
}

function parsePersistedLink(raw: unknown): PersistedPlanReviewLink | null {
  if (!isObject(raw)) return null;
  if (raw.version !== 1) return null;
  if (
    !isNonEmptyString(raw.linkId) ||
    !isNonEmptyString(raw.plannerTabId) ||
    !isNonEmptyString(raw.builderTabId) ||
    !isNonEmptyString(raw.planFilePath) ||
    typeof raw.planTitle !== "string" ||
    !isNonEmptyString(raw.phase) ||
    typeof raw.exchanges !== "number" ||
    !Number.isInteger(raw.exchanges) ||
    raw.exchanges < 0 ||
    typeof raw.maxExchanges !== "number" ||
    !Number.isInteger(raw.maxExchanges) ||
    raw.maxExchanges < 1
  ) {
    return null;
  }
  const phase = raw.phase as PlanReviewPhase;
  const validPhases: Readonly<Record<string, true>> = {
    building: true,
    "awaiting-planner": true,
    reviewing: true,
    paused: true,
    approved: true,
    "needs-human": true,
    closed: true,
  };
  if (!Object.hasOwn(validPhases, phase)) return null;
  return {
    version: 1,
    linkId: raw.linkId,
    plannerTabId: raw.plannerTabId,
    builderTabId: raw.builderTabId,
    plannerSessionId: typeof raw.plannerSessionId === "string" ? raw.plannerSessionId : null,
    builderSessionId: typeof raw.builderSessionId === "string" ? raw.builderSessionId : null,
    planTitle: raw.planTitle,
    planFilePath: raw.planFilePath,
    phase,
    exchanges: raw.exchanges,
    maxExchanges: raw.maxExchanges,
    openQuestion:
      isObject(raw.openQuestion) && typeof raw.openQuestion.question === "string"
        ? {
            question: raw.openQuestion.question,
            ...(typeof raw.openQuestion.context === "string" ? { context: raw.openQuestion.context } : {}),
          }
        : null,
    pendingWake:
      isObject(raw.pendingWake) &&
      (raw.pendingWake.target === "planner" || raw.pendingWake.target === "builder") &&
      isObject(raw.pendingWake.card) &&
      typeof raw.pendingWake.text === "string"
        ? (raw.pendingWake as unknown as PendingPlanReviewWake)
        : null,
    reason: typeof raw.reason === "string" ? raw.reason : null,
    verdictSummary: typeof raw.verdictSummary === "string" ? raw.verdictSummary : null,
    createdAt: typeof raw.createdAt === "string" ? raw.createdAt : new Date().toISOString(),
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : new Date().toISOString(),
  };
}

async function defaultReadGitDiffSummary(
  checkoutPath: string,
  baseRef: string | null,
): Promise<{ diffStat: string; gitStatus: string }> {
  const [statOut, statusOut] = await Promise.all([
    baseRef
      ? git(checkoutPath, ["diff", "--stat", `${baseRef}...HEAD`]).catch(() =>
          git(checkoutPath, ["diff", "--stat", "HEAD"]).catch(() => ""),
        )
      : git(checkoutPath, ["diff", "--stat", "HEAD"]).catch(() => ""),
    git(checkoutPath, ["status", "--short"]).catch(() => ""),
  ]);
  const workingStat =
    !statOut.trim() && baseRef
      ? await git(checkoutPath, ["diff", "--stat"]).catch(() => "")
      : "";
  return {
    diffStat: clipBlock(statOut || workingStat, DIFF_STAT_MAX_CHARS),
    gitStatus: clipBlock(statusOut, GIT_STATUS_MAX_CHARS),
  };
}

/**
 * Main-process orchestrator for the experimental Linked Plan-to-Build Review Loop (issue #1690).
 *
 * Persists each link atomically to `<dirname(registryFile)>/plan-reviews/<linkId>.json`,
 * serializes mutations per linkId, coordinates bounded builder↔planner wakes over the
 * existing `omp-ui-fleet-wake.ts` bridge, and enforces read-only planner + single-worktree invariants.
 */
export class PlanReviewManager {
  private readonly dir: string;
  private readonly links = new Map<string, PersistedPlanReviewLink>();
  private readonly byTab = new Map<string, string>();
  private readonly chains = new Map<string, Promise<unknown>>();
  private readonly parkTimers = new Map<string, NodeJS.Timeout>();
  private readonly builderTurnSeq = new Map<string, number>();
  private readonly lastReviewedBuilderTurnSeq = new Map<string, number>();
  private readonly waitingForPlannerRelaunch = new Set<string>();
  private readonly startingPlanners = new Set<string>();
  /** Newly spawned builders awaiting their initial plan seed prompt (must not trigger manual-pause). */
  private readonly awaitingInitialSeed = new Set<string>();
  private readonly now: () => number;
  private disposed = false;

  constructor(private readonly deps: PlanReviewManagerDeps) {
    this.dir = planReviewsRootDir(deps.registryFile);
    this.now = deps.now ?? (() => Date.now());
  }

  /** Loads non-closed links from disk and prunes links whose planner or builder vanished from the registry. */
  loadFromDisk(): void {
    this.links.clear();
    this.byTab.clear();
    let entries: string[];
    try {
      entries = fs.readdirSync(this.dir);
    } catch {
      return;
    }
    const sessions = new Set(this.deps.getSessions().map((s) => s.tabId));
    for (const file of entries) {
      if (!file.endsWith(".json")) continue;
      const fullPath = path.join(this.dir, file);
      let raw: unknown;
      try {
        raw = JSON.parse(fs.readFileSync(fullPath, "utf8"));
      } catch {
        continue;
      }
      const link = parsePersistedLink(raw);
      if (link === null) continue;
      if (link.phase === "closed") continue;
      if (!sessions.has(link.plannerTabId) || !sessions.has(link.builderTabId)) {
        try {
          fs.unlinkSync(fullPath);
        } catch {
          // Best-effort orphan file cleanup
        }
        continue;
      }
      this.links.set(link.linkId, link);
      this.byTab.set(link.plannerTabId, link.linkId);
      this.byTab.set(link.builderTabId, link.linkId);
    }
    // Redeliver any persisted pending wakes on boot for still-active links.
    for (const link of this.links.values()) {
      if (link.pendingWake !== null && isActivePlanReviewPhase(link.phase)) {
        const targetTabId = link.pendingWake.target === "planner" ? link.plannerTabId : link.builderTabId;
        void this.enqueue(link.linkId, () => this.flushWake(link, targetTabId));
      }
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const timer of this.parkTimers.values()) clearTimeout(timer);
    this.parkTimers.clear();
  }

  private linkPath(linkId: string): string {
    return path.join(this.dir, `${linkId}.json`);
  }

  private persist(link: PersistedPlanReviewLink): void {
    link.updatedAt = new Date(this.now()).toISOString();
    fs.mkdirSync(this.dir, { recursive: true });
    writeTextAtomic(this.linkPath(link.linkId), JSON.stringify(link, null, 2));
  }

  private unlinkFile(linkId: string): void {
    try {
      fs.unlinkSync(this.linkPath(linkId));
    } catch {
      // Already absent
    }
  }

  private enqueue<T>(linkId: string, work: () => Promise<T>): Promise<T> {
    const prev = this.chains.get(linkId) ?? Promise.resolve();
    const run = prev.catch(() => undefined).then(work);
    const tail = run.catch(() => undefined);
    this.chains.set(linkId, tail);
    void tail.then(() => {
      if (this.chains.get(linkId) === tail) this.chains.delete(linkId);
    });
    return run;
  }

  private linkForTab(tabId: string): PersistedPlanReviewLink | null {
    const linkId = this.byTab.get(tabId);
    if (!linkId) return null;
    return this.links.get(linkId) ?? null;
  }

  private toSummary(link: PersistedPlanReviewLink): PlanReviewSummary {
    return {
      linkId: link.linkId,
      plannerTabId: link.plannerTabId,
      builderTabId: link.builderTabId,
      planTitle: link.planTitle,
      planFilePath: link.planFilePath,
      phase: link.phase,
      exchanges: link.exchanges,
      maxExchanges: link.maxExchanges,
      reason: link.reason,
      verdictSummary: link.verdictSummary,
      updatedAt: link.updatedAt,
    };
  }

  listSummaries(): PlanReviewSummary[] {
    const out: PlanReviewSummary[] = [];
    for (const link of this.links.values()) {
      if (link.phase !== "closed") out.push(this.toSummary(link));
    }
    return out;
  }

  /** True on a planner while its active review link has work in flight and neither side awaits human input. */
  hasInFlightWork(plannerTabId: string): boolean {
    const link = this.linkForTab(plannerTabId);
    if (!link || link.plannerTabId !== plannerTabId) return false;
    if (!isActivePlanReviewPhase(link.phase)) return false;
    if (this.deps.awaitingHumanAnswer(link.plannerTabId) || this.deps.awaitingHumanAnswer(link.builderTabId)) {
      return false;
    }
    return true;
  }

  /** True when the session is in a linked review phase that forbids switching modes (Build/Vibe/Goal/Swarm). */
  preventsModeTransition(tabId: string): boolean {
    const link = this.linkForTab(tabId);
    if (!link || link.plannerTabId !== tabId) return false;
    return isModeLockingPlanReviewPhase(link.phase);
  }

  /** True when `tabId` is allowed to warm-park (`intent: "park"`) without entering Settled. */
  canPark(tabId: string): boolean {
    const link = this.linkForTab(tabId);
    if (!link || link.phase === "closed") return false;
    if (link.plannerTabId === tabId) {
      return link.phase === "building" || link.phase === "paused" || link.phase === "approved" || link.phase === "needs-human";
    }
    if (link.builderTabId === tabId) {
      return link.phase !== "building";
    }
    return false;
  }

  /** True when idle hibernation must not settle a linked planner or builder while the loop is active. */
  preventsSettleHibernation(tabId: string): boolean {
    const link = this.linkForTab(tabId);
    if (!link) return false;
    return isModeLockingPlanReviewPhase(link.phase);
  }

  /** Host tool role to register on spawn/resume for a registry record. */
  hostToolRoleForRecord(record: Pick<OwnedSessionRecord, "tabId" | "planReview">): PlanReviewHostToolRole {
    if (!record.planReview) return "none";
    const link = this.links.get(record.planReview.linkId);
    if (!link) return "none";
    if (!isModeLockingPlanReviewPhase(link.phase) && link.phase !== "needs-human") return "none";
    if (record.planReview.role === "planner" && link.plannerTabId === record.tabId) {
      return isActivePlanReviewPhase(link.phase) || link.phase === "needs-human" ? "planner" : "none";
    }
    if (record.planReview.role === "builder" && link.builderTabId === record.tabId) {
      return link.phase === "building" || link.phase === "paused" ? "builder" : "none";
    }
    return "none";
  }

  /** Staged wake command to include in `initialCommands` when resuming/relaunching `tabId`. */
  stagedInitialCommands(tabId: string): RpcFrame[] {
    const link = this.linkForTab(tabId);
    if (!link || !link.pendingWake) return [];
    const expectedTarget = link.plannerTabId === tabId ? "planner" : "builder";
    if (link.pendingWake.target !== expectedTarget) return [];
    if (!isActivePlanReviewPhase(link.phase)) return [];
    return [
      {
        type: "prompt",
        id: planReviewWakeCommandId(link.pendingWake.card.wakeId),
        message: planReviewWakeArmMessage(link.pendingWake.text, link.pendingWake.card),
      },
    ];
  }

  /**
   * Atomically starts a linked plan-to-build review loop from a planning session:
   * - validates mode, planner state, and single-worktree rule;
   * - cleans up any prior terminal link on this planner;
   * - mints at most one worktree on the planner if requested;
   * - spawns the nested builder sharing the exact checkout;
   * - binds both records, upgrades planner host tools, and persists `<linkId>.json`.
   */
  async start(plannerTabId: string, req: StartLinkedPlanBuildRequest): Promise<StartLinkedPlanBuildResult> {
    if (this.startingPlanners.has(plannerTabId)) {
      throw new Error("A linked plan review start is already in progress for this planner.");
    }
    this.startingPlanners.add(plannerTabId);
    try {
      return await this.startInner(plannerTabId, req);
    } finally {
      this.startingPlanners.delete(plannerTabId);
    }
  }

  private async startInner(
    plannerTabId: string,
    req: StartLinkedPlanBuildRequest,
  ): Promise<StartLinkedPlanBuildResult> {
    if (!this.deps.isEnabled()) {
      throw new Error("Linked plan-to-build review is disabled in Settings → Experimental.");
    }
    const planner = this.deps.getSession(plannerTabId);
    if (!planner) throw new Error(`unknown planner session ${plannerTabId}`);
    if (planner.mode !== "rpc-ui") {
      throw new Error("Linked plan review requires a native (rpc-ui) planning session.");
    }
    if (planner.chat) {
      throw new Error("Linked plan review is not available for Chats.");
    }
    if (this.deps.isSwarmActive(plannerTabId)) {
      throw new Error("Stop the active swarm before starting a linked plan review.");
    }

    const existing = this.linkForTab(plannerTabId);
    if (existing) {
      if (isModeLockingPlanReviewPhase(existing.phase)) {
        throw new Error("This planner already has an active linked review loop.");
      }
      // Prior terminal link (approved / needs-human / closed): close & detach old builder cleanly.
      await this.closeLinkForPlanner(plannerTabId, { detachOldBuilderWorktree: true });
    }

    // Re-read planner after any cleanup.
    let currentPlanner = this.deps.getSession(plannerTabId);
    if (!currentPlanner) throw new Error(`unknown planner session ${plannerTabId}`);

    if (req.worktreeMint !== null) {
      if (currentPlanner.worktree !== null) {
        throw new Error("Linked review shares the planner's existing worktree; cannot mint a second worktree.");
      }
      await this.deps.attachWorktreeToPlanner(plannerTabId, req.worktreeMint);
      currentPlanner = this.deps.getSession(plannerTabId);
      if (!currentPlanner) throw new Error(`unknown planner session ${plannerTabId}`);
    }

    const linkId = randomUUID();
    const sharedWorktree = currentPlanner.worktree;
    const builderReq: NewRpcSpawnRequest = {
      origin: "new",
      mode: "rpc-ui",
      projectCwd: currentPlanner.projectCwd,
      advisor: req.advisor,
      ...(req.advisorModel !== undefined ? { advisorModel: req.advisorModel } : {}),
      cols: req.cols,
      rows: req.rows,
      planMode: false,
      worktree: sharedWorktree ? { reuse: { ...sharedWorktree } } : null,
      planImplementationSource: { ...req.planImplementationSource },
      planReview: {
        linkId,
        role: "builder",
        partnerTabId: plannerTabId,
      },
      private: currentPlanner.private,
    };

    const { tabId: builderTabId } = await this.deps.spawnBuilder({
      request: builderReq,
      approvalMode: currentPlanner.approvalMode,
    });

    const builderRecord = this.deps.getSession(builderTabId);
    this.deps.updateSession(plannerTabId, {
      planReview: {
        linkId,
        role: "planner",
        partnerTabId: builderTabId,
      },
    });

    const nowIso = new Date(this.now()).toISOString();
    const link: PersistedPlanReviewLink = {
      version: 1,
      linkId,
      plannerTabId,
      builderTabId,
      plannerSessionId: currentPlanner.sessionId,
      builderSessionId: builderRecord?.sessionId ?? null,
      planTitle: req.planImplementationSource.planTitle,
      planFilePath: req.planImplementationSource.planFilePath,
      phase: "building",
      exchanges: 0,
      maxExchanges: this.deps.getMaxExchanges(),
      openQuestion: null,
      pendingWake: null,
      reason: null,
      verdictSummary: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    this.links.set(linkId, link);
    this.byTab.set(plannerTabId, linkId);
    this.byTab.set(builderTabId, linkId);
    this.awaitingInitialSeed.add(builderTabId);
    this.persist(link);

    await this.deps.setPlanReviewRole(plannerTabId, "planner").catch(() => false);
    this.deps.broadcast();
    return { linkId, builderTabId };
  }

  /**
   * Called after the renderer confirms the builder acknowledged its initial plan seed prompt.
   * Schedules a bounded warm-park of the planner once its closing verdict turn finishes
   * (or after HANDOFF_SOURCE_GRACE_MS), never stamping settledAtMs.
   */
  onBuilderSeeded(plannerTabId: string, builderTabId: string): void {
    const link = this.linkForTab(plannerTabId);
    if (!link || link.plannerTabId !== plannerTabId || link.builderTabId !== builderTabId) return;
    this.awaitingInitialSeed.delete(builderTabId);
    if (link.phase !== "building") return;
    this.scheduleWarmPark(plannerTabId, this.deps.isTurnRunning(plannerTabId) ? HANDOFF_SOURCE_GRACE_MS : 250);
  }

  /** Records sessionId bindings once lazy materialization creates a sessionId. */
  noteSessionId(tabId: string, sessionId: string | null): void {
    if (!sessionId) return;
    const link = this.linkForTab(tabId);
    if (!link) return;
    let changed = false;
    if (link.plannerTabId === tabId && link.plannerSessionId === null) {
      link.plannerSessionId = sessionId;
      changed = true;
    } else if (link.builderTabId === tabId && link.builderSessionId === null) {
      link.builderSessionId = sessionId;
      changed = true;
    }
    if (changed) this.persist(link);
  }

  /** Handles host tool calls for `omp-ui_plan_ask_planner`, `omp-ui_plan_send_builder`, and `omp-ui_plan_review_complete`. */
  async handleToolCall(
    tabId: string,
    sessionId: string | null,
    call: HostToolCall,
  ): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
    const link = this.linkForTab(tabId);
    if (!link || link.phase === "closed") {
      return { ok: false, error: "This session is not part of an active linked plan review." };
    }
    const record = this.deps.getSession(tabId);
    if (!record?.planReview || record.planReview.linkId !== link.linkId) {
      return { ok: false, error: "This session does not belong to the active linked plan review." };
    }

    // SessionId fence: reject calls after /new, /switch, or fork.
    const expectedSessionId =
      record.planReview.role === "planner" ? link.plannerSessionId : link.builderSessionId;
    const observedSessionId = sessionId ?? record.sessionId;
    if (expectedSessionId !== null && observedSessionId !== null && expectedSessionId !== observedSessionId) {
      return {
        ok: false,
        error: "Session switched or forked away from the linked plan review transcript.",
      };
    }
    if (expectedSessionId === null && observedSessionId !== null) {
      this.noteSessionId(tabId, observedSessionId);
    }

    return this.enqueue(link.linkId, async () => {
      const args = isObject(call.args) ? call.args : {};

      if (call.toolName === PLAN_ASK_PLANNER_TOOL_NAME) {
        if (record.planReview!.role !== "builder") {
          return { ok: false, error: `${PLAN_ASK_PLANNER_TOOL_NAME} can only be called by the linked builder.` };
        }
        if (link.phase !== "building") {
          return { ok: false, error: `Cannot ask planner while review phase is "${link.phase}".` };
        }
        if (link.openQuestion !== null) {
          return { ok: false, error: "A question for the planner is already open; wait for the planner's answer." };
        }
        const question = typeof args.question === "string" ? args.question.trim() : "";
        if (question.length === 0 || question.length > 4000) {
          return { ok: false, error: "question must be a non-empty string (max 4000 chars)." };
        }
        const context = typeof args.context === "string" && args.context.trim().length > 0
          ? args.context.trim().slice(0, 4000)
          : undefined;

        if (link.exchanges >= link.maxExchanges) {
          link.phase = "needs-human";
          link.reason = "Exchange limit reached while builder had a question";
          link.pendingWake = null;
          this.persist(link);
          this.deps.broadcast();
          this.raiseHumanAttention(link, "needs-human", link.reason);
          return {
            ok: true,
            text:
              `Automated planner exchange limit (${link.exchanges}/${link.maxExchanges}) has been reached. ` +
              "The user has been notified; ask the user directly and wait for their instructions.",
          };
        }

        link.exchanges += 1;
        link.openQuestion = { question, ...(context ? { context } : {}) };
        link.phase = "awaiting-planner";
        link.reason = null;

        const checkoutPath = this.checkoutPathFor(link.plannerTabId);
        const wakeId = `${link.linkId}.q${link.exchanges}.${randomUUID().slice(0, 8)}`;
        const card: PlanReviewWakeCard = {
          wakeId,
          linkId: link.linkId,
          kind: "builder-question",
          partnerTabId: link.builderTabId,
          planTitle: link.planTitle,
          exchange: link.exchanges,
          maxExchanges: link.maxExchanges,
        };
        const text = planReviewBuilderQuestionText({
          planTitle: link.planTitle,
          planFilePath: link.planFilePath,
          checkoutPath,
          question,
          context,
          exchange: link.exchanges,
          maxExchanges: link.maxExchanges,
        });
        link.pendingWake = {
          target: "planner",
          card,
          text,
          stagedAt: new Date(this.now()).toISOString(),
        };
        this.persist(link);
        this.deps.broadcast();
        await this.flushWake(link, link.plannerTabId);

        return {
          ok: true,
          text:
            `Question sent to the planning session (exchange ${link.exchanges}/${link.maxExchanges}). ` +
            "End your turn now and wait — omp-ui will wake you with the planner's answer.",
        };
      }

      if (call.toolName === PLAN_SEND_BUILDER_TOOL_NAME) {
        if (record.planReview!.role !== "planner") {
          return { ok: false, error: `${PLAN_SEND_BUILDER_TOOL_NAME} can only be called by the linked planner.` };
        }
        if (
          link.phase !== "reviewing" &&
          link.phase !== "awaiting-planner" &&
          link.phase !== "needs-human"
        ) {
          return { ok: false, error: `Cannot send to builder while review phase is "${link.phase}".` };
        }
        const message = typeof args.message === "string" ? args.message.trim() : "";
        if (message.length === 0 || message.length > 8000) {
          return { ok: false, error: "message must be a non-empty string (max 8000 chars)." };
        }

        const isAnswer = link.openQuestion !== null;
        if (!isAnswer) {
          if (link.exchanges >= link.maxExchanges) {
            return {
              ok: false,
              error:
                `Exchange cap (${link.exchanges}/${link.maxExchanges}) reached. ` +
                `Call ${PLAN_REVIEW_COMPLETE_TOOL_NAME} with status "approved" or "needs-human" instead.`,
            };
          }
          link.exchanges += 1;
        } else {
          link.openQuestion = null;
        }

        const kind = isAnswer ? "planner-answer" : "planner-feedback";
        const wakeId = `${link.linkId}.${isAnswer ? "a" : "f"}${link.exchanges}.${randomUUID().slice(0, 8)}`;
        const card: PlanReviewWakeCard = {
          wakeId,
          linkId: link.linkId,
          kind,
          partnerTabId: link.plannerTabId,
          planTitle: link.planTitle,
          exchange: link.exchanges,
          maxExchanges: link.maxExchanges,
        };
        const text = planReviewPlannerMessageText({
          kind,
          planTitle: link.planTitle,
          planFilePath: link.planFilePath,
          message,
          exchange: link.exchanges,
          maxExchanges: link.maxExchanges,
        });

        link.phase = "building";
        link.reason = null;
        link.pendingWake = {
          target: "builder",
          card,
          text,
          stagedAt: new Date(this.now()).toISOString(),
        };
        this.persist(link);
        this.deps.broadcast();

        await this.deps.setPlanReviewRole(link.builderTabId, "builder").catch(() => false);
        await this.flushWake(link, link.builderTabId);

        return {
          ok: true,
          text: isAnswer
            ? `Answer delivered to the linked builder (exchange ${link.exchanges}/${link.maxExchanges}). Finish this turn; omp-ui will wake you when the build finishes or if another question arrives.`
            : `Revision feedback delivered to the linked builder (exchange ${link.exchanges}/${link.maxExchanges}). Finish this turn; omp-ui will wake you when the builder finishes the fixes.`,
        };
      }

      if (call.toolName === PLAN_REVIEW_COMPLETE_TOOL_NAME) {
        if (record.planReview!.role !== "planner") {
          return { ok: false, error: `${PLAN_REVIEW_COMPLETE_TOOL_NAME} can only be called by the linked planner.` };
        }
        const status = args.status === "approved" || args.status === "needs-human" ? args.status : null;
        if (status === null) {
          return { ok: false, error: 'status must be "approved" or "needs-human".' };
        }
        const summary = typeof args.summary === "string" ? args.summary.trim() : "";
        if (summary.length === 0 || summary.length > 4000) {
          return { ok: false, error: "summary must be a non-empty string (max 4000 chars)." };
        }

        link.phase = status;
        link.verdictSummary = summary;
        link.reason = status === "needs-human" ? summary : null;
        link.openQuestion = null;
        link.pendingWake = null;
        this.persist(link);

        await Promise.all([
          this.deps.setPlanReviewRole(link.plannerTabId, "none").catch(() => false),
          this.deps.setPlanReviewRole(link.builderTabId, "none").catch(() => false),
        ]);
        this.scheduleWarmPark(link.builderTabId, 250);
        this.deps.broadcast();
        this.raiseHumanAttention(link, status, summary);

        return {
          ok: true,
          text:
            status === "approved"
              ? "Review marked approved and user notified."
              : "Review marked as needing human input and user notified.",
        };
      }

      return { ok: false, error: `unknown plan review tool "${call.toolName}"` };
    });
  }

  /** Called by SessionManager when a live session emits `agent_start`. */
  onTurnStarted(tabId: string): void {
    const link = this.linkForTab(tabId);
    if (!link || link.phase === "closed") return;

    if (link.builderTabId === tabId) {
      this.cancelWarmPark(tabId);
      this.builderTurnSeq.set(link.linkId, (this.builderTurnSeq.get(link.linkId) ?? 0) + 1);
      return;
    }

    if (link.plannerTabId === tabId) {
      this.cancelWarmPark(tabId);
      if (link.phase === "awaiting-planner" && link.pendingWake === null) {
        link.phase = "reviewing";
        this.persist(link);
        this.deps.broadcast();
      }
    }
  }

  /** Called by SessionManager on terminal `agent_end` frames. */
  onTurnEnded(tabId: string, frame?: RpcFrame): void {
    if (frame !== undefined && isNonTerminalAgentEnd(frame)) return;
    const link = this.linkForTab(tabId);
    if (!link || link.phase === "closed") return;

    void this.enqueue(link.linkId, async () => {
      if (link.phase === "closed") return;

      if (link.plannerTabId === tabId) {
        // If we were waiting for the planner's closing verdict turn to end before relaunching
        // into the new worktree cwd, relaunch now and deliver the pending wake.
        if (this.waitingForPlannerRelaunch.delete(link.linkId)) {
          if (link.pendingWake?.target === "planner" && isActivePlanReviewPhase(link.phase)) {
            await this.relaunchPlannerIntoWorktree(link);
            return;
          }
        }

        if (link.phase === "reviewing") {
          link.phase = "needs-human";
          link.reason = "Planner finished without approving or sending feedback";
          link.pendingWake = null;
          this.persist(link);
          this.deps.broadcast();
          this.raiseHumanAttention(link, "needs-human", link.reason);
          return;
        }
        if (link.phase === "building") {
          this.scheduleWarmPark(tabId, PLANNER_PARK_IDLE_MS);
        }
        return;
      }

      if (link.builderTabId === tabId) {
        if (link.phase !== "building") return;
        if (this.deps.awaitingHumanAnswer(tabId)) return;

        const status = await this.deps.readSessionStatus(tabId).catch(() => null);
        if (status === "error" || status === "aborted" || status === "interrupted") {
          link.phase = "needs-human";
          link.reason = `Builder run ended with status: ${status}`;
          link.pendingWake = null;
          this.persist(link);
          this.deps.broadcast();
          this.raiseHumanAttention(link, "needs-human", link.reason);
          return;
        }

        const turnSeq = this.builderTurnSeq.get(link.linkId) ?? 0;
        const lastReviewed = this.lastReviewedBuilderTurnSeq.get(link.linkId) ?? -1;
        if (turnSeq === lastReviewed && turnSeq > 0) return;
        this.lastReviewedBuilderTurnSeq.set(link.linkId, turnSeq);

        await this.stageAndWakeBuildFinished(link);
        this.scheduleWarmPark(tabId, BUILDER_PARK_IDLE_MS);
      }
    });
  }

  /**
   * Called from SessionManager's FrameObserver when a linked session process exits.
   * Intentional stops (warm-park, relaunch, settle) are ignored; unexpected crashes while
   * the exited side owns the active turn transition the link to `needs-human` with a notice.
   */
  onExit(tabId: string, info?: { exitCode: number; intentional: boolean }): void {
    if (info?.intentional === true) return;
    const link = this.linkForTab(tabId);
    if (!link || !isActivePlanReviewPhase(link.phase)) return;

    const isPlanner = link.plannerTabId === tabId;
    const isBuilder = link.builderTabId === tabId;
    const relevantCrash =
      (isBuilder && link.phase === "building") ||
      (isPlanner && (link.phase === "reviewing" || link.phase === "awaiting-planner"));
    if (!relevantCrash) return;

    void this.enqueue(link.linkId, async () => {
      if (!isActivePlanReviewPhase(link.phase)) return;
      this.cancelWarmPark(link.plannerTabId);
      this.cancelWarmPark(link.builderTabId);
      const who = isPlanner ? "Planner" : "Builder";
      const codeSuffix = info !== undefined ? ` (exit code ${info.exitCode})` : "";
      link.phase = "needs-human";
      link.reason = `${who} process exited unexpectedly${codeSuffix}`;
      link.pendingWake = null;
      this.persist(link);
      this.deps.broadcast();
      this.raiseHumanAttention(link, "needs-human", link.reason);
    });
  }

  /** Called from SessionManager.onFrame on `planReviewWakeDeliveredCard` or `fleetWakeAcknowledgedId`. */
  onWakeDelivered(tabId: string, wakeId: string): void {
    const link = this.linkForTab(tabId);
    if (!link || !link.pendingWake) return;
    if (link.pendingWake.card.wakeId !== wakeId) return;

    const targetIsPlanner = link.pendingWake.target === "planner" && link.plannerTabId === tabId;
    link.pendingWake = null;
    if (targetIsPlanner && link.phase === "awaiting-planner") {
      link.phase = "reviewing";
    }
    this.persist(link);
    this.deps.broadcast();
  }

  /** Called from SessionManager.rpcSend when a human manually prompts/steers/followUps a linked builder. */
  onHumanBuilderPrompt(builderTabId: string): void {
    const link = this.linkForTab(builderTabId);
    if (!link || link.builderTabId !== builderTabId) return;
    // The renderer's initial plan seed prompt immediately follows startLinkedPlanBuild;
    // consume that one-shot seed slot without pausing the automated review loop.
    if (this.awaitingInitialSeed.delete(builderTabId)) return;
    if (!isActivePlanReviewPhase(link.phase)) return;

    this.cancelWarmPark(builderTabId);
    this.cancelWarmPark(link.plannerTabId);
    link.phase = "paused";
    link.reason = "Paused after manual message to builder";
    link.pendingWake = null;
    this.persist(link);
    this.deps.broadcast();
  }

  /** Pauses an active review link from the UI tether. */
  async pause(plannerTabId: string): Promise<void> {
    const link = this.linkForTab(plannerTabId);
    if (!link || link.plannerTabId !== plannerTabId) return;
    await this.enqueue(link.linkId, async () => {
      if (!isActivePlanReviewPhase(link.phase)) return;
      link.phase = "paused";
      link.reason = "Paused by user";
      link.pendingWake = null;
      this.persist(link);
      this.deps.broadcast();
    });
  }

  /**
   * Sends the current builder state to the planner for review from `paused` or `needs-human`.
   * Grants +1 exchange if currently at cap so a manual re-review can bounce back once if needed.
   */
  async triggerReview(plannerTabId: string): Promise<void> {
    const link = this.linkForTab(plannerTabId);
    if (!link || link.plannerTabId !== plannerTabId) {
      throw new Error("No linked plan review found for this session.");
    }
    await this.enqueue(link.linkId, async () => {
      if (link.phase !== "paused" && link.phase !== "needs-human") {
        throw new Error(`Cannot trigger review while phase is "${link.phase}".`);
      }
      if (this.deps.isTurnRunning(link.builderTabId)) {
        throw new Error("Wait for the builder's current turn to finish before sending for review.");
      }
      if (this.deps.awaitingHumanAnswer(link.builderTabId)) {
        throw new Error("Answer the builder's pending prompt before sending for review.");
      }

      if (link.exchanges >= link.maxExchanges && link.maxExchanges < 100) {
        link.maxExchanges = Math.min(100, link.exchanges + 1);
      }
      link.openQuestion = null;
      link.reason = null;
      await Promise.all([
        this.deps.setPlanReviewRole(link.plannerTabId, "planner").catch(() => false),
        this.deps.setPlanReviewRole(link.builderTabId, "builder").catch(() => false),
      ]);
      await this.stageAndWakeBuildFinished(link);
    });
  }

  /**
   * Closes the link associated with `plannerTabId` (used on settle, releaseWorktree,
   * deleteSession, or when starting a brand new linked build on the same planner).
   */
  async closeLinkForPlanner(
    plannerTabId: string,
    opts: { removeFile?: boolean; detachOldBuilderWorktree?: boolean } = {},
  ): Promise<PersistedPlanReviewLink | null> {
    const link = this.linkForTab(plannerTabId);
    if (!link || link.plannerTabId !== plannerTabId) return null;

    return this.enqueue(link.linkId, async () => {
      this.cancelWarmPark(link.plannerTabId);
      this.cancelWarmPark(link.builderTabId);
      this.waitingForPlannerRelaunch.delete(link.linkId);
      link.phase = "closed";
      link.pendingWake = null;
      link.openQuestion = null;

      this.links.delete(link.linkId);
      this.byTab.delete(link.plannerTabId);
      this.byTab.delete(link.builderTabId);

      if (opts.removeFile) {
        this.unlinkFile(link.linkId);
      } else {
        this.persist(link);
      }

      await Promise.all([
        this.deps.setPlanReviewRole(link.plannerTabId, "none").catch(() => false),
        this.deps.setPlanReviewRole(link.builderTabId, "none").catch(() => false),
      ]);

      if (opts.detachOldBuilderWorktree) {
        const plannerRec = this.deps.getSession(link.plannerTabId);
        const builderRec = this.deps.getSession(link.builderTabId);
        if (builderRec) {
          await this.deps
            .settleTab(link.builderTabId, { reclaimWorktree: false, allowPlanReviewPartner: true })
            .catch(() => false);
          const sharesWorktree =
            plannerRec?.worktree != null &&
            builderRec.worktree != null &&
            path.resolve(plannerRec.worktree.path) === path.resolve(builderRec.worktree.path);
          this.deps.updateSession(link.builderTabId, {
            planReview: null,
            ...(sharesWorktree ? { worktree: null } : {}),
          });
        }
        if (plannerRec) {
          this.deps.updateSession(link.plannerTabId, { planReview: null });
        }
      }

      this.deps.broadcast();
      return link;
    });
  }

  /** Removes a link immediately when either session is deleted. */
  disposeForDeletedTab(tabId: string): void {
    const link = this.linkForTab(tabId);
    if (!link) return;
    this.cancelWarmPark(link.plannerTabId);
    this.cancelWarmPark(link.builderTabId);
    this.waitingForPlannerRelaunch.delete(link.linkId);
    this.awaitingInitialSeed.delete(link.builderTabId);
    this.links.delete(link.linkId);
    this.byTab.delete(link.plannerTabId);
    this.byTab.delete(link.builderTabId);
    this.unlinkFile(link.linkId);
    // If only one side of the pair was deleted (partial delete failure), clear the
    // surviving partner's stale planReview membership so it is never stranded.
    const partnerTabId = link.plannerTabId === tabId ? link.builderTabId : link.plannerTabId;
    const partner = this.deps.getSession(partnerTabId);
    if (partner?.planReview?.linkId === link.linkId) {
      this.deps.updateSession(partnerTabId, { planReview: null });
    }
  }

  private checkoutPathFor(tabId: string): string {
    const rec = this.deps.getSession(tabId);
    return rec?.worktree?.path ?? rec?.projectCwd ?? "";
  }

  private async readBoundedSummary(tabId: string): Promise<string> {
    const timeout = Promise.withResolvers<null>();
    const timer = setTimeout(() => timeout.resolve(null), SUMMARY_TIMEOUT_MS);
    timer.unref?.();
    try {
      const res = await Promise.race([
        this.deps.readSessionSummary(tabId).catch(() => ""),
        timeout.promise,
      ]);
      return typeof res === "string" ? res.trim() : "";
    } finally {
      clearTimeout(timer);
    }
  }

  private async stageAndWakeBuildFinished(link: PersistedPlanReviewLink): Promise<void> {
    const builderRec = this.deps.getSession(link.builderTabId);
    const plannerRec = this.deps.getSession(link.plannerTabId);
    const checkoutPath = builderRec?.worktree?.path ?? plannerRec?.worktree?.path ?? plannerRec?.projectCwd ?? "";
    const branch = builderRec?.worktree?.branch ?? plannerRec?.worktree?.branch ?? null;
    const baseRef = builderRec?.worktree?.base ?? plannerRec?.worktree?.base ?? null;

    const readDiff = this.deps.readGitDiffSummary ?? defaultReadGitDiffSummary;
    const [builderSummary, gitInfo] = await Promise.all([
      this.readBoundedSummary(link.builderTabId),
      checkoutPath
        ? readDiff(checkoutPath, baseRef).catch(() => ({ diffStat: "", gitStatus: "" }))
        : Promise.resolve({ diffStat: "", gitStatus: "" }),
    ]);

    const wakeId = `${link.linkId}.rev${link.exchanges}.${randomUUID().slice(0, 8)}`;
    const card: PlanReviewWakeCard = {
      wakeId,
      linkId: link.linkId,
      kind: "build-finished",
      partnerTabId: link.builderTabId,
      planTitle: link.planTitle,
      exchange: link.exchanges,
      maxExchanges: link.maxExchanges,
    };
    const text = planReviewBuildFinishedText({
      planTitle: link.planTitle,
      planFilePath: link.planFilePath,
      checkoutPath,
      branch,
      baseRef,
      builderSummary,
      diffStat: gitInfo.diffStat,
      gitStatus: gitInfo.gitStatus,
      exchange: link.exchanges,
      maxExchanges: link.maxExchanges,
    });

    link.phase = "awaiting-planner";
    link.reason = null;
    link.pendingWake = {
      target: "planner",
      card,
      text,
      stagedAt: new Date(this.now()).toISOString(),
    };
    this.persist(link);
    this.deps.broadcast();

    await this.deps.setPlanReviewRole(link.plannerTabId, "planner").catch(() => false);
    await this.flushWake(link, link.plannerTabId);
  }

  private async flushWake(link: PersistedPlanReviewLink, targetTabId: string): Promise<void> {
    if (this.disposed || !link.pendingWake) return;
    const record = this.deps.getSession(targetTabId);
    if (!record || record.mode !== "rpc-ui") return;

    const { card, text } = link.pendingWake;
    const wakeCmd: RpcFrame = {
      type: "prompt",
      id: planReviewWakeCommandId(card.wakeId),
      message: planReviewWakeArmMessage(text, card),
    };
    const isPlanner = targetTabId === link.plannerTabId;

    this.cancelWarmPark(targetTabId);

    if (this.deps.isLive(targetTabId)) {
      const desiredCwd = path.resolve(record.worktree?.path ?? record.projectCwd);
      const launchedCwd = this.deps.getLaunchedCwd(targetTabId);
      const cwdMatches = launchedCwd !== null && path.resolve(launchedCwd) === desiredCwd;

      if (cwdMatches && this.deps.isWakeBridgeLoaded(targetTabId)) {
        if (!this.deps.isWakeAlreadySent(targetTabId, card.wakeId)) {
          this.deps.markWakeSent(targetTabId, card.wakeId);
          this.deps.sendRpc(targetTabId, wakeCmd);
        }
        return;
      }

      // Live process has wrong cwd (e.g. planner still running in projectCwd after worktree mint).
      if (isPlanner && !cwdMatches) {
        if (this.deps.isTurnRunning(targetTabId)) {
          // Wait for the planner's closing verdict turn to finish before relaunching into worktree.
          this.waitingForPlannerRelaunch.add(link.linkId);
          return;
        }
        await this.relaunchPlannerIntoWorktree(link);
        return;
      }

      // Live but wake bridge not loaded: relaunch so bridge arms and delivers wake.
      await this.deps
        .relaunchTab(targetTabId, [wakeCmd], { planMode: isPlanner })
        .catch((err) => console.warn(`[plan-review] relaunch for wake failed (${targetTabId}):`, err));
      return;
    }

    // Dormant / warm-parked: resume immediately, bypassing 60 s fleet wake throttle.
    await this.deps
      .resumeTab(targetTabId, [wakeCmd], { planMode: isPlanner })
      .catch((err) => console.warn(`[plan-review] resume for wake failed (${targetTabId}):`, err));
  }

  private async relaunchPlannerIntoWorktree(link: PersistedPlanReviewLink): Promise<void> {
    if (!link.pendingWake || link.pendingWake.target !== "planner") return;
    const wakeCmd: RpcFrame = {
      type: "prompt",
      id: planReviewWakeCommandId(link.pendingWake.card.wakeId),
      message: planReviewWakeArmMessage(link.pendingWake.text, link.pendingWake.card),
    };
    await this.deps
      .relaunchTab(link.plannerTabId, [wakeCmd], { planMode: true })
      .catch((err) => console.warn(`[plan-review] planner worktree relaunch failed:`, err));
  }

  private scheduleWarmPark(tabId: string, delayMs: number): void {
    this.cancelWarmPark(tabId);
    const timer = setTimeout(() => {
      this.parkTimers.delete(tabId);
      if (this.disposed) return;
      if (!this.canPark(tabId)) return;
      if (!this.deps.isLive(tabId) || this.deps.isTurnRunning(tabId) || this.deps.awaitingHumanAnswer(tabId)) {
        return;
      }
      void this.deps.parkTab(tabId).catch(() => false);
    }, delayMs);
    timer.unref?.();
    this.parkTimers.set(tabId, timer);
  }

  private cancelWarmPark(tabId: string): void {
    const existing = this.parkTimers.get(tabId);
    if (existing !== undefined) {
      clearTimeout(existing);
      this.parkTimers.delete(tabId);
    }
  }

  private raiseHumanAttention(
    link: PersistedPlanReviewLink,
    status: "approved" | "needs-human",
    body: string,
  ): void {
    this.deps.onPlannerAttention?.(link.plannerTabId, status);
    const compact = body.replace(/\s+/g, " ").trim();
    const clipped = compact.length > 160 ? `${compact.slice(0, 159)}…` : compact;
    this.deps.notifyAttention({
      tabId: link.plannerTabId,
      title: link.planTitle || "Linked plan review",
      body: status === "approved" ? `Plan review approved — ${clipped}` : `Plan review needs you — ${clipped}`,
      cue: status === "approved" ? "turn" : "alert",
    });
  }
}
