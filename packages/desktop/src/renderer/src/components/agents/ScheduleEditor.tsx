import { useId, useState } from "react";
import type { AgentIntent, AgentSchedule, Receipt } from "@omp-ui/core/agents/types";
import type { RoutineRecord } from "@omp-ui/core/routine";
import { Markdown } from "../Markdown";
import { describeSchedule, formatWhenInZone, isLiveRunOutcome } from "../routines/routine-format";
import { FIELD } from "../settings/rows";
import { Button, Modal } from "../ui";
import { subCard } from "./HomeControls";
import { ScheduleFields } from "./ScheduleFields";
import { ScheduleHistory } from "./ScheduleHistory";
import { useOwnerRoutines, useWorkCommand, WorkLimits, type ItemProps, type ScheduleOwner } from "./ScheduleOwner";

type Command = Extract<AgentIntent, {kind: "manageSchedule"}>;
type Panel = "overview" | "edit" | "transfer" | "history" | "delete" | "unlink" | "run";
type Props = ItemProps & { current?: AgentSchedule; history?: boolean; onClose(): void };

export function cadence(row: AgentSchedule) {
  return row.schedule.kind === "once" ? `Once: ${formatWhenInZone(row.schedule.atMs, row.timeZone)}`
    : `${describeSchedule(row.schedule)} (${row.timeZone})`;
}

function TransferReview({ owner, page, busy, submit }: {
  owner: ScheduleOwner; page: ItemProps["page"]; busy: boolean;
  submit(input: Pick<Command, "action" | "routineId" | "digest">): Promise<Receipt | null>;
}) {
  const [id, setId] = useState("");
  const [review, setReview] = useState<{ receipt: Receipt; source: RoutineRecord } | null>(null);
  const candidates = owner.state?.routines.filter(r => !page.schedules.some(s => s.routineId === r.id)) ?? [];
  const source = candidates.find(r => r.id === id);
  const problem = owner.error || (!owner.state ? "Loading Routines…" : !candidates.length ? "No independent Routines on this host."
    : source?.artifact ? "Artifact refreshes cannot transfer."
    : source?.scripts.pre.trim() || source?.scripts.post.trim() ? "Routines with hooks cannot transfer."
    : owner.state.runs.some(run => run.routineId === id && isLiveRunOutcome(run.outcome)) ? "Wait for this Routine to finish." : null);
  // The digest is authoritative at commit. Also dismiss a displayed diff if
  // the selected source changes while the operator is reading it.
  const receipt = review && review.source === source ? review.receipt : null;
  async function preview() {
    if (!source) return;
    setReview(null);
    const result = await submit({ action: "dryRun", routineId: id });
    if (result) setReview({ receipt: result, source });
  }
  return (
    <div className="space-y-3">
      <label className="grid gap-1">Independent Routine on {owner.state?.machineLabel ?? "this host"}
        <select className={FIELD} disabled={busy} value={id} onChange={e => { setId(e.target.value); setReview(null); }}>
          <option value="">Select a Routine</option>
          {candidates.map(r => <option key={r.id} value={r.id}>{r.name} ({r.destination.projectCwd})</option>)}
        </select>
      </label>
      {problem && <p role="status" className="text-copper">{problem}</p>}
      {source && !problem && (receipt?.reason && /^[a-f0-9]{64}$/.test(receipt.id) ? (
        <section className="space-y-2.5 rounded-lg border border-copper-dim/60 bg-copper-wash/30 p-3">
          <h3 className="font-semibold text-ink">Policy changes for {source.name}</h3>
          <p className="whitespace-pre-wrap text-xs leading-relaxed text-ink-mid">{receipt.reason}</p>
          <Button size="xs" variant="solid" disabled={busy} onClick={() => {
            setReview(null);
            void submit({ action: "associate", routineId: id, digest: receipt.id });
          }}>Confirm transfer</Button>
        </section>
      ) : (
        <>
          {review && <p role="alert">{receipt ? "The host did not return a complete review." : "The Routine changed. Review it again."} Nothing transferred.</p>}
          <Button disabled={busy} onClick={() => void preview()}>Review transfer</Button>
        </>
      ))}
    </div>
  );
}

