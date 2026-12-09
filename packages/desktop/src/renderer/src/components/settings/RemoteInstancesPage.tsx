import { useState } from "react";
import type { RemoteInstanceInput, RemoteInstanceSummary } from "@omp-ui/core/types";
import {
  FLEET_MACHINE_TAG_PATTERN,
  FLEET_MACHINE_TAGS_MAX,
  FLEET_RUNGS,
  fleetRungAtLeast,
  fleetRungRank,
  type FleetGrantRecord,
  type FleetRung,
} from "@omp-ui/core/fleet";
import type { DiscoveredPeer } from "@omp-ui/core/fleet-discovery";
import type { FleetPairingInviteView, FleetPeerView, FleetPendingReturnInvite } from "@omp-ui/core/fleet-peers";
import { defaultNickname, normalizeInstanceUrl } from "@omp-ui/core/remote-instances";
import { backend, displayMessage } from "../../backend";
import { cn } from "../../lib/cn";
import { IS_ELECTRON } from "../../lib/platform";
import { remoteInstanceStatusLabel, remoteInstanceStatusTone } from "../../lib/remote-instance-status";
import { useStore } from "../../store";
import { Button, Chip, ChoiceCapsule, CopyButton, Dot, Empty, Label, Panel, Switch } from "../ui";
import { PairingQr } from "../PairingQr";
import { CommitField, FIELD, Row, SecretField } from "./rows";

/**
 * Settings → Remote instances (issue #416): every omp-ui app this one has
 * joined, one panel each, plus the join form. The page never sees a
 * credential — the secret goes to main once and comes back as a status. Add
 * rejections (bad URL, wrong password, duplicate nickname, no credential
 * store) show inline under the form because the user is mid-entry; the
 * per-instance actions report through the store's error notices instead.
 */

type SecretKind = Exclude<RemoteInstanceInput["secret"]["kind"], "pair">;

/** The URL field's parse, or null while the text is not yet a URL. */
function parseUrl(raw: string): {
  origin: string;
  token: string | null;
  pairingCode: string | null;
  tlsFingerprint: string | null;
} | null {
  try {
    return normalizeInstanceUrl(raw);
  } catch {
    return null;
  }
}

function peerSourceLabel(source: DiscoveredPeer["source"]): string {
  if (source === "tailscale") return "Tailscale";
  if (source === "netbird") return "NetBird";
  return "LAN";
}
function SecretKindCapsule({
  value,
  onChange,
}: {
  value: SecretKind;
  onChange: (kind: SecretKind) => void;
}) {
  return (
    <ChoiceCapsule
      label="Sign in with"
      value={value}
      options={[
        { value: "password", label: "Password" },
        { value: "token", label: "Access token" },
      ] as const}
      onChange={onChange}
      optionClassName="tab-label px-2"
    />
  );
}

/**
 * The inline editor behind a panel's Edit button: nickname and URL commit on
 * Enter/blur like every settings field; the secret is a fresh entry that
 * saves explicitly — nothing to pre-fill, the stored credential never returns.
 */
function InstanceEditor({ instance }: { instance: RemoteInstanceSummary }) {
  const updateRemoteInstance = useStore((s) => s.updateRemoteInstance);
  const [secretKind, setSecretKind] = useState<SecretKind>("password");
  const [secret, setSecret] = useState("");
  const [urlError, setUrlError] = useState<string | null>(null);

  const commitUrl = (raw: string): void => {
    let parsed: {
      origin: string;
      token: string | null;
      pairingCode: string | null;
      tlsFingerprint: string | null;
    };
    try {
      parsed = normalizeInstanceUrl(raw);
    } catch (err) {
      setUrlError(displayMessage(err));
      return;
    }
    setUrlError(null);
    // A pasted token link carries its own credential; a pasted ?fp= overrides
    // the stored TLS pin so re-verifying after a mismatch takes one paste.
    void updateRemoteInstance(instance.id, {
      url: parsed.origin,
      ...(parsed.token !== null ? { secret: { kind: "token", value: parsed.token } } : {}),
      ...(parsed.tlsFingerprint !== null ? { tlsFingerprint: parsed.tlsFingerprint } : {}),
    });
  };

  const commitTlsFingerprint = (raw: string): void => {
    const trimmed = raw.trim();
    void updateRemoteInstance(instance.id, {
      tlsFingerprint: trimmed === "" ? null : trimmed,
    });
  };
  const saveSecret = (): void => {
    const value = secret.trim();
    if (value === "") return;
    setSecret("");
    void updateRemoteInstance(instance.id, { secret: { kind: secretKind, value } });
  };

  return (
    <div className="mt-3 divide-y divide-line-soft border-t border-line-soft">
      <Row title="Nickname">
        <CommitField
          current={instance.nickname}
          kind="text"
          label="Nickname"
          disabled={false}
          className="w-48"
          onCommit={(raw) => void updateRemoteInstance(instance.id, { nickname: raw })}
        />
      </Row>
      <Row title="Connection URL" hint={urlError ?? undefined}>
        <CommitField
          current={instance.url}
          kind="text"
          label="Connection URL"
          disabled={false}
          className="w-64"
          onCommit={commitUrl}
        />
      </Row>
      <Row
        title="TLS fingerprint"
        hint="Optional SPKI SHA-256 certificate pin (sha256:...). Clear to re-trust on next connect."
      >
        <div className="flex items-center gap-1.5">
          <CommitField
            current={instance.tlsFingerprint ?? ""}
            kind="text"
            label="TLS fingerprint"
            placeholder="Not pinned"
            disabled={false}
            className="w-56 font-mono"
            onCommit={commitTlsFingerprint}
          />
          {instance.tlsFingerprint != null && instance.tlsFingerprint !== "" && (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => void updateRemoteInstance(instance.id, { tlsFingerprint: null })}
            >
              Clear pin
            </Button>
          )}
        </div>
      </Row>
      <Row
        title={secretKind === "token" ? "Access token" : "Password"}
        hint="Leave blank to keep the stored credential."
        stacked
      >
        <div className="flex flex-wrap items-center gap-1.5">
          <SecretKindCapsule value={secretKind} onChange={setSecretKind} />
          <SecretField
            value={secret}
            label={
              secretKind === "token"
                ? "Access token"
                : "Password"
            }
            className="min-w-[8rem] flex-1 basis-40"
            onChange={setSecret}
            onSave={saveSecret}
          />
          <Button size="xs" disabled={secret.trim() === ""} onClick={saveSecret}>
            Save
          </Button>
        </div>
      </Row>
    </div>
  );
}

