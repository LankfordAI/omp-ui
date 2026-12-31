/**
 * Renderer store slice for "You + agent" (solo) canvases.
 * Manages per-tab sheet lists, live access state, open sheet views with
 * optimistic owner edits, serial send queue, ack/push reconciliation, save
 * status, and agent reveal requests.
 */
import type { CanvasAccessLevel, CanvasAccessState } from "@omp-ui/core/canvas-tools";
import {
  applySketchOp,
  BLANK_SKETCH,
  nextSketchZ,
  type SketchDoc,
  type SketchItem,
  type SketchOp,
} from "@omp-ui/core/sketch";
import {
  applySoloDelta,
  type SoloSketchEvent,
  type SoloSketchId,
  type SoloSketchOwnerOp,
  type SoloSketchSaveState,
  type SoloSketchSnapshot,
  type SoloSketchSummary,
} from "@omp-ui/core/solo-sketch";
import type { ImageAttachment } from "@omp-ui/core/types";
import { backend, displayMessage } from "../../backend";
import { randomId } from "../../lib/random-id";
import { sharedSketchBase } from "../../lib/sketch-image";
import type { GetState, SetState } from "./shared";

export interface PendingSoloEdit {
  readonly opId: string;
  readonly epoch: string;
  readonly op: SoloSketchOwnerOp;
  readonly ackedRevision?: number;
}

export interface SoloSketchView {
  readonly tabId: string;
  readonly sketchId: SoloSketchId;
  readonly number: number;
  readonly title?: string;
  readonly epoch: string;
  readonly revision: number;
  readonly width: number;
  readonly height: number;
  readonly hasBase: boolean;
  readonly save: SoloSketchSaveState;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly accepted: SketchDoc;
  readonly doc: SketchDoc;
  readonly pending: readonly PendingSoloEdit[];
  readonly inFlight: boolean;
}

export interface SoloRevealRequest {
  readonly tabId: string;
  readonly sketchId: SoloSketchId;
  readonly generation: string;
  readonly receivedAt: number;
}

export interface SoloAgentDeltaNotice {
  readonly sketchId: SoloSketchId;
  readonly event: SoloSketchEvent;
  readonly receivedAt: number;
}

export interface SoloSketchesSlice {
  soloSketchesByTab: Record<string, readonly SoloSketchSummary[] | undefined>;
  soloSketchAccessByTab: Record<string, CanvasAccessState | undefined>;
  soloSketchViews: Record<SoloSketchId, SoloSketchView | undefined>;
  soloSketchErrors: Record<SoloSketchId, string | undefined>;
  soloSketchSaveById: Record<SoloSketchId, SoloSketchSaveState | undefined>;
  soloSketchPreviewTick: Record<SoloSketchId, number | undefined>;
  soloSketchListStatusByTab: Record<string, "idle" | "loading" | "ready" | "error" | undefined>;
  soloSketchListErrorByTab: Record<string, string | undefined>;
  soloSketchRevealByTab: Record<string, SoloRevealRequest | undefined>;
  soloSketchLastAgentEvent: Record<SoloSketchId, SoloAgentDeltaNotice | undefined>;

  refreshSoloSketches(tabId: string): Promise<void>;
  loadSoloSketch(tabId: string, sketchId: SoloSketchId): Promise<void>;
  createSoloSketch(tabId: string, picture: ImageAttachment | null, title?: string | null): Promise<SoloSketchSummary>;
  copyPrivateToSoloSketch(tabId: string, privateId: string, title?: string | null): Promise<SoloSketchSummary>;
  renameSoloSketch(tabId: string, sketchId: SoloSketchId, title: string): Promise<void>;
  removeSoloSketch(tabId: string, sketchId: SoloSketchId): Promise<void>;
  retrySoloSketchSave(tabId: string, sketchId: SoloSketchId): Promise<void>;
  editSoloSketch(tabId: string, sketchId: SoloSketchId, change: SketchOp | "undo" | "redo"): void;
  drainSoloSketchEdits(sketchId: SoloSketchId): Promise<void>;
  setSoloSketchAccess(tabId: string, level: CanvasAccessLevel): Promise<CanvasAccessState>;
  receiveSoloSketchEdit(tabId: string, sketchId: SoloSketchId, event: SoloSketchEvent): void;
  receiveSoloSketchSave(tabId: string, sketchId: SoloSketchId, state: SoloSketchSaveState): void;
  receiveSoloSketchAccess(tabId: string, state: CanvasAccessState): void;
  receiveSoloSketchOpen(tabId: string, sketchId: SoloSketchId, generation: string): void;
  dismissSoloSketchReveal(tabId: string): void;
  clearTabSoloCanvasState(tabIds: readonly string[]): void;
}

