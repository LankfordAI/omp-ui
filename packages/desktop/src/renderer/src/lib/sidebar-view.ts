import { useSyncExternalStore } from "react";

/**
 * Sidebar view controls (#1807, ADR-0110): structured filters, opt-in sort,
 * and derived group-by. View preferences (`sort`, `groupBy`, and collapsed
 * group exceptions) live in per-window localStorage outside `DesktopViewStateV1`
 * (the `sidebar-section-open.ts` and `sidebar-row-layout.ts` reasoning), while
 * `query` and active `filters` stay window-session-local so reopening the app
 * never hides sessions behind a forgotten filter.
 */

export type SidebarSort = "open" | "activity" | "title";
export type SidebarGroupBy = "none" | "project" | "machine" | "date" | "kind";
export type SidebarStateFilter = "needs-you" | "working" | "ready" | "dormant";
export type SidebarKindFilter = "native" | "terminal" | "chat";
export type SidebarFlagFilter = "pinned" | "private" | "worktree" | "fork" | "snoozed";
export type SidebarPrFilter = "any" | "open" | "draft" | "failing" | "merged" | "closed";
export type SidebarOpenedFilter = "any" | "today" | "7d" | "30d";

/** Project sentinel used by the Project facet and Group-by Project for Chats. */
export const CHATS_PROJECT_SEED = "__chats__";
/** Fallback project sentinel for non-chat sessions that have no project face. */
export const NO_PROJECT_SEED = "__no_project__";
/** Machine id used by the Machine facet and Group-by Machine for this computer. */
export const LOCAL_MACHINE_ID = "local";

export interface SidebarFilters {
  state: readonly SidebarStateFilter[];
  kind: readonly SidebarKindFilter[];
  /** ProjectFace.seed values, plus "__chats__" for Chats. */
  project: readonly string[];
  /** "local" for this computer, or remoteInstance.id. */
  machine: readonly string[];
  flags: readonly SidebarFlagFilter[];
  pr: readonly SidebarPrFilter[];
  opened: SidebarOpenedFilter;
}

export interface SidebarView {
  query: string;
  sort: SidebarSort;
  groupBy: SidebarGroupBy;
  filters: SidebarFilters;
}

export interface SidebarViewPrefs {
  sort: SidebarSort;
  groupBy: SidebarGroupBy;
}

export const EMPTY_SIDEBAR_FILTERS: SidebarFilters = {
  state: [],
  kind: [],
  project: [],
  machine: [],
  flags: [],
  pr: [],
  opened: "any",
};

export const DEFAULT_SIDEBAR_VIEW_PREFS: SidebarViewPrefs = {
  sort: "open",
  groupBy: "none",
};

export const DEFAULT_SIDEBAR_VIEW: SidebarView = {
  query: "",
  sort: "open",
  groupBy: "none",
  filters: EMPTY_SIDEBAR_FILTERS,
};

const VALID_SORTS: readonly SidebarSort[] = ["open", "activity", "title"];
const VALID_GROUP_BYS: readonly SidebarGroupBy[] = ["none", "project", "machine", "date", "kind"];

export const SIDEBAR_VIEW_STORAGE_KEY = "omp-ui.sidebarView.v1";
export const SIDEBAR_GROUP_COLLAPSED_STORAGE_KEY = "omp-ui.sidebarGroupCollapsed.v1";
export const SIDEBAR_GROUP_COLLAPSED_MAX = 200;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/* ----------------------------------------------------- persisted view prefs */

export function parseSidebarViewPrefs(raw: string | null): SidebarViewPrefs {
  if (raw === null) return DEFAULT_SIDEBAR_VIEW_PREFS;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return DEFAULT_SIDEBAR_VIEW_PREFS;
  }
  if (!isPlainObject(parsed)) return DEFAULT_SIDEBAR_VIEW_PREFS;
  const sort: SidebarSort =
    typeof parsed.sort === "string" && VALID_SORTS.includes(parsed.sort as SidebarSort)
      ? (parsed.sort as SidebarSort)
      : DEFAULT_SIDEBAR_VIEW_PREFS.sort;
  const groupBy: SidebarGroupBy =
    typeof parsed.groupBy === "string" && VALID_GROUP_BYS.includes(parsed.groupBy as SidebarGroupBy)
      ? (parsed.groupBy as SidebarGroupBy)
      : DEFAULT_SIDEBAR_VIEW_PREFS.groupBy;
  if (sort === DEFAULT_SIDEBAR_VIEW_PREFS.sort && groupBy === DEFAULT_SIDEBAR_VIEW_PREFS.groupBy) {
    return DEFAULT_SIDEBAR_VIEW_PREFS;
  }
  return { sort, groupBy };
}

function loadPrefs(): SidebarViewPrefs {
  try {
    return parseSidebarViewPrefs(window.localStorage.getItem(SIDEBAR_VIEW_STORAGE_KEY));
  } catch {
    return DEFAULT_SIDEBAR_VIEW_PREFS;
  }
}

let prefs: SidebarViewPrefs = loadPrefs();
const prefListeners = new Set<() => void>();

function emitPrefs(): void {
  for (const cb of prefListeners) cb();
}

function subscribePrefs(cb: () => void): () => void {
  prefListeners.add(cb);
  return () => prefListeners.delete(cb);
}

