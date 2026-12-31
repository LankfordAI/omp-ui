import { randomUUID } from "node:crypto";
import {
  setHostToolsCommand,
  type HostToolOptions,
  type PlanReviewHostToolRole,
  type SwarmHostToolRole,
} from "@omp-ui/core/host-bridge";
import { normalizeControlFrame, type RpcFrame } from "@omp-ui/core";
import type { CanvasAccessLevel, CanvasScope } from "@omp-ui/core/canvas-tools";
import type { RpcLiveEntry } from "./live-entry";

interface PendingCommand {
  id: string;
  epoch: number;
  rev: number;
  enabled: boolean;
  artifactCapture: boolean;
  firefox: boolean;
  soloCanvas: CanvasAccessLevel;
  sharedCanvas: CanvasAccessLevel;
  swarmRole: SwarmHostToolRole;
  planReviewRole: PlanReviewHostToolRole;
  timer: NodeJS.Timeout;
}

interface RevWaiter {
  targetRev: number;
  resolve: (ok: boolean) => void;
}

interface Registration {
  entry: RpcLiveEntry;
  desiredEpoch: number;
  desiredEnabled: boolean;
  desiredArtifactCapture: boolean;
  desiredFirefox: boolean;
  desiredSoloCanvas: CanvasAccessLevel;
  desiredSharedCanvas: CanvasAccessLevel;
  desiredSwarmRole: SwarmHostToolRole;
  desiredPlanReviewRole: PlanReviewHostToolRole;
  desiredRev: number;
  ackedRev: number;
  /** Whether the reply that settled `ackedRev` was a real `success: true`; refusal, timeout, and send failure settle a revision without acknowledging it. */
  ackedOk: boolean;
  pending: PendingCommand | null;
  waiters: Array<() => void>;
  revWaiters: RevWaiter[];
  queued: boolean;
}

/**
 * Serializes `set_host_tools` updates per live `rpc-ui` process across global
 * artifact toggles and per-session `/swarm` role transitions so concurrent
 * updates never clobber `entry.hostToolOptions`. Correlates control replies
 * with the owning process, never the tab's successor.
 */
export class HostToolController {
  private epoch = 0;
  private readonly entries = new Map<RpcLiveEntry, Registration>();
  private readonly preInitialSwarm = new Map<
    RpcLiveEntry,
    { role: SwarmHostToolRole; waiters: Array<(ok: boolean) => void> }
  >();
  private readonly preInitialPlanReview = new Map<
    RpcLiveEntry,
    { role: PlanReviewHostToolRole; waiters: Array<(ok: boolean) => void> }
  >();
  private readonly preInitialCapture = new Map<
    RpcLiveEntry,
    { enabled: boolean; waiters: Array<(ok: boolean) => void> }
  >();

  constructor(
    private readonly deps: {
      enabled: () => boolean;
      current: (tabId: string) => RpcLiveEntry | null;
      error: (tabId: string, message: string) => void;
    },
  ) {}

  get currentEpoch(): number {
    return this.epoch;
  }

