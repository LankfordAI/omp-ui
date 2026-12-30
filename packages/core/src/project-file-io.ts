import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { expandHomePath } from "./dir-browse";
import { git } from "./git";
import {
  confirmMediaHeader,
  isMediaPreviewKind,
  PREVIEW_CAPS,
  previewKindForPath,
} from "./file-preview";
import type {
  EvalMediaReadResult,
  ProjectFileBytesResult,
  ProjectFileReadResult,
  ProjectFileWriteResult,
} from "./types";
import { MAX_CHECK_PROJECT_FILES } from "./project-files-limit";
export { MAX_CHECK_PROJECT_FILES } from "./project-files-limit";

/** Maximum file size the built-in Editor pane reads or writes (2 MiB). */
export const MAX_EDITOR_FILE_BYTES = 2 * 1024 * 1024;

export interface ProjectFileIoOptions {
  /** Allow accessing existing regular files outside projectCwd / enclosing git root. Default false. */
  allowOutside?: boolean;
  /**
   * Confine strictly to `projectCwd` (never widen to an enclosing parent git repo root),
   * force `allowOutside = false`, and return `"outside"` uniformly for any external
   * absolute path to avoid existence oracles. Used for guest Native Multiplayer reads.
   */
  strictRoot?: boolean;
}

export interface ProjectFileBytesOptions extends ProjectFileIoOptions {
  /** Roots refused for preview reads, mirroring write's forbiddenWriteRoots. */
  forbiddenRoots?: readonly string[];
}

export interface ProjectFileWriteOptions extends ProjectFileIoOptions {
  /** Directory roots that writeProjectFile refuses to modify (see owned-workspace carve-out). */
  forbiddenWriteRoots?: readonly string[];
  /**
   * Required when writing an outside-project file: the exact canonical realpath
   * that the user explicitly unlocked for this buffer. When absent/null, writes
   * stay confined to allowedRoot even if allowOutside is true.
   */
  unlockedOutsideAbsPath?: string | null;
}

function isConfinedWithin(rootReal: string, targetReal: string): boolean {
  const rel = path.relative(rootReal, targetReal);
  return (
    rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))
  );
}

function hasGitSegmentRelative(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return false;
  return rel.split(/[\\/]/).some((seg) => seg.toLowerCase() === ".git");
}

function toPosix(p: string): string {
  return p.split(path.sep).join("/");
}

function isTildePath(p: string): boolean {
  return p === "~" || p.startsWith("~/") || p.startsWith("~\\");
}

function isGitSegment(segment: string): boolean {
  if (process.platform === "win32" || process.platform === "darwin") {
    return segment.toLowerCase() === ".git";
  }
  return segment === ".git";
}

/** True when any relative POSIX path segment is `.git` (guards git metadata against edits). */
function touchesGitDirRelative(relPosix: string): boolean {
  return relPosix.split("/").some(isGitSegment);
}

/** True when any native path segment in `absPath` is `.git`. */
function touchesGitDirAbsolute(absPath: string): boolean {
  const segments = process.platform === "win32" ? absPath.split(/[\\/]+/) : absPath.split(path.sep);
  return segments.some(isGitSegment);
}

function isBlockedByForbiddenRoots(
  targetReal: string,
  allowedRoot: string,
  outsideProject: boolean,
  roots?: readonly string[],
): boolean {
  if (!roots || roots.length === 0) return false;
  for (const root of roots) {
    if (!root) continue;
    let rootReal: string;
    try {
      rootReal = fs.realpathSync.native(root);
    } catch {
      rootReal = path.resolve(root);
    }
    if (!outsideProject && isConfinedWithin(rootReal, allowedRoot)) {
      // The session's own verified workspace (e.g. worktree, chat, or ephemeral Fleet
      // workspace) lives under this protected root; allow confined saves within it.
      continue;
    }
    if (isConfinedWithin(rootReal, targetReal)) {
      return true;
    }
  }
  return false;
}

interface ResolvedRoots {
  projectReal: string;
  allowedRoot: string;
}

