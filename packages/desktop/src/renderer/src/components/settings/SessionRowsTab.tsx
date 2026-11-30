import type { SessionSummary } from "@omp-ui/core/types";
import { cn } from "../../lib/cn";
import {
  CHIP_LANES,
  setSidebarRowLayout,
  sidebarRowLayoutIsDefault,
  resetSidebarRowLayout,
  useSidebarRowLayout,
  type RowChipId,
  type RowLane,
} from "../../lib/sidebar-row-layout";
import { SessionRow } from "../SessionRow";
import { Button } from "../ui";
import { Row as SettingRow } from "./rows";

/**
 * The Session rows tab (#1424): arranges each metadata chip's lane (Top /
 * Middle / Bottom / Hidden) against a live preview of sample sessions
 * rendered through the real `SessionRow` at both densities. The lanes are
 * logical — each density maps a lane to a concrete slot, so the defaults
 * reproduce today's rows exactly.
 */

const LANES: readonly RowLane[] = ["top", "middle", "bottom", "hidden"];

const LANE_LABEL: Record<RowLane, string> = {
  top: "Top",
  middle: "Middle",
  bottom: "Bottom",
  hidden: "Hidden",
};

interface ChipInfo {
  id: RowChipId;
  label: string;
  hint: string;
}

const CHIPS: readonly ChipInfo[] = [
  { id: "state", label: "State word", hint: "Working / answer needed / ready — the coloured word" },
  { id: "exit", label: "Exit word", hint: "How the saved transcript's last turn ended" },
  { id: "time", label: "Time", hint: "The session's age" },
  { id: "project", label: "Project", hint: "Project name (or “chat”)" },
  { id: "branch", label: "Branch", hint: "⎇ worktree branch — bottom lane only" },
  { id: "instance", label: "Remote instance", hint: "The machine a remote session lives on" },
  { id: "model", label: "Model", hint: "The session's pinned model — tiles only" },
  { id: "thinking", label: "Thinking", hint: "“low thinking” level word — tiles only" },
  { id: "pr", label: "Pull request", hint: "#n state chip — middle or bottom lane" },
  { id: "fork", label: "Fork chip", hint: "The tile chip strip's fork chip" },
  { id: "dispatch", label: "Dispatch mark", hint: "↳ dispatched / ↳ marker" },
];

/** Three fixed sample sessions — not live sessions; they never touch the
 *  store beyond the layout hook. Shapes mirror the test fixtures. */
function sample(summary: Partial<SessionSummary>): SessionSummary {
  return {
    ...sampleBase,
    ...summary,
  } as SessionSummary;
}

const sampleBase = {
    tabId: "sample",
    sessionId: "session-sample",
    lineageDir: "omp-ui--sample--session-sample",
    projectCwd: "/projects/sample",
    worktree: null,
    planImplementationSource: null,
    experiment: null,
    fleet: null,
    agentMode: "build",
    compactionMethod: null,
    approvalMode: null,
    serviceTier: null,
    model: null,
    thinkingLevel: null,
    advisor: false,
    advisorModel: null,
    subagentModels: null,
    proposedPlans: [],
    autoTitled: false,
    snoozed: false,
    snoozedUntilMs: null,
    reminderAtMs: null,
    pinnedAtMs: null,
    settledAtMs: null,
    heldPrompt: null,
    scheduledPrompt: null,
    routine: null,
    pullRequests: [],
    autoSettleOnMerge: null,
    private: false,
    chat: false,
    askSource: null,
    cachedTitle: "Sample session",
    cachedModified: new Date().toISOString(),
    title: "Sample session",
    status: null,
    live: "live",
    pendingPlan: null,
    planSettle: null,
    streamStalled: false,
};

const SAMPLES: readonly { label: string; density: "tile" | "slim"; session: SessionSummary }[] = [
  {
    label: "Working rpc tile — branch, model, PR",
    density: "tile",
    session: sample({
      tabId: "sample-tile",
      cachedTitle: "Refactor auth middleware",
      title: "Refactor auth middleware",
      worktree: { path: "/repo/.omp-ui/worktrees/omp-auth", branch: "omp/auth", base: "main" },
      model: "anthropic/claude-sonnet-4-5",
      thinkingLevel: "low",
      status: null,
      pullRequests: [{ number: 1424, url: "https://example.invalid/pr/1424", state: "open", checks: "passing" }],
    }),
  },
  {
    label: "Settled slim row — branch, instance",
    density: "slim",
    session: sample({
      tabId: "sample-slim",
      cachedTitle: "Second owned session",
      title: "Second owned session",
      live: "dormant",
      settledAtMs: 1_000,
      worktree: { path: "/repo/.omp-ui/worktrees/omp-fix", branch: "omp/fix", base: "main" },
    }),
  },
  {
    label: "Dispatched tile",
    density: "tile",
    session: sample({
      tabId: "sample-dispatched",
      cachedTitle: "Run the sweep",
      title: "Run the sweep",
      fleet: {
        batchId: "batch-1",
        dispatchId: "dispatch-1",
        dispatchedAt: "2026-11-29T00:00:00.000Z",
        requestedBy: { kind: "agent", instanceId: "self", label: "this app", sourceTabId: "tab-parent" },
      },
    }),
  },
];

