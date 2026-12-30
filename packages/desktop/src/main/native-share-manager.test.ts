import { randomUUID } from "node:crypto";
import { reviewBody, reviewHash, type ReviewRange } from "@omp-ui/core/native-share-review";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  NATIVE_SHARE_DEFAULT_TTL_MS,
  NATIVE_SHARE_MAX_GUESTS_PER_TAB,
  NATIVE_SHARE_MAX_RECORDS_PER_SHARE,
  NATIVE_SHARE_MIN_TTL_MS,
} from "@omp-ui/core/native-share";
import {
  sharedDocHash,
  sharedDocSubstringHash,
  type SharedDocOp,
} from "@omp-ui/core/native-share-docs";
import type { RemoteState } from "@omp-ui/core/types";
import {
  NativeShareManager,
  classifyNativeShareSessionStatus,
  resolveShareOrigin,
  type NativeShareManagerDeps,
  type NativeShareSessionStatus,
} from "./native-share-manager";

const REMOTE_STATE: RemoteState = {
  status: "listening",
  enabled: true,
  bind: "localhost",
  port: 1234,
  tlsMode: "off",
  tlsFingerprint: null,
  advertiseLan: false,
  token: "tok",
  hasPassword: false,
  urls: ["http://127.0.0.1:1234/"],
  tokenUrls: ["http://127.0.0.1:1234/?t=tok"],
  webBundleMissing: false,
  error: null,
};

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function tempStoreFile(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-native-share-"));
  tempDirs.push(dir);
  return path.join(dir, "native-shares.json");
}

function harness(patch: Partial<NativeShareManagerDeps> = {}) {
  let approvalPinned = false;
  const deps: NativeShareManagerDeps = {
    enabled: () => true,
    remoteState: () => REMOTE_STATE,
    resolveShareOrigin: (remote) => resolveShareOrigin(remote),
    hostLabel: () => "devbox",
    sessionTitle: () => "Fix bug",
    sessionEligibility: () => ({
      live: true,
      owned: true,
      local: true,
      private: false,
      chat: false,
      mode: "rpc",
    }),
    sessionStatus: () => "live-eligible",
    needsWriteApprovalPin: () => !approvalPinned,
    pinWriteApproval: vi.fn(async () => {
      approvalPinned = true;
    }),
    disconnectGuest: vi.fn(),
    disconnectAllGuests: vi.fn(),
    refreshGuestRole: vi.fn(),
    detachGuestLink: vi.fn(),
    publishState: vi.fn(),
    publishPresence: vi.fn(),
    ...patch,
  };
  return { deps, manager: new NativeShareManager(deps) };
}

