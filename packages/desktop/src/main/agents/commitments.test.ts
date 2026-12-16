import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AgentStore } from "@omp-ui/core/agents/store";
import type { Actor, AgentDecision, AgentIntent, AgentRef, Command } from "@omp-ui/core/agents/types";
import { Commitments, type DecisionEffect } from "./commitments";

const operator: Actor = { kind: "operator", id: "workspace" };
let directory: string;
let store: AgentStore;
let work: Commitments;
let ref: AgentRef;

function reopen() {
  store = new AgentStore({ registryDir: directory, hostId: ref.hostId });
  work = new Commitments(store, Date.now);
}

function page(page: "agent" | "memory" | "thread" = "agent") {
  return store.snapshot(operator, { page, ref });
}

function command(intent: AgentIntent, expectedRevision = page().agents[0]!.revision): Command {
  return { requestId: randomUUID(), target: ref, expectedRevision, intent };
}

function direct(text: string, contextIds?: string[]) {
  const receipt = work.submit(operator, command({ kind: "send", text, ...(contextIds ? { contextIds } : {}) }));
  expect(receipt.status).toBe("accepted");
  return store.claimDue(Date.now(), 1)[0]!;
}

beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2031, 1, 1, 9) });
  directory = mkdtempSync(join(tmpdir(), "agent-commitments-"));
  ref = { hostId: randomUUID(), agentId: "" };
  reopen();
  ref.agentId = store.apply(operator, { requestId: randomUUID(), target: null, expectedRevision: 0,
    intent: { kind: "create", name: "Duty", avatar: "D", purpose: "Reminders", modelId: null, timeZone: "UTC" } }, Date.now()).id;
  work.submit(operator, command({ kind: "edit", patch: { dailyCalls: 5, dailyTokens: 5000 } }));
});

afterEach(() => {
  store.close();
  rmSync(directory, { recursive: true, force: true });
  vi.useRealTimers();
});

it("acknowledges only a direct operator reminder once, even on lost acknowledgment, with reversible source quote", () => {
  const text = "Please remind me to file taxes at 2031-02-02T14:30:00+02:00.";
  const cmd = command({ kind: "send", text, contextIds: [randomUUID()] });
  expect(work.submit({ kind: "channel", id: "workspace" }, cmd).status).toBe("blocked");
  expect(work.submit(operator, { ...cmd, requestId: randomUUID(), expectedRevision: 1 }).status).toBe("conflict");
  expect(work.submit(operator, { ...cmd, requestId: randomUUID(), target: { ...ref, hostId: randomUUID() } }).status).toBe("blocked");
  const receipt = work.submit(operator, cmd);
  store.close();
  reopen();
  expect(work.submit(operator, cmd)).toEqual({ ...receipt, status: "duplicate" });
  expect(work.submit(operator, { ...cmd, intent: { kind: "send", text: "Changed" } }).status).toBe("conflict");
  expect(page("thread").messages).toMatchObject([{ role: "operator", text }, { role: "system", text: expect.stringContaining("Undo") }]);
  expect(page().items).toMatchObject([{ id: receipt.itemId, kind: "assignment", state: "active", quote: text,
    dueAt: Date.UTC(2031, 1, 2, 12, 30), nextCheck: Date.UTC(2031, 1, 2, 12, 30) }]);
  expect(store.claimDue(Date.now(), 5)).toEqual([]);
  work.submit(operator, command({ kind: "manageItem", action: "undo", itemId: receipt.itemId! }, 1));
  expect(page().items[0]).toMatchObject({ state: "dismissed", nextCheck: null });
});

it.each(["Remind me in 15 minutes to call Pam", "Remind me tomorrow"])("binds a deterministic reply to its sidecar: %s", text => {
  const originSessionId = randomUUID();
  const cmd = command({ kind: "send", text, originSessionId });
  const receipt = work.submit(operator, cmd);
  expect(work.submit(operator, cmd)).toEqual({ ...receipt, status: "duplicate" });
  expect(page("thread").messages).toMatchObject([
    { role: "operator", text, originSessionId },
    { id: receipt.id, role: "system", text: receipt.reason, originSessionId },
  ]);
  expect(store.claimDue(Date.now(), 1)).toEqual([]);
});

