import { useLayoutEffect, useRef, useState } from "react";
import type { AgentItem, AgentMessage } from "@omp-ui/core/agents/types";
import { useStore } from "../../store";
import { Button } from "../ui";
import { HomeSetup } from "./HomeAccess";
import { AgentDecision } from "./AgentDecision";
import { byteLength, field, heading, hint, link, row, useHomeAction, when, type HomeProps } from "./HomeControls";

type ConversationProps = HomeProps & {
  threadId: string | null;
  blocked?: string;
  settings: (grantId?: string) => void;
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
    : <span>Origin unavailable</span>;
}

function Message({ agent, page, message, settings }: HomeProps & { message: AgentMessage; settings: ConversationProps["settings"] }) {
  const by = { operator: "You", agent: agent.name, system: "System", external: "External message (untrusted)" };
  const { run, busy } = useHomeAction(agent);
  const [saved, setSaved] = useState(false);
  const workspaceV1 = useStore((s) => {
    const local = s.state?.agentFeatures;
    if (local?.hostId === agent.hostId) return local.workspaceVersion === 1;
    return s.state?.remoteInstances.find((r) => r.agentFeatures?.hostId === agent.hostId)?.agentFeatures?.workspaceVersion === 1;
  });
  return <article className="space-y-1 border-l-2 border-line-strong pl-3">
    <div className="flex flex-wrap items-baseline gap-x-2 text-xs text-ink-faint">
      <bdi className={message.role === "agent" ? "font-semibold text-signal" : "font-semibold text-ink-mid"}>{by[message.role]}</bdi>
      <time>{when(message.at)}</time>
      {message.originSessionId && <Origin hostId={agent.hostId} sessionId={message.originSessionId} />}
      {workspaceV1 && message.role === "agent" && agent.state !== "archived" && (
        <button
          type="button"
          disabled={busy || saved}
          className="ml-auto text-xs text-signal hover:underline disabled:opacity-50"
          onClick={async () => {
            const title = message.text.split(/\r?\n/)[0]?.slice(0, 64).trim() || `${agent.name} output`;
            if (await run({ kind: "saveOutput", messageId: message.id, title, format: "markdown" }, agent.revision)) {
              setSaved(true);
            }
          }}
        >
          {saved ? "Saved to Files" : "Save output"}
        </button>
      )}
    </div>
    <p dir="auto" className="select-text whitespace-pre-wrap leading-relaxed">{message.text}</p>
    {message.sources.length > 0 && <div className={`${row} text-xs text-ink-dim`}>Sources (untrusted):
      {message.sources.map((source, i) => {
        const grant = page.grants.find(g => g.agentId === agent.agentId && g.id === source);
        const resource = grant && page.resources.find(r => r.id === grant.resourceId);
        return grant ? <button type="button" key={i} className={link} onClick={() => settings(source)}>{resource?.label ?? source}</button> : <bdi key={i}>{source}</bdi>;
      })}
    </div>}
  </article>;
}

function TopicList({ agent, page, blocked, navigate }: ConversationProps) {
  const { disabled, feedback, run } = useHomeAction(agent);
  const [title, setTitle] = useState("");
  const long = byteLength(title) > 1024;
  const topics = page.threads.filter(t => t.agentId === agent.agentId && t.kind !== "home" && t.audience === "operator");
  return <section className="space-y-3">
    <h3 className={heading}>Topics</h3>
    <p className={hint}>Start a separate conversation without carrying over Home messages. Leaving a topic doesn’t stop its work.</p>
    <form className={row} onSubmit={async e => {
      e.preventDefault();
      if (disabled || blocked || !title.trim() || long) return;
      const result = await run({ kind: "startTopic", title: title.trim() });
      if (result) navigate(result.id);
    }}>
      <input className={`${field} mt-0 min-w-36 flex-1`} disabled={disabled || !!blocked} required aria-label="Topic title" placeholder="Topic title" value={title} onChange={e => setTitle(e.target.value)} />
      <Button type="submit" variant="solid" disabled={disabled || !!blocked || !title.trim() || long}>Start topic</Button>
      {long && <p className="text-copper">Use a shorter title.</p>}{feedback}
    </form>
    <ul className="divide-y divide-line">{topics.map(topic => <li key={topic.id}>
      <button type="button" className="w-full rounded-md px-2 py-3 text-left hover:bg-hover" onClick={() => navigate(topic.id)}>
        <bdi className="font-medium">{topic.title}</bdi>
        {topic.origin && <span className="block text-xs text-ink-dim">From {page.threads.find(t => t.agentId === agent.agentId && t.id === topic.origin)?.title ?? "another thread"}</span>}
      </button>
    </li>)}</ul>
  </section>;
}

function Assignment({ agent, item, work }: Pick<HomeProps, "agent"> & { item: AgentItem; work: ConversationProps["work"] }) {
  const { disabled, run, feedback } = useHomeAction(agent);
  return <div className={`${row} border-l-2 border-signal-dim pl-3`}>
    <div className="mr-auto min-w-0">
      <button type="button" className={link} onClick={() => work(item)}>Assigned: {item.summary}</button>
      {item.quote && <blockquote className="select-text whitespace-pre-wrap text-ink-dim" dir="auto">“{item.quote}”</blockquote>}
    </div>
    <Button disabled={disabled} onClick={() => void run({ kind: "manageItem", action: "undo", itemId: item.id }, item.revision)}>Undo</Button>
    {feedback}
  </div>;
}

