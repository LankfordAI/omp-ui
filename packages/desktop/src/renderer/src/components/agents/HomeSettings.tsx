import { useId, useMemo, useState } from "react";
import type { AgentSettings, AgentStyle, Initiative } from "@omp-ui/core/agents/types";
import { defaultMarkForAgent } from "@omp-ui/core/agents/templates";
import { isValidTimeZone } from "@omp-ui/core/scheduled-prompt";
import { availableTimeZones } from "../routines/routine-format";
import { Button, Chip, Disclosure, Panel, Switch } from "../ui";
import { AgentMark, AgentMarkPicker, encodeAgentImageFile } from "./AgentMark";
import { AgentModelControl } from "./AgentModelControl";
import { BudgetSummary, byteLength, ConfirmAction, field, heading, hint, row, sectionCard, useHomeAction, type HomeProps } from "./HomeControls";

const toggles = [
  ["learning", "Learning", "Save private corrections and procedures from trusted interactions. Turning this off keeps existing knowledge."],
  ["discovery", "Discovery", "Check permitted sources for changes on weekdays. Suggestions need your approval."],
  ["vacation", "Vacation", "Defer non-urgent notifications. Work continues and urgent requests still reach you."],
] as const;

const budgets = [
  ["dailyMicroUsd", "Daily limit (USD)"],
  ["dailyCalls", "Daily calls"],
  ["dailyTokens", "Daily tokens"],
  ["timeoutSeconds", "Timeout (seconds)"],
] as const;

const hours = [
  ["frequencyMinutes", "Check every (minutes)", 15, 10080],
  ["startHour", "Start hour", 0, 23],
  ["endHour", "End hour", 0, 24],
] as const;

