import {
  normalizeControlFrame,
  parseExtensionDialogCancel,
  parseNativePlanApproval,
  parsePlanReviewTitle,
  parsePlanStatus,
  NATIVE_PLAN_APPROVE,
  NATIVE_PLAN_REFINE,
  PLAN_DISMISS,
  PLAN_EXECUTE,
  PLAN_EXECUTE_LINKED,
  PLAN_STATUS_KEY,
  settleProposedPlan,
  upsertProposedPlan,
  type AgentMode,
  type PendingPlan,
  type PlanSettle,
  type PlanStatus,
  type ProposedPlan,
  type Registry,
  type RpcFrame,
} from "@omp-ui/core";
import type { Attention } from "./desktop-notifier";
import type { FrameObserver } from "./frame-observer";
import type { LiveEntry } from "./live-entry";

/** One session's plan-review gate state, as observed from its frames. */
export interface PlanGate {
  pending: PendingPlan | null;
  settle: PlanSettle | null;
}

export interface PlanGateTrackerDeps {
  registry: Registry;
  broadcast: () => Promise<void>;
  attention?: Attention;
  /** Suspends hibernation across the post-verdict quiet window (issue #246). */
  suspendForVerdict: (tabId: string) => void;
  /** Notified when a tab flips between Plan and Build mode. */
  onAgentModeChanged?: (tabId: string, next: AgentMode) => void;
}

/** True when `frame` is a `setStatus` extension request for `PLAN_STATUS_KEY`. */
export function isPlanStatusFrame(frame: RpcFrame): boolean {
  const control = normalizeControlFrame(frame);
  return (
    control !== null &&
    control.kind === "ext_request" &&
    control.method === "setStatus" &&
    control.frame.statusKey === PLAN_STATUS_KEY
  );
}

/**
 * The live plan-review gates, keyed by tabId (issue #215). In-memory: they
 * die with the process, so a gate can never outlive its agent.
 */
export class PlanGateTracker implements FrameObserver {
  private readonly gates = new Map<string, PlanGate>();
  private readonly statuses = new Map<string, PlanStatus>();
  private readonly owners = new Map<
    string,
    { current: string | null; highestRevision: number; retired: Set<string> }
  >();

  constructor(private readonly deps: PlanGateTrackerDeps) {}

  /** Read by MainBackend.summarize; undefined when the tab never proposed. */
  gate(tabId: string): PlanGate | undefined {
    return this.gates.get(tabId);
  }

  /** Read by MainBackend.summarize; undefined when no live status was published. */
  status(tabId: string): PlanStatus | undefined {
    return this.statuses.get(tabId);
  }

  /**
   * True when `frame` is not a retired or stale `PLAN_STATUS_KEY` `setStatus`
   * frame. Checked before forwarding so dead-process or regressive frames never
   * reach renderers.
   */
  acceptsPlanFrame(tabId: string, frame: RpcFrame): boolean {
    const control = normalizeControlFrame(frame);
    if (control === null || control.kind !== "ext_request") return true;
    if (control.method !== "setStatus" || control.frame.statusKey !== PLAN_STATUS_KEY) return true;
    const status = parsePlanStatus(
      typeof control.frame.statusText === "string" ? control.frame.statusText : undefined,
    );
    if (status === null) return true;
    if (status.processKey !== undefined && status.revision !== undefined) {
      const owner = this.owners.get(tabId);
      if (owner !== undefined) {
        if (owner.retired.has(status.processKey)) return false;
        if (owner.current === status.processKey && status.revision <= owner.highestRevision) {
          return false;
        }
      }
    }
    return true;
  }

  /** True while a plan proposal on this tab awaits a verdict. */
  pending(tabId: string): boolean {
    return this.gates.get(tabId)?.pending != null;
  }

  onFrame(tabId: string, frame: RpcFrame, entry: LiveEntry): void {
    // the gate is set before the renderer fan-out can read it (issue #215).
    this.seePlanFrame(tabId, frame);
    // the extension's mode is persisted here so a respawn restores it (issue #263).
    this.observePlanStatus(tabId, frame);
    this.observeNativeState(tabId, frame, entry);
    this.observePlanCancel(tabId, frame);
  }

  onSend(tabId: string, cmd: RpcFrame): void {
    this.notePlanVerdict(tabId, cmd);
  }

  onExit(tabId: string): void {
    const owner = this.owners.get(tabId);
    if (owner !== undefined && owner.current !== null) {
      owner.retired.add(owner.current);
      owner.current = null;
      owner.highestRevision = -1;
    }
    this.clear(tabId);
  }

