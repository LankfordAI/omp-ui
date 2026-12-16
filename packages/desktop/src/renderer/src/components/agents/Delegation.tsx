import { useState } from "react";
import type { AgentIntent, AgentPage, AgentSummary } from "@omp-ui/core/agents/types";
import { displayMessage } from "../../backend";
import { useStore } from "../../store";
import { agentCommand } from "./actions";

/** Worker details are owner snapshots. Never install a tab or a general RPC client. */
export function Delegation({ agent, page }: { agent: AgentSummary; page: AgentPage }) {
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const submit = useStore((s) => s.submitAgent);
  async function send(intent: AgentIntent, revision = agent.revision) {
    setPending(true); setError("");
    try {
      const receipt = await submit(agentCommand(agent, intent, revision));
      if (["conflict", "blocked"].includes(receipt.status)) setError(receipt.reason ?? "Operation unavailable");
    } catch (err) { setError(displayMessage(err)); }
    finally { setPending(false); }
  }
  const resources = page.resources.filter((r) => r.source === "worker" || r.source === "peer");
  const grants = page.grants.filter((g) => (g.source === "worker" || g.source === "peer") && !g.revokedAt);
  return <section className="grid min-w-0 gap-3 text-sm text-ink-dim">
    <h3 className="font-semibold text-ink">Workers and peers</h3>
    {!resources.length && <p>No approved checkouts or paired agents on this host.</p>}
    {resources.length > 0 && <p>Only the listed fields are shared. Delegation needs Act mode and an allowance. Changes stop current work.</p>}
    {grants.length > 0 && <p>For assigned work, include the exact grant ID in the assignment quote. Background peer requests are limited to status.</p>}
    {resources.map((r) => {
      const grant = grants.find((g) => g.resourceId === r.id && g.verb === r.verb);
      const verb = r.verb ?? "delegate";
      return <div key={r.id} className="flex flex-wrap items-center justify-between gap-2">
        <span className="min-w-0 break-words">{r.label} · {verb} ({r.fields.join(", ")})</span>
        {grant && <span className="min-w-0 select-text break-all text-xs">{grant.effect === "prompt" ? "Ask every time" : "Granted"} · {grant.id}</span>}
        {!grant && r.source === "worker" && <button type="button" className="min-h-10 rounded-md border border-line px-3 hover:bg-raised"
          disabled={pending} onClick={() => void send({ kind: "grant", grant: {
            resourceId: r.id, source: "worker", verb: "delegate", fields: r.fields, expiresAt: null, effect: "prompt",
          } })}>Ask every time</button>}
        <button className="min-h-10 rounded-md border border-line px-3 hover:bg-raised disabled:opacity-50" disabled={pending}
          onClick={() => void (grant ? send({ kind: "revoke", grantId: grant.id }, grant.revision) : send({ kind: "grant", grant: {
            resourceId: r.id, source: r.source, verb, fields: r.fields, expiresAt: null, effect: "allow", ...(r.peer ? { peer: r.peer } : {}),
          } }))}>{grant ? "Revoke" : "Grant access"}</button>
      </div>;
    })}
    {grants.filter((g) => !resources.some((r) => r.id === g.resourceId)).map((g) => <button key={g.id} disabled={pending}
      onClick={() => void send({ kind: "revoke", grantId: g.id }, g.revision)}>Revoke unavailable {g.source} · {g.resourceId.slice(0, 8)}</button>)}
    {page.workers?.map((worker) => <details key={worker.id} className="min-w-0 rounded-md border border-line p-3">
      <summary className="cursor-pointer text-ink">Worker {worker.id.slice(0, 8)} · {worker.status}</summary>
      <p className="my-2 break-all font-mono text-xs">{worker.worktree}</p>
      {worker.itemId && <button className="min-h-10 text-signal" onClick={() => useStore.getState().openAgents({ page: "queue", itemId: worker.itemId }, agent.hostId)}>Open responsibility</button>}
      {worker.status === "running" && <button className="min-h-10 px-3" disabled={pending} onClick={() => void send({ kind: "stopWorker", workerId: worker.id })}>Stop worker</button>}
      <h4>Transcript</h4>
      <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words text-xs">{worker.transcript.join("\n")}</pre>
      <h4>Changes</h4>
      <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words text-xs">{worker.diff || "No changes"}</pre>
    </details>)}
    {error && <p role="alert">{error}</p>}
  </section>;
}
