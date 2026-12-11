import { memo, useEffect, useMemo, useRef, useState } from "react";
import type { CouncilMode } from "@omp-ui/core/council";
import { cn } from "../lib/cn";
import {
  resolveCouncilWaveView,
  type CouncilLaneStatus,
  type CouncilLaneView,
  type CouncilWave,
} from "../lib/council-waves";
import { formatDuration } from "../lib/duration";
import { shortModelLabel } from "../lib/format";
import { startVisibleInterval } from "../lib/visible-interval";
import { useStore } from "../store";
import { useTabPainting } from "./TabPaintingContext";
import { Chevron, Chip, Dot, IconClose, IconCouncil, Panel, type Tone } from "./ui";

const CANCEL_ARM_TIMEOUT_MS = 4_000;

const MODE_TITLE: Record<CouncilMode, string> = {
  ask: "Council",
  review: "Council review",
  plan: "Plan review",
};

const STATUS_DOT_TONE: Record<CouncilLaneStatus, Tone> = {
  running: "copper",
  done: "signal",
  failed: "rose",
  cancelled: "neutral",
};

const STATUS_CHIP_TONE: Record<CouncilLaneStatus, Tone> = {
  running: "copper",
  done: "signal",
  failed: "rose",
  cancelled: "neutral",
};

const GRID_CLASS_BY_COUNT: Record<number, string> = {
  1: "grid-cols-1",
  2: "grid-cols-1 sm:grid-cols-2",
  3: "grid-cols-1 sm:grid-cols-3",
  4: "grid-cols-1 sm:grid-cols-2",
};

function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    return startVisibleInterval(() => setNow(Date.now()), 1000);
  }, [active]);
  return now;
}

function laneGridClass(count: number): string {
  return GRID_CLASS_BY_COUNT[count] ?? "grid-cols-1 sm:grid-cols-2";
}

function LaneTopEdge({ status }: { status: CouncilLaneStatus }) {
  if (status === "running") {
    return (
      <div className="relative h-0.5 w-full overflow-hidden bg-line">
        <div
          data-council-sweep
          className="absolute inset-y-0 w-1/3 animate-sweep bg-copper motion-reduce:animate-none"
        />
      </div>
    );
  }
  const color =
    status === "done"
      ? "bg-signal"
      : status === "failed"
        ? "bg-rose"
        : "bg-line-strong";
  return <div className={cn("h-0.5 w-full", color)} />;
}

function CancelControl({
  lane,
  armed,
  busy,
  onArm,
  onConfirm,
}: {
  lane: CouncilLaneView;
  armed: boolean;
  busy: boolean;
  onArm: () => void;
  onConfirm: () => void;
}) {
  if (armed) {
    return (
      <button
        type="button"
        disabled={busy}
        aria-label={`Confirm stop ${lane.spec.name}`}
        onClick={(event) => {
          event.stopPropagation();
          onConfirm();
        }}
        onKeyDown={(event) => event.stopPropagation()}
        className="shrink-0 rounded border border-rose/60 bg-rose-wash px-1.5 py-px text-xs font-medium text-rose transition-colors hover:border-rose disabled:opacity-50"
      >
        Stop?
      </button>
    );
  }
  return (
    <button
      type="button"
      disabled={busy}
      aria-label={`Stop ${lane.spec.name}`}
      title={`Stop ${lane.spec.name}`}
      onClick={(event) => {
        event.stopPropagation();
        onArm();
      }}
      onKeyDown={(event) => event.stopPropagation()}
      className="grid size-5 shrink-0 place-items-center rounded text-ink-faint transition-colors hover:bg-hover hover:text-rose disabled:opacity-50"
    >
      <IconClose className="size-3" />
    </button>
  );
}

