// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SwarmActivityEntry, SwarmDetail, SwarmPost, SwarmSummary } from "@omp-ui/core/types";

vi.mock("../../backend", () => ({
  backend: {
    setWindowChrome: vi.fn(async () => {}),
    getSwarm: vi.fn(async () => null),
    listSwarmPosts: vi.fn(async () => ({ posts: [], hasMore: false, headSeq: 0 })),
    listSwarmActivity: vi.fn(async () => []),
    steerSwarm: vi.fn(async () => {}),
  },
  backendFor: () => ({}),
  displayMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)),
}));

import { backendState } from "../../test/fixtures";
import { setSwarmStageView } from "../../lib/swarm-stage-view";
import { useStore } from "../../store";
import { SwarmStage } from "./SwarmStage";
import { SwarmStageHeader } from "./SwarmStageHeader";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
HTMLElement.prototype.scrollIntoView = vi.fn();

let root: Root | null = null;

beforeEach(() => {
  window.localStorage.clear();
  setSwarmStageView("board");
});

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

function makeDetail(pendingApprovalTabIds: string[] = []): SwarmDetail {
  const members = [
    {
      memberId: "m-coord",
      handle: "coordinator",
      group: null,
      role: "coordinator" as const,
      tabId: "tab-coord",
      sessionId: "s-coord",
      workspace: "shared" as const,
      worktreeBranch: null,
      worktreePath: null,
      model: "anthropic/claude-opus-5",
      thinkingLevel: null,
      state: "active" as const,
      pauseReason: null,
      resetsAtMs: null,
      briefPostSeq: 1,
      lastReadSeq: 2,
      deliveredSeq: 2,
      lastPostSeq: 1,
      wakeCount: 0,
      lastActivityMs: 2_000,
      retiredAtMs: null,
    },
    {
      memberId: "m-parser",
      handle: "parser",
      group: "fix",
      role: "worker" as const,
      tabId: "tab-parser",
      sessionId: "s-parser",
      workspace: "worktree" as const,
      worktreeBranch: "swarm/parser",
      worktreePath: "/tmp/wt-parser",
      model: "google/gemini-4-neon",
      thinkingLevel: "medium",
      state: "active" as const,
      pauseReason: null,
      resetsAtMs: null,
      briefPostSeq: 1,
      lastReadSeq: 2,
      deliveredSeq: 2,
      lastPostSeq: 2,
      wakeCount: 1,
      lastActivityMs: 3_000,
      retiredAtMs: null,
    },
    {
      memberId: "m-verifier",
      handle: "verifier",
      group: null,
      role: "verifier" as const,
      tabId: "tab-verifier",
      sessionId: "s-verifier",
      workspace: "shared" as const,
      worktreeBranch: null,
      worktreePath: null,
      model: "openai/gpt-6.2-sol",
      thinkingLevel: null,
      state: "waiting" as const,
      pauseReason: null,
      resetsAtMs: null,
      briefPostSeq: 1,
      lastReadSeq: 2,
      deliveredSeq: 2,
      lastPostSeq: 0,
      wakeCount: 0,
      lastActivityMs: 2_500,
      retiredAtMs: null,
    },
  ];
  const summary: SwarmSummary = {
    swarmId: "sw-1",
    title: "Auth Refactor",
    projectCwd: "/repo",
    coordinatorTabId: "tab-coord",
    status: "active",
    revision: 4,
    postCount: 2,
    activeCount: 2,
    waitingCount: 1,
    pausedCount: 0,
    retiredCount: 0,
    pendingApprovalTabIds,
    totalSpendUsd: 0.42,
    spendCapUsd: 5.0,
    createdAtMs: 1_000,
    closedAtMs: null,
  };
  return {
    meta: {
      schemaVersion: 1,
      swarmId: "sw-1",
      title: "Auth Refactor",
      projectCwd: "/repo",
      coordinatorTabId: "tab-coord",
      status: "active",
      pauseReason: null,
      revision: 4,
      postCount: 2,
      totalWakes: 1,
      totalSpendUsd: 0.42,
      spendCapUsd: 5.0,
      approvalMode: "write",
      lastQuiescencePostSeq: 0,
      members,
      deliveredWakeIds: [],
      createdAtMs: 1_000,
      closedAtMs: null,
    },
    summary,
  };
}

function makePosts(): SwarmPost[] {
  return [
    {
      seq: 1,
      postId: "p-1",
      fromMemberId: null,
      fromHandle: "user",
      to: ["coordinator"],
      resolvedMemberIds: ["m-coord"],
      kind: "brief",
      body: "Refactor auth module",
      createdAtMs: 1_500,
    },
    {
      seq: 2,
      postId: "p-2",
      fromMemberId: "m-parser",
      fromHandle: "parser",
      to: ["coordinator"],
      resolvedMemberIds: ["m-coord"],
      kind: "message",
      body: "Token parser updated",
      createdAtMs: 5_000,
    },
  ];
}

