import { useShallow } from "zustand/react/shallow";
import { cn } from "../../lib/cn";
import { selectSessionCardCounts } from "../../lib/session-card-counts";
import { useStore } from "../../store";
import { tipProps } from "../ui";
import { CardIcon } from "./icons";

/** Marks the button for the card's dismissal and focus return. */
export const SESSION_CARD_BUTTON = "[data-session-card-button]";

/**
 * Shows and hides the active native tab's session card, from the title bar or
 * the compact nav. While the card is hidden the button carries what it would
 * have said: a copper count of things waiting on the user, else a dot while
 * agents run.
 */
export function SessionCardButton({ tabId, compact = false }: { tabId: string; compact?: boolean }) {
  const { waiting, agentsRunning } = useStore(useShallow((s) => selectSessionCardCounts(s, tabId)));
  const shown = useStore((s) =>
    compact
      ? s.compactSurface === "session-card"
      : s.sessionCardRoom[tabId] === true
        ? s.sessionCardPinned
        : s.sessionCardPopover === tabId,
  );
  const toggleSessionCard = useStore((s) => s.toggleSessionCard);
  const showCompactSurface = useStore((s) => s.showCompactSurface);
  const detail =
    waiting > 0
      ? `, ${waiting} waiting for you`
      : agentsRunning > 0
        ? `, ${agentsRunning} ${agentsRunning === 1 ? "agent" : "agents"} running`
        : "";
  return (
    <button
      type="button"
      data-session-card-button=""
      aria-label={`Session card${detail}`}
      aria-expanded={shown}
      {...tipProps("Session card")}
      onClick={() => (compact ? showCompactSurface("session-card") : toggleSessionCard(tabId))}
      className={cn(
        "relative grid shrink-0 place-items-center rounded-md transition-colors duration-150 [app-region:no-drag] hover:bg-hover hover:text-ink",
        compact ? "size-11 text-ink-mid" : "size-6",
        !compact && (shown ? "bg-raised text-ink" : "text-ink-dim"),
      )}
    >
      <CardIcon name="card" className={compact ? "size-4" : undefined} />
      {!shown && waiting > 0 ? (
        <span
          aria-hidden
          data-session-card-badge=""
          className="absolute -right-0.5 -top-0.5 min-w-3.5 rounded-full bg-copper-wash px-1 text-center font-mono text-xs leading-3.5 text-copper"
        >
          {waiting > 99 ? "99+" : waiting}
        </span>
      ) : (
        !shown &&
        agentsRunning > 0 && (
          <span
            aria-hidden
            data-session-card-dot=""
            className={cn("absolute size-1.5 rounded-full bg-copper", compact ? "right-2.5 top-2.5" : "right-0.5 top-0.5")}
          />
        )
      )}
    </button>
  );
}
