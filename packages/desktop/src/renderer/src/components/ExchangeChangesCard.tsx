import { memo, useMemo, useState } from "react";
import { cn } from "../lib/cn";
import {
  exchangeTotals,
  groupExchangeFiles,
  splitDisplayPath,
  type ExchangeChanges,
} from "../lib/exchange-changes";
import { useStore } from "../store";
import { openChangesViewer } from "./ChangesViewer";
import { FileIcon } from "./FileIcon";
import { Chevron, Collapsible, ICON_STROKE } from "./ui";

function IconReviewDiff() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className="size-3.5 shrink-0" {...ICON_STROKE}>
      <path d="M4 2.2h5.2l3.3 3.3v8.3a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V3.2a1 1 0 0 1 1-1z" />
      <path d="M9.2 2.2v3.3h3.3" />
      <path d="M6.2 8.2h3.6M8 6.4v3.6M6.2 12h3.6" />
    </svg>
  );
}

/**
 * End-of-exchange edited files card (#1429): lists each unique file edited
 * during the turn with its file-type icon, relative path, and +/− counts,
 * plus a Review button opening the Diff pane scoped to this exchange.
 * The latest settled exchange opens by default; older exchanges collapse
 * unless the user toggles them manually.
 */
export const ExchangeChangesCard = memo(function ExchangeChangesCard({
  changes,
  tabId,
  projectCwd,
  isLatest = true,
  defaultOpen,
}: {
  changes: ExchangeChanges;
  tabId?: string;
  projectCwd?: string;
  isLatest?: boolean;
  defaultOpen?: boolean;
}) {
  const [manualOpen, setManualOpen] = useState<boolean | null>(null);
  const open = manualOpen ?? (defaultOpen ?? isLatest);
  const files = useMemo(() => groupExchangeFiles(changes), [changes]);
  const totals = useMemo(() => exchangeTotals(changes), [changes]);
  // Distinct spawned agents whose edits this rollup includes (#1653): the
  // quiet proof a later growth in the totals came from children, not a
  // miscount.
  const spawnCount = useMemo(
    () => new Set(changes.entries.map((e) => e.spawnId).filter((id) => id !== undefined)).size,
    [changes],
  );

  const openReview = (selectedPath?: string): void => {
    if (tabId !== undefined) {
      useStore.getState().openDiffPane(tabId, {
        scope: "turn",
        anchorId: changes.anchorId,
        selectedPath: selectedPath ?? null,
      });
      return;
    }
    openChangesViewer({
      cards: changes.entries.map((entry) => ({
        key: entry.itemId,
        path: entry.path,
        op: entry.op,
        rows: entry.rows,
      })),
    });
  };

  const countLabel =
    files.length === 1 ? "1 file changed" : `${files.length} files changed`;

  return (
    <div
      data-exchange-changes
      className="overflow-hidden rounded-lg border border-line bg-sunken/80"
    >
      <div className="flex items-center justify-between gap-2 px-3 py-1.5">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setManualOpen(!open)}
          className="flex min-w-0 items-center gap-2 rounded px-1 -mx-1 py-0.5 text-left text-xs transition-colors hover:text-ink"
        >
          <span className="font-medium text-ink-mid">{countLabel}</span>
          <span className="font-mono tabular-nums">
            <span className="text-signal">+{totals.added}</span>{" "}
            <span className="text-rose">−{totals.removed}</span>
          </span>
          <Chevron open={open} className="text-ink-faint" />
        </button>
        <button
          type="button"
          onClick={() => openReview()}
          className={cn(
            "inline-flex shrink-0 items-center gap-1.5 rounded-md border border-line bg-raised px-2.5 py-1 text-xs font-medium text-ink-mid",
            "transition-[background-color,border-color,color,transform] duration-150",
            "hover:border-line-strong hover:bg-hover hover:text-ink active:scale-[0.98] motion-reduce:active:scale-100",
          )}
        >
          <IconReviewDiff />
          <span>Review</span>
        </button>
      </div>
      {spawnCount > 0 && (
        // Spawned agents' edits are folded into the counts above (#1653); this
        // names their source so grown-after-turn totals read as intended.
        <div className="px-3 pt-1 text-[11px] leading-none text-ink-dim">
          <span className="tab-label">
            {spawnCount === 1 ? "incl. 1 spawned agent" : `incl. ${spawnCount} spawned agents`}
          </span>
        </div>
      )}
      <Collapsible open={open}>
        <div className="divide-y divide-line-soft/50 border-t border-line-soft">
          {files.map((file) => {
            const { base, dir, full } = splitDisplayPath(file.path, projectCwd);
            return (
              <button
                key={file.key}
                type="button"
                title={full}
                onClick={() => openReview(file.key)}
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs transition-colors hover:bg-hover/60"
              >
                <FileIcon path={file.path} />
                <span className="shrink-0 font-medium text-ink">{base}</span>
                {dir !== "" ? (
                  <span className="min-w-0 flex-1 truncate text-ink-faint">{dir}</span>
                ) : (
                  <span className="flex-1" />
                )}
                {file.entries.length > 1 && (
                  <span
                    className="shrink-0 rounded bg-hover/80 px-1 py-0.5 font-mono text-[10px] leading-none text-ink-faint"
                    title={`${file.entries.length} edits in this turn`}
                  >
                    {`×${file.entries.length}`}
                  </span>
                )}
                <span className="shrink-0 font-mono tabular-nums">
                  <span className="text-signal">+{file.added}</span>{" "}
                  <span className="text-rose">−{file.removed}</span>
                </span>
              </button>
            );
          })}
        </div>
      </Collapsible>
    </div>
  );
});
