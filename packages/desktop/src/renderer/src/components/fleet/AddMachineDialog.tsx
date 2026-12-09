import { useEffect, useState } from "react";
import type { DiscoveredPeer } from "@omp-ui/core/fleet-discovery";
import type { RemoteInstanceInput } from "@omp-ui/core/types";
import { defaultNickname, normalizeInstanceUrl } from "@omp-ui/core/remote-instances";
import { backend, displayMessage } from "../../backend";
import { cn } from "../../lib/cn";
import { useStore } from "../../store";
import { Button, Chip, ChoiceCapsule, ConfirmDialog, CopyButton } from "../ui";
import { FIELD, Row, SecretField } from "../settings/rows";

type AddTab = "nearby" | "link" | "headless";
type SecretKind = Exclude<RemoteInstanceInput["secret"]["kind"], "pair">;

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

const HOST_LITE_INSTALL_CMD =
  "curl -fsSL https://raw.githubusercontent.com/LankfordAI/omp-ui/main/packages/host-lite/packaging/install.sh | sh";
const HOST_LITE_DOCKER_CMD =
  "docker run -d --name omp-ui-lite --restart unless-stopped -p 4677:4677 -v omp-ui-lite-data:/data ghcr.io/lankfordai/omp-ui-lite:latest";
const HOST_LITE_PAIR_CMD = "omp-ui-lite pair";

/**
 * Add machine dialog opened from the Fleet header. Three paths:
 * - Nearby & Tailnet: scan mDNS / Tailscale / NetBird and click Join.
 * - Join by link or URL: paste a pairing link, token link, or host URL (defaults mutual join on when listening on LAN/HTTPS).
 * - Headless server / container: copy-paste omp-ui-lite install, Docker, and pairing commands.
 */
