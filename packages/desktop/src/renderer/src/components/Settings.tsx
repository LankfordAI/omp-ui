import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import type { OmpSettingValue, ProjectRecord } from "@omp-ui/core/types";
import { displayMessage } from "../backend";
import { cn } from "../lib/cn";
import { useTranscriptScale } from "../lib/text-scale";
import { findInstance, useStore } from "../store";
import { Button, Chip, ChoiceCapsule, Empty, IconButton, IconClose, IconSearch, Modal } from "./ui";
import { AppearanceDomain } from "./settings/AppearanceDomain";
import { ArtifactsFooter } from "./settings/ArtifactsPage";
import { CapabilitiesDomain } from "./settings/CapabilitiesDomain";
import {
  SETTINGS_DOMAINS,
  SETTINGS_DOMAIN_BY_ID,
  SETTINGS_DOMAIN_GROUPS,
  CHAT_SCOPE_CWD,
  projectSubTabsForDomain,
  projectVisibleDomains,
  resolveGlobalSettingsRoute,
  type SettingsDomainId,
  type SettingsScope,
  type SettingsSubTabSpec,
  type SettingsTarget,
} from "./settings/catalog";
import { CouncilFooter } from "./settings/CouncilPage";
import { ExperimentalFooter } from "./settings/ExperimentalPage";
import { GeneralFooter } from "./settings/GeneralPage";
import { MemoryDomain } from "./settings/MemoryDomain";
import { MemoryFooter } from "./settings/MemoryPage";
import { ModelsDomain } from "./settings/ModelsDomain";
import { NetworkDomain } from "./settings/NetworkDomain";
import { PeopleDomain } from "./settings/PeopleDomain";
import { OmpFooter, ROW_HINTS } from "./settings/OmpPage";
import type { DomainViewContext } from "./settings/omp-helpers";
import { ProvidersFooter } from "./settings/ProvidersPage";
import { RemoteFooter } from "./settings/RemotePage";
import { RemoteInstancesFooter } from "./settings/RemoteInstancesPage";
import { RoutinesFooter } from "./settings/RoutinesPage";
import { Row, SettingControl, layerBadge } from "./settings/rows";
import { SafetyDomain } from "./settings/SafetyDomain";
import {
  buildSearchIndex,
  countProjectOverrides,
  filterSearchItems,
  type SearchableSettingItem,
} from "./settings/search-index";
import { SessionsDomain } from "./settings/SessionsDomain";
import { SwarmFooter } from "./settings/SwarmPage";
import { SystemDomain } from "./settings/SystemDomain";
import type { FooterContext, Load } from "./settings/types";
import { UpdatesFooter } from "./settings/UpdatesPage";

/**
 * Encodes a (projectCwd, instanceId) pair into one native <select> option value.
 * Null instanceId uses the prefix `local:`; remote uses `remote:<id>:`.
 */
function encodeProjectOption(projectCwd: string, instanceId: string | null): string {
  return instanceId === null ? `local:${projectCwd}` : `remote:${instanceId}:${projectCwd}`;
}

function decodeProjectOption(raw: string): { projectCwd: string; instanceId: string | null } {
  if (raw.startsWith("local:")) {
    return { projectCwd: raw.slice("local:".length), instanceId: null };
  }
  const rest = raw.slice("remote:".length);
  const sep = rest.indexOf(":");
  if (sep < 0) return { projectCwd: rest, instanceId: null };
  return { instanceId: rest.slice(0, sep), projectCwd: rest.slice(sep + 1) };
}

/**
 * The synthetic ProjectRecord for the Chat scope (issue #1579): a stable
 * object so downstream memos don't churn when "Chat" is picked in the project
 * selector. Only `path` and `name` carry meaning; every other field sits at
 * its empty default because chats have no project state to show.
 */
const CHAT_SCOPE_PROJECT: ProjectRecord = {
  path: CHAT_SCOPE_CWD,
  name: "Chat",
  addedAt: "",
  lastModel: null,
  lastThinkingLevel: null,
  lastAdvisor: null,
  lastAdvisorModel: null,
  defaultModel: null,
  defaultAdvisorModel: null,
  browserClock: false,
  councilRoster: null,
  knowledgeHome: null,
  repositoryKey: null,
  icon: null,
};