  dispose(tabId: string): void {
    this.owners.delete(tabId);
    this.clear(tabId);
  }

  /** Stops tracking an interrupted plan (ADR-0033). A live gate is answered, never dismissed. */
  dismiss(tabId: string, planFilePath: string): void {
    if (this.gates.get(tabId)?.pending?.planFilePath === planFilePath) return;
    if (this.recordPlans(tabId, (plans) => settleProposedPlan(plans, planFilePath, "dismissed"))) {
      void this.deps.broadcast();
    }
  }

  /**
   * Rewrites the session's persisted proposed plans (ADR-0033). `next` returns
   * its input when nothing changes; that skips the registry write. Runs before
   * the caller's broadcast so the summary reads the new record.
   */
  private recordPlans(tabId: string, next: (plans: ProposedPlan[]) => ProposedPlan[]): boolean {
    const record = this.deps.registry.sessions.find((s) => s.tabId === tabId);
    if (record === undefined) return false;
    const updated = next(record.proposedPlans);
    if (updated === record.proposedPlans) return false;
    this.deps.registry.updateSession(tabId, { proposedPlans: updated });
    return true;
  }

  /**
   * The validated bytes changed under review (§6): the gate closes WITHOUT
   * a user verdict — `invalidated` is neither execute nor refine, so no
   * implementation row and no advisor fold can follow it.
   */
  invalidateGate(tabId: string): void {
    const gate = this.gates.get(tabId);
    if (gate === undefined || gate.pending === null) return;
    const key = gate.pending.planFilePath;
    this.gates.set(tabId, {
      pending: null,
      settle: { frameId: gate.pending.frameId, verdict: "invalidated" },
    });
    this.recordPlans(tabId, (plans) => settleProposedPlan(plans, key, "invalidated"));
    this.deps.attention?.planSettled(tabId);
    void this.deps.broadcast();
  }

  private clear(tabId: string): void {
    const clearedGate = this.gates.delete(tabId);
    const clearedStatus = this.statuses.delete(tabId);
    if (clearedGate || clearedStatus) void this.deps.broadcast();
  }

  /** Records a proposal as its frame passes through the session. */
  private seePlanFrame(tabId: string, frame: RpcFrame): void {
    const control = normalizeControlFrame(frame);
    if (control === null || control.kind !== "ext_request") return;
    const wire = control.frame;
    let review = parsePlanReviewTitle(typeof wire.title === "string" ? wire.title : undefined);
    if (review === null) review = parseNativePlanApproval(wire);
    if (review === null) return;
    const frameId = typeof control.id === "string" ? control.id : "";
    this.gates.set(tabId, {
      pending: {
        title: review.title,
        planFilePath: review.planFilePath,
        planAbsPath: review.planAbsPath,
        // An HTML gate that passed preflight carries main's hash (§5.3);
        // the ephemeral record copies it from the delivered request.
        ...(review.sourceHash !== undefined ? { sourceHash: review.sourceHash } : {}),
        frameId,
        proposedAt: new Date().toISOString(),
        ...(review.represented === true ? { represented: true as const } : {}),
        ...(review.native === true ? { native: true as const } : {}),
      },
      settle: null, // a fresh gate replaces the last cycle's verdict
    });
    this.recordPlans(tabId, (plans) => upsertProposedPlan(plans, review.planFilePath, review.title));
    this.deps.attention?.planProposed(tabId, review.title);
    void this.deps.broadcast();
  }

