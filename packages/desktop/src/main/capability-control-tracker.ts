import {
  booleanMapEquals,
  capabilityOverrideMessage,
  capabilityToolMutationMessage,
  normalizeControlFrame,
  type CapabilityOverrideRequest,
  type CapabilityOverrideStatus,
  type CapabilitySnapshot,
  type CapabilityToolMutationRequest,
  type Registry,
  type RpcFrame,
  type SetSessionToolEnabledResult,
} from "@omp-ui/core";
import type { FrameObserver } from "./frame-observer";
import type { LiveEntry } from "./live-entry";

/**
 * One in-flight tool enable/disable OR MCP-override apply for one tab (issue
 * #1431 added the override lane). The manager guarantees at most one per tab:
 * the request is refused as `busy` before it is registered.
 */
interface PendingMutation {
  /** The exact payload sent to the bridge; its id is the correlation key. Null on the override lane. */
  readonly request: CapabilityToolMutationRequest | null;
  /** The override payload (issue #1431); its id is the correlation key. Null on the tool lane. */
  readonly overrideRequest: CapabilityOverrideRequest | null;
  /**
   * The live session this request was addressed to. Identity — the object, not
   * its tabId — so a dead predecessor's publish can never settle a successor.
   */
  readonly entry: LiveEntry;
  readonly resolve: (result: SetSessionToolEnabledResult) => void;
  /** The hidden prompt's rpc id, captured from `onSend`; null until it leaves. */
  commandId: string | null;
  /** The deadline timer, owned by the record and cleared on any settle. */
  timer: NodeJS.Timeout | undefined;
}

export interface CapabilityControlTrackerDeps {
  registry: Registry;
  getLive: (tabId: string) => LiveEntry | undefined;
}

/** The statuses an override-lane settle may carry through (issue #1431). */
const OVERRIDE_SETTLE_STATUSES = [
  "busy",
  "stale",
  "unsupported",
  "expired",
  "apply-failed",
  "not-applied",
  "not-live",
] as const;

/**
 * The session-local tool toggle's wait (issue #379): one deliberate
 * enable/disable of one registered tool in one pinned live session, settled by
 * the capabilities bridge's own published snapshot — never by our optimism.
 *
 * This is deliberately not an rpc layer: there is no retry, no queue, and no
 * generic request table. The bridge's snapshot is the authoritative record, so
 * the only evidence accepted is a correlated completion on a snapshot from the
 * very live session that was asked, plus the Tools roster agreeing with it.
 */
export class CapabilityControlTracker implements FrameObserver {
  private readonly pending = new Map<string, PendingMutation>();

  constructor(private readonly deps: CapabilityControlTrackerDeps) {}

  /** True while a tab has a mutation awaiting its correlated completion. */
  isPending(tabId: string): boolean {
    return this.pending.has(tabId);
  }

  /**
   * Registers the wait BEFORE the caller sends the frame, so a completion that
   * lands in the same tick can already settle it. The deadline is the request's
   * own `expiresAt` — the runtime refuses the mutation after that instant, so a
   * second local clock would only let the two disagree.
   */
  track(
    tabId: string,
    request: CapabilityToolMutationRequest,
    entry: LiveEntry,
    resolve: (result: SetSessionToolEnabledResult) => void,
  ): void {
    // Unreachable through the manager (it refuses a second mutation as busy);
    // settling rather than dropping keeps a caller's promise never left hanging.
    if (this.pending.has(tabId)) this.settle(tabId, { status: "busy" });
    const record: PendingMutation = { request, overrideRequest: null, entry, resolve, commandId: null, timer: undefined };
    const delay = Math.max(0, request.expiresAt - Date.now());
    const timer = setTimeout(() => {
      record.timer = undefined;
      if (this.pending.get(tabId) !== record) return;
      // No correlated completion in time: the change may have landed, and that
      // is exactly why this is not reported as success. Late snapshots still
      // reach the renderers through the normal roster fan-out.
      this.settle(tabId, { status: "unconfirmed" });
    }, delay);
    // Unref'd: a pending toggle must never hold the main process open on quit.
    if (typeof timer.unref === "function") timer.unref();
    record.timer = timer;
    this.pending.set(tabId, record);
  }

  /**
   * Registers one MCP-override wait (issue #1431), same discipline as
   * {@link track}. Settled by a correlated `overrideMutation` plus a roster
   * readback; `result` is the mcp half of the reply.
   */
  trackOverride(
    tabId: string,
    request: CapabilityOverrideRequest,
    entry: LiveEntry,
    resolve: (result: CapabilityOverrideStatus | "unconfirmed") => void,
  ): void {
    if (this.pending.has(tabId)) this.settle(tabId, { status: "busy" });
    const record: PendingMutation = {
      request: null,
      overrideRequest: request,
      entry,
      resolve: (result: SetSessionToolEnabledResult) =>
        resolve(
          result.status === "applied" || result.status === "unconfirmed"
            ? result.status
            : (OVERRIDE_SETTLE_STATUSES as readonly string[]).includes(result.status)
              ? (result.status as CapabilityOverrideStatus)
              : "apply-failed",
        ),
      commandId: null,
      timer: undefined,
    };
    const delay = Math.max(0, request.expiresAt - Date.now());
    const timer = setTimeout(() => {
      record.timer = undefined;
      if (this.pending.get(tabId) !== record) return;
      this.settle(tabId, { status: "unconfirmed" });
    }, delay);
    if (typeof timer.unref === "function") timer.unref();
    record.timer = timer;
    this.pending.set(tabId, record);
  }

