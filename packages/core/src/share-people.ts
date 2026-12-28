/**
 * Named Membership, Groups, Capabilities, and Effective Access Evaluator.
 * Pure, browser-safe module (zero `node:` imports).
 */

export type SharePrincipalKind = "guest" | "member";

export type ShareCapability =
  | "view"
  | "participate"
  | "start_session"
  | "resume_session"
  | "edit_shared_content"
  | "manage_membership";

export const SHARE_CAPABILITIES: readonly ShareCapability[] = [
  "view",
  "participate",
  "start_session",
  "resume_session",
  "edit_shared_content",
  "manage_membership",
] as const;

const CAPABILITY_SET: ReadonlySet<string> = new Set(SHARE_CAPABILITIES);

export type ShareRolePreset = "viewer" | "collaborator" | "custom";

export const SHARE_ROLE_PRESET_CAPABILITIES: Readonly<
  Record<Exclude<ShareRolePreset, "custom">, readonly ShareCapability[]>
> = {
  viewer: ["view"],
  collaborator: ["view", "participate"],
};

export type SharePersonStatus = "active" | "suspended";
export type SharePersonPresenceState = "online" | "offline" | "invited" | "suspended" | "expired";
export type MemberCredentialType = "passkey" | "device-token";
export type MemberDeviceStatus = "pending_approval" | "active";

export type ShareLaunchWorkspaceMode = "inherit" | "worktree" | "checkout";

export const DEFAULT_SHARE_LAUNCH_MAX_CONCURRENT = 4;
export const MAX_SHARE_LAUNCH_CONCURRENT = 32;
export const MAX_SHARE_LAUNCH_COST_USD = 1000;

export interface ShareProjectLaunchPolicy {
  /** Owner-approved omp selector (`provider/id`), or null to inherit project/host default. */
  model: string | null;
  /** Owner-approved workspace rule for collaborator-started sessions. */
  workspace: ShareLaunchWorkspaceMode;
  /** Optional per-session spend cap in USD (omp-ui-spend.yml `session.maxCost`), or null to inherit host/project cap. */
  maxCostUsd: number | null;
  /** Optional concurrent live collaborator-started session cap for this project (1..32), or null for default (4). */
  maxConcurrentSessions: number | null;
}

export const DEFAULT_SHARE_PROJECT_LAUNCH_POLICY: ShareProjectLaunchPolicy = {
  model: null,
  workspace: "inherit",
  maxCostUsd: null,
  maxConcurrentSessions: null,
};

export function normalizeShareLaunchPolicy(
  raw?: Partial<ShareProjectLaunchPolicy> | null,
): ShareProjectLaunchPolicy {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_SHARE_PROJECT_LAUNCH_POLICY };
  }
  let model: string | null = null;
  if (typeof raw.model === "string") {
    const trimmed = raw.model.trim();
    let hasControl = false;
    for (let i = 0; i < trimmed.length; i++) {
      const code = trimmed.charCodeAt(i);
      if (code < 0x20 || code === 0x7f) {
        hasControl = true;
        break;
      }
    }
    if (trimmed.length > 0 && trimmed.length <= 256 && !hasControl && trimmed.includes("/")) {
      model = trimmed;
    }
  }
  const workspace: ShareLaunchWorkspaceMode =
    raw.workspace === "worktree" || raw.workspace === "checkout" || raw.workspace === "inherit"
      ? raw.workspace
      : "inherit";
  const maxCostUsd =
    typeof raw.maxCostUsd === "number" &&
    Number.isFinite(raw.maxCostUsd) &&
    raw.maxCostUsd > 0 &&
    raw.maxCostUsd <= MAX_SHARE_LAUNCH_COST_USD
      ? raw.maxCostUsd
      : null;
  const maxConcurrentSessions =
    typeof raw.maxConcurrentSessions === "number" &&
    Number.isInteger(raw.maxConcurrentSessions) &&
    raw.maxConcurrentSessions >= 1 &&
    raw.maxConcurrentSessions <= MAX_SHARE_LAUNCH_CONCURRENT
      ? raw.maxConcurrentSessions
      : null;
  return {
    model,
    workspace,
    maxCostUsd,
    maxConcurrentSessions,
  };
}