function Preferences({ agent, page }: HomeProps) {
  const { run, feedback, disabled } = useHomeAction(agent);
  const [patch, setPatch] = useState<Partial<AgentSettings>>({});
  const draft = { ...agent, ...patch };
  const model = page.models.find(m => m.id === draft.modelId);
  const zonesId = useId();
  const zones = useMemo(() => availableTimeZones([agent.timeZone]), [agent.timeZone]);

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

  return (
    <form
      className="space-y-4"
      onSubmit={async e => {
        e.preventDefault();
        if (dirty && !problem && !disabled) await run({ kind: "edit", patch });
      }}
    >
      <fieldset disabled={disabled} className="min-w-0 space-y-4">
        <section className={`${sectionCard} space-y-3`}>
          <h3 className={heading}>Identity &amp; instructions</h3>
          <label className="block text-xs font-medium text-ink-mid">
            Name
            <input required className={field} value={draft.name} onChange={e => change("name", e.target.value)} />
          </label>
          <label className="block text-xs font-medium text-ink-mid">
            Purpose
            <textarea className={field} rows={2} value={draft.purpose} onChange={e => change("purpose", e.target.value)} />
          </label>
          <label className="block text-xs font-medium text-ink-mid">
            Standing instructions
            <textarea className={field} rows={4} value={draft.instructions} onChange={e => change("instructions", e.target.value)} />
          </label>
          <Disclosure
            className="rounded-md border border-line-soft bg-sunken/60 px-2.5 py-1.5"
            summary={<span className="text-xs font-medium text-ink-dim">Legacy text avatar</span>}
          >
            <label className="mt-2 block text-xs font-medium text-ink-mid">
              Avatar
              <input className={field} value={draft.avatar} onChange={e => change("avatar", e.target.value)} />
            </label>
          </Disclosure>
        </section>

        <section className={`${sectionCard} space-y-3`}>
          <h3 className={heading}>Authority &amp; behavior</h3>
          <label className="block text-xs font-medium text-ink-mid">
            Mode
            <select className={field} value={draft.mode} onChange={e => change("mode", e.target.value === "act" ? "act" : "observe")}>
              <option value="observe">Observe</option>
              <option value="act">Act</option>
            </select>
          </label>
          <p className={hint}>Observe allows approved reads and private drafts. Act also permits explicitly granted actions. Discovery stays read-only.</p>
          <div className="divide-y divide-line-soft border-t border-line-soft pt-1">
            {toggles.map(([key, title, explanation]) => (
              <div key={key} className="flex items-start gap-3 py-2.5 first:pt-1.5 last:pb-0">
                <div className="min-w-0 flex-1">
                  <span className="text-xs font-semibold text-ink">{title}</span>
                  <p className={hint}>{explanation}</p>
                </div>
                <Switch label={title} on={draft[key]} disabled={disabled} onChange={value => change(key, value)} />
              </div>
            ))}
          </div>
        </section>

        <section className={`${sectionCard} space-y-3`}>
          <h3 className={heading}>Model &amp; automatic spending</h3>
          <div className="space-y-1">
            <span className="block text-xs font-medium text-ink-mid">Model &amp; thinking</span>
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
          <div className="grid grid-cols-2 gap-2.5">
            {budgets.map(([key, label]) => {
              const currency = key === "dailyMicroUsd";
              const timeout = key === "timeoutSeconds";
              return (
                <label key={key} className="text-xs font-medium text-ink-mid">
                  {label}
                  <input
                    className={field}
                    type="number"
                    required
                    min={timeout ? 1 : 0}
                    max={timeout ? 86400 : Number.MAX_SAFE_INTEGER}
                    defaultValue={currency ? agent[key] / 1_000_000 : agent[key]}
                    step={currency ? "any" : 1}
                    onChange={e => change(key, currency ? Math.round(Number(e.target.value) * 1_000_000) : Number(e.target.value))}
                  />
                </label>
              );
            })}
          </div>
          <BudgetSummary settings={draft} model={model} />
          <p className={hint}>These daily limits cover automatic work, not your direct messages. For priced models, set a positive dollar limit. Zero calls or tokens adds no further limit for a priced model.</p>
          {model && (
            <p className={hint}>
              Each call reserves up to {(131072 + model.maxTokens).toLocaleString()} tokens. Unknown usage stays reserved, even after local midnight.
            </p>
          )}
        </section>

        <section className={`${sectionCard} space-y-3`}>
          <h3 className={heading}>Working hours</h3>
          <label className="block text-xs font-medium text-ink-mid">
            Time zone
            <input className={field} list={zonesId} required value={draft.timeZone} onChange={e => change("timeZone", e.target.value)} />
            <datalist id={zonesId}>{zones.map(z => <option key={z} value={z} />)}</datalist>
          </label>
          <div className="grid grid-cols-3 gap-2">
            {hours.map(([key, label, min, max]) => (
              <label key={key} className="min-w-0 text-xs font-medium text-ink-mid">
                <span className="block truncate" title={label}>{label}</span>
                <input
                  className={field}
                  type="number"
                  min={min}
                  max={max}
                  required
                  defaultValue={agent[key]}
                  onChange={e => change(key, Number(e.target.value))}
                />
              </label>
            ))}
          </div>
          <p className={hint}>Use the 24-hour clock. Leave at least 15 minutes between automatic checks.</p>
        </section>
      </fieldset>

      {agent.state !== "archived" && (
        <div className="sticky bottom-0 z-10 flex flex-wrap items-center gap-2 rounded-lg border border-line bg-overlay/95 px-3 py-2.5 shadow-float backdrop-blur-xs">
          {problem && <p role="alert" className="basis-full text-xs text-copper">{problem}</p>}
          <Button type="submit" size="xs" variant="solid" disabled={disabled || !!problem || !dirty}>
            Save settings
          </Button>
          {dirty && !problem && <Chip tone="copper">Unsaved changes</Chip>}
          {feedback}
        </div>
      )}
    </form>
  );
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
    <section className={`${sectionCard} space-y-3`}>
      <div className={row}>
        <AgentMark profile={{ mark, accent, imageDigest: current.imageDigest }} size={36} busy={false} decorative hostId={agent.hostId} />
        <div className="min-w-0 flex-1">
          <h3 className={heading}>Appearance &amp; style</h3>
          <p className={hint}>Geometric mark, sidebar pin, and reply tone.</p>
        </div>
        {dirty && <Chip tone="copper">Unsaved</Chip>}
      </div>

      <Disclosure
        className="rounded-md border border-line-soft bg-sunken/60 px-2.5 py-2"
        summary={<span className="text-xs font-medium text-ink-mid">Customize mark &amp; image</span>}
      >
        <div className="mt-2.5 space-y-3">
          <AgentMarkPicker mark={mark} accent={accent} onChange={({ mark: m, accent: a }) => { setMark(m); setAccent(a); }} />
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <label className="cursor-pointer rounded-md border border-line bg-surface px-2.5 py-1 text-ink-mid hover:border-line-strong hover:text-ink">
              Upload custom 128px image
              <input type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" onChange={(e) => void uploadImage(e.target.files?.[0])} />
            </label>
            {current.imageDigest && (
              <Button size="xs" variant="ghost" onClick={() => void run({ kind: "profile", patch: { imageDigest: null } }, current.revision)}>
                Remove image
              </Button>
            )}
          </div>
        </div>
      </Disclosure>

      <div className="grid gap-2.5">
        <label className="grid gap-1 text-xs font-medium text-ink-mid">
          Reply style
          <select className={field} value={style} onChange={(e) => setStyle(e.target.value as AgentStyle)}>
            <option value="concise">Concise</option>
            <option value="balanced">Balanced</option>
            <option value="detailed">Detailed</option>
          </select>
        </label>
        <label className="grid gap-1 text-xs font-medium text-ink-mid">
          Suggestion cadence
          <select className={field} value={initiative} onChange={(e) => setInitiative(e.target.value as Initiative)}>
            <option value="quiet">Quiet (discovery off)</option>
            <option value="helpful">Helpful (up to 1/day)</option>
            <option value="proactive">Proactive (up to 3/day)</option>
          </select>
        </label>
      </div>

      <label className="flex min-h-8 cursor-pointer items-center gap-2 text-xs text-ink">
        <input type="checkbox" checked={pinned} onChange={(e) => setPinned(e.target.checked)} />
        Pin in sidebar Agents list
      </label>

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

export function HomeSettings({
  agent,
  page,
  onOpenConnections,
}: HomeProps & { onOpenConnections?: () => void }) {
  const { run, disabled, feedback } = useHomeAction(agent);
  return (
    <div className="space-y-4">
      <AppearanceProfile
        key={`prof:${agent.agentId}:${page.profiles?.find((p) => p.agentId === agent.agentId)?.revision ?? 0}`}
        agent={agent}
        page={page}
      />
      <Preferences key={agent.revision} agent={agent} page={page} />
      {onOpenConnections && (
        <section className={`${sectionCard} flex flex-wrap items-center justify-between gap-2 text-xs`}>
          <div className="min-w-0 flex-1">
            <div className="font-semibold text-ink">Access, channels &amp; workers</div>
            <p className={hint}>Manage resource grants, host connections, alerts, and workers in Connections.</p>
          </div>
          <Button size="xs" variant="outline" onClick={onOpenConnections}>Open Connections</Button>
        </section>
      )}
      {agent.state !== "archived" && (
        <Panel tone="rose" className="space-y-2 p-3.5">
          <h3 className={heading}>Archive agent</h3>
          <p className={hint}>Cancel active work and block new requests while keeping history on disk.</p>
          <ConfirmAction
            label="Archive"
            disabled={disabled}
            message="Cancel work and block new requests? History will be kept. Restoring leaves the agent paused."
            onConfirm={() => run({ kind: "archive" })}
          />
          {feedback}
        </Panel>
      )}
    </div>
  );
}