function Earlier() {
  const load = useStore(s => s.loadEarlierAgentMessages);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  return <div className={row}>
    <Button disabled={busy} onClick={async () => {
      setBusy(true); setFailed(false);
      try { await load(); } catch { setFailed(true); } finally { setBusy(false); }
    }}>{busy ? "Loading…" : "Load earlier messages"}</Button>
    {failed && <span role="alert">Couldn’t retrieve history. Check the connection and try again.</span>}
  </div>;
}

function Composer({ agent, page, blocked, settings, threadId, work }: ConversationProps) {
  const { disabled, run, feedback } = useHomeAction(agent);
  const [text, setText] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const model = page.models.find(m => m.id === agent.modelId);
  const long = byteLength(text) > 65536;
  const unavailable = disabled || !!blocked || !model;
  return <form className="sticky bottom-0 space-y-2 bg-surface py-3" onSubmit={async e => {
    e.preventDefault();
    if (unavailable || long || !text.trim()) return;
    const result = await run({ kind: "send", threadId: threadId ?? agent.homeId, text });
    if (result) setText("");
    input.current?.focus();
  }}>
    {!model && !blocked && <p className="text-copper">Replies need an available model. <button type="button" className={link} onClick={() => settings()}>Review settings</button></p>}
    <textarea ref={input} aria-label={`Message ${agent.name}`} placeholder={`Message ${agent.name}`} rows={2} className={`${field} max-h-40`}
      disabled={!!blocked || !model} readOnly={disabled} value={text} onChange={e => setText(e.target.value)} onKeyDown={e => {
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
          e.preventDefault(); e.currentTarget.form?.requestSubmit();
        }
      }} />
    {long && <p role="alert" className="text-copper">Shorten this message to 64 KiB or less.</p>}
    <div className={row}>
      <Button disabled={!!blocked} onClick={() => work(null)}>Assign task</Button>
      {feedback}
      <span className="ml-auto text-xs text-ink-dim">Direct message</span>
      <Button type="submit" variant="solid" disabled={unavailable || long || !text.trim()}>Send</Button>
    </div>
  </form>;
}

export function HomeConversation(props: ConversationProps & { topics: boolean }) {
  const { agent, page, topics, navigate, settings, work, threadId, blocked } = props;
  const current = threadId ?? agent.homeId;
  const thread = page.threads.find(t => t.agentId === agent.agentId && t.id === current && t.audience === "operator");
  const messages = page.messages.filter(m => m.threadId === current);
  const latest = messages.at(-1)?.id;
  const end = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  useLayoutEffect(() => {
    const panel = end.current?.closest<HTMLElement>('[role="tabpanel"]');
    if (!panel) return;
    if (latest && follow.current) panel.scrollTop = panel.scrollHeight;
    const scrolled = () => { follow.current = panel.scrollHeight - panel.scrollTop - panel.clientHeight < 80; };
    panel.addEventListener("scroll", scrolled);
    return () => panel.removeEventListener("scroll", scrolled);
  }, [latest]);
  if (topics && !threadId) return <TopicList key={agent.epoch} {...props} />;
  if (topics && !thread) return <p role="status">Topic unavailable. <button type="button" className={link} onClick={() => navigate(null)}>All topics</button></p>;
  const assignments = page.items.filter(i => i.agentId === agent.agentId && i.kind === "assignment" && i.state === "active");
  const recentOutcome = page.decisions.find(d => d.agentId === agent.agentId && d.verdict !== null);
  return <div className="flex min-h-full flex-col gap-4">
    {topics ? <div className={row}>
      <Button onClick={() => navigate(null)}>All topics</Button><h3 className={heading}>{thread?.title}</h3>
      {thread?.origin && <Button onClick={() => navigate(thread.origin)}>Open origin</Button>}
    </div> : <>
      <p className="select-text whitespace-pre-wrap text-ink-mid">{agent.purpose}</p>
      {!messages.length && !assignments.length && agent.state !== "archived" && <HomeSetup agent={agent} page={page} settings={settings} blocked={blocked} />}
    </>}
    {page.next !== null && <Earlier />}
    <div role="log" aria-label="Messages" className="space-y-4">
      {messages.map(message => <Message key={message.id} agent={agent} page={page} message={message} settings={settings} />)}
    </div>
    {page.threads.map(t => t.agentId === agent.agentId && t.audience === "operator" && t.origin === current &&
      <button key={t.id} type="button" className={link} onClick={() => navigate(t.id)}>Open topic: {t.title}</button>)}
    {!topics && <>
      {assignments.map(item => <Assignment key={item.id} agent={agent} item={item} work={work} />)}
      {page.decisions.map(d => d.agentId === agent.agentId && (!d.verdict || d === recentOutcome) && <fieldset key={d.id} disabled={agent.state === "archived" || !!blocked} className="min-w-0">
        <AgentDecision decision={d} hostId={agent.hostId} />
      </fieldset>)}
    </>}
    <div ref={end} className="mt-auto" />
    {agent.state !== "archived" && (!thread || thread.kind === "topic" || thread.kind === "home") && <Composer key={agent.epoch} {...props} />}
  </div>;
}