function renderDomainBody(domain: SettingsDomainId, ctx: DomainViewContext): ReactNode {
  switch (domain) {
    case "sessions":
      return <SessionsDomain ctx={ctx} />;
    case "appearance":
      return <AppearanceDomain ctx={ctx} />;
    case "models":
      return <ModelsDomain ctx={ctx} />;
    case "safety":
      return <SafetyDomain ctx={ctx} />;
    case "memory":
      return <MemoryDomain ctx={ctx} />;
    case "features":
      return <CapabilitiesDomain ctx={ctx} />;
    case "network":
      return <NetworkDomain ctx={ctx} />;
    case "people":
      return <PeopleDomain ctx={ctx} />;
    case "system":
      return <SystemDomain ctx={ctx} />;
  }
}

function renderContextFooter(
  target: SettingsTarget,
  footerCtx: FooterContext,
  project: ProjectRecord | null,
  isRemote: boolean,
): ReactNode {
  if (target.scope === "project") {
    if (project === null) return null;
    if (target.domain === "safety" && target.subTab === "mcp") {
      return (
        <p>
          Project MCP overrides are stored in omp-ui (never editing{" "}
          <span className="font-mono">.omp/mcp.json</span> or repository files) and apply to new sessions in this project.
        </p>
      );
    }
    if (target.domain === "safety" && (target.subTab === "skills" || target.subTab === "tools" || target.subTab === "approval")) {
      return (
        <p>
          Project overrides write{" "}
          <span className="font-mono">{project.path}/.omp/config.yml</span>
          {isRemote ? " on the owning host." : " and take precedence over Global settings."}
        </p>
      );
    }
    if (target.domain === "models" && target.subTab === "subagents") {
      return (
        <p>
          Project overrides write{" "}
          <span className="font-mono">{project.path}/.omp/config.yml</span> and take precedence over Global settings.
        </p>
      );
    }
    return (
      <p>
        Project settings for <span className="font-medium text-ink-mid">{project.name}</span> (
        <span className="font-mono">{project.path}</span>).
      </p>
    );
  }

  switch (target.domain) {
    case "sessions":
      if (target.subTab === "context") return <OmpFooter {...footerCtx} />;
      return <GeneralFooter />;
    case "appearance":
      return null;
    case "models":
      if (target.subTab === "providers" || target.subTab === "all") {
        return <ProvidersFooter {...footerCtx} />;
      }
      return <OmpFooter {...footerCtx} />;
    case "safety":
      if (target.subTab === "mcp") {
        return (
          <p>
            Global MCP preferences are saved locally in omp-ui and apply to new sessions.
          </p>
        );
      }
      if (target.subTab === "host-access") return <GeneralFooter />;
      return <OmpFooter {...footerCtx} />;
    case "memory":
      if (target.subTab === "memory") return <MemoryFooter {...footerCtx} />;
      return null;
    case "features":
      if (target.subTab === "experimental") return <ExperimentalFooter />;
      if (target.subTab === "routines-artifacts") {
        return target.focusKey === "artifacts" ? <ArtifactsFooter /> : <RoutinesFooter />;
      }
      return target.focusKey === "swarm" ? <SwarmFooter /> : <CouncilFooter />;
    case "network":
      if (target.subTab === "remote-instances") return <RemoteInstancesFooter />;
      if (target.subTab === "webhooks") return null;
      return <RemoteFooter />;
    case "system":
      if (target.subTab === "updates") return <UpdatesFooter />;
      return null;
  }
}

