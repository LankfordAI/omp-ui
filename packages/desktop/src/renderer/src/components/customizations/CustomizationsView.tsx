// Full-pane Customizations Store view (issue #1641).
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  DEFAULT_CUSTOMIZATIONS_SOURCES,
  OFFICIAL_ANTHROPIC_MARKETPLACE_REPO,
  type CustomizationsStatus,
  type GitHubMcpServerItem,
  type OmpPluginCatalogEntry,
  type SkillshareSearchItem,
  type SkillsShFeed,
  type SkillsShItem,
} from "@omp-ui/core/customizations-types";
import { backend, displayMessage } from "../../backend";
import type { SlashCommandInfo } from "../../lib/rpc-types";
import { findRecord, sessionCwd, useStore } from "../../store";
import { Button, ChoiceCapsule, IconButton, IconClose, IconSearch } from "../ui";
import { CategoryDrillDown } from "./CategoryDrillDown";
import { CustomizationDrawer } from "./CustomizationDrawer";
import { DiscoverShelves, type SelectedCustomization } from "./DiscoverShelves";
import { InstalledList } from "./InstalledList";
import { buildInstalledIndex, shortProjectName } from "./shared";
import { SourcesDrawer } from "./SourcesDrawer";

function hasBuiltinCommand(
  commands: readonly SlashCommandInfo[] | undefined,
  name: string,
): boolean {
  return (
    commands?.some(
      (c) =>
        c.source === "builtin" &&
        (c.name === name || (c.aliases?.includes(name) ?? false)),
    ) ?? false
  );
}

/**
 * Resolve the ordered slash commands to reload an idle rpc-ui tab (issue #1814):
 * - omp 19.7.1+ advertises builtin `reload` (alias `refresh`):
 *   - plugin: `["/reload keep"]` (never removed `/reload-plugins`)
 *   - mcp: `["/mcp reload", "/reload"]` (or `["/reload"]` if `/mcp` is not advertised)
 * - omp 19.7.0 (legacy fallback, `refresh` without `reload`):
 *   - plugin: `["/reload-plugins", "/refresh"]` (only if `reload-plugins` is advertised)
 *   - mcp: `["/mcp reload", "/refresh"]`
 */
export function resolveReloadCommands(
  kind: "mcp" | "plugin",
  commands: readonly SlashCommandInfo[] | undefined,
): string[] {
  const hasReload = hasBuiltinCommand(commands, "reload");
  const hasRefresh = hasBuiltinCommand(commands, "refresh");
  if (kind === "plugin") {
    if (hasReload) return ["/reload keep"];
    const cmds: string[] = [];
    if (hasBuiltinCommand(commands, "reload-plugins")) cmds.push("/reload-plugins");
    if (hasRefresh) cmds.push("/refresh");
    return cmds;
  }
  const cmds: string[] = [];
  if (commands === undefined || hasBuiltinCommand(commands, "mcp")) cmds.push("/mcp reload");
  if (hasReload) cmds.push("/reload");
  else if (hasRefresh) cmds.push("/refresh");
  return cmds;
}

