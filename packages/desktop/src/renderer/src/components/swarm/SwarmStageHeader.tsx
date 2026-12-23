import { useEffect, useState } from "react";
import { isSwarmReopenable } from "@omp-ui/core/swarm";
import { swarmHeadline } from "../../lib/swarm-stage";
import { setSwarmStageView, useSwarmStageView } from "../../lib/swarm-stage-view";
import { useStore } from "../../store";
import { Button, Dot } from "../ui";
import { SwarmControls } from "./SwarmControls";
import { useSwarmStage } from "./useSwarmStage";

export function SwarmStageHeader({
  tabId,
  surface,
  stageActive,
  onSurfaceChange,
  onContinueSwarm,
}: {
  tabId: string;
  surface: "stage" | "transcript";
  stageActive: boolean;
  onSurfaceChange: (next: "stage" | "transcript") => void;
  onContinueSwarm?: () => void;
}) {
  const { swarmId, summary, detail, cache } = useSwarmStage(tabId);
  const view = useSwarmStageView();
  const [approvalCursor, setApprovalCursor] = useState(0);
  const loadSwarm = useStore((s) => s.loadSwarm);
  const openSession = useStore((s) => s.openSession);
  const queueComposerText = useStore((s) => s.queueComposerText);

  useEffect(() => {
    if (swarmId) void loadSwarm(tabId);
  }, [tabId, swarmId, loadSwarm]);

  const status = summary?.status ?? null;
  const reopenable = isSwarmReopenable(status, detail?.meta.closeReason ?? summary?.closeReason);
  const pendingApprovalTabIds = summary?.pendingApprovalTabIds ?? [];
  const needsYouTabIds = pendingApprovalTabIds.filter((id) => id !== tabId);

  const headline =
    detail !== null && summary !== null
      ? swarmHeadline({
          status: summary.status,
          pauseReason: detail.meta.pauseReason,
          members: detail.meta.members,
          pendingApprovalTabIds,
        })
      : null;

  const spendLabel =
    summary !== null
      ? summary.spendCapUsd !== null
        ? `$${summary.totalSpendUsd.toFixed(2)} / $${summary.spendCapUsd.toFixed(2)}`
        : `$${summary.totalSpendUsd.toFixed(2)}`
      : "$0.00";

  const jumpToNextApproval = () => {
    if (needsYouTabIds.length === 0) return;
    const nextTab = needsYouTabIds[approvalCursor % needsYouTabIds.length]!;
    setApprovalCursor((c) => c + 1);
    void openSession(nextTab);
  };

  return (
    <header
      className="shrink-0 border-b border-line bg-raised/60 px-3 py-2"
      style={{ paddingRight: "calc(0.75rem + var(--session-card-inset, 0px))" }}
    >
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
        <span className="inline-flex shrink-0 items-center gap-1.5 text-xs font-medium">
          {status === "active" ? (
            <>
              <Dot tone="signal" pulse />
              <span className="text-signal">Live</span>
            </>
          ) : status === "paused" ? (
            <>
              <Dot tone="rose" />
              <span className="text-rose">Paused</span>
            </>
          ) : (
            <>
              <Dot tone="neutral" />
              <span className="text-ink-faint">Closed</span>
            </>
          )}
        </span>

        <h2 className="min-w-0 max-w-[260px] truncate font-display text-sm font-semibold text-ink">
          {summary?.title ?? "Swarm"}
        </h2>

        {headline !== null && (
          <p title={headline} className="min-w-0 truncate text-xs text-ink-dim">
            {headline}
          </p>
        )}

        <div className="ml-auto flex flex-wrap items-center gap-2">
          {needsYouTabIds.length > 0 && (
            <button
              type="button"
              onClick={jumpToNextApproval}
              className="rounded border border-copper/40 bg-copper-wash px-1.5 py-0.5 text-[11px] font-medium text-copper hover:bg-hover"
            >
              {`${needsYouTabIds.length} need${needsYouTabIds.length === 1 ? "s" : ""} you`}
            </button>
          )}

          <span
            className="font-mono text-xs tabular-nums text-ink-faint"
            title={
              summary !== null && summary.spendCapUsd !== null
                ? `Swarm total spend across all members (cap $${summary.spendCapUsd.toFixed(2)})`
                : "Swarm total spend across all members"
            }
          >
            {spendLabel}
          </span>

          {stageActive && (
            <div
              role="tablist"
              aria-label="Swarm stage views"
              className="inline-flex items-center gap-0.5 rounded border border-line bg-sunken p-0.5"
            >
              <button
                type="button"
                role="tab"
                aria-selected={view === "board"}
                onClick={() => setSwarmStageView("board")}
                className={`rounded px-2 py-0.5 text-xs font-medium transition-colors ${
                  view === "board" ? "bg-hover text-ink" : "text-ink-dim hover:text-ink"
                }`}
              >
                Board
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={view === "lanes"}
                onClick={() => setSwarmStageView("lanes")}
                className={`rounded px-2 py-0.5 text-xs font-medium transition-colors ${
                  view === "lanes" ? "bg-hover text-ink" : "text-ink-dim hover:text-ink"
                }`}
              >
                Lanes
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={view === "constellation"}
                onClick={() => setSwarmStageView("constellation")}
                className={`rounded px-2 py-0.5 text-xs font-medium transition-colors ${
                  view === "constellation" ? "bg-hover text-ink" : "text-ink-dim hover:text-ink"
                }`}
              >
                Constellation
              </button>
            </div>
          )}

          <div
            role="group"
            aria-label="Tab surface"
            className="inline-flex items-center gap-0.5 rounded border border-line bg-sunken p-0.5"
          >
            <button
              type="button"
              aria-pressed={surface === "stage"}
              onClick={() => onSurfaceChange("stage")}
              className={`rounded px-2 py-0.5 text-xs font-medium transition-colors ${
                surface === "stage" ? "bg-hover text-ink" : "text-ink-dim hover:text-ink"
              }`}
            >
              Swarm
            </button>
            <button
              type="button"
              aria-pressed={surface === "transcript"}
              onClick={() => onSurfaceChange("transcript")}
              className={`rounded px-2 py-0.5 text-xs font-medium transition-colors ${
                surface === "transcript" ? "bg-hover text-ink" : "text-ink-dim hover:text-ink"
              }`}
            >
              Transcript
            </button>
          </div>

          {summary !== null && summary.status !== "closed" && (
            <SwarmControls
              tabId={tabId}
              summary={summary}
              pauseReason={detail?.meta.pauseReason ?? null}
            />
          )}
          {status === "closed" && reopenable && !stageActive && onContinueSwarm !== undefined && (
            <Button size="xs" tone="signal" onClick={onContinueSwarm}>
              Continue swarm
            </Button>
          )}
          {status === "closed" && (
            <Button
              size="xs"
              tone={reopenable && !stageActive && onContinueSwarm !== undefined ? undefined : "signal"}
              onClick={() => {
                onSurfaceChange("transcript");
                queueComposerText(tabId, "/swarm ");
              }}
            >
              New swarm
            </Button>
          )}
        </div>
      </div>
      {summary?.status === "paused" && detail?.meta.pauseReason && (
        <p className="mt-1.5 rounded border border-rose-dim/50 bg-rose-wash px-2 py-1 text-xs text-rose">
          {detail.meta.pauseReason}
        </p>
      )}

      {cache?.error && (
        <p className="mt-1.5 rounded border border-rose-dim/50 bg-rose-wash px-2 py-1 text-xs text-rose">
          {cache.error}
        </p>
      )}
    </header>
  );
}