  /**
   * Persists the agent mode the plan extension publishes so a respawn
   * restores it (issue #263).
   */
  private observePlanStatus(tabId: string, frame: RpcFrame): void {
    const control = normalizeControlFrame(frame);
    if (control === null || control.kind !== "ext_request") return;
    if (control.method !== "setStatus") return;
    const wire = control.frame;
    if (wire.statusKey !== PLAN_STATUS_KEY) return;
    const status = parsePlanStatus(typeof wire.statusText === "string" ? wire.statusText : undefined);
    if (status === null) return; // malformed payload, never trusted over the record
    const record = this.deps.registry.sessions.find((s) => s.tabId === tabId);
    if (record === undefined) return;
    if (status.processKey !== undefined && status.revision !== undefined) {
      const owner = this.owners.get(tabId) ?? {
        current: null,
        highestRevision: -1,
        retired: new Set<string>(),
      };
      if (owner.retired.has(status.processKey)) return;
      if (owner.current === status.processKey) {
        if (status.revision <= owner.highestRevision) return;
        owner.highestRevision = status.revision;
      } else {
        if (owner.current !== null) owner.retired.add(owner.current);
        owner.current = status.processKey;
        owner.highestRevision = status.revision;
      }
      this.owners.set(tabId, owner);
    }
    const prev = this.statuses.get(tabId);
    const baseline = prev ?? {
      enabled: record.agentMode === "plan",
      planFilePath: null,
      planAbsPath: null,
      approved: false,
      unavailable: undefined,
    };
    this.statuses.set(tabId, status);
    const next: AgentMode = status.enabled ? "plan" : "build";
    const modeChanged = record.agentMode !== next;
    if (modeChanged) {
      this.deps.registry.updateSession(tabId, { agentMode: next });
      this.deps.onAgentModeChanged?.(tabId, next);
    }
    const semanticChanged =
      baseline.enabled !== status.enabled ||
      baseline.planFilePath !== status.planFilePath ||
      baseline.planAbsPath !== status.planAbsPath ||
      baseline.approved !== status.approved ||
      baseline.unavailable !== status.unavailable;
    if (modeChanged || semanticChanged) {
      void this.deps.broadcast();
    }
  }

  /**
   * Mirrors native plan mode from `get_state` (omp ≥ 19.8.3): no frame pushes
   * the flag, so successful `get_state` responses are the only source. Same
   * persist path as `observePlanStatus`; writes only on change.
   */
  private observeNativeState(tabId: string, frame: RpcFrame, entry: LiveEntry): void {
    if (entry.kind !== "rpc-ui" || !entry.nativePlan) return;
    if (frame.type !== "response" || frame.success === false || frame.command !== "get_state") return;
    const data = frame.data;
    if (data === null || typeof data !== "object" || Array.isArray(data)) return;
    const enabled = (data as Record<string, unknown>).planModeEnabled;
    if (typeof enabled !== "boolean") return;
    const record = this.deps.registry.sessions.find((s) => s.tabId === tabId);
    if (record === undefined) return;
    const next: AgentMode = enabled ? "plan" : "build";
    if (record.agentMode === next) return;
    this.deps.registry.updateSession(tabId, { agentMode: next });
    this.deps.onAgentModeChanged?.(tabId, next);
    void this.deps.broadcast();
  }

  /**
   * An incoming `cancel` for the pending gate's frame: omp already dropped
   * the request (Stop/abort), so settle as dismissed with no reply.
   */
  private observePlanCancel(tabId: string, frame: RpcFrame): void {
    const targetId = parseExtensionDialogCancel(frame);
    if (targetId === null) return;
    const gate = this.gates.get(tabId);
    if (gate === undefined || gate.pending === null || gate.pending.frameId !== targetId) return;
    const key = gate.pending.planFilePath;
    this.gates.set(tabId, {
      pending: null,
      settle: { frameId: targetId, verdict: "dismissed" },
    });
    this.recordPlans(tabId, (plans) => settleProposedPlan(plans, key, "dismissed"));
    this.deps.attention?.planSettled(tabId);
    void this.deps.broadcast();
  }

  /** Settles the gate when its select answer comes back from any renderer. */
  private notePlanVerdict(tabId: string, cmd: RpcFrame): void {
    const control = normalizeControlFrame(cmd);
    if (control === null || control.kind !== "ext_response") return;
    const id = typeof control.id === "string" ? control.id : null;
    const gate = this.gates.get(tabId);
    if (id === null || !gate || gate.pending === null || gate.pending.frameId !== id) return;
    const key = gate.pending.planFilePath;
    const verdict = gate.pending.native === true
      ? control.value === NATIVE_PLAN_APPROVE
        ? "executed"
        : control.value === NATIVE_PLAN_REFINE
          ? "refined"
          : "dismissed"
      : control.value === PLAN_EXECUTE || control.value === PLAN_EXECUTE_LINKED
      ? "executed"
      : control.value === PLAN_DISMISS
        ? "dismissed"
        : "refined";
    this.gates.set(tabId, { pending: null, settle: { frameId: id, verdict } });
    this.recordPlans(tabId, (plans) => settleProposedPlan(plans, key, verdict));
    this.deps.attention?.planSettled(tabId);
    // Between the verdict and the implementation prompt the process is
    // quiet; suspend hibernation until the next agent_end or the lapse (issue #246).
    this.deps.suspendForVerdict(tabId);
    void this.deps.broadcast();
  }
}
