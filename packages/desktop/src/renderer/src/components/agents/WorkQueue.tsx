import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { AgentDecision as Decision, AgentItem, AgentPage, AgentSummary } from "@omp-ui/core/agents/types";
import { cn } from "../../lib/cn";
import { relativeTime } from "../../lib/format";
import { Button, Empty } from "../ui";
import { AgentDecision } from "./AgentDecision";
import { useHomeAction } from "./HomeControls";

export interface Work {
  id: string;
  owner?: AgentSummary;
  item?: AgentItem;
  summary: string;
  decisions: Decision[];
  pending?: Decision;
  urgent: boolean;
  closed: boolean;
  next: number | null;
}

/** Items and decisions are paged independently. Never hide an approval just
 * because its older assignment isn't on this page. */
export function workFor(page: AgentPage): Work[] {
  const owners = new Map(page.agents.map((agent) => [agent.agentId, agent]));
  const checks = new Map(page.schedules.filter((s) => s.enabled).map((s) => [s.itemId, s.nextAt]));
  const work = new Map<string, Work>();
  for (const item of page.items) {
    const closed = item.state === "resolved" || item.state === "dismissed";
    work.set(item.id, {
      id: item.id, item, owner: owners.get(item.agentId), summary: item.summary, decisions: [], closed,
      urgent: !closed && item.urgent,
      next: checks.get(item.id) ?? item.nextCheck,
    });
  }
  const now = Date.now();
  for (const decision of page.decisions) {
    let row = work.get(decision.itemId);
    if (!row) {
      row = {
        id: decision.itemId, owner: owners.get(decision.agentId), summary: decision.effect,
        decisions: [], closed: true, urgent: false, next: null,
      };
      work.set(row.id, row);
    }
    row.decisions.push(decision);
    if (!decision.verdict && decision.expiresAt > now) {
      row.closed = false;
      if (!row.pending || decision.expiresAt < row.pending.expiresAt) row.pending = decision;
    }
  }
  const rank = (row: Work) => row.pending ? 0 : row.urgent ? 1 : row.closed ? 3 : 2;
  const deadline = (row: Work) => row.pending?.expiresAt ?? row.item?.dueAt ?? row.next ?? Infinity;
  return [...work.values()].sort((a, b) => rank(a) - rank(b) || deadline(a) - deadline(b)
    || (b.item?.updatedAt ?? 0) - (a.item?.updatedAt ?? 0));
}

export function Freshness({ at }: { at: number }) {
  const iso = new Date(at).toISOString();
  return <time dateTime={iso} title={new Date(at).toLocaleString()}>Updated {relativeTime(iso)}</time>;
}

/** Positions live only for the mounted host. Read before the old DOM is
 * detached, not after an async query has replaced the list. */
export function ScrollPane({ positions, name, label, className, children }: {
  positions: Map<string, number>; name: string; label: string; className?: string; children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const pane = ref.current!;
    pane.scrollTop = positions.get(name) ?? 0;
    return () => { positions.set(name, pane.scrollTop); };
  }, [positions, name]);
  return (
    <div role="region" aria-label={label} ref={ref} className={cn("min-h-0 min-w-0 overflow-y-auto overscroll-contain", className)}>
      {children}
    </div>
  );
}

const filters = ["All work", "Decisions", "Urgent", "Open", "Suggestions", "Closed"] as const;
export type QueueFilter = { group: typeof filters[number]; query: string; agentId: string };
export const allWork: QueueFilter = { group: "All work", query: "", agentId: "" };

function matches(row: Work, filter: QueueFilter, query: string) {
  if (filter.agentId && row.owner?.agentId !== filter.agentId) return false;
  if (query && !row.summary.toLowerCase().includes(query) && !row.owner?.name.toLowerCase().includes(query)
    && !row.decisions.some((d) => d.effect.toLowerCase().includes(query))) return false;
  switch (filter.group) {
    case "Decisions": return !!row.pending;
    case "Urgent": return row.urgent;
    case "Suggestions": return row.item?.state === "suggested";
    case "Open": return !row.closed;
    case "Closed": return row.closed;
    default: return true;
  }
}

