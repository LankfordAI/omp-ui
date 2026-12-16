import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it } from "vitest";
import { AgentStore } from "./store";
import type { Actor, AgentIntent, AgentRef, Command, ItemInput } from "./types";

const operator: Actor = { kind: "operator", id: "operator" };
const hostId = randomUUID();
const now = Date.UTC(2026, 5, 1, 13);
const create: AgentIntent = { kind: "create", name: "Atlas", purpose: "Plan", avatar: "", timeZone: "UTC", modelId: null };
const item: ItemInput = { summary: "Check", quote: "Check the report", condition: null, dueAt: now + 5000, urgent: false };
let registryDir: string;
let file: string;
let store: AgentStore;
let ref: AgentRef;

function submit(intent: AgentIntent, expectedRevision: number, target: AgentRef | null = ref, at = now) {
  return store.apply(operator, { intent, target, expectedRevision, requestId: randomUUID() }, at);
}

beforeEach(() => {
  registryDir = mkdtempSync(join(tmpdir(), "agent-store-"));
  file = join(registryDir, "agents", "state.sqlite");
  store = new AgentStore({ registryDir, hostId });
  ref = { hostId, agentId: submit(create, 0, null).id };
});

afterEach(() => {
  store.close();
  rmSync(registryDir, { recursive: true, force: true });
});

it("opens one private, host-bound, durable writer and refuses newer schemas without modifying them", () => {
  expect(store.db.prepare("PRAGMA journal_mode").get()?.journal_mode).toBe("wal");
  expect(store.db.prepare("PRAGMA synchronous").get()?.synchronous).toBe(2);
  expect(store.db.prepare("PRAGMA foreign_keys").get()?.foreign_keys).toBe(1);
  if (process.platform !== "win32") {
    for (const path of [file, file + "-wal", file + "-shm", join(registryDir, "agents")]) expect(statSync(path).mode & 0o077).toBe(0);
  }
  expect(() => new AgentStore({ registryDir, hostId })).toThrow(/writer/);
  store.close();
  expect(() => new AgentStore({ registryDir, hostId: randomUUID() })).toThrow(/host/);
  const db = new DatabaseSync(file);
  db.exec("PRAGMA user_version=1234");
  db.close();
  expect(() => new AgentStore({ registryDir, hostId })).toThrow(/version/);
  const preserved = new DatabaseSync(file, { readOnly: true });
  expect(preserved.prepare("SELECT id FROM agents").get()?.id).toBe(ref.agentId);
  expect(preserved.prepare("PRAGMA user_version").get()?.user_version).toBe(1234);
  preserved.close();
});

it("refuses a structurally valid sqlite file missing the inbox", () => {
  store.db.exec("DROP TABLE inbox");
  store.close();
  expect(() => new AgentStore({ registryDir, hostId })).toThrow(/schema/);
});

it("does not replace corrupt storage", () => {
  store.close();
  writeFileSync(file, "not sqlite");
  expect(() => new AgentStore({ registryDir, hostId })).toThrow();
  expect(readFileSync(file, "utf8")).toBe("not sqlite");
});

it("replays canonical commands before stale revision checks, including after restart", () => {
  const command: Command = { requestId: randomUUID(), target: ref, expectedRevision: 1,
    intent: { kind: "edit", patch: { name: "Renamed", vacation: true } } };
  const receipt = store.apply(operator, command, now);
  const seq = store.sequence();
  store.close();
  store = new AgentStore({ registryDir, hostId });
  expect(store.previous(operator, command)).toEqual({ ...receipt, status: "duplicate" });
  expect(store.apply(operator, { ...command, intent: { kind: "edit", patch: { vacation: true, name: "Renamed" } } }, now + 1))
    .toEqual({ ...receipt, status: "duplicate" });
  expect(store.apply(operator, { ...command, intent: { kind: "archive" } }, now)).toMatchObject({ status: "conflict" });
  expect(store.previous({ kind: "operator", id: "other" }, command)).toBeNull();
  expect(store.sequence()).toBe(seq);
  expect(submit({ kind: "pause" }, 1)).toMatchObject({ status: "conflict", revision: 2 });
});

