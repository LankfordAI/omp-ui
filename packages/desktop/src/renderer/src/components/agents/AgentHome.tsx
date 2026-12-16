import { useId, useLayoutEffect, useRef, useState } from "react";
import type { AgentItem } from "@omp-ui/core/agents/types";
import { useStore } from "../../store";
import { Button, Chip } from "../ui";
import { refOf } from "./actions";
import { AgentDecision } from "./AgentDecision";
import { AgentResponsibilities, ResponsibilityItem } from "./AgentResponsibilities";
import { BudgetSummary, heading, hint, link, row, useHomeAction, when, type HomeProps } from "./HomeControls";
import { HomeConversation } from "./HomeConversation";
import { HomeKnowledge } from "./HomeKnowledge";
import { HomeSettings } from "./HomeSettings";

const tabs = ["Home", "Topics", "Responsibilities", "Activity", "Suggestions", "Memory", "Skills", "Settings"] as const;
type Tab = typeof tabs[number];

function Lifecycle({ agent, page, blocked }: HomeProps & { blocked?: string }) {
  const { run, busy, feedback } = useHomeAction(agent);
  const stop = useHomeAction(agent);
  const [review, setReview] = useState(false);
  const [stopped, setStopped] = useState(false);
  const primary = page.primary?.agentId === agent.agentId && page.primary.hostId === agent.hostId;
  const features = useStore(s => s.state?.agentFeatures?.hostId === agent.hostId ? s.state.agentFeatures
    : s.state?.remoteInstances.find(r => r.agentFeatures?.hostId === agent.hostId)?.agentFeatures);
  const archived = agent.state === "archived";
  const paused = agent.state === "paused";
  return <header className="max-h-[45%] shrink-0 space-y-2 overflow-y-auto px-4 pt-3">
    <div className={row}>
      <span aria-hidden className="grid size-8 shrink-0 place-items-center overflow-hidden rounded-lg bg-iris-wash font-semibold text-iris">{agent.avatar || agent.name.slice(0, 1)}</span>
      <h2 className="min-w-0 truncate text-lg font-semibold">{agent.name}</h2>
      <Chip tone={paused ? "copper" : archived ? "neutral" : "signal"}>{paused ? "Paused" : archived ? "Archived" : "Active"}</Chip>
      <span className="mr-auto text-xs text-ink-dim">{agent.mode === "observe" ? "Observe" : "Act"}{agent.vacation && ", vacation"}</span>
      {archived ? <Button disabled={busy} onClick={() => void run({ kind: "restore" })}>Restore to paused</Button> : <>
        <Button size="xs" disabled={busy} tone={primary ? "iris" : "neutral"} onClick={() => void run({ kind: "setPrimary", ref: primary ? null : refOf(agent) }, page.primaryRevision)}>
          {primary ? "Remove primary" : "Make primary"}
        </Button>
        {paused ? <Button size="xs" disabled={busy || !!blocked} onClick={() => setReview(!review)}>Resume</Button>
          : <Button size="xs" disabled={busy} onClick={() => void run({ kind: "pause" })}>Pause</Button>}
        <Button size="xs" disabled={stop.busy} tone="rose" onClick={async () => {
          if (await stop.run({ kind: "stop" })) { setStopped(true); setReview(false); }
        }}>Emergency stop</Button>
      </>}
    </div>
    {archived && <p className={hint}>Restore to edit or send messages. Automatic work stays paused.</p>}
    {paused && !blocked && <p className={hint}>Automatic work is paused. You can still send direct messages with an available model.</p>}
    {blocked && <p className="text-copper" role="status">{blocked}</p>}
    {features?.pendingStops ? <p className="text-copper" role="status">Stops awaiting confirmation on this host: {features.pendingStops}</p>
      : stopped && paused && <p role="status">Stop confirmed.</p>}
    {feedback}{stop.feedback}
    {review && paused && <div className="max-h-56 space-y-2 overflow-y-auto rounded-md bg-raised p-3">
      <BudgetSummary settings={agent} model={page.models.find(m => m.id === agent.modelId)} />
      <p>Resume future checks only. Missed work won’t run automatically.</p>
      <ul className="list-disc pl-4">
        {page.schedules.map(s => s.agentId === agent.agentId && s.enabled && s.nextAt !== null && s.nextAt <= Date.now() &&
          <li key={s.id}>{s.schedule.kind === "once" ? "Overdue one-off" : "Skipped recurrence"}: {page.items.find(i => i.id === s.itemId)?.summary ?? when(s.nextAt)}</li>)}
        {page.items.map(i => i.agentId === agent.agentId && i.state === "active" && !i.condition && i.nextCheck !== null && i.nextCheck <= Date.now() &&
          !page.schedules.some(s => s.itemId === i.id) && <li key={i.id}>Overdue one-off: {i.summary}</li>)}
      </ul>
      <div className={row}><Button variant="solid" disabled={busy || !!blocked} onClick={async () => {
        if (await run({ kind: "resume" })) { setReview(false); setStopped(false); }
      }}>Resume future work</Button><Button onClick={() => setReview(false)}>Cancel</Button></div>
    </div>}
  </header>;
}

