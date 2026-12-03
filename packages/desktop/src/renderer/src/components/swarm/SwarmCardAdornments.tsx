import type { BackendState, SessionSummary, SessionSwarmMembership } from "@omp-ui/core/types";
import { cn } from "../../lib/cn";
import { findSwarmSummary } from "../../lib/sidebar-sessions";

interface HexCell {
  cx: number;
  cy: number;
  opacity: number;
  points: string;
}

const HEX_ANGLES_RAD = [-90, -30, 30, 90, 150, 210].map((deg) => (deg * Math.PI) / 180);

function hexPoints(cx: number, cy: number, r = 6.8): string {
  return HEX_ANGLES_RAD.map((a) => `${(cx + r * Math.cos(a)).toFixed(2)},${(cy + r * Math.sin(a)).toFixed(2)}`).join(" ");
}

const HEX_CELLS: readonly HexCell[] = [
  // Row 0 (cy = 9)
  { cx: 88, cy: 9, opacity: 1.0 },
  { cx: 74.62, cy: 9, opacity: 0.65 },
  { cx: 61.24, cy: 9, opacity: 0.27 },
  // Row 1 (cy = 20.70, half-step left)
  { cx: 81.31, cy: 20.7, opacity: 0.78 },
  { cx: 67.93, cy: 20.7, opacity: 0.39 },
  // Row 2 (cy = 32.40)
  { cx: 88, cy: 32.4, opacity: 0.54 },
  { cx: 74.62, cy: 32.4, opacity: 0.24 },
].map((cell) => ({ ...cell, points: hexPoints(cell.cx, cell.cy) }));

/**
 * Returns every non-coordinator session belonging to `swarmId` across local
 * projects and non-`self` remote instances, sorted by handle.
 */
export function swarmMembersFor(state: BackendState | null, swarmId: string): SessionSummary[] {
  if (state === null) return [];
  const out: SessionSummary[] = [];
  for (const group of state.projects) {
    for (const s of group.sessions) {
      if (s.swarm?.swarmId === swarmId && s.swarm.role !== "coordinator") out.push(s);
    }
  }
  for (const instance of state.remoteInstances) {
    if (instance.status === "self") continue;
    for (const group of instance.projects) {
      for (const s of group.sessions) {
        if (s.swarm?.swarmId === swarmId && s.swarm.role !== "coordinator") out.push(s);
      }
    }
  }
  return out.sort((a, b) => (a.swarm?.handle ?? "").localeCompare(b.swarm?.handle ?? ""));
}

/**
 * Counts non-coordinator workers for `swarmId`. Closed swarms return 0 so the
 * coordinator pill reads `swarm` rather than `swarm · 0`.
 */
export function countSwarmWorkers(state: BackendState | null, swarmId: string): number {
  const sw = findSwarmSummary(state, swarmId);
  if (sw?.status === "closed") return 0;
  const workers = swarmMembersFor(state, swarmId).length;
  if (workers > 0) return workers;
  if (sw !== undefined) {
    return Math.max(0, sw.activeCount + sw.waitingCount + sw.pausedCount - 1);
  }
  return 0;
}

/**
 * Top-right honeycomb cluster watermark for swarm session cards (issue #1543).
 */
export function SwarmHexCluster({ slim = false, className }: { slim?: boolean; className?: string }) {
  const height = slim ? 32 : 44;
  const cells = slim ? HEX_CELLS.slice(0, 5) : HEX_CELLS;
  return (
    <span
      aria-hidden="true"
      data-swarm-hex-cluster
      className={cn("pointer-events-none absolute inset-0 overflow-hidden rounded-md", slim && "opacity-65", className)}
    >
      <svg
        width="98"
        height={height}
        viewBox={`0 0 98 ${height}`}
        className="absolute -top-0.5 -right-0.5 transition-transform duration-150 group-hover/row:scale-[1.03] group-hover/card:scale-[1.03] motion-reduce:transform-none"
      >
        {cells.map((cell, i) => (
          <polygon
            key={i}
            points={cell.points}
            fill="var(--swarm-hex-fill)"
            stroke="var(--swarm-hex-stroke)"
            strokeWidth="0.9"
            opacity={cell.opacity}
          />
        ))}
      </svg>
    </span>
  );
}

