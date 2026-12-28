/**
 * Guest & desktop-owner renderer state for explicitly shared, session-scoped Kept artifacts (#1936).
 *
 * Host accepted snapshots are authoritative. Local edits serialize single-flight per
 * artifact, preserve pending ops across reconnects with idempotent opIds, surface
 * key-level conflicts explicitly without silent overwrite, and clear cached bytes on revocation.
 */

import type { ArtifactJsonObject } from "@omp-ui/core/artifacts";
import {
  buildSharedArtifactPatchOp,
  type SharedArtifactGrant,
  type SharedArtifactId,
  type SharedArtifactKeyConflict,
  type SharedArtifactOwnerEdit,
  type SharedArtifactOwnerGrantEntry,
  type SharedArtifactPatchAck,
  type SharedArtifactPatchOp,
  type SharedArtifactSnapshot,
} from "@omp-ui/core/native-share-artifacts";
import type { BackendState } from "@omp-ui/core/types";
import { backend } from "../../backend";
import { randomUuid } from "../../lib/random-id";
import type { UiStore } from "../types";
import type { GetState, SetState } from "./shared";

export type SharedArtifactSyncStatus =
  | "idle"
  | "saving"
  | "saved"
  | "conflict"
  | "incompatible"
  | "revoked"
  | "readOnly";

export interface SharedArtifactLocalState {
  pendingOp: SharedArtifactPatchOp | null;
  queuedDesiredState: ArtifactJsonObject | null;
  inFlight: boolean;
  conflicts: SharedArtifactKeyConflict[];
  revokedReason: string | null;
  incompatibleMessage: string | null;
  error: string | null;
  status: SharedArtifactSyncStatus;
  surfaceResetKey: number;
}

export interface SharedArtifactsSlice {
  sharedArtifactGrantsByTab: Record<string, SharedArtifactGrant[]>;
  sharedArtifactOwnerGrantsByTab: Record<string, SharedArtifactOwnerGrantEntry[]>;
  sharedArtifactById: Record<string, SharedArtifactSnapshot>;
  sharedArtifactLocalById: Record<string, SharedArtifactLocalState>;
  sharedArtifactPaneOpenByTab: Record<string, boolean>;
  setSharedArtifactPaneOpen(tabId: string, open: boolean): void;
  refreshSharedArtifactList(tabId: string): Promise<SharedArtifactGrant[]>;
  refreshSharedArtifactOwnerGrants(tabId: string): Promise<SharedArtifactOwnerGrantEntry[]>;
  openSharedArtifact(tabId: string, shareArtifactId: SharedArtifactId): Promise<SharedArtifactSnapshot | null>;
  closeSharedArtifactSubscription(tabId: string, shareArtifactId: SharedArtifactId): Promise<void>;
  syncSharedArtifact(tabId: string, shareArtifactId: SharedArtifactId): Promise<SharedArtifactSnapshot | null>;
  submitSharedArtifactState(
    tabId: string,
    shareArtifactId: SharedArtifactId,
    desiredState: ArtifactJsonObject,
  ): Promise<void>;
  resolveSharedArtifactConflict(
    tabId: string,
    shareArtifactId: SharedArtifactId,
    choice: "keep_accepted" | "apply_mine",
  ): Promise<void>;
  applySharedArtifactOwnerEdit(
    tabId: string,
    edit: SharedArtifactOwnerEdit,
  ): Promise<SharedArtifactGrant | null>;
  handleSharedArtifactRevoked(tabId: string, shareArtifactId: SharedArtifactId, reason: string): void;
  reconcileSharedArtifacts(previous: UiStore["state"], reconnect?: boolean): void;
  resyncSharedArtifactsAfterReconnect(): Promise<void>;
}

function defaultLocal(snapshot?: SharedArtifactSnapshot): SharedArtifactLocalState {
  const status: SharedArtifactSyncStatus = !snapshot
    ? "idle"
    : snapshot.revisionStatus === "incompatible"
      ? "incompatible"
      : snapshot.access !== "interact" || !snapshot.interactiveSupported
        ? "readOnly"
        : "idle";
  return {
    pendingOp: null,
    queuedDesiredState: null,
    inFlight: false,
    conflicts: [],
    revokedReason: null,
    incompatibleMessage:
      snapshot?.revisionStatus === "incompatible"
        ? `Paused: host accepted revision v${snapshot.latestRevisionNumber ?? snapshot.revisionNumber + 1}. Waiting for owner to update publication.`
        : null,
    error: null,
    status,
    surfaceResetKey: 0,
  };
}

