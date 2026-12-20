import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import type { SessionSummary } from "@omp-ui/core/types";
import { backgroundWorkInFlight } from "../../lib/async-jobs";
import { cn } from "../../lib/cn";
import { relativeTime } from "../../lib/format";
import {
  buildAttentionEntries,
  buildSidebarLists,
  type AttentionEntry,
  type SidebarEntry,
} from "../../lib/sidebar-sessions";
import { EMPTY_SIDEBAR_FILTERS, LOCAL_MACHINE_ID, type SidebarView } from "../../lib/sidebar-view";
import { deriveSidebarSessionState, useStore } from "../../store";
import { ErrorBoundary } from "../ErrorBoundary";
import { SESSION_FACE } from "../SessionRow";
import { useAgentAttention } from "../sidebar-agent-attention";
import { Button, Chip } from "../ui";
import { TONE_DOT } from "../ui/tone";

const AgentDecision = lazy(() =>
  import("../agents/AgentDecision").then((m) => ({ default: m.AgentDecision })),
);

const DEFAULT_REMOTE_VIEW: SidebarView = {
  query: "",
  sort: "activity",
  groupBy: "none",
  filters: EMPTY_SIDEBAR_FILTERS,
};

function matchesHostFilter(instanceId: string | null, filter: string | null): boolean {
  if (filter === null) return true;
  if (filter === LOCAL_MACHINE_ID) return instanceId === null;
  return instanceId === filter;
}

