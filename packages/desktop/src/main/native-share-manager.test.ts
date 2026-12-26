import { describe, expect, it, vi } from "vitest";
import {
  NATIVE_SHARE_DEFAULT_TTL_MS,
  NATIVE_SHARE_MAX_GUESTS_PER_TAB,
  NATIVE_SHARE_MIN_TTL_MS,
  NATIVE_SHARE_MAX_RECORDS_PER_SHARE,
} from "@omp-ui/core/native-share";
import type { RemoteState } from "@omp-ui/core/types";
import { NativeShareManager, resolveShareOrigin, type NativeShareManagerDeps } from "./native-share-manager";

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

function harness(patch: Partial<NativeShareManagerDeps> = {}) {
  let approvalPinned = false;
  const deps: NativeShareManagerDeps = {
    enabled: () => true,
    remoteState: () => REMOTE_STATE,
    resolveShareOrigin: (remote) => resolveShareOrigin(remote),
    hostLabel: () => "devbox",
    sessionTitle: () => "Fix bug",
    sessionEligibility: () => ({
      live: true, owned: true, local: true, private: false, chat: false, mode: "rpc",
    }),
    needsWriteApprovalPin: () => !approvalPinned,
    pinWriteApproval: vi.fn(async () => { approvalPinned = true; }),
    disconnectGuest: vi.fn(),
    disconnectShare: vi.fn(),
    disconnectAllGuests: vi.fn(),
    publishState: vi.fn(),
    publishPresence: vi.fn(),
    ...patch,
  };
  return { deps, manager: new NativeShareManager(deps) };
}