export type ShareSessionRestriction =
  | { kind: "deny" }
  | { kind: "cap"; maxCapabilities: readonly ShareCapability[] };

export interface ShareProjectGrant {
  grantId: string;
  projectCwd: string;
  instanceId: string | null;
  projectName?: string;
  capabilities: ShareCapability[];
  launchPolicy?: ShareProjectLaunchPolicy;
}

export interface ShareSessionGrant {
  grantId: string;
  tabId: string;
  capabilities: ShareCapability[];
}

export interface ShareSessionRestrictionEntry {
  restrictionId: string;
  tabId: string;
  restriction: ShareSessionRestriction;
}

export interface SharePersonPolicyInput {
  personId: string;
  status: SharePersonStatus;
  expiresAtMs: number | null;
  projectGrants: readonly ShareProjectGrant[];
  sessionGrants: readonly ShareSessionGrant[];
  sessionRestrictions: readonly ShareSessionRestrictionEntry[];
}

export interface ShareGroupPolicyInput {
  groupId: string;
  name: string;
  memberPersonIds: readonly string[];
  projectGrants: readonly ShareProjectGrant[];
  sessionGrants: readonly ShareSessionGrant[];
  sessionRestrictions: readonly ShareSessionRestrictionEntry[];
}

export interface ShareAccessCatalogSession {
  tabId: string;
  projectCwd: string;
  instanceId: string | null;
  projectName: string;
  title: string;
  eligible: boolean;
}

export interface ShareAccessCatalogProject {
  projectCwd: string;
  instanceId: string | null;
  projectName: string;
  hostLabel?: string;
  hostStatus?: "online" | "offline";
}

export interface ShareAccessCatalog {
  projects: readonly ShareAccessCatalogProject[];
  sessions: readonly ShareAccessCatalogSession[];
}

export type ShareGrantSource =
  | {
      kind: "direct-project";
      grantId: string;
      capabilities: ShareCapability[];
      inherited?: boolean;
    }
  | {
      kind: "group-project";
      groupId: string;
      groupName: string;
      grantId: string;
      capabilities: ShareCapability[];
      inherited?: boolean;
    }
  | {
      kind: "direct-session";
      grantId: string;
      capabilities: ShareCapability[];
    }
  | {
      kind: "group-session";
      groupId: string;
      groupName: string;
      grantId: string;
      capabilities: ShareCapability[];
    };

export type ShareRestrictionSource =
  | {
      kind: "direct-restriction";
      restrictionId: string;
      restriction: ShareSessionRestriction;
    }
  | {
      kind: "group-restriction";
      groupId: string;
      groupName: string;
      restrictionId: string;
      restriction: ShareSessionRestriction;
    };

export interface ShareEffectiveProjectAccess {
  projectKey: string;
  projectCwd: string;
  instanceId: string | null;
  projectName: string;
  capabilities: ShareCapability[];
  sources: ShareGrantSource[];
  launchPolicy: ShareProjectLaunchPolicy;
  hostLabel: string;
  hostStatus: "online" | "offline";
}

export interface ShareEffectiveSessionAccess {
  tabId: string;
  projectKey: string;
  projectName: string;
  title: string;
  capabilities: ShareCapability[];
  sources: ShareGrantSource[];
  overriddenBy: ShareRestrictionSource[];
  restricted: boolean;
}

export interface ShareEffectiveAccessReport {
  blockedReason: "suspended" | "expired" | null;
  projects: ShareEffectiveProjectAccess[];
  sessions: ShareEffectiveSessionAccess[];
}

/**
 * Server-only O(1) enforcement snapshot stored on `NativeShareGuestAuth.memberScope`.
 * Never sent to browser clients (stripped by `toGuestView`).
 */
export interface MemberServerGrantSnapshot {
  projects: Record<
    string,
    {
      capabilities: ShareCapability[];
      projectName: string;
      projectHandle: string;
      hostLabel: string;
      hostStatus: "online" | "offline";
      launchPolicy: ShareProjectLaunchPolicy;
    }
  >;
  /**
   * Explicit per-tab overrides (direct/group session grants AND explicit restrictions).
   * A denied session inside an accessible project is recorded with `capabilities: []`
   * so `effectiveTabCapabilities` denies it in O(1) without recomputing groups.
   */
  sessionOverrides: Record<
    string,
    {
      capabilities: ShareCapability[];
      restricted: boolean;
    }
  >;
}

