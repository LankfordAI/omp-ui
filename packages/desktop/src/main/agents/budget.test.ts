import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentStore } from "@omp-ui/core/agents/store";
import type { Actor, AgentModel, AgentRef, AgentSettings, Execution } from "@omp-ui/core/agents/types";
import { afterEach, beforeEach, expect, it } from "vitest";
import { AgentBudget, BudgetDenied, MAX_INPUT_TOKENS } from "./budget";

const operator: Actor = { kind: "operator", id: "owner" };
const priced: AgentModel = { id: "approved", model: "inert", account: "selected", maxTokens: 16,
  inputMicroUsdPerMillion: 1_000_000, outputMicroUsdPerMillion: 2_000_000 };
const unpriced: AgentModel = { ...priced, id: "unknown-rate", outputMicroUsdPerMillion: null };
const grant = { model: priced.model, accountId: priced.account, maxTokens: priced.maxTokens, maxCalls: 4 };
const maxTokens = MAX_INPUT_TOKENS + 16;
const maxCost = MAX_INPUT_TOKENS + 32;
let registryDir: string;
let store: AgentStore;
let now: number;

beforeEach(() => {
  now = Date.UTC(2026, 10, 2, 4, 59, 59); // 23:59:59 New York, after the fall transition
  registryDir = mkdtempSync(join(tmpdir(), "agent-budget-"));
  store = new AgentStore({ registryDir, hostId: randomUUID() });
});
afterEach(() => {
  store.close();
  rmSync(registryDir, { recursive: true, force: true });
});

function owner(patch: Partial<AgentSettings> = {}, model = priced): AgentRef {
  const created = store.apply(operator, { requestId: randomUUID(), target: null, expectedRevision: 0,
    intent: { kind: "create", name: "Budget", avatar: "", purpose: "Test", timeZone: "America/New_York", modelId: model.id } }, now);
  const target = { agentId: created.id, hostId: store.hostId };
  if (Object.keys(patch).length) {
    const edited = store.apply(operator, { requestId: randomUUID(), target, expectedRevision: 1, intent: { kind: "edit", patch } }, now);
    expect(edited.status).toBe("accepted");
  }
  return target;
}

// Seed independently claimed lineages to exercise the budget fence even if
// several dispatchers have concurrently passed scheduler admission.
function running({ agentId }: AgentRef, kind: Execution["kind"] = "check", parent?: Execution): Execution {
  const row = store.db.prepare("SELECT epoch,homeId FROM agents WHERE id=?").get(agentId)!;
  const id = randomUUID();
  const execution: Execution = { id, agentId, threadId: String(row.homeId), epoch: Number(row.epoch), itemId: null,
    rootId: parent?.rootId ?? id, parentId: parent?.id ?? null, kind, dueAt: now, actor: operator, input: "Check", status: "running" };
  store.db.prepare(`INSERT INTO executions(id,agentId,threadId,epoch,rootId,parentId,kind,dueAt,actor,input,status,leaseUntil)
    VALUES(?,?,?,?,?,?,?,?,?,?,'running',?)`).run(id, agentId, execution.threadId, execution.epoch, execution.rootId,
      execution.parentId, kind, now, JSON.stringify(operator), execution.input, now + 300_000);
  return execution;
}

function hooks(execution: Execution, model = priced) {
  return new AgentBudget(store, () => now).forExecution(execution, model).budget;
}

it("permits paused direct conversation but never passes that privilege to a follow-on", () => {
  const target = owner();
  store.apply(operator, { requestId: randomUUID(), target, expectedRevision: 1, intent: { kind: "pause" } }, now);
  store.apply(operator, { requestId: randomUUID(), target, expectedRevision: 2, intent: { kind: "send", text: "Hello" } }, now);
  const [turn] = store.claimDue(now, 1);
  const direct = hooks(turn);
  expect(() => direct.reserve({ ...grant, worker: true }, randomUUID(), 16)).toThrow(BudgetDenied);
  const callId = randomUUID();
  expect(direct.reserve(grant, callId, 16).settle({ callId, input: 4, output: 2 })).toBe(true);
  expect(() => hooks(running(target, "topic", turn))).toThrow(BudgetDenied);
  store.apply(operator, { requestId: randomUUID(), target, expectedRevision: 2, intent: { kind: "resume" } }, now);
  for (const kind of ["direct", "worker", "topic", "discovery", "check"] as const) {
    expect(() => hooks(running(target, kind, turn))).toThrow(/cost allowance/);
  }
  expect(() => hooks({ ...turn, actor: { kind: "agent", id: turn.agentId } })).toThrow(BudgetDenied);
});

