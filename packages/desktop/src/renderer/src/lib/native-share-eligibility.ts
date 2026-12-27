import type { UiStore } from "../store/types";

export type NativeShareEligibility =
  | { kind: "ready" }
  | { kind: "flag-off" }
  | { kind: "remote-off" }
  | { kind: "ineligible" };

/**
 * Single renderer gate for the experimental native Share live surface.
 * Mirrors NativeShareManager's eligibility checks; the manager enforces them
 * again before creating or redeeming a share.
 */
export function nativeShareEligibility(s: UiStore, tabId: string): NativeShareEligibility {
  if (s.state?.nativeSharingEnabled !== true) return { kind: "flag-off" };
  const tab = s.tabs.find((t) => t.tabId === tabId);
  if (!tab || tab.mode !== "rpc-ui" || tab.instanceId !== null) return { kind: "ineligible" };
  const record = s.state.projects.flatMap((g) => g.sessions).find((row) => row.tabId === tabId);
  if (
    !record ||
    record.private ||
    record.chat ||
    record.movedTo != null ||
    record.settledAtMs != null ||
    record.live !== "live"
  ) {
    return { kind: "ineligible" };
  }
  if (s.remote.status !== "listening") return { kind: "remote-off" };
  return { kind: "ready" };
}

export function nativeShareUnavailableReason(reason: NativeShareEligibility): string | null {
  if (reason.kind === "remote-off") {
    return "Enable Remote access in Settings to share this native session with coworkers in a browser.";
  }
  if (reason.kind === "ineligible") {
    return "Live sharing needs a local, live, non-private, non-chat native session.";
  }
  return null;
}
