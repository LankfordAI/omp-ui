import { randomUUID } from "node:crypto";
import { chmodSync, closeSync, lstatSync, mkdirSync, openSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const VERSION = 1;
export const BACKUP = 0x4147424b;

// Keep the owner in composite foreign keys as well as in lookup predicates. A
// UUID from a different agent must never link a check, reply or decision to it.
const schema = `
CREATE TABLE owner(singleton INTEGER PRIMARY KEY CHECK(singleton=1), hostId TEXT NOT NULL UNIQUE,
  machine TEXT, pid INTEGER) STRICT;
CREATE TABLE settings(operator TEXT PRIMARY KEY, primaryHostId TEXT, primaryAgentId TEXT, revision INTEGER NOT NULL,
  CHECK((primaryHostId IS NULL)=(primaryAgentId IS NULL))) STRICT;
CREATE TABLE agents(
  id TEXT PRIMARY KEY, hostId TEXT NOT NULL REFERENCES owner(hostId), homeId TEXT NOT NULL UNIQUE,
  revision INTEGER NOT NULL DEFAULT 1, epoch INTEGER NOT NULL DEFAULT 1, updatedAt INTEGER NOT NULL,
  name TEXT NOT NULL, avatar TEXT NOT NULL, purpose TEXT NOT NULL, instructions TEXT NOT NULL DEFAULT '', modelId TEXT,
  state TEXT NOT NULL DEFAULT 'active' CHECK(state IN ('active','paused','archived')),
  mode TEXT NOT NULL DEFAULT 'observe' CHECK(mode IN ('observe','act')),
  learning INTEGER NOT NULL DEFAULT 1, discovery INTEGER NOT NULL DEFAULT 1, vacation INTEGER NOT NULL DEFAULT 0,
  timeZone TEXT NOT NULL, frequencyMinutes INTEGER NOT NULL DEFAULT 240, startHour INTEGER NOT NULL DEFAULT 8,
  endHour INTEGER NOT NULL DEFAULT 20, dailyMicroUsd INTEGER NOT NULL DEFAULT 0 CHECK(dailyMicroUsd>=0),
  dailyCalls INTEGER NOT NULL DEFAULT 0 CHECK(dailyCalls>=0), dailyTokens INTEGER NOT NULL DEFAULT 0 CHECK(dailyTokens>=0),
  timeoutSeconds INTEGER NOT NULL DEFAULT 300,
  FOREIGN KEY(id,homeId) REFERENCES threads(agentId,id) DEFERRABLE INITIALLY DEFERRED
) STRICT;
CREATE TABLE grants(id TEXT PRIMARY KEY, agentId TEXT NOT NULL REFERENCES agents(id), actor TEXT NOT NULL,
  source TEXT NOT NULL, resourceId TEXT NOT NULL, verb TEXT NOT NULL, fields TEXT NOT NULL, effect TEXT NOT NULL,
  expiresAt INTEGER, peer TEXT, recipientId TEXT, revision INTEGER NOT NULL DEFAULT 1, revokedAt INTEGER, UNIQUE(agentId,id)) STRICT;
CREATE INDEX grant_owner ON grants(agentId,resourceId,verb);
CREATE TABLE source_checks(agentId TEXT NOT NULL, grantId TEXT NOT NULL, lastAt INTEGER, digest TEXT, changedAt INTEGER, discoveredAt INTEGER,
  PRIMARY KEY(agentId,grantId), FOREIGN KEY(agentId,grantId) REFERENCES grants(agentId,id)) STRICT;
CREATE TABLE threads(id TEXT PRIMARY KEY, agentId TEXT NOT NULL REFERENCES agents(id), kind TEXT NOT NULL,
  title TEXT NOT NULL, audience TEXT NOT NULL, origin TEXT, epoch INTEGER NOT NULL, lineageId TEXT, workerId TEXT,
  UNIQUE(agentId,id)) STRICT;
CREATE UNIQUE INDEX single_home ON threads(agentId) WHERE kind='home';
CREATE TABLE messages(seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, threadId TEXT NOT NULL REFERENCES threads(id),
  role TEXT NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL, epoch INTEGER NOT NULL, sources TEXT NOT NULL DEFAULT '[]', originSessionId TEXT) STRICT;
CREATE INDEX message_sequence ON messages(threadId,seq);
CREATE TABLE knowledge(id TEXT PRIMARY KEY, agentId TEXT NOT NULL REFERENCES agents(id), kind TEXT NOT NULL, title TEXT NOT NULL,
  text TEXT NOT NULL, revision INTEGER NOT NULL, enabled INTEGER NOT NULL, updatedAt INTEGER NOT NULL, UNIQUE(agentId,id)) STRICT;
CREATE TABLE versions(id TEXT NOT NULL, agentId TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, text TEXT NOT NULL,
  revision INTEGER NOT NULL, enabled INTEGER NOT NULL, updatedAt INTEGER NOT NULL, PRIMARY KEY(id,revision),
  FOREIGN KEY(agentId,id) REFERENCES knowledge(agentId,id) ON DELETE CASCADE) STRICT;
CREATE INDEX version_owner ON versions(agentId);
CREATE TABLE items(id TEXT PRIMARY KEY, agentId TEXT NOT NULL REFERENCES agents(id), actor TEXT NOT NULL, kind TEXT NOT NULL,
  summary TEXT NOT NULL, quote TEXT NOT NULL, state TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1,
  evidence TEXT NOT NULL DEFAULT '[]', condition TEXT, dueAt INTEGER, nextCheck INTEGER, urgent INTEGER NOT NULL,
  result TEXT, updatedAt INTEGER NOT NULL, suggestionHash TEXT, UNIQUE(agentId,id), UNIQUE(agentId,suggestionHash)) STRICT;
CREATE INDEX item_due ON items(nextCheck) WHERE state='active';
CREATE TABLE schedules(id TEXT PRIMARY KEY, agentId TEXT NOT NULL, itemId TEXT NOT NULL UNIQUE, kind TEXT NOT NULL DEFAULT 'agent',
  schedule TEXT NOT NULL, timeZone TEXT NOT NULL, enabled INTEGER NOT NULL, locked INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1, nextAt INTEGER, routineId TEXT UNIQUE, routineDigest TEXT,
  FOREIGN KEY(agentId,itemId) REFERENCES items(agentId,id)) STRICT;
CREATE INDEX schedule_owner ON schedules(agentId);
CREATE INDEX schedule_due ON schedules(nextAt) WHERE enabled=1;
CREATE TABLE decisions(id TEXT PRIMARY KEY, agentId TEXT NOT NULL, itemId TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1,
  epoch INTEGER NOT NULL, digest TEXT NOT NULL, effect TEXT NOT NULL, evidence TEXT NOT NULL DEFAULT '[]', expiresAt INTEGER NOT NULL,
  verdict TEXT CHECK(verdict IN ('approve','decline','expired')), actor TEXT, parameters TEXT, audience TEXT, resourceRevision INTEGER,
  FOREIGN KEY(agentId,itemId) REFERENCES items(agentId,id)) STRICT;
CREATE INDEX decision_owner ON decisions(agentId,itemId);
CREATE INDEX open_decision ON decisions(expiresAt) WHERE verdict IS NULL;
CREATE TABLE inbox(source TEXT NOT NULL, eventKey TEXT NOT NULL, hash TEXT NOT NULL, receipt TEXT NOT NULL, at INTEGER NOT NULL,
  itemId TEXT REFERENCES items(id), PRIMARY KEY(source,eventKey)) STRICT;
CREATE INDEX inbox_retention ON inbox(at);
CREATE TABLE executions(id TEXT PRIMARY KEY, agentId TEXT NOT NULL, threadId TEXT NOT NULL, epoch INTEGER NOT NULL, itemId TEXT,
  rootId TEXT NOT NULL, parentId TEXT, kind TEXT NOT NULL, dueAt INTEGER NOT NULL, actor TEXT NOT NULL, input TEXT NOT NULL,
  status TEXT NOT NULL, leaseUntil INTEGER, attempts INTEGER NOT NULL DEFAULT 0, resultRef TEXT,
  originSessionId TEXT, messageId TEXT REFERENCES messages(id) ON DELETE SET NULL,
  scheduleId TEXT, scheduleRevision INTEGER, slot TEXT, UNIQUE(scheduleId,scheduleRevision,slot),
  CHECK(scheduleId IS NULL OR (scheduleRevision IS NOT NULL AND slot IS NOT NULL)),
  FOREIGN KEY(agentId,threadId) REFERENCES threads(agentId,id), FOREIGN KEY(agentId,itemId) REFERENCES items(agentId,id)) STRICT;
CREATE INDEX execution_due ON executions(status,dueAt);
CREATE INDEX execution_owner ON executions(agentId,status,threadId);
CREATE INDEX execution_item ON executions(itemId,status);
CREATE TABLE results(id TEXT PRIMARY KEY, executionId TEXT NOT NULL UNIQUE REFERENCES executions(id),
  reply TEXT NOT NULL, sources TEXT NOT NULL DEFAULT '[]', at INTEGER NOT NULL) STRICT;
CREATE TABLE bindings(id TEXT PRIMARY KEY, agentId TEXT NOT NULL REFERENCES agents(id), kind TEXT NOT NULL,
  accountId TEXT NOT NULL, recipientId TEXT NOT NULL, enabled INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 1,
  secretRef TEXT, revokedAt INTEGER) STRICT;
CREATE INDEX binding_owner ON bindings(agentId);
CREATE UNIQUE INDEX binding_destination ON bindings(kind,accountId,recipientId) WHERE enabled=1;
CREATE UNIQUE INDEX bot_owner ON bindings(accountId) WHERE kind='telegram' AND enabled=1;
CREATE TABLE effects(id TEXT PRIMARY KEY, executionId TEXT NOT NULL REFERENCES executions(id), digest TEXT NOT NULL,
  status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, leaseUntil INTEGER, resultRef TEXT, decisionId TEXT UNIQUE REFERENCES decisions(id),
  UNIQUE(executionId,digest)) STRICT;
CREATE TABLE outbox(id TEXT PRIMARY KEY, executionId TEXT NOT NULL REFERENCES executions(id), effectId TEXT REFERENCES effects(id),
  bindingId TEXT REFERENCES bindings(id), bindingRevision INTEGER, recipientId TEXT NOT NULL, status TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0, leaseUntil INTEGER, retryAt INTEGER, resultRef TEXT NOT NULL) STRICT;
CREATE INDEX outbox_retry ON outbox(status,retryAt);
CREATE INDEX outbox_execution ON outbox(executionId);
CREATE TABLE allocations(callId TEXT PRIMARY KEY, authorizationId TEXT NOT NULL, executionId TEXT NOT NULL REFERENCES executions(id),
  rootId TEXT NOT NULL, day TEXT NOT NULL, reservedMicroUsd INTEGER, reservedTokens INTEGER NOT NULL,
  chargedMicroUsd INTEGER, chargedTokens INTEGER, status TEXT NOT NULL) STRICT;
CREATE INDEX allocation_day ON allocations(authorizationId,day);
CREATE INDEX allocation_outstanding ON allocations(authorizationId) WHERE status!='settled';
CREATE INDEX allocation_root ON allocations(rootId);
CREATE TABLE activity(seq INTEGER PRIMARY KEY AUTOINCREMENT, agentId TEXT REFERENCES agents(id), at INTEGER NOT NULL,
  event TEXT NOT NULL, itemId TEXT REFERENCES items(id)) STRICT;
CREATE INDEX activity_owner ON activity(agentId,seq);
CREATE INDEX activity_retention ON activity(at);
`;

export function atomic<T>(db: DatabaseSync, fn: () => T): T {
  const nested = db.isTransaction;
  db.exec(nested ? "SAVEPOINT agent_write" : "BEGIN IMMEDIATE");
  try {
    const result = fn();
    if (result instanceof Promise) throw new Error("Agent transactions must be synchronous");
    db.exec(nested ? "RELEASE agent_write" : "COMMIT");
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec(nested ? "ROLLBACK TO agent_write; RELEASE agent_write" : "ROLLBACK");
    throw error;
  }
}

function secure(path: string, directory = false): void {
  const s = lstatSync(path, { throwIfNoEntry: false });
  if (!s && !directory) return;
  if (!s || (directory ? !s.isDirectory() : !s.isFile() || s.nlink !== 1) || (process.getuid && s.uid !== process.getuid())) {
    throw new Error("Unsafe agent storage location");
  }
  const mode = directory ? 0o700 : 0o600;
  if ((s.mode & 0o777) !== mode) chmodSync(path, mode);
}

function acquireWriter(db: DatabaseSync, hostId: string): void {
  const row = db.prepare("SELECT hostId,machine,pid FROM owner WHERE singleton=1").get();
  if (row?.hostId !== hostId) throw new Error("Agent store belongs to another host");
  if (row.pid !== null) {
    if (row.machine !== hostname() || typeof row.pid !== "number" || row.pid <= 0) throw new Error("Unknown agent writer");
    try {
      process.kill(row.pid, 0);
      throw new Error("Agent store already has a live writer");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    }
  }
  db.prepare("UPDATE owner SET machine=?,pid=? WHERE singleton=1").run(hostname(), process.pid);
}

export function openStore(registryDir: string, hostId: string): DatabaseSync {
  if (!hostId) throw new Error("Missing agent host");
  const dir = join(registryDir, "agents");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  secure(dir, true);
  const file = join(dir, "state.sqlite");
  const existing = lstatSync(file, { throwIfNoEntry: false });
  if (!existing) closeSync(openSync(file, "wx", 0o600));
  else if (existing.size === 0) throw new Error("Truncated agent database");
  for (const suffix of ["", "-wal", "-shm", "-journal"]) secure(file + suffix);
  const db = new DatabaseSync(file);
  try {
    db.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA trusted_schema=OFF;");
    const version = Number(db.prepare("PRAGMA user_version").get()?.user_version);
    if (version < 0 || version > VERSION) throw new Error("Unsupported agent schema version");
    if (db.prepare("PRAGMA application_id").get()?.application_id === BACKUP) throw new Error("Agent backup requires offline reconciliation");
    if (db.prepare("PRAGMA quick_check").get()?.quick_check !== "ok" || db.prepare("PRAGMA foreign_key_check").get()) {
      throw new Error("Corrupt agent database");
    }
    if (version === 0 && db.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get()) throw new Error("Unrecognized agent schema");
    if (version === VERSION) {
      // quick_check cannot tell if an entire required table or unique index
      // has disappeared. Never admit a writer without its dedupe fences.
      const hasObject = db.prepare("SELECT 1 FROM sqlite_schema WHERE type=? AND name=?");
      for (const [, type, name] of schema.matchAll(/^CREATE (?:UNIQUE )?(TABLE|INDEX) (\w+)/gm)) {
        if (!hasObject.get(type.toLowerCase(), name)) throw new Error("Incomplete agent schema");
      }
    }
    if (existing && version < VERSION) {
      // VACUUM INTO includes committed WAL frames. Mark copies non-executable;
      // offline restore must fence dispatches and reconcile before activation.
      const copy = `${file}.v${version}.${randomUUID()}.bak`;
      closeSync(openSync(copy, "wx", 0o600));
      db.prepare("VACUUM INTO ?").run(copy);
      const backup = new DatabaseSync(copy);
      try { backup.exec(`PRAGMA application_id=${BACKUP}`); } finally { backup.close(); }
    }
    db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;");
    atomic(db, () => {
      if (version === 0) {
        db.exec(schema);
        db.prepare("INSERT INTO owner(singleton,hostId) VALUES(1,?)").run(hostId);
        db.exec(`PRAGMA user_version=${VERSION}`);
      }
      acquireWriter(db, hostId);
    });
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
