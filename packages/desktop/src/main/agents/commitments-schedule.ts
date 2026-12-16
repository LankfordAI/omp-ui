import { randomUUID } from "node:crypto";
import { checkOutstanding, nextAgentRun, saveSchedule } from "@omp-ui/core/agents/schedule";
import { activity, type AgentStore } from "@omp-ui/core/agents/store";
import type { Execution } from "@omp-ui/core/agents/types";
import type { ToolIntent } from "@omp-ui/core/agents/tools";
import { isValidCron, nextRunAfter, normalizeCronExpr } from "@omp-ui/core/scheduled-prompt";

export function scheduleBlock(store: AgentStore, agentId: string, routines: boolean): string | null {
  if (!routines) return "Routines disabled";
  const row = store.db.prepare(`SELECT state,dailyMicroUsd>0 OR (dailyCalls>0 AND dailyTokens>0) AS budget
    FROM agents WHERE id=? AND hostId=?`).get(agentId, store.hostId);
  if (row?.state !== "active") return "Agent not active";
  return row.budget ? null : "Set an autonomous budget first";
}

// Check the whole civil-day pattern, including the wrap to the next day.
// Checking just the first two actual fires misses clustered lists and steps.
function cadence(raw: string, dailyCalls: number): string {
  if (Buffer.byteLength(raw) > 512 || Object.hasOwn(Object.prototype, raw.trim().toLowerCase()) || !isValidCron(raw)) {
    throw new Error("Expected a valid five-field cron schedule");
  }
  const expr = normalizeCronExpr(raw);
  const [minutes, hours] = expr.split(/\s+/);
  const pattern = { kind: "cron", expr: `${minutes} ${hours} * * *` } as const;
  const day = 86_400_000;
  let previous = nextRunAfter(pattern, "UTC", -1)!;
  let calls = 0;
  while (previous < day) {
    const next = nextRunAfter(pattern, "UTC", previous)!;
    calls++;
    if (next - previous < 900_000 || (dailyCalls && calls > dailyCalls)) throw new Error("Schedule exceeds automatic limits");
    previous = next;
  }
  return expr;
}

/** Trusted direct turn only. No operator impersonation, Routine transfer,
 * re-arming a one-off, replacing a pending check or changing its audience. */
export function planSchedule(store: AgentStore, run: Execution, intent: Extract<ToolIntent, { kind: "schedule" }>,
  routines: boolean, now: number): string {
  const { db } = store;
  const { agentId } = run;
  const { itemId } = intent;
  const block = scheduleBlock(store, agentId, routines);
  if (block) throw new Error(block);
  // Active is not proof of acceptance: decision envelopes can also be active.
  // The owner retains item activity for the entire life of open work. A
  // deletion is a veto until an operator explicitly creates a new clock.
  const item = db.prepare(`SELECT s.id,coalesce(s.timeZone,a.timeZone) AS zone,a.dailyCalls
    FROM items i JOIN agents a ON a.id=i.agentId JOIN schedule_turns t ON t.executionId=?
    LEFT JOIN schedules s ON s.itemId=i.id
    WHERE i.id=? AND i.agentId=? AND i.state='active' AND i.dueAt IS NULL
      AND EXISTS (SELECT 1 FROM activity h WHERE h.agentId=i.agentId AND h.itemId=i.id AND h.seq<=t.seq
        AND h.event IN ('manageItem:assign','manageItem:accept'))
      AND NOT EXISTS (SELECT 1 FROM activity h WHERE h.agentId=i.agentId AND h.seq>t.seq
        AND (h.itemId=i.id OR h.event IN ('pause','resume')))
      AND ((s.id IS NULL AND NOT EXISTS (SELECT 1 FROM activity h WHERE h.agentId=i.agentId AND h.itemId=i.id
        AND h.event='manageSchedule:delete')) OR (s.enabled=1 AND s.locked=0 AND s.routineId IS NULL
        AND s.nextAt IS NOT NULL AND json_extract(s.schedule,'$.kind')='cron'))`)
    .get(run.id, itemId, agentId);
  if (!item || checkOutstanding(db, itemId)) throw new Error("Schedule unavailable or changed; ask the operator");
  const expr = cadence(intent.schedule, Number(item.dailyCalls));
  const schedule = { kind: "cron", expr } as const;
  const timeZone = String(item.zone);
  const next = nextAgentRun(schedule, timeZone, now);
  if (next === null) throw new Error("No future occurrence");
  const id = item.id ? String(item.id) : randomUUID();
  saveSchedule(db, id, agentId, itemId, { schedule, timeZone, enabled: true, locked: false }, next);
  activity(db, agentId, now, "schedule:planned", itemId);
  return `Scheduled ${itemId}: ${expr} (${timeZone}). Next: ${new Date(next).toISOString()}.`;
}
