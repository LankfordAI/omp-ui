import { type ReactNode } from "react";
import { IconGrip, Label } from "./ui";
import { cn } from "../lib/cn";

/**
 * The reorder grip one Session-pane block renders before its label (#1424):
 * a small handle button that lifts/moves/drops the block with the keyboard
 * (Space + arrows per the plan) and arms pointer drags — its mousedown arms
 * the block wrapper's drag handler, so text selection and scrolling inside
 * the block stay untouched. A real HTML5 drag never sees a mouseup before
 * dragend, while a plain click does, so the mouseup clearing is what keeps
 * click-to-lift from arming a stale drag.
 */
export interface SectionGrip {
  label: string;
  /** True while this block is lifted by keyboard reorder. */
  lifted?: boolean;
  onGripMouseDown?: (event: React.MouseEvent<HTMLButtonElement>) => void;
  onGripMouseUp?: (event: React.MouseEvent<HTMLButtonElement>) => void;
  /** Click (and Enter, via aria-keyshortcuts) toggles the keyboard lift. */
  onGripClick?: () => void;
  onGripKeyDown?: (event: React.KeyboardEvent<HTMLButtonElement>) => void;
}

/** The grip button itself; Section renders it in the header. */
export function ReorderGrip({ label, lifted, onGripMouseDown, onGripMouseUp, onGripClick, onGripKeyDown }: SectionGrip) {
  return (
    <button
      type="button"
      aria-label={`reorder ${label}`}
      aria-keyshortcuts="Space Enter"
      aria-pressed={lifted === true ? true : undefined}
      title={`reorder ${label} — Space lifts, arrows move, Space drops`}
      className={cn(
        "-ml-0.5 grid size-4 shrink-0 cursor-grab place-items-center rounded text-ink-faint",
        "transition-colors duration-150 hover:text-ink focus-visible:text-ink focus-visible:outline-none",
        lifted === true && "bg-raised text-ink",
      )}
      onMouseDown={onGripMouseDown}
      onMouseUp={onGripMouseUp}
      onClick={onGripClick}
      onKeyDown={(event) => {
        // Enter mirrors Space as the lift/drop key (aria-keyshortcuts).
        if (event.key === "Enter") {
          event.preventDefault();
          event.stopPropagation();
          onGripClick?.();
        } else {
          onGripKeyDown?.(event);
        }
      }}
    >
      <IconGrip className="size-3" />
    </button>
  );
}

/** One titled block of an inspector rail pane. */
export function Section({
  title,
  action,
  children,
  grip,
}: {
  title: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  /** Present ⇒ the block offers the reorder grip in its header (#1424). */
  grip?: SectionGrip;
}) {
  return (
    <section className="border-b border-line-soft px-3 py-2.5 last:border-b-0">
      <div className="mb-1.5 flex items-center gap-2">
        {grip !== undefined && <ReorderGrip {...grip} />}
        <Label className="min-w-0 flex-1 truncate">{title}</Label>
        {action}
      </div>
      {children}
    </section>
  );
}
