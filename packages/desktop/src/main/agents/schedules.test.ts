import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AgentStore } from "@omp-ui/core/agents/store";
import type { Actor, AgentIntent, AgentRef, AgentScheduleInput, Command } from "@omp-ui/core/agents/types";
import { nextRunAfter } from "@omp-ui/core/scheduled-prompt";
import { AgentSchedules } from "./schedules";

const actor: Actor = { kind: "operator", id: "operator" };
const start = Date.parse("2026-03-08T04:00Z");
const hour = 3_600_000;
const hourly: AgentScheduleInput = { timeZone: "UTC", schedule: { kind: "cron", expr: "@hourly" }, enabled: true, locked: true };
let dir: string;
let store: AgentStore;
let ref: AgentRef;
let itemId: string;
let clock: AgentSchedules;
let enabled: boolean;

function open(hostId: string) {
  store = new AgentStore({ registryDir: dir, hostId });
  clock = new AgentSchedules({ store, now: () => Date.now(), routinesEnabled: () => enabled });
}

function submit(intent: AgentIntent, expectedRevision: number) {
  return store.apply(actor, { intent, requestId: randomUUID(), expectedRevision, target: ref }, Date.now());
}

function schedule() {
  return store.snapshot(actor, { page: "schedules", ref, itemId }).schedules[0];
}

function executions() {
  return store.db.prepare("SELECT id,scheduleId,scheduleRevision,slot,status FROM executions WHERE itemId=? ORDER BY rowid").all(itemId);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(start);
  dir = mkdtempSync(join(tmpdir(), "agent-clock-"));
  enabled = true;
  const hostId = randomUUID();
  open(hostId);
  const agent = store.apply(actor, { requestId: randomUUID(), expectedRevision: 0, target: null,
    intent: { kind: "create", name: "Clock", avatar: "C", purpose: "Checks", modelId: null, timeZone: "UTC" } }, start);
  ref = { hostId, agentId: agent.id };
  itemId = submit({ kind: "manageItem", action: "assign", value: {
    summary: "Check status", quote: "Monitor status", condition: null, urgent: false, dueAt: null,
  } }, 0).id;
});

afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
  vi.useRealTimers();
});

it.each([
  ["America/New_York", "2026-03-08T04:00Z", "30 2 * * *", "2026-03-08T07:00Z", "2026-03-08T02:30"],
  ["Europe/Berlin", "2026-03-28T23:00Z", "10,20 2 * * *", "2026-03-29T01:00Z", "2026-03-29T02:10"],
  ["Australia/Lord_Howe", "2026-10-03T14:30Z", "15 2 * * *", "2026-10-03T15:30Z", "2026-10-04T02:15"],
  ["Pacific/Apia", "2011-12-29T18:00Z", "15 2 * * *", "2011-12-30T10:00Z", "2011-12-30T02:15"],
])("shifts a missing %s minute to the first valid instant, retaining the local key", async (timeZone, after, expr, due, slot) => {
  vi.setSystemTime(Date.parse(after));
  const value: AgentScheduleInput = { ...hourly, timeZone, schedule: { kind: "cron", expr } };
  const preview = await clock.submit(actor, { requestId: randomUUID(), expectedRevision: 0, target: ref,
    intent: { kind: "manageSchedule", action: "dryRun", itemId, value } });
  expect(preview.reason).toContain(new Date(due).toISOString());
  expect(schedule()).toBeUndefined();
  const receipt = clock.upsertSchedule(ref, itemId, value, 0);
  expect(schedule()?.nextAt).toBe(Date.parse(due));
  clock.tick(Date.parse(due) - 1);
  expect(executions()).toEqual([]);
  clock.tick(Date.parse(due));
  expect(executions()).toMatchObject([{ scheduleId: receipt.id, scheduleRevision: 1, slot, status: "prepared" }]);
  if (timeZone === "America/New_York") expect(nextRunAfter(value.schedule, timeZone, Date.parse(after))).toBe(Date.parse("2026-03-08T07:30Z"));
});

it.each([
  ["America/New_York", "2026-11-01T05:30Z", "30 1 * * *", "2026-11-01T01:30"],
  ["Europe/Berlin", "2026-10-25T00:30Z", "30 2 * * *", "2026-10-25T02:30"],
])("uses only the first pass of a repeated hour in %s even after restart", (timeZone, due, expr, slot) => {
  const first = Date.parse(due);
  vi.setSystemTime(first - hour);
  const value: AgentScheduleInput = { ...hourly, timeZone, schedule: { kind: "cron", expr } };
  clock.upsertSchedule(ref, itemId, value, 0);
  expect(schedule()?.nextAt).toBe(first);
  clock.tick(first);
  store.db.exec("UPDATE executions SET status='delivered'");
  store.close();
  vi.setSystemTime(first + hour / 2);
  open(ref.hostId);
  clock.tick(first + hour);
  expect(executions()).toMatchObject([{ slot, status: "delivered" }]);
  clock.upsertSchedule(ref, itemId, value, 1);
  expect(schedule()?.nextAt).toBe(first + 25 * hour);
});

