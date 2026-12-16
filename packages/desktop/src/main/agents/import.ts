import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { importSecret, previewImport, type ImportItem, type ImportPreview } from "@omp-ui/core/agents/import";
import { accepted, blocked, canonical, conflict, fence, hash, type AgentStore } from "@omp-ui/core/agents/store";
import type { Actor, AgentRef, Command, Receipt } from "@omp-ui/core/agents/types";

type Confirmation = Extract<Command["intent"], { kind: "confirmImport" }>;
interface Review { preview: ImportPreview; expires: number; requestId: string; target: AgentRef | null; revision: number }
interface Comparison { preview: ImportPreview; existing: Map<string, Existing> }
interface Existing {
  id: string; revision: number; title: string; text: string; kind: string; enabled: number;
  schedule?: string; timeZone?: string; scheduleId?: string; scheduleRevision?: number;
  state?: string; locked?: number; routineId?: string | null; condition?: string | null;
}
interface Change {
  identity: string; id: string; after: string; replaced: boolean; wasEnabled: boolean; linked: boolean;
  schedule: boolean; previousJob?: Existing;
}

// This journal participates in the store's transaction and offline backup. Keep
// no copies of source files, previews or knowledge (including forgotten facts).
const schema = `
  CREATE TABLE IF NOT EXISTS import_batches(
    digest TEXT PRIMARY KEY, operator TEXT NOT NULL, agentId TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL, created INTEGER NOT NULL, selection TEXT NOT NULL, changes TEXT NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS import_origin ON import_batches(operator,created,selection);
  CREATE TABLE IF NOT EXISTS import_identities(
    agentId TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE, identity TEXT NOT NULL, recordId TEXT NOT NULL,
    PRIMARY KEY(agentId,identity)
  ) STRICT;`;

function current(db: DatabaseSync, agentId: string, id: string, schedule: boolean): Existing | undefined {
  if (!schedule) return db.prepare(`SELECT id,revision,kind,title,text,enabled FROM knowledge WHERE agentId=? AND id=?`)
    .get(agentId, id) as Existing | undefined;
  return db.prepare(`SELECT i.id,i.revision,i.kind,i.quote AS title,i.summary AS text,i.state,i.condition,
      s.id AS scheduleId,s.revision AS scheduleRevision,s.schedule,s.timeZone,s.enabled,s.locked,s.routineId
    FROM items i JOIN schedules s ON s.agentId=i.agentId AND s.itemId=i.id WHERE i.agentId=? AND i.id=?`)
    .get(agentId, id) as Existing | undefined;
}

function diff(store: AgentStore, actor: Actor, target: AgentRef | null, revision: number, requestId: string, source: ImportPreview): Comparison {
  const db = store.db;
  const existing = new Map<string, Existing>();
  const ids = new Set<string>();
  const items = source.items.map(item => {
    if (!target) return item;
    const agentId = target.agentId;
    const imported = db.prepare("SELECT recordId FROM import_identities WHERE agentId=? AND identity=?").get(agentId, item.id);
    const scheduled = item.kind === "schedule";
    let row = imported && current(db, agentId, String(imported.recordId), scheduled);
    // An operator-created record of the same name is not safe to overwrite
    // implicitly. A renamed prior import, however, retains its source identity.
    if (!row && !scheduled) {
      const matches = db.prepare("SELECT id FROM knowledge WHERE agentId=? AND title=? LIMIT 2").all(agentId, item.title);
      if (matches.length > 1) throw new Error("Ambiguous destination title");
      if (matches[0]) row = current(db, agentId, String(matches[0].id), false);
    }
    if (!row) return item;
    if (ids.has(row.id)) throw new Error("Ambiguous destination identity");
    ids.add(row.id);
    existing.set(item.id, row);
    const same = row.title === item.title && row.text === item.text && (scheduled
      ? canonical(JSON.parse(row.schedule!)) === canonical(item.schedule) && row.timeZone === item.timeZone
      : row.kind === item.kind);
    const status: ImportItem["status"] = same ? "duplicate" : "conflict";
    if (same) return { ...item, status };
    const before = [row.title, row.kind, row.enabled ? "enabled" : "disabled", row.schedule, row.timeZone, row.text]
      .filter(Boolean).join("\n");
    return { ...item, status, before };
  });
  const digest = hash(canonical([store.hostId, actor, target, revision, requestId, source.sourceDigest, [...existing]]));
  return { preview: { ...source, items, digest }, existing };
}

