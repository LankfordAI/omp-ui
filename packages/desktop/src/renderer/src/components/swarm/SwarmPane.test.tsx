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
}));
import { backendState } from "../../test/fixtures";
import { useStore } from "../../store";
import { SwarmPane } from "./SwarmPane";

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

function seedSwarmStore(viewedTabId: string) {
  const detail = makeDetail();
  const openSession = vi.fn(async () => {});
  const setSwarmMemberModel = vi.fn(async () => null);
  const loadSwarm = vi.fn(async () => {});
  const stopSwarm = vi.fn(async () => null);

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
        posts: POSTS,
        hasMore: false,
        headSeq: 3,
        loading: false,
        error: null,
        lastRevision: 4,
      },
    },
    openSession,
    setSwarmMemberModel,
    loadSwarm,
    stopSwarm,
  });

  const container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  const onJump = vi.fn();
  act(() => {
    root!.render(<SwarmPane tabId={viewedTabId} onJump={onJump} />);
  });
  return { container, openSession, setSwarmMemberModel, loadSwarm, stopSwarm, onJump };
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

    // Open inline model swap for @verifier and apply
    const verifierRow = container.querySelector('[data-swarm-member-handle="verifier"]')!;
    const swapBtn = [...verifierRow.querySelectorAll("button")].find((b) => b.textContent === "Swap")!;
    act(() => swapBtn.click());

    const modelInput = verifierRow.querySelector<HTMLInputElement>(
      'input[aria-label="Model selector for @verifier"]',
    )!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setter.call(modelInput, "anthropic/claude-opus-5.5");
      modelInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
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
  });
});
