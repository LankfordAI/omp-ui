import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AgentStore, hash } from "@omp-ui/core/agents/store";
import type { AgentCondition, AgentIntent, AgentRef, Execution } from "@omp-ui/core/agents/types";
import { ChannelAlerts } from "./channel-alerts";
import { Commitments } from "./commitments";
import { AgentCoordinator, KnownAgentFailure } from "./coordinator";
import type { Snapshot } from "./coordinator-checks";
import { AgentSchedules } from "./schedules";
import { AgentSources, eventResourceId } from "./sources";

const noon = Date.parse("2026-12-16T12:00:00Z");
const minute = 60_000;
const operator = { kind: "operator", id: "owner" } as const;
const hostId = randomUUID();
let registryDir: string;
let store: AgentStore;
let coordinator: AgentCoordinator;
let ref: AgentRef;
let privateSession: boolean;
let permitted: boolean;
const schedule = vi.fn<(now: number) => void>();
const run = vi.fn<(execution: Execution, signal: AbortSignal) => Promise<{ reply: string; sources: string[] }>>();
const read = vi.fn<(agentId: string, grantId: string, signal: AbortSignal) => Promise<Snapshot>>();

function open(pollAlerts?: () => void) {
  store = new AgentStore({ registryDir, hostId });
  coordinator = new AgentCoordinator({ store, now: Date.now, run, read, changed: vi.fn(), schedule, pollAlerts,
    routinesEnabled: () => true, isPrivateSession: () => privateSession, permits: () => permitted });
}
function apply(intent: AgentIntent, expected?: number) {
  const target = intent.kind === "create" ? null : ref;
  const expectedRevision = expected ?? Number(store.db.prepare("SELECT revision FROM agents WHERE id=?").get(ref.agentId)?.revision);
  const receipt = store.apply(operator, { requestId: randomUUID(), expectedRevision, target, intent }, Date.now());
  expect(receipt.status, receipt.reason ?? intent.kind).toBe("accepted");
  return receipt.id;
}
function create(allowed = true, discovery = false) {
  const agentId = apply({ kind: "create", name: "Atlas", avatar: "A", purpose: "Monitor", timeZone: "UTC", modelId: null }, 0);
  ref = { hostId, agentId };
  if (allowed) apply({ kind: "edit", patch: { dailyCalls: 2, dailyTokens: 200_000, discovery } });
  return ref;
}
function grant(eventResource?: string) {
  return apply({ kind: "grant", grant: { source: eventResource ? "event" : "project", resourceId: eventResource ?? randomUUID(),
    verb: "read", fields: ["text"], effect: "allow", expiresAt: null } });
}
function assign(condition: AgentCondition | null, dueAt = Date.now(), urgent = false) {
  return apply({ kind: "manageItem", action: "assign", value: { summary: "Follow up", quote: "Review responses",
    dueAt, condition, urgent } }, 0);
}
function messages() {
  return store.snapshot(operator, { page: "thread", ref }).messages.filter(m => m.role === "agent");
}
function item(itemId: string) {
  return store.snapshot(operator, { page: "queue", ref, itemId }).items[0]!;
}
function advance(ms = 0) {
  vi.setSystemTime(Date.now() + ms);
  return coordinator.tick(Date.now());
}

beforeEach(() => {
  vi.useFakeTimers({ now: noon });
  registryDir = mkdtempSync(join(tmpdir(), "omp-coordinator-"));
  schedule.mockReset();
  run.mockReset().mockResolvedValue({ reply: "Done", sources: [] });
  read.mockReset().mockResolvedValue({ text: "Pending", digest: hash("Pending"), at: noon - minute });
  privateSession = false;
  permitted = true;
  open();
  create();
});
afterEach(async () => {
  await coordinator.dispose();
  store.close();
  vi.useRealTimers();
  rmSync(registryDir, { recursive: true, force: true });
});

it("coalesces observations across predicates and overlapping ticks without early reminders", async () => {
  const grantId = grant();
  const due = noon + 20 * minute;
  const pending = assign({ grantId, op: "missing", value: "Confirmed" }, due);
  const answered = assign({ grantId, op: "missing", value: "Pending" }, due);
  const found = assign({ grantId, op: "contains", value: "Pending" }, due);
  await Promise.all([advance(), advance()]);
  expect(read).toHaveBeenCalledTimes(1);
  expect(item(pending)).toMatchObject({ state: "active", nextCheck: due });
  expect(item(answered)).toMatchObject({ state: "resolved", result: "Reply received" });
  expect(item(found).state).toBe("resolved");
  expect(messages()).toHaveLength(1);
  await advance(20 * minute - 1);
  expect(read).toHaveBeenCalledTimes(1);
  await advance(1);
  await advance(20 * minute);
  expect(item(pending).state).toBe("resolved");
  expect(messages().map(m => m.sources)).toEqual([[grantId], [grantId]]);
  expect(run).not.toHaveBeenCalled();
});