async function resolveAllowedRoots(
  projectCwd: string,
  strictRoot = false,
): Promise<ResolvedRoots | null> {
  let projectReal: string;
  try {
    // Native realpath expands Windows 8.3 short names (e.g. RUNNER~1) so it
    // agrees with `git rev-parse --show-toplevel` (#773).
    projectReal = fs.realpathSync.native(projectCwd);
  } catch {
    return null;
  }

  let allowedRoot = projectReal;
  if (!strictRoot) {
    try {
      const gitRoot = (await git(projectReal, ["rev-parse", "--show-toplevel"])).trim();
      if (gitRoot) {
        const gitReal = fs.realpathSync.native(gitRoot);
        if (isConfinedWithin(gitReal, projectReal)) allowedRoot = gitReal;
      }
    } catch {
      // Not a git repo — confine strictly to projectCwd.
    }
  }

  return { projectReal, allowedRoot };
}

type ConfinedTarget =
  | {
      ok: true;
      absPath: string;
      displayPath: string;
      relToAllowed: string;
      allowedRoot: string;
      outsideProject: boolean;
    }
  | { ok: false; reason: "outside" | "not-found" };

function resolveConfinedTargetWithRoots(
  roots: ResolvedRoots,
  filePath: string,
  allowOutside = false,
  strictRoot = false,
): ConfinedTarget {
  if (!filePath || filePath.includes("\0")) return { ok: false, reason: "outside" };
  const effectiveAllowOutside = strictRoot ? false : allowOutside;
  if (!effectiveAllowOutside && isTildePath(filePath)) return { ok: false, reason: "outside" };

  const { projectReal, allowedRoot } = roots;
  if (strictRoot) {
    const normalized = path.isAbsolute(filePath)
      ? path.resolve(filePath)
      : path.resolve(projectReal, filePath);
    if (!isConfinedWithin(projectReal, normalized) || hasGitSegmentRelative(projectReal, normalized)) {
      return { ok: false, reason: "outside" };
    }
  }
  const effectivePath = effectiveAllowOutside ? expandHomePath(filePath) : filePath;
  const candidates = path.isAbsolute(effectivePath)
    ? [effectivePath]
    : allowedRoot === projectReal
      ? [path.resolve(projectReal, effectivePath)]
      : [path.resolve(projectReal, effectivePath), path.resolve(allowedRoot, effectivePath)];

  let sawExistingOutside = false;
  for (const candidate of candidates) {
    try {
      const resolved = fs.realpathSync.native(candidate);
      if (isConfinedWithin(allowedRoot, resolved)) {
        if (strictRoot && hasGitSegmentRelative(projectReal, resolved)) {
          return { ok: false, reason: "outside" };
        }
        const displayPath = isConfinedWithin(projectReal, resolved)
          ? toPosix(path.relative(projectReal, resolved))
          : toPosix(path.relative(allowedRoot, resolved));
        const relToAllowed = toPosix(path.relative(allowedRoot, resolved));
        return {
          ok: true,
          absPath: resolved,
          displayPath,
          relToAllowed,
          allowedRoot,
          outsideProject: false,
        };
      }
      if (effectiveAllowOutside) {
        return {
          ok: true,
          absPath: resolved,
          displayPath: toPosix(resolved),
          relToAllowed: "",
          allowedRoot,
          outsideProject: true,
        };
      }
      sawExistingOutside = true;
    } catch {
      if (!effectiveAllowOutside) {
        // Candidate does not exist — check whether lexical path escapes allowedRoot.
        const normalized = path.resolve(candidate);
        if (!isConfinedWithin(allowedRoot, normalized)) {
          sawExistingOutside = true;
        }
      }
    }
  }

  return { ok: false, reason: sawExistingOutside ? "outside" : "not-found" };
}

async function resolveConfinedTarget(
  projectCwd: string,
  filePath: string,
  allowOutside = false,
  strictRoot = false,
): Promise<ConfinedTarget> {
  if (!filePath || filePath.includes("\0")) return { ok: false, reason: "outside" };
  const roots = await resolveAllowedRoots(projectCwd, strictRoot);
  if (roots === null) return { ok: false, reason: "not-found" };
  return resolveConfinedTargetWithRoots(roots, filePath, allowOutside, strictRoot);
}

/**
 * Returns the deduplicated subset of `filePaths` (preserving input strings)
 * that resolve to existing regular files confined to `projectCwd` (or its
 * enclosing git repo root), or anywhere on disk when `opts.allowOutside` is true.
 * Caps inspection at `MAX_CHECK_PROJECT_FILES` unique entries per call.
 */
