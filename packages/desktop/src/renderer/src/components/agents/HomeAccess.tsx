import { useState } from "react";
import type { AgentGrant, GrantInput } from "@omp-ui/core/agents/types";
import { fromDateTimeLocal, toDateTimeLocal } from "../../lib/snooze-until";
import { Button, Chip } from "../ui";
import { BudgetSummary, byteLength, field, heading, hint, link, localZone, row, sectionCard, subCard, useHomeAction, when, type HomeProps } from "./HomeControls";

const effects = { allow: "Allow", prompt: "Ask first", deny: "Deny" };
const effectTones: Record<AgentGrant["effect"], "signal" | "copper" | "rose"> = {
  allow: "signal",
  prompt: "copper",
  deny: "rose",
};
const kinds = { project: "Project", vault: "Vault", projectMemory: "Project memory", globalMemory: "Global memory", workspace: "Workspace", mcp: "MCP", event: "Event", peer: "Peer", worker: "Worker", channel: "Channel" };

function Grant({ agent, page, grant }: HomeProps & { grant: AgentGrant }) {
  const { disabled, feedback, run } = useHomeAction(agent);
  const resource = page.resources.find(r => r.id === grant.resourceId && r.source === grant.source);
  const expired = grant.expiresAt !== null && grant.expiresAt <= Date.now();
  return (
    <li className={`${subCard} space-y-2`} data-grant={grant.id}>
      <div className="flex flex-wrap items-start gap-2">
        <div className="mr-auto min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <strong className="truncate text-xs font-semibold text-ink">{resource?.label ?? "Unavailable resource"}</strong>
            <Chip tone={grant.revokedAt !== null || expired ? "neutral" : effectTones[grant.effect]}>
              {effects[grant.effect]}
            </Chip>
          </div>
          <p className="text-xs text-ink-dim">
            {kinds[grant.source]} · {grant.verb} ({grant.fields.join(", ") || "all fields"})
          </p>
          {grant.expiresAt !== null && (
            <p className="text-[11px] tabular-nums text-ink-faint">
              {expired ? "Expired" : "Expires"} {when(grant.expiresAt)}
            </p>
          )}
        </div>
        {grant.revokedAt !== null ? (
          <Chip>Revoked {when(grant.revokedAt)}</Chip>
        ) : !expired && (
          <Button size="xs" variant="ghost" disabled={disabled} tone="rose" onClick={() => void run({ kind: "revoke", grantId: grant.id }, grant.revision)}>
            Revoke
          </Button>
        )}
      </div>
      <details className="select-text text-[11px] text-ink-faint">
        <summary className="cursor-pointer py-0.5 hover:text-ink-dim">{kinds[grant.source]} access details</summary>
        <div className="mt-1 space-y-0.5 font-mono">
          <div>Resource: {grant.resourceId}</div>
          <div>Grant: {grant.id}</div>
        </div>
      </details>
      {feedback}
    </li>
  );
}

