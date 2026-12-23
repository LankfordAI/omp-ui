import { describe, expect, it } from "vitest";
import { parseLimits } from "./limits";

describe("parseLimits", () => {
  it("reads provider windows and banked resets from the stable wire frame", () => {
    expect(
      parseLimits(
        JSON.stringify({
          available: true,
          provider: "anthropic",
          windows: [
            { id: "anthropic:5h", label: "5 hour", percent: 32.5, resetsAtMs: 1_761_700_000_000 },
            { id: "anthropic:week", label: "week", percent: null, resetsAtMs: 1_762_000_000_000 },
          ],
          bankedResets: 2,
          fetchedAtMs: 1_761_600_000_000,
        }),
      ),
    ).toEqual({
      available: true,
      provider: "anthropic",
      windows: [
        { id: "anthropic:5h", label: "5 hour", percent: 32.5, resetsAtMs: 1_761_700_000_000 },
        { id: "anthropic:week", label: "week", percent: null, resetsAtMs: 1_762_000_000_000 },
      ],
      bankedResets: 2,
      fetchedAtMs: 1_761_600_000_000,
    });
  });

  it("keeps the unavailable frame when it carries the reason", () => {
    expect(
      parseLimits(
        JSON.stringify({
          available: false,
          unavailable: "this omp build does not report provider usage",
        }),
      ),
    ).toEqual({
      available: false,
      unavailable: "this omp build does not report provider usage",
      provider: null,
      windows: [],
      bankedResets: 0,
      fetchedAtMs: 0,
    });
  });

  it("drops entries with neither a percent nor a reset time and coerces non-finite numbers", () => {
    const view = parseLimits(
      JSON.stringify({
        available: true,
        provider: "openai",
        windows: [
          { id: "a", label: "5 hour", percent: null, resetsAtMs: null },
          { id: "b", label: "week", percent: Number.NaN, resetsAtMs: 1_762_000_000_000 },
          { id: "c", label: "day", percent: 12, resetsAtMs: Number.POSITIVE_INFINITY },
          { label: "d", percent: "12" },
          "not-an-object",
          { percent: 50 },
        ],
        bankedResets: -3.7,
        fetchedAtMs: "soon",
      }),
    );
    expect(view).toEqual({
      available: true,
      provider: "openai",
      windows: [
        { id: "b", label: "week", percent: null, resetsAtMs: 1_762_000_000_000 },
        { id: "c", label: "day", percent: 12, resetsAtMs: null },
      ],
      bankedResets: 0,
      fetchedAtMs: 0,
    });
  });

  it("carries the selected report's subscription plan and trims it", () => {
    const view = parseLimits(
      JSON.stringify({
        available: true,
        provider: "anthropic",
        windows: [{ id: "anthropic:5h", label: "5 hour", percent: 10, resetsAtMs: null }],
        bankedResets: 0,
        subscriptionPlan: " Max 20x ",
        fetchedAtMs: 5,
      }),
    );
    expect(view?.subscriptionPlan).toBe("Max 20x");
  });

  it("stays quiet on a missing, blank, or non-string plan (older reports carry no metadata)", () => {
    const base = {
      available: true,
      provider: "anthropic",
      windows: [{ id: "anthropic:5h", label: "5 hour", percent: 10, resetsAtMs: null }],
      bankedResets: 0,
      fetchedAtMs: 5,
    };
    for (const plan of [undefined, "", "   ", 42, { tier: "max" }]) {
      const view = parseLimits(JSON.stringify({ ...base, subscriptionPlan: plan }));
      expect(view).not.toBeNull();
      expect("subscriptionPlan" in view!).toBe(false);
    }
  });

  it("falls back to the label for a missing window id", () => {
    const view = parseLimits(
      JSON.stringify({
        available: true,
        provider: null,
        windows: [{ label: "5 hour", percent: 1 }],
        bankedResets: 0,
        fetchedAtMs: 0,
      }),
    );
    expect(view?.windows).toEqual([{ id: "5 hour", label: "5 hour", percent: 1, resetsAtMs: null }]);
    expect(view?.provider).toBeNull();
  });

  it("treats missing, malformed, and reason-less payloads as no snapshot", () => {
    expect(parseLimits(undefined)).toBeNull();
    expect(parseLimits("")).toBeNull();
    expect(parseLimits("not json")).toBeNull();
    expect(parseLimits("[]")).toBeNull();
    // An empty payload is neither available nor a reason — no snapshot at all.
    expect(parseLimits(JSON.stringify({}))).toBeNull();
    expect(parseLimits(JSON.stringify({ available: false }))).toBeNull();
  });

  it("parses valid partial and full quotaLimited summaries with and without resetsAtMs and accounts", () => {
    const partial = parseLimits(
      JSON.stringify({
        available: true,
        provider: "openai-codex",
        windows: [],
        bankedResets: 0,
        quotaLimited: {
          limited: 1,
          total: 3,
          resetsAtMs: 1_761_800_000_000,
          accounts: [
            { label: "a@example.com", resetsAtMs: 1_761_800_000_000 },
            { label: "", resetsAtMs: 1_761_900_000_000 },
            { label: "b@example.com", resetsAtMs: Number.NaN },
            "not-an-account",
          ],
        },
        fetchedAtMs: 1_761_600_000_000,
      }),
    );
    expect(partial?.quotaLimited).toEqual({
      limited: 1,
      total: 3,
      resetsAtMs: 1_761_800_000_000,
      accounts: [
        { label: "a@example.com", resetsAtMs: 1_761_800_000_000 },
        { label: "b@example.com", resetsAtMs: null },
      ],
    });

    const fullClamped = parseLimits(
      JSON.stringify({
        available: true,
        provider: "openai-codex",
        windows: [],
        bankedResets: 0,
        quotaLimited: {
          limited: 2,
          total: 1,
          resetsAtMs: null,
        },
        fetchedAtMs: 1_761_600_000_000,
      }),
    );
    expect(fullClamped?.quotaLimited).toEqual({
      limited: 2,
      total: 2,
      resetsAtMs: null,
      accounts: [],
    });
  });

  it("omits quotaLimited when absent, malformed, or limited < 1", () => {
    const base = {
      available: true,
      provider: "openai-codex",
      windows: [],
      bankedResets: 0,
      fetchedAtMs: 100,
    };
    for (const quotaLimited of [
      undefined,
      null,
      "bad",
      {},
      { limited: 0, total: 2, resetsAtMs: null, accounts: [] },
      { limited: -1, total: 2, resetsAtMs: null, accounts: [] },
      { limited: 1.5, total: 2, resetsAtMs: null, accounts: [] },
      { limited: "1", total: 2, resetsAtMs: null, accounts: [] },
    ]) {
      const view = parseLimits(JSON.stringify({ ...base, quotaLimited }));
      expect(view).not.toBeNull();
      expect("quotaLimited" in view!).toBe(false);
    }
  });

  it("preserves Neuralwatt metered kWh/USD amounts, status, and notes without percent or reset", () => {
    const view = parseLimits(
      JSON.stringify({
        available: true,
        provider: "neuralwatt",
        subscriptionPlan: "Pro",
        windows: [
          {
            id: "nw:energy",
            label: "Energy",
            percent: null,
            resetsAtMs: null,
            used: 0.25,
            limit: 1.5,
            unit: "kwh",
            status: "warning",
            notes: ["14d: ▁▂▃▄▅"],
          },
          {
            id: "nw:credits",
            label: "Credits",
            percent: null,
            resetsAtMs: null,
            remaining: 12.5,
            unit: "usd",
            status: "ok",
          },
        ],
        notes: ["Monthly metered: $4.20 (0.84 kWh)"],
        bankedResets: 0,
        fetchedAtMs: 500,
      }),
    );
    expect(view).not.toBeNull();
    expect(view!.subscriptionPlan).toBe("Pro");
    expect(view!.notes).toEqual(["Monthly metered: $4.20 (0.84 kWh)"]);
    expect(view!.windows).toEqual([
      {
        id: "nw:energy",
        label: "Energy",
        percent: null,
        resetsAtMs: null,
        used: 0.25,
        limit: 1.5,
        unit: "kwh",
        status: "warning",
        notes: ["14d: ▁▂▃▄▅"],
      },
      {
        id: "nw:credits",
        label: "Credits",
        percent: null,
        resetsAtMs: null,
        remaining: 12.5,
        unit: "usd",
        status: "ok",
      },
    ]);
  });
});
