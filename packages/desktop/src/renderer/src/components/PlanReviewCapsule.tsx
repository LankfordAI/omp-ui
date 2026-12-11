import { useRef, type ReactNode, type RefObject } from "react";
import { cn } from "../lib/cn";
import { useDismissal } from "../lib/use-dismissal";
import { Button, Chevron, IconButton, IconClose, IconTune, tipProps } from "./ui";

export type PlanReviewSheetTab = "setup" | "refine" | "voice";

export interface PlanReviewSummaryLineProps {
  contextShort: string;
  branchLabel: string | null;
  modelLabel: string | null;
  thinkingLabel: string | null;
  swarm: boolean;
  swarmExtraRoles: number;
  activeModesCount: number;
  activeModeLabels?: readonly string[];
  customized: boolean;
}

/**
 * Concise single-line readout inside the capsule's unified summary trigger.
 * Leads with destination, followed by branch, model (+ thinking or +N roles),
 * and armed modes count/tags.
 */
export function PlanReviewSummaryLine({
  contextShort,
  branchLabel,
  modelLabel,
  thinkingLabel,
  swarm,
  swarmExtraRoles,
  activeModesCount,
  activeModeLabels,
  customized,
}: PlanReviewSummaryLineProps): ReactNode {
  const modesSummary =
    activeModesCount === 0
      ? null
      : activeModeLabels !== undefined &&
          activeModeLabels.length > 0 &&
          activeModeLabels.length <= 2
        ? activeModeLabels.join(" · ")
        : `+${activeModesCount} ${activeModesCount === 1 ? "mode" : "modes"}`;

  return (
    <span className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden text-left text-xs">
      <IconTune
        className={cn("shrink-0", customized ? "text-copper" : "text-ink-dim")}
      />
      <span className="min-w-0 flex-1 truncate text-ink-dim">
        <span className="font-medium text-ink">{contextShort}</span>
        {branchLabel !== null && (
          <>
            <span aria-hidden className="mx-1.5 text-ink-faint">·</span>
            <span className="font-mono text-ink-mid">{branchLabel}</span>
          </>
        )}
        {modelLabel !== null && (
          <>
            <span aria-hidden className="mx-1.5 text-ink-faint">·</span>
            <span className="text-ink-mid">{modelLabel}</span>
            {swarm && swarmExtraRoles > 0 ? (
              <>
                <span aria-hidden className="mx-1.5 text-ink-faint">·</span>
                <span className="text-ink-faint">
                  +{swarmExtraRoles} {swarmExtraRoles === 1 ? "role" : "roles"}
                </span>
              </>
            ) : !swarm && thinkingLabel !== null ? (
              <>
                <span aria-hidden className="mx-1.5 text-ink-faint">·</span>
                <span className="font-mono text-ink-faint">{thinkingLabel}</span>
              </>
            ) : null}
          </>
        )}
        {modesSummary !== null && (
          <>
            <span aria-hidden className="mx-1.5 text-ink-faint">·</span>
            <span className="font-medium text-copper">{modesSummary}</span>
          </>
        )}
      </span>
    </span>
  );
}

export interface PlanReviewCapsuleProps {
  compact: boolean;
  fill: boolean;
  /** True when the plan is an HTML iframe (resting bar sits below iframe; sheet floats above). */
  planIsHtml: boolean;
  activeTab: PlanReviewSheetTab | null;
  onTabChange: (tab: PlanReviewSheetTab | null) => void;
  /** Disable outside-click / Escape dismissal while a nested menu or ModelPalette is open. */
  dismissLocked: boolean;
  /** Optional external trigger to restore focus to when closing the voice tab via Escape. */
  voiceTriggerRef?: RefObject<HTMLButtonElement | null>;
  /** Single-line summary strip values. */
  contextShort: string;
  branchLabel: string | null;
  modelLabel: string | null;
  thinkingLabel: string | null;
  swarm: boolean;
  swarmExtraRoles: number;
  activeModesCount: number;
  activeModeLabels?: readonly string[];
  customized: boolean;
  /** Refine badge count (annotations + images + documents). */
  refineBadgeCount: number;
  hasRefineDraft: boolean;
  /** Live voice indicator dot on the Voice tab. */
  voiceLive: boolean;
  voicePromoted: boolean;
  /** Slot content rendered inside the active sheet tab. */
  setupContent: ReactNode;
  refineContent: ReactNode;
  voiceContent: ReactNode;
  /** Execute button slot (preserves exact disabled/label contract). */
  executeButton: ReactNode;
}

const SHEET_TABS: ReadonlyArray<{ id: PlanReviewSheetTab; label: string }> = [
  { id: "setup", label: "Launch setup" },
  { id: "refine", label: "Refine" },
  { id: "voice", label: "Live voice" },
];

