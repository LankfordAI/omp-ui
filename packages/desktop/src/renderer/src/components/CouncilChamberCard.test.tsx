// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { COUNCIL_AGENT, COUNCIL_LAUNCH_META_VERSION } from "@omp-ui/core/council";
import { buildCouncilWaves } from "../lib/council-waves";
import type { CouncilLaunchItem, RenderItem, ToolItem } from "../lib/transcript";
import { rpcTabState } from "../test/fixtures";
vi.mock("../backend", () => ({
  backend: {},
}));

import { useStore } from "../store";
import { CouncilChamberCard } from "./CouncilChamberCard";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const TAB = "tab-council";

function councilTask(
  id: string,
  members: Array<{ name: string; model: string }>,
  extra: Partial<ToolItem> = {},
): ToolItem {
  return {
    kind: "tool",
    id,
    toolCallId: id,
    name: "task",
    args: {
      context: "omp-ui council review (/council review).",
      tasks: members.map((m) => ({
        name: `council-${m.name}`,
        agent: COUNCIL_AGENT,
        model: m.model,
        task: "## Diff target\nlocal changes",
      })),
    },
    status: "done",
    taskAsync: true,
    timestamp: 10_000,
    ...extra,
  };
}

function launchMeta(
  members: Array<{ name: string; model: string }>,
  trial: { name: string; model: string } | null = null,
): CouncilLaunchItem {
  return {
    kind: "councilLaunch",
    id: "launch-1",
    meta: {
      version: COUNCIL_LAUNCH_META_VERSION,
      launchId: "council-1",
      mode: "review",
      target: "local changes",
      round: 2,
      members,
      trial,
    },
  };
}

