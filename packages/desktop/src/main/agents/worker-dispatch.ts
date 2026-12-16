import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { accepted, activity, canonical, hash, scanSecrets, type AgentStore } from "@omp-ui/core/agents/store";
import type { AgentGrant, Execution, WorkerDetail } from "@omp-ui/core/agents/types";
import { currentRun } from "./commitments-run";
import { WorkerTree } from "./worker-tree";

export function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("Worker authority unavailable");
}

export function safe(text: string) {
  return !scanSecrets(text) && !/\0|\b\d{7,12}:[A-Za-z0-9_-]{32,}\b|-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text);
}

/** Resolve both the parent and the grant from the owner database on every
 * use. An automatic check must originate from an operator assignment naming
 * this precise worker grant, never from discovery, suggestions or a peer. */
export function authority(store: AgentStore, parent: Execution, grant: AgentGrant, now: number) {
  currentRun(store, parent, now);
  check(grant.effect === "allow" || grant.effect === "prompt");
  if (parent.parentId !== null) check(grant.effect === "prompt" && parent.kind === "check");
  const row = store.db.prepare(`SELECT a.modelId,a.thinkingLevel,e.leaseUntil,r.kind,i.quote FROM executions e
    JOIN executions r ON r.id=e.rootId AND r.parentId IS NULL AND r.rootId=r.id AND r.agentId=e.agentId
      AND r.threadId=e.threadId AND r.epoch=e.epoch AND r.actor=e.actor AND r.input=e.input
      AND (e.id=r.id OR (e.parentId=r.id AND r.status='blocked'))
    JOIN agents a ON a.id=e.agentId AND a.epoch=e.epoch
    JOIN threads t ON t.id=e.threadId AND t.agentId=a.id AND t.epoch=a.epoch
    JOIN grants g ON g.agentId=a.id LEFT JOIN items i ON i.id=e.itemId AND i.agentId=a.id
    WHERE a.hostId=? AND a.id=? AND a.state='active' AND a.mode='act' AND a.epoch=? AND t.audience='operator'
      AND t.kind IN ('home','topic','background') AND e.id=? AND e.threadId=? AND e.rootId=? AND e.itemId IS ?
      AND e.parentId IS ? AND e.kind=? AND e.status='running' AND e.leaseUntil>?
      AND ((r.kind IN ('direct','topic') AND json_extract(r.actor,'$.kind')='operator' AND r.itemId IS NULL)
        OR (r.kind='check' AND r.itemId=e.itemId AND json_extract(r.actor,'$.kind') IN ('system','operator') AND i.state='active'
          AND i.kind='assignment' AND json_extract(i.actor,'$.kind')='operator'))
      AND g.source='worker' AND g.id=? AND g.revision=? AND g.resourceId=? AND g.verb='delegate'
      AND g.effect=? AND g.fields='["task"]' AND g.revokedAt IS NULL AND g.peer IS NULL AND g.recipientId IS NULL
      AND json_extract(g.actor,'$.kind')='operator' AND (g.expiresAt IS NULL OR g.expiresAt>?)
      AND NOT EXISTS (SELECT 1 FROM grants d WHERE d.agentId=a.id AND d.source='worker' AND d.resourceId=g.resourceId
        AND d.verb='delegate' AND d.effect='deny' AND d.revokedAt IS NULL AND (d.expiresAt IS NULL OR d.expiresAt>?))`)
    .get(store.hostId, parent.agentId, parent.epoch, parent.id, parent.threadId, parent.rootId, parent.itemId,
      parent.parentId, parent.kind, now, grant.id, grant.revision, grant.resourceId, grant.effect, now, now);
  check(row && typeof row.modelId === "string");
  if (row.kind === "check") check(String(row.quote).split(/[^\p{L}\p{N}_-]+/u).includes(grant.id));
  return {
    modelId: row.modelId,
    thinkingLevel: typeof row.thinkingLevel === "string" ? row.thinkingLevel : null,
    leaseUntil: Number(row.leaseUntil),
  };
}

export class Dispatch {
  readonly child: Execution;
  private readonly sources: string;

  constructor(private readonly store: AgentStore, readonly parent: Execution, readonly grant: AgentGrant,
    input: string, private readonly now: () => number) {
    const id = randomUUID();
    const { agentId, epoch, itemId, rootId } = parent;
    this.child = { id, agentId, threadId: randomUUID(), epoch, itemId, rootId, parentId: parent.id,
      kind: "worker", dueAt: now(), actor: { kind: "worker", id }, input, status: "running" };
    this.sources = canonical([grant.id]);
  }