describe("shared session review", () => {
  const range: ReviewRange = {
    source: { kind: "branch", path: "src/main.ts" },
    revision: "a".repeat(64), quoteHash: "b".repeat(64), side: "new",
    firstRow: 0, lastRow: 0, startLine: 7, endLine: 7,
  };

  async function reviewHarness() {
    const binding = { root: "/project", runtimeKey: "runtime", sessionId: "session" };
    const { manager, deps } = harness({
      resolveReviewSources: async (_, ranges) => ({
        binding: { ...binding },
        results: ranges.map(() => ({ status: "current", quote: "+hello", path: "src/main.ts" })),
      }),
      onReviewChanged: vi.fn(),
    });
    const share = await manager.createShare("t", "participant", NATIVE_SHARE_MIN_TTL_MS);
    const redeemed = manager.redeem({
      shareId: share.link.shareId, secret: share.url.split("#")[1]!, displayName: "Alex", role: "participant",
    });
    if (!("token" in redeemed)) throw new Error("expected redemption");
    const auth = redeemed.auth;
    const { epoch } = (await manager.getReview(auth, "t"))!;
    const post = { epoch, opId: randomUUID(), kind: "post" as const, range, text: " root only " };
    return { manager, auth, deps, post, epoch, share, binding };
  }

  it("commits a retry once, orders simultaneous replies and detects stale status changes", async () => {
    const { manager, auth, deps, post, epoch } = await reviewHarness();
    const [a, b] = await Promise.all([manager.editReview(auth, "t", post), manager.editReview(auth, "t", post)]);
    expect(a).toEqual(b);
    expect(deps.onReviewChanged).toHaveBeenCalledExactlyOnceWith("t", epoch, 1);
    await expect(manager.editReview(auth, "t", { ...post, text: "different" })).rejects.toThrow(/already used/);
    const reply = { epoch, kind: "reply" as const, threadId: a.threadId, text: "first", opId: randomUUID() };
    await Promise.all([
      manager.editReview(null, "t", reply),
      manager.editReview(auth, "t", { ...reply, text: "second" }),
    ]);
    const status = { epoch, kind: "resolve" as const, threadId: a.threadId, expectedVersion: 2, opId: randomUUID() };
    await expect(manager.editReview(auth, "t", status)).rejects.toThrow(/changed/);
    const closing = manager.editReview(auth, "t", { ...status, expectedVersion: 3 });
    const lateReply = manager.editReview(auth, "t", { ...reply, opId: randomUUID() });
    await closing;
    await expect(lateReply).rejects.toThrow(/changed/);
    const thread = (await manager.getReview(null, "t"))!.threads[0]!;
    expect(thread.messages.map((m) => m.text)).toEqual(["root only", "first", "second"]);
    expect(thread.changedBy).toEqual(thread.messages[0]!.author);
    expect(thread.changedBy.key).not.toEqual(thread.messages[1]!.author.key);
    expect(JSON.stringify(thread)).not.toContain(auth.guestId);
    expect(manager.getChatMessages("t")).toEqual([]);
  });

  it("rejects delayed writes after a role change, approval loss, expiry or replacement", async () => {
    for (const reason of ["role", "unpin", "expire", "session", "revoke"]) {
      const { manager, deps, auth, post, binding } = await reviewHarness();
      const pending = manager.editReview(auth, "t", post);
      if (reason === "role") await manager.setGuestRole(auth.guestId, "viewer");
      if (reason === "unpin") deps.needsWriteApprovalPin = () => true;
      if (reason === "expire") manager.now = () => Date.now() + NATIVE_SHARE_DEFAULT_TTL_MS * 2;
      if (reason === "revoke") manager.kickGuest(auth.guestId);
      if (reason === "session") {
        binding.sessionId = "new";
        deps.reviewBindingCurrent = (_, b) => b.sessionId === binding.sessionId;
      }
      await expect(pending).rejects.toThrow(/denied|changed/);
      expect((await manager.getReview(null, "t"))?.threads ?? []).toEqual([]);
    }
  });

  it("coalesces owner reads without sharing authority and rejects mixed versions", async () => {
    const { manager, deps, auth, post, epoch } = await reviewHarness();
    const resolve = vi.fn(deps.resolveReviewSources!);
    deps.resolveReviewSources = resolve;
    const guest = manager.getReview(auth, "t");
    const owner = manager.getReview(null, "t");
    manager.kickGuest(auth.guestId);
    await expect(guest).rejects.toThrow(/denied/);
    expect((await owner)?.epoch).toEqual(epoch);
    expect(resolve).toHaveBeenCalledTimes(1);
    const posting = manager.editReview(null, "t", post);
    const pending = manager.getReview(null, "t");
    await posting;
    await expect(pending).rejects.toThrow(/changed/);
    expect(manager.checkReviewResponse(null, "t", epoch, 0)).toBe(false);
    await expect(manager.getReview(auth, "t")).rejects.toThrow(/denied/);
  });

  it("keeps the project discussion across tab stop and dormancy but not the last grant or Fleet owner switch", async () => {
    const { manager, deps, auth, post, epoch, binding } = await reviewHarness();
    const eligibility = deps.sessionEligibility;
    deps.sessionEligibility = (id) => ({ ...eligibility(id)!, projectKey: "local\0/project" });
    deps.resolveProject = () => ({ projectCwd: "/project", instanceId: null, projectName: "Project", liveEligibleTabIds: ["t"] });
    await manager.createProjectShare("/project", null, "viewer", NATIVE_SHARE_DEFAULT_TTL_MS);
    await manager.editReview(auth, "t", post);
    manager.stopShare("t");
    deps.sessionStatus = () => "dormant-eligible";
    manager.revokeIneligible();
    await expect(manager.getReview(null, "t")).rejects.toThrow(/denied/);
    deps.sessionStatus = () => "live-eligible";
    binding.runtimeKey = "resumed";
    expect(await manager.getReview(null, "t")).toMatchObject({ epoch, version: 1 });
    manager.stopProjectShare("/project", null);
    expect(await manager.getReview(null, "t")).toBeNull();
    await manager.createShare("t", "viewer", NATIVE_SHARE_DEFAULT_TTL_MS);
    const fresh = (await manager.getReview(null, "t"))!;
    expect(fresh.epoch).not.toBe(epoch);
    expect(fresh.threads).toEqual([]);
    deps.sessionEligibility = (id) => ({ ...eligibility(id)!, remoteInstanceId: "fleet" });
    expect((await manager.getReview(null, "t"))!.epoch).not.toBe(fresh.epoch);
  });

  it("reconstructs only the selected reply, rejects a changed quote and hides unsafe paths", async () => {
    const { manager, auth, deps, post, epoch, binding } = await reviewHarness();
    const { threadId } = await manager.editReview(null, "t", post);
    const { messageId } = await manager.editReview(auth, "t", {
      epoch, opId: randomUUID(), threadId, kind: "reply", text: "reply only",
    });
    const messageIds = [messageId!];
    const body = reviewBody((await manager.getReview(auth, "t"))!, messageIds);
    const selection = { epoch, messageIds, previewHash: reviewHash(body) };
    const prepared = await manager.prepareReview(auth, "t", selection);
    expect(prepared.body).toContain("reply only");
    expect(prepared.body).not.toContain("root only");
    expect(prepared.actor).toMatchObject({ kind: "guest", name: "Alex" });
    deps.resolveReviewSources = async () => ({ binding, results: [{ path: "src/main.ts", quote: null, status: "outdated" }] });
    await expect(manager.prepareReview(auth, "t", selection)).rejects.toThrow(/changed/);
    deps.resolveReviewSources = async () => ({ binding, results: [{ path: "", quote: null, status: "unavailable" }] });
    const unavailable = (await manager.getReview(auth, "t"))!;
    expect(JSON.stringify(unavailable)).not.toContain("src/main.ts");
    expect(unavailable.threads[0]!.anchor.quote).toBeNull();
    await expect(manager.editReview(auth, "t", {
      epoch, opId: randomUUID(), threadId, kind: "reply", text: "unsafe",
    })).rejects.toThrow(/unavailable/);
  });

  it("withholds a changed historical Turn quote, including after a fresh read for Send", async () => {
    const { manager, auth, deps, post, binding, epoch } = await reviewHarness();
    let fingerprint = "first";
    deps.resolveReviewSources = async () => ({
      binding, results: [{ path: "src/main.ts", quote: "+hello", status: "current", fingerprint }],
    });
    const ack = await manager.editReview(auth, "t", {
      ...post, range: { ...range, source: { kind: "turn", toolCallId: "edit", fileIndex: 0, spawnId: null } },
    });
    const snapshot = (await manager.getReview(null, "t"))!;
    const messageIds = [ack.messageId!];
    const selection = { epoch, messageIds, previewHash: reviewHash(reviewBody(snapshot, messageIds)) };
    const previous = manager.getReview(auth, "t");
    fingerprint = "second";
    const sending = manager.prepareReview(auth, "t", selection);
    expect((await previous)?.threads[0]?.anchor.quote).toBe("+hello");
    await expect(sending).rejects.toThrow(/changed/);
    expect((await manager.getReview(null, "t"))!.threads[0]!.anchor).toMatchObject({ status: "outdated", quote: null });
    await manager.editReview(auth, "t", {
      epoch, opId: randomUUID(), kind: "reply", threadId: ack.threadId, text: "Still relevant",
    });
    expect((await manager.getReview(null, "t"))!.threads[0]!.messages[1]?.text).toBe("Still relevant");
  });

  it("accounts for JSON-escaped quote bytes and keeps existing discussions when full", async () => {
    const { manager, auth, deps, post, binding } = await reviewHarness();
    deps.resolveReviewSources = async (_, ranges) => ({
      binding, results: ranges.map(() => ({ path: "src/main.ts", quote: "+".padEnd(8192, "\x01"), status: "current" })),
    });
    for (let i = 0; i < 40; i++) await manager.editReview(auth, "t", { ...post, opId: randomUUID() });
    await expect((async () => {
      for (let i = 0; i < 4; i++) await manager.editReview(auth, "t", { ...post, opId: randomUUID() });
    })()).rejects.toThrow(/storage/);
    const snapshot = (await manager.getReview(auth, "t"))!;
    expect(snapshot.threads[0]?.messages[0]?.text).toBe("root only");
    expect(Buffer.byteLength(JSON.stringify(snapshot))).toBeLessThanOrEqual(2 * 1024 * 1024);
  });
});

