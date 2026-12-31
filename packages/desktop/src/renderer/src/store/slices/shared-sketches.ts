/**
 * Unified Canvas state (ADR-0116 addendum + ADR-0117):
 * - Private sheets live only in this window (`privateSheetsByTab`), never persisted or shared.
 * - Shared sheets are host-saved (`sharedSketchesByTab`, `sharedSketchViews`, `sharedSketchPointers`).
 * - Each tab has at most one `CanvasView` (`selected` + `layout: "hidden" | "beside" | "focus"`).
 */
import type { CanvasAccessLevel, CanvasAccessState } from "@omp-ui/core/canvas-tools";
import {
  confirmSketchEdit,
  dropSketchEdit,
  mergeSketchPointer,
  openSketchView,
  queueSketchEdit,
  receiveSketchEdit,
  type SharedSketchAck,
  type SharedSketchEvent,
  type SharedSketchId,
  type SharedSketchLive,
  type SharedSketchSaveState,
  type SharedSketchSummary,
  type SharedSketchView,
  type SketchAuthor,
  type SketchPointer,
} from "@omp-ui/core/native-share-sketches";
import type { DocAuthor } from "@omp-ui/core/native-share-docs";
import {
  BLANK_SKETCH,
  commitSketch,
  fitSketchSize,
  redoSketch,
  startSketch,
  undoSketch,
  type SketchDoc,
  type SketchItem,
  type SketchOp,
  type SketchSession,
} from "@omp-ui/core/sketch";
import type { ImageAttachment } from "@omp-ui/core/types";
import type { SoloSketchId } from "@omp-ui/core/solo-sketch";
import { backend, displayMessage } from "../../backend";
import { randomId } from "../../lib/random-id";
import { loadSketchBase, sharedSketchBase, sketchSourceOf } from "../../lib/sketch-image";
import { authorFor } from "./native-share-docs";
import type { GetState, SetState } from "./shared";

/** A pointer that stops moving disappears after this long. */
const POINTER_LIFE_MS = 5_000;
export const PRIVATE_CANVAS_MAX_PER_SESSION = 20;

export type CanvasRef =
  | { readonly kind: "private"; readonly id: string }
  | { readonly kind: "solo"; readonly id: SoloSketchId }
  | { readonly kind: "shared"; readonly id: SharedSketchId };

export type CanvasLayout = "hidden" | "beside" | "focus";

export interface CanvasView {
  readonly selected: CanvasRef | null;
  readonly layout: CanvasLayout;
}

export interface PrivateSheet {
  readonly id: string;
  readonly number: number;
  readonly title: string;
  readonly base: ImageAttachment | null;
  readonly session: SketchSession;
  readonly replace: ImageAttachment | null;
  readonly savedDoc: SketchDoc;
}

export interface SharedSketchActivity {
  readonly sketchId: SharedSketchId;
  readonly authorKey: string;
  readonly authorName: string;
  readonly drawing: boolean;
  readonly updatedAt: number;
}

/** The marks of the agent's latest edit on a sheet, for the brief agent cursor. */
export interface SharedAgentEditNotice {
  readonly puts: readonly SketchItem[];
  readonly receivedAt: number;
}

/** The agent asked to show a shared sheet. Nobody's canvas switches by itself. */
export interface SharedRevealRequest {
  readonly sketchId: SharedSketchId;
  readonly receivedAt: number;
}

export interface SharedSketchesSlice {
  canvasByTab: Record<string, CanvasView | undefined>;
  privateSheetsByTab: Record<string, readonly PrivateSheet[] | undefined>;
  sharedSketchesByTab: Record<string, readonly SharedSketchSummary[] | undefined>;
  sharedSketchViews: Record<SharedSketchId, SharedSketchView | undefined>;
  /** Why the last load or edit of a sheet failed. */
  sharedSketchErrors: Record<SharedSketchId, string | undefined>;
  /** Other people's pointers and unfinished marks, by author key. */
  sharedSketchPointers: Record<SharedSketchId, Readonly<Record<string, SketchPointer>> | undefined>;
  /** Stable pre-open activity summaries per tab for the Canvas launcher. */
  sharedSketchActivityByTab: Record<string, readonly SharedSketchActivity[] | undefined>;
  /** Increments on committed edits so visible previews invalidate even when no view is open. */
  sharedSketchPreviewTick: Record<SharedSketchId, number | undefined>;
  /** Last known host save state per shared sheet. */
  sharedSketchSaveById: Record<SharedSketchId, SharedSketchSaveState | undefined>;
  /** True while the reliable transport is disconnected (web/remote). */
  sharedSketchOffline: boolean;
  /** True for retained shared sheets awaiting a fresh snapshot after reconnect. */
  sharedSketchRefreshingById: Record<SharedSketchId, boolean | undefined>;
  /** Per-tab list fetch status so failed reads stay distinct from authoritative empty lists. */
  sharedSketchListStatusByTab: Record<string, "idle" | "loading" | "ready" | "error" | undefined>;
  sharedSketchListErrorByTab: Record<string, string | undefined>;
  /** The agent's access to this session's shared sheets. Unset until read, or when the read fails. */
  sharedSketchAgentAccessByTab: Record<string, CanvasAccessState | undefined>;
  sharedSketchRevealByTab: Record<string, SharedRevealRequest | undefined>;
  sharedSketchLastAgentEdit: Record<SharedSketchId, SharedAgentEditNotice | undefined>;

  registerCanvasFinisher(tabId: string, ref: CanvasRef, finish: () => void): () => void;
  finishActiveCanvas(tabId: string): void;

  openCanvas(tabId: string, target?: CanvasRef): void;
  hideCanvas(tabId: string): void;
  setCanvasFocus(tabId: string, on: boolean): void;

  newPrivateCanvas(tabId: string, base: ImageAttachment | null, replace?: ImageAttachment): Promise<PrivateSheet>;
  pastePrivateCanvases(
    tabId: string,
    expected: CanvasRef,
    images: readonly CanvasPasteImage[],
  ): boolean;
  editPrivateCanvas(tabId: string, id: string, change: SketchOp | "undo" | "redo"): void;
  renamePrivateCanvas(tabId: string, id: string, title: string): void;
  removePrivateCanvas(tabId: string, id: string): void;
  advancePrivateCanvasSaved(tabId: string, id: string, nextReplace: ImageAttachment | null, savedDoc: SketchDoc): void;

