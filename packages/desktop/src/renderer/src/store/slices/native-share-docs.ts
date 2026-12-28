/**
 * Guest/owner renderer state for explicitly shared session documents.
 *
 * Host revisions are authoritative; local pending ops are stored separately
 * and rebased on resync. Undo/redo stacks keep only the local author's groups.
 */

import {
  DOC_PROSE,
  applyReplacement,
  atomsToText,
  emptyAtoms,
  makeOpContext,
  rebaseOp,
  verifySharedDocSendSelection,
  type DocAuthor,
  type SharedDocAck,
  type SharedDocAtoms,
  type SharedDocCursor,
  type SharedDocEdit,
  type SharedDocGrant,
  type SharedDocId,
  type SharedDocOp,
  type SharedDocRevision,
  type SharedDocSendSelection,
  type UndoEntry,
} from "@omp-ui/core/native-share-docs";
import { backend } from "../../backend";
import { randomUuid } from "../../lib/random-id";
import type { UiStore } from "../types";
import type { GetState, SetState } from "./shared";

export interface SharedDocLocalState {
  pending: SharedDocOp[];
  atoms: SharedDocAtoms | null;
  undoStack: UndoEntry[];
  redoStack: UndoEntry[];
  conflict: { reason: string; message: string } | null;
  savedDraft?: string;
}

export interface SharedDocsSlice {
  docsGrantsByTab: Record<string, SharedDocGrant[]>;
  docsOwnerGrantsByTab: Record<string, Array<SharedDocGrant & { principal: "guest" | "person"; principalId: string }>>;
  docsByDoc: Record<string, SharedDocRevision>;
  docsPresenceByDoc: Record<string, SharedDocCursor[]>;
  docsLocalByDoc: Record<string, SharedDocLocalState>;
  docsHidePresence: boolean;
  docsUnreadByDoc: Record<string, number>;
  watchSharedDocs(tabId: string): () => void;
  refreshSharedDoc(tabId: string, docId: SharedDocId): Promise<SharedDocRevision | null>;
  refreshSharedDocOwnerGrants(tabId: string): Promise<void>;
  applySharedDocEdit(tabId: string, edit: SharedDocEdit): Promise<SharedDocGrant | null>;
  applySharedDocChange(tabId: string, docId: SharedDocId, from: number, to: number, insert: string): Promise<void>;
  sendSharedDocPresence(tabId: string, docId: SharedDocId, cursor: SharedDocCursor | null): void;
  undoSharedDoc(tabId: string, docId: SharedDocId): Promise<void>;
  redoSharedDoc(tabId: string, docId: SharedDocId): Promise<void>;
  resolveSharedDocConflict(tabId: string, docId: SharedDocId, action: "reload" | "copy"): Promise<void>;
  clearSharedDocs(tabId: string, revokedReason?: string): void;
  reconcileSharedDocs(previous: UiStore["state"], reconnect?: boolean): void;
  resyncSharedDocsAfterReconnect(): Promise<void>;
  sendSharedDocSelectionToAgent(tabId: string, selection: SharedDocSendSelection): Promise<void>;
  toggleDocsHidePresence(): void;
  markSharedDocRead(docId: SharedDocId): void;
}

const MAX_UNDO = 100;

function findCommonPrefix(a: string, b: string): number {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
  return i;
}

