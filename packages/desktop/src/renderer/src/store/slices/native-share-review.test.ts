import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReviewAck, ReviewEdit, ReviewSnapshot } from "@omp-ui/core/native-share-review";
import { h } from "../../test/store-harness";

// The store harness installs window.ompBackend before the renderer imports it.
const { backend } = await import("../../backend");
const { canEditReview, reviewDraftKey } = await import("./native-share-review");
const get = h.useStore.getState;
const tab = h.TAB;
const target = { threadId: "thread" };
const key = reviewDraftKey(target);
const read = vi.fn<(id: string) => Promise<ReviewSnapshot | null>>();
const edit = vi.fn<(id: string, change: ReviewEdit) => Promise<ReviewAck>>();
const author = { key: "one", name: "Reviewer", kind: "guest" as const };
function snapshot(version = 1, epoch = "a"): ReviewSnapshot {
  return {
    version, epoch,
    threads: [{
      id: target.threadId, version, resolved: false, changedAtMs: 1, changedBy: author,
      messages: [{ id: "comment", text: "feedback", author, atMs: 1 }],
      anchor: {
        source: { kind: "branch", path: "app.ts" }, path: "app.ts", revision: "a".repeat(64),
        side: "old", firstRow: 0, lastRow: 0, startLine: 1, endLine: 1,
        quoteHash: "b".repeat(64), status: "current", quote: "-old",
      },
    }],
  };
}

let stop: (() => void) | undefined;
beforeEach(() => {
  Object.assign(backend, { nativeShareGetReview: read, nativeShareEditReview: edit });
  read.mockReset().mockResolvedValue(snapshot());
  edit.mockReset();
  h.backendState = { ...h.stateWithRecord("session"), nativeSharingEnabled: true };
  h.useStore.setState({ state: h.backendState, reviewComposerReady: { [tab]: true } });
  get().reconcileReviews(null, true);
});
afterEach(() => {
  stop?.();
  stop = undefined;
  get().clearReview(tab);
  h.useStore.setState({ reviewComposerReady: {} });
  Reflect.deleteProperty(backend, "nativeShareGetReview");
  Reflect.deleteProperty(backend, "nativeShareEditReview");
  vi.useRealTimers();
});

