import { randomUUID } from "node:crypto";
import { advanceSchedules, checkOutstanding } from "@omp-ui/core/agents/schedule";
import { activity, type AgentStore, type PreparedRoutine } from "@omp-ui/core/agents/store";
import type { Actor, AgentRef, AgentScheduleInput, Command, Receipt } from "@omp-ui/core/agents/types";
import type { RoutineService } from "../routine-service";
import type { AgentSources } from "./sources";
import { reviewTransfer } from "./transfer";

interface ScheduleOptions {
  store: AgentStore;
  now(): number;
  routinesEnabled(): boolean;
  routines?: RoutineService;
  sources?: Pick<AgentSources, "matchesProject">;
}

/** Owned by the admitted agent host. No timer or separate execution path:
 * the coordinator drives this clock and claims its ordinary check rows. */
export class AgentSchedules {
  constructor(private readonly options: ScheduleOptions) {
    const { store, routines } = options;
    if (routines) {
      for (const row of store.db.prepare("SELECT routineId FROM schedules WHERE routineId IS NOT NULL").all()) {
        routines.transfers.retain(String(row.routineId));
      }
    }
  }

  upsertSchedule(ref: AgentRef, itemId: string, value: AgentScheduleInput, expectedRevision: number): Receipt {
    return this.apply({ kind: "operator", id: "operator" }, { requestId: randomUUID(), target: ref, expectedRevision,
      intent: { kind: "manageSchedule", action: "upsert", value, itemId } });
  }

  async submit(actor: Actor, command: Command): Promise<Receipt> {
    return this.apply(actor, command);
  }

  private apply(actor: Actor, command: Command): Receipt {
    const { store, routines, sources } = this.options;
    const prior = store.previous(actor, command);
    if (prior) return prior;
    const { intent, target } = command;
    const now = this.options.now();
    const refuse = (reason: string) => store.reject(actor, command, now, reason);
    if (actor.kind !== "operator" || !actor.id || !target || target.hostId !== store.hostId || intent.kind !== "manageSchedule") {
      return refuse("Authenticated schedule owner required");
    }
    const { itemId, action } = intent;
    if (["pause", "stop", "delete"].includes(action)) return store.apply(actor, command, now);
    if (action !== "unlink" && !this.options.routinesEnabled()) return refuse("Routines disabled");
    const row = store.db.prepare("SELECT routineId,revision FROM schedules WHERE agentId=? AND itemId=?").get(target.agentId, itemId);
    const linking = action === "associate" || (action === "dryRun" && intent.routineId !== undefined);
    const routineId = linking ? intent.routineId : row?.routineId;
    if (!routineId) return store.apply(actor, command, now);
    if (!routines || typeof routineId !== "string") return refuse("Routine owner unavailable");
    // The two stores cannot share a transaction. Never publish a source
    // mutation from inside a savepoint the caller could still roll back.
    if (store.db.isTransaction) throw new Error("Routine transfer requires an independent commit");
    let prepared: PreparedRoutine;
    try {
      if (action === "unlink") {
        if (row?.revision !== command.expectedRevision || checkOutstanding(store.db, itemId)) return store.apply(actor, command, now);
        // A failure before the final release must leave BOTH clocks paused.
        // Keep ownership and the edit revision until the unlink commits.
        store.transaction(() => {
          const parked = store.db.prepare(`UPDATE schedules SET enabled=0,nextAt=NULL WHERE itemId=? AND enabled=1
            AND EXISTS (SELECT 1 FROM agents WHERE id=schedules.agentId AND state!='archived')`).run(itemId);
          if (parked.changes) activity(store.db, target.agentId, now, "schedule:unlink-paused", itemId);
        });
        routines.transfers.prepareUnlink(routineId);
        prepared = { routineId };
      } else {
        prepared = reviewTransfer(store, routines.transfers, sources, target.agentId, itemId, routineId, now,
          linking ? { actor, command } : undefined);
      }
    } catch (error) {
      return refuse(action === "unlink" ? "Cannot restore original disabled; check Routine owner" :
        error instanceof Error ? error.message : "Routine policy unavailable");
    }
    const receipt = store.apply(actor, command, now, prepared);
    if (receipt.status === "accepted" && (action === "associate" || action === "unlink")) {
      // No await or external callback between the durable intent and the
      // in-memory fence. On I/O failure the intent survives a cold boot.
      if (action === "associate") routines.transfers.retain(routineId);
      else routines.transfers.release(routineId);
      routines.publish();
    }
    return receipt;
  }

  /** Also used by the runtime before continuing a check after an await. */
  permits(itemId: string): boolean {
    const { store, routines, sources } = this.options;
    const row = store.db.prepare("SELECT agentId,routineId FROM schedules WHERE itemId=?").get(itemId);
    if (!row) {
      // Event / beforeEvent triggers also require the Routines gate to remain enabled through execution.
      const trigger = store.db.prepare("SELECT 1 FROM agent_job_triggers WHERE itemId=? LIMIT 1").get(itemId);
      if (trigger && !this.options.routinesEnabled()) return false;
      return true;
    }
    if (!this.options.routinesEnabled()) return false;
    if (!row.routineId) return true;
    if (!routines) return false;
    try {
      reviewTransfer(store, routines.transfers, sources, String(row.agentId), itemId, String(row.routineId), this.options.now());
      return true;
    } catch {
      return false;
    }
  }

  tick(now: number): void {
    const { store } = this.options;
    const enabled = this.options.routinesEnabled();
    const denied = new Set<string>();
    if (enabled) {
      const due = store.db.prepare("SELECT itemId FROM schedules WHERE enabled=1 AND routineId IS NOT NULL AND nextAt<=?").all(now);
      for (const row of due) if (!this.permits(String(row.itemId))) denied.add(String(row.itemId));
    }
    store.transaction(() => advanceSchedules(store.db, now, enabled, itemId => !denied.has(itemId)));
  }
}
