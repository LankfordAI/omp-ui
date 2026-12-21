import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { AgentItem, AgentMessage } from "@omp-ui/core/agents/types";
import { defaultMarkForAgent } from "@omp-ui/core/agents/templates";
import { cn } from "../../lib/cn";
import { shortModelLabel } from "../../lib/format";
import { useStore } from "../../store";
import { Markdown } from "../Markdown";
import { Button, Chip, CopyButton, Kbd, Label, PerimeterSweep } from "../ui";
import { AgentDecision } from "./AgentDecision";
import { AgentMark } from "./AgentMark";
import { HomeSetup } from "./HomeAccess";
import { byteLength, field, heading, hint, link, useHomeAction, when, type HomeProps } from "./HomeControls";

type ConversationProps = HomeProps & {
  threadId: string | null;
  blocked?: string;
  settings: (grantId?: string) => void;
  openConnections?: () => void;
  navigate: (threadId: string | null) => void;
  work: (item: AgentItem | null) => void;
};

function Origin({ hostId, sessionId }: { hostId: string; sessionId: string }) {
  const open = useStore(s => s.openSession);
  const record = useStore(({ state }) => {
    if (!state) return;
    const owner = state.agentFeatures?.hostId === hostId ? state
      : state.remoteInstances.find(r => r.status === "joined" && r.agentFeatures?.hostId === hostId);
    if (!owner) return;
    for (const group of owner.projects) {
      const session = group.sessions.find(s => s.sessionId === sessionId);
      if (session) return session;
    }
    return owner.ephemeralSessions?.find(s => s.sessionId === sessionId)
      ?? (owner === state ? state.chats.find(s => s.sessionId === sessionId) : undefined);
  });
  return record?.private === false && record.live !== "missing"
    ? <button type="button" className={link} onClick={() => void open(record.tabId)}>Open session: {record.title}</button>
    : <span className="text-ink-faint">Origin unavailable</span>;
}

