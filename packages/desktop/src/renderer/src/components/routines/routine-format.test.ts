import { describe, expect, it } from "vitest";
import type { RoutineRecord, RoutineRunReasonCode, RoutineRunRow } from "@omp-ui/core/routine";
import type { SessionSummary } from "@omp-ui/core/types";
import {
  availableTimeZones,
  formatRunDuration,
  formatRunSpend,
  formatWhenInZone,
  liveRoutineRuns,
  outcomeDisplay,
  passiveDriftCount,
  reasonLabel,
  resolveRunSpend,
  routineQuickRunNeedsConfirm,
  visibleRoutines,
  type RoutineGalleryQuery,
} from "./routine-format";
function routine(patch: Partial<RoutineRecord> & { id: string }): RoutineRecord {
  return {
    name: patch.id,
    instructions: "",
    schedule: { kind: "cron", expr: "0 8 * * *" },
    timeZone: "UTC",
    destination: { projectCwd: "/projects/one", workspace: "worktree" },
    mode: "build",
    model: null,
    thinkingLevel: null,
    spend: { warnUsd: null, maxUsd: null },
    toolPolicy: { allow: [], deny: [], lastReviewedAt: null, reviewedCatalog: [] },
    scripts: { pre: "", post: "" },
    timeoutMinutes: null,
    notifications: { onStart: false, onComplete: false, onFail: false, onApproval: false, agentMessage: false },
    artifact: null,
    enabled: true,
    createdAt: "2026-11-01T00:00:00.000Z",
    nextRunAtMs: null,
    lastRunAtMs: null,
    lastRunTabId: null,
    notices: [],
    ...patch,
  } as RoutineRecord;
}

function run(patch: Partial<RoutineRunRow> & { routineId: string }): RoutineRunRow {
  return {
    id: `run-${patch.routineId}-${patch.firedAtMs ?? 0}`,
    routineName: patch.routineId,
    firedAtMs: 0,
    scheduledForMs: null,
    trigger: "clock",
    outcome: "on-time",
    tabId: null,
    reasonCode: null,
    missed: 0,
    pruned: false,
    staleCatalog: false,
    ...patch,
  } as RoutineRunRow;
}

const query = (patch: Partial<RoutineGalleryQuery> = {}): RoutineGalleryQuery => ({
  query: "",
  filter: "all",
  sort: "next",
  ...patch,
});

const ids = (rows: readonly RoutineRecord[]): string[] => rows.map((r) => r.id);

