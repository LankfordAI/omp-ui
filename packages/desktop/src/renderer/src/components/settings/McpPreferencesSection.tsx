import { useEffect, useRef, useState } from "react";
import {
  resolveMcpPreferenceState,
  type ProjectMcpPreference,
} from "@omp-ui/core/mcp-preferences";
import type { McpServerEntry, McpServersResult, ProjectRecord } from "@omp-ui/core/types";
import { backendFor, displayMessage } from "../../backend";
import { findInstance, useStore } from "../../store";
import { Button, Chip, ChoiceCapsule, Empty, Label } from "../ui";

type LoadState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "loaded"; result: McpServersResult };

function sourceDisabledCause(entry: McpServerEntry): string {
  if (entry.disabledBy === "disabledExtensions") {
    return "Disabled in config.yml (disabledExtensions).";
  }
  if (entry.disabledBy === "denylist") {
    return "Disabled by user denylist in mcp.json.";
  }
  return `Disabled in ${entry.source} (${entry.sourcePath}).`;
}

export function McpPreferencesSection({
  scope,
  project,
  instanceId,
}: {
  scope: "global" | "project";
  project: ProjectRecord | null;
  instanceId: string | null;
}) {
  const state = useStore((s) => s.state);
  const setGlobalMcpServerEnabled = useStore((s) => s.setGlobalMcpServerEnabled);
  const setProjectMcpServerOverride = useStore((s) => s.setProjectMcpServerOverride);
  const openCapabilitiesViewer = useStore((s) => s.openCapabilitiesViewer);
  const closeSettings = useStore((s) => s.closeSettings);

  const [load, setLoad] = useState<LoadState>({ status: "loading" });
  const [reloadKey, setReloadKey] = useState(0);
  const [pendingName, setPendingName] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const gen = useRef(0);

  const scopeCwd = scope === "project" ? (project?.path ?? null) : null;

  useEffect(() => {
    const g = ++gen.current;
    setLoad({ status: "loading" });
    backendFor(instanceId)
      .getMcpServers(scopeCwd)
      .then(
        (result) => {
          if (g === gen.current) setLoad({ status: "loaded", result });
        },
        (err: unknown) => {
          if (g === gen.current) setLoad({ status: "error", message: displayMessage(err) });
        },
      );
  }, [scopeCwd, instanceId, reloadKey]);

  const globalDisabled: readonly string[] =
    instanceId === null
      ? (state?.mcpDisabled ?? [])
      : (findInstance(state, instanceId)?.mcpDisabled ?? []);

  const projectOverrides = scope === "project" ? (project?.mcpOverrides ?? null) : null;

  const handleGlobalChange = async (name: string, next: "enabled" | "disabled"): Promise<void> => {
    setPendingName(name);
    setActionError(null);
    try {
      await setGlobalMcpServerEnabled(name, next === "enabled");
    } catch (err: unknown) {
      setActionError(displayMessage(err));
    } finally {
      setPendingName(null);
    }
  };

  const handleProjectChange = async (name: string, next: ProjectMcpPreference): Promise<void> => {
    if (project === null) return;
    setPendingName(name);
    setActionError(null);
    try {
      await setProjectMcpServerOverride(project.path, name, next, instanceId);
    } catch (err: unknown) {
      setActionError(displayMessage(err));
    } finally {
      setPendingName(null);
    }
  };

  const openRawConfig = (): void => {
    closeSettings();
    if (scope === "project" && project !== null) {
      openCapabilitiesViewer(project.path, undefined, "mcp", instanceId);
    } else {
      openCapabilitiesViewer(null, undefined, "mcp", null);
    }
  };

  const effectiveServers =
    load.status === "loaded" ? load.result.servers.filter((s) => s.effective) : [];
  const shadowedServers =
    load.status === "loaded" ? load.result.servers.filter((s) => !s.effective) : [];
  const effectiveNames = new Set(effectiveServers.map((s) => s.name));

  const orphanGlobalDisabled =
    scope === "global" && load.status === "loaded"
      ? globalDisabled.filter((name) => !effectiveNames.has(name))
      : [];

  const orphanProjectOverrides =
    scope === "project" && load.status === "loaded" && projectOverrides != null
      ? Object.entries(projectOverrides).filter(([name]) => !effectiveNames.has(name))
      : [];

  return (
    <div className="py-2">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2">
        <div className="min-w-0">
          {scope === "global" && <Label>MCP servers</Label>}
          <p className="text-xs text-ink-faint">
            {scope === "global"
              ? "Choose which discovered MCP servers start enabled by default across projects."
              : "Override global MCP server preferences for this project without editing repo files."}
          </p>
        </div>
        <Button size="xs" onClick={openRawConfig}>
          {scope === "project" ? "Edit project mcp.json…" : "Edit mcp.json configs…"}
        </Button>
      </div>

      {actionError !== null && (
        <div
          role="alert"
          className="mx-4 my-2 rounded-md border border-rose/40 bg-rose/10 px-3 py-2 text-xs text-rose"
        >
          {actionError}
        </div>
      )}

      {load.status === "loading" && (
        <p className="px-4 py-4 text-xs text-ink-faint">Loading MCP servers…</p>
      )}

      {load.status === "error" && (
        <div className="mx-4 my-2 flex items-center justify-between gap-3 rounded-md border border-rose/40 bg-rose/10 px-3 py-2 text-xs text-rose">
          <span>{load.message}</span>
          <Button size="xs" onClick={() => setReloadKey((k) => k + 1)}>
            Retry
          </Button>
        </div>
      )}

      {load.status === "loaded" && (
        <>
          {load.result.errors.length > 0 && (
            <div
              role="alert"
              className="mx-4 my-2 rounded-md border border-copper/40 bg-copper/10 px-3 py-2 text-xs text-copper"
            >
              <p className="font-medium">Some MCP config files could not be parsed:</p>
              <ul className="mt-1 list-disc pl-4">
                {load.result.errors.map((err) => (
                  <li key={err.path} className="font-mono">
                    {err.path}: {err.message}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {effectiveServers.length === 0 && shadowedServers.length === 0 ? (
            <Empty
              title={
                scope === "global"
                  ? "No global MCP servers configured."
                  : "No MCP servers configured for this project."
              }
              hint="omp resolves native .omp/mcp.json files plus translated cursor, claude, gemini, opencode, windsurf, and vscode configs."
            />
          ) : (
            <ul className="divide-y divide-line-soft border-t border-line-soft">
              {effectiveServers.map((entry) => {
                const resolved = resolveMcpPreferenceState(
                  entry.name,
                  entry.state,
                  globalDisabled,
                  projectOverrides,
                );
                const busy = pendingName === entry.name;
                const pinnedSameAsGlobal =
                  scope === "project" &&
                  !resolved.disabledInSource &&
                  !resolved.overriddenByProject &&
                  ((resolved.projectChoice === "enabled" && resolved.globalEnabled) ||
                    (resolved.projectChoice === "disabled" && !resolved.globalEnabled));

                return (
                  <li
                    key={`${entry.source}:${entry.sourcePath}:${entry.name}`}
                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-xs font-medium text-ink">{entry.name}</span>
                        <Chip mono>{entry.transport}</Chip>
                        {resolved.disabledInSource && (
                          <Chip tone="rose">Disabled in source</Chip>
                        )}
                        {scope === "project" &&
                          !resolved.disabledInSource &&
                          resolved.overriddenByProject && (
                            <Chip tone="copper">
                              {resolved.projectChoice === "enabled"
                                ? "Override · Enabled"
                                : "Override · Disabled"}
                            </Chip>
                          )}
                        {pinnedSameAsGlobal && <Chip tone="iris">Pinned</Chip>}
                      </div>
                      <span
                        title={entry.endpoint}
                        className="mt-0.5 block truncate font-mono text-xs tabular-nums text-ink-mid"
                      >
                        {entry.endpoint || "—"}
                      </span>
                      <span
                        title={entry.sourcePath}
                        className="block truncate text-xs text-ink-faint"
                      >
                        {entry.source} · {entry.scope}
                      </span>
                      {resolved.disabledInSource && (
                        <p className="mt-0.5 text-xs text-ink-faint">
                          {sourceDisabledCause(entry)}
                        </p>
                      )}
                      {entry.keptEnabledBy === "enabledExtensions" && (
                        // omp >= 19.4.11: the config key outranks every disable,
                        // preferences included — say so instead of pretending (#1688).
                        <p className="mt-0.5 text-xs text-ink-faint">
                          A config layer&apos;s enabledExtensions keeps this server on, whatever the
                          preference here says.
                        </p>
                      )}
                      {scope === "project" && !resolved.disabledInSource && (
                        <p className="mt-0.5 text-xs text-ink-faint">
                          {resolved.projectChoice === "default"
                            ? resolved.globalEnabled
                              ? "Inherits Global (Enabled)"
                              : "Inherits Global (Disabled)"
                            : resolved.overriddenByProject
                              ? resolved.globalEnabled
                                ? "Overrides Global (Enabled)"
                                : "Overrides Global (Disabled)"
                              : resolved.globalEnabled
                                ? "Pinned to Enabled (matches Global)"
                                : "Pinned to Disabled (matches Global)"}
                        </p>
                      )}
                    </div>

                    {!resolved.disabledInSource &&
                      (scope === "global" ? (
                        <ChoiceCapsule<"enabled" | "disabled">
                          label={`Global state for ${entry.name}`}
                          value={resolved.globalEnabled ? "enabled" : "disabled"}
                          disabled={busy}
                          onChange={(next) => void handleGlobalChange(entry.name, next)}
                          options={[
                            { value: "enabled", label: "Enabled" },
                            { value: "disabled", label: "Disabled" },
                          ]}
                        />
                      ) : (
                        <ChoiceCapsule<ProjectMcpPreference>
                          label={`Project override for ${entry.name}`}
                          value={resolved.projectChoice}
                          disabled={busy}
                          onChange={(next) => void handleProjectChange(entry.name, next)}
                          options={[
                            { value: "enabled", label: "Enabled" },
                            { value: "default", label: "Default" },
                            { value: "disabled", label: "Disabled" },
                          ]}
                        />
                      ))}
                  </li>
                );
              })}

              {shadowedServers.map((entry) => {
                const shadowedSource = entry.shadowedBy?.split(":", 1)[0];
                return (
                  <li
                    key={`${entry.source}:${entry.sourcePath}:${entry.name}`}
                    className="flex items-center gap-3 px-4 py-2.5 opacity-55"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-xs font-medium text-ink">{entry.name}</span>
                        <Chip mono>{entry.transport}</Chip>
                        {shadowedSource !== undefined && (
                          <Chip tone="copper" title={entry.shadowedBy}>
                            {`Shadowed by ${shadowedSource}`}
                          </Chip>
                        )}
                      </div>
                      <span
                        title={entry.endpoint}
                        className="mt-0.5 block truncate font-mono text-xs tabular-nums text-ink-mid"
                      >
                        {entry.endpoint || "—"}
                      </span>
                      <span
                        title={entry.sourcePath}
                        className="block truncate text-xs text-ink-faint"
                      >
                        {entry.source} · {entry.scope}
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          {orphanGlobalDisabled.length > 0 && (
            <div className="mt-3 border-t border-line-soft pt-2">
              <p className="px-4 py-1 text-xs font-medium text-ink-faint">
                Other locally disabled servers
              </p>
              <ul className="divide-y divide-line-soft">
                {orphanGlobalDisabled.map((name) => (
                  <li
                    key={name}
                    className="flex items-center justify-between gap-3 px-4 py-2"
                  >
                    <span className="truncate font-mono text-xs text-ink-mid">{name}</span>
                    <Button
                      size="xs"
                      disabled={pendingName === name}
                      onClick={() => void handleGlobalChange(name, "enabled")}
                    >
                      Re-enable
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {orphanProjectOverrides.length > 0 && (
            <div className="mt-3 border-t border-line-soft pt-2">
              <p className="px-4 py-1 text-xs font-medium text-ink-faint">
                Removed from config
              </p>
              <ul className="divide-y divide-line-soft">
                {orphanProjectOverrides.map(([name, enabled]) => (
                  <li
                    key={name}
                    className="flex items-center justify-between gap-3 px-4 py-2"
                  >
                    <div className="flex items-center gap-2">
                      <span className="truncate font-mono text-xs text-ink-mid">{name}</span>
                      <Chip tone="copper">{enabled ? "Override · Enabled" : "Override · Disabled"}</Chip>
                    </div>
                    <Button
                      size="xs"
                      disabled={pendingName === name}
                      onClick={() => void handleProjectChange(name, "default")}
                    >
                      Reset to Default
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </div>
  );
}
