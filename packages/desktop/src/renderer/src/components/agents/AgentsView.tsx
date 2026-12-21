import { useEffect, useMemo, useState } from "react";
import type { AgentPage, AgentRef, AgentSummary } from "@omp-ui/core/agents/types";
import { defaultMarkForAgent } from "@omp-ui/core/agents/templates";
import { cn } from "../../lib/cn";
import { useCompactShell, useRemoteSurface } from "../../lib/responsive";
import { useStore } from "../../store";
import { agentRoutes, type AgentsViewState } from "../../store/slices/agents";
import { useAgentAttention } from "../sidebar-agent-attention";
import { Button, Chip, ConfirmDialog, Dot, Empty, ICON_STROKE, IconButton, IconClose, IconPlus, Label } from "../ui";
import { agentCommand, refOf } from "./actions";
import { AgentCatalogProvider } from "./AgentModelControl";
import { AgentCreate } from "./AgentCreate";
import { AgentHome } from "./AgentHome";
import { AgentOnboarding } from "./AgentOnboarding";
import { AgentMark } from "./AgentMark";
import { AgentWelcome } from "./AgentWelcome";
import { BriefingView } from "./BriefingView";
import { compactField, formatStatusLabel } from "./HomeControls";
import { TemplateBrowser } from "./TemplateBrowser";
import { allWork, ScrollPane, workFor, WorkQueue } from "./WorkQueue";

const destinations = { briefing: "Briefing", queue: "Work queue", team: "Team", catalog: "Templates", create: "Create" } as const;
const navDestinations: Array<"briefing" | "queue" | "team" | "catalog"> = ["briefing", "queue", "team", "catalog"];

