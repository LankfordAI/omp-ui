import { useEffect, useState } from "react";
import type { RoutineRunRow } from "@omp-ui/core/routine";
import { cn } from "../../lib/cn";
import { relativeTime } from "../../lib/format";
import { findRecord, useStore } from "../../store";
import { Button, Chip } from "../ui";
import {
  POST_SCRIPT_LABEL,
  POST_SCRIPT_TONE,
  formatRunDuration,
  formatRunSpend,
  isLiveRunOutcome,
  outcomeDisplay,
  reasonLabel,
  resolveRunSpend,
} from "./routine-format";

/**
 * One routine's run history (ADR-0100): routine-runs.json is the sole audit
 * log, fixed strings only. A row whose session still exists opens it; a
 * pruned or never-started run says so instead of offering a dead link.
 */
export function RunHistoryList({
  runs,
  onOpen,
  onCancelRun,
  stoppingTabIds,
  readOnly = false,
}: {
  runs: readonly RoutineRunRow[];
  onOpen: (tabId: string) => void;
  onCancelRun?: (run: RoutineRunRow) => void;
  stoppingTabIds?: ReadonlySet<string>;
  readOnly?: boolean;
}) {
  const state = useStore((s) => s.state);
  const hasLive = runs.some((run) => isLiveRunOutcome(run.outcome));
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!hasLive) return;
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [hasLive]);

  if (runs.length === 0) return <p className="text-xs text-ink-faint">No runs yet.</p>;
  return (
    <ul data-run-history className="divide-y divide-line-soft rounded-lg border border-line-soft bg-raised/60">
      {runs.map((run) => {
        const summary = run.tabId !== null && !run.pruned ? findRecord(state, run.tabId) : undefined;
        const reachable = summary !== undefined;
        const isLive = isLiveRunOutcome(run.outcome);
        const waiting = run.outcome === "waiting-approval";
        const outcome = outcomeDisplay(run);
        const duration = formatRunDuration(run.firedAtMs, run.finishedAtMs, isLive ? nowMs : undefined);
        const spendText = formatRunSpend(resolveRunSpend(run, summary));
        const driftCount = run.addedLaterCount ?? 0;
        const stopping = run.tabId !== null && stoppingTabIds?.has(run.tabId) === true;
        const canCancel = isLive && run.tabId !== null && !readOnly && onCancelRun !== undefined;
        return (
          <li
            key={run.id}
            data-run-row={run.outcome}
            className={cn("flex flex-wrap items-center gap-2.5 px-3.5 py-2.5 text-xs", waiting && "bg-copper-wash/40")}
          >
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <Chip tone={outcome.tone}>{outcome.label}</Chip>
                {run.postScript !== undefined && (
                  <Chip tone={POST_SCRIPT_TONE[run.postScript]}>{POST_SCRIPT_LABEL[run.postScript]}</Chip>
                )}
                {driftCount > 0 && (
                  <Chip tone="copper">{`${driftCount} new tool${driftCount === 1 ? "" : "s"} (Ask)`}</Chip>
                )}
                {run.trigger === "manual" && <Chip>Run now</Chip>}
                {run.trigger === "late" && run.missed > 0 && (
                  <span className="text-ink-faint">{`${run.missed} missed`}</span>
                )}
                <span className="tabular-nums text-ink-faint">{relativeTime(new Date(run.firedAtMs).toISOString())}</span>
                {duration !== null && (
                  <span
                    data-run-duration
                    title="Elapsed time since fire (includes pre-run setup and approval waits)"
                    className="tabular-nums text-ink-faint"
                  >
                    {`· ${duration}`}
                  </span>
                )}
                {spendText !== null && (
                  <span data-run-spend className="tabular-nums text-ink-faint">
                    {`· ${spendText}`}
                  </span>
                )}
                {run.pruned && <span className="text-ink-faint">· pruned</span>}
              </div>
              {run.reasonCode !== null && <p className="text-ink-mid">{reasonLabel(run.reasonCode)}</p>}
              {run.staleCatalog && <p className="text-copper">Some MCP servers were unreachable; showing last-known tools.</p>}
            </div>
            {isLive && run.tabId !== null ? (
              <div className="flex flex-wrap items-center gap-1.5">
                {reachable && (
                  <Button
                    size="xs"
                    variant={waiting ? "solid" : "ghost"}
                    tone={waiting ? "copper" : "neutral"}
                    onClick={() => onOpen(run.tabId!)}
                  >
                    {waiting ? "Review approval" : "Open live run"}
                  </Button>
                )}
                {canCancel && (
                  <Button
                    size="xs"
                    variant="ghost"
                    tone="rose"
                    disabled={stopping}
                    onClick={() => onCancelRun(run)}
                  >
                    {stopping ? "Cancelling…" : "Cancel run"}
                  </Button>
                )}
                {!reachable && !canCancel && <span className="px-2 text-ink-faint">No session</span>}
              </div>
            ) : reachable ? (
              <Button
                size="xs"
                variant="ghost"
                tone="neutral"
                onClick={() => onOpen(run.tabId!)}
              >
                Open session
              </Button>
            ) : (
              <span className="px-2 text-ink-faint">No session</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