function makeActivity(): SwarmActivityEntry[] {
  return [
    {
      seq: 1,
      memberId: "m-coord",
      atMs: 1_000,
      state: "active",
      awaitingHuman: false,
      label: "Thinking",
    },
    {
      seq: 2,
      memberId: "m-parser",
      atMs: 2_000,
      state: "active",
      awaitingHuman: false,
      label: "Editing parser.ts",
    },
  ];
}

function seedStage(opts: {
  summaryPending?: string[];
  detailPending?: string[];
} = {}) {
  const detail = makeDetail(opts.detailPending ?? []);
  const summary: SwarmSummary = {
    ...detail.summary,
    pendingApprovalTabIds: opts.summaryPending ?? opts.detailPending ?? [],
  };
  const posts = makePosts();
  const activity = makeActivity();
  const openSession = vi.fn(async () => {});
  const steerSwarm = vi.fn(async () => true);
  const loadSwarm = vi.fn(async () => {});
  const fillSwarmPosts = vi.fn(async () => {});
  const loadMoreSwarmPosts = vi.fn(async () => {});
  const focusRailPane = vi.fn();
  const onShowTranscript = vi.fn();

  useStore.setState({
    state: backendState({
      swarmEnabled: true,
      swarms: [summary],
      projects: [
        {
          project: {
            path: "/repo",
            name: "Repo",
            addedAt: "2026-12-01T00:00:00Z",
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
          sessions: detail.meta.members.map((m) => ({
            tabId: m.tabId,
            sessionId: m.sessionId,
            lineageDir: "lin",
            projectCwd: "/repo",
            launchedAt: "2026-12-01T00:00:00Z",
            mode: "rpc-ui" as const,
            worktree: null,
            planImplementationSource: null,
            experiment: null,
            fleet: null,
            agentMode: "build" as const,
            compactionMethod: null,
            approvalMode: null,
            serviceTier: null,
            model: m.model,
            thinkingLevel: m.thinkingLevel,
            advisor: false,
            advisorModel: null,
            subagentModels: null,
            proposedPlans: [],
            autoTitled: false,
            snoozed: false,
            snoozedUntilMs: null,
            reminderAtMs: null,
            pinnedAtMs: null,
            settledAtMs: null,
            heldPrompt: null,
            scheduledPrompt: null,
            routine: null,
            swarm: {
              swarmId: "sw-1",
              role: m.role,
              handle: m.handle,
              group: m.group,
              coordinatorTabId: "tab-coord",
            },
            pullRequests: [],
            autoSettleOnMerge: null,
            capabilityOverrides: null,
            private: false,
            chat: false,
            askSource: null,
            cachedTitle: m.handle,
            cachedModified: null,
            title: m.handle,
            status: "complete" as const,
            live: "live" as const,
            pendingPlan: null,
            planSettle: null,
            streamStalled: false,
          })),
        },
      ],
    }),
    swarmsById: {
      "sw-1": {
        detail,
        posts,
        hasMore: false,
        headSeq: posts.length,
        activity,
        activityLoadedSeq: activity.length,
        loading: false,
        error: null,
        lastRevision: detail.meta.revision,
      },
    },
    openSession,
    steerSwarm,
    loadSwarm,
    fillSwarmPosts,
    loadMoreSwarmPosts,
    focusRailPane,
  });

  const container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root!.render(
      <div className="flex h-[600px] flex-col">
        <SwarmStageHeader
          tabId="tab-coord"
          surface="stage"
          stageActive
          onSurfaceChange={vi.fn()}
        />
        <SwarmStage tabId="tab-coord" active onShowTranscript={onShowTranscript} />
      </div>,
    );
  });

  return {
    container,
    summary,
    openSession,
    steerSwarm,
    fillSwarmPosts,
    focusRailPane,
    onShowTranscript,
  };
}

