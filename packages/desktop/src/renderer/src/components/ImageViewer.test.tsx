// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ImageAttachment } from "@omp-ui/core/types";
import { ImageViewerHost, openImageViewer, type ViewerImage } from "./ImageViewer";

const SKETCHED: ImageAttachment = { type: "image", data: "CCCC", mimeType: "image/png" };

vi.mock("./SketchEditor", () => ({
  SketchEditor: ({ base, onDone, onClose }: {
    base: ImageAttachment;
    onDone: (image: ImageAttachment) => void;
    onClose: () => void;
  }) => (
    <div data-sketch-base={`${base.mimeType},${base.data}`}>
      <button aria-label="Cancel sketch" onClick={onClose} />
      <button aria-label="Finish sketch" onClick={() => onDone(SKETCHED)} />
    </div>
  ),
}));

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
HTMLElement.prototype.scrollIntoView = vi.fn();
Object.assign(window, { ompBackend: {} });
// useOverlay's Sheet/Modal path touches ResizeObserver; jsdom has none.
(globalThis as Record<string, unknown>).ResizeObserver = class {
  observe() {}
  disconnect() {}
};

let root: Root | null = null;

async function mount(onAddToPrompt?: (image: ImageAttachment) => void): Promise<void> {
  const host = document.createElement("div");
  host.id = "root";
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(<ImageViewerHost onAddToPrompt={onAddToPrompt} />));
  // Drain the rAF useOverlay uses to hand focus to the scroll canvas.
  await act(async () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
}

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  document.body.replaceChildren();
});

const PNG = "data:image/png;base64,AAAB";
const JPEG = "data:image/jpeg;base64,BBAC";

function img(): HTMLImageElement | null {
  return document.body.querySelector<HTMLImageElement>('[role="dialog"] img');
}

function dialog(): HTMLElement | null {
  return document.body.querySelector<HTMLElement>('[role="dialog"]');
}

/** Header buttons by their accessible label. */
function button(label: string): HTMLButtonElement | undefined {
  return [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.getAttribute("aria-label") === label,
  );
}

function markUpButton(): HTMLButtonElement | undefined {
  return [...document.body.querySelectorAll<HTMLButtonElement>("header button")].find(
    (b) => b.textContent === "Mark up",
  );
}

/** jsdom never loads a data: URI, so report the shown image as decoded. */
function decode(): void {
  const el = img()!;
  Object.defineProperty(el, "naturalWidth", { configurable: true, value: 640 });
  Object.defineProperty(el, "naturalHeight", { configurable: true, value: 480 });
  act(() => { el.dispatchEvent(new Event("load")); });
}

function sketchBase(): string | undefined {
  return document.body.querySelector<HTMLElement>("[data-sketch-base]")?.dataset.sketchBase;
}

const PAIR: ViewerImage[] = [
  { src: PNG, mimeType: "image/png", label: "1" },
  { src: JPEG, mimeType: "image/jpeg", label: "2" },
];

function fire(el: EventTarget, init: EventInit & { key?: string }): void {
  act(() => {
    el.dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }),
    );
  });
}

