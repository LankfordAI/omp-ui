import { randomUUID } from "node:crypto";
import { activity, canonical, hash, type AgentStore } from "@omp-ui/core/agents/store";
import type { AgentDecision, Execution } from "@omp-ui/core/agents/types";
import type { ToolIntent } from "@omp-ui/core/agents/tools";
import { checkContent, currentRun } from "./commitments-run";

export interface DecisionEffect {
  intent: ToolIntent;
  resourceId: string;
  resourceRevision: number;
  evidence: string[];
  deadline?: number;
  limits?: string;
}

interface Parameters {
  executionId: string;
  continuationId: string;
  itemRevision: number;
  effect: DecisionEffect;
}

function digest(store: AgentStore, run: Execution, audience: string, executionId: string, effect: DecisionEffect): string {
  return hash(canonical({ hostId: store.hostId, agentId: run.agentId, epoch: run.epoch, threadId: run.threadId,
    rootId: run.rootId, actor: run.actor, inputHash: hash(run.input), audience, executionId, effect }));
}

// The operator verdict, item transition and *one* fresh run commit together.
// Reconnect never depends on an RPC or an in-memory list of pending requests.
export function resumeDecision(store: AgentStore, id: string, now: number): void {
  const db = store.db;
  const decision = db.prepare(`SELECT agentId,itemId,parameters FROM decisions WHERE id=? AND verdict='approve'`).get(id)!;
  const params: Parameters = JSON.parse(String(decision.parameters));
  const owner = String(decision.agentId);
  const item = String(decision.itemId);
  const resumed = db.prepare(`INSERT INTO executions(id,agentId,threadId,epoch,itemId,rootId,parentId,kind,dueAt,actor,input,status,
      originSessionId,messageId)
    SELECT ?,e.agentId,e.threadId,e.epoch,i.id,e.rootId,e.id,
      CASE WHEN e.kind='direct' AND json_extract(e.actor,'$.kind')='operator' AND ?='lookup' THEN 'direct' ELSE 'check' END,
      ?,e.actor,e.input,'prepared',e.originSessionId,e.messageId
    FROM executions e JOIN items i ON i.agentId=e.agentId AND i.id=? AND i.revision=? AND i.state='active'
    WHERE e.id=? AND e.agentId=? AND e.status='blocked'`)
    .run(params.continuationId, params.effect.intent.kind, now, item, params.itemRevision, params.executionId, owner);
  if (!resumed.changes) throw new Error("Approval source changed");
  db.prepare("UPDATE items SET nextCheck=NULL WHERE id=?").run(item);
}

/** Called by host policy, never exposed as model tools. */
export class Decisions {
  protected readonly store: AgentStore;
  protected readonly now: () => number;

  constructor(store: AgentStore, now: () => number) {
    this.store = store;
    this.now = now;
  }

  effectDigest(run: Execution, effect: DecisionEffect): string {
    const { audience } = currentRun(this.store, run, this.now());
    const pending = this.pending(run);
    return digest(this.store, run, audience, pending?.params.executionId ?? run.id, effect);
  }

