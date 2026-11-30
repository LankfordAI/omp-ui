import { describe, expect, it } from "vitest";
import {
  CRON_MACROS,
  countRunsBetween,
  cronPreset,
  isScheduledPrompt,
  isValidCron,
  nextRunAfter,
  nextRunsAfter,
  normalizeCronExpr,
  parseScheduledPromptRequest,
  presetCron,
  type PromptSchedule,
} from "./scheduled-prompt";

const cron = (expr: string): PromptSchedule => ({ kind: "cron", expr });
const iso = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString());

describe("nextRunAfter (issue #987)", () => {
  it("reads a daily time in the schedule's zone, not UTC", () => {
    // 2026-10-30 12:00 UTC is 08:00 in New York (EDT, UTC-4).
    const after = Date.UTC(2026, 9, 30, 12, 0);
    expect(iso(nextRunAfter(cron("30 9 * * *"), "America/New_York", after))).toBe("2026-10-30T13:30:00.000Z");
    expect(iso(nextRunAfter(cron("30 9 * * *"), "Asia/Seoul", after))).toBe("2026-10-31T00:30:00.000Z");
  });

  it("is strictly after the given instant, so a fire never repeats its own occurrence", () => {
    const at = Date.UTC(2026, 9, 30, 13, 30);
    expect(iso(nextRunAfter(cron("30 9 * * *"), "America/New_York", at))).toBe("2026-10-31T13:30:00.000Z");
  });

  it("keeps the wall-clock time across a DST change", () => {
    // New York leaves DST on 2026-11-01: 09:00 is 13:00 UTC before, 14:00 UTC after.
    const sat = Date.UTC(2026, 9, 31, 14, 0);
    expect(iso(nextRunAfter(cron("0 9 * * *"), "America/New_York", sat))).toBe("2026-11-01T14:00:00.000Z");
  });

  it("fires a wall time a spring-forward gap skips just after the gap", () => {
    // 2027-03-14 02:30 does not exist in New York; 03:00 EDT is 07:00 UTC.
    const before = Date.UTC(2027, 2, 14, 5, 0);
    expect(iso(nextRunAfter(cron("30 2 * * *"), "America/New_York", before))).toBe("2027-03-14T07:30:00.000Z");
  });

  it("skips weekends for the weekdays preset and fires either restricted day field (Vixie OR)", () => {
    const fri = Date.UTC(2026, 9, 30, 18, 0); // Friday, after 09:00 UTC
    expect(iso(nextRunAfter(cron(presetCron({ kind: "weekdays", hour: 9, minute: 0 })), "UTC", fri))).toBe(
      "2026-11-02T09:00:00.000Z",
    );
    // The 1st of the month or any Monday.
    expect(iso(nextRunAfter(cron("0 9 1 * mon"), "UTC", fri))).toBe("2026-11-01T09:00:00.000Z");
  });

  it("returns null for a past one-shot and for a cron date that never comes", () => {
    expect(nextRunAfter({ kind: "once", atMs: 1000 }, "UTC", 2000)).toBeNull();
    expect(nextRunAfter(cron("0 0 31 2 *"), "UTC", 0)).toBeNull();
  });
});

describe("countRunsBetween", () => {
  it("counts the occurrences a closed app missed", () => {
    const from = Date.UTC(2026, 9, 26, 10, 0);
    const to = Date.UTC(2026, 9, 30, 10, 0);
    expect(countRunsBetween(cron("0 9 * * *"), "UTC", from, to)).toBe(4);
  });
});

describe("presets", () => {
  it("round-trips daily, weekdays, and weekly and rejects anything else", () => {
    for (const preset of [
      { kind: "daily", hour: 7, minute: 5 },
      { kind: "weekdays", hour: 18, minute: 0 },
      { kind: "weekly", hour: 9, minute: 30, weekday: 1 },
    ] as const) {
      expect(cronPreset(presetCron(preset))).toEqual(preset);
    }
    expect(cronPreset("*/15 * * * *")).toBeNull();
  });
});

describe("request and record validation", () => {
  it("rejects an empty prompt, a bad cron, an unknown zone, and stray fields", () => {
    const ok = { text: "audit deps", schedule: cron("0 3 * * *"), timeZone: "UTC" };
    expect(parseScheduledPromptRequest(ok)).toEqual(ok);
    expect(() => parseScheduledPromptRequest({ ...ok, text: "  " })).toThrow(/empty/);
    expect(() => parseScheduledPromptRequest({ ...ok, schedule: cron("61 * * * *") })).toThrow(/schedule/);
    expect(() => parseScheduledPromptRequest({ ...ok, timeZone: "Mars/Base" })).toThrow(/zone/);
    expect(() => parseScheduledPromptRequest({ ...ok, extra: 1 })).toThrow(/extra/);
  });

  it("refuses a record whose schedule no longer parses", () => {
    const record = {
      id: "s1",
      text: "x",
      schedule: cron("0 9 * * *"),
      timeZone: "UTC",
      createdAtMs: 1,
      nextRunAtMs: 2,
      lastRunAtMs: null,
      notices: [],
    };
    expect(isScheduledPrompt(record)).toBe(true);
    expect(isScheduledPrompt({ ...record, schedule: cron("bogus") })).toBe(false);
  });
});

