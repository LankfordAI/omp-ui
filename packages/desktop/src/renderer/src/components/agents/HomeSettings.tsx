import { useState } from "react";
import type { AgentSettings, AgentStyle, Initiative } from "@omp-ui/core/agents/types";
import { defaultMarkForAgent } from "@omp-ui/core/agents/templates";
import { isValidTimeZone } from "@omp-ui/core/scheduled-prompt";
import { Button, Switch } from "../ui";
import { AgentMark, AgentMarkPicker, encodeAgentImageFile } from "./AgentMark";
import { AgentModelControl } from "./AgentModelControl";
import { BudgetSummary, byteLength, ConfirmAction, field, heading, hint, row, useHomeAction, type HomeProps } from "./HomeControls";
import { HomeAccess } from "./HomeAccess";
import { Delegation } from "./Delegation";
import { AgentBindings } from "./AgentBindings";

const toggles = [
  ["learning", "Learning", "Save private corrections and procedures from trusted interactions. Turning this off keeps existing knowledge."],
  ["discovery", "Discovery", "Check permitted sources for changes on weekdays. Suggestions need your approval."],
  ["vacation", "Vacation", "Defer non-urgent notifications. Work continues and urgent requests still reach you."],
] as const;

const budgets = [
  ["dailyMicroUsd", "Daily limit (USD)"], ["dailyCalls", "Daily calls"], ["dailyTokens", "Daily tokens"], ["timeoutSeconds", "Timeout (seconds)"],
] as const;
const hours = [
  ["frequencyMinutes", "Check every (minutes)", 15, 10080], ["startHour", "Start hour", 0, 23], ["endHour", "End hour", 0, 24],
] as const;

