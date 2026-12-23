// Pure RPC `/loop` wire contract (omp 19.8.7, issue #1872). Zero Node/Electron
// imports so both main (`LoopStatusTracker`) and renderer (`frame-reduction.ts`,
// `LoopChip.tsx`) import the same parser and hibernation predicate.

export type LoopStatus = "waiting" | "running" | "paused";

export type LoopLimit =
  | { kind: "iterations"; initial: number; remaining: number }
  | { kind: "duration"; durationMs: number; deadlineMs: number };

export interface LoopCondition {
  command: string;
  until: boolean;
}

export interface LoopState {
  state: LoopStatus;
  limit?: LoopLimit;
  condition?: LoopCondition;
}

const LOOP_STATUSES: readonly LoopStatus[] = ["waiting", "running", "paused"];

function isLoopStatus(value: unknown): value is LoopStatus {
  return typeof value === "string" && (LOOP_STATUSES as readonly string[]).includes(value);
}

function parseLoopLimit(value: unknown): LoopLimit | undefined {
  if (value === null || typeof value !== "object") return undefined;
  const obj = value as Record<string, unknown>;
  if (obj.kind === "iterations") {
    const initial = obj.initial;
    const remaining = obj.remaining;
    if (
      typeof initial === "number" &&
      Number.isFinite(initial) &&
      typeof remaining === "number" &&
      Number.isFinite(remaining)
    ) {
      return { kind: "iterations", initial, remaining };
    }
    return undefined;
  }
  if (obj.kind === "duration") {
    const durationMs = obj.durationMs;
    const deadlineMs = obj.deadlineMs;
    if (
      typeof durationMs === "number" &&
      Number.isFinite(durationMs) &&
      typeof deadlineMs === "number" &&
      Number.isFinite(deadlineMs)
    ) {
      return { kind: "duration", durationMs, deadlineMs };
    }
    return undefined;
  }
  return undefined;
}

function parseLoopCondition(value: unknown): LoopCondition | undefined {
  if (value === null || typeof value !== "object") return undefined;
  const obj = value as Record<string, unknown>;
  if (typeof obj.command !== "string" || obj.command.trim() === "") return undefined;
  return { command: obj.command, until: obj.until === true };
}

/**
 * Parses `get_state.loop` or `loop_updated.loop`.
 * Returns `null` for an explicit `null` (no active loop), `undefined` when absent or malformed.
 */
export function parseLoopState(value: unknown): LoopState | null | undefined {
  if (value === null) return null;
  if (value === undefined || typeof value !== "object") return undefined;
  const obj = value as Record<string, unknown>;
  if (!isLoopStatus(obj.state)) return undefined;
  const limit = parseLoopLimit(obj.limit);
  const condition = parseLoopCondition(obj.condition);
  return {
    state: obj.state,
    ...(limit !== undefined ? { limit } : {}),
    ...(condition !== undefined ? { condition } : {}),
  };
}

/** Extracts LoopState from `loop_updated` frames and `get_state` responses carrying `loop`. */
export function loopStateFromFrame(frame: unknown): LoopState | null | undefined {
  if (frame === null || typeof frame !== "object") return undefined;
  const rec = frame as Record<string, unknown>;
  if (rec.type === "loop_updated") {
    if (!("loop" in rec)) return undefined;
    return parseLoopState(rec.loop);
  }
  if (rec.type === "response" && rec.command === "get_state" && rec.success === true) {
    const data = rec.data;
    if (data !== null && typeof data === "object" && "loop" in (data as Record<string, unknown>)) {
      return parseLoopState((data as Record<string, unknown>).loop);
    }
  }
  return undefined;
}

/** True when a loop is actively running or waiting to schedule its next iteration (vetoes idle hibernation). */
export function loopWorkLive(state: LoopState | null | undefined): boolean {
  return state?.state === "running" || state?.state === "waiting";
}
