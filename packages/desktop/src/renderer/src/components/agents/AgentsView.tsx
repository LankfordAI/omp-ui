import { useEffect, useMemo, useState } from "react";
import type { AgentPage, AgentRef, AgentSummary } from "@omp-ui/core/agents/types";
import { cn } from "../../lib/cn";
import { useCompactShell, useRemoteSurface } from "../../lib/responsive";
import { useStore } from "../../store";
import { agentRoutes, type AgentsViewState } from "../../store/slices/agents";
import { useAgentAttention } from "../sidebar-agent-attention";
import { Button, ConfirmDialog, Empty, IconButton, IconClose, IconPlus } from "../ui";
import { agentCommand, refOf } from "./actions";
import { defaultMarkForAgent } from "@omp-ui/core/agents/templates";
import { AgentCatalogProvider } from "./AgentModelControl";
import { AgentCreate } from "./AgentCreate";
import { AgentHome } from "./AgentHome";
import { AgentOnboarding } from "./AgentOnboarding";
import { AgentMark } from "./AgentMark";
import { AgentWelcome } from "./AgentWelcome";
import { BriefingView } from "./BriefingView";
import { TemplateBrowser } from "./TemplateBrowser";
import { allWork, ScrollPane, workFor, WorkQueue } from "./WorkQueue";

const destinations = { briefing: "Briefing", queue: "Work queue", team: "Team", catalog: "Templates", create: "Create" } as const;
const navDestinations: Array<"briefing" | "queue" | "team" | "catalog"> = ["briefing", "queue", "team", "catalog"];

