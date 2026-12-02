import * as fs from "node:fs";
import * as path from "node:path";
import { git } from "./git";
import type { ProjectFileReadResult, ProjectFileWriteResult } from "./types";
import { MAX_CHECK_PROJECT_FILES } from "./project-files-limit";
export { MAX_CHECK_PROJECT_FILES } from "./project-files-limit";

/** Maximum file size the built-in Editor pane reads or writes (2 MiB). */
export const MAX_EDITOR_FILE_BYTES = 2 * 1024 * 1024;

function isConfinedWithin(rootReal: string, targetReal: string): boolean {
  const rel = path.relative(rootReal, targetReal);
  return (
    rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))
  );
}

function toPosix(p: string): string {
  return p.split(path.sep).join("/");
}

/** True when any relative path segment is `.git` (guards git metadata against edits). */
function touchesGitDir(relPosix: string): boolean {
  return relPosix.split("/").some((segment) => segment === ".git");
}

interface ResolvedRoots {
  projectReal: string;
  allowedRoot: string;
}

async function resolveAllowedRoots(projectCwd: string): Promise<ResolvedRoots | null> {
  let projectReal: string;
  try {
    // Native realpath expands Windows 8.3 short names (e.g. RUNNER~1) so it
    // agrees with `git rev-parse --show-toplevel` (#773).
    projectReal = fs.realpathSync.native(projectCwd);
  } catch {
    return null;
  }

  let allowedRoot = projectReal;
  try {
    const gitRoot = (await git(projectReal, ["rev-parse", "--show-toplevel"])).trim();
    if (gitRoot) {
      const gitReal = fs.realpathSync.native(gitRoot);
      if (isConfinedWithin(gitReal, projectReal)) allowedRoot = gitReal;
    }
  } catch {
    // Not a git repo — confine strictly to projectCwd.
  }

  return { projectReal, allowedRoot };
}

type ConfinedTarget =
  | { ok: true; absPath: string; displayPath: string; relToAllowed: string }
  | { ok: false; reason: "outside" | "not-found" };

function resolveConfinedTargetWithRoots(
  roots: ResolvedRoots,
  filePath: string,
): ConfinedTarget {
  if (!filePath || filePath.includes("\0")) return { ok: false, reason: "outside" };
  const { projectReal, allowedRoot } = roots;
  const candidates = path.isAbsolute(filePath)
    ? [filePath]
    : allowedRoot === projectReal
      ? [path.resolve(projectReal, filePath)]
      : [path.resolve(projectReal, filePath), path.resolve(allowedRoot, filePath)];

  let sawExistingOutside = false;
  for (const candidate of candidates) {
    try {
      const resolved = fs.realpathSync.native(candidate);
      if (isConfinedWithin(allowedRoot, resolved)) {
        const displayPath = isConfinedWithin(projectReal, resolved)
          ? toPosix(path.relative(projectReal, resolved))
          : toPosix(path.relative(allowedRoot, resolved));
        const relToAllowed = toPosix(path.relative(allowedRoot, resolved));
        return { ok: true, absPath: resolved, displayPath, relToAllowed };
      }
      sawExistingOutside = true;
    } catch {
      // Candidate does not exist — check whether lexical path escapes allowedRoot.
      const normalized = path.resolve(candidate);
      if (!isConfinedWithin(allowedRoot, normalized)) {
        sawExistingOutside = true;
      }
    }
  }

  return { ok: false, reason: sawExistingOutside ? "outside" : "not-found" };
}

async function resolveConfinedTarget(
  projectCwd: string,
  filePath: string,
): Promise<ConfinedTarget> {
  if (!filePath || filePath.includes("\0")) return { ok: false, reason: "outside" };
  const roots = await resolveAllowedRoots(projectCwd);
  if (roots === null) return { ok: false, reason: "not-found" };
  return resolveConfinedTargetWithRoots(roots, filePath);
}

/**
 * Returns the deduplicated subset of `filePaths` (preserving input strings)
 * that resolve to existing regular files confined to `projectCwd` (or its
 * enclosing git repo root). Caps inspection at `MAX_CHECK_PROJECT_FILES`
 * unique entries per call.
 */
