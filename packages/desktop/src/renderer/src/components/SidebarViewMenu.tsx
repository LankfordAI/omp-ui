import { useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { BackendState } from "@omp-ui/core/types";
import { cn } from "../lib/cn";
import {
  ephemeralProjectFace,
  projectFaceFor,
  type ProjectFace,
} from "../lib/repository-members";
import {
  CHATS_PROJECT_SEED,
  EMPTY_SIDEBAR_FILTERS,
  LOCAL_MACHINE_ID,
  NO_PROJECT_SEED,
  hasActiveFacets,
  hasNonDefaultSidebarView,
  toggleFacetValue,
  type SidebarFilters,
  type SidebarFlagFilter,
  type SidebarGroupBy,
  type SidebarKindFilter,
  type SidebarOpenedFilter,
  type SidebarPrFilter,
  type SidebarSort,
  type SidebarStateFilter,
  type SidebarView,
} from "../lib/sidebar-view";
import { useDismissal } from "../lib/use-dismissal";
import { Button, ChoiceCapsule, IconClose, Label, Panel, Sheet } from "./ui";
import { TONE_BORDER_FULL, TONE_CHIP } from "./ui/tone";
import { ProjectMonogram } from "./ProjectMonogram";

const SORT_OPTIONS: readonly { value: SidebarSort; label: string }[] = [
  { value: "open", label: "Open order" },
  { value: "activity", label: "Last activity" },
  { value: "title", label: "Title A→Z" },
];

const GROUP_OPTIONS: readonly { value: SidebarGroupBy; label: string }[] = [
  { value: "none", label: "None" },
  { value: "project", label: "Project" },
  { value: "machine", label: "Machine" },
  { value: "date", label: "Date opened" },
  { value: "kind", label: "Kind" },
];

const STATE_OPTIONS: readonly { value: SidebarStateFilter; label: string }[] = [
  { value: "needs-you", label: "Needs you" },
  { value: "working", label: "Working" },
  { value: "ready", label: "Ready" },
  { value: "dormant", label: "Dormant" },
];

const KIND_OPTIONS: readonly { value: SidebarKindFilter; label: string }[] = [
  { value: "native", label: "Native" },
  { value: "terminal", label: "Terminal" },
  { value: "chat", label: "Chat" },
];

const FLAG_OPTIONS: readonly { value: SidebarFlagFilter; label: string }[] = [
  { value: "pinned", label: "Pinned" },
  { value: "private", label: "Private" },
  { value: "worktree", label: "Worktree" },
  { value: "fork", label: "Fork" },
  { value: "snoozed", label: "Snoozed" },
];

const PR_OPTIONS: readonly { value: SidebarPrFilter; label: string }[] = [
  { value: "any", label: "Any PR" },
  { value: "open", label: "Open" },
  { value: "draft", label: "Draft" },
  { value: "failing", label: "CI failing" },
  { value: "merged", label: "Merged" },
  { value: "closed", label: "Closed" },
];

const OPENED_OPTIONS: readonly { value: SidebarOpenedFilter; label: string }[] = [
  { value: "any", label: "Any" },
  { value: "today", label: "Today" },
  { value: "7d", label: "Last 7 days" },
  { value: "30d", label: "Last 30 days" },
];

const SORT_LABELS: Record<SidebarSort, string> = {
  open: "Open order",
  activity: "Last activity",
  title: "Title A→Z",
};

const GROUP_LABELS: Record<SidebarGroupBy, string> = {
  none: "None",
  project: "Project",
  machine: "Machine",
  date: "Date opened",
  kind: "Kind",
};

const STATE_LABELS: Record<SidebarStateFilter, string> = {
  "needs-you": "Needs you",
  working: "Working",
  ready: "Ready",
  dormant: "Dormant",
};

const KIND_LABELS: Record<SidebarKindFilter, string> = {
  native: "Native",
  terminal: "Terminal",
  chat: "Chat",
};

const FLAG_LABELS: Record<SidebarFlagFilter, string> = {
  pinned: "Pinned",
  private: "Private",
  worktree: "Worktree",
  fork: "Fork",
  snoozed: "Snoozed",
};

const PR_LABELS: Record<SidebarPrFilter, string> = {
  any: "Any",
  open: "Open",
  draft: "Draft",
  failing: "CI failing",
  merged: "Merged",
  closed: "Closed",
};

const OPENED_LABELS: Record<Exclude<SidebarOpenedFilter, "any">, string> = {
  today: "Today",
  "7d": "Last 7 days",
  "30d": "Last 30 days",
};

interface ProjectOption {
  seed: string;
  label: string;
  project: ProjectFace | null;
}

interface MachineOption {
  id: string;
  label: string;
  reachable: boolean;
}

function collectProjectOptions(state: BackendState | null, selectedSeeds: readonly string[]): ProjectOption[] {
  const bySeed = new Map<string, ProjectOption>();
  let hasChats = false;
  let hasProjectless = false;
  if (state !== null) {
    for (const group of state.projects) {
      const face = projectFaceFor(state, null, group.project);
      if (!bySeed.has(face.seed)) bySeed.set(face.seed, { seed: face.seed, label: face.name, project: face });
    }
    if (state.chats.length > 0) hasChats = true;
    for (const s of state.ephemeralSessions ?? []) {
      if (s.ephemeralWorkspace) {
        const face = ephemeralProjectFace(state, null, s.ephemeralWorkspace);
        if (!bySeed.has(face.seed)) bySeed.set(face.seed, { seed: face.seed, label: face.name, project: face });
      } else if (s.chat !== true) {
        hasProjectless = true;
      }
    }
    for (const inst of state.remoteInstances) {
      if (inst.status === "self") continue;
      for (const group of inst.projects) {
        const face = projectFaceFor(state, inst.id, group.project);
        if (!bySeed.has(face.seed)) bySeed.set(face.seed, { seed: face.seed, label: face.name, project: face });
      }
      for (const s of inst.ephemeralSessions ?? []) {
        if (s.ephemeralWorkspace) {
          const face = ephemeralProjectFace(state, inst.id, s.ephemeralWorkspace);
          if (!bySeed.has(face.seed)) bySeed.set(face.seed, { seed: face.seed, label: face.name, project: face });
        } else if (s.chat !== true) {
          hasProjectless = true;
        }
      }
    }
  }
  const options = [...bySeed.values()].sort((a, b) =>
    a.label.localeCompare(b.label, undefined, { sensitivity: "base" }),
  );
  if (hasProjectless || selectedSeeds.includes(NO_PROJECT_SEED)) {
    options.push({ seed: NO_PROJECT_SEED, label: "No project", project: null });
  }
  if (hasChats || selectedSeeds.includes(CHATS_PROJECT_SEED)) {
    options.push({ seed: CHATS_PROJECT_SEED, label: "Chats", project: null });
  }
  for (const seed of selectedSeeds) {
    if (seed === CHATS_PROJECT_SEED || seed === NO_PROJECT_SEED || bySeed.has(seed)) continue;
    const fallback = seed.startsWith("repo:") ? seed.slice(5) : seed;
    options.push({ seed, label: fallback, project: null });
  }
  return options;
}

function collectMachineOptions(state: BackendState | null, selectedIds: readonly string[]): MachineOption[] {
  const byId = new Map<string, MachineOption>();
  byId.set(LOCAL_MACHINE_ID, { id: LOCAL_MACHINE_ID, label: "This computer", reachable: true });
  const remotes: MachineOption[] = [];
  if (state !== null) {
    for (const inst of state.remoteInstances) {
      if (inst.status === "self") continue;
      const opt: MachineOption = {
        id: inst.id,
        label: inst.nickname || inst.id,
        reachable: inst.status === "joined",
      };
      byId.set(inst.id, opt);
      remotes.push(opt);
    }
  }
  remotes.sort((a, b) => {
    if (a.reachable !== b.reachable) return a.reachable ? -1 : 1;
    return a.label.localeCompare(b.label, undefined, { sensitivity: "base" });
  });
  const options: MachineOption[] = [byId.get(LOCAL_MACHINE_ID)!, ...remotes];
  for (const id of selectedIds) {
    if (!byId.has(id)) options.push({ id, label: id, reachable: false });
  }
  return options;
}

function FilterPill({
  selected,
  onClick,
  children,
  className,
}: {
  selected: boolean;
  onClick: () => void;
  children: ReactNode;
  className?: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onClick}
      className={cn(
        "inline-flex min-h-6 max-w-full items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-medium transition-colors duration-150",
        selected
          ? cn(TONE_CHIP.iris, TONE_BORDER_FULL.iris)
          : "border-line bg-transparent text-ink-mid hover:border-line-strong hover:text-ink",
        className,
      )}
    >
      {children}
    </button>
  );
}

