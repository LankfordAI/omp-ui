// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipLayer, tipProps } from "./tooltip";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLDivElement | null = null;

function stubHover(matches: boolean): void {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: matches && query === "(hover: hover)", media: query, addEventListener() {}, removeEventListener() {} }));
}

function mount(): { a: HTMLButtonElement; b: HTMLButtonElement; labelled: HTMLButtonElement } {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <>
        <button type="button" id="a" {...tipProps("Settings", "Ctrl+,")}>A</button>
        <button type="button" id="b" {...tipProps("Second")}>B</button>
        <button type="button" id="labelled" aria-label="Same" {...tipProps("Same")}>C</button>
        <TooltipLayer />
      </>,
    ),
  );
  return {
    a: document.getElementById("a") as HTMLButtonElement,
    b: document.getElementById("b") as HTMLButtonElement,
    labelled: document.getElementById("labelled") as HTMLButtonElement,
  };
}

const tooltip = () => document.getElementById("omp-tooltip");
const over = (el: Element) => act(() => void el.dispatchEvent(new MouseEvent("pointerover", { bubbles: true })));
const out = (el: Element, to: Element | null = document.body) =>
  act(() => void el.dispatchEvent(new MouseEvent("pointerout", { bubbles: true, relatedTarget: to })));
const advance = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

beforeEach(() => {
  vi.useFakeTimers();
  stubHover(true);
});

afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = null;
  host = null;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("tipProps", () => {
  it("yields no attributes for empty text and omits empty keys", () => {
    expect(tipProps(undefined)).toEqual({});
    expect(tipProps("")).toEqual({});
    expect(tipProps("Hi", "")).toEqual({ "data-tip": "Hi" });
    expect(tipProps("Hi", "Ctrl+K")).toEqual({ "data-tip": "Hi", "data-tip-keys": "Ctrl+K" });
  });
});

describe("TooltipLayer", () => {
  it("shows after the hover delay with the shortcut keycap", () => {
    const { a } = mount();
    over(a);
    advance(499);
    expect(tooltip()).toBeNull();
    advance(1);
    expect(tooltip()?.textContent).toBe("SettingsCtrl+,");
    expect(tooltip()?.getAttribute("role")).toBe("tooltip");
  });

  it("shows the next tooltip at once inside the warm window after a hide", () => {
    const { a, b } = mount();
    over(a);
    advance(500);
    out(a, b);
    over(b);
    advance(0);
    expect(tooltip()?.textContent).toBe("Second");
  });

  it("waits the full delay again once the warm window has passed", () => {
    const { a, b } = mount();
    over(a);
    advance(500);
    out(a);
    advance(400);
    over(b);
    advance(0);
    expect(tooltip()).toBeNull();
    advance(500);
    expect(tooltip()?.textContent).toBe("Second");
  });

  it("hides on pointerdown and on Escape", () => {
    const { a } = mount();
    over(a);
    advance(500);
    act(() => void document.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true })));
    expect(tooltip()).toBeNull();

    over(document.getElementById("b")!);
    advance(500);
    expect(tooltip()).not.toBeNull();
    act(() => void document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(tooltip()).toBeNull();
  });

  it("shows immediately on keyboard focus but not on pointer focus", () => {
    const { a, b } = mount();
    act(() => void document.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true })));
    act(() => a.focus());
    expect(tooltip()).toBeNull();

    act(() => void document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true })));
    act(() => b.focus());
    expect(tooltip()?.textContent).toBe("Second");
  });

  it("renders nothing on devices without hover", () => {
    stubHover(false);
    const { a } = mount();
    over(a);
    advance(1000);
    expect(tooltip()).toBeNull();
  });

  it("describes the trigger only when the text adds to its accessible name, and cleans up on hide", () => {
    const { a, labelled } = mount();
    over(a);
    advance(500);
    expect(a.getAttribute("aria-describedby")).toBe("omp-tooltip");
    out(a);
    expect(a.hasAttribute("aria-describedby")).toBe(false);

    over(labelled);
    advance(500);
    expect(tooltip()?.textContent).toBe("Same");
    expect(labelled.hasAttribute("aria-describedby")).toBe(false);
  });
});
