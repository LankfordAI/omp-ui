import { randomBytes } from "node:crypto";
import { hash, type AgentStore } from "@omp-ui/core/agents/store";

type Alert = { id: string; category: "decision" | "urgent" | "outcome"; seq: number };

// An alerts binding grants one device notifications for one agent. Neither
// bearer material nor a pairing code is recoverable from the owner's journal.
export class ChannelAlerts {
  constructor(private readonly store: AgentStore, private readonly now: () => number) {
    store.db.exec(`CREATE TABLE IF NOT EXISTS channel_alerts(
      bindingId TEXT PRIMARY KEY REFERENCES bindings(id), revision INTEGER NOT NULL,
      code TEXT UNIQUE, expiresAt INTEGER, token TEXT UNIQUE, since INTEGER) STRICT`);
  }

  pair(bindingId: string): string {
    const code = randomBytes(24).toString("base64url");
    const result = this.store.db.prepare(`INSERT INTO channel_alerts(bindingId,revision,code,expiresAt)
      SELECT b.id,b.revision,?,? FROM bindings b JOIN agents a ON a.id=b.agentId
      WHERE b.id=? AND b.enabled=1 AND b.revokedAt IS NULL AND b.kind='alerts' AND a.state!='archived'
      ON CONFLICT(bindingId) DO UPDATE SET revision=excluded.revision,code=excluded.code,
        expiresAt=excluded.expiresAt,token=NULL,since=NULL`).run(hash(code), this.now() + 300_000, bindingId);
    if (!result.changes) throw new Error("Alerts binding unavailable");
    return code;
  }

  private cursor(agentId?: string): number {
    if (!agentId) return this.store.sequence();
    return Number(this.store.db.prepare("SELECT max(seq) AS seq FROM activity WHERE agentId=?").get(agentId)?.seq ?? 0);
  }

  private lookup(field: "code" | "token", value: string) {
    return this.store.db.prepare(`SELECT b.id,b.agentId,c.expiresAt,c.since FROM channel_alerts c
      JOIN bindings b ON b.id=c.bindingId AND b.revision=c.revision JOIN agents a ON a.id=b.agentId
      WHERE c.${field}=? AND b.enabled=1 AND b.revokedAt IS NULL AND b.kind='alerts' AND a.state!='archived'`)
      .get(hash(value));
  }

  redeem(code: string) {
    if (!/^[\w-]{32}$/.test(code)) return null;
    return this.store.transaction(() => {
      const row = this.lookup("code", code);
      if (!row || Number(row.expiresAt) <= this.now()) return null;
      const token = `ompa_alert_${randomBytes(32).toString("base64url")}`;
      const seq = this.cursor(String(row.agentId));
      this.store.db.prepare(`UPDATE channel_alerts SET code=NULL,expiresAt=NULL,token=?,since=? WHERE bindingId=?`)
        .run(hash(token), seq, row.id!);
      return { token, seq };
    });
  }

  revoke(token: string): boolean {
    return !!this.store.db.prepare("DELETE FROM channel_alerts WHERE token=?").run(hash(token)).changes;
  }

  poll(token: string, after: number) {
    const row = this.lookup("token", token);
    if (!row || !Number.isSafeInteger(after) || after < 0) return null;
    return this.read(Math.max(after, Number(row.since)), String(row.agentId));
  }

  read(after: number, agentId?: string) {
    const seq = this.cursor(agentId);
    // Use the delivery event, not condition evaluation or pending delivery:
    // vacation suppresses nonurgent notifications until actual delivery.
    const rows = this.store.db.prepare(`SELECT i.id,x.seq,
      CASE WHEN x.event='decision:waiting' THEN 'decision' WHEN i.urgent THEN 'urgent' ELSE 'outcome' END AS category
      FROM activity x JOIN items i ON i.id=x.itemId AND i.agentId=x.agentId JOIN agents a ON a.id=i.agentId
      WHERE x.seq>? ${agentId ? "AND x.agentId=?" : ""} AND a.state!='archived'
        AND (a.vacation=0 OR i.urgent OR x.event='decision:waiting') AND x.event IN ('decision:waiting','delivery:delivered','delivery:unknown',
          'delivery:failed','execution:blocked','execution:unknown','decision:expired') ORDER BY x.seq LIMIT 101`)
      .all(after, ...(agentId ? [agentId] : [])) as Alert[];
    const more = rows.length > 100;
    if (more) rows.pop();
    const unique = new Map<string, Alert>();
    for (const row of rows) {
      unique.delete(row.id);
      unique.set(row.id, row);
    }
    return { seq: more ? rows[rows.length - 1]!.seq : seq, items: [...unique.values()] };
  }
}
