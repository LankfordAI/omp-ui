import { useMemo, useState } from "react";
import {
  isUsableShareLink,
  MEMBER_ACCESS_TTL_CHOICES,
  MEMBER_INVITE_TTL_CHOICES,
} from "@omp-ui/core/native-share";
import {
  capabilitiesToRolePreset,
  makeShareProjectKey,
  MAX_SHARE_LAUNCH_CONCURRENT,
  MAX_SHARE_LAUNCH_COST_USD,
  normalizeShareCapabilities,
  normalizeShareLaunchPolicy,
  SHARE_ROLE_PRESET_CAPABILITIES,
  type ShareCapability,
  type ShareLaunchWorkspaceMode,
  type SharePersonSummary,
  type ShareProjectGrant,
  type ShareProjectLaunchPolicy,
  type ShareRolePreset,
} from "@omp-ui/core/share-people";
import { useStore } from "../../store";
import type { DomainViewContext } from "./omp-helpers";

function presetCaps(preset: Exclude<ShareRolePreset, "custom">): ShareCapability[] {
  return [...SHARE_ROLE_PRESET_CAPABILITIES[preset]];
}

function presenceTone(state: SharePersonSummary["presenceState"]): string {
  switch (state) {
    case "online":
      return "text-emerald-400 border-emerald-500/40 bg-emerald-500/10";
    case "invited":
      return "text-sky-400 border-sky-500/40 bg-sky-500/10";
    case "suspended":
      return "text-amber-400 border-amber-500/40 bg-amber-500/10";
    case "expired":
      return "text-rose-400 border-rose-500/40 bg-rose-500/10";
    default:
      return "text-[var(--color-ink-muted)] border-[var(--color-border)] bg-[var(--color-surface-elevated)]";
  }
}

