import { Fragment, useId, useMemo, useState, type ReactNode } from "react";
import { cn } from "../lib/cn";
import type { MdBlock, MdDirectiveName, MdList, MdListItem, MdSpan } from "../lib/markdown";
import { parseDiffFenceSections } from "../lib/markdown-diff";
import { resolveInlineFileRef, type FileLinkTarget } from "../lib/file-links";
import { type DiffRow } from "@omp-ui/core/diff-rows";
import { rowSegments } from "../lib/omp-diff";
import { useMarkdownFileLink } from "./MarkdownFileLinkContext";
import { CopyButton, Disclosure } from "./ui";

const MEASURE = "max-w-[var(--prose-max)]";
const COLUMN = "max-w-[var(--transcript-max)]";

export interface DirectiveRenderCallbacks {
  renderBlocks: (blocks: MdBlock[], trailing?: ReactNode) => ReactNode;
  renderSpans: (spans: MdSpan[], trailing?: ReactNode) => ReactNode;
  renderFileLink: (target: FileLinkTarget, label: ReactNode) => ReactNode;
  compact: boolean;
}

type CalloutName = "note" | "tip" | "important" | "warning" | "caution" | "insight";

const CALLOUT_STYLE: Record<
  CalloutName,
  { border: string; bg: string; header: string; defaultLabel: string; glyph: string }
> = {
  note: {
    border: "border-iris-dim",
    bg: "bg-iris-wash/45",
    header: "text-iris",
    defaultLabel: "Note",
    glyph: "ℹ",
  },
  tip: {
    border: "border-signal-dim",
    bg: "bg-signal-wash/45",
    header: "text-signal",
    defaultLabel: "Tip",
    glyph: "✦",
  },
  important: {
    border: "border-iris",
    bg: "bg-iris-wash/65",
    header: "text-iris",
    defaultLabel: "Important",
    glyph: "◆",
  },
  warning: {
    border: "border-copper-dim",
    bg: "bg-copper-wash/50",
    header: "text-copper",
    defaultLabel: "Warning",
    glyph: "▲",
  },
  caution: {
    border: "border-rose-dim",
    bg: "bg-rose-wash/50",
    header: "text-rose",
    defaultLabel: "Caution",
    glyph: "⊘",
  },
  insight: {
    border: "border-signal-dim",
    bg: "bg-signal-wash/40",
    header: "text-signal",
    defaultLabel: "Insight",
    glyph: "◈",
  },
};

function isCalloutName(name: MdDirectiveName): name is CalloutName {
  return name in CALLOUT_STYLE;
}

function hasWideChild(blocks: readonly MdBlock[]): boolean {
  for (const b of blocks) {
    if (b.kind === "code" || b.kind === "table" || b.kind === "math") return true;
    if (
      b.kind === "directive" &&
      (b.name === "tabs" || b.name === "columns" || b.name === "cards" || b.name === "stats")
    ) {
      return true;
    }
  }
  return false;
}

/** Extracts plain text from an array of spans (for stat delta parsing and step status detection). */
function spansToPlainText(spans: readonly MdSpan[]): string {
  let out = "";
  for (const s of spans) {
    switch (s.kind) {
      case "text":
      case "code":
      case "math":
      case "inf":
      case "location":
        out += s.text;
        break;
      case "citation":
        out += s.raw;
        break;
      case "strong":
      case "em":
      case "link":
        out += spansToPlainText(s.spans);
        break;
    }
  }
  return out;
}

/** Strips a leading regex match from the first text span of a span list. */
function stripLeadingFromSpans(spans: MdSpan[], prefixLen: number): MdSpan[] {
  if (prefixLen <= 0) return spans;
  let remaining = prefixLen;
  const out: MdSpan[] = [];
  for (const span of spans) {
    if (remaining <= 0) {
      out.push(span);
      continue;
    }
    if (span.kind === "text") {
      if (span.text.length <= remaining) {
        remaining -= span.text.length;
        continue;
      }
      out.push({ kind: "text", text: span.text.slice(remaining) });
      remaining = 0;
      continue;
    }
    out.push(span);
    remaining = 0;
  }
  return out;
}

/* --------------------------------------------------------------- callout */

