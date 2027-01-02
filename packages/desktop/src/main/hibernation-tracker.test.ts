import { describe, expect, it, vi, type Mock } from "vitest";
import type { Registry, RpcFrame } from "@omp-ui/core";
import { HibernationTracker, type HibernationTrackerDeps } from "./hibernation-tracker";
import type { Attention } from "./desktop-notifier";
import type { LiveEntry } from "./live-entry";
import { TurnTracker } from "./turns";

const TAB = "tab-1";
/** hibernateIdleMinutes in the stub registry (matches the shipped default). */
const WINDOW = 30 * 60_000;

interface Harness {
  tracker: HibernationTracker;
  rpcSend: Mock<(cmd: Record<string, unknown>) => void>;
  hibernate: Mock<(tabId: string, entry: LiveEntry) => Promise<boolean>>;
  turns: TurnTracker;
  attention: Attention & {
    turnStarted: Mock<(tabId: string) => void>;
    turnEnded: Mock<(tabId: string) => void>;
  };
}

/**
 * Regression net for issue #910, driven through the tracker's own deps:
 * the probe's fallback timer is owned by the tab record and an early
 * correlated response must clear it synchronously, leaving exactly one
 * pending handle — the re-armed idle window.
 */
interface SessionStub {
  tabId: string;
  projectCwd: string;
  launchedAt: string;
  cachedModified: string | null;
  chat?: boolean;
  routine?: { id: string; name: string } | null;
  snoozed?: boolean;
  heldPrompt?: { sendAtMs: number | null; sentAtMs: number | null } | null;
}

function harness(opts: {
  sessions?: SessionStub[];
  liveTabs?: string[];
  hibernateIdleMinutes?: number;
  isViewed?: (tabId: string) => boolean;
  hibernateImpl?: (tabId: string, entry: LiveEntry, intent?: "settle" | "park") => Promise<boolean>;
} = {}): Harness {
  const rpcSend = vi.fn<(cmd: Record<string, unknown>) => void>();
  // A parked verdict must never reach the reap; calling it fails the test.
  const hibernate = vi.fn<(tabId: string, entry: LiveEntry, intent?: "settle" | "park") => Promise<boolean>>(
    opts.hibernateImpl ??
      (async () => {
        throw new Error("hibernate must not be called on a parked verdict");
      }),
  );
  const turns = new TurnTracker();
  const attention = {
    turnStarted: vi.fn<(tabId: string) => void>(),
    turnEnded: vi.fn<(tabId: string) => void>(),
    planProposed: vi.fn<(tabId: string, planTitle: string) => void>(),
    planSettled: vi.fn<(tabId: string) => void>(),
    projectRequested: vi.fn<(tabId: string) => void>(),
    projectRequestSettled: vi.fn<(tabId: string) => void>(),
    grantRaiseRequested: vi.fn<(tabId: string) => void>(),
    grantRaiseSettled: vi.fn<(tabId: string) => void>(),
    secretRequested: vi.fn<(tabId: string) => void>(),
    secretRequestSettled: vi.fn<(tabId: string) => void>(),
    viewedChanged: vi.fn<(tabId: string) => void>(),
    sessionExit: vi.fn<(tabId: string) => void>(),
  };
  const entry = {
    kind: "rpc-ui",
    rpc: { send: rpcSend },
  } as unknown as LiveEntry;
  const liveSet = new Set(opts.liveTabs ?? [TAB]);
  const sessions = (
    opts.sessions ?? [
      {
        tabId: "tab-newer",
        projectCwd: "/proj",
        launchedAt: "2026-07-29T09:00:00.000Z",
        cachedModified: "2026-07-29T12:00:00.000Z",
      },
      {
        tabId: TAB,
        projectCwd: "/proj",
        launchedAt: "2026-07-29T10:00:00.000Z",
        cachedModified: null,
      },
    ]
  ).map((s) => ({ chat: false, routine: null, snoozed: false, heldPrompt: null, ...s }));
  const registry = {
    getSetting: (key: string): number => (key === "hibernateIdleMinutes" ? (opts.hibernateIdleMinutes ?? 30) : 0),
    sessions,
  } as unknown as Registry;
  const deps: HibernationTrackerDeps = {
    registry,
    send: () => {},
    broadcast: async () => {},
    turns,
    getLive: (tabId) => (liveSet.has(tabId) ? entry : undefined),
    awaitingHumanAnswer: () => false,
    isViewed: opts.isViewed ?? (() => false),
    preventsHibernation: () => false,
    hibernate,
    runSerialized: (_tabId, work) => work(),
    attention,
  };
  return { tracker: new HibernationTracker(deps), rpcSend, hibernate, turns, attention };
}