const field = "min-h-9 min-w-0 rounded-md border border-line-strong bg-void px-2 py-1 text-sm text-ink pointer-coarse:min-h-11";

export function WorkQueue({ page, rows, filter, changeFilter, itemId, pick, openAgent, compact, positions }: {
  page: AgentPage;
  rows: Work[];
  filter: QueueFilter;
  changeFilter: (filter: QueueFilter) => void;
  itemId: string | null;
  pick: (id: string | null) => void;
  openAgent: (agent: AgentSummary) => void;
  compact: boolean;
  positions: Map<string, number>;
}) {
  const query = filter.query.trim().toLowerCase();
  const visible = rows.filter((row) => matches(row, filter, query));
  // Pin the initial wide preview while its status changes. A competing
  // decision can move it out of the active filter before the receipt arrives.
  const [preview, setPreview] = useState<string | undefined>(visible[0]?.id);
  const selected = itemId ? rows.find((row) => row.id === itemId)
    : compact ? undefined : rows.find((row) => row.id === preview) ?? visible[0];
  function update(patch: Partial<QueueFilter>) {
    const next = { ...filter, ...patch };
    const term = next.query.trim().toLowerCase();
    setPreview(rows.find((row) => matches(row, next, term))?.id);
    changeFilter(next);
    positions.delete("queue");
    if (itemId) pick(null);
  }
  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      {(!compact || !itemId) && (
        <section aria-label="Work queue" className={cn("flex min-h-0 min-w-0 flex-col bg-sunken", compact ? "flex-1" : "w-2/5 max-w-md border-r border-line")}>
          <div className="grid grid-cols-2 gap-2 border-b border-line p-3">
            <input className={cn(field, "col-span-2")} type="search" placeholder="Search work" aria-label="Search work"
              value={filter.query} onChange={(e) => update({ query: e.target.value })} />
            <select className={field} aria-label="Filter work" value={filter.group}
              onChange={(e) => update({ group: e.target.value as QueueFilter["group"] })}>
              {filters.map((group) => <option key={group}>{group}</option>)}
            </select>
            <select className={field} aria-label="Filter by agent" value={filter.agentId}
              onChange={(e) => update({ agentId: e.target.value })}>
              <option value="">All agents</option>
              {page.agents.map((agent) => <option key={agent.agentId} value={agent.agentId}>{agent.name}</option>)}
            </select>
          </div>
          <ScrollPane positions={positions} name="queue" label="Work items" className="flex-1 divide-y divide-line">
            {visible.map((row) => (
              <button key={row.id} type="button" aria-current={selected === row ? "true" : undefined}
                onClick={() => pick(row.id)}
                className={cn("block w-full border-l-2 px-4 py-3 text-left hover:bg-hover",
                  selected === row ? "border-l-signal bg-raised" : "border-l-transparent")}>
                <span className="flex items-baseline justify-between gap-2 text-xs text-ink-dim">
                  <bdi className="truncate">{row.owner?.name ?? "Agent"}</bdi>
                  <span className={cn("shrink-0", row.pending ? "text-copper" : row.urgent && "text-rose")}>
                    {row.pending ? "Decision needed" : row.urgent ? "Urgent" : row.item?.state ?? "Closed"}
                  </span>
                </span>
                <span dir="auto" className="mt-1 line-clamp-2 font-medium text-ink [overflow-wrap:anywhere]">{row.summary}</span>
                {row.item && <span className="text-xs text-ink-dim"><Freshness at={row.item.updatedAt} /></span>}
              </button>
            ))}
            {!visible.length && (rows.length ? (
              <Empty title="No matching work" action={<Button onClick={() => update(allWork)}>Clear filters</Button>} />
            ) : <Empty title="No work yet" hint="Open an agent in Team to assign work." />)}
          </ScrollPane>
        </section>
      )}
      {selected ? (
        <ScrollPane key={selected.id} positions={positions} name={`detail:${selected.id}`} label="Work details" className="flex-1">
          <Detail row={selected} page={page} openAgent={openAgent} />
        </ScrollPane>
      ) : itemId && <Empty title="This item is unavailable" action={<Button onClick={() => pick(null)}>Show all work</Button>} />}
    </div>
  );
}

