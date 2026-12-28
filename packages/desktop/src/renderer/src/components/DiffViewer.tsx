import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import type { ThemedToken } from "shiki/core";
import { reviewRange, sameReviewSource, type ReviewRange, type ReviewSource } from "@omp-ui/core/native-share-review";
import { ReviewDiscussion, ReviewEditor, type InlineReview } from "./diff-pane/ReviewDiscussion";
import { cn } from "../lib/cn";
import { HIGHLIGHT_CHAR_CAP, langFromPath, useHighlightTokens } from "../lib/highlight";
import { computeDualLineNumbers, diffCounts, type DiffRow, type DualLineNum } from "@omp-ui/core/diff-rows";
import { computeDiffGaps, findHunkIndices, pairWordRanges, rowSegments, type DiffGap, type DiffLineComment, type DiffSegment } from "../lib/omp-diff";
import { useStore } from "../store";
import { FileIcon } from "./FileIcon";
import {
  Button,
  Chevron,
  Chip,
  Collapsible,
  CopyButton,
  ICON_STROKE,
  IconButton,
  type Tone,
} from "./ui";

const ROW_CLASS: Record<DiffRow["kind"], string> = {
  add: "border-signal-dim bg-signal-wash text-signal",
  del: "border-rose-dim bg-rose-wash text-rose",
  ctx: "border-transparent text-ink-dim",
  meta: "border-transparent bg-sunken italic text-ink-faint",
};

const EMPH_CLASS: Partial<Record<DiffRow["kind"], string>> = {
  add: "rounded-sm bg-signal-dim/20",
  del: "rounded-sm bg-rose-dim/20",
};

const SIGN: Record<DiffRow["kind"], string> = { add: "+", del: "-", ctx: " ", meta: " " };

const OP_LABEL: Partial<Record<string, string>> = {
  create: "create",
  update: "update",
  modified: "modified",
  delete: "delete",
  write: "write",
};

const EXPAND_STEP = 20;

/** Operation chip; an unknown op is data and prints as-is. */
export function OpChip({ op }: { op: string | undefined }) {
  if (!op) return null;
  // Rose for delete: destructive (ADR-0004).
  const tone: Tone = op === "create" ? "signal" : op === "delete" ? "rose" : "neutral";
  return <Chip tone={tone}>{OP_LABEL[op] ?? op}</Chip>;
}

interface ExpandedContextLine {
  oldNum: number;
  newNum: number;
  text: string;
}

interface GapExpansionState {
  /** Lines expanded downward from the top of the gap. */
  top: ExpandedContextLine[];
  /** Lines expanded upward from the bottom of the gap. */
  bottom: ExpandedContextLine[];
  loading?: boolean;
  unavailable?: boolean;
}

interface LeadingExpansionState {
  lines: ExpandedContextLine[];
  loading?: boolean;
  unavailable?: boolean;
}

/** One line in the effective display stream (base diff rows + spliced expanded context). */
interface DisplayRow {
  /** Stable key for React & comment anchoring. */
  key: string;
  row: DiffRow;
  oldNum?: number;
  newNum?: number;
  /** Index into the original `rows` array, or -1 for dynamically expanded context. */
  baseIndex: number;
  /** Non-null on collapsed hunk boundaries. */
  gap?: DiffGap;
  /** Remaining unexpanded gap bounds (adjusted as top/bottom slices expand). */
  gapRemaining?: {
    count: number;
    oldStart: number;
    oldEnd: number;
    newStart: number;
    newEnd: number;
  };
  /** True for context lines fetched on demand from disk. */
  expanded?: boolean;
}

interface CommentDraft {
  anchor: string;
  end: string;
  side: ReviewRange["side"];
  endSide: ReviewRange["side"];
  rows: DiffRow[];
  epoch?: string;
  source?: ReviewSource;
  revision?: string;
}

interface PostedCommentNote {
  afterIdx: number;
  startLine: number;
  endLine: number;
  comment: string;
}

/** Below this measured scroller width (~48rem) the split columns get too
 *  narrow to read, so the viewer silently renders unified regardless of the
 *  global preference. */
const SPLIT_MIN_WIDTH_PX = 768;

/* ------------------------------------------------------------------- icons */

function IconUnified() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className="size-3.5" {...ICON_STROKE}>
      <path d="M2.5 4h11M2.5 8h11M2.5 12h11" />
    </svg>
  );
}

function IconSplit() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className="size-3.5" {...ICON_STROKE}>
      <path d="M2.5 4h4.6M8.9 4h4.6M2.5 8h4.6M8.9 8h4.6M2.5 12h4.6M8.9 12h4.6" />
    </svg>
  );
}

function IconWrap() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className="size-3.5" {...ICON_STROKE}>
      <path d="M2.5 4h11M2.5 8h8.5a2 2 0 0 1 0 4H8.5" />
      <path d="M10.2 10.3L8.5 12l1.7 1.7M2.5 12h3.5" />
    </svg>
  );
}

function IconArrowUp() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className="size-3" {...ICON_STROKE}>
      <path d="M8 12.5V3.5M4.5 7L8 3.5 11.5 7" />
    </svg>
  );
}

function IconArrowDown() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className="size-3" {...ICON_STROKE}>
      <path d="M8 3.5v9M4.5 9L8 12.5 11.5 9" />
    </svg>
  );
}

function IconCheckSmall() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className="size-3" {...ICON_STROKE}>
      <path d="M3.5 8.5l3 3 6-6.5" />
    </svg>
  );
}

/* --------------------------------------------------------------- split map */

type SplitLine =
  | { kind: "pair"; left: number; right: number }
  | { kind: "del" | "add" | "ctx" | "meta"; row: number };

function toSplitLines(rows: readonly DisplayRow[]): SplitLine[] {
  const out: SplitLine[] = [];
  let i = 0;
  while (i < rows.length) {
    if (rows[i]?.row.kind !== "del") {
      out.push({ kind: rows[i]!.row.kind, row: i });
      i++;
      continue;
    }
    const delStart = i;
    while (rows[i]?.row.kind === "del") i++;
    const addStart = i;
    while (rows[i]?.row.kind === "add") i++;
    const pairs = Math.min(addStart - delStart, i - addStart);
    for (let k = 0; k < pairs; k++) out.push({ kind: "pair", left: delStart + k, right: addStart + k });
    for (let k = delStart + pairs; k < addStart; k++) out.push({ kind: "del", row: k });
    for (let k = addStart + pairs; k < i; k++) out.push({ kind: "add", row: k });
  }
  return out;
}

/* --------------------------------------------------------------- row cells */

