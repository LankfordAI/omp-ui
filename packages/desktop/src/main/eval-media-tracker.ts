// Observes live RPC frames and authoritative `get_messages` history to track
// exact `(runtimeKey, sessionId, toolCallId) -> reportedPath[]` tuples for
// eval-emitted media outputs (omp 19.9.0, issue #1991).
// Stores strings only — never media bytes.

import { evalMediaPaths } from "@omp-ui/core/eval-media";
import type { FrameObserver } from "./frame-observer";
import type { LiveEntry } from "./live-entry";

const BLOB_ORIGINAL_RE = /^blob:sha256:[a-f0-9]{64}$/;

interface StagedPageChain {
  totalMessages: number;
  loadedMessages: number;
  nextCursor: string | null;
  callNames: Map<string, string>;
  pathsByCall: Map<string, Set<string>>;
  originalsByCall: Map<string, Set<string>>;
}

interface TabEntry {
  runtimeKey: string;
  sessionId: string | null;
  callNames: Map<string, string>;
  pathsByCall: Map<string, Set<string>>;
  originalsByCall: Map<string, Set<string>>;
  stagedChain: StagedPageChain | null;
}

function extractOriginalRefs(content: unknown): string[] {
  if (!Array.isArray(content)) return [];
  const refs: string[] = [];
  for (const block of content) {
    if (block === null || typeof block !== "object") continue;
    const b = block as Record<string, unknown>;
    if (b.type === "image" && typeof b.original === "string" && BLOB_ORIGINAL_RE.test(b.original)) {
      refs.push(b.original);
    }
  }
  return refs;
}

function indexMessagesInto(
  messages: readonly unknown[],
  callNames: Map<string, string>,
  pathsByCall: Map<string, Set<string>>,
  originalsByCall: Map<string, Set<string>>,
): void {
  for (const msg of messages) {
    if (msg === null || typeof msg !== "object") continue;
    const m = msg as Record<string, unknown>;
    if (m.role === "assistant" && Array.isArray(m.content)) {
      for (const part of m.content) {
        if (part === null || typeof part !== "object") continue;
        const p = part as Record<string, unknown>;
        if (p.type === "toolCall" && typeof p.id === "string" && typeof p.name === "string") {
          callNames.set(p.id, p.name);
        }
      }
    } else if (m.role === "toolResult" && typeof m.toolCallId === "string") {
      const name = typeof m.toolName === "string" ? m.toolName : callNames.get(m.toolCallId);
      const paths = evalMediaPaths(name, m.details);
      if (paths !== undefined) {
        let set = pathsByCall.get(m.toolCallId);
        if (set === undefined) {
          set = new Set();
          pathsByCall.set(m.toolCallId, set);
        }
        for (const p of paths) set.add(p);
      }
      const originals = extractOriginalRefs(m.content);
      if (originals.length > 0) {
        let set = originalsByCall.get(m.toolCallId);
        if (set === undefined) {
          set = new Set();
          originalsByCall.set(m.toolCallId, set);
        }
        for (const ref of originals) set.add(ref);
      }
    }
  }
}

export class EvalMediaTracker implements FrameObserver {
  private readonly tabs = new Map<string, TabEntry>();

  private freshEntry(runtimeKey: string, sessionId: string | null = null): TabEntry {
    return {
      runtimeKey,
      sessionId,
      callNames: new Map(),
      pathsByCall: new Map(),
      originalsByCall: new Map(),
      stagedChain: null,
    };
  }

