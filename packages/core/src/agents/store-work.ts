import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { isValidTimeZone, type PromptSchedule } from "../scheduled-prompt";
import { checkOutstanding, enqueueSchedule, nextAgentRun } from "./schedule";
import type { PreparedRoutine } from "./store";
import { activity, fence } from "./store-execution";
import { accepted, blocked, canonical, conflict, hash } from "./store-receipt";
import type { Actor, AgentIntent, AgentItem, AgentState, ItemInput, Receipt } from "./types";

type ItemCommand = Extract<AgentIntent, { kind: "manageItem" }>;
type ScheduleCommand = Extract<AgentIntent, { kind: "manageSchedule" }>;
export interface AgentRow {
  id: string; homeId: string; revision: number; epoch: number; state: AgentState;
}

function conditionAllowed(db: DatabaseSync, agentId: string, value: ItemInput, now: number): boolean {
  return !value.condition || !!db.prepare(`SELECT 1 FROM grants WHERE id=? AND agentId=? AND verb='read' AND effect='allow'
    AND revokedAt IS NULL AND (expiresAt IS NULL OR expiresAt>?)`).get(value.condition.grantId, agentId, now);
}

function suggestionHash(value: ItemInput): string {
  const normalize = (v: string) => v.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
  return hash(canonical([normalize(value.summary), normalize(value.quote), value.condition]));
}

function nextCheck(value: ItemInput, now: number): number | null {
  return value.condition ? now : value.dueAt;
}