function CodeSegments({
  row,
  segments,
  wrap,
}: {
  row: DiffRow;
  segments: DiffSegment[];
  wrap: boolean;
}) {
  const emph = EMPH_CLASS[row.kind];
  return (
    <span className={cn(wrap ? "min-w-0 flex-1 whitespace-pre-wrap break-words pr-3" : "whitespace-pre pr-3")}>
      {segments.map((seg, i) => (
        <span
          key={i}
          className={seg.emph ? emph : undefined}
          style={seg.color ? { color: seg.color } : undefined}
        >
          {seg.text}
        </span>
      ))}
    </span>
  );
}

type CommentEvent = MouseEvent<HTMLButtonElement> | KeyboardEvent<HTMLButtonElement>;

function CommentTrigger({
  lineNum,
  selected,
  onClick,
}: {
  lineNum: number | undefined;
  selected: boolean;
  onClick: (e: CommentEvent) => void;
}) {
  return (
    <button
      type="button"
      aria-label={lineNum !== undefined ? `Comment on line ${lineNum}` : "Comment on line"}
      title="Add review comment (Shift+click or Shift+Enter for range)"
      onClick={onClick}
      onKeyDown={(e) => {
        if (e.key === "Enter" && e.shiftKey) {
          e.preventDefault();
          onClick(e);
        }
      }}
      className={cn(
        "absolute left-0.5 top-1/2 -translate-y-1/2 inline-flex size-4 shrink-0 items-center justify-center rounded text-[11px] font-semibold leading-none transition-opacity",
        selected
          ? "bg-iris text-void opacity-100"
          : "bg-iris/90 text-void opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 hover:bg-iris",
      )}
    >
      +
    </button>
  );
}

/** Unified row with dual old/new line number gutters (collapsing an absent side) and floating hover comment trigger. */
function UnifiedRow({
  item,
  segments,
  wrap,
  showOldCol,
  showNewCol,
  commentable,
  selected,
  onStartComment,
  hunkIndex,
}: {
  item: DisplayRow;
  segments: DiffSegment[];
  wrap: boolean;
  showOldCol: boolean;
  showNewCol: boolean;
  commentable: boolean;
  selected: boolean;
  onStartComment?: (e: CommentEvent) => void;
  hunkIndex?: number;
}) {
  const { row, oldNum, newNum } = item;
  const isMeta = row.kind === "meta";
  const singleCol = showOldCol !== showNewCol;
  return (
    <div
      data-hunk-index={hunkIndex}
      data-review-row={item.key}
      className={cn(
        "group/row flex border-l-2",
        ROW_CLASS[row.kind],
        selected && "border-l-iris bg-iris-wash",
        item.expanded && "bg-surface/35",
      )}
    >
      <span className="relative flex shrink-0 select-none items-center border-r border-line-soft/50 bg-void/15 pl-1 pr-2 text-right tabular-nums text-ink-faint/80">
        {commentable && !isMeta && onStartComment !== undefined && (
          <CommentTrigger lineNum={newNum ?? oldNum} selected={selected} onClick={onStartComment} />
        )}
        {showOldCol && (
          <span className={cn(singleCol ? "w-9" : "w-8 pr-1.5")}>{oldNum ?? ""}</span>
        )}
        {showNewCol && (
          <span className={cn(singleCol ? "w-9" : "w-8")}>{newNum ?? ""}</span>
        )}
      </span>
      <span className="select-none pl-2 pr-1.5 opacity-70">{SIGN[row.kind]}</span>
      <CodeSegments row={row} segments={segments} wrap={wrap} />
    </div>
  );
}

/** One half-width column of a split line; shows the side's own line number. */
function SplitCell({
  row,
  lineNum,
  segments,
  wash,
  wrap,
  divider,
  commentable,
  selected,
  onStartComment,
}: {
  row: DiffRow;
  lineNum?: number;
  segments: DiffSegment[];
  wash: string;
  wrap: boolean;
  divider?: boolean;
  commentable?: boolean;
  selected?: boolean;
  onStartComment?: (e: CommentEvent) => void;
}) {
  return (
    <div
      className={cn(
        "group/row flex min-w-0 flex-1 border-l-2",
        wash,
        selected && "border-l-iris bg-iris-wash",
        divider && "border-r border-line-soft/60",
      )}
    >
      <span className="relative flex shrink-0 select-none items-center border-r border-line-soft/40 bg-void/15 pl-1 pr-2 text-right tabular-nums text-ink-faint/80">
        {commentable && onStartComment !== undefined && (
          <CommentTrigger lineNum={lineNum} selected={selected === true} onClick={onStartComment} />
        )}
        <span className="w-9">{lineNum ?? ""}</span>
      </span>
      <span className="select-none pl-1.5 pr-1 opacity-70">{SIGN[row.kind]}</span>
      <CodeSegments row={row} segments={segments} wrap={wrap} />
    </div>
  );
}

const BLANK_ROW: DiffRow = { kind: "ctx", text: "" };
const BLANK_SEGMENTS: DiffSegment[] = [{ text: "", emph: false }];

/** Static or interactive collapsed gap rule between hunks. */
function CollapsedRule({
  label,
  header,
  canExpand,
  remaining,
  loading,
  unavailable,
  onExpandDown,
  onExpandUp,
  onExpandAll,
}: {
  label: string;
  header: string;
  canExpand: boolean;
  remaining: number;
  loading?: boolean;
  unavailable?: boolean;
  onExpandDown?: () => void;
  onExpandUp?: () => void;
  onExpandAll?: () => void;
}) {
  if (!canExpand || unavailable) {
    return (
      <div className={cn("flex items-center gap-3 border-l-2 py-0.5", ROW_CLASS.meta)} title={header}>
        <span className="h-px flex-1 bg-line" />
        <span>{label}</span>
        <span className="h-px flex-1 bg-line" />
      </div>
    );
  }
  return (
    <div
      className={cn(
        "flex items-center gap-2 border-l-2 border-y border-line-soft/60 bg-surface/60 px-2 py-0.5 text-[11px] not-italic text-ink-dim",
      )}
      title={header}
    >
      <span className="h-px flex-1 bg-line-soft" />
      {loading ? (
        <span className="text-ink-faint">Loading context…</span>
      ) : remaining <= EXPAND_STEP ? (
        <button
          type="button"
          onClick={onExpandAll}
          className="inline-flex items-center gap-1 rounded px-2 py-0.5 font-sans text-xs text-ink-mid transition-colors hover:bg-hover hover:text-ink"
        >
          <span>{`Expand ${label}`}</span>
        </button>
      ) : (
        <span className="inline-flex items-center gap-1 font-sans">
          <button
            type="button"
            onClick={onExpandDown}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-ink-mid transition-colors hover:bg-hover hover:text-ink"
            title={`Show ${EXPAND_STEP} lines below previous hunk`}
          >
            <IconArrowDown />
            <span>{EXPAND_STEP}</span>
          </button>
          <button
            type="button"
            onClick={onExpandAll}
            className="rounded px-2 py-0.5 text-xs text-ink-dim transition-colors hover:bg-hover hover:text-ink"
          >
            {`Expand all (${remaining} lines)`}
          </button>
          <button
            type="button"
            onClick={onExpandUp}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-ink-mid transition-colors hover:bg-hover hover:text-ink"
            title={`Show ${EXPAND_STEP} lines above next hunk`}
          >
            <IconArrowUp />
            <span>{EXPAND_STEP}</span>
          </button>
        </span>
      )}
      <span className="h-px flex-1 bg-line-soft" />
    </div>
  );
}

