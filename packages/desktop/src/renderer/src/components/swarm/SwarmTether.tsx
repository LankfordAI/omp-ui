import { useMemo, useState } from "react";
import { LOCAL_MACHINE_KEY } from "@omp-ui/core/fleet";
import { countSwarmWorkers, swarmMembersFor } from "./SwarmCardAdornments";
import { deriveSidebarSessionState, findRecord, useStore } from "../../store";
import { Chevron, Chip, Dot, type Tone } from "../ui";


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
  const coordWorktreePath = findRecord(state, coordinatorTabId)?.worktree?.path ?? null;
  const unlandedWorkers = workers.filter(
    (w) => w.worktree !== null && w.worktree.path !== coordWorktreePath,
  );
  let closedUnlandedOnly = false;
  if (swarmSummary?.status === "closed") {
    const allWorkersRetired =
      cachedDetail !== null
        ? cachedDetail.meta.members
            .filter((m) => m.role !== "coordinator")
            .every((m) => m.state === "retired")
        : swarmSummary.retiredCount >= workers.length;
    if (allWorkersRetired) {
      if (unlandedWorkers.length === 0) return null;
      closedUnlandedOnly = true;
    }
  }
  const displayedWorkers = closedUnlandedOnly ? unlandedWorkers : workers;
  const totalMembers = Math.max(displayedWorkers.length, countSwarmWorkers(state, swarmId));

  return (
    <div
      role="group"
      aria-label={`Swarm members for “${parentTitle}”`}
      className="relative z-[1] mx-3 mb-2 border-l border-[var(--swarm-honey-tether)] pl-2"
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
          {`Swarm · ${displayedWorkers.length > 0 ? displayedWorkers.length : totalMembers} member${(displayedWorkers.length > 0 ? displayedWorkers.length : totalMembers) === 1 ? "" : "s"}`}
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
          {closedUnlandedOnly && (
            <>
              {" · "}
              <span className="text-copper">{`${unlandedWorkers.length} unlanded`}</span>
            </>
          )}
        </span>
      </button>
      {!collapsed && displayedWorkers.length > 0 && (
        <div className="flex min-w-0 flex-col">
          {displayedWorkers.map((w) => {
            const derived = deriveSidebarSessionState(w, rpcMap[w.tabId]);
            const cachedMember = cachedDetail?.meta.members.find((m) => m.tabId === w.tabId);
            const remoteOwner = state?.remoteInstances.find((inst) =>
              inst.projects.some((p) => p.sessions.some((s) => s.tabId === w.tabId)),
            );
            const remoteMachineKey =
              cachedMember?.machineKey && cachedMember.machineKey !== LOCAL_MACHINE_KEY
                ? cachedMember.machineKey
                : (remoteOwner?.id ?? null);
            const remoteMachineLabel =
              remoteMachineKey !== null
                ? (cachedMember?.machineLabel ??
                  state?.remoteInstances.find((i) => i.id === remoteMachineKey)?.nickname ??
                  remoteOwner?.nickname ??
                  remoteMachineKey)
                : null;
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
                {remoteMachineKey !== null && remoteMachineLabel !== null && (
                  <span data-swarm-tether-machine={remoteMachineKey} className="shrink-0">
                    <Chip className="text-[10px]">{remoteMachineLabel}</Chip>
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
