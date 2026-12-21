import { useEffect, useState } from "react";
import { backendFor } from "../../backend";
import { cn } from "../../lib/cn";
import { useStore } from "../../store";
import { Markdown } from "../Markdown";
import { Button, IconButton, IconClose } from "../ui";
import { currentAgent, type AgentAddress } from "./AgentRecipientScope";

/** Only the latest reply for this session leaves the thread read. In particular,
 * no agent text enters rpc.items, composerQueue, draft history or notices. */
export function AgentSidecar({ address, seq, compact, onDismiss }: {
  address: AgentAddress & { executionId: string };
  seq: number;
  compact: boolean;
  onDismiss(): void;
}) {
  const [result, setResult] = useState<{ seq: number; text: string | null; failed: boolean } | null>(null);
  const [retry, setRetry] = useState(0);
  const { ref, instanceId, homeId, sessionId, epoch } = address;
  useEffect(() => {
    let retired = false;
    async function read() {
      try {
        const page = await backendFor(instanceId).getAgents({ page: "thread", ref });
        if (retired || currentAgent(useStore.getState(), address)?.seq !== seq) return;
        if (page.hostId !== ref.hostId || page.seq !== seq || !page.threads.some(thread =>
          thread.id === homeId && thread.agentId === ref.agentId && thread.audience === "operator" && thread.epoch === epoch)) {
          setResult({ seq, text: null, failed: true });
          return;
        }
        // Deterministic acknowledgments share their send's execution ID. Never
        // substitute a generic notice, or another session's Home response.
        const scoped = page.messages.filter(message => message.threadId === homeId && message.epoch === epoch &&
          message.originSessionId === sessionId);
        const ack = scoped.find(message => message.role === "system" && message.id === address.executionId);
        const latest = scoped.findLast(message => message.role === "agent" || message.role === "operator");
        setResult({ seq, text: ack?.text ?? (latest?.role === "agent" ? latest.text : null), failed: false });
      } catch {
        if (!retired) setResult({ seq, text: null, failed: true });
      }
    }
    void read();
    return () => { retired = true; };
  }, [address, instanceId, ref, homeId, epoch, sessionId, seq, retry]);

  const visible = result?.seq === seq ? result : null;
  return (
    <section
      aria-label={`Reply from ${address.name}`}
      className="rounded-t-md border-b border-iris-dim/40 bg-iris-wash/15 px-3 py-2 text-sm"
      onKeyDown={event => {
        if (event.key !== "Escape") return;
        event.preventDefault(); event.stopPropagation(); onDismiss();
      }}
    >
      <div className="flex items-center gap-1.5">
        <span className="min-w-0 max-w-[35%] truncate font-semibold text-iris"><bdi>{address.name}</bdi></span>
        <span className="min-w-0 flex-1 truncate text-xs text-ink-dim">{address.detail}</span>
        <Button
          size="xs"
          variant="ghost"
          tone="iris"
          className={compact ? "min-h-11" : undefined}
          onClick={() => {
            const state = useStore.getState();
            if (currentAgent(state, address)) state.openAgents({ page: "team", ref, threadId: homeId, itemId: null }, ref.hostId);
          }}
        >
          Open topic
        </Button>
        <IconButton label="Dismiss agent reply" className={compact ? "size-11" : undefined} onClick={onDismiss}><IconClose /></IconButton>
      </div>
      <div
        role="status"
        aria-atomic="true"
        data-selectable
        className={cn("mt-1.5 break-words", visible?.text ? "text-ink" : "text-xs text-ink-dim")}
      >
        <span className="sr-only">{address.name}: </span>
        {visible?.failed ? (
          "Could not load the reply."
        ) : visible?.text ? (
          <Markdown text={visible.text} compact allowHtmlPlan={false} />
        ) : (
          "Sent. Waiting for a reply…"
        )}
      </div>
      {visible?.failed && (
        <Button size="xs" className={compact ? "mt-2 min-h-11" : "mt-2"} onClick={() => {
          setResult(null); setRetry(value => value + 1);
        }}>
          Retry
        </Button>
      )}
    </section>
  );
}
