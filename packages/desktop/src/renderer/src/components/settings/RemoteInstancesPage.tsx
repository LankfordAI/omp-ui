import { useState } from "react";
import type {
  RemoteInstanceInput,
  RemoteInstanceSummary,
  RemoteInstanceTlsProbeResult,
} from "@omp-ui/core/types";
import {
  FLEET_MACHINE_TAG_PATTERN,
  FLEET_MACHINE_TAGS_MAX,
} from "@omp-ui/core/fleet";
import type { DiscoveredPeer } from "@omp-ui/core/fleet-discovery";
import type { FleetPairingInviteView, FleetPeerView, FleetPendingReturnInvite } from "@omp-ui/core/fleet-peers";
import {
  defaultNickname,
  normalizeInstanceUrl,
  TLS_FINGERPRINT_PATTERN,
} from "@omp-ui/core/remote-instances";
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
  const [fpError, setFpError] = useState<string | null>(null);
  const [probingCert, setProbingCert] = useState(false);
  const [probedCert, setProbedCert] = useState<RemoteInstanceTlsProbeResult | null>(null);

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
    // A pasted pairing or token link carries its own credential; a pasted ?fp= overrides
    // the stored TLS pin so re-verifying after a mismatch takes one paste.
    void updateRemoteInstance(instance.id, {
      url: parsed.origin,
      ...(parsed.pairingCode !== null
        ? { secret: { kind: "pair", value: parsed.pairingCode } }
        : parsed.token !== null
          ? { secret: { kind: "token", value: parsed.token } }
          : {}),
      ...(parsed.tlsFingerprint !== null ? { tlsFingerprint: parsed.tlsFingerprint } : {}),
    });
  };

  const commitTlsFingerprint = (raw: string): void => {
    const trimmed = raw.trim();
    if (trimmed !== "" && !TLS_FINGERPRINT_PATTERN.test(trimmed)) {
      setFpError("TLS fingerprint must look like sha256:<43 base64url characters>");
      return;
    }
    setFpError(null);
    void updateRemoteInstance(instance.id, {
      tlsFingerprint: trimmed === "" ? null : trimmed,
    });
  };

  const fetchCertificate = async (): Promise<void> => {
    setProbingCert(true);
    setFpError(null);
    try {
      const probed = await backend.probeRemoteInstanceTls(instance.url);
      setProbedCert(probed);
    } catch (err) {
      setProbedCert(null);
      setFpError(displayMessage(err));
    } finally {
      setProbingCert(false);
    }
  };

  const pinProbedCertificate = (): void => {
    if (probedCert === null) return;
    const cert = probedCert;
    setProbedCert(null);
    setFpError(null);
    void updateRemoteInstance(instance.id, {
      tlsFingerprint: cert.fingerprint,
      ...(instance.url.startsWith("http://") ? { url: cert.origin } : {}),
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
        hint={
          fpError ??
          "SPKI SHA-256 pin (sha256:...) required for self-signed HTTPS hosts. Clear only for CA-trusted HTTPS or plain HTTP."
        }
        stacked
      >
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <CommitField
              current={instance.tlsFingerprint ?? ""}
              kind="text"
              label="TLS fingerprint"
              placeholder="Not pinned"
              disabled={false}
              className="w-56 font-mono"
              onCommit={commitTlsFingerprint}
            />
            <Button
              size="xs"
              variant="ghost"
              disabled={probingCert}
              onClick={() => void fetchCertificate()}
            >
              {probingCert ? "Fetching…" : "Fetch certificate"}
            </Button>
            {instance.tlsFingerprint != null && instance.tlsFingerprint !== "" && (
              <Button
                size="xs"
                variant="ghost"
                onClick={() => {
                  setFpError(null);
                  void updateRemoteInstance(instance.id, { tlsFingerprint: null });
                }}
              >
                Clear pin
              </Button>
            )}
          </div>
          {probedCert !== null && (
            <div
              data-probed-cert
              className="space-y-1.5 rounded-md border border-line-soft bg-raised/50 px-2.5 py-2"
            >
              <div className="flex flex-wrap items-center gap-1.5 text-xs text-ink-mid">
                <span>Verify against the remote host&apos;s Settings → Remote access → TLS fingerprint:</span>
                {probedCert.subject !== "" && (
                  <span className="font-mono text-ink-faint">{probedCert.subject}</span>
                )}
                {probedCert.selfSigned && <Chip>Self-signed</Chip>}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <span
                  data-selectable
                  className="min-w-0 flex-1 break-all font-mono text-xs text-ink"
                >
                  {probedCert.fingerprint}
                </span>
                <CopyButton text={probedCert.fingerprint} />
                <Button size="xs" onClick={pinProbedCertificate}>
                  Pin &amp; reconnect
                </Button>
                <Button size="xs" variant="ghost" onClick={() => setProbedCert(null)}>
                  Dismiss
                </Button>
              </div>
            </div>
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
  const updateRemoteInstance = useStore((s) => s.updateRemoteInstance);
  const confirmRemoveRemoteInstance = useStore((s) => s.confirmRemoveRemoteInstance);
  const [editing, setEditing] = useState(false);
  const tlsHint = instance.tlsHint ?? null;

  const confirmTlsHint = (): void => {
    if (tlsHint === null || tlsHint.observedFingerprint === null) return;
    if (tlsHint.kind === "https-required") {
      void updateRemoteInstance(instance.id, {
        ...(tlsHint.suggestedUrl !== undefined ? { url: tlsHint.suggestedUrl } : {}),
        tlsFingerprint: tlsHint.observedFingerprint,
      });
      return;
    }
    void updateRemoteInstance(instance.id, {
      tlsFingerprint: tlsHint.observedFingerprint,
    });
  };

  const tlsActionLabel =
    tlsHint?.kind === "https-required"
      ? "Switch to HTTPS & trust"
      : tlsHint?.kind === "tls-untrusted"
        ? "Trust fingerprint & reconnect"
        : "Trust new fingerprint";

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
          {instance.error !== null && (
            <p className="mt-1 text-sm leading-relaxed text-rose">{instance.error}</p>
          )}
          {tlsHint !== null && (
            <div
              data-tls-hint={tlsHint.kind}
              className="mt-2 space-y-1.5 rounded-md border border-line-soft bg-raised/50 px-2.5 py-2"
            >
              <p className="text-xs leading-relaxed text-ink-mid">
                Compare this fingerprint with the remote host&apos;s Settings → Remote access → TLS fingerprint before trusting it.
              </p>
              {tlsHint.observedFingerprint !== null && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    data-selectable
                    className="min-w-0 flex-1 break-all font-mono text-xs text-ink"
                  >
                    {tlsHint.observedFingerprint}
                  </span>
                  <CopyButton text={tlsHint.observedFingerprint} />
                  <Button size="xs" onClick={confirmTlsHint}>
                    {tlsActionLabel}
                  </Button>
                </div>
              )}
            </div>
          )}
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
          <Button size="xs" onClick={() => void reconnectRemoteInstance(instance.id)}>
            Reconnect
          </Button>
          {instance.status === "joined" && (
            <Button size="xs" variant="ghost" onClick={() => void refreshRemoteInstanceState(instance.id)}>
              Refresh state
            </Button>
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
 * One paired peer on this computer: per-peer token identity with one-click
 * revocation (without rotating the host password or token).
 */
function PeerRow({ peer }: { peer: FleetPeerView }) {
  const revokeFleetPeer = useStore((s) => s.revokeFleetPeer);
  const name = peer.label === "" ? peer.instanceId : peer.label;

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2" data-peer-id={peer.peerId}>
      <div className="min-w-0 flex-1 basis-40">
        <p className="truncate text-xs text-ink" title={peer.instanceId}>
          {name}
        </p>
        <p className="mt-0.5 text-sm leading-relaxed text-ink-faint">
          {`Paired peer · ${formatLastSeen(peer.lastSeenAt)}`}
        </p>
      </div>
      <Button size="xs" variant="ghost" tone="rose" onClick={() => void revokeFleetPeer(peer.peerId)}>
        Revoke
      </Button>
    </div>
  );
}

/**
 * Fleet access (this machine as a member): pairing link creation with
 * reachability preflight, multi-URL selector, optional project roots and tags,
 * and paired peer revocation.
 */
const EMPTY_STRINGS: readonly string[] = [];
const EMPTY_PEERS: readonly FleetPeerView[] = [];
const EMPTY_RETURN_INVITES: readonly FleetPendingReturnInvite[] = [];

function isLoopbackUrl(raw: string): boolean {
  try {
    const host = new URL(raw).hostname.toLowerCase();
    return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
  } catch {
    return false;
  }
}

function FleetAccessSection() {
  const remote = useStore((s) => s.remote);
  const roots = useStore((s) => s.state?.fleetProjectRoots) ?? EMPTY_STRINGS;
  const machineTags = useStore((s) => s.state?.fleetMachineTags) ?? EMPTY_STRINGS;
  const peers = useStore((s) => s.state?.fleetPeers) ?? EMPTY_PEERS;
  const setFleetProjectRoots = useStore((s) => s.setFleetProjectRoots);
  const setFleetMachineTags = useStore((s) => s.setFleetMachineTags);
  const setRemoteEnabled = useStore((s) => s.setRemoteEnabled);
  const setRemoteBind = useStore((s) => s.setRemoteBind);
  const createFleetPairingInvite = useStore((s) => s.createFleetPairingInvite);
  const [draftRoot, setDraftRoot] = useState("");
  const [draftTag, setDraftTag] = useState("");
  const [pairingBusy, setPairingBusy] = useState(false);
  const [enablingRemote, setEnablingRemote] = useState(false);
  const [activeInvite, setActiveInvite] = useState<FleetPairingInviteView | null>(null);
  const [selectedUrlIndex, setSelectedUrlIndex] = useState(0);

  const activePeers = peers.filter((p) => p.revokedAt === null);
  const remoteNotListening = remote.status !== "listening";
  const remoteLoopbackOnly =
    remote.status === "listening" &&
    remote.bind === "localhost" &&
    (remote.urls.length === 0 || remote.urls.every(isLoopbackUrl));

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

  const enableLanRemote = async (): Promise<void> => {
    if (enablingRemote) return;
    setEnablingRemote(true);
    try {
      if (remote.bind !== "lan") await setRemoteBind("lan");
      if (!remote.enabled) await setRemoteEnabled(true);
    } finally {
      setEnablingRemote(false);
    }
  };

  const createInvite = (): void => {
    if (pairingBusy) return;
    setPairingBusy(true);
    void createFleetPairingInvite()
      .then((invite) => {
        if (invite !== null) {
          setActiveInvite(invite);
          setSelectedUrlIndex(0);
        }
      })
      .finally(() => setPairingBusy(false));
  };

  const inviteUrls = activeInvite?.urls ?? [];
  const safeUrlIndex = selectedUrlIndex < inviteUrls.length ? selectedUrlIndex : 0;
  const inviteUrl = inviteUrls[safeUrlIndex] ?? null;

  return (
    <div className="space-y-1">
      {(remoteNotListening || remoteLoopbackOnly) && (
        <Panel className="flex flex-wrap items-center justify-between gap-2 px-3 py-2" data-pairing-preflight>
          <p className="min-w-0 flex-1 text-xs leading-relaxed text-ink-mid">
            {remoteNotListening
              ? "Remote access is off on this computer. Turn it on over LAN so other machines can reach pairing links."
              : "Remote access is bound to localhost only, so other machines cannot reach this pairing link."}
          </p>
          <Button size="xs" variant="solid" disabled={enablingRemote} onClick={() => void enableLanRemote()}>
            {enablingRemote ? "Enabling…" : "Enable LAN access"}
          </Button>
        </Panel>
      )}
      <Row
        title="Pairing link"
        hint="Create a single-use link to pair another of your machines with its own revocable credential."
      >
        <Button size="xs" variant="solid" disabled={pairingBusy} onClick={createInvite}>
          {pairingBusy ? "Creating…" : "Create pairing link"}
        </Button>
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
          {inviteUrls.length > 1 && (
            <div className="flex items-center gap-2">
              <label htmlFor="pairing-url-select" className="shrink-0 text-xs text-ink-faint">
                Address
              </label>
              <select
                id="pairing-url-select"
                aria-label="Pairing link address"
                value={safeUrlIndex}
                onChange={(e) => setSelectedUrlIndex(Number(e.target.value))}
                className={cn(FIELD, "min-w-0 flex-1 font-mono")}
              >
                {inviteUrls.map((u, idx) => {
                  let hostLabel = u;
                  try {
                    hostLabel = new URL(u).origin;
                  } catch {
                    // Keep full string.
                  }
                  return (
                    <option key={u} value={idx}>
                      {hostLabel}
                    </option>
                  );
                })}
              </select>
            </div>
          )}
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
            caption="Grants full personal-fleet access on this computer; revocable anytime."
          />
        </Panel>
      )}
      <div className="py-2">
        <Label>Fleet project roots</Label>
        <p className="mb-1.5 text-sm leading-relaxed text-ink-faint">Optional folders for persistent clones or registered checkouts. Dispatched sessions without a checkout here use a disposable ephemeral workspace automatically.</p>
        {roots.length === 0 && (
          <p className="text-xs text-ink-dim">No persistent roots declared — ephemeral workspaces still work automatically.</p>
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
      <Label>Paired peers on this computer</Label>
      {activePeers.length === 0 && (
        <p className="py-2 text-xs text-ink-dim">No paired peer has connected to this computer yet.</p>
      )}
      {activePeers.length > 0 && (
        <div className="divide-y divide-line-soft">
          {activePeers.map((peer) => (
            <PeerRow key={peer.peerId} peer={peer} />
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
  const canOfferMutualJoinBase =
    remote.status === "listening" &&
    (remote.bind === "lan" || remote.urls.some((u) => u.startsWith("https://")));
  const [mutualJoin, setMutualJoin] = useState(canOfferMutualJoinBase);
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
  const canOfferMutualJoin = carriedPair !== null && canOfferMutualJoinBase;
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
            Machines in your personal fleet — paired peers have full access until revoked.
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
        hint="Adds omp-ui_fleet_* tools (host inventory, remote shell exec, remote project provisioning, and remote updates) to project sessions when remote instances are joined and session dispatch is enabled. Chats already carry them whenever remote instances are joined."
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
          This computer as a member — create one-time pairing links and revoke paired peers at any time.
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
      Joined machines belong to your personal fleet: every authenticated peer can dispatch sessions, run commands, and open terminals until revoked above. Credentials are stored encrypted by the OS credential store.
    </p>
  );
}
