import type { ThemedToken } from "shiki/core";
import { normalizeAnnotationComment, normalizeAnnotationQuote, type Annotation } from "./annotations";

export interface DiffRow {
  kind: "add" | "del" | "ctx" | "meta";
  /** add/ctx: new-file line; del: old-file line. Absent on meta rows. */
  lineNum?: number;
  text: string;
}

/** One changed file in a branch working-tree diff, ready for DiffViewer. */
export interface DiffFile {
  path: string;
  op: "modified" | "create" | "delete";
  rows: DiffRow[];
  /** Raw git section for the copy button (applies with `git apply`); absent for untracked files. */
  patch?: string;
  /** Old path when git reports `rename from`. */
  renamedFrom?: string;
  /** git reported `Binary files … differ`, or an untracked file contains a NUL. */
  binary?: boolean;
}

const NUMBERED_ROW = /^([+\- ])(\d+)\|(.*)$/;
const HUNK_HEADER = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/** The first old/new line numbers of a `@@ -10,3 +11,4 @@` hunk header; null
 *  for any other meta text (`*** End of File`, `@@ some context`). */
export function hunkStarts(text: string): { oldStart: number; newStart: number } | null {
  const m = HUNK_HEADER.exec(text);
  if (!m) return null;
  return { oldStart: Number(m[1]), newStart: Number(m[2]) };
}

/**
 * Standard unified diff → the same DiffRow[] DiffViewer renders. The file
 * preamble (`diff --git`, `index`, mode/rename lines, `---`/`+++`, `Binary
 * files`) is dropped; `@@` hunk headers and `\ No newline` markers become meta
 * rows. Line numbers come from the hunk headers: add/ctx rows carry the
 * new-file line, del rows the old-file line. Inside a hunk every line is
 * content by its sign, so `--- x` there is a deleted `-- x`.
 */
export function parseUnifiedDiff(diff: string): DiffRow[] {
  const rows: DiffRow[] = [];
  let inHunk = false;
  let oldLine = 0;
  let newLine = 0;
  for (const line of diff.replace(/\n$/, "").split("\n")) {
    const hunk = HUNK_HEADER.exec(line);
    if (hunk) {
      inHunk = true;
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      rows.push({ kind: "meta", text: line });
      continue;
    }
    if (!inHunk) continue;
    if (line.startsWith("\\")) rows.push({ kind: "meta", text: line });
    else if (line.startsWith("+")) rows.push({ kind: "add", lineNum: newLine++, text: line.slice(1) });
    else if (line.startsWith("-")) rows.push({ kind: "del", lineNum: oldLine++, text: line.slice(1) });
    else {
      // " x" is context; a bare "" is context whose trailing space was stripped.
      rows.push({ kind: "ctx", lineNum: newLine, text: line.slice(1) });
      oldLine++;
      newLine++;
    }
  }
  return rows;
}