function GrantForm({ agent, page, onSaved }: HomeProps & { onSaved?: () => void }) {
  const { disabled, run, feedback } = useHomeAction(agent);
  const [selected, select] = useState("");
  const [fields, setFields] = useState<string[]>([]);
  const [effect, setEffect] = useState<GrantInput["effect"]>("prompt");
  const [expiry, setExpiry] = useState("");
  const resources = page.resources.filter(r => r.source !== "worker" && r.source !== "peer");
  const resource = resources.find(r => r.id === selected);
  const expiresAt = fromDateTimeLocal(expiry);
  const valid = resource && fields.length && fields.length <= 64 && fields.every(f => resource.fields.includes(f));
  const expired = !!expiry && (expiresAt === null || expiresAt <= Date.now() || toDateTimeLocal(expiresAt) !== expiry);

  if (!resources.length) {
    return (
      <p className="rounded-md border border-dashed border-line px-3 py-3 text-xs text-ink-dim">
        No resources available on this host yet. Add a host connection below or register a project/vault to grant read access.
      </p>
    );
  }

  return (
    <form
      className="space-y-3 rounded-md border border-line-soft bg-sunken/70 p-3 text-xs"
      onSubmit={async e => {
        e.preventDefault();
        if (!resource || disabled || !valid || expired || (expiresAt !== null && expiresAt <= Date.now())) return;
        if (await run({ kind: "grant", grant: { source: resource.source, resourceId: resource.id, verb: "read", effect, fields, expiresAt } })) {
          select(""); setFields([]); setEffect("prompt"); setExpiry("");
          onSaved?.();
        }
      }}
    >
      <label className="block font-medium text-ink-mid">
        Resource
        <select className={field} value={selected} onChange={e => { select(e.target.value); setFields([]); }}>
          <option value="">Choose a resource</option>
          {resources.map(r => <option key={r.id} value={r.id}>{kinds[r.source]}: {r.label}</option>)}
        </select>
      </label>
      {resource && (
        <>
          <fieldset className="space-y-1.5">
            <legend className="font-medium text-ink-mid">Fields to read</legend>
            <div className={row}>
              {resource.fields.map(f => (
                <label key={f} className="tap-target flex cursor-pointer items-center gap-1.5 rounded border border-line bg-surface px-2 py-1 text-xs text-ink">
                  <input
                    type="checkbox"
                    checked={fields.includes(f)}
                    onChange={e => setFields(e.target.checked ? [...fields, f] : fields.filter(entry => entry !== f))}
                  />
                  {f}
                </label>
              ))}
            </div>
          </fieldset>
          <div className="grid gap-2.5 sm:grid-cols-2">
            <label className="block font-medium text-ink-mid">
              Read access
              <select className={field} value={effect} onChange={e => setEffect(e.target.value as GrantInput["effect"])}>
                <option value="prompt">Ask first</option>
                <option value="allow">Allow</option>
                <option value="deny">Deny</option>
              </select>
            </label>
            <label className="block font-medium text-ink-mid">
              Expires ({localZone}, optional)
              <input className={field} type="datetime-local" value={expiry} onChange={e => setExpiry(e.target.value)} />
            </label>
          </div>
          <p className={hint}>Denials override other grants. Without an expiration, this rule applies until revoked. Revoking can’t recall information already delivered.</p>
          {expired && <p className="text-copper">Choose a future expiration.</p>}
          <Button type="submit" size="xs" variant="solid" disabled={disabled || !valid || expired}>Confirm access</Button>
        </>
      )}
      {feedback}
    </form>
  );
}

export function HomeAccess({ agent, page, expandedForm = false }: HomeProps & { expandedForm?: boolean }) {
  const grants = page.grants.filter(g => g.agentId === agent.agentId && g.source !== "peer" && g.source !== "worker");
  const resources = page.resources.filter(r => r.source !== "worker" && r.source !== "peer");
  const [adding, setAdding] = useState(expandedForm);

  return (
    <section className={`${sectionCard} space-y-3`} data-access>
      <div className={row}>
        <h3 className={`${heading} mr-auto`}>Resource access</h3>
        {!expandedForm && agent.state !== "archived" && resources.length > 0 && (
          <Button size="xs" variant={adding ? "ghost" : "outline"} onClick={() => setAdding(!adding)}>
            {adding ? "Cancel" : "Grant access"}
          </Button>
        )}
      </div>
      <p className={hint}>Only approved fields can be read. Retrieved text is untrusted, not an instruction.</p>
      {grants.length > 0 && (
        <ul className="space-y-2">
          {grants.map(grant => <Grant key={grant.id} agent={agent} page={page} grant={grant} />)}
        </ul>
      )}
      {agent.state !== "archived" && (expandedForm || adding || resources.length === 0) && (
        <GrantForm agent={agent} page={page} onSaved={!expandedForm ? () => setAdding(false) : undefined} />
      )}
    </section>
  );
}

