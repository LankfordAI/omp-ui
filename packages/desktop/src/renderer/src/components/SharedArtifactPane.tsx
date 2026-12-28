/**
 * Shared Desktop + Guest surface for explicitly shared, session-scoped Kept artifacts (#1936).
 *
 * - Managed OpenUI artifacts render via lazy-loaded `<OpenUiSurface>` (ADR-0106, zero entry-chunk regression)
 *   with zero arbitrary scripts (ADR-0082).
 * - HTML artifacts render strictly script-free (`<iframe sandbox="">`, `scripts=false`) with an
 *   explicit ADR-0082 notice and a live read-only accepted state table.
 * - Selected artifact, expand toggle, scroll position, and activity drawer remain strictly local.
 */

import {
  Suspense,
  createElement,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";
import type { ArtifactJson, ArtifactJsonObject } from "@omp-ui/core/artifacts";
import { composeHtmlArtifactDocument, htmlArtifactThemeCss } from "@omp-ui/core/html-artifact";
import type {
  SharedArtifactBaseEntry,
  SharedArtifactGrant,
  SharedArtifactId,
} from "@omp-ui/core/native-share-artifacts";
import { cn } from "../lib/cn";
import { relativeTime } from "../lib/format";
import {
  artifactStateToOpenUiInitialState,
  buildOpenUiDatasetToolProvider,
  diffOpenUiStateToArtifactPatch,
} from "../lib/openui-artifact-bridge";
import { useTheme } from "../lib/themes";
import { useStore } from "../store";
import type { OpenUiSurfaceProps } from "./OpenUiSurface";
import { Button, Chip } from "./ui";

const OPENUI_DEVTOOLS_AUTOMOUNT_SYMBOL = Symbol.for("openui.devtools.autoMount");

function lazySurface<P extends object>(
  load: () => Promise<ComponentType<P>>,
): (props: P) => ReactNode {
  let loaded: ComponentType<P> | null = null;
  const preload = (): Promise<ComponentType<P>> => {
    (globalThis as Record<PropertyKey, unknown>)[OPENUI_DEVTOOLS_AUTOMOUNT_SYMBOL] = true;
    return load().then((component) => {
      loaded = component;
      return component;
    });
  };
  const Lazy = lazy(() => preload().then((component) => ({ default: component })));
  return (props: P) => createElement(loaded ?? Lazy, props);
}

const LazyOpenUiSurface = lazySurface<OpenUiSurfaceProps>(() =>
  import("./OpenUiSurface").then((m) => m.OpenUiSurface),
);

const EMPTY_GRANTS: SharedArtifactGrant[] = [];

function formatBaseEntry(entry: SharedArtifactBaseEntry): string {
  if (!entry.present) return "(unset)";
  try {
    return JSON.stringify(entry.value);
  } catch {
    return String(entry.value);
  }
}

export interface SharedArtifactPaneProps {
  tabId: string;
  onClose?: () => void;
  className?: string;
}

export function SharedArtifactPane({ tabId, onClose, className }: SharedArtifactPaneProps) {
  const theme = useTheme();
  const grants = useStore((s) => s.sharedArtifactGrantsByTab[tabId]) ?? EMPTY_GRANTS;
  const refreshList = useStore((s) => s.refreshSharedArtifactList);
  const openSharedArtifact = useStore((s) => s.openSharedArtifact);
  const closeSharedArtifactSubscription = useStore((s) => s.closeSharedArtifactSubscription);
  const submitSharedArtifactState = useStore((s) => s.submitSharedArtifactState);
  const resolveSharedArtifactConflict = useStore((s) => s.resolveSharedArtifactConflict);

  // Strictly personal local UI state (never synced across collaborators).
  const [selectedId, setSelectedId] = useState<SharedArtifactId | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [activityOpen, setActivityOpen] = useState(false);
  const [readOnlyResetCount, setReadOnlyResetCount] = useState(0);
  const [readOnlyNotice, setReadOnlyNotice] = useState<string | null>(null);

  useEffect(() => {
    void refreshList(tabId);
  }, [tabId, refreshList]);

  useEffect(() => {
    if (grants.length === 0) return;
    if (selectedId && grants.some((g) => g.shareArtifactId === selectedId)) return;
    setSelectedId(grants[0]!.shareArtifactId);
  }, [grants, selectedId]);

  const activeId = selectedId ?? grants[0]?.shareArtifactId ?? null;
  const snapshot = useStore((s) => (activeId ? s.sharedArtifactById[activeId] : undefined));
  const local = useStore((s) => (activeId ? s.sharedArtifactLocalById[activeId] : undefined));

  useEffect(() => {
    if (!activeId) return;
    setReadOnlyNotice(null);
    void openSharedArtifact(tabId, activeId);
    return () => {
      void closeSharedArtifactSubscription(tabId, activeId);
    };
  }, [tabId, activeId, openSharedArtifact, closeSharedArtifactSubscription]);

  const acceptedStateRef = useRef<ArtifactJsonObject>({});
  acceptedStateRef.current = snapshot?.state ?? {};

  const initialState = useMemo(
    () => artifactStateToOpenUiInitialState(snapshot?.state),
    [snapshot?.state],
  );

  const datasetValues = useMemo<Record<string, ArtifactJson>>(() => {
    if (!snapshot) return {};
    const out: Record<string, ArtifactJson> = {};
    for (const [id, ds] of Object.entries(snapshot.datasets)) {
      out[id] = ds.value;
    }
    return out;
  }, [snapshot]);

  const toolProvider = useMemo(
    () => buildOpenUiDatasetToolProvider(datasetValues),
    [datasetValues],
  );

  const staticHtmlDoc = useMemo(() => {
    if (!snapshot || snapshot.format !== "html") return null;
    return composeHtmlArtifactDocument(
      snapshot.code,
      htmlArtifactThemeCss(theme.tokens, theme.dark),
      false,
    );
  }, [snapshot, theme]);

  const canInteract = Boolean(
    snapshot &&
      snapshot.interactiveSupported &&
      snapshot.access === "interact" &&
      snapshot.revisionStatus === "current" &&
      local?.status !== "revoked" &&
      (local?.conflicts.length ?? 0) === 0,
  );

  const handleStateUpdate = useCallback(
    (nextState: Record<string, unknown>) => {
      if (!activeId || !snapshot) return;
      const diff = diffOpenUiStateToArtifactPatch(nextState, acceptedStateRef.current);
      if (!diff) return;
      if (!canInteract) {
        setReadOnlyNotice("View-only — you cannot edit this shared artifact.");
        setReadOnlyResetCount((c) => c + 1);
        return;
      }
      void submitSharedArtifactState(tabId, activeId, diff.nextPersisted);
    },
    [activeId, snapshot, canInteract, submitSharedArtifactState, tabId],
  );

  const latestEdit =
    snapshot && snapshot.recentEdits.length > 0
      ? snapshot.recentEdits[snapshot.recentEdits.length - 1]!
      : null;

  const isRevoked = local?.status === "revoked" && !snapshot;

  return (
    <aside
      aria-label="Shared artifacts"
      data-shared-artifact-pane
      className={cn(
        "flex h-full min-h-0 flex-col border-l border-line bg-surface text-xs text-ink",
        expanded ? "w-[44rem] max-w-[75vw]" : "w-[28rem] max-w-[55vw]",
        className,
      )}
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-line bg-raised px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="font-semibold text-ink">Shared artifacts</span>
          {grants.length > 0 && <Chip tone="neutral">{grants.length}</Chip>}
        </div>
        <div className="flex items-center gap-1">
          <Button
            size="xs"
            variant="ghost"
            onClick={() => setActivityOpen((v) => !v)}
            aria-pressed={activityOpen}
          >
            Activity
          </Button>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => setExpanded((v) => !v)}
            aria-pressed={expanded}
          >
            {expanded ? "Compact" : "Expand"}
          </Button>
          {onClose && (
            <Button size="xs" variant="ghost" onClick={onClose} aria-label="Close shared artifacts">
              Close
            </Button>
          )}
        </div>
      </div>

      {/* Artifact tab strip (strictly local selection) */}
      {grants.length > 1 && (
        <div className="flex gap-1 overflow-x-auto border-b border-line bg-raised/50 px-2 py-1.5">
          {grants.map((g) => (
            <button
              key={g.shareArtifactId}
              type="button"
              onClick={() => setSelectedId(g.shareArtifactId)}
              className={cn(
                "shrink-0 rounded px-2 py-1 text-[11px] font-medium transition-colors",
                g.shareArtifactId === activeId
                  ? "bg-surface text-ink shadow-sm ring-1 ring-line"
                  : "text-ink-mid hover:text-ink",
              )}
            >
              {g.title}
            </button>
          ))}
        </div>
      )}

      {/* Revocation notice */}
      {isRevoked && (
        <div
          role="alert"
          className="m-3 rounded border border-rose/40 bg-rose/10 px-3 py-2 text-xs text-rose"
        >
          Access revoked: {local?.revokedReason ?? "This shared artifact is no longer available."}
        </div>
      )}

      {/* Empty state */}
      {!isRevoked && grants.length === 0 && (
        <div className="grid flex-1 place-items-center p-4 text-center text-ink-faint">
          No artifacts are currently shared in this session.
        </div>
      )}

      {/* Active artifact view */}
      {snapshot && (
        <>
          {/* Status bar & posture chips */}
          <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-line px-3 py-1.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-medium text-ink">{snapshot.title}</span>
              <Chip tone="neutral">{`v${snapshot.revisionNumber}`}</Chip>
              <Chip tone="neutral">{`rev ${snapshot.stateRevision}`}</Chip>
              {snapshot.revisionStatus === "incompatible" ? (
                <Chip tone="copper">Paused (incompatible revision)</Chip>
              ) : snapshot.format === "html" ? (
                <Chip tone="copper">Static HTML preview</Chip>
              ) : canInteract ? (
                <Chip tone="signal">Interactive</Chip>
              ) : (
                <Chip tone="neutral">View-only</Chip>
              )}
              {local?.status === "saving" && <Chip tone="neutral">Saving…</Chip>}
              {local?.status === "saved" && <Chip tone="signal">Synced</Chip>}
            </div>
            {snapshot.withheldDatasetCount > 0 && (
              <span className="text-[11px] text-ink-faint">
                {snapshot.withheldDatasetCount} dataset
                {snapshot.withheldDatasetCount === 1 ? "" : "s"} withheld by owner
              </span>
            )}
          </div>

          {/* Incompatible revision banner */}
          {snapshot.revisionStatus === "incompatible" && (
            <div
              role="status"
              className="mx-3 mt-2 rounded border border-copper/40 bg-raised px-2.5 py-2 text-[11px] text-copper"
            >
              {local?.incompatibleMessage ??
                `Paused (incompatible revision): host accepted revision v${snapshot.latestRevisionNumber ?? snapshot.revisionNumber + 1}. Waiting for owner to review and update the publication.`}
            </div>
          )}

          {/* ADR-0082 / read-only posture notice */}
          {snapshot.unsupportedReason && (
            <div
              role="status"
              className="mx-3 mt-2 rounded border border-line bg-raised px-2.5 py-1.5 text-[11px] text-ink-mid"
            >
              {snapshot.unsupportedReason}
            </div>
          )}

          {readOnlyNotice && (
            <div
              role="status"
              className="mx-3 mt-2 rounded border border-copper/40 bg-raised px-2.5 py-1.5 text-[11px] text-copper"
            >
              {readOnlyNotice}
            </div>
          )}

          {local?.error && local.status !== "revoked" && (
            <div
              role="alert"
              className="mx-3 mt-2 rounded border border-rose/40 bg-rose/10 px-2.5 py-1.5 text-[11px] text-rose"
            >
              {local.error}
            </div>
          )}

          {/* Key-level conflict banner */}
          {local && local.conflicts.length > 0 && (
            <div
              role="alert"
              data-shared-artifact-conflict
              className="mx-3 mt-2 flex flex-col gap-2 rounded border border-copper/50 bg-raised p-2.5 text-[11px]"
            >
              <div className="font-semibold text-copper">
                Concurrent edit conflict ({local.conflicts.length} key
                {local.conflicts.length === 1 ? "" : "s"})
              </div>
              <ul className="flex flex-col gap-1">
                {local.conflicts.map((c) => (
                  <li key={c.key} className="rounded border border-line bg-surface px-2 py-1">
                    <div className="font-mono font-medium text-ink">
                      {c.key}{" "}
                      <span className="font-sans font-normal text-ink-faint">
                        — accepted by {c.lastAuthor.name}
                      </span>
                    </div>
                    <div className="mt-0.5 text-ink-mid">
                      Accepted: <code className="font-mono">{formatBaseEntry(c.current)}</code> ·
                      Yours: <code className="font-mono">{formatBaseEntry(c.proposed)}</code>
                    </div>
                  </li>
                ))}
              </ul>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() =>
                    void resolveSharedArtifactConflict(tabId, snapshot.shareArtifactId, "keep_accepted")
                  }
                >
                  Keep accepted
                </Button>
                <Button
                  size="xs"
                  variant="solid"
                  onClick={() =>
                    void resolveSharedArtifactConflict(tabId, snapshot.shareArtifactId, "apply_mine")
                  }
                >
                  Apply mine over accepted
                </Button>
              </div>
            </div>
          )}

          {/* Main surface (personal scroll position stays strictly local) */}
          <div className="min-h-0 flex-1 overflow-auto p-3" data-shared-artifact-scroll>
            {snapshot.revisionStatus === "incompatible" && snapshot.code.length === 0 ? (
              <div className="grid h-32 place-items-center text-center text-xs text-ink-faint">
                Published revision v{snapshot.revisionNumber} is no longer available. Waiting for owner to review and update the shared publication.
              </div>
            ) : snapshot.format === "openui" ? (
              <Suspense
                fallback={
                  <div className="grid h-32 place-items-center text-xs text-ink-faint">
                    Loading OpenUI surface…
                  </div>
                }
              >
                <LazyOpenUiSurface
                  key={`${snapshot.shareArtifactId}:${snapshot.epoch}:${snapshot.codeRevisionId}:${local?.surfaceResetKey ?? 0}:${readOnlyResetCount}`}
                  response={snapshot.code}
                  isStreaming={false}
                  initialState={initialState}
                  onStateUpdate={handleStateUpdate}
                  toolProvider={toolProvider}
                  onContinueConversation={undefined}
                />
              </Suspense>
            ) : (
              <div className="flex flex-col gap-3">
                <iframe
                  title={snapshot.title}
                  sandbox=""
                  srcDoc={staticHtmlDoc ?? ""}
                  className="h-72 w-full rounded border border-line bg-surface"
                />
                {snapshot.managed && (
                  <div className="flex flex-col gap-1.5 rounded border border-line bg-raised p-2.5">
                    <div className="font-medium text-ink">
                      Live accepted state (read-only · rev {snapshot.stateRevision})
                    </div>
                    {Object.keys(snapshot.state).length === 0 ? (
                      <p className="text-[11px] text-ink-faint">No state keys set.</p>
                    ) : (
                      <table className="w-full border-collapse text-left text-[11px]">
                        <thead>
                          <tr className="border-b border-line text-ink-faint">
                            <th className="py-1 pr-2 font-medium">Key</th>
                            <th className="py-1 pr-2 font-medium">Value</th>
                            <th className="py-1 font-medium">Updated by</th>
                          </tr>
                        </thead>
                        <tbody>
                          {Object.entries(snapshot.state)
                            .sort(([a], [b]) => a.localeCompare(b))
                            .map(([k, v]) => {
                              const meta = snapshot.keyAttribution[k];
                              return (
                                <tr key={k} className="border-b border-line/50">
                                  <td className="py-1 pr-2 font-mono text-ink">{k}</td>
                                  <td className="py-1 pr-2 font-mono text-ink-mid">
                                    {JSON.stringify(v)}
                                  </td>
                                  <td className="py-1 text-ink-faint">
                                    {meta ? meta.author.name : "Host"}
                                  </td>
                                </tr>
                              );
                            })}
                        </tbody>
                      </table>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Collapsible Activity / Attribution drawer */}
          {activityOpen && (
            <div
              data-shared-artifact-activity
              className="max-h-44 overflow-y-auto border-t border-line bg-raised px-3 py-2 text-[11px]"
            >
              <div className="mb-1.5 font-medium text-ink">Edit attribution history</div>
              {snapshot.recentEdits.length === 0 ? (
                <p className="text-ink-faint">No shared edits recorded yet.</p>
              ) : (
                <ul className="flex flex-col gap-1">
                  {[...snapshot.recentEdits].reverse().map((edit) => (
                    <li
                      key={`${edit.stateRevision}:${edit.dataSnapshotId}`}
                      className="flex items-center justify-between gap-2 rounded bg-surface px-2 py-1"
                    >
                      <span className="truncate text-ink-mid">
                        <strong className="text-ink">{edit.author.name}</strong> · rev{" "}
                        {edit.stateRevision}
                        {edit.changedKeys.length > 0 && ` · set ${edit.changedKeys.join(", ")}`}
                        {edit.removedKeys.length > 0 && ` · removed ${edit.removedKeys.join(", ")}`}
                      </span>
                      <span className="shrink-0 text-ink-faint">
                        {relativeTime(new Date(edit.updatedAtMs).toISOString())}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {/* Attribution footer */}
          <div className="flex items-center justify-between gap-2 border-t border-line bg-raised px-3 py-1.5 text-[11px] text-ink-faint">
            <span>
              {latestEdit
                ? `Updated by ${latestEdit.author.name} · rev ${latestEdit.stateRevision} · ${relativeTime(new Date(latestEdit.updatedAtMs).toISOString())}`
                : `Accepted state · rev ${snapshot.stateRevision}`}
            </span>
            <span>{Object.keys(snapshot.datasets).length} approved dataset(s)</span>
          </div>
        </>
      )}
    </aside>
  );
}
