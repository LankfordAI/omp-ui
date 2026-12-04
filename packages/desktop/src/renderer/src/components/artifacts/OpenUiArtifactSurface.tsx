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
import { backend, displayMessage } from "../../backend";
import { cn } from "../../lib/cn";
import {
  artifactStateToOpenUiInitialState,
  buildOpenUiDatasetToolProvider,
  diffOpenUiStateToArtifactPatch,
} from "../../lib/openui-artifact-bridge";
import { useStore } from "../../store";
import type { OpenUiSurfaceProps } from "../OpenUiSurface";
import { Button } from "../ui";
import type { ArtifactSurfaceStatus } from "./ArtifactSurface";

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
  import("../OpenUiSurface").then((m) => m.OpenUiSurface),
);

export interface OpenUiArtifactSurfaceProps {
  source: { artifactId: string; codeRevisionId: string; dataSnapshotId: string };
  ui: string;
  managed: boolean;
  historical: boolean;
  stateRevision: number;
  userState: ArtifactJsonObject;
  datasets: Record<string, ArtifactJson>;
  className?: string;
  onReload?: () => void;
  onStatusChange?: (status: ArtifactSurfaceStatus) => void;
}

/**
 * Native React surface for kept OpenUI artifacts (ADR-0106 Phase 2 / #1583).
 * Renders directly via lazy-loaded `<OpenUiSurface>` with zero `<webview>` or
 * arbitrary agent JS, staying fully interactive on Desktop, Remote Web, and Android.
 */
export function OpenUiArtifactSurface({
  source,
  ui,
  managed,
  historical,
  stateRevision,
  userState,
  datasets,
  className,
  onReload,
  onStatusChange,
}: OpenUiArtifactSurfaceProps) {
  const [status, setStatus] = useState<ArtifactSurfaceStatus>(managed && !historical ? "saved" : "readOnly");
  const [error, setError] = useState<string | null>(null);
  const [reloadRequired, setReloadRequired] = useState(false);

  const expectedSnapshotRef = useRef(source.dataSnapshotId);
  const expectedStateRevRef = useRef(stateRevision);
  const persistedStateRef = useRef<ArtifactJsonObject>(userState);
  const savingRef = useRef(false);
  const pendingStateRef = useRef<Record<string, unknown> | null>(null);
  const generationRef = useRef(0);
  const statusChangeRef = useRef(onStatusChange);
  statusChangeRef.current = onStatusChange;

  useEffect(() => {
    generationRef.current++;
    expectedSnapshotRef.current = source.dataSnapshotId;
    expectedStateRevRef.current = stateRevision;
    persistedStateRef.current = userState;
    savingRef.current = false;
    pendingStateRef.current = null;
    setError(null);
    setReloadRequired(false);
    setStatus(managed && !historical ? "saved" : "readOnly");
  }, [source.artifactId, source.codeRevisionId, source.dataSnapshotId, stateRevision, userState, managed, historical]);

  useEffect(() => {
    statusChangeRef.current?.(status);
  }, [status]);

  const initialState = useMemo(() => artifactStateToOpenUiInitialState(userState), [userState]);
  const toolProvider = useMemo(() => buildOpenUiDatasetToolProvider(datasets), [datasets]);

  const flushStateQueue = useCallback(() => {
    if (savingRef.current) return;
    const nextState = pendingStateRef.current;
    if (!nextState) return;
    pendingStateRef.current = null;

    const diff = diffOpenUiStateToArtifactPatch(nextState, persistedStateRef.current);
    if (!diff) return;

    const generation = generationRef.current;
    const expectedDataSnapshotId = expectedSnapshotRef.current;
    const expectedStateRevision = expectedStateRevRef.current;
    const prevPersisted = persistedStateRef.current;
    savingRef.current = true;
    persistedStateRef.current = diff.nextPersisted;
    setStatus("saving");
    setError(null);

    void backend
      .artifactPatchUserState({
        artifactId: source.artifactId,
        expectedCodeRevisionId: source.codeRevisionId,
        expectedDataSnapshotId,
        expectedStateRevision,
        set: diff.set,
        ...(diff.remove.length > 0 ? { remove: diff.remove } : {}),
      })
      .then((updated) => {
        if (generationRef.current !== generation) return;
        expectedSnapshotRef.current = updated.currentDataSnapshotId;
        expectedStateRevRef.current = expectedStateRevision + 1;
        savingRef.current = false;
        useStore.getState().invalidateArtifactLibrary();
        if (pendingStateRef.current !== null) {
          flushStateQueue();
        } else {
          setStatus("saved");
        }
      })
      .catch((reason: unknown) => {
        if (generationRef.current !== generation) return;
        persistedStateRef.current = prevPersisted;
        savingRef.current = false;
        pendingStateRef.current = null;
        setError(displayMessage(reason));
        setReloadRequired(true);
        setStatus("not-saved");
      });
  }, [source.artifactId, source.codeRevisionId]);

  const handleStateUpdate = useCallback(
    (nextState: Record<string, unknown>) => {
      if (!managed || historical || reloadRequired) return;
      pendingStateRef.current = nextState;
      flushStateQueue();
    },
    [managed, historical, reloadRequired, flushStateQueue],
  );

  return (
    <div className={cn("flex min-h-0 min-w-0 flex-col", className)} data-openui-artifact-surface>
      {(reloadRequired || error) && (
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-md border border-line bg-surface px-3 py-1.5 text-xs text-ink-dim">
          <span role="alert" className="text-rose">
            {error ?? "Artifact state changed elsewhere; reload to continue editing."}
          </span>
          {onReload && (
            <Button size="xs" onClick={onReload}>
              Reload
            </Button>
          )}
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-auto p-4">
        <Suspense
          fallback={
            <div className="grid h-full min-h-32 place-items-center text-xs text-ink-dim">
              Loading OpenUI surface…
            </div>
          }
        >
          <LazyOpenUiSurface
            response={ui}
            isStreaming={false}
            initialState={initialState}
            onStateUpdate={managed && !historical ? handleStateUpdate : undefined}
            toolProvider={toolProvider}
          />
        </Suspense>
      </div>
    </div>
  );
}
