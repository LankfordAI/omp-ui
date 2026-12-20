// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdvisorStatsView } from "@omp-ui/core/advisor-stats";
import type { WatchdogDocument, WatchdogFileView, WatchdogRosterResult } from "@omp-ui/core/types";
import { rpcTabState } from "../test/fixtures";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
HTMLElement.prototype.scrollIntoView = vi.fn();

const empty = (): WatchdogDocument => ({ instructions: null, maxNotesPerUpdate: null, advisors: [] });
const fileView = (scope: "user" | "project", over: Partial<WatchdogFileView> = {}): WatchdogFileView => ({
  scope, path: `/${scope}/WATCHDOG.yml`, exists: true, hash: "h1", document: empty(), blocking: [], notices: [], ...over,
});
const roster = (project: Partial<WatchdogFileView> = {}): WatchdogRosterResult => ({
  status: "available",
  user: fileView("user"),
  project: fileView("project", project),
  ompVersion: null,
  effective: [
    { name: "writer", slug: "writer", sourcePath: "/p", sourceScope: "project", model: null, tools: ["read", "write"], toolsExplicit: true, enabled: true, instructions: null, maxNotesPerUpdate: null },
  ],
  sharedInstructions: [],
  otherFiles: [],
  warnings: [],
});

const backendMock = {
  getWatchdogRoster: vi.fn(async () => roster({ document: { ...empty(), advisors: [{ name: "writer", model: null, tools: ["read", "write"], instructions: null, enabled: null, maxNotesPerUpdate: null }] } })),
  setWatchdogRoster: vi.fn(async () => roster()),
  restartSession: vi.fn(async () => true),
};
Object.assign(window, { ompBackend: backendMock });

const { useStore } = await import("../store");
const { AdvisorRosterView, AdvisorRosterEditor } = await import("./AdvisorRoster");

let root: Root | null = null;
async function mount(node: React.ReactNode): Promise<void> {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(node));
  await act(async () => {});
}
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  vi.clearAllMocks();
});
const btn = (text: string) =>
  [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === text)!;

const stats = (over: Partial<AdvisorStatsView> = {}): AdvisorStatsView => ({
  available: true, configured: true, active: true, model: "x/y", subscription: false,
  contextWindow: 1000, contextTokens: 500, cost: 0.5, totalTokens: 100, advisors: [], configWarnings: [], ...over,
});
const member = (name: string, status: "running" | "paused" | "no_model", model: string | null = null) => ({
  name, status, model, contextWindow: 1000, contextTokens: 100, cost: 0.1, totalTokens: 10, yielded: null,
});

describe("AdvisorRosterView", () => {
  it("renders one row per member with status, tools and the file-change mark", async () => {
    useStore.setState({ rpc: { t: rpcTabState({ advisorStats: stats({ advisors: [member("writer", "running", "p/m"), member("ghost", "no_model")] }) }) } });
    await mount(<AdvisorRosterView tabId="t" instanceId={null} cwd="/p" />);
    const text = document.body.textContent!;
    expect(text).toContain("writer");
    expect(text).toContain("Running");
    expect(text).toContain("No model");
    expect(text).toContain("p/m");
    expect(text).toContain("Can change files");
    expect(text).toContain("read, write");
  });

  it("shows the off ceiling, config warnings and the older-omp fallback", async () => {
    useStore.setState({ rpc: { t: rpcTabState({ advisorStats: stats({ configured: false, configWarnings: ["bad file"] }) }) } });
    await mount(<AdvisorRosterView tabId="t" instanceId={null} cwd="/p" />);
    expect(document.body.textContent).toContain("every entry is inactive");
    expect(document.body.textContent).toContain("bad file");
    await act(async () => root!.unmount());
    root = null;
    document.body.innerHTML = "";
    useStore.setState({ rpc: { t: rpcTabState({ advisorStats: stats() }) } });
    await mount(<AdvisorRosterView tabId="t" instanceId={null} cwd="/p" />);
    expect(document.body.textContent).toContain("older omp");
  });

  it("renders runtime-only get_state.advisors when advisorStats is unavailable", async () => {
    useStore.setState({
      rpc: {
        t: {
          ...rpcTabState(),
          session: {
            ...rpcTabState().session,
            advisorEnabled: true,
            advisors: [
              { name: "watchdog", status: "running", model: { provider: "anthropic", id: "claude-opus-4-6" } },
            ],
          },
          advisorStats: null,
        },
      },
    });
    await mount(<AdvisorRosterView tabId="t" instanceId={null} cwd="/p" />);
    const text = document.body.textContent ?? "";
    expect(text).toContain("watchdog");
    expect(text).toContain("anthropic/claude-opus-4-6");
    expect(text).toContain("Running");
    expect(text).not.toContain("descendant advisor spend");
  });

  it("merges get_state.advisors wire status/model with advisorStats accounting", async () => {
    useStore.setState({
      rpc: {
        t: {
          ...rpcTabState(),
          session: {
            ...rpcTabState().session,
            advisorEnabled: true,
            advisors: [
              { name: "watchdog", status: "paused", model: { provider: "anthropic", id: "claude-opus-4-6" } },
            ],
          },
          advisorStats: {
            available: true,
            configured: true,
            active: true,
            model: "anthropic/claude-sonnet-4-5",
            subscription: false,
            contextWindow: 200_000,
            contextTokens: 20_000,
            cost: 0.42,
            totalTokens: 50_000,
            advisors: [
              {
                name: "watchdog",
                model: "anthropic/claude-sonnet-4-5",
                status: "running",
                contextWindow: 200_000,
                contextTokens: 20_000,
                cost: 0.42,
                totalTokens: 50_000,
                yielded: false,
              },
            ],
            configWarnings: [],
          },
        },
      },
    });
    await mount(<AdvisorRosterView tabId="t" instanceId={null} cwd="/p" />);
    const text = document.body.textContent ?? "";
    expect(text).toContain("watchdog");
    expect(text).toContain("Paused");
    expect(text).toContain("anthropic/claude-opus-4-6");
    expect(text).toContain("10.0%");
    expect(text).toContain("$0.42");
  });

  it("retains extension-only rows with accounting when get_state.advisors omits them", async () => {
    useStore.setState({
      rpc: {
        t: {
          ...rpcTabState(),
          session: {
            ...rpcTabState().session,
            advisorEnabled: true,
            advisors: [],
          },
          advisorStats: stats({
            advisors: [member("legacy-reviewer", "running", "openai/gpt-5")],
          }),
        },
      },
    });
    await mount(<AdvisorRosterView tabId="t" instanceId={null} cwd="/p" />);
    const text = document.body.textContent ?? "";
    expect(text).toContain("legacy-reviewer");
    expect(text).toContain("openai/gpt-5");
    expect(text).toContain("$0.10");
  });
});

