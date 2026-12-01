import * as fs from "node:fs";
import * as path from "node:path";
import { writeTextAtomic } from "./atomic-write";
import {
  SWARM_ID_PATTERN,
  SWARM_LIMITS,
  parseSwarmActivityEntry,
  parseSwarmMeta,
  parseSwarmPost,
  type SwarmActivityEntry,
  type SwarmMeta,
  type SwarmPost,
  type SwarmPostsPage,
} from "./swarm";

/** Root directory for swarm persistence: `<dirname(registryFile)>/swarms`. */
export function swarmsRootDir(registryFile: string): string {
  return path.join(path.dirname(registryFile), "swarms");
}

function assertSafeSwarmId(swarmId: string): void {
  if (!SWARM_ID_PATTERN.test(swarmId)) {
    throw new Error(`invalid swarmId: ${swarmId}`);
  }
}

export interface SwarmPostsQuery {
  /** Return posts with seq > afterSeq (chronological forward pagination). */
  afterSeq?: number;
  /** Return posts with seq < beforeSeq (reverse load-older pagination). */
  beforeSeq?: number;
  /** Alias for afterSeq used by omp-ui_swarm_read. */
  sinceSeq?: number;
  /** Optional handle filter (normalized lowercase without '@'). */
  from?: string;
  /** Optional target filter (normalized lowercase without '@'). */
  to?: string;
  /** Max posts to return (default 30, clamped to 1..100). */
  limit?: number;
}

/**
 * Durable per-swarm storage under `<rootDir>/<swarmId>/`:
 * - `meta.json`: atomically written roster, cursors, and circuit-breaker state
 * - `posts.jsonl`: strictly append-only NDJSON (tolerates a trailing truncated line on crash recovery)
 */
export class SwarmStore {
  constructor(private readonly rootDir: string) {}

  get dir(): string {
    return this.rootDir;
  }

  swarmDir(swarmId: string): string {
    assertSafeSwarmId(swarmId);
    return path.join(this.rootDir, swarmId);
  }

  metaPath(swarmId: string): string {
    return path.join(this.swarmDir(swarmId), "meta.json");
  }

  postsPath(swarmId: string): string {
    return path.join(this.swarmDir(swarmId), "posts.jsonl");
  }

  activityPath(swarmId: string): string {
    return path.join(this.swarmDir(swarmId), "activity.jsonl");
  }

