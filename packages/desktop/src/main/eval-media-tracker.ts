// Observes live RPC frames and authoritative `get_messages` history to track
// exact `(runtimeKey, sessionId, toolCallId) -> reportedPath[]` tuples for
// eval-emitted media outputs (omp 19.9.0, issue #1991).
// Stores strings only — never media bytes.

import { evalMediaPaths } from "@omp-ui/core/eval-media";
import type { FrameObserver } from "./frame-observer";
import type { LiveEntry } from "./live-entry";

interface TabEntry {
  runtimeKey: string;
  sessionId: string | null;
  callNames: Map<string, string>;
  pathsByCall: Map<string, Set<string>>;
}

export class EvalMediaTracker implements FrameObserver {
  private readonly tabs = new Map<string, TabEntry>();

  private ensureEntry(tabId: string, runtimeKey: string): TabEntry {
    const existing = this.tabs.get(tabId);
    if (existing !== undefined && existing.runtimeKey === runtimeKey) {
      return existing;
    }
    const next: TabEntry = {
      runtimeKey,
      sessionId: null,
      callNames: new Map(),
      pathsByCall: new Map(),
    };
    this.tabs.set(tabId, next);
    return next;
  }

  private recordPaths(entry: TabEntry, toolCallId: string, name: unknown, details: unknown): void {
    const paths = evalMediaPaths(name, details);
    if (paths === undefined) return;
    let set = entry.pathsByCall.get(toolCallId);
    if (set === undefined) {
      set = new Set();
      entry.pathsByCall.set(toolCallId, set);
    }
    for (const p of paths) set.add(p);
  }

  onFrame(tabId: string, frame: unknown, live: LiveEntry): void {
    if (live.kind !== "rpc-ui") return;
    if (frame === null || typeof frame !== "object") return;
    const f = frame as Record<string, unknown>;
    const type = f.type;
    const entry = this.ensureEntry(tabId, live.runtimeKey);

    if (type === "response" && f.success === true) {
      const cmd = f.command;
      const data = f.data;
      if (data === null || typeof data !== "object") return;
      const d = data as Record<string, unknown>;

      if (
        (cmd === "branch" || cmd === "fork" || cmd === "new_session" || cmd === "switch_session") &&
        d.cancelled !== true
      ) {
        this.tabs.set(tabId, {
          runtimeKey: live.runtimeKey,
          sessionId: null,
          callNames: new Map(),
          pathsByCall: new Map(),
        });
        return;
      }

      if (cmd === "get_state") {
        const sid = typeof d.sessionId === "string" ? d.sessionId : null;
        if (sid !== null && entry.sessionId !== null && entry.sessionId !== sid) {
          this.tabs.set(tabId, {
            runtimeKey: live.runtimeKey,
            sessionId: sid,
            callNames: new Map(),
            pathsByCall: new Map(),
          });
          return;
        }
        if (sid !== null) entry.sessionId = sid;
        return;
      }

      if (cmd === "get_messages" && Array.isArray(d.messages)) {
        const nextNames = new Map<string, string>();
        const nextPaths = new Map<string, Set<string>>();
        for (const msg of d.messages) {
          if (msg === null || typeof msg !== "object") continue;
          const m = msg as Record<string, unknown>;
          if (m.role === "assistant" && Array.isArray(m.content)) {
            for (const part of m.content) {
              if (part === null || typeof part !== "object") continue;
              const p = part as Record<string, unknown>;
              if (p.type === "toolCall" && typeof p.id === "string" && typeof p.name === "string") {
                nextNames.set(p.id, p.name);
              }
            }
          } else if (m.role === "toolResult" && typeof m.toolCallId === "string") {
            const name =
              typeof m.toolName === "string" ? m.toolName : nextNames.get(m.toolCallId);
            const paths = evalMediaPaths(name, m.details);
            if (paths !== undefined) {
              nextPaths.set(m.toolCallId, new Set(paths));
            }
          }
        }
        entry.callNames = nextNames;
        entry.pathsByCall = nextPaths;
        return;
      }
      return;
    }

    if (type === "session_info_update") {
      const sid = typeof f.sessionId === "string" ? f.sessionId : null;
      if (sid !== null && entry.sessionId !== null && entry.sessionId !== sid) {
        entry.callNames.clear();
        entry.pathsByCall.clear();
      }
      if (sid !== null) entry.sessionId = sid;
      return;
    }

    if (type === "tool_execution_start") {
      if (typeof f.toolCallId === "string" && typeof f.toolName === "string") {
        entry.callNames.set(f.toolCallId, f.toolName);
      }
      return;
    }

    if (type === "tool_execution_update" || type === "tool_execution_end") {
      const callId = f.toolCallId;
      if (typeof callId !== "string") return;
      const name =
        typeof f.toolName === "string" ? f.toolName : entry.callNames.get(callId);
      if (typeof f.toolName === "string") {
        entry.callNames.set(callId, f.toolName);
      }
      const result = f.result as Record<string, unknown> | undefined;
      const details =
        type === "tool_execution_update"
          ? f.partialResult !== null && typeof f.partialResult === "object"
            ? (f.partialResult as Record<string, unknown>).details
            : undefined
          : result?.details;
      this.recordPaths(entry, callId, name, details);
    }
  }

  onExit(tabId: string): void {
    this.tabs.delete(tabId);
  }

  dispose(): void {
    this.tabs.clear();
  }

  hasTrackedPath(
    tabId: string,
    runtimeKey: string,
    toolCallId: string,
    reportedPath: string,
  ): boolean {
    const entry = this.tabs.get(tabId);
    if (entry === undefined || entry.runtimeKey !== runtimeKey) return false;
    const set = entry.pathsByCall.get(toolCallId);
    return set !== undefined && set.has(reportedPath);
  }
}
