// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { h } from "../test/store-harness";
import { CanvasPane } from "./CanvasPane";
import { CanvasLauncher } from "./CanvasLauncher";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as Record<string, unknown>).ResizeObserver = class {
  observe() {}
  disconnect() {}
};

const TAB = "tab-canvas";
let root: Root | null = null;

beforeEach(() => {
  h.useStore.setState({
    canvasByTab: {},
    privateSheetsByTab: {},
    sharedSketchesByTab: {},
    sharedSketchViews: {},
    sharedSketchErrors: {},
    sharedSketchPointers: {},
    sharedSketchActivityByTab: {},
    sharedSketchPreviewTick: {},
    reviewComposerReady: { [TAB]: true },
  });
});

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  document.body.replaceChildren();
});

describe("CanvasLauncher & CanvasPane", () => {
  it("opens a private canvas on first click, toggles Focus, and returns to Beside on Escape", () => {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);

    act(() => {
      root!.render(
        <div>
          <CanvasLauncher tabId={TAB} />
          <CanvasPane tabId={TAB} placement="beside" splitWidth={680} />
        </div>,
      );
    });

    const btn = host.querySelector<HTMLButtonElement>('button[aria-label="Canvas"]')!;
    expect(btn).toBeTruthy();

    act(() => btn.click());
    expect(h.useStore.getState().canvasByTab[TAB]?.layout).toBe("beside");
    expect(h.useStore.getState().canvasByTab[TAB]?.selected?.kind).toBe("private");
    expect(host.textContent).toContain("Only you · This window");

    const focusBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Focus canvas"]')!;
    act(() => focusBtn.click());
    expect(h.useStore.getState().canvasByTab[TAB]?.layout).toBe("focus");

    const returnBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Return to Beside"]')!;
    act(() => returnBtn.click());
    expect(h.useStore.getState().canvasByTab[TAB]?.layout).toBe("beside");
  });

  it("shows guest empty state when no shared canvas exists", () => {
    h.useStore.setState({
      state: { ...(h.useStore.getState().state ?? {}), guestSession: { role: "viewer" } } as never,
      canvasByTab: { [TAB]: { selected: null, layout: "beside" } },
    });
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);

    act(() => {
      root!.render(<CanvasPane tabId={TAB} placement="beside" guestCanDraw={false} />);
    });

    expect(host.textContent).toContain("The host hasn’t shared a canvas yet.");
  });
});
