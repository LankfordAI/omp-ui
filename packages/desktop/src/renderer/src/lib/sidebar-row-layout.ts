import { useSyncExternalStore } from "react";

/**
 * Sidebar session row layout (#1424): which lane each metadata chip rides,
 * how the branch/instance chips display, and the row-height preset. A view
 * preference, not session state, so it lives outside the store and outside
 * the version-gated DesktopViewStateV1 snapshot — its own localStorage key,
 * so a schema bump never resets it (the sidebar-section-open reasoning).
 *
 * The stored blob is sparse: only entries that differ from
 * {@link DEFAULT_ROW_LAYOUT} are written, so Reset = delete one key, and a
 * new chip added later gets its default lane on every old saved blob.
 */

export type RowLane = "top" | "middle" | "bottom" | "hidden";
export type ChipDisplay = "label" | "icon";
export type RowHeight = "comfortable" | "compact";

export type RowChipId =
  | "state" | "exit" | "time" | "project" | "branch"
  | "instance" | "model" | "thinking" | "pr" | "fork" | "dispatch";

export interface SidebarRowLayout {
  /** Full record: every chip has a lane, so new chips default safely. */
  lanes: Record<RowChipId, RowLane>;
  /** Icon-vs-label display for the two chips that support it. */
  display: { branch: ChipDisplay; instance: ChipDisplay };
  height: RowHeight;
  /** Extra gap above a lane's slot on tiles; slim rows render none. */
  spacers: { top: boolean; middle: boolean; bottom: boolean };
}

export const DEFAULT_ROW_LAYOUT: SidebarRowLayout = {
  lanes: {
    state: "top", exit: "bottom", time: "top", project: "top",
    branch: "hidden", instance: "top", model: "hidden", thinking: "hidden",
    pr: "middle", fork: "bottom", dispatch: "top",
  },
  display: { branch: "label", instance: "label" },
  height: "comfortable",
  spacers: { top: false, middle: false, bottom: false },
};

/** Lanes a chip may occupy; the editor disables the rest, parse drops the rest. */
export const CHIP_LANES: Record<RowChipId, readonly RowLane[]> = {
  project:  ["top", "bottom", "hidden"],
  instance: ["top", "bottom", "hidden"],
  dispatch: ["top", "bottom", "hidden"],
  time:     ["top", "bottom", "hidden"],
  pr:       ["middle", "bottom", "hidden"],
  branch:   ["bottom", "hidden"],
  model:    ["bottom", "hidden"],
  thinking: ["bottom", "hidden"],
  fork:     ["bottom", "hidden"],
  state:    ["top", "bottom", "hidden"],
  exit:     ["bottom", "hidden"],
};

/** `model` and `thinking` exist only on tiles; on slim rows their lane is ignored. */
export const TILE_ONLY_CHIPS: readonly RowChipId[] = ["model", "thinking"];

const CHIP_IDS = Object.keys(DEFAULT_ROW_LAYOUT.lanes) as RowChipId[];
const LANES: readonly RowLane[] = ["top", "middle", "bottom", "hidden"];

const STORAGE_KEY = "omp-ui.sidebarRowLayout.v1";

/** Drag payload MIME for the layout editor's chip drag (plain HTML5 DnD). */
export const ROW_CHIP_MIME = "application/x-omp-ui-row-chip";

