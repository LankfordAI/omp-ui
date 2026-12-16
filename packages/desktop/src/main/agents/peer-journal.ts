import { activity, canonical, type AgentStore } from "@omp-ui/core/agents/store";
import type { PeerEnvelope, PeerReceipt } from "@omp-ui/server/agent-peer";
import { requirePeer, type Direction } from "./peer-policy";
import { settle } from "./peer-work";

export interface Dispatch {
  direction: Direction;
  envelope: PeerEnvelope;
  grantId: string;
  epoch: number;
  executionId: string | null;
  deadline: number;
  leaseUntil: number;
  state: "pending" | "stopping" | "unknown" | "blocked" | "stopped" | "done";
  result?: PeerReceipt;
}

export class PeerJournal {
  constructor(private readonly store: AgentStore, private readonly now: () => number) {
    store.transaction(() => {
      store.db.exec(`CREATE TABLE IF NOT EXISTS peer_dispatches(
        direction TEXT NOT NULL, dispatchId TEXT NOT NULL, agentId TEXT NOT NULL, remoteHost TEXT NOT NULL,
        grantId TEXT NOT NULL, epoch INTEGER NOT NULL, executionId TEXT REFERENCES executions(id),
        idempotencyKey TEXT NOT NULL, envelope TEXT NOT NULL, deadline INTEGER NOT NULL, leaseUntil INTEGER NOT NULL,
        state TEXT NOT NULL, result TEXT, unavailable INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(direction,dispatchId),
        UNIQUE(direction,remoteHost,idempotencyKey), FOREIGN KEY(agentId,grantId) REFERENCES grants(agentId,id)) STRICT;
        CREATE INDEX IF NOT EXISTS peer_open ON peer_dispatches(state,direction,agentId);
        CREATE UNIQUE INDEX IF NOT EXISTS peer_parent ON peer_dispatches(executionId) WHERE direction='out';
        CREATE TABLE IF NOT EXISTS peer_stops(remoteHost TEXT NOT NULL,dispatchId TEXT NOT NULL,
          PRIMARY KEY(remoteHost,dispatchId)) STRICT;`);
      // A model could have run before the crash. A claim is never a retry ticket.
      for (const row of this.open()) {
        if (row.direction === "in") this.finish(row, { state: row.state === "stopping" ? "stopped" : "unknown" });
        else this.stopping(row);
      }
    });
  }

  read(direction: Direction, dispatchId: string): Dispatch | undefined {
    const row = this.store.db.prepare(`SELECT direction,envelope,grantId,epoch,executionId,deadline,leaseUntil,state,result
      FROM peer_dispatches WHERE direction=? AND dispatchId=?`).get(direction, dispatchId);
    if (!row) return;
    return { direction, envelope: JSON.parse(String(row.envelope)), grantId: String(row.grantId), epoch: Number(row.epoch),
      executionId: row.executionId as string | null, deadline: Number(row.deadline), leaseUntil: Number(row.leaseUntil),
      state: row.state as Dispatch["state"], result: row.result ? JSON.parse(String(row.result)) : undefined };
  }

  open(): Dispatch[] {
    const rows = this.store.db.prepare(`SELECT direction,dispatchId FROM peer_dispatches WHERE state IN ('pending','stopping')`).all();
    return rows.map(row => this.read(row.direction as Direction, String(row.dispatchId))!);
  }

  claim(d: Dispatch) {
    const { envelope: e, direction } = d;
    const agentId = direction === "in" ? e.target.agentId : e.source.agentId;
    const host = direction === "in" ? e.source.hostId : e.target.hostId;
    this.store.db.prepare(`INSERT INTO peer_dispatches(direction,dispatchId,agentId,remoteHost,grantId,epoch,executionId,
      idempotencyKey,envelope,deadline,leaseUntil,state) VALUES(?,?,?,?,?,?,?,?,?,?,?,'pending')`)
      .run(direction, e.dispatchId, agentId, host, d.grantId, d.epoch, d.executionId, e.idempotencyKey, canonical(e), d.deadline, d.leaseUntil);
    activity(this.store.db, agentId, this.now(), direction === "in" ? "peer:accepted" : "peer:reserved");
  }

  unavailable(d: Dispatch) {
    const db = this.store.db;
    const updated = db.prepare(`UPDATE peer_dispatches SET unavailable=1 WHERE direction='out' AND dispatchId=?
      AND state IN ('pending','stopping') AND unavailable=0`).run(d.envelope.dispatchId);
    if (updated.changes) activity(db, d.envelope.source.agentId, this.now(), "peer:unavailable");
    return !!updated.changes;
  }

  stopping(d: Dispatch) {
    const { envelope: e, direction } = d;
    const db = this.store.db;
    const result = db.prepare(`UPDATE peer_dispatches SET state='stopping' WHERE direction=? AND dispatchId=? AND state='pending'`)
      .run(direction, e.dispatchId);
    if (result.changes) {
      d.state = "stopping";
      activity(db, direction === "in" ? e.target.agentId : e.source.agentId, this.now(), "peer:stop-pending");
    }
  }

  finish(d: Dispatch, result: Omit<PeerReceipt, "dispatchId" | "requestDigest">) {
    const { envelope: e, direction } = d;
    const db = this.store.db;
    const receipt = { ...result, dispatchId: e.dispatchId, requestDigest: e.requestDigest };
    this.store.transaction(() => {
      const update = db.prepare(`UPDATE peer_dispatches SET state=?,result=?,unavailable=0 WHERE direction=? AND dispatchId=?
        AND (state='pending' OR (state='stopping' AND ?='stopped'))`)
        .run(result.state, canonical(receipt), direction, e.dispatchId, result.state);
      requirePeer(update.changes);
      const agentId = direction === "in" ? e.target.agentId : e.source.agentId;
      if (direction === "out") settle(this.store, e, receipt.usage);
      else if (d.executionId) {
        const state = result.state === "done" ? "delivered" : result.state === "stopped" ? "cancelled" : result.state;
        db.prepare("UPDATE executions SET status=?,leaseUntil=NULL WHERE id=? AND status='running'").run(state, d.executionId);
      }
      activity(db, agentId, this.now(), `peer:${result.state}`);
    });
    return receipt;
  }
}
