/**
 * Pure host-tool global and per-project / Chat preference model (issue #1740).
 * Node-free so the renderer can import it directly.
 */

export const HOST_TOOL_GROUPS = [
  "renderUi",
  "renderHtml",
  "sessionTools",
  "projectTools",
] as const;

export type HostToolGroup = (typeof HOST_TOOL_GROUPS)[number];

export type HostToolPreference = "inherit" | "enabled" | "disabled";

export interface HostToolOverrides {
  renderUi?: boolean;
  renderHtml?: boolean;
  sessionTools?: boolean;
  projectTools?: boolean;
}

export interface GlobalHostToolSettings {
  renderUi: boolean;
  renderHtml: boolean;
  sessionTools: boolean;
  projectTools: boolean;
}

export interface ResolvedHostToolPreferenceState {
  choice: HostToolPreference;
  globalEnabled: boolean | null;
  effectiveEnabled: boolean | null;
  overridden: boolean;
}

export const DEFAULT_CHAT_HOST_TOOL_OVERRIDES: Readonly<HostToolOverrides> = {
  sessionTools: true,
  projectTools: true,
};

export function isHostToolGroup(value: unknown): value is HostToolGroup {
  return (
    value === "renderUi" ||
    value === "renderHtml" ||
    value === "sessionTools" ||
    value === "projectTools"
  );
}

export function isHostToolPreference(value: unknown): value is HostToolPreference {
  return value === "inherit" || value === "enabled" || value === "disabled";
}

export function parseHostToolOverrides(raw: unknown): HostToolOverrides | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const src = raw as Record<string, unknown>;
  const out: HostToolOverrides = {};
  let count = 0;
  for (const group of HOST_TOOL_GROUPS) {
    const val = src[group];
    if (typeof val === "boolean") {
      out[group] = val;
      count += 1;
    }
  }
  return count > 0 ? out : null;
}

export function withHostToolOverride(
  current: HostToolOverrides | null | undefined,
  group: HostToolGroup,
  pref: HostToolPreference,
): HostToolOverrides | null {
  const base = parseHostToolOverrides(current) ?? {};
  const next: HostToolOverrides = { ...base };
  if (pref === "inherit") {
    delete next[group];
  } else {
    next[group] = pref === "enabled";
  }
  return parseHostToolOverrides(next);
}

export function resolveHostToolEnabled(
  group: HostToolGroup,
  globalSettings: GlobalHostToolSettings,
  overrides: HostToolOverrides | null | undefined,
): boolean {
  const override = overrides?.[group];
  if (typeof override === "boolean") return override;
  return globalSettings[group];
}

export function resolveHostToolPreferenceState(
  group: HostToolGroup,
  globalEnabled: boolean | null,
  overrides: HostToolOverrides | null | undefined,
): ResolvedHostToolPreferenceState {
  const override = overrides?.[group];
  if (typeof override === "boolean") {
    return {
      choice: override ? "enabled" : "disabled",
      globalEnabled,
      effectiveEnabled: override,
      overridden: true,
    };
  }
  return {
    choice: "inherit",
    globalEnabled,
    effectiveEnabled: globalEnabled,
    overridden: false,
  };
}

export function countHostToolOverrides(
  overrides: HostToolOverrides | null | undefined,
): number {
  const parsed = parseHostToolOverrides(overrides);
  if (!parsed) return 0;
  return Object.keys(parsed).length;
}
