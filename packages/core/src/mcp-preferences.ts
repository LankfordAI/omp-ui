/**
 * Pure MCP server global/project preference model (issue #1567).
 *
 * Shared between core, desktop main/host-lite, and renderer — zero `node:`
 * imports.
 */

export type ProjectMcpOverrides = Record<string, boolean>;
export type ProjectMcpPreference = "default" | "enabled" | "disabled";

export interface ResolvedMcpPreferenceState {
  globalEnabled: boolean;
  projectChoice: ProjectMcpPreference;
  effectiveEnabled: boolean;
  disabledInSource: boolean;
  disabledByPreference: "global" | "project" | null;
  overriddenByProject: boolean;
}

const MAX_MCP_SERVER_NAME_LENGTH = 160;
// Matches ASCII control characters (0x00–0x1f including NUL) and DEL (0x7f).
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

/** True when `value` is a non-empty MCP server name (<= 160 chars, no control chars or NUL). */
export function isValidMcpServerName(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_MCP_SERVER_NAME_LENGTH &&
    !CONTROL_CHAR_RE.test(value)
  );
}

/** Returns a fresh, sorted, deduplicated array of valid globally disabled MCP server names. */
export function parseGlobalMcpDisabled(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const unique = new Set<string>();
  for (const item of raw) {
    if (isValidMcpServerName(item)) unique.add(item);
  }
  return [...unique].sort();
}

/** Returns a normalized record of valid server names to booleans, or null when absent/invalid/empty. */
export function parseProjectMcpOverrides(raw: unknown): ProjectMcpOverrides | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const out: ProjectMcpOverrides = {};
  let count = 0;
  for (const key of Object.keys(record).sort()) {
    if (!isValidMcpServerName(key)) continue;
    const value = record[key];
    if (typeof value !== "boolean") continue;
    out[key] = value;
    count++;
  }
  return count > 0 ? out : null;
}

/**
 * Computes the effective set of preference-disabled MCP server names:
 * starts with valid entries from `globalDisabled`, then applies `projectOverrides`
 * (`true` removes from the disabled set; `false` adds to it).
 */
export function effectiveDisabledMcpServers(
  globalDisabled: readonly string[],
  projectOverrides: ProjectMcpOverrides | null | undefined,
): Set<string> {
  const disabled = new Set<string>();
  for (const name of globalDisabled) {
    if (isValidMcpServerName(name)) disabled.add(name);
  }
  if (projectOverrides) {
    for (const [name, enabled] of Object.entries(projectOverrides)) {
      if (!isValidMcpServerName(name) || typeof enabled !== "boolean") continue;
      if (enabled) {
        disabled.delete(name);
      } else {
        disabled.add(name);
      }
    }
  }
  return disabled;
}

/** Deterministic sorted key for a set of disabled MCP server names. */
export function mcpDisabledSetKey(names: Iterable<string>): string {
  return JSON.stringify([...new Set(names)].sort());
}

/** Resolves a single server's preference state against its source state and global/project preferences. */
export function resolveMcpPreferenceState(
  name: string,
  sourceState: "enabled" | "disabled",
  globalDisabled: readonly string[],
  projectOverrides: ProjectMcpOverrides | null | undefined,
): ResolvedMcpPreferenceState {
  const globalEnabled = !globalDisabled.includes(name);
  const hasProjectOverride =
    projectOverrides != null &&
    Object.prototype.hasOwnProperty.call(projectOverrides, name) &&
    typeof projectOverrides[name] === "boolean";
  const projectChoice: ProjectMcpPreference = hasProjectOverride
    ? projectOverrides[name]
      ? "enabled"
      : "disabled"
    : "default";
  const disabledInSource = sourceState === "disabled";

  if (disabledInSource) {
    return {
      globalEnabled,
      projectChoice,
      effectiveEnabled: false,
      disabledInSource: true,
      disabledByPreference: null,
      overriddenByProject: false,
    };
  }

  const prefEnabled = projectChoice === "default" ? globalEnabled : projectChoice === "enabled";
  const disabledByPreference = prefEnabled
    ? null
    : projectChoice === "disabled"
      ? "project"
      : "global";
  const overriddenByProject =
    (projectChoice === "enabled" && !globalEnabled) ||
    (projectChoice === "disabled" && globalEnabled);

  return {
    globalEnabled,
    projectChoice,
    effectiveEnabled: prefEnabled,
    disabledInSource: false,
    disabledByPreference,
    overriddenByProject,
  };
}