/**
 * Floating Launch Capsule (Variant 1 — Single Summary Row):
 * Composer-sibling frosted card anchored at the bottom of the PlanReview dock.
 * Rests as a single 3-control bar (summary trigger, Refine, Execute) and
 * expands upward into a single unified tabbed popup sheet on demand.
 */
export function PlanReviewCapsule({
  compact,
  fill,
  planIsHtml,
  activeTab,
  onTabChange,
  dismissLocked,
  voiceTriggerRef,
  contextShort,
  branchLabel,
  modelLabel,
  thinkingLabel,
  swarm,
  swarmExtraRoles,
  activeModesCount,
  activeModeLabels,
  customized,
  refineBadgeCount,
  hasRefineDraft,
  voiceLive,
  voicePromoted,
  setupContent,
  refineContent,
  voiceContent,
  executeButton,
}: PlanReviewCapsuleProps): ReactNode {
  const rootRef = useRef<HTMLDivElement>(null);
  const setupTriggerRef = useRef<HTMLButtonElement>(null);
  const refineTriggerRef = useRef<HTMLButtonElement>(null);

  const restoreTriggerFocus = (closingTab: PlanReviewSheetTab | null): void => {
    if (closingTab === "refine") {
      refineTriggerRef.current?.focus();
    } else if (closingTab === "voice") {
      voiceTriggerRef?.current?.focus();
    } else {
      setupTriggerRef.current?.focus();
    }
  };

  useDismissal({
    open: activeTab !== null && !dismissLocked,
    refs: voiceTriggerRef ? [rootRef, voiceTriggerRef] : rootRef,
    onClose: () => {
      if (compact) return;
      onTabChange(null);
    },
    onEscape: () => {
      // A nested dropdown (e.g. PlanSwarmModels thinking menu) owns this Escape.
      if (rootRef.current?.querySelector('[role="menu"]') != null) return;
      const closing = activeTab;
      onTabChange(null);
      restoreTriggerFocus(closing);
    },
    exemptSelector: "[data-overlay-root]",
  });

  const activeTabLabel = SHEET_TABS.find((t) => t.id === activeTab)?.label;

  const sheetBody =
    activeTab === "setup" ? (
      setupContent
    ) : activeTab === "refine" ? (
      refineContent
    ) : activeTab === "voice" ? (
      voicePromoted ? (
        <p className="text-xs leading-relaxed text-ink-dim">
          Live voice controls are pinned below the header while the call is active.
        </p>
      ) : (
        voiceContent
      )
    ) : null;

  const sheetHeader = (
    <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line px-3 py-2">
      <div role="tablist" aria-label="Plan review controls" className="flex min-w-0 items-center gap-1">
        {SHEET_TABS.map((tab) => {
          const selected = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => onTabChange(tab.id)}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                selected
                  ? "bg-overlay text-ink ring-1 ring-inset ring-line-strong/80 shadow-xs"
                  : "text-ink-dim hover:bg-hover hover:text-ink",
              )}
            >
              <span>{tab.label}</span>
              {tab.id === "refine" && refineBadgeCount > 0 && (
                <span className="rounded-full bg-copper-wash px-1.5 font-mono text-[11px] font-medium text-copper">
                  {refineBadgeCount}
                </span>
              )}
              {tab.id === "voice" && voiceLive && (
                <span aria-hidden className="size-1.5 rounded-full bg-signal" />
              )}
            </button>
          );
        })}
      </div>
      {compact ? (
        <Button size="xs" variant="ghost" onClick={() => onTabChange(null)}>
          Back to plan
        </Button>
      ) : (
        <IconButton
          label="Close panel"
          onClick={() => {
            const closing = activeTab;
            onTabChange(null);
            restoreTriggerFocus(closing);
          }}
        >
          <IconClose />
        </IconButton>
      )}
    </div>
  );

  const capsuleBar = (
    <div className="plan-review-capsule-bar flex min-w-0 items-center gap-2 px-2 py-2">
      <button
        ref={setupTriggerRef}
        type="button"
        aria-label="Implementation setup"
        aria-expanded={activeTab === "setup"}
        {...tipProps("Configure destination, branch, model, and modes")}
        onClick={() => onTabChange(activeTab === "setup" ? null : "setup")}
        className={cn(
          "flex min-h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md border px-2.5 py-1 transition-[background-color,border-color,color] duration-150",
          activeTab === "setup"
            ? "border-line-strong bg-raised text-ink"
            : "border-line bg-sunken/60 hover:border-line-strong hover:bg-raised/80",
        )}
      >
        <PlanReviewSummaryLine
          contextShort={contextShort}
          branchLabel={branchLabel}
          modelLabel={modelLabel}
          thinkingLabel={thinkingLabel}
          swarm={swarm}
          swarmExtraRoles={swarmExtraRoles}
          activeModesCount={activeModesCount}
          activeModeLabels={activeModeLabels}
          customized={customized}
        />
        <Chevron
          open={false}
          className={cn(
            "shrink-0 text-ink-faint transition-transform duration-200",
            activeTab === "setup" ? "rotate-90" : "-rotate-90",
          )}
        />
      </button>

      <button
        ref={refineTriggerRef}
        type="button"
        aria-expanded={activeTab === "refine"}
        onClick={() => onTabChange(activeTab === "refine" ? null : "refine")}
        className={cn(
          "inline-flex min-h-7 shrink-0 items-center gap-1.5 rounded-md border px-2.5 py-px text-sm font-medium",
          "transition-[background-color,border-color,color,transform] duration-150",
          "active:scale-[0.98] motion-reduce:active:scale-100",
          activeTab === "refine" || hasRefineDraft || refineBadgeCount > 0
            ? "border-copper-dim/50 bg-copper-wash text-copper hover:border-copper-dim"
            : "border-transparent bg-transparent text-ink-mid hover:bg-hover hover:text-ink",
        )}
      >
        <span>Refine</span>
        {refineBadgeCount > 0 && (
          <span
            aria-label={`${refineBadgeCount} ${refineBadgeCount === 1 ? "item" : "items"} attached`}
            className="rounded-full bg-copper-wash px-1.5 font-mono text-xs text-copper ring-1 ring-inset ring-copper-dim/40"
          >
            {refineBadgeCount}
          </span>
        )}
      </button>

      <div className="shrink-0">{executeButton}</div>
    </div>
  );

  // Compact layout: capsule bar pinned at the bottom; opening a sheet tab
  // expands into a full-height overlay panel inside the dock with the same
  // single capsule bar anchored below it.
  if (compact) {
    return (
      <div
        ref={rootRef}
        className={cn(
          "plan-review-capsule-compact flex flex-col",
          activeTab !== null
            ? "plan-review-compact-sheet absolute inset-0 z-20 bg-surface"
            : "shrink-0",
        )}
      >
        {activeTab !== null && (
          <>
            {sheetHeader}
            <div
              role="tabpanel"
              aria-label={activeTabLabel}
              className="min-h-0 flex-1 overflow-y-auto px-4 py-3"
            >
              {sheetBody}
            </div>
          </>
        )}
        <div className="plan-review-capsule shrink-0 border-t border-line bg-raised px-2 pb-[max(0.5rem,var(--safe-bottom))]">
          {capsuleBar}
        </div>
      </div>
    );
  }

  // Desktop layout:
  // - For Markdown plans: overlaid at the bottom of the dock (the Markdown
  //   scroller carries bottom padding pb-24 so final lines scroll free).
  // - For HTML iframe plans: resting bar sits in a dedicated dock slot below
  //   the iframe so the iframe's own scrollbar never hides behind the bar,
  //   while the expanded popup sheet floats upward over the bottom of the iframe.
  const sheetMaxHeight = fill ? "max-h-[min(26rem,62dvh)]" : "max-h-[min(20rem,40dvh)]";

  if (planIsHtml) {
    return (
      <div
        ref={rootRef}
        className="plan-review-capsule-slot relative z-20 shrink-0 border-t border-line/60 px-4 py-2.5"
      >
        <div className="relative mx-auto w-full max-w-[var(--transcript-max)]">
          {activeTab !== null && (
            <div
              role="tabpanel"
              aria-label={activeTabLabel}
              className={cn(
                "animate-pop-up origin-bottom absolute inset-x-0 bottom-full z-20 mb-2 flex flex-col overflow-hidden rounded-md border border-line-strong ambient glass-composer shadow-float",
                sheetMaxHeight,
              )}
            >
              {sheetHeader}
              <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3.5">{sheetBody}</div>
            </div>
          )}
          <div className="plan-review-capsule ambient glass-composer rounded-md border border-line-strong shadow-float">
            {capsuleBar}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 px-4 pb-3 pt-4">
      <div
        ref={rootRef}
        className="plan-review-capsule pointer-events-auto mx-auto w-full max-w-[var(--transcript-max)] ambient glass-composer rounded-md border border-line-strong shadow-float"
      >
        {activeTab !== null && (
          <div
            role="tabpanel"
            aria-label={activeTabLabel}
            className={cn(
              "animate-pop-up origin-bottom flex flex-col overflow-hidden border-b border-line",
              sheetMaxHeight,
            )}
          >
            {sheetHeader}
            <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3.5">{sheetBody}</div>
          </div>
        )}
        {capsuleBar}
      </div>
    </div>
  );
}
