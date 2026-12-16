import { useEffect, useRef, useState } from "react";
import type { AgentDecision as Decision } from "@omp-ui/core/agents/types";
import { cn } from "../../lib/cn";
import { useStore } from "../../store";
import { Button } from "../ui";
import { agentCommand } from "./actions";

type Props = { decision: Decision; hostId: string; compact?: boolean };
const outcomes = { approve: "Approved", decline: "Declined", expired: "Expired" };

/** The same host record can be shown in Attention, a briefing and a queue detail. */
export function AgentDecision({ decision, hostId, compact }: Props) {
  const page = useStore((s) => {
    const base = s.agentsByHost[hostId];
    const active = s.agentsPage;
    return base && active?.hostId === hostId && active.seq >= base.seq && active.decisions.some((d) => d.id === decision.id) ? active : base;
  });
  const host = useStore((s) => s.state?.agentFeatures?.hostId === hostId ? "this host"
    : s.state?.remoteInstances.find((r) => r.agentFeatures?.hostId === hostId)?.nickname);
  const current = page?.decisions.find((d) => d.id === decision.id && d.agentId === decision.agentId);
  if (!page || !current) return <p role="status">Decision unavailable. Refresh the work queue.</p>;
  const owner = page.agents.find((a) => a.agentId === current.agentId);
  return (
    <Request
      key={`${hostId}:${current.id}:${current.digest}:${current.revision}`}
      hostId={hostId}
      decision={current}
      compact={compact}
      owner={owner?.name ?? current.agentId}
      quote={page.items.find((item) => item.id === current.itemId)?.quote}
      host={host || hostId}
    />
  );
}

function Request({ decision, hostId, compact, owner, host, quote }: Props & { owner: string; host: string; quote?: string }) {
  const submit = useStore((s) => s.submitAgent);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expired, setExpired] = useState(() => decision.expiresAt <= Date.now());
  const busy = useRef(false);
  const verdict = decision.verdict ?? (expired ? "expired" : null);

  useEffect(() => {
    if (verdict) return;
    const timer = window.setTimeout(() => setExpired(true), Math.max(0, decision.expiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [decision.expiresAt, verdict]);

  async function answer(choice: "approve" | "decline") {
    if (busy.current || verdict || Date.now() >= decision.expiresAt) return;
    busy.current = true;
    setPending(true);
    setError(null);
    try {
      const command = agentCommand(
        { hostId, agentId: decision.agentId },
        { kind: "decide", decisionId: decision.id, digest: decision.digest, verdict: choice },
        decision.revision,
      );
      const receipt = await submit(command, hostId);
      // Never infer the winning answer from the button pressed. A refreshed
      // decision replaces this request, including on a conflict with another device.
      if (receipt.status === "blocked" || receipt.status === "conflict") {
        setError(receipt.reason ?? "The request changed. Refresh before answering.");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not confirm this decision. Refresh the work queue.");
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  return (
    <section
      aria-label="Decision"
      data-agent-decision={decision.id}
      className={cn(
        "space-y-2 rounded-md border-l-2 text-sm [overflow-wrap:anywhere]",
        verdict ? "border-line-strong bg-surface" : "border-copper bg-copper-wash",
        compact ? "p-2" : "p-4",
      )}
    >
      <p className="text-xs text-ink-mid"><bdi>{owner}</bdi> on <bdi>{host}</bdi></p>
      <p className="select-text whitespace-pre-wrap font-semibold text-ink" dir="auto">{decision.effect}</p>
      {quote && (
        <details>
          <summary className="cursor-pointer text-ink-mid">Source quote</summary>
          <blockquote className="mt-1 border-l-2 border-line-strong pl-2 select-text whitespace-pre-wrap text-ink-mid" dir="auto">{quote}</blockquote>
        </details>
      )}
      {decision.evidence.length > 0 && (
        <ul aria-label="Decision evidence" className="list-disc space-y-1 pl-4 select-text text-ink-mid">
          {decision.evidence.map((text, index) => <li key={index} dir="auto" className="whitespace-pre-wrap">{text}</li>)}
        </ul>
      )}
      <details className="text-xs text-ink-dim">
        <summary className="cursor-pointer py-1">Request details</summary>
        <div className="space-y-1 select-text">
          <p>Host: {hostId}</p>
          <p>Request: {decision.id}</p>
          <p>Effect digest: {decision.digest}</p>
          <p>Policy epoch: {decision.epoch}. Revision: {decision.revision}.</p>
        </div>
      </details>
      {verdict ? (
        <p role="status" className="font-semibold text-ink">{outcomes[verdict]}</p>
      ) : (
        <>
          <p className="text-xs text-ink-mid">One action only. Expires {new Date(decision.expiresAt).toLocaleString()}.</p>
          <div className="flex flex-wrap items-center gap-2">
            <Button disabled={pending} onClick={() => void answer("decline")}>Decline</Button>
            <Button disabled={pending} variant="solid" onClick={() => void answer("approve")}>Approve</Button>
            {pending && <span role="status">Confirming…</span>}
          </div>
          {error && <p role="alert" className="text-rose">{error}</p>}
        </>
      )}
    </section>
  );
}
