import type { ProjectSettingsSectionId } from "../ProjectSettings";
import type { SettingsPage } from "../../store/types";

export type SettingsScope = "global" | "project";

export type SettingsDomainId =
  | "sessions"
  | "appearance"
  | "models"
  | "safety"
  | "memory"
  | "features"
  | "network"
  | "people"
  | "system";

export type SettingsDomainGroup = "Core" | "Agent" | "Capabilities" | "System";

export interface SettingsSubTabSpec {
  id: string;
  label: string;
}

export interface SettingsDomainSpec {
  id: SettingsDomainId;
  group: SettingsDomainGroup;
  label: string;
  /** Default sub-tab in Global scope. */
  defaultGlobalSubTab: string;
  globalSubTabs: readonly SettingsSubTabSpec[];
  /** Empty means this domain is host-global only and hidden in Project scope. */
  defaultProjectSubTab?: string;
  projectSubTabs: readonly SettingsSubTabSpec[];
}

export interface SettingsTarget {
  scope: SettingsScope;
  domain: SettingsDomainId;
  /** "all" or a domain-specific sub-tab id (global or project). */
  subTab: string;
  /** Target project path when scope === "project", or remembered project when switching to project scope. */
  projectCwd: string | null;
  /** Owning remote instance id for joined projects; null for this computer. */
  instanceId: string | null;
  /** Optional focus target (e.g., scrolling to a specific setting or section). */
  focusKey?: string;
  /** True when opened specifically via openProjectSettings (controls removal auto-close). */
  openedForProject?: boolean;
}

export const SETTINGS_DOMAIN_GROUPS: readonly SettingsDomainGroup[] = [
  "Core",
  "Agent",
  "Capabilities",
  "System",
];

export const SETTINGS_DOMAINS: readonly SettingsDomainSpec[] = [
  {
    id: "sessions",
    group: "Core",
    label: "Sessions",
    defaultGlobalSubTab: "all",
    globalSubTabs: [
      { id: "all", label: "All" },
      { id: "defaults", label: "Defaults" },
      { id: "lifecycle", label: "Lifecycle & Stalls" },
      { id: "context", label: "Context & Advisor" },
    ],
    defaultProjectSubTab: "workspace",
    projectSubTabs: [
      { id: "workspace", label: "Workspace" },
      { id: "advisors", label: "Advisors" },
      { id: "browser", label: "Browser & Icon" },
    ],
  },
  {
    id: "appearance",
    group: "Core",
    label: "Appearance & Input",
    defaultGlobalSubTab: "themes",
    globalSubTabs: [
      { id: "themes", label: "Themes" },
      { id: "display", label: "Display" },
      { id: "rows", label: "Session rows" },
      { id: "notifications", label: "Notifications & Voice" },
      { id: "keyboard", label: "Keyboard" },
    ],
    projectSubTabs: [],
  },
  {
    id: "models",
    group: "Agent",
    label: "Models & Providers",
    defaultGlobalSubTab: "all",
    globalSubTabs: [
      { id: "all", label: "All" },
      { id: "providers", label: "Providers" },
      { id: "transport", label: "Transport" },
      { id: "roles", label: "Roles & Subagents" },
      { id: "spend", label: "Spend caps" },
    ],
    defaultProjectSubTab: "models",
    projectSubTabs: [
      { id: "models", label: "Default models" },
      { id: "subagents", label: "Subagents & Spend" },
    ],
  },
  {
    id: "safety",
    group: "Agent",
    label: "Tools & Safety",
    defaultGlobalSubTab: "all",
    globalSubTabs: [
      { id: "all", label: "All" },
      { id: "approvals", label: "Approvals & Guards" },
      { id: "mcp", label: "MCP servers" },
      { id: "runtime", label: "Tools & Runtime" },
      { id: "host-access", label: "Host access" },
    ],
    defaultProjectSubTab: "mcp",
    projectSubTabs: [
      { id: "mcp", label: "MCP servers" },
      { id: "skills", label: "Skills" },
      { id: "tools", label: "Tools" },
      { id: "host-tools", label: "omp-ui tools" },
      { id: "approval", label: "Tool approval" },
    ],
  },
  {
    id: "memory",
    group: "Agent",
    label: "Memory & Vault",
    defaultGlobalSubTab: "memory",
    globalSubTabs: [
      { id: "memory", label: "Memory" },
      { id: "vault", label: "Knowledge vault" },
    ],
    defaultProjectSubTab: "knowledge",
    projectSubTabs: [{ id: "knowledge", label: "Knowledge home" }],
  },
  {
    id: "features",
    group: "Capabilities",
    label: "Capabilities",
    defaultGlobalSubTab: "council-swarm",
    globalSubTabs: [
      { id: "council-swarm", label: "Council & Swarm" },
      { id: "routines-artifacts", label: "Routines & Artifacts" },
      { id: "experimental", label: "Experimental" },
    ],
    defaultProjectSubTab: "council",
    projectSubTabs: [
      { id: "council", label: "Council" },
      { id: "swarm", label: "Swarm" },
    ],
  },
  {
    id: "network",
    group: "System",
    label: "Fleet & Network",
    defaultGlobalSubTab: "remote",
    globalSubTabs: [
      { id: "remote", label: "Remote access" },
      { id: "remote-instances", label: "Remote instances" },
      { id: "webhooks", label: "Webhooks" },
    ],
    projectSubTabs: [],
  },
  {
    id: "people",
    group: "System",
    label: "People",
    defaultGlobalSubTab: "members",
    globalSubTabs: [
      { id: "members", label: "People" },
      { id: "groups", label: "Groups" },
      { id: "temporary-links", label: "Temporary links" },
    ],
    defaultProjectSubTab: "access",
    projectSubTabs: [{ id: "access", label: "People & access" }],
  },
  {
    id: "system",
    group: "System",
    label: "System & Privacy",
    defaultGlobalSubTab: "updates",
    globalSubTabs: [
      { id: "updates", label: "Updates & About" },
      { id: "privacy", label: "Privacy" },
      { id: "advanced", label: "Advanced" },
    ],
    projectSubTabs: [],
  },
];