function Detail({ row, page, openAgent }: { row: Work; page: AgentPage; openAgent: (agent: AgentSummary) => void }) {
  const { owner, item } = row;
  return (
    <article className="mx-auto max-w-2xl space-y-5 p-4 select-text [overflow-wrap:anywhere] sm:p-6">
      <header className="space-y-2">
        {owner && <button className="block text-left text-signal hover:underline" onClick={() => openAgent(owner)}>Open {owner.name}</button>}
        <h2 className="font-display text-xl leading-snug font-semibold text-ink" dir="auto">{row.summary}</h2>
        {item && (
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-dim">
            <span className={row.urgent ? "text-rose" : "text-ink-mid"}>{item.kind}: {item.state}</span>
            <Freshness at={item.updatedAt} />
            {item.dueAt !== null && <span>Due {new Date(item.dueAt).toLocaleString()}</span>}
            {row.next !== null && <span>Next check {new Date(row.next).toLocaleString()}</span>}
          </div>
        )}
      </header>
      {row.decisions.map((decision) => <AgentDecision key={decision.id} hostId={page.hostId} decision={decision} />)}
      {item?.result && <p dir="auto" className="whitespace-pre-wrap text-ink">{item.result}</p>}
      {item?.quote && !row.decisions.length && (
        <div>
          <h3 className="mb-2 font-semibold text-ink">Source</h3>
          <blockquote dir="auto" className="border-l-2 border-line-strong pl-3 whitespace-pre-wrap text-ink-mid">{item.quote}</blockquote>
        </div>
      )}
      {item?.condition && (
        <div>
          <h3 className="mb-2 font-semibold text-ink">Condition</h3>
          <p className="text-ink-mid">{item.condition.op}: <bdi>{item.condition.value}</bdi></p>
          <p className="text-xs text-ink-dim">Grant: {item.condition.grantId}</p>
        </div>
      )}
      {item && (
        <div>
          <h3 className="mb-2 font-semibold text-ink">Evidence</h3>
          {item.evidence.length ? (
            <ul className="list-disc space-y-2 pl-4 text-ink-mid">
              {item.evidence.map((entry, i) => <li key={i} dir="auto" className="whitespace-pre-wrap">{entry}</li>)}
            </ul>
          ) : <p className="text-ink-dim">No evidence recorded.</p>}
        </div>
      )}
      {item && owner && owner.state !== "archived" && !row.pending && !row.closed && (
        <ItemActions key={item.revision} owner={owner} item={item} />
      )}
    </article>
  );
}

const actionLabels = { accept: "Accept", dismiss: "Dismiss", retry: "Retry", pause: "Pause", resume: "Resume", resolve: "Resolve", undo: "Undo assignment" };
type Action = keyof typeof actionLabels;

function ItemActions({ owner, item }: { owner: AgentSummary; item: AgentItem }) {
  const { run, disabled, feedback } = useHomeAction(owner);
  const actions: Action[] = [];
  if (item.state === "suggested") actions.push("accept", "dismiss");
  else {
    if (item.state === "active") actions.push("pause");
    if (item.state === "paused") actions.push("resume");
    if (item.state === "blocked") actions.push("retry");
    if (item.kind === "assignment" && item.state === "active") actions.push("undo");
    actions.push("resolve");
  }
  return (
    <div className="flex flex-wrap gap-2 border-t border-line pt-4">
      {actions.map((action) => (
        <Button key={action} disabled={disabled} onClick={() => void run({ kind: "manageItem", action, itemId: item.id }, item.revision)}>
          {actionLabels[action]}
        </Button>
      ))}
      {feedback}
    </div>
  );
}