function IconPanelLeft() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className="size-3.5" {...ICON_STROKE}>
      <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
      <path d="M6 2.5v11" />
    </svg>
  );
}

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
  const remoteSurface = useRemoteSurface();
  const compact = useCompactShell() || remoteSurface;
  const [navSignal, setNavSignal] = useState<{ destination: AgentsViewState["page"]; nonce: number } | null>(null);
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
  const hostFeatures = state.agentFeatures?.hostId === hostId
    ? state.agentFeatures
    : state.remoteInstances.find((r) => r.agentFeatures?.hostId === hostId)?.agentFeatures;
  const workspaceV1 = hostFeatures?.workspaceVersion === 1;
  const empty = !ready || !base.agents.length;
  const queueAttentionCount = ready ? workFor(base).filter((r) => !r.closed && (r.pending || r.urgent)).length : 0;

  return (
    <section aria-label="Agents" className="studio-stage flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden text-sm text-ink">
      <header className="flex shrink-0 flex-wrap items-center gap-2.5 border-b border-line chrome-void px-4 py-2">
        <h1 className="font-display text-base font-semibold tracking-tight text-ink">Agents</h1>
        {!empty && (
          <nav
            aria-label="Agents workspace"
            className="inline-flex min-w-0 items-center gap-0.5 rounded-[7px] border border-line bg-sunken p-0.5"
          >
            {navDestinations.map((key) => {
              if (key === "catalog" && (!workspaceV1 || remoteSurface)) return null;
              const active = view.page === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setNavSignal((prev) => ({ destination: key, nonce: (prev?.nonce ?? 0) + 1 }))}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "tap-target tab-label inline-flex items-center gap-1.5 rounded-[5px] px-2.5 py-1 transition-[background-color,color,box-shadow] duration-150",
                    active
                      ? "bg-overlay text-ink shadow-xs ring-1 ring-line"
                      : "text-ink-dim hover:text-ink",
                  )}
                >
                  {destinations[key]}
                  {key === "queue" && queueAttentionCount > 0 && (
                    <Dot tone="copper" title={`${queueAttentionCount} waiting`} />
                  )}
                </button>
              );
            })}
          </nav>
        )}
        <select
          aria-label="Agent host"
          value={hostId}
          className={cn(
            compactField,
            "max-w-44 min-w-0 pointer-coarse:min-h-11",
            hosts.size <= 1 && "border-line-soft bg-sunken/70 text-ink-dim",
          )}
          onChange={(e) => {
            const id = e.target.value;
            open({ page: view.page === "briefing" && primary?.hostId !== id ? "queue" : view.page }, id);
          }}
        >
          {[...hosts.values()].map(({ id, name, instance }) => (
            <option key={id} value={id}>{name}{instance === undefined && " (offline)"}</option>
          ))}
        </select>
        {!empty && !workspaceV1 && (
          <span className="text-xs text-ink-dim">Update host for templates &amp; workspace controls</span>
        )}
        {loading && <span role="status" className="sr-only">Refreshing agents…</span>}
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          {!empty && !remoteSurface && (
            workspaceV1 ? (
              <Button
                size="xs"
                variant="solid"
                aria-label="Add agent"
                onClick={() => setNavSignal((prev) => ({ destination: "create", nonce: (prev?.nonce ?? 0) + 1 }))}
              >
                <IconPlus />
                {!compact && "Add agent"}
              </Button>
            ) : (
              <Button
                size="xs"
                variant="solid"
                aria-label="Add agent"
                onClick={() => open({ page: "team", ref: null }, hostId)}
              >
                <IconPlus />
                {!compact && "Add agent"}
              </Button>
            )
          )}
          <StopAll key={local.hostId} hosts={hosts} unidentified={unidentified} />
          <IconButton label="Close Agents" onClick={close}><IconClose /></IconButton>
        </div>
      </header>
      {other && (
        <button
          type="button"
          className="flex shrink-0 items-center gap-2 truncate border-b border-copper-dim/40 bg-copper-wash/30 px-4 py-1.5 text-left text-xs font-medium text-copper hover:underline"
          onClick={() => open({ page: "queue", itemId: "decision" in other ? other.decision.itemId : other.failure.id }, other.hostId)}
        >
          <Dot tone="copper" />
          <span className="truncate">
            {"decision" in other ? "Decision needed" : "Urgent failure"} on {hosts.get(other.hostId)?.name}
          </span>
        </button>
      )}
      {ready ? (
        <AgentCatalogProvider key={hostId} hostId={hostId} ompModelCount={base.ompModelCount}>
          <Workspace view={view} page={page} base={base} primaryRef={primary} navSignal={navSignal} />
        </AgentCatalogProvider>
      ) : (
        <div className="grid min-h-0 flex-1 place-items-center overflow-auto" role="status">
          {loading && !error ? <p className="text-ink-dim">Loading agents…</p> : (
            <Empty
              title={error ?? "Host offline"}
              hint={lastSeen ? `Last connected ${new Date(lastSeen).toLocaleString()}. Reconnect to view work.` : "Connect to this host to view work."}
              action={<Button onClick={() => void refresh(hostId)} disabled={loading}>Refresh</Button>}
            />
          )}
        </div>
      )}
    </section>
  );
}

