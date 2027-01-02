import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type { Registry, RpcFrame } from "@omp-ui/core";
import type { LiveEntry } from "./live-entry";
import { StallWatchdog, type StallWatchdogDeps } from "./stall-watchdog";
import { TurnTracker } from "./turns";

const TAB = "tab-1";
const THRESHOLD_S = 60;
const THRESHOLD_MS = THRESHOLD_S * 1_000;
const TICK_MS = 15_000;

interface Harness {
  watchdog: StallWatchdog;
  rpcSend: Mock<(cmd: Record<string, unknown>) => void>;
  turns: TurnTracker;
  setAwaitingHumanAnswer: (v: boolean) => void;
}

function harness(): Harness {
  const rpcSend = vi.fn<(cmd: Record<string, unknown>) => void>();
  const turns = new TurnTracker();
  let awaiting = false;
  const entry = {
    kind: "rpc-ui",
    rpc: { send: rpcSend },
  } as unknown as LiveEntry;
  const registry = {
    getSetting: (key: string): number => (key === "streamStallAbortSeconds" ? THRESHOLD_S : 0),
  } as unknown as Registry;
  const deps: StallWatchdogDeps = {
    registry,
    send: () => {},
    broadcast: async () => {},
    turns,
    getLive: (tabId) => (tabId === TAB ? entry : undefined),
    liveEntries: () => [[TAB, entry]],
    awaitingHumanAnswer: () => awaiting,
  };
  return {
    watchdog: new StallWatchdog(deps),
    rpcSend,
    turns,
    setAwaitingHumanAnswer: (v: boolean) => {
      awaiting = v;
    },
  };
}

function startTurnWithCheckpoint(h: Harness): void {
  h.turns.start(TAB);
  h.watchdog.onFrame(TAB, { type: "agent_start" } as RpcFrame);
  h.watchdog.onFrame(TAB, { type: "turn_start" } as RpcFrame);
}

describe("StallWatchdog user pause (#2029)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-29T12:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("holds the sweep while user-paused and resets the silence baseline on release for an eligible open turn", () => {
    const h = harness();
    startTurnWithCheckpoint(h);

    h.watchdog.setUserPaused(TAB, true);
    expect(h.watchdog.isUserPaused(TAB)).toBe(true);

    // Advance well past the stall threshold while user-paused: must not abort.
    vi.advanceTimersByTime(THRESHOLD_MS * 3);
    expect(h.rpcSend).not.toHaveBeenCalled();
    expect(h.watchdog.isStreamStalled(TAB)).toBe(false);

    // Release user pause: silence baseline resets to now, so a full window is granted.
    h.watchdog.setUserPaused(TAB, false);
    expect(h.watchdog.isUserPaused(TAB)).toBe(false);

    vi.advanceTimersByTime(THRESHOLD_MS - TICK_MS);
    expect(h.rpcSend).not.toHaveBeenCalled();

    // Once the fresh window elapses, the watchdog aborts.
    vi.advanceTimersByTime(TICK_MS);
    expect(h.rpcSend).toHaveBeenCalledWith({ type: "abort" });
    expect(h.watchdog.isStreamStalled(TAB)).toBe(true);
    h.watchdog.disposeAll();
  });

  it("does not let agent_start clear user pause (unlike loop pause)", () => {
    const h = harness();
    h.turns.start(TAB);
    h.watchdog.onFrame(TAB, { type: "agent_start" } as RpcFrame);
    // Non-terminal agent_end enters loop pause; user pause is independent.
    h.watchdog.onFrame(TAB, { type: "agent_end", keepAlive: true } as unknown as RpcFrame);
    h.watchdog.setUserPaused(TAB, true);

    // Next agent_start clears loop pause, but user pause must remain active.
    h.watchdog.onFrame(TAB, { type: "agent_start" } as RpcFrame);
    h.watchdog.onFrame(TAB, { type: "turn_start" } as RpcFrame);
    expect(h.watchdog.isUserPaused(TAB)).toBe(true);

    vi.advanceTimersByTime(THRESHOLD_MS * 2);
    expect(h.rpcSend).not.toHaveBeenCalled();
    h.watchdog.disposeAll();
  });

  it("continues accounting for tools and terminal agent_end while user-paused, and does not arm silence on release if ineligible", () => {
    const h = harness();
    startTurnWithCheckpoint(h);
    h.watchdog.setUserPaused(TAB, true);

    // A tool opens while paused; releasing user pause while the tool is still open
    // must keep the clock suspended until tool_execution_end.
    h.watchdog.onFrame(TAB, { type: "tool_execution_start" } as RpcFrame);
    h.watchdog.setUserPaused(TAB, false);

    vi.advanceTimersByTime(THRESHOLD_MS * 2);
    expect(h.rpcSend).not.toHaveBeenCalled();

    // Tool finishes: now the silence clock starts and will abort after one window.
    h.watchdog.onFrame(TAB, { type: "tool_execution_end" } as RpcFrame);
    vi.advanceTimersByTime(THRESHOLD_MS - TICK_MS);
    expect(h.rpcSend).not.toHaveBeenCalled();

    // Pause again and receive terminal agent_end while paused.
    h.watchdog.setUserPaused(TAB, true);
    h.turns.end(TAB);
    h.watchdog.onFrame(TAB, { type: "agent_end" } as RpcFrame);
    h.watchdog.setUserPaused(TAB, false);

    vi.advanceTimersByTime(THRESHOLD_MS * 2);
    expect(h.rpcSend).not.toHaveBeenCalled();
    h.watchdog.disposeAll();
  });

  it("does not arm a silence clock on release when awaiting human answer or before first checkpoint", () => {
    const h = harness();
    h.turns.start(TAB);
    h.watchdog.onFrame(TAB, { type: "agent_start" } as RpcFrame);
    h.watchdog.setUserPaused(TAB, true);
    // Release before any model-stream checkpoint (silenceSince is null).
    h.watchdog.setUserPaused(TAB, false);

    vi.advanceTimersByTime(THRESHOLD_MS * 2);
    expect(h.rpcSend).not.toHaveBeenCalled();
    h.watchdog.disposeAll();
  });

  it("clears user pause on dispose and onExit", () => {
    const h = harness();
    h.watchdog.setUserPaused(TAB, true);
    expect(h.watchdog.isUserPaused(TAB)).toBe(true);

    h.watchdog.dispose(TAB);
    expect(h.watchdog.isUserPaused(TAB)).toBe(false);

    h.watchdog.setUserPaused(TAB, true);
    h.watchdog.onExit(TAB);
    expect(h.watchdog.isUserPaused(TAB)).toBe(false);
    h.watchdog.disposeAll();
  });
});
