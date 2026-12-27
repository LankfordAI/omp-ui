import { useId, useState } from "react";
import {
  NATIVE_SHARE_LABEL_MAX,
  NATIVE_SHARE_MAX_USES_LIMIT,
  NATIVE_SHARE_TTL_CHOICES,
  type NativeShareRole,
} from "@omp-ui/core/native-share";
import { useStore } from "../store";
import { nativeShareEligibility, nativeShareUnavailableReason } from "../lib/native-share-eligibility";
import { PairingQr } from "./PairingQr";
import { Button, Chip, ChoiceCapsule, CopyButton, Dot, Label, Modal } from "./ui";

type TtlLabel = (typeof NATIVE_SHARE_TTL_CHOICES)[number]["label"];
type UsesMode = "unlimited" | "one" | "custom";

/**
 * Owner controls for multi-link experimental native sharing: create links with
 * label, role, use cap, and TTL; copy or show QR; selectively revoke a link
 * with or without kicking its guests; promote/demote or kick individual guests;
 * or stop all sharing on the tab.
 */
export function NativeShareDialog({ tabId }: { tabId: string }) {
  const titleId = useId();
  const close = useStore((s) => s.closeNativeShareDialog);
  const closeShareLive = useStore((s) => s.closeShareLive);
  const openSettings = useStore((s) => s.openSettings);
  const closeBoth = (): void => {
    closeShareLive();
    close();
  };

  const shareTab = useStore((s) => s.nativeShares.find((row) => row.tabId === tabId) ?? null);
  const links = shareTab?.links ?? [];
  const guests = shareTab?.guests ?? [];
  const hasAny = links.length > 0 || guests.length > 0;

  const gateKind = useStore((s) => nativeShareEligibility(s, tabId).kind);
  const enabled = useStore((s) => s.state?.nativeSharingEnabled === true);
  const createNativeShare = useStore((s) => s.createNativeShare);
  const revokeNativeShareLink = useStore((s) => s.revokeNativeShareLink);
  const setNativeShareGuestRole = useStore((s) => s.setNativeShareGuestRole);
  const stopNativeShare = useStore((s) => s.stopNativeShare);
  const kickNativeShareGuest = useStore((s) => s.kickNativeShareGuest);

  const [showCreate, setShowCreate] = useState(links.length === 0);
  const [label, setLabel] = useState("");
  const [role, setRole] = useState<NativeShareRole>("viewer");
  const [usesMode, setUsesMode] = useState<UsesMode>("unlimited");
  const [customUses, setCustomUses] = useState("5");
  const [usesError, setUsesError] = useState<string | null>(null);
  const [ttl, setTtl] = useState<TtlLabel>("4h");
  const [busy, setBusy] = useState(false);
  const [qrShareId, setQrShareId] = useState<string | null>(null);
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const [roleBusyGuestId, setRoleBusyGuestId] = useState<string | null>(null);

  const formOpen = showCreate || links.length === 0;

  const start = async (): Promise<void> => {
    const ttlEntry = NATIVE_SHARE_TTL_CHOICES.find((c) => c.label === ttl) ?? NATIVE_SHARE_TTL_CHOICES[1];
    let maxUses: number | null = null;
    if (usesMode === "one") {
      maxUses = 1;
    } else if (usesMode === "custom") {
      const trimmed = customUses.trim();
      const parsed = /^\d+$/.test(trimmed) ? Number.parseInt(trimmed, 10) : NaN;
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > NATIVE_SHARE_MAX_USES_LIMIT) {
        setUsesError(`Enter a whole number from 1 to ${NATIVE_SHARE_MAX_USES_LIMIT}.`);
        return;
      }
      maxUses = parsed;
    }
    setUsesError(null);
    setBusy(true);
    try {
      const created = await createNativeShare(tabId, role, ttlEntry.ms, {
        label: label.trim() || undefined,
        maxUses,
      });
      if (created !== null) {
        setLabel("");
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

  return (
    <Modal onClose={closeBoth} labelledBy={titleId} width="w-[38rem]">
      <div className="flex flex-col gap-4">
        <div>
          <h2 id={titleId} className="text-base font-semibold text-ink">Share live session</h2>
          <p className="mt-1 text-xs text-ink-mid">
            Coworkers join in any browser over Remote access. Each link carries its own invite secret — treat it like a password.
          </p>
        </div>

        {gateKind !== "ready" ? (
          <>
            <p role="alert" className="rounded border border-line bg-raised px-3 py-2 text-xs text-ink-mid">
              {gateKind === "flag-off"
                ? "Native session sharing is off. Turn it on in Settings → Experimental."
                : gateKind === "remote-off"
                  ? "Remote access is off. Turn it on in Settings → Remote access so coworkers can reach this host."
                  : nativeShareUnavailableReason({ kind: gateKind })}
            </p>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={closeBoth}>Close</Button>
              {gateKind !== "ineligible" && (
                <Button
                  variant="solid"
                  onClick={() => {
                    closeBoth();
                    if (enabled) openSettings("remote");
                    else openSettings("experimental");
                  }}
                >
                  {!enabled ? "Open Experimental settings" : "Open Remote access settings"}
                </Button>
              )}
            </div>
          </>
        ) : (
          <>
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
                    return (
                      <li
                        key={link.shareId}
                        className="flex flex-col gap-2 rounded-md border border-line bg-raised p-2.5 text-xs"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-2">
                            <span className="truncate font-medium text-ink">
                              {link.label || fallbackLabel}
                            </span>
                            <Chip tone={link.role === "participant" ? "signal" : "copper"}>
                              {link.role === "participant" ? "Collaborate" : "View-only"}
                            </Chip>
                          </div>
                          <span className="shrink-0 text-ink-faint">
                            {usesText} · expires {new Date(link.expiresAtMs).toLocaleString()}
                          </span>
                        </div>

                        {link.url !== null ? (
                          <div className="flex items-center gap-1.5">
                            <input
                              readOnly
                              aria-label="Share link"
                              value={link.url}
                              className="min-w-0 flex-1 rounded border border-line bg-surface px-2 py-1 font-mono text-xs text-ink"
                              onFocus={(e) => e.currentTarget.select()}
                            />
                            <CopyButton text={link.url} label="Copy link" />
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
                        ) : (
                          <div className="flex items-center justify-between gap-2">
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
                  <Label>Label (optional)</Label>
                  <input
                    type="text"
                    aria-label="Link label"
                    maxLength={NATIVE_SHARE_LABEL_MAX}
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                    placeholder="Design review or Alex"
                    className="rounded border border-line bg-surface px-2.5 py-1.5 text-xs text-ink outline-none focus:border-line-strong"
                  />
                </div>

                <div className="flex flex-col gap-1">
                  <Label>Access</Label>
                  <ChoiceCapsule
                    label="Guest access"
                    value={role}
                    options={[
                      { value: "viewer", label: "View-only" },
                      { value: "participant", label: "Collaborate (owner-approved Build)" },
                    ]}
                    onChange={setRole}
                  />
                  <p className="text-xs text-ink-faint">
                    {role === "participant"
                      ? "Pins approval mode to write: mutating and shell tool actions raise an Approval card only you can answer. Guests can prompt, steer, and abort."
                      : "Guests watch the transcript and browser pane; they cannot send prompts."}
                  </p>
                </div>

                <div className="flex flex-col gap-1">
                  <Label>Uses</Label>
                  <div className="flex flex-wrap items-center gap-2">
                    <ChoiceCapsule
                      label="Use limit"
                      value={usesMode}
                      options={[
                        { value: "unlimited", label: "Unlimited" },
                        { value: "one", label: "1 use" },
                        { value: "custom", label: "Custom" },
                      ]}
                      onChange={(next) => {
                        setUsesMode(next);
                        setUsesError(null);
                      }}
                    />
                    {usesMode === "custom" && (
                      <input
                        type="number"
                        aria-label="Custom use limit"
                        min={1}
                        max={NATIVE_SHARE_MAX_USES_LIMIT}
                        value={customUses}
                        onChange={(e) => {
                          setCustomUses(e.target.value);
                          setUsesError(null);
                        }}
                        className="w-20 rounded border border-line bg-surface px-2 py-1 text-xs text-ink"
                      />
                    )}
                  </div>
                  {usesError && (
                    <p role="alert" className="text-xs text-rose">{usesError}</p>
                  )}
                </div>

                <div className="flex flex-col gap-1">
                  <Label>Link expiry</Label>
                  <ChoiceCapsule
                    label="Link expiry"
                    value={ttl}
                    options={NATIVE_SHARE_TTL_CHOICES.map((c) => ({
                      value: c.label,
                      label: c.label,
                    }))}
                    onChange={setTtl}
                  />
                </div>

                <div className="flex justify-end gap-2">
                  <Button disabled={busy} variant="solid" onClick={() => void start()}>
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

            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={closeBoth}>Done</Button>
              {hasAny && (
                <Button tone="rose" onClick={() => void stopNativeShare(tabId)}>
                  Stop all sharing
                </Button>
              )}
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
