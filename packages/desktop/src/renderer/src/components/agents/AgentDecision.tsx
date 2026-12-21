import { useEffect, useRef, useState } from "react";
import type { AgentDecision as Decision } from "@omp-ui/core/agents/types";
import { cn } from "../../lib/cn";
import { useStore } from "../../store";
import { Markdown } from "../Markdown";
import { Button, Chip, Dot } from "../ui";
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
        "space-y-2.5 rounded-lg border text-sm [overflow-wrap:anywhere]",
        verdict
          ? "border-line bg-surface"
          : "edge-lit border-copper-dim/70 bg-copper-wash/40",
        compact ? "p-2.5" : "p-4",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5 text-xs text-ink-mid">
          {!verdict && <Dot tone="copper" />}
          <span className="truncate">
            <bdi className="font-medium text-ink">{owner}</bdi> on <bdi>{host}</bdi>
          </span>
        </div>
        {verdict ? (
          <Chip tone={verdict === "approve" ? "signal" : verdict === "decline" ? "neutral" : "copper"}>
            <span role="status">{outcomes[verdict]}</span>
          </Chip>
        ) : (
          <Chip tone="copper">Decision needed</Chip>
        )}
      </div>

      <div className="select-text font-medium text-ink" dir="auto">
        <Markdown text={decision.effect} compact allowHtmlPlan={false} />
      </div>

      {quote && (
        <details className="rounded-md border border-line-soft bg-sunken/60 px-2.5 py-1.5 text-xs">
          <summary className="cursor-pointer font-medium text-ink-mid hover:text-ink">Source quote</summary>
          <blockquote className="mt-1.5 border-l-2 border-line-strong pl-2.5 select-text whitespace-pre-wrap text-ink-mid" dir="auto">
            {quote}
          </blockquote>
        </details>
      )}

      {decision.evidence.length > 0 && (
        <ul aria-label="Decision evidence" className="list-disc space-y-1 pl-4 select-text text-xs text-ink-mid">
          {decision.evidence.map((text, index) => (
            <li key={index} dir="auto">
              <Markdown text={text} compact allowHtmlPlan={false} />
            </li>
          ))}
        </ul>
      )}

      <details className="text-xs text-ink-dim">
        <summary className="cursor-pointer py-0.5 hover:text-ink">Request details</summary>
        <dl className="mt-1.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-md border border-line-soft bg-sunken/70 p-2 font-mono text-[11px] select-text">
          <dt className="text-ink-faint">Host</dt>
          <dd className="truncate text-ink-mid">{hostId}</dd>
          <dt className="text-ink-faint">Request</dt>
          <dd className="truncate text-ink-mid">{decision.id}</dd>
          <dt className="text-ink-faint">Digest</dt>
          <dd className="truncate text-ink-mid">{decision.digest}</dd>
          <dt className="text-ink-faint">Epoch</dt>
          <dd className="text-ink-mid">{decision.epoch} · rev {decision.revision}</dd>
        </dl>
      </details>

      {!verdict && (
        <div className="space-y-2 border-t border-copper-dim/30 pt-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <Button size="xs" variant="solid" tone="copper" disabled={pending} onClick={() => void answer("approve")}>
              Approve
            </Button>
            <Button size="xs" variant="ghost" disabled={pending} onClick={() => void answer("decline")}>
              Decline
            </Button>
            <span className="ml-auto text-xs tabular-nums text-ink-dim">
              One action only · Expires {new Date(decision.expiresAt).toLocaleString()}
            </span>
          </div>
          {pending && <p role="status" className="text-xs text-ink-mid">Confirming…</p>}
          {error && <p role="alert" className="text-xs text-rose">{error}</p>}
        </div>
      )}
    </section>
  );
}
