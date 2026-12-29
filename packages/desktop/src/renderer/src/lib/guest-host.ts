import type { BackendState } from "@omp-ui/core/types";

/** The host a guest's session runs on, or null when this client is not a guest. */
export function guestHostLabel(state: BackendState | null, tabId: string): string | null {
  if (state?.guestSession == null) return null;
  const guest = state.guestSession;
  if (guest.scopeKind === "member" && guest.memberAccess) {
    // memberAccess.projects is aligned 1:1 with state.projects.
    const index = state.projects.findIndex((group) => group.sessions.some((s) => s.tabId === tabId));
    return guest.memberAccess.projects[index]?.hostLabel ?? guest.hostLabel;
  }
  return guest.projectHostLabel ?? guest.hostLabel;
}
