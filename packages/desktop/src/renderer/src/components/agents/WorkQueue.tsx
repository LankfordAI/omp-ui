import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { AgentDecision as Decision, AgentItem, AgentPage, AgentSummary } from "@omp-ui/core/agents/types";
import { defaultMarkForAgent } from "@omp-ui/core/agents/templates";
import { cn } from "../../lib/cn";
import { relativeTime } from "../../lib/format";
import { Markdown } from "../Markdown";
import { Button, Chip, Empty, IconSearch, Label } from "../ui";
import { AgentDecision } from "./AgentDecision";
import { AgentMark } from "./AgentMark";
import { compactField, formatStatusLabel, sectionCard, subCard, useHomeAction } from "./HomeControls";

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
  return <time className="tabular-nums" dateTime={iso} title={new Date(at).toLocaleString()}>Updated {relativeTime(iso)}</time>;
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

  const decisionCount = rows.filter((r) => !!r.pending).length;
  const urgentCount = rows.filter((r) => r.urgent).length;
  const openCount = rows.filter((r) => !r.closed).length;

  function update(patch: Partial<QueueFilter>) {
    const next = { ...filter, ...patch };
    const term = next.query.trim().toLowerCase();
    setPreview(rows.find((row) => matches(row, next, term))?.id);
    changeFilter(next);
    positions.delete("queue");
    if (itemId) pick(null);
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
      {(!compact || !itemId) && (
        <section
          aria-label="Work queue"
          className={cn(
            "ambient flex min-h-0 min-w-0 flex-col chrome-sunken",
            compact ? "flex-1" : "w-[38%] min-w-72 max-w-md border-r border-line",
          )}
        >
          <div className="space-y-2 border-b border-line p-3">
            <div className="relative">
              <IconSearch className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-faint" />
              <input
                className={cn(compactField, "w-full pl-7 pointer-coarse:min-h-11")}
                type="search"
                placeholder="Search work…"
                aria-label="Search work"
                value={filter.query}
                onChange={(e) => update({ query: e.target.value })}
              />
            </div>

            <div className="flex flex-wrap gap-1">
              {([
                ["All work", rows.length, "neutral"],
                ["Decisions", decisionCount, "copper"],
                ["Urgent", urgentCount, "rose"],
                ["Open", openCount, "signal"],
              ] as const).map(([group, count, tone]) => (
                <Button
                  key={group}
                  size="xs"
                  tone={filter.group === group ? tone : "neutral"}
                  selected={filter.group === group}
                  onClick={() => update({ group })}
                >
                  <span>{group}</span>
                  <span className="font-mono text-[11px] tabular-nums opacity-75">{count}</span>
                </Button>
              ))}
            </div>

            <div className="grid grid-cols-2 gap-2">
              <select
                className={cn(compactField, "w-full pointer-coarse:min-h-11")}
                aria-label="Filter work"
                value={filter.group}
                onChange={(e) => update({ group: e.target.value as QueueFilter["group"] })}
              >
                {filters.map((group) => <option key={group}>{group}</option>)}
              </select>
              <select
                className={cn(compactField, "w-full pointer-coarse:min-h-11")}
                aria-label="Filter by agent"
                value={filter.agentId}
                onChange={(e) => update({ agentId: e.target.value })}
              >
                <option value="">All agents</option>
                {page.agents.map((agent) => <option key={agent.agentId} value={agent.agentId}>{agent.name}</option>)}
              </select>
            </div>
          </div>

          <ScrollPane positions={positions} name="queue" label="Work items" className="flex-1 space-y-1 p-2">
            {visible.map((row) => {
              const ownerProf = row.owner ? page.profiles?.find((p) => p.agentId === row.owner!.agentId) : undefined;
              const ownerFallback = row.owner ? defaultMarkForAgent(row.owner.agentId, row.owner.name) : null;
              const isSelected = selected === row;
              const tone: "copper" | "rose" | "signal" | "neutral" = row.pending
                ? "copper"
                : row.urgent
                  ? "rose"
                  : row.item?.state === "active"
                    ? "signal"
                    : "neutral";
              return (
                <button
                  key={row.id}
                  type="button"
                  aria-current={isSelected ? "true" : undefined}
                  onClick={() => pick(row.id)}
                  className={cn(
                    "block w-full rounded-md border border-l-2 px-3 py-2.5 text-left transition-colors",
                    isSelected
                      ? "edge-lit border-line bg-raised"
                      : "border-transparent bg-surface/50 hover:border-line-soft hover:bg-hover",
                    row.pending
                      ? "border-l-copper"
                      : row.urgent
                        ? "border-l-rose"
                        : isSelected
                          ? "border-l-signal"
                          : "border-l-transparent",
                  )}
                >
                  <span className="flex items-center justify-between gap-2 text-xs">
                    <span className="flex min-w-0 items-center gap-1.5 text-ink-dim">
                      {row.owner && ownerFallback && (
                        <AgentMark
                          profile={ownerProf ?? { mark: ownerFallback.mark, accent: ownerFallback.accent, imageDigest: null }}
                          size={16}
                          busy={false}
                          decorative
                          hostId={row.owner.hostId}
                        />
                      )}
                      <bdi className="truncate font-medium text-ink-mid">{row.owner?.name ?? "Agent"}</bdi>
                    </span>
                    <Chip tone={tone}>
                      {row.pending ? "Decision needed" : row.urgent ? "Urgent" : formatStatusLabel(row.item?.state ?? "closed")}
                    </Chip>
                  </span>
                  <span dir="auto" className="mt-1.5 block line-clamp-2 text-sm font-medium text-ink [overflow-wrap:anywhere]">
                    {row.summary}
                  </span>
                  {row.item && (
                    <span className="mt-1 block text-[11px] text-ink-faint">
                      <Freshness at={row.item.updatedAt} />
                    </span>
                  )}
                </button>
              );
            })}
            {!visible.length && (
              rows.length ? (
                <Empty title="No matching work" action={<Button size="xs" onClick={() => update(allWork)}>Clear filters</Button>} />
              ) : (
                <Empty title="No work yet" hint="Open an agent in Team to assign work." />
              )
            )}
          </ScrollPane>
        </section>
      )}
      {selected ? (
        <ScrollPane key={selected.id} positions={positions} name={`detail:${selected.id}`} label="Work details" className="stage-surface flex-1">
          <Detail row={selected} page={page} openAgent={openAgent} />
        </ScrollPane>
      ) : itemId && (
        <div className="grid flex-1 place-items-center">
          <Empty title="This item is unavailable" action={<Button onClick={() => pick(null)}>Show all work</Button>} />
        </div>
      )}
    </div>
  );
}

