import { randomUUID } from "node:crypto";
import { activity, canonical, hash, type AgentStore } from "@omp-ui/core/agents/store";
import type { AgentBinding, Execution } from "@omp-ui/core/agents/types";
import { scope } from "./channel-auth";
import { channelText } from "./channel-turn";
import type { DeliveryOutcome } from "./telegram";

const denied = { text: "Request unavailable", isError: true };

export class ChannelQueue {
  constructor(private readonly store: AgentStore, private readonly now: () => number) {
    store.db.exec(`CREATE INDEX IF NOT EXISTS channel_thread ON threads(agentId,origin) WHERE audience='channel';
      CREATE INDEX IF NOT EXISTS channel_inbox ON inbox(source,at)`);
  }

  // Caller owns the transaction (including a Telegram offset, if present).
  request(binding: AgentBinding, requestId: string, text?: string) {
    const { db } = this.store;
    const source = scope(binding);
    const { agentId } = binding;
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(requestId) || (text !== undefined && !channelText(text))) return denied;
    const row = db.prepare(`SELECT i.hash,e.status,r.reply FROM inbox i JOIN executions e ON e.id=i.receipt
      JOIN threads t ON t.id=e.threadId AND t.agentId=e.agentId LEFT JOIN results r ON r.id=e.resultRef AND r.executionId=e.id
      WHERE i.source=? AND i.eventKey=? AND t.audience='channel' AND t.origin=? AND t.agentId=?`)
      .get(source, requestId, source, agentId);
    if (row) {
      if (text !== undefined && row.hash !== hash(text)) return denied;
      if (row.status === "delivered") return { text: String(row.reply), isError: false };
      if (row.status === "prepared" || row.status === "running") return { text: "pending", isError: false };
      return { text: row.status === "unknown" ? "unknown" : "blocked", isError: true };
    }
    if (text === undefined) return denied;
    const now = this.now();
    if (db.prepare("SELECT 1 FROM inbox WHERE source=? AND at>? LIMIT 1 OFFSET 59").get(source, now - 60_000)) return denied;
    const agent = db.prepare(`SELECT epoch FROM agents WHERE id=? AND state='active' AND modelId IS NOT NULL
      AND (dailyMicroUsd>0 OR (dailyTokens>0 AND dailyCalls>0))`).get(agentId);
    if (!agent) return denied;
    const thread = db.prepare(`SELECT id FROM threads WHERE agentId=? AND audience='channel' AND origin=? AND epoch=?`)
      .get(agentId, source, agent.epoch!);
    const threadId = thread ? String(thread.id) : randomUUID();
    if (!thread) db.prepare(`INSERT INTO threads(id,agentId,kind,title,audience,origin,epoch)
      VALUES(?,?,'background','External conversation','channel',?,?)`).run(threadId, agentId, source, agent.epoch!);
    const id = randomUUID();
    db.prepare(`INSERT INTO executions(id,agentId,threadId,epoch,rootId,kind,dueAt,actor,input,status)
      VALUES(?,?,?,?,?,'topic',?,?,?,'prepared')`).run(id, agentId, threadId, agent.epoch!, id, now,
        canonical({ kind: "channel", id: binding.id }), text);
    db.prepare("INSERT INTO inbox(source,eventKey,hash,receipt,at) VALUES(?,?,?,?,?)").run(source, requestId, hash(text), id, now);
    activity(db, agentId, now, "channel:accepted");
    return { text: "accepted", isError: false };
  }

  // No awaits between checking capacity, claiming the row and committing.
  // Operator and peer work count these leases against the same host limits.
  claim(binding: AgentBinding) {
    const { db } = this.store;
    return this.store.transaction(() => {
      const row = db.prepare(`SELECT e.id,e.epoch,e.threadId,e.input,e.dueAt,e.status,a.timeoutSeconds,a.modelId,a.thinkingLevel,
        o.id AS deliveryId,r.reply FROM executions e JOIN threads t ON t.id=e.threadId AND t.agentId=e.agentId
        JOIN agents a ON a.id=e.agentId LEFT JOIN outbox o ON o.executionId=e.id AND o.status='pending'
        AND o.bindingId=? AND o.bindingRevision=? AND o.recipientId=?
        LEFT JOIN results r ON r.id=o.resultRef AND r.id=e.resultRef AND r.executionId=e.id
        WHERE e.agentId=? AND e.epoch=a.epoch AND t.epoch=e.epoch AND t.audience='channel' AND t.origin=?
        AND a.state='active' AND e.status IN ('prepared','pending') ORDER BY e.rowid LIMIT 1`)
        .get(binding.id, binding.revision, binding.recipientId, binding.agentId, scope(binding));
      if (!row) return null;
      const { agentId } = binding;
      const id = String(row.id);
      if (row.status === "pending") {
        if (binding.kind !== "telegram" || !row.deliveryId || !row.reply) return null;
        db.prepare(`UPDATE outbox SET status='sending',attempts=attempts+1,leaseUntil=? WHERE id=?`)
          .run(this.now() + 30_000, row.deliveryId);
        return { kind: "send" as const, id, deliveryId: String(row.deliveryId), text: String(row.reply) };
      }
      const capacity = db.prepare(`SELECT count(*) AS total,count(*) FILTER (WHERE agentId=?) AS local FROM executions
        WHERE status='running' AND kind!='direct'`).get(agentId)!;
      if (capacity.local || Number(capacity.total) >= 2) return { kind: "busy" as const };
      const timeout = Number(row.timeoutSeconds) * 1000;
      db.prepare("UPDATE executions SET status='running',attempts=attempts+1,leaseUntil=? WHERE id=?").run(this.now() + timeout, id);
      const run: Execution = { id, agentId, epoch: Number(row.epoch), threadId: String(row.threadId), input: String(row.input),
        itemId: null, rootId: id, parentId: null, kind: "topic", actor: { kind: "channel", id: binding.id },
        dueAt: Number(row.dueAt), status: "running" };
      return {
        kind: "turn" as const,
        run,
        timeout,
        modelId: typeof row.modelId === "string" ? row.modelId : null,
        thinkingLevel: typeof row.thinkingLevel === "string" ? row.thinkingLevel : null,
      };
    });
  }

  current(binding: AgentBinding, run: Execution) {
    return !!this.store.db.prepare(`SELECT 1 FROM executions e JOIN threads t ON e.threadId=t.id AND t.agentId=e.agentId
      JOIN agents a ON a.id=e.agentId WHERE e.id=? AND e.agentId=? AND e.status='running' AND e.leaseUntil>?
      AND a.state='active' AND a.epoch=e.epoch AND t.epoch=e.epoch AND e.epoch=? AND t.audience='channel' AND t.origin=?`)
      .get(run.id, binding.agentId, this.now(), run.epoch, scope(binding));
  }

  finish(binding: AgentBinding, run: Execution, reply: string | null) {
    const { db } = this.store;
    this.store.transaction(() => {
      const now = this.now();
      const id = reply ? randomUUID() : null;
      const uncertain = !reply && db.prepare(`SELECT 1 FROM allocations WHERE executionId=? AND status!='settled'`).get(run.id);
      const status = !reply ? uncertain ? "unknown" : "blocked" : binding.kind === "telegram" ? "pending" : "delivered";
      if (!db.prepare(`UPDATE executions SET status=?,resultRef=?,leaseUntil=NULL WHERE id=? AND status='running'`)
        .run(status, id, run.id).changes) return;
      if (reply) {
        db.prepare("INSERT INTO results(id,executionId,reply,at) VALUES(?,?,?,?)").run(id, run.id, reply, now);
        if (binding.kind === "telegram") {
          db.prepare(`INSERT INTO outbox(id,executionId,bindingId,bindingRevision,recipientId,status,resultRef)
            VALUES(?,?,?,?,?,'pending',?)`).run(randomUUID(), run.id, binding.id, binding.revision, binding.recipientId, id);
        }
      }
      activity(db, run.agentId, now, `channel:${status}`);
    });
  }

  sent(binding: AgentBinding, id: string, deliveryId: string, outcome: DeliveryOutcome) {
    const { db } = this.store;
    this.store.transaction(() => {
      if (!db.prepare(`UPDATE outbox SET status=?,leaseUntil=NULL WHERE id=? AND executionId=? AND status='sending'`)
        .run(outcome, deliveryId, id).changes) return;
      db.prepare(`UPDATE executions SET status=? WHERE id=? AND status='pending'`).run(outcome, id);
      activity(db, binding.agentId, this.now(), `channel:${outcome}`);
    });
  }
}
