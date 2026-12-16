import type { DatabaseSync, SQLInputValue, SQLOutputValue } from "node:sqlite";
import type { Actor, AgentPage, AgentQuery } from "./types";

const json: Record<string, true> = { actor: true, fields: true, peer: true, sources: true, condition: true, evidence: true, schedule: true };
const flags: Record<string, true> = { learning: true, discovery: true, vacation: true, enabled: true, locked: true, urgent: true };

function project(row: Record<string, SQLOutputValue>): unknown {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (key === "cursor" || (value === null && (key === "peer" || key === "recipientId"))) continue;
    result[key] = flags[key] ? value === 1 : json[key] && typeof value === "string" ? JSON.parse(value) : value;
  }
  return result;
}

export function readPage(db: DatabaseSync, hostId: string, seq: number, actor: Actor, query: AgentQuery): AgentPage {
  if (actor.kind !== "operator") throw new Error("Operator required");
  const { ref, threadId, itemId, page } = query;
  if (ref && ref.hostId !== hostId) throw new Error("Wrong agent host");
  if (!ref && (page === "agent" || page === "memory" || page === "thread")) throw new Error("Agent required");
  const settings = db.prepare("SELECT * FROM settings WHERE operator=?").get(actor.id);
  const result: AgentPage = {
    hostId, seq, next: null,
    primary: settings?.primaryAgentId ? { hostId: String(settings.primaryHostId), agentId: String(settings.primaryAgentId) } : null,
    primaryRevision: Number(settings?.revision ?? 0),
    agents: [], grants: [], items: [], schedules: [], decisions: [], threads: [], messages: [], knowledge: [], versions: [],
    activity: [], bindings: [], resources: [], models: [],
  };
  const limit = Math.min(100, Math.max(1, query.limit ?? 50));
  // Histories and the roster use keysets, so appending a message cannot
  // repeat one from the preceding page. Composite views have unrelated keys
  // (activity seq vs. agent rowid, etc.); page them by rank within the same
  // snapshot sequence. Clients refetch a composite view on seq changes.
  const single = page === "thread" || page === "activity" || page === "roster";
  const cursor = query.cursor ?? (single ? Number.MAX_SAFE_INTEGER : 0);
  function select<T>(into: T[], columns: string, table: string, where: string, args: SQLInputValue[], key = "rowid"): void {
    const query = `SELECT ${key} AS cursor,${columns} FROM ${table} WHERE ${where}`;
    const rows = single
      ? db.prepare(`${query} AND ${key}<? ORDER BY ${key} DESC LIMIT ?`).all(...args, cursor, limit + 1)
      : db.prepare(`${query} ORDER BY ${key} DESC LIMIT ? OFFSET ?`).all(...args, limit + 1, cursor);
    if (rows.length > limit) {
      rows.pop();
      result.next = single ? Number(rows[limit - 1]!.cursor) : cursor + limit;
    }
    for (const row of rows) into.push(project(row) as T);
  }
  const owner = ref ? "agentId=?" : "1";
  const args = ref ? [ref.agentId] : [];
  const item = owner + (itemId ? " AND itemId=?" : "");
  const itemArgs = itemId ? [...args, itemId] : args;
  if (page === "roster" || page === "briefing" || page === "queue" || ref) {
    const columns = `id AS agentId,hostId,name,avatar,purpose,instructions,modelId,mode,learning,discovery,vacation,timeZone,
      frequencyMinutes,startHour,endHour,dailyMicroUsd,dailyCalls,dailyTokens,timeoutSeconds,state,revision,epoch,homeId,updatedAt`;
    if (ref) {
      const agent = db.prepare(`SELECT ${columns} FROM agents WHERE id=?`).get(ref.agentId);
      if (!agent) throw new Error("Agent unavailable");
      result.agents.push(project(agent) as AgentPage["agents"][number]);
    } else select(result.agents, columns, "agents", "1", []);
  }
  if (page === "agent") {
    select(result.grants, "id,agentId,actor,source,resourceId,verb,fields,effect,expiresAt,peer,recipientId,revision,revokedAt", "grants", owner, args);
    select(result.bindings, "id,agentId,kind,accountId,recipientId,enabled,revision", "bindings", owner, args);
    select(result.threads, "id,agentId,kind,title,audience,origin,epoch", "threads", `${owner} AND audience='operator'`, args);
  }
  if (page === "agent" || page === "briefing" || page === "queue" || page === "schedules") {
    select(result.items, "id,agentId,kind,summary,quote,state,revision,evidence,condition,dueAt,nextCheck,urgent,result,updatedAt",
      "items", owner + (itemId ? " AND id=?" : ""), itemArgs);
    select(result.schedules, "id,agentId,itemId,kind,schedule,timeZone,enabled,locked,revision,nextAt,routineId", "schedules", item, itemArgs);
    select(result.decisions, "id,agentId,itemId,revision,epoch,digest,effect,evidence,expiresAt,verdict", "decisions", item, itemArgs);
  }
  if (page === "thread") {
    const id = threadId ?? result.agents[0]!.homeId;
    const thread = db.prepare(`SELECT id,agentId,kind,title,audience,origin,epoch FROM threads
      WHERE agentId=? AND id=? AND audience='operator'`).get(ref!.agentId, id);
    if (!thread) throw new Error("Thread unavailable");
    result.threads.push(project(thread) as AgentPage["threads"][number]);
    select(result.messages, "id,threadId,seq,role,text,at,epoch,sources,originSessionId", "messages", "threadId=?", [id], "seq");
  }
  if (page === "memory") {
    const columns = "id,agentId,kind,title,text,revision,enabled,updatedAt";
    select(result.knowledge, columns, "knowledge", owner, args);
    select(result.versions, columns, "versions", owner, args);
  }
  if (page === "activity" || page === "briefing") {
    select(result.activity, "seq,agentId,at,event,itemId", "activity", `${item} AND agentId IS NOT NULL`, itemArgs, "seq");
  }
  result.messages.reverse();
  return result;
}
