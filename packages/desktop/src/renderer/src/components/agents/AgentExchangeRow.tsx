import { useState } from "react";
import type { AgentExchange } from "@omp-ui/core/agents/types";
import { defaultMarkForAgent } from "@omp-ui/core/agents/templates";
import { useStore } from "../../store";
import { Markdown } from "../Markdown";
import { Button, Chip, ConfirmDialog } from "../ui";
import { agentCommand } from "./actions";
import { AgentMark } from "./AgentMark";

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Operator-only consultation/participation exchange row rendered in TranscriptView.
 * Never part of rpc.items, model input, prompt recall, or exports until explicitly
 * shared via the Share confirmation dialog.
 */
export function AgentExchangeRow({
  exchange,
  hostId,
  onFollowUp,
}: {
  exchange: AgentExchange;
  hostId: string;
  onFollowUp?: (agentId: string, question: string) => void;
}) {
  const submitAgent = useStore((s) => s.submitAgent);
  const loadParticipation = useStore((s) => s.loadSessionParticipation);
  const page = useStore((s) => s.agentsByHost[hostId]);
  const agent = page?.agents.find((a) => a.agentId === exchange.agentId);
  const name = agent?.name ?? "Persistent agent";
  const prof = page?.profiles?.find((p) => p.agentId === exchange.agentId);
  const fallback = defaultMarkForAgent(exchange.agentId, name);
  const markProfile = prof ?? { mark: fallback.mark, accent: fallback.accent, imageDigest: null };

  const [sharePreview, setSharePreview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (exchange.state === "dismissed" || exchange.state === "cancelled") return null;
  // Once shared, the attributed shared row in TranscriptView replaces this operator-only preview.
  if (exchange.state === "shared") return null;

  async function act(action: "share" | "dismiss" | "cancel") {
    setBusy(true);
    setError(null);
    try {
      const digest = await sha256Hex(exchange.reply ?? exchange.question);
      const receipt = await submitAgent(
        agentCommand(
          { hostId, agentId: exchange.agentId },
          { kind: "exchange", id: exchange.id, action, digest },
          exchange.revision,
        ),
        hostId,
      );
      if (receipt.status === "blocked" || receipt.status === "conflict") {
        setError(receipt.reason ?? "Action unavailable.");
        return;
      }
      setSharePreview(false);
      await loadParticipation(hostId, exchange.sessionId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Request failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      data-agent-exchange={exchange.id}
      className="my-2 rounded-lg border border-iris-dim/60 bg-raised/90 p-3 text-sm text-ink"
    >
      <div className="flex flex-wrap items-center gap-2">
        <AgentMark profile={markProfile} size={20} busy={exchange.state === "pending"} decorative hostId={hostId} />
        <span className="font-semibold text-ink">{name}</span>
        <Chip tone="iris">Not shared with coding model</Chip>
        <span className="ml-auto text-xs text-ink-dim">
          {exchange.state === "pending"
            ? "Thinking…"
            : exchange.state === "failed"
              ? "Failed"
              : exchange.state === "unknown"
                ? "Confirmation uncertain"
                : "Operator only"}
        </span>
      </div>

      <p className="mt-1.5 text-xs text-ink-dim">Question: {exchange.question}</p>

      {exchange.reply && (
        <div className="mt-2 rounded-md border border-line-soft bg-surface/90 p-3 text-sm text-ink">
          <Markdown text={exchange.reply} compact allowHtmlPlan={false} />
        </div>
      )}

      {error && <p role="alert" className="mt-1.5 text-xs text-rose">{error}</p>}

      <div className="mt-2 flex flex-wrap items-center gap-2">
        {exchange.state === "pending" && (
          <Button size="xs" variant="ghost" disabled={busy} onClick={() => void act("cancel")}>
            Cancel
          </Button>
        )}
        {exchange.state === "ready" && exchange.reply && (
          <>
            <Button size="xs" tone="iris" variant="solid" disabled={busy} onClick={() => setSharePreview(true)}>
              Share with coding model…
            </Button>
            {onFollowUp && (
              <Button size="xs" variant="ghost" onClick={() => onFollowUp(exchange.agentId, exchange.question)}>
                Follow up
              </Button>
            )}
            <Button size="xs" variant="ghost" disabled={busy} onClick={() => void act("dismiss")}>
              Dismiss
            </Button>
          </>
        )}
      </div>

      {sharePreview && exchange.reply && (
        <ConfirmDialog
          kicker="Share attributed agent advice"
          title={`Share ${name}’s reply with the coding session?`}
          tone="iris"
          onClose={() => setSharePreview(false)}
          actions={
            <>
              <Button variant="ghost" onClick={() => setSharePreview(false)}>Cancel</Button>
              <Button tone="iris" variant="solid" disabled={busy} onClick={() => void act("share")}>
                {busy ? "Sharing…" : "Share to session"}
              </Button>
            </>
          }
        >
          <div className="space-y-3 text-xs">
            <p className="text-ink-mid">
              This posts one visible attributed advisory message from <strong>{name}</strong> to the coding model and starts one response turn.
              Session history and later forks may retain this shared advice.
            </p>
            <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-md border border-line bg-void p-2.5 text-xs text-ink">
              {exchange.reply}
            </pre>
          </div>
        </ConfirmDialog>
      )}
    </div>
  );
}
