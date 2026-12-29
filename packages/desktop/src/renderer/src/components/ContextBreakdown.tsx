import type { ContextBreakdownView } from "@omp-ui/core/context-breakdown";
import { cn } from "../lib/cn";
import { compactNum, exactNum } from "../lib/format";
import { Label } from "./ui";

/**
 * The per-category context breakdown as the context-breakdown bridge
 * published it (issue #1611, omp ≥ 19.4.7). omp owns the accounting: the six
 * coarse categories sum to `usedTokens`, and free space plus the
 * auto-compaction buffer fill out the window beside them. The bars are a
 * share of the whole context window, so the filled part of the row cluster
 * matches the gauge ring's fraction; free space and the buffer read as their
 * own rows because they are window capacity the session does not use.
 */
export function ContextBreakdownCluster({
  breakdown,
  className,
}: {
  breakdown: ContextBreakdownView;
  className?: string;
}) {
  const window = breakdown.contextWindow > 0 ? breakdown.contextWindow : 0;
  const share = (tokens: number): number => (window > 0 ? tokens / window : 0);
  return (
    <div className={cn("context-breakdown space-y-1 font-mono text-xs tabular-nums", className)}>
      {breakdown.categories.map((category) => {
        const percent = share(category.tokens) * 100;
        return (
          <div
            key={category.id}
            className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2"
            title={`${category.label}: ${exactNum(category.tokens)} tokens (${percent.toFixed(1)}% of window)`}
          >
            <span className="min-w-0 truncate text-ink-dim">{category.label}</span>
            <span className="flex items-center gap-1.5">
              <span
                aria-hidden
                className="h-1 rounded-full bg-signal"
                style={{ width: `${Math.max(category.tokens > 0 ? 2 : 0, Math.min(64, share(category.tokens) * 64))}px` }}
              />
              <span className="text-ink-mid">{compactNum(category.tokens)}</span>
            </span>
          </div>
        );
      })}
      {window > 0 && (
        <>
          <div
            className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 border-t border-line pt-1"
            title={`Free space: ${exactNum(breakdown.freeTokens)} of ${exactNum(window)} tokens`}
          >
            <span className="min-w-0 truncate text-ink-faint">Free</span>
            <span className="text-ink-faint">{compactNum(breakdown.freeTokens)}</span>
          </div>
          {breakdown.autoCompactBufferTokens > 0 && (
            <div
              className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2"
              title={
                breakdown.thresholdTokens !== null
                  ? `Auto-compaction buffer: ${exactNum(breakdown.autoCompactBufferTokens)} tokens kept in reserve; omp compacts past ${exactNum(breakdown.thresholdTokens)} of ${exactNum(window)}`
                  : `Auto-compaction buffer: ${exactNum(breakdown.autoCompactBufferTokens)} tokens kept in reserve`
              }
            >
              <span className="min-w-0 truncate text-ink-faint">Compaction buffer</span>
              <span className="text-ink-faint">{compactNum(breakdown.autoCompactBufferTokens)}</span>
            </div>
          )}
        </>
      )}
      {breakdown.snapcompactSavedTokens !== null && breakdown.snapcompactSavedTokens > 0 && (
        <div
          className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2"
          title={`Estimated snapcompact wire savings: ${exactNum(breakdown.snapcompactSavedTokens)} tokens not sent`}
        >
          <span className="min-w-0 truncate text-ink-faint">Snapcompact saved</span>
          <span className="text-signal">−{compactNum(breakdown.snapcompactSavedTokens)}</span>
        </div>
      )}
      {breakdown.archiveFrames !== undefined && breakdown.archiveFrames > 0 && (
        <div
          className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2"
          title="Snapcompact archive images included in the request behind the last reply."
        >
          <span className="min-w-0 truncate text-ink-faint">Archive frames in last reply</span>
          <span className="text-ink-mid">{exactNum(breakdown.archiveFrames)}</span>
        </div>
      )}
      {breakdown.occupancySource === "server" && breakdown.serverMeasuredTokens !== undefined && (
        <div
          className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 border-t border-line pt-1"
          title="The server's occupancy figure at the last reply, anchored to usage.contextTokens (not a live total). On omp 19.8.12+, omp does not compact on local transcript size alone when the server reports headroom."
        >
          <span className="min-w-0 truncate text-ink-faint">Server-reported at last reply</span>
          <span className="text-ink-mid">{compactNum(breakdown.serverMeasuredTokens)}</span>
        </div>
      )}
      {breakdown.occupancySource === "estimate" && (
        <div
          className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 border-t border-line pt-1"
          title="Local estimate from the last reply's usage — the server did not report context occupancy"
        >
          <span className="min-w-0 truncate text-ink-faint">Local estimate</span>
        </div>
      )}
    </div>
  );
}

/**
 * The separate server-occupancy report beside the RPC-driven local gauge. The
 * local gauge is computed from RPC contextUsage and stays untouched; this chip
 * shows the server's anchored figure (or its explicit estimate source) only.
 */
export function ServerOccupancyChip({ breakdown }: { breakdown: ContextBreakdownView }) {
  if (breakdown.occupancySource === "server" && breakdown.serverMeasuredTokens !== undefined) {
    return (
      <span
        className="font-mono text-xs tabular-nums text-ink-faint"
        title="The server's occupancy figure at the last reply, anchored to usage.contextTokens (not a live total). On omp 19.8.12+, omp does not compact on local transcript size alone when the server reports headroom."
      >
        Server-reported at last reply: {compactNum(breakdown.serverMeasuredTokens)}
      </span>
    );
  }
  if (breakdown.occupancySource === "estimate") {
    return (
      <span
        className="font-mono text-xs tabular-nums text-ink-faint"
        title="Local estimate from the last reply's usage — the server did not report context occupancy"
      >
        Local estimate
      </span>
    );
  }
  return null;
}

/** The labeled popover/sheet row wrapper the HUD's gauge sections share. */
export function ContextBreakdownSection({
  breakdown,
  className,
}: {
  breakdown: ContextBreakdownView;
  className?: string;
}) {
  return (
    <div className={cn("gauge-breakdown space-y-1.5", className)}>
      <div className="flex items-center justify-between gap-3">
        <Label>context split</Label>
        <span className="font-mono text-xs tabular-nums text-ink-mid">
          {`${compactNum(breakdown.usedTokens)} of ${breakdown.contextWindow > 0 ? compactNum(breakdown.contextWindow) : "?"} tok`}
        </span>
      </div>
      <ContextBreakdownCluster breakdown={breakdown} />
    </div>
  );
}
