import { useEffect, useMemo, useState } from "react";
import type { Accent, AgentPage, AgentStyle, Mark, PromotionEntry } from "@omp-ui/core/agents/types";
import type { AgentProposalDraft } from "@omp-ui/core/agents/agent-tool-args";
import { SPECIALIST_PRESETS } from "@omp-ui/core/agents/template-catalog";
import { isValidTimeZone } from "@omp-ui/core/scheduled-prompt";
import { useStore } from "../../store";
import { Button } from "../ui";
import { agentCommand } from "./actions";
import { AgentImport } from "./AgentImport";
import { AgentMark, AgentMarkPicker } from "./AgentMark";
import {
  AgentModelControl,
  pickDefaultAgentModel,
  useAgentHostCatalog,
  useAgentHostFavorites,
} from "./AgentModelControl";
import { field, localZone } from "./HomeControls";

const INTEREST_OPTIONS = ["Work & projects", "Operations & monitoring", "Learning & reading", "Personal & household", "Other"] as const;

/**
 * Guided agent creation: "Get to know me" interview, specialist preset picker,
 * start from scratch, create from session, and Hermes/OpenClaw import.
 */
export function AgentCreate({
  page,
  initialMode = "scratch",
  initialSessionId,
  proposalDraft,
  proposalTabId,
  onCancel,
  onCreated,
}: {
  page: AgentPage;
  initialMode?: "scratch" | "learn" | "import" | "promote";
  initialSessionId?: string;
  /** A staged `omp-ui_agents_propose_create` draft; prefills the form and shows the review banner. */
  proposalDraft?: AgentProposalDraft | null;
  /** The tab that staged `proposalDraft`, so cancel drops the right main registry entry even after a tab switch. */
  proposalTabId?: string | null;
  onCancel: () => void;
  onCreated?: (agentId: string) => void;
}) {
  const submitAgent = useStore((s) => s.submitAgent);
  const fetchAgentPage = useStore((s) => s.fetchAgentPage);
  const openAgents = useStore((s) => s.openAgents);
  const consumeAgentProposal = useStore((s) => s.consumeAgentProposal);
  const state = useStore((s) => s.state);
  const activeTabId = useStore((s) => s.activeTabId);
  // Cancelling the dialog drops the staged draft in main too: the model's
  // answer text is already stale, and the RAM registry keeps no residue.
  // The draft was staged for the active tab, which is this session's tab.
  const cancel = () => {
    const targetTabId = proposalTabId ?? activeTabId;
    if (proposalDraft != null && targetTabId !== null) consumeAgentProposal(targetTabId);
    onCancel();
  };
  const [mode, setMode] = useState<"scratch" | "learn" | "import" | "promote">(initialMode);
  const [promoteSessionId, setPromoteSessionId] = useState(initialSessionId ?? "");
  const [promoteEntries, setPromoteEntries] = useState<PromotionEntry[]>([]);
  const [promoteSel, setPromoteSel] = useState<Record<string, "message" | "fact" | "skill" | "">>({});
  const [promoteSuggestion, setPromoteSuggestion] = useState("");

  const promotableSessions = useMemo(() => {
    const local = page.hostId === state?.agentFeatures?.hostId;
    const remote = local ? undefined : state?.remoteInstances.find((r) => r.agentFeatures?.hostId === page.hostId);
    const list = (local ? state?.projects : remote?.projects)?.flatMap((p) => p.sessions) ?? [];
    return list.filter((s) => s.sessionId && !s.private && s.live !== "missing");
  }, [page.hostId, state]);

  useEffect(() => {
    if (mode !== "promote") return;
    if (!promoteSessionId && activeTabId) {
      const match = promotableSessions.find((s) => s.tabId === activeTabId);
      if (match?.sessionId) setPromoteSessionId(match.sessionId);
    }
  }, [activeTabId, mode, promotableSessions, promoteSessionId]);

  useEffect(() => {
    if (mode !== "promote" || !promoteSessionId) { setPromoteEntries([]); return; }
    let cancelled = false;
    void fetchAgentPage(page.hostId, { page: "importPreview", promotionSessionId: promoteSessionId })
      .then((res) => { if (!cancelled) setPromoteEntries(res.promotion ?? []); })
      .catch(() => { if (!cancelled) setPromoteEntries([]); });
    return () => { cancelled = true; };
  }, [fetchAgentPage, mode, page.hostId, promoteSessionId]);
  const [step, setStep] = useState(0);
  const [interests, setInterests] = useState<string[]>([]);
  const [frustration, setFrustration] = useState("");
  const [desiredOutput, setDesiredOutput] = useState<AgentStyle>("balanced");
  const [quietNote, setQuietNote] = useState("Evenings after 20:00 and weekends");

  const { models: catalogModels, instanceId } = useAgentHostCatalog(page.hostId, page.models);
  const favorites = useAgentHostFavorites(instanceId);
  const [name, setName] = useState(() => proposalDraft?.name || "Atlas");
  const [purpose, setPurpose] = useState(() =>
    proposalDraft?.purpose || "Help keep track of commitments, summaries, and follow-ups.",
  );
  const [mark, setMark] = useState<Mark>("apex");
  const [accent, setAccent] = useState<Accent>("signal");
  const [modelId, setModelId] = useState<string | null>(() =>
    proposalDraft?.modelId !== undefined ? proposalDraft.modelId : page.models[0]?.id ?? null,
  );
  const [thinkingLevel, setThinkingLevel] = useState<string | null>(() => proposalDraft?.thinkingLevel ?? null);
  const [instructions, setInstructions] = useState(() => proposalDraft?.instructions ?? "");
  const [avatar, setAvatar] = useState(() => proposalDraft?.avatar ?? "");
  const [timeZone, setTimeZone] = useState(() => proposalDraft?.timeZone ?? localZone);
  const [modelTouched, setModelTouched] = useState(() => proposalDraft?.modelId != null || proposalDraft?.thinkingLevel != null);
  const [makePrimary, setMakePrimary] = useState(false);
  const [createdAgent, setCreatedAgent] = useState<{ agentId: string; revision: number } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (modelTouched || modelId !== null || catalogModels.length === 0) return;
    const picked = pickDefaultAgentModel(catalogModels, favorites);
    if (picked !== null) setModelId(picked);
  }, [catalogModels, favorites, modelId, modelTouched]);

  function applyPreset(presetId: string) {
    const p = SPECIALIST_PRESETS.find((x) => x.id === presetId);
    if (!p) return;
    setName(p.name);
    setPurpose(p.purpose);
    setMark(p.mark);
    setAccent(p.accent);
    setDesiredOutput(p.style);
  }

  async function create() {
    if (!name.trim() || saving) return;
    const effectiveZone = timeZone.trim() || localZone;
    if (!isValidTimeZone(effectiveZone)) {
      setError("Enter a valid IANA time zone such as America/Chicago or UTC.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      let agentId = createdAgent?.agentId ?? null;
      let revision = createdAgent?.revision ?? 0;
      if (agentId === null) {
        const fullPurpose = [
          purpose.trim(),
          interests.length > 0 ? `Focus areas: ${interests.join(", ")}.` : "",
          frustration.trim() ? `Avoid: ${frustration.trim()}.` : "",
        ].filter(Boolean).join(" ");
        const receipt = await submitAgent(
          agentCommand(
            null,
            {
              kind: "create",
              name: name.trim(),
              avatar: avatar.trim(),
              purpose: fullPurpose,
              modelId,
              thinkingLevel,
              timeZone: effectiveZone,
            },
            0,
          ),
          page.hostId,
        );
        if (receipt.status === "blocked" || receipt.status === "conflict") {
          setError(receipt.reason ?? "Could not create agent.");
          return;
        }
        agentId = receipt.id;
        revision = receipt.revision;
        setCreatedAgent({ agentId, revision });
        await submitAgent(
          agentCommand(
            { hostId: page.hostId, agentId },
            { kind: "profile", patch: { mark, accent, style: desiredOutput, setupStage: "complete" } },
            0,
          ),
          page.hostId,
        );
      }
      const ref = { hostId: page.hostId, agentId };
      // A staged proposal's standing instructions ride as a follow-up edit on
      // the fresh receipt (the create intent carries no instructions field);
      // only when the draft carried text and the human kept it.
      if (proposalDraft != null && instructions.trim() !== "") {
        const edit = await submitAgent(
          agentCommand(ref, { kind: "edit", patch: { instructions: instructions.trim() } }, revision),
          page.hostId,
        );
        if (edit.status === "blocked" || edit.status === "conflict") {
          if (edit.status === "conflict") setCreatedAgent({ agentId, revision: edit.revision });
          setError(edit.reason ?? "Could not apply the proposed instructions; the agent exists — paste them in Team.");
          return;
        }
      }
      if (makePrimary) {
        const st = useStore.getState();
        const localId = st.state?.agentFeatures?.hostId ?? page.hostId;
        const controllerRev = st.agentsByHost[localId]?.primaryRevision ?? page.primaryRevision;
        await submitAgent(
          agentCommand(null, { kind: "setPrimary", ref }, controllerRev),
          localId,
        );
      }
      const targetTabId = proposalTabId ?? activeTabId;
      if (proposalDraft != null && targetTabId !== null) consumeAgentProposal(targetTabId);
      onCreated?.(agentId);
      openAgents({ page: "team", ref }, page.hostId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create agent.");
    } finally {
      setSaving(false);
    }
  }

  if (mode === "import") {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
        <div className="mx-auto max-w-2xl space-y-4">
          <div className="flex items-center gap-2">
            <Button size="xs" variant="ghost" onClick={() => setMode("scratch")}>Back to create</Button>
            <Button size="xs" variant="ghost" className="ml-auto" onClick={cancel}>Cancel</Button>
          </div>
          <AgentImport
            hostId={page.hostId}
            onFinish={(agentId) => {
              onCreated?.(agentId);
              openAgents({ page: "team", ref: { hostId: page.hostId, agentId } }, page.hostId);
            }}
          />
        </div>
      </div>
    );
  }

  if (mode === "promote") {
    const pickedIds = (t: "message" | "fact" | "skill") =>
      promoteEntries.filter((e) => promoteSel[e.id] === t).map((e) => e.id);
    const hasPick = promoteEntries.some((e) => !!promoteSel[e.id]);
    return (
      <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
        <form
          className="mx-auto max-w-2xl space-y-4 text-sm"
          onSubmit={async (e) => {
            e.preventDefault();
            if (saving || !name.trim() || !promoteSessionId || !hasPick) return;
            setSaving(true);
            setError(null);
            try {
              const receipt = await submitAgent(
                agentCommand(
                  null,
                  {
                    kind: "promote",
                    sessionId: promoteSessionId,
                    name: name.trim(),
                    messageIds: pickedIds("message"),
                    knowledgeIds: pickedIds("fact"),
                    skillIds: pickedIds("skill"),
                    suggestions: promoteSuggestion.trim() ? [promoteSuggestion.trim()] : [],
                  },
                  0,
                ),
                page.hostId,
              );
              if (receipt.status === "blocked" || receipt.status === "conflict") {
                setError(receipt.reason ?? "Could not promote session.");
                return;
              }
              onCreated?.(receipt.id);
              openAgents({ page: "team", ref: { hostId: page.hostId, agentId: receipt.id } }, page.hostId);
            } finally {
              setSaving(false);
            }
          }}
        >
          <div className="flex items-center gap-2">
            <h2 className="mr-auto font-display text-lg font-semibold text-ink">Create agent from session</h2>
            <Button size="xs" variant="ghost" onClick={() => setMode("scratch")}>Back to create</Button>
            <Button size="xs" variant="ghost" onClick={cancel}>Cancel</Button>
          </div>
          <label className="grid gap-1 text-xs">
            Agent name
            <input required maxLength={80} className={field} value={name} onChange={(e) => setName(e.target.value)} placeholder="Release Assistant" />
          </label>
          <label className="grid gap-1 text-xs">
            Source non-private session
            <select required className={field} value={promoteSessionId} onChange={(e) => { setPromoteSessionId(e.target.value); setPromoteSel({}); }}>
              <option value="">Choose a non-Private session</option>
              {promotableSessions.map((s) => (
                <option key={s.tabId} value={s.sessionId!}>{s.title}</option>
              ))}
            </select>
          </label>
          <p className="text-xs text-ink-dim">Select up to 12 excerpts. The new agent starts paused with no grants or model; the original session stays unchanged.</p>
          {promoteEntries.map((entry) => (
            <label key={entry.id} className="grid gap-1 border-l-2 border-line pl-3 text-xs">
              <span className="text-ink-dim">{entry.role === "user" ? "You" : "Assistant"}</span>
              <span className="whitespace-pre-wrap break-words text-ink">{entry.text}</span>
              <select className={field} value={promoteSel[entry.id] ?? ""} onChange={(e) => setPromoteSel((prev) => ({ ...prev, [entry.id]: e.target.value as "message" | "fact" | "skill" | "" }))}>
                <option value="">Skip</option>
                <option value="message">Home excerpt</option>
                <option value="fact">Private fact</option>
                <option value="skill">Inactive skill</option>
              </select>
            </label>
          ))}
          <label className="grid gap-1 text-xs">
            Suggested responsibility (optional)
            <textarea className={field} rows={2} maxLength={1000} value={promoteSuggestion} onChange={(e) => setPromoteSuggestion(e.target.value)} />
          </label>
          {error && <p role="alert" className="text-xs text-rose">{error}</p>}
          <Button type="submit" variant="solid" disabled={saving || !name.trim() || !promoteSessionId || !hasPick}>
            {saving ? "Promoting…" : "Promote selection"}
          </Button>
        </form>
      </div>
    );
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:px-8">
      <div className="mx-auto max-w-2xl space-y-5">
        {proposalDraft != null && (
          <p
            role="note"
            className="rounded-md border border-signal bg-signal-wash px-3 py-2 text-xs text-ink"
          >
            Proposed by this session's model — review every field before creating.
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="font-display text-xl font-semibold text-ink mr-auto">
            {mode === "learn" ? "Get to know me" : "Create an agent"}
          </h2>
          <Button size="xs" variant={mode === "learn" ? "solid" : "ghost"} onClick={() => { setMode("learn"); setStep(0); }}>
            Guided interview
          </Button>
          <Button size="xs" variant={mode === "scratch" ? "solid" : "ghost"} onClick={() => setMode("scratch")}>
            Custom / specialist
          </Button>
          <Button size="xs" variant="ghost" onClick={() => setMode("promote")}>
            From session
          </Button>
          <Button size="xs" variant="ghost" onClick={() => setMode("import")}>
            Import
          </Button>
          <Button size="xs" variant="ghost" onClick={cancel}>Cancel</Button>
        </div>

        {mode === "learn" && step < 4 ? (
          <section className="space-y-4 rounded-lg border border-line bg-surface p-5">
            <p className="text-xs text-ink-dim">Step {step + 1} of 4 · Every question is optional and skippable</p>
            {step === 0 && (
              <div className="space-y-2">
                <h3 className="font-semibold text-ink">What areas would you like help with?</h3>
                <div className="flex flex-wrap gap-2">
                  {INTEREST_OPTIONS.map((opt) => {
                    const on = interests.includes(opt);
                    return (
                      <button
                        key={opt}
                        type="button"
                        aria-pressed={on}
                        onClick={() => setInterests(on ? interests.filter((i) => i !== opt) : [...interests, opt])}
                        className={`min-h-10 rounded-md border px-3 text-sm ${on ? "border-signal bg-signal-wash text-ink" : "border-line bg-void text-ink-mid hover:bg-hover"}`}
                      >
                        {opt}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
            {step === 1 && (
              <label className="grid gap-1.5 text-sm text-ink">
                What recurring friction or dropped ball bothers you most?
                <textarea
                  rows={3}
                  value={frustration}
                  onChange={(e) => setFrustration(e.target.value)}
                  placeholder="Forgetting small follow-ups after meetings or losing track of open PRs"
                  className="rounded-md border border-line bg-void p-2.5 text-sm text-ink"
                />
              </label>
            )}
            {step === 2 && (
              <fieldset className="space-y-2">
                <legend className="text-sm font-medium text-ink">How should replies be written?</legend>
                <div className="flex flex-wrap gap-2">
                  {(["concise", "balanced", "detailed"] as const).map((s) => (
                    <button
                      key={s}
                      type="button"
                      aria-pressed={desiredOutput === s}
                      onClick={() => setDesiredOutput(s)}
                      className={`min-h-10 rounded-md border px-3 text-sm capitalize ${desiredOutput === s ? "border-signal bg-signal-wash text-ink" : "border-line bg-void text-ink-mid"}`}
                    >
                      {s}
                    </button>
                  ))}
                </div>
              </fieldset>
            )}
            {step === 3 && (
              <label className="grid gap-1.5 text-sm text-ink">
                When should non-urgent notices stay quiet?
                <input
                  value={quietNote}
                  onChange={(e) => setQuietNote(e.target.value)}
                  className="rounded-md border border-line bg-void px-3 py-2 text-sm text-ink"
                />
              </label>
            )}
            <div className="flex items-center gap-2 pt-2">
              {step > 0 && <Button variant="ghost" onClick={() => setStep(step - 1)}>Back</Button>}
              <Button variant="solid" onClick={() => setStep(step + 1)}>
                {step === 3 ? "Review summary" : "Next"}
              </Button>
              <Button variant="ghost" onClick={() => setStep(step + 1)}>Skip</Button>
            </div>
          </section>
        ) : (
          <div className="space-y-5">
            {mode === "scratch" && (
              <section className="space-y-2">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-dim">Specialist starting points (no extra permissions)</h3>
                <div className="grid gap-2 sm:grid-cols-2">
                  {SPECIALIST_PRESETS.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => applyPreset(p.id)}
                      className="flex items-center gap-2.5 rounded-md border border-line bg-surface p-2.5 text-left hover:bg-hover"
                    >
                      <AgentMark profile={{ mark: p.mark, accent: p.accent, imageDigest: null }} size={28} busy={false} decorative />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-ink">{p.name}</span>
                        <span className="block truncate text-xs text-ink-dim">{p.role}</span>
                      </span>
                    </button>
                  ))}
                </div>
              </section>
            )}

            <section className="space-y-4 rounded-lg border border-line bg-surface p-4">
              <div className="flex items-center gap-3">
                <AgentMark profile={{ mark, accent, imageDigest: null }} size={36} busy={false} decorative />
                <div className="min-w-0 flex-1">
                  <label className="grid gap-1 text-xs text-ink-mid">
                    Name
                    <input
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      maxLength={80}
                      className="rounded-md border border-line bg-void px-2.5 py-1.5 text-sm text-ink"
                    />
                  </label>
                </div>
              </div>

              <AgentMarkPicker mark={mark} accent={accent} onChange={({ mark: m, accent: a }) => { setMark(m); setAccent(a); }} />

              <label className="grid gap-1 text-xs text-ink-mid">
                Purpose
                <textarea
                  rows={2}
                  value={purpose}
                  onChange={(e) => setPurpose(e.target.value)}
                  className="rounded-md border border-line bg-void p-2 text-sm text-ink"
                />
              </label>

              <label className="grid gap-1 text-xs text-ink-mid">
                Standing instructions
                <textarea
                  rows={4}
                  value={instructions}
                  onChange={(e) => setInstructions(e.target.value)}
                  placeholder="Optional standing instructions for the agent"
                  className="rounded-md border border-line bg-void p-2 text-sm text-ink"
                />
              </label>

              {proposalDraft != null && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="grid gap-1 text-xs text-ink-mid">
                    Avatar
                    <input
                      value={avatar}
                      onChange={(e) => setAvatar(e.target.value)}
                      maxLength={16}
                      placeholder="Optional emoji or initials"
                      className="rounded-md border border-line bg-void px-2.5 py-1.5 text-sm text-ink"
                    />
                  </label>
                  <label className="grid gap-1 text-xs text-ink-mid">
                    Time zone
                    <input
                      value={timeZone}
                      onChange={(e) => setTimeZone(e.target.value)}
                      placeholder={localZone}
                      className="rounded-md border border-line bg-void px-2.5 py-1.5 text-sm text-ink"
                    />
                  </label>
                </div>
              )}

              <div className="grid gap-3 sm:grid-cols-2">
                <label className="grid gap-1 text-xs text-ink-mid">
                  Communication style
                  <select
                    value={desiredOutput}
                    onChange={(e) => setDesiredOutput(e.target.value as AgentStyle)}
                    className="rounded-md border border-line bg-void px-2.5 py-1.5 text-sm text-ink"
                  >
                    <option value="concise">Concise</option>
                    <option value="balanced">Balanced</option>
                    <option value="detailed">Detailed</option>
                  </select>
                </label>
                <div className="grid gap-1 text-xs text-ink-mid">
                  <span>Model &amp; thinking</span>
                  <AgentModelControl
                    hostId={page.hostId}
                    pageModels={page.models}
                    modelId={modelId}
                    thinkingLevel={thinkingLevel}
                    disabled={saving}
                    label="Model"
                    emptyHint="Inactive draft (choose model later)"
                    onChange={(next) => {
                      setModelTouched(true);
                      setModelId(next.modelId);
                      setThinkingLevel(next.thinkingLevel);
                    }}
                  />
                </div>
              </div>

              <label className="flex min-h-9 cursor-pointer items-center gap-2 text-xs text-ink">
                <input type="checkbox" checked={makePrimary} onChange={(e) => setMakePrimary(e.target.checked)} />
                Make primary assistant on this workspace
              </label>

              {error && <p role="alert" className="text-xs text-rose">{error}</p>}
              <div className="flex flex-wrap gap-2">
                <Button variant="solid" disabled={saving || !name.trim()} onClick={() => void create()}>
                  {saving ? "Creating…" : createdAgent !== null ? "Retry instructions" : "Create agent"}
                </Button>
                {createdAgent !== null && (
                  <Button
                    variant="ghost"
                    onClick={() => {
                      const ref = { hostId: page.hostId, agentId: createdAgent.agentId };
                      const targetTabId = proposalTabId ?? activeTabId;
                      if (proposalDraft != null && targetTabId !== null) consumeAgentProposal(targetTabId);
                      onCreated?.(createdAgent.agentId);
                      openAgents({ page: "team", ref }, page.hostId);
                    }}
                  >
                    Open created agent
                  </Button>
                )}
                <Button variant="ghost" onClick={cancel}>Cancel</Button>
              </div>
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