  /**
   * A parsed capability snapshot arrived for `tabId` from `entry`. Called by the
   * manager only after the parse succeeded and the live-entry identity check
   * passed, so a malformed or predecessor roster never reaches here.
   */
  observe(tabId: string, snapshot: CapabilitySnapshot, entry: LiveEntry): void {
    const record = this.pending.get(tabId);
    if (record === undefined) return;
    if (record.entry !== entry) return;
    if (record.overrideRequest !== null) {
      this.observeOverride(tabId, snapshot, record);
      return;
    }
    const mutation = snapshot.toolMutation;
    if (mutation === null) return;
    const { request } = record;
    if (request === null) return;
    if (mutation.id !== request.id) return;
    if (mutation.name !== request.name || mutation.enabled !== request.enabled) return;
    if (snapshot.processKey !== request.processKey || snapshot.sessionId !== request.sessionId) {
      return;
    }
    if (mutation.status !== "applied") {
      this.settle(tabId, { status: mutation.status });
      return;
    }
    // The bridge's word alone is not success: `applied` additionally requires
    // the published Tools roster to carry the requested row with the requested
    // membership. An ack that the roster contradicts keeps waiting, so the
    // outcome lands as `unconfirmed` rather than a lie.
    if (!confirmsMembership(snapshot, request)) return;
    this.settle(tabId, { status: "applied", snapshot });
  }

  /**
   * The override lane's settle (issue #1431): a correlated `overrideMutation`
   * whose echoed full map matches, plus a Tools-roster readback — every
   * masked server's tools absent, and `tools.status === "available"`. The
   * roster is authoritative; the bridge's word alone is not success.
   */
  private observeOverride(
    tabId: string,
    snapshot: CapabilitySnapshot,
    record: PendingMutation,
  ): void {
    const request = record.overrideRequest;
    if (request === null) return;
    const mutation = snapshot.overrideMutation;
    if (mutation === null) return;
    if (mutation.id !== request.id) return;
    if (!booleanMapEquals(mutation.mcpServers, request.mcpServers)) return;
    if (
      snapshot.processKey !== request.processKey ||
      snapshot.sessionId !== request.sessionId
    ) {
      return;
    }
    if (mutation.status !== "applied") {
      this.settle(tabId, { status: mutation.status });
      return;
    }
    if (snapshot.tools.status !== "available") return;
    const masked = new Set(
      Object.entries(request.mcpServers)
        .filter(([, present]) => present === false)
        .map(([name]) => name),
    );
    const contradicted = snapshot.tools.items.some(
      (tool) => tool.mcpServerName !== null && masked.has(tool.mcpServerName) && tool.enabled === true,
    );
    if (contradicted) return;
    this.settle(tabId, { status: "applied", snapshot });
  }

  onFrame(tabId: string, frame: RpcFrame, entry: LiveEntry): void {
    const record = this.pending.get(tabId);
    if (record === undefined || record.entry !== entry) return;
    if (record.commandId === null) return;
    const control = normalizeControlFrame(frame);
    // A prompt the runtime refuses outright never runs its handler, so no
    // completion will ever be published for it: fail now, not at the deadline.
    // A successful response proves nothing — it is an echo of the queue, not of
    // the mutation — and must never settle.
    if (control === null || control.kind !== "response") return;
    if (control.id !== record.commandId) return;
    if (control.success === false) this.settle(tabId, { status: "apply-failed" });
  }

  onSend(tabId: string, cmd: RpcFrame): void {
    const record = this.pending.get(tabId);
    if (record === undefined || record.commandId !== null) return;
    // Remember our own hidden prompt's rpc id: the only way to tell its
    // response frame apart from the user's prompt traffic.
    if (cmd.type !== "prompt" || typeof cmd.id !== "string") return;
    if (
      record.request !== null &&
      cmd.message === capabilityToolMutationMessage(record.request)
    ) {
      record.commandId = cmd.id;
      return;
    }
    if (
      record.overrideRequest !== null &&
      cmd.message === capabilityOverrideMessage(record.overrideRequest)
    ) {
      record.commandId = cmd.id;
    }
  }

  onExit(tabId: string): void {
    const record = this.pending.get(tabId);
    if (record === undefined) return;
    // The process the request targeted is gone and is never retried or
    // redirected. A registry record left behind means a successor took the tab
    // (restart, relaunch) — that reads as `stale`; with no record at all the
    // session simply stopped being live.
    const owned = this.deps.registry.sessions.some((session) => session.tabId === tabId);
    this.settle(tabId, { status: owned ? "stale" : "not-live" });
  }

  dispose(tabId: string): void {
    this.onExit(tabId);
  }

  /** For killAll: no wait may outlive the app. */
  disposeAll(): void {
    for (const tabId of [...this.pending.keys()]) {
      const record = this.pending.get(tabId);
      if (record === undefined) continue;
      this.clearTimer(record);
      this.pending.delete(tabId);
      record.resolve({ status: "not-live" });
    }
  }

  private settle(tabId: string, result: SetSessionToolEnabledResult): void {
    const record = this.pending.get(tabId);
    if (record === undefined) return;
    this.pending.delete(tabId);
    this.clearTimer(record);
    record.resolve(result);
  }

  private clearTimer(record: PendingMutation): void {
    if (record.timer === undefined) return;
    clearTimeout(record.timer);
    record.timer = undefined;
  }
}

/** True when the published Tools roster shows the requested row as requested. */
function confirmsMembership(
  snapshot: CapabilitySnapshot,
  request: CapabilityToolMutationRequest,
): boolean {
  if (snapshot.tools.status !== "available") return false;
  return snapshot.tools.items.some(
    (tool) => tool.name === request.name && tool.enabled === request.enabled,
  );
}
