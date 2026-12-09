// Installed customizations list for Customizations Store (#1641).
import { useState } from "react";
import type {
  CustomizationScope,
  CustomizationsStatus,
  InstalledLocalSkill,
  OmpInstalledPlugin,
} from "@omp-ui/core/customizations-types";
import { backend, displayMessage } from "../../backend";
import { Button, Chip, Empty, Panel } from "../ui";
import { PublisherMonogram } from "./shared";
const PLUGIN_ACTION_PAST_TENSE: Record<
  "enable" | "disable" | "upgrade" | "uninstall",
  string
> = {
  enable: "Enabled",
  disable: "Disabled",
  upgrade: "Upgraded",
  uninstall: "Uninstalled",
};
export function InstalledList({
  status,
  scope,
  onMutated,
}: {
  status: CustomizationsStatus | null;
  scope: CustomizationScope;
  onMutated: (info: { kind: "mcp" | "plugin" | "skill"; needsRestart: boolean; summary: string }) => void;
}) {
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  if (status === null) {
    return <Empty title="Loading installed customizations…" />;
  }

  const projectCwd = scope.kind === "project" ? scope.projectCwd : null;
  const mcpServers = status.mcpServers.servers.filter((s) =>
    scope.kind === "user" ? s.scope === "user" : s.scope === "project",
  );
  const plugins = status.installedPlugins.filter((p) =>
    scope.kind === "user" ? p.scope === "user" : p.scope === "project",
  );
  const skills = status.installedSkills.filter((sk) =>
    scope.kind === "user" ? sk.scope === "user" : sk.scope === "project",
  );

  const runPluginAction = async (
    plugin: OmpInstalledPlugin,
    action: "enable" | "disable" | "upgrade" | "uninstall",
  ) => {
    setBusyKey(`plugin:${plugin.id}:${action}`);
    setActionError(null);
    try {
      const res = await backend.customizationsPluginAction({
        action,
        pluginId: plugin.id,
        scope,
        projectCwd,
      });
      if (!res.ok) {
        setActionError(res.output || `Plugin ${action} failed`);
      } else {
        onMutated({
          kind: "plugin",
          needsRestart: res.needsRestart === true,
          summary: `${PLUGIN_ACTION_PAST_TENSE[action]} plugin ${plugin.name}`,
        });
      }
    } catch (err) {
      setActionError(displayMessage(err));
    } finally {
      setBusyKey(null);
    }
  };

  const removeMcp = async (name: string) => {
    setBusyKey(`mcp:${name}`);
    setActionError(null);
    try {
      await backend.customizationsRemoveMcp({ projectCwd, scope, name });
      onMutated({
        kind: "mcp",
        needsRestart: false,
        summary: `Removed MCP server ${name}`,
      });
    } catch (err) {
      setActionError(displayMessage(err));
    } finally {
      setBusyKey(null);
    }
  };

  const removeSkill = async (skill: InstalledLocalSkill) => {
    setBusyKey(`skill:${skill.skillId}`);
    setActionError(null);
    try {
      await backend.customizationsRemoveLocalSkill({
        skillId: skill.skillId,
        scope,
      });
      onMutated({
        kind: "skill",
        needsRestart: true,
        summary: `Removed skill ${skill.name}`,
      });
    } catch (err) {
      setActionError(displayMessage(err));
    } finally {
      setBusyKey(null);
    }
  };

  const total = mcpServers.length + plugins.length + skills.length;

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6">
      {actionError && (
        <Panel className="border-rose/40 bg-rose-wash/25 p-3 text-xs text-rose">
          {actionError}
        </Panel>
      )}

      {total === 0 ? (
        <Empty
          title="Nothing installed in this scope"
          hint="Switch to Discover to browse MCP servers, plugins, and agent skills."
        />
      ) : (
        <>
          <section>
            <h3 className="mb-2.5 font-display text-sm font-semibold tracking-tight text-ink">
              {`MCP servers (${mcpServers.length})`}
            </h3>
            {mcpServers.length === 0 ? (
              <Panel className="p-3.5 text-xs text-ink-dim">No MCP servers in this scope.</Panel>
            ) : (
              <div className="flex flex-col divide-y divide-line-soft overflow-hidden rounded-xl border border-line bg-raised">
                {mcpServers.map((srv) => {
                  const key = `mcp:${srv.name}`;
                  const removable = srv.source === "native";
                  return (
                    <div
                      key={`${srv.name}:${srv.source}:${srv.sourcePath}`}
                      className="flex items-center justify-between gap-3 px-3.5 py-2.5"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <PublisherMonogram label={srv.name} seed={`mcp:${srv.name}`} size="sm" />
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="truncate text-sm font-medium text-ink">
                              {srv.name}
                            </span>
                            <Chip tone="neutral">{srv.transport}</Chip>
                            {!removable && <Chip tone="neutral">Read-only</Chip>}
                          </div>
                          <p className="truncate font-mono text-xs text-ink-dim">{srv.endpoint}</p>
                        </div>
                      </div>
                      {removable && (
                        <Button
                          size="xs"
                          tone="rose"
                          disabled={busyKey === key}
                          onClick={() => void removeMcp(srv.name)}
                        >
                          Remove
                        </Button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section>
            <h3 className="mb-2.5 font-display text-sm font-semibold tracking-tight text-ink">
              {`Plugins (${plugins.length})`}
            </h3>
            {plugins.length === 0 ? (
              <Panel className="p-3.5 text-xs text-ink-dim">No plugins in this scope.</Panel>
            ) : (
              <div className="flex flex-col divide-y divide-line-soft overflow-hidden rounded-xl border border-line bg-raised">
                {plugins.map((plugin) => (
                  <div
                    key={plugin.id}
                    className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <PublisherMonogram
                        label={plugin.name}
                        seed={`${plugin.marketplace}:${plugin.name}`}
                        size="sm"
                      />
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-sm font-medium text-ink">
                            {plugin.name}
                          </span>
                          <Chip tone={plugin.enabled ? "signal" : "neutral"}>
                            {plugin.enabled ? "Enabled" : "Disabled"}
                          </Chip>
                          {plugin.version && (
                            <span className="font-mono text-xs text-ink-faint">
                              {plugin.version}
                            </span>
                          )}
                        </div>
                        <p className="truncate text-xs text-ink-dim">{plugin.marketplace}</p>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {plugin.updateAvailable && (
                        <Button
                          size="xs"
                          tone="copper"
                          disabled={busyKey !== null}
                          onClick={() => void runPluginAction(plugin, "upgrade")}
                        >
                          Upgrade
                        </Button>
                      )}
                      <Button
                        size="xs"
                        disabled={busyKey !== null}
                        onClick={() =>
                          void runPluginAction(plugin, plugin.enabled ? "disable" : "enable")
                        }
                      >
                        {plugin.enabled ? "Disable" : "Enable"}
                      </Button>
                      <Button
                        size="xs"
                        tone="rose"
                        disabled={busyKey !== null}
                        onClick={() => void runPluginAction(plugin, "uninstall")}
                      >
                        Remove
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section>
            <h3 className="mb-2.5 font-display text-sm font-semibold tracking-tight text-ink">
              {`Local skills (${skills.length})`}
            </h3>
            {skills.length === 0 ? (
              <Panel className="p-3.5 text-xs text-ink-dim">No local skills in this scope.</Panel>
            ) : (
              <div className="flex flex-col divide-y divide-line-soft overflow-hidden rounded-xl border border-line bg-raised">
                {skills.map((skill) => {
                  const key = `skill:${skill.skillId}`;
                  const managed = skill.origin !== null;
                  return (
                    <div
                      key={`${skill.scope}:${skill.skillId}`}
                      className="flex items-center justify-between gap-3 px-3.5 py-2.5"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <PublisherMonogram
                          label={skill.name}
                          seed={skill.origin?.repo ?? skill.skillId}
                          size="sm"
                        />
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="truncate text-sm font-medium text-ink">
                              {skill.name}
                            </span>
                            {managed ? (
                              <Chip tone="signal">Managed</Chip>
                            ) : (
                              <Chip tone="neutral">Read-only</Chip>
                            )}
                          </div>
                          <p className="truncate text-xs text-ink-dim">
                            {skill.description || skill.dirPath}
                          </p>
                        </div>
                      </div>
                      {managed && (
                        <Button
                          size="xs"
                          tone="rose"
                          disabled={busyKey === key}
                          onClick={() => void removeSkill(skill)}
                        >
                          Remove
                        </Button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
