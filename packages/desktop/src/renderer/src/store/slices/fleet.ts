// Fleet view domain (issue #899, ADR-0061): the Fleet surface's view state
// and the in-memory requests behind unknown
// outcomes. Placement, spawning, and the pending list belong to main's
// SessionScheduler / FleetHostManager; this slice only reads machines and forwards requests. The
// machine read is polled by the open view, so its failure lands in the view
// (an error notice every five seconds would bury the app) while every user
// action reports through reportError.
import { backend, displayMessage } from "../../backend";
import type { FleetSlice } from "../types";
import type { GetState, SetState } from "./shared";
import { bumpNavigationGeneration } from "./view";

export function createFleetSlice(set: SetState, get: GetState): FleetSlice {
  /** Single-flight guard for the machine read: a slow round never stacks under the poll. */
  let reading = false;

  const refreshFleet: FleetSlice["refreshFleet"] = async () => {
    if (get().fleet === null || reading) return;
    reading = true;
    set((s) => (s.fleet === null ? s : { fleet: { ...s.fleet, loading: true } }));
    try {
      const [machines, audit, updateAll] = await Promise.all([
        backend.fleetMachines(),
        backend.fleetAudit(),
        backend.fleetUpdateAllStatus(),
      ]);
      set((s) => (s.fleet === null ? s : { fleet: { machines, audit, updateAll, loading: false, error: null } }));
    } catch (err) {
      const error = displayMessage(err);
      set((s) => (s.fleet === null ? s : { fleet: { ...s.fleet, loading: false, error } }));
    } finally {
      reading = false;
    }
  };

  const openFleet: FleetSlice["openFleet"] = () => {
    bumpNavigationGeneration();
    const s = get();
    set({ artifacts: null });
    // closeLab, not a bare `lab: null`: it also stops the Lab's refresh timer.
    if (s.lab !== null) s.closeLab();
    if (s.fleet === null) {
      set({ fleet: { machines: null, audit: null, updateAll: null, loading: false, error: null }, artifacts: null, stats: null, fleetTerminal: null, routinesOpen: false, customizationsOpen: false });
    } else if (s.fleetTerminal !== null) {
      set({ fleetTerminal: null });
    }
    void refreshFleet();
  };

  /** Shows one open fleet terminal in the main pane, in place of the tabs and the Fleet view (issue #991). */
  const showFleetTerminal: FleetSlice["showFleetTerminal"] = (terminalId) => {
    bumpNavigationGeneration();
    const s = get();
    if (s.lab !== null) s.closeLab();
    set({ fleetTerminal: terminalId, fleet: null, stats: null, artifacts: null, routinesOpen: false, customizationsOpen: false });
  };

  const dispatchFleet: FleetSlice["dispatchFleet"] = async (req) => {
    try {
      const result = await backend.fleetDispatch(req);
      const unknown = result.outcomes.filter((o) => o.status === "unknown");
      if (unknown.length > 0) {
        const fleetLastRequests = { ...get().fleetLastRequests };
        for (const o of unknown) {
          fleetLastRequests[o.dispatchId] = { req, pick: { machineKey: o.machineKey, projectCwd: o.projectCwd } };
        }
        set({ fleetLastRequests });
      }
      return result;
    } catch (err) {
      get().reportError(err);
      return null;
    }
  };

  const forgetRequest = (dispatchId: string): void => {
    if (!(dispatchId in get().fleetLastRequests)) return;
    const fleetLastRequests = { ...get().fleetLastRequests };
    delete fleetLastRequests[dispatchId];
    set({ fleetLastRequests });
  };

  return {
    fleet: null,
    fleetLastRequests: {},
    openFleet,
    closeFleet: () => { bumpNavigationGeneration(); set({ fleet: null }); },
    refreshFleet,
    dispatchFleet,
    fleetTerminal: null,
    showFleetTerminal,

    async openFleetTerminal(machineKey, cols, rows) {
      try {
        const outcome = await backend.fleetTerminalStart(machineKey, cols, rows);
        if (outcome.status === "refused") {
          get().reportError(new Error(outcome.reason));
          return;
        }
        showFleetTerminal(outcome.terminal.terminalId);
      } catch (err) {
        get().reportError(err);
      }
    },

    // Closing ends the member's shell; the Fleet view takes the pane back.
    async closeFleetTerminal(terminalId) {
      if (get().fleetTerminal === terminalId) openFleet();
      try {
        await backend.fleetTerminalClose(terminalId);
      } catch (err) {
        get().reportError(err);
      }
    },

    async setFleetPlacement(machineKey, pref) {
      try {
        await backend.setFleetPlacement(machineKey, pref);
      } catch (err) {
        get().reportError(err);
      }
      // The machine list carries each preference: re-read so the capsule settles.
      void refreshFleet();
    },

    async setFleetAgentDispatch(on) {
      try {
        await backend.setFleetAgentDispatch(on);
      } catch (err) {
        get().reportError(err);
      }
    },

    async setFleetAgentHostTools(on) {
      try {
        await backend.setFleetAgentHostTools(on);
      } catch (err) {
        get().reportError(err);
      }
    },

    async setFleetExecEnabled(on) {
      try {
        await backend.setFleetExecEnabled(on);
      } catch (err) {
        get().reportError(err);
      }
    },

    async setFleetExecCeiling(rung) {
      try {
        await backend.setFleetExecCeiling(rung);
      } catch (err) {
        get().reportError(err);
      }
    },

    async setFleetProjectRoots(roots) {
      try {
        await backend.setFleetProjectRoots(roots);
      } catch (err) {
        get().reportError(err);
      }
    },

    async setFleetMachineTags(tags) {
      try {
        await backend.setFleetMachineTags(tags);
      } catch (err) {
        get().reportError(err);
      }
    },

    async setFleetGrant(dispatcherId, rung) {
      try {
        await backend.fleetGrantSet(dispatcherId, rung);
      } catch (err) {
        get().reportError(err);
      }
      // The rung rides the machine list: re-read so the chip settles.
      void refreshFleet();
    },

    // The ceremony's outcome renders in the dialog, so it returns instead of
    // raising: a wrong secret is an explanation, not an error notice. On a
    // grant the machine list carries the new rung, so re-read it (issue #1398)
    // and let callers re-read their own loads.
    async requestFleetGrant(machineKey, rung, secret) {
      try {
        const outcome = await backend.fleetGrantRequest(machineKey, rung, secret);
        if (outcome.ok) void refreshFleet();
        return outcome;
      } catch (err) {
        return { ok: false, reason: displayMessage(err) };
      }
    },

    async retryFleetDispatch(pending) {
      const entry = get().fleetLastRequests[pending.dispatchId];
      if (entry === undefined) return;
      const result = await dispatchFleet({
        ...entry.req,
        targets: { kind: "explicit", picks: [entry.pick] },
        retryOf: { dispatchId: pending.dispatchId, batchId: pending.batchId },
      });
      const outcome = result?.outcomes[0];
      if (outcome === undefined) return;
      if (outcome.status === "started") forgetRequest(pending.dispatchId);
      else if (outcome.status === "failed") get().reportError(new Error(outcome.message));
    },

    async dismissFleetDispatch(dispatchId) {
      try {
        await backend.fleetDismissPending(dispatchId);
        forgetRequest(dispatchId);
      } catch (err) {
        get().reportError(err);
      }
    },

    async createFleetPairingInvite(rung, ttlMs) {
      try {
        return await backend.fleetPeerCreateInvite(rung, ttlMs ?? null);
      } catch (err) {
        get().reportError(err);
        return null;
      }
    },

    async setFleetPeerRung(peerId, rung) {
      try {
        await backend.fleetPeerSetRung(peerId, rung);
      } catch (err) {
        get().reportError(err);
      }
      void refreshFleet();
    },

    async revokeFleetPeer(peerId) {
      try {
        await backend.fleetPeerRevoke(peerId);
      } catch (err) {
        get().reportError(err);
      }
      void refreshFleet();
    },

    async acceptFleetReturnInvite(inviteId) {
      try {
        await backend.fleetAcceptReturnInvite(inviteId);
      } catch (err) {
        get().reportError(err);
      }
    },

    async dismissFleetReturnInvite(inviteId) {
      try {
        await backend.fleetDismissReturnInvite(inviteId);
      } catch (err) {
        get().reportError(err);
      }
    },

    async pullFleetBranch(tabId, localBranchName, opts) {
      try {
        const result = await backend.fleetPullBranch(tabId, localBranchName ?? null, opts);
        if (!result.ok) {
          get().reportError(new Error(result.reason));
          return result;
        }
        const summary = result.warning
          ? `Pulled ${result.localBranch} (${result.warning})`
          : `Pulled ${result.localBranch}`;
        if (get().rpc[tabId] !== undefined) {
          get().appendNotice(tabId, summary, result.warning ? "warn" : "info");
        } else {
          get().reportNotice(summary);
        }
        return result;
      } catch (err) {
        get().reportError(err);
        return null;
      }
    },

    async keepBatchWinner(winnerTabId, siblings) {
      const skippedOffline = siblings.filter((s) => !s.online);
      if (skippedOffline.length > 0) {
        const machines = [...new Set(skippedOffline.map((s) => s.nickname ?? "This computer"))];
        const count = skippedOffline.length;
        const sessionWord = count === 1 ? "session" : "sessions";
        get().reportNotice(
          `Skipped ${count} unreachable ${sessionWord} on ${machines.join(", ")} (offline).`,
        );
      }
      const reachableLiveIds = siblings.filter((s) => s.online && s.live).map((s) => s.tabId);
      if (reachableLiveIds.length > 0) {
        await get().settleSessions(reachableLiveIds);
      }
      await get().openSession(winnerTabId);
    },
  };
}
