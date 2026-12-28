import type { UiStore } from "../store/types";

export type NativeShareEligibility =
  | { kind: "ready" }
  | { kind: "flag-off" }
  | { kind: "remote-off" }
  | { kind: "ineligible" };

/**
 * Single renderer gate for the experimental native Multiplayer surface.
 * Mirrors NativeShareManager's eligibility checks; the manager enforces them
 * again before creating or redeeming a share.
 */
export function nativeShareEligibility(s: UiStore, tabId: string): NativeShareEligibility {
  if (s.state?.nativeSharingEnabled !== true) return { kind: "flag-off" };
  const tab = s.tabs.find((t) => t.tabId === tabId);
  if (!tab || tab.mode !== "rpc-ui") return { kind: "ineligible" };
  let record = s.state.projects.flatMap((g) => g.sessions).find((row) => row.tabId === tabId);
  if (tab.instanceId !== null) {
    const inst = s.state.remoteInstances.find((r) => r.id === tab.instanceId);
    if (!inst || inst.status !== "joined") return { kind: "ineligible" };
    record = inst.projects.flatMap((g) => g.sessions).find((row) => row.tabId === tabId);
  }
  if (
    !record ||
    record.mode !== "rpc-ui" ||
    record.private ||
    record.chat ||
    record.movedTo != null ||
    record.settledAtMs != null ||
    (record.live !== "live" && record.live !== "dormant")
  ) {
    return { kind: "ineligible" };
  }
  if (s.remote.status !== "listening" && s.managedShare.status !== "reachable") {
    return { kind: "remote-off" };
  }
  return { kind: "ready" };
}

export function nativeShareUnavailableReason(reason: NativeShareEligibility): string | null {
  if (reason.kind === "remote-off") {
    return "Enable Managed HTTPS or Remote access in Settings to share this native session with coworkers in a browser.";
  }
  if (reason.kind === "ineligible") {
    return "Multiplayer needs a non-private, non-chat native session on this computer or a joined Fleet host.";
  }
  return null;
}
