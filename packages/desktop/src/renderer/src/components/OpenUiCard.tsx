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
import { useShallow } from "zustand/react/shallow";
import {
  ARTIFACT_LIMITS,
  artifactCanonicalJson,
  artifactFailure,
  stripRenderToolIntent,
  validateArtifactJson,
  type ArtifactJson,
  type ArtifactJsonObject,
  type ArtifactSourceLookup,
} from "@omp-ui/core/artifacts";
import { extractStreamingOpenUi, parseOpenUiArgs } from "@omp-ui/core/openui-contract";
import { backend, displayMessage } from "../backend";
import type { ToolItem } from "../lib/transcript";
import {
  artifactStateToOpenUiInitialState,
  buildOpenUiDatasetToolProvider,
  diffOpenUiStateToArtifactPatch,
} from "../lib/openui-artifact-bridge";
import { linkify } from "./Markdown";
import { canDispatchOpenUiAction, formatOpenUiActionPrompt } from "../lib/openui-actions";
import { useStore } from "../store";
import { findOwner } from "../store/slices/view";
import { ArtifactContractDiff } from "./artifacts/ArtifactContractDiff";
import { Slab } from "./ToolCard";
import { Button, IconButton, IconClose, Modal, ProgressSweep } from "./ui";
import type { OpenUiSurfaceProps } from "./OpenUiSurface";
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

function ExpandGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden>
      <path d="M8.5 2.5h3v3M11.5 2.5L7.8 6.2M5.5 11.5h-3v-3M2.5 11.5l3.7-3.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function SourceGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden>
      <path d="M4.8 4.2L2 7l2.8 2.8M9.2 4.2L12 7l-2.8 2.8M7.8 2.8L6.2 11.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function RunningSweep() {
  return (
    <div className="flex items-center gap-2 animate-rise">
      <span className="text-xs text-ink-faint">Running</span>
      <div className="flex-1">
        <ProgressSweep tone="copper" />
      </div>
    </div>
  );
}