function CalloutDirective({
  name,
  title,
  blocks,
  trailing,
  cb,
}: {
  name: CalloutName;
  title: MdSpan[];
  blocks: MdBlock[];
  trailing?: ReactNode;
  cb: DirectiveRenderCallbacks;
}) {
  const style = CALLOUT_STYLE[name];
  const widthClass = !cb.compact && (hasWideChild(blocks) ? COLUMN : MEASURE);
  return (
    <aside
      data-directive={name}
      className={cn(
        "min-w-0 rounded-md border border-line border-l-[3px] px-3 py-2.5",
        style.border,
        style.bg,
        widthClass,
      )}
    >
      <div className={cn("flex items-center gap-1.5 text-sm font-semibold", style.header)}>
        <span aria-hidden data-md-skip="" className="select-none text-xs">
          {style.glyph}
        </span>
        <span data-md-directive-title="" className="min-w-0 break-words">
          {title.length > 0 ? cb.renderSpans(title) : style.defaultLabel}
        </span>
      </div>
      {blocks.length > 0 ? (
        <div className="mt-1.5 min-w-0 space-y-2 text-ink">{cb.renderBlocks(blocks, trailing)}</div>
      ) : (
        trailing
      )}
    </aside>
  );
}

/* --------------------------------------------------------------- details */

function DetailsDirective({
  title,
  blocks,
  open,
  trailing,
  cb,
}: {
  title: MdSpan[];
  blocks: MdBlock[];
  open?: boolean;
  trailing?: ReactNode;
  cb: DirectiveRenderCallbacks;
}) {
  const widthClass = !cb.compact && (hasWideChild(blocks) ? COLUMN : MEASURE);
  return (
    <div
      data-directive="details"
      className={cn(
        "min-w-0 rounded-md border border-line bg-sunken/50 px-3 py-2",
        widthClass,
      )}
    >
      <Disclosure
        defaultOpen={open === true}
        summary={
          <span data-md-directive-title="" className="min-w-0 break-words text-sm font-medium text-ink">
            {title.length > 0 ? cb.renderSpans(title) : "Details"}
          </span>
        }
      >
        <div className="mt-2 min-w-0 space-y-2 border-t border-line-soft pt-2 text-ink">
          {cb.renderBlocks(blocks, trailing)}
        </div>
      </Disclosure>
    </div>
  );
}

/* ------------------------------------------------------------------ tabs */

function TabsDirective({
  blocks,
  trailing,
  cb,
}: {
  blocks: MdBlock[];
  trailing?: ReactNode;
  cb: DirectiveRenderCallbacks;
}) {
  const baseId = useId();
  const panels = blocks.filter(
    (b): b is Extract<MdBlock, { kind: "directive" }> =>
      b.kind === "directive" && b.name === "tab",
  );
  const [activeIndex, setActiveIndex] = useState(0);

  if (panels.length === 0) {
    return (
      <div
        data-directive="tabs"
        className={cn("min-w-0 space-y-2 rounded-md border border-line bg-sunken/30 p-3", !cb.compact && COLUMN)}
      >
        {cb.renderBlocks(blocks, trailing)}
      </div>
    );
  }

  const clamped = Math.min(activeIndex, panels.length - 1);
  const activePanel = panels[clamped]!;

  return (
    <div
      data-directive="tabs"
      className={cn(
        "min-w-0 overflow-hidden rounded-md border border-line bg-sunken/40",
        !cb.compact && COLUMN,
      )}
    >
      <div
        role="tablist"
        aria-label="Tabs"
        data-md-skip=""
        className="flex flex-wrap items-center gap-1 border-b border-line bg-raised/60 px-2 py-1.5"
      >
        {panels.map((panel, i) => {
          const selected = i === clamped;
          return (
            <button
              key={i}
              id={`${baseId}-tab-${i}`}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={`${baseId}-panel-${i}`}
              onClick={() => setActiveIndex(i)}
              className={cn(
                "rounded px-2.5 py-1 text-xs font-medium transition-colors",
                selected
                  ? "bg-overlay text-ink ring-1 ring-inset ring-line-strong"
                  : "text-ink-dim hover:bg-hover hover:text-ink",
              )}
            >
              {panel.title.length > 0 ? cb.renderSpans(panel.title) : `Tab ${i + 1}`}
            </button>
          );
        })}
      </div>
      <div
        id={`${baseId}-panel-${clamped}`}
        role="tabpanel"
        aria-labelledby={`${baseId}-tab-${clamped}`}
        className="min-w-0 space-y-2 p-3"
      >
        {cb.renderBlocks(activePanel.blocks, trailing)}
      </div>
    </div>
  );
}