export async function checkProjectFiles(
  projectCwd: string,
  filePaths: readonly string[],
  opts?: ProjectFileIoOptions,
): Promise<string[]> {
  if (filePaths.length === 0) return [];
  const strictRoot = opts?.strictRoot === true;
  const roots = await resolveAllowedRoots(projectCwd, strictRoot);
  if (roots === null) return [];

  const allowOutside = strictRoot ? false : opts?.allowOutside === true;
  const seen = new Set<string>();
  const existing: string[] = [];
  for (const raw of filePaths) {
    if (!raw || raw.length > 512 || seen.has(raw)) continue;
    seen.add(raw);
    if (seen.size > MAX_CHECK_PROJECT_FILES) break;

    const target = resolveConfinedTargetWithRoots(roots, raw, allowOutside, strictRoot);
    if (!target.ok) continue;
    try {
      if (fs.statSync(target.absPath).isFile()) existing.push(raw);
    } catch {
      // ENOENT / EACCES: treat as non-existing.
    }
  }
  return existing;
}

function readFdUpTo(fd: number, stat: fs.Stats, limit: number): { buf: Buffer; total: number } {
  let buf: Buffer;
  let total = 0;
  if (stat.size > 0) {
    const firstCap = Math.min(stat.size + 1, limit);
    const first = Buffer.allocUnsafe(firstCap);
    let eof = false;
    while (total < firstCap) {
      const n = fs.readSync(fd, first, total, firstCap - total, null);
      if (n === 0) {
        eof = true;
        break;
      }
      total += n;
    }
    if (eof || total >= limit) {
      buf = first.subarray(0, total);
    } else {
      const chunks: Buffer[] = [first];
      while (total < limit) {
        const want = Math.min(64 * 1024, limit - total);
        const chunk = Buffer.allocUnsafe(want);
        const n = fs.readSync(fd, chunk, 0, want, null);
        if (n === 0) break;
        chunks.push(n === want ? chunk : chunk.subarray(0, n));
        total += n;
      }
      buf = Buffer.concat(chunks, total);
    }
  } else {
    const chunks: Buffer[] = [];
    while (total < limit) {
      const want = Math.min(total === 0 ? 4096 : 64 * 1024, limit - total);
      const chunk = Buffer.allocUnsafe(want);
      const n = fs.readSync(fd, chunk, 0, want, null);
      if (n === 0) break;
      chunks.push(n === want ? chunk : chunk.subarray(0, n));
      total += n;
    }
    buf =
      chunks.length === 0
        ? Buffer.alloc(0)
        : chunks.length === 1
          ? chunks[0]
          : Buffer.concat(chunks, total);
  }
  return { buf, total };
}

/**
 * Reads a UTF-8 text file confined to `projectCwd` (or its enclosing git repo
 * root) for the built-in Editor pane (#1437), or an existing regular text file
 * outside the project root when `opts.allowOutside` is true (#1693). Symlink
 * escapes, missing files, directories, binary files, and files exceeding
 * `MAX_EDITOR_FILE_BYTES` return structured refusal results rather than throwing.
 */
export async function readProjectFile(
  projectCwd: string,
  filePath: string,
  opts?: ProjectFileIoOptions,
): Promise<ProjectFileReadResult> {
  const strictRoot = opts?.strictRoot === true;
  const target = await resolveConfinedTarget(
    projectCwd,
    filePath,
    strictRoot ? false : opts?.allowOutside === true,
    strictRoot,
  );
  if (!target.ok) return { ok: false, reason: target.reason };

  let fd: number | undefined;
  try {
    fd = fs.openSync(
      target.absPath,
      fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0),
    );
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) return { ok: false, reason: "not-file" };
    if (stat.size > MAX_EDITOR_FILE_BYTES) {
      return { ok: false, reason: "too-large", size: stat.size, maxBytes: MAX_EDITOR_FILE_BYTES };
    }

    const { buf, total } = readFdUpTo(fd, stat, MAX_EDITOR_FILE_BYTES + 1);

    if (total > MAX_EDITOR_FILE_BYTES) {
      return {
        ok: false,
        reason: "too-large",
        size: Math.max(stat.size, total),
        maxBytes: MAX_EDITOR_FILE_BYTES,
      };
    }
    if (buf.includes(0)) return { ok: false, reason: "binary", size: total };
    return {
      ok: true,
      path: target.displayPath,
      absPath: target.absPath,
      outsideProject: target.outsideProject,
      content: buf.toString("utf8"),
      mtimeMs: stat.mtimeMs,
      size: total,
    };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { ok: false, reason: "not-found" };
    if (code === "ELOOP") return { ok: false, reason: "outside" };
    if (code === "EISDIR") return { ok: false, reason: "not-file" };
    return { ok: false, reason: "read-error", message: err instanceof Error ? err.message : String(err) };
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close errors
      }
    }
  }
}

