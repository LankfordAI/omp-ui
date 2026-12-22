import { useCallback, useEffect, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { PLAN_TRANSCRIPT_COMMAND, PLAN_TRANSCRIPT_STATUS_KEY } from "@omp-ui/core/plan";
import type { ProposedPlan } from "@omp-ui/core/types";
import { proposedPlansFor } from "../../lib/proposed-plans";
import { findRecord, useStore } from "../../store";
import { transcriptPlanStatus, transcriptPlanUnavailable } from "../../store/slices/plan-execution";
import { TranscriptPlanPicker } from "../TranscriptPlanPicker";
import { Button, Chip, Dot, Empty, type Tone } from "../ui";

const PLAN_TONE: Record<ProposedPlan["status"], Tone> = {
  pending: "copper",
  executed: "signal",
  refined: "neutral",
  invalidated: "rose",
  dismissed: "neutral",
};
const PLAN_LABEL: Record<ProposedPlan["status"], string> = {
  pending: "Waiting on you",
  executed: "Executed",
  refined: "Sent back",
  invalidated: "Source changed",
  dismissed: "Dismissed",
};

/**
 * This session's proposed plans, from the main-owned record (ADR-0033), so the
 * list survives a restart. The pending plan with a live gate — the one omp's
 * agent is blocked on — is actionable: review re-opens the modal, request
 * changes sends the planner back to revise, and "not now" leaves it pending
 * until later. A pending plan whose gate died with its process is interrupted:
 * re-present raises a real review without an agent turn, dismiss stops
 * tracking it. Settled plans stay as a dim record of the session's plan history.
 */
export function PlansPage({ tabId }: { tabId: string }) {
  const { sessionId, awaitingHumanAnswer, pendingPlanFilePath, plansSig } = useStore(
    useShallow((s) => {
      const rec = findRecord(s.state, tabId);
      const list = proposedPlansFor(rec);
      return {
        sessionId: rec?.sessionId ?? null,
        awaitingHumanAnswer: rec?.awaitingHumanAnswer === true,
        pendingPlanFilePath: rec?.pendingPlan?.planFilePath ?? null,
        plansSig: list.length === 0 ? "" : list.map((p) => `${p.key}\u0000${p.status}\u0000${p.title}`).join("\u0001"),
      };
    }),
  );
  const reviewPath = useStore((s) => s.rpc[tabId]?.planReview?.request.planFilePath);
  const deferred = useStore((s) => s.rpc[tabId]?.planDeferred === true);
  const tabReady = useStore((s) => s.rpc[tabId]?.status === "ready");
  const planUnavailable = useStore((s) => s.rpc[tabId]?.plan?.unavailable !== undefined);
  const showPlanReview = useStore((s) => s.showPlanReview);
  const deferPlanReview = useStore((s) => s.deferPlanReview);
  const dismissPlanReview = useStore((s) => s.dismissPlanReview);
  const refinePlan = useStore((s) => s.refinePlan);
  const representPlan = useStore((s) => s.representPlan);
  const dismissProposedPlan = useStore((s) => s.dismissProposedPlan);
  const [representing, setRepresenting] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const closePicker = useCallback(() => setPickerOpen(false), []);
  const refreshTranscriptStatus = useStore((s) => s.refreshTranscriptPlanStatus);
  const transcriptAdvertised = useStore((s) => s.rpc[tabId]?.commands.some((command) => command.name === PLAN_TRANSCRIPT_COMMAND) ?? false);
  const transcriptStatusText = useStore((s) => s.rpc[tabId]?.extensionStatus[PLAN_TRANSCRIPT_STATUS_KEY]);
  const transcriptUnavailable = useStore((s) => transcriptPlanUnavailable(s, tabId));
  const receipt = transcriptStatusText === undefined ? null : transcriptPlanStatus(useStore.getState(), tabId)?.result ?? null;

  useEffect(() => {
    void refreshTranscriptStatus(tabId).catch(() => {});
  }, [tabId, tabReady, transcriptAdvertised, sessionId, refreshTranscriptStatus]);

  const records = useMemo(
    () => (plansSig === "" ? ([] as readonly ProposedPlan[]) : proposedPlansFor(findRecord(useStore.getState().state, tabId))),
    [plansSig, tabId],
  );

  const savedCopy = receipt?.status === "failed" ? receipt.planFilePath : undefined;
  const nativePlan = findRecord(useStore.getState().state, tabId)?.bridgeAvailability?.nativePlan === true;

  // Idle, no review or preflight hold or dialog open, bridge usable, no click in flight.
  const canRepresent =
    tabReady &&
    reviewPath === undefined &&
    !awaitingHumanAnswer &&
    !planUnavailable &&
    !representing &&
    !nativePlan;
  const represent = (plan: ProposedPlan): void => {
    setRepresenting(true);
    void representPlan(tabId, plan.key, plan.title).finally(() => setRepresenting(false));
  };

  return (
    <div className="space-y-2 px-3 py-2.5">
      <div className="space-y-1.5">
        <Button size="xs" disabled={transcriptUnavailable !== null} onClick={() => setPickerOpen(true)}>
          Review from transcript…
        </Button>
        {transcriptUnavailable !== null && <p className="break-words text-xs text-ink-muted">{transcriptUnavailable}</p>}
      </div>
      {pickerOpen && <TranscriptPlanPicker tabId={tabId} onClose={closePicker} />}
      {receipt !== null && (
        <section aria-live="polite" className="min-w-0 space-y-2 rounded-md border border-line bg-sunken p-2 text-xs">
          <p className={receipt.status === "failed" ? "font-medium text-rose" : "text-ink-muted"}>
            {receipt.status === "failed" ? "Transcript plan import failed" : receipt.status === "captured" ? "Saved a copy. Waiting for its validated review." : "The transcript plan review has ended."}
          </p>
          {receipt.planFilePath && <p className="break-all font-mono text-ink-muted">{receipt.planFilePath}</p>}
          {receipt.status === "failed" && <>
            <p className="break-words text-ink"><span className="font-mono">{receipt.code}</span>{" · "}{receipt.message}</p>
            {receipt.preflight?.diagnostics.map((diagnostic, index) => (
              <div key={index} className="space-y-1 border-t border-line-soft pt-2">
                <p className="break-words font-mono text-ink">{diagnostic.code}</p>
                <p className="text-ink-muted">{`Repair: ${diagnostic.repair}`}</p>
                {diagnostic.location && <p className="text-ink-muted">{`Line ${diagnostic.location.line}, column ${diagnostic.location.column}`}</p>}
                <p className="whitespace-pre-wrap break-words text-ink">{diagnostic.message}</p>
                {diagnostic.detail && <p className="whitespace-pre-wrap break-words text-ink-muted">{diagnostic.detail}</p>}
                {diagnostic.excerpt && <pre className="max-h-40 overflow-y-auto whitespace-pre-wrap break-all rounded border border-line-soft p-2 text-ink-muted">{diagnostic.excerpt}</pre>}
              </div>
            ))}
            {(receipt.preflight?.omitted ?? 0) > 0 && <p className="text-ink-faint">{`${receipt.preflight!.omitted!} more diagnostics omitted`}</p>}
            {savedCopy && <Button size="xs" disabled={!canRepresent} onClick={() => {
              setRepresenting(true);
              void representPlan(tabId, savedCopy, records.find((plan) => plan.key === savedCopy)?.title ?? "Plan from transcript")
                .finally(() => setRepresenting(false));
            }}>Review saved copy</Button>}
          </>}
        </section>
      )}
      {records.length === 0 && <Empty title="No proposed plans" hint="A plan-mode draft appears here once the agent writes it up." />}
      {records.map((plan) => {
        const actionable = plan.status === "pending" && plan.key === reviewPath;
        const interrupted = plan.status === "pending" && plan.key !== reviewPath && pendingPlanFilePath !== plan.key;
        const tone = interrupted ? "copper" : PLAN_TONE[plan.status];
        const label = interrupted ? "Interrupted" : PLAN_LABEL[plan.status];
        return (
          <div key={plan.key} className="overflow-hidden rounded-md border border-line bg-raised">
            <button
              type="button"
              disabled={!actionable}
              title={
                actionable
                  ? "Open the plan review"
                  : interrupted
                    ? "The review closed when the session's process ended — re-present it or dismiss it"
                    : plan.title
              }
              onClick={() => showPlanReview(tabId)}
              className="flex w-full items-start gap-1.5 px-2 py-1.5 text-left disabled:hover:bg-transparent enabled:hover:bg-hover"
            >
              <Dot tone={tone} title={label} className="mt-1" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-xs font-medium text-ink">
                  {plan.title}
                </span>
                <span className="mt-0.5 flex items-center gap-1.5">
                  <Chip mono tone={tone}>
                    {label}
                  </Chip>
                  {actionable && deferred && (
                    <span className="text-xs text-ink-faint">Paused · not now</span>
                  )}
                </span>
              </span>
            </button>
            {actionable && (
              <div className="flex items-center gap-1 border-t border-line-soft bg-sunken px-2 py-1.5">
                <Button size="xs" onClick={() => showPlanReview(tabId)}>
                  Review
                </Button>
                <Button
                  size="xs"
                  title="Send the agent back to revise the draft"
                  onClick={() => refinePlan(tabId)}
                >
                  Request changes
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  title="Decline this plan — the agent's turn ends without executing or revising it; the file stays on disk"
                  onClick={() => void dismissPlanReview(tabId)}
                >
                  Dismiss
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  className="ml-auto"
                  title="Leave the plan pending — the agent stays paused until you answer elsewhere"
                  onClick={() => deferPlanReview(tabId)}
                >
                  Not now
                </Button>
              </div>
            )}
            {interrupted && (
              <div className="flex items-center gap-1 border-t border-line-soft bg-sunken px-2 py-1.5">
                <Button
                  size="xs"
                  disabled={!canRepresent}
                  title={canRepresent ? "Reopen this plan's review — no agent turn is spent" : "Available once the session is idle and no other review is open"}
                  onClick={() => represent(plan)}
                >
                  Re-present
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  className="ml-auto"
                  title="Stop tracking this plan — its file stays on disk"
                  onClick={() => void dismissProposedPlan(tabId, plan.key)}
                >
                  Dismiss
                </Button>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

