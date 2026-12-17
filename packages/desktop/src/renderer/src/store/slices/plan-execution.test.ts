// Plan-execution slice tests (moved verbatim from store.test.ts for #295).
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  PLAN_TRANSCRIPT_COMMAND,
  PLAN_TRANSCRIPT_STATUS_KEY,
  type PlanAnswerResult,
  type TranscriptPlanResult,
  type TranscriptPlanSelection,
  type TranscriptPlanStatus,
} from "@omp-ui/core/plan";
import type {
  BackendState,
  PendingPlan,
  PlanSettle,
} from "@omp-ui/core/types";
import {
  PRECISE_COMMAND,
  PRECISE_STATUS_KEY,
  type PreciseSnapshot,
} from "@omp-ui/core/precise";

import { PRECISE_UNAVAILABLE_NOTICE } from "../../lib/plan-concerns";
import { planProposalItem } from "../../lib/transcript";
import { remoteOwnedState, rpcTabState, tabInfo } from "../../test/fixtures";
import type { RpcTabState } from "../types";
import { h } from "../../test/store-harness";
import { peekTabRuntime, resetTabRuntimesForTests } from "./shared";
import { transcriptPlanReviewMatches, transcriptPlanStatus } from "./plan-execution";
import { planReviewGateKey } from "./live-switch";

// The shared bridge mock predates the acknowledged plan-answer channel (issue
// #312 follow-up); an HTML gate settles only through it.
const answerPlanReview = vi.fn(async (): Promise<PlanAnswerResult> => ({ status: "accepted" }));
Object.assign(h.mockBackend, { answerPlanReview });
const startSwarmMock = vi.fn();
const getSwarmMock = vi.fn(async () => null);
const listSwarmPostsMock = vi.fn(async () => ({ posts: [], hasMore: false, headSeq: 0 }));
Object.assign(h.mockBackend, {
  startSwarm: startSwarmMock,
  getSwarm: getSwarmMock,
  listSwarmPosts: listSwarmPostsMock,
});
const startLinkedPlanBuildMock = vi.fn();
const notifyLinkedPlanBuilderSeededMock = vi.fn(async () => {});
Object.assign(h.mockBackend, {
  startLinkedPlanBuild: startLinkedPlanBuildMock,
  notifyLinkedPlanBuilderSeeded: notifyLinkedPlanBuilderSeededMock,
});
/** A gated HTML proposal carries the artifact's SHA-256 (64 lowercase hex). */
const SOURCE_HASH = "1f3c".repeat(16);

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

describe("plan review: defer keeps the gate unanswered, verdicts answer it", () => {
  const planReviewFrame = (id: string, planFilePath = "local://p.md") => ({
    type: "extension_ui_request",
    id,
    method: "select",
    title: "omp-ui:plan-review:" + JSON.stringify({ title: "t", planFilePath }),
  });

  it("records a proposal, defers without answering, and re-opens on demand", () => {
    h.useStore.setState({ rpc: { [h.TAB]: rpcTabState() } });
    h.useStore.getState().handleRpcFrame(h.TAB, planReviewFrame("d1"));
    let rpc = h.useStore.getState().rpc[h.TAB]!;
    expect(rpc.planReview?.request.planFilePath).toBe("local://p.md");
    expect(rpc.planDeferred).toBe(false);

    // "not now" dismisses the pane but never answers the blocked gate: the
    // agent stays paused and the plan stays pending for later.
    h.useStore.getState().deferPlanReview(h.TAB);
    rpc = h.useStore.getState().rpc[h.TAB]!;
    expect(rpc.planDeferred).toBe(true);
    expect(rpc.planReview).not.toBeNull();
    expect(h.sent.some((s) => s.cmd.type === "extension_ui_response")).toBe(
      false,
    );
    expect(
      h.deriveSidebarSessionState(
        h.stateWithRecord(null).projects[0]!.sessions[0]!,
        rpc,
        undefined,
      ),
    ).toBe("awaiting-answer");

    // Restoring the review from the plans tab clears the deferral.
    h.useStore.getState().showPlanReview(h.TAB);
    expect(h.useStore.getState().rpc[h.TAB]!.planDeferred).toBe(false);
  });

  it("answers the blocked select with refine", () => {
    h.useStore.setState({ rpc: { [h.TAB]: rpcTabState() } });
    h.useStore.getState().handleRpcFrame(h.TAB, planReviewFrame("d2"));
    h.useStore.getState().refinePlan(h.TAB);
    expect(
      h.sent.find((s) => s.cmd.type === "extension_ui_response")!.cmd.value,
    ).toBe("refine");
  });

  it("answers the blocked select with execute, un-gated for markdown (§6)", () => {
    h.useStore.setState({ rpc: { [h.TAB]: rpcTabState() } });
    h.useStore.getState().handleRpcFrame(h.TAB, planReviewFrame("d3"));
    h.useStore.getState().executePlan(h.TAB, "existing");
    // Markdown keeps its un-gated semantics: the verdict rides the select
    // reply directly and never touches the acknowledged-answer channel (§6).
    expect(
      h.sent.find((s) => s.cmd.type === "extension_ui_response")?.cmd,
    ).toMatchObject({ id: "d3", value: "execute" });
    expect(answerPlanReview).not.toHaveBeenCalled();
  });
});

