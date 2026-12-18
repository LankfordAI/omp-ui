import * as fs from "node:fs";
import * as path from "node:path";
import * as zlib from "node:zlib";
import { isLineageDirName } from "./paths";
import { parseSessionPrefix, readSessionHead } from "./session-file";

export type SessionLocation =
  | { where: "active" | "archived"; filePath: string }
  | { where: "missing" };

function sessionIdFromFileName(name: string): string | null {
  if (name === "") return null;
  const slash = Math.max(name.lastIndexOf("/"), name.lastIndexOf("\\"));
  let base = slash >= 0 ? name.slice(slash + 1) : name;
  if (base === "") return null;
  if (base.endsWith(".gz")) base = base.slice(0, -3);
  if (base.endsWith(".jsonl")) base = base.slice(0, -6);
  const underscore = base.lastIndexOf("_");
  if (underscore === -1) return null;
  const id = base.slice(underscore + 1);
  return id === "" ? null : id;
}

function parentSessionId(parentSession: string | undefined): string | null {
  if (!parentSession) return null;
  return sessionIdFromFileName(parentSession);
}

/** The session filename's timestamp prefix (before the first underscore), or its basename. */
export function sessionFileStamp(filePath: string): string {
  const name = path.basename(filePath);
  const underscore = name.indexOf("_");
  return underscore === -1 ? name : name.slice(0, underscore);
}

async function listActiveSessionEntries(dir: string): Promise<fs.Dirent[]> {
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries.filter(
    (entry) =>
      entry.isFile() && entry.name.endsWith(".jsonl") && !entry.name.includes(".jsonl."),
  );
}

interface ActiveGraphNode {
  filePath: string;
  fileName: string;
  parentId: string | null;
  children: Set<string>;
  mtimeMs: number;
  stamp: string;
}

async function buildActiveGraph(
  dir: string,
  entries?: readonly fs.Dirent[],
): Promise<Map<string, ActiveGraphNode>> {
  const matching = entries ?? (await listActiveSessionEntries(dir));
  const nodes = new Map<string, ActiveGraphNode>();
  const prepared = await Promise.all(
    matching.map(async (entry) => {
      const id = sessionIdFromFileName(entry.name);
      if (id === null) return null;
      const filePath = path.join(dir, entry.name);
      try {
        const [prefix, stat] = await Promise.all([
          readSessionHead(filePath),
          fs.promises.stat(filePath),
        ]);
        if (!stat.isFile()) return null;
        const head = parseSessionPrefix(prefix);
        return {
          id,
          filePath,
          fileName: entry.name,
          parentId: parentSessionId(head.parentSession),
          mtimeMs: stat.mtimeMs,
          stamp: sessionFileStamp(filePath),
        };
      } catch {
        // Unreadable or vanished between readdir and read — skip.
        return null;
      }
    }),
  );
  for (const node of prepared) {
    if (node === null) continue;
    nodes.set(node.id, {
      filePath: node.filePath,
      fileName: node.fileName,
      parentId: node.parentId,
      children: new Set(),
      mtimeMs: node.mtimeMs,
      stamp: node.stamp,
    });
  }
  for (const [id, node] of nodes) {
    if (node.parentId !== null && node.parentId !== id) {
      const parent = nodes.get(node.parentId);
      if (parent) parent.children.add(id);
    }
  }
  return nodes;
}

function chooseNewestLeaf(
  nodes: Map<string, ActiveGraphNode>,
  startIds: readonly string[],
): string | null {
  const visited = new Set<string>();
  const stack = [...startIds];
  let best: ActiveGraphNode | null = null;
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (visited.has(id)) continue;
    visited.add(id);
    const node = nodes.get(id);
    if (!node) continue;
    if (node.children.size === 0) {
      if (
        best === null ||
        node.stamp > best.stamp ||
        (node.stamp === best.stamp &&
          (node.mtimeMs > best.mtimeMs ||
            (node.mtimeMs === best.mtimeMs && node.fileName > best.fileName)))
      ) {
        best = node;
      }
      continue;
    }
    for (const child of node.children) stack.push(child);
  }
  return best?.filePath ?? null;
}

/** Follows the parentSession chain within one active lineage dir to its leaf. */
export async function findLineageLeaf(filePath: string): Promise<string | null> {
  if (!fs.existsSync(filePath)) return null;
  const dir = path.dirname(filePath);
  const entries = await listActiveSessionEntries(dir);
  if (entries.length <= 1) return filePath;
  const nodes = await buildActiveGraph(dir, entries);
  const startId = sessionIdFromFileName(path.basename(filePath));
  if (startId === null || !nodes.has(startId)) return filePath;
  return chooseNewestLeaf(nodes, [startId]) ?? filePath;
}

/**
 * Finds the active lineage leaf descended from `sessionId`, or the exact file
 * when it still exists. Parentless descendants (parent archived) are reached
 * through their header parentSession id.
 */
export async function findActiveLineageLeafForId(
  activeDir: string,
  sessionId: string,
): Promise<string | null> {
  const entries = await listActiveSessionEntries(activeDir);
  if (entries.length === 0) return null;
  const exact = entries.find((entry) => sessionIdFromFileName(entry.name) === sessionId);
  if (exact) {
    const exactPath = path.join(activeDir, exact.name);
    const nodes = await buildActiveGraph(activeDir, entries);
    const startId = sessionIdFromFileName(exact.name);
    if (startId !== null) {
      const leaf = chooseNewestLeaf(nodes, [startId]);
      if (leaf) return leaf;
    }
    return exactPath;
  }
  const nodes = await buildActiveGraph(activeDir, entries);
  const startIds: string[] = [];
  for (const [id, node] of nodes) {
    if (node.parentId === sessionId) startIds.push(id);
  }
  if (startIds.length === 0) return null;
  return chooseNewestLeaf(nodes, startIds);
}

