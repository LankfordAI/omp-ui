// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OmpSettingEntry, OmpSettingValue } from "@omp-ui/core/types";
import {
  DISPLAY_SHOW_TOKEN_USAGE_KEY,
  DISPLAY_STEP_SUMMARIES_KEY,
  DISPLAY_USAGE_ENABLED_KEY,
  DISPLAY_USAGE_ITEMS_KEY,
} from "@omp-ui/core/omp-settings-keys";
import { backendState } from "../../test/fixtures";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
HTMLElement.prototype.scrollIntoView = vi.fn();
// Dynamic import is required because store.ts captures window.ompBackend at module evaluation.
Object.assign(window, { ompBackend: {} });
const { useStore } = await import("../../store");
const { StepSummariesSection } = await import("./StepSummariesSection");

function settingEntry(
  key: string,
  value: OmpSettingValue,
  type: OmpSettingEntry["type"] = "boolean",
): OmpSettingEntry {
  return {
    key,
    type,
    description: "",
    value,
    globalValue: value,
    options: null,
    layer: "default",
  };
}

let root: Root | null = null;

function mount(
  tokenUsageEntry: OmpSettingEntry | undefined,
  stepSummariesEntry: OmpSettingEntry | undefined,
  commit = vi.fn(),
  usageEnabledEntry?: OmpSettingEntry,
  usageItemsEntry?: OmpSettingEntry,
): HTMLDivElement {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <StepSummariesSection
        tokenUsageEntry={tokenUsageEntry}
        usageEnabledEntry={usageEnabledEntry}
        usageItemsEntry={usageItemsEntry}
        stepSummariesEntry={stepSummariesEntry}
        pendingKey={null}
        commit={commit}
      />,
    ),
  );
  return host;
}

function switchFor(key: string): HTMLButtonElement | null {
  return document.body.querySelector<HTMLButtonElement>(
    `button[role="switch"][aria-label="${key}"]`,
  );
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

describe("StepSummariesSection (#1689)", () => {
  it("renders nothing when the binary predates display.stepSummaries", () => {
    const host = mount(settingEntry(DISPLAY_SHOW_TOKEN_USAGE_KEY, true), undefined);
    expect(host.textContent).toBe("");
  });

  it("stays visible even when display.showTokenUsage reads off and notes PTY requirement", () => {
    const host = mount(
      settingEntry(DISPLAY_SHOW_TOKEN_USAGE_KEY, false),
      settingEntry(DISPLAY_STEP_SUMMARIES_KEY, false),
    );
    expect(host.textContent).toContain("Step summaries");
    expect(host.textContent).toContain("display.showTokenUsage");
    expect(switchFor(DISPLAY_STEP_SUMMARIES_KEY)).not.toBeNull();
  });

  it("shows the row when display.stepSummaries is present and commits the flip", async () => {
    const commit = vi.fn();
    const host = mount(
      settingEntry(DISPLAY_SHOW_TOKEN_USAGE_KEY, true),
      settingEntry(DISPLAY_STEP_SUMMARIES_KEY, false),
      commit,
    );
    expect(host.textContent).toContain("Step summaries");
    const toggle = switchFor(DISPLAY_STEP_SUMMARIES_KEY)!;
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    await act(async () => {
      toggle.click();
    });
    expect(commit).toHaveBeenCalledWith(DISPLAY_STEP_SUMMARIES_KEY, true);
  });

  it("names both native transcript and interactive TUI in the row hint", () => {
    mount(
      settingEntry(DISPLAY_SHOW_TOKEN_USAGE_KEY, true),
      settingEntry(DISPLAY_STEP_SUMMARIES_KEY, true),
    );
    const text = document.body.textContent ?? "";
    expect(text).toContain("native transcript");
    expect(text).toContain("interactive TUI");
  });

  it("checks display.usage.enabled + request.* items on omp 19.6.0+ (#1749)", () => {
    const h1 = mount(
      undefined,
      settingEntry(DISPLAY_STEP_SUMMARIES_KEY, true),
      vi.fn(),
      settingEntry(DISPLAY_USAGE_ENABLED_KEY, false),
      settingEntry(DISPLAY_USAGE_ITEMS_KEY, ["turn.time", "request.cost"], "array"),
    );
    expect(h1.textContent).toContain("display.usage.enabled");
    expect(h1.textContent).toContain("request.*");
    act(() => root!.unmount());
    root = null;
    document.body.replaceChildren();

    const h2 = mount(
      undefined,
      settingEntry(DISPLAY_STEP_SUMMARIES_KEY, true),
      vi.fn(),
      settingEntry(DISPLAY_USAGE_ENABLED_KEY, true),
      settingEntry(DISPLAY_USAGE_ITEMS_KEY, ["turn.time", "turn.tokens"], "array"),
    );
    expect(h2.textContent).toContain("request.*");
    act(() => root!.unmount());
    root = null;
    document.body.replaceChildren();

    const h3 = mount(
      undefined,
      settingEntry(DISPLAY_STEP_SUMMARIES_KEY, true),
      vi.fn(),
      settingEntry(DISPLAY_USAGE_ENABLED_KEY, true),
      settingEntry(DISPLAY_USAGE_ITEMS_KEY, ["turn.time", "request.cost"], "array"),
    );
    expect(h3.textContent).not.toContain("also need display.usage.enabled");
  });
});
