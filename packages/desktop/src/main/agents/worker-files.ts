import { createHash, randomUUID } from "node:crypto";
import {
  closeSync, constants, fchmodSync, fstatSync, linkSync, lstatSync, openSync, readSync,
  realpathSync, renameSync, unlinkSync, writeFileSync, type BigIntStats,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { WorkerIntent } from "@omp-ui/core/agents/tools";

/** Host grants only. Worker provisioning verifies these against the pinned Git
 * tree (regular blob or explicitly absent) before handing off its private root.
 * Neither reads nor writes consult working-tree Git config, hooks or filters. */
export interface WorkerFileGrant { id: string; path: string; create?: boolean }
type Edit = Extract<WorkerIntent, { kind: "editTrackedText" }>;
type Entry = { path: string; parent: BigIntStats; file: BigIntStats | null };
const limit = 32_768;

function requireSafe(ok: unknown): asserts ok {
  if (!ok) throw new Error("Unsafe or stale worker file");
}

export function allowedPath(path: string): boolean {
  // No hidden components (including Git control files and .husky), aliases,
  // alternate streams, hooks, credential stores or ambiguous path spellings.
  return path.length <= 4096 && path.split("/").every(part =>
    /^[\w@-][\w@. +()-]{0,254}$/.test(part) && !/[. ]$/.test(part) &&
    !/^(?:hooks|githooks|husky|con|prn|aux|nul|com\d|lpt\d|id_rsa|id_ed25519|id_ecdsa|id_dsa|netrc)(?:\.|$)/i.test(part) &&
    !/(?:^|[._-])(?:credentials?|secrets?|service[-_]?account|auth)(?:[._-]|$)/i.test(part) &&
    !/\.(?:pem|key|p12|pfx|jks|keystore|env)$/i.test(part));
}

function textOnly(text: string): void {
  requireSafe(typeof text === "string" && Buffer.byteLength(text) <= limit &&
    // eslint-disable-next-line no-control-regex
    !/[\p{Cs}\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(text));
  // Defense in depth on top of the explicit source allowlist. Never stage the
  // rest of the checkout, even if Git happens to track it.
  requireSafe(!/-----BEGIN [\w ]*PRIVATE KEY-----|\b(?:AKIA[A-Z0-9]{16}|gh[pousr]_\w{20,}|github_pat_\w{20,}|sk-[\w-]{16,})/i.test(text));
  requireSafe(!/:\/\/[^\s/@]+:[^\s/@]+@|\bBearer\s+[\w.-]{8,}/i.test(text));
  requireSafe(!/(?:password|passwd|token|secret|api[_-]?key)["']?\s*[:=]\s*["']?[^\s"']{4,}/i.test(text));
}

function same(a: BigIntStats, b: BigIntStats): boolean {
  return a.dev === b.dev && a.ino === b.ino;
}

function unchanged(a: BigIntStats | null, b: BigIntStats | null): void {
  if (!a || !b) return requireSafe(a === b);
  requireSafe(same(a, b) && b.isFile() && b.nlink === 1n && a.ctimeNs === b.ctimeNs && a.size === b.size);
}

function inspect(path: string): BigIntStats | null {
  const s = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!s) return null;
  requireSafe(s.isFile() && s.nlink === 1n && s.size <= BigInt(limit) && (s.mode & 0o7000n) === 0n);
  return s;
}

function read(path: string, file: BigIntStats): string {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    unchanged(file, fstatSync(fd, { bigint: true }));
    const bytes = Buffer.allocUnsafe(Number(file.size));
    let offset = 0;
    while (offset < bytes.length) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, offset);
      requireSafe(count > 0);
      offset += count;
    }
    unchanged(file, fstatSync(fd, { bigint: true }));
    unchanged(file, inspect(path));
    // Preserve the BOM: the expected hash is over exact file bytes.
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    textOnly(text);
    return text;
  } finally { closeSync(fd); }
}

