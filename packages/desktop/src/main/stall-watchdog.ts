import {
  CH,
  isNonTerminalAgentEnd,
  modelStreamCheckpointLabel,
  type Registry,
  type RpcFrame,
} from "@omp-ui/core";
import type { FrameObserver } from "./frame-observer";
import type { LiveEntry, RpcLiveEntry } from "./live-entry";
import type { TurnTracker } from "./turns";

/**
 * Stream-stall watchdog sweep cadence (issue #248).
 */
const STALL_WATCH_TICK_MS = 15_000;

/**
 * One tab's model-stream silence, open-tool, and abort bookkeeping — moved
 * off the LiveEntry bag (issue #297).
 */
interface StallRecord {
  /** Start of the currently eligible model-stream silence interval. */
  silenceSince: number | null;
  /**
   * True while the open run sits in a loop pause (non-terminal `agent_end`,
   * issue #1192): the model owes no stream — only a continuation, queued
   * input, or background work will produce frames — so silence here is by
   * design and must never read as a dead stream.
   */
  paused: boolean;
  /** Open local tool executions; the silence clock is suspended while > 0. */
  openToolCount: number;
  /** Label of the last model-stream checkpoint, for the abort notice. */
  checkpointLabel: string | null;
  /** Turns this live process has had aborted as stalled; appears in the notice. */
  abortCount: number;
}

export interface StallWatchdogDeps {
  registry: Registry;
  send: (channel: string, ...args: unknown[]) => void;
  broadcast: () => Promise<void>;
  turns: TurnTracker;
  getLive: (tabId: string) => LiveEntry | undefined;
  liveEntries: () => Iterable<[string, LiveEntry]>;
  awaitingHumanAnswer: (tabId: string) => boolean;
  onStallAbort?: (tabId: string) => void;
}

/**
 * Aborts a turn whose model stream has gone silently dead (issue #248).
 * Acts as an app-side abort ceiling when a turn produces no model-stream
 * activity within the configured window, including when omp's own provider
 * stream idle timeout is disabled or longer.
 */
export class StallWatchdog implements FrameObserver {
  /**
   * Tabs whose current live process had a turn aborted as stalled; sidebar
   * badge state. Lasts until the next turn starts (issue #255), a respawn,
   * or exit.
   */
  private readonly stalledTabs = new Set<string>();
  private readonly userPausedTabs = new Set<string>();
  private readonly records = new Map<string, StallRecord>();
  /** One sweeping interval for all live tabs; arms lazily, unref'd. */
  private interval: NodeJS.Timeout | undefined;

  constructor(private readonly deps: StallWatchdogDeps) {}

  /** Whether the stall watchdog has aborted a turn on this live process. */
  isStreamStalled(tabId: string): boolean {
    return this.stalledTabs.has(tabId);
  }

  /** Whether the user has paused this tab's agent (#2029). */
  isUserPaused(tabId: string): boolean {
    return this.userPausedTabs.has(tabId);
  }

  /**
   * Hold or release the stall watchdog for a user-paused tab (#2029).
   * Separate from loop-pause (`rec.paused`) so `agent_start` never clears it
   * and tools, human answers, and terminal events keep accounting while held.
   * On release, rebase the silence clock only for a still-eligible open turn.
   */
  setUserPaused(tabId: string, paused: boolean): void {
    if (paused) {
      this.userPausedTabs.add(tabId);
      return;
    }
    if (!this.userPausedTabs.delete(tabId)) return;
    const entry = this.deps.getLive(tabId);
    if (entry?.kind !== "rpc-ui") return;
    if (!this.deps.turns.isRunning(tabId)) return;
    if (this.deps.awaitingHumanAnswer(tabId)) return;
    const rec = this.records.get(tabId);
    if (rec === undefined || rec.openToolCount > 0 || rec.paused || rec.silenceSince === null) return;
    rec.silenceSince = Date.now();
  }

