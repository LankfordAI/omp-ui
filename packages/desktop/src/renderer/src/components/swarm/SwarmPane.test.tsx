// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SwarmDetail, SwarmPost } from "@omp-ui/core/types";
vi.mock("../../backend", () => ({
  backend: {
    setWindowChrome: vi.fn(async () => {}),
  },
  backendFor: () => ({}),
  displayMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)),
}));
import { backendState } from "../../test/fixtures";
import { useStore } from "../../store";
import { SwarmPane } from "./SwarmPane";
import { SwarmTether } from "./SwarmTether";
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
HTMLElement.prototype.scrollIntoView = vi.fn();

let root: Root | null = null;
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

function makeDetail(): SwarmDetail {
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
      model: "anthropic/claude-opus-5.5",
      thinkingLevel: null,
      state: "waiting" as const,
      pauseReason: null,
      resetsAtMs: null,
      briefPostSeq: 1,
      lastReadSeq: 1,
      deliveredSeq: 1,
      lastPostSeq: 1,
      wakeCount: 0,
      lastActivityMs: 1_000,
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
      briefPostSeq: 2,
      lastReadSeq: 2,
      deliveredSeq: 2,
      lastPostSeq: 3,
      wakeCount: 1,
      lastActivityMs: 2_000,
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
      briefPostSeq: 2,
      lastReadSeq: 2,
      deliveredSeq: 2,
      lastPostSeq: 0,
      wakeCount: 0,
      lastActivityMs: 2_000,
      retiredAtMs: null,
    },
    {
      memberId: "m-docs",
      handle: "docs",
      group: null,
      role: "worker" as const,
      tabId: "tab-docs",
      sessionId: "s-docs",
      workspace: "worktree" as const,
      worktreeBranch: "swarm/docs",
      worktreePath: "/tmp/wt-docs",
      model: null,
      thinkingLevel: null,
      state: "retired" as const,
      pauseReason: null,
      resetsAtMs: null,
      briefPostSeq: 2,
      lastReadSeq: 2,
      deliveredSeq: 2,
      lastPostSeq: 0,
      wakeCount: 0,
      lastActivityMs: 1_500,
      retiredAtMs: 2_500,
    },
  ];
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
      postCount: 3,
      totalWakes: 1,
      totalSpendUsd: 0.42,
      spendCapUsd: 5.0,
      approvalMode: null,
      lastQuiescencePostSeq: 0,
      members,
      deliveredWakeIds: [],
      createdAtMs: 1_000,
      closedAtMs: null,
    },
    summary: {
      swarmId: "sw-1",
      title: "Auth Refactor",
      projectCwd: "/repo",
      coordinatorTabId: "tab-coord",
      status: "active",
      revision: 4,
      postCount: 3,
      activeCount: 1,
      waitingCount: 2,
      pausedCount: 0,
      retiredCount: 1,
      pendingApprovalTabIds: ["tab-parser"],
      unlandedWorktreeCount: 0,
      totalSpendUsd: 0.42,
      spendCapUsd: 5.0,
      createdAtMs: 1_000,
      closedAtMs: null,
    },
  };
}

const POSTS: SwarmPost[] = [
  {
    seq: 1,
    postId: "p1",
    fromMemberId: null,
    fromHandle: "user",
    to: ["coordinator"],
    resolvedMemberIds: ["m-coord"],
    kind: "brief",
    body: "Refactor auth validation",
    createdAtMs: 1_000,
  },
  {
    seq: 2,
    postId: "p2",
    fromMemberId: "m-coord",
    fromHandle: "coordinator",
    to: ["parser"],
    resolvedMemberIds: ["m-parser"],
    kind: "brief",
    body: "Update src/parser.ts",
    createdAtMs: 2_000,
  },
  {
    seq: 3,
    postId: "p3",
    fromMemberId: "m-parser",
    fromHandle: "parser",
    to: ["verifier"],
    resolvedMemberIds: ["m-verifier"],
    kind: "message",
    body: "Committed parser tests",
    createdAtMs: 3_000,
  },
];

