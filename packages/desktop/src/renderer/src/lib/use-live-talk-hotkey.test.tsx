// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { backendState, rpcTabState } from "../test/fixtures";
import type { LiveSnapshot } from "@omp-ui/core/live-voice";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
Object.assign(window, { ompBackend: {} });
// store.ts captures window.ompBackend at module evaluation; seed first.
const { useStore } = await import("../store");
const { useLiveTalkHotkey } = await import("./use-live-talk-hotkey");

const TAB = "tab-live";
const setLiveTalking = vi.fn(async () => {});
const setLiveTalkLocked = vi.fn(async () => {});
const cancelLiveTalking = vi.fn();
let root: Root | null = null;

const OPEN: LiveSnapshot = { phase: "muted", levels: null, turns: [], ended: false, error: null, connectionId: null };

const seed = (live: LiveSnapshot | null = OPEN): void => {
  useStore.setState({
    activeTabId: TAB,
    rpc: { [TAB]: rpcTabState({ live }) },
    liveVoice: { [TAB]: { armed: true, parked: false, pending: false, talking: false } },
    setLiveTalking,
    setLiveTalkLocked,
    cancelLiveTalking,
  });
};

function Probe({ viewed, frame = null }: { viewed: boolean; frame?: HTMLIFrameElement | null }) {
  useLiveTalkHotkey(TAB, viewed, frame);
  return null;
}

const mount = (viewed = true, frame: HTMLIFrameElement | null = null): void => {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(<Probe viewed={viewed} frame={frame} />));
};

const press = (type: "keydown" | "keyup", init: KeyboardEventInit = {}, target: EventTarget = window): void => {
  act(() => { target.dispatchEvent(new KeyboardEvent(type, { key: "r", bubbles: true, ...init })); });
};

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  act(() => root?.unmount());
  useStore.setState({ state: null });
  root = null;
  document.body.innerHTML = "";
});

