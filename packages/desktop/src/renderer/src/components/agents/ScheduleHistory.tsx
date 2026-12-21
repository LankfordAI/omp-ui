import { useEffect, useState } from "react";
import type { AgentActivity, AgentSchedule } from "@omp-ui/core/agents/types";
import { backendFor, displayMessage } from "../../backend";
import { outcomeDisplay, runsOf } from "../routines/routine-format";
import { Button } from "../ui";
import { refOf } from "./actions";
import type { ItemProps, ScheduleOwner } from "./ScheduleOwner";

type Props = ItemProps & { current?: AgentSchedule; owner: ScheduleOwner };

export function ScheduleHistory({ agent, page, item, owner, current }: Props) {
  const { instanceId } = owner;
  const { hostId, agentId } = agent;
  const [history, setHistory] = useState<AgentActivity[]>(() => page.activity.filter(e => e.agentId === agentId && e.itemId === item.id));
  const [next, setNext] = useState<number | null>(null);
  const [cursor, setCursor] = useState<number>();
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let live = true;
    setLoading(true);
    setError(null);
    async function read() {
      const result = await backendFor(instanceId).getAgents({
        page: "activity", ref: refOf(agent), itemId: item.id, ...(cursor !== undefined ? { cursor } : {}),
      });
      if (!live) return;
      if (result.hostId !== hostId) throw new Error("Agent host changed. Reopen history.");
      const events = result.activity.filter(e => e.agentId === agentId && e.itemId === item.id);
      setHistory(previous => cursor === undefined ? events : [...previous, ...events]);
      setNext(result.next);
    }
    void read().catch(err => { if (live) setError(displayMessage(err)); }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [hostId, agentId, instanceId, item.id, cursor]);
  const original = current?.routineId ? runsOf(owner.state?.runs ?? [], current.routineId) : [];
  return (
    <section className="space-y-2">
      <h3 className="font-medium text-ink">Check history</h3>
      <ol className="divide-y divide-line-soft rounded-md border border-line-soft bg-sunken/60 px-2.5 text-xs">
        {history.map(e => (
          <li key={e.seq} className="flex flex-wrap items-baseline justify-between gap-2 py-2">
            <span className="font-mono text-[11px] text-ink-mid">
              {e.event.replace("manageSchedule:", "Schedule: ").replace("manageItem:", "Item: ")}
            </span>
            <time className="text-[11px] tabular-nums text-ink-faint">{new Date(e.at).toLocaleString()}</time>
          </li>
        ))}
      </ol>
      {error ? <p role="alert" className="text-rose">{error}</p> : loading ? <p role="status">Loading history…</p>
        : next !== null ? <Button onClick={() => setCursor(next)}>Older events</Button> : !history.length && <p>No checks recorded.</p>}
      {!!original.length && <>
        <h3 className="font-medium text-ink">Original Routine runs</h3>
        <ol className="space-y-1 text-xs">{original.map(run => <li key={run.id}>
          {run.routineName}: {outcomeDisplay(run).label} · {new Date(run.firedAtMs).toLocaleString()}
        </li>)}</ol>
      </>}
    </section>
  );
}
