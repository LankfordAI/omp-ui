// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decodeBrowserPaneFrame, type BrowserPaneFrameHeader, type BrowserPanePickResult } from "@omp-ui/core/browser-pane";
import type { ProjectGroup, SessionSummary } from "@omp-ui/core/types";
import { backendState, remoteInstance, rpcTabState } from "../../test/fixtures";
import { createFramePainter } from "../../lib/browser-pane-frame";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  electron: false,
  header: { width: 1280, height: 800, dsf: 1 } as BrowserPaneFrameHeader | null,
  observers: [] as ((entries: { contentRect: { width: number; height: number } }[]) => void)[],
  cropFrame: vi.fn(async () => new Uint8Array([0xff, 0xd8, 1])),
  stampImage: vi.fn(async () => new Uint8Array([9, 9, 9])),
}));

vi.mock("../../lib/platform", () => ({
  get IS_ELECTRON() {
    return mocks.electron;
  },
  IS_MAC: false,
  IS_WINDOWS: false,
}));

// jsdom has no 2d context or createImageBitmap; the painter's own contract is
// covered by the frame lib. Here it only answers "which frame is on screen".
vi.mock("../../lib/browser-pane-frame", () => ({
  createFramePainter: vi.fn(() => ({
    write() {},
    jpeg: async () => new Uint8Array([0xff, 0xd8]),
    header: () => mocks.header,
    dispose() {},
  })),
  cropFrame: mocks.cropFrame,
}));

// jsdom has no OffscreenCanvas; the stamp's own geometry is covered by the
// clock-stamp lib. Here it only answers "were the stamped bytes handed back".
vi.mock("../../lib/clock-stamp", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  stampImage: mocks.stampImage,
}));

class ResizeObserverStub {
  constructor(cb: (entries: { contentRect: { width: number; height: number } }[]) => void) {
    mocks.observers.push(cb);
  }
  observe() {}
  disconnect() {}
}
(globalThis as Record<string, unknown>).ResizeObserver = ResizeObserverStub;

const ompBackend = {
  onBrowserPaneFrame: vi.fn(),
  browserPaneEnsure: vi.fn(async () => ({ status: "not-live" as const })),
  browserPaneSubscribe: vi.fn(),
  browserPaneResize: vi.fn(),
  browserPaneInput: vi.fn(),
  browserPaneNavigate: vi.fn(),
  browserPanePick: vi.fn<(tabId: string, x: number, y: number) => Promise<BrowserPanePickResult>>(async () => ({
    status: "miss",
  })),
};
Object.assign(window, { ompBackend });
// Dynamic imports are required because store.ts captures window.ompBackend at module evaluation.
const { useStore } = await import("../../store");
const { BrowserPane } = await import("./BrowserPane");

const TAB = "tab-browser";
const INSTANCE = "inst-remote";

const session: SessionSummary = {
  tabId: TAB,
  sessionId: "s",
  lineageDir: "lineage",
  projectCwd: "/remote/p",
  launchedAt: "t",
  mode: "rpc-ui",
  worktree: null,
  planImplementationSource: null, experiment: null, fleet: null,
  agentMode: "build",
  compactionMethod: null,
  approvalMode: null,
  serviceTier: null,
  model: null,
  thinkingLevel: null,
  advisor: false,
  advisorModel: null, subagentModels: null,
 proposedPlans: [],
 autoTitled: false,
 snoozed: false,
 snoozedUntilMs: null,
 reminderAtMs: null,
 pinnedAtMs: null,
 settledAtMs: null,
 heldPrompt: null,
 scheduledPrompt: null,
 routine: null,
 pullRequests: [],
 autoSettleOnMerge: null,
 capabilityOverrides: null,
 private: false,
 chat: false,
 askSource: null,
  cachedTitle: "Remote session",
  cachedModified: "t",
  title: "Remote session",
  status: "complete",
  live: "live",
  pendingPlan: null,
  planSettle: null,
  streamStalled: false,
};

const group: ProjectGroup = {
  project: {
    path: "/remote/p",
    name: "P",
    addedAt: "t",
    lastModel: null,
    lastThinkingLevel: null,
    lastAdvisor: null,
    lastAdvisorModel: null,
    defaultModel: null,
    defaultAdvisorModel: null,
    browserClock: false,
    councilRoster: null,
    knowledgeHome: null,
    repositoryKey: null,
    icon: null,
  },
  sessions: [session],
};