function seedSwarmStore(
  viewedTabId: string,
  overrides: {
    detail?: SwarmDetail;
    posts?: SwarmPost[];
    swapResult?: SwarmDetail["meta"]["members"][number] | null;
    sendResult?: boolean;
  } = {},
) {
  const detail = overrides.detail ?? makeDetail();
  const posts = overrides.posts ?? POSTS;
  const openSession = vi.fn(async () => {});
  const setSwarmMemberModel = vi.fn(async () =>
    overrides.swapResult !== undefined ? overrides.swapResult : detail.meta.members[2]!,
  );
  const removeSwarmMember = vi.fn(async () => detail.meta.members[2]!);
  const messageSwarmMember = vi.fn(async () => overrides.sendResult ?? true);
  const loadSwarm = vi.fn(async () => {});
  const stopSwarm = vi.fn(async () => null);
  const resumeSwarm = vi.fn(async () => null);
  const readChatModels = vi.fn(async () => ({
    discovered: true,
    error: null,
    models: [
      { provider: "anthropic", id: "claude-opus-5.5", name: "Claude Opus 5.5" },
      { provider: "openai", id: "gpt-6.2-sol", name: "GPT 6.2 Sol" },
      { provider: "google", id: "gemini-4-neon", name: "Gemini 4 Neon" },
    ],
  }));
  useStore.setState({
    state: backendState({
      swarmEnabled: true,
      swarms: [detail.summary],
      modelFavorites: ["openai/gpt-6.2-sol", "google/gemini-4-neon"],
      projects: [
        {
          project: {
            path: "/repo",
            name: "repo",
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
            workspacePolicy: null,
            lastFinishOutcome: null,
            worktreeSetup: null,
            addedAt: "2026-12-01T10:00:00.000Z",
          },
          sessions: detail.meta.members.map((m) => ({
            tabId: m.tabId,
            sessionId: m.sessionId,
            lineageDir: `lin-${m.handle}`,
            projectCwd: "/repo",
            worktree: m.worktreePath
              ? { path: m.worktreePath, branch: m.worktreeBranch!, base: "main" }
              : null,
            planImplementationSource: null,
            experiment: null,
            fleet: null,
            launchedAt: "2026-12-01T10:00:00.000Z",
            mode: "rpc-ui" as const,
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
        activity: [],
        activityLoadedSeq: 0,
        loading: false,
        error: null,
        lastRevision: detail.meta.revision,
      },
    },
    openSession,
    setSwarmMemberModel,
    removeSwarmMember,
    messageSwarmMember,
    loadSwarm,
    stopSwarm,
    resumeSwarm,
    readChatModels,
  });

  const container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  const onJump = vi.fn();
  act(() => {
    root!.render(<SwarmPane tabId={viewedTabId} onJump={onJump} />);
  });
  return {
    container,
    openSession,
    setSwarmMemberModel,
    removeSwarmMember,
    messageSwarmMember,
    loadSwarm,
    stopSwarm,
    resumeSwarm,
    readChatModels,
    onJump,
  };
}

describe("SwarmPane", () => {
  it("renders Board unread divider at viewed member's lastReadSeq, supports filters and Follow toggle", () => {
    // Viewing @verifier whose lastReadSeq === 2 -> post #3 sits below "New for @verifier"
    const { container } = seedSwarmStore("tab-verifier");
    expect(container.textContent).toContain("Auth Refactor");
    expect(container.textContent).toContain("$0.42 / $5.00");
    expect(container.querySelector('[aria-label="New for @verifier"]')).not.toBeNull();

    // Filter by sender "parser" -> shows only post #3
    const fromSelect = container.querySelector<HTMLSelectElement>('select[aria-label="Filter by sender"]')!;
    act(() => {
      fromSelect.value = "parser";
      fromSelect.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(container.querySelectorAll("article")).toHaveLength(1);
    expect(container.textContent).toContain("Committed parser tests");

    // Toggle Follow button
    const followBtn = [...container.querySelectorAll("button")].find((b) => b.textContent === "Follow")!;
    expect(followBtn.getAttribute("aria-pressed")).toBe("true");
    act(() => followBtn.click());
    expect(followBtn.getAttribute("aria-pressed")).toBe("false");
  });

  it("switches to Members tab, groups members, swaps model inline, and jumps to pending approval + invokes onJump", async () => {
    const { container, openSession, setSwarmMemberModel, onJump } = seedSwarmStore("tab-coord");

    // Click approvals jump pill in header
    const approvalBtn = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("1 approval"),
    )!;
    act(() => approvalBtn.click());
    expect(openSession).toHaveBeenCalledWith("tab-parser");
    expect(onJump).toHaveBeenCalledTimes(1);

    // Switch to Members tab
    const membersTab = [...container.querySelectorAll('[role="tab"]')].find((b) =>
      b.textContent?.startsWith("Members"),
    ) as HTMLButtonElement;
    act(() => membersTab.click());

    expect(container.textContent).toContain("Coordinator");
    expect(container.textContent).toContain("Active (1)");
    expect(container.textContent).toContain("Standing by (1)");
    expect(container.textContent).toContain("Retired (1)");

    // Expand retired section
    const retiredToggle = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Retired (1)"),
    )!;
    act(() => retiredToggle.click());
    expect(container.querySelector('[data-swarm-member-handle="docs"]')).not.toBeNull();

    // Busy member (@parser) has Swap and Retire disabled with tooltip
    const parserRow = container.querySelector('[data-swarm-member-handle="parser"]')!;
    const parserSwap = [...parserRow.querySelectorAll("button")].find((b) => b.textContent === "Swap") as HTMLButtonElement;
    const parserRetire = [...parserRow.querySelectorAll("button")].find((b) => b.textContent === "Retire") as HTMLButtonElement;
    expect(parserSwap.disabled).toBe(true);
    expect(parserSwap.title).toContain("Wait until idle");
    expect(parserRetire.disabled).toBe(true);

    // Open inline model swap for idle @verifier, pick via ModelPalette, and apply
    const verifierRow = container.querySelector('[data-swarm-member-handle="verifier"]')!;
    const swapBtn = [...verifierRow.querySelectorAll("button")].find((b) => b.textContent === "Swap")!;
    await act(async () => {
      swapBtn.click();
      await Promise.resolve();
    });

    const chooseBtn = verifierRow.querySelector<HTMLButtonElement>(
      'button[aria-label="Choose model for @verifier"]',
    )!;
    act(() => chooseBtn.click());
    const anthropicTab = [...document.body.querySelectorAll('button[role="tab"]')].find((b) =>
      b.textContent?.toLowerCase().includes("anthropic"),
    ) as HTMLButtonElement | undefined;
    expect(anthropicTab).toBeDefined();
    act(() => anthropicTab!.click());
    const opusOption = [...document.body.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Claude Opus 5.5"),
    )!;
    expect(opusOption).toBeDefined();
    act(() => opusOption.click());
    const applyBtn = [...verifierRow.querySelectorAll("button")].find((b) => b.textContent === "Apply")!;
    await act(async () => {
      applyBtn.click();
    });
    expect(setSwarmMemberModel).toHaveBeenCalledWith(
      "tab-coord",
      "m-verifier",
      "anthropic/claude-opus-5.5",
      null,
    );
    // Succeeded -> inline editor closed
    expect(verifierRow.querySelector('button[aria-label="Choose model for @verifier"]')).toBeNull();
  });

  it("keeps inline model swap open on failure, renders Markdown + collapsible long briefs, and supports Board composer & Message jump", async () => {
    const longBrief = Array.from({ length: 12 }, (_, i) => `Line ${i + 1}: detail about slice ${i + 1}`).join("\n");
    const customPosts: SwarmPost[] = [
      {
        seq: 1,
        postId: "p-long",
        fromMemberId: null,
        fromHandle: "user",
        to: ["coordinator"],
        resolvedMemberIds: ["m-coord"],
        kind: "brief",
        body: longBrief,
        createdAtMs: 1_000,
      },
      {
        seq: 2,
        postId: "p-md",
        fromMemberId: "m-parser",
        fromHandle: "parser",
        to: ["coordinator"],
        resolvedMemberIds: ["m-coord"],
        kind: "message",
        body: "Finished **bold** with `inline-code`",
        createdAtMs: 2_000,
      },
    ];
    const { container, messageSwarmMember } = seedSwarmStore("tab-coord", {
      posts: customPosts,
      swapResult: null,
    });

    // Markdown rendered (strong + code elements)
    expect(container.querySelector("strong")?.textContent).toBe("bold");
    expect(container.querySelector("code")?.textContent).toBe("inline-code");

    // Long brief is collapsed initially, then expands on toggle
    expect(container.textContent).not.toContain("Line 12:");
    const toggleBrief = [...container.querySelectorAll("button")].find((b) =>
      b.textContent === "Show full brief",
    )!;
    act(() => toggleBrief.click());
    expect(container.textContent).toContain("Line 12:");
    expect(toggleBrief.textContent).toBe("Collapse brief");

    // Switch to Members tab: test swap failure keeps editor open, then click Message -> jumps to Board with @verifier pre-selected
    const membersTab = [...container.querySelectorAll('[role="tab"]')].find((b) =>
      b.textContent?.startsWith("Members"),
    ) as HTMLButtonElement;
    act(() => membersTab.click());
    const verifierRow = container.querySelector('[data-swarm-member-handle="verifier"]')!;
    const swapBtn = [...verifierRow.querySelectorAll("button")].find((b) => b.textContent === "Swap")!;
    await act(async () => {
      swapBtn.click();
      await Promise.resolve();
    });
    const applyBtn = [...verifierRow.querySelectorAll("button")].find((b) => b.textContent === "Apply")!;
    await act(async () => {
      applyBtn.click();
    });
    // Failed (swapResult === null) -> inline editor stays open
    expect(verifierRow.querySelector('button[aria-label="Choose model for @verifier"]')).not.toBeNull();

    // Two-step Retire confirmation
    const retireBtn = [...verifierRow.querySelectorAll("button")].find((b) => b.textContent === "Retire")!;
    act(() => retireBtn.click());
    const confirmRetireBtn = [...verifierRow.querySelectorAll("button")].find(
      (b) => b.textContent === "Confirm retire",
    );
    expect(confirmRetireBtn).toBeDefined();

    // Click Message on @verifier -> switches to Board with @verifier selected in composer
    const msgBtn = [...verifierRow.querySelectorAll("button")].find((b) => b.textContent === "Message")!;
    act(() => msgBtn.click());

    const targetSelect = container.querySelector<HTMLSelectElement>('select[aria-label="Target member"]')!;
    expect(targetSelect.value).toBe("m-verifier");
    const msgInput = container.querySelector<HTMLInputElement>('input[aria-label="Message member"]')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setter.call(msgInput, "Please run vitest");
      msgInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const form = msgInput.closest("form")!;
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(messageSwarmMember).toHaveBeenCalledWith("tab-coord", "m-verifier", "Please run vitest");
    expect(msgInput.value).toBe("");
  });

  it("requires two-step Stop confirmation, shows Resume / Clear cap & resume when paused, and hides closed SwarmTether", async () => {
    // 1. Paused on wake cap -> shows Resume and two-step Stop
    const pausedWake = makeDetail();
    pausedWake.meta.status = "paused";
    pausedWake.meta.pauseReason = "swarm wake budget exhausted (80 wakes)";
    pausedWake.summary.status = "paused";
    const { container, stopSwarm, resumeSwarm } = seedSwarmStore("tab-coord", { detail: pausedWake });

    const resumeBtn = [...container.querySelectorAll("button")].find((b) => b.textContent === "Resume")!;
    await act(async () => {
      resumeBtn.click();
    });
    expect(resumeSwarm).toHaveBeenCalledWith("tab-coord");

    const stopBtn = [...container.querySelectorAll("button")].find((b) => b.textContent === "Stop")!;
    act(() => stopBtn.click());
    expect(stopSwarm).not.toHaveBeenCalled();
    const confirmStopBtn = [...container.querySelectorAll("button")].find(
      (b) => b.textContent === "Confirm stop",
    )!;
    await act(async () => {
      confirmStopBtn.click();
    });
    expect(stopSwarm).toHaveBeenCalledWith("tab-coord");

    // 2. Paused on spend cap -> shows Clear cap & resume
    act(() => root!.unmount());
    root = null;
    document.body.replaceChildren();
    const pausedSpend = makeDetail();
    pausedSpend.meta.status = "paused";
    pausedSpend.meta.pauseReason = "swarm spend cap reached ($5.10 / $5.00)";
    pausedSpend.meta.totalSpendUsd = 5.1;
    pausedSpend.summary.status = "paused";
    pausedSpend.summary.totalSpendUsd = 5.1;
    const spendRun = seedSwarmStore("tab-coord", { detail: pausedSpend });
    const clearCapBtn = [...spendRun.container.querySelectorAll("button")].find(
      (b) => b.textContent === "Clear cap & resume",
    )!;
    await act(async () => {
      clearCapBtn.click();
    });
    expect(spendRun.resumeSwarm).toHaveBeenCalledWith("tab-coord", { spendCapUsd: null });

    // 3. Closed SwarmTether with all workers retired renders null
    act(() => root!.unmount());
    root = null;
    document.body.replaceChildren();
    const closedDetail = makeDetail();
    closedDetail.meta.status = "closed";
    closedDetail.summary.status = "closed";
    for (const m of closedDetail.meta.members) {
      if (m.role !== "coordinator") m.state = "retired";
    }
    closedDetail.summary.activeCount = 0;
    closedDetail.summary.waitingCount = 1;
    closedDetail.summary.retiredCount = 3;
    seedSwarmStore("tab-coord", { detail: closedDetail });
    act(() => root!.unmount());
    const tetherHost = document.createElement("div");
    document.body.appendChild(tetherHost);
    root = createRoot(tetherHost);
    act(() => {
      root!.render(
        <SwarmTether coordinatorTabId="tab-coord" swarmId="sw-1" parentTitle="Auth Refactor" />,
      );
    });
    expect(tetherHost.innerHTML).toBe("");
  });
});