describe("visibleRoutines (routines gallery)", () => {
  const morning = routine({ id: "morning", name: "Morning overview", nextRunAtMs: 200 });
  const evening = routine({ id: "evening", name: "Evening digest", nextRunAtMs: 100 });
  const paused = routine({ id: "paused", name: "Paused job", enabled: false, nextRunAtMs: 50 });
  const never = routine({ id: "never", name: "Zebra never", enabled: true, nextRunAtMs: null });
  const refresh = routine({
    id: "refresh",
    name: "Refresh dashboard",
    nextRunAtMs: 300,
    artifact: { artifactId: "art-1", datasetIds: ["d"], autoApply: false },
  });
  const all = [morning, evening, paused, never, refresh];
  const runs = [
    run({ routineId: "morning", firedAtMs: 10 }),
    run({ routineId: "evening", firedAtMs: 40, outcome: "waiting-approval" }),
    run({ routineId: "paused", firedAtMs: 20 }),
  ];

  it("sorts by next fire ascending with paused/never last alphabetically", () => {
    expect(ids(visibleRoutines(all, runs, query()))).toEqual([
      "evening",
      "morning",
      "refresh",
      "paused",
      "never",
    ]);
  });

  it("sorts by name and by newest fire with never-run last", () => {
    expect(ids(visibleRoutines(all, runs, query({ sort: "name" })))).toEqual([
      "Evening digest",
      "Morning overview",
      "Paused job",
      "Refresh dashboard",
      "Zebra never",
    ].map((name) => all.find((r) => r.name === name)!.id));
    // Fires: evening 40, paused 20, morning 10; refresh/never have no runs.
    expect(ids(visibleRoutines(all, runs, query({ sort: "lastrun" })))).toEqual([
      "evening",
      "paused",
      "morning",
      "refresh",
      "never",
    ]);
  });

  it("filters enabled, paused, waiting (runs-based), and refresh (artifact-bound)", () => {
    expect(ids(visibleRoutines(all, runs, query({ filter: "enabled" })))).toContain("never");
    expect(ids(visibleRoutines(all, runs, query({ filter: "enabled" }))).includes("paused")).toBe(false);
    expect(ids(visibleRoutines(all, runs, query({ filter: "paused" })))).toEqual(["paused"]);
    expect(ids(visibleRoutines(all, runs, query({ filter: "waiting" })))).toEqual(["evening"]);
    expect(ids(visibleRoutines(all, runs, query({ filter: "refresh" })))).toEqual(["refresh"]);
  });

  it("matches name, project path, and schedule words case-insensitively", () => {
    const weekly = routine({
      id: "weekly",
      name: "Friday report",
      schedule: { kind: "cron", expr: "0 9 * * 5" },
      destination: { projectCwd: "/home/me/Reports", workspace: "checkout" },
    });
    const set = [...all, weekly];
    expect(ids(visibleRoutines(set, runs, query({ query: "friday" })))).toEqual(["weekly"]);
    expect(ids(visibleRoutines(set, runs, query({ query: "reports" })))).toEqual(["weekly"]);
    expect(ids(visibleRoutines(set, runs, query({ query: "fri at 09:00" })))).toEqual(["weekly"]);
    expect(ids(visibleRoutines(set, runs, query({ query: "digest" })))).toEqual(["evening"]);
    expect(visibleRoutines(set, runs, query({ query: "nothing matches" }))).toEqual([]);
  });
});

describe("failed filter, zone formatters, and quick-run guard (#1448)", () => {
  it("filters failed routines by consecutive failure streak (skipped/running preserve, on-time/late reset)", () => {
    const broken = routine({ id: "broken", name: "Broken" });
    const skippedAfterFail = routine({ id: "skipped-fail", name: "Skipped after fail" });
    const recovered = routine({ id: "recovered", name: "Recovered" });
    const lateRecovered = routine({ id: "late-recovered", name: "Late recovered" });
    const clean = routine({ id: "clean", name: "Clean" });
    const list = [broken, skippedAfterFail, recovered, lateRecovered, clean];
    const history: RoutineRunRow[] = [
      run({ id: "r1", routineId: "broken", firedAtMs: 300, outcome: "failed" }),
      run({ id: "r2", routineId: "broken", firedAtMs: 200, outcome: "failed" }),
      run({ id: "r3", routineId: "skipped-fail", firedAtMs: 400, outcome: "running" }),
      run({ id: "r4", routineId: "skipped-fail", firedAtMs: 300, outcome: "skipped" }),
      run({ id: "r5", routineId: "skipped-fail", firedAtMs: 200, outcome: "failed" }),
      run({ id: "r6", routineId: "recovered", firedAtMs: 300, outcome: "on-time" }),
      run({ id: "r7", routineId: "recovered", firedAtMs: 200, outcome: "failed" }),
      run({ id: "r8", routineId: "late-recovered", firedAtMs: 300, outcome: "late" }),
      run({ id: "r9", routineId: "late-recovered", firedAtMs: 200, outcome: "failed" }),
    ];
    expect(ids(visibleRoutines(list, history, query({ filter: "failed", sort: "name" })))).toEqual([
      "broken",
      "skipped-fail",
    ]);
  });

  it("formatWhenInZone reflects the target timezone and DST transitions rather than local clock", () => {
    // 2026-10-31T13:00Z is 09:00 EDT in America/New_York; 2026-11-01T14:00Z is 09:00 EST.
    const edt = formatWhenInZone(Date.UTC(2026, 9, 31, 13, 0), "America/New_York");
    const est = formatWhenInZone(Date.UTC(2026, 10, 1, 14, 0), "America/New_York");
    const utc = formatWhenInZone(Date.UTC(2026, 9, 31, 13, 0), "UTC");
    expect(edt).toContain("09:00");
    expect(est).toContain("09:00");
    expect(edt).not.toBe(est);
    expect(utc).toContain("13:00");
    expect(utc).toContain("UTC");
  });

  it("availableTimeZones always includes UTC and valid extras while ignoring invalid ones", () => {
    const zones = availableTimeZones(["Etc/GMT+5", "Not/AZone"]);
    expect(zones).toContain("UTC");
    expect(zones).toContain("Etc/GMT+5");
    expect(zones).not.toContain("Not/AZone");
  });

  it("routineQuickRunNeedsConfirm covers enabled/paused x pre/post hooks matrix", () => {
    const base = routine({ id: "r", enabled: true, scripts: { pre: "", post: "" } });
    expect(routineQuickRunNeedsConfirm(base)).toBeNull();
    expect(routineQuickRunNeedsConfirm({ ...base, enabled: false })).toEqual({
      paused: true,
      hasPreHook: false,
      hasPostHook: false,
    });
    expect(routineQuickRunNeedsConfirm({ ...base, scripts: { pre: "echo hi", post: "" } })).toEqual({
      paused: false,
      hasPreHook: true,
      hasPostHook: false,
    });
    expect(routineQuickRunNeedsConfirm({ ...base, scripts: { pre: "", post: "echo done" } })).toEqual({
      paused: false,
      hasPreHook: false,
      hasPostHook: true,
    });
    expect(routineQuickRunNeedsConfirm({ ...base, enabled: false, scripts: { pre: "a", post: "b" } })).toEqual({
      paused: true,
      hasPreHook: true,
      hasPostHook: true,
    });
  });
});