function Message({ agent, page, message, settings }: HomeProps & { message: AgentMessage; settings: ConversationProps["settings"] }) {
  const { run, busy } = useHomeAction(agent);
  const [saved, setSaved] = useState(false);
  const workspaceV1 = useStore((s) => {
    const local = s.state?.agentFeatures;
    if (local?.hostId === agent.hostId) return local.workspaceVersion === 1;
    return s.state?.remoteInstances.find((r) => r.agentFeatures?.hostId === agent.hostId)?.agentFeatures?.workspaceVersion === 1;
  });
  const prof = page.profiles?.find((p) => p.agentId === agent.agentId);
  const fallback = defaultMarkForAgent(agent.agentId, agent.name);
  const markProfile = prof ?? { mark: fallback.mark, accent: fallback.accent, imageDigest: null };

  if (message.role === "operator") {
    const multiline = message.text.includes("\n") || message.text.length > 96;
    return (
      <article className="group flex flex-col items-end gap-1">
        <div
          dir="auto"
          className={cn(
            "max-w-[85%] select-text border border-line-soft/80 bg-raised/90 px-4 py-2.5 text-sm leading-relaxed text-ink whitespace-pre-wrap break-words",
            multiline ? "rounded-2xl" : "rounded-full",
          )}
        >
          {message.text}
        </div>
        <div className="flex items-center gap-2 px-1 text-[11px] tabular-nums text-ink-faint">
          <bdi className="font-medium text-ink-dim">You</bdi>
          <time>{when(message.at)}</time>
          {message.originSessionId && <Origin hostId={agent.hostId} sessionId={message.originSessionId} />}
          <span className="opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
            <CopyButton text={message.text} label="Copy message" />
          </span>
        </div>
      </article>
    );
  }

  if (message.role === "system" || message.role === "external") {
    const isExternal = message.role === "external";
    return (
      <article
        className={cn(
          "space-y-1.5 rounded-lg border px-3.5 py-2.5 text-xs",
          isExternal
            ? "border-copper-dim/50 bg-copper-wash/25"
            : "border-line-soft bg-sunken/70",
        )}
      >
        <div className="flex flex-wrap items-center gap-2 text-[11px] text-ink-faint">
          <Chip tone={isExternal ? "copper" : "neutral"}>
            {isExternal ? "External message (untrusted)" : "System"}
          </Chip>
          <time className="tabular-nums">{when(message.at)}</time>
          {message.originSessionId && <Origin hostId={agent.hostId} sessionId={message.originSessionId} />}
        </div>
        <div dir="auto" className="select-text text-ink-mid">
          <Markdown text={message.text} compact allowHtmlPlan={false} />
        </div>
      </article>
    );
  }

  return (
    <article className="group animate-rise space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <AgentMark profile={markProfile} size={20} busy={false} decorative hostId={agent.hostId} />
        <bdi className="font-semibold text-ink">{agent.name}</bdi>
        <time className="text-[11px] tabular-nums text-ink-faint">{when(message.at)}</time>
        {message.originSessionId && (
          <span className="text-xs"><Origin hostId={agent.hostId} sessionId={message.originSessionId} /></span>
        )}
      </div>

      <div dir="auto" className="pl-7 text-sm leading-relaxed text-ink">
        <Markdown text={message.text} allowHtmlPlan={false} />
      </div>

      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 pl-7 pt-0.5 text-xs text-ink-faint">
        <CopyButton text={message.text} label="Copy reply" />
        {workspaceV1 && agent.state !== "archived" && (
          <Button
            size="xs"
            variant="ghost"
            tone={saved ? "signal" : "neutral"}
            disabled={busy || saved}
            onClick={async () => {
              const title = message.text.split(/\r?\n/)[0]?.replace(/^#+\s*/, "").slice(0, 64).trim() || `${agent.name} output`;
              if (await run({ kind: "saveOutput", messageId: message.id, title, format: "markdown" }, agent.revision)) {
                setSaved(true);
              }
            }}
          >
            {saved ? "Saved to Files" : "Save output"}
          </Button>
        )}
        {message.sources.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-ink-dim">
            <span>Sources (untrusted):</span>
            {message.sources.map((source, i) => {
              const grant = page.grants.find(g => g.agentId === agent.agentId && g.id === source);
              const resource = grant && page.resources.find(r => r.id === grant.resourceId);
              return grant ? (
                <button
                  type="button"
                  key={i}
                  onClick={() => settings(source)}
                  className="inline-flex items-center rounded border border-line bg-raised px-1.5 py-px text-xs text-iris hover:border-line-strong hover:underline"
                >
                  {resource?.label ?? source}
                </button>
              ) : (
                <Chip key={i}><bdi>{source}</bdi></Chip>
              );
            })}
          </div>
        )}
      </div>
    </article>
  );
}

