import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentStore } from "@omp-ui/core/agents/store";
import type { Actor, AgentIntent, AgentRef, Command } from "@omp-ui/core/agents/types";
import { afterEach, beforeEach, expect, it } from "vitest";
import { AgentImports } from "./import";

const operator: Actor = { kind: "operator", id: "owner" };
const hostId = randomUUID();
const soul = { name: "SOUL.md", text: "Discuss the plan first" };
const job = { id: "weekly", name: "Report", prompt: "Prepare summary", schedule: "0 9 * * MON", timeZone: "UTC" };
const files = [soul, { name: "skills/read/SKILL.md", text: "Review privately" }, { name: "cron/jobs.json", text: JSON.stringify([job]) }];
let now: number;
let registryDir: string;
let store: AgentStore;
let imports: AgentImports;

beforeEach(() => {
  now = Date.UTC(2026, 5, 1);
  registryDir = mkdtempSync(join(tmpdir(), "agent-import-"));
  store = new AgentStore({ registryDir, hostId });
  imports = new AgentImports(store, () => now);
});
afterEach(() => {
  store.close();
  rmSync(registryDir, { recursive: true, force: true });
});

function command(intent: AgentIntent, target: AgentRef | null = null, expectedRevision = 0): Command {
  return { requestId: randomUUID(), target, expectedRevision, intent };
}

function review(snapshot = files, target: AgentRef | null = null, revision = 0) {
  const cmd = command({ kind: "previewImport", format: "hermes", files: snapshot }, target, revision);
  const result = imports.submit(operator, cmd);
  expect(result.status).toBe("accepted");
  const preview = imports.preview(operator)!;
  expect(result.id).toBe(preview.digest);
  const confirm = command({ kind: "confirmImport", name: "Reader", digest: preview.digest,
    selected: preview.items.map(i => i.id), replace: [] }, target, revision);
  const undo = command({ kind: "confirmImport", name: "Reader", digest: preview.digest,
    selected: [], replace: [], undo: true }, target, revision + 1);
  return { preview, cmd, confirm, undo };
}

it("creates only reviewed, inert records and undoes a pristine import across restart", () => {
  const { preview, confirm, undo } = review();
  preview.items[0]!.text = "unreviewed mutation";
  expect(store.snapshot(operator, { page: "roster" }).agents).toEqual([]);
  const result = imports.submit(operator, confirm);
  expect(result).toMatchObject({ status: "accepted", revision: 1 });
  const ref = { agentId: result.id, hostId };
  expect(store.snapshot(operator, { page: "roster" }).agents).toMatchObject([
    { agentId: ref.agentId, state: "paused", learning: false, discovery: false, modelId: null, mode: "observe" },
  ]);
  const db = store.db;
  for (const table of ["grants", "bindings", "messages", "executions", "outbox"]) {
    expect(db.prepare(`SELECT 1 FROM ${table}`).get()).toBeUndefined();
  }
  expect(db.prepare("SELECT kind,text,enabled FROM knowledge ORDER BY kind").all()).toEqual([
    { kind: "instruction", text: soul.text, enabled: 0 }, { kind: "skill", text: files[1]!.text, enabled: 0 },
  ]);
  expect(db.prepare("SELECT state,summary,nextCheck FROM items").get()).toEqual({ state: "paused", summary: job.prompt, nextCheck: null });
  expect(db.prepare("SELECT enabled,nextAt,routineId FROM schedules").get()).toEqual({ enabled: 0, nextAt: null, routineId: null });
  expect(store.claimDue(now + 86_400_000, 10)).toEqual([]);
  expect(imports.submit(operator, confirm)).toEqual({ ...result, status: "duplicate" });
  expect(imports.submit(operator, { ...confirm, expectedRevision: 2 }).status).toBe("conflict");
  const repeated = review();
  expect(imports.submit(operator, repeated.confirm)).toEqual({ ...result, status: "duplicate" });
  expect(imports.submit(operator, repeated.undo).status).toBe("blocked");
  store.close();
  store = new AgentStore({ registryDir, hostId });
  imports = new AgentImports(store, () => now);
  expect(imports.submit(operator, undo).status).toBe("accepted");
  expect(store.snapshot(operator, { page: "roster" }).agents).toEqual([]);
  expect(store.db.prepare("SELECT 1 FROM threads").get()).toBeUndefined();
  expect(imports.submit(operator, undo).status).toBe("duplicate");
});

