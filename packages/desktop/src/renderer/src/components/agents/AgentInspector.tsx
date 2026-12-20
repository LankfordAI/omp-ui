import { useEffect, useState } from "react";
import type { AgentItem, AgentOutput } from "@omp-ui/core/agents/types";
import { escapeCsvCell } from "@omp-ui/core/agents/templates";
import { cn } from "../../lib/cn";
import { useRemoteSurface } from "../../lib/responsive";
import { useStore } from "../../store";
import { Button, Chip, IconButton, IconClose } from "../ui";
import { agentCommand, refOf } from "./actions";
import { AgentBindings } from "./AgentBindings";
import { AgentConnections } from "./AgentConnections";
import { AgentDecision } from "./AgentDecision";
import { AgentResponsibilities, ResponsibilityItem } from "./AgentResponsibilities";
import { Delegation } from "./Delegation";
import { HomeAccess } from "./HomeAccess";
import { field, heading, hint, link, row, useHomeAction, when, type HomeProps } from "./HomeControls";
import { HomeKnowledge } from "./HomeKnowledge";
import { HomeSettings } from "./HomeSettings";
import { workFor } from "./WorkQueue";

export type InspectorPanel = "overview" | "connections" | "memory" | "skills" | "files" | "settings";

const PANELS: Array<{ id: InspectorPanel; label: string }> = [
  { id: "overview", label: "Overview" },
  { id: "connections", label: "Connections" },
  { id: "memory", label: "Memory" },
  { id: "skills", label: "Skills" },
  { id: "files", label: "Files" },
  { id: "settings", label: "Settings" },
];

function safeFilename(title: string, format: AgentOutput["kind"]): string {
  const base = title.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64) || "agent-output";
  const ext = format === "markdown" ? "md" : format === "csv" ? "csv" : "txt";
  return `${base}.${ext}`;
}

