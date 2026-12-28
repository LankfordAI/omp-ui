import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildSharedArtifactPatchOp,
  SHARED_ARTIFACT_HOST_AUTHOR,
  type SharedArtifactRevisionStatus,
} from "@omp-ui/core/native-share-artifacts";
import {
  withArtifactReferenceContext,
  withArtifactRefreshContext,
  type ArtifactJson,
  type ArtifactLibraryChanged,
} from "@omp-ui/core";
import { ArtifactService, type ArtifactTarget } from "./artifact-service";
import { NativeShareManager, type SharedArtifactHostAdapter } from "./native-share-manager";

const cleanups: Array<() => void> = [];
const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const RUNTIME_KEY = "22222222-2222-4222-8222-222222222222";
const TAB_ID = "tab-shared";

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()!();
  }
});

function makeDataset(id: string, title: string, value: ArtifactJson) {
  return {
    id,
    title,
    schema: `${id}-v1`,
    value,
    provenance: {
      source: { kind: "file" as const, label: `${title} CSV`, locator: `/data/${id}.csv` },
      method: { kind: "import" as const, description: "Import rows" },
      capturedAt: "2026-12-01T00:00:00.000Z",
      refresh: { kind: "session" as const, instructions: "Refresh rows", requiredSources: [`/data/${id}.csv`] },
    },
  };
}

function makeAdapter(service: ArtifactService): SharedArtifactHostAdapter {
  return {
    enabled: () => service.enabled,
    readCurrent: (artifactId) => service.readSharedPublicationSource(artifactId),
    readCode: (artifactId, codeRevisionId) => service.readSharedCodeRevision(artifactId, codeRevisionId),
    readApprovedDatasets: (artifactId, currentSnapshotId, pinnedSnapshotId, ids, heads) =>
      service.readSharedApprovedDatasets(artifactId, currentSnapshotId, pinnedSnapshotId, ids, heads),
    patchUserState: (request, authorizeCommit) => service.patchSharedUserState(request, authorizeCommit),
  };
}