function Detail({ row, page, openAgent }: { row: Work; page: AgentPage; openAgent: (agent: AgentSummary) => void }) {
  const { owner, item } = row;
  const ownerProf = owner ? page.profiles?.find((p) => p.agentId === owner.agentId) : undefined;
  const ownerFallback = owner ? defaultMarkForAgent(owner.agentId, owner.name) : null;
  const conditionGrant = item?.condition ? page.grants.find((g) => g.id === item.condition!.grantId) : undefined;
  const conditionResource = conditionGrant ? page.resources.find((r) => r.id === conditionGrant.resourceId) : undefined;

  return (
    <article className="mx-auto max-w-2xl space-y-5 p-4 select-text [overflow-wrap:anywhere] sm:p-6">
      <header className={`${sectionCard} edge-lit space-y-3`}>
        {owner && ownerFallback && (
          <div className="flex items-center gap-2">
            <AgentMark
              profile={ownerProf ?? { mark: ownerFallback.mark, accent: ownerFallback.accent, imageDigest: null }}
              size={20}
              busy={false}
              decorative
              hostId={owner.hostId}
            />
            <button type="button" className="text-left text-xs font-medium text-iris hover:underline" onClick={() => openAgent(owner)}>
              Open {owner.name}
            </button>
          </div>
        )}
        <h2 className="font-display text-xl leading-snug font-semibold text-ink" dir="auto">{row.summary}</h2>
        {item && (
          <div className="flex flex-wrap items-center gap-2 border-t border-line-soft pt-2.5 text-xs text-ink-dim">
            <Chip tone={row.urgent ? "rose" : item.state === "active" ? "signal" : item.state === "blocked" ? "copper" : "neutral"}>
              {formatStatusLabel(item.state)}
            </Chip>
            <Chip>{formatStatusLabel(item.kind)}</Chip>
            <Freshness at={item.updatedAt} />
            {item.dueAt !== null && <span className="tabular-nums">· Due {new Date(item.dueAt).toLocaleString()}</span>}
            {row.next !== null && <span className="tabular-nums">· Next check {new Date(row.next).toLocaleString()}</span>}
          </div>
        )}
      </header>

      {row.decisions.map((decision) => <AgentDecision key={decision.id} hostId={page.hostId} decision={decision} />)}

      {item?.result && (
        <section className={`${sectionCard} space-y-2`}>
          <Label>Result</Label>
          <div dir="auto" className="text-sm leading-relaxed text-ink">
            <Markdown text={item.result} compact allowHtmlPlan={false} />
          </div>
        </section>
      )}

      {item?.quote && !row.decisions.length && (
        <section className={`${sectionCard} space-y-2`}>
          <Label>Source</Label>
          <blockquote dir="auto" className="border-l-2 border-line-strong pl-3 text-sm whitespace-pre-wrap text-ink-mid">
            {item.quote}
          </blockquote>
        </section>
      )}

      {item?.condition && (
        <section className={`${sectionCard} space-y-1.5`}>
          <Label>Condition</Label>
          <p className="text-sm text-ink-mid">
            <span className="font-medium text-ink">{formatStatusLabel(item.condition.op)}:</span>{" "}
            <bdi>{item.condition.value}</bdi>
          </p>
          <p className="text-xs text-ink-dim">
            {conditionResource ? `Source: ${conditionResource.label} · ` : ""}
            <span className="font-mono text-[11px] text-ink-faint">Grant {item.condition.grantId}</span>
          </p>
        </section>
      )}

      {item && (
        <section className={`${sectionCard} space-y-2`}>
          <Label>Evidence</Label>
          {item.evidence.length ? (
            <ul className="space-y-2">
              {item.evidence.map((entry, i) => (
                <li key={i} dir="auto" className={`${subCard} text-xs text-ink-mid`}>
                  <Markdown text={entry} compact allowHtmlPlan={false} />
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-ink-dim">No evidence recorded.</p>
          )}
        </section>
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
    <div className="flex flex-wrap items-center gap-2 border-t border-line pt-4">
      {actions.map((action) => {
        const variant = action === "accept" || action === "resolve"
          ? "solid"
          : action === "dismiss" || action === "undo"
            ? "ghost"
            : "outline";
        return (
          <Button
            key={action}
            size="xs"
            variant={variant}
            disabled={disabled}
            onClick={() => void run({ kind: "manageItem", action, itemId: item.id }, item.revision)}
          >
            {actionLabels[action]}
          </Button>
        );
      })}
      {feedback}
    </div>
  );
}
