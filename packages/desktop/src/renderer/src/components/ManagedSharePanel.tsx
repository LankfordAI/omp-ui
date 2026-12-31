import { useEffect, useState } from "react";
import {
  buildCloudflaredNamedPublicOrigin,
  type ManagedShareProviderKind,
  type ManagedShareRelayRoutingMode,
} from "@omp-ui/core/managed-share";
import {
  AlertTriangle,
  CheckCircle2,
  CircleDashed,
  Globe,
  Loader2,
  Shield,
  Square,
  XCircle,
} from "lucide-react";
import {
  managedShareProviderLabel,
  managedShareSteps,
  pendingDnsWait,
  slowDnsNote,
  type ManagedShareStep,
} from "../lib/managed-share-progress";
import { useNow } from "../lib/use-now";
import { useStore } from "../store";
import { ManagedShareDisclosureModal } from "./ManagedShareDisclosureModal";
import { Button, Chip, ChoiceCapsule, Dot } from "./ui";

interface ManagedSharePanelProps {
  compact?: boolean;
  defaultCollapsed?: boolean;
}

const INPUT_CLASS =
  "w-full rounded-md border border-line bg-surface px-2.5 py-1.5 font-mono text-xs text-ink placeholder:text-ink-faint outline-none transition-colors focus:border-line-strong";

const STEP_ICON: Record<ManagedShareStep["status"], React.ReactNode> = {
  ok: <CheckCircle2 className="size-3.5 text-signal" aria-hidden />,
  failed: <XCircle className="size-3.5 text-rose" aria-hidden />,
  pending: <Loader2 className="size-3.5 animate-spin text-ink-dim" aria-hidden />,
  idle: <CircleDashed className="size-3.5 text-ink-faint" aria-hidden />,
  warn: <AlertTriangle className="size-3.5 text-copper" aria-hidden />,
};

const STEP_STATUS_WORD: Record<ManagedShareStep["status"], string> = {
  ok: "Done",
  failed: "Failed",
  pending: "In progress",
  idle: "Not started",
  warn: "Unconfirmed",
};

function StepRow({ step }: { step: ManagedShareStep }) {
  return (
    <li className="flex items-start gap-1.5 text-xs text-ink-mid">
      <span className="mt-px shrink-0">{STEP_ICON[step.status]}</span>
      <div className="min-w-0">
        <span className="tabular-nums">{step.label}</span>
        <span className="sr-only">: {STEP_STATUS_WORD[step.status]}</span>
        {step.detail && <div className="text-xs text-ink-dim">{step.detail}</div>}
      </div>
    </li>
  );
}