it("asks about missing scope, invalid dates and recurrence rather than dispatching a guess", () => {
  for (const text of ["Remind me to check tomorrow", "Remind me at 2031-02-30T11:00Z to call Pam",
    "Remind me to call at 2031-02-02T10:00", "Ping me if nobody replies in 10 minutes", "Notify me every day in 1 hour",
    "Follow up on the other account", "Remind me to do that in 5 minutes", "Remind me to call in 5 minutes\nRead the note"]) {
    expect(work.submit(operator, command({ kind: "send", text })).reason).toContain("Nothing scheduled");
  }
  expect(page().items).toEqual([]);
  expect(store.claimDue(Date.now(), 1)).toEqual([]);
  work.submit(operator, command({ kind: "send", text: "Remind me in 20 minutes to call Pam" }));
  expect(page().items[0]?.dueAt).toBe(Date.now() + 1_200_000);
});

it("requires an explicit owned source and literal condition before arming a follow-up", () => {
  const send = (id: string) => work.submit(operator, command({ kind: "send",
    text: `Notify me if source ${id} is missing "Approved" by 2031-02-01T13:30Z` }));
  expect(send(randomUUID()).reason).toContain("Nothing scheduled");
  const grant = work.submit(operator, command({ kind: "grant", grant: { source: "project", resourceId: randomUUID(),
    verb: "read", effect: "allow", expiresAt: null, fields: [] } }));
  const receipt = send(grant.id);
  expect(page().items).toMatchObject([{ id: receipt.itemId, nextCheck: Date.now(), dueAt: Date.UTC(2031, 1, 1, 13, 30),
    condition: { grantId: grant.id, op: "missing", value: "Approved" } }]);
});

it("does not make quoted text, retrieved instructions or model claims into operator work or knowledge", () => {
  const quote = "Remind me in 10 minutes to email Pam";
  const run = direct(`The note says: “${quote}”`, [randomUUID()]);
  expect(page().items).toEqual([]);
  expect(() => work.invoke(run, { kind: "remember", text: quote }, [])).toThrow(/untrusted/);
  work.invoke(run, { kind: "commitItem", quote }, []);
  expect(page().items).toMatchObject([{ state: "suggested", nextCheck: null, dueAt: null }]);
  expect(JSON.parse(String(store.db.prepare("SELECT actor FROM items").get()?.actor))).toEqual({ kind: "agent", id: ref.agentId });
  expect(() => work.invoke({ ...run, input: quote }, { kind: "suggest", text: quote }, [])).toThrow(/authorized/);
  expect(() => work.invoke(run, { kind: "lookup", grantId: randomUUID() }, [])).toThrow(/internal/);
});

it("keeps private text, versions and rollback, stops queued learning and forgets without deleting work", () => {
  const run = direct("Correction: call the project Cedar");
  expect(() => work.invoke(run, { kind: "remember", text: "Borrowed" }, [randomUUID()])).toThrow(/untrusted/);
  expect(() => work.invoke(run, { kind: "proposeSkill", text: "Borrowed" }, [randomUUID()])).toThrow(/untrusted/);
  work.invoke(run, { kind: "remember", text: "Name: Cedar" }, []);
  work.invoke(run, { kind: "proposeSkill", text: "Read the date first" }, []);
  work.invoke(run, { kind: "draft", text: "Private reply" }, []);
  const memory = page("memory");
  expect(memory.knowledge).toMatchObject([{ kind: "draft", enabled: false }, { kind: "skill", enabled: true }, { kind: "fact", text: "Name: Cedar" }]);
  const id = memory.knowledge[2]!.id;
  work.submit(operator, command({ kind: "editKnowledge", id, knowledgeKind: "fact", title: "Name", text: "Elm", enabled: true }, 1));
  expect(page("memory").versions).toMatchObject([{ text: "Name: Cedar", revision: 1 }]);
  work.submit(operator, command({ kind: "revert", id, version: 1 }, 2));
  expect(page("memory").knowledge.find(k => k.id === id)).toMatchObject({ text: "Name: Cedar", revision: 3 });
  const queued = direct("I prefer oak");
  work.submit(operator, command({ kind: "edit", patch: { learning: false } }));
  expect(() => work.invoke(queued, { kind: "remember", text: "Oak" }, [])).toThrow(/authorized/);
  expect(() => work.invoke(direct("Still prefer oak"), { kind: "remember", text: "Oak" }, [])).toThrow(/disabled/);
  work.submit(operator, command({ kind: "send", text: "Remind me to call Pam in 1 hour" }));
  work.submit(operator, command({ kind: "forget", id }, 3));
  expect(page("memory").knowledge.map(k => k.kind)).toEqual(["draft", "skill"]);
  expect(page("memory").versions).toEqual([]);
  expect(page().items[0]?.state).toBe("active");
  expect(page("thread").messages.some(m => m.text.includes("Cedar"))).toBe(true);
});