describe("CouncilChamberCard", () => {
  let el: HTMLDivElement;
  let root: Root;
  const openSubagent = vi.fn();
  const killSubagent = vi.fn(async () => {});
  const killAsyncJob = vi.fn(async () => {});
  const origOpen = useStore.getState().openSubagent;
  const origKill = useStore.getState().killSubagent;
  const origKillJob = useStore.getState().killAsyncJob;

  beforeEach(() => {
    el = document.createElement("div");
    document.body.appendChild(el);
    root = createRoot(el);
    openSubagent.mockReset();
    killSubagent.mockReset();
    killAsyncJob.mockReset();
    useStore.setState({
      openSubagent,
      killSubagent,
      killAsyncJob,
      rpc: {
        [TAB]: rpcTabState({ status: "running", busy: true }),
      },
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    el.remove();
    useStore.setState({
      openSubagent: origOpen,
      killSubagent: origKill,
      killAsyncJob: origKillJob,
      rpc: {},
    });
  });

  it("renders responsive grid classes for 1, 2, 3, and 4 voting members plus dashed trial strip", () => {
    const cases: Array<[number, string]> = [
      [1, "grid-cols-1"],
      [2, "sm:grid-cols-2"],
      [3, "sm:grid-cols-3"],
      [4, "sm:grid-cols-2"],
    ];
    for (const [count, expectedClass] of cases) {
      const members = Array.from({ length: count }, (_, i) => ({
        name: `m${i + 1}`,
        model: `provider/model-${i + 1}`,
      }));
      const trial = count === 3 ? { name: "qwen", model: "litellm/Qwen3" } : null;
      const voting = councilTask("t-v", members, {
        taskSpawns: members.map((_, i) => ({ index: i, id: `sp-${i + 1}` })),
      });
      const items: RenderItem[] = [launchMeta(members, trial), voting];
      if (trial !== null) {
        items.push(
          councilTask("t-t", [trial], { taskSpawns: [{ index: 0, id: "sp-trial" }] }),
        );
      }
      const wave = buildCouncilWaves(items).byHostId.get("t-v")!;
      useStore.setState((s) => ({
        ...s,
        rpc: {
          [TAB]: rpcTabState({
            status: "running",
            busy: true,
            subagents: [
              ...members.map((m, i) => ({
                id: `sp-${i + 1}`,
                name: `council-${m.name}`,
                agent: COUNCIL_AGENT,
                status: "running",
              })),
              ...(trial
                ? [{ id: "sp-trial", name: "council-qwen", agent: COUNCIL_AGENT, status: "running" }]
                : []),
            ],
          }),
        },
      }));

      act(() => {
        root.render(<CouncilChamberCard wave={wave} tabId={TAB} />);
      });

      const grid = el.querySelector<HTMLElement>("[data-council-grid]")!;
      expect(grid.className).toContain(expectedClass);
      expect(el.querySelectorAll("[data-council-lane]")).toHaveLength(count);
      expect(el.querySelectorAll("[data-quorum-segment]")).toHaveLength(count);
      if (trial !== null) {
        const strip = el.querySelector<HTMLElement>("[data-council-trial='qwen']")!;
        expect(strip).not.toBeNull();
        expect(strip.className).toContain("border-dashed");
        expect(strip.textContent).toContain("Trial · non-blocking");
      } else {
        expect(el.querySelector("[data-council-trial]")).toBeNull();
      }
    }
  });

  it("supports 2-click inline cancel (arm -> Stop? -> killSubagent) and disarms on Escape or outside click", () => {
    const members = [
      { name: "opus", model: "anthropic/claude-opus-4-6" },
      { name: "gpt", model: "openai/gpt-5.4:high" },
    ];
    const voting = councilTask("t-v", members, {
      taskSpawns: [
        { index: 0, id: "sp-opus" },
        { index: 1, id: "sp-gpt" },
      ],
    });
    const wave = buildCouncilWaves([launchMeta(members), voting]).byHostId.get("t-v")!;
    useStore.setState((s) => ({
      ...s,
      rpc: {
        [TAB]: rpcTabState({
          status: "running",
          busy: true,
          subagents: [
            { id: "sp-opus", name: "council-opus", agent: COUNCIL_AGENT, status: "running" },
            { id: "sp-gpt", name: "council-gpt", agent: COUNCIL_AGENT, status: "running" },
          ],
        }),
      },
    }));

    act(() => {
      root.render(<CouncilChamberCard wave={wave} tabId={TAB} />);
    });

    // First click arms; does not kill yet
    const stopBtn = el.querySelector<HTMLButtonElement>('button[aria-label="Stop opus"]')!;
    act(() => {
      stopBtn.click();
    });
    expect(killSubagent).not.toHaveBeenCalled();
    expect(el.querySelector('button[aria-label="Confirm stop opus"]')?.textContent).toBe("Stop?");

    // Escape disarms
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(el.querySelector('button[aria-label="Confirm stop opus"]')).toBeNull();

    // Arm again then click outside on card disarms
    act(() => {
      el.querySelector<HTMLButtonElement>('button[aria-label="Stop opus"]')!.click();
    });
    expect(el.querySelector('button[aria-label="Confirm stop opus"]')).not.toBeNull();
    act(() => {
      el.querySelector<HTMLElement>("[data-council-card]")!.click();
    });
    expect(el.querySelector('button[aria-label="Confirm stop opus"]')).toBeNull();

    // Arm + confirm dispatches killSubagent without opening SubagentView
    act(() => {
      el.querySelector<HTMLButtonElement>('button[aria-label="Stop opus"]')!.click();
    });
    act(() => {
      el.querySelector<HTMLButtonElement>('button[aria-label="Confirm stop opus"]')!.click();
    });
    expect(killSubagent).toHaveBeenCalledTimes(1);
    expect(killSubagent).toHaveBeenCalledWith(TAB, "sp-opus");
    expect(openSubagent).not.toHaveBeenCalled();

    // Wait for the killSubagent promise microtask to settle cleanly, then ensure
    // a later unrelated tab-global subagentControlError does not leak into this card.
    act(() => {
      useStore.setState((s) => ({
        ...s,
        rpc: {
          [TAB]: {
            ...s.rpc[TAB]!,
            subagentControlBusy: { "sp-opus": "kill" },
          },
        },
      }));
    });
    act(() => {
      useStore.setState((s) => ({
        ...s,
        rpc: {
          [TAB]: {
            ...s.rpc[TAB]!,
            subagentControlBusy: {},
            subagentControlError: null,
          },
        },
      }));
    });
    act(() => {
      useStore.setState((s) => ({
        ...s,
        rpc: {
          [TAB]: {
            ...s.rpc[TAB]!,
            subagentControlError: "unrelated error from another pane",
          },
        },
      }));
    });
    expect(el.querySelector("[data-council-error]")).toBeNull();
  });

  it("opens SubagentView when clicking a lane", () => {
    const members = [{ name: "opus", model: "anthropic/claude-opus-4-6" }];
    const voting = councilTask("t-v", members, {
      taskSpawns: [{ index: 0, id: "sp-opus" }],
    });
    const wave = buildCouncilWaves([launchMeta(members), voting]).byHostId.get("t-v")!;
    useStore.setState((s) => ({
      ...s,
      rpc: {
        [TAB]: rpcTabState({
          status: "running",
          busy: true,
          subagents: [{ id: "sp-opus", name: "council-opus", agent: COUNCIL_AGENT, status: "running" }],
        }),
      },
    }));

    act(() => {
      root.render(<CouncilChamberCard wave={wave} tabId={TAB} />);
    });

    const laneBtn = el.querySelector<HTMLButtonElement>('[data-council-lane="opus"] button')!;
    act(() => {
      laneBtn.click();
    });
    expect(openSubagent).toHaveBeenCalledWith(TAB, "sp-opus");
  });

  it("auto-folds into a 1-row receipt when settled, toggles re-expand on click, and honors forceExpanded", () => {
    const members = [
      { name: "opus", model: "anthropic/claude-opus-4-6" },
      { name: "gpt", model: "openai/gpt-5.4:high" },
    ];
    const voting = councilTask("t-v", members, {
      taskSpawns: [
        { index: 0, id: "sp-opus", status: "completed", durationMs: 24_000, score: "9/10" },
        { index: 1, id: "sp-gpt", status: "completed", durationMs: 36_000, score: "8/10" },
      ],
    });
    const items: RenderItem[] = [
      launchMeta(members),
      voting,
      { kind: "assistant", id: "a1", text: "Synthesis complete.", thinking: "", narration: "", streaming: false },
    ];
    const wave = buildCouncilWaves(items).byHostId.get("t-v")!;
    useStore.setState((s) => ({
      ...s,
      rpc: { [TAB]: rpcTabState({ status: "ready", busy: false }) },
    }));

    act(() => {
      root.render(<CouncilChamberCard wave={wave} tabId={TAB} />);
    });

    const folded = el.querySelector<HTMLButtonElement>('[data-council-folded="true"]')!;
    expect(folded).not.toBeNull();
    expect(folded.textContent).toContain("Council review");
    expect(folded.textContent).toContain("Round 2");
    expect(folded.textContent).toContain("opus");
    expect(folded.textContent).toContain("9/10");
    expect(folded.textContent).toContain("gpt");
    expect(folded.textContent).toContain("8/10");

    // Click folded bar to re-expand
    act(() => {
      folded.click();
    });
    expect(el.querySelector('[data-council-folded="false"]')).not.toBeNull();
    expect(el.querySelectorAll("[data-council-lane]")).toHaveLength(2);

    // Click header to fold again
    const headerBtn = el.querySelector<HTMLButtonElement>('[data-council-card] > button[aria-expanded="true"]')!;
    act(() => {
      headerBtn.click();
    });
    expect(el.querySelector('[data-council-folded="true"]')).not.toBeNull();

    // forceExpanded (Cmd+F) opens even when folded
    act(() => {
      root.render(<CouncilChamberCard wave={wave} tabId={TAB} forceExpanded={true} />);
    });
    expect(el.querySelector('[data-council-folded="false"]')).not.toBeNull();
  });
});
