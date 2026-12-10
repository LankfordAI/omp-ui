// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { remoteOwnedState, rpcTabState } from "../test/fixtures";
import type { RpcTabState } from "../store";
import { emptySessionRuntime } from "../lib/rpc-types";
import type { CapabilitySnapshot } from "@omp-ui/core/capabilities";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
Object.assign(window, { ompBackend: {} });
// Dynamic import: store.ts captures window.ompBackend at module evaluation.
const { useStore } = await import("../store");
const { HostRunControls } = await import("./HostRunControls");

const TAB = "host-controls-tab";
const INSTANCE = "inst-remote";
const LOCAL_TAB = "local-tab";

const withVersion = (ompVersion: string | null): CapabilitySnapshot =>
  ({ ompVersion }) as unknown as CapabilitySnapshot;

const real = {
  continueRun: useStore.getState().continueRun,
  deliverQueue: useStore.getState().deliverQueue,
};

beforeEach(() => {
  useStore.setState({ state: remoteOwnedState(TAB, INSTANCE) });
});

afterEach(() => {
  for (const [key, fn] of Object.entries(real)) {
    (useStore.setState as (patch: object) => void)({
      [key]: fn,
    });
  }
});

let root: Root | null = null;

function mount(node: ReactNode): void {
  if (root !== null) act(() => root!.unmount());
  document.body.replaceChildren();
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(node));
}

function setTab(patch: Partial<RpcTabState> = {}): void {
  useStore.setState({ rpc: { [TAB]: rpcTabState({ capabilities: withVersion("19.1.0"), ...patch }) } });
}

const buttons = (): HTMLButtonElement[] =>
  [...document.body.querySelectorAll<HTMLButtonElement>("button")];
const click = (el: Element | undefined): void => {
  expect(el).toBeDefined();
  act(() => (el as HTMLButtonElement).click());
};
const byText = (text: string): HTMLButtonElement[] =>
  buttons().filter((b) => (b.textContent ?? "").includes(text));

describe("HostRunControls", () => {
  const queued = { ...emptySessionRuntime(), queuedMessageCount: 2 };

  it("offers continue on an idle remote session and fires it", () => {
    const continueRun = vi.fn(async () => true);
    useStore.setState({ continueRun });
    setTab({ status: "ready" });
    mount(<HostRunControls tabId={TAB} disabled={false} />);
    click(byText("Continue")[0]);
    expect(continueRun).toHaveBeenCalledWith(TAB);
    expect(byText("Deliver queue")).toHaveLength(0);
  });

  it("swaps continue for deliver-queue while a turn streams with input queued", () => {
    const deliverQueue = vi.fn(async () => true);
    useStore.setState({ deliverQueue });
    setTab({ status: "running", session: queued });
    mount(<HostRunControls tabId={TAB} disabled={false} />);
    expect(byText("Continue")).toHaveLength(0);
    click(byText("Deliver queue")[0]);
    expect(deliverQueue).toHaveBeenCalledWith(TAB);
  });

  it("shows neither on a streaming turn with nothing queued — Stop owns that", () => {
    setTab({ status: "running" });
    mount(<HostRunControls tabId={TAB} disabled={false} />);
    expect(byText("Continue")).toHaveLength(0);
    expect(byText("Deliver queue")).toHaveLength(0);
  });

  it("keeps continue available while the run waits on background work", () => {
    setTab({ status: "running", awaitingAsyncWork: true });
    mount(<HostRunControls tabId={TAB} disabled={false} />);
    expect(byText("Continue")).toHaveLength(1);
  });

  it("sends nothing when the gate is closed, and nothing further once latched", () => {
    const continueRun = vi.fn(async () => false);
    useStore.setState({ continueRun });
    setTab({ status: "ready", capabilities: withVersion("19.0.1") });
    mount(<HostRunControls tabId={TAB} disabled={false} />);
    expect(document.body.textContent).toBe("");

    setTab({ status: "ready", capabilities: withVersion("19.0.1"), hostControlsUnsupported: true });
    mount(<HostRunControls tabId={TAB} disabled={false} />);
    const button = byText("Continue")[0];
    expect(button.disabled).toBe(true);
    click(button);
    expect(continueRun).not.toHaveBeenCalled();
  });

  it("renders nothing on a local tab", () => {
    useStore.setState({ state: null });
    setTab({ status: "ready" });
    mount(<HostRunControls tabId={LOCAL_TAB} disabled={false} />);
    expect(document.body.textContent).toBe("");
  });
});
