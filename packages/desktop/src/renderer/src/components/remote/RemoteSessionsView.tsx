import { useMemo, useState } from "react";
import type { SessionSummary } from "@omp-ui/core/types";
import { backgroundWorkInFlight } from "../../lib/async-jobs";
import { cn } from "../../lib/cn";
import { relativeTime } from "../../lib/format";
import { buildSidebarLists, isSessionSettled, type SidebarEntry } from "../../lib/sidebar-sessions";
import { EMPTY_SIDEBAR_FILTERS, LOCAL_MACHINE_ID, type SidebarView } from "../../lib/sidebar-view";
import { canSettle, deriveSidebarSessionState, useStore } from "../../store";
import { SESSION_FACE } from "../SessionRow";
import { Button, IconPlus, IconSearch, Sheet } from "../ui";
import { TONE_DOT } from "../ui/tone";

const DEFAULT_SESSIONS_VIEW: SidebarView = {
  query: "",
  sort: "activity",
  groupBy: "none",
  filters: EMPTY_SIDEBAR_FILTERS,
};

function matchesHost(instanceId: string | null, filter: string | null): boolean {
  if (filter === null) return true;
  if (filter === LOCAL_MACHINE_ID) return instanceId === null;
  return instanceId === filter;
}

export function RemoteSessionsView({
  onOpenSession,
}: {
  onOpenSession?: (tabId: string) => void;
}) {
  const state = useStore((s) => s.state);
  const rpc = useStore((s) => s.rpc);
  const activeTabId = useStore((s) => s.activeTabId);
  const hostFilter = useStore((s) => s.remoteHostFilter);
  const openSession = useStore((s) => s.openSession);
  const openProjectQuickOpen = useStore((s) => s.openProjectQuickOpen);
  const setSessionPinned = useStore((s) => s.setSessionPinned);
  const setSessionSnoozed = useStore((s) => s.setSessionSnoozed);
  const settleSessions = useStore((s) => s.settleSessions);
  const deleteSession = useStore((s) => s.deleteSession);

  const [query, setQuery] = useState("");
  const [actionSession, setActionSession] = useState<SessionSummary | null>(null);

  const backgroundWorkTabIds = useMemo(() => {
    const ids = new Set<string>();
    for (const [tabId, r] of Object.entries(rpc)) {
      if (backgroundWorkInFlight(r.asyncJobs)) ids.add(tabId);
    }
    return ids;
  }, [rpc]);

  const derive = useMemo(
    () => (s: SessionSummary) => deriveSidebarSessionState(s, rpc[s.tabId]),
    [rpc],
  );

  const sections = useMemo(() => {
    if (!state) return [];
    const lists = buildSidebarLists(state, DEFAULT_SESSIONS_VIEW, { backgroundWorkTabIds });
    const q = query.trim().toLowerCase();
    const filterEntry = (e: SidebarEntry) => {
      if (!matchesHost(e.instanceId, hostFilter)) return false;
      if (!q) return true;
      const hay = `${e.session.title ?? ""} ${e.project?.name ?? ""} ${e.nickname ?? ""}`.toLowerCase();
      return hay.includes(q);
    };

    const pinned = lists.pinned.filter(filterEntry);
    const active = [
      ...lists.working.flatMap((g) => g.entries),
      ...lists.active.flatMap((g) => g.entries),
    ].filter(filterEntry);
    const snoozed = lists.snoozed.filter(filterEntry);
    const settled = lists.settled.flatMap((g) => g.entries).filter(filterEntry);

    const out: { key: string; label: string; entries: SidebarEntry[] }[] = [];
    if (pinned.length > 0) out.push({ key: "pinned", label: "Pinned", entries: pinned });
    if (active.length > 0) out.push({ key: "active", label: "Active", entries: active });
    if (snoozed.length > 0) out.push({ key: "snoozed", label: "Snoozed", entries: snoozed });
    if (settled.length > 0) out.push({ key: "settled", label: "Settled", entries: settled });
    return out;
  }, [state, backgroundWorkTabIds, hostFilter, query]);

  const handleOpen = (tabId: string) => {
    void openSession(tabId);
    onOpenSession?.(tabId);
  };

  return (
    <div data-testid="remote-sessions-view" className="flex flex-1 flex-col overflow-hidden">
      <div className="flex items-center gap-2 border-b border-line p-2.5">
        <div className="relative flex-1">
          <IconSearch className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-ink-dim" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search sessions..."
            aria-label="Search sessions"
            className="min-h-11 w-full rounded-lg border border-line bg-raised pr-3 pl-9 text-sm text-ink placeholder:text-ink-dim focus:border-signal focus:outline-none"
          />
        </div>
        <Button
          variant="solid"
          className="min-h-11 shrink-0 gap-1.5 px-3"
          onClick={() => openProjectQuickOpen()}
        >
          <IconPlus className="h-4 w-4" />
          <span>New</span>
        </Button>
      </div>

      <div className="flex-1 space-y-3 overflow-y-auto p-3">
        {sections.length === 0 ? (
          <p className="py-8 text-center text-sm text-ink-dim">No matching sessions.</p>
        ) : (
          sections.map((section) => (
            <section key={section.key} className="space-y-1">
              <h2 className="chrome-label px-1 text-ink-dim">
                {section.label} ({section.entries.length})
              </h2>
              <div className="space-y-1">
                {section.entries.map((entry) => {
                  const { session } = entry;
                  const st = derive(session);
                  const face = SESSION_FACE[st];
                  const isActive = session.tabId === activeTabId;
                  return (
                    <div
                      key={`${entry.instanceId ?? LOCAL_MACHINE_ID}:${session.tabId}`}
                      className={cn(
                        "flex items-center gap-1 rounded-lg border transition-colors",
                        isActive
                          ? "border-signal-dim bg-signal-wash"
                          : "border-line/60 bg-raised/40 hover:bg-hover",
                      )}
                    >
                      <button
                        type="button"
                        onClick={() => handleOpen(session.tabId)}
                        className="flex min-h-11 min-w-0 flex-1 flex-col justify-center px-3 py-2 text-left"
                      >
                        <div className="flex items-center gap-1.5">
                          {face && (
                            <span
                              className={cn(
                                "h-2 w-2 shrink-0 rounded-full",
                                TONE_DOT[face.tone],
                                face.pulse && "animate-pulse",
                              )}
                            />
                          )}
                          <span className="truncate text-sm font-medium text-ink">
                            {session.title || entry.project?.name || "Session"}
                          </span>
                        </div>
                        <div className="mt-0.5 flex items-center gap-2 text-xs text-ink-dim">
                          {entry.project?.name && (
                            <span className="truncate">{entry.project.name}</span>
                          )}
                          <span className="shrink-0">
                            {relativeTime(session.cachedModified ?? session.launchedAt)}
                          </span>
                        </div>
                      </button>
                      <button
                        type="button"
                        aria-label={`Actions for ${session.title || "session"}`}
                        onClick={() => setActionSession(session)}
                        className="flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-r-lg text-ink-dim hover:bg-hover hover:text-ink"
                      >
                        ⋯
                      </button>
                    </div>
                  );
                })}
              </div>
            </section>
          ))
        )}
      </div>

      {actionSession && (
        <Sheet
          open
          onClose={() => setActionSession(null)}
          label={actionSession.title || "Session actions"}
          placement="bottom"
        >
          <div className="flex flex-col gap-2 p-3">
            <Button
              variant="ghost"
              className="min-h-11 justify-start"
              onClick={() => {
                void setSessionPinned(actionSession.tabId, actionSession.pinnedAtMs == null);
                setActionSession(null);
              }}
            >
              {actionSession.pinnedAtMs != null ? "Unpin session" : "Pin session"}
            </Button>
            <Button
              variant="ghost"
              className="min-h-11 justify-start"
              onClick={() => {
                const isSnoozed = actionSession.snoozed === true;
                void setSessionSnoozed(
                  actionSession.tabId,
                  !isSnoozed,
                  isSnoozed ? null : Date.now() + 60 * 60_000,
                );
                setActionSession(null);
              }}
            >
              {actionSession.snoozed ? "Unsnooze" : "Snooze 1 hour"}
            </Button>
            {canSettle(actionSession) && !isSessionSettled(actionSession) && (
              <Button
                variant="ghost"
                className="min-h-11 justify-start"
                onClick={() => {
                  void settleSessions([actionSession.tabId]);
                  setActionSession(null);
                }}
              >
                Settle session
              </Button>
            )}
            <Button
              variant="ghost"
              className="min-h-11 justify-start text-rose"
              onClick={() => {
                void deleteSession(actionSession.tabId);
                setActionSession(null);
              }}
            >
              Delete session
            </Button>
          </div>
        </Sheet>
      )}
    </div>
  );
}
