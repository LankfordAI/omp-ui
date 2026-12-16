import { execFile } from "node:child_process";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, type Stats } from "node:fs";
import { devNull } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { resolveGlobalBank, resolveProjectBank, type MemoryBase } from "@omp-ui/core/memory-store";
import { check, MAX_TEXT, type Selection } from "./sources-config";

const run = promisify(execFile);

function directory(path: string): void {
  check(realpathSync.native(path) === path && lstatSync(path).isDirectory());
}

function regular(path: string): Stats {
  const stat = lstatSync(path);
  check(stat.isFile() && stat.nlink === 1 && realpathSync.native(path) === path);
  return stat;
}

function unchanged(before: Stats, after: Stats): void {
  check(before.dev === after.dev && before.ino === after.ino && before.ctimeMs === after.ctimeMs &&
    before.size === after.size && after.isFile() && after.nlink === 1);
}

/** Resolve only an exact stage-zero regular blob. Never inherit the host's Git
 * environment, discover a parent repo, run filters/hooks or fetch a missing blob. */
export async function tracked(project: string, path: string, signal: AbortSignal): Promise<void> {
  directory(project);
  const git = join(project, ".git");
  const meta = lstatSync(git);
  check(meta.isDirectory() || (meta.isFile() && meta.nlink === 1));
  const { stdout } = await run("git", ["--no-optional-locks", "--literal-pathspecs", `--git-dir=${git}`, `--work-tree=${project}`,
    "-c", "core.fsmonitor=false", "-c", `core.hooksPath=${devNull}`, "ls-files", "--stage", "-z", "--", path], {
    env: { PATH: process.platform === "win32" ? "C:\\Program Files\\Git\\cmd" : "/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin",
      // Windows git cannot start without the system root; Linux needs no such pin.
      ...(process.platform === "win32" && process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
      GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: devNull, GIT_TERMINAL_PROMPT: "0", GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "",
    },
    cwd: project, signal, timeout: 5000, maxBuffer: 8192, encoding: "utf8", windowsHide: true,
  });
  const tab = stdout.indexOf("\t");
  check(/^100(?:644|755) (?:[a-f0-9]{40}|[a-f0-9]{64}) 0$/.test(stdout.slice(0, tab)) && stdout.slice(tab + 1) === `${path}\0`);
}

export function readFile(root: string, relative: string): { text: string; at: number } {
  directory(root);
  const path = join(root, relative);
  const before = regular(path);
  check(before.size <= MAX_TEXT);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    unchanged(before, fstatSync(fd));
    const bytes = Buffer.allocUnsafe(before.size);
    let offset = 0;
    while (offset < bytes.length) {
      const n = readSync(fd, bytes, offset, bytes.length - offset, offset);
      check(n > 0);
      offset += n;
    }
    unchanged(before, fstatSync(fd));
    unchanged(before, regular(path));
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), at: Math.floor(before.mtimeMs) };
  } finally { closeSync(fd); }
}

// The verified working_memory shape from core/memory-store.test.ts (mnemopi
// 17.3.5). No views, generated columns, alternative projections or external DBs.
const columns = ["id", "content", "source", "timestamp", "session_id", "importance", "metadata_json", "veracity",
  "memory_type", "consolidated_at", "scope", "trust_tier", "superseded_by", "created_at"];
function verify(db: DatabaseSync): void {
  const table = db.prepare("SELECT type FROM pragma_table_list WHERE schema='main' AND name='working_memory'").get();
  check(table?.type === "table");
  const info = db.prepare("PRAGMA main.table_xinfo(working_memory)").all();
  check(info.length === columns.length && info.every((c, i) => c.name === columns[i] && c.hidden === 0 &&
    c.pk === Number(c.name === "id") && c.type === (c.name === "importance" ? "REAL" : "TEXT") &&
    (c.name !== "content" || c.notnull === 1)));
}

type Memory = Extract<Selection, { source: "projectMemory" | "globalMemory" }>;
export function readMemory(s: Memory): { text: string; at: number } {
  const project = s.source === "projectMemory" ? s.project : null;
  if (project) directory(project);
  directory(s.baseDir);
  // Never call resolveMemoryBase: layered config and default home paths are
  // not authority. Pin the one allowed file before even the resolver's probe.
  const base: MemoryBase = { backend: "mnemopi", scoping: project ? "per-project" : "global",
    baseDir: s.baseDir, baseBank: s.source === "projectMemory" ? s.baseBank : s.bank };
  const path = project ? join(s.baseDir, "banks", s.bank, "mnemopi.db") : resolveGlobalBank(base).dbPath;
  const before = regular(path);
  for (const suffix of ["-wal", "-shm", "-journal"]) {
    if (lstatSync(path + suffix, { throwIfNoEntry: false })) regular(path + suffix);
  }
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN");
    verify(db);
    if (project) {
      const selected = resolveProjectBank(base, project, s.bank);
      check(selected?.bank === s.bank && selected.dbPath === path);
    }
    const read = db.prepare(`SELECT content, created_at FROM main.working_memory
      WHERE id=? AND superseded_by IS NULL AND scope='global' AND typeof(content)='text'
      AND length(CAST(content AS BLOB)) <= ? AND instr(content,char(0))=0
      AND json_type(coalesce(metadata_json,'{}'), '$.cwd') IS ?
      AND json_extract(metadata_json, '$.cwd') IS ?`);
    const parts: string[] = [];
    let at = 0, remaining = MAX_TEXT;
    for (const id of s.ids) {
      const row = read.get(id, remaining, project ? "text" : null, project);
      check(typeof row?.content === "string" && typeof row.created_at === "string");
      const stamp = Date.parse(row.created_at);
      check(Number.isFinite(stamp));
      at = Math.max(at, stamp);
      remaining -= Buffer.byteLength(row.content) + 1;
      parts.push(row.content);
    }
    unchanged(before, regular(path));
    return { text: parts.join("\n"), at };
  } finally { db.close(); }
}