const MAX_MESH_FILE_BYTES = 16 * 1024 * 1024;
const MESH_MIME_BY_EXT: Readonly<Record<string, string>> = {
  glb: "model/gltf-binary",
  obj: "model/obj",
  stl: "model/stl",
};

function resolveOmpMediaRoot(reportedAbs: string, tempRoot: string): string | null {
  let tmpReal: string;
  try {
    tmpReal = fs.realpathSync(tempRoot);
  } catch {
    return null;
  }
  const ompMediaDir = path.join(tmpReal, "omp-media");
  let ompMediaStat: fs.Stats;
  try {
    ompMediaStat = fs.lstatSync(ompMediaDir);
  } catch {
    return null;
  }
  if (!ompMediaStat.isDirectory() || ompMediaStat.isSymbolicLink()) return null;
  // Support symlinked OS temp roots (e.g. macOS /var/folders -> /private/var/folders)
  // while still verifying omp-media and <call> under tmpReal are non-symlink dirs.
  const unresolvedMediaDir = path.join(path.resolve(tempRoot), "omp-media");
  const relReal = path.relative(ompMediaDir, reportedAbs);
  const rel =
    relReal && !relReal.startsWith("..") && !path.isAbsolute(relReal)
      ? relReal
      : path.relative(unresolvedMediaDir, reportedAbs);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
  const segments = rel.split(path.sep);
  if (segments.length < 2) return null;
  const callDir = path.join(ompMediaDir, segments[0]!);
  let callStat: fs.Stats;
  try {
    callStat = fs.lstatSync(callDir);
  } catch {
    return null;
  }
  if (!callStat.isDirectory() || callStat.isSymbolicLink()) return null;
  return callDir;
}

function readConfinedMesh(absPath: string, mime: string): EvalMediaReadResult {
  let fd: number | undefined;
  try {
    fd = fs.openSync(
      absPath,
      fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0),
    );
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) return { ok: false, reason: "unavailable" };
    if (stat.size > MAX_MESH_FILE_BYTES) {
      return { ok: false, reason: "too-large", size: stat.size, maxBytes: MAX_MESH_FILE_BYTES };
    }
    const { buf, total } = readFdUpTo(fd, stat, MAX_MESH_FILE_BYTES + 1);
    if (total > MAX_MESH_FILE_BYTES) {
      return {
        ok: false,
        reason: "too-large",
        size: Math.max(stat.size, total),
        maxBytes: MAX_MESH_FILE_BYTES,
      };
    }
    // GLB v2 header check: magic "glTF", version 2, declared length === byteLength.
    if (mime === "model/gltf-binary") {
      if (buf.length < 12) return { ok: false, reason: "unsupported" };
      if (buf.toString("ascii", 0, 4) !== "glTF") return { ok: false, reason: "unsupported" };
      if (buf.readUInt32LE(4) !== 2) return { ok: false, reason: "unsupported" };
      if (buf.readUInt32LE(8) !== buf.length) return { ok: false, reason: "unsupported" };
    }
    return {
      ok: true,
      metadata: {
        previewKind: "mesh",
        mime,
        animated: false,
        data: buf.toString("base64"),
        size: total,
        mtimeMs: stat.mtimeMs,
      },
    };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ELOOP" || code === "EISDIR") {
      return { ok: false, reason: "unavailable" };
    }
    return { ok: false, reason: "read-error", message: err instanceof Error ? err.message : String(err) };
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close errors
      }
    }
  }
}

/**
 * Confined reader for eval-emitted media outputs (#1991).
 * Allows only `projectCwd` strictly or a regular child inside a non-symlink
 * `<tempRoot>/omp-media/<call>/` directory. Never returns absolute host paths.
 */
