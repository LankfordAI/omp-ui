import { describe, expect, it } from "vitest";
import { LoopStatusTracker } from "./loop-status-tracker";

describe("LoopStatusTracker", () => {
  it("tracks loop state, deduplicates broadcasts, vetoes hibernation, and clears on exit", () => {
    let broadcasts = 0;
    const tracker = new LoopStatusTracker({
      broadcast: async () => {
        broadcasts += 1;
      },
    });

    expect(tracker.state("tab-1")).toBeUndefined();
    expect(tracker.preventsHibernation("tab-1")).toBe(false);

    tracker.onFrame("tab-1", {
      type: "loop_updated",
      loop: { state: "running", limit: { kind: "iterations", initial: 3, remaining: 2 } },
    });
    expect(tracker.state("tab-1")).toEqual({
      state: "running",
      limit: { kind: "iterations", initial: 3, remaining: 2 },
    });
    expect(tracker.preventsHibernation("tab-1")).toBe(true);
    expect(broadcasts).toBe(1);

    // Identical update does not re-broadcast.
    tracker.onFrame("tab-1", {
      type: "loop_updated",
      loop: { state: "running", limit: { kind: "iterations", initial: 3, remaining: 2 } },
    });
    expect(broadcasts).toBe(1);

    tracker.onFrame("tab-1", {
      type: "loop_updated",
      loop: { state: "paused" },
    });
    expect(tracker.preventsHibernation("tab-1")).toBe(false);
    expect(broadcasts).toBe(2);

    tracker.onExit("tab-1");
    expect(tracker.state("tab-1")).toBeUndefined();
    expect(broadcasts).toBe(3);
  });
});
