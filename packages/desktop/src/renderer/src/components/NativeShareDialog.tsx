import { useId, useState } from "react";
import {
  DEFAULT_SHARE_PROJECT_LAUNCH_POLICY,
  MAX_SHARE_LAUNCH_CONCURRENT,
  MAX_SHARE_LAUNCH_COST_USD,
  normalizeShareLaunchPolicy,
  type ShareLaunchWorkspaceMode,
  type ShareProjectLaunchPolicy,
} from "@omp-ui/core/share-people";
import {
  classifyShareOriginReachability,
  NATIVE_SHARE_DISPLAY_NAME_MAX,
  NATIVE_SHARE_TTL_CHOICES,
  parseGuestDisplayName,
  resolveShareOriginFromState,
  type NativeShareRole,
} from "@omp-ui/core/native-share";
import { useStore } from "../store";
import { nativeShareEligibility, nativeShareUnavailableReason } from "../lib/native-share-eligibility";
import { ManagedSharePanel } from "./ManagedSharePanel";
import { SharedDocsOwnerPanel } from "./SharedDocsOwnerPanel";
import { SharedArtifactsOwnerPanel } from "./SharedArtifactsOwnerPanel";
import { requestCanvasSwitcherOpen } from "./CanvasLauncher";
import { PairingQr } from "./PairingQr";
import { Button, Chip, ChoiceCapsule, CopyButton, Dot, Label, Modal } from "./ui";

type TtlLabel = (typeof NATIVE_SHARE_TTL_CHOICES)[number]["label"];

/**
 * Owner controls for multi-link experimental native sharing: create links with
 * label, role, use cap, and TTL; copy or show QR; selectively revoke a link
 * with or without kicking its guests; promote/demote or kick individual guests;
 * or stop all sharing on the tab.
 */
export type NativeShareDialogTarget =
  | { kind: "tab"; tabId: string }
  | { kind: "project"; projectCwd: string; instanceId: string | null };

export function NativeShareDialog(
  props: { tabId: string; target?: undefined } | { target: NativeShareDialogTarget; tabId?: undefined },
) {
  const target: NativeShareDialogTarget =
    props.target ?? { kind: "tab", tabId: props.tabId };
  const titleId = useId();
  const close = useStore((s) => s.closeNativeShareDialog);
  const closeShareLive = useStore((s) => s.closeShareLive);
  const closeBoth = (): void => {
    closeShareLive();
    close();
  };

  return (
    <Modal onClose={closeBoth} labelledBy={titleId} width="w-[38rem]" className="flex flex-col">
      <NativeSharePanel target={target} surface="modal" titleId={titleId} onClose={closeBoth} />
    </Modal>
  );
}

