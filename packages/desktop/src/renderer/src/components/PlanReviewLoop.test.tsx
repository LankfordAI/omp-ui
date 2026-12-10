// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BackendState, PlanReviewSummary, SessionSummary } from "@omp-ui/core/types";
const backendMock = {
  getProjectOpenAvailability: vi.fn(async () => ({ vsCode: false, terminal: false })),
  openProject: vi.fn(async () => {}),
  setPlanReviewLoopMode: vi.fn(async () => {}),
  setPlanReviewLoopMaxExchanges: vi.fn(async () => {}),
  pausePlanReview: vi.fn(async () => {}),
  triggerPlanReview: vi.fn(async () => {}),
};
Object.assign(window, { ompBackend: backendMock });
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

// Dynamic imports are required: store.ts reads window.ompBackend at module load.
const { useStore, worktreeSharers } = await import("../store");
const { backendState, tabInfo } = await import("../test/fixtures");
const { ExperimentalPage } = await import("./settings/ExperimentalPage");
const { PlanReviewTether } = await import("./PlanReviewTether");
const { WorktreeChip } = await import("./WorktreeChip");
const { BuildPlanControl } = await import("./BuildPlanControl");
let root: Root | null = null;
let host: HTMLDivElement | null = null;

function mount(node: React.ReactNode): HTMLDivElement {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root!.render(node);
  });
  return host;
}

function makeSession(tabId: string, patch: Partial<SessionSummary> = {}): SessionSummary {
  return {
    tabId,
    sessionId: `sess-${tabId}`,
    lineageDir: `lin-${tabId}`,
    projectCwd: "/repo",
    worktree: null,
    planImplementationSource: null,
    experiment: null,
    launchedAt: "2026-12-10T01:00:00.000Z",
    mode: "rpc-ui",
    agentMode: "build",
    compactionMethod: null,
    approvalMode: null,
    serviceTier: null,
    model: null,
    thinkingLevel: null,
    advisor: false,
    advisorModel: null,
    subagentModels: null,
    proposedPlans: [],
    private: false,
    chat: false,
    askSource: null,
    fleet: null,
    autoTitled: false,
    snoozed: false,
    snoozedUntilMs: null,
    reminderAtMs: null,
    pinnedAtMs: null,
    settledAtMs: null,
    heldPrompt: null,
    scheduledPrompt: null,
    routine: null,
    swarm: null,
    planReview: null,
    pullRequests: [],
    autoSettleOnMerge: null,
    capabilityOverrides: null,
    cachedTitle: tabId,
    cachedModified: null,
    title: tabId,
    status: "complete",
    live: "live",
    pendingPlan: null,
    planSettle: null,
    streamStalled: false,
    turnRunning: false,
    awaitingHumanAnswer: false,
    ...patch,
  };
}

function stateWith(sessions: SessionSummary[], patch: Partial<BackendState> = {}): BackendState {
  return backendState({
    projects: [
      {
        project: {
          path: "/repo",
          name: "repo",
          addedAt: "2026-12-10T00:00:00.000Z",
          lastModel: null,
          lastThinkingLevel: null,
          lastAdvisor: null,
          lastAdvisorModel: null,
          defaultModel: null,
          defaultAdvisorModel: null,
          browserClock: false,
          councilRoster: null,
          knowledgeHome: null,
          repositoryKey: null,
          icon: null,
        },
        sessions,
      },
    ],
    ...patch,
  });
}

beforeEach(() => {
  useStore.setState({
    state: backendState(),
    tabs: [],
    activeTabId: null,
    rpc: {},
  });
});

afterEach(() => {
  if (root) {
    act(() => root!.unmount());
    root = null;
  }
  host?.remove();
  host = null;
});

