import { useRef } from "react";
import { createPortal } from "react-dom";
import { cn } from "../lib/cn";
import { useDismissal } from "../lib/use-dismissal";
import { Menu, MenuItem, Panel } from "./ui";

/**
 * Right-click menu for a live text selection: the native transcript's DOM
 * selection (issue #72), an xterm selection in the console drawer or a
 * terminal tab (issue #638), and the plan review's document. Follows the
 * sidebar's terminal-menu pattern — one fixed-position [role="menu"]
 * portaled to document.body, dismissed by outside pointerdown or Escape,
 * first item focused on open — rather than introducing a second menu
 * convention.
 *
 * The parent captures the selection text at contextmenu time and owns the
 * copy itself (via `copyFallback`); this component is only positioning,
 * dismissal, and intent. That split keeps the action immune to the selection
 * collapsing between right-click and click. `onComment` (issue #983) opens
 * the parent's annotation popover for the captured selection.
 */

export function SelectionContextMenu({
  x,
  y,
  markdown,
  onCopy,
  onCopyMarkdown,
  onComment = null,
  onClose,
}: {
  x: number;
  y: number;
  /** Markdown serialized from the active selection range, or null when the selection is not Markdown prose. */
  markdown: string | null;
  onCopy: () => void;
  onCopyMarkdown: (() => void) | null;
  /** Comment… — present only where an annotation can go (a composer or refine box). */
  onComment?: (() => void) | null;
  onClose: () => void;
}) {
  const menuRef = useRef<HTMLDivElement>(null);

  useDismissal({ open: true, refs: menuRef, onClose, onEscape: onClose });

  const copyMarkdown = onCopyMarkdown;
  return createPortal(
    <Menu
      ref={menuRef}
      className="fixed z-50"
      style={{ left: x, top: y }}
      onContextMenu={(event) => event.preventDefault()}
    >
      <Panel
        className={cn(
          "edge-lit animate-rise p-1",
          x > window.innerWidth / 2 && "-translate-x-full",
          y > window.innerHeight / 2 && "-translate-y-full",
        )}
      >
        <MenuItem
          onSelect={() => {
            onCopy();
            onClose();
          }}
        >
          Copy
        </MenuItem>
        {markdown !== null && copyMarkdown !== null && (
          <MenuItem
            onSelect={() => {
              copyMarkdown();
              onClose();
            }}
          >
            Copy as Markdown
          </MenuItem>
        )}
        {onComment !== null && (
          <MenuItem
            onSelect={() => {
              onClose();
              onComment();
            }}
          >
            Comment…
          </MenuItem>
        )}
      </Panel>
    </Menu>,
    document.body,
  );
}