export function NativeSharePanel({
  target,
  surface,
  titleId,
  onClose,
  onJump,
}: {
  target: NativeShareDialogTarget;
  surface: "modal" | "card";
  titleId?: string;
  onClose?: () => void;
  /** Uncovers the transcript/settings when embedded in a floating session card popover or compact sheet. */
  onJump?: () => void;
}) {
  const isCard = surface === "card";
  const isProject = target.kind === "project";
  const tabId = target.kind === "tab" ? target.tabId : "";
  const openSettings = useStore((s) => s.openSettings);
  const dismissForAction = (): void => {
    onClose?.();
    onJump?.();
  };

  const remote = useStore((s) => s.remote);
  const managedShare = useStore((s) => s.managedShare);
  const alternateRemoteOrigin =
    managedShare.status === "reachable" && remote.status === "listening"
      ? (remote.publicOrigin?.trim() || remote.urls[0]?.replace(/\/+$/, "") || null)
      : null;
  const shareOrigin = resolveShareOriginFromState(remote);
  const reachability = shareOrigin ? classifyShareOriginReachability(shareOrigin) : null;

  const shareTab = useStore((s) =>
    target.kind === "tab"
      ? (s.nativeShares.find((row) => row.tabId === target.tabId) ?? null)
      : null,
  );
  const shareProject = useStore((s) =>
    target.kind === "project"
      ? (s.nativeProjectShares.find(
          (row) => row.projectCwd === target.projectCwd && row.instanceId === target.instanceId,
        ) ?? null)
      : null,
  );
  const links = isProject ? (shareProject?.links ?? []) : (shareTab?.links ?? []);
  const guests = isProject ? (shareProject?.guests ?? []) : (shareTab?.guests ?? []);
  const hasAny = links.length > 0 || guests.length > 0;

  const projectName = useStore((s) => {
    if (target.kind !== "project") return null;
    const inst =
      target.instanceId !== null
        ? s.state?.remoteInstances.find((r) => r.id === target.instanceId) ?? null
        : null;
    const group = (inst ? inst.projects : s.state?.projects ?? []).find(
      (g) => g.project.path === target.projectCwd,
    );
    return group?.project.name ?? shareProject?.projectName ?? target.projectCwd;
  });
  const remoteNickname = useStore((s) => {
    const instId =
      target.kind === "project"
        ? target.instanceId
        : (s.tabs.find((t) => t.tabId === target.tabId)?.instanceId ?? null);
    if (instId === null) return null;
    return s.state?.remoteInstances.find((r) => r.id === instId)?.nickname ?? null;
  });
  const isDormant = useStore((s) => {
    if (target.kind !== "tab") return false;
    const tab = s.tabs.find((t) => t.tabId === target.tabId);
    const inst =
      tab?.instanceId != null
        ? s.state?.remoteInstances.find((r) => r.id === tab.instanceId) ?? null
        : null;
    const record = (inst ? inst.projects : s.state?.projects ?? [])
      .flatMap((g) => g.sessions)
      .find((row) => row.tabId === target.tabId);
    return record?.live === "dormant";
  });
  const targetMeta = { projectName, remoteNickname, isDormant };

  const gateKind = useStore((s) => {
    if (target.kind === "tab") return nativeShareEligibility(s, target.tabId).kind;
    if (s.state?.nativeSharingEnabled !== true) return "flag-off" as const;
    if (s.remote.status !== "listening" && s.managedShare.status !== "reachable") return "remote-off" as const;
    return "ready" as const;
  });
  const enabled = useStore((s) => s.state?.nativeSharingEnabled === true);
  const createNativeShare = useStore((s) => s.createNativeShare);
  const createNativeProjectShare = useStore((s) => s.createNativeProjectShare);
  const revokeNativeShareLink = useStore((s) => s.revokeNativeShareLink);
  const setNativeShareGuestRole = useStore((s) => s.setNativeShareGuestRole);
  const stopNativeShare = useStore((s) => s.stopNativeShare);
  const stopNativeProjectShare = useStore((s) => s.stopNativeProjectShare);
  const kickNativeShareGuest = useStore((s) => s.kickNativeShareGuest);

  const [showCreate, setShowCreate] = useState(links.length === 0);
  const [guestName, setGuestName] = useState("");
  const [role, setRole] = useState<NativeShareRole>("viewer");
  const [formError, setFormError] = useState<string | null>(null);
  const [ttl, setTtl] = useState<TtlLabel>("4h");
  const [allowStartSession, setAllowStartSession] = useState(false);
  const [allowResumeSession, setAllowResumeSession] = useState(false);
  const [launchWorkspace, setLaunchWorkspace] = useState<ShareLaunchWorkspaceMode>("inherit");
  const [launchModel, setLaunchModel] = useState("");
  const [launchMaxCost, setLaunchMaxCost] = useState("");
  const [launchMaxConcurrent, setLaunchMaxConcurrent] = useState("");
  const [busy, setBusy] = useState(false);
  const [qrShareId, setQrShareId] = useState<string | null>(null);
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const [roleBusyGuestId, setRoleBusyGuestId] = useState<string | null>(null);

  const formOpen = showCreate || links.length === 0;

  const start = async (): Promise<void> => {
    const ttlEntry = NATIVE_SHARE_TTL_CHOICES.find((c) => c.label === ttl) ?? NATIVE_SHARE_TTL_CHOICES[1];
    const parsedName = parseGuestDisplayName(guestName);
    if (parsedName === null) {
      setFormError(`Enter an invitee name (1–${NATIVE_SHARE_DISPLAY_NAME_MAX} characters).`);
      return;
    }
    setFormError(null);
    setBusy(true);
    try {
      let launchPolicy: ShareProjectLaunchPolicy | undefined;
      if (target.kind === "project" && (allowStartSession || allowResumeSession)) {
        const trimmedModel = launchModel.trim();
        if (trimmedModel.length > 0 && !trimmedModel.includes("/")) {
          setFormError('Model selector must use "provider/id" format (or leave blank to inherit).');
          return;
        }
        const parsedCost = launchMaxCost.trim() ? Number.parseFloat(launchMaxCost.trim()) : null;
        if (
          parsedCost !== null &&
          (!Number.isFinite(parsedCost) || parsedCost <= 0 || parsedCost > MAX_SHARE_LAUNCH_COST_USD)
        ) {
          setFormError(`Spend cap must be between $0.01 and $${MAX_SHARE_LAUNCH_COST_USD}.`);
          return;
        }
        const parsedConcurrent = launchMaxConcurrent.trim()
          ? Number.parseInt(launchMaxConcurrent.trim(), 10)
          : null;
        if (
          parsedConcurrent !== null &&
          (!Number.isInteger(parsedConcurrent) ||
            parsedConcurrent < 1 ||
            parsedConcurrent > MAX_SHARE_LAUNCH_CONCURRENT)
        ) {
          setFormError(`Max concurrent sessions must be between 1 and ${MAX_SHARE_LAUNCH_CONCURRENT}.`);
          return;
        }
        launchPolicy = normalizeShareLaunchPolicy({
          model: trimmedModel || null,
          workspace: launchWorkspace,
          maxCostUsd: parsedCost,
          maxConcurrentSessions: parsedConcurrent,
        });
      }
      const created =
        target.kind === "project"
          ? await createNativeProjectShare(target.projectCwd, target.instanceId, role, ttlEntry.ms, {
              guestDisplayName: parsedName,
              maxUses: 1,
              ...(allowStartSession ? { allowStartSession: true } : {}),
              ...(allowResumeSession ? { allowResumeSession: true } : {}),
              ...(launchPolicy ? { launchPolicy } : {}),
            })
          : await createNativeShare(tabId, role, ttlEntry.ms, {
              guestDisplayName: parsedName,
              maxUses: 1,
            });
      if (created !== null) {
        setGuestName("");
        setAllowStartSession(false);
        setAllowResumeSession(false);
        setLaunchWorkspace(DEFAULT_SHARE_PROJECT_LAUNCH_POLICY.workspace);
        setLaunchModel("");
        setLaunchMaxCost("");
        setLaunchMaxConcurrent("");
        setShowCreate(false);
        setQrShareId(null);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleRevokeClick = (shareId: string): void => {
    const hasLinkGuests = guests.some((g) => g.shareId === shareId);
    if (!hasLinkGuests) {
      void revokeNativeShareLink(shareId, false);
      return;
    }
    setConfirmRevokeId(shareId);
  };

  const handleRoleChange = async (guestId: string, nextRole: NativeShareRole): Promise<void> => {
    setRoleBusyGuestId(guestId);
    try {
      await setNativeShareGuestRole(guestId, nextRole);
    } finally {
      setRoleBusyGuestId((cur) => (cur === guestId ? null : cur));
    }
  };

  const body = (
    <>
      {isCard && (
        <div className="space-y-1">
          {targetMeta.remoteNickname !== null && (
            <div className="flex flex-wrap items-center gap-1.5">
              <Chip tone="copper">Hosted on {targetMeta.remoteNickname}</Chip>
            </div>
          )}
          <p className="text-xs leading-relaxed text-ink-dim">
            Coworkers join in any browser over Remote access. Each link carries its own invite secret — treat it like a password.
            {targetMeta.remoteNickname !== null
              ? " Guest traffic is proxied through this computer."
              : ""}
          </p>
        </div>
      )}
        {targetMeta.isDormant && gateKind === "ready" && (
          <p role="status" className="rounded-md border border-line bg-raised px-3 py-2 text-xs text-ink-mid">
            This session is hibernated. Guests opening the link will wait until you resume it.
          </p>
        )}

        {gateKind === "ready" && shareOrigin !== null && reachability === "loopback" && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-copper-dim/50 bg-copper-wash px-3 py-2 text-xs text-ink-mid"
          >
            <span>
              Loopback-only link (<code className="font-mono text-ink">{shareOrigin}</code>) — only reachable on this computer. Set a Public share URL or bind to Local network in Settings → Remote access.
            </span>
            <Button
              size="xs"
              variant="ghost"
              onClick={() => {
                dismissForAction();
                openSettings("remote");
              }}
            >
              Open Remote access settings
            </Button>
          </div>
        )}

        {gateKind === "ready" && shareOrigin !== null && reachability === "lan" && (
          <div
            role="status"
            className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line bg-raised px-3 py-2 text-xs text-ink-mid"
          >
            <span className="break-words">
              Local network / VPN link (<code className="break-all font-mono text-ink">{shareOrigin}</code>) — coworkers outside your LAN or tailnet cannot open this. Configure a Public share URL in Settings → Remote access for off-network sharing.
            </span>
            <Button
              size="xs"
              variant="ghost"
              onClick={() => {
                dismissForAction();
                openSettings("remote");
              }}
            >
              Configure public URL
            </Button>
          </div>
        )}

        {gateKind === "ready" && shareOrigin !== null && reachability === "public-http" && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-copper-dim/50 bg-copper-wash px-3 py-2 text-xs text-ink-mid"
          >
            <span className="break-words">
              Unencrypted HTTP origin (<code className="break-all font-mono text-ink">{shareOrigin}</code>) — prefer HTTPS so invite cookies stay encrypted.
            </span>
            <Button
              size="xs"
              variant="ghost"
              onClick={() => {
                dismissForAction();
                openSettings("remote");
              }}
            >
              Remote access settings
            </Button>
          </div>
        )}

        {gateKind === "ready" && shareOrigin !== null && reachability === "public-https" && (
          <p className="break-all text-xs text-ink-faint">
            Sharing via <code className="font-mono text-ink-mid">{shareOrigin}</code>
          </p>
        )}

        {gateKind !== "ready" ? (
          <>
            <p role="alert" className="rounded-md border border-line bg-raised px-3 py-2 text-xs text-ink-mid">
              {gateKind === "flag-off"
                ? "Native session sharing is off. Turn it on in Settings → Experimental."
                : gateKind === "remote-off"
                  ? managedShare.status === "connecting"
                    ? isCard
                      ? "Public HTTPS is still connecting. You can keep working while it connects and create links once it is reachable."
                      : "Public HTTPS is still connecting. You can close this dialog and create links once it is reachable."
                    : "Remote access is off. Enable Managed public HTTPS below or turn on Remote access in Settings so coworkers can reach this host."
                  : nativeShareUnavailableReason({ kind: gateKind })}
            </p>
            {gateKind === "remote-off" && <ManagedSharePanel compact />}
          </>
        ) : (
          <>
            <ManagedSharePanel compact defaultCollapsed />
            {links.length > 0 && (
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <Label>Active links ({links.length})</Label>
                  {!formOpen && (
                    <Button size="xs" variant="ghost" onClick={() => setShowCreate(true)}>
                      + New link
                    </Button>
                  )}
                </div>
                <ul className="flex flex-col gap-2">
                  {links.map((link) => {
                    const fallbackLabel = link.role === "viewer" ? "View-only link" : "Collaborate link";
                    const usesText =
                      link.maxUses !== null
                        ? `${link.usesCount} / ${link.maxUses} uses`
                        : `${link.usesCount} uses`;
                    const confirming = confirmRevokeId === link.shareId;
                    const altCopyButton =
                      link.url !== null && alternateRemoteOrigin
                        ? (() => {
                            try {
                              const parsed = new URL(link.url);
                              if (parsed.origin === alternateRemoteOrigin) return null;
                              const altUrl = `${alternateRemoteOrigin}${parsed.pathname}${parsed.search}${parsed.hash}`;
                              return (
                                <CopyButton
                                  text={altUrl}
                                  label={remote.publicOrigin ? "Copy configured URL" : "Copy local link"}
                                />
                              );
                            } catch {
                              return null;
                            }
                          })()
                        : null;
                    return (
                      <li
                        key={link.shareId}
                        className="flex flex-col gap-2 rounded-md border border-line bg-raised p-2.5 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-1.5">
                          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                            <span className="truncate font-medium text-ink">
                              {link.guestDisplayName || link.label || fallbackLabel}
                            </span>
                            <Chip tone={link.role === "participant" ? "signal" : "copper"}>
                              {link.role === "participant" ? "Collaborate" : "View-only"}
                            </Chip>
                            {link.maxUses === 1 && <Chip tone="neutral">1-time</Chip>}
                            {link.allowStartSession && <Chip tone="neutral">Start</Chip>}
                            {link.allowResumeSession && <Chip tone="neutral">Resume</Chip>}
                          </div>
                          <span className="text-ink-faint">
                            {usesText} · expires {new Date(link.expiresAtMs).toLocaleString()}
                          </span>
                        </div>

                        {link.url !== null ? (
                          <div className={isCard ? "flex flex-col gap-1.5" : "flex items-center gap-1.5"}>
                            <input
                              readOnly
                              aria-label="Share link"
                              value={link.url}
                              className={
                                isCard
                                  ? "w-full min-w-0 rounded border border-line bg-surface px-2 py-1 font-mono text-xs text-ink"
                                  : "min-w-0 flex-1 rounded border border-line bg-surface px-2 py-1 font-mono text-xs text-ink"
                              }
                              onFocus={(e) => e.currentTarget.select()}
                            />
                            <div className="flex flex-wrap items-center gap-1.5">
                              <CopyButton text={link.url} label="Copy link" />
                              {altCopyButton}
                              <Button
                                size="xs"
                                variant="ghost"
                                onClick={() =>
                                  setQrShareId((cur) => (cur === link.shareId ? null : link.shareId))
                                }
                              >
                                {qrShareId === link.shareId ? "Hide QR" : "QR"}
                              </Button>
                              {!confirming && (
                                <Button
                                  size="xs"
                                  variant="ghost"
                                  tone="rose"
                                  onClick={() => handleRevokeClick(link.shareId)}
                                >
                                  Revoke
                                </Button>
                              )}
                            </div>
                          </div>
                        ) : (
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-ink-faint">
                              Secret hidden after restart — create a new link to share again.
                            </span>
                            {!confirming && (
                              <Button
                                size="xs"
                                variant="ghost"
                                tone="rose"
                                onClick={() => handleRevokeClick(link.shareId)}
                              >
                                Revoke
                              </Button>
                            )}
                          </div>
                        )}

                        {confirming && (
                          <div className="flex flex-wrap items-center justify-end gap-1.5 border-t border-line pt-2">
                            <span className="mr-auto text-ink-mid">Guests joined via this link:</span>
                            <Button
                              size="xs"
                              variant="ghost"
                              onClick={() => {
                                setConfirmRevokeId(null);
                                void revokeNativeShareLink(link.shareId, false);
                              }}
                            >
                              Revoke link only
                            </Button>
                            <Button
                              size="xs"
                              tone="rose"
                              onClick={() => {
                                setConfirmRevokeId(null);
                                void revokeNativeShareLink(link.shareId, true);
                              }}
                            >
                              Revoke &amp; kick guests
                            </Button>
                            <Button size="xs" variant="ghost" onClick={() => setConfirmRevokeId(null)}>
                              Cancel
                            </Button>
                          </div>
                        )}

                        {qrShareId === link.shareId && link.url !== null && (
                          <PairingQr
                            url={link.url}
                            title={link.label || fallbackLabel}
                            caption="Scan to join this shared session in a mobile browser."
                          />
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}

            {formOpen && (
              <div className="flex flex-col gap-3 rounded-md border border-line bg-raised/50 p-3">
                <div className="flex items-center justify-between">
                  <Label>{links.length > 0 ? "Create new link" : "New share link"}</Label>
                  {links.length > 0 && (
                    <Button size="xs" variant="ghost" onClick={() => setShowCreate(false)}>
                      Hide
                    </Button>
                  )}
                </div>

                <div className="flex flex-col gap-1">
                  <Label>Invitee name</Label>
                  <input
                    type="text"
                    aria-label="Invitee name"
                    required
                    maxLength={NATIVE_SHARE_DISPLAY_NAME_MAX}
                    value={guestName}
                    onChange={(e) => {
                      setGuestName(e.target.value);
                      setFormError(null);
                    }}
                    placeholder="Alex"
                    className="rounded border border-line bg-surface px-2.5 py-1.5 text-xs text-ink placeholder:text-ink-faint outline-none focus:border-line-strong"
                  />
                </div>

                <div className="flex flex-col gap-1">
                  <Label>Access</Label>
                  <ChoiceCapsule
                    label="Guest access"
                    value={role}
                    className="max-w-full flex-wrap"
                    options={[
                      { value: "viewer", label: "View-only" },
                      {
                        value: "participant",
                        label: isCard ? "Collaborate" : "Collaborate (owner-approved Build)",
                      },
                    ]}
                    onChange={setRole}
                  />
                  <p className="text-xs text-ink-faint">
                    {role === "participant"
                      ? "Pins approval mode to write: mutating and shell tool actions raise an Approval card only you can answer. Guests can prompt, steer, and abort."
                      : "Guests watch the transcript and browser pane; they cannot send prompts."}
                  </p>
                </div>

                {target.kind === "project" && (
                  <div className="flex flex-col gap-2 rounded border border-line bg-surface/60 p-2.5">
                    <Label>Session lifecycle (off by default)</Label>
                    <div className="flex flex-wrap gap-4 text-xs text-ink">
                      <label className="flex items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={allowStartSession}
                          onChange={(e) => setAllowStartSession(e.target.checked)}
                        />
                        Allow starting sessions
                      </label>
                      <label className="flex items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={allowResumeSession}
                          onChange={(e) => setAllowResumeSession(e.target.checked)}
                        />
                        Allow resuming hibernated sessions
                      </label>
                    </div>
                    {(allowStartSession || allowResumeSession) && (
                      <div className="grid grid-cols-2 gap-2 pt-1 text-xs">
                        <label className="flex flex-col gap-0.5 text-ink-mid">
                          <span>Workspace</span>
                          <select
                            aria-label="Launch workspace policy"
                            value={launchWorkspace}
                            onChange={(e) =>
                              setLaunchWorkspace(e.target.value as ShareLaunchWorkspaceMode)
                            }
                            className="rounded border border-line bg-surface px-2 py-1 text-xs text-ink outline-none focus:border-line-strong"
                          >
                            <option value="inherit">Inherit project policy</option>
                            <option value="worktree">Isolated worktree</option>
                            <option value="checkout">Project checkout</option>
                          </select>
                        </label>
                        <label className="flex flex-col gap-0.5 text-ink-mid">
                          <span>Model (optional)</span>
                          <input
                            type="text"
                            aria-label="Launch model selector"
                            placeholder="Inherit project default"
                            value={launchModel}
                            onChange={(e) => setLaunchModel(e.target.value)}
                            className="rounded border border-line bg-surface px-2 py-1 text-xs text-ink placeholder:text-ink-faint outline-none focus:border-line-strong"
                          />
                        </label>
                        <label className="flex flex-col gap-0.5 text-ink-mid">
                          <span>Spend cap ($)</span>
                          <input
                            type="number"
                            aria-label="Launch spend cap"
                            min={0.01}
                            max={1000}
                            step="0.5"
                            placeholder="Inherit"
                            value={launchMaxCost}
                            onChange={(e) => setLaunchMaxCost(e.target.value)}
                            className="rounded border border-line bg-surface px-2 py-1 text-xs text-ink placeholder:text-ink-faint outline-none focus:border-line-strong"
                          />
                        </label>
                        <label className="flex flex-col gap-0.5 text-ink-mid">
                          <span>Max concurrent</span>
                          <input
                            type="number"
                            aria-label="Launch max concurrent sessions"
                            min={1}
                            max={32}
                            placeholder="Default (4)"
                            value={launchMaxConcurrent}
                            onChange={(e) => setLaunchMaxConcurrent(e.target.value)}
                            className="rounded border border-line bg-surface px-2 py-1 text-xs text-ink placeholder:text-ink-faint outline-none focus:border-line-strong"
                          />
                        </label>
                      </div>
                    )}
                    <p className="text-[11px] text-ink-faint">
                      Write and shell tool approvals always remain with you on the host.
                    </p>
                  </div>
                )}

                <div className="flex flex-col gap-1">
                  <Label>Link expiry</Label>
                  <ChoiceCapsule
                    label="Link expiry"
                    value={ttl}
                    className="max-w-full flex-wrap"
                    options={NATIVE_SHARE_TTL_CHOICES.map((c) => ({
                      value: c.label,
                      label: c.label,
                    }))}
                    onChange={setTtl}
                  />
                </div>

                {formError && (
                  <p role="alert" className="text-xs text-rose">{formError}</p>
                )}

                <div
                  className={
                    isCard
                      ? "flex flex-col gap-2"
                      : "flex items-center justify-between gap-2"
                  }
                >
                  <p className="text-xs text-ink-faint">
                    Each link is single-use and locked to this invitee&apos;s name.
                  </p>
                  <Button
                    disabled={busy || guestName.trim().length === 0}
                    variant="solid"
                    className={isCard ? "self-end" : undefined}
                    onClick={() => void start()}
                  >
                    {busy ? "Creating…" : "Create share link"}
                  </Button>
                </div>
              </div>
            )}

            <div className="flex flex-col gap-1.5">
              <Label>People with access ({guests.length})</Label>
              {guests.length === 0 ? (
                <p className="text-xs text-ink-faint">No guests have joined yet.</p>
              ) : (
                <ul className="flex flex-col gap-1.5">
                  {guests.map((guest) => (
                    <li
                      key={guest.guestId}
                      className="flex flex-wrap items-center justify-between gap-2 rounded border border-line bg-raised px-2.5 py-1.5 text-xs"
                    >
                      <span className="flex min-w-0 items-center gap-1.5 truncate text-ink">
                        <Dot tone={guest.connected ? "signal" : "neutral"} />
                        <span className="truncate font-medium">{guest.displayName}</span>
                        <span className="text-ink-faint">
                          {guest.connected ? "live" : "offline"}
                        </span>
                      </span>
                      <div className="flex items-center gap-1.5">
                        <ChoiceCapsule
                          label={`Role for ${guest.displayName}`}
                          value={guest.role}
                          disabled={roleBusyGuestId === guest.guestId}
                          options={[
                            { value: "viewer", label: "View-only" },
                            { value: "participant", label: "Collaborate" },
                          ]}
                          onChange={(next) => void handleRoleChange(guest.guestId, next)}
                        />
                        <Button
                          size="xs"
                          variant="ghost"
                          tone="rose"
                          onClick={() => void kickNativeShareGuest(guest.guestId)}
                        >
                          Kick
                        </Button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {!isProject && (
              <>
                <SharedDocsOwnerPanel tabId={tabId} guests={guests} />
                <SharedArtifactsOwnerPanel tabId={tabId} guests={guests} />
                <div className="flex items-center justify-between rounded border border-line bg-raised px-3 py-2 text-xs">
                  <span className="text-ink-mid">Create, rename, or share canvases from the session header.</span>
                  <Button
                    size="xs"
                    variant="solid"
                    onClick={() => {
                      dismissForAction();
                      requestCanvasSwitcherOpen(tabId);
                    }}
                  >
                    Open canvases
                  </Button>
                </div>
              </>
            )}

          </>
        )}
    </>
  );

  if (isCard) {
    return (
      <div className="space-y-3 p-3">
        {body}
        {gateKind !== "ready" && gateKind !== "ineligible" && (
          <div className="flex justify-end pt-1">
            <Button
              size="sm"
              variant={enabled ? "outline" : "solid"}
              onClick={() => {
                dismissForAction();
                if (enabled) openSettings("remote");
                else openSettings("experimental");
              }}
            >
              {!enabled ? "Open Experimental settings" : "Open Remote access settings"}
            </Button>
          </div>
        )}
        {gateKind === "ready" && hasAny && (
          <div className="flex justify-end border-t border-line-soft pt-3">
            <Button
              size="sm"
              variant="outline"
              tone="rose"
              onClick={() => void stopNativeShare(tabId)}
            >
              Stop all sharing
            </Button>
          </div>
        )}
      </div>
    );
  }

  return (
    <>
      <header className="shrink-0 border-b border-line px-5 pb-4 pt-5">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id={titleId} className="font-display text-xl font-semibold tracking-tight text-ink">
            {isProject
              ? `Multiplayer — ${targetMeta.projectName ?? "project"}`
              : "Multiplayer"}
          </h2>
          {targetMeta.remoteNickname !== null && (
            <Chip tone="copper">Hosted on {targetMeta.remoteNickname}</Chip>
          )}
        </div>
        <p className="mt-1 text-xs leading-relaxed text-ink-dim">
          {isProject
            ? "Coworkers can browse host-started native sessions in this project. Private sessions, Chats, and host settings are never shared."
            : "Coworkers join in any browser over Remote access. Each link carries its own invite secret — treat it like a password."}
          {targetMeta.remoteNickname !== null
            ? " Guest traffic is proxied through this computer."
            : ""}
        </p>
      </header>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">{body}</div>

      <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-line px-5 py-3">
        {gateKind !== "ready" ? (
          <>
            <Button variant="ghost" onClick={onClose}>Close</Button>
            {gateKind !== "ineligible" && (
              <Button
                variant={enabled ? "outline" : "solid"}
                onClick={() => {
                  dismissForAction();
                  if (enabled) openSettings("remote");
                  else openSettings("experimental");
                }}
              >
                {!enabled ? "Open Experimental settings" : "Open Remote access settings"}
              </Button>
            )}
          </>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose}>Done</Button>
            {hasAny && (
              <Button
                variant="outline"
                tone="rose"
                onClick={() =>
                  void (target.kind === "project"
                    ? stopNativeProjectShare(target.projectCwd, target.instanceId)
                    : stopNativeShare(tabId))
                }
              >
                Stop all sharing
              </Button>
            )}
          </>
        )}
      </footer>
    </>
  );
}
