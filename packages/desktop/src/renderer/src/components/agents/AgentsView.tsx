import { useEffect, useMemo, useState } from "react";
import type { AgentPage, AgentRef, AgentSummary } from "@omp-ui/core/agents/types";
import { cn } from "../../lib/cn";
import { useCompactShell } from "../../lib/responsive";
import { useStore } from "../../store";
import type { AgentsViewState } from "../../store/slices/agents";
import { useAgentAttention } from "../sidebar-agent-attention";
import { Button, ConfirmDialog, Empty, IconButton, IconClose, IconPlus } from "../ui";
import { agentCommand, refOf } from "./actions";
import { AgentHome } from "./AgentHome";
import { AgentOnboarding } from "./AgentOnboarding";
import { BriefingView } from "./BriefingView";
import { allWork, ScrollPane, workFor, WorkQueue } from "./WorkQueue";

const destinations = { briefing: "Briefing", queue: "Work queue", team: "Team" } as const;

export function AgentsView() {
  const view = useStore((s) => s.agentsView);
  const hostId = useStore((s) => s.agentsHostId);
  const local = useStore((s) => s.state?.agentFeatures);
  const remotes = useStore((s) => s.state?.remoteInstances);
  const page = useStore((s) => s.agentsPage);
  const byHost = useStore((s) => s.agentsByHost);
  const lastSeen = useStore((s) => hostId && s.agentsLastSeen[hostId]);
  const loading = useStore((s) => s.agentsLoading);
  const error = useStore((s) => s.agentsError);
  const refresh = useStore((s) => s.refreshAgents);
  const open = useStore((s) => s.openAgents);
  const close = useStore((s) => s.closeAgents);
  const attention = useAgentAttention();
  if (!view || !local || !hostId) return null;

  const hosts = new Map([[local.hostId, "This host"]]);
  let features = hostId === local.hostId ? local : undefined;
  for (const remote of remotes ?? []) {
    const id = remote.agentFeatures?.hostId;
    if (!id || id === local.hostId || remote.status !== "joined") continue;
    if (id === hostId) features = remote.agentFeatures;
    if (byHost[id] || (remote.agentsProtocol === 1 && remote.persistentAgentsEnabled)) hosts.set(id, remote.nickname || id);
  }
  for (const id of Object.keys(byHost)) if (!hosts.has(id)) hosts.set(id, id);
  if (!hosts.has(hostId)) hosts.set(hostId, "Offline host");
  const primary = byHost[local.hostId]?.primary ?? null;
  const base = byHost[hostId];
  const other = attention.find((entry) => entry.hostId !== hostId);
  const ready = page?.hostId === hostId && !!base;
  return (
    <section aria-label="Agents" className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-void text-sm text-ink">
      <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-surface px-3 py-2">
        <h1 className="font-display text-lg font-semibold">Agents</h1>
        <select aria-label="Agent host" value={hostId} className="max-w-48 min-w-0 flex-1 rounded-md border border-line-strong bg-sunken px-2 py-1.5 pointer-coarse:min-h-11"
          onChange={(e) => {
            const id = e.target.value;
            open({ page: view.page === "briefing" && primary?.hostId !== id ? "queue" : view.page }, id);
          }}>
          {[...hosts].map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
        <div className="ml-auto flex items-center gap-1">
          {loading && <span role="status" className="sr-only">Refreshing agents…</span>}
          {ready && page.agents.length > 0 && <StopAll key={hostId} hostId={hostId} name={hosts.get(hostId)!} pending={features?.pendingStops ?? 0} />}
          <IconButton label="Close Agents" onClick={close}><IconClose /></IconButton>
        </div>
      </header>
      {other && (
        <button type="button" className="shrink-0 truncate border-b border-line px-4 py-2 text-left text-copper hover:underline"
          onClick={() => open({ page: "queue", itemId: "decision" in other ? other.decision.itemId : other.failure.id }, other.hostId)}>
          {"decision" in other ? "Decision needed" : "Urgent failure"} on {hosts.get(other.hostId)}
        </button>
      )}
      {ready ? (
        <Workspace key={hostId} view={view} page={page} base={base} primaryRef={primary} />
      ) : (
        <div className="grid min-h-0 flex-1 place-items-center overflow-auto" role="status">
          {loading && !error ? <p>Loading agents…</p> : (
            <Empty title={error ?? "Host offline"}
              hint={lastSeen ? `Last connected ${new Date(lastSeen).toLocaleString()}. Reconnect to view work.` : "Connect to this host to view work."}
              action={<Button onClick={() => void refresh(hostId)} disabled={loading}>Refresh</Button>} />
          )}
        </div>
      )}
    </section>
  );
}

function Workspace({ page, base, view, primaryRef }: { page: AgentPage; base: AgentPage; view: AgentsViewState; primaryRef: AgentRef | null }) {
  const open = useStore((s) => s.openAgents);
  const close = useStore((s) => s.closeAgents);
  const compact = useCompactShell();
  const [adding, setAdding] = useState<AgentsViewState | null>(null);
  const [positions] = useState(() => new Map<string, number>());
  const [filter, setFilter] = useState(allWork);
  const [trail, setTrail] = useState<AgentsViewState[]>([]);
  const [lastItem, setLastItem] = useState<string | null>(null);
  const [lastAgent, setLastAgent] = useState<AgentRef | null>(null);
  const [now, tick] = useState(Date.now);
  // Team details are scoped to one agent; notices and the roster must still
  // cover the whole host and keep their order as the selection changes.
  const rows = useMemo(() => workFor(base), [base, now]);
  useEffect(() => {
    const timer = window.setTimeout(() => tick(Date.now()), Math.max(1, Math.min(60_000, (rows[0]?.pending?.expiresAt ?? Infinity) - Date.now())));
    return () => window.clearTimeout(timer);
  }, [rows]);
  useEffect(() => {
    if (view.page === "queue") setLastItem(view.itemId);
    if (view.page === "team") setLastAgent(view.ref);
  }, [view]);
  const primary = primaryRef?.hostId === page.hostId ? base.agents.find((a) => a.agentId === primaryRef.agentId && a.state !== "archived") : null;
  const agent = view.page === "team" && view.ref?.hostId === page.hostId ? page.agents.find((a) => a.agentId === view.ref?.agentId) : null;
  const empty = !page.agents.length;
  const onboarding = adding === view || empty;
  const detail = view.page === "team" ? !!view.ref : view.page === "queue" && !!view.itemId;
  const previous = trail.at(-1);
  const needsBack = !onboarding && (previous || (compact && detail));
  const shown = view.page === "briefing" && primary ? rows[0]?.pending?.itemId : view.itemId;
  const notice = rows.find((row) => row.id !== shown && row.urgent && (row.item?.state === "blocked" || row.item?.state === "unknown"))
    ?? rows.find((row) => row.id !== shown && (row.pending || row.urgent));
  const showNotice = notice && !onboarding;

  function navigate(destination: AgentsViewState["page"]) {
    setAdding(null);
    setTrail([]);
    if (destination === "briefing") open({ page: destination }, primaryRef?.hostId ?? page.hostId);
    else if (destination === "team") {
      const ref = lastAgent ?? (!compact && base.agents[0] ? refOf(base.agents[0]) : null);
      open({ page: destination, ref }, page.hostId);
    } else open({ page: destination, itemId: lastItem }, page.hostId);
  }
  function back() {
    if (previous) setTrail(trail.slice(0, -1));
    open(previous ?? { page: view.page }, page.hostId);
  }
  function openAgent(selected: AgentSummary) {
    if (view.page !== "team") setTrail([...trail, view]);
    open({ page: "team", ref: refOf(selected) }, page.hostId);
  }
  function openItem(itemId: string) {
    if (view.page !== "queue") setTrail([...trail, view]);
    open({ page: "queue", itemId }, page.hostId);
  }
  function roster(rail: boolean) {
    return (
      <ScrollPane positions={positions} name={rail ? "rail" : "roster"} label="Agent roster"
        className={cn("bg-sunken p-2", compact ? "flex-1" : rail ? "w-1/4 max-w-64 border-l border-line" : "w-[30%] max-w-xs border-r border-line")}>
        {rail && <h3 className="px-2 py-3 font-display text-base font-semibold">Team</h3>}
        {base.agents.map((a) => (
          <button type="button" key={a.agentId} onClick={() => openAgent(a)} aria-current={a.agentId === agent?.agentId ? "true" : undefined}
            className={cn("flex w-full items-start gap-2 rounded-md p-2 text-left hover:bg-hover", a.agentId === agent?.agentId && "bg-raised")}>
            <span aria-hidden className="grid size-8 shrink-0 place-items-center overflow-hidden rounded-full bg-overlay font-semibold text-ink-mid">
              {a.avatar || a.name.slice(0, 1)}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate font-semibold text-ink">{a.name}</span>
              <span className="block text-xs text-ink-dim">
                {primary === a && <span className="mr-2 text-signal">Primary</span>}
                {a.state}{a.vacation && ", Vacation"}
              </span>
              {!rail && <span className="mt-1 line-clamp-2 text-xs text-ink-mid [overflow-wrap:anywhere]">{a.purpose}</span>}
            </span>
          </button>
        ))}
      </ScrollPane>
    );
  }

  return (
    <>
      {!empty && (
        <nav aria-label="Agents workspace" className="flex shrink-0 items-center gap-1 border-b border-line bg-surface px-2">
          {(Object.keys(destinations) as AgentsViewState["page"][]).map((key) => (
            <button key={key} type="button" onClick={() => navigate(key)} aria-current={!onboarding && key === view.page ? "page" : undefined}
              className={cn("border-b-2 px-2 py-2 font-medium hover:text-ink", !onboarding && view.page === key ? "border-signal text-ink" : "border-transparent text-ink-dim")}>
              {destinations[key]}
            </button>
          ))}
          <Button className="ml-auto" variant="ghost" aria-label="Add agent" onClick={() => setAdding(view)}><IconPlus />{!compact && "Add agent"}</Button>
        </nav>
      )}
      {(needsBack || showNotice) && (
        <div className="flex shrink-0 items-center gap-2 border-b border-line px-2 py-1">
          {needsBack && <Button variant="ghost" onClick={back}>Back to {destinations[previous?.page ?? view.page]}</Button>}
          {showNotice && (
            <button type="button" onClick={() => openItem(notice.id)} className={cn("min-w-0 flex-1 truncate px-2 py-1 text-left hover:underline", notice.pending ? "text-copper" : "text-rose")}>
              {notice.pending ? "Decision needed" : "Urgent"}: {notice.summary}
            </button>
          )}
        </div>
      )}
      {onboarding ? (
        <AgentOnboarding onClose={() => { if (empty) close(); else setAdding(null); }} />
      ) : view.page === "briefing" ? (
        primary ? (
          <BriefingView page={base} primary={primary} rows={rows} positions={positions} rail={!compact && roster(true)} openAgent={openAgent} openItem={openItem} />
        ) : (
          <Empty title={primaryRef ? "Primary agent unavailable" : "Choose a primary agent for briefings"}
            hint="Open an agent in Team to set your primary. Work and decisions are always available in the queue."
            action={<Button onClick={() => navigate("team")}>Open Team</Button>} />
        )
      ) : view.page === "queue" ? (
        <WorkQueue page={page} rows={rows} filter={filter} changeFilter={setFilter} itemId={view.itemId}
          pick={(itemId) => open({ page: "queue", itemId }, page.hostId)} openAgent={openAgent} compact={compact} positions={positions} />
      ) : (
        <div className="flex min-h-0 min-w-0 flex-1">
          {(!compact || !view.ref) && roster(false)}
          {agent ? <AgentHome key={agent.agentId} agent={agent} page={page} />
            : (!compact || view.ref) && <Empty title={view.ref ? "Agent unavailable" : "Select an agent"} />}
        </div>
      )}
    </>
  );
}

function StopAll({ hostId, name, pending }: { hostId: string; name: string; pending: number }) {
  const submit = useStore((s) => s.submitAgent);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  async function stop() {
    setBusy(true);
    try {
      const receipt = await submit(agentCommand(null, { kind: "stopAll" }, 0), hostId);
      const accepted = receipt.status === "accepted" || receipt.status === "duplicate";
      const stopped = useStore.getState().agentsByHost[hostId]?.agents.every((a) => a.state !== "active");
      setResult(accepted ? stopped ? "Stop confirmed" : "Stop requested" : receipt.reason ?? "Stop not confirmed");
    } catch {
      setResult("Stop not confirmed");
    } finally {
      setBusy(false);
      setConfirm(false);
    }
  }
  return (
    <>
      {(result || pending > 0) && <span role="status" className="max-w-36 text-xs text-copper [overflow-wrap:anywhere]">{pending > 0 ? `${pending} stops pending` : result}</span>}
      <Button tone="rose" variant="ghost" onClick={() => setConfirm(true)}>Stop all</Button>
      {confirm && (
        <ConfirmDialog kicker={name} title="Stop all agents on this host?" tone="rose" onClose={() => { if (!busy) setConfirm(false); }}
          actions={<>
            <Button disabled={busy} onClick={() => setConfirm(false)}>Cancel</Button>
            <Button disabled={busy} tone="rose" variant="solid" onClick={() => void stop()}>{busy ? "Stopping…" : "Stop agents"}</Button>
          </>}>
          This pauses agents and requests a stop for their workers. Independent sessions and routines continue.
        </ConfirmDialog>
      )}
    </>
  );
}
