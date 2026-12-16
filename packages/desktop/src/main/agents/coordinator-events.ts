import { accepted, activity, blocked, canonical, conflict, hash, scanSecrets, type AgentStore } from "@omp-ui/core/agents/store";
import type { AgentBinding, Receipt } from "@omp-ui/core/agents/types";
import { eventResourceId } from "./sources";

/** The intake authenticates the binding and timestamp before calling accept.
 * This envelope has no authority to name a host, grant, actor or operation. */
export interface AgentEvent {
  bindingId: string;
  bindingRevision: number;
  eventKey: string;
  itemId: string;
  text: string;
  at: number;
}

export function ingest(store: AgentStore, event: AgentEvent, now: number): Receipt {
  const { bindingId, bindingRevision, eventKey, itemId, text, at } = event;
  if (typeof bindingId !== "string" || typeof itemId !== "string" || !Number.isSafeInteger(bindingRevision) ||
      typeof eventKey !== "string" || !/^[\w@.:-]{1,128}$/.test(eventKey) || typeof text !== "string" ||
      !Number.isSafeInteger(at) || Math.abs(now - at) > 300_000 || Buffer.byteLength(text) > 32_768 ||
      // eslint-disable-next-line no-control-regex
      /[\u0000-\u0008\u000b\u000e-\u001f\u007f\uD800-\uDFFF]/u.test(text) || scanSecrets(text) ||
      /\b\d{7,12}:[A-Za-z0-9_-]{32,}\b|-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text)) {
    return blocked("", 0, "Invalid event");
  }
  const db = store.db;
  const binding = db.prepare(`SELECT b.id,b.agentId,b.accountId,b.recipientId,b.revision FROM bindings b
    JOIN agents a ON a.id=b.agentId WHERE b.kind='event' AND b.enabled=1 AND b.revokedAt IS NULL
      AND b.id=? AND b.revision=? AND a.state!='archived' AND a.hostId=?`)
    .get(bindingId, bindingRevision, store.hostId) as Pick<AgentBinding, "id" | "agentId" | "accountId" | "recipientId" | "revision"> | undefined;
  if (!binding) return blocked(eventKey, 0, "Binding unavailable");
  const source = canonical(["event", bindingId, bindingRevision]);
  const digest = hash(text);
  const fingerprint = hash(canonical([itemId, digest]));
  const prior = db.prepare("SELECT hash,receipt FROM inbox WHERE source=? AND eventKey=?").get(source, eventKey);
  if (prior) {
    const receipt: Receipt = JSON.parse(String(prior.receipt));
    return prior.hash === fingerprint ? { ...receipt, status: "duplicate" } : conflict(eventKey, receipt.revision, "Event key reused");
  }
  if (db.prepare("SELECT 1 FROM inbox WHERE source=? AND at>? LIMIT 1 OFFSET 59").get(source, now - 60_000)) {
    return blocked(eventKey, 0, "Event rate exceeded");
  }
  const resource = eventResourceId(binding);
  // Support both ordinary condition-bound items AND installed template trigger items (agent_job_triggers + agent_job_access).
  const item = db.prepare(`SELECT i.revision,i.dueAt,g.id AS grantId,
      json_extract(i.condition,'$.op') AS op,json_extract(i.condition,'$.value') AS needle,
      0 AS isTrigger,
      a.state='active' AND (a.dailyMicroUsd>0 OR (a.dailyCalls>0 AND a.dailyTokens>0)) AS allowed
    FROM items i JOIN agents a ON a.id=i.agentId JOIN grants g ON g.id=json_extract(i.condition,'$.grantId')
    WHERE i.id=? AND i.state='active' AND i.agentId=? AND g.agentId=i.agentId AND g.source='event'
      AND g.verb='read' AND g.effect='allow' AND g.recipientId IS NULL AND g.resourceId=? AND g.revokedAt IS NULL
      AND g.peer IS NULL AND g.fields='["text"]' AND json_extract(g.actor,'$.kind')='operator'
      AND (g.expiresAt IS NULL OR g.expiresAt>?)
      AND NOT EXISTS (SELECT 1 FROM grants d WHERE d.agentId=g.agentId AND d.source=g.source AND d.resourceId=g.resourceId
        AND d.verb='read' AND d.effect='deny' AND d.revokedAt IS NULL AND (d.expiresAt IS NULL OR d.expiresAt>?))
      AND NOT EXISTS (SELECT 1 FROM schedules WHERE itemId=i.id)`)
    .get(itemId, binding.agentId, resource, now, now) ??
    db.prepare(`SELECT i.revision,i.dueAt,g.id AS grantId,NULL AS op,NULL AS needle,1 AS isTrigger,
      a.state='active' AND (a.dailyMicroUsd>0 OR (a.dailyCalls>0 AND a.dailyTokens>0)) AS allowed
    FROM agent_job_triggers tr
    JOIN items i ON i.id=tr.itemId AND i.agentId=tr.agentId
    JOIN agents a ON a.id=i.agentId
    JOIN agent_job_access ja ON ja.itemId=i.id AND ja.agentId=i.agentId
    JOIN grants g ON g.id=ja.grantId AND g.agentId=i.agentId
    WHERE i.id=? AND i.state='active' AND i.agentId=? AND tr.resourceId=? AND g.source='event'
      AND g.verb='read' AND g.effect='allow' AND g.recipientId IS NULL AND g.resourceId=? AND g.revokedAt IS NULL
      AND g.peer IS NULL AND (g.expiresAt IS NULL OR g.expiresAt>?)
      AND NOT EXISTS (SELECT 1 FROM grants d WHERE d.agentId=g.agentId AND d.source=g.source AND d.resourceId=g.resourceId
        AND d.verb='read' AND d.effect='deny' AND d.revokedAt IS NULL AND (d.expiresAt IS NULL OR d.expiresAt>?))`)
    .get(itemId, binding.agentId, resource, resource, now, now);
  if (!item) return blocked(eventKey, 0, "Event target unavailable");
  const write = db.prepare(`INSERT INTO source_events(resourceId,text,digest,at) VALUES(?,?,?,?)
    ON CONFLICT(resourceId) DO UPDATE SET text=excluded.text,digest=excluded.digest,at=excluded.at
    WHERE excluded.at>=source_events.at`).run(resource, text, digest, at);
  if (!write.changes) return blocked(eventKey, 0, "Stale event");
  // An authenticated positive reply is conclusive even if another event
  // replaces the current source record before the next permitted poll.
  const answered = !item.isTrigger && item.allowed && item.op === "missing" && Number(item.dueAt) > now &&
    typeof item.needle === "string" && item.needle.trim() && text.includes(item.needle);
  if (answered) {
    db.prepare(`UPDATE items SET state='resolved',nextCheck=NULL,result='Reply received',revision=revision+1,
      evidence=?,updatedAt=? WHERE id=?`).run(canonical([item.grantId, digest, String(at)]), now, itemId);
    db.prepare("UPDATE executions SET status='cancelled' WHERE itemId=? AND status='prepared'").run(itemId);
  } else if (!item.isTrigger) {
    // Only set nextCheck on non-trigger items; trigger items are dispatched exclusively via agent_job_triggers (no double-scheduling).
    db.prepare("UPDATE items SET nextCheck=min(coalesce(nextCheck,?),?) WHERE id=?").run(now, now, itemId);
  }
  const receipt = accepted(eventKey, Number(item.revision) + (answered ? 1 : 0), itemId);
  db.prepare("INSERT INTO inbox(source,eventKey,hash,receipt,at,itemId) VALUES(?,?,?,?,?,?)")
    .run(source, eventKey, fingerprint, JSON.stringify(receipt), now, itemId);
  activity(db, binding.agentId, now, "event:accepted", itemId);
  return receipt;
}
