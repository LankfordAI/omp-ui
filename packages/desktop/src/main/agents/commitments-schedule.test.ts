import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { AgentStore } from "@omp-ui/core/agents/store";
import type { Actor, AgentIntent, AgentRef, Command } from "@omp-ui/core/agents/types";
import { Commitments } from "./commitments";
import { AgentSchedules } from "./schedules";

const operator: Actor = { kind: "operator", id: "workspace" };
const briefing = "Please brief me every weekday at 09:00 America/New_York.";
const start = Date.UTC(2031, 1, 1, 9); // Saturday
let directory: string;
let store: AgentStore;
let work: Commitments;
let ref: AgentRef;
let now: number;
let enabled: boolean;

function open() {
  store = new AgentStore({ registryDir: directory, hostId: ref.hostId });
  work = new Commitments(store, () => now, () => enabled);
}
function page() {
  return store.snapshot(operator, { page: "agent", ref });
}
function command(intent: AgentIntent, expectedRevision = page().agents[0]!.revision): Command {
  return { requestId: randomUUID(), target: ref, expectedRevision, intent };
}
function submit(intent: AgentIntent, revision?: number) {
  return work.submit(operator, command(intent, revision));
}
function turn(contextIds?: string[]) {
  submit({ kind: "send", text: "Move the status check to 10:30 on weekdays", ...(contextIds ? { contextIds } : {}) });
  return store.claimDue(now, 1)[0]!;
}
function assignment(action: "assign" | "suggest" = "assign") {
  return submit({ kind: "manageItem", action, value: { summary: "Check status", quote: "Keep checking status",
    dueAt: null, urgent: false, condition: null } }, 0).id;
}
function manual(itemId: string, locked: boolean, revision = 0) {
  return submit({ kind: "manageSchedule", action: "upsert", itemId, value: { timeZone: "Asia/Tokyo", enabled: true,
    locked, schedule: { kind: "cron", expr: "0 9 * * 1-5" } } }, revision);
}
const plan = (itemId: string, schedule = "30 10 * * 1-5") => ({ kind: "schedule" as const, itemId, schedule });

beforeEach(() => {
  now = start;
  enabled = true;
  directory = mkdtempSync(join(tmpdir(), "agent-plan-"));
  ref = { hostId: randomUUID(), agentId: "" };
  open();
  ref.agentId = store.apply(operator, { requestId: randomUUID(), target: null, expectedRevision: 0,
    intent: { kind: "create", name: "Duty", avatar: "D", purpose: "Briefings", modelId: null, timeZone: "UTC" } }, now).id;
  submit({ kind: "edit", patch: { dailyCalls: 5, dailyTokens: 500_000 } });
});

afterEach(() => {
  store.close();
  rmSync(directory, { recursive: true, force: true });
});

it("records the operator quote and one zoned weekday clock, replaying neither send nor slot", () => {
  const cmd = command({ kind: "send", text: briefing });
  const receipt = work.submit(operator, cmd);
  expect(receipt.reason).toContain("Undo");
  store.close();
  open();
  expect(work.submit(operator, cmd)).toEqual({ ...receipt, status: "duplicate" });
  expect(page().items).toMatchObject([{ id: receipt.itemId, state: "active", quote: briefing, dueAt: null, nextCheck: null }]);
  now = Date.UTC(2031, 1, 3, 14);
  expect(page().schedules).toMatchObject([{ itemId: receipt.itemId, timeZone: "America/New_York", nextAt: now,
    enabled: true, locked: false, schedule: { kind: "cron", expr: "0 9 * * 1-5" } }]);
  const clock = new AgentSchedules({ store, now: () => now, routinesEnabled: () => enabled });
  clock.tick(now - 1);
  expect(store.claimDue(now - 1, 1)).toEqual([]);
  clock.tick(now);
  clock.tick(now);
  expect(store.claimDue(now, 1)).toMatchObject([{ kind: "check", itemId: receipt.itemId, input: expect.stringMatching(/briefing/i) }]);
  expect(page().schedules[0]?.nextAt).toBe(Date.UTC(2031, 1, 4, 14));
});

it("rolls the assignment, acknowledgment and receipt back when the clock cannot commit", () => {
  const cmd = command({ kind: "send", text: "Send me a weekday briefing at 8:30 AM UTC" });
  store.db.exec("CREATE TEMP TRIGGER interrupt BEFORE INSERT ON schedules BEGIN SELECT RAISE(ABORT,'interrupted'); END");
  expect(() => work.submit(operator, cmd)).toThrow(/interrupted/);
  expect(page().items).toEqual([]);
  expect(store.snapshot(operator, { page: "thread", ref }).messages).toEqual([]);
  store.db.exec("DROP TRIGGER interrupt");
  expect(work.submit(operator, cmd).status).toBe("accepted");
  expect(page().schedules).toMatchObject([{ schedule: { expr: "30 8 * * 1-5" } }]);
});

