// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OmpSettingEntry, OmpSettingValue } from "@omp-ui/core/types";
import {
  DISPLAY_SHOW_TOKEN_USAGE_KEY,
  DISPLAY_STEP_SUMMARIES_KEY,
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
): OmpSettingEntry {
  return {
    key,
    type: "boolean",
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
): HTMLDivElement {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <StepSummariesSection
        tokenUsageEntry={tokenUsageEntry}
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

  it("hides the row while display.showTokenUsage reads off (upstream's tokenUsageShown rule)", () => {
    const host = mount(
      settingEntry(DISPLAY_SHOW_TOKEN_USAGE_KEY, false),
      settingEntry(DISPLAY_STEP_SUMMARIES_KEY, false),
    );
    expect(host.textContent).toBe("");
    expect(switchFor(DISPLAY_STEP_SUMMARIES_KEY)).toBeNull();
  });

  it("shows the row once token usage is on and commits the flip", async () => {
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

  it("names the TUI-only scope the row hint must carry", () => {
    mount(
      settingEntry(DISPLAY_SHOW_TOKEN_USAGE_KEY, true),
      settingEntry(DISPLAY_STEP_SUMMARIES_KEY, true),
    );
    const text = document.body.textContent ?? "";
    expect(text).toContain("interactive TUI");
    expect(text).toContain("issue #1689");
  });
});
