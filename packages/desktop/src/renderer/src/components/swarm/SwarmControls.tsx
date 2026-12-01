import { useEffect, useState } from "react";
import type { SwarmSummary } from "@omp-ui/core/types";
import { useStore } from "../../store";
import { Button } from "../ui";

export function SwarmControls({
  tabId,
  summary,
  pauseReason,
}: {
  tabId: string;
  summary: SwarmSummary;
  pauseReason: string | null;
}) {
  const [confirmStop, setConfirmStop] = useState(false);
  const stopSwarm = useStore((s) => s.stopSwarm);
  const resumeSwarm = useStore((s) => s.resumeSwarm);

  useEffect(() => {
    if (!confirmStop) return;
    const timer = setTimeout(() => setConfirmStop(false), 5_000);
    return () => clearTimeout(timer);
  }, [confirmStop]);

  if (summary.status === "closed") return null;

  const spendCapPaused =
    (pauseReason !== null && /spend cap/i.test(pauseReason)) ||
    (summary.spendCapUsd !== null && summary.totalSpendUsd >= summary.spendCapUsd);

  return (
    <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">
      {summary.status === "paused" &&
        (spendCapPaused ? (
          <Button
            size="xs"
            tone="signal"
            onClick={() => void resumeSwarm(tabId, { spendCapUsd: null })}
            title="Clear spend cap and resume swarm"
          >
            Clear cap &amp; resume
          </Button>
        ) : (
          <Button
            size="xs"
            tone="signal"
            onClick={() => void resumeSwarm(tabId)}
            title="Resume paused swarm"
          >
            Resume
          </Button>
        ))}
      {confirmStop ? (
        <>
          <Button
            size="xs"
            tone="rose"
            onClick={() => {
              setConfirmStop(false);
              void stopSwarm(tabId);
            }}
          >
            Confirm stop
          </Button>
          <Button size="xs" onClick={() => setConfirmStop(false)}>
            Cancel
          </Button>
        </>
      ) : (
        <Button
          size="xs"
          tone="rose"
          onClick={() => setConfirmStop(true)}
          title="Stop swarm, abort running turns, and preserve unlanded worktrees"
        >
          Stop
        </Button>
      )}
    </div>
  );
}
