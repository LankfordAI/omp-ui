/**
 * Owner-only pre-publication disclosure modal for sharing a Kept artifact into a
 * live native session (Issue #1936, ADR-0082, ADR-0090).
 *
 * Shows the exact definition, state summary, selectable dataset checkboxes,
 * ADR-0082 browser script posture, and per-collaborator access grants before publishing.
 */

import { useCallback, useEffect, useId, useState } from "react";
import type { ArtifactListItem } from "@omp-ui/core/artifacts";
import type { NativeShareGuestSummary } from "@omp-ui/core/native-share";
import type {
  SharedArtifactAccess,
  SharedArtifactId,
  SharedArtifactOwnerEdit,
  SharedArtifactPublishPreview,
} from "@omp-ui/core/native-share-artifacts";
import { backend, displayMessage } from "../backend";
import { formatBytes } from "../lib/format";
import { useStore } from "../store";
import { Button, Chip, Modal } from "./ui";

export interface ShareArtifactDisclosureModalProps {
  tabId: string;
  guests: readonly NativeShareGuestSummary[];
  /** When set, opens directly in update-publication mode for an already-shared artifact. */
  initialArtifactId?: string;
  existingShareArtifactId?: SharedArtifactId;
  onClose: () => void;
}

function principalForGuest(guest: NativeShareGuestSummary): {
  principal: "guest" | "person";
  principalId: string;
  key: string;
} {
  const isMember = guest.guestId.startsWith("mbr:");
  const principal: "guest" | "person" = isMember ? "person" : "guest";
  const principalId = isMember
    ? (guest.guestId.slice("mbr:".length).split(":")[0] ?? guest.guestId)
    : guest.guestId;
  return { principal, principalId, key: `${principal}:${principalId}` };
}

