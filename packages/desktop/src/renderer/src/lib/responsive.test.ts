// @vitest-environment jsdom
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BOOK_POSTURE_QUERY,
  COMPACT_SHELL_QUERY,
  DOCKED_SIDEBAR_QUERY,
  REMOTE_DOCKED_QUERY,
  isRemoteSurface,
  useAppViewport,
  useBookSplitX,
  useCompactShell,
  useDockedSidebar,
  useRemoteDocked,
  useRemoteSurface,
} from "./responsive";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;

function mount(node: ReactNode): void {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(node));
}

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  document.body.replaceChildren();
  document.documentElement.style.removeProperty("--app-viewport-height");
  vi.restoreAllMocks();
  delete (window as { viewport?: unknown }).viewport;
  delete window.__ompAndroidViewport;
  vi.unstubAllGlobals();
});

describe("responsive viewport hooks", () => {
  it("tracks initial and changed compact media values", () => {
    let matches = true;
    const listeners = new Set<(event: MediaQueryListEvent) => void>();
    vi.stubGlobal("matchMedia", vi.fn((query: string) => ({
      media: query,
      get matches() { return matches; },
      addEventListener: (_: string, listener: (event: MediaQueryListEvent) => void) => listeners.add(listener),
      removeEventListener: (_: string, listener: (event: MediaQueryListEvent) => void) => listeners.delete(listener),
    })));
    const values: boolean[] = [];
    function Probe() { values.push(useCompactShell()); return null; }
    mount(createElement(Probe));
    expect(window.matchMedia).toHaveBeenCalledWith(COMPACT_SHELL_QUERY);
    expect(values.at(-1)).toBe(true);
    act(() => { matches = false; listeners.forEach((listener) => listener({ matches: false } as MediaQueryListEvent)); });
    expect(values.at(-1)).toBe(false);
  });

  it("supports legacy media listeners and cleans them up", () => {
    const addListener = vi.fn();
    const removeListener = vi.fn();
    vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addListener, removeListener })));
    function Probe() { useCompactShell(); return null; }
    mount(createElement(Probe));
    const listener = addListener.mock.calls[0]![0];
    act(() => root!.unmount());
    root = null;
    expect(removeListener).toHaveBeenCalledWith(listener);
  });

  it("writes visual viewport height on resize and removes it on cleanup", () => {
    const viewport = new EventTarget() as VisualViewport;
    Object.defineProperty(viewport, "height", { value: 640, writable: true });
    Object.defineProperty(window, "visualViewport", { value: viewport, configurable: true });
    function Probe() { useAppViewport(); return null; }
    mount(createElement(Probe));
    expect(document.documentElement.style.getPropertyValue("--app-viewport-height")).toBe("640px");
    (viewport as VisualViewport & { height: number }).height = 480;
    act(() => viewport.dispatchEvent(new Event("resize")));
    expect(document.documentElement.style.getPropertyValue("--app-viewport-height")).toBe("480px");
    act(() => root!.unmount());
    root = null;
    expect(document.documentElement.style.getPropertyValue("--app-viewport-height")).toBe("");
  });

  it("reports the book-posture split from the right segment", () => {
    let book = true;
    const listeners = new Set<(event: MediaQueryListEvent) => void>();
    vi.stubGlobal("matchMedia", vi.fn((query: string) => ({
      media: query,
      get matches() { return query === BOOK_POSTURE_QUERY && book; },
      addEventListener: (_: string, listener: (event: MediaQueryListEvent) => void) => { if (query === BOOK_POSTURE_QUERY) listeners.add(listener); },
      removeEventListener: (_: string, listener: (event: MediaQueryListEvent) => void) => listeners.delete(listener),
    })));
    const segments = { segments: [{ left: 0 }, { left: 369 }] as { left: number }[] };
    Object.defineProperty(window, "viewport", { configurable: true, value: segments });
    const values: (number | null)[] = [];
    function Probe() { values.push(useBookSplitX()); return null; }
    mount(createElement(Probe));
    expect(values.at(-1)).toBe(369);
    segments.segments = [{ left: 0 }, { left: 200 }, { left: 400 }];
    act(() => window.dispatchEvent(new Event("resize")));
    expect(values.at(-1)).toBeNull();
    segments.segments = [{ left: 0 }, { left: 369 }];
    act(() => window.dispatchEvent(new Event("resize")));
    expect(values.at(-1)).toBe(369);
    act(() => { book = false; listeners.forEach((listener) => listener({ matches: false } as MediaQueryListEvent)); });
    expect(values.at(-1)).toBeNull();
  });

  it("prefers native CSS geometry and explicit null over browser segments", () => {
    const listeners = new Set<(event: MediaQueryListEvent) => void>();
    vi.stubGlobal("matchMedia", vi.fn(() => ({
      matches: true,
      addEventListener: (_: string, listener: (event: MediaQueryListEvent) => void) => listeners.add(listener),
      removeEventListener: (_: string, listener: (event: MediaQueryListEvent) => void) => listeners.delete(listener),
    })));
    Object.defineProperty(window, "viewport", { configurable: true, value: { segments: [{ left: 0 }, { left: 369 }] } });
    window.__ompAndroidViewport = { bookSplitX: 412.5 };
    const values: (number | null)[] = [];
    function Probe() { values.push(useBookSplitX()); return null; }
    mount(createElement(Probe));
    expect(values.at(-1)).toBe(412.5);
    act(() => {
      window.__ompAndroidViewport = { bookSplitX: null };
      window.dispatchEvent(new Event("omp-android-viewport"));
    });
    expect(values.at(-1)).toBeNull();
    act(() => listeners.forEach((listener) => listener({ matches: true } as MediaQueryListEvent)));
    expect(values.at(-1)).toBeNull();
    act(() => {
      delete window.__ompAndroidViewport;
      window.dispatchEvent(new Event("resize"));
    });
    expect(values.at(-1)).toBe(369);
  });

  it("tracks native posture without matchMedia and cleans up both window listeners", () => {
    vi.stubGlobal("matchMedia", undefined);
    window.__ompAndroidViewport = { bookSplitX: null };
    const values: (number | null)[] = [];
    const remove = vi.spyOn(window, "removeEventListener");
    function Probe() { values.push(useBookSplitX()); return null; }
    mount(createElement(Probe));
    for (const value of [480, Number.NaN, Number.POSITIVE_INFINITY, -2, 0, 320.25]) {
      act(() => {
        window.__ompAndroidViewport = { bookSplitX: value };
        window.dispatchEvent(new Event("omp-android-viewport"));
      });
      expect(values.at(-1)).toBe(Number.isFinite(value) && value > 0 ? value : null);
    }
    act(() => {
      window.__ompAndroidViewport = { bookSplitX: 250 };
      window.dispatchEvent(new Event("resize"));
    });
    expect(values.at(-1)).toBe(250);
    act(() => root!.unmount());
    root = null;
    expect(remove).toHaveBeenCalledWith("omp-android-viewport", expect.any(Function));
    expect(remove).toHaveBeenCalledWith("resize", expect.any(Function));
    const renders = values.length;
    act(() => window.dispatchEvent(new Event("omp-android-viewport")));
    expect(values).toHaveLength(renders);
  });

  it("routes Android Fold8 Cover, Inner Landscape, Book Hinge, and wide web correctly", () => {
    const stubViewport = (width: number, height: number) => {
      vi.stubGlobal(
        "matchMedia",
        vi.fn((query: string) => ({
          matches:
            query === COMPACT_SHELL_QUERY
              ? width <= 899
              : query === DOCKED_SIDEBAR_QUERY
                ? width >= 600 && width <= 899 && height >= 600
                : query === REMOTE_DOCKED_QUERY
                  ? width >= 600 && height >= 600
                  : false,
          media: query,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        })),
      );
    };

    const readHooks = () => {
      let result = { remote: false, docked: false, remoteDocked: false, compact: false };
      function Probe() {
        result = {
          remote: useRemoteSurface(),
          docked: useDockedSidebar(),
          remoteDocked: useRemoteDocked(),
          compact: useCompactShell(),
        };
        return null;
      }
      mount(createElement(Probe));
      act(() => root!.unmount());
      root = null;
      return result;
    };

    // Android Cover (471x744)
    window.__ompAndroidViewport = { bookSplitX: null };
    stubViewport(471, 744);
    expect(isRemoteSurface()).toBe(true);
    expect(readHooks()).toEqual({ remote: true, docked: false, remoteDocked: false, compact: true });

    // Android Fold8 Inner Landscape (970x732) — wider than 899px compact cap, still remote & docked
    window.__ompAndroidViewport = { bookSplitX: null };
    stubViewport(970, 732);
    expect(isRemoteSurface()).toBe(true);
    expect(readHooks()).toEqual({ remote: true, docked: true, remoteDocked: true, compact: false });

    // Android Book Hinge (bookSplitX: 485)
    window.__ompAndroidViewport = { bookSplitX: 485 };
    stubViewport(550, 732);
    expect(isRemoteSurface()).toBe(true);
    expect(readHooks()).toEqual({ remote: true, docked: true, remoteDocked: true, compact: true });

    // Narrow remote web client (471x744, served via main.web.tsx)
    delete window.__ompAndroidViewport;
    (window as Window & { __ompRemoteWebClient?: boolean }).__ompRemoteWebClient = true;
    stubViewport(471, 744);
    expect(isRemoteSurface()).toBe(true);
    expect(readHooks()).toEqual({ remote: true, docked: false, remoteDocked: false, compact: true });

    // Wide web browser (1280x800, not Android)
    stubViewport(1280, 800);
    expect(isRemoteSurface()).toBe(false);
    expect(readHooks()).toEqual({ remote: false, docked: false, remoteDocked: true, compact: false });

    // Narrow non-remote desktop window (700x700)
    delete (window as Window & { __ompRemoteWebClient?: boolean }).__ompRemoteWebClient;
    stubViewport(700, 700);
    expect(isRemoteSurface()).toBe(false);
    expect(readHooks()).toEqual({ remote: false, docked: true, remoteDocked: true, compact: true });
  });
});