function writeItem(db: DatabaseSync, agentId: string, actor: Actor, item: ImportItem, prior: Existing | undefined, now: number): Change {
  const id = prior?.id ?? randomUUID();
  const schedule = item.kind === "schedule";
  if (schedule) {
    if (prior) {
      db.prepare("UPDATE items SET summary=?,quote=?,updatedAt=?,revision=revision+1 WHERE id=? AND agentId=?")
        .run(item.text, item.title, now, id, agentId);
      db.prepare("UPDATE schedules SET schedule=?,timeZone=?,revision=revision+1 WHERE itemId=? AND agentId=?")
        .run(canonical(item.schedule), item.timeZone!, id, agentId);
    } else {
      db.prepare(`INSERT INTO items(id,agentId,actor,kind,summary,quote,state,urgent,updatedAt)
        VALUES(?,?,?,'responsibility',?,?,'paused',0,?)`).run(id, agentId, canonical(actor), item.text, item.title, now);
      db.prepare(`INSERT INTO schedules(id,agentId,itemId,schedule,timeZone,enabled,locked) VALUES(?,?,?,?,?,0,0)`)
        .run(randomUUID(), agentId, id, canonical(item.schedule), item.timeZone!);
    }
  } else {
    if (prior) db.prepare("INSERT INTO versions SELECT * FROM knowledge WHERE id=? AND agentId=?").run(id, agentId);
    db.prepare(`INSERT INTO knowledge(id,agentId,kind,title,text,revision,enabled,updatedAt) VALUES(?,?,?,?,?,1,0,?)
      ON CONFLICT(id) DO UPDATE SET kind=excluded.kind,title=excluded.title,text=excluded.text,revision=knowledge.revision+1,
        enabled=0,updatedAt=excluded.updatedAt`).run(id, agentId, item.kind, item.title, item.text, now);
  }
  const linked = !!prior && !!db.prepare("SELECT 1 FROM import_identities WHERE agentId=? AND identity=? AND recordId=?")
    .get(agentId, item.id, id);
  db.prepare(`INSERT INTO import_identities(agentId,identity,recordId) VALUES(?,?,?)
    ON CONFLICT(agentId,identity) DO UPDATE SET recordId=excluded.recordId`).run(agentId, item.id, id);
  return { identity: item.id, id, schedule, replaced: !!prior, linked, wasEnabled: !!prior?.enabled, previousJob: schedule ? prior : undefined,
    after: hash(canonical(current(db, agentId, id, schedule))) };
}

function undoItem(db: DatabaseSync, agentId: string, change: Change, now: number): boolean {
  const { id, schedule, previousJob } = change;
  const row = current(db, agentId, id, schedule);
  if (!row || hash(canonical(row)) !== change.after) return false;
  if (previousJob) {
    db.prepare("UPDATE items SET summary=?,quote=?,updatedAt=?,revision=revision+1 WHERE id=? AND agentId=?")
      .run(previousJob.text, previousJob.title, now, id, agentId);
    db.prepare("UPDATE schedules SET schedule=?,timeZone=?,revision=revision+1 WHERE itemId=? AND agentId=?")
      .run(previousJob.schedule!, previousJob.timeZone!, id, agentId);
  } else if (schedule) {
    // Retain anything that acquired history or a dependent after the import.
    if (db.prepare(`SELECT 1 FROM decisions WHERE itemId=? UNION ALL SELECT 1 FROM executions WHERE itemId=?
      UNION ALL SELECT 1 FROM inbox WHERE itemId=? UNION ALL SELECT 1 FROM activity WHERE itemId=? LIMIT 1`).get(id, id, id, id)) return false;
    db.prepare("DELETE FROM schedules WHERE agentId=? AND itemId=?").run(agentId, id);
    db.prepare("DELETE FROM items WHERE agentId=? AND id=?").run(agentId, id);
  } else if (change.replaced) {
    const prior = db.prepare("SELECT * FROM versions WHERE agentId=? AND id=? AND revision=?").get(agentId, id, row.revision - 1);
    if (!prior) return false;
    db.prepare(`UPDATE knowledge SET title=?,text=?,kind=?,enabled=?,updatedAt=?,revision=revision+1 WHERE agentId=? AND id=?`)
      .run(String(prior.title), String(prior.text), String(prior.kind), Number(prior.enabled), now, agentId, id);
  } else {
    db.prepare("DELETE FROM knowledge WHERE agentId=? AND id=?").run(agentId, id);
  }
  if (!change.linked) db.prepare("DELETE FROM import_identities WHERE agentId=? AND identity=? AND recordId=?")
    .run(agentId, change.identity, id);
  return true;
}

