// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OmpSettingEntry, OmpSettingValue } from "@omp-ui/core/types";
import {
  TOOL_INTERCEPTOR_ENABLED_KEY,
  TOOL_INTERCEPTOR_RULES_KEY,
} from "@omp-ui/core/omp-settings-keys";
import { backendState } from "../../test/fixtures";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
HTMLElement.prototype.scrollIntoView = vi.fn();
// Dynamic import is required because store.ts captures window.ompBackend at module evaluation.
const backendMock = {
  resetOmpSetting: vi.fn(async () => {}),
};
Object.assign(window, { ompBackend: backendMock });
const { useStore } = await import("../../store");
const { ToolInterceptorSection, parseToolInterceptorRules } = await import("./ToolInterceptorSection");

function entry(
  key: string,
  type: OmpSettingEntry["type"],
  value: OmpSettingValue | undefined,
  globalValue: OmpSettingValue | undefined = value,
  layer: OmpSettingEntry["layer"] = "global",
): OmpSettingEntry {
  return { key, type, description: "", value, globalValue, options: null, layer };
}

const enabled = (value: OmpSettingValue = false): OmpSettingEntry =>
  entry(TOOL_INTERCEPTOR_ENABLED_KEY, "boolean", value);

const rules = (
  value: OmpSettingValue | undefined,
  globalValue: OmpSettingValue | undefined = value,
  layer: OmpSettingEntry["layer"] = "global",
): OmpSettingEntry => entry(TOOL_INTERCEPTOR_RULES_KEY, "array", value, globalValue, layer);

let root: Root | null = null;

function mount(
  enabledEntry: OmpSettingEntry | undefined,
  rulesEntry: OmpSettingEntry | undefined,
  commit = vi.fn(),
  retry = vi.fn(),
  pendingKey: string | null = null,
): HTMLDivElement {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(
    <ToolInterceptorSection
      enabledEntry={enabledEntry}
      rulesEntry={rulesEntry}
      pendingKey={pendingKey}
      commit={commit}
      retry={retry}
    />,
  ));
  return host;
}

function button(label: string): HTMLButtonElement {
  const found = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) => candidate.textContent?.includes(label),
  );
  if (found === undefined) throw new Error(`${label} button not found`);
  return found;
}

function editor(): HTMLTextAreaElement {
  const found = document.body.querySelector<HTMLTextAreaElement>(
    `textarea[aria-label="${TOOL_INTERCEPTOR_RULES_KEY} JSON"]`,
  );
  if (found === null) throw new Error("editor not found");
  return found;
}

async function click(el: HTMLElement): Promise<void> {
  await act(async () => {
    el.click();
  });
}

async function typeInto(el: HTMLTextAreaElement, value: string): Promise<void> {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  backendMock.resetOmpSetting.mockResolvedValue(undefined);
  useStore.setState({ state: backendState() });
});

afterEach(() => {
  if (root !== null) {
    act(() => root!.unmount());
    root = null;
  }
  document.body.replaceChildren();
});

describe("parseToolInterceptorRules", () => {
  it("rejects malformed JSON", () => {
    const result = parseToolInterceptorRules("{oops");
    expect(result.ok).toBe(false);
  });

  it("rejects a non-array", () => {
    expect(parseToolInterceptorRules("{}")).toEqual({
      ok: false,
      error: "Rules must be a JSON array of rule objects.",
    });
  });

  it("rejects non-object elements with their index", () => {
    expect(parseToolInterceptorRules('["bad"]').ok).toBe(false);
    expect(parseToolInterceptorRules("[null]")).toEqual({
      ok: false,
      error: "Rule at index 0 must be a JSON object.",
    });
    expect(parseToolInterceptorRules('[{"a":1},[2]]').ok).toBe(false);
  });

  it("accepts an array of objects", () => {
    expect(parseToolInterceptorRules('[{"tool":"bash"}]')).toEqual({
      ok: true,
      rules: [{ tool: "bash" }],
    });
  });
});