export function isRowChipId(value: string): value is RowChipId {
  return Object.prototype.hasOwnProperty.call(DEFAULT_ROW_LAYOUT.lanes, value);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Parse + validate a stored blob: the sparse diff merges over the defaults,
 * and anything unknown or disallowed — ids, lanes outside {@link CHIP_LANES},
 * broken JSON — falls back to that entry's default rather than throwing.
 */
export function parseSidebarRowLayout(raw: string | null): SidebarRowLayout {
  if (raw === null) return DEFAULT_ROW_LAYOUT;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return DEFAULT_ROW_LAYOUT;
  }
  if (!isPlainObject(value)) return DEFAULT_ROW_LAYOUT;

  const lanes: Record<RowChipId, RowLane> = { ...DEFAULT_ROW_LAYOUT.lanes };
  if (isPlainObject(value.lanes)) {
    for (const [id, lane] of Object.entries(value.lanes)) {
      if (!isRowChipId(id)) continue;
      if (typeof lane !== "string" || !LANES.includes(lane as RowLane)) continue;
      if (!CHIP_LANES[id].includes(lane as RowLane)) continue;
      lanes[id] = lane as RowLane;
    }
  }

  const display = { ...DEFAULT_ROW_LAYOUT.display };
  if (isPlainObject(value.display)) {
    for (const key of ["branch", "instance"] as const) {
      const entry = value.display[key];
      if (entry === "label" || entry === "icon") display[key] = entry;
    }
  }

  const height: RowHeight =
    value.height === "compact" || value.height === "comfortable"
      ? value.height
      : DEFAULT_ROW_LAYOUT.height;

  const spacers = { top: false, middle: false, bottom: false };
  if (isPlainObject(value.spacers)) {
    for (const lane of ["top", "middle", "bottom"] as const) {
      if (value.spacers[lane] === true) spacers[lane] = true;
    }
  }

  return { lanes, display, height, spacers };
}

/** The stored shape: only what differs from the defaults, so Reset deletes one key. */
export function sparseSidebarRowLayout(layout: SidebarRowLayout): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const lanes: Record<string, RowLane> = {};
  for (const id of CHIP_IDS) {
    if (layout.lanes[id] !== DEFAULT_ROW_LAYOUT.lanes[id]) lanes[id] = layout.lanes[id];
  }
  if (Object.keys(lanes).length > 0) out.lanes = lanes;
  const display: Record<string, ChipDisplay> = {};
  for (const key of ["branch", "instance"] as const) {
    if (layout.display[key] !== DEFAULT_ROW_LAYOUT.display[key]) display[key] = layout.display[key];
  }
  if (Object.keys(display).length > 0) out.display = display;
  if (layout.height !== DEFAULT_ROW_LAYOUT.height) out.height = layout.height;
  const spacers: Record<string, boolean> = {};
  for (const lane of ["top", "middle", "bottom"] as const) {
    if (layout.spacers[lane] !== DEFAULT_ROW_LAYOUT.spacers[lane]) spacers[lane] = layout.spacers[lane];
  }
  if (Object.keys(spacers).length > 0) out.spacers = spacers;
  return out;
}

function equalsDefault(layout: SidebarRowLayout): boolean {
  return (
    CHIP_IDS.every((id) => layout.lanes[id] === DEFAULT_ROW_LAYOUT.lanes[id]) &&
    layout.display.branch === DEFAULT_ROW_LAYOUT.display.branch &&
    layout.display.instance === DEFAULT_ROW_LAYOUT.display.instance &&
    layout.height === DEFAULT_ROW_LAYOUT.height &&
    layout.spacers.top === DEFAULT_ROW_LAYOUT.spacers.top &&
    layout.spacers.middle === DEFAULT_ROW_LAYOUT.spacers.middle &&
    layout.spacers.bottom === DEFAULT_ROW_LAYOUT.spacers.bottom
  );
}

function load(): SidebarRowLayout {
  try {
    return parseSidebarRowLayout(window.localStorage.getItem(STORAGE_KEY));
  } catch {
    return DEFAULT_ROW_LAYOUT;
  }
}

let layout: SidebarRowLayout = load();
const listeners = new Set<() => void>();

function emit(): void {
  for (const cb of listeners) cb();
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** Current row layout, live across every sidebar instance and the editor preview. */
export function useSidebarRowLayout(): SidebarRowLayout {
  return useSyncExternalStore(subscribe, () => layout);
}

export function setSidebarRowLayout(next: SidebarRowLayout): void {
  layout = next;
  try {
    const sparse = sparseSidebarRowLayout(next);
    if (Object.keys(sparse).length === 0) window.localStorage.removeItem(STORAGE_KEY);
    else window.localStorage.setItem(STORAGE_KEY, JSON.stringify(sparse));
  } catch {
    // Persisting is best-effort; the in-memory value still applies.
  }
  emit();
}

export function resetSidebarRowLayout(): void {
  layout = DEFAULT_ROW_LAYOUT;
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage unavailable: the in-memory reset still applies.
  }
  emit();
}

export function sidebarRowLayoutIsDefault(): boolean {
  return equalsDefault(layout);
}
