import type {
  NativeShareCreateOptions,
  NativeShareCreateResult,
  NativeSharePresenceEntry,
  NativeShareRole,
  NativeShareTabSummary,
} from "@omp-ui/core/native-share";
import type { UiStore } from "../types";
import type { GetState, SetState } from "./shared";
import { backend } from "../../backend";

export type NativeShareSlice = Pick<
  UiStore,
  | "nativeShares"
  | "nativeSharePresence"
  | "nativeShareDialogTab"
  | "guestRevokedReason"
  | "openNativeShareDialog"
  | "closeNativeShareDialog"
  | "createNativeShare"
  | "revokeNativeShareLink"
  | "setNativeShareGuestRole"
  | "stopNativeShare"
  | "kickNativeShareGuest"
  | "replaceNativeShares"
  | "replaceNativeSharePresence"
  | "markGuestRevoked"
>;

export function createNativeShareSlice(set: SetState, get: GetState): NativeShareSlice {
  return {
    nativeShares: [],
    nativeSharePresence: {},
    nativeShareDialogTab: null,
    guestRevokedReason: null,

    openNativeShareDialog(tabId) {
      set({ nativeShareDialogTab: tabId });
    },

    closeNativeShareDialog() {
      set({ nativeShareDialogTab: null });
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
    },

    replaceNativeSharePresence(tabId: string, guests: NativeSharePresenceEntry[]) {
      set((s) => ({ nativeSharePresence: { ...s.nativeSharePresence, [tabId]: guests } }));
    },

    markGuestRevoked(reason: string) {
      set({ guestRevokedReason: reason });
    },
  };
}