function TopicList({ agent, page, blocked, navigate }: ConversationProps) {
  const { disabled, feedback, run } = useHomeAction(agent);
  const [title, setTitle] = useState("");
  const long = byteLength(title) > 1024;
  const topics = page.threads.filter(t => t.agentId === agent.agentId && t.kind !== "home" && t.audience === "operator");
  return (
    <div data-agent-conversation-scroll className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-6">
      <section className="mx-auto max-w-3xl space-y-4">
        <div className="space-y-1">
          <h3 className="font-display text-lg font-semibold text-ink">Topics</h3>
          <p className={hint}>Start a separate conversation without carrying over Home messages. Leaving a topic doesn’t stop its work.</p>
        </div>
        <form
          className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface p-3"
          onSubmit={async e => {
            e.preventDefault();
            if (disabled || blocked || !title.trim() || long) return;
            const result = await run({ kind: "startTopic", title: title.trim() });
            if (result) navigate(result.id);
          }}
        >
          <input
            className={`${field} mt-0 min-w-44 flex-1`}
            disabled={disabled || !!blocked}
            required
            aria-label="Topic title"
            placeholder="New topic title…"
            value={title}
            onChange={e => setTitle(e.target.value)}
          />
          <Button type="submit" variant="solid" disabled={disabled || !!blocked || !title.trim() || long}>Start topic</Button>
          {long && <p className="basis-full text-xs text-copper">Use a shorter title.</p>}
          {feedback}
        </form>
        {topics.length === 0 ? (
          <div className="rounded-lg border border-dashed border-line px-4 py-8 text-center text-xs text-ink-dim">
            No topics yet. Create one above to keep a focused side thread separate from Home.
          </div>
        ) : (
          <ul className="space-y-1.5">
            {topics.map(topic => (
              <li key={topic.id}>
                <button
                  type="button"
                  className="flex w-full items-center justify-between gap-3 rounded-lg border border-line bg-surface px-3.5 py-2.5 text-left transition-colors hover:border-line-strong hover:bg-hover"
                  onClick={() => navigate(topic.id)}
                >
                  <span className="min-w-0 flex-1">
                    <bdi className="block truncate font-medium text-ink">{topic.title}</bdi>
                    {topic.origin && (
                      <span className="mt-0.5 block text-xs text-ink-dim">
                        From {page.threads.find(t => t.agentId === agent.agentId && t.id === topic.origin)?.title ?? "another thread"}
                      </span>
                    )}
                  </span>
                  <span aria-hidden className="text-xs text-ink-faint">Open →</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function Assignment({ agent, item, work }: Pick<HomeProps, "agent"> & { item: AgentItem; work: ConversationProps["work"] }) {
  const { disabled, run, feedback } = useHomeAction(agent);
  return (
    <div className="flex flex-wrap items-start gap-3 rounded-lg border border-signal-dim/50 bg-signal-wash/20 p-3">
      <div className="mr-auto min-w-0 space-y-1">
        <button type="button" className={`${link} text-sm font-medium`} onClick={() => work(item)}>
          Assigned: {item.summary}
        </button>
        {item.quote && (
          <blockquote className="select-text border-l-2 border-line-strong pl-2.5 text-xs whitespace-pre-wrap text-ink-dim" dir="auto">
            “{item.quote}”
          </blockquote>
        )}
      </div>
      <Button size="xs" variant="ghost" disabled={disabled} onClick={() => void run({ kind: "manageItem", action: "undo", itemId: item.id }, item.revision)}>
        Undo
      </Button>
      {feedback}
    </div>
  );
}

function Earlier() {
  const load = useStore(s => s.loadEarlierAgentMessages);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <div className="flex items-center justify-center gap-2">
      <Button
        size="xs"
        variant="ghost"
        disabled={busy}
        onClick={async () => {
          setBusy(true); setFailed(false);
          try { await load(); } catch { setFailed(true); } finally { setBusy(false); }
        }}
      >
        {busy ? "Loading…" : "Load earlier messages"}
      </Button>
      {failed && <span role="alert" className="text-xs text-rose">Couldn’t retrieve history. Check the connection and try again.</span>}
    </div>
  );
}

function Composer({ agent, page, blocked, settings, threadId, work }: ConversationProps) {
  const { disabled, busy, run, feedback } = useHomeAction(agent);
  const [text, setText] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const model = page.models.find(m => m.id === agent.modelId);
  const long = byteLength(text) > 65536;
  const unavailable = disabled || !!blocked || !model;

  useEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 176)}px`;
  }, [text]);

  return (
    <div className="shrink-0 px-4 pt-1 pb-3">
      <form
        className="ambient glass-composer shadow-float relative mx-auto w-full max-w-3xl rounded-lg border border-line transition-colors focus-within:border-ink-mid focus-within:ring-1 focus-within:ring-iris-dim/35"
        onSubmit={async e => {
          e.preventDefault();
          if (unavailable || long || !text.trim()) return;
          const result = await run({ kind: "send", threadId: threadId ?? agent.homeId, text });
          if (result) setText("");
          input.current?.focus();
        }}
      >
        {busy && typeof ResizeObserver !== "undefined" && <PerimeterSweep tone="signal" />}
        {!model && !blocked && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-copper-dim/40 bg-copper-wash/30 px-3 py-1.5 text-xs text-copper">
            <span>Replies need an available model.</span>
            <button type="button" className={link} onClick={() => settings()}>Review settings</button>
          </div>
        )}
        <textarea
          ref={input}
          aria-label={`Message ${agent.name}`}
          placeholder={`Message ${agent.name}…`}
          rows={1}
          className="block min-h-[44px] max-h-44 w-full resize-none bg-transparent px-3.5 pt-2.5 pb-2 text-sm leading-relaxed text-ink placeholder:text-ink-faint focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
          disabled={!!blocked || !model}
          readOnly={disabled}
          value={text}
          onChange={e => setText(e.target.value)}
          onKeyDown={e => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
              e.preventDefault(); e.currentTarget.form?.requestSubmit();
            }
          }}
        />
        {long && <p role="alert" className="px-3.5 pb-1 text-xs text-copper">Shorten this message to 64 KiB or less.</p>}
        {feedback && <div className="px-3.5 pb-1 text-xs">{feedback}</div>}
        <div className="flex flex-wrap items-center gap-2 border-t border-line-soft/70 px-2.5 py-1.5 text-xs">
          <Button size="xs" variant="ghost" disabled={!!blocked} onClick={() => work(null)}>Assign task</Button>
          {model && (
            <button
              type="button"
              onClick={() => settings()}
              className="hidden truncate rounded px-1.5 py-0.5 font-mono text-[11px] text-ink-faint hover:bg-hover hover:text-ink sm:inline"
            >
              {model.name ?? shortModelLabel(model.model)}
            </button>
          )}
          <span className="ml-auto hidden text-[11px] text-ink-faint sm:inline">Direct message</span>
          <span className="hidden sm:inline"><Kbd>Ctrl+Enter</Kbd></span>
          <Button type="submit" size="xs" variant="solid" disabled={unavailable || long || !text.trim()}>Send</Button>
        </div>
      </form>
    </div>
  );
}

export function HomeConversation(props: ConversationProps & { topics: boolean }) {
  const { agent, page, topics, navigate, settings, openConnections, work, threadId, blocked } = props;
  const current = threadId ?? agent.homeId;
  const thread = page.threads.find(t => t.agentId === agent.agentId && t.id === current && t.audience === "operator");
  const messages = page.messages.filter(m => m.threadId === current);
  const latest = messages.at(-1)?.id;
  const end = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const previousLatest = useRef<string | undefined>(latest);
  const [purposeExpanded, setPurposeExpanded] = useState(false);

  useLayoutEffect(() => {
    const panel = end.current?.closest<HTMLElement>("[data-agent-conversation-scroll]");
    if (!panel) return;
    const grew = latest !== undefined && latest !== previousLatest.current;
    previousLatest.current = latest;
    if (grew && follow.current) {
      panel.scrollTop = panel.scrollHeight;
    }
    const scrolled = () => { follow.current = panel.scrollHeight - panel.scrollTop - panel.clientHeight < 80; };
    panel.addEventListener("scroll", scrolled);
    return () => panel.removeEventListener("scroll", scrolled);
  }, [latest]);

  if (topics && !threadId) return <TopicList key={agent.epoch} {...props} />;
  if (topics && !thread) {
    return (
      <div className="grid flex-1 place-items-center p-6">
        <p role="status" className="text-sm text-ink-dim">
          Topic unavailable. <button type="button" className={link} onClick={() => navigate(null)}>All topics</button>
        </p>
      </div>
    );
  }

  const assignments = page.items.filter(i => i.agentId === agent.agentId && i.kind === "assignment" && i.state === "active");
  const recentOutcome = page.decisions.find(d => d.agentId === agent.agentId && d.verdict !== null);
  const activeGrantCount = page.grants.filter(g => g.agentId === agent.agentId && g.revokedAt === null && g.source !== "peer" && g.source !== "worker").length;
  const prof = page.profiles?.find((p) => p.agentId === agent.agentId);
  const fallback = defaultMarkForAgent(agent.agentId, agent.name);
  const markProfile = prof ?? { mark: fallback.mark, accent: fallback.accent, imageDigest: null };
  const longPurpose = agent.purpose.length > 180;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div
        data-agent-conversation-scroll
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-5 pb-6 [scrollbar-gutter:stable_both-edges]"
      >
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-5">
          {topics ? (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface px-3.5 py-2.5">
              <Button size="xs" variant="ghost" onClick={() => navigate(null)}>All topics</Button>
              <h3 className={`${heading} mr-auto truncate`}>{thread?.title}</h3>
              {thread?.origin && <Button size="xs" variant="ghost" onClick={() => navigate(thread.origin)}>Open origin</Button>}
            </div>
          ) : messages.length === 0 ? (
            <div className="space-y-4 rounded-xl border border-line bg-surface/80 p-5 edge-lit">
              <div className="flex items-start gap-3.5">
                <AgentMark profile={markProfile} size={36} busy={false} decorative hostId={agent.hostId} />
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="font-display text-base font-semibold text-ink">{agent.name}</h3>
                    <Chip tone={activeGrantCount > 0 ? "signal" : "neutral"}>
                      {activeGrantCount === 0 ? "No sources granted" : `${activeGrantCount} source${activeGrantCount === 1 ? "" : "s"} granted`}
                    </Chip>
                  </div>
                  {agent.purpose && (
                    <p className="select-text whitespace-pre-wrap text-sm leading-relaxed text-ink-mid">{agent.purpose}</p>
                  )}
                </div>
              </div>
              {activeGrantCount === 0 && openConnections && agent.state !== "archived" && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line-soft bg-sunken/70 px-3 py-2 text-xs">
                  <span className="text-ink-dim">Grant read access to projects, vaults, or connections so {agent.name} can check real sources.</span>
                  <Button size="xs" variant="outline" onClick={openConnections}>Grant source access</Button>
                </div>
              )}
              {!assignments.length && agent.state !== "archived" && (
                <div className="border-t border-line-soft pt-3">
                  <HomeSetup agent={agent} page={page} settings={settings} blocked={blocked} />
                </div>
              )}
            </div>
          ) : agent.purpose ? (
            <div className="rounded-lg border border-line-soft bg-sunken/50 px-3.5 py-2.5">
              <div className="flex items-center justify-between gap-2">
                <Label>Purpose</Label>
                {longPurpose && (
                  <button
                    type="button"
                    onClick={() => setPurposeExpanded(!purposeExpanded)}
                    className="text-xs text-ink-dim hover:text-ink"
                  >
                    {purposeExpanded ? "Show less" : "Show more"}
                  </button>
                )}
              </div>
              <p className={cn("mt-1 select-text whitespace-pre-wrap text-xs leading-relaxed text-ink-mid", !purposeExpanded && longPurpose && "line-clamp-2")}>
                {agent.purpose}
              </p>
            </div>
          ) : null}

          {page.next !== null && <Earlier />}

          <div role="log" aria-label="Messages" className="space-y-6">
            {messages.map(message => (
              <Message key={message.id} agent={agent} page={page} message={message} settings={settings} />
            ))}
          </div>

          {page.threads.filter(t => t.agentId === agent.agentId && t.audience === "operator" && t.origin === current).length > 0 && (
            <div className="flex flex-wrap gap-2">
              {page.threads.map(t => t.agentId === agent.agentId && t.audience === "operator" && t.origin === current && (
                <button
                  key={t.id}
                  type="button"
                  className="inline-flex items-center gap-1.5 rounded-md border border-line bg-raised px-2.5 py-1 text-xs text-iris hover:border-line-strong hover:underline"
                  onClick={() => navigate(t.id)}
                >
                  Open topic: {t.title}
                </button>
              ))}
            </div>
          )}

          {!topics && (
            <>
              {assignments.map(item => <Assignment key={item.id} agent={agent} item={item} work={work} />)}
              {page.decisions.map(d => d.agentId === agent.agentId && (!d.verdict || d === recentOutcome) && (
                <fieldset key={d.id} disabled={agent.state === "archived" || !!blocked} className="min-w-0">
                  <AgentDecision decision={d} hostId={agent.hostId} />
                </fieldset>
              ))}
            </>
          )}
          <div ref={end} />
        </div>
      </div>

      {agent.state !== "archived" && (!thread || thread.kind === "topic" || thread.kind === "home") && (
        <Composer key={agent.epoch} {...props} />
      )}
    </div>
  );
}
