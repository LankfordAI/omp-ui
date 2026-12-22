// @vitest-environment jsdom
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { backendState } from "../../test/fixtures";
import { TAB, backendMock, renderPage, runtime, state, useStore } from "../../test/page-harness";

// Dynamic for the same reason as the harness store import.
const { PlansPage } = await import("./PlansPage");

describe("Plans page", () => {
  it("an interrupted plan offers re-present and dismiss (ADR-0033)", async () => {
    const interrupted = backendState({
      projects: [
        {
          ...state.projects[0]!,
          sessions: state.projects[0]!.sessions.map((s) => ({
            ...s,
            proposedPlans: [
              { key: "local://auth-plan.html", title: "add auth", status: "pending" as const },
            ],
          })),
        },
      ],
    });
    useStore.setState({ state: interrupted });
    renderPage(<PlansPage tabId={TAB} />);

    // The row is pending with no gate anywhere: interrupted.
    expect(document.body.textContent).toContain("Interrupted");
    const represent = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === "Re-present",
    );
    const dismiss = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === "Dismiss",
    );
    expect(represent).toBeDefined();
    expect(dismiss).toBeDefined();

    backendMock.dismissProposedPlan.mockClear();
    act(() => dismiss!.click());
    await act(async () => {});
    expect(backendMock.dismissProposedPlan).toHaveBeenCalledWith(
      TAB,
      "local://auth-plan.html",
    );

    // A running turn refuses the command, so the action is disabled.
    act(() => useStore.setState({ rpc: { [TAB]: runtime({ status: "running" }) } }));
    const busy = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === "Re-present",
    );
    expect(busy?.disabled).toBe(true);
  });

  it("the live actionable row's dismiss answers the gate, not dismissProposedPlan", async () => {
    const liveGate = backendState({
      projects: [
        {
          ...state.projects[0]!,
          sessions: state.projects[0]!.sessions.map((s) => ({
            ...s,
            proposedPlans: [
              { key: "local://auth-plan.html", title: "add auth", status: "pending" as const },
            ],
          })),
        },
      ],
    });
    const dismissSpy = vi.fn(async (): Promise<void> => {});
    const realDismiss = useStore.getState().dismissPlanReview;
    useStore.setState({
      state: liveGate,
      rpc: {
        [TAB]: runtime({
          planReview: {
            request: {
              title: "add auth",
              planFilePath: "local://auth-plan.html",
              planAbsPath: "/plans/auth-plan.html",
            },
            frame: { id: "p1" },
          },
        }),
      },
      dismissPlanReview: dismissSpy,
    });
    try {
      renderPage(<PlansPage tabId={TAB} />);
      const dismiss = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
        (b) => b.dataset.tip === "Decline this plan — the agent's turn ends without executing or revising it; the file stays on disk",
      );
      expect(dismiss).toBeDefined();

      backendMock.dismissProposedPlan.mockClear();
      act(() => dismiss!.click());
      await act(async () => {});
      expect(dismissSpy).toHaveBeenCalledWith(TAB);
      // The channel-scoped interrupted-plan path stays untouched for live gates.
      expect(backendMock.dismissProposedPlan).not.toHaveBeenCalled();
    } finally {
      useStore.setState({ dismissPlanReview: realDismiss });
    }
  });
});