export const SETTINGS_DOMAIN_BY_ID: Readonly<Record<SettingsDomainId, SettingsDomainSpec>> =
  Object.fromEntries(SETTINGS_DOMAINS.map((d) => [d.id, d])) as Record<
    SettingsDomainId,
    SettingsDomainSpec
  >;

export type SettingsOpenInput = SettingsPage | SettingsDomainId;

export interface ResolvedGlobalRoute {
  domain: SettingsDomainId;
  subTab: string;
  legacyPage: SettingsPage;
  focusKey?: string;
}

/**
 * Deterministically maps either a new 8-domain ID or any legacy 18-tab
 * `SettingsPage` ID to its canonical Global target.
 */
export function resolveGlobalSettingsRoute(page?: SettingsOpenInput): ResolvedGlobalRoute {
  switch (page) {
    case undefined:
    case "general":
    case "sessions":
      return { domain: "sessions", subTab: "all", legacyPage: page === "sessions" ? "general" : "general" };
    case "appearance":
      return { domain: "appearance", subTab: "themes", legacyPage: "appearance" };
    case "keyboard":
      return { domain: "appearance", subTab: "keyboard", legacyPage: "keyboard" };
    case "providers":
      return { domain: "models", subTab: "providers", legacyPage: "providers" };
    case "models":
      return { domain: "models", subTab: "all", legacyPage: "providers" };
    case "safety":
      return { domain: "safety", subTab: "all", legacyPage: "omp" };
    case "omp":
      return { domain: "safety", subTab: "runtime", legacyPage: "omp" };
    case "memory":
      return { domain: "memory", subTab: "memory", legacyPage: "memory" };
    case "knowledge-vault":
      return { domain: "memory", subTab: "vault", legacyPage: "knowledge-vault" };
    case "council":
      return { domain: "features", subTab: "council-swarm", legacyPage: "council" };
    case "swarm":
      return { domain: "features", subTab: "council-swarm", legacyPage: "swarm", focusKey: "swarm" };
    case "routines":
      return { domain: "features", subTab: "routines-artifacts", legacyPage: "routines" };
    case "artifacts":
      return {
        domain: "features",
        subTab: "routines-artifacts",
        legacyPage: "artifacts",
        focusKey: "artifacts",
      };
    case "experimental":
      return { domain: "features", subTab: "experimental", legacyPage: "experimental" };
    case "features":
      return { domain: "features", subTab: "council-swarm", legacyPage: "council" };
    case "remote":
    case "network":
      return { domain: "network", subTab: "remote", legacyPage: "remote" };
    case "remote-instances":
      return { domain: "network", subTab: "remote-instances", legacyPage: "remote-instances" };
    case "webhooks":
      return { domain: "network", subTab: "webhooks", legacyPage: "webhooks" };
    case "people":
      return { domain: "people", subTab: "members", legacyPage: "people" };
    case "updates":
    case "system":
      return { domain: "system", subTab: "updates", legacyPage: "updates" };
    case "about":
      return { domain: "system", subTab: "updates", legacyPage: "about", focusKey: "about" };
    case "advanced":
      return { domain: "system", subTab: "advanced", legacyPage: "advanced" };
  }
}