describe("ExperimentalPage Linked Plan → Build review controls", () => {
  it("renders Off/Manual/On selector and persists mode + max automated exchanges", () => {
    const setPlanReviewLoopMode = vi.fn(async () => {});
    const setPlanReviewLoopMaxExchanges = vi.fn(async () => {});
    useStore.setState({
      state: backendState({ planReviewLoopMode: "off", planReviewLoopMaxExchanges: 5 }),
      setPlanReviewLoopMode,
      setPlanReviewLoopMaxExchanges,
    });

    const el = mount(<ExperimentalPage />);
    expect(el.textContent).toContain("Linked Plan → Build review (beta)");
    expect(el.querySelector('input[aria-label="Max automated exchanges"]')).toBeNull();

    const manualBtn = [...el.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Manual")!;
    act(() => manualBtn.click());
    expect(setPlanReviewLoopMode).toHaveBeenCalledWith("manual");

    act(() => {
      useStore.setState({
        state: backendState({ planReviewLoopMode: "on", planReviewLoopMaxExchanges: 5 }),
      });
    });
    const maxInput = el.querySelector<HTMLInputElement>('input[aria-label="Max automated exchanges"]')!;
    expect(maxInput).not.toBeNull();
    expect(maxInput.value).toBe("5");

    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(maxInput, "8");
      maxInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(setPlanReviewLoopMaxExchanges).toHaveBeenCalledWith(8);
  });
});

describe("PlanReviewTether", () => {
  const baseReview: PlanReviewSummary = {
    linkId: "link-1",
    plannerTabId: "tab-planner",
    builderTabId: "tab-builder",
    planTitle: "Feature Plan",
    planFilePath: "local://feature-plan.html",
    phase: "building",
    exchanges: 2,
    maxExchanges: 5,
    reason: null,
    verdictSummary: null,
    updatedAt: "2026-12-10T01:00:00.000Z",
  };

  it("shows phase, counter, clickable builder row, and Pause / Send for review actions", () => {
    const pausePlanReview = vi.fn(async () => {});
    const triggerPlanReview = vi.fn(async () => {});
    const openSession = vi.fn(async () => {});

    const planner = makeSession("tab-planner", {
      title: "Planner",
      agentMode: "plan",
      planReview: { linkId: "link-1", role: "planner", partnerTabId: "tab-builder" },
    });
    const builder = makeSession("tab-builder", {
      title: "Builder run",
      planReview: { linkId: "link-1", role: "builder", partnerTabId: "tab-planner" },
      turnRunning: false,
    });

    useStore.setState({
      state: stateWith([planner, builder], { planReviews: [baseReview] }),
      pausePlanReview,
      triggerPlanReview,
      openSession,
    });

    const el = mount(<PlanReviewTether plannerTabId="tab-planner" parentTitle="Planner" />);
    expect(el.textContent).toContain("Building");
    expect(el.textContent).toContain("2/5");
    expect(el.textContent).toContain("Builder run");

    const pauseBtn = [...el.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Pause")!;
    act(() => pauseBtn.click());
    expect(pausePlanReview).toHaveBeenCalledWith("tab-planner");

    const builderRow = el.querySelector<HTMLButtonElement>('[data-plan-review-builder-tab="tab-builder"]')!;
    act(() => builderRow.click());
    expect(openSession).toHaveBeenCalledWith("tab-builder");

    act(() => {
      useStore.setState({
        state: stateWith([planner, builder], {
          planReviews: [{ ...baseReview, phase: "paused" }],
        }),
      });
    });
    expect(el.textContent).toContain("Paused");
    const reviewBtn = [...el.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "Send for review",
    )!;
    expect(reviewBtn.disabled).toBe(false);
    act(() => reviewBtn.click());
    expect(triggerPlanReview).toHaveBeenCalledWith("tab-planner");
  });
});

describe("Worktree ownership, worktreeSharers, and BuildPlanControl lock", () => {
  it("excludes linked builder from worktreeSharers and routes builder Finish worktree to planner", () => {
    const wt = { path: "/worktrees/feat-1", branch: "feat-1", base: "main" };
    const planner = makeSession("tab-planner", {
      worktree: wt,
      planReview: { linkId: "link-1", role: "planner", partnerTabId: "tab-builder" },
    });
    const builder = makeSession("tab-builder", {
      worktree: wt,
      planReview: { linkId: "link-1", role: "builder", partnerTabId: "tab-planner" },
    });
    const st = stateWith([planner, builder]);
    expect(worktreeSharers(st, "tab-planner", wt.path)).toEqual([]);

    const openFinishWorktree = vi.fn();
    useStore.setState({ state: st, openFinishWorktree });
    const el = mount(<WorktreeChip worktree={wt} tabId="tab-builder" hostLocalActions={true} />);
    const trigger = el.querySelector("button")!;
    act(() => trigger.click());
    const finishItem = [...document.body.querySelectorAll('[role="menuitem"]')].find((m) =>
      m.textContent?.includes("Finish worktree"),
    ) as HTMLElement;
    act(() => finishItem.click());
    expect(openFinishWorktree).toHaveBeenCalledWith("tab-planner");
  });

  it("disables switching to Build mode in BuildPlanControl while planner link is active", () => {
    const planner = makeSession("tab-planner", {
      agentMode: "plan",
      planReview: { linkId: "link-1", role: "planner", partnerTabId: "tab-builder" },
    });
    const review: PlanReviewSummary = {
      linkId: "link-1",
      plannerTabId: "tab-planner",
      builderTabId: "tab-builder",
      planTitle: "Feature",
      planFilePath: "local://feature-plan.html",
      phase: "building",
      exchanges: 0,
      maxExchanges: 5,
      reason: null,
      verdictSummary: null,
      updatedAt: "2026-12-10T01:00:00.000Z",
    };
    useStore.setState({
      state: stateWith([planner], { planReviews: [review] }),
      tabs: [tabInfo({ tabId: "tab-planner" })],
    });
    const el = mount(<BuildPlanControl tabId="tab-planner" />);
    const buildBtn = [...el.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Build")!;
    expect(buildBtn.disabled).toBe(true);
  });
});
