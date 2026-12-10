// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OmpSettingEntry, OmpSettingValue } from "@omp-ui/core/types";
import { TASK_AGENT_CACHE_RETENTION_KEY } from "@omp-ui/core/omp-settings-keys";
import { backendState } from "../../test/fixtures";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
HTMLElement.prototype.scrollIntoView = vi.fn();
// Dynamic import is required because store.ts captures window.ompBackend at module evaluation.
Object.assign(window, { ompBackend: {} });
const { useStore } = await import("../../store");
const { AgentCacheRetentionSection } = await import("./AgentCacheRetentionSection");

function retentionEntry(
  value: OmpSettingValue,
  globalValue: OmpSettingValue = value,
  layer: OmpSettingEntry["layer"] = "global",
): OmpSettingEntry {
  return {
    key: TASK_AGENT_CACHE_RETENTION_KEY,
    type: "record",
    description: "",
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
): HTMLDivElement {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root!.render(<AgentCacheRetentionSection entry={entry} pendingKey={pendingKey} commit={commit} />),
  );
  return host;
}

function selectFor(agent: string): HTMLSelectElement {
  const found = document.body.querySelector<HTMLSelectElement>(
    `select[aria-label="Cache retention for ${agent}"]`,
  );
  if (found === null) throw new Error(`${agent} select not found`);
  return found;
}

async function choose(el: HTMLSelectElement, value: string): Promise<void> {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!;
    setter.call(el, value);
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  useStore.setState({ state: backendState({ agentRoster: ["scout", "task"] }) });
});

afterEach(() => {
  if (root !== null) {
    act(() => root!.unmount());
    root = null;
  }
  document.body.replaceChildren();
});

describe("AgentCacheRetentionSection (issue #1666)", () => {
  it("renders nothing when the snapshot has no entry", () => {
    const host = mount(undefined);
    expect(host.textContent).toBe("");
  });

  it("spreads the whole global record on an agent edit, keeping sibling keys", async () => {
    const commit = vi.fn();
    mount(retentionEntry({ reviewer: "short" }, { reviewer: "short" }), commit);
    await choose(selectFor("scout"), "long");
    expect(commit).toHaveBeenCalledWith(TASK_AGENT_CACHE_RETENTION_KEY, {
      reviewer: "short",
      scout: "long",
    });
  });

  it("an unchanged selection is not an edit", async () => {
    const commit = vi.fn();
    mount(retentionEntry({ scout: "short" }, { scout: "short" }), commit);
    await choose(selectFor("scout"), "short");
    expect(commit).not.toHaveBeenCalled();
  });

  it("Inherit deletes only that agent's key", async () => {
    const commit = vi.fn();
    mount(retentionEntry({ scout: "none", task: "long" }, { scout: "none", task: "long" }), commit);
    await choose(selectFor("scout"), "");
    expect(commit).toHaveBeenCalledWith(TASK_AGENT_CACHE_RETENTION_KEY, { task: "long" });
  });

  it("Inherit on an agent with no stored entry commits nothing", async () => {
    const commit = vi.fn();
    mount(retentionEntry({ reviewer: "short" }, { reviewer: "short" }), commit);
    await choose(selectFor("task"), "");
    expect(commit).not.toHaveBeenCalled();
  });

  it("edits spread from the global record, never the effective value (ADR-0031)", async () => {
    const commit = vi.fn();
    // A project layer added reviewer: the global record alone must ride back.
    mount(retentionEntry({ scout: "none", reviewer: "short" }, { scout: "none" }, "project"), commit);
    await choose(selectFor("scout"), "auto");
    expect(commit).toHaveBeenCalledWith(TASK_AGENT_CACHE_RETENTION_KEY, { scout: "auto" });
  });

  it("shows a stored tier outside today's list and clears it on click", async () => {
    const commit = vi.fn();
    mount(retentionEntry({ reviewer: "someday" }, { reviewer: "someday" }), commit);
    const clear = document.body.querySelector<HTMLButtonElement>(
      'button[title*="click to clear reviewer"]',
    );
    expect(clear).not.toBeNull();
    await act(async () => {
      clear!.click();
    });
    expect(commit).toHaveBeenCalledWith(TASK_AGENT_CACHE_RETENTION_KEY, {});
  });

  it("renders stored keys for agents off the discovered roster", () => {
    mount(retentionEntry({ retired: "short" }, { retired: "short" }));
    // The off-roster agent has a known tier, so its select renders.
    expect(selectFor("retired").value).toBe("short");
  });

  it("a pending write disables every control", () => {
    mount(retentionEntry({ reviewer: "short" }, { reviewer: "short" }), vi.fn(), TASK_AGENT_CACHE_RETENTION_KEY);
    expect(selectFor("scout").disabled).toBe(true);
    expect(selectFor("reviewer").disabled).toBe(true);
  });
});
