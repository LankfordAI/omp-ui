// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { BLANK_SKETCH, type SketchDoc } from "@omp-ui/core/sketch";
import type { SharedSketchSummary } from "@omp-ui/core/native-share-sketches";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { h } from "../test/store-harness";
import { backendState as makeBackendState } from "../test/fixtures";
import { CanvasPane } from "./CanvasPane";
import { CanvasLauncher } from "./CanvasLauncher";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as Record<string, unknown>).ResizeObserver = class {
  observe() {}
  disconnect() {}
};

const TAB = "tab-canvas";
const PNG_BASE = { type: "image", data: "AAAB", mimeType: "image/png" } as const;
const SHARED_ID = "shared-canvas-1";
const SHARED_SUMMARY: SharedSketchSummary = {
  sketchId: SHARED_ID,
  tabId: TAB,
  number: 1,
  title: "Shared sheet",
};
const BLANK_DOC: SketchDoc = { ...BLANK_SKETCH, items: [] };

let root: Root | null = null;

const mount = (host: HTMLElement, node: React.ReactNode): void => {
  root = createRoot(host);
  act(() => root!.render(node));
};

const colorButtons = (host: HTMLElement): HTMLButtonElement[] =>
  [...host.querySelectorAll<HTMLButtonElement>('[role="group"][aria-label="Color"] button')];

const buttonByLabel = (host: HTMLElement, label: string): HTMLButtonElement =>
  host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;

const pointer = (type: string, x: number, y: number): PointerEvent => {
  const event = new Event(type, { bubbles: true }) as PointerEvent;
  Object.assign(event, { isPrimary: true, button: 0, pointerId: 1, clientX: x, clientY: y });
  event.getCoalescedEvents = () => [];
  return event;
};

/** Loads a private blank sheet through the launcher and returns its id. */
const openBlankCanvas = (host: HTMLElement): string => {
  act(() => buttonByLabel(host, "Canvas").click());
  return h.useStore.getState().canvasByTab[TAB]?.selected?.kind === "private"
    ? (h.useStore.getState().canvasByTab[TAB]?.selected as { id: string }).id
    : "";
};