function Preferences({ agent, page }: HomeProps) {
  const { run, feedback, disabled } = useHomeAction(agent);
  const [patch, setPatch] = useState<Partial<AgentSettings>>({});
  const draft = { ...agent, ...patch };
  const model = page.models.find(m => m.id === draft.modelId);
  function change<K extends keyof AgentSettings>(key: K, value: AgentSettings[K]) {
    const next = { ...patch, [key]: value };
    if (value === agent[key]) delete next[key];
    setPatch(next);
  }
  function changeModel(nextSelection: { modelId: string | null; thinkingLevel: string | null }) {
    const next: Partial<AgentSettings> = {
      ...patch,
      modelId: nextSelection.modelId,
      thinkingLevel: nextSelection.thinkingLevel,
    };
    if (nextSelection.modelId === agent.modelId) delete next.modelId;
    if (nextSelection.thinkingLevel === (agent.thinkingLevel ?? null)) delete next.thinkingLevel;
    setPatch(next);
  }
  const problem = !draft.name.trim() ? "Enter a name."
    : Array.from(draft.name).length > 80 ? "Use at most 80 characters for the name."
    : byteLength(draft.avatar) > 256 ? "Use shorter avatar text."
    : byteLength(draft.purpose) > 8192 ? "Shorten the purpose to 8 KiB or less."
    : Array.from(draft.instructions).length > 20000 ? "Shorten instructions to 20,000 characters or less."
    : !isValidTimeZone(draft.timeZone) ? "Enter a time zone such as America/Chicago or UTC."
    : !Number.isSafeInteger(draft.dailyMicroUsd) ? "Enter a smaller daily limit."
    : null;
  const dirty = Object.keys(patch).length > 0;
  return <form onSubmit={async e => {
    e.preventDefault();
    if (dirty && !problem && !disabled) await run({ kind: "edit", patch });
  }}>
    <fieldset disabled={disabled} className="min-w-0 space-y-5">
      <section className="space-y-3">
        <h3 className={heading}>Identity</h3>
        <div className={row}>
          <label className="w-28">Avatar<input className={field} value={draft.avatar} onChange={e => change("avatar", e.target.value)} /></label>
          <label className="min-w-36 flex-1">Name<input required className={field} value={draft.name} onChange={e => change("name", e.target.value)} /></label>
        </div>
        <label className="block">Purpose<textarea className={field} value={draft.purpose} onChange={e => change("purpose", e.target.value)} /></label>
        <label className="block">Standing instructions<textarea className={field} rows={4} value={draft.instructions} onChange={e => change("instructions", e.target.value)} /></label>
      </section>
      <section className="space-y-3 border-t border-line pt-4">
        <h3 className={heading}>Authority and notifications</h3>
        <label className="block">Mode<select className={field} value={draft.mode} onChange={e => change("mode", e.target.value === "act" ? "act" : "observe")}>
          <option value="observe">Observe</option><option value="act">Act</option>
        </select></label>
        <p className={hint}>Observe allows approved reads and private drafts. Act also permits explicitly granted actions. Discovery stays read-only.</p>
        {toggles.map(([key, title, explanation]) => <div key={key} className="flex items-center gap-3">
          <div className="flex-1"><span className="font-medium">{title}</span><p className={hint}>{explanation}</p></div>
          <Switch label={title} on={draft[key]} disabled={disabled} onChange={value => change(key, value)} />
        </div>)}
      </section>
      <section className="space-y-3 border-t border-line pt-4">
        <h3 className={heading}>Working hours</h3>
        <label className="block">Time zone<input className={field} required value={draft.timeZone} onChange={e => change("timeZone", e.target.value)} /></label>
        <div className={row}>{hours.map(([key, label, min, max]) => <label key={key} className="min-w-32 flex-1">{label}
          <input className={field} type="number" min={min} max={max} required defaultValue={agent[key]} onChange={e => change(key, Number(e.target.value))} />
        </label>)}</div>
        <p className={hint}>Use the 24-hour clock. Leave at least 15 minutes between automatic checks.</p>
      </section>
      <section className="space-y-3 border-t border-line pt-4">
        <h3 className={heading}>Model and automatic spending</h3>
        <div className="space-y-1">
          <span className="block">Model &amp; thinking</span>
          <AgentModelControl
            hostId={agent.hostId}
            pageModels={page.models}
            modelId={draft.modelId}
            thinkingLevel={draft.thinkingLevel ?? null}
            disabled={disabled}
            label="Model"
            onChange={changeModel}
          />
        </div>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,10rem),1fr))] gap-3">
          {budgets.map(([key, label]) => {
            const currency = key === "dailyMicroUsd";
            const timeout = key === "timeoutSeconds";
            return <label key={key}>{label}
              <input className={field} type="number" required min={timeout ? 1 : 0} max={timeout ? 86400 : Number.MAX_SAFE_INTEGER}
                defaultValue={currency ? agent[key] / 1_000_000 : agent[key]} step={currency ? "0.000001" : 1}
                onChange={e => change(key, currency ? Math.round(Number(e.target.value) * 1_000_000) : Number(e.target.value))} />
            </label>;
          })}
        </div>
        <BudgetSummary settings={draft} model={model} />
        <p className={hint}>These daily limits cover automatic work, not your direct messages. For priced models, set a positive dollar limit. Zero calls or tokens adds no further limit for a priced model.</p>
        {model && <p className={hint}>Each call reserves up to {(131072 + model.maxTokens).toLocaleString()} tokens. Unknown usage stays reserved, even after local midnight.</p>}
      </section>
    </fieldset>
    {agent.state !== "archived" && <div className={`${row} sticky bottom-0 z-10 border-t border-line bg-surface py-3`}>
      {problem && <p role="alert" className="basis-full text-copper">{problem}</p>}
      <Button type="submit" variant="solid" disabled={disabled || !!problem || !dirty}>Save settings</Button>
      {feedback}
    </div>}
  </form>;
}

