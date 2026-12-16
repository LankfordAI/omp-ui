import { useState } from "react";
import type { AgentSummary, Knowledge, KnowledgeKind } from "@omp-ui/core/agents/types";
import { Button, Chip, Switch } from "../ui";
import { byteLength, ConfirmAction, field, heading, hint, row, useHomeAction, when, type HomeProps } from "./HomeControls";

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
  return <form className="space-y-3" onSubmit={async e => {
    e.preventDefault();
    if (disabled || !title.trim() || !text.trim() || problem) return;
    const receipt = await run({ kind: "editKnowledge", ...(initial && { id: initial.id }), knowledgeKind: kind, title: title.trim(), text, enabled }, initial?.revision ?? 0);
    if (receipt) close();
  }}>
    {!skill && <label className="block">Type<select className={field} value={kind} onChange={e => setKind(e.target.value as KnowledgeKind)}>
      <option value="fact">Fact</option><option value="draft">Draft</option><option value="instruction">Instruction</option>
    </select></label>}
    <label className="block">Title<input required className={field} value={title} onChange={e => setTitle(e.target.value)} /></label>
    <label className="block">{skill ? "Procedure" : "Content"}<textarea required rows={6} className={field} value={text} onChange={e => setText(e.target.value)} /></label>
    <div className={row}><Switch label="Enabled" on={enabled} onChange={setEnabled} />Enabled</div>
    {problem && <p role="alert" className="text-copper">{problem}</p>}
    <div className={row}>
      <Button type="submit" variant="solid" disabled={disabled || !title.trim() || !text.trim() || !!problem}>Save {skill ? "skill" : "memory"}</Button>
      <Button onClick={close}>Cancel</Button>{feedback}
    </div>
  </form>;
}

function Revision({ value, current, agent }: { value: Knowledge; current: Knowledge; agent: AgentSummary }) {
  const { disabled, feedback, run } = useHomeAction(agent);
  const describe = (v: Knowledge) => `${v.title} (${labels[v.kind]}, ${v.enabled ? "enabled" : "disabled"})`;
  return <details className="my-2 border-l-2 border-line-strong pl-3">
    <summary className="cursor-pointer py-1">Version {value.revision}, {when(value.updatedAt)}</summary>
    <div className="mb-2 select-text whitespace-pre-wrap">
      {describe(value) !== describe(current) && <><del className="block text-rose">{describe(current)}</del><ins className="block text-signal">{describe(value)}</ins></>}
      {value.text === current.text ? <p>Content unchanged.</p> : <>
        <p className={hint}>Current</p><del className="block bg-rose-wash p-2 text-rose no-underline">{current.text}</del>
        <p className={hint}>After reverting</p><ins className="block bg-signal-wash p-2 text-signal no-underline">{value.text}</ins>
      </>}
    </div>
    <Button disabled={disabled} onClick={() => void run({ kind: "revert", id: current.id, version: value.revision }, current.revision)}>Revert to version {value.revision}</Button>
    {feedback}
  </details>;
}

function Entry({ agent, page, value }: HomeProps & { value: Knowledge }) {
  const { disabled, feedback, run } = useHomeAction(agent);
  const [editing, setEditing] = useState(false);
  const versions = page.versions.filter(v => v.agentId === agent.agentId && v.id === value.id);
  if (editing) return <div className="py-4"><Editor agent={agent} initial={value} skill={value.kind === "skill"} close={() => setEditing(false)} /></div>;
  return <article className="space-y-2 py-4">
    <div className={row}>
      <h4 className="flex-1 font-semibold text-ink">{value.title}</h4>
      <Chip>{labels[value.kind]}</Chip>
      <Switch label={`Enable ${value.title}`} on={value.enabled} disabled={disabled} onChange={enabled => void run({
        kind: "editKnowledge", id: value.id, knowledgeKind: value.kind, title: value.title, text: value.text, enabled,
      }, value.revision)} />
    </div>
    <p className="select-text whitespace-pre-wrap text-ink-mid">{value.text}</p>
    <div className={row}>
      <span className="mr-auto text-xs text-ink-faint">Version {value.revision}, {when(value.updatedAt)}</span>
      <Button disabled={disabled} onClick={() => setEditing(true)}>Edit</Button>
      <ConfirmAction label="Forget" disabled={disabled} message="Delete this entry and all its versions? Conversation transcripts and unrelated reminders are kept."
        onConfirm={() => run({ kind: "forget", id: value.id }, value.revision)} />
    </div>
    {feedback}
    {versions.length > 0 && <details><summary className="cursor-pointer py-1 text-iris">Version history</summary>
      {versions.map(v => <Revision agent={agent} key={v.revision} value={v} current={value} />)}
    </details>}
  </article>;
}

export function HomeKnowledge({ agent, page, skill }: HomeProps & { skill: boolean }) {
  const [adding, setAdding] = useState(false);
  const entries = page.knowledge.filter(k => k.agentId === agent.agentId && (k.kind === "skill") === skill);
  return <section className="space-y-3">
    <div className={row}>
      <h3 className={`${heading} mr-auto`}>{skill ? "Private skills" : "Memory"}</h3>
      {!adding && <Button variant="solid" disabled={agent.state === "archived"} onClick={() => setAdding(true)}>Add {skill ? "skill" : "memory"}</Button>}
    </div>
    <p className={hint}>{skill ? "Plain-text procedures for this agent. Skills don’t install tools or grant access." : "Facts, drafts and instructions are private to this agent."}
      {!agent.learning && " Learning is off. You can still make changes here."}</p>
    {adding && <Editor agent={agent} skill={skill} close={() => setAdding(false)} />}
    <div className="divide-y divide-line">{entries.map(value => <Entry key={`${value.id}:${value.revision}`} agent={agent} page={page} value={value} />)}</div>
    {!adding && !entries.length && <p className={hint}>{skill ? "Add a procedure to teach a repeatable task." : "Add a preference or fact to remember for later."}</p>}
  </section>;
}