function hash(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** Keep the parent descriptor open throughout each operation. An ancestor
 * swap cannot redirect the publish through a different directory. */
function withParent<T>(root: string, identity: BigIntStats, path: string,
  use: (target: string, parent: BigIntStats, verify: () => void) => T): T {
  const flags = constants.O_DIRECTORY | constants.O_RDONLY | constants.O_NOFOLLOW;
  let fd = openSync(root, flags);
  try {
    requireSafe(same(identity, fstatSync(fd, { bigint: true })));
    const parts = path.split("/");
    for (const part of parts.slice(0, -1)) {
      const next = openSync(`/proc/self/fd/${fd}/${part}`, flags);
      closeSync(fd);
      fd = next;
    }
    const dir = `/proc/self/fd/${fd}`;
    const parent = fstatSync(fd, { bigint: true });
    const verify = () => requireSafe(parent.dev === identity.dev && realpathSync.native(dir) === join(root, dirname(path)));
    verify();
    return use(join(dir, basename(path)), parent, verify);
  } finally { closeSync(fd); }
}

export class WorkerFiles {
  readonly hashes: Record<string, string | null> = Object.create(null);
  private readonly entries = new Map<string, Entry>();
  private readonly identity: BigIntStats;

  constructor(private readonly root: string, grants: readonly WorkerFileGrant[]) {
    this.identity = lstatSync(root, { bigint: true });
    requireSafe(this.identity.isDirectory() && root !== "/" && root === resolve(root) && realpathSync.native(root) === root);
    // Node has no portable openat family or reliable Windows reparse test.
    requireSafe(grants.length <= 128 && (!grants.length || process.platform === "linux"));
    const paths = new Set<string>();
    for (const { id, path, create = false } of grants) {
      requireSafe(/^[\w-]{1,128}$/.test(id) && !this.entries.has(id) && allowedPath(path) && !paths.has(path));
      paths.add(path);
      withParent(root, this.identity, path, (target, parent, verify) => {
        const file = inspect(target);
        requireSafe(create === (file === null));
        this.hashes[id] = file ? hash(read(target, file)) : null;
        verify();
        this.entries.set(id, { path, parent, file });
      });
    }
  }

  private access<T>(id: string, use: (entry: Entry, target: string, text: string | null, verify: () => void) => T): T {
    const entry = this.entries.get(id);
    requireSafe(entry);
    return withParent(this.root, this.identity, entry.path, (target, parent, verify) => {
      requireSafe(same(entry.parent, parent));
      unchanged(entry.file, inspect(target));
      const text = entry.file ? read(target, entry.file) : null;
      requireSafe(this.hashes[id] === (text === null ? null : hash(text)));
      verify();
      return use(entry, target, text, verify);
    });
  }

  lookup(id: string): string {
    return this.access(id, (_entry, _target, text) => {
      requireSafe(text !== null);
      return text;
    });
  }

  *snapshot(): Iterable<{ path: string; text: string }> {
    for (const [id, entry] of this.entries) {
      const text = this.access(id, (_entry, _target, value) => value);
      if (text !== null) yield { path: entry.path, text };
    }
  }

  edit({ fileGrantId: id, expectedHash, text }: Edit): string {
    requireSafe(expectedHash === this.hashes[id]);
    textOnly(text);
    return this.access(id, (entry, target, _old, verify) => {
      // Never truncate the checked inode. Stage privately, recheck immediately
      // before publish and install creates with exclusive no-clobber semantics.
      const tmp = join(dirname(target), `.worker-${randomUUID()}`);
      const fd = openSync(tmp, constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW | constants.O_WRONLY, 0o600);
      let moved = false;
      try {
        writeFileSync(fd, text);
        if (entry.file) fchmodSync(fd, Number(entry.file.mode & 0o777n));
        unchanged(fstatSync(fd, { bigint: true }), inspect(tmp));
        verify();
        unchanged(entry.file, inspect(target));
        if (entry.file) {
          renameSync(tmp, target);
          moved = true;
        } else {
          linkSync(tmp, target);
          unlinkSync(tmp);
          moved = true;
        }
        verify();
        const installed = fstatSync(fd, { bigint: true });
        unchanged(installed, inspect(target));
        entry.file = installed;
        return this.hashes[id] = hash(text);
      } finally {
        closeSync(fd);
        if (!moved) unlinkSync(tmp);
      }
    });
  }
}
