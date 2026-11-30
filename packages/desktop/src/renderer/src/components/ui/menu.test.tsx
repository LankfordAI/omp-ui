// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Menu, MenuItem } from "./menu";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLDivElement | null = null;

function render(node: ReactNode): void {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(node));
}

afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = null;
  host = null;
  vi.useRealTimers();
});

const noop = () => {};
const active = () => document.activeElement?.textContent;
function press(key: string): void {
  act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })));
}

function fruitMenu(props: { autoFocus?: boolean } = {}) {
  return (
    <Menu label="Fruit" {...props}>
      <MenuItem onSelect={noop}>Apple</MenuItem>
      <MenuItem onSelect={noop} disabled>
        Apricot
      </MenuItem>
      <MenuItem onSelect={noop}>Banana</MenuItem>
      <MenuItem onSelect={noop}>Blueberry</MenuItem>
      <MenuItem onSelect={noop}>Cherry</MenuItem>
    </Menu>
  );
}

describe("Menu", () => {
  it("focuses the first enabled item on mount", () => {
    render(fruitMenu());
    expect(active()).toBe("Apple");
    expect(document.querySelector('[role="menu"]')?.getAttribute("aria-label")).toBe("Fruit");
  });

  it("leaves focus alone with autoFocus false", () => {
    render(
      <>
        <button type="button" id="outside">
          Outside
        </button>
        {fruitMenu({ autoFocus: false })}
      </>,
    );
    expect(document.activeElement).toBe(document.body);
  });

  it("moves with ArrowDown/ArrowUp, wraps, and skips disabled items", () => {
    render(fruitMenu());
    press("ArrowDown");
    expect(active()).toBe("Banana");
    press("ArrowUp");
    expect(active()).toBe("Apple");
    press("ArrowUp");
    expect(active()).toBe("Cherry");
    press("ArrowDown");
    expect(active()).toBe("Apple");
  });

  it("jumps with Home and End", () => {
    render(fruitMenu());
    press("End");
    expect(active()).toBe("Cherry");
    press("Home");
    expect(active()).toBe("Apple");
  });

  it("type-ahead focuses the next item starting with the typed letters", () => {
    vi.useFakeTimers();
    render(fruitMenu());
    press("b");
    expect(active()).toBe("Banana");
    press("b");
    expect(active()).toBe("Banana");
    vi.advanceTimersByTime(600);
    press("b");
    expect(active()).toBe("Blueberry");
    vi.advanceTimersByTime(600);
    press("b");
    press("l");
    expect(active()).toBe("Blueberry");
    vi.advanceTimersByTime(600);
    press("c");
    expect(active()).toBe("Cherry");
  });

  it("keeps a nested menu's keys away from the parent menu", () => {
    render(
      <Menu label="Parent">
        <MenuItem onSelect={noop}>One</MenuItem>
        <MenuItem onSelect={noop}>Two</MenuItem>
        <Menu label="Child" autoFocus={false}>
          <MenuItem onSelect={noop}>Inner A</MenuItem>
          <MenuItem onSelect={noop}>Inner B</MenuItem>
        </Menu>
      </Menu>,
    );
    act(() => (document.querySelector('[aria-label="Child"] [role="menuitem"]') as HTMLButtonElement).focus());
    press("ArrowDown");
    expect(active()).toBe("Inner B");
    press("ArrowDown");
    expect(active()).toBe("Inner A");
  });

  it("renders the hint as the row's last child", () => {
    render(
      <Menu>
        <MenuItem onSelect={noop} glyph={<span>G</span>} hint="Ctrl+Enter">
          Send
        </MenuItem>
      </Menu>,
    );
    expect(document.querySelector('[role="menuitem"]')?.lastElementChild?.textContent).toBe("Ctrl+Enter");
  });

  it("marks checked rows as menuitemcheckbox with aria-checked", () => {
    render(
      <Menu>
        <MenuItem onSelect={noop} checked>
          On
        </MenuItem>
        <MenuItem onSelect={noop} checked={false}>
          Off
        </MenuItem>
      </Menu>,
    );
    const rows = document.querySelectorAll('[role="menuitemcheckbox"]');
    expect(rows).toHaveLength(2);
    expect(rows[0]?.getAttribute("aria-checked")).toBe("true");
    expect(rows[1]?.getAttribute("aria-checked")).toBe("false");
  });

  it("selects on click and keeps disabled rows' tooltip", () => {
    const onSelect = vi.fn();
    render(
      <Menu>
        <MenuItem onSelect={onSelect}>Go</MenuItem>
        <MenuItem onSelect={noop} disabled title="Not now">
          Later
        </MenuItem>
      </Menu>,
    );
    act(() => (document.querySelector('[role="menuitem"]') as HTMLButtonElement).click());
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[role="menuitem"]:disabled')?.getAttribute("data-tip")).toBe("Not now");
  });
});
