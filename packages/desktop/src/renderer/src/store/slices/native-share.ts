import type {
  GuestSessionLaunchResult,
  NativeShareChatMessage,
  NativeShareCreateOptions,
  NativeShareCreateResult,
  NativeSharePresenceEntry,
  NativeShareQueueOwners,
  NativeShareRestoredDrafts,
  NativeShareRole,
  NativeShareTabSummary,
} from "@omp-ui/core/native-share";
import {
  INITIAL_MANAGED_SHARE_STATE,
  type ManagedShareCloudflaredDisconnectInput,
  type ManagedShareCloudflaredLoginInput,
  type ManagedShareCloudflaredNamedConfigureInput,
  type ManagedShareCloudflaredView,
  type ManagedShareRelayConfigureInput,
  type ManagedShareStartInput,
  type ManagedShareState,
} from "@omp-ui/core/managed-share";
import type { UiStore } from "../types";
import { createNativeReviewSlice, type NativeReviewSlice } from "./native-share-review";
import type { GetState, SetState } from "./shared";
import { backend } from "../../backend";
import { mimeForDocumentPath } from "../../lib/clipboard-image";
import { noticeItem, type HumanChatItem } from "../../lib/transcript";
import { splitQueuedWireText } from "../../lib/queue-restore";

export type NativeShareSlice = NativeReviewSlice & Pick<
  UiStore,
  | "nativeShares"
  | "managedShare"
  | "replaceManagedShareState"
  | "configureManagedShareRelay"
  | "startManagedShare"
  | "stopManagedShare"
  | "checkManagedShareCloudflared"
  | "configureManagedShareCloudflaredNamed"
  | "startManagedShareCloudflaredLogin"
  | "cancelManagedShareCloudflaredLogin"
  | "disconnectManagedShareCloudflared"
  | "nativeProjectShares"
  | "sharePeopleState"
  | "nativeSharePresence"
  | "nativeShareQueueOwners"
  | "composerChatMode"
  | "guestDiffRevision"
  | "nativeShareDialogTab"
  | "nativeShareDialogProject"
  | "guestRevokedReason"
  | "openNativeShareDialog"
  | "openNativeProjectShareDialog"
  | "closeNativeShareDialog"
  | "createNativeShare"
  | "createNativeProjectShare"
  | "startGuestSession"
  | "resumeGuestSession"
  | "stopNativeProjectShare"
  | "revokeNativeShareLink"
  | "setNativeShareGuestRole"
  | "stopNativeShare"
  | "kickNativeShareGuest"
  | "replaceNativeShares"
  | "replaceNativeProjectShares"
  | "replaceSharePeopleState"
  | "setSharePeopleApprovalDefault"
  | "createSharePerson"
  | "updateSharePerson"
  | "deleteSharePerson"
  | "suspendSharePerson"
  | "restoreSharePerson"
  | "revokeSharePersonAccess"
  | "rotateSharePersonCredentials"
  | "issueSharePersonInvite"
  | "revokeSharePersonInvite"
  | "approveShareMemberDevice"
  | "denyShareMemberDevice"
  | "revokeShareMemberDevice"
  | "setSharePersonGrants"
  | "createShareGroup"
  | "updateShareGroup"
  | "deleteShareGroup"
  | "setShareGroupMembers"
  | "setShareGroupGrants"
  | "replaceNativeSharePresence"
  | "canvasDraftTargetByTab"
  | "setComposerChatMode"
  | "sendNativeShareChat"
  | "replaceNativeShareQueueOwners"
  | "appendNativeShareChat"
  | "markNativeShareChatDelivered"
  | "bumpGuestDiffRevision"
  | "applyRestoredDrafts"
  | "markGuestRevoked"
>;

function toHumanChatItem(msg: NativeShareChatMessage): HumanChatItem {
  return {
    kind: "human-chat",
    id: msg.id,
    senderKind: msg.senderKind,
    senderId: msg.senderId,
    senderName: msg.senderName,
    text: msg.text,
    timestamp: msg.timestamp,
    deliveredToAgent: msg.deliveredToAgent,
  };
}

