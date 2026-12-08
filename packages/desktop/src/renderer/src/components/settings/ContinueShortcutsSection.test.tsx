// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OmpSettingEntry, OmpSettingValue } from "@omp-ui/core/types";
import { INPUT_CONTINUE_SHORTCUTS_KEY } from "@omp-ui/core/omp-settings-keys";
import { backendState } from "../../test/fixtures";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
HTMLElement.prototype.scrollIntoView = vi.fn();
// Dynamic import is required because store.ts captures window.ompBackend at module evaluation.
Object.assign(window, { ompBackend: {} });
const { useStore } = await import("../../store");
// Dynamic import for the component too: ./rows reaches store.ts, which reads
// window.ompBackend at evaluation.
const { ContinueShortcutsSection } = await import("./ContinueShortcutsSection");

function shortcutEntry(
  value: OmpSettingValue,
  globalValue: OmpSettingValue = value,
  layer: OmpSettingEntry["layer"] = "global",
): OmpSettingEntry {
  return {
    key: INPUT_CONTINUE_SHORTCUTS_KEY,
    type: "array",
    description: "Submitting exactly one of these resumes the agent",
    value,
    globalValue,
    options: null,
    layer,
  };
}

let root: Root | null = null;

function mount(
  entry: OmpSettingEntry | undefined,
  commit = vi.fn(),
  pendingKey: string | null = null,
): void {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <ContinueShortcutsSection entry={entry} pendingKey={pendingKey} commit={commit} />,
    ),
  );
}

function toggle(shortcut: "." | "c"): HTMLButtonElement {
  const found = document.body.querySelector<HTMLButtonElement>(
    `button[aria-label="Continue on ${shortcut}"]`,
  );
  if (found === null) throw new Error(`${shortcut} switch not found`);
  return found;
}

function checked(shortcut: "." | "c"): boolean {
  return toggle(shortcut).getAttribute("aria-checked") === "true";
}

async function click(el: HTMLButtonElement): Promise<void> {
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
  document.body.innerHTML = "";
});

describe("ContinueShortcutsSection (#1616)", () => {
  it("renders nothing when the binary predates the key", () => {
    mount(undefined);
    expect(document.body.textContent).toBe("");
  });

  it("reflects the global roster in the two switches", () => {
    mount(shortcutEntry(["."]));
    expect(checked(".")).toBe(true);
    expect(checked("c")).toBe(false);
  });

  it("toggling one shortcut commits the whole replacement array", async () => {
    const commit = vi.fn();
    mount(shortcutEntry([".", "c"], ["."]), commit);
    await click(toggle("c"));
    expect(commit).toHaveBeenCalledWith(INPUT_CONTINUE_SHORTCUTS_KEY, [".", "c"]);
  });

  it("turning the last shortcut off commits the empty array", async () => {
    const commit = vi.fn();
    mount(shortcutEntry(["c"]), commit);
    await click(toggle("c"));
    expect(commit).toHaveBeenCalledWith(INPUT_CONTINUE_SHORTCUTS_KEY, []);
  });

  it("edits read the global layer, not a project override", () => {
    // Project layer wins the effective value; the switches show the file this
    // editor writes, so a commit cannot bake the project's entries into global.
    mount(shortcutEntry([".", "c"], [], "project"));
    expect(checked(".")).toBe(false);
    expect(checked("c")).toBe(false);
  });

  it("degrades an unreadable global value to omp's default instead of crashing", () => {
    mount(shortcutEntry(["."], { not: "an array" } as unknown as OmpSettingValue));
    expect(checked(".")).toBe(true);
    expect(checked("c")).toBe(true);
  });

  it("shows the raw value when a future omp reshapes the key", () => {
    mount({ ...shortcutEntry(["."]), type: "record", value: "." });
    expect(document.body.querySelector("button[role='switch']")).toBeNull();
    expect(document.body.textContent).toContain('"."');
  });

  it("disables both switches while the write is pending", () => {
    mount(shortcutEntry([".", "c"]), vi.fn(), INPUT_CONTINUE_SHORTCUTS_KEY);
    expect(toggle(".").disabled).toBe(true);
    expect(toggle("c").disabled).toBe(true);
  });
});