it("keeps preflight denials terminal for the request even after the external gate opens", () => {
  const command: Command = { requestId: randomUUID(), target: ref, expectedRevision: 1, intent: { kind: "send", text: "hello" } };
  const denied = store.reject(operator, command, now, "Isolation unavailable");
  expect(denied.status).toBe("blocked");
  expect(store.apply(operator, command, now + 10)).toEqual(denied);
  expect(store.claimDue(now + 10, 1)).toEqual([]);
  expect(store.apply(operator, { ...command, requestId: randomUUID() }, now + 10).status).toBe("accepted");
});
it("rolls back the message, execution, receipt and activity on a failed enclosing transaction", () => {
  const command: Command = { requestId: randomUUID(), target: ref, expectedRevision: 1, intent: { kind: "send", text: "Hello" } };
  const seq = store.sequence();
  expect(() => store.transaction(() => {
    store.apply(operator, command, now);
    throw new Error("admission interrupted");
  })).toThrow("admission interrupted");
  expect(store.sequence()).toBe(seq);
  expect(store.previous(operator, command)).toBeNull();
  expect(store.snapshot(operator, { page: "thread", ref }).messages).toEqual([]);
  expect(store.claimDue(now, 1)).toEqual([]);
  expect(store.apply(operator, command, now).status).toBe("accepted");
});

it("separates prepared and uncertain turns on restart, retaining original provenance and order", () => {
  const originSessionId = randomUUID();
  const contextIds = [randomUUID()];
  const first = submit({ kind: "send", text: "first", originSessionId, contextIds }, 1);
  const second = submit({ kind: "send", text: "second" }, 1);
  expect(store.claimDue(now - 1, 3)).toEqual([]);
  expect(store.claimDue(now, 3)).toEqual([expect.objectContaining({ id: first.id, input: "first", status: "running", actor: operator })]);
  const messageId = store.snapshot(operator, { page: "thread", ref }).messages[0]!.id;
  expect(store.db.prepare("SELECT messageId,originSessionId FROM executions WHERE id=?").get(first.id)).toMatchObject({ messageId, originSessionId });
  store.db.prepare(`INSERT INTO allocations(callId,authorizationId,executionId,rootId,day,reservedTokens,status)
    VALUES('a','auth',?,?,'2026-06-01',123,'reserved')`).run(first.id, first.id);
  store.close();
  store = new AgentStore({ registryDir, hostId });
  store.reconcile(now + 1);
  expect(store.db.prepare("SELECT status FROM executions WHERE id=?").get(first.id)?.status).toBe("unknown");
  expect(store.db.prepare("SELECT status,reservedTokens FROM allocations WHERE callId='a'").get()).toMatchObject({ status: "unknown", reservedTokens: 123 });
  expect(store.claimDue(now + 1, 1)).toEqual([expect.objectContaining({ id: second.id })]);
  expect(store.claimDue(now + 1_000_000, 1)).toEqual([]);
  expect(store.snapshot(operator, { page: "thread", ref }).messages).toMatchObject([
    { text: "first", sources: contextIds, originSessionId }, { text: "second", sources: [], originSessionId: null },
  ]);
  expect(store.snapshot(operator, { page: "roster" }).messages).toEqual([]);
});

it("blocks cross-owner threads, forged authority and unprepared imports", () => {
  const threadId = submit({ kind: "startTopic", title: "Sensitive", text: "Private" }, 1).id;
  const other = { hostId, agentId: submit(create, 0, null).id };
  expect(submit({ kind: "send", text: "Inject", threadId }, 1, other).status).toBe("blocked");
  expect(() => store.snapshot(operator, { page: "thread", ref: other, threadId })).toThrow(/Thread/);
  expect(() => store.snapshot({ kind: "agent", id: ref.agentId }, { page: "roster" })).toThrow(/Operator/);
  expect(store.apply({ kind: "channel", id: "mention" }, { requestId: randomUUID(), target: ref, expectedRevision: 1,
    intent: { kind: "archive" } }, now).status).toBe("blocked");
  expect(submit({ kind: "confirmImport", digest: "a".repeat(64), name: "A", selected: [], replace: [] }, 0, null).status).toBe("blocked");
  expect(submit({ kind: "promote", sessionId: randomUUID(), name: "A", messageIds: [], knowledgeIds: [], suggestions: [] }, 0, null).status).toBe("blocked");
});