/** The id of the get_state probe currently in flight, per the fake rpc. */
function lastProbeId(rpcSend: Harness["rpcSend"]): string {
  for (let i = rpcSend.mock.calls.length - 1; i >= 0; i -= 1) {
    const cmd = rpcSend.mock.calls[i]?.[0];
    if (cmd !== null && typeof cmd === "object" && "type" in cmd && "id" in cmd) {
      if (cmd.type === "get_state") return cmd.id as string;
    }
  }
  throw new Error("no get_state probe was sent");
}

describe("HibernationTracker timer lifecycle (issue #910)", () => {
  it("the early probe answer clears the 5 s fallback and leaves only the re-armed window", async () => {
    // Pinned fake set (#910): the assertions count EVERY pending fake timer,
    // so only setTimeout/clearTimeout/Date are taken over — no collaborator's
    // immediate or interval can pollute the census.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const { tracker, rpcSend, hibernate } = harness();

      // The first frame arms the idle window; nothing else is pending.
      tracker.onFrame(TAB, { type: "agent_end" } as RpcFrame);
      expect(vi.getTimerCount()).toBe(1);

      // Window elapsed: the pre-kill probe goes out and arms its 5 s
      // fallback; the fired window timer is gone.
      await vi.advanceTimersByTimeAsync(WINDOW);
      expect(rpcSend).toHaveBeenCalledTimes(1);
      expect(rpcSend).toHaveBeenCalledWith({ type: "get_state", id: expect.any(String) });
      expect(vi.getTimerCount()).toBe(1);
      const probeId = lastProbeId(rpcSend);

      // The correlated answer (parked work → "rearm" verdict) settles the
      // probe: the fallback clears synchronously, and the drained attempt
      // re-arms exactly one window.
      tracker.onFrame(TAB, {
        type: "response",
        id: probeId,
        command: "get_state",
        success: true,
        data: { queuedMessageCount: 1, isStreaming: false, hasPendingAsyncWork: false },
      } as RpcFrame);
      await vi.advanceTimersByTimeAsync(0);
      expect(vi.getTimerCount()).toBe(1);
      expect(hibernate).not.toHaveBeenCalled();

      // The re-armed window elapses: a fresh probe, still no reap.
      await vi.advanceTimersByTimeAsync(WINDOW);
      expect(rpcSend).toHaveBeenCalledTimes(2);
      expect(rpcSend.mock.calls[1]![0]).toMatchObject({ type: "get_state" });
      expect(hibernate).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("HibernationTracker loop pauses (issue #1192)", () => {
  // The wire contract: an `agent_end` with `isTerminal: false` is a loop
  // pause inside an open run — a continuation, queued input, or background
  // work resumes it. Hibernation must treat the session as mid-turn: no
  // idle clock may reach the reap, and no "finished" attention lands.
  it("a non-terminal end keeps the turn latched and raises no attention", () => {
    const { tracker, turns, attention } = harness();
    tracker.onFrame(TAB, { type: "agent_start" } as RpcFrame);
    expect(turns.isRunning(TAB)).toBe(true);

    tracker.onFrame(TAB, { type: "agent_end", isTerminal: false } as RpcFrame);
    // The run spans the pause: the latch the idle guard reads stays set.
    expect(turns.isRunning(TAB)).toBe(true);
    // Only the terminal end announces completion (the #154 rule, unchanged).
    expect(attention.turnEnded).not.toHaveBeenCalled();

    tracker.onFrame(TAB, { type: "agent_end", isTerminal: true } as RpcFrame);
    expect(turns.isRunning(TAB)).toBe(false);
    expect(attention.turnEnded).toHaveBeenCalledWith(TAB);
  });

  it("a legacy end without the flag still ends the run and releases the latch", () => {
    const { tracker, turns, attention } = harness();
    tracker.onFrame(TAB, { type: "agent_start" } as RpcFrame);
    tracker.onFrame(TAB, { type: "agent_end" } as RpcFrame);
    expect(turns.isRunning(TAB)).toBe(false);
    expect(attention.turnEnded).toHaveBeenCalledWith(TAB);
  });

  it("a pause with awaitingAsyncWork publishes the waiting level and the wake clears it", () => {
    const { tracker, turns } = harness();
    tracker.onFrame(TAB, { type: "agent_start" } as RpcFrame);
    tracker.onFrame(TAB, {
      type: "agent_end",
      isTerminal: false,
      awaitingAsyncWork: true,
    } as RpcFrame);
    expect(turns.isAwaitingAsyncWork(TAB)).toBe(true);

    // The wake's start ends the wait; the terminal end releases the run.
    tracker.onFrame(TAB, { type: "agent_start" } as RpcFrame);
    expect(turns.isAwaitingAsyncWork(TAB)).toBe(false);
    expect(turns.isRunning(TAB)).toBe(true);
  });

  it("the idle window never reaps a session paused mid-run", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const { tracker, turns, hibernate } = harness();
      tracker.onFrame(TAB, { type: "agent_start" } as RpcFrame);
      tracker.onFrame(TAB, {
        type: "agent_end",
        isTerminal: false,
        awaitingAsyncWork: true,
      } as RpcFrame);
      // The pause's frame re-arms the idle window, but the mid-turn guard in
      // hibernable() holds even after the window elapses: no probe, no reap.
      await vi.advanceTimersByTimeAsync(WINDOW * 2);
      expect(turns.isRunning(TAB)).toBe(true);
      expect(hibernate).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("HibernationTracker routine warmth exclusion (U10, #1253, ADR-0100)", () => {
  const ROUTINE = { id: "abcdefghijklmnopqrstuv", name: "Morning brief" };

  it("a fresher routine run neither wins the last-active warmth slot nor steals it from a coding session", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const { tracker, rpcSend, hibernate } = harness({
        liveTabs: ["coding-tab", "routine-tab"],
        hibernateImpl: async () => true,
        sessions: [
          {
            tabId: "coding-tab",
            projectCwd: "/proj",
            launchedAt: "2026-11-22T08:00:00.000Z",
            cachedModified: "2026-11-22T08:05:00.000Z",
            routine: null,
          },
          {
            tabId: "routine-tab",
            projectCwd: "/proj",
            launchedAt: "2026-11-22T09:00:00.000Z",
            cachedModified: "2026-11-22T09:05:00.000Z",
            routine: ROUTINE,
          },
        ],
      });

      tracker.onFrame("coding-tab", { type: "agent_end" } as RpcFrame);
      tracker.onFrame("routine-tab", { type: "agent_end" } as RpcFrame);

      // Idle window elapses: only the routine tab is probed/reaped; the coding
      // session retains its last-active warmth exemption despite the newer routine run.
      await vi.advanceTimersByTimeAsync(WINDOW);
      expect(rpcSend).toHaveBeenCalledTimes(1);
      const probeId = lastProbeId(rpcSend);

      tracker.onFrame("routine-tab", {
        type: "response",
        id: probeId,
        command: "get_state",
        success: true,
        data: { queuedMessageCount: 0, isStreaming: false, hasPendingAsyncWork: false },
      } as RpcFrame);
      await vi.advanceTimersByTimeAsync(0);

      expect(hibernate).toHaveBeenCalledTimes(1);
      expect(hibernate).toHaveBeenCalledWith("routine-tab", expect.anything(), "settle");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("HibernationTracker snooze-park (issue #1323)", () => {
  it("parks an idle snoozed session immediately even with hibernateIdleMinutes=0, last-active, and viewed", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const { tracker, rpcSend, hibernate } = harness({
        hibernateIdleMinutes: 0,
        isViewed: () => true,
        hibernateImpl: async () => true,
        sessions: [
          {
            tabId: TAB,
            projectCwd: "/proj",
            launchedAt: "2026-11-24T10:00:00.000Z",
            cachedModified: "2026-11-24T10:05:00.000Z",
            snoozed: true,
          },
        ],
      });
      // Arm the tracker so the session is past boot.
      tracker.onFrame(TAB, { type: "agent_end" } as RpcFrame);
      await vi.advanceTimersByTimeAsync(0);
      // Clear any probe triggered by agent_end so we verify requestSnoozePark directly.
      rpcSend.mockClear();
      hibernate.mockClear();

      tracker.requestSnoozePark(TAB);
      expect(rpcSend).toHaveBeenCalledTimes(1);
      const probeId = lastProbeId(rpcSend);
      tracker.onFrame(TAB, {
        type: "response",
        id: probeId,
        command: "get_state",
        success: true,
        data: { queuedMessageCount: 0, isStreaming: false, hasPendingAsyncWork: false },
      } as RpcFrame);
      await vi.advanceTimersByTimeAsync(0);

      expect(hibernate).toHaveBeenCalledTimes(1);
      expect(hibernate).toHaveBeenCalledWith(TAB, expect.anything(), "park");
    } finally {
      vi.useRealTimers();
    }
  });

  it("defers snooze-park while mid-turn, suppresses turnEnded attention, and parks on terminal agent_end", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const { tracker, rpcSend, hibernate, attention } = harness({
        hibernateIdleMinutes: 0,
        hibernateImpl: async () => true,
        sessions: [
          {
            tabId: TAB,
            projectCwd: "/proj",
            launchedAt: "2026-11-24T10:00:00.000Z",
            cachedModified: null,
            snoozed: true,
          },
        ],
      });
      tracker.onFrame(TAB, { type: "agent_start" } as RpcFrame);
      tracker.requestSnoozePark(TAB);
      await vi.advanceTimersByTimeAsync(0);
      expect(rpcSend).not.toHaveBeenCalled();
      expect(hibernate).not.toHaveBeenCalled();

      // Non-terminal agent_end keeps turn running — still deferred.
      tracker.onFrame(TAB, { type: "agent_end", isTerminal: false, awaitingAsyncWork: true } as unknown as RpcFrame);
      await vi.advanceTimersByTimeAsync(0);
      expect(rpcSend).not.toHaveBeenCalled();
      expect(attention.turnEnded).not.toHaveBeenCalled();

      // Terminal agent_end drains the snoozed session into a park probe without firing turnEnded.
      tracker.onFrame(TAB, { type: "agent_end", isTerminal: true } as unknown as RpcFrame);
      expect(attention.turnEnded).not.toHaveBeenCalled();
      expect(rpcSend).toHaveBeenCalledTimes(1);
      const probeId = lastProbeId(rpcSend);
      tracker.onFrame(TAB, {
        type: "response",
        id: probeId,
        command: "get_state",
        success: true,
        data: { queuedMessageCount: 0, isStreaming: false, hasPendingAsyncWork: false },
      } as RpcFrame);
      await vi.advanceTimersByTimeAsync(0);

      expect(hibernate).toHaveBeenCalledTimes(1);
      expect(hibernate).toHaveBeenCalledWith(TAB, expect.anything(), "park");
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels an in-flight snooze-park probe on cancelSnoozePark or outgoing turn command so a late idle response never reaps (#1323)", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const sessions: SessionStub[] = [
        {
          tabId: TAB,
          projectCwd: "/proj",
          launchedAt: "2026-11-24T10:00:00.000Z",
          cachedModified: null,
          snoozed: true,
        },
      ];
      const { tracker, rpcSend, hibernate } = harness({
        hibernateIdleMinutes: 0,
        hibernateImpl: async () => true,
        sessions,
      });
      tracker.onFrame(TAB, { type: "agent_end" } as RpcFrame);
      await vi.advanceTimersByTimeAsync(0);
      rpcSend.mockClear();
      hibernate.mockClear();

      // Case 1: cancelSnoozePark while get_state probe is in flight.
      tracker.requestSnoozePark(TAB);
      expect(rpcSend).toHaveBeenCalledTimes(1);
      const probeId1 = lastProbeId(rpcSend);
      sessions[0]!.snoozed = false;
      tracker.cancelSnoozePark(TAB);
      tracker.onFrame(TAB, {
        type: "response",
        id: probeId1,
        command: "get_state",
        success: true,
        data: { queuedMessageCount: 0, isStreaming: false, hasPendingAsyncWork: false },
      } as RpcFrame);
      await vi.advanceTimersByTimeAsync(0);
      expect(hibernate).not.toHaveBeenCalled();

      // Case 2: outgoing prompt invalidates an in-flight probe even before the flag clears.
      sessions[0]!.snoozed = true;
      rpcSend.mockClear();
      tracker.requestSnoozePark(TAB);
      expect(rpcSend).toHaveBeenCalledTimes(1);
      const probeId2 = lastProbeId(rpcSend);
      tracker.onSend(TAB, { type: "prompt", id: "u1", message: "hello" } as RpcFrame);
      tracker.onFrame(TAB, {
        type: "response",
        id: probeId2,
        command: "get_state",
        success: true,
        data: { queuedMessageCount: 0, isStreaming: false, hasPendingAsyncWork: false },
      } as RpcFrame);
      await vi.advanceTimersByTimeAsync(0);
      expect(hibernate).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("HibernationTracker lazy deadline timer", () => {
  it("does not churn timers across 500 rapid text_delta frames during a turn", () => {
    vi.useFakeTimers();
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
    const clearTimeoutSpy = vi.spyOn(globalThis, "clearTimeout");
    try {
      const { tracker } = harness();
      tracker.onFrame(TAB, { type: "agent_start" } as RpcFrame);
      expect(vi.getTimerCount()).toBe(1);
      const armsAfterStart = setTimeoutSpy.mock.calls.length;
      const clearsAfterStart = clearTimeoutSpy.mock.calls.length;

      for (let i = 0; i < 500; i += 1) {
        tracker.onFrame(TAB, {
          type: "message_update",
          assistantMessageEvent: { type: "text_delta", delta: `tok-${i}` },
        } as unknown as RpcFrame);
      }
      expect(setTimeoutSpy.mock.calls.length).toBe(armsAfterStart);
      expect(clearTimeoutSpy.mock.calls.length).toBe(clearsAfterStart);
      expect(vi.getTimerCount()).toBe(1);
    } finally {
      setTimeoutSpy.mockRestore();
      clearTimeoutSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it("reschedules for the exact remaining delta when activity lands mid-window rather than probing early", async () => {
    vi.useFakeTimers();
    try {
      const { tracker, rpcSend } = harness();
      // Initial activity at t=0 arms a 30-minute timer.
      tracker.onFrame(TAB, { type: "turn_end" } as RpcFrame);
      expect(vi.getTimerCount()).toBe(1);

      // Mid-window activity at t=10m refreshes lastActivityAt without churning the timer.
      const TEN_MIN = 10 * 60_000;
      await vi.advanceTimersByTimeAsync(TEN_MIN);
      tracker.onFrame(TAB, {
        type: "message_update",
        assistantMessageEvent: { type: "text_delta", delta: "hi" },
      } as unknown as RpcFrame);
      expect(vi.getTimerCount()).toBe(1);

      // At t=30m (original deadline), 10m of idle window still remains — must NOT probe yet.
      await vi.advanceTimersByTimeAsync(WINDOW - TEN_MIN);
      expect(rpcSend).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(1);

      // 1 ms before the true deadline (t=40m - 1ms), still must NOT probe.
      await vi.advanceTimersByTimeAsync(TEN_MIN - 1);
      expect(rpcSend).not.toHaveBeenCalled();

      // At t=40m exact, the rescheduled check fires and sends the pre-kill probe.
      await vi.advanceTimersByTimeAsync(1);
      expect(rpcSend).toHaveBeenCalledTimes(1);
      expect(lastProbeId(rpcSend)).toBeTypeOf("string");
    } finally {
      vi.useRealTimers();
    }
  });

  it("fires the post-verdict settle check at SETTLE_WINDOW_MS without deferring by a full idle window", async () => {
    vi.useFakeTimers();
    try {
      // Configure a 60m idle window (> 30m SETTLE_WINDOW_MS): if suspendForVerdict
      // bumped lastActivityAt or attemptIdle applied the idle reschedule, the check
      // at t=30m would defer another 30m instead of probing at SETTLE_WINDOW_MS.
      const { tracker, rpcSend } = harness({ hibernateIdleMinutes: 60 });
      tracker.onFrame(TAB, { type: "turn_end" } as RpcFrame);
      tracker.suspendForVerdict(TAB);
      expect(rpcSend).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(WINDOW);
      expect(rpcSend).toHaveBeenCalledTimes(1);
      expect(lastProbeId(rpcSend)).toBeTypeOf("string");
    } finally {
      vi.useRealTimers();
    }
  });

  it("re-arms the full idle window when a real frame arrives after suspendForVerdict", async () => {
    vi.useFakeTimers();
    try {
      const { tracker, rpcSend } = harness({ hibernateIdleMinutes: 60 });
      tracker.onFrame(TAB, { type: "turn_end" } as RpcFrame);
      tracker.suspendForVerdict(TAB);

      // A real frame arrives 1m after verdict — must overwrite the 30m settle timer with the 60m idle window.
      await vi.advanceTimersByTimeAsync(60_000);
      tracker.onFrame(TAB, { type: "turn_end" } as RpcFrame);

      // At t=31m (30m after frame, past the original 30m settle deadline), must NOT probe early.
      await vi.advanceTimersByTimeAsync(WINDOW);
      expect(rpcSend).not.toHaveBeenCalled();

      // At t=61m (60m after the frame), the full idle window lapses and probes.
      await vi.advanceTimersByTimeAsync(WINDOW);
      expect(rpcSend).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("HibernationTracker user pause veto (#2029)", () => {
  it("vetoes auto-hibernation while user-paused and allows it once unpaused", async () => {
    vi.useFakeTimers();
    try {
      const { tracker, rpcSend } = harness();
      tracker.onFrame(TAB, { type: "turn_end" } as RpcFrame);
      tracker.setUserPaused(TAB, true);
      expect(tracker.isUserPaused(TAB)).toBe(true);

      // Even after multiple idle windows, no probe is sent while user-paused.
      await vi.advanceTimersByTimeAsync(WINDOW * 2);
      expect(rpcSend).not.toHaveBeenCalled();

      // Once unpaused, the next re-armed window proceeds to probe.
      tracker.setUserPaused(TAB, false);
      expect(tracker.isUserPaused(TAB)).toBe(false);
      await vi.advanceTimersByTimeAsync(WINDOW);
      expect(rpcSend).toHaveBeenCalledTimes(1);
      expect(lastProbeId(rpcSend)).toBeTypeOf("string");
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears user-pause state on dispose and onExit", () => {
    const { tracker } = harness();
    tracker.setUserPaused(TAB, true);
    expect(tracker.isUserPaused(TAB)).toBe(true);
    tracker.dispose(TAB);
    expect(tracker.isUserPaused(TAB)).toBe(false);

    tracker.setUserPaused(TAB, true);
    tracker.onExit(TAB);
    expect(tracker.isUserPaused(TAB)).toBe(false);
  });
});
