import type { NativeSharePresenceEntry, NativeShareSummary } from "@omp-ui/core/native-share";
import type { UiStore } from "../types";
import type { GetState, SetState } from "./shared";
import { backend } from "../../backend";

export type NativeShareSlice = Pick<
  UiStore,
  | "nativeShares"
  | "nativeSharePresence"
  | "nativeShareDialogTab"
  | "openNativeShareDialog"
  | "closeNativeShareDialog"
  | "createNativeShare"
  | "stopNativeShare"
  | "kickNativeShareGuest"
  | "replaceNativeShares"
  | "replaceNativeSharePresence"
>;

export function createNativeShareSlice(set: SetState, get: GetState): NativeShareSlice {
  return {
    nativeShares: [],
    nativeSharePresence: {},
    nativeShareDialogTab: null,

    openNativeShareDialog(tabId) {
      set({ nativeShareDialogTab: tabId });
    },

    closeNativeShareDialog() {
      set({ nativeShareDialogTab: null });
    },

    async createNativeShare(tabId, role, ttlMs) {
      try {
        const share = await backend.nativeShareCreate(tabId, role, ttlMs);
        set((s) => ({
          nativeShares: [...s.nativeShares.filter((x) => x.tabId !== tabId), share],
        }));
        return share;
      } catch (err) {
        get().reportError(err);
        return null;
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

    replaceNativeShares(shares: NativeShareSummary[]) {
      set({ nativeShares: shares });
    },

    replaceNativeSharePresence(tabId: string, guests: NativeSharePresenceEntry[]) {
      set((s) => ({ nativeSharePresence: { ...s.nativeSharePresence, [tabId]: guests } }));
    },
  };
}