it("folds restart backlog, deduplicates stale pointers and skips overlapping and expired checks", () => {
  clock.upsertSchedule(ref, itemId, hourly, 0);
  store.close();
  const late = start + 80 * hour;
  vi.setSystemTime(late);
  open(ref.hostId);
  clock.tick(late);
  expect(schedule()?.nextAt).toBe(late + hour);
  clock.tick(late + hour);
  expect(executions()).toMatchObject([{ status: "prepared" }]);
  store.db.exec("UPDATE executions SET status='delivered'");
  store.db.prepare("UPDATE schedules SET nextAt=?").run(start + hour);
  clock.tick(late);
  expect(executions()).toMatchObject([{ status: "delivered" }]);
  submit({ kind: "manageItem", action: "edit", itemId, value: {
    summary: "Send report", quote: "By noon", condition: null, urgent: false, dueAt: late + hour,
  } }, 1);
  clock.tick(late + 3 * hour);
  expect(executions()).toMatchObject([{ status: "delivered" }]);
  expect(store.snapshot(actor, { page: "activity", ref }).activity[0]?.event).toBe("schedule:obsolete");
});

it("does not dispatch a report that expired after the occurrence was durably prepared", () => {
  submit({ kind: "manageItem", action: "edit", itemId, value: {
    summary: "Report", quote: "Before noon", dueAt: start + hour, urgent: false, condition: null,
  } }, 1);
  clock.upsertSchedule(ref, itemId, { ...hourly, schedule: { kind: "once", atMs: start + 30_000 } }, 0);
  clock.tick(start + 30_000);
  expect(executions()).toMatchObject([{ status: "prepared" }]);
  store.close();
  open(ref.hostId);
  clock.tick(start + 2 * hour);
  expect(executions()).toMatchObject([{ status: "cancelled" }]);
});

it("keeps manual requests idempotent, tagged and off the automatic cadence", async () => {
  const scheduleId = clock.upsertSchedule(ref, itemId, hourly, 0).id;
  const run: Command = { target: ref, requestId: randomUUID(), expectedRevision: 1, intent: { kind: "manageSchedule", action: "run", itemId } };
  const manual = await clock.submit(actor, run);
  expect(await clock.submit(actor, run)).toMatchObject({ status: "duplicate", id: manual.id });
  expect(await clock.submit(actor, { ...run, requestId: randomUUID() })).toMatchObject({ status: "blocked" });
  expect(executions()).toMatchObject([{ id: manual.id, scheduleId, scheduleRevision: 1, slot: expect.stringMatching(/^manual:/) }]);
  expect(schedule()?.nextAt).toBe(start + hour);
  expect(await clock.submit(actor, { ...run, requestId: randomUUID(), intent: { kind: "manageSchedule", action: "stop", itemId } }))
    .toMatchObject({ status: "accepted", revision: 2 });
  clock.tick(start + 2 * hour);
  expect(executions()).toMatchObject([{ status: "cancelled" }]);
  expect(schedule()).toMatchObject({ enabled: false, nextAt: null });
});

it("withdraws a previously prepared manual run when Routines turns off", async () => {
  clock.upsertSchedule(ref, itemId, hourly, 0);
  await clock.submit(actor, { target: ref, requestId: randomUUID(), expectedRevision: 1,
    intent: { kind: "manageSchedule", action: "run", itemId } });
  enabled = false;
  clock.tick(start);
  expect(executions()).toMatchObject([{ status: "cancelled" }]);
  expect(clock.permits(itemId)).toBe(false);
});

it("parks across Routines-off restart and resumes only future slots on either gate", async () => {
  clock.upsertSchedule(ref, itemId, hourly, 0);
  enabled = false;
  clock.tick(start + 100);
  store.close();
  open(ref.hostId);
  expect(await clock.submit(actor, { target: ref, requestId: randomUUID(), expectedRevision: 1,
    intent: { kind: "manageSchedule", action: "run", itemId } })).toMatchObject({ status: "blocked" });
  expect(clock.upsertSchedule(ref, itemId, hourly, 1).status).toBe("blocked");
  enabled = true;
  clock.tick(start + 3 * hour);
  expect(schedule()?.nextAt).toBe(start + 4 * hour);
  submit({ kind: "pause" }, 1);
  clock.tick(start + 5 * hour);
  vi.setSystemTime(start + 6 * hour);
  submit({ kind: "resume" }, 2);
  expect(schedule()?.nextAt).toBe(start + 7 * hour);
  expect(executions()).toEqual([]);
  clock.tick(start + 7 * hour);
  expect(executions()).toMatchObject([{ status: "prepared" }]);
});

it("fires once at the exact instant and blocks stale edits, agent overrides, and restoring deleted rows", async () => {
  const once: AgentScheduleInput = { ...hourly, schedule: { kind: "once", atMs: start + 42 } };
  expect(clock.upsertSchedule(ref, itemId, { ...once, timeZone: "invalid" }, 0).status).toBe("blocked");
  clock.upsertSchedule(ref, itemId, once, 0);
  expect(clock.upsertSchedule(ref, itemId, hourly, 0).status).toBe("conflict");
  const edit = (expectedRevision: number) => clock.submit({ kind: "agent", id: ref.agentId }, { target: ref,
    expectedRevision, requestId: randomUUID(), intent: { kind: "manageSchedule", action: "upsert", itemId, value: hourly } });
  expect((await edit(1)).status).toBe("blocked");
  clock.tick(start + 42);
  clock.tick(start + hour);
  expect(executions()).toMatchObject([{ status: "prepared" }]);
  expect(schedule()).toMatchObject({ enabled: false, nextAt: null });
  submit({ kind: "manageSchedule", itemId, action: "delete" }, 1);
  expect((await edit(0)).status).toBe("blocked");
  expect(schedule()).toBeUndefined();
});