export async function checkProjectFiles(
  projectCwd: string,
  filePaths: readonly string[],
): Promise<string[]> {
  if (filePaths.length === 0) return [];
  const roots = await resolveAllowedRoots(projectCwd);
  if (roots === null) return [];

  const seen = new Set<string>();
  const existing: string[] = [];
  for (const raw of filePaths) {
    if (!raw || raw.length > 512 || seen.has(raw)) continue;
    seen.add(raw);
    if (seen.size > MAX_CHECK_PROJECT_FILES) break;

    const target = resolveConfinedTargetWithRoots(roots, raw);
    if (!target.ok) continue;
    try {
      if (fs.statSync(target.absPath).isFile()) existing.push(raw);
    } catch {
      // ENOENT / EACCES: treat as non-existing.
    }
  }
  return existing;
}

/**
 * Reads a UTF-8 text file confined to `projectCwd` (or its enclosing git repo
 * root) for the built-in Editor pane (#1437). Symlink escapes, missing files,
 * directories, binary files, and files exceeding `MAX_EDITOR_FILE_BYTES` return
 * structured refusal results rather than throwing.
 */
export async function readProjectFile(
  projectCwd: string,
  filePath: string,
): Promise<ProjectFileReadResult> {
  const target = await resolveConfinedTarget(projectCwd, filePath);
  if (!target.ok) return { ok: false, reason: target.reason };

  try {
    const stat = fs.statSync(target.absPath);
    if (!stat.isFile()) return { ok: false, reason: "not-file" };
    if (stat.size > MAX_EDITOR_FILE_BYTES) {
      return { ok: false, reason: "too-large", size: stat.size, maxBytes: MAX_EDITOR_FILE_BYTES };
    }
    const buf = fs.readFileSync(target.absPath);
    if (buf.includes(0)) return { ok: false, reason: "binary", size: stat.size };
    return {
      ok: true,
      path: target.displayPath,
      absPath: target.absPath,
      content: buf.toString("utf8"),
      mtimeMs: stat.mtimeMs,
      size: stat.size,
    };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { ok: false, reason: "not-found" };
    return { ok: false, reason: "read-error", message: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Writes UTF-8 content back to an existing regular file confined to
 * `projectCwd` (or its enclosing git repo root) for the built-in Editor pane
 * (#1437). Refuses writes outside the root, symlink escapes, `.git` internals,
 * oversized payloads, and optimistic `expectedMtimeMs` conflicts when the file
 * changed on disk since it was loaded.
 */
export async function writeProjectFile(
  projectCwd: string,
  filePath: string,
  content: string,
  expectedMtimeMs?: number | null,
): Promise<ProjectFileWriteResult> {
  const byteLength = Buffer.byteLength(content, "utf8");
  if (byteLength > MAX_EDITOR_FILE_BYTES) {
    return { ok: false, reason: "too-large", maxBytes: MAX_EDITOR_FILE_BYTES };
  }

  const target = await resolveConfinedTarget(projectCwd, filePath);
  if (!target.ok) return { ok: false, reason: target.reason };
  if (touchesGitDir(target.relToAllowed)) return { ok: false, reason: "outside" };

  try {
    const stat = fs.statSync(target.absPath);
    if (!stat.isFile()) return { ok: false, reason: "not-file" };
    if (
      expectedMtimeMs !== undefined &&
      expectedMtimeMs !== null &&
      Math.abs(stat.mtimeMs - expectedMtimeMs) > 1
    ) {
      return { ok: false, reason: "conflict", mtimeMs: stat.mtimeMs };
    }
    fs.writeFileSync(target.absPath, content, "utf8");
    const after = fs.statSync(target.absPath);
    return { ok: true, mtimeMs: after.mtimeMs, size: after.size };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { ok: false, reason: "not-found" };
    return { ok: false, reason: "write-error", message: err instanceof Error ? err.message : String(err) };
  }
}