/**
 * Compact amber pill identifying a swarm coordinator (with live worker count)
 * or a swarm member (with `@handle`).
 */
export function SwarmPill({
  membership,
  memberCount,
}: {
  membership: SessionSwarmMembership;
  memberCount: number | null;
}) {
  const isCoordinator = membership.role === "coordinator";
  const text = isCoordinator
    ? memberCount !== null && memberCount > 0
      ? `swarm · ${memberCount}`
      : "swarm"
    : membership.handle
      ? `swarm · @${membership.handle}`
      : "swarm";
  const title = isCoordinator
    ? memberCount !== null && memberCount > 0
      ? `Swarm coordinator (${memberCount} member${memberCount === 1 ? "" : "s"})`
      : "Swarm coordinator"
    : membership.handle
      ? `Swarm ${membership.role} (@${membership.handle})`
      : `Swarm ${membership.role}`;
  return (
    <span
      data-swarm-pill
      title={title}
      className="inline-flex shrink-0 items-center rounded-full border border-[var(--swarm-honey-border)] bg-[var(--swarm-honey-wash)] px-1.5 py-px text-[10px] font-semibold leading-snug text-[var(--swarm-honey-text)] tabular-nums"
    >
      {text}
    </span>
  );
}

/**
 * Polarity-safe miniature bee glyph with optional dotted flight trail.
 * Uses fixed literal colours so stripes never invert on light themes.
 */
export function SwarmBeeTrail({
  compact = false,
  muted = false,
  hideOnHover = true,
  className,
}: {
  compact?: boolean;
  muted?: boolean;
  hideOnHover?: boolean;
  className?: string;
}) {
  const size = compact ? 13 : 15;
  return (
    <span
      aria-hidden="true"
      data-swarm-bee
      className={cn(
        "pointer-events-none inline-flex shrink-0 items-center gap-0.5 self-center transition-[opacity,transform] duration-150",
        muted && "opacity-65",
        hideOnHover &&
          "group-hover/row:translate-x-1 group-hover/row:opacity-0 group-focus-within/row:translate-x-1 group-focus-within/row:opacity-0 motion-reduce:translate-x-0",
        className,
      )}
    >
      {!compact && (
        <svg width="16" height="10" viewBox="0 0 16 10" fill="none" className="shrink-0">
          <path
            d="M1 7.5 C 4.5 9.5, 7 2, 11 4.5 C 12.8 5.6, 14 5.2, 15 4.2"
            stroke="var(--swarm-honey-stroke)"
            strokeOpacity="0.7"
            strokeWidth="1.15"
            strokeDasharray="1.8 2.2"
            strokeLinecap="round"
          />
        </svg>
      )}
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className="shrink-0">
        {/* Back wing */}
        <ellipse
          cx="7.1"
          cy="5.1"
          rx="2.3"
          ry="3.1"
          transform="rotate(-24 7.1 5.1)"
          fill="#ffffff"
          fillOpacity="0.62"
          stroke="#6f7c8c"
          strokeWidth="0.7"
        />
        {/* Front wing */}
        <ellipse
          cx="9.5"
          cy="4.7"
          rx="2.4"
          ry="3.2"
          transform="rotate(14 9.5 4.7)"
          fill="#ffffff"
          fillOpacity="0.72"
          stroke="#6f7c8c"
          strokeWidth="0.7"
        />
        {/* Stinger */}
        <path d="M2.2 9.4 L3.7 8.9 L3.7 9.9 Z" fill="#2c2113" />
        {/* Body */}
        <ellipse
          cx="8.4"
          cy="9.4"
          rx="4.9"
          ry="3.4"
          fill="#f5b82e"
          stroke="#8a5406"
          strokeWidth="0.9"
        />
        {/* Stripes */}
        <path d="M6.4 6.45 C 5.9 8.2, 5.9 10.6, 6.4 12.35" stroke="#2c2113" strokeWidth="1.25" strokeLinecap="round" />
        <path d="M8.8 6.15 C 8.3 8.2, 8.3 10.6, 8.8 12.65" stroke="#2c2113" strokeWidth="1.25" strokeLinecap="round" />
        {/* Eye */}
        <circle cx="11.3" cy="8.7" r="0.75" fill="#2c2113" />
      </svg>
    </span>
  );
}
