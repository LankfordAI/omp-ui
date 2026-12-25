// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OmpSettingEntry, OmpSettingValue } from "@omp-ui/core/types";
import { TASK_AGENT_SPOTLIGHT_OVERRIDES_KEY } from "@omp-ui/core/omp-settings-keys";
import { backendState } from "../../test/fixtures";
import "./agentSpotlightSection.setup";
import { useStore } from "../../store";
import { AgentSpotlightSection } from "./AgentSpotlightSection";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function spotlightEntry(
  value: OmpSettingValue,
  globalValue: OmpSettingValue = value,
  layer: OmpSettingEntry["layer"] = "global",
): OmpSettingEntry {
  return {
    key: TASK_AGENT_SPOTLIGHT_OVERRIDES_KEY,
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
    root!.render(<AgentSpotlightSection entry={entry} pendingKey={pendingKey} commit={commit} />),
  );
  return host;
}

function selectFor(agent: string): HTMLSelectElement {
  const found = document.body.querySelector<HTMLSelectElement>(
    `select[aria-label="Spotlight for ${agent}"]`,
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
  useStore.setState({ state: backendState({ agentRoster: ["scout", "reviewer"] }) });
});

afterEach(() => {
  if (root !== null) {
    act(() => root!.unmount());
    root = null;
  }
  document.body.replaceChildren();
});

describe("AgentSpotlightSection (issue #1904)", () => {
  it("renders nothing when omp publishes no entry", () => {
    expect(mount(undefined).textContent).toBe("");
  });

  it("renders roster names as Inherit by default", () => {
    mount(spotlightEntry({}));
    expect(selectFor("scout").value).toBe("");
    expect(selectFor("reviewer").value).toBe("");
    expect([...selectFor("scout").options].map((o) => o.textContent)).toEqual([
      "Inherit",
      "On (Spotlight)",
      "Off (plain results)",
    ]);
  });

  it("spreads the whole global record when selecting Off, keeping unrelated keys", async () => {
    const commit = vi.fn();
    mount(
      spotlightEntry(
        { reviewer: true, "off-roster": false },
        { scout: true, "off-roster": false },
      ),
      commit,
    );
    await choose(selectFor("reviewer"), "false");
    expect(commit).toHaveBeenCalledWith(TASK_AGENT_SPOTLIGHT_OVERRIDES_KEY, {
      "off-roster": false,
      scout: true,
      reviewer: false,
    });
  });

  it("deletes only that agent's key on Inherit", async () => {
    const commit = vi.fn();
    mount(spotlightEntry({ reviewer: true, scout: false }), commit);
    await choose(selectFor("reviewer"), "");
    expect(commit).toHaveBeenCalledWith(TASK_AGENT_SPOTLIGHT_OVERRIDES_KEY, { scout: false });
  });

  it("renders valid off-roster stored keys as editable selects and invalid ones as remove-only", async () => {
    const commit = vi.fn();
    mount(spotlightEntry({ "hand-written": true, bogus: "nope" }), commit);
    expect(selectFor("hand-written").value).toBe("true");
    const badButton = [...document.body.querySelectorAll("button")].find((b) =>
      b.textContent?.includes('"nope"'),
    );
    expect(badButton).toBeDefined();
    await act(async () => badButton!.click());
    expect(commit).toHaveBeenCalledWith(TASK_AGENT_SPOTLIGHT_OVERRIDES_KEY, {
      "hand-written": true,
    });
  });

  it("treats a null clearing marker as Inherit and clears it with the explicit null button", async () => {
    const commit = vi.fn();
    const host = mount(spotlightEntry({ reviewer: null, scout: true }), commit);
    expect(selectFor("reviewer").value).toBe("");
    const clear = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === "Clear marker ✕",
    );
    expect(clear).toBeDefined();
    await act(async () => {
      clear!.click();
    });
    expect(commit).toHaveBeenCalledWith(TASK_AGENT_SPOTLIGHT_OVERRIDES_KEY, { scout: true });
  });
});