  onFrame(tabId: string, frame: RpcFrame): void {
    if (typeof frame !== "object" || frame === null) return;
    if (frame.type === "agent_start") {
      // Arm the sweep on the first turn (issue #248); the badge is a
      // call-to-action ("prompt to continue") and a new turn is that
      // continuation, whoever sent it (issue #255).
      this.ensureWatch();
      if (this.stalledTabs.delete(tabId)) void this.deps.broadcast();
    }
    this.observeActivity(tabId, frame);
  }

  onExit(tabId: string): void {
    this.clear(tabId);
  }

  dispose(tabId: string): void {
    this.clear(tabId);
  }

  private clear(tabId: string): void {
    this.records.delete(tabId);
    this.stalledTabs.delete(tabId);
    this.userPausedTabs.delete(tabId);
  }

  /** For killAll: clear the sweep interval and every badge. */
  disposeAll(): void {
    if (this.interval !== undefined) {
      clearInterval(this.interval);
      this.interval = undefined;
    }
    this.records.clear();
    this.stalledTabs.clear();
    this.userPausedTabs.clear();
  }

  private ensureWatch(): void {
    if (this.interval !== undefined) return;
    this.interval = setInterval(() => this.checkStalls(), STALL_WATCH_TICK_MS);
    if (typeof this.interval.unref === "function") this.interval.unref();
  }

  private checkStalls(): void {
    const thresholdSeconds = this.deps.registry.getSetting("streamStallAbortSeconds");
    if (thresholdSeconds <= 0) return;
    for (const [tabId, entry] of this.deps.liveEntries()) {
      if (entry.kind !== "rpc-ui") continue;
      if (!this.deps.turns.isRunning(tabId)) continue;
      if (this.deps.awaitingHumanAnswer(tabId)) continue;
      if (this.userPausedTabs.has(tabId)) continue;
      // A running local tool is legitimately quiet on the provider stream —
      // a build, a test suite, a hub wait. While one is open the model owes
      // nothing, however long it runs (issue #253). A loop pause of an open
      // run is the same by wire contract (issue #1192): aborting there would
      // kill a run omp explicitly said goes on.
      const rec = this.records.get(tabId);
      if (rec === undefined || rec.openToolCount > 0 || rec.paused) continue;
      const silenceSince = rec.silenceSince;
      if (silenceSince === null) continue;
      const now = Date.now();
      const quietMs = now - silenceSince;
      if (quietMs < thresholdSeconds * 1_000) continue;
      this.abortStalledTurn(tabId, entry, rec, quietMs, thresholdSeconds);
    }
  }

  private abortStalledTurn(
    tabId: string,
    entry: RpcLiveEntry,
    rec: StallRecord,
    quietMs: number,
    thresholdSeconds: number,
  ): void {
    const rpc = entry.rpc;
    if (rpc === null) return;
    // First fire wins: the notice quotes the silence observed at abort time.
    // Resetting the clock now is also what stops a refused abort from
    // re-firing every tick.
    rec.silenceSince = null;
    rec.abortCount += 1;
    this.stalledTabs.add(tabId);
    rpc.send({ type: "abort" });
    this.deps.onStallAbort?.(tabId);
    const minutes = Math.floor(thresholdSeconds / 60);
    const since = rec.checkpointLabel ?? "unknown";
    this.deps.send(CH.onRpcFrame, tabId, {
      type: "omp_ui_notice",
      level: "warn",
      source: "omp-ui",
      // Machine-readable: the renderer feeds this abort into stall
      // auto-continue (issue #254) — the turn end it produces reads
      // "aborted", which isStreamStallEnd can never classify.
      reason: "stall-abort",
      message:
        `omp-ui aborted a stalled turn #${rec.abortCount} — no model-stream activity ` +
        `for ${Math.round(quietMs / 1_000)}s (last: ${since}; window ${minutes}m). ` +
        `Some providers and gateways buffer large tool calls or quiet reasoning without streaming deltas. ` +
        `Stall auto-continue resumes the turn if enabled; any prompt also continues it. ` +
        `Tune or disable under Settings → General → Stream-stall watchdog.`,
    });
    void this.deps.broadcast();
  }

