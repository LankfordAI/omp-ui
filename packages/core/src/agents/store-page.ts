import type { DatabaseSync, SQLInputValue, SQLOutputValue } from "node:sqlite";
import { hash } from "./store-receipt";
import { deriveProfile, parseInstallInputs, templateDigest } from "./store-studio";
import { BUNDLED_TEMPLATES } from "./template-catalog";
import { canonicalTemplateJson } from "./templates";
import type {
  Actor,
  AgentConnection,
  AgentExchange,
  AgentHandoff,
  AgentInstall,
  AgentOutput,
  AgentPage,
  AgentParticipant,
  AgentQuery,
  AgentTemplateRecord,
} from "./types";

const json: Record<string, true> = {
  actor: true, fields: true, peer: true, sources: true, condition: true,
  evidence: true, schedule: true, scope: true, knowledgeIds: true,
};
const flags: Record<string, true> = {
  learning: true, discovery: true, vacation: true, enabled: true, locked: true,
  urgent: true, pinned: true, followNew: true, autoShare: true,
};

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
  const { page } = query;
  const ref = "ref" in query ? query.ref : undefined;
  const threadId = "threadId" in query ? query.threadId : undefined;
  const itemId = "itemId" in query ? query.itemId : undefined;
  if (ref && ref.hostId !== hostId) throw new Error("Wrong agent host");
  if (!ref && (page === "agent" || page === "memory" || page === "thread" || page === "outputs" || page === "installs" || page === "jobReview" || page === "context")) {
    throw new Error("Agent required");
  }
  const settings = db.prepare("SELECT * FROM settings WHERE operator=?").get(actor.id);
  const wsRow = db.prepare("SELECT landing,revision FROM agent_workspace WHERE operator=?").get(actor.id);
  const result: AgentPage = {
    hostId, seq, next: null,
    primary: settings?.primaryAgentId ? { hostId: String(settings.primaryHostId), agentId: String(settings.primaryAgentId) } : null,
    primaryRevision: Number(settings?.revision ?? 0),
    workspace: {
      landing: (wsRow?.landing === "briefing" ? "briefing" : "resume"),
      revision: Number(wsRow?.revision ?? 0),
    },
    agents: [], grants: [], items: [], schedules: [], decisions: [], threads: [], messages: [], knowledge: [], versions: [],
    activity: [], bindings: [], resources: [], models: [],
  };
  const limit = Math.min(100, Math.max(1, ("limit" in query ? query.limit : undefined) ?? 50));
  const rawCursor = "cursor" in query ? query.cursor : undefined;
  // Histories and the roster use keysets, so appending a message cannot
  // repeat one from the preceding page. Composite views have unrelated keys
  // (activity seq vs. agent rowid, etc.); page them by rank within the same
  // snapshot sequence. Clients refetch a composite view on seq changes.
  const single = page === "thread" || page === "activity" || page === "roster" || page === "outputs" || page === "installs" || page === "exchanges";
  const cursor = rawCursor ?? (single ? Number.MAX_SAFE_INTEGER : 0);
  function select<T>(into: T[], columns: string, table: string, where: string, args: SQLInputValue[], key = "rowid"): void {
    const sql = `SELECT ${key} AS cursor,${columns} FROM ${table} WHERE ${where}`;
    const rows = single
      ? db.prepare(`${sql} AND ${key}<? ORDER BY ${key} DESC LIMIT ?`).all(...args, cursor, limit + 1)
      : db.prepare(`${sql} ORDER BY ${key} DESC LIMIT ? OFFSET ?`).all(...args, limit + 1, cursor);
    if (rows.length > limit) {
      rows.pop();
      result.next = single ? Number(rows[limit - 1]!.cursor) : cursor + limit;
    }
    for (const row of rows) into.push(project(row) as T);
  }

  // Dedicated Studio & Participation query pages
  if (page === "image") {
    const img = db.prepare("SELECT png FROM agent_images WHERE digest=?").get(query.digest);
    result.imagePngBase64 = img?.png ? Buffer.from(img.png as Uint8Array).toString("base64") : null;
    return result;
  }
  if (page === "catalog") {
    const stored: AgentTemplateRecord[] = [];
    select(stored, "id,version,digest,origin,manifest,createdAt", "agent_templates", "1", []);
    const bundled: AgentTemplateRecord[] = (rawCursor ?? 0) === 0
      ? BUNDLED_TEMPLATES.map((t) => ({
          id: t.id,
          version: t.version,
          digest: templateDigest(t),
          origin: "bundled",
          manifest: canonicalTemplateJson(t),
          createdAt: 0,
        }))
      : [];
    result.templates = [...bundled, ...stored];
    return result;
  }
  if (page === "connections") {
    const connections: AgentConnection[] = [];
    select(connections, "id,kind,label,accountRef,descriptor,revision,disabledAt", "agent_connections", "1", []);
    result.connections = connections;
    return result;
  }
  if (page === "outputs") {
    const outputs: AgentOutput[] = [];
    select(outputs, "id,agentId,executionId,threadId,itemId,kind,title,body,sources,at", "agent_outputs", "agentId=?", [ref!.agentId]);
    result.outputs = outputs;
    return result;
  }
  if (page === "installs") {
    const rows: Array<Record<string, unknown>> = [];
    select(rows, "id,agentId,templateId,version,digest,ownerLabel,inputs,stage,itemId,revision", "agent_installs", "agentId=?", [ref!.agentId]);
    result.installs = rows.map((r) => {
      const parsed = parseInstallInputs(String(r.inputs));
      return {
        id: String(r.id),
        agentId: String(r.agentId),
        templateId: String(r.templateId),
        version: Number(r.version),
        digest: String(r.digest),
        ownerLabel: String(r.ownerLabel),
        ...(parsed.jobKey ? { jobKey: parsed.jobKey } : {}),
        inputs: parsed.inputs,
        resourceIds: parsed.resourceIds,
        skillIds: parsed.skillIds,
        schedule: parsed.schedule,
        stage: r.stage as AgentInstall["stage"],
        itemId: r.itemId ? String(r.itemId) : null,
        revision: Number(r.revision),
      };
    });
    return result;
  }
  if (page === "participants") {
    const participants: AgentParticipant[] = [];
    select(
      participants,
      "id,agentId,sessionId,tabId,processKey,agentEpoch,scope,contextDigest,mode,followNew,autoShare,knowledgeIds,expiresAt,turnsLeft,autoReviewsLeft,autoSharesLeft,lastReviewAt,heartbeatAt,revision,endedAt,reason",
      "agent_participants",
      "sessionId=? AND endedAt IS NULL",
      [query.sessionId],
    );
    result.participants = participants;
    return result;
  }
  if (page === "exchanges") {
    const rows = db.prepare(`SELECT e.rowid AS cursor,e.id,e.agentId,e.sessionId,e.participantId,e.threadId,
      e.executionId,e.anchor,e.question,e.reply,e.contextDigest,e.state,e.at,e.revision,
      s.state AS shareState,s.wakeId AS wakeId
      FROM agent_exchanges e LEFT JOIN agent_shares s ON s.exchangeId=e.id
      WHERE e.sessionId=? AND e.rowid<? ORDER BY e.rowid DESC LIMIT ?`)
      .all(query.sessionId, cursor, limit + 1);
    if (rows.length > limit) {
      rows.pop();
      result.next = Number(rows[limit - 1]!.cursor);
    }
    result.exchanges = rows.map((r) => ({
      id: String(r.id),
      agentId: String(r.agentId),
      sessionId: String(r.sessionId),
      participantId: r.participantId ? String(r.participantId) : null,
      threadId: String(r.threadId),
      executionId: String(r.executionId),
      anchor: String(r.anchor),
      question: String(r.question),
      reply: r.reply !== null ? String(r.reply) : null,
      contextDigest: String(r.contextDigest),
      state: r.state as AgentExchange["state"],
      at: Number(r.at),
      revision: Number(r.revision),
      shareState: (r.shareState as AgentExchange["shareState"]) ?? null,
      wakeId: r.wakeId ? String(r.wakeId) : null,
    }));
    return result;
  }
  if (page === "context" || page === "jobReview") {
    // Populated by AgentService after owner-side verification / pricing computation.
    const columns = `id AS agentId,hostId,name,avatar,purpose,instructions,modelId,thinkingLevel,mode,learning,discovery,vacation,timeZone,
      frequencyMinutes,startHour,endHour,dailyMicroUsd,dailyCalls,dailyTokens,timeoutSeconds,state,revision,epoch,homeId,updatedAt`;
    const agent = db.prepare(`SELECT ${columns} FROM agents WHERE id=?`).get(ref!.agentId);
    if (!agent) throw new Error("Agent unavailable");
    result.agents.push(project(agent) as AgentPage["agents"][number]);
    result.profiles = [deriveProfile(db, ref!.agentId, String(agent.name), agent.discovery === 1)];
    return result;
  }

  const owner = ref ? "agentId=?" : "1";
  const args = ref ? [ref.agentId] : [];
  const item = owner + (itemId ? " AND itemId=?" : "");
  const itemArgs = itemId ? [...args, itemId] : args;
  if (page === "roster" || page === "briefing" || page === "queue" || ref) {
    const columns = `id AS agentId,hostId,name,avatar,purpose,instructions,modelId,thinkingLevel,mode,learning,discovery,vacation,timeZone,
      frequencyMinutes,startHour,endHour,dailyMicroUsd,dailyCalls,dailyTokens,timeoutSeconds,state,revision,epoch,homeId,updatedAt`;
    if (ref) {
      const agent = db.prepare(`SELECT ${columns} FROM agents WHERE id=?`).get(ref.agentId);
      if (!agent) throw new Error("Agent unavailable");
      result.agents.push(project(agent) as AgentPage["agents"][number]);
    } else select(result.agents, columns, "agents", "1", []);
    if (result.agents.length > 0) {
      result.profiles = result.agents.map((a) => deriveProfile(db, a.agentId, a.name, a.discovery));
    }
  }
  if (page === "agent") {
    select(result.grants, "id,agentId,actor,source,resourceId,verb,fields,effect,expiresAt,peer,recipientId,revision,revokedAt", "grants", owner, args);
    select(result.bindings, "id,agentId,kind,accountId,recipientId,enabled,revision", "bindings", owner, args);
    // Exclude session-only background threads from general agent Home/topic views.
    select(result.threads, "id,agentId,kind,title,audience,origin,epoch", "threads", `${owner} AND audience='operator' AND kind!='background'`, args);
    const handoffs: AgentHandoff[] = [];
    select(handoffs, "agentId,itemId,hostId,tabId,sessionId,status", "agent_handoffs", owner, args);
    result.handoffs = handoffs;
  }
  if (page === "agent" || page === "briefing" || page === "queue" || page === "schedules") {
    select(result.items, "id,agentId,kind,summary,quote,state,revision,evidence,condition,dueAt,nextCheck,urgent,result,updatedAt",
      "items", owner + (itemId ? " AND id=?" : ""), itemArgs);
    // Hide actively snoozed suggestions across Briefing, Queue, and AgentInspector until their 7d untilMs expires
    // (automatically resurfacing once now >= untilMs without permanently dismissing the item).
    const nowMs = Date.now();
    const activeSnoozes = db.prepare(`SELECT agentId,topicHash FROM agent_suggestion_keys
      WHERE decision='snoozed' AND untilMs IS NOT NULL AND untilMs>?`).all(nowMs);
    if (activeSnoozes.length > 0) {
      const snoozedSet = new Set(activeSnoozes.map((r) => `${String(r.agentId)}:${String(r.topicHash)}`));
      result.items = result.items.filter((it) => {
        if (it.state !== "suggested") return true;
        const norm = it.summary.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
        const th = hash(norm);
        return !snoozedSet.has(`${it.agentId}:${th}`);
      });
    }
    select(result.schedules, "id,agentId,itemId,kind,schedule,timeZone,enabled,locked,revision,nextAt,routineId", "schedules", item, itemArgs);
    select(result.decisions, "id,agentId,itemId,revision,epoch,digest,effect,evidence,expiresAt,verdict", "decisions", item, itemArgs);
  }
  if (page === "thread") {
    const id = threadId ?? result.agents[0]!.homeId;
    const thread = db.prepare(`SELECT id,agentId,kind,title,audience,origin,epoch FROM threads
      WHERE agentId=? AND id=? AND audience='operator' AND kind!='background'`).get(ref!.agentId, id);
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
