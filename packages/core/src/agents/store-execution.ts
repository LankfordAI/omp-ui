import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Actor, Execution } from "./types";
import { canonical } from "./store-receipt";

export function activity(db: DatabaseSync, agentId: string | null, at: number, event: string, itemId: string | null = null): void {
  db.prepare("INSERT INTO activity(agentId,at,event,itemId) VALUES(?,?,?,?)").run(agentId, at, event, itemId);
}

export function enqueue(db: DatabaseSync, actor: Actor, agentId: string, epoch: number, threadId: string,
  input: string, now: number, itemId: string | null = null, messageId: string | null = null, originSessionId: string | null = null): string {
  const id = randomUUID();
  db.prepare(`INSERT INTO executions(id,agentId,threadId,epoch,itemId,rootId,kind,dueAt,actor,input,status,messageId,originSessionId)
    VALUES(?,?,?,?,?,?,?,?,?,?,'prepared',?,?)`).run(id, agentId, threadId, epoch, itemId, id,
      itemId ? "check" : "direct", now, canonical(actor), input, messageId, originSessionId);
  return id;
}

// A stop cannot prove an already claimed dispatch did not make it outside.
// Keep ambiguous reservations, effect IDs and delivery IDs for reconciliation.
export function fence(db: DatabaseSync, agentId: string, now: number, itemId?: string, automaticOnly = false): void {
  const where = "agentId=?" + (itemId ? " AND itemId=?" : "") + (automaticOnly ? " AND kind!='direct'" : "");
  const args = itemId ? [agentId, itemId] : [agentId];
  for (const table of ["effects", "outbox"]) {
    db.prepare(`UPDATE ${table} SET status=CASE WHEN status IN ('running','sending','claimed') THEN 'unknown' ELSE 'cancelled' END,
      leaseUntil=NULL WHERE executionId IN (SELECT id FROM executions WHERE ${where})
      AND status IN ('prepared','pending','running','sending','claimed','retry')`).run(...args);
  }
  db.prepare(`UPDATE executions SET status=CASE WHEN status='running' THEN 'unknown' ELSE 'cancelled' END, leaseUntil=NULL
    WHERE ${where} AND status IN ('prepared','running','pending','recorded')`).run(...args);
  db.prepare(`UPDATE decisions SET verdict='expired',revision=revision+1 WHERE verdict IS NULL AND agentId=?${itemId ? " AND itemId=?" : ""}`).run(...args);
  db.prepare(`UPDATE items SET state='blocked',nextCheck=NULL,result='Approval invalidated',updatedAt=?,revision=revision+1
    WHERE agentId=? AND state='waiting'${itemId ? " AND id=?" : ""}`).run(now, ...args);
}

