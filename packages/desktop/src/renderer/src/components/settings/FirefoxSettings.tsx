import { useCallback, useEffect, useState } from "react";
import { firefoxBridge } from "../../backend";
import type { FirefoxSettingsProjection } from "../../../../firefox-protocol";
import { Button, Switch } from "../ui";

export function FirefoxSettings() {
  const [settings, setSettings] = useState<FirefoxSettingsProjection | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [installUrl, setInstallUrl] = useState<string | null>(null);
  const [nativeStatus, setNativeStatus] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [copiedManifest, setCopiedManifest] = useState(false);
  const [inviteRemainingSec, setInviteRemainingSec] = useState<number | null>(null);

  const load = useCallback(async () => {
    if (!firefoxBridge) return;
    const res = await firefoxBridge.request({ kind: "settings" });
    if (res.ok && "settings" in res) {
      setSettings(res.settings);
    }
  }, []);

  useEffect(() => {
    if (!firefoxBridge) return;
    void load();
    return firefoxBridge.onChange(() => {
      void load();
    });
  }, [load]);

  useEffect(() => {
    const expiresAt = settings?.invitation?.expiresAtMs;
    if (!expiresAt) {
      setInviteRemainingSec(null);
      return;
    }
    const update = () => {
      const rem = Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
      setInviteRemainingSec(rem);
    };
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [settings?.invitation?.expiresAtMs]);

  if (!firefoxBridge) {
    return (
      <div data-setting-id="firefox-companion" className="px-4 py-3 text-xs text-ink-faint">
        Firefox Companion is available only on the local desktop app.
      </div>
    );
  }

  const bridge = firefoxBridge;
  const handleToggle = async (next: boolean) => {
    setStatusMsg(null);
    const res = await bridge.request({ kind: "enable", enabled: next });
    if (res.ok && "settings" in res) {
      setSettings(res.settings);
    } else if (!res.ok) {
      setStatusMsg(res.error);
    }
  };

  const handleInstall = async () => {
    setStatusMsg(null);
    const res = await bridge.request({ kind: "install" });
    if (res.ok && "listingUrl" in res) {
      setInstallUrl(res.listingUrl);
      window.open(res.listingUrl, "_blank", "noopener,noreferrer");
    } else if (!res.ok) {
      setStatusMsg(`Install listing unavailable: ${res.error}`);
    }
  };

  const handleInvite = async () => {
    setStatusMsg(null);
    const res = await bridge.request({ kind: "invite" });
    if (res.ok && "invitation" in res && res.invitation) {
      await load();
    } else if (!res.ok) {
      setStatusMsg(res.error);
    }
  };

  const handleConfirm = async () => {
    const res = await bridge.request({ kind: "confirm" });
    if (res.ok && "settings" in res) setSettings(res.settings);
    else if (!res.ok) setStatusMsg(res.error);
  };

  const handleCancel = async () => {
    const res = await bridge.request({ kind: "cancel" });
    if (res.ok && "settings" in res) setSettings(res.settings);
  };

  const handleResetPort = async () => {
    const res = await bridge.request({ kind: "resetPort" });
    if (res.ok && "settings" in res) setSettings(res.settings);
    else if (!res.ok) setStatusMsg(res.error);
  };

  const handleCheckNative = async () => {
    const res = await bridge.request({ kind: "nativeReadiness" });
    if (res.ok && "available" in res) {
      setNativeStatus(
        res.available
          ? `Native accessibility ready (${res.platform}).`
          : `Native accessibility unavailable (${res.error ?? res.platform}).`,
      );
    }
  };

  const enabled = settings?.enabled === true;

  return (
    <div
      data-setting-id="firefox-companion"
      className="mx-4 my-3 rounded-lg border border-line bg-surface-raised p-3.5 text-xs"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="font-medium text-ink">Firefox Companion (experimental)</div>
          <p className="mt-1 text-ink-faint">
            Pair existing Firefox profiles over local loopback (127.0.0.1) to share selected tabs and
            containers with an omp-ui session. Local desktop only; off hides the Firefox source in the
            Browser Pane.
          </p>
        </div>
        <Switch
          on={enabled}
          onChange={(checked: boolean) => void handleToggle(checked)}
          label="Enable Firefox Companion"
        />
      </div>

      {settings && !settings.encryptionAvailable && (
        <p className="mt-2 text-amber-500">
          OS keyring encryption is unavailable ({settings.encryptionBackend}). Pairings will be kept
          in memory for this session only.
        </p>
      )}

      {settings?.portError && (
        <div className="mt-2 flex items-center justify-between gap-2 rounded border border-red-500/40 bg-red-500/10 p-2 text-red-400">
          <span>Port unavailable: {settings.portError}</span>
          <div className="flex gap-1.5">
            <Button size="sm" variant="ghost" onClick={() => void handleToggle(true)}>
              Retry
            </Button>
            <Button size="sm" variant="ghost" onClick={() => void handleResetPort()}>
              Reset port
            </Button>
          </div>
        </div>
      )}

      {statusMsg && <p className="mt-2 text-ink-faint">{statusMsg}</p>}

      {enabled && (
        <div className="mt-3 space-y-3 border-t border-line pt-3">
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="ghost" onClick={() => void handleInstall()}>
              Install Firefox Companion
            </Button>
            {installUrl && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  void navigator.clipboard.writeText(installUrl);
                  setCopiedLink(true);
                  setTimeout(() => setCopiedLink(false), 2000);
                }}
              >
                {copiedLink ? "Copied" : "Copy link"}
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => void handleInvite()}>
              Add profile
            </Button>
            <Button size="sm" variant="ghost" onClick={() => void handleCheckNative()}>
              Check native readiness
            </Button>
          </div>

          {nativeStatus && <p className="text-ink-faint">{nativeStatus}</p>}

          {settings?.devManifestPath && (
            <div className="rounded border border-line bg-surface p-2.5 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-ink">Load locally in Firefox (dev)</span>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    void navigator.clipboard.writeText(settings.devManifestPath!);
                    setCopiedManifest(true);
                    setTimeout(() => setCopiedManifest(false), 2000);
                  }}
                >
                  {copiedManifest ? "Copied" : "Copy path"}
                </Button>
              </div>
              <ol className="list-decimal space-y-0.5 pl-4 text-[11px] text-ink-faint">
                <li>
                  In Firefox, open <code>about:debugging#/runtime/this-firefox</code>.
                </li>
                <li>
                  Click <strong>Load Temporary Add-on…</strong> and select this file:
                </li>
              </ol>
              <code className="block break-all rounded bg-surface-raised px-2 py-1 font-mono text-[11px] text-ink">
                {settings.devManifestPath}
              </code>
            </div>
          )}

          {settings?.invitation && (
            <div className="rounded border border-line bg-surface p-2.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-ink">
                  One-time pairing invitation
                  {inviteRemainingSec !== null ? ` (${inviteRemainingSec}s left)` : " (2 min)"}
                </span>
                <div className="flex gap-1.5">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      void navigator.clipboard.writeText(settings.invitation!.code);
                      setCopiedCode(true);
                      setTimeout(() => setCopiedCode(false), 2000);
                    }}
                  >
                    {copiedCode ? "Copied" : "Copy code"}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => void handleCancel()}>
                    Cancel
                  </Button>
                </div>
              </div>
              <ol className="list-decimal space-y-1 pl-4 text-[11px] text-ink-faint">
                <li>Click <strong>Copy code</strong> above.</li>
                <li>
                  In Firefox, click the <strong>Extensions (puzzle piece)</strong> button in the
                  top-right toolbar → <strong>omp-ui Firefox Companion</strong> →{" "}
                  <strong>Pairing &amp; Settings</strong> (or open <code>about:addons</code> →{" "}
                  <strong>Preferences</strong>).
                </li>
                <li>
                  Accept the consent box, paste the code, and click <strong>Start pairing</strong>.
                </li>
                <li>
                  Confirm the matching 8-character verification code in both Firefox and here.
                </li>
              </ol>
              {settings.invitation.verificationHex && (
                <div className="flex items-center justify-between rounded bg-surface-raised p-2">
                  <span>
                    Confirm code for <strong>{settings.invitation.pendingLabel ?? "Firefox"}</strong>:{" "}
                    <code className="font-mono font-semibold">{settings.invitation.verificationHex}</code>
                  </span>
                  <Button size="sm" onClick={() => void handleConfirm()}>
                    Confirm pairing
                  </Button>
                </div>
              )}
            </div>
          )}

          <div className="space-y-1.5">
            <div className="font-medium text-ink">Paired profiles</div>
            {settings?.profiles.length ? (
              settings.profiles.map((p) => (
                <div
                  key={p.pairingId}
                  className="flex items-center justify-between gap-2 rounded border border-line bg-surface px-2.5 py-2"
                >
                  <div>
                    <div className="font-medium text-ink">
                      {p.label}{" "}
                      <span className="font-mono text-[11px] text-ink-faint">
                        ({p.installationId.slice(0, 8)})
                      </span>
                    </div>
                    <div className="text-[11px] text-ink-faint">
                      {p.connected ? "Connected" : "Offline"}
                      {p.inMemoryOnly ? " · In-memory only" : ""}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <label className="flex items-center gap-1.5 text-[11px] text-ink-faint">
                      <span>Native add-on UI</span>
                      <Switch
                        on={p.nativeEnabled}
                        onChange={(checked: boolean) =>
                          void bridge.request({
                            kind: "setNative",
                            pairingId: p.pairingId,
                            enabled: checked,
                          })
                        }
                        label={`Native add-on UI for ${p.label}`}
                      />
                    </label>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        void firefoxBridge?.request({ kind: "forget", pairingId: p.pairingId })
                      }
                    >
                      Unpair
                    </Button>
                  </div>
                </div>
              ))
            ) : (
              <p className="text-ink-faint">No Firefox profiles paired yet.</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