  /** Fetches the sheet list and the agent's access. */
  refreshSharedSketches(tabId: string): Promise<void>;
  refreshSharedSketchAgentAccess(tabId: string): Promise<void>;
  setSharedSketchAgentAccess(tabId: string, level: CanvasAccessLevel): Promise<CanvasAccessState>;
  receiveSharedSketchOpen(tabId: string, sketchId: SharedSketchId): void;
  dismissSharedSketchReveal(tabId: string): void;
  /** Fetches the sheet and sends edits that are still waiting. */
  loadSharedSketch(tabId: string, sketchId: SharedSketchId): Promise<void>;
  /** Starts a shared sheet, blank or over a picture, and selects it on success. Throws a message for the user. */
  createSharedSketch(tabId: string, picture: ImageAttachment | null): Promise<SharedSketchSummary>;
  renameSharedSketch(tabId: string, sketchId: SharedSketchId, title: string): Promise<void>;
  removeSharedSketch(tabId: string, sketchId: SharedSketchId): Promise<void>;
  editSharedSketch(sketchId: SharedSketchId, change: SketchOp | "undo" | "redo"): void;
  /** Resolves once the host has every edit made here. Throws a message for the user when it cannot. */
  drainSharedSketchEdits(sketchId: SharedSketchId): Promise<void>;
  receiveSharedSketchEdit(tabId: string, sketchId: SharedSketchId, event: SharedSketchEvent): void;
  receiveSharedSketchPointer(tabId: string, sketchId: SharedSketchId, author: DocAuthor, live: SharedSketchLive | null): void;
  receiveSharedSketchSave(tabId: string, sketchId: SharedSketchId, state: SharedSketchSaveState): void;
  retrySharedSketchSave(tabId: string, sketchId: SharedSketchId): Promise<void>;
  setSharedSketchOffline(offline: boolean): void;
  resyncSharedSketches(): Promise<void>;

  clearTabCanvasState(tabIds: readonly string[]): void;
  clearAllSharedCanvasState(): void;
  clearTabSharedCanvasState(tabId?: string): void;
}

function isOffline(error: unknown): boolean {
  return displayMessage(error) === "remote connection lost";
}

function sameRef(a: CanvasRef | null | undefined, b: CanvasRef | null | undefined): boolean {
  if (!a || !b) return false;
  return a.kind === b.kind && a.id === b.id;
}

export interface CanvasPasteImage {
  readonly base: ImageAttachment;
  readonly width: number;
  readonly height: number;
}

export function isUntouchedBlank(sheet: PrivateSheet): boolean {
  return (
    sheet.base === null &&
    sheet.replace === null &&
    sheet.session.doc.items.length === 0 &&
    sheet.session.undo.length === 0 &&
    sheet.session.redo.length === 0
  );
}

/** How many pasted images fit in `sheets`, counting one reusable selected untouched blank. */
export function privatePasteRoom(sheets: readonly PrivateSheet[], selected: CanvasRef): number {
  const reusable =
    selected.kind === "private" &&
    sheets.some((sheet) => sheet.id === selected.id && isUntouchedBlank(sheet))
      ? 1
      : 0;
  return PRIVATE_CANVAS_MAX_PER_SESSION - sheets.length + reusable;
}