it("never treats unavailable evidence as absence, even overdue after restart", async () => {
  const grantId = grant();
  const id = assign({ grantId, op: "missing", value: "Reply" });
  read.mockRejectedValueOnce(new Error("untrusted adapter error"));
  await advance();
  expect(item(id)).toMatchObject({ state: "active", result: expect.stringMatching(/unavailable/) });
  expect(messages()).toEqual([]);
  await coordinator.dispose();
  store.close();
  open();
  await coordinator.reconcile();
  await advance(15 * minute);
  await coordinator.reconcile();
  expect(messages()).toMatchObject([{ text: "Follow up" }]);
  expect(item(id).state).toBe("resolved");
  expect(run).not.toHaveBeenCalled();
});

it("keeps a baseline for changed and enforces the persisted minimum spacing", async () => {
  const grantId = grant();
  const id = assign({ grantId, op: "changed", value: "" }, noon + 60 * minute);
  await advance();
  expect(item(id).state).toBe("active");
  assign({ grantId, op: "contains", value: "nothing" }, noon + 60 * minute);
  await advance(14 * minute);
  expect(read).toHaveBeenCalledTimes(1);
  read.mockResolvedValueOnce({ text: "Ready", digest: hash("Ready"), at: Date.now() });
  await advance(minute);
  expect(read).toHaveBeenCalledTimes(2);
  expect(item(id).state).toBe("resolved");
  expect(messages()).toHaveLength(1);
});

it("runs discovery only in local weekday hours and only infers on input change", async () => {
  apply({ kind: "edit", patch: { discovery: true, timeZone: "America/New_York" } });
  await advance();
  grant();
  await advance(); // 07:00 EST
  expect(read).not.toHaveBeenCalled();
  await advance(60 * minute);
  expect(run.mock.calls[0]![0].kind).toBe("discovery");
  await advance(239 * minute);
  expect(read).toHaveBeenCalledTimes(1);
  await advance(minute);
  expect(read).toHaveBeenCalledTimes(2);
  expect(run).toHaveBeenCalledTimes(1);
  vi.setSystemTime(Date.parse("2026-12-19T15:00:00Z"));
  await advance();
  expect(read).toHaveBeenCalledTimes(2);
  read.mockResolvedValue({ text: "Updated", digest: hash("Updated"), at: Date.now() });
  await advance(48 * 60 * minute);
  expect(run).toHaveBeenCalledTimes(2);
});

it("never reads or dispatches autonomously on a zero or partial allowance; paused direct still works", async () => {
  create(false);
  const id = assign({ grantId: grant(), op: "missing", value: "Reply" });
  grant();
  await advance();
  apply({ kind: "edit", patch: { dailyCalls: 2 } });
  await advance();
  expect(read).not.toHaveBeenCalled();
  expect(run).not.toHaveBeenCalled();
  expect(item(id).result).toMatch(/allowance/);
  apply({ kind: "pause" });
  const originSessionId = randomUUID();
  apply({ kind: "send", text: "First question", originSessionId });
  await advance();
  privateSession = true;
  apply({ kind: "send", text: "Next question", originSessionId });
  await advance();
  expect(messages()).toMatchObject([{ originSessionId }, { originSessionId: null }]);
});

it("prioritizes urgent items and holds a third automatic turn until a host slot is free", async () => {
  const ordinary = assign(null);
  const a = create();
  const urgent = assign(null, noon, true);
  create();
  const third = assign(null);
  const release = Promise.withResolvers<void>();
  run.mockImplementationOnce(async () => { await release.promise; return { reply: "urgent", sources: [] }; });
  run.mockImplementationOnce(async () => { await release.promise; return { reply: "next", sources: [] }; });
  const ticking = advance();
  expect(run.mock.calls.map(([e]) => e.itemId)).toEqual([urgent, ordinary]);
  expect(run.mock.calls[0]![0].agentId).toBe(a.agentId);
  release.resolve();
  await ticking;
  expect(item(third).state).toBe("resolved");
});

