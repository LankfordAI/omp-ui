/**
 * The agent's access to one canvas scope, per session. A grant belongs to the
 * live process it was given to and ends with it. Every tool call checks it, so
 * lowering access works at once, before OMP confirms the smaller tool set.
 */
import type { CanvasAccessLevel, CanvasAccessState } from "@omp-ui/core/canvas-tools";
import type { CanvasGrantCheck } from "./canvas-tools";
import type { RpcLiveEntry } from "./live-entry";

export interface CanvasGrantsDeps {
  blockedReason(tabId: string): string | null;
  liveEntry(tabId: string): RpcLiveEntry | null;
  inPlanMode(tabId: string): boolean;
  turnRunning(tabId: string): boolean;
  /** Resolves true once OMP confirms the tool set. */
  setTools(entry: RpcLiveEntry, level: CanvasAccessLevel): Promise<boolean>;
  onAccessChanged(tabId: string, state: CanvasAccessState): void;
  onRevoked(tabId: string): void;
}

interface CanvasGrant {
  readonly entry: RpcLiveEntry;
  sessionId: string | null;
  level: CanvasAccessLevel;
  generation: string;
}

const RANK: Record<CanvasAccessLevel, number> = { off: 0, view: 1, edit: 2 };

function sessionIdOf(entry: RpcLiveEntry): string | null {
  return entry.observedSessionId ?? entry.record.sessionId ?? null;
}

export class CanvasGrants {
  readonly #grants = new Map<string, CanvasGrant>();
  /** The latest `set` per tab. An older one still waiting for OMP must not install its grant. */
  readonly #latestSet = new Map<string, number>();
  #seq = 0;

  constructor(private readonly deps: CanvasGrantsDeps) {}

  state(tabId: string): CanvasAccessState {
    const blockedReason = this.deps.blockedReason(tabId);
    const grant = this.#liveGrant(tabId);
    const level = blockedReason === null && grant !== null ? grant.level : "off";
    return {
      level,
      effectiveLevel: this.#effective(tabId, level),
      blockedReason,
      generation: this.#generation(tabId),
    };
  }

  check(tabId: string, requiresEdit: boolean): CanvasGrantCheck {
    const blocked = this.deps.blockedReason(tabId);
    if (blocked !== null) return { ok: false, reason: blocked };
    const grant = this.#liveGrant(tabId);
    if (grant === null) return { ok: false, reason: "Agent canvas access is Off for this session." };
    if (requiresEdit && this.#effective(tabId, grant.level) !== "edit") {
      return {
        ok: false,
        reason:
          grant.level === "edit"
            ? "Canvas editing is disabled in Plan mode (View only)."
            : "Agent only has View access.",
      };
    }
    return { ok: true, runtimeKey: grant.entry.runtimeKey, generation: grant.generation };
  }

  async set(tabId: string, level: CanvasAccessLevel, expectedGeneration: string): Promise<CanvasAccessState> {
    const refuse = (error: string): CanvasAccessState => ({ ...this.state(tabId), registered: false, error });
    if (expectedGeneration !== "" && expectedGeneration !== this.#generation(tabId)) {
      return refuse("Session state changed; please try again.");
    }
    const entry = this.deps.liveEntry(tabId);
    const increase = RANK[level] > RANK[this.#liveGrant(tabId)?.level ?? "off"];
    if (level !== "off") {
      const blocked = this.deps.blockedReason(tabId);
      if (blocked !== null) return refuse(blocked);
      if (increase && this.deps.turnRunning(tabId)) {
        return refuse("Wait for the current turn to finish before increasing agent canvas access.");
      }
    }
    const seq = ++this.#seq;
    this.#latestSet.set(tabId, seq);
    if (entry === null) {
      this.#revoke(tabId);
      return { ...this.state(tabId), registered: level === "off" };
    }

    const effective = this.#effective(tabId, level);
    const sessionId = sessionIdOf(entry);
    const grant: CanvasGrant = { entry, sessionId, level, generation: `${entry.runtimeKey}:${seq}` };
    if (!increase) {
      if (level === "off") {
        this.#revoke(tabId);
      } else {
        this.#grants.set(tabId, grant);
        this.#changed(tabId);
      }
      const registered = await this.deps.setTools(entry, effective);
      return { ...this.state(tabId), registered };
    }

    // An increase waits for OMP, and holds only if nothing else changed meanwhile.
    const registered = await this.deps.setTools(entry, effective);
    if (this.#latestSet.get(tabId) !== seq) return { ...this.state(tabId), registered: false };
    const blocked = this.deps.blockedReason(tabId);
    const sameSession =
      this.deps.liveEntry(tabId) === entry && (sessionId === null || sessionIdOf(entry) === sessionId);
    if (!registered || !sameSession || blocked !== null) {
      this.#revoke(tabId);
      if (this.deps.liveEntry(tabId) === entry) void this.deps.setTools(entry, "off");
      return refuse(blocked ?? "Could not register canvas tools with the session; access remains Off.");
    }
    this.#grants.set(tabId, { ...grant, sessionId: sessionIdOf(entry), level: effective });
    this.#changed(tabId);
    return { ...this.state(tabId), registered: true };
  }

  /** Ends grants whose session no longer qualifies, and lowers Edit to View in Plan mode. Never raises one. */
  reconcile(): void {
    for (const [tabId, grant] of [...this.#grants]) {
      const { entry } = grant;
      const live = this.deps.liveEntry(tabId) === entry;
      if (!live || this.deps.blockedReason(tabId) !== null) {
        this.#revoke(tabId);
        if (live) void this.deps.setTools(entry, "off");
        continue;
      }
      const effective = this.#effective(tabId, grant.level);
      if (effective === grant.level) continue;
      grant.level = effective;
      grant.generation = `${entry.runtimeKey}:${++this.#seq}`;
      void this.deps.setTools(entry, effective);
      this.#changed(tabId);
    }
  }

  exited(tabId: string, entry: RpcLiveEntry): void {
    if (this.#grants.get(tabId)?.entry === entry) this.#revoke(tabId);
  }

  sessionChanged(tabId: string, entry: RpcLiveEntry, observedSessionId: string): void {
    const grant = this.#grants.get(tabId);
    if (grant?.entry !== entry) return;
    if (grant.sessionId === null) {
      grant.sessionId = observedSessionId;
    } else if (grant.sessionId !== observedSessionId) {
      this.#revoke(tabId);
      void this.deps.setTools(entry, "off");
    }
  }

  #liveGrant(tabId: string): CanvasGrant | null {
    const grant = this.#grants.get(tabId);
    return grant !== undefined && this.deps.liveEntry(tabId) === grant.entry ? grant : null;
  }

  #effective(tabId: string, level: CanvasAccessLevel): CanvasAccessLevel {
    return level === "edit" && this.deps.inPlanMode(tabId) ? "view" : level;
  }

  #generation(tabId: string): string {
    const grant = this.#grants.get(tabId);
    if (grant !== undefined) return grant.generation;
    return `${this.deps.liveEntry(tabId)?.runtimeKey ?? "none"}:0`;
  }

  #revoke(tabId: string): void {
    this.#grants.delete(tabId);
    this.deps.onRevoked(tabId);
    this.#changed(tabId);
  }

  #changed(tabId: string): void {
    this.deps.onAccessChanged(tabId, this.state(tabId));
  }
}