export function manageItem(db: DatabaseSync, actor: Actor, agent: AgentRow, command: ItemCommand, expected: number, now: number): Receipt {
  const { id: agentId } = agent;
  const { action, value } = command;
  if (value && !conditionAllowed(db, agentId, value, now)) return blocked(agentId, expected, "Condition requires an active read grant");
  if (!("itemId" in command)) {
    if (expected !== 0) return conflict(agentId, 0);
    const suggested = action === "suggest";
    const fingerprint = suggested ? suggestionHash(command.value) : null;
    if (fingerprint) {
      const existing = db.prepare("SELECT id,revision FROM items WHERE agentId=? AND suggestionHash=?").get(agentId, fingerprint);
      if (existing) return { ...accepted(String(existing.id), Number(existing.revision), String(existing.id)), status: "duplicate" };
    }
    const input = command.value;
    const id = randomUUID();
    db.prepare(`INSERT INTO items(id,agentId,actor,kind,summary,quote,state,condition,dueAt,nextCheck,urgent,updatedAt,suggestionHash)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, agentId, canonical(actor), suggested ? "suggestion" : "assignment", input.summary,
        input.quote, suggested ? "suggested" : "active", input.condition ? canonical(input.condition) : null, input.dueAt,
        suggested ? null : nextCheck(input, now), Number(input.urgent), now, fingerprint);
    return accepted(id, 1, id);
  }
  const id = command.itemId;
  const item = db.prepare("SELECT * FROM items WHERE id=? AND agentId=?").get(id, agentId);
  if (!item) return blocked(id, 0, "Item not found");
  const revision = Number(item.revision);
  if (revision !== expected) return conflict(id, revision);
  const state = item.state as AgentItem["state"];
  const invalid = () => blocked(id, revision, "Invalid item transition");
  const input = value ?? {
    summary: String(item.summary), quote: String(item.quote), dueAt: item.dueAt as number | null,
    urgent: item.urgent === 1, condition: item.condition ? JSON.parse(String(item.condition)) : null,
  };
  if (value && action !== "edit" && action !== "accept") return invalid();
  let to: AgentItem["state"];
  switch (command.action) {
    case "accept":
      if (state !== "suggested") return invalid();
      to = "active";
      break;
    case "edit":
      if (!value || state === "dismissed" || state === "resolved" || state === "unknown") return invalid();
      to = state === "waiting" || state === "blocked" ? "active" : state;
      break;
    case "dismiss":
      if (state !== "suggested") return invalid();
      to = "dismissed";
      break;
    case "undo":
      if (state !== "active" || item.kind !== "assignment") return invalid();
      to = "dismissed";
      break;
    case "pause":
      if (state !== "active" && state !== "waiting") return invalid();
      to = "paused";
      break;
    case "resume":
      if (state !== "paused") return invalid();
      to = "active";
      break;
    case "resolve":
      if (state === "dismissed" || state === "resolved" || state === "suggested") return invalid();
      to = "resolved";
      break;
    case "retry":
      if (state !== "blocked") return invalid();
      to = "active";
      break;
  }
  if (to === "active" && !conditionAllowed(db, agentId, input, now)) return blocked(id, revision, "Condition grant unavailable");
  fence(db, agentId, now, id);
  if (to === "resolved" || to === "dismissed") {
    db.prepare("UPDATE schedules SET enabled=0,nextAt=NULL,revision=revision+1 WHERE itemId=?").run(id);
  } else if (action === "resume") resumeSchedules(db, agentId, now, id);
  const scheduled = db.prepare("SELECT 1 FROM schedules WHERE itemId=?").get(id);
  let next = to === "active" && !scheduled ? nextCheck(input, now) : null;
  if (action === "retry" && !scheduled) next = now;
  if (action === "resume" && next !== null && next <= now && !input.condition) next = null;
  db.prepare(`UPDATE items SET summary=?,quote=?,condition=?,dueAt=?,urgent=?,state=?,kind=?,nextCheck=?,updatedAt=?,
    result=NULL,revision=? WHERE id=?`).run(input.summary, input.quote, input.condition ? canonical(input.condition) : null,
      input.dueAt, Number(input.urgent), to, action === "accept" ? "responsibility" : String(item.kind), next, now, revision + 1, id);
  return accepted(id, revision + 1, id);
}

export function resumeSchedules(db: DatabaseSync, agentId: string, now: number, itemId?: string): void {
  const overdue = db.prepare(`SELECT itemId,schedule,timeZone FROM schedules WHERE agentId=? AND enabled=1 AND nextAt<=?
    ${itemId ? "AND itemId=?" : ""}`).all(agentId, now, ...(itemId ? [itemId] : []));
  for (const row of overdue) {
    const schedule: PromptSchedule = JSON.parse(String(row.schedule));
    const next = nextAgentRun(schedule, String(row.timeZone), now);
    db.prepare("UPDATE schedules SET nextAt=?,enabled=? WHERE itemId=?").run(next, Number(next !== null), String(row.itemId));
    activity(db, agentId, now, schedule.kind === "once" ? "schedule:overdue" : "schedule:skipped", String(row.itemId));
  }
  if (!itemId) {
    const missed = db.prepare(`UPDATE items SET nextCheck=NULL,revision=revision+1,updatedAt=? WHERE agentId=? AND state='active'
      AND condition IS NULL AND nextCheck<=? RETURNING id`).all(now, agentId, now);
    for (const row of missed) activity(db, agentId, now, "item:overdue", String(row.id));
  }
}

export function manageSchedule(db: DatabaseSync, actor: Actor, agent: AgentRow, command: ScheduleCommand, expected: number,
  now: number, prepared?: PreparedRoutine): Receipt {
  const { action, itemId, value } = command;
  const item = db.prepare("SELECT state,summary FROM items WHERE id=? AND agentId=?").get(itemId, agent.id);
  if (!item) return blocked(itemId, 0, "Item not found");
  const row = db.prepare("SELECT * FROM schedules WHERE itemId=?").get(itemId);
  const id = row ? String(row.id) : randomUUID();
  const revision = Number(row?.revision ?? 0);
  if (expected !== revision) return conflict(id, revision);
  if (actor.kind !== "operator") return blocked(id, revision, "Operator required");
  const transfer = action === "associate" || (action === "dryRun" && command.routineId !== undefined);
  if (!row && action !== "upsert" && action !== "dryRun" && !transfer) return blocked(itemId, 0, "Schedule not found");
  if (transfer) {
    if (item.state !== "active" || checkOutstanding(db, itemId)) return blocked(id, revision, "Active, idle item required");
    if (!prepared?.review || !prepared.value || prepared.routineId !== command.routineId || row?.routineId ||
        db.prepare("SELECT 1 FROM schedules WHERE routineId=?").get(prepared.routineId)) {
      return blocked(id, revision, "Verified Routine transfer required");
    }
    const { digest, reason, sourceDigest } = prepared.review;
    if (action === "dryRun") return { ...accepted(digest, revision, itemId), reason };
    if (command.digest !== digest) return conflict(id, revision, "Routine or policy changed; review again");
    // This paused link IS the write-ahead transfer intent. It commits before
    // any write to the ordinary store. An interrupted handover never re-arms.
    fence(db, agent.id, now, itemId);
    db.prepare(`INSERT INTO schedules(id,agentId,itemId,schedule,timeZone,enabled,locked,nextAt,routineId,routineDigest)
      VALUES(?,?,?,?,?,0,1,NULL,?,?) ON CONFLICT(itemId) DO UPDATE SET schedule=excluded.schedule,
      timeZone=excluded.timeZone,enabled=0,locked=1,nextAt=NULL,routineId=excluded.routineId,
      routineDigest=excluded.routineDigest,revision=revision+1`).run(id, agent.id, itemId, canonical(prepared.value.schedule),
        prepared.value.timeZone, prepared.routineId, sourceDigest);
    db.prepare("UPDATE items SET nextCheck=NULL WHERE id=?").run(itemId);
  } else if (action === "upsert" || action === "dryRun") {
    if (item.state !== "active") return blocked(itemId, revision, "An active item is required");
    const schedule: PromptSchedule | undefined = value?.schedule ?? (row ? JSON.parse(String(row.schedule)) : undefined);
    if (!schedule) return blocked(itemId, revision, "Schedule required");
    const zone = value?.timeZone ?? String(row?.timeZone);
    if (!isValidTimeZone(zone)) return blocked(id, revision, "Invalid time zone");
    const next = nextAgentRun(schedule, zone, now);
    if (next === null && (value?.enabled || action === "dryRun" || schedule.kind === "cron")) return blocked(itemId, revision, "No future occurrence");
    if (action === "dryRun") return { ...accepted(row ? id : itemId, revision, itemId), reason: `Next: ${new Date(next!).toISOString()}` };
    if (!value) return blocked(id, revision, "Schedule required");
    if (row?.routineId && value.enabled && prepared?.routineId !== row.routineId) return blocked(id, revision, "Linked policy required");
    fence(db, agent.id, now, itemId);
    db.prepare(`INSERT INTO schedules(id,agentId,itemId,schedule,timeZone,enabled,locked,nextAt) VALUES(?,?,?,?,?,?,?,?)
      ON CONFLICT(itemId) DO UPDATE SET schedule=excluded.schedule,timeZone=excluded.timeZone,enabled=excluded.enabled,
      locked=excluded.locked,nextAt=excluded.nextAt,revision=revision+1`).run(id, agent.id, itemId,
        canonical(schedule), zone, Number(value.enabled), Number(value.locked), value.enabled ? next : null);
    db.prepare("UPDATE items SET nextCheck=NULL WHERE id=?").run(itemId);
  } else if (action === "run") {
    if (item.state !== "active" || agent.state !== "active") return blocked(id, revision, "Work paused");
    if (row?.routineId && prepared?.routineId !== row.routineId) return blocked(id, revision, "Linked policy required");
    if (checkOutstanding(db, itemId)) {
      return blocked(id, revision, "Check in progress or awaiting reconciliation");
    }
    const execution = enqueueSchedule(db, actor, agent.id, agent.epoch, agent.homeId, String(item.summary), now, itemId, id, revision);
    return accepted(execution, revision, itemId);
  } else if (action === "delete") {
    if (row?.routineId) return blocked(id, revision, "Unlink original Routine first");
    fence(db, agent.id, now, itemId);
    db.prepare("DELETE FROM schedules WHERE id=?").run(id);
  } else {
    if (action === "unlink" && (!row?.routineId || prepared?.routineId !== row.routineId || checkOutstanding(db, itemId))) {
      return blocked(id, revision, "Idle, verified Routine link required");
    }
    fence(db, agent.id, now, itemId);
    db.prepare(`UPDATE schedules SET enabled=0,nextAt=NULL,routineId=?,routineDigest=?,revision=revision+1 WHERE id=?`)
      .run(action === "unlink" ? null : row?.routineId ?? null, action === "unlink" ? null : row?.routineDigest ?? null, id);
  }
  return accepted(id, revision + 1, itemId);
}

export function decide(db: DatabaseSync, agent: AgentRow, intent: Extract<AgentIntent, { kind: "decide" }>, expected: number, now: number): Receipt {
  const id = intent.decisionId;
  const decision = db.prepare(`SELECT d.*,i.state FROM decisions d JOIN items i ON d.itemId=i.id WHERE d.id=? AND d.agentId=?`).get(id, agent.id);
  if (!decision) return blocked(id, 0, "Decision not found");
  const revision = Number(decision.revision);
  const itemId = String(decision.itemId);
  if (decision.digest !== intent.digest) return conflict(id, revision, "Effect changed");
  if (decision.verdict === intent.verdict) return { ...accepted(id, revision, itemId), status: "duplicate" };
  if (decision.verdict !== null || revision !== expected) return conflict(id, revision, "Decision changed");
  if (decision.state !== "waiting") return blocked(id, revision, "Item no longer waiting");
  const expired = decision.epoch !== agent.epoch || Number(decision.expiresAt) <= now;
  const verdict = expired ? "expired" : intent.verdict;
  db.prepare("UPDATE decisions SET verdict=?,revision=revision+1 WHERE id=?").run(verdict, id);
  db.prepare(`UPDATE items SET state=?,result=?,nextCheck=?,updatedAt=?,revision=revision+1 WHERE id=?`)
    .run(verdict === "approve" ? "active" : "blocked", verdict === "approve" ? null : `Decision ${verdict}`,
      verdict === "approve" ? now : null, now, itemId);
  if (expired) {
    activity(db, agent.id, now, "decision:expired", itemId);
    return { ...blocked(id, revision + 1, "Decision expired"), itemId };
  }
  return accepted(id, revision + 1, itemId);
}
