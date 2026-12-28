import { randomBytes, randomUUID, createHmac } from "node:crypto";
import type {
  ReviewAck, ReviewAuthor, ReviewBinding, ReviewEdit, ReviewRange, ReviewResolution,
  ReviewSnapshot, ReviewThread,
} from "@omp-ui/core/native-share-review";
import type { NativeShareGuestAuth } from "@omp-ui/core/native-share";

export const STALE_REVIEW = "Review changed. Refresh and try again.";
type SourceResult = ReviewResolution["results"][number];
type ThreadRecord = Omit<ReviewThread, "anchor"> & {
  range: ReviewRange;
  path: string;
  fingerprint?: string;
  quoteBytes: number;
  bytes: number;
};

function rangeKey(r: ReviewRange): string {
  const s = r.source;
  return JSON.stringify([
    s.kind === "branch" ? [s.kind, s.path] : [s.kind, s.toolCallId, s.spawnId, s.fileIndex],
    r.revision, r.side, r.firstRow, r.lastRow, r.startLine, r.endLine, r.quoteHash,
  ]);
}

function project(t: ThreadRecord, result: SourceResult): ReviewThread {
  const unavailable = result.status === "unavailable" || !result.path;
  const current = !unavailable && result.status === "current" && result.path === t.path &&
    result.fingerprint === t.fingerprint && result.quote !== null;
  return {
    id: t.id, version: t.version, messages: t.messages, resolved: t.resolved,
    changedBy: t.changedBy, changedAtMs: t.changedAtMs,
    anchor: {
      ...t.range,
      source: unavailable && t.range.source.kind === "branch" ? { kind: "branch", path: "" } : t.range.source,
      path: unavailable ? "" : t.path,
      quote: current ? result.quote : null,
      status: unavailable ? "unavailable" : current ? "current" : "outdated",
    },
  };
}

/** Published messages are immutable. Only the owner can supply quote text; never retain it. */
export class NativeReviewCollection {
  readonly epoch = randomUUID();
  readonly #salt = randomBytes(32);
  readonly #threads = new Map<string, ThreadRecord>();
  readonly #receipts = new Map<string, { hash: string; ack: ReviewAck }>();
  readonly #children = new Set<string>();
  #messages = 0;
  version = 0;
  bytes = 0;
  dormant = false;
  constructor(public binding: ReviewBinding, readonly owner: string | null) {}

  author(auth: NativeShareGuestAuth | null): ReviewAuthor {
    const kind = !auth ? "host" : auth.scopeKind === "member" ? "member" : "guest";
    const key = createHmac("sha256", this.#salt).update(`${kind}:${auth?.personId ?? auth?.guestId ?? ""}`).digest("hex").slice(0, 16);
    return { kind, key, name: auth?.displayName ?? "Host" };
  }

  batch() {
    const ranges: ReviewRange[] = [];
    const indices = new Map<string, number>();
    const order: number[] = [];
    for (const { range } of this.#threads.values()) {
      const key = rangeKey(range);
      let index = indices.get(key);
      if (index === undefined) {
        index = ranges.length;
        indices.set(key, index);
        ranges.push(range);
      }
      order.push(index);
    }
    return { ranges, order };
  }

  snapshot(results: SourceResult[], order: number[]): ReviewSnapshot {
    return {
      epoch: this.epoch,
      version: this.version,
      threads: Array.from(this.#threads.values(), (t, i) => project(t, results[order[i]!]!)),
    };
  }

  target(edit: ReviewEdit): ReviewRange {
    if (edit.kind === "post") return edit.range;
    const thread = this.#threads.get(edit.threadId);
    if (!thread) throw new Error(STALE_REVIEW);
    return thread.range;
  }

  operation(actor: ReviewAuthor, edit: ReviewEdit) {
    const text = "text" in edit ? edit.text.trim() : "";
    if ("text" in edit && (!text || edit.text.includes("\0") || edit.text.length > 4096)) {
      throw new Error("Review feedback must be 1–4096 characters without NUL.");
    }
    const payload = [edit.kind, edit.kind === "post" ? rangeKey(edit.range) : edit.threadId,
      "expectedVersion" in edit ? edit.expectedVersion : text];
    return {
      key: `${actor.key}:${edit.opId}`, text,
      hash: createHmac("sha256", this.#salt).update(JSON.stringify(payload)).digest("hex"),
    };
  }

  receipt(op: { key: string; hash: string }): ReviewAck | undefined {
    const receipt = this.#receipts.get(op.key);
    if (receipt && receipt.hash !== op.hash) throw new Error("Review operation ID already used.");
    return receipt?.ack;
  }

  commit(edit: ReviewEdit, actor: ReviewAuthor, op: { key: string; hash: string; text: string },
    result: SourceResult, now: number, availableBytes: number): ReviewAck {
    const retry = this.receipt(op);
    if (retry) return retry;
    if (this.version >= 2048) throw new Error("Review operation limit reached.");
    if (result.status === "unavailable" || !result.path) throw new Error("Review source unavailable.");
    const message = op.text ? { id: randomUUID(), author: actor, text: op.text, atMs: now } : undefined;
    if (message && this.#messages >= 300) throw new Error("Review message limit reached.");
    let next: ThreadRecord;
    let previousBytes = 0;
    let child: string | null = null;
    if (edit.kind === "post") {
      if (this.#threads.size >= 100) throw new Error("Review thread limit reached.");
      if (result.status !== "current" || result.quote === null) throw new Error(STALE_REVIEW);
      if (edit.range.source.kind === "turn") {
        child = edit.range.source.spawnId;
        if (!result.fingerprint) throw new Error("Review source unavailable.");
        if (child && !this.#children.has(child) && this.#children.size >= 16) throw new Error("Review child session limit reached.");
      }
      next = {
        id: randomUUID(), version: 1, range: edit.range, path: result.path,
        fingerprint: result.fingerprint, messages: [message!], resolved: false,
        changedBy: actor, changedAtMs: now, bytes: 0,
        quoteBytes: Buffer.byteLength(JSON.stringify(result.quote)),
      };
    } else {
      const thread = this.#threads.get(edit.threadId);
      if (!thread) throw new Error(STALE_REVIEW);
      previousBytes = thread.bytes;
      next = { ...thread, version: thread.version + 1 };
      if (edit.kind === "reply") {
        if (thread.resolved) throw new Error(STALE_REVIEW);
        next.messages = [...thread.messages, message!];
      } else {
        const resolved = edit.kind === "resolve";
        if (edit.expectedVersion !== thread.version || thread.resolved === resolved) throw new Error(STALE_REVIEW);
        Object.assign(next, { resolved, changedBy: actor, changedAtMs: now });
      }
    }
    // Reserve the larger of the verified quote and null, the longest status and a separator.
    const sample = project(next, { path: next.path, status: "outdated", quote: null });
    next.bytes = Buffer.byteLength(JSON.stringify(sample)) + Math.max(0, next.quoteBytes - 4) + 4;
    const bytes = (this.bytes || 96) - previousBytes + next.bytes;
    if (bytes > Math.min(2 * 1024 * 1024, availableBytes)) throw new Error("Review storage limit reached.");
    this.bytes = bytes;
    this.#threads.set(next.id, next);
    if (child) this.#children.add(child);
    if (message) this.#messages++;
    const ack = { version: ++this.version, threadId: next.id, ...(message && { messageId: message.id }) };
    this.#receipts.set(op.key, { hash: op.hash, ack });
    return ack;
  }
}
