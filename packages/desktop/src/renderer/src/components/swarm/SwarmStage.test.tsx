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
    unlandedWorktreeCount: 0,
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
    unlandedWorktreeCount: 0,
  };
  const posts = makePosts();
  const activity = makeActivity();
  const openSession = vi.fn(async () => {});
  const steerSwarm = vi.fn(async () => true);
  const loadSwarm = vi.fn(async () => {});
  const fillSwarmPosts = vi.fn(async () => {});
  const loadMoreSwarmPosts = vi.fn(async () => {});
  const openSessionCard = vi.fn();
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
    openSessionCard,
  });

  const onSurfaceChange = vi.fn();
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
          onSurfaceChange={onSurfaceChange}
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
    openSessionCard,
    onShowTranscript,
    onSurfaceChange,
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

    // Pressing Escape closes the drawer
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(container.querySelector('aside[aria-label="Member details for @parser"]')).toBeNull();

    // Re-open drawer, click Message -> sets recipient to parser and closes drawer
    act(() => {
      parserCard.click();
    });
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

  it("switches to Constellation, persists choice, defaults to Latest bubbles, opens member drawer, locks channel, and filters ticker milestones", () => {
    const { container, fillSwarmPosts } = seedStage();

    // Add a non-milestone worker->verifier post so All vs Milestones differs
    act(() => {
      const cur = useStore.getState();
      const entry = cur.swarmsById["sw-1"]!;
      const extraPost: SwarmPost = {
        seq: 3,
        postId: "p-3",
        fromMemberId: "m-parser",
        fromHandle: "parser",
        to: ["verifier"],
        resolvedMemberIds: ["m-verifier"],
        kind: "message",
        body: "Ready for smoke verification",
        createdAtMs: 8_000,
      };
      useStore.setState({
        swarmsById: {
          ...cur.swarmsById,
          "sw-1": {
            ...entry,
            headSeq: 3,
            posts: [...entry.posts, extraPost],
          },
        },
      });
    });

    const constellationTab = [...container.querySelectorAll('button[role="tab"]')].find(
      (b) => b.textContent === "Constellation",
    ) as HTMLButtonElement;
    expect(constellationTab).toBeDefined();

    act(() => {
      constellationTab.click();
    });

    expect(window.localStorage.getItem("omp-ui:swarm-stage-view")).toBe("constellation");
    expect(fillSwarmPosts).toHaveBeenCalledWith("tab-coord", "sw-1");
    expect(container.querySelector("[data-swarm-constellation]")).not.toBeNull();
    expect(container.querySelector('[data-constellation-node="you"]')).not.toBeNull();
    expect(container.querySelector('[data-constellation-handle="coordinator"]')).not.toBeNull();
    expect(container.querySelector('[data-constellation-handle="parser"]')).not.toBeNull();
    expect(container.querySelector('[data-constellation-handle="verifier"]')).not.toBeNull();

    // Default bubble density is Latest -> 1 bubble rendered
    const bubbleGroup = container.querySelector('[aria-label="Speech bubbles"]')!;
    const latestBtn = [...bubbleGroup.querySelectorAll("button")].find(
      (b) => b.textContent?.toLowerCase() === "latest",
    ) as HTMLButtonElement;
    const recentBtn = [...bubbleGroup.querySelectorAll("button")].find(
      (b) => b.textContent?.toLowerCase() === "recent",
    ) as HTMLButtonElement;
    const hoverBtn = [...bubbleGroup.querySelectorAll("button")].find(
      (b) => b.textContent?.toLowerCase() === "hover",
    ) as HTMLButtonElement;

    expect(latestBtn.getAttribute("aria-pressed")).toBe("true");
    expect(container.querySelectorAll("[data-constellation-bubble]")).toHaveLength(1);

    // Switch to Recent -> 2 distinct speakers (parser and user)
    act(() => {
      recentBtn.click();
    });
    expect(recentBtn.getAttribute("aria-pressed")).toBe("true");
    expect(container.querySelectorAll("[data-constellation-bubble]")).toHaveLength(2);

    // Switch to Hover -> 0 bubbles while idle
    act(() => {
      hoverBtn.click();
    });
    expect(container.querySelectorAll("[data-constellation-bubble]")).toHaveLength(0);

    // Ticker All vs Milestones filtering
    expect(container.querySelectorAll("[data-constellation-ticker-post]")).toHaveLength(3);
    const tickerFilterGroup = container.querySelector('[aria-label="Ticker filter"]')!;
    const milestonesBtn = [...tickerFilterGroup.querySelectorAll("button")].find(
      (b) => b.textContent?.toLowerCase() === "milestones",
    ) as HTMLButtonElement;
    const allBtn = [...tickerFilterGroup.querySelectorAll("button")].find(
      (b) => b.textContent?.toLowerCase() === "all",
    ) as HTMLButtonElement;

    act(() => {
      milestonesBtn.click();
    });
    // Posts #1 (to coordinator) and #2 (to coordinator) are milestones; #3 (parser->verifier) is not
    expect(container.querySelectorAll("[data-constellation-ticker-post]")).toHaveLength(2);
    expect(container.querySelector('[data-constellation-ticker-post="3"]')).toBeNull();

    act(() => {
      allBtn.click();
    });
    expect(container.querySelectorAll("[data-constellation-ticker-post]")).toHaveLength(3);

    // Click member node -> opens SwarmMemberDrawer
    const parserNode = container.querySelector(
      '[data-constellation-handle="parser"]',
    ) as SVGGElement;
    act(() => {
      parserNode.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(container.querySelector('aside[aria-label="Member details for @parser"]')).not.toBeNull();

    // Click parser<->verifier edge -> locks channel and filters ticker to post #3
    const pvEdge = container.querySelector(
      '[data-constellation-edge="m-parser::m-verifier"]',
    ) as SVGGElement;
    expect(pvEdge).not.toBeNull();
    act(() => {
      pvEdge.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(container.querySelector("[data-constellation-channel-pill]")).not.toBeNull();
    expect(container.querySelectorAll("[data-constellation-ticker-post]")).toHaveLength(1);
    expect(container.querySelector('[data-constellation-ticker-post="3"]')).not.toBeNull();

    // First Escape closes SwarmMemberDrawer before clearing channel lock
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(container.querySelector('aside[aria-label="Member details for @parser"]')).toBeNull();
    expect(container.querySelector("[data-constellation-channel-pill]")).not.toBeNull();

    // Second Escape clears channel lock
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(container.querySelector("[data-constellation-channel-pill]")).toBeNull();
    expect(container.querySelectorAll("[data-constellation-ticker-post]")).toHaveLength(3);
  });

  it("renders zero-post Constellation cleanly with no You node and empty ticker state", () => {
    setSwarmStageView("constellation");
    const { container } = seedStage();

    act(() => {
      const cur = useStore.getState();
      const entry = cur.swarmsById["sw-1"]!;
      useStore.setState({
        swarmsById: {
          ...cur.swarmsById,
          "sw-1": { ...entry, headSeq: 0, posts: [] },
        },
      });
    });

    expect(container.querySelector('[data-constellation-node="you"]')).toBeNull();
    expect(container.querySelector('[data-constellation-handle="coordinator"]')).not.toBeNull();
    expect(container.textContent).toContain("No board posts");
  });

  it("double-clicking a pinned Constellation node snaps it back without opening SwarmMemberDrawer", () => {
    vi.useFakeTimers();
    try {
      setSwarmStageView("constellation");
      const { container } = seedStage();
      const parserNode = container.querySelector(
        '[data-constellation-handle="parser"]',
      ) as SVGGElement;
      const initialTransform = parserNode.getAttribute("transform");

      // Drag > 4px to pin the node
      act(() => {
        parserNode.dispatchEvent(
          new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 100, clientY: 100 }),
        );
        parserNode.dispatchEvent(
          new MouseEvent("pointermove", { bubbles: true, button: 0, clientX: 160, clientY: 140 }),
        );
        parserNode.dispatchEvent(
          new MouseEvent("pointerup", { bubbles: true, button: 0, clientX: 160, clientY: 140 }),
        );
      });
      act(() => {
        vi.advanceTimersByTime(10);
      });

      expect(parserNode.getAttribute("transform")).not.toBe(initialTransform);
      expect(
        [...container.querySelectorAll("button")].some((b) => b.textContent === "Reset layout"),
      ).toBe(true);

      // Pure double-click sequence: click(detail=1), click(detail=2), dblclick
      act(() => {
        parserNode.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
        parserNode.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 }));
        parserNode.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, detail: 2 }));
      });
      act(() => {
        vi.advanceTimersByTime(300);
      });

      expect(parserNode.getAttribute("transform")).toBe(initialTransform);
      expect(container.querySelector('aside[aria-label="Member details for @parser"]')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("renders error state with Retry button when swarm detail fails to load", async () => {
    const { container } = seedStage();
    const loadSwarm = vi.fn().mockResolvedValue(undefined);
    act(() => {
      const cur = useStore.getState();
      const entry = cur.swarmsById["sw-1"]!;
      useStore.setState({
        loadSwarm,
        swarmsById: {
          "sw-1": {
            ...entry,
            detail: null,
            posts: [],
            activity: [],
            hasMore: false,
            loading: false,
            error: "RPC timeout",
          },
        },
      });
    });
    expect(container.textContent).toContain("Could not load swarm");
    expect(container.textContent).toContain("RPC timeout");
    const retryBtn = [...container.querySelectorAll("button")].find((b) => b.textContent === "Retry")!;
    await act(async () => retryBtn.click());
    expect(loadSwarm).toHaveBeenCalledWith("tab-coord");
  });

  it("opens full-post inspector in Constellation on ticker click and closes on Escape", () => {
    const { container } = seedStage();
    act(() => setSwarmStageView("constellation"));

    const tickerItem = container.querySelector<HTMLButtonElement>("[data-constellation-ticker-post]")!;
    act(() => tickerItem.click());
    const inspector = container.querySelector("[data-constellation-post-inspector]");
    expect(inspector).not.toBeNull();

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(container.querySelector("[data-constellation-post-inspector]")).toBeNull();
  });

  it("offsets coincident same-lane post diamonds and omits Collapse button in Lanes detail pane", () => {
    const { container } = seedStage();
    act(() => setSwarmStageView("lanes"));
    // Add a second post by @parser at the exact same timestamp as post #3
    act(() => {
      const cur = useStore.getState();
      const entry = cur.swarmsById["sw-1"]!;
      const p3 = entry.posts[entry.posts.length - 1]!;
      const p4 = {
        ...p3,
        seq: p3.seq + 1,
        kind: "brief" as const,
        body: "line1\nline2\nline3\nline4\nline5\nline6\nline7\nline8\nline9\nline10",
      };
      useStore.setState({
        swarmsById: {
          ...cur.swarmsById,
          "sw-1": { ...entry, posts: [...entry.posts, p4] },
        },
      });
    });

    const diamonds = [...container.querySelectorAll<HTMLButtonElement>('button[aria-label^="Post "]')];
    expect(diamonds.length).toBeGreaterThanOrEqual(2);
    const lastTwo = diamonds.slice(-2);
    expect(lastTwo[0]!.style.top).not.toBe(lastTwo[1]!.style.top);
    // Selected brief in Lanes detail pane has no dead Collapse brief button
    expect(container.textContent).not.toContain("Collapse brief");
  });

  it("renders SwarmStageHeader pause banner and closed New swarm button", () => {
    const { container, onSurfaceChange } = seedStage();
    const queueComposerText = vi.fn<(tabId: string, text: string) => void>();
    act(() => {
      const cur = useStore.getState();
      const entry = cur.swarmsById["sw-1"]!;
      useStore.setState({
        queueComposerText,
        swarmsById: {
          ...cur.swarmsById,
          "sw-1": {
            ...entry,
            detail: {
              ...entry.detail!,
              meta: { ...entry.detail!.meta, status: "paused", pauseReason: "Manual pause" },
              summary: { ...entry.detail!.summary, status: "paused" },
            },
          },
        },
        state: {
          ...cur.state!,
          swarms: cur.state!.swarms.map((sw) =>
            sw.swarmId === "sw-1" ? { ...sw, status: "paused" } : sw,
          ),
        },
      });
    });
    expect(container.textContent).toContain("Manual pause");

    // Closed swarm shows New swarm button -> switches to transcript and seeds /swarm 
    act(() => {
      const cur = useStore.getState();
      const entry = cur.swarmsById["sw-1"]!;
      useStore.setState({
        swarmsById: {
          ...cur.swarmsById,
          "sw-1": {
            ...entry,
            detail: {
              ...entry.detail!,
              meta: { ...entry.detail!.meta, status: "closed", pauseReason: null },
              summary: { ...entry.detail!.summary, status: "closed" },
            },
          },
        },
        state: {
          ...cur.state!,
          swarms: cur.state!.swarms.map((sw) =>
            sw.swarmId === "sw-1" ? { ...sw, status: "closed" } : sw,
          ),
        },
      });
    });
    const newSwarmBtn = [...container.querySelectorAll("button")].find(
      (b) => b.textContent === "New swarm",
    )!;
    expect(newSwarmBtn).toBeDefined();
    act(() => newSwarmBtn.click());
    expect(onSurfaceChange).toHaveBeenCalledWith("transcript");
    expect(queueComposerText).toHaveBeenCalledWith("tab-coord", "/swarm ");
  });
});

