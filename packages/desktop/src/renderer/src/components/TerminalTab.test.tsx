// @vitest-environment jsdom
import { act, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CollabTabView } from "../store/types";
import { TerminalTab } from "./TerminalTab";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => {
  const resumeDead = vi.fn();
  return {
    clearActiveDecoration: vi.fn(),
    clearDecorations: vi.fn(),
    clearSelection: vi.fn(),
    fit: vi.fn(),
    findNext: vi.fn(),
    findPrevious: vi.fn(),
    focus: vi.fn(),
    hasClipboardImage: vi.fn(() => false),
    hasClipboardDocument: vi.fn(() => false),
    onDidChangeResults: vi.fn(() => ({ dispose: vi.fn() })),
    ptyPasteImage: vi.fn(),
    ptyPasteDocument: vi.fn(),
    ptyResize: vi.fn(),
    ptyWrite: vi.fn(),
    write: vi.fn(),
    readClipboardImages: vi.fn(),
    readClipboardDocuments: vi.fn(),
    readImageFiles: vi.fn(),
    readDocumentFiles: vi.fn(),
    registerTermWriter: vi.fn((_tabId: string, cb: (data: Uint8Array) => void) => {
      mocks.termWriter = cb;
      return vi.fn();
    }),
    termWriter: null as ((data: Uint8Array) => void) | null,
    resumeDead,
    // Mutable stub state: tests flip `searchOpen` and notify the subscribed
    // components, the way the real store re-renders a memoized tab body
    // through its listener set (issue #867).
    store: {
      state: null,
      collab: {} as Record<string, CollabTabView>,
      exited: {} as Record<string, number>,
      listeners: new Set<() => void>(),
      searchOpen: {} as Record<string, boolean>,
      ptyRedrawRevision: {} as Record<string, number>,
      closeSearch: vi.fn(),
      openSettings: vi.fn(),
      openShareLive: vi.fn(),
      resumeDead,
    },
  };
});

vi.mock("@xterm/xterm", () => ({
  Terminal: class TerminalMock {
    cols = 80;
    rows = 24;
    options: Record<string, unknown>;

    constructor(options: Record<string, unknown>) {
      this.options = options;
    }

    open() {}
    loadAddon() {}
    onData() {
      return { dispose() {} };
    }
    write(d?: unknown) {
      if (d !== undefined) mocks.write(d);
    }
    refresh() {}
    dispose() {}
    focus() {
      mocks.focus();
    }
    clearSelection() {
      mocks.clearSelection();
    }
  },
}));
vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class FitAddonMock {
    fit = mocks.fit;
  },
}));
vi.mock("@xterm/addon-search", () => ({
  SearchAddon: class SearchAddonMock {
    findNext = mocks.findNext;
    findPrevious = mocks.findPrevious;
    clearDecorations = mocks.clearDecorations;
    clearActiveDecoration = mocks.clearActiveDecoration;
    onDidChangeResults = mocks.onDidChangeResults;
    dispose() {}
  },
}));
vi.mock("@xterm/addon-web-links", () => ({ WebLinksAddon: class WebLinksAddonMock {} }));
vi.mock("@xterm/addon-webgl", () => ({
  WebglAddon: class WebglAddonMock {
    onContextLoss() {}
    dispose() {}
  },
}));
vi.mock("@xterm/xterm/css/xterm.css", () => ({}));
vi.mock("../backend", () => ({
  backend: {
    ptyPasteImage: mocks.ptyPasteImage,
    ptyPasteDocument: mocks.ptyPasteDocument,
    ptyResize: mocks.ptyResize,
    ptyWrite: mocks.ptyWrite,
  },
}));
const EXPECTED_DOCUMENT_ACCEPT = vi.hoisted(
  () =>
    "image/*,application/pdf,video/mp4,video/webm,video/quicktime,audio/mpeg,audio/wav,audio/mp4,audio/ogg,audio/opus,audio/flac,audio/aac,audio/aiff,audio/x-ms-wma,.mp4,.webm,.mov,.mp3,.wav,.m4a,.ogg,.opus,.flac,.aac,.aiff,.aif,.wma",
);
vi.mock("../lib/clipboard-image", () => ({
  DOCUMENT_ACCEPT: EXPECTED_DOCUMENT_ACCEPT,
  hasClipboardImage: mocks.hasClipboardImage,
  hasClipboardDocument: mocks.hasClipboardDocument,
  readClipboardImages: mocks.readClipboardImages,
  readClipboardDocuments: mocks.readClipboardDocuments,
  readImageFiles: mocks.readImageFiles,
  readDocumentFiles: mocks.readDocumentFiles,
}));
const themeMock = vi.hoisted(() => ({
  id: "graphite",
  tokens: {
    "--color-copper": "#8a5a2b",
    "--color-copper-dim": "#6d4620",
    "--color-copper-wash": "#2a1d10",
  },
  term: {},
}));
vi.mock("../lib/themes", () => ({ useTheme: () => themeMock }));
vi.mock("../store", () => ({
  registerTermWriter: mocks.registerTermWriter,
  // A local tab: no owner and no instance (issue #416).
  findOwner: () => undefined,
  findInstance: () => undefined,
  // The real store's subscription semantics (issue #867): a mounted tab
  // re-renders only when the listener set fires with a changed selector
  // value — never because the test happened to call render() again.
  useStore: (
    selector: (state: {
      state: null;
      exited: Record<string, number>;
      searchOpen: Record<string, boolean>;
      ptyRedrawRevision: Record<string, number>;
      closeSearch: (tabId: string) => void;
      openSettings: () => void;
      resumeDead: () => void;
    }) => unknown,
  ) =>
    useSyncExternalStore(
      (onStoreChange) => {
        mocks.store.listeners.add(onStoreChange);
        return () => mocks.store.listeners.delete(onStoreChange);
      },
      () => selector(mocks.store),
    ),
}));