function revise(db: DatabaseSync, id: string, now: number, contextChanged: boolean): void {
  // Inactive imports are outside the model context. Don't cancel unrelated
  // conversations, decisions or work when adding/removing only dormant data.
  if (!contextChanged) {
    db.prepare("UPDATE agents SET revision=revision+1,updatedAt=? WHERE id=?").run(now, id);
    return;
  }
  fence(db, id, now);
  db.prepare("UPDATE agents SET revision=revision+1,epoch=epoch+1,updatedAt=? WHERE id=?").run(now, id);
  db.prepare("UPDATE threads SET epoch=(SELECT epoch FROM agents WHERE id=?),lineageId=NULL WHERE agentId=?").run(id, id);
}

export class AgentImports {
  private readonly reviews = new Map<string, Review>();

  constructor(private readonly store: AgentStore, private readonly now: () => number) {
    store.transaction(() => store.db.exec(schema));
  }

  preview(actor: Actor): ImportPreview | undefined {
    if (actor.kind !== "operator") return;
    const review = this.reviews.get(actor.id);
    if (!review || this.now() >= review.expires) {
      this.reviews.delete(actor.id);
      return;
    }
    // An edit or forget must not leave old destination prose queryable.
    if (review.target && this.store.db.prepare("SELECT revision FROM agents WHERE id=?").get(review.target.agentId)?.revision !== review.revision) {
      this.reviews.delete(actor.id);
      return;
    }
    return structuredClone(review.preview);
  }

  submit(actor: Actor, command: Command): Receipt {
    const { target, expectedRevision, requestId, intent } = command;
    const now = this.now();
    const store = this.store;
    if (actor.kind !== "operator" || !actor.id) return blocked(requestId, 0, "Authenticated operator required");
    const old = store.previous(actor, command);
    if (old) return old;
    if (target && target.hostId !== store.hostId) return store.reject(actor, command, now, "Wrong home host");
    if (intent.kind === "confirmImport" && intent.undo) {
      return store.prepared(actor, command, now, () => this.undo(actor, command, intent, now));
    }
    let source: ImportPreview;
    let previewId = requestId;
    if (intent.kind === "previewImport") {
      try { source = previewImport(intent.files, intent.format); }
      catch { return store.reject(actor, command, now, "Invalid or unsafe profile snapshot"); }
    } else if (intent.kind === "confirmImport") {
      const saved = this.reviews.get(actor.id);
      if (!saved || saved.expires <= now || saved.preview.digest !== intent.digest) {
        return store.reject(actor, command, now, "Review this snapshot again");
      }
      source = saved.preview;
      previewId = saved.requestId;
    } else return store.reject(actor, command, now, "Import command required");

    let pending: ImportPreview | undefined;
    const result = store.prepared(actor, command, now, () => {
      const db = store.db;
      const agent = target && db.prepare("SELECT revision,state FROM agents WHERE id=?").get(target.agentId);
      const revision = Number(agent?.revision ?? 0);
      if (expectedRevision !== revision) return conflict(requestId, revision);
      if (target && agent?.state !== "paused") return blocked(requestId, revision, "Select a paused agent");
      let review: Comparison;
      try { review = diff(store, actor, target, revision, previewId, source); }
      catch { return blocked(requestId, revision, "Resolve ambiguous destination records before importing"); }
      const { preview, existing } = review;
      if (intent.kind === "previewImport") {
        pending = preview;
        return accepted(preview.digest, revision);
      }
      if (preview.digest !== intent.digest) return conflict(requestId, revision, "Import destination changed");
      if (importSecret(intent.name)) return blocked(requestId, revision, "Remove credentials from the name");
      const selected = new Set(intent.selected);
      const replace = new Set(intent.replace);
      const chosen = preview.items.filter(item => selected.has(item.id));
      if (!chosen.length || chosen.length > 256 || chosen.length !== intent.selected.length || replace.size !== intent.replace.length ||
          chosen.filter(item => item.status === "conflict" && replace.has(item.id)).length !== replace.size ||
          chosen.some(item => item.status === "conflict" && !replace.has(item.id))) {
        return blocked(requestId, revision, "Select reviewed items and explicitly replace each selected conflict");
      }
      const changes = chosen.filter(item => item.status !== "duplicate");
      for (const item of changes) {
        const row = existing.get(item.id);
        if (row && item.kind === "schedule" && (row.state !== "paused" || row.enabled || row.locked || row.routineId || row.condition)) {
          return blocked(requestId, revision, "Pause and unlink the existing schedule before replacing it");
        }
      }
      const selection = hash(canonical([preview.sourceDigest, [...selected].sort()]));
      if (!target) {
        const prior = db.prepare(`SELECT a.id,a.revision FROM import_batches b JOIN agents a ON a.id=b.agentId
          WHERE b.operator=? AND b.created=1 AND b.selection=?`).get(actor.id, selection);
        if (prior) return { ...accepted(String(prior.id), Number(prior.revision)), status: "duplicate" };
      } else if (!changes.length) return { ...accepted(target.agentId, revision), status: "duplicate" };
      const id = target?.agentId ?? randomUUID();
      if (!target) {
        const homeId = randomUUID();
        db.prepare(`INSERT INTO agents(id,hostId,homeId,updatedAt,name,avatar,purpose,timeZone,state,learning,discovery)
          VALUES(?,?,?,?,?,'','','UTC','paused',0,0)`).run(id, store.hostId, homeId, now, intent.name);
        db.prepare("INSERT INTO threads(id,agentId,kind,title,audience,epoch) VALUES(?,?,'home','Home','operator',1)").run(homeId, id);
      }
      const journal = changes.map(item => writeItem(db, id, actor, item, existing.get(item.id), now));
      if (target) revise(db, id, now, journal.some(change => change.wasEnabled));
      db.prepare(`INSERT INTO import_batches(digest,operator,agentId,revision,created,selection,changes) VALUES(?,?,?,?,?,?,?)`)
        .run(intent.digest, actor.id, id, revision + 1, Number(!target), selection, canonical(journal));
      return accepted(id, revision + 1);
    });
    if (pending) {
      this.reviews.delete(actor.id);
      if (this.reviews.size >= 4) this.reviews.delete(this.reviews.keys().next().value!);
      this.reviews.set(actor.id, { preview: pending, requestId, target: target && { ...target }, revision: expectedRevision, expires: now + 15 * 60_000 });
    } else if (result.status === "accepted" || result.status === "duplicate") this.reviews.delete(actor.id);
    return result;
  }