function applyOptimisticPending(accepted: SketchDoc, pending: readonly PendingSoloEdit[]): SketchDoc {
  let doc = accepted;
  for (const edit of pending) {
    if (edit.op.type === "add") {
      const baseZ = nextSketchZ(doc);
      const rebased = edit.op.items.map((item, idx) => ({ ...item, z: baseZ + idx }));
      doc = applySketchOp(doc, { type: "add", items: rebased });
    } else if (edit.op.type === "remove") {
      doc = applySketchOp(doc, { type: "remove", ids: edit.op.items.map((i) => i.id) });
    }
  }
  return doc;
}

function viewFromSnapshot(snap: SoloSketchSnapshot, prev?: SoloSketchView): SoloSketchView {
  const accepted: SketchDoc = { width: snap.width, height: snap.height, items: snap.items };
  const sameEpoch = prev?.epoch === snap.epoch;
  const pending = sameEpoch
    ? prev.pending.filter((p) => p.ackedRevision === undefined || p.ackedRevision > snap.revision)
    : [];
  const doc = applyOptimisticPending(accepted, pending);
  return {
    tabId: snap.tabId,
    sketchId: snap.sketchId,
    number: snap.number,
    ...(snap.title !== undefined ? { title: snap.title } : {}),
    epoch: snap.epoch,
    revision: snap.revision,
    width: snap.width,
    height: snap.height,
    hasBase: snap.hasBase,
    save: snap.save,
    canUndo: snap.canUndo,
    canRedo: snap.canRedo,
    accepted,
    doc,
    pending,
    inFlight: sameEpoch ? prev.inFlight : false,
  };
}