it("shares a root allowance across listeners, retries and descendants, separately from the direct turn", () => {
  const target = owner({ dailyCalls: 2, dailyTokens: maxTokens * 2 }, unpriced);
  const turn = running(target, "direct");
  const topic = running(target, "topic", turn);
  const one = { ...grant, maxCalls: 1 };
  hooks(turn, unpriced).reserve(one, randomUUID(), 16);
  hooks(topic, unpriced).reserve(one, randomUUID(), 16);
  for (const e of [topic, running(target, "worker", topic), running(target, "check", turn)]) {
    expect(() => hooks(e, unpriced).reserve(one, randomUUID(), 16)).toThrow(/Root/);
  }
  hooks(running(target), unpriced).reserve(one, randomUUID(), 16);
  expect(() => hooks(running(target), unpriced).reserve(one, randomUUID(), 16)).toThrow(/call allowance/);
  const rows = store.db.prepare("SELECT DISTINCT authorizationId FROM allocations WHERE rootId=?").all(turn.id);
  expect(rows).toHaveLength(2);
});

it("keeps concurrent roots inside the price cap, refunds only metered slack and charges a call once", () => {
  const target = owner({ dailyMicroUsd: maxCost });
  const a = hooks(running(target));
  const b = hooks(running(target, "discovery"));
  const callId = randomUUID();
  const claim = a.reserve(grant, callId, 16);
  expect(() => b.reserve(grant, randomUUID(), 1)).toThrow(/cost allowance/);
  expect(claim.settle({ callId: randomUUID(), input: 1, output: 1 })).toBe(false);
  expect(claim.settle({ callId, input: MAX_INPUT_TOKENS + 1, output: 1 })).toBe(false);
  expect(claim.settle({ callId, input: 7, output: 2 })).toBe(true);
  expect(claim.settle({ callId, input: 0, output: 0 })).toBe(false);
  claim.unknown();
  expect(store.db.prepare("SELECT * FROM allocations WHERE callId=?").get(callId)).toMatchObject({
    reservedTokens: maxTokens, reservedMicroUsd: maxCost, chargedTokens: 9, chargedMicroUsd: 11, status: "settled",
  });
  expect(() => b.reserve(grant, callId, 10)).toThrow(/already claimed/);
  expect(() => b.reserve(grant, randomUUID(), 11)).toThrow(/cost allowance/);
  b.reserve(grant, randomUUID(), 10);
  expect(store.db.prepare("SELECT sum(coalesce(chargedMicroUsd,reservedMicroUsd)) AS spend FROM allocations").get()?.spend)
    .toBe(maxCost - 1);
});

it("rounds fractional charges up and enforces configured call and token caps even on priced work", () => {
  const cheap = { ...priced, inputMicroUsdPerMillion: 1, outputMicroUsdPerMillion: 1 };
  const target = owner({ dailyMicroUsd: 10, dailyCalls: 2, dailyTokens: maxTokens + 1 }, cheap);
  const b = hooks(running(target), cheap);
  const callId = randomUUID();
  b.reserve(grant, callId, 16).settle({ callId, input: 1, output: 1 });
  expect(store.db.prepare("SELECT chargedMicroUsd FROM allocations").get()?.chargedMicroUsd).toBe(1);
  expect(() => b.reserve(grant, randomUUID(), 16)).toThrow(/token allowance/);
  b.reserve(grant, randomUUID(), 15);
  expect(() => b.reserve(grant, randomUUID(), 1)).toThrow(/call allowance/);
});