describe("classifyNativeShareSessionStatus (#1922)", () => {
  it("treats freshly created sessions with movedTo omitted (undefined) as live-eligible", () => {
    expect(
      classifyNativeShareSessionStatus(
        { mode: "rpc-ui", private: false, chat: false, settledAtMs: null },
        "rpc-ui",
      ),
    ).toBe("live-eligible");
    expect(
      classifyNativeShareSessionStatus(
        { mode: "rpc-ui", private: false, chat: false, movedTo: undefined, settledAtMs: null },
        "rpc-ui",
      ),
    ).toBe("live-eligible");
    expect(
      classifyNativeShareSessionStatus(
        { mode: "rpc-ui", private: false, chat: false, movedTo: null, settledAtMs: null },
        undefined,
      ),
    ).toBe("dormant-eligible");
  });

  it("marks moved, settled, private, chat, or non-rpc-ui sessions ineligible", () => {
    expect(
      classifyNativeShareSessionStatus(
        {
          mode: "rpc-ui",
          movedTo: { instanceId: "box", tabId: "t2", label: "box", movedAtMs: 1 },
          settledAtMs: null,
        },
        "rpc-ui",
      ),
    ).toBe("ineligible");
    expect(
      classifyNativeShareSessionStatus(
        { mode: "rpc-ui", movedTo: null, settledAtMs: 1_700_000_000_000 },
        "rpc-ui",
      ),
    ).toBe("ineligible");
    expect(
      classifyNativeShareSessionStatus({ mode: "rpc-ui", private: true, settledAtMs: null }, "rpc-ui"),
    ).toBe("ineligible");
    expect(
      classifyNativeShareSessionStatus({ mode: "rpc-ui", chat: true, settledAtMs: null }, "rpc-ui"),
    ).toBe("ineligible");
    expect(
      classifyNativeShareSessionStatus({ mode: "pty", settledAtMs: null }, "pty"),
    ).toBe("ineligible");
    expect(classifyNativeShareSessionStatus(undefined, "rpc-ui")).toBe("ineligible");
  });
});

