import { describe, expect, it } from "vitest";
import { usageResetMs } from "./held-prompt";
import type { LimitsView } from "./limits";

const NOW = 1_800_000_000_000;

function view(patch: Partial<LimitsView> = {}): LimitsView {
  return {
    available: true,
    provider: "openai-codex",
    windows: [],
    bankedResets: 0,
    fetchedAtMs: NOW,
    ...patch,
  };
}

describe("usageResetMs", () => {
  it("returns the quotaLimited reset when all accounts in the pool are limited", () => {
    const reset = NOW + 15 * 60_000;
    const limits = view({
      quotaLimited: {
        limited: 2,
        total: 2,
        resetsAtMs: reset,
        accounts: [
          { label: "a@example.com", resetsAtMs: reset },
          { label: "b@example.com", resetsAtMs: reset + 60_000 },
        ],
      },
    });
    expect(usageResetMs(limits, false, NOW)).toBe(reset);
  });

  it("returns the quotaLimited reset for a partial pool only when failedOnLimit is true", () => {
    const reset = NOW + 15 * 60_000;
    const limits = view({
      quotaLimited: {
        limited: 1,
        total: 3,
        resetsAtMs: reset,
        accounts: [{ label: "a@example.com", resetsAtMs: reset }],
      },
    });
    expect(usageResetMs(limits, false, NOW)).toBeNull();
    expect(usageResetMs(limits, true, NOW)).toBe(reset);
  });

  it("returns null when the quotaLimited reset has already elapsed or is null", () => {
    const elapsed = view({
      quotaLimited: {
        limited: 2,
        total: 2,
        resetsAtMs: NOW - 1_000,
        accounts: [{ label: "a@example.com", resetsAtMs: NOW - 1_000 }],
      },
    });
    expect(usageResetMs(elapsed, true, NOW)).toBeNull();

    const unknown = view({
      quotaLimited: {
        limited: 2,
        total: 2,
        resetsAtMs: null,
        accounts: [{ label: "a@example.com", resetsAtMs: null }],
      },
    });
    expect(usageResetMs(unknown, true, NOW)).toBeNull();
  });

  it("prefers an exhausted rate window over quotaLimited when both have future resets", () => {
    const winReset = NOW + 5 * 60_000;
    const qlReset = NOW + 20 * 60_000;
    const limits = view({
      windows: [{ id: "5h", label: "5 hour", percent: 100, resetsAtMs: winReset }],
      quotaLimited: {
        limited: 2,
        total: 2,
        resetsAtMs: qlReset,
        accounts: [{ label: "a@example.com", resetsAtMs: qlReset }],
      },
    });
    expect(usageResetMs(limits, false, NOW)).toBe(winReset);
  });
});