it("arms one timer for the next deadline and never double-clocks a scheduled item", async () => {
  const scheduled = assign(null, noon + 100);
  apply({ kind: "manageSchedule", action: "upsert", itemId: scheduled,
    value: { enabled: true, locked: false, timeZone: "UTC", schedule: { kind: "once", atMs: noon + 10_000 } } }, 0);
  const ordinary = assign(null, noon + 30_000);
  coordinator.start();
  coordinator.start();
  coordinator.wake();
  expect(vi.getTimerCount()).toBe(1);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(schedule).toHaveBeenCalledWith(noon + 10_000);
  expect(item(scheduled).state).toBe("active");
  expect(item(ordinary).state).toBe("resolved");
  expect(run).toHaveBeenCalledTimes(1);
  await coordinator.dispose();
  expect(vi.getTimerCount()).toBe(0);
});

it.each(["pause", "revoke", "edit", "transfer"] as const)("aborts a started read on %s, discarding its late snapshot", async action => {
  const grantId = grant();
  const id = assign({ grantId, op: "missing", value: "Response" });
  const held = Promise.withResolvers<Snapshot>();
  read.mockReturnValueOnce(held.promise);
  const ticking = advance();
  const signal = read.mock.calls[0]![2];
  if (action === "transfer") permitted = false;
  if (action === "pause") apply({ kind: "pause" });
  if (action === "revoke") apply({ kind: "revoke", grantId }, 1);
  if (action === "edit") apply({ kind: "edit", patch: { purpose: "Changed" } });
  coordinator.wake();
  expect(signal.aborted).toBe(true);
  held.resolve({ text: "", digest: hash(""), at: noon });
  await ticking;
  expect(messages()).toEqual([]);
  expect(item(id).state).not.toBe("resolved");
  expect(store.db.prepare("SELECT status FROM executions WHERE itemId=?").get(id)?.status).toBe("cancelled");
});

it.each(["blocked", "unknown", "private"])("correlates a %s failure without leaking to another session", async mode => {
  const originSessionId = randomUUID();
  const executionId = apply({ kind: "send", text: "Check status", originSessionId });
  privateSession = mode === "private";
  run.mockRejectedValueOnce(mode === "blocked" ? new KnownAgentFailure("not dispatched") : new Error("lost response"));
  await advance();
  await advance();
  const notices = store.snapshot(operator, { page: "thread", ref }).messages.filter(m => m.role === "system");
  expect(notices).toEqual([expect.objectContaining({ id: executionId, originSessionId: privateSession ? null : originSessionId,
    text: expect.stringContaining(mode === "blocked" ? "Agent unavailable" : "Outcome unknown") })]);
});

it("logs a bounded, credential-free cause for an unknown execution failure", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    apply({ kind: "send", text: "Check status" });
    run.mockRejectedValueOnce(new Error("provider token sk-123456789012345678901234567890 rejected"));
    await advance();
    expect(log).toHaveBeenCalledWith(expect.stringContaining("failed: Error: provider token [redacted] rejected"));
    expect(log.mock.calls.flat().join(" ")).not.toContain("sk-123456789012345678901234567890");
  } finally {
    log.mockRestore();
  }
});

it("sanitizes and bounds error names too when the message is empty", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    apply({ kind: "send", text: "Check status" });
    const secretName = new Error("");
    secretName.name = "ProviderError sk-123456789012345678901234567890";
    run.mockRejectedValueOnce(secretName);
    await advance();
    expect(log).toHaveBeenCalledWith(expect.stringContaining("failed: ProviderError [redacted]"));
    expect(log.mock.calls.flat().join(" ")).not.toContain("sk-123456789012345678901234567890");

    log.mockClear();
    apply({ kind: "send", text: "Check status again" });
    const longName = new Error("");
    longName.name = "N".repeat(400);
    run.mockRejectedValueOnce(longName);
    await advance();
    const line = String(log.mock.calls.flat().join(" "));
    expect(line).toContain("failed: " + "N".repeat(100));
    expect(line).not.toContain("N".repeat(201));
  } finally {
    log.mockRestore();
  }
});