describe("ToolInterceptorSection (issue #1511)", () => {
  it("renders nothing when the snapshot has neither entry", () => {
    const host = mount(undefined, undefined);
    expect(host.textContent).toBe("");
  });

  it("commits a boolean through the enable switch", async () => {
    const commit = vi.fn();
    mount(enabled(false), rules([]), commit);
    await click(document.body.querySelector<HTMLButtonElement>(
      `button[aria-label="${TOOL_INTERCEPTOR_ENABLED_KEY}"]`,
    )!);
    expect(commit).toHaveBeenCalledWith(TOOL_INTERCEPTOR_ENABLED_KEY, true);
  });

  it("shows the rule count and expands the editor on Edit JSON", async () => {
    const host = mount(enabled(), rules([{ tool: "bash" }]));
    expect(host.textContent).toContain("1 rule");
    expect(document.body.querySelector("textarea")).toBeNull();
    await click(button("Edit JSON"));
    expect(editor().value).toBe(JSON.stringify([{ tool: "bash" }], null, 2));
    expect(button("Close")).toBeDefined();
  });

  it("shows no rules for an empty global list", () => {
    const host = mount(enabled(), rules([]));
    expect(host.textContent).toContain("0 rules");
  });

  it("disables Save with an inline error for malformed drafts", async () => {
    mount(enabled(), rules([]));
    await click(button("Edit JSON"));
    const area = editor();
    await typeInto(area, "{oops");
    expect(button("Save rules").disabled).toBe(true);
    await typeInto(area, '["bad"]');
    expect(button("Save rules").disabled).toBe(true);
    expect(document.body.textContent).toContain("Rule at index 0 must be a JSON object.");
    await typeInto(area, "[null]");
    expect(button("Save rules").disabled).toBe(true);
    await typeInto(area, "{}");
    expect(button("Save rules").disabled).toBe(true);
    expect(document.body.textContent).toContain("Rules must be a JSON array of rule objects.");
  });

  it("commits a valid draft and clears it", async () => {
    const commit = vi.fn();
    mount(enabled(), rules([{ tool: "bash" }]), commit);
    await click(button("Edit JSON"));
    const area = editor();
    await typeInto(area, '[{"tool":"read"}]');
    expect(button("Save rules").disabled).toBe(false);
    await click(button("Save rules"));
    expect(commit).toHaveBeenCalledWith(TOOL_INTERCEPTOR_RULES_KEY, [{ tool: "read" }]);
    // Draft cleared: the editor shows the (unchanged) snapshot again.
    expect(editor().value).toBe(JSON.stringify([{ tool: "bash" }], null, 2));
    expect(button("Discard").disabled).toBe(true);
  });

  it("reverts a dirty draft on Escape without bubbling to Settings", async () => {
    mount(enabled(), rules([{ tool: "bash" }]));
    await click(button("Edit JSON"));
    const area = editor();
    await typeInto(area, "[]");
    const bubbled = vi.fn();
    document.body.addEventListener("keydown", bubbled);
    await act(async () => {
      area.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
    expect(area.value).toBe(JSON.stringify([{ tool: "bash" }], null, 2));
    expect(bubbled).not.toHaveBeenCalled();
  });

  it("resets the key and retries from Reset to defaults", async () => {
    const retry = vi.fn();
    mount(enabled(), rules([{ tool: "bash" }]), vi.fn(), retry);
    await click(button("Edit JSON"));
    await click(button("Reset to defaults"));
    expect(backendMock.resetOmpSetting).toHaveBeenCalledWith(TOOL_INTERCEPTOR_RULES_KEY);
    expect(retry).toHaveBeenCalled();
  });

  it("surfaces a reset rejection inline", async () => {
    backendMock.resetOmpSetting.mockRejectedValue(new Error("config locked"));
    const host = mount(enabled(), rules([{ tool: "bash" }]));
    await click(button("Edit JSON"));
    await click(button("Reset to defaults"));
    expect(host.textContent).toContain("config locked");
  });

  it("hides Reset at the project layer and explains the override", async () => {
    const host = mount(
      enabled(),
      rules([{ tool: "read" }, { tool: "grep" }], [{ tool: "bash" }], "project"),
    );
    expect(host.textContent).toContain("1 rule at the global layer");
    await click(button("Edit JSON"));
    // Editor stays initialized from the GLOBAL list, not the effective one.
    expect(editor().value).toBe(JSON.stringify([{ tool: "bash" }], null, 2));
    expect(host.textContent).toContain("overrides toolInterceptor.rules to 2 rules");
    expect([...document.body.querySelectorAll("button")].some(
      (candidate) => candidate.textContent?.includes("Reset to defaults"),
    )).toBe(false);
  });

  it("disables Save while a rules write is pending", async () => {
    mount(enabled(), rules([{ tool: "bash" }]), vi.fn(), vi.fn(), TOOL_INTERCEPTOR_RULES_KEY);
    await click(button("Edit JSON"));
    await typeInto(editor(), "[]");
    expect(button("Save rules").disabled).toBe(true);
  });
});
