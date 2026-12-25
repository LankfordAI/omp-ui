import { describe, expect, it } from "vitest";
import { parseContextBreakdown } from "./context-breakdown";

const SNAPSHOT = {
  available: true,
  categories: [
    { id: "systemPrompt", label: "System prompt", tokens: 5_000 },
    { id: "messages", label: "Messages", tokens: 40_000 },
  ],
  usedTokens: 45_000,
  freeTokens: 125_500,
  autoCompactBufferTokens: 13_500,
  contextWindow: 200_000,
  thresholdTokens: 186_500,
  snapcompactSavedTokens: 4_096,
  fetchedAtMs: 1_761_600_000_000,
};

describe("parseContextBreakdown", () => {
  it("parses a full available snapshot", () => {
    expect(parseContextBreakdown(JSON.stringify(SNAPSHOT))).toEqual({
      available: true,
      categories: SNAPSHOT.categories,
      usedTokens: 45_000,
      freeTokens: 125_500,
      autoCompactBufferTokens: 13_500,
      contextWindow: 200_000,
      thresholdTokens: 186_500,
      snapcompactSavedTokens: 4_096,
      fetchedAtMs: 1_761_600_000_000,
    });
  });

  it("keeps an unavailable snapshot with its reason", () => {
    expect(
      parseContextBreakdown(JSON.stringify({ available: false, unavailable: "no session" })),
    ).toMatchObject({ available: false, unavailable: "no session", categories: [] });
  });

  it("returns null for absent, malformed, or reason-less payloads", () => {
    expect(parseContextBreakdown(undefined)).toBeNull();
    expect(parseContextBreakdown("{")).toBeNull();
    expect(parseContextBreakdown("null")).toBeNull();
    expect(parseContextBreakdown(JSON.stringify({ available: false }))).toBeNull();
    expect(parseContextBreakdown(JSON.stringify(42))).toBeNull();
  });

  it("drops malformed categories and non-finite numbers, floors fractions", () => {
    const parsed = parseContextBreakdown(
      JSON.stringify({
        ...SNAPSHOT,
        categories: [
          { id: "ok", label: "OK", tokens: 10.7 },
          { id: "no-label" },
          { id: "blank", label: "   " },
          null,
        ],
        usedTokens: Number.NaN,
        freeTokens: -4,
        thresholdTokens: null,
        snapcompactSavedTokens: "nope",
        fetchedAtMs: Infinity,
      }),
    );
    expect(parsed).toEqual({
      available: true,
      categories: [{ id: "ok", label: "OK", tokens: 10 }],
      usedTokens: 0,
      freeTokens: 0,
      autoCompactBufferTokens: 13_500,
      contextWindow: 200_000,
      thresholdTokens: null,
      snapcompactSavedTokens: null,
      fetchedAtMs: 0,
    });
  });

  it("falls back a category id to its label and defaults missing tokens to 0", () => {
    const parsed = parseContextBreakdown(
      JSON.stringify({ available: true, categories: [{ label: "Legacy" }] }),
    );
    expect(parsed?.categories).toEqual([{ id: "Legacy", label: "Legacy", tokens: 0 }]);
  });

  it("parses occupancySource and serverMeasuredTokens only for valid values", () => {
    const server = parseContextBreakdown(
      JSON.stringify({ ...SNAPSHOT, occupancySource: "server", serverMeasuredTokens: 82_123.9 }),
    );
    expect(server).toMatchObject({ occupancySource: "server", serverMeasuredTokens: 82_123 });
    const estimate = parseContextBreakdown(
      JSON.stringify({ ...SNAPSHOT, occupancySource: "estimate", serverMeasuredTokens: 9_999 }),
    );
    expect(estimate).toMatchObject({ occupancySource: "estimate" });
    expect(estimate).not.toHaveProperty("serverMeasuredTokens");
  });

  it("drops invalid occupancy sources and clamps or drops invalid anchor tokens", () => {
    const badSource = parseContextBreakdown(
      JSON.stringify({ ...SNAPSHOT, occupancySource: "local", serverMeasuredTokens: 1_000 }),
    );
    expect(badSource).not.toHaveProperty("occupancySource");
    expect(badSource).not.toHaveProperty("serverMeasuredTokens");
    const negative = parseContextBreakdown(
      JSON.stringify({ ...SNAPSHOT, occupancySource: "server", serverMeasuredTokens: -5 }),
    );
    expect(negative).not.toHaveProperty("serverMeasuredTokens");
    const fractional = parseContextBreakdown(
      JSON.stringify({ ...SNAPSHOT, occupancySource: "server", serverMeasuredTokens: 12.8 }),
    );
    expect(fractional?.serverMeasuredTokens).toBe(12);
  });
});
