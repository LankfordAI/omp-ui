import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import {
  normalizeAnnotationComment,
  normalizeAnnotationQuote,
  withAnnotationContext,
  type Annotation,
} from "./annotations";
import { computeDualLineNumbers, type DiffFile, type DiffRow, type DualLineNum } from "./diff-rows";
import { GUEST_MAX_MESSAGE_CHARS, REVIEW_PROSE } from "./native-share";
import type { BranchDiff } from "./types";

export type ReviewSource =
  | { kind: "branch"; path: string }
  | { kind: "turn"; toolCallId: string; spawnId: string | null; fileIndex: number };

export interface ReviewRange {
  source: ReviewSource;
  revision: string;
  side: "old" | "new";
  firstRow: number;
  lastRow: number;
  startLine: number;
  endLine: number;
  quoteHash: string;
}

export interface ReviewAnchor extends ReviewRange {
  path: string;
  quote: string | null;
  status: "current" | "outdated" | "unavailable";
}

/** Owner-only identity. This never travels in a public snapshot. */
export interface ReviewBinding {
  runtimeKey: string;
  sessionId: string;
  root: string;
}

export interface ReviewResolution {
  binding: ReviewBinding;
  results: (Pick<ReviewAnchor, "path" | "quote" | "status"> & { fingerprint?: string })[];
}

export type ReviewEdit = { epoch: string; opId: string } & (
  | { kind: "post"; range: ReviewRange; text: string }
  | { kind: "reply"; threadId: string; text: string }
  | { kind: "resolve" | "reopen"; threadId: string; expectedVersion: number }
);

export interface ReviewAck {
  version: number;
  threadId: string;
  messageId?: string;
}

export interface ReviewAuthor {
  key: string;
  name: string;
  kind: "host" | "guest" | "member";
}

export interface ReviewMessage {
  id: string;
  author: ReviewAuthor;
  text: string;
  atMs: number;
}

export interface ReviewThread {
  id: string;
  version: number;
  anchor: ReviewAnchor;
  messages: ReviewMessage[];
  resolved: boolean;
  changedBy: ReviewAuthor;
  changedAtMs: number;
}

export interface ReviewSnapshot {
  epoch: string;
  version: number;
  threads: ReviewThread[];
}

export interface ReviewSelection {
  epoch: string;
  messageIds: string[];
  previewHash: string;
}

const encoder = new TextEncoder();

export function reviewHash(text: string): string {
  return bytesToHex(sha256(encoder.encode(text)));
}

type BranchIdentity = Pick<BranchDiff, "branch" | "baseRef" | "mergeBase">;
type BranchMeta = BranchIdentity & Pick<DiffFile, "renamedFrom" | "patch" | "untrackedText">;

// Diff rows are immutable for the lifetime of a tool item or parsed Branch entry.
// Keep only the most recent identity per row set, not the serialized patch tuple.
interface RevisionCache {
  op: string | undefined;
  meta: BranchMeta | null;
  revision: string;
}
const revisions = new WeakMap<readonly DiffRow[], RevisionCache>();

export function reviewRevision(
  rows: readonly DiffRow[],
  op: string | undefined,
  meta: BranchMeta | null,
): string {
  const hit = revisions.get(rows);
  if (hit && hit.op === op && hit.meta?.branch === meta?.branch && hit.meta?.baseRef === meta?.baseRef &&
      hit.meta?.mergeBase === meta?.mergeBase && hit.meta?.renamedFrom === meta?.renamedFrom &&
      hit.meta?.patch === meta?.patch && hit.meta?.untrackedText === meta?.untrackedText) {
    return hit.revision;
  }
  const revision = reviewHash(JSON.stringify([
    "review-v1", op ?? null,
    meta && [meta.branch, meta.baseRef, meta.mergeBase, meta.renamedFrom, meta.patch, meta.untrackedText],
    rows.map((row) => [row.kind, row.lineNum, row.text]),
  ]));
  revisions.set(rows, { op, meta, revision });
  return revision;
}

export function branchReviewRevision(file: DiffFile, branch: BranchIdentity): string {
  return reviewRevision(file.rows, file.op, {
    branch: branch.branch,
    baseRef: branch.baseRef,
    mergeBase: branch.mergeBase,
    renamedFrom: file.renamedFrom,
    patch: file.patch,
    untrackedText: file.untrackedText,
  });
}

export function sameReviewSource(a: ReviewSource, b: ReviewSource): boolean {
  if (a.kind === "branch") return b.kind === "branch" && a.path === b.path;
  return b.kind === "turn" && a.toolCallId === b.toolCallId && a.spawnId === b.spawnId && a.fileIndex === b.fileIndex;
}

export function sameReviewRange(a: ReviewRange, b: ReviewRange): boolean {
  return sameReviewSource(a.source, b.source) && a.revision === b.revision && a.side === b.side &&
    a.firstRow === b.firstRow && a.lastRow === b.lastRow && a.startLine === b.startLine &&
    a.endLine === b.endLine && a.quoteHash === b.quoteHash;
}

