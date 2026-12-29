import { cn } from "../../lib/cn";

/** The selected-choice glyph. Rendered by Button, never by callers. */
export function CheckIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" strokeWidth={1.4} aria-hidden className="size-3.5 shrink-0">
      <path d="M3.5 8.5l3 3 6-7" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Shared props for 16-px stroke glyphs drawn by feature components. */
export const ICON_STROKE = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.4,
  strokeLinecap: "round",
  strokeLinejoin: "round",
} as const;

/** Bin — delete. */
export function IconTrash({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className={cn("size-3.5", className)} {...ICON_STROKE}>
      <path d="M3 5h10M6.5 5V3.5h3V5M4.5 5l.6 7.5h5.8L11.5 5M6.8 7.3v3M9.2 7.3v3" />
    </svg>
  );
}

/** Play triangle — the replay affordance (#810). */
export function IconPlay({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className={cn("size-3.5", className)}>
      <path d="M5.5 3.5v9l7-4.5z" fill="currentColor" stroke="currentColor" strokeWidth={1.2} strokeLinejoin="round" />
    </svg>
  );
}

/** Pause bars — the clip-is-playing control (#810). */
export function IconPause({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className={cn("size-3.5", className)}>
      <path d="M5.5 3.5v9M10.5 3.5v9" stroke="currentColor" strokeWidth={2} strokeLinecap="round" />
    </svg>
  );
}

/** Sliders — the shared "options/settings" glyph (composer options, project settings, queue modes). */
export function IconTune({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className={cn("size-3.5", className)} {...ICON_STROKE}>
      <path d="M2 4.5h4.6M10.4 4.5H14M2 11.5h2.6M8.4 11.5H14" />
      <circle cx="8.5" cy="4.5" r="1.7" />
      <circle cx="6.5" cy="11.5" r="1.7" />
    </svg>
  );
}

/** Chip — the composer options popover's model row. */
export function IconModel({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className={cn("size-3.5", className)} {...ICON_STROKE}>
      <rect x="4" y="4" width="8" height="8" rx="1.5" />
      <path d="M6 2v2M10 2v2M6 12v2M10 12v2M2 6h2M2 10h2M12 6h2M12 10h2" />
    </svg>
  );
}

/** Bulb — the composer options popover's thinking row. */
export function IconThinking({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className={cn("size-3.5", className)} {...ICON_STROKE}>
      <path d="M6 12.5h4M6.5 14.5h3M8 1.5a4.5 4.5 0 0 0-2.6 8.2c.4.3.6.7.6 1.2V11h4v-.1c0-.5.2-.9.6-1.2A4.5 4.5 0 0 0 8 1.5z" />
    </svg>
  );
}

/** Bolt — the composer options popover's fast-mode row. */
export function IconFast({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className={cn("size-3.5", className)} {...ICON_STROKE}>
      <path d="M9 1.5L3.5 9H8l-1 5.5L12.5 7H8z" />
    </svg>
  );
}

/** Eye — Plan mode in the composer options popover's mode row. */
export function IconPlanMode({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className={cn("size-3.5", className)} {...ICON_STROKE}>
      <path d="M1.5 8s2.5-4.5 6.5-4.5S14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z" />
      <circle cx="8" cy="8" r="2" />
    </svg>
  );
}

/** Hammer — Build mode in the composer options popover's mode row. */
export function IconBuildMode({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className={cn("size-3.5", className)} {...ICON_STROKE}>
      <path d="M9 3.5l3.5 3.5M7.5 5l3.5 3.5M2.5 13.5l6-6M8 2.5l5.5 5.5-1.5 1.5L6.5 4z" />
    </svg>
  );
}

/** Compass — the composer options popover's advisor row. */
export function IconAdvisor({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className={cn("size-3.5", className)} {...ICON_STROKE}>
      <circle cx="8" cy="8" r="6" />
      <path d="M10.6 5.4 9.2 9.2 5.4 10.6 6.8 6.8z" />
    </svg>
  );
}

/** Circular refresh arrow. */
export function IconRefresh({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className={cn("size-3.5", className)} {...ICON_STROKE}>
      <path d="M13.5 8a5.5 5.5 0 11-1.9-4.2" />
      <path d="M13.6 2v3.6H10" />
    </svg>
  );
}

