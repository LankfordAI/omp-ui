import { useEffect, useRef, useState } from "react";
import { isReadableTextSource, type AgentCondition, type AgentGrant, type AgentIntent, type AgentItem, type ItemInput } from "@omp-ui/core/agents/types";
import { fromDateTimeLocal, toDateTimeLocal } from "../../lib/snooze-until";
import { useStore } from "../../store";
import { Markdown } from "../Markdown";
import { FIELD } from "../settings/rows";
import { Button, Chip } from "../ui";
import { formatStatusLabel, sectionCard, subCard } from "./HomeControls";
import { cadence, ScheduleEditor } from "./ScheduleEditor";
import { localZone } from "./ScheduleFields";
import { useScheduleOwner, useWorkCommand, WorkLimits, type ItemProps, type WorkProps } from "./ScheduleOwner";

const operators = { contains: "Contains", missing: "Missing at deadline", changed: "Changed" };
type ItemAction = Exclude<Extract<AgentIntent, { kind: "manageItem" }>["action"], "assign" | "suggest" | "edit">;

/** A missing resource or revoked grant is not evidence that a reply is missing. */
function conditionSources({ agent, page }: WorkProps) {
  const now = Date.now();
  const live = (g: AgentGrant) => g.agentId === agent.agentId && g.verb === "read" && g.revokedAt === null &&
    (g.expiresAt === null || g.expiresAt > now);
  const sources = new Map<string, string>();
  for (const grant of page.grants) {
    if (!live(grant) || grant.effect !== "allow" || grant.actor.kind !== "operator" || grant.peer || grant.recipientId ||
        !isReadableTextSource(grant.source) ||
        grant.fields.length !== 1 || grant.fields[0] !== "text") continue;
    const resource = page.resources.find(r => r.id === grant.resourceId && r.source === grant.source && r.fields.includes("text"));
    if (!resource || page.grants.some(g => live(g) && g.effect === "deny" && g.resourceId === resource.id && g.source === resource.source)) continue;
    sources.set(grant.id, `${resource.label} (${resource.source})`);
  }
  return sources;
}