describe("run observability formatters and passive drift (#1449)", () => {
  it("formatRunDuration formats sub-second, seconds, minutes, hours, clamps negative, and returns null when unknown", () => {
    expect(formatRunDuration(10_000)).toBeNull();
    expect(formatRunDuration(10_000, 9_000)).toBe("<1s");
    expect(formatRunDuration(10_000, 10_400)).toBe("<1s");
    expect(formatRunDuration(10_000, 42_000)).toBe("32s");
    expect(formatRunDuration(0, 60_000)).toBe("1m");
    expect(formatRunDuration(0, 134_000)).toBe("2m 14s");
    expect(formatRunDuration(0, 3_600_000)).toBe("1h");
    expect(formatRunDuration(0, 3_900_000)).toBe("1h 5m");
    expect(formatRunDuration(10_000, undefined, 25_000)).toBe("15s");
  });

  it("formatRunSpend handles USD, AI Credits (with/without +), premium reqs only, and returns null for zero totals", () => {
    expect(formatRunSpend(null)).toBeNull();
    expect(formatRunSpend({ cost: 0, aiuNano: 0, aiuUnknownCalls: 0, premiumRequests: 0 })).toBeNull();
    expect(formatRunSpend({ cost: 0.0421, aiuNano: 0, aiuUnknownCalls: 0, premiumRequests: 0 })).toBe("$0.0421");
    expect(formatRunSpend({ cost: 0, aiuNano: 1_500_000_000, aiuUnknownCalls: 0, premiumRequests: 2 })).toBe(
      "1.50 AI Credits",
    );
    expect(formatRunSpend({ cost: 0, aiuNano: 500_000_000, aiuUnknownCalls: 1, premiumRequests: 1 })).toBe(
      "0.50+ AI Credits",
    );
    expect(formatRunSpend({ cost: 0.12, aiuNano: 1_000_000_000, aiuUnknownCalls: 0, premiumRequests: 0 })).toBe(
      "$0.1200 · 1.00 AI Credits",
    );
    expect(formatRunSpend({ cost: 0, aiuNano: 0, aiuUnknownCalls: 0, premiumRequests: 1 })).toBe("1 premium req");
    expect(formatRunSpend({ cost: 0, aiuNano: 0, aiuUnknownCalls: 0, premiumRequests: 4 })).toBe("4 premium reqs");
  });

  it("resolveRunSpend prefers persisted run.spend over summary.spend and ignores summary on pruned rows", () => {
    const persisted = { cost: 0.05, aiuNano: 0, aiuUnknownCalls: 0, premiumRequests: 0 };
    const liveTotals = {
      requests: 3,
      input: 100,
      output: 50,
      reasoning: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 150,
      cost: 0.99,
      aiuNano: 0,
      aiuUnknownCalls: 0,
      premiumRequests: 0,
    };
    const summary = { spend: liveTotals } as unknown as SessionSummary;
    expect(resolveRunSpend(run({ routineId: "r", tabId: "t1", spend: persisted }), summary)).toBe(persisted);
    expect(resolveRunSpend(run({ routineId: "r", tabId: "t1", pruned: false }), summary)).toBe(liveTotals);
    expect(resolveRunSpend(run({ routineId: "r", tabId: "t1", pruned: true }), summary)).toBeNull();
    expect(resolveRunSpend(run({ routineId: "r", tabId: "t1", pruned: true, spend: persisted }), summary)).toBe(persisted);
  });

  it("passiveDriftCount uses newest fire with addedLaterCount and clears once reviewed after that fire", () => {
    const tFire = Date.UTC(2026, 10, 20, 8, 0);
    const beforeReview = routine({
      id: "r",
      toolPolicy: { allow: [], deny: [], lastReviewedAt: new Date(tFire - 60_000).toISOString(), reviewedCatalog: [] },
    });
    const afterReview = routine({
      id: "r",
      toolPolicy: { allow: [], deny: [], lastReviewedAt: new Date(tFire + 60_000).toISOString(), reviewedCatalog: [] },
    });
    const history: RoutineRunRow[] = [
      // Newest run was skipped before catalog compile (addedLaterCount omitted)
      run({ id: "skip", routineId: "r", firedAtMs: tFire + 10_000, outcome: "skipped" }),
      // Last compiled fire had 3 addedLater tools
      run({ id: "compiled", routineId: "r", firedAtMs: tFire, outcome: "on-time", addedLaterCount: 3 }),
    ];
    expect(passiveDriftCount(beforeReview, history)).toBe(3);
    expect(passiveDriftCount(afterReview, history)).toBe(0);
    expect(
      passiveDriftCount(beforeReview, [run({ id: "clean", routineId: "r", firedAtMs: tFire, addedLaterCount: 0 })]),
    ).toBe(0);
  });

  it("reasonLabel falls back to raw code on version skew, outcomeDisplay neutralizes stopped, and liveRoutineRuns filters/sorts", () => {
    expect(reasonLabel("stopped")).toBe("Stopped by user");
    expect(reasonLabel("pre-script-timeout")).toBe("Pre-run script timed out");
    expect(reasonLabel("future-host-code" as RoutineRunReasonCode)).toBe("future-host-code");
    expect(outcomeDisplay({ outcome: "failed", reasonCode: "stopped" })).toEqual({ label: "Stopped", tone: "neutral" });
    expect(outcomeDisplay({ outcome: "failed", reasonCode: "error" })).toEqual({ label: "Failed", tone: "rose" });

    const live = liveRoutineRuns([
      run({ id: "done", routineId: "r", firedAtMs: 500, outcome: "on-time", tabId: "t0" }),
      run({ id: "old", routineId: "r", firedAtMs: 100, outcome: "running", tabId: "t1" }),
      run({ id: "new", routineId: "r", firedAtMs: 300, outcome: "waiting-approval", tabId: "t2" }),
      run({ id: "pruned", routineId: "r", firedAtMs: 400, outcome: "running", tabId: "t3", pruned: true }),
      run({ id: "no-tab", routineId: "r", firedAtMs: 450, outcome: "running", tabId: null }),
    ]);
    expect(live.map((r) => r.id)).toEqual(["new", "old"]);
  });
});
