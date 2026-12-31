import { describe, expect, it } from "vitest";
import {
  addSpendTotals,
  emptySpendTotals,
  parseCacheWarmingMethod,
  parseSessionSpendSnapshot,
  sessionSpendArmMessage,
  spendTotalsEqual,
  sumSpendTotals,
} from "./session-spend";

function totals(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    cost: 0.25,
    input: 1_000,
    output: 200,
    reasoning: 50,
    cacheRead: 300,
    cacheWrite: 10,
    totalTokens: 1_510,
    premiumRequests: 0,
    requests: 4,
    ...overrides,
  };
}

function snapshot(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 1,
    processKey: "omp-ui-mc0abcd-xyz",
    revision: 2,
    available: true,
    unavailable: null,
    sessionFile: "/tmp/sessions/root.jsonl",
    main: totals(),
    subagents: totals({ cost: 0.5 }),
    total: totals({ cost: 0.75 }),
    transcripts: 1,
    cacheWarm: totals({ cost: 0.05, requests: 2 }),
    ...overrides,
  };
}

const parse = (value: Record<string, unknown>) => parseSessionSpendSnapshot(JSON.stringify(value));

describe("parseSessionSpendSnapshot", () => {
  it("parses a valid snapshot", () => {
    const parsed = parse(snapshot());
    expect(parsed).not.toBeNull();
    expect(parsed?.total.cost).toBe(0.75);
    expect(parsed?.subagents.cost).toBe(0.5);
    expect(parsed?.sessionFile).toBe("/tmp/sessions/root.jsonl");
    expect(parsed?.transcripts).toBe(1);
    expect(parsed?.cacheWarm.cost).toBe(0.05);
    expect(parsed?.cacheWarm.requests).toBe(2);
  });

  it("parses an unavailable snapshot with null session file", () => {
    const parsed = parse(
      snapshot({
        available: false,
        unavailable: "this session is not persisted",
        sessionFile: null,
        main: emptySpendTotals(),
        subagents: emptySpendTotals(),
        total: emptySpendTotals(),
        transcripts: 0,
      }),
    );
    expect(parsed?.available).toBe(false);
    expect(parsed?.unavailable).toBe("this session is not persisted");
  });

  it.each([
    ["a negative cost", snapshot({ total: totals({ cost: -1 }) })],
    ["a NaN token count (serialized as null)", snapshot({ main: totals({ totalTokens: Number.NaN }) })],
    ["a missing totals field", snapshot({ subagents: { cost: 0 } })],
    ["revision 0", snapshot({ revision: 0 })],
    ["a fractional revision", snapshot({ revision: 1.5 })],
    ["version 2", snapshot({ version: 2 })],
    ["an empty processKey", snapshot({ processKey: "" })],
    ["a non-boolean available", snapshot({ available: "yes" })],
    ["a numeric sessionFile", snapshot({ sessionFile: 3 })],
    ["a numeric unavailable", snapshot({ unavailable: 3 })],
    ["a negative transcripts count", snapshot({ transcripts: -1 })],
    ["a null cacheWarm block", snapshot({ cacheWarm: null })],
    ["a non-object cacheWarm block", snapshot({ cacheWarm: 3 })],
  ])("rejects %s", (_label, value) => {
    expect(parse(value)).toBeNull();
  });

  it("reads a pre-#1238 snapshot without a cacheWarm block as nothing attributed", () => {
    const value = snapshot();
    delete value.cacheWarm;
    const parsed = parse(value);
    expect(parsed?.total.cost).toBe(0.75);
    expect(parsed?.cacheWarm).toEqual(emptySpendTotals());
  });

  it("rejects non-object and non-JSON text", () => {
    expect(parseSessionSpendSnapshot(undefined)).toBeNull();
    expect(parseSessionSpendSnapshot("not json")).toBeNull();
    expect(parseSessionSpendSnapshot("[1]")).toBeNull();
  });

  it("arms through the hidden command", () => {
    expect(sessionSpendArmMessage()).toBe("/omp-ui-session-spend");
  });
});

describe("parseCacheWarmingMethod", () => {
  it.each([
    ["cache_warming_start", "prewarm"],
    ["cache_warming_start", "replay"],
    ["cache_warming_end", "prewarm"],
    ["cache_warming_end", "replay"],
  ])("reads %s carrying method %s", (type, method) => {
    expect(parseCacheWarmingMethod({ type, method })).toBe(method);
  });

  // The 18.22.x wire: the same two frames, no method field — nothing may be
  // inferred, so surfaces stay on today's behavior (issue #1238).
  it.each([
    ["a frame without a method", { type: "cache_warming_start", phase: "idle", provider: "p", model: "m" }],
    ["an unrecognized method", { type: "cache_warming_end", method: "keepalive" }],
    ["a non-refresh frame carrying a method", { type: "auto_compaction_end", method: "prewarm" }],
    ["a null method", { type: "cache_warming_end", method: null }],
    ["a numeric method", { type: "cache_warming_start", method: 0 }],
    ["a non-object", "cache_warming_start"],
    ["null", null],
  ])("reads %s as no method", (_label, value) => {
    expect(parseCacheWarmingMethod(value)).toBeNull();
  });
});

describe("spend totals helpers", () => {
  it("adds, sums, and compares spend totals across all fields", () => {
    const a = {
      cost: 0.25,
      input: 100,
      output: 40,
      reasoning: 10,
      cacheRead: 20,
      cacheWrite: 5,
      totalTokens: 175,
      premiumRequests: 1,
      aiuNano: 1_500_000_000,
      aiuUnknownCalls: 1,
      requests: 2,
    };
    const b = {
      cost: 0.75,
      input: 200,
      output: 60,
      reasoning: 15,
      cacheRead: 30,
      cacheWrite: 15,
      totalTokens: 320,
      premiumRequests: 2,
      aiuNano: 500_000_000,
      aiuUnknownCalls: 0,
      requests: 3,
    };
    const target = emptySpendTotals();
    addSpendTotals(target, a);
    addSpendTotals(target, b);
    const summed = sumSpendTotals([a, b]);
    expect(target).toEqual({
      cost: 1,
      input: 300,
      output: 100,
      reasoning: 25,
      cacheRead: 50,
      cacheWrite: 20,
      totalTokens: 495,
      premiumRequests: 3,
      aiuNano: 2_000_000_000,
      aiuUnknownCalls: 1,
      requests: 5,
      anthropicFast2xRequests: 0,
    });
    expect(spendTotalsEqual(target, summed)).toBe(true);
    expect(spendTotalsEqual(target, { ...summed, requests: 4 })).toBe(false);
    expect(spendTotalsEqual(target, { ...summed, cost: 1.0001 })).toBe(false);
  });
});
