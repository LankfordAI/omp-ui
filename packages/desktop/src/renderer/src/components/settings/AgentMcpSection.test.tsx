// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OmpSettingEntry, OmpSettingValue } from "@omp-ui/core/types";
import { TASK_AGENT_MCP_KEY } from "@omp-ui/core/omp-settings-keys";
import { backendState } from "../../test/fixtures";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
HTMLElement.prototype.scrollIntoView = vi.fn();
// Dynamic import is required because store.ts captures window.ompBackend at module evaluation.
Object.assign(window, { ompBackend: {} });
const { useStore } = await import("../../store");
const { AgentMcpSection } = await import("./AgentMcpSection");

function agentMcpEntry(
  value: OmpSettingValue,
  globalValue: OmpSettingValue = value,
  layer: OmpSettingEntry["layer"] = "global",
): OmpSettingEntry {
  return {
    key: TASK_AGENT_MCP_KEY,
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
  act(() => root!.render(<AgentMcpSection entry={entry} pendingKey={pendingKey} commit={commit} />));
  return host;
}

function field(agent: string): HTMLInputElement {
  const found = document.body.querySelector<HTMLInputElement>(
    `input[aria-label="MCP servers for ${agent}"]`,
  );
  if (found === null) throw new Error(`${agent} field not found`);
  return found;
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

describe("AgentMcpSection (issue #1622)", () => {
  it("renders nothing when the snapshot has no entry", () => {
    const host = mount(undefined);
    expect(host.textContent).toBe("");
  });

  it("spreads the whole global record on an agent edit, keeping sibling keys", async () => {
    const commit = vi.fn();
    mount(agentMcpEntry({ reviewer: "none" }, { reviewer: "none" }), commit);
    await typeInto(field("scout"), "fs, db");
    await pressEnter(field("scout"));
    // REPLACE-not-merge (ADR-0031): the write carries the untouched sibling,
    // and a CSV draft commits as a list of server names.
    expect(commit).toHaveBeenCalledWith(TASK_AGENT_MCP_KEY, {
      reviewer: "none",
      scout: ["fs", "db"],
    });
  });

  it("commits * verbatim instead of splitting it as a server name", async () => {
    // Every write spreads the GLOBAL record (ADR-0031), so the edit is checked
    // against a snapshot that already carries the stored sibling.
    const star = vi.fn();
    mount(agentMcpEntry({ reviewer: "none" }, { reviewer: "none" }), star);
    await typeInto(field("scout"), "*");
    await pressEnter(field("scout"));
    expect(star).toHaveBeenCalledWith(TASK_AGENT_MCP_KEY, { reviewer: "none", scout: "*" });
  });

  it("commits none verbatim instead of splitting it as a server name", async () => {
    const commit = vi.fn();
    mount(agentMcpEntry({ reviewer: "*" }, { reviewer: "*" }), commit);
    await typeInto(field("task"), "none");
    await pressEnter(field("task"));
    expect(commit).toHaveBeenCalledWith(TASK_AGENT_MCP_KEY, { reviewer: "*", task: "none" });
  });

  it("shows a stored empty list as none and still clears it with an empty box", async () => {
    // Upstream reads [] exactly like "none"; a blank field would make the
    // documented empty-box clear impossible (the unchanged-draft guard would
    // fire), so the value has to display as the keyword (#1633 review).
    const commit = vi.fn();
    mount(agentMcpEntry({ scout: [], reviewer: "fs" }), commit);
    expect(field("scout").value).toBe("none");
    await typeInto(field("scout"), "");
    await pressEnter(field("scout"));
    expect(commit).toHaveBeenCalledWith(TASK_AGENT_MCP_KEY, { reviewer: "fs" });
  });

  it("commits a draft that parses to no server names as none, never as an empty list", async () => {
    const commit = vi.fn();
    mount(agentMcpEntry({ reviewer: "fs" }), commit);
    await typeInto(field("scout"), ",");
    await pressEnter(field("scout"));
    expect(commit).toHaveBeenCalledWith(TASK_AGENT_MCP_KEY, { reviewer: "fs", scout: "none" });
  });

  it("removes an agent's key on an empty draft and never bakes a project value into the write", async () => {
    const commit = vi.fn();
    // Effective carries a project-only entry; the global record does not have it.
    mount(
      agentMcpEntry({ reviewer: "none", scout: ["fs"] }, { reviewer: "none" }, "project"),
      commit,
    );
    await typeInto(field("reviewer"), "");
    await pressEnter(field("reviewer"));
    expect(commit).toHaveBeenCalledWith(TASK_AGENT_MCP_KEY, {});
  });

  it("shows stored entries back and commits against them too", async () => {
    const commit = vi.fn();
    // A retired agent off the roster, one stored as a list, one as a keyword.
    const host = mount(
      agentMcpEntry({ retired: ["fs"], scout: "none" }),
      commit,
    );
    expect(host.textContent).toContain("retired");
    expect(field("retired").value).toBe("fs");
    expect(field("scout").value).toBe("none");
    await typeInto(field("retired"), "fs, db");
    await pressEnter(field("retired"));
    expect(commit).toHaveBeenCalledWith(TASK_AGENT_MCP_KEY, {
      retired: ["fs", "db"],
      scout: "none",
    });
  });

  it("commits nothing when the draft is unchanged", async () => {
    const commit = vi.fn();
    mount(agentMcpEntry({ scout: ["fs"] }), commit);
    await typeInto(field("scout"), "fs");
    await pressEnter(field("scout"));
    expect(commit).not.toHaveBeenCalled();
  });

  it("disables every field while its write is pending", () => {
    mount(agentMcpEntry({ scout: "none" }), vi.fn(), TASK_AGENT_MCP_KEY);
    expect(field("scout").disabled).toBe(true);
  });
});
