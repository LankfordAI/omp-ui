import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { AgentItem } from "@omp-ui/core/agents/types";
import { defaultMarkForAgent } from "@omp-ui/core/agents/templates";
import { useStore } from "../../store";
import { Button, Chip } from "../ui";
import { refOf } from "./actions";
import { AgentInspector, type InspectorPanel } from "./AgentInspector";
import { AgentMark } from "./AgentMark";
import { BudgetSummary, hint, row, useHomeAction, when, type HomeProps } from "./HomeControls";
import { HomeConversation } from "./HomeConversation";

function Lifecycle({ agent, page, blocked }: HomeProps & { blocked?: string }) {
  const { run, busy, feedback } = useHomeAction(agent);
  const stop = useHomeAction(agent);
  const [review, setReview] = useState(false);
  const [stopped, setStopped] = useState(false);
  const primary = page.primary?.agentId === agent.agentId && page.primary.hostId === agent.hostId;
  const features = useStore(s => s.state?.agentFeatures?.hostId === agent.hostId ? s.state.agentFeatures
    : s.state?.remoteInstances.find(r => r.agentFeatures?.hostId === agent.hostId)?.agentFeatures);
  const prof = page.profiles?.find((p) => p.agentId === agent.agentId);
  const fallback = defaultMarkForAgent(agent.agentId, agent.name);
  const markProfile = prof ?? { mark: fallback.mark, accent: fallback.accent, imageDigest: null };
  const archived = agent.state === "archived";
  const paused = agent.state === "paused";
  return <header className="max-h-[45%] shrink-0 space-y-2 overflow-y-auto border-b border-line px-4 py-3">
    <div className={row}>
      <AgentMark profile={markProfile} size={36} busy={false} decorative hostId={agent.hostId} />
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
  const topics = page.threads.filter((t) => t.agentId === agent.agentId && t.kind === "topic");

  const containerRef = useRef<HTMLElement>(null);
  const [containerWidth, setContainerWidth] = useState(1100);
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    setContainerWidth(el.clientWidth || 1100);
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (typeof w === "number" && w > 0) setContainerWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const wide = containerWidth >= 1050;
  const stacked = containerWidth < 680;
  const [topicsOpen, setTopicsOpen] = useState<boolean>(() => !!threadId);
  const [inspectorPanel, setInspectorPanel] = useState<InspectorPanel>(() => view?.panel ?? "overview");
  const [inspectorOpen, setInspectorOpen] = useState<boolean>(() => wide || !!view?.panel || !!view?.itemId);
  const [showResponsibilities, setShowResponsibilities] = useState<boolean>(() => !!view?.itemId);

  const previousView = useRef(view);
  useLayoutEffect(() => {
    if (view === previousView.current) return;
    previousView.current = view;
    if (!selected) return;
    if (view.panel) {
      setInspectorPanel(view.panel);
      setInspectorOpen(true);
    } else if (view.itemId) {
      setInspectorPanel("overview");
      setShowResponsibilities(true);
      setInspectorOpen(true);
    }
  }, [selected, view]);

  function navigateThread(thread: string | null) {
    const home = !thread || thread === agent.homeId;
    setTopicsOpen(!home);
    open({ page: "team", ref: refOf(agent), threadId: home ? null : thread });
  }
  function openWork(item: AgentItem | null) {
    setInspectorPanel("overview");
    setShowResponsibilities(true);
    setInspectorOpen(true);
    open({ page: "team", ref: refOf(agent), itemId: item?.id ?? null });
  }
  function openSettingsPanel() {
    setInspectorPanel("connections");
    setInspectorOpen(true);
  }

  const showSideInspector = wide || inspectorOpen;

  return (
    <section
      ref={containerRef}
      aria-label={agent.name}
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-surface text-sm text-ink [overflow-wrap:anywhere]"
    >
      <Lifecycle agent={agent} page={page} blocked={blocked} />
      <div className="flex shrink-0 items-center gap-2 border-b border-line bg-surface px-4 py-1.5">
        <Button
          size="xs"
          variant={!topicsOpen && !threadId ? "solid" : "ghost"}
          onClick={() => { setTopicsOpen(false); navigateThread(agent.homeId); }}
        >
          Home
        </Button>
        <Button
          size="xs"
          variant={topicsOpen || !!threadId ? "solid" : "ghost"}
          onClick={() => setTopicsOpen(!topicsOpen)}
        >
          Topics
        </Button>
        {topics.length > 0 && (
          <label className="flex min-w-0 items-center gap-1.5 text-xs text-ink-dim">
            <span className="sr-only">Topic</span>
            <select
              aria-label="Conversation topic"
              value={threadId ?? ""}
              onChange={(e) => navigateThread(e.target.value || agent.homeId)}
              className="max-w-52 rounded-md border border-line bg-void px-2 py-1 text-xs text-ink"
            >
              <option value="">Home conversation</option>
              {topics.map((t) => (
                <option key={t.id} value={t.id}>Topic: {t.title}</option>
              ))}
            </select>
          </label>
        )}
        <Button
          size="xs"
          variant="ghost"
          className="ml-auto"
          aria-pressed={showSideInspector}
          onClick={() => setInspectorOpen(!showSideInspector)}
        >
          {showSideInspector ? "Hide overview" : "Overview"}
        </Button>
      </div>

      <div className={stacked ? "flex min-h-0 flex-1 flex-col overflow-hidden" : "flex min-h-0 flex-1 overflow-hidden"}>
        {(!stacked || !inspectorOpen) && (
          <div className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain">
            <div className="mx-auto grid min-h-full max-w-3xl grid-cols-1 px-4 pt-4 pb-5">
              <HomeConversation
                key={topicsOpen ? (threadId ?? "topics") : "home"}
                agent={agent}
                page={page}
                topics={topicsOpen || !!threadId}
                threadId={threadId}
                blocked={blocked}
                navigate={navigateThread}
                work={openWork}
                settings={openSettingsPanel}
              />
            </div>
          </div>
        )}
        {showSideInspector && (
          <AgentInspector
            agent={agent}
            page={page}
            panel={inspectorPanel}
            onSelectPanel={setInspectorPanel}
            onClose={wide ? undefined : () => setInspectorOpen(false)}
            blocked={blocked}
            sheet={stacked}
            showResponsibilities={showResponsibilities}
            onToggleResponsibilities={setShowResponsibilities}
          />
        )}
      </div>
    </section>
  );
}