/** Inline review comment form rendered beneath the selected diff line(s). */
function InlineCommentBox({
  path,
  startLine,
  endLine,
  onCancel,
  onSubmit,
}: {
  path: string;
  startLine: number;
  endLine: number;
  onCancel: () => void;
  onSubmit: (text: string) => void;
}) {
  const [text, setText] = useState("");
  const inputRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const submit = (): void => {
    const trimmed = text.trim();
    if (!trimmed) return;
    onSubmit(trimmed);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.key === "Escape") {
      e.preventDefault();
      onCancel();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      submit();
    }
  };

  const base = path.split(/[\\/]/).pop() ?? path;
  const loc = startLine === endLine ? `${base}:${startLine}` : `${base}:${startLine}–${endLine}`;

  return (
    <div className="border-y border-iris/35 bg-raised px-3 py-2 font-sans text-xs">
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <span className="font-mono text-[11px] text-iris">{loc}</span>
        <span className="text-[11px] text-ink-faint">Shift+click another line for a range</span>
      </div>
      <textarea
        ref={inputRef}
        rows={2}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKeyDown}
        placeholder="Leave review feedback for the agent…"
        className="w-full resize-y rounded-md border border-line bg-sunken px-2.5 py-1.5 text-xs text-ink placeholder:text-ink-faint focus:border-iris"
      />
      <div className="mt-1.5 flex items-center justify-end gap-1.5">
        <Button size="xs" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button size="xs" variant="solid" tone="iris" disabled={text.trim() === ""} onClick={submit}>
          Add to composer
        </Button>
      </div>
    </div>
  );
}

/* --------------------------------------------------------------- component */

export interface DiffViewerProps {
  rows: DiffRow[];
  path?: string;
  op?: string;
  /** Exact patch text for copy; falls back to rows rebuilt with sign prefixes. */
  patch?: string;
  renamedFrom?: string;
  binary?: boolean;
  /** Controlled open state (the Diff pane's expand/collapse all). Uncontrolled when undefined. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Initial state for the uncontrolled path; the closed default stays for
   *  callers without one (the Diff pane's multi-file scroll wall, #34). */
  defaultOpen?: boolean;
  /** Optional relative directory display hint (e.g. stripped of projectCwd). */
  displayPath?: string;
  /** Async reader for expanding collapsed unmodified context lines (#1430). */
  onLoadContext?: (startLine: number, endLine: number) => Promise<string[] | null>;
  /** Called when the user submits an inline line/range review comment (#1430). */
  onAddComment?: (comment: DiffLineComment) => void;
  review?: InlineReview;
  /** Optional viewed state synced with the Diff pane file list (#1430). */
  viewed?: boolean;
  onViewedChange?: (viewed: boolean) => void;
  /** Opens this file in the tab's built-in Editor pane (#1437). */
  onOpenFile?: () => void;
  /** Optional label for the open-file button (defaults to "Edit"; guests pass "View"). */
  openFileLabel?: string;
  /** Review-pane single-row sticky header posture (#1430). */
  headerVariant?: "default" | "review";
  /** Stick the file header to the top of its scroll container while open. */
  stickyHeader?: boolean;
}