export function PeopleDomain({ ctx }: { ctx: DomainViewContext }) {
  const peopleState = useStore((s) => s.sharePeopleState);
  const backendState = useStore((s) => s.state);
  const nativeShares = useStore((s) => s.nativeShares);
  const nativeProjectShares = useStore((s) => s.nativeProjectShares);
  const setApprovalDefault = useStore((s) => s.setSharePeopleApprovalDefault);
  const createPerson = useStore((s) => s.createSharePerson);
  const deletePerson = useStore((s) => s.deleteSharePerson);
  const suspendPerson = useStore((s) => s.suspendSharePerson);
  const restorePerson = useStore((s) => s.restoreSharePerson);
  const revokePersonAccess = useStore((s) => s.revokeSharePersonAccess);
  const rotateCredentials = useStore((s) => s.rotateSharePersonCredentials);
  const issueInvite = useStore((s) => s.issueSharePersonInvite);
  const revokeInvite = useStore((s) => s.revokeSharePersonInvite);
  const approveDevice = useStore((s) => s.approveShareMemberDevice);
  const denyDevice = useStore((s) => s.denyShareMemberDevice);
  const revokeDevice = useStore((s) => s.revokeShareMemberDevice);
  const setPersonGrants = useStore((s) => s.setSharePersonGrants);
  const createGroup = useStore((s) => s.createShareGroup);
  const deleteGroup = useStore((s) => s.deleteShareGroup);
  const setGroupMembers = useStore((s) => s.setShareGroupMembers);
  const setGroupGrants = useStore((s) => s.setShareGroupGrants);
  const stopNativeShare = useStore((s) => s.stopNativeShare);
  const stopNativeProjectShare = useStore((s) => s.stopNativeProjectShare);
  const managedShare = useStore((s) => s.managedShare);
  const ephemeralCloudflaredActive =
    managedShare.status === "reachable" && managedShare.activeProvider === "cloudflared";

  const [selectedPersonId, setSelectedPersonId] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [newNote, setNewNote] = useState("");
  const [newPreset, setNewPreset] = useState<Exclude<ShareRolePreset, "custom">>("viewer");
  const [newExpiryMs, setNewExpiryMs] = useState<number | null>(null);
  const [inviteTtlMs, setInviteTtlMs] = useState<number>(MEMBER_INVITE_TTL_CHOICES[0].ms);
  const [inviteRequireApproval, setInviteRequireApproval] = useState<boolean>(
    peopleState.requireApprovalByDefault,
  );
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [newGroupName, setNewGroupName] = useState("");
  const [newGroupDesc, setNewGroupDesc] = useState("");
  const [confirmAction, setConfirmAction] = useState<{
    kind: "revoke-person" | "delete-person" | "delete-group";
    id: string;
  } | null>(null);

  const allProjects = useMemo(() => {
    const out: Array<{ projectCwd: string; instanceId: string | null; projectName: string }> = [];
    for (const g of backendState?.projects ?? []) {
      out.push({ projectCwd: g.project.path, instanceId: null, projectName: g.project.name });
    }
    for (const inst of backendState?.remoteInstances ?? []) {
      if (inst.status !== "joined") continue;
      for (const g of inst.projects) {
        out.push({
          projectCwd: g.project.path,
          instanceId: inst.id,
          projectName: `${g.project.name} (${inst.id})`,
        });
      }
    }
    return out;
  }, [backendState]);

  const selectedPerson =
    peopleState.people.find((p) => p.personId === selectedPersonId) ??
    peopleState.people[0] ??
    null;

  // Project scope: People & access
  if (ctx.scope === "project") {
    const projCwd = ctx.projectCwd;
    const instId = ctx.instanceId ?? null;
    const pKey = projCwd ? makeShareProjectKey(projCwd, instId) : "";
    const matchingPeople = peopleState.people.filter((p) =>
      p.effectiveAccess.projects.some((ep) => ep.projectKey === pKey),
    );
    return (
      <div className="space-y-4">
        <div>
          <h3 className="text-sm font-semibold text-[var(--color-ink)]">People with access</h3>
          <p className="text-xs text-[var(--color-ink-muted)] mt-0.5">
            Named members who can reach this project through direct or group grants.
          </p>
        </div>
        {matchingPeople.length === 0 ? (
          <p className="text-xs text-[var(--color-ink-muted)]">
            No named people have access to this project yet.
          </p>
        ) : (
          <div className="space-y-2">
            {matchingPeople.map((person) => {
              const eff = person.effectiveAccess.projects.find((ep) => ep.projectKey === pKey);
              return (
                <div
                  key={person.personId}
                  className="flex items-center justify-between gap-3 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-3 py-2"
                >
                  <div>
                    <div className="text-xs font-medium text-[var(--color-ink)]">
                      {person.displayName}
                    </div>
                    <div className="text-[11px] text-[var(--color-ink-muted)]">
                      {eff?.sources
                        .map((s) => (s.kind === "group-project" ? `Group: ${s.groupName}` : "Direct"))
                        .join(" · ")}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="rounded-full border border-[var(--color-border)] px-2 py-0.5 text-[10px] text-[var(--color-ink)]">
                      {eff ? capabilitiesToRolePreset(eff.capabilities) : "viewer"}
                    </span>
                    <span
                      className={`rounded-full border px-2 py-0.5 text-[10px] capitalize ${presenceTone(person.presenceState)}`}
                    >
                      {person.presenceState}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  // Global sub-tab: Temporary links
  if (ctx.subTab === "temporary-links") {
    return (
      <div className="space-y-4">
        <div>
          <h3 className="text-sm font-semibold text-[var(--color-ink)]">Temporary guest links</h3>
          <p className="text-xs text-[var(--color-ink-muted)] mt-0.5">
            One-off session and project guest links remain isolated from named member accounts.
          </p>
        </div>
        {nativeShares.length === 0 && nativeProjectShares.length === 0 ? (
          <p className="text-xs text-[var(--color-ink-muted)]">No active temporary guest links.</p>
        ) : (
          <div className="space-y-2">
            {nativeProjectShares.map((ps) => (
              <div
                key={`${ps.instanceId ?? "local"}:${ps.projectCwd}`}
                className="flex items-center justify-between rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-3 py-2"
              >
                <div>
                  <div className="text-xs font-medium text-[var(--color-ink)]">
                    Project: {ps.projectName}
                  </div>
                  <div className="text-[11px] text-[var(--color-ink-muted)]">
                    {ps.links.filter((l) => isUsableShareLink(l, Date.now())).length} link(s) · {ps.guests.filter((g) => g.connected).length} connected
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void stopNativeProjectShare(ps.projectCwd, ps.instanceId)}
                  className="rounded border border-[var(--color-border)] px-2 py-1 text-xs text-rose-400 hover:bg-rose-500/10"
                >
                  Stop project sharing
                </button>
              </div>
            ))}
            {nativeShares.map((ts) => (
              <div
                key={ts.tabId}
                className="flex items-center justify-between rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-3 py-2"
              >
                <div>
                  <div className="text-xs font-medium text-[var(--color-ink)]">
                    Session: {ts.tabId}
                  </div>
                  <div className="text-[11px] text-[var(--color-ink-muted)]">
                    {ts.links.filter((l) => isUsableShareLink(l, Date.now())).length} link(s) · {ts.guests.filter((g) => g.connected).length} connected
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void stopNativeShare(ts.tabId)}
                  className="rounded border border-[var(--color-border)] px-2 py-1 text-xs text-rose-400 hover:bg-rose-500/10"
                >
                  Stop direct sharing
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  // Global sub-tab: Groups
  if (ctx.subTab === "groups") {
    return (
      <div className="space-y-5">
        <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-elevated)] p-3 space-y-2">
          <div className="text-xs font-semibold text-[var(--color-ink)]">Create group</div>
          <div className="flex flex-wrap gap-2">
            <input
              type="text"
              value={newGroupName}
              onChange={(e) => setNewGroupName(e.target.value)}
              placeholder="Group name (e.g. Engineering)"
              className="flex-1 min-w-[160px] rounded border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1.5 text-xs text-[var(--color-ink)]"
            />
            <input
              type="text"
              value={newGroupDesc}
              onChange={(e) => setNewGroupDesc(e.target.value)}
              placeholder="Optional description"
              className="flex-1 min-w-[160px] rounded border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1.5 text-xs text-[var(--color-ink)]"
            />
            <button
              type="button"
              disabled={!newGroupName.trim()}
              onClick={() => {
                void createGroup({ name: newGroupName.trim(), description: newGroupDesc.trim() });
                setNewGroupName("");
                setNewGroupDesc("");
              }}
              className="rounded bg-[var(--color-accent)] px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40"
            >
              Add group
            </button>
          </div>
        </div>

        {peopleState.groups.length === 0 ? (
          <p className="text-xs text-[var(--color-ink-muted)]">No groups created yet.</p>
        ) : (
          <div className="space-y-3">
            {peopleState.groups.map((group) => (
              <div
                key={group.groupId}
                className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-elevated)] p-3 space-y-3"
              >
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-xs font-semibold text-[var(--color-ink)]">{group.name}</div>
                    {group.description && (
                      <div className="text-[11px] text-[var(--color-ink-muted)]">{group.description}</div>
                    )}
                  </div>
                  {confirmAction?.kind === "delete-group" && confirmAction.id === group.groupId ? (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmAction(null);
                          void deleteGroup(group.groupId);
                        }}
                        className="rounded bg-rose-600 px-2 py-1 text-[11px] font-medium text-white"
                      >
                        Confirm delete
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmAction(null)}
                        className="rounded border border-[var(--color-border)] px-2 py-1 text-[11px] text-[var(--color-ink-muted)]"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmAction({ kind: "delete-group", id: group.groupId })}
                      className="rounded border border-[var(--color-border)] px-2 py-1 text-[11px] text-rose-400 hover:bg-rose-500/10"
                    >
                      Delete
                    </button>
                  )}
                </div>

                <div>
                  <div className="text-[11px] font-medium text-[var(--color-ink-muted)] mb-1">
                    Members ({group.memberPersonIds.length})
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {peopleState.people.map((p) => {
                      const checked = group.memberPersonIds.includes(p.personId);
                      return (
                        <label
                          key={p.personId}
                          className="inline-flex items-center gap-1.5 rounded border border-[var(--color-border)] px-2 py-1 text-xs text-[var(--color-ink)] cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => {
                              const next = checked
                                ? group.memberPersonIds.filter((id) => id !== p.personId)
                                : [...group.memberPersonIds, p.personId];
                              void setGroupMembers(group.groupId, next);
                            }}
                          />
                          {p.displayName}
                        </label>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <div className="text-[11px] font-medium text-[var(--color-ink-muted)] mb-1">
                    Project grants
                  </div>
                  <div className="space-y-1.5">
                    {allProjects.map((proj) => {
                      const existing = group.projectGrants.find(
                        (g) => g.projectCwd === proj.projectCwd && g.instanceId === proj.instanceId,
                      );
                      const baseRole = !existing
                        ? "none"
                        : existing.capabilities.includes("participate")
                          ? "collaborator"
                          : "viewer";
                      const hasStart = existing?.capabilities.includes("start_session") ?? false;
                      const hasResume = existing?.capabilities.includes("resume_session") ?? false;
                      const policy = normalizeShareLaunchPolicy(existing?.launchPolicy);
                      const updateGroupProjectGrant = (
                        nextCaps: ShareCapability[] | null,
                        nextPolicy?: ShareProjectLaunchPolicy,
                      ) => {
                        const rest = group.projectGrants.filter(
                          (g) =>
                            !(g.projectCwd === proj.projectCwd && g.instanceId === proj.instanceId),
                        );
                        const nextGrants: ShareProjectGrant[] =
                          nextCaps === null
                            ? rest
                            : [
                                ...rest,
                                {
                                  grantId: existing?.grantId ?? "",
                                  projectCwd: proj.projectCwd,
                                  instanceId: proj.instanceId,
                                  projectName: proj.projectName,
                                  capabilities: normalizeShareCapabilities(nextCaps),
                                  ...(nextPolicy !== undefined
                                    ? { launchPolicy: nextPolicy }
                                    : existing?.launchPolicy !== undefined
                                      ? { launchPolicy: existing.launchPolicy }
                                      : {}),
                                },
                              ];
                        void setGroupGrants(group.groupId, {
                          projectGrants: nextGrants,
                          sessionGrants: group.sessionGrants,
                          sessionRestrictions: group.sessionRestrictions,
                        });
                      };
                      return (
                        <div
                          key={makeShareProjectKey(proj.projectCwd, proj.instanceId)}
                          className="space-y-1 rounded border border-[var(--color-border)]/60 p-2 text-xs"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[var(--color-ink)]">{proj.projectName}</span>
                            <select
                              value={baseRole}
                              onChange={(e) => {
                                const val = e.target.value;
                                if (val === "none") {
                                  updateGroupProjectGrant(null);
                                  return;
                                }
                                const nextCaps: ShareCapability[] = [
                                  ...presetCaps(val === "collaborator" ? "collaborator" : "viewer"),
                                  ...(hasStart ? (["start_session"] as const) : []),
                                  ...(hasResume ? (["resume_session"] as const) : []),
                                ];
                                updateGroupProjectGrant(nextCaps);
                              }}
                              className="rounded border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1 text-xs text-[var(--color-ink)]"
                            >
                              <option value="none">No access</option>
                              <option value="viewer">Viewer</option>
                              <option value="collaborator">Collaborator</option>
                            </select>
                          </div>
                          {baseRole !== "none" && (
                            <div className="flex flex-wrap items-center gap-3 pt-1 text-[11px] text-[var(--color-ink-muted)]">
                              <label className="flex items-center gap-1">
                                <input
                                  type="checkbox"
                                  checked={hasStart}
                                  onChange={(e) => {
                                    const caps: ShareCapability[] = (
                                      existing?.capabilities ?? ["view"]
                                    ).filter((c) => c !== "start_session");
                                    if (e.target.checked) caps.push("start_session");
                                    updateGroupProjectGrant(caps);
                                  }}
                                />
                                Start session
                              </label>
                              <label className="flex items-center gap-1">
                                <input
                                  type="checkbox"
                                  checked={hasResume}
                                  onChange={(e) => {
                                    const caps: ShareCapability[] = (
                                      existing?.capabilities ?? ["view"]
                                    ).filter((c) => c !== "resume_session");
                                    if (e.target.checked) caps.push("resume_session");
                                    updateGroupProjectGrant(caps);
                                  }}
                                />
                                Resume session
                              </label>
                            </div>
                          )}
                          {baseRole !== "none" && (hasStart || hasResume) && (
                            <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px]">
                              <select
                                aria-label={`${proj.projectName} workspace policy`}
                                value={policy.workspace}
                                onChange={(e) =>
                                  updateGroupProjectGrant(existing?.capabilities ?? ["view"], {
                                    ...policy,
                                    workspace: e.target.value as ShareLaunchWorkspaceMode,
                                  })
                                }
                                className="rounded border border-[var(--color-border)] bg-[var(--color-surface)] px-1.5 py-0.5 text-[11px] text-[var(--color-ink)]"
                              >
                                <option value="inherit">Workspace: Inherit</option>
                                <option value="worktree">Workspace: Worktree</option>
                                <option value="checkout">Workspace: Checkout</option>
                              </select>
                              <input
                                type="number"
                                aria-label={`${proj.projectName} spend cap`}
                                min={0.01}
                                max={1000}
                                step="0.5"
                                placeholder="Cap $"
                                value={policy.maxCostUsd ?? ""}
                                onChange={(e) => {
                                  const v = e.target.value.trim() ? Number.parseFloat(e.target.value) : null;
                                  updateGroupProjectGrant(
                                    existing?.capabilities ?? ["view"],
                                    normalizeShareLaunchPolicy({
                                      ...policy,
                                      maxCostUsd:
                                        v !== null && Number.isFinite(v) && v > 0
                                          ? Math.min(v, MAX_SHARE_LAUNCH_COST_USD)
                                          : null,
                                    }),
                                  );
                                }}
                                className="w-20 rounded border border-[var(--color-border)] bg-[var(--color-surface)] px-1.5 py-0.5 text-[11px] text-[var(--color-ink)]"
                              />
                              <input
                                type="number"
                                aria-label={`${proj.projectName} max concurrent`}
                                min={1}
                                max={32}
                                placeholder="Max 4"
                                value={policy.maxConcurrentSessions ?? ""}
                                onChange={(e) => {
                                  const v = e.target.value.trim() ? Number.parseInt(e.target.value, 10) : null;
                                  updateGroupProjectGrant(
                                    existing?.capabilities ?? ["view"],
                                    normalizeShareLaunchPolicy({
                                      ...policy,
                                      maxConcurrentSessions:
                                        v !== null && Number.isInteger(v) && v >= 1
                                          ? Math.min(v, MAX_SHARE_LAUNCH_CONCURRENT)
                                          : null,
                                    }),
                                  );
                                }}
                                className="w-16 rounded border border-[var(--color-border)] bg-[var(--color-surface)] px-1.5 py-0.5 text-[11px] text-[var(--color-ink)]"
                              />
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  // Global sub-tab: People (default)
  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-3 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-3 py-2">
        <div>
          <div className="text-xs font-medium text-[var(--color-ink)]">
            Require owner approval for new devices by default
          </div>
          <div className="text-[11px] text-[var(--color-ink-muted)]">
            New device enrollments wait for out-of-band 6-character code confirmation.
          </div>
        </div>
        <input
          type="checkbox"
          checked={peopleState.requireApprovalByDefault}
          onChange={(e) => {
            setInviteRequireApproval(e.target.checked);
            void setApprovalDefault(e.target.checked);
          }}
        />
      </div>

      {/* Create person before inviting */}
      <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-elevated)] p-3 space-y-2.5">
        <div className="text-xs font-semibold text-[var(--color-ink)]">Add person</div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <input
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="Full name (e.g. Alex Morgan)"
            className="rounded border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1.5 text-xs text-[var(--color-ink)]"
          />
          <input
            type="text"
            value={newNote}
            onChange={(e) => setNewNote(e.target.value)}
            placeholder="Optional note"
            className="rounded border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1.5 text-xs text-[var(--color-ink)]"
          />
          <select
            value={newPreset}
            onChange={(e) => setNewPreset(e.target.value as Exclude<ShareRolePreset, "custom">)}
            className="rounded border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1.5 text-xs text-[var(--color-ink)]"
          >
            <option value="viewer">Default preset: Viewer</option>
            <option value="collaborator">Default preset: Collaborator</option>
          </select>
          <select
            value={newExpiryMs === null ? "never" : String(newExpiryMs)}
            onChange={(e) =>
              setNewExpiryMs(e.target.value === "never" ? null : Number(e.target.value))
            }
            className="rounded border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1.5 text-xs text-[var(--color-ink)]"
          >
            {MEMBER_ACCESS_TTL_CHOICES.map((c) => (
              <option key={c.label} value={c.ms === null ? "never" : String(c.ms)}>
                Membership expires: {c.label}
              </option>
            ))}
          </select>
        </div>
        <button
          type="button"
          disabled={!newName.trim()}
          onClick={() => {
            const expiresAtMs = newExpiryMs === null ? null : Date.now() + newExpiryMs;
            void createPerson({
              displayName: newName.trim(),
              note: newNote.trim(),
              defaultPreset: newPreset,
              expiresAtMs,
            }).then((created) => {
              if (created) setSelectedPersonId(created.personId);
            });
            setNewName("");
            setNewNote("");
          }}
          className="rounded bg-[var(--color-accent)] px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40"
        >
          Create person
        </button>
      </div>

      {/* People list + detail */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="space-y-1.5">
          {peopleState.people.length === 0 ? (
            <p className="text-xs text-[var(--color-ink-muted)]">No people added yet.</p>
          ) : (
            peopleState.people.map((p) => {
              const active = selectedPerson?.personId === p.personId;
              return (
                <button
                  key={p.personId}
                  type="button"
                  onClick={() => setSelectedPersonId(p.personId)}
                  className={`w-full text-left rounded-lg border px-3 py-2 transition ${
                    active
                      ? "border-[var(--color-accent)] bg-[var(--color-surface-elevated)]"
                      : "border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-elevated)]"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-[var(--color-ink)] truncate">
                      {p.displayName}
                    </span>
                    <span
                      className={`rounded-full border px-1.5 py-0.5 text-[10px] capitalize ${presenceTone(p.presenceState)}`}
                    >
                      {p.presenceState}
                    </span>
                  </div>
                  <div className="text-[11px] text-[var(--color-ink-muted)] mt-0.5">
                    {p.devices.length} device(s) · {p.effectiveAccess.projects.length} project(s)
                    {p.pendingDevices.length > 0 && (
                      <span className="ml-1.5 text-amber-400 font-medium">
                        · {p.pendingDevices.length} pending
                      </span>
                    )}
                  </div>
                </button>
              );
            })
          )}
        </div>

        {selectedPerson && (
          <div className="lg:col-span-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-elevated)] p-4 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h4 className="text-sm font-semibold text-[var(--color-ink)]">
                  {selectedPerson.displayName}
                </h4>
                {selectedPerson.note && (
                  <p className="text-xs text-[var(--color-ink-muted)]">{selectedPerson.note}</p>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {selectedPerson.status === "active" ? (
                  <button
                    type="button"
                    onClick={() => void suspendPerson(selectedPerson.personId)}
                    className="rounded border border-[var(--color-border)] px-2 py-1 text-[11px] text-amber-400 hover:bg-amber-500/10"
                  >
                    Suspend
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void restorePerson(selectedPerson.personId)}
                    className="rounded border border-[var(--color-border)] px-2 py-1 text-[11px] text-emerald-400 hover:bg-emerald-500/10"
                  >
                    Restore
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void rotateCredentials(selectedPerson.personId)}
                  className="rounded border border-[var(--color-border)] px-2 py-1 text-[11px] text-[var(--color-ink)] hover:bg-[var(--color-surface)]"
                >
                  Rotate credentials
                </button>
                {confirmAction?.kind === "revoke-person" && confirmAction.id === selectedPerson.personId ? (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmAction(null);
                        void revokePersonAccess(selectedPerson.personId);
                      }}
                      className="rounded bg-rose-600 px-2 py-1 text-[11px] font-medium text-white"
                    >
                      Confirm revoke
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmAction(null)}
                      className="rounded border border-[var(--color-border)] px-2 py-1 text-[11px] text-[var(--color-ink-muted)]"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmAction({ kind: "revoke-person", id: selectedPerson.personId })}
                    className="rounded border border-[var(--color-border)] px-2 py-1 text-[11px] text-rose-400 hover:bg-rose-500/10"
                  >
                    Revoke access
                  </button>
                )}
                {confirmAction?.kind === "delete-person" && confirmAction.id === selectedPerson.personId ? (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmAction(null);
                        void deletePerson(selectedPerson.personId);
                      }}
                      className="rounded bg-rose-600 px-2 py-1 text-[11px] font-medium text-white"
                    >
                      Confirm delete
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmAction(null)}
                      className="rounded border border-[var(--color-border)] px-2 py-1 text-[11px] text-[var(--color-ink-muted)]"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmAction({ kind: "delete-person", id: selectedPerson.personId })}
                    className="rounded border border-[var(--color-border)] px-2 py-1 text-[11px] text-rose-400 hover:bg-rose-500/10"
                  >
                    Delete
                  </button>
                )}
              </div>
            </div>

            {/* Pending device approvals */}
            {selectedPerson.pendingDevices.length > 0 && (
              <div className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-500/5 p-3">
                <div className="text-xs font-semibold text-amber-300">
                  Pending device approval
                </div>
                {selectedPerson.pendingDevices.map((dev) => (
                  <div
                    key={dev.deviceId}
                    className="flex items-center justify-between gap-3 rounded border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2"
                  >
                    <div>
                      <div className="text-xs font-medium text-[var(--color-ink)]">
                        {dev.label}{" "}
                        <span className="font-mono text-amber-300 ml-1.5">
                          Code: {dev.verificationCode}
                        </span>
                      </div>
                      <div className="text-[11px] text-[var(--color-ink-muted)]">
                        {dev.remoteAddress} · {dev.credentialType}
                      </div>
                    </div>
                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        onClick={() => void approveDevice(selectedPerson.personId, dev.deviceId)}
                        className="rounded bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white"
                      >
                        Approve
                      </button>
                      <button
                        type="button"
                        onClick={() => void denyDevice(selectedPerson.personId, dev.deviceId)}
                        className="rounded border border-[var(--color-border)] px-2.5 py-1 text-xs text-rose-400"
                      >
                        Deny
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Enrollment invite */}
            <div className="space-y-2 border-t border-[var(--color-border)] pt-3">
              <div className="text-xs font-semibold text-[var(--color-ink)]">
                Device enrollment invite
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={inviteTtlMs}
                  onChange={(e) => setInviteTtlMs(Number(e.target.value))}
                  className="rounded border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1 text-xs text-[var(--color-ink)]"
                >
                  {MEMBER_INVITE_TTL_CHOICES.map((c) => (
                    <option key={c.label} value={c.ms}>
                      Expires in {c.label}
                    </option>
                  ))}
                </select>
                <label className="inline-flex items-center gap-1.5 text-xs text-[var(--color-ink-muted)]">
                  <input
                    type="checkbox"
                    checked={inviteRequireApproval}
                    onChange={(e) => setInviteRequireApproval(e.target.checked)}
                  />
                  Require approval
                </label>
                <button
                  type="button"
                  onClick={() =>
                    // Ephemeral Cloudflare Quick Tunnel hostnames rotate on restart; passkeys bind to hostname.
                    void issueInvite(selectedPerson.personId, {
                      ttlMs: inviteTtlMs,
                      requireApproval: inviteRequireApproval,
                    })
                  }
                  className="rounded bg-[var(--color-accent)] px-2.5 py-1 text-xs font-medium text-white"
                >
                  {selectedPerson.activeInvite ? "Reissue invite" : "Issue invite"}
                </button>
                {selectedPerson.activeInvite && (
                  <button
                    type="button"
                    onClick={() => void revokeInvite(selectedPerson.personId)}
                    className="rounded border border-[var(--color-border)] px-2.5 py-1 text-xs text-rose-400"
                  >
                    Revoke invite
                  </button>
                )}
              </div>
              {ephemeralCloudflaredActive && (
                <p
                  role="note"
                  className="rounded border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-xs text-[var(--color-ink)]"
                >
                  {"Cloudflare Quick Tunnel uses an ephemeral trycloudflare.com hostname that rotates on restart. Passkeys bind to hostname — use Self-hosted relay or a stable Public share URL for durable passkey membership."}
                </p>
              )}
              {selectedPerson.activeInvite && (
                <div className="flex items-center gap-2 rounded border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1.5">
                  <span className="flex-1 truncate font-mono text-[11px] text-[var(--color-ink)]">
                    {selectedPerson.activeInvite.url ??
                      "Invite active (reissue to copy URL after host restart)"}
                  </span>
                  {selectedPerson.activeInvite.url && (
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard.writeText(selectedPerson.activeInvite!.url!);
                        setCopiedId(selectedPerson.activeInvite!.inviteId);
                        setTimeout(() => setCopiedId(null), 1500);
                      }}
                      className="rounded border border-[var(--color-border)] px-2 py-0.5 text-[11px] text-[var(--color-ink)]"
                    >
                      {copiedId === selectedPerson.activeInvite.inviteId ? "Copied" : "Copy"}
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Direct project grants */}
            <div className="space-y-2 border-t border-[var(--color-border)] pt-3">
              <div className="text-xs font-semibold text-[var(--color-ink)]">
                Direct project access
              </div>
              <div className="space-y-1.5">
                {allProjects.map((proj) => {
                  const existing = selectedPerson.projectGrants.find(
                    (g) => g.projectCwd === proj.projectCwd && g.instanceId === proj.instanceId,
                  );
                  const baseRole = !existing
                    ? "none"
                    : existing.capabilities.includes("participate")
                      ? "collaborator"
                      : "viewer";
                  const hasStart = existing?.capabilities.includes("start_session") ?? false;
                  const hasResume = existing?.capabilities.includes("resume_session") ?? false;
                  const policy = normalizeShareLaunchPolicy(existing?.launchPolicy);
                  const updatePersonProjectGrant = (
                    nextCaps: ShareCapability[] | null,
                    nextPolicy?: ShareProjectLaunchPolicy,
                  ) => {
                    const rest = selectedPerson.projectGrants.filter(
                      (g) =>
                        !(g.projectCwd === proj.projectCwd && g.instanceId === proj.instanceId),
                    );
                    const nextGrants: ShareProjectGrant[] =
                      nextCaps === null
                        ? rest
                        : [
                            ...rest,
                            {
                              grantId: existing?.grantId ?? "",
                              projectCwd: proj.projectCwd,
                              instanceId: proj.instanceId,
                              projectName: proj.projectName,
                              capabilities: normalizeShareCapabilities(nextCaps),
                              ...(nextPolicy !== undefined
                                ? { launchPolicy: nextPolicy }
                                : existing?.launchPolicy !== undefined
                                  ? { launchPolicy: existing.launchPolicy }
                                  : {}),
                            },
                          ];
                    void setPersonGrants(selectedPerson.personId, {
                      projectGrants: nextGrants,
                      sessionGrants: selectedPerson.sessionGrants,
                      sessionRestrictions: selectedPerson.sessionRestrictions,
                    });
                  };
                  return (
                    <div
                      key={makeShareProjectKey(proj.projectCwd, proj.instanceId)}
                      className="space-y-1 rounded border border-[var(--color-border)]/60 p-2 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[var(--color-ink)]">{proj.projectName}</span>
                        <select
                          value={baseRole}
                          onChange={(e) => {
                            const val = e.target.value;
                            if (val === "none") {
                              updatePersonProjectGrant(null);
                              return;
                            }
                            const nextCaps: ShareCapability[] = [
                              ...presetCaps(val === "collaborator" ? "collaborator" : "viewer"),
                              ...(hasStart ? (["start_session"] as const) : []),
                              ...(hasResume ? (["resume_session"] as const) : []),
                            ];
                            updatePersonProjectGrant(nextCaps);
                          }}
                          className="rounded border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1 text-xs text-[var(--color-ink)]"
                        >
                          <option value="none">No direct grant</option>
                          <option value="viewer">Viewer</option>
                          <option value="collaborator">Collaborator</option>
                        </select>
                      </div>
                      {baseRole !== "none" && (
                        <div className="flex flex-wrap items-center gap-3 pt-1 text-[11px] text-[var(--color-ink-muted)]">
                          <label className="flex items-center gap-1">
                            <input
                              type="checkbox"
                              checked={hasStart}
                              onChange={(e) => {
                                const caps: ShareCapability[] = (
                                  existing?.capabilities ?? ["view"]
                                ).filter((c) => c !== "start_session");
                                if (e.target.checked) caps.push("start_session");
                                updatePersonProjectGrant(caps);
                              }}
                            />
                            Start session
                          </label>
                          <label className="flex items-center gap-1">
                            <input
                              type="checkbox"
                              checked={hasResume}
                              onChange={(e) => {
                                const caps: ShareCapability[] = (
                                  existing?.capabilities ?? ["view"]
                                ).filter((c) => c !== "resume_session");
                                if (e.target.checked) caps.push("resume_session");
                                updatePersonProjectGrant(caps);
                              }}
                            />
                            Resume session
                          </label>
                        </div>
                      )}
                      {baseRole !== "none" && (hasStart || hasResume) && (
                        <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px]">
                          <select
                            aria-label={`${proj.projectName} workspace policy`}
                            value={policy.workspace}
                            onChange={(e) =>
                              updatePersonProjectGrant(existing?.capabilities ?? ["view"], {
                                ...policy,
                                workspace: e.target.value as ShareLaunchWorkspaceMode,
                              })
                            }
                            className="rounded border border-[var(--color-border)] bg-[var(--color-surface)] px-1.5 py-0.5 text-[11px] text-[var(--color-ink)]"
                          >
                            <option value="inherit">Workspace: Inherit</option>
                            <option value="worktree">Workspace: Worktree</option>
                            <option value="checkout">Workspace: Checkout</option>
                          </select>
                          <input
                            type="number"
                            aria-label={`${proj.projectName} spend cap`}
                            min={0.01}
                            max={1000}
                            step="0.5"
                            placeholder="Cap $"
                            value={policy.maxCostUsd ?? ""}
                            onChange={(e) => {
                              const v = e.target.value.trim() ? Number.parseFloat(e.target.value) : null;
                              updatePersonProjectGrant(
                                existing?.capabilities ?? ["view"],
                                normalizeShareLaunchPolicy({
                                  ...policy,
                                  maxCostUsd:
                                    v !== null && Number.isFinite(v) && v > 0
                                      ? Math.min(v, MAX_SHARE_LAUNCH_COST_USD)
                                      : null,
                                }),
                              );
                            }}
                            className="w-20 rounded border border-[var(--color-border)] bg-[var(--color-surface)] px-1.5 py-0.5 text-[11px] text-[var(--color-ink)]"
                          />
                          <input
                            type="number"
                            aria-label={`${proj.projectName} max concurrent`}
                            min={1}
                            max={32}
                            placeholder="Max 4"
                            value={policy.maxConcurrentSessions ?? ""}
                            onChange={(e) => {
                              const v = e.target.value.trim() ? Number.parseInt(e.target.value, 10) : null;
                              updatePersonProjectGrant(
                                existing?.capabilities ?? ["view"],
                                normalizeShareLaunchPolicy({
                                  ...policy,
                                  maxConcurrentSessions:
                                    v !== null && Number.isInteger(v) && v >= 1
                                      ? Math.min(v, MAX_SHARE_LAUNCH_CONCURRENT)
                                      : null,
                                }),
                              );
                            }}
                            className="w-16 rounded border border-[var(--color-border)] bg-[var(--color-surface)] px-1.5 py-0.5 text-[11px] text-[var(--color-ink)]"
                          />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Enrolled devices */}
            <div className="space-y-2 border-t border-[var(--color-border)] pt-3">
              <div className="text-xs font-semibold text-[var(--color-ink)]">
                Enrolled devices ({selectedPerson.devices.length})
              </div>
              {selectedPerson.devices.length === 0 ? (
                <p className="text-xs text-[var(--color-ink-muted)]">No devices enrolled yet.</p>
              ) : (
                <div className="space-y-1.5">
                  {selectedPerson.devices.map((dev) => (
                    <div
                      key={dev.deviceId}
                      className="flex items-center justify-between rounded border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1.5 text-xs"
                    >
                      <div>
                        <span className="font-medium text-[var(--color-ink)]">{dev.label}</span>
                        <span className="ml-2 text-[11px] text-[var(--color-ink-muted)]">
                          {dev.credentialType === "passkey" ? "Passkey" : "Browser token"}
                          {dev.connected ? " · Online" : ""}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => void revokeDevice(selectedPerson.personId, dev.deviceId)}
                        className="rounded border border-[var(--color-border)] px-2 py-0.5 text-[11px] text-rose-400"
                      >
                        Revoke
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Effective access inspector */}
            <div className="space-y-2 border-t border-[var(--color-border)] pt-3">
              <div className="text-xs font-semibold text-[var(--color-ink)]">Effective access</div>
              {selectedPerson.effectiveAccess.blockedReason ? (
                <p className="text-xs text-rose-400">
                  Access blocked: {selectedPerson.effectiveAccess.blockedReason}.
                </p>
              ) : selectedPerson.effectiveAccess.projects.length === 0 ? (
                <p className="text-xs text-[var(--color-ink-muted)]">No effective project access.</p>
              ) : (
                <div className="space-y-1.5">
                  {selectedPerson.effectiveAccess.projects.map((ep) => (
                    <div
                      key={ep.projectKey}
                      className="flex items-center justify-between rounded border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1.5 text-xs"
                    >
                      <div>
                        <div className="font-medium text-[var(--color-ink)]">{ep.projectName}</div>
                        <div className="text-[11px] text-[var(--color-ink-muted)]">
                          {ep.sources
                            .map((s) =>
                              s.kind === "group-project" ? `Group: ${s.groupName}` : "Direct",
                            )
                            .join(" · ")}
                        </div>
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {ep.capabilities.map((cap) => (
                          <span
                            key={cap}
                            className="rounded-full border border-[var(--color-border)] px-1.5 py-0.5 text-[10px] text-[var(--color-ink)]"
                          >
                            {cap}
                          </span>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
