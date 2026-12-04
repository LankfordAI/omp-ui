import { describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import {
  ArtifactStore,
  parseOpenUiArgs,
  validateOpenUiProgram,
  type ArtifactSource,
  type ManagedArtifactSpec,
} from "./index";

const OWNER = "10000000-0000-4000-8000-000000000001";
const SESSION = "20000000-0000-4000-8000-000000000002";

function makeSource(toolCallId = `call_${randomUUID()}`): ArtifactSource {
  return {
    ownerInstanceId: OWNER,
    lineageDir: "/tmp/lineage",
    sessionId: SESSION,
    runtimeKey: null,
    toolCallId,
    sourceHash: "a".repeat(64),
    createdAt: "2026-12-04T00:00:00.000Z",
  };
}

function makeManaged(basedOnReferenceId?: string): ManagedArtifactSpec {
  return {
    protocolVersion: 1,
    stateSchema: "metrics-state-v1",
    initialState: { filter: "open" },
    datasets: [
      {
        id: "metrics",
        title: "Metrics",
        schema: "metrics-rows-v1",
        value: [{ name: "Latency", value: 42 }],
        provenance: {
          source: { kind: "manual", label: "Test" },
          method: { kind: "manual", description: "Seeded" },
          recordedAt: "2026-12-04T00:00:00.000Z",
          captureSessionId: SESSION,
          captureToolCallId: "call_1",
          trust: "agent-reported",
          refresh: { kind: "session", requiredSources: [] },
        },
      },
    ],
    ...(basedOnReferenceId ? { basedOn: { referenceId: basedOnReferenceId } } : {}),
  };
}

describe("Native OpenUI Artifacts (Phase 2 / #1583)", () => {
  it("parses managed artifact envelope in parseOpenUiArgs and allows Query() only for declared datasets", () => {
    const ui = [
      'root = Card([header, tbl])',
      'header = CardHeader("Metrics")',
      'rows = Query("metrics", {}, [])',
      'tbl = Table([Col("Name", rows.name)])',
    ].join("\n");

    const parsed = parseOpenUiArgs({
      title: "Metrics Board",
      ui,
      artifact: {
        protocolVersion: 1,
        stateSchema: "metrics-state-v1",
        initialState: { filter: "open" },
        datasets: [
          {
            id: "metrics",
            title: "Metrics",
            schema: "metrics-rows-v1",
            value: [{ name: "Latency" }],
            provenance: {
              source: { kind: "manual", label: "Test" },
              method: { kind: "manual", description: "Seeded" },
              refresh: { kind: "session", requiredSources: [] },
            },
          },
        ],
      },
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.args.artifact?.datasets.map((d) => d.id)).toEqual(["metrics"]);

    // Plain validation without allowedQueryTools rejects Query()
    const plain = validateOpenUiProgram(ui);
    expect(plain.ok).toBe(false);

    // Managed validation with declared dataset allows Query("metrics", ...)
    const managedOk = validateOpenUiProgram(ui, { allowedQueryTools: ["metrics"] });
    expect(managedOk.ok).toBe(true);

    // Undeclared dataset is rejected
    const undeclared = validateOpenUiProgram(ui, { allowedQueryTools: ["other"] });
    expect(undeclared.ok).toBe(false);
    if (!undeclared.ok) {
      expect(undeclared.reason).toContain("metrics");
    }

    // Mutation() is always rejected even with allowedQueryTools
    const withMutation = [
      'root = Card([header])',
      'header = CardHeader("Mutate")',
      'm = Mutation("metrics", {})',
    ].join("\n");
    const mutationResult = validateOpenUiProgram(withMutation, { allowedQueryTools: ["metrics"] });
    expect(mutationResult.ok).toBe(false);
  });

  it("persists, keeps, revises, patches userState, and reads definition for openui artifacts in ArtifactStore", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "omp-openui-store-"));
    fs.chmodSync(root, 0o700);
    const store = new ArtifactStore({ root, ownerInstanceId: OWNER });
    try {
      const uiV1 = 'root = Card([CardHeader("Dashboard v1")])';
      const draft = store.stageDocument({
        title: "OpenUI Dashboard",
        format: "openui",
        html: uiV1,
        source: makeSource(),
        originContext: { kind: "chat" },
        managed: makeManaged(),
      });
      expect(draft.format).toBe("openui");

      const kept = store.keepDraft({ draftId: draft.draftId, title: "OpenUI Dashboard" });
      expect(kept.format).toBe("openui");
      expect(kept.managed).toBe(true);

      const desc = store.describe({ artifactId: kept.artifactId });
      expect(desc.artifact.format).toBe("openui");
      expect(desc.code.format).toBe("openui");

      const defPart = store.readPart({
        artifactId: kept.artifactId,
        codeRevisionId: kept.currentCodeRevisionId,
        dataSnapshotId: kept.currentDataSnapshotId,
        part: "definition",
      });
      const defJson = JSON.parse(defPart.text) as { format: string; html: string; ui?: string };
      expect(defJson.format).toBe("openui");
      expect(defJson.html).toBe(uiV1);
      expect(defJson.ui).toBe(uiV1);

      // CAS userState update
      const patched = store.patchUserState({
        artifactId: kept.artifactId,
        expectedCodeRevisionId: kept.currentCodeRevisionId,
        expectedDataSnapshotId: kept.currentDataSnapshotId,
        expectedStateRevision: 0,
        set: { filter: "closed" },
      });
      const snap = store.readSnapshot({
        artifactId: kept.artifactId,
        dataSnapshotId: patched.currentDataSnapshotId,
      });
      expect(snap.userState).toEqual({ filter: "closed" });
      expect(snap.stateRevision).toBe(1);

      // Revise via reference + acceptRevision
      const ref = store.createReference({
        artifactId: kept.artifactId,
        codeRevisionId: patched.currentCodeRevisionId,
        dataSnapshotId: patched.currentDataSnapshotId,
        includeData: true,
      });
      const uiV2 = 'root = Card([CardHeader("Dashboard v2")])';
      const revDraft = store.stageDocument({
        title: "OpenUI Dashboard",
        format: "openui",
        html: uiV2,
        source: makeSource(),
        originContext: { kind: "chat" },
        managed: makeManaged(ref.referenceId),
      });
      const revised = store.acceptRevision({
        draftId: revDraft.draftId,
        expectedCodeRevisionId: patched.currentCodeRevisionId,
      });
      expect(revised.format).toBe("openui");
      const codeV2 = store.readCode({
        artifactId: revised.artifactId,
        codeRevisionId: revised.currentCodeRevisionId,
      });
      expect(codeV2.format).toBe("openui");
      expect(codeV2.html).toBe(uiV2);
      expect(codeV2.revisionNumber).toBe(2);

      // Routine-style refresh capture applies cleanly without changing openui code
      const refresh = store.prepareRefresh({
        artifactId: revised.artifactId,
        codeRevisionId: revised.currentCodeRevisionId,
        dataSnapshotId: revised.currentDataSnapshotId,
        datasetIds: ["metrics"],
        targetTabId: "tab-routine-1",
        includeData: true,
      });
      store.bindRefresh({
        refreshRequestId: refresh.refreshRequestId,
        targetTabId: "tab-routine-1",
        lineageDir: "/tmp/lineage",
        runtimeKey: null,
        sessionId: SESSION,
      });
      const capture = store.stageCapture({
        refreshRequestId: refresh.refreshRequestId,
        targetTabId: "tab-routine-1",
        lineageDir: "/tmp/lineage",
        runtimeKey: null,
        sessionId: SESSION,
        source: makeSource(),
        datasets: [
          {
            ...makeManaged().datasets[0]!,
            value: [{ name: "Latency", value: 19 }],
          },
        ],
      });
      const refreshed = store.applyCapture({
        captureId: capture.captureId,
        expectedCodeRevisionId: revised.currentCodeRevisionId,
        expectedDatasetHeads: capture.expectedDatasetHeads,
      });
      expect(refreshed.format).toBe("openui");
      expect(refreshed.currentCodeRevisionId).toBe(revised.currentCodeRevisionId);
      const refreshedSnap = store.readSnapshot({
        artifactId: refreshed.artifactId,
        dataSnapshotId: refreshed.currentDataSnapshotId,
      });
      expect(refreshedSnap.datasets[0]?.value).toEqual([{ name: "Latency", value: 19 }]);
    } finally {
      store.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