function VotingLane({
  lane,
  canOpen,
  canCancel,
  armed,
  busy,
  onOpen,
  onArmCancel,
  onConfirmCancel,
}: {
  lane: CouncilLaneView;
  canOpen: boolean;
  canCancel: boolean;
  armed: boolean;
  busy: boolean;
  onOpen: () => void;
  onArmCancel: () => void;
  onConfirmCancel: () => void;
}) {
  const modelShort = lane.model ? shortModelLabel(lane.model) : "";
  const laneTone =
    lane.status === "failed"
      ? "border-rose/45"
      : lane.status === "running"
        ? "border-line-strong"
        : "border-line";

  return (
    <div
      data-council-lane={lane.spec.name}
      data-lane-status={lane.status}
      className={cn(
        "flex min-w-0 flex-col overflow-hidden rounded-md border bg-sunken transition-colors",
        laneTone,
        canOpen && "hover:border-line-strong",
      )}
    >
      <LaneTopEdge status={lane.status} />
      <div className="flex min-w-0 flex-1 flex-col px-2.5 py-2">
        <div className="flex min-w-0 items-center justify-between gap-1.5">
          {canOpen ? (
            <button
              type="button"
              onClick={onOpen}
              title={`Inspect ${lane.spec.name} transcript`}
              className="flex min-w-0 flex-1 items-center gap-1.5 rounded text-left text-xs font-semibold text-ink transition-colors hover:text-copper focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-copper"
            >
              <Dot tone={STATUS_DOT_TONE[lane.status]} pulse={lane.status === "running"} />
              <span className="min-w-0 truncate">{lane.spec.name}</span>
            </button>
          ) : (
            <div className="flex min-w-0 flex-1 items-center gap-1.5 text-xs font-semibold text-ink">
              <Dot tone={STATUS_DOT_TONE[lane.status]} pulse={lane.status === "running"} />
              <span className="min-w-0 truncate">{lane.spec.name}</span>
            </div>
          )}
          <div className="flex shrink-0 items-center gap-1">
            {lane.score !== null && lane.status === "done" ? (
              <Chip tone="signal" mono>
                {lane.score}
              </Chip>
            ) : lane.durationMs !== null ? (
              <span className="text-xs tabular-nums text-ink-dim">
                {formatDuration(lane.durationMs)}
              </span>
            ) : null}
            {canCancel && (
              <CancelControl
                lane={lane}
                armed={armed}
                busy={busy}
                onArm={onArmCancel}
                onConfirm={onConfirmCancel}
              />
            )}
          </div>
        </div>

        {modelShort !== "" && (
          <div
            title={lane.model}
            className="mt-0.5 truncate font-mono text-[11px] text-ink-dim"
          >
            {modelShort}
          </div>
        )}

        <div
          onClick={canOpen ? onOpen : undefined}
          className={cn(
            "mt-1.5 flex min-w-0 flex-1 flex-col gap-0.5 border-t border-line-soft pt-1.5 font-mono text-[11px] leading-4",
            canOpen && "cursor-pointer",
          )}
        >
          {lane.trail.map((line, idx) => (
            <div
              key={idx}
              title={line.text}
              className={cn(
                "flex min-w-0 items-baseline gap-1",
                line.tone === "error"
                  ? "text-rose"
                  : line.tone === "done"
                    ? "text-ink"
                    : line.tone === "active"
                      ? "text-ink-mid"
                      : "text-ink-dim",
              )}
            >
              <span
                aria-hidden
                className={cn(
                  "shrink-0 select-none",
                  line.tone === "active"
                    ? "text-copper"
                    : line.tone === "done"
                      ? "text-signal"
                      : line.tone === "error"
                        ? "text-rose"
                        : "text-ink-faint",
                )}
              >
                {line.prefix}
              </span>
              <span className="min-w-0 truncate">{line.text}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function TrialStrip({
  lane,
  canOpen,
  canCancel,
  armed,
  busy,
  onOpen,
  onArmCancel,
  onConfirmCancel,
}: {
  lane: CouncilLaneView;
  canOpen: boolean;
  canCancel: boolean;
  armed: boolean;
  busy: boolean;
  onOpen: () => void;
  onArmCancel: () => void;
  onConfirmCancel: () => void;
}) {
  const latestLine = lane.trail.at(-1);
  return (
    <div
      data-council-trial={lane.spec.name}
      data-lane-status={lane.status}
      className={cn(
        "flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md border border-dashed bg-sunken px-2.5 py-1.5",
        lane.status === "failed" ? "border-rose/60" : "border-line-strong",
      )}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2">
        {canOpen ? (
          <button
            type="button"
            onClick={onOpen}
            title={`Inspect trial member ${lane.spec.name} transcript`}
            className="flex min-w-0 shrink-0 items-center gap-1.5 rounded text-xs font-semibold text-ink transition-colors hover:text-copper focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-copper"
          >
            <Dot tone={STATUS_DOT_TONE[lane.status]} pulse={lane.status === "running"} />
            <span className="max-w-36 truncate">{lane.spec.name}</span>
          </button>
        ) : (
          <div className="flex min-w-0 shrink-0 items-center gap-1.5 text-xs font-semibold text-ink">
            <Dot tone={STATUS_DOT_TONE[lane.status]} pulse={lane.status === "running"} />
            <span className="max-w-36 truncate">{lane.spec.name}</span>
          </div>
        )}
        <Chip mono className="text-[11px]">
          Trial · non-blocking
        </Chip>
        {latestLine !== undefined && (
          <span
            title={latestLine.text}
            className={cn(
              "min-w-0 flex-1 truncate font-mono text-[11px]",
              latestLine.tone === "error"
                ? "text-rose"
                : latestLine.tone === "done"
                  ? "text-ink"
                  : "text-ink-dim",
            )}
          >
            <span aria-hidden className="mr-1 select-none text-ink-faint">
              {latestLine.prefix}
            </span>
            {latestLine.text}
          </span>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {lane.score !== null && lane.status === "done" && (
          <Chip tone="signal" mono>
            {lane.score}
          </Chip>
        )}
        {lane.durationMs !== null && (
          <span className="text-xs tabular-nums text-ink-dim">
            {formatDuration(lane.durationMs)}
          </span>
        )}
        {canCancel && (
          <CancelControl
            lane={lane}
            armed={armed}
            busy={busy}
            onArm={onArmCancel}
            onConfirm={onConfirmCancel}
          />
        )}
      </div>
    </div>
  );
}

/**
 * Inline parallel chamber card (A2 · P1) for `/council`, `omp-ui_council`, and
 * Plan Review council rounds. Shows side-by-side voting member lanes with a
 * 3-line work-tape trail, segmented quorum bar, dashed non-blocking trial strip,
 * 2-click inline cancellation, click-to-open SubagentView, and auto-folding
 * into a 1-row receipt bar once the council wave settles.
 */
export const CouncilChamberCard = memo(function CouncilChamberCard({
  wave,
  tabId,
  forceExpanded = false,
}: {
  wave: CouncilWave;
  tabId?: string;
  /** True when Cmd+F or transcript reveal targets this wave or its merged trial item. */
  forceExpanded?: boolean;
}) {
  const subagents = useStore((s) => (tabId === undefined ? undefined : s.rpc[tabId]?.subagents));
  const asyncJobs = useStore((s) => (tabId === undefined ? null : (s.rpc[tabId]?.asyncJobs ?? null)));
  const subagentItems = useStore((s) =>
    tabId === undefined ? undefined : s.rpc[tabId]?.subagentItems,
  );
  const subagentControlBusy = useStore((s) =>
    tabId === undefined ? undefined : s.rpc[tabId]?.subagentControlBusy,
  );
  const subagentControlError = useStore((s) =>
    tabId === undefined ? null : (s.rpc[tabId]?.subagentControlError ?? null),
  );
  const asyncJobsKill = useStore((s) =>
    tabId === undefined ? null : (s.rpc[tabId]?.asyncJobsKill ?? null),
  );
  const asyncJobsKillError = useStore((s) =>
    tabId === undefined ? null : (s.rpc[tabId]?.asyncJobsKillError ?? null),
  );
  const tabStatus = useStore((s) => (tabId === undefined ? undefined : s.rpc[tabId]?.status));
  const tabBusy = useStore((s) => (tabId === undefined ? false : s.rpc[tabId]?.busy === true));
  const commandAdmissionBlocked = useStore((s) =>
    tabId === undefined ? true : s.rpc[tabId]?.commandAdmissionBlocked === true,
  );
  const openSubagent = useStore((s) => s.openSubagent);
  const killSubagent = useStore((s) => s.killSubagent);
  const killAsyncJob = useStore((s) => s.killAsyncJob);

  const painting = useTabPainting();
  const turnActive = tabStatus === "running" || tabBusy;

  // Quick pre-check for whether any lane is running to gate the 1s timer cleanly.
  const preliminaryView = useMemo(
    () =>
      resolveCouncilWaveView(wave, {
        subagents,
        asyncJobs,
        subagentItems,
        turnActive,
        now: Date.now(),
      }),
    [wave, subagents, asyncJobs, subagentItems, turnActive],
  );

  const now = useNow(painting && preliminaryView.anyRunning);

  const view = useMemo(
    () =>
      preliminaryView.anyRunning
        ? resolveCouncilWaveView(wave, {
            subagents,
            asyncJobs,
            subagentItems,
            turnActive,
            now,
          })
        : preliminaryView,
    [preliminaryView, wave, subagents, asyncJobs, subagentItems, turnActive, now],
  );

  const [manualExpanded, setManualExpanded] = useState<boolean | null>(null);
  const [armedCancelKey, setArmedCancelKey] = useState<string | null>(null);
  const [showRawArgs, setShowRawArgs] = useState(false);
  const [pendingCancel, setPendingCancel] = useState<
    | { kind: "subagent"; spawnId: string; seenBusy: boolean }
    | { kind: "job"; jobId: string; seenBusy: boolean }
    | null
  >(null);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const armTimerRef = useRef<number | null>(null);

  const disarmCancel = () => {
    setArmedCancelKey(null);
    if (armTimerRef.current !== null) {
      window.clearTimeout(armTimerRef.current);
      armTimerRef.current = null;
    }
  };

  useEffect(() => {
    if (armedCancelKey === null) return;
    armTimerRef.current = window.setTimeout(() => {
      armTimerRef.current = null;
      setArmedCancelKey(null);
    }, CANCEL_ARM_TIMEOUT_MS);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") disarmCancel();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      if (armTimerRef.current !== null) {
        window.clearTimeout(armTimerRef.current);
        armTimerRef.current = null;
      }
    };
  }, [armedCancelKey]);

  // Disarm automatically if the armed lane stops running.
  useEffect(() => {
    if (armedCancelKey === null) return;
    const all = view.trialLane === null ? view.votingLanes : [...view.votingLanes, view.trialLane];
    const target = all.find((lane) => lane.cancelKey === armedCancelKey);
    if (target === undefined || target.status !== "running") {
      disarmCancel();
    }
  }, [armedCancelKey, view]);

  // Capture a cancel failure only while this card has a matching in-flight cancel,
  // then clear the pending slot so later unrelated tab errors never bleed in.
  useEffect(() => {
    if (pendingCancel === null) return;
    if (pendingCancel.kind === "subagent") {
      const busy = subagentControlBusy?.[pendingCancel.spawnId] !== undefined;
      if (busy) {
        if (!pendingCancel.seenBusy) setPendingCancel({ ...pendingCancel, seenBusy: true });
        return;
      }
      if (pendingCancel.seenBusy) {
        if (subagentControlError !== null) setCancelError(subagentControlError);
        setPendingCancel(null);
      }
      return;
    }
    const busy = asyncJobsKill !== null && asyncJobsKill.jobId === pendingCancel.jobId;
    if (busy) {
      if (!pendingCancel.seenBusy) setPendingCancel({ ...pendingCancel, seenBusy: true });
      return;
    }
    if (pendingCancel.seenBusy) {
      if (asyncJobsKillError !== null) setCancelError(asyncJobsKillError);
      setPendingCancel(null);
    }
  }, [pendingCancel, subagentControlBusy, subagentControlError, asyncJobsKill, asyncJobsKillError]);

  // Clear local cancel error once the whole wave settles.
  useEffect(() => {
    if (view.phase === "settled" && cancelError !== null) {
      setCancelError(null);
    }
  }, [view.phase, cancelError]);

  // Keep preflight failures expanded by default; otherwise auto-fold on settle.
  const defaultExpanded = view.phase !== "settled" || view.preflightError !== null;
  const expanded = forceExpanded ? true : (manualExpanded ?? defaultExpanded);

  const acceptsCancel =
    tabId !== undefined && tabStatus !== "starting" && !commandAdmissionBlocked;

  const canCancelLane = (lane: CouncilLaneView): boolean =>
    acceptsCancel && (lane.canCancelViaSubagent || lane.cancelJob !== null);

  const isLaneCancelBusy = (lane: CouncilLaneView): boolean => {
    if (lane.canCancelViaSubagent && lane.spawnId !== null) {
      return subagentControlBusy?.[lane.spawnId] !== undefined;
    }
    // `killAsyncJob` allows one in-flight kill per tab (matches JobsPane).
    return lane.cancelJob !== null && asyncJobsKill !== null;
  };

  const confirmCancelLane = (lane: CouncilLaneView): void => {
    disarmCancel();
    if (tabId === undefined) return;
    setCancelError(null);
    if (lane.canCancelViaSubagent && lane.spawnId !== null) {
      setPendingCancel({ kind: "subagent", spawnId: lane.spawnId, seenBusy: false });
      void killSubagent(tabId, lane.spawnId).finally(() => {
        const err = useStore.getState().rpc[tabId]?.subagentControlError ?? null;
        if (err !== null) setCancelError(err);
        setPendingCancel((cur) =>
          cur?.kind === "subagent" && cur.spawnId === lane.spawnId ? null : cur,
        );
      });
    } else if (lane.cancelJob !== null) {
      const jobId = lane.cancelJob.id;
      setPendingCancel({ kind: "job", jobId, seenBusy: false });
      void killAsyncJob(tabId, lane.cancelJob).finally(() => {
        // `killAsyncJob` can settle synchronously on rejection or asynchronously via snapshot.
        const tab = useStore.getState().rpc[tabId];
        if (tab?.asyncJobsKill?.jobId !== jobId) {
          if (tab?.asyncJobsKillError) setCancelError(tab.asyncJobsKillError);
          setPendingCancel((cur) => (cur?.kind === "job" && cur.jobId === jobId ? null : cur));
        }
      });
    }
  };

  const openLane = (lane: CouncilLaneView): void => {
    if (tabId === undefined || lane.spawnId === null) return;
    openSubagent(tabId, lane.spawnId);
  };

  const cancelErrorText = cancelError;

  const title = MODE_TITLE[wave.mode];
  const votingTotal = view.votingLanes.length;

  let headerStatusLabel: string;
  let headerStatusTone: Tone;
  if (view.preflightError !== null) {
    headerStatusLabel = "Launch failed";
    headerStatusTone = "rose";
  } else if (view.phase === "running") {
    headerStatusLabel =
      view.failedCount > 0
        ? `${view.answeredCount}/${votingTotal} · ${view.failedCount} failed`
        : `${view.answeredCount}/${votingTotal} answered`;
    headerStatusTone = view.failedCount > 0 ? "rose" : "copper";
  } else if (view.phase === "synthesizing") {
    headerStatusLabel = "Synthesizing…";
    headerStatusTone = view.failedCount > 0 ? "rose" : "copper";
  } else if (view.failedCount > 0) {
    headerStatusLabel = `${view.answeredCount}/${votingTotal} · ${view.failedCount} failed`;
    headerStatusTone = "rose";
  } else if (view.cancelledCount === votingTotal) {
    headerStatusLabel = "Cancelled";
    headerStatusTone = "neutral";
  } else {
    headerStatusLabel = `${view.answeredCount}/${votingTotal} answered`;
    headerStatusTone = "signal";
  }

  const panelTone: Tone = view.preflightError !== null ? "rose" : "neutral";

  const footerStatus =
    view.phase === "running"
      ? "Click any lane to inspect transcript · ✕ stops one member"
      : view.phase === "synthesizing"
        ? "Quorum reached — writing synthesis"
        : "Click header to fold · click any lane to inspect";

  const memberCountLabel =
    view.trialLane === null
      ? `${votingTotal} voting`
      : `${votingTotal} voting + 1 trial`;

  const toggleExpanded = () => {
    disarmCancel();
    setManualExpanded((prev) => !(prev ?? defaultExpanded));
  };

  /* ------------------------------------------------- Folded 1-row receipt */
  if (!expanded) {
    return (
      <Panel tone={panelTone} className="overflow-hidden">
        <button
          type="button"
          data-council-card={wave.id}
          data-council-folded="true"
          data-council-phase={view.phase}
          aria-expanded={false}
          onClick={toggleExpanded}
          className="flex w-full min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5 px-3 py-2 text-left transition-colors hover:bg-hover/60"
        >
          <Chevron open={false} className="text-ink-dim" />
          <IconCouncil className="shrink-0 text-ink-mid" />
          <span className="shrink-0 text-xs font-semibold text-ink">{title}</span>
          {wave.round !== null && (
            <Chip mono className="text-[11px]">
              Round {wave.round}
            </Chip>
          )}
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
            {view.votingLanes.map((lane) => (
              <Chip
                key={lane.cancelKey}
                tone={STATUS_CHIP_TONE[lane.status]}
                className="text-[11px]"
              >
                <Dot tone={STATUS_DOT_TONE[lane.status]} pulse={lane.status === "running"} />
                <span>{lane.spec.name}</span>
                {lane.score !== null && lane.status === "done" && (
                  <span className="font-mono tabular-nums">· {lane.score}</span>
                )}
                {lane.status === "failed" && <span>· failed</span>}
                {lane.status === "cancelled" && <span>· stopped</span>}
              </Chip>
            ))}
            {view.trialLane !== null && (
              <Chip
                tone={STATUS_CHIP_TONE[view.trialLane.status]}
                className="border-dashed text-[11px]"
                title="Trial member (non-blocking)"
              >
                <Dot
                  tone={STATUS_DOT_TONE[view.trialLane.status]}
                  pulse={view.trialLane.status === "running"}
                />
                <span>{view.trialLane.spec.name}</span>
                {view.trialLane.score !== null && view.trialLane.status === "done" && (
                  <span className="font-mono tabular-nums">· {view.trialLane.score}</span>
                )}
                <span className="text-ink-dim">Trial</span>
              </Chip>
            )}
          </div>
          {view.durationMs !== null && (
            <span className="shrink-0 text-xs tabular-nums text-ink-dim">
              {formatDuration(view.durationMs)}
            </span>
          )}
        </button>
      </Panel>
    );
  }

  /* -------------------------------------------- Expanded parallel chamber */
  return (
    <Panel
      tone={panelTone}
      className="overflow-hidden"
    >
      <div
        data-council-card={wave.id}
        data-council-folded="false"
        data-council-phase={view.phase}
        onClick={() => {
          if (armedCancelKey !== null) disarmCancel();
        }}
      >
        {/* Header */}
        <button
          type="button"
          aria-expanded={true}
          onClick={toggleExpanded}
          className="flex w-full min-w-0 items-center justify-between gap-2 border-b border-line px-3 py-2 text-left transition-colors hover:bg-hover/40"
        >
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <Chevron open={true} className="text-ink-dim" />
            <IconCouncil className="shrink-0 text-ink-mid" />
            <span className="shrink-0 text-xs font-semibold text-ink">{title}</span>
            {wave.target !== "" && (
              <span title={wave.target} className="min-w-0 truncate text-xs text-ink-dim">
                {wave.target}
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {wave.round !== null && (
              <Chip mono className="text-[11px]">
                Round {wave.round}
              </Chip>
            )}
            <Chip tone={headerStatusTone} className="text-[11px]">
              <Dot
                tone={headerStatusTone}
                pulse={view.phase === "running" || view.phase === "synthesizing"}
              />
              <span>{headerStatusLabel}</span>
            </Chip>
          </div>
        </button>

        {/* Segmented quorum bar (voting members only) */}
        <div
          data-council-quorum-bar
          className="grid gap-1.5 px-3 pt-2"
          style={{ gridTemplateColumns: `repeat(${Math.max(1, votingTotal)}, minmax(0, 1fr))` }}
        >
          {view.votingLanes.map((lane) => (
            <div
              key={lane.cancelKey}
              data-quorum-segment={lane.spec.name}
              data-quorum-status={lane.status}
              className="relative h-1 overflow-hidden rounded-full bg-line"
            >
              {lane.status === "running" ? (
                <div className="absolute inset-y-0 w-1/3 animate-sweep rounded-full bg-copper motion-reduce:animate-none" />
              ) : (
                <div
                  className={cn(
                    "h-full w-full rounded-full",
                    lane.status === "done"
                      ? "bg-signal"
                      : lane.status === "failed"
                        ? "bg-rose"
                        : "bg-line-strong",
                  )}
                />
              )}
            </div>
          ))}
        </div>

        {/* Voting lanes */}
        <div
          data-council-grid
          className={cn("grid gap-2 px-3 pt-2.5", laneGridClass(votingTotal))}
        >
          {view.votingLanes.map((lane) => (
            <VotingLane
              key={lane.cancelKey}
              lane={lane}
              canOpen={tabId !== undefined && lane.spawnId !== null}
              canCancel={canCancelLane(lane)}
              armed={armedCancelKey === lane.cancelKey}
              busy={isLaneCancelBusy(lane)}
              onOpen={() => openLane(lane)}
              onArmCancel={() => setArmedCancelKey(lane.cancelKey)}
              onConfirmCancel={() => confirmCancelLane(lane)}
            />
          ))}
        </div>

        {/* Non-blocking dashed trial strip */}
        {view.trialLane !== null && (
          <div className="px-3 pt-2">
            <TrialStrip
              lane={view.trialLane}
              canOpen={tabId !== undefined && view.trialLane.spawnId !== null}
              canCancel={canCancelLane(view.trialLane)}
              armed={armedCancelKey === view.trialLane.cancelKey}
              busy={isLaneCancelBusy(view.trialLane)}
              onOpen={() => openLane(view.trialLane!)}
              onArmCancel={() => setArmedCancelKey(view.trialLane!.cancelKey)}
              onConfirmCancel={() => confirmCancelLane(view.trialLane!)}
            />
          </div>
        )}

        {/* Preflight or cancel error banner */}
        {(view.preflightError !== null || cancelErrorText !== null) && (
          <div className="px-3 pt-2">
            <p
              data-council-error
              className="rounded border border-rose/40 bg-rose-wash px-2 py-1 text-xs text-rose"
            >
              {cancelErrorText ?? view.preflightError}
            </p>
          </div>
        )}

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-[11px] text-ink-dim">
          <span>{footerStatus}</span>
          <div className="flex items-center gap-2">
            <span>{memberCountLabel}</span>
            {(view.phase === "settled" || view.preflightError !== null) && (
              <button
                type="button"
                aria-expanded={showRawArgs}
                onClick={() => setShowRawArgs((v) => !v)}
                className="rounded px-1 text-ink-dim underline decoration-line-strong underline-offset-2 transition-colors hover:text-ink"
              >
                Raw args
              </button>
            )}
          </div>
        </div>

        {/* Raw args disclosure */}
        {showRawArgs && (
          <div className="border-t border-line-soft bg-sunken px-3 py-2">
            <pre
              data-selectable
              className="max-h-60 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-4 text-ink-mid"
            >
              {JSON.stringify(
                wave.trialItem === null
                  ? wave.votingItem.args
                  : { voting: wave.votingItem.args, trial: wave.trialItem.args },
                null,
                2,
              )}
            </pre>
          </div>
        )}
      </div>
    </Panel>
  );
});