  // The effect ID, execution, worktree and inbox key share a dispatch ID.
  // A second tool call or a replay cannot spend another worker on this root.
  claim(leaseUntil: number) {
    const { db } = this.store;
    const e = this.child;
    check(!db.prepare("SELECT 1 FROM executions WHERE rootId=? AND kind='worker'").get(e.rootId));
    check(!db.prepare(`SELECT 1 FROM executions WHERE status='running' AND kind!='direct' AND agentId=? AND id!=?`)
      .get(e.agentId, e.parentId));
    check(Number(db.prepare("SELECT count(*) AS n FROM executions WHERE status='running' AND kind!='direct'").get()?.n) < 2);
    db.prepare(`INSERT INTO threads(id,agentId,kind,title,audience,origin,epoch,workerId)
      VALUES(?,?,'worker','Worker','worker',?,?,?)`).run(e.threadId, e.agentId, e.parentId, e.epoch, e.id);
    db.prepare(`INSERT INTO executions(id,agentId,threadId,epoch,itemId,rootId,parentId,kind,dueAt,actor,input,status,leaseUntil,attempts)
      VALUES(?,?,?,?,?,?,?,'worker',?,?,?,'running',?,1)`).run(e.id, e.agentId, e.threadId, e.epoch, e.itemId, e.rootId,
      e.parentId, e.dueAt, canonical(e.actor), e.input, leaseUntil);
    const digest = hash(canonical(["worker", e.parentId, this.grant.id, this.grant.revision, e.input]));
    db.prepare(`INSERT INTO effects(id,executionId,digest,status,attempts,leaseUntil) VALUES(?,?,?,'running',1,?)`)
      .run(e.id, e.id, digest, leaseUntil);
    this.message(`Task: ${e.input}`);
    this.event("claimed");
  }

  running() {
    return !!this.store.db.prepare(`SELECT 1 FROM executions e JOIN effects f ON f.executionId=e.id
      WHERE e.id=? AND f.id=e.id AND e.status='running' AND f.status='running' AND e.leaseUntil>?`)
      .get(this.child.id, this.now());
  }

  event(name: string) {
    activity(this.store.db, this.child.agentId, this.now(), `worker:${name}`, this.child.itemId);
  }

  message(text: string, role = "system") {
    this.store.db.prepare(`INSERT INTO messages(id,threadId,role,text,at,epoch,sources) VALUES(?,?,?,?,?,?,?)`)
      .run(randomUUID(), this.child.threadId, role, text, this.now(), this.child.epoch, this.sources);
  }

  diff(text: string) {
    const { id, threadId, epoch } = this.child;
    this.store.db.prepare(`INSERT INTO messages(id,threadId,role,text,at,epoch,sources) VALUES(?,?,'system',?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET text=excluded.text,at=excluded.at WHERE threadId=excluded.threadId`)
      .run(id, threadId, text, this.now(), epoch, this.sources);
  }

  finish(status: "delivered" | "blocked" | "cancelled" | "unknown", reply?: string) {
    const e = this.child;
    const { db } = this.store;
    this.store.transaction(() => {
      const at = this.now();
      let result: string | null = null;
      if (status === "delivered") {
        check(reply && this.running());
        result = randomUUID();
        db.prepare("INSERT INTO results(id,executionId,reply,sources,at) VALUES(?,?,?,?,?)").run(result, e.id, reply, this.sources, at);
        // Local, idempotent delivery to the durable owner inbox, not a wake
        // or a second prompt. The reply remains scoped to its source grant.
        db.prepare("INSERT INTO inbox(source,eventKey,hash,receipt,at,itemId) VALUES(?,?,?,?,?,?)")
          .run(canonical(e.actor), e.id, hash(reply), canonical(accepted(result, 1, e.itemId)), at, e.itemId);
        this.message(reply, "agent");
      } else {
        this.message(status === "cancelled" ? "Worker stopped." : status === "blocked" ? "Worker unavailable." :
          "Worker outcome unknown. Review the worktree before retrying.");
      }
      db.prepare("UPDATE executions SET status=?,resultRef=?,leaseUntil=NULL WHERE id=? AND status='running'").run(status, result, e.id);
      db.prepare("UPDATE effects SET status=?,resultRef=?,leaseUntil=NULL WHERE id=? AND status='running'")
        .run(result ? "recorded" : status, result, e.id);
      this.event(status);
    });
  }
}

export function details(store: AgentStore, registryDir: string, agentId: string,
  live: ReadonlyMap<string, { prepared: boolean; partial: string }>): WorkerDetail[] {
  const rows = store.db.prepare(`SELECT e.id,e.itemId,e.status,e.threadId FROM executions e
    JOIN threads t ON t.id=e.threadId AND t.agentId=e.agentId AND t.workerId=e.id
    WHERE e.agentId=? AND e.kind='worker' ORDER BY e.rowid DESC LIMIT 20`).all(agentId);
  const messages = store.db.prepare("SELECT id,text FROM messages WHERE threadId=? ORDER BY seq");
  return rows.map(row => {
    const id = String(row.id);
    const active = live.get(id);
    const path = new WorkerTree(registryDir, id).path;
    const worktree = active?.prepared !== false && existsSync(path) ? path : "";
    const transcript: string[] = [];
    let diff = "";
    for (const message of messages.all(row.threadId!)) {
      if (message.id === id) diff = String(message.text);
      else transcript.push(String(message.text));
    }
    if (active?.partial && safe(active.partial)) transcript.push(active.partial);
    return { id, agentId, itemId: row.itemId as string | null, status: String(row.status), worktree, transcript, diff };
  });
}
