import { isObject } from "./guards";
import { isReplyWrite } from "./out-replies";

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
  /** Includes the final newline, which numbered rows alone cannot preserve. */
  untrackedText?: string;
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
    const op: DiffFile["op"] = /^new file mode /m.test(section)
      ? "create"
      : /^deleted file mode /m.test(section)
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
      untrackedText: u.text,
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

/** +/− counts shared by DiffViewer's header and the Diff pane's totals. */
export function diffCounts(rows: readonly DiffRow[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const row of rows) {
    if (row.kind === "add") added++;
    else if (row.kind === "del") removed++;
  }
  return { added, removed };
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
        const raw = n !== undefined ? n - delta : undefined;
        // Omit non-positive inferred old numbers instead of rendering 0/negatives or fabricating line 1.
        const o = raw !== undefined && raw >= 1 ? raw : undefined;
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

const URI_SCHEME_RE = /^[a-z][a-z0-9+.-]*:\/\//i;
const WRITE_TOOL_NAMES = new Set(["write", "write_file", "create_file"]);
const EDIT_TOOL_NAMES = new Set(["edit", "edit_file", "patch"]);

function field(value: unknown, key: string): unknown {
  return isObject(value) ? value[key] : undefined;
}

function strField(value: unknown, key: string): string | undefined {
  const text = field(value, key);
  return typeof text === "string" ? text : undefined;
}

export interface TurnFile {
  path?: string;
  op?: string;
  rows: DiffRow[];
}

interface TurnDiffFields {
  path?: string;
  op?: string;
  diff?: DiffRow[];
  perFileDiffs?: (TurnFile & { path: string })[];
}

/** edit details.perFileResults: one {path, op, rows} per touched file; undefined
 *  when the result has no usable per-file entry (details.path covers the
 *  single-file case). */
function perFileDiffsField(details: unknown): TurnDiffFields["perFileDiffs"] {
  const list = field(details, "perFileResults");
  if (!Array.isArray(list)) return undefined;
  const perFile: NonNullable<TurnDiffFields["perFileDiffs"]> = [];
  for (const entry of list) {
    if (!isObject(entry)) continue;
    const p = strField(entry, "path");
    const diffText = strField(entry, "diff");
    // strField returns "" for empty strings — both must be nonempty to be
    // usable (an empty path renders a blank basename; an empty diff has no rows).
    if (!p || !diffText) continue;
    perFile.push({
      path: p,
      op: strField(entry, "op"),
      rows: parseOmpDiff(diffText),
    });
  }
  return perFile.length > 0 ? perFile : undefined;
}

export function turnDiffFields(details: unknown): TurnDiffFields {
  const diff = strField(details, "diff");
  return {
    path: strField(details, "path") ?? strField(field(field(details, "meta"), "source"), "value"),
    op: strField(details, "op"),
    diff: diff ? parseOmpDiff(diff) : undefined,
    perFileDiffs: perFileDiffsField(details),
  };
}

function splitLines(text: string): string[] {
  if (text === "") return [];
  const stripped = text.endsWith("\r\n")
    ? text.slice(0, -2)
    : text.endsWith("\n")
      ? text.slice(0, -1)
      : text;
  return stripped === "" ? [] : stripped.split(/\r?\n/);
}

interface TurnTool extends TurnDiffFields {
  name: string;
  args: unknown;
  status: string;
}

/** Derive once per immutable tool item, including writes with no diff in their result. */
const syntheticDiffCache = new WeakMap<TurnTool, DiffRow[]>();

export function filesFromTurnTool(item: TurnTool): TurnFile[] {
  if (item.perFileDiffs !== undefined) return item.perFileDiffs;
  const targetPath = item.path ?? strField(item.args, "path") ?? strField(item.args, "file_path") ?? strField(item.args, "file");
  if (item.diff !== undefined) return [{ path: targetPath, op: item.op, rows: item.diff }];
  if (item.status !== "done" || !targetPath || URI_SCHEME_RE.test(targetPath)) return [];
  const toolName = item.name.toLowerCase();
  if (WRITE_TOOL_NAMES.has(toolName)) {
    if (isReplyWrite(item.name, item.args) === true) return [];
    const content = strField(item.args, "content");
    if (content === undefined) return [];
    let rows = syntheticDiffCache.get(item);
    if (rows === undefined) {
      rows = splitLines(content).map((text, i) => ({
        kind: "add" as const,
        lineNum: i + 1,
        text,
      }));
      syntheticDiffCache.set(item, rows);
    }
    return [
      {
        path: targetPath,
        op: item.op ?? "create",
        rows,
      },
    ];
  }

  if (EDIT_TOOL_NAMES.has(toolName)) {
    const newText = strField(item.args, "newText");
    if (newText === undefined) return [];
    let rows = syntheticDiffCache.get(item);
    if (rows === undefined) {
      const oldText = strField(item.args, "oldText") ?? "";
      rows = [
        ...splitLines(oldText).map((text, i) => ({
          kind: "del" as const,
          lineNum: i + 1,
          text,
        })),
        ...splitLines(newText).map((text, i) => ({
          kind: "add" as const,
          lineNum: i + 1,
          text,
        })),
      ];
      syntheticDiffCache.set(item, rows);
    }
    return [
      {
        path: targetPath,
        op: item.op ?? "update",
        rows,
      },
    ];
  }

  return [];
}

/** Owner history projection. The caller proves the result and call identity first. */
export function turnFiles(name: string, args: unknown, details: unknown): TurnFile[] {
  const tool = name.toLowerCase();
  if ((!WRITE_TOOL_NAMES.has(tool) && !EDIT_TOOL_NAMES.has(tool)) || isReplyWrite(name, args)) return [];
  return filesFromTurnTool({ name, args, status: "done", ...turnDiffFields(details) });
}