it("redacts Telegram, PEM, internal omp-ui, Basic auth, and URL userinfo credentials in failure logs", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const cases: Array<[string, string]> = [
      ["telegram 12345678:AAH1234567890abcdefghijklmnopqrstuvwx failed", "12345678:AAH1234567890abcdefghijklmnopqrstuvwx"],
      ["key -----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEF\n-----END PRIVATE KEY----- bad", "MIIEvQIBADANBgkqhkiG9w0BAQEF"],
      ["bridge ompa_mcp_secret_token_123 and ompui_shr_token_456 failed", "ompa_mcp_secret_token_123"],
      ["auth Basic dXNlcjpzZWNyZXQ= via https://alice:s3cr3t@proxy.example.com/api", "dXNlcjpzZWNyZXQ="],
    ];
    for (const [message, secret] of cases) {
      log.mockClear();
      apply({ kind: "send", text: "Check status" });
      run.mockRejectedValueOnce(new Error(message));
      await advance();
      const line = String(log.mock.calls.flat().join(" "));
      expect(line).toContain("[redacted]");
      expect(line).not.toContain(secret);
      expect(line).not.toContain("ompui_shr_token_456");
      expect(line).not.toContain("s3cr3t");
    }
  } finally {
    log.mockRestore();
  }
});

it("skips unknown-failure logging for KnownAgentFailure and suspended waiting decisions", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    apply({ kind: "send", text: "Known fail" });
    run.mockRejectedValueOnce(new KnownAgentFailure("not dispatched"));
    await advance();
    expect(log).not.toHaveBeenCalled();

    const id = assign(null);
    const commitments = new Commitments(store, Date.now);
    run.mockImplementationOnce(async e => {
      commitments.createDecision(e, { intent: { kind: "lookup", grantId: randomUUID() },
        resourceId: randomUUID(), resourceRevision: 1, evidence: [], deadline: noon + minute });
      throw new Error("RPC released after suspend");
    });
    store.db.prepare("UPDATE items SET dueAt=NULL WHERE id=?").run(id);
    await advance();
    expect(item(id).state).toBe("waiting");
    expect(log).not.toHaveBeenCalled();
  } finally {
    log.mockRestore();
  }
});

it("distinguishes an unacknowledged abort from a confirmed stop and leaves other agents alone", async () => {
  const first = ref;
  apply({ kind: "send", text: "First" });
  create();
  apply({ kind: "send", text: "Second" });
  const held = Promise.withResolvers<{ reply: string; sources: string[] }>();
  run.mockReturnValueOnce(held.promise);
  const ticking = advance();
  expect(await coordinator.cancel(first)).toEqual({ confirmed: 0, pending: 1 });
  expect(run.mock.calls[0]![1].aborted).toBe(true);
  expect(run.mock.calls[1]![1].aborted).toBe(false);
  held.resolve({ reply: "too late", sources: [] });
  await ticking;
  expect(messages()).toMatchObject([{ text: "Done" }]);
  ref = first;
  expect(messages()).toEqual([]);
});

it("preserves a suspended decision, expiring the durable item without a second inference", async () => {
  const id = assign(null);
  const commitments = new Commitments(store, Date.now);
  run.mockImplementationOnce(async e => {
    commitments.createDecision(e, { intent: { kind: "lookup", grantId: randomUUID() },
      resourceId: randomUUID(), resourceRevision: 1, evidence: [], deadline: noon + minute });
    throw new KnownAgentFailure("Waiting for operator decision");
  });
  // The check is due now; the decision deadline is still in the future.
  store.db.prepare("UPDATE items SET dueAt=NULL WHERE id=?").run(id);
  await advance();
  expect(item(id).state).toBe("waiting");
  await advance(minute);
  expect(item(id)).toMatchObject({ state: "blocked", result: "Decision expired" });
  expect(store.snapshot(operator, { page: "queue", ref }).decisions[0]?.verdict).toBe("expired");
  expect(run).toHaveBeenCalledTimes(1);
  expect(messages()).toEqual([]);
});