export function ShareArtifactDisclosureModal({
  tabId,
  guests,
  initialArtifactId,
  existingShareArtifactId,
  onClose,
}: ShareArtifactDisclosureModalProps) {
  const titleId = useId();
  const applyOwnerEdit = useStore((s) => s.applySharedArtifactOwnerEdit);
  const [libraryItems, setLibraryItems] = useState<ArtifactListItem[]>([]);
  const [listLoading, setListLoading] = useState(initialArtifactId === undefined);
  const [selectedArtifactId, setSelectedArtifactId] = useState<string>(initialArtifactId ?? "");
  const [preview, setPreview] = useState<SharedArtifactPublishPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [approvedDatasets, setApprovedDatasets] = useState<Record<string, boolean>>({});
  const [grantSelections, setGrantSelections] = useState<Record<string, "off" | SharedArtifactAccess>>({});
  const [stateExpanded, setStateExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isUpdateMode = Boolean(existingShareArtifactId || preview?.existingShare);

  useEffect(() => {
    if (initialArtifactId !== undefined) return;
    let cancelled = false;
    setListLoading(true);
    void backend
      .artifactList({ limit: 100, sort: "recent" })
      .then((res) => {
        if (cancelled) return;
        setLibraryItems(res.artifacts);
        if (res.artifacts.length > 0 && !selectedArtifactId) {
          setSelectedArtifactId(res.artifacts[0]!.artifactId);
        }
      })
      .catch((err) => {
        if (!cancelled) setError(displayMessage(err));
      })
      .finally(() => {
        if (!cancelled) setListLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [initialArtifactId]);

  const loadPreview = useCallback(
    async (artifactId: string) => {
      if (!artifactId) {
        setPreview(null);
        return;
      }
      setPreviewLoading(true);
      setError(null);
      try {
        const next = await backend.sharedArtifactPreviewPublish(tabId, artifactId);
        setPreview(next);
        const existingApproved = new Set(next.existingShare?.approvedDatasetIds ?? []);
        const nextDatasets: Record<string, boolean> = {};
        for (const ds of next.datasets) {
          // Existing shares pre-check previously approved datasets; new shares default unchecked for explicit consent.
          nextDatasets[ds.id] = next.existingShare ? existingApproved.has(ds.id) : false;
        }
        setApprovedDatasets(nextDatasets);
        setGrantSelections({});
      } catch (err) {
        setPreview(null);
        setError(displayMessage(err));
      } finally {
        setPreviewLoading(false);
      }
    },
    [tabId],
  );

  useEffect(() => {
    if (!selectedArtifactId) return;
    void loadPreview(selectedArtifactId);
  }, [selectedArtifactId, loadPreview]);

  const handleConfirm = async () => {
    if (!preview) return;
    setBusy(true);
    setError(null);
    const approvedDatasetIds = preview.datasets
      .filter((ds) => approvedDatasets[ds.id] === true)
      .map((ds) => ds.id);

    try {
      const shareId = existingShareArtifactId ?? preview.existingShare?.shareArtifactId;
      let edit: SharedArtifactOwnerEdit;
      if (shareId) {
        edit = {
          kind: "updatePublication",
          shareArtifactId: shareId,
          expectedCodeRevisionId: preview.codeRevisionId,
          expectedDataSnapshotId: preview.dataSnapshotId,
          approvedDatasetIds,
        };
      } else {
        const initialGrants: Array<{
          principal: "guest" | "person";
          principalId: string;
          access: SharedArtifactAccess;
        }> = [];
        const seenPrincipals = new Set<string>();
        for (const guest of guests) {
          const p = principalForGuest(guest);
          if (seenPrincipals.has(p.key)) continue;
          seenPrincipals.add(p.key);
          const chosen = grantSelections[p.key] ?? "off";
          if (chosen === "view" || chosen === "interact") {
            initialGrants.push({
              principal: p.principal,
              principalId: p.principalId,
              access: chosen,
            });
          }
        }
        edit = {
          kind: "publish",
          tabId,
          artifactId: preview.artifactId,
          expectedCodeRevisionId: preview.codeRevisionId,
          expectedDataSnapshotId: preview.dataSnapshotId,
          approvedDatasetIds,
          initialGrants,
        };
      }
      await applyOwnerEdit(tabId, edit);
      onClose();
    } catch (err) {
      setError(displayMessage(err));
    } finally {
      setBusy(false);
    }
  };

  // Deduplicate guests by principal (a member may have multiple connected devices).
  const uniqueCollaborators = (() => {
    const seen = new Set<string>();
    const list: Array<{
      key: string;
      displayName: string;
      role: NativeShareGuestSummary["role"];
      principal: "guest" | "person";
      principalId: string;
    }> = [];
    for (const guest of guests) {
      const p = principalForGuest(guest);
      if (seen.has(p.key)) continue;
      seen.add(p.key);
      list.push({
        ...p,
        displayName: guest.displayName,
        role: guest.role,
      });
    }
    return list;
  })();

  return (
    <Modal
      width="w-[38rem]"
      onClose={onClose}
      labelledBy={titleId}
      className="max-h-[85vh] flex flex-col gap-3 p-4"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 id={titleId} className="text-sm font-semibold text-ink">
          {isUpdateMode ? "Update shared Kept artifact" : "Share Kept artifact to session"}
        </h2>
        <Button size="xs" variant="ghost" onClick={onClose}>
          Close
        </Button>
      </div>

      {initialArtifactId === undefined && (
        <div className="flex flex-col gap-1">
          <label
            htmlFor="share-artifact-picker"
            className="text-[11px] font-medium uppercase tracking-wider text-ink-faint"
          >
            Kept artifact
          </label>
          {listLoading ? (
            <p className="text-xs text-ink-faint">Loading kept artifacts…</p>
          ) : libraryItems.length === 0 ? (
            <p className="text-xs text-ink-faint">
              No Kept artifacts in your library yet. Keep an OpenUI or HTML artifact first.
            </p>
          ) : (
            <select
              id="share-artifact-picker"
              className="rounded border border-edge bg-surface px-2 py-1.5 text-xs text-ink"
              value={selectedArtifactId}
              disabled={busy}
              onChange={(e) => setSelectedArtifactId(e.target.value)}
            >
              {libraryItems.map((item) => (
                <option key={item.artifactId} value={item.artifactId}>
                  {item.title} ({item.format === "openui" ? "OpenUI" : "HTML"}
                  {item.managed ? " · managed" : " · document"})
                </option>
              ))}
            </select>
          )}
        </div>
      )}

      {previewLoading && <p className="text-xs text-ink-faint">Inspecting disclosure snapshot…</p>}

      {preview && (
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pr-1 text-xs">
          {/* 1. Definition & ADR-0082 capability posture */}
          <div className="flex flex-col gap-1.5 rounded border border-line bg-surface p-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-medium text-ink">{preview.title}</span>
              <Chip tone="neutral">{preview.format === "openui" ? "OpenUI" : "HTML"}</Chip>
              <Chip tone="neutral">{`v${preview.revisionNumber}`}</Chip>
              <Chip tone={preview.interactiveSupported ? "signal" : "copper"}>
                {preview.interactiveSupported ? "Interactive in browser" : "Read-only in browser"}
              </Chip>
            </div>
            {preview.unsupportedReason && (
              <p className="rounded border border-copper/40 bg-raised px-2 py-1.5 text-[11px] text-copper">
                {preview.unsupportedReason}
              </p>
            )}
            {preview.definition?.stateSchema && (
              <p className="font-mono text-[11px] text-ink-faint">
                stateSchema: {preview.definition.stateSchema}
              </p>
            )}
          </div>

          {/* 2. Accepted state disclosure */}
          <div className="flex flex-col gap-1.5 rounded border border-line bg-surface p-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-ink">
                Accepted state (rev {preview.stateSummary.keyCount > 0 ? preview.stateRevision : preview.stateRevision})
              </span>
              <span className="text-[11px] text-ink-faint">
                {preview.stateSummary.keyCount} key{preview.stateSummary.keyCount === 1 ? "" : "s"} ·{" "}
                {formatBytes(preview.stateSummary.bytes)}
              </span>
            </div>
            {preview.stateSummary.keyCount > 0 ? (
              <>
                <button
                  type="button"
                  className="self-start text-[11px] text-signal hover:underline"
                  onClick={() => setStateExpanded((v) => !v)}
                >
                  {stateExpanded ? "Hide state JSON preview" : "Inspect accepted state JSON"}
                </button>
                {stateExpanded && (
                  <pre className="max-h-40 overflow-auto rounded border border-line bg-raised p-2 font-mono text-[11px] text-ink-mid">
                    {JSON.stringify(preview.stateSummary.preview, null, 2)}
                  </pre>
                )}
              </>
            ) : (
              <p className="text-[11px] text-ink-faint">No persisted state keys yet.</p>
            )}
          </div>

          {/* 3. Explicit dataset consent checkboxes */}
          <div className="flex flex-col gap-1.5 rounded border border-line bg-surface p-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-ink">Approved datasets</span>
              <span className="text-[11px] text-ink-faint">
                Unchecked datasets are never sent to collaborators
              </span>
            </div>
            {preview.datasets.length === 0 ? (
              <p className="text-[11px] text-ink-faint">This artifact declares no datasets.</p>
            ) : (
              <ul className="flex flex-col gap-1.5">
                {preview.datasets.map((ds) => (
                  <li key={ds.id} className="flex items-start gap-2 rounded border border-line/60 bg-raised px-2 py-1.5">
                    <input
                      id={`share-ds-${ds.id}`}
                      type="checkbox"
                      className="mt-0.5"
                      checked={approvedDatasets[ds.id] === true}
                      disabled={busy}
                      onChange={(e) =>
                        setApprovedDatasets((prev) => ({ ...prev, [ds.id]: e.target.checked }))
                      }
                    />
                    <label htmlFor={`share-ds-${ds.id}`} className="min-w-0 flex-1 cursor-pointer">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-medium text-ink">{ds.title}</span>
                        <span className="font-mono text-[10px] text-ink-faint">{ds.id}</span>
                        <span className="text-[10px] text-ink-faint">{formatBytes(ds.valueBytes)}</span>
                      </div>
                      <div className="text-[11px] text-ink-faint">
                        schema: {ds.schema} · source: {ds.provenanceSourceLabel}
                      </div>
                    </label>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* 4. Initial collaborator grants (publish mode) */}
          {!isUpdateMode && (
            <div className="flex flex-col gap-1.5 rounded border border-line bg-surface p-2.5">
              <span className="font-medium text-ink">Initial collaborator access</span>
              {uniqueCollaborators.length === 0 ? (
                <p className="text-[11px] text-ink-faint">
                  No collaborators joined yet — you can grant View or Interact access after they join.
                </p>
              ) : (
                <ul className="flex flex-col gap-1.5">
                  {uniqueCollaborators.map((collab) => {
                    const canGrantInteract =
                      preview.interactiveSupported && collab.role === "participant";
                    const value = grantSelections[collab.key] ?? "off";
                    return (
                      <li key={collab.key} className="flex items-center justify-between gap-2">
                        <span className="text-ink-mid">
                          {collab.displayName}{" "}
                          <span className="text-[10px] text-ink-faint">({collab.role})</span>
                        </span>
                        <select
                          aria-label={`Access for ${collab.displayName}`}
                          className="rounded border border-edge bg-raised px-1.5 py-0.5 text-[11px] text-ink"
                          value={value}
                          disabled={busy}
                          onChange={(e) =>
                            setGrantSelections((prev) => ({
                              ...prev,
                              [collab.key]: e.target.value as "off" | SharedArtifactAccess,
                            }))
                          }
                        >
                          <option value="off">Off</option>
                          <option value="view">View</option>
                          <option value="interact" disabled={!canGrantInteract}>
                            Interact{!canGrantInteract ? " (unavailable)" : ""}
                          </option>
                        </select>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 rounded border border-rose/40 bg-rose/10 px-2.5 py-1.5 text-xs text-rose"
        >
          <span>{error}</span>
          {selectedArtifactId && (
            <Button
              size="xs"
              variant="ghost"
              disabled={previewLoading}
              onClick={() => void loadPreview(selectedArtifactId)}
            >
              Refresh preview
            </Button>
          )}
        </div>
      )}

      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" disabled={busy} onClick={onClose}>
          Cancel
        </Button>
        <Button
          size="sm"
          variant="solid"
          disabled={busy || previewLoading || !preview}
          onClick={() => void handleConfirm()}
        >
          {busy
            ? "Saving…"
            : isUpdateMode
              ? "Update publication"
              : "Publish to session"}
        </Button>
      </div>
    </Modal>
  );
}
