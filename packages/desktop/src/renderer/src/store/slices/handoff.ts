// Continue on host (issue #1858): renderer-side handoff progress, dialog
// state, and the acting-app orchestration call. The heavy lifting lives in
// main's SessionHandoff; this slice tracks progress and opens a resumed
// target when the source was live and stopped for the move.
import type { SessionHandoffProgress } from "@omp-ui/core/session-handoff";
import { backend } from "../../backend";
import type { UiStore } from "../types";
import { findRecord } from "./view";
import { waitForSessionOwner, type GetState, type SetState } from "./shared";

export type HandoffSlice = Pick<
  UiStore,
  | "handoffDialog"
  | "openHandoffDialog"
  | "closeHandoffDialog"
  | "handoffProgress"
  | "applyHandoffProgress"
  | "continueOnHost"
>;

export function createHandoffSlice(set: SetState, get: GetState): HandoffSlice {
  /** In-flight moves by source tabId; membership is the single-flight guard. */
  const inFlight = new Set<string>();

  const setProgress = (tabId: string, progress: SessionHandoffProgress | null): void => {
    const handoffProgress = { ...get().handoffProgress };
    if (progress === null) delete handoffProgress[tabId];
    else handoffProgress[tabId] = progress;
    set({ handoffProgress });
  };

  return {
    handoffDialog: null,
    handoffProgress: {},

    openHandoffDialog(tabId) {
      set({ handoffDialog: { tabId } });
    },

    closeHandoffDialog() {
      set({ handoffDialog: null });
    },

    applyHandoffProgress(progress) {
      setProgress(progress.tabId, progress);
    },

    async continueOnHost(req) {
      const sourceTabId = req.sourceTabId;
      if (inFlight.has(sourceTabId)) return;
      inFlight.add(sourceTabId);
      setProgress(sourceTabId, { tabId: sourceTabId, phase: "stopping", percent: 0 });
      try {
        const outcome = await backend.continueOnHost(req);
        if (outcome.status !== "ok") {
          get().reportError(new Error(outcome.reason));
          return;
        }
        const record = findRecord(get().state, sourceTabId);
        const title = record?.title ?? record?.cachedTitle ?? "session";
        const suffix = outcome.stoppedSource
          ? " — resumed there"
          : " — it arrived stopped; open it from its project there";
        get().reportNotice(`Moved “${title}” to ${outcome.targetLabel}${suffix}`);
        for (const warning of outcome.warnings) get().reportNotice(warning);
        if (outcome.stoppedSource) {
          const owner = await waitForSessionOwner(get, outcome.targetTabId, outcome.targetInstanceId);
          if (owner === undefined) {
            get().reportNotice(
              `The moved session did not appear on ${outcome.targetLabel} — open it from its project there when ready.`,
            );
          } else {
            await get().openSession(outcome.targetTabId);
          }
        }
      } catch (err) {
        get().reportError(err);
      } finally {
        inFlight.delete(sourceTabId);
        setProgress(sourceTabId, null);
      }
    },
  };
}