/** The tab under a remote instance in the given status; local when null. `clock` turns the project's browser clock on. `url` is the page the pane shows. */
function seed(
  instanceStatus: "joined" | "unreachable" | null,
  clock = false,
  url = "https://localhost:5173/",
): void {
  const seeded: ProjectGroup = clock ? { ...group, project: { ...group.project, browserClock: true } } : group;
  useStore.setState({
    state: backendState(
      instanceStatus === null
        ? { projects: [seeded] }
        : { projects: [], remoteInstances: [remoteInstance({ id: INSTANCE, status: instanceStatus, projects: [seeded] })] },
    ),
    activeTabId: TAB,
    rpc: {
      [TAB]: rpcTabState({
        browserPane: {
          open: true,
          fullscreen: false,
          agentOpened: false,
          ensure: "available",
          unavailableReason: null,
          state: {
            url,
            title: "app",
            loading: false,
            canGoBack: true,
            canGoForward: false,
            alive: true,
            agent: "attached",
          },
          frame: { width: 1280, height: 800, dsf: 1 },
        },
      }),
    },
  });
}

let root: Root | null = null;

function render(): void {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(<BrowserPane tabId={TAB} posture="split" />));
}

const canvas = (): HTMLCanvasElement => document.body.querySelector("canvas")!;
const proxy = (): HTMLInputElement => document.body.querySelector('input[aria-hidden="true"]')!;
const button = (label: string): HTMLButtonElement | null =>
  document.body.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

function pointerDown(): void {
  const event = new PointerEvent("pointerdown", { bubbles: true, button: 0, buttons: 1 });
  Object.defineProperty(event, "offsetX", { value: 10 });
  Object.defineProperty(event, "offsetY", { value: 20 });
  act(() => canvas().dispatchEvent(event));
}

/** Everything the pane can send toward the page, fired once each. */
function exerciseInputs(): void {
  pointerDown();
  act(() => canvas().dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 120, cancelable: true })));
  act(() => proxy().dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "a" })));
  act(() => button("Reload")?.click());
  act(() => mocks.observers.at(-1)?.([{ contentRect: { width: 640.4, height: 400.6 } }]));
}

