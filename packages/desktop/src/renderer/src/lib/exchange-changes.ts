import { isReplyWrite } from "@omp-ui/core/out-replies";
import { strField } from "./fields";
import { diffCounts, type DiffRow } from "./omp-diff";
import { pathFromArgs } from "./tool-groups";
import type { RenderItem, ToolItem } from "./transcript";

const URI_SCHEME_RE = /^[a-z][a-z0-9+.-]*:\/\//i;
const WRITE_TOOL_NAMES = new Set(["write", "write_file", "create_file"]);
const EDIT_TOOL_NAMES = new Set(["edit", "edit_file", "patch"]);

/** Cache synthesized rows per ToolItem so repeated scans stay zero-allocation. */
const syntheticDiffCache = new WeakMap<ToolItem, DiffRow[]>();

function splitLines(text: string): string[] {
  if (text === "") return [];
  const stripped = text.endsWith("\r\n")
    ? text.slice(0, -2)
    : text.endsWith("\n")
      ? text.slice(0, -1)
      : text;
  return stripped === "" ? [] : stripped.split(/\r?\n/);
}

/**
 * Extracts diff entries from a tool item. Tools that ship `details.diff` (such
 * as `edit` and vault writes) pass their rows through by reference; a
 * multi-file `edit` result carries `perFileDiffs` instead — one entry per
 * touched file. Completed `write` calls in omp often omit `details.diff` and
 * carry the written file in `args.content` — synthesize numbered `add` rows so
 * newly written files appear in the end-of-turn card and Diff pane (#1429).
 * Virtual URIs (`out://`, `local://`, `artifact://`) and failed/in-flight
 * writes are excluded.
 */
export function entryFromTool(item: ToolItem): ExchangeChangeEntry[] {
  if (item.perFileDiffs !== undefined) {
    return item.perFileDiffs.map((f, i) => ({
      itemId: `${item.id}#${i}`,
      path: URI_SCHEME_RE.test(f.path) ? undefined : f.path,
      op: f.op,
      rows: f.rows,
    }));
  }
  if (item.diff !== undefined) {
    return [
      {
        itemId: item.id,
        path: item.path ?? pathFromArgs(item.args),
        op: item.op,
        rows: item.diff,
      },
    ];
  }
  if (item.status !== "done") return [];

  const toolName = item.name.toLowerCase();
  const targetPath = item.path ?? pathFromArgs(item.args);
  if (!targetPath || URI_SCHEME_RE.test(targetPath)) return [];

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
        itemId: item.id,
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
        itemId: item.id,
        path: targetPath,
        op: item.op ?? "update",
        rows,
      },
    ];
  }

  return [];
}

/** One diff-bearing tool card folded into an exchange's change rollup. */
export interface ExchangeChangeEntry {
  itemId: string;
  /** The spawned agent whose transcript this entry was read from (#1653);
   *  set only on child entries merged in by lib/subagent-changes.ts. */
  spawnId?: string;
  path?: string;
  op?: string;
  /** Shared by reference with the tool item — never cloned. */
  rows: DiffRow[];
}

/** The receipt payload for one exchange: every diff card between two user prompts. */
export interface ExchangeChanges {
  /** The last content item before the next user prompt (or the tail), the key's twin. */
  anchorId: string;
  entries: ExchangeChangeEntry[];
  files: number;
}

/** One unique file edited during an exchange, aggregating all tool cards that touched it (#1429). */
export interface ExchangeFileSummary {
  /** Grouping key: the file path, or `"diff"` for an anonymous diff card. */
  key: string;
  /** File path as reported by the tool, or undefined when anonymous. */
  path?: string;
  /** Dominant file operation across the exchange (create, delete, or update/modified). */
  op?: string;
  /** Summed line additions across all entries touching this file. */
  added: number;
  /** Summed line deletions across all entries touching this file. */
  removed: number;
  /** Chronological tool entries touching this file. */
  entries: ExchangeChangeEntry[];
}

/**
 * Groups an exchange's diff entries by unique file path, preserving first-seen
 * file order and summing per-file +/− line counts. Called lazily inside
 * rendered cards and the Diff pane, never during the full-transcript scan.
 */
export function groupExchangeFiles(changes: ExchangeChanges): ExchangeFileSummary[] {
  const byKey = new Map<string, ExchangeFileSummary>();
  for (const entry of changes.entries) {
    const key = entry.path ?? "diff";
    const counts = diffCounts(entry.rows);
    const existing = byKey.get(key);
    if (existing === undefined) {
      byKey.set(key, {
        key,
        path: entry.path,
        op: entry.op,
        added: counts.added,
        removed: counts.removed,
        entries: [entry],
      });
    } else {
      existing.added += counts.added;
      existing.removed += counts.removed;
      existing.entries.push(entry);
      if (entry.op === "delete") {
        existing.op = "delete";
      } else if (existing.op !== "create" && entry.op !== undefined) {
        existing.op = entry.op;
      }
    }
  }
  return [...byKey.values()];
}

/**
 * Splits a file path into prominent basename + muted directory path, stripping
 * a matching `projectCwd` prefix so paths stay concise inside cards and lists.
 */
