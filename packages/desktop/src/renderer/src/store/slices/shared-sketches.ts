/** The app's side of shared sketches (ADR-0117): shows edits at once, sends them in order, and catches up after a gap. */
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
  type SharedSketchSummary,
  type SharedSketchView,
  type SketchPointer,
} from "@omp-ui/core/native-share-sketches";
import type { DocAuthor } from "@omp-ui/core/native-share-docs";
import { BLANK_SKETCH, type SketchOp } from "@omp-ui/core/sketch";
import type { ImageAttachment } from "@omp-ui/core/types";
import { backend, displayMessage } from "../../backend";
import { randomId } from "../../lib/random-id";
import { sharedSketchBase } from "../../lib/sketch-image";
import { authorFor } from "./native-share-docs";
import type { GetState, SetState } from "./shared";

/** A pointer that stops moving disappears after this long. */
const POINTER_LIFE_MS = 5_000;

export interface SharedSketchesSlice {
  sharedSketchesByTab: Record<string, readonly SharedSketchSummary[] | undefined>;
  /** The sheet shown beside each session. */
  sharedSketchOpenByTab: Record<string, SharedSketchId | undefined>;
  sharedSketchViews: Record<SharedSketchId, SharedSketchView | undefined>;
  /** Why the last load or edit of a sheet failed. */
  sharedSketchErrors: Record<SharedSketchId, string | undefined>;
  /** Other people's pointers and unfinished marks, by author key. */
  sharedSketchPointers: Record<SharedSketchId, Readonly<Record<string, SketchPointer>> | undefined>;
  refreshSharedSketches(tabId: string): Promise<void>;
  /** Fetches the sheet and sends edits that are still waiting. */
  loadSharedSketch(tabId: string, sketchId: SharedSketchId): Promise<void>;
  /** Shows a sheet beside the session, or closes the pane with null. */
  showSharedSketch(tabId: string, sketchId: SharedSketchId | null): void;
  /** Starts a sheet, blank or over a picture, and shows it. Throws a message for the user. */
  createSharedSketch(tabId: string, picture: ImageAttachment | null): Promise<void>;
  editSharedSketch(sketchId: SharedSketchId, change: SketchOp | "undo" | "redo"): void;
  receiveSharedSketchEdit(sketchId: SharedSketchId, event: SharedSketchEvent): void;
  receiveSharedSketchPointer(sketchId: SharedSketchId, author: DocAuthor, live: SharedSketchLive | null): void;
  resyncSharedSketches(): Promise<void>;
}

function isOffline(error: unknown): boolean {
  return displayMessage(error) === "remote connection lost";
}

export function createSharedSketchesSlice(set: SetState, get: GetState): SharedSketchesSlice {
  const loads = new Map<SharedSketchId, Promise<void>>();
  /** Sheets asked for again while a load was running. That load may already hold an older drawing. */
  const again = new Set<SharedSketchId>();
  const sending = new Set<SharedSketchId>();
  const pointerTimers = new Map<string, ReturnType<typeof setTimeout>>();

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
    setError(sketchId, message === "Forbidden" ? "You don't have access to this sketch right now." : message);
  };

  async function fetchSheet(tabId: string, sketchId: SharedSketchId): Promise<void> {
    try {
      do {
        again.delete(sketchId);
        put(openSketchView(await backend.sharedSketchOpen(tabId, sketchId), viewOf(sketchId)));
      } while (again.has(sketchId));
      setError(sketchId, undefined);
      void send(sketchId);
    } catch (error) {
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

  /** Sends waiting edits one at a time, so the host sees them in the order they were made. */
  async function send(sketchId: SharedSketchId): Promise<void> {
    if (sending.has(sketchId)) return;
    sending.add(sketchId);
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
      sending.delete(sketchId);
    }
  }

  return {
    sharedSketchesByTab: {},
    sharedSketchOpenByTab: {},
    sharedSketchViews: {},
    sharedSketchErrors: {},
    sharedSketchPointers: {},

    loadSharedSketch: load,

    async refreshSharedSketches(tabId) {
      let list: readonly SharedSketchSummary[];
      try {
        list = await backend.sharedSketchList(tabId);
      } catch {
        return; // Offline, asleep, or sharing is off. The next refresh asks again.
      }
      const ids = new Set(list.map((sheet) => sheet.sketchId));
      set((s) => {
        const views = { ...s.sharedSketchViews };
        for (const view of Object.values(views)) {
          if (view !== undefined && view.tabId === tabId && !ids.has(view.sketchId)) delete views[view.sketchId];
        }
        const open = s.sharedSketchOpenByTab[tabId];
        return {
          sharedSketchesByTab: { ...s.sharedSketchesByTab, [tabId]: list },
          sharedSketchViews: views,
          ...(open !== undefined && !ids.has(open)
            ? { sharedSketchOpenByTab: { ...s.sharedSketchOpenByTab, [tabId]: undefined } }
            : {}),
        };
      });
    },

    showSharedSketch(tabId, sketchId) {
      set((s) => ({
        sharedSketchOpenByTab: { ...s.sharedSketchOpenByTab, [tabId]: sketchId ?? undefined },
        // One side pane at a time leaves room for the conversation.
        ...(sketchId === null
          ? {}
          : { sharedArtifactPaneOpenByTab: { ...s.sharedArtifactPaneOpenByTab, [tabId]: false } }),
      }));
    },

    async createSharedSketch(tabId, picture) {
      const { size, base } = picture === null ? { size: BLANK_SKETCH, base: null } : await sharedSketchBase(picture);
      const { sketchId } = await backend.sharedSketchCreate(tabId, size, base);
      await get().refreshSharedSketches(tabId);
      get().showSharedSketch(tabId, sketchId);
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
      void send(sketchId);
    },

    receiveSharedSketchEdit(sketchId, event) {
      const view = viewOf(sketchId);
      if (view === undefined) {
        if (loads.has(sketchId)) again.add(sketchId);
        return;
      }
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

    receiveSharedSketchPointer(sketchId, author, live) {
      if (viewOf(sketchId) === undefined || author.key === authorFor(get).key) return;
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

    async resyncSharedSketches() {
      const { activeTabId, refreshSharedSketches, ...before } = get();
      const tabIds = new Set([...Object.keys(before.sharedSketchesByTab), ...Object.keys(before.sharedSketchOpenByTab)]);
      if (activeTabId) tabIds.add(activeTabId);
      await Promise.all([...tabIds].map(refreshSharedSketches));
      const { sharedSketchViews, sharedSketchOpenByTab } = get();
      // An open sheet whose first load was cut off has no view yet.
      const sheets = new Map<SharedSketchId, string>();
      for (const [tabId, sketchId] of Object.entries(sharedSketchOpenByTab)) if (sketchId) sheets.set(sketchId, tabId);
      for (const view of Object.values(sharedSketchViews)) if (view) sheets.set(view.sketchId, view.tabId);
      await Promise.all([...sheets].map(([sketchId, tabId]) => load(tabId, sketchId)));
    },
  };
}
