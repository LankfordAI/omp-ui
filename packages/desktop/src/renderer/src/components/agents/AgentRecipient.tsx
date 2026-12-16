import { useLayoutEffect, useRef, useState } from "react";
import type { Command } from "@omp-ui/core/agents/types";
import { cn } from "../../lib/cn";
import { useStore } from "../../store";
import { ComposerEditor, type ComposerEditorHandle } from "../ComposerEditor";
import { Button, Chip, IconButton, IconClose } from "../ui";
import { agentCommand } from "./actions";
import { currentAgent, type AgentAddress } from "./AgentRecipientScope";

interface Excerpt {
  id: string;
  text: string;
  kind: "assistant" | "user";
}

/** Render IDs aren't durable UUIDs. Let the operator quote visible prose, not
 * grant access to the session, attachment blocks, tools or hidden reasoning. */
function ContextPicker({ tabId, onPick, compact }: {
  tabId: string;
  onPick(quote: Excerpt): void;
  compact: boolean;
}) {
  const items = useStore(state => state.rpc[tabId]?.items);
  const choices: Excerpt[] = [];
  if (items) {
    for (let i = items.length - 1; i >= 0 && choices.length < 10; i--) {
      const item = items[i]!;
      if ((item.kind === "user" || (item.kind === "assistant" && !item.streaming)) && item.text.trim()) {
        choices.push({ id: item.id, kind: item.kind, text: item.text });
      }
    }
  }
  return (
    <div role="group" aria-label="Quote a recent message" className="max-h-[20dvh] overflow-y-auto border-y border-line bg-sunken">
      {choices.length === 0 && <p className="p-2 text-xs text-ink-dim">No messages to quote yet.</p>}
      {choices.map(choice => (
        <button key={choice.id} type="button" onClick={() => onPick(choice)}
          className={cn("flex w-full items-center gap-2 px-2 py-1 text-left text-sm hover:bg-hover", compact && "min-h-11")}>
          <span className="shrink-0 text-xs text-ink-dim">{choice.kind === "user" ? "You" : "Coding model"}</span>
          <span className="min-w-0 truncate">{choice.text}</span>
        </button>
      ))}
    </div>
  );
}

/** Separate editor and undo stack. Agent drafts never enter the coding
 * composer's Android recovery, slash/steer, prediction, stash or queue paths. */
