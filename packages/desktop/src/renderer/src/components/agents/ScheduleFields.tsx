import { useId, useMemo, useState } from "react";
import type { AgentSchedule, AgentScheduleInput } from "@omp-ui/core/agents/types";
import { isValidTimeZone, type PromptSchedule } from "@omp-ui/core/scheduled-prompt";
import { fromDateTimeLocal, toDateTimeLocal } from "../../lib/snooze-until";
import { availableTimeZones, buildSchedule, scheduleDraftOf, weekdayName, type Repeat } from "../routines/routine-format";
import { FIELD } from "../settings/rows";
import { Button } from "../ui";

export const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

export function ScheduleFields({ current, defaultZone, busy, onSubmit }: {
  current?: AgentSchedule;
  defaultZone: string;
  busy: boolean;
  onSubmit(action: "dryRun" | "upsert", value: AgentScheduleInput): Promise<string | null>;
}) {
  const initial = current?.schedule;
  const [draft, setDraft] = useState(() => scheduleDraftOf(initial?.kind === "cron" ? initial.expr : "0 9 * * 1-5"));
  const [once, setOnce] = useState(initial?.kind === "once");
  const [at, setAt] = useState(() => toDateTimeLocal(initial?.kind === "once" ? initial.atMs : Date.now() + 3_600_000));
  const [zone, setZone] = useState(current?.timeZone ?? defaultZone);
  const [enabled, setEnabled] = useState(current?.enabled ?? true);
  const [locked, setLocked] = useState(current?.locked ?? true);
  const [preview, setPreview] = useState<string | null>(null);
  const zonesId = useId();
  const zones = useMemo(() => availableTimeZones([defaultZone]), [defaultZone]);
  const timeZone = once ? (current?.schedule.kind === "once" ? current.timeZone : localZone) : zone.trim();
  const schedule = ((): PromptSchedule | null => {
    if (once) {
      const atMs = initial?.kind === "once" && at === toDateTimeLocal(initial.atMs) ? initial.atMs : fromDateTimeLocal(at);
      return atMs !== null && toDateTimeLocal(atMs) === at ? { kind: "once", atMs } : null;
    }
    if (draft.repeat === "cron" && Object.hasOwn(Object.prototype, draft.expr.trim().toLowerCase())) return null;
    return buildSchedule(draft);
  })();
  const problem = !schedule ? "Enter a valid time or five-field cron expression."
    : schedule.kind === "once" && schedule.atMs <= Date.now() ? "Choose a future time."
    : !/^[A-Za-z][\w+/-]{0,99}$/.test(timeZone) || !isValidTimeZone(timeZone) ? "Enter an IANA time zone, such as Europe/Paris." : null;
  async function submit(action: "dryRun" | "upsert") {
    if (!schedule || problem) return;
    setPreview(await onSubmit(action, { schedule, timeZone, enabled, locked }));
  }
  return (
    <form className="space-y-3" onChange={() => setPreview(null)} onSubmit={event => { event.preventDefault(); void submit("upsert"); }}>
      <fieldset disabled={busy} className="flex min-w-0 flex-wrap gap-3 text-sm">
        <label className="grid min-w-0 flex-1 gap-1">Repeat
          <select className={FIELD} value={once ? "once" : draft.repeat} onChange={e => {
            const repeat = e.target.value as Repeat | "once";
            setOnce(repeat === "once");
            if (repeat !== "once") setDraft({ ...draft, repeat });
          }}>
            <option value="once">Once</option><option value="daily">Daily</option><option value="weekdays">Weekdays</option>
            <option value="weekly">Weekly</option><option value="cron">Cron</option>
          </select>
        </label>
        {once ? (
          <label className="grid min-w-0 gap-1">At ({localZone})
            <input className={FIELD} type="datetime-local" value={at} onChange={e => setAt(e.target.value)} />
          </label>
        ) : draft.repeat === "cron" ? (
          <label className="grid min-w-0 flex-auto gap-1">Cron expression
            <input className={`${FIELD} font-mono`} maxLength={512} spellCheck={false} value={draft.expr} onChange={e => setDraft({ ...draft, expr: e.target.value })} />
          </label>
        ) : (
          <>
            {draft.repeat === "weekly" && <label className="grid gap-1">Day
              <select className={FIELD} value={draft.weekday} onChange={e => setDraft({ ...draft, weekday: Number(e.target.value) })}>
                {[0,1,2,3,4,5,6].map(day => <option key={day} value={day}>{weekdayName(day)}</option>)}
              </select>
            </label>}
            <label className="grid gap-1">Time
              <input className={FIELD} type="time" value={draft.time} onChange={e => setDraft({ ...draft, time: e.target.value })} />
            </label>
          </>
        )}
        {!once && <label className="grid min-w-0 flex-auto gap-1">Time zone
          <input className={FIELD} list={zonesId} value={zone} onChange={e => setZone(e.target.value)} />
          <datalist id={zonesId}>{zones.map(z => <option key={z} value={z} />)}</datalist>
        </label>}
        <div className="flex w-full flex-wrap gap-3">
          <label className="flex items-center gap-2"><input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)} />Enabled</label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={locked} onChange={e => setLocked(e.target.checked)} />Only I can change this schedule</label>
        </div>
      </fieldset>
      <p className="text-xs text-ink-mid">This replaces the item’s automatic check time, even when paused. Missed times won’t run on resume.</p>
      {problem ? <p role="alert" className="text-copper">{problem}</p> : preview && <p role="status" className="text-signal">{preview}</p>}
      <div className="flex flex-wrap gap-2">
        <Button disabled={!!problem || busy} onClick={() => void submit("dryRun")}>Dry run</Button>
        <Button disabled={!!problem || busy} type="submit" variant="solid">Save schedule</Button>
      </div>
    </form>
  );
}