class ResizeObserverStub {
  observe() {}
  disconnect() {}
}
(globalThis as Record<string, unknown>).ResizeObserver = ResizeObserverStub;


const TAB = "tab-terminal";
const IMAGE_ONE = { type: "image" as const, data: "one", mimeType: "image/png" };
const IMAGE_TWO = { type: "image" as const, data: "two", mimeType: "image/jpeg" };
let root: Root | null = null;

function renderTerminal(): HTMLInputElement {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(<TerminalTab tabId={TAB} active />));
  return document.body.querySelector<HTMLInputElement>('input[type="file"]')!;
}

function choose(input: HTMLInputElement, files: File[], value: string): void {
  Object.defineProperty(input, "files", { configurable: true, value: files });
  Object.defineProperty(input, "value", { configurable: true, writable: true, value });
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.hasClipboardImage.mockReturnValue(false);
  mocks.hasClipboardDocument.mockReturnValue(false);
  mocks.ptyPasteImage.mockResolvedValue(undefined);
  mocks.ptyPasteDocument.mockResolvedValue(undefined);
  mocks.readDocumentFiles.mockResolvedValue({ documents: [], rejected: [] });
  mocks.readImageFiles.mockResolvedValue({ images: [], rejected: [] });
  mocks.store.exited = {};
  mocks.store.searchOpen = {};
  mocks.store.collab = {};
});

afterEach(() => {
  if (root !== null) act(() => root!.unmount());
  root = null;
  document.body.replaceChildren();
});

describe("TerminalTab focus", () => {
  it("focuses the terminal when it is or becomes the active tab (issue #126)", () => {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);

    // Mounted inactive: nothing steals focus from the currently active surface.
    act(() => root!.render(<TerminalTab tabId={TAB} active={false} />));
    expect(mocks.focus).not.toHaveBeenCalled();

    // A fresh spawn is active in the same commit; the post-mount refit focuses
    // once the xterm instance exists, so the first keystrokes land in it.
    act(() => root!.render(<TerminalTab tabId={TAB} active />));
    expect(mocks.focus).toHaveBeenCalledTimes(1);

    // Re-surfacing a hidden terminal focuses again; the effect only refires on
    // the false→true flip, so a same-instance re-render adds no stale focus.
    act(() => root!.render(<TerminalTab tabId={TAB} active={false} />));
    act(() => root!.render(<TerminalTab tabId={TAB} active />));
    expect(mocks.focus).toHaveBeenCalledTimes(2);
  });
});

