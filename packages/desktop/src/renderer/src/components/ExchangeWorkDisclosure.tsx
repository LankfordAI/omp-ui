import { Fragment, memo, useEffect, useState, type ReactNode } from "react";
import {
  REQUEST_STALL_DISPLAY_MS,
  formatLiveRetryStatus,
  type LiveRetryState,
} from "@omp-ui/core/request-telemetry";
import { cn } from "../lib/cn";
import { formatCompactDuration, formatDuration } from "../lib/duration";
import type { CleanExchangeWork, CleanWorkMeta, CleanWorkTurn } from "../lib/clean-exchange";
import { Chevron, Collapsible } from "./ui";

function StepCircleIcon() {
  return (
    <svg
      viewBox="0 0 12 12"
      aria-hidden="true"
      focusable="false"
      className="size-3 shrink-0"
    >
      <circle
        cx="6"
        cy="6"
        r="4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
      />
    </svg>
  );
}

/**
 * One Level-1 turn row inside `ExchangeWorkDisclosure`: shows a compact
 * single-line headline with optional step count and duration, expanding on
 * click (or synchronously on Cmd+F / reveal) into its full Level-2 detail.
 */
const WorkTurnRow = memo(function WorkTurnRow({
  turn,
  findActiveId,
  findNonce,
  revealId,
  revealSeq,
  hostByChildId,
  findClassById,
  renderTurnBody,
}: {
  turn: CleanWorkTurn;
  findActiveId?: string;
  findNonce?: number;
  revealId?: string;
  revealSeq?: number;
  hostByChildId: ReadonlyMap<string, string>;
  findClassById: ReadonlyMap<string, string> | null;
  renderTurnBody: (turn: CleanWorkTurn, options: { directThinking: boolean }) => ReactNode;
}) {
  const [manualOpen, setManualOpen] = useState<boolean | null>(null);

  const containsTarget = (id: string | undefined): boolean => {
    if (id === undefined) return false;
    if (turn.containedIds.has(id)) return true;
    const host = hostByChildId.get(id);
    return host !== undefined && turn.containedIds.has(host);
  };

  // Synchronous auto-open during render so Collapsible mounts Level-2 children
  // before TranscriptView's reveal layout effect runs `scrollIntoView`.
  const findJumpKey =
    containsTarget(findActiveId) ? `f:${findActiveId}#${findNonce ?? 0}` : undefined;
  const revealJumpKey =
    containsTarget(revealId) ? `r:${revealId}#${revealSeq ?? 0}` : undefined;
  const jumpKey = findJumpKey ?? revealJumpKey;

  const [forcedKey, setForcedKey] = useState<string | undefined>(undefined);
  if (jumpKey !== forcedKey) {
    setForcedKey(jumpKey);
    if (jumpKey !== undefined) {
      setManualOpen(true);
    }
  }

  const open = manualOpen ?? (turn.assistant?.interrupted === true);

  let collapsedFindClass: string | undefined;
  if (!open && findClassById !== null && findClassById.size > 0) {
    for (const id of turn.containedIds) {
      const cls = findClassById.get(id);
      if (cls === undefined) continue;
      if (cls.includes("find-hit-active")) {
        collapsedFindClass = "find-hit find-hit-active";
        break;
      }
      collapsedFindClass = "find-hit";
    }
  }

  const showSteps = turn.stepCount > 1 && !turn.headlineCoversSteps;
  const showErrors = turn.errorCount > 0;
  const errorLabel = turn.errorCount === 1 ? "1 error" : `${turn.errorCount} errors`;
  const durationText = turn.durationMs !== undefined ? formatDuration(turn.durationMs) : undefined;

  return (
    <div className="min-w-0">
      <button
        type="button"
        aria-expanded={open}
        data-work-turn={turn.key}
        onClick={() => setManualOpen(!open)}
        className={cn(
          "flex w-full min-w-0 items-center gap-1.5 rounded px-1 py-0.5 text-left text-xs text-ink-dim transition-colors duration-150 hover:bg-hover/50 hover:text-ink",
          collapsedFindClass,
        )}
      >
        <Chevron open={open} className="shrink-0 text-ink-faint" />
        {turn.isActive ? (
          <span
            aria-hidden="true"
            className="size-1.5 shrink-0 animate-pulse rounded-full bg-signal"
          />
        ) : showErrors ? (
          <span
            aria-hidden="true"
            className="size-1.5 shrink-0 rounded-full bg-rose"
          />
        ) : null}
        <span className="min-w-0 flex-1 truncate">{turn.headline}</span>
        {(showErrors || showSteps || durationText !== undefined) && (
          <span className="flex shrink-0 items-center gap-1 text-ink-faint tabular-nums">
            {showErrors && (
              <span data-work-turn-errors className="text-rose">
                {errorLabel}
              </span>
            )}
            {showErrors && (showSteps || durationText !== undefined) && (
              <span aria-hidden="true">·</span>
            )}
            {showSteps && <span>{`${turn.stepCount} steps`}</span>}
            {showSteps && durationText !== undefined && <span aria-hidden="true">·</span>}
            {durationText !== undefined && <span>{durationText}</span>}
          </span>
        )}
      </button>
      <Collapsible open={open} unmountWhenClosed={true}>
        <div className="mt-1.5 mb-1 ml-2 flex flex-col gap-1.5 border-l border-line-soft pl-3">
          {renderTurnBody(turn, { directThinking: false })}
        </div>
      </Collapsible>
    </div>
  );
});