/* --------------------------------------------------------------- columns */

function ColumnsDirective({
  blocks,
  trailing,
  cb,
}: {
  blocks: MdBlock[];
  trailing?: ReactNode;
  cb: DirectiveRenderCallbacks;
}) {
  const cols = blocks.filter(
    (b): b is Extract<MdBlock, { kind: "directive" }> =>
      b.kind === "directive" && b.name === "column",
  );
  if (cols.length === 0) {
    return (
      <div data-directive="columns" className={cn("min-w-0 space-y-2", !cb.compact && COLUMN)}>
        {cb.renderBlocks(blocks, trailing)}
      </div>
    );
  }
  const gridCols = cols.length >= 3 ? "md:grid-cols-3" : "md:grid-cols-2";
  return (
    <div
      data-directive="columns"
      className={cn("grid min-w-0 grid-cols-1 gap-3", gridCols, !cb.compact && COLUMN)}
    >
      {cols.map((col, i) => (
        <div
          key={i}
          className="min-w-0 space-y-2 rounded-md border border-line-soft bg-sunken/30 p-3"
        >
          {col.title.length > 0 && (
            <div data-md-directive-title="" className="border-b border-line-soft pb-1 text-xs font-semibold text-ink-mid">
              {cb.renderSpans(col.title)}
            </div>
          )}
          <div className="min-w-0 space-y-2">
            {cb.renderBlocks(col.blocks, i === cols.length - 1 ? trailing : undefined)}
          </div>
        </div>
      ))}
    </div>
  );
}

/* ----------------------------------------------------------------- cards */

function CardsDirective({
  blocks,
  trailing,
  cb,
}: {
  blocks: MdBlock[];
  trailing?: ReactNode;
  cb: DirectiveRenderCallbacks;
}) {
  const cards = blocks.filter(
    (b): b is Extract<MdBlock, { kind: "directive" }> =>
      b.kind === "directive" && b.name === "card",
  );
  if (cards.length === 0) {
    return (
      <div data-directive="cards" className={cn("min-w-0 space-y-2", !cb.compact && COLUMN)}>
        {cb.renderBlocks(blocks, trailing)}
      </div>
    );
  }
  return (
    <div
      data-directive="cards"
      className={cn("grid min-w-0 grid-cols-1 gap-2.5 sm:grid-cols-2", !cb.compact && COLUMN)}
    >
      {cards.map((card, i) => (
        <div
          key={i}
          className="min-w-0 space-y-1.5 rounded-md border border-line bg-raised/50 p-3"
        >
          {card.title.length > 0 && (
            <div data-md-directive-title="" className="text-sm font-semibold text-ink">{cb.renderSpans(card.title)}</div>
          )}
          <div className="min-w-0 space-y-2">
            {cb.renderBlocks(card.blocks, i === cards.length - 1 ? trailing : undefined)}
          </div>
        </div>
      ))}
    </div>
  );
}

/* ----------------------------------------------------------------- steps */

type StepStatus = "done" | "failed" | "pending" | "none";

const STEP_STATUS_RE = /^(?:(✓|✔|\[[xX]\])|(✗|✘|\[!\])|(○|\[\s*\]))\s+/;

function parseStepItem(item: MdListItem): {
  status: StepStatus;
  blocks: MdBlock[];
  children: MdList[];
} {
  const first = item.blocks[0];
  if (first?.kind === "p") {
    const plain = spansToPlainText(first.spans);
    const m = STEP_STATUS_RE.exec(plain);
    if (m) {
      const status: StepStatus = m[1] ? "done" : m[2] ? "failed" : "pending";
      const updatedFirst: MdBlock = {
        kind: "p",
        spans: stripLeadingFromSpans(first.spans, m[0].length),
      };
      return {
        status,
        blocks: [updatedFirst, ...item.blocks.slice(1)],
        children: item.children,
      };
    }
  }
  return { status: "none", blocks: item.blocks, children: item.children };
}