  private observeActivity(tabId: string, frame: RpcFrame): void {
    const rec = this.recordFor(tabId);
    const type = frame.type;
    switch (type) {
      // No tool execution or eligible silence interval survives a lifecycle
      // boundary. Public agent_end is authoritative idle, and agent_start
      // waits for the first model-stream checkpoint to start a fresh clock.
      // A non-terminal end is a loop pause of an open run (issue #1192): the
      // stream is quiet by contract, so the clock stays down until the wake's
      // agent_start re-arms it.
      case "agent_start":
        rec.openToolCount = 0;
        rec.silenceSince = null;
        rec.checkpointLabel = null;
        rec.paused = false;
        return;
      case "agent_end":
        rec.openToolCount = 0;
        rec.silenceSince = null;
        rec.checkpointLabel = null;
        rec.paused = isNonTerminalAgentEnd(frame);
        return;
      case "tool_execution_start":
        rec.openToolCount++;
        return;
      case "tool_execution_update":
        // A lost start frame must not leave the clock running against a
        // live tool; an update proves one is open.
        if (rec.openToolCount === 0) rec.openToolCount = 1;
        return;
      case "tool_execution_end":
        // Ghost ends (no matching start) exist; the transcript reducer
        // tolerates them too. Never let one underflow or rebase.
        if (rec.openToolCount === 0) return;
        rec.openToolCount--;
        if (rec.openToolCount === 0) {
          // The next model request starts here: give it a full window,
          // exactly like the "human answer received" rebase in rpcSend.
          rec.silenceSince = Date.now();
          rec.checkpointLabel = "tool execution finished";
        }
        return;
      // omp is legitimately quiet during compaction and retry backoff.
      // Rebase — never suspend: a wedged compaction/retried stream is a
      // real stall and must still trip the watchdog one window later.
      case "auto_compaction_start":
        rec.silenceSince = Date.now();
        rec.checkpointLabel = "compaction started";
        return;
      case "auto_compaction_end":
        rec.silenceSince = Date.now();
        rec.checkpointLabel = "compaction finished";
        return;
      case "auto_retry_start":
        rec.silenceSince = Date.now();
        rec.checkpointLabel = "retry scheduled";
        return;
      case "auto_retry_end":
        rec.silenceSince = Date.now();
        rec.checkpointLabel = "retry settled";
        return;
      // The run parked for advisor review is quiet on purpose (omp 19.4.10):
      // a `strict` reviewer blocks the boundary with no wall-clock cap, so
      // the model stream owes nothing for as long as the review runs — like
      // the loop pause of issue #1192, silence here is by contract. Suspend
      // (null clock), never rebase: rebasing would impose one window on a
      // wait upstream deliberately left uncapped. The end's rebase gives
      // whatever request follows a full fresh window.
      case "advisor_catchup_start":
        rec.silenceSince = null;
        rec.checkpointLabel = "advisor review started";
        return;
      case "advisor_catchup_end":
        rec.silenceSince = Date.now();
        rec.checkpointLabel = "advisor review finished";
        return;
    }
    const label = modelStreamCheckpointLabel(frame);
    if (label !== null) {
      rec.silenceSince = Date.now();
      rec.checkpointLabel = label;
    }
  }

  private recordFor(tabId: string): StallRecord {
    let rec = this.records.get(tabId);
    if (rec === undefined) {
      rec = { silenceSince: null, paused: false, openToolCount: 0, checkpointLabel: null, abortCount: 0 };
      this.records.set(tabId, rec);
    }
    return rec;
  }

  /**
   * A human answer unblocked a running turn: the model owes a fresh silence
   * window from here (the rebase rpcSend used to apply inline).
   */
  humanAnswered(tabId: string): void {
    const entry = this.deps.getLive(tabId);
    if (entry?.kind !== "rpc-ui") return;
    if (!this.deps.turns.isRunning(tabId)) return;
    const rec = this.recordFor(tabId);
    rec.silenceSince = Date.now();
    rec.checkpointLabel = "human answer received";
  }
}
