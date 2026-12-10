import { useStore } from "../store";
import { Button } from "./ui";

/**
 * The terminal tab's live-share chip (issue #686): shows while this tab
 * hosts a Collab room (or a guest is waiting on the host's TUI), and opens
 * the Share-live dialog. Off-state tabs render nothing — TerminalTab's
 * share-live button carries that corner until a room hosts, and this chip
 * takes over the same slot.
 */
export function CollabChip({ tabId }: { tabId: string }) {
  const open = useStore((s) => s.openShareLive);
  const view = useStore((s) => s.collab[tabId]);
  if (view?.kind !== "sharing") return null;
  const { state } = view;
  return (
    <Button
      variant="outline"
      tone={state.inputRequired ? "copper" : "signal"}
      className="bg-surface/90 backdrop-glass"
      title={
        state.inputRequired
          ? state.inputKind === "approval"
            ? "Sharing live — host waiting on an approval prompt (answer it in the terminal)"
            : state.inputKind === "ask"
              ? "Sharing live — host waiting for a typed answer"
              : state.inputKind === "dialog"
                ? "Sharing live — a dialog is open in the host"
                : "A guest is waiting for input in this terminal"
          : state.status === "full"
            ? "Sharing live — full access"
            : "Sharing live — view-only"
      }
      onClick={() => open(tabId)}
    >
      <span
        aria-hidden
        className={
          "size-1.5 rounded-full " +
          (state.inputRequired ? "bg-copper" : state.relayConnected ? "bg-signal" : "bg-rose")
        }
      />
      live
      {state.participants > 0 && (
        <span className="font-mono tabular-nums">{state.participants}</span>
      )}
    </Button>
  );
}