function FacetSection({
  title,
  caption,
  children,
}: {
  title: string;
  caption?: string;
  children: ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <Label>{title}</Label>
        {caption !== undefined && <span className="text-[0.6875rem] text-ink-faint">{caption}</span>}
      </div>
      <div className="flex flex-wrap gap-1">{children}</div>
    </div>
  );
}

function SidebarViewControlsBody({
  state,
  view,
  hasInstances,
  onSortChange,
  onGroupByChange,
  onFiltersChange,
  onResetAll,
  showHeader,
}: {
  state: BackendState | null;
  view: SidebarView;
  hasInstances: boolean;
  onSortChange: (sort: SidebarSort) => void;
  onGroupByChange: (groupBy: SidebarGroupBy) => void;
  onFiltersChange: (next: SidebarFilters) => void;
  onResetAll: () => void;
  showHeader: boolean;
}) {
  const filters = view.filters;
  const nonDefault = hasNonDefaultSidebarView(view);
  const projectOptions = useMemo(
    () => collectProjectOptions(state, filters.project),
    [state, filters.project],
  );
  const showMachine = hasInstances || filters.machine.length > 0;
  const machineOptions = useMemo(
    () => (showMachine ? collectMachineOptions(state, filters.machine) : []),
    [showMachine, state, filters.machine],
  );

  return (
    <div className="space-y-3.5 p-3">
      {showHeader && (
        <div className="flex items-center justify-between gap-2 border-b border-line pb-2">
          <span className="text-xs font-semibold text-ink">Sidebar view</span>
          {nonDefault && (
            <Button size="xs" variant="ghost" onClick={onResetAll}>
              Reset
            </Button>
          )}
        </div>
      )}

      {!showHeader && nonDefault && (
        <div className="flex justify-end">
          <Button size="xs" variant="ghost" onClick={onResetAll}>
            Reset
          </Button>
        </div>
      )}

      {/* Sort */}
      <div className="space-y-1.5">
        <div className="flex items-baseline justify-between gap-2">
          <Label>Sort</Label>
          <span className="text-[0.6875rem] text-ink-faint">Pinned keeps pin order</span>
        </div>
        <ChoiceCapsule
          label="Sort sessions"
          value={view.sort}
          options={SORT_OPTIONS}
          onChange={onSortChange}
          className="w-full"
          optionClassName="flex-1 whitespace-nowrap"
        />
      </div>

      {/* Group by */}
      <FacetSection title="Group by">
        {GROUP_OPTIONS.map((opt) => (
          <FilterPill
            key={opt.value}
            selected={view.groupBy === opt.value}
            onClick={() => onGroupByChange(opt.value)}
          >
            {opt.label}
          </FilterPill>
        ))}
      </FacetSection>

      <div className="border-t border-line pt-3 space-y-3">
        <FacetSection title="State">
          {STATE_OPTIONS.map((opt) => (
            <FilterPill
              key={opt.value}
              selected={filters.state.includes(opt.value)}
              onClick={() =>
                onFiltersChange({ ...filters, state: toggleFacetValue(filters.state, opt.value) })
              }
            >
              {opt.label}
            </FilterPill>
          ))}
        </FacetSection>

        <FacetSection title="Kind">
          {KIND_OPTIONS.map((opt) => (
            <FilterPill
              key={opt.value}
              selected={filters.kind.includes(opt.value)}
              onClick={() =>
                onFiltersChange({ ...filters, kind: toggleFacetValue(filters.kind, opt.value) })
              }
            >
              {opt.label}
            </FilterPill>
          ))}
        </FacetSection>

        {projectOptions.length > 0 && (
          <FacetSection title="Project">
            {projectOptions.map((opt) => (
              <FilterPill
                key={opt.seed}
                selected={filters.project.includes(opt.seed)}
                onClick={() =>
                  onFiltersChange({ ...filters, project: toggleFacetValue(filters.project, opt.seed) })
                }
              >
                {opt.project !== null && (
                  <ProjectMonogram
                    seed={opt.project.seed}
                    name={opt.project.name}
                    icon={opt.project.icon}
                    className="size-3.5 rounded-sm text-[0.45rem]"
                  />
                )}
                <span className="truncate">{opt.label}</span>
              </FilterPill>
            ))}
          </FacetSection>
        )}

        {showMachine && (
          <FacetSection title="Machine">
            {machineOptions.map((opt) => (
              <FilterPill
                key={opt.id}
                selected={filters.machine.includes(opt.id)}
                onClick={() =>
                  onFiltersChange({ ...filters, machine: toggleFacetValue(filters.machine, opt.id) })
                }
                className={!opt.reachable ? "opacity-70" : undefined}
              >
                <span className="truncate">{opt.label}</span>
              </FilterPill>
            ))}
          </FacetSection>
        )}

        <FacetSection title="Flags" caption="Match all selected">
          {FLAG_OPTIONS.map((opt) => (
            <FilterPill
              key={opt.value}
              selected={filters.flags.includes(opt.value)}
              onClick={() =>
                onFiltersChange({ ...filters, flags: toggleFacetValue(filters.flags, opt.value) })
              }
            >
              {opt.label}
            </FilterPill>
          ))}
        </FacetSection>

        <FacetSection title="Linked PR">
          {PR_OPTIONS.map((opt) => (
            <FilterPill
              key={opt.value}
              selected={filters.pr.includes(opt.value)}
              onClick={() =>
                onFiltersChange({ ...filters, pr: toggleFacetValue(filters.pr, opt.value) })
              }
            >
              {opt.label}
            </FilterPill>
          ))}
        </FacetSection>

        <FacetSection title="Opened">
          {OPENED_OPTIONS.map((opt) => (
            <FilterPill
              key={opt.value}
              selected={filters.opened === opt.value}
              onClick={() => onFiltersChange({ ...filters, opened: opt.value })}
            >
              {opt.label}
            </FilterPill>
          ))}
        </FacetSection>
      </div>
    </div>
  );
}