describe("NativeShareManager", () => {
  it("publishes and notifies revocation when a share expires", async () => {
    const { deps, manager } = harness();
    const share = await manager.createShare("tab-1", "viewer", NATIVE_SHARE_MIN_TTL_MS);
    const onRevoked = vi.fn();
    deps.onRevoked = onRevoked;
    const publishState = vi.fn();
    deps.publishState = publishState;
    const secret = share.url.split("#")[1]!;
    const redeemed = manager.redeem({ shareId: share.shareId, secret, displayName: "Alex", role: "viewer" });
    if (!("token" in redeemed)) throw new Error("expected redemption");
    manager.resolveGuestToken(redeemed.token);
    const guestId = manager.list()[0]!.guests[0]!.guestId;
    manager.onGuestConnected(guestId);
    manager.now = () => share.expiresAtMs + 1;
    expect(manager.list()).toEqual([]);
    expect(onRevoked).toHaveBeenCalledWith([guestId], [share.shareId]);
    expect(publishState).toHaveBeenCalledWith([]);
  });

  it("bounds retained disconnected guest records", async () => {
    const { manager } = harness();
    const share = await manager.createShare("tab-1", "viewer", NATIVE_SHARE_DEFAULT_TTL_MS);
    const secret = share.url.split("#")[1]!;
    for (let i = 0; i < NATIVE_SHARE_MAX_RECORDS_PER_SHARE + 4; i++) {
      const result = manager.redeem({ shareId: share.shareId, secret, displayName: `Guest ${i}`, role: "viewer" });
      expect("token" in result).toBe(true);
      if ("token" in result) manager.onGuestDisconnected(manager.resolveGuestToken(result.token)!.guestId);
    }
    expect(manager.list()[0]!.guests.length).toBeLessThanOrEqual(NATIVE_SHARE_MAX_RECORDS_PER_SHARE);
  });

  it("kicks a guest with one disconnect and one state publish", async () => {
    const { deps, manager } = harness();
    const share = await manager.createShare("tab-1", "viewer", NATIVE_SHARE_DEFAULT_TTL_MS);
    const secret = share.url.split("#")[1]!;
    const redeemed = manager.redeem({ shareId: share.shareId, secret, displayName: "Alex", role: "viewer" });
    if (!("token" in redeemed)) throw new Error("expected redemption");
    const guestId = manager.resolveGuestToken(redeemed.token)!.guestId;
    manager.onGuestConnected(guestId);
    vi.mocked(deps.disconnectGuest).mockClear();
    vi.mocked(deps.publishState).mockClear();
    manager.kickGuest(guestId);
    expect(deps.disconnectGuest).toHaveBeenCalledExactlyOnceWith(guestId);
    expect(deps.publishState).toHaveBeenCalledTimes(1);
    expect(manager.list()[0]!.guests).toHaveLength(0);
  });

  it("does not create a share if native sharing is disabled during the async pin", async () => {
    let enabled = true;
    let release!: () => void;
    let pinStarted!: () => void;
    const started = new Promise<void>((resolve) => { pinStarted = resolve; });
    const pin = new Promise<void>((resolve) => { release = resolve; });
    const { manager } = harness({
      enabled: () => enabled,
      pinWriteApproval: async () => { pinStarted(); await pin; },
    });
    const creating = manager.createShare("tab-1", "participant", NATIVE_SHARE_DEFAULT_TTL_MS);
    await started;
    enabled = false;
    release();
    await expect(creating).rejects.toThrow(/disabled while creating/);
    expect(manager.list()).toEqual([]);
  });

  it("serializes concurrent createShare calls so only the last share stays active", async () => {
    let pinned = false;
    let release!: () => void;
    const pin = new Promise<void>((resolve) => { release = resolve; });
    const { manager } = harness({
      needsWriteApprovalPin: () => !pinned,
      pinWriteApproval: vi.fn(async () => { await pin; pinned = true; }),
    });
    const first = manager.createShare("tab-1", "participant", NATIVE_SHARE_DEFAULT_TTL_MS);
    const second = manager.createShare("tab-1", "participant", NATIVE_SHARE_DEFAULT_TTL_MS);
    release();
    const [a, b] = await Promise.all([first, second]);
    const active = manager.list();
    expect(active).toHaveLength(1);
    expect([a.shareId, b.shareId]).toContain(active[0]!.shareId);
  });

  it("pins approvalMode: write for a participant share before creating it", async () => {
    const { deps, manager } = harness();
    const share = await manager.createShare("tab-1", "participant", NATIVE_SHARE_DEFAULT_TTL_MS);
    expect(deps.pinWriteApproval).toHaveBeenCalledWith("tab-1");
    expect(share.role).toBe("participant");
    expect(share.url).toMatch(/^http:\/\/127\.0\.0\.1:1234\/share\/[^#]+#ompui_shr_/);
    expect(manager.lookupShare(share.shareId)).toEqual({
      shareId: share.shareId,
      hostLabel: "devbox",
      sessionTitle: "Fix bug",
      role: "participant",
    });

    const secret = share.url.split("#")[1]!;
    const redeemed = manager.redeem({
      shareId: share.shareId, secret, displayName: "Alex", role: "participant",
    });
    expect("token" in redeemed).toBe(true);
    if (!("token" in redeemed)) return;
    expect(manager.resolveGuestToken(redeemed.token)).toMatchObject({
      kind: "guest", tabId: "tab-1", displayName: "Alex", role: "participant",
    });
    // Only the owner's share URL holds the invite secret; no raw guest token is retained.
    expect(JSON.stringify(manager.list())).not.toContain(redeemed.token);
    expect(manager.list()[0]!.guests[0]).not.toHaveProperty("token");
  });

  it("refuses private, chat, and non-live sessions", async () => {
    for (const eligibility of [
      { live: true, owned: true, local: true, private: true, chat: false, mode: "rpc" },
      { live: true, owned: true, local: true, private: false, chat: true, mode: "rpc" },
      { live: false, owned: true, local: true, private: false, chat: false, mode: "rpc" },
      { live: true, owned: true, local: true, private: false, chat: false, mode: "pty" },
    ]) {
      const { manager } = harness({ sessionEligibility: () => eligibility });
      await expect(manager.createShare("tab-1", "viewer", NATIVE_SHARE_DEFAULT_TTL_MS))
        .rejects.toThrow(/live, local, non-private native/);
    }
  });

  it("revokes shares when the session becomes ineligible and clears on flag disable", async () => {
    let privateNow = false;
    const onRevoked = vi.fn();
    const { manager } = harness({
      onRevoked,
      sessionEligibility: () => ({
        live: true, owned: true, local: true, private: privateNow, chat: false, mode: "rpc",
      }),
    });
    const share = await manager.createShare("tab-1", "viewer", NATIVE_SHARE_DEFAULT_TTL_MS);
    const secret = share.url.split("#")[1]!;
    const redeemed = manager.redeem({ shareId: share.shareId, secret, displayName: "Alex", role: "viewer" });
    expect("token" in redeemed).toBe(true);

    privateNow = true;
    manager.revokeIneligible();
    expect(onRevoked).toHaveBeenCalled();
    expect(onRevoked.mock.calls.some((call: unknown[]) => {
      const [guests, shares] = call as [string[], string[]];
      return shares.includes(share.shareId) && guests.length > 0;
    })).toBe(true);
    expect(manager.lookupShare(share.shareId)).toBeNull();
    if ("token" in redeemed) expect(manager.resolveGuestToken(redeemed.token)).toBeNull();
  });

  it("enforces the per-tab guest cap and one active share per tab", async () => {
    const { manager } = harness();
    const first = await manager.createShare("tab-1", "viewer", NATIVE_SHARE_DEFAULT_TTL_MS);
    const secret = first.url.split("#")[1]!;
    const guestIds: string[] = [];
    for (let i = 0; i < NATIVE_SHARE_MAX_GUESTS_PER_TAB; i++) {
      const result = manager.redeem({ shareId: first.shareId, secret, displayName: `Guest ${i}`, role: "viewer" });
      expect("token" in result).toBe(true);
      if ("token" in result) {
        const auth = manager.resolveGuestToken(result.token)!;
        guestIds.push(auth.guestId);
        manager.onGuestConnected(auth.guestId);
      }
    }
    const overflow = manager.redeem({ shareId: first.shareId, secret, displayName: "Extra", role: "viewer" });
    expect("status" in overflow && overflow.status).toBe(429);
    // A disconnected guest frees a slot rather than consuming it forever.
    manager.onGuestDisconnected(guestIds[0]!);
    const replacement = manager.redeem({ shareId: first.shareId, secret, displayName: "Replacement", role: "viewer" });
    expect("token" in replacement).toBe(true);

    const rotated = await manager.createShare("tab-1", "viewer", NATIVE_SHARE_DEFAULT_TTL_MS);
    expect(rotated.shareId).not.toBe(first.shareId);
    expect(manager.lookupShare(first.shareId)).toBeNull();
  });

  it("proactively revokes expired shares on timer fire and clears presence", async () => {
    vi.useFakeTimers();
    try {
      const { deps, manager } = harness();
      const share = await manager.createShare("tab-1", "viewer", NATIVE_SHARE_MIN_TTL_MS);
      const secret = share.url.split("#")[1]!;
      const redeemed = manager.redeem({ shareId: share.shareId, secret, displayName: "Alex", role: "viewer" });
      if (!("token" in redeemed)) throw new Error("expected redemption");
      manager.onGuestConnected(redeemed.auth.guestId);
      expect(manager.isGuestActive(redeemed.auth)).toBe(true);

      vi.advanceTimersByTime(NATIVE_SHARE_MIN_TTL_MS + 10);
      expect(manager.isGuestActive(redeemed.auth)).toBe(false);
      expect(deps.disconnectShare).toHaveBeenCalledWith(share.shareId);
      expect(deps.publishPresence).toHaveBeenLastCalledWith("tab-1", []);
    } finally {
      vi.useRealTimers();
    }
  });

  it("revokes participant shares when owner unpins approvalMode and cancels createShare on stopShare", async () => {
    let needsPin = true;
    const { deps, manager } = harness({
      needsWriteApprovalPin: () => needsPin,
      pinWriteApproval: vi.fn(async () => { needsPin = false; }),
    });
    const share = await manager.createShare("tab-1", "participant", NATIVE_SHARE_DEFAULT_TTL_MS);
    const secret = share.url.split("#")[1]!;
    const redeemed = manager.redeem({ shareId: share.shareId, secret, displayName: "Sam", role: "participant" });
    if (!("token" in redeemed)) throw new Error("expected redemption");
    expect(manager.isGuestActive(redeemed.auth)).toBe(true);

    // Owner switches approvalMode back to yolo/null: participant share must fail closed & revoke.
    needsPin = true;
    expect(manager.isGuestActive(redeemed.auth)).toBe(false);
    manager.revokeIneligible();
    expect(deps.disconnectShare).toHaveBeenCalledWith(share.shareId);
    expect(manager.list()).toEqual([]);

    // stopShare while createShare awaits pinWriteApproval must cancel creation.
    let pinStarted!: () => void;
    const started = new Promise<void>((r) => { pinStarted = r; });
    let releasePin!: () => void;
    const pinHold = new Promise<void>((r) => { releasePin = r; });
    needsPin = true;
    deps.pinWriteApproval = async () => { pinStarted(); await pinHold; needsPin = false; };
    const creating = manager.createShare("tab-1", "participant", NATIVE_SHARE_DEFAULT_TTL_MS);
    await started;
    manager.stopShare("tab-1");
    releasePin();
    await expect(creating).rejects.toThrow(/disabled while creating/);
    expect(manager.list()).toEqual([]);
  });

  it("enforces connected guest cap via canConnectGuest and filters offline guests out of presence", async () => {
    const { deps, manager } = harness();
    const share = await manager.createShare("tab-1", "viewer", NATIVE_SHARE_DEFAULT_TTL_MS);
    const secret = share.url.split("#")[1]!;
    // Redeem 18 tokens before connecting any WS (all start disconnected).
    const guestIds: string[] = [];
    for (let i = 0; i < NATIVE_SHARE_MAX_GUESTS_PER_TAB + 2; i++) {
      const res = manager.redeem({ shareId: share.shareId, secret, displayName: `G${i}`, role: "viewer" });
      if (!("token" in res)) throw new Error("expected redemption");
      guestIds.push(res.auth.guestId);
    }
    // Presence must still be empty because nobody is connected yet.
    expect(deps.publishPresence).toHaveBeenLastCalledWith("tab-1", []);

    for (let i = 0; i < NATIVE_SHARE_MAX_GUESTS_PER_TAB; i++) {
      expect(manager.canConnectGuest(guestIds[i]!)).toBe(true);
      manager.onGuestConnected(guestIds[i]!);
    }
    // The 17th unique guest cannot connect until a slot frees up.
    expect(manager.canConnectGuest(guestIds[NATIVE_SHARE_MAX_GUESTS_PER_TAB]!)).toBe(false);
    // An already-connected guest stays allowed to open a sibling socket.
    expect(manager.canConnectGuest(guestIds[0]!)).toBe(true);
    manager.onGuestDisconnected(guestIds[0]!);
    expect(manager.canConnectGuest(guestIds[NATIVE_SHARE_MAX_GUESTS_PER_TAB]!)).toBe(true);
  });
});

describe("resolveShareOrigin", () => {
  it("prefers the override and strips any owner-token query from the primary remote URL", () => {
    expect(resolveShareOrigin({ ...REMOTE_STATE, status: "stopped" })).toBeNull();
    expect(resolveShareOrigin(REMOTE_STATE)).toBe("http://127.0.0.1:1234");
    expect(resolveShareOrigin({ ...REMOTE_STATE, urls: ["http://127.0.0.1:1234/?t=owner-secret"] }))
      .toBe("http://127.0.0.1:1234");
    expect(resolveShareOrigin(REMOTE_STATE, "https://share.example.com/")).toBe("https://share.example.com");
  });
});