export function CustomizationsView() {
  const route = useStore((s) => s.customizationsRoute);
  const scope = useStore((s) => s.customizationsScope);
  const reloadPending = useStore((s) => s.customizationsReloadPending);
  const setRoute = useStore((s) => s.setCustomizationsRoute);
  const setScope = useStore((s) => s.setCustomizationsScope);
  const markReload = useStore((s) => s.markCustomizationsReload);
  const dismissReload = useStore((s) => s.dismissCustomizationsReload);
  const closeCustomizations = useStore((s) => s.closeCustomizations);
  const state = useStore((s) => s.state);
  const tabs = useStore((s) => s.tabs);
  const rpcTabs = useStore((s) => s.rpc);
  const runSlashCommand = useStore((s) => s.runSlashCommand);

  const projects = useMemo(
    () => (state?.projects ?? []).map((p) => p.project.path),
    [state?.projects],
  );

  // Fall back to user scope if the selected project is removed.
  useEffect(() => {
    if (scope.kind === "project" && !projects.includes(scope.projectCwd)) {
      setScope({ kind: "user" });
    }
  }, [scope, projects, setScope]);

  const projectCwd = scope.kind === "project" ? scope.projectCwd : null;

  const [status, setStatus] = useState<CustomizationsStatus | null>(null);
  const [statusKey, setStatusKey] = useState(0);

  const [mcpServers, setMcpServers] = useState<GitHubMcpServerItem[]>([]);
  const [mcpNextCursor, setMcpNextCursor] = useState<string | null>(null);
  const [mcpLoading, setMcpLoading] = useState(false);
  const [mcpLoadingMore, setMcpLoadingMore] = useState(false);
  const [mcpError, setMcpError] = useState<string | null>(null);
  const [mcpNonce, setMcpNonce] = useState(0);

  const [plugins, setPlugins] = useState<OmpPluginCatalogEntry[]>([]);
  const [pluginsLoading, setPluginsLoading] = useState(false);
  const [pluginsError, setPluginsError] = useState<string | null>(null);
  const [pluginsNonce, setPluginsNonce] = useState(0);

  const [skillsFeed, setSkillsFeed] = useState<SkillsShFeed>("all-time");
  const [skills, setSkills] = useState<SkillsShItem[]>([]);
  const [skillsPage, setSkillsPage] = useState(0);
  const [skillsHasMore, setSkillsHasMore] = useState(false);
  const [skillsLoading, setSkillsLoading] = useState(false);
  const [skillsLoadingMore, setSkillsLoadingMore] = useState(false);
  const [skillsError, setSkillsError] = useState<string | null>(null);
  const [skillsNonce, setSkillsNonce] = useState(0);

  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [searchMcpServers, setSearchMcpServers] = useState<GitHubMcpServerItem[]>([]);
  const [searchSkills, setSearchSkills] = useState<SkillsShItem[]>([]);
  const [searchSkillshare, setSearchSkillshare] = useState<SkillshareSearchItem[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);

  const [selected, setSelected] = useState<SelectedCustomization | null>(null);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [connectingOfficial, setConnectingOfficial] = useState(false);
  const [connectOfficialError, setConnectOfficialError] = useState<string | null>(null);
  const [reloadingSessions, setReloadingSessions] = useState(false);
  const [reloadNotice, setReloadNotice] = useState<string | null>(null);

  const sources = status?.sources ?? state?.customizationsSources ?? DEFAULT_CUSTOMIZATIONS_SOURCES;

  // Debounce global search input (250ms).
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  // Escape closes open drawer first before any outer surface.
  useEffect(() => {
    if (selected === null && !sourcesOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      if (selected !== null) setSelected(null);
      else if (sourcesOpen) setSourcesOpen(false);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [selected, sourcesOpen]);

  // Load status.
  useEffect(() => {
    let cancelled = false;
    void backend
      .customizationsStatus(projectCwd)
      .then((res) => {
        if (!cancelled) setStatus(res);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [projectCwd, statusKey]);

  // Load GitHub MCP feed.
  useEffect(() => {
    if (!sources.githubMcp) {
      setMcpServers([]);
      setMcpNextCursor(null);
      setMcpError(null);
      return;
    }
    let cancelled = false;
    setMcpLoading(true);
    setMcpError(null);
    void backend
      .customizationsBrowseGithubMcp({ limit: 30, refresh: mcpNonce > 0 })
      .then((page) => {
        if (cancelled) return;
        setMcpServers(page.servers);
        setMcpNextCursor(page.nextCursor);
      })
      .catch((err) => {
        if (!cancelled) setMcpError(displayMessage(err));
      })
      .finally(() => {
        if (!cancelled) setMcpLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [sources.githubMcp, mcpNonce]);

  // Load plugin catalog.
  useEffect(() => {
    let cancelled = false;
    setPluginsLoading(true);
    setPluginsError(null);
    void backend
      .customizationsDiscoverPlugins({ projectCwd, refresh: pluginsNonce > 0 })
      .then((list) => {
        if (!cancelled) setPlugins(list);
      })
      .catch((err) => {
        if (!cancelled) setPluginsError(displayMessage(err));
      })
      .finally(() => {
        if (!cancelled) setPluginsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectCwd, pluginsNonce, statusKey]);

  // Load skills.sh feed.
  useEffect(() => {
    if (!sources.skillsSh) {
      setSkills([]);
      setSkillsHasMore(false);
      setSkillsError(null);
      return;
    }
    let cancelled = false;
    setSkillsLoading(true);
    setSkillsError(null);
    setSkillsPage(0);
    void backend
      .customizationsBrowseSkillsSh({ feed: skillsFeed, page: 0, limit: 30, refresh: skillsNonce > 0 })
      .then((res) => {
        if (cancelled) return;
        setSkills(res.skills);
        setSkillsHasMore(res.hasMore);
      })
      .catch((err) => {
        if (!cancelled) setSkillsError(displayMessage(err));
      })
      .finally(() => {
        if (!cancelled) setSkillsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [sources.skillsSh, skillsFeed, skillsNonce]);

  // Global search across all enabled sources in parallel.
  useEffect(() => {
    if (!debouncedSearch) {
      setSearchMcpServers([]);
      setSearchSkills([]);
      setSearchSkillshare([]);
      setSearchLoading(false);
      return;
    }
    let cancelled = false;
    setSearchLoading(true);
    const tasks: Promise<void>[] = [];
    if (sources.githubMcp) {
      tasks.push(
        backend
          .customizationsBrowseGithubMcp({ search: debouncedSearch, limit: 30 })
          .then((page) => {
            if (!cancelled) setSearchMcpServers(page.servers);
          })
          .catch(() => {
            if (!cancelled) setSearchMcpServers([]);
          }),
      );
    } else {
      setSearchMcpServers([]);
    }
    if (sources.skillsSh) {
      tasks.push(
        backend
          .customizationsBrowseSkillsSh({ search: debouncedSearch, limit: 30 })
          .then((page) => {
            if (!cancelled) setSearchSkills(page.skills);
          })
          .catch(() => {
            if (!cancelled) setSearchSkills([]);
          }),
      );
    } else {
      setSearchSkills([]);
    }
    if (sources.skillshare) {
      tasks.push(
        backend
          .customizationsBrowseSkillshare({ query: debouncedSearch, projectCwd })
          .then((res) => {
            if (!cancelled) setSearchSkillshare(res.items);
          })
          .catch(() => {
            if (!cancelled) setSearchSkillshare([]);
          }),
      );
    } else {
      setSearchSkillshare([]);
    }
    void Promise.all(tasks).finally(() => {
      if (!cancelled) setSearchLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [debouncedSearch, sources.githubMcp, sources.skillsSh, sources.skillshare, projectCwd]);

  const loadMoreMcp = useCallback(() => {
    if (!mcpNextCursor || mcpLoadingMore) return;
    setMcpLoadingMore(true);
    setMcpError(null);
    void backend
      .customizationsBrowseGithubMcp({ cursor: mcpNextCursor, limit: 30 })
      .then((page) => {
        setMcpServers((prev) => [...prev, ...page.servers]);
        setMcpNextCursor(page.nextCursor);
      })
      .catch((err) => {
        setMcpError(displayMessage(err));
      })
      .finally(() => setMcpLoadingMore(false));
  }, [mcpNextCursor, mcpLoadingMore]);

  const loadMoreSkills = useCallback(() => {
    if (!skillsHasMore || skillsLoadingMore) return;
    const nextPage = skillsPage + 1;
    setSkillsLoadingMore(true);
    setSkillsError(null);
    void backend
      .customizationsBrowseSkillsSh({ feed: skillsFeed, page: nextPage, limit: 30 })
      .then((res) => {
        setSkills((prev) => [...prev, ...res.skills]);
        setSkillsPage(nextPage);
        setSkillsHasMore(res.hasMore);
      })
      .catch((err) => {
        setSkillsError(displayMessage(err));
      })
      .finally(() => setSkillsLoadingMore(false));
  }, [skillsHasMore, skillsLoadingMore, skillsPage, skillsFeed]);

  const connectOfficial = useCallback(() => {
    setConnectingOfficial(true);
    setConnectOfficialError(null);
    void backend
      .customizationsManageMarketplace({
        action: "add",
        target: OFFICIAL_ANTHROPIC_MARKETPLACE_REPO,
        projectCwd,
      })
      .then(() => {
        setStatusKey((k) => k + 1);
        setPluginsNonce((n) => n + 1);
      })
      .catch((err) => {
        const msg = displayMessage(err);
        if (/already exists/i.test(msg)) {
          setStatusKey((k) => k + 1);
          setPluginsNonce((n) => n + 1);
          return;
        }
        setConnectOfficialError(msg);
      })
      .finally(() => setConnectingOfficial(false));
  }, [projectCwd]);

  const handleMutated = useCallback(
    (info: { kind: "mcp" | "plugin" | "skill"; needsRestart: boolean; summary: string }) => {
      setStatusKey((k) => k + 1);
      setReloadNotice(null);
      markReload(info);
    },
    [markReload],
  );

  const reloadLiveSessions = useCallback(async () => {
    if (!reloadPending || reloadPending.needsRestart || reloadPending.kind === "skill") return;
    setReloadingSessions(true);
    setReloadNotice(null);
    const manualHint =
      reloadPending.kind === "mcp" ? "/mcp reload then /reload" : "/reload keep";
    let reloaded = 0;
    let skippedBusy = 0;
    let skippedTerminal = 0;
    let skippedUnsupported = 0;

    for (const tab of tabs) {
      const record = findRecord(state, tab.tabId);
      if (!record || record.live !== "live") continue;
      if (projectCwd !== null && sessionCwd(record) !== projectCwd) continue;
      if (tab.mode !== "rpc-ui") {
        // Terminal tabs have no idle/busy turn signal, so avoid injecting
        // slash commands mid-operation into an interactive PTY.
        skippedTerminal += 1;
        continue;
      }
      const rpc = rpcTabs[tab.tabId];
      if (rpc?.session.isStreaming || rpc?.status === "running") {
        skippedBusy += 1;
        continue;
      }
      // Send only builtin commands this tab advertises so forwardSlashCommand
      // can never emit a removed command string as a literal user prompt (#1814).
      const cmds = resolveReloadCommands(reloadPending.kind, rpc?.commands);
      if (cmds.length === 0) {
        skippedUnsupported += 1;
        continue;
      }
      for (const cmd of cmds) {
        await runSlashCommand(tab.tabId, cmd).catch(() => {});
      }
      reloaded += 1;
    }

    setReloadingSessions(false);
    if (skippedBusy > 0 || skippedTerminal > 0 || skippedUnsupported > 0) {
      const parts: string[] = [];
      if (skippedBusy > 0) {
        parts.push(`${skippedBusy} busy session${skippedBusy === 1 ? "" : "s"} skipped`);
      }
      if (skippedTerminal > 0) {
        parts.push(
          `${skippedTerminal} terminal session${skippedTerminal === 1 ? "" : "s"} skipped (run ${manualHint} manually)`,
        );
      }
      if (skippedUnsupported > 0) {
        parts.push(
          `${skippedUnsupported} session${skippedUnsupported === 1 ? "" : "s"} without a reload command skipped`,
        );
      }
      setReloadNotice(
        `Reloaded ${reloaded} idle session${reloaded === 1 ? "" : "s"}; ${parts.join("; ")}.`,
      );
    } else {
      dismissReload();
    }
  }, [reloadPending, tabs, state, projectCwd, rpcTabs, runSlashCommand, dismissReload]);

  const topTab = route.kind === "installed" ? "installed" : "discover";
  const installedIndex = useMemo(() => buildInstalledIndex(status, scope), [status, scope]);
  const scopeTooltip = scope.kind === "project" ? scope.projectCwd : "Global (user)";

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface text-ink">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-line chrome-void px-5 py-2.5">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="font-display text-sm font-semibold tracking-tight text-ink">
            Customizations
          </h1>
          <ChoiceCapsule
            label="Customizations view"
            value={topTab}
            onChange={(next) =>
              setRoute(next === "installed" ? { kind: "installed" } : { kind: "discover" })
            }
            options={[
              { value: "discover", label: "Discover" },
              {
                value: "installed",
                label: (
                  <span className="inline-flex items-center gap-1.5">
                    <span>Installed</span>
                    {status !== null && (
                      <span className="rounded bg-sunken px-1 font-mono text-[11px] tabular-nums text-ink-mid">
                        {installedIndex.total}
                      </span>
                    )}
                  </span>
                ),
              },
            ]}
          />
          <select
            aria-label="Customization scope"
            title={scopeTooltip}
            value={scope.kind === "user" ? "__user__" : scope.projectCwd}
            onChange={(e) => {
              const v = e.target.value;
              setScope(
                v === "__user__" ? { kind: "user" } : { kind: "project", projectCwd: v },
              );
            }}
            className="h-7 max-w-52 rounded-md border border-line bg-raised px-2 text-xs text-ink focus:border-line-strong focus:outline-none"
          >
            <option value="__user__">Global (user)</option>
            {projects.map((p) => (
              <option key={p} value={p} title={p}>
                {shortProjectName(p)}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-2">
          <div className="relative">
            <IconSearch className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-faint" />
            <input
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search MCP servers, plugins, skills…"
              aria-label="Search customizations"
              className="h-7 w-64 rounded-md border border-line bg-raised pl-7.5 pr-2.5 text-xs text-ink placeholder:text-ink-faint focus:border-line-strong focus:outline-none"
            />
          </div>
          <Button size="xs" onClick={() => setSourcesOpen(true)}>
            Sources
          </Button>
          <IconButton label="Close customizations" onClick={closeCustomizations}>
            <IconClose />
          </IconButton>
        </div>
      </header>

      {reloadPending !== null && (
        <div className="shrink-0 border-b border-copper-dim/50 bg-copper-wash/60 px-5 py-2.5">
          <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 text-xs text-ink">
              <span className="font-medium">{reloadPending.summary}.</span>{" "}
              {reloadPending.needsRestart || reloadPending.kind === "skill"
                ? "Restart live sessions to apply this change."
                : "Reload idle live sessions in this scope to pick up the change."}
              {reloadNotice && <span className="ml-2 text-ink-dim">{reloadNotice}</span>}
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {!reloadPending.needsRestart && reloadPending.kind !== "skill" && (
                <Button
                  size="xs"
                  variant="solid"
                  tone="copper"
                  disabled={reloadingSessions}
                  onClick={() => void reloadLiveSessions()}
                >
                  {reloadingSessions ? "Reloading…" : "Reload live sessions"}
                </Button>
              )}
              <Button size="xs" variant="ghost" onClick={dismissReload}>
                Dismiss
              </Button>
            </div>
          </div>
        </div>
      )}

      <main className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
        {debouncedSearch.length === 0 && route.kind === "installed" ? (
          <InstalledList status={status} scope={scope} onMutated={handleMutated} />
        ) : debouncedSearch.length === 0 && route.kind === "section" ? (
          <CategoryDrillDown
            section={route.section}
            projectCwd={projectCwd}
            installed={installedIndex}
            mcpServers={mcpServers}
            mcpNextCursor={mcpNextCursor}
            mcpLoadingMore={mcpLoadingMore}
            mcpError={mcpError}
            onLoadMoreMcp={loadMoreMcp}
            skills={skills}
            skillsFeed={skillsFeed}
            skillsHasMore={skillsHasMore}
            skillsLoadingMore={skillsLoadingMore}
            skillsError={skillsError}
            onChangeSkillsFeed={setSkillsFeed}
            onLoadMoreSkills={loadMoreSkills}
            plugins={plugins}
            onBack={() => setRoute({ kind: "discover" })}
            onSelect={setSelected}
          />
        ) : (
          <DiscoverShelves
            sources={sources}
            installed={installedIndex}
            officialMarketplaceConnected={status?.officialMarketplaceConnected ?? true}
            connectingOfficial={connectingOfficial}
            connectOfficialError={connectOfficialError}
            onConnectOfficial={connectOfficial}
            onOpenSources={() => setSourcesOpen(true)}
            searchQuery={debouncedSearch}
            mcpServers={mcpServers}
            mcpLoading={mcpLoading}
            mcpError={mcpError}
            onRetryMcp={() => setMcpNonce((n) => n + 1)}
            plugins={plugins}
            pluginsLoading={pluginsLoading}
            pluginsError={pluginsError}
            onRetryPlugins={() => setPluginsNonce((n) => n + 1)}
            skills={skills}
            skillsLoading={skillsLoading}
            skillsError={skillsError}
            onRetrySkills={() => setSkillsNonce((n) => n + 1)}
            searchMcpServers={searchMcpServers}
            searchSkills={searchSkills}
            searchSkillshare={searchSkillshare}
            searchLoading={searchLoading}
            onSelect={setSelected}
            onOpenSection={(section) => setRoute({ kind: "section", section })}
          />
        )}
      </main>
      {selected !== null && (
        <CustomizationDrawer
          selection={selected}
          scope={scope}
          status={status}
          projects={projects}
          onClose={() => setSelected(null)}
          onMutated={handleMutated}
        />
      )}

      {sourcesOpen && (
        <SourcesDrawer
          sources={sources}
          marketplaces={status?.marketplaces ?? []}
          projectCwd={projectCwd}
          onClose={() => setSourcesOpen(false)}
          onUpdated={() => {
            setStatusKey((k) => k + 1);
            setPluginsNonce((n) => n + 1);
          }}
        />
      )}
    </div>
  );
}
