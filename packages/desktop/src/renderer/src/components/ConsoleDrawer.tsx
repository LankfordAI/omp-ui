import { backend } from "../backend";
import { cn } from "../lib/cn";
import { IS_WINDOWS } from "../lib/platform";
import { useKeybindingLabel } from "../lib/keybindings";
import { useStore } from "../store";
import { ShellDrawer } from "./ShellDrawer";
import { Button, Collapsible, ICON_STROKE, IconButton, IconClose } from "./ui";

/**
 * The console as a Session HUD-controlled drawer: a full-width login shell
 * (issue #43; the shell itself is issue #42) docked below the composer across
 * the full tab width.
 */


/** The Session HUD's console button. */
export function ConsoleToggle({ tabId, className }: { tabId: string; className?: string }) {
  const toggleConsole = useStore((s) => s.toggleConsole);
  return (
    <IconButton label="Toggle console" keys={useKeybindingLabel("toggleConsole")} className={className} onClick={() => toggleConsole(tabId)}>
      <svg viewBox="0 0 16 16" aria-hidden className="size-3.5">
        <rect x="1.8" y="2.8" width="12.4" height="10.4" rx="1.6" {...ICON_STROKE} />
        <path d="M4.6 6.4l1.8 1.7-1.8 1.7M8.4 9.9h3" {...ICON_STROKE} />
      </svg>
    </IconButton>
  );
}

export function ConsoleDrawer({ tabId }: { tabId: string }) {
  const open = useStore((s) => s.consoleOpen[tabId] ?? false);
  const mounted = useStore((s) => tabId in s.consoleOpen);
  const toggleConsole = useStore((s) => s.toggleConsole);

  if (!open && !mounted) return null;

  // The console recipe: a card floating on the sunken strip, inset by the
  // same px-4 so the left edges line up. The terminal canvas paints the
  // `surface` token, so card and canvas merge into one bordered well; the
  // controls ride as a hover-reveal pill instead of a header row.
  // Keep ShellDrawer mounted inside a non-unmounting Collapsible so toggling
  // glides smoothly without resizing or restarting the PTY (#1423).
  return (
    <Collapsible
      open={open}
      unmountWhenClosed={false}
      className={cn("console-drawer shrink-0 bg-sunken", open && "border-t border-line")}
    >
      <div className="px-4 pb-3 pt-2">
        {/* Fixed height, no drag-resize: the app has no resize-handle
            convention, and a stable dock keeps the transcript from jumping. */}
        <div className="console-drawer-body group relative flex h-72 flex-col overflow-hidden rounded-lg border border-line bg-surface">
          <ShellDrawer tabId={tabId} visible={open} />
          <div className="console-drawer-controls absolute right-2 top-2 z-20 flex items-center gap-0.5 rounded-full border border-line bg-overlay/85 px-1.5 py-0.5 opacity-0 backdrop-glass transition-opacity group-hover:opacity-100 focus-within:opacity-100">
            <Button
              size="xs"
              variant="ghost"
              title="Clear the terminal"
              // `cls` is accepted by cmd and PowerShell alike (it is a built-in
              // Clear-Host alias there), while `clear` is the Unix spelling —
              // sending the wrong one makes the shell reject it (issue #166).
              onClick={() => backend.shellWrite(tabId, IS_WINDOWS ? "cls\n" : "clear\n")}
            >
              Clear
            </Button>
            <IconButton label="Close console (mod+j)" onClick={() => toggleConsole(tabId)}>
              <IconClose className="size-3" />
            </IconButton>
          </div>
        </div>
      </div>
    </Collapsible>
  );
}