export function DiffViewer(props: DiffViewerProps) {
  const {
    rows,
    path,
    displayPath,
    op,
    renamedFrom,
    binary,
    onLoadContext,
    onAddComment,
    viewed,
    onViewedChange,
    onOpenFile,
    openFileLabel,
    headerVariant = "default",
    stickyHeader = false,
  } = props;
  const { added, removed } = useMemo(() => diffCounts(rows), [rows]);
  const rebuilt = useMemo(
    () => rows.map((row) => (row.kind === "meta" ? row.text : `${SIGN[row.kind]}${row.text}`)).join("\n"),
    [rows],
  );
  const patch = props.patch ?? rebuilt;

  // Collapsed unless the caller opts into defaultOpen (issue #34): the branch
  // diff pane's multi-file scroll wall keeps the closed start.
  const [ownOpen, setOwnOpen] = useState(props.defaultOpen ?? false);
  const open = props.open ?? ownOpen;
  const setOpen = (v: boolean) => {
    if (props.open === undefined) setOwnOpen(v);
    props.onOpenChange?.(v);
  };

  const expandable = rows.length > 0;

  const dual = useMemo(() => computeDualLineNumbers(rows), [rows]);
  const gaps = useMemo(() => computeDiffGaps(rows, dual), [rows, dual]);
  const hunkIndices = useMemo(() => findHunkIndices(rows), [rows]);
  const [activeHunk, setActiveHunk] = useState(0);
  const bodyHostRef = useRef<HTMLDivElement>(null);

  const jumpToHunk = useCallback(
    (delta: number) => {
      if (hunkIndices.length === 0) return;
      const next = (activeHunk + delta + hunkIndices.length) % hunkIndices.length;
      setActiveHunk(next);
      const target = bodyHostRef.current?.querySelector<HTMLElement>(`[data-hunk-index="${next}"]`);
      if (target && typeof target.scrollIntoView === "function") {
        target.scrollIntoView({ block: "center", behavior: "smooth" });
      }
    },
    [activeHunk, hunkIndices.length],
  );

  // Global layout & wrap preferences: persisted by the store, never here.
  const layout = useStore((s) => s.diffViewLayout);
  const setLayout = useStore((s) => s.setDiffViewLayout);
  const wrap = useStore((s) => s.diffViewWrap);
  const setWrap = useStore((s) => s.setDiffViewWrap);

  const shown = displayPath ?? path ?? "diff";
  const cut = shown.lastIndexOf("/") + 1;
  const dir = shown.slice(0, cut);
  const base = shown.slice(cut);

  const hunkControl = open && expandable && hunkIndices.length > 1 && (
    <span className="flex shrink-0 items-center gap-0.5 text-[11px] tabular-nums text-ink-faint">
      <IconButton label="Previous hunk" onClick={() => jumpToHunk(-1)}>
        <IconArrowUp />
      </IconButton>
      <span className="px-0.5 font-mono">{`${Math.min(activeHunk + 1, hunkIndices.length)}/${hunkIndices.length}`}</span>
      <IconButton label="Next hunk" onClick={() => jumpToHunk(1)}>
        <IconArrowDown />
      </IconButton>
    </span>
  );

  const layoutControl = open && expandable && (
    <span className="flex shrink-0 items-center gap-0.5" role="group">
      <IconButton label="Wrap lines" pressed={wrap} onClick={() => setWrap(!wrap)}>
        <IconWrap />
      </IconButton>
      <IconButton label="Unified view" pressed={layout === "unified"} onClick={() => setLayout("unified")}>
        <IconUnified />
      </IconButton>
      <IconButton label="Split view" pressed={layout === "split"} onClick={() => setLayout("split")}>
        <IconSplit />
      </IconButton>
    </span>
  );

  const viewedControl = onViewedChange !== undefined && (
    <button
      type="button"
      role="checkbox"
      aria-checked={viewed === true}
      onClick={() => onViewedChange(!viewed)}
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors",
        viewed
          ? "border-signal-dim/60 bg-signal-wash text-signal"
          : "border-line bg-raised text-ink-dim hover:border-line-strong hover:text-ink",
      )}
    >
      <span
        className={cn(
          "flex size-3.5 items-center justify-center rounded-sm border",
          viewed ? "border-signal bg-signal text-void" : "border-line-strong bg-sunken",
        )}
      >
        {viewed && <IconCheckSmall />}
      </span>
      <span>Viewed</span>
    </button>
  );

  if (headerVariant === "review") {
    const dirTrimmed = dir.replace(/\/$/, "");
    return (
      <div
        className={cn(
          "rounded-lg border border-line bg-sunken",
          !stickyHeader && "overflow-hidden",
        )}
      >
        <div
          className={cn(
            "flex min-w-0 items-center gap-2 bg-raised/95 px-2.5 py-1.5",
            stickyHeader && "sticky top-0 z-10 rounded-t-lg backdrop-blur-xs",
            open && expandable ? "border-b border-line-soft" : "rounded-lg",
          )}
        >
          {expandable ? (
            <button
              type="button"
              aria-expanded={open}
              onClick={() => setOpen(!open)}
              className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden rounded px-1 -mx-1 py-0.5 text-left transition-colors hover:bg-hover/50 hover:text-ink"
              title={path}
            >
              <Chevron open={open} className="shrink-0 text-ink-faint" />
              <FileIcon path={path} />
              <span className="flex min-w-0 flex-1 items-baseline gap-1.5 overflow-hidden font-mono text-xs">
                <span className="truncate font-semibold text-ink">{base}</span>
                {dirTrimmed !== "" && (
                  <span className="min-w-0 shrink truncate text-ink-faint">{dirTrimmed}</span>
                )}
              </span>
              <span className="shrink-0">
                <OpChip op={op} />
              </span>
              {renamedFrom !== undefined && (
                <span className="hidden max-w-32 shrink-0 truncate font-mono text-[11px] text-ink-faint sm:inline" title={renamedFrom}>
                  {`← ${renamedFrom}`}
                </span>
              )}
              {binary && (
                <span className="shrink-0">
                  <Chip>Binary</Chip>
                </span>
              )}
              <span className="shrink-0 font-mono text-xs tabular-nums">
                <span className="text-signal">+{added}</span>{" "}
                <span className="text-rose">−{removed}</span>
              </span>
            </button>
          ) : (
            <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden text-left" title={path}>
              <FileIcon path={path} />
              <span className="flex min-w-0 flex-1 items-baseline gap-1.5 overflow-hidden font-mono text-xs">
                <span className="truncate font-semibold text-ink">{base}</span>
                {dirTrimmed !== "" && (
                  <span className="min-w-0 shrink truncate text-ink-faint">{dirTrimmed}</span>
                )}
              </span>
              <span className="shrink-0">
                <OpChip op={op} />
              </span>
              {renamedFrom !== undefined && (
                <>
                  <Chip>Renamed</Chip>
                  <span className="min-w-0 truncate font-mono text-xs text-ink-faint" title={renamedFrom}>
                    {`from ${renamedFrom}`}
                  </span>
                </>
              )}
              {binary && <Chip>Binary</Chip>}
            </div>
          )}
          <div className="flex shrink-0 items-center gap-1.5">
            {hunkControl}
            {onOpenFile !== undefined && (
              <button
                type="button"
                onClick={onOpenFile}
                title={openFileLabel ? "Open file (read-only)" : "Open file in editor"}
                className="rounded-md border border-line bg-raised px-2 py-0.5 text-[11px] font-medium text-ink-dim transition-colors hover:border-line-strong hover:text-ink"
              >
                {openFileLabel ?? "Edit"}
              </button>
            )}
            {(props.patch !== undefined || expandable) && <CopyButton text={patch} label="Copy" />}
            {viewedControl}
          </div>
        </div>
        {binary && props.review?.editable && (
          <p className="px-3 py-1 text-xs text-ink-dim">Binary files have no lines to review.</p>
        )}
        {expandable && (
          <Collapsible open={open}>
            <div ref={bodyHostRef} className="overflow-hidden rounded-b-lg">
              <DiffBody
                rows={rows}
                dual={dual}
                gaps={gaps}
                hunkIndices={hunkIndices}
                path={path}
                layout={layout}
                wrap={wrap}
                onLoadContext={onLoadContext}
                onAddComment={onAddComment}
                review={binary ? undefined : props.review}
              />
            </div>
          </Collapsible>
        )}
      </div>
    );
  }

  const headerClass =
    "flex min-w-0 flex-1 flex-col gap-0.5 rounded px-1 -mx-1 py-0.5 text-left transition-colors duration-150 hover:text-ink";
  const header = (
    <>
      <span className="flex w-full min-w-0 items-center gap-1.5 font-mono text-xs" title={path}>
        <FileIcon path={path} className="size-3.5" />
        <span className="flex min-w-0 flex-1 items-baseline">
          <span className="truncate text-ink-faint">{dir}</span>
          <span className="max-w-full shrink-0 truncate text-ink-mid">{base}</span>
        </span>
        <span className="shrink-0 tabular-nums">
          <span className="text-signal">+{added}</span>{" "}
          <span className="text-rose">−{removed}</span>
        </span>
      </span>
      <span className="flex w-full min-w-0 items-center gap-2">
        {expandable && <Chevron open={open} />}
        <OpChip op={op} />
        {renamedFrom !== undefined && (
          <>
            <Chip>Renamed</Chip>
            <span className="min-w-0 truncate font-mono text-xs text-ink-faint" title={renamedFrom}>
              {`from ${renamedFrom}`}
            </span>
          </>
        )}
        {binary && <Chip>Binary</Chip>}
      </span>
    </>
  );

  return (
    <div className="overflow-hidden rounded-md border border-line bg-sunken">
      <div className={cn("flex items-end gap-2 px-2 py-1", open && expandable && "border-b border-line-soft")}>
        {expandable ? (
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
            className={cn(headerClass, "hover:bg-hover/50")}
          >
            {header}
          </button>
        ) : (
          <div className={headerClass}>{header}</div>
        )}
        {hunkControl}
        {layoutControl}
        {(props.patch !== undefined || expandable) && <CopyButton text={patch} label="Patch" />}
        {viewedControl}
      </div>

      {expandable && (
        <Collapsible open={open}>
          <div ref={bodyHostRef}>
            <DiffBody
              rows={rows}
              dual={dual}
              gaps={gaps}
              hunkIndices={hunkIndices}
              path={path}
              layout={layout}
              wrap={wrap}
              onLoadContext={onLoadContext}
              onAddComment={onAddComment}
              review={binary ? undefined : props.review}
            />
          </div>
        </Collapsible>
      )}
    </div>
  );
}