function OpenUiArtifactActions({
  item,
  tabId,
  title,
  onResolvedDraft,
  onKept,
}: {
  item: ToolItem;
  tabId: string;
  title: string;
  onResolvedDraft: (draft: { draftId: string; stateRevision: number } | null) => void;
  onKept: (kept: boolean) => void;
}) {
  const isGuest = useStore((s) => s.state?.guestSession != null);
  const enabled = useStore((s) => s.state?.artifactLibraryEnabled === true);
  const { ownerPresent, native, sessionId } = useStore(
    useShallow((s) => {
      const owner = findOwner(s.state, tabId);
      return {
        ownerPresent: owner !== undefined,
        native: owner?.instanceId === null && owner.record.mode === "rpc-ui",
        sessionId: owner?.record.sessionId ?? null,
      };
    }),
  );
  const revision = useStore((s) => s.artifactLibraryRevision);
  const [lookup, setLookup] = useState<ArtifactSourceLookup | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [titling, setTitling] = useState(false);
  const [keepTitle, setKeepTitle] = useState(title);
  const resolution = useRef(0);

  useEffect(() => {
    let canceled = false;
    const generation = ++resolution.current;
    if (!enabled || !native || item.status !== "done") {
      onResolvedDraft(null);
      return;
    }
    void (async () => {
      let sourceHash = item.artifactDraft?.sourceHash;
      if (!sourceHash) {
        const hashableArgs = stripRenderToolIntent(item.args);
        validateArtifactJson(hashableArgs);
        const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(artifactCanonicalJson(hashableArgs)));
        sourceHash = [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, "0")).join("");
      }
      if (!ownerPresent) return;
      const next = await backend.artifactResolveSource({
        tabId,
        sessionId,
        toolCallId: item.toolCallId || null,
        sourceHash,
        ...(item.artifactDraft ? { draftId: item.artifactDraft.draftId } : {}),
      });
      if (canceled || generation !== resolution.current) return;
      setLookup(next);
      setError(null);
      if (next.status === "draft") {
        onKept(false);
        onResolvedDraft({ draftId: next.draft.draftId, stateRevision: next.draft.stateRevision });
      } else if (next.status === "kept") {
        onKept(true);
        onResolvedDraft(null);
      } else {
        onKept(false);
        onResolvedDraft(null);
      }
    })().catch((reason: unknown) => {
      if (!canceled && generation === resolution.current) setError(displayMessage(reason));
    });
    return () => {
      canceled = true;
    };
  }, [enabled, native, ownerPresent, sessionId, item.args, item.artifactDraft, item.status, item.toolCallId, tabId, revision, onResolvedDraft, onKept]);

  const keep = async (accept: boolean): Promise<void> => {
    if (lookup?.status !== "draft") return;
    resolution.current++;
    setBusy(true);
    setError(null);
    try {
      const draft = lookup.draft;
      const kept = accept && lookup.candidate
        ? await backend.artifactAcceptRevision({ draftId: draft.draftId, expectedCodeRevisionId: lookup.candidate.expectedCodeRevisionId })
        : await backend.artifactKeep({ draftId: draft.draftId, title: keepTitle.trim() || title });
      resolution.current++;
      onKept(true);
      onResolvedDraft(null);
      setLookup({ status: "kept", artifact: kept });
      useStore.getState().invalidateArtifactLibrary();
    } catch (reason) {
      setError(
        artifactFailure(reason)?.error === "over-limit"
          ? "Library is over its size limit — free space in Artifacts → Data or History, then try again."
          : displayMessage(reason),
      );
    } finally {
      setBusy(false);
    }
  };

  if (isGuest) return null;
  if (!enabled) {
    return item.args && typeof item.args === "object" && "artifact" in item.args ? (
      <p className="mt-2 flex flex-wrap items-center gap-2 text-xs text-ink-dim">
        <span>Managed state is disabled. Enable Artifact library in Settings → Artifacts on the owning host.</span>
        <Button size="xs" variant="ghost" onClick={() => useStore.getState().openSettings("artifacts")}>Open Settings</Button>
      </p>
    ) : null;
  }
  if (!native) {
    return item.args && typeof item.args === "object" && "artifact" in item.args ? (
      <p className="mt-2 text-xs text-ink-dim">Open this artifact on its owning host to keep it or use managed state. Joined-owner actions are not supported.</p>
    ) : null;
  }
  if (lookup === null) {
    return error ? <p role="alert" className="mt-2 text-xs text-rose">{error}</p> : null;
  }

  const showPersistentDraftBar = lookup.status === "draft" && (lookup.draft.managed || lookup.candidate !== undefined);

  return (
    <>
      {lookup.status === "kept" && (
        <div data-artifact-kept-bar className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-md border border-line bg-surface/70 px-2.5 py-1 text-xs text-ink-dim">
          <span>Kept in Artifacts library</span>
          <Button size="xs" onClick={() => useStore.getState().openArtifacts({ artifactId: lookup.artifact.artifactId })}>
            Open in library
          </Button>
        </div>
      )}
      {lookup.status === "draft" && !showPersistentDraftBar && (
        <div className="mt-2 flex flex-wrap items-center justify-end gap-1.5 text-xs">
          {titling ? (
            <>
              <label className="flex items-center gap-1">
                <span className="sr-only">Artifact title</span>
                <input
                  autoFocus
                  type="text"
                  maxLength={ARTIFACT_LIMITS.titleChars}
                  value={keepTitle}
                  onChange={(event) => setKeepTitle(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") { event.preventDefault(); setTitling(false); void keep(false); }
                    if (event.key === "Escape") { event.preventDefault(); setTitling(false); }
                  }}
                  className="w-48 min-w-0 rounded border border-line bg-surface px-2 py-0.5 text-xs text-ink outline-none focus-visible:border-ink-mid"
                  aria-label="Artifact title"
                />
              </label>
              <Button size="xs" variant="solid" disabled={busy} onClick={() => { setTitling(false); void keep(false); }}>Confirm</Button>
              <Button size="xs" variant="ghost" disabled={busy} onClick={() => setTitling(false)}>Cancel</Button>
            </>
          ) : (
            <Button size="xs" variant="ghost" disabled={busy} onClick={() => { setKeepTitle(title); setTitling(true); }}>
              Keep
            </Button>
          )}
        </div>
      )}
      {showPersistentDraftBar && lookup.status === "draft" && (
        <div data-artifact-draft-bar className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-md border border-line bg-raised/70 px-2.5 py-1.5 text-xs">
          <div className="min-w-0 flex-1 space-y-0.5 text-ink-dim">
            <p className="font-medium text-ink">
              {lookup.candidate
                ? lookup.candidate.stale
                  ? "Draft candidate · Stale base"
                  : lookup.candidate.compatible
                    ? "Draft candidate · Compatible contract"
                    : "Draft candidate · Contract changed"
                : "Managed OpenUI draft — not yet kept in library"}
            </p>
            {lookup.candidate && (
              <p>
                {lookup.candidate.stale
                  ? "Based on older accepted code. Keep as new in the source session, or reference the current version to discuss another candidate."
                  : lookup.candidate.compatible
                    ? "Same declared data contract, not a verified migration. Accepting code retains the existing saved state and datasets."
                    : "Different declared data contract. Keep as new; existing data will not be migrated."}
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {titling ? (
              <>
                <label className="flex items-center gap-1">
                  <span className="sr-only">Artifact title</span>
                  <input
                    autoFocus
                    type="text"
                    maxLength={ARTIFACT_LIMITS.titleChars}
                    value={keepTitle}
                    onChange={(event) => setKeepTitle(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") { event.preventDefault(); setTitling(false); void keep(false); }
                      if (event.key === "Escape") { event.preventDefault(); setTitling(false); }
                    }}
                    className="w-48 min-w-0 rounded border border-line bg-surface px-2 py-0.5 text-xs text-ink outline-none focus-visible:border-ink-mid"
                    aria-label="Artifact title"
                  />
                </label>
                <Button size="xs" variant="solid" disabled={busy} onClick={() => { setTitling(false); void keep(false); }}>Confirm</Button>
                <Button size="xs" variant="ghost" disabled={busy} onClick={() => setTitling(false)}>Cancel</Button>
              </>
            ) : lookup.candidate ? (
              <>
                {lookup.candidate.compatible && !lookup.candidate.stale && (
                  <Button size="xs" variant="solid" disabled={busy} onClick={() => void keep(true)}>Accept revision</Button>
                )}
                <Button size="xs" disabled={busy} onClick={() => void keep(false)}>Keep as new</Button>
              </>
            ) : (
              <Button size="xs" variant="solid" disabled={busy} onClick={() => { setKeepTitle(title); setTitling(true); }}>Keep</Button>
            )}
          </div>
          {lookup.candidate && (
            <details open={!lookup.candidate.compatible} className="w-full pt-1 text-xs text-ink-dim">
              <summary className="cursor-pointer">Contract changes</summary>
              <div className="mt-1 break-words"><ArtifactContractDiff current={lookup.candidate.currentDefinition} candidate={lookup.candidate.definition} /></div>
            </details>
          )}
        </div>
      )}
      {lookup.status === "missing" && <p className="mt-2 text-xs text-ink-dim">The exact source session is unavailable. Kept code and data remain available.</p>}
      {lookup.status === "deleted" && <p className="mt-2 text-xs text-ink-dim">This artifact was deleted. Its source remains in the transcript.</p>}
      {error && <p role="alert" className="mt-2 text-xs text-rose">{error}</p>}
    </>
  );
}

export function OpenUiCard({ item, tabId }: { item: ToolItem; tabId?: string }) {
  const [showSource, setShowSource] = useState(false);
  const [copied, setCopied] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [draftStateError, setDraftStateError] = useState<string | null>(null);
  const [resolvedDraft, setResolvedDraft] = useState<{ draftId: string; stateRevision: number } | null>(null);
  const [draftDatasets, setDraftDatasets] = useState<Record<string, ArtifactJson> | null>(null);
  const [kept, setKept] = useState(false);
  const sendingRef = useRef(false);
  const draftStateRevRef = useRef(0);
  const lastPersistedStateRef = useRef<ArtifactJsonObject>({});
  const draftSavingRef = useRef(false);
  const pendingDraftStateRef = useRef<Record<string, unknown> | null>(null);

  const isStreaming = item.status === "running";
  const parsedCompleted = useMemo(
    () => (item.status === "done" ? parseOpenUiArgs(item.args) : null),
    [item.status, item.args],
  );
  const managedSpec = parsedCompleted?.ok ? parsedCompleted.args.artifact : undefined;

  useEffect(() => {
    if (resolvedDraft) {
      draftStateRevRef.current = resolvedDraft.stateRevision;
      draftSavingRef.current = false;
      pendingDraftStateRef.current = null;
      setDraftStateError(null);
    }
  }, [resolvedDraft]);

  useEffect(() => {
    lastPersistedStateRef.current = managedSpec?.initialState ?? {};
  }, [managedSpec]);
  const initialState = useMemo(
    () => artifactStateToOpenUiInitialState(managedSpec?.initialState),
    [managedSpec],
  );

  const needsDraftDatasets = managedSpec?.datasets.some((d) => !("value" in d)) ?? false;

  useEffect(() => {
    let canceled = false;
    setDraftDatasets(null);
    if (!resolvedDraft || !needsDraftDatasets) return;
    const draftId = resolvedDraft.draftId;
    void backend.artifactReadDraftData({ draftId })
      .then((result) => {
        if (!canceled) setDraftDatasets(result.datasets);
      })
      .catch(() => { /* Optional enhancement: inline-only provider remains. */ });
    return () => {
      canceled = true;
    };
  }, [resolvedDraft, needsDraftDatasets]);

  const toolProvider = useMemo(() => {
    if (!managedSpec?.datasets.length) return null;
    const map: Record<string, ArtifactJson> = {};
    for (const d of managedSpec.datasets) {
      if ("value" in d && d.value !== undefined) map[d.id] = d.value;
    }
    if (draftDatasets !== null) Object.assign(map, draftDatasets);
    return buildOpenUiDatasetToolProvider(map);
  }, [managedSpec, draftDatasets]);

  const flushDraftStateQueue = useCallback(() => {
    if (!resolvedDraft || kept || !managedSpec || draftSavingRef.current) return;
    const nextState = pendingDraftStateRef.current;
    if (!nextState) return;
    pendingDraftStateRef.current = null;

    const diff = diffOpenUiStateToArtifactPatch(nextState, lastPersistedStateRef.current);
    if (!diff) return;
    const expectedStateRevision = draftStateRevRef.current;
    const prevPersisted = lastPersistedStateRef.current;
    draftSavingRef.current = true;
    lastPersistedStateRef.current = diff.nextPersisted;
    void backend
      .artifactPatchDraftState({
        draftId: resolvedDraft.draftId,
        expectedStateRevision,
        set: diff.set,
        ...(diff.remove.length > 0 ? { remove: diff.remove } : {}),
      })
      .then((updated) => {
        draftStateRevRef.current = updated.stateRevision;
        draftSavingRef.current = false;
        setDraftStateError(null);
        if (pendingDraftStateRef.current !== null) {
          flushDraftStateQueue();
        }
      })
      .catch((reason: unknown) => {
        lastPersistedStateRef.current = prevPersisted;
        draftSavingRef.current = false;
        pendingDraftStateRef.current = null;
        setDraftStateError(displayMessage(reason));
      });
  }, [resolvedDraft, kept, managedSpec]);

  const handleDraftStateUpdate = useCallback(
    (nextState: Record<string, unknown>) => {
      if (!resolvedDraft || kept || !managedSpec) return;
      pendingDraftStateRef.current = nextState;
      flushDraftStateQueue();
    },
    [resolvedDraft, kept, managedSpec, flushDraftStateQueue],
  );
  const handleContinue = useCallback(
    async (event: Parameters<NonNullable<OpenUiSurfaceProps["onContinueConversation"]>>[0]) => {
      const store = useStore.getState();
      const owner = tabId !== undefined ? findOwner(store.state, tabId) : undefined;
      const rpc = tabId !== undefined ? store.rpc[tabId] : undefined;
      const exited = tabId !== undefined ? store.exited[tabId] !== undefined : false;

      const verdict = canDispatchOpenUiAction({
        tabId,
        isGuest: store.state?.guestSession != null,
        isStreaming,
        itemStatus: item.status,
        sending: sendingRef.current,
        record: owner?.record,
        rpc,
        exited,
      });

      if (!verdict.ok) {
        setNotice(verdict.reason);
        return;
      }

      sendingRef.current = true;
      setNotice(null);
      try {
        const text = formatOpenUiActionPrompt(event);
        const accepted = await store.sendPrompt(tabId!, text, "prompt");
        if (!accepted) {
          setNotice("Could not send action to this session.");
        }
      } catch (err) {
        setNotice(err instanceof Error ? err.message : "Could not send action to this session.");
      } finally {
        sendingRef.current = false;
      }
    },
    [tabId, isStreaming, item.status],
  );

  const handleCopySource = useCallback(async (source: string) => {
    try {
      await navigator.clipboard?.writeText(source);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setNotice("Could not copy OpenUI source to clipboard.");
    }
  }, []);

  if (item.status === "running") {
    const partial = extractStreamingOpenUi(item.args);
    if (partial.ui === null) {
      return <RunningSweep />;
    }
    return (
      <div className="group relative animate-rise" data-openui-card>
        <Suspense fallback={<RunningSweep />}>
          <LazyOpenUiSurface
            response={partial.ui}
            isStreaming={true}
            onContinueConversation={handleContinue}
            onNotice={setNotice}
          />
        </Suspense>
        <div className="mt-1.5">
          <RunningSweep />
        </div>
        {notice !== null && (
          <div role="status" className="mt-1.5 flex items-center justify-between gap-2 rounded-md border border-line bg-surface px-2.5 py-1 text-xs text-ink-dim">
            <span>{notice}</span>
            <IconButton label="Dismiss notice" onClick={() => setNotice(null)}>
              <IconClose />
            </IconButton>
          </div>
        )}
      </div>
    );
  }

  if (item.status === "error" || item.status === "cancelled" || item.status === "aborted") {
    const text = item.resultText?.trim() || (item.status === "error" ? "OpenUI card failed." : "OpenUI card cancelled.");
    return (
      <Slab className="max-h-48 animate-rise" tone={item.status === "error" ? "rose" : "neutral"}>
        {linkify(text)}
      </Slab>
    );
  }

  const parsed = parseOpenUiArgs(item.args);
  if (!parsed.ok) {
    return (
      <Slab className="max-h-48 animate-rise" tone="rose">
        {linkify(parsed.reason)}
      </Slab>
    );
  }

  const title = parsed.args.title ?? "Interactive view";
  const source = parsed.args.ui;

  return (
    <div className="group relative animate-rise" data-openui-card>
      <Suspense fallback={<RunningSweep />}>
        <LazyOpenUiSurface
          response={source}
          isStreaming={false}
          initialState={initialState}
          onStateUpdate={managedSpec ? handleDraftStateUpdate : undefined}
          toolProvider={toolProvider}
          onContinueConversation={handleContinue}
          onNotice={setNotice}
        />
      </Suspense>
      {tabId !== undefined && (
        <OpenUiArtifactActions
          item={item}
          tabId={tabId}
          title={title}
          onResolvedDraft={setResolvedDraft}
          onKept={setKept}
        />
      )}

      <div className="pointer-events-none absolute inset-x-0 top-1.5 flex justify-end px-1.5">
        <div className="pointer-events-auto flex max-w-[calc(100vw-2rem)] flex-wrap items-center gap-1 rounded-md border border-line bg-overlay/85 px-1 py-0.5 opacity-0 backdrop-glass transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100">
          <IconButton
            label={showSource ? "Hide source" : "View source"}
            onClick={() => setShowSource((v) => !v)}
          >
            <SourceGlyph />
          </IconButton>
          <IconButton
            label="Expand to full view"
            onClick={() => setExpanded(true)}
          >
            <ExpandGlyph />
          </IconButton>
        </div>
      </div>

      {showSource && (
        <div className="mt-2 rounded-md border border-line bg-surface p-2">
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-ink-faint">OpenUI source</span>
            <button
              type="button"
              onClick={() => void handleCopySource(source)}
              className="rounded border border-line bg-overlay px-2 py-0.5 text-[11px] text-ink hover:bg-hover"
            >
              {copied ? "Copied" : "Copy source"}
            </button>
          </div>
          <pre
            data-selectable
            className="max-h-64 overflow-auto whitespace-pre-wrap break-words font-mono text-xs text-ink-dim"
          >
            {source}
          </pre>
        </div>
      )}

      {notice !== null && (
        <div role="status" className="mt-1.5 flex items-center justify-between gap-2 rounded-md border border-line bg-surface px-2.5 py-1 text-xs text-ink-dim">
          <span>{notice}</span>
          <IconButton label="Dismiss notice" onClick={() => setNotice(null)}>
            <IconClose />
          </IconButton>
        </div>
      )}
      {draftStateError !== null && (
        <div role="alert" className="mt-1.5 flex items-center justify-between gap-2 rounded-md border border-rose/40 bg-rose/10 px-2.5 py-1 text-xs text-rose">
          <span>{draftStateError}</span>
          <IconButton label="Dismiss error" onClick={() => setDraftStateError(null)}>
            <IconClose />
          </IconButton>
        </div>
      )}

      {expanded && (
        <Modal onClose={() => setExpanded(false)} width="w-[min(64rem,calc(100vw-2rem))]" className="flex flex-col p-4">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h3 className="truncate text-sm font-medium text-ink">{title}</h3>
            <IconButton label="Close dialog" onClick={() => setExpanded(false)}>
              <IconClose />
            </IconButton>
          </div>
          <div className="min-h-0 flex-1 overflow-auto">
            <Suspense fallback={<RunningSweep />}>
              <LazyOpenUiSurface
                response={source}
                isStreaming={false}
                initialState={initialState}
                onStateUpdate={managedSpec ? handleDraftStateUpdate : undefined}
                toolProvider={toolProvider}
                onContinueConversation={handleContinue}
                onNotice={setNotice}
              />
            </Suspense>
          </div>
        </Modal>
      )}
    </div>
  );
}