function formatElapsed(sinceIso: string | undefined, nowMs: number): string {
  if (!sinceIso) return "";
  const ms = Date.parse(sinceIso);
  if (!Number.isFinite(ms)) return "";
  const sec = Math.max(0, Math.floor((nowMs - ms) / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ${sec % 60}s`;
  const hr = Math.floor(min / 60);
  return `${hr}h ${min % 60}m`;
}

function attentionReasonLabel(entry: AttentionEntry): string {
  if (entry.state === "reminder") return "Snooze reminder";
  if (entry.entry.session.routine) return "Routine approval";
  if (entry.state === "awaiting-answer") return "Answer needed";
  return "Needs attention";
}

export function RemoteTriageView({
  onOpenSession,
}: {
  onOpenSession?: (tabId: string) => void;
}) {
  const state = useStore((s) => s.state);
  const unread = useStore((s) => s.unread);
  const rpc = useStore((s) => s.rpc);
  const openSession = useStore((s) => s.openSession);
  const abortAgent = useStore((s) => s.abortAgent);
  const setSessionSnoozed = useStore((s) => s.setSessionSnoozed);
  const openAgents = useStore((s) => s.openAgents);
  const hostFilter = useStore((s) => s.remoteHostFilter);
  const setHostFilter = useStore((s) => s.setRemoteHostFilter);
  const agentAttention = useAgentAttention();

  const [nowMs, setNowMs] = useState(() => Date.now());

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

  const attentionEntries = useMemo(() => {
    if (!state) return [];
    return buildAttentionEntries(state, unread, derive).filter((a) =>
      matchesHostFilter(a.entry.instanceId, hostFilter),
    );
  }, [state, unread, derive, hostFilter]);

  const { working, ready, readyTotal } = useMemo(() => {
    if (!state) return { working: [] as SidebarEntry[], ready: [] as SidebarEntry[], readyTotal: 0 };
    const lists = buildSidebarLists(state, DEFAULT_REMOTE_VIEW, { backgroundWorkTabIds });
    const all = [
      ...lists.pinned,
      ...lists.working.flatMap((g) => g.entries),
      ...lists.active.flatMap((g) => g.entries),
    ].filter((e) => matchesHostFilter(e.instanceId, hostFilter));
    const workingEntries: SidebarEntry[] = [];
    const readyEntries: SidebarEntry[] = [];
    for (const entry of all) {
      const st = derive(entry.session);
      if (st === "working" || st === "awaiting-work" || st === "starting") {
        workingEntries.push(entry);
      } else if (st === "ready") {
        readyEntries.push(entry);
      }
    }
    return { working: workingEntries, ready: readyEntries.slice(0, 8), readyTotal: readyEntries.length };
  }, [state, backgroundWorkTabIds, hostFilter, derive]);

  useEffect(() => {
    if (working.length === 0) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [working.length]);

  const joinedInstances = state?.remoteInstances ?? [];
  const filteredAgentAttention = useMemo(() => {
    if (hostFilter === null) return agentAttention;
    if (hostFilter === LOCAL_MACHINE_ID) {
      const localHostId = state?.agentFeatures?.hostId;
      return localHostId ? agentAttention.filter((a) => a.hostId === localHostId) : [];
    }
    const inst = joinedInstances.find((r) => r.id === hostFilter);
    const remoteHostId = inst?.agentFeatures?.hostId;
    return remoteHostId ? agentAttention.filter((a) => a.hostId === remoteHostId) : [];
  }, [agentAttention, hostFilter, state?.agentFeatures?.hostId, joinedInstances]);
  const needsCount = attentionEntries.length + filteredAgentAttention.length;

  const handleOpen = (tabId: string) => {
    void openSession(tabId);
    onOpenSession?.(tabId);
  };

  return (
    <div data-testid="remote-triage-view" className="flex flex-1 flex-col gap-3 overflow-y-auto p-3">
      {joinedInstances.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by host">
          <button
            type="button"
            onClick={() => setHostFilter(null)}
            className={cn(
              "min-h-9 rounded-full border px-3 text-xs font-medium transition-colors",
              hostFilter === null
                ? "border-signal-dim bg-signal-wash text-signal"
                : "border-line bg-raised text-ink-mid hover:text-ink",
            )}
          >
            All hosts
          </button>
          <button
            type="button"
            onClick={() => setHostFilter(LOCAL_MACHINE_ID)}
            className={cn(
              "min-h-9 rounded-full border px-3 text-xs font-medium transition-colors",
              hostFilter === LOCAL_MACHINE_ID
                ? "border-signal-dim bg-signal-wash text-signal"
                : "border-line bg-raised text-ink-mid hover:text-ink",
            )}
          >
            Primary
          </button>
          {joinedInstances.map((inst) => (
            <button
              key={inst.id}
              type="button"
              onClick={() => setHostFilter(inst.id)}
              className={cn(
                "min-h-9 rounded-full border px-3 text-xs font-medium transition-colors",
                hostFilter === inst.id
                  ? "border-signal-dim bg-signal-wash text-signal"
                  : "border-line bg-raised text-ink-mid hover:text-ink",
              )}
            >
              {inst.nickname}
            </button>
          ))}
        </div>
      )}

      <section aria-label={`Needs you (${needsCount})`} className="space-y-2">
        <div className="flex items-center justify-between px-1">
          <h2 className="chrome-label text-ink-dim">Needs you ({needsCount})</h2>
        </div>

        {needsCount === 0 ? (
          <div
            data-testid="remote-triage-empty"
            className="rounded-lg border border-line bg-raised/50 p-4 text-center"
          >
            <p className="text-sm font-medium text-ink">All caught up</p>
            <p className="mt-1 text-xs text-ink-dim">
              No approvals, questions, plans, or agent decisions waiting.
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            {filteredAgentAttention.map((entry) => {
              const { hostId } = entry;
              if ("decision" in entry) {
                const { decision } = entry;
                return (
                  <div
                    key={`decision:${hostId}:${decision.id}`}
                    className="rounded-lg border border-line bg-raised p-2.5"
                  >
                    <ErrorBoundary
                      fallback={() => (
                        <p className="text-sm text-rose">Review this decision in the work queue.</p>
                      )}
                    >
                      <Suspense fallback={null}>
                        <AgentDecision decision={decision} hostId={hostId} compact />
                      </Suspense>
                    </ErrorBoundary>
                    <button
                      type="button"
                      className="mt-1 min-h-11 w-full rounded-md px-2 text-left text-xs text-ink-mid hover:bg-hover hover:text-ink"
                      onClick={() => openAgents({ page: "queue", itemId: decision.itemId }, hostId)}
                    >
                      Open in work queue
                    </button>
                  </div>
                );
              }
              const { failure, owner } = entry;
              return (
                <button
                  key={`failure:${hostId}:${failure.id}`}
                  type="button"
                  onClick={() => openAgents({ page: "queue", itemId: failure.id }, hostId)}
                  className="block min-h-11 w-full rounded-lg border border-line border-l-2 border-l-rose bg-raised p-3 text-left hover:bg-hover"
                >
                  <div className="text-xs text-ink-mid">{owner}</div>
                  <div className="mt-0.5 line-clamp-2 text-sm text-ink [overflow-wrap:anywhere]">
                    {failure.summary}
                  </div>
                  <div className="mt-1 text-xs text-rose">
                    {failure.state === "blocked" ? "Urgent · Blocked" : "Urgent · Outcome unknown"}
                  </div>
                </button>
              );
            })}

            {attentionEntries.map((a) => {
              const { session } = a.entry;
              const isReminder = a.state === "reminder";
              const title = session.title || a.entry.project?.name || "Session";
              return (
                <div
                  key={`${a.entry.instanceId ?? LOCAL_MACHINE_ID}:${session.tabId}`}
                  className="rounded-lg border border-line bg-raised p-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => handleOpen(session.tabId)}
                      className="min-h-11 flex-1 text-left"
                    >
                      <div className="flex items-center gap-1.5 text-xs text-iris">
                        <span className={cn("h-2 w-2 rounded-full", TONE_DOT.iris)} />
                        <span>{attentionReasonLabel(a)}</span>
                        {a.entry.nickname && (
                          <span className="text-ink-dim">· {a.entry.nickname}</span>
                        )}
                      </div>
                      <div className="mt-0.5 text-sm font-medium text-ink [overflow-wrap:anywhere]">
                        {title}
                      </div>
                      {a.entry.project?.name && (
                        <div className="mt-0.5 truncate text-xs text-ink-dim">
                          {a.entry.project.name}
                        </div>
                      )}
                    </button>
                  </div>
                  {isReminder && (
                    <div className="mt-2 flex items-center gap-2">
                      <Button
                        variant="solid"
                        className="min-h-11 flex-1"
                        onClick={() => {
                          void setSessionSnoozed(session.tabId, false);
                          handleOpen(session.tabId);
                        }}
                      >
                        Resume
                      </Button>
                      <Button
                        variant="ghost"
                        className="min-h-11 flex-1"
                        onClick={() =>
                          void setSessionSnoozed(session.tabId, true, Date.now() + 60 * 60_000)
                        }
                      >
                        Snooze 1h
                      </Button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {working.length > 0 && (
        <section aria-label={`Working now (${working.length})`} className="space-y-2">
          <h2 className="chrome-label px-1 text-ink-dim">Working now ({working.length})</h2>
          <div className="space-y-2">
            {working.map((entry) => {
              const { session } = entry;
              const st = derive(session);
              const isAwaitingWork = st === "awaiting-work";
              const elapsed = formatElapsed(session.cachedModified ?? session.launchedAt, nowMs);
              return (
                <div
                  key={`${entry.instanceId ?? LOCAL_MACHINE_ID}:${session.tabId}`}
                  className="flex items-center gap-2 rounded-lg border border-line bg-raised p-2.5"
                >
                  <button
                    type="button"
                    onClick={() => handleOpen(session.tabId)}
                    className="min-h-11 min-w-0 flex-1 text-left"
                  >
                    <div className="flex items-center gap-1.5">
                      <span
                        className={cn(
                          "h-2 w-2 shrink-0 rounded-full",
                          TONE_DOT.copper,
                          !isAwaitingWork && "animate-pulse",
                        )}
                      />
                      <span className="truncate text-sm font-medium text-ink">
                        {session.title || entry.project?.name || "Session"}
                      </span>
                    </div>
                    <div className="mt-0.5 flex items-center gap-2 text-xs text-ink-dim">
                      {isAwaitingWork ? (
                        <Chip tone="copper">Waiting on background work</Chip>
                      ) : (
                        <span>{SESSION_FACE[st]?.label ?? "Working"}</span>
                      )}
                      {elapsed && <span>{elapsed}</span>}
                    </div>
                  </button>
                  <Button
                    variant="ghost"
                    className="min-h-11 shrink-0 px-3 text-rose"
                    aria-label={`Stop ${session.title || "session"}`}
                    onClick={() => void abortAgent(session.tabId)}
                  >
                    Stop
                  </Button>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {ready.length > 0 && (
        <section aria-label={`Ready (${readyTotal})`} className="space-y-1.5">
          <h2 className="chrome-label px-1 text-ink-dim">
            {readyTotal > ready.length ? `Ready (${ready.length} of ${readyTotal})` : `Ready (${readyTotal})`}
          </h2>
          <div className="space-y-1">
            {ready.map((entry) => {
              const { session } = entry;
              return (
                <button
                  key={`${entry.instanceId ?? LOCAL_MACHINE_ID}:${session.tabId}`}
                  type="button"
                  onClick={() => handleOpen(session.tabId)}
                  className="flex min-h-11 w-full items-center justify-between gap-2 rounded-lg border border-line/60 bg-raised/40 px-3 py-2 text-left hover:bg-hover"
                >
                  <span className="min-w-0 flex-1 truncate text-sm text-ink">
                    {session.title || entry.project?.name || "Session"}
                  </span>
                  <span className="shrink-0 text-xs text-ink-dim">
                    {relativeTime(session.cachedModified ?? session.launchedAt)}
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
