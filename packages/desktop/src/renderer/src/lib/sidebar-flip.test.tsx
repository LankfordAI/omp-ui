// @vitest-environment jsdom
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SIDEBAR_ENTER_DURATION_MS,
  SIDEBAR_FLIP_BULK_THRESHOLD,
  SIDEBAR_FLIP_DURATION_MS,
  useSidebarRowFlip,
} from "./sidebar-flip";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

interface MockAnim {
  keyframes: Keyframe[];
  options: KeyframeAnimationOptions;
  cancel: ReturnType<typeof vi.fn>;
}

const proto = Element.prototype as unknown as {
  getAnimations?: () => unknown[];
  animate?: (keyframes: Keyframe[], options?: KeyframeAnimationOptions) => Animation;
};
const originalGetAnimations = proto.getAnimations;
const originalAnimate = proto.animate;
const originalMatchMedia = window.matchMedia;

let reducedMotion = false;
let calls: Map<string, MockAnim[]>;
let root: Root | null = null;
let host: HTMLDivElement | null = null;

function installBrowserMotionMocks(): void {
  calls = new Map();
  reducedMotion = false;
  window.matchMedia = vi.fn((query: string) => ({
    matches: query.includes("prefers-reduced-motion") ? reducedMotion : false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(() => false),
  })) as unknown as typeof window.matchMedia;
  proto.getAnimations = () => [];
  proto.animate = function mockAnimate(this: Element, keyframes: Keyframe[], options?: KeyframeAnimationOptions) {
    const key = this.getAttribute("data-sidebar-row-key") ?? "unknown";
    const cancel = vi.fn();
    const list = calls.get(key) ?? [];
    list.push({ keyframes, options: options ?? {}, cancel });
    calls.set(key, list);
    return {
      cancel,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as Animation;
  };
}

function setRect(el: HTMLElement, top: number, left = 0, height = 40, width = 240): void {
  el.getBoundingClientRect = () =>
    ({
      top,
      left,
      bottom: top + height,
      right: left + width,
      width,
      height,
      x: left,
      y: top,
      toJSON: () => ({}),
    }) as DOMRect;
}

function Harness({
  items,
  tops,
  scrollTop = 0,
  suppressToken = false,
}: {
  items: string[];
  tops: Record<string, number>;
  scrollTop?: number;
  suppressToken?: string | boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useSidebarRowFlip(ref, items.join(","), suppressToken);
  return (
    <div
      ref={(el) => {
        ref.current = el;
        if (el) setRect(el, 0, 0, 600, 260);
      }}
    >
      <div
        data-sidebar-scroller
        ref={(el) => {
          if (el) el.scrollTop = scrollTop;
        }}
      >
        {items.map((id) => (
          <div
            key={id}
            data-sidebar-row-key={id}
            ref={(el) => {
              if (el) setRect(el, tops[id] ?? 0);
            }}
          >
            {id}
          </div>
        ))}
      </div>
    </div>
  );
}

function renderHarness(
  items: string[],
  tops: Record<string, number>,
  scrollTop = 0,
  suppressToken: string | boolean = false,
): void {
  if (!host) {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  }
  act(() => root!.render(<Harness items={items} tops={tops} scrollTop={scrollTop} suppressToken={suppressToken} />));
}

beforeEach(() => {
  installBrowserMotionMocks();
});

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  host?.remove();
  host = null;
  if (originalGetAnimations === undefined) delete proto.getAnimations;
  else proto.getAnimations = originalGetAnimations;
  if (originalAnimate === undefined) delete proto.animate;
  else proto.animate = originalAnimate;
  window.matchMedia = originalMatchMedia;
});

describe("useSidebarRowFlip (#1427)", () => {
  it("skips initial mount, then animates moved rows and newly inserted rows with FLIP", () => {
    renderHarness(["a", "b"], { a: 10, b: 60 });
    expect(calls.size).toBe(0);

    // Insert "c" at the top, pushing "a" and "b" down by 50px.
    renderHarness(["c", "a", "b"], { c: 10, a: 60, b: 110 });

    const aCalls = calls.get("a") ?? [];
    expect(aCalls).toHaveLength(1);
    expect(aCalls[0]!.keyframes).toEqual([
      { transform: "translate3d(0px, -50px, 0)" },
      { transform: "translate3d(0, 0, 0)" },
    ]);
    expect(aCalls[0]!.options.duration).toBe(SIDEBAR_FLIP_DURATION_MS);

    const bCalls = calls.get("b") ?? [];
    expect(bCalls).toHaveLength(1);
    expect(bCalls[0]!.keyframes[0]).toEqual({ transform: "translate3d(0px, -50px, 0)" });

    const cCalls = calls.get("c") ?? [];
    expect(cCalls).toHaveLength(1);
    expect(cCalls[0]!.keyframes).toEqual([
      { opacity: 0, transform: "translate3d(0, -6px, 0)" },
      { opacity: 1, transform: "translate3d(0, 0, 0)" },
    ]);
    expect(cCalls[0]!.options.duration).toBe(SIDEBAR_ENTER_DURATION_MS);
  });

  it("compensates for scrollTop so scrolled stationary rows never fly spuriously", () => {
    renderHarness(["a", "b"], { a: 200, b: 250 }, 0);
    // User scrolls down 120px (visual tops drop by 120px), then "c" appears below.
    renderHarness(["a", "b", "c"], { a: 80, b: 130, c: 180 }, 120);
    expect(calls.get("a")).toBeUndefined();
    expect(calls.get("b")).toBeUndefined();
    expect(calls.get("c")).toHaveLength(1);
  });

  it("does not animate when prefers-reduced-motion is active", () => {
    reducedMotion = true;
    renderHarness(["a", "b"], { a: 10, b: 60 });
    renderHarness(["b", "a"], { b: 10, a: 60 });
    expect(calls.size).toBe(0);
  });

  it("skips WAAPI animations when suppressToken is true or changes, while updating measured positions", () => {
    renderHarness(["a", "b"], { a: 10, b: 60 }, 0, "open:none");
    renderHarness(["b", "a"], { b: 10, a: 60 }, 0, "activity:none");
    expect(calls.size).toBe(0);

    // Subsequent single-row move under the same token still animates from the newly captured positions.
    renderHarness(["a", "b"], { a: 10, b: 60 }, 0, "activity:none");
    expect(calls.get("a")).toHaveLength(1);
    expect(calls.get("b")).toHaveLength(1);
  });

  it("skips WAAPI animations when moved rows exceed SIDEBAR_FLIP_BULK_THRESHOLD (#1807)", () => {
    const count = SIDEBAR_FLIP_BULK_THRESHOLD + 2;
    const initial = Array.from({ length: count }, (_, i) => `r${i}`);
    const initialTops = Object.fromEntries(initial.map((id, i) => [id, i * 40]));
    const reversed = [...initial].reverse();
    const reversedTops = Object.fromEntries(reversed.map((id, i) => [id, i * 40]));

    renderHarness(initial, initialTops);
    renderHarness(reversed, reversedTops);
    expect(calls.size).toBe(0);
  });
});