it("binds to operator, target, revision and digest; expires reviews and refuses unreviewed ids", () => {
  const { preview, cmd, confirm } = review();
  const outsider: Actor = { kind: "operator", id: "other" };
  expect(imports.preview(outsider)).toBeUndefined();
  expect(imports.submit(outsider, confirm).status).toBe("blocked");
  expect(imports.submit({ kind: "agent", id: "model" }, cmd).status).toBe("blocked");
  expect(imports.submit(operator, { ...cmd, requestId: randomUUID(), target: { agentId: randomUUID(), hostId: randomUUID() } }).status).toBe("blocked");
  if (confirm.intent.kind !== "confirmImport") throw new Error("test input");
  for (const alteration of [{ digest: preview.sourceDigest }, { selected: ["made-up"] }, { replace: [preview.items[0]!.id] },
    { selected: [] }, { selected: [preview.items[0]!.id, preview.items[0]!.id] }, { name: "sk-abcdefghijklmnopqrstuv" }]) {
    expect(imports.submit(operator, command({ ...confirm.intent, ...alteration })).status).toBe("blocked");
  }
  expect(imports.submit(operator, { ...confirm, requestId: randomUUID(), expectedRevision: 1 }).status).toBe("conflict");
  now += 16 * 60_000;
  expect(imports.preview(operator)).toBeUndefined();
  expect(imports.submit(operator, confirm).status).toBe("blocked");
  expect(store.snapshot(operator, { page: "roster" }).agents).toEqual([]);
});

it("preserves local edits, skips identical records, and requires explicit replacement before reversible conflicts", () => {
  const initial = review();
  const { id } = imports.submit(operator, initial.confirm);
  const ref = { hostId, agentId: id };
  const repeated = review(files, ref, 1);
  expect(repeated.preview.items.map(i => i.status)).toEqual(["duplicate", "duplicate", "duplicate"]);
  expect(imports.submit(operator, repeated.confirm).status).toBe("duplicate");
  const proposed = files.map(f => f.name === soul.name ? { ...soul, text: "New instruction" } : f);
  const stale = review(proposed, ref, 1);
  const record = store.db.prepare("SELECT id FROM knowledge WHERE kind='instruction'").get()!;
  const edit = command({ kind: "editKnowledge", knowledgeKind: "instruction", id: String(record.id),
    title: "Renamed locally", text: "Keep this edit", enabled: true }, ref, 1);
  expect(store.apply(operator, edit, now).status).toBe("accepted");
  expect(imports.submit(operator, stale.confirm).status).toBe("conflict");
  const next = review(proposed, ref, 2);
  const conflict = next.preview.items.find(i => i.status === "conflict")!;
  expect(conflict.before).toContain("Keep this edit");
  expect(imports.submit(operator, next.confirm).status).toBe("blocked");
  if (next.confirm.intent.kind !== "confirmImport") throw new Error("test input");
  const replace = command({ ...next.confirm.intent, replace: [conflict.id] }, ref, 2);
  expect(imports.submit(operator, replace)).toMatchObject({ status: "accepted", revision: 3 });
  const read = store.db.prepare("SELECT title,text,enabled FROM knowledge WHERE kind='instruction'");
  expect(read.get()).toMatchObject({ text: "New instruction", enabled: 0 });
  expect(imports.submit(operator, next.undo).status).toBe("accepted");
  expect(read.get()).toEqual({ title: "Renamed locally", text: "Keep this edit", enabled: 1 });
  expect(imports.submit(operator, initial.undo).status).toBe("accepted");
  expect(read.get()).toMatchObject({ text: "Keep this edit" });
  expect(store.db.prepare("SELECT 1 FROM knowledge WHERE kind='skill'").get()).toBeUndefined();
  expect(store.db.prepare("SELECT 1 FROM items").get()).toBeUndefined();
  expect(store.snapshot(operator, { page: "roster" }).agents[0]!.agentId).toBe(id);
});