function downloadOutput(output: AgentOutput) {
  let content = output.body;
  if (output.kind === "csv") {
    content = output.body
      .split(/\r?\n/)
      .map((line) => line.split(",").map((cell) => escapeCsvCell(cell)).join(","))
      .join("\n");
  }
  const blob = new Blob([content], { type: output.kind === "csv" ? "text/csv;charset=utf-8" : "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = safeFilename(output.title, output.kind);
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function FilesPanel({ agent, page }: HomeProps) {
  const fetchAgentPage = useStore((s) => s.fetchAgentPage);
  const submitAgent = useStore((s) => s.submitAgent);
  const [outputs, setOutputs] = useState<AgentOutput[]>([]);
  const [nextCursor, setNextCursor] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [selected, setSelected] = useState<AgentOutput | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    void fetchAgentPage(agent.hostId, { page: "outputs", ref: refOf(agent), limit: 25 })
      .then((p) => {
        if (active) {
          setOutputs(p.outputs ?? []);
          setNextCursor(p.next);
        }
      })
      .catch(() => { if (active) { setOutputs([]); setNextCursor(null); } })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [agent.agentId, agent.hostId, fetchAgentPage, page.seq]);

  async function loadMore() {
    if (nextCursor === null || loadingMore) return;
    setLoadingMore(true);
    try {
      const more = await fetchAgentPage(agent.hostId, { page: "outputs", ref: refOf(agent), cursor: nextCursor, limit: 25 });
      setOutputs((prev) => [...prev, ...(more.outputs ?? [])]);
      setNextCursor(more.next);
    } finally {
      setLoadingMore(false);
    }
  }

  async function remove(id: string) {
    await submitAgent(agentCommand(agent, { kind: "deleteOutput", outputId: id }, agent.revision));
    setOutputs((prev) => prev.filter((o) => o.id !== id));
    if (selected?.id === id) setSelected(null);
  }

  return (
    <section className="space-y-3">
      <h3 className={heading}>Files & saved outputs</h3>
      <p className={hint}>Private UTF-8 drafts, reports, and CSV tables scoped to this agent. Never added to project files automatically.</p>
      {loading && <p className={hint}>Loading saved outputs…</p>}
      {!loading && outputs.length === 0 && (
        <p className={hint}>No saved outputs yet. Save any reply from Home to keep it here.</p>
      )}
      <ul className="divide-y divide-line">
        {outputs.map((o) => (
          <li key={o.id} className="space-y-1.5 py-2">
            <div className={row}>
              <button
                type="button"
                className="mr-auto min-w-0 truncate text-left font-medium text-ink hover:underline"
                onClick={() => setSelected(selected?.id === o.id ? null : o)}
              >
                {o.title}
              </button>
              <Chip>{o.kind.toUpperCase()}</Chip>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-ink-dim">
              <span>{when(o.at)}</span>
              {o.sources.length > 0 && <span>· {o.sources.length} source{o.sources.length === 1 ? "" : "s"}</span>}
              <button
                type="button"
                className={link}
                onClick={() => {
                  void navigator.clipboard?.writeText(o.body);
                  setCopiedId(o.id);
                  setTimeout(() => setCopiedId((prev) => (prev === o.id ? null : prev)), 1500);
                }}
              >
                {copiedId === o.id ? "Copied" : "Copy"}
              </button>
              <button type="button" className={link} onClick={() => downloadOutput(o)}>Download</button>
              <button type="button" className="text-rose hover:underline" onClick={() => void remove(o.id)}>Delete</button>
            </div>
            {selected?.id === o.id && (
              <pre className="max-h-56 overflow-auto rounded-md border border-line bg-sunken p-2 font-mono text-xs whitespace-pre-wrap break-words text-ink">
                {o.body}
              </pre>
            )}
          </li>
        ))}
      </ul>
      {nextCursor !== null && (
        <Button size="xs" variant="ghost" disabled={loadingMore} onClick={() => void loadMore()}>
          {loadingMore ? "Loading…" : "Load more files"}
        </Button>
      )}
    </section>
  );
}

function OverviewPanel({
  agent,
  page,
  blocked,
  onOpenWork,
}: HomeProps & { blocked?: string; onOpenWork: (item: AgentItem | null) => void }) {
  const openAgents = useStore((s) => s.openAgents);
  const fetchAgentPage = useStore((s) => s.fetchAgentPage);
  const submitAgent = useStore((s) => s.submitAgent);
  const newSession = useStore((s) => s.newSession);
  const [installs, setInstalls] = useState<NonNullable<typeof page.installs>>([]);
  const [jobFeedback, setJobFeedback] = useState<string | null>(null);
  const [handoffOpen, setHandoffOpen] = useState(false);
  const [handoffInstanceId, setHandoffInstanceId] = useState<string | null>(null);
  const [handoffProject, setHandoffProject] = useState("");
  const [handoffItemId, setHandoffItemId] = useState("");
  const [handoffPrompt, setHandoffPrompt] = useState("");
  const [handoffBusy, setHandoffBusy] = useState(false);
  const rawProjects = useStore((s) => s.state?.projects);
  const remoteInstances = useStore((s) => s.state?.remoteInstances);
  const openSession = useStore((s) => s.openSession);
  const sendPrompt = useStore((s) => s.sendPrompt);
  const localHostId = useStore((s) => s.state?.agentFeatures?.hostId ?? null);
  const rows = workFor(page).filter((w) => w.owner?.agentId === agent.agentId);
  const handoffProjects = handoffInstanceId === null
    ? (rawProjects ?? []).map((p) => p.project.path)
    : (remoteInstances?.find((r) => r.id === handoffInstanceId)?.projects ?? []).map((p) => p.project.path);
  const recordedHandoffs = (page.handoffs ?? []).filter((h) => h.agentId === agent.agentId);

  useEffect(() => {
    let active = true;
    void fetchAgentPage(agent.hostId, { page: "installs", ref: refOf(agent), limit: 50 })
      .then((res) => { if (active) setInstalls(res.installs ?? []); })
      .catch(() => {});
    return () => { active = false; };
  }, [agent.agentId, agent.hostId, fetchAgentPage, page.seq]);

  const draftInstalls = installs.filter((i) => i.stage === "draft" || i.stage === "tried");
  const activeInstalls = installs.filter((i) => i.stage === "active");
  const needsYou = rows.filter((w) => w.pending || w.item?.state === "blocked" || w.item?.state === "unknown");
  const working = rows.filter((w) => !w.pending && w.item?.state === "active" && !w.closed);
  const planned = page.schedules.filter((s) => s.agentId === agent.agentId && s.enabled);
  const suggestions = page.items.filter((i) => i.agentId === agent.agentId && i.state === "suggested");
  const recentDone = page.items
    .filter((i) => i.agentId === agent.agentId && i.state === "resolved")
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 4);

  return (
    <div className="space-y-4">
      {needsYou.length > 0 && (
        <section className="space-y-2">
          <h3 className={heading}>Needs you ({needsYou.length})</h3>
          {needsYou.map((w) => (
            <div key={w.id} className="space-y-1 rounded-md border border-line bg-raised p-2.5">
              {w.pending ? (
                <fieldset disabled={agent.state === "archived" || !!blocked}>
                  <AgentDecision decision={w.pending} hostId={agent.hostId} />
                </fieldset>
              ) : (
                <button
                  type="button"
                  onClick={() => openAgents({ page: "queue", itemId: w.id }, agent.hostId)}
                  className="block w-full text-left text-xs text-rose hover:underline"
                >
                  {w.summary}: {w.item?.result ?? w.item?.state}
                </button>
              )}
            </div>
          ))}
        </section>
      )}

      <section className="space-y-2">
        <div className={row}>
          <h3 className={`${heading} mr-auto`}>Responsibilities ({working.length})</h3>
          <Button size="xs" variant="ghost" onClick={() => openAgents({ page: "catalog" }, agent.hostId)}>Add job</Button>
        </div>
        {working.length === 0 ? (
          <p className={hint}>No active responsibilities. Add a reviewed job from templates or ask in Home.</p>
        ) : (
          <ul className="divide-y divide-line">
            {working.map((w) => (
              <li key={w.id} className="py-1.5">
                <button
                  type="button"
                  className="block w-full truncate text-left text-xs font-medium text-ink hover:underline"
                  onClick={() => w.item && onOpenWork(w.item)}
                >
                  {w.summary}
                </button>
                {w.next && <span className="text-[11px] text-ink-dim">Next: {when(w.next)}</span>}
              </li>
            ))}
          </ul>
        )}
      </section>

      {planned.length > 0 && (
        <section className="space-y-1.5">
          <h3 className={heading}>Planned ({planned.length})</h3>
          <ul className="space-y-1 text-xs text-ink-mid">
            {planned.map((s) => (
              <li key={s.id} className="flex justify-between gap-2">
                <span className="truncate">{page.items.find((i) => i.id === s.itemId)?.summary ?? "Scheduled job"}</span>
                <span className="shrink-0 text-ink-dim">{s.nextAt ? when(s.nextAt) : "Paused"}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {suggestions.length > 0 && (
        <section className="space-y-2">
          <h3 className={heading}>Suggestions ({suggestions.length})</h3>
          {suggestions.map((item) => (
            <ResponsibilityItem key={`${item.id}:${agent.epoch}`} agent={agent} page={page} item={item} />
          ))}
        </section>
      )}

      {recentDone.length > 0 && (
        <section className="space-y-1.5">
          <h3 className={heading}>Recent completed</h3>
          <ul className="divide-y divide-line">
            {recentDone.map((item) => (
              <li key={item.id} className="py-1.5 text-xs">
                <button
                  type="button"
                  onClick={() => openAgents({ page: "queue", itemId: item.id }, agent.hostId)}
                  className="block w-full truncate text-left text-ink hover:underline"
                >
                  {item.summary}
                </button>
                <span className="text-[11px] text-ink-dim">{when(item.updatedAt)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {(draftInstalls.length > 0 || activeInstalls.length > 0) && (
        <section className="space-y-2 border-t border-line pt-2">
          <h3 className={heading}>Template jobs ({activeInstalls.length} active, {draftInstalls.length} draft)</h3>
          <ul className="divide-y divide-line text-xs">
            {[...draftInstalls, ...activeInstalls].map((inst) => (
              <li key={inst.id} className="space-y-1 py-1.5">
                <div className={row}>
                  <span className="mr-auto truncate font-medium text-ink">{inst.templateId}</span>
                  <Chip tone={inst.stage === "active" ? "signal" : "copper"}>{inst.stage}</Chip>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {inst.stage !== "active" && (
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => openAgents({ page: "catalog", templateId: inst.templateId, installId: inst.id, ref: refOf(agent) }, agent.hostId)}
                    >
                      Resume draft
                    </Button>
                  )}
                  <Button
                    size="xs"
                    tone="rose"
                    variant="ghost"
                    onClick={async () => {
                      const rec = await submitAgent(
                        agentCommand(
                          refOf(agent),
                          { kind: "job", installId: inst.id, action: inst.stage === "active" ? "remove" : "discard", digest: inst.digest },
                          inst.revision,
                        ),
                        agent.hostId,
                      );
                      setJobFeedback(rec.status === "accepted" ? "Job updated." : (rec.reason ?? "Could not update job."));
                    }}
                  >
                    {inst.stage === "active" ? "Remove job" : "Discard draft"}
                  </Button>
                </div>
              </li>
            ))}
          </ul>
          {jobFeedback && <p role="status" className="text-xs text-ink-dim">{jobFeedback}</p>}
        </section>
      )}

      <div className="flex flex-wrap gap-2 border-t border-line pt-2 text-xs">
        <button type="button" className={link} onClick={() => openAgents({ page: "queue" }, agent.hostId)}>
          Open Work queue
        </button>
        <span aria-hidden className="text-ink-faint">·</span>
        <button type="button" className={link} onClick={() => onOpenWork(null)}>
          Manage responsibilities
        </button>
        <span aria-hidden className="text-ink-faint">·</span>
        <button
          type="button"
          className={link}
          onClick={() => {
            const firstProj = rawProjects?.[0]?.project.path ?? "";
            const firstItem = working[0];
            setHandoffProject(firstProj);
            setHandoffItemId(firstItem?.id ?? "");
            setHandoffPrompt(
              firstItem
                ? `Plan handoff from ${agent.name}:\nTask: ${firstItem.summary}\n${firstItem.item?.quote ? `Details: ${firstItem.item.quote}` : ""}`
                : `Plan handoff from ${agent.name}: review next steps for ${agent.purpose}`,
            );
            setHandoffOpen(true);
          }}
        >
          Open Plan session
        </button>
      </div>

      {handoffOpen && (
        <form
          className="space-y-2.5 rounded-md border border-line-strong bg-surface p-3 text-xs"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!handoffProject || !handoffPrompt.trim() || handoffBusy) return;
            setHandoffBusy(true);
            try {
              const tabId = await newSession(handoffProject, "rpc-ui", handoffInstanceId, { planMode: true });
              if (!tabId) {
                setJobFeedback("Could not open Plan session.");
                return;
              }
              const sentOk = await sendPrompt(tabId, handoffPrompt.trim(), "prompt", [], []);
              if (!sentOk) {
                setJobFeedback("Plan session opened, but the handoff prompt was refused.");
                return;
              }
              if (handoffItemId) {
                const st = useStore.getState().state;
                const destHostId = handoffInstanceId === null
                  ? (localHostId ?? agent.hostId)
                  : (st?.remoteInstances.find((r) => r.id === handoffInstanceId)?.agentFeatures?.hostId ?? handoffInstanceId);
                const allSessions = handoffInstanceId === null
                  ? (st?.projects ?? []).flatMap((p) => p.sessions)
                  : (st?.remoteInstances.find((r) => r.id === handoffInstanceId)?.projects ?? []).flatMap((p) => p.sessions);
                const targetRec = allSessions.find((s) => s.tabId === tabId);
                const rec = await submitAgent(
                  agentCommand(
                    refOf(agent),
                    {
                      kind: "recordHandoff",
                      itemId: handoffItemId,
                      hostId: destHostId,
                      tabId,
                      sessionId: targetRec?.sessionId ?? null,
                      status: "open",
                    },
                    agent.revision,
                  ),
                  agent.hostId,
                );
                if (rec.status === "blocked" || rec.status === "conflict") {
                  setJobFeedback(rec.reason ?? "Plan session opened, but handoff record could not be saved.");
                  return;
                }
              }
              setHandoffOpen(false);
              setJobFeedback("Opened Plan session with reviewed handoff summary.");
            } finally {
              setHandoffBusy(false);
            }
          }}
        >
          <div className="font-medium text-ink">Confirm Plan handoff (read-only Plan mode)</div>
          <label className="grid gap-1">
            Target machine
            <select
              className={field}
              value={handoffInstanceId ?? ""}
              onChange={(e) => {
                const nextInst = e.target.value || null;
                setHandoffInstanceId(nextInst);
                const projs = nextInst === null
                  ? (rawProjects ?? []).map((p) => p.project.path)
                  : (remoteInstances?.find((r) => r.id === nextInst)?.projects ?? []).map((p) => p.project.path);
                setHandoffProject(projs[0] ?? "");
              }}
            >
              <option value="">This host</option>
              {(remoteInstances ?? []).filter((r) => r.status === "joined").map((r) => (
                <option key={r.id} value={r.id}>{r.nickname || r.id}</option>
              ))}
            </select>
          </label>
          <label className="grid gap-1">
            Target project
            <select className={field} required value={handoffProject} onChange={(e) => setHandoffProject(e.target.value)}>
              <option value="">Choose a project</option>
              {handoffProjects.map((p) => (
                <option key={p} value={p}>{p}</option>
              ))}
            </select>
          </label>
          {working.length > 0 && (
            <label className="grid gap-1">
              Responsibility to link
              <select
                className={field}
                value={handoffItemId}
                onChange={(e) => {
                  const nextId = e.target.value;
                  setHandoffItemId(nextId);
                  const chosen = working.find((w) => w.id === nextId);
                  setHandoffPrompt(
                    chosen
                      ? `Plan handoff from ${agent.name}:\nTask: ${chosen.summary}\n${chosen.item?.quote ? `Details: ${chosen.item.quote}` : ""}`
                      : `Plan handoff from ${agent.name}: review next steps for ${agent.purpose}`,
                  );
                }}
              >
                <option value="">None (ad-hoc handoff)</option>
                {working.map((w) => <option key={w.id} value={w.id}>{w.summary}</option>)}
              </select>
            </label>
          )}
          <label className="grid gap-1">
            Exact prompt sent to Plan session
            <textarea className={field} rows={3} required value={handoffPrompt} onChange={(e) => setHandoffPrompt(e.target.value)} />
          </label>
          <div className="flex gap-2">
            <Button size="xs" type="submit" variant="solid" disabled={handoffBusy || !handoffProject || !handoffPrompt.trim()}>
              {handoffBusy ? "Opening…" : "Confirm & open Plan session"}
            </Button>
            <Button size="xs" type="button" variant="ghost" onClick={() => setHandoffOpen(false)}>Cancel</Button>
          </div>
        </form>
      )}

      {recordedHandoffs.length > 0 && (
        <section className="space-y-1.5 border-t border-line pt-2 text-xs">
          <h3 className={heading}>Plan handoffs ({recordedHandoffs.length})</h3>
          <ul className="divide-y divide-line">
            {recordedHandoffs.map((h) => (
              <li key={`${h.itemId}:${h.tabId}`} className="flex items-center justify-between gap-2 py-1">
                <button type="button" className={`${link} truncate`} onClick={() => void openSession(h.tabId)}>
                  Open Plan session ({h.tabId.slice(0, 8)})
                </button>
                <Chip tone={h.status === "open" ? "signal" : "neutral"}>{h.status}</Chip>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

export function AgentInspector({
  agent,
  page,
  panel,
  onSelectPanel,
  onClose,
  blocked,
  sheet,
  showResponsibilities,
  onToggleResponsibilities,
}: HomeProps & {
  panel: InspectorPanel;
  onSelectPanel: (panel: InspectorPanel) => void;
  onClose?: () => void;
  blocked?: string;
  sheet?: boolean;
  showResponsibilities?: boolean;
  onToggleResponsibilities?: (open: boolean) => void;
}) {
  const { run, busy } = useHomeAction(agent);
  const workspaceV1 = useStore((s) => {
    const local = s.state?.agentFeatures;
    if (local?.hostId === agent.hostId) return local.workspaceVersion === 1;
    const remote = s.state?.remoteInstances.find((r) => r.agentFeatures?.hostId === agent.hostId);
    return remote?.agentFeatures?.workspaceVersion === 1;
  });
  const remoteSurface = useRemoteSurface();
  const visiblePanels = PANELS.filter((p) => {
    if (p.id === "files" && !workspaceV1) return false;
    if (remoteSurface && (p.id === "connections" || p.id === "settings")) return false;
    return true;
  });
  const suggestions = page.items.filter((i) => i.agentId === agent.agentId && i.state === "suggested");

  return (
    <aside
      aria-label={`${agent.name} inspector`}
      className={cn(
        "flex min-h-0 flex-col bg-sunken text-sm text-ink",
        sheet ? "h-full w-full" : "w-80 shrink-0 border-l border-line",
      )}
    >
      <div className="flex shrink-0 items-center gap-1 border-b border-line bg-surface px-2 py-1.5">
        <div role="tablist" aria-label="Agent inspector sections" className="flex min-w-0 flex-1 gap-0.5 overflow-x-auto">
          {visiblePanels.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={panel === tab.id}
              onClick={() => {
                onToggleResponsibilities?.(false);
                onSelectPanel(tab.id);
              }}
              className={cn(
                "shrink-0 rounded-md px-2 py-1 text-xs font-medium transition-colors",
                panel === tab.id ? "bg-raised text-ink" : "text-ink-dim hover:bg-hover hover:text-ink",
              )}
            >
              {tab.label}
              {tab.id === "overview" && suggestions.length > 0 && ` (${suggestions.length})`}
            </button>
          ))}
        </div>
        {onClose && (
          <IconButton label="Close inspector" onClick={onClose}>
            <IconClose />
          </IconButton>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3.5 [overflow-wrap:anywhere]">
        {panel === "overview" && (
          showResponsibilities ? (
            <div className="space-y-3">
              <Button size="xs" variant="ghost" onClick={() => onToggleResponsibilities?.(false)}>Back to overview</Button>
              <AgentResponsibilities key={agent.epoch} agent={agent} page={page} />
            </div>
          ) : (
            <OverviewPanel
              agent={agent}
              page={page}
              blocked={blocked}
              onOpenWork={() => onToggleResponsibilities?.(true)}
            />
          )
        )}
        {panel === "connections" && !remoteSurface && (
          <div className="space-y-6">
            {workspaceV1 ? (
              <AgentConnections agent={agent} page={page} />
            ) : (
              <p className={hint}>Update this host to configure owner connections here. Existing grants and bindings remain manageable below.</p>
            )}
            <HomeAccess key={agent.epoch} agent={agent} page={page} />
            <AgentBindings key={`b:${agent.epoch}`} agent={agent} page={page} />
            <Delegation key={`d:${agent.epoch}`} agent={agent} page={page} />
          </div>
        )}
        {panel === "memory" && (
          <div className="space-y-4">
            <HomeKnowledge key={`mem:${agent.epoch}`} skill={false} agent={agent} page={page} />
            <div className="border-t border-line pt-3">
              <Button
                size="xs"
                variant="ghost"
                disabled={busy}
                onClick={() => void run({ kind: "restoreSuggestions" }, 0)}
              >
                Restore dismissed suggestion topics
              </Button>
            </div>
          </div>
        )}
        {panel === "skills" && <HomeKnowledge key={`sk:${agent.epoch}`} skill agent={agent} page={page} />}
        {panel === "files" && <FilesPanel agent={agent} page={page} />}
        {panel === "settings" && !remoteSurface && <HomeSettings key={agent.epoch} agent={agent} page={page} />}
      </div>
    </aside>
  );
}