beforeEach(() => {
  mocks.electron = false;
  mocks.header = { width: 1280, height: 800, dsf: 1 };
  mocks.observers.length = 0;
  vi.clearAllMocks();
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

describe("BrowserPane JPEG frame decoding", () => {
  it.each([null, "joined"] as const)("passes the browser wire decoder for owner %s", (owner) => {
    seed(owner);
    render();
    expect(createFramePainter).toHaveBeenCalledExactlyOnceWith(canvas(), expect.any(Function), decodeBrowserPaneFrame);
  });
});

describe("BrowserPane while the owning instance is down (issue #416)", () => {
  it("dims the retained page during an outage and restores visibility on rejoin (#547)", () => {
    seed("joined");
    render();
    expect(getComputedStyle(canvas()).opacity).toBe("1");

    act(() => seed("unreachable"));
    const dimmedOpacity = Number(getComputedStyle(canvas()).opacity);
    expect(dimmedOpacity).toBeGreaterThan(0);
    expect(dimmedOpacity).toBeLessThan(1);

    act(() => seed("joined"));
    expect(getComputedStyle(canvas()).opacity).toBe("1");
  });

  it("sends nothing toward the page, then re-subscribes and forwards input once it rejoins", () => {
    mocks.electron = true;
    seed("unreachable");
    render();

    exerciseInputs();
    expect(ompBackend.browserPaneInput).not.toHaveBeenCalled();
    expect(ompBackend.browserPaneNavigate).not.toHaveBeenCalled();
    expect(ompBackend.browserPaneResize).not.toHaveBeenCalled();
    expect(ompBackend.browserPaneSubscribe).not.toHaveBeenCalled();
    // The toolbar reads as inert, not broken.
    expect(button("Reload")?.disabled).toBe(true);

    act(() => seed("joined"));
    expect(ompBackend.browserPaneSubscribe).toHaveBeenCalledTimes(1);
    expect(ompBackend.browserPaneSubscribe).toHaveBeenLastCalledWith(TAB, expect.any(String), true);
    expect(button("Reload")?.disabled).toBe(false);

    pointerDown();
    expect(ompBackend.browserPaneInput).toHaveBeenCalledWith(TAB, {
      type: "mouseDown",
      x: 10,
      y: 20,
      button: "left",
      clickCount: 1,
      modifiers: undefined,
    });
    act(() => button("Reload")!.click());
    expect(ompBackend.browserPaneNavigate).toHaveBeenCalledWith(TAB, { action: "reload" });
  });
});

describe("BrowserPane viewport sizing (#532)", () => {
  it("reports the box to main only from the desktop renderer", () => {
    seed(null);
    render();
    act(() => mocks.observers.at(-1)?.([{ contentRect: { width: 640.4, height: 400.6 } }]));
    expect(ompBackend.browserPaneResize).not.toHaveBeenCalled();
    act(() => root?.unmount());
    root = null;

    mocks.electron = true;
    render();
    act(() => mocks.observers.at(-1)!([{ contentRect: { width: 640.4, height: 400.6 } }]));
    expect(ompBackend.browserPaneResize).toHaveBeenCalledWith(TAB, 640, 401);
  });
});

describe("BrowserPane keyboard access", () => {
  it("puts the page surface in the tab order and hands its focus to the IME proxy", () => {
    seed(null);
    render();
    const surface = document.body.querySelector<HTMLElement>('[role="group"][tabindex="0"]');
    expect(surface).not.toBeNull();
    expect(surface!.contains(proxy())).toBe(true);
    expect(proxy().getAttribute("aria-hidden")).toBe("true");
    expect(proxy().tabIndex).toBe(-1);
    act(() => surface!.focus());
    expect(document.activeElement).toBe(proxy());
    act(() => proxy().dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "a" })));
    expect(ompBackend.browserPaneInput).toHaveBeenCalledWith(TAB, expect.objectContaining({ type: "char", keyCode: "a" }));
  });
});

describe("BrowserPane live IME composition (#541, #550)", () => {
  const compose = (type: string, data: string): void => {
    act(() => proxy().dispatchEvent(new CompositionEvent(type, { bubbles: true, data })));
  };
  const input = (data: string | null, isComposing = false): void => {
    proxy().value = data ?? "";
    act(() => proxy().dispatchEvent(new InputEvent("input", { bubbles: true, data, isComposing })));
  };

  it("forwards each preedit and commits it exactly once", () => {
    seed(null);
    render();
    compose("compositionstart", "");
    compose("compositionupdate", "ㅎ");
    compose("compositionupdate", "한");
    compose("compositionend", "한");
    input("한");
    expect(ompBackend.browserPaneInput.mock.calls).toEqual([
      [TAB, { type: "imeSetComposition", text: "ㅎ", selectionStart: 1, selectionEnd: 1 }],
      [TAB, { type: "imeSetComposition", text: "한", selectionStart: 1, selectionEnd: 1 }],
      [TAB, { type: "insertText", text: "한" }],
    ]);
  });

  it("clears live preedit before forwarding the IBus trailing commit", () => {
    seed(null);
    render();
    compose("compositionstart", "");
    compose("compositionupdate", "ㅎ");
    compose("compositionend", "");
    input("한");
    expect(ompBackend.browserPaneInput.mock.calls).toEqual([
      [TAB, { type: "imeSetComposition", text: "ㅎ", selectionStart: 1, selectionEnd: 1 }],
      [TAB, { type: "imeSetComposition", text: "", selectionStart: 0, selectionEnd: 0 }],
      [TAB, { type: "insertText", text: "한" }],
    ]);
    expect(proxy().value).toBe("");
  });

  it("sends nothing for an empty composition with no preedit", () => {
    seed(null);
    render();
    compose("compositionstart", "");
    compose("compositionend", "");
    expect(ompBackend.browserPaneInput).not.toHaveBeenCalled();
  });

  it("does not replay an outage commit on rejoin", () => {
    seed("joined");
    render();
    act(() => seed("unreachable"));
    compose("compositionstart", "");
    compose("compositionupdate", "한");
    compose("compositionend", "한");
    act(() => seed("joined"));
    input("한");
    expect(ompBackend.browserPaneInput).not.toHaveBeenCalled();
  });
});