function AssignmentForm({ agent, page, item, onDone }: WorkProps & { item?: AgentItem; onDone(saved?: boolean): void }) {
  const [summary, setSummary] = useState(item?.summary ?? "");
  const [quote, setQuote] = useState(item?.quote ?? "");
  const [urgent, setUrgent] = useState(item?.urgent ?? false);
  const [deadline, setDeadline] = useState(() => item?.dueAt != null ? toDateTimeLocal(item.dueAt) : "");
  const [condition, setCondition] = useState<AgentCondition | null>(item?.condition ?? null);
  const [revision] = useState(item?.revision ?? 0);
  const { busy, send, error } = useWorkCommand(agent);
  const sources = conditionSources({ agent, page });
  const dueAt = item?.dueAt != null && toDateTimeLocal(item.dueAt) === deadline ? item.dueAt : fromDateTimeLocal(deadline);
  const grant = condition && page.grants.find(g => g.id === condition.grantId);
  const problem = item && item.revision !== revision ? "This item changed. Cancel and edit the latest version."
    : deadline && (dueAt === null || toDateTimeLocal(dueAt) !== deadline) ? "Choose a valid local date and time."
    : dueAt !== null && dueAt !== item?.dueAt && dueAt <= Date.now() ? "Choose a future deadline."
    : condition && !sources.has(condition.grantId) ? "Source unavailable. Choose a permitted source or remove the condition."
    : condition?.op === "missing" && dueAt === null ? "Set a deadline to check for missing text."
    : condition?.op === "missing" && dueAt !== null && grant?.expiresAt != null && grant.expiresAt <= dueAt ? "Read access expires before the deadline."
    : condition && condition.op !== "changed" && !condition.value.trim() ? "Enter the text to look for." : null;
  async function save() {
    if (!summary.trim() || busy || problem) return;
    const value: ItemInput = { summary: summary.trim(), quote: quote || (item ? "" : summary), urgent, dueAt, condition };
    const receipt = await send(item ? { kind: "manageItem", action: "edit", itemId: item.id, value }
      : { kind: "manageItem", action: "assign", value }, revision);
    if (receipt) onDone(true);
  }
  return (
    <form onSubmit={e => { e.preventDefault(); void save(); }} className="space-y-3 text-sm text-ink-mid">
      <fieldset disabled={busy} className="min-w-0 space-y-3">
        <label className="grid gap-1">Responsibility
          <textarea autoFocus required maxLength={4096} value={summary} onChange={e => setSummary(e.target.value)}
            className={`${FIELD} min-h-16 resize-y py-1`} placeholder="Check whether the release notes are ready" />
        </label>
        <label className="grid gap-1">Source quote (optional)
          <textarea className={`${FIELD} min-h-12 resize-y py-1`} maxLength={65536} value={quote} onChange={e => setQuote(e.target.value)} />
        </label>
        <div className="flex flex-wrap items-end gap-3">
          <label className="grid min-w-0 gap-1">Deadline ({localZone})
            <input type="datetime-local" className={FIELD} value={deadline} onChange={e => setDeadline(e.target.value)} />
          </label>
          <label className="flex min-h-7 items-center gap-2"><input type="checkbox" checked={urgent} onChange={e => setUrgent(e.target.checked)} />Urgent</label>
        </div>
        <label className="grid gap-1">Condition
          <select className={FIELD} value={condition?.op ?? ""} onChange={e => {
            const op = e.target.value as AgentCondition["op"] | "";
            setCondition(op ? { op, value: "", grantId: condition?.grantId ?? "" } : null);
          }}>
            <option value="">No condition</option>
            {Object.entries(operators).map(([op, label]) => <option key={op} value={op}>{label}</option>)}
          </select>
        </label>
        {condition && <>
          <label className="grid gap-1">Permitted source
            <select className={FIELD} value={condition.grantId} onChange={e => setCondition({ ...condition, grantId: e.target.value })}>
              <option value="">Choose a source</option>
              {condition.grantId && !sources.has(condition.grantId) && <option disabled value={condition.grantId}>Unavailable source</option>}
              {[...sources].map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
          </label>
          <label className="grid gap-1">{condition.op === "changed" ? "Baseline text (optional; otherwise compare observations)" : "Text to match"}
            <input className={FIELD} maxLength={4096} value={condition.value} onChange={e => setCondition({ ...condition, value: e.target.value })} />
          </label>
          <p className="text-xs">Checks need a readable source. An unavailable source never proves absence. Without a schedule, checks are spaced at least 15 minutes apart.</p>
        </>}
      </fieldset>
      <WorkLimits agent={agent} page={page} />
      {!item && !condition && !deadline && <p className="text-xs">Assign now, then add a schedule if this should repeat.</p>}
      {problem && <p role="status" className="text-copper">{problem}</p>}
      {error && <p role="alert" className="text-rose">{error}</p>}
      <div className="flex gap-2">
        <Button type="submit" variant="solid" disabled={!summary.trim() || !!problem || busy}>{item ? "Save changes" : "Assign"}</Button>
        <Button variant="ghost" disabled={busy} onClick={() => onDone()}>Cancel</Button>
      </div>
    </form>
  );
}

export function ResponsibilityItem({ agent, item, page }: ItemProps) {
  const owner = useScheduleOwner(agent.hostId);
  const [editing, setEditing] = useState(false);
  const [dialog, setDialog] = useState<"schedule" | "history" | null>(null);
  const { busy, error, send } = useWorkCommand(agent);
  const selected = useStore(s => s.agentsView?.itemId === item.id);
  const row = useRef<HTMLElement>(null);
  useEffect(() => {
    if (selected) row.current?.scrollIntoView?.({ block: "nearest" });
  }, [selected]);
  if (!owner.host || page.hostId !== agent.hostId || agent.agentId !== item.agentId) return null;
  const { state, condition } = item;
  const source = condition && conditionSources({ agent, page }).get(condition.grantId);
  const unavailable = !!condition && !source;
  const current = page.schedules.find(s => s.itemId === item.id && s.agentId === agent.agentId);
  const closed = state === "dismissed" || state === "resolved";
  const writable = !owner.blocked && agent.state !== "archived";
  const act = (action: ItemAction, label: string, disabled = false, variant: "solid" | "outline" | "ghost" = "ghost") => (
    <Button size="xs" variant={variant} disabled={busy || disabled} onClick={() => void send({ kind: "manageItem", action, itemId: item.id }, item.revision)}>
      {label}
    </Button>
  );
  return (
    <article
      ref={row}
      data-agent-item={item.id}
      className={`${sectionCard} space-y-2.5 text-sm text-ink-mid [overflow-wrap:anywhere] ${selected ? "border-signal ring-1 ring-signal/35" : ""}`}
    >
      <div className="flex flex-wrap items-start gap-2">
        <h3 className="min-w-0 flex-1 text-sm font-semibold text-ink">{item.summary}</h3>
        {item.urgent && <Chip tone="rose">Urgent</Chip>}
        <Chip tone={state === "active" ? "signal" : state === "blocked" || state === "unknown" ? "copper" : "neutral"}>
          {formatStatusLabel(state)}
        </Chip>
      </div>
      {item.quote && (
        <blockquote className="max-h-36 overflow-auto whitespace-pre-wrap border-l-2 border-line-strong pl-2.5 text-xs text-ink-dim">
          {item.quote}
        </blockquote>
      )}
      {condition && (
        <p className={`text-xs ${unavailable ? "text-copper" : "text-ink-dim"}`}>
          {source || "Source unavailable; condition not established"} · {operators[condition.op]} {condition.value}
        </p>
      )}
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs tabular-nums text-ink-dim">
        {item.dueAt !== null && <span>Due: {new Date(item.dueAt).toLocaleString()}</span>}
        {!current && item.nextCheck !== null && <span>Next check: {new Date(item.nextCheck).toLocaleString()}</span>}
        {current && (
          <span>
            {cadence(current)} · {!current.enabled ? "Paused" : !owner.enabled ? "Blocked: Routines off" : current.nextAt === null ? "No next run" : `Next: ${new Date(current.nextAt).toLocaleString()}`}
          </span>
        )}
      </div>
      {item.result && (
        <div className={`${subCard} text-xs text-ink`}>
          <Markdown text={item.result} compact allowHtmlPlan={false} />
        </div>
      )}
      {state === "suggested" && !editing && <WorkLimits agent={agent} page={page} />}
      {state === "unknown" && <p className="text-xs text-copper">Check the outcome before resolving. This work won’t retry automatically.</p>}
      {!!item.evidence.length && (
        <details className="rounded-md border border-line-soft bg-sunken/60 px-2.5 py-1.5 text-xs">
          <summary className="cursor-pointer font-medium text-ink-mid hover:text-ink">Last evidence ({item.evidence.length})</summary>
          <ul className="mt-1.5 space-y-1 text-ink-dim">{item.evidence.map((text, index) => <li key={index}>{text}</li>)}</ul>
        </details>
      )}
      {editing && writable ? (
        <AssignmentForm agent={agent} page={page} item={item} onDone={() => setEditing(false)} />
      ) : (
        <div className="flex flex-wrap items-center gap-1.5 border-t border-line-soft pt-2">
          {writable && !closed && (
            <>
              {state === "suggested" && act("accept", "Accept", unavailable, "solid")}
              {state !== "suggested" && act("resolve", "Resolve", false, "solid")}
              {state !== "unknown" && <Button size="xs" variant="outline" disabled={busy} onClick={() => setEditing(true)}>Edit</Button>}
              {state === "blocked" && act("retry", "Retry", unavailable, "outline")}
              {(state === "active" || state === "waiting") && act("pause", "Pause item", false, "ghost")}
              {state === "paused" && act("resume", "Resume item", unavailable, "outline")}
              {state === "suggested" && act("dismiss", "Dismiss", false, "ghost")}
              {state === "active" && item.kind === "assignment" && act("undo", "Undo", false, "ghost")}
            </>
          )}
          {(current || state === "active") && (
            <Button
              size="xs"
              variant="outline"
              disabled={busy || (!current && (!writable || !owner.enabled || unavailable))}
              onClick={() => setDialog("schedule")}
            >
              {current ? "Manage schedule" : "Add schedule"}
            </Button>
          )}
          {!current && state !== "suggested" && <Button size="xs" variant="ghost" onClick={() => setDialog("history")}>History</Button>}
        </div>
      )}
      {error && <p role="alert" className="text-xs text-rose">{error}</p>}
      {dialog && <ScheduleEditor agent={agent} page={page} item={item} current={current} history={dialog === "history"} onClose={() => setDialog(null)} />}
    </article>
  );
}

export function AgentResponsibilities({ agent, page, initialAssigning = false }: WorkProps & { initialAssigning?: boolean }) {
  const owner = useScheduleOwner(agent.hostId);
  if (!owner.host || page.hostId !== agent.hostId) return <p role="status">Agent host unavailable.</p>;
  return <ResponsibilitiesList key={`${agent.hostId}:${agent.agentId}`} agent={agent} page={page}
    initialAssigning={initialAssigning} disabled={owner.blocked} routinesEnabled={owner.enabled} />;
}

function ResponsibilitiesList({ agent, page, initialAssigning, disabled, routinesEnabled }: WorkProps & {
  initialAssigning: boolean; disabled: string | null; routinesEnabled: boolean;
}) {
  const [assigning, setAssigning] = useState(initialAssigning);
  const [acknowledged, setAcknowledged] = useState(false);
  const items = page.items.filter(item => item.agentId === agent.agentId && item.state !== "suggested");
  const blocked = disabled ?? (agent.state === "archived" ? "Restore this agent to assign work." : null);
  return (
    <section aria-label="Responsibilities" className="space-y-3 text-sm text-ink-mid">
      {blocked && <p role="status" className="text-copper">{blocked}</p>}
      {!routinesEnabled && <p className="text-copper">Routines are off on this host. Recurring schedules are blocked.</p>}
      {!blocked && (assigning ? <AssignmentForm agent={agent} page={page} onDone={saved => {
        setAssigning(false);
        setAcknowledged(!!saved);
      }} /> : <Button variant="solid" onClick={() => { setAssigning(true); setAcknowledged(false); }}>Assign work</Button>)}
      {acknowledged && <p role="status" className="text-signal">Assigned to {agent.name}.</p>}
      <div className="space-y-2.5" aria-live="polite">
        {items.map(item => <ResponsibilityItem key={`${agent.hostId}:${item.id}`} agent={agent} page={page} item={item} />)}
        {!items.length && !assigning && (
          <div className="rounded-lg border border-dashed border-line px-3 py-6 text-center text-xs text-ink-dim">
            No responsibilities assigned.
          </div>
        )}
      </div>
    </section>
  );
}
