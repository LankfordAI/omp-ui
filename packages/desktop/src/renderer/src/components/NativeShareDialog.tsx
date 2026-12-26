import { useId, useState } from "react";
import type { NativeShareRole } from "@omp-ui/core/native-share";
import { NATIVE_SHARE_DEFAULT_TTL_MS, NATIVE_SHARE_MAX_TTL_MS } from "@omp-ui/core/native-share";

const NATIVE_SHARE_TTL_CHOICES = {
  "1h": 60 * 60 * 1000,
  "4h": NATIVE_SHARE_DEFAULT_TTL_MS,
  "24h": NATIVE_SHARE_MAX_TTL_MS,
} as const;
import { useStore } from "../store";
import { nativeShareEligibility, nativeShareUnavailableReason } from "../lib/native-share-eligibility";
import { Button, ChoiceCapsule, CopyButton, Label, Modal } from "./ui";

type TtlChoice = keyof typeof NATIVE_SHARE_TTL_CHOICES;

/**
 * Owner controls for one experimental native share: role, expiry, link copy,
 * connected guests, kick, and stop. The share URL's fragment carries the
 * secret; only paste it where you trust the readers.
 */
export function NativeShareDialog({ tabId }: { tabId: string }) {
  const titleId = useId();
  const close = useStore((s) => s.closeNativeShareDialog);
  const closeShareLive = useStore((s) => s.closeShareLive);
  const openSettings = useStore((s) => s.openSettings);
  // ShareLiveDialog delegates to this component while shareLiveTab is still
  // set; clearing only nativeShareDialogTab would immediately remount it.
  const closeBoth = (): void => {
    closeShareLive();
    close();
  };
  const share = useStore((s) => s.nativeShares.find((row) => row.tabId === tabId) ?? null);
  const gateKind = useStore((s) => nativeShareEligibility(s, tabId).kind);
  const enabled = useStore((s) => s.state?.nativeSharingEnabled === true);
  const createNativeShare = useStore((s) => s.createNativeShare);
  const stopNativeShare = useStore((s) => s.stopNativeShare);
  const kickNativeShareGuest = useStore((s) => s.kickNativeShareGuest);
  const [role, setRole] = useState<NativeShareRole>("viewer");
  const [ttl, setTtl] = useState<TtlChoice>("4h");
  const [busy, setBusy] = useState(false);

  const start = async (): Promise<void> => {
    setBusy(true);
    try {
      await createNativeShare(tabId, role, NATIVE_SHARE_TTL_CHOICES[ttl]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal onClose={closeBoth} labelledBy={titleId} width="w-[34rem]">
      <div className="flex flex-col gap-4">
        <div>
          <h2 id={titleId} className="text-base font-semibold text-ink">Share live session</h2>
          <p className="mt-1 text-xs text-ink-mid">
            Coworkers join in any browser over Remote access. The link carries the invite secret — treat it like a password.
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
        ) : share ? (
          <>
            <div className="flex flex-col gap-1.5">
              <Label>Share link ({share.role === "viewer" ? "View-only" : "Collaborate"})</Label>
              <div className="flex items-center gap-2">
                <input
                  readOnly
                  aria-label="Share link"
                  value={share.url}
                  className="min-w-0 flex-1 rounded border border-line bg-raised px-2 py-1.5 font-mono text-xs text-ink"
                  onFocus={(e) => e.currentTarget.select()}
                />
                <CopyButton text={share.url} label="Copy link" />
              </div>
              <p className="text-xs text-ink-faint">
                Expires {new Date(share.expiresAtMs).toLocaleTimeString()} · {share.guests.length} joined
              </p>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label>Connected guests</Label>
              {share.guests.length === 0 ? (
                <p className="text-xs text-ink-faint">Waiting for guests…</p>
              ) : (
                <ul className="flex flex-col gap-1">
                  {share.guests.map((guest) => (
                    <li key={guest.guestId} className="flex items-center justify-between gap-2 text-xs">
                      <span className="truncate text-ink">
                        {guest.displayName}
                        <span className="ml-1.5 text-ink-faint">{guest.connected ? "connected" : "offline"}</span>
                      </span>
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => void kickNativeShareGuest(guest.guestId)}
                      >
                        Kick
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={closeBoth}>Done</Button>
              <Button tone="rose" onClick={() => void stopNativeShare(tabId)}>Stop sharing</Button>
            </div>
          </>
        ) : (
          <>
            <div className="flex flex-col gap-1.5">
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
                  ? "Pins approval mode to write: mutating and shell tool actions raise an Approval card only you can answer. Read tools and subagents remain subject to your omp policy. Guests can prompt, steer, and abort."
                  : "Guests watch the transcript and browser pane; they cannot send prompts."}
              </p>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label>Link expiry</Label>
              <ChoiceCapsule
                label="Link expiry"
                value={ttl}
                options={[
                  { value: "1h", label: "1 hour" },
                  { value: "4h", label: "4 hours" },
                  { value: "24h", label: "24 hours" },
                ]}
                onChange={setTtl}
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={closeBoth}>Cancel</Button>
              <Button disabled={busy} variant="solid" onClick={() => void start()}>
                {busy ? "Creating…" : "Create share link"}
              </Button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
