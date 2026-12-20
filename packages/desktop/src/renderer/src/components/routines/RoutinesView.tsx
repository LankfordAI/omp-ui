import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  duplicateRoutineInput,
  routineFailureStreaks,
  type RoutineRecord,
  type RoutineRunRow,
} from "@omp-ui/core/routine";
import { cronPreset } from "@omp-ui/core/scheduled-prompt";
import type { CatalogModelOption } from "@omp-ui/core/types";
import { displayMessage } from "../../backend";
import { cn } from "../../lib/cn";
import { relativeTime } from "../../lib/format";
import { useCompactShell, useRemoteSurface } from "../../lib/responsive";
import { findInstance, findRecord, useStore, type RoutineDraftArtifactSeed } from "../../store";
import { Button, Chip, ConfirmDialog, Empty, IconButton, IconClose, IconPlus, Panel, Switch } from "../ui";
import { scheduleHostId } from "../agents/ScheduleOwner";
import { ScheduleGalleryRow, scheduleRows, visibleScheduleRows } from "../agents/ScheduleRows";
import { RoutineEditor } from "./RoutineEditor";
import { RoutineInspector } from "./RoutineInspector";
import { RoutinesHostMenu } from "./RoutinesHostMenu";
import {
  describeSchedule,
  formatRunDuration,
  formatRunSpend,
  formatWhen,
  isLiveRunOutcome,
  liveRoutineRuns,
  outcomeDisplay,
  passiveDriftCount,
  reasonLabel,
  resolveRunSpend,
  routineQuickRunNeedsConfirm,
  runsOf,
  type RoutineFilter,
  type RoutineSort,
} from "./routine-format";

/**
 * What the wide pane shows: an inspected routine's drawer, the full editor for
 * a saved routine or a new draft, or nothing (the gallery alone). A row/card
 * click opens the editor directly; the drawer is reached via a row's Inspect
 * button, transcript review links, or the waiting-approval attention strip.
 * Compact mode folds "routine" into the editor drill-down it always had.
 */
type Selection = { kind: "routine"; id: string } | { kind: "editor"; id: string } | { kind: "new" } | null;
type LocalPendingDiscard =
  | { kind: "back" }
  | { kind: "new" }
  | { kind: "focus"; id: string }
  | { kind: "open-session"; tabId: string }
  | { kind: "guided" };

interface PendingQuickRun {
  instanceId: string | null;
  id: string;
  name: string;
  paused: boolean;
  preScript: string;
  postScript: string;
  changedNotice: boolean;
}

interface PendingCancelRun {
  instanceId: string | null;
  run: RoutineRunRow;
  routineName: string;
  hasPostHook: boolean;
}

const LAYOUT_STORAGE_KEY = "omp-ui:routines-layout";

type GalleryLayout = "grid" | "list";

function readInitialLayout(): GalleryLayout {
  try {
    return localStorage.getItem(LAYOUT_STORAGE_KEY) === "grid" ? "grid" : "list";
  } catch {
    return "list";
  }
}

const WEEKDAY_LETTERS = ["S", "M", "T", "W", "T", "F", "S"];

/**
 * The full-pane Routines gallery (ADR-0100 §11.1, amended §8, issues #1249,
 * #1306), built on the Artifacts page's design: host-selectable header, search
 * + filter pills + sort over a Grid|List switcher. A row or card click opens
 * `RoutineEditor` directly; `RoutineInspector` is reached via a row's Inspect
 * button, transcript review links, or the waiting-approval attention strip, and
 * exiting the editor returns to the plain gallery. Local requests ride this
 * host's `routines:*` channels; remote requests ride `remote-instance:request`
 * to the selected joined host.
 */