/**
 * Clean-mode intermediate work disclosure (issues #1487, #1490): folds an
 * exchange's thinking, tool calls, tool groups, and intermediate turns behind
 * one quiet borderless inline line (`Worked for 6m > · ○ 7 steps`, `Thought
 * for 8s >`, or live `Working 14s · Reading file >`).
 *
 * Expanding Level 0 reveals a compact single-line turn outline (Level 1), or
 * opens `ThinkingPane` directly when the exchange holds only a single
 * thinking-only turn. Expanding a turn mounts its Level-2 detail on demand.
 *
 * Both levels unmount when collapsed (`Collapsible unmountWhenClosed`) so
 * closed exchanges and collapsed turns hold zero hidden card DOM, and both
 * open synchronously during render when `Cmd+F` or an external reveal targets
 * any contained item.
 */
export const ExchangeWorkDisclosure = memo(function ExchangeWorkDisclosure({
  work,
  isWorking,
  liveRetry,
  streamStallMs,
  requestStartedAt,
  findActiveId,
  findNonce,
  revealId,
  revealSeq,
  hostByChildId,
  findClassById,
  renderTurnBody,
  renderMetaRow,
}: {
  work: CleanExchangeWork;
  isWorking: boolean;
  liveRetry?: LiveRetryState | null;
  streamStallMs?: number;
  requestStartedAt?: number;
  findActiveId?: string;
  findNonce?: number;
  revealId?: string;
  revealSeq?: number;
  hostByChildId: ReadonlyMap<string, string>;
  findClassById: ReadonlyMap<string, string> | null;
  renderTurnBody: (turn: CleanWorkTurn, options: { directThinking: boolean }) => ReactNode;
  renderMetaRow: (entry: CleanWorkMeta, index: number) => ReactNode;
}) {
  const [manualOpen, setManualOpen] = useState<boolean | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const hasLiveRetry = isWorking && liveRetry !== undefined && liveRetry !== null;
  const needsLiveTick =
    isWorking && (work.startedAtMs !== undefined || hasLiveRetry || requestStartedAt !== undefined);

  // Tick once per second ONLY while this trailing exchange is actively working.
  useEffect(() => {
    if (!needsLiveTick) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [needsLiveTick]);
  const containsTarget = (id: string | undefined): boolean => {
    if (id === undefined) return false;
    if (work.containedIds.has(id)) return true;
    const host = hostByChildId.get(id);
    return host !== undefined && work.containedIds.has(host);
  };

  // Synchronous auto-open during render (mirroring ToolGroupCard.tsx:82-90) so
  // Collapsible mounts its children before TranscriptView's reveal layout effect
  // queries `[data-item-id]` and calls `scrollIntoView`.
  const findJumpKey =
    containsTarget(findActiveId) ? `f:${findActiveId}#${findNonce ?? 0}` : undefined;
  const revealJumpKey =
    containsTarget(revealId) ? `r:${revealId}#${revealSeq ?? 0}` : undefined;
  const jumpKey = findJumpKey ?? revealJumpKey;

  const [forcedKey, setForcedKey] = useState<string | undefined>(undefined);
  if (jumpKey !== forcedKey) {
    setForcedKey(jumpKey);
    if (jumpKey !== undefined) {
      setManualOpen(true);
    }
  }

  const open = manualOpen ?? (work.interrupted === true);

  // Indicate non-active find hits on the collapsed trigger before jumping.
  let collapsedFindClass: string | undefined;
  if (!open && findClassById !== null && findClassById.size > 0) {
    for (const id of work.containedIds) {
      const cls = findClassById.get(id);
      if (cls === undefined) continue;
      if (cls.includes("find-hit-active")) {
        collapsedFindClass = "find-hit find-hit-active";
        break;
      }
      collapsedFindClass = "find-hit";
    }
  }

  const liveElapsedMs =
    isWorking && work.startedAtMs !== undefined ? Math.max(0, nowMs - work.startedAtMs) : undefined;
  const displayElapsedMs = isWorking ? liveElapsedMs : work.elapsedMs;
  const compactDuration =
    displayElapsedMs !== undefined ? formatCompactDuration(displayElapsedMs) : "";
  const exactDurationTitle =
    displayElapsedMs !== undefined && displayElapsedMs > 0
      ? formatDuration(displayElapsedMs)
      : undefined;
  const stepsLabel =
    work.toolCount > 0
      ? work.toolCount === 1
        ? "1 step"
        : `${work.toolCount} steps`
      : null;
  const errorsLabel =
    work.errorCount > 0
      ? work.errorCount === 1
        ? "1 error"
        : `${work.errorCount} errors`
      : null;

  let primaryLabel: string;
  if (isWorking) {
    primaryLabel = compactDuration !== "" ? `Working ${compactDuration}` : "Working";
  } else if (work.toolCount > 0) {
    primaryLabel = compactDuration !== "" ? `Worked for ${compactDuration}` : "Worked";
  } else if (work.hasThinking) {
    // omp 19.4.1 measures each thinking block itself: prefer the model's own
    // thinking time over the wall-clock span when it reported one (issue #1513).
    const thoughtMs = work.thinkingMs ?? work.elapsedMs;
    const thoughtDuration = thoughtMs !== undefined ? formatCompactDuration(thoughtMs) : "";
    primaryLabel = thoughtDuration !== "" ? `Thought for ${thoughtDuration}` : "Thought";
  } else {
    primaryLabel = "Details";
  }

  const waitForResponseMs =
    isWorking && !hasLiveRetry && requestStartedAt !== undefined
      ? Math.max(0, nowMs - requestStartedAt)
      : undefined;
  const showStreamStall =
    isWorking && !hasLiveRetry && streamStallMs !== undefined && streamStallMs >= REQUEST_STALL_DISPLAY_MS;
  const showWaitingForResponse =
    isWorking &&
    !hasLiveRetry &&
    !showStreamStall &&
    waitForResponseMs !== undefined &&
    waitForResponseMs >= REQUEST_STALL_DISPLAY_MS &&
    work.entries.length === 0;

  const retryStatusText = hasLiveRetry ? formatLiveRetryStatus(liveRetry, nowMs) : undefined;
  const quietStatusText = showStreamStall
    ? `No data for ${formatDuration(streamStallMs)}`
    : showWaitingForResponse && waitForResponseMs !== undefined
      ? `Waiting for response ${formatDuration(waitForResponseMs)}`
      : undefined;
  const copperStatusText = retryStatusText ?? quietStatusText;

  const hasBody = work.entries.length > 0 || hasLiveRetry;
  const singleThinkingTurn =
    !hasLiveRetry &&
    work.entries.length === 1 &&
    work.entries[0]!.kind === "turn" &&
    work.entries[0]!.isThinkingOnly
      ? work.entries[0]!
      : null;
  return (
    <div
      className="min-w-0"
      data-exchange-work={work.key}
      data-interrupted={work.interrupted ? "" : undefined}
    >
      <button
        type="button"
        aria-expanded={open}
        disabled={!hasBody}
        onClick={() => {
          if (!hasBody) return;
          setManualOpen(!open);
        }}
        title={exactDurationTitle}
        className={cn(
          "inline-flex max-w-full items-center gap-1.5 rounded px-0.5 py-0.5 text-left text-sm text-ink-faint transition-colors duration-150",
          hasBody && "hover:text-ink-mid",
          collapsedFindClass,
        )}
      >
        {isWorking && (
          <span
            aria-hidden="true"
            className={cn(
              "size-1.5 shrink-0 animate-pulse rounded-full",
              copperStatusText !== undefined ? "bg-copper" : "bg-signal",
            )}
          />
        )}
        <span className="shrink-0 tabular-nums">{primaryLabel}</span>
        {copperStatusText !== undefined ? (
          <>
            <span aria-hidden="true">·</span>
            <span
              data-live-request-status
              className="min-w-0 truncate text-copper tabular-nums"
            >
              {copperStatusText}
            </span>
          </>
        ) : (
          isWorking &&
          work.liveStatus !== undefined && (
            <>
              <span aria-hidden="true">·</span>
              <span className="min-w-0 truncate">{work.liveStatus}</span>
            </>
          )
        )}
        {hasBody && <Chevron open={open} className="shrink-0 text-ink-faint" />}
        {stepsLabel !== null && (
          <>
            <span aria-hidden="true">·</span>
            <span className="inline-flex shrink-0 items-center gap-1 tabular-nums">
              <StepCircleIcon />
              <span>{stepsLabel}</span>
            </span>
          </>
        )}
        {errorsLabel !== null && (
          <>
            <span aria-hidden="true">·</span>
            <span
              data-exchange-work-errors
              className="inline-flex shrink-0 items-center gap-1 text-rose tabular-nums"
            >
              <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-rose" />
              <span>{errorsLabel}</span>
            </span>
          </>
        )}
      </button>

      {hasBody && (
        <Collapsible open={open} unmountWhenClosed={true}>
          <div className="mt-2 ml-1 flex flex-col gap-1 border-l border-line pl-3">
            {hasLiveRetry && (
              <div
                data-live-retry-detail
                className="flex flex-wrap items-center gap-x-2 gap-y-0.5 py-0.5 text-xs text-ink-dim tabular-nums"
              >
                <span className="text-copper">
                  Attempt {liveRetry.attempt}
                  {liveRetry.maxAttempts !== undefined ? `/${liveRetry.maxAttempts}` : ""}
                </span>
                {liveRetry.status !== undefined && <span>HTTP {liveRetry.status}</span>}
                <span>Backoff {formatDuration(liveRetry.delayMs)}</span>
                {liveRetry.reason !== undefined && (
                  <span className="min-w-0 break-words text-ink-faint">{liveRetry.reason}</span>
                )}
              </div>
            )}
            {singleThinkingTurn !== null
              ? renderTurnBody(singleThinkingTurn, { directThinking: true })
              : work.entries.map((entry, index) =>
                  entry.kind === "meta" ? (
                    <Fragment key={entry.key}>{renderMetaRow(entry, index)}</Fragment>
                  ) : (
                    <WorkTurnRow
                      key={entry.key}
                      turn={entry}
                      findActiveId={findActiveId}
                      findNonce={findNonce}
                      revealId={revealId}
                      revealSeq={revealSeq}
                      hostByChildId={hostByChildId}
                      findClassById={findClassById}
                      renderTurnBody={renderTurnBody}
                    />
                  ),
                )}
          </div>
        </Collapsible>
      )}
    </div>
  );
});
