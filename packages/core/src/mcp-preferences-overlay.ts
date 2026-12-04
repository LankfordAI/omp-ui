import * as path from "node:path";
import { removeLineageArtifact, writeLineageArtifact } from "./lineage-artifact";
import { effectiveDisabledMcpServers, type ProjectMcpOverrides } from "./mcp-preferences";
import { readEffectiveTopLevelConfigList } from "./omp-config";

/**
 * Spawn `--config` YAML overlay for omp-ui's global/project MCP server
 * preferences (issue #1567).
 *
 * omp honours `disabledExtensions: ["mcp:<name>", ...]` as a top-level array
 * that replaces across config layers, so this writer merges the base
 * `disabledExtensions` from omp's own config layers with omp-ui's effective
 * preference-disabled MCP servers and emits the complete array.
 */

const OVERLAY_NAME = "omp-ui-mcp-preferences.yml";
const MCP_EXTENSION_PREFIX = "mcp:";

export function mcpPreferencesOverlayPath(lineageDir: string): string {
  return path.join(lineageDir, OVERLAY_NAME);
}

export type ResolveMcpDisabledExtensionsResult =
  | { ok: true; disabledExtensions: string[] | null; effectiveDisabledMcp: Set<string> }
  | { ok: false; path: string; reason: string };

export interface WriteMcpPreferencesOverlayOptions {
  env?: NodeJS.ProcessEnv;
  warn?: (message: string) => void;
}

export interface WriteMcpPreferencesOverlayResult {
  path: string | null;
  effectiveDisabledMcp: Set<string>;
  failedClosed: boolean;
}

function extractBaseDisabledMcp(values: readonly string[] | undefined): Set<string> {
  const out = new Set<string>();
  if (!values) return out;
  for (const entry of values) {
    if (entry.startsWith(MCP_EXTENSION_PREFIX) && entry.length > MCP_EXTENSION_PREFIX.length) {
      out.add(entry.slice(MCP_EXTENSION_PREFIX.length));
    }
  }
  return out;
}

export function resolveMcpDisabledExtensions(
  launchCwd: string | null,
  globalDisabled: readonly string[],
  projectOverrides: ProjectMcpOverrides | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
): ResolveMcpDisabledExtensionsResult {
  const prefDisabled = effectiveDisabledMcpServers(globalDisabled, projectOverrides);
  const base = readEffectiveTopLevelConfigList(launchCwd, "disabledExtensions", env);
  const baseDisabledMcp = extractBaseDisabledMcp(base.ok ? base.value : undefined);

  if (prefDisabled.size === 0) {
    return { ok: true, disabledExtensions: null, effectiveDisabledMcp: baseDisabledMcp };
  }

  if (!base.ok) {
    return { ok: false, path: base.path, reason: base.reason };
  }

  const merged = new Set<string>(base.value ?? []);
  for (const name of prefDisabled) {
    merged.add(`${MCP_EXTENSION_PREFIX}${name}`);
  }
  const disabledExtensions = [...merged].sort();
  const effectiveDisabledMcp = new Set<string>([...baseDisabledMcp, ...prefDisabled]);

  return { ok: true, disabledExtensions, effectiveDisabledMcp };
}

function renderOverlayYaml(disabledExtensions: readonly string[]): string {
  return `disabledExtensions: [${disabledExtensions.map((s) => JSON.stringify(s)).join(", ")}]\n`;
}

export function writeMcpPreferencesOverlay(
  lineageDir: string,
  launchCwd: string | null,
  globalDisabled: readonly string[],
  projectOverrides: ProjectMcpOverrides | null | undefined,
  options?: WriteMcpPreferencesOverlayOptions,
): WriteMcpPreferencesOverlayResult {
  const file = mcpPreferencesOverlayPath(lineageDir);
  const res = resolveMcpDisabledExtensions(launchCwd, globalDisabled, projectOverrides, options?.env);

  if (!res.ok) {
    const warn = options?.warn ?? console.warn;
    warn(
      `[omp-ui] Skipping MCP preferences overlay (failed closed) because ${res.path} could not be read: ${res.reason}`,
    );
    removeLineageArtifact(file);
    return { path: null, effectiveDisabledMcp: new Set(), failedClosed: true };
  }

  if (res.disabledExtensions === null) {
    removeLineageArtifact(file);
    return { path: null, effectiveDisabledMcp: res.effectiveDisabledMcp, failedClosed: false };
  }

  const written = writeLineageArtifact(lineageDir, file, renderOverlayYaml(res.disabledExtensions));
  return { path: written, effectiveDisabledMcp: res.effectiveDisabledMcp, failedClosed: false };
}
