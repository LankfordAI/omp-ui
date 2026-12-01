import { useMemo, useState } from "react";
import type { SessionSummary } from "@omp-ui/core/types";
import { deriveSidebarSessionState, useStore } from "../../store";
import { Chevron, Chip, Dot, type Tone } from "../ui";

function swarmMembersFor(
  state: ReturnType<typeof useStore.getState>["state"],
  swarmId: string,
): SessionSummary[] {
  if (state === null) return [];
  const out: SessionSummary[] = [];
  for (const group of state.projects) {
    for (const s of group.sessions) {
      if (s.swarm?.swarmId === swarmId && s.swarm.role !== "coordinator") out.push(s);
    }
  }
  for (const instance of state.remoteInstances) {
    if (instance.status === "self") continue;
    for (const group of instance.projects) {
      for (const s of group.sessions) {
        if (s.swarm?.swarmId === swarmId && s.swarm.role !== "coordinator") out.push(s);
      }
    }
  }
  return out.sort((a, b) => (a.swarm?.handle ?? "").localeCompare(b.swarm?.handle ?? ""));
}

/**
 * Collapsible sidebar tether rendered directly beneath a swarm coordinator's
 * tile or attention card (ADR-0103). Shares DispatchTether's border/spacing
 * language and lists every non-coordinator swarm member with live state dots.
 */
export function SwarmTether({
  coordinatorTabId,
  swarmId,
  parentTitle,
  onActivate,
}: {
  coordinatorTabId: string;
  swarmId: string;
  parentTitle: string;
  onActivate?: () => void;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const openSession = useStore((s) => s.openSession);
  const activeTabId = useStore((s) => s.activeTabId);
  const state = useStore((s) => s.state);
  const swarmSummary = useMemo(
    () =>
      state?.swarms.find((sw) => sw.swarmId === swarmId) ??
      state?.remoteInstances.flatMap((i) => i.swarms ?? []).find((sw) => sw.swarmId === swarmId) ??
      null,
    [state, swarmId],
  );
  const cachedDetail = useStore((s) => s.swarmsById[swarmId]?.detail ?? null);
  const workers = useMemo(() => swarmMembersFor(state, swarmId), [state, swarmId]);
  const rpcMap = useStore((s) => s.rpc);

  const pausedCount =
    swarmSummary?.pausedCount ??
    cachedDetail?.meta.members.filter((m) => m.state === "paused").length ??
    0;

  let workingCount = 0;
  let waitingOnUserCount = 0;
  for (const w of workers) {
    const derived = deriveSidebarSessionState(w, rpcMap[w.tabId]);
    if (derived === "awaiting-answer") waitingOnUserCount++;
    else if (derived === "working" || derived === "awaiting-work") workingCount++;
  }

  if (workers.length === 0 && !swarmSummary) return null;
  if (swarmSummary?.status === "closed") {
    const allWorkersRetired =
      cachedDetail !== null
        ? cachedDetail.meta.members
            .filter((m) => m.role !== "coordinator")
            .every((m) => m.state === "retired")
        : swarmSummary.retiredCount >= workers.length;
    if (allWorkersRetired) return null;
  }
  const totalMembers = Math.max(workers.length, (swarmSummary?.activeCount ?? 0) + (swarmSummary?.waitingCount ?? 0) + pausedCount);

  return (
    <div
      role="group"
      aria-label={`Swarm members for “${parentTitle}”`}
      className="mx-3 mb-2 border-l border-line-strong pl-2"
    >
      <button
        type="button"
        aria-expanded={!collapsed}
        title={collapsed ? "Show swarm members" : "Hide swarm members"}
        onClick={() => setCollapsed((c) => !c)}
        className="flex min-w-0 items-center gap-1 rounded px-1 py-0.5 text-left hover:bg-hover"
      >
        <Chevron open={!collapsed} />
        <span className="min-w-0 truncate text-xs text-ink-faint">
          {`Swarm · ${workers.length > 0 ? workers.length : totalMembers} member${(workers.length > 0 ? workers.length : totalMembers) === 1 ? "" : "s"}`}
          {workingCount > 0 && (
            <>
              {" · "}
              <span className="text-copper">{`${workingCount} working`}</span>
            </>
          )}
          {waitingOnUserCount > 0 && (
            <>
              {" · "}
              <span className="text-iris">{`${waitingOnUserCount} waiting on you`}</span>
            </>
          )}
          {pausedCount > 0 && (
            <>
              {" · "}
              <span className="text-rose">{`${pausedCount} paused`}</span>
            </>
          )}
        </span>
      </button>
      {!collapsed && workers.length > 0 && (
        <div className="flex min-w-0 flex-col">
          {workers.map((w) => {
            const derived = deriveSidebarSessionState(w, rpcMap[w.tabId]);
            const cachedMember = cachedDetail?.meta.members.find((m) => m.tabId === w.tabId);
            const isPaused = cachedMember?.state === "paused";
            const isRetired = cachedMember?.state === "retired";
            const tone: Tone =
              isPaused
                ? "rose"
                : derived === "awaiting-answer"
                  ? "iris"
                  : derived === "working" || derived === "awaiting-work"
                    ? "copper"
                    : derived === "ready" || w.live === "live"
                      ? "signal"
                      : "neutral";
            const pulse = !isPaused && !isRetired && (derived === "working" || derived === "awaiting-work" || derived === "awaiting-answer");
            const selected = activeTabId === w.tabId;
            return (
              <button
                key={w.tabId}
                type="button"
                data-swarm-tether-tab={w.tabId}
                data-coordinator-tab={coordinatorTabId}
                onClick={() => {
                  void openSession(w.tabId);
                  onActivate?.();
                }}
                className={`flex min-w-0 items-center gap-1.5 rounded px-1.5 py-0.5 text-left text-xs hover:bg-hover ${
                  selected ? "bg-selected text-ink" : isRetired ? "text-ink-faint opacity-70" : "text-ink-dim"
                }`}
              >
                <Dot tone={tone} pulse={pulse} />
                <span className="min-w-0 truncate font-mono">{`@${w.swarm?.handle ?? "worker"}`}</span>
                <Chip tone={w.swarm?.role === "verifier" ? "iris" : "neutral"} className="shrink-0 text-[10px]">
                  {w.swarm?.role ?? "worker"}
                </Chip>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