function findCommonSuffix(a: string, b: string, minStart: number): number {
  let endA = a.length;
  let endB = b.length;
  while (endA > minStart && endB > minStart && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  return endA;
}

/** Local atom projection seeded from a host-accepted text revision. */
function atomsFromRevision(epoch: string, text: string): SharedDocAtoms {
  return {
    epoch,
    revision: 1,
    lamport: 1,
    atoms: Array.from({ length: text.length }, (_, index) => ({
      id: [1, "host", index] as const,
      ch: text[index]!,
      deleted: false,
      author: "host",
      groupId: null,
    })),
  };
}

function localFor(state: SharedDocsSlice, docId: SharedDocId): SharedDocLocalState {
  return state.docsLocalByDoc[docId] ?? {
    pending: [],
    atoms: null,
    undoStack: [],
    redoStack: [],
    conflict: null,
  };
}

function updateLocal(
  set: SetState,
  docId: SharedDocId,
  current: SharedDocsSlice,
  patch: Partial<SharedDocLocalState>,
): void {
  set({ docsLocalByDoc: { ...current.docsLocalByDoc, [docId]: { ...localFor(current, docId), ...patch } } });
}

export function authorFor(get: GetState): DocAuthor {
  const guest = get().state?.guestSession;
  if (guest) {
    return {
      key: guest.principalKind === "member" && guest.personId
        ? `person:${guest.personId}`
        : `guest:${guest.guestId}`,
      name: guest.displayName,
      kind: guest.principalKind === "member" ? "member" : "guest",
    };
  }
  return { key: "host", name: "Host", kind: "host" };
}

function writableGrant(get: GetState, tabId: string, docId: SharedDocId): boolean {
  if (get().guestRevokedReason) return false;
  return (get().docsGrantsByTab[tabId] ?? []).some((g) => g.docId === docId && g.access === "edit");
}

export function createSharedDocsSlice(set: SetState, get: GetState): SharedDocsSlice {
  const watchers = new Map<string, number>();

  /** Locates a bounded local edit in the accepted revision to build an op. */
  function queuedOpFor(
    op: SharedDocOp,
    beforeText: string,
    afterText: string,
    windowStart: number,
    accepted: SharedDocRevision,
  ): SharedDocOp {
    const localStart = findCommonPrefix(beforeText, afterText);
    const localEnd = findCommonSuffix(beforeText, afterText, localStart);
    const anchorStart = Math.max(0, localStart - 16);
    const anchor = beforeText.slice(anchorStart, localStart);
    const anchorTarget = windowStart + anchorStart;
    const foundAt = anchor.length > 0
      ? accepted.text.indexOf(anchor, Math.max(0, anchorTarget - 48))
      : -1;
    const shift = foundAt === -1 ? 0 : foundAt - anchorTarget;
    const from = Math.min(Math.max(0, windowStart + localStart + shift), accepted.text.length);
    const deletedLength = localEnd - localStart;
    const to = Math.min(from + deletedLength, accepted.text.length);
    const insert = afterText.slice(localStart, localEnd + (afterText.length - beforeText.length));
    return {
      ...op,
      baseRevision: accepted.revision,
      context: makeOpContext(accepted.text, from, to),
      from,
      to,
      insert,
    };
  }

  const sendingDocs = new Set<string>();

  async function sendPending(tabId: string, docId: SharedDocId): Promise<void> {
    if (sendingDocs.has(docId)) return;
    const slice = get();
    const local = localFor(slice, docId);
    const revision = slice.docsByDoc[docId];
    if (!revision || local.conflict || local.pending.length === 0) return;
    sendingDocs.add(docId);
    const head = local.pending[0]!;
    const group = head.undoGroup;
    const windowStart = (head as SharedDocOp & { windowStart?: number }).windowStart ?? 0;
    const op = group
      ? queuedOpFor(head, group.before, group.after, windowStart, revision)
      : head;
    let hasMore = false;
    try {
      const ack: SharedDocAck = await backend.sharedDocApply(tabId, docId, op);
      if (ack.conflict) {
        updateLocal(set, docId, get(), {
          conflict: { reason: ack.conflict.reason, message: ack.conflict.message },
          savedDraft: atomsToText(local.atoms ?? emptyAtoms(revision.epoch)),
        });
        return;
      }
      const current = get();
      const currentLocal = localFor(current, docId);
      const rest = currentLocal.pending.slice(1);
      const atoms = currentLocal.atoms;
      let nextAtoms = atoms;
      if (atoms && ack.text !== undefined) {
        nextAtoms = rest.length > 0 || atomsToText(atoms) === ack.text
          ? { ...atoms, epoch: ack.epoch, revision: ack.revision }
          : atomsFromRevision(ack.epoch, ack.text);
      }
      updateLocal(set, docId, current, { pending: rest, atoms: nextAtoms, conflict: null });
      if (ack.text !== undefined && ack.hash !== undefined) {
        set({
          docsByDoc: {
            ...get().docsByDoc,
            [docId]: {
              ...revision,
              epoch: ack.epoch,
              revision: ack.revision,
              text: ack.text,
              hash: ack.hash,
              saved: true,
              updatedBy: authorFor(get),
              updatedAtMs: Date.now(),
            },
          },
        });
      }
      hasMore = rest.length > 0;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes("Forbidden")) {
        const current = get();
        const docsByDoc = { ...current.docsByDoc };
        const docsLocalByDoc = { ...current.docsLocalByDoc };
        const docsPresenceByDoc = { ...current.docsPresenceByDoc };
        delete docsByDoc[docId];
        delete docsLocalByDoc[docId];
        delete docsPresenceByDoc[docId];
        const grants = { ...current.docsGrantsByTab };
        grants[tabId] = (grants[tabId] ?? []).filter((g) => g.docId !== docId);
        set({ docsByDoc, docsLocalByDoc, docsPresenceByDoc, docsGrantsByTab: grants });
        return;
      }
      updateLocal(set, docId, get(), { conflict: { reason: "rejected", message } });
    } finally {
      sendingDocs.delete(docId);
    }
    if (hasMore) void sendPending(tabId, docId);
  }

  async function resyncTab(tabId: string): Promise<void> {
    const grants = await backend.sharedDocList(tabId).catch(() => null);
    if (grants === null) return;
    const allowedIds = new Set(grants.map((g) => g.docId));
    const current = get();
    const prevGrants = current.docsGrantsByTab[tabId] ?? [];
    set({ docsGrantsByTab: { ...current.docsGrantsByTab, [tabId]: grants } });
    const byDoc = { ...get().docsByDoc };
    const locals = { ...get().docsLocalByDoc };
    const presence = { ...get().docsPresenceByDoc };
    for (const prev of prevGrants) {
      if (!allowedIds.has(prev.docId)) {
        delete byDoc[prev.docId];
        delete locals[prev.docId];
        delete presence[prev.docId];
      }
    }
    for (const grant of grants) {
      const existing = byDoc[grant.docId];
      const local = localFor(get(), grant.docId);
      let epochChanged = false;
      try {
        const result = await backend.sharedDocSync(tabId, grant.docId, {
          sinceRevision: existing?.revision ?? 0,
        });
        if (result.revision) {
          byDoc[grant.docId] = result.revision;
          epochChanged = existing !== undefined && existing.epoch !== result.revision.epoch;
          if (!existing || epochChanged) {
            locals[grant.docId] = {
              pending: [],
              atoms: atomsFromRevision(result.revision.epoch, result.revision.text),
              undoStack: [],
              redoStack: [],
              conflict: null,
            };
          }
        }
        presence[grant.docId] = result.cursors;
      } catch {
        delete byDoc[grant.docId];
        delete locals[grant.docId];
        delete presence[grant.docId];
        continue;
      }
      const reconnectedLocal = localFor(get(), grant.docId);
      if (epochChanged && local.pending.length > 0 && !local.conflict) {
        const rev = byDoc[grant.docId];
        locals[grant.docId] = {
          ...reconnectedLocal,
          pending: [...local.pending],
          undoStack: [...local.undoStack],
          redoStack: [...local.redoStack],
          atoms: local.atoms,
          conflict: { reason: "diverged", message: "Shared document changed while you were offline. Reload to continue editing." },
          savedDraft: atomsToText(local.atoms ?? emptyAtoms(rev?.epoch ?? "")),
        };
      }
      const transientReject = local.conflict?.reason === "rejected";
      if (local.pending.length > 0 && (!local.conflict || transientReject) && !epochChanged) {
        const rev = byDoc[grant.docId];
        if (rev) {
          let runningText = rev.text;
          const rebased = local.pending.map((op) => {
            const group = op.undoGroup;
            let found: { from: number; to: number } | null = null;
            if (group) {
              const winStart = (op as SharedDocOp & { windowStart?: number }).windowStart ?? 0;
              const start = winStart + findCommonPrefix(group.before, group.after);
              const end = winStart + findCommonSuffix(group.before, group.after, start - winStart);
              const prefix = group.before.slice(0, Math.min(8, start - winStart));
              const at = prefix.length > 0 ? runningText.indexOf(prefix, Math.max(0, winStart - 32)) : winStart;
              if (at !== -1) {
                const shift = at - winStart;
                const from = start + shift;
                const to = end + shift;
                if (to <= runningText.length) found = { from, to };
              }
            } else {
              found = rebaseOp(runningText, op);
            }
            if (!found) return null;
            const nextOp = {
              ...op,
              baseRevision: rev.revision,
              from: found.from,
              to: found.to,
              context: makeOpContext(runningText, found.from, found.to),
            };
            runningText = runningText.slice(0, found.from) + op.insert + runningText.slice(found.to);
            return nextOp;
          });
          if (rebased.some((op) => op === null)) {
            locals[grant.docId] = {
              ...local,
              conflict: { reason: "diverged", message: "Your pending edit could not be rebased after reconnect." },
              savedDraft: atomsToText(local.atoms ?? emptyAtoms(rev.epoch)),
            };
          } else {
            locals[grant.docId] = { ...local, pending: rebased as SharedDocOp[], conflict: null };
          }
        }
      }
    }
    set({ docsByDoc: byDoc, docsLocalByDoc: locals, docsPresenceByDoc: presence });
    for (const grant of grants) void sendPending(tabId, grant.docId);
  }

  return {
    docsGrantsByTab: {},
    docsOwnerGrantsByTab: {},
    docsByDoc: {},
    docsPresenceByDoc: {},
    docsLocalByDoc: {},
    docsHidePresence: false,
    docsUnreadByDoc: {},

    watchSharedDocs(tabId) {
      watchers.set(tabId, (watchers.get(tabId) ?? 0) + 1);
      void get().refreshSharedDoc(tabId, "");
      return () => {
        const count = (watchers.get(tabId) ?? 1) - 1;
        if (count <= 0) watchers.delete(tabId);
        else watchers.set(tabId, count);
      };
    },

    async refreshSharedDoc(tabId, docId) {
      try {
        if (docId) {
          const revision = await backend.sharedDocOpen(tabId, docId);
          if (revision) {
            const current = get();
            const local = localFor(current, docId);
            set({
              docsByDoc: { ...current.docsByDoc, [docId]: revision },
              docsLocalByDoc: {
                ...current.docsLocalByDoc,
                [docId]: {
                  ...local,
                  atoms: local.pending.length > 0 && local.atoms && local.atoms.epoch === revision.epoch
                    ? local.atoms
                    : atomsFromRevision(revision.epoch, revision.text),
                },
              },
            });
            return revision;
          }
        }
        const grants = await backend.sharedDocList(tabId);
        const current = get();
        const prevGrants = current.docsGrantsByTab[tabId] ?? [];
        set({ docsGrantsByTab: { ...current.docsGrantsByTab, [tabId]: grants } });
        if (!current.state?.guestSession) {
          void get().refreshSharedDocOwnerGrants(tabId);
        }
        const fetched = await Promise.all(
          grants.map((g) => backend.sharedDocOpen(tabId, g.docId)),
        );
        const allowedIds = new Set(grants.map((g) => g.docId));
        const docsByDoc = { ...get().docsByDoc };
        const docsLocalByDoc = { ...get().docsLocalByDoc };
        const docsPresenceByDoc = { ...get().docsPresenceByDoc };
        for (const prev of prevGrants) {
          if (!allowedIds.has(prev.docId)) {
            delete docsByDoc[prev.docId];
            delete docsLocalByDoc[prev.docId];
            delete docsPresenceByDoc[prev.docId];
          }
        }
        for (const rev of fetched) {
          if (!rev) continue;
          docsByDoc[rev.docId] = rev;
          const local = localFor(get(), rev.docId);
          docsLocalByDoc[rev.docId] = {
            ...local,
            atoms: local.pending.length > 0 && local.atoms && local.atoms.epoch === rev.epoch
              ? local.atoms
              : atomsFromRevision(rev.epoch, rev.text),
          };
        }
        set({ docsByDoc, docsLocalByDoc, docsPresenceByDoc });
        return docId ? docsByDoc[docId] ?? null : null;
      } catch {
        return null;
      }
    },

    async refreshSharedDocOwnerGrants(tabId) {
      if (!backend.sharedDocOwnerGrants) return;
      try {
        const grants = await backend.sharedDocOwnerGrants(tabId);
        set({ docsOwnerGrantsByTab: { ...get().docsOwnerGrantsByTab, [tabId]: grants } });
      } catch {
        // Host-only channel; guests keep no owner grant matrix.
      }
    },

    async applySharedDocEdit(tabId, edit) {
      const grant = await backend.sharedDocOwnerEdit(edit);
      if (edit.kind === "create" && grant) {
        await get().refreshSharedDoc(tabId, grant.docId);
      } else {
        await get().refreshSharedDoc(tabId, "");
      }
      await get().refreshSharedDocOwnerGrants(tabId);
      return grant;
    },

    async applySharedDocChange(tabId, docId, from, to, insert) {
      const revision = get().docsByDoc[docId];
      if (!revision || !writableGrant(get, tabId, docId)) return;
      const local = localFor(get(), docId);
      if (local.conflict) return;
      const atoms = local.atoms ?? atomsFromRevision(revision.epoch, revision.text);
      const currentText = atomsToText(atoms);
      const clampedFrom = Math.min(Math.max(from, 0), currentText.length);
      const clampedTo = Math.min(Math.max(to, clampedFrom), currentText.length);
      const optimistic = applyReplacement(atoms, clampedFrom, clampedTo, insert, {
        siteId: authorFor(get).key,
        author: authorFor(get),
      });
      if (!optimistic.ok) {
        updateLocal(set, docId, get(), { conflict: { reason: optimistic.reason ?? "rejected", message: optimistic.message ?? "Invalid edit" } });
        return;
      }
      const groupId = randomUuid();
      const windowStart = Math.max(0, clampedFrom - 32);
      const windowEnd = Math.min(currentText.length, clampedTo + 32);
      const op: SharedDocOp = {
        opId: randomUuid(),
        epoch: revision.epoch,
        // Queued edits are sent only after earlier pending ops are acked;
        // sendPending rebases them onto the then-current accepted revision.
        baseRevision: revision.revision,
        context: makeOpContext(revision.text, 0, 0),
        from: 0,
        to: 0,
        insert: "",
        undoGroup: {
          groupId,
          before: currentText.slice(windowStart, windowEnd),
          after: currentText.slice(windowStart, clampedFrom) + insert + currentText.slice(clampedTo, windowEnd),
        },
        windowStart,
      } as SharedDocOp & { windowStart: number };
      updateLocal(set, docId, get(), {
        atoms: optimistic.state,
        pending: [...local.pending, op],
        undoStack: [...local.undoStack, {
          groupId,
          authorKey: authorFor(get).key,
          insertedIds: optimistic.insertedIds ?? [],
          deletedIds: optimistic.deletedIds ?? [],
        }].slice(-MAX_UNDO),
        redoStack: [],
      });
      if (local.pending.length === 0) await sendPending(tabId, docId);
      return;
    },

    sendSharedDocPresence(tabId, docId, cursor) {
      if (cursor === null || get().docsHidePresence) {
        backend.sharedDocClearPresence?.(tabId, docId);
        return;
      }
      backend.sharedDocPresence(tabId, docId, cursor);
    },

    async undoSharedDoc(tabId, docId) {
      const local = localFor(get(), docId);
      const entry = local.undoStack[local.undoStack.length - 1];
      if (!entry || !writableGrant(get, tabId, docId)) return;
      try {
        const ack = await backend.sharedDocUndo(tabId, docId, entry.groupId, "undo");
        if (ack.conflict) {
          updateLocal(set, docId, get(), { conflict: { reason: ack.conflict.reason, message: ack.conflict.message } });
          return;
        }
        const current = get();
        const nextLocal = localFor(current, docId);
        updateLocal(set, docId, current, {
          undoStack: nextLocal.undoStack.slice(0, -1),
          redoStack: [...nextLocal.redoStack, entry],
        });
        await get().refreshSharedDoc(tabId, docId);
      } catch (error) {
        updateLocal(set, docId, get(), { conflict: { reason: "rejected", message: error instanceof Error ? error.message : String(error) } });
      }
    },

    async redoSharedDoc(tabId, docId) {
      const local = localFor(get(), docId);
      const entry = local.redoStack[local.redoStack.length - 1];
      if (!entry || !writableGrant(get, tabId, docId)) return;
      try {
        const ack = await backend.sharedDocUndo(tabId, docId, entry.groupId, "redo");
        if (ack.conflict) {
          updateLocal(set, docId, get(), { conflict: { reason: ack.conflict.reason, message: ack.conflict.message } });
          return;
        }
        const current = get();
        const nextLocal = localFor(current, docId);
        updateLocal(set, docId, current, {
          redoStack: nextLocal.redoStack.slice(0, -1),
          undoStack: [...nextLocal.undoStack, entry],
        });
        await get().refreshSharedDoc(tabId, docId);
      } catch (error) {
        updateLocal(set, docId, get(), { conflict: { reason: "rejected", message: error instanceof Error ? error.message : String(error) } });
      }
    },

    async resolveSharedDocConflict(tabId, docId, action) {
      const local = localFor(get(), docId);
      if (action === "copy" && local.savedDraft !== undefined) {
        try {
          await navigator.clipboard.writeText(local.savedDraft);
        } catch {
          // Clipboard may be unavailable in a headless context.
        }
        return;
      }
      updateLocal(set, docId, get(), {
        pending: [],
        atoms: null,
        conflict: null,
        savedDraft: undefined,
      });
      await get().refreshSharedDoc(tabId, docId);
    },

    clearSharedDocs(tabId, revokedReason) {
      const current = get();
      const grants = current.docsGrantsByTab[tabId] ?? [];
      const docsByDoc = { ...current.docsByDoc };
      const docsLocalByDoc = { ...current.docsLocalByDoc };
      const docsPresenceByDoc = { ...current.docsPresenceByDoc };
      for (const grant of grants) {
        delete docsByDoc[grant.docId];
        delete docsLocalByDoc[grant.docId];
        delete docsPresenceByDoc[grant.docId];
      }
      set({
        docsGrantsByTab: { ...current.docsGrantsByTab, [tabId]: [] },
        docsOwnerGrantsByTab: { ...current.docsOwnerGrantsByTab, [tabId]: [] },
        docsByDoc,
        docsLocalByDoc,
        docsPresenceByDoc,
        ...(revokedReason ? { guestRevokedReason: revokedReason } : {}),
      });
    },

    reconcileSharedDocs(previous, reconnect) {
      const grants = (get().state as (UiStore["state"] & { sharedDocGrants?: SharedDocGrant[] }) | null)?.sharedDocGrants;
      if (!grants) return;
      const tabId = get().state?.guestSession?.tabId;
      if (!tabId) return;
      const current = get();
      const known = current.docsGrantsByTab[tabId] ?? [];
      const same = grants.length === known.length &&
        grants.every((g, i) => known[i]?.docId === g.docId && known[i]?.access === g.access && known[i]?.title === g.title);
      if (!same) {
        set({ docsGrantsByTab: { ...current.docsGrantsByTab, [tabId]: [...grants] } });
        if (reconnect) void get().resyncSharedDocsAfterReconnect();
        else void get().refreshSharedDoc(tabId, "");
      }
      void previous;
    },

    async resyncSharedDocsAfterReconnect() {
      // A project or member session names no tab of its own, so every tab that was read counts.
      const tabIds = new Set(Object.keys(get().docsGrantsByTab));
      const ownTabId = get().state?.guestSession?.tabId;
      if (ownTabId) tabIds.add(ownTabId);
      for (const tabId of tabIds) await resyncTab(tabId);
    },

    async sendSharedDocSelectionToAgent(tabId, selection) {
      const rev = get().docsByDoc[selection.docId];
      if (!rev || get().guestRevokedReason) return;
      const verified = verifySharedDocSendSelection(rev, selection);
      if (!verified.ok) throw new Error(verified.message);
      await backend.sharedDocSendToAgent(tabId, selection);
      const id = randomUuid();
      backend.rpcSend(tabId, {
        type: "prompt",
        id,
        message: DOC_PROSE,
        streamingBehavior: "followUp",
        sharedDocSelection: selection,
      });
    },

    toggleDocsHidePresence() {
      set({ docsHidePresence: !get().docsHidePresence });
    },

    markSharedDocRead(docId) {
      set({ docsUnreadByDoc: { ...get().docsUnreadByDoc, [docId]: 0 } });
    },
  };
}