  listSwarmIds(): string[] {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(this.rootDir, { withFileTypes: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw err;
    }
    return entries
      .filter((e) => e.isDirectory() && SWARM_ID_PATTERN.test(e.name))
      .map((e) => e.name)
      .sort();
  }

  readMeta(swarmId: string): SwarmMeta | null {
    try {
      const raw = fs.readFileSync(this.metaPath(swarmId), "utf8");
      return parseSwarmMeta(JSON.parse(raw));
    } catch {
      return null;
    }
  }

  writeMeta(meta: SwarmMeta): void {
    assertSafeSwarmId(meta.swarmId);
    const dir = this.swarmDir(meta.swarmId);
    fs.mkdirSync(dir, { recursive: true });
    writeTextAtomic(this.metaPath(meta.swarmId), `${JSON.stringify(meta, null, 2)}\n`);
  }

  appendPost(swarmId: string, post: SwarmPost): void {
    assertSafeSwarmId(swarmId);
    const dir = this.swarmDir(swarmId);
    fs.mkdirSync(dir, { recursive: true });
    const line = `${JSON.stringify(post)}\n`;
    fs.appendFileSync(this.postsPath(swarmId), line, "utf8");
  }

  /**
   * Read every valid post from `posts.jsonl`. Tolerates a trailing truncated
   * line left by an abrupt power loss without modifying the file.
   */
  readPosts(swarmId: string): SwarmPost[] {
    let raw: string;
    try {
      raw = fs.readFileSync(this.postsPath(swarmId), "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw err;
    }
    const posts: SwarmPost[] = [];
    const lines = raw.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (line.length === 0) continue;
      try {
        const parsed = parseSwarmPost(JSON.parse(line));
        if (parsed) posts.push(parsed);
      } catch {
        // Tolerate trailing truncated line on power-loss crash; ignore corrupted line.
        if (i === lines.length - 1 || (i === lines.length - 2 && lines[lines.length - 1].trim() === "")) {
          break;
        }
      }
    }
    return posts;
  }

  appendActivity(swarmId: string, entry: SwarmActivityEntry): void {
    assertSafeSwarmId(swarmId);
    const dir = this.swarmDir(swarmId);
    fs.mkdirSync(dir, { recursive: true });
    const filePath = this.activityPath(swarmId);
    let prefix = "";
    try {
      const fd = fs.openSync(filePath, "r");
      try {
        const stat = fs.fstatSync(fd);
        if (stat.size > 0) {
          const lastByte = Buffer.allocUnsafe(1);
          fs.readSync(fd, lastByte, 0, 1, stat.size - 1);
          if (lastByte[0] !== 0x0a) prefix = "\n";
        }
      } finally {
        fs.closeSync(fd);
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }
    fs.appendFileSync(filePath, `${prefix}${JSON.stringify(entry)}\n`, "utf8");
  }

  /**
   * Read every valid activity entry from `activity.jsonl`. Tolerates a trailing
   * truncated line left by an abrupt power loss without modifying the file.
   */
  readActivity(swarmId: string): SwarmActivityEntry[] {
    let raw: string;
    try {
      raw = fs.readFileSync(this.activityPath(swarmId), "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw err;
    }
    const entries: SwarmActivityEntry[] = [];
    const lines = raw.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (line.length === 0) continue;
      try {
        const parsed = parseSwarmActivityEntry(JSON.parse(line));
        if (parsed) entries.push(parsed);
      } catch {
        if (i === lines.length - 1 || (i === lines.length - 2 && lines[lines.length - 1].trim() === "")) {
          break;
        }
      }
    }
    return entries;
  }

  readPostsPage(swarmId: string, query: SwarmPostsQuery = {}): SwarmPostsPage {
    const all = this.readPosts(swarmId);
    const headSeq = all.length > 0 ? all[all.length - 1].seq : 0;
    const rawLimit = query.limit ?? SWARM_LIMITS.defaultReadLimit;
    const limit = Math.max(1, Math.min(SWARM_LIMITS.maxReadLimit, Math.floor(rawLimit)));

    const after = query.afterSeq ?? query.sinceSeq;
    const fromFilter = query.from ? query.from.trim().replace(/^@+/, "").toLowerCase() : null;
    const toFilter = query.to ? query.to.trim().replace(/^@+/, "").toLowerCase() : null;

    let filtered = all;
    if (fromFilter) {
      filtered = filtered.filter((p) => p.fromHandle.toLowerCase() === fromFilter);
    }
    if (toFilter) {
      filtered = filtered.filter((p) =>
        p.to.some((t) => t.toLowerCase() === toFilter || t.toLowerCase() === `group:${toFilter}`),
      );
    }
    if (typeof after === "number" && Number.isFinite(after) && after > 0) {
      filtered = filtered.filter((p) => p.seq > after);
      const hasMore = filtered.length > limit;
      const posts = hasMore ? filtered.slice(0, limit) : filtered;
      return { posts, hasMore, headSeq };
    }
    if (typeof query.beforeSeq === "number" && Number.isFinite(query.beforeSeq) && query.beforeSeq > 0) {
      filtered = filtered.filter((p) => p.seq < query.beforeSeq!);
      const hasMore = filtered.length > limit;
      const posts = hasMore ? filtered.slice(filtered.length - limit) : filtered;
      return { posts, hasMore, headSeq };
    }
    // Default: newest `limit` posts in ascending seq order
    const hasMore = filtered.length > limit;
    const posts = hasMore ? filtered.slice(filtered.length - limit) : filtered;
    return { posts, hasMore, headSeq };
  }

  deleteSwarm(swarmId: string): void {
    assertSafeSwarmId(swarmId);
    fs.rmSync(this.swarmDir(swarmId), { recursive: true, force: true });
  }

  /**
   * Remove swarm directories whose coordinator tab no longer exists in the
   * registry (or whose metadata is unreadable). Returns pruned swarmIds.
   */
  pruneOrphanedSwarms(validCoordinatorTabIds: ReadonlySet<string>): string[] {
    const pruned: string[] = [];
    for (const swarmId of this.listSwarmIds()) {
      const meta = this.readMeta(swarmId);
      if (!meta || !validCoordinatorTabIds.has(meta.coordinatorTabId)) {
        this.deleteSwarm(swarmId);
        pruned.push(swarmId);
      }
    }
    return pruned;
  }
}