/** Magnifier — shared by search fields and find surfaces. */
export function IconSearch({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className={cn("size-3.5", className)} {...ICON_STROKE}>
      <circle cx="7" cy="7" r="4" />
      <path d="M10.2 10.2 13 13" />
    </svg>
  );
}

export function IconClose({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className={cn("size-2.5", className)} {...ICON_STROKE}>
      <path d="M4 4l8 8M12 4l-8 8" />
    </svg>
  );
}

/** Plus — shared by every new-session and add-project affordance. */
export function IconPlus({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className={cn("size-3.5", className)} {...ICON_STROKE}>
      <path d="M8 3.5v9M3.5 8h9" />
    </svg>
  );
}

/** Padlock — the private-session badge (issue #852). */
export function IconLock({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className={cn("size-3.5", className)} {...ICON_STROKE}>
      <path d="M5 7V5a3 3 0 0 1 6 0v2" />
      <rect x="3.5" y="7" width="9" height="6.5" rx="1.2" />
    </svg>
  );
}

/** Shield — the untrusted-project session badge (issue #1926). */
export function IconShield({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className={cn("size-3.5", className)} {...ICON_STROKE}>
      <path d="M8 2.2 13 4.2v3.6c0 3-2.1 5.1-5 6-2.9-.9-5-3-5-6V4.2L8 2.2Z" />
    </svg>
  );
}

/** Clock face — the scheduled-prompt badge (issue #987). */
export function IconClock({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className={cn("size-3.5", className)} {...ICON_STROKE}>
      <circle cx="8" cy="8" r="5.5" />
      <path d="M8 5v3l2 1.5" />
    </svg>
  );
}

/** Push pin — the pinned-session badge (issue #981). */
export function IconPin({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className={cn("size-3.5", className)} {...ICON_STROKE}>
      <path d="M6 2.5h4M7 2.5v4L4.5 9.5h7L9 6.5v-4M8 9.5V14" />
    </svg>
  );
}

