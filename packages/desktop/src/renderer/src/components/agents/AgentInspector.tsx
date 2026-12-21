import { useEffect, useState } from "react";
import type { AgentItem, AgentOutput } from "@omp-ui/core/agents/types";
import { escapeCsvCell } from "@omp-ui/core/agents/templates";
import { cn } from "../../lib/cn";
import { shortModelLabel } from "../../lib/format";
import { useRemoteSurface } from "../../lib/responsive";
import { useStore } from "../../store";
import { Markdown } from "../Markdown";
import { Section } from "../RailSection";
import {
  Button,
  Chip,
  CopyButton,
  Dot,
  ICON_STROKE,
  IconButton,
  ResizeHandle,
  Sheet,
  useAnimatedPresence,
} from "../ui";
import { agentCommand, refOf } from "./actions";
import { AgentBindings } from "./AgentBindings";
import { AgentConnections } from "./AgentConnections";
import { AgentDecision } from "./AgentDecision";
import { AgentResponsibilities, ResponsibilityItem } from "./AgentResponsibilities";
import { Delegation } from "./Delegation";
import { HomeAccess } from "./HomeAccess";
import { field, formatStatusLabel, hint, link, row, sectionCard, subCard, useHomeAction, when, type HomeProps } from "./HomeControls";
import { HomeKnowledge } from "./HomeKnowledge";
import { HomeSettings } from "./HomeSettings";
import { workFor } from "./WorkQueue";

export type InspectorPanel = "overview" | "connections" | "memory" | "skills" | "files" | "settings";

const PANELS: Array<{ id: InspectorPanel; label: string; stripLabel?: string }> = [
  { id: "overview", label: "Overview" },
  { id: "connections", label: "Connections", stripLabel: "Sources" },
  { id: "memory", label: "Memory" },
  { id: "skills", label: "Skills" },
  { id: "files", label: "Files" },
  { id: "settings", label: "Settings" },
];

const WIDTH_STORAGE_KEY = "omp-ui:agents-inspector-width";
const INSPECTOR_DEFAULT_W = 368;
const INSPECTOR_MIN_W = 280;
const INSPECTOR_MAX_W = 540;
const STRIP_W = 68;

function readInspectorWidth(): number {
  try {
    const raw = Number(localStorage.getItem(WIDTH_STORAGE_KEY));
    if (Number.isFinite(raw) && raw >= INSPECTOR_MIN_W && raw <= INSPECTOR_MAX_W) return raw;
  } catch { /* ignore */ }
  return INSPECTOR_DEFAULT_W;
}

function PanelIcon({ id }: { id: InspectorPanel }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className="size-3.5" {...ICON_STROKE}>
      {id === "overview" && (
        <>
          <rect x="2.2" y="2.2" width="4.8" height="4.8" rx="1" />
          <rect x="9" y="2.2" width="4.8" height="4.8" rx="1" />
          <rect x="2.2" y="9" width="4.8" height="4.8" rx="1" />
          <rect x="9" y="9" width="4.8" height="4.8" rx="1" />
        </>
      )}
      {id === "connections" && (
        <>
          <path d="M6.4 9.6l3.2-3.2" />
          <path d="M5.2 10.8l-1.3 1.3a2.4 2.4 0 0 1-3.4-3.4l2.2-2.2a2.4 2.4 0 0 1 3.4 0" />
          <path d="M10.8 5.2l1.3-1.3a2.4 2.4 0 0 1 3.4 3.4l-2.2 2.2a2.4 2.4 0 0 1-3.4 0" />
        </>
      )}
      {id === "memory" && (
        <>
          <ellipse cx="8" cy="4.2" rx="5.2" ry="2.2" />
          <path d="M2.8 4.2v7.6c0 1.2 2.3 2.2 5.2 2.2s5.2-1 5.2-2.2V4.2" />
          <path d="M2.8 8c0 1.2 2.3 2.2 5.2 2.2s5.2-1 5.2-2.2" />
        </>
      )}
      {id === "skills" && (
        <>
          <path d="M3 3.2h7.6a2 2 0 0 1 2 2v8L9.2 11.4 5.8 13.2 3 11.8z" />
          <path d="M5.6 6.2h4.4M5.6 8.6h2.8" />
        </>
      )}
      {id === "files" && (
        <>
          <path d="M4 2.2h5.2L12.6 5.6v8.2a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V3.2a1 1 0 0 1 1-1z" />
          <path d="M9.2 2.2v3.4h3.4" />
        </>
      )}
      {id === "settings" && (
        <>
          <path d="M2 4.5h4.6M10.4 4.5H14M2 11.5h2.6M8.4 11.5H14" />
          <circle cx="8.5" cy="4.5" r="1.7" />
          <circle cx="6.5" cy="11.5" r="1.7" />
        </>
      )}
    </svg>
  );
}