  createDecision(run: Execution, effect: DecisionEffect): AgentDecision {
    return this.store.transaction(() => {
      const { store } = this;
      const db = store.db;
      const now = this.now();
      const scope = currentRun(store, run, now);
      if (!scope.active || this.pending(run) || run.kind === "discovery") throw new Error("Cannot request approval");
      const expiresAt = Math.min(now + 86_400_000, effect.deadline ?? Infinity, scope.deadline ?? Infinity);
      if (!Number.isSafeInteger(expiresAt) || expiresAt <= now || !effect.resourceId.trim() ||
          !Number.isSafeInteger(effect.resourceRevision) || effect.resourceRevision < 0) throw new Error("Invalid decision scope or deadline");
      checkContent(effect);
      const id = randomUUID();
      const itemId = run.itemId ?? randomUUID();
      const { agentId, epoch } = run;
      const actor = canonical(run.actor);
      const evidence = canonical(effect.evidence);
      const fingerprint = digest(store, run, scope.audience, run.id, effect);
      const description = `${canonical(effect.intent)} on ${store.hostId}/${effect.resourceId} revision ${effect.resourceRevision}` +
        ` for ${scope.audience}. Once, until ${new Date(expiresAt).toISOString()}.${effect.limits ? ` ${effect.limits}` : ""}`;
      if (run.itemId) {
        db.prepare(`UPDATE items SET state='waiting',nextCheck=NULL,revision=revision+1,updatedAt=? WHERE id=?`).run(now, itemId);
      } else {
        // A private approval envelope is never an active self-assignment.
        db.prepare(`INSERT INTO items(id,agentId,actor,kind,summary,quote,state,evidence,urgent,updatedAt)
          VALUES(?,?,?,'responsibility',?,?,'waiting',?,0,?)`)
          .run(itemId, agentId, actor, `Review ${effect.intent.kind}`, run.input, evidence, now);
      }
      const params: Parameters = { executionId: run.id, continuationId: randomUUID(), itemRevision: scope.revision + 2, effect };
      db.prepare(`INSERT INTO decisions(id,agentId,itemId,epoch,digest,effect,evidence,expiresAt,actor,parameters,audience,resourceRevision)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, agentId, itemId, epoch, fingerprint, description, evidence, expiresAt,
          actor, canonical(params), scope.audience, effect.resourceRevision);
      db.prepare("UPDATE executions SET status='blocked',leaseUntil=NULL WHERE id=?").run(run.id);
      // A crash after suspension must not look like an ambiguous dispatch.
      db.prepare("UPDATE effects SET status='blocked',leaseUntil=NULL WHERE executionId=? AND digest=? AND status='running'")
        .run(run.id, hash(`dispatch:${run.id}`));
      activity(db, agentId, now, "decision:waiting", itemId);
      return { id, agentId, itemId, epoch, digest: fingerprint, effect: description, evidence: effect.evidence,
        expiresAt, revision: 1, verdict: null };
    });
  }

  private pending(run: Execution) {
    if (!run.parentId || !run.itemId) return null;
    const row = this.store.db.prepare(`SELECT * FROM decisions WHERE agentId=? AND itemId=?
      AND json_extract(parameters,'$.continuationId')=?`).get(run.agentId, run.itemId, run.id);
    if (!row) return null;
    const params: Parameters = JSON.parse(String(row.parameters));
    return { row, params };
  }

  /** A saved request, not a permit. Resolve live evidence and grants and run
   * authorize again before claiming; never fall through to inference on stale work. */
  continuation(run: Execution): DecisionEffect | null {
    const pending = this.pending(run);
    if (!pending) return null;
    const { row, params } = pending;
    const scope = currentRun(this.store, run, this.now());
    if (row.verdict !== "approve" || Number(row.expiresAt) <= this.now() || row.epoch !== run.epoch ||
        row.audience !== scope.audience || row.actor !== canonical(run.actor) || params.executionId !== run.parentId ||
        params.itemRevision !== scope.revision || row.resourceRevision !== params.effect.resourceRevision ||
        row.evidence !== canonical(params.effect.evidence) ||
        row.digest !== digest(this.store, run, scope.audience, params.executionId, params.effect)) {
      throw new Error("Approval expired or changed");
    }
    return params.effect;
  }

  /** A claim remains usable only by its original continuation while dispatch is in flight. */
  claimed(run: Execution, id: string): DecisionEffect | null {
    const effect = this.continuation(run);
    if (!effect) return null;
    const row = this.store.db.prepare(`SELECT 1 FROM effects f JOIN decisions d ON d.id=f.decisionId AND d.digest=f.digest
      WHERE f.id=? AND f.executionId=? AND f.status='claimed' AND json_extract(d.parameters,'$.continuationId')=?
      AND d.agentId=? AND d.itemId=? AND d.verdict='approve' AND d.digest=?`)
      .get(id, run.id, run.id, run.agentId, run.itemId, this.effectDigest(run, effect));
    return row ? effect : null;
  }

  /** Caller supplies freshly resolved parameters, not the cached proposal.
   * Commit the unique claim before dispatch. Unknown outcomes are never retried. */
  claimDecision(run: Execution, effect: DecisionEffect): { id: string; digest: string } | null {
    return this.store.transaction(() => {
      const approved = this.continuation(run);
      if (!approved || canonical(approved) !== canonical(effect)) return null;
      const id = randomUUID();
      const claimed = this.store.db.prepare(`INSERT INTO effects(id,executionId,digest,status,attempts,decisionId)
        SELECT ?,?,digest,'claimed',1,id FROM decisions WHERE agentId=? AND itemId=? AND verdict='approve'
        AND expiresAt>? AND json_extract(parameters,'$.continuationId')=? ON CONFLICT DO NOTHING RETURNING digest`)
        .get(id, run.id, run.agentId, run.itemId, this.now(), run.id);
      if (!claimed) return null;
      activity(this.store.db, run.agentId, this.now(), "decision:claimed", run.itemId);
      return { id, digest: String(claimed.digest) };
    });
  }
}
