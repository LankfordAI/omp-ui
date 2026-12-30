import type { CSSProperties, ReactNode } from "react";
import { goalOwnsSession } from "@omp-ui/core/goal";
import { cn } from "../lib/cn";
import { findPlanReviewForPlanner } from "../lib/sidebar-sessions";
import { defaultManualEffort, thinkingDisplayLabel } from "../lib/thinking-labels";
import { projectKey } from "../lib/project-key";
import { selectableHostsForSession, type SelectableHost } from "../lib/repository-members";
import { effectiveAdvisorEnabled, fastModeOffered } from "../lib/rpc-types";
import { thinkingLevelColor } from "../lib/thinking-colors";
import { effectivePlanEnabled, findOwner, findRecord, useStore } from "../store";
import { AdvisorControl } from "./AdvisorControl";
import { BranchChip, type BranchChipExternalRequest } from "./BranchChip";
import { BuildPlanControl } from "./BuildPlanControl";
import { FastModeControl } from "./FastModeControl";
import { MachineChip } from "./MachineChip";
import { ModelSelector } from "./ModelSelector";
import { ModelPresetControl } from "./ModelPresetControl";
import { ThinkingSlider } from "./ThinkingSlider";
import type { WorkspaceSelection } from "./WorktreeBranchFields";
import {
  IconAdvisor,
  IconBuildMode,
  IconFast,
  IconModel,
  IconPlanMode,
  IconRefresh,
  IconThinking,
  Switch,
} from "./ui";

const NO_EFFORTS: never[] = [];

export interface ComposerOptionsContentProps {
  tabId: string;
  disabled: boolean;
  chat: boolean;
  projectCwd: string | undefined;
  instanceId: string | null;
  workspace: WorkspaceSelection | undefined;
  onWorkspaceChange:
    | ((next: WorkspaceSelection | ((prev: WorkspaceSelection) => WorkspaceSelection)) => void)
    | undefined;
  workspaceDisabled: boolean;
  onCreateWorktree: (() => Promise<boolean>) | undefined;
  finishTabId: string | undefined;
  offerMachine: boolean;
  machineDisabled: boolean;
  onPickMachine: ((host: SelectableHost) => void) | undefined;
  onModeSelected: () => void;
  /** False for ComposerOptions's compact "loader" copy: it consumes the model
   *  picker hotkey but never opens, leaving that to the mounted sheet copy. */
  hotkeyOpens?: boolean;
}

/** The pill and both containers use the same capability and visibility rules. */
export function useComposerOptionsState({
  tabId,
  chat,
  projectCwd,
  instanceId,
  offerMachine,
}: Pick<ComposerOptionsContentProps, "tabId" | "chat" | "projectCwd" | "instanceId" | "offerMachine">) {
  const planEnabled = useStore((s) => effectivePlanEnabled(s, tabId));
  const precise = useStore((s) => s.rpc[tabId]?.precise ?? null);
  const defaultAgentMode = useStore((s) => s.state?.defaultAgentMode ?? "plan");
  const model = useStore((s) => s.rpc[tabId]?.model ?? null);
  // A held session runs on omp's fallback, which the user never chose (#932).
  const held = useStore((s) => (findOwner(s.state, tabId)?.record.modelHold ?? null) !== null);
  const thinkingLevel = useStore((s) => s.rpc[tabId]?.session.thinkingLevel ?? null);
  const thinkingConfigured = useStore((s) => s.rpc[tabId]?.session.thinkingConfigured ?? null);
  const efforts = useStore((s) => s.rpc[tabId]?.model?.thinking?.efforts ?? NO_EFFORTS);
  const fastEnabled = useStore((s) => s.rpc[tabId]?.session.fastModeEnabled ?? false);
  const fastActive = useStore((s) => s.rpc[tabId]?.session.fastModeActive ?? false);
  const fastSupported = useStore((s) => s.rpc[tabId]?.session.fastModeSupported ?? null);
  const key = projectCwd === undefined ? undefined : projectKey(instanceId, projectCwd);
  const info = useStore((s) => (key === undefined ? undefined : s.branches[key]));
  const memberCount = useStore((s) =>
    offerMachine
      ? selectableHostsForSession(s.state, findOwner(s.state, tabId), { branches: s.branches }).length
      : 0,
  );
  return {
    planEnabled,
    precise,
    preciseEnabled: precise?.enabled === true,
    defaultAgentMode,
    model,
    held,
    thinkingLevel,
    efforts,
    auto: thinkingConfigured === "auto",
    levelColour: thinkingLevelColor(efforts.indexOf(thinkingLevel ?? ""), efforts.length),
    fastVisible: fastModeOffered(model, fastSupported) || fastEnabled || fastActive,
    fastSupported,
    branchVisible: !chat && info !== undefined && info.repoRoot !== null,
    machineVisible: offerMachine && memberCount >= 2,
    info,
  };
}