export function splitDisplayPath(
  filePath: string | undefined,
  projectCwd?: string,
): { base: string; dir: string; full: string } {
  const raw = filePath ?? "diff";
  const normalized = raw.replace(/\\/g, "/");
  let shown = normalized;
  if (projectCwd) {
    const prefix = projectCwd.replace(/\\/g, "/").replace(/\/+$/, "");
    if (prefix.length > 0 && normalized.startsWith(`${prefix}/`)) {
      shown = normalized.slice(prefix.length + 1);
    }
  }
  const cut = shown.lastIndexOf("/");
  if (cut === -1) return { base: shown, dir: "", full: raw };
  return {
    base: shown.slice(cut + 1),
    dir: shown.slice(0, cut),
    full: raw,
  };
}

/**
 * The +/− line totals for one exchange, counted on demand (performance plan
 * Phase 2). Walking every row of every diff card is O(history) per stream
 * commit when done eagerly inside the scan; at most a couple of receipts are
 * rendered, so the readers call this for just their own exchange and the
 * per-tick counting is bounded by what is on screen. `files` stays eager: it
 * counts cards, not rows.
 */
export function exchangeTotals(changes: ExchangeChanges): {
  added: number;
  removed: number;
} {
  let added = 0;
  let removed = 0;
  for (const entry of changes.entries) {
    const counts = diffCounts(entry.rows);
    added += counts.added;
    removed += counts.removed;
  }
  return { added, removed };
}

/**
 * Fold every diff-bearing tool card into the exchange it belongs to (issue #933).
 * A `user` item opens a new exchange; a `tool` item carrying `diff` (vault write
 * cards included — same rule) joins the running rollup; the exchange is keyed by
 * its anchor, the last content item before the next user prompt or the tail.
 * Ambient rows (marker/notice/irc) never close an exchange and never become the
 * anchor — the same rule as opensExchange. An exchange with no diff-bearing card
 * gets no map entry at all. A card without a path counts once as a single
 * pseudo-file ("diff"); zero-row entries still count as a file. Rows are
 * aliased, never copied — callers must treat them as read-only.
 *
 * `spawnChanges` (issue #1653) carries each spawned agent's own edit entries,
 * keyed by the host card's toolCallId: a `task` card whose spawns were read
 * contributes its children's entries too, attributed to the exchange that
 * asked for them — no timestamp guessing. An id repeating across cards counts
 * on each card that started it; line totals follow for free because readers
 * count them lazily over `entries`.
 */
export function summarizeExchanges(
  items: readonly RenderItem[],
  spawnChanges?: ReadonlyMap<string, ExchangeChangeEntry[]>,
): Map<string, ExchangeChanges> {
  const map = new Map<string, ExchangeChanges>();
  let entries: ExchangeChangeEntry[] = [];
  let anchorId: string | null = null;

  const flush = (): void => {
    if (entries.length === 0 || anchorId === null) return;
    const paths = new Set<string>();
    let anonymous = false;
    for (const entry of entries) {
      if (entry.path === undefined) anonymous = true;
      else paths.add(entry.path);
    }
    // Line totals are deliberately absent (Phase 2): row counting moves to
    // exchangeTotals, which the rendered receipts call for their own entry
    // list only. Paths and file counts stay here — card-scale, not row-scale.
    map.set(anchorId, {
      anchorId,
      entries,
      files: paths.size + (anonymous ? 1 : 0),
    });
  };

  for (const item of items) {
    if (item.kind === "user") {
      flush();
      entries = [];
      anchorId = null;
      continue;
    }
    if (item.kind !== "marker" && item.kind !== "notice" && item.kind !== "irc") {
      anchorId = item.id;
    }
    if (item.kind === "tool") {
      entries.push(...entryFromTool(item));
      if (spawnChanges !== undefined) {
        const spawned = spawnChanges.get(item.toolCallId);
        if (spawned !== undefined) entries.push(...spawned);
      }
    }
  }
  flush();
  return map;
}

function sameExchangeChanges(a: ExchangeChanges, b: ExchangeChanges): boolean {
  if (a === b) return true;
  if (a.anchorId !== b.anchorId || a.files !== b.files || a.entries.length !== b.entries.length) {
    return false;
  }
  for (let i = 0; i < a.entries.length; i += 1) {
    const ae = a.entries[i]!;
    const be = b.entries[i]!;
    if (
      ae.itemId !== be.itemId ||
      ae.spawnId !== be.spawnId ||
      ae.path !== be.path ||
      ae.op !== be.op ||
      ae.rows !== be.rows
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Reuses prior `ExchangeChanges` object references whenever an exchange's
 * derived rollup is structurally identical, keeping memoized receipt cards
 * from re-rendering during streaming ticks on later exchanges.
 */
export function reuseEqualExchangeChanges(
  prev: ReadonlyMap<string, ExchangeChanges> | null,
  next: Map<string, ExchangeChanges>,
): Map<string, ExchangeChanges> {
  if (prev === null || prev.size === 0 || next.size === 0) return next;
  let allSame = prev.size === next.size;
  for (const [anchorId, nextChanges] of next) {
    const prevChanges = prev.get(anchorId);
    if (prevChanges !== undefined && sameExchangeChanges(prevChanges, nextChanges)) {
      next.set(anchorId, prevChanges);
    } else {
      allSame = false;
    }
  }
  return allSame && prev instanceof Map ? prev : next;
}
