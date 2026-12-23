import { describe, expect, it } from "vitest";
import { loopStateFromFrame, loopWorkLive, parseLoopState } from "./loop";

describe("loop wire contract", () => {
  it("parses valid loop states and preserves explicit null", () => {
    expect(parseLoopState(null)).toBeNull();
    expect(parseLoopState(undefined)).toBeUndefined();
    expect(parseLoopState({ state: "bogus" })).toBeUndefined();

    expect(
      parseLoopState({
        state: "running",
        limit: { kind: "iterations", initial: 5, remaining: 3 },
        condition: { command: "npm test", until: true },
      }),
    ).toEqual({
      state: "running",
      limit: { kind: "iterations", initial: 5, remaining: 3 },
      condition: { command: "npm test", until: true },
    });

    expect(
      parseLoopState({
        state: "waiting",
        limit: { kind: "duration", durationMs: 60_000, deadlineMs: 1_700_000_060_000 },
      }),
    ).toEqual({
      state: "waiting",
      limit: { kind: "duration", durationMs: 60_000, deadlineMs: 1_700_000_060_000 },
    });
  });

  it("extracts loop state from loop_updated and get_state frames", () => {
    expect(
      loopStateFromFrame({
        type: "loop_updated",
        loop: { state: "paused" },
      }),
    ).toEqual({ state: "paused" });

    expect(
      loopStateFromFrame({
        type: "loop_updated",
        loop: null,
      }),
    ).toBeNull();

    expect(
      loopStateFromFrame({
        type: "response",
        command: "get_state",
        success: true,
        data: { loop: { state: "running" } },
      }),
    ).toEqual({ state: "running" });

    expect(
      loopStateFromFrame({
        type: "response",
        command: "get_state",
        success: true,
        data: {},
      }),
    ).toBeUndefined();
  });

  it("vetoes hibernation while running or waiting, not when paused or null", () => {
    expect(loopWorkLive({ state: "running" })).toBe(true);
    expect(loopWorkLive({ state: "waiting" })).toBe(true);
    expect(loopWorkLive({ state: "paused" })).toBe(false);
    expect(loopWorkLive(null)).toBe(false);
    expect(loopWorkLive(undefined)).toBe(false);
  });
});