describe("SwarmStage reopen on follow-up", () => {
  function closeSwarm(closeReason: "completed" | "stopped" | "deleted") {
    act(() => {
      const cur = useStore.getState();
      const entry = cur.swarmsById["sw-1"]!;
      useStore.setState({
        swarmsById: {
          ...cur.swarmsById,
          "sw-1": {
            ...entry,
            detail: {
              ...entry.detail!,
              meta: { ...entry.detail!.meta, status: "closed", closedAtMs: 9_000, closeReason },
              summary: { ...entry.detail!.summary, status: "closed", closeReason },
            },
          },
        },
        state: {
          ...cur.state!,
          swarms: cur.state!.swarms.map((sw) =>
            sw.swarmId === "sw-1" ? { ...sw, status: "closed", closeReason } : sw,
          ),
        },
      });
    });
  }

  function renderClosed(opts: {
    stageActive: boolean;
    onContinueSwarm?: () => void;
    focusSteerSignal?: number;
  }) {
    act(() => {
      root!.render(
        <div className="flex h-[600px] flex-col">
          <SwarmStageHeader
            tabId="tab-coord"
            surface="stage"
            stageActive={opts.stageActive}
            onSurfaceChange={vi.fn()}
            onContinueSwarm={opts.onContinueSwarm}
          />
          <SwarmStage
            tabId="tab-coord"
            active
            onShowTranscript={vi.fn()}
            focusSteerSignal={opts.focusSteerSignal}
          />
        </div>,
      );
    });
  }

  it.each(["completed", "stopped"] as const)(
    "renders the reopen steer bar on a closed %s swarm and posts to @coordinator",
    async (closeReason) => {
      const { container, steerSwarm } = seedStage();
      closeSwarm(closeReason);

      const select = container.querySelector('select[aria-label="Recipient"]') as HTMLSelectElement;
      const input = container.querySelector('input[aria-label="Steer message"]') as HTMLInputElement;
      expect(select.disabled).toBe(true);
      expect([...select.options].map((o) => o.value)).toEqual(["coordinator"]);
      expect(select.options[0]!.textContent).toBe("@coordinator");
      expect(input.placeholder).toBe("Send follow-up to @coordinator to continue this swarm.");
      const submit = input.closest("form")!.querySelector('button[type="submit"]')!;
      expect(submit.textContent).toBe("Continue");

      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          input,
          "Also add tests",
        );
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => {
        input.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
      expect(steerSwarm).toHaveBeenCalledWith("tab-coord", "coordinator", "Also add tests");
      expect(input.value).toBe("");
    },
  );

  it("keeps the draft when the reopen post is refused", async () => {
    const { container, steerSwarm } = seedStage();
    closeSwarm("completed");
    steerSwarm.mockResolvedValueOnce(false);

    const input = container.querySelector('input[aria-label="Steer message"]') as HTMLInputElement;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Retry me");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      input.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(input.value).toBe("Retry me");
  });

  it("hides the steer bar and Continue swarm on a deleted swarm", () => {
    const { container } = seedStage();
    closeSwarm("deleted");
    renderClosed({ stageActive: false, onContinueSwarm: vi.fn() });

    expect(container.querySelector('input[aria-label="Steer message"]')).toBeNull();
    const labels = [...container.querySelectorAll("button")].map((b) => b.textContent);
    expect(labels).not.toContain("Continue swarm");
    expect(labels).toContain("New swarm");
  });

  it("shows Continue swarm only when closed, reopenable and the Stage is not active", () => {
    const { container } = seedStage();
    closeSwarm("completed");
    const onContinueSwarm = vi.fn();
    const labels = () => [...container.querySelectorAll("button")].map((b) => b.textContent);

    renderClosed({ stageActive: true, onContinueSwarm });
    expect(labels()).not.toContain("Continue swarm");

    renderClosed({ stageActive: false, onContinueSwarm });
    const btn = [...container.querySelectorAll("button")].find(
      (b) => b.textContent === "Continue swarm",
    )!;
    expect(btn).toBeDefined();
    expect(labels()).toContain("New swarm");
    act(() => btn.click());
    expect(onContinueSwarm).toHaveBeenCalledTimes(1);
  });

  it("focuses the steer input and selects coordinator when focusSteerSignal bumps", () => {
    const { container } = seedStage();
    closeSwarm("stopped");
    renderClosed({ stageActive: true, focusSteerSignal: 0 });
    const input = container.querySelector('input[aria-label="Steer message"]') as HTMLInputElement;
    expect(document.activeElement).not.toBe(input);

    renderClosed({ stageActive: true, focusSteerSignal: 1 });
    expect(document.activeElement).toBe(input);
    const select = container.querySelector('select[aria-label="Recipient"]') as HTMLSelectElement;
    expect(select.value).toBe("coordinator");

    // Unrelated re-render with the same signal does not steal focus back.
    input.blur();
    renderClosed({ stageActive: true, focusSteerSignal: 1 });
    expect(document.activeElement).not.toBe(input);
  });

  it("defers focus until the swarm detail hydrates, then reports the signal handled once", () => {
    const { container } = seedStage();
    closeSwarm("completed");
    const hydrated = useStore.getState().swarmsById["sw-1"]!;
    act(() => useStore.setState({ swarmsById: { "sw-1": { ...hydrated, detail: null } } }));
    const onFocusSteerHandled = vi.fn();
    act(() => {
      root!.render(
        <SwarmStage
          tabId="tab-coord"
          active
          onShowTranscript={vi.fn()}
          focusSteerSignal={1}
          onFocusSteerHandled={onFocusSteerHandled}
        />,
      );
    });
    expect(container.querySelector('input[aria-label="Steer message"]')).toBeNull();
    expect(onFocusSteerHandled).not.toHaveBeenCalled();

    act(() => useStore.setState({ swarmsById: { "sw-1": hydrated } }));
    const input = container.querySelector('input[aria-label="Steer message"]') as HTMLInputElement;
    expect(document.activeElement).toBe(input);
    expect(onFocusSteerHandled).toHaveBeenCalledTimes(1);
  });
});