export function createSharedSketchesSlice(set: SetState, get: GetState): SharedSketchesSlice {
  const loads = new Map<SharedSketchId, Promise<void>>();
  /** Sheets asked for again while a load was running. That load may already hold an older drawing. */
  const again = new Set<SharedSketchId>();
  const sending = new Map<SharedSketchId, Promise<void>>();
  const pointerTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const activityTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Monotonically increasing private sheet number per tab. */
  const nextPrivateNumber = new Map<string, number>();
  /** Per-tab generation bumped on tab removal or shared-state invalidation. */
  const tabGeneration = new Map<string, number>();
  /** Per-tab list refresh request sequence to ignore stale list completions. */
  const listRequestSeq = new Map<string, number>();
  /** Per-tab agent access request sequence. The newest answer wins. */
  const accessRequestSeq = new Map<string, number>();
  /** Tab-and-selection-scoped finish callback registered by the mounted CanvasPane. */
  const finishers = new Map<string, { ref: CanvasRef; finish: () => void }>();

  const genOf = (tabId: string): number => tabGeneration.get(tabId) ?? 0;
  const bumpGen = (tabId: string): number => {
    const next = genOf(tabId) + 1;
    tabGeneration.set(tabId, next);
    return next;
  };

  const viewOf = (sketchId: SharedSketchId): SharedSketchView | undefined => get().sharedSketchViews[sketchId];
  const put = (view: SharedSketchView): void =>
    set((s) => ({ sharedSketchViews: { ...s.sharedSketchViews, [view.sketchId]: view } }));

  const putPointer = (sketchId: SharedSketchId, key: string, pointer: SketchPointer | undefined): void =>
    set((s) => {
      const { [key]: _previous, ...others } = s.sharedSketchPointers[sketchId] ?? {};
      return {
        sharedSketchPointers: {
          ...s.sharedSketchPointers,
          [sketchId]: pointer === undefined ? others : { ...others, [key]: pointer },
        },
      };
    });

  const setError = (sketchId: SharedSketchId, message: string | undefined): void => {
    if (get().sharedSketchErrors[sketchId] === message) return;
    set((s) => ({ sharedSketchErrors: { ...s.sharedSketchErrors, [sketchId]: message } }));
  };

  const fail = (sketchId: SharedSketchId, error: unknown): void => {
    const message = displayMessage(error);
    setError(sketchId, message === "Forbidden" ? "You don't have access to this canvas right now." : message);
  };

  const isSelectionValid = (tabId: string, ref: CanvasRef | null | undefined): ref is CanvasRef => {
    if (!ref) return false;
    const s = get();
    if (ref.kind === "private") {
      return (s.privateSheetsByTab[tabId] ?? []).some((sheet) => sheet.id === ref.id);
    }
    const list = s.sharedSketchesByTab[tabId];
    if (list !== undefined) return list.some((sheet) => sheet.sketchId === ref.id);
    return s.sharedSketchViews[ref.id]?.tabId === tabId;
  };

  const finishActiveCanvas = (tabId: string): void => {
    const entry = finishers.get(tabId);
    if (!entry) return;
    const current = get().canvasByTab[tabId];
    if (!current || current.layout === "hidden" || !sameRef(current.selected, entry.ref)) return;
    if (!isSelectionValid(tabId, entry.ref)) return;
    entry.finish();
  };

  const allocatePrivateSheet = (
    tabId: string,
    base: ImageAttachment | null,
    session: SketchSession,
    replace: ImageAttachment | null,
  ): PrivateSheet => {
    const number = (nextPrivateNumber.get(tabId) ?? 0) + 1;
    nextPrivateNumber.set(tabId, number);
    return {
      id: randomId(),
      number,
      title: `Canvas ${number}`,
      base,
      session,
      replace,
      savedDoc: session.doc,
    };
  };

  const clearActivityForSheet = (tabId: string, sketchId: SharedSketchId): void => {
    const prefix = `${tabId}\0${sketchId}\0`;
    for (const [k, timer] of activityTimers) {
      if (k.startsWith(prefix)) {
        clearTimeout(timer);
        activityTimers.delete(k);
      }
    }
    set((s) => {
      const existing = s.sharedSketchActivityByTab[tabId];
      if (!existing || !existing.some((a) => a.sketchId === sketchId)) return s;
      const next = existing.filter((a) => a.sketchId !== sketchId);
      return {
        sharedSketchActivityByTab: {
          ...s.sharedSketchActivityByTab,
          [tabId]: next.length > 0 ? next : undefined,
        },
      };
    });
  };

  const upsertActivity = (
    tabId: string,
    sketchId: SharedSketchId,
    author: SketchAuthor,
    drawing: boolean,
  ): void => {
    const cur = get().sharedSketchActivityByTab[tabId] ?? [];
    const existing = cur.find((a) => a.sketchId === sketchId && a.authorKey === author.key);
    // Avoid rerendering the launcher on every pointer coordinate when summary is unchanged.
    if (existing && existing.drawing === drawing && existing.authorName === author.name) {
      return;
    }
    const nextEntry: SharedSketchActivity = {
      sketchId,
      authorKey: author.key,
      authorName: author.name,
      drawing,
      updatedAt: Date.now(),
    };
    const next = [
      nextEntry,
      ...cur.filter((a) => !(a.sketchId === sketchId && a.authorKey === author.key)),
    ];
    set((s) => ({
      sharedSketchActivityByTab: { ...s.sharedSketchActivityByTab, [tabId]: next },
    }));
  };

  const removeActivity = (tabId: string, sketchId: SharedSketchId, authorKey: string): void => {
    const cur = get().sharedSketchActivityByTab[tabId];
    if (!cur || !cur.some((a) => a.sketchId === sketchId && a.authorKey === authorKey)) return;
    const next = cur.filter((a) => !(a.sketchId === sketchId && a.authorKey === authorKey));
    set((s) => ({
      sharedSketchActivityByTab: {
        ...s.sharedSketchActivityByTab,
        [tabId]: next.length > 0 ? next : undefined,
      },
    }));
  };

  /** Shows someone at work on a sheet until they stop for `POINTER_LIFE_MS`. */
  const noteActivity = (tabId: string, sketchId: SharedSketchId, author: SketchAuthor, drawing: boolean): void => {
    const key = `${tabId}\0${sketchId}\0${author.key}`;
    clearTimeout(activityTimers.get(key));
    upsertActivity(tabId, sketchId, author, drawing);
    activityTimers.set(
      key,
      setTimeout(() => {
        activityTimers.delete(key);
        removeActivity(tabId, sketchId, author.key);
      }, POINTER_LIFE_MS),
    );
  };

  function mergeSaveState(
    prev: SharedSketchSaveState | undefined,
    incoming: SharedSketchSaveState,
  ): SharedSketchSaveState {
    if (!prev || prev.epoch !== incoming.epoch) return incoming;
    // Same epoch: never let an older snapshot regress a newer watermark or reassert a cleared failure.
    if (incoming.savedRevision < prev.savedRevision) {
      return {
        epoch: prev.epoch,
        revision: Math.max(prev.revision, incoming.revision),
        savedRevision: prev.savedRevision,
        failed: prev.failed,
      };
    }
    if (incoming.savedRevision === prev.savedRevision && incoming.revision < prev.revision) {
      return {
        epoch: prev.epoch,
        revision: prev.revision,
        savedRevision: prev.savedRevision,
        failed: prev.failed,
      };
    }
    return incoming;
  }

  async function fetchSheet(tabId: string, sketchId: SharedSketchId): Promise<void> {
    const gen = genOf(tabId);
    try {
      do {
        again.delete(sketchId);
        const snapshot = await backend.sharedSketchOpen(tabId, sketchId);
        if (genOf(tabId) !== gen) return;
        const list = get().sharedSketchesByTab[tabId];
        if (list !== undefined && !list.some((sheet) => sheet.sketchId === sketchId)) return;
        const prevView = viewOf(sketchId);
        put(openSketchView(snapshot, prevView));
        set((s) => {
          const nextSave = { ...s.sharedSketchSaveById };
          if (snapshot.save) {
            nextSave[sketchId] = mergeSaveState(nextSave[sketchId], snapshot.save);
          } else if (prevView && prevView.epoch !== snapshot.epoch) {
            delete nextSave[sketchId];
          }
          const nextRefreshing = { ...s.sharedSketchRefreshingById };
          delete nextRefreshing[sketchId];
          return {
            sharedSketchSaveById: nextSave,
            sharedSketchRefreshingById: nextRefreshing,
          };
        });
      } while (again.has(sketchId));
      if (genOf(tabId) !== gen) return;
      setError(sketchId, undefined);
      void send(sketchId);
    } catch (error) {
      if (genOf(tabId) !== gen) return;
      set((s) => {
        const nextRefreshing = { ...s.sharedSketchRefreshingById };
        delete nextRefreshing[sketchId];
        return { sharedSketchRefreshingById: nextRefreshing };
      });
      if (!isOffline(error)) fail(sketchId, error);
    }
  }

  function load(tabId: string, sketchId: SharedSketchId): Promise<void> {
    let running = loads.get(sketchId);
    if (running === undefined) {
      running = fetchSheet(tabId, sketchId).finally(() => loads.delete(sketchId));
      loads.set(sketchId, running);
    } else {
      again.add(sketchId);
    }
    return running;
  }

  /** Sends waiting edits. Returns the run already in progress when there is one. */
  function send(sketchId: SharedSketchId): Promise<void> {
    const running = sending.get(sketchId);
    if (running !== undefined) return running;
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    sending.set(sketchId, promise);
    void sendWaiting(sketchId).then(resolve, reject);
    return promise;
  }

  /** One at a time, so the host sees edits in the order they were made. */
  async function sendWaiting(sketchId: SharedSketchId): Promise<void> {
    try {
      for (;;) {
        const view = viewOf(sketchId);
        const edit = view?.pending.find((waiting) => waiting.revision === null);
        if (view === undefined || edit === undefined) return;
        let ack: SharedSketchAck;
        try {
          ack = await backend.sharedSketchEdit(view.tabId, sketchId, { opId: edit.opId, op: edit.op });
        } catch (error) {
          if (isOffline(error)) return; // Stays queued. The resync after reconnecting sends it again.
          const now = viewOf(sketchId);
          if (now !== undefined) put(dropSketchEdit(now, edit.opId));
          fail(sketchId, error);
          continue;
        }
        const now = viewOf(sketchId);
        if (now === undefined) return;
        if (ack.epoch === now.epoch) put(confirmSketchEdit(now, edit.opId, ack));
        else await load(view.tabId, sketchId);
      }
    } finally {
      // Here and not after `send` settles, so an edit queued in between starts a new run.
      sending.delete(sketchId);
    }
  }

  async function refreshList(tabId: string): Promise<void> {
    const gen = genOf(tabId);
    const seq = (listRequestSeq.get(tabId) ?? 0) + 1;
    listRequestSeq.set(tabId, seq);
    set((s) => ({
      sharedSketchListStatusByTab: { ...s.sharedSketchListStatusByTab, [tabId]: "loading" },
      sharedSketchListErrorByTab: { ...s.sharedSketchListErrorByTab, [tabId]: undefined },
    }));
    let list: readonly SharedSketchSummary[];
    try {
      list = await backend.sharedSketchList(tabId);
    } catch (error) {
      if (genOf(tabId) !== gen || listRequestSeq.get(tabId) !== seq) return;
      set((s) => ({
        sharedSketchListStatusByTab: { ...s.sharedSketchListStatusByTab, [tabId]: "error" },
        sharedSketchListErrorByTab: {
          ...s.sharedSketchListErrorByTab,
          [tabId]: displayMessage(error),
        },
      }));
      return; // Offline, asleep, or sharing is off. Keep last good list.
    }
    if (genOf(tabId) !== gen || listRequestSeq.get(tabId) !== seq) return;
    const ids = new Set(list.map((sheet) => sheet.sketchId));
    set((s) => {
      const views = { ...s.sharedSketchViews };
      const pointers = { ...s.sharedSketchPointers };
      const errors = { ...s.sharedSketchErrors };
      const saves = { ...s.sharedSketchSaveById };
      const refreshing = { ...s.sharedSketchRefreshingById };
      const agentEdits = { ...s.sharedSketchLastAgentEdit };
      const reveal = s.sharedSketchRevealByTab[tabId];
      for (const view of Object.values(views)) {
        if (view !== undefined && view.tabId === tabId && !ids.has(view.sketchId)) {
          delete views[view.sketchId];
          delete pointers[view.sketchId];
          delete errors[view.sketchId];
          delete saves[view.sketchId];
          delete refreshing[view.sketchId];
          delete agentEdits[view.sketchId];
        }
      }
      const cur = s.canvasByTab[tabId];
      const missingSelected = cur?.selected?.kind === "shared" && !ids.has(cur.selected.id);
      const existingActivity = s.sharedSketchActivityByTab[tabId];
      const nextActivity = existingActivity?.filter((a) => ids.has(a.sketchId));
      return {
        sharedSketchesByTab: { ...s.sharedSketchesByTab, [tabId]: list },
        sharedSketchListStatusByTab: { ...s.sharedSketchListStatusByTab, [tabId]: "ready" },
        sharedSketchListErrorByTab: { ...s.sharedSketchListErrorByTab, [tabId]: undefined },
        sharedSketchViews: views,
        sharedSketchPointers: pointers,
        sharedSketchErrors: errors,
        sharedSketchSaveById: saves,
        sharedSketchRefreshingById: refreshing,
        sharedSketchLastAgentEdit: agentEdits,
        ...(reveal !== undefined && !ids.has(reveal.sketchId)
          ? { sharedSketchRevealByTab: { ...s.sharedSketchRevealByTab, [tabId]: undefined } }
          : {}),
        ...(existingActivity !== undefined
          ? {
              sharedSketchActivityByTab: {
                ...s.sharedSketchActivityByTab,
                [tabId]: nextActivity && nextActivity.length > 0 ? nextActivity : undefined,
              },
            }
          : {}),
        ...(missingSelected
          ? { canvasByTab: { ...s.canvasByTab, [tabId]: { selected: null, layout: "hidden" } } }
          : {}),
      };
    });
  }

  return {
    canvasByTab: {},
    privateSheetsByTab: {},
    sharedSketchesByTab: {},
    sharedSketchViews: {},
    sharedSketchErrors: {},
    sharedSketchPointers: {},
    sharedSketchActivityByTab: {},
    sharedSketchPreviewTick: {},
    sharedSketchSaveById: {},
    sharedSketchOffline: false,
    sharedSketchRefreshingById: {},
    sharedSketchListStatusByTab: {},
    sharedSketchListErrorByTab: {},
    sharedSketchAgentAccessByTab: {},
    sharedSketchRevealByTab: {},
    sharedSketchLastAgentEdit: {},

    registerCanvasFinisher(tabId, ref, finish) {
      finishers.set(tabId, { ref, finish });
      return () => {
        const cur = finishers.get(tabId);
        if (cur?.finish === finish) finishers.delete(tabId);
      };
    },

    finishActiveCanvas,

    openCanvas(tabId, target) {
      finishActiveCanvas(tabId);
      const s = get();
      const cur = s.canvasByTab[tabId];
      const wasVisible = cur !== undefined && cur.layout !== "hidden";
      const nextLayout: CanvasLayout = target && wasVisible ? cur.layout : "beside";

      if (target) {
        set((state) => ({
          canvasByTab: { ...state.canvasByTab, [tabId]: { selected: target, layout: nextLayout } },
          sharedArtifactPaneOpenByTab: { ...state.sharedArtifactPaneOpenByTab, [tabId]: false },
        }));
        return;
      }

      // Reopen last valid selection if present.
      if (isSelectionValid(tabId, cur?.selected)) {
        set((state) => ({
          canvasByTab: { ...state.canvasByTab, [tabId]: { selected: cur!.selected, layout: "beside" } },
          sharedArtifactPaneOpenByTab: { ...state.sharedArtifactPaneOpenByTab, [tabId]: false },
        }));
        return;
      }

      // Guest: open most recently created shared sheet, or null (empty state).
      if (s.state?.guestSession != null) {
        const shared = s.sharedSketchesByTab[tabId] ?? [];
        const latest = shared.at(-1);
        const selected: CanvasRef | null = latest ? { kind: "shared", id: latest.sketchId } : null;
        set((state) => ({
          canvasByTab: { ...state.canvasByTab, [tabId]: { selected, layout: "beside" } },
          sharedArtifactPaneOpenByTab: { ...state.sharedArtifactPaneOpenByTab, [tabId]: false },
        }));
        return;
      }

      // Owner: reuse an untouched blank private sheet, or create one synchronously.
      const existing = s.privateSheetsByTab[tabId] ?? [];
      const blank = existing.find(isUntouchedBlank);
      if (blank) {
        set((state) => ({
          canvasByTab: {
            ...state.canvasByTab,
            [tabId]: { selected: { kind: "private", id: blank.id }, layout: "beside" },
          },
          sharedArtifactPaneOpenByTab: { ...state.sharedArtifactPaneOpenByTab, [tabId]: false },
        }));
        return;
      }

      if (existing.length >= PRIVATE_CANVAS_MAX_PER_SESSION) {
        // Cannot auto-create when full; open with no selection so switcher/UI can explain.
        set((state) => ({
          canvasByTab: { ...state.canvasByTab, [tabId]: { selected: null, layout: "beside" } },
          sharedArtifactPaneOpenByTab: { ...state.sharedArtifactPaneOpenByTab, [tabId]: false },
        }));
        return;
      }

      const sheet = allocatePrivateSheet(tabId, null, startSketch({ ...BLANK_SKETCH, items: [] }), null);
      set((state) => ({
        privateSheetsByTab: {
          ...state.privateSheetsByTab,
          [tabId]: [...(state.privateSheetsByTab[tabId] ?? []), sheet],
        },
        canvasByTab: {
          ...state.canvasByTab,
          [tabId]: { selected: { kind: "private", id: sheet.id }, layout: "beside" },
        },
        sharedArtifactPaneOpenByTab: { ...state.sharedArtifactPaneOpenByTab, [tabId]: false },
      }));
    },

    hideCanvas(tabId) {
      finishActiveCanvas(tabId);
      set((s) => {
        const cur = s.canvasByTab[tabId];
        if (!cur || cur.layout === "hidden") return s;
        return {
          canvasByTab: {
            ...s.canvasByTab,
            [tabId]: { selected: cur.selected, layout: "hidden" },
          },
        };
      });
    },

    setCanvasFocus(tabId, on) {
      set((s) => {
        const cur = s.canvasByTab[tabId];
        if (!cur || cur.layout === "hidden") return s;
        const nextLayout: CanvasLayout = on ? "focus" : "beside";
        if (cur.layout === nextLayout) return s;
        return {
          canvasByTab: {
            ...s.canvasByTab,
            [tabId]: { selected: cur.selected, layout: nextLayout },
          },
        };
      });
    },

    async newPrivateCanvas(tabId, base, replace) {
      finishActiveCanvas(tabId);
      const gen = genOf(tabId);
      const existing = get().privateSheetsByTab[tabId] ?? [];

      // Resume existing private edit for the exact same attachment object.
      if (replace) {
        const match = existing.find((sheet) => sheet.replace === replace);
        if (match) {
          get().openCanvas(tabId, { kind: "private", id: match.id });
          return match;
        }
      }

      // Reuse an untouched blank when requesting a new blank.
      if (base === null && !replace) {
        const blank = existing.find(isUntouchedBlank);
        if (blank) {
          get().openCanvas(tabId, { kind: "private", id: blank.id });
          return blank;
        }
      }

      if (existing.length >= PRIVATE_CANVAS_MAX_PER_SESSION) {
        throw new Error(
          `This session already has ${PRIVATE_CANVAS_MAX_PER_SESSION} private canvases. Remove one from the Canvas switcher first.`,
        );
      }

      let resolvedBase = base;
      let doc: SketchDoc = { ...BLANK_SKETCH, items: [] };
      if (base !== null) {
        const source = sketchSourceOf(base);
        if (source) {
          resolvedBase = source.base;
          doc = source.doc;
        } else {
          const img = await loadSketchBase(base);
          if (genOf(tabId) !== gen) {
            throw new Error("Session closed before image finished loading.");
          }
          const size = fitSketchSize(img.naturalWidth, img.naturalHeight);
          doc = { ...size, items: [] };
        }
      }

      const afterExisting = get().privateSheetsByTab[tabId] ?? [];
      if (afterExisting.length >= PRIVATE_CANVAS_MAX_PER_SESSION) {
        throw new Error(
          `This session already has ${PRIVATE_CANVAS_MAX_PER_SESSION} private canvases. Remove one from the Canvas switcher first.`,
        );
      }

      const sheet = allocatePrivateSheet(tabId, resolvedBase, startSketch(doc), replace ?? null);
      const cur = get().canvasByTab[tabId];
      const nextLayout: CanvasLayout = cur && cur.layout !== "hidden" ? cur.layout : "beside";
      set((s) => ({
        privateSheetsByTab: {
          ...s.privateSheetsByTab,
          [tabId]: [...(s.privateSheetsByTab[tabId] ?? []), sheet],
        },
        canvasByTab: {
          ...s.canvasByTab,
          [tabId]: { selected: { kind: "private", id: sheet.id }, layout: nextLayout },
        },
        sharedArtifactPaneOpenByTab: { ...s.sharedArtifactPaneOpenByTab, [tabId]: false },
      }));
      return sheet;
    },

    pastePrivateCanvases(tabId, expected, images) {
      if (images.length === 0) return false;
      const before = get();
      if (before.state?.guestSession != null) return false;
      const viewBefore = before.canvasByTab[tabId];
      if (!viewBefore || viewBefore.layout === "hidden") return false;
      if (!sameRef(viewBefore.selected, expected)) return false;
      if (!isSelectionValid(tabId, expected)) return false;

      finishActiveCanvas(tabId);

      const after = get();
      if (after.state?.guestSession != null) return false;
      const viewAfter = after.canvasByTab[tabId];
      if (!viewAfter || viewAfter.layout === "hidden") return false;
      if (!sameRef(viewAfter.selected, expected)) return false;
      if (!isSelectionValid(tabId, expected)) return false;

      const sheets = after.privateSheetsByTab[tabId] ?? [];
      if (images.length > privatePasteRoom(sheets, expected)) {
        throw new Error(
          `This session can have up to ${PRIVATE_CANVAS_MAX_PER_SESSION} private canvases. Paste fewer images or remove a canvas from the switcher.`,
        );
      }

      const reuseIndex =
        expected.kind === "private"
          ? sheets.findIndex((sheet) => sheet.id === expected.id && isUntouchedBlank(sheet))
          : -1;

      const nextList = sheets.slice();
      let firstId: string | null = null;
      for (let i = 0; i < images.length; i += 1) {
        const { base, width, height } = images[i]!;
        const session = startSketch({ ...fitSketchSize(width, height), items: [] });
        if (i === 0 && reuseIndex !== -1) {
          const existing = nextList[reuseIndex]!;
          nextList[reuseIndex] = {
            ...existing,
            base,
            session,
            replace: null,
            savedDoc: session.doc,
          };
          firstId = existing.id;
        } else {
          const created = allocatePrivateSheet(tabId, base, session, null);
          nextList.push(created);
          if (i === 0) firstId = created.id;
        }
      }

      if (firstId === null) return false;
      set((s) => ({
        privateSheetsByTab: { ...s.privateSheetsByTab, [tabId]: nextList },
        canvasByTab: {
          ...s.canvasByTab,
          [tabId]: { selected: { kind: "private", id: firstId }, layout: viewAfter.layout },
        },
        sharedArtifactPaneOpenByTab: { ...s.sharedArtifactPaneOpenByTab, [tabId]: false },
      }));
      return true;
    },

    editPrivateCanvas(tabId, id, change) {
      set((s) => {
        const list = s.privateSheetsByTab[tabId];
        if (!list) return s;
        const idx = list.findIndex((sheet) => sheet.id === id);
        if (idx === -1) return s;
        const sheet = list[idx];
        const nextSession =
          change === "undo"
            ? undoSketch(sheet.session)
            : change === "redo"
              ? redoSketch(sheet.session)
              : commitSketch(sheet.session, change);
        if (nextSession === sheet.session) return s;
        const nextList = list.slice();
        nextList[idx] = { ...sheet, session: nextSession };
        return {
          privateSheetsByTab: { ...s.privateSheetsByTab, [tabId]: nextList },
        };
      });
    },

    renamePrivateCanvas(tabId, id, title) {
      set((s) => {
        const list = s.privateSheetsByTab[tabId];
        if (!list) return s;
        const idx = list.findIndex((sheet) => sheet.id === id);
        if (idx === -1) return s;
        const nextList = list.slice();
        nextList[idx] = { ...list[idx], title };
        return {
          privateSheetsByTab: { ...s.privateSheetsByTab, [tabId]: nextList },
        };
      });
    },

    removePrivateCanvas(tabId, id) {
      set((s) => {
        const list = s.privateSheetsByTab[tabId];
        if (!list) return s;
        const nextList = list.filter((sheet) => sheet.id !== id);
        const cur = s.canvasByTab[tabId];
        const deletingSelected = cur?.selected?.kind === "private" && cur.selected.id === id;
        return {
          privateSheetsByTab: { ...s.privateSheetsByTab, [tabId]: nextList },
          ...(deletingSelected
            ? { canvasByTab: { ...s.canvasByTab, [tabId]: { selected: null, layout: "hidden" } } }
            : {}),
        };
      });
    },

    advancePrivateCanvasSaved(tabId, id, nextReplace, savedDoc) {
      set((s) => {
        const list = s.privateSheetsByTab[tabId];
        if (!list) return s;
        const idx = list.findIndex((sheet) => sheet.id === id);
        if (idx === -1) return s;
        const nextList = list.slice();
        nextList[idx] = { ...list[idx], replace: nextReplace, savedDoc };
        return {
          privateSheetsByTab: { ...s.privateSheetsByTab, [tabId]: nextList },
        };
      });
    },

    loadSharedSketch: load,

    async refreshSharedSketches(tabId) {
      await Promise.all([refreshList(tabId), get().refreshSharedSketchAgentAccess(tabId)]);
    },

    async refreshSharedSketchAgentAccess(tabId) {
      const gen = genOf(tabId);
      const seq = (accessRequestSeq.get(tabId) ?? 0) + 1;
      accessRequestSeq.set(tabId, seq);
      let access: CanvasAccessState | undefined;
      try {
        access = await backend.sharedSketchAgentAccess(tabId);
      } catch {
        // Left unset: the canvases still work without the agent.
      }
      if (genOf(tabId) !== gen || accessRequestSeq.get(tabId) !== seq) return;
      set((s) => ({
        sharedSketchAgentAccessByTab: { ...s.sharedSketchAgentAccessByTab, [tabId]: access },
        ...(access === undefined || access.effectiveLevel === "off"
          ? { sharedSketchRevealByTab: { ...s.sharedSketchRevealByTab, [tabId]: undefined } }
          : {}),
      }));
    },

    async setSharedSketchAgentAccess(tabId, level) {
      const generation = get().sharedSketchAgentAccessByTab[tabId]?.generation ?? "";
      const state = await backend.sharedSketchSetAgentAccess(tabId, level, generation);
      set((s) => ({
        sharedSketchAgentAccessByTab: { ...s.sharedSketchAgentAccessByTab, [tabId]: state },
      }));
      return state;
    },

    receiveSharedSketchOpen(tabId, sketchId) {
      if (get().sharedSketchAgentAccessByTab[tabId]?.effectiveLevel === "off") return;
      set((s) => ({
        sharedSketchRevealByTab: {
          ...s.sharedSketchRevealByTab,
          [tabId]: { sketchId, receivedAt: Date.now() },
        },
      }));
    },

    dismissSharedSketchReveal(tabId) {
      set((s) => ({
        sharedSketchRevealByTab: { ...s.sharedSketchRevealByTab, [tabId]: undefined },
      }));
    },

    async createSharedSketch(tabId, picture) {
      finishActiveCanvas(tabId);
      const gen = genOf(tabId);
      const { size, base } = picture === null ? { size: BLANK_SKETCH, base: null } : await sharedSketchBase(picture);
      const summary = await backend.sharedSketchCreate(tabId, size, base);
      if (genOf(tabId) !== gen) return summary;
      // Upsert immediately so selection is valid before list refresh completes.
      set((s) => {
        const prev = s.sharedSketchesByTab[tabId] ?? [];
        const has = prev.some((item) => item.sketchId === summary.sketchId);
        return {
          sharedSketchesByTab: {
            ...s.sharedSketchesByTab,
            [tabId]: has ? prev : [...prev, summary],
          },
        };
      });
      get().openCanvas(tabId, { kind: "shared", id: summary.sketchId });
      void get().refreshSharedSketches(tabId);
      return summary;
    },

    async renameSharedSketch(tabId, sketchId, title) {
      await backend.sharedSketchRename(tabId, sketchId, title);
      await get().refreshSharedSketches(tabId);
    },

    async removeSharedSketch(tabId, sketchId) {
      await backend.sharedSketchRemove(tabId, sketchId);
      clearActivityForSheet(tabId, sketchId);
      await get().refreshSharedSketches(tabId);
    },

    editSharedSketch(sketchId, change) {
      const view = viewOf(sketchId);
      if (view === undefined) return;
      let next: SharedSketchView;
      try {
        next = queueSketchEdit(view, change, randomId());
      } catch (error) {
        fail(sketchId, error);
        return;
      }
      if (next === view) return;
      put(next);
      setError(sketchId, undefined);
      set((s) => ({
        sharedSketchPreviewTick: {
          ...s.sharedSketchPreviewTick,
          [sketchId]: (s.sharedSketchPreviewTick[sketchId] ?? 0) + 1,
        },
      }));
      void send(sketchId);
    },

    async drainSharedSketchEdits(sketchId) {
      const waiting = (): boolean => viewOf(sketchId)?.pending.some((edit) => edit.revision === null) === true;
      if (!waiting() && !sending.has(sketchId)) return;
      await send(sketchId);
      if (waiting()) throw new Error("Could not sync your latest marks. Try again.");
    },

    receiveSharedSketchEdit(tabId, sketchId, event) {
      // Invalidate visible previews even when no view exists.
      set((s) => ({
        sharedSketchPreviewTick: {
          ...s.sharedSketchPreviewTick,
          [sketchId]: (s.sharedSketchPreviewTick[sketchId] ?? 0) + 1,
        },
      }));
      if (event.author.kind === "agent" && event.op.type === "delta") {
        const { put: puts } = event.op;
        set((s) => ({
          sharedSketchLastAgentEdit: {
            ...s.sharedSketchLastAgentEdit,
            [sketchId]: { puts, receivedAt: Date.now() },
          },
        }));
        if (get().sharedSketchesByTab[tabId]?.some((sheet) => sheet.sketchId === sketchId)) {
          noteActivity(tabId, sketchId, event.author, true);
        }
      }
      const view = viewOf(sketchId);
      if (view === undefined) {
        if (loads.has(sketchId)) again.add(sketchId);
        return;
      }
      if (view.tabId !== tabId) return;
      if (event.op.type === "add") {
        // The finished mark takes over from the live one with the same id.
        const added = new Set(event.op.items.map((item) => item.id));
        for (const [key, pointer] of Object.entries(get().sharedSketchPointers[sketchId] ?? {})) {
          if (pointer.mark !== null && added.has(pointer.mark.id)) putPointer(sketchId, key, { ...pointer, mark: null });
        }
      }
      const next = receiveSketchEdit(view, event);
      if (next === null) void load(view.tabId, sketchId);
      else if (next !== view) put(next);
    },

    receiveSharedSketchPointer(tabId, sketchId, author, live) {
      if (author.key === authorFor(get).key) return;
      const list = get().sharedSketchesByTab[tabId];
      const view = viewOf(sketchId);
      const known =
        (list !== undefined && list.some((sheet) => sheet.sketchId === sketchId)) ||
        (view !== undefined && view.tabId === tabId);
      if (!known) return;

      // Track pre-open activity for known, authorized sheets.
      if (live === null) {
        const actKey = `${tabId}\0${sketchId}\0${author.key}`;
        clearTimeout(activityTimers.get(actKey));
        activityTimers.delete(actKey);
        removeActivity(tabId, sketchId, author.key);
      } else {
        noteActivity(tabId, sketchId, author, live.mark !== null);
      }

      // Full pointer and transient marks are kept for open views only.
      if (view === undefined || view.tabId !== tabId) return;
      const timer = `${sketchId}\0${author.key}`;
      clearTimeout(pointerTimers.get(timer));
      if (live === null) {
        pointerTimers.delete(timer);
        putPointer(sketchId, author.key, undefined);
        return;
      }
      const previous = get().sharedSketchPointers[sketchId]?.[author.key];
      putPointer(sketchId, author.key, mergeSketchPointer(previous, author, live));
      pointerTimers.set(
        timer,
        setTimeout(() => {
          pointerTimers.delete(timer);
          putPointer(sketchId, author.key, undefined);
        }, POINTER_LIFE_MS),
      );
    },

    receiveSharedSketchSave(tabId, sketchId, state) {
      const view = viewOf(sketchId);
      if (view && view.tabId !== tabId) return;
      if (!view) {
        const list = get().sharedSketchesByTab[tabId];
        if (!list?.some((item) => item.sketchId === sketchId)) return;
      }
      if (view && (view.epoch !== state.epoch || state.revision > view.revision)) {
        // Unknown epoch or ahead-of-view revision: resnapshot.
        void load(tabId, sketchId);
      }
      set((s) => ({
        sharedSketchSaveById: {
          ...s.sharedSketchSaveById,
          [sketchId]: mergeSaveState(s.sharedSketchSaveById[sketchId], state),
        },
      }));
    },

    async retrySharedSketchSave(tabId, sketchId) {
      const gen = genOf(tabId);
      const state = await backend.sharedSketchRetrySave(tabId, sketchId);
      if (genOf(tabId) !== gen) return;
      set((s) => ({
        sharedSketchSaveById: {
          ...s.sharedSketchSaveById,
          [sketchId]: mergeSaveState(s.sharedSketchSaveById[sketchId], state),
        },
      }));
    },

    setSharedSketchOffline(offline) {
      set((s) => {
        if (s.sharedSketchOffline === offline) return s;
        return { sharedSketchOffline: offline };
      });
    },

    async resyncSharedSketches() {
      const { activeTabId, refreshSharedSketches, ...before } = get();
      const tabIds = new Set<string>(Object.keys(before.sharedSketchesByTab));
      for (const [tabId, cv] of Object.entries(before.canvasByTab)) {
        if (cv?.selected?.kind === "shared") tabIds.add(tabId);
      }
      if (activeTabId) tabIds.add(activeTabId);
      // Mark retained shared views refreshing until their fresh snapshots return.
      const refreshingInit: Record<SharedSketchId, boolean> = {};
      for (const view of Object.values(before.sharedSketchViews)) {
        if (view) refreshingInit[view.sketchId] = true;
      }
      if (Object.keys(refreshingInit).length > 0) {
        set((s) => ({
          sharedSketchRefreshingById: { ...s.sharedSketchRefreshingById, ...refreshingInit },
        }));
      }
      await Promise.all([...tabIds].map(refreshSharedSketches));
      const { sharedSketchViews, canvasByTab } = get();
      // Reload only shared IDs and retained shared views, never private IDs.
      const sheets = new Map<SharedSketchId, string>();
      for (const [tabId, cv] of Object.entries(canvasByTab)) {
        if (cv?.selected?.kind === "shared") sheets.set(cv.selected.id, tabId);
      }
      for (const view of Object.values(sharedSketchViews)) {
        if (view) sheets.set(view.sketchId, view.tabId);
      }
      await Promise.all([...sheets].map(([sketchId, tabId]) => load(tabId, sketchId)));
      set({ sharedSketchOffline: false });
    },

    clearTabCanvasState(tabIds) {
      if (tabIds.length === 0) return;
      get().clearTabSoloCanvasState(tabIds);
      const gone = new Set(tabIds);
      for (const tabId of gone) {
        bumpGen(tabId);
        nextPrivateNumber.delete(tabId);
        listRequestSeq.delete(tabId);
        accessRequestSeq.delete(tabId);
        finishers.delete(tabId);
      }
      for (const [k, timer] of activityTimers) {
        const tabId = k.split("\0")[0];
        if (gone.has(tabId)) {
          clearTimeout(timer);
          activityTimers.delete(k);
        }
      }
      set((s) => {
        const canvasByTab = { ...s.canvasByTab };
        const privateSheetsByTab = { ...s.privateSheetsByTab };
        const sharedSketchesByTab = { ...s.sharedSketchesByTab };
        const sharedSketchActivityByTab = { ...s.sharedSketchActivityByTab };
        const sharedSketchViews = { ...s.sharedSketchViews };
        const sharedSketchErrors = { ...s.sharedSketchErrors };
        const sharedSketchPointers = { ...s.sharedSketchPointers };
        const sharedSketchAgentAccessByTab = { ...s.sharedSketchAgentAccessByTab };
        const sharedSketchRevealByTab = { ...s.sharedSketchRevealByTab };
        const sharedSketchLastAgentEdit = { ...s.sharedSketchLastAgentEdit };

        const removedSketchIds = new Set<SharedSketchId>();
        for (const tabId of gone) {
          for (const sheet of sharedSketchesByTab[tabId] ?? []) removedSketchIds.add(sheet.sketchId);
          delete canvasByTab[tabId];
          delete privateSheetsByTab[tabId];
          delete sharedSketchesByTab[tabId];
          delete sharedSketchActivityByTab[tabId];
          delete sharedSketchAgentAccessByTab[tabId];
          delete sharedSketchRevealByTab[tabId];
        }
        for (const view of Object.values(sharedSketchViews)) {
          if (view && gone.has(view.tabId)) removedSketchIds.add(view.sketchId);
        }
        for (const sketchId of removedSketchIds) {
          delete sharedSketchViews[sketchId];
          delete sharedSketchErrors[sketchId];
          delete sharedSketchPointers[sketchId];
          delete sharedSketchLastAgentEdit[sketchId];
          for (const [k, timer] of pointerTimers) {
            if (k.startsWith(`${sketchId}\0`)) {
              clearTimeout(timer);
              pointerTimers.delete(k);
            }
          }
        }
        return {
          canvasByTab,
          privateSheetsByTab,
          sharedSketchesByTab,
          sharedSketchActivityByTab,
          sharedSketchViews,
          sharedSketchErrors,
          sharedSketchPointers,
          sharedSketchAgentAccessByTab,
          sharedSketchRevealByTab,
          sharedSketchLastAgentEdit,
        };
      });
    },

    clearAllSharedCanvasState() {
      for (const timer of pointerTimers.values()) clearTimeout(timer);
      pointerTimers.clear();
      for (const timer of activityTimers.values()) clearTimeout(timer);
      activityTimers.clear();
      for (const [tabId, seq] of accessRequestSeq) accessRequestSeq.set(tabId, seq + 1);
      set((s) => {
        const canvasByTab = { ...s.canvasByTab };
        for (const [tabId, cv] of Object.entries(canvasByTab)) {
          bumpGen(tabId);
          if (cv?.selected?.kind === "shared") {
            canvasByTab[tabId] = { selected: null, layout: "hidden" };
          }
        }
        return {
          canvasByTab,
          sharedSketchesByTab: {},
          sharedSketchViews: {},
          sharedSketchErrors: {},
          sharedSketchSaveById: {},
          sharedSketchRefreshingById: {},
          sharedSketchListStatusByTab: {},
          sharedSketchListErrorByTab: {},
          sharedSketchPointers: {},
          sharedSketchActivityByTab: {},
          sharedSketchAgentAccessByTab: {},
          sharedSketchRevealByTab: {},
          sharedSketchLastAgentEdit: {},
        };
      });
    },

    clearTabSharedCanvasState(tabId) {
      if (tabId === undefined) {
        get().clearAllSharedCanvasState();
        return;
      }
      bumpGen(tabId);
      for (const [k, timer] of activityTimers) {
        if (k.startsWith(`${tabId}\0`)) {
          clearTimeout(timer);
          activityTimers.delete(k);
        }
      }
      set((s) => {
        const sharedSketchesByTab = { ...s.sharedSketchesByTab };
        const sharedSketchActivityByTab = { ...s.sharedSketchActivityByTab };
        const sharedSketchViews = { ...s.sharedSketchViews };
        const sharedSketchErrors = { ...s.sharedSketchErrors };
        const sharedSketchPointers = { ...s.sharedSketchPointers };
        const sharedSketchAgentAccessByTab = { ...s.sharedSketchAgentAccessByTab };
        const sharedSketchRevealByTab = { ...s.sharedSketchRevealByTab };
        const sharedSketchLastAgentEdit = { ...s.sharedSketchLastAgentEdit };
        const canvasByTab = { ...s.canvasByTab };

        const removedIds = new Set<SharedSketchId>();
        for (const sheet of sharedSketchesByTab[tabId] ?? []) removedIds.add(sheet.sketchId);
        for (const view of Object.values(sharedSketchViews)) {
          if (view && view.tabId === tabId) removedIds.add(view.sketchId);
        }
        delete sharedSketchesByTab[tabId];
        delete sharedSketchActivityByTab[tabId];
        delete sharedSketchAgentAccessByTab[tabId];
        delete sharedSketchRevealByTab[tabId];
        for (const sketchId of removedIds) {
          delete sharedSketchViews[sketchId];
          delete sharedSketchErrors[sketchId];
          delete sharedSketchPointers[sketchId];
          delete sharedSketchLastAgentEdit[sketchId];
          for (const [k, timer] of pointerTimers) {
            if (k.startsWith(`${sketchId}\0`)) {
              clearTimeout(timer);
              pointerTimers.delete(k);
            }
          }
        }
        if (canvasByTab[tabId]?.selected?.kind === "shared") {
          canvasByTab[tabId] = { selected: null, layout: "hidden" };
        }
        return {
          canvasByTab,
          sharedSketchesByTab,
          sharedSketchActivityByTab,
          sharedSketchViews,
          sharedSketchErrors,
          sharedSketchPointers,
          sharedSketchAgentAccessByTab,
          sharedSketchRevealByTab,
          sharedSketchLastAgentEdit,
        };
      });
    },
  };
}