export function createNativeShareSlice(set: SetState, get: GetState): NativeShareSlice {
  return {
    ...createNativeReviewSlice(set, get),
    nativeShares: [],
    managedShare: INITIAL_MANAGED_SHARE_STATE,
    replaceManagedShareState(state: ManagedShareState) {
      set({ managedShare: state });
    },
    async configureManagedShareRelay(input: ManagedShareRelayConfigureInput) {
      try {
        const next = await backend.managedShareConfigureRelay(input);
        set({ managedShare: next });
        return next;
      } catch (err) {
        get().reportError(err);
        return null;
      }
    },
    async startManagedShare(input: ManagedShareStartInput) {
      try {
        const next = await backend.managedShareStart(input);
        set({ managedShare: next });
        return next;
      } catch (err) {
        get().reportError(err);
        return null;
      }
    },
    async stopManagedShare() {
      try {
        const next = await backend.managedShareStop();
        set({ managedShare: next });
        return next;
      } catch (err) {
        get().reportError(err);
        return null;
      }
    },
    async checkManagedShareCloudflared(): Promise<ManagedShareCloudflaredView | null> {
      try {
        const view = await backend.managedShareCheckCloudflared();
        set((s) => ({ managedShare: { ...s.managedShare, cloudflared: view } }));
        return view;
      } catch (err) {
        get().reportError(err);
        return null;
      }
    },
    async configureManagedShareCloudflaredNamed(
      input: ManagedShareCloudflaredNamedConfigureInput,
    ) {
      try {
        const next = await backend.managedShareConfigureCloudflaredNamed(input);
        set({ managedShare: next });
        return next;
      } catch (err) {
        get().reportError(err);
        return null;
      }
    },
    async startManagedShareCloudflaredLogin(input: ManagedShareCloudflaredLoginInput) {
      try {
        const next = await backend.managedShareCloudflaredLogin(input);
        set({ managedShare: next });
        return next;
      } catch (err) {
        get().reportError(err);
        return null;
      }
    },
    async cancelManagedShareCloudflaredLogin() {
      try {
        const next = await backend.managedShareCloudflaredCancelLogin();
        set({ managedShare: next });
        return next;
      } catch (err) {
        get().reportError(err);
        return null;
      }
    },
    async disconnectManagedShareCloudflared(input: ManagedShareCloudflaredDisconnectInput) {
      try {
        const next = await backend.managedShareCloudflaredDisconnect(input);
        set({ managedShare: next });
        return next;
      } catch (err) {
        get().reportError(err);
        return null;
      }
    },
    nativeProjectShares: [],
    sharePeopleState: {
      enabled: false,
      requireApprovalByDefault: false,
      people: [],
      groups: [],
      pendingApprovalCount: 0,
    },
    nativeSharePresence: {},
    nativeShareQueueOwners: {},
    composerChatMode: {},
    guestDiffRevision: {},
    nativeShareDialogTab: null,
    nativeShareDialogProject: null,
    guestRevokedReason: null,

    openNativeShareDialog(tabId) {
      set({ nativeShareDialogTab: tabId, nativeShareDialogProject: null });
    },

    openNativeProjectShareDialog(projectCwd, instanceId) {
      set({ nativeShareDialogTab: null, nativeShareDialogProject: { projectCwd, instanceId } });
    },

    closeNativeShareDialog() {
      set({ nativeShareDialogTab: null, nativeShareDialogProject: null });
    },

    async startGuestSession(projectHandle: string): Promise<GuestSessionLaunchResult> {
      try {
        return await backend.nativeShareStartSession(projectHandle);
      } catch (err) {
        return {
          ok: false,
          code: "launch_failed",
          message: err instanceof Error ? err.message : "Failed to start session.",
        };
      }
    },

    async resumeGuestSession(tabId: string): Promise<GuestSessionLaunchResult> {
      try {
        return await backend.nativeShareResumeSession(tabId);
      } catch (err) {
        return {
          ok: false,
          code: "launch_failed",
          message: err instanceof Error ? err.message : "Failed to resume session.",
        };
      }
    },

    async createNativeShare(
      tabId: string,
      role: NativeShareRole,
      ttlMs: number,
      opts?: NativeShareCreateOptions,
    ): Promise<NativeShareCreateResult | null> {
      try {
        const result = await backend.nativeShareCreate(tabId, role, ttlMs, opts);
        set((s) => {
          const existing = s.nativeShares.find((x) => x.tabId === tabId);
          const nextTab: NativeShareTabSummary = existing
            ? {
                ...existing,
                links: [...existing.links.filter((l) => l.shareId !== result.link.shareId), result.link],
              }
            : { tabId, links: [result.link], guests: [] };
          return {
            nativeShares: [...s.nativeShares.filter((x) => x.tabId !== tabId), nextTab],
          };
        });
        return result;
      } catch (err) {
        get().reportError(err);
        return null;
      }
    },

    async createNativeProjectShare(
      projectCwd: string,
      instanceId: string | null,
      role: NativeShareRole,
      ttlMs: number,
      opts?: NativeShareCreateOptions,
    ): Promise<NativeShareCreateResult | null> {
      try {
        return await backend.nativeShareCreateProject(projectCwd, instanceId, role, ttlMs, opts);
      } catch (err) {
        get().reportError(err);
        return null;
      }
    },

    async stopNativeProjectShare(projectCwd: string, instanceId: string | null) {
      try {
        await backend.nativeShareStopProject(projectCwd, instanceId);
        set((s) => ({
          nativeProjectShares: s.nativeProjectShares.filter(
            (x) => !(x.projectCwd === projectCwd && x.instanceId === instanceId),
          ),
        }));
      } catch (err) {
        get().reportError(err);
      }
    },

    replaceNativeProjectShares(projects) {
      set({ nativeProjectShares: projects });
      get().invalidateReviews();
    },

    replaceSharePeopleState(state) {
      set({ sharePeopleState: state });
      get().invalidateReviews();
    },

    async setSharePeopleApprovalDefault(requireApproval) {
      try {
        const next = await backend.sharePeopleSetApprovalDefault(requireApproval);
        set({ sharePeopleState: next });
      } catch (err) {
        get().reportError(err);
      }
    },

    async createSharePerson(input) {
      try {
        return await backend.sharePeopleCreatePerson(input);
      } catch (err) {
        get().reportError(err);
        return null;
      }
    },

    async updateSharePerson(personId, patch) {
      try {
        return await backend.sharePeopleUpdatePerson(personId, patch);
      } catch (err) {
        get().reportError(err);
        return null;
      }
    },

    async deleteSharePerson(personId) {
      try {
        await backend.sharePeopleDeletePerson(personId);
      } catch (err) {
        get().reportError(err);
      }
    },

    async suspendSharePerson(personId) {
      try {
        await backend.sharePeopleSuspendPerson(personId);
      } catch (err) {
        get().reportError(err);
      }
    },

    async restoreSharePerson(personId) {
      try {
        await backend.sharePeopleRestorePerson(personId);
      } catch (err) {
        get().reportError(err);
      }
    },

    async revokeSharePersonAccess(personId) {
      try {
        await backend.sharePeopleRevokePersonAccess(personId);
      } catch (err) {
        get().reportError(err);
      }
    },

    async rotateSharePersonCredentials(personId) {
      try {
        await backend.sharePeopleRotateCredentials(personId);
      } catch (err) {
        get().reportError(err);
      }
    },

    async issueSharePersonInvite(personId, options) {
      try {
        return await backend.sharePeopleIssueInvite(personId, options);
      } catch (err) {
        get().reportError(err);
        return null;
      }
    },

    async revokeSharePersonInvite(personId) {
      try {
        await backend.sharePeopleRevokeInvite(personId);
      } catch (err) {
        get().reportError(err);
      }
    },

    async approveShareMemberDevice(personId, deviceId) {
      try {
        await backend.sharePeopleApproveDevice(personId, deviceId);
      } catch (err) {
        get().reportError(err);
      }
    },

    async denyShareMemberDevice(personId, deviceId) {
      try {
        await backend.sharePeopleDenyDevice(personId, deviceId);
      } catch (err) {
        get().reportError(err);
      }
    },

    async revokeShareMemberDevice(personId, deviceId) {
      try {
        await backend.sharePeopleRevokeDevice(personId, deviceId);
      } catch (err) {
        get().reportError(err);
      }
    },

    async setSharePersonGrants(personId, grants) {
      try {
        await backend.sharePeopleSetPersonGrants(personId, grants);
      } catch (err) {
        get().reportError(err);
      }
    },

    async createShareGroup(input) {
      try {
        return await backend.sharePeopleCreateGroup(input);
      } catch (err) {
        get().reportError(err);
        return null;
      }
    },

    async updateShareGroup(groupId, patch) {
      try {
        await backend.sharePeopleUpdateGroup(groupId, patch);
      } catch (err) {
        get().reportError(err);
      }
    },

    async deleteShareGroup(groupId) {
      try {
        await backend.sharePeopleDeleteGroup(groupId);
      } catch (err) {
        get().reportError(err);
      }
    },

    async setShareGroupMembers(groupId, memberPersonIds) {
      try {
        await backend.sharePeopleSetGroupMembers(groupId, memberPersonIds);
      } catch (err) {
        get().reportError(err);
      }
    },

    async setShareGroupGrants(groupId, grants) {
      try {
        await backend.sharePeopleSetGroupGrants(groupId, grants);
      } catch (err) {
        get().reportError(err);
      }
    },

    async revokeNativeShareLink(shareId: string, removeGuests: boolean) {
      try {
        await backend.nativeShareRevokeLink(shareId, removeGuests);
      } catch (err) {
        get().reportError(err);
      }
    },

    async setNativeShareGuestRole(guestId: string, role: NativeShareRole) {
      try {
        await backend.nativeShareSetGuestRole(guestId, role);
      } catch (err) {
        get().reportError(err);
      }
    },

    async stopNativeShare(tabId) {
      try {
        await backend.nativeShareStop(tabId);
        set((s) => ({
          nativeShares: s.nativeShares.filter((x) => x.tabId !== tabId),
        }));
      } catch (err) {
        get().reportError(err);
      }
    },

    async kickNativeShareGuest(guestId) {
      try {
        await backend.nativeShareKick(guestId);
      } catch (err) {
        get().reportError(err);
      }
    },

    replaceNativeShares(tabs: NativeShareTabSummary[]) {
      set({ nativeShares: tabs });
      get().invalidateReviews();
    },

    replaceNativeSharePresence(tabId: string, guests: NativeSharePresenceEntry[]) {
      set((s) => {
        const isGuest = s.state?.guestSession != null;
        const hasParticipant = guests.some((g) => g.role === "participant");
        const nextChatMode =
          !isGuest && !hasParticipant && s.composerChatMode[tabId] === "people"
            ? { ...s.composerChatMode, [tabId]: "agent" as const }
            : s.composerChatMode;
        return {
          nativeSharePresence: { ...s.nativeSharePresence, [tabId]: guests },
          composerChatMode: nextChatMode,
        };
      });
    },

    canvasDraftTargetByTab: {},
    setComposerChatMode(tabId: string, mode: "agent" | "people") {
      set((s) => ({ composerChatMode: { ...s.composerChatMode, [tabId]: mode } }));
    },

    async sendNativeShareChat(tabId: string, text: string): Promise<boolean> {
      try {
        const msg = await backend.nativeShareSendChat(tabId, text);
        get().appendNativeShareChat(tabId, msg);
        return true;
      } catch (err) {
        get().reportError(err);
        return false;
      }
    },

    replaceNativeShareQueueOwners(tabId: string, owners: NativeShareQueueOwners) {
      set((s) => ({
        nativeShareQueueOwners: { ...s.nativeShareQueueOwners, [tabId]: owners },
      }));
    },

    appendNativeShareChat(tabId: string, msg: NativeShareChatMessage) {
      set((s) => {
        const tab = s.rpc[tabId];
        if (!tab) return s;
        if (tab.items.some((item) => item.kind === "human-chat" && item.id === msg.id)) {
          return s;
        }
        return {
          rpc: {
            ...s.rpc,
            [tabId]: {
              ...tab,
              items: [...tab.items, toHumanChatItem(msg)],
            },
          },
        };
      });
    },

    markNativeShareChatDelivered(tabId: string, messageIds: string[]) {
      if (messageIds.length === 0) return;
      const idSet = new Set(messageIds);
      set((s) => {
        const tab = s.rpc[tabId];
        if (!tab) return s;
        let changed = false;
        const items = tab.items.map((item) => {
          if (item.kind === "human-chat" && !item.deliveredToAgent && idSet.has(item.id)) {
            changed = true;
            return { ...item, deliveredToAgent: true };
          }
          return item;
        });
        if (!changed) return s;
        return {
          rpc: {
            ...s.rpc,
            [tabId]: { ...tab, items },
          },
        };
      });
    },

    bumpGuestDiffRevision(tabId: string) {
      get().invalidateReview(tabId);
      set((s) => ({
        guestDiffRevision: {
          ...s.guestDiffRevision,
          [tabId]: (s.guestDiffRevision[tabId] ?? 0) + 1,
        },
      }));
    },

    applyRestoredDrafts(tabId: string, drafts: NativeShareRestoredDrafts) {
      for (const entry of [...drafts.steering, ...drafts.followUp]) {
        const { text, documents, annotations } = splitQueuedWireText(entry.text);
        if (text !== "") get().queueComposerText(tabId, text);
        get().queueComposerAnnotations(tabId, annotations);
        for (const image of entry.images) {
          get().queueComposerAttachment(tabId, image, "");
        }
        for (const doc of documents) {
          get().queueComposerDocument(
            tabId,
            {
              type: "document",
              mimeType: mimeForDocumentPath(doc.path),
              name: doc.name,
              path: doc.path,
            },
            "",
          );
        }
      }
      if (drafts.imagesDropped || drafts.truncated) {
        set((s) => {
          const tab = s.rpc[tabId];
          if (!tab) return s;
          const notices = [];
          if (drafts.imagesDropped) {
            notices.push(
              noticeItem(
                "queued messages returned to the draft without their images — they exceeded the transport limit",
                "info",
              ),
            );
          }
          if (drafts.truncated) {
            notices.push(
              noticeItem(
                "queued messages were cleared — only the oldest fit the transport limit and returned to the draft",
                "info",
              ),
            );
          }
          return {
            rpc: {
              ...s.rpc,
              [tabId]: { ...tab, items: [...tab.items, ...notices] },
            },
          };
        });
      }
    },

    markGuestRevoked(reason: string) {
      for (const tabId of Object.keys(get().docsGrantsByTab)) get().clearSharedDocs(tabId, reason);
      get().clearTabSharedCanvasState();
      get().disconnectReviews(true);
      set({ guestRevokedReason: reason });
    },
  };
}