describe("live review projections", () => {
  it("hides quotes when the owner cannot prove them and recovers private text only in the same epoch", async () => {
    stop = get().watchReview(tab);
    await get().refreshReview(tab);
    get().setReviewDraft(tab, target, "local only");
    read.mockRejectedValueOnce(new Error("Review source unavailable."));
    await expect(get().refreshReview(tab)).rejects.toThrow(/unavailable/);
    expect(get().reviewUnavailable[tab]).toBe(true);
    expect(get().reviewsByTab[tab]).toBeUndefined();
    expect(canEditReview(get(), tab)).toBe(false);
    await get().refreshReview(tab);
    expect(get().reviewUnavailable[tab]).toBeUndefined();
    expect(get().reviewLocalByTab[tab]?.drafts[key]?.text).toBe("local only");
  });
  it("coalesces event bursts, never publishes the raced read and revalidates equal versions", async () => {
    const first = Promise.withResolvers<ReviewSnapshot>();
    const second = Promise.withResolvers<ReviewSnapshot>();
    read.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    stop = get().watchReview(tab);
    const pending = get().refreshReview(tab);
    get().invalidateReview(tab, "a", 3);
    get().invalidateReview(tab, "a", 2);
    first.resolve(snapshot(1));
    await h.flushMicrotasks();
    expect(get().reviewsByTab[tab]).toBeUndefined();
    expect(read).toHaveBeenCalledTimes(2);
    second.resolve(snapshot(3));
    await pending;
    const changed = snapshot(3);
    changed.threads[0]!.anchor.status = "outdated";
    changed.threads[0]!.anchor.quote = null;
    read.mockResolvedValue(changed);
    await get().refreshReview(tab);
    expect(get().reviewsByTab[tab]?.threads[0]?.anchor.quote).toBeNull();
  });

  it("polls only visible watched reviews with anchors and shares one in-flight read", async () => {
    vi.useFakeTimers();
    stop = get().watchReview(tab);
    await get().refreshReview(tab);
    const pending = Promise.withResolvers<ReviewSnapshot>();
    read.mockReturnValueOnce(pending.promise);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(read).toHaveBeenCalledTimes(2);
    pending.resolve(snapshot());
    await h.flushMicrotasks();
    stop();
    stop = undefined;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("never replays uncertain drafts; explicit retry reuses the receipt and cannot clear newer text", async () => {
    await get().refreshReview(tab);
    get().setReviewDraft(tab, target, "private");
    expect(edit).not.toHaveBeenCalled();
    edit.mockRejectedValueOnce(new Error("disconnected"));
    await expect(get().postReviewDraft(tab, key)).rejects.toThrow("disconnected");
    get().disconnectReviews();
    expect(get().reviewLocalByTab[tab]).toBeUndefined();
    await get().resyncAfterReconnect();
    await get().refreshReview(tab);
    expect(get().reviewLocalByTab[tab]?.drafts[key]?.text).toBe("private");
    expect(edit).toHaveBeenCalledTimes(1);
    const ack = Promise.withResolvers<ReviewAck>();
    edit.mockReturnValueOnce(ack.promise);
    const retry = get().postReviewDraft(tab, key);
    expect(edit.mock.calls[1]?.[1].opId).toBe(edit.mock.calls[0]?.[1].opId);
    get().setReviewDraft(tab, target, "newer");
    read.mockResolvedValue(snapshot(2));
    get().invalidateReview(tab, "a", 2);
    ack.resolve({ version: 2, threadId: "thread" });
    await retry;
    await h.flushMicrotasks();
    expect(get().reviewLocalByTab[tab]?.drafts[key]?.text).toBe("newer");
    expect(get().reviewsByTab[tab]?.version).toBe(2);
    expect(h.sent).toEqual([]);
  });

  it("drops old responses after reconnect and never unfreezes drafts into a new epoch", async () => {
    stop = get().watchReview(tab);
    await get().refreshReview(tab);
    get().setReviewDraft(tab, target, "private");
    const old = Promise.withResolvers<ReviewSnapshot>();
    read.mockReturnValueOnce(old.promise).mockResolvedValue(snapshot(1, "b"));
    const pending = get().refreshReview(tab);
    get().disconnectReviews();
    await get().resyncAfterReconnect();
    await h.flushMicrotasks();
    old.resolve(snapshot(4));
    await expect(pending).rejects.toThrow("Review changed");
    expect(get().reviewsByTab[tab]?.epoch).toBe("b");
    expect(get().reviewLocalByTab[tab]?.drafts).toEqual({});
  });

  it("invalidates an old epoch immediately, then revocation rejects an in-flight replacement", async () => {
    stop = get().watchReview(tab);
    await get().refreshReview(tab);
    get().setReviewDraft(tab, target, "do not share");
    const old = Promise.withResolvers<ReviewSnapshot>();
    const replacement = Promise.withResolvers<ReviewSnapshot>();
    read.mockReturnValueOnce(old.promise).mockReturnValueOnce(replacement.promise);
    const pending = get().refreshReview(tab);
    get().invalidateReview(tab, "new", 0);
    expect(get().reviewsByTab[tab]).toBeUndefined();
    expect(get().reviewLocalByTab[tab]).toBeUndefined();
    old.resolve(snapshot(10));
    await h.flushMicrotasks();
    expect(get().reviewsByTab[tab]).toBeUndefined();
    get().disconnectReviews(true);
    replacement.resolve(snapshot(1, "new"));
    await expect(pending).rejects.toThrow("Review changed");
    expect(get().reviewsByTab[tab]).toBeUndefined();
    get().reconcileReviews(h.backendState, true);
    await h.flushMicrotasks();
    expect(get().reviewLocalByTab[tab]?.drafts).toEqual({});
  });

  it("does not silently update a preview when its quote becomes outdated", async () => {
    await get().refreshReview(tab);
    get().toggleReviewMessage(tab, "comment");
    await get().previewReview(tab);
    const hash = get().reviewLocalByTab[tab]?.preview?.previewHash;
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
    const next = snapshot();
    next.threads[0]!.anchor.status = "outdated";
    next.threads[0]!.anchor.quote = null;
    read.mockResolvedValue(next);
    get().invalidateReview(tab);
    await h.flushMicrotasks();
    expect(get().reviewsByTab[tab]?.threads[0]?.anchor.status).toBe("outdated");
    expect(get().reviewLocalByTab[tab]?.preview?.previewHash).toBe(hash);
    get().cancelReviewPreview(tab);
    expect(get().reviewLocalByTab[tab]?.messageIds).toEqual(["comment"]);
    await get().previewReview(tab);
    expect(get().reviewLocalByTab[tab]?.preview?.previewHash).not.toBe(hash);
  });

  it("demotion cancels preview but retains private text; promotion does not send; loss of view purges", async () => {
    const participant = {
      guestId: "guest", shareId: "link", tabId: tab, role: "participant" as const,
      displayName: "Reviewer", hostLabel: "Host",
    };
    h.backendState.projects[0]!.sessions[0]!.approvalMode = "write";
    h.backendState = { ...h.backendState, guestSession: participant };
    await get().resyncAfterReconnect();
    await get().refreshReview(tab);
    get().setReviewDraft(tab, target, "unsent");
    get().toggleReviewMessage(tab, "comment");
    await get().previewReview(tab);
    expect(get().reviewLocalByTab[tab]?.preview?.messageIds).toEqual(["comment"]);
    h.backendState = { ...h.backendState, guestSession: { ...participant, role: "viewer" } };
    await get().resyncAfterReconnect();
    expect(canEditReview(get(), tab)).toBe(false);
    expect(get().reviewLocalByTab[tab]?.preview).toBeNull();
    expect(get().reviewLocalByTab[tab]?.drafts[key]?.text).toBe("unsent");
    await expect(get().postReviewDraft(tab, key)).rejects.toThrow();
    h.backendState = { ...h.backendState, guestSession: participant };
    await get().resyncAfterReconnect();
    expect(get().reviewLocalByTab[tab]?.messageIds).toEqual([]);
    expect(edit).not.toHaveBeenCalled();
    expect(h.sent).toEqual([]);
    h.backendState = { ...h.backendState, projects: [] };
    await get().resyncAfterReconnect();
    expect(get().reviewLocalByTab[tab]).toBeUndefined();
    expect(get().reviewsByTab[tab]).toBeUndefined();
  });
});
