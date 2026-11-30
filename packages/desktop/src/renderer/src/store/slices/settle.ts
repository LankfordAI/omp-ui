// Settle (issue #980): the explicit "I'm done with this" action. It rides the
// tab-routed `session:settle` channel (#924's reap), so a remote session
// settles on its host, and keeps a renderer-local undo stack: undo exists only
// for settles made in this window during this run, one entry per action.
// Settle replaced Stop (#1005): a row mid-turn confirms before it is reaped.
import type { SessionSummary } from "@omp-ui/core/types";
import { backend } from "../../backend";
import { randomId } from "../../lib/random-id";
import { isSessionSettled } from "../../lib/sidebar-sessions";
import type { SettleUndoEntry, UiStore } from "../types";
import { bulkFailureNotice, failureMessage, type BulkFailure } from "./bulk-failures";
import { findRecord } from "./view";
import { dropTuiHandoff, type GetState, type SetState } from "./shared";

/** Undo entries kept; older settles fall off and can only be resumed by hand. */
export const SETTLE_UNDO_LIMIT = 20;

export type SettleSlice = Pick<
  UiStore,
  "settleUndo" | "settleToastId" | "settleSessions" | "undoSettle" | "dismissSettleToast" | "recordAutoSettle"
>;

/**
 * Whether a session can be settled now (issues #980, #1005, #1137, #1323).
 * Every live, unsettled dormant, or snoozed session can settle — a running
 * turn only adds a confirmation (see settleSessions).
 */
export function canSettle(s: SessionSummary): boolean {
  return s.live === "live" || !isSessionSettled(s) || s.snoozed === true;
}

/** A live session inside a turn: the host latch, or this renderer's own running turn. */
function interruptsTurn(s: SessionSummary, localTurn: boolean): boolean {
  return s.live === "live" && (s.turnRunning === true || localTurn);
}

export function createSettleSlice(set: SetState, get: GetState): SettleSlice {
  /** Tabs with a settle in flight: a second click must not queue a second reap. */
  const inFlight = new Set<string>();

  return {
    settleUndo: [],
    settleToastId: null,

    async settleSessions(tabIds, opts) {
      type SettleTarget = SettleUndoEntry["sessions"][number] & { isRoutine: boolean };
      const s0 = get();
      const targets: SettleTarget[] = [];
      const runningTitles: string[] = [];
      for (const tabId of tabIds) {
        const rec = findRecord(s0.state, tabId);
        if (rec === undefined || inFlight.has(tabId)) continue;
        if (!canSettle(rec)) continue;
        if (interruptsTurn(rec, s0.rpc[tabId]?.status === "running")) runningTitles.push(rec.title);
        targets.push({
          tabId,
          title: rec.title,
          wasLive: rec.live === "live",
          snoozed: rec.snoozed === true,
          snoozedUntilMs: rec.snoozed === true ? rec.snoozedUntilMs : null,
          isRoutine: rec.routine !== null,
        });
      }
      if (targets.length === 0) return;
      if (runningTitles.length > 0 && opts?.confirmed !== true && s0.state?.skipTerminateConfirmation !== true) {
        // Interrupting a turn is the old Stop's job: ask once for the whole action (#1005).
        s0.stageLifecycleConfirmation({ kind: "settle-running", tabIds: targets.map((x) => x.tabId), runningTitles });
        return;
      }
      for (const target of targets) inFlight.add(target.tabId);
      const settled: SettleTarget[] = [];
      // A bulk settle (#988) reports every failed row in one notice.
      const failures: BulkFailure[] = [];
      await Promise.all(
        targets.map(async (target) => {
          try {
            if (await backend.settleSession(target.tabId)) {
              settled.push(target);
              // A settled session holds no unread (#1037): its replies are
              // done with, and the row leaves every attention surface.
              get().clearUnread(target.tabId);
              // killShell detaches the drawer program first, so no shell:exit retires the handoff.
              set((s) => ({ tuiHandoff: dropTuiHandoff(s.tuiHandoff, target.tabId) }));
            } else {
              failures.push({
                tabId: target.tabId,
                title: target.title,
                message: "its process did not stop or was replaced",
                alone: `${target.title} did not settle: its process did not stop or was replaced`,
              });
            }
          } catch (err) {
            failures.push({ tabId: target.tabId, title: target.title, message: failureMessage(err) });
          } finally {
            inFlight.delete(target.tabId);
          }
        }),
      );
      const notice = bulkFailureNotice(failures, targets.map((target) => target.tabId));
      if (notice !== null) get().reportError(notice);
      if (settled.length === 0) return;
      // Request order, not completion order: the toast names the first one.
      settled.sort((a, b) => targets.indexOf(a) - targets.indexOf(b));
      // Routine runs never join renderer Mod+Z Settle undo (ADR-0100 §7, #1449).
      const undoable: SettleUndoEntry["sessions"] = settled
        .filter((t) => !t.isRoutine)
        .map(({ isRoutine: _isRoutine, ...item }) => item);
      if (undoable.length === 0) return;
      const entry: SettleUndoEntry = { id: randomId(), sessions: undoable };
      set((s) => ({
        settleUndo: [...s.settleUndo, entry].slice(-SETTLE_UNDO_LIMIT),
        settleToastId: entry.id,
      }));
    },

    undoSettle() {
      const entry = get().settleUndo.at(-1);
      if (entry === undefined) return false;
      set((s) => ({
        settleUndo: s.settleUndo.slice(0, -1),
        settleToastId: s.settleToastId === entry.id ? null : s.settleToastId,
      }));
      void (async () => {
        for (const target of entry.sessions) {
          const s = get();
          const rec = findRecord(s.state, target.tabId);
          // Deleted since, or already resumed by hand: nothing to restore.
          if (rec === undefined || rec.live === "live") continue;
          if (target.snoozed && rec.snoozed !== true) {
            await s.setSessionSnoozed(target.tabId, true, target.snoozedUntilMs);
            // A snoozed row is parked dormant (#1323): restoring the snooze
            // already clears settledAtMs on the host, so skip spawning a
            // process that would immediately park again.
            continue;
          }
          if (!target.wasLive) {
            if (rec.settledAtMs !== null) {
              try {
                await backend.unsettleSession(target.tabId);
              } catch (err) {
                get().reportError(err);
              }
            }
            continue;
          }
          // The normal resume path: a mounted (hidden) tab relaunches in
          // place; an unmounted one spawns its tab through openSession.
          if (s.tabs.some((tab) => tab.tabId === target.tabId)) await s.resumeDead(target.tabId, { forkCheck: false });
          else await s.openSession(target.tabId, { forkCheck: false });
        }
      })();
      return true;
    },

    dismissSettleToast() {
      set({ settleToastId: null });
    },

    recordAutoSettle(sessions) {
      // A merged pull request settled these on their host (issue #985). The
      // event reaches every renderer of the owning host and every joiner; each
      // keeps its own undo entry, and Undo resumes through the normal path.
      if (sessions.length === 0) return;
      // Invariant (#1037): a dead session holds no unread — the host reaped
      // these rows, so any mark this renderer held for them is stale.
      for (const s of sessions) get().clearUnread(s.tabId);
      const entry: SettleUndoEntry = {
        id: randomId(),
        cause: "merged",
        sessions: sessions.map((s) => ({ ...s })),
      };
      set((s) => ({
        settleUndo: [...s.settleUndo, entry].slice(-SETTLE_UNDO_LIMIT),
        settleToastId: entry.id,
      }));
    },
  };
}