  private ensureEntry(tabId: string, runtimeKey: string): TabEntry {
    const existing = this.tabs.get(tabId);
    if (existing !== undefined && existing.runtimeKey === runtimeKey) {
      return existing;
    }
    const next = this.freshEntry(runtimeKey);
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

  private recordOriginals(entry: TabEntry, toolCallId: string, content: unknown): void {
    const originals = extractOriginalRefs(content);
    if (originals.length === 0) return;
    let set = entry.originalsByCall.get(toolCallId);
    if (set === undefined) {
      set = new Set();
      entry.originalsByCall.set(toolCallId, set);
    }
    for (const ref of originals) set.add(ref);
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
        this.tabs.set(tabId, this.freshEntry(live.runtimeKey));
        return;
      }

      if (cmd === "get_state") {
        const sid = typeof d.sessionId === "string" ? d.sessionId : null;
        if (sid !== null && entry.sessionId !== null && entry.sessionId !== sid) {
          this.tabs.set(tabId, this.freshEntry(live.runtimeKey, sid));
          return;
        }
        if (sid !== null) entry.sessionId = sid;
        return;
      }

      if (cmd === "get_messages" && Array.isArray(d.messages)) {
        const nextNames = new Map<string, string>();
        const nextPaths = new Map<string, Set<string>>();
        const nextOriginals = new Map<string, Set<string>>();
        indexMessagesInto(d.messages, nextNames, nextPaths, nextOriginals);
        entry.callNames = nextNames;
        entry.pathsByCall = nextPaths;
        entry.originalsByCall = nextOriginals;
        entry.stagedChain = null;
        return;
      }

      if (cmd === "get_messages_page" && Array.isArray(d.messages)) {
        const total = d.totalMessages;
        const hasMore = d.hasMore;
        const nextCursor = typeof d.nextCursor === "string" && d.nextCursor.length > 0 ? d.nextCursor : null;
        if (
          typeof total !== "number" ||
          !Number.isSafeInteger(total) ||
          total < 0 ||
          typeof hasMore !== "boolean"
        ) {
          entry.stagedChain = null;
          return;
        }
        if (entry.stagedChain === null || entry.stagedChain.totalMessages !== total) {
          entry.stagedChain = {
            totalMessages: total,
            loadedMessages: 0,
            nextCursor: null,
            callNames: new Map(),
            pathsByCall: new Map(),
            originalsByCall: new Map(),
          };
        }
        const chain = entry.stagedChain;
        indexMessagesInto(d.messages, chain.callNames, chain.pathsByCall, chain.originalsByCall);
        chain.loadedMessages += d.messages.length;
        chain.nextCursor = nextCursor;
        if (!hasMore) {
          if (chain.loadedMessages === chain.totalMessages) {
            entry.callNames = chain.callNames;
            entry.pathsByCall = chain.pathsByCall;
            entry.originalsByCall = chain.originalsByCall;
          }
          entry.stagedChain = null;
        }
        return;
      }
      return;
    }

    if (type === "response" && f.success === false && f.command === "get_messages_page") {
      entry.stagedChain = null;
      return;
    }

    if (type === "agent_start" || type === "turn_start" || type === "auto_compaction_end") {
      entry.stagedChain = null;
    }

    if (type === "session_info_update") {
      const sid = typeof f.sessionId === "string" ? f.sessionId : null;
      if (sid !== null && entry.sessionId !== null && entry.sessionId !== sid) {
        entry.callNames.clear();
        entry.pathsByCall.clear();
        entry.originalsByCall.clear();
        entry.stagedChain = null;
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
      if (type === "tool_execution_end" && result) {
        this.recordOriginals(entry, callId, result.content);
      }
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

  hasOriginalImage(
    tabId: string,
    runtimeKey: string,
    toolCallId: string,
    original: string,
  ): boolean {
    const entry = this.tabs.get(tabId);
    if (entry === undefined || entry.runtimeKey !== runtimeKey) return false;
    const set = entry.originalsByCall.get(toolCallId);
    return set !== undefined && set.has(original);
  }

  observedSessionId(tabId: string, runtimeKey: string): string | null {
    const entry = this.tabs.get(tabId);
    if (entry === undefined || entry.runtimeKey !== runtimeKey) return null;
    return entry.sessionId;
  }
}
