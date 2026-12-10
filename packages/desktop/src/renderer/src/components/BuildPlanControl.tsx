import { goalOwnsSession } from "@omp-ui/core/goal";
import type { AgentMode } from "@omp-ui/core/types";
import { cn } from "../lib/cn";
import { effectivePlanEnabled, findRecord, useStore } from "../store";
import { findPlanReviewForPlanner } from "../lib/sidebar-sessions";
import { ChoiceCapsule } from "./ui";

export const MODE_LABEL: Record<AgentMode, string> = { build: "Build", plan: "Plan" };

export function BuildPlanControl({
  tabId,
  layout = "inline",
  disabled = false,
  onSelected,
  className,
}: {
  tabId: string;
  layout?: "inline" | "sheet";
  disabled?: boolean;
  onSelected?: () => void;
  className?: string;
}) {
  const plan = useStore((s) => s.rpc[tabId]?.plan);
  const planEnabled = useStore((s) => effectivePlanEnabled(s, tabId));
  const record = useStore((s) => findRecord(s.state, tabId));
  const goal = useStore((s) => s.rpc[tabId]?.goal);
  const vibe = useStore((s) => s.rpc[tabId]?.vibe);
  const setPlanMode = useStore((s) => s.setPlanMode);
  const defaultAgentMode = useStore((s) => s.state?.defaultAgentMode ?? "plan");
  const unavailable =
    plan?.unavailable ?? (record?.bridgeAvailability?.plan === false ? "bridge-unavailable" : undefined);
  const bridgeUnavailable = unavailable !== undefined;
  // A goal the session still owns — paused or budget-limited included — blocks
  // plan entry; only a complete one releases it. UI half of a decision whose
  // authority lives in omp (it refuses goal create/resume in plan mode) and in
  // the plan bridge's native getGoalModeState read (ADR-0046).
  const goalBlocksPlan = goalOwnsSession(goal ?? null);
  // Vibe mode owns the same single mode slot omp persists; entering Plan
  // while the director runs would overwrite it (issue #683). The generated
  // plan extension refuses the same race on the bridge side.
  const vibeBlocksPlan = vibe?.enabled === true;
  const planReviewLocksPlan = useStore((s) => {
    const pr = findPlanReviewForPlanner(s.state, tabId);
    return (
      pr !== undefined &&
      (pr.phase === "building" ||
        pr.phase === "awaiting-planner" ||
        pr.phase === "reviewing" ||
        pr.phase === "paused")
    );
  });
  const sheet = layout === "sheet";

  const select = (target: boolean) => {
    if (!bridgeUnavailable) {
      if (
        target !== planEnabled ||
        (record?.agentMode !== undefined && (record.agentMode === "plan") !== target)
      ) {
        void setPlanMode(tabId, target);
      }
    }
    onSelected?.();
  };

  const modes = [defaultAgentMode, defaultAgentMode === "plan" ? "build" : "plan"] as const;

  return (
    <ChoiceCapsule
      label="Session mode"
      value={planEnabled ? "plan" : "build"}
      options={modes.map((mode) => {
        const target = mode === "plan";
        const alternate = mode !== defaultAgentMode;
        return {
          value: mode,
          label: MODE_LABEL[mode],
          disabled:
            disabled ||
            (target && unavailable !== undefined) ||
            (target && goalBlocksPlan) ||
            (target && vibeBlocksPlan) ||
            (!target && planReviewLocksPlan),
          title: target
            ? unavailable !== undefined
              ? `Plan mode unavailable: ${unavailable}`
              : goalBlocksPlan
                ? "Drop the current goal before entering plan mode"
                : vibeBlocksPlan
                  ? "Exit vibe mode before entering plan mode"
                  : "Plan mode: read-only exploration — a plan is drafted and reviewed only when you ask"
            : planReviewLocksPlan
              ? "Linked plan review keeps this planner read-only in Plan mode while active."
              : "Build mode — working-tree writes and state-changing commands are allowed.",
          className: sheet ? "flex-1 self-stretch justify-center" : "text-xs",
          selectedClassName: alternate
            ? "bg-iris-wash text-iris ring-1 ring-inset ring-iris-dim font-medium"
            : "bg-overlay text-ink ring-1 ring-inset ring-line-strong/80 font-medium shadow-xs",
          unselectedClassName: "text-ink-faint hover:text-ink",
        };
      })}
      onChange={(mode) => select(mode === "plan")}
      className={cn(sheet ? "h-11 w-full items-stretch" : undefined, className)}
    />
  );
}