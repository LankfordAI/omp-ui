import { useRef, type ReactNode, type RefObject } from "react";
import { cn } from "../lib/cn";
import { NATIVE_LIVE_MIN_OMP } from "../lib/live-voice";
import { useDismissal } from "../lib/use-dismissal";
import { CopyButton, Dot, IconButton, IconClose, IconMic, Menu, MenuItem, MenuSeparator, tipProps } from "./ui";

function IconMore({ className }: { className?: string }): ReactNode {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className={cn("size-3.5", className)}>
      <circle cx="3.5" cy="8" r="1.2" fill="currentColor" />
      <circle cx="8" cy="8" r="1.2" fill="currentColor" />
      <circle cx="12.5" cy="8" r="1.2" fill="currentColor" />
    </svg>
  );
}

export interface PlanReviewHeaderProps {
  title: string;
  planFilePath: string;
  planText: string | null | undefined;
  /** True when live voice is currently connected or armed/parked. */
  voiceActive: boolean;
  /** True when live voice has an error alert. */
  voiceError: boolean;
  /** True when the session's omp version supports native live voice. */
  nativeLive: boolean;
  /** True when the capsule's Live voice tab is currently open. */
  voiceTabOpen: boolean;
  voiceTriggerRef?: RefObject<HTMLButtonElement | null>;
  onToggleVoice: () => void;
  /** Overflow menu state (owned by parent so new proposals reset it). */
  moreOpen: boolean;
  onMoreOpenChange: (open: boolean) => void;
  /** Non-null when this process can launch a council on the plan artifact. */
  councilMembers: number | null;
  onCouncilReview: () => void;
  onDefer: () => void;
  onDismissPlan: () => void;
}

/**
 * Slim single-row top bar for the redesigned PlanReview dock.
 * Keeps title + artifact path quiet on the left and groups voice toggle,
 * copy, overflow actions (Council review, Not now, Dismiss plan), and close
 * on the right.
 */
export function PlanReviewHeader({
  title,
  planFilePath,
  planText,
  voiceActive,
  voiceError,
  nativeLive,
  voiceTabOpen,
  voiceTriggerRef,
  onToggleVoice,
  moreOpen,
  onMoreOpenChange,
  councilMembers,
  onCouncilReview,
  onDefer,
  onDismissPlan,
}: PlanReviewHeaderProps): ReactNode {
  const moreAnchorRef = useRef<HTMLDivElement>(null);
  const moreTriggerRef = useRef<HTMLButtonElement>(null);

  const closeMore = (): void => onMoreOpenChange(false);

  useDismissal({
    open: moreOpen,
    refs: moreAnchorRef,
    onClose: closeMore,
    onEscape: closeMore,
    restoreFocus: () => moreTriggerRef.current?.focus(),
  });

  const voiceTip = !nativeLive
    ? `This omp has no live voice — update omp to ${NATIVE_LIVE_MIN_OMP} or later`
    : voiceError
      ? "Live voice — attention needed"
      : voiceActive
        ? "Live voice active"
        : "Live voice";

  return (
    <header className="plan-review-header flex shrink-0 items-center justify-between gap-3 border-b border-line px-4 py-2.5">
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <Dot tone="iris" />
        <h2
          id="plan-review-title"
          className="min-w-0 truncate text-sm font-semibold text-ink"
          title={title}
        >
          {title}
        </h2>
        <span
          className="plan-review-artifact hidden min-w-0 truncate font-mono text-xs text-ink-faint sm:inline"
          title={planFilePath}
        >
          {planFilePath}
        </span>
      </div>

      <div className="flex shrink-0 items-center gap-1">
        <button
          ref={voiceTriggerRef}
          type="button"
          aria-label="Live voice"
          aria-pressed={voiceTabOpen || voiceActive}
          {...tipProps(voiceTip)}
          onClick={onToggleVoice}
          className={cn(
            "relative grid size-6 shrink-0 place-items-center rounded-md",
            "transition-[background-color,color,border-color,transform] duration-150",
            "active:scale-[0.94] motion-reduce:active:scale-100",
            voiceActive
              ? "bg-signal-wash text-signal hover:bg-signal-wash"
              : voiceError
                ? "bg-copper-wash text-copper hover:bg-copper-wash"
                : !nativeLive
                  ? "text-ink-faint hover:bg-hover hover:text-ink-dim"
                  : voiceTabOpen
                    ? "bg-raised text-ink"
                    : "text-ink-dim hover:bg-hover hover:text-ink",
          )}
        >
          <IconMic />
          {(voiceActive || voiceError) && (
            <span
              aria-hidden
              className={cn(
                "absolute right-0.5 top-0.5 size-1.5 rounded-full",
                voiceError ? "bg-copper" : "bg-signal",
              )}
            />
          )}
        </button>

        {planText && <CopyButton text={planText} label="Copy plan" />}

        <div ref={moreAnchorRef} className="relative">
          <button
            ref={moreTriggerRef}
            type="button"
            aria-label="Plan actions"
            aria-haspopup="menu"
            aria-expanded={moreOpen}
            {...tipProps("Plan actions")}
            onClick={() => onMoreOpenChange(!moreOpen)}
            className={cn(
              "grid size-6 shrink-0 place-items-center rounded-md text-ink-dim",
              "transition-[background-color,color,transform] duration-150 hover:bg-hover hover:text-ink active:scale-[0.94] motion-reduce:active:scale-100",
              moreOpen && "bg-raised text-ink",
            )}
          >
            <IconMore />
          </button>

          {moreOpen && (
            <Menu
              label="Plan actions"
              className="animate-rise edge-lit absolute right-0 top-full z-30 mt-1 min-w-44 rounded-md border border-line-strong bg-overlay p-1 shadow-float"
            >
              {councilMembers !== null && (
                <MenuItem
                  title={`Send this plan to your ${councilMembers}-model council for a read-only review. The planner then revises it if they report blockers or major issues, and proposes it again. Your change notes go with it.`}
                  onSelect={() => {
                    closeMore();
                    onCouncilReview();
                  }}
                >
                  Council review
                </MenuItem>
              )}
              <MenuItem
                title="Leave the plan pending — the agent stays paused until you answer here"
                onSelect={() => {
                  closeMore();
                  onDefer();
                }}
              >
                Not now
              </MenuItem>
              <MenuSeparator />
              <MenuItem
                tone="rose"
                title="Decline this plan — the planner's turn ends without executing or revising it; the file stays on disk"
                onSelect={() => {
                  closeMore();
                  onDismissPlan();
                }}
              >
                Dismiss plan
              </MenuItem>
            </Menu>
          )}
        </div>

        <IconButton label="Leave plan pending" onClick={onDefer}>
          <IconClose />
        </IconButton>
      </div>
    </header>
  );
}
