import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeShareProjectKey, type ShareAccessCatalog } from "@omp-ui/core/share-people";
import type { NativeShareGuestAuth } from "@omp-ui/core/native-share";
import { NativeShareManager, type NativeShareManagerDeps } from "./native-share-manager";

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-share-people-"));
}

function makeDeps(storeFile: string, catalog: ShareAccessCatalog) {
  const disconnectedMembers: Array<{ personId: string; reason?: string }> = [];
  const disconnectedGuests: Array<{ guestId: string; reason?: string }> = [];
  const refreshedMembers: Array<{ personId: string; auth: NativeShareGuestAuth | null }> = [];

  const deps: NativeShareManagerDeps = {
    enabled: () => true,
    remoteState: () =>
      ({
        status: "running",
        urls: ["https://share.example.com"],
        publicOrigin: "https://share.example.com",
      }) as unknown as ReturnType<NativeShareManagerDeps["remoteState"]>,
    resolveShareOrigin: () => "https://share.example.com",
    hostLabel: () => "devbox",
    sessionTitle: (tabId) => catalog.sessions.find((s) => s.tabId === tabId)?.title ?? tabId,
    sessionEligibility: (tabId) => {
      const s = catalog.sessions.find((x) => x.tabId === tabId);
      if (!s || !s.eligible) return null;
      return {
        live: true,
        owned: true,
        local: true,
        projectKey: makeShareProjectKey(s.projectCwd, s.instanceId),
        private: false,
        chat: false,
        mode: "rpc",
      };
    },
    sessionStatus: (tabId) =>
      catalog.sessions.some((x) => x.tabId === tabId && x.eligible) ? "live-eligible" : "ineligible",
    pinWriteApproval: vi.fn(async () => {}),
    needsWriteApprovalPin: () => false,
    disconnectGuest: (guestId, reason) => disconnectedGuests.push({ guestId, reason }),
    disconnectAllGuests: vi.fn(),
    disconnectMember: (personId, reason) => disconnectedMembers.push({ personId, reason }),
    refreshMemberAuth: (personId, resolveForDevice) => {
      // Simulate probing an enrolled device if any
      refreshedMembers.push({ personId, auth: resolveForDevice("probe") });
    },
    refreshGuestRole: vi.fn(),
    resolveProject: (projectCwd, instanceId) => {
      const proj = catalog.projects.find((p) => p.projectCwd === projectCwd && p.instanceId === instanceId);
      if (!proj) return null;
      return {
        projectCwd: proj.projectCwd,
        instanceId: proj.instanceId,
        projectName: proj.projectName,
        projectKey: makeShareProjectKey(proj.projectCwd, proj.instanceId),
        liveEligibleTabIds: catalog.sessions
          .filter((s) => s.projectCwd === projectCwd && s.instanceId === instanceId && s.eligible)
          .map((s) => s.tabId),
      };
    },
    listAllEligibleCatalog: () => catalog,
    publishState: vi.fn(),
    publishPresence: vi.fn(),
    publishPeopleState: vi.fn(),
    storeFile,
  };
  return { deps, disconnectedMembers, disconnectedGuests, refreshedMembers };
}