export async function readEvalMediaFile(
  projectCwd: string,
  reportedPath: string,
  opts?: { forbiddenRoots?: readonly string[]; tempRoot?: string },
): Promise<EvalMediaReadResult> {
  const tempRoot = opts?.tempRoot ?? os.tmpdir();
  let confinedRoot = projectCwd;
  let relPath = reportedPath;

  if (path.isAbsolute(reportedPath)) {
    const abs = path.resolve(reportedPath);
    const mediaRoot = resolveOmpMediaRoot(abs, tempRoot);
    if (mediaRoot !== null) {
      confinedRoot = mediaRoot;
      const callName = path.basename(mediaRoot);
      const realRel = path.relative(mediaRoot, abs);
      relPath =
        realRel && !realRel.startsWith("..") && !path.isAbsolute(realRel)
          ? realRel
          : path.relative(path.join(path.resolve(tempRoot), "omp-media", callName), abs);
    }
  }

  const extMatch = /\.([a-zA-Z0-9]+)$/.exec(relPath);
  const ext = extMatch?.[1]?.toLowerCase() ?? "";
  const meshMime = MESH_MIME_BY_EXT[ext];
  if (meshMime !== undefined) {
    const target = await resolveConfinedTarget(confinedRoot, relPath, false, true);
    if (!target.ok) return { ok: false, reason: "unavailable" };
    if (touchesGitDirRelative(target.relToAllowed)) return { ok: false, reason: "unavailable" };
    if (
      isBlockedByForbiddenRoots(
        target.absPath,
        target.allowedRoot,
        false,
        opts?.forbiddenRoots,
      )
    ) {
      return { ok: false, reason: "unavailable" };
    }
    return readConfinedMesh(target.absPath, meshMime);
  }

  const result = await readProjectFileBytes(confinedRoot, relPath, {
    strictRoot: true,
    forbiddenRoots: opts?.forbiddenRoots,
  });
  if (result.ok) {
    return { ok: true, metadata: result.metadata };
  }
  if (result.reason === "too-large") {
    return { ok: false, reason: "too-large", size: result.size, maxBytes: result.maxBytes };
  }
  if (result.reason === "unsupported") {
    return { ok: false, reason: "unsupported" };
  }
  if (result.reason === "read-error") {
    return { ok: false, reason: "read-error", message: result.message };
  }
  return { ok: false, reason: "unavailable" };
}

/**
 * Reads raster image, video, or audio bytes confined to `projectCwd` (or its
 * enclosing git repo root), with optional outside-project opt-in (#1756).
 * Refuses `.git` segments and `forbiddenRoots`; enforces extension+magic and
 * per-kind caps; returns base64 payload metadata on success.
 */
export async function readProjectFileBytes(
  projectCwd: string,
  filePath: string,
  opts?: ProjectFileBytesOptions,
): Promise<ProjectFileBytesResult> {
  const strictRoot = opts?.strictRoot === true;
  const target = await resolveConfinedTarget(
    projectCwd,
    filePath,
    strictRoot ? false : opts?.allowOutside === true,
    strictRoot,
  );
  if (!target.ok) return { ok: false, reason: target.reason };

  if (target.outsideProject) {
    if (touchesGitDirAbsolute(target.absPath)) return { ok: false, reason: "forbidden" };
  } else if (touchesGitDirRelative(target.relToAllowed)) {
    return { ok: false, reason: "forbidden" };
  }
  if (
    isBlockedByForbiddenRoots(
      target.absPath,
      target.allowedRoot,
      target.outsideProject,
      opts?.forbiddenRoots,
    )
  ) {
    return { ok: false, reason: "forbidden" };
  }

  const previewKind = previewKindForPath(target.displayPath);
  if (!isMediaPreviewKind(previewKind)) return { ok: false, reason: "unsupported" };
  const maxBytes = PREVIEW_CAPS[previewKind];

  let fd: number | undefined;
  try {
    fd = fs.openSync(
      target.absPath,
      fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0),
    );
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) return { ok: false, reason: "not-file" };
    if (stat.size > maxBytes) {
      return { ok: false, reason: "too-large", size: stat.size, maxBytes, previewKind };
    }

    const { buf, total } = readFdUpTo(fd, stat, maxBytes + 1);
    if (total > maxBytes) {
      return {
        ok: false,
        reason: "too-large",
        size: Math.max(stat.size, total),
        maxBytes,
        previewKind,
      };
    }
    const confirmed = confirmMediaHeader(filePath, buf);
    if (confirmed === null || confirmed.previewKind !== previewKind) {
      return { ok: false, reason: "unsupported", size: total };
    }
    return {
      ok: true,
      path: target.displayPath,
      absPath: target.absPath,
      outsideProject: target.outsideProject,
      metadata: {
        previewKind,
        mime: confirmed.mime,
        animated: confirmed.animated,
        data: buf.toString("base64"),
        size: total,
        mtimeMs: stat.mtimeMs,
      },
    };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { ok: false, reason: "not-found" };
    if (code === "ELOOP") return { ok: false, reason: "outside" };
    if (code === "EISDIR") return { ok: false, reason: "not-file" };
    return { ok: false, reason: "read-error", message: err instanceof Error ? err.message : String(err) };
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close errors
      }
    }
  }
}

