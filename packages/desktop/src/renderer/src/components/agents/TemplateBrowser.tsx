import { useEffect, useMemo, useRef, useState } from "react";
import type { AgentInstall, AgentPage, AgentSummary, AgentTemplateRecord } from "@omp-ui/core/agents/types";
import { BUNDLED_KITS, BUNDLED_TEMPLATES } from "@omp-ui/core/agents/template-catalog";
import {
  canonicalTemplateJson,
  matchTemplate,
  parseAgentTemplate,
  type AgentTemplate,
  type TemplateReadiness,
} from "@omp-ui/core/agents/templates";
import { cn } from "../../lib/cn";
import { useCompactShell } from "../../lib/responsive";
import { useStore } from "../../store";
import { Markdown } from "../Markdown";
import { Button, Chip, IconSearch, Label } from "../ui";
import { agentCommand, refOf } from "./actions";
import { AgentMark } from "./AgentMark";
import { compactField, field, sectionCard, subCard } from "./HomeControls";
import { JobSetup } from "./JobSetup";

type FilterKey = "all" | "ready" | "no-connections" | "popular" | "mine" | "community";

const READINESS_LABEL: Record<TemplateReadiness, { text: string; tone: "signal" | "copper" | "neutral" | "rose" }> = {
  ready: { text: "Ready", tone: "signal" },
  "needs-model": { text: "Needs model", tone: "copper" },
  "needs-connection": { text: "Needs connection", tone: "copper" },
  "needs-access": { text: "Needs access", tone: "copper" },
  unsupported: { text: "Unsupported", tone: "rose" },
};

interface CatalogEntry {
  template: AgentTemplate;
  digest: string;
  origin: "bundled" | "local" | "community";
  readiness: TemplateReadiness;
}

/**
 * Searchable master-detail template catalog with sticky category headings,
 * keyboard navigation, kits, Describe a job, JSON import/export, and JobSetup handoff.
 */
