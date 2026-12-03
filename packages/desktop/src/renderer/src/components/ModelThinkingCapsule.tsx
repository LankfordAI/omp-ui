import { useRef } from "react";
import { cn } from "../lib/cn";
import { useDismissal } from "../lib/use-dismissal";
import { Capsule, CAPSULE_SEGMENT, Chevron, Menu, MenuItem, tipProps, type Tone } from "./ui";

export interface ThinkingMenuOption {
  /** Exact value passed to onSelectThinking (null clears to model/omp default). */
  value: string | null;
  /** Visible row label ("Default", "auto", "low", "medium", "high", "xhigh", ...). */
  label: string;
  /** Optional tooltip on the row via MenuItem's title prop. */
  title?: string;
}

export interface ModelThinkingCapsuleProps {
  tone?: Tone;
  /** Left segment (model picker trigger) */
  modelLabel: string;
  modelAriaLabel: string;
  modelTitle?: string;
  modelDisabled?: boolean;
  onOpenModelPicker: () => void;

  /** Right segment (thinking level trigger + menu). Set false to render single-segment capsule. */
  showThinking: boolean;
  thinkingLabel: string;
  thinkingDim?: boolean;
  thinkingAriaLabel: string;
  thinkingTitle?: string;
  thinkingDisabled?: boolean;
  thinkingMenuOpen: boolean;
  onToggleThinkingMenu: () => void;
  onCloseThinkingMenu: () => void;
  /** Selected value matched against option.value for checked={...}. */
  thinkingValue: string | null;
  thinkingOptions: readonly ThinkingMenuOption[];
  onSelectThinking: (value: string | null) => void;
  className?: string;
}

/**
 * Single-line segmented model + thinking-level capsule shared across plan
 * review's implementation setup (main model, advisor model, and swarm roles).
 */
export function ModelThinkingCapsule({
  tone = "neutral",
  modelLabel,
  modelAriaLabel,
  modelTitle,
  modelDisabled = false,
  onOpenModelPicker,
  showThinking,
  thinkingLabel,
  thinkingDim = false,
  thinkingAriaLabel,
  thinkingTitle,
  thinkingDisabled = false,
  thinkingMenuOpen,
  onToggleThinkingMenu,
  onCloseThinkingMenu,
  thinkingValue,
  thinkingOptions,
  onSelectThinking,
  className,
}: ModelThinkingCapsuleProps) {
  const anchorRef = useRef<HTMLSpanElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuOpen = showThinking && thinkingMenuOpen && !thinkingDisabled;

  useDismissal({
    open: menuOpen,
    refs: anchorRef,
    onClose: onCloseThinkingMenu,
    onEscape: onCloseThinkingMenu,
    restoreFocus: () => triggerRef.current?.focus(),
  });

  return (
    <Capsule tone={tone} className={cn("w-full", className)}>
      <button
        type="button"
        aria-label={modelAriaLabel}
        disabled={modelDisabled}
        onClick={onOpenModelPicker}
        {...tipProps(modelTitle)}
        className={cn(CAPSULE_SEGMENT, "min-w-0 flex-1 justify-between font-mono text-xs text-ink")}
      >
        <span className="min-w-0 flex-1 truncate text-left">{modelLabel}</span>
        <Chevron open={false} className="shrink-0 text-ink-faint" />
      </button>

      {showThinking && (
        <span ref={anchorRef} className="relative flex shrink-0">
          <button
            ref={triggerRef}
            type="button"
            aria-label={thinkingAriaLabel}
            aria-haspopup={thinkingDisabled ? undefined : "menu"}
            aria-expanded={thinkingDisabled ? undefined : menuOpen}
            disabled={thinkingDisabled}
            onClick={onToggleThinkingMenu}
            {...tipProps(thinkingTitle)}
            className={cn(
              CAPSULE_SEGMENT,
              "first:rounded-l-none rounded-r-md shrink-0 font-mono text-xs",
              thinkingDim ? "text-ink-faint" : "text-ink",
            )}
          >
            <span>{thinkingLabel}</span>
          </button>

          {menuOpen && (
            <Menu
              label={thinkingAriaLabel}
              className="animate-rise edge-lit absolute right-0 top-full z-20 mt-1 min-w-28 rounded-md border border-line-strong bg-overlay p-1 shadow-float"
            >
              {thinkingOptions.map((opt) => (
                <MenuItem
                  key={opt.value ?? "__default__"}
                  role="menuitemradio"
                  checked={opt.value === thinkingValue}
                  title={opt.title}
                  onSelect={() => {
                    onCloseThinkingMenu();
                    onSelectThinking(opt.value);
                  }}
                >
                  {opt.label}
                </MenuItem>
              ))}
            </Menu>
          )}
        </span>
      )}
    </Capsule>
  );
}