export function AgentRecipient({ address, initialText, active, compact, hasAttachments, onClose }: {
  address: AgentAddress;
  initialText: string;
  active: boolean;
  compact: boolean;
  hasAttachments: boolean;
  onClose(executionId: string | null): void;
}) {
  const [text, setText] = useState(initialText);
  const [choosing, setChoosing] = useState(false);
  const [quote, setQuote] = useState<Excerpt | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const editor = useRef<ComposerEditorHandle>(null);
  const live = useRef(false);
  const inFlight = useRef(false);
  const retry = useRef<Command | null>(null);
  const currentRevision = useStore(state => currentAgent(state, address)?.agent.revision);
  const stale = currentRevision !== address.revision;
  const excerpt = quote && `${quote.kind === "user" ? "You" : "Coding model"}:\n> ${quote.text.replaceAll("\n", "\n> ")}`;
  const message = excerpt ? `${text.trim()}\n\n${excerpt}` : text.trim();
  const canSend = active && !stale && !sending && text.trim() !== "" && !choosing;

  useLayoutEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);
  useLayoutEffect(() => {
    if (active && !sending && !choosing) editor.current?.focus({ preventScroll: true });
  }, [active, sending, choosing]);

  async function send() {
    if (!canSend || inFlight.current) return;
    const state = useStore.getState();
    if (currentAgent(state, address)?.agent.revision !== address.revision) return;
    if (quote && !state.rpc[address.tabId]?.items.some(item => item.id === quote.id && item.kind === quote.kind && item.text === quote.text)) {
      setError("That message changed. Remove the quote and select it again.");
      return;
    }
    if (new TextEncoder().encode(message).length > 64 * 1024) {
      setError("Shorten the message and quote to 64 KB or less.");
      return;
    }
    inFlight.current = true;
    setError(null);
    setSending(true);
    try {
      // On an ambiguous transport failure replay the *same* request, not a second send.
      const prior = retry.current;
      const command = prior?.intent.kind === "send" && prior.intent.text === message ? prior :
        agentCommand(address.ref, { kind: "send", text: message, originSessionId: address.sessionId }, address.revision);
      retry.current = command;
      const receipt = await state.submitAgent(command);
      if (!live.current || !currentAgent(useStore.getState(), address)) return;
      retry.current = null;
      if (receipt.status === "blocked" || receipt.status === "conflict") {
        setError(receipt.reason ?? "Message not sent. Check the recipient and try again.");
      } else {
        onClose(receipt.id);
      }
    } catch {
      if (live.current) setError("Delivery unconfirmed. Retry the same message to check delivery.");
    } finally {
      inFlight.current = false;
      if (live.current) setSending(false);
    }
  }

  function dismiss() {
    if (inFlight.current) return;
    if (choosing) setChoosing(false);
    else onClose(null);
  }

  return (
    <div className={cn("relative shrink-0 rounded-md border border-iris-dim bg-raised text-ink",
      compact && "max-h-[calc(var(--app-viewport-height,100dvh)*0.8)] overflow-y-auto")}
      onKeyDown={event => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
        event.preventDefault(); event.stopPropagation(); dismiss();
      }}>
      <div className="flex min-w-0 items-center gap-2 px-2 pt-1">
        <Chip truncate tone="iris" className="max-w-[50%]" title={`${address.name} · ${address.detail}`}>
          <span className="truncate">To <bdi>{address.name}</bdi></span>
        </Chip>
        <span className="min-w-0 flex-1 truncate text-xs text-ink-mid">{address.detail}</span>
        <IconButton label="Cancel agent message" disabled={sending} className={compact ? "size-11" : undefined} onClick={() => onClose(null)}>
          <IconClose />
        </IconButton>
      </div>
      <div className="composer-editor-frame">
        <ComposerEditor ref={editor} text={text} disabled={sending || !active} compact={compact} literal
          placeholder={`Message ${address.name}…`} recall runs={[]} ghostSuffix={null}
          onEdit={value => { setText(value); setError(null); }}
          onKeyDown={event => {
            if (event.key === "Escape") { event.preventDefault(); dismiss(); }
            if (event.key !== "Enter") return;
            event.preventDefault();
            if (event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
              const input = editor.current!;
              const { from, to } = input.read();
              input.edit({ from, to, insert: "\n", caret: from + 1 });
            } else if (!event.altKey && !event.shiftKey) void send();
          }} />
      </div>
      {choosing && <ContextPicker tabId={address.tabId} compact={compact} onPick={selection => {
        setQuote(selection); setChoosing(false); setError(null);
      }} />}
      {excerpt && <blockquote className="mx-2 max-h-[16dvh] overflow-y-auto whitespace-pre-wrap break-words border-l-2 border-iris-dim pl-2 text-sm text-ink-mid">{excerpt}</blockquote>}
      <div className="flex flex-wrap items-center gap-1 p-1.5">
        <div role="status" className="min-w-0 flex-1 px-1 text-xs text-ink-dim">
          <span className="sr-only">To {address.name}, {address.detail}. </span>
          {quote ? "Message and quote" : "Message only"}
          {hasAttachments && " · Attachments stay here"}
        </div>
        <Button variant="ghost" className={compact ? "min-h-11" : undefined} disabled={sending}
          onClick={() => {
            if (quote) { setQuote(null); setError(null); editor.current?.focus(); }
            else setChoosing(!choosing);
          }}>{quote ? "Remove quote" : choosing ? "Back" : "Add context"}</Button>
        <Button tone="iris" variant="solid" className={compact ? "min-h-11" : undefined} disabled={!canSend}
          aria-label={`Send to ${address.name}`} onClick={() => void send()}>{sending ? "Sending…" : "Send"}</Button>
      </div>
      {(stale || error) && <p role="alert" className="px-2 pb-2 text-xs text-copper">
        {stale ? "This agent changed. Cancel and select the recipient again." : error}
      </p>}
    </div>
  );
}
