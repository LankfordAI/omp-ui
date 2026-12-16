import { randomBytes } from "node:crypto";
import { activity, hash, type AgentStore } from "@omp-ui/core/agents/store";

type Alert = { id: string; category: "decision" | "urgent" | "outcome"; seq: number };
interface Window { agentId: string; vacation: number; startHour: number; endHour: number; timeZone: string; quietUntil?: number | null }

// Weekdays constrain discovery, not notifications. Compare civil hours so
// both sides of a DST change and windows spanning midnight work locally.
function quiet(window: Window, now: number): boolean {
  if (window.vacation) return true;
  if (window.quietUntil !== null && window.quietUntil !== undefined && Number(window.quietUntil) > now) return true;
  const { timeZone, startHour, endHour } = window;
  const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone, hour: "2-digit", hourCycle: "h23" }).format(now));
  return startHour <= endHour ? hour < startHour || hour >= endHour : hour < startHour && hour >= endHour;
}

// An alerts binding grants one device notifications for one agent. Neither
// bearer material nor a pairing code is recoverable from the owner's journal.
export class ChannelAlerts {
  constructor(private readonly store: AgentStore, private readonly now: () => number) {
    store.db.exec(`CREATE TABLE IF NOT EXISTS channel_alerts(
      bindingId TEXT PRIMARY KEY REFERENCES bindings(id), revision INTEGER NOT NULL,
      code TEXT UNIQUE, expiresAt INTEGER, token TEXT UNIQUE, since INTEGER) STRICT;
      CREATE TABLE IF NOT EXISTS channel_deferred(
        reader TEXT NOT NULL, itemId TEXT NOT NULL REFERENCES items(id), released INTEGER,
        PRIMARY KEY(reader,itemId)) STRICT`);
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
      // A new pairing never inherits its predecessor's deferred IDs.
      this.store.db.prepare("DELETE FROM channel_deferred WHERE reader=?").run(row.id!);
      this.store.db.prepare(`UPDATE channel_alerts SET code=NULL,expiresAt=NULL,token=?,since=? WHERE bindingId=?`)
        .run(hash(token), seq, row.id!);
      return { token, seq };
    });
  }

  revoke(token: string): boolean {
    return this.store.transaction(() => {
      const row = this.store.db.prepare("DELETE FROM channel_alerts WHERE token=? RETURNING bindingId").get(hash(token));
      if (!row) return false;
      this.store.db.prepare("DELETE FROM channel_deferred WHERE reader=?").run(row.bindingId!);
      return true;
    });
  }

  poll(token: string, after: number) {
    const row = this.lookup("token", token);
    if (!row || !Number.isSafeInteger(after) || after < 0) return null;
    return this.store.transaction(() => this.page(Math.max(after, Number(row.since)), String(row.id), String(row.agentId)));
  }

  read(after: number) {
    return this.store.transaction(() => this.page(after, ""));
  }

  // Each pairing and the desktop advance independently. Coalesce held
  // notices by item without pinning a cursor behind an urgent event.
  private page(after: number, reader: string, agentId?: string) {
    const { db } = this.store;
    let seq = this.cursor(agentId);
    const hasPending = !!db.prepare("SELECT 1 FROM channel_deferred WHERE reader=? LIMIT 1").get(reader);
    if (seq === after && !hasPending) return { seq, items: [] };
    const now = this.now();
    const windows = new Map<string, boolean>();
    const muted = (row: Window) => {
      if (!windows.has(row.agentId)) windows.set(row.agentId, quiet(row, now));
      return windows.get(row.agentId);
    };
    // A mobile response can be lost. Only the next cursor acknowledges it;
    // unacknowledged IDs must qualify afresh for the replacement page.
    if (reader && hasPending) {
      db.prepare("DELETE FROM channel_deferred WHERE reader=? AND released<=?").run(reader, after);
      db.prepare("UPDATE channel_deferred SET released=NULL WHERE reader=? AND released IS NOT NULL").run(reader);
    }
    const rows = db.prepare(`SELECT i.id,x.seq,i.agentId,a.vacation,a.startHour,a.endHour,a.timeZone,p.quietUntil,
      CASE WHEN x.event='decision:waiting' THEN 'decision' WHEN i.urgent THEN 'urgent' ELSE 'outcome' END AS category
      FROM activity x JOIN items i ON i.id=x.itemId AND i.agentId=x.agentId JOIN agents a ON a.id=i.agentId
      LEFT JOIN agent_profiles p ON p.agentId=a.id
      WHERE x.seq>? ${agentId ? "AND x.agentId=?" : ""} AND a.state!='archived'
        AND x.event IN ('decision:waiting','delivery:delivered','delivery:unknown',
          'delivery:failed','execution:blocked','execution:unknown','decision:expired') ORDER BY x.seq`)
      .iterate(after, ...(agentId ? [agentId] : []));
    const hold = db.prepare("INSERT OR IGNORE INTO channel_deferred(reader,itemId) VALUES(?,?)");
    const unique = new Map<string, Alert>();
    for (const entry of rows) {
      const row = entry as unknown as Alert & Window;
      if (row.category === "outcome" && muted(row)) {
        hold.run(reader, row.id);
        continue;
      }
      unique.delete(row.id);
      unique.set(row.id, { id: row.id, category: row.category, seq: row.seq });
      if (unique.size === 100) {
        seq = row.seq;
        break;
      }
    }

    if (hasPending && unique.size < 100 && seq >= after) {
      const pending = db.prepare(`SELECT i.id,i.agentId,i.urgent,a.vacation,a.startHour,a.endHour,a.timeZone,p.quietUntil
        FROM channel_deferred d JOIN items i ON i.id=d.itemId JOIN agents a ON a.id=i.agentId
        LEFT JOIN agent_profiles p ON p.agentId=a.id
        WHERE d.reader=? ${agentId ? "AND i.agentId=?" : ""} AND a.state!='archived' ORDER BY d.rowid`)
        .iterate(reader, ...(agentId ? [agentId] : []));
      for (const entry of pending) {
        const row = entry as unknown as Window & { id: string; urgent: number };
        if (unique.has(row.id) || (!row.urgent && muted(row))) continue;
        // Android ignores positions at or below its cursor. If nothing else
        // changed overnight, allocate one fresh position for the whole batch.
        if (seq === after) {
          activity(db, agentId ?? null, now, "alerts:resumed");
          seq = this.store.sequence();
        }
        unique.set(row.id, { id: row.id, category: row.urgent ? "urgent" : "outcome", seq });
        if (unique.size === 100) break;
      }
    }
    // Fresh outcomes also satisfy a held notification for the same item,
    // even on a full page. A decision has a separate purpose and bypasses it.
    const items = [...unique.values()];
    if (hasPending && items.length) {
      const released = items.filter(item => item.category !== "decision").map(item => item.id);
      const action = reader ? "UPDATE channel_deferred SET released=?" : "DELETE FROM channel_deferred";
      db.prepare(`${action} WHERE reader=? AND itemId IN (SELECT value FROM json_each(?))`)
        .run(...(reader ? [seq] : []), reader, JSON.stringify(released));
    }
    return { seq, items };
  }
}
