import { lstatSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { canonicalCheckoutKey, type RoutineInput, type RoutineRecord } from "@omp-ui/core";
import { AGENT_SCHEMA_VERSION } from "@omp-ui/core/agents/store";
import type { RoutineServiceDeps } from "../routine-service";

const linked = "Routine is linked to an agent";

// The normal duplicate command strips identity, changes the name and resets
// review timestamps. Match the responsibility, not those presentation fields.
function sameResponsibility(a: RoutineInput, b: RoutineInput): boolean {
  return canonicalCheckoutKey(a.destination.projectCwd) === canonicalCheckoutKey(b.destination.projectCwd) &&
    a.instructions.normalize("NFKC").trim().replace(/\s+/g, " ") === b.instructions.normalize("NFKC").trim().replace(/\s+/g, " ");
}

// Read the committed transfer intents before the ordinary clock can run, even
// when Agents is disabled. Never create the agent directory or database here.
function loadLinked(registryDir: string): Set<string> {
  const dir = join(registryDir, "agents");
  const file = join(dir, "state.sqlite");
  const directory = lstatSync(dir, { throwIfNoEntry: false });
  if (!directory) return new Set();
  if (!directory.isDirectory()) throw new Error("Invalid agent directory");
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return new Set();
  if (!stat.isFile() || stat.nlink !== 1 || (process.getuid && stat.uid !== process.getuid())) {
    throw new Error("Invalid agent storage");
  }
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec("PRAGMA trusted_schema=OFF");
    const userVersion = Number(db.prepare("PRAGMA user_version").get()?.user_version);
    if (!Number.isInteger(userVersion) || userVersion < 1 || userVersion > AGENT_SCHEMA_VERSION ||
        db.prepare("PRAGMA quick_check").get()?.quick_check !== "ok") throw new Error("Agent storage unavailable");
    return new Set(db.prepare("SELECT routineId FROM schedules WHERE routineId IS NOT NULL").all().map(r => String(r.routineId)));
  } finally {
    db.close();
  }
}

/** Host-private bridge. No mutation or run through an ordinary Routine route
 * can bypass this fence. The sole durable owner marker lives on schedules. */
export class TransferFence {
  private readonly ids = new Set<string>();
  private unavailable = false;
  private readonly incomplete = new Set<string>();
  // An edit awaiting catalog review may not cross a transfer AND unlink.
  private readonly generations = new Map<string, number>();

  constructor(private readonly deps: RoutineServiceDeps, private readonly busy: (source: RoutineRecord) => boolean) {
    if (!deps.agentRegistryDir) return;
    try {
      for (const id of loadLinked(deps.agentRegistryDir)) this.retain(id);
    } catch {
      // Never guess which clocks are safe when the transfer journal cannot be read.
      this.unavailable = true;
      console.warn("[routines] Agent transfer state unavailable; clock and changes blocked");
    }
  }

  hidden(id: string): boolean { return this.ids.has(id); }

  blocked(id: string): boolean {
    if (this.unavailable || this.ids.has(id)) return true;
    if (!this.ids.size) return false;
    const input = this.deps.store.get(id);
    return !!input && this.duplicate(input);
  }

  private duplicate(input: RoutineInput): boolean {
    for (const id of this.ids) {
      const original = this.deps.store.get(id);
      if (original && sameResponsibility(input, original)) return true;
    }
    return false;
  }

  assertIndependent(id?: string, input?: RoutineInput, before?: number): number {
    if (this.unavailable) throw new Error("Agent transfer state unavailable");
    const generation = id ? this.generations.get(id) ?? 0 : 0;
    if ((id && this.ids.has(id)) || (before !== undefined && generation !== before)) throw new Error(linked);
    if (input && this.duplicate(input)) throw new Error("Cannot duplicate a linked Routine");
    return generation;
  }

  source(id: string, associated: boolean) {
    const record = this.deps.store.get(id);
    if (!record || this.unavailable || this.incomplete.has(id) || !this.deps.isEnabled() || !this.deps.hasProject(record.destination.projectCwd)) {
      throw new Error("Routine or Project unavailable on this host");
    }
    if (this.ids.has(id) !== associated || (associated && record.enabled)) throw new Error("Routine ownership changed");
    if (this.busy(record)) throw new Error("Routine has an active run");
    if (!associated && this.deps.store.list().some(r => r.id !== id && sameResponsibility(r, record) &&
      (r.enabled || this.ids.has(r.id) || this.busy(r)))) throw new Error("Duplicate Routine already active or linked");
    return { record, maxUsd: record.spend.maxUsd ?? this.deps.defaultMaxCostUsd() };
  }

  /** Called only after persisting the paused agent intent, or on recovery. */
  retain(id: string): void {
    if (!this.ids.has(id)) {
      this.ids.add(id);
      this.generations.set(id, (this.generations.get(id) ?? 0) + 1);
    }
    const source = this.deps.store.get(id);
    if (source && (source.enabled || source.nextRunAtMs !== null || this.incomplete.has(id))) {
      this.incomplete.add(id);
      this.deps.store.update(id, { enabled: false, nextRunAtMs: null });
      this.incomplete.delete(id);
    }
  }

  /** A completed link already has a durable disabled source. Only an
   * interrupted (and therefore paused) link may still need a source write. */
  prepareUnlink(id: string): void {
    if (!this.ids.has(id) || this.unavailable) throw new Error("Routine ownership unavailable");
    const source = this.deps.store.get(id);
    if (!source || this.busy(source)) throw new Error("Routine unavailable or busy");
    if (source.enabled || source.nextRunAtMs !== null || this.incomplete.has(id)) this.retain(id);
  }

  release(id: string): void {
    this.ids.delete(id);
    this.incomplete.delete(id);
  }
}