it("dedupes authenticated events and rechecks a changed observation before sending", async () => {
  new AgentSources({ store, env: {}, projects: () => [] });
  const binding = { id: randomUUID(), agentId: ref.agentId, kind: "event" as const, enabled: true,
    accountId: "inbox", recipientId: "operator", revision: 0 };
  const bindingId = apply({ kind: "manageBinding", action: "connect", binding }, 0);
  const grantId = grant(eventResourceId({ ...binding, id: bindingId, revision: 1 }));
  const itemId = assign({ grantId, op: "missing", value: "Confirmed" });
  const event = { bindingId, bindingRevision: 1, itemId, eventKey: "event-1", text: "Pending", at: noon };
  expect((await coordinator.accept({ ...event, bindingRevision: 2 })).status).toBe("blocked");
  expect((await coordinator.accept({ ...event, itemId: randomUUID() })).status).toBe("blocked");
  expect((await coordinator.accept(event)).status).toBe("accepted");
  expect((await coordinator.accept(event)).status).toBe("duplicate");
  expect((await coordinator.accept({ ...event, text: "Confirmed" })).status).toBe("conflict");
  const held = Promise.withResolvers<Snapshot>();
  read.mockReturnValueOnce(held.promise);
  const ticking = advance();
  await coordinator.accept({ ...event, eventKey: "event-2", text: "Confirmed" });
  held.resolve({ text: "Pending", digest: hash("Pending"), at: noon });
  await ticking;
  expect(item(itemId)).toMatchObject({ state: "resolved", result: "Reply received" });
  expect(messages()).toEqual([]);
});

it("quarantines interrupted claims, never replays an unknown dispatch, and recovers unclaimed work", async () => {
  const id = assign(null);
  const lost = apply({ kind: "send", text: "Interrupted turn" });
  const prepared = apply({ kind: "send", text: "Still prepared" });
  store.claimDue(noon, 1);
  run.mockRejectedValueOnce(new Error("dispatch acknowledgement lost"));
  await coordinator.reconcile();
  await advance();
  await coordinator.reconcile();
  await advance();
  expect(run.mock.calls.map(([e]) => e.id)).toEqual([prepared, expect.any(String)]);
  expect(store.db.prepare("SELECT status FROM executions WHERE id=?").get(lost)?.status).toBe("unknown");
  expect(store.db.prepare("SELECT status FROM executions WHERE id=?").get(prepared)?.status).toBe("unknown");
  expect(item(id).state).toBe("resolved");
});

it("returns an attributed automatic topic result once, only to its original audience", async () => {
  const commitments = new Commitments(store, Date.now);
  run.mockImplementationOnce(async (execution) => {
    commitments.invoke(execution, { kind: "openTopic", text: "Review notes" }, []);
    return { reply: "Started", sources: [] };
  });
  apply({ kind: "send", text: "Review notes" });
  await advance();
  await coordinator.reconcile();
  const topic = store.snapshot(operator, { page: "agent", ref }).threads.find(t => t.kind === "topic")!;
  expect(messages().map(m => m.text)).toEqual(["Started", `Topic: Review notes (${topic.id})\nDone`]);
  expect(store.snapshot(operator, { page: "thread", ref, threadId: topic.id }).messages).toMatchObject([{ text: "Done" }]);
});

it("records both Vacation recurrences in Home, deferring only the routine alert across a restart", async () => {
  const clock = new AgentSchedules({ store, now: Date.now, routinesEnabled: () => true });
  schedule.mockImplementation(now => clock.tick(now));
  apply({ kind: "edit", patch: { vacation: true } });
  const id = apply({ kind: "manageItem", action: "assign", value: { summary: "Hourly", quote: "Report hourly",
    dueAt: null, condition: null, urgent: false } }, 0);
  apply({ kind: "manageSchedule", action: "upsert", itemId: id,
    value: { enabled: true, locked: true, timeZone: "UTC", schedule: { kind: "cron", expr: "@hourly" } } }, 0);
  const alerts = new ChannelAlerts(store, Date.now);
  const start = store.sequence();
  run.mockImplementation(async e => ({ reply: e.itemId === id ? `Report ${Date.now()}` : "Urgent", sources: [] }));
  await advance(60 * minute);
  expect(messages().map(m => m.text)).toEqual([`Report ${noon + 60 * minute}`]);
  const first = alerts.read(start);
  expect(first.items).toEqual([]);
  const urgent = assign(null, Date.now(), true);
  await advance();
  const immediate = alerts.read(first.seq);
  expect(immediate.items).toMatchObject([{ id: urgent, category: "urgent" }]);
  await advance(60 * minute);
  const second = alerts.read(immediate.seq);
  expect(second.items).toEqual([]);
  const reports = [`Report ${noon + 60 * minute}`, "Urgent", `Report ${noon + 120 * minute}`];
  expect(messages().map(m => m.text)).toEqual(reports);
  expect(item(id)).toMatchObject({ state: "active", result: reports[2] });
  await coordinator.dispose();
  store.close();
  schedule.mockReset();
  open();
  const resumed = new ChannelAlerts(store, Date.now);
  apply({ kind: "edit", patch: { vacation: false } });
  await coordinator.reconcile();
  const page = resumed.read(second.seq);
  expect(page.items).toEqual([{ id, category: "outcome", seq: page.seq }]);
  expect(resumed.read(page.seq).items).toEqual([]);
  expect(messages().map(m => m.text)).toEqual(reports);
  expect(run).toHaveBeenCalledTimes(3);
});

