// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_ROW_LAYOUT, resetSidebarRowLayout, setSidebarRowLayout, sidebarRowLayoutIsDefault } from "../../lib/sidebar-row-layout";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

// store.ts captures the preload bridge at module load, so install the mock
// before dynamically importing either the store or the tab.
const backendMock = {
  getState: vi.fn(),
  onStateChanged: vi.fn(),
  onPtyData: vi.fn(),
  onPtyExit: vi.fn(),
  onRpcFrame: vi.fn(),
};
Object.assign(window, { ompBackend: backendMock });

const { useStore } = await import("../../store");
const { SessionRowsTab } = await import("./SessionRowsTab");

let root: Root | null = null;

function render(): void {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<SessionRowsTab />));
}

function laneGroup(label: string): HTMLElement {
  const found = document.body.querySelector<HTMLElement>(`[role="group"][aria-label="${label}"]`);
  if (found === null) throw new Error(`lane group not found: ${label}`);
  return found;
}

beforeEach(() => {
  window.localStorage.clear();
  resetSidebarRowLayout();
  useStore.setState({ state: null });
});

afterEach(() => {
  if (root !== null) {
    act(() => root!.unmount());
    root = null;
  }
  document.body.replaceChildren();
});

describe("SessionRowsTab (#1424)", () => {
  it("previews three sample rows at both densities", () => {
    render();
    expect(document.body.querySelectorAll('[data-session-tile-title]').length).toBe(3);
    expect(document.body.textContent).toContain("Refactor auth middleware");
    expect(document.body.textContent).toContain("Second owned session");
    expect(document.body.textContent).toContain("Run the sweep");
  });

  it("a segmented-control lane change persists and reflects in the preview", () => {
    setSidebarRowLayout({ ...DEFAULT_ROW_LAYOUT });
    render();
    // Branch is hidden by default; the preview names no branch until it is shown.
    expect(document.body.textContent).not.toContain("⎇ omp/auth");
    const branch = laneGroup("Branch lane");
    const bottom = [...branch.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === "Bottom",
    )!;
    act(() => bottom.click());
    expect(sidebarRowLayoutIsDefault()).toBe(false);
    const stored = JSON.parse(window.localStorage.getItem("omp-ui.sidebarRowLayout.v1") ?? "{}");
    expect(stored).toEqual({ lanes: { branch: "bottom" } });
    expect(document.body.textContent).toContain("⎇ omp/auth");
  });

  it("disallows lanes CHIP_LANES forbids (model cannot ride Top) and offers Top for the state word", () => {
    render();
    const model = laneGroup("Model lane");
    expect([...model.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Top")!.disabled).toBe(true);
    const state = laneGroup("State word lane");
    expect([...state.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Top")!.disabled).toBe(false);
  });

  it("row height, display mode, and Reset work against the store", () => {
    render();
    const compact = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === "Compact",
    )!;
    act(() => compact.click());
    expect(JSON.parse(window.localStorage.getItem("omp-ui.sidebarRowLayout.v1")!)).toEqual({ height: "compact" });

    const icon = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === "Icon",
    )!;
    act(() => icon.click());
    expect(JSON.parse(window.localStorage.getItem("omp-ui.sidebarRowLayout.v1")!)).toEqual({
      height: "compact",
      display: { branch: "icon" },
    });

    const reset = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === "Reset",
    )!;
    expect(reset.disabled).toBe(false);
    act(() => reset.click());
    expect(window.localStorage.getItem("omp-ui.sidebarRowLayout.v1")).toBeNull();
    expect(sidebarRowLayoutIsDefault()).toBe(true);
    expect(reset.disabled).toBe(true);
  });
});
