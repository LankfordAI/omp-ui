import { useMemo } from "react";
import type { PlanReviewPhase } from "@omp-ui/core/types";
import { findPlanReviewForPlanner } from "../lib/sidebar-sessions";
import { deriveSidebarSessionState, findRecord, useStore } from "../store";
import { Dot, type Tone } from "./ui";

const PHASE_LABEL: Record<PlanReviewPhase, string> = {
  building: "Building",
  "awaiting-planner": "Waiting for review",
  reviewing: "Reviewing",
  paused: "Paused",
  approved: "Approved",
  "needs-human": "Needs you",
  closed: "Closed",
};

const PHASE_CLASS: Record<PlanReviewPhase, string> = {
  building: "text-copper",
  "awaiting-planner": "text-copper",
  reviewing: "text-signal",
  paused: "text-ink-faint",
  approved: "text-signal",
  "needs-human": "text-rose",
  closed: "text-ink-faint",
};

/**
 * Sidebar tether rendered directly beneath a linked planner session's row or
 * attention card (issue #1690). Displays review phase, exchange count,
 * clickable nested builder row, and Pause / Send for review action.
 */
export function PlanReviewTether({
  plannerTabId,
  parentTitle,
  onActivate,
}: {
  plannerTabId: string;
  parentTitle: string;
  onActivate?: () => void;
}) {
  const state = useStore((s) => s.state);
  const activeTabId = useStore((s) => s.activeTabId);
  const rpcMap = useStore((s) => s.rpc);
  const openSession = useStore((s) => s.openSession);
  const pausePlanReview = useStore((s) => s.pausePlanReview);
  const triggerPlanReview = useStore((s) => s.triggerPlanReview);

  const summary = useMemo(
    () => findPlanReviewForPlanner(state, plannerTabId),
    [state, plannerTabId],
  );
  const builder = useMemo(
    () => (summary ? findRecord(state, summary.builderTabId) : undefined),
    [state, summary],
  );

  if (!summary) return null;

  const isActivePhase =
    summary.phase === "building" ||
    summary.phase === "awaiting-planner" ||
    summary.phase === "reviewing";
  const canTriggerReview =
    (summary.phase === "paused" || summary.phase === "needs-human") &&
    builder !== undefined &&
    builder.turnRunning !== true &&
    builder.awaitingHumanAnswer !== true;

  const derived = builder ? deriveSidebarSessionState(builder, rpcMap[builder.tabId]) : "dormant";
  const dotTone: Tone =
    derived === "awaiting-answer"
      ? "iris"
      : derived === "working" || derived === "awaiting-work"
        ? "copper"
        : derived === "ready" || builder?.live === "live"
          ? "signal"
          : "neutral";
  const pulse =
    derived === "working" || derived === "awaiting-work" || derived === "awaiting-answer";
  const selected = activeTabId === summary.builderTabId;

  return (
    <div
      role="group"
      aria-label={`Linked review loop for “${parentTitle}”`}
      data-plan-review-tether={summary.linkId}
      className="relative z-[1] mx-3 mb-2 border-l border-line-strong pl-2"
    >
      <div className="flex min-w-0 items-center justify-between gap-1 px-1 py-0.5 text-xs">
        <span className="min-w-0 truncate text-ink-faint">
          <span className={PHASE_CLASS[summary.phase]}>{PHASE_LABEL[summary.phase]}</span>
          {" · "}
          <span className="font-mono">{`${summary.exchanges}/${summary.maxExchanges}`}</span>
        </span>
        {isActivePhase && (
          <button
            type="button"
            onClick={() => void pausePlanReview(plannerTabId)}
            className="shrink-0 rounded px-1.5 py-0.5 text-[11px] text-ink-mid hover:bg-hover hover:text-ink"
          >
            Pause
          </button>
        )}
        {(summary.phase === "paused" || summary.phase === "needs-human") && (
          <button
            type="button"
            disabled={!canTriggerReview}
            onClick={() => void triggerPlanReview(plannerTabId)}
            className="shrink-0 rounded px-1.5 py-0.5 text-[11px] text-signal hover:bg-hover disabled:opacity-45"
          >
            Send for review
          </button>
        )}
      </div>
      {builder && (
        <button
          type="button"
          data-plan-review-builder-tab={builder.tabId}
          data-planner-tab={plannerTabId}
          onClick={() => {
            void openSession(builder.tabId);
            onActivate?.();
          }}
          className={`flex w-full min-w-0 items-center gap-1.5 rounded px-1.5 py-0.5 text-left text-xs hover:bg-hover ${
            selected ? "bg-selected text-ink" : "text-ink-dim"
          }`}
        >
          <Dot tone={dotTone} pulse={pulse} />
          <span className="min-w-0 flex-1 truncate">{builder.title || "Linked builder"}</span>
          {derived === "awaiting-answer" && (
            <span className="shrink-0 text-[10px] text-iris">Waiting</span>
          )}
        </button>
      )}
    </div>
  );
}
