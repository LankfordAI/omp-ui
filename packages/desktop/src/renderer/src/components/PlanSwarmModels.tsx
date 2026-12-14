import { useState } from "react";
import { SWARM_ROLES, type ResolvedSwarmRoleModel, type SwarmRole } from "@omp-ui/core/swarm";
import { shortModelLabel } from "../lib/format";
import type { ModelInfo } from "../lib/rpc-types";
import { thinkingDisplayLabel, thinkingLevelTitle } from "../lib/thinking-labels";
import { ModelThinkingCapsule, type ThinkingMenuOption } from "./ModelThinkingCapsule";
import { Chip, type Tone } from "./ui";

export const SWARM_ROLE_LABELS: Record<SwarmRole, string> = {
  coordinator: "Coordinator",
  worker: "Worker",
  verifier: "Verifier",
};

type RoleSource = ResolvedSwarmRoleModel["source"] | "session";

const SOURCE_META: Record<RoleSource, { label: string; tone: Tone }> = {
  run: { label: "This run", tone: "copper" },
  project: { label: "Project", tone: "iris" },
  global: { label: "Global", tone: "neutral" },
  session: { label: "Session", tone: "neutral" },
};

export interface ResolvedRoleDisplay {
  bareModel: string | null;
  thinkingLevel: string | null;
  modelInfo: ModelInfo | null;
  source: RoleSource;
}

/**
 * Resolves display metadata for one swarm role, checking full selector against
 * the catalog first so colon-tagged model IDs (e.g. `openrouter/model:exacto`)
 * keep their tag intact.
 */
export function resolveSwarmRoleDisplay(
  entry: ResolvedSwarmRoleModel | null,
  availableModels: readonly ModelInfo[],
  sessionModel: ModelInfo | null,
  sessionThinking: string | null,
): ResolvedRoleDisplay {
  if (entry !== null) {
    const exactMatch = availableModels.find((m) => `${m.provider}/${m.id}` === entry.selector) ?? null;
    if (exactMatch !== null) {
      return {
        bareModel: entry.selector,
        thinkingLevel: null,
        modelInfo: exactMatch,
        source: entry.source,
      };
    }
    const modelInfo = availableModels.find((m) => `${m.provider}/${m.id}` === entry.model) ?? null;
    return {
      bareModel: entry.model,
      thinkingLevel: entry.thinkingLevel,
      modelInfo,
      source: entry.source,
    };
  }
  return {
    bareModel: sessionModel ? `${sessionModel.provider}/${sessionModel.id}` : null,
    thinkingLevel: sessionThinking,
    modelInfo: sessionModel,
    source: "session",
  };
}

function SwarmRoleRow({
  role,
  display,
  availableModels,
  menuOpen,
  onToggleMenu,
  onCloseMenu,
  onOpenPicker,
  onSelectThinking,
  onResetRole,
}: {
  role: SwarmRole;
  display: ResolvedRoleDisplay;
  availableModels: readonly ModelInfo[];
  menuOpen: boolean;
  onToggleMenu: () => void;
  onCloseMenu: () => void;
  onOpenPicker: (role: SwarmRole) => void;
  onSelectThinking: (role: SwarmRole, level: string | null) => void;
  onResetRole: (role: SwarmRole) => void;
}) {
  const roleLabel = SWARM_ROLE_LABELS[role];
  const isOverridden = display.source === "run";
  const sourceMeta = SOURCE_META[display.source];
  const efforts = display.modelInfo?.thinking?.efforts ?? [];
  const showThinking = efforts.length > 0 || display.thinkingLevel !== null;
  const modelDisplayName =
    display.modelInfo?.name ||
    (display.bareModel !== null ? shortModelLabel(display.bareModel) : "Session default");
  const thinkingOptions: ThinkingMenuOption[] = [
    { value: null, label: "Default" },
    { value: "auto", label: "auto" },
    ...efforts.map((effort) => ({
      value: effort,
      label: thinkingDisplayLabel(effort),
      title: thinkingLevelTitle(effort),
    })),
  ];
  return (
    <div className="min-w-0 space-y-1">
      <div className="flex min-w-0 items-center justify-between gap-2">
        <span className="truncate text-xs font-medium text-ink">{roleLabel}</span>
        <div className="flex shrink-0 items-center gap-1.5">
          <Chip tone={sourceMeta.tone}>{sourceMeta.label}</Chip>
          {isOverridden && (
            <button
              type="button"
              aria-label={`Reset ${roleLabel.toLowerCase()} model`}
              onClick={() => onResetRole(role)}
              className="text-xs text-ink-faint transition-colors hover:text-ink"
            >
              Reset
            </button>
          )}
        </div>
      </div>

      <ModelThinkingCapsule
        tone={isOverridden ? "copper" : "neutral"}
        modelLabel={modelDisplayName}
        modelAriaLabel={`${roleLabel} model`}
        modelTitle={`${display.bareModel ?? "Session default"} · ${sourceMeta.label}`}
        modelDisabled={availableModels.length === 0}
        onOpenModelPicker={() => onOpenPicker(role)}
        showThinking={showThinking}
        thinkingLabel={
          display.thinkingLevel !== null ? thinkingDisplayLabel(display.thinkingLevel) : "Default"
        }
        thinkingDim={display.thinkingLevel === null}
        thinkingAriaLabel={`${roleLabel} thinking level`}
        thinkingTitle={`${roleLabel} thinking level`}
        thinkingDisabled={display.bareModel === null}
        thinkingMenuOpen={menuOpen}
        onToggleThinkingMenu={onToggleMenu}
        onCloseThinkingMenu={onCloseMenu}
        thinkingValue={display.thinkingLevel}
        thinkingOptions={thinkingOptions}
        onSelectThinking={(level) => onSelectThinking(role, level)}
      />
    </div>
  );
}

export function PlanSwarmModels({
  effectiveRoles,
  availableModels,
  sessionModel,
  sessionThinking,
  onOpenPicker,
  onSelectThinking,
  onResetRole,
  onResetAll,
}: {
  effectiveRoles: Record<SwarmRole, ResolvedSwarmRoleModel | null>;
  availableModels: readonly ModelInfo[];
  sessionModel: ModelInfo | null;
  sessionThinking: string | null;
  onOpenPicker: (role: SwarmRole) => void;
  onSelectThinking: (role: SwarmRole, level: string | null) => void;
  onResetRole: (role: SwarmRole) => void;
  onResetAll: () => void;
}) {
  const [openMenuRole, setOpenMenuRole] = useState<SwarmRole | null>(null);
  const overriddenCount = SWARM_ROLES.filter((role) => effectiveRoles[role]?.source === "run").length;

  return (
    <div className="min-w-0 space-y-2">
      {overriddenCount >= 2 && (
        <div className="flex items-center justify-end">
          <button
            type="button"
            onClick={onResetAll}
            className="text-xs text-ink-faint transition-colors hover:text-ink"
          >
            Reset all
          </button>
        </div>
      )}

      {SWARM_ROLES.map((role) => (
        <SwarmRoleRow
          key={role}
          role={role}
          display={resolveSwarmRoleDisplay(effectiveRoles[role], availableModels, sessionModel, sessionThinking)}
          availableModels={availableModels}
          menuOpen={openMenuRole === role}
          onToggleMenu={() => setOpenMenuRole((current) => (current === role ? null : role))}
          onCloseMenu={() => setOpenMenuRole(null)}
          onOpenPicker={onOpenPicker}
          onSelectThinking={onSelectThinking}
          onResetRole={onResetRole}
        />
      ))}
    </div>
  );
}