function InstancePanel({ instance }: { instance: RemoteInstanceSummary }) {
  const reconnectRemoteInstance = useStore((s) => s.reconnectRemoteInstance);
  const refreshRemoteInstanceState = useStore((s) => s.refreshRemoteInstanceState);
  const confirmRemoveRemoteInstance = useStore((s) => s.confirmRemoveRemoteInstance);
  const openGrantCeremony = useStore((s) => s.openGrantCeremony);
  const fleetMachines = useStore((s) => s.fleet?.machines ?? null);
  const [editing, setEditing] = useState(false);

  // The member's reported gates for the access line (issue #1398), read from
  // the Fleet view's snapshot when one is loaded — Settings stays independent
  // of the Fleet view and never probes main for it.
  const machine = fleetMachines?.find((m) => m.key === instance.id) ?? null;
  const accessLine = accessLineOf(machine);

  return (
    <Panel className="px-4 py-3">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <Dot
              tone={remoteInstanceStatusTone(instance.status)}
              pulse={instance.status === "connecting"}
            />
            <p className="max-w-full min-w-0 truncate text-sm font-medium text-ink">
              {instance.nickname}
            </p>
            <span className="shrink-0 text-xs text-ink-dim">
              {remoteInstanceStatusLabel(instance.status)}
            </span>
            {instance.version !== null && (
              <Chip
                mono
                truncate
                className="max-w-[12rem]"
                title={`omp-ui ${instance.version}`}
              >
                {`omp-ui ${instance.version}`}
              </Chip>
            )}
          </div>
          <p
            data-selectable
            className="mt-0.5 truncate font-mono text-xs text-ink-faint"
            title={instance.url}
          >
            {instance.url}
          </p>
          {accessLine !== null && (
            <p className="mt-0.5 text-xs leading-relaxed text-ink-faint" data-access-line>
              {accessLine}
            </p>
          )}
          {instance.error !== null && (
            <p className="mt-1 text-sm leading-relaxed text-rose">{instance.error}</p>
          )}
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
          <Button size="xs" onClick={() => void reconnectRemoteInstance(instance.id)}>
            Reconnect
          </Button>
          {instance.status === "joined" && (
            <>
              {/* Re-reads the member's session list (#658); this panel is its
                  only home since the sidebar's instance group header went. */}
              <Button size="xs" variant="ghost" onClick={() => void refreshRemoteInstanceState(instance.id)}>
                Refresh state
              </Button>
              {/* Opens the shared ceremony pre-filled with the first rung this
                  row does not effectively hold (issue #1398). A row already at
                  the top of its ceiling has nothing to ask for: the button
                  hides instead of collecting a secret for a no-op raise. */}
              {(machine === null || needsAnythingOf(machine)) && (
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => openGrantCeremony(instance.id, instance.nickname, neededRungOf(machine))}
                >
                  Request access…
                </Button>
              )}
            </>
          )}
          <Button size="xs" variant="ghost" onClick={() => setEditing((v) => !v)}>
            {editing ? "Cancel" : "Edit"}
          </Button>
          <Button
            size="xs"
            variant="ghost"
            tone="rose"
            onClick={() => confirmRemoveRemoteInstance(instance.id, instance.nickname)}
          >
            Remove
          </Button>
        </div>
      </div>
      {editing && <InstanceEditor instance={instance} />}
    </Panel>
  );
}

