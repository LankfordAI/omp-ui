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
  const pauseSwarm = useStore((s) => s.pauseSwarm);
  const stopSwarm = useStore((s) => s.stopSwarm);
  const resumeSwarm = useStore((s) => s.resumeSwarm);
  const defaultNextCap = Math.max(
    Math.ceil((summary.totalSpendUsd + 2) * 100) / 100,
    (summary.spendCapUsd ?? 0) * 2,
  );
  const [capInput, setCapInput] = useState(() => String(defaultNextCap));

  useEffect(() => {
    setCapInput(String(defaultNextCap));
  }, [defaultNextCap]);
  useEffect(() => {
    if (!confirmStop) return;
    const timer = setTimeout(() => setConfirmStop(false), 5_000);
    return () => clearTimeout(timer);
  }, [confirmStop]);

  if (summary.status === "closed") return null;

  const spendCapPaused =
    (pauseReason !== null && /spend cap/i.test(pauseReason)) ||
    (summary.spendCapUsd !== null && summary.totalSpendUsd >= summary.spendCapUsd);
  const nextMin = Math.round((summary.totalSpendUsd + 0.01) * 100) / 100;
  const parsedCap = Number(capInput);
  const canRaiseCap = Number.isFinite(parsedCap) && parsedCap > summary.totalSpendUsd;

  return (
    <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">
      {summary.status === "active" && (
        <Button
          size="xs"
          onClick={() => void pauseSwarm(tabId)}
          title="Pause swarm"
        >
          Pause
        </Button>
      )}
      {summary.status === "paused" &&
        (spendCapPaused ? (
          <>
            <input
              type="number"
              step="0.5"
              min={nextMin}
              aria-label="New spend cap (USD)"
              value={capInput}
              onChange={(e) => setCapInput(e.target.value)}
              className="w-20 rounded border border-line bg-sunken px-1.5 py-0.5 font-mono text-xs text-ink outline-none focus:border-line-focus"
            />
            <Button
              size="xs"
              tone="signal"
              disabled={!canRaiseCap}
              onClick={() => void resumeSwarm(tabId, { spendCapUsd: parsedCap })}
              title="Raise spend cap and resume swarm"
            >
              Raise &amp; resume
            </Button>
            <Button
              size="xs"
              tone="signal"
              onClick={() => void resumeSwarm(tabId, { spendCapUsd: null })}
              title="Clear spend cap and resume swarm"
            >
              Clear cap &amp; resume
            </Button>
          </>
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