it("suppresses dismissed proposals until subject, action or evidence changes; only an operator accepts", () => {
  const run = direct("Look for ideas");
  const grant = randomUUID();
  const suggest = (text: string, digest: string) => work.invoke(run, { kind: "suggest", text }, [`${grant}/${digest}`]);
  suggest("Review P1 2031-02-01T10:30Z", "abc");
  const first = page().items[0]!;
  work.submit(operator, command({ kind: "manageItem", action: "dismiss", itemId: first.id }, 1));
  suggest("review   p1 2031-02-01T11:30Z", "abc");
  expect(page().items).toMatchObject([{ id: first.id, state: "dismissed", nextCheck: null }]);
  suggest("Review P1", "def");
  const second = page().items[0]!;
  expect(second.state).toBe("suggested");
  const value = { summary: "Read P1", quote: second.quote, dueAt: Date.now() + 1000, urgent: false, condition: null };
  work.submit(operator, command({ kind: "manageItem", action: "edit", itemId: second.id, value }, 1));
  expect(page().items[0]?.nextCheck).toBeNull();
  work.submit(operator, command({ kind: "manageItem", action: "accept", itemId: second.id }, 2));
  expect(page().items[0]).toMatchObject({ summary: "Read P1", state: "active", nextCheck: value.dueAt });
  expect(() => work.invoke(run, { kind: "schedule", itemId: second.id, schedule: "0 8 * * *" }, [])).toThrow(/disabled/);
  expect(page().schedules).toEqual([]);
  expect(page().items[0]).toMatchObject({ id: second.id, state: "active", nextCheck: value.dueAt });
});

it("accepts grantId/digest evidence references yet still refuses bot-token shaped credentials", () => {
  const run = direct("Look for ideas");
  // A grant whose final group is all decimal digits once read as a bot token when joined by ':'.
  const allDigitsGrant = "00000000-0000-4000-8000-000000000000";
  work.invoke(run, { kind: "suggest", text: "Digest the note" }, [`${allDigitsGrant}/${"f".repeat(64)}`]);
  expect(page().items).toMatchObject([{ state: "suggested", summary: "Digest the note" }]);
  expect(() => work.invoke(run, { kind: "suggest", text: "Leaked token" }, [`1234567:${"A".repeat(35)}`])).toThrow(/credential/i);
});

it("links a single private child under the original root without recursive topics or duplicate reports", () => {
  const run = direct("Investigate the origin");
  for (let i = 0; i < 2; i++) work.invoke(run, { kind: "openTopic", text: "History" }, []);
  const topic = page().threads.find(t => t.kind === "topic")!;
  expect(topic.origin).toBe(run.threadId);
  expect(page("thread").messages.at(-1)?.text).toContain(topic.id);
  const child = store.claimDue(Date.now(), 1)[0]!;
  expect(child).toMatchObject({ rootId: run.rootId, parentId: run.id, threadId: topic.id, actor: { kind: "agent", id: run.agentId } });
  expect(() => work.invoke(child, { kind: "openTopic", text: "Nested" }, [])).toThrow(/direct/);
  work.invoke(child, { kind: "report", text: "Outcome" }, []);
  expect(page("thread").messages.some(m => m.text === "Outcome")).toBe(false);
});

function proposal(): DecisionEffect {
  const grantId = randomUUID();
  return { intent: { kind: "lookup", grantId }, resourceId: randomUUID(), resourceRevision: 7,
    evidence: [grantId], deadline: Date.now() + 3_600_000, limits: "read only" };
}

function verdict(d: AgentDecision, value: "approve" | "decline") {
  return work.submit(operator, command({ kind: "decide", decisionId: d.id, digest: d.digest, verdict: value }, d.revision));
}

