import { effectiveGuestViewRole } from "@omp-ui/core/native-share";
import {
  reviewBody, reviewHash,
  type ReviewAck, type ReviewEdit, type ReviewRange, type ReviewSelection, type ReviewSnapshot,
} from "@omp-ui/core/native-share-review";
import { backend } from "../../backend";
import { randomUuid } from "../../lib/random-id";
import type { UiStore } from "../types";
import type { GetState, SetState } from "./shared";
import { findOwner, findRecord, sessionCwd } from "./view";

export type ReviewDraftTarget = { range: ReviewRange } | { threadId: string };
interface Draft { target: ReviewDraftTarget; text: string }
interface LocalReview {
  drafts: Record<string, Draft>;
  messageIds: string[];
  preview: ReviewSelection | null;
}

export interface NativeReviewSlice {
  reviewsByTab: Record<string, ReviewSnapshot | undefined>;
  reviewUnavailable: Record<string, true>;
  reviewLocalByTab: Record<string, LocalReview | undefined>;
  reviewComposerReady: Record<string, true>;
  reviewConnection: number;
  watchReview(tabId: string): () => void;
  refreshReview(tabId: string): Promise<ReviewSnapshot | null>;
  editReview(tabId: string, edit: ReviewEdit): Promise<ReviewAck>;
  invalidateReview(tabId: string, epoch?: string, version?: number): void;
  invalidateReviews(cwd?: string, instanceId?: string | null): void;
  clearReview(tabId: string): void;
  disconnectReviews(revoked?: boolean): void;
  reconcileReviews(previous: UiStore["state"], reconnect?: boolean): void;
  setReviewDraft(tabId: string, target: ReviewDraftTarget, text: string): void;
  postReviewDraft(tabId: string, key: string): Promise<ReviewAck>;
  toggleReviewMessage(tabId: string, id: string): void;
  previewReview(tabId: string): Promise<void>;
  cancelReviewPreview(tabId: string): void;
  finishReview(tabId: string, selection: ReviewSelection): void;
}

export function reviewOpId(): string {
  return randomUuid();
}

export function reviewDraftKey(target: ReviewDraftTarget): string {
  if ("threadId" in target) return `reply:${target.threadId}`;
  const r = target.range;
  const source = r.source;
  return JSON.stringify([
    source.kind === "branch" ? [source.path] : [source.toolCallId, source.spawnId, source.fileIndex],
    r.revision, r.side, r.firstRow, r.lastRow, r.startLine, r.endLine, r.quoteHash,
  ]);
}

function readable(state: UiStore["state"], tabId: string): boolean {
  const rec = findRecord(state, tabId);
  if (!rec || rec.live !== "live" || rec.mode !== "rpc-ui" || rec.private || rec.chat ||
      rec.movedTo || rec.settledAtMs != null) return false;
  const guest = state?.guestSession;
  if (!guest) return state?.nativeSharingEnabled === true;
  if (guest.scopeKind === "member") return guest.memberAccess?.sessions[tabId]?.capabilities.includes("view") === true;
  return guest.scopeKind === "project" || guest.tabId === tabId;
}

function writable(state: UiStore["state"], tabId: string): boolean {
  const guest = state?.guestSession;
  if (!guest) return true;
  const approval = findRecord(state, tabId)?.approvalMode;
  return effectiveGuestViewRole(guest, tabId) === "participant" && approval != null && approval !== "yolo";
}

export function canEditReview(s: UiStore, tabId: string): boolean {
  return !!s.reviewsByTab[tabId] && !s.guestRevokedReason && readable(s.state, tabId) && writable(s.state, tabId);
}

function identityChanged(before: UiStore["state"], after: UiStore["state"], id: string): boolean {
  const a = before?.guestSession;
  const b = after?.guestSession;
  if (a?.guestId !== b?.guestId || a?.personId !== b?.personId || a?.deviceId !== b?.deviceId) return true;
  const old = findOwner(before, id);
  const next = findOwner(after, id);
  return old?.instanceId !== next?.instanceId || sessionCwd(old?.record) !== sessionCwd(next?.record) ||
    (old?.record.sessionId != null && old.record.sessionId !== next?.record.sessionId);
}