/** Browser-safe effective access view aligned 1:1 with projected `BackendState.projects[]`. */
export interface MemberEffectiveProjectView {
  projectHandle: string;
  projectName: string;
  hostLabel: string;
  hostStatus: "online" | "offline";
  capabilities: ShareCapability[];
}

export interface MemberEffectiveSessionView {
  tabId: string;
  capabilities: ShareCapability[];
  restricted: boolean;
}

export interface MemberEffectiveAccessView {
  projects: MemberEffectiveProjectView[];
  sessions: Record<string, MemberEffectiveSessionView>;
}

export interface ShareMemberInviteSummary {
  inviteId: string;
  /** Non-null only for invites created in the current process run; null after restart. */
  url: string | null;
  createdAtMs: number;
  expiresAtMs: number;
  requireApproval: boolean;
  reissueCount: number;
}

export interface ShareMemberDeviceSummary {
  deviceId: string;
  label: string;
  credentialType: MemberCredentialType;
  status: MemberDeviceStatus;
  createdAtMs: number;
  lastSeenAtMs: number;
  connected: boolean;
  userAgent: string;
  remoteAddress: string;
  /** Non-null only for `pending_approval` devices so the owner can confirm out-of-band. */
  verificationCode?: string;
  approvalExpiresAtMs?: number;
}

export interface SharePersonSummary {
  personId: string;
  displayName: string;
  note: string;
  status: SharePersonStatus;
  presenceState: SharePersonPresenceState;
  defaultPreset: ShareRolePreset;
  expiresAtMs: number | null;
  credentialEpoch: number;
  createdAtMs: number;
  updatedAtMs: number;
  groupIds: string[];
  projectGrants: ShareProjectGrant[];
  sessionGrants: ShareSessionGrant[];
  sessionRestrictions: ShareSessionRestrictionEntry[];
  activeInvite: ShareMemberInviteSummary | null;
  devices: ShareMemberDeviceSummary[];
  pendingDevices: ShareMemberDeviceSummary[];
  effectiveAccess: ShareEffectiveAccessReport;
}

export interface ShareGroupSummary {
  groupId: string;
  name: string;
  description: string;
  memberPersonIds: string[];
  projectGrants: ShareProjectGrant[];
  sessionGrants: ShareSessionGrant[];
  sessionRestrictions: ShareSessionRestrictionEntry[];
  createdAtMs: number;
  updatedAtMs: number;
}

export interface SharePeopleSnapshot {
  enabled: boolean;
  requireApprovalByDefault: boolean;
  people: SharePersonSummary[];
  groups: ShareGroupSummary[];
  pendingApprovalCount: number;
}

export interface ShareGrantsPatch {
  projectGrants: ShareProjectGrant[];
  sessionGrants: ShareSessionGrant[];
  sessionRestrictions: ShareSessionRestrictionEntry[];
}

export interface SharePersonCreateInput {
  displayName: string;
  note?: string;
  defaultPreset?: ShareRolePreset;
  expiresAtMs?: number | null;
  groupIds?: string[];
  projectGrants?: ShareProjectGrant[];
  sessionGrants?: ShareSessionGrant[];
  sessionRestrictions?: ShareSessionRestrictionEntry[];
}

export interface SharePersonUpdateInput {
  displayName?: string;
  note?: string;
  defaultPreset?: ShareRolePreset;
  expiresAtMs?: number | null;
}

export interface SharePersonIssueInviteOptions {
  ttlMs?: number;
  requireApproval?: boolean;
}

export interface ShareGroupCreateInput {
  name: string;
  description?: string;
  memberPersonIds?: string[];
  projectGrants?: ShareProjectGrant[];
  sessionGrants?: ShareSessionGrant[];
  sessionRestrictions?: ShareSessionRestrictionEntry[];
}

export interface ShareGroupUpdateInput {
  name?: string;
  description?: string;
}

export function makeShareProjectKey(projectCwd: string, instanceId: string | null): string {
  return `${instanceId ?? "local"}\0${projectCwd}`;
}

export function isShareCapability(value: unknown): value is ShareCapability {
  return typeof value === "string" && CAPABILITY_SET.has(value);
}

