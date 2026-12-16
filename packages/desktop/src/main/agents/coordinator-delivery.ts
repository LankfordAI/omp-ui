import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { activity, hash, type AgentStore } from "@omp-ui/core/agents/store";
import type { Execution } from "@omp-ui/core/agents/types";
import { loadRestrictedScope, parseParticipationAdvice } from "./restricted-input";

export interface Result { reply: string; sources: string[]; verifiedTexts?: string[] }
const retryAfter = [60_000, 300_000, 1_800_000];

// Record the outcome and finish the check atomically. Never repeat a turn to
// repair a missing message. No outbox row is needed for a silent observation.
export function record(db: DatabaseSync, run: Execution, result: Result | null, now: number): void {
  const scope = loadRestrictedScope(db, run.id);
  const id = result ? randomUUID() : null;
  if (result) {
    db.prepare("INSERT INTO results(id,executionId,reply,sources,at) VALUES(?,?,?,?,?)")
      .run(id, run.id, result.reply, JSON.stringify(result.sources), now);
  }

  // Restricted session consultations & automatic participation deliver atomically to agent_exchanges,
  // never into Home outbox fallback. Purge temporary context payload on terminal outcome.
  if (scope && (scope.kind === "consult" || scope.kind === "participation")) {
    const exchangeId = typeof scope.payload.exchangeId === "string" ? scope.payload.exchangeId : null;
    if (exchangeId) {
      const existing = db.prepare("SELECT state,participantId FROM agent_exchanges WHERE id=?").get(exchangeId);
      if (existing && existing.state === "pending") {
        if (scope.kind === "participation") {
          const parsed = result ? parseParticipationAdvice(result.reply) : null;
          const advice = parsed?.relevant && parsed.advice ? parsed.advice : "";
          const duplicate = advice && existing.participantId
            ? db.prepare(`SELECT 1 FROM agent_exchanges WHERE participantId=? AND reply=? AND state IN ('ready','shared') LIMIT 1`)
                .get(existing.participantId, advice)
            : null;
          if (!advice || duplicate) {
            db.prepare("UPDATE agent_exchanges SET state='dismissed',reply=NULL,revision=revision+1 WHERE id=?").run(exchangeId);
          } else {
            db.prepare("UPDATE agent_exchanges SET state='ready',reply=?,revision=revision+1 WHERE id=?").run(advice, exchangeId);
          }
        } else {
          const reply = result?.reply.trim() ?? "";
          if (reply) {
            db.prepare("UPDATE agent_exchanges SET state='ready',reply=?,revision=revision+1 WHERE id=?").run(reply, exchangeId);
          } else {
            db.prepare("UPDATE agent_exchanges SET state='dismissed',reply=NULL,revision=revision+1 WHERE id=?").run(exchangeId);
          }
        }
      }
    }
    db.prepare("UPDATE executions SET status='delivered',resultRef=?,leaseUntil=NULL WHERE id=?").run(id, run.id);
    db.prepare("DELETE FROM agent_execution_scope WHERE executionId=?").run(run.id);
    activity(db, run.agentId, now, scope.kind === "participation" ? "participation:recorded" : "consult:recorded", run.itemId);
    return;
  }

  // Restricted trial delivers privately into Home once and marks install as tried.
  if (scope && scope.kind === "trial" && result) {
    const installId = scope.installId;
    if (installId) {
      db.prepare("UPDATE agent_installs SET stage='tried',revision=revision+1 WHERE id=? AND agentId=? AND stage='draft'")
        .run(installId, run.agentId);
    }
    const label = scope.payload.sampleData ? "[Sample trial result]\n\n" : "[One-time trial result]\n\n";
    // Preserve trial source provenance in messages.sources so source-derived trial replies
    // are excluded from subsequent Home history queries (which filter WHERE sources='[]').
    const trialSources = Array.isArray(scope.payload.sourceRefs) && scope.payload.sourceRefs.length > 0
      ? scope.payload.sourceRefs
      : result.sources.length > 0
        ? result.sources
        : [`trial:${scope.installId ?? run.id}`];
    // Use run.id as message.id so saveOutput can link exact execution provenance cleanly.
    db.prepare(`INSERT INTO messages(id,threadId,role,text,at,epoch,sources,originSessionId)
      VALUES(?,?,'agent',?,?,?,?,NULL) ON CONFLICT(id) DO NOTHING`)
      .run(run.id, run.threadId, `${label}${result.reply}`, now, run.epoch, JSON.stringify(trialSources));
    db.prepare("UPDATE executions SET status='delivered',resultRef=?,leaseUntil=NULL WHERE id=?").run(id, run.id);
    db.prepare("DELETE FROM agent_execution_scope WHERE executionId=?").run(run.id);
    activity(db, run.agentId, now, "job:trial:delivered", run.itemId);
    return;
  }

  if (scope) {
    db.prepare("DELETE FROM agent_execution_scope WHERE executionId=?").run(run.id);
  }
  db.prepare("UPDATE executions SET status=?,resultRef=?,leaseUntil=NULL WHERE id=?")
    .run(result ? "recorded" : "delivered", id, run.id);
  activity(db, run.agentId, now, result ? "execution:recorded" : "check:silent", run.itemId);
}

