import { useState } from "react";
import type { AgentSummary, Knowledge, KnowledgeKind } from "@omp-ui/core/agents/types";
import { Markdown } from "../Markdown";
import { Button, Chip, IconSearch, Switch } from "../ui";
import { byteLength, compactField, ConfirmAction, field, heading, hint, row, sectionCard, subCard, useHomeAction, when, type HomeProps } from "./HomeControls";

const labels = { fact: "Fact", draft: "Draft", instruction: "Instruction", skill: "Skill" };

function Editor({ agent, initial, skill, close }: {
  agent: AgentSummary; initial?: Knowledge; skill: boolean; close: () => void;
}) {
  const { disabled, feedback, run } = useHomeAction(agent);
  const [title, setTitle] = useState(initial?.title ?? "");
  const [text, setText] = useState(initial?.text ?? "");
  const [kind, setKind] = useState<KnowledgeKind>(initial?.kind ?? (skill ? "skill" : "fact"));
  const [enabled, setEnabled] = useState(initial?.enabled ?? true);
  const problem = byteLength(title) > 1024 ? "Use a shorter title."
    : byteLength(text) > 65536 ? "Shorten this entry to 64 KiB or less."
    : kind === "instruction" && Array.from(text).length > 20000 ? "Instructions can be at most 20,000 characters." : null;
  return (
    <form
      className={`${sectionCard} space-y-3 text-xs`}
      onSubmit={async e => {
        e.preventDefault();
        if (disabled || !title.trim() || !text.trim() || problem) return;
        const receipt = await run({ kind: "editKnowledge", ...(initial && { id: initial.id }), knowledgeKind: kind, title: title.trim(), text, enabled }, initial?.revision ?? 0);
        if (receipt) close();
      }}
    >
      {!skill && (
        <label className="block font-medium text-ink-mid">
          Type
          <select className={field} value={kind} onChange={e => setKind(e.target.value as KnowledgeKind)}>
            <option value="fact">Fact</option>
            <option value="draft">Draft</option>
            <option value="instruction">Instruction</option>
          </select>
        </label>
      )}
      <label className="block font-medium text-ink-mid">
        Title
        <input required className={field} value={title} onChange={e => setTitle(e.target.value)} />
      </label>
      <label className="block font-medium text-ink-mid">
        {skill ? "Procedure" : "Content"}
        <textarea required rows={6} className={field} value={text} onChange={e => setText(e.target.value)} />
      </label>
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium text-ink-mid">Enabled</span>
        <Switch label="Enabled" on={enabled} onChange={setEnabled} />
      </div>
      {problem && <p role="alert" className="text-copper">{problem}</p>}
      <div className={row}>
        <Button type="submit" size="xs" variant="solid" disabled={disabled || !title.trim() || !text.trim() || !!problem}>
          Save {skill ? "skill" : "memory"}
        </Button>
        <Button size="xs" variant="ghost" onClick={close}>Cancel</Button>
        {feedback}
      </div>
    </form>
  );
}

function Revision({ value, current, agent }: { value: Knowledge; current: Knowledge; agent: AgentSummary }) {
  const { disabled, feedback, run } = useHomeAction(agent);
  const describe = (v: Knowledge) => `${v.title} (${labels[v.kind]}, ${v.enabled ? "enabled" : "disabled"})`;
  return (
    <details className="my-2 rounded-md border border-line-soft bg-sunken/60 px-2.5 py-1.5 text-xs">
      <summary className="cursor-pointer py-0.5 font-medium text-ink-mid hover:text-ink">
        Version {value.revision}, {when(value.updatedAt)}
      </summary>
      <div className="my-2 space-y-1.5 select-text whitespace-pre-wrap">
        {describe(value) !== describe(current) && (
          <>
            <del className="block text-rose">{describe(current)}</del>
            <ins className="block text-signal">{describe(value)}</ins>
          </>
        )}
        {value.text === current.text ? (
          <p className="text-ink-dim">Content unchanged.</p>
        ) : (
          <>
            <p className={hint}>Current</p>
            <del className="block rounded bg-rose-wash/50 p-2 text-rose no-underline">{current.text}</del>
            <p className={hint}>After reverting</p>
            <ins className="block rounded bg-signal-wash/50 p-2 text-signal no-underline">{value.text}</ins>
          </>
        )}
      </div>
      <div className={row}>
        <Button size="xs" disabled={disabled} onClick={() => void run({ kind: "revert", id: current.id, version: value.revision }, current.revision)}>
          Revert to version {value.revision}
        </Button>
        {feedback}
      </div>
    </details>
  );
}