/**
 * Rendered inside `Collapsible` so syntax tokens and split layout stay intact
 * while folding shut, then unmount cleanly once collapsed (#1423).
 */
function DiffBody({
  rows,
  dual,
  gaps,
  hunkIndices,
  path,
  layout,
  wrap,
  onLoadContext,
  onAddComment,
  review,
}: {
  rows: DiffRow[];
  dual: DualLineNum[];
  gaps: (DiffGap | null)[];
  hunkIndices: number[];
  path: string | undefined;
  layout: "unified" | "split";
  wrap: boolean;
  onLoadContext?: (startLine: number, endLine: number) => Promise<string[] | null>;
  onAddComment?: (comment: DiffLineComment) => void;
  review?: InlineReview;
}) {
  // Narrow fallback: measure the scroller; under ~48rem split loses more
  // than it gains, so unified wins regardless of the preference.
  const scrollerRef = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const el = scrollerRef.current;
    if (el === null || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      setNarrow(el.clientWidth > 0 && el.clientWidth < SPLIT_MIN_WIDTH_PX);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const split = layout === "split" && !narrow;

  // Dynamic context expansions keyed by gap meta-row index, plus optional leading context.
  const [expandedGaps, setExpandedGaps] = useState<Record<number, GapExpansionState>>({});
  const [leadingExpanded, setLeadingExpanded] = useState<LeadingExpansionState>({ lines: [] });
  const [draft, setDraft] = useState<CommentDraft | null>(null);
  const [postedNotes, setPostedNotes] = useState<PostedCommentNote[]>([]);
  // A demotion closes the editor, not its private text. Promotion must not
  // reopen it or take focus until the reviewer selects the range again.
  useEffect(() => {
    if (!review?.editable && !onAddComment) setDraft(null);
  }, [review?.editable, onAddComment]);

  // Reset expansions & comment drafts when the underlying diff changes.
  useEffect(() => {
    setExpandedGaps({});
    setLeadingExpanded({ lines: [] });
    setDraft(null);
    setPostedNotes([]);
  }, [rows]);

  // First numbered line in the diff: if > 1 and onLoadContext is available, offer leading expansion.
  const leadingBounds = useMemo(() => {
    if (!onLoadContext) return null;
    for (let i = 0; i < rows.length; i++) {
      if (rows[i]!.kind === "meta") continue;
      const d = dual[i];
      if (d?.newNum !== undefined && d.newNum > 1 && d.oldNum !== undefined && d.oldNum > 1) {
        return { firstOld: d.oldNum, firstNew: d.newNum };
      }
      break;
    }
    return null;
  }, [rows, dual, onLoadContext]);

  const leadingRemaining = useMemo(() => {
    if (leadingBounds === null) return 0;
    const shownCount = leadingExpanded.lines.length;
    return Math.max(0, Math.min(leadingBounds.firstOld, leadingBounds.firstNew) - 1 - shownCount);
  }, [leadingBounds, leadingExpanded.lines.length]);

  const expandLeading = useCallback(
    async (count: number) => {
      if (!onLoadContext || leadingBounds === null) return;
      const already = leadingExpanded.lines.length;
      const endNew = leadingBounds.firstNew - 1 - already;
      const startNew = Math.max(1, endNew - count + 1);
      if (startNew > endNew) return;
      setLeadingExpanded((prev) => ({ ...prev, loading: true }));
      const fetched = await onLoadContext(startNew, endNew).catch(() => null);
      if (!fetched || fetched.length === 0) {
        setLeadingExpanded((prev) => ({ ...prev, loading: false, unavailable: true }));
        return;
      }
      const oldOffset = leadingBounds.firstOld - leadingBounds.firstNew;
      const prepended: ExpandedContextLine[] = fetched.map((text, idx) => ({
        oldNum: Math.max(1, startNew + idx + oldOffset),
        newNum: startNew + idx,
        text,
      }));
      setLeadingExpanded((prev) => ({
        lines: [...prepended, ...prev.lines],
        loading: false,
      }));
    },
    [onLoadContext, leadingBounds, leadingExpanded.lines.length],
  );

  const expandGap = useCallback(
    async (rowIdx: number, direction: "down" | "up" | "all") => {
      if (!onLoadContext) return;
      const gap = gaps[rowIdx];
      if (!gap || gap.newStart <= 0 || gap.newEnd < gap.newStart) return;
      const current = expandedGaps[rowIdx] ?? { top: [], bottom: [] };
      const curNewStart = gap.newStart + current.top.length;
      const curNewEnd = gap.newEnd - current.bottom.length;
      const curOldStart = gap.oldStart > 0 ? gap.oldStart + current.top.length : 0;
      const curOldEnd = gap.oldEnd > 0 ? gap.oldEnd - current.bottom.length : 0;
      if (curNewStart > curNewEnd) return;

      let reqStart = curNewStart;
      let reqEnd = curNewEnd;
      if (direction === "down") {
        reqEnd = Math.min(curNewEnd, curNewStart + EXPAND_STEP - 1);
      } else if (direction === "up") {
        reqStart = Math.max(curNewStart, curNewEnd - EXPAND_STEP + 1);
      }

      setExpandedGaps((prev) => ({
        ...prev,
        [rowIdx]: { ...(prev[rowIdx] ?? { top: [], bottom: [] }), loading: true },
      }));
      const fetched = await onLoadContext(reqStart, reqEnd).catch(() => null);
      if (!fetched || fetched.length === 0) {
        setExpandedGaps((prev) => ({
          ...prev,
          [rowIdx]: { ...(prev[rowIdx] ?? { top: [], bottom: [] }), loading: false, unavailable: true },
        }));
        return;
      }
      const oldDelta = curOldStart > 0 ? curOldStart - curNewStart : 0;
      const slice: ExpandedContextLine[] = fetched.map((text, idx) => ({
        oldNum: curOldStart > 0 ? Math.min(curOldEnd, reqStart + idx + oldDelta) : reqStart + idx,
        newNum: reqStart + idx,
        text,
      }));

      setExpandedGaps((prev) => {
        const prevEntry = prev[rowIdx] ?? { top: [], bottom: [] };
        if (direction === "up") {
          return {
            ...prev,
            [rowIdx]: { top: prevEntry.top, bottom: [...slice, ...prevEntry.bottom], loading: false },
          };
        }
        return {
          ...prev,
          [rowIdx]: { top: [...prevEntry.top, ...slice], bottom: prevEntry.bottom, loading: false },
        };
      });
    },
    [onLoadContext, gaps, expandedGaps],
  );

  // Build effective display rows = leading expanded + original rows with gap expansions spliced in.
  const displayRows = useMemo<DisplayRow[]>(() => {
    const out: DisplayRow[] = [];
    for (const line of leadingExpanded.lines) {
      out.push({
        key: `lead-${line.newNum}`,
        row: { kind: "ctx", lineNum: line.newNum, text: line.text },
        oldNum: line.oldNum,
        newNum: line.newNum,
        baseIndex: -1,
        expanded: true,
      });
    }
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]!;
      const gap = gaps[i];
      if (gap !== null && gap !== undefined) {
        const exp = expandedGaps[i];
        const top = exp?.top ?? [];
        const bottom = exp?.bottom ?? [];
        for (const line of top) {
          out.push({
            key: `gap-${i}-t-${line.newNum}`,
            row: { kind: "ctx", lineNum: line.newNum, text: line.text },
            oldNum: line.oldNum,
            newNum: line.newNum,
            baseIndex: -1,
            expanded: true,
          });
        }
        const remCount = Math.max(0, gap.count - top.length - bottom.length);
        if (remCount > 0) {
          out.push({
            key: `row-${i}`,
            row,
            baseIndex: i,
            gap,
            gapRemaining: {
              count: remCount,
              oldStart: gap.oldStart > 0 ? gap.oldStart + top.length : 0,
              oldEnd: gap.oldEnd > 0 ? gap.oldEnd - bottom.length : 0,
              newStart: gap.newStart > 0 ? gap.newStart + top.length : 0,
              newEnd: gap.newEnd > 0 ? gap.newEnd - bottom.length : 0,
            },
          });
        }
        for (const line of bottom) {
          out.push({
            key: `gap-${i}-b-${line.newNum}`,
            row: { kind: "ctx", lineNum: line.newNum, text: line.text },
            oldNum: line.oldNum,
            newNum: line.newNum,
            baseIndex: -1,
            expanded: true,
          });
        }
      } else {
        const nums = dual[i];
        out.push({
          key: `row-${i}`,
          row,
          oldNum: nums?.oldNum,
          newNum: nums?.newNum,
          baseIndex: i,
        });
      }
    }
    return out;
  }, [rows, dual, gaps, expandedGaps, leadingExpanded.lines]);

  // Map base row index -> hunk ordinal for scroll-to-hunk markers.
  const hunkByBaseIndex = useMemo(() => {
    const map = new Map<number, number>();
    hunkIndices.forEach((rowIndex, ordinal) => map.set(rowIndex, ordinal));
    return map;
  }, [hunkIndices]);

  const splitLines = useMemo(() => (split ? toSplitLines(displayRows) : []), [split, displayRows]);

  // Collapse an empty gutter column on pure-add (created) or pure-del (deleted) files.
  const { showOldCol, showNewCol } = useMemo(() => {
    let oldAny = false;
    let newAny = false;
    for (const item of displayRows) {
      if (item.oldNum !== undefined) oldAny = true;
      if (item.newNum !== undefined) newAny = true;
      if (oldAny && newAny) break;
    }
    if (!oldAny && !newAny) return { showOldCol: false, showNewCol: true };
    return { showOldCol: oldAny, showNewCol: newAny };
  }, [displayRows]);

  // Two continuous grammar passes (old side: ctx+del, new side: ctx+add) across display rows.
  const { oldCode, newCode, oldCount, newCount } = useMemo(() => {
    const oldLines: string[] = [];
    const newLines: string[] = [];
    for (const item of displayRows) {
      if (item.row.kind === "del" || item.row.kind === "ctx") oldLines.push(item.row.text);
      if (item.row.kind === "add" || item.row.kind === "ctx") newLines.push(item.row.text);
    }
    return {
      oldCode: oldLines.join("\n"),
      newCode: newLines.join("\n"),
      oldCount: oldLines.length,
      newCount: newLines.length,
    };
  }, [displayRows]);

  const lang = langFromPath(path);
  const enabled = oldCode.length + newCode.length < HIGHLIGHT_CHAR_CAP;
  const oldTokens = useHighlightTokens(oldCode, lang, enabled);
  const newTokens = useHighlightTokens(newCode, lang, enabled);
  const plainRows = useMemo(() => displayRows.map((d) => d.row), [displayRows]);
  const ranges = useMemo(() => pairWordRanges(plainRows), [plainRows]);

  const segments = useMemo(() => {
    const oldSide = oldTokens && oldTokens.length === oldCount ? oldTokens : null;
    const newSide = newTokens && newTokens.length === newCount ? newTokens : null;
    let o = 0;
    let n = 0;
    return displayRows.map((item, i) => {
      let tokens: ThemedToken[] | undefined;
      if (item.row.kind === "del") tokens = oldSide?.[o++];
      else if (item.row.kind === "add") tokens = newSide?.[n++];
      else if (item.row.kind === "ctx") {
        tokens = newSide?.[n++];
        o++;
      }
      return rowSegments(item.row.text, tokens, ranges[i] ?? null);
    });
  }, [displayRows, oldTokens, newTokens, oldCount, newCount, ranges]);

  // Comment selection range helpers.
  const commentRange = useMemo(() => {
    if (!draft || draft.rows !== rows || draft.epoch !== review?.epoch || draft.revision !== review?.revision) return null;
    if (review && (!draft.source || !sameReviewSource(draft.source, review.source))) return null;
    const anchor = displayRows.findIndex((row) => row.key === draft.anchor);
    const end = displayRows.findIndex((row) => row.key === draft.end);
    if (anchor < 0 || end < 0) return null;
    const min = Math.min(anchor, end);
    const max = Math.max(anchor, end);
    const picked = displayRows.slice(min, max + 1).filter((d) => d.row.kind !== "meta");
    const nums = picked
      .map((d) => d.newNum ?? d.oldNum)
      .filter((n): n is number => n !== undefined);
    const startLine = nums.length > 0 ? Math.min(...nums) : 1;
    const endLine = nums.length > 0 ? Math.max(...nums) : startLine;
    let range: ReviewRange | undefined;
    let error: string | undefined;
    if (review?.editable) {
      try {
        if (draft.side !== draft.endSide) throw new Error("Select endpoints on the same side of the diff.");
        if (picked.some((row) => row.expanded)) throw new Error("Select lines from the original diff, not expanded context.");
        range = reviewRange(rows, review.source, review.revision, draft.side,
          displayRows[min]!.baseIndex, displayRows[max]!.baseIndex).range;
      } catch (err) {
        error = err instanceof Error ? err.message : "Choose a contiguous range in one hunk.";
      }
    }
    return { min, max, startLine, endLine, picked, range, error };
  }, [draft, rows, displayRows, review]);

  const handleTriggerComment = useCallback(
    (displayIdx: number, e: CommentEvent, oldContext = false) => {
      e.stopPropagation();
      const item = displayRows[displayIdx]!;
      const side = oldContext || item.row.kind === "del" ? "old" : "new";
      if (e.shiftKey && draft && commentRange) {
        setDraft({ ...draft, end: item.key, endSide: side });
      } else {
        setDraft({
          anchor: item.key, end: item.key, side, endSide: side, rows,
          epoch: review?.epoch, source: review?.source, revision: review?.revision,
        });
      }
    },
    [draft, commentRange, displayRows, rows, review],
  );

  const submitComment = useCallback(
    (commentText: string) => {
      if (!onAddComment || commentRange === null) return;
      const lines = commentRange.picked.map((d) => `${SIGN[d.row.kind]}${d.row.text}`);
      onAddComment({
        path: path ?? "diff",
        startLine: commentRange.startLine,
        endLine: commentRange.endLine,
        lines,
        comment: commentText,
      });
      setPostedNotes((prev) => [
        ...prev,
        {
          afterIdx: commentRange.max,
          startLine: commentRange.startLine,
          endLine: commentRange.endLine,
          comment: commentText,
        },
      ]);
      setDraft(null);
    },
    [onAddComment, commentRange, path],
  );

  const commentable = onAddComment !== undefined || review?.editable === true;
  const editor = commentRange && (
    review?.editable && commentRange.range
      ? <ReviewEditor
          key={review.epoch}
          tabId={review.tabId}
          target={{ range: commentRange.range }}
          close={() => setDraft((current) => current === draft ? null : current)}
          addPrivate={onAddComment ? submitComment : undefined}
        />
      : <>
          {commentRange.error && <p className="bg-raised px-3 py-2 font-sans text-xs text-rose" role="alert">{commentRange.error}</p>}
          {onAddComment && <InlineCommentBox
            path={path ?? "diff"}
            startLine={commentRange.startLine}
            endLine={commentRange.endLine}
            onCancel={() => setDraft(null)}
            onSubmit={submitComment}
          />}
        </>
  );
  const sharedNotes = useMemo(() => {
    if (!review?.threads.length) return;
    const byRow = new Map<number, ReactNode[]>();
    for (const thread of review.threads) {
      const row = thread.anchor.lastRow;
      let notes = byRow.get(row);
      if (!notes) {
        notes = [];
        byRow.set(row, notes);
      }
      notes.push(<ReviewDiscussion key={thread.id} tabId={review.tabId} editable={review.editable} thread={thread} />);
    }
    return byRow;
  }, [review]);
  const renderPostedAfter = (idx: number) => {
    const shared = sharedNotes?.get(displayRows[idx]!.baseIndex);
    if (postedNotes.length === 0) return shared;
    const notes = postedNotes.filter((n) => n.afterIdx === idx);
    if (notes.length === 0) return shared;
    return <>{shared}
      <div className="space-y-1 border-y border-iris/25 bg-iris-wash/40 px-3 py-1.5 font-sans text-xs">
        {notes.map((n, k) => (
          <div key={k} className="flex items-baseline gap-2">
            <span className="shrink-0 font-mono text-[11px] text-iris">
              {n.startLine === n.endLine ? `L${n.startLine}` : `L${n.startLine}–${n.endLine}`}
            </span>
            <span className="min-w-0 flex-1 text-ink-mid">{n.comment}</span>
            <span className="shrink-0 text-[11px] text-ink-faint">Queued in composer</span>
          </div>
        ))}
      </div>
    </>;
  };

  return (
    <div ref={scrollerRef} className="overflow-x-auto font-mono text-xs leading-[1.5] [container-type:inline-size]">
      {leadingBounds !== null && leadingRemaining > 0 && !leadingExpanded.unavailable && (
        <div className="flex items-center gap-2 border-b border-line-soft/60 bg-surface/60 px-2 py-0.5 font-sans text-xs text-ink-dim">
          <span className="h-px flex-1 bg-line-soft" />
          {leadingExpanded.loading ? (
            <span className="text-ink-faint">Loading context…</span>
          ) : (
            <button
              type="button"
              onClick={() => void expandLeading(Math.min(EXPAND_STEP, leadingRemaining))}
              className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-xs text-ink-mid transition-colors hover:bg-hover hover:text-ink"
            >
              <IconArrowUp />
              <span>
                {leadingRemaining <= EXPAND_STEP
                  ? `Show top ${leadingRemaining} lines`
                  : `Show ${EXPAND_STEP} lines above (${leadingRemaining} hidden)`}
              </span>
            </button>
          )}
          <span className="h-px flex-1 bg-line-soft" />
        </div>
      )}

      {split ? (
        <div className="min-w-full" data-selectable>
          {splitLines.map((line, i) => {
            const seg = (index: number): DiffSegment[] =>
              segments[index] ?? [{ text: displayRows[index]?.row.text ?? "", emph: false }];
            if (line.kind === "meta") {
              const item = displayRows[line.row]!;
              const rem = item.gapRemaining;
              const expState = item.baseIndex >= 0 ? expandedGaps[item.baseIndex] : undefined;
              return item.gap !== undefined && rem !== undefined ? (
                <CollapsedRule
                  key={item.key}
                  label={`${rem.count} unmodified lines`}
                  header={item.gap.header}
                  canExpand={onLoadContext !== undefined && rem.newStart > 0 && rem.newEnd >= rem.newStart}
                  remaining={rem.count}
                  loading={expState?.loading}
                  unavailable={expState?.unavailable}
                  onExpandDown={() => void expandGap(item.baseIndex, "down")}
                  onExpandUp={() => void expandGap(item.baseIndex, "up")}
                  onExpandAll={() => void expandGap(item.baseIndex, "all")}
                />
              ) : (
                <UnifiedRow
                  key={item.key}
                  item={item}
                  segments={seg(line.row)}
                  wrap={wrap}
                  showOldCol={showOldCol}
                  showNewCol={showNewCol}
                  commentable={false}
                  selected={false}
                />
              );
            }
            if (line.kind === "ctx") {
              const item = displayRows[line.row]!;
              const sel = commentRange !== null && line.row >= commentRange.min && line.row <= commentRange.max;
              return (
                <Fragment key={item.key}>
                  <div className="flex" data-review-row={item.key}>
                    <SplitCell
                      row={item.row}
                      lineNum={item.oldNum}
                      commentable={review?.editable}
                      onStartComment={review?.editable ? (e) => handleTriggerComment(line.row, e, true) : undefined}
                      segments={seg(line.row)}
                      wash={ROW_CLASS.ctx}
                      wrap={wrap}
                      divider
                      selected={sel}
                    />
                    <SplitCell
                      row={item.row}
                      lineNum={item.newNum}
                      segments={seg(line.row)}
                      wash={ROW_CLASS.ctx}
                      wrap={wrap}
                      commentable={commentable}
                      selected={sel}
                      onStartComment={commentable ? (e) => handleTriggerComment(line.row, e) : undefined}
                    />
                  </div>
                  {commentRange?.max === line.row && editor}
                  {renderPostedAfter(line.row)}
                </Fragment>
              );
            }
            if (line.kind === "pair") {
              const leftItem = displayRows[line.left]!;
              const rightItem = displayRows[line.right]!;
              const leftHunk = hunkByBaseIndex.get(leftItem.baseIndex);
              const rightHunk = hunkByBaseIndex.get(rightItem.baseIndex);
              const leftSel = commentRange !== null && line.left >= commentRange.min && line.left <= commentRange.max;
              const rightSel = commentRange !== null && line.right >= commentRange.min && line.right <= commentRange.max;
              const showEditorAfter = commentRange !== null && (commentRange.max === line.left || commentRange.max === line.right);
              return (
                <Fragment key={`${leftItem.key}-${rightItem.key}`}>
                  <div data-review-row={leftItem.key} data-hunk-index={leftHunk ?? rightHunk} className="flex">
                    <SplitCell
                      row={leftItem.row}
                      lineNum={leftItem.oldNum}
                      segments={seg(line.left)}
                      wash={ROW_CLASS.del}
                      wrap={wrap}
                      divider
                      commentable={commentable}
                      selected={leftSel}
                      onStartComment={commentable ? (e) => handleTriggerComment(line.left, e) : undefined}
                    />
                    <SplitCell
                      row={rightItem.row}
                      lineNum={rightItem.newNum}
                      segments={seg(line.right)}
                      wash={ROW_CLASS.add}
                      wrap={wrap}
                      commentable={commentable}
                      selected={rightSel}
                      onStartComment={commentable ? (e) => handleTriggerComment(line.right, e) : undefined}
                    />
                  </div>
                  {showEditorAfter && editor}
                  {renderPostedAfter(line.left)}
                  {renderPostedAfter(line.right)}
                </Fragment>
              );
            }
            // Single-sided leftover: the empty opposite column gets the
            // same wash so the band stays one continuous stripe.
            const item = displayRows[line.row]!;
            const hunk = hunkByBaseIndex.get(item.baseIndex);
            const sel = commentRange !== null && line.row >= commentRange.min && line.row <= commentRange.max;
            const fill = (
              <SplitCell
                row={BLANK_ROW}
                segments={BLANK_SEGMENTS}
                wash={ROW_CLASS[line.kind]}
                wrap={wrap}
                divider={line.kind === "add"}
              />
            );
            const real = (
              <SplitCell
                row={item.row}
                lineNum={line.kind === "del" ? item.oldNum : item.newNum}
                segments={seg(line.row)}
                wash={ROW_CLASS[line.kind]}
                wrap={wrap}
                divider={line.kind === "del"}
                commentable={commentable}
                selected={sel}
                onStartComment={commentable ? (e) => handleTriggerComment(line.row, e) : undefined}
              />
            );
            return (
              <Fragment key={`${item.key}-${i}`}>
                <div data-review-row={item.key} data-hunk-index={hunk} className="flex">
                  {line.kind === "del" ? (
                    <>
                      {real}
                      {fill}
                    </>
                  ) : (
                    <>
                      {fill}
                      {real}
                    </>
                  )}
                </div>
                {commentRange?.max === line.row && editor}
                {renderPostedAfter(line.row)}
              </Fragment>
            );
          })}
        </div>
      ) : (
        // `min-w-full w-max` when unwrapped: the wash band spans max(scrollport,
        // widest row) so every add/del row shares one continuous edge-to-edge
        // highlight while panning (issue #92).
        <div className={cn(wrap ? "w-full" : "min-w-full w-max")} data-selectable>
          {displayRows.map((item, i) => {
            const rem = item.gapRemaining;
            if (item.gap !== undefined && rem !== undefined) {
              const expState = item.baseIndex >= 0 ? expandedGaps[item.baseIndex] : undefined;
              return (
                <CollapsedRule
                  key={item.key}
                  label={`${rem.count} unmodified lines`}
                  header={item.gap.header}
                  canExpand={onLoadContext !== undefined && rem.newStart > 0 && rem.newEnd >= rem.newStart}
                  remaining={rem.count}
                  loading={expState?.loading}
                  unavailable={expState?.unavailable}
                  onExpandDown={() => void expandGap(item.baseIndex, "down")}
                  onExpandUp={() => void expandGap(item.baseIndex, "up")}
                  onExpandAll={() => void expandGap(item.baseIndex, "all")}
                />
              );
            }
            const sel = commentRange !== null && i >= commentRange.min && i <= commentRange.max;
            const hunk = hunkByBaseIndex.get(item.baseIndex);
            return (
              <Fragment key={item.key}>
                <UnifiedRow
                  item={item}
                  segments={segments[i] ?? [{ text: item.row.text, emph: false }]}
                  wrap={wrap}
                  showOldCol={showOldCol}
                  showNewCol={showNewCol}
                  commentable={commentable}
                  selected={sel}
                  hunkIndex={hunk}
                  onStartComment={
                    commentable && item.row.kind !== "meta"
                      ? (e) => handleTriggerComment(i, e)
                      : undefined
                  }
                />
                {commentRange?.max === i && editor}
                {renderPostedAfter(i)}
              </Fragment>
            );
          })}
        </div>
      )}
    </div>
  );
}