/**
 * Maps a domain + sub-tab in Global scope back to a representative `SettingsPage`
 * so `settingsPage` stays non-null and meaningful for existing watchers/tests.
 */
export function legacyPageForTarget(target: SettingsTarget): SettingsPage {
  if (target.scope === "project") return "general";
  switch (target.domain) {
    case "sessions":
      return "general";
    case "appearance":
      return target.subTab === "keyboard" ? "keyboard" : "appearance";
    case "models":
      return target.subTab === "providers" || target.subTab === "all" ? "providers" : "omp";
    case "safety":
      return "omp";
    case "memory":
      return target.subTab === "vault" ? "knowledge-vault" : "memory";
    case "features":
      if (target.subTab === "experimental") return "experimental";
      if (target.subTab === "routines-artifacts") {
        return target.focusKey === "artifacts" ? "artifacts" : "routines";
      }
      return target.focusKey === "swarm" ? "swarm" : "council";
    case "network":
      if (target.subTab === "remote-instances") return "remote-instances";
      if (target.subTab === "webhooks") return "webhooks";
      return "remote";
    case "people":
      return "people";
    case "system":
      if (target.subTab === "advanced") return "advanced";
      if (target.focusKey === "about") return "about";
      return "updates";
  }
}

/**
 * Maps a legacy `ProjectSettingsSectionId` into the unified modal's Project
 * scope domain + sub-tab.
 */
export function resolveProjectSettingsRoute(section?: ProjectSettingsSectionId): {
  domain: SettingsDomainId;
  subTab: string;
  focusKey?: string;
} {
  switch (section) {
    case undefined:
    case "mcp":
      return { domain: "safety", subTab: "mcp" };
    case "skills":
      return { domain: "safety", subTab: "skills" };
    case "host-tools":
      return { domain: "safety", subTab: "host-tools" };
    case "tools":
      return { domain: "safety", subTab: "tools" };
    case "models":
      return { domain: "models", subTab: "models" };
    case "workspace":
      return { domain: "sessions", subTab: "workspace" };
    case "advisors":
      return { domain: "sessions", subTab: "advisors" };
    case "browser":
      return { domain: "sessions", subTab: "browser", focusKey: "project-browser" };
    case "icon":
      return { domain: "sessions", subTab: "browser", focusKey: "project-icon" };
    case "knowledge":
      return { domain: "memory", subTab: "knowledge" };
    case "council":
      return { domain: "features", subTab: "council" };
    case "swarm":
      return { domain: "features", subTab: "swarm" };
  }
}

/**
 * The synthetic Chat settings target (issue #1579). Chats (ADR-0059) have no
 * project record and no working tree of their own, so "Chat" appears in the
 * Project-scope picker as this sentinel path — never a real checkout path —
 * and exposes only the Tools sub-tab, whose switches write the registry's
 * chat-only tool-enable map.
 */
export const CHAT_SCOPE_CWD = "omp-ui:chat";

/**
 * Returns the Project-scope sub-tabs visible for a domain given feature flags
 * and whether the selected project is on a remote instance. The synthetic Chat
 * target shows only safety/tools — every other panel edits a real project's
 * `.omp/config.yml` or workspace state, which chats do not have.
 */
export function projectSubTabsForDomain(
  domain: SettingsDomainId,
  opts: { isRemote: boolean; councilEnabled: boolean; swarmEnabled: boolean; isChat?: boolean },
): readonly SettingsSubTabSpec[] {
  const spec = SETTINGS_DOMAIN_BY_ID[domain];
  return spec.projectSubTabs.filter((tab) => {
    if (opts.isChat === true) return domain === "safety" && (tab.id === "tools" || tab.id === "host-tools");
    if (domain === "models" && tab.id === "subagents" && opts.isRemote) return false;
    if (domain === "safety" && tab.id === "approval" && opts.isRemote) return false;
    if (domain === "features" && tab.id === "council" && !opts.councilEnabled) return false;
    if (domain === "features" && tab.id === "swarm" && !opts.swarmEnabled) return false;
    return true;
  });
}

/** Domains visible in Project scope given flags and remote status. */
export function projectVisibleDomains(opts: {
  isRemote: boolean;
  councilEnabled: boolean;
  swarmEnabled: boolean;
  isChat?: boolean;
}): readonly SettingsDomainSpec[] {
  return SETTINGS_DOMAINS.filter(
    (d) => projectSubTabsForDomain(d.id, opts).length > 0,
  );
}