function preview(snapshot: ReviewSnapshot, messageIds: string[]): ReviewSelection {
  let previewHash = "";
  try {
    previewHash = reviewHash(reviewBody(snapshot, messageIds));
  } catch {
    // Keep unavailable or oversized entries removable, but never sendable.
  }
  return { epoch: snapshot.epoch, messageIds, previewHash };
}

interface Reader {
  watchers: number;
  generation: number;
  dirty: boolean;
  flight?: Promise<ReviewSnapshot | null>;
  epoch?: string;
  version: number;
  frozen?: { epoch: string; local: LocalReview; wasPreviewing: boolean };
}

const stale = () => new Error("Review changed. Refresh and try again.");

export function createNativeReviewSlice(set: SetState, get: GetState): NativeReviewSlice {
  const readers = new Map<string, Reader>();
  // A retry of the same draft must carry the same receipt key. Editing
  // replaces the draft object, including when text is changed back again.
  const operations = new WeakMap<Draft, string>();
  let offline = false;
  let timer: number | undefined;
  const visible = () => typeof document === "undefined" || document.visibilityState !== "hidden";
  const active = (id: string, reader: Reader) =>
    reader.watchers > 0 || !!get().reviewLocalByTab[id]?.preview || !!reader.frozen?.wasPreviewing;
  function readerFor(id: string): Reader {
    let reader = readers.get(id);
    if (!reader) {
      reader = { watchers: 0, generation: 0, dirty: false, version: 0 };
      readers.set(id, reader);
    }
    return reader;
  }
  function updateLocal(id: string, local: LocalReview): void {
    set((s) => ({ reviewLocalByTab: { ...s.reviewLocalByTab, [id]: local } }));
  }
  function reload(id: string): void {
    if (!offline && visible() && readable(get().state, id)) void get().refreshReview(id).catch(() => {});
  }
  function poll(): void {
    for (const [id, reader] of readers) {
      if (reader.watchers && !reader.flight && get().reviewsByTab[id]?.threads.length) reload(id);
    }
  }
  function visibilityChanged(): void {
    schedule();
    if (visible()) get().invalidateReviews();
  }
  function schedule(): void {
    let watching = false;
    let polling = false;
    for (const [id, reader] of readers) {
      if (active(id, reader)) watching = true;
      if (reader.watchers && get().reviewsByTab[id]?.threads.length) polling = true;
    }
    if (typeof document !== "undefined") {
      if (watching) document.addEventListener("visibilitychange", visibilityChanged);
      else document.removeEventListener("visibilitychange", visibilityChanged);
    }
    if (polling && visible() && !offline) timer ??= window.setInterval(poll, 10_000);
    else if (timer !== undefined) {
      window.clearInterval(timer);
      timer = undefined;
    }
  }
  function unavailable(id: string, failed: boolean) {
    if (!!get().reviewUnavailable[id] === failed) return;
    const reviewUnavailable = { ...get().reviewUnavailable };
    if (failed) reviewUnavailable[id] = true;
    else delete reviewUnavailable[id];
    set({ reviewUnavailable });
  }
  function reset(id: string, freeze: boolean, drain = false): void {
    unavailable(id, false);
    const reader = readers.get(id);
    if (!reader) return;
    if (drain && reader.flight) {
      reader.dirty = true;
    } else {
      reader.generation++;
      reader.flight = undefined;
      reader.dirty = false;
    }
    reader.version = 0;
    reader.epoch = undefined;
    const snapshot = get().reviewsByTab[id];
    const local = get().reviewLocalByTab[id];
    if (!freeze) reader.frozen = undefined;
    else if (snapshot && local) {
      reader.frozen = { epoch: snapshot.epoch, local: { ...local, preview: null }, wasPreviewing: !!local.preview };
    }
    if (snapshot || local) {
      const reviewsByTab = { ...get().reviewsByTab };
      const reviewLocalByTab = { ...get().reviewLocalByTab };
      delete reviewsByTab[id];
      delete reviewLocalByTab[id];
      set({ reviewsByTab, reviewLocalByTab });
    }
    if (!reader.watchers && !reader.frozen) readers.delete(id);
    schedule();
  }
  async function read(id: string, reader: Reader): Promise<ReviewSnapshot | null> {
    const generation = reader.generation;
    // Notifications racing a read are folded into one follow-up, never merged
    // into the projection returned by a different owner validation batch.
    let retried = false;
    for (;;) {
      reader.dirty = false;
      let next: ReviewSnapshot | null;
      try {
        next = await backend.nativeShareGetReview(id);
      } catch (error) {
        if (reader.generation !== generation) throw stale();
        if (String(error).includes("Review access denied")) reset(id, false);
        else if (reader.dirty || (!retried && String(error).includes("Review changed."))) {
          retried = true;
          continue;
        } else if (!offline && reader.watchers && readable(get().state, id)) {
          // Never keep showing the previous owner's quotes after a failed proof.
          reset(id, true);
          unavailable(id, true);
        }
        throw error;
      }
      if (reader.generation !== generation || !readable(get().state, id)) throw stale();
      if (reader.dirty) continue;
      if (!next) {
        reset(id, false);
        return null;
      }
      if (reader.epoch === next.epoch && next.version < reader.version) {
        if (retried) throw stale();
        retried = true;
        continue;
      }
      unavailable(id, false);
      const previous = get().reviewsByTab[id];
      const local = previous?.epoch === next.epoch ? get().reviewLocalByTab[id]
        : reader.frozen?.epoch === next.epoch ? reader.frozen.local : undefined;
      reader.frozen = undefined;
      reader.epoch = next.epoch;
      reader.version = next.version;
      set((s) => ({
        reviewsByTab: { ...s.reviewsByTab, [id]: next },
        ...(local && local === s.reviewLocalByTab[id] ? {} : {
          reviewLocalByTab: { ...s.reviewLocalByTab, [id]: local ?? { drafts: {}, messageIds: [], preview: null } },
        }),
      }));
      schedule();
      return next;
    }
  }

  return {
    reviewsByTab: {},
    reviewUnavailable: {},
    reviewLocalByTab: {},
    reviewComposerReady: {},
    reviewConnection: 0,
    watchReview(id) {
      const reader = readerFor(id);
      if (++reader.watchers === 1) reload(id);
      schedule();
      return () => {
        reader.watchers--;
        if (!reader.watchers) unavailable(id, false);
        if (!reader.watchers && !reader.flight && !reader.frozen && !get().reviewsByTab[id]) readers.delete(id);
        schedule();
      };
    },
    refreshReview(id) {
      if (offline || get().guestRevokedReason || !readable(get().state, id) || !backend.nativeShareGetReview) {
        return Promise.resolve(null);
      }
      const reader = readerFor(id);
      if (!reader.flight) {
        const flight: Promise<ReviewSnapshot | null> = read(id, reader).finally(() => {
          if (reader.flight === flight) reader.flight = undefined;
        });
        reader.flight = flight;
      }
      return reader.flight;
    },
    invalidateReview(id, epoch, version = 0) {
      const reader = readers.get(id);
      if (!reader || offline) return;
      const needed = active(id, reader);
      if (epoch !== undefined) {
        if (reader.epoch !== epoch && get().reviewsByTab[id]) reset(id, true, true);
        if (reader.epoch !== epoch) reader.version = 0;
        reader.epoch = epoch;
        reader.version = Math.max(reader.version, version);
      }
      if (reader.flight) reader.dirty = true;
      if (needed) reload(id);
    },
    invalidateReviews(cwd, instanceId = null) {
      for (const id of readers.keys()) {
        if (cwd !== undefined) {
          const owner = findOwner(get().state, id);
          if ((owner?.instanceId ?? null) !== instanceId || sessionCwd(owner?.record) !== cwd) continue;
        }
        get().invalidateReview(id);
      }
    },
    clearReview(id) { reset(id, false); },
    disconnectReviews(revoked = false) {
      offline = true;
      for (const id of readers.keys()) reset(id, !revoked);
      set({ reviewConnection: get().reviewConnection + 1 });
    },
    reconcileReviews(previous, reconnect = false) {
      if (reconnect) offline = false;
      const state = get().state;
      for (const id of readers.keys()) {
        if (!readable(state, id)) {
          reset(id, false);
          continue;
        }
        const replaced = identityChanged(previous, state, id);
        if (replaced) reset(id, false);
        const changed = writable(previous, id) !== writable(state, id);
        if (changed && !writable(state, id)) {
          const local = get().reviewLocalByTab[id];
          if (local) updateLocal(id, { ...local, preview: null, messageIds: [] });
          const frozen = readers.get(id)?.frozen;
          if (frozen) frozen.local.messageIds = [];
          schedule();
        }
        if (reconnect || replaced || changed || !readable(previous, id)) get().invalidateReview(id);
      }
    },
    async editReview(id, edit) {
      if (!canEditReview(get(), id) || get().reviewsByTab[id]?.epoch !== edit.epoch) throw stale();
      const reader = readerFor(id);
      const generation = reader.generation;
      try {
        const ack = await backend.nativeShareEditReview(id, edit);
        if (reader.generation === generation) reader.version = Math.max(reader.version, ack.version);
        return ack;
      } finally {
        if (reader.generation === generation) {
          if (reader.flight) reader.dirty = true;
          reload(id);
        }
      }
    },
    setReviewDraft(id, target, text) {
      const local = get().reviewLocalByTab[id];
      if (!local || (text && !canEditReview(get(), id))) return;
      const key = reviewDraftKey(target);
      if (local.drafts[key]?.text === text) return;
      const drafts = { ...local.drafts };
      if (text) drafts[key] = { target, text };
      else delete drafts[key];
      updateLocal(id, { ...local, drafts });
    },
    async postReviewDraft(id, key) {
      const draft = get().reviewLocalByTab[id]?.drafts[key];
      const epoch = get().reviewsByTab[id]?.epoch;
      if (!draft || !epoch) throw stale();
      const { text, target } = draft;
      const opId = operations.get(draft) ?? reviewOpId();
      operations.set(draft, opId);
      const ack = await get().editReview(id, "range" in target
        ? { epoch, opId, text, kind: "post", range: target.range }
        : { epoch, opId, text, kind: "reply", threadId: target.threadId });
      if (get().reviewLocalByTab[id]?.drafts[key] === draft) get().setReviewDraft(id, target, "");
      return ack;
    },
    toggleReviewMessage(id, messageId) {
      const local = get().reviewLocalByTab[id];
      const snapshot = get().reviewsByTab[id];
      if (!local || !snapshot || !canEditReview(get(), id)) return;
      const selected = local.messageIds.includes(messageId);
      if (!selected && (local.messageIds.length >= 50 || !snapshot.threads.some((t) => t.messages.some((m) => m.id === messageId)))) return;
      const messageIds = selected ? local.messageIds.filter((m) => m !== messageId) : [...local.messageIds, messageId];
      updateLocal(id, { ...local, messageIds, preview: local.preview && messageIds.length ? preview(snapshot, messageIds) : null });
      schedule();
    },
    async previewReview(id) {
      const local = get().reviewLocalByTab[id];
      if (!local?.messageIds.length || !canEditReview(get(), id)) throw stale();
      const snapshot = await get().refreshReview(id);
      const current = get().reviewLocalByTab[id];
      if (!snapshot || !current || current.messageIds !== local.messageIds || !canEditReview(get(), id) ||
          !get().reviewComposerReady[id] || !backend.nativeShareEditReview) throw stale();
      updateLocal(id, { ...current, preview: preview(snapshot, current.messageIds) });
      schedule();
    },
    cancelReviewPreview(id) {
      const local = get().reviewLocalByTab[id];
      if (local?.preview) updateLocal(id, { ...local, preview: null });
      schedule();
    },
    finishReview(id, selection) {
      const local = get().reviewLocalByTab[id];
      if (!local || get().reviewsByTab[id]?.epoch !== selection.epoch) return;
      const sent = new Set(selection.messageIds);
      const messageIds = local.messageIds.filter((m) => !sent.has(m));
      updateLocal(id, { ...local, messageIds, preview: null });
      schedule();
    },
  };
}
