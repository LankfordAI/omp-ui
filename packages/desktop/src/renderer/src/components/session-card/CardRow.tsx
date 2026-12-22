import { useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { cn } from "../../lib/cn";
import { useDismissal } from "../../lib/use-dismissal";
import { Menu, Panel, tipProps } from "../ui";
import { CardIcon, type CardIconName } from "./icons";

/** A group of session card rows under a hairline. */
export function CardSection({ children }: { children: ReactNode }) {
  return <div className="border-t border-line-soft p-1.5 first:border-t-0">{children}</div>;
}

/** One session card row: icon, label, an optional hint, and an optional trailing menu button. */
export function CardRow({
  name,
  icon,
  label,
  hint,
  hintTone = "neutral",
  tone = "neutral",
  title,
  disabled,
  onClick,
  trailing,
}: {
  /** The row's `data-card-row` name. */
  name: string;
  icon: CardIconName;
  label: ReactNode;
  hint?: ReactNode;
  hintTone?: "neutral" | "copper";
  tone?: "neutral" | "copper";
  title?: string;
  disabled?: boolean;
  onClick: () => void;
  trailing?: ReactNode;
}) {
  return (
    <div className="flex items-center gap-0.5">
      <button
        type="button"
        data-card-row={name}
        disabled={disabled}
        {...tipProps(title)}
        onClick={onClick}
        className={cn(
          "flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors",
          "hover:bg-hover hover:text-ink disabled:cursor-default disabled:text-ink-dim disabled:hover:bg-transparent",
          tone === "copper" ? "text-copper" : "text-ink-mid",
        )}
      >
        <CardIcon name={icon} className={tone === "copper" ? undefined : "text-ink-dim"} />
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {hint !== undefined && hint !== null && (
          <span
            className={cn(
              "max-w-[60%] shrink-0 truncate text-xs tabular-nums",
              hintTone === "copper" ? "text-copper" : "text-ink-dim",
            )}
          >
            {hint}
          </span>
        )}
      </button>
      {trailing}
    </div>
  );
}

/** Below this much room under the trigger, the menu opens upward. */
const MENU_FLIP_PX = 220;

/**
 * An icon button that drops a menu. The menu portals to the body, so neither
 * the card's scroll area nor the Diff pane clips it, and carries the marker
 * the card's own dismissal looks for.
 */
export function CardMenu({
  label,
  icon = "more",
  disabled,
  children,
}: {
  label: string;
  icon?: CardIconName;
  disabled?: boolean;
  /** Receives `pick`, which closes the menu and then runs the choice. */
  children: (pick: (run: () => void) => void) => ReactNode;
}) {
  const [place, setPlace] = useState<{ left: number; top?: number; bottom?: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const close = (): void => setPlace(null);
  useDismissal({
    open: place !== null,
    refs: [triggerRef, panelRef],
    onClose: close,
    onEscape: close,
    restoreFocus: () => triggerRef.current?.focus(),
  });
  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={place !== null}
        disabled={disabled}
        {...tipProps(label)}
        onClick={() => {
          if (place !== null) return close();
          const rect = triggerRef.current!.getBoundingClientRect();
          setPlace(
            window.innerHeight - rect.bottom < MENU_FLIP_PX
              ? { left: rect.right, bottom: window.innerHeight - rect.top + 4 }
              : { left: rect.right, top: rect.bottom + 4 },
          );
        }}
        className="grid size-7 shrink-0 place-items-center rounded-md text-ink-dim transition-colors hover:bg-hover hover:text-ink disabled:text-ink-faint disabled:hover:bg-transparent"
      >
        <CardIcon name={icon} />
      </button>
      {place !== null &&
        createPortal(
          <Menu ref={panelRef} label={label} data-session-card-layer="" className="fixed z-[70]" style={place}>
            <Panel className="edge-lit w-60 max-w-[calc(100vw-1rem)] -translate-x-full p-1">
              {children((run) => {
                close();
                // The chosen item is about to unmount; the choice may move focus on.
                triggerRef.current?.focus();
                run();
              })}
            </Panel>
          </Menu>,
          document.body,
        )}
    </>
  );
}
