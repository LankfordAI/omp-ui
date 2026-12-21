import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { AgentItem } from "@omp-ui/core/agents/types";
import { defaultMarkForAgent } from "@omp-ui/core/agents/templates";
import { cn } from "../../lib/cn";
import { shortModelLabel } from "../../lib/format";
import { useStore } from "../../store";
import { Button, Chip, Dot, ICON_STROKE, IconButton, IconInspect, StarIcon } from "../ui";
import { refOf } from "./actions";
import { AgentInspector, type InspectorPanel } from "./AgentInspector";
import { AgentMark } from "./AgentMark";
import { BudgetSummary, compactField, hint, row, useHomeAction, when, type HomeProps } from "./HomeControls";
import { HomeConversation } from "./HomeConversation";
import { workFor } from "./WorkQueue";

export interface RosterToggleProps {
  open: boolean;
  count: number;
  onToggle: () => void;
}

function IconPanelLeft() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className="size-3.5" {...ICON_STROKE}>
      <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
      <path d="M6 2.5v11" />
    </svg>
  );
}

export function AgentHome({
  agent,
  page,
  rosterToggle,
}: HomeProps & { rosterToggle?: RosterToggleProps }) {
  if (agent.hostId !== page.hostId) return null;
  return <Selected key={`${agent.hostId}:${agent.agentId}`} agent={agent} page={page} rosterToggle={rosterToggle} />;
}

