/**
 * Owner controls inside NativeShareDialog for explicitly shared Kept artifacts (#1936).
 */

import { useEffect, useState } from "react";
import type { NativeShareGuestSummary } from "@omp-ui/core/native-share";
import type {
  SharedArtifactAccess,
  SharedArtifactGrant,
  SharedArtifactId,
  SharedArtifactOwnerEdit,
  SharedArtifactOwnerGrantEntry,
} from "@omp-ui/core/native-share-artifacts";
import { displayMessage } from "../backend";
import { useStore } from "../store";
import { ShareArtifactDisclosureModal } from "./ShareArtifactDisclosureModal";
import { Button, Chip, Label } from "./ui";

const EMPTY_GRANTS: SharedArtifactGrant[] = [];
const EMPTY_OWNER_GRANTS: SharedArtifactOwnerGrantEntry[] = [];

export function SharedArtifactsOwnerPanel({
  tabId,
  guests,
}: {
  tabId: string;
  guests: readonly NativeShareGuestSummary[];
}) {
  const artifactLibraryEnabled = useStore((s) => s.state?.artifactLibraryEnabled === true);
  const grants = useStore((s) => s.sharedArtifactGrantsByTab[tabId]) ?? EMPTY_GRANTS;
  const ownerGrants = useStore((s) => s.sharedArtifactOwnerGrantsByTab[tabId]) ?? EMPTY_OWNER_GRANTS;
  const refreshList = useStore((s) => s.refreshSharedArtifactList);
  const refreshOwnerGrants = useStore((s) => s.refreshSharedArtifactOwnerGrants);
  const applyEdit = useStore((s) => s.applySharedArtifactOwnerEdit);
  const paneOpen = useStore((s) => Boolean(s.sharedArtifactPaneOpenByTab[tabId]));
  const setPaneOpen = useStore((s) => s.setSharedArtifactPaneOpen);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [modalTarget, setModalTarget] = useState<
    | { mode: "publish" }
    | { mode: "update"; artifactId: string; shareArtifactId: SharedArtifactId }
    | null
  >(null);

  useEffect(() => {
    void refreshList(tabId);
    void refreshOwnerGrants(tabId);
  }, [tabId, refreshList, refreshOwnerGrants]);

  const run = async (edit: SharedArtifactOwnerEdit) => {
    setBusy(true);
    setError(null);
    try {
      await applyEdit(tabId, edit);
    } catch (err) {
      setError(displayMessage(err));
    } finally {
      setBusy(false);
    }
  };

  if (!artifactLibraryEnabled) return null;

  return (
    <div className="flex flex-col gap-2 rounded border border-line bg-raised px-3 py-2.5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label>Shared artifacts</Label>
        <Button
          size="xs"
          disabled={busy}
          onClick={() => setModalTarget({ mode: "publish" })}
        >
          Share kept Artifact…
        </Button>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded border border-rose/40 bg-rose/10 px-2 py-1.5 text-[11px] text-rose"
        >
          {error}
        </div>
      )}

      {grants.length === 0 ? (
        <p className="text-ink-faint">
          No Kept artifacts published to this session. Collaborators cannot see your Artifacts library unless you publish one here.
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {grants.map((item) => (
            <li
              key={item.shareArtifactId}
              className="flex flex-col gap-1.5 rounded border border-line bg-surface px-2.5 py-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <span className="truncate font-medium text-ink">{item.title}</span>
                  <Chip tone="neutral">{item.format === "openui" ? "OpenUI" : "HTML"}</Chip>
                  <Chip tone="neutral">{`v${item.revisionNumber}`}</Chip>
                  {item.revisionUpdateAvailable && (
                    <Chip tone="copper">Revision update available</Chip>
                  )}
                  {item.datasetsUpdateAvailable && (
                    <Chip tone="copper">Dataset update available</Chip>
                  )}
                </div>
                <div className="flex items-center gap-1">
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => setPaneOpen(tabId, !paneOpen)}
                  >
                    {paneOpen ? "Hide board" : "Open board"}
                  </Button>
                  {item.artifactId && (
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={busy}
                      onClick={() =>
                        setModalTarget({
                          mode: "update",
                          artifactId: item.artifactId!,
                          shareArtifactId: item.shareArtifactId,
                        })
                      }
                    >
                      Update…
                    </Button>
                  )}
                  <Button
                    size="xs"
                    variant="ghost"
                    tone="rose"
                    disabled={busy}
                    onClick={() =>
                      void run({ kind: "unpublish", shareArtifactId: item.shareArtifactId })
                    }
                  >
                    Unshare
                  </Button>
                </div>
              </div>

              {guests.length > 0 && (
                <div className="flex flex-wrap gap-2 pl-1">
                  {guests.map((guest) => {
                    const isMember = guest.guestId.startsWith("mbr:");
                    const principal: "guest" | "person" = isMember ? "person" : "guest";
                    const principalId = isMember
                      ? (guest.guestId.slice("mbr:".length).split(":")[0] ?? guest.guestId)
                      : guest.guestId;
                    const currentAccess =
                      ownerGrants.find(
                        (g) =>
                          g.shareArtifactId === item.shareArtifactId &&
                          g.principal === principal &&
                          g.principalId === principalId,
                      )?.access ?? "off";
                    const canGrantInteract =
                      item.interactiveSupported && guest.role === "participant";
                    return (
                      <label
                        key={`${item.shareArtifactId}:${guest.guestId}`}
                        className="flex items-center gap-1 text-ink-mid"
                      >
                        <span>{guest.displayName}</span>
                        <select
                          aria-label={`${item.title} access for ${guest.displayName}`}
                          className="rounded border border-edge bg-raised px-1 py-0.5 text-[11px] text-ink"
                          value={currentAccess}
                          disabled={busy}
                          onChange={(e) => {
                            const next = e.target.value;
                            if (next === "view" || next === "interact") {
                              const access: SharedArtifactAccess = next;
                              void run({
                                kind: "grant",
                                shareArtifactId: item.shareArtifactId,
                                principal,
                                principalId,
                                access,
                              });
                            } else {
                              void run({
                                kind: "revoke",
                                shareArtifactId: item.shareArtifactId,
                                principal,
                                principalId,
                              });
                            }
                          }}
                        >
                          <option value="off">Off</option>
                          <option value="view">View</option>
                          <option value="interact" disabled={!canGrantInteract}>
                            Interact{!canGrantInteract ? " (unavailable)" : ""}
                          </option>
                        </select>
                      </label>
                    );
                  })}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {modalTarget && (
        <ShareArtifactDisclosureModal
          tabId={tabId}
          guests={guests}
          initialArtifactId={modalTarget.mode === "update" ? modalTarget.artifactId : undefined}
          existingShareArtifactId={
            modalTarget.mode === "update" ? modalTarget.shareArtifactId : undefined
          }
          onClose={() => setModalTarget(null)}
        />
      )}
    </div>
  );
}