describe("NativeShareManager chat digest ack-gated settlement", () => {
  it("keeps unread chat messages recoverable when omp rejects a prompt and commits on accept", () => {
    const delivered: string[][] = [];
    const { manager } = harness({
      publishChatDelivered: (_tabId, ids) => delivered.push(ids),
    });
    const m1 = manager.appendChatMessage("tab-1", { kind: "guest", id: "g1", name: "Alex" }, "check tests");
    const peek1 = manager.peekUnreadChatDigest("tab-1");
    expect(peek1?.messageIds).toEqual([m1.id]);

    // While in-flight, a concurrent prompt does not duplicate the same digest.
    manager.markChatDigestInFlight("tab-1", "cmd-1", peek1!.messageIds);
    expect(manager.peekUnreadChatDigest("tab-1")).toBeNull();

    // Rejection releases the message back to unread.
    manager.settleChatDigest("tab-1", "cmd-1", false);
    expect(delivered).toEqual([]);
    const peek2 = manager.peekUnreadChatDigest("tab-1");
    expect(peek2?.messageIds).toEqual([m1.id]);

    // Acceptance commits delivery and publishes chatDelivered.
    manager.markChatDigestInFlight("tab-1", "cmd-2", peek2!.messageIds);
    manager.settleChatDigest("tab-1", "cmd-2", true);
    expect(delivered).toEqual([[m1.id]]);
    expect(manager.peekUnreadChatDigest("tab-1")).toBeNull();
  });

  it("releases stale in-flight digests after the 30s TTL if no response arrives", () => {
    let clock = 1_700_000_000_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => clock);
    try {
      const { manager } = harness();
      const m1 = manager.appendChatMessage("tab-1", { kind: "guest", id: "g1", name: "Alex" }, "ping");
      manager.markChatDigestInFlight("tab-1", "cmd-lost", [m1.id]);
      expect(manager.peekUnreadChatDigest("tab-1")).toBeNull();

      clock += 31_000;
      expect(manager.peekUnreadChatDigest("tab-1")?.messageIds).toEqual([m1.id]);
    } finally {
      nowSpy.mockRestore();
    }
  });
});