/** The rungs a raise can meaningfully add, ladder order. */
const RAISE_RUNGS = ["manage", "full", "terminal"] as const satisfies readonly FleetRung[];

/**
 * The first RAISE_RUNG the row does not effectively hold and its ceiling
 * allows; "manage" when the row reports nothing. Never a rung the dialog
 * would disable — a disabled preselect re-creates the doomed secret entry.
 */
function neededRungOf(machine: { grantRung: FleetRung | null; grantCeiling: FleetRung | null } | null): FleetRung {
  const held = machine?.grantRung ?? null;
  const ceiling = machine?.grantCeiling ?? null;
  if (held === null) return "manage";
  for (const r of RAISE_RUNGS) {
    if (!fleetRungAtLeast(held, r) && (ceiling === null || fleetRungRank(r) <= fleetRungRank(ceiling))) return r;
  }
  return "terminal";
}

/** True when some raise rung is neither held nor above the row's ceiling; false when the row is fully granted. */
function needsAnythingOf(machine: { grantRung: FleetRung | null; grantCeiling: FleetRung | null }): boolean {
  const held = machine.grantRung ?? null;
  if (held === null) return true;
  const ceiling = machine.grantCeiling;
  return RAISE_RUNGS.some((r) => !fleetRungAtLeast(held, r) && (ceiling === null || fleetRungRank(r) <= fleetRungRank(ceiling)));
}

/** One line for what this app may do on that member, from its reported gates; null when none are known. */
function accessLineOf(machine: { status: string; grantRung: FleetRung | null; grantCeiling: FleetRung | null; memberExecEnabled: boolean | null } | null): string | null {
  if (machine === null || machine.status !== "ready" || machine.grantRung === null) return null;
  // grantRung is the member's already-capped effective rung (min(grant, ceiling)),
  // so every claim here leads from what this app actually holds.
  const held = RUNG_LABEL[machine.grantRung];
  const ceiling = machine.grantCeiling;
  const ceilingNote = ceiling !== null ? ` · that machine's ceiling ${RUNG_LABEL[ceiling]}` : "";
  if (machine.memberExecEnabled === false && fleetRungAtLeast(machine.grantRung, "full")) {
    return `Granted ${held}, but that machine has fleet exec off`;
  }
  if (machine.grantRung === "observe") return `Observe only — that machine grants nothing above reading its report${ceilingNote}`;
  if (fleetRungAtLeast(machine.grantRung, "dispatch")) return `Dispatch here${machine.grantRung === "dispatch" ? "" : `; ${held}`}${ceilingNote}`;
  return `Granted ${held}${ceilingNote}`;
}

/** The five ladder rungs, ladder order; labels ride the Fleet view's keys. */
export const RUNG_LABEL: Record<FleetRung, string> = {
  observe: "Observe",
  dispatch: "Dispatch",
  manage: "Manage projects",
  full: "Full control",
  terminal: "Terminal",
};

/**
 * One dispatcher this machine has heard from (node side, issue #901): its
 * stored rung or the join default, editable here without a secret — the owner
 * at this machine is the authority. Reset drops the record back to Dispatch.
 */
function DispatcherGrantRow({ dispatcherId, record }: { dispatcherId: string; record: FleetGrantRecord }) {
  const ceiling = useStore((s) => s.state?.fleetExecCeiling ?? "dispatch");
  const setFleetGrant = useStore((s) => s.setFleetGrant);
  const name = record.label === "" ? dispatcherId : record.label;
  const held: FleetRung = record.rung ?? "dispatch";
  const effective = FLEET_RUNGS[Math.min(FLEET_RUNGS.indexOf(held), FLEET_RUNGS.indexOf(ceiling))]!;

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2" data-dispatcher-id={dispatcherId}>
      <div className="min-w-0 flex-1 basis-40">
        <p className="truncate text-xs text-ink" title={dispatcherId}>
          {name}
        </p>
        <p className="mt-0.5 text-sm leading-relaxed text-ink-faint">
          {record.rung === undefined
            ? `Join default: ${RUNG_LABEL[held]}`
            : effective === held
              ? `Granted ${RUNG_LABEL[held]}`
              : `Granted ${RUNG_LABEL[held]}; the ceiling holds it at ${RUNG_LABEL[effective]}`}
        </p>
      </div>
      <ChoiceCapsule
        label={`Access for ${name}`}
        value={held}
        options={FLEET_RUNGS.map((rung) => ({ value: rung, label: RUNG_LABEL[rung] }))}
        onChange={(rung) => void setFleetGrant(dispatcherId, rung)}
        optionClassName="tab-label px-2"
      />
      <Button size="xs" variant="ghost" disabled={record.rung === undefined} onClick={() => void setFleetGrant(dispatcherId, null)}>
        Reset
      </Button>
    </div>
  );
}