function AppearanceProfile({ agent, page }: HomeProps) {
  const { run, disabled, feedback } = useHomeAction(agent);
  const existing = page.profiles?.find((p) => p.agentId === agent.agentId);
  const fallback = defaultMarkForAgent(agent.agentId, agent.name);
  const current = existing ?? {
    agentId: agent.agentId,
    mark: fallback.mark,
    accent: fallback.accent,
    imageDigest: null,
    style: "balanced" as AgentStyle,
    initiative: (agent.discovery ? "helpful" : "quiet") as Initiative,
    setupStage: "complete" as const,
    pinned: false,
    quietUntil: null,
    revision: 0,
  };
  const [mark, setMark] = useState(current.mark);
  const [accent, setAccent] = useState(current.accent);
  const [style, setStyle] = useState<AgentStyle>(current.style);
  const [initiative, setInitiative] = useState<Initiative>(current.initiative);
  const [pinned, setPinned] = useState(current.pinned);
  const [uploadErr, setUploadErr] = useState<string | null>(null);

  async function saveProfile() {
    await run(
      { kind: "profile", patch: { mark, accent, style, initiative, pinned } },
      current.revision,
    );
  }

  async function uploadImage(file: File | undefined) {
    if (!file) return;
    setUploadErr(null);
    try {
      const pngBase64 = await encodeAgentImageFile(file);
      await run({ kind: "profile", patch: {}, pngBase64 }, current.revision);
    } catch (err) {
      setUploadErr(err instanceof Error ? err.message : "Could not process image.");
    }
  }

  const dirty = mark !== current.mark || accent !== current.accent || style !== current.style ||
    initiative !== current.initiative || pinned !== current.pinned;

  return (
    <section className="space-y-3 border-b border-line pb-5">
      <div className={row}>
        <AgentMark profile={{ mark, accent, imageDigest: current.imageDigest }} size={36} busy={false} decorative hostId={agent.hostId} />
        <div className="min-w-0 flex-1">
          <h3 className={heading}>Mark, style &amp; initiative</h3>
          <p className={hint}>Geometric identity and communication preferences.</p>
        </div>
      </div>
      <AgentMarkPicker mark={mark} accent={accent} onChange={({ mark: m, accent: a }) => { setMark(m); setAccent(a); }} />
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="grid gap-1 text-xs">
          Reply style
          <select className={field} value={style} onChange={(e) => setStyle(e.target.value as AgentStyle)}>
            <option value="concise">Concise</option>
            <option value="balanced">Balanced</option>
            <option value="detailed">Detailed</option>
          </select>
        </label>
        <label className="grid gap-1 text-xs">
          Everyday initiative
          <select className={field} value={initiative} onChange={(e) => setInitiative(e.target.value as Initiative)}>
            <option value="quiet">Quiet (discovery off)</option>
            <option value="helpful">Helpful (up to 1 suggestion/day)</option>
            <option value="proactive">Proactive (up to 3 suggestions/day)</option>
          </select>
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-3 text-xs">
        <label className="flex min-h-9 cursor-pointer items-center gap-2">
          <input type="checkbox" checked={pinned} onChange={(e) => setPinned(e.target.checked)} />
          Pin in sidebar Agents list
        </label>
        <label className="cursor-pointer rounded-md border border-line px-2.5 py-1 hover:bg-hover">
          Upload custom 128px image
          <input type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" onChange={(e) => void uploadImage(e.target.files?.[0])} />
        </label>
        {current.imageDigest && (
          <Button size="xs" variant="ghost" onClick={() => void run({ kind: "profile", patch: { imageDigest: null } }, current.revision)}>
            Remove image
          </Button>
        )}
      </div>
      {uploadErr && <p role="alert" className="text-xs text-rose">{uploadErr}</p>}
      <div className={row}>
        <Button size="xs" variant="solid" disabled={disabled || !dirty} onClick={() => void saveProfile()}>
          Save mark &amp; preferences
        </Button>
        {feedback}
      </div>
    </section>
  );
}

export function HomeSettings({ agent, page }: HomeProps) {
  const { run, disabled, feedback } = useHomeAction(agent);
  return <div className="space-y-6">
    <AppearanceProfile key={`prof:${agent.agentId}:${page.profiles?.find((p) => p.agentId === agent.agentId)?.revision ?? 0}`} agent={agent} page={page} />
    <Preferences key={agent.revision} agent={agent} page={page} />
    <HomeAccess agent={agent} page={page} />
    <Delegation agent={agent} page={page} />
    <AgentBindings agent={agent} page={page} />
    {agent.state !== "archived" && <section className="space-y-2 border-t border-line pt-4">
      <h3 className={heading}>Archive agent</h3>
      <ConfirmAction label="Archive" disabled={disabled} message="Cancel work and block new requests? History will be kept. Restoring leaves the agent paused."
        onConfirm={() => run({ kind: "archive" })} />{feedback}
    </section>}
  </div>;
}