describe("CRON_MACROS and normalizeCronExpr (U3)", () => {
  it("expands @yearly/@monthly/@weekly/@daily/@hourly case-insensitively to canonical 5-field cron", () => {
    expect(CRON_MACROS).toEqual({
      "@yearly": "0 0 1 1 *",
      "@monthly": "0 0 1 * *",
      "@weekly": "0 0 * * 0",
      "@daily": "0 0 * * *",
      "@hourly": "0 * * * *",
    });
    expect(normalizeCronExpr(" @DAILY ")).toBe("0 0 * * *");
    expect(normalizeCronExpr("@hourly")).toBe("0 * * * *");
    expect(normalizeCronExpr("@weekly")).toBe("0 0 * * 0");
    expect(normalizeCronExpr("@monthly")).toBe("0 0 1 * *");
    expect(normalizeCronExpr("@yearly")).toBe("0 0 1 1 *");
    expect(normalizeCronExpr("  30 8,13 * * 1-5  ")).toBe("30 8,13 * * 1-5");
  });

  it("rejects unsupported macros, 6-field expressions, and L/LW/# syntax", () => {
    expect(isValidCron("@reboot")).toBe(false);
    expect(isValidCron("@annually")).toBe(false);
    expect(isValidCron("0 0 9 * * *")).toBe(false);
    expect(isValidCron("0 9 L * *")).toBe(false);
    expect(isValidCron("0 9 LW * *")).toBe(false);
    expect(isValidCron("0 9 * * 5#3")).toBe(false);
  });

  it("stores canonical expanded 5-field cron in parseScheduledPromptRequest", () => {
    const req = parseScheduledPromptRequest({
      text: "Check status",
      schedule: { kind: "cron", expr: "@daily" },
      timeZone: "UTC",
    });
    expect(req.schedule).toEqual({ kind: "cron", expr: "0 0 * * *" });
  });

  it("evaluates multi-time cron and @macros cleanly", () => {
    expect(iso(nextRunAfter(cron("30 8,13 * * 1-5"), "UTC", Date.parse("2026-06-01T08:30:00Z")))).toBe(
      "2026-06-01T13:30:00.000Z",
    );
    expect(iso(nextRunAfter(cron("@hourly"), "UTC", Date.parse("2026-06-01T08:15:00Z")))).toBe(
      "2026-06-01T09:00:00.000Z",
    );
  });
});

describe("nextRunsAfter (#1448)", () => {
  it("returns ascending occurrences across weekdays and DST spring-forward / fall-back transitions", () => {
    // Weekdays at 08:00 UTC starting Friday 2026-10-30T07:00Z -> Fri, Mon, Tue, Wed, Thu
    const weekdayStart = Date.UTC(2026, 9, 30, 7, 0);
    expect(nextRunsAfter(cron("0 8 * * 1-5"), "UTC", weekdayStart, 5).map(iso)).toEqual([
      "2026-10-30T08:00:00.000Z",
      "2026-11-02T08:00:00.000Z",
      "2026-11-03T08:00:00.000Z",
      "2026-11-04T08:00:00.000Z",
      "2026-11-05T08:00:00.000Z",
    ]);

    // Fall-back in America/New_York on 2026-11-01: 09:00 is 13:00Z before, 14:00Z after.
    const fallBackStart = Date.UTC(2026, 9, 30, 12, 0);
    expect(nextRunsAfter(cron("0 9 * * *"), "America/New_York", fallBackStart, 4).map(iso)).toEqual([
      "2026-10-30T13:00:00.000Z",
      "2026-10-31T13:00:00.000Z",
      "2026-11-01T14:00:00.000Z",
      "2026-11-02T14:00:00.000Z",
    ]);

    // Spring-forward in America/New_York on 2027-03-14: 02:30 is skipped -> lands after gap at 07:30Z (03:30 EDT), then 02:30 EDT = 06:30Z.
    const springForwardStart = Date.UTC(2027, 2, 13, 6, 0);
    expect(nextRunsAfter(cron("30 2 * * *"), "America/New_York", springForwardStart, 3).map(iso)).toEqual([
      "2027-03-13T07:30:00.000Z",
      "2027-03-14T07:30:00.000Z",
      "2027-03-15T06:30:00.000Z",
    ]);
  });

  it("returns [] for count <= 0, non-integer count, invalid cron, or cron with invalid timezone", () => {
    const now = Date.UTC(2026, 9, 30, 12, 0);
    expect(nextRunsAfter(cron("0 8 * * *"), "UTC", now, 0)).toEqual([]);
    expect(nextRunsAfter(cron("0 8 * * *"), "UTC", now, -2)).toEqual([]);
    expect(nextRunsAfter(cron("0 8 * * *"), "UTC", now, 1.5)).toEqual([]);
    expect(nextRunsAfter(cron("bogus"), "UTC", now, 5)).toEqual([]);
    expect(nextRunsAfter(cron("0 8 * * *"), "Mars/Base", now, 5)).toEqual([]);
    expect(nextRunsAfter(cron("0 8 30 2 *"), "UTC", now, 5)).toEqual([]);
  });

  it("returns at most 1 item for future kind: once schedules (zone-independent)", () => {
    const now = Date.UTC(2026, 9, 30, 12, 0);
    const future = now + 60_000;
    expect(nextRunsAfter({ kind: "once", atMs: future }, "Mars/Base", now, 5)).toEqual([future]);
    expect(nextRunsAfter({ kind: "once", atMs: now }, "UTC", now, 5)).toEqual([]);
  });
});