function IconCollapse() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className="size-3.5 rotate-180" {...ICON_STROKE}>
      <path d="M10 4l-3.5 4 3.5 4" />
      <path d="M3.5 2.6v10.8" />
    </svg>
  );
}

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
    <div className="space-y-3 p-3.5">
      <p className={hint}>Private UTF-8 drafts, reports, and CSV tables scoped to this agent. Never added to project files automatically.</p>
      {loading && <p className={hint}>Loading saved outputs…</p>}
      {!loading && outputs.length === 0 && (
        <div className="rounded-lg border border-dashed border-line px-3 py-6 text-center text-xs text-ink-dim">
          No saved outputs yet. Save any reply from Home to keep it here.
        </div>
      )}
      <ul className="space-y-2">
        {outputs.map((o) => (
          <li key={o.id} className="space-y-2 rounded-lg border border-line bg-surface p-3">
            <div className={row}>
              <button
                type="button"
                className="mr-auto min-w-0 truncate text-left text-xs font-semibold text-ink hover:underline"
                onClick={() => setSelected(selected?.id === o.id ? null : o)}
              >
                {o.title}
              </button>
              <Chip mono>{o.kind.toUpperCase()}</Chip>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-xs text-ink-dim">
              <span className="tabular-nums">{when(o.at)}</span>
              {o.sources.length > 0 && <span>· {o.sources.length} source{o.sources.length === 1 ? "" : "s"}</span>}
              <span className="ml-auto flex items-center gap-1">
                <CopyButton text={o.body} />
                <Button size="xs" variant="ghost" onClick={() => downloadOutput(o)}>Download</Button>
                <Button size="xs" variant="ghost" tone="rose" onClick={() => void remove(o.id)}>Delete</Button>
              </span>
            </div>
            {selected?.id === o.id && (
              o.kind === "markdown" ? (
                <div className="max-h-64 overflow-auto rounded-md border border-line-soft bg-sunken/70 p-2.5 text-xs">
                  <Markdown text={o.body} compact allowHtmlPlan={false} />
                </div>
              ) : (
                <pre className="max-h-64 overflow-auto rounded-md border border-line-soft bg-sunken/70 p-2.5 font-mono text-xs whitespace-pre-wrap break-words text-ink">
                  {o.body}
                </pre>
              )
            )}
          </li>
        ))}
      </ul>
      {nextCursor !== null && (
        <Button size="xs" variant="ghost" disabled={loadingMore} onClick={() => void loadMore()}>
          {loadingMore ? "Loading…" : "Load more files"}
        </Button>
      )}
    </div>
  );
}

