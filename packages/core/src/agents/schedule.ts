import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { isValidTimeZone, nextRunAfter, SCHEDULED_PROMPT_LATE_MS, type PromptSchedule } from "../scheduled-prompt";
import { activity, enqueue } from "./store-execution";
import { canonical } from "./store-receipt";
import type { Actor, AgentScheduleInput } from "./types";

const MINUTE = 60_000;
const DAY = 1440 * MINUTE;
const formatters = new Map<string, Intl.DateTimeFormat>();

// Use the shared cron evaluator on the civil calendar, then resolve that minute
// to an instant. Running cron directly in the zone loses the intended minute in
// a gap and can select the second copy of a repeated hour in easterly zones.
function civil(at: number, zone: string): number {
  if (zone === "UTC") return Math.floor(at / MINUTE) * MINUTE;
  let formatter = formatters.get(zone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23",
      year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" });
    formatters.set(zone, formatter);
  }
  const parts: Record<string, number> = {};
  for (const p of formatter.formatToParts(at)) if (p.type !== "literal") parts[p.type] = Number(p.value);
  return Date.UTC(parts.year!, parts.month! - 1, parts.day!, parts.hour!, parts.minute!);
}

function offset(at: number, zone: string): number {
  return civil(at, zone) - at;
}

// Both endpoints are minute-aligned and straddle one offset change. This also
// handles half-hour transitions and date-line gaps without assuming a DST size.
function transition(lo: number, hi: number, zone: string, before: number): number {
  while (hi - lo > MINUTE) {
    const mid = lo + Math.floor((hi - lo) / (2 * MINUTE)) * MINUTE;
    if (offset(mid, zone) === before) lo = mid;
    else hi = mid;
  }
  return hi;
}

export function nextAgentRun(schedule: PromptSchedule, zone: string, after: number): number | null {
  if (!isValidTimeZone(zone)) return null;
  if (schedule.kind === "once" || zone === "UTC") return nextRunAfter(schedule, zone, after);
  const minute = Math.floor(after / MINUTE) * MINUTE;
  let cursor = civil(minute, zone);
  const before = offset(minute - DAY, zone);
  if (cursor - minute < before) {
    // Once the clock has rolled back, the entire first pass has elapsed.
    const fold = transition(minute - DAY, minute, zone, before);
    cursor = Math.max(cursor, fold + before - MINUTE);
  }
  const intended = nextRunAfter(schedule, "UTC", cursor);
  if (intended === null) return null;
  const initial = offset(intended - DAY, zone);
  const first = intended - initial;
  const actual = offset(first, zone);
  if (initial === actual) return first;
  const second = intended - actual;
  if (offset(second, zone) === actual) return second;
  // Neither offset names the missing minute. Fire at the transition, not at
  // the same minute number in the following hour.
  return transition(second, first, zone, initial);
}

function slot(schedule: PromptSchedule, zone: string, due: number): string {
  const wall = civil(due, zone);
  const previous = civil(due - MINUTE, zone);
  // Several cron matches in a gap (and even a match exactly at the end of the
  // gap) collapse onto a single instant. Keep the earliest intended slot.
  const intended = schedule.kind === "cron" && wall - previous > MINUTE
    ? nextRunAfter(schedule, "UTC", previous) ?? wall : wall;
  return new Date(intended).toISOString().slice(0, 16);
}

// Both writers have already checked authority and the current clock inside
// the owner transaction. An item has exactly one automatic wake-up path.
export function saveSchedule(db: DatabaseSync, id: string, agentId: string, itemId: string,
  value: AgentScheduleInput, next: number | null): void {
  db.prepare(`INSERT INTO schedules(id,agentId,itemId,schedule,timeZone,enabled,locked,nextAt) VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(itemId) DO UPDATE SET schedule=excluded.schedule,timeZone=excluded.timeZone,enabled=excluded.enabled,
    locked=excluded.locked,nextAt=excluded.nextAt,revision=revision+1`).run(id, agentId, itemId,
      canonical(value.schedule), value.timeZone, Number(value.enabled), Number(value.locked), value.enabled ? next : null);
  db.prepare("UPDATE items SET nextCheck=NULL WHERE id=?").run(itemId);
}

export function checkOutstanding(db: DatabaseSync, itemId: string): boolean {
  return !!db.prepare(`SELECT 1 FROM executions WHERE itemId=? AND status IN
    ('prepared','running','recorded','pending','unknown')`).get(itemId);
}

