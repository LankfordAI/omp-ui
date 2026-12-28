import { useEffect, useState } from "react";
import type {
  ManagedShareProbeStepStatus,
  ManagedShareProviderKind,
  ManagedShareRelayRoutingMode,
} from "@omp-ui/core/managed-share";
import { AlertTriangle, CheckCircle2, Globe, Loader2, Shield, Square, XCircle } from "lucide-react";
import { useStore } from "../store";
import { ManagedShareDisclosureModal } from "./ManagedShareDisclosureModal";

interface ManagedSharePanelProps {
  compact?: boolean;
}

function StepBadge({ label, status }: { label: string; status: ManagedShareProbeStepStatus }) {
  return (
    <span className="inline-flex items-center gap-1 text-[11px] text-ink-2">
      {status === "ok" && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />}
      {status === "failed" && <XCircle className="w-3.5 h-3.5 text-rose-500" />}
      {status === "pending" && <Loader2 className="w-3.5 h-3.5 text-ink-3 animate-spin" />}
      <span>{label}</span>
    </span>
  );
}

export function ManagedSharePanel({ compact = false }: ManagedSharePanelProps) {
  const managedShare = useStore((s) => s.managedShare);
  const configureRelay = useStore((s) => s.configureManagedShareRelay);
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
  const [savingRelay, setSavingRelay] = useState(false);
  const [showDisclosure, setShowDisclosure] = useState(false);
  const [starting, setStarting] = useState(false);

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
    if (provider === "cloudflared") {
      void checkCloudflared();
    }
  }, [provider, checkCloudflared]);

  const isRunning = managedShare.status !== "stopped";
  const needsCloudflaredDownload = provider === "cloudflared" && !managedShare.cloudflared.installed;
  const normalizedSubDraft = routingMode === "subdomain" ? subdomain.trim().toLowerCase() : "";
  const relayDirty =
    relayUrl.trim() !== managedShare.relayConfig.url ||
    routingMode !== managedShare.relayConfig.routingMode ||
    normalizedSubDraft !== managedShare.relayConfig.subdomain ||
    tokenInput.trim() !== "";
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

  return (
    <div
      className={`rounded-lg border border-hairline bg-surface-2/40 ${compact ? "p-3 space-y-2.5" : "p-4 space-y-3"}`}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Globe className="w-4 h-4 text-ink-2 shrink-0" />
          <div className="min-w-0">
            <div className="text-xs font-medium text-ink">Managed public HTTPS</div>
            <div className="text-[11px] text-ink-3">
              Guest-only public link without opening Remote access or port forwarding.
            </div>
          </div>
        </div>
        {managedShare.status === "reachable" && (
          <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-500 shrink-0">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
            Reachable
          </span>
        )}
        {managedShare.status === "connecting" && (
          <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-500 shrink-0">
            <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />
            Connecting
          </span>
        )}
        {managedShare.status === "interrupted" && (
          <span className="inline-flex items-center gap-1.5 rounded-full bg-rose-500/15 px-2 py-0.5 text-[11px] font-medium text-rose-500 shrink-0">
            <AlertTriangle className="w-3 h-3" />
            Interrupted
          </span>
        )}
      </div>

      {/* Status banner: Reachable */}
      {managedShare.status === "reachable" && managedShare.publicOrigin && (
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 space-y-2">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="min-w-0">
              <div className="text-xs font-mono text-ink truncate">{managedShare.publicOrigin}</div>
              <div className="text-[11px] text-ink-3 mt-0.5">
                {managedShare.activeProvider === "relay"
                  ? "Self-hosted relay"
                  : "Cloudflare Quick Tunnel"}{" "}
                · {managedShare.connectedGuests} connected{" "}
                {managedShare.connectedGuests === 1 ? "guest" : "guests"}
              </div>
            </div>
            <button
              type="button"
              onClick={() => void stopManagedShare()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-rose-500"
            >
              <Square className="w-3 h-3 fill-current" />
              Stop public access
            </button>
          </div>
        </div>
      )}

      {/* Status banner: Connecting */}
      {managedShare.status === "connecting" && (
        <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs text-ink">
              {managedShare.phaseDetail ?? "Connecting public HTTPS link…"}
            </div>
            <button
              type="button"
              onClick={() => void stopManagedShare()}
              className="px-2.5 py-1 rounded border border-hairline text-xs text-ink-2 hover:text-ink hover:bg-surface-2"
            >
              Cancel
            </button>
          </div>
          {progressPct !== null && (
            <div className="w-full h-1.5 rounded-full bg-surface-3 overflow-hidden">
              <div
                className="h-full bg-amber-500 transition-all"
                style={{ width: `${progressPct}%` }}
              />
            </div>
          )}
          {managedShare.verification && (
            <div className="flex items-center gap-3 flex-wrap pt-0.5">
              <StepBadge label="Guest page" status={managedShare.verification.guestPage} />
              <StepBadge label="Redemption path" status={managedShare.verification.redeemPath} />
              <StepBadge label="Live connection" status={managedShare.verification.liveSocket} />
            </div>
          )}
        </div>
      )}

      {/* Status banner: Interrupted */}
      {managedShare.status === "interrupted" && (
        <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 space-y-2">
          <div className="text-xs font-medium text-rose-400">
            {managedShare.error ?? "Public HTTPS connection was interrupted"}
          </div>
          {managedShare.recoveryHint && (
            <div className="text-[11px] text-ink-2">{managedShare.recoveryHint}</div>
          )}
          <div className="flex items-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => setShowDisclosure(true)}
              className="px-2.5 py-1 rounded-lg bg-accent text-xs font-medium text-white hover:opacity-90"
            >
              {managedShare.activeProvider === "cloudflared" ? "Start new tunnel" : "Reconnect"}
            </button>
            <button
              type="button"
              onClick={() => void stopManagedShare()}
              className="px-2.5 py-1 rounded-lg bg-rose-600 text-xs font-medium text-white hover:bg-rose-500"
            >
              Stop public access
            </button>
          </div>
        </div>
      )}

      {/* Stopped configuration & activation */}
      {!isRunning && (
        <>
          {managedShare.error && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 space-y-1">
              <div className="text-xs text-rose-400">{managedShare.error}</div>
              {managedShare.recoveryHint && (
                <div className="text-[11px] text-ink-2">{managedShare.recoveryHint}</div>
              )}
            </div>
          )}

          {/* Provider switcher */}
          <div className="inline-flex rounded-lg border border-hairline bg-surface-1 p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setProvider("relay")}
              className={`px-2.5 py-1 rounded-md transition-colors ${
                provider === "relay"
                  ? "bg-surface-3 text-ink font-medium"
                  : "text-ink-3 hover:text-ink"
              }`}
            >
              Self-hosted relay
            </button>
            <button
              type="button"
              onClick={() => setProvider("cloudflared")}
              className={`px-2.5 py-1 rounded-md transition-colors ${
                provider === "cloudflared"
                  ? "bg-surface-3 text-ink font-medium"
                  : "text-ink-3 hover:text-ink"
              }`}
            >
              Cloudflare Quick Tunnel
            </button>
          </div>

          {provider === "relay" ? (
            <div className="space-y-2.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <label className="block space-y-1">
                  <span className="text-[11px] text-ink-2">Relay HTTPS URL</span>
                  <input
                    type="url"
                    value={relayUrl}
                    onChange={(e) => setRelayUrl(e.target.value)}
                    placeholder={"https://share.example.com"}
                    className="w-full rounded-md border border-hairline bg-surface-1 px-2.5 py-1.5 text-xs text-ink"
                  />
                </label>
                <div className="space-y-1">
                  <span className="text-[11px] text-ink-2 block">Routing mode</span>
                  <div className="inline-flex rounded-md border border-hairline bg-surface-1 p-0.5 text-xs">
                    <button
                      type="button"
                      onClick={() => setRoutingMode("single-host")}
                      className={`px-2 py-1 rounded ${
                        routingMode === "single-host"
                          ? "bg-surface-3 text-ink font-medium"
                          : "text-ink-3 hover:text-ink"
                      }`}
                    >
                      Single host
                    </button>
                    <button
                      type="button"
                      onClick={() => setRoutingMode("subdomain")}
                      className={`px-2 py-1 rounded ${
                        routingMode === "subdomain"
                          ? "bg-surface-3 text-ink font-medium"
                          : "text-ink-3 hover:text-ink"
                      }`}
                    >
                      Subdomain
                    </button>
                  </div>
                </div>
              </div>

              {routingMode === "subdomain" && (
                <label className="block space-y-1">
                  <span className="text-[11px] text-ink-2">Subdomain slug</span>
                  <input
                    type="text"
                    value={subdomain}
                    onChange={(e) => setSubdomain(e.target.value)}
                    placeholder={"alice"}
                    className="w-full rounded-md border border-hairline bg-surface-1 px-2.5 py-1.5 text-xs text-ink"
                  />
                </label>
              )}

              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-ink-2">Host token</span>
                  <span className="text-[11px] text-ink-3">
                    {managedShare.relayConfig.sessionOnlyToken
                      ? "Session only"
                      : managedShare.relayConfig.hasToken
                        ? managedShare.relayConfig.tokenReadable
                          ? "Saved in OS keyring"
                          : "Re-enter required"
                        : "Not set"}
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
                  className="w-full rounded-md border border-hairline bg-surface-1 px-2.5 py-1.5 text-xs text-ink"
                />
              </div>

              {!managedShare.relayConfig.credentialStoreAvailable && (
                <label className="flex items-center gap-2 text-[11px] text-ink-2">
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

              <div className="flex items-center justify-between gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => void handleSaveRelay()}
                  disabled={savingRelay}
                  className="px-3 py-1.5 rounded-lg border border-hairline bg-surface-1 text-xs text-ink hover:bg-surface-2 disabled:opacity-50"
                >
                  {savingRelay ? "Saving…" : "Save relay settings"}
                </button>
                <button
                  type="button"
                  onClick={() => setShowDisclosure(true)}
                  disabled={!relayReady || starting}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-accent text-xs font-medium text-white hover:opacity-90 disabled:opacity-50"
                >
                  <Shield className="w-3.5 h-3.5" />
                  Enable public HTTPS…
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-2.5">
              <div className="text-[11px] text-ink-2 leading-relaxed">
                {"Starts an ephemeral trycloudflare.com HTTPS tunnel without a VPS. Hostnames rotate on restart."}
              </div>
              <div className="text-[11px] text-ink-3">
                {managedShare.cloudflared.installed
                  ? `cloudflared ready (${managedShare.cloudflared.source}${managedShare.cloudflared.version ? `, v${managedShare.cloudflared.version}` : ""})`
                  : "cloudflared not found on PATH — omp-ui can download a verified binary after confirmation."}
              </div>
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => setShowDisclosure(true)}
                  disabled={starting}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-accent text-xs font-medium text-white hover:opacity-90 disabled:opacity-50"
                >
                  <Shield className="w-3.5 h-3.5" />
                  Enable public HTTPS…
                </button>
              </div>
            </div>
          )}
        </>
      )}

      {showDisclosure && (
        <ManagedShareDisclosureModal
          provider={provider}
          relayUrl={relayUrl.trim() || managedShare.relayConfig.url}
          needsCloudflaredDownload={needsCloudflaredDownload}
          busy={starting}
          onConfirm={() => void handleConfirmEnable()}
          onCancel={() => setShowDisclosure(false)}
        />
      )}
    </div>
  );
}
