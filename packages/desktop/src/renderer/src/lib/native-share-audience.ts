import {
  isUsableShareLink,
  type NativeShareGuestSummary,
  type NativeShareLinkSummary,
  type NativeShareProjectSummary,
  type NativeShareRole,
  type NativeShareTabSummary,
} from "@omp-ui/core/native-share";
import {
  makeShareProjectKey,
  type ShareCapability,
  type SharePeopleSnapshot,
} from "@omp-ui/core/share-people";

export type AudienceStatus = "connected" | "offline" | "invited";

export interface AudienceGuestRow {
  readonly key: string;
  readonly route: "direct" | "project";
  readonly guestId: string;
  readonly shareId: string | null;
  readonly displayName: string;
  readonly role: NativeShareRole;
  readonly status: "connected" | "offline";
  readonly expiresAtMs: number;
}

export interface AudienceMemberRow {
  readonly key: string;
  readonly route: "member";
  readonly personId: string;
  readonly displayName: string;
  readonly status: AudienceStatus;
  readonly capabilities: readonly ShareCapability[];
  readonly role: NativeShareRole;
  readonly canEditSharedContent: boolean;
  readonly restricted: boolean;
}

export interface AudienceProjectInviteRow {
  readonly key: string;
  readonly route: "project-invite";
  readonly shareId: string;
  readonly label: string;
  readonly guestDisplayName?: string;
  readonly role: NativeShareRole;
  readonly status: "invited";
  readonly expiresAtMs: number;
  readonly maxUses: number | null;
  readonly usesCount: number;
}

export interface SessionAudience {
  readonly directGuests: readonly AudienceGuestRow[];
  readonly projectGuests: readonly AudienceGuestRow[];
  readonly members: readonly AudienceMemberRow[];
  readonly unredeemedProjectInvites: readonly AudienceProjectInviteRow[];
  readonly totalPeople: number;
  readonly connectedCount: number;
  readonly hasInheritedAccess: boolean;
}

function projectMatches(
  summary: NativeShareProjectSummary,
  projectCwd: string | null | undefined,
  instanceId: string | null | undefined,
): boolean {
  if (!projectCwd) return false;
  return summary.projectCwd === projectCwd && (summary.instanceId ?? null) === (instanceId ?? null);
}

function toGuestRow(route: "direct" | "project", guest: NativeShareGuestSummary): AudienceGuestRow {
  return {
    key: `${route}:${guest.guestId}`,
    route,
    guestId: guest.guestId,
    shareId: guest.shareId,
    displayName: guest.displayName,
    role: guest.role,
    status: guest.connected ? "connected" : "offline",
    expiresAtMs: guest.expiresAtMs,
  };
}

function toProjectInviteRow(link: NativeShareLinkSummary): AudienceProjectInviteRow {
  return {
    key: `project-invite:${link.shareId}`,
    route: "project-invite",
    shareId: link.shareId,
    label: link.label,
    ...(link.guestDisplayName ? { guestDisplayName: link.guestDisplayName } : {}),
    role: link.role,
    status: "invited",
    expiresAtMs: link.expiresAtMs,
    maxUses: link.maxUses,
    usesCount: link.usesCount,
  };
}

/**
 * Pure selector computing everyone who currently has (or can redeem) access
 * to a specific native session across direct links, project links, and named members.
 */
export function sessionAudience(
  tabId: string,
  projectCwd: string | null | undefined,
  instanceId: string | null | undefined,
  direct: readonly NativeShareTabSummary[],
  projects: readonly NativeShareProjectSummary[],
  people: SharePeopleSnapshot | null | undefined,
  nowMs: number,
): SessionAudience {
  const directSummary = direct.find((t) => t.tabId === tabId);
  const directGuests: AudienceGuestRow[] = (directSummary?.guests ?? [])
    .filter((g) => g.expiresAtMs > nowMs)
    .map((g) => toGuestRow("direct", g));

  const projectSummary = projects.find((p) => projectMatches(p, projectCwd, instanceId));
  const projectGuests: AudienceGuestRow[] = (projectSummary?.guests ?? [])
    .filter((g) => g.expiresAtMs > nowMs)
    .map((g) => toGuestRow("project", g));

  const unredeemedProjectInvites: AudienceProjectInviteRow[] = (projectSummary?.links ?? [])
    .filter((l) => isUsableShareLink(l, nowMs))
    .map(toProjectInviteRow);

  const members: AudienceMemberRow[] = [];
  if (people) {
    const projectKey = projectCwd ? makeShareProjectKey(projectCwd, instanceId ?? null) : null;
    for (const person of people.people) {
      if (person.status !== "active") continue;
      if (person.effectiveAccess.blockedReason !== null) continue;
      if (person.expiresAtMs !== null && person.expiresAtMs <= nowMs) continue;

      const exactSession = person.effectiveAccess.sessions.find((s) => s.tabId === tabId);
      let capabilities: readonly ShareCapability[] = [];
      let restricted = false;

      if (exactSession !== undefined) {
        capabilities = exactSession.capabilities;
        restricted = exactSession.restricted;
      } else if (projectKey !== null) {
        const projAccess = person.effectiveAccess.projects.find((p) => p.projectKey === projectKey);
        if (projAccess !== undefined) {
          capabilities = projAccess.capabilities;
        }
      }

      if (!capabilities.includes("view")) continue;

      const hasConnectedDevice = person.devices.some((d) => d.status === "active" && d.connected);
      const hasEnrolledDevice = person.devices.some((d) => d.status === "active");
      const status: AudienceStatus = hasConnectedDevice
        ? "connected"
        : hasEnrolledDevice
          ? "offline"
          : "invited";

      const canParticipate = capabilities.includes("participate") || capabilities.includes("edit_shared_content");
      members.push({
        key: `member:${person.personId}`,
        route: "member",
        personId: person.personId,
        displayName: person.displayName,
        status,
        capabilities,
        role: canParticipate ? "participant" : "viewer",
        canEditSharedContent: capabilities.includes("edit_shared_content"),
        restricted,
      });
    }
  }

  const connectedCount =
    directGuests.filter((g) => g.status === "connected").length +
    projectGuests.filter((g) => g.status === "connected").length +
    members.filter((m) => m.status === "connected").length;

  const totalPeople = directGuests.length + projectGuests.length + members.length;
  const hasInheritedAccess =
    projectGuests.length > 0 || members.length > 0 || unredeemedProjectInvites.length > 0;

  return {
    directGuests,
    projectGuests,
    members,
    unredeemedProjectInvites,
    totalPeople,
    connectedCount,
    hasInheritedAccess,
  };
}
