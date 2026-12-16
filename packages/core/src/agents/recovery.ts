import { closeSync, existsSync, lstatSync, openSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { atomic, BACKUP } from "./store-schema";

/** Maintenance API only. Requires the offline registry lock and a fresh staging
 * directory. Never overwrite the source database or automatically start it. */
export function stageAgentRestore(options: {
  backupFile: string; stagingDir: string; hostId: string; now: number; enabled: boolean;
}): void {
  const { backupFile, stagingDir, hostId, now } = options;
  if (options.enabled !== false) throw new Error("Disable agents before restoring");
  for (const path of [backupFile, stagingDir]) {
    const stat = lstatSync(path);
    if (!process.getuid || stat.uid !== process.getuid() || (stat.mode & 0o077) ||
        (path === stagingDir ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1)) {
      throw new Error("Unsafe agent restore location");
    }
  }
  const file = join(stagingDir, "state.sqlite");
  for (const f of [file, backupFile]) {
    if (["-shm", "-wal", "-journal"].some((suffix) => existsSync(f + suffix))) throw new Error("Restore requires offline snapshots");
  }
  const source = new DatabaseSync(backupFile, { readOnly: true });
  try {
    source.exec("PRAGMA trusted_schema=OFF");
    if (source.prepare("PRAGMA application_id").get()?.application_id !== BACKUP ||
        source.prepare("PRAGMA user_version").get()?.user_version !== 1 ||
        source.prepare("PRAGMA integrity_check").get()?.integrity_check !== "ok" ||
        source.prepare("PRAGMA foreign_key_check").get() ||
        source.prepare("SELECT hostId FROM owner WHERE singleton=1").get()?.hostId !== hostId) {
      throw new Error("Invalid agent backup");
    }
    closeSync(openSync(file, "wx", 0o600));
    source.prepare("VACUUM INTO ?").run(file);
  } finally {
    source.close();
  }
  const db = new DatabaseSync(file);
  try {
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL");
    atomic(db, () => {
      // The world may have advanced since the backup. Neither pending work nor
      // pending delivery can safely be replayed from this snapshot.
      db.exec(`UPDATE owner SET pid=NULL,machine=NULL;
        UPDATE agents SET epoch=epoch+1,revision=revision+1,state='paused' WHERE state!='archived';
        UPDATE schedules SET enabled=0,nextAt=NULL,revision=revision+1;
        UPDATE bindings SET enabled=0,revision=revision+1;
        UPDATE decisions SET verdict='expired',revision=revision+1 WHERE verdict IS NULL;
        UPDATE executions SET status='unknown',leaseUntil=NULL WHERE status NOT IN ('delivered','cancelled','blocked');
        UPDATE items SET state='unknown',nextCheck=NULL,revision=revision+1 WHERE state IN ('active','waiting');
        UPDATE effects SET status='unknown',leaseUntil=NULL WHERE status NOT IN ('delivered','cancelled','recorded');
        UPDATE outbox SET status='unknown',retryAt=NULL,leaseUntil=NULL WHERE status NOT IN ('delivered','cancelled');
        UPDATE allocations SET status='unknown' WHERE status='reserved';`);
      db.prepare("UPDATE grants SET revokedAt=?,revision=revision+1 WHERE revokedAt IS NULL").run(now);
      db.prepare("INSERT INTO activity(agentId,at,event) SELECT id,?,'restore-review' FROM agents").run(now);
      db.exec("PRAGMA application_id=0");
    });
  } finally {
    db.close();
  }
}