/**
 * Writes UTF-8 content back to an existing regular file confined to
 * `projectCwd` (or its enclosing git repo root) for the built-in Editor pane
 * (#1437), or to an explicitly unlocked outside-project file when
 * `opts.allowOutside` is true and `opts.unlockedOutsideAbsPath` matches the
 * resolved realpath (#1693). Always refuses `.git` internals, protected
 * `forbiddenWriteRoots`, symlink escapes, oversized payloads, and optimistic
 * `expectedMtimeMs` conflicts.
 */
export async function writeProjectFile(
  projectCwd: string,
  filePath: string,
  content: string,
  expectedMtimeMs?: number | null,
  opts?: ProjectFileWriteOptions,
): Promise<ProjectFileWriteResult> {
  const byteLength = Buffer.byteLength(content, "utf8");
  if (byteLength > MAX_EDITOR_FILE_BYTES) {
    return { ok: false, reason: "too-large", maxBytes: MAX_EDITOR_FILE_BYTES };
  }

  const unlocked =
    typeof opts?.unlockedOutsideAbsPath === "string" && opts.unlockedOutsideAbsPath.length > 0
      ? opts.unlockedOutsideAbsPath
      : null;
  const effectiveAllowOutside = opts?.allowOutside === true && unlocked !== null;

  const target = await resolveConfinedTarget(projectCwd, filePath, effectiveAllowOutside);
  if (!target.ok) return { ok: false, reason: target.reason };
  if (target.outsideProject && target.absPath !== unlocked) {
    return { ok: false, reason: "outside" };
  }

  if (target.outsideProject) {
    if (touchesGitDirAbsolute(target.absPath)) return { ok: false, reason: "forbidden" };
  } else if (touchesGitDirRelative(target.relToAllowed)) {
    return { ok: false, reason: opts?.allowOutside === true ? "forbidden" : "outside" };
  }

  if (
    isBlockedByForbiddenRoots(
      target.absPath,
      target.allowedRoot,
      target.outsideProject,
      opts?.forbiddenWriteRoots,
    )
  ) {
    return { ok: false, reason: "forbidden" };
  }

  let fd: number | undefined;
  try {
    fd = fs.openSync(target.absPath, fs.constants.O_RDWR | (fs.constants.O_NOFOLLOW ?? 0));
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) return { ok: false, reason: "not-file" };
    if (
      expectedMtimeMs !== undefined &&
      expectedMtimeMs !== null &&
      Math.abs(stat.mtimeMs - expectedMtimeMs) > 1
    ) {
      return { ok: false, reason: "conflict", mtimeMs: stat.mtimeMs };
    }
    const buf = Buffer.from(content, "utf8");
    fs.ftruncateSync(fd, 0);
    let offset = 0;
    while (offset < buf.length) {
      const written = fs.writeSync(fd, buf, offset, buf.length - offset, offset);
      offset += written;
    }
    const after = fs.fstatSync(fd);
    return { ok: true, mtimeMs: after.mtimeMs, size: after.size };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { ok: false, reason: "not-found" };
    if (code === "ELOOP") return { ok: false, reason: "outside" };
    if (code === "EISDIR") return { ok: false, reason: "not-file" };
    return { ok: false, reason: "write-error", message: err instanceof Error ? err.message : String(err) };
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close errors
      }
    }
  }
}