export function ScheduleEditor({ item, agent, page, current, history, onClose }: Props) {
  const title = useId();
  const owner = useOwnerRoutines(agent.hostId);
  const { send, busy, error } = useWorkCommand(agent);
  const [panel, setPanel] = useState<Panel>(history ? "history" : current ? "overview" : "edit");
  const [status, setStatus] = useState<string | null>(null);
  const [initial] = useState({ id: current?.id, revision: current?.revision, item: item.revision, agent: agent.revision });
  const stale = initial.id !== current?.id || initial.revision !== current?.revision || initial.item !== item.revision || initial.agent !== agent.revision;
  const blocked = owner.blocked ?? (!owner.enabled ? "Routines are off on this host. Scheduled checks and Run now are blocked."
    : agent.state !== "active" ? `Agent ${agent.state}. Resume before scheduling work.`
    : item.state !== "active" ? `Item ${item.state}. Scheduling requires active work.` : null);
  const linked = !!current?.routineId;
  function show(next: Panel) { setStatus(null); setPanel(next); }
  async function submit(input: Omit<Command, "kind" | "itemId">) {
    if (stale || busy) return null;
    setStatus(null);
    const result = await send({ kind: "manageSchedule", itemId: item.id, ...input }, current?.revision ?? 0);
    if (!result || input.action === "dryRun") return result;
    if (input.action === "associate" || input.action === "unlink") void owner.refresh(owner.instanceId);
    if (input.action === "run") {
      setPanel("overview");
      setStatus("Check requested. The next scheduled time hasn’t changed.");
    } else onClose();
    return result;
  }
  if (!owner.host || agent.hostId !== page.hostId || item.agentId !== agent.agentId) return null;
  const canEdit = !blocked && !busy;
  const canStop = !busy && agent.state !== "archived";
  return (
    <Modal onClose={busy ? undefined : onClose} width="w-[36rem]" labelledBy={title} className="flex flex-col text-sm text-ink-mid">
      <header className="shrink-0 border-b border-line px-4 py-3 pr-12">
        <h2 id={title} className="text-base font-semibold text-ink">Schedule for {agent.name}</h2>
        <p className="line-clamp-2 [overflow-wrap:anywhere]">{item.summary}</p>
      </header>
      <div className="min-h-0 space-y-3 overflow-y-auto p-4 [overflow-wrap:anywhere]">
        {current && (
          <div className={`${subCard} space-y-1 text-xs`}>
            <p className="font-semibold text-ink">{cadence(current)}</p>
            <p className="text-ink-dim">
              {!current.enabled ? "Paused" : current.nextAt === null ? "No next run" : `Next: ${formatWhenInZone(current.nextAt, current.timeZone)}`}
              {current.locked && " · Operator locked"}
              {linked && " · Original Routine retained and disabled"}
            </p>
          </div>
        )}
        <WorkLimits agent={agent} page={page} />
        {blocked && <p className="text-xs text-copper">{blocked}</p>}
        {item.result && (
          <div className={`${subCard} text-xs text-ink`}>
            <Markdown text={item.result} compact allowHtmlPlan={false} />
          </div>
        )}
        {stale && !busy && panel !== "history" ? (
          <p role="alert">This work changed. Close and reopen to review the latest version.</p>
        ) : panel === "history" ? (
          <ScheduleHistory agent={agent} page={page} item={item} owner={owner} current={current} />
        ) : panel === "delete" || panel === "unlink" || panel === "run" ? (
          <div className="space-y-2">
            <p>{panel === "delete" ? "Delete this schedule? The responsibility and history remain."
              : panel === "unlink" ? "Return the original Routine to the gallery? Both schedules will stay paused."
              : "Run one check now? This schedule will stay paused."}</p>
            <Button disabled={panel === "run" ? !canEdit : !canStop || (panel === "unlink" && !!owner.blocked)}
              tone={panel === "delete" ? "rose" : "neutral"} onClick={() => void submit({ action: panel })}>
              {panel === "delete" ? "Delete schedule" : panel === "unlink" ? "Unlink and keep paused" : "Run once"}
            </Button>
          </div>
        ) : (
          <>
            {panel === "overview" && current && (
              <div className="flex flex-wrap gap-2">
                <Button size="xs" variant="solid" disabled={!canEdit} onClick={() => current.enabled ? void submit({ action: "run" }) : show("run")}>Run now</Button>
                <Button size="xs" variant="outline" disabled={!canEdit} onClick={async () => setStatus((await submit({ action: "dryRun" }))?.reason ?? null)}>Dry run</Button>
                <Button size="xs" variant="outline" disabled={!canEdit} onClick={() => show("edit")}>Edit schedule</Button>
                {current.enabled ? (
                  <Button size="xs" variant="ghost" disabled={!canStop} onClick={() => void submit({ action: "pause" })}>Pause</Button>
                ) : (
                  <Button size="xs" variant="outline" disabled={!canEdit} onClick={() => void submit({ action: "upsert", value: {
                    schedule: current.schedule, timeZone: current.timeZone, enabled: true, locked: current.locked,
                  } })}>Resume schedule</Button>
                )}
                <Button size="xs" variant="ghost" disabled={!canStop} onClick={() => void submit({ action: "stop" })}>Stop</Button>
                {linked ? (
                  <Button size="xs" variant="ghost" disabled={!canStop || !!owner.blocked} onClick={() => show("unlink")}>Unlink Routine</Button>
                ) : (
                  <Button size="xs" variant="ghost" tone="rose" disabled={!canStop} onClick={() => show("delete")}>Delete</Button>
                )}
              </div>
            )}
            {!blocked && panel === "edit" && <ScheduleFields current={current} defaultZone={agent.timeZone} busy={busy}
              onSubmit={async (action, value) => (await submit({ action, value }))?.reason ?? null} />}
            {!blocked && panel === "transfer" && <TransferReview page={page} owner={owner} busy={busy} submit={submit} />}
          </>
        )}
        {panel === "overview" && current && !current.enabled && <p className="text-xs">Resuming only runs future checks. Missed times won’t run.</p>}
        {status && <p role="status" className="text-signal">{status}</p>}
        {error && <p role="alert" className="text-rose">{error}</p>}
      </div>
      <footer className="flex shrink-0 flex-wrap items-center gap-2 border-t border-line p-3">
        {!history && panel !== "overview" && (current || panel !== "edit") && <Button disabled={busy} onClick={() => show(current ? "overview" : "edit")}>Back</Button>}
        {!stale && !linked && !blocked && (panel === "overview" || (!current && panel === "edit")) &&
          <Button disabled={busy} onClick={() => show("transfer")}>Transfer Routine</Button>}
        {panel !== "history" && <Button disabled={busy} onClick={() => show("history")}>History</Button>}
        <Button disabled={busy} className="ml-auto" variant="ghost" onClick={onClose}>Close</Button>
      </footer>
    </Modal>
  );
}