export function AddMachineDialog({ onClose }: { onClose: () => void }) {
  const addRemoteInstance = useStore((s) => s.addRemoteInstance);
  const refreshFleet = useStore((s) => s.refreshFleet);
  const remote = useStore((s) => s.remote);

  const [tab, setTab] = useState<AddTab>("nearby");
  const [discovering, setDiscovering] = useState(false);
  const [discoveredPeers, setDiscoveredPeers] = useState<DiscoveredPeer[]>([]);
  const [discoverError, setDiscoverError] = useState<string | null>(null);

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

  useEffect(() => {
    runDiscovery();
  }, []);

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

  const fillPeer = (peer: DiscoveredPeer): void => {
    setUrl(peer.url);
    setNickname(peer.name);
    setTlsFingerprint(peer.tlsFingerprint);
    setError(null);
    setTab("link");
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
          void refreshFleet();
          onClose();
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
    <ConfirmDialog
      kicker="fleet"
      title="Add machine"
      tone="signal"
      onClose={() => {
        if (!busy) onClose();
      }}
      width="w-[34rem]"
      actions={
        <>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          {tab === "link" && (
            <Button tone="signal" variant="solid" disabled={!canSubmit} onClick={submit}>
              {busy ? "Joining…" : "Join"}
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-3">
        <ChoiceCapsule
          label="Add machine method"
          value={tab}
          options={[
            { value: "nearby", label: "Nearby & Tailnet" },
            { value: "link", label: "Link or URL" },
            { value: "headless", label: "Headless server" },
          ]}
          onChange={setTab}
        />

        {tab === "nearby" && (
          <div className="space-y-2" data-add-machine-nearby>
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs text-ink-faint">
                Discover omp-ui desktop apps and Host Lite servers on your LAN or Tailnet.
              </p>
              <Button size="xs" variant="ghost" disabled={discovering} onClick={runDiscovery}>
                {discovering ? "Scanning…" : "Scan again"}
              </Button>
            </div>
            {discovering && (
              <p className="text-xs text-ink-faint">Scanning local network and Tailnet…</p>
            )}
            {!discovering && discoverError !== null && (
              <p role="alert" className="text-xs text-rose">{discoverError}</p>
            )}
            {!discovering && discoverError === null && discoveredPeers.length === 0 && (
              <p className="text-xs text-ink-faint">
                No nearby omp-ui hosts found. Paste a pairing link or set up a headless server instead.
              </p>
            )}
            {!discovering && discoveredPeers.length > 0 && (
              <div className="space-y-1.5">
                {discoveredPeers.map((peer) => (
                  <div
                    key={peer.id}
                    data-discovered-peer={peer.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line-soft bg-raised/50 px-2.5 py-2"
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
                    <Button size="xs" variant="solid" onClick={() => fillPeer(peer)}>
                      Join…
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {tab === "link" && (
          <div className="divide-y divide-line-soft" data-add-machine-link>
            <Row title="Connection URL" hint={urlHint} stacked>
              <input
                type="text"
                value={url}
                aria-label="Connection URL"
                placeholder="Paste a pairing link or host URL (e.g. https://host:4677)"
                spellCheck={false}
                autoComplete="off"
                disabled={busy}
                onChange={(e) => {
                  setUrl(e.target.value);
                  setTlsFingerprint(null);
                }}
                onKeyDown={onEnter}
                className={cn(FIELD, "w-full font-mono")}
                data-modal-initial-focus
              />
            </Row>
            <Row title="Nickname" hint={host === "" ? undefined : `Defaults to ${host}`}>
              <input
                type="text"
                value={nickname}
                aria-label="Nickname"
                placeholder={host || "Machine name"}
                spellCheck={false}
                autoComplete="off"
                disabled={busy}
                onChange={(e) => setNickname(e.target.value)}
                onKeyDown={onEnter}
                className={cn(FIELD, "w-48")}
              />
            </Row>
            {carriedPair === null && carriedToken === null && (
              <Row title={secretKind === "token" ? "Access token" : "Password"} stacked>
                <div className="flex items-center gap-1.5">
                  <ChoiceCapsule
                    label="Sign in with"
                    value={secretKind}
                    options={[
                      { value: "password", label: "Password" },
                      { value: "token", label: "Access token" },
                    ] as const}
                    onChange={setSecretKind}
                    optionClassName="tab-label px-2"
                  />
                  <SecretField
                    value={secret}
                    label={secretKind === "token" ? "Access token" : "Password"}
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
            {error !== null && (
              <p role="alert" className="pt-2 text-xs leading-relaxed text-rose">
                {error}
              </p>
            )}
          </div>
        )}

        {tab === "headless" && (
          <div className="space-y-3" data-add-machine-headless>
            <p className="text-xs leading-relaxed text-ink-faint">
              Install omp-ui Host Lite on a Linux or macOS server, then run the pairing command and paste its link into the Link or URL tab.
            </p>
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-ink">Install on Linux or macOS</span>
                <CopyButton text={HOST_LITE_INSTALL_CMD} />
              </div>
              <pre className="overflow-x-auto rounded-md border border-line bg-void px-2.5 py-2 font-mono text-[11px] text-ink-mid">
                {HOST_LITE_INSTALL_CMD}
              </pre>
            </div>
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-ink">Run in Docker</span>
                <CopyButton text={HOST_LITE_DOCKER_CMD} />
              </div>
              <pre className="overflow-x-auto rounded-md border border-line bg-void px-2.5 py-2 font-mono text-[11px] text-ink-mid">
                {HOST_LITE_DOCKER_CMD}
              </pre>
            </div>
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-ink">Generate a one-time pairing link</span>
                <CopyButton text={HOST_LITE_PAIR_CMD} />
              </div>
              <pre className="overflow-x-auto rounded-md border border-line bg-void px-2.5 py-2 font-mono text-[11px] text-ink-mid">
                {HOST_LITE_PAIR_CMD}
              </pre>
            </div>
          </div>
        )}
      </div>
    </ConfirmDialog>
  );
}