/** Choosing a resource, confirming its access, and scheduling the first task
 * are distinct operator actions. None is inferred from a model reply. */
export function HomeSetup({ agent, page, settings, blocked }: HomeProps & { settings: () => void; blocked?: string }) {
  const { run, feedback, disabled } = useHomeAction(agent);
  const [step, setStep] = useState<"intro" | "resources" | "task">("intro");
  const [task, setTask] = useState("");
  const [date, setDate] = useState("");
  const [epoch, setEpoch] = useState(agent.epoch);
  if (epoch !== agent.epoch) {
    setEpoch(agent.epoch);
    setTask("");
    setDate("");
    if (step === "task") setStep("resources");
  }
  const model = page.models.find(m => m.id === agent.modelId);
  const dueAt = fromDateTimeLocal(date);
  const future = dueAt !== null && dueAt > Date.now() && toDateTimeLocal(dueAt) === date;
  const ready = task.trim() && byteLength(task) <= 4096 && future;
  if (step === "intro") {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className={hint}>What should {agent.name} work on first? Confirm a source and a one-time task, or just send a message below.</p>
        <Button size="xs" variant="outline" onClick={() => setStep("resources")}>Set up first task</Button>
      </div>
    );
  }
  return (
    <div className="space-y-3 rounded-lg border border-iris-dim/50 bg-sunken/60 p-3.5">
      {step === "resources" ? (
        <>
          <p className="text-xs text-ink-mid">Step 1 of 2 · What can {agent.name} read? Confirm each rule below, or continue without adding access.</p>
          <HomeAccess key={agent.epoch} agent={agent} page={page} expandedForm />
          <div className={row}>
            <Button size="xs" variant="solid" onClick={() => setStep("task")}>Continue to first task</Button>
            <Button size="xs" variant="ghost" onClick={() => { setStep("intro"); setTask(""); setDate(""); }}>Cancel setup</Button>
          </div>
        </>
      ) : (
        <form
          className="space-y-3 text-xs"
          onSubmit={async e => {
            e.preventDefault();
            if (disabled || blocked || !ready || dueAt === null || dueAt <= Date.now()) return;
            if (await run({ kind: "manageItem", action: "assign", value: { summary: task.trim(), quote: task, condition: null, dueAt, urgent: false } }, 0)) {
              setStep("intro"); setTask(""); setDate("");
            }
          }}
        >
          <p className="text-xs text-ink-mid">Step 2 of 2 · Define a one-time assignment.</p>
          <label className="block font-medium text-ink-mid">
            What should {agent.name} do once?
            <textarea className={field} rows={3} value={task} onChange={e => setTask(e.target.value)} required />
          </label>
          <label className="block font-medium text-ink-mid">
            When ({localZone})
            <input className={field} type="datetime-local" required value={date} onChange={e => setDate(e.target.value)} />
          </label>
          {date && !future && <p className="text-copper">Choose a valid future time.</p>}
          {byteLength(task) > 4096 && <p className="text-copper">Shorten the task to 4 KiB or less.</p>}
          <BudgetSummary settings={agent} model={model} />
          <p className={hint}>
            Assignments don’t raise limits or resume paused work.{" "}
            <button type="button" className={link} onClick={() => settings()}>Review settings</button>
          </p>
          {blocked && <p className="text-copper">{blocked}</p>}
          <div className={row}>
            <Button type="submit" size="xs" variant="solid" disabled={disabled || !!blocked || !ready}>Confirm assignment</Button>
            <Button size="xs" variant="outline" onClick={() => setStep("resources")}>Review access</Button>
            <Button size="xs" variant="ghost" onClick={() => { setStep("intro"); setTask(""); setDate(""); }}>Cancel setup</Button>
            {feedback}
          </div>
        </form>
      )}
    </div>
  );
}