describe("SwarmStage", () => {
  it("files pending-approval member under Needs you and reacts to broadcast summary pending edges", () => {
    const { container, summary } = seedStage({ summaryPending: [], detailPending: [] });

    // No needs-you card initially
    expect(container.textContent).not.toContain("is waiting on you");

    // Broadcast summary updates with pending worker approval after detail has already loaded
    act(() => {
      const cur = useStore.getState().state!;
      useStore.setState({
        state: {
          ...cur,
          swarms: [{ ...summary, pendingApprovalTabIds: ["tab-parser"] }],
        },
      });
    });

    const needsYouSection = container.querySelector('section[aria-label="Needs you"]');
    expect(needsYouSection).not.toBeNull();
    expect(needsYouSection!.textContent).toContain("@parser");
    expect(container.textContent).toContain("@parser is waiting on you");
    expect(container.textContent).toContain("Open @parser");

    // Clearing removes the card
    act(() => {
      const cur = useStore.getState().state!;
      useStore.setState({
        state: {
          ...cur,
          swarms: [{ ...summary, pendingApprovalTabIds: [] }],
        },
      });
    });
    expect(container.textContent).not.toContain("is waiting on you");
  });

  it("shows no needs-you card for the coordinator's own pending approval", () => {
    const { container } = seedStage({ summaryPending: ["tab-coord"] });
    expect(container.textContent).not.toContain("is waiting on you");
    expect(container.textContent).toContain("One needs you.");
  });

  it("switches to Lanes, persists choice, renders You + member rows, and selects post on marker click", () => {
    const { container, fillSwarmPosts } = seedStage();

    const lanesTab = [...container.querySelectorAll('button[role="tab"]')].find(
      (b) => b.textContent === "Lanes",
    ) as HTMLButtonElement;
    expect(lanesTab).toBeDefined();

    act(() => {
      lanesTab.click();
    });

    expect(window.localStorage.getItem("omp-ui:swarm-stage-view")).toBe("lanes");
    expect(fillSwarmPosts).toHaveBeenCalledWith("tab-coord", "sw-1");
    expect(container.querySelector('[data-swarm-lane-row="you"]')).not.toBeNull();
    expect(container.querySelector('[data-swarm-lane-row="coordinator"]')).not.toBeNull();
    expect(container.querySelector('[data-swarm-lane-row="parser"]')).not.toBeNull();
    expect(container.querySelector('[data-swarm-lane-row="verifier"]')).not.toBeNull();

    // Latest post (#2) is shown initially; click post #1 marker
    expect(container.textContent).toContain("Post 2 of 2");
    const marker1 = container.querySelector(
      'button[aria-label="Post 1 from user"]',
    ) as HTMLButtonElement;
    expect(marker1).not.toBeNull();
    act(() => {
      marker1.click();
    });
    expect(container.textContent).toContain("Post 1 of 2");
    expect(container.textContent).toContain("Refactor auth module");
  });

  it("submits steer to group:fix from initially empty steer bar", async () => {
    const { container, steerSwarm } = seedStage();

    const select = container.querySelector('select[aria-label="Recipient"]') as HTMLSelectElement;
    const input = container.querySelector('input[aria-label="Steer message"]') as HTMLInputElement;
    const form = input.closest("form")!;

    expect(input.disabled).toBe(false);
    expect(select.value).toBe("coordinator");

    act(() => {
      const setSelect = Object.getOwnPropertyDescriptor(
        HTMLSelectElement.prototype,
        "value",
      )!.set!;
      setSelect.call(select, "group:fix");
      select.dispatchEvent(new Event("change", { bubbles: true }));

      const setInput = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!;
      setInput.call(input, "Keep the error shape");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });

    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    expect(steerSwarm).toHaveBeenCalledWith("tab-coord", "group:fix", "Keep the error shape");
  });

  it("member drawer sets steer recipient on Message, calls onShowTranscript for coordinator, and ignores Escape", () => {
    const { container, onShowTranscript } = seedStage();

    // Open parser drawer
    const parserCard = container.querySelector(
      '[data-swarm-roster-member="parser"]',
    ) as HTMLButtonElement;
    act(() => {
      parserCard.click();
    });
    expect(container.querySelector('aside[aria-label="Member details for @parser"]')).not.toBeNull();

    // Pressing Escape does not close the drawer
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(container.querySelector('aside[aria-label="Member details for @parser"]')).not.toBeNull();

    // Click Message -> sets recipient to parser and closes drawer
    const messageBtn = [...container.querySelectorAll("aside button")].find(
      (b) => b.textContent === "Message",
    ) as HTMLButtonElement;
    act(() => {
      messageBtn.click();
    });
    expect(container.querySelector("aside")).toBeNull();
    const select = container.querySelector('select[aria-label="Recipient"]') as HTMLSelectElement;
    expect(select.value).toBe("parser");

    // Open coordinator drawer and click Open transcript -> calls onShowTranscript
    const coordCard = container.querySelector(
      '[data-swarm-roster-member="coordinator"]',
    ) as HTMLButtonElement;
    act(() => {
      coordCard.click();
    });
    const openTranscriptBtn = [...container.querySelectorAll("aside button")].find(
      (b) => b.textContent === "Open transcript",
    ) as HTMLButtonElement;
    act(() => {
      openTranscriptBtn.click();
    });
    expect(onShowTranscript).toHaveBeenCalledTimes(1);
  });
});