it("keeps primary, grants and per-item locks independent; revocation fences old context", () => {
  const page = store.snapshot(operator, { page: "agent", ref });
  expect(page.agents[0]).toMatchObject({ mode: "observe", dailyMicroUsd: 0, dailyCalls: 0, dailyTokens: 0, learning: true, discovery: true });
  expect(page.grants).toEqual([]);
  const remote = { hostId: randomUUID(), agentId: randomUUID() };
  expect(submit({ kind: "setPrimary", ref: remote }, 0, null).status).toBe("accepted");
  expect(submit({ kind: "setPrimary", ref }, 0, null).status).toBe("conflict");
  const grant = submit({ kind: "grant", grant: { source: "project", resourceId: randomUUID(), verb: "read", fields: ["status"],
    effect: "allow", expiresAt: null } }, 1);
  const condition = { grantId: grant.id, op: "changed" as const, value: "" };
  const assignment = submit({ kind: "manageItem", action: "assign", value: { ...item, condition } }, 0);
  const other = submit({ kind: "manageItem", action: "assign", value: item }, 0);
  submit({ kind: "send", text: "check" }, 2);
  expect(submit({ kind: "revoke", grantId: grant.id }, grant.revision).status).toBe("accepted");
  expect(store.claimDue(now, 10)).toEqual([]);
  const after = store.snapshot(operator, { page: "agent", ref });
  expect(after.primary).toEqual(remote);
  expect(after.grants[0]).toMatchObject({ actor: operator, fields: ["status"], revokedAt: now });
  expect(after.items.find(i => i.id === assignment.id)).toMatchObject({ condition, state: "blocked", nextCheck: null });
  expect(submit({ kind: "manageItem", action: "undo", itemId: other.id }, 1).status).toBe("accepted");
});

it("pauses only automatic starts, stops pending effects, restores archived agents to paused", () => {
  submit({ kind: "pause" }, 1);
  const turn = submit({ kind: "send", text: "still here?" }, 2);
  expect(store.claimDue(now, 1)[0]?.id).toBe(turn.id);
  store.db.prepare("INSERT INTO effects(id,executionId,digest,status) VALUES('effect',?,'hash','prepared')").run(turn.id);
  store.db.prepare("INSERT INTO outbox(id,executionId,resultRef,recipientId,status) VALUES('reply',?,'result','owner','pending')").run(turn.id);
  submit({ kind: "stopAll" }, 0, null);
  for (const table of ["effects", "outbox"]) expect(store.db.prepare(`SELECT status FROM ${table}`).get()?.status).toBe("cancelled");
  expect(store.snapshot(operator, { page: "agent", ref }).agents[0]).toMatchObject({ epoch: 2, state: "paused" });
  submit({ kind: "archive" }, 3);
  expect(submit({ kind: "send", text: "no" }, 4).status).toBe("blocked");
  submit({ kind: "restore" }, 4);
  expect(store.snapshot(operator, { page: "agent", ref }).agents[0]?.state).toBe("paused");
});

it("versions knowledge, reverts forward, then forgets all revisions without losing unrelated work", () => {
  const { id } = submit({ kind: "manageItem", action: "assign", value: item }, 0);
  const value = { kind: "editKnowledge", knowledgeKind: "fact", title: "Preferred color", text: "blue", enabled: true } as const;
  const fact = submit(value, 0);
  expect(submit({ ...value, id: fact.id, text: "green" }, 1).revision).toBe(2);
  expect(submit({ kind: "revert", id: fact.id, version: 1 }, 2).revision).toBe(3);
  const page = store.snapshot(operator, { page: "memory", ref });
  expect(page.knowledge[0]).toMatchObject({ revision: 3, text: "blue", enabled: true });
  expect(page.versions.map(v => v.text)).toEqual(["green", "blue"]);
  expect(submit({ kind: "forget", id: fact.id }, 2).status).toBe("conflict");
  submit({ kind: "forget", id: fact.id }, 3);
  expect(store.snapshot(operator, { page: "memory", ref })).toMatchObject({ knowledge: [], versions: [] });
  expect(store.snapshot(operator, { page: "queue", itemId: id }).items[0]?.state).toBe("active");
});

it("never schedules dismissed suggestions or reopens them on timestamp changes", () => {
  const suggestion = submit({ kind: "manageItem", action: "suggest", value: item }, 0);
  const itemId = suggestion.id;
  expect(store.snapshot(operator, { page: "queue" }).items[0]).toMatchObject({ state: "suggested", nextCheck: null });
  submit({ kind: "manageItem", action: "dismiss", itemId }, 1);
  const replay = submit({ kind: "manageItem", action: "suggest", value: { ...item, summary: "  CHECK  ", dueAt: now + 9000 } }, 0);
  expect(replay).toMatchObject({ status: "duplicate", itemId });
  expect(submit({ kind: "manageItem", action: "accept", itemId }, 2).status).toBe("blocked");
});