function Entry({ agent, page, value }: HomeProps & { value: Knowledge }) {
  const { disabled, feedback, run } = useHomeAction(agent);
  const [editing, setEditing] = useState(false);
  const versions = page.versions.filter(v => v.agentId === agent.agentId && v.id === value.id);
  if (editing) return <Editor agent={agent} initial={value} skill={value.kind === "skill"} close={() => setEditing(false)} />;
  return (
    <article className={`${sectionCard} space-y-2.5`}>
      <div className={row}>
        <h4 className="min-w-0 flex-1 truncate text-xs font-semibold text-ink">{value.title}</h4>
        <Chip>{labels[value.kind]}</Chip>
        <Switch
          label={`Enable ${value.title}`}
          on={value.enabled}
          disabled={disabled}
          onChange={enabled => void run({
            kind: "editKnowledge", id: value.id, knowledgeKind: value.kind, title: value.title, text: value.text, enabled,
          }, value.revision)}
        />
      </div>
      <div className={`${subCard} select-text text-xs text-ink-mid`}>
        <Markdown text={value.text} compact allowHtmlPlan={false} />
      </div>
      <div className={row}>
        <span className="mr-auto text-[11px] tabular-nums text-ink-faint">Version {value.revision}, {when(value.updatedAt)}</span>
        <Button size="xs" variant="ghost" disabled={disabled} onClick={() => setEditing(true)}>Edit</Button>
        <ConfirmAction
          label="Forget"
          disabled={disabled}
          message="Delete this entry and all its versions? Conversation transcripts and unrelated reminders are kept."
          onConfirm={() => run({ kind: "forget", id: value.id }, value.revision)}
        />
      </div>
      {feedback}
      {versions.length > 0 && (
        <details className="border-t border-line-soft pt-2 text-xs">
          <summary className="cursor-pointer py-0.5 font-medium text-iris hover:underline">
            Version history ({versions.length})
          </summary>
          {versions.map(v => <Revision agent={agent} key={v.revision} value={v} current={value} />)}
        </details>
      )}
    </article>
  );
}

export function HomeKnowledge({ agent, page, skill }: HomeProps & { skill: boolean }) {
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState("");
  const entries = page.knowledge.filter(k => k.agentId === agent.agentId && (k.kind === "skill") === skill);
  const term = query.trim().toLowerCase();
  const visible = term
    ? entries.filter(k => k.title.toLowerCase().includes(term) || k.text.toLowerCase().includes(term))
    : entries;

  return (
    <section className="space-y-3">
      <div className={row}>
        <h3 className={`${heading} mr-auto`}>{skill ? "Private skills" : "Memory"}</h3>
        {!adding && (
          <Button size="xs" variant="solid" disabled={agent.state === "archived"} onClick={() => setAdding(true)}>
            Add {skill ? "skill" : "memory"}
          </Button>
        )}
      </div>
      <p className={hint}>
        {skill
          ? "Plain-text procedures for this agent. Skills don’t install tools or grant access."
          : "Facts, drafts, and instructions private to this agent."}
        {!agent.learning && " Learning is off. You can still make changes here."}
      </p>
      {entries.length >= 4 && !adding && (
        <div className="relative">
          <IconSearch className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-faint" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={skill ? "Filter skills…" : "Filter memory…"}
            aria-label={skill ? "Filter skills" : "Filter memory"}
            className={`${compactField} w-full pl-7`}
          />
        </div>
      )}
      {adding && <Editor agent={agent} skill={skill} close={() => setAdding(false)} />}
      <div className="space-y-2.5">
        {visible.map(value => <Entry key={`${value.id}:${value.revision}`} agent={agent} page={page} value={value} />)}
      </div>
      {!adding && !visible.length && (
        <div className="rounded-lg border border-dashed border-line px-3 py-6 text-center text-xs text-ink-dim">
          {entries.length > 0
            ? "No entries match your filter."
            : skill
              ? "Add a procedure to teach a repeatable task."
              : "Add a preference or fact to remember for later."}
        </div>
      )}
    </section>
  );
}