function eventLabel(event: string) {
  if (event === "budget:unknown") return "Usage unknown. The full reservation is still charged.";
  if (event === "budget:unpriced") return "Usage recorded. Cost unknown.";
  const text = event.replace(/([a-z])([A-Z])/g, "$1 $2").replaceAll(":", ": ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function Activity({ agent, page, work, blocked }: HomeProps & { work: (item: AgentItem) => void; blocked?: string }) {
  const entries = page.activity.filter(a => a.agentId === agent.agentId);
  return <section className="space-y-3">
    <h3 className={heading}>Activity</h3>
    {page.decisions.map(d => d.agentId === agent.agentId && <fieldset key={d.id} disabled={agent.state === "archived" || !!blocked} className="min-w-0">
      <AgentDecision decision={d} hostId={agent.hostId} />
    </fieldset>)}
    {!entries.length && <p className={hint}>No activity recorded yet.</p>}
    <ol className="divide-y divide-line">{entries.map(a => {
      const item = a.itemId && page.items.find(i => i.agentId === agent.agentId && i.id === a.itemId);
      return <li key={a.seq} className={`${row} py-2`}>
        <time className="text-xs tabular-nums text-ink-faint">{when(a.at)}</time>
        <span className="select-text">{eventLabel(a.event)}</span>
        {item && <button type="button" className={link} onClick={() => work(item)}>{item.summary}</button>}
      </li>;
    })}</ol>
  </section>;
}

export function AgentHome({ agent, page }: HomeProps) {
  if (agent.hostId !== page.hostId) return null;
  return <Selected key={`${agent.hostId}:${agent.agentId}`} agent={agent} page={page} />;
}

function Selected({ agent, page }: HomeProps) {
  const view = useStore(s => s.agentsView);
  const open = useStore(s => s.openAgents);
  const feature = useStore(s => s.state?.agentFeatures?.hostId === agent.hostId ? s.state.agentFeatures
    : s.state?.remoteInstances.find(r => r.agentFeatures?.hostId === agent.hostId)?.agentFeatures);
  const blocked = feature && feature.isolation !== "verified" ? feature.reason || "The host is checking whether it can run agents safely." : undefined;
  const selected = view?.ref?.hostId === agent.hostId && view.ref.agentId === agent.agentId;
  const threadId = selected && view.threadId && view.threadId !== agent.homeId ? view.threadId : null;
  const suggestions = page.items.filter(i => i.agentId === agent.agentId && i.state === "suggested");
  const [tab, setTab] = useState<Tab>(() => threadId ? "Topics" : selected && view.itemId
    ? suggestions.some(i => i.id === view.itemId) ? "Suggestions" : "Responsibilities" : "Home");
  const previousView = useRef(view);
  useLayoutEffect(() => {
    if (view === previousView.current) return;
    previousView.current = view;
    if (!selected) return;
    if (threadId) setTab("Topics");
    else if (view.threadId === agent.homeId) setTab("Home");
    else if (view.itemId) setTab(suggestions.some(i => i.id === view.itemId) ? "Suggestions" : "Responsibilities");
  }, [agent.homeId, selected, suggestions, threadId, view]);
  const [grant, setGrant] = useState<string | null>(null);
  const [assign, setAssign] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const positions = useRef(new Map<string, number>());
  const id = useId();
  const location = tab === "Topics" && threadId ? threadId : tab;
  useLayoutEffect(() => {
    const node = panel.current;
    if (!node) return;
    if (tab === "Settings" && grant) {
      node.querySelector<HTMLElement>(`[data-grant="${grant}"]`)?.scrollIntoView?.({ block: "center" });
    } else {
      const saved = positions.current.get(location);
      if (saved !== undefined) node.scrollTop = saved;
      else if (tab !== "Home" && !(tab === "Topics" && threadId)) node.scrollTop = 0;
    }
    const save = () => { positions.current.set(location, node.scrollTop); };
    node.addEventListener("scroll", save);
    return () => node.removeEventListener("scroll", save);
  }, [location, tab, threadId, grant]);

  function choose(next: Tab) {
    setAssign(false);
    setGrant(null);
    setTab(next);
    if (next === "Home" && threadId) open({ page: "team", ref: refOf(agent) });
  }
  function navigate(thread: string | null) {
    const home = thread === agent.homeId;
    setTab(home ? "Home" : "Topics");
    open({ page: "team", ref: refOf(agent), threadId: home ? null : thread });
  }
  function work(item: AgentItem | null) {
    setAssign(item === null);
    setTab(item?.state === "suggested" ? "Suggestions" : "Responsibilities");
    open({ page: "team", ref: refOf(agent), itemId: item?.id ?? null });
  }
  return <section aria-label={agent.name} className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-surface text-sm text-ink [overflow-wrap:anywhere]">
    <Lifecycle agent={agent} page={page} blocked={blocked} />
    <div role="tablist" aria-label="Agent sections" className="flex shrink-0 gap-1 overflow-x-auto border-b border-line px-3 pt-2">
      {tabs.map((name, index) => <button key={name} type="button" role="tab" id={`${id}-${name}`} aria-controls={id} aria-selected={tab === name}
        tabIndex={tab === name ? 0 : -1} onClick={() => choose(name)} onKeyDown={e => {
          const to = e.key === "ArrowRight" ? (index + 1) % tabs.length : e.key === "ArrowLeft" ? (index + tabs.length - 1) % tabs.length
            : e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : -1;
          if (to < 0) return;
          e.preventDefault();
          (e.currentTarget.parentElement?.children[to] as HTMLElement)?.focus();
          choose(tabs[to]!);
        }} className={`tap-target shrink-0 border-b-2 px-2 py-2 font-medium ${tab === name ? "border-signal text-ink" : "border-transparent text-ink-dim hover:text-ink"}`}>
        {name}{name === "Suggestions" && suggestions.length > 0 && ` (${suggestions.length})`}
      </button>)}
    </div>
    <div ref={panel} id={id} role="tabpanel" aria-labelledby={`${id}-${tab}`} tabIndex={0} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
      <div className="mx-auto grid min-h-full max-w-3xl grid-cols-1 px-4 pt-4 pb-5">
        {(tab === "Home" || tab === "Topics") && <HomeConversation key={location} agent={agent} page={page} topics={tab === "Topics"} threadId={tab === "Home" ? null : threadId}
          blocked={blocked} navigate={navigate} work={work} settings={grantId => { setGrant(grantId ?? null); setTab("Settings"); }} />}
        {tab === "Responsibilities" && <AgentResponsibilities key={agent.epoch} agent={agent} page={page} initialAssigning={assign} />}
        {tab === "Activity" && <Activity agent={agent} page={page} work={work} blocked={blocked} />}
        {tab === "Suggestions" && <section className="space-y-3"><h3 className={heading}>Suggestions</h3>
          <p className={hint}>{suggestions.length ? "Nothing starts until you accept. Review the source and edit the scope first if needed."
            : "No pending suggestions. Assign work in Responsibilities or ask in Home."}</p>
          {suggestions.map(item => <ResponsibilityItem key={`${item.id}:${agent.epoch}`} agent={agent} page={page} item={item} />)}
        </section>}
        {(tab === "Skills" || tab === "Memory") && <HomeKnowledge key={`${tab}:${agent.epoch}`} skill={tab === "Skills"} agent={agent} page={page} />}
        {tab === "Settings" && <HomeSettings key={agent.epoch} agent={agent} page={page} />}
      </div>
    </div>
  </section>;
}