  initial(entry: RpcLiveEntry, options: HostToolOptions): object {
    const preSwarm = this.preInitialSwarm.get(entry);
    this.preInitialSwarm.delete(entry);
    const prePlanReview = this.preInitialPlanReview.get(entry);
    this.preInitialPlanReview.delete(entry);
    const preCapture = this.preInitialCapture.get(entry);
    this.preInitialCapture.delete(entry);
    this.forget(entry);
    const swarmRole: SwarmHostToolRole = preSwarm?.role ?? options.swarmRole ?? "none";
    const planReviewRole: PlanReviewHostToolRole = prePlanReview?.role ?? options.planReviewRole ?? "none";
    const artifactCapture = preCapture?.enabled ?? (options.artifactCapture === true);
    const firefox = options.firefox === true;
    const soloCanvas: CanvasAccessLevel = options.soloCanvas ?? "off";
    const sharedCanvas: CanvasAccessLevel = options.sharedCanvas ?? "off";
    const initOpts: HostToolOptions = {
      ...options,
      swarmRole,
      planReviewRole,
      artifactCapture,
      ...(firefox ? { firefox: true } : {}),
      ...(soloCanvas !== "off" ? { soloCanvas } : {}),
      ...(sharedCanvas !== "off" ? { sharedCanvas } : {}),
    };
    if (!firefox) delete initOpts.firefox;
    if (soloCanvas === "off") delete initOpts.soloCanvas;
    if (sharedCanvas === "off") delete initOpts.sharedCanvas;
    entry.hostToolOptions = initOpts;
    const registration: Registration = {
      entry,
      desiredEpoch: this.epoch,
      desiredEnabled: options.artifacts,
      desiredArtifactCapture: artifactCapture,
      desiredFirefox: firefox,
      desiredSoloCanvas: soloCanvas,
      desiredSharedCanvas: sharedCanvas,
      desiredSwarmRole: swarmRole,
      desiredPlanReviewRole: planReviewRole,
      desiredRev: 1,
      ackedRev: 0,
      ackedOk: false,
      pending: null,
      waiters: [],
      revWaiters: [
        ...(preSwarm?.waiters ?? []),
        ...(prePlanReview?.waiters ?? []),
        ...(preCapture?.waiters ?? []),
      ].map((resolve) => ({ targetRev: 1, resolve })),
      queued: false,
    };
    this.entries.set(entry, registration);
    return this.command(registration);
  }

  /** Called only on the protocol ready rail; no hot command can precede it. */
  ready(entry: RpcLiveEntry): void {
    entry.hostToolsReady = true;
    const registration = this.entries.get(entry);
    if (registration !== undefined) this.schedule(registration);
  }

  sync(enabled: boolean): Promise<void> {
    this.epoch++;
    const pending: Promise<void>[] = [];
    for (const registration of this.entries.values()) {
      registration.desiredEpoch = this.epoch;
      registration.desiredEnabled = enabled;
      registration.desiredRev++;
      registration.entry.artifactAuthoringError = enabled
        ? "Artifact tool registration is pending"
        : null;
      const { promise, resolve } = Promise.withResolvers<void>();
      registration.waiters.push(resolve);
      pending.push(promise);
      this.schedule(registration);
    }
    return Promise.allSettled(pending).then(() => undefined);
  }

  /**
   * Upgrade or clear one session's swarm host tool role mid-session.
   * Resolves `true` only once OMP acknowledges `set_host_tools` with `success: true`
   * for this or a newer revision; resolves `false` on refusal, timeout, send error,
   * or if the entry is no longer registered.
   */
  setSwarmRole(entry: RpcLiveEntry, role: SwarmHostToolRole): Promise<boolean> {
    if (this.deps.current(entry.record.tabId) !== entry) {
      return Promise.resolve(false);
    }
    const registration = this.entries.get(entry);
    if (registration === undefined) {
      // Session is live and still booting toward protocol ready -> initial().
      // Queue the desired role so initial() sends it and resolves once OMP acks.
      const { promise, resolve } = Promise.withResolvers<boolean>();
      const pre = this.preInitialSwarm.get(entry);
      if (pre !== undefined) {
        pre.role = role;
        pre.waiters.push(resolve);
      } else {
        this.preInitialSwarm.set(entry, { role, waiters: [resolve] });
      }
      return promise;
    }
    if (
      registration.desiredSwarmRole === role &&
      registration.ackedRev === registration.desiredRev &&
      registration.ackedOk &&
      registration.pending === null
    ) {
      return Promise.resolve(true);
    }
    registration.desiredSwarmRole = role;
    registration.desiredRev++;
    const targetRev = registration.desiredRev;
    const { promise, resolve } = Promise.withResolvers<boolean>();
    registration.revWaiters.push({ targetRev, resolve });
    this.schedule(registration);
    return promise;
  }