export function enqueueSchedule(db: DatabaseSync, actor: Actor, agentId: string, epoch: number, homeId: string,
  summary: string, now: number, itemId: string, scheduleId: string, revision: number, localSlot = `manual:${randomUUID()}`): string {
  const id = enqueue(db, actor, agentId, epoch, homeId, summary, now, itemId);
  db.prepare("UPDATE executions SET scheduleId=?,scheduleRevision=?,slot=? WHERE id=?").run(scheduleId, revision, localSlot, id);
  return id;
}

// Inside the owner's single transaction. A parked clock is enabled with no
// nextAt. Keep this marker across shutdown so gate-off time is never replayed.
export function advanceSchedules(db: DatabaseSync, now: number, enabled: boolean, permitted: (itemId: string) => boolean): void {
  if (!enabled) {
    // Never let previously admitted manual/automatic checks escape from
    // claimDue after the gate closes, including across a process restart.
    db.exec(`UPDATE executions SET status='cancelled' WHERE status='prepared' AND scheduleId IS NOT NULL`);
    const parked = db.prepare(`UPDATE schedules SET nextAt=NULL WHERE enabled=1 AND nextAt IS NOT NULL
      RETURNING agentId,itemId`).all();
    for (const row of parked) activity(db, String(row.agentId), now, "schedule:routines-disabled", String(row.itemId));
    return;
  }
  // A previously prepared report can also expire while the host is down,
  // even if its schedule has already advanced. A condition remains useful:
  // its deadline is often precisely when a missing reply can be checked.
  const cutoff = now - SCHEDULED_PROMPT_LATE_MS;
  const expired = db.prepare(`UPDATE executions SET status='cancelled' WHERE status='prepared' AND scheduleId IS NOT NULL
    AND slot NOT LIKE 'manual:%' AND EXISTS (SELECT 1 FROM items i WHERE i.id=executions.itemId AND i.condition IS NULL AND i.dueAt<?)
    RETURNING agentId,itemId`).all(cutoff);
  for (const row of expired) activity(db, String(row.agentId), now, "schedule:obsolete", String(row.itemId));
  const rows = db.prepare(`SELECT s.id,s.revision,s.schedule,s.timeZone,s.nextAt,s.agentId,s.itemId,s.routineId,
      a.epoch,a.homeId,i.summary,i.quote,i.dueAt,i.condition,i.state
    FROM schedules s JOIN agents a ON a.id=s.agentId JOIN items i ON i.id=s.itemId
    WHERE s.enabled=1 AND (s.nextAt<=? OR s.nextAt IS NULL) AND a.state='active'
      AND i.state NOT IN ('paused','resolved','dismissed')`).all(now);
  for (const row of rows) {
    const id = String(row.id);
    const agentId = String(row.agentId);
    const itemId = String(row.itemId);
    const revision = Number(row.revision);
    const zone = String(row.timeZone);
    const schedule: PromptSchedule = JSON.parse(String(row.schedule));
    const next = nextAgentRun(schedule, zone, now);
    db.prepare("UPDATE schedules SET nextAt=?,enabled=? WHERE id=?").run(next, Number(next !== null), id);
    let event: string;
    if (row.nextAt === null) {
      event = next === null ? "overdue" : "resumed";
    } else if (row.state !== "active" || checkOutstanding(db, itemId)) {
      event = "skipped";
    } else if (row.routineId && !permitted(itemId)) {
      db.prepare("UPDATE schedules SET nextAt=NULL,enabled=0,revision=revision+1 WHERE id=?").run(id);
      event = "policy-blocked";
    } else if (row.condition === null && row.dueAt !== null && Number(row.dueAt) < cutoff) {
      event = "obsolete";
    } else {
      const due = Number(row.nextAt);
      const local = slot(schedule, zone, due);
      if (db.prepare("SELECT 1 FROM executions WHERE scheduleId=? AND scheduleRevision=? AND slot=?").get(id, revision, local)) {
        event = "skipped";
      } else {
        // Only installed template jobs store their rendered task in `quote`; ordinary assignments
        // store optional source quotes there and MUST keep executing `summary` as their instruction.
        const isInstalled = !!db.prepare("SELECT 1 FROM agent_installs WHERE itemId=? AND stage='active' LIMIT 1").get(itemId);
        const taskText = isInstalled ? (String(row.quote || "").trim() || String(row.summary)) : String(row.summary);
        enqueueSchedule(db, { kind: "system", id }, agentId, Number(row.epoch), String(row.homeId), taskText,
          now, itemId, id, revision, local);
        event = "due";
      }
    }
    activity(db, agentId, now, `schedule:${event}`, itemId);
  }
}