describe("BrowserPane element hand-back (#544)", () => {
  it("consumes the page click, picks the mapped point, and keeps pick mode after a miss", async () => {
    seed(null);
    render();
    act(() => button("Attach an element to the prompt")!.click());
    await act(async () => {
      pointerDown();
      await Promise.resolve();
    });
    expect(ompBackend.browserPaneInput).not.toHaveBeenCalled();
    expect(ompBackend.browserPanePick).toHaveBeenCalledWith(TAB, 10, 20);
    expect(button("Attach an element to the prompt")?.getAttribute("aria-pressed")).toBe("true");
    act(() => proxy().dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Escape" })));
    expect(button("Attach an element to the prompt")?.getAttribute("aria-pressed")).toBe("false");
  });

  it("queues the cropped element with an actionable selector and URL", async () => {
    ompBackend.browserPanePick.mockResolvedValueOnce({
      status: "picked",
      selector: "#save",
      tag: "button",
      text: "Save",
      framed: false,
      rect: { x: 1, y: 2, width: 30, height: 20 },
    });
    seed(null);
    render();
    act(() => button("Attach an element to the prompt")!.click());
    await act(async () => {
      pointerDown();
      await Promise.resolve();
      await Promise.resolve();
    });
    const queued = useStore.getState().rpc[TAB]?.composerQueue;
    expect(queued?.text.at(-1)).toContain("https://localhost:5173/\nselector: #save — <button> \"Save\"");
    expect(queued?.images.at(-1)?.mimeType).toBe("image/jpeg");
  });
});

describe("BrowserPane browser clock (#642)", () => {
  const attach = async (): Promise<void> => {
    await act(async () => {
      button("Attach page to prompt")!.click();
      await Promise.resolve();
      await Promise.resolve();
    });
  };
  const queuedImages = () => useStore.getState().rpc[TAB]?.composerQueue?.images ?? [];

  it("shows no clock and hands back the unstamped frame when the project's clock is off", async () => {
    seed(null);
    render();
    expect(document.body.querySelector("time")).toBeNull();
    await attach();
    expect(mocks.stampImage).not.toHaveBeenCalled();
    expect(queuedImages().at(-1)).toMatchObject({ data: btoa(String.fromCharCode(0xff, 0xd8)), mimeType: "image/jpeg" });
  });

  it("shows the clock and hands back the stamped frame when the project's clock is on", async () => {
    seed(null, true);
    render();
    expect(document.body.querySelector('time[aria-label="System clock"]')).not.toBeNull();
    await attach();
    expect(queuedImages().at(-1)).toMatchObject({ data: btoa(String.fromCharCode(9, 9, 9)), mimeType: "image/jpeg" });
  });

  it("queues nothing and says so when stamping fails", async () => {
    mocks.stampImage.mockRejectedValueOnce(new Error("encode failed"));
    seed(null, true);
    render();
    const before = queuedImages().length;
    await attach();
    expect(queuedImages()).toHaveLength(before);
    expect(document.body.querySelector('[role="alert"]')?.textContent).toBe(
      "Couldn't stamp the clock on the screenshot — nothing was attached",
    );
  });
});

describe("BrowserPane loopback ownership chip (#1023)", () => {
  const chip = (): HTMLElement | null =>
    [...document.body.querySelectorAll("span")].find((el) => el.textContent?.startsWith("Loopback on")) ?? null;

  it("names the owning machine for a loopback page under a joined remote instance", () => {
    seed("joined");
    render();
    expect(chip()?.textContent).toContain("Loopback on box-a");
    // The banner tells the viewer which machine actually serves the page.
    expect(document.body.textContent).toContain(
      "This page is served from box-a’s loopback — the pane shows it through that machine",
    );
  });

  it("says nothing for a local owner: the address resolves right here", () => {
    seed(null);
    render();
    expect(chip()).toBeNull();
    expect(document.body.textContent).not.toContain("Loopback on");
  });

  it("says nothing when the remote page is not loopback", () => {
    seed("joined", false, "https://example.com/app");
    render();
    expect(chip()).toBeNull();
    expect(document.body.textContent).not.toContain("Loopback on");
  });
});
