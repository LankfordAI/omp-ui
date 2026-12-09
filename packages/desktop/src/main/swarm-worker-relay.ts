import { randomUUID } from "node:crypto";
import {
  CH,
  SWARM_WORKER_TOOL_TIMEOUT_MS,
  type SwarmWorkerToolCallPayload,
  type SwarmWorkerToolReplyPayload,
} from "@omp-ui/core";

export type SwarmWorkerToolResult =
  | { ok: true; text: string }
  | { ok: false; error: string };

export type SwarmWorkerToolCallInput = Omit<SwarmWorkerToolCallPayload, "callId">;

const RETRYABLE_RELAY_ERROR =
  "Swarm coordinator link timed out or disconnected — retry with the same postId";

interface PendingRelayCall {
  resolve: (result: SwarmWorkerToolResult) => void;
  timer: NodeJS.Timeout;
}

/**
 * Pure-Node (zero Electron imports) relay for remote /swarm worker tool calls
 * (`omp-ui_swarm_post` / `omp-ui_swarm_read`, Phase 8). Shared by desktop
 * `MainBackend` and `@omp-ui/host-lite`'s `session-bundle`.
 *
 * When a remote worker invokes a swarm board tool, this relay mints a `callId`,
 * emits `swarm:workerToolCall` to connected coordinator clients, and resolves
 * when the coordinator replies via `swarm:workerToolReply` (or returns a
 * retryable error after `SWARM_WORKER_TOOL_TIMEOUT_MS` or on `dispose()`).
 */
export class RemoteSwarmWorkerRelay {
  private readonly pending = new Map<string, PendingRelayCall>();
  private readonly timeoutMs: number;
  private disposed = false;

  constructor(
    private readonly emitToClients: (channel: string, args: unknown[]) => void,
    opts?: { timeoutMs?: number },
  ) {
    this.timeoutMs = opts?.timeoutMs ?? SWARM_WORKER_TOOL_TIMEOUT_MS;
  }

  call(payload: SwarmWorkerToolCallInput): Promise<SwarmWorkerToolResult> {
    if (this.disposed) {
      return Promise.resolve({ ok: false, error: RETRYABLE_RELAY_ERROR });
    }
    const callId = randomUUID();
    const wirePayload: SwarmWorkerToolCallPayload = {
      callId,
      ...payload,
    };
    const { promise, resolve } = Promise.withResolvers<SwarmWorkerToolResult>();
    const timer = setTimeout(() => {
      if (!this.pending.delete(callId)) return;
      resolve({ ok: false, error: RETRYABLE_RELAY_ERROR });
    }, this.timeoutMs);
    timer.unref?.();
    this.pending.set(callId, { resolve, timer });
    try {
      this.emitToClients(CH.onSwarmWorkerToolCall, [wirePayload]);
    } catch {
      if (this.pending.delete(callId)) {
        clearTimeout(timer);
        resolve({ ok: false, error: RETRYABLE_RELAY_ERROR });
      }
    }
    return promise;
  }

  deliverReply(reply: SwarmWorkerToolReplyPayload): void {
    const entry = this.pending.get(reply.callId);
    if (entry === undefined) return;
    this.pending.delete(reply.callId);
    clearTimeout(entry.timer);
    entry.resolve(reply.result);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const entries = [...this.pending.values()];
    this.pending.clear();
    for (const entry of entries) {
      clearTimeout(entry.timer);
      entry.resolve({ ok: false, error: RETRYABLE_RELAY_ERROR });
    }
  }
}