export function Settings() {
  const state = useStore((s) => s.state);
  const settingsPage = useStore((s) => s.settingsPage);
  const storedTarget = useStore((s) => s.settingsTarget);
  const setSettingsTarget = useStore((s) => s.setSettingsTarget);
  const setSettingsScope = useStore((s) => s.setSettingsScope);
  const setSettingsProject = useStore((s) => s.setSettingsProject);
  const closeSettings = useStore((s) => s.closeSettings);
  const readOmpSettings = useStore((s) => s.readOmpSettings);
  const writeOmpSetting = useStore((s) => s.writeOmpSetting);
  const tabs = useStore((s) => s.tabs);
  const activeTabId = useStore((s) => s.activeTabId);

  const anyLive = useStore(
    (s) =>
      s.state?.projects.some((g) => g.sessions.some((x) => x.live === "live")) ?? false,
  );

  // Tests sometimes set `settingsPage` directly without calling `openSettings()`.
  // Synthesize a canonical target from `settingsPage` whenever `settingsTarget` is absent.
  const target: SettingsTarget = useMemo(() => {
    if (storedTarget !== null) return storedTarget;
    const resolved = resolveGlobalSettingsRoute(settingsPage ?? "general");
    const firstLocal = state?.projects[0]?.project.path ?? null;
    return {
      scope: "global",
      domain: resolved.domain,
      subTab: resolved.subTab,
      projectCwd: firstLocal,
      instanceId: null,
      focusKey: resolved.focusKey,
    };
  }, [storedTarget, settingsPage, state?.projects]);

  // All registered projects across this computer and joined remote instances.
  const localProjects = useMemo(
    () => (state?.projects ?? []).map((g) => g.project),
    [state?.projects],
  );
  const remoteGroups = useMemo(
    () =>
      (state?.remoteInstances ?? [])
        .filter((r) => r.projects.length > 0)
        .map((r) => ({
          id: r.id,
          nickname: r.nickname,
          projects: r.projects.map((g) => g.project),
        })),
    [state?.remoteInstances],
  );
  const totalProjectCount =
    localProjects.length + remoteGroups.reduce((sum, g) => sum + g.projects.length, 0);

  // Resolve the selected ProjectRecord for Project scope (or pre-seeded remember target).
  const resolvedProject: ProjectRecord | null = useMemo(() => {
    if (target.projectCwd === null) return null;
    // The Chat scope (issue #1579) is synthetic: a stable stand-in record so
    // the auto-close effect sees a resolved target and the footer/panels have
    // a record shape, with no real project state behind it.
    if (target.projectCwd === CHAT_SCOPE_CWD && target.instanceId === null) {
      return CHAT_SCOPE_PROJECT;
    }
    const groups =
      target.instanceId === null
        ? state?.projects
        : findInstance(state, target.instanceId)?.projects;
    return groups?.find((g) => g.project.path === target.projectCwd)?.project ?? null;
  }, [state, target.projectCwd, target.instanceId]);

  // Auto-close or fall back if the selected project disappears while in Project scope.
  useEffect(() => {
    if (target.scope !== "project") return;
    if (resolvedProject !== null) return;
    if (target.openedForProject || totalProjectCount === 0) {
      closeSettings();
    } else {
      setSettingsScope("global");
    }
  }, [target.scope, target.openedForProject, resolvedProject, totalProjectCount, closeSettings, setSettingsScope]);

  const isRemoteProject = target.scope === "project" && target.instanceId !== null;
  // The Chat scope (issue #1579): a synthetic Project-scope target whose tool
  // switches write the registry's chat-only map, never an .omp/config.yml.
  const isChatScope =
    target.scope === "project" &&
    target.instanceId === null &&
    target.projectCwd === CHAT_SCOPE_CWD;
  const councilEnabled = state?.councilEnabled === true;
  const swarmEnabled = isRemoteProject
    ? findInstance(state, target.instanceId)?.swarmEnabled === true
    : state?.swarmEnabled === true;

  // Effective local project cwd for readOmpSettings (null for remote projects or no focus).
  const focusedTabProjectCwd =
    tabs.find((t) => t.tabId === activeTabId && t.instanceId === null)?.projectCwd ?? null;
  const effectiveOmpProjectCwd =
    target.scope === "project"
      ? target.instanceId === null
        ? // The Chat sentinel is not a path: read the neutral/global snapshot.
          target.projectCwd === CHAT_SCOPE_CWD
          ? null
          : target.projectCwd
        : null
      : focusedTabProjectCwd;

  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [reloadKey, setReloadKey] = useState(0);
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const [writeError, setWriteError] = useState<string | null>(null);
  const gen = useRef(0);

  // Header search & filter state (modal-local).
  const [query, setQuery] = useState("");
  const [onlyModified, setOnlyModified] = useState(false);
  const [onlyOmp, setOnlyOmp] = useState(false);
  const [searchDomainFilter, setSearchDomainFilter] = useState<SettingsDomainId | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const subTabRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  // Clear remote-inapplicable omp filter when switching to a remote project.
  useEffect(() => {
    if (isRemoteProject && onlyOmp) setOnlyOmp(false);
  }, [isRemoteProject, onlyOmp]);

  useEffect(() => {
    const g = ++gen.current;
    setLoad({ status: "loading" });
    readOmpSettings(effectiveOmpProjectCwd).then(
      (snapshot) => {
        if (g === gen.current) setLoad({ status: "loaded", snapshot });
      },
      (err: unknown) => {
        if (g === gen.current) setLoad({ status: "error", message: displayMessage(err) });
      },
    );
  }, [readOmpSettings, effectiveOmpProjectCwd, reloadKey]);

  // Scroll jump target into view when focusKey changes.
  useEffect(() => {
    if (!target.focusKey) return;
    const body = bodyRef.current;
    if (!body) return;
    const el = body.querySelector<HTMLElement>(`[data-setting-id="${CSS.escape(target.focusKey)}"]`);
    el?.scrollIntoView?.({ block: "nearest" });
  }, [target.domain, target.subTab, target.scope, target.focusKey]);

  // Scoped `/` hotkey to focus search, and `Escape` to clear search before closing modal.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const targetEl = event.target instanceof Element ? event.target : null;
      if (targetEl?.closest("[data-key-recorder]")) return;

      if (event.key === "Escape" && query.trim() !== "") {
        // Intercept before Modal's capture listener closes the whole dialog.
        event.preventDefault();
        event.stopImmediatePropagation();
        setQuery("");
        setSearchDomainFilter(null);
        return;
      }

      if (
        event.key === "/" &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        targetEl !== null &&
        !targetEl.matches("input, textarea, select, [contenteditable='true']")
      ) {
        event.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [query]);

  const commit = (key: string, value: OmpSettingValue): void => {
    setPendingKey(key);
    writeOmpSetting(key, value)
      .then(
        () => {
          setWriteError(null);
          setReloadKey((k) => k + 1);
        },
        (err: unknown) => setWriteError(displayMessage(err)),
      )
      .finally(() => setPendingKey(null));
  };

  const retry = (): void => setReloadKey((k) => k + 1);

  const snapshot = load.status === "loaded" ? load.snapshot : null;
  const agentDir = snapshot?.agentDir ?? null;

  // Determine visible domains and sub-tabs for the active scope.
  const projectOpts = useMemo(
    () => ({ isRemote: isRemoteProject, councilEnabled, swarmEnabled, isChat: isChatScope }),
    [isRemoteProject, councilEnabled, swarmEnabled, isChatScope],
  );

  const visibleDomains = useMemo(
    () =>
      target.scope === "global"
        ? SETTINGS_DOMAINS
        : projectVisibleDomains(projectOpts),
    [target.scope, projectOpts],
  );

  const activeDomainSpec =
    visibleDomains.find((d) => d.id === target.domain) ??
    visibleDomains[0] ??
    SETTINGS_DOMAIN_BY_ID.sessions;

  const subTabs: readonly SettingsSubTabSpec[] = useMemo(() => {
    if (target.scope === "global") return activeDomainSpec.globalSubTabs;
    return projectSubTabsForDomain(activeDomainSpec.id, projectOpts);
  }, [target.scope, activeDomainSpec, projectOpts]);

  const activeSubTab = subTabs.some((t) => t.id === target.subTab)
    ? target.subTab
    : (subTabs[0]?.id ?? "all");

  // Search index & live filtering.
  const filtering = query.trim() !== "" || onlyModified || onlyOmp;
  const transcriptScale = useTranscriptScale();
  const allSearchItems = useMemo(
    () =>
      buildSearchIndex(target.scope, {
        state,
        snapshot,
        project: resolvedProject,
        isRemote: isRemoteProject,
        councilEnabled,
        swarmEnabled,
        transcriptScale,
      }),
    [
      target.scope,
      state,
      snapshot,
      resolvedProject,
      isRemoteProject,
      councilEnabled,
      swarmEnabled,
      transcriptScale,
    ],
  );
  const matchedUnscoped = useMemo(
    () =>
      filtering
        ? filterSearchItems(allSearchItems, {
            query,
            onlyModified,
            onlyOmp,
          })
        : [],
    [filtering, allSearchItems, query, onlyModified, onlyOmp],
  );

  const domainHitCounts = useMemo(() => {
    const counts: Partial<Record<SettingsDomainId, number>> = {};
    for (const item of matchedUnscoped) {
      counts[item.domain] = (counts[item.domain] ?? 0) + 1;
    }
    return counts;
  }, [matchedUnscoped]);

  const filteredResults = useMemo(
    () =>
      searchDomainFilter === null
        ? matchedUnscoped
        : matchedUnscoped.filter((item) => item.domain === searchDomainFilter),
    [matchedUnscoped, searchDomainFilter],
  );

  const overrideCount = useMemo(
    () =>
      countProjectOverrides(
        resolvedProject,
        target.instanceId === null ? snapshot : null,
        target.instanceId !== null,
        isChatScope ? state?.chatHostToolOverrides : undefined,
      ),
    [resolvedProject, snapshot, target.instanceId, isChatScope, state?.chatHostToolOverrides],
  );

  const selectDomain = (domainId: SettingsDomainId): void => {
    if (filtering) {
      setSearchDomainFilter((cur) => (cur === domainId ? null : domainId));
      return;
    }
    const spec = SETTINGS_DOMAIN_BY_ID[domainId];
    const nextSubTab =
      target.scope === "global"
        ? spec.defaultGlobalSubTab
        : (projectSubTabsForDomain(domainId, projectOpts)[0]?.id ?? "mcp");
    setSettingsTarget({
      ...target,
      domain: domainId,
      subTab: nextSubTab,
      focusKey: undefined,
    });
  };

  const selectSubTab = (subTabId: string): void => {
    setSettingsTarget({
      ...target,
      domain: activeDomainSpec.id,
      subTab: subTabId,
      focusKey: undefined,
    });
  };

  const onSubTabKeyDown = (event: ReactKeyboardEvent): void => {
    const index = subTabs.findIndex((t) => t.id === activeSubTab);
    const count = subTabs.length;
    if (count === 0) return;
    const nextIdx =
      event.key === "ArrowRight"
        ? (index + 1) % count
        : event.key === "ArrowLeft"
          ? (index + count - 1) % count
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? count - 1
              : null;
    if (nextIdx === null) return;
    event.preventDefault();
    const next = subTabs[nextIdx]!;
    selectSubTab(next.id);
    subTabRefs.current[next.id]?.focus();
  };

  const jumpToItem = (item: SearchableSettingItem): void => {
    setQuery("");
    setOnlyModified(false);
    setOnlyOmp(false);
    setSearchDomainFilter(null);
    setSettingsTarget({
      ...target,
      scope: item.scope,
      domain: item.domain,
      subTab: item.subTab,
      focusKey: item.id,
    });
  };

  // If opened for a project that just disappeared, render nothing while the auto-close effect runs.
  if (target.scope === "project" && resolvedProject === null) {
    return null;
  }

  const domainCtx: DomainViewContext = {
    load,
    projectCwd: effectiveOmpProjectCwd,
    project: resolvedProject,
    instanceId: target.scope === "project" ? target.instanceId : null,
    pendingKey,
    writeError,
    commit,
    retry,
    revision: reloadKey,
    subTab: activeSubTab,
    scope: target.scope,
  };

  const footerNode = !filtering
    ? renderContextFooter(
        { ...target, domain: activeDomainSpec.id, subTab: activeSubTab },
        { agentDir, anyLive },
        resolvedProject,
        isRemoteProject,
      )
    : null;

  const projectOptionValue =
    target.projectCwd !== null
      ? encodeProjectOption(target.projectCwd, target.instanceId)
      : "";

  return (
    <Modal onClose={closeSettings} width="w-[56rem]" labelledBy="settings-title">
      <section className="settings-surface flex h-[min(78vh,760px)] max-h-full flex-col">
        <header className="settings-header flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-4 py-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <h2
              id="settings-title"
              className="font-display text-lg font-semibold tracking-tight text-ink"
            >
              Settings
            </h2>
            <ChoiceCapsule<SettingsScope>
              label="Settings scope"
              value={target.scope}
              options={[
                { value: "global", label: "Global" },
                {
                  value: "project",
                  label: (
                    <span className="inline-flex items-center gap-1">
                      <span>Project</span>
                      {overrideCount > 0 && (
                        <span className="rounded bg-copper-wash px-1 font-mono text-[10px] leading-4 text-copper">
                          {overrideCount}
                        </span>
                      )}
                    </span>
                  ),
                },
              ]}
              onChange={(scope) => {
                setQuery("");
                setOnlyModified(false);
                setOnlyOmp(false);
                setSearchDomainFilter(null);
                setSettingsScope(scope);
              }}
            />

            {target.scope === "project" && (
              <select
                aria-label="Project"
                value={projectOptionValue}
                onChange={(e) => {
                  const next = decodeProjectOption(e.target.value);
                  setSettingsProject(next.projectCwd, next.instanceId);
                }}
                className="h-7 max-w-44 truncate rounded-md border border-line bg-raised px-2 text-xs text-ink transition-colors focus:border-ink-mid"
              >
                {localProjects.map((p) => (
                  <option key={`local:${p.path}`} value={encodeProjectOption(p.path, null)}>
                    {p.name}
                  </option>
                ))}
                {/* The synthetic Chat scope (issue #1579): chats' tool gates, local host only. */}
                <option value={encodeProjectOption(CHAT_SCOPE_CWD, null)}>Chat</option>
                {remoteGroups.map((group) => (
                  <optgroup key={group.id} label={group.nickname}>
                    {group.projects.map((p) => (
                      <option
                        key={`remote:${group.id}:${p.path}`}
                        value={encodeProjectOption(p.path, group.id)}
                      >
                        {p.name}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            )}
          </div>

          <div className="settings-header-controls ml-auto flex items-center gap-1.5">
            <Button
              size="xs"
              variant="outline"
              selected={onlyModified}
              onClick={() => setOnlyModified((v) => !v)}
              title={
                target.scope === "project"
                  ? "Show only settings overridden on this project"
                  : "Show only settings changed from default"
              }
            >
              {target.scope === "project" ? "Overrides" : "Modified"}
            </Button>

            {!isRemoteProject && (
              <Button
                size="xs"
                variant="outline"
                selected={onlyOmp}
                onClick={() => setOnlyOmp((v) => !v)}
                title="Show only settings backed by omp config"
              >
                omp
              </Button>
            )}

            <div className="relative flex items-center">
              <IconSearch className="pointer-events-none absolute left-2 size-3.5 text-ink-faint" />
              <input
                ref={searchInputRef}
                type="search"
                aria-label="Search settings"
                placeholder="Search settings…"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  if (e.target.value.trim() === "") setSearchDomainFilter(null);
                }}
                className="h-7 w-52 rounded-md border border-line bg-sunken pl-7 pr-7 text-xs text-ink placeholder:text-ink-faint focus:border-ink-mid"
              />
              {query !== "" ? (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => {
                    setQuery("");
                    setSearchDomainFilter(null);
                    searchInputRef.current?.focus();
                  }}
                  className="absolute right-1.5 grid size-4 place-items-center rounded text-ink-faint hover:text-ink"
                >
                  <IconClose className="size-3" />
                </button>
              ) : (
                <kbd
                  aria-hidden
                  className="pointer-events-none absolute right-2 rounded border border-line bg-raised px-1 font-mono text-[10px] leading-4 text-ink-faint"
                >
                  /
                </kbd>
              )}
            </div>

            <IconButton
              label="Close settings"
              onClick={closeSettings}
              className="settings-desktop-close shrink-0"
            >
              <IconClose />
            </IconButton>
          </div>
        </header>

        <div className="settings-layout flex min-h-0 flex-1">
          <nav
            aria-label="Settings domains"
            className="settings-nav w-48 shrink-0 overflow-y-auto border-r border-line p-2"
          >
            {SETTINGS_DOMAIN_GROUPS.map((group) => {
              const domainsInGroup = visibleDomains.filter((d) => d.group === group);
              if (domainsInGroup.length === 0) return null;
              return (
                <div key={group} className="settings-nav-group mb-2 last:mb-0">
                  <p className="settings-nav-group-label chrome-label px-2 pb-1 pt-1.5 text-ink-faint">
                    {group}
                  </p>
                  <div className="settings-nav-items space-y-px">
                    {domainsInGroup.map((domain) => {
                      const active = filtering
                        ? searchDomainFilter === domain.id
                        : activeDomainSpec.id === domain.id;
                      const hits = domainHitCounts[domain.id] ?? 0;
                      return (
                        <button
                          key={domain.id}
                          type="button"
                          aria-current={active ? "page" : undefined}
                          onClick={() => selectDomain(domain.id)}
                          className={cn(
                            "flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-sm transition-colors duration-150",
                            "hover:bg-hover hover:text-ink focus-visible:bg-hover focus-visible:text-ink",
                            active ? "bg-hover font-medium text-ink" : "text-ink-mid",
                          )}
                        >
                          <span className="truncate">{domain.label}</span>
                          {filtering && hits > 0 && (
                            <span className="shrink-0 rounded bg-sunken px-1.5 font-mono text-[10px] leading-4 text-ink-dim">
                              {hits}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </nav>

          <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
            {!filtering && target.scope === "project" && resolvedProject !== null && (
              <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line bg-sunken/60 px-4 py-2 text-xs">
                <div className="flex min-w-0 flex-1 items-baseline gap-2">
                  <span className="max-w-48 shrink-0 truncate font-semibold text-ink">
                    {resolvedProject.name}
                  </span>
                  <span
                    title={resolvedProject.path}
                    className="min-w-0 truncate font-mono text-ink-faint"
                  >
                    {resolvedProject.path}
                  </span>
                </div>
                {isRemoteProject && (
                  <Chip tone="iris">
                    {findInstance(state, target.instanceId)?.nickname ?? "Remote"}
                  </Chip>
                )}
              </div>
            )}

            {!filtering && subTabs.length > 1 && (
              <div
                role="tablist"
                aria-label={`${activeDomainSpec.label} sections`}
                onKeyDown={onSubTabKeyDown}
                className="settings-subtabs flex shrink-0 flex-wrap gap-1 border-b border-line px-4 py-2"
              >
                {subTabs.map((tab) => {
                  const selected = tab.id === activeSubTab;
                  return (
                    <button
                      key={tab.id}
                      ref={(node) => {
                        subTabRefs.current[tab.id] = node;
                      }}
                      type="button"
                      role="tab"
                      id={`settings-subtab-${activeDomainSpec.id}-${tab.id}`}
                      aria-selected={selected}
                      aria-controls={`settings-panel-${activeDomainSpec.id}-${tab.id}`}
                      tabIndex={selected ? 0 : -1}
                      onClick={() => selectSubTab(tab.id)}
                      className={cn(
                        "rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                        selected ? "bg-hover text-ink" : "text-ink-mid hover:text-ink",
                      )}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>
            )}

            {filtering && (
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line bg-sunken/50 px-4 py-2 text-xs">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-medium text-ink">
                    {filteredResults.length} {filteredResults.length === 1 ? "result" : "results"}
                  </span>
                  {onlyModified && (
                    <Chip tone="copper">
                      {target.scope === "project" ? "Overrides" : "Modified"}
                    </Chip>
                  )}
                  {onlyOmp && <Chip tone="iris">omp</Chip>}
                  {searchDomainFilter !== null && (
                    <Chip>{SETTINGS_DOMAIN_BY_ID[searchDomainFilter].label}</Chip>
                  )}
                </div>
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    setQuery("");
                    setOnlyModified(false);
                    setOnlyOmp(false);
                    setSearchDomainFilter(null);
                  }}
                >
                  Clear filters
                </Button>
              </div>
            )}

            <div
              ref={bodyRef}
              role={!filtering && subTabs.length > 1 ? "tabpanel" : undefined}
              id={!filtering ? `settings-panel-${activeDomainSpec.id}-${activeSubTab}` : undefined}
              aria-labelledby={
                !filtering && subTabs.length > 1
                  ? `settings-subtab-${activeDomainSpec.id}-${activeSubTab}`
                  : undefined
              }
              className="settings-body min-h-0 min-w-0 flex-1 overflow-y-auto"
            >
              {filtering ? (
                filteredResults.length === 0 ? (
                  <Empty
                    title="No matching settings"
                    hint="Try another search term or clear the active filter pills."
                  />
                ) : (
                  <div className="divide-y divide-line-soft px-4 pb-6">
                    {filteredResults.map((item) => {
                      const domainLabel = SETTINGS_DOMAIN_BY_ID[item.domain].label;
                      const subTabLabel =
                        (item.scope === "global"
                          ? SETTINGS_DOMAIN_BY_ID[item.domain].globalSubTabs
                          : SETTINGS_DOMAIN_BY_ID[item.domain].projectSubTabs
                        ).find((t) => t.id === item.subTab)?.label ?? item.subTab;

                      if (item.ompKey !== undefined && item.ompEntry !== undefined) {
                        return (
                          <div key={item.id} className="py-1">
                            <div className="flex items-center justify-between gap-2 pt-1 text-[11px] text-ink-faint">
                              <span>
                                {domainLabel} → {subTabLabel}
                              </span>
                              <button
                                type="button"
                                onClick={() => jumpToItem(item)}
                                className="text-ink-dim underline decoration-dotted underline-offset-2 hover:text-ink"
                              >
                                Jump to section →
                              </button>
                            </div>
                            <Row
                              title={item.ompEntry.key}
                              hint={ROW_HINTS[item.ompEntry.key] ?? item.ompEntry.description}
                              badge={layerBadge(item.ompEntry.layer)}
                            >
                              <SettingControl
                                entry={item.ompEntry}
                                pendingKey={pendingKey}
                                commit={commit}
                              />
                            </Row>
                          </div>
                        );
                      }

                      return (
                        <div
                          key={item.id}
                          className="flex items-center justify-between gap-3 py-3"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-semibold text-ink">{item.title}</span>
                              {item.source === "omp" && <Chip mono>omp</Chip>}
                              {item.modified && (
                                <Chip tone="copper">
                                  {item.scope === "project" ? "Override" : "Modified"}
                                </Chip>
                              )}
                              {item.currentValue !== undefined && (
                                <span className="font-mono text-xs text-ink-dim">
                                  {item.currentValue}
                                </span>
                              )}
                            </div>
                            <p className="mt-0.5 text-xs text-ink-faint">
                              {domainLabel} → {subTabLabel}
                              {item.hint !== "" ? ` · ${item.hint}` : ""}
                            </p>
                          </div>
                          <Button
                            size="xs"
                            variant="outline"
                            onClick={() => jumpToItem(item)}
                            className="shrink-0"
                          >
                            Jump to section →
                          </Button>
                        </div>
                      );
                    })}
                  </div>
                )
              ) : (
                renderDomainBody(activeDomainSpec.id, domainCtx)
              )}
            </div>

            <div
              aria-hidden
              className="pointer-events-none absolute inset-x-0 bottom-0 h-6 bg-gradient-to-t from-overlay to-transparent"
            />
          </div>
        </div>

        {footerNode !== null && (
          <footer className="shrink-0 border-t border-line px-4 py-3 text-xs leading-relaxed text-ink-faint">
            {footerNode}
          </footer>
        )}
      </section>
    </Modal>
  );
}