it("asks rather than inferring an absent or ambiguous zone, time, authority or allowance", () => {
  for (const text of ["Brief me every weekday at 09:00", "Brief me weekdays at 9 EST", "Schedule a weekday briefing at 25:00 UTC",
    "Brief me every weekday at 9am Mars/Base", `${briefing}\nSend it to the team`]) {
    expect(submit({ kind: "send", text }).reason).toContain("Nothing scheduled");
  }
  expect(work.submit({ kind: "peer", id: randomUUID() }, command({ kind: "send", text: briefing })).status).toBe("blocked");
  enabled = false;
  expect(submit({ kind: "send", text: briefing }).reason).toMatch(/Routines disabled/);
  enabled = true;
  submit({ kind: "edit", patch: { dailyTokens: 0 } });
  expect(submit({ kind: "send", text: briefing }).reason).toMatch(/budget/);
  submit({ kind: "pause" });
  expect(submit({ kind: "send", text: briefing }).reason).toMatch(/not active/);
  expect(page().items).toEqual([]);
  expect(page().schedules).toEqual([]);
  expect(store.claimDue(now, 1)).toEqual([]);
});

it("does not use the direct turn's allowance to arm an autonomous clock", () => {
  const itemId = assignment();
  submit({ kind: "edit", patch: { dailyCalls: 0 } });
  const run = turn();
  expect(() => work.invoke(run, plan(itemId), [])).toThrow(/budget/);
  expect(page().schedules).toEqual([]);
});

it("requires acceptance before the direct turn, even when acceptance lands before invocation", () => {
  const itemId = assignment("suggest");
  const run = turn();
  submit({ kind: "manageItem", action: "accept", itemId }, 1);
  expect(() => work.invoke(run, plan(itemId), [])).toThrow(/changed/);
  expect(page().schedules).toEqual([]);
});

it("creates a clock only for previously accepted work, never the other suggestion or a one-shot reminder", () => {
  const itemId = assignment("suggest");
  const assigned = assignment();
  submit({ kind: "manageItem", action: "accept", itemId }, 1);
  const reminder = submit({ kind: "send", text: "Remind me in 5 minutes to call Pam" });
  const run = turn();
  work.invoke(run, { kind: "suggest", text: "Read mail" }, []);
  const suggestion = page().items.find(i => i.state === "suggested")!;
  for (const id of [suggestion.id, reminder.itemId!, randomUUID()]) {
    expect(() => work.invoke(run, plan(id), [])).toThrow(/unavailable/);
  }
  for (const expr of ["constructor", "* * * * *", "0,10 9 * * *", "0 * * * *", "0 8 31 2 *"]) {
    expect(() => work.invoke(run, plan(assigned, expr), [])).toThrow(/cron|limits|occurrence/);
  }
  work.invoke(run, plan(itemId), []);
  expect(page().schedules).toMatchObject([{ itemId, revision: 1, timeZone: "UTC", schedule: { expr: "30 10 * * 1-5" } }]);
  expect(page().items.find(i => i.id === reminder.itemId)?.nextCheck).toBe(start + 300_000);
});

it("adjusts an unlocked clock in place without changing the operator's zone", () => {
  const itemId = assignment();
  const original = manual(itemId, false);
  const run = turn();
  work.invoke(run, plan(itemId), []);
  expect(page().schedules).toMatchObject([{ id: original.id, revision: 2, itemId, timeZone: "Asia/Tokyo",
    enabled: true, locked: false, schedule: { expr: "30 10 * * 1-5" }, nextAt: Date.UTC(2031, 1, 3, 1, 30) }]);
  expect(page().items).toMatchObject([{ id: itemId, state: "active", nextCheck: null }]);
  expect(() => work.invoke(run, plan(itemId, "0 9 * * *"), [])).toThrow(/changed/);
});

it.each(["pause", "delete", "stop", "lock", "itemPause", "busy"] as const)("honors operator %s before a fresh direct turn", action => {
  const itemId = assignment();
  manual(itemId, action === "lock");
  if (action === "itemPause") submit({ kind: "manageItem", action: "pause", itemId }, 1);
  else if (action !== "lock") submit({ kind: "manageSchedule", action: action === "busy" ? "run" : action, itemId }, 1);
  store.close();
  open();
  const before = page().schedules;
  const run = turn();
  expect(() => work.invoke(run, plan(itemId), [])).toThrow(/unavailable/);
  expect(page().schedules).toEqual(before);
});

it("rejects stale same-tick edits, a closed gate, borrowed data and expired leases", () => {
  const itemId = assignment();
  const run = turn();
  enabled = false;
  expect(() => work.invoke(run, plan(itemId), [])).toThrow(/disabled/);
  enabled = true;
  expect(() => work.invoke(run, plan(itemId), [randomUUID()])).toThrow(/review/);
  manual(itemId, false);
  expect(() => work.invoke(run, plan(itemId), [])).toThrow(/changed/);
  now += 300_001;
  expect(() => work.invoke(run, plan(itemId), [])).toThrow(/authorized/);
  expect(page().schedules).toMatchObject([{ revision: 1, schedule: { expr: "0 9 * * 1-5" } }]);
});

it("does not empower a context-bearing turn or discovery to schedule accepted work", () => {
  const itemId = assignment();
  const run = turn([randomUUID()]);
  expect(() => work.invoke(run, plan(itemId), [])).toThrow(/review/);
  store.db.prepare("UPDATE executions SET kind='discovery' WHERE id=?").run(run.id);
  expect(() => work.invoke({ ...run, kind: "discovery" }, plan(itemId), [])).toThrow(/review/);
  expect(page().schedules).toEqual([]);
});