function Workspace({
  page,
  base,
  view,
  primaryRef,
  navSignal,
}: {
  page: AgentPage;
  base: AgentPage;
  view: AgentsViewState;
  primaryRef: AgentRef | null;
  navSignal: { destination: AgentsViewState["page"]; nonce: number } | null;
}) {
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
  const [rosterPinned, setRosterPinned] = useState<boolean | null>(null);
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
  const shown =
    view.page === "briefing" && primary
      ? rows[0]?.pending?.itemId
      : view.page === "queue"
        ? (view.itemId ?? (!compact ? rows[0]?.id : null))
        : view.itemId;
  const notice = rows.find((row) => row.id !== shown && row.urgent && (row.item?.state === "blocked" || row.item?.state === "unknown"))
    ?? rows.find((row) => row.id !== shown && (row.pending || row.urgent));
  const showNotice = notice && !welcome;
  const rosterOpen = rosterPinned ?? base.agents.length > 1;
  const [handledNonce, setHandledNonce] = useState(navSignal?.nonce ?? 0);

  function navigate(destination: AgentsViewState["page"], nextCreateMode?: "scratch" | "learn" | "import") {
    setTrail([]);
    if (destination === "briefing") open({ page: destination }, primaryRef?.hostId ?? page.hostId);
    else if (destination === "team") {
      const ref = lastAgent ?? (!compact && base.agents[0] ? refOf(base.agents[0]) : null);
      open({ page: destination, ref }, page.hostId);
    } else if (destination === "catalog" || destination === "create") {
      if (destination === "create") setCreateMode(nextCreateMode ?? "scratch");
      open({ page: destination }, page.hostId);
    } else open({ page: destination, itemId: lastItem }, page.hostId);
  }
  useEffect(() => {
    if (!navSignal || navSignal.nonce === handledNonce) return;
    setHandledNonce(navSignal.nonce);
    navigate(navSignal.destination);
  }, [navSignal, handledNonce]);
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
  function agentStatusFor(a: AgentSummary): "working" | "waiting" | "paused" | "idle" {
    if (a.state === "paused") return "paused";
    const pending = rows.some((r) => r.owner?.agentId === a.agentId && !r.closed && (r.pending || r.item?.state === "blocked"));
    if (pending) return "waiting";
    const active = rows.some((r) => r.owner?.agentId === a.agentId && !r.closed && r.item?.state === "active");
    return active ? "working" : "idle";
  }
  function roster(rail: boolean) {
    return (
      <ScrollPane
        positions={positions}
        name={rail ? "rail" : "roster"}
        label="Agent roster"
        className={cn(
          "ambient chrome-sunken p-2",
          compact
            ? "flex-1"
            : rail
              ? "w-56 shrink-0 border-l border-line"
              : "w-56 shrink-0 border-r border-line",
        )}
      >
        <div className="mb-1.5 flex items-center justify-between px-1.5 pt-0.5">
          <Label>Team ({base.agents.length})</Label>
          {!rail && !compact && (
            <IconButton label="Hide team roster" onClick={() => setRosterPinned(false)}>
              <IconPanelLeft />
            </IconButton>
          )}
        </div>
        <div className="space-y-1">
          {base.agents.map((a) => {
            const prof = base.profiles?.find((p) => p.agentId === a.agentId);
            const fallback = defaultMarkForAgent(a.agentId, a.name);
            const markProfile = prof ?? { mark: fallback.mark, accent: fallback.accent, imageDigest: null };
            const isSelected = a.agentId === agent?.agentId;
            const status = agentStatusFor(a);
            return (
              <button
                type="button"
                key={a.agentId}
                onClick={() => openAgent(a)}
                aria-current={isSelected ? "true" : undefined}
                className={cn(
                  "flex w-full items-start gap-2.5 rounded-md border px-2 py-2 text-left transition-colors",
                  isSelected
                    ? "edge-lit border-line bg-raised text-ink"
                    : "border-transparent text-ink-mid hover:bg-hover hover:text-ink",
                )}
              >
                <AgentMark profile={markProfile} size={28} busy={status === "working"} decorative hostId={a.hostId} status={status} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <span className="truncate text-xs font-semibold text-ink">{a.name}</span>
                    {primary === a && <Chip tone="signal">Primary</Chip>}
                  </span>
                  <span className="mt-0.5 block text-[11px] text-ink-dim">
                    {formatStatusLabel(a.state)}{a.vacation ? " · Vacation" : ""}
                  </span>
                  {!rail && a.purpose && (
                    <span className="mt-1 line-clamp-2 text-[11px] leading-snug text-ink-dim [overflow-wrap:anywhere]">
                      {a.purpose}
                    </span>
                  )}
                </span>
              </button>
            );
          })}
        </div>
      </ScrollPane>
    );
  }

  return (
    <>
      {(needsBack || showNotice) && (
        <div className="flex shrink-0 items-center gap-2 border-b border-line bg-sunken/60 px-4 py-1.5 text-xs">
          {needsBack && <Button size="xs" variant="ghost" onClick={back}>Back to {destinations[previous?.page ?? view.page]}</Button>}
          {showNotice && (
            <button
              type="button"
              onClick={() => openItem(notice.id)}
              className={cn(
                "flex min-w-0 flex-1 items-center gap-1.5 truncate px-1 py-0.5 text-left font-medium hover:underline",
                notice.pending ? "text-copper" : "text-rose",
              )}
            >
              <Dot tone={notice.pending ? "copper" : "rose"} />
              <span className="truncate">{notice.pending ? "Decision needed" : "Urgent"}: {notice.summary}</span>
            </button>
          )}
        </div>
      )}
      {welcome && !workspaceV1 ? (
        <AgentOnboarding onClose={() => { setOnboardingPinned(false); close(); }} onKeepMounted={setOnboardingPinned} />
      ) : welcome ? (
        <AgentWelcome
          page={base}
          onStartScratch={() => navigate("create", "scratch")}
          onLearnAboutMe={() => navigate("create", "learn")}
          onBrowseTemplates={() => navigate("catalog")}
          onImport={() => navigate("create", "import")}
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
          onSelectBlank={() => navigate("create", "scratch")}
          onFinished={(agentId) => open({ page: "team", ref: { hostId: base.hostId, agentId } }, base.hostId)}
        />
      ) : view.page === "briefing" ? (
        primary ? (
          <BriefingView page={base} primary={primary} rows={rows} positions={positions} rail={!compact && roster(true)} openAgent={openAgent} openItem={openItem} />
        ) : (
          <Empty
            title={primaryRef ? "Primary agent unavailable" : "Choose a primary agent for briefings"}
            hint="Open an agent in Team to set your primary. Work and decisions are always available in the queue."
            action={<Button variant="solid" onClick={() => navigate("team")}>Open Team</Button>}
          />
        )
      ) : view.page === "queue" ? (
        <WorkQueue
          page={page}
          rows={rows}
          filter={filter}
          changeFilter={setFilter}
          itemId={view.itemId}
          pick={(itemId) => open({ page: "queue", itemId }, page.hostId)}
          openAgent={openAgent}
          compact={compact}
          positions={positions}
        />
      ) : (
        <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
          {(compact ? !view.ref : rosterOpen) && roster(false)}
          {agent ? (
            <AgentHome
              key={agent.agentId}
              agent={agent}
              page={page}
              rosterToggle={!compact ? {
                open: rosterOpen,
                count: base.agents.length,
                onToggle: () => setRosterPinned(!rosterOpen),
              } : undefined}
            />
          ) : (!compact || view.ref) && <Empty title={view.ref ? "Agent unavailable" : "Select an agent"} />}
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
      <Button size="xs" tone="rose" variant="ghost" onClick={() => setConfirm([...hosts.values()])}>Stop all</Button>
      {report.size > 0 && (
        <div role="status" className="order-last max-h-24 min-w-0 basis-full overflow-y-auto rounded-md border border-copper-dim/40 bg-copper-wash/25 px-2.5 py-1.5 text-xs text-copper [overflow-wrap:anywhere]">
          {[...report].map(([id, text]) => <p key={id}>{text}</p>)}
        </div>
      )}
      {confirm && (
        <ConfirmDialog
          kicker="Agents workspace"
          title="Stop all agents across hosts?"
          tone="rose"
          onClose={() => setConfirm(null)}
          actions={
            <>
              <Button onClick={() => setConfirm(null)}>Cancel</Button>
              <Button
                tone="rose"
                variant="solid"
                disabled={!confirm.some(h => h.instance !== undefined && hosts.get(h.id)?.instance === h.instance)}
                onClick={() => stop(confirm)}
              >
                Stop agents
              </Button>
            </>
          }
        >
          This pauses agents and requests a stop for their workers on each connected host. Independent sessions and routines continue.
          <ul className="mt-3 space-y-1 text-sm [overflow-wrap:anywhere]">
            {confirm.map(({ id, name, instance }) => (
              <li key={id}>
                {name}
                {(instance === undefined || hosts.get(id)?.instance !== instance) && (
                  <span className="text-copper"> — Offline, cannot stop</span>
                )}
              </li>
            ))}
            {missing && <li className="text-copper">{missing}</li>}
          </ul>
        </ConfirmDialog>
      )}
    </>
  );
}
