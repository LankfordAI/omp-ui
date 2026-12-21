import { useState } from "react";
import type { AgentIntent, AgentPage, AgentSummary } from "@omp-ui/core/agents/types";
import { displayMessage } from "../../backend";
import { useStore } from "../../store";
import { Button, Chip, CopyButton, Disclosure } from "../ui";
import { agentCommand } from "./actions";
import { formatStatusLabel, heading, hint, row, sectionCard, subCard } from "./HomeControls";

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
  const workers = page.workers ?? [];
  const hasContent = resources.length > 0 || grants.length > 0 || workers.length > 0;

  return (
    <section className={`${sectionCard} space-y-2.5`}>
      <Disclosure
        defaultOpen={hasContent}
        summary={
          <span className="flex flex-1 items-center gap-2">
            <span className={heading}>Workers &amp; peers</span>
            {grants.length > 0 && <Chip tone="signal">{grants.length}</Chip>}
          </span>
        }
      >
        <div className="mt-2.5 space-y-3 text-xs text-ink-dim">
          {!resources.length && <p className={hint}>No approved checkouts or paired agents on this host.</p>}
          {resources.length > 0 && (
            <p className={hint}>Only the listed fields are shared. Delegation needs Act mode and an allowance. Changes stop current work.</p>
          )}
          {grants.length > 0 && (
            <p className={hint}>For assigned work, include the exact grant ID in the assignment quote. Background peer requests are limited to status.</p>
          )}

          {resources.map((r) => {
            const grant = grants.find((g) => g.resourceId === r.id && g.verb === r.verb);
            const verb = r.verb ?? "delegate";
            return (
              <div key={r.id} className={`${subCard} space-y-2`}>
                <div className={row}>
                  <span className="mr-auto min-w-0 break-words font-medium text-ink">
                    {r.label} · {verb} ({r.fields.join(", ")})
                  </span>
                  {grant && (
                    <Chip tone={grant.effect === "prompt" ? "copper" : "signal"}>
                      {grant.effect === "prompt" ? "Ask every time" : "Granted"}
                    </Chip>
                  )}
                </div>
                {grant && (
                  <div className="flex items-center gap-1.5">
                    <code className="min-w-0 flex-1 truncate font-mono text-[11px] text-ink-faint">{grant.id}</code>
                    <CopyButton text={grant.id} label="Copy grant ID" />
                  </div>
                )}
                <div className="flex flex-wrap gap-1.5">
                  {!grant && r.source === "worker" && (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={pending}
                      onClick={() => void send({
                        kind: "grant",
                        grant: {
                          resourceId: r.id,
                          source: "worker",
                          verb: "delegate",
                          fields: r.fields,
                          expiresAt: null,
                          effect: "prompt",
                        },
                      })}
                    >
                      Ask every time
                    </Button>
                  )}
                  <Button
                    size="xs"
                    variant={grant ? "ghost" : "outline"}
                    tone={grant ? "rose" : "neutral"}
                    disabled={pending}
                    onClick={() => void (grant
                      ? send({ kind: "revoke", grantId: grant.id }, grant.revision)
                      : send({
                          kind: "grant",
                          grant: {
                            resourceId: r.id,
                            source: r.source,
                            verb,
                            fields: r.fields,
                            expiresAt: null,
                            effect: "allow",
                            ...(r.peer ? { peer: r.peer } : {}),
                          },
                        }))}
                  >
                    {grant ? "Revoke" : "Grant access"}
                  </Button>
                </div>
              </div>
            );
          })}

          {grants.filter((g) => !resources.some((r) => r.id === g.resourceId)).map((g) => (
            <Button
              key={g.id}
              size="xs"
              variant="ghost"
              tone="rose"
              disabled={pending}
              onClick={() => void send({ kind: "revoke", grantId: g.id }, g.revision)}
            >
              Revoke unavailable {g.source} · {g.resourceId.slice(0, 8)}
            </Button>
          ))}

          {workers.map((worker) => (
            <details key={worker.id} className={`${subCard} min-w-0`}>
              <summary className="flex cursor-pointer items-center justify-between gap-2 font-medium text-ink">
                <span>Worker {worker.id.slice(0, 8)}</span>
                <Chip tone={worker.status === "running" ? "signal" : "neutral"}>{formatStatusLabel(worker.status)}</Chip>
              </summary>
              <div className="mt-2 space-y-2">
                <p className="break-all font-mono text-[11px] text-ink-faint">{worker.worktree}</p>
                <div className="flex flex-wrap gap-1.5">
                  {worker.itemId && (
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => useStore.getState().openAgents({ page: "queue", itemId: worker.itemId }, agent.hostId)}
                    >
                      Open responsibility
                    </Button>
                  )}
                  {worker.status === "running" && (
                    <Button size="xs" variant="ghost" tone="rose" disabled={pending} onClick={() => void send({ kind: "stopWorker", workerId: worker.id })}>
                      Stop worker
                    </Button>
                  )}
                </div>
                <div>
                  <h4 className="mb-1 font-medium text-ink-mid">Transcript</h4>
                  <pre className="max-h-56 overflow-auto rounded border border-line-soft bg-void/60 p-2 font-mono text-[11px] whitespace-pre-wrap break-words text-ink">
                    {worker.transcript.join("\n")}
                  </pre>
                </div>
                <div>
                  <h4 className="mb-1 font-medium text-ink-mid">Changes</h4>
                  <pre className="max-h-56 overflow-auto rounded border border-line-soft bg-void/60 p-2 font-mono text-[11px] whitespace-pre-wrap break-words text-ink">
                    {worker.diff || "No changes"}
                  </pre>
                </div>
              </div>
            </details>
          ))}

          {error && <p role="alert" className="text-rose">{error}</p>}
        </div>
      </Disclosure>
    </section>
  );
}
