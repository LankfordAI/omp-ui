import { useState } from "react";
import type { AgentPage, AgentSchedule } from "@omp-ui/core/agents/types";
import type { RoutineRecord, RoutineRunRow } from "@omp-ui/core/routine";
import { formatWhen, visibleRoutines, type RoutineGalleryQuery } from "../routines/routine-format";
import { Button, Chip } from "../ui";
import { cadence, ScheduleEditor } from "./ScheduleEditor";
import type { ItemProps } from "./ScheduleOwner";

interface ScheduleRow extends ItemProps {
  kind: "agent";
  current: AgentSchedule;
  lastAt: number | null;
}

export function scheduleRows(page: AgentPage | undefined): ScheduleRow[] {
  if (!page?.schedules.length) return [];
  const items = new Map(page.items.map(item => [item.id, item]));
  const agents = new Map(page.agents.map(agent => [agent.agentId, agent]));
  const checks = new Map<string, number>();
  for (const event of page.activity) {
    if (event.itemId && ["manageSchedule:run", "schedule:due"].includes(event.event)) {
      checks.set(event.itemId, Math.max(event.at, checks.get(event.itemId) ?? 0));
    }
  }
  const rows: ScheduleRow[] = [];
  for (const current of page.schedules) {
    const agent = agents.get(current.agentId);
    const item = items.get(current.itemId);
    if (agent?.hostId !== page.hostId || item?.agentId !== current.agentId) continue;
    rows.push({ kind: "agent", current, agent, item, page, lastAt: checks.get(item.id) ?? null });
  }
  return rows;
}

/** Ordinary definitions keep their existing policy, sort and dispatch paths. */
export function visibleScheduleRows(routines: RoutineRecord[], runs: RoutineRunRow[], schedules: ScheduleRow[], query: RoutineGalleryQuery) {
  const visible: Array<RoutineRecord | ScheduleRow> = visibleRoutines(routines, runs, query);
  if (!schedules.length || query.filter === "refresh") return visible;
  const needle = query.query.trim().toLowerCase();
  for (const row of schedules) {
    const { current, agent, item } = row;
    if (query.filter === "enabled" && !current.enabled || query.filter === "paused" && current.enabled ||
        query.filter === "waiting" && item.state !== "waiting" || query.filter === "failed" && !["blocked", "unknown"].includes(item.state)) continue;
    if (needle && !`${agent.name}\n${item.summary}\n${cadence(current)}`.toLowerCase().includes(needle)) continue;
    visible.push(row);
  }
  const last = new Map<string, number>();
  if (query.sort === "lastrun") {
    for (const run of runs) last.set(run.routineId, Math.max(run.firedAtMs, last.get(run.routineId) ?? 0));
  }
  function order(row: RoutineRecord | ScheduleRow) {
    if (query.sort === "name") return 0;
    if (query.sort === "lastrun") return -(("kind" in row ? row.lastAt : last.get(row.id)) ?? -1);
    const next = "kind" in row ? row.current.enabled && row.current.nextAt : row.enabled && row.nextRunAtMs;
    return typeof next === "number" ? next : Number.MAX_SAFE_INTEGER;
  }
  return visible.sort((a, b) => order(a) - order(b) || ("kind" in a ? a.item.summary : a.name).localeCompare("kind" in b ? b.item.summary : b.name));
}

export function ScheduleGalleryRow({ row, table }: { row: ScheduleRow; table?: boolean }) {
  const [open, setOpen] = useState(false);
  const { current, agent, item, lastAt } = row;
  const next = !current.enabled ? "Paused" : agent.state !== "active" ? `Agent ${agent.state}`
    : item.state !== "active" ? `Item ${item.state}` : current.nextAt === null ? "No next run" : formatWhen(current.nextAt);
  const title = <div className="min-w-0">
    <span className="block truncate text-sm font-medium text-ink">{item.summary}</span>
    <span className="block truncate text-xs text-iris">Agent: {agent.name}{current.routineId && " · Linked Routine"}</span>
  </div>;
  const status = <Chip tone={current.enabled ? "signal" : "neutral"}>{current.enabled ? "Enabled" : "Paused"}</Chip>;
  const manage = <Button size="xs" aria-label={`Manage schedule for ${item.summary}`} onClick={() => setOpen(true)}>Manage</Button>;
  const editor = open && <ScheduleEditor {...row} onClose={() => setOpen(false)} />;
  return table ? (
    <tr data-agent-schedule={current.id} onClick={event => {
      // Modal clicks bubble through the portal; Close must not reopen this row.
      if (event.currentTarget.contains(event.target as Node)) setOpen(true);
    }} className="cursor-pointer hover:bg-hover/50">
      <td className="max-w-xs px-3 py-2">{title}</td>
      <td className="px-3 py-2">{cadence(current)}</td>
      <td className="px-3 py-2">{next}</td>
      <td className="px-3 py-2">{status}</td>
      <td className="px-3 py-2">{lastAt === null ? "—" : formatWhen(lastAt)}</td>
      <td className="px-3 py-2 text-right">{manage}{editor}</td>
    </tr>
  ) : (
    <article data-agent-schedule={current.id} className="flex min-w-0 flex-col gap-2 rounded-lg border border-line bg-surface p-3 text-xs text-ink-mid">
      <button type="button" onClick={() => setOpen(true)} className="min-w-0 text-left">
        {title}
        <span className="mt-2 block [overflow-wrap:anywhere]">{cadence(current)}</span>
        <span className="block">Next: {next}</span>
      </button>
      <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-line-soft pt-2">{status}{manage}</div>
      {editor}
    </article>
  );
}
