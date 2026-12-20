/**
 * Session row context-menu eligibility (issues #888, #895, #980, #981, #1323,
 * #1858): shared by the sidebar row and AttentionStack reminder card so both
 * offer exactly the same actions.
 */
import type { BackendState } from "@omp-ui/core/types";
import { canSettle } from "../store/slices/settle";
import type { SidebarEntry } from "./sidebar-sessions";
import { isSessionSettled } from "./sidebar-sessions";
import { supportsSessionMigrate } from "./session-migrate";

export interface SessionRowMenuFlags {
  migrate: boolean;
  continueOnHost: boolean;
  ask: boolean;
  snooze: boolean;
  canSnooze: boolean;
  snoozed: boolean;
  pin: boolean;
  pinned: boolean;
  settle: boolean;
  openMoved: boolean;
}

/** True when another host can receive this row: local source needs a joined remote; remote source is true. */
export function hasOtherHostFor(state: BackendState | null, instanceId: string | null): boolean {
  if (instanceId !== null) return true;
  return state?.remoteInstances.some((instance) => instance.status === "joined") ?? false;
}

export function sessionRowMenuFlags(
  entry: SidebarEntry,
  ompInstalledVersion: string | null,
  hasOtherHost: boolean,
): SessionRowMenuFlags {
  const s = entry.session;
  const openMoved = s.movedTo != null;
  if (openMoved) {
    return {
      migrate: false,
      continueOnHost: false,
      ask: false,
      snooze: false,
      canSnooze: false,
      snoozed: false,
      pin: false,
      pinned: false,
      settle: false,
      openMoved: true,
    };
  }
  const chat = entry.project === null;
  const migrate =
    !chat &&
    s.sessionId != null &&
    s.live !== "live" &&
    (entry.instanceId !== null || supportsSessionMigrate(ompInstalledVersion));
  const liveReady =
    s.live !== "live" ||
    (s.mode === "rpc-ui" &&
      s.turnRunning !== true &&
      s.awaitingHumanAnswer !== true &&
      s.pendingPlan == null &&
      s.streamStalled !== true);
  const continueOnHost =
    entry.reachable &&
    !chat &&
    s.sessionId != null &&
    s.live !== "missing" &&
    hasOtherHost &&
    liveReady &&
    (entry.instanceId !== null || supportsSessionMigrate(ompInstalledVersion));
  const ask = entry.instanceId === null && s.sessionId != null && s.live !== "missing";
  const snoozed = s.snoozed === true;
  const canSnooze = s.live !== "archived" && s.live !== "missing";
  const snooze = snoozed || canSnooze;
  const pinned = typeof s.pinnedAtMs === "number";
  const pin = pinned || !isSessionSettled(s);
  const settle = canSettle(s);
  return {
    migrate,
    continueOnHost,
    ask,
    snooze,
    canSnooze,
    snoozed,
    pin,
    pinned,
    settle,
    openMoved: false,
  };
}