  /**
   * Upgrade or clear one session's linked plan-review host tool role mid-session.
   * Serialized identically to `setSwarmRole`, with `preInitialPlanReview` queuing for booting spawns.
   */
  setPlanReviewRole(entry: RpcLiveEntry, role: PlanReviewHostToolRole): Promise<boolean> {
    if (this.deps.current(entry.record.tabId) !== entry) {
      return Promise.resolve(false);
    }
    const registration = this.entries.get(entry);
    if (registration === undefined) {
      const { promise, resolve } = Promise.withResolvers<boolean>();
      const pre = this.preInitialPlanReview.get(entry);
      if (pre !== undefined) {
        pre.role = role;
        pre.waiters.push(resolve);
      } else {
        this.preInitialPlanReview.set(entry, { role, waiters: [resolve] });
      }
      return promise;
    }
    if (
      registration.desiredPlanReviewRole === role &&
      registration.ackedRev === registration.desiredRev &&
      registration.ackedOk &&
      registration.pending === null
    ) {
      return Promise.resolve(true);
    }
    registration.desiredPlanReviewRole = role;
    registration.desiredRev++;
    const targetRev = registration.desiredRev;
    const { promise, resolve } = Promise.withResolvers<boolean>();
    registration.revWaiters.push({ targetRev, resolve });
    this.schedule(registration);
    return promise;
  }

  /**
   * Enable or disable `omp-ui_artifact_capture` for one live session.
   * Resolves `true` only once OMP acknowledges `set_host_tools` with `success: true`
   * for this or a newer revision; resolves `false` on refusal, timeout, send error,
   * or if the entry is no longer current.
   */
  setArtifactCapture(entry: RpcLiveEntry, enabled: boolean): Promise<boolean> {
    if (this.deps.current(entry.record.tabId) !== entry) {
      return Promise.resolve(false);
    }
    const registration = this.entries.get(entry);
    if (registration === undefined) {
      const { promise, resolve } = Promise.withResolvers<boolean>();
      const pre = this.preInitialCapture.get(entry);
      if (pre !== undefined) {
        pre.enabled = enabled;
        pre.waiters.push(resolve);
      } else {
        this.preInitialCapture.set(entry, { enabled, waiters: [resolve] });
      }
      return promise;
    }
    if (
      registration.desiredArtifactCapture === enabled &&
      registration.ackedRev === registration.desiredRev &&
      registration.ackedOk &&
      registration.pending === null
    ) {
      return Promise.resolve(true);
    }
    registration.desiredArtifactCapture = enabled;
    registration.desiredRev++;
    const targetRev = registration.desiredRev;
    const { promise, resolve } = Promise.withResolvers<boolean>();
    registration.revWaiters.push({ targetRev, resolve });
    this.schedule(registration);
    return promise;
  }

  /**
   * Enable or disable `omp-ui_firefox` for one live session.
   * Refuses attachment while booting (no registration yet) rather than queuing an unowned grant.
   * Resolves `true` only once OMP acknowledges `set_host_tools` with `success: true`.
   */
  setFirefox(entry: RpcLiveEntry, enabled: boolean): Promise<boolean> {
    if (this.deps.current(entry.record.tabId) !== entry) {
      return Promise.resolve(false);
    }
    const registration = this.entries.get(entry);
    if (registration === undefined || !entry.hostToolsReady) {
      return Promise.resolve(false);
    }
    if (
      registration.desiredFirefox === enabled &&
      registration.ackedRev === registration.desiredRev &&
      registration.ackedOk &&
      registration.pending === null
    ) {
      return Promise.resolve(true);
    }
    registration.desiredFirefox = enabled;
    registration.desiredRev++;
    const targetRev = registration.desiredRev;
    const { promise, resolve } = Promise.withResolvers<boolean>();
    registration.revWaiters.push({ targetRev, resolve });
    this.schedule(registration);
    return promise;
  }