export function ManagedSharePanel({
  compact = false,
  defaultCollapsed = false,
}: ManagedSharePanelProps) {
  const managedShare = useStore((s) => s.managedShare);
  const configureRelay = useStore((s) => s.configureManagedShareRelay);
  const configureCloudflaredNamed = useStore((s) => s.configureManagedShareCloudflaredNamed);
  const startCloudflaredLogin = useStore((s) => s.startManagedShareCloudflaredLogin);
  const cancelCloudflaredLogin = useStore((s) => s.cancelManagedShareCloudflaredLogin);
  const disconnectCloudflared = useStore((s) => s.disconnectManagedShareCloudflared);
  const startManagedShare = useStore((s) => s.startManagedShare);
  const stopManagedShare = useStore((s) => s.stopManagedShare);
  const checkCloudflared = useStore((s) => s.checkManagedShareCloudflared);

  const [provider, setProvider] = useState<ManagedShareProviderKind>(managedShare.selectedProvider);
  const [relayUrl, setRelayUrl] = useState(managedShare.relayConfig.url);
  const [routingMode, setRoutingMode] = useState<ManagedShareRelayRoutingMode>(
    managedShare.relayConfig.routingMode,
  );
  const [subdomain, setSubdomain] = useState(managedShare.relayConfig.subdomain);
  const [tokenInput, setTokenInput] = useState("");
  const [sessionOnlyToken, setSessionOnlyToken] = useState(
    Boolean(managedShare.relayConfig.sessionOnlyToken),
  );
  const [namedHostname, setNamedHostname] = useState(managedShare.cloudflaredNamedConfig.hostname);
  const [overwriteDns, setOverwriteDns] = useState(
    managedShare.cloudflaredNamedConfig.overwriteDns,
  );
  const [sessionOnlyNamed, setSessionOnlyNamed] = useState(
    managedShare.cloudflaredNamedConfig.sessionOnlySecrets,
  );
  const [savingRelay, setSavingRelay] = useState(false);
  const [savingNamed, setSavingNamed] = useState(false);
  const [disconnectingNamed, setDisconnectingNamed] = useState(false);
  const [showDisclosure, setShowDisclosure] = useState(false);
  const [starting, setStarting] = useState(false);
  const [expanded, setExpanded] = useState(!defaultCollapsed);

  useEffect(() => {
    setRelayUrl(managedShare.relayConfig.url);
    setRoutingMode(managedShare.relayConfig.routingMode);
    setSubdomain(managedShare.relayConfig.subdomain);
  }, [
    managedShare.relayConfig.url,
    managedShare.relayConfig.routingMode,
    managedShare.relayConfig.subdomain,
  ]);

  useEffect(() => {
    setNamedHostname(managedShare.cloudflaredNamedConfig.hostname);
    setOverwriteDns(managedShare.cloudflaredNamedConfig.overwriteDns);
    setSessionOnlyNamed(managedShare.cloudflaredNamedConfig.sessionOnlySecrets);
  }, [
    managedShare.cloudflaredNamedConfig.hostname,
    managedShare.cloudflaredNamedConfig.overwriteDns,
    managedShare.cloudflaredNamedConfig.sessionOnlySecrets,
  ]);

  useEffect(() => {
    if (provider === "cloudflared" || provider === "cloudflared-named") {
      void checkCloudflared();
    }
  }, [provider, checkCloudflared]);

  const now = useNow(managedShare.status === "connecting");
  const dnsWait = pendingDnsWait(managedShare);
  const dnsNote = dnsWait ? slowDnsNote(dnsWait, now) : null;

  const isRunning = managedShare.status !== "stopped";
  const collapsible = compact && defaultCollapsed && !isRunning && managedShare.error === null;
  const showBody = isRunning || managedShare.error !== null || !compact || !defaultCollapsed || expanded;

  const needsCloudflaredDownload =
    (provider === "cloudflared" || provider === "cloudflared-named") &&
    !managedShare.cloudflared.installed;
  const namedCfg = managedShare.cloudflaredNamedConfig;
  const namedLogin = managedShare.cloudflaredLogin;
  const namedDirty =
    namedHostname.trim().toLowerCase() !== namedCfg.hostname ||
    overwriteDns !== namedCfg.overwriteDns ||
    (!namedCfg.credentialStoreAvailable && sessionOnlyNamed !== namedCfg.sessionOnlySecrets);
  const namedReady =
    namedCfg.signedIn &&
    namedHostname.trim().length > 0 &&
    namedLogin.status === "idle";
  const normalizedSubDraft = routingMode === "subdomain" ? subdomain.trim().toLowerCase() : "";
  const relayDirty =
    relayUrl.trim() !== managedShare.relayConfig.url ||
    routingMode !== managedShare.relayConfig.routingMode ||
    normalizedSubDraft !== managedShare.relayConfig.subdomain ||
    tokenInput.trim() !== "" ||
    (!managedShare.relayConfig.credentialStoreAvailable &&
      sessionOnlyToken !== Boolean(managedShare.relayConfig.sessionOnlyToken));
  const hasUsableToken =
    tokenInput.trim() !== "" ||
    (managedShare.relayConfig.hasToken && managedShare.relayConfig.tokenReadable);
  const relayReady =
    relayUrl.trim().length > 0 &&
    (routingMode !== "subdomain" || normalizedSubDraft.length > 0) &&
    hasUsableToken;

  const handleSaveRelay = async () => {
    setSavingRelay(true);
    try {
      const next = await configureRelay({
        url: relayUrl,
        routingMode,
        subdomain: routingMode === "subdomain" ? subdomain : undefined,
        token: tokenInput.trim() !== "" ? tokenInput.trim() : undefined,
        sessionOnlyToken: !managedShare.relayConfig.credentialStoreAvailable
          ? sessionOnlyToken
          : undefined,
      });
      if (next) {
        setTokenInput("");
      }
    } finally {
      setSavingRelay(false);
    }
  };

  const handleSaveNamed = async () => {
    setSavingNamed(true);
    try {
      await configureCloudflaredNamed({
        hostname: namedHostname,
        overwriteDns,
        sessionOnlySecrets: !namedCfg.credentialStoreAvailable ? sessionOnlyNamed : undefined,
      });
    } finally {
      setSavingNamed(false);
    }
  };

  const handleDisconnectNamed = async (scope: "tunnel" | "account") => {
    setDisconnectingNamed(true);
    try {
      await disconnectCloudflared({ scope });
    } finally {
      setDisconnectingNamed(false);
    }
  };

  const handleConfirmEnable = async () => {
    setStarting(true);
    setShowDisclosure(false);
    try {
      if (provider === "relay" && relayDirty) {
        const saved = await configureRelay({
          url: relayUrl,
          routingMode,
          subdomain: routingMode === "subdomain" ? subdomain : undefined,
          token: tokenInput.trim() !== "" ? tokenInput.trim() : undefined,
          sessionOnlyToken: !managedShare.relayConfig.credentialStoreAvailable
            ? sessionOnlyToken
            : undefined,
        });
        if (!saved) return;
        setTokenInput("");
      }
      if (provider === "cloudflared-named" && namedDirty) {
        const saved = await configureCloudflaredNamed({
          hostname: namedHostname,
          overwriteDns,
          sessionOnlySecrets: !namedCfg.credentialStoreAvailable ? sessionOnlyNamed : undefined,
        });
        if (!saved) return;
      }
      await startManagedShare({
        provider,
        disclosureAccepted: true,
        allowBinaryDownload: needsCloudflaredDownload,
      });
    } finally {
      setStarting(false);
    }
  };

  const progressPct =
    managedShare.cloudflared.downloadProgress &&
    managedShare.cloudflared.downloadProgress.totalBytes
      ? Math.min(
          100,
          Math.round(
            (managedShare.cloudflared.downloadProgress.receivedBytes /
              managedShare.cloudflared.downloadProgress.totalBytes) *
              100,
          ),
        )
      : null;

  const tokenStatus = managedShare.relayConfig.sessionOnlyToken
    ? { label: "Session only", className: "text-ink-faint" }
    : managedShare.relayConfig.hasToken
      ? managedShare.relayConfig.tokenReadable
        ? { label: "Saved in OS keyring", className: "text-signal" }
        : { label: "Re-enter required", className: "text-copper" }
      : { label: "Not set", className: "text-ink-faint" };

  return (
    <div
      className={`rounded-lg border border-line bg-raised ${compact ? "p-3.5 space-y-3" : "p-4 space-y-3.5"}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <Globe className="size-4 shrink-0 text-ink-dim" aria-hidden />
          <div className="min-w-0">
            <div className="text-sm font-medium text-ink">Managed public HTTPS</div>
            <div className="text-xs text-ink-dim">
              Guest-only public link without opening Remote access or port forwarding.
            </div>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {managedShare.status === "reachable" && (
            <Chip tone="signal">
              <Dot tone="signal" />
              Reachable
            </Chip>
          )}
          {managedShare.status === "connecting" && (
            <Chip tone="copper">
              <Dot tone="copper" pulse />
              Connecting
            </Chip>
          )}
          {managedShare.status === "interrupted" && (
            <Chip tone="rose">
              <AlertTriangle className="size-3" aria-hidden />
              Interrupted
            </Chip>
          )}
          {collapsible && (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => setExpanded((v) => !v)}
            >
              {expanded ? "Hide" : "Configure"}
            </Button>
          )}
        </div>
      </div>

      {/* Status banner: Reachable */}
      {managedShare.status === "reachable" && managedShare.publicOrigin && (
        <div className="space-y-2 rounded-md border border-signal-dim/50 bg-signal-wash p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="break-all font-mono text-xs text-ink">{managedShare.publicOrigin}</div>
              <div className="mt-0.5 text-xs text-ink-dim">
                {managedShareProviderLabel(managedShare.activeProvider)} ·{" "}
                {managedShare.connectedGuests} connected{" "}
                {managedShare.connectedGuests === 1 ? "guest" : "guests"}
              </div>
            </div>
            <Button
              size="xs"
              variant="outline"
              tone="rose"
              onClick={() => void stopManagedShare()}
            >
              <Square className="size-3 fill-current" aria-hidden />
              Stop public access
            </Button>
          </div>
        </div>
      )}

      {/* Status banner: Connecting */}
      {managedShare.status === "connecting" && (
        <div className="space-y-2 rounded-md border border-copper-dim/50 bg-copper-wash p-3">
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs text-ink">
              {managedShare.phaseDetail ?? "Connecting public HTTPS link…"}
            </div>
            <Button
              size="xs"
              variant="ghost"
              onClick={() => void stopManagedShare()}
            >
              Cancel
            </Button>
          </div>
          {progressPct !== null && (
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-line">
              <div
                className="h-full bg-copper transition-[width]"
                style={{ width: `${progressPct}%` }}
              />
            </div>
          )}
          <ul className="space-y-1.5 pt-0.5">
            {managedShareSteps(managedShare, now).map((step, i) => (
              <StepRow key={i} step={step} />
            ))}
          </ul>
          {dnsWait && (
            <div className="space-y-1.5 text-xs text-ink-dim">
              {managedShare.publicOrigin && (
                <div>
                  <div className="break-all font-mono text-ink">{managedShare.publicOrigin}</div>
                  {"Don't open this link yet. An early visit can make your DNS remember it as missing for about a minute."}
                </div>
              )}
              {dnsNote && <div className="tabular-nums">{dnsNote}</div>}
            </div>
          )}
        </div>
      )}

      {/* Status banner: Interrupted */}
      {managedShare.status === "interrupted" && (
        <div className="space-y-2 rounded-md border border-rose-dim/50 bg-rose-wash p-3">
          <div className="text-xs font-medium text-rose">
            {managedShare.error ?? "Public HTTPS connection was interrupted"}
          </div>
          {managedShare.recoveryHint && (
            <div className="text-xs text-ink-mid">{managedShare.recoveryHint}</div>
          )}
          <div className="flex items-center gap-2 pt-1">
            <Button
              size="xs"
              variant="solid"
              onClick={() => setShowDisclosure(true)}
            >
              {managedShare.activeProvider === "cloudflared" ? "Start new tunnel" : "Reconnect"}
            </Button>
            <Button
              size="xs"
              variant="outline"
              tone="rose"
              onClick={() => void stopManagedShare()}
            >
              Stop public access
            </Button>
          </div>
        </div>
      )}

      {/* Stopped configuration & activation */}
      {!isRunning && showBody && (
        <>
          {managedShare.error && (
            <div className="space-y-1 rounded-md border border-rose-dim/50 bg-rose-wash px-3 py-2">
              <div className="text-xs text-rose">{managedShare.error}</div>
              {managedShare.recoveryHint && (
                <div className="text-xs text-ink-mid">{managedShare.recoveryHint}</div>
              )}
            </div>
          )}

          {/* Provider switcher */}
          <div>
            <ChoiceCapsule
              label="Managed public HTTPS provider"
              value={provider}
              className="max-w-full flex-wrap"
              options={[
                { value: "relay", label: "Self-hosted relay" },
                { value: "cloudflared-named", label: "Cloudflare Named Tunnel" },
                { value: "cloudflared", label: "Cloudflare Quick Tunnel" },
              ]}
              onChange={setProvider}
            />
          </div>

          {provider === "relay" ? (
            <div className="space-y-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-ink-mid">Relay HTTPS URL</span>
                  <input
                    type="url"
                    value={relayUrl}
                    onChange={(e) => setRelayUrl(e.target.value)}
                    placeholder={"https://share.example.com"}
                    className={INPUT_CLASS}
                  />
                </label>
                <div className="space-y-1">
                  <span className="block text-xs font-medium text-ink-mid">Routing mode</span>
                  <ChoiceCapsule
                    label="Relay routing mode"
                    value={routingMode}
                    options={[
                      { value: "single-host", label: "Single host" },
                      { value: "subdomain", label: "Subdomain" },
                    ]}
                    onChange={setRoutingMode}
                  />
                </div>
              </div>

              {routingMode === "subdomain" && (
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-ink-mid">Subdomain slug</span>
                  <input
                    type="text"
                    value={subdomain}
                    onChange={(e) => setSubdomain(e.target.value)}
                    placeholder={"alice"}
                    className={INPUT_CLASS}
                  />
                </label>
              )}

              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-ink-mid">Host token</span>
                  <span className={`text-xs ${tokenStatus.className}`}>
                    {tokenStatus.label}
                  </span>
                </div>
                <input
                  type="password"
                  value={tokenInput}
                  onChange={(e) => setTokenInput(e.target.value)}
                  placeholder={
                    managedShare.relayConfig.hasToken
                      ? "Leave blank to keep saved token"
                      : "ompui_rly_…"
                  }
                  className={INPUT_CLASS}
                />
              </div>

              {!managedShare.relayConfig.credentialStoreAvailable && (
                <label className="flex items-center gap-2 text-xs text-ink-mid">
                  <input
                    type="checkbox"
                    checked={sessionOnlyToken}
                    onChange={(e) => setSessionOnlyToken(e.target.checked)}
                  />
                  <span>
                    OS keyring unavailable — use token for this session only (RAM only)
                  </span>
                </label>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void handleSaveRelay()}
                  disabled={savingRelay || !relayDirty}
                >
                  {savingRelay ? "Saving…" : "Save relay settings"}
                </Button>
                <Button
                  size="sm"
                  variant="solid"
                  onClick={() => setShowDisclosure(true)}
                  disabled={!relayReady || starting}
                >
                  <Shield className="size-3.5" aria-hidden />
                  Enable public HTTPS…
                </Button>
              </div>
            </div>
          ) : provider === "cloudflared-named" ? (
            <div className="space-y-3">
              <div className="text-xs leading-relaxed text-ink-mid">
                {"Binds a stable custom HTTPS hostname on your own Cloudflare domain. Sign in once with Cloudflare to avoid Quick Tunnel DNS waits and rotating links."}
              </div>

              {((namedCfg.hasOriginCert && !namedCfg.originCertReadable) ||
                (namedCfg.hasTunnelCredentials && !namedCfg.tunnelCredentialsReadable)) && (
                <div className="rounded-md border border-copper-dim/50 bg-copper-wash px-3 py-2 text-xs text-ink">
                  Saved Cloudflare credentials could not be decrypted from the OS keyring. Click
                  Sign out and sign in with Cloudflare again.
                </div>
              )}

              {/* Account status & sign-in row */}
              <div className="space-y-2 rounded-md border border-line bg-surface p-2.5">
                {namedLogin.status === "downloading" ? (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2 text-xs text-ink">
                      <span className="flex items-center gap-1.5">
                        <Loader2 className="size-3.5 animate-spin text-copper" aria-hidden />
                        Downloading verified cloudflared binary…
                      </span>
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => void cancelCloudflaredLogin()}
                      >
                        Cancel
                      </Button>
                    </div>
                    {progressPct !== null && (
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-line">
                        <div
                          className="h-full bg-copper transition-[width]"
                          style={{ width: `${progressPct}%` }}
                        />
                      </div>
                    )}
                  </div>
                ) : namedLogin.status === "awaiting-browser" ? (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2 text-xs text-ink">
                      <span className="flex items-center gap-1.5">
                        <Loader2 className="size-3.5 animate-spin text-copper" aria-hidden />
                        Complete sign-in and pick your domain in Cloudflare…
                      </span>
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => void cancelCloudflaredLogin()}
                      >
                        Cancel
                      </Button>
                    </div>
                    {namedLogin.loginUrl && (
                      <div className="text-xs text-ink-dim">
                        <a
                          href={namedLogin.loginUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="underline hover:text-ink"
                        >
                          Open sign-in link
                        </a>
                      </div>
                    )}
                  </div>
                ) : namedCfg.signedIn ? (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5 text-xs font-medium text-signal">
                        <span>Signed in to Cloudflare</span>
                        {namedCfg.zoneHint ? (
                          <span className="font-mono text-ink-mid">({namedCfg.zoneHint})</span>
                        ) : namedCfg.zoneId ? (
                          <span className="font-mono text-ink-dim">
                            (zone {namedCfg.zoneId.slice(0, 8)}…)
                          </span>
                        ) : null}
                      </div>
                      {namedCfg.tunnelId && (
                        <div className="text-xs text-ink-dim">
                          {namedCfg.routedHostname
                            ? `Routed: ${namedCfg.routedHostname}`
                            : "Tunnel ready"}
                        </div>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {(namedCfg.tunnelId || namedCfg.hasTunnelCredentials) && (
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={disconnectingNamed}
                          onClick={() => void handleDisconnectNamed("tunnel")}
                        >
                          Reset tunnel
                        </Button>
                      )}
                      <Button
                        size="xs"
                        variant="ghost"
                        disabled={disconnectingNamed}
                        onClick={() => void handleDisconnectNamed("account")}
                      >
                        Sign out
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs text-ink-mid">
                        Sign in to authorize one Cloudflare domain for this computer.
                      </span>
                      <div className="flex shrink-0 items-center gap-1.5">
                        {(namedCfg.tunnelId || namedCfg.hasTunnelCredentials) && (
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={disconnectingNamed}
                            onClick={() => void handleDisconnectNamed("tunnel")}
                          >
                            Reset tunnel
                          </Button>
                        )}
                        {(namedCfg.hasOriginCert ||
                          namedCfg.hasTunnelCredentials ||
                          namedCfg.tunnelId !== null) && (
                          <Button
                            size="xs"
                            variant="ghost"
                            disabled={disconnectingNamed}
                            onClick={() => void handleDisconnectNamed("account")}
                          >
                            Sign out
                          </Button>
                        )}
                        <Button
                          size="xs"
                          variant="outline"
                          onClick={() =>
                            void startCloudflaredLogin({
                              allowBinaryDownload: !managedShare.cloudflared.installed,
                              sessionOnlySecrets: !namedCfg.credentialStoreAvailable
                                ? sessionOnlyNamed
                                : undefined,
                            })
                          }
                        >
                          {managedShare.cloudflared.installed
                            ? "Sign in with Cloudflare"
                            : "Download cloudflared & sign in"}
                        </Button>
                      </div>
                    </div>
                    {!namedCfg.credentialStoreAvailable && (
                      <label className="flex items-center gap-2 text-xs text-ink-mid">
                        <input
                          type="checkbox"
                          checked={sessionOnlyNamed}
                          onChange={(e) => setSessionOnlyNamed(e.target.checked)}
                        />
                        <span>
                          OS keyring unavailable — use credentials for this session only (RAM only)
                        </span>
                      </label>
                    )}
                    {namedLogin.error && (
                      <div className="text-xs text-rose">{namedLogin.error}</div>
                    )}
                  </div>
                )}
              </div>

              <label className="block space-y-1">
                <span className="text-xs font-medium text-ink-mid">Custom hostname</span>
                <input
                  type="text"
                  value={namedHostname}
                  onChange={(e) => setNamedHostname(e.target.value)}
                  placeholder={"share.example.com"}
                  className={INPUT_CLASS}
                />
                <span className="block text-xs text-ink-faint">
                  Must belong to the Cloudflare domain you authorized during sign-in.
                </span>
              </label>

              <label className="flex items-center gap-2 text-xs text-ink-mid">
                <input
                  type="checkbox"
                  checked={overwriteDns}
                  onChange={(e) => setOverwriteDns(e.target.checked)}
                />
                <span>Replace existing DNS record if one already exists</span>
              </label>

              <div className="text-xs text-ink-faint">
                {managedShare.cloudflared.installed
                  ? `cloudflared ready (${managedShare.cloudflared.source}${managedShare.cloudflared.version ? `, v${managedShare.cloudflared.version}` : ""})`
                  : "cloudflared not found on PATH — omp-ui can download a verified binary after confirmation."}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void handleSaveNamed()}
                  disabled={savingNamed || !namedDirty}
                >
                  {savingNamed ? "Saving…" : "Save tunnel settings"}
                </Button>
                <Button
                  size="sm"
                  variant="solid"
                  onClick={() => setShowDisclosure(true)}
                  disabled={!namedReady || starting}
                >
                  <Shield className="size-3.5" aria-hidden />
                  Enable public HTTPS…
                </Button>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="text-xs leading-relaxed text-ink-mid">
                Starts an ephemeral trycloudflare.com HTTPS tunnel without a VPS. Hostnames rotate on restart.
                Cloudflare can take 15 minutes or more to publish a new one.
              </div>
              <div className="text-xs text-ink-faint">
                {managedShare.cloudflared.installed
                  ? `cloudflared ready (${managedShare.cloudflared.source}${managedShare.cloudflared.version ? `, v${managedShare.cloudflared.version}` : ""})`
                  : "cloudflared not found on PATH — omp-ui can download a verified binary after confirmation."}
              </div>
              <div className="flex justify-end">
                <Button
                  size="sm"
                  variant="solid"
                  onClick={() => setShowDisclosure(true)}
                  disabled={starting}
                >
                  <Shield className="size-3.5" aria-hidden />
                  Enable public HTTPS…
                </Button>
              </div>
            </div>
          )}
        </>
      )}

      {showDisclosure && (
        <ManagedShareDisclosureModal
          provider={provider}
          targetOrigin={
            provider === "cloudflared-named"
              ? (buildCloudflaredNamedPublicOrigin(namedHostname) ?? "")
              : relayUrl.trim() || managedShare.relayConfig.url
          }
          needsCloudflaredDownload={needsCloudflaredDownload}
          busy={starting}
          onConfirm={() => void handleConfirmEnable()}
          onCancel={() => setShowDisclosure(false)}
        />
      )}
    </div>
  );
}