beforeEach(() => {
  h.useStore.setState({
    canvasByTab: {},
    canvasPaneWidth: null,
    privateSheetsByTab: {},
    sharedSketchesByTab: {},
    sharedSketchViews: {},
    sharedSketchErrors: {},
    sharedSketchPointers: {},
    sharedSketchActivityByTab: {},
    sharedSketchPreviewTick: {},
    reviewComposerReady: { [TAB]: true },
  });
  vi.restoreAllMocks();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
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

    mount(
      host,
      <div>
        <CanvasLauncher tabId={TAB} />
        <CanvasPane tabId={TAB} placement="beside" splitWidth={680} />
      </div>,
    );

    const btn = buttonByLabel(host, "Canvas");
    expect(btn).toBeTruthy();

    act(() => btn.click());
    expect(h.useStore.getState().canvasByTab[TAB]?.layout).toBe("beside");
    expect(h.useStore.getState().canvasByTab[TAB]?.selected?.kind).toBe("private");
    expect(host.textContent).toContain("Only you · This window");

    act(() => buttonByLabel(host, "Focus canvas").click());
    expect(h.useStore.getState().canvasByTab[TAB]?.layout).toBe("focus");

    act(() => buttonByLabel(host, "Return to Beside").click());
    expect(h.useStore.getState().canvasByTab[TAB]?.layout).toBe("beside");
  });

  it("resizes from its edge beside the transcript, and only there", () => {
    h.useStore.setState({ canvasByTab: { [TAB]: { selected: null, layout: "beside" } } });
    const host = document.createElement("div");
    document.body.append(host);
    const pane = (placement: "beside" | "narrow" | "focus") => (
      <CanvasPane tabId={TAB} placement={placement} splitWidth={680} splitMax={1200} />
    );
    mount(host, pane("beside"));
    const handle = () => host.querySelector<HTMLElement>('[role="separator"][aria-label="Resize canvas"]');
    const press = (key: string) =>
      act(() => void handle()!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })));

    press("ArrowRight");
    expect(h.useStore.getState().canvasPaneWidth).toBe(696);
    press("End");
    expect(h.useStore.getState().canvasPaneWidth).toBe(1200);

    for (const placement of ["focus", "narrow"] as const) {
      act(() => root!.render(pane(placement)));
      expect(handle()).toBeNull();
    }
  });

  it("forgets a drag whose handle unmounted before it ended", () => {
    h.useStore.setState({ canvasByTab: { [TAB]: { selected: null, layout: "beside" } } });
    const host = document.createElement("div");
    document.body.append(host);
    const beside = <CanvasPane tabId={TAB} placement="beside" splitWidth={680} splitMax={1200} />;
    mount(host, beside);
    const handle = () => host.querySelector<HTMLElement>('[aria-label="Resize canvas"]')!;
    handle().setPointerCapture = () => {};
    act(() => void handle().dispatchEvent(new MouseEvent("pointerdown", { clientX: 500, bubbles: true })));
    act(() => void handle().dispatchEvent(new MouseEvent("pointermove", { clientX: 400, bubbles: true })));
    expect(handle().getAttribute("aria-valuenow")).toBe("780");

    act(() => root!.render(<CanvasPane tabId={TAB} placement="narrow" />));
    act(() => root!.render(beside));
    expect(handle().getAttribute("aria-valuenow")).toBe("680");
    expect(h.useStore.getState().canvasPaneWidth).toBeNull();
  });

  it("shows guest empty state when no shared canvas exists", () => {
    h.useStore.setState({
      state: { ...(h.useStore.getState().state ?? {}), guestSession: { role: "viewer" } } as never,
      canvasByTab: { [TAB]: { selected: null, layout: "beside" } },
    });
    const host = document.createElement("div");
    document.body.append(host);

    mount(host, <CanvasPane tabId={TAB} placement="beside" guestCanDraw={false} />);

    expect(host.textContent).toContain("The host hasn’t shared a canvas yet.");
  });

  it("shows Soft white pressed with accent choices on a blank sheet and stores ink on draw, undo and redo", () => {
    const host = document.createElement("div");
    document.body.append(host);
    mount(
      host,
      <div>
        <CanvasLauncher tabId={TAB} />
        <CanvasPane tabId={TAB} placement="beside" splitWidth={680} />
      </div>,
    );
    const id = openBlankCanvas(host);
    const sheet = () => (h.useStore.getState().privateSheetsByTab[TAB] ?? []).find((s) => s.id === id)!;

    const colors = colorButtons(host);
    expect(colors.map((b) => b.getAttribute("aria-label"))).toEqual([
      "Soft white",
      "Red",
      "Orange",
      "Green",
      "Blue",
    ]);
    expect(colors[0]?.getAttribute("aria-pressed")).toBe("true");
    expect(colors.map((b) => b.querySelector("span")?.getAttribute("style"))).toEqual([
      "background-color: rgb(236, 235, 229);",
      "background-color: rgb(255, 128, 137);",
      "background-color: rgb(255, 182, 110);",
      "background-color: rgb(130, 217, 164);",
      "background-color: rgb(140, 188, 255);",
    ]);
    // Guide layer alone never enables Save image or prompt attachment.
    expect(host.textContent).not.toContain("Save image");
    const promptButton = [...host.querySelectorAll<HTMLButtonElement>("footer button")].find((b) =>
      b.textContent?.includes("Add to prompt"),
    )!;
    expect(promptButton.disabled).toBe(true);

    const area = host.querySelector<HTMLCanvasElement>('canvas[aria-label="Drawing area"]')!;
    vi.spyOn(area, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 500));
    act(() => {
      area.dispatchEvent(pointer("pointerdown", 100, 100));
      area.dispatchEvent(pointer("pointermove", 120, 120));
      area.dispatchEvent(pointer("pointerup", 120, 120));
    });
    expect(sheet().session.doc.items).toHaveLength(1);
    expect(sheet().session.doc.items[0]?.color).toBe("ink");
    expect(host.textContent).toContain("Save image");

    const byText = (label: string): HTMLButtonElement =>
      [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === label)!;
    act(() => byText("Undo").click());
    expect(sheet().session.doc.items).toHaveLength(0);
    act(() => byText("Redo").click());
    expect(sheet().session.doc.items).toHaveLength(1);
    expect(sheet().session.doc.items[0]?.color).toBe("ink");
  });

  it("keeps the image palette and selectable Red, Black and White on an image-backed sheet", async () => {
    HTMLImageElement.prototype.decode = async () => {};
    Object.defineProperty(HTMLImageElement.prototype, "naturalWidth", { configurable: true, value: 200 });
    Object.defineProperty(HTMLImageElement.prototype, "naturalHeight", { configurable: true, value: 100 });

    await act(async () => {
      const sheet = await h.useStore.getState().newPrivateCanvas(TAB, PNG_BASE);
      expect(sheet.base).toEqual(PNG_BASE);
      expect(sheet.session.doc.width).toBe(200);
    });

    const host = document.createElement("div");
    document.body.append(host);
    mount(host, <CanvasPane tabId={TAB} placement="beside" splitWidth={680} />);

    // The pane decodes the base async; wait for the picture to gate the surface.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(colorButtons(host).map((b) => b.getAttribute("aria-label"))).toEqual([
      "Black",
      "White",
      "Red",
      "Orange",
      "Green",
      "Blue",
    ]);
    expect(buttonByLabel(host, "Red").getAttribute("aria-pressed")).toBe("true");
    expect(buttonByLabel(host, "Black")).toBeTruthy();
    expect(buttonByLabel(host, "White")).toBeTruthy();
  });

  it("shows dot paper for a true blank shared preview and the Image fallback for a missing required base", async () => {
    const baseState = makeBackendState({ nativeSharingEnabled: true });
    h.useStore.setState({
      state: {
        ...baseState,
        projects: [
          {
            ...baseState.projects[0]!,
            groups: [],
            sessions: [{ tabId: TAB, mode: "rpc-ui", private: false, chat: false, movedTo: null, settledAtMs: null, live: "live" }],
          },
        ],
      } as never,
      tabs: [{ tabId: TAB, mode: "rpc-ui", instanceId: null } as never],
      remote: { ...h.useStore.getState().remote, status: "listening" },
    });
    h.mockBackend.sharedSketchList.mockResolvedValue([SHARED_SUMMARY]);
    const host = document.createElement("div");
    document.body.append(host);
    mount(
      host,
      <div>
        <CanvasLauncher tabId={TAB} />
        <CanvasPane tabId={TAB} placement="beside" splitWidth={680} />
      </div>,
    );
    const blankView = {
      ...SHARED_SUMMARY,
      epoch: "epoch-1",
      revision: 0,
      hasBase: false,
      accepted: BLANK_DOC,
      pending: [],
      session: { doc: BLANK_DOC, undo: [], redo: [] },
    };
    act(() => {
      h.useStore.setState({
        sharedSketchesByTab: { [TAB]: [SHARED_SUMMARY] },
        sharedSketchViews: { [SHARED_ID]: blankView },
      });
      host.querySelector<HTMLButtonElement>('button[title="Switch or create canvas"]')!.click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const previews = [...host.querySelectorAll<HTMLCanvasElement>("canvas")].filter(
      (c) => c.getAttribute("aria-label") !== "Drawing area",
    );
    expect(previews.length).toBeGreaterThan(0);
    const previewBackground = previews[0]!.style.background;
    expect(previewBackground).toContain("rgb(25, 27, 32)");
    expect(previewBackground).toContain("radial-gradient");
    expect(previewBackground).toContain("8px 8px");
    expect(host.textContent).not.toContain("Image");

    // A shared summary with a required base whose backend returns null falls back to "Image".
    h.useStore.setState({ sharedSketchViews: {}, sharedSketchPreviewTick: { [SHARED_ID]: 1 } });
    h.mockBackend.sharedSketchOpen.mockResolvedValue({ ...BLANK_SKETCH, hasBase: true, items: [], epoch: "epoch-1", revision: 0 });
    h.mockBackend.sharedSketchBase.mockResolvedValue(null);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(host.textContent).toContain("Image");
    expect(h.mockBackend.sharedSketchBase).toHaveBeenCalledTimes(1);

    // Subsequent preview ticks reuse the cached unavailable result instead of re-fetching.
    act(() => {
      h.useStore.setState({ sharedSketchPreviewTick: { [SHARED_ID]: 2 } });
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(host.textContent).toContain("Image");
    expect(h.mockBackend.sharedSketchBase).toHaveBeenCalledTimes(1);
    expect(h.mockBackend.sharedSketchOpen).toHaveBeenCalledTimes(1);

    // Even when a live view arrives for the same sheet with hasBase: true, keep the cached failure.
    act(() => {
      h.useStore.setState({
        sharedSketchViews: { [SHARED_ID]: { ...blankView, hasBase: true } },
        sharedSketchPreviewTick: { [SHARED_ID]: 3 },
      });
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(host.textContent).toContain("Image");
    expect(h.mockBackend.sharedSketchBase).toHaveBeenCalledTimes(1);
  });
});
