// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { h } from "../test/store-harness";
import { SharedSketchPane } from "./SharedSketchPane";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
// jsdom has none, and its zero layout makes the sheet open at scale 1.
(globalThis as Record<string, unknown>).ResizeObserver = class {
  observe() {}
  disconnect() {}
};

const TAB = "tab-sketch";
const ID = `sk_${"a".repeat(32)}`;
let root: Root;

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.spyOn(HTMLCanvasElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, 100));
  h.mockBackend.sharedSketchOpen.mockReset().mockResolvedValue({
    sketchId: ID, tabId: TAB, number: 1, epoch: "e1", revision: 0, hasBase: false, width: 100, height: 100, items: [],
  });
  h.mockBackend.sharedSketchEdit.mockReset().mockResolvedValue({ epoch: "e1", revision: 1 });
  h.useStore.setState({
    sharedSketchesByTab: { [TAB]: [{ sketchId: ID, tabId: TAB, number: 1 }] },
    sharedSketchOpenByTab: { [TAB]: ID }, sharedSketchViews: {}, sharedSketchErrors: {}, sharedSketchPointers: {},
  });
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

async function mountAndDraw(canDraw: boolean): Promise<void> {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<SharedSketchPane tabId={TAB} canDraw={canDraw} />));
  const canvas = document.querySelector('canvas[aria-label="Drawing area"]')!;
  for (const [type, x] of [["pointerdown", 10], ["pointermove", 40], ["pointerup", 40]] as const) {
    await act(async () => {
      canvas.dispatchEvent(
        new PointerEvent(type, { bubbles: true, pointerId: 1, isPrimary: true, button: 0, clientX: x, clientY: 10 }),
      );
    });
  }
}

it("sends one finished stroke for a collaborator", async () => {
  await mountAndDraw(true);
  expect(h.mockBackend.sharedSketchEdit).toHaveBeenCalledExactlyOnceWith(TAB, ID, {
    opId: expect.any(String),
    op: { type: "add", items: [expect.objectContaining({ kind: "pen", points: [10, 10, 40, 10] })] },
  });
});

it("gives a viewer no tools and sends nothing", async () => {
  await mountAndDraw(false);
  expect(document.querySelector('[aria-label="Color"]')).toBeNull();
  expect(h.mockBackend.sharedSketchEdit).not.toHaveBeenCalled();
  expect(h.mockBackend.sharedSketchPointer).not.toHaveBeenCalled();
});
