// Shared saved model preset visibility and mutation eligibility (#1990).
import {
  supportsModelPresets,
  type ModelPresetsState,
} from "@omp-ui/core/model-presets";
import type { RpcTabState } from "../store/types";

export const MODEL_PRESET_NAME_RE = /^[a-zA-Z][\w-]*$/;

/**
 * Returns the saved model presets snapshot to display for a tab, or `null`
 * when no snapshot is present or the tab's omp version is known to be older
 * than `MODEL_PRESETS_MIN_OMP`. A valid snapshot without a known version is
 * still returned for display-only use.
 */
export function visiblePresets(tab: RpcTabState | undefined): ModelPresetsState | null {
  if (tab === undefined || tab.modelPresets === null) return null;
  const version = tab.capabilities?.ompVersion ?? null;
  if (version !== null && !supportsModelPresets(version)) return null;
  return tab.modelPresets;
}

/**
 * True when switching to `name` (or clearing when `name === null`) is safe
 * and permitted for this tab right now.
 */
export function canChangePreset(
  tab: RpcTabState | undefined,
  guest: boolean,
  name: string | null,
): boolean {
  if (guest || tab === undefined) return false;
  if (tab.status !== "ready" || tab.commandAdmissionBlocked === true) return false;
  if (tab.session.isStreaming || tab.session.isCompacting || tab.busy) return false;
  if (
    tab.approvalPrompt !== null ||
    tab.planReview !== null ||
    tab.experimentProposal !== null
  ) {
    return false;
  }
  const version = tab.capabilities?.ompVersion ?? null;
  if (!supportsModelPresets(version)) return false;
  const subcommand = name === null ? "clear" : "switch";
  const advertised = tab.commands.some(
    (c) =>
      c.name === "modelpreset" &&
      c.source === "builtin" &&
      (c.subcommands === undefined ||
        c.subcommands.length === 0 ||
        c.subcommands.some((s) => s.name === subcommand)),
  );
  if (!advertised) return false;
  if (name !== null) {
    if (!MODEL_PRESET_NAME_RE.test(name)) return false;
    if (tab.modelPresets === null || !tab.modelPresets.names.includes(name)) return false;
  } else if (tab.modelPresets === null || tab.modelPresets.active === null) {
    return false;
  }
  return true;
}