/**
 * Portaled popover on desktop, bottom Sheet in compact shell (#1807).
 * Positioned beneath `triggerRef` and clamped inside the viewport.
 */
export function SidebarViewPopover({
  open,
  compact,
  triggerRef,
  state,
  view,
  hasInstances,
  onSortChange,
  onGroupByChange,
  onFiltersChange,
  onResetAll,
  onClose,
}: {
  open: boolean;
  compact: boolean;
  triggerRef: RefObject<HTMLButtonElement | null>;
  state: BackendState | null;
  view: SidebarView;
  hasInstances: boolean;
  onSortChange: (sort: SidebarSort) => void;
  onGroupByChange: (groupBy: SidebarGroupBy) => void;
  onFiltersChange: (next: SidebarFilters) => void;
  onResetAll: () => void;
  onClose: () => void;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [coords, setCoords] = useState<{ top: number; left: number }>({ top: 48, left: 8 });

  useDismissal({
    open: open && !compact,
    refs: [triggerRef, panelRef],
    onClose,
    onEscape: onClose,
    restoreFocus: () => {
      triggerRef.current?.focus();
    },
  });

  useLayoutEffect(() => {
    if (!open || compact) return;
    const updatePosition = (): void => {
      const trigger = triggerRef.current;
      if (trigger === null) return;
      const rect = trigger.getBoundingClientRect();
      const vw = window.innerWidth || 1024;
      const panelWidth = Math.min(320, Math.max(200, vw - 16));
      const desiredLeft = rect.right - panelWidth;
      const left = Math.max(8, Math.min(desiredLeft, vw - panelWidth - 8));
      const top = Math.max(8, rect.bottom + 6);
      setCoords({ top, left });
    };
    updatePosition();
    window.addEventListener("resize", updatePosition);
    return () => window.removeEventListener("resize", updatePosition);
  }, [open, compact, triggerRef]);

  if (!open) return null;

  if (compact) {
    return (
      <Sheet
        open
        placement="bottom"
        label="Sidebar view"
        onClose={onClose}
        restoreFocusTo={() => triggerRef.current}
      >
        <SidebarViewControlsBody
          state={state}
          view={view}
          hasInstances={hasInstances}
          onSortChange={onSortChange}
          onGroupByChange={onGroupByChange}
          onFiltersChange={onFiltersChange}
          onResetAll={onResetAll}
          showHeader={false}
        />
      </Sheet>
    );
  }

  return createPortal(
    <div
      ref={panelRef}
      role="dialog"
      aria-label="Sidebar view"
      style={{ top: coords.top, left: coords.left }}
      className="fixed z-50 w-[min(20rem,calc(100vw-16px))]"
    >
      <Panel className="edge-lit animate-pop-down max-h-[min(34rem,calc(100vh-5rem))] overflow-y-auto shadow-lg">
        <SidebarViewControlsBody
          state={state}
          view={view}
          hasInstances={hasInstances}
          onSortChange={onSortChange}
          onGroupByChange={onGroupByChange}
          onFiltersChange={onFiltersChange}
          onResetAll={onResetAll}
          showHeader
        />
      </Panel>
    </div>,
    document.body,
  );
}

interface ActiveChip {
  key: string;
  label: string;
  onRemove: () => void;
}

/** Active facet chip strip rendered inside the sidebar header only when facets are active. */
export function SidebarFilterChips({
  state,
  filters,
  onChange,
}: {
  state: BackendState | null;
  filters: SidebarFilters;
  onChange: (next: SidebarFilters) => void;
}) {
  const chips = useMemo<ActiveChip[]>(() => {
    if (!hasActiveFacets(filters)) return [];
    const out: ActiveChip[] = [];

    const projectLabelBySeed = new Map<string, string>();
    if (filters.project.length > 0) {
      for (const opt of collectProjectOptions(state, filters.project)) {
        projectLabelBySeed.set(opt.seed, opt.label);
      }
    }
    const machineLabelById = new Map<string, string>();
    if (filters.machine.length > 0) {
      for (const opt of collectMachineOptions(state, filters.machine)) {
        machineLabelById.set(opt.id, opt.label);
      }
    }

    for (const v of filters.state) {
      out.push({
        key: `state:${v}`,
        label: `State: ${STATE_LABELS[v]}`,
        onRemove: () => onChange({ ...filters, state: filters.state.filter((x) => x !== v) }),
      });
    }
    for (const v of filters.kind) {
      out.push({
        key: `kind:${v}`,
        label: `Kind: ${KIND_LABELS[v]}`,
        onRemove: () => onChange({ ...filters, kind: filters.kind.filter((x) => x !== v) }),
      });
    }
    for (const v of filters.project) {
      out.push({
        key: `project:${v}`,
        label: `Project: ${projectLabelBySeed.get(v) ?? v}`,
        onRemove: () => onChange({ ...filters, project: filters.project.filter((x) => x !== v) }),
      });
    }
    for (const v of filters.machine) {
      out.push({
        key: `machine:${v}`,
        label: `Machine: ${machineLabelById.get(v) ?? v}`,
        onRemove: () => onChange({ ...filters, machine: filters.machine.filter((x) => x !== v) }),
      });
    }
    for (const v of filters.flags) {
      out.push({
        key: `flag:${v}`,
        label: `Flag: ${FLAG_LABELS[v]}`,
        onRemove: () => onChange({ ...filters, flags: filters.flags.filter((x) => x !== v) }),
      });
    }
    for (const v of filters.pr) {
      out.push({
        key: `pr:${v}`,
        label: `PR: ${PR_LABELS[v]}`,
        onRemove: () => onChange({ ...filters, pr: filters.pr.filter((x) => x !== v) }),
      });
    }
    if (filters.opened !== "any") {
      out.push({
        key: `opened:${filters.opened}`,
        label: `Opened: ${OPENED_LABELS[filters.opened]}`,
        onRemove: () => onChange({ ...filters, opened: "any" }),
      });
    }
    return out;
  }, [state, filters, onChange]);

  if (chips.length === 0) return null;

  return (
    <div data-sidebar-filter-chips className="mt-2 flex flex-wrap items-center gap-1">
      {chips.map((chip) => (
        <span
          key={chip.key}
          className={cn(
            "inline-flex max-w-full items-center gap-1 rounded border px-1.5 py-0.5 text-[0.6875rem] leading-4",
            TONE_CHIP.iris,
          )}
        >
          <span className="min-w-0 truncate">{chip.label}</span>
          <button
            type="button"
            aria-label={`Remove ${chip.label} filter`}
            onClick={chip.onRemove}
            className="grid size-3.5 shrink-0 place-items-center rounded-sm text-current opacity-75 transition-opacity hover:opacity-100"
          >
            <IconClose className="size-2.5" />
          </button>
        </span>
      ))}
      <button
        type="button"
        onClick={() => onChange(EMPTY_SIDEBAR_FILTERS)}
        className="ml-0.5 px-1 py-0.5 text-[0.6875rem] font-medium text-ink-dim transition-colors hover:text-ink"
      >
        Clear all
      </button>
    </div>
  );
}

/** Compact single-line view summary rendered only when sort or groupBy differs from default. */
export function SidebarViewMetaBar({
  sort,
  groupBy,
  onReset,
}: {
  sort: SidebarSort;
  groupBy: SidebarGroupBy;
  onReset: () => void;
}) {
  if (sort === "open" && groupBy === "none") return null;
  const parts: string[] = [];
  if (sort !== "open") parts.push(`Sort: ${SORT_LABELS[sort]}`);
  if (groupBy !== "none") parts.push(`Group: ${GROUP_LABELS[groupBy]}`);
  return (
    <div
      data-sidebar-view-meta
      className="mt-1.5 flex items-center justify-between gap-2 text-[0.6875rem] text-ink-dim"
    >
      <span className="min-w-0 truncate">{parts.join(" · ")}</span>
      <button
        type="button"
        aria-label="Reset sort and grouping"
        onClick={onReset}
        className="shrink-0 font-medium text-ink-dim transition-colors hover:text-ink"
      >
        Reset
      </button>
    </div>
  );
}