const lineNumbers = new WeakMap<readonly DiffRow[], DualLineNum[]>();

/** Ordinary diffs are strictly increasing on each side. For non-monotone
 *  tool output, withhold repeated numbers rather than choosing a match. */
function removeAmbiguousNumbers(dual: DualLineNum[], key: keyof DualLineNum): void {
  let previous = 0;
  for (const pair of dual) {
    const n = pair[key];
    if (n === undefined) continue;
    if (n <= previous) {
      const seen = new Map<number, DualLineNum>();
      for (const candidate of dual) {
        const line = candidate[key];
        if (line === undefined) continue;
        const first = seen.get(line);
        if (!first) seen.set(line, candidate);
        else {
          delete first[key];
          delete candidate[key];
        }
      }
      return;
    }
    previous = n;
  }
}

/** Endpoints are original row indices, never indices into an expanded or split view. */
export function reviewRange(
  rows: readonly DiffRow[],
  source: ReviewSource,
  revision: string,
  side: ReviewRange["side"],
  from: number,
  to: number,
): { range: ReviewRange; quote: string } {
  const firstRow = Math.min(from, to);
  const lastRow = Math.max(from, to);
  if (!Number.isSafeInteger(firstRow) || !Number.isSafeInteger(lastRow) || firstRow < 0 || lastRow >= rows.length) {
    throw new Error("Select original diff lines, not expanded context.");
  }
  let dual = lineNumbers.get(rows);
  if (!dual) {
    dual = computeDualLineNumbers(rows);
    removeAmbiguousNumbers(dual, "oldNum");
    removeAmbiguousNumbers(dual, "newNum");
    lineNumbers.set(rows, dual);
  }
  const key = side === "old" ? "oldNum" : "newNum";
  const opposite = side === "old" ? "add" : "del";
  const lines: string[] = [];
  let startLine = 0;
  let units = 0;
  for (let i = firstRow; i <= lastRow; i++) {
    const row = rows[i]!;
    if (row.kind === "meta") throw new Error("Select lines within one hunk, without metadata.");
    if (row.kind === opposite) {
      if (i === firstRow || i === lastRow) throw new Error("Select both endpoints on the same side.");
      continue;
    }
    const line = dual[i]![key];
    if (line === undefined || !Number.isSafeInteger(line) || line < 1 || row.lineNum === undefined ||
        row.lineNum !== (row.kind === "del" ? dual[i]!.oldNum : dual[i]!.newNum)) {
      throw new Error("Select lines with unambiguous line numbers.");
    }
    if (!lines.length) startLine = line;
    if (line !== startLine + lines.length) throw new Error("Select consecutive lines on one side.");
    units += row.text.length + 1 + (lines.length ? 1 : 0);
    if (lines.length >= 100 || units > 8192) throw new Error("Select at most 100 lines and 8,192 characters.");
    lines.push((row.kind === "del" ? "-" : row.kind === "add" ? "+" : " ") + row.text);
  }
  const endLine = startLine + lines.length - 1;
  const quote = lines.join("\n");
  return {
    range: { source, revision, side, firstRow, lastRow, startLine, endLine, quoteHash: reviewHash(quote) },
    quote,
  };
}

/** Serialize only the requested messages, in host acceptance order within each thread. */
export function reviewBody(snapshot: ReviewSnapshot, messageIds: readonly string[]): string {
  const selected = new Set(messageIds);
  if (!selected.size || selected.size > 50 || selected.size !== messageIds.length) {
    throw new Error("Select 1–50 distinct review messages.");
  }
  const annotations: Annotation[] = [];
  for (const { anchor, messages, resolved } of snapshot.threads) {
    for (const message of messages) {
      if (!selected.delete(message.id)) continue;
      if (anchor.status === "unavailable" || !anchor.path || (anchor.status === "current" && !anchor.quote)) {
        throw new Error("Remove unavailable feedback before sending.");
      }
      const source = anchor.source.kind === "branch" ? "Branch" : "Turn";
      const lines = `${anchor.side} ${anchor.startLine}–${anchor.endLine}`;
      const status = resolved ? "Resolved" : "Open";
      const heading = `${anchor.path} · ${source} · ${lines} · ${anchor.revision.slice(0, 12)} · ${status}`;
      const code = anchor.status === "outdated" ? "Outdated — original code omitted" : anchor.quote;
      const { name, key } = message.author;
      annotations.push({
        quote: normalizeAnnotationQuote(`${heading}\n${code}`),
        comment: normalizeAnnotationComment(`[${name} · ${key}] ${message.text}`),
      });
    }
  }
  if (selected.size) throw new Error("Selected feedback is missing. Refresh the review.");
  // Idle omp can expand file mentions even inside an annotation. Keep the
  // visible text while breaking the mention token in both comments and code.
  const body = withAnnotationContext(REVIEW_PROSE, annotations).replaceAll("@", "@\u200b");
  if (body.length > GUEST_MAX_MESSAGE_CHARS) throw new Error("Review is too large. Select fewer messages.");
  return body;
}