// Reconstruct only the private thread delivery. External binding IDs must
// never fall back to Home (or vice versa). The outbox ID is the message ID.
export function queueResults(db: DatabaseSync, now: number): void {
  const records = db.prepare(`SELECT e.id,e.threadId,e.agentId,e.itemId,r.id AS resultId
    FROM executions e JOIN results r ON r.id=e.resultRef AND r.executionId=e.id
    JOIN threads t ON t.id=e.threadId AND t.agentId=e.agentId AND t.audience='operator' AND t.kind!='background'
    WHERE e.status='recorded'
      AND NOT EXISTS (SELECT 1 FROM agent_execution_scope sc WHERE sc.executionId=e.id)
      AND NOT EXISTS (SELECT 1 FROM outbox o WHERE o.executionId=e.id)`).all();
  for (const row of records) {
    const id = randomUUID();
    const execution = String(row.id);
    db.prepare("INSERT INTO effects(id,executionId,digest,status,resultRef) VALUES(?,?,?,'pending',?)")
      .run(id, execution, hash(`message:${row.threadId}:${row.resultId}`), row.resultId!);
    db.prepare(`INSERT INTO outbox(id,executionId,effectId,recipientId,status,resultRef)
      VALUES(?,?,?,?,'pending',?)`).run(id, execution, id, row.threadId!, row.resultId!);
    db.prepare("UPDATE executions SET status='pending' WHERE id=?").run(execution);
    activity(db, String(row.agentId), now, "delivery:pending", row.itemId as string | null);
  }

  // An explicit Retry on a failed delivery must not enqueue new inference.
  const retry = db.prepare(`SELECT o.id,e.id AS executionId,i.id AS itemId,i.agentId,r.reply FROM outbox o
    JOIN executions e ON e.id=o.executionId JOIN items i ON i.id=e.itemId
    JOIN results r ON r.id=e.resultRef AND r.executionId=e.id JOIN agents a ON a.id=i.agentId
    WHERE o.status='failed' AND o.bindingId IS NULL AND e.status='blocked' AND i.state='active' AND a.epoch=e.epoch
      AND (SELECT event FROM activity WHERE itemId=i.id ORDER BY seq DESC LIMIT 1)='manageItem:retry'`).all();
  for (const row of retry) {
    db.prepare("UPDATE outbox SET status='pending',attempts=0,retryAt=NULL WHERE id=?").run(row.id!);
    db.prepare("UPDATE effects SET status='pending' WHERE id=?").run(row.id!);
    db.prepare("UPDATE executions SET status='pending' WHERE id=?").run(row.executionId!);
    db.prepare(`UPDATE items SET nextCheck=NULL,result=?,state=CASE WHEN EXISTS
      (SELECT 1 FROM schedules WHERE itemId=items.id AND json_extract(schedule,'$.kind')='cron')
      THEN 'active' ELSE 'resolved' END WHERE id=?`).run(row.reply!, row.itemId!);
    activity(db, String(row.agentId), now, "delivery:manual", String(row.itemId));
  }
}

/** The only transport here is an idempotent INSERT into the same SQLite
 * database. A rollback is proof of non-delivery. An interrupted external
 * claim is instead quarantined by store.reconcile, never retried here. */