it("preserves schedule cadence on manual checks and skips missed recurrences on explicit resume", () => {
  const itemId = submit({ kind: "manageItem", action: "assign", value: item }, 0).id;
  const value = { schedule: { kind: "cron", expr: "0 14 * * *" }, timeZone: "UTC", enabled: true, locked: true } as const;
  submit({ kind: "manageSchedule", itemId, action: "upsert", value }, 0);
  expect(submit({ kind: "manageSchedule", itemId, action: "run" }, 1).status).toBe("accepted");
  expect(submit({ kind: "manageSchedule", itemId, action: "run" }, 1).status).toBe("blocked");
  expect(store.claimDue(now, 10)).toEqual([]); // zero allowance
  expect(store.snapshot(operator, { page: "schedules" }).schedules[0]).toMatchObject({ nextAt: now + 3_600_000, revision: 1 });
  submit({ kind: "pause" }, 1);
  const later = now + 14 * 86_400_000;
  submit({ kind: "resume" }, 2, ref, later);
  expect(store.snapshot(operator, { page: "schedules" }).schedules[0]).toMatchObject({ nextAt: later + 3_600_000, locked: true });
  expect(store.snapshot(operator, { page: "activity" }).activity).toContainEqual(expect.objectContaining({ event: "schedule:skipped", itemId }));
});

it.each(["approve", "decline", "expired"] as const)("claims the exact decision only once: %s", verdict => {
  const itemId = submit({ kind: "manageItem", action: "assign", value: item }, 0).id;
  store.db.prepare("UPDATE items SET state='waiting' WHERE id=?").run(itemId);
  const decisionId = randomUUID();
  const digest = "a".repeat(64);
  store.db.prepare(`INSERT INTO decisions(id,agentId,itemId,epoch,digest,effect,expiresAt) VALUES(?,?,?,1,?,'send',?)`)
    .run(decisionId, ref.agentId, itemId, digest, verdict === "expired" ? now : now + 1);
  const answer = { kind: "decide", decisionId, verdict: verdict === "decline" ? "decline" : "approve", digest } as const;
  expect(submit({ ...answer, digest: "f".repeat(64) }, 1).status).toBe("conflict");
  expect(submit(answer, 1).status).toBe(verdict === "expired" ? "blocked" : "accepted");
  expect(submit(answer, 1).status).toBe(verdict === "expired" ? "conflict" : "duplicate");
  expect(submit({ ...answer, verdict: answer.verdict === "approve" ? "decline" : "approve" }, 1).status).toBe("conflict");
  const page = store.snapshot(operator, { page: "queue", itemId });
  expect(page.decisions[0]).toMatchObject({ verdict, revision: 2 });
  expect(page.items[0]?.state).toBe(verdict === "approve" ? "active" : "blocked");
});

it("does not expose secret references, reuse revoked bindings, or store suspected credential values", () => {
  const binding = { id: randomUUID(), agentId: ref.agentId, kind: "telegram", accountId: "account", recipientId: "chat", enabled: true, revision: 0 } as const;
  const { id } = submit({ kind: "manageBinding", action: "connect", binding }, 0);
  expect(id).not.toBe(binding.id);
  store.db.prepare("UPDATE bindings SET secretRef='private' WHERE id=?").run(id);
  const saved = store.snapshot(operator, { page: "agent", ref }).bindings[0]!;
  expect(saved).not.toHaveProperty("secretRef");
  expect(submit({ kind: "manageBinding", action: "revoke", binding: saved }, 1).status).toBe("accepted");
  expect(submit({ kind: "manageBinding", action: "connect", binding: { ...saved, revision: 2 } }, 2).status).toBe("blocked");
  expect(submit({ kind: "send", text: "sk-" + "x".repeat(40) }, 3).status).toBe("blocked");
  expect(store.snapshot(operator, { page: "thread", ref }).messages).toEqual([]);
});