  /**
   * Set one scope's canvas tool level ("off" | "view" | "edit") for one live session.
   * Refuses while booting (no registration yet). Resolves `true` only once OMP acknowledges
   * `set_host_tools` with `success: true`.
   */
  setCanvas(entry: RpcLiveEntry, scope: CanvasScope, level: CanvasAccessLevel): Promise<boolean> {
    if (this.deps.current(entry.record.tabId) !== entry) {
      return Promise.resolve(false);
    }
    const registration = this.entries.get(entry);
    if (registration === undefined || !entry.hostToolsReady) {
      return Promise.resolve(false);
    }
    const desired = scope === "solo" ? "desiredSoloCanvas" : "desiredSharedCanvas";
    if (
      registration[desired] === level &&
      registration.ackedRev === registration.desiredRev &&
      registration.ackedOk &&
      registration.pending === null
    ) {
      return Promise.resolve(true);
    }
    registration[desired] = level;
    registration.desiredRev++;
    const targetRev = registration.desiredRev;
    const { promise, resolve } = Promise.withResolvers<boolean>();
    registration.revWaiters.push({ targetRev, resolve });
    this.schedule(registration);
    return promise;
  }

  observe(entry: RpcLiveEntry, frame: RpcFrame): void {
    const registration = this.entries.get(entry);
    const control = normalizeControlFrame(frame);
    if (registration === undefined || control?.kind !== "response") return;
    const pending = registration.pending;
    if (pending === null || pending.id !== control.id) return;
    clearTimeout(pending.timer);
    registration.pending = null;
    if (this.deps.current(entry.record.tabId) !== entry) {
      this.forget(entry);
      return;
    }
    const ok = control.success === true;
    registration.ackedRev = pending.rev;
    registration.ackedOk = ok;
    if (
      pending.epoch === registration.desiredEpoch &&
      pending.enabled === registration.desiredEnabled
    ) {
      entry.artifactHostToolsEpoch = pending.epoch;
      entry.artifactAuthoringError = ok
        ? null
        : typeof control.error === "string"
          ? control.error
          : "OMP rejected host tool registration";
      if (!ok) this.deps.error(entry.record.tabId, entry.artifactAuthoringError!);
    } else if (!ok) {
      const msg =
        typeof control.error === "string" ? control.error : "OMP rejected host tool registration";
      this.deps.error(entry.record.tabId, msg);
    }
    this.settleRevWaiters(registration, pending.rev, ok);
    if (
      entry.artifactHostToolsEpoch === registration.desiredEpoch &&
      registration.ackedRev === registration.desiredRev
    ) {
      this.settleArtifactWaiters(registration);
    }
    this.schedule(registration);
  }

  private command(registration: Registration): object {
    const { entry } = registration;
    const options: HostToolOptions = {
      ...entry.hostToolOptions!,
      artifacts: registration.desiredEnabled,
      artifactCapture: registration.desiredArtifactCapture,
      swarmRole: registration.desiredSwarmRole,
      planReviewRole: registration.desiredPlanReviewRole,
    };
    if (registration.desiredFirefox) options.firefox = true;
    else delete options.firefox;
    if (registration.desiredSoloCanvas !== "off") options.soloCanvas = registration.desiredSoloCanvas;
    else delete options.soloCanvas;
    if (registration.desiredSharedCanvas !== "off") options.sharedCanvas = registration.desiredSharedCanvas;
    else delete options.sharedCanvas;
    entry.hostToolOptions = options;
    entry.artifactAuthoringError = options.artifacts
      ? "Artifact tool registration is pending"
      : null;
    const id = `omp-ui-host-tools-${randomUUID()}`;
    const pending: PendingCommand = {
      id,
      epoch: registration.desiredEpoch,
      rev: registration.desiredRev,
      enabled: options.artifacts,
      artifactCapture: registration.desiredArtifactCapture,
      firefox: registration.desiredFirefox,
      soloCanvas: registration.desiredSoloCanvas,
      sharedCanvas: registration.desiredSharedCanvas,
      swarmRole: registration.desiredSwarmRole,
      planReviewRole: registration.desiredPlanReviewRole,
      timer: setTimeout(() => {
        if (registration.pending !== pending) return;
        registration.pending = null;
        if (this.deps.current(entry.record.tabId) !== entry) {
          this.forget(entry);
          return;
        }
        registration.ackedRev = pending.rev;
        registration.ackedOk = false;
        if (pending.epoch === registration.desiredEpoch) {
          entry.artifactHostToolsEpoch = pending.epoch;
          entry.artifactAuthoringError =
            "OMP host tool registration timed out after 30 seconds";
          this.deps.error(entry.record.tabId, entry.artifactAuthoringError);
          this.settleArtifactWaiters(registration);
        } else {
          this.deps.error(
            entry.record.tabId,
            "OMP host tool registration timed out after 30 seconds",
          );
        }
        this.settleRevWaiters(registration, pending.rev, false);
        this.schedule(registration);
      }, 30_000),
    };
    pending.timer.unref?.();
    registration.pending = pending;
    return setHostToolsCommand(options, id);
  }