async function makeFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-shared-art-mgr-"));
  const owner = randomUUID();
  const lineageDir = path.join(root, "lineage");
  fs.mkdirSync(lineageDir, { recursive: true });
  let libraryEnabled = true;
  const target: ArtifactTarget = {
    ownerInstanceId: owner,
    lineageDir,
    sessionId: SESSION_ID,
    runtimeKey: RUNTIME_KEY,
    native: true,
    originContext: { kind: "project", label: "Demo", path: "/tmp/demo" },
  };
  let managerRef: NativeShareManager | null = null;
  const artifactService = new ArtifactService({
    registryFile: path.join(root, "registry.json"),
    artifactsRoot: path.join(root, "artifacts"),
    ownerInstanceId: () => owner,
    enabled: () => libraryEnabled,
    scriptsEnabled: () => true,
    resolveTarget: () => target,
    sourcePath: async () => path.join(lineageDir, "session.jsonl"),
    sources: () => [{ lineageDir }],
    onChanged: (event: ArtifactLibraryChanged) => {
      managerRef?.onArtifactLibraryChanged(event);
    },
  });

  const changedEvents: Array<{
    tabId: string;
    shareArtifactId: string;
    epoch: string;
    stateRevision: number;
    dataSnapshotId: string;
    revisionStatus: SharedArtifactRevisionStatus;
  }> = [];
  const grantEvents: Array<{ tabId: string; generation: number }> = [];
  const sentToGuest: Array<{ guestId: string; channel: string; args: unknown[] }> = [];
  const storeFile = path.join(root, "native-shares.json");

  const createManager = () =>
    new NativeShareManager({
      enabled: () => true,
      remoteState: () => ({
        enabled: true,
        status: "listening",
        bind: "localhost",
        port: 4677,
        tlsMode: "off",
        urls: ["https://share.example.test"],
        tokenUrls: ["https://share.example.test/?t=test"],
        publicOrigin: "https://share.example.test",
        token: "test",
        hasPassword: false,
        webBundleMissing: false,
        clients: 0,
        error: null,
      }),
      resolveShareOrigin: () => "https://share.example.test",
      hostLabel: () => "HostBox",
      sessionTitle: () => "Shared Session",
      sessionEligibility: (tabId) =>
        tabId === TAB_ID
          ? { live: true, owned: true, local: true, private: false, chat: false, mode: "rpc" }
          : null,
      sessionStatus: (tabId) => (tabId === TAB_ID ? "live-eligible" : "ineligible"),
      needsWriteApprovalPin: () => false,
      pinWriteApproval: async () => {},
      disconnectGuest: () => {},
      disconnectAllGuests: () => {},
      refreshGuestRole: () => {},
      publishState: () => {},
      publishPresence: () => {},
      storeFile,
      artifacts: makeAdapter(artifactService),
      sendToGuest: (guestId, channel, args) => {
        sentToGuest.push({ guestId, channel, args });
      },
      onSharedArtifactChanged: (tabId, shareArtifactId, epoch, stateRevision, dataSnapshotId, revisionStatus) => {
        changedEvents.push({ tabId, shareArtifactId, epoch, stateRevision, dataSnapshotId, revisionStatus });
      },
      onSharedArtifactGrants: (tabId, generation) => {
        grantEvents.push({ tabId, generation });
      },
    });

  let manager = createManager();
  managerRef = manager;
  cleanups.push(() => {
    manager.suspendAll();
    artifactService.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const keepOpenUi = async (title = "Sprint Board") => {
    const draft = await artifactService.stageRender({
      tabId: TAB_ID,
      toolCallId: randomUUID(),
      format: "openui",
      args: {
        title,
        ui: 'root = Card([TextContent("Board")])',
        artifact: {
          protocolVersion: 1,
          stateSchema: "{\"type\":\"object\"}",
          initialState: { item_1: "todo", item_2: "todo" },
          datasets: [
            makeDataset("public_tasks", "Public Tasks", [{ id: 1, name: "Ship" }]),
            makeDataset("private_notes", "Private Notes", [{ secret: "owner-only" }]),
          ],
        },
      },
    });
    return artifactService.keep({ draftId: draft.draftId, title });
  };

  const keepHtml = async (title = "Metrics HTML") => {
    const draft = await artifactService.stageRender({
      tabId: TAB_ID,
      toolCallId: randomUUID(),
      format: "html",
      args: {
        title,
        html: "<main><h1>Metrics</h1><script>window.x=1</script></main>",
        artifact: {
          protocolVersion: 1,
          stateSchema: "{\"type\":\"object\"}",
          initialState: { filter: "all" },
          datasets: [makeDataset("metrics", "Metrics", [10, 20])],
        },
      },
    });
    return artifactService.keep({ draftId: draft.draftId, title });
  };

  const addGuest = async (role: "participant" | "viewer", displayName: string) => {
    const created = await manager.createShare(TAB_ID, role, 3_600_000, { label: displayName });
    const parsedUrl = new URL(created.url);
    const shareId = parsedUrl.pathname.split("/").pop()!;
    const secret = parsedUrl.hash.slice(1);
    const redeemed = manager.redeem({ shareId, secret, displayName, role });
    if ("error" in redeemed) throw new Error(`Redeem failed: ${redeemed.error}`);
    const auth = manager.resolveGuestToken(redeemed.token)!;
    return { guestId: auth.guestId, auth };
  };

  return {
    root,
    artifactService,
    get manager() {
      return manager;
    },
    changedEvents,
    grantEvents,
    sentToGuest,
    keepOpenUi,
    keepHtml,
    addGuest,
    setLibraryEnabled(on: boolean) {
      libraryEnabled = on;
      artifactService.setEnabled(on);
    },
    restartManager() {
      manager.suspendAll();
      manager = createManager();
      managerRef = manager;
      return manager;
    },
  };
}

describe("NativeShareManager shared artifacts integration (real ArtifactService + SQLite)", () => {
  it("enforces disclosure TOCTOU, dataset filtering, and dataset refresh consent pinning", async () => {
    const f = await makeFixture();
    const kept = await f.keepOpenUi();
    const unshared = await f.keepOpenUi("Secret Board");
    const alice = await f.addGuest("participant", "Alice");

    const preview = f.manager.previewSharedArtifactPublish(TAB_ID, kept.artifactId);
    expect(preview.interactiveSupported).toBe(true);
    expect(preview.datasets.map((d) => d.id)).toEqual(["private_notes", "public_tasks"]);
    expect(preview.stateSummary.keyCount).toBe(2);

    // Mutate artifact state between preview and publish -> TOCTOU rejection!
    f.artifactService.patchUserState({
      artifactId: kept.artifactId,
      expectedCodeRevisionId: preview.codeRevisionId,
      expectedDataSnapshotId: preview.dataSnapshotId,
      expectedStateRevision: preview.stateRevision,
      set: { item_1: "owner-changed" },
    });
    expect(() =>
      f.manager.ownerEditSharedArtifact({
        kind: "publish",
        tabId: TAB_ID,
        artifactId: kept.artifactId,
        expectedCodeRevisionId: preview.codeRevisionId,
        expectedDataSnapshotId: preview.dataSnapshotId,
        approvedDatasetIds: ["public_tasks"],
        initialGrants: [{ principal: "guest", principalId: alice.guestId, access: "interact" }],
      }),
    ).toThrow(/changed since disclosure/i);

    // Re-preview and publish approving ONLY public_tasks
    const freshPreview = f.manager.previewSharedArtifactPublish(TAB_ID, kept.artifactId);
    const published = f.manager.ownerEditSharedArtifact({
      kind: "publish",
      tabId: TAB_ID,
      artifactId: kept.artifactId,
      expectedCodeRevisionId: freshPreview.codeRevisionId,
      expectedDataSnapshotId: freshPreview.dataSnapshotId,
      approvedDatasetIds: ["public_tasks"],
      initialGrants: [{ principal: "guest", principalId: alice.guestId, access: "interact" }],
    })!;
    expect(published.shareArtifactId).toMatch(/^art_[0-9a-f]{32}$/);

    // Guest sees only approved dataset, never private_notes, and never unshared artifact
    const snap = f.manager.sharedArtifactOpen(alice.auth, TAB_ID, published.shareArtifactId)!;
    expect(Object.keys(snap.datasets)).toEqual(["public_tasks"]);
    expect(snap.datasets.private_notes).toBeUndefined();
    expect(snap.definition?.datasets.map((d) => d.id)).toEqual(["public_tasks"]);
    expect(snap.withheldDatasetCount).toBe(1);
    expect(f.manager.sharedArtifactList(alice.auth, TAB_ID).map((g) => g.shareArtifactId)).toEqual([
      published.shareArtifactId,
    ]);
    expect(JSON.stringify(snap)).not.toContain(kept.artifactId);
    expect(JSON.stringify(snap)).not.toContain(unshared.artifactId);
    expect(JSON.stringify(snap)).not.toContain("owner-only");
    expect(JSON.stringify(snap)).not.toContain("private_notes");
    expect(JSON.stringify(snap)).not.toContain("Private Notes");

    // Owner refreshes public_tasks in the library -> share stays pinned to previously approved bytes
    // and flags datasetsUpdateAvailable for the owner without silently streaming new bytes to Alice!
    const prepared = f.artifactService.prepareRefresh({
      artifactId: kept.artifactId,
      codeRevisionId: freshPreview.codeRevisionId,
      dataSnapshotId: freshPreview.dataSnapshotId,
      targetTabId: TAB_ID,
      datasetIds: ["public_tasks"],
    });
    const refreshWire = withArtifactRefreshContext(
      withArtifactReferenceContext("Refresh now", [prepared.reference]),
      [
        {
          version: 1,
          refreshRequestId: prepared.request.refreshRequestId,
          artifactId: prepared.request.artifactId,
          title: kept.title,
          datasetIds: ["public_tasks"],
        },
      ],
    );
    f.artifactService.admitPrompt({ tabId: TAB_ID, text: refreshWire, bindRefresh: true });
    const capture = f.artifactService.stageCapture({
      tabId: TAB_ID,
      toolCallId: randomUUID(),
      args: {
        refreshRequestId: prepared.request.refreshRequestId,
        status: "captured",
        datasets: [makeDataset("public_tasks", "Public Tasks", [{ id: 1, name: "FRESH UNREVIEWED" }])],
      },
    });
    if (capture.status !== "captured") throw new Error("Expected captured status");
    f.artifactService.applyCapture({
      captureId: capture.captureId,
      expectedCodeRevisionId: freshPreview.codeRevisionId,
      expectedDatasetHeads: capture.expectedDatasetHeads,
    });

    const aliceAfterRefresh = f.manager.sharedArtifactOpen(alice.auth, TAB_ID, published.shareArtifactId)!;
    expect(aliceAfterRefresh.datasets.public_tasks!.value).toEqual([{ id: 1, name: "Ship" }]);
    const ownerGrant = f.manager.sharedArtifactList(null, TAB_ID)[0]!;
    expect(ownerGrant.datasetsUpdateAvailable).toBe(true);
  });

  it("handles two concurrent editors (disjoint merge + same-key conflict), viewer denial, and reconnect idempotency", async () => {
    const f = await makeFixture();
    const kept = await f.keepOpenUi();
    const alice = await f.addGuest("participant", "Alice");
    const bob = await f.addGuest("participant", "Bob");
    const viewer = await f.addGuest("viewer", "Vera");

    const preview = f.manager.previewSharedArtifactPublish(TAB_ID, kept.artifactId);
    const published = f.manager.ownerEditSharedArtifact({
      kind: "publish",
      tabId: TAB_ID,
      artifactId: kept.artifactId,
      expectedCodeRevisionId: preview.codeRevisionId,
      expectedDataSnapshotId: preview.dataSnapshotId,
      approvedDatasetIds: ["public_tasks"],
      initialGrants: [
        { principal: "guest", principalId: alice.guestId, access: "interact" },
        { principal: "guest", principalId: bob.guestId, access: "interact" },
        { principal: "guest", principalId: viewer.guestId, access: "view" },
      ],
    })!;

    const baseSnap = f.manager.sharedArtifactOpen(alice.auth, TAB_ID, published.shareArtifactId)!;

    // Editor A edits item_1
    const opA = buildSharedArtifactPatchOp({
      opId: randomUUID(),
      epoch: baseSnap.epoch,
      baseCodeRevisionId: baseSnap.codeRevisionId,
      baseDataSnapshotId: baseSnap.dataSnapshotId,
      baseStateRevision: baseSnap.stateRevision,
      acceptedState: baseSnap.state,
      desiredState: { ...baseSnap.state, item_1: "done" },
    })!;
    const ackA = f.manager.sharedArtifactPatchState(alice.auth, TAB_ID, published.shareArtifactId, opA);
    expect(ackA.status).toBe("accepted");
    if (ackA.status === "accepted") {
      expect(ackA.state).toEqual({ item_1: "done", item_2: "todo" });
      expect(ackA.keyAttribution.item_1!.author.name).toBe("Alice");
    }

    // Editor B edits disjoint key item_2 against stale baseSnap -> rebases cleanly, preserving both!
    const opB = buildSharedArtifactPatchOp({
      opId: randomUUID(),
      epoch: baseSnap.epoch,
      baseCodeRevisionId: baseSnap.codeRevisionId,
      baseDataSnapshotId: baseSnap.dataSnapshotId,
      baseStateRevision: baseSnap.stateRevision,
      acceptedState: baseSnap.state,
      desiredState: { ...baseSnap.state, item_2: "hold" },
    })!;
    const ackB = f.manager.sharedArtifactPatchState(bob.auth, TAB_ID, published.shareArtifactId, opB);
    expect(ackB.status).toBe("accepted");
    if (ackB.status === "accepted") {
      expect(ackB.state).toEqual({ item_1: "done", item_2: "hold" });
      expect(ackB.keyAttribution.item_2!.author.name).toBe("Bob");
    }

    // Editor B attempts same-key edit on item_1 against stale baseSnap -> explicit conflict, no write!
    const opConflict = buildSharedArtifactPatchOp({
      opId: randomUUID(),
      epoch: baseSnap.epoch,
      baseCodeRevisionId: baseSnap.codeRevisionId,
      baseDataSnapshotId: baseSnap.dataSnapshotId,
      baseStateRevision: baseSnap.stateRevision,
      acceptedState: baseSnap.state,
      desiredState: { ...baseSnap.state, item_1: "blocked" },
    })!;
    const ackConflict = f.manager.sharedArtifactPatchState(
      bob.auth,
      TAB_ID,
      published.shareArtifactId,
      opConflict,
    );
    expect(ackConflict.status).toBe("conflict");
    if (ackConflict.status === "conflict") {
      expect(ackConflict.conflicts).toHaveLength(1);
      expect(ackConflict.conflicts[0]!.key).toBe("item_1");
      expect(ackConflict.conflicts[0]!.lastAuthor.name).toBe("Alice");
      expect(ackConflict.conflicts[0]!.current).toEqual({ present: true, value: "done" });
      expect(ackConflict.conflicts[0]!.proposed).toEqual({ present: true, value: "blocked" });
      expect(ackConflict.snapshot.state).toEqual({ item_1: "done", item_2: "hold" });
    }

    // Viewer can read latest state but cannot mutate
    const viewerSnap = f.manager.sharedArtifactOpen(viewer.auth, TAB_ID, published.shareArtifactId)!;
    expect(viewerSnap.access).toBe("view");
    expect(viewerSnap.state).toEqual({ item_1: "done", item_2: "hold" });
    expect(() =>
      f.manager.sharedArtifactPatchState(viewer.auth, TAB_ID, published.shareArtifactId, opB),
    ).toThrow("Forbidden");

    // Reconnect idempotency + persistence across manager restart
    const restarted = f.restartManager();
    const replayAck = restarted.sharedArtifactPatchState(alice.auth, TAB_ID, published.shareArtifactId, opA);
    expect(replayAck.status).toBe("accepted");
    if (replayAck.status === "accepted") {
      expect(replayAck.idempotent).toBe(true);
      expect(replayAck.state).toEqual({ item_1: "done", item_2: "hold" });
    }
    // Bob cannot replay Alice's opId as an idempotent receipt
    const bobReuse = restarted.sharedArtifactPatchState(bob.auth, TAB_ID, published.shareArtifactId, opA);
    expect(bobReuse.status).toBe("accepted");
    if (bobReuse.status === "accepted") {
      // Converged noop because item_1 is already "done"
      expect(bobReuse.idempotent).toBe(false);
    }
  });

  it("pauses writes on incompatible revision until owner updates publication, and handles revocation & HTML ADR-0082 posture", async () => {
    const f = await makeFixture();
    const kept = await f.keepOpenUi();
    const htmlKept = await f.keepHtml();
    const alice = await f.addGuest("participant", "Alice");

    // HTML artifact refuses interact grants (ADR-0082)
    const htmlPreview = f.manager.previewSharedArtifactPublish(TAB_ID, htmlKept.artifactId);
    expect(htmlPreview.interactiveSupported).toBe(false);
    expect(htmlPreview.unsupportedReason).toContain("ADR-0082");
    expect(() =>
      f.manager.ownerEditSharedArtifact({
        kind: "publish",
        tabId: TAB_ID,
        artifactId: htmlKept.artifactId,
        expectedCodeRevisionId: htmlPreview.codeRevisionId,
        expectedDataSnapshotId: htmlPreview.dataSnapshotId,
        approvedDatasetIds: [],
        initialGrants: [{ principal: "guest", principalId: alice.guestId, access: "interact" }],
      }),
    ).toThrow(/ADR-0082/);

    // Publish HTML with view grant -> owner direct library edit streams live read-only state update
    const htmlPublished = f.manager.ownerEditSharedArtifact({
      kind: "publish",
      tabId: TAB_ID,
      artifactId: htmlKept.artifactId,
      expectedCodeRevisionId: htmlPreview.codeRevisionId,
      expectedDataSnapshotId: htmlPreview.dataSnapshotId,
      approvedDatasetIds: ["metrics"],
      initialGrants: [{ principal: "guest", principalId: alice.guestId, access: "view" }],
    })!;
    f.artifactService.patchUserState({
      artifactId: htmlKept.artifactId,
      expectedCodeRevisionId: htmlPreview.codeRevisionId,
      expectedDataSnapshotId: htmlPreview.dataSnapshotId,
      expectedStateRevision: htmlPreview.stateRevision,
      set: { filter: "active" },
    });
    const htmlSnap = f.manager.sharedArtifactOpen(alice.auth, TAB_ID, htmlPublished.shareArtifactId)!;
    expect(htmlSnap.access).toBe("view");
    expect(htmlSnap.state).toEqual({ filter: "active" });
    expect(htmlSnap.keyAttribution.filter!.author).toEqual(SHARED_ARTIFACT_HOST_AUTHOR);

    // Publish OpenUI artifact for revision-change & revocation tests
    const preview = f.manager.previewSharedArtifactPublish(TAB_ID, kept.artifactId);
    const published = f.manager.ownerEditSharedArtifact({
      kind: "publish",
      tabId: TAB_ID,
      artifactId: kept.artifactId,
      expectedCodeRevisionId: preview.codeRevisionId,
      expectedDataSnapshotId: preview.dataSnapshotId,
      approvedDatasetIds: ["public_tasks"],
      initialGrants: [{ principal: "guest", principalId: alice.guestId, access: "interact" }],
    })!;
    const snapV1 = f.manager.sharedArtifactOpen(alice.auth, TAB_ID, published.shareArtifactId)!;

    // Owner accepts a newer revision v2 in the library
    const ref = f.artifactService.reference({
      artifactId: kept.artifactId,
      codeRevisionId: preview.codeRevisionId,
      dataSnapshotId: preview.dataSnapshotId,
      includeData: true,
      targetTabId: TAB_ID,
    });
    const candidateDraft = await f.artifactService.stageRender({
      tabId: TAB_ID,
      toolCallId: randomUUID(),
      format: "openui",
      args: {
        title: "Sprint Board v2",
        ui: 'root = Card([TextContent("Board v2")])',
        artifact: {
          protocolVersion: 1,
          stateSchema: "{\"type\":\"object\"}",
          initialState: { item_1: "todo", item_2: "todo" },
          datasets: [
            makeDataset("public_tasks", "Public Tasks", [{ id: 1, name: "Ship" }]),
            makeDataset("private_notes", "Private Notes", [{ secret: "owner-only" }]),
          ],
          basedOn: { referenceId: ref.referenceId },
        },
      },
    });
    f.artifactService.acceptRevision({
      draftId: candidateDraft.draftId,
      expectedCodeRevisionId: preview.codeRevisionId,
    });

    // Changed event emitted with revisionStatus: "incompatible"
    expect(
      f.changedEvents.some(
        (e) => e.shareArtifactId === published.shareArtifactId && e.revisionStatus === "incompatible",
      ),
    ).toBe(true);

    // If the published v1 code revision is unavailable/pruned during an incompatible pause,
    // fail closed (empty code) and never fall back to serving unreviewed v2 code!
    const origReadCode = f.artifactService.readSharedCodeRevision.bind(f.artifactService);
    f.artifactService.readSharedCodeRevision = () => null;
    try {
      const pausedSnap = f.manager.sharedArtifactOpen(alice.auth, TAB_ID, published.shareArtifactId)!;
      expect(pausedSnap.revisionStatus).toBe("incompatible");
      expect(pausedSnap.code).toBe("");
      expect(pausedSnap.code).not.toContain("Board v2");
    } finally {
      f.artifactService.readSharedCodeRevision = origReadCode;
    }

    // Guest write returns incompatible_revision
    const opStale = buildSharedArtifactPatchOp({
      opId: randomUUID(),
      epoch: snapV1.epoch,
      baseCodeRevisionId: snapV1.codeRevisionId,
      baseDataSnapshotId: snapV1.dataSnapshotId,
      baseStateRevision: snapV1.stateRevision,
      acceptedState: snapV1.state,
      desiredState: { ...snapV1.state, item_1: "edited" },
    })!;
    const incompatibleAck = f.manager.sharedArtifactPatchState(
      alice.auth,
      TAB_ID,
      published.shareArtifactId,
      opStale,
    );
    expect(incompatibleAck.status).toBe("incompatible_revision");
    if (incompatibleAck.status === "incompatible_revision") {
      expect(incompatibleAck.revisionStatus).toBe("incompatible");
      expect(incompatibleAck.currentRevisionNumber).toBe(2);
    }

    // Owner reviews and updates publication -> epoch rotates and interactive editing resumes
    const previewV2 = f.manager.previewSharedArtifactPublish(TAB_ID, kept.artifactId);
    expect(previewV2.existingShare?.revisionMismatch).toBe(true);
    f.manager.ownerEditSharedArtifact({
      kind: "updatePublication",
      shareArtifactId: published.shareArtifactId,
      expectedCodeRevisionId: previewV2.codeRevisionId,
      expectedDataSnapshotId: previewV2.dataSnapshotId,
      approvedDatasetIds: ["public_tasks"],
    });
    const snapV2 = f.manager.sharedArtifactOpen(alice.auth, TAB_ID, published.shareArtifactId)!;
    expect(snapV2.epoch).not.toBe(snapV1.epoch);
    expect(snapV2.revisionStatus).toBe("current");
    expect(snapV2.revisionNumber).toBe(2);

    // Revoke Alice -> unicast shared-artifact:revoked sent & subsequent open/patch rejected
    f.manager.ownerEditSharedArtifact({
      kind: "revoke",
      shareArtifactId: published.shareArtifactId,
      principal: "guest",
      principalId: alice.guestId,
    });
    expect(
      f.sentToGuest.some(
        (m) =>
          m.guestId === alice.guestId &&
          m.channel === "shared-artifact:revoked" &&
          m.args[1] === published.shareArtifactId,
      ),
    ).toBe(true);
    expect(() => f.manager.sharedArtifactOpen(alice.auth, TAB_ID, published.shareArtifactId)).toThrow(
      "Forbidden",
    );

    // Deleting the library artifact revokes HTML share and removes publication binding
    const desc = f.artifactService.describe({ artifactId: htmlKept.artifactId });
    f.artifactService.delete({
      artifactId: htmlKept.artifactId,
      expectedGeneration: desc.artifact.generation,
    });
    expect(
      f.sentToGuest.some(
        (m) =>
          m.guestId === alice.guestId &&
          m.channel === "shared-artifact:revoked" &&
          m.args[1] === htmlPublished.shareArtifactId &&
          m.args[2] === "artifact-deleted",
      ),
    ).toBe(true);
    expect(f.manager.sharedArtifactList(null, TAB_ID).map((g) => g.shareArtifactId)).not.toContain(
      htmlPublished.shareArtifactId,
    );
  });

  it("reads live status once per binding in sharedArtifactOwnerGrants and prunes permanently ineligible bindings on restart", async () => {
    const f = await makeFixture();
    const kept = await f.keepOpenUi();
    const alice = await f.addGuest("participant", "Alice");
    const bob = await f.addGuest("participant", "Bob");
    const vera = await f.addGuest("viewer", "Vera");
    const preview = f.manager.previewSharedArtifactPublish(TAB_ID, kept.artifactId);
    const published = f.manager.ownerEditSharedArtifact({
      kind: "publish",
      tabId: TAB_ID,
      artifactId: kept.artifactId,
      expectedCodeRevisionId: preview.codeRevisionId,
      expectedDataSnapshotId: preview.dataSnapshotId,
      approvedDatasetIds: ["public_tasks"],
      initialGrants: [
        { principal: "guest", principalId: alice.guestId, access: "interact" },
        { principal: "guest", principalId: bob.guestId, access: "interact" },
        { principal: "guest", principalId: vera.guestId, access: "view" },
      ],
    })!;

    // Owner grants returns all 3 entries for the 1 binding
    const ownerGrants = f.manager.sharedArtifactOwnerGrants(TAB_ID);
    expect(ownerGrants).toHaveLength(3);

    // Simulate a binding whose tab is recorded in tabGeneration and now permanently ineligible
    const shareFile = path.join(f.root, "native-shared-artifacts", `${published.shareArtifactId}.json`);
    expect(fs.existsSync(shareFile)).toBe(true);
    const deadManager = new NativeShareManager({
      enabled: () => true,
      remoteState: () => ({
        enabled: true,
        status: "listening",
        bind: "localhost",
        port: 4677,
        tlsMode: "off",
        urls: ["https://share.example.test"],
        tokenUrls: ["https://share.example.test/?t=test"],
        publicOrigin: "https://share.example.test",
        token: "test",
        hasPassword: false,
        webBundleMissing: false,
        clients: 0,
        error: null,
      }),
      resolveShareOrigin: () => "https://share.example.test",
      hostLabel: () => "HostBox",
      sessionTitle: () => "Dead",
      sessionEligibility: () => null,
      sessionStatus: () => "ineligible",
      needsWriteApprovalPin: () => false,
      pinWriteApproval: async () => {},
      disconnectGuest: () => {},
      disconnectAllGuests: () => {},
      refreshGuestRole: () => {},
      publishState: () => {},
      publishPresence: () => {},
      storeFile: path.join(f.root, "native-shares.json"),
      artifacts: makeAdapter(f.artifactService),
    });
    // Once sessions settle and revokeIneligible() runs, permanently ineligible bindings are pruned from memory and disk.
    deadManager.revokeIneligible();
    expect(fs.existsSync(shareFile)).toBe(false);
    expect(deadManager.sharedArtifactList(null, TAB_ID)).toEqual([]);
    deadManager.suspendAll();
  });
});