it("wakes a deferred alert at the local opening minute without more work or activity", async () => {
  apply({ kind: "edit", patch: { timeZone: "America/New_York" } });
  vi.setSystemTime(noon + 59 * minute); // 07:59 EST
  const id = assign(null);
  const alerts = new ChannelAlerts(store, Date.now);
  const start = store.sequence();
  await advance();
  expect(messages().map(m => m.text)).toEqual(["Done"]);
  const held = alerts.read(start);
  expect(held.items).toEqual([]);
  await coordinator.dispose();
  store.close();
  let cursor = held.seq;
  const ids: string[] = [];
  open(() => {
    const page = resumed.read(cursor);
    cursor = page.seq;
    ids.push(...page.items.map(row => row.id));
  });
  const resumed = new ChannelAlerts(store, Date.now);
  coordinator.start();
  await vi.advanceTimersByTimeAsync(minute - 1);
  expect(ids).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(ids).toEqual([id]);
  expect(cursor).toBeGreaterThan(held.seq);
  await vi.advanceTimersByTimeAsync(minute);
  expect(ids).toEqual([id]);
  expect(run).toHaveBeenCalledTimes(1);
});

it("recovers a committed result even if the owner stops before creating the outbox row", async () => {
  const id = assign(null);
  store.db.exec(`CREATE TRIGGER interrupt BEFORE INSERT ON outbox BEGIN SELECT RAISE(ABORT,'interrupted'); END`);
  await expect(advance()).rejects.toThrow(/interrupted/);
  expect(item(id).state).toBe("resolved");
  expect(messages()).toEqual([]);
  store.db.exec("DROP TRIGGER interrupt");
  await coordinator.dispose();
  store.close();
  open();
  await coordinator.reconcile();
  await coordinator.reconcile();
  await advance();
  expect(messages()).toMatchObject([{ text: "Done" }]);
  expect(run).toHaveBeenCalledTimes(1);
});

it("does not interpret an ambiguous send claim as permission to redeliver", async () => {
  const id = assign(null);
  // Fail before the first insert, then simulate a crash during the retry.
  // Vacation no longer holds a Home delivery pending.
  store.db.exec(`CREATE TEMP TRIGGER interrupt BEFORE INSERT ON messages WHEN NEW.role='agent'
    BEGIN SELECT RAISE(ABORT,'interrupted'); END`);
  await advance();
  expect(messages()).toEqual([]);
  store.db.exec(`DROP TRIGGER interrupt;
    UPDATE outbox SET status='sending' WHERE status='retry';
    UPDATE effects SET status='running' WHERE status='retry'`);
  await coordinator.reconcile();
  await advance(60 * minute);
  expect(item(id).state).toBe("unknown");
  expect(messages()).toEqual([]);
  expect(store.db.prepare("SELECT status FROM outbox").get()?.status).toBe("unknown");
  expect(run).toHaveBeenCalledTimes(1);
});

it("retries only the known-unsent message with its original key after 1, 5 and 30 minutes, then manual retry", async () => {
  const id = assign(null);
  store.db.exec(`CREATE TRIGGER offline BEFORE INSERT ON messages WHEN NEW.role='agent'
    BEGIN SELECT RAISE(ABORT,'offline'); END`);
  await advance();
  const key = store.db.prepare("SELECT id FROM outbox").get()?.id;
  for (const delay of [1, 5, 30]) {
    const retry = Date.now() + delay * minute;
    expect(store.db.prepare("SELECT status,retryAt FROM outbox").get()).toMatchObject({ status: "retry", retryAt: retry });
    await advance(delay * minute);
  }
  expect(item(id).state).toBe("blocked");
  store.db.exec("DROP TRIGGER offline");
  apply({ kind: "manageItem", action: "retry", itemId: id }, item(id).revision);
  await advance();
  expect(messages()).toMatchObject([{ id: key, text: "Done" }]);
  expect(run).toHaveBeenCalledTimes(1);
});