/** Formats an ISO timestamp into a concise local time string; falls back to the raw value if invalid. */
function formatLocalTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/** Formats a peer's last-seen timestamp as a short local date/time or "Never seen". */
function formatLastSeen(lastSeenAt: string | null): string {
  if (lastSeenAt === null) return "Never seen";
  const date = new Date(lastSeenAt);
  if (Number.isNaN(date.getTime())) return `Last seen ${lastSeenAt}`;
  return `Last seen ${date.toLocaleString([], { dateStyle: "short", timeStyle: "short" })}`;
}

/**
 * One paired dispatcher on this computer: per-peer token identity with its own
 * rung and immediate revocation (without rotating the host password or token).
 */
function PeerRow({ peer }: { peer: FleetPeerView }) {
  const ceiling = useStore((s) => s.state?.fleetExecCeiling ?? "dispatch");
  const setFleetPeerRung = useStore((s) => s.setFleetPeerRung);
  const revokeFleetPeer = useStore((s) => s.revokeFleetPeer);
  const name = peer.label === "" ? peer.instanceId : peer.label;
  const held: FleetRung = peer.rung;
  const effective = FLEET_RUNGS[Math.min(FLEET_RUNGS.indexOf(held), FLEET_RUNGS.indexOf(ceiling))]!;
  const rungStatus =
    effective === held
      ? `Granted ${RUNG_LABEL[held]}`
      : `Granted ${RUNG_LABEL[held]}; the ceiling holds it at ${RUNG_LABEL[effective]}`;

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2" data-peer-id={peer.peerId}>
      <div className="min-w-0 flex-1 basis-40">
        <p className="truncate text-xs text-ink" title={peer.instanceId}>
          {name}
        </p>
        <p className="mt-0.5 text-sm leading-relaxed text-ink-faint">
          {`${rungStatus} · ${formatLastSeen(peer.lastSeenAt)}`}
        </p>
      </div>
      <ChoiceCapsule
        label={`Access for ${name}`}
        value={held}
        options={FLEET_RUNGS.map((rung) => ({ value: rung, label: RUNG_LABEL[rung] }))}
        onChange={(rung) => void setFleetPeerRung(peer.peerId, rung)}
        optionClassName="tab-label px-2"
      />
      <Button size="xs" variant="ghost" tone="rose" onClick={() => void revokeFleetPeer(peer.peerId)}>
        Revoke
      </Button>
    </div>
  );
}

/**
 * Fleet access (issue #901), this machine as a member: the ceiling every grant
 * bows to, the declared clone/register roots, and one row per dispatcher that
 * has reached this machine.
 */