const PREVIEW_PROJECT = { name: "Sample Project", seed: "seed-sample", icon: null };

function LaneSegmented({ chip }: { chip: ChipInfo }) {
  const layout = useSidebarRowLayout();
  const allowed = CHIP_LANES[chip.id];
  const current = layout.lanes[chip.id];
  return (
    <span role="group" aria-label={`${chip.label} lane`} className="inline-flex overflow-hidden rounded-md border border-line">
      {LANES.map((lane) => {
        const active = current === lane;
        const enabled = allowed.includes(lane);
        return (
          <button
            key={lane}
            type="button"
            aria-pressed={active}
            disabled={!enabled}
            title={enabled ? undefined : `${chip.label} cannot ride the ${LANE_LABEL[lane]} lane`}
            onClick={() => setSidebarRowLayout({ ...layout, lanes: { ...layout.lanes, [chip.id]: lane } })}
            className={cn(
              "px-2 py-0.5 text-xs transition-colors",
              "border-r border-line last:border-r-0",
              active ? "bg-hover font-semibold text-ink" : "text-ink-mid hover:text-ink",
              "disabled:pointer-events-none disabled:text-ink-faint disabled:line-through",
            )}
          >
            {LANE_LABEL[lane]}
          </button>
        );
      })}
    </span>
  );
}

export function SessionRowsTab() {
  const layout = useSidebarRowLayout();
  const custom = !sidebarRowLayoutIsDefault();
  return (
    <div className="pb-3">
      <div className="grid grid-cols-2 gap-4">
        <div className="min-w-0">
          {SAMPLES.map((entry) => (
            <div key={entry.session.tabId} className="border-t border-line-soft first:border-t-0">
              <SessionRow s={entry.session} project={entry.session.chat ? null : PREVIEW_PROJECT} density={entry.density} />
            </div>
          ))}
        </div>
        <div className="min-w-0 space-y-3">
          {CHIPS.map((chip) => (
            <SettingRow key={chip.id} title={chip.label} hint={chip.hint}>
              <LaneSegmented chip={chip} />
            </SettingRow>
          ))}
        </div>
      </div>

      <div className="mt-4 border-t border-line-soft pt-3">
        <SettingRow
          title="Row height"
          hint="Compact tightens row padding and truncates the quoted plan/question to one line. Comfortable is the default."
        >
          <span role="group" aria-label="Row height" className="inline-flex overflow-hidden rounded-md border border-line">
            {(["comfortable", "compact"] as const).map((height) => (
              <button
                key={height}
                type="button"
                aria-pressed={layout.height === height}
                onClick={() => setSidebarRowLayout({ ...layout, height })}
                className={cn(
                  "border-r border-line px-2 py-0.5 text-xs transition-colors last:border-r-0",
                  layout.height === height ? "bg-hover font-semibold text-ink" : "text-ink-mid hover:text-ink",
                )}
              >
                {height === "comfortable" ? "Comfortable" : "Compact"}
              </button>
            ))}
          </span>
        </SettingRow>

        <SettingRow
          title="Branch and remote instance display"
          hint="Icon renders the glyph alone — the full value stays on hover (desktop) or in a tap-open sheet (mobile)."
        >
          <span className="flex flex-col gap-1.5">
            {(["branch", "instance"] as const).map((chip) => (
              <span key={chip} role="group" aria-label={`${chip} display`} className="inline-flex items-center gap-2">
                <span className="w-28 text-xs text-ink-mid">{chip === "branch" ? "Branch" : "Remote instance"}</span>
                <span className="inline-flex overflow-hidden rounded-md border border-line">
                  {(["label", "icon"] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      aria-pressed={layout.display[chip] === mode}
                      onClick={() => setSidebarRowLayout({ ...layout, display: { ...layout.display, [chip]: mode } })}
                      className={cn(
                        "border-r border-line px-2 py-0.5 text-xs transition-colors last:border-r-0",
                        layout.display[chip] === mode ? "bg-hover font-semibold text-ink" : "text-ink-mid hover:text-ink",
                      )}
                    >
                      {mode === "label" ? "Icon + label" : "Icon"}
                    </button>
                  ))}
                </span>
              </span>
            ))}
          </span>
        </SettingRow>

        <SettingRow
          title="Spacers"
          hint="Adds a small extra gap above a lane's slot on tiles; slim rows have no room for one."
        >
          <span className="flex items-center gap-2">
            {(["top", "bottom"] as const).map((lane) => (
              <button
                key={lane}
                type="button"
                aria-pressed={layout.spacers[lane]}
                onClick={() => setSidebarRowLayout({ ...layout, spacers: { ...layout.spacers, [lane]: !layout.spacers[lane] } })}
                className={cn(
                  "rounded-md border px-2 py-0.5 text-xs transition-colors",
                  layout.spacers[lane] ? "border-line-strong bg-hover font-semibold text-ink" : "border-line text-ink-mid hover:text-ink",
                )}
              >
                + Spacer {lane === "top" ? "above project line" : "above meta line"}
              </button>
            ))}
          </span>
        </SettingRow>

        <SettingRow title="Reset layout" hint="Restores every chip's default lane, display, height, and spacers.">
          <Button disabled={!custom} onClick={resetSidebarRowLayout}>
            Reset
          </Button>
        </SettingRow>
      </div>
    </div>
  );
}
