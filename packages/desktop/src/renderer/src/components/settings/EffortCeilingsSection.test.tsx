// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OmpSettingEntry, OmpSettingValue } from "@omp-ui/core/types";
import { TASK_MAX_EFFORT_BY_MODEL_KEY } from "@omp-ui/core/omp-settings-keys";
import { backendState } from "../../test/fixtures";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
HTMLElement.prototype.scrollIntoView = vi.fn();
// Dynamic import is required because store.ts captures window.ompBackend at module evaluation.
Object.assign(window, { ompBackend: {} });
const { useStore } = await import("../../store");
// Dynamic import too: the component's ./rows graph reaches store.ts.
const { EffortCeilingsSection } = await import("./EffortCeilingsSection");

function ceilingsEntry(value: OmpSettingValue): OmpSettingEntry {
  return {
    key: TASK_MAX_EFFORT_BY_MODEL_KEY,
    type: "record",
    description: "",
    value,
    globalValue: value,
    options: null,
    layer: "global",
  };
}

let root: Root | null = null;

function mount(entry: OmpSettingEntry | undefined, commit = vi.fn()): HTMLDivElement {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(<EffortCeilingsSection entry={entry} pendingKey={null} commit={commit} />));
  return host;
}

function patternField(): HTMLInputElement {
  const found = document.body.querySelector<HTMLInputElement>('input[aria-label="Add model pattern"]');
  if (found === null) throw new Error("pattern field not found");
  return found;
}

function effortSelect(label: string): HTMLSelectElement {
  const found = document.body.querySelector<HTMLSelectElement>(
    `select[aria-label="${label}"]`,
  );
  if (found === null) throw new Error(`select ${label} not found`);
  return found;
}

function removeButtons(): HTMLButtonElement[] {
  return [...document.body.querySelectorAll<HTMLButtonElement>("button")].filter((b) =>
    b.textContent?.includes("Remove"),
  );
}

async function typeInto(el: HTMLInputElement, value: string): Promise<void> {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function pressEnter(el: HTMLInputElement): Promise<void> {
  await act(async () => {
    el.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
  });
}

async function selectValue(el: HTMLSelectElement, value: string): Promise<void> {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(el, value);
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

async function click(el: HTMLElement): Promise<void> {
  await act(async () => {
    el.click();
  });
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

describe("EffortCeilingsSection (issue #1576)", () => {
  it("renders nothing when the snapshot has no entry", () => {
    const host = mount(undefined);
    expect(host.textContent).toBe("");
  });

  it("adds a new pattern with the drafted effort, whole-record spread", async () => {
    const commit = vi.fn();
    mount(ceilingsEntry({ haiku: "medium" }), commit);
    await selectValue(effortSelect(`${TASK_MAX_EFFORT_BY_MODEL_KEY} new entry effort`), "low");
    const field = patternField();
    await typeInto(field, "gpt");
    await pressEnter(field);
    expect(commit).toHaveBeenCalledWith(TASK_MAX_EFFORT_BY_MODEL_KEY, {
      haiku: "medium",
      gpt: "low",
    });
  });

  it("does not commit an empty or duplicate pattern draft", async () => {
    const commit = vi.fn();
    mount(ceilingsEntry({ haiku: "medium" }), commit);
    await typeInto(patternField(), "haiku");
    await pressEnter(patternField());
    expect(commit).not.toHaveBeenCalled();
  });

  it("changes one ceiling through the whole-record spread", async () => {
    const commit = vi.fn();
    mount(ceilingsEntry({ haiku: "medium", gpt: "low" }), commit);
    await selectValue(effortSelect(`${TASK_MAX_EFFORT_BY_MODEL_KEY} haiku`), "high");
    expect(commit).toHaveBeenCalledWith(TASK_MAX_EFFORT_BY_MODEL_KEY, {
      haiku: "high",
      gpt: "low",
    });
  });

  it("removes a key through the whole-record spread", async () => {
    const commit = vi.fn();
    mount(ceilingsEntry({ haiku: "medium", gpt: "low" }), commit);
    await click(removeButtons()[0]!);
    expect(commit).toHaveBeenCalledWith(TASK_MAX_EFFORT_BY_MODEL_KEY, { gpt: "low" });
  });

  it("keeps a stored effort outside the known levels remove-only", () => {
    const host = mount(ceilingsEntry({ haiku: "ultra" }));
    expect(host.textContent).toContain("haiku");
    // The unknown value shows as text, not as a selectable level.
    expect(
      document.body.querySelector(`select[aria-label="${TASK_MAX_EFFORT_BY_MODEL_KEY} haiku"]`),
    ).toBeNull();
    expect(removeButtons()).toHaveLength(1);
  });

  it("degrades a malformed record value to an empty record", () => {
    const host = mount(ceilingsEntry(["not-a-record"] as unknown as OmpSettingValue));
    expect(host.textContent).toContain("task.maxEffortByModel");
    expect(removeButtons()).toHaveLength(0);
  });

  it("supports persistent as both a stored ceiling and a selectable new-entry level (#1748)", async () => {
    const commit = vi.fn();
    mount(ceilingsEntry({ codex: "persistent" }), commit);
    const existing = effortSelect(`${TASK_MAX_EFFORT_BY_MODEL_KEY} codex`);
    expect(existing.value).toBe("persistent");

    await selectValue(effortSelect(`${TASK_MAX_EFFORT_BY_MODEL_KEY} new entry effort`), "persistent");
    const field = patternField();
    await typeInto(field, "astra");
    await pressEnter(field);
    expect(commit).toHaveBeenCalledWith(TASK_MAX_EFFORT_BY_MODEL_KEY, {
      codex: "persistent",
      astra: "persistent",
    });
  });
});