export function Chevron({ open, className }: { open: boolean; className?: string }) {
  return (
    <svg
      viewBox="0 0 12 12"
      aria-hidden
      className={cn(
        "size-3 shrink-0 transition-transform duration-200",
        open && "rotate-90",
        className,
      )}
    >
      <path d="M4.5 3L8 6L4.5 9" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Star icon for favorites. `filled` renders a solid star; outline otherwise. */
export function StarIcon({ filled, className }: { filled?: boolean; className?: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className={cn("size-3.5", className)}>
      <path
        d="M8 1.5l1.76 3.57 3.94.57-2.85 2.78.67 3.93L8 10.27 4.48 12.35l.67-3.93L2.3 5.64l3.94-.57L8 1.5z"
        fill={filled ? "currentColor" : "none"}
        stroke="currentColor"
        strokeWidth={1.4}
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Microphone — dictation in the composer (issue #647): capsule + stem + base. */
export function IconMic({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className={cn("size-3.5", className)} {...ICON_STROKE}>
      <rect x="6" y="1.8" width="4" height="7.2" rx="2" />
      <path d="M3.8 7.6a4.2 4.2 0 0 0 8.4 0" />
      <path d="M8 11.8v2.4M5.8 14.2h4.4" />
    </svg>
  );
}

/** Speaker — live voice output in a session row (issue #807): cone + one near arc (+ one far arc when speaking). */
export function IconSpeaker({ className, waves = 1 }: { className?: string; waves?: 1 | 2 }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className={cn("size-3.5", className)} {...ICON_STROKE}>
      <path d="M2.8 6.2h2.2L8.4 3.4v9.2L5 9.8H2.8z" />
      <path d="M10.6 6a3 3 0 0 1 0 4" />
      {waves === 2 ? <path d="M12.6 4.2a5.6 5.6 0 0 1 0 7.6" /> : null}
    </svg>
  );
}

/** Counter-clockwise arrow — rewind to a prompt (issue #680). */
export function IconRewind({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className={cn("size-3.5", className)} {...ICON_STROKE}>
      <path d="M3 8a5 5 0 1 0 1.6-3.7" />
      <path d="M3 2.6v2.9h2.9" />
    </svg>
  );
}

/** Pencil — edit and resend (issue #680). */
export function IconPencil({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className={cn("size-3.5", className)} {...ICON_STROKE}>
      <path d="M11.2 2.4l2.4 2.4L5.6 12.8l-3 .6.6-3z" />
      <path d="M9.6 4l2.4 2.4" />
    </svg>
  );
}

/** Root, spine, and two elbowed children — the session tree navigator (issue #680). */
export function IconSessionTree({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className={cn("size-3.5", className)} {...ICON_STROKE}>
      <circle cx="4" cy="3.2" r="1.7" />
      <circle cx="12" cy="7.6" r="1.7" />
      <circle cx="12" cy="12.8" r="1.7" />
      <path d="M4 4.9v7.9h6.3M4 7.6h6.3" />
    </svg>
  );
}

/** Three linked machines — the Fleet view (issue #899). */
export function IconFleet({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className={cn("size-3.5", className)} {...ICON_STROKE}>
      <rect x="5.5" y="2" width="5" height="3.5" rx="0.8" />
      <rect x="1.5" y="10.5" width="5" height="3.5" rx="0.8" />
      <rect x="9.5" y="10.5" width="5" height="3.5" rx="0.8" />
      <path d="M8 5.5v2.5M4 10.5V8h8v2.5" />
    </svg>
  );
}

/** House outline — returns to the Welcome home screen from the sidebar footer. */
export function IconHome({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className={cn("size-3.5", className)} {...ICON_STROKE}>
      <path d="M2.5 7.5 8 2.5l5.5 5" />
      <path d="M4 6.5V13a.8.8 0 0 0 .8.8h6.4a.8.8 0 0 0 .8-.8V6.5" />
      <path d="M6.5 13.8V9.8h3v4" />
    </svg>
  );
}

/** Box with an arrow leaving it — "open in <app>" (the corner tools card, #1021). */
export function IconOpenIn({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className={cn("size-3.5", className)} {...ICON_STROKE}>
      <path d="M9.5 3H13v3.5M13 3 8 8" />
      <path d="M11 10.5V12a1.5 1.5 0 0 1-1.5 1.5h-6A1.5 1.5 0 0 1 2 12V6a1.5 1.5 0 0 1 1.5-1.5H5" />
    </svg>
  );
}

/** Side panel — the compact nav's inspector button, echoing the rail. */
export function IconInspect({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className={cn("size-3.5", className)} {...ICON_STROKE}>
      <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
      <path d="M10 2.5v11" />
    </svg>
  );
}

/** Stacked shelves — the Artifacts gallery view in the sidebar footer. */
export function IconArtifacts({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className={cn("size-3.5", className)} {...ICON_STROKE}>
      <rect x="2.5" y="2.5" width="11" height="11" rx="1.5" />
      <path d="M2.5 6.2h11M2.5 9.8h11" />
    </svg>
  );
}

/** Six-dot grip — the drag handle for reordering inspector blocks (#1424). */
export function IconGrip({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className={cn("size-3.5", className)}>
      {[5.5, 10.5].map((x) =>
        [3.5, 8, 12.5].map((y) => (
          <circle key={`${x}:${y}`} cx={x} cy={y} r="1.1" fill="currentColor" />
        )),
      )}
    </svg>
  );
}

/** Small server/rack — a remote instance's icon-only chip (#1424). */
export function IconInstance({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className={cn("size-3.5", className)} {...ICON_STROKE}>
      <rect x="2.5" y="2.5" width="11" height="4.5" rx="1" />
      <rect x="2.5" y="9" width="11" height="4.5" rx="1" />
      <path d="M5 4.75h.01M5 11.25h.01" strokeWidth={1.8} />
    </svg>
  );
}

/** Puzzle / storefront grid — the Customizations Store view in the sidebar footer (#1641). */
export function IconCustomizations({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className={cn("size-3.5", className)} {...ICON_STROKE}>
      <rect x="2.25" y="2.25" width="4.75" height="4.75" rx="1" />
      <rect x="9" y="2.25" width="4.75" height="4.75" rx="1" />
      <rect x="2.25" y="9" width="4.75" height="4.75" rx="1" />
      <path d="M11.375 9v4.75M9 11.375h4.75" />
    </svg>
  );
}

/** Three linked chamber nodes — the Council status card triad glyph. */
export function IconCouncil({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className={cn("size-3.5", className)} {...ICON_STROKE}>
      <circle cx="8" cy="3.5" r="1.8" />
      <circle cx="3.5" cy="12" r="1.8" />
      <circle cx="12.5" cy="12" r="1.8" />
      <path d="M7.1 5.1 4.4 10.4M8.9 5.1l2.7 5.3M5.3 12h5.4" />
    </svg>
  );
}
