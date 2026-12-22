// @vitest-environment jsdom
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { TAB, backendMock, button, renderPage, runtime, state, useStore } from "../../test/page-harness";

// Dynamic for the same reason as the harness store import.
const { AgentsPage } = await import("./AgentsPage");

/** The session subagent-model popover, wherever it is mounted. */
const modelsPopover = (): HTMLElement | null =>
  document.body.querySelector<HTMLElement>('[role="dialog"][aria-label="Subagent models — this session"]');

describe("Agents page", () => {
  it("visibly labels the session subagent-model control (#563)", () => {
    useStore.setState({ state });
    renderPage(<AgentsPage tabId={TAB} />);

    // An aria label/tooltip alone is not discoverable to a sighted user: the
    // button itself must visibly say what it configures.
    const models = button("Subagent models");
    expect(models).not.toBeNull();
    expect(models!.textContent?.toLowerCase()).toContain("models");
  });

  it("anchors the subagent models popover in the viewport, outside the clipping pane (#634)", () => {
    useStore.setState({ state: { ...state, agentRoster: ["scout", "task"] } });
    renderPage(<AgentsPage tabId={TAB} />);
    const triggerRect = (left: number, right: number): DOMRect =>
      ({ top: 80, bottom: 104, height: 24, left, right, width: right - left, x: left, y: 80, toJSON: () => ({}) }) as DOMRect;
    const rects = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect");
    try {
      // Right-aligning 288px to a trigger that ends at x=100 would start at
      // x=-188: the popover clamps to the 8px viewport margin instead.
      rects.mockReturnValue(triggerRect(40, 100));
      act(() => button("Subagent models")!.click());
      const popover = modelsPopover()!;
      expect(popover.closest("aside")).toBeNull();
      expect(popover.style.left).toBe("8px");
      expect(popover.style.top).toBe("108px");
      expect(popover.style.width).toBe("288px");
      expect(popover.style.maxHeight).toBe(`${window.innerHeight - 116}px`);
      act(() => button("Subagent models")!.click());
      expect(modelsPopover()).toBeNull();

      // With room to its left, the popover's right edge meets the trigger's.
      rects.mockReturnValue(triggerRect(340, 400));
      act(() => button("Subagent models")!.click());
      expect(modelsPopover()!.style.left).toBe("112px");
    } finally {
      rects.mockRestore();
    }
  });

  it("keeps the subagent models popover open through the model palette (#634)", () => {
    useStore.setState({ state: { ...state, agentRoster: ["scout"] } });
    renderPage(<AgentsPage tabId={TAB} />);
    act(() => button("Subagent models")!.click());
    // scout's model button: the first control inside the popover.
    const row = modelsPopover()!.querySelector<HTMLButtonElement>("button")!;
    // A press inside the portaled popover is not an outside press.
    act(() => {
      row.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    });
    act(() => row.click());
    const palette = document.body.querySelector<HTMLElement>('[role="dialog"][aria-modal="true"]');
    expect(palette).not.toBeNull();
    // Nor is a press inside the palette, which is portaled outside the popover.
    act(() => {
      palette!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    });
    expect(modelsPopover()).not.toBeNull();
    // Escape belongs to the palette while it is up.
    act(() => {
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(document.body.querySelector('[aria-modal="true"]')).toBeNull();
    expect(modelsPopover()).not.toBeNull();
    // With the palette gone, a press outside both dismisses the popover.
    act(() => {
      document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    });
    expect(modelsPopover()).toBeNull();
  });

  it("unions the live roster with retained buffers and toggles the subagent view (issue #63)", () => {
    useStore.setState({
      rpc: {
        [TAB]: runtime({
          subagents: [{ id: "agent-1", name: "worker", status: "working" }],
          subagentItems: {
            // agent-2 settled out of the live roster; its buffer is retained.
            "agent-2": [{ kind: "marker", id: "i2", label: "mapping done" }],
          },
        }),
      },
    });
    renderPage(<AgentsPage tabId={TAB} />);

    // The roster is live agents UNION retained ones; retained render dimmed
    // (the dim lives on the row container, which now holds the control strip).
    expect(document.body.textContent).toContain("worker");
    expect(document.body.textContent).toContain("agent-2");
    expect(button("Open agent agent-2")?.parentElement?.parentElement?.className).toContain(
      "opacity-50",
    );
    expect(button("Open agent worker")?.parentElement?.parentElement?.className).not.toContain(
      "opacity-50",
    );

    // Clicking a row selects it — the subagent view opens in the main pane.
    act(() => button("Open agent worker")!.click());
    expect(useStore.getState().rpc[TAB]!.selectedSubagent).toBe("agent-1");
    expect(button("Close agent worker")?.getAttribute("aria-pressed")).toBe("true");

    // Re-clicking the selected row returns to the main agent.
    act(() => button("Close agent worker")!.click());
    expect(useStore.getState().rpc[TAB]!.selectedSubagent).toBeNull();

    // Settled agents open too — their retained buffer renders in the view.
    act(() => button("Open agent agent-2")!.click());
    expect(useStore.getState().rpc[TAB]!.selectedSubagent).toBe("agent-2");
  });

  it("row controls kill without toggling the row's selection (issues #684, #713)", () => {
    useStore.setState({
      rpc: {
        [TAB]: runtime({
          subagents: [{ id: "agent-1", name: "worker", status: "running" }],
        }),
      },
    });
    renderPage(<AgentsPage tabId={TAB} />);
    const kill = document.body.querySelector<HTMLButtonElement>(
      'button[aria-label="Kill"]',
    )!;
    // The strip sits inside the row; pressing it must not open the view.
    act(() => kill.click());
    expect(useStore.getState().rpc[TAB]!.selectedSubagent).toBeNull();
    const sentFrames: unknown[] = backendMock.rpcSend.mock.calls.map((call) => call[1]);
    const frame = sentFrames.find(
      (sent): sent is { id: string; subagentId: unknown } =>
        typeof sent === "object" &&
        sent !== null &&
        "type" in sent &&
        sent.type === "cancel_subagent" &&
        "id" in sent &&
        typeof sent.id === "string" &&
        "subagentId" in sent,
    )!;
    expect(frame.subagentId).toBe("agent-1");
    act(() => {
      useStore.getState().handleRpcFrame(TAB, {
        type: "response",
        id: frame.id,
        command: "cancel_subagent",
        success: true,
        data: { cancelled: true },
      });
    });
  });

  it("shows a running agent's completion estimate in the row (issue #716)", () => {
    useStore.setState({
      rpc: {
        [TAB]: runtime({
          subagents: [{ id: "agent-1", name: "worker", status: "running", completionPercent: 42 }],
        }),
      },
    });
    renderPage(<AgentsPage tabId={TAB} />);
    expect(document.body.textContent).toContain("42%");
    expect(
      document.body.querySelector(`[title="${"Agent's own completion estimate"}"]`),
    ).not.toBeNull();
  });

  it("omits the completion estimate once the agent is no longer running (issue #716)", () => {
    useStore.setState({
      rpc: {
        [TAB]: runtime({
          subagents: [{ id: "agent-1", name: "worker", status: "completed", completionPercent: 67 }],
        }),
      },
    });
    renderPage(<AgentsPage tabId={TAB} />);
    expect(document.body.textContent).not.toContain("67%");
  });

  it("shows running subagent currentToolCommands in the row (issue #1623)", () => {
    useStore.setState({
      rpc: {
        [TAB]: runtime({
          subagents: [
            {
              id: "agent-1",
              name: "worker",
              status: "running",
              currentToolCommands: [
                { name: "rg", command: "rg foo src", startMs: 100, state: "ok" },
                { name: "python3", command: "python3 check.py", startMs: 200, state: "running" },
              ],
            },
          ],
        }),
      },
    });
    renderPage(<AgentsPage tabId={TAB} />);
    const cmdEl = document.body.querySelector<HTMLElement>("[data-subagent-commands]");
    expect(cmdEl?.textContent).toBe("rg · python3");
  });

  it("renders no estimate span for runtimes without completionPercent (issue #716)", () => {
    useStore.setState({
      rpc: {
        [TAB]: runtime({
          subagents: [{ id: "agent-1", name: "worker", status: "running" }],
        }),
      },
    });
    renderPage(<AgentsPage tabId={TAB} />);
    expect(document.body.textContent).toContain("running");
    expect(document.body.textContent).not.toContain("42%");
    expect(document.body.textContent).not.toContain("0%");
    expect(
      document.body.querySelector(`[title="${"Agent's own completion estimate"}"]`),
    ).toBeNull();
  });
});
