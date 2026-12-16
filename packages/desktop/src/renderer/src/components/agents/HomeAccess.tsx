import { useState } from "react";
import type { AgentGrant, GrantInput } from "@omp-ui/core/agents/types";
import { fromDateTimeLocal, toDateTimeLocal } from "../../lib/snooze-until";
import { Button, Chip } from "../ui";
import { BudgetSummary, byteLength, field, heading, hint, link, localZone, row, useHomeAction, when, type HomeProps } from "./HomeControls";

const effects = { allow: "Allow", prompt: "Ask first", deny: "Deny" };
const kinds = { project: "Project", vault: "Vault", projectMemory: "Project memory", globalMemory: "Global memory", workspace: "Workspace", mcp: "MCP", event: "Event", peer: "Peer", worker: "Worker", channel: "Channel" };

function Grant({ agent, page, grant }: HomeProps & { grant: AgentGrant }) {
  const { disabled, feedback, run } = useHomeAction(agent);
  const resource = page.resources.find(r => r.id === grant.resourceId && r.source === grant.source);
  const expired = grant.expiresAt !== null && grant.expiresAt <= Date.now();
  return <li className="py-2" data-grant={grant.id}>
    <div className={row}>
      <div className="mr-auto min-w-0">
        <strong>{resource?.label ?? "Unavailable resource"}</strong>
        <p className={hint}>{effects[grant.effect]}: {grant.verb} ({grant.fields.join(", ") || "all fields"})</p>
        {grant.expiresAt !== null && <p className={hint}>{expired ? "Expired" : "Expires"} {when(grant.expiresAt)}</p>}
        <details className="select-text text-xs text-ink-faint"><summary className="cursor-pointer py-1">{kinds[grant.source]} access details</summary>
          Resource: {grant.resourceId}<br />Grant: {grant.id}
        </details>
      </div>
      {grant.revokedAt !== null ? <Chip>Revoked {when(grant.revokedAt)}</Chip>
        : !expired && <Button disabled={disabled} tone="rose" onClick={() => void run({ kind: "revoke", grantId: grant.id }, grant.revision)}>Revoke</Button>}
    </div>{feedback}
  </li>;
}

function GrantForm({ agent, page }: HomeProps) {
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
  if (!resources.length) return <p className={hint}>No resources available. Configure a source on the owning host to grant access.</p>;
  return <form className="space-y-3" onSubmit={async e => {
    e.preventDefault();
    if (!resource || disabled || !valid || expired || (expiresAt !== null && expiresAt <= Date.now())) return;
    if (await run({ kind: "grant", grant: { source: resource.source, resourceId: resource.id, verb: "read", effect, fields, expiresAt } })) {
      select(""); setFields([]); setEffect("prompt"); setExpiry("");
    }
  }}>
    <label className="block">Resource<select className={field} value={selected} onChange={e => { select(e.target.value); setFields([]); }}>
      <option value="">Choose a resource</option>
      {resources.map(r => <option key={r.id} value={r.id}>{kinds[r.source]}: {r.label} ({r.id.slice(0, 8)})</option>)}
    </select></label>
    {resource && <>
      <fieldset className={row}><legend>Fields to read</legend>
        {resource.fields.map(f => <label key={f} className="tap-target flex items-center gap-2 py-1">
          <input type="checkbox" checked={fields.includes(f)} onChange={e => setFields(e.target.checked ? [...fields, f] : fields.filter(field => field !== f))} />{f}
        </label>)}
      </fieldset>
      <div className={row}>
        <label className="flex-1">Read access<select className={field} value={effect} onChange={e => setEffect(e.target.value as GrantInput["effect"])}>
          <option value="prompt">Ask first</option><option value="allow">Allow</option><option value="deny">Deny</option>
        </select></label>
        <label className="min-w-0 flex-auto">Expires ({localZone}, optional)<input className={field} type="datetime-local" value={expiry} onChange={e => setExpiry(e.target.value)} /></label>
      </div>
      <p className={hint}>Denials override other grants. Without an expiration, this rule applies until revoked. Revoking can’t recall information already delivered.</p>
      {expired && <p className="text-copper">Choose a future expiration.</p>}
      <Button type="submit" variant="solid" disabled={disabled || !valid || expired}>Confirm access</Button>
    </>}
    {feedback}
  </form>;
}

export function HomeAccess({ agent, page }: HomeProps) {
  const grants = page.grants.filter(g => g.agentId === agent.agentId && g.source !== "peer" && g.source !== "worker");
  return <section className="space-y-2" data-access>
    <h3 className={heading}>Resource access</h3>
    <p className={hint}>Only approved fields can be read. Retrieved text is untrusted, not an instruction.</p>
    <ul className="divide-y divide-line">{grants.map(grant => <Grant key={grant.id} agent={agent} page={page} grant={grant} />)}</ul>
    {agent.state !== "archived" && <GrantForm agent={agent} page={page} />}
  </section>;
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
  if (step === "intro") return <div className="space-y-2">
    <p className={hint}>What should {agent.name} work on first? Confirm a source and a one-time task, or just send a message.</p>
    <Button onClick={() => setStep("resources")}>Set up first task</Button>
  </div>;
  return <div className="space-y-3 border-l-2 border-iris-dim pl-4">
    {step === "resources" ? <>
      <p>What can {agent.name} read? Confirm each rule below, or continue without adding access.</p>
      <HomeAccess key={agent.epoch} agent={agent} page={page} />
      <Button onClick={() => setStep("task")}>Continue to first task</Button>
    </> : <form className="space-y-3" onSubmit={async e => {
      e.preventDefault();
      if (disabled || blocked || !ready || dueAt === null || dueAt <= Date.now()) return;
      if (await run({ kind: "manageItem", action: "assign", value: { summary: task.trim(), quote: task, condition: null, dueAt, urgent: false } }, 0)) {
        setStep("intro"); setTask(""); setDate("");
      }
    }}>
      <label className="block">What should {agent.name} do once?<textarea className={field} value={task} onChange={e => setTask(e.target.value)} required /></label>
      <label className="block">When ({localZone})<input className={field} type="datetime-local" required value={date} onChange={e => setDate(e.target.value)} /></label>
      {date && !future && <p className="text-copper">Choose a valid future time.</p>}
      {byteLength(task) > 4096 && <p className="text-copper">Shorten the task to 4 KiB or less.</p>}
      <BudgetSummary settings={agent} model={model} />
      <p className={hint}>Assignments don’t raise limits or resume paused work. <button type="button" className={link} onClick={() => settings()}>Review settings</button></p>
      {blocked && <p className="text-copper">{blocked}</p>}
      <div className={row}>
        <Button type="submit" variant="solid" disabled={disabled || !!blocked || !ready}>Confirm assignment</Button>
        <Button onClick={() => setStep("resources")}>Review access</Button>{feedback}
      </div>
    </form>}
    <Button variant="ghost" onClick={() => { setStep("intro"); setTask(""); setDate(""); }}>Cancel setup</Button>
  </div>;
}