export function RoutinesView() {
  const remoteSurface = useRemoteSurface();
  const compact = useCompactShell() || remoteSurface;
  const backendState = useStore((s) => s.state);
  const instanceId = useStore((s) => s.routinesInstanceId);
  const localRoutinesState = useStore((s) => s.routinesState);
  const remoteRoutinesState = useStore((s) =>
    s.routinesInstanceId === null ? null : (s.routinesByInstance[s.routinesInstanceId] ?? null),
  );
  const loadError = useStore((s) =>
    s.routinesInstanceId === null ? null : (s.routinesLoadError[s.routinesInstanceId] ?? null),
  );
  const loading = useStore((s) =>
    s.routinesInstanceId === null ? false : (s.routinesLoading[s.routinesInstanceId] ?? false),
  );
  const closeRoutines = useStore((s) => s.closeRoutines);
  const requestCloseRoutines = useStore((s) => s.requestCloseRoutines);
  const setRoutineEditorDirty = useStore((s) => s.setRoutineEditorDirty);
  const pendingRoutineDiscard = useStore((s) => s.pendingRoutineDiscard);
  const clearPendingRoutineDiscard = useStore((s) => s.clearPendingRoutineDiscard);
  const confirmPendingRoutineDiscard = useStore((s) => s.confirmPendingRoutineDiscard);
  const refreshRoutines = useStore((s) => s.refreshRoutines);
  const createRoutine = useStore((s) => s.createRoutine);
  const updateRoutine = useStore((s) => s.updateRoutine);
  const runRoutineNow = useStore((s) => s.runRoutineNow);
  const stopRoutineRun = useStore((s) => s.stopRoutineRun);
  const rpc = useStore((s) => s.rpc);
  const reportError = useStore((s) => s.reportError);
  const readChatModels = useStore((s) => s.readChatModels);
  const reconnectRemoteInstance = useStore((s) => s.reconnectRemoteInstance);
  const openSettings = useStore((s) => s.openSettings);
  const openSession = useStore((s) => s.openSession);
  const startGuidedRoutine = useStore((s) => s.startGuidedRoutine);
  const [selection, setSelection] = useState<Selection>(null);
  const [drilled, setDrilled] = useState(false);
  const [newDraftSeed, setNewDraftSeed] = useState<RoutineDraftArtifactSeed | null>(null);
  const [newDraftKey, setNewDraftKey] = useState(0);
  const [editorDirty, setEditorDirty] = useState(false);
  const [localPendingDiscard, setLocalPendingDiscard] = useState<LocalPendingDiscard | null>(null);
  const [models, setModels] = useState<readonly CatalogModelOption[]>([]);
  const [layout, setLayout] = useState<GalleryLayout>(readInitialLayout);
  const [searchInput, setSearchInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [filter, setFilter] = useState<RoutineFilter>("all");
  const [sort, setSort] = useState<RoutineSort>("next");
  const [pendingCreated, setPendingCreated] = useState<{ instanceId: string | null; record: RoutineRecord } | null>(null);
  const [duplicatingId, setDuplicatingId] = useState<string | null>(null);
  const [startingGuided, setStartingGuided] = useState(false);
  const [pendingQuickRun, setPendingQuickRun] = useState<PendingQuickRun | null>(null);
  const [pendingCancelRun, setPendingCancelRun] = useState<PendingCancelRun | null>(null);
  const [stoppingTabIds, setStoppingTabIds] = useState<ReadonlySet<string>>(() => new Set());
  const stoppingTabIdsRef = useRef<ReadonlySet<string>>(stoppingTabIds);
  stoppingTabIdsRef.current = stoppingTabIds;
  const activeInstanceRef = useRef(instanceId);
  activeInstanceRef.current = instanceId;
  const navGenRef = useRef(0);

  const remoteInstance = instanceId === null ? null : (findInstance(backendState, instanceId) ?? null);
  const remoteStatus = remoteInstance?.status ?? null;
  const state = instanceId === null ? localRoutinesState : remoteRoutinesState;

  // Switching hosts clears selection and query state so nothing crosses hosts
  // looking empty; the Grid|List layout is a display preference and persists.
  useEffect(() => {
    navGenRef.current += 1;
    setPendingCreated(null);
    setDuplicatingId(null);
    setPendingQuickRun(null);
    setPendingCancelRun(null);
    setSelection(null);
    setDrilled(false);
    setNewDraftSeed(null);
    setEditorDirty(false);
    setLocalPendingDiscard(null);
    setSearchInput("");
    setDebouncedQuery("");
    setFilter("all");
    setSort("next");
  }, [instanceId]);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(searchInput), 150);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const setPersistedLayout = (next: GalleryLayout): void => {
    setLayout(next);
    try {
      localStorage.setItem(LAYOUT_STORAGE_KEY, next);
    } catch {
      // ignore storage failures
    }
  };

  // Re-fetch when a remote host transitions back into joined status.
  const prevStatusRef = useRef<{ id: string | null; status: string | null }>({
    id: instanceId,
    status: remoteStatus,
  });
  useEffect(() => {
    const prev = prevStatusRef.current;
    prevStatusRef.current = { id: instanceId, status: remoteStatus };
    if (instanceId !== null && prev.id === instanceId && prev.status !== "joined" && remoteStatus === "joined") {
      void refreshRoutines(instanceId);
    }
  }, [instanceId, remoteStatus, refreshRoutines]);

  // Load the active host's model catalog (reset first so stale models never linger across hosts).
  useEffect(() => {
    if (instanceId !== null && remoteStatus !== "joined") {
      setModels([]);
      return;
    }
    let cancelled = false;
    setModels([]);
    void readChatModels(instanceId)
      .then((snapshot) => {
        if (!cancelled) setModels(snapshot.models);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [instanceId, remoteStatus, readChatModels]);

  // A remote instance id is not an agent host id. Never project the local
  // schedules into a joined (or disconnected, cached) Routine gallery.
  const owner = instanceId === null ? backendState : remoteInstance;
  const ownerId = useMemo(() => {
    if (!backendState?.persistentAgentsEnabled) return null;
    const id = scheduleHostId(owner);
    if (instanceId === null || !id) return id;
    // Match the store's canonical route. A duplicate host identity must not
    // send commands to another instance (including this computer).
    if (scheduleHostId(backendState) === id) return null;
    return backendState.remoteInstances.find(instance => scheduleHostId(instance) === id)?.id === instanceId ? id : null;
  }, [backendState, owner, instanceId]);
  const agentPage = useStore(s => ownerId ? s.agentsByHost[ownerId] : undefined);
  const page = agentPage?.hostId === ownerId ? agentPage : undefined;
  const schedules = useMemo(() => scheduleRows(page), [page]);
  // A transfer can reach the two renderer snapshots in either order. Hide
  // the retained source even before its own host publishes the new gallery.
  const linked = useMemo(() => new Set(page?.schedules.flatMap(s => s.routineId ? [s.routineId] : [])), [page]);
  const routines = useMemo(() => state && linked.size ? state.routines.filter(r => !linked.has(r.id)) : state?.routines ?? [], [state, linked]);
  const runs = useMemo(() => state && linked.size ? state.runs.filter(r => !linked.has(r.routineId)) : state?.runs ?? [], [state, linked]);
  useEffect(() => {
    if (selection && selection.kind !== "new" && linked.has(selection.id)) {
      setSelection(null);
      setDrilled(false);
    }
    if (pendingQuickRun && linked.has(pendingQuickRun.id)) setPendingQuickRun(null);
  }, [linked, selection, pendingQuickRun]);
  const totalCount = routines.length + schedules.length;
  const hostLabel =
    instanceId === null
      ? (state?.machineLabel ?? "this computer")
      : (remoteInstance?.nickname ?? state?.machineLabel ?? instanceId);

  const unsupported =
    instanceId !== null &&
    typeof loadError === "string" &&
    loadError.startsWith("unknown channel");
  const disconnected = instanceId !== null && remoteStatus !== "joined";
  const hostEnabled =
    instanceId === null
      ? (state?.enabled ?? backendState?.routinesEnabled === true)
      : (state?.enabled ?? remoteInstance?.routinesEnabled === true);
  const hostDisabled = !disconnected && !unsupported && !hostEnabled;
  const readOnly = disconnected || unsupported || hostDisabled;
  const canCreate = !readOnly;
  const isLocalHost = instanceId === null;
  const canStartGuided = isLocalHost && canCreate && !startingGuided;
  const guidedDisabledTitle = !isLocalHost
    ? "Guided routines open a local Chat and create routines on this computer."
    : undefined;

  const routineFocusId = useStore((s) => s.routineFocusId);
  const clearRoutineFocus = useStore((s) => s.clearRoutineFocus);

  // "Schedule refresh…" from Artifacts (ADR-0101 / #1307): copy into local state
  // before clearing the store so store clears never wipe pre-filled draft fields.
  const routineDraftArtifact = useStore((s) => s.routineDraftArtifact);
  const clearRoutineDraftArtifact = useStore((s) => s.clearRoutineDraftArtifact);
  useEffect(() => {
    if (routineDraftArtifact === null || instanceId !== null) return;
    setNewDraftSeed(routineDraftArtifact);
    setSelection({ kind: "new" });
    setDrilled(true);
    clearRoutineDraftArtifact();
  }, [routineDraftArtifact, instanceId, clearRoutineDraftArtifact]);

  // Guarded lookups: a remote removal prunes the record and closes whatever
  // showed it; the drawer never holds the record itself.
  const inspected: RoutineRecord | null =
    selection?.kind === "routine" ? (routines.find((r) => r.id === selection.id) ?? null) : null;
  const editing: RoutineRecord | null =
    selection?.kind === "new"
      ? null
      : selection !== null
        ? (routines.find((r) => r.id === selection.id) ??
          (pendingCreated !== null &&
          pendingCreated.instanceId === instanceId &&
          pendingCreated.record.id === selection.id && !linked.has(selection.id)
            ? pendingCreated.record
            : null))
        : null;
  const waitingRuns = useMemo(() => runs.filter((r) => r.outcome === "waiting-approval"), [runs]);
  const liveRuns = useMemo(() => liveRoutineRuns(runs), [runs]);
  const runningRuns = useMemo(() => liveRuns.filter((r) => r.outcome === "running"), [liveRuns]);
  const liveRunByRoutineId = useMemo(() => {
    const map = new Map<string, RoutineRunRow>();
    for (const run of liveRuns) {
      if (!map.has(run.routineId)) map.set(run.routineId, run);
    }
    return map;
  }, [liveRuns]);
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (liveRuns.length === 0) return;
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [liveRuns.length > 0]);
  // The wide pane drills into the full editor only from an explicit entry:
  // "new" (draft) or "editor" (reached by direct row/card click, the drawer's
  // "Edit full routine →", or a row Inspect → Edit).
  const editorOpen = selection !== null && (selection.kind === "new" || selection.kind === "editor");
  const waitingCount = waitingRuns.length;
  const enabledCount = routines.filter((r) => r.enabled).length + schedules.filter(s => s.current.enabled).length;
  const waitingTotal = waitingCount + schedules.filter(s => s.item.state === "waiting").length;
  const failureStreaks = useMemo(() => routineFailureStreaks(runs), [runs]);
  const failedCount = useMemo(
    () => routines.filter((r) => (failureStreaks.get(r.id) ?? 0) > 0).length,
    [routines, failureStreaks],
  );
  const failedTotal = failedCount + schedules.filter(s => s.item.state === "blocked" || s.item.state === "unknown").length;
  const filterPills: readonly { id: RoutineFilter; label: string }[] = [
    { id: "all", label: "All" },
    { id: "enabled", label: "Enabled" },
    { id: "paused", label: "Paused" },
    {
      id: "waiting",
      label: waitingTotal > 0 ? `Waiting approval (${waitingTotal})` : "Waiting approval",
    },
    {
      id: "failed",
      label: failedTotal > 0 ? `Failed (${failedTotal})` : "Failed",
    },
    { id: "refresh", label: "Refresh" },
  ];
  const visible = useMemo(
    () => visibleScheduleRows(routines, runs, schedules, { query: debouncedQuery, filter, sort }),
    [routines, runs, schedules, debouncedQuery, filter, sort],
  );
  const unfilteredAll = filter === "all" && !debouncedQuery;
  const showAttentionStrip = unfilteredAll && waitingCount > 0;


  useEffect(() => {
    if (pendingCreated === null) return;
    const arrived = routines.some((r) => r.id === pendingCreated.record.id);
    const stillSelected =
      selection !== null && selection.kind !== "new" && selection.id === pendingCreated.record.id;
    if (arrived || !stillSelected || pendingCreated.instanceId !== instanceId) {
      setPendingCreated(null);
    }
  }, [pendingCreated, routines, selection, instanceId]);
  const pick = (next: Selection): void => {
    navGenRef.current += 1;
    if (next?.kind !== "new") setNewDraftSeed(null);
    setSelection(next);
    setDrilled(next !== null);
  };

  const openEditorFor = (id: string): void => {
    navGenRef.current += 1;
    setNewDraftSeed(null);
    setSelection({ kind: remoteSurface ? "routine" : "editor", id });
    setDrilled(true);
  };

  const setEnabled = (routine: RoutineRecord, enabled: boolean): void => {
    updateRoutine(routine.id, { enabled }, instanceId).catch((err: unknown) => reportError(err));
  };

  const runNowFromRow = (routine: RoutineRecord): void => {
    runRoutineNow(routine.id, instanceId).catch((err: unknown) => reportError(err));
  };

  const requestQuickRun = (routine: RoutineRecord): void => {
    if (readOnly) return;
    if (routineQuickRunNeedsConfirm(routine) === null) {
      runNowFromRow(routine);
      return;
    }
    setPendingQuickRun({
      instanceId,
      id: routine.id,
      name: routine.name,
      paused: !routine.enabled,
      preScript: routine.scripts.pre,
      postScript: routine.scripts.post,
      changedNotice: false,
    });
  };

  const confirmQuickRun = (): void => {
    if (pendingQuickRun === null) return;
    const latest = routines.find((r) => r.id === pendingQuickRun.id);
    if (instanceId !== pendingQuickRun.instanceId || readOnly || latest === undefined) {
      setPendingQuickRun(null);
      reportError("Routine is no longer available on this host.");
      return;
    }
    const latestPaused = !latest.enabled;
    if (
      latestPaused !== pendingQuickRun.paused ||
      latest.scripts.pre !== pendingQuickRun.preScript ||
      latest.scripts.post !== pendingQuickRun.postScript
    ) {
      setPendingQuickRun({
        instanceId,
        id: latest.id,
        name: latest.name,
        paused: latestPaused,
        preScript: latest.scripts.pre,
        postScript: latest.scripts.post,
        changedNotice: true,
      });
      return;
    }
    setPendingQuickRun(null);
    runNowFromRow(latest);
  };

  const executeCancelRun = (run: RoutineRunRow, targetInstanceId: string | null): void => {
    const tabId = run.tabId;
    if (tabId === null || stoppingTabIdsRef.current.has(tabId)) return;
    const targetHostLabel =
      targetInstanceId === null
        ? (state?.machineLabel ?? "this computer")
        : (findInstance(backendState, targetInstanceId)?.nickname ?? targetInstanceId);
    setStoppingTabIds((prev) => {
      const next = new Set(prev);
      next.add(tabId);
      return next;
    });
    void stopRoutineRun(tabId, targetInstanceId)
      .then(
        (stopped) => {
          if (!stopped) {
            reportError("Could not cancel routine run — its process did not stop.");
          }
        },
        (err: unknown) => {
          const msg = displayMessage(err);
          if (msg.startsWith("unknown channel")) {
            reportError(`Cancelling live runs requires updating omp-ui on ${targetHostLabel}.`);
          } else {
            reportError(err);
          }
        },
      )
      .finally(() => {
        setStoppingTabIds((prev) => {
          if (!prev.has(tabId)) return prev;
          const next = new Set(prev);
          next.delete(tabId);
          return next;
        });
      });
  };

  const requestCancelRun = (run: RoutineRunRow): void => {
    if (readOnly || run.tabId === null || stoppingTabIdsRef.current.has(run.tabId)) return;
    const summary = findRecord(backendState, run.tabId);
    const interruptsTurn =
      isLiveRunOutcome(run.outcome) ||
      summary?.turnRunning === true ||
      rpc[run.tabId]?.status === "running";
    if (interruptsTurn && backendState?.skipTerminateConfirmation !== true) {
      const routine = routines.find((r) => r.id === run.routineId);
      setPendingCancelRun({
        instanceId,
        run,
        routineName: routine?.name ?? run.routineName,
        hasPostHook: (routine?.scripts.post.trim() ?? "") !== "",
      });
      return;
    }
    executeCancelRun(run, instanceId);
  };

  const confirmCancelRun = (): void => {
    if (pendingCancelRun === null) return;
    const pending = pendingCancelRun;
    setPendingCancelRun(null);
    if (instanceId !== pending.instanceId || readOnly) return;
    const latestRun = runs.find((r) => r.id === pending.run.id);
    if (latestRun === undefined || !isLiveRunOutcome(latestRun.outcome) || latestRun.tabId === null) {
      return;
    }
    executeCancelRun(latestRun, pending.instanceId);
  };

  const duplicateFromHost = async (source: RoutineRecord): Promise<RoutineRecord> => {
    const startInstanceId = instanceId;
    const startNavGen = navGenRef.current;
    const existingNames = routines.map((r) => r.name);
    const created = await createRoutine(duplicateRoutineInput(source, existingNames), startInstanceId);
    if (activeInstanceRef.current === startInstanceId && navGenRef.current === startNavGen) {
      setPendingCreated({ instanceId: startInstanceId, record: created });
      if (compact) pick({ kind: "routine", id: created.id });
      else openEditorFor(created.id);
    }
    return created;
  };

  const renderFailureStreakChip = (routineId: string, last: RoutineRunRow | undefined): React.ReactNode => {
    const streak = failureStreaks.get(routineId) ?? 0;
    if (streak >= 2) {
      return (
        <span data-routine-failure-streak={streak} className="inline-flex">
          <Chip tone="rose">{`${streak} failed in a row`}</Chip>
        </span>
      );
    }
    if (streak === 1 && (last?.outcome !== "failed" || last?.reasonCode === "stopped")) {
      return (
        <span data-routine-failure-streak={1} className="inline-flex">
          <Chip tone="rose">Last completed failed</Chip>
        </span>
      );
    }
    return null;
  };

  const focusRow = (id: string): void => {
    document.querySelector(`[data-routine-row="${id}"]`)?.scrollIntoView({ block: "nearest" });
  };

  const disconnectedBanner = disconnected && instanceId !== null && (
    <div className="shrink-0 border-b border-line px-4 py-2 sm:px-5" data-routines-disconnected-banner>
      <Panel tone="rose" className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs">
        <span className="text-ink-mid">
          {`${hostLabel} is not connected — viewing cached snapshot`}
        </span>
        <Button
          size="xs"
          variant="ghost"
          tone="rose"
          onClick={() => void reconnectRemoteInstance(instanceId)}
        >
          Reconnect
        </Button>
      </Panel>
    </div>
  );

  const hostUnavailableCard = (): React.ReactNode | null => {
    if (unsupported) {
      return (
        <div className="grid flex-1 place-items-center p-6" data-routines-unsupported>
          <div className="studio-card flex max-w-md flex-col items-center gap-4 rounded-xl p-6 text-center">
            <Empty
              title={`Routines unavailable on ${hostLabel}`}
              hint={`${hostLabel} does not support Routines (update omp-ui there).`}
            />
          </div>
        </div>
      );
    }
    if (disconnected && state === null && instanceId !== null) {
      return (
        <div className="grid flex-1 place-items-center p-6" data-routines-offline>
          <div className="studio-card flex max-w-md flex-col items-center gap-4 rounded-xl p-6 text-center">
            <Empty
              title={`${hostLabel} is offline`}
              hint={
                remoteStatus === "needs-sign-in"
                  ? `Sign in to ${hostLabel} in Settings → Remote instances to manage its routines.`
                  : `Reconnect to ${hostLabel} to view and manage its routines.`
              }
            />
            <Button size="sm" variant="solid" onClick={() => void reconnectRemoteInstance(instanceId)}>
              Reconnect
            </Button>
          </div>
        </div>
      );
    }
    if (hostDisabled) {
      return (
        <div className="grid flex-1 place-items-center p-6" data-routines-disabled>
          <div className="studio-card flex max-w-md flex-col items-center gap-4 rounded-xl p-6 text-center">
            <Empty
              title={`Routines are off on ${hostLabel}`}
              hint={
                instanceId === null
                  ? "Turn on Settings → Routines to manage or run routines on this computer."
                  : `Enable Routines on ${hostLabel} (Settings → Routines, or omp-ui-lite routines enable on Host Lite) to manage or run its routines.`
              }
            />
            {instanceId === null && (
              <Button
                size="sm"
                variant="solid"
                onClick={() => {
                  closeRoutines();
                  openSettings("routines");
                }}
              >
                Open Settings
              </Button>
            )}
          </div>
        </div>
      );
    }
    if (instanceId !== null && state === null && loadError !== null && !loading) {
      return (
        <div className="grid flex-1 place-items-center p-6" data-routines-load-error>
          <div className="studio-card flex max-w-md flex-col items-center gap-4 rounded-xl p-6 text-center">
            <Empty title={`Could not load routines from ${hostLabel}`} hint={loadError} />
            <Button size="sm" variant="solid" onClick={() => void refreshRoutines(instanceId)}>
              Retry
            </Button>
          </div>
        </div>
      );
    }
    return null;
  };

  const unavailable = hostUnavailableCard();
  const editorMounted =
    unavailable === null &&
    selection !== null &&
    (compact ? drilled : selection.kind === "new" || selection.kind === "editor");

  const handleEditorDirtyChange = useCallback(
    (dirty: boolean) => {
      setEditorDirty(dirty);
      setRoutineEditorDirty(dirty);
    },
    [setRoutineEditorDirty],
  );

  useEffect(() => {
    if (editorMounted) return;
    setEditorDirty(false);
    setLocalPendingDiscard(null);
    setRoutineEditorDirty(false);
    clearPendingRoutineDiscard();
  }, [editorMounted, setRoutineEditorDirty, clearPendingRoutineDiscard]);

  useEffect(() => {
    return () => {
      navGenRef.current += 1;
      setRoutineEditorDirty(false);
      clearPendingRoutineDiscard();
    };
  }, [setRoutineEditorDirty, clearPendingRoutineDiscard]);

  // A transcript review link (omp-ui://routine/<id>) picked a routine: select
  // it once the list carries it, then consume the request. A vanished id
  // (deleted between create and click) just clears; dirty edits prompt first.
  useEffect(() => {
    if (routineFocusId === null || state === null) return;
    const exists = routines.some((routine) => routine.id === routineFocusId);
    clearRoutineFocus();
    if (!exists) return;
    const alreadyEditingTargetInCompact =
      compact && drilled && selection?.kind === "routine" && selection.id === routineFocusId;
    if (alreadyEditingTargetInCompact) return;
    if (editorMounted && editorDirty) {
      setLocalPendingDiscard({ kind: "focus", id: routineFocusId });
      return;
    }
    pick({ kind: "routine", id: routineFocusId });
  }, [routineFocusId, state]);

  const applyBack = (): void => {
    pick(null);
  };

  const requestBack = (): void => {
    if (editorMounted && editorDirty) {
      setLocalPendingDiscard({ kind: "back" });
      return;
    }
    applyBack();
  };

  const requestNew = (): void => {
    if (editorMounted && editorDirty) {
      setLocalPendingDiscard({ kind: "new" });
      return;
    }
    pick({ kind: "new" });
  };

  const launchGuided = (): void => {
    if (!canStartGuided) return;
    setStartingGuided(true);
    void startGuidedRoutine().finally(() => {
      setStartingGuided(false);
    });
  };

  const requestGuided = (): void => {
    if (!canStartGuided) return;
    if (editorMounted && editorDirty) {
      setLocalPendingDiscard({ kind: "guided" });
      return;
    }
    launchGuided();
  };

  const openRunSession = (tabId: string): void => {
    void openSession(tabId);
    closeRoutines();
  };

  const requestOpenSession = (tabId: string): void => {
    if (editorMounted && editorDirty) {
      setLocalPendingDiscard({ kind: "open-session", tabId });
      return;
    }
    openRunSession(tabId);
  };

  const activeDiscard = localPendingDiscard ?? pendingRoutineDiscard;
  const dismissDiscard = (): void => {
    setLocalPendingDiscard(null);
    clearPendingRoutineDiscard();
  };
  const confirmDiscard = (): void => {
    if (localPendingDiscard !== null) {
      const pending = localPendingDiscard;
      setLocalPendingDiscard(null);
      setEditorDirty(false);
      setRoutineEditorDirty(false);
      if (pending.kind === "back") {
        applyBack();
      } else if (pending.kind === "new") {
        setNewDraftSeed(null);
        setNewDraftKey((n) => n + 1);
        pick({ kind: "new" });
      } else if (pending.kind === "open-session") {
        openRunSession(pending.tabId);
      } else if (pending.kind === "guided") {
        launchGuided();
      } else {
        pick({ kind: "routine", id: pending.id });
      }
      return;
    }
    if (pendingRoutineDiscard !== null) {
      setEditorDirty(false);
      confirmPendingRoutineDiscard();
    }
  };

  const routineRows = visible.map((routine) => {
    if ("kind" in routine) return <ScheduleGalleryRow key={`${ownerId}:${routine.current.id}`} row={routine} />;
    const last = runsOf(runs, routine.id)[0];
    const liveRun = liveRunByRoutineId.get(routine.id);
    const liveReachable =
      liveRun !== undefined && liveRun.tabId !== null && findRecord(backendState, liveRun.tabId) !== undefined;
    const liveStopping = liveRun?.tabId != null && stoppingTabIds.has(liveRun.tabId);
    const drift = passiveDriftCount(routine, runs);
    const active = drilled && selection !== null && "id" in selection && selection.id === routine.id;
    return (
      <div
        key={routine.id}
        data-routine-row={routine.id}
        className={cn(
          "relative overflow-hidden rounded-lg border p-2 transition-colors",
          active
            ? "border-line-strong bg-raised/90 edge-lit"
            : "border-line-soft bg-surface/55 hover:border-line hover:bg-hover/55",
        )}
      >
        {active && (
          <span
            aria-hidden
            className={cn(
              "absolute inset-y-0 left-0 w-[3px]",
              routine.enabled ? "bg-signal" : "bg-ink-faint/70",
            )}
          />
        )}
        <div className="flex items-start gap-2 pl-1">
          <button
            type="button"
            onClick={() => pick({ kind: "routine", id: routine.id })}
            className="min-w-0 flex-1 text-left"
          >
            <span className="block truncate text-sm font-medium text-ink">
              {routine.name}
              {routine.artifact !== null && (
                <span
                  data-routine-artifact-badge
                  title="Scheduled artifact refresh"
                  className="ml-1.5 align-middle text-[10px] uppercase tracking-wide text-copper"
                >
                  refresh
                </span>
              )}
            </span>
            <span className="mt-0.5 block truncate text-xs text-ink-mid">{describeSchedule(routine.schedule)}</span>
            <span className="mt-0.5 block truncate text-xs text-ink-faint">
              {routine.enabled && routine.nextRunAtMs !== null
                ? `Next: ${formatWhen(routine.nextRunAtMs)}`
                : routine.enabled
                  ? "Never"
                  : "Paused"}
            </span>
          </button>
          <Switch
            on={routine.enabled}
            disabled={readOnly}
            label={`Enable ${routine.name}`}
            onChange={(enabled) => setEnabled(routine, enabled)}
          />
        </div>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-1.5 border-t border-line-soft pt-1.5 pl-1 text-xs">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            {last !== undefined ? (
              <>
                <Chip tone={outcomeDisplay(last).tone}>{outcomeDisplay(last).label}</Chip>
                {renderFailureStreakChip(routine.id, last)}
                {drift > 0 && (
                  <span data-routine-policy-drift={drift} className="inline-flex">
                    <Chip tone="copper">{`${drift} new tool${drift === 1 ? "" : "s"} · as of last fire`}</Chip>
                  </span>
                )}
                <span className="truncate text-ink-faint">{relativeTime(new Date(last.firedAtMs).toISOString())}</span>
              </>
            ) : (
              <span className="text-ink-faint">No runs yet.</span>
            )}
          </div>
          <span className="inline-flex items-center gap-1" onClick={(event) => event.stopPropagation()}>
            {liveRun !== undefined ? (
              <>
                {liveReachable && liveRun.tabId !== null && (
                  <Button size="xs" variant="ghost" onClick={() => requestOpenSession(liveRun.tabId!)}>
                    Open live run
                  </Button>
                )}
                {!readOnly && liveRun.tabId !== null && (
                  <Button
                    size="xs"
                    variant="ghost"
                    tone="rose"
                    disabled={liveStopping}
                    onClick={() => requestCancelRun(liveRun)}
                  >
                    {liveStopping ? "Cancelling…" : "Cancel run"}
                  </Button>
                )}
              </>
            ) : (
              !readOnly && (
                <Button size="xs" variant="ghost" onClick={() => requestQuickRun(routine)}>
                  ▶ Run
                </Button>
              )
            )}
          </span>
        </div>
      </div>
    );
  });

  const hostChip =
    instanceId === null ? (
      <Chip tone="iris">Host-local</Chip>
    ) : (
      <Chip tone="iris" title={remoteInstance?.url ?? undefined}>
        {`Remote · ${hostLabel}`}
      </Chip>
    );

  const liveRunsStrip = runningRuns.length > 0 && (
    <section
      aria-label="Live routine runs"
      data-routines-live-strip
      className={cn(
        "flex flex-wrap items-center gap-2 border-iris/40 bg-iris/10 px-3 py-2 text-xs",
        compact ? "border-b border-line" : "mb-4 rounded-lg border",
      )}
    >
      <span className="font-semibold text-iris">
        {`${runningRuns.length} routine run${runningRuns.length === 1 ? "" : "s"} in progress`}
      </span>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
        {runningRuns.map((run) => {
          const routine = routines.find((r) => r.id === run.routineId);
          const name = routine?.name ?? run.routineName;
          const summary = run.tabId !== null ? findRecord(backendState, run.tabId) : undefined;
          const reachable = summary !== undefined;
          const duration = formatRunDuration(run.firedAtMs, undefined, nowMs);
          const spendText = formatRunSpend(resolveRunSpend(run, summary));
          const stopping = run.tabId !== null && stoppingTabIds.has(run.tabId);
          return (
            <div
              key={run.id}
              data-live-run-item={run.id}
              className="flex flex-wrap items-center gap-1.5 rounded-md border border-line bg-surface/85 px-2 py-1"
            >
              <span className="max-w-xs truncate font-medium text-ink">{name}</span>
              {duration !== null && (
                <span
                  data-run-duration
                  title="Elapsed time since fire (includes pre-run setup and approval waits)"
                  className="tabular-nums text-ink-faint"
                >
                  {duration}
                </span>
              )}
              {spendText !== null && (
                <span data-run-spend className="tabular-nums text-ink-faint">
                  {`· ${spendText}`}
                </span>
              )}
              {reachable && run.tabId !== null && (
                <Button size="xs" variant="ghost" onClick={() => requestOpenSession(run.tabId!)}>
                  Open live run
                </Button>
              )}
              {!readOnly && run.tabId !== null && (
                <Button
                  size="xs"
                  variant="ghost"
                  tone="rose"
                  disabled={stopping}
                  onClick={() => requestCancelRun(run)}
                >
                  {stopping ? "Cancelling…" : "Cancel run"}
                </Button>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );

  const compactList = (
    <div className="flex h-full min-h-0 flex-col">
      {disconnectedBanner}
      {unavailable !== null ? (
        unavailable
      ) : (
        <>
          <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-2">
            <p className="min-w-0 truncate text-xs text-ink-faint">
              {`${enabledCount} of ${totalCount} enabled`}
            </p>
            {!remoteSurface && (
              <div className="flex shrink-0 items-center gap-1.5">
                <Button
                  size="xs"
                  variant="outline"
                  disabled={!canStartGuided}
                  title={guidedDisabledTitle}
                  onClick={requestGuided}
                >
                  {startingGuided ? "Starting…" : "Guided routine"}
                </Button>
                <Button size="xs" variant="solid" disabled={!canCreate} onClick={requestNew}>
                  <IconPlus className="size-3.5" />
                  New routine
                </Button>
              </div>
            )}
          </div>
          <div className="space-y-1.5 border-b border-line bg-sunken/40 px-3 py-2">
            <div className="flex items-center gap-1.5">
              <label className="min-w-0 flex-1">
                <span className="sr-only">Search routines</span>
                <input
                  type="search"
                  placeholder="Search routines, projects, schedules…"
                  value={searchInput}
                  onChange={(event) => setSearchInput(event.target.value)}
                  className="w-full min-w-0 rounded-md border border-line bg-raised px-2.5 py-1 text-xs text-ink outline-none focus-visible:border-ink-mid"
                />
              </label>
              <label className="shrink-0 text-xs text-ink-dim">
                <span className="sr-only">Sort routines</span>
                <select
                  aria-label="Sort routines"
                  value={sort}
                  onChange={(event) => setSort(event.target.value as RoutineSort)}
                  className="rounded-md border border-line bg-raised px-2 py-1 text-xs text-ink"
                >
                  <option value="next">Next run</option>
                  <option value="name">Name</option>
                  <option value="lastrun">Last run</option>
                </select>
              </label>
            </div>
            <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Routine filter">
              {filterPills.map((pill) => (
                <Button
                  key={pill.id}
                  size="xs"
                  selected={filter === pill.id}
                  onClick={() => setFilter(pill.id)}
                >
                  {pill.label}
                </Button>
              ))}
            </div>
          </div>
          {liveRunsStrip}
          {waitingCount > 0 && (
            <p className="border-b border-line bg-copper-wash/60 px-3 py-2 text-xs font-medium text-copper">
              {`${waitingCount} routine run waiting on an Approval card`}
            </p>
          )}
          <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto p-2">
            {totalCount === 0 ? (
              <Empty
                title="No routines on this host"
                hint="omp-ui ships no built-in routines. Add one to run your own instructions on a schedule."
              />
            ) : visible.length === 0 ? (
              <Empty
                title="No routines match these filters"
                hint="Clear the search or switch filters to see all routines on this host."
              />
            ) : (
              routineRows
            )}
          </div>
        </>
      )}
    </div>
  );

  const compactDetail = (
    <div className="flex h-full min-h-0 flex-col">
      {disconnectedBanner}
      <div className="flex shrink-0 items-center gap-2 border-b border-line chrome-void px-2 py-1.5">
        <Button size="xs" variant="ghost" onClick={requestBack}>
          ← All routines
        </Button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <RoutineEditor
          key={`${instanceId ?? "local"}:${editing?.id ?? `new:${newDraftSeed?.nonce ?? 0}:${newDraftKey}`}`}
          routine={selection?.kind === "new" ? null : editing}
          artifactSeed={selection?.kind === "new" ? newDraftSeed : null}
          models={models}
          instanceId={instanceId}
          hostLabel={hostLabel}
          readOnly={readOnly}
          onSaved={() => pick(null)}
          onDeleted={() => pick(null)}
          onOpenSession={requestOpenSession}
          onDirtyChange={handleEditorDirtyChange}
          onDuplicate={editing !== null ? () => duplicateFromHost(editing) : undefined}
          onCancelRun={requestCancelRun}
          stoppingTabIds={stoppingTabIds}
        />
      </div>
    </div>
  );

  // Shared wide chrome pieces.

  const attentionStrip = showAttentionStrip && (
    <section
      aria-label="Waiting on approval"
      data-routines-attention-strip
      className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-copper/40 bg-copper-wash/30 px-3 py-2 text-xs"
    >
      <span className="font-semibold text-copper">
        {`${waitingCount} run${waitingCount === 1 ? "" : "s"} waiting on an Approval card`}
      </span>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
        {waitingRuns.map((run) => {
          const routine = routines.find((r) => r.id === run.routineId);
          if (routine === undefined) return null;
          const reachable = run.tabId !== null && !run.pruned && findRecord(backendState, run.tabId) !== undefined;
          const stopping = run.tabId !== null && stoppingTabIds.has(run.tabId);
          return (
            <span key={run.id} className="inline-flex items-center gap-1">
              <Button
                size="xs"
                variant="ghost"
                className="max-w-xs truncate bg-surface/80"
                onClick={() => {
                  if (reachable && run.tabId !== null) {
                    void openSession(run.tabId);
                    return;
                  }
                  pick({ kind: "routine", id: routine.id });
                  focusRow(routine.id);
                }}
              >
                {reachable ? `${routine.name} · Review approval →` : `${routine.name} →`}
              </Button>
              {!readOnly && run.tabId !== null && (
                <Button
                  size="xs"
                  variant="ghost"
                  tone="rose"
                  disabled={stopping}
                  onClick={() => requestCancelRun(run)}
                >
                  {stopping ? "Cancelling…" : "Cancel run"}
                </Button>
              )}
            </span>
          );
        })}
      </div>
    </section>
  );

  const galleryEmpty = totalCount === 0 ? (
    <div className="mx-auto max-w-md py-12">
      <Empty
        title="No routines on this host"
        hint="omp-ui ships no built-in routines. Add one to run your own instructions on a schedule."
      />
    </div>
  ) : visible.length === 0 ? (
    <div className="mx-auto max-w-md py-12">
      <Empty
        title="No routines match these filters"
        hint="Clear the search or switch filters to see all routines on this host."
      />
    </div>
  ) : null;

  const routineTable = (
    <div className="overflow-x-auto rounded-lg border border-line bg-surface">
      <table className="w-full border-collapse text-left text-xs">
        <thead>
          <tr className="border-b border-line bg-sunken/50 text-ink-faint">
            <th className="px-3 py-2 font-medium">Routine</th>
            <th className="px-3 py-2 font-medium">Schedule</th>
            <th className="px-3 py-2 font-medium">Next</th>
            <th className="px-3 py-2 font-medium">On</th>
            <th className="px-3 py-2 font-medium">Last run</th>
            <th className="px-3 py-2 text-right font-medium">Actions</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line-soft">
          {visible.map((routine) => {
            if ("kind" in routine) return <ScheduleGalleryRow key={`${ownerId}:${routine.current.id}`} row={routine} table />;
            const last = runsOf(runs, routine.id)[0];
            const liveRun = liveRunByRoutineId.get(routine.id);
            const liveReachable =
              liveRun !== undefined && liveRun.tabId !== null && findRecord(backendState, liveRun.tabId) !== undefined;
            const liveStopping = liveRun?.tabId != null && stoppingTabIds.has(liveRun.tabId);
            const drift = passiveDriftCount(routine, runs);
            const lastSummary =
              last !== undefined && last.tabId !== null && !last.pruned ? findRecord(backendState, last.tabId) : undefined;
            const lastDuration =
              last !== undefined
                ? formatRunDuration(last.firedAtMs, last.finishedAtMs, isLiveRunOutcome(last.outcome) ? nowMs : undefined)
                : null;
            const lastSpend = last !== undefined ? formatRunSpend(resolveRunSpend(last, lastSummary)) : null;
            const isInspected = selection?.kind === "routine" && selection.id === routine.id;
            return (
              <tr
                key={routine.id}
                data-routine-row={routine.id}
                onClick={() => openEditorFor(routine.id)}
                className={cn(
                  "cursor-pointer transition-colors",
                  isInspected ? "bg-raised/90 edge-lit" : "hover:bg-hover/50",
                )}
              >
                <td className="relative max-w-xs px-3 py-2 font-medium text-ink">
                  {isInspected && (
                    <span
                      aria-hidden
                      className={cn(
                        "absolute inset-y-0 left-0 w-[3px]",
                        routine.enabled ? "bg-signal" : "bg-ink-faint/70",
                      )}
                    />
                  )}
                  <span className="block truncate">
                    {routine.name}
                    {routine.artifact !== null && (
                      <span
                        data-routine-artifact-badge
                        title="Scheduled artifact refresh"
                        className="ml-1.5 align-middle text-[10px] uppercase tracking-wide text-copper"
                      >
                        ↻ refresh
                      </span>
                    )}
                  </span>
                </td>
                <td className="whitespace-nowrap px-3 py-2 text-ink-mid">{describeSchedule(routine.schedule)}</td>
                <td className="whitespace-nowrap px-3 py-2 font-mono text-ink-dim">
                  {routine.enabled && routine.nextRunAtMs !== null ? (
                    <span title={new Date(routine.nextRunAtMs).toLocaleString()}>
                      {formatWhen(routine.nextRunAtMs)}
                    </span>
                  ) : (
                    <span className="text-ink-faint">{routine.enabled ? "Never" : "Paused"}</span>
                  )}
                </td>
                <td className="px-3 py-2" onClick={(event) => event.stopPropagation()}>
                  <Switch
                    on={routine.enabled}
                    disabled={readOnly}
                    label={`Enable ${routine.name}`}
                    onChange={(enabled) => setEnabled(routine, enabled)}
                  />
                </td>
                <td className="whitespace-nowrap px-3 py-2">
                  {last !== undefined ? (
                    <span className="inline-flex flex-wrap items-center gap-1.5">
                      <Chip tone={outcomeDisplay(last).tone}>{outcomeDisplay(last).label}</Chip>
                      {renderFailureStreakChip(routine.id, last)}
                      {drift > 0 && (
                        <span data-routine-policy-drift={drift} className="inline-flex">
                          <Chip tone="copper">{`${drift} new tool${drift === 1 ? "" : "s"} · as of last fire`}</Chip>
                        </span>
                      )}
                      <span className="text-ink-faint">{relativeTime(new Date(last.firedAtMs).toISOString())}</span>
                      {lastDuration !== null && (
                        <span
                          data-run-duration
                          title="Elapsed time since fire (includes pre-run setup and approval waits)"
                          className="tabular-nums text-ink-faint"
                        >
                          {`· ${lastDuration}`}
                        </span>
                      )}
                      {lastSpend !== null && (
                        <span data-run-spend className="tabular-nums text-ink-faint">
                          {`· ${lastSpend}`}
                        </span>
                      )}
                      {last.reasonCode !== null && <span className="text-ink-mid">{reasonLabel(last.reasonCode)}</span>}
                    </span>
                  ) : (
                    <span className="text-ink-faint">No runs yet.</span>
                  )}
                </td>
                <td className="whitespace-nowrap px-3 py-2 text-right" onClick={(event) => event.stopPropagation()}>
                  <div className="inline-flex items-center gap-1">
                    {liveRun !== undefined ? (
                      <>
                        {liveReachable && liveRun.tabId !== null && (
                          <Button size="xs" variant="ghost" onClick={() => requestOpenSession(liveRun.tabId!)}>
                            Open live run
                          </Button>
                        )}
                        {!readOnly && liveRun.tabId !== null && (
                          <Button
                            size="xs"
                            variant="ghost"
                            tone="rose"
                            disabled={liveStopping}
                            onClick={() => requestCancelRun(liveRun)}
                          >
                            {liveStopping ? "Cancelling…" : "Cancel run"}
                          </Button>
                        )}
                      </>
                    ) : (
                      !readOnly && (
                        <Button size="xs" variant="ghost" onClick={() => requestQuickRun(routine)}>
                          ▶ Run
                        </Button>
                      )
                    )}
                    {!readOnly && (
                      <>
                        {!remoteSurface && (
                          <Button
                            size="xs"
                            variant="ghost"
                            disabled={duplicatingId === routine.id}
                            onClick={() => {
                              setDuplicatingId(routine.id);
                              duplicateFromHost(routine)
                                .catch((err: unknown) => reportError(err))
                                .finally(() => setDuplicatingId((curr) => (curr === routine.id ? null : curr)));
                            }}
                          >
                            Duplicate
                          </Button>
                        )}
                        <Button size="xs" onClick={() => pick({ kind: "routine", id: routine.id })}>
                          Inspect
                        </Button>
                      </>
                    )}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );

  const routineGrid = (
    <div className="grid grid-cols-1 gap-4 @[36rem]:grid-cols-2 @[56rem]:grid-cols-3 @[78rem]:grid-cols-4">
      {visible.map((routine) => {
        if ("kind" in routine) return <ScheduleGalleryRow key={`${ownerId}:${routine.current.id}`} row={routine} />;
        const last = runsOf(runs, routine.id)[0];
        const liveRun = liveRunByRoutineId.get(routine.id);
        const liveReachable =
          liveRun !== undefined && liveRun.tabId !== null && findRecord(backendState, liveRun.tabId) !== undefined;
        const liveStopping = liveRun?.tabId != null && stoppingTabIds.has(liveRun.tabId);
        const drift = passiveDriftCount(routine, runs);
        const preset = routine.schedule.kind === "cron" ? cronPreset(routine.schedule.expr) : null;
        const activeDays =
          preset === null
            ? null
            : preset.kind === "daily"
              ? [0, 1, 2, 3, 4, 5, 6]
              : preset.kind === "weekdays"
                ? [1, 2, 3, 4, 5]
                : [preset.weekday];
        return (
          <article
            key={routine.id}
            data-routine-row={routine.id}
            className="group relative flex min-w-0 flex-col overflow-hidden rounded-lg border border-line bg-surface transition-colors hover:border-line-strong"
          >
            <button
              type="button"
              onClick={() => openEditorFor(routine.id)}
              aria-label={`Open ${routine.name}`}
              className="block border-b border-line-soft bg-sunken px-3 pb-2.5 pt-8 text-left"
            >
              <span className="block truncate font-mono text-lg font-semibold text-ink">
                {routine.enabled && routine.nextRunAtMs !== null
                  ? formatWhen(routine.nextRunAtMs)
                  : routine.enabled
                    ? "Never"
                    : "Paused"}
              </span>
              <span className="mt-1 block text-xs text-ink-mid">{describeSchedule(routine.schedule)}</span>
              {activeDays !== null ? (
                <span className="mt-1.5 flex gap-1" aria-hidden>
                  {WEEKDAY_LETTERS.map((letter, day) => (
                    <span
                      key={`${letter}-${day}`}
                      className={cn(
                        "flex size-4 items-center justify-center rounded-full text-[9px]",
                        activeDays.includes(day) ? "bg-signal/20 font-semibold text-signal" : "bg-raised text-ink-faint",
                      )}
                    >
                      {letter}
                    </span>
                  ))}
                </span>
              ) : (
                <span className="mt-1.5 block truncate font-mono text-[10px] text-ink-faint">
                  {routine.schedule.kind === "cron" ? routine.schedule.expr : ""}
                </span>
              )}
            </button>
            <div
              className="pointer-events-none absolute left-2 top-2"
            >
              {last !== undefined ? (
                <Chip tone={outcomeDisplay(last).tone}>{outcomeDisplay(last).label}</Chip>
              ) : routine.artifact !== null ? (
                <Chip tone="copper">↻ refresh</Chip>
              ) : (
                <Chip tone="neutral">No runs</Chip>
              )}
            </div>
            <div className="absolute right-2 top-1.5" onClick={(event) => event.stopPropagation()}>
              <Switch
                on={routine.enabled}
                disabled={readOnly}
                label={`Enable ${routine.name}`}
                onChange={(enabled) => setEnabled(routine, enabled)}
              />
            </div>
            <div className="pointer-events-none absolute inset-x-0 top-9 flex items-center justify-end gap-1 bg-gradient-to-b from-void/85 to-transparent px-2 pb-3 pt-1.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
              {liveRun !== undefined ? (
                <>
                  {liveReachable && liveRun.tabId !== null && (
                    <Button
                      size="xs"
                      variant="ghost"
                      className="pointer-events-auto bg-overlay/90 backdrop-glass"
                      onClick={() => requestOpenSession(liveRun.tabId!)}
                    >
                      Open live run
                    </Button>
                  )}
                  {!readOnly && liveRun.tabId !== null && (
                    <Button
                      size="xs"
                      variant="ghost"
                      tone="rose"
                      disabled={liveStopping}
                      className="pointer-events-auto bg-overlay/90 backdrop-glass"
                      onClick={() => requestCancelRun(liveRun)}
                    >
                      {liveStopping ? "Cancelling…" : "Cancel run"}
                    </Button>
                  )}
                  {!readOnly && (
                    <Button size="xs" variant="solid" className="pointer-events-auto" onClick={() => pick({ kind: "routine", id: routine.id })}>
                      Inspect
                    </Button>
                  )}
                </>
              ) : (
                !readOnly && (
                  <>
                    <Button
                      size="xs"
                      variant="ghost"
                      className="pointer-events-auto bg-overlay/90 backdrop-glass"
                      onClick={() => requestQuickRun(routine)}
                    >
                      ▶ Run now
                    </Button>
                    <Button size="xs" variant="solid" className="pointer-events-auto" onClick={() => pick({ kind: "routine", id: routine.id })}>
                      Inspect
                    </Button>
                  </>
                )
              )}
            </div>
            <div className="flex min-w-0 flex-1 flex-col justify-between gap-1 p-2.5 text-xs">
              <span className="block truncate font-medium text-ink">{routine.name}</span>
              <span className="block truncate text-ink-faint" title={routine.destination.projectCwd}>
                {routine.destination.projectCwd.split("/").filter(Boolean).pop() ?? routine.destination.projectCwd}
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                {renderFailureStreakChip(routine.id, last)}
                {drift > 0 && (
                  <span
                    data-routine-policy-drift={drift}
                    title={`${drift} new tool${drift === 1 ? "" : "s"} · as of last fire`}
                    className="inline-flex"
                  >
                    <Chip tone="copper">{`${drift} new tool${drift === 1 ? "" : "s"}`}</Chip>
                  </span>
                )}
                {last !== undefined && (
                  <span className="text-ink-faint">{relativeTime(new Date(last.firedAtMs).toISOString())}</span>
                )}
              </div>
            </div>
          </article>
        );
      })}
    </div>
  );

  return (
    <section
      aria-label="Routines"
      data-routines-view
      className="absolute inset-0 flex flex-col overflow-x-hidden studio-stage text-ink"
    >
      {compact ? (
        <>
          <header className="flex h-9 shrink-0 items-center gap-2 border-b border-line chrome-void px-3">
            <RoutinesHostMenu className="min-w-0" />
            <span className="hidden sm:inline-flex">{hostChip}</span>
            <span className="flex-1" />
            <IconButton label="Close Routines" onClick={requestCloseRoutines}>
              <IconClose />
            </IconButton>
          </header>
          <div className="min-h-0 flex-1">{drilled && selection !== null && unavailable === null ? compactDetail : compactList}</div>
        </>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col @container">
          <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line chrome-void px-4 py-2.5">
            <Button size="xs" variant="ghost" onClick={requestCloseRoutines} className="-ml-1">
              ← Sessions
            </Button>
            <h1 className="text-base font-semibold tracking-tight text-ink">Routines</h1>
            <RoutinesHostMenu className="min-w-0" />
            {hostChip}
            <span className="flex-1" />
            <span className="text-xs text-ink-dim">{`${enabledCount} of ${totalCount} enabled`}</span>
            <div className="inline-flex rounded-md border border-line bg-raised p-0.5 text-xs" role="group" aria-label="Gallery layout">
              <button
                type="button"
                aria-pressed={layout === "grid"}
                onClick={() => setPersistedLayout("grid")}
                className={cn(
                  "rounded px-2 py-0.5 transition-colors",
                  layout === "grid" ? "bg-surface font-medium text-ink" : "text-ink-dim hover:text-ink",
                )}
              >
                Grid
              </button>
              <button
                type="button"
                aria-pressed={layout === "list"}
                onClick={() => setPersistedLayout("list")}
                className={cn(
                  "rounded px-2 py-0.5 transition-colors",
                  layout === "list" ? "bg-surface font-medium text-ink" : "text-ink-dim hover:text-ink",
                )}
              >
                List
              </button>
            </div>
            <IconButton label="Close Routines" onClick={requestCloseRoutines}>
              <IconClose />
            </IconButton>
          </header>

          {unavailable === null && (
            <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-sunken/40 px-4 py-2">
              <label className="min-w-44 flex-1 @[48rem]:max-w-xs">
                <span className="sr-only">Search routines</span>
                <input
                  type="search"
                  placeholder="Search routines, projects, schedules…"
                  value={searchInput}
                  onChange={(event) => setSearchInput(event.target.value)}
                  className="w-full min-w-0 rounded-md border border-line bg-raised px-2.5 py-1.5 text-xs text-ink outline-none focus-visible:border-ink-mid"
                />
              </label>
              <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Routine filter">
                {filterPills.map((pill) => (
                  <Button
                    key={pill.id}
                    size="xs"
                    selected={filter === pill.id}
                    onClick={() => setFilter(pill.id)}
                  >
                    {pill.label}
                  </Button>
                ))}
              </div>
              <label className="flex items-center gap-1.5 text-xs text-ink-dim">
                <span className="sr-only">Sort routines</span>
                <select
                  aria-label="Sort routines"
                  value={sort}
                  onChange={(event) => setSort(event.target.value as RoutineSort)}
                  className="rounded-md border border-line bg-raised px-2 py-1 text-xs text-ink"
                >
                  <option value="next">Next run</option>
                  <option value="name">Name</option>
                  <option value="lastrun">Last run</option>
                </select>
              </label>
              <span className="flex-1" />
              {!remoteSurface && (
                <>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={!canStartGuided}
                    title={guidedDisabledTitle}
                    onClick={requestGuided}
                    className="shrink-0"
                  >
                    {startingGuided ? "Starting…" : "Guided routine"}
                  </Button>
                  <Button
                    size="xs"
                    variant="solid"
                    disabled={!canCreate}
                    onClick={requestNew}
                    className="shrink-0"
                  >
                    <IconPlus className="size-3.5" />
                    New routine
                  </Button>
                </>
              )}
            </div>
          )}

          {disconnectedBanner}

          {unavailable !== null ? (
            unavailable
          ) : editorOpen && selection !== null ? (
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="flex shrink-0 items-center gap-2 border-b border-line px-4 py-1.5">
                <Button size="xs" variant="ghost" onClick={requestBack}>
                  ← All routines
                </Button>
              </div>
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                <RoutineEditor
                  key={`${instanceId ?? "local"}:${editing?.id ?? `new:${newDraftSeed?.nonce ?? 0}:${newDraftKey}`}`}
                  routine={selection.kind === "new" ? null : editing}
                  artifactSeed={selection.kind === "new" ? newDraftSeed : null}
                  models={models}
                  instanceId={instanceId}
                  hostLabel={hostLabel}
                  readOnly={readOnly}
                  onSaved={() => pick(null)}
                  onDeleted={() => pick(null)}
                  onOpenSession={requestOpenSession}
                  onDirtyChange={handleEditorDirtyChange}
                  onDuplicate={editing !== null ? () => duplicateFromHost(editing) : undefined}
                  onCancelRun={requestCancelRun}
                  stoppingTabIds={stoppingTabIds}
                />
              </div>
            </div>
          ) : (
            <div className="relative min-h-0 flex-1">
              <main
                className="absolute inset-0 overflow-y-auto px-4 py-4 [scrollbar-gutter:stable]"
                aria-label="Routines"
              >
                {liveRunsStrip}
                {attentionStrip}
                {galleryEmpty !== null ? galleryEmpty : layout === "list" ? routineTable : routineGrid}
              </main>
              {inspected !== null && (
                <RoutineInspector
                  routine={inspected}
                  runs={runs}
                  hostLabel={hostLabel}
                  spendDefaults={{ warnUsd: state?.defaultWarnCostUsd ?? 0, maxUsd: state?.defaultMaxCostUsd ?? 0 }}
                  readOnly={readOnly}
                  instanceId={instanceId}
                  onClose={() => pick(null)}
                  onEdit={remoteSurface ? undefined : () => openEditorFor(inspected.id)}
                  onDuplicate={remoteSurface ? undefined : () => duplicateFromHost(inspected)}
                  onOpenSession={requestOpenSession}
                  onCancelRun={requestCancelRun}
                  stoppingTabIds={stoppingTabIds}
                />
              )}
            </div>
          )}
        </div>
      )}
      {activeDiscard !== null && (
        <ConfirmDialog
          kicker="Unsaved changes"
          title="Discard unsaved routine edits?"
          tone="copper"
          onClose={dismissDiscard}
          actions={
            <>
              <Button size="sm" variant="ghost" onClick={dismissDiscard}>
                Keep editing
              </Button>
              <Button size="sm" variant="solid" tone="copper" onClick={confirmDiscard}>
                Discard changes
              </Button>
            </>
          }
        >
          <p data-routine-discard-dialog className="text-xs leading-relaxed text-ink-mid">
            You have unsaved edits in this routine. Leaving now will discard them.
          </p>
        </ConfirmDialog>
      )}
      {pendingQuickRun !== null && (
        <ConfirmDialog
          kicker="Confirm run"
          title={`Run "${pendingQuickRun.name}" now?`}
          tone="copper"
          onClose={() => setPendingQuickRun(null)}
          actions={
            <>
              <Button size="sm" variant="ghost" onClick={() => setPendingQuickRun(null)}>
                Cancel
              </Button>
              <Button size="sm" variant="solid" tone="copper" onClick={confirmQuickRun}>
                Run now
              </Button>
            </>
          }
        >
          <div data-routine-quick-run-dialog className="space-y-2.5 text-xs leading-relaxed text-ink-mid">
            {pendingQuickRun.changedNotice && (
              <p
                role="alert"
                data-routine-quick-run-changed
                className="rounded-md border border-copper-dim bg-copper-wash px-2.5 py-2 text-copper"
              >
                This routine&apos;s enabled state or run hooks changed while this dialog was open — review the updated
                details and confirm again.
              </p>
            )}
            {pendingQuickRun.paused && (
              <p>
                This routine is currently <strong className="font-semibold text-ink">paused</strong>. Running it now
                starts one immediate run without enabling its schedule.
              </p>
            )}
            {pendingQuickRun.preScript.trim() !== "" && (
              <div className="space-y-1">
                <p className="font-medium text-ink">Pre-run hook</p>
                <pre
                  data-selectable
                  className="max-h-32 overflow-auto rounded-lg border border-line bg-sunken px-2.5 py-2 font-mono text-[11px] leading-relaxed text-ink"
                >
                  {pendingQuickRun.preScript}
                </pre>
              </div>
            )}
            {pendingQuickRun.postScript.trim() !== "" && (
              <div className="space-y-1">
                <p className="font-medium text-ink">Post-run hook</p>
                <pre
                  data-selectable
                  className="max-h-32 overflow-auto rounded-lg border border-line bg-sunken px-2.5 py-2 font-mono text-[11px] leading-relaxed text-ink"
                >
                  {pendingQuickRun.postScript}
                </pre>
              </div>
            )}
          </div>
        </ConfirmDialog>
      )}
      {pendingCancelRun !== null && (
        <ConfirmDialog
          kicker="Cancel routine run"
          title={`Cancel "${pendingCancelRun.routineName}"?`}
          tone="rose"
          onClose={() => setPendingCancelRun(null)}
          actions={
            <>
              <Button size="sm" variant="ghost" onClick={() => setPendingCancelRun(null)}>
                Keep running
              </Button>
              <Button size="sm" variant="solid" tone="rose" onClick={confirmCancelRun}>
                Cancel run
              </Button>
            </>
          }
        >
          <div data-routine-cancel-run-dialog className="space-y-2 text-xs leading-relaxed text-ink-mid">
            <p>
              Cancelling stops the live run immediately, records it as{" "}
              <strong className="font-semibold text-ink">Stopped by user</strong>, and suppresses failure
              notifications.
            </p>
            <p>
              {pendingCancelRun.hasPostHook
                ? "This routine's configured post-run hook will be skipped."
                : "Any configured post-run hook will be skipped."}
            </p>
          </div>
        </ConfirmDialog>
      )}
    </section>
  );
}