describe("ImageViewer", () => {
  it("opens on a dispatched event and renders the chosen image in a dialog", async () => {
    await mount();
    expect(dialog()).toBeNull();
    act(() => openImageViewer([{ src: PNG, mimeType: "image/png", label: "attached image 1" }], 0));
    expect(dialog()).not.toBeNull();
    expect(img()?.getAttribute("src")).toBe(PNG);
    expect(dialog()?.textContent).toContain("Image 1 of 1");
  });

  it("ignores an open with no images", async () => {
    await mount();
    act(() => openImageViewer([], 0));
    expect(dialog()).toBeNull();
  });

  it("Android Back closes the viewer and leaves no disposed Back consumer", async () => {
    await mount();
    act(() => openImageViewer([{ src: PNG, mimeType: "image/png", label: "x" }], 0));
    const event = new Event("omp-android-back", { cancelable: true });
    act(() => { window.dispatchEvent(event); });
    expect(event.defaultPrevented).toBe(true);
    expect(dialog()).toBeNull();
    expect(img()).toBeNull();
    const next = new Event("omp-android-back", { cancelable: true });
    window.dispatchEvent(next);
    expect(next.defaultPrevented).toBe(false);
  });

  it("Escape closes the viewer and unmounts the portal", async () => {
    await mount();
    act(() => openImageViewer([{ src: PNG, mimeType: "image/png", label: "x" }], 0));
    expect(dialog()).not.toBeNull();
    fire(window, { key: "Escape" });
    expect(dialog()).toBeNull();
    expect(img()).toBeNull();
  });

  it("a backdrop pointer-down closes it", async () => {
    await mount();
    act(() => openImageViewer([{ src: PNG, mimeType: "image/png", label: "x" }], 0));
    const scrim = document.body.querySelector<HTMLElement>("[data-overlay-root]")!;
    act(() => scrim.dispatchEvent(new Event("pointerdown", { bubbles: true })));
    expect(dialog()).toBeNull();
  });

  it("steps with next/previous and disables each at its end", async () => {
    await mount();
    const images: ViewerImage[] = [
      { src: PNG, mimeType: "image/png", label: "1" },
      { src: JPEG, mimeType: "image/jpeg", label: "2" },
    ];
    act(() => openImageViewer(images, 0));
    const next = button("Next image")!;
    const prev = button("Previous image")!;
    expect(prev.disabled).toBe(true);
    expect(img()?.getAttribute("src")).toBe(PNG);

    act(() => next.click());
    expect(img()?.getAttribute("src")).toBe(JPEG);
    expect(dialog()?.textContent).toContain("Image 2 of 2");
    expect(next.disabled).toBe(true);
    expect(prev.disabled).toBe(false);
  });

  it("ArrowRight steps and stops at the last image", async () => {
    await mount();
    act(() =>
      openImageViewer(
        [
          { src: PNG, mimeType: "image/png", label: "1" },
          { src: JPEG, mimeType: "image/jpeg", label: "2" },
        ],
        0,
      ),
    );
    const canvas = document.body.querySelector<HTMLElement>("[data-modal-initial-focus]")!;
    fire(canvas, { key: "ArrowRight" });
    expect(img()?.getAttribute("src")).toBe(JPEG);
    fire(canvas, { key: "ArrowRight" });
    expect(img()?.getAttribute("src")).toBe(JPEG);
  });

  it("the fit toggle swaps the sizing class and reports dimensions after load", async () => {
    await mount();
    act(() => openImageViewer([{ src: PNG, mimeType: "image/png", label: "x" }], 0));
    const el = img()!;
    expect(el.className).toContain("object-contain");

    // jsdom never loads a data: URI, so hand it the intrinsic size the browser
    // would report and fire load.
    Object.defineProperty(el, "naturalWidth", { configurable: true, value: 1600 });
    Object.defineProperty(el, "naturalHeight", { configurable: true, value: 1900 });
    act(() => el.dispatchEvent(new Event("load")));
    expect(dialog()?.textContent).toContain("1600");
    expect(dialog()?.textContent).toContain("1900");

    act(() => button("Actual size")!.click());
    const after = img()!;
    expect(after.className).not.toContain("object-contain");
    expect(after.className).toContain("cursor-zoom-out");
  });

  it("a failing load reports the undecodable caption", async () => {
    await mount();
    act(() => openImageViewer([{ src: PNG, mimeType: "image/png", label: "x" }], 0));
    act(() => img()!.dispatchEvent(new Event("error")));
    expect(dialog()?.textContent).toContain("This image could not be decoded");
  });

  it("appends model and quality to the header once the image decodes (issue #672)", async () => {
    await mount();
    act(() =>
      openImageViewer(
        [{ src: PNG, mimeType: "image/png", label: "x", model: "gpt-image-1", quality: "high" }],
        0,
      ),
    );
    const el = img()!;
    Object.defineProperty(el, "naturalWidth", { configurable: true, value: 1024 });
    Object.defineProperty(el, "naturalHeight", { configurable: true, value: 1024 });
    act(() => el.dispatchEvent(new Event("load")));
    expect(dialog()?.textContent).toContain("gpt-image-1");
    expect(dialog()?.textContent).toContain("high");
  });

  it("drops model and quality when the image fails to decode (issue #672)", async () => {
    await mount();
    act(() =>
      openImageViewer(
        [{ src: PNG, mimeType: "image/png", label: "x", model: "gpt-image-1", quality: "high" }],
        0,
      ),
    );
    act(() => img()!.dispatchEvent(new Event("error")));
    expect(dialog()?.textContent).not.toContain("gpt-image-1");
    expect(dialog()?.textContent).not.toContain("high");
  });

  it("keeps the header text unchanged for plain images (issue #672 regression)", async () => {
    await mount();
    act(() => openImageViewer([{ src: PNG, mimeType: "image/png", label: "x" }], 0));
    expect(dialog()?.textContent).toContain("image/png");
    const el = img()!;
    Object.defineProperty(el, "naturalWidth", { configurable: true, value: 1600 });
    Object.defineProperty(el, "naturalHeight", { configurable: true, value: 900 });
    act(() => el.dispatchEvent(new Event("load")));
    expect(dialog()?.querySelector("header")?.textContent).toContain("image/png · 1600 × 900 px");
  });

  it("does not offer Mark up without a prompt to add to", async () => {
    await mount();
    act(() => openImageViewer(PAIR, 0));
    decode();
    expect(markUpButton()).toBeUndefined();
  });

  it("offers Mark up only once the shown image has decoded", async () => {
    await mount(vi.fn());
    act(() => openImageViewer([...PAIR, PAIR[1]!], 0));
    expect(markUpButton()).toBeUndefined();
    decode();
    expect(markUpButton()).toBeDefined();

    act(() => button("Next image")!.click());
    expect(markUpButton()).toBeUndefined();
    act(() => { img()!.dispatchEvent(new Event("error")); });
    expect(markUpButton()).toBeUndefined();

    // The third image repeats the second's src, so it must load on its own.
    const failedImage = img();
    act(() => button("Next image")!.click());
    expect(img()).not.toBe(failedImage);
    expect(dialog()?.textContent).not.toContain("This image could not be decoded");
    decode();
    expect(markUpButton()).toBeDefined();
  });

  it("cancelling the markup editor returns to the same image", async () => {
    const add = vi.fn();
    await mount(add);
    act(() => openImageViewer(PAIR, 0));
    act(() => button("Next image")!.click());
    decode();
    act(() => markUpButton()!.click());
    expect(sketchBase()).toBe("image/jpeg,BBAC");
    expect(dialog()).toBeNull();

    act(() => button("Cancel sketch")!.click());
    expect(sketchBase()).toBeUndefined();
    expect(img()?.getAttribute("src")).toBe(JPEG);
    expect(dialog()?.textContent).toContain("Image 2 of 2");
    expect(add).not.toHaveBeenCalled();
  });

  it("finishing adds to the prompt that was current when Mark up was pressed", async () => {
    const pressed = vi.fn();
    const later = vi.fn();
    await mount(pressed);
    act(() => openImageViewer(PAIR, 0));
    decode();
    act(() => markUpButton()!.click());
    act(() => root!.render(<ImageViewerHost onAddToPrompt={later} />));

    act(() => button("Finish sketch")!.click());
    expect(pressed).toHaveBeenCalledExactlyOnceWith(SKETCHED);
    expect(later).not.toHaveBeenCalled();
    expect(sketchBase()).toBeUndefined();
    expect(dialog()).toBeNull();
  });

  it("the close button closes it", async () => {
    await mount();
    act(() => openImageViewer([{ src: PNG, mimeType: "image/png", label: "x" }], 0));
    act(() => button("Close dialog")!.click());
    expect(dialog()).toBeNull();
  });
});