export function TemplateBrowser({
  page,
  initialTemplateId,
  initialInstallId,
  defaultAgent,
  onSelectBlank,
  onFinished,
}: {
  page: AgentPage;
  initialTemplateId?: string | null;
  initialInstallId?: string | null;
  defaultAgent?: AgentSummary | null;
  onSelectBlank: () => void;
  onFinished: (agentId: string) => void;
}) {
  const fetchAgentPage = useStore((s) => s.fetchAgentPage);
  const submitAgent = useStore((s) => s.submitAgent);
  const routinesEnabled = useStore((s) => s.state?.routinesEnabled === true);
  const compact = useCompactShell();

  const [records, setRecords] = useState<AgentTemplateRecord[]>([]);
  const [catalogResources, setCatalogResources] = useState(page.resources);
  const [resumedDraft, setResumedDraft] = useState<AgentInstall | null>(null);
  const [selectedKitId, setSelectedKitId] = useState<string | null>(null);
  const [kitChecks, setKitChecks] = useState<Record<string, boolean>>({});
  const [kitBusy, setKitBusy] = useState(false);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<FilterKey>("all");
  const [selectedId, setSelectedId] = useState<string | null>(initialTemplateId ?? BUNDLED_TEMPLATES[0]?.id ?? null);
  const [settingUp, setSettingUp] = useState(false);
  const [describing, setDescribing] = useState(false);
  const [goalText, setGoalText] = useState("");
  const [importing, setImporting] = useState(false);
  const [importJson, setImportJson] = useState("");
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [narrowDetail, setNarrowDetail] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let active = true;
    void fetchAgentPage(page.hostId, { page: "catalog", limit: 100 })
      .then((res) => {
        if (!active) return;
        if (res.templates) setRecords(res.templates);
        setCatalogResources(res.resources);
      })
      .catch(() => {});
    return () => { active = false; };
  }, [fetchAgentPage, page.hostId, page.seq]);

  // Restore exact draft (owner, installId, revision, jobKey, resourceIds, skillIds, schedule, saved inputs)
  // paginating across all installs so drafts beyond the first page are never missed.
  useEffect(() => {
    if (!initialInstallId || !defaultAgent) return;
    let active = true;
    void (async () => {
      let cursor: number | undefined;
      for (let p = 0; p < 10; p++) {
        const res = await fetchAgentPage(page.hostId, {
          page: "installs",
          ref: refOf(defaultAgent),
          limit: 50,
          ...(cursor !== undefined ? { cursor } : {}),
        });
        if (!active) return;
        const match = res.installs?.find((i) => i.id === initialInstallId);
        if (match) {
          setSelectedId(match.templateId);
          setResumedDraft(match);
          setSettingUp(true);
          return;
        }
        if (res.next === null) break;
        cursor = res.next;
      }
    })().catch(() => {});
    return () => { active = false; };
  }, [defaultAgent, fetchAgentPage, initialInstallId, page.hostId]);

  const entries = useMemo<CatalogEntry[]>(() => {
    const hasModel = page.models.length > 0 || (page.ompModelCount ?? 0) > 0;
    const rawList: Array<{ template: AgentTemplate; digest: string; origin: "bundled" | "local" | "community" }> = [];
    if (records.length > 0) {
      for (const rec of records) {
        try {
          rawList.push({ template: parseAgentTemplate(rec.manifest), digest: rec.digest, origin: rec.origin });
        } catch { /* skip malformed */ }
      }
    } else {
      for (const t of BUNDLED_TEMPLATES) {
        rawList.push({ template: t, digest: "", origin: "bundled" });
      }
    }
    return rawList.map((r) => ({
      ...r,
      readiness: matchTemplate(r.template, catalogResources, { hasModel, routinesEnabled }),
    }));
  }, [catalogResources, page.models.length, page.ompModelCount, records, routinesEnabled]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return entries
      .filter((e) => {
        if (filter === "ready" && e.readiness !== "ready") return false;
        if (filter === "no-connections" && e.template.jobs.some((j) => j.needs.length > 0)) return false;
        if (filter === "popular" && !e.template.tags.includes("popular")) return false;
        if (filter === "mine" && e.origin !== "local") return false;
        if (filter === "community" && e.origin !== "community") return false;
        if (!q) return true;
        return (
          e.template.name.toLowerCase().includes(q) ||
          e.template.purpose.toLowerCase().includes(q) ||
          e.template.category.toLowerCase().includes(q) ||
          e.template.tags.some((t) => t.toLowerCase().includes(q))
        );
      })
      .sort((a, b) => {
        // Available bindings first, then name and ID
        const ra = a.readiness === "ready" ? 0 : 1;
        const rb = b.readiness === "ready" ? 0 : 1;
        if (ra !== rb) return ra - rb;
        const nc = a.template.name.localeCompare(b.template.name);
        return nc !== 0 ? nc : a.template.id.localeCompare(b.template.id);
      });
  }, [entries, filter, search]);

  const grouped = useMemo(() => {
    const map = new Map<string, CatalogEntry[]>();
    for (const e of filtered) {
      const list = map.get(e.template.category) ?? [];
      list.push(e);
      map.set(e.template.category, list);
    }
    return [...map.entries()];
  }, [filtered]);

  const selected = filtered.find((e) => e.template.id === selectedId) ?? filtered[0] ?? null;

  async function importTemplate() {
    setError(null);
    setStatusMsg(null);
    try {
      const parsed = parseAgentTemplate(importJson);
      const manifest = canonicalTemplateJson(parsed);
      const data = new TextEncoder().encode(manifest);
      const hashBuf = await crypto.subtle.digest("SHA-256", data);
      const digest = Array.from(new Uint8Array(hashBuf), (b) => b.toString(16).padStart(2, "0")).join("");
      const receipt = await submitAgent(
        agentCommand(null, { kind: "saveTemplate", manifest, digest, origin: "local" }, 0),
        page.hostId,
      );
      if (receipt.status === "blocked" || receipt.status === "conflict") {
        setError(receipt.reason ?? "Could not import template.");
        return;
      }
      setImporting(false);
      setImportJson("");
      setSelectedId(parsed.id);
      setStatusMsg(`Imported "${parsed.name}" (v${parsed.version}) into My templates.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Invalid template JSON.");
    }
  }

  async function submitDescribeGoal() {
    if (!goalText.trim()) return;
    setError(null);
    setStatusMsg(null);
    const active = defaultAgent ?? page.agents.find((a) => a.state === "active" && a.modelId);
    if (!active) {
      setError("Create or select an active agent with an available model to draft a template with inference, or use Import JSON.");
      return;
    }
    const receipt = await submitAgent(
      agentCommand(refOf(active), { kind: "draftTemplate", goal: goalText.trim() }, active.revision),
      page.hostId,
    );
    if (receipt.status === "accepted") {
      setStatusMsg("Draft request queued via restricted read-only inference.");
      setDescribing(false);
      setGoalText("");
    } else {
      setError(receipt.reason ?? "Could not start draft.");
    }
  }

  function exportSelected() {
    if (!selected) return;
    const json = JSON.stringify(selected.template, null, 2);
    const blob = new Blob([json], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${selected.template.id}-v${selected.template.version}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  if (settingUp && selected) {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
        <div className="mx-auto max-w-2xl">
          <JobSetup
            page={page}
            template={selected.template}
            digest={selected.digest}
            defaultAgent={defaultAgent}
            resumeInstall={resumedDraft}
            onDone={onFinished}
            onCancel={() => { setSettingUp(false); setResumedDraft(null); }}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-sunken/50 px-4 py-2">
        <div className="relative min-w-44 flex-1">
          <IconSearch className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-faint" />
          <input
            type="search"
            aria-label="Search templates"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search jobs & templates…"
            className={cn(compactField, "w-full pl-7")}
          />
        </div>
        <div className="flex flex-wrap gap-1" role="group" aria-label="Template filters">
          {([
            ["all", "Recommended"],
            ["ready", "Ready to use"],
            ["no-connections", "No connections"],
            ["popular", "Popular"],
            ["mine", "My templates"],
            ["community", "Community"],
          ] as Array<[FilterKey, string]>).map(([k, label]) => (
            <Button
              key={k}
              size="xs"
              selected={filter === k}
              onClick={() => setFilter(k)}
            >
              {label}
            </Button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <Button size="xs" variant="ghost" onClick={() => setDescribing(!describing)}>Describe a job</Button>
          <Button size="xs" variant="ghost" onClick={() => setImporting(!importing)}>Import JSON</Button>
          <Button size="xs" variant="outline" onClick={onSelectBlank}>Blank agent</Button>
        </div>
      </div>

      {describing && (
        <div className="shrink-0 space-y-2 border-b border-line bg-sunken/80 px-4 py-3 text-xs">
          <p className="font-medium text-ink">Describe a job (explicitly confirmed read-only template draft)</p>
          <div className="flex flex-wrap gap-2">
            <input
              value={goalText}
              onChange={(e) => setGoalText(e.target.value)}
              placeholder="Example: Every Monday morning summarize open bug issues in my selected project…"
              className={`${field} mt-0 min-w-52 flex-1`}
            />
            <Button size="xs" variant="solid" onClick={() => void submitDescribeGoal()}>Draft</Button>
            <Button size="xs" variant="ghost" onClick={() => setDescribing(false)}>Cancel</Button>
          </div>
        </div>
      )}

      {importing && (
        <div className="shrink-0 space-y-2 border-b border-line bg-sunken/80 px-4 py-3 text-xs">
          <p className="font-medium text-ink">Import versioned JSON template (validated, no credentials or executable code)</p>
          <textarea
            rows={4}
            value={importJson}
            onChange={(e) => setImportJson(e.target.value)}
            placeholder='{"schema":1,"id":"my-job","version":1,...}'
            className={`${field} mt-0 font-mono text-xs`}
          />
          <div className="flex gap-2">
            <Button size="xs" variant="solid" onClick={() => void importTemplate()}>Validate &amp; import</Button>
            <Button size="xs" variant="ghost" onClick={() => setImporting(false)}>Cancel</Button>
          </div>
        </div>
      )}

      {(statusMsg || error) && (
        <div className="shrink-0 border-b border-line px-4 py-1.5 text-xs">
          {statusMsg && <span role="status" className="text-signal">{statusMsg}</span>}
          {error && <span role="alert" className="text-rose">{error}</span>}
        </div>
      )}

      <div className="flex min-h-0 flex-1 overflow-hidden">
        {(!compact || !narrowDetail) && (
          <div
            ref={listRef}
            className={cn(
              "min-h-0 overflow-y-auto bg-sunken",
              compact ? "flex-1" : "w-[32%] min-w-60 max-w-sm border-r border-line",
            )}
          >
            <div className="border-b border-line p-2.5">
              <div className="mb-1.5 px-1 text-[11px] font-semibold uppercase tracking-wide text-ink-dim">Starter kits</div>
              <div className="space-y-1">
                {BUNDLED_KITS.map((kit) => {
                  const openKit = selectedKitId === kit.id;
                  return (
                    <div key={kit.id} className="rounded-md border border-line bg-surface">
                      <button
                        type="button"
                        aria-expanded={openKit}
                        onClick={() => setSelectedKitId(openKit ? null : kit.id)}
                        className="block w-full px-2.5 py-2 text-left hover:bg-hover"
                      >
                        <span className="block text-xs font-medium text-ink">{kit.name} ({kit.templateIds.length} jobs)</span>
                        <span className="block text-[11px] text-ink-dim">{kit.description}</span>
                      </button>
                      {openKit && (
                        <div className="space-y-1.5 border-t border-line-soft px-2.5 py-2">
                          {kit.templateIds.map((tid) => {
                            const member = entries.find((e) => e.template.id === tid);
                            if (!member) return null;
                            const checked = kitChecks[`${kit.id}:${tid}`] ?? true;
                            return (
                              <div key={tid} className="flex items-center gap-1.5 text-[11px]">
                                <input
                                  type="checkbox"
                                  aria-label={`Include ${member.template.name}`}
                                  checked={checked}
                                  onChange={(e) => setKitChecks((prev) => ({ ...prev, [`${kit.id}:${tid}`]: e.target.checked }))}
                                />
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSelectedId(tid);
                                    if (compact) setNarrowDetail(true);
                                  }}
                                  className="flex min-w-0 flex-1 items-center justify-between gap-2 rounded px-1 py-0.5 text-left text-ink-mid hover:bg-hover hover:text-ink"
                                >
                                  <span className="truncate">{member.template.name}</span>
                                  <Chip tone={READINESS_LABEL[member.readiness].tone}>{READINESS_LABEL[member.readiness].text}</Chip>
                                </button>
                              </div>
                            );
                          })}
                          {defaultAgent && (
                            <Button
                              size="xs"
                              variant="solid"
                              disabled={kitBusy}
                              onClick={async () => {
                                const pickedIds = kit.templateIds.filter((tid) => kitChecks[`${kit.id}:${tid}`] ?? true);
                                if (pickedIds.length === 0) return;
                                setKitBusy(true);
                                setError(null);
                                try {
                                  let created = 0;
                                  const rev = defaultAgent.revision;
                                  for (const tid of pickedIds) {
                                    const member = entries.find((e) => e.template.id === tid);
                                    if (!member) continue;
                                    const rec = await submitAgent(
                                      agentCommand(
                                        { hostId: page.hostId, agentId: defaultAgent.agentId },
                                        {
                                          kind: "prepareJob",
                                          templateId: member.template.id,
                                          version: member.template.version,
                                          digest: member.digest,
                                          inputs: {},
                                          resourceIds: [],
                                          skillIds: member.template.skills.map((s) => s.id),
                                        },
                                        rev,
                                      ),
                                      page.hostId,
                                    );
                                    if (rec.status === "accepted") created++;
                                  }
                                  setStatusMsg(`Prepared ${created} job draft(s) from ${kit.name} for review in ${defaultAgent.name}'s Overview.`);
                                } finally {
                                  setKitBusy(false);
                                }
                              }}
                            >
                              Create selected drafts
                            </Button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {grouped.length === 0 ? (
              <p className="p-4 text-xs text-ink-dim">No templates match your filter.</p>
            ) : (
              grouped.map(([category, items]) => (
                <div key={category}>
                  <div className="sticky top-0 z-10 border-y border-line-soft bg-sunken/95 px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-ink-dim backdrop-blur-xs">
                    {category}
                  </div>
                  <div className="divide-y divide-line-soft">
                    {items.map((entry) => {
                      const active = selected?.template.id === entry.template.id;
                      const badge = READINESS_LABEL[entry.readiness];
                      return (
                        <button
                          key={`${entry.template.id}@${entry.template.version}`}
                          type="button"
                          aria-current={active ? "true" : undefined}
                          onClick={() => {
                            setSelectedId(entry.template.id);
                            if (compact) setNarrowDetail(true);
                          }}
                          className={cn(
                            "flex w-full items-start gap-2.5 px-3 py-2.5 text-left transition-colors",
                            active ? "bg-raised" : "hover:bg-hover",
                          )}
                        >
                          <AgentMark
                            profile={{ mark: entry.template.mark, accent: entry.template.accent, imageDigest: null }}
                            size={28}
                            busy={false}
                            decorative
                          />
                          <span className="min-w-0 flex-1">
                            <span className="flex items-center justify-between gap-1.5">
                              <span className="truncate text-xs font-semibold text-ink">{entry.template.name}</span>
                              <Chip tone={badge.tone}>{badge.text}</Chip>
                            </span>
                            <span className="mt-0.5 line-clamp-2 block text-[11px] text-ink-dim">{entry.template.purpose}</span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {(!compact || narrowDetail) && selected && (
          <div className="stage-surface min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
            <div className="mx-auto max-w-2xl space-y-5">
              {compact && (
                <Button size="xs" variant="ghost" onClick={() => setNarrowDetail(false)}>Back to catalog</Button>
              )}
              <header className={`${sectionCard} edge-lit flex items-start gap-3.5`}>
                <AgentMark
                  profile={{ mark: selected.template.mark, accent: selected.template.accent, imageDigest: null }}
                  size={36}
                  busy={false}
                  decorative
                />
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="font-display text-xl font-semibold text-ink">{selected.template.name}</h2>
                    <Chip tone={READINESS_LABEL[selected.readiness].tone}>
                      {READINESS_LABEL[selected.readiness].text}
                    </Chip>
                    {selected.origin !== "bundled" && <Chip>{selected.origin === "community" ? "Unverified community" : "My template"}</Chip>}
                  </div>
                  <p className="text-sm leading-relaxed text-ink-mid">{selected.template.purpose}</p>
                </div>
              </header>

              {selected.template.jobs.map((job) => (
                <section key={job.key} className={`${sectionCard} space-y-3.5 text-xs`}>
                  <div className="space-y-1">
                    <h3 className="text-sm font-semibold text-ink">{job.title}</h3>
                    <p className="text-ink-mid"><strong className="text-ink">First question:</strong> {job.firstQuestion}</p>
                  </div>
                  <div className={`${subCard} space-y-1.5`}>
                    <Label>Example result (illustrative)</Label>
                    <div className="text-xs text-ink">
                      <Markdown text={job.examples[0] ?? ""} compact allowHtmlPlan={false} />
                    </div>
                  </div>
                  <dl className="grid gap-3 border-t border-line-soft pt-3 sm:grid-cols-2">
                    <div>
                      <dt className="text-[11px] text-ink-faint">Trigger (starts off)</dt>
                      <dd className="mt-0.5 font-medium text-ink">
                        {job.trigger === "clock" ? `Scheduled (${job.cron})` : job.trigger === "beforeEvent" ? `${job.leadMinutes}m before event` : job.trigger}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-ink-faint">Output &amp; reporting</dt>
                      <dd className="mt-0.5 font-medium text-ink">Private Home ({job.output})</dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-ink-faint">Required connections</dt>
                      <dd className="mt-0.5 font-medium text-ink">{job.needs.length > 0 ? job.needs.join(", ") : "None"}</dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-ink-faint">Approval boundary</dt>
                      <dd className="mt-0.5 text-ink-mid">{job.limits}</dd>
                    </div>
                  </dl>
                </section>
              ))}

              <div className="flex flex-wrap items-center gap-2">
                <Button variant="solid" disabled={selected.readiness === "unsupported"} onClick={() => setSettingUp(true)}>
                  Set up &amp; try once
                </Button>
                <Button variant="ghost" onClick={exportSelected}>Export JSON</Button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