describe("same-session executePlan ensures Build mode when unhydrated or stale (#1457)", () => {
  const planReviewFrame = (id: string) => ({
    type: "extension_ui_request",
    id,
    method: "select",
    title: "omp-ui:plan-review:" + JSON.stringify({ title: "t", planFilePath: "local://p.md" }),
  });

  const seedPlanRecord = (plan: RpcTabState["plan"]) => {
    const base = h.stateWithRecord("s1");
    const group = base.projects[0]!;
    const next: BackendState = {
      ...base,
      projects: [{ ...group, sessions: [{ ...group.sessions[0]!, agentMode: "plan" }] }],
    };
    h.backendState = next;
    h.useStore.setState({
      state: next,
      rpc: { [h.TAB]: rpcTabState({ status: "ready", plan }) },
    });
    h.useStore.getState().handleRpcFrame(h.TAB, planReviewFrame("e1"));
  };

  it("drives /omp-ui-plan off when record is Plan and rpc.plan is null", async () => {
    vi.useFakeTimers();
    try {
      seedPlanRecord(null);
      h.useStore.getState().executePlan(h.TAB, "existing");
      await vi.advanceTimersByTimeAsync(15_000);
      await h.flushMicrotasks();
      const offCmd = h.sent.find((s) => s.cmd.type === "prompt" && s.cmd.message === "/omp-ui-plan off");
      expect(offCmd).toBeDefined();
      h.respond(h.TAB, offCmd!.cmd, {});
      h.useStore.getState().handleRpcFrame(h.TAB, {
        type: "extension_ui_request",
        id: "b1",
        method: "setStatus",
        statusKey: "omp-ui:plan",
        statusText: JSON.stringify({ enabled: false, planFilePath: null, planAbsPath: null, approved: true }),
      });
      await h.flushMicrotasks();
      expect(
        h.sent.some(
          (s) =>
            (s.cmd.type === "prompt" || s.cmd.type === "follow_up") &&
            s.cmd.message !== "/omp-ui-plan off",
        ),
      ).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("drives /omp-ui-plan off and waits for a fresh Build publication when stale Build disagrees with Plan record", async () => {
    vi.useFakeTimers();
    try {
      seedPlanRecord({ enabled: false, planFilePath: null, planAbsPath: null, approved: false });
      h.useStore.getState().executePlan(h.TAB, "existing");
      await vi.advanceTimersByTimeAsync(15_000);
      await h.flushMicrotasks();
      const offCmd = h.sent.find((s) => s.cmd.type === "prompt" && s.cmd.message === "/omp-ui-plan off");
      expect(offCmd).toBeDefined();
      expect(
        h.sent.some(
          (s) =>
            (s.cmd.type === "prompt" || s.cmd.type === "follow_up") &&
            s.cmd.message !== "/omp-ui-plan off",
        ),
      ).toBe(false);
      h.respond(h.TAB, offCmd!.cmd, {});
      h.useStore.getState().handleRpcFrame(h.TAB, {
        type: "extension_ui_request",
        id: "b2",
        method: "setStatus",
        statusKey: "omp-ui:plan",
        statusText: JSON.stringify({ enabled: false, planFilePath: null, planAbsPath: null, approved: true }),
      });
      await h.flushMicrotasks();
      expect(
        h.sent.some(
          (s) =>
            (s.cmd.type === "prompt" || s.cmd.type === "follow_up") &&
            s.cmd.message !== "/omp-ui-plan off",
        ),
      ).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("plan-review gate reconciliation (issue #215)", () => {
  const PENDING: PendingPlan = {
    title: "add auth",
    planFilePath: "local://auth-plan.html",
    planAbsPath: "/l/auth-plan.html",
    frameId: "p1",
    proposedAt: "2026-08-17T00:00:00.000Z",
  };

  const gateState = (gate: {
    pendingPlan?: PendingPlan | null;
    planSettle?: PlanSettle | null;
  }): BackendState => {
    const base = h.stateWithRecord(null);
    return {
      ...base,
      projects: [
        {
          ...base.projects[0]!,
          sessions: [
            {
              ...base.projects[0]!.sessions[0]!,
              pendingPlan: gate.pendingPlan ?? null,
              planSettle: gate.planSettle ?? null,
            },
          ],
        },
      ],
    };
  };

  /**
   * A fresh store module (init latches per evaluation) with the real
   * onStateChanged handler captured — the entry point every broadcast
   * passes through, and where reconciliation runs.
   */
  const initFreshStore = async (): Promise<{
    store: typeof import("../../store").useStore;
    onStateChanged: (state: BackendState) => void;
  }> => {
    vi.resetModules();
    const { useStore: fresh } = await import("../../store");
    const init = fresh.getState().init();
    const onStateChanged = h.mockBackend.onStateChanged.mock.calls[0]![0] as (
      state: BackendState,
    ) => void;
    await init;
    return { store: fresh, onStateChanged };
  };

  const reviewedTab = (patch: Partial<ReturnType<typeof rpcTabState>> = {}) =>
    rpcTabState({
      planReview: {
        request: {
          title: "add auth",
          planFilePath: "local://auth-plan.html",
          planAbsPath: "/l/auth-plan.html",
        },
        frame: { id: "p1" },
      },
      ...patch,
    });

  it("hydrates a late-joining renderer from the record alone", async () => {
    const { store, onStateChanged } = await initFreshStore();
    store.setState({ rpc: { [h.TAB]: rpcTabState() } });

    onStateChanged(gateState({ pendingPlan: PENDING }));
    let tab = store.getState().rpc[h.TAB]!;
    expect(tab.planReview).toEqual({
      request: {
        title: "add auth",
        planFilePath: "local://auth-plan.html",
        planAbsPath: "/l/auth-plan.html",
      },
      frame: { id: "p1" },
    });
    expect(tab.planDeferred).toBe(false);
    expect(h.mockBackend.readPlanFile).toHaveBeenCalledWith(h.TAB, "/l/auth-plan.html");
    await h.flushMicrotasks();
    tab = store.getState().rpc[h.TAB]!;
    expect(tab.planText).toBe("<h1>Plan</h1>");
    expect(tab.planHtml).toBe("<h1>Plan</h1>");
  });

  it("hydrates the record's sourceHash so a late joiner answers with it", async () => {
    const { store, onStateChanged } = await initFreshStore();
    store.setState({ rpc: { [h.TAB]: rpcTabState() } });

    onStateChanged(gateState({ pendingPlan: { ...PENDING, sourceHash: SOURCE_HASH } }));
    // The hash survives hydration: a client that never saw the proposal frame
    // still answers `answerPlanReview` with the identity main validated.
    expect(store.getState().rpc[h.TAB]!.planReview?.request).toEqual({
      title: "add auth",
      planFilePath: "local://auth-plan.html",
      planAbsPath: "/l/auth-plan.html",
      sourceHash: SOURCE_HASH,
    });
  });

  it("hydrates a re-presented gate with its flag (ADR-0033)", async () => {
    const { store, onStateChanged } = await initFreshStore();
    store.setState({ rpc: { [h.TAB]: rpcTabState() } });

    onStateChanged(gateState({ pendingPlan: { ...PENDING, represented: true } }));
    // The flag survives late-join hydration: the execute path must know no
    // advisor review is coming for a review that answers no agent turn.
    expect(store.getState().rpc[h.TAB]!.planReview?.request).toMatchObject({
      represented: true,
    });
  });

  it("settles a verdict another client made, matching the proposal frame id", async () => {
    const { store, onStateChanged } = await initFreshStore();
    const planItem = planProposalItem("add auth", "local://auth-plan.html", "/l/auth-plan.html");
    store.setState({ rpc: { [h.TAB]: reviewedTab({ items: [planItem] }) } });

    onStateChanged(gateState({ planSettle: { frameId: "p1", verdict: "executed" } }));
    const tab = store.getState().rpc[h.TAB]!;
    expect(tab.planReview).toBeNull();
    expect(tab.items).toEqual([{ ...planItem, status: "executed" }]);
  });

  it("settles an invalidated gate with no dispatch and no fold", async () => {
    const { store, onStateChanged } = await initFreshStore();
    const planItem = planProposalItem("add auth", "local://auth-plan.html", "/l/auth-plan.html");
    store.setState({ rpc: { [h.TAB]: reviewedTab({ items: [planItem] }) } });
    h.sent.splice(0);

    onStateChanged(gateState({ planSettle: { frameId: "p1", verdict: "invalidated" } }));
    const tab = store.getState().rpc[h.TAB]!;
    // The validated source changed under review: both representations say so,
    // and no implementation prompt or advisor fold follows a verdict that
    // never happened.
    expect(tab.planReview).toBeNull();
    expect(tab.items).toEqual([{ ...planItem, status: "invalidated" }]);
    expect(h.sent.some((s) => s.cmd.type === "prompt")).toBe(false);
    expect(h.sent.some((s) => s.cmd.type === "extension_ui_response")).toBe(false);
  });

  it("closes the pane when the settle is for a different gate", async () => {
    const { store, onStateChanged } = await initFreshStore();
    store.setState({ rpc: { [h.TAB]: reviewedTab() } });

    onStateChanged(gateState({ planSettle: { frameId: "p2", verdict: "executed" } }));
    const tab = store.getState().rpc[h.TAB]!;
    expect(tab.planReview).toBeNull();
    expect(tab.planText).toBeNull();
    expect(tab.planDeferred).toBe(false);
  });

  it("replaces a stale local review when the record proposes a different frame", async () => {
    const { store, onStateChanged } = await initFreshStore();
    store.setState({
      rpc: {
        [h.TAB]: reviewedTab({
          planReview: {
            request: {
              title: "add auth",
              planFilePath: "local://auth-plan.html",
              planAbsPath: "/l/auth-plan.html",
            },
            frame: { id: "old" },
          },
        }),
      },
    });

    onStateChanged(gateState({ pendingPlan: { ...PENDING, frameId: "new" } }));
    expect(store.getState().rpc[h.TAB]!.planReview?.frame).toEqual({ id: "new" });
  });

  it("record hydration uses full gate provenance and never reloads an unchanged deferred gate", async () => {
    const { store, onStateChanged } = await initFreshStore();
    store.setState({ rpc: { [h.TAB]: rpcTabState() } });
    const pending = { ...PENDING, sourceHash: SOURCE_HASH };
    onStateChanged(gateState({ pendingPlan: pending }));
    await h.flushMicrotasks();
    const sourceKey = store.getState().rpc[h.TAB]!.planSourceKey!;
    store.getState().setPlanReadiness(h.TAB, { sourceKey, status: "ready", identity: SOURCE_HASH });
    store.getState().deferPlanReview(h.TAB);
    onStateChanged(gateState({ pendingPlan: pending }));
    expect(h.mockBackend.readPlanFile).toHaveBeenCalledTimes(1);
    expect(store.getState().rpc[h.TAB]!).toMatchObject({ planDeferred: true, planSourceKey: sourceKey });
    const replacementRead = deferred<string | null>();
    h.mockBackend.readPlanFile.mockReturnValueOnce(replacementRead.promise);
    onStateChanged(gateState({ pendingPlan: { ...pending, sourceHash: "0".repeat(64) } }));
    expect(store.getState().rpc[h.TAB]!).toMatchObject({
      planDeferred: false, planText: null, planHtml: null, planSourceKey: null, planReadiness: null,
    });
    replacementRead.resolve("<p>Record replacement</p>");
    await h.flushMicrotasks();
    expect(store.getState().rpc[h.TAB]!.planText).toBe("<p>Record replacement</p>");
    expect(store.getState().rpc[h.TAB]!.planSourceKey).not.toBe(sourceKey);
  });

  it("marks the sidebar awaiting-answer from the record alone", () => {
    const record = {
      ...h.stateWithRecord(null).projects[0]!.sessions[0]!,
      pendingPlan: PENDING,
    };
    expect(h.deriveSidebarSessionState(record, undefined, undefined)).toBe(
      "awaiting-answer",
    );
  });
});

describe("compacted execution context holds the prompt when compaction stalls (issue #336)", () => {
  const planReviewFrame = (id: string) => ({
    type: "extension_ui_request",
    id,
    method: "select",
    title:
      "omp-ui:plan-review:" +
      JSON.stringify({ title: "t", planFilePath: "local://p.md" }),
  });

  const executeCompacted = (id: string): void => {
    h.useStore.setState({ rpc: { [h.TAB]: rpcTabState() } });
    h.useStore.getState().handleRpcFrame(h.TAB, planReviewFrame(id));
    h.sent.splice(0);
    h.useStore.getState().executePlan(h.TAB, "compacted", {
      destination: { kind: "project-checkout", branch: "feature/compacted" },
    });
  };

  const implementationPrompts = () =>
    h.sent.filter((s) => s.tabId === h.TAB && s.cmd.type === "prompt");

  it("sends no prompt and posts a warn notice when compaction never settles", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      executeCompacted("c1");
      await h.flushMicrotasks();
      expect(h.sent.some((s) => s.cmd.type === "compact")).toBe(true);

      // 30s alone no longer proves a stall: the execution rides out the
      // whole settle deadline before holding (issue #625).
      await vi.advanceTimersByTimeAsync(h.COMPACT_SETTLE_DEADLINE_MS + 60_000);
      await h.flushMicrotasks();

      expect(implementationPrompts()).toHaveLength(0);
      expect(
        h.sent.some((s) => String(s.cmd.message ?? "").includes("/omp-ui-plan off")),
      ).toBe(false);
      const notices = h.useStore
        .getState()
        .rpc[h.TAB]!.items.filter((i) => i.kind === "notice");
      expect(notices.at(-1)).toMatchObject({
        level: "warn",
        text: expect.stringContaining("compaction did not finish"),
      });
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  it("dispatches once when the ack lands past the response budget (issue #625)", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      executeCompacted("c3");
      await h.flushMicrotasks();
      const compact = h.sent.find((s) => s.cmd.type === "compact")!;
      // A 175s summary is a normal slow compaction, not a wedge.
      await vi.advanceTimersByTimeAsync(175_000);
      h.respond(h.TAB, compact.cmd, { summary: "…" });
      for (let wave = 0; wave < 4; wave++) {
        await h.flushMicrotasks();
        for (const { tabId, cmd } of h.sent.filter((s) => s.cmd.type !== "prompt")) {
          h.respond(tabId, cmd, {});
        }
      }

      expect(implementationPrompts()).toHaveLength(1);
      expect(
        h.useStore
          .getState()
          .rpc[h.TAB]!.items.filter((i) => i.kind === "notice" && i.level === "warn"),
      ).toHaveLength(0);
      expect(h.useStore.getState().rpc[h.TAB]!.compacting).toBeUndefined();
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  it("dispatches the implementation prompt exactly once when compaction lands", async () => {
    executeCompacted("c2");
    await h.flushMicrotasks();
    const compact = h.sent.find((s) => s.cmd.type === "compact")!;
    h.respond(h.TAB, compact.cmd, { summary: "…" });
    for (let wave = 0; wave < 4; wave++) {
      await h.flushMicrotasks();
      for (const { tabId, cmd } of h.sent.filter((s) => s.cmd.type !== "prompt")) {
        h.respond(tabId, cmd, {});
      }
    }

    expect(implementationPrompts()).toHaveLength(1);
    const notices = h.useStore
      .getState()
      .rpc[h.TAB]!.items.filter((i) => i.kind === "notice");
    expect(notices.some((n) => n.text.includes("compaction did not finish"))).toBe(
      false,
    );
  });
});

describe("html gates: only main's accepted answer executes (issue #312 follow-up)", () => {
  const sourceKey = JSON.stringify([JSON.stringify(["g1", "/l/auth-plan.html", SOURCE_HASH]), 1]);
  const htmlTab = (patch: Partial<RpcTabState> = {}) =>
    rpcTabState({
      planReview: {
        request: {
          title: "add auth",
          planFilePath: "local://auth-plan.html",
          planAbsPath: "/l/auth-plan.html",
          sourceHash: SOURCE_HASH,
        },
        frame: { id: "g1" },
      },
      planText: "<h1>Plan</h1>",
      planHtml: "<h1>Plan</h1>",
      planSourceKey: sourceKey,
      planReadiness: { sourceKey, status: "ready", identity: SOURCE_HASH },
      ...patch,
    });

  const implementationPrompts = () =>
    h.sent.filter((s) => s.tabId === h.TAB && s.cmd.type === "prompt");

  it("a rejected execute dispatches nothing and settles nothing from this client", async () => {
    h.useStore.setState({ rpc: { [h.TAB]: htmlTab({ planDeferred: true }) } });
    answerPlanReview.mockResolvedValueOnce({
      status: "rejected",
      reason: "source-changed",
    });

    h.useStore.getState().executePlan(h.TAB, "existing");
    const runtime = peekTabRuntime(h.TAB)!;
    runtime.liveReviewAutoRequestedGateKey = "remembered";
    runtime.liveReviewAppliedSourceKey = sourceKey;
    await h.flushMicrotasks();

    expect(answerPlanReview).toHaveBeenCalledWith(
      h.TAB,
      "g1",
      "execute",
      SOURCE_HASH,
    );
    // The gate stays unanswered — a rejected client must not be the one to
    // release the blocked agent, and nothing may reach the implementation.
    expect(h.sent.some((s) => s.cmd.type === "extension_ui_response")).toBe(false);
    expect(implementationPrompts()).toHaveLength(0);
    const tab = h.useStore.getState().rpc[h.TAB]!;
    expect(tab.planReview).not.toBeNull();
    expect(tab.planDeferred).toBe(true);
    expect(tab.planSourceKey).toBe(sourceKey);
    expect(tab.planReadiness).toEqual({ sourceKey, status: "ready", identity: SOURCE_HASH });
    expect(runtime.liveReviewAutoRequestedGateKey).toBe("remembered");
    expect(runtime.liveReviewAppliedSourceKey).toBe(sourceKey);
  });

  it.each([
    ["no local preparation at all", null],
    ["a preparation that failed", { sourceKey, status: "failed" as const }],
    [
      "a ready preparation of a different source",
      { sourceKey, status: "ready" as const, identity: "0".repeat(64) },
    ],
    ["a ready preparation from an older read", { sourceKey: "old", status: "ready" as const, identity: SOURCE_HASH }],
  ])("executes nothing for %s, however executePlan is called", async (_label, readiness) => {
    h.useStore.setState({ rpc: { [h.TAB]: htmlTab({ planReadiness: readiness }) } });

    h.useStore.getState().executePlan(h.TAB, "existing");
    await h.flushMicrotasks();

    expect(answerPlanReview).not.toHaveBeenCalled();
    expect(h.sent.some((s) => s.cmd.type === "extension_ui_response")).toBe(false);
    expect(implementationPrompts()).toHaveLength(0);
    expect(h.useStore.getState().rpc[h.TAB]!.planReview).not.toBeNull();
  });

  it.each(["execute", "refine"] as const)("a delayed accepted %s cannot retire or dispatch into a newer gate", async (verdict) => {
    h.useStore.setState({ rpc: { [h.TAB]: htmlTab() } });
    const answer = deferred<PlanAnswerResult>();
    answerPlanReview.mockReturnValueOnce(answer.promise);
    if (verdict === "execute") h.useStore.getState().executePlan(h.TAB, "existing");
    else h.useStore.getState().refinePlan(h.TAB, { text: "only the old gate" });
    const replacement = htmlTab().planReview!;
    replacement.request.sourceHash = "0".repeat(64);
    h.useStore.getState().acceptPlanReview(h.TAB, replacement);
    await h.flushMicrotasks();
    const newer = h.useStore.getState().rpc[h.TAB]!;
    answer.resolve({ status: "accepted" });
    await h.flushMicrotasks();
    expect(h.useStore.getState().rpc[h.TAB]!.planReview).toEqual(replacement);
    expect(h.useStore.getState().rpc[h.TAB]!.planSourceKey).toBe(newer.planSourceKey);
    expect(implementationPrompts()).toHaveLength(0);
    expect(h.sent.some((s) => s.cmd.type === "prompt")).toBe(false);
  });
});

describe("review artifact provenance and gate lifetime", () => {
  const review = (patch: Partial<NonNullable<RpcTabState["planReview"]>["request"]> = {}, id = "source-gate") => ({
    request: {
      title: "reviewed artifact",
      planFilePath: "local://p.html",
      planAbsPath: "/l/p.html",
      sourceHash: SOURCE_HASH,
      ...patch,
    },
    frame: { id },
  });
  const tab = () => h.useStore.getState().rpc[h.TAB]!;
  const seed = () => h.useStore.setState({ rpc: { [h.TAB]: rpcTabState() } });
  const publishReady = () => h.useStore.getState().setPlanReadiness(h.TAB, {
    sourceKey: tab().planSourceKey!, status: "ready", identity: SOURCE_HASH,
  });

  it("repeated delivery is a no-op, including the read, deferral, and overview accounting", async () => {
    seed();
    const gate = review();
    h.useStore.getState().acceptPlanReview(h.TAB, gate);
    await h.flushMicrotasks();
    publishReady();
    h.useStore.getState().deferPlanReview(h.TAB);
    const runtime = peekTabRuntime(h.TAB)!;
    runtime.liveReviewAutoRequestedGateKey = planReviewGateKey(gate);
    runtime.liveReviewAppliedSourceKey = tab().planSourceKey;
    const before = tab();
    const sequence = runtime.planReadSequence;
    h.useStore.getState().acceptPlanReview(h.TAB, review({ title: "repeated title" }));
    expect(h.mockBackend.readPlanFile).toHaveBeenCalledTimes(1);
    expect(tab()).toBe(before);
    expect(runtime.planReadSequence).toBe(sequence);
    expect(runtime.liveReviewAutoRequestedGateKey).toBe(planReviewGateKey(gate));
    expect(runtime.liveReviewAppliedSourceKey).toBe(before.planSourceKey);
  });

  it.each([
    { planAbsPath: "/l/replaced.html" },
    { sourceHash: "0".repeat(64) },
  ])("replacement resets bytes and readiness even when the frame id is reused: %o", async (change) => {
    seed();
    h.useStore.getState().acceptPlanReview(h.TAB, review());
    await h.flushMicrotasks();
    publishReady();
    h.useStore.getState().deferPlanReview(h.TAB);
    const runtime = peekTabRuntime(h.TAB)!;
    runtime.liveOrphanRestart = true;
    runtime.liveReviewAutoRequestedGateKey = "old";
    runtime.liveReviewAppliedSourceKey = tab().planSourceKey;
    const replacementRead = deferred<string | null>();
    h.mockBackend.readPlanFile.mockReturnValueOnce(replacementRead.promise);
    const replacement = review(change);
    h.useStore.getState().acceptPlanReview(h.TAB, replacement);
    expect(tab()).toMatchObject({
      planReview: replacement, planText: null, planHtml: null,
      planSourceKey: null, planReadiness: null, planDeferred: false,
    });
    expect(tab().planVoice.ready).toBe(false);
    expect(runtime.liveOrphanRestart).toBe(false);
    expect(runtime.liveReviewAutoRequestedGateKey).toBeUndefined();
    expect(runtime.liveReviewAppliedSourceKey).toBeNull();
    replacementRead.resolve("<p>New artifact</p>");
    await h.flushMicrotasks();
    expect(tab().planText).toBe("<p>New artifact</p>");
  });

  it("an older gate read enriches only its own history row", async () => {
    const oldItem = planProposalItem("old", "local://old.html", "/l/old.html");
    const newItem = planProposalItem("new", "local://new.html", "/l/new.html");
    h.useStore.setState({ rpc: { [h.TAB]: rpcTabState({ items: [oldItem, newItem] }) } });
    const oldRead = deferred<string | null>();
    h.mockBackend.readPlanFile.mockReturnValueOnce(oldRead.promise);
    h.useStore.getState().acceptPlanReview(h.TAB, review({ planFilePath: "local://old.html", planAbsPath: "/l/old.html" }), oldItem.id);
    h.useStore.getState().acceptPlanReview(h.TAB, review({ planFilePath: "local://new.html", planAbsPath: "/l/new.html" }, "new-gate"), newItem.id);
    await h.flushMicrotasks();
    publishReady();
    const source = tab().planSourceKey;
    oldRead.resolve("<p>Old artifact</p>");
    await h.flushMicrotasks();
    expect(tab().planText).toBe("<h1>Plan</h1>");
    expect(tab().planSourceKey).toBe(source);
    expect(tab().planReadiness?.sourceKey).toBe(source);
    expect(tab().items.find((i) => i.id === oldItem.id)).toMatchObject({ text: "<p>Old artifact</p>" });
    expect(tab().items.find((i) => i.id === newItem.id)).toMatchObject({ text: "<h1>Plan</h1>" });
  });

  it("overlapping reads of one gate accept only the newest sequence and reject old readiness cleanup", async () => {
    seed();
    h.useStore.getState().acceptPlanReview(h.TAB, review());
    await h.flushMicrotasks();
    publishReady();
    const oldSource = tab().planSourceKey!;
    const oldRead = deferred<string | null>();
    const freshRead = deferred<string | null>();
    h.mockBackend.readPlanFile.mockReturnValueOnce(oldRead.promise).mockReturnValueOnce(freshRead.promise);
    const oldLoad = h.useStore.getState().loadPlanText(h.TAB, "/l/p.html");
    const newLoad = h.useStore.getState().loadPlanText(h.TAB, "/l/p.html");
    freshRead.resolve("<p>Fresh bytes</p>");
    await newLoad;
    const freshSource = tab().planSourceKey!;
    expect(freshSource).not.toBe(oldSource);
    publishReady();
    h.useStore.getState().setPlanReadiness(h.TAB, { sourceKey: oldSource, status: "ready", identity: SOURCE_HASH });
    h.useStore.getState().setPlanReadiness(h.TAB, null);
    oldRead.reject(new Error("late old failure"));
    await oldLoad;
    expect(tab().planText).toBe("<p>Fresh bytes</p>");
    expect(tab().planSourceKey).toBe(freshSource);
    expect(tab().planReadiness).toEqual({ sourceKey: freshSource, status: "ready", identity: SOURCE_HASH });
  });

  it("a latest read failure cannot be undone by an older success", async () => {
    seed();
    const oldRead = deferred<string | null>();
    const freshRead = deferred<string | null>();
    h.mockBackend.readPlanFile.mockReturnValueOnce(oldRead.promise).mockReturnValueOnce(freshRead.promise);
    h.useStore.getState().acceptPlanReview(h.TAB, review());
    const freshLoad = h.useStore.getState().loadPlanText(h.TAB, "/l/p.html");
    freshRead.reject(new Error("latest read failed"));
    await freshLoad;
    oldRead.resolve("<p>Obsolete bytes</p>");
    await h.flushMicrotasks();
    expect(tab()).toMatchObject({ planText: null, planHtml: null, planSourceKey: null, planReadiness: null });
    expect(tab().planVoice.ready).toBe(false);
    expect(tab().planVoice.error).not.toBeNull();
    h.useStore.getState().executePlan(h.TAB, "existing");
    expect(answerPlanReview).not.toHaveBeenCalled();
  });

  it("a read begun without a gate never qualifies a later review", async () => {
    seed();
    const unownedRead = deferred<string | null>();
    const gateRead = deferred<string | null>();
    h.mockBackend.readPlanFile.mockReturnValueOnce(unownedRead.promise).mockReturnValueOnce(gateRead.promise);
    const historyLoad = h.useStore.getState().loadPlanText(h.TAB, "/l/p.html");
    h.useStore.getState().acceptPlanReview(h.TAB, review());
    unownedRead.resolve("<p>Not reviewed</p>");
    await historyLoad;
    expect(tab()).toMatchObject({ planText: null, planHtml: null, planSourceKey: null });
    gateRead.resolve("<p>Reviewed</p>");
    await h.flushMicrotasks();
    expect(tab().planText).toBe("<p>Reviewed</p>");
  });

  it("a replacement process is a lifetime boundary even for an identical gate and read sequence", async () => {
    seed();
    const obsoleteRead = deferred<string | null>();
    h.mockBackend.readPlanFile.mockReturnValueOnce(obsoleteRead.promise);
    h.useStore.getState().acceptPlanReview(h.TAB, review());
    const oldRuntime = peekTabRuntime(h.TAB)!;
    await h.driveBoot(h.TAB);
    expect(tab()).toMatchObject({ planSourceKey: null, planReadiness: null, planVoice: { ready: false, busy: false, error: null } });
    h.useStore.getState().acceptPlanReview(h.TAB, review());
    await h.flushMicrotasks();
    publishReady();
    const source = tab().planSourceKey;
    expect(peekTabRuntime(h.TAB)).not.toBe(oldRuntime);
    obsoleteRead.resolve("<p>Dead process artifact</p>");
    await h.flushMicrotasks();
    expect(tab().planText).toBe("<h1>Plan</h1>");
    expect(tab().planSourceKey).toBe(source);
    expect(tab().planReadiness?.sourceKey).toBe(source);
  });

  it("expected-key retirement preserves a newer gate and current-key retirement clears all readiness", async () => {
    seed();
    const old = review();
    h.useStore.getState().acceptPlanReview(h.TAB, old);
    await h.flushMicrotasks();
    const newer = review({ sourceHash: "0".repeat(64) });
    h.useStore.getState().acceptPlanReview(h.TAB, newer);
    await h.flushMicrotasks();
    const current = tab();
    h.useStore.getState().clearPlanReview(h.TAB, planReviewGateKey(old));
    expect(tab()).toBe(current);
    h.useStore.getState().clearPlanReview(h.TAB, planReviewGateKey(newer));
    expect(tab()).toMatchObject({
      planReview: null, planText: null, planHtml: null, planSourceKey: null,
      planReadiness: null, planDeferred: false, planVoice: { ready: false, busy: false, error: null },
    });
    expect(peekTabRuntime(h.TAB)?.liveReviewAppliedSourceKey).toBeNull();
    expect(peekTabRuntime(h.TAB)?.liveReviewAutoRequestedGateKey).toBeUndefined();
  });

  it("a late source read cannot reopen a retired Markdown review", async () => {
    seed();
    const reading = deferred<string | null>();
    h.mockBackend.readPlanFile.mockReturnValueOnce(reading.promise);
    h.useStore.getState().acceptPlanReview(h.TAB, review({
      planFilePath: "local://p.md", planAbsPath: "/l/p.md",
    }));
    h.useStore.getState().executePlan(h.TAB, "existing");
    expect(h.sent.find((s) => s.cmd.type === "extension_ui_response")?.cmd).toMatchObject({
      id: "source-gate", value: "execute",
    });
    reading.resolve("# Late artifact");
    await h.flushMicrotasks();
    expect(tab()).toMatchObject({
      planReview: null, planText: null, planHtml: null, planSourceKey: null,
      planReadiness: null, planVoice: { ready: false, busy: false, error: null },
    });
    expect(answerPlanReview).not.toHaveBeenCalled();
    expect(h.sent.filter((s) => s.tabId === h.TAB && s.cmd.type === "prompt")).toHaveLength(1);
  });

  it("null reads remain unavailable and requested format controls HTML preparation", async () => {
    seed();
    const unavailableRead = deferred<string | null>();
    h.mockBackend.readPlanFile.mockReturnValueOnce(unavailableRead.promise);
    h.useStore.getState().acceptPlanReview(h.TAB, review());
    expect(h.mockBackend.readPlanFile).toHaveBeenLastCalledWith(h.TAB, "/l/p.html");
    unavailableRead.resolve(null);
    await h.flushMicrotasks();
    expect(tab().planSourceKey).toBeNull();
    expect(tab().planVoice.ready).toBe(false);
    expect(tab().planVoice.error).not.toBeNull();
    h.useStore.getState().setPlanReadiness(h.TAB, { sourceKey: "unloaded", status: "ready", identity: SOURCE_HASH });
    expect(tab().planReadiness).toBeNull();
    const htmlRead = deferred<string | null>();
    h.mockBackend.readPlanFile.mockReturnValueOnce(htmlRead.promise);
    h.useStore.getState().acceptPlanReview(h.TAB, review({ planAbsPath: "/l/no-extension" }, "new"));
    expect(h.mockBackend.readPlanFile).toHaveBeenLastCalledWith(h.TAB, "/l/no-extension");
    htmlRead.resolve("<p>HTML bytes</p>");
    await h.flushMicrotasks();
    expect(tab().planHtml).toBe("<p>HTML bytes</p>");
    expect(tab().planText).toBe("<p>HTML bytes</p>");
    expect(tab().planSourceKey).not.toBeNull();
    expect(tab().planReadiness).toBeNull();
    expect(tab().planVoice.ready).toBe(false);
    publishReady();
    expect(tab().planReadiness?.sourceKey).toBe(tab().planSourceKey);
  });
});

describe("re-presented reviews (ADR-0033)", () => {
  const representedTab = (patch: Partial<RpcTabState> = {}) =>
    rpcTabState({
      planReview: {
        request: { title: "t", planFilePath: "local://p.md", planAbsPath: null, represented: true },
        frame: { id: "r1" },
      },
      ...patch,
    });

  const advisorConfigured = {
    available: true,
    configured: true,
    active: true,
    model: "m",
    subscription: false,
    contextWindow: 200000,
    contextTokens: 0,
    cost: 0,
    totalTokens: 0,
    advisors: [],
    configWarnings: [],
  };

  it("executes without waiting for an advisor review no turn will produce", async () => {
    vi.useFakeTimers();
    try {
      h.useStore.setState({
        rpc: { [h.TAB]: representedTab({ advisorStats: advisorConfigured }) },
      });
      h.useStore.getState().executePlan(h.TAB, "existing");
      await h.flushMicrotasks();
      // The counterpart of the advisor-fold test: a represented review answers
      // no drafting turn, so the implementation dispatches immediately — no
      // timer may be advanced and no concern notice may appear.
      expect(
        h.sent.find((s) => s.cmd.type === "extension_ui_response")!.cmd,
      ).toMatchObject({ id: "r1", value: "execute" });
      expect(h.sent.filter((s) => s.tabId === h.TAB && s.cmd.type === "prompt")).toHaveLength(1);
      const notices = h.useStore
        .getState()
        .rpc[h.TAB]!.items.filter((i) => i.kind === "notice");
      expect(
        notices.some((n) => n.text.includes("waiting for the advisor")),
      ).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("names the plan file in a re-presented refine's notes", async () => {
    h.useStore.setState({ rpc: { [h.TAB]: representedTab() } });
    h.useStore.getState().refinePlan(h.TAB, { text: "drop X" });
    await h.flushMicrotasks();
    // The refine ToolResult that would have named the file is discarded — the
    // prompt must name it so the planner revises the right artifact.
    const prompt = h.sent.find((s) => s.cmd.type === "prompt");
    expect(String(prompt?.cmd.message)).toContain("local://p.md");
    expect(String(prompt?.cmd.message)).toContain("drop X");
  });

  it("representPlan turns Plan on first, then sends the review verb", async () => {
    h.useStore.setState({
      rpc: { [h.TAB]: rpcTabState({ plan: null }) },
    });
    const promise = h.useStore.getState().representPlan(h.TAB, "local://p-plan.html", "t");
    const first = h.sent.find((s) => s.cmd.type === "prompt")!;
    expect(String(first.cmd.message)).toBe("/omp-ui-plan on html");
    // Each command awaits its response frame before the next is sent.
    h.respond(h.TAB, first.cmd, {});
    await h.flushMicrotasks();
    const second = h.sent.filter((s) => s.cmd.type === "prompt")[1]!;
    expect(String(second.cmd.message)).toBe(
      "/omp-ui-plan review local://p-plan.html t",
    );
    h.respond(h.TAB, second.cmd, {});
    await promise;
  });

  it("representPlan sends nothing while a turn runs", async () => {
    h.useStore.setState({
      rpc: { [h.TAB]: rpcTabState({ status: "running" }) },
    });
    await h.useStore.getState().representPlan(h.TAB, "local://p-plan.html", "t");
    expect(h.sent.some((s) => s.cmd.type === "prompt")).toBe(false);
  });

  it("dismissProposedPlan calls the channel, surfacing an older host's error", async () => {
    const dismiss = vi.fn(async (): Promise<void> => {});
    Object.assign(h.mockBackend, { dismissProposedPlan: dismiss });
    h.useStore.setState({ rpc: { [h.TAB]: rpcTabState() } });
    await h.useStore.getState().dismissProposedPlan(h.TAB, "local://p-plan.html");
    expect(dismiss).toHaveBeenCalledWith(h.TAB, "local://p-plan.html");

    Object.assign(h.mockBackend, {
      dismissProposedPlan: vi.fn(async () => {
        throw new Error("no such channel");
      }),
    });
    await h.useStore.getState().dismissProposedPlan(h.TAB, "local://p-plan.html");
    const notices = h.useStore.getState().rpc[h.TAB]!.items.filter((i) => i.kind === "notice");
    expect(notices.at(-1)).toMatchObject({
      level: "warn",
      text: expect.stringContaining("no such channel"),
    });
  });
});

describe("Run as goal arms a native goal after the accepted implementation prompt", () => {
  const openGate = (id: string): void => {
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "extension_ui_request",
      id,
      method: "select",
      title:
        "omp-ui:plan-review:" +
        JSON.stringify({ title: "Fix login", planFilePath: "local://fix-plan.md" }),
    });
  };

  beforeEach(() => {
    h.useStore.setState({ rpc: { [h.TAB]: rpcTabState() } });
    h.sent.length = 0;
  });

  it("arms nothing when the flag is absent", async () => {
    openGate("ga1");
    h.useStore.getState().executePlan(h.TAB, "existing");
    await h.flushMicrotasks();
    h.respond(h.TAB, h.sent.find((s) => s.cmd.type === "prompt")!.cmd, {});
    await h.flushMicrotasks();
    expect(h.sent.some((s) => s.cmd.type === "goal")).toBe(false);
    expect(
      h.useStore.getState().rpc[h.TAB]!.items.filter((i) => i.kind === "notice" && i.level === "warn"),
    ).toHaveLength(0);
  });

  it("sends the goal create strictly after the accepted prompt, objective built from the plan source", async () => {
    openGate("ga2");
    h.useStore.getState().executePlan(h.TAB, "existing", { goal: true });
    await h.flushMicrotasks();
    // Before the prompt ack, the create frame must not be on the wire.
    expect(h.sent.some((s) => s.cmd.type === "goal")).toBe(false);
    const promptIndex = h.sent.findIndex((s) => s.cmd.type === "prompt");
    h.respond(h.TAB, h.sent[promptIndex]!.cmd, {});
    await h.flushMicrotasks();
    const goalIndex = h.sent.findIndex((s) => s.cmd.type === "goal");
    expect(goalIndex).toBeGreaterThan(promptIndex);
    expect(h.sent[goalIndex]!.cmd).toMatchObject({
      type: "goal",
      op: "create",
      objective:
        'Execute the approved plan: "Fix login" (plan file: local://fix-plan.md). Complete every item.',
    });
    // A successful create owns no notice: the HUD mirrors goal_updated.
    expect(
      h.useStore.getState().rpc[h.TAB]!.items.filter((i) => i.kind === "notice" && i.level === "warn"),
    ).toHaveLength(0);
  });

  it("a refused create appends omp's sentence as a warn notice and keeps the run", async () => {
    openGate("ga3");
    h.useStore.getState().executePlan(h.TAB, "existing", { goal: true });
    await h.flushMicrotasks();
    h.respond(h.TAB, h.sent.find((s) => s.cmd.type === "prompt")!.cmd, {});
    await h.flushMicrotasks();
    h.respond(h.TAB, h.sent.find((s) => s.cmd.type === "goal")!.cmd, "A goal is already active", false);
    await h.flushMicrotasks();
    expect(
      h.useStore.getState().rpc[h.TAB]!.items.filter((i) => i.kind === "notice" && i.level === "warn").at(-1),
    ).toMatchObject({
      text: "A goal is already active",
      level: "warn",
    });
    // The implementation already executed: only one prompt, no retry.
    expect(h.sent.filter((s) => s.cmd.type === "prompt")).toHaveLength(1);
    expect(h.sent.filter((s) => s.cmd.type === "goal")).toHaveLength(1);
  });

  it("a rejected prompt sends no goal frame", async () => {
    openGate("ga4");
    h.useStore.getState().executePlan(h.TAB, "existing", { goal: true });
    await h.flushMicrotasks();
    h.respond(h.TAB, h.sent.find((s) => s.cmd.type === "prompt")!.cmd, "prompt refused", false);
    await h.flushMicrotasks();
    expect(h.sent.some((s) => s.cmd.type === "goal")).toBe(false);
  });
});

describe("dismiss declines a live gate without executing or reworking (issue #1012)", () => {
  const markdownGateFrame = (id: string) => ({
    type: "extension_ui_request",
    id,
    method: "select",
    title:
      "omp-ui:plan-review:" +
      JSON.stringify({ title: "t", planFilePath: "local://p.md" }),
  });

  const htmlGate = () => {
    const planItem = planProposalItem("add auth", "local://auth-plan.html", "/l/auth-plan.html");
    h.useStore.setState({
      rpc: {
        [h.TAB]: rpcTabState({
          planReview: {
            request: {
              title: "add auth",
              planFilePath: "local://auth-plan.html",
              planAbsPath: "/l/auth-plan.html",
              sourceHash: SOURCE_HASH,
            },
            frame: { id: "dm1" },
          },
          items: [planItem],
        }),
      },
    });
    return planItem;
  };

  it("an HTML dismiss answers through the acknowledged channel and dispatches nothing", async () => {
    const planItem = htmlGate();
    await h.useStore.getState().dismissPlanReview(h.TAB);
    await h.flushMicrotasks();

    expect(answerPlanReview).toHaveBeenCalledWith(h.TAB, "dm1", "dismiss", null);
    // Dismiss ends the turn with no execution and no rework: no implementation
    // prompt, no steer notes, and no unacknowledged select reply on the wire.
    expect(h.sent.some((s) => s.cmd.type === "prompt")).toBe(false);
    expect(h.sent.some((s) => s.cmd.type === "extension_ui_response")).toBe(false);

    const tab = h.useStore.getState().rpc[h.TAB]!;
    // Only the accepted answer settles: pane cleared, row dismissed.
    expect(tab.planReview).toBeNull();
    expect(tab.items).toEqual([{ ...planItem, status: "dismissed" }]);
  });

  it("a rejected HTML dismiss leaves the review open and dispatches nothing", async () => {
    const planItem = htmlGate();
    answerPlanReview.mockResolvedValueOnce({ status: "rejected", reason: "stale" });

    await h.useStore.getState().dismissPlanReview(h.TAB);
    await h.flushMicrotasks();

    expect(answerPlanReview).toHaveBeenCalledWith(h.TAB, "dm1", "dismiss", null);
    // stale / source-changed: the record wins via reconcilePlanGates; this
    // client settles nothing and says nothing.
    const tab = h.useStore.getState().rpc[h.TAB]!;
    expect(tab.planReview).not.toBeNull();
    expect(tab.items).toEqual([planItem]);
    expect(h.sent.some((s) => s.cmd.type === "prompt")).toBe(false);
    expect(h.sent.some((s) => s.cmd.type === "extension_ui_response")).toBe(false);
    expect(
      tab.items.filter((i) => i.kind === "notice" && i.level === "warn"),
    ).toHaveLength(0);
  });

  it("a Markdown dismiss rides the unacknowledged select reply as 'dismiss'", async () => {
    h.useStore.setState({ rpc: { [h.TAB]: rpcTabState() } });
    h.useStore.getState().handleRpcFrame(h.TAB, markdownGateFrame("dm2"));

    await h.useStore.getState().dismissPlanReview(h.TAB);
    await h.flushMicrotasks();

    // Markdown keeps its un-gated semantics: the verdict goes straight back on
    // the blocked select and never touches the acknowledged channel (§6).
    expect(
      h.sent.find((s) => s.cmd.type === "extension_ui_response")?.cmd,
    ).toMatchObject({ id: "dm2", value: "dismiss" });
    expect(answerPlanReview).not.toHaveBeenCalled();
    expect(h.sent.some((s) => s.cmd.type === "prompt")).toBe(false);

    const tab = h.useStore.getState().rpc[h.TAB]!;
    expect(tab.planReview).toBeNull();
    expect(tab.items.filter((i) => i.kind === "plan").at(-1)).toMatchObject({
      status: "dismissed",
    });
  });

  it("dismiss without a live gate is inert", async () => {
    h.useStore.setState({ rpc: { [h.TAB]: rpcTabState() } });
    await h.useStore.getState().dismissPlanReview(h.TAB);
    expect(answerPlanReview).not.toHaveBeenCalled();
    expect(h.sent.some((s) => s.cmd.type === "extension_ui_response")).toBe(false);
  });
});

describe("council review answers refine, then asks the planner for a council plan review", () => {
  const prompts = () => h.sent.filter((s) => s.tabId === h.TAB && s.cmd.type === "prompt");
  // The same gate shape as the html-gates describe above (issue #312 follow-up).
  const htmlTab = () =>
    rpcTabState({
      planReview: {
        request: {
          title: "add auth",
          planFilePath: "local://auth-plan.html",
          planAbsPath: "/l/auth-plan.html",
          sourceHash: SOURCE_HASH,
        },
        frame: { id: "g1" },
      },
    });

  it("a markdown gate rides the select reply, then steers the council request with the notes", () => {
    h.useStore.setState({ rpc: { [h.TAB]: rpcTabState() } });
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "extension_ui_request",
      id: "c1",
      method: "select",
      title: "omp-ui:plan-review:" + JSON.stringify({ title: "t", planFilePath: "local://p.md" }),
    });
    h.useStore.getState().sendPlanToCouncil(h.TAB, { text: "drop X" });
    expect(h.sent.find((s) => s.cmd.type === "extension_ui_response")?.cmd).toMatchObject({ id: "c1", value: "refine" });
    expect(h.useStore.getState().rpc[h.TAB]!.planReview).toBeNull();
    const prompt = prompts()[0]!.cmd;
    expect(prompt.streamingBehavior).toBe("steer");
    expect(String(prompt.message)).toContain("omp-ui_council");
    expect(String(prompt.message)).toContain("`local://p.md`");
    expect(String(prompt.message)).toContain("drop X");
    expect(answerPlanReview).not.toHaveBeenCalled();
  });

  it("an html gate steers only after main accepts the refine answer", async () => {
    h.useStore.setState({ rpc: { [h.TAB]: htmlTab() } });
    h.useStore.getState().sendPlanToCouncil(h.TAB);
    expect(answerPlanReview).toHaveBeenCalledWith(h.TAB, "g1", "refine", SOURCE_HASH);
    expect(prompts()).toHaveLength(0);
    await h.flushMicrotasks();
    const prompt = prompts()[0]!.cmd;
    expect(prompt.streamingBehavior).toBe("steer");
    expect(String(prompt.message)).toContain("`local://auth-plan.html`");
  });

  it("an html gate whose refine is rejected sends no council request", async () => {
    h.useStore.setState({ rpc: { [h.TAB]: htmlTab() } });
    answerPlanReview.mockResolvedValueOnce({ status: "rejected", reason: "stale" });
    h.useStore.getState().sendPlanToCouncil(h.TAB);
    await h.flushMicrotasks();
    expect(prompts()).toHaveLength(0);
    expect(h.useStore.getState().rpc[h.TAB]!.planReview).not.toBeNull();
  });
});

describe("transcript HTML adoption", () => {
  const sessionId = "s";
  const requestId = "12345678-1234-1234-1234-123456789abc";
  const otherRequestId = "22345678-1234-1234-1234-123456789abc";
  const document = "<!doctype html>\r\n<html><body>😀 &amp; exact</body></html>\r\n";
  const planFilePath = `local://transcript-${requestId}-plan.html`;
  const selection: TranscriptPlanSelection = {
    version: 1, requestId, sessionId, entryId: "source", contentIndex: null,
    start: 0, end: document.length, contentHash: SOURCE_HASH, sourceHash: SOURCE_HASH,
    title: "Exact source",
  };
  const entries = {
    entries: [{ id: "source", parentId: null, type: "message", timestamp: "2026-11-12T12:00:00Z", message: { role: "user", content: document } }],
    leafId: "source",
  };
  const seed = (patch: Partial<RpcTabState> = {}) => {
    const tab = rpcTabState();
    h.useStore.setState({
      state: h.stateWithRecord(sessionId),
      rpc: { [h.TAB]: {
        ...tab,
        session: { ...tab.session, sessionId },
        commands: [{ name: PLAN_TRANSCRIPT_COMMAND, description: "" }],
        extensionStatus: { [PLAN_TRANSCRIPT_STATUS_KEY]: JSON.stringify({ version: 1, sessionId, available: true, busy: false, result: null }) },
        ...patch,
      } },
    });
  };
  const publish = (result: TranscriptPlanResult | null, patch: Partial<TranscriptPlanStatus> = {}) => {
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "extension_ui_request", id: "transcript-status", method: "setStatus",
      statusKey: PLAN_TRANSCRIPT_STATUS_KEY,
      statusText: JSON.stringify({ version: 1, sessionId, available: true, busy: false, result, ...patch }),
    });
  };

  it("loads original branch sources without a prompt or mode change", async () => {
    seed();
    const load = h.useStore.getState().loadTranscriptPlanSources(h.TAB);
    const read = h.sent.find(({ cmd }) => cmd.type === "get_entries")!;
    h.respond(h.TAB, read.cmd, entries);
    expect(await load).toEqual({ sessionId, candidates: [{
      entryId: "source", role: "user", timestamp: "2026-11-12T12:00:00Z", contentIndex: null,
      start: 0, end: document.length, text: document,
    }] });
    expect(h.sent.some(({ cmd }) => cmd.type === "prompt")).toBe(false);
    expect(h.useStore.getState().rpc[h.TAB]?.plan).toBeNull();
  });

  it("never falls back to a prompt when the advertised command is absent", async () => {
    seed({ commands: [] });
    await h.useStore.getState().refreshTranscriptPlanStatus(h.TAB);
    await expect(h.useStore.getState().loadTranscriptPlanSources(h.TAB)).rejects.toThrow();
    await expect(h.useStore.getState().adoptTranscriptPlan(h.TAB, selection)).rejects.toThrow();
    expect(h.sent).toHaveLength(0);
  });

  it.each(["unsupported", "malformed"])("reports %s original-entry reads without another transcript API", async (kind) => {
    seed();
    const load = h.useStore.getState().loadTranscriptPlanSources(h.TAB);
    const rejection = expect(load).rejects.toThrow();
    const read = h.sent[0]!;
    h.respond(h.TAB, read.cmd, kind === "unsupported" ? "Unknown command" : { entries: [], leafId: "missing" }, kind !== "unsupported");
    await rejection;
    expect(h.sent).toHaveLength(1);
    expect(h.useStore.getState().rpc[h.TAB]?.planReview).toBeNull();
  });

  it.each(["runtime", "session", "owner", "disconnect", "removed", "superseded"])("discards a source read after %s replacement", async (change) => {
    seed();
    const load = h.useStore.getState().loadTranscriptPlanSources(h.TAB);
    const read = h.sent[0]!;
    let newer: Promise<unknown> | null = null;
    if (change === "runtime") resetTabRuntimesForTests();
    if (change === "session") {
      const tab = h.useStore.getState().rpc[h.TAB]!;
      h.useStore.setState({ state: h.stateWithRecord("replacement"), rpc: { [h.TAB]: { ...tab, session: { ...tab.session, sessionId: "replacement" } } } });
    }
    if (change === "owner") h.useStore.setState({ state: remoteOwnedState(h.TAB, "new-owner") });
    if (change === "disconnect") h.useStore.setState({ exited: { [h.TAB]: 0 } });
    if (change === "superseded") {
      newer = h.useStore.getState().loadTranscriptPlanSources(h.TAB);
      h.respond(h.TAB, h.sent[1]!.cmd, entries);
    }
    h.respond(h.TAB, read.cmd, entries);
    if (change === "removed") h.useStore.setState({ rpc: {} });
    expect(await load).toBeNull();
    if (newer) expect(await newer).toMatchObject({ sessionId });
  });

  it.each([
    { status: "running" as const },
    { busy: true },
    { commandAdmissionBlocked: true },
    { compacting: { startedAt: 1 } },
    { extensionQueue: [{ method: "select" }] },
    { planReview: { request: { title: "Other", planFilePath: "local://other-plan.html", planAbsPath: null }, frame: { id: "other" } } },
  ])("refuses busy adoption and reads without sending anything: %o", async (patch) => {
    seed(patch);
    await expect(h.useStore.getState().loadTranscriptPlanSources(h.TAB)).rejects.toThrow();
    await expect(h.useStore.getState().adoptTranscriptPlan(h.TAB, selection)).rejects.toThrow();
    expect(h.sent).toHaveLength(0);
  });

  it("rechecks host availability after reading entries", async () => {
    seed();
    const load = h.useStore.getState().loadTranscriptPlanSources(h.TAB);
    const rejection = expect(load).rejects.toThrow();
    publish(null, { available: false });
    h.respond(h.TAB, h.sent[0]!.cmd, entries);
    await rejection;
  });

  it("submits once without awaiting the review-blocked command acknowledgement", async () => {
    seed();
    await h.useStore.getState().adoptTranscriptPlan(h.TAB, selection);
    expect(h.sent).toHaveLength(1);
    expect(h.useStore.getState().rpc[h.TAB]?.planReview).toBeNull();
    await expect(h.useStore.getState().adoptTranscriptPlan(h.TAB, selection)).rejects.toThrow();
    const command = h.sent[0]!;
    h.respond(h.TAB, command.cmd, {});
    await h.flushMicrotasks();
    expect(h.sent).toHaveLength(1);
  });

  it("does not confuse a captured receipt, another client's request, or another gate with its own review", async () => {
    seed();
    await h.useStore.getState().adoptTranscriptPlan(h.TAB, selection);
    publish({ requestId, sessionId, status: "captured", planFilePath, title: selection.title });
    expect(transcriptPlanReviewMatches(h.useStore.getState(), h.TAB, requestId)).toBe(false);
    const tab = h.useStore.getState().rpc[h.TAB]!;
    h.useStore.setState({ rpc: { [h.TAB]: { ...tab, planReview: {
      request: { title: selection.title, planFilePath, planAbsPath: "/session/local/copy.html", represented: true }, frame: { id: "real-gate" },
    } } } });
    expect(transcriptPlanReviewMatches(h.useStore.getState(), h.TAB, otherRequestId)).toBe(false);
    publish({ requestId: otherRequestId, sessionId, status: "captured", planFilePath: "local://other-plan.html", title: "Other" });
    expect(transcriptPlanReviewMatches(h.useStore.getState(), h.TAB, requestId)).toBe(false);
    publish({ requestId, sessionId, status: "captured", planFilePath, title: selection.title });
    expect(transcriptPlanReviewMatches(h.useStore.getState(), h.TAB, requestId)).toBe(true);
    expect(answerPlanReview).not.toHaveBeenCalled();
    h.respond(h.TAB, h.sent[0]!.cmd, {});
  });

  it("retains saved-path preflight diagnostics without requiring a local picker or answering a gate", () => {
    seed();
    const failure: TranscriptPlanResult = {
      requestId, sessionId, status: "failed", code: "preflight", message: "Validation failed", planFilePath,
      preflight: { status: "failed", sourceHash: SOURCE_HASH, diagnostics: [{
        code: "HTML_PARSE_ERROR", stage: "source", repair: "source", severity: "error", message: "Invalid HTML",
        detail: "unexpected end", excerpt: "<html>", location: { startOffset: 0, endOffset: 6, line: 1, column: 1 },
      }] },
    };
    publish(failure);
    expect(transcriptPlanStatus(h.useStore.getState(), h.TAB)?.result).toEqual(failure);
    h.useStore.setState({ activeTabId: null });
    expect(transcriptPlanStatus(h.useStore.getState(), h.TAB)?.result).toEqual(failure);
    expect(transcriptPlanReviewMatches(h.useStore.getState(), h.TAB, requestId)).toBe(false);
    expect(h.useStore.getState().rpc[h.TAB]!.planReview).toBeNull();
    expect(h.sent.some(({ cmd }) => cmd.type === "prompt")).toBe(false);
    expect(answerPlanReview).not.toHaveBeenCalled();
  });

  it("ignores receipts from a prior session", () => {
    seed();
    publish({ requestId, sessionId: "prior", status: "failed", code: "busy", message: "Old receipt" }, { sessionId: "prior" });
    expect(transcriptPlanStatus(h.useStore.getState(), h.TAB)).toBeNull();
    expect(transcriptPlanReviewMatches(h.useStore.getState(), h.TAB, requestId)).toBe(false);
  });

  it("refreshes host capability without creating a review or changing plan mode", async () => {
    seed();
    const refresh = h.useStore.getState().refreshTranscriptPlanStatus(h.TAB);
    expect(h.sent).toHaveLength(1);
    publish(null, { available: false, reason: "Owner capability unavailable" });
    h.respond(h.TAB, h.sent[0]!.cmd, {});
    await refresh;
    expect(transcriptPlanStatus(h.useStore.getState(), h.TAB)).toMatchObject({ available: false, result: null });
    expect(h.useStore.getState().rpc[h.TAB]).toMatchObject({ plan: null, planReview: null });
    expect(h.useStore.getState().rpc[h.TAB]?.items).toHaveLength(0);
    expect(answerPlanReview).not.toHaveBeenCalled();
  });

  it("invalidates a read across a real owner-down/up broadcast even when the tab runtime is retained", async () => {
    seed();
    // init() latches its listener per module. A static import would reuse that latch.
    vi.resetModules();
    const { useStore: fresh } = await import("../../store");
    const initial = remoteOwnedState(h.TAB, "owner");
    h.backendState = initial;
    fresh.setState({
      state: initial,
      tabs: [tabInfo({ tabId: h.TAB, instanceId: "owner", mode: "rpc-ui", projectCwd: "/remote/p" })],
      rpc: h.useStore.getState().rpc,
      activeTabId: h.TAB,
      // Keep the runtime deliberately. The disconnect fence must work before reboot.
      bootRpcTab: vi.fn(async () => {}),
    });
    await fresh.getState().init();
    const onState = h.mockBackend.onStateChanged.mock.calls[0]![0] as (state: BackendState) => void;
    const response = deferred<unknown>();
    fresh.setState({ rpcCommand: async () => response.promise });
    const load = fresh.getState().loadTranscriptPlanSources(h.TAB);
    onState({ ...initial, remoteInstances: initial.remoteInstances.map((instance) => ({ ...instance, status: "unreachable" })) });
    onState(initial);
    response.resolve({ data: entries });
    expect(await load).toBeNull();
    const { resetTabRuntimesForTests: resetFreshRuntimes } = await import("./shared");
    resetFreshRuntimes();
  });
});

describe("Run as swarm dispatches plans through SwarmManager.start", () => {
  const summaryStub = {
    swarmId: "sw-plan-1",
    title: "Fix login",
    coordinatorTabId: h.TAB,
    status: "active" as const,
    memberCount: 1,
    activeCount: 1,
    waitingCount: 0,
    pausedCount: 0,
    retiredCount: 0,
    postCount: 1,
    totalWakes: 0,
    totalSpendUsd: 0,
    spendCapUsd: null,
    pendingApprovalCount: 0,
    createdAtMs: 1,
    closedAtMs: null,
  };

  const openGate = (id: string, planText = "# Plan\n\nStep 1"): void => {
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "extension_ui_request",
      id,
      method: "select",
      title:
        "omp-ui:plan-review:" +
        JSON.stringify({ title: "Fix login", planFilePath: "local://fix-plan.md" }),
    });
    h.useStore.setState((s) => ({
      rpc: {
        ...s.rpc,
        [h.TAB]: { ...s.rpc[h.TAB]!, planText },
      },
    }));
  };

  beforeEach(() => {
    startSwarmMock.mockReset();
    startSwarmMock.mockResolvedValue(summaryStub);
    getSwarmMock.mockReset();
    getSwarmMock.mockResolvedValue(null);
    listSwarmPostsMock.mockReset();
    listSwarmPostsMock.mockResolvedValue({ posts: [], hasMore: false, headSeq: 0 });
    const state = h.stateWithRecord("s1");
    h.backendState = state;
    h.useStore.setState({
      state,
      tabs: [tabInfo({ tabId: h.TAB, mode: "rpc-ui", projectCwd: "/project" })],
      activeTabId: h.TAB,
      rpc: { [h.TAB]: rpcTabState({ status: "ready" }) },
      handedOffFor: {},
      observedPlanHandoffs: {},
    });
    h.sent.length = 0;
  });

  it("same-session swarm waits for turn idle, exits Plan mode, calls startSwarm, and sends no prompt or goal", async () => {
    const base = h.stateWithRecord("s1");
    const group = base.projects[0]!;
    const planState: BackendState = {
      ...base,
      projects: [{ ...group, sessions: [{ ...group.sessions[0]!, agentMode: "plan" }] }],
    };
    h.backendState = planState;
    h.useStore.setState({
      state: planState,
      rpc: {
        [h.TAB]: rpcTabState({
          status: "running",
          plan: { enabled: true, planFilePath: "local://fix-plan.md", planAbsPath: "/p/fix.md", approved: false },
        }),
      },
    });
    openGate("sw-same");
    h.useStore.getState().executePlan(h.TAB, "existing", {
      swarm: true,
      ultrathink: true,
      orchestrate: true,
      workflowz: true,
      destination: { kind: "project-checkout", branch: "main" },
    });
    await h.flushMicrotasks();
    // Still waiting for drafting turn to finish.
    expect(startSwarmMock).not.toHaveBeenCalled();

    // Drafting turn finishes while still in Plan mode — must still wait for Build mode.
    h.useStore.setState((s) => ({
      rpc: {
        ...s.rpc,
        [h.TAB]: {
          ...s.rpc[h.TAB]!,
          status: "ready",
        },
      },
    }));
    await h.flushMicrotasks();
    expect(startSwarmMock).not.toHaveBeenCalled();

    // Plan mode exits — now startSwarm fires.
    h.useStore.setState((s) => ({
      rpc: {
        ...s.rpc,
        [h.TAB]: {
          ...s.rpc[h.TAB]!,
          plan: { enabled: false, planFilePath: null, planAbsPath: null, approved: true },
        },
      },
    }));
    await h.flushMicrotasks();
    await h.flushMicrotasks();

    expect(startSwarmMock).toHaveBeenCalledTimes(1);
    const [tabId, brief, opts] = startSwarmMock.mock.calls[0]!;
    expect(tabId).toBe(h.TAB);
    expect(brief).toBe(
      'Execute the approved plan: "Fix login" (plan file: local://fix-plan.md).\n' +
        "Target checkout: project checkout on branch `main`.",
    );
    expect(opts).toMatchObject({
      title: "Fix login",
      preserveSessionModel: true,
    });
    expect(opts.kickoffContext).toContain("ultrathink\n\nThe plan review is complete");
    expect(opts.kickoffContext).not.toContain("orchestrate\n\n");
    expect(opts.kickoffContext).not.toContain("workflowz\n\n");
    expect(h.sent.some((s) => s.cmd.type === "prompt" || s.cmd.type === "follow_up")).toBe(false);
    expect(h.sent.some((s) => s.cmd.type === "goal")).toBe(false);
  });

  it("same-session swarm skips applyStagedParams when swarmUseRoleModel is true", async () => {
    openGate("sw-role-same");
    h.useStore.getState().executePlan(h.TAB, "existing", {
      swarm: true,
      swarmUseRoleModel: true,
      model: { id: "m1", name: "M1", provider: "p" },
      thinkingLevel: "high",
    });
    await h.flushMicrotasks();
    await h.flushMicrotasks();

    expect(h.sent.some((s) => s.cmd.type === "set_model" || s.cmd.type === "set_thinking_level")).toBe(false);
    expect(startSwarmMock).toHaveBeenCalledWith(
      h.TAB,
      'Execute the approved plan: "Fix login" (plan file: local://fix-plan.md).',
      expect.objectContaining({
        title: "Fix login",
        preserveSessionModel: false,
      }),
    );
  });

  it("worktree swarm spawns session, embeds plan in kickoffContext, and completes handoff only when startSwarm succeeds", async () => {
    h.mockBackend.spawnSession.mockResolvedValueOnce({ tabId: "swarm-wt-tab" });
    openGate("sw-wt", "# Auth Plan\n\nImplement OAuth flow.");
    h.useStore.getState().executePlan(h.TAB, "worktree", {
      swarm: true,
      swarmUseRoleModel: true,
      ultrathink: true,
      model: { id: "m1", name: "M1", provider: "p" },
      destination: { kind: "worktree", branch: "feat/oauth" },
      worktree: { branch: "feat/oauth", baseRef: "main", baseBranch: null },
    });
    await h.flushMicrotasks();
    h.useStore.setState((s) => ({
      rpc: { ...s.rpc, "swarm-wt-tab": rpcTabState({ status: "ready" }) },
    }));
    await h.flushMicrotasks();
    await h.flushMicrotasks();

    expect(h.mockBackend.spawnSession).toHaveBeenCalledWith(
      expect.objectContaining({
        worktree: { mint: { branch: "feat/oauth", baseRef: "main", baseBranch: null } },
      }),
    );
    expect(
      h.sent.some((s) => s.tabId === "swarm-wt-tab" && (s.cmd.type === "set_model" || s.cmd.type === "prompt")),
    ).toBe(false);
    expect(startSwarmMock).toHaveBeenCalledTimes(1);
    const [tabId, brief, opts] = startSwarmMock.mock.calls[0]!;
    expect(tabId).toBe("swarm-wt-tab");
    expect(brief).toBe(
      'Execute the approved plan: "Fix login" (plan file: local://fix-plan.md).\n' +
        "Target checkout: worktree branch `feat/oauth` (worker worktrees cut from this branch; verifier reuses this checkout).",
    );
    expect(opts).toMatchObject({
      title: "Fix login",
      preserveSessionModel: false,
    });
    expect(opts.kickoffContext).toContain("ultrathink\n\nA plan was approved for this project.");
    expect(opts.kickoffContext).toContain("Implement OAuth flow.");
    expect(h.useStore.getState().handedOffFor[h.TAB]).toBe("swarm-wt-tab");
    expect(h.mockBackend.hibernatePlanSource).toHaveBeenCalledWith(h.TAB, "swarm-wt-tab");
    const srcNotices = h.useStore
      .getState()
      .rpc[h.TAB]!.items.filter((i) => i.kind === "notice" && i.level === "info");
    expect(srcNotices.at(-1)).toMatchObject({
      text: "plan approved — swarm dispatched to a fresh worktree session",
    });
  });

  it("fresh swarm leaves planning session intact and posts warn notice when startSwarm fails", async () => {
    h.mockBackend.spawnSession.mockResolvedValueOnce({ tabId: "swarm-fail-tab" });
    startSwarmMock.mockRejectedValueOnce(new Error("swarm disabled on host"));
    openGate("sw-fail", "# Plan\n\nDetails");
    h.useStore.getState().executePlan(h.TAB, "fresh", { swarm: true });
    await h.flushMicrotasks();
    h.useStore.setState((s) => ({
      rpc: { ...s.rpc, "swarm-fail-tab": rpcTabState({ status: "ready" }) },
    }));
    await h.flushMicrotasks();
    await h.flushMicrotasks();

    expect(h.useStore.getState().handedOffFor[h.TAB]).toBeUndefined();
    expect(h.mockBackend.hibernatePlanSource).not.toHaveBeenCalled();
    const warn = h.useStore
      .getState()
      .rpc["swarm-fail-tab"]!.items.filter((i) => i.kind === "notice" && i.level === "warn");
    expect(warn.at(-1)).toMatchObject({
      text: expect.stringContaining("plan approved, but swarm could not start"),
    });
  });

  it("same-session swarm forwards swarmRoleModels as roleModels and skips applyStagedParams when coordinator override is set", async () => {
    openGate("sw-role-overrides-same");
    h.useStore.getState().executePlan(h.TAB, "existing", {
      swarm: true,
      swarmUseRoleModel: false,
      swarmRoleModels: {
        coordinator: "anthropic/claude-opus-4-6:high",
        worker: "openai/gpt-5",
        verifier: null,
      },
      model: { id: "m1", name: "M1", provider: "p" },
      thinkingLevel: "high",
    });
    await h.flushMicrotasks();
    await h.flushMicrotasks();

    expect(h.sent.some((s) => s.cmd.type === "set_model" || s.cmd.type === "set_thinking_level")).toBe(false);
    expect(startSwarmMock).toHaveBeenCalledWith(
      h.TAB,
      'Execute the approved plan: "Fix login" (plan file: local://fix-plan.md).',
      expect.objectContaining({
        title: "Fix login",
        preserveSessionModel: true,
        roleModels: {
          coordinator: "anthropic/claude-opus-4-6:high",
          worker: "openai/gpt-5",
          verifier: null,
        },
      }),
    );
  });

  it("worktree swarm forwards swarmRoleModels as roleModels and skips applyStagedParams when coordinator override is set", async () => {
    h.mockBackend.spawnSession.mockResolvedValueOnce({ tabId: "swarm-wt-roles-tab" });
    openGate("sw-wt-roles", "# Plan\n\nDetails");
    h.useStore.getState().executePlan(h.TAB, "worktree", {
      swarm: true,
      swarmRoleModels: {
        coordinator: "anthropic/claude-opus-4-6",
        verifier: "openai/gpt-5",
      },
      model: { id: "m1", name: "M1", provider: "p" },
      thinkingLevel: "medium",
      destination: { kind: "worktree", branch: "feat/roles" },
      worktree: { branch: "feat/roles", baseRef: "main", baseBranch: null },
    });
    await h.flushMicrotasks();
    h.useStore.setState((s) => ({
      rpc: { ...s.rpc, "swarm-wt-roles-tab": rpcTabState({ status: "ready" }) },
    }));
    await h.flushMicrotasks();
    await h.flushMicrotasks();

    expect(
      h.sent.some(
        (s) =>
          s.tabId === "swarm-wt-roles-tab" &&
          (s.cmd.type === "set_model" || s.cmd.type === "set_thinking_level"),
      ),
    ).toBe(false);
    expect(startSwarmMock).toHaveBeenCalledWith(
      "swarm-wt-roles-tab",
      expect.stringContaining('Execute the approved plan: "Fix login"'),
      expect.objectContaining({
        roleModels: {
          coordinator: "anthropic/claude-opus-4-6",
          verifier: "openai/gpt-5",
        },
      }),
    );
  });

  it("omits roleModels from startSwarm options when swarmRoleModels is empty or all-null", async () => {
    openGate("sw-role-empty");
    h.useStore.getState().executePlan(h.TAB, "existing", {
      swarm: true,
      swarmRoleModels: { coordinator: null, worker: null, verifier: null },
    });
    await h.flushMicrotasks();
    await h.flushMicrotasks();

    expect(startSwarmMock).toHaveBeenCalledTimes(1);
    const [, , opts] = startSwarmMock.mock.calls[0]!;
    expect("roleModels" in opts).toBe(false);
  });
});

describe("Linked Plan → Build review builder-first focus", () => {
  it("mounts the linked builder visible and focused on executePlan with linkedReview: true", async () => {
    startLinkedPlanBuildMock.mockReset();
    notifyLinkedPlanBuilderSeededMock.mockReset();
    startLinkedPlanBuildMock.mockResolvedValueOnce({
      linkId: "link-focus-1",
      builderTabId: "linked-builder-tab",
    });
    const state = h.stateWithRecord("s1");
    h.backendState = state;
    h.useStore.setState({
      state,
      tabs: [tabInfo({ tabId: h.TAB })],
      activeTabId: h.TAB,
      rpc: { [h.TAB]: rpcTabState({ status: "ready" }) },
    });
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "extension_ui_request",
      id: "linked-focus",
      method: "select",
      title:
        "omp-ui:plan-review:" +
        JSON.stringify({ title: "Linked Plan", planFilePath: "local://linked-plan.md" }),
    });
    h.useStore.setState((s) => ({
      rpc: {
        ...s.rpc,
        [h.TAB]: { ...s.rpc[h.TAB]!, planText: "# Linked Plan\n\nDetails" },
      },
    }));
    h.useStore.getState().executePlan(h.TAB, "fresh", {
      linkedReview: true,
    });
    await h.flushMicrotasks();

    const tab = h.useStore.getState().tabs.find((t) => t.tabId === "linked-builder-tab");
    expect(tab).toBeDefined();
    expect(tab?.hidden).toBe(false);
    expect(h.useStore.getState().activeTabId).toBe("linked-builder-tab");
  });
});

describe("Precise mode dispatch", () => {
  const preciseSnapshot = (overrides: Partial<PreciseSnapshot> = {}): PreciseSnapshot => ({
    version: 1,
    processKey: "proc-1",
    sessionId: "sess-1",
    revision: 1,
    available: true,
    unavailable: null,
    enabled: false,
    result: null,
    ...overrides,
  });

  const publishPrecise = (tabId: string, snapshot: PreciseSnapshot): void => {
    h.useStore.getState().handleRpcFrame(tabId, {
      type: "extension_ui_request",
      id: `precise-${snapshot.revision}-${Math.random().toString(36).slice(2)}`,
      method: "setStatus",
      statusKey: PRECISE_STATUS_KEY,
      statusText: JSON.stringify(snapshot),
    });
  };

  const precisePromptsFor = (tabId: string): string[] =>
    h.sent
      .filter(
        ({ tabId: t, cmd }) =>
          t === tabId &&
          cmd.type === "prompt" &&
          typeof cmd.message === "string" &&
          String(cmd.message).startsWith(`/${PRECISE_COMMAND} command `),
      )
      .map(({ cmd }) => String(cmd.message));

  const warnNoticeTexts = (tabId: string): string[] =>
    h.useStore
      .getState()
      .rpc[tabId]!.items.filter((i) => i.kind === "notice")
      .filter((i) => i.level === "warn")
      .map((i) => i.text);

  const nonPrecisePromptsFor = (
    tabId: string,
  ): Array<{ index: number; message: string; frame: (typeof h.sent)[number] }> =>
    h.sent
      .map((frame, index) => ({ frame, index }))
      .filter(
        ({ frame }) =>
          frame.tabId === tabId &&
          frame.cmd.type === "prompt" &&
          typeof frame.cmd.message === "string" &&
          !String(frame.cmd.message).startsWith(`/${PRECISE_COMMAND} command `),
      )
      .map(({ frame, index }) => ({
        index,
        message: String(frame.cmd.message),
        frame,
      }));

  const requestOf = (
    message: string,
  ): { requestId: string; sessionId: string; processKey: string; command: string } =>
    JSON.parse(message.slice(message.indexOf("command ") + "command ".length)) as {
      requestId: string;
      sessionId: string;
      processKey: string;
      command: string;
    };

  const openGate = (
    id: string,
    planText = "# Plan\n\nStep 1",
    precise: PreciseSnapshot | null = preciseSnapshot({ enabled: false }),
  ): void => {
    const state = h.stateWithRecord("s1");
    h.backendState = state;
    h.useStore.setState({
      state,
      tabs: [tabInfo({ tabId: h.TAB, mode: "rpc-ui" })],
      activeTabId: h.TAB,
      rpc: { [h.TAB]: rpcTabState({ status: "ready", precise }) },
      handedOffFor: {},
      observedPlanHandoffs: {},
    });
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "extension_ui_request",
      id,
      method: "select",
      title:
        "omp-ui:plan-review:" +
        JSON.stringify({ title: "Fix login", planFilePath: "local://fix-plan.md" }),
    });
    h.useStore.setState((s) => ({
      rpc: { ...s.rpc, [h.TAB]: { ...s.rpc[h.TAB]!, planText } },
    }));
  };

  const completePrecise = async (tabId: string, message: string): Promise<void> => {
    const request = requestOf(message);
    const frame = h.sent.find(
      ({ tabId: t, cmd }) =>
        t === tabId && cmd.type === "prompt" && cmd.message === message,
    );
    expect(frame).toBeDefined();
    h.respond(tabId, frame!.cmd, {});
    publishPrecise(
      tabId,
      preciseSnapshot({
        revision: 2,
        sessionId: request.sessionId,
        processKey: request.processKey,
        enabled: true,
        result: { requestId: request.requestId, ok: true, text: "Precise mode enabled." },
      }),
    );
    await h.flushMicrotasks();
  };

  const swarmSummary = {
    swarmId: "sw-plan-precise",
    title: "Fix login",
    coordinatorTabId: h.TAB,
    status: "active" as const,
    memberCount: 1,
    activeCount: 1,
    waitingCount: 0,
    pausedCount: 0,
    retiredCount: 0,
    postCount: 1,
    totalWakes: 0,
    totalSpendUsd: 0,
    spendCapUsd: null,
    pendingApprovalCount: 0,
    createdAtMs: 1,
    closedAtMs: null,
  };

  beforeEach(() => {
    h.mockBackend.spawnSession.mockReset();
    startSwarmMock.mockReset();
    startSwarmMock.mockResolvedValue(swarmSummary);
    getSwarmMock.mockReset();
    getSwarmMock.mockResolvedValue(null);
    listSwarmPostsMock.mockReset();
    listSwarmPostsMock.mockResolvedValue({ posts: [], hasMore: false, headSeq: 0 });
    startLinkedPlanBuildMock.mockReset();
    notifyLinkedPlanBuilderSeededMock.mockReset();
    h.sent.length = 0;
  });

  it("enables precise before the existing implementation prompt", async () => {
    openGate("precise-existing-order");
    h.useStore.getState().executePlan(h.TAB, "existing", { precise: true });
    await h.flushMicrotasks();
    const precise = precisePromptsFor(h.TAB);
    expect(precise).toHaveLength(1);
    const preciseMsg = precise[0]!;
    expect(requestOf(preciseMsg)).toMatchObject({
      command: "on",
      sessionId: "sess-1",
      processKey: "proc-1",
    });
    expect(nonPrecisePromptsFor(h.TAB)).toEqual([]);

    await completePrecise(h.TAB, preciseMsg);
    const implementation = nonPrecisePromptsFor(h.TAB);
    expect(implementation).toHaveLength(1);
    const preciseIndex = h.sent.findIndex(
      ({ tabId, cmd }) =>
        tabId === h.TAB && cmd.type === "prompt" && cmd.message === preciseMsg,
    );
    expect(preciseIndex).toBeGreaterThanOrEqual(0);
    expect(implementation[0]!.index).toBeGreaterThan(preciseIndex);
    h.respond(h.TAB, implementation[0]!.frame.cmd, {});
    await h.flushMicrotasks();
  });

  it("waits for the drafting turn to stop before sending the precise command", async () => {
    openGate("precise-existing-idle");
    h.useStore.setState((s) => ({
      rpc: { ...s.rpc, [h.TAB]: { ...s.rpc[h.TAB]!, status: "running" } },
    }));
    h.useStore.getState().executePlan(h.TAB, "existing", { precise: true });
    await h.flushMicrotasks();
    expect(precisePromptsFor(h.TAB)).toEqual([]);

    h.useStore.setState((s) => ({
      rpc: { ...s.rpc, [h.TAB]: { ...s.rpc[h.TAB]!, status: "ready" } },
    }));
    await h.flushMicrotasks();
    const precise = precisePromptsFor(h.TAB);
    expect(precise).toHaveLength(1);
    await completePrecise(h.TAB, precise[0]!);
    const implementation = nonPrecisePromptsFor(h.TAB);
    expect(implementation).toHaveLength(1);
    h.respond(h.TAB, implementation[0]!.frame.cmd, {});
    await h.flushMicrotasks();
  });

  it.each(["fresh", "worktree"] as const)(
    "enables precise before the %s seed prompt",
    async (context) => {
      const freshId = `precise-${context}-tab`;
      h.mockBackend.spawnSession.mockResolvedValueOnce({ tabId: freshId });
      openGate(`precise-${context}-order`, "# Plan\n\nStep 1");
      h.useStore.getState().executePlan(h.TAB, context, {
        precise: true,
        ...(context === "worktree"
          ? {
              destination: { kind: "worktree" as const, branch: "feat/precise" },
              worktree: { branch: "feat/precise", baseRef: "main", baseBranch: null },
            }
          : {}),
      });
      await h.flushMicrotasks();
      expect(h.mockBackend.spawnSession).toHaveBeenCalled();
      h.useStore.setState((s) => ({
        rpc: {
          ...s.rpc,
          [freshId]: rpcTabState({
            status: "ready",
            precise: preciseSnapshot({ enabled: false }),
          }),
        },
      }));
      await h.flushMicrotasks();
      const precise = precisePromptsFor(freshId);
      expect(precise).toHaveLength(1);
      expect(precisePromptsFor(h.TAB)).toEqual([]);

      await completePrecise(freshId, precise[0]!);
      const seeds = nonPrecisePromptsFor(freshId);
      expect(seeds).toHaveLength(1);
      expect(seeds[0]!.message).toContain("Step 1");
      const preciseIndex = h.sent.findIndex(
        ({ tabId, cmd }) =>
          tabId === freshId && cmd.type === "prompt" && cmd.message === precise[0]!,
      );
      expect(preciseIndex).toBeGreaterThanOrEqual(0);
      expect(seeds[0]!.index).toBeGreaterThan(preciseIndex);
      h.respond(freshId, seeds[0]!.frame.cmd, {});
      await h.flushMicrotasks();
    },
  );

  it("warns after an accepted existing prompt when precise is unavailable", async () => {
    openGate("precise-existing-fail", "# Plan\n\nStep 1", preciseSnapshot({ available: false }));
    h.useStore.getState().executePlan(h.TAB, "existing", { precise: true });
    await h.flushMicrotasks();
    expect(precisePromptsFor(h.TAB)).toEqual([]);
    const implementation = nonPrecisePromptsFor(h.TAB);
    expect(implementation).toHaveLength(1);
    h.respond(h.TAB, implementation[0]!.frame.cmd, {});
    await h.flushMicrotasks();
    expect(warnNoticeTexts(h.TAB)).toContain(PRECISE_UNAVAILABLE_NOTICE);
  });

  it("warns on a fresh receiver after an accepted seed when precise is unavailable", async () => {
    const freshId = "precise-fail-fresh";
    h.mockBackend.spawnSession.mockResolvedValueOnce({ tabId: freshId });
    openGate("precise-fresh-fail", "# Plan\n\nStep 1");
    h.useStore.getState().executePlan(h.TAB, "fresh", { precise: true });
    await h.flushMicrotasks();
    h.useStore.setState((s) => ({
      rpc: {
        ...s.rpc,
        [freshId]: rpcTabState({ status: "ready", precise: preciseSnapshot({ available: false }) }),
      },
    }));
    await h.flushMicrotasks();
    expect(precisePromptsFor(freshId)).toEqual([]);
    const seeds = nonPrecisePromptsFor(freshId);
    expect(seeds).toHaveLength(1);
    expect(seeds[0]!.message).toContain("Step 1");
    h.respond(freshId, seeds[0]!.frame.cmd, {});
    await h.flushMicrotasks();
    expect(warnNoticeTexts(freshId)).toContain(PRECISE_UNAVAILABLE_NOTICE);
  });

  it("warns a linked-review builder and still notifies seeding when precise is unavailable", async () => {
    const builderId = "linked-precise-builder";
    startLinkedPlanBuildMock.mockResolvedValueOnce({
      linkId: "link-precise",
      builderTabId: builderId,
    });
    openGate("precise-linked-fail", "# Linked Plan\n\nDetails");
    h.useStore.getState().executePlan(h.TAB, "fresh", {
      linkedReview: true,
      precise: true,
    });
    await h.flushMicrotasks();
    h.useStore.setState((s) => ({
      rpc: {
        ...s.rpc,
        [builderId]: rpcTabState({ status: "ready", precise: preciseSnapshot({ available: false }) }),
      },
    }));
    await h.flushMicrotasks();
    expect(precisePromptsFor(builderId)).toEqual([]);
    const seeds = nonPrecisePromptsFor(builderId);
    expect(seeds).toHaveLength(1);
    h.respond(builderId, seeds[0]!.frame.cmd, {});
    await h.flushMicrotasks();
    expect(warnNoticeTexts(builderId)).toContain(PRECISE_UNAVAILABLE_NOTICE);
    expect(notifyLinkedPlanBuilderSeededMock).toHaveBeenCalledWith(h.TAB, builderId);
  });

  it("ignores precise when goal is requested and still arms the goal", async () => {
    openGate("precise-goal-precedence");
    h.useStore.getState().executePlan(h.TAB, "existing", { precise: true, goal: true });
    await h.flushMicrotasks();
    expect(precisePromptsFor(h.TAB)).toEqual([]);
    const implementation = nonPrecisePromptsFor(h.TAB);
    expect(implementation).toHaveLength(1);
    h.respond(h.TAB, implementation[0]!.frame.cmd, {});
    await h.flushMicrotasks();
    expect(h.sent.some(({ tabId, cmd }) => tabId === h.TAB && cmd.type === "goal")).toBe(true);
    expect(warnNoticeTexts(h.TAB)).not.toContain(PRECISE_UNAVAILABLE_NOTICE);
  });

  it("ignores precise when swarm is requested and still starts the swarm", async () => {
    openGate("precise-swarm-precedence");
    h.useStore.getState().executePlan(h.TAB, "existing", {
      precise: true,
      swarm: true,
      destination: { kind: "project-checkout", branch: "main" },
    });
    await h.flushMicrotasks();
    await h.flushMicrotasks();
    expect(precisePromptsFor(h.TAB)).toEqual([]);
    expect(startSwarmMock).toHaveBeenCalledTimes(1);
  });

  it("does not append a precise warning when the implementation prompt is rejected", async () => {
    openGate("precise-rejected", "# Plan\n\nStep 1", preciseSnapshot({ available: false }));
    h.useStore.getState().executePlan(h.TAB, "existing", { precise: true });
    await h.flushMicrotasks();
    expect(precisePromptsFor(h.TAB)).toEqual([]);
    const implementation = nonPrecisePromptsFor(h.TAB);
    expect(implementation).toHaveLength(1);
    h.respond(h.TAB, implementation[0]!.frame.cmd, "prompt refused", false);
    await h.flushMicrotasks();
    expect(warnNoticeTexts(h.TAB)).not.toContain(PRECISE_UNAVAILABLE_NOTICE);
  });
});