/** `<timestamp>_<sessionId><suffix>` match, files only. */
async function findBySessionId(
  dir: string,
  sessionId: string,
  suffix: string,
): Promise<string | null> {
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  const needle = `_${sessionId}${suffix}`;
  const hit = entries.find((e) => e.isFile() && e.name.endsWith(needle));
  return hit ? path.join(dir, hit.name) : null;
}

/** Newest session file in a dir by mtime; null when the dir is missing/empty. */
export async function findNewestSessionFile(
  dir: string,
  suffix = ".jsonl",
): Promise<string | null> {
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  let newest: { filePath: string; mtimeMs: number } | null = null;
  for (const entry of entries) {
    // Skips *.bak orphans, the .draft-only-session marker, and artifact dirs.
    if (!entry.isFile() || !entry.name.endsWith(suffix) || entry.name.includes(`${suffix}.`))
      continue;
    const filePath = path.join(dir, entry.name);
    try {
      const { mtimeMs } = await fs.promises.stat(filePath);
      if (!newest || mtimeMs > newest.mtimeMs) newest = { filePath, mtimeMs };
    } catch {
      // vanished between readdir and stat — skip
    }
  }
  return newest?.filePath ?? null;
}

/**
 * Re-resolves a session's file on every call (omp gc relocates and gzips cold
 * sessions — cached absolute paths dangle; ADR-0003). Order: active lineage
 * leaf for the id (parentSession chain, not mtime) → exact archived → newest
 * active (stale/absent id adopts that file's header id) → newest archived →
 * missing.
 */
export async function resolveSessionLocation(
  sessionsRoot: string,
  archiveRoot: string,
  lineageDir: string,
  sessionId: string | null,
): Promise<SessionLocation> {
  const activeDir = path.join(sessionsRoot, lineageDir);
  const archivedDir = path.join(archiveRoot, lineageDir);
  if (sessionId) {
    const activeLeaf = await findActiveLineageLeafForId(activeDir, sessionId);
    if (activeLeaf) return { where: "active", filePath: activeLeaf };
    const archived = await findBySessionId(archivedDir, sessionId, ".jsonl.gz");
    if (archived) return { where: "archived", filePath: archived };
  }
  const newestActive = await findNewestSessionFile(activeDir);
  if (newestActive) return { where: "active", filePath: newestActive };
  const newestArchived = await findNewestSessionFile(archivedDir, ".jsonl.gz");
  if (newestArchived) return { where: "archived", filePath: newestArchived };
  return { where: "missing" };
}

/**
 * Gunzips an archived session back into the active lineage dir (the single
 * unarchive rule from omp's gc-cli.ts): restore the .jsonl, delete the .gz,
 * and move the extension-less artifacts dir back when present. Errors throw —
 * the caller surfaces them and leaves the record archived.
 */
export async function unarchiveSession(
  sessionsRoot: string,
  archiveRoot: string,
  lineageDir: string,
  sessionId: string,
): Promise<string> {
  const archivedDir = path.join(archiveRoot, lineageDir);
  const gz = await findBySessionId(archivedDir, sessionId, ".jsonl.gz");
  if (!gz) throw new Error(`archived session ${sessionId} not found in ${archivedDir}`);

  const name = path.basename(gz, ".jsonl.gz"); // <timestamp>_<id>
  const activeDir = path.join(sessionsRoot, lineageDir);
  await fs.promises.mkdir(activeDir, { recursive: true });

  let raw: Buffer;
  try {
    raw = zlib.gunzipSync(await fs.promises.readFile(gz));
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`corrupt gzip archive ${gz}: ${detail}`, { cause: err });
  }
  const restored = path.join(activeDir, `${name}.jsonl`);
  await fs.promises.writeFile(restored, raw);
  await fs.promises.unlink(gz);

  const archivedArtifacts = path.join(archivedDir, name);
  if (fs.existsSync(archivedArtifacts)) {
    await fs.promises.rename(archivedArtifacts, path.join(activeDir, name));
  }
  return restored;
}

/**
 * Irreversibly deletes a lineage's files from both roots: the `.jsonl`s, their
 * sibling artifacts dirs, and the archived `.gz`s. One record owns one lineage
 * dir (ADR-0003), so the dir *is* the delete unit — no per-file surgery.
 *
 * The name is validated first. It comes from the registry, a hand-editable JSON
 * file, and it feeds a recursive delete: a value containing a separator or `..`
 * would escape the roots. Rejected names throw rather than deleting anything.
 * Returns the dirs that actually existed and are now gone.
 */
export async function deleteSessionFiles(
  sessionsRoot: string,
  archiveRoot: string,
  lineageDir: string,
): Promise<string[]> {
  if (!isLineageDirName(lineageDir)) {
    throw new Error(`refusing to delete non-lineage dir name ${JSON.stringify(lineageDir)}`);
  }
  const removed: string[] = [];
  for (const root of [sessionsRoot, archiveRoot]) {
    const dir = path.join(root, lineageDir);
    // The name is separator-free, so this holds unless the check above lied.
    if (path.dirname(dir) !== root) throw new Error(`refusing to delete outside ${root}: ${dir}`);
    if (!fs.existsSync(dir)) continue;
    await fs.promises.rm(dir, { recursive: true, force: true });
    removed.push(dir);
  }
  return removed;
}