export function createSoloSketchesSlice(set: SetState, get: GetState): SoloSketchesSlice {
  const listReqSeq = new Map<string, number>();
  const loadReqSeq = new Map<SoloSketchId, number>();
  const DRAIN_TIMEOUT_MS = 10_000;
  const drainWaiters = new Map<SoloSketchId, Array<() => void>>();

  const settleDrainWaiters = (sketchId: SoloSketchId): void => {
    const waiters = drainWaiters.get(sketchId);
    if (waiters) {
      drainWaiters.delete(sketchId);
      for (const resolve of waiters) resolve();
    }
  };

  const notifyDrainIfIdle = (sketchId: SoloSketchId): void => {
    const view = get().soloSketchViews[sketchId];
    if (!view || (!view.inFlight && view.pending.length === 0)) {
      settleDrainWaiters(sketchId);
    }
  };

  const pumpQueue = async (sketchId: SoloSketchId): Promise<void> => {
    const current = get().soloSketchViews[sketchId];
    if (!current || current.inFlight || current.pending.length === 0) {
      notifyDrainIfIdle(sketchId);
      return;
    }
    const next = current.pending.find((p) => p.ackedRevision === undefined);
    if (!next) {
      notifyDrainIfIdle(sketchId);
      return;
    }
    set((s) => {
      const v = s.soloSketchViews[sketchId];
      if (!v) return s;
      return { soloSketchViews: { ...s.soloSketchViews, [sketchId]: { ...v, inFlight: true } } };
    });

    try {
      const ack = await backend.soloSketchEdit(current.tabId, sketchId, {
        epoch: next.epoch,
        opId: next.opId,
        op: next.op,
      });
      set((s) => {
        const v = s.soloSketchViews[sketchId];
        if (!v) return s;
        if (v.epoch !== ack.epoch) {
          return { soloSketchViews: { ...s.soloSketchViews, [sketchId]: { ...v, inFlight: false } } };
        }
        // If push already arrived for this opId, it's already removed from pending.
        const stillPending = v.pending.some((p) => p.opId === next.opId);
        const pending = stillPending
          ? v.revision >= ack.revision
            ? v.pending.filter((p) => p.opId !== next.opId)
            : v.pending.map((p) => (p.opId === next.opId ? { ...p, ackedRevision: ack.revision } : p))
          : v.pending;
        return {
          soloSketchViews: {
            ...s.soloSketchViews,
            [sketchId]: {
              ...v,
              canUndo: ack.canUndo,
              canRedo: ack.canRedo,
              pending,
              doc: applyOptimisticPending(v.accepted, pending),
              inFlight: false,
            },
          },
          soloSketchErrors: { ...s.soloSketchErrors, [sketchId]: undefined },
        };
      });
      // Continue pumping if more un-acked edits are queued.
      const after = get().soloSketchViews[sketchId];
      if (after && after.pending.some((p) => p.ackedRevision === undefined)) {
        void pumpQueue(sketchId);
      } else {
        notifyDrainIfIdle(sketchId);
      }
    } catch (error) {
      const message = displayMessage(error);
      const isStaleEpoch = /epoch/i.test(message);
      set((s) => {
        const v = s.soloSketchViews[sketchId];
        if (!v) return s;
        const pending = isStaleEpoch ? [] : v.pending.filter((p) => p.opId !== next.opId);
        return {
          soloSketchViews: {
            ...s.soloSketchViews,
            [sketchId]: {
              ...v,
              pending,
              doc: applyOptimisticPending(v.accepted, pending),
              inFlight: false,
            },
          },
          soloSketchErrors: { ...s.soloSketchErrors, [sketchId]: message },
        };
      });
      if (isStaleEpoch) {
        void get().loadSoloSketch(current.tabId, sketchId);
        notifyDrainIfIdle(sketchId);
      } else {
        const afterErr = get().soloSketchViews[sketchId];
        if (afterErr && afterErr.pending.some((p) => p.ackedRevision === undefined)) {
          void pumpQueue(sketchId);
        } else {
          notifyDrainIfIdle(sketchId);
        }
      }
    }
  };

  return {
    soloSketchesByTab: {},
    soloSketchAccessByTab: {},
    soloSketchViews: {},
    soloSketchErrors: {},
    soloSketchSaveById: {},
    soloSketchPreviewTick: {},
    soloSketchListStatusByTab: {},
    soloSketchListErrorByTab: {},
    soloSketchRevealByTab: {},
    soloSketchLastAgentEvent: {},

    async refreshSoloSketches(tabId) {
      const seq = (listReqSeq.get(tabId) ?? 0) + 1;
      listReqSeq.set(tabId, seq);
      set((s) => ({
        soloSketchListStatusByTab: { ...s.soloSketchListStatusByTab, [tabId]: "loading" },
        soloSketchListErrorByTab: { ...s.soloSketchListErrorByTab, [tabId]: undefined },
      }));
      try {
        const res = await backend.soloSketchList(tabId);
        if (listReqSeq.get(tabId) !== seq) return;
        set((s) => ({
          soloSketchesByTab: { ...s.soloSketchesByTab, [tabId]: res.sheets },
          soloSketchAccessByTab: {
            ...s.soloSketchAccessByTab,
            [tabId]: {
              level: res.access,
              effectiveLevel: res.effectiveAccess,
              blockedReason: res.blockedReason,
              generation: res.generation,
            },
          },
          soloSketchListStatusByTab: { ...s.soloSketchListStatusByTab, [tabId]: "ready" },
          soloSketchListErrorByTab: { ...s.soloSketchListErrorByTab, [tabId]: undefined },
        }));
      } catch (error) {
        if (listReqSeq.get(tabId) !== seq) return;
        set((s) => ({
          soloSketchListStatusByTab: { ...s.soloSketchListStatusByTab, [tabId]: "error" },
          soloSketchListErrorByTab: { ...s.soloSketchListErrorByTab, [tabId]: displayMessage(error) },
        }));
      }
    },

    async loadSoloSketch(tabId, sketchId) {
      const seq = (loadReqSeq.get(sketchId) ?? 0) + 1;
      loadReqSeq.set(sketchId, seq);
      try {
        const snap = await backend.soloSketchOpen(tabId, sketchId);
        if (loadReqSeq.get(sketchId) !== seq) return;
        set((s) => {
          const prev = s.soloSketchViews[sketchId];
          const view = viewFromSnapshot(snap, prev);
          return {
            soloSketchViews: { ...s.soloSketchViews, [sketchId]: view },
            soloSketchSaveById: { ...s.soloSketchSaveById, [sketchId]: snap.save },
            soloSketchErrors: { ...s.soloSketchErrors, [sketchId]: undefined },
          };
        });
        void pumpQueue(sketchId);
      } catch (error) {
        if (loadReqSeq.get(sketchId) !== seq) return;
        set((s) => ({
          soloSketchErrors: { ...s.soloSketchErrors, [sketchId]: displayMessage(error) },
        }));
      }
    },

    async createSoloSketch(tabId, picture, title = null) {
      let doc: SketchDoc = { width: BLANK_SKETCH.width, height: BLANK_SKETCH.height, items: [] };
      let base: ImageAttachment | null = null;
      if (picture !== null) {
        const prepared = await sharedSketchBase(picture);
        doc = { width: prepared.size.width, height: prepared.size.height, items: [] };
        base = prepared.base;
      }
      const summary = await backend.soloSketchCreate(tabId, doc, base, title);
      await get().refreshSoloSketches(tabId);
      await get().loadSoloSketch(tabId, summary.sketchId);
      get().openCanvas(tabId, { kind: "solo", id: summary.sketchId });
      return summary;
    },

    async copyPrivateToSoloSketch(tabId, privateId, title = null) {
      const priv = (get().privateSheetsByTab[tabId] ?? []).find((p) => p.id === privateId);
      if (!priv) throw new Error("Private canvas not found.");
      const doc = priv.session.doc;
      let base: ImageAttachment | null = priv.base;
      if (base !== null) {
        // Re-encode if needed while retaining the original document dimensions.
        const prepared = await sharedSketchBase(base);
        base = prepared.base;
      }
      const summary = await backend.soloSketchCreate(tabId, doc, base, title ?? (priv.title || null));
      await get().refreshSoloSketches(tabId);
      await get().loadSoloSketch(tabId, summary.sketchId);
      get().openCanvas(tabId, { kind: "solo", id: summary.sketchId });
      return summary;
    },

    async renameSoloSketch(tabId, sketchId, title) {
      await backend.soloSketchRename(tabId, sketchId, title);
      await get().refreshSoloSketches(tabId);
      set((s) => {
        const v = s.soloSketchViews[sketchId];
        if (!v) return s;
        return { soloSketchViews: { ...s.soloSketchViews, [sketchId]: { ...v, title } } };
      });
    },

    async removeSoloSketch(tabId, sketchId) {
      await backend.soloSketchRemove(tabId, sketchId);
      set((s) => {
        const { [sketchId]: _v, ...restViews } = s.soloSketchViews;
        const { [sketchId]: _e, ...restErrors } = s.soloSketchErrors;
        const { [sketchId]: _sv, ...restSave } = s.soloSketchSaveById;
        const prevCanvas = s.canvasByTab[tabId];
        const nextCanvas =
          prevCanvas?.selected?.kind === "solo" && prevCanvas.selected.id === sketchId
            ? { ...prevCanvas, selected: null }
            : prevCanvas;
        return {
          soloSketchViews: restViews,
          soloSketchErrors: restErrors,
          soloSketchSaveById: restSave,
          ...(nextCanvas !== prevCanvas ? { canvasByTab: { ...s.canvasByTab, [tabId]: nextCanvas } } : {}),
        };
      });
      settleDrainWaiters(sketchId);
      await get().refreshSoloSketches(tabId);
    },

    async retrySoloSketchSave(tabId, sketchId) {
      const save = await backend.soloSketchRetrySave(tabId, sketchId);
      set((s) => {
        const v = s.soloSketchViews[sketchId];
        return {
          soloSketchSaveById: { ...s.soloSketchSaveById, [sketchId]: save },
          ...(v ? { soloSketchViews: { ...s.soloSketchViews, [sketchId]: { ...v, save } } } : {}),
        };
      });
    },

    editSoloSketch(tabId, sketchId, change) {
      const view = get().soloSketchViews[sketchId];
      if (!view || view.tabId !== tabId) return;

      // Block undo/redo while owner work is in flight.
      if ((change === "undo" || change === "redo") && (view.inFlight || view.pending.length > 0)) {
        return;
      }

      let op: SoloSketchOwnerOp;
      if (change === "undo" || change === "redo") {
        op = { type: change };
      } else if (change.type === "add") {
        if (change.items.length === 0) return;
        op = { type: "add", items: change.items };
      } else {
        // Include exact expected mark values seen at erase time.
        const byId = new Map(view.doc.items.map((item) => [item.id, item]));
        const expected: SketchItem[] = [];
        for (const id of change.ids) {
          const item = byId.get(id);
          if (item) expected.push(item);
        }
        if (expected.length === 0) return;
        op = { type: "remove", items: expected };
      }

      const pendingEdit: PendingSoloEdit = {
        opId: randomId(),
        epoch: view.epoch,
        op,
      };

      set((s) => {
        const v = s.soloSketchViews[sketchId];
        if (!v) return s;
        const pending = [...v.pending, pendingEdit];
        return {
          soloSketchViews: {
            ...s.soloSketchViews,
            [sketchId]: {
              ...v,
              pending,
              doc: applyOptimisticPending(v.accepted, pending),
            },
          },
          soloSketchErrors: { ...s.soloSketchErrors, [sketchId]: undefined },
        };
      });

      void pumpQueue(sketchId);
    },

    drainSoloSketchEdits(sketchId) {
      const view = get().soloSketchViews[sketchId];
      if (!view || (!view.inFlight && view.pending.length === 0)) {
        return Promise.resolve();
      }
      const { promise, resolve, reject } = Promise.withResolvers<void>();
      const onSettled = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        const list = drainWaiters.get(sketchId);
        if (list) {
          const filtered = list.filter((fn) => fn !== onSettled);
          if (filtered.length > 0) drainWaiters.set(sketchId, filtered);
          else drainWaiters.delete(sketchId);
        }
        reject(new Error("Timed out waiting for pending canvas edits to sync."));
      }, DRAIN_TIMEOUT_MS);
      const list = drainWaiters.get(sketchId) ?? [];
      list.push(onSettled);
      drainWaiters.set(sketchId, list);
      return promise;
    },

    async setSoloSketchAccess(tabId, level) {
      const currentGen = get().soloSketchAccessByTab[tabId]?.generation ?? "";
      const state = await backend.soloSketchSetAccess(tabId, level, currentGen);
      set((s) => ({
        soloSketchAccessByTab: { ...s.soloSketchAccessByTab, [tabId]: state },
      }));
      return state;
    },

    receiveSoloSketchEdit(tabId, sketchId, event) {
      set((s) => {
        const tick = (s.soloSketchPreviewTick[sketchId] ?? 0) + 1;
        const v = s.soloSketchViews[sketchId];
        const nextAgentNotice =
          event.author === "agent"
            ? { ...s.soloSketchLastAgentEvent, [sketchId]: { sketchId, event, receivedAt: Date.now() } }
            : s.soloSketchLastAgentEvent;

        if (!v) {
          return {
            soloSketchPreviewTick: { ...s.soloSketchPreviewTick, [sketchId]: tick },
            soloSketchLastAgentEvent: nextAgentNotice,
          };
        }

        // Epoch mismatch or revision gap -> reload snapshot.
        if (v.epoch !== event.epoch || event.revision > v.revision + 1) {
          void get().loadSoloSketch(tabId, sketchId);
          return {
            soloSketchPreviewTick: { ...s.soloSketchPreviewTick, [sketchId]: tick },
            soloSketchLastAgentEvent: nextAgentNotice,
          };
        }

        // Already applied revision -> ignore duplicate.
        if (event.revision <= v.revision) {
          return {
            soloSketchPreviewTick: { ...s.soloSketchPreviewTick, [sketchId]: tick },
          };
        }

        let accepted: SketchDoc;
        try {
          accepted = applySoloDelta(v.accepted, event.delta);
        } catch {
          void get().loadSoloSketch(tabId, sketchId);
          return {
            soloSketchPreviewTick: { ...s.soloSketchPreviewTick, [sketchId]: tick },
            soloSketchLastAgentEvent: nextAgentNotice,
          };
        }
        const pending = v.pending.filter((p) => p.opId !== event.opId);
        const doc = applyOptimisticPending(accepted, pending);
        return {
          soloSketchPreviewTick: { ...s.soloSketchPreviewTick, [sketchId]: tick },
          soloSketchLastAgentEvent: nextAgentNotice,
          soloSketchViews: {
            ...s.soloSketchViews,
            [sketchId]: {
              ...v,
              revision: event.revision,
              canUndo: event.canUndo,
              canRedo: event.canRedo,
              accepted,
              pending,
              doc,
            },
          },
        };
      });
      void pumpQueue(sketchId);
    },

    receiveSoloSketchSave(_tabId, sketchId, state) {
      set((s) => {
        const v = s.soloSketchViews[sketchId];
        return {
          soloSketchSaveById: { ...s.soloSketchSaveById, [sketchId]: state },
          ...(v ? { soloSketchViews: { ...s.soloSketchViews, [sketchId]: { ...v, save: state } } } : {}),
        };
      });
    },

    receiveSoloSketchAccess(tabId, state) {
      set((s) => ({
        soloSketchAccessByTab: { ...s.soloSketchAccessByTab, [tabId]: state },
        ...(state.level === "off" ? { soloSketchRevealByTab: { ...s.soloSketchRevealByTab, [tabId]: undefined } } : {}),
      }));
    },

    receiveSoloSketchOpen(tabId, sketchId, generation) {
      const access = get().soloSketchAccessByTab[tabId];
      if (access && access.level === "off") return;
      set((s) => ({
        soloSketchRevealByTab: {
          ...s.soloSketchRevealByTab,
          [tabId]: { tabId, sketchId, generation, receivedAt: Date.now() },
        },
      }));
    },

    dismissSoloSketchReveal(tabId) {
      set((s) => ({
        soloSketchRevealByTab: { ...s.soloSketchRevealByTab, [tabId]: undefined },
      }));
    },

    clearTabSoloCanvasState(tabIds) {
      if (tabIds.length === 0) return;
      const drop = new Set(tabIds);
      const droppedSketchIds: SoloSketchId[] = [];
      for (const [sid, view] of Object.entries(get().soloSketchViews)) {
        if (view && drop.has(view.tabId)) droppedSketchIds.push(sid);
      }
      set((s) => {
        const soloSketchesByTab = { ...s.soloSketchesByTab };
        const soloSketchAccessByTab = { ...s.soloSketchAccessByTab };
        const soloSketchListStatusByTab = { ...s.soloSketchListStatusByTab };
        const soloSketchListErrorByTab = { ...s.soloSketchListErrorByTab };
        const soloSketchRevealByTab = { ...s.soloSketchRevealByTab };
        for (const id of drop) {
          delete soloSketchesByTab[id];
          delete soloSketchAccessByTab[id];
          delete soloSketchListStatusByTab[id];
          delete soloSketchListErrorByTab[id];
          delete soloSketchRevealByTab[id];
        }
        const soloSketchViews = { ...s.soloSketchViews };
        const soloSketchErrors = { ...s.soloSketchErrors };
        const soloSketchSaveById = { ...s.soloSketchSaveById };
        const soloSketchPreviewTick = { ...s.soloSketchPreviewTick };
        const soloSketchLastAgentEvent = { ...s.soloSketchLastAgentEvent };
        for (const [sid, view] of Object.entries(s.soloSketchViews)) {
          if (view && drop.has(view.tabId)) {
            delete soloSketchViews[sid];
            delete soloSketchErrors[sid];
            delete soloSketchSaveById[sid];
            delete soloSketchPreviewTick[sid];
            delete soloSketchLastAgentEvent[sid];
          }
        }
        return {
          soloSketchesByTab,
          soloSketchAccessByTab,
          soloSketchListStatusByTab,
          soloSketchListErrorByTab,
          soloSketchRevealByTab,
          soloSketchViews,
          soloSketchErrors,
          soloSketchSaveById,
          soloSketchPreviewTick,
          soloSketchLastAgentEvent,
        };
      });
      for (const sid of droppedSketchIds) settleDrainWaiters(sid);
    },
  };
}
