// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OmpSettingEntry, OmpSettingValue } from "@omp-ui/core/types";
import {
  DISPLAY_USAGE_ENABLED_KEY,
  DISPLAY_USAGE_ITEMS_KEY,
} from "@omp-ui/core/omp-settings-keys";
import { backendState } from "../../test/fixtures";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
HTMLElement.prototype.scrollIntoView = vi.fn();
// Dynamic import is required because store.ts captures window.ompBackend at module evaluation.
Object.assign(window, { ompBackend: {} });
const { useStore } = await import("../../store");
const { UsageDisplaySection } = await import("./UsageDisplaySection");

function boolEntry(
  value: boolean,
  globalValue: boolean = value,
): OmpSettingEntry {
  return {
    key: DISPLAY_USAGE_ENABLED_KEY,
    type: "boolean",
    description: "Show usage lines",
    value,
    globalValue,
    options: null,
    layer: "default",
  };
}

function itemsEntry(
  value: OmpSettingValue,
  globalValue: OmpSettingValue = value,
  type: OmpSettingEntry["type"] = "array",
): OmpSettingEntry {
  return {
    key: DISPLAY_USAGE_ITEMS_KEY,
    type,
    description: "Usage line items",
    value,
    globalValue,
    options: null,
    layer: value === globalValue ? "default" : "project",
  };
}

let root: Root | null = null;

function mount(
  enabledEntry: OmpSettingEntry | undefined,
  items: OmpSettingEntry | undefined,
  commit = vi.fn(),
): HTMLDivElement {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <UsageDisplaySection
        enabledEntry={enabledEntry}
        itemsEntry={items}
        pendingKey={null}
        commit={commit}
      />,
    ),
  );
  return host;
}

beforeEach(() => {
  vi.clearAllMocks();
  useStore.setState({ state: backendState() });
});

afterEach(() => {
  if (root !== null) {
    act(() => root!.unmount());
    root = null;
  }
  document.body.replaceChildren();
});

describe("UsageDisplaySection (#1749)", () => {
  it("renders nothing when the binary predates both display.usage.* keys", () => {
    const host = mount(undefined, undefined);
    expect(host.textContent).toBe("");
  });

  it("hides display.usage.items when display.usage.enabled is false", () => {
    const host = mount(
      boolEntry(false),
      itemsEntry(["turn.time", "turn.tokens", "turn.cost"]),
    );
    expect(host.textContent).toContain("Usage lines");
    expect(host.textContent).toContain(DISPLAY_USAGE_ENABLED_KEY);
    expect(host.textContent).not.toContain(DISPLAY_USAGE_ITEMS_KEY);
    expect(host.textContent).not.toContain("Turn footer");
  });

  it("commits from globalValue (not project-overridden value) and preserves unknown items", async () => {
    const commit = vi.fn();
    const host = mount(
      boolEntry(true),
      itemsEntry(
        // Project overrides with only request.cost
        ["request.cost"],
        // Global has turn.time + a hypothetical future item
        ["turn.time", "future.metric"],
      ),
      commit,
    );

    const turnCostBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent?.includes("Turn cost"),
    );
    expect(turnCostBtn).toBeDefined();
    expect(turnCostBtn!.getAttribute("aria-pressed")).toBe("false");

    await act(async () => {
      turnCostBtn!.click();
    });

    expect(commit).toHaveBeenCalledWith(DISPLAY_USAGE_ITEMS_KEY, [
      "turn.time",
      "turn.cost",
      "future.metric",
    ]);
  });

  it("removes a checked item when toggled off", async () => {
    const commit = vi.fn();
    const host = mount(
      boolEntry(true),
      itemsEntry(["turn.time", "turn.tokens", "turn.cost"]),
      commit,
    );

    const turnTokensBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent?.includes("Turn tokens"),
    );
    expect(turnTokensBtn!.getAttribute("aria-pressed")).toBe("true");

    await act(async () => {
      turnTokensBtn!.click();
    });

    expect(commit).toHaveBeenCalledWith(DISPLAY_USAGE_ITEMS_KEY, [
      "turn.time",
      "turn.cost",
    ]);
  });

  it("degrades to a read-only JSON span if display.usage.items is not an array", () => {
    const host = mount(boolEntry(true), itemsEntry("custom", "custom", "string"));
    expect(host.textContent).toContain(DISPLAY_USAGE_ITEMS_KEY);
    expect(host.textContent).toContain('"custom"');
    expect(host.textContent).not.toContain("Turn footer");
  });
});