/**
 * Normalizes an allow capability list into canonical `SHARE_CAPABILITIES` order.
 * Any non-empty allow capability implies `"view"`.
 */
export function normalizeShareCapabilities(
  capabilities: readonly ShareCapability[],
): ShareCapability[] {
  if (capabilities.length === 0) return [];
  const present = new Set<ShareCapability>();
  for (const cap of capabilities) {
    if (isShareCapability(cap)) {
      present.add(cap);
    }
  }
  if (present.size === 0) return [];
  present.add("view");
  return SHARE_CAPABILITIES.filter((cap) => present.has(cap));
}

/**
 * Normalizes a session restriction. A `cap` with empty `maxCapabilities`
 * normalizes to `{ kind: "deny" }`.
 */
export function normalizeShareSessionRestriction(
  restriction: ShareSessionRestriction,
): ShareSessionRestriction {
  if (restriction.kind === "deny") {
    return { kind: "deny" };
  }
  const normalized = normalizeShareCapabilities(restriction.maxCapabilities);
  if (normalized.length === 0) {
    return { kind: "deny" };
  }
  return { kind: "cap", maxCapabilities: normalized };
}

export function capabilitiesToRolePreset(
  capabilities: readonly ShareCapability[],
): ShareRolePreset {
  const norm = normalizeShareCapabilities(capabilities);
  if (norm.length === 1 && norm[0] === "view") return "viewer";
  if (norm.length === 2 && norm[0] === "view" && norm[1] === "participate") {
    return "collaborator";
  }
  return "custom";
}

export function capabilitiesIncludeParticipate(
  capabilities: readonly ShareCapability[],
): boolean {
  return capabilities.includes("participate");
}

function unionCapabilities(
  a: readonly ShareCapability[],
  b: readonly ShareCapability[],
): ShareCapability[] {
  if (a.length === 0) return normalizeShareCapabilities(b);
  if (b.length === 0) return normalizeShareCapabilities(a);
  return normalizeShareCapabilities([...a, ...b]);
}

function intersectCapabilities(
  a: readonly ShareCapability[],
  b: readonly ShareCapability[],
): ShareCapability[] {
  if (a.length === 0 || b.length === 0) return [];
  const bSet = new Set<ShareCapability>(b);
  const out = a.filter((cap) => bSet.has(cap));
  return normalizeShareCapabilities(out);
}

/**
 * Evaluates a person's effective access across all projects and eligible sessions,
 * returning both the owner-facing provenance report and the O(1) server enforcement snapshot.
 */
interface ContributingLaunchPolicy {
  kind: "direct" | "group";
  groupId: string;
  policy: ShareProjectLaunchPolicy;
}

const WORKSPACE_STRICTNESS: Readonly<Record<ShareLaunchWorkspaceMode, number>> = {
  checkout: 0,
  inherit: 1,
  worktree: 2,
};

function mergeContributingLaunchPolicies(
  contributors: readonly ContributingLaunchPolicy[],
): ShareProjectLaunchPolicy {
  if (contributors.length === 0) {
    return { ...DEFAULT_SHARE_PROJECT_LAUNCH_POLICY };
  }
  let maxCostUsd: number | null = null;
  let maxConcurrentSessions: number | null = null;
  for (const c of contributors) {
    if (c.policy.maxCostUsd !== null) {
      maxCostUsd = maxCostUsd === null ? c.policy.maxCostUsd : Math.min(maxCostUsd, c.policy.maxCostUsd);
    }
    if (c.policy.maxConcurrentSessions !== null) {
      maxConcurrentSessions =
        maxConcurrentSessions === null
          ? c.policy.maxConcurrentSessions
          : Math.min(maxConcurrentSessions, c.policy.maxConcurrentSessions);
    }
  }

  const direct = contributors.filter((c) => c.kind === "direct");
  const groups = contributors
    .filter((c) => c.kind === "group")
    .sort((a, b) => a.groupId.localeCompare(b.groupId));

  let workspace: ShareLaunchWorkspaceMode = "inherit";
  if (direct.length > 0) {
    // Direct grant wins over group grants; if multiple direct grants exist, prefer stricter.
    workspace = direct[0]!.policy.workspace;
    for (let i = 1; i < direct.length; i++) {
      if (WORKSPACE_STRICTNESS[direct[i]!.policy.workspace] > WORKSPACE_STRICTNESS[workspace]) {
        workspace = direct[i]!.policy.workspace;
      }
    }
  } else if (groups.length > 0) {
    workspace = groups[0]!.policy.workspace;
    for (let i = 1; i < groups.length; i++) {
      if (WORKSPACE_STRICTNESS[groups[i]!.policy.workspace] > WORKSPACE_STRICTNESS[workspace]) {
        workspace = groups[i]!.policy.workspace;
      }
    }
  }

  let model: string | null = null;
  for (const c of direct) {
    if (c.policy.model !== null) {
      model = c.policy.model;
      break;
    }
  }
  if (model === null) {
    for (const c of groups) {
      if (c.policy.model !== null) {
        model = c.policy.model;
        break;
      }
    }
  }

  return {
    model,
    workspace,
    maxCostUsd,
    maxConcurrentSessions,
  };
}

