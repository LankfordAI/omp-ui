import * as fs from "node:fs";
import * as path from "node:path";
import { git, refArg } from "./git";
import { readDefaultBranch } from "./branches";
import type { BranchDiff, BranchDiffStat, BranchFileLines } from "./types";

// Git is a plain child_process here (core/git.ts) — this module is
// transport-agnostic Node, exactly like pty.ts and title-model.ts. The
// renderer never runs git; it asks the main process, which hands back one
// BranchDiff snapshot.

/** Untracked files bigger than this are skipped — a data blob is not a diff. */
const MAX_UNTRACKED_BYTES = 256 * 1024;
const MAX_UNTRACKED_FILES = 256;
/** Context expansion reads at most 2 MiB text files and 500 lines per request. */
const MAX_CONTEXT_FILE_BYTES = 2 * 1024 * 1024;
const MAX_CONTEXT_LINE_SPAN = 500;

/** Reads a working-tree file for the diff viewer; null when unreadable. */
function readWorkingFile(absPath: string, strict = false): BranchDiff["untracked"][number] | null {
  let fd: number | undefined;
  try {
    let stat: fs.Stats;
    if (strict) {
      const before = fs.lstatSync(absPath);
      if (!before.isFile() || fs.realpathSync.native(absPath) !== absPath) return null;
      fd = fs.openSync(absPath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
      stat = fs.fstatSync(fd);
      if (before.dev !== stat.dev || before.ino !== stat.ino || !stat.isFile()) return null;
    } else stat = fs.statSync(absPath);
    if (stat.size > MAX_UNTRACKED_BYTES) return null;
    let buf: Buffer;
    if (fd === undefined) {
      buf = fs.readFileSync(absPath);
    } else {
      // A growing file must not turn a bounded owner read into an unbounded one.
      buf = Buffer.allocUnsafe(stat.size);
      let offset = 0;
      while (offset < buf.length) {
        const count = fs.readSync(fd, buf, offset, buf.length - offset, offset);
        if (!count) return null;
        offset += count;
      }
      if (fs.fstatSync(fd).ctimeMs !== stat.ctimeMs) return null;
    }
    if (buf.includes(0)) return { path: "", text: "", binary: true };
    return { path: "", text: buf.toString("utf8"), binary: false };
  } catch {
    // A file deleted between ls-files and read is not an error worth raising.
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/** A tracked diff taken from a resolved merge-base, with the ref it came from. */
interface BaseDiff {
  mergeBase: string;
  baseRef: string;
  diff: string;
}

/**
 * The first candidate whose merge-base with HEAD resolves, diffed from that
 * merge-base in one pass (commits + staged + unstaged). Null when none
 * resolves: a deleted ref or unrelated history.
 */
async function diffFromFirstBase(
  root: string,
  candidates: readonly string[],
  format: readonly string[],
): Promise<BaseDiff | null> {
  for (const candidate of candidates) {
    try {
      const mergeBase = (await git(root, ["merge-base", refArg(candidate), "HEAD"])).trim();
      const diff = await git(root, ["diff", ...format, mergeBase, "--no-ext-diff"]);
      return { mergeBase, baseRef: candidate, diff };
    } catch {
      // Next candidate; the caller falls back to `git diff HEAD`.
    }
  }
  return null;
}

/**
 * The current branch's configured upstream as a short ref (`origin/main`,
 * or a local branch name for a `.` remote); null when none is configured
 * or the configured ref no longer resolves.
 */
async function readUpstreamRef(root: string): Promise<string | null> {
  try {
    const ref = (
      await git(root, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"])
    ).trim();
    return ref === "" ? null : ref;
  } catch {
    return null;
  }
}

/** The repo root holding `projectCwd` and its branch (null when detached); null outside a repo. */
async function readRepoHead(
  projectCwd: string,
): Promise<{ root: string; branch: string | null } | null> {
  let root: string;
  try {
    root = path.resolve((await git(projectCwd, ["rev-parse", "--show-toplevel"])).trim());
  } catch {
    return null;
  }
  try {
    // `branch --show-current` is empty (not an error) on a detached HEAD.
    return { root, branch: (await git(root, ["branch", "--show-current"])).trim() || null };
  } catch {
    return { root, branch: null };
  }
}

/**
 * The tracked diff in git's `format` (`[]` for a patch), taken in one pass
 * (commits + staged + unstaged) from the first base on a four-rung ladder
 * (issue #711): the recorded worktree `base`, as `merge-base(base, HEAD)`;
 * else, on a named branch, the repo's default branch when this branch is not
 * it; else the branch's configured upstream, so unpushed commits on the
 * default branch stay visible; else plain `git diff HEAD` (staged +
 * unstaged). A rung that cannot resolve (deleted ref, unrelated history)
 * falls to the next; a recorded base that fails goes straight to the HEAD
 * diff.
 */
async function readTrackedDiff(
  root: string,
  branch: string | null,
  base: string | null,
  format: readonly string[],
): Promise<Pick<BranchDiff, "mergeBase" | "baseRef" | "diff">> {
  let resolved: BaseDiff | null = null;
  if (base !== null) {
    resolved = await diffFromFirstBase(root, [base], format);
  } else if (branch !== null) {
    const defaultBranch = await readDefaultBranch(root);
    if (defaultBranch !== null && defaultBranch !== branch) {
      // The origin/<name> retry covers a deleted local default whose
      // remote-tracking ref remains (readDefaultBranch strips origin/).
      resolved = await diffFromFirstBase(root, [defaultBranch, `origin/${defaultBranch}`], format);
    }
    if (resolved === null) {
      const upstream = await readUpstreamRef(root);
      if (upstream !== null) resolved = await diffFromFirstBase(root, [upstream], format);
    }
  }
  if (resolved !== null) return resolved;
  // `diff HEAD` covers staged + unstaged; a repo with no commits yet
  // (unborn HEAD) rejects that, so fall back to the two halves.
  let diff = "";
  try {
    diff = await git(root, ["diff", ...format, "HEAD", "--no-ext-diff"]);
  } catch {
    try {
      const unstaged = await git(root, ["diff", ...format, "--no-ext-diff"]);
      const staged = await git(root, ["diff", ...format, "--cached", "--no-ext-diff"]);
      diff = `${staged}${unstaged}`;
    } catch {
      // Unreadable repo — report what we can (the branch) with an empty diff.
    }
  }
  return { mergeBase: null, baseRef: null, diff };
}

/** New untracked files read as creates, bounded in count and size. */
async function readUntracked(root: string, strictRoot?: string): Promise<BranchDiff["untracked"]> {
  const untracked: BranchDiff["untracked"] = [];
  try {
    // `-z` so a path with a newline cannot split a record.
    const listed = await git(root, ["ls-files", "--others", "--exclude-standard", "-z"]);
    for (const rel of listed.split("\0")) {
      if (!rel) continue;
      if (untracked.length >= MAX_UNTRACKED_FILES) break;
      const abs = path.join(root, rel);
      if (strictRoot) {
        if (!isConfinedWithin(strictRoot, abs) || /[\\\x00-\x1f\x7f]/.test(rel) ||
            rel.split("/").some((s) => !s || s === "." || s === ".." || s.toLowerCase() === ".git")) continue;
      }
      const read = readWorkingFile(abs, strictRoot !== undefined);
      if (!read) continue;
      untracked.push({ ...read, path: rel });
    }
  } catch {
    // No untracked listing — the tracked diff still stands.
  }
  return untracked;
}

/**
 * Working-tree state of the project's git repo: the active branch name, the
 * tracked diff (see `readTrackedDiff` for its base), and new untracked files
 * read as creates. Projects outside any git repo resolve to all-null fields —
 * a no-repo state, not an error.
 */
export async function readBranchDiff(
  projectCwd: string,
  base: string | null = null,
  opts?: { strictRoot?: boolean },
): Promise<BranchDiff> {
  const head = await readRepoHead(projectCwd);
  if (head === null) {
    return { branch: null, repoRoot: null, diff: "", untracked: [], mergeBase: null, baseRef: null };
  }
  const { mergeBase, baseRef, diff } = await readTrackedDiff(head.root, head.branch, base, []);
  const untracked = opts?.strictRoot
    ? await readUntracked(fs.realpathSync.native(head.root), fs.realpathSync.native(projectCwd))
    : await readUntracked(head.root);
  return { branch: head.branch, repoRoot: head.root, diff, untracked, mergeBase, baseRef };
}

/** Paths a commit of everything would take: staged, unstaged, or untracked. */
async function countUncommittedFiles(root: string): Promise<number> {
  const listed = await git(root, [
    "--no-optional-locks",
    "status",
    "--porcelain=v1",
    "-z",
    "--untracked-files=all",
  ]);
  const records = listed.split("\0");
  let count = 0;
  for (let i = 0; i < records.length; i++) {
    const record = records[i]!;
    if (record === "") continue;
    count += 1;
    // A rename or copy is followed by its source path as a record of its own.
    if (/[RC]/.test(record.slice(0, 2))) i += 1;
  }
  return count;
}

/**
 * Line totals for exactly what `readBranchDiff` would show, without the patch
 * text, plus the number of paths with uncommitted changes. The two are
 * separate facts: commits on the branch count toward the totals only.
 */
export async function readBranchDiffStat(
  projectCwd: string,
  base: string | null = null,
): Promise<BranchDiffStat> {
  const head = await readRepoHead(projectCwd);
  if (head === null) return { repoRoot: null, added: 0, removed: 0, uncommittedFiles: 0 };
  const { root, branch } = head;
  const [tracked, untracked, uncommittedFiles] = await Promise.all([
    readTrackedDiff(root, branch, base, ["--numstat"]),
    readUntracked(root),
    countUncommittedFiles(root),
  ]);
  let added = 0;
  let removed = 0;
  for (const line of tracked.diff.split("\n")) {
    // `added<TAB>removed<TAB>path`; a binary file reports `-` for both.
    const match = /^(\d+)\t(\d+)\t/.exec(line);
    if (match === null) continue;
    added += Number(match[1]);
    removed += Number(match[2]);
  }
  for (const file of untracked) {
    if (file.binary || file.text === "") continue;
    added += file.text.replace(/\n$/, "").split("\n").length;
  }
  return { repoRoot: root, added, removed, uncommittedFiles };
}

function isConfinedWithin(rootReal: string, targetReal: string): boolean {
  const rel = path.relative(rootReal, targetReal);
  return (
    rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))
  );
}

/**
 * Reads a bounded 1-based inclusive line slice from a text file inside
 * `projectCwd` (or its enclosing git repo root) for expanding collapsed diff
 * context gaps (#1430). Symlinks escaping the root, missing files, binary
 * files, and oversized files resolve to null rather than throwing.
 */
export async function readBranchFileLines(
  projectCwd: string,
  filePath: string,
  startLine: number,
  endLine: number,
  opts?: { strictRoot?: boolean },
): Promise<BranchFileLines | null> {
  if (!filePath || filePath.includes("\0")) return null;
  if (!Number.isFinite(startLine) || !Number.isFinite(endLine)) return null;
  const strictRoot = opts?.strictRoot === true;

  let projectReal: string;
  try {
    // Native realpath expands Windows 8.3 short names (e.g. RUNNER~1) so it
    // agrees with `git rev-parse --show-toplevel` (#773).
    projectReal = fs.realpathSync.native(projectCwd);
  } catch {
    return null;
  }

  if (strictRoot && path.isAbsolute(filePath)) return null;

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

  const hasGitSegment = (root: string, target: string): boolean => {
    const rel = path.relative(root, target);
    return rel.split(/[\\/]/).some((seg) => seg.toLowerCase() === ".git");
  };

  const candidates = path.isAbsolute(filePath)
    ? [filePath]
    : allowedRoot === projectReal
      ? [path.resolve(projectReal, filePath)]
      : [path.resolve(projectReal, filePath), path.resolve(allowedRoot, filePath)];

  let targetReal: string | null = null;
  for (const candidate of candidates) {
    if (strictRoot && (!isConfinedWithin(projectReal, candidate) || hasGitSegment(projectReal, candidate))) {
      continue;
    }
    try {
      const resolved = fs.realpathSync.native(candidate);
      if (isConfinedWithin(allowedRoot, resolved)) {
        if (strictRoot && hasGitSegment(projectReal, resolved)) continue;
        targetReal = resolved;
        break;
      }
    } catch {
      // Try next candidate.
    }
  }
  if (targetReal === null) return null;

  try {
    const stat = fs.statSync(targetReal);
    if (!stat.isFile() || stat.size > MAX_CONTEXT_FILE_BYTES) return null;
    const buf = fs.readFileSync(targetReal);
    if (buf.includes(0)) return null;
    const raw = buf.toString("utf8");
    const stripped = raw.endsWith("\r\n")
      ? raw.slice(0, -2)
      : raw.endsWith("\n")
        ? raw.slice(0, -1)
        : raw;
    const allLines = stripped === "" ? [] : stripped.split(/\r?\n/);
    const start = Math.max(1, Math.floor(startLine));
    const clampedEnd = Math.min(
      allLines.length,
      start + MAX_CONTEXT_LINE_SPAN - 1,
      Math.max(start, Math.floor(endLine)),
    );
    const lines = start > allLines.length ? [] : allLines.slice(start - 1, clampedEnd);
    return { startLine: start, lines, totalLines: allLines.length };
  } catch {
    return null;
  }
}