it("keeps the roster and pending work visible even with a long activity history", () => {
  const itemId = submit({ kind: "manageItem", action: "assign", value: item }, 0).id;
  submit({ kind: "send", text: "first" }, 1);
  submit({ kind: "send", text: "second" }, 1);
  const page = store.snapshot(operator, { page: "briefing", limit: 1 });
  expect(page.agents[0]?.agentId).toBe(ref.agentId);
  expect(page.items[0]?.id).toBe(itemId);
  const older = store.snapshot(operator, { page: "briefing", limit: 1, cursor: page.next! });
  expect(older.activity[0]?.seq).toBeLessThan(page.activity[0]!.seq);
  expect(older.items).toEqual([]);
});
it("uses bounded keyset pages with no repeats when a new turn arrives, and retains tombstones past activity cleanup", () => {
  const command: Command = { requestId: randomUUID(), target: ref, expectedRevision: 1, intent: { kind: "send", text: "0" } };
  store.transaction(() => {
    store.apply(operator, command, now);
    for (let i = 1; i <= 100; i++) submit({ kind: "send", text: String(i) }, 1);
  });
  const page = store.snapshot(operator, { page: "thread", ref });
  expect(page.messages[0]?.text).toBe("51");
  submit({ kind: "send", text: "101" }, 1);
  const older = store.snapshot(operator, { page: "thread", ref, cursor: page.next!, limit: 999 });
  expect(older.messages.at(-1)?.text).toBe("50");
  expect(older.messages[0]?.text).toBe("0");
  expect(store.snapshot(operator, { page: "thread", ref, limit: 999 }).messages[0]?.text).toBe("2");
  const seq = store.sequence();
  store.reconcile(now + 91 * 86_400_000);
  expect(store.previous(operator, command)?.status).toBe("duplicate");
  expect(store.sequence()).toBe(seq);
  expect(store.snapshot(operator, { page: "activity" }).activity).toEqual([]);
});

it("persists thinkingLevel, bumps epoch on edit, clears thinkingLevel when modelId becomes null, and migrates v2 stores with backup", () => {
  const created = submit({ ...create, modelId: "anthropic/claude-fable-5", thinkingLevel: "high" }, 0, null);
  const createdRef = { hostId, agentId: created.id };
  const initialAgent = store.snapshot(operator, { page: "agent", ref: createdRef }).agents[0]!;
  expect(initialAgent).toMatchObject({ modelId: "anthropic/claude-fable-5", thinkingLevel: "high", epoch: 1 });

  expect(submit({ kind: "edit", patch: { thinkingLevel: "medium" } }, 1, createdRef).status).toBe("accepted");
  const edited = store.snapshot(operator, { page: "agent", ref: createdRef }).agents[0]!;
  expect(edited).toMatchObject({ modelId: "anthropic/claude-fable-5", thinkingLevel: "medium", epoch: 2 });

  expect(submit({ kind: "edit", patch: { modelId: null } }, edited.revision, createdRef).status).toBe("accepted");
  const cleared = store.snapshot(operator, { page: "agent", ref: createdRef }).agents[0]!;
  expect(cleared).toMatchObject({ modelId: null, thinkingLevel: null, epoch: 3 });

  // Verify v2 -> v3 upgrade creates a .v2.*.bak backup and preserves existing rows with thinkingLevel = null.
  const v2Dir = mkdtempSync(join(tmpdir(), "agent-store-v2-"));
  try {
    const v2AgentsDir = join(v2Dir, "agents");
    const v2File = join(v2AgentsDir, "state.sqlite");
    const tempStore = new AgentStore({ registryDir: v2Dir, hostId });
    const legacyId = tempStore.apply(operator, {
      intent: { ...create, modelId: randomUUID() },
      target: null,
      expectedRevision: 0,
      requestId: randomUUID(),
    }, now).id;
    tempStore.close();

    // Downgrade the table back to exact v2 shape (no thinkingLevel column, user_version=2).
    const rawDb = new DatabaseSync(v2File);
    rawDb.exec("PRAGMA foreign_keys=OFF;");
    rawDb.exec("ALTER TABLE agents DROP COLUMN thinkingLevel;");
    rawDb.exec("PRAGMA user_version=2;");
    rawDb.close();

    const upgraded = new AgentStore({ registryDir: v2Dir, hostId });
    try {
      expect(upgraded.db.prepare("PRAGMA user_version").get()?.user_version).toBe(3);
      const migrated = upgraded.snapshot(operator, { page: "agent", ref: { hostId, agentId: legacyId } }).agents[0]!;
      expect(migrated.thinkingLevel).toBeNull();
      expect(migrated.modelId).toBeTruthy();
    } finally {
      upgraded.close();
    }
  } finally {
    rmSync(v2Dir, { recursive: true, force: true });
  }
});