describe("NativeShareManager", () => {
  it("supports multiple concurrent links on one tab with labels and use caps", async () => {
    const { manager } = harness();
    const viewer = await manager.createShare("tab-1", "viewer", NATIVE_SHARE_DEFAULT_TTL_MS, {
      label: "Design review",
      maxUses: null,
    });
    const collab = await manager.createShare("tab-1", "participant", NATIVE_SHARE_DEFAULT_TTL_MS, {
      label: "Alex 1-use",
      maxUses: 1,
    });

    const tabs = manager.list();
    expect(tabs).toHaveLength(1);
    expect(tabs[0]!.links).toHaveLength(2);
    expect(tabs[0]!.links.map((l) => l.label)).toEqual(["Design review", "Alex 1-use"]);

    const secret = collab.url.split("#")[1]!;
    const first = manager.redeem({
      shareId: collab.link.shareId,
      secret,
      displayName: "Alex",
      role: "participant",
    });
    expect("token" in first).toBe(true);

    const second = manager.redeem({
      shareId: collab.link.shareId,
      secret,
      displayName: "Sam",
      role: "participant",
    });
    expect(second).toEqual({
      status: 410,
      error: "This share link has reached its use limit.",
    });
    // Exhausted link is no longer discoverable via lookupShare.
    expect(manager.lookupShare(collab.link.shareId)).toBeNull();
    // Viewer link remains active.
    expect(manager.lookupShare(viewer.link.shareId)).not.toBeNull();
  });

  it("revokes a link while optionally keeping or kicking its guests", async () => {
    const { deps, manager } = harness();
    const linkA = await manager.createShare("tab-1", "viewer", NATIVE_SHARE_DEFAULT_TTL_MS);
    const linkB = await manager.createShare("tab-1", "viewer", NATIVE_SHARE_DEFAULT_TTL_MS);
    const rA = manager.redeem({
      shareId: linkA.link.shareId,
      secret: linkA.url.split("#")[1]!,
      displayName: "Alice",
      role: "viewer",
    });
    const rB = manager.redeem({
      shareId: linkB.link.shareId,
      secret: linkB.url.split("#")[1]!,
      displayName: "Bob",
      role: "viewer",
    });
    if (!("token" in rA) || !("token" in rB)) throw new Error("expected redemptions");

    // Revoke linkA keeping guests.
    manager.revokeLink(linkA.link.shareId, false);
    const authA = manager.resolveGuestToken(rA.token);
    expect(authA).not.toBeNull();
    expect(authA!.shareId).toBeNull();
    expect(deps.disconnectGuest).not.toHaveBeenCalled();
    expect(deps.detachGuestLink).toHaveBeenCalledWith(rA.auth.guestId);

    // Revoke linkB kicking guests.
    manager.revokeLink(linkB.link.shareId, true);
    expect(manager.resolveGuestToken(rB.token)).toBeNull();
    expect(deps.disconnectGuest).toHaveBeenCalledWith(rB.auth.guestId, "share-stopped");
  });

  it("promotes and demotes a guest in place, pinning write approval on promotion", async () => {
    let approvalPinned = false;
    const pinWriteApproval = vi.fn(async () => {
      approvalPinned = true;
    });
    const { deps, manager } = harness({
      needsWriteApprovalPin: () => !approvalPinned,
      pinWriteApproval,
    });
    const created = await manager.createShare("tab-1", "viewer", NATIVE_SHARE_DEFAULT_TTL_MS);
    const redeemed = manager.redeem({
      shareId: created.link.shareId,
      secret: created.url.split("#")[1]!,
      displayName: "Alex",
      role: "viewer",
    });
    if (!("token" in redeemed)) throw new Error("expected redemption");

    await manager.setGuestRole(redeemed.auth.guestId, "participant");
    expect(pinWriteApproval).toHaveBeenCalledWith("tab-1");
    expect(deps.refreshGuestRole).toHaveBeenCalledWith(redeemed.auth.guestId, "participant");
    expect(manager.resolveGuestToken(redeemed.token)?.role).toBe("participant");

    await manager.setGuestRole(redeemed.auth.guestId, "viewer");
    expect(deps.refreshGuestRole).toHaveBeenCalledWith(redeemed.auth.guestId, "viewer");
    expect(manager.resolveGuestToken(redeemed.token)?.role).toBe("viewer");
  });

  it("revokes only participant links and guests when switching to yolo, preserving viewers", async () => {
    let approvalPinned = true;
    const { deps, manager } = harness({
      needsWriteApprovalPin: () => !approvalPinned,
    });
    const viewerLink = await manager.createShare("tab-1", "viewer", NATIVE_SHARE_DEFAULT_TTL_MS);
    const collabLink = await manager.createShare("tab-1", "participant", NATIVE_SHARE_DEFAULT_TTL_MS);
    const rV = manager.redeem({
      shareId: viewerLink.link.shareId,
      secret: viewerLink.url.split("#")[1]!,
      displayName: "Viewer",
      role: "viewer",
    });
    const rP = manager.redeem({
      shareId: collabLink.link.shareId,
      secret: collabLink.url.split("#")[1]!,
      displayName: "Collab",
      role: "participant",
    });
    if (!("token" in rV) || !("token" in rP)) throw new Error("expected redemptions");

    approvalPinned = false;
    manager.revokeIneligible();

    expect(deps.disconnectGuest).toHaveBeenCalledWith(rP.auth.guestId, "approval-unpinned");
    expect(manager.resolveGuestToken(rP.token)).toBeNull();
    expect(manager.resolveGuestToken(rV.token)).not.toBeNull();
    expect(manager.list()[0]!.links.map((l) => l.shareId)).toEqual([viewerLink.link.shareId]);
  });

  it("persists digests with 0600, survives restart, serves paused while dormant, and resumes", async () => {
    const storeFile = tempStoreFile();
    const { manager: first } = harness({ storeFile });
    const created = await first.createShare("tab-1", "viewer", NATIVE_SHARE_DEFAULT_TTL_MS, {
      label: "Persisted",
    });
    const secret = created.url.split("#")[1]!;
    const redeemed = first.redeem({
      shareId: created.link.shareId,
      secret,
      displayName: "Alex",
      role: "viewer",
    });
    if (!("token" in redeemed)) throw new Error("expected redemption");
    first.suspendAll();

    // Verify zero plaintext secret/token on disk. NTFS reports 0666 rather
    // than POSIX mode bits, so only assert 0600 on platforms that enforce it.
    if (process.platform !== "win32") {
      const stat = fs.statSync(storeFile);
      expect(stat.mode & 0o777).toBe(0o600);
    }
    const raw = fs.readFileSync(storeFile, "utf8");
    expect(raw).not.toContain(secret);
    expect(raw).not.toContain(redeemed.token);

    // Boot a second manager with the tab initially dormant.
    let status: NativeShareSessionStatus = "dormant-eligible";
    const { manager: second } = harness({
      storeFile,
      sessionStatus: () => status,
    });
    second.revokeIneligible();
    expect(second.list()[0]!.links[0]!.url).toBeNull();
    expect(second.lookupShare(created.link.shareId)).toEqual({
      status: "paused",
      hostLabel: "devbox",
      sessionTitle: "Fix bug",
      scopeKind: "tab",
    });
    expect(second.resolveGuestToken(redeemed.token)).toBeNull();

    // Host resumes the tab: guest cookie and link work again.
    status = "live-eligible";
    expect(second.resolveGuestToken(redeemed.token)?.displayName).toBe("Alex");
    expect(second.lookupShare(created.link.shareId)).toMatchObject({
      status: "active",
      shareId: created.link.shareId,
    });
  });

  it("publishes and notifies revocation when a share and detached guest expire", async () => {
    const { deps, manager } = harness();
    const created = await manager.createShare("tab-1", "viewer", NATIVE_SHARE_MIN_TTL_MS);
    const secret = created.url.split("#")[1]!;
    const redeemed = manager.redeem({
      shareId: created.link.shareId,
      secret,
      displayName: "Alex",
      role: "viewer",
    });
    if (!("token" in redeemed)) throw new Error("expected redemption");
    manager.onGuestConnected(redeemed.auth.guestId);
    manager.now = () => created.link.expiresAtMs + 1;
    expect(manager.list()).toEqual([]);
    expect(deps.disconnectGuest).toHaveBeenCalledWith(redeemed.auth.guestId, "share-expired");
  });

  it("bounds retained disconnected guest records and enforces connected guest cap", async () => {
    const { manager } = harness();
    const created = await manager.createShare("tab-1", "viewer", NATIVE_SHARE_DEFAULT_TTL_MS);
    const secret = created.url.split("#")[1]!;
    for (let i = 0; i < NATIVE_SHARE_MAX_RECORDS_PER_SHARE + 4; i++) {
      const result = manager.redeem({
        shareId: created.link.shareId,
        secret,
        displayName: `Guest ${i}`,
        role: "viewer",
      });
      expect("token" in result).toBe(true);
      if ("token" in result) {
        manager.onGuestDisconnected(result.auth.guestId);
      }
    }
    expect(manager.list()[0]!.guests.length).toBeLessThanOrEqual(NATIVE_SHARE_MAX_RECORDS_PER_SHARE);
    expect(NATIVE_SHARE_MAX_GUESTS_PER_TAB).toBe(16);
  });

  it("kicks a guest with guest-kicked reason and one state publish", async () => {
    const { deps, manager } = harness();
    const created = await manager.createShare("tab-1", "viewer", NATIVE_SHARE_DEFAULT_TTL_MS);
    const redeemed = manager.redeem({
      shareId: created.link.shareId,
      secret: created.url.split("#")[1]!,
      displayName: "Alex",
      role: "viewer",
    });
    if (!("token" in redeemed)) throw new Error("expected redemption");
    manager.onGuestConnected(redeemed.auth.guestId);
    vi.mocked(deps.disconnectGuest).mockClear();
    vi.mocked(deps.publishState).mockClear();
    manager.kickGuest(redeemed.auth.guestId);
    expect(deps.disconnectGuest).toHaveBeenCalledExactlyOnceWith(redeemed.auth.guestId, "guest-kicked");
    expect(deps.publishState).toHaveBeenCalledTimes(1);
    expect(manager.list()[0]!.guests).toHaveLength(0);
  });

  it("recovers from corrupt JSON on next share while refusing to clobber unreadable files", async () => {
    const corruptFile = tempStoreFile();
    fs.writeFileSync(corruptFile, "{corrupt json", { mode: 0o600 });
    // Directory at store path triggers EISDIR (a read error, not ENOENT/corrupt).
    const unreadableFile = tempStoreFile();
    fs.mkdirSync(unreadableFile);
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const { manager: corruptMgr } = harness({ storeFile: corruptFile });
      expect(errSpy).toHaveBeenCalledWith(expect.stringContaining("failed to load"));
      await corruptMgr.createShare("tab-1", "viewer", NATIVE_SHARE_DEFAULT_TTL_MS);
      expect(JSON.parse(fs.readFileSync(corruptFile, "utf8")).links).toHaveLength(1);

      const { manager: unreadableMgr } = harness({ storeFile: unreadableFile });
      await unreadableMgr.createShare("tab-1", "viewer", NATIVE_SHARE_DEFAULT_TTL_MS);
      expect(fs.statSync(unreadableFile).isDirectory()).toBe(true);
    } finally {
      errSpy.mockRestore();
    }
  });

  it("excludes exhausted links from the per-tab active link cap while preserving 410 responses", async () => {
    const { manager } = harness();
    for (let i = 0; i < 16; i++) {
      const created = await manager.createShare("tab-1", "viewer", NATIVE_SHARE_DEFAULT_TTL_MS, {
        maxUses: 1,
      });
      const redeemed = manager.redeem({
        shareId: created.link.shareId,
        secret: created.url.split("#")[1]!,
        displayName: `Guest ${i}`,
        role: "viewer",
      });
      expect("token" in redeemed).toBe(true);
    }
    // 17th link succeeds because the first 16 are exhausted.
    const extra = await manager.createShare("tab-1", "viewer", NATIVE_SHARE_DEFAULT_TTL_MS);
    expect(extra.link.shareId).toBeTruthy();
  });
});

