import { useEffect, useRef, type ReactNode } from "react";
import { LOCAL_MACHINE_ID } from "../../lib/sidebar-view";
import { useAndroidBack } from "../../lib/android-back";
import { cn } from "../../lib/cn";
import { resolveDockedSidebarWidth, SIDEBAR_DEFAULT_WIDTH } from "../../lib/panel-layout";
import { useBookSplitX, useRemoteDocked, useViewportWidth } from "../../lib/responsive";
import { findInstance, findRecord, useStore, type RemoteTab } from "../../store";
import { RemoteHostsView } from "./RemoteHostsView";
import { RemoteSessionsView } from "./RemoteSessionsView";
import { RemoteTerminalPlaceholder } from "./RemoteTerminalPlaceholder";
import { RemoteTriageView } from "./RemoteTriageView";

const TABS: readonly { id: RemoteTab; label: string; railLabel: string }[] = [
  { id: "triage", label: "Triage", railLabel: "Triage" },
  { id: "sessions", label: "Sessions", railLabel: "All" },
  { id: "hosts", label: "Hosts", railLabel: "Hosts" },
];

export function RemoteShell({
  sessionStack,
  routinesOverlay,
  agentsOverlay,
}: {
  sessionStack: ReactNode;
  routinesOverlay: ReactNode;
  agentsOverlay: ReactNode;
}) {
  const docked = useRemoteDocked();
  const bookSplitX = useBookSplitX();
  const viewportWidth = useViewportWidth();

  const remoteTab = useStore((s) => s.remoteTab);
  const setRemoteTab = useStore((s) => s.setRemoteTab);
  const remoteChatOpen = useStore((s) => s.remoteChatOpen);
  const setRemoteChatOpen = useStore((s) => s.setRemoteChatOpen);
  const remoteFocusMode = useStore((s) => s.remoteFocusMode);
  const toggleRemoteFocusMode = useStore((s) => s.toggleRemoteFocusMode);

  const remoteHostFilter = useStore((s) => s.remoteHostFilter);
  const setRemoteHostFilter = useStore((s) => s.setRemoteHostFilter);
  const activeTabId = useStore((s) => s.activeTabId);
  const tabs = useStore((s) => s.tabs);
  const state = useStore((s) => s.state);

  useEffect(() => {
    if (remoteHostFilter === null || state === null) return;
    const instances = state.remoteInstances;
    if (instances.length === 0) {
      setRemoteHostFilter(null);
      return;
    }
    if (remoteHostFilter !== LOCAL_MACHINE_ID && !instances.some((inst) => inst.id === remoteHostFilter)) {
      setRemoteHostFilter(null);
    }
  }, [remoteHostFilter, state, setRemoteHostFilter]);
  const routinesOpen = useStore((s) => s.routinesOpen);
  const closeRoutines = useStore((s) => s.closeRoutines);
  const agentsView = useStore((s) => s.agentsView);
  const closeAgents = useStore((s) => s.closeAgents);

  const shellRef = useRef<HTMLDivElement>(null);
  const overlayOpen = routinesOpen || agentsView !== null;

  // Android Back stack order:
  // 1. Overlays (Agents / Routines)
  // 2. Cover transcript (remoteChatOpen -> false)
  // 3. Non-Triage Cover tab -> "triage"
  useAndroidBack({
    open: overlayOpen,
    refs: shellRef,
    onBack: () => {
      if (agentsView !== null) closeAgents();
      else if (routinesOpen) closeRoutines();
    },
  });

  useAndroidBack({
    open: !docked && remoteChatOpen && !overlayOpen,
    refs: shellRef,
    onBack: () => setRemoteChatOpen(false),
  });

  useAndroidBack({
    open: !docked && !remoteChatOpen && !overlayOpen && remoteTab !== "triage",
    refs: shellRef,
    onBack: () => setRemoteTab("triage"),
  });

  const activeTab = tabs.find((t) => t.tabId === activeTabId && !t.hidden) ?? null;
  const activeRecord = activeTab ? findRecord(state, activeTab.tabId) : undefined;
  const activeTitle = activeRecord?.title || "Session";
  const activeHostLabel = activeTab?.instanceId
    ? (findInstance(state, activeTab.instanceId)?.nickname ?? null)
    : null;
  const isPtyTab = activeTab?.mode === "pty";

  const { sidebarWidth } = resolveDockedSidebarWidth(
    viewportWidth || 970,
    SIDEBAR_DEFAULT_WIDTH,
    bookSplitX,
  );
  const hingeSafe = docked && bookSplitX !== null;
  const showDetail = docked || overlayOpen || (remoteChatOpen && activeTab !== null);
  const showRail = docked ? !remoteFocusMode : !showDetail;
  const showSessionStack = showDetail && !overlayOpen && !isPtyTab && activeTab !== null;

  const renderRailBody = () => {
    if (remoteTab === "sessions") {
      return <RemoteSessionsView onOpenSession={() => setRemoteChatOpen(true)} />;
    }
    if (remoteTab === "hosts") {
      return <RemoteHostsView />;
    }
    return <RemoteTriageView onOpenSession={() => setRemoteChatOpen(true)} />;
  };

  return (
    <div
      ref={shellRef}
      data-testid={docked ? "remote-shell-docked" : "remote-shell-cover"}
      data-book-hinge={hingeSafe ? "true" : "false"}
      className={cn(
        "flex h-full w-full overflow-hidden bg-void text-ink",
        docked ? "flex-row" : "flex-col",
      )}
    >
      {showRail && (
        <aside
          data-testid={docked ? "remote-docked-rail" : "remote-cover-rail"}
          style={docked ? { width: `${sidebarWidth}px` } : undefined}
          className={cn(
            "flex min-h-0 flex-col bg-surface",
            docked ? "h-full shrink-0 border-r border-line" : "flex-1 overflow-hidden",
            hingeSafe && "pr-2",
          )}
        >
          {docked && (
            <div
              role="tablist"
              aria-label="Remote navigation"
              className="flex items-center gap-1 border-b border-line p-2"
            >
              {TABS.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={remoteTab === t.id}
                  onClick={() => setRemoteTab(t.id)}
                  className={cn(
                    "min-h-11 flex-1 rounded-md px-2 text-xs font-medium transition-colors",
                    remoteTab === t.id
                      ? "bg-signal-wash text-signal"
                      : "text-ink-mid hover:bg-hover hover:text-ink",
                  )}
                >
                  {t.railLabel}
                </button>
              ))}
            </div>
          )}
          {renderRailBody()}
        </aside>
      )}

      {/* Single stable detail tree: sessionStack stays mounted across Cover<->Inner
          transitions, Cover Back, and overlays (toggled via display:none only). */}
      <main
        className={cn(
          "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden",
          hingeSafe && !remoteFocusMode && "pl-2",
        )}
        style={{ display: showDetail ? "flex" : "none" }}
      >
        <div className="flex min-h-11 shrink-0 items-center justify-between gap-2 border-b border-line bg-surface/80 px-2.5">
          {docked ? (
            <button
              type="button"
              data-testid="remote-focus-toggle"
              onClick={toggleRemoteFocusMode}
              className="min-h-11 rounded-md px-2.5 text-xs font-medium text-ink-mid hover:bg-hover hover:text-ink"
            >
              {remoteFocusMode ? "Show rail" : "Focus"}
            </button>
          ) : (
            <button
              type="button"
              data-testid="remote-back-button"
              onClick={() => {
                if (agentsView !== null) closeAgents();
                else if (routinesOpen) closeRoutines();
                else setRemoteChatOpen(false);
              }}
              className="min-h-11 rounded-md px-3 text-sm font-medium text-ink-mid hover:bg-hover hover:text-ink"
            >
              ‹ Back
            </button>
          )}
          <div className="min-w-0 flex-1 truncate text-center text-sm font-medium text-ink">
            {agentsView !== null
              ? "Persistent Agents"
              : routinesOpen
                ? "Routines"
                : activeTab
                  ? activeTitle
                  : "omp-ui"}
          </div>
          {docked && <div className="w-16 shrink-0" />}
        </div>

        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
          <div
            data-testid="remote-session-stack-host"
            className="flex min-h-0 flex-1 flex-col"
            style={{ display: showSessionStack ? "flex" : "none" }}
          >
            {sessionStack}
          </div>

          {agentsView !== null && agentsOverlay}
          {agentsView === null && routinesOpen && routinesOverlay}
          {!overlayOpen && isPtyTab && activeTab && (
            <RemoteTerminalPlaceholder
              tabId={activeTab.tabId}
              title={activeTitle}
              hostLabel={activeHostLabel}
              onBack={() => {
                setRemoteChatOpen(false);
                setRemoteTab("triage");
              }}
            />
          )}
          {!overlayOpen && !activeTab && (
            <div className="flex flex-1 items-center justify-center p-6 text-center text-sm text-ink-dim">
              Select a session or triage item to open it here.
            </div>
          )}
        </div>
      </main>

      {!docked && !showDetail && (
        <nav
          aria-label="Remote tabs"
          className="flex shrink-0 items-center border-t border-line bg-surface px-1 pb-[env(safe-area-inset-bottom)]"
        >
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              aria-current={remoteTab === t.id ? "page" : undefined}
              onClick={() => setRemoteTab(t.id)}
              className={cn(
                "min-h-12 flex-1 text-xs font-medium transition-colors",
                remoteTab === t.id ? "text-signal" : "text-ink-mid hover:text-ink",
              )}
            >
              {t.label}
            </button>
          ))}
        </nav>
      )}
    </div>
  );
}