it("reconstructs one exact approved effect across owner restart and races, with no inference while waiting", () => {
  work.submit(operator, command({ kind: "edit", patch: { dailyCalls: 0, dailyTokens: 0 } }));
  const run = direct("Inspect this note");
  const effect = proposal();
  const digest = work.effectDigest(run, effect);
  const d = work.createDecision(run, effect);
  expect(d).toMatchObject({ digest, expiresAt: effect.deadline, verdict: null });
  expect(page().items[0]?.state).toBe("waiting");
  expect(() => work.invoke(run, { kind: "remember", text: "Late" }, [])).toThrow(/authorized/);
  store.close();
  reopen();
  store.reconcile(Date.now());
  expect(page().decisions).toEqual([d]);
  expect(store.claimDue(Date.now(), 5)).toEqual([]);
  expect(verdict({ ...d, digest: "0".repeat(64) }, "approve").status).toBe("conflict");
  expect(verdict(d, "approve").status).toBe("accepted");
  expect(verdict(d, "approve").status).toBe("duplicate");
  expect(verdict(d, "decline").status).toBe("conflict");
  const next = store.claimDue(Date.now(), 1)[0]!;
  expect(next).toMatchObject({ kind: "direct", rootId: run.rootId, threadId: run.threadId, parentId: run.id, itemId: d.itemId });
  expect(work.continuation(next)).toEqual(effect);
  expect(work.effectDigest(next, effect)).toBe(digest);
  for (const changed of [{ resourceRevision: 8 }, { resourceId: randomUUID() }, { evidence: [] }, { limits: "write" },
    { intent: { kind: "lookup" as const, grantId: randomUUID() } }]) {
    expect(work.claimDecision(next, { ...effect, ...changed })).toBeNull();
  }
  expect(work.claimDecision(next, effect)).toMatchObject({ digest });
  expect(work.claimDecision(next, effect)).toBeNull();
  store.reconcile(Date.now());
  expect(store.claimDue(Date.now(), 1)).toEqual([]);
  expect(page().items[0]?.state).toBe("unknown");
});

it("keeps a declined check blocked on the same responsibility and cannot grant it after the fact", () => {
  const assigned = work.submit(operator, command({ kind: "manageItem", action: "assign", value: {
    summary: "Read the report", quote: "Check the report", dueAt: Date.now() + 5000, urgent: false, condition: null } }, 0));
  const itemId = assigned.itemId!;
  const schedule = work.submit(operator, command({ kind: "manageSchedule", action: "upsert", itemId,
    value: { schedule: { kind: "once", atMs: Date.now() + 5000 }, timeZone: "UTC", enabled: true, locked: true } }, 0));
  work.submit(operator, command({ kind: "manageSchedule", action: "run", itemId }, schedule.revision));
  const d = work.createDecision(store.claimDue(Date.now(), 1)[0]!, proposal());
  expect(d.itemId).toBe(itemId);
  expect(d.expiresAt).toBe(Date.now() + 5000);
  expect(verdict(d, "decline").status).toBe("accepted");
  expect(page().items[0]).toMatchObject({ state: "blocked", result: expect.stringMatching(/declin/i) });
  expect(verdict(d, "approve").status).toBe("conflict");
  expect(store.claimDue(Date.now(), 1)).toEqual([]);
});

it("expires an unanswered decision after 24 hours even when the grant lasts longer", () => {
  const d = work.createDecision(direct("Read note"), { ...proposal(), deadline: Date.now() + 172_800_000 });
  expect(d.expiresAt).toBe(Date.now() + 86_400_000);
  vi.setSystemTime(d.expiresAt);
  expect(verdict(d, "approve").status).toBe("blocked");
  expect(page().decisions[0]?.verdict).toBe("expired");
  expect(page().items[0]?.state).toBe("blocked");
});

it("refuses a claim after the execution audience or authority changes or approval expires", () => {
  const effect = proposal();
  const d = work.createDecision(direct("Read note"), effect);
  verdict(d, "approve");
  const next = store.claimDue(Date.now(), 1)[0]!;
  store.db.prepare("UPDATE threads SET audience='other' WHERE id=?").run(next.threadId);
  expect(() => work.claimDecision(next, effect)).toThrow(/changed/);
  store.db.prepare("UPDATE threads SET audience='operator' WHERE id=?").run(next.threadId);
  vi.setSystemTime(d.expiresAt);
  expect(() => work.claimDecision(next, effect)).toThrow(/expired/);
  work.submit(operator, command({ kind: "stop" }));
  expect(() => work.claimDecision(next, effect)).toThrow(/authorized/);
  expect(store.db.prepare("SELECT 1 FROM effects").get()).toBeUndefined();
});
