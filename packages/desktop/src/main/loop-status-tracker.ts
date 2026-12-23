import { loopStateFromFrame, loopWorkLive, type LoopState, type RpcFrame } from "@omp-ui/core";
import type { FrameObserver } from "./frame-observer";

export interface LoopStatusTrackerDeps {
  /** Notifies main's state broadcast so every client's summary stays current. */
  broadcast: () => Promise<void>;
}

/**
 * Mirrors omp's `/loop` state per live tab from `get_state` and `loop_updated`
 * (omp 19.8.7, issue #1872), plus the hibernation veto while a loop is running
 * or waiting for its next iteration.
 */
export class LoopStatusTracker implements FrameObserver {
  private readonly states = new Map<string, LoopState | null>();

  constructor(private readonly deps: LoopStatusTrackerDeps) {}

  state(tabId: string): LoopState | null | undefined {
    return this.states.get(tabId);
  }

  preventsHibernation(tabId: string): boolean {
    return loopWorkLive(this.states.get(tabId) ?? null);
  }

  onFrame(tabId: string, frame: RpcFrame): void {
    const next = loopStateFromFrame(frame);
    if (next === undefined) return;
    const prev = this.states.get(tabId);
    if (prev !== undefined && JSON.stringify(prev) === JSON.stringify(next)) return;
    this.states.set(tabId, next);
    void this.deps.broadcast();
  }

  onExit(tabId: string): void {
    if (this.states.delete(tabId)) void this.deps.broadcast();
  }

  dispose(tabId: string): void {
    this.onExit(tabId);
  }
}