function shouldResetSurface(
  prev: SharedArtifactSnapshot | undefined,
  next: SharedArtifactSnapshot,
): boolean {
  if (!prev) return false;
  if (prev.epoch !== next.epoch || prev.codeRevisionId !== next.codeRevisionId) return true;
  // @openuidev/lang-core's store.initialize() does not delete keys missing from `persisted`;
  // remount cleanly only when a key disappeared so value edits preserve scroll & local UI state.
  for (const key of Object.keys(prev.state)) {
    if (!Object.prototype.hasOwnProperty.call(next.state, key)) return true;
  }
  return false;
}

const REVOCATION_ERROR_MESSAGES: Readonly<Record<string, true>> = {
  Forbidden: true,
  "Access to this shared artifact has ended.": true,
  "Shared artifact was deleted": true,
};

function isRevocationError(error: unknown): boolean {
  const raw = error instanceof Error ? error.message : String(error);
  // Strip optional Electron IPC prefix (`Error invoking remote method '...': Error: ...`).
  const stripped = raw.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, "").trim();
  return REVOCATION_ERROR_MESSAGES[stripped] === true;
}

export function createSharedArtifactsSlice(set: SetState, get: GetState): SharedArtifactsSlice {
  const subscribedIds = new Map<SharedArtifactId, string>(); // shareArtifactId -> tabId
  const openSeqById = new Map<SharedArtifactId, number>();

  const localFor = (shareArtifactId: SharedArtifactId): SharedArtifactLocalState => {
    const s = get();
    return s.sharedArtifactLocalById[shareArtifactId] ?? defaultLocal(s.sharedArtifactById[shareArtifactId]);
  };

  const patchLocal = (
    shareArtifactId: SharedArtifactId,
    patch: Partial<SharedArtifactLocalState>,
  ): void => {
    const s = get();
    const prev = s.sharedArtifactLocalById[shareArtifactId] ?? defaultLocal(s.sharedArtifactById[shareArtifactId]);
    set({
      sharedArtifactLocalById: {
        ...s.sharedArtifactLocalById,
        [shareArtifactId]: { ...prev, ...patch },
      },
    });
  };

  const mergeIncomingSnapshot = (
    shareArtifactId: SharedArtifactId,
    snapshot: SharedArtifactSnapshot,
  ): void => {
    const s = get();
    const prev = s.sharedArtifactById[shareArtifactId];
    const prevLocal = s.sharedArtifactLocalById[shareArtifactId] ?? defaultLocal(snapshot);
    const resetBump = shouldResetSurface(prev, snapshot) ? 1 : 0;
    const nextStatus: SharedArtifactSyncStatus =
      prevLocal.conflicts.length > 0
        ? "conflict"
        : snapshot.revisionStatus === "incompatible"
          ? "incompatible"
          : snapshot.access !== "interact" || !snapshot.interactiveSupported
            ? "readOnly"
            : prevLocal.inFlight
              ? "saving"
              : prevLocal.status === "revoked"
                ? "idle"
                : prevLocal.status;
    set({
      sharedArtifactById: { ...s.sharedArtifactById, [shareArtifactId]: snapshot },
      sharedArtifactLocalById: {
        ...s.sharedArtifactLocalById,
        [shareArtifactId]: {
          ...prevLocal,
          status: nextStatus,
          revokedReason: null,
          incompatibleMessage:
            snapshot.revisionStatus === "incompatible"
              ? prevLocal.incompatibleMessage ??
                `Paused: host accepted revision v${snapshot.latestRevisionNumber ?? snapshot.revisionNumber + 1}. Waiting for owner to review and update the shared publication.`
              : null,
          surfaceResetKey: prevLocal.surfaceResetKey + resetBump,
        },
      },
    });
  };

  const executeOp = async (
    tabId: string,
    shareArtifactId: SharedArtifactId,
    op: SharedArtifactPatchOp,
  ): Promise<void> => {
    patchLocal(shareArtifactId, {
      pendingOp: op,
      inFlight: true,
      status: "saving",
      error: null,
    });
    try {
      const ack: SharedArtifactPatchAck = await backend.sharedArtifactPatchState(
        tabId,
        shareArtifactId,
        op,
      );
      if (ack.status === "accepted") {
        const s = get();
        const prevSnap = s.sharedArtifactById[shareArtifactId];
        if (prevSnap) {
          const nextRecentEdits = ack.edit
            ? [
                ...prevSnap.recentEdits.filter(
                  (e) => !(e.stateRevision === ack.edit!.stateRevision && e.opId === ack.edit!.opId),
                ),
                ack.edit,
              ].slice(-100)
            : prevSnap.recentEdits;
          const nextSnap: SharedArtifactSnapshot = {
            ...prevSnap,
            epoch: ack.epoch,
            codeRevisionId: ack.codeRevisionId,
            dataSnapshotId: ack.dataSnapshotId,
            stateRevision: ack.stateRevision,
            state: ack.state,
            keyAttribution: ack.keyAttribution,
            recentEdits: nextRecentEdits,
            updatedAtMs: ack.edit?.updatedAtMs ?? Date.now(),
          };
          const prevLocal = localFor(shareArtifactId);
          const resetBump = shouldResetSurface(prevSnap, nextSnap) ? 1 : 0;
          const queued = prevLocal.queuedDesiredState;
          set({
            sharedArtifactById: { ...s.sharedArtifactById, [shareArtifactId]: nextSnap },
            sharedArtifactLocalById: {
              ...s.sharedArtifactLocalById,
              [shareArtifactId]: {
                ...prevLocal,
                pendingOp: null,
                queuedDesiredState: null,
                inFlight: false,
                conflicts: [],
                error: null,
                status: "saved",
                surfaceResetKey: prevLocal.surfaceResetKey + resetBump,
              },
            },
          });
          if (queued !== null) {
            await get().submitSharedArtifactState(tabId, shareArtifactId, queued);
          }
          return;
        }
        patchLocal(shareArtifactId, {
          pendingOp: null,
          queuedDesiredState: null,
          inFlight: false,
          conflicts: [],
          error: null,
          status: "saved",
        });
        return;
      }

      if (ack.status === "conflict") {
        const s = get();
        const prevSnap = s.sharedArtifactById[shareArtifactId];
        const prevLocal = localFor(shareArtifactId);
        const resetBump = shouldResetSurface(prevSnap, ack.snapshot) ? 1 : 0;
        set({
          sharedArtifactById: { ...s.sharedArtifactById, [shareArtifactId]: ack.snapshot },
          sharedArtifactLocalById: {
            ...s.sharedArtifactLocalById,
            [shareArtifactId]: {
              ...prevLocal,
              pendingOp: op,
              queuedDesiredState: null,
              inFlight: false,
              conflicts: ack.conflicts,
              error: null,
              status: "conflict",
              surfaceResetKey: prevLocal.surfaceResetKey + resetBump,
            },
          },
        });
        return;
      }

      // ack.status === "incompatible_revision"
      patchLocal(shareArtifactId, {
        pendingOp: null,
        queuedDesiredState: null,
        inFlight: false,
        conflicts: [],
        incompatibleMessage: ack.message,
        error: null,
        status: "incompatible",
      });
      await get().syncSharedArtifact(tabId, shareArtifactId);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (isRevocationError(error)) {
        subscribedIds.delete(shareArtifactId);
        patchLocal(shareArtifactId, {
          pendingOp: null,
          queuedDesiredState: null,
          inFlight: false,
          conflicts: [],
          revokedReason: message,
          error: message,
          status: "revoked",
        });
      } else {
        // Keep pendingOp intact so reconnect replays the exact idempotent opId.
        patchLocal(shareArtifactId, {
          inFlight: false,
          error: message,
          status: "idle",
        });
      }
    }
  };

  return {
    sharedArtifactGrantsByTab: {},
    sharedArtifactOwnerGrantsByTab: {},
    sharedArtifactById: {},
    sharedArtifactLocalById: {},
    sharedArtifactPaneOpenByTab: {},

    setSharedArtifactPaneOpen(tabId, open) {
      const s = get();
      if (Boolean(s.sharedArtifactPaneOpenByTab[tabId]) === open) return;
      set({
        sharedArtifactPaneOpenByTab: { ...s.sharedArtifactPaneOpenByTab, [tabId]: open },
        ...(open ? { sharedSketchOpenByTab: { ...s.sharedSketchOpenByTab, [tabId]: undefined } } : {}),
      });
    },

    async refreshSharedArtifactList(tabId) {
      if (!tabId) return [];
      try {
        const grants = await backend.sharedArtifactList(tabId);
        const s = get();
        const allowedIds = new Set(grants.map((g) => g.shareArtifactId));
        const nextById = { ...s.sharedArtifactById };
        const nextLocal = { ...s.sharedArtifactLocalById };
        let mutatedCache = false;
        for (const [id, snap] of Object.entries(s.sharedArtifactById)) {
          if (snap.tabId !== tabId) continue;
          if (!allowedIds.has(id)) {
            delete nextById[id];
            subscribedIds.delete(id);
            nextLocal[id] = {
              ...(nextLocal[id] ?? defaultLocal()),
              pendingOp: null,
              queuedDesiredState: null,
              inFlight: false,
              conflicts: [],
              status: "revoked",
              revokedReason: nextLocal[id]?.revokedReason ?? "Access to this shared artifact ended.",
            };
            mutatedCache = true;
          } else {
            const matching = grants.find((g) => g.shareArtifactId === id);
            if (
              matching &&
              (matching.access !== snap.access || matching.revisionStatus !== snap.revisionStatus)
            ) {
              nextById[id] = {
                ...snap,
                access: matching.access,
                revisionStatus: matching.revisionStatus,
                title: matching.title,
              };
              const prevLocal = nextLocal[id] ?? defaultLocal(nextById[id]);
              nextLocal[id] = {
                ...prevLocal,
                status:
                  matching.revisionStatus === "incompatible"
                    ? "incompatible"
                    : matching.access !== "interact" || !matching.interactiveSupported
                      ? "readOnly"
                      : prevLocal.conflicts.length > 0
                        ? "conflict"
                        : prevLocal.status === "readOnly"
                          ? "idle"
                          : prevLocal.status,
              };
              mutatedCache = true;
            }
          }
        }
        const nextPaneOpen = { ...s.sharedArtifactPaneOpenByTab };
        if (grants.length === 0 && s.state?.guestSession) {
          nextPaneOpen[tabId] = false;
        }
        set({
          sharedArtifactGrantsByTab: { ...s.sharedArtifactGrantsByTab, [tabId]: grants },
          ...(mutatedCache
            ? { sharedArtifactById: nextById, sharedArtifactLocalById: nextLocal }
            : {}),
          sharedArtifactPaneOpenByTab: nextPaneOpen,
        });
        return grants;
      } catch {
        return get().sharedArtifactGrantsByTab[tabId] ?? [];
      }
    },

    async refreshSharedArtifactOwnerGrants(tabId) {
      if (!tabId) return [];
      try {
        const grants = await backend.sharedArtifactOwnerGrants(tabId);
        set({
          sharedArtifactOwnerGrantsByTab: {
            ...get().sharedArtifactOwnerGrantsByTab,
            [tabId]: grants,
          },
        });
        return grants;
      } catch {
        return get().sharedArtifactOwnerGrantsByTab[tabId] ?? [];
      }
    },

    async openSharedArtifact(tabId, shareArtifactId) {
      const seq = (openSeqById.get(shareArtifactId) ?? 0) + 1;
      openSeqById.set(shareArtifactId, seq);
      let subscribed = false;
      try {
        // Subscribe BEFORE reading the snapshot so no change committed during open can be missed.
        await backend.sharedArtifactSubscribe(tabId, shareArtifactId, true);
        subscribed = true;
        if (openSeqById.get(shareArtifactId) !== seq) {
          await backend.sharedArtifactSubscribe(tabId, shareArtifactId, false).catch(() => {});
          return null;
        }
        const snap = await backend.sharedArtifactOpen(tabId, shareArtifactId);
        if (!snap || openSeqById.get(shareArtifactId) !== seq) {
          await backend.sharedArtifactSubscribe(tabId, shareArtifactId, false).catch(() => {});
          return null;
        }
        subscribedIds.set(shareArtifactId, tabId);
        mergeIncomingSnapshot(shareArtifactId, snap);
        return snap;
      } catch (error) {
        if (subscribed) {
          subscribedIds.delete(shareArtifactId);
          await backend.sharedArtifactSubscribe(tabId, shareArtifactId, false).catch(() => {});
        }
        if (openSeqById.get(shareArtifactId) === seq && isRevocationError(error)) {
          get().handleSharedArtifactRevoked(
            tabId,
            shareArtifactId,
            error instanceof Error ? error.message : String(error),
          );
        }
        return null;
      }
    },

    async closeSharedArtifactSubscription(tabId, shareArtifactId) {
      openSeqById.set(shareArtifactId, (openSeqById.get(shareArtifactId) ?? 0) + 1);
      subscribedIds.delete(shareArtifactId);
      await backend.sharedArtifactSubscribe(tabId, shareArtifactId, false).catch(() => {});
    },

    async syncSharedArtifact(tabId, shareArtifactId) {
      const existing = get().sharedArtifactById[shareArtifactId];
      if (!existing) {
        return get().openSharedArtifact(tabId, shareArtifactId);
      }
      try {
        const result = await backend.sharedArtifactSync(tabId, shareArtifactId, {
          epoch: existing.epoch,
          stateRevision: existing.stateRevision,
          dataSnapshotId: existing.dataSnapshotId,
        });
        if (!result.upToDate && result.snapshot) {
          mergeIncomingSnapshot(shareArtifactId, result.snapshot);
          return result.snapshot;
        }
        return existing;
      } catch (error) {
        if (isRevocationError(error)) {
          get().handleSharedArtifactRevoked(
            tabId,
            shareArtifactId,
            error instanceof Error ? error.message : String(error),
          );
        }
        return null;
      }
    },

    async submitSharedArtifactState(tabId, shareArtifactId, desiredState) {
      const s = get();
      const snap = s.sharedArtifactById[shareArtifactId];
      if (!snap) return;
      if (!snap.interactiveSupported || snap.access !== "interact") return;
      if (snap.revisionStatus !== "current") return;
      const local = localFor(shareArtifactId);
      if (local.status === "revoked" || local.conflicts.length > 0) return;

      if (local.inFlight) {
        patchLocal(shareArtifactId, { queuedDesiredState: desiredState });
        return;
      }

      const op = buildSharedArtifactPatchOp({
        opId: randomUuid(),
        epoch: snap.epoch,
        baseCodeRevisionId: snap.codeRevisionId,
        baseDataSnapshotId: snap.dataSnapshotId,
        baseStateRevision: snap.stateRevision,
        acceptedState: snap.state,
        desiredState,
      });
      if (op === null) return;
      await executeOp(tabId, shareArtifactId, op);
    },

    async resolveSharedArtifactConflict(tabId, shareArtifactId, choice) {
      const s = get();
      const snap = s.sharedArtifactById[shareArtifactId];
      const local = localFor(shareArtifactId);
      if (!snap) return;
      if (choice === "keep_accepted") {
        patchLocal(shareArtifactId, {
          pendingOp: null,
          queuedDesiredState: null,
          conflicts: [],
          error: null,
          status: snap.revisionStatus === "incompatible" ? "incompatible" : "idle",
          surfaceResetKey: local.surfaceResetKey + 1,
        });
        return;
      }
      // choice === "apply_mine": construct a fresh opId anchored to the current accepted snapshot
      // re-applying the user's proposed changes from the conflicted op.
      const prevOp = local.pendingOp;
      if (!prevOp) {
        patchLocal(shareArtifactId, { conflicts: [], status: "idle" });
        return;
      }
      const desiredState: ArtifactJsonObject = { ...snap.state };
      for (const key of prevOp.remove) delete desiredState[key];
      for (const [key, value] of Object.entries(prevOp.set)) desiredState[key] = value;

      const freshOp = buildSharedArtifactPatchOp({
        opId: randomUuid(),
        epoch: snap.epoch,
        baseCodeRevisionId: snap.codeRevisionId,
        baseDataSnapshotId: snap.dataSnapshotId,
        baseStateRevision: snap.stateRevision,
        acceptedState: snap.state,
        desiredState,
      });
      if (freshOp === null) {
        patchLocal(shareArtifactId, {
          pendingOp: null,
          conflicts: [],
          error: null,
          status: "saved",
          surfaceResetKey: local.surfaceResetKey + 1,
        });
        return;
      }
      patchLocal(shareArtifactId, { conflicts: [], error: null });
      await executeOp(tabId, shareArtifactId, freshOp);
    },

    async applySharedArtifactOwnerEdit(tabId, edit) {
      const result = await backend.sharedArtifactOwnerEdit(edit);
      await Promise.all([
        get().refreshSharedArtifactList(tabId),
        get().refreshSharedArtifactOwnerGrants(tabId),
      ]);
      if (edit.kind === "updatePublication" && get().sharedArtifactById[edit.shareArtifactId]) {
        await get().openSharedArtifact(tabId, edit.shareArtifactId);
      }
      return result;
    },

    handleSharedArtifactRevoked(tabId, shareArtifactId, reason) {
      subscribedIds.delete(shareArtifactId);
      const s = get();
      const nextById = { ...s.sharedArtifactById };
      delete nextById[shareArtifactId];
      const nextGrants = { ...s.sharedArtifactGrantsByTab };
      if (nextGrants[tabId]) {
        nextGrants[tabId] = nextGrants[tabId]!.filter((g) => g.shareArtifactId !== shareArtifactId);
      }
      const prevLocal = s.sharedArtifactLocalById[shareArtifactId] ?? defaultLocal();
      set({
        sharedArtifactById: nextById,
        sharedArtifactGrantsByTab: nextGrants,
        sharedArtifactLocalById: {
          ...s.sharedArtifactLocalById,
          [shareArtifactId]: {
            ...prevLocal,
            pendingOp: null,
            queuedDesiredState: null,
            inFlight: false,
            conflicts: [],
            revokedReason: reason,
            error: null,
            status: "revoked",
          },
        },
      });
    },

    reconcileSharedArtifacts(_previous, reconnect) {
      const state = get().state as (BackendState & { sharedArtifactGrants?: SharedArtifactGrant[] }) | null;
      const guestTabId = state?.guestSession?.tabId;
      if (guestTabId && Array.isArray(state?.sharedArtifactGrants)) {
        const grants = state.sharedArtifactGrants;
        const s = get();
        const prevGrants = s.sharedArtifactGrantsByTab[guestTabId] ?? [];
        const changed =
          prevGrants.length !== grants.length ||
          grants.some(
            (g, i) =>
              prevGrants[i]?.shareArtifactId !== g.shareArtifactId ||
              prevGrants[i]?.access !== g.access ||
              prevGrants[i]?.revisionNumber !== g.revisionNumber ||
              prevGrants[i]?.stateRevision !== g.stateRevision ||
              prevGrants[i]?.revisionStatus !== g.revisionStatus,
          );
        if (changed) {
          set({
            sharedArtifactGrantsByTab: {
              ...s.sharedArtifactGrantsByTab,
              [guestTabId]: [...grants],
            },
          });
        }
      }
      if (reconnect) {
        void get().resyncSharedArtifactsAfterReconnect();
      }
    },

    async resyncSharedArtifactsAfterReconnect() {
      const s = get();
      const tabIds = new Set<string>();
      const activeTab = s.state?.guestSession?.tabId ?? s.activeTabId;
      if (activeTab) tabIds.add(activeTab);
      for (const tabId of Object.keys(s.sharedArtifactGrantsByTab)) tabIds.add(tabId);
      for (const tabId of subscribedIds.values()) tabIds.add(tabId);

      for (const tabId of tabIds) {
        const grants = await get().refreshSharedArtifactList(tabId);
        const grantedIds = new Set(grants.map((g) => g.shareArtifactId));
        for (const [shareArtifactId, subTabId] of [...subscribedIds.entries()]) {
          if (subTabId !== tabId) continue;
          if (!grantedIds.has(shareArtifactId)) {
            subscribedIds.delete(shareArtifactId);
            continue;
          }
          await backend.sharedArtifactSubscribe(tabId, shareArtifactId, true).catch(() => {});
          await get().syncSharedArtifact(tabId, shareArtifactId);
          const local = localFor(shareArtifactId);
          const snap = get().sharedArtifactById[shareArtifactId];
          if (
            local.pendingOp !== null &&
            !local.inFlight &&
            local.conflicts.length === 0 &&
            snap &&
            snap.revisionStatus === "current" &&
            snap.access === "interact" &&
            snap.interactiveSupported
          ) {
            await executeOp(tabId, shareArtifactId, local.pendingOp);
          }
        }
      }
    },
  };
}
