import { canonical, scanSecrets, type AgentStore } from "@omp-ui/core/agents/store";
import type { Execution } from "@omp-ui/core/agents/types";

export function checkContent(value: unknown): void {
  const text = canonical(value);
  if (scanSecrets(text) || /\b\d{7,12}:[A-Za-z0-9_-]{32,}\b|-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text)) {
    throw new Error("Use credential references only");
  }
}

/** Never borrow the operator's authority for an RPC, even on an operator's turn. */
export function currentRun(store: AgentStore, run: Execution, now: number) {
  const row = store.db.prepare(`SELECT e.actor,t.audience,a.learning,a.state,i.revision,i.dueAt,
      EXISTS(SELECT 1 FROM messages m WHERE m.id=e.messageId AND m.threadId=e.threadId AND m.epoch=e.epoch
        AND m.role='operator' AND m.text=e.input AND m.sources='[]' AND m.originSessionId IS NULL) AS directMessage
    FROM executions e JOIN agents a ON a.id=e.agentId JOIN threads t ON t.id=e.threadId AND t.agentId=a.id
    LEFT JOIN items i ON i.id=e.itemId AND i.agentId=a.id
    WHERE e.id=? AND a.hostId=? AND e.agentId=? AND e.threadId=? AND e.epoch=? AND e.rootId=?
      AND e.parentId IS ? AND e.itemId IS ? AND e.kind=? AND e.input=? AND e.dueAt=?
      AND a.epoch=e.epoch AND t.epoch=e.epoch AND e.status='running' AND e.leaseUntil>?
      AND (a.state='active' OR (a.state='paused' AND e.kind='direct'))
      AND (e.itemId IS NULL OR i.state='active')`)
    .get(run.id, store.hostId, run.agentId, run.threadId, run.epoch, run.rootId, run.parentId, run.itemId,
      run.kind, run.input, run.dueAt, now);
  if (!row || canonical(JSON.parse(String(row.actor))) !== canonical(run.actor)) throw new Error("Execution expired or no longer authorized");
  return { audience: String(row.audience), directMessage: row.directMessage === 1, learning: row.learning === 1,
    active: row.state === "active", revision: Number(row.revision), deadline: row.dueAt as number | null };
}