describe("AdvisorRosterEditor", () => {
  it("saves a project edit with the loaded hash and offers restart for live sessions", async () => {
    useStore.setState({ state: null });
    await mount(<AdvisorRosterEditor scopeCwd="/p" instanceId={null} />);
    await act(async () => btn("Add advisor").click());
    const name = document.body.querySelectorAll<HTMLInputElement>('input[aria-label="Advisor"]');
    expect(name.length).toBe(2);
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(name[1], "fresh");
      name[1]!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => btn("Save").click());
    expect(backendMock.setWatchdogRoster).toHaveBeenCalledTimes(1);
    const req = (backendMock.setWatchdogRoster.mock.calls[0] as unknown as [{ scope: string; scopeCwd: string; baseHash: string; document: WatchdogDocument }])[0];
    expect(req).toMatchObject({ scope: "project", scopeCwd: "/p", baseHash: "h1" });
    expect(req.document.advisors.map((a) => a.name)).toEqual(["writer", "fresh"]);
    expect(document.body.textContent).toContain("until restarted");
  });

  it("keeps the draft and shows the error when a save is rejected", async () => {
    backendMock.setWatchdogRoster.mockRejectedValueOnce(new Error("changed on disk"));
    await mount(<AdvisorRosterEditor scopeCwd="/p" instanceId={null} />);
    await act(async () => btn("Add advisor").click());
    await act(async () => {
      const el = document.body.querySelectorAll<HTMLInputElement>('input[aria-label="Advisor"]')[1]!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, "x");
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => btn("Save").click());
    expect(document.body.textContent).toContain("changed on disk");
    expect(document.body.querySelectorAll('input[aria-label="Advisor"]').length).toBe(2);
  });

  it("offers known tool chips but does not offer `ida`", async () => {
    backendMock.getWatchdogRoster.mockResolvedValueOnce(roster({
      document: { ...empty(), advisors: [{ name: "w", model: null, tools: ["read"], instructions: null, enabled: null, maxNotesPerUpdate: null }] },
    }));
    await mount(<AdvisorRosterEditor scopeCwd="/p" instanceId={null} />);
    expect(btn("read")).toBeTruthy();
    expect(btn("ida")).toBeUndefined();
  });

  it("disables Save and editing when the file has blocking problems, and never targets project without a cwd", async () => {
    backendMock.getWatchdogRoster.mockResolvedValueOnce(roster({ blocking: ["/p: unknown key"] }));
    await mount(<AdvisorRosterEditor scopeCwd="/p" instanceId={null} />);
    expect(document.body.textContent).toContain("unknown key");
    expect(btn("Save").disabled).toBe(true);
    expect(btn("Add advisor").disabled).toBe(true);
    await act(async () => root!.unmount());
    root = null;
    document.body.innerHTML = "";
    await mount(<AdvisorRosterEditor scopeCwd={null} instanceId={null} />);
    expect(btn("Project").disabled).toBe(true);
  });
});
