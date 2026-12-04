// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OmpSettingEntry, OmpSettingValue } from "@omp-ui/core/types";
import { MCP_ALLOWED_SERVERS_KEY, MCP_ACP_SERVERS_KEY } from "@omp-ui/core/omp-settings-keys";
import type { StringListRow } from "./StringListSettingSection";
import { backendState } from "../../test/fixtures";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
HTMLElement.prototype.scrollIntoView = vi.fn();
// Dynamic import is required because store.ts captures window.ompBackend at module evaluation.
Object.assign(window, { ompBackend: {} });
const { useStore } = await import("../../store");
// Dynamic import is required for the component too: it imports ./rows, whose
// module graph reaches store.ts, which captures window.ompBackend at evaluation.
const { StringListSettingSection } = await import("./StringListSettingSection");

function rosterEntry(key: string, value: OmpSettingValue): OmpSettingEntry {
  return {
    key,
    type: "array",
    description: "",
    value,
    globalValue: value,
    options: null,
    layer: "global",
  };
}

function rows(...pairs: [string, OmpSettingValue][]): StringListRow[] {
  return pairs.map(([key, value]) => ({
    entry: rosterEntry(key, value),
    label: key,
    placeholder: "example",
  }));
}

let root: Root | null = null;

function mount(rowsValue: StringListRow[], commit = vi.fn()): HTMLDivElement {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <StringListSettingSection
        title="MCP server rosters"
        description="Roster rows."
        rows={rowsValue}
        pendingKey={null}
        commit={commit}
      />,
    ),
  );
  return host;
}

function addField(label: string): HTMLInputElement {
  const found = document.body.querySelector<HTMLInputElement>(
    `input[aria-label="Add to ${label}"]`,
  );
  if (found === null) throw new Error(`add field for ${label} not found`);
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

describe("StringListSettingSection (issue #1576)", () => {
  it("renders nothing when every row's entry is absent (older omp)", () => {
    const host = mount([
      { entry: undefined, label: MCP_ALLOWED_SERVERS_KEY, placeholder: "x" },
      { entry: undefined, label: MCP_ACP_SERVERS_KEY, placeholder: "y" },
    ]);
    expect(host.textContent).toBe("");
  });

  it("adds a whole-array replace commit and skips duplicate or empty drafts", async () => {
    const commit = vi.fn();
    mount(rows([MCP_ALLOWED_SERVERS_KEY, ["context7"]]), commit);
    const field = addField(MCP_ALLOWED_SERVERS_KEY);
    await typeInto(field, "gh");
    await pressEnter(field);
    expect(commit).toHaveBeenLastCalledWith(MCP_ALLOWED_SERVERS_KEY, ["context7", "gh"]);
    // A duplicate of a listed value is not an edit.
    await typeInto(addField(MCP_ALLOWED_SERVERS_KEY), "context7");
    await pressEnter(addField(MCP_ALLOWED_SERVERS_KEY));
    expect(commit).toHaveBeenCalledTimes(1);
  });

  it("removes one entry with a whole-array replace", async () => {
    const commit = vi.fn();
    mount(rows([MCP_ALLOWED_SERVERS_KEY, ["context7", "gh"]]), commit);
    await click(removeButtons()[0]!);
    expect(commit).toHaveBeenCalledWith(MCP_ALLOWED_SERVERS_KEY, ["gh"]);
  });

  it("edits each key through its own add field", async () => {
    const commit = vi.fn();
    mount(
      rows(
        [MCP_ALLOWED_SERVERS_KEY, []],
        [MCP_ACP_SERVERS_KEY, ["filesystem"]],
      ),
      commit,
    );
    const acpField = addField(MCP_ACP_SERVERS_KEY);
    await typeInto(acpField, "puppeteer");
    await pressEnter(acpField);
    expect(commit).toHaveBeenCalledWith(MCP_ACP_SERVERS_KEY, ["filesystem", "puppeteer"]);
  });

  it("edits the global layer's own roster, never baking project-layer entries in (ADR-0031)", async () => {
    const commit = vi.fn();
    // The effective read carries a project-only entry; the global layer has
    // only context7. An add must merge with the GLOBAL list.
    const entry: OmpSettingEntry = {
      key: MCP_ALLOWED_SERVERS_KEY,
      type: "array",
      description: "",
      value: ["project-server", "context7"],
      globalValue: ["context7"],
      options: null,
      layer: "project",
    };
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    act(() =>
      root!.render(
        <StringListSettingSection
          title="MCP server rosters"
          description="Roster rows."
          rows={[{ entry, label: MCP_ALLOWED_SERVERS_KEY, placeholder: "example" }]}
          pendingKey={null}
          commit={commit}
        />,
      ),
    );
    // The listed roster is the global one; the project-only entry is absent.
    expect(host.textContent).not.toContain("project-server");
    const field = addField(MCP_ALLOWED_SERVERS_KEY);
    await typeInto(field, "gh");
    await pressEnter(field);
    expect(commit).toHaveBeenCalledWith(MCP_ALLOWED_SERVERS_KEY, ["context7", "gh"]);
  });

  it("degrades a malformed array value to an empty list", () => {
    const host = mount(rows([MCP_ALLOWED_SERVERS_KEY, "not-an-array" as unknown as OmpSettingValue]));
    expect(host.textContent).toContain(MCP_ALLOWED_SERVERS_KEY);
    expect(removeButtons()).toHaveLength(0);
  });
});