function Selected({
  agent,
  page,
  rosterToggle,
}: HomeProps & { rosterToggle?: RosterToggleProps }) {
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

  const stacked = containerWidth < 680;
  const [topicsOpen, setTopicsOpen] = useState<boolean>(() => !!threadId);
  const [inspectorPanel, setInspectorPanel] = useState<InspectorPanel>(() => view?.panel ?? "overview");
  const [inspectorOpen, setInspectorOpen] = useState<boolean>(() => !!view?.panel || !!view?.itemId);
  const [showResponsibilities, setShowResponsibilities] = useState<boolean>(() => !!view?.itemId);

  const { run, busy, feedback } = useHomeAction(agent);
  const stop = useHomeAction(agent);
  const [review, setReview] = useState(false);
  const [stopped, setStopped] = useState(false);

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
  function openSettingsPanel(grantId?: string) {
    setInspectorPanel(grantId ? "connections" : "settings");
    setInspectorOpen(true);
  }
  function openConnectionsPanel() {
    setInspectorPanel("connections");
    setInspectorOpen(true);
  }
  function handleSelectPanel(panel: InspectorPanel) {
    if (!stacked && inspectorOpen && inspectorPanel === panel) {
      setInspectorOpen(false);
      return;
    }
    setShowResponsibilities(false);
    setInspectorPanel(panel);
    setInspectorOpen(true);
  }

  const primary = page.primary?.agentId === agent.agentId && page.primary.hostId === agent.hostId;
  const prof = page.profiles?.find((p) => p.agentId === agent.agentId);
  const fallback = defaultMarkForAgent(agent.agentId, agent.name);
  const markProfile = prof ?? { mark: fallback.mark, accent: fallback.accent, imageDigest: null };
  const archived = agent.state === "archived";
  const paused = agent.state === "paused";
  const model = page.models.find((m) => m.id === agent.modelId);
  const modelDisplay = model ? (model.name ?? model.model) : agent.modelId ? shortModelLabel(agent.modelId) : null;

  const agentRows = workFor(page).filter((w) => w.owner?.agentId === agent.agentId);
  const needsAttention = agentRows.filter((w) => w.pending || w.item?.state === "blocked" || w.item?.state === "unknown");
  const agentStatus: "working" | "waiting" | "paused" | "idle" = paused
    ? "paused"
    : needsAttention.length > 0
      ? "waiting"
      : agentRows.some((w) => !w.closed && w.item?.state === "active")
        ? "working"
        : "idle";

  const hasHeaderNotices = archived || (paused && !blocked) || !!blocked || !!feature?.pendingStops || (stopped && paused) || !!feedback || !!stop.feedback || (review && paused);

  return (
    <section
      ref={containerRef}
      aria-label={agent.name}
      className="stage-surface flex h-full min-h-0 min-w-0 flex-1 flex-col text-sm text-ink [overflow-wrap:anywhere]"
    >
      <header className="shrink-0 border-b border-line bg-surface/90">
        <div className="flex flex-wrap items-center gap-2.5 px-4 py-2">
          {rosterToggle && !rosterToggle.open && (
            <IconButton
              label={`Show team roster (${rosterToggle.count})`}
              onClick={rosterToggle.onToggle}
            >
              <IconPanelLeft />
            </IconButton>
          )}
          <AgentMark profile={markProfile} size={28} busy={agentStatus === "working"} decorative hostId={agent.hostId} status={agentStatus} />
          <div className="mr-auto min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="min-w-0 truncate font-display text-base font-semibold leading-tight text-ink">{agent.name}</h2>
              <Chip tone={paused ? "copper" : archived ? "neutral" : "signal"}>
                {paused ? "Paused" : archived ? "Archived" : "Active"}
              </Chip>
              <span className="text-xs text-ink-dim">
                {agent.mode === "observe" ? "Observe" : "Act"}{agent.vacation ? " · Vacation" : ""}
              </span>
              {modelDisplay && (
                <button
                  type="button"
                  onClick={() => openSettingsPanel()}
                  className="hidden truncate rounded border border-line-soft bg-sunken/70 px-1.5 py-px font-mono text-[11px] text-ink-dim hover:border-line hover:text-ink sm:inline-block"
                  title="Configure model in Settings"
                >
                  {modelDisplay}
                </button>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <div
              role="group"
              aria-label="Conversation view"
              className="inline-flex items-center gap-0.5 rounded-[7px] border border-line bg-sunken p-0.5"
            >
              <button
                type="button"
                aria-pressed={!topicsOpen && !threadId}
                onClick={() => { setTopicsOpen(false); navigateThread(agent.homeId); }}
                className={cn(
                  "tab-label rounded-[5px] px-2.5 py-0.5 transition-colors",
                  !topicsOpen && !threadId
                    ? "bg-overlay text-ink ring-1 ring-line"
                    : "text-ink-dim hover:text-ink",
                )}
              >
                Home
              </button>
              <button
                type="button"
                aria-pressed={topicsOpen || !!threadId}
                onClick={() => setTopicsOpen(!topicsOpen)}
                className={cn(
                  "tab-label rounded-[5px] px-2.5 py-0.5 transition-colors",
                  topicsOpen || !!threadId
                    ? "bg-overlay text-ink ring-1 ring-line"
                    : "text-ink-dim hover:text-ink",
                )}
              >
                Topics
              </button>
            </div>

            {topics.length > 0 && (
              <label className="flex min-w-0 items-center">
                <span className="sr-only">Topic</span>
                <select
                  aria-label="Conversation topic"
                  value={threadId ?? ""}
                  onChange={(e) => navigateThread(e.target.value || agent.homeId)}
                  className={cn(compactField, "max-w-44")}
                >
                  <option value="">Home conversation</option>
                  {topics.map((t) => (
                    <option key={t.id} value={t.id}>Topic: {t.title}</option>
                  ))}
                </select>
              </label>
            )}

            <span aria-hidden className="mx-0.5 hidden h-4 w-px bg-line sm:inline-block" />

            {archived ? (
              <Button size="xs" variant="solid" disabled={busy} onClick={() => void run({ kind: "restore" })}>
                Restore to paused
              </Button>
            ) : (
              <>
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={busy}
                  tone={primary ? "iris" : "neutral"}
                  aria-label={primary ? "Remove primary" : "Make primary"}
                  onClick={() => void run({ kind: "setPrimary", ref: primary ? null : refOf(agent) }, page.primaryRevision)}
                >
                  <StarIcon filled={primary} className="size-3.5" />
                  <span className="hidden md:inline">{primary ? "Remove primary" : "Make primary"}</span>
                </Button>
                {paused ? (
                  <Button size="xs" disabled={busy || !!blocked} onClick={() => setReview(!review)}>Resume</Button>
                ) : (
                  <Button size="xs" disabled={busy} onClick={() => void run({ kind: "pause" })}>Pause</Button>
                )}
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={stop.busy}
                  tone="rose"
                  onClick={async () => {
                    if (await stop.run({ kind: "stop" })) { setStopped(true); setReview(false); }
                  }}
                >
                  Emergency stop
                </Button>
              </>
            )}

            {stacked && (
              <IconButton
                label={inspectorOpen ? "Close inspector" : "Open inspector"}
                pressed={inspectorOpen}
                onClick={() => setInspectorOpen(!inspectorOpen)}
              >
                <IconInspect />
              </IconButton>
            )}
          </div>
        </div>

        {hasHeaderNotices && (
          <div className="max-h-60 space-y-2 overflow-y-auto border-t border-line-soft bg-sunken/50 px-4 py-2 text-xs">
            {archived && <p className={hint}>Restore to edit or send messages. Automatic work stays paused.</p>}
            {paused && !blocked && <p className={hint}>Automatic work is paused. You can still send direct messages with an available model.</p>}
            {blocked && <p className="text-copper" role="status">{blocked}</p>}
            {feature?.pendingStops ? (
              <p className="text-copper" role="status">Stops awaiting confirmation on this host: {feature.pendingStops}</p>
            ) : (
              stopped && paused && <p className="text-signal" role="status">Stop confirmed.</p>
            )}
            {feedback}{stop.feedback}
            {review && paused && (
              <div className="space-y-2.5 rounded-lg border border-line bg-surface p-3">
                <BudgetSummary settings={agent} model={model} />
                <p className="text-ink-mid">Resume future checks only. Missed work won’t run automatically.</p>
                <ul className="list-disc space-y-1 pl-4 text-ink-dim">
                  {page.schedules.map(s => s.agentId === agent.agentId && s.enabled && s.nextAt !== null && s.nextAt <= Date.now() &&
                    <li key={s.id}>{s.schedule.kind === "once" ? "Overdue one-off" : "Skipped recurrence"}: {page.items.find(i => i.id === s.itemId)?.summary ?? when(s.nextAt)}</li>)}
                  {page.items.map(i => i.agentId === agent.agentId && i.state === "active" && !i.condition && i.nextCheck !== null && i.nextCheck <= Date.now() &&
                    !page.schedules.some(s => s.itemId === i.id) && <li key={i.id}>Overdue one-off: {i.summary}</li>)}
                </ul>
                <div className={row}>
                  <Button size="xs" variant="solid" disabled={busy || !!blocked} onClick={async () => {
                    if (await run({ kind: "resume" })) { setReview(false); setStopped(false); }
                  }}>
                    Resume future work
                  </Button>
                  <Button size="xs" variant="ghost" onClick={() => setReview(false)}>Cancel</Button>
                </div>
              </div>
            )}
          </div>
        )}

        {needsAttention.length > 0 && !inspectorOpen && (
          <div className="flex items-center gap-2 border-t border-copper-dim/35 bg-copper-wash/25 px-4 py-1.5 text-xs">
            <Dot tone="copper" />
            <span className="min-w-0 flex-1 truncate text-ink-mid">
              <strong className="font-medium text-ink">Responsibilities:</strong>{" "}
              {needsAttention.length === 1
                ? `${needsAttention[0]!.summary} needs attention.`
                : `${needsAttention.length} items need attention.`}
            </span>
            <Button
              size="xs"
              variant="ghost"
              tone="copper"
              onClick={() => {
                setInspectorPanel("overview");
                setShowResponsibilities(false);
                setInspectorOpen(true);
              }}
            >
              Review
            </Button>
          </div>
        )}
      </header>

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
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
            openConnections={openConnectionsPanel}
          />
        </div>
        <AgentInspector
          agent={agent}
          page={page}
          open={inspectorOpen}
          panel={inspectorPanel}
          onSelectPanel={handleSelectPanel}
          onClose={() => setInspectorOpen(false)}
          blocked={blocked}
          sheet={stacked}
          showResponsibilities={showResponsibilities}
          onToggleResponsibilities={setShowResponsibilities}
        />
      </div>
    </section>
  );
}