const EMPTY_STRINGS: readonly string[] = [];
const EMPTY_PEERS: readonly FleetPeerView[] = [];
const EMPTY_RETURN_INVITES: readonly FleetPendingReturnInvite[] = [];
function FleetAccessSection() {
  const ceiling = useStore((s) => s.state?.fleetExecCeiling ?? "dispatch");
  const roots = useStore((s) => s.state?.fleetProjectRoots) ?? EMPTY_STRINGS;
  const machineTags = useStore((s) => s.state?.fleetMachineTags) ?? EMPTY_STRINGS;
  const grants = useStore((s) => s.state?.fleetGrants ?? null);
  const peers = useStore((s) => s.state?.fleetPeers) ?? EMPTY_PEERS;
  const setFleetExecCeiling = useStore((s) => s.setFleetExecCeiling);
  const setFleetProjectRoots = useStore((s) => s.setFleetProjectRoots);
  const setFleetMachineTags = useStore((s) => s.setFleetMachineTags);
  const createFleetPairingInvite = useStore((s) => s.createFleetPairingInvite);
  const [draftRoot, setDraftRoot] = useState("");
  const [draftTag, setDraftTag] = useState("");
  const [pairRung, setPairRung] = useState<FleetRung | null>(null);
  const [pairingBusy, setPairingBusy] = useState(false);
  const [activeInvite, setActiveInvite] = useState<FleetPairingInviteView | null>(null);

  const allowedPairRungs = FLEET_RUNGS.filter((r) => fleetRungRank(r) <= fleetRungRank(ceiling));
  const selectedPairRung: FleetRung =
    pairRung !== null && fleetRungRank(pairRung) <= fleetRungRank(ceiling) ? pairRung : ceiling;

  const activePeers = peers.filter((p) => p.revokedAt === null);
  const activePeerInstanceIds = new Set(activePeers.map((p) => p.instanceId));
  const legacyGrants =
    grants === null
      ? []
      : Object.entries(grants).filter(([dispatcherId]) => !activePeerInstanceIds.has(dispatcherId));

  const addRoot = (): void => {
    const value = draftRoot.trim();
    if (value === "") return;
    setDraftRoot("");
    void setFleetProjectRoots([...roots, value]);
  };

  const normalizedDraftTag = draftTag.trim().toLowerCase();
  const canAddTag =
    normalizedDraftTag !== "" &&
    FLEET_MACHINE_TAG_PATTERN.test(normalizedDraftTag) &&
    !machineTags.includes(normalizedDraftTag) &&
    machineTags.length < FLEET_MACHINE_TAGS_MAX;

  const addTag = (): void => {
    if (!canAddTag) return;
    setDraftTag("");
    void setFleetMachineTags([...machineTags, normalizedDraftTag]);
  };

  const browseRoot = (): void => {
    void backend.fleetPickProjectRoot().then((picked) => {
      if (picked === null || roots.includes(picked)) return;
      void setFleetProjectRoots([...roots, picked]);
    });
  };

  const createInvite = (): void => {
    if (pairingBusy) return;
    setPairingBusy(true);
    void createFleetPairingInvite(selectedPairRung)
      .then((invite) => {
        if (invite !== null) setActiveInvite(invite);
      })
      .finally(() => setPairingBusy(false));
  };

  const inviteUrl = activeInvite?.urls[0] ?? null;

  return (
    <div className="space-y-1">
      <Row
        title="Fleet exec ceiling"
        hint="The highest rung any dispatcher can hold here, whatever its grant says. Full control enables bounded commands; Terminal enables interactive shells."
      >
        <ChoiceCapsule
          label="Fleet exec ceiling"
          value={ceiling}
          options={FLEET_RUNGS.map((rung) => ({ value: rung, label: RUNG_LABEL[rung] }))}
          onChange={(rung) => void setFleetExecCeiling(rung)}
          optionClassName="tab-label px-2"
        />
      </Row>
      <Row
        title="Pairing link"
        hint="Create a single-use link to pair another omp-ui machine with its own revocable credential."
      >
        <div className="flex flex-wrap items-center gap-1.5">
          <ChoiceCapsule
            label="Pairing link rung"
            value={selectedPairRung}
            options={allowedPairRungs.map((rung) => ({ value: rung, label: RUNG_LABEL[rung] }))}
            onChange={setPairRung}
            optionClassName="tab-label px-2"
          />
          <Button size="xs" variant="solid" disabled={pairingBusy} onClick={createInvite}>
            {pairingBusy ? "Creating…" : "Create pairing link"}
          </Button>
        </div>
      </Row>
      {activeInvite !== null && inviteUrl !== null && (
        <Panel className="space-y-2 px-3 py-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <Label>One-time pairing link</Label>
              <p className="mt-0.5 text-xs text-ink-faint">
                {`Single-use · expires at ${formatLocalTime(activeInvite.expiresAt)}`}
              </p>
            </div>
            <Button size="xs" variant="ghost" onClick={() => setActiveInvite(null)}>
              Dismiss
            </Button>
          </div>
          <div className="flex items-center gap-1.5">
            <code
              data-selectable
              className="min-w-0 flex-1 truncate font-mono text-xs text-ink-mid"
              title={inviteUrl}
            >
              {inviteUrl}
            </code>
            <CopyButton text={inviteUrl} />
          </div>
          <PairingQr
            url={inviteUrl}
            title="Scan to pair"
            caption={`Grants ${RUNG_LABEL[activeInvite.presetRung]} access on this computer.`}
          />
        </Panel>
      )}
      <div className="py-2">
        <Label>Fleet project roots</Label>
        <p className="mb-1.5 text-sm leading-relaxed text-ink-faint">Absolute folders the fleet may clone into or register checkouts from. With none declared, project management is refused.</p>
        {roots.length === 0 && (
          <p className="text-xs text-ink-dim">No roots declared — clone and register are refused.</p>
        )}
        <ul className="space-y-1">
          {roots.map((root) => (
            <li key={root} className="flex items-center gap-2">
              <code className="min-w-0 flex-1 truncate font-mono text-xs text-ink-mid" title={root}>
                {root}
              </code>
              <Button
                size="xs"
                variant="ghost"
                tone="rose"
                onClick={() => void setFleetProjectRoots(roots.filter((r) => r !== root))}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
        <div className="mt-1.5 flex items-center gap-1.5">
          <input
            type="text"
            value={draftRoot}
            spellCheck={false}
            placeholder="/srv/repos"
            aria-label="Fleet project roots"
            className={cn(FIELD, "flex-1")}
            onChange={(e) => setDraftRoot(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                addRoot();
              }
            }}
          />
          <Button size="xs" disabled={draftRoot.trim() === ""} onClick={addRoot}>
            Add
          </Button>
          {IS_ELECTRON && (
            <Button size="xs" variant="ghost" onClick={browseRoot}>
              Browse…
            </Button>
          )}
        </div>
      </div>
      <div className="py-2">
        <Label>Machine tags</Label>
        <p className="mb-1.5 text-sm leading-relaxed text-ink-faint">
          Labels advertised by this machine and matched by <code>requires</code> in Fleet dispatch (lowercase letters, digits, <code>.</code>, <code>_</code>, <code>-</code>).
        </p>
        {machineTags.length === 0 ? (
          <p className="text-xs text-ink-dim">No machine tags set.</p>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {machineTags.map((tag) => (
              <span key={tag} data-machine-tag-item={tag}>
                <Chip mono>
                  <span>{`#${tag}`}</span>
                  <button
                    type="button"
                    aria-label={`Remove tag ${tag}`}
                    className="ml-0.5 text-ink-faint hover:text-rose"
                    onClick={() => void setFleetMachineTags(machineTags.filter((t) => t !== tag))}
                  >
                    ×
                  </button>
                </Chip>
              </span>
            ))}
          </div>
        )}
        <div className="mt-1.5 flex items-center gap-1.5">
          <input
            type="text"
            value={draftTag}
            spellCheck={false}
            placeholder="gpu-box"
            aria-label="Machine tags"
            className={cn(FIELD, "flex-1")}
            onChange={(e) => setDraftTag(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                addTag();
              }
            }}
          />
          <Button size="xs" disabled={!canAddTag} onClick={addTag}>
            Add tag
          </Button>
        </div>
      </div>
      <Label>Dispatchers on this computer</Label>
      {activePeers.length === 0 && grants !== null && legacyGrants.length === 0 && (
        <p className="py-2 text-xs text-ink-dim">No fleet dispatcher has reached this computer yet.</p>
      )}
      {(activePeers.length > 0 || legacyGrants.length > 0) && (
        <div className="divide-y divide-line-soft">
          {activePeers.map((peer) => (
            <PeerRow key={peer.peerId} peer={peer} />
          ))}
          {legacyGrants.map(([dispatcherId, record]) => (
            <DispatcherGrantRow key={dispatcherId} dispatcherId={dispatcherId} record={record} />
          ))}
        </div>
      )}
    </div>
  );
}

function AddForm() {
  const addRemoteInstance = useStore((s) => s.addRemoteInstance);
  const remote = useStore((s) => s.remote);
  const [url, setUrl] = useState("");
  const [nickname, setNickname] = useState("");
  const [tlsFingerprint, setTlsFingerprint] = useState<string | null>(null);
  const [secretKind, setSecretKind] = useState<SecretKind>("password");
  const [secret, setSecret] = useState("");
  const [mutualJoin, setMutualJoin] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [discoverOpen, setDiscoverOpen] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const [discoveredPeers, setDiscoveredPeers] = useState<DiscoveredPeer[]>([]);
  const [discoverError, setDiscoverError] = useState<string | null>(null);

  const parsed = parseUrl(url);
  const carriedPair = parsed?.pairingCode ?? null;
  const carriedToken = parsed?.token ?? null;
  const effectiveTlsFingerprint = parsed?.tlsFingerprint ?? tlsFingerprint;
  const host = defaultNickname(parsed?.origin ?? "");
  const canOfferMutualJoin =
    carriedPair !== null &&
    remote.status === "listening" &&
    (remote.bind === "lan" || remote.urls.some((u) => u.startsWith("https://")));
  const canSubmit =
    !busy &&
    url.trim() !== "" &&
    (carriedPair !== null || carriedToken !== null || secret.trim() !== "");

  const runDiscovery = (): void => {
    setDiscovering(true);
    setDiscoverError(null);
    void backend
      .fleetDiscoverPeers()
      .then(
        (peers) => setDiscoveredPeers(peers),
        (err: unknown) => {
          setDiscoveredPeers([]);
          setDiscoverError(displayMessage(err));
        },
      )
      .finally(() => setDiscovering(false));
  };

  const toggleDiscover = (): void => {
    const next = !discoverOpen;
    setDiscoverOpen(next);
    if (next) runDiscovery();
  };

  const fillPeer = (peer: DiscoveredPeer): void => {
    setUrl(peer.url);
    setNickname(peer.name);
    setTlsFingerprint(peer.tlsFingerprint);
    setError(null);
  };

  const submit = (): void => {
    if (!canSubmit) return;
    setBusy(true);
    setError(null);
    const input: RemoteInstanceInput = {
      url: url.trim(),
      nickname: nickname.trim(),
      secret:
        carriedPair !== null
          ? { kind: "pair", value: carriedPair }
          : carriedToken !== null
            ? { kind: "token", value: carriedToken }
            : { kind: secretKind, value: secret.trim() },
      ...(canOfferMutualJoin && mutualJoin ? { mutualJoin: true } : {}),
      ...(effectiveTlsFingerprint !== null ? { tlsFingerprint: effectiveTlsFingerprint } : {}),
    };
    addRemoteInstance(input)
      .then(
        () => {
          setUrl("");
          setNickname("");
          setTlsFingerprint(null);
          setSecret("");
          setSecretKind("password");
          setMutualJoin(false);
        },
        (err: unknown) => setError(displayMessage(err)),
      )
      .finally(() => setBusy(false));
  };

  const onEnter = (e: React.KeyboardEvent): void => {
    if (e.key === "Enter") {
      e.preventDefault();
      submit();
    }
  };

  const urlHint =
    carriedPair !== null
      ? "The pasted pairing link carries a single-use pairing code; no password is needed."
      : carriedToken !== null
        ? "The pasted link carries an access token; no password is needed."
        : effectiveTlsFingerprint !== null
          ? `TLS certificate fingerprint pinned (${effectiveTlsFingerprint.slice(0, 20)}…).`
          : undefined;

  return (
    <div className="divide-y divide-line-soft">
      <div className="py-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            aria-expanded={discoverOpen}
            onClick={toggleDiscover}
            className="text-xs font-medium text-ink hover:text-ink-bright"
          >
            {discoverOpen ? "▾ Nearby & Tailnet" : "▸ Nearby & Tailnet"}
          </button>
          <Button size="xs" variant="ghost" disabled={discovering} onClick={() => {
            if (!discoverOpen) setDiscoverOpen(true);
            runDiscovery();
          }}>
            {discovering ? "Scanning…" : "Scan nearby & Tailnet"}
          </Button>
        </div>
        {discoverOpen && (
          <div className="mt-2 space-y-1.5" data-nearby-peers>
            {discovering && (
              <p className="text-xs text-ink-faint">Scanning local network and Tailnet…</p>
            )}
            {!discovering && discoverError !== null && (
              <p role="alert" className="text-xs text-rose">{discoverError}</p>
            )}
            {!discovering && discoverError === null && discoveredPeers.length === 0 && (
              <p className="text-xs text-ink-faint">No nearby omp-ui hosts found</p>
            )}
            {!discovering && discoveredPeers.length > 0 && (
              <div className="space-y-1">
                {discoveredPeers.map((peer) => (
                  <div
                    key={peer.id}
                    data-discovered-peer={peer.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line-soft bg-raised/50 px-2.5 py-1.5"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-xs font-medium text-ink">{peer.name}</span>
                        <Chip tone={peer.source === "mdns" ? "neutral" : "signal"}>
                          {peerSourceLabel(peer.source)}
                        </Chip>
                        <Chip mono tone={peer.proto === "https" ? "signal" : "copper"}>
                          {peer.proto}
                        </Chip>
                      </div>
                      <p className="truncate font-mono text-[11px] text-ink-faint" title={peer.url}>
                        {peer.url}
                      </p>
                    </div>
                    <Button size="xs" onClick={() => fillPeer(peer)}>
                      Fill
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
      <Row title="Connection URL" hint={urlHint} stacked>
        <input
          type="text"
          value={url}
          aria-label="Connection URL"
          placeholder="http://host:4677 or a pasted pairing / token link"
          spellCheck={false}
          autoComplete="off"
          disabled={busy}
          onChange={(e) => {
            setUrl(e.target.value);
            setTlsFingerprint(null);
          }}
          onKeyDown={onEnter}
          className={cn(FIELD, "w-full font-mono")}
        />
      </Row>
      <Row
        title="Nickname"
        hint={host === "" ? undefined : `Defaults to ${host}`}
      >
        <input
          type="text"
          value={nickname}
          aria-label="Nickname"
          placeholder={host}
          spellCheck={false}
          autoComplete="off"
          disabled={busy}
          onChange={(e) => setNickname(e.target.value)}
          onKeyDown={onEnter}
          className={cn(FIELD, "w-48")}
        />
      </Row>
      {carriedPair === null && carriedToken === null && (
        <Row
          title={secretKind === "token" ? "Access token" : "Password"}
          stacked
        >
          <div className="flex items-center gap-1.5">
            <SecretKindCapsule value={secretKind} onChange={setSecretKind} />
            <SecretField
              value={secret}
              label={
                secretKind === "token"
                  ? "Access token"
                  : "Password"
              }
              disabled={busy}
              className="flex-1"
              onChange={setSecret}
              onSave={submit}
            />
          </div>
        </Row>
      )}
      {canOfferMutualJoin && (
        <div className="py-2">
          <label className="flex cursor-pointer items-center gap-2 text-xs text-ink">
            <input
              type="checkbox"
              checked={mutualJoin}
              disabled={busy}
              onChange={(e) => setMutualJoin(e.target.checked)}
              className="accent-accent"
            />
            <span>{`Also offer this computer back to ${nickname.trim() || host || "this machine"}`}</span>
          </label>
        </div>
      )}
      <div className="flex items-center gap-3 py-2.5">
        {error !== null && (
          <p role="alert" className="min-w-0 flex-1 text-sm leading-relaxed text-rose">
            {error}
          </p>
        )}
        <Button variant="solid" size="xs" className="ml-auto" disabled={!canSubmit} onClick={submit}>
          {busy ? "Joining…" : "Join"}
        </Button>
      </div>
    </div>
  );
}

export function RemoteInstancesPage() {
  const instances = useStore((s) => s.state?.remoteInstances ?? null);
  const pendingReturnInvites = useStore((s) => s.state?.fleetPendingReturnInvites) ?? EMPTY_RETURN_INVITES;
  const acceptFleetReturnInvite = useStore((s) => s.acceptFleetReturnInvite);
  const dismissFleetReturnInvite = useStore((s) => s.dismissFleetReturnInvite);
  const fleetAgentDispatch = useStore((s) => s.state?.fleetAgentDispatch === true);
  const setFleetAgentDispatch = useStore((s) => s.setFleetAgentDispatch);
  const fleetAgentHostTools = useStore((s) => s.state?.fleetAgentHostTools === true);
  const setFleetAgentHostTools = useStore((s) => s.setFleetAgentHostTools);
  const remoteVsCodeEnabled = useStore((s) => s.state?.remoteVsCodeEnabled === true);
  const setRemoteVsCodeEnabled = useStore((s) => s.setRemoteVsCodeEnabled);

  return (
    <div className="space-y-3 px-4 py-3">
      {pendingReturnInvites.length > 0 && (
        <div className="space-y-1.5">
          {pendingReturnInvites.map((inv) => (
            <Panel key={inv.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
              <p className="min-w-0 flex-1 text-xs text-ink">
                {`${inv.label} invited you to join back`}
              </p>
              <div className="flex items-center gap-1.5">
                <Button size="xs" variant="solid" onClick={() => void acceptFleetReturnInvite(inv.id)}>
                  Accept
                </Button>
                <Button size="xs" variant="ghost" onClick={() => void dismissFleetReturnInvite(inv.id)}>
                  Dismiss
                </Button>
              </div>
            </Panel>
          ))}
        </div>
      )}
      <p className="text-sm leading-relaxed text-ink-faint">Join other omp-ui apps that have Remote access enabled. Their projects and sessions appear in the sidebar under the nickname you choose.</p>
      {instances !== null && instances.length === 0 && (
        <Empty title="No remote instances joined" hint="Paste the connection URL of another omp-ui app below to see its projects here." />
      )}
      {instances !== null && instances.length > 0 && (
        <div className="space-y-2">
          <p className="text-sm leading-relaxed text-ink-faint">
            Machines you connect to — what this app may do on them is granted <em>by that machine</em>,
            via its own settings.
          </p>
          {instances.map((instance) => (
            <InstancePanel key={instance.id} instance={instance} />
          ))}
        </div>
      )}
      <Row
        title="Let agents dispatch sessions"
        hint="Adds omp-ui_session_* and omp-ui_project_* tools to project sessions started after this is on so agents can list or add projects and start or manage child sessions locally or on eligible fleet hosts. Chats always have them; dispatched sessions never do. Off, an agent that spawns omp by hand orphans a child session: invisible to omp-ui and spending money untracked."
      >
        <Switch
          on={fleetAgentDispatch}
          onChange={(next) => void setFleetAgentDispatch(next)}
          label="Let agents dispatch sessions"
        />
      </Row>
      <Row
        title="Let agents manage remote fleet hosts"
        hint="Adds omp-ui_fleet_* tools (host inventory, remote shell exec, remote project provisioning, remote updates, and grant raises) to project sessions when remote instances are joined and session dispatch is enabled. Chats already carry them whenever remote instances are joined; member grant ladders still gate every remote call."
      >
        <Switch
          on={fleetAgentHostTools}
          onChange={(next) => void setFleetAgentHostTools(next)}
          label="Let agents manage remote fleet hosts"
        />
      </Row>
      <Row title="Open remote projects in VS Code over SSH" hint="Adds Open in VS Code to a remote project's page and a remote session's title menu. VS Code on this computer connects with its Remote-SSH extension, your ssh config, and your ssh agent; omp-ui holds no keys. On by default.">
        <Switch
          on={remoteVsCodeEnabled}
          onChange={(next) => void setRemoteVsCodeEnabled(next)}
          label="Open remote projects in VS Code over SSH"
        />
      </Row>
      <div>
        <Label>Fleet access</Label>
        <p className="mb-1 text-sm leading-relaxed text-ink-faint">
          This computer as a member — controls what other machines may do <em>here</em>. The rung a
          dispatcher holds on this machine is set in this section.
        </p>
        <FleetAccessSection />
      </div>
      <div>
        <Label>Join</Label>
        <AddForm />
      </div>
    </div>
  );
}

export function RemoteInstancesFooter() {
  return (
    <p>
      A joined instance appears in the sidebar and its projects in the quick-open; what this app may do
      on that host is that host's decision (its access ladder, above). Credentials are stored encrypted
      by the OS credential store.
    </p>
  );
}