it("requires both unpriced allowances and never records an unknown rate as free", () => {
  for (const patch of [{}, { dailyMicroUsd: maxCost }, { dailyCalls: 1 }, { dailyTokens: maxTokens }]) {
    expect(() => hooks(running(owner(patch, unpriced)), unpriced)).toThrow(/call and token/);
  }
  const capped = owner({ dailyMicroUsd: maxCost, dailyCalls: 2, dailyTokens: maxTokens }, unpriced);
  expect(() => hooks(running(capped), unpriced)).toThrow(/monetary cap/);
  const target = owner({ dailyCalls: 2, dailyTokens: maxTokens }, unpriced);
  const b = hooks(running(target), unpriced);
  const callId = randomUUID();
  const claim = b.reserve(grant, callId, 16);
  expect(() => b.reserve(grant, randomUUID(), 1)).toThrow(/token allowance/);
  expect(claim.settle({ callId, input: 9, output: 2 })).toBe(true);
  expect(store.db.prepare("SELECT * FROM allocations WHERE callId=?").get(callId)).toMatchObject({
    reservedMicroUsd: null, chargedMicroUsd: null, chargedTokens: 11, status: "settled",
  });
  b.reserve(grant, randomUUID(), 5);
  expect(() => b.reserve(grant, randomUUID(), 1)).toThrow(/call allowance/);
});

it("rolls settled spend at local midnight but retains in-flight and unknown bounds through restart", () => {
  const target = owner({ dailyMicroUsd: 2 * maxCost });
  const a = hooks(running(target));
  const b = hooks(running(target));
  const callId = randomUUID();
  a.reserve(grant, callId, 16).settle({ callId, input: 10, output: 1 });
  const pending = a.reserve(grant, randomUUID(), 16);
  expect(() => b.reserve(grant, randomUUID(), 16)).toThrow(/cost allowance/);
  now += 2_000;
  b.reserve(grant, randomUUID(), 16);
  expect(() => b.reserve(grant, randomUUID(), 16)).toThrow(/cost allowance/);
  pending.unknown();
  expect(() => a.reserve(grant, randomUUID(), 1)).toThrow(/Root/);
  store.close();
  store = new AgentStore({ registryDir, hostId: target.hostId });
  store.reconcile(now);
  expect(store.db.prepare("SELECT day,status FROM allocations ORDER BY rowid").all()).toEqual([
    { day: "2026-11-01", status: "settled" }, { day: "2026-11-01", status: "unknown" }, { day: "2026-11-02", status: "unknown" },
  ]);
  now += 86_400_000;
  expect(() => hooks(running(target)).reserve(grant, randomUUID(), 1)).toThrow(/cost allowance/);
  const other = owner({ dailyMicroUsd: maxCost });
  hooks(running(other)).reserve(grant, randomUUID(), 16);
  expect(store.db.prepare("SELECT status FROM allocations WHERE authorizationId=?").get(other.agentId)?.status).toBe("reserved");
});

it("does not reset across the repeated fall hour or an operator edit", () => {
  now = Date.UTC(2026, 10, 1, 5, 30);
  const target = owner({ dailyMicroUsd: maxCost, dailyCalls: 1 });
  const callId = randomUUID();
  hooks(running(target)).reserve(grant, callId, 16).settle({ callId, input: 1, output: 1 });
  now += 3_600_000;
  store.apply(operator, { requestId: randomUUID(), target, expectedRevision: 2, intent: { kind: "edit", patch: { purpose: "New" } } }, now);
  expect(() => hooks(running(target)).reserve(grant, randomUUID(), 1)).toThrow(/call allowance/);
});

it("rechecks durable lineage, model, lease and owner state before every reservation", () => {
  const target = owner({ dailyMicroUsd: maxCost });
  const execution = running(target);
  const b = hooks(execution);
  for (const change of [{ rootId: randomUUID() }, { epoch: execution.epoch + 1 }, { kind: "direct" as const }]) {
    expect(() => hooks({ ...execution, ...change })).toThrow(BudgetDenied);
  }
  expect(() => hooks(execution, unpriced)).toThrow(BudgetDenied);
  for (const change of [{ accountId: "other" }, { model: "auxiliary" }, { maxTokens: 17 }]) {
    expect(() => b.reserve({ ...grant, ...change }, randomUUID(), 1)).toThrow(BudgetDenied);
  }
  now += 300_000;
  expect(b.current(grant)).toBe(false);
  expect(() => b.reserve(grant, randomUUID(), 16)).toThrow(BudgetDenied);
  const fresh = hooks(running(target));
  store.apply(operator, { requestId: randomUUID(), target, expectedRevision: 2, intent: { kind: "stop" } }, now);
  expect(fresh.current(grant)).toBe(false);
  expect(() => fresh.reserve(grant, randomUUID(), 16)).toThrow(BudgetDenied);
  expect(store.db.prepare("SELECT 1 FROM allocations").get()).toBeUndefined();
});