describe("TerminalTab hidden-write buffering (issue #858)", () => {
  it("parses nothing while hidden and replays the backlog in order on reveal", () => {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    act(() => root!.render(<TerminalTab tabId={TAB} active={false} />));

    const chunk = (text: string): Uint8Array => new TextEncoder().encode(text);
    act(() => {
      mocks.termWriter!(chunk("hidden one"));
      mocks.termWriter!(chunk("hidden two"));
    });
    expect(mocks.write).not.toHaveBeenCalled();

    // Revealing parses the whole backlog before the terminal takes focus.
    act(() => root!.render(<TerminalTab tabId={TAB} active />));
    expect(mocks.write.mock.calls.map((call) => new TextDecoder().decode(call[0]))).toEqual([
      "hidden one",
      "hidden two",
    ]);

    // Once active, bytes write straight through.
    mocks.write.mockClear();
    act(() => {
      mocks.termWriter!(chunk("live"));
    });
    expect(mocks.write).toHaveBeenCalledTimes(1);
  });
});

describe("TerminalTab attachment picker", () => {
  it("delivers selected images serially in order and accepts the same file again", async () => {
    let releaseFirst!: () => void;
    const firstTransport = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    mocks.ptyPasteImage.mockImplementationOnce(() => firstTransport);
    mocks.readImageFiles
      .mockResolvedValueOnce({ images: [IMAGE_ONE, IMAGE_TWO], rejected: [] })
      .mockResolvedValueOnce({ images: [IMAGE_ONE], rejected: [] });

    const input = renderTerminal();
    expect(input.accept).toBe(EXPECTED_DOCUMENT_ACCEPT);
    expect(input.multiple).toBe(true);
    const openPicker = vi.spyOn(input, "click");
    act(() => {
      const button = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
        (candidate) => candidate.textContent?.trim() === "Attach files",
      )!;
      button.click();
    });
    expect(openPicker).toHaveBeenCalledOnce();

    const first = new File(["one"], "one.png", { type: "image/png" });
    const second = new File(["two"], "two.jpg", { type: "image/jpeg" });
    await act(async () => {
      choose(input, [first, second], "first-selection");
      await Promise.resolve();
    });

    expect(input.value).toBe("");
    expect(mocks.readImageFiles).toHaveBeenNthCalledWith(1, [first, second]);
    expect(mocks.ptyPasteImage).toHaveBeenCalledTimes(1);
    expect(mocks.ptyPasteImage).toHaveBeenNthCalledWith(1, TAB, IMAGE_ONE);

    await act(async () => {
      releaseFirst();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.ptyPasteImage).toHaveBeenCalledTimes(2);
    expect(mocks.ptyPasteImage).toHaveBeenNthCalledWith(2, TAB, IMAGE_TWO);

    await act(async () => {
      choose(input, [first], "same-file-selection");
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(input.value).toBe("");
    expect(mocks.readImageFiles).toHaveBeenNthCalledWith(2, [first]);
    expect(mocks.ptyPasteImage).toHaveBeenNthCalledWith(3, TAB, IMAGE_ONE);
  });

  it("surfaces a picker rejection without invoking image transport", async () => {
    mocks.readImageFiles.mockResolvedValueOnce({
      images: [],
      rejected: ["broken.png could not be read"],
    });
    const input = renderTerminal();
    const broken = new File(["broken"], "broken.png", { type: "image/png" });

    await act(async () => {
      choose(input, [broken], "rejected-selection");
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(input.value).toBe("");
    expect(document.body.textContent).toContain("broken.png could not be read");
    expect(mocks.ptyPasteImage).not.toHaveBeenCalled();
  });
});

describe("TerminalTab find (issue #270)", () => {
  function typeFindQuery(text: string): void {
    const input = document.body.querySelector<HTMLInputElement>(".find-bar-input")!;
    const setValue = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value",
    )!.set!;
    act(() => {
      setValue.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  // Flips the stub store and notifies subscribers, the way opening search
  // moves through the real store; memo means a bare re-render reaches nothing.
  function setSearchOpen(open: boolean): void {
    act(() => {
      mocks.store.searchOpen[TAB] = open;
      for (const listener of [...mocks.store.listeners]) listener();
    });
  }

  it("shows the find bar only while the store flag is set", () => {
    renderTerminal();
    expect(document.body.querySelector(".find-bar")).toBeNull();

    setSearchOpen(true);
    const bar = document.body.querySelector(".find-bar");
    expect(bar).not.toBeNull();
    expect(bar!.querySelector(".find-bar-input")).not.toBeNull();
  });

  it("searches the terminal with theme-drawn decorations as the query is typed", () => {
    renderTerminal();
    setSearchOpen(true);
    expect(mocks.findNext).not.toHaveBeenCalled();

    typeFindQuery("hello");
    expect(mocks.findNext).toHaveBeenCalledTimes(1);
    expect(mocks.findNext).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        caseSensitive: false,
        decorations: {
          matchBackground: "#2a1d10",
          matchBorder: "#6d4620",
          matchOverviewRuler: "#8a5a2b",
          activeMatchBackground: "#6d4620",
          activeMatchBorder: "#8a5a2b",
          activeMatchColorOverviewRuler: "#6d4620",
        },
      }),
    );
  });

  it("clears the search and refocuses the terminal when the bar closes", () => {
    renderTerminal();
    setSearchOpen(true);
    typeFindQuery("abc");
    expect(mocks.findNext).toHaveBeenCalled();

    mocks.clearDecorations.mockClear();
    mocks.clearActiveDecoration.mockClear();
    mocks.clearSelection.mockClear();
    mocks.focus.mockClear();
    setSearchOpen(false);
    expect(mocks.clearDecorations).toHaveBeenCalled();
    expect(mocks.clearActiveDecoration).toHaveBeenCalled();
    expect(mocks.clearSelection).toHaveBeenCalled();
    expect(mocks.focus).toHaveBeenCalled();
    expect(document.body.querySelector(".find-bar")).toBeNull();
  });
});

describe("TerminalTab Multiplayer entry (issue #686)", () => {
  const mount = (): void => {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    act(() => root!.render(<TerminalTab tabId={TAB} active />));
  };
  const cornerButton = (): HTMLButtonElement | undefined =>
    [...document.body.querySelectorAll<HTMLButtonElement>("button")]
      .find((b) => b.getAttribute("data-tip") === "Start Multiplayer from this terminal session");

  it("shows a Multiplayer button on a live terminal and opens the dialog", () => {
    mount();
    const button = [...document.body.querySelectorAll<HTMLButtonElement>("button")]
      .find((b) => b.textContent?.trim() === "Multiplayer");
    expect(button).toBeDefined();
    expect(button!.getAttribute("data-tip")).toBe("Start Multiplayer from this terminal session");
    act(() => button!.click());
    expect(mocks.store.openShareLive).toHaveBeenCalledWith(TAB);
  });

  it("hides the entry once the tab hosts a room: the chip owns the corner", () => {
    mocks.store.collab = {
      [TAB]: {
        kind: "sharing",
        state: {
          status: "full",
          generation: 1,
          participants: 0,
          relayConnected: true,
          inputRequired: false,
        },
      },
    };
    mount();
    expect(document.body.querySelector('[data-tip="Multiplayer — full access"]')).not.toBeNull();
    expect(cornerButton()).toBeUndefined();
  });

  it("shows no share entry while the process has exited", () => {
    mocks.store.exited = { [TAB]: 1 };
    mount();
    expect(cornerButton()).toBeUndefined();
  });
});
