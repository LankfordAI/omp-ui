// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ImageAttachment } from "@omp-ui/core/types";
import { exportSketch, loadSketchBase, type SketchSource } from "../lib/sketch-image";
import { SketchEditor } from "./SketchEditor";

vi.mock("../lib/sketch-image", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/sketch-image")>()),
  loadSketchBase: vi.fn(),
  exportSketch: vi.fn(),
}));

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
// jsdom has none, and its zero layout makes the editor open at scale 1.
(globalThis as Record<string, unknown>).ResizeObserver = class {
  observe() {}
  disconnect() {}
};

const PHOTO: ImageAttachment = { type: "image", data: "AAAB", mimeType: "image/png" };
const SAVED: ImageAttachment = { type: "image", data: "BBBC", mimeType: "image/png" };

let root: Root | null = null;
const onDone = vi.fn<(image: ImageAttachment) => void>();
const onClose = vi.fn<() => void>();

beforeEach(() => {
  onDone.mockReset();
  onClose.mockReset();
  vi.mocked(loadSketchBase).mockReset().mockResolvedValue({ naturalWidth: 800, naturalHeight: 500 } as HTMLImageElement);
  vi.mocked(exportSketch).mockReset().mockResolvedValue(SAVED);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.spyOn(HTMLCanvasElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLCanvasElement) {
    const { width, height } = this.parentElement!.style;
    return new DOMRect(0, 0, parseFloat(width), parseFloat(height));
  });
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

async function mount(base: ImageAttachment | null): Promise<void> {
  const host = document.createElement("div");
  host.id = "root";
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <StrictMode>
        <SketchEditor base={base} doneLabel="Save markup" onDone={onDone} onClose={onClose} />
      </StrictMode>,
    );
  });
  // useOverlay hands over focus in an animation frame.
  await act(async () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
}

function pointer(type: "pointerdown" | "pointermove" | "pointerup", x: number, y: number): void {
  const canvas = document.querySelector('canvas[aria-label="Drawing area"]')!;
  act(() => {
    canvas.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        isPrimary: true,
        button: type === "pointermove" ? -1 : 0,
        clientX: x,
        clientY: y,
      }),
    );
  });
}

function drag(...path: [number, number][]): void {
  pointer("pointerdown", ...path[0]!);
  for (const at of path.slice(1)) pointer("pointermove", ...at);
  pointer("pointerup", ...path.at(-1)!);
}

/** Sent to whatever holds focus, so it also proves the editor kept it. */
async function press(key: string, init: KeyboardEventInit = {}): Promise<void> {
  await act(async () => {
    document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }),
    );
  });
}

function type(value: string): void {
  const input = document.querySelector("textarea")!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function button(text: string): HTMLButtonElement | undefined {
  return [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
    (candidate) => candidate.textContent === text,
  );
}

function exported(call = 0): SketchSource {
  return vi.mocked(exportSketch).mock.calls[call]![0];
}

describe("SketchEditor", () => {
  it("exports a drawn stroke in document pixels and hands over the result", async () => {
    await mount(PHOTO);
    drag([10, 20], [30, 40], [50, 45]);
    await act(async () => button("Save markup")!.click());

    expect(exported().base).toBe(PHOTO);
    expect(exported().doc).toMatchObject({
      width: 800,
      height: 500,
      items: [{ kind: "pen", color: "red", width: "medium", points: [10, 20, 30, 40, 50, 45] }],
    });
    expect(onDone).toHaveBeenCalledExactlyOnceWith(SAVED);
  });

  it("asks before Escape discards marks", async () => {
    await mount(PHOTO);
    drag([10, 20], [30, 40]);
    await press("Escape");
    expect(onClose).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Discard this drawing?");

    await press("Escape");
    expect(document.body.textContent).not.toContain("Discard this drawing?");
    expect(onClose).not.toHaveBeenCalled();

    await press("Escape");
    act(() => button("Discard")!.click());
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("closes on Escape once every mark is undone", async () => {
    await mount(null);
    drag([10, 20], [30, 40]);
    await press("z", { ctrlKey: true });
    await press("Escape");
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("returns the original object when nothing was drawn", async () => {
    await mount(PHOTO);
    await press("Enter", { ctrlKey: true });
    expect(onDone).toHaveBeenCalledOnce();
    expect(onDone.mock.calls[0]![0]).toBe(PHOTO);
    expect(exportSketch).not.toHaveBeenCalled();
  });

  it("keeps the drawing and says why when the export fails", async () => {
    vi.mocked(exportSketch).mockRejectedValueOnce(new Error("The marked-up image is over the 20 MB limit."));
    await mount(PHOTO);
    drag([10, 20], [30, 40]);
    await act(async () => button("Save markup")!.click());
    expect(document.querySelector('[role="alert"]')?.textContent).toBe("The marked-up image is over the 20 MB limit.");
    expect(onDone).not.toHaveBeenCalled();

    // The focused button was disabled while saving. The shortcut must still work.
    await press("Enter", { ctrlKey: true });
    expect(exported(1).doc).toBe(exported(0).doc);
    expect(onDone).toHaveBeenCalledExactlyOnceWith(SAVED);
  });

  it("includes text typed just before Mod+Enter, once", async () => {
    await mount(null);
    await press("t");
    drag([100, 120]);
    type("this one");
    await press("Enter", { ctrlKey: true });
    expect(exported().doc.items).toMatchObject([{ kind: "text", x: 100, y: 120, text: "this one", color: "ink" }]);
    expect(onDone).toHaveBeenCalledExactlyOnceWith(SAVED);
  });

  it("only commits open text when the canvas is pressed", async () => {
    await mount(null);
    await press("t");
    drag([100, 120]);
    type("note");
    drag([400, 300]);
    expect(document.querySelector("textarea")).toBeNull();

    await press("Enter", { ctrlKey: true });
    expect(exported().doc.items).toMatchObject([{ kind: "text", text: "note" }]);
  });

  it("takes back one eraser sweep over two marks with one undo", async () => {
    await mount(null);
    drag([100, 50], [100, 150]);
    drag([200, 50], [200, 150]);
    await press("e");
    // One long move: both marks lie between its two samples.
    drag([50, 100], [300, 100]);
    expect(button("Save markup")!.disabled).toBe(true);

    await press("z", { ctrlKey: true });
    await press("Enter", { ctrlKey: true });
    expect(exported().doc.items).toMatchObject([
      { points: [100, 50, 100, 150] },
      { points: [200, 50, 200, 150] },
    ]);
  });
});
