// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { backendState } from "../../test/fixtures";
import type * as Platform from "../../lib/platform";

const platform = vi.hoisted(() => ({ IS_ELECTRON: false }));
vi.mock("../../lib/platform", async (load) => ({
  ...await load<typeof Platform>(),
  get IS_ELECTRON() { return platform.IS_ELECTRON; },
}));

it("locks web and boot overrides, routes stop locally and clears sensitive status on disable", async () => {
  const setPersistentAgentsEnabled = vi.fn(async () => {});
  const setNativeSharingEnabled = vi.fn(async () => {});
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ompBackend", { setPersistentAgentsEnabled, setNativeSharingEnabled });
  // Both modules initialize the store against window.ompBackend at import time.
  const { useStore } = await import("../../store");
  const { ExperimentalPage } = await import("./ExperimentalPage");
  const original = useStore.getState();
  const el = document.createElement("div");
  const root = createRoot(el);
  const features = { hostId: "local", isolation: "blocked", reason: "Private runtime unavailable", override: null, pendingStops: 2 } as const;
  const submitAgent = vi.fn(async () => ({ status: "blocked" as const, reason: "Restricted operation", id: "stop", itemId: null, revision: 0 }));
  const toggle = () => el.querySelector<HTMLButtonElement>('[aria-label="Persistent Agents"]')!;
  const shareToggle = () => el.querySelector<HTMLButtonElement>('[aria-label="Native session sharing"]')!;
  const off = backendState({ persistentAgentsEnabled: false, agentFeatures: features });
  try {
    useStore.setState({ state: off, submitAgent });
    act(() => root.render(<ExperimentalPage />));
    expect(toggle().disabled).toBe(true);
    expect(shareToggle().disabled).toBe(true);
    expect(el.textContent).not.toContain(features.reason);
    expect(el.textContent).toContain("Pending stops: 2");
    platform.IS_ELECTRON = true;
    act(() => root.render(<ExperimentalPage />));
    await act(async () => shareToggle().click());
    expect(setNativeSharingEnabled).toHaveBeenCalledWith(true);
    act(() => useStore.setState({ state: { ...off, agentFeatures: { ...features, override: true } } }));
    expect(toggle().disabled).toBe(true);
    expect(el.textContent).toContain("locked on");
    expect(el.textContent).toContain(features.reason);
    act(() => { useStore.setState({ state: off }); });
    await act(async () => toggle().click());
    expect(setPersistentAgentsEnabled).toHaveBeenCalledWith(true);
    act(() => useStore.setState({ state: { ...off, persistentAgentsEnabled: true, agentsProtocol: 1,
      agentFeatures: { ...features, isolation: "verified", reason: null } } }));
    await act(async () => Array.from(el.querySelectorAll("button")).find(b => b.textContent === "Stop all agents")!.click());
    expect(submitAgent).toHaveBeenCalledWith(expect.objectContaining({ target: null, intent: { kind: "stopAll" }, expectedRevision: 0 }), "local");
    expect(el.textContent).toContain("Restricted operation");
    act(() => { useStore.setState({ state: off }); });
    expect(el.textContent).not.toContain("Restricted operation");
    expect(el.textContent).not.toContain("Stop all agents");
  } finally {
    act(() => root.unmount());
    useStore.setState(original, true);
    platform.IS_ELECTRON = false;
    vi.unstubAllGlobals();
  }
});