export function deliver(store: AgentStore, now: number, routines: boolean,
  isPrivateSession?: (id: string) => boolean, permits?: (itemId: string) => boolean): void {
  const db = store.db;
  store.transaction(() => queueResults(db, now));
  const rows = db.prepare(`SELECT o.id,o.executionId,o.attempts,e.agentId,e.itemId,e.epoch,e.originSessionId,
      e.threadId,e.kind,r.reply,r.sources,t.title,t.origin,
      (a.epoch=e.epoch AND t.epoch=e.epoch AND t.audience='operator' AND o.recipientId=t.id
      AND a.state!='archived' AND (e.kind='direct' OR a.state='active')
      AND NOT EXISTS (SELECT 1 FROM json_each(r.sources) src WHERE NOT EXISTS
        (SELECT 1 FROM grants g WHERE g.id=src.value AND g.agentId=e.agentId AND g.revokedAt IS NULL
          AND (g.expiresAt IS NULL OR g.expiresAt>?)))
      AND (e.scheduleId IS NULL OR (? AND EXISTS (SELECT 1 FROM schedules s WHERE s.id=e.scheduleId
        AND s.itemId=e.itemId AND s.revision=e.scheduleRevision)))) AS authorized
    FROM outbox o JOIN executions e ON e.id=o.executionId AND e.resultRef=o.resultRef
    JOIN results r ON r.id=o.resultRef AND r.executionId=e.id JOIN agents a ON a.id=e.agentId
    JOIN threads t ON t.id=e.threadId AND t.agentId=e.agentId LEFT JOIN items i ON i.id=e.itemId
    WHERE o.bindingId IS NULL AND e.status='pending' AND o.status IN ('pending','retry')
      AND (o.retryAt IS NULL OR o.retryAt<=?) ORDER BY e.kind='direct' DESC,i.urgent DESC,r.at`).all(now, Number(routines), now);
  for (const row of rows) {
    const agent = String(row.agentId);
    const item = row.itemId as string | null;
    const id = String(row.id);
    if (!row.authorized || (item && permits?.(item) === false)) {
      store.transaction(() => {
        db.prepare("UPDATE outbox SET status='cancelled',retryAt=NULL WHERE id=?").run(id);
        db.prepare("UPDATE effects SET status='cancelled' WHERE id=?").run(id);
        db.prepare("UPDATE executions SET status='cancelled' WHERE id=?").run(row.executionId!);
        activity(db, agent, now, "delivery:cancelled", item);
      });
      continue;
    }
    // Home is the durable record, not a notification. Holding this outbox
    // claim would also make the next recurrence look like overlapping work.
    const origin = row.kind === "direct" && typeof row.originSessionId === "string" &&
      isPrivateSession?.(row.originSessionId) === false ? row.originSessionId : null;
    try {
      store.transaction(() => {
        db.prepare(`INSERT INTO messages(id,threadId,role,text,at,epoch,sources,originSessionId)
          VALUES(?,?,'agent',?,?,?,?,?) ON CONFLICT(id) DO NOTHING`)
          .run(id, row.threadId!, row.reply!, now, row.epoch!, row.sources!, origin);
        if (row.kind === "topic" && row.origin) {
          // This is part of the same idempotent local delivery. A vanished or
          // changed origin cannot redirect the result to a different audience.
          db.prepare(`INSERT INTO messages(id,threadId,role,text,at,epoch,sources)
            SELECT ?,id,'agent',?,?,epoch,? FROM threads
            WHERE id=? AND agentId=? AND epoch=? AND audience='operator' AND kind IN ('home','topic')
            ON CONFLICT(id) DO NOTHING`).run(row.executionId!, `Topic: ${row.title} (${row.threadId})\n${row.reply}`,
              now, row.sources!, row.origin, agent, row.epoch!);
        }
        db.prepare("UPDATE outbox SET status='delivered',attempts=attempts+1,retryAt=NULL WHERE id=?").run(id);
        db.prepare("UPDATE effects SET status='delivered',attempts=attempts+1 WHERE id=?").run(id);
        db.prepare("UPDATE executions SET status='delivered' WHERE id=?").run(row.executionId!);
        activity(db, agent, now, "delivery:delivered", item);
      });
    } catch {
      store.transaction(() => {
        const delay = retryAfter[Number(row.attempts)];
        const status = delay ? "retry" : "failed";
        db.prepare("UPDATE outbox SET status=?,attempts=attempts+1,retryAt=? WHERE id=?")
          .run(status, delay ? now + delay : null, id);
        db.prepare("UPDATE effects SET status=?,attempts=attempts+1 WHERE id=?").run(status, id);
        if (!delay) {
          db.prepare("UPDATE executions SET status='blocked' WHERE id=?").run(row.executionId!);
          db.prepare(`UPDATE items SET state='blocked',nextCheck=NULL,revision=revision+1,updatedAt=?,
            result='Delivery failed. Retry delivery.' WHERE id=? AND state IN ('active','resolved')`).run(now, item);
        }
        activity(db, agent, now, `delivery:${status}`, item);
      });
    }
  }
}