  private undo(actor: Actor, command: Command, intent: Confirmation, now: number): Receipt {
    const db = this.store.db;
    const batch = db.prepare(`SELECT b.*,a.revision AS currentRevision,a.state FROM import_batches b JOIN agents a ON a.id=b.agentId
      WHERE b.operator=? AND b.digest=?`).get(actor.id, intent.digest);
    if (!batch || (batch.created ? command.target !== null : command.target?.agentId !== batch.agentId) ||
        intent.selected.length || intent.replace.length) return blocked(command.requestId, 0, "No matching import to undo");
    const id = String(batch.agentId);
    const revision = Number(batch.currentRevision);
    // Lock to the confirmation receipt. Later edits are independently fenced
    // per record, not grounds to discard an operator's unrelated work.
    if (command.expectedRevision !== batch.revision) return conflict(id, revision);
    if (batch.state !== "paused") return blocked(id, revision, "Pause this agent before undoing the import");
    const changes: Change[] = JSON.parse(String(batch.changes));
    const removed = changes.filter(change => undoItem(db, id, change, now));
    db.prepare("DELETE FROM import_batches WHERE digest=?").run(intent.digest);
    if (batch.created && revision === batch.revision && removed.length === changes.length &&
        !db.prepare(`SELECT 1 FROM threads t WHERE t.agentId=? AND (t.kind!='home' OR t.lineageId IS NOT NULL
          OR EXISTS(SELECT 1 FROM messages WHERE threadId=t.id)) UNION ALL SELECT 1 FROM settings WHERE primaryAgentId=?
          UNION ALL SELECT 1 FROM activity WHERE agentId=? UNION ALL SELECT 1 FROM knowledge WHERE agentId=?
          UNION ALL SELECT 1 FROM items WHERE agentId=? UNION ALL SELECT 1 FROM grants WHERE agentId=?
          UNION ALL SELECT 1 FROM executions WHERE agentId=? UNION ALL SELECT 1 FROM bindings WHERE agentId=? LIMIT 1`)
          .get(id, id, id, id, id, id, id, id)) {
      db.prepare("DELETE FROM threads WHERE agentId=?").run(id);
      db.prepare("DELETE FROM agents WHERE id=?").run(id);
      return accepted(id, 0);
    }
    if (removed.length) revise(db, id, now, removed.some(change => change.wasEnabled));
    return accepted(id, revision + Number(removed.length > 0));
  }
}