describe("NativeShareManager: Named Membership, Groups, Persistence & Lifecycle", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const d of tempDirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it("uses current per-session grants and the enrolled device, never a member's aggregate participant role", async () => {
    const dir = makeTempDir();
    tempDirs.push(dir);
    const project = { projectCwd: "/proj/alpha", instanceId: null, projectName: "Alpha" };
    const { deps } = makeDeps(path.join(dir, "native-shares.json"), {
      projects: [project],
      sessions: ["t1", "t2"].map((tabId) => ({ ...project, tabId, title: tabId, eligible: true })),
    });
    const remote = deps.remoteState();
    deps.remoteState = () => ({ ...remote, status: "listening" });
    deps.resolveReviewSources = async () => ({
      binding: { root: "/proj/alpha", sessionId: "alpha", runtimeKey: "runtime" }, results: [],
    });
    const mgr = new NativeShareManager(deps);
    const person = await mgr.createPerson({
      displayName: "Alex", defaultPreset: "collaborator",
      projectGrants: [{ ...project, grantId: "g1", capabilities: ["view", "participate"] }],
      sessionRestrictions: [{ restrictionId: "r1", tabId: "t2", restriction: { kind: "cap", maxCapabilities: ["view"] } }],
    });
    const invite = mgr.issuePersonInvite(person.personId, { requireApproval: false });
    const redemption = mgr.redeemMemberInvite({
      inviteId: invite.inviteId, secret: invite.url!.split("#")[1]!, deviceLabel: "Phone",
      origin: "https://share.example.com", userAgent: "Chrome", remoteAddress: "127.0.0.1",
    });
    if (redemption.status !== "active") throw new Error("expected active");
    const { auth } = redemption;
    expect(mgr.authorizeReview(auth, "t1", "send")?.role).toEqual("participant");
    expect(mgr.authorizeReview(auth, "t2", "read")?.role).toEqual("viewer");
    // Collaborate covers shared content too, and losing a document reaches every device.
    expect(mgr.authorizeSharedSketch(auth, "t1", "edit")).toMatchObject({ kind: "member", name: "Alex" });
    expect(() => mgr.authorizeSharedSketch(auth, "t2", "edit")).toThrow("Forbidden");
    const sendToGuest = vi.fn();
    deps.sendToGuest = sendToGuest;
    const { docId } = mgr.ownerEditSharedDoc({
      kind: "create", tabId: "t1", epoch: "01234567-89ab-4cde-8123-456789abcdef", title: "Notes", text: "Hello",
    })!;
    mgr.ownerEditSharedDoc({ kind: "grant", docId, principal: "person", principalId: person.personId, access: "edit" });
    expect(mgr.sharedDocUndo(auth, "t1", docId, "none", "undo").conflict?.message).toBe("Nothing to undo");
    mgr.revokeSharedDocAccess(null, "t1", "share-stopped");
    expect(sendToGuest).toHaveBeenCalledExactlyOnceWith(auth.guestId, "shared-doc:revoked", ["t1", docId, "share-stopped"]);
    expect(() => mgr.authorizeReview(auth, "t2", "edit")).toThrow(/denied/);
    const initial = (await mgr.getReview(auth, "t1"))!;
    await mgr.setPersonGrants(person.personId, {
      projectGrants: [], sessionGrants: [{ grantId: "g2", tabId: "t1", capabilities: ["view"] }],
      sessionRestrictions: [],
    });
    expect(() => mgr.authorizeReview(auth, "t1", "send")).toThrow(/denied/);
    expect(() => mgr.authorizeReview(auth, "t2", "read")).toThrow(/denied/);
    expect(mgr.checkReviewResponse(auth, "t1", initial.epoch, 0)).toBe(true);
    const pending = mgr.getReview(auth, "t1");
    mgr.revokeMemberDevice(person.personId, auth.deviceId!);
    await expect(pending).rejects.toThrow(/denied/);
    expect(mgr.checkReviewResponse(auth, "t1", initial.epoch, 0)).toBe(false);
    expect((await mgr.getReview(null, "t1"))?.epoch).toBe(initial.epoch);
    mgr.deletePerson(person.personId);
    expect(await mgr.getReview(null, "t1")).toBeNull();
  });

  it("handles enrollment, atomic single-use consume, restart persistence (zero plaintext secrets), device revoke, rotate, suspend, and revoke-all", async () => {
    const dir = makeTempDir();
    tempDirs.push(dir);
    const storeFile = path.join(dir, "native-shares.json");

    const catalog: ShareAccessCatalog = {
      projects: [
        { projectCwd: "/proj/alpha", instanceId: null, projectName: "Alpha" },
        { projectCwd: "/proj/beta", instanceId: null, projectName: "Beta" },
      ],
      sessions: [
        { tabId: "t1", projectCwd: "/proj/alpha", instanceId: null, projectName: "Alpha", title: "Alpha 1", eligible: true },
        { tabId: "t2", projectCwd: "/proj/beta", instanceId: null, projectName: "Beta", title: "Beta 1", eligible: true },
      ],
    };

    const { deps, disconnectedMembers, disconnectedGuests } = makeDeps(storeFile, catalog);
    const mgr = new NativeShareManager(deps);

    // 1. Create Alex before issuing any invite
    const alex = await mgr.createPerson({
      displayName: "Alex Morgan",
      defaultPreset: "collaborator",
      projectGrants: [
        { grantId: "g1", projectCwd: "/proj/alpha", instanceId: null, capabilities: ["view", "participate"] },
      ],
      sessionRestrictions: [],
    });
    expect(alex.effectiveAccess.projects).toHaveLength(1);
    expect(alex.devices).toHaveLength(0);

    // 2. Issue invite & preview without consuming
    const invite = mgr.issuePersonInvite(alex.personId, { ttlMs: 15 * 60 * 1000, requireApproval: false });
    expect(invite.url).toContain("/share/invite/");
    const secret = invite.url!.split("#")[1]!;

    const preview = mgr.previewMemberInvite({
      inviteId: invite.inviteId,
      secret,
      origin: "https://share.example.com",
    });
    expect("displayName" in preview && preview.displayName).toBe("Alex Morgan");

    // 3. Redeem device 1; racing second redeem returns 410
    const r1 = mgr.redeemMemberInvite({
      inviteId: invite.inviteId,
      secret,
      deviceLabel: "MacBook",
      origin: "https://share.example.com",
      userAgent: "Chrome",
      remoteAddress: "127.0.0.1",
    });
    expect(r1.status).toBe("active");
    if (r1.status !== "active") throw new Error("expected active");
    const token1 = r1.token;
    const device1Id = r1.auth.deviceId!;

    const rRace = mgr.redeemMemberInvite({
      inviteId: invite.inviteId,
      secret,
      deviceLabel: "Attacker",
      origin: "https://share.example.com",
      userAgent: "Curl",
      remoteAddress: "127.0.0.1",
    });
    expect(rRace.status).toBe(410);

    // 4. Enroll device 2 under the same personId
    const invite2 = mgr.issuePersonInvite(alex.personId, { requireApproval: false });
    const secret2 = invite2.url!.split("#")[1]!;
    const r2 = mgr.redeemMemberInvite({
      inviteId: invite2.inviteId,
      secret: secret2,
      deviceLabel: "Phone",
      origin: "https://share.example.com",
      userAgent: "Safari",
      remoteAddress: "127.0.0.1",
    });
    expect(r2.status).toBe("active");
    if (r2.status !== "active") throw new Error("expected active");
    const token2 = r2.token;

    // 5. Verify zero plaintext secrets on disk & simulate host restart
    const rawDisk = fs.readFileSync(storeFile, "utf8");
    expect(rawDisk).not.toContain(secret);
    expect(rawDisk).not.toContain(secret2);
    expect(rawDisk).not.toContain(token1);
    expect(rawDisk).not.toContain(token2);

    const mgr2 = new NativeShareManager(deps);
    const resolved1 = mgr2.resolveMemberToken(token1);
    const resolved2 = mgr2.resolveMemberToken(token2);
    expect(resolved1?.personId).toBe(alex.personId);
    expect(resolved2?.personId).toBe(alex.personId);
    expect(resolved1?.memberScope?.projects[makeShareProjectKey("/proj/alpha", null)]?.capabilities).toEqual([
      "view",
      "participate",
    ]);

    // 6. Revoke Device 1: Device 1 disconnects & fails resolve, Device 2 stays valid
    mgr2.revokeMemberDevice(alex.personId, device1Id);
    expect(disconnectedGuests.some((d) => d.guestId === `mbr:${alex.personId}:${device1Id}`)).toBe(true);
    expect(mgr2.resolveMemberToken(token1)).toBeNull();
    expect(mgr2.resolveMemberToken(token2)).not.toBeNull();

    // 7. Suspend & Restore
    mgr2.suspendPerson(alex.personId);
    expect(disconnectedMembers.some((d) => d.personId === alex.personId)).toBe(true);
    expect(mgr2.resolveMemberToken(token2)).toBeNull();
    mgr2.restorePerson(alex.personId);
    expect(mgr2.resolveMemberToken(token2)).not.toBeNull();

    // 8. Rotate credentials: invalidates token2 while keeping person & grants intact
    mgr2.rotatePersonCredentials(alex.personId);
    expect(mgr2.resolveMemberToken(token2)).toBeNull();
    const afterRotate = mgr2.getPeopleState().people.find((p) => p.personId === alex.personId)!;
    expect(afterRotate.projectGrants).toHaveLength(1);
    expect(afterRotate.devices).toHaveLength(0);
    expect(afterRotate.credentialEpoch).toBe(2);

    // 9. Approval-enabled flow: pending gets no cookie; approve claims once
    const inv3 = mgr2.issuePersonInvite(alex.personId, { requireApproval: true });
    const secret3 = inv3.url!.split("#")[1]!;
    const r3 = mgr2.redeemMemberInvite({
      inviteId: inv3.inviteId,
      secret: secret3,
      deviceLabel: "iPad",
      origin: "https://share.example.com",
      userAgent: "Safari",
      remoteAddress: "10.0.0.5",
    });
    expect(r3.status).toBe("pending_approval");
    if (r3.status !== "pending_approval") throw new Error("expected pending_approval");
    expect(r3.verificationCode).toHaveLength(6);

    expect(
      mgr2.claimApprovedMemberDevice({ requestId: r3.requestId, pollSecret: r3.pollSecret }).status,
    ).toBe("pending");

    const pendingDev = mgr2.getPeopleState().people.find((p) => p.personId === alex.personId)!.pendingDevices[0]!;
    expect(pendingDev.verificationCode).toBe(r3.verificationCode);

    mgr2.approveMemberDevice(alex.personId, pendingDev.deviceId);
    const claimed = mgr2.claimApprovedMemberDevice({
      requestId: r3.requestId,
      pollSecret: r3.pollSecret,
    });
    expect(claimed.status).toBe("approved");
    // Second claim is rejected (one-time claim)
    expect(
      mgr2.claimApprovedMemberDevice({ requestId: r3.requestId, pollSecret: r3.pollSecret }).status,
    ).toBe("expired");
  });

  it("rejects past expiresAtMs, propagates pinWriteApproval failures, and caches member snapshots across repeated token lookups", async () => {
    const dir = makeTempDir();
    tempDirs.push(dir);
    const storeFile = path.join(dir, "native-shares.json");
    const catalog: ShareAccessCatalog = {
      projects: [{ projectCwd: "/proj/alpha", instanceId: null, projectName: "Alpha" }],
      sessions: [
        { tabId: "t1", projectCwd: "/proj/alpha", instanceId: null, projectName: "Alpha", title: "Alpha 1", eligible: true },
      ],
    };
    const { deps } = makeDeps(storeFile, catalog);
    const listSpy = vi.fn(() => catalog);
    deps.listAllEligibleCatalog = listSpy;
    deps.needsWriteApprovalPin = () => true;
    deps.pinWriteApproval = vi.fn(async () => {
      throw new Error("pin failed");
    });

    const mgr = new NativeShareManager(deps);
    await expect(
      mgr.createPerson({ displayName: "Past User", expiresAtMs: Date.now() - 1000 }),
    ).rejects.toThrow("Expiration time must be in the future");

    const p = await mgr.createPerson({ displayName: "Pin Test" });
    expect(() => mgr.updatePerson(p.personId, { expiresAtMs: Date.now() - 500 })).toThrow(
      "Expiration time must be in the future",
    );

    await expect(
      mgr.setPersonGrants(p.personId, {
        projectGrants: [{ grantId: "g1", projectCwd: "/proj/alpha", instanceId: null, capabilities: ["view", "participate"] }],
        sessionGrants: [],
        sessionRestrictions: [],
      }),
    ).rejects.toThrow("pin failed");
    // In-memory state must remain untouched when pinning fails
    expect(
      mgr.getPeopleState().people.find((x) => x.personId === p.personId)!.projectGrants,
    ).toEqual([]);

    // Enroll and verify resolveMemberToken reuses the cached snapshot instead of scanning the catalog every time
    deps.needsWriteApprovalPin = () => false;
    const inv = mgr.issuePersonInvite(p.personId, { requireApproval: false });
    const secret = inv.url!.split("#")[1]!;
    const redeemed = mgr.redeemMemberInvite({
      inviteId: inv.inviteId,
      secret,
      deviceLabel: "Laptop",
      origin: "https://share.example.com",
      userAgent: "Chrome",
      remoteAddress: "127.0.0.1",
    });
    expect(redeemed.status).toBe("active");
    if (redeemed.status !== "active") throw new Error("expected active");

    listSpy.mockClear();
    expect(mgr.resolveMemberToken(redeemed.token)).not.toBeNull();
    expect(mgr.resolveMemberToken(redeemed.token)).not.toBeNull();
    expect(mgr.resolveMemberToken(redeemed.token)).not.toBeNull();
    // Already warmed during redeem -> 0 extra catalog scans on repeated lookups within cache window
    expect(listSpy.mock.calls.length).toBeLessThanOrEqual(1);
  });
});
