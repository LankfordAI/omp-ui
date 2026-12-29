import { describe, expect, it } from "vitest";
import { makeShareProjectKey, type SharePeopleSnapshot } from "@omp-ui/core/share-people";
import { sessionAudience } from "./native-share-audience";

describe("sessionAudience", () => {
  const now = 10_000;
  const tabId = "tab-1";
  const cwd = "/work/app";
  const projectKey = makeShareProjectKey(cwd, null);

  it("combines direct guests, project guests, unredeemed project invites, and active members", () => {
    const people: SharePeopleSnapshot = {
      enabled: true,
      requireApprovalByDefault: false,
      pendingApprovalCount: 0,
      groups: [],
      people: [
        {
          personId: "p-active",
          displayName: "Alex",
          note: "",
          status: "active",
          presenceState: "online",
          defaultPreset: "collaborator",
          expiresAtMs: null,
          credentialEpoch: 1,
          createdAtMs: 1,
          updatedAtMs: 1,
          groupIds: [],
          projectGrants: [],
          sessionGrants: [],
          sessionRestrictions: [],
          activeInvite: null,
          devices: [
            {
              deviceId: "d-1",
              label: "Phone",
              credentialType: "passkey",
              status: "active",
              createdAtMs: 1,
              lastSeenAtMs: now,
              connected: true,
              userAgent: "UA",
              remoteAddress: "127.0.0.1",
            },
          ],
          pendingDevices: [],
          effectiveAccess: {
            blockedReason: null,
            projects: [
              {
                projectKey,
                projectCwd: cwd,
                instanceId: null,
                projectName: "app",
                capabilities: ["view", "participate", "edit_shared_content"],
                sources: [],
                launchPolicy: { workspace: "inherit", model: null, maxCostUsd: null, maxConcurrentSessions: null },
                hostLabel: "host",
                hostStatus: "online",
              },
            ],
            sessions: [],
          },
        },
        {
          personId: "p-denied",
          displayName: "Blocked",
          note: "",
          status: "active",
          presenceState: "offline",
          defaultPreset: "viewer",
          expiresAtMs: null,
          credentialEpoch: 1,
          createdAtMs: 1,
          updatedAtMs: 1,
          groupIds: [],
          projectGrants: [],
          sessionGrants: [],
          sessionRestrictions: [],
          activeInvite: null,
          devices: [],
          pendingDevices: [],
          effectiveAccess: {
            blockedReason: null,
            projects: [
              {
                projectKey,
                projectCwd: cwd,
                instanceId: null,
                projectName: "app",
                capabilities: ["view"],
                sources: [],
                launchPolicy: { workspace: "inherit", model: null, maxCostUsd: null, maxConcurrentSessions: null },
                hostLabel: "host",
                hostStatus: "online",
              },
            ],
            sessions: [
              {
                tabId,
                projectKey,
                projectName: "app",
                title: "Session",
                capabilities: [],
                sources: [],
                overriddenBy: [],
                restricted: true,
              },
            ],
          },
        },
      ],
    };

    const result = sessionAudience(
      tabId,
      cwd,
      null,
      [
        {
          tabId,
          links: [],
          guests: [
            {
              guestId: "g-direct",
              shareId: "s-1",
              tabId,
              role: "viewer",
              displayName: "Alex",
              connected: true,
              joinedAtMs: 1,
              expiresAtMs: now + 5_000,
            },
          ],
        },
      ],
      [
        {
          projectCwd: cwd,
          instanceId: null,
          projectName: "app",
          links: [
            {
              shareId: "p-link-1",
              tabId: "",
              role: "participant",
              label: "Team",
              url: "https://example.test/share/p-link-1#sec",
              maxUses: 1,
              usesCount: 0,
              createdAtMs: 1,
              expiresAtMs: now + 5_000,
            },
            {
              shareId: "p-link-spent",
              tabId: "",
              role: "viewer",
              label: "Spent",
              url: null,
              maxUses: 1,
              usesCount: 1,
              createdAtMs: 1,
              expiresAtMs: now + 5_000,
            },
          ],
          guests: [
            {
              guestId: "g-proj",
              shareId: "p-link-spent",
              tabId: "",
              role: "viewer",
              displayName: "Sam",
              connected: false,
              joinedAtMs: 1,
              expiresAtMs: now + 5_000,
            },
          ],
        },
        {
          // Same path on a different instance must not match local null instanceId.
          projectCwd: cwd,
          instanceId: "remote-1",
          projectName: "app",
          links: [],
          guests: [
            {
              guestId: "g-other-inst",
              shareId: null,
              tabId: "",
              role: "viewer",
              displayName: "OtherInst",
              connected: true,
              joinedAtMs: 1,
              expiresAtMs: now + 5_000,
            },
          ],
        },
      ],
      people,
      now,
    );

    expect(result.directGuests.map((g) => g.guestId)).toEqual(["g-direct"]);
    expect(result.projectGuests.map((g) => g.guestId)).toEqual(["g-proj"]);
    expect(result.unredeemedProjectInvites.map((l) => l.shareId)).toEqual(["p-link-1"]);
    expect(result.members.map((m) => m.personId)).toEqual(["p-active"]);
    expect(result.connectedCount).toBe(2);
    expect(result.hasInheritedAccess).toBe(true);
  });
});
