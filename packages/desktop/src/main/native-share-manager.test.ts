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

    // Verify 0600 mode and zero plaintext secret/token on disk.
    const stat = fs.statSync(storeFile);
    expect(stat.mode & 0o777).toBe(0o600);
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
