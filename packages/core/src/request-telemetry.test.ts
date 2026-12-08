import { describe, expect, it } from "vitest";
import {
  REQUEST_SILENCE_NOTE_MS,
  REQUEST_SLOW_TTFT_NOTE_MS,
  REQUEST_STALL_DISPLAY_MS,
  formatLiveRetryStatus,
  formatRequestNote,
  parseLiveRetryFromAutoRetryStart,
  parseProviderRetries,
} from "./request-telemetry";

const fmtDur = (ms: number) => `${Math.round(ms / 1000)}s`;

describe("request-telemetry", () => {
  it("exports expected threshold constants", () => {
    expect(REQUEST_STALL_DISPLAY_MS).toBe(20_000);
    expect(REQUEST_SILENCE_NOTE_MS).toBe(60_000);
    expect(REQUEST_SLOW_TTFT_NOTE_MS).toBe(60_000);
  });

  describe("parseProviderRetries", () => {
    it("parses valid entries and skips malformed ones", () => {
      const parsed = parseProviderRetries([
        {
          at: 1000,
          attempt: 1,
          maxAttempts: 5,
          status: 529,
          reason: "Overloaded\n  try again",
          delayMs: 2000,
        },
        { at: 2000, attempt: 2, delayMs: 4000 },
        { at: 3000, attempt: 0, delayMs: 1000 },
        { at: 4000, attempt: 3, delayMs: -10 },
        null,
        "bad",
      ]);

      expect(parsed).toEqual([
        {
          at: 1000,
          attempt: 1,
          maxAttempts: 5,
          status: 529,
          reason: "Overloaded try again",
          delayMs: 2000,
        },
        {
          at: 2000,
          attempt: 2,
          delayMs: 4000,
        },
      ]);
    });

    it("returns empty array for non-array input", () => {
      expect(parseProviderRetries(undefined)).toEqual([]);
      expect(parseProviderRetries({})).toEqual([]);
    });
  });

  describe("parseLiveRetryFromAutoRetryStart", () => {
    it("extracts explicit status or HTTP status from errorMessage and truncates reason", () => {
      const longMsg = `HTTP 529 overloaded: ${"x".repeat(200)}`;
      const parsed = parseLiveRetryFromAutoRetryStart(
        {
          type: "auto_retry_start",
          attempt: 3,
          maxAttempts: 10,
          delayMs: 18_000,
          errorMessage: longMsg,
          errorId: 42,
        },
        50_000,
      );

      expect(parsed).toMatchObject({
        startedAt: 50_000,
        attempt: 3,
        maxAttempts: 10,
        delayMs: 18_000,
        status: 529,
        errorId: 42,
      });
      expect(parsed?.reason?.length).toBeLessThanOrEqual(120);
      expect(parsed?.reason?.endsWith("…")).toBe(true);
    });

    it("returns null on malformed frames", () => {
      expect(parseLiveRetryFromAutoRetryStart(null, 1000)).toBeNull();
      expect(parseLiveRetryFromAutoRetryStart({ attempt: 0, delayMs: 1000 }, 1000)).toBeNull();
      expect(parseLiveRetryFromAutoRetryStart({ attempt: 1, delayMs: -1 }, 1000)).toBeNull();
    });
  });

  describe("formatLiveRetryStatus", () => {
    it("formats status + countdown and clamps remaining seconds to 0s", () => {
      const retry = {
        startedAt: 10_000,
        attempt: 3,
        maxAttempts: 10,
        delayMs: 18_000,
        status: 529,
      };
      expect(formatLiveRetryStatus(retry, 10_000)).toBe("529 · retry 3/10 in 18s");
      expect(formatLiveRetryStatus(retry, 20_500)).toBe("529 · retry 3/10 in 8s");
      expect(formatLiveRetryStatus(retry, 40_000)).toBe("529 · retry 3/10 in 0s");
    });

    it("omits status prefix when status is absent", () => {
      expect(
        formatLiveRetryStatus(
          { startedAt: 10_000, attempt: 1, maxAttempts: 3, delayMs: 5_000 },
          11_000,
        ),
      ).toBe("retry 1/3 in 4s");
    });
  });

  describe("formatRequestNote", () => {
    it("respects 60_000ms threshold boundaries for ttft and silence", () => {
      expect(
        formatRequestNote({ ttftMs: 59_999, longestSilenceMs: 59_999 }, fmtDur),
      ).toBeUndefined();

      expect(
        formatRequestNote({ ttftMs: 60_000, longestSilenceMs: 60_000 }, fmtDur),
      ).toBe("first token after 60s · stream silent 60s");
    });

    it("formats singular and plural retries and joins all qualifying parts", () => {
      expect(
        formatRequestNote(
          {
            providerRetries: [{ at: 1, attempt: 1, status: 529, delayMs: 1000 }],
          },
          fmtDur,
        ),
      ).toBe("1 provider retry (529)");

      expect(
        formatRequestNote(
          {
            providerRetries: [
              { at: 1, attempt: 1, status: 500, delayMs: 1000 },
              { at: 2, attempt: 2, reason: "rate limited", delayMs: 2000 },
            ],
            ttftMs: 75_000,
            longestSilenceMs: 90_000,
          },
          fmtDur,
        ),
      ).toBe("2 provider retries (rate limited) · first token after 75s · stream silent 90s");

      expect(
        formatRequestNote(
          {
            providerRetries: [{ at: 1, attempt: 1, delayMs: 1000 }],
          },
          fmtDur,
        ),
      ).toBe("1 provider retry");
    });
  });
});