export function resolvePersonEffectiveAccess(
  person: SharePersonPolicyInput,
  groups: readonly ShareGroupPolicyInput[],
  catalog: ShareAccessCatalog,
  nowMs: number,
  resolveProjectHandle?: (projectKey: string) => string,
): {
  report: ShareEffectiveAccessReport;
  snapshot: MemberServerGrantSnapshot;
} {
  if (person.status !== "active") {
    return {
      report: { blockedReason: "suspended", projects: [], sessions: [] },
      snapshot: { projects: {}, sessionOverrides: {} },
    };
  }
  if (person.expiresAtMs !== null && person.expiresAtMs <= nowMs) {
    return {
      report: { blockedReason: "expired", projects: [], sessions: [] },
      snapshot: { projects: {}, sessionOverrides: {} },
    };
  }

  const memberGroups = groups.filter((g) => g.memberPersonIds.includes(person.personId));

  // Build project name index from catalog.
  const catalogProjectByKey = new Map<string, ShareAccessCatalogProject>();
  for (const p of catalog.projects) {
    catalogProjectByKey.set(makeShareProjectKey(p.projectCwd, p.instanceId), p);
  }

  // 1. Collect project allow grants (direct + member groups).
  const projectMap = new Map<
    string,
    {
      projectKey: string;
      projectCwd: string;
      instanceId: string | null;
      projectName: string;
      hostLabel: string;
      hostStatus: "online" | "offline";
      capabilities: ShareCapability[];
      sources: ShareGrantSource[];
      launchContributors: ContributingLaunchPolicy[];
    }
  >();

  const addProjectGrant = (grant: ShareProjectGrant, source: ShareGrantSource) => {
    const normCaps = normalizeShareCapabilities(grant.capabilities);
    if (normCaps.length === 0) return;
    const projectKey = makeShareProjectKey(grant.projectCwd, grant.instanceId);
    const catalogProj = catalogProjectByKey.get(projectKey);
    const projectName = catalogProj?.projectName ?? grant.projectName ?? grant.projectCwd;
    const hostLabel = catalogProj?.hostLabel ?? (grant.instanceId ? "Remote host" : "Local");
    const hostStatus = catalogProj?.hostStatus ?? "online";
    const confersLaunch =
      normCaps.includes("start_session") || normCaps.includes("resume_session");
    const contributor: ContributingLaunchPolicy | null = confersLaunch
      ? {
          kind: source.kind === "direct-project" ? "direct" : "group",
          groupId: source.kind === "group-project" ? source.groupId : "",
          policy: normalizeShareLaunchPolicy(grant.launchPolicy),
        }
      : null;
    const existing = projectMap.get(projectKey);
    if (existing) {
      existing.capabilities = unionCapabilities(existing.capabilities, normCaps);
      existing.sources.push({ ...source, capabilities: normCaps });
      if (contributor) {
        existing.launchContributors.push(contributor);
      }
    } else {
      projectMap.set(projectKey, {
        projectKey,
        projectCwd: grant.projectCwd,
        instanceId: grant.instanceId,
        projectName,
        hostLabel,
        hostStatus,
        capabilities: normCaps,
        sources: [{ ...source, capabilities: normCaps }],
        launchContributors: contributor ? [contributor] : [],
      });
    }
  };

  for (const grant of person.projectGrants) {
    addProjectGrant(grant, {
      kind: "direct-project",
      grantId: grant.grantId,
      capabilities: grant.capabilities,
    });
  }
  for (const group of memberGroups) {
    for (const grant of group.projectGrants) {
      addProjectGrant(grant, {
        kind: "group-project",
        groupId: group.groupId,
        groupName: group.name,
        grantId: grant.grantId,
        capabilities: grant.capabilities,
      });
    }
  }

  // 2. Index direct & group session grants by tabId.
  const sessionGrantsByTab = new Map<string, ShareGrantSource[]>();
  const addSessionGrant = (tabId: string, source: ShareGrantSource) => {
    const normCaps = normalizeShareCapabilities(source.capabilities);
    if (normCaps.length === 0) return;
    let list = sessionGrantsByTab.get(tabId);
    if (!list) {
      list = [];
      sessionGrantsByTab.set(tabId, list);
    }
    list.push({ ...source, capabilities: normCaps });
  };

  for (const grant of person.sessionGrants) {
    addSessionGrant(grant.tabId, {
      kind: "direct-session",
      grantId: grant.grantId,
      capabilities: grant.capabilities,
    });
  }
  for (const group of memberGroups) {
    for (const grant of group.sessionGrants) {
      addSessionGrant(grant.tabId, {
        kind: "group-session",
        groupId: group.groupId,
        groupName: group.name,
        grantId: grant.grantId,
        capabilities: grant.capabilities,
      });
    }
  }

  // 3. Index explicit session restrictions by tabId (direct + member groups).
  const restrictionsByTab = new Map<string, ShareRestrictionSource[]>();
  const addRestriction = (tabId: string, source: ShareRestrictionSource) => {
    const normalized = normalizeShareSessionRestriction(source.restriction);
    let list = restrictionsByTab.get(tabId);
    if (!list) {
      list = [];
      restrictionsByTab.set(tabId, list);
    }
    list.push({ ...source, restriction: normalized });
  };

  for (const entry of person.sessionRestrictions) {
    addRestriction(entry.tabId, {
      kind: "direct-restriction",
      restrictionId: entry.restrictionId,
      restriction: entry.restriction,
    });
  }
  for (const group of memberGroups) {
    for (const entry of group.sessionRestrictions) {
      addRestriction(entry.tabId, {
        kind: "group-restriction",
        groupId: group.groupId,
        groupName: group.name,
        restrictionId: entry.restrictionId,
        restriction: entry.restriction,
      });
    }
  }

  // 4. Evaluate eligible sessions in catalog, plus any explicitly granted/restricted tabIds.
  const catalogSessionByTab = new Map<string, ShareAccessCatalogSession>();
  for (const s of catalog.sessions) {
    catalogSessionByTab.set(s.tabId, s);
  }

  const candidateTabIds = new Set<string>();
  for (const s of catalog.sessions) {
    if (!s.eligible) continue;
    const projectKey = makeShareProjectKey(s.projectCwd, s.instanceId);
    if (
      projectMap.has(projectKey) ||
      sessionGrantsByTab.has(s.tabId) ||
      restrictionsByTab.has(s.tabId)
    ) {
      candidateTabIds.add(s.tabId);
    }
  }
  // Include explicit session grants/restrictions even if the tab is currently not in catalog
  // (e.g. dormant or not yet loaded) so snapshot overrides still fail closed.
  for (const tabId of sessionGrantsByTab.keys()) candidateTabIds.add(tabId);
  for (const tabId of restrictionsByTab.keys()) candidateTabIds.add(tabId);

  const effectiveSessions: ShareEffectiveSessionAccess[] = [];
  const sessionOverrides: MemberServerGrantSnapshot["sessionOverrides"] = {};

  for (const tabId of candidateTabIds) {
    const catalogSession = catalogSessionByTab.get(tabId);
    if (catalogSession && !catalogSession.eligible) {
      // Private sessions, chats, settled/moved sessions are unconditionally excluded.
      continue;
    }

    const projectKey = catalogSession
      ? makeShareProjectKey(catalogSession.projectCwd, catalogSession.instanceId)
      : "";
    const inheritedProject = projectKey ? projectMap.get(projectKey) : undefined;
    const directOrGroupSessionSources = sessionGrantsByTab.get(tabId) ?? [];
    const tabRestrictions = restrictionsByTab.get(tabId) ?? [];

    let capabilities: ShareCapability[] = [];
    const sources: ShareGrantSource[] = [];

    if (inheritedProject) {
      capabilities = unionCapabilities(capabilities, inheritedProject.capabilities);
      for (const src of inheritedProject.sources) {
        sources.push({ ...src, inherited: true } as ShareGrantSource);
      }
    }
    for (const src of directOrGroupSessionSources) {
      capabilities = unionCapabilities(capabilities, src.capabilities);
      sources.push(src);
    }

    const overriddenBy: ShareRestrictionSource[] = [];
    let restricted = false;

    if (tabRestrictions.length > 0) {
      const denySources = tabRestrictions.filter((r) => r.restriction.kind === "deny");
      if (denySources.length > 0) {
        capabilities = [];
        overriddenBy.push(...denySources);
        restricted = true;
      } else {
        for (const r of tabRestrictions) {
          if (r.restriction.kind === "cap") {
            capabilities = intersectCapabilities(capabilities, r.restriction.maxCapabilities);
            overriddenBy.push(r);
            restricted = true;
          }
        }
      }
    }

    // Record in server enforcement snapshot whenever there is a direct/group session grant
    // or an explicit restriction (including deny -> capabilities: []).
    if (directOrGroupSessionSources.length > 0 || restricted) {
      sessionOverrides[tabId] = {
        capabilities,
        restricted,
      };
    }

    // Record in owner inspection report if the session has any allow source or restriction.
    if (sources.length > 0 || restricted) {
      effectiveSessions.push({
        tabId,
        projectKey,
        projectName: catalogSession?.projectName ?? inheritedProject?.projectName ?? "",
        title: catalogSession?.title ?? tabId,
        capabilities,
        sources,
        overriddenBy,
        restricted,
      });
    }
  }

  const projects: ShareEffectiveProjectAccess[] = Array.from(projectMap.values())
    .map((entry) => ({
      projectKey: entry.projectKey,
      projectCwd: entry.projectCwd,
      instanceId: entry.instanceId,
      projectName: entry.projectName,
      capabilities: entry.capabilities,
      sources: entry.sources,
      launchPolicy: mergeContributingLaunchPolicies(entry.launchContributors),
      hostLabel: entry.hostLabel,
      hostStatus: entry.hostStatus,
    }))
    .sort((a, b) => a.projectName.localeCompare(b.projectName));
  const snapshotProjects: MemberServerGrantSnapshot["projects"] = {};
  for (const p of projects) {
    snapshotProjects[p.projectKey] = {
      capabilities: p.capabilities,
      projectName: p.projectName,
      projectHandle: resolveProjectHandle ? resolveProjectHandle(p.projectKey) : p.projectKey,
      hostLabel: p.hostLabel,
      hostStatus: p.hostStatus,
      launchPolicy: p.launchPolicy,
    };
  }

  return {
    report: {
      blockedReason: null,
      projects,
      sessions: effectiveSessions,
    },
    snapshot: {
      projects: snapshotProjects,
      sessionOverrides,
    },
  };
}

/** Pure host helper for #1932-#1936 capability checks on a project. */
export function memberHasProjectCapability(
  snapshot: MemberServerGrantSnapshot | undefined,
  projectKey: string,
  capability: ShareCapability,
): boolean {
  if (!snapshot) return false;
  const entry = snapshot.projects[projectKey];
  if (!entry) return false;
  return entry.capabilities.includes(capability);
}

/** Pure host helper for #1932-#1936 capability checks on a session. */
export function memberHasSessionCapability(
  snapshot: MemberServerGrantSnapshot | undefined,
  projectKey: string | undefined,
  tabId: string,
  capability: ShareCapability,
): boolean {
  if (!snapshot) return false;
  if (Object.prototype.hasOwnProperty.call(snapshot.sessionOverrides, tabId)) {
    return snapshot.sessionOverrides[tabId]!.capabilities.includes(capability);
  }
  if (!projectKey) return false;
  return memberHasProjectCapability(snapshot, projectKey, capability);
}
