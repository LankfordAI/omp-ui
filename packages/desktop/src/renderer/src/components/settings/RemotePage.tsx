import { useEffect, useRef, useState } from "react";
import { parsePublicShareOrigin } from "@omp-ui/core/native-share";
import type { TailscaleServeInfo } from "@omp-ui/core/fleet-discovery";
import type { RemoteState, RemoteTlsMode } from "@omp-ui/core/types";
import { backend } from "../../backend";
import { cn } from "../../lib/cn";
import { useStore } from "../../store";
import { ManagedSharePanel } from "../ManagedSharePanel";
import {
  Button,
  ChoiceCapsule,
  CopyButton,
  Dot,
  Label,
  Panel,
  Switch,
} from "../ui";
import { CommitField, FIELD, Row } from "./rows";
import { PairingQr } from "../PairingQr";
import { McpEndpointSection } from "./McpEndpointSection";

function remoteStatusLine(r: RemoteState): string {
  switch (r.status) {
    case "starting":
      return "Starting…";
    case "listening":
      return `Listening on ${r.port}`;
    case "error":
      return r.error ?? "The server could not start";
    default:
      return "Stopped";
  }
}

/**
 * The link the omp-ui Android app pairs from: the HTTPS address plus the certificate pin. The
 * token rides along only without a password; with one the app asks for the password instead.
 * Null for a non-HTTPS address, which the app cannot pin.
 */
function androidPairingLink(url: string, fingerprint: string, hasPassword: boolean): string | null {
  const link = new URL(url);
  if (link.protocol !== "https:") return null;
  if (hasPassword) {
    link.pathname = "/";
    link.search = "";
    link.hash = "";
  }
  link.searchParams.set("fp", fingerprint);
  return link.href;
}

function urlOriginLabel(raw: string): string {
  try {
    return new URL(raw).origin;
  } catch {
    return raw;
  }
}

export function pairingQrUrl(
  url: string,
  fingerprint: string | null,
  hasPassword: boolean,
): string {
  if (fingerprint !== null) {
    try {
      const pinned = androidPairingLink(url, fingerprint, hasPassword);
      if (pinned !== null) return pinned;
    } catch {
      // Fall through to raw URL if unparseable.
    }
  }
  return url;
}

function remoteStatusTone(
  status: RemoteState["status"],
): "signal" | "copper" | "rose" | "neutral" {
  if (status === "listening") return "signal";
  if (status === "starting") return "copper";
  if (status === "error") return "rose";
  return "neutral";
}

/**
 * The remote sign-in password row. Mirrors ProviderRow: self-managed editing/draft state, the
 * input never pre-filled (only a hash exists server-side, nothing to reveal), Enter saves,
 * Escape cancels without closing the modal.
 */
function PasswordRow() {
  const hasPassword = useStore((s) => s.remote.hasPassword);
  const setRemotePassword = useStore((s) => s.setRemotePassword);
  const clearRemotePassword = useStore((s) => s.clearRemotePassword);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (editing) input.current?.focus();
  }, [editing]);

  const save = (): void => {
    const value = draft.trim();
    if (value === "") return;
    setDraft("");
    setEditing(false);
    void setRemotePassword(value); // policy rejections surface as error notices
  };

  const cancel = (): void => {
    setDraft("");
    setEditing(false);
  };

  return (
    <div className="py-2.5">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-ink">Password</p>
          <p className="mt-0.5 text-sm leading-relaxed text-ink-faint">
            Primary sign-in for remote devices. Stored as a salted hash — it cannot be revealed, only changed or cleared.
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {!editing && !hasPassword && (
            <Button size="xs" onClick={() => setEditing(true)}>
              Set password
            </Button>
          )}
          {!editing && hasPassword && (
            <>
              <span className="text-xs text-ink-mid">Password set</span>
              <Button size="xs" variant="ghost" onClick={() => setEditing(true)}>
                Change
              </Button>
              <Button size="xs" onClick={() => void clearRemotePassword()}>
                Clear
              </Button>
            </>
          )}
        </div>
      </div>
      {editing && (
        <div className="mt-2 flex items-center gap-1.5">
          <input
            ref={input}
            type="password"
            value={draft}
            aria-label="Remote access password"
            placeholder="At least 8 characters"
            spellCheck={false}
            autoComplete="new-password"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                save();
              } else if (e.key === "Escape") {
                // Stopped so Escape cancels the row, not the whole modal.
                e.preventDefault();
                e.stopPropagation();
                cancel();
              }
            }}
            className={cn(FIELD, "flex-1")}
          />
          <Button size="xs" disabled={draft.trim() === ""} onClick={save}>
            Save
          </Button>
          <Button size="xs" variant="ghost" onClick={cancel}>
            Cancel
          </Button>
        </div>
      )}
    </div>
  );
}

