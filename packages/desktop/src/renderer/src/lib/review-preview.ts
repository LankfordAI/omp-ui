import { canEditReview } from "../store/slices/native-share-review";
import type { UiStore } from "../store/types";

/** The pane and the actual prompt admission must agree, even across a refresh. */
export function canPreviewReview(state: UiStore, tabId: string): boolean {
  const tab = state.rpc[tabId];
  return state.reviewComposerReady[tabId] === true && state.activeTabId === tabId &&
    tab !== undefined && state.exited[tabId] === undefined && tab.status !== "starting" &&
    !tab.commandAdmissionBlocked && tab.selectedSubagent == null &&
    (tab.planReview == null || tab.planDeferred === true) && tab.approvalPrompt == null &&
    !tab.extensionQueue.length && canEditReview(state, tabId);
}