/** Shared option groups; only sizing and nested-menu placement adapt to a sheet. */
export function ComposerOptionsContent({
  compact = false,
  showBranch = compact,
  branchRequest,
  modelExtras,
  sessionExtras,
  ...props
}: ComposerOptionsContentProps & {
  compact?: boolean;
  /** Render BranchChip inside the workspace footer (true in compact sheet and compact loader; false in desktop popover where BranchChip lives on the strip). */
  showBranch?: boolean;
  branchRequest?: BranchChipExternalRequest | null;
  modelExtras?: ReactNode;
  sessionExtras?: ReactNode;
}) {
  const {
    tabId, disabled, chat, projectCwd, instanceId, workspace, onWorkspaceChange,
    workspaceDisabled, onCreateWorktree, finishTabId, offerMachine,
    machineDisabled, onPickMachine, onModeSelected, hotkeyOpens,
  } = props;
  const { planEnabled, precise, thinkingLevel, efforts, auto, levelColour, fastVisible, fastSupported, branchVisible, machineVisible } = useComposerOptionsState(props);
  const setThinkingLevel = useStore((s) => s.setThinkingLevel);
  const setPreciseMode = useStore((s) => s.setPreciseMode);
  const goal = useStore((s) => s.rpc[tabId]?.goal ?? null);
  const vibe = useStore((s) => s.rpc[tabId]?.vibe ?? null);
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
  const goalBlocksPrecise = goalOwnsSession(goal);
  const vibeBlocksPrecise = vibe?.enabled === true;
  const preciseBlockedReason = goalBlocksPrecise
    ? "Drop the current goal before entering precise mode"
    : vibeBlocksPrecise
      ? "Exit vibe mode before entering precise mode"
      : planReviewLocksPlan
        ? "Linked plan review keeps this planner read-only in Plan mode while active."
        : undefined;
  const advisorOn = useStore((s) =>
    effectiveAdvisorEnabled(
      s.rpc[tabId]?.session.advisorEnabled,
      undefined,
      findRecord(s.state, tabId)?.advisor,
    ),
  );
  const autoTitle = `Auto — omp classifies each prompt; this turn: ${thinkingLevel ?? "—"}`;
  const levelText = thinkingLevel !== null ? thinkingDisplayLabel(thinkingLevel) : "Thinking —";
  const density = compact ? "touch" : "desktop";
  const fastRow = (
    <OptionRow compact={compact} icon={<IconFast />}>
      <FastModeControl tabId={tabId} layout="sheet" disabled={disabled} className={cn("w-full", compact ? "min-h-11" : "min-h-8")} />
    </OptionRow>
  );

  return (
    <>
      <section aria-label="Model" className="flex flex-col">
        <OptionRow compact={compact} icon={<IconModel />} label="Model">
          <ModelSelector tabId={tabId} disabled={disabled} hotkeyOpens={hotkeyOpens} />
        </OptionRow>
        <OptionRow compact={compact} icon={<IconModel />} label="Preset">
          <ModelPresetControl tabId={tabId} disabled={disabled} />
        </OptionRow>
        {efforts.length > 0 && (
          <>
            {/* The readout sits beside the label; the right side holds only
                the auto switch and its caption (issue #1138). */}
            <OptionRow compact={compact} icon={<IconThinking />} label="Thinking" iconStyle={{ color: levelColour }}>
              {auto ? (
                <span title={autoTitle} className="mr-auto min-w-0 truncate text-xs text-ink-dim">
                  {`Now ${"\u0000"}`
                    .split("\u0000")
                    .map((part, i) => i === 0 ? part : (
                      <span key={i}>
                        <span className="transition-colors duration-300 motion-reduce:transition-none" style={{ color: levelColour }}>{levelText}</span>
                        {part}
                      </span>
                    ))}
                </span>
              ) : (
                <span className="mr-auto min-w-0 truncate transition-colors duration-300 motion-reduce:transition-none" style={{ color: levelColour }}>{levelText}</span>
              )}
              <span aria-hidden className="shrink-0 text-xs text-ink-dim">Auto</span>
              <Switch
                on={auto}
                label="Auto"
                title={autoTitle}
                disabled={disabled}
                onChange={(next) =>
                  void setThinkingLevel(
                    tabId,
                    next
                      ? "auto"
                      : thinkingLevel !== null && efforts.includes(thinkingLevel)
                        ? thinkingLevel
                        : (defaultManualEffort(efforts) ?? efforts[efforts.length - 1]!),
                  )
                }
              />
            </OptionRow>
            <div className={cn("pb-1.5 pl-[30px] pr-2", compact && "py-2")}>
              <ThinkingSlider tabId={tabId} disabled={disabled} />
            </div>
          </>
        )}
        {fastVisible && fastRow}
        {modelExtras}
      </section>

      <div aria-hidden className="mx-1.5 my-1 h-px bg-line" />

      <section aria-label="Session" className="flex flex-col">
        {!chat && (
          <OptionRow compact={compact} icon={planEnabled ? <IconPlanMode /> : <IconBuildMode />} label="Mode">
            <BuildPlanControl tabId={tabId} disabled={disabled} onSelected={onModeSelected} />
          </OptionRow>
        )}
        {precise?.available === true && (
          <OptionRow
            compact={compact}
            icon={<IconThinking />}
            label="Precise"
            iconStyle={precise.enabled ? { color: "var(--color-iris)" } : undefined}
          >
            <span className="mr-auto min-w-0 truncate text-xs text-ink-faint">
              Auto-continue on cut corners
            </span>
            <Switch
              on={precise.enabled}
              label="Precise mode"
              title={
                preciseBlockedReason ??
                "Precise mode — auto-continues up to 3 times if cut corners are detected (/precise)"
              }
              disabled={disabled || (!precise.enabled && preciseBlockedReason !== undefined)}
              onChange={(next) => void setPreciseMode(tabId, next)}
            />
          </OptionRow>
        )}
        <OptionRow compact={compact} icon={<IconAdvisor />} label="Advisor">
          {/* A quiet hint, not a chip: nothing here is clickable. While the
              advisor is on it drops to its icon so the model name fits. */}
          <span title="Changes restart the session" className="mr-auto inline-flex shrink-0 items-center gap-1 text-ink-faint">
            <IconRefresh className="size-2.5" />
            <span className={cn(advisorOn && "sr-only")}>Restarts session</span>
          </span>
          <AdvisorControl tabId={tabId} disabled={disabled} placement="flow" density={density} />
        </OptionRow>
        {/* Preserve the compact sheet's always-available session toggle on older
            omp hosts; hide when omp >= 19.8.3 explicitly reports unsupported. */}
        {compact && !fastVisible && fastSupported !== false && fastRow}
        {sessionExtras}
      </section>

      <section
        aria-label="Workspace"
        hidden={!((showBranch && branchVisible) || (machineVisible && onPickMachine !== undefined))}
        className={cn(
          "-mx-1 -mb-1 mt-1 flex min-w-0 flex-wrap items-center gap-1.5 rounded-b-md border-t border-line bg-raised px-2 py-1.5",
          compact && "gap-2 py-2",
        )}
      >
        {showBranch && !chat && (
          <BranchChip
            tabId={tabId}
            projectCwd={projectCwd}
            instanceId={instanceId}
            workspace={workspace}
            onWorkspaceChange={onWorkspaceChange}
            workspaceDisabled={workspaceDisabled}
            onCreateWorktree={onCreateWorktree}
            finishTabId={finishTabId}
            externalRequest={branchRequest}
            placement="flow"
            density={density}
          />
        )}
        {offerMachine && onPickMachine !== undefined && (
          <MachineChip
            tabId={tabId}
            disabled={machineDisabled}
            onPick={onPickMachine}
            placement="flow"
            density={density}
          />
        )}
      </section>
    </>
  );
}

function OptionRow({
  icon, label, children, iconStyle, compact,
}: {
  icon: ReactNode;
  label?: string;
  children: ReactNode;
  iconStyle?: CSSProperties;
  compact: boolean;
}) {
  return (
    <div className={cn("flex min-w-0 items-center gap-2.5 rounded-md px-2 text-xs text-ink", compact ? "min-h-11 py-1.5" : "min-h-8")}>
      <span aria-hidden className="shrink-0 text-ink-mid transition-colors duration-300 motion-reduce:transition-none" style={iconStyle}>{icon}</span>
      {label !== undefined && <span className="shrink-0">{label}</span>}
      <span className="flex min-w-0 flex-1 items-center justify-end gap-1.5">{children}</span>
    </div>
  );
}
