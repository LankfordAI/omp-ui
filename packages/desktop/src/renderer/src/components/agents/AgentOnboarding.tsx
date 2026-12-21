import { useEffect, useState } from "react";
import type { AgentIntent, PromotionEntry } from "@omp-ui/core/agents/types";
import { backendFor, displayMessage } from "../../backend";
import { useStore } from "../../store";
import { Button, ChoiceCapsule } from "../ui";
import { agentCommand } from "./actions";
import { AgentImport } from "./AgentImport";
import { AgentModelControl } from "./AgentModelControl";
import { field, sectionCard } from "./HomeControls";

type Selection = "message" | "fact" | "skill";

export function AgentOnboarding({ onClose, onKeepMounted }: { onClose(): void; onKeepMounted?: (keep: boolean) => void }) {
  const state = useStore((s) => s.state);
  const byHost = useStore((s) => s.agentsByHost);
  const selectedHost = useStore((s) => s.agentsHostId);
  const [mode, setMode] = useState<"Create" | "Promote" | "Import">("Create");
  useEffect(() => {
    onKeepMounted?.(mode === "Import");
    return () => onKeepMounted?.(false);
  }, [mode, onKeepMounted]);
  const [hostId, setHost] = useState(selectedHost ?? state?.agentFeatures?.hostId ?? "");
  const [sessionId, setSession] = useState("");
  const [entries, setEntries] = useState<PromotionEntry[]>([]);
  const [selection, select] = useState<Record<string, Selection | "">>({});
  const [suggestion, setSuggestion] = useState("");
  const [name, setName] = useState("");
  const [avatar, setAvatar] = useState("");
  const [purpose, setPurpose] = useState("");
  const [modelId, setModel] = useState<string | null>(null);
  const [thinkingLevel, setThinkingLevel] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const page = byHost[hostId];
  const remote = state?.remoteInstances.find((r) => r.agentFeatures?.hostId === hostId && r.status === "joined");
  const local = hostId === state?.agentFeatures?.hostId;
  const sessions = (local ? state?.projects : remote?.projects)?.flatMap((p) => p.sessions)
    .filter((s) => s.sessionId && !s.private && s.live !== "missing") ?? [];
  const eligible = sessions.some((s) => s.sessionId === sessionId);
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  useEffect(() => {
    setEntries([]); select({}); setError("");
    if (mode !== "Promote" || !eligible || !page || (!local && !remote)) return;
    let cancelled = false;
    void backendFor(remote?.id ?? null).getAgents({ page: "importPreview", promotionSessionId: sessionId }).then((result) => {
      if (!cancelled && result.hostId === hostId) setEntries(result.promotion ?? []);
    }).catch((err) => { if (!cancelled) setError(displayMessage(err)); });
    return () => { cancelled = true; };
  }, [mode, sessionId, eligible, hostId, local, remote?.id, !!page]);

  function finish(agentId: string) {
    onClose();
    useStore.getState().openAgents({ page: "team", ref: { hostId, agentId } });
  }
  async function create() {
    if (busy || !page || mode === "Import") return;
    const ids = (type: Selection) => entries.filter((entry) => selection[entry.id] === type).map((entry) => entry.id);
    const intent: AgentIntent = mode === "Promote" ? {
      kind: "promote", sessionId, name: name.trim(), messageIds: ids("message"), knowledgeIds: ids("fact"),
      skillIds: ids("skill"), suggestions: suggestion.trim() ? [suggestion.trim()] : [],
    } : { kind: "create", name: name.trim(), avatar, purpose, timeZone: zone, modelId, thinkingLevel };
    setBusy(true); setError("");
    try {
      const result = await useStore.getState().submitAgent(agentCommand(null, intent, 0), hostId);
      if (result.status === "blocked" || result.status === "conflict") throw new Error(result.reason ?? "Creation blocked");
      finish(result.id);
    } catch (err) { setError(displayMessage(err)); }
    finally { setBusy(false); }
  }
  return (
    <div className="stage-surface min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto grid w-full max-w-xl gap-5 p-4 sm:p-8">
        <header className="flex items-center justify-between gap-2">
          <h2 className="font-display text-lg font-semibold text-ink">Add an agent</h2>
          <Button size="xs" variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>
        </header>
        <ChoiceCapsule
          label="Onboarding mode"
          value={mode}
          disabled={busy}
          onChange={setMode}
          options={[
            { value: "Create", label: "Create" },
            { value: "Promote", label: "Promote" },
            { value: "Import", label: "Import" },
          ]}
        />
        <label className="text-xs font-medium text-ink-mid">
          Home host
          <select
            className={field}
            value={hostId}
            disabled={busy}
            onChange={(e) => {
              setHost(e.target.value); setModel(null); setThinkingLevel(null); setSession(""); setEntries([]); select({});
            }}
          >
            {Object.keys(byHost).map((id) => (
              <option key={id} value={id}>
                {state?.agentFeatures?.hostId === id ? "This host" : state?.remoteInstances.find((r) => r.agentFeatures?.hostId === id)?.nickname ?? id.slice(0, 8)}
              </option>
            ))}
          </select>
        </label>
        {!page ? (
          <p role="status" className="text-sm text-ink-dim">Host unavailable</p>
        ) : mode === "Import" ? (
          <AgentImport key={hostId} hostId={hostId} onFinish={finish} />
        ) : (
          <form className={`${sectionCard} grid gap-4 text-xs text-ink-dim`} onSubmit={(e) => { e.preventDefault(); void create(); }}>
            <label className="font-medium text-ink-mid">
              Name
              <input required maxLength={80} className={field} value={name} placeholder="Atlas" onChange={(e) => setName(e.target.value)} />
            </label>
            {mode === "Create" ? (
              <>
                <label className="font-medium text-ink-mid">
                  Avatar initials
                  <input maxLength={3} className={field} value={avatar} onChange={(e) => setAvatar(e.target.value)} />
                </label>
                <label className="font-medium text-ink-mid">
                  What should {name.trim() || "this agent"} look after?
                  <textarea className={field} rows={3} maxLength={2000} value={purpose} onChange={(e) => setPurpose(e.target.value)} />
                </label>
                <div className="grid gap-1">
                  <span className="font-medium text-ink-mid">Model &amp; thinking</span>
                  <AgentModelControl
                    hostId={hostId}
                    pageModels={page.models}
                    modelId={modelId}
                    thinkingLevel={thinkingLevel}
                    disabled={busy}
                    label="Model"
                    onChange={(next) => {
                      setModel(next.modelId);
                      setThinkingLevel(next.thinkingLevel);
                    }}
                  />
                </div>
                <p>Observe only. Private learning and discovery are on, with no sources or destinations. Automated spending is blocked until you set an allowance.</p>
                <p>Weekdays, 08:00–20:00 in {zone}, every four hours. Five minutes per run. Choose a source and confirm a first task in Team.</p>
              </>
            ) : (
              <>
                <label className="font-medium text-ink-mid">
                  Source session
                  <select className={field} value={sessionId} onChange={(e) => setSession(e.target.value)} required>
                    <option value="">Choose a non-Private session</option>
                    {sessions.map((s) => <option key={s.tabId} value={s.sessionId!}>{s.title}</option>)}
                  </select>
                </label>
                <p>Choose up to 12 excerpts. The new agent starts paused, with no grants or model. Skills stay inactive. The original session is unchanged.</p>
                {eligible && !entries.length && <p role="status">No eligible text to show.</p>}
                {eligible && entries.map((entry) => (
                  <label key={entry.id} className="grid gap-1.5 rounded-md border border-line-soft bg-sunken/70 p-3">
                    <span className="font-medium text-ink-dim">{entry.role === "user" ? "You" : "Assistant"}</span>
                    <span className="whitespace-pre-wrap break-words text-ink">{entry.text}</span>
                    <select className={field} value={selection[entry.id] ?? ""} onChange={(e) => select({ ...selection, [entry.id]: e.target.value as Selection })}>
                      <option value="">Skip</option>
                      <option value="message">Home excerpt</option>
                      <option value="fact">Private fact</option>
                      <option value="skill">Inactive skill</option>
                    </select>
                  </label>
                ))}
                <label className="font-medium text-ink-mid">
                  Suggested responsibility (optional)
                  <textarea className={field} maxLength={1000} value={suggestion} onChange={(e) => setSuggestion(e.target.value)} />
                </label>
              </>
            )}
            <div>
              <Button
                variant="solid"
                type="submit"
                disabled={busy || !name.trim() || (mode === "Promote" && (!eligible || !entries.some((entry) => selection[entry.id])))}
              >
                {mode === "Create" ? "Create agent" : "Promote selection"}
              </Button>
            </div>
          </form>
        )}
        {error && <p role="alert" className="text-xs text-rose">{error}</p>}
      </div>
    </div>
  );
}
