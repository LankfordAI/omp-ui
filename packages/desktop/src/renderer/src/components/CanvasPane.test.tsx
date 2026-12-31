// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { BLANK_SKETCH, type SketchDoc } from "@omp-ui/core/sketch";
import type { SharedSketchSummary } from "@omp-ui/core/native-share-sketches";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { h } from "../test/store-harness";
import { backendState as makeBackendState } from "../test/fixtures";
import { CanvasPane } from "./CanvasPane";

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

/** Opens a private blank sheet through the store and returns its id. */
const openBlankCanvas = (): string => {
  act(() => h.useStore.getState().openCanvas(TAB));
  const selected = h.useStore.getState().canvasByTab[TAB]?.selected;
  return selected?.kind === "private" ? selected.id : "";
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

describe("CanvasPane", () => {
  it("opens a private canvas through the store, toggles Focus, and returns to Beside", () => {
    const host = document.createElement("div");
    document.body.append(host);

    mount(host, <CanvasPane tabId={TAB} placement="beside" splitWidth={680} />);

    openBlankCanvas();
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
    mount(host, <CanvasPane tabId={TAB} placement="beside" splitWidth={680} />);
    const id = openBlankCanvas();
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
    const blankView = {
      ...SHARED_SUMMARY,
      epoch: "epoch-1",
      revision: 0,
      hasBase: false,
      accepted: BLANK_DOC,
      pending: [],
      session: { doc: BLANK_DOC, undo: [], redo: [] },
    };
    h.mockBackend.sharedSketchOpen.mockResolvedValue({
      ...SHARED_SUMMARY,
      ...BLANK_DOC,
      epoch: "epoch-1",
      revision: 0,
      hasBase: false,
    });
    const host = document.createElement("div");
    document.body.append(host);
    act(() => {
      h.useStore.setState({
        sharedSketchesByTab: { [TAB]: [SHARED_SUMMARY] },
        sharedSketchViews: { [SHARED_ID]: blankView },
      });
      h.useStore.getState().openCanvas(TAB, { kind: "shared", id: SHARED_ID });
    });
    mount(host, <CanvasPane tabId={TAB} placement="beside" splitWidth={680} />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    act(() => {
      host.querySelector<HTMLButtonElement>('header button[aria-haspopup="dialog"]')!.click();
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

    // Isolate the switcher preview from the selected pane's own sheet loader.
    act(() => {
      h.useStore.setState({
        sharedSketchViews: {},
        sharedSketchPreviewTick: { [SHARED_ID]: 1 },
      });
    });
    h.mockBackend.sharedSketchOpen.mockClear();
    h.mockBackend.sharedSketchBase.mockClear();

    // A shared summary with a required base whose backend returns null falls back to "Image".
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

    // Even when a live view arrives for the same sheet with hasBase: true, keep
    // the cached preview failure. The selected pane separately loads its base.
    h.mockBackend.sharedSketchBase.mockClear();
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

describe("CanvasPane agent access on a shared sheet", () => {
  const open = async (guest: boolean, level: "off" | "view" | "edit", guestCanDraw = false): Promise<HTMLElement> => {
    const access = { level, effectiveLevel: level, blockedReason: null, generation: "rt:1" };
    h.mockBackend.sharedSketchAgentAccess.mockResolvedValue(access);
    h.mockBackend.sharedSketchOpen.mockResolvedValue({ ...SHARED_SUMMARY, ...BLANK_DOC, epoch: "e", revision: 0, hasBase: false });
    h.useStore.setState({
      state: guest ? ({ guestSession: { role: "participant" } } as never) : null,
      sharedSketchesByTab: { [TAB]: [SHARED_SUMMARY] },
      sharedSketchAgentAccessByTab: { [TAB]: access },
      canvasByTab: { [TAB]: { selected: { kind: "shared", id: SHARED_ID }, layout: "beside" } },
    });
    const host = document.createElement("div");
    document.body.append(host);
    mount(host, <CanvasPane tabId={TAB} placement="beside" guestCanDraw={guestCanDraw} />);
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
    return host;
  };
  const control = (host: HTMLElement) => host.querySelector('[role="group"][aria-label^="Agent access"]');
  const sendButton = (host: HTMLElement) =>
    [...host.querySelectorAll("button")].find((button) => button.textContent === "Send to agent");

  afterEach(() => h.useStore.setState({ state: null }));

  it("gives the host the control, and guests only the level", async () => {
    const host = await open(false, "edit");
    expect(control(host)).not.toBeNull();
    act(() => root!.unmount());
    root = null;
    const guest = await open(true, "edit", true);
    expect(control(guest)).toBeNull();
    expect(guest.textContent).toContain("Agent: Edit");
  });

  it("offers Send to agent to people who can draw, while the agent has access", async () => {
    expect(sendButton(await open(true, "view", true))).toBeDefined();
    act(() => root!.unmount());
    root = null;
    expect(sendButton(await open(true, "view", false))).toBeUndefined();
    act(() => root!.unmount());
    root = null;
    expect(sendButton(await open(false, "off"))).toBeUndefined();
  });
});

describe("CanvasPane image paste", () => {
  const PNG_BYTES = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

  function makePasteEvent(files: File[], kind: "file" | "string" = "file", type = "image/png"): Event {
    const event = new Event("paste", { bubbles: true, cancelable: true }) as Event & {
      clipboardData: DataTransfer;
    };
    event.clipboardData = {
      items: files.map((file) => ({
        kind,
        type: file.type || type,
        getAsFile: () => (kind === "file" ? file : null),
      })),
      files: [],
    } as unknown as DataTransfer;
    return event;
  }

  function makeImageFile(name: string, type = "image/png", bytes = PNG_BYTES): File {
    return {
      name,
      type,
      size: bytes.byteLength,
      arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    } as unknown as File;
  }

  let originalImage: typeof Image;

  beforeEach(() => {
    originalImage = globalThis.Image;
    class FakeImage {
      naturalWidth = 640;
      naturalHeight = 320;
      width = 640;
      height = 320;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      private listeners = new Map<string, (() => void)[]>();
      addEventListener(type: string, cb: () => void) {
        const list = this.listeners.get(type) ?? [];
        list.push(cb);
        this.listeners.set(type, list);
      }
      removeEventListener(type: string, cb: () => void) {
        const list = this.listeners.get(type);
        if (!list) return;
        this.listeners.set(
          type,
          list.filter((item) => item !== cb),
        );
      }
      decode() {
        return Promise.resolve();
      }
      set src(_value: string) {
        queueMicrotask(() => {
          this.onload?.();
          for (const cb of this.listeners.get("load") ?? []) cb();
        });
      }
    }
    globalThis.Image = FakeImage as unknown as typeof Image;
  });

  afterEach(() => {
    globalThis.Image = originalImage;
    h.useStore.setState({ state: null });
  });

  it("focuses the drawing surface on open, shows untouched blank hint, and pastes an image into it", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const id = openBlankCanvas();
    mount(host, <CanvasPane tabId={TAB} placement="beside" />);

    expect(host.textContent).toContain("Draw or paste an image");
    const surface = host.querySelector<HTMLElement>('[aria-label="Canvas"], [tabindex="-1"]');
    expect(surface).not.toBeNull();

    const pasteTarget = host.querySelector("aside")!;
    pasteTarget.focus();
    const event = makePasteEvent([makeImageFile("shot.png")]);
    await act(async () => {
      pasteTarget.dispatchEvent(event);
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(event.defaultPrevented).toBe(true);
    expect(host.querySelector('[role="alert"]')?.textContent ?? null).toBeNull();
    const sheets = h.useStore.getState().privateSheetsByTab[TAB]!;
    expect(sheets).toHaveLength(1);
    expect(sheets[0]!.id).toBe(id);
    expect(sheets[0]!.base).not.toBeNull();
    expect(h.useStore.getState().canvasDraftTargetByTab[TAB]).toBeUndefined();
    expect(host.textContent).toContain("Only you · This window");
  });

  it("ignores paste when target is editable or when user is a guest", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    openBlankCanvas();
    mount(host, <CanvasPane tabId={TAB} placement="beside" />);

    const aside = host.querySelector("aside")!;
    const input = document.createElement("input");
    aside.appendChild(input);
    input.focus();

    const editableEvent = makePasteEvent([makeImageFile("shot.png")]);
    await act(async () => {
      input.dispatchEvent(editableEvent);
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(editableEvent.defaultPrevented).toBe(false);
    expect(h.useStore.getState().privateSheetsByTab[TAB]![0]!.base).toBeNull();

    act(() => {
      h.useStore.setState({ state: { guestSession: { role: "participant" } } as never });
    });
    aside.focus();
    const guestEvent = makePasteEvent([makeImageFile("shot.png")]);
    await act(async () => {
      aside.dispatchEvent(guestEvent);
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(guestEvent.defaultPrevented).toBe(false);
    expect(h.useStore.getState().privateSheetsByTab[TAB]![0]!.base).toBeNull();
  });

  it("shows a dismissible error when image decoding fails without affecting the canvas", async () => {
    class BrokenImage {
      naturalWidth = 0;
      naturalHeight = 0;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => this.onerror?.());
      }
    }
    globalThis.Image = BrokenImage as unknown as typeof Image;

    const host = document.createElement("div");
    document.body.appendChild(host);
    openBlankCanvas();
    mount(host, <CanvasPane tabId={TAB} placement="beside" />);

    const aside = host.querySelector("aside")!;
    aside.focus();
    await act(async () => {
      aside.dispatchEvent(makePasteEvent([makeImageFile("bad.png")]));
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    const alert = host.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("Could not open this image. Try a PNG or JPEG.");
    expect(h.useStore.getState().privateSheetsByTab[TAB]![0]!.base).toBeNull();

    const dismiss = host.querySelector<HTMLButtonElement>('button[aria-label="Dismiss paste error"]');
    expect(dismiss).not.toBeNull();
    act(() => dismiss!.click());
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });
});