it("detects independent schedule edits between review and confirmation and does not undo the operator's work", () => {
  const initial = review();
  const { id } = imports.submit(operator, initial.confirm);
  const ref = { hostId, agentId: id };
  const changed = [{ name: "cron/jobs.json", text: JSON.stringify([{ ...job, prompt: "Replacement" }]) }];
  const next = review(changed, ref, 1);
  const conflict = next.preview.items[0]!;
  expect(conflict.status).toBe("conflict");
  expect(conflict.before).toContain(job.prompt);
  if (next.confirm.intent.kind !== "confirmImport") throw new Error("test input");
  const replace = command({ ...next.confirm.intent, replace: [conflict.id] }, ref, 1);
  store.db.prepare("UPDATE schedules SET revision=revision+1,timeZone='Asia/Tokyo'").run();
  expect(imports.submit(operator, replace).status).toBe("conflict");
  expect(imports.submit(operator, initial.undo).status).toBe("accepted");
  expect(store.db.prepare("SELECT timeZone FROM schedules").get()).toMatchObject({ timeZone: "Asia/Tokyo" });
  expect(store.db.prepare("SELECT summary FROM items").get()).toMatchObject({ summary: job.prompt });
  expect(store.db.prepare("SELECT 1 FROM knowledge").get()).toBeUndefined();
});

it("reverses an explicitly replaced job without enabling it or removing unrelated records", () => {
  const initial = review();
  const { id } = imports.submit(operator, initial.confirm);
  const ref = { hostId, agentId: id };
  const next = review([{ name: "cron/jobs.json", text: JSON.stringify([{ ...job, prompt: "Revised", schedule: "0 10 * * *" }]) }], ref, 1);
  if (next.confirm.intent.kind !== "confirmImport") throw new Error("test input");
  const replace = command({ ...next.confirm.intent, replace: [next.preview.items[0]!.id] }, ref, 1);
  expect(imports.submit(operator, replace).status).toBe("accepted");
  const jobRecord = store.db.prepare("SELECT summary,schedule,enabled,state FROM items JOIN schedules ON items.id=schedules.itemId");
  expect(jobRecord.get()).toMatchObject({ summary: "Revised", enabled: 0, state: "paused" });
  expect(imports.submit(operator, next.undo).status).toBe("accepted");
  expect(jobRecord.get()).toMatchObject({ summary: job.prompt, enabled: 0, state: "paused" });
  expect(JSON.parse(String(jobRecord.get()!.schedule))).toEqual({ kind: "cron", expr: job.schedule });
  expect(store.db.prepare("SELECT text FROM knowledge WHERE kind='instruction'").get()).toMatchObject({ text: soul.text });
});

it("revalidates client input and imports only selected sanitized OpenClaw records", () => {
  const intent = { kind: "previewImport", format: "openclaw", files: [soul, { name: "memory/2026-01-01.md", text: "Remember\npassword=hidden" }] } as const;
  expect(imports.submit(operator, command({ ...intent, files: [{ name: "../SOUL.md", text: "bad" }] })).status).toBe("blocked");
  expect(imports.submit(operator, command({ ...intent, files: [...intent.files] })).status).toBe("accepted");
  const preview = imports.preview(operator)!;
  expect(JSON.stringify(preview)).not.toContain("hidden");
  const result = imports.submit(operator, command({ kind: "confirmImport", digest: preview.digest, name: "Book",
    selected: [preview.items.find(i => i.kind === "fact")!.id], replace: [] }));
  expect(result.status).toBe("accepted");
  expect(store.db.prepare("SELECT text FROM knowledge").all()).toEqual([{ text: "Remember\n[REDACTED]" }]);
  expect(JSON.stringify(store.db.prepare("SELECT * FROM inbox").all())).not.toContain("hidden");
});