export function AgentsView() {
  const view = useStore((s) => s.agentsView);
  const hostId = useStore((s) => s.agentsHostId);
  const state = useStore((s) => s.state);
  const local = state?.agentFeatures;
  const page = useStore((s) => s.agentsPage);
  const byHost = useStore((s) => s.agentsByHost);
  const seen = useStore((s) => s.agentsLastSeen);
  const loading = useStore((s) => s.agentsLoading);
  const error = useStore((s) => s.agentsError);
  const refresh = useStore((s) => s.refreshAgents);
  const open = useStore((s) => s.openAgents);
  const close = useStore((s) => s.closeAgents);
  const attention = useAgentAttention();
  if (!view || !local || !hostId || !state?.persistentAgentsEnabled) return null;

  const routes = agentRoutes(state);
  const lastSeen = seen[hostId];
  const primary = byHost[local.hostId]?.primary ?? null;
  const hosts = new Map<string, StopHost>();
  const unidentified: string[] = [];
  function add(id: string, name: string, pending = 0) {
    hosts.set(id, { id, name, instance: routes.get(id), pending });
  }
  add(local.hostId, "This host", local.pendingStops);
  for (const remote of state.remoteInstances) {
    const id = remote.agentFeatures?.hostId;
    if (!id) {
      if (remote.persistentAgentsEnabled) unidentified.push(remote.nickname || remote.id);
      continue;
    }
    if (id === local.hostId || (routes.has(id) && routes.get(id) !== remote.id)) continue;
    if (remote.persistentAgentsEnabled || seen[id] || byHost[id] || remote.status !== "joined") {
      add(id, remote.nickname || id, remote.agentFeatures?.pendingStops);
    }
  }
  for (const id of [...Object.keys(seen), ...Object.keys(byHost), hostId, primary?.hostId]) {
    if (id && !hosts.has(id)) add(id, `Host ${id.slice(0, 8)}`);
  }
  const base = byHost[hostId];
  const other = attention.find((entry) => entry.hostId !== hostId && routes.has(entry.hostId));
  const ready = routes.has(hostId) && page?.hostId === hostId && base?.hostId === hostId;
  return (
    <section aria-label="Agents" className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-void text-sm text-ink">
      <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-surface px-3 py-2">
        <h1 className="font-display text-lg font-semibold">Agents</h1>
        <select aria-label="Agent host" value={hostId} className="max-w-48 min-w-0 flex-1 rounded-md border border-line-strong bg-sunken px-2 py-1.5 pointer-coarse:min-h-11"
          onChange={(e) => {
            const id = e.target.value;
            open({ page: view.page === "briefing" && primary?.hostId !== id ? "queue" : view.page }, id);
          }}>
          {[...hosts.values()].map(({ id, name, instance }) => <option key={id} value={id}>{name}{instance === undefined && " (offline)"}</option>)}
        </select>
        {loading && <span role="status" className="sr-only">Refreshing agents…</span>}
        <StopAll key={local.hostId} hosts={hosts} unidentified={unidentified} />
        <IconButton label="Close Agents" onClick={close}><IconClose /></IconButton>
      </header>
      {other && (
        <button type="button" className="shrink-0 truncate border-b border-line px-4 py-2 text-left text-copper hover:underline"
          onClick={() => open({ page: "queue", itemId: "decision" in other ? other.decision.itemId : other.failure.id }, other.hostId)}>
          {"decision" in other ? "Decision needed" : "Urgent failure"} on {hosts.get(other.hostId)?.name}
        </button>
      )}
      {ready ? (
        <AgentCatalogProvider key={hostId} hostId={hostId} ompModelCount={base.ompModelCount}>
          <Workspace view={view} page={page} base={base} primaryRef={primary} />
        </AgentCatalogProvider>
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
  const remoteSurface = useRemoteSurface();
  const compact = useCompactShell() || remoteSurface;
  const [createMode, setCreateMode] = useState<"scratch" | "learn" | "import">("scratch");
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
  const features = useStore((s) =>
    s.state?.agentFeatures?.hostId === page.hostId
      ? s.state.agentFeatures
      : s.state?.remoteInstances.find((r) => r.agentFeatures?.hostId === page.hostId)?.agentFeatures,
  );
  const workspaceV1 = features?.workspaceVersion === 1;
  const primary = primaryRef?.hostId === page.hostId ? base.agents.find((a) => a.agentId === primaryRef.agentId && a.state !== "archived") : null;
  const agent = view.page === "team" && view.ref?.hostId === page.hostId ? page.agents.find((a) => a.agentId === view.ref?.agentId) : null;
  const empty = !base.agents.length;
  const [onboardingPinned, setOnboardingPinned] = useState(false);
  const welcome = (empty || onboardingPinned) && view.page !== "catalog" && view.page !== "create";
  const detail = view.page === "team" ? !!view.ref : view.page === "queue" && !!view.itemId;
  const previous = trail.at(-1);
  const needsBack = !welcome && (previous || (compact && detail));
  const shown = view.page === "briefing" && primary ? rows[0]?.pending?.itemId : view.itemId;
  const notice = rows.find((row) => row.id !== shown && row.urgent && (row.item?.state === "blocked" || row.item?.state === "unknown"))
    ?? rows.find((row) => row.id !== shown && (row.pending || row.urgent));
  const showNotice = notice && !welcome;

  function navigate(destination: AgentsViewState["page"]) {
    setTrail([]);
    if (destination === "briefing") open({ page: destination }, primaryRef?.hostId ?? page.hostId);
    else if (destination === "team") {
      const ref = lastAgent ?? (!compact && base.agents[0] ? refOf(base.agents[0]) : null);
      open({ page: destination, ref }, page.hostId);
    } else if (destination === "catalog" || destination === "create") {
      open({ page: destination }, page.hostId);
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
        {base.agents.map((a) => {
          const prof = base.profiles?.find((p) => p.agentId === a.agentId);
          const fallback = defaultMarkForAgent(a.agentId, a.name);
          const markProfile = prof ?? { mark: fallback.mark, accent: fallback.accent, imageDigest: null };
          return (
            <button type="button" key={a.agentId} onClick={() => openAgent(a)} aria-current={a.agentId === agent?.agentId ? "true" : undefined}
              className={cn("flex w-full items-start gap-2 rounded-md p-2 text-left hover:bg-hover", a.agentId === agent?.agentId && "bg-raised")}>
              <AgentMark profile={markProfile} size={28} busy={false} decorative hostId={a.hostId} />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-semibold text-ink">{a.name}</span>
                <span className="block text-xs text-ink-dim">
                  {primary === a && <span className="mr-2 text-signal">Primary</span>}
                  {a.state}{a.vacation && ", Vacation"}
                </span>
                {!rail && <span className="mt-1 line-clamp-2 text-xs text-ink-mid [overflow-wrap:anywhere]">{a.purpose}</span>}
              </span>
            </button>
          );
        })}
      </ScrollPane>
    );
  }

  return (
    <>
      {!empty && (
        <nav aria-label="Agents workspace" className="flex shrink-0 items-center gap-1 border-b border-line bg-surface px-2">
          {navDestinations.map((key) => {
            if (key === "catalog" && (!workspaceV1 || remoteSurface)) return null;
            return (
              <button key={key} type="button" onClick={() => navigate(key)} aria-current={key === view.page ? "page" : undefined}
                className={cn("border-b-2 px-2 py-2 font-medium hover:text-ink", view.page === key ? "border-signal text-ink" : "border-transparent text-ink-dim")}>
                {destinations[key]}
              </button>
            );
          })}
          {!workspaceV1 && (
            <span className="ml-2 text-xs text-ink-dim">Update host for templates & workspace controls</span>
          )}
          {!remoteSurface && (
            workspaceV1 ? (
              <Button className="ml-auto" variant="ghost" aria-label="Add agent" onClick={() => { setCreateMode("scratch"); navigate("create"); }}><IconPlus />{!compact && "Add agent"}</Button>
            ) : (
              <Button className="ml-auto" variant="ghost" aria-label="Add agent" onClick={() => open({ page: "team", ref: null }, page.hostId)}><IconPlus />{!compact && "Add agent"}</Button>
            )
          )}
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
      {welcome && !workspaceV1 ? (
        <AgentOnboarding onClose={() => { setOnboardingPinned(false); close(); }} onKeepMounted={setOnboardingPinned} />
      ) : welcome ? (
        <AgentWelcome
          page={base}
          onStartScratch={() => { setCreateMode("scratch"); navigate("create"); }}
          onLearnAboutMe={() => { setCreateMode("learn"); navigate("create"); }}
          onBrowseTemplates={() => navigate("catalog")}
          onImport={() => { setCreateMode("import"); navigate("create"); }}
          onSkip={close}
        />
      ) : view.page === "create" && workspaceV1 && !remoteSurface ? (
        <AgentCreate
          key={view.proposalDraft ? `proposal:${view.proposalTabId ?? ""}:${view.proposalDraft.proposedAtMs}` : "manual"}
          page={base}
          initialMode={view.createMode ?? createMode}
          initialSessionId={view.promoteSessionId ?? undefined}
          proposalDraft={view.proposalDraft ?? undefined}
          proposalTabId={view.proposalTabId ?? undefined}
          onCancel={() => navigate("team")}
        />
      ) : view.page === "catalog" && workspaceV1 && !remoteSurface ? (
        <TemplateBrowser
          page={base}
          initialTemplateId={view.templateId}
          initialInstallId={view.installId}
          defaultAgent={
            (view.ref?.hostId === base.hostId ? base.agents.find((a) => a.agentId === view.ref?.agentId) : undefined) ??
            agent ??
            primary
          }
          onSelectBlank={() => { setCreateMode("scratch"); navigate("create"); }}
          onFinished={(agentId) => open({ page: "team", ref: { hostId: base.hostId, agentId } }, base.hostId)}
        />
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

type StopHost = { id: string; name: string; instance: string | null | undefined; pending: number };
type StopResult = { host: StopHost; before: number; status: "sending" | "accepted" | "failed" | "offline" };

function StopAll({ hosts, unidentified }: { hosts: Map<string, StopHost>; unidentified: string[] }) {
  const byHost = useStore(s => s.agentsByHost);
  const [confirm, setConfirm] = useState<StopHost[] | null>(null);
  const [results, setResults] = useState<StopResult[]>([]);

  async function send(attempt: StopResult) {
    const { id, instance } = attempt.host;
    const s = useStore.getState();
    let status: StopResult["status"] = "offline";
    if (instance !== undefined && agentRoutes(s.state).get(id) === instance) {
      try {
        const receipt = await s.submitAgent(agentCommand(null, { kind: "stopAll" }, 0), id);
        status = receipt.status === "accepted" || receipt.status === "duplicate" ? "accepted" : "failed";
      } catch {
        status = "failed";
      }
    }
    // Independent requests: a hung owner must not hide the others' results,
    // and a late reply cannot overwrite a newer stop attempt.
    setResults(current => current.map(row => row === attempt ? { ...row, status } : row));
  }
  function stop(targets: StopHost[]) {
    const attempts: StopResult[] = targets.map(host => ({ host, before: byHost[host.id]?.seq ?? -1, status: "sending" }));
    setConfirm(null);
    setResults(attempts);
    for (const attempt of attempts) void send(attempt);
  }
  const report = new Map<string, string>();
  for (const { host, before, status } of results) {
    const current = hosts.get(host.id);
    const page = byHost[host.id];
    const offline = status === "offline" || !current || current.instance === undefined || current.instance !== host.instance;
    // Report the owner's live pending count below instead of a generic status.
    if (!offline && status !== "failed" && current?.pending) continue;
    const stopped = status === "accepted" && current?.pending === 0 && page?.hostId === host.id &&
      page.seq > before && page.agents.every(a => a.state !== "active");
    const message = offline ? "Offline — stop not confirmed. Reconnect and try again."
      : status === "failed" ? "Stop not confirmed" : stopped ? "Stop confirmed" : "Stop pending";
    report.set(host.id, `${current?.name ?? host.name}: ${message}`);
  }
  for (const { id, name, pending, instance } of hosts.values()) {
    if (pending > 0 && instance !== undefined) {
      const prefix = report.get(id);
      report.set(id, `${prefix ? `${prefix}.` : `${name}:`} ${pending} ${pending === 1 ? "stop" : "stops"} pending`);
    } else if (results.length && !report.has(id)) {
      report.set(id, `${name}: Not included in this stop`);
    }
  }
  const missing = unidentified.length ? `${unidentified.join(", ")}: Host identity unavailable — cannot stop` : null;
  if (missing) report.set("unidentified", missing);
  return (
    <>
      <Button className="ml-auto" tone="rose" variant="ghost" onClick={() => setConfirm([...hosts.values()])}>Stop all</Button>
      {report.size > 0 && <div role="status" className="order-last max-h-24 min-w-0 basis-full overflow-y-auto text-xs text-copper [overflow-wrap:anywhere]">
        {[...report].map(([id, text]) => <p key={id}>{text}</p>)}
      </div>}
      {confirm && (
        <ConfirmDialog kicker="Agents workspace" title="Stop all agents across hosts?" tone="rose" onClose={() => setConfirm(null)}
          actions={<>
            <Button onClick={() => setConfirm(null)}>Cancel</Button>
            <Button tone="rose" variant="solid" disabled={!confirm.some(h => h.instance !== undefined && hosts.get(h.id)?.instance === h.instance)}
              onClick={() => stop(confirm)}>Stop agents</Button>
          </>}>
          This pauses agents and requests a stop for their workers on each connected host. Independent sessions and routines continue.
          <ul className="mt-3 text-sm [overflow-wrap:anywhere]">
            {confirm.map(({ id, name, instance }) => <li key={id}>{name}
              {(instance === undefined || hosts.get(id)?.instance !== instance) && <span className="text-copper"> — Offline, cannot stop</span>}
            </li>)}
            {missing && <li className="text-copper">{missing}</li>}
          </ul>
        </ConfirmDialog>
      )}
    </>
  );
}