function writePrefs(next: SidebarViewPrefs): void {
  if (next.sort === prefs.sort && next.groupBy === prefs.groupBy) return;
  prefs = next;
  try {
    const sparse: Partial<SidebarViewPrefs> = {};
    if (next.sort !== DEFAULT_SIDEBAR_VIEW_PREFS.sort) sparse.sort = next.sort;
    if (next.groupBy !== DEFAULT_SIDEBAR_VIEW_PREFS.groupBy) sparse.groupBy = next.groupBy;
    if (Object.keys(sparse).length === 0) {
      window.localStorage.removeItem(SIDEBAR_VIEW_STORAGE_KEY);
    } else {
      window.localStorage.setItem(SIDEBAR_VIEW_STORAGE_KEY, JSON.stringify(sparse));
    }
  } catch {
    // Persisting is best-effort; the in-memory value still applies.
  }
  emitPrefs();
}

export function useSidebarViewPrefs(): SidebarViewPrefs {
  return useSyncExternalStore(subscribePrefs, () => prefs);
}

export function setSidebarSort(sort: SidebarSort): void {
  writePrefs({ sort, groupBy: prefs.groupBy });
}

export function setSidebarGroupBy(groupBy: SidebarGroupBy): void {
  writePrefs({ sort: prefs.sort, groupBy });
}

export function resetSidebarViewPrefs(): void {
  prefs = DEFAULT_SIDEBAR_VIEW_PREFS;
  try {
    window.localStorage.removeItem(SIDEBAR_VIEW_STORAGE_KEY);
  } catch {
    // Best-effort.
  }
  emitPrefs();
}

/* ------------------------------------------------- persisted group collapse */

export function parseSidebarCollapsedGroups(raw: string | null): string[] {
  if (raw === null) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of parsed) {
    if (typeof item !== "string" || item.length === 0 || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out.length > SIDEBAR_GROUP_COLLAPSED_MAX
    ? out.slice(out.length - SIDEBAR_GROUP_COLLAPSED_MAX)
    : out;
}

function loadCollapsedGroups(): string[] {
  try {
    return parseSidebarCollapsedGroups(window.localStorage.getItem(SIDEBAR_GROUP_COLLAPSED_STORAGE_KEY));
  } catch {
    return [];
  }
}

let collapsedOrder: string[] = loadCollapsedGroups();
let collapsedSet: ReadonlySet<string> = new Set(collapsedOrder);
const collapseListeners = new Set<() => void>();

function emitCollapse(): void {
  for (const cb of collapseListeners) cb();
}

function subscribeCollapse(cb: () => void): () => void {
  collapseListeners.add(cb);
  return () => collapseListeners.delete(cb);
}

function commitCollapsed(nextOrder: string[]): void {
  collapsedOrder =
    nextOrder.length > SIDEBAR_GROUP_COLLAPSED_MAX
      ? nextOrder.slice(nextOrder.length - SIDEBAR_GROUP_COLLAPSED_MAX)
      : nextOrder;
  collapsedSet = new Set(collapsedOrder);
  try {
    if (collapsedOrder.length === 0) {
      window.localStorage.removeItem(SIDEBAR_GROUP_COLLAPSED_STORAGE_KEY);
    } else {
      window.localStorage.setItem(SIDEBAR_GROUP_COLLAPSED_STORAGE_KEY, JSON.stringify(collapsedOrder));
    }
  } catch {
    // Best-effort.
  }
  emitCollapse();
}

export function useSidebarCollapsedGroups(): ReadonlySet<string> {
  return useSyncExternalStore(subscribeCollapse, () => collapsedSet);
}

export function toggleSidebarGroupCollapsed(key: string): void {
  if (!key) return;
  const idx = collapsedOrder.indexOf(key);
  if (idx >= 0) {
    commitCollapsed([...collapsedOrder.slice(0, idx), ...collapsedOrder.slice(idx + 1)]);
  } else {
    commitCollapsed([...collapsedOrder, key]);
  }
}

export function resetSidebarCollapsedGroups(): void {
  commitCollapsed([]);
}

/* ------------------------------------------------------------------ helpers */

export function hasActiveFacets(filters: SidebarFilters): boolean {
  return (
    filters.state.length > 0 ||
    filters.kind.length > 0 ||
    filters.project.length > 0 ||
    filters.machine.length > 0 ||
    filters.flags.length > 0 ||
    filters.pr.length > 0 ||
    filters.opened !== "any"
  );
}

export function isSidebarFiltered(view: SidebarView): boolean {
  return view.query.trim().length > 0 || hasActiveFacets(view.filters);
}

export function hasNonDefaultSidebarView(view: SidebarView): boolean {
  return view.sort !== "open" || view.groupBy !== "none" || hasActiveFacets(view.filters);
}

export function sidebarViewSignature(view: SidebarView): string {
  const f = view.filters;
  const sorted = (arr: readonly string[]): string =>
    arr.length === 0 ? "" : [...arr].sort().join("\u0001");
  return [
    view.query.trim().toLowerCase(),
    view.sort,
    view.groupBy,
    sorted(f.state),
    sorted(f.kind),
    sorted(f.project),
    sorted(f.machine),
    sorted(f.flags),
    sorted(f.pr),
    f.opened,
  ].join("\u0000");
}

export function localDayKey(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function toggleFacetValue<T extends string>(list: readonly T[], value: T): T[] {
  return list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
}
