import type { ThemedToken } from "shiki/core";
import { normalizeAnnotationComment, normalizeAnnotationQuote, type Annotation } from "@omp-ui/core/annotations";

import { hunkStarts, type DiffRow, type DualLineNum } from "@omp-ui/core/diff-rows";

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