export function reconcileStore(db: DatabaseSync, now: number): void {
  db.exec("UPDATE allocations SET status='unknown' WHERE status='reserved'");
  const uncertain = db.prepare(`SELECT DISTINCT agentId,itemId FROM executions WHERE status='running'
    OR id IN (SELECT executionId FROM effects WHERE status IN ('running','claimed')
      UNION SELECT executionId FROM outbox WHERE status IN ('running','claimed','sending'))`).all();
  for (const table of ["executions", "effects", "outbox"]) {
    db.exec(`UPDATE ${table} SET status='unknown',leaseUntil=NULL WHERE status IN ('running','claimed','sending')`);
  }
  for (const row of uncertain) {
    const agentId = String(row.agentId);
    const itemId = row.itemId as string | null;
    activity(db, agentId, now, "execution:unknown", itemId);
    if (itemId) {
      fence(db, agentId, now, itemId);
      db.prepare(`UPDATE items SET state='unknown',nextCheck=NULL,updatedAt=?,revision=revision+1 WHERE id=?
        AND state NOT IN ('dismissed','resolved')`).run(now, itemId);
    }
  }
  // On restart: cancel any still-prepared consult/participation/expired-scope executions so they
  // cannot be claimed after restart, mark uncertain in-flight ones unknown, end active memberships,
  // and purge temporary execution scope payloads.
  db.exec(`UPDATE executions SET status='cancelled',leaseUntil=NULL
    WHERE status='prepared' AND (kind='participation' OR id IN (
      SELECT executionId FROM agent_execution_scope WHERE kind IN ('consult','participation')
    ))`);
  db.prepare(`UPDATE executions SET status='cancelled',leaseUntil=NULL
    WHERE status='prepared' AND id IN (
      SELECT executionId FROM agent_execution_scope WHERE expiresAt IS NOT NULL AND expiresAt<=?
    )`).run(now);
  db.exec(`UPDATE agent_exchanges SET state='cancelled',revision=revision+1
    WHERE state='pending' AND executionId IN (SELECT id FROM executions WHERE status='cancelled')`);
  db.exec(`UPDATE agent_exchanges SET state='unknown',revision=revision+1
    WHERE state='pending' AND executionId IN (SELECT id FROM executions WHERE status='unknown')`);
  db.exec(`UPDATE agent_shares SET state='unknown' WHERE state='pending'`);
  db.prepare(`UPDATE agent_participants SET endedAt=?,reason='restart',followNew=0,autoShare=0,revision=revision+1
    WHERE endedAt IS NULL`).run(now);
  db.prepare(`DELETE FROM agent_execution_scope WHERE executionId IN
    (SELECT id FROM executions WHERE status IN ('delivered','cancelled','blocked','unknown'))
    OR (expiresAt IS NOT NULL AND expiresAt<=?)`).run(now);
  const expired = db.prepare(`UPDATE decisions SET verdict='expired',revision=revision+1 WHERE verdict IS NULL AND expiresAt<=?
    RETURNING agentId,itemId`).all(now);
  for (const { agentId, itemId } of expired) {
    db.prepare(`UPDATE items SET state='blocked',result='Decision expired',nextCheck=NULL,updatedAt=?,revision=revision+1
      WHERE id=? AND state='waiting'`).run(now, itemId);
    activity(db, String(agentId), now, "decision:expired", String(itemId));
  }
  const cutoff = now - 90 * 86_400_000;
  // Dedupe records have no payload. Retain them indefinitely: even an old
  // direct turn can have a still-open commitment descended from it.
  db.prepare(`DELETE FROM activity WHERE at<? AND (itemId IS NULL OR itemId IN
    (SELECT id FROM items WHERE state IN ('dismissed','resolved') AND updatedAt<?))`).run(cutoff, cutoff);
}

export function claim(db: DatabaseSync, now: number, limit: number): Execution[] {
  const claimed: Execution[] = [];
  // Re-evaluate concurrency and audience fences after each claim. Never claim
  // a running row a second time, even if its lease is long past due.
  const next = db.prepare(`SELECT e.id,e.agentId,e.threadId,e.epoch,e.itemId,e.rootId,e.parentId,e.kind,e.dueAt,e.actor,e.input,
    a.timeoutSeconds FROM executions e JOIN agents a ON a.id=e.agentId JOIN threads t ON t.id=e.threadId
    LEFT JOIN items i ON i.id=e.itemId
    WHERE e.status='prepared' AND e.kind!='worker' AND t.audience='operator'
      AND e.dueAt<=? AND e.epoch=a.epoch AND t.epoch=a.epoch AND a.state!='archived'
      AND NOT EXISTS (SELECT 1 FROM executions x WHERE x.threadId=e.threadId AND x.status='running')
      AND (e.itemId IS NULL OR i.state='active')
      AND (
        (e.kind='direct' AND (NOT EXISTS (SELECT 1 FROM agent_execution_scope sc WHERE sc.executionId=e.id AND sc.kind='consult') OR a.state='active'))
        OR (a.state='active' AND (a.dailyMicroUsd>0 OR (a.dailyCalls>0 AND a.dailyTokens>0))
          AND NOT EXISTS (SELECT 1 FROM executions x WHERE x.agentId=e.agentId AND x.status='running' AND x.kind!='direct')
          AND (SELECT count(*) FROM executions x WHERE x.status='running' AND x.kind!='direct')<2)
      )
      AND NOT EXISTS (SELECT 1 FROM agent_execution_scope sc WHERE sc.executionId=e.id AND sc.expiresAt IS NOT NULL AND sc.expiresAt<=?)
    ORDER BY e.kind='direct' DESC,i.urgent DESC,e.dueAt,e.rowid LIMIT 1`);
  const update = db.prepare("UPDATE executions SET status='running',attempts=attempts+1,leaseUntil=? WHERE id=?");
  while (claimed.length < Math.min(100, limit)) {
    const row = next.get(now, now);
    if (!row) break;
    const { timeoutSeconds, ...data } = row;
    const execution = { ...data, actor: JSON.parse(String(row.actor)), status: "running" } as Execution;
    update.run(now + Number(timeoutSeconds) * 1000, execution.id);
    activity(db, execution.agentId, now, "execution:running", execution.itemId);
    claimed.push(execution);
  }
  return claimed;
}