export function RemotePage() {
  const remote = useStore((s) => s.remote);
  const setRemoteEnabled = useStore((s) => s.setRemoteEnabled);
  const setRemoteBind = useStore((s) => s.setRemoteBind);
  const setRemotePort = useStore((s) => s.setRemotePort);
  const setRemoteTlsMode = useStore((s) => s.setRemoteTlsMode);
  const setRemoteAdvertiseLan = useStore((s) => s.setRemoteAdvertiseLan);
  const setRemotePublicOrigin = useStore((s) => s.setRemotePublicOrigin);
  const regenerateRemoteToken = useStore((s) => s.regenerateRemoteToken);
  const [revealed, setRevealed] = useState(false);
  const [tailscaleInfo, setTailscaleInfo] = useState<TailscaleServeInfo | null>(null);
  const [publicOriginDraft, setPublicOriginDraft] = useState(remote.publicOrigin ?? "");
  const [publicOriginError, setPublicOriginError] = useState<string | null>(null);
  const [publicOriginSaving, setPublicOriginSaving] = useState(false);

  useEffect(() => {
    setPublicOriginDraft(remote.publicOrigin ?? "");
    setPublicOriginError(null);
  }, [remote.publicOrigin]);

  const commitPublicOrigin = async (raw: string): Promise<void> => {
    const parsed = parsePublicShareOrigin(raw);
    if (parsed === "invalid") {
      setPublicOriginError("Enter a bare http:// or https:// origin (no path, query, or fragment).");
      return;
    }
    setPublicOriginError(null);
    setPublicOriginSaving(true);
    try {
      await setRemotePublicOrigin(parsed ?? "");
    } catch (err) {
      setPublicOriginError(err instanceof Error ? err.message : "Could not save Public share URL.");
    } finally {
      setPublicOriginSaving(false);
    }
  };

  const primaryUrl = remote.urls[0] ?? null;
  const tlsMode: RemoteTlsMode = remote.tlsMode ?? "off";
  const isPlainHttp = remote.tlsMode === "off" || remote.tlsMode === undefined;
  const tlsFingerprint = remote.tlsFingerprint ?? null;
  const androidLink = (url: string): string | null =>
    remote.status === "listening" && tlsFingerprint !== null
      ? androidPairingLink(url, tlsFingerprint, remote.hasPassword)
      : null;
  const primaryAndroidLink = primaryUrl !== null ? androidLink(primaryUrl) : null;
  const [selectedQrOrigin, setSelectedQrOrigin] = useState<string | null>(null);
  const selectedQrBaseUrl =
    (selectedQrOrigin !== null
      ? remote.urls.find((u) => urlOriginLabel(u) === selectedQrOrigin)
      : undefined) ??
    remote.urls[0] ??
    null;
  const selectedQrOriginValue =
    selectedQrBaseUrl !== null ? urlOriginLabel(selectedQrBaseUrl) : "";
  const qrUrl =
    selectedQrBaseUrl !== null
      ? pairingQrUrl(selectedQrBaseUrl, tlsFingerprint, remote.hasPassword)
      : null;

  useEffect(() => {
    let active = true;
    const fn = backend.remoteTailscaleInfo;
    if (typeof fn !== "function") return;
    void fn().then(
      (info) => {
        if (active) setTailscaleInfo(info ?? null);
      },
      () => {
        if (active) setTailscaleInfo(null);
      },
    );
    return () => {
      active = false;
    };
  }, []);
  return (
    <div className="space-y-3 px-4 py-3">
      <Panel className="px-4 py-3">
        <div className="flex items-center gap-2">
          <Dot
            tone={remoteStatusTone(remote.status)}
            pulse={remote.status === "starting"}
          />
          <p className="text-sm font-medium text-ink">
            {remoteStatusLine(remote)}
          </p>
        </div>
        {remote.webBundleMissing && (
          <p className="mt-1.5 text-sm leading-relaxed text-copper">
            {"the browser bundle was missing at server startup — if it is still missing, run "}
            <span className="font-mono">npm run build:web</span>
          </p>
        )}
      </Panel>

      <div className="divide-y divide-line-soft">
        <Row
          title="Enable remote access"
          hint="Off by default. A connected client can do everything you can, including editing files and running commands."
        >
          <Switch
            on={remote.enabled}
            onChange={(next) => void setRemoteEnabled(next)}
            label="Enable remote access"
          />
        </Row>
        <div>
          <Row
            title="Bind address"
            hint="Which interface the server listens on."
          >
            <ChoiceCapsule
              label="Bind address"
              value={remote.bind}
              options={[
                { value: "localhost", label: "localhost" },
                { value: "lan", label: "Local network" },
              ] as const}
              onChange={(value) => void setRemoteBind(value)}
              optionClassName="tab-label px-2"
            />
          </Row>
          {remote.bind === "lan" && isPlainHttp && (
            <p className="pb-2.5 text-sm leading-relaxed text-rose">
              Anyone on this network with your password or a token link can drive your agent. Plain HTTP, so the connection is not encrypted.
            </p>
          )}
          {remote.bind === "lan" && !isPlainHttp && (
            <p className="pb-2.5 text-sm leading-relaxed text-ink-faint">
              Anyone on this network with your password or a token link can drive your agent. Peers verify this computer&apos;s certificate fingerprint automatically via pairing links.
            </p>
          )}
        </div>
        <Row
          title="Transport security (TLS)"
          hint="Encrypts remote traffic. Self-signed certificates are verified by fingerprint through pairing links."
        >
          <ChoiceCapsule
            label="Transport security (TLS)"
            value={tlsMode}
            options={[
              { value: "off", label: "Off (HTTP)" },
              { value: "self-signed", label: "Self-signed (HTTPS)" },
              { value: "custom", label: "Custom cert" },
            ] as const}
            onChange={(value) => void setRemoteTlsMode(value)}
            optionClassName="tab-label px-2"
          />
        </Row>
        {tlsFingerprint !== null && (
          <Row
            title="TLS fingerprint"
            hint="SPKI SHA-256 certificate pin embedded in pairing links."
          >
            <div className="flex items-center gap-1.5">
              <span
                data-selectable
                className="max-w-56 truncate font-mono text-xs text-ink-mid"
                title={tlsFingerprint}
              >
                {tlsFingerprint}
              </span>
              <CopyButton text={tlsFingerprint} />
            </div>
          </Row>
        )}
        {remote.bind === "lan" && (
          <Row
            title="Advertise on local network (mDNS)"
            hint="Lets nearby omp-ui apps discover this host on your LAN without sharing secrets."
          >
            <Switch
              on={remote.advertiseLan === true}
              onChange={(next) => void setRemoteAdvertiseLan(next)}
              label="Advertise on local network (mDNS)"
            />
          </Row>
        )}
        {tailscaleInfo !== null && (
          <Row
            title="Tailscale HTTPS"
            hint={`Expose this server over trusted HTTPS at ${tailscaleInfo.dnsName} for browsers and Android:`}
            stacked
          >
            <div className="flex items-center gap-1.5">
              <span
                data-selectable
                className="min-w-0 flex-1 truncate font-mono text-xs text-ink-mid"
                title={tailscaleInfo.serveCommand}
              >
                {tailscaleInfo.serveCommand}
              </span>
              <CopyButton text={tailscaleInfo.serveCommand} />
            </div>
          </Row>
        )}
        <Row
          title="Public share URL"
          hint="Optional HTTPS base URL (Tailscale Funnel, Cloudflare Tunnel, or reverse proxy) used for Multiplayer invite links. Updating this does not restart Remote access."
          stacked
        >
          <div className="flex flex-col gap-1.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <input
                type="url"
                aria-label="Public share URL"
                placeholder="https://omp.example.com"
                value={publicOriginDraft}
                disabled={publicOriginSaving}
                onChange={(e) => {
                  setPublicOriginDraft(e.target.value);
                  if (publicOriginError !== null) setPublicOriginError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void commitPublicOrigin(publicOriginDraft);
                  }
                }}
                className="min-w-0 flex-1 rounded border border-line bg-surface px-2 py-1 font-mono text-xs text-ink placeholder:text-ink-faint"
              />
              <Button
                size="xs"
                variant="solid"
                disabled={publicOriginSaving || publicOriginDraft.trim() === (remote.publicOrigin ?? "")}
                onClick={() => void commitPublicOrigin(publicOriginDraft)}
              >
                Save
              </Button>
              {(remote.publicOrigin ?? "") !== "" && (
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={publicOriginSaving}
                  onClick={() => void commitPublicOrigin("")}
                >
                  Clear
                </Button>
              )}
              {tailscaleInfo !== null && (
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={publicOriginSaving}
                  onClick={() => {
                    const tsUrl = `https://${tailscaleInfo.dnsName}`;
                    setPublicOriginDraft(tsUrl);
                    void commitPublicOrigin(tsUrl);
                  }}
                >
                  Use Tailscale URL
                </Button>
              )}
            </div>
            {publicOriginError !== null && (
              <p role="alert" className="text-xs text-rose">{publicOriginError}</p>
            )}
          </div>
        </Row>
        <Row
          title="Managed public HTTPS"
          hint="Optional guest-only public HTTPS connectivity for Native Multiplayer. Leaves Remote access and Public share URL untouched."
          stacked
        >
          <ManagedSharePanel />
        </Row>
        <Row title="Port" hint="A whole number between 1024 and 65535.">
          <CommitField
            current={String(remote.port)}
            kind="number"
            label="Remote access port"
            disabled={false}
            className="w-24"
            onCommit={(raw) => void setRemotePort(Number(raw))}
          />
        </Row>
        <PasswordRow />
        {remote.bind === "lan" && remote.status === "listening" && isPlainHttp && (
          <p className="text-sm leading-relaxed text-rose">
            Pairing URLs cross the LAN in plain HTTP. Anyone on the same network can read them. Prefer localhost and a password.
          </p>
        )}
        <Row
          title="Access token (fallback)"
          hint="Still works while a password is set. Regenerating disconnects every client using it."
        >
          <div className="flex items-center gap-1.5">
            <span
              data-selectable
              className="max-w-48 truncate font-mono text-xs text-ink-mid"
              title={revealed ? remote.token : undefined}
            >
              {revealed ? remote.token : "••••••••••••"}
            </span>
            <Button
              size="xs"
              variant="ghost"
              onClick={() => setRevealed((v) => !v)}
            >
              {revealed ? "Hide" : "Reveal"}
            </Button>
            <CopyButton text={remote.token} />
            <Button size="xs" onClick={() => void regenerateRemoteToken()}>
              Regenerate
            </Button>
          </div>
        </Row>
        <Row
          title="Connection URL"
          hint={
            remote.hasPassword
              ? "Open this on the other device, then sign in with your password."
              : "Open this on the other device — the token rides along."
          }
        >
          <div className="flex items-center gap-1.5">
            <span
              data-selectable
              className="max-w-64 truncate font-mono text-xs text-ink-mid"
              title={primaryUrl ?? undefined}
            >
              {primaryUrl ?? "—"}
            </span>
            {primaryUrl !== null && <CopyButton text={primaryUrl} />}
          </div>
        </Row>
        {primaryAndroidLink !== null && (
          <Row
            title="Android pairing link"
            hint={
              remote.hasPassword
                ? "Paste this into the omp-ui Android app, not Chrome. It carries the certificate pin; the app asks for your password."
                : "Paste this into the omp-ui Android app, not Chrome. It carries the certificate pin and the token."
            }
          >
            <div className="flex items-center gap-1.5">
              <span
                data-selectable
                className="max-w-64 truncate font-mono text-xs text-ink-mid"
                title={primaryAndroidLink}
              >
                {primaryAndroidLink}
              </span>
              <CopyButton text={primaryAndroidLink} />
            </div>
          </Row>
        )}
        {remote.hasPassword && (
          <Row
            title="Token link (fallback)"
            hint="Full-access URL with the embedded token, for devices where typing a password is impractical."
          >
            <div className="flex items-center gap-1.5">
              <span
                data-selectable
                className="max-w-64 truncate font-mono text-xs text-ink-mid"
                title={remote.tokenUrls[0] ?? undefined}
              >
                {remote.tokenUrls[0] ?? "—"}
              </span>
              {remote.tokenUrls[0] !== undefined && (
                <CopyButton text={remote.tokenUrls[0]} />
              )}
            </div>
          </Row>
        )}
      </div>

      {remote.urls.length > 1 && (
        <div className="space-y-0.5">
          <Label>Also reachable at</Label>
          {remote.urls.slice(1).map((url) => {
            const link = androidLink(url);
            return (
              <div key={url} className="flex items-center gap-1.5">
                <p
                  data-selectable
                  className="min-w-0 flex-1 truncate font-mono text-xs text-ink-faint"
                >
                  {url}
                </p>
                {link !== null && (
                  <CopyButton text={link} label="Copy Android link" />
                )}
              </div>
            );
          })}
        </div>
      )}

      {remote.status === "listening" && qrUrl !== null && (
        <div className="space-y-2">
          {remote.urls.length > 1 && (
            <div className="flex items-center gap-2">
              <label htmlFor="remote-qr-address-select" className="shrink-0 text-xs text-ink-faint">
                QR address
              </label>
              <select
                id="remote-qr-address-select"
                aria-label="Pairing QR address"
                value={selectedQrOriginValue}
                onChange={(e) => setSelectedQrOrigin(e.target.value)}
                className={cn(FIELD, "min-w-0 flex-1 font-mono")}
              >
                {remote.urls.map((u) => {
                  const origin = urlOriginLabel(u);
                  return (
                    <option key={u} value={origin}>
                      {origin}
                    </option>
                  );
                })}
              </select>
            </div>
          )}
          <PairingQr
            url={qrUrl}
            title="Scan to pair"
            caption={
              tlsFingerprint !== null
                ? remote.hasPassword
                  ? "Scan in the omp-ui Android app; it verifies the certificate pin and asks for your password."
                  : "Scan in the omp-ui Android app; carries the certificate pin and access token."
                : remote.hasPassword
                  ? "Scan in the omp-ui Android app or phone browser; it will ask for your password."
                  : "Scan in the omp-ui Android app or phone browser with the token already attached."
            }
          />
        </div>
      )}

      <McpEndpointSection />
    </div>
  );
}

export function RemoteFooter() {
  // Load-bearing honesty: installability and offline are secure-context-only, so a plain
  // http://<lan-ip> origin cannot have them no matter what the manifest says. The origin
  // token stays a JSX literal: catalog values may not contain angle brackets (i18n.test.ts
  // "keeps every catalog value plain text"), same as the .env / config.yml tokens in the
  // other Settings footers.
  return (
    <p>
      {"Over localhost the app is a full browser app. Over your local network it works as a responsive web app, but browsers reserve installability and offline support for secure origins — plain "}
      <span className="font-mono">http://&lt;lan-ip&gt;</span>
      {" is not one, so there is no install prompt until you front this with your own HTTPS (a TLS terminator, or Tailscale serve)."}
      {" Changing anything here restarts only the server; sessions keep running."}
    </p>
  );
}
