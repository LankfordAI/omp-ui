import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Command, ContextChoice, ContextPreview, Knowledge, Participation } from "@omp-ui/core/agents/types";
import { cn } from "../../lib/cn";
import { useStore } from "../../store";
import { ComposerEditor, type ComposerEditorHandle } from "../ComposerEditor";
import { Button, Chip, IconButton, IconClose } from "../ui";
import { agentCommand } from "./actions";
import { AgentContextPicker } from "./AgentContextPicker";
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
  const [mode, setMode] = useState<"private" | "consult" | "invite">("private");
  const [text, setText] = useState(initialText);
  const [choosing, setChoosing] = useState(false);
  const [quote, setQuote] = useState<Excerpt | null>(null);
  const [scope, setScope] = useState<ContextChoice>({ kind: "none" });
  const [knowledgeIds, setKnowledgeIds] = useState<string[]>([]);
  const [preview, setPreview] = useState<ContextPreview | null>(null);
  const [inviteMode, setInviteMode] = useState<Participation>("requested");
  const [followNew, setFollowNew] = useState(false);
  const [autoShare, setAutoShare] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fetchAgentPage = useStore((s) => s.fetchAgentPage);
  const [agentKnowledge, setAgentKnowledge] = useState<Knowledge[]>([]);
  useEffect(() => {
    if (mode === "private") return;
    let active = true;
    void (async () => {
      const collected: Knowledge[] = [];
      let cursor: number | undefined;
      for (let pageIdx = 0; pageIdx < 5; pageIdx++) {
        const res = await fetchAgentPage(address.ref.hostId, { page: "memory", ref: address.ref, limit: 50, ...(cursor !== undefined ? { cursor } : {}) });
        if (!active) return;
        collected.push(...res.knowledge.filter((k) => k.agentId === address.ref.agentId));
        if (res.next === null) break;
        cursor = res.next;
      }
      if (active) setAgentKnowledge(collected);
    })().catch(() => {});
    return () => { active = false; };
  }, [address.ref.agentId, address.ref.hostId, fetchAgentPage, mode]);
  const workspaceV1 = useStore((s) => {
    const local = s.state?.agentFeatures;
    if (local?.hostId === address.ref.hostId) return local.workspaceVersion === 1;
    const remote = s.state?.remoteInstances.find((r) => r.agentFeatures?.hostId === address.ref.hostId);
    return remote?.agentFeatures?.workspaceVersion === 1;
  });
  const editor = useRef<ComposerEditorHandle>(null);
  const live = useRef(false);
  const inFlight = useRef(false);
  const retry = useRef<Command | null>(null);
  const currentRevision = useStore(state => currentAgent(state, address)?.agent.revision);
  const stale = currentRevision !== address.revision;
  const excerpt = quote && `${quote.kind === "user" ? "You" : "Coding model"}:\n> ${quote.text.replaceAll("\n", "\n> ")}`;
  const message = excerpt ? `${text.trim()}\n\n${excerpt}` : text.trim();
  // Automatic participation modes (proactive / collaborative) require an explicit, separate opt-in to followNew.
  const canSubmitStructured =
    preview !== null &&
    !preview.overBudget &&
    (mode === "invite" ? (inviteMode === "requested" || followNew) : text.trim() !== "");
  const canSend =
    active &&
    !stale &&
    !sending &&
    !choosing &&
    (mode === "private" ? text.trim() !== "" : canSubmitStructured);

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
      let command: Command;
      if (mode === "private") {
        const prior = retry.current;
        command = prior?.intent.kind === "send" && prior.intent.text === message ? prior :
          agentCommand(address.ref, { kind: "send", text: message, originSessionId: address.sessionId }, address.revision);
      } else if (mode === "consult") {
        if (!preview) { setError("Preview context before consulting."); return; }
        command = agentCommand(
          address.ref,
          {
            kind: "consult",
            context: {
              sessionId: address.sessionId,
              scope,
              digest: preview.digest,
              knowledgeIds,
              expiresAt: preview.expiresAt,
            },
            question: text.trim(),
          },
          address.revision,
        );
      } else {
        if (!preview) { setError("Preview context before inviting."); return; }
        command = agentCommand(
          address.ref,
          {
            kind: "invite",
            context: {
              sessionId: address.sessionId,
              scope,
              digest: preview.digest,
              knowledgeIds,
              expiresAt: preview.expiresAt,
            },
            mode: inviteMode,
            followNew: inviteMode === "requested" ? followNew : true,
            autoShare: inviteMode === "collaborative" ? autoShare : false,
            ...(text.trim() ? { question: text.trim() } : {}),
          },
          address.revision,
        );
      }
      retry.current = command;
      const receipt = await state.submitAgent(command);
      if (!live.current || !currentAgent(useStore.getState(), address)) return;
      retry.current = null;
      if (receipt.status === "blocked" || receipt.status === "conflict") {
        setError(receipt.reason ?? "Request not sent. Check the recipient and try again.");
      } else {
        if (mode !== "private") {
          void state.loadSessionParticipation(address.ref.hostId, address.sessionId);
          onClose(null);
        } else {
          onClose(receipt.id);
        }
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
      <div className="flex min-w-0 flex-wrap items-center gap-2 px-2 pt-1">
        <Chip truncate tone="iris" className="max-w-[50%]" title={`${address.name} · ${address.detail}`}>
          <span className="truncate">To <bdi>{address.name}</bdi></span>
        </Chip>
        {workspaceV1 && (
          <div role="group" aria-label="Agent collaboration mode" className="flex items-center gap-0.5 rounded-md border border-line bg-sunken p-0.5 text-xs">
            {([
              ["private", "Message privately"],
              ["consult", "Consult once"],
              ["invite", "Invite to session"],
            ] as const).map(([m, lbl]) => (
              <button
                key={m}
                type="button"
                aria-pressed={mode === m}
                onClick={() => { setMode(m); setError(null); setChoosing(false); }}
                className={cn(
                  "rounded px-2 py-0.5 text-xs",
                  mode === m ? "bg-overlay font-medium text-ink" : "text-ink-dim hover:text-ink",
                )}
              >
                {lbl}
              </button>
            ))}
          </div>
        )}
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
      {mode === "private" && choosing && <ContextPicker tabId={address.tabId} compact={compact} onPick={selection => {
        setQuote(selection); setChoosing(false); setError(null);
      }} />}
      {mode === "private" && excerpt && <blockquote className="mx-2 max-h-[16dvh] overflow-y-auto whitespace-pre-wrap break-words border-l-2 border-iris-dim pl-2 text-sm text-ink-mid">{excerpt}</blockquote>}
      {mode !== "private" && (
        <div className="space-y-3 border-t border-line px-3 py-2.5">
          <AgentContextPicker
            hostId={address.ref.hostId}
            agentRef={address.ref}
            sessionId={address.sessionId}
            agentKnowledge={agentKnowledge}
            scope={scope}
            knowledgeIds={knowledgeIds}
            onScopeChange={setScope}
            onKnowledgeChange={setKnowledgeIds}
            onPreviewChange={setPreview}
            compact={compact}
          />
          {mode === "invite" && (
            <div className="space-y-2 rounded-md border border-line bg-sunken p-2.5 text-xs">
              <fieldset className="space-y-1">
                <legend className="font-medium text-ink">Participation mode (bounded: 8h or 20 turns)</legend>
                <div className="flex flex-wrap gap-3">
                  {([
                    ["requested", "On request (default)"],
                    ["proactive", "Proactive (UI suggestions only)"],
                    ["collaborative", "Collaborative (bounded auto-share)"],
                  ] as const).map(([m, lbl]) => (
                    <label key={m} className="flex cursor-pointer items-center gap-1.5">
                      <input
                        type="radio"
                        name="invite-mode"
                        checked={inviteMode === m}
                        onChange={() => {
                          setInviteMode(m);
                          if (m !== "collaborative") setAutoShare(false);
                        }}
                      />
                      {lbl}
                    </label>
                  ))}
                </div>
              </fieldset>
              <label className="flex cursor-pointer items-center gap-2 text-ink">
                <input
                  type="checkbox"
                  checked={followNew}
                  onChange={(e) => setFollowNew(e.target.checked)}
                />
                Share new messages while invited{inviteMode !== "requested" ? " (required for automatic review)" : ""}
              </label>
              {inviteMode !== "requested" && !followNew && (
                <p role="alert" className="text-copper">Check “Share new messages while invited” explicitly to confirm {inviteMode} mode.</p>
              )}
              {inviteMode === "collaborative" && (
                <label className="flex cursor-pointer items-center gap-2 text-copper">
                  <input
                    type="checkbox"
                    checked={autoShare}
                    onChange={(e) => setAutoShare(e.target.checked)}
                  />
                  Allow bounded automatic sharing to the coding model (bills both agent review and coding turn; max 3/invite)
                </label>
              )}
            </div>
          )}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-1 p-1.5">
        <div role="status" className="min-w-0 flex-1 px-1 text-xs text-ink-dim">
          <span className="sr-only">To {address.name}, {address.detail}. </span>
          {mode === "private"
            ? (quote ? "Message and quote" : "Message only")
            : mode === "consult"
              ? "Read-only consultation · Not shared with coding model"
              : "Manual invitation · Up to 3 agents per session"}
          {hasAttachments && " · Attachments stay here"}
        </div>
        {mode === "private" && (
          <Button variant="ghost" className={compact ? "min-h-11" : undefined} disabled={sending}
            onClick={() => {
              if (quote) { setQuote(null); setError(null); editor.current?.focus(); }
              else setChoosing(!choosing);
            }}>{quote ? "Remove quote" : choosing ? "Back" : "Add context"}</Button>
        )}
        <Button tone="iris" variant="solid" className={compact ? "min-h-11" : undefined} disabled={!canSend}
          aria-label={mode === "private" ? `Send to ${address.name}` : mode === "consult" ? `Consult ${address.name}` : `Invite ${address.name}`}
          onClick={() => void send()}>
          {sending ? "Sending…" : mode === "private" ? "Send" : mode === "consult" ? "Consult" : "Invite"}
        </Button>
      </div>
      {(stale || error) && <p role="alert" className="px-2 pb-2 text-xs text-copper">
        {stale ? "This agent changed. Cancel and select the recipient again." : error}
      </p>}
    </div>
  );
}