describe("useLiveTalkHotkey (ADR-0070)", () => {
  it("R down talks and keyup releases", () => {
    seed();
    mount();
    press("keydown");
    expect(setLiveTalking).toHaveBeenLastCalledWith(TAB, true);
    press("keyup");
    expect(setLiveTalking).toHaveBeenLastCalledWith(TAB, false);
    expect(setLiveTalking).toHaveBeenCalledTimes(2);
  });

  it("follows a rebound hold-to-talk key (issue #998)", () => {
    seed();
    useStore.setState({ state: backendState({ keybindings: { holdToTalk: "t" } }) });
    mount();
    press("keydown");
    expect(setLiveTalking).not.toHaveBeenCalled();
    press("keydown", { key: "t" });
    expect(setLiveTalking).toHaveBeenLastCalledWith(TAB, true);
    press("keyup", { key: "t" });
    expect(setLiveTalking).toHaveBeenLastCalledWith(TAB, false);
  });

  it("ignores an auto-repeat keydown", () => {
    seed();
    mount();
    press("keydown", { repeat: true });
    expect(setLiveTalking).not.toHaveBeenCalled();
    press("keydown");
    press("keydown", { repeat: true });
    expect(setLiveTalking).toHaveBeenCalledTimes(1);
  });

  it("ignores R typed in a textarea", () => {
    seed();
    mount();
    const area = document.createElement("textarea");
    document.body.append(area);
    press("keydown", {}, area);
    expect(setLiveTalking).not.toHaveBeenCalled();
  });

  it("window blur while held releases", () => {
    seed();
    mount();
    press("keydown");
    act(() => { window.dispatchEvent(new Event("blur")); });
    expect(setLiveTalking).toHaveBeenLastCalledWith(TAB, false);
    expect(setLiveTalking).toHaveBeenCalledTimes(2);
  });

  it("unmount while held releases", () => {
    seed();
    mount();
    press("keydown");
    act(() => root!.unmount());
    root = null;
    expect(setLiveTalking).toHaveBeenLastCalledWith(TAB, false);
    expect(setLiveTalking).toHaveBeenCalledTimes(2);
  });

  it("does nothing while the tab is unviewed", () => {
    seed();
    mount(false);
    press("keydown");
    press("keyup");
    expect(setLiveTalking).not.toHaveBeenCalled();
  });

  it("does nothing once the snapshot has ended", () => {
    seed({ ...OPEN, ended: true });
    mount();
    press("keydown");
    press("keyup");
    expect(setLiveTalking).not.toHaveBeenCalled();
  });

  it("handles R hold and release inside a same-origin plan iframe and rebinds on load", () => {
    seed();
    const frame = document.createElement("iframe");
    document.body.append(frame);
    mount(true, frame);
    const childWin = frame.contentWindow!;
    press("keydown", {}, childWin);
    expect(setLiveTalking).toHaveBeenLastCalledWith(TAB, true);
    press("keyup", {}, childWin);
    expect(setLiveTalking).toHaveBeenLastCalledWith(TAB, false);
    expect(setLiveTalking).toHaveBeenCalledTimes(2);

    act(() => { frame.dispatchEvent(new Event("load")); });
    press("keydown", {}, childWin);
    expect(setLiveTalking).toHaveBeenLastCalledWith(TAB, true);
    press("keyup", {}, childWin);
    expect(setLiveTalking).toHaveBeenLastCalledWith(TAB, false);
    expect(setLiveTalking).toHaveBeenCalledTimes(4);
  });

  it("ignores R typed into a textarea inside the child iframe (cross-realm isTypingTarget)", () => {
    seed();
    const frame = document.createElement("iframe");
    document.body.append(frame);
    mount(true, frame);
    const childDoc = frame.contentDocument!;
    const childWin = frame.contentWindow!;
    const area = childDoc.createElement("textarea");
    childDoc.body.append(area);
    const ChildKeyboardEvent = (childWin as Window & typeof globalThis).KeyboardEvent;
    act(() => {
      area.dispatchEvent(new ChildKeyboardEvent("keydown", { key: "r", bubbles: true }));
    });
    expect(setLiveTalking).not.toHaveBeenCalled();
  });

  it("keeps hold across parent-to-iframe focus transfer and releases on real child blur", () => {
    seed();
    const frame = document.createElement("iframe");
    document.body.append(frame);
    mount(true, frame);
    const childWin = frame.contentWindow!;

    press("keydown");
    expect(setLiveTalking).toHaveBeenLastCalledWith(TAB, true);
    const activeEl = vi.spyOn(document, "activeElement", "get").mockReturnValue(frame);
    try {
      act(() => { window.dispatchEvent(new Event("blur")); });
      expect(setLiveTalking).toHaveBeenCalledTimes(1);
    } finally {
      activeEl.mockRestore();
    }

    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    try {
      act(() => { childWin.dispatchEvent(new Event("blur")); });
      expect(setLiveTalking).toHaveBeenLastCalledWith(TAB, false);
      expect(setLiveTalking).toHaveBeenCalledTimes(2);
    } finally {
      hasFocus.mockRestore();
    }
  });

  it("resets a held key latch when live.connectionId changes on reconnect", () => {
    seed({ ...OPEN, connectionId: "conn-1" });
    mount();
    press("keydown");
    expect(setLiveTalking).toHaveBeenLastCalledWith(TAB, true);
    act(() => {
      useStore.setState({
        rpc: { [TAB]: rpcTabState({ live: { ...OPEN, connectionId: "conn-2" } }) },
      });
    });
    expect(setLiveTalking).toHaveBeenLastCalledWith(TAB, false);
    press("keydown");
    expect(setLiveTalking).toHaveBeenLastCalledWith(TAB, true);
    expect(setLiveTalking).toHaveBeenCalledTimes(3);
  });

  it("toggles talk-lock on Shift+R, survives window blur while locked, and unlocks on bare R or Shift+R (ADR-0109)", () => {
    setLiveTalkLocked.mockClear();
    cancelLiveTalking.mockClear();
    seed();
    mount();
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "R", shiftKey: true, bubbles: true }));
    });
    expect(setLiveTalkLocked).toHaveBeenLastCalledWith(TAB, true);

    // Simulate store reflecting talkLocked: true
    act(() => {
      useStore.setState({
        liveVoice: { [TAB]: { armed: true, parked: false, pending: false, talking: true, talkLocked: true } },
      });
    });
    // Window blur must NOT release talk-lock
    act(() => { window.dispatchEvent(new Event("blur")); });
    expect(setLiveTalking).not.toHaveBeenCalledWith(TAB, false);
    expect(setLiveTalkLocked).toHaveBeenCalledTimes(1);

    // Bare R while locked unlocks and commits
    press("keydown");
    expect(setLiveTalkLocked).toHaveBeenLastCalledWith(TAB, false);
  });

  it("cancels active talking on Escape (ADR-0109)", () => {
    cancelLiveTalking.mockClear();
    seed();
    useStore.setState({
      liveVoice: { [TAB]: { armed: true, parked: false, pending: false, talking: true, talkLocked: true } },
    });
    mount();
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(cancelLiveTalking).toHaveBeenCalledWith(TAB);
  });
});