function StepsDirective({
  title,
  blocks,
  trailing,
  cb,
}: {
  title: MdSpan[];
  blocks: MdBlock[];
  trailing?: ReactNode;
  cb: DirectiveRenderCallbacks;
}) {
  const items: MdListItem[] = [];
  for (const b of blocks) {
    if (b.kind === "list") items.push(...b.items);
  }
  if (items.length === 0) {
    return (
      <div data-directive="steps" className={cn("min-w-0 space-y-2", !cb.compact && MEASURE)}>
        {title.length > 0 && <div data-md-directive-title="" className="text-sm font-semibold text-ink">{cb.renderSpans(title)}</div>}
        {cb.renderBlocks(blocks, trailing)}
      </div>
    );
  }

  return (
    <div data-directive="steps" className={cn("min-w-0 space-y-2", !cb.compact && MEASURE)}>
      {title.length > 0 && <div data-md-directive-title="" className="text-sm font-semibold text-ink">{cb.renderSpans(title)}</div>}
      <ol className="space-y-0">
        {items.map((rawItem, idx) => {
          const parsed = parseStepItem(rawItem);
          const isLast = idx === items.length - 1;
          const badgeClass =
            parsed.status === "done"
              ? "border-signal-dim bg-signal-wash text-signal"
              : parsed.status === "failed"
                ? "border-rose-dim bg-rose-wash text-rose"
                : "border-line-strong bg-raised text-ink-dim";
          const glyph =
            parsed.status === "done"
              ? "✓"
              : parsed.status === "failed"
                ? "✗"
                : parsed.status === "pending"
                  ? "○"
                  : String(idx + 1);
          const itemBlocks: MdBlock[] = [
            ...parsed.blocks,
            ...parsed.children.map((c) => ({ kind: "list" as const, ordered: c.ordered, items: c.items })),
          ];
          return (
            <li key={idx} className="relative flex gap-3 pb-3 last:pb-0">
              <div data-md-skip="" className="flex flex-col items-center">
                <span
                  data-step-status={parsed.status}
                  className={cn(
                    "grid size-5 shrink-0 place-items-center rounded-full border font-mono text-[11px] font-semibold",
                    badgeClass,
                  )}
                >
                  {glyph}
                </span>
                {!isLast && <span aria-hidden className="mt-1 w-px flex-1 bg-line" />}
              </div>
              <div className="min-w-0 flex-1 space-y-1.5 pt-px">
                {cb.renderBlocks(itemBlocks, isLast ? trailing : undefined)}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/* ----------------------------------------------------------------- stats */

const STAT_NUM_RE = /^([+-]?\d+(?:,\d{3})*(?:\.\d+)?)\s*(.*)$/;

/** Ports upstream `statDelta`: computes rounded % delta when numeric units match and before !== 0. */
export function computeStatDelta(beforeRaw: string, afterRaw: string): {
  text: string;
  positive: boolean;
} | null {
  const m1 = STAT_NUM_RE.exec(beforeRaw.trim());
  const m2 = STAT_NUM_RE.exec(afterRaw.trim());
  if (!m1 || !m2) return null;
  if ((m1[2] ?? "").trim().toLowerCase() !== (m2[2] ?? "").trim().toLowerCase()) return null;
  const before = Number(m1[1]!.replace(/,/g, ""));
  const after = Number(m2[1]!.replace(/,/g, ""));
  if (!Number.isFinite(before) || !Number.isFinite(after) || before === 0) return null;
  const pct = Math.round(((after - before) / Math.abs(before)) * 100);
  const sign = pct > 0 ? "+" : pct < 0 ? "−" : "";
  return {
    text: `${sign}${Math.abs(pct)}%`,
    positive: pct >= 0,
  };
}

interface ParsedStatTile {
  before?: string;
  value: string;
  delta?: { text: string; positive: boolean };
  label: string;
}

function parseStatTile(plain: string): ParsedStatTile {
  const sepIdx = plain.indexOf("·");
  const valuePart = (sepIdx === -1 ? plain : plain.slice(0, sepIdx)).trim();
  const label = (sepIdx === -1 ? "" : plain.slice(sepIdx + 1)).trim();
  const arrowMatch = /^(.*?)\s*(?:→|->)\s*(.+)$/.exec(valuePart);
  if (arrowMatch) {
    const before = arrowMatch[1]!.trim();
    const after = arrowMatch[2]!.trim();
    const delta = computeStatDelta(before, after) ?? undefined;
    return { before, value: after, ...(delta !== undefined ? { delta } : {}), label };
  }
  return { value: valuePart, label };
}

function StatsDirective({
  title,
  blocks,
  trailing,
  cb,
}: {
  title: MdSpan[];
  blocks: MdBlock[];
  trailing?: ReactNode;
  cb: DirectiveRenderCallbacks;
}) {
  const items: MdListItem[] = [];
  for (const b of blocks) {
    if (b.kind === "list") items.push(...b.items);
  }
  if (items.length === 0) {
    return (
      <div data-directive="stats" className={cn("min-w-0 space-y-2", !cb.compact && COLUMN)}>
        {cb.renderBlocks(blocks, trailing)}
      </div>
    );
  }

  return (
    <div data-directive="stats" className={cn("min-w-0 space-y-2", !cb.compact && COLUMN)}>
      {title.length > 0 && <div data-md-directive-title="" className="text-sm font-semibold text-ink">{cb.renderSpans(title)}</div>}
      <div className="flex flex-wrap gap-2">
        {items.map((item, idx) => {
          const first = item.blocks[0];
          const plain =
            first?.kind === "p"
              ? spansToPlainText(first.spans)
              : "";
          const tile = parseStatTile(plain);
          return (
            <div
              key={idx}
              className="min-w-[8rem] flex-1 rounded-md border border-line bg-raised/60 px-3 py-2"
            >
              <div className="flex flex-wrap items-baseline gap-1.5 font-mono">
                {tile.before !== undefined && (
                  <span className="text-xs text-ink-faint">{tile.before} →</span>
                )}
                <span className="text-base font-semibold text-ink">{tile.value}</span>
                {tile.delta !== undefined && (
                  <span
                    className={cn(
                      "rounded px-1 py-px text-[11px] font-medium",
                      tile.delta.positive
                        ? "bg-signal-wash text-signal"
                        : "bg-copper-wash text-copper",
                    )}
                  >
                    {tile.delta.text}
                  </span>
                )}
              </div>
              {tile.label !== "" && (
                <div className="mt-0.5 text-xs text-ink-dim">{tile.label}</div>
              )}
            </div>
          );
        })}
      </div>
      {trailing}
    </div>
  );
}

/* ------------------------------------------------------------------ tree */

function TreeNodes({
  items,
  prefix,
  cb,
}: {
  items: MdListItem[];
  prefix: string;
  cb: DirectiveRenderCallbacks;
}) {
  return (
    <>
      {items.map((item, idx) => {
        const isLast = idx === items.length - 1;
        const branch = isLast ? "└── " : "├── ";
        const nextPrefix = prefix + (isLast ? "    " : "│   ");
        const first = item.blocks[0];
        const firstSpans = first?.kind === "p" ? first.spans : [];
        const plain = spansToPlainText(firstSpans).trim();
        const isDir = item.children.length > 0 || plain.endsWith("/");
        const childItems = item.children.flatMap((c) => c.items);
        return (
          <Fragment key={idx}>
            <div className="flex whitespace-pre font-mono text-xs leading-6">
              <span aria-hidden data-md-skip="" className="select-none text-ink-faint">
                {prefix}
                {branch}
              </span>
              <span className={cn("min-w-0 break-all whitespace-normal", isDir ? "font-semibold text-iris" : "text-ink")}>
                {firstSpans.length > 0 ? cb.renderSpans(firstSpans) : plain}
              </span>
            </div>
            {childItems.length > 0 && <TreeNodes items={childItems} prefix={nextPrefix} cb={cb} />}
          </Fragment>
        );
      })}
    </>
  );
}

function TreeDirective({
  title,
  blocks,
  trailing,
  cb,
}: {
  title: MdSpan[];
  blocks: MdBlock[];
  trailing?: ReactNode;
  cb: DirectiveRenderCallbacks;
}) {
  const items: MdListItem[] = [];
  for (const b of blocks) {
    if (b.kind === "list") items.push(...b.items);
  }
  return (
    <div
      data-directive="tree"
      className={cn(
        "min-w-0 overflow-x-auto rounded-md border border-line bg-sunken/60 px-3 py-2",
        !cb.compact && MEASURE,
      )}
    >
      {title.length > 0 && (
        <div data-md-directive-title="" className="mb-1 text-xs font-semibold text-ink">{cb.renderSpans(title)}</div>
      )}
      {items.length > 0 ? (
        <TreeNodes items={items} prefix="" cb={cb} />
      ) : (
        cb.renderBlocks(blocks, trailing)
      )}
      {items.length > 0 && trailing}
    </div>
  );
}

/* ----------------------------------------------------------- diff fence */

const DIFF_ROW_CLASS: Record<DiffRow["kind"], string> = {
  add: "border-l-2 border-signal-dim bg-signal-wash text-signal",
  del: "border-l-2 border-rose-dim bg-rose-wash text-rose",
  ctx: "border-l-2 border-transparent text-ink-dim",
  meta: "border-l-2 border-transparent bg-raised/70 text-iris",
};

const DIFF_EMPH_CLASS: Partial<Record<DiffRow["kind"], string>> = {
  add: "rounded-sm bg-signal-dim/25",
  del: "rounded-sm bg-rose-dim/25",
};

const DIFF_SIGN: Record<DiffRow["kind"], string> = {
  add: "+",
  del: "-",
  ctx: " ",
  meta: " ",
};

/**
 * Renders ```diff / ```patch fenced code blocks with per-file headers, clickable
 * file links, +N/-M counts, inline word-diff emphasis, and a Source toggle (#1752).
 */
export function DiffFenceBlock({
  text,
  info,
  trailing,
  renderFileLink,
}: {
  text: string;
  info?: string;
  trailing?: ReactNode;
  renderFileLink: (target: FileLinkTarget, label: ReactNode) => ReactNode;
}) {
  const [showSource, setShowSource] = useState(false);
  const fileLinkCtx = useMarkdownFileLink();
  const sections = useMemo(() => parseDiffFenceSections(text, info), [text, info]);
  const totalAdd = sections.reduce((sum, s) => sum + s.counts.added, 0);
  const totalDel = sections.reduce((sum, s) => sum + s.counts.removed, 0);
  const singlePath = sections.length === 1 ? sections[0]?.path : undefined;

  const renderSectionPath = (path: string | undefined): ReactNode => {
    if (!path) return <span className="font-mono text-xs text-ink-dim">Diff</span>;
    if (fileLinkCtx !== null) {
      const resolved = resolveInlineFileRef(
        path,
        fileLinkCtx.sessionFiles,
        fileLinkCtx.projectCwd,
        fileLinkCtx.existingFiles,
      );
      if (resolved !== null) return renderFileLink(resolved, path);
    }
    return <span className="font-mono text-xs text-ink-mid">{path}</span>;
  };

  return (
    <div
      data-diff-fence
      data-md-code-block=""
      data-md-code-lang="diff"
      className={cn("min-w-0 overflow-hidden rounded-md border border-line bg-sunken", COLUMN)}
    >
      <div data-md-skip="" className="flex items-center justify-between gap-2 border-b border-line-soft px-2.5 py-1">
        <div className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 truncate">
            {sections.length > 1 ? (
              <span className="font-mono text-xs text-ink-dim">
                diff · {sections.length} files
              </span>
            ) : (
              renderSectionPath(singlePath)
            )}
          </span>
          {(totalAdd > 0 || totalDel > 0) && (
            <span className="shrink-0 font-mono text-xs tabular-nums">
              {totalAdd > 0 && <span className="text-signal">+{totalAdd}</span>}
              {totalAdd > 0 && totalDel > 0 && <span className="mx-1 text-ink-faint">/</span>}
              {totalDel > 0 && <span className="text-rose">−{totalDel}</span>}
            </span>
          )}
        </div>
        <span className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => setShowSource((s) => !s)}
            className="rounded px-1.5 py-0.5 text-xs text-ink-dim transition-colors hover:bg-hover hover:text-ink"
          >
            {showSource ? "Diff" : "Source"}
          </button>
          <CopyButton text={text} />
        </span>
      </div>

      {showSource ? (
        <pre className="overflow-x-auto px-3 py-2 font-mono text-sm leading-relaxed text-ink">
          <code>
            {text}
            {trailing}
          </code>
        </pre>
      ) : (
        <div className="divide-y divide-line-soft overflow-x-auto font-mono text-xs leading-5">
          {sections.map((section, si) => (
            <div key={si}>
              {sections.length > 1 && (
                <div data-md-skip="" className="flex items-center justify-between gap-2 bg-raised/50 px-2.5 py-1">
                  <span className="min-w-0 truncate">{renderSectionPath(section.path)}</span>
                  <span className="shrink-0 font-mono text-[11px] tabular-nums">
                    {section.counts.added > 0 && (
                      <span className="text-signal">+{section.counts.added}</span>
                    )}
                    {section.counts.added > 0 && section.counts.removed > 0 && (
                      <span className="mx-1 text-ink-faint">/</span>
                    )}
                    {section.counts.removed > 0 && (
                      <span className="text-rose">−{section.counts.removed}</span>
                    )}
                  </span>
                </div>
              )}
              <div className="py-1">
                {section.rows.map((row, ri) => {
                  const isNote = row.kind === "meta" && !row.text.startsWith("@@");
                  const range = section.wordRanges[ri] ?? null;
                  const segs = rowSegments(row.text, undefined, range);
                  const emphClass = DIFF_EMPH_CLASS[row.kind];
                  return (
                    <div
                      key={ri}
                      data-diff-kind={row.kind}
                      className={cn(
                        "flex whitespace-pre px-2",
                        isNote ? "border-l-2 border-transparent italic text-ink-faint" : DIFF_ROW_CLASS[row.kind],
                      )}
                    >
                      {row.lineNum !== undefined && (
                        <span data-md-skip="" className="mr-2 w-8 shrink-0 select-none text-right tabular-nums opacity-55">
                          {row.lineNum}
                        </span>
                      )}
                      {row.kind !== "meta" && (
                        <span aria-hidden data-md-skip="" className="mr-1.5 w-3 shrink-0 select-none opacity-75">
                          {DIFF_SIGN[row.kind]}
                        </span>
                      )}
                      <span className="min-w-0 flex-1">
                        {segs.map((seg, k) =>
                          seg.emph && emphClass ? (
                            <span key={k} className={emphClass}>
                              {seg.text}
                            </span>
                          ) : (
                            <Fragment key={k}>{seg.text}</Fragment>
                          ),
                        )}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
          {trailing}
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------ directive router */

export function DirectiveBlock({
  block,
  trailing,
  cb,
}: {
  block: Extract<MdBlock, { kind: "directive" }>;
  trailing?: ReactNode;
  cb: DirectiveRenderCallbacks;
}) {
  if (isCalloutName(block.name)) {
    return (
      <CalloutDirective
        name={block.name}
        title={block.title}
        blocks={block.blocks}
        trailing={trailing}
        cb={cb}
      />
    );
  }
  switch (block.name) {
    case "details":
      return (
        <DetailsDirective
          title={block.title}
          blocks={block.blocks}
          open={block.open}
          trailing={trailing}
          cb={cb}
        />
      );
    case "tabs":
      return <TabsDirective blocks={block.blocks} trailing={trailing} cb={cb} />;
    case "columns":
      return <ColumnsDirective blocks={block.blocks} trailing={trailing} cb={cb} />;
    case "cards":
      return <CardsDirective blocks={block.blocks} trailing={trailing} cb={cb} />;
    case "steps":
      return (
        <StepsDirective
          title={block.title}
          blocks={block.blocks}
          trailing={trailing}
          cb={cb}
        />
      );
    case "stats":
      return (
        <StatsDirective
          title={block.title}
          blocks={block.blocks}
          trailing={trailing}
          cb={cb}
        />
      );
    case "tree":
      return (
        <TreeDirective
          title={block.title}
          blocks={block.blocks}
          trailing={trailing}
          cb={cb}
        />
      );
    case "tab":
    case "column":
    case "card":
      return (
        <div
          data-directive={block.name}
          className={cn(
            "min-w-0 space-y-1.5 rounded-md border border-line bg-raised/50 p-3",
            !cb.compact && MEASURE,
          )}
        >
          {block.title.length > 0 && (
            <div data-md-directive-title="" className="text-sm font-semibold text-ink">{cb.renderSpans(block.title)}</div>
          )}
          <div className="min-w-0 space-y-2">{cb.renderBlocks(block.blocks, trailing)}</div>
        </div>
      );
  }
}