describe("shared documents host authority", () => {
  const DOC_EPOCH = "01234567-89ab-4cde-8123-456789abcdef";

  async function docHarness() {
    const sendToGuest = vi.fn();
    const onSharedDocChanged = vi.fn();
    const { manager, deps } = harness({
      needsWriteApprovalPin: () => false,
      sendToGuest,
      onSharedDocChanged,
      storeFile: tempStoreFile(),
    });
    const created = await manager.createShare("tab-1", "participant", NATIVE_SHARE_DEFAULT_TTL_MS);
    const redeemed = manager.redeem({
      shareId: created.link.shareId,
      secret: created.url.split("#")[1]!,
      displayName: "Alex",
      role: "participant",
    });
    if (!("token" in redeemed)) throw new Error("redeem failed");
    const auth = manager.resolveGuestToken(redeemed.token)!;
    const grant = manager.ownerEditSharedDoc({
      kind: "create", tabId: "tab-1", epoch: DOC_EPOCH, title: "Notes", text: "Hello world",
    })!;
    manager.ownerEditSharedDoc({
      kind: "grant", docId: grant.docId, principal: "guest",
      principalId: auth.guestId, access: "edit",
    });
    return { manager, deps, auth, grant, sendToGuest, onSharedDocChanged };
  }

  function op(id: string, from: number, to: number, insert: string, baseRevision: number): SharedDocOp {
    const base = baseRevision <= 1 ? "Hello world" : baseRevision === 2 ? "Hello world!" : "Hello world!?";
    return {
      opId: id,
      epoch: DOC_EPOCH,
      baseRevision,
      context: {
        before: base.slice(Math.max(0, from - 20), from),
        after: base.slice(to, to + 20),
        offset: from,
      },
      from,
      to,
      insert,
    };
  }

  it("enforces read-only vs edit grants and emits revocation on kickGuest", async () => {
    const { manager, auth, grant, sendToGuest } = await docHarness();
    expect(manager.sharedDocGrantsForAuth(auth, "tab-1")).toEqual([
      { docId: grant.docId, tabId: "tab-1", title: "Notes", access: "edit" },
    ]);
    expect(manager.sharedDocOpen(null, "tab-1", grant.docId)?.text).toBe("Hello world");

    manager.ownerEditSharedDoc({
      kind: "grant", docId: grant.docId, principal: "guest",
      principalId: auth.guestId, access: "read",
    });
    expect(() => manager.sharedDocApply(auth, "tab-1", grant.docId,
      { ...op("11111111-89ab-4cde-8123-456789abcdef", 11, 11, "!", 1), epoch: DOC_EPOCH })).toThrow("Forbidden");
    expect(manager.sharedDocOpen(auth, "tab-1", grant.docId)?.text).toBe("Hello world");

    manager.ownerEditSharedDoc({
      kind: "grant", docId: grant.docId, principal: "guest",
      principalId: auth.guestId, access: "edit",
    });
    expect(manager.sharedDocOpen(null, "tab-1", grant.docId)!.epoch).toBe(DOC_EPOCH);
    const ack = manager.sharedDocApply(auth, "tab-1", grant.docId,
      op("11111111-89ab-4cde-8123-456789abcdef", 11, 11, "!", 1));
    expect(ack.conflict).toBeUndefined();
    expect(ack.text).toBe("Hello world!");
    expect(ack.revision).toBe(2);
    expect(manager.checkSharedDocResponse(auth, "tab-1", grant.docId, DOC_EPOCH, 2)).toBe(true);

    manager.kickGuest(auth.guestId);
    expect(sendToGuest).toHaveBeenCalledWith(
      auth.guestId, "shared-doc:revoked", ["tab-1", grant.docId, "guest-kicked"],
    );
    expect(manager.checkSharedDocResponse(auth, "tab-1", grant.docId, DOC_EPOCH, 2)).toBe(false);
    expect(() => manager.sharedDocApply(auth, "tab-1", grant.docId,
      { ...op("22222222-89ab-4cde-8123-456789abcdef", 12, 12, "?", 2), epoch: DOC_EPOCH })).toThrow("Forbidden");
  });

  it("lets the host edit a shared document", async () => {
    const { manager, grant } = await docHarness();
    const ack = manager.sharedDocApply(null, "tab-1", grant.docId, op("11111111-89ab-4cde-8123-456789abcdef", 11, 11, "!", 1));
    expect(ack.text).toBe("Hello world!");
  });

  it("tells only the guests who lost a document, and leaves other sessions alone", async () => {
    const { manager, auth, grant, sendToGuest } = await docHarness();
    const created = await manager.createShare("tab-2", "participant", NATIVE_SHARE_DEFAULT_TTL_MS);
    const other = manager.redeem({
      shareId: created.link.shareId, secret: created.url.split("#")[1]!, displayName: "Bob", role: "participant",
    });
    if (!("token" in other)) throw new Error("redeem failed");
    manager.revokeSharedDocAccess(null, "tab-1", "share-stopped");
    expect(sendToGuest.mock.calls).toEqual([[auth.guestId, "shared-doc:revoked", ["tab-1", grant.docId, "share-stopped"]]]);
  });

  it("gates shared sketches by role, approval posture and session", async () => {
    let unpinned = false;
    const { manager, auth, deps } = await docHarness();
    deps.needsWriteApprovalPin = () => unpinned;
    expect(manager.authorizeSharedSketch(null, "tab-1", "host")).toMatchObject({ kind: "host" });
    expect(manager.authorizeSharedSketch(auth, "tab-1", "edit")).toMatchObject({ key: `guest:${auth.guestId}`, name: "Alex" });
    expect(() => manager.authorizeSharedSketch(auth, "tab-1", "host")).toThrow("Forbidden");
    expect(() => manager.authorizeSharedSketch(auth, "tab-2", "read")).toThrow("Forbidden");
    unpinned = true;
    expect(() => manager.authorizeSharedSketch(auth, "tab-1", "edit")).toThrow("Forbidden");
    unpinned = false;
    await manager.setGuestRole(auth.guestId, "viewer");
    expect(manager.authorizeSharedSketch(auth, "tab-1", "read")).toMatchObject({ kind: "guest" });
    expect(() => manager.authorizeSharedSketch(auth, "tab-1", "edit")).toThrow("Forbidden");
  });

  it("verifies exact selection hashes for explicit send to agent", async () => {
    const { manager, auth, grant } = await docHarness();
    const revision = manager.sharedDocOpen(auth, "tab-1", grant.docId)!;
    const selection = {
      docId: grant.docId,
      epoch: DOC_EPOCH,
      revision: revision.revision,
      hash: revision.hash,
      from: 0,
      to: 5,
      quoteHash: sharedDocSubstringHash("Hello"),
    };
    const prepared = manager.prepareSharedDocSend(auth, "tab-1", selection);
    expect(prepared.quote).toBe("Hello");
    expect(prepared.author.name).toBe("Alex");
    expect(() => manager.prepareSharedDocSend(auth, "tab-1", { ...selection, quoteHash: "b".repeat(64) }))
      .toThrow("Selection quote hash mismatch");
    expect(() => manager.prepareSharedDocSend(auth, "tab-1", { ...selection, hash: "c".repeat(64) }))
      .toThrow();
  });

  it("persists accepted revisions and keeps presence empty after restart", async () => {
    const { manager, deps, auth, grant } = await docHarness();
    const ack = manager.sharedDocApply(auth, "tab-1", grant.docId,
      op("11111111-89ab-4cde-8123-456789abcdef", 11, 11, "!", 1));
    manager.setSharedDocPresence(auth, "tab-1", grant.docId, {
      author: { key: `guest:${auth.guestId}`, name: "Alex", kind: "guest" },
      anchor: 3, head: 6, hidePresence: false,
    });
    expect(manager.sharedDocSync(auth, "tab-1", grant.docId, { sinceRevision: 1 }).cursors).toHaveLength(1);
    manager.suspendAll();

    const restarted = new NativeShareManager(deps);
    expect(() => restarted.sharedDocApply(auth, "tab-1", grant.docId,
      { ...op("22222222-89ab-4cde-8123-456789abcdef", 12, 12, "?", 2), epoch: DOC_EPOCH })).not.toThrow();
    expect(restarted.sharedDocOpen(null, "tab-1", grant.docId)?.text).toBe("Hello world!?");
    expect(restarted.sharedDocSync(auth, "tab-1", grant.docId, { sinceRevision: 0 }).cursors).toEqual([]);
    expect(sharedDocHash(DOC_EPOCH, 2, "Hello world!")).toBe(ack.hash!);
  });
});