/** Maps a git path back from git's quoting (`"a b"` → `a b`, \" → "). */
function unquoteGitPath(p: string): string {
  if (p.startsWith('"') && p.endsWith('"')) {
    return p.slice(1, -1).replace(/\\"/g, '"');
  }
  return p;
}

/**
 * The two paths on a `diff --git a/x b/y` header. git quotes either side when
 * the path needs it (`"a/my file.ts" "b/my file.ts"`), so the split is
 * quote-aware — the optional quote groups are back-referenced to pair each
 * side's opening and closing quote.
 */
function splitGitPathPair(header: string): { a: string; b: string } | null {
  const body = header.startsWith("diff --git") ? header.slice("diff --git".length).trim() : header;
  const m = /^("?)(a\/.*?)\1\s+("?)(b\/.*?)\3$/.exec(body);
  if (!m) return null;
  return {
    a: unquoteGitPath((m[2] ?? "").replace(/^a\//, "")),
    b: unquoteGitPath((m[4] ?? "").replace(/^b\//, "")),
  };
}

/**
 * Splits a multi-file `git diff` into per-file sections and adds untracked
 * files as creates. A section's `diff --git a/x b/y` header names the file;
 * `new file mode` / `deleted file mode` mark the operation; renames read as
 * "modified" and carry `renamedFrom`. Each section keeps its raw text as
 * `patch`; `Binary files … differ` sets `binary`.
 */
export function parseBranchDiff(
  diff: string,
  untracked: { path: string; text: string; binary: boolean }[] = [],
): DiffFile[] {
  const files: DiffFile[] = [];
  for (const section of diff.split(/(?=^diff --git )/m)) {
    if (!section.trim()) continue;
    const header = section.split("\n", 1)[0] ?? "";
    const pair = splitGitPathPair(header);
    if (!pair) continue;
    const path = pair.b;
    if (!path) continue;
    const op: DiffFile["op"] = /new file mode/.test(section)
      ? "create"
      : /deleted file mode/.test(section)
        ? "delete"
        : "modified";
    const renameFrom = /^rename from (.+)$/m.exec(section)?.[1];
    const file: DiffFile = {
      path,
      op,
      rows: parseUnifiedDiff(section),
      patch: section.endsWith("\n") ? section : `${section}\n`,
    };
    if (renameFrom !== undefined) file.renamedFrom = unquoteGitPath(renameFrom);
    if (/^Binary files .* differ$/m.test(section)) file.binary = true;
    files.push(file);
  }
  for (const u of untracked) {
    if (u.binary) {
      files.push({ path: u.path, op: "create", rows: [], binary: true });
      continue;
    }
    const lines = u.text === "" ? [] : u.text.replace(/\n$/, "").split("\n");
    files.push({
      path: u.path,
      op: "create",
      rows: lines.map((text, i) => ({ kind: "add" as const, lineNum: i + 1, text })),
    });
  }
  return files;
}

/**
 * OMP's generateDiffString format is NOT unified diff: rows of
 * `+<num>|<text>` / `-<num>|<text>` / ` <num>|<text>`, `@@ ` context markers,
 * and an `*** End of File` marker — no hunk headers. Anything unrecognized
 * stays a meta row verbatim (forward-compatible).
 */
export function parseOmpDiff(diff: string): DiffRow[] {
  const rows: DiffRow[] = [];
  for (const line of diff.split("\n")) {
    const m = NUMBERED_ROW.exec(line);
    if (m) {
      const [, sig = " ", num = "", text = ""] = m;
      const kind = sig === "+" ? "add" : sig === "-" ? "del" : "ctx";
      rows.push({ kind, lineNum: Number(num), text });
    } else {
      rows.push({ kind: "meta", text: line });
    }
  }
  return rows;
}

/** +/− counts shared by DiffViewer's header and the branch diff pane's summary. */
export function diffCounts(rows: readonly DiffRow[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const row of rows) {
    if (row.kind === "add") added++;
    else if (row.kind === "del") removed++;
  }
  return { added, removed };
}

/**
 * Word-level ranges. A run of del rows directly followed by a run of add rows
 * pairs its i-th del with its i-th add. Each pair marks the span between the
 * common prefix and common suffix; pairs with nothing in common (or empty on
 * both sides) and unpaired rows get null. Index-aligned with `rows`.
 */
export function pairWordRanges(rows: readonly DiffRow[]): ([number, number] | null)[] {
  const out: ([number, number] | null)[] = rows.map(() => null);
  let i = 0;
  while (i < rows.length) {
    if (rows[i]?.kind !== "del") {
      i++;
      continue;
    }
    const delStart = i;
    while (rows[i]?.kind === "del") i++;
    const addStart = i;
    while (rows[i]?.kind === "add") i++;
    const pairs = Math.min(addStart - delStart, i - addStart);
    for (let k = 0; k < pairs; k++) {
      const d = rows[delStart + k]?.text ?? "";
      const a = rows[addStart + k]?.text ?? "";
      const max = Math.min(d.length, a.length);
      let p = 0;
      while (p < max && d[p] === a[p]) p++;
      let s = 0;
      while (s < max - p && d[d.length - 1 - s] === a[a.length - 1 - s]) s++;
      const dr: [number, number] = [p, d.length - s];
      const ar: [number, number] = [p, a.length - s];
      if (p + s === 0 || (dr[0] === dr[1] && ar[0] === ar[1])) continue;
      out[delStart + k] = dr;
      out[addStart + k] = ar;
    }
  }
  return out;
}

export interface DiffSegment {
  text: string;
  color?: string;
  emph: boolean;
}

/**
 * Splits one row into render segments. `tokens` are ignored when undefined or
 * when their contents don't join back to `text`. `range` marks the emph span;
 * token pieces split at its boundaries. Segment texts always join to `text`.
 */
export function rowSegments(
  text: string,
  tokens: readonly ThemedToken[] | undefined,
  range: [number, number] | null,
): DiffSegment[] {
  const pieces: { text: string; color?: string }[] =
    tokens && tokens.map((tk) => tk.content).join("") === text
      ? tokens.map((tk) => (tk.color ? { text: tk.content, color: tk.color } : { text: tk.content }))
      : [{ text }];
  const out: DiffSegment[] = [];
  let pos = 0;
  for (const piece of pieces) {
    const end = pos + piece.text.length;
    const cuts = [pos];
    if (range) {
      for (const c of range) if (c > pos && c < end) cuts.push(c);
    }
    cuts.push(end);
    for (let k = 0; k < cuts.length - 1; k++) {
      const from = cuts[k] ?? pos;
      const to = cuts[k + 1] ?? end;
      if (from === to) continue;
      const seg: DiffSegment = {
        text: text.slice(from, to),
        emph: range !== null && from >= range[0] && to <= range[1],
      };
      if (piece.color) seg.color = piece.color;
      out.push(seg);
    }
    pos = end;
  }
  if (out.length === 0) out.push({ text, emph: false });
  return out;
}

export interface DualLineNum {
  oldNum?: number;
  newNum?: number;
}

/**
 * Computes paired old/new line numbers for every row without mutating `rows`
 * (#1430). Unified diffs with `@@ -old,+new @@` headers track exact old and
 * new cursors; OMP numbered diffs without standard hunk headers track net
 * add/del delta per contiguous run to infer old context numbers.
 */
export function computeDualLineNumbers(rows: readonly DiffRow[]): DualLineNum[] {
  const out: DualLineNum[] = [];
  let oldCur: number | null = null;
  let newCur: number | null = null;
  let delta = 0;

  for (const row of rows) {
    if (row.kind === "meta") {
      const starts = hunkStarts(row.text);
      if (starts !== null) {
        oldCur = starts.oldStart;
        newCur = starts.newStart;
        delta = 0;
      } else if (row.text.startsWith("@@")) {
        oldCur = null;
        newCur = null;
        delta = 0;
      }
      out.push({});
      continue;
    }
    if (row.kind === "ctx") {
      if (oldCur !== null && newCur !== null) {
        out.push({ oldNum: oldCur++, newNum: newCur++ });
      } else {
        const n = row.lineNum;
        const o = n !== undefined ? Math.max(1, n - delta) : undefined;
        out.push({ ...(o !== undefined ? { oldNum: o } : {}), ...(n !== undefined ? { newNum: n } : {}) });
      }
      continue;
    }
    if (row.kind === "del") {
      if (oldCur !== null) {
        out.push({ oldNum: oldCur++ });
      } else {
        out.push(row.lineNum !== undefined ? { oldNum: row.lineNum } : {});
        delta -= 1;
      }
      continue;
    }
    // add
    if (newCur !== null) {
      out.push({ newNum: newCur++ });
    } else {
      out.push(row.lineNum !== undefined ? { newNum: row.lineNum } : {});
      delta += 1;
    }
  }
  return out;
}

export interface DiffGap {
  /** Number of hidden unmodified lines represented by this hunk boundary. */
  count: number;
  /** 1-based inclusive old-file line range (0 when old side absent, e.g. created file). */
  oldStart: number;
  oldEnd: number;
  /** 1-based inclusive new-file line range (0 when new side absent, e.g. deleted file). */
  newStart: number;
  newEnd: number;
  /** Raw hunk header text, preserved as tooltip. */
  header: string;
}

/**
 * Computes collapsible gaps for every row (non-null on `@@` hunk headers that
 * skip unmodified lines after a prior numbered row). Carries exact 1-based
 * old/new line ranges so DiffViewer can expand context slices from disk (#1430).
 */
export function computeDiffGaps(
  rows: readonly DiffRow[],
  dual: readonly DualLineNum[],
): (DiffGap | null)[] {
  const gaps: (DiffGap | null)[] = rows.map(() => null);
  let lastOld: number | null = null;
  let lastNew: number | null = null;

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    if (row.kind === "meta") {
      const starts = hunkStarts(row.text);
      if (starts === null || (lastOld === null && lastNew === null)) continue;
      const sides: number[] = [];
      if (lastOld !== null && starts.oldStart > 0) sides.push(starts.oldStart - lastOld - 1);
      if (lastNew !== null && starts.newStart > 0) sides.push(starts.newStart - lastNew - 1);
      if (sides.length === 0) continue;
      const count = Math.min(...sides);
      if (count > 0) {
        gaps[i] = {
          count,
          oldStart: lastOld !== null && starts.oldStart > 0 ? lastOld + 1 : 0,
          oldEnd: lastOld !== null && starts.oldStart > 0 ? starts.oldStart - 1 : 0,
          newStart: lastNew !== null && starts.newStart > 0 ? lastNew + 1 : 0,
          newEnd: lastNew !== null && starts.newStart > 0 ? starts.newStart - 1 : 0,
          header: row.text,
        };
      }
      continue;
    }
    const nums = dual[i];
    if (nums?.oldNum !== undefined) lastOld = nums.oldNum;
    if (nums?.newNum !== undefined) lastNew = nums.newNum;
  }
  return gaps;
}

/**
 * Row indices where each contiguous run of changed lines (`add` / `del`)
 * begins — used for next/prev hunk navigation inside DiffViewer.
 */
export function findHunkIndices(rows: readonly DiffRow[]): number[] {
  const indices: number[] = [];
  let inChange = false;
  for (let i = 0; i < rows.length; i++) {
    const kind = rows[i]!.kind;
    if (kind === "add" || kind === "del") {
      if (!inChange) {
        indices.push(i);
        inChange = true;
      }
    } else {
      inChange = false;
    }
  }
  return indices;
}

export interface DiffLineComment {
  path: string;
  startLine: number;
  endLine: number;
  lines: string[];
  comment: string;
}

/**
 * Formats an inline diff review comment into an ADR-0077 composer `Annotation`
 * carrying the file path, line range, and quoted diff lines (#1430).
 */
export function formatDiffCommentAnnotation(input: DiffLineComment): Annotation {
  const loc =
    input.startLine === input.endLine
      ? `${input.path}:${input.startLine}`
      : `${input.path}:${input.startLine}-${input.endLine}`;
  const rawQuote = [loc, ...input.lines].join("\n");
  return {
    quote: normalizeAnnotationQuote(rawQuote),
    comment: normalizeAnnotationComment(input.comment),
  };
}
