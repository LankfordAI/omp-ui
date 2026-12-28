import { diffCounts, type DiffRow } from "@omp-ui/core/diff-rows";
import { pairWordRanges } from "./omp-diff";

/**
 * Parses ```diff / ```patch fenced blocks into per-file sections (porting
 * upstream `packages/tui/src/text/markdown/diff-fence.ts` for issue #1752).
 *
 * Handles:
 * - Multi-file `diff --git a/... b/...` fences
 * - Unified diffs with `---` / `+++` headers
 * - Info-string file paths (e.g. ```` ```diff src/foo.ts ````)
 * - Headerless `+/-`/context snippets
 * - `\ No newline at end of file` notes
 */

export interface DiffFenceSection {
  path?: string;
  rows: DiffRow[];
  counts: { added: number; removed: number };
  wordRanges: ([number, number] | null)[];
}

const HUNK_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;
export function isDiffLanguage(lang: string | null | undefined): boolean {
  if (!lang) return false;
  const lower = lang.toLowerCase();
  return lower === "diff" || lower === "patch";
}

/** Extracts an optional file path from a fence info string like `diff src/foo.ts` or `patch path=src/foo.ts`. */
export function diffInfoPath(info: string | undefined): string | undefined {
  if (!info) return undefined;
  const parts = info.trim().split(/\s+/);
  if (parts.length < 2) return undefined;
  let candidate = parts.slice(1).join(" ").trim();
  if (candidate.startsWith("path=")) candidate = candidate.slice(5);
  if (
    (candidate.startsWith('"') && candidate.endsWith('"')) ||
    (candidate.startsWith("'") && candidate.endsWith("'"))
  ) {
    candidate = candidate.slice(1, -1);
  }
  return candidate !== "" ? candidate : undefined;
}

