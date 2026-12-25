// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OmpSettingEntry, OmpSettingValue } from "@omp-ui/core/types";
import { TOOL_TEXT_TOOL_CALL_MODELS_KEY } from "@omp-ui/core/omp-settings-keys";
import { backendState } from "../../test/fixtures";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
HTMLElement.prototype.scrollIntoView = vi.fn();
// Dynamic import is required because store.ts captures window.ompBackend at module evaluation.
Object.assign(window, { ompBackend: {} });
const { useStore } = await import("../../store");
// Dynamic import too: the component's ./rows graph reaches store.ts.
const { TextToolCallModelsSection } = await import("./TextToolCallModelsSection");

function modelsEntry(
  globalValue: OmpSettingValue,
  value: OmpSettingValue = globalValue,
): OmpSettingEntry {
  return {
    key: TOOL_TEXT_TOOL_CALL_MODELS_KEY,
    type: "record",
    description: "",
    value,
    globalValue,
    options: null,
    layer: "global",
  };
}

let root: Root | null = null;

function mount(entry: OmpSettingEntry | undefined, commit = vi.fn()): HTMLDivElement {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <TextToolCallModelsSection entry={entry} pendingKey={null} commit={commit} />,
    ),
  );
  return host;
}

function modelField(): HTMLInputElement {
  const found = document.body.querySelector<HTMLInputElement>(
    'input[aria-label="Add model (provider/model-id)"]',
  );
  if (found === null) throw new Error("model field not found");
  return found;
}

function decisionSelect(label: string): HTMLSelectElement {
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

describe("TextToolCallModelsSection (issue #1899)", () => {
  it("renders nothing when the snapshot has no entry", () => {
    const host = mount(undefined);
    expect(host.textContent).toBe("");
  });

  it("renders allow, refuse, and malformed entries from globalValue, ignoring a project value", () => {
    const host = mount(
      modelsEntry(
        { "ollama/deepseek-v4": true, "openrouter/x": false, "broken/key": "yes" },
        { "project/only": true },
      ),
    );
    expect(host.textContent).toContain("ollama/deepseek-v4");
    expect(host.textContent).toContain("openrouter/x");
    expect(host.textContent).toContain("broken/key");
    expect(host.textContent).not.toContain("project/only");
    expect(decisionSelect(`${TOOL_TEXT_TOOL_CALL_MODELS_KEY} ollama/deepseek-v4`).value).toBe("true");
    expect(decisionSelect(`${TOOL_TEXT_TOOL_CALL_MODELS_KEY} openrouter/x`).value).toBe("false");
    expect(
      document.body.querySelector(`select[aria-label="${TOOL_TEXT_TOOL_CALL_MODELS_KEY} broken/key"]`),
    ).toBeNull();
    expect(removeButtons()).toHaveLength(3);
  });

  it("replaces one decision through the whole global record spread", async () => {
    const commit = vi.fn();
    mount(modelsEntry({ "ollama/deepseek-v4": true, "openrouter/x": false }), commit);
    await selectValue(
      decisionSelect(`${TOOL_TEXT_TOOL_CALL_MODELS_KEY} openrouter/x`),
      "true",
    );
    expect(commit).toHaveBeenCalledWith(TOOL_TEXT_TOOL_CALL_MODELS_KEY, {
      "ollama/deepseek-v4": true,
      "openrouter/x": true,
    });
  });

  it("does not commit when the decision is unchanged", async () => {
    const commit = vi.fn();
    mount(modelsEntry({ "ollama/deepseek-v4": false }), commit);
    await selectValue(
      decisionSelect(`${TOOL_TEXT_TOOL_CALL_MODELS_KEY} ollama/deepseek-v4`),
      "false",
    );
    expect(commit).not.toHaveBeenCalled();
  });

  it("adds a valid provider/model-id with the safer Refuse default", async () => {
    const commit = vi.fn();
    const host = mount(modelsEntry({ "ollama/deepseek-v4": true }), commit);
    expect(decisionSelect("Add text tool call model decision").value).toBe("false");
    const field = modelField();
    await typeInto(field, "  ollama/qwen-v4  ");
    await pressEnter(field);
    expect(commit).toHaveBeenCalledWith(TOOL_TEXT_TOOL_CALL_MODELS_KEY, {
      "ollama/deepseek-v4": true,
      "ollama/qwen-v4": false,
    });
    // Re-render from the committed snapshot to pick the new select option.
    act(() =>
      root!.render(
        <TextToolCallModelsSection
          entry={modelsEntry({
            "ollama/deepseek-v4": true,
            "ollama/qwen-v4": false,
          })}
          pendingKey={null}
          commit={commit}
        />,
      ),
    );
    expect(host.textContent).toContain("ollama/qwen-v4");
  });

  it("adds with Allow when the draft decision is switched", async () => {
    const commit = vi.fn();
    mount(modelsEntry({}), commit);
    await selectValue(decisionSelect("Add text tool call model decision"), "true");
    const field = modelField();
    await typeInto(field, "ollama/qwen-v4");
    await pressEnter(field);
    expect(commit).toHaveBeenCalledWith(TOOL_TEXT_TOOL_CALL_MODELS_KEY, {
      "ollama/qwen-v4": true,
    });
  });

  it("accepts model IDs that contain slashes (openrouter/anthropic/claude-3.5-sonnet)", async () => {
    const commit = vi.fn();
    mount(modelsEntry({ "ollama/deepseek-v4": true }), commit);
    const field = modelField();
    await typeInto(field, "openrouter/anthropic/claude-3.5-sonnet");
    await pressEnter(field);
    expect(commit).toHaveBeenCalledWith(TOOL_TEXT_TOOL_CALL_MODELS_KEY, {
      "ollama/deepseek-v4": true,
      "openrouter/anthropic/claude-3.5-sonnet": false,
    });
  });

  it("rejects empty, whitespace, slashless, edge-slash, and duplicate keys without committing", async () => {
    const commit = vi.fn();
    mount(modelsEntry({ "ollama/deepseek-v4": true }), commit);
    for (const bad of [
      "",
      "   ",
      "ollama",
      "/model",
      "ollama/",
      "ollama/a b",
      "ollama/deepseek-v4",
    ]) {
      const field = modelField();
      await typeInto(field, bad);
      await pressEnter(field);
    }
    expect(commit).not.toHaveBeenCalled();
  });

  it("removes an entry through the whole global record spread", async () => {
    const commit = vi.fn();
    mount(
      modelsEntry(
        { "ollama/deepseek-v4": true, "openrouter/x": false },
        { "project/only": true, "ollama/deepseek-v4": true, "openrouter/x": false },
      ),
      commit,
    );
    await click(removeButtons()[0]!);
    expect(commit).toHaveBeenCalledWith(TOOL_TEXT_TOOL_CALL_MODELS_KEY, {
      "openrouter/x": false,
    });
  });

  it("writes an empty record when the last entry is removed", async () => {
    const commit = vi.fn();
    mount(modelsEntry({ "ollama/deepseek-v4": true }), commit);
    await click(removeButtons()[0]!);
    expect(commit).toHaveBeenCalledWith(TOOL_TEXT_TOOL_CALL_MODELS_KEY, {});
  });

  it("degrades a malformed record value to an empty record", () => {
    const host = mount(modelsEntry(["not-a-record"] as unknown as OmpSettingValue));
    expect(host.textContent).toContain("Text tool call models");
    expect(removeButtons()).toHaveLength(0);
  });
});
