import type { SessionCardPage } from "../../lib/panel-layout";
import { cn } from "../../lib/cn";
import { ICON_STROKE } from "../ui";

export type CardIconName =
  | SessionCardPage
  | "card"
  | "machine"
  | "open"
  | "branch"
  | "commit"
  | "changes"
  | "widen"
  | "back"
  | "more";

/** The session card's 16×16 glyphs, one per row and header control. */
export function CardIcon({ name, className }: { name: CardIconName; className?: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className={cn("size-3.5 shrink-0", className)}>
      {name === "todos" && (
        <>
          <path d="M2.5 4.2l1.4 1.4 2.3-2.4M2.5 11.2l1.4 1.4 2.3-2.4" {...ICON_STROKE} />
          <path d="M8.6 4.6h5M8.6 11.6h5" {...ICON_STROKE} />
        </>
      )}
      {name === "agents" && (
        <>
          <circle cx="5.4" cy="5" r="2.1" {...ICON_STROKE} />
          <path d="M1.9 13c0-2.1 1.6-3.5 3.5-3.5S8.9 10.9 8.9 13" {...ICON_STROKE} />
          <circle cx="11.6" cy="6.4" r="1.6" {...ICON_STROKE} />
          <path d="M9.9 12.6c0-1.7 1-2.7 2.3-2.7 1 0 1.9.6 2.2 1.7" {...ICON_STROKE} />
        </>
      )}
      {name === "jobs" && (
        <>
          <path d="M2.6 3.4h10.8a1 1 0 0 1 1 1v7.2a1 1 0 0 1-1 1H2.6a1 1 0 0 1-1-1V4.4a1 1 0 0 1 1-1z" {...ICON_STROKE} />
          <path d="M4.4 6.4l1.8 1.6-1.8 1.6M7.8 9.8h3.4" {...ICON_STROKE} />
        </>
      )}
      {name === "swarm" && (
        <>
          <circle cx="8" cy="3.5" r="1.8" {...ICON_STROKE} />
          <circle cx="3.8" cy="11.5" r="1.8" {...ICON_STROKE} />
          <circle cx="12.2" cy="11.5" r="1.8" {...ICON_STROKE} />
          <path d="M7.1 5.1L4.7 9.9M8.9 5.1l2.4 4.8M5.6 11.5h4.8" {...ICON_STROKE} />
        </>
      )}
      {name === "plans" && (
        <>
          <path d="M3.4 5.6h9.2V12a1.3 1.3 0 0 1-1.3 1.3H4.7A1.3 1.3 0 0 1 3.4 12z" {...ICON_STROKE} />
          <path d="M5.2 3h5.6v2.6H5.2z" {...ICON_STROKE} />
          <path d="M6.3 9.1l1.3 1.3 2.1-2.6" {...ICON_STROKE} />
        </>
      )}
      {name === "localFiles" && (
        <path
          d="M2.5 4.2a1.2 1.2 0 0 1 1.2-1.2h3.1l1.4 1.5h4.1a1.2 1.2 0 0 1 1.2 1.2v6.1a1.2 1.2 0 0 1-1.2 1.2H3.7a1.2 1.2 0 0 1-1.2-1.2z"
          {...ICON_STROKE}
        />
      )}

      {name === "changes" && (
        <>
          <path d="M2.8 4.4h8.6v6.6a1.2 1.2 0 0 1-1.2 1.2H4A1.2 1.2 0 0 1 2.8 11z" {...ICON_STROKE} />
          <path d="M12.4 3.4v4.6M10.1 5.7h4.6" {...ICON_STROKE} />
          <path d="M6 2H4.4A1.4 1.4 0 0 0 3 3.4v1.8M10 14h1.6a1.4 1.4 0 0 0 1.4-1.4v-1.8" {...ICON_STROKE} />
        </>
      )}
      {name === "btw" && (
        <>
          <path d="M2.8 3.2h10.4a1 1 0 0 1 1 1v5.6a1 1 0 0 1-1 1H8.2l-3 2.4v-2.4H2.8a1 1 0 0 1-1-1V4.2a1 1 0 0 1 1-1z" {...ICON_STROKE} />
          <path d="M6.6 6.2c0-.9.7-1.5 1.5-1.5s1.4.6 1.4 1.3c0 .9-1.4 1.1-1.4 2M8.1 9.4v.1" {...ICON_STROKE} />
        </>
      )}
      {name === "session" && (
        <>
          <circle cx="8" cy="8" r="5.6" {...ICON_STROKE} />
          <path d="M8 7.4v3.4M8 5.2v.1" {...ICON_STROKE} />
        </>
      )}
      {name === "card" && (
        <>
          <path d="M3.2 2.6h9.6a1.2 1.2 0 0 1 1.2 1.2v8.4a1.2 1.2 0 0 1-1.2 1.2H3.2A1.2 1.2 0 0 1 2 12.2V3.8a1.2 1.2 0 0 1 1.2-1.2z" {...ICON_STROKE} />
          <path d="M8.6 5.2h2.8v5H8.6z" {...ICON_STROKE} />
        </>
      )}
      {name === "machine" && (
        <>
          <path d="M3 3.2h10a.9.9 0 0 1 .9.9v5.6a.9.9 0 0 1-.9.9H3a.9.9 0 0 1-.9-.9V4.1A.9.9 0 0 1 3 3.2z" {...ICON_STROKE} />
          <path d="M5.4 13.2h5.2M8 10.6v2.6" {...ICON_STROKE} />
        </>
      )}
      {name === "open" && (
        <>
          <path d="M9.5 3H13v3.5M13 3 8 8" {...ICON_STROKE} />
          <path d="M11 10.5V12a1.5 1.5 0 0 1-1.5 1.5h-6A1.5 1.5 0 0 1 2 12V6a1.5 1.5 0 0 1 1.5-1.5H5" {...ICON_STROKE} />
        </>
      )}
      {name === "branch" && (
        <>
          <circle cx="5" cy="4" r="1.6" {...ICON_STROKE} />
          <circle cx="5" cy="12" r="1.6" {...ICON_STROKE} />
          <circle cx="11" cy="6" r="1.6" {...ICON_STROKE} />
          <path d="M5 5.6v4.8M11 7.6c0 2.2-2.4 2.4-3.7 3" {...ICON_STROKE} />
        </>
      )}
      {name === "commit" && (
        <>
          <circle cx="8" cy="8" r="2.6" {...ICON_STROKE} />
          <path d="M1.8 8h3.6M10.6 8h3.6" {...ICON_STROKE} />
        </>
      )}
      {name === "multiplayer" && (
        <>
          <circle cx="6" cy="5.5" r="2.2" {...ICON_STROKE} />
          <path d="M2 13a4 4 0 0 1 8 0" {...ICON_STROKE} />
          <circle cx="11.5" cy="6.2" r="1.7" {...ICON_STROKE} />
          <path d="M10.5 13a3.2 3.2 0 0 1 3.8-2.8" {...ICON_STROKE} />
        </>
      )}
      {name === "widen" && <path d="M5 5 2 8l3 3M11 5l3 3-3 3M2.4 8h11.2" {...ICON_STROKE} />}
      {name === "back" && <path d="M10 3.5 5.5 8l4.5 4.5" {...ICON_STROKE} />}
      {name === "more" && <path d="M3.5 8h.01M8 8h.01M12.5 8h.01" {...ICON_STROKE} strokeWidth={2} />}
    </svg>
  );
}