  private schedule(registration: Registration): void {
    if (
      registration.queued ||
      registration.pending !== null ||
      !registration.entry.hostToolsReady
    ) {
      return;
    }
    const { entry } = registration;
    if (
      entry.artifactHostToolsEpoch === registration.desiredEpoch &&
      registration.ackedRev === registration.desiredRev
    ) {
      this.settleArtifactWaiters(registration);
      this.settleRevWaiters(registration, registration.ackedRev, registration.ackedOk);
      return;
    }
    registration.queued = true;
    queueMicrotask(() => {
      registration.queued = false;
      if (this.entries.get(entry) !== registration || registration.pending !== null) return;
      if (this.deps.current(entry.record.tabId) !== entry || entry.rpc === null) {
        this.forget(entry);
        return;
      }
      // Read current artifact desire after coalescing flips in this turn while keeping desiredSwarmRole intact.
      registration.desiredEnabled = this.deps.enabled();
      try {
        entry.rpc.send(this.command(registration));
      } catch (error) {
        this.cancelPending(registration);
        registration.ackedRev = registration.desiredRev;
        registration.ackedOk = false;
        entry.artifactHostToolsEpoch = registration.desiredEpoch;
        entry.artifactAuthoringError = String(error);
        this.deps.error(entry.record.tabId, entry.artifactAuthoringError);
        this.settleArtifactWaiters(registration);
        this.settleRevWaiters(registration, registration.desiredRev, false);
      }
    });
  }

  private cancelPending(registration: Registration): void {
    if (registration.pending !== null) clearTimeout(registration.pending.timer);
    registration.pending = null;
  }

  private settleArtifactWaiters(registration: Registration): void {
    for (const resolve of registration.waiters.splice(0)) resolve();
  }

  private settleRevWaiters(registration: Registration, upToRev: number, ok: boolean): void {
    const remaining: RevWaiter[] = [];
    for (const waiter of registration.revWaiters) {
      if (waiter.targetRev <= upToRev) {
        waiter.resolve(ok);
      } else {
        remaining.push(waiter);
      }
    }
    registration.revWaiters = remaining;
  }

  forget(entry: RpcLiveEntry): void {
    const preSwarm = this.preInitialSwarm.get(entry);
    if (preSwarm !== undefined) {
      this.preInitialSwarm.delete(entry);
      for (const resolve of preSwarm.waiters) resolve(false);
    }
    const prePlanReview = this.preInitialPlanReview.get(entry);
    if (prePlanReview !== undefined) {
      this.preInitialPlanReview.delete(entry);
      for (const resolve of prePlanReview.waiters) resolve(false);
    }
    const preCapture = this.preInitialCapture.get(entry);
    if (preCapture !== undefined) {
      this.preInitialCapture.delete(entry);
      for (const resolve of preCapture.waiters) resolve(false);
    }
    const registration = this.entries.get(entry);
    if (registration === undefined) return;
    if (registration.pending !== null) clearTimeout(registration.pending.timer);
    this.entries.delete(entry);
    this.settleArtifactWaiters(registration);
    for (const waiter of registration.revWaiters.splice(0)) waiter.resolve(false);
  }

  close(): void {
    for (const entry of [...this.preInitialSwarm.keys()]) this.forget(entry);
    for (const entry of [...this.preInitialPlanReview.keys()]) this.forget(entry);
    for (const entry of [...this.preInitialCapture.keys()]) this.forget(entry);
    for (const entry of [...this.entries.keys()]) this.forget(entry);
  }
}