function cleanDiffPath(raw: string): string | undefined {
  const trimmed = raw.trim().split("\t")[0]?.trim() ?? "";
  if (trimmed === "" || trimmed === "/dev/null") return undefined;
  const unquoted =
    trimmed.startsWith('"') && trimmed.endsWith('"')
      ? trimmed.slice(1, -1).replace(/\\"/g, '"')
      : trimmed;
  return unquoted.replace(/^[ab]\//, "");
}

function gitHeaderPath(line: string): string | undefined {
  const body = line.slice("diff --git".length).trim();
  const m = /^("?)(a\/.*?)\1\s+("?)(b\/.*?)\3$/.exec(body);
  if (!m) return undefined;
  return cleanDiffPath(m[4] ?? "") ?? cleanDiffPath(m[2] ?? "");
}

function buildSection(
  path: string | undefined,
  rows: DiffRow[],
): DiffFenceSection {
  return {
    ...(path !== undefined ? { path } : {}),
    rows,
    counts: diffCounts(rows),
    wordRanges: pairWordRanges(rows),
  };
}

/**
 * Splits a diff/patch fence body into one or more rendered sections.
 */
export function parseDiffFenceSections(
  code: string,
  info?: string,
): DiffFenceSection[] {
  const fallbackPath = diffInfoPath(info);
  const rawLines = code.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n");
  if (rawLines.length === 1 && rawLines[0] === "") {
    return [buildSection(fallbackPath, [])];
  }

  // Detect whether this fence has multi-file `diff --git` or `---`/`+++` headers.
  const hasGitHeaders = rawLines.some((l) => l.startsWith("diff --git "));
  const hasFileHeaders =
    hasGitHeaders ||
    rawLines.some(
      (l, idx) =>
        l.startsWith("--- ") && (rawLines[idx + 1] ?? "").startsWith("+++ "),
    );

  if (!hasFileHeaders) {
    // Headerless diff fence (or hunk-only snippet): every line is classified directly.
    const rows: DiffRow[] = [];
    let oldLine: number | undefined;
    let newLine: number | undefined;
    for (const line of rawLines) {
      const hunk = HUNK_RE.exec(line);
      if (hunk) {
        oldLine = Number(hunk[1]);
        newLine = Number(hunk[2]);
        rows.push({ kind: "meta", text: line });
        continue;
      }
      if (line.startsWith("\\")) {
        rows.push({ kind: "meta", text: line });
      } else if (line.startsWith("+")) {
        rows.push({
          kind: "add",
          ...(newLine !== undefined ? { lineNum: newLine++ } : {}),
          text: line.slice(1),
        });
      } else if (line.startsWith("-")) {
        rows.push({
          kind: "del",
          ...(oldLine !== undefined ? { lineNum: oldLine++ } : {}),
          text: line.slice(1),
        });
      } else if (line.startsWith(" ")) {
        rows.push({
          kind: "ctx",
          ...(newLine !== undefined ? { lineNum: newLine++ } : {}),
          text: line.slice(1),
        });
        if (oldLine !== undefined) oldLine++;
      } else {
        rows.push({
          kind: "ctx",
          ...(newLine !== undefined ? { lineNum: newLine++ } : {}),
          text: line,
        });
        if (oldLine !== undefined) oldLine++;
      }
    }
    return [buildSection(fallbackPath, rows)];
  }

  // Split into sections by `diff --git ` or `--- ` + `+++ ` boundaries.
  const chunks: string[][] = [];
  let current: string[] = [];
  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i] ?? "";
    const startsNew =
      line.startsWith("diff --git ") ||
      (!hasGitHeaders &&
        line.startsWith("--- ") &&
        (rawLines[i + 1] ?? "").startsWith("+++ ") &&
        current.length > 0);
    if (startsNew && current.length > 0) {
      chunks.push(current);
      current = [];
    }
    current.push(line);
  }
  if (current.length > 0) chunks.push(current);

  const sections: DiffFenceSection[] = [];
  for (const chunk of chunks) {
    let sectionPath: string | undefined;
    let oldHeaderPath: string | undefined;
    const rows: DiffRow[] = [];
    let inHunk = false;
    let oldLine: number | undefined;
    let newLine: number | undefined;

    for (let i = 0; i < chunk.length; i++) {
      const line = chunk[i] ?? "";
      if (!inHunk) {
        if (line.startsWith("diff --git ")) {
          sectionPath = gitHeaderPath(line) ?? sectionPath;
          continue;
        }
        if (line.startsWith("--- ")) {
          oldHeaderPath = cleanDiffPath(line.slice(4));
          continue;
        }
        if (line.startsWith("+++ ")) {
          const newPath = cleanDiffPath(line.slice(4));
          sectionPath = newPath ?? oldHeaderPath ?? sectionPath;
          continue;
        }
        if (
          line.startsWith("index ") ||
          line.startsWith("old mode ") ||
          line.startsWith("new mode ") ||
          line.startsWith("new file mode ") ||
          line.startsWith("deleted file mode ") ||
          line.startsWith("similarity index ") ||
          line.startsWith("rename from ") ||
          line.startsWith("rename to ")
        ) {
          continue;
        }
        const hunk = HUNK_RE.exec(line);
        if (hunk) {
          inHunk = true;
          oldLine = Number(hunk[1]);
          newLine = Number(hunk[2]);
          rows.push({ kind: "meta", text: line });
          continue;
        }
        if (line.startsWith("Binary files ")) {
          rows.push({ kind: "meta", text: line });
          continue;
        }
        // Tolerate headerless +/- lines directly after ---/+++ with no @@ hunk header.
        if (line.startsWith("+")) {
          rows.push({ kind: "add", text: line.slice(1) });
          continue;
        }
        if (line.startsWith("-")) {
          rows.push({ kind: "del", text: line.slice(1) });
          continue;
        }
        continue;
      }

      const hunk = HUNK_RE.exec(line);
      if (hunk) {
        oldLine = Number(hunk[1]);
        newLine = Number(hunk[2]);
        rows.push({ kind: "meta", text: line });
      } else if (line.startsWith("\\")) {
        rows.push({ kind: "meta", text: line });
      } else if (line.startsWith("+")) {
        rows.push({
          kind: "add",
          ...(newLine !== undefined ? { lineNum: newLine++ } : {}),
          text: line.slice(1),
        });
      } else if (line.startsWith("-")) {
        rows.push({
          kind: "del",
          ...(oldLine !== undefined ? { lineNum: oldLine++ } : {}),
          text: line.slice(1),
        });
      } else {
        rows.push({
          kind: "ctx",
          ...(newLine !== undefined ? { lineNum: newLine++ } : {}),
          text: line.startsWith(" ") ? line.slice(1) : line,
        });
        if (oldLine !== undefined) oldLine++;
      }
    }

    const resolvedPath =
      sectionPath ?? oldHeaderPath ?? (chunks.length === 1 ? fallbackPath : undefined);
    sections.push(buildSection(resolvedPath, rows));
  }

  return sections;
}