describe("NativeShareManager one-time user-bound invite links", () => {
  it("forces maxUses=1, persists guestDisplayName across reload, and keeps lookupShare scanner-safe", async () => {
    const storeFile = tempStoreFile();
    const { manager, deps } = harness({ storeFile });
    const created = await manager.createShare("tab-1", "viewer", NATIVE_SHARE_DEFAULT_TTL_MS, {
      guestDisplayName: "Alex Rivera",
      maxUses: 99,
    });
    expect(created.link.guestDisplayName).toBe("Alex Rivera");
    expect(created.link.label).toBe("Alex Rivera");
    expect(created.link.maxUses).toBe(1);

    const lookup = manager.lookupShare(created.link.shareId);
    expect(lookup).toMatchObject({
      status: "active",
      shareId: created.link.shareId,
      hasBoundDisplayName: true,
    });
    expect(JSON.stringify(lookup)).not.toContain("Alex Rivera");

    const secret = new URL(created.url).hash.slice(1);
    const preview = manager.previewShare({ shareId: created.link.shareId, secret });
    expect(preview).toMatchObject({
      shareId: created.link.shareId,
      guestDisplayName: "Alex Rivera",
      role: "viewer",
    });
    expect(manager.previewShare({ shareId: created.link.shareId, secret: "wrong-secret" })).toMatchObject({
      status: 401,
    });

    // Reload from disk and verify bound name still enforced
    manager.suspendAll();
    const restarted = new NativeShareManager(deps);
    const reloadedLookup = restarted.lookupShare(created.link.shareId);
    expect(reloadedLookup).toMatchObject({ status: "active", hasBoundDisplayName: true });
    expect(restarted.previewShare({ shareId: created.link.shareId, secret })).toMatchObject({
      guestDisplayName: "Alex Rivera",
    });

    // Redeem ignores any tampered client-supplied displayName and consumes the single use
    const redeemed = restarted.redeem({
      shareId: created.link.shareId,
      secret,
      displayName: "Mallory",
      role: "viewer",
    });
    expect("auth" in redeemed).toBe(true);
    if ("auth" in redeemed) {
      expect(redeemed.auth.displayName).toBe("Alex Rivera");
    }

    // Second preview and second redeem both fail with 410
    expect(restarted.previewShare({ shareId: created.link.shareId, secret })).toMatchObject({ status: 410 });
    expect(
      restarted.redeem({ shareId: created.link.shareId, secret, role: "viewer" }),
    ).toMatchObject({ status: 410 });
  });

  it("forces maxUses=1 and validates guestDisplayName on project-scoped links", async () => {
    const { manager } = harness({
      resolveProject: () => ({
        projectCwd: "/repo",
        instanceId: null,
        projectName: "Repo",
        liveEligibleTabIds: ["tab-1"],
      }),
    });
    await expect(
      manager.createProjectShare("/repo", null, "viewer", NATIVE_SHARE_DEFAULT_TTL_MS, {
        guestDisplayName: "   ",
      }),
    ).rejects.toThrow(/Invitee name/);

    const created = await manager.createProjectShare("/repo", null, "viewer", NATIVE_SHARE_DEFAULT_TTL_MS, {
      guestDisplayName: "Sam",
      maxUses: null,
    });
    expect(created.link.maxUses).toBe(1);
    expect(created.link.guestDisplayName).toBe("Sam");
    const secret = new URL(created.url).hash.slice(1);
    const redeemed = manager.redeem({ shareId: created.link.shareId, secret, role: "viewer" });
    expect("auth" in redeemed && redeemed.auth.displayName).toBe("Sam");
  });

  it("rejects persisted links with a corrupted guestDisplayName instead of unbinding them", async () => {
    const storeFile = tempStoreFile();
    const { manager, deps } = harness({ storeFile });
    const created = await manager.createShare("tab-1", "viewer", NATIVE_SHARE_DEFAULT_TTL_MS, {
      guestDisplayName: "Alex",
    });
    manager.suspendAll();

    const raw = JSON.parse(fs.readFileSync(storeFile, "utf8")) as {
      links: Array<Record<string, unknown>>;
    };
    raw.links[0]!.guestDisplayName = "   ";
    fs.writeFileSync(storeFile, JSON.stringify(raw));

    const restarted = new NativeShareManager(deps);
    expect(restarted.lookupShare(created.link.shareId)).toBeNull();
  });
});