function OverviewPanel({
  agent,
  page,
  blocked,
  onOpenWork,
  onSelectPanel,
}: HomeProps & {
  blocked?: string;
  onOpenWork: (item: AgentItem | null) => void;
  onSelectPanel: (panel: InspectorPanel) => void;
}) {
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
  const activeGrants = page.grants.filter((g) => g.agentId === agent.agentId && g.revokedAt === null && g.source !== "peer" && g.source !== "worker").length;
  const model = page.models.find((m) => m.id === agent.modelId);
  const modelLabel = model ? (model.name ?? model.model) : agent.modelId ? shortModelLabel(agent.modelId) : "Not set";

  return (
    <div className="divide-y divide-line-soft">
      <Section title="Summary">
        <dl className="grid grid-cols-2 gap-2 rounded-md border border-line-soft bg-surface/80 p-2.5 text-xs">
          <div>
            <dt className="text-[11px] text-ink-faint">Mode</dt>
            <dd className="mt-0.5 font-medium text-ink">{agent.mode === "observe" ? "Observe" : "Act"}</dd>
          </div>
          <div>
            <dt className="text-[11px] text-ink-faint">Sources</dt>
            <dd className="mt-0.5">
              <button type="button" onClick={() => onSelectPanel("connections")} className="font-medium text-iris hover:underline">
                {activeGrants === 0 ? "None granted" : `${activeGrants} granted`}
              </button>
            </dd>
          </div>
          <div className="col-span-2 border-t border-line-soft pt-2">
            <dt className="text-[11px] text-ink-faint">Model</dt>
            <dd className="mt-0.5 flex items-center justify-between gap-2">
              <span className="truncate font-mono text-[11px] text-ink-mid">{modelLabel}</span>
              <button type="button" onClick={() => onSelectPanel("settings")} className="shrink-0 text-[11px] text-iris hover:underline">
                Edit
              </button>
            </dd>
          </div>
        </dl>
      </Section>

      {needsYou.length > 0 && (
        <Section title={`Needs you (${needsYou.length})`}>
          <div className="space-y-2">
            {needsYou.map((w) => (
              <div key={w.id}>
                {w.pending ? (
                  <fieldset disabled={agent.state === "archived" || !!blocked}>
                    <AgentDecision decision={w.pending} hostId={agent.hostId} compact />
                  </fieldset>
                ) : (
                  <button
                    type="button"
                    onClick={() => openAgents({ page: "queue", itemId: w.id }, agent.hostId)}
                    className="flex w-full items-start gap-2 rounded-md border border-rose-dim/50 bg-rose-wash/25 p-2.5 text-left text-xs text-rose hover:bg-rose-wash/40"
                  >
                    <Dot tone="rose" className="mt-1 shrink-0" />
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium text-ink">{w.summary}</span>
                      <span className="block text-rose">{w.item?.result ?? formatStatusLabel(w.item?.state ?? "blocked")}</span>
                    </span>
                  </button>
                )}
              </div>
            ))}
          </div>
        </Section>
      )}

      <Section
        title={`Responsibilities (${working.length})`}
        action={
          <Button size="xs" variant="ghost" onClick={() => openAgents({ page: "catalog" }, agent.hostId)}>
            Add job
          </Button>
        }
      >
        {working.length === 0 ? (
          <p className={hint}>No active responsibilities. Add a reviewed job from Templates or assign work from Home.</p>
        ) : (
          <ul className="space-y-1">
            {working.map((w) => (
              <li key={w.id}>
                <button
                  type="button"
                  className="block w-full rounded-md border border-line-soft bg-surface/80 px-2.5 py-2 text-left transition-colors hover:border-line hover:bg-hover"
                  onClick={() => w.item && onOpenWork(w.item)}
                >
                  <span className="block truncate text-xs font-medium text-ink">{w.summary}</span>
                  {w.next && <span className="mt-0.5 block text-[11px] tabular-nums text-ink-dim">Next: {when(w.next)}</span>}
                </button>
              </li>
            ))}
          </ul>
        )}
      </Section>

      {planned.length > 0 && (
        <Section title={`Planned (${planned.length})`}>
          <ul className="space-y-1.5 text-xs text-ink-mid">
            {planned.map((s) => (
              <li key={s.id} className="flex items-center justify-between gap-2 rounded-md bg-surface/70 px-2.5 py-1.5">
                <span className="truncate text-ink">{page.items.find((i) => i.id === s.itemId)?.summary ?? "Scheduled job"}</span>
                <span className="shrink-0 text-[11px] tabular-nums text-ink-dim">{s.nextAt ? when(s.nextAt) : "Paused"}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {suggestions.length > 0 && (
        <Section title={`Suggestions (${suggestions.length})`}>
          <div className="space-y-2">
            {suggestions.map((item) => (
              <ResponsibilityItem key={`${item.id}:${agent.epoch}`} agent={agent} page={page} item={item} />
            ))}
          </div>
        </Section>
      )}

      {recentDone.length > 0 && (
        <Section title="Recent completed">
          <ul className="space-y-1">
            {recentDone.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  onClick={() => openAgents({ page: "queue", itemId: item.id }, agent.hostId)}
                  className="flex w-full items-baseline justify-between gap-2 rounded px-1.5 py-1 text-left text-xs hover:bg-hover"
                >
                  <span className="truncate text-ink-mid">{item.summary}</span>
                  <span className="shrink-0 text-[11px] tabular-nums text-ink-faint">{when(item.updatedAt)}</span>
                </button>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {(draftInstalls.length > 0 || activeInstalls.length > 0) && (
        <Section title={`Template jobs (${activeInstalls.length} active, ${draftInstalls.length} draft)`}>
          <ul className="space-y-2 text-xs">
            {[...draftInstalls, ...activeInstalls].map((inst) => (
              <li key={inst.id} className={`${subCard} space-y-2`}>
                <div className={row}>
                  <span className="mr-auto truncate font-medium text-ink">{inst.templateId}</span>
                  <Chip tone={inst.stage === "active" ? "signal" : "copper"}>{formatStatusLabel(inst.stage)}</Chip>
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
          {jobFeedback && <p role="status" className="mt-2 text-xs text-ink-dim">{jobFeedback}</p>}
        </Section>
      )}

      <Section title="Actions">
        <div className="flex flex-wrap gap-1.5">
          <Button size="xs" variant="ghost" onClick={() => openAgents({ page: "queue" }, agent.hostId)}>
            Open Work queue
          </Button>
          <Button size="xs" variant="ghost" onClick={() => onOpenWork(null)}>
            Manage responsibilities
          </Button>
          <Button
            size="xs"
            variant="ghost"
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
          </Button>
        </div>

        {handoffOpen && (
          <form
            className={`${sectionCard} mt-3 space-y-2.5 text-xs`}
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
            <div className="font-semibold text-ink">Confirm Plan handoff (read-only Plan mode)</div>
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
          <ul className="mt-2.5 space-y-1 text-xs">
            {recordedHandoffs.map((h) => (
              <li key={`${h.itemId}:${h.tabId}`} className="flex items-center justify-between gap-2 rounded bg-surface/70 px-2 py-1">
                <button type="button" className={`${link} truncate`} onClick={() => void openSession(h.tabId)}>
                  Open Plan session ({h.tabId.slice(0, 8)})
                </button>
                <Chip tone={h.status === "open" ? "signal" : "neutral"}>{formatStatusLabel(h.status)}</Chip>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}

export function AgentInspector({
  agent,
  page,
  open,
  panel,
  onSelectPanel,
  onClose,
  blocked,
  sheet,
  showResponsibilities,
  onToggleResponsibilities,
}: HomeProps & {
  open: boolean;
  panel: InspectorPanel;
  onSelectPanel: (panel: InspectorPanel) => void;
  onClose: () => void;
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

  const [width, setWidth] = useState<number>(readInspectorWidth);
  const [previewWidth, setPreviewWidth] = useState<number | null>(null);
  const [resizing, setResizing] = useState(false);
  const drawerWidth = previewWidth ?? width;

  const panePresence = useAnimatedPresence(open && !sheet, 200);
  const paneVisible = open && !sheet && panePresence.visible;

  const agentRows = workFor(page).filter((w) => w.owner?.agentId === agent.agentId);
  const overviewBadge =
    agentRows.filter((w) => w.pending || w.item?.state === "blocked" || w.item?.state === "unknown").length +
    page.items.filter((i) => i.agentId === agent.agentId && i.state === "suggested").length;
  const grantBadge = page.grants.filter(
    (g) => g.agentId === agent.agentId && g.revokedAt === null && g.source !== "peer" && g.source !== "worker",
  ).length;

  function badgeFor(id: InspectorPanel): number {
    if (id === "overview") return overviewBadge;
    if (id === "connections") return grantBadge;
    return 0;
  }

  const activeMeta = visiblePanels.find((p) => p.id === panel) ?? visiblePanels[0]!;

  const content = (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain [overflow-wrap:anywhere]">
      {panel === "overview" && (
        showResponsibilities ? (
          <div className="space-y-3 p-3.5">
            <Button size="xs" variant="ghost" onClick={() => onToggleResponsibilities?.(false)}>Back to overview</Button>
            <AgentResponsibilities key={agent.epoch} agent={agent} page={page} />
          </div>
        ) : (
          <OverviewPanel
            agent={agent}
            page={page}
            blocked={blocked}
            onOpenWork={() => onToggleResponsibilities?.(true)}
            onSelectPanel={(next) => {
              onToggleResponsibilities?.(false);
              onSelectPanel(next);
            }}
          />
        )
      )}
      {panel === "connections" && !remoteSurface && (
        <div className="space-y-4 p-3.5">
          <HomeAccess key={agent.epoch} agent={agent} page={page} />
          {workspaceV1 ? (
            <AgentConnections agent={agent} page={page} />
          ) : (
            <p className={hint}>Update this host to configure owner connections here. Existing grants and bindings remain manageable here.</p>
          )}
          <AgentBindings key={`b:${agent.epoch}`} agent={agent} page={page} />
          <Delegation key={`d:${agent.epoch}`} agent={agent} page={page} />
        </div>
      )}
      {panel === "memory" && (
        <div className="space-y-4 p-3.5">
          <HomeKnowledge key={`mem:${agent.epoch}`} skill={false} agent={agent} page={page} />
          <div className="border-t border-line-soft pt-3">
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
      {panel === "skills" && (
        <div className="p-3.5">
          <HomeKnowledge key={`sk:${agent.epoch}`} skill agent={agent} page={page} />
        </div>
      )}
      {panel === "files" && <FilesPanel agent={agent} page={page} />}
      {panel === "settings" && !remoteSurface && (
        <div className="p-3.5">
          <HomeSettings
            key={agent.epoch}
            agent={agent}
            page={page}
            onOpenConnections={() => onSelectPanel("connections")}
          />
        </div>
      )}
    </div>
  );

  if (sheet) {
    return (
      <Sheet open={open} placement="right" label={`${agent.name} inspector`} onClose={onClose}>
        <div className="sticky top-0 z-10 border-b border-line bg-sunken">
          <div role="tablist" aria-label="Agent inspector sections" className="flex overflow-x-auto px-1 py-1">
            {visiblePanels.map((tab) => {
              const selected = panel === tab.id;
              const badge = badgeFor(tab.id);
              return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-label={tab.label}
                aria-selected={selected}
                onClick={() => {
                    onToggleResponsibilities?.(false);
                    onSelectPanel(tab.id);
                  }}
                  className={cn(
                    "relative flex min-h-11 shrink-0 flex-col items-center justify-center gap-0.5 rounded-md px-2.5 text-xs transition-colors",
                    selected ? "bg-raised text-ink" : "text-ink-dim hover:bg-hover hover:text-ink",
                  )}
                >
                  <PanelIcon id={tab.id} />
                  <span className="tab-label">{tab.label}</span>
                  {badge > 0 && (
                    <span className="absolute right-1 top-1 min-w-3.5 rounded-full bg-copper-wash px-1 text-center font-mono text-[10px] leading-3.5 text-copper">
                      {badge > 99 ? "99+" : badge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
        {content}
      </Sheet>
    );
  }

  return (
    <aside aria-label={`${agent.name} inspector`} className="ambient flex shrink-0 chrome-sunken">
      {panePresence.mounted && (
        <div
          inert={!open || undefined}
          onTransitionEnd={panePresence.onTransitionEnd}
          className={cn(
            "relative flex shrink-0 flex-col",
            !resizing && "transition-[width,opacity] duration-200 ease-out-quint motion-reduce:transition-none",
            paneVisible
              ? "border-l border-line opacity-100"
              : "overflow-hidden border-l-0 opacity-0",
          )}
          style={{ width: paneVisible ? drawerWidth : 0 }}
        >
          <ResizeHandle
            label="Resize agent inspector"
            edge="left"
            value={drawerWidth}
            min={INSPECTOR_MIN_W}
            max={INSPECTOR_MAX_W}
            defaultValue={INSPECTOR_DEFAULT_W}
            onPreview={setPreviewWidth}
            onCommit={(nextWidth) => {
              setWidth(nextWidth);
              setPreviewWidth(null);
              try { localStorage.setItem(WIDTH_STORAGE_KEY, String(nextWidth)); } catch { /* ignore */ }
            }}
            onDraggingChange={setResizing}
          />
          <div className="flex h-9 shrink-0 items-center gap-2 border-b border-line bg-surface/80 px-3">
            <span className="min-w-0 flex-1 truncate text-sm font-semibold text-ink">{activeMeta.label}</span>
            <IconButton label="Close inspector" onClick={onClose}>
              <IconCollapse />
            </IconButton>
          </div>
          {content}
        </div>
      )}

      <div
        role="tablist"
        aria-label="Agent inspector sections"
        aria-orientation="vertical"
        className="flex shrink-0 flex-col items-center gap-1 border-l border-line py-2"
        style={{ width: STRIP_W }}
      >
        {visiblePanels.map((tab) => {
          const active = open && panel === tab.id;
          const badge = badgeFor(tab.id);
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-label={tab.label}
              aria-selected={active}
              title={badge > 0 ? `${tab.label} (${badge})` : tab.label}
              onClick={() => onSelectPanel(tab.id)}
              className={cn(
                "relative flex w-[60px] flex-col items-center gap-0.5 rounded-md px-0.5 py-1.5 text-[11px] leading-3 transition-[background-color,color,transform] duration-150 active:scale-[0.95] motion-reduce:active:scale-100",
                active ? "bg-raised text-ink" : "text-ink-dim hover:bg-hover hover:text-ink-mid",
              )}
            >
              <PanelIcon id={tab.id} />
              <span className="tab-label max-w-full truncate">{tab.stripLabel ?? tab.label}</span>
              {badge > 0 && (
                <span
                  aria-hidden
                  className={cn(
                    "absolute right-1 top-0.5 min-w-3.5 rounded-full px-1 text-center font-mono text-[10px] leading-3.5",
                    tab.id === "overview"
                      ? "bg-copper-wash text-copper"
                      : "bg-signal-wash text-signal",
                  )}
                >
                  {badge > 99 ? "99+" : badge}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </aside>
  );
}
