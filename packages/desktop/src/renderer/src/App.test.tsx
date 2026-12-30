// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COMPACT_SHELL_QUERY, DOCKED_SIDEBAR_QUERY } from "./lib/responsive";
import { ANDROID_BACK_EVENT } from "./lib/android-back";
import { emptySessionRuntime } from "./lib/rpc-types";
import { backendState } from "./test/fixtures";
import type { RpcTabState, UiStore } from "./store";
import type { LifecycleSlice } from "./store/slices/lifecycle";
import type { BackendState, SessionSummary } from "@omp-ui/core/types";
import type { RoutinesState } from "@omp-ui/core/routine";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
Object.assign(window, { ompBackend: {} });
// The real ProjectQuickOpen mounts in the issue #915 tests below; its palette
// rows scroll on keyboard navigation and jsdom has no layout.
HTMLElement.prototype.scrollIntoView = vi.fn();

// The mock renders an aside so the shell tests can assert the sidebar mount
// (always present on desktop, zero tabs included — issue #919) through DOM
// presence.
vi.mock("./components/Sidebar", () => ({ Sidebar: () => <aside data-sidebar-mock /> }));
vi.mock("./components/RpcTab", () => ({ RpcTab: ({ tabId }: { tabId: string }) => <div data-rpc-tab={tabId} /> }));
vi.mock("./components/TerminalTab", () => ({ TerminalTab: ({ tabId }: { tabId: string }) => <div data-terminal-tab={tabId} /> }));
vi.mock("./components/CommandPalette", () => ({ CommandPalette: () => null, openPalette: vi.fn() }));
vi.mock("./components/AppUpdateCard", () => ({ AppUpdateCard: () => null }));
vi.mock("./components/OmpUpdateCard", () => ({ OmpUpdateCard: () => null }));
vi.mock("./components/DeleteSessionDialog", () => ({ DeleteSessionDialog: () => null }));
vi.mock("./components/ProjectPicker", () => ({ ProjectPicker: () => null }));
vi.mock("./components/CapabilitiesViewer", () => ({ CapabilitiesViewer: () => null }));
vi.mock("./components/Settings", () => ({ Settings: () => null }));
vi.mock("./components/routines/RoutinesView", () => ({ RoutinesView: () => <section data-routines-view-mock /> }));
vi.mock("./components/agents/AgentsView", () => ({ AgentsView: () => <button>Work queue</button> }));

// Dynamic imports are the module-loading boundary under test: ./backend and
// ./store capture window.ompBackend at evaluation, so the window stub above
// must land before they load.
const { useStore } = await import("./store");
const { backend } = await import("./backend");
const { default: App } = await import("./App");

let compact = true;
let docked = false;
type MediaListener = (event: MediaQueryListEvent) => void;
const mediaListeners = new Map<string, Set<MediaListener>>();

function mediaMatches(query: string): boolean {
  return query === COMPACT_SHELL_QUERY ? compact : query === DOCKED_SIDEBAR_QUERY ? docked : false;
}

function fireMedia(query: string, matches: boolean): void {
  if (query === COMPACT_SHELL_QUERY) compact = matches;
  else if (query === DOCKED_SIDEBAR_QUERY) docked = matches;
  mediaListeners.get(query)?.forEach((listener) => listener({ matches, media: query } as MediaQueryListEvent));
}
let root: Root | null = null;

function runtime(patch: Partial<RpcTabState> = {}): RpcTabState {
  return {
    status: "ready", items: [], transcriptRevision: 0, todos: [], model: null, availableModels: [], commands: [],
    activeTurnKeywords: [],
    session: emptySessionRuntime(), stats: null, subagents: [], subagentItems: {}, subagentRuns: {}, selectedSubagent: null,
    subagentMarkers: new Map(), stallCount: 0, extensionStatus: {},
    extensionQueue: [], busy: false, initialPrompt: null,
    hasRenamed: true, titleAttempt: null, plan: null, planReview: null, planText: null, planHtml: null, planDeferred: false,
    planReadiness: null, experimentProposal: null, approvalPrompt: null,
    planSourceKey: null, planVoice: { ready: false, busy: false, error: null },
    advisorStats: null, mcpStatus: null, advisorReply: true,
    capabilities: null, capabilitiesLoad: "idle", goal: null, loop: null, modelPresets: null, vibe: null, precise: null, preciseCorrections: null, sideQuestions: null, sideCommands: null, live: null, autoresearch: null, limits: null, contextBreakdown: null,
    asyncJobs: null, asyncNotices: {}, asyncJobsKill: null, asyncJobsKillError: null, sessionSpend: null, composerPredictions: null, stepSummaries: null, cacheWarming: null,
    subagentControlBusy: {}, subagentControlError: null,
    browserPane: { open: false, fullscreen: false, agentOpened: false, ensure: "idle", unavailableReason: null, state: null, frame: null },
    devicePane: { open: false, fullscreen: false, ensure: "idle", state: null, inventory: null, frame: null, streamGeneration: 0 },
    diffPane: { open: false, fullscreen: false, scope: "branch", anchorId: null, selectedPath: null, focusNonce: 0, viewedPaths: [] },
    editorPane: { open: false, fullscreen: false, openFiles: [], activePath: null, jumpNonce: 0 },
    ...patch,
  };
}

function seed(): void {
  useStore.setState({
    init: vi.fn(async () => {}),
    state: backendState({ guestSession: null }),
    tabs: [
      { tabId: "rpc", mode: "rpc-ui", projectCwd: "/p", hidden: false, instanceId: null },
      { tabId: "pty", mode: "pty", projectCwd: "/p", hidden: false, instanceId: null },
    ],
    activeTabId: "rpc",
    restoringTabs: false,
    rpc: { rpc: runtime({
      todos: [{ phase: "work", tasks: [{ content: "open", status: "pending" }] }],
      subagents: [{ id: "agent-1", name: "worker", status: "working" }],
      planReview: { request: { title: "Plan", planFilePath: "local://plan.md", planAbsPath: "/plan.md" }, frame: { id: "p" } },
    }) },
    compactSurface: null,
    sidebarCollapsed: false,
    lab: null,
    experimentDialog: null,
    // The quick-open tests open the overlay; reset so a stale open never
    // satisfies the next test's `not.toBeNull()` by leakage.
    projectQuickOpen: null,
    newSessionDialog: null,
    // Same leakage guard for the model-picker request (#1157).
    modelPickerTab: null,
    agentsView: null,
    routinesOpen: false,
    customizationsOpen: false,
    routinesState: null,
  });
}

function renderApp(): void {
  const host = document.createElement("div");
  host.id = "root";
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(<App />));
}

/** Lets App's lazily loaded views (Settings, RoutinesView, Fleet, …) resolve and commit. */
const settleLazy = () =>
  act(async () => {
    await vi.dynamicImportSettled();
  });

// One registered project, no sessions: the shell's "projects exist but none
// are open" fixture (issues #915/#916).
const projectState = (): BackendState =>
  backendState({
    projects: [
      {
        project: {
          path: "/p",
          name: "p",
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
        sessions: [],
      },
    ],
  });

// Minimal record so isChatTab classifies the focused tab as a chat.
const chatSummary = (): SessionSummary => ({
  tabId: "chat",
  sessionId: null,
  lineageDir: "omp-ui--p--chat",
  projectCwd: "/p",
  worktree: null,
  planImplementationSource: null,
  experiment: null,
  fleet: null,
  launchedAt: "t",
  mode: "rpc-ui",
  compactionMethod: null,
  approvalMode: null,
  serviceTier: null,
  model: null,
  thinkingLevel: null,
  advisor: false,
  advisorModel: null,
  subagentModels: null,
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
  chat: true,
  askSource: null,
  cachedTitle: null,
  cachedModified: null,
  agentMode: "build",
  title: "Brainstorm",
  status: null,
  live: "live",
  pendingPlan: null,
  planSettle: null,
  streamStalled: false,
});

beforeEach(() => {
  compact = true;
  docked = false;
  mediaListeners.clear();
  Object.defineProperty(window, "matchMedia", { configurable: true, value: vi.fn((query: string) => ({
    media: query,
    get matches() { return mediaMatches(query); },
    addEventListener: (_: string, listener: MediaListener) => {
      let set = mediaListeners.get(query);
      if (!set) mediaListeners.set(query, set = new Set());
      set.add(listener);
    },
    removeEventListener: (_: string, listener: MediaListener) => mediaListeners.get(query)?.delete(listener),
  })) });
  seed();
});

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  document.body.replaceChildren();
});

describe("compact App shell", () => {
  it("starts closed, swaps one surface, closes on tab and desktop transitions", () => {
    renderApp();
    expect(useStore.getState().compactSurface).toBeNull();
    const sessions = document.body.querySelector<HTMLButtonElement>('button .sr-only')?.parentElement as HTMLButtonElement;
    act(() => sessions.click());
    expect(useStore.getState().compactSurface).toBe("sessions");
    const card = document.body.querySelector<HTMLButtonElement>("[data-session-card-button]")!;
    act(() => card.click());
    expect(useStore.getState().compactSurface).toBe("session-card");
    act(() => useStore.setState({ activeTabId: "pty" }));
    expect(useStore.getState().compactSurface).toBeNull();
    act(() => { useStore.getState().showCompactSurface("sessions"); fireMedia(COMPACT_SHELL_QUERY, false); });
    expect(useStore.getState().compactSurface).toBeNull();
  });

  it("carries the active browser pane into compact mode and restores it on tab return", () => {
    compact = false;
    useStore.setState({ rpc: { rpc: runtime({
      browserPane: { open: true, fullscreen: false, agentOpened: false, ensure: "available", unavailableReason: null, state: null, frame: null },
    }) } });
    renderApp();
    act(() => fireMedia(COMPACT_SHELL_QUERY, true));
    expect(useStore.getState().compactSurface).toBe("browser-pane");
    act(() => useStore.setState({ activeTabId: "pty" }));
    expect(useStore.getState().compactSurface).toBeNull();
    act(() => useStore.setState({ activeTabId: "rpc" }));
    expect(useStore.getState().compactSurface).toBe("browser-pane");
  });

  it("badges the session card button with the pending plan and keeps every tab mounted", () => {
    renderApp();
    expect(document.body.querySelector("[data-session-card-badge]")?.textContent).toBe("1");
    expect(document.body.querySelector('[data-rpc-tab="rpc"]')).not.toBeNull();
    expect(document.body.querySelector('[data-terminal-tab="pty"]')).not.toBeNull();
    expect(document.body.querySelector('[data-terminal-tab="pty"]')?.parentElement?.style.display).toBe("none");
  });

  it("is the window's drag surface with every control carved out (issue #121)", () => {
    renderApp();
    const nav = document.body.querySelector("nav")!;
    expect(nav.className).toContain("[app-region:drag]");

    // A drag region swallows every pointer event, so each control must sit
    // inside a no-drag box under the nav (SessionHud's #108 contract).
    const carvedOut = (el: HTMLElement): boolean => {
      for (let n: HTMLElement | null = el; n; n = n.parentElement) {
        if (n.classList.contains("[app-region:no-drag]")) return true;
        if (n === nav) return false;
      }
      return false;
    };
    const controls = [...nav.querySelectorAll<HTMLElement>("button")];
    expect(controls.length).toBe(3);
    for (const control of controls) expect(carvedOut(control)).toBe(true);

    // The title must not be the flex-1 box: a no-drag flex-1 would leave no
    // grabbable row at all (#108).
    const title = controls[1]!;
    expect(title.className).not.toContain("flex-1");
    expect(title.parentElement!.className).toContain("flex-1");
    expect(title.parentElement!.classList.contains("[app-region:no-drag]")).toBe(false);
  });

  it("docks the sidebar: the hamburger toggles collapse and the title is plain text (issue #1015)", () => {
    docked = true;
    useStore.setState({ sidebarCollapsed: false });
    renderApp();
    const nav = document.body.querySelector("nav")!;
    const controls = [...nav.querySelectorAll<HTMLButtonElement>("button")];
    expect(controls.length).toBe(2);
    const title = nav.querySelector("span.flex-1 > span")!;
    expect(title.tagName).toBe("SPAN");
    expect(title.closest("button")).toBeNull();
    const hamburger = controls[0]!;
    expect(hamburger.querySelector(".sr-only")?.textContent).toBe("Collapse sidebar");
    act(() => hamburger.click());
    expect(useStore.getState().sidebarCollapsed).toBe(true);
    expect(useStore.getState().compactSurface).toBeNull();
    expect(hamburger.querySelector(".sr-only")?.textContent).toBe("Expand sidebar");
    act(() => hamburger.click());
    expect(useStore.getState().sidebarCollapsed).toBe(false);
  });

  it("closes the sessions sheet when the sidebar docks (issue #1015)", () => {
    useStore.setState({ sidebarCollapsed: false });
    renderApp();
    act(() => useStore.getState().showCompactSurface("sessions"));
    expect(useStore.getState().compactSurface).toBe("sessions");
    act(() => fireMedia(DOCKED_SIDEBAR_QUERY, true));
    expect(useStore.getState().compactSurface).toBeNull();
  });

  it("reserves no native caption strip outside the Electron shell", () => {
    // jsdom's UA carries no `Electron/`, so this covers the remote web client:
    // a phone must not lose 132px to buttons that do not exist.
    renderApp();
    const nav = document.body.querySelector<HTMLElement>("nav")!;
    expect(nav.style.paddingLeft).toBe("");
    expect([...nav.children].some((c) => (c as HTMLElement).style.width !== "")).toBe(false);
  });
});

describe("desktop merged title bar (issues #59/#60)", () => {
  beforeEach(() => {
    compact = false;
  });

  it("packs sidebar chrome and the session HUD into one flat strip", async () => {
    renderApp();
    await settleLazy();
    const header = document.body.querySelector("header")!;
    expect(header.querySelector('button[aria-label="Collapse sidebar"]')).not.toBeNull();
    // New session and Add project live in the sidebar header now (issue #919):
    // an expanded sidebar leaves the strip with neither.
    expect(header.querySelector('button[aria-label="add project"]')).toBeNull();
    expect(header.querySelector('button[aria-label="New session — pick a project"]')).toBeNull();
    // the rpc-ui HUD rides the same strip: its title menu
    expect(header.querySelector('[aria-haspopup="menu"]')).not.toBeNull();
    // no noise texture — the overlay can only paint a flat colour (#59); the
    // fill is the void plane token (opaque at glass Off, ADR-0026)
    expect(header.className).not.toContain("ambient");
    expect(header.className).toContain("chrome-void");
  });

  it("reserves no native caption strip outside the Electron shell (issue #122)", () => {
    // The remote web client is served this same bundle in an ordinary browser
    // tab, where jsdom's UA (like the browser's) carries no `Electron/`: the
    // strip must run the full window width rather than park 132px of dead
    // space where native window controls would be, squeezing the HUD.
    renderApp();
    const header = document.body.querySelector<HTMLElement>("header")!;
    expect(header.style.paddingLeft).toBe("");
    expect([...header.children].some((c) => (c as HTMLElement).style.width !== "")).toBe(false);
  });

  it("shows no HUD controls for a terminal tab and toggles the sidebar from the strip", () => {
    renderApp();
    act(() => useStore.setState({ activeTabId: "pty" }));
    const header = document.body.querySelector("header")!;
    expect(header.querySelector('[aria-haspopup="menu"]')).toBeNull();
    expect(header.querySelector('button[aria-label="Collapse sidebar"]')).not.toBeNull();
    act(() => (header.querySelector('button[aria-label="Collapse sidebar"]') as HTMLButtonElement).click());
    expect(useStore.getState().sidebarCollapsed).toBe(true);
  });

  it("keeps the sidebar toggle with zero tabs", () => {
    useStore.setState({ tabs: [], activeTabId: null, state: projectState() });
    renderApp();
    const header = document.body.querySelector("header")!;
    expect(header.querySelector('button[aria-label="Collapse sidebar"]')).not.toBeNull();
  });
});

describe("update restore surface (issue #99)", () => {
  it("shows Restoring sessions in place of Welcome, then swaps to Welcome", () => {
    useStore.setState({ tabs: [], activeTabId: null, restoringTabs: true });
    renderApp();

    expect(document.body.textContent).toContain("Restoring sessions");
    expect(document.body.textContent).not.toContain("Add project");

    act(() => useStore.setState({ restoringTabs: false }));
    expect(document.body.textContent).toContain("Add project");
  });
});

describe("new-session entry points (issues #915/#919)", () => {
  const pressModShiftN = (): void => {
    document.body.focus();
    act(() => {
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { key: "n", ctrlKey: true, shiftKey: true, bubbles: true }),
      );
    });
  };

  const pressModShiftO = (): void => {
    document.body.focus();
    act(() => {
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { key: "O", ctrlKey: true, shiftKey: true, bubbles: true }),
      );
    });
  };

  it("opens the project quick-open with zero tabs instead of erroring", async () => {
    useStore.setState({
      tabs: [],
      activeTabId: null,
      errorNotices: [],
      state: projectState(),
    });
    const spawnSession = vi.fn();
    (backend as unknown as Record<string, unknown>).spawnSession = spawnSession;
    renderApp();
    pressModShiftN();
    await act(async () => {});

    expect(spawnSession).not.toHaveBeenCalled();
    // The issue #789 noCurrentSession notice is gone: the overlay replaced the
    // error path, so nothing lands in the notices wall.
    expect(useStore.getState().errorNotices).toEqual([]);
    expect(useStore.getState().projectQuickOpen).not.toBeNull();
  });

  it("shows the title-bar New session only while the sidebar is collapsed", () => {
    compact = false;
    useStore.setState({ tabs: [], activeTabId: null, state: projectState() });
    renderApp();
    const header = document.body.querySelector("header")!;
    const newSession = (): HTMLButtonElement | null =>
      header.querySelector<HTMLButtonElement>('button[aria-label="New session — pick a project"]');
    // Expanded: the sidebar header carries the one New session button.
    expect(newSession()).toBeNull();

    act(() => useStore.setState({ sidebarCollapsed: true }));
    // Collapsed: it sits right after the toggle and opens the overlay.
    const toggle = header.querySelector<HTMLButtonElement>('button[aria-label="Expand sidebar"]')!;
    expect(toggle.nextElementSibling).toBe(newSession());
    act(() => newSession()!.click());
    expect(useStore.getState().projectQuickOpen).not.toBeNull();

    act(() => useStore.setState({ sidebarCollapsed: false, projectQuickOpen: null }));
    expect(newSession()).toBeNull();
  });

  it("opens the overlay for a focused project tab instead of spawning", async () => {
    const spawnSession = vi.fn();
    (backend as unknown as Record<string, unknown>).spawnSession = spawnSession;
    renderApp();
    pressModShiftN();
    await act(async () => {});

    expect(spawnSession).not.toHaveBeenCalled();
    expect(useStore.getState().projectQuickOpen).not.toBeNull();
  });

  it("opens the quick-open on a chat tab instead of spawning a chat inline", async () => {
    // The quick-open orders Chat first for a focused chat, so a bare
    // Enter there still starts another chat; the key itself never spawns.
    const chat: SessionSummary = { ...chatSummary(), tabId: "chat" };
    const newChat = vi.fn(async () => "fresh-chat");
    useStore.setState({
      state: backendState({ chats: [chat] }),
      tabs: [
        { tabId: "rpc", mode: "rpc-ui", projectCwd: "/p", hidden: false, instanceId: null },
        { tabId: "pty", mode: "pty", projectCwd: "/p", hidden: false, instanceId: null },
        { tabId: "chat", mode: "rpc-ui", projectCwd: "/p", hidden: false, instanceId: null },
      ],
      activeTabId: "chat",
      newChat,
    });
    const spawnSession = vi.fn();
    (backend as unknown as Record<string, unknown>).spawnSession = spawnSession;
    renderApp();
    pressModShiftN();
    await act(async () => {});

    expect(newChat).not.toHaveBeenCalled();
    expect(spawnSession).not.toHaveBeenCalled();
    expect(useStore.getState().projectQuickOpen).not.toBeNull();
  });

  it("mod+shift+o starts a chat from a project tab without the quick-open (issue #962)", async () => {
    const newChat = vi.fn(async () => "fresh-chat");
    useStore.setState({ newChat });
    renderApp();
    pressModShiftO();
    await act(async () => {});

    expect(newChat).toHaveBeenCalledExactlyOnceWith();
    expect(useStore.getState().projectQuickOpen).toBeNull();
  });

  it("mod+o opens the New session dialog seeded with the focused tab, mid-draft (issue #964)", () => {
    useStore.setState({
      tabs: [{ tabId: "remote", mode: "rpc-ui", projectCwd: "/srv/p", hidden: false, instanceId: "inst-1" }],
      activeTabId: "remote",
      newSessionDialog: null,
    });
    renderApp();
    // A composer draft holds focus: a mod combo still reaches the window map.
    const draft = document.createElement("textarea");
    document.body.append(draft);
    draft.focus();
    act(() => {
      draft.dispatchEvent(new KeyboardEvent("keydown", { key: "o", ctrlKey: true, bubbles: true }));
    });

    expect(useStore.getState().newSessionDialog).toMatchObject({ projectCwd: "/srv/p", instanceId: "inst-1", where: "here" });
    expect(useStore.getState().projectQuickOpen).toBeNull();
    draft.remove();
  });
});

describe("always-mounted sidebar (issue #919)", () => {
  beforeEach(() => {
    compact = false;
  });

  it("mounts the sidebar beside Welcome with zero tabs", () => {
    useStore.setState({ tabs: [], activeTabId: null, state: projectState() });
    renderApp();
    expect(document.body.querySelector("aside")).not.toBeNull();
    // Welcome still fills the empty canvas.
    expect(document.body.textContent).toContain("Add project");
    expect(document.body.textContent).toContain(`Reopen a finished session from Settled in the sidebar — or start a new one with ${"Ctrl+Shift+N"}.`.slice(0, 20));
  });

  it("keeps the sidebar mounted when every tab is hidden", () => {
    useStore.setState({
      state: projectState(),
      tabs: [
        { tabId: "rpc", mode: "rpc-ui", projectCwd: "/p", hidden: true, instanceId: null },
        { tabId: "pty", mode: "pty", projectCwd: "/p", hidden: true, instanceId: null },
      ],
    });
    renderApp();
    expect(document.body.querySelector("aside")).not.toBeNull();
  });
});

// issue #926: a settle (process exit, hibernation) hides its tab in one
// commit, so the canvas falls back to Welcome instead of parking the user
// on the exit card; the card only resurfaces via openSession.
describe("settled sessions leave the canvas (issue #926)", () => {
  beforeEach(() => {
    compact = false;
  });

  it("renders Welcome with no exit card when the last visible tab settles", () => {
    useStore.setState({
      state: projectState(),
      tabs: [{ tabId: "rpc", mode: "rpc-ui", projectCwd: "/p", hidden: false, instanceId: null }],
      activeTabId: "rpc",
    });
    renderApp();

    // The real settle boundary: init wires main's onPtyExit and
    // onSessionHibernated straight onto this store action, so calling it is
    // the same commit the dead gates fire.
    act(() => (useStore.getState() as UiStore & LifecycleSlice).teardownProcess("rpc", 0));

    expect(useStore.getState().tabs.find((t) => t.tabId === "rpc")?.hidden).toBe(true);
    expect(useStore.getState().activeTabId).toBeNull();
    // Welcome fills the canvas (the zero-tab contract, #919)…
    expect(document.body.textContent).toContain("Add project");
    expect(document.body.textContent).toContain(`Reopen a finished session from Settled in the sidebar — or start a new one with ${"Ctrl+Shift+N"}.`.slice(0, 20));
    // …and the exit card never reaches it.
    expect(document.body.textContent).not.toContain("Agent exited");
  });

  // issue #1296: the settle releases focus instead of hopping to the last
  // visible survivor, so Welcome shows even with another visible tab open;
  // the sibling stays mounted, resumable from the sidebar.
  it("renders Welcome over a still-mounted sibling when the focused tab settles", () => {
    useStore.setState({
      state: projectState(),
      tabs: [
        { tabId: "rpc", mode: "rpc-ui", projectCwd: "/p", hidden: false, instanceId: null },
        { tabId: "other", mode: "rpc-ui", projectCwd: "/p", hidden: false, instanceId: null },
      ],
      activeTabId: "rpc",
    });
    renderApp();

    act(() => (useStore.getState() as UiStore & LifecycleSlice).teardownProcess("rpc", 0));

    expect(useStore.getState().activeTabId).toBeNull();
    // Welcome on the canvas even though a visible sibling remains…
    expect(document.body.textContent).toContain("Add project");
    // …and the sibling is still mounted, just not painted.
    const sibling = document.body.querySelector('[data-tab-id="other"]');
    expect(sibling).not.toBeNull();
    expect((sibling as HTMLElement).style.display).toBe("none");
  });
});

// issue #1157: mod+shift+m asks the store to open the focused tab's model
// picker. App refuses wherever no consuming ModelSelector is mounted and
// visible; the request must never be set in those states.
describe("model picker hotkey (issue #1157)", () => {
  // The issue #926 block above ends on teardownProcess, which leaves
  // `exited: { rpc: 0 }` behind and seed() doesn't clear it; a stale exit
  // mark would trip the handler's exited-session refusal on every case here.
  beforeEach(() => {
    useStore.setState({ exited: {} });
  });

  const pressModShiftM = (): void => {
    document.body.focus();
    act(() => {
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { key: "M", ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }),
      );
    });
  };

  // The default picker fixture: a ready rpc-ui tab with a catalog and every
  // refusal gate closed. Each case patches one gate back on.
  const pickerRpc = (patch: Partial<RpcTabState> = {}): RpcTabState =>
    runtime({ availableModels: [{ id: "m", name: "M", provider: "p" }], planReview: null, ...patch });

  it("opens the picker for the focused ready rpc-ui tab", () => {
    useStore.setState({ rpc: { rpc: pickerRpc() } });
    renderApp();
    pressModShiftM();

    expect(useStore.getState().modelPickerTab).toBe("rpc");
  });

  it("opens the picker on a chat tab, which carries a main model (ADR-0059)", () => {
    const chat: SessionSummary = { ...chatSummary(), tabId: "chat" };
    useStore.setState({
      state: backendState({ chats: [chat] }),
      tabs: [
        { tabId: "rpc", mode: "rpc-ui", projectCwd: "/p", hidden: false, instanceId: null },
        { tabId: "chat", mode: "rpc-ui", projectCwd: "/p", hidden: false, instanceId: null },
      ],
      activeTabId: "chat",
      rpc: { rpc: pickerRpc(), chat: pickerRpc() },
    });
    renderApp();
    pressModShiftM();

    expect(useStore.getState().modelPickerTab).toBe("chat");
  });

  it("refuses a focused terminal tab", () => {
    useStore.setState({ activeTabId: "pty", rpc: { rpc: pickerRpc() } });
    renderApp();
    pressModShiftM();

    expect(useStore.getState().modelPickerTab).toBeNull();
  });

  it("refuses while the subagent view replaces the composer (issue #421)", () => {
    useStore.setState({ rpc: { rpc: pickerRpc({ selectedSubagent: "agent-1" }) } });
    renderApp();
    pressModShiftM();

    expect(useStore.getState().modelPickerTab).toBeNull();
  });

  it("refuses while a plan review is open", () => {
    useStore.setState({
      rpc: { rpc: pickerRpc({
        planReview: { request: { title: "Plan", planFilePath: "local://plan.md", planAbsPath: "/plan.md" }, frame: { id: "p" } },
        planDeferred: false,
      }) },
    });
    renderApp();
    pressModShiftM();

    expect(useStore.getState().modelPickerTab).toBeNull();
  });

  it("refuses when the model catalog is empty", () => {
    useStore.setState({ rpc: { rpc: runtime({ planReview: null }) } });
    renderApp();
    pressModShiftM();

    expect(useStore.getState().modelPickerTab).toBeNull();
  });

  it("refuses an exited session", () => {
    useStore.setState({ exited: { rpc: 0 }, rpc: { rpc: pickerRpc() } });
    renderApp();
    pressModShiftM();

    expect(useStore.getState().modelPickerTab).toBeNull();
  });
});

describe("Agents workspace", () => {
  const view = { page: "queue", ref: null, threadId: null, itemId: null } as const;
  const enabled = backendState({ persistentAgentsEnabled: true });

  it("keeps the same session mounted, suppresses its controls and shortcuts, and returns focus on close", async () => {
    compact = false;
    const { setPlanMode, toggleConsole, openSearch, openModelPicker } = useStore.getState();
    const calls = { setPlanMode: vi.fn(async () => {}), toggleConsole: vi.fn(), openSearch: vi.fn(), openModelPicker: vi.fn() };
    useStore.setState({ ...calls, state: enabled, exited: {}, rpc: { rpc: runtime({ availableModels: [{ id: "m", name: "M", provider: "p" }] }) } });
    try {
      renderApp();
      await settleLazy();
      const tab = document.querySelector<HTMLElement>('[data-tab-id="rpc"]')!;
      const trigger = document.querySelector<HTMLButtonElement>('[aria-label="Collapse sidebar"]')!;
      trigger.focus();
      act(() => useStore.setState({ agentsView: view }));
      await settleLazy();
      expect(tab.style.display).toBe("none");
      expect(document.querySelector("header")?.textContent).toContain("Agents");
      expect(document.querySelector('header [aria-haspopup="menu"]')).toBeNull();
      expect(document.body.textContent).toContain("Work queue");
      expect(document.activeElement?.textContent).toBe("Work queue");
      for (const key of ["f", "j", "P", "M"]) {
        act(() => {
          document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", {
            key, ctrlKey: true, shiftKey: key === key.toUpperCase(), bubbles: true, cancelable: true,
          }));
        });
      }
      for (const call of Object.values(calls)) expect(call).not.toHaveBeenCalled();
      act(() => useStore.getState().closeAgents());
      expect(tab.isConnected).toBe(true);
      expect(tab.style.display).toBe("block");
      expect(document.activeElement).toBe(trigger);
    } finally {
      act(() => useStore.setState({ setPlanMode, toggleConsole, openSearch, openModelPicker }));
    }
  });

  it("returns to the same compact browser pane on native Back", async () => {
    const rpc = runtime();
    rpc.browserPane.open = true;
    useStore.setState({ state: enabled, rpc: { rpc } });
    renderApp();
    expect(useStore.getState().compactSurface).toBe("browser-pane");
    act(() => useStore.setState({ agentsView: view }));
    await settleLazy();
    expect(useStore.getState().compactSurface).toBeNull();
    const back = new Event(ANDROID_BACK_EVENT, { cancelable: true });
    act(() => { window.dispatchEvent(back); });
    expect(back.defaultPrevented).toBe(true);
    expect(useStore.getState().agentsView).toBeNull();
    expect(useStore.getState().compactSurface).toBe("browser-pane");
  });

  it("dismisses the compact drawer, hides the session card button, and cannot resurrect the view on re-enable", async () => {
    useStore.setState({ state: enabled });
    renderApp();
    act(() => useStore.getState().showCompactSurface("sessions"));
    act(() => useStore.setState({ agentsView: view }));
    await settleLazy();
    expect(useStore.getState().compactSurface).toBeNull();
    expect(document.querySelector("nav")?.textContent).toContain("Agents");
    expect(document.querySelector("nav [data-session-card-button]")).toBeNull();
    act(() => useStore.setState({ state: backendState({ persistentAgentsEnabled: false }) }));
    expect(useStore.getState().agentsView).toBeNull();
    act(() => useStore.setState({ state: enabled }));
    expect(document.body.textContent).not.toContain("Work queue");
    expect(document.querySelector("nav [data-session-card-button]")).not.toBeNull();
  });
});

describe("Routines view gate (ADR-0100, issue #1261)", () => {
  beforeEach(() => {
    compact = false;
  });

  it("renders the Routines view only while the gate is on and closes it when the gate turns off", async () => {
    useStore.setState({ state: backendState({ routinesEnabled: true }), routinesOpen: true });
    renderApp();
    await settleLazy();
    expect(document.body.querySelector("[data-routines-view-mock]")).not.toBeNull();
    expect(document.body.querySelector('[data-tab-id="rpc"]')!.getAttribute("style")).toContain("display: none");
    act(() => useStore.setState({ state: backendState({ routinesEnabled: false }) }));
    await settleLazy();
    expect(document.body.querySelector("[data-routines-view-mock]")).toBeNull();
    expect(useStore.getState().routinesOpen).toBe(false);
  });

  it("refuses to open the view while the gate is off", () => {
    useStore.setState({ state: backendState({ routinesEnabled: false }), routinesOpen: false });
    useStore.getState().openRoutines();
    expect(useStore.getState().routinesOpen).toBe(false);
  });
});

describe("Routines desktop sidebar takeover & TitleBar (issue #1284)", () => {
  const routinesSnapshot = (machineLabel: string): RoutinesState => ({
    enabled: true,
    machineLabel,
    routines: [],
    runs: [],
    activeRunTabId: null,
    defaultWarnCostUsd: 2,
    defaultMaxCostUsd: 5,
  });

  it("keeps the app Sidebar mounted while RoutinesView is open on desktop, updates TitleBar host label, hides collapsed New session button, and keeps RoutinesView mounted", async () => {
    compact = false;
    useStore.setState({
      state: backendState({ routinesEnabled: true }),
      routinesOpen: false,
      routinesState: routinesSnapshot("work-laptop"),
      sidebarCollapsed: false,
    });
    renderApp();

    expect(document.body.querySelector("[data-sidebar-mock]")).not.toBeNull();
    await settleLazy();
    expect(document.body.querySelector("[data-routines-view-mock]")).toBeNull();

    act(() => useStore.setState({ routinesOpen: true }));
    await settleLazy();

    // Like Artifacts, Routines no longer replaces the app Sidebar.
    expect(document.body.querySelector("[data-sidebar-mock]")).not.toBeNull();
    expect(document.body.querySelector("[data-routines-view-mock]")).not.toBeNull();
    expect(document.body.querySelector("header")?.textContent).toContain("Routines on work-laptop");

    act(() => useStore.setState({ sidebarCollapsed: true }));

    const newSessionLabel = "New session — pick a project";
    const expandLabel = "Expand sidebar";
    expect(document.body.querySelector(`button[aria-label="${newSessionLabel}"]`)).toBeNull();
    const expandBtn = document.body.querySelector<HTMLButtonElement>(`button[aria-label="${expandLabel}"]`);
    expect(expandBtn).not.toBeNull();

    act(() => expandBtn!.click());
    expect(useStore.getState().sidebarCollapsed).toBe(false);

    act(() => useStore.getState().closeRoutines());
    await settleLazy();
    expect(document.body.querySelector("[data-sidebar-mock]")).not.toBeNull();
    expect(document.body.querySelector("[data-routines-view-mock]")).toBeNull();
  });

  it("keeps the app Sidebar mounted on compact shells while Routines is open", async () => {
    compact = true;
    useStore.setState({
      state: backendState({ routinesEnabled: true }),
      routinesOpen: true,
      routinesState: routinesSnapshot("work-laptop"),
    });
    renderApp();
    await settleLazy();

    expect(document.body.querySelector("[data-sidebar-mock]")).not.toBeNull();
    expect(document.body.querySelector("[data-routines-view-mock]")).not.toBeNull();
  });
});

describe("Routines top-bar host dropdown (issue #1306)", () => {
  it("renders plain text with zero remote instances and a host dropdown menu when remote instances exist", () => {
    compact = false;
    const selectRoutinesHost = vi.fn((id: string | null) => useStore.setState({ routinesInstanceId: id }));
    useStore.setState({
      state: backendState({
        routinesEnabled: true,
        remoteInstances: [],
      }),
      routinesOpen: true,
      routinesInstanceId: null,
      routinesState: {
        enabled: true,
        machineLabel: "fw16",
        routines: [],
        runs: [],
        activeRunTabId: null,
        defaultWarnCostUsd: 2,
        defaultMaxCostUsd: 5,
      },
      selectRoutinesHost,
    });
    renderApp();
    expect(document.body.querySelector("[data-routines-host-plain]")?.textContent).toBe("Routines on fw16");
    expect(document.body.querySelector("[data-routines-host-trigger]")).toBeNull();

    // Add a remote instance: trigger button appears and opens the host menu.
    act(() =>
      useStore.setState({
        state: backendState({
          routinesEnabled: true,
          remoteInstances: [
            {
              id: "inst-studio",
              nickname: "studio",
              url: "https://studio.tailnet:4677",
              status: "joined",
              error: null,
              version: "0.38.1",
              projects: [],
              modelFavorites: [],
              routinesEnabled: true,
            },
          ],
        }),
      }),
    );
    const trigger = document.body.querySelector<HTMLButtonElement>("[data-routines-host-trigger]");
    expect(trigger).not.toBeNull();
    expect(trigger!.textContent).toContain("fw16");
    act(() => trigger!.click());
    const remoteOption = document.body.querySelector<HTMLButtonElement>('[data-routines-host-option="inst-studio"]');
    expect(remoteOption).not.toBeNull();
    act(() => remoteOption!.click());
    expect(selectRoutinesHost).toHaveBeenCalledWith("inst-studio");
    expect(document.body.querySelector("[data-routines-host-trigger]")?.textContent).toContain("studio");
  });
});

describe("Home navigation (issue #1327)", () => {
  it("goHome returns the main pane to Welcome while keeping mounted tabs in the DOM hidden", async () => {
    compact = false;
    useStore.setState({
      state: projectState(),
      tabs: [
        { tabId: "rpc", mode: "rpc-ui", projectCwd: "/p", hidden: false, instanceId: null },
      ],
      activeTabId: "rpc",
      artifacts: null,
      routinesOpen: false,
      fleet: null,
      stats: null,
      lab: null,
      fleetTerminal: null,
    });
    renderApp();

    const tabHost = document.body.querySelector<HTMLElement>('[data-tab-id="rpc"]')!;
    expect(tabHost.style.display).toBe("block");
    expect(document.body.querySelector("h1")?.textContent).not.toBe("omp-ui");

    act(() => useStore.getState().goHome());

    expect(tabHost.isConnected).toBe(true);
    expect(tabHost.style.display).toBe("none");
    expect(document.body.querySelector("h1")?.textContent).toBe("omp-ui");

    // Also works from a full-pane overlay like Routines or Fleet.
    act(() => useStore.setState({ fleet: { machines: null, loading: false, error: null, audit: null, updateAll: null } }));
    await settleLazy();
    expect(document.body.querySelector("h1")?.textContent).not.toBe("omp-ui");

    act(() => useStore.getState().goHome());
    await settleLazy();
    expect(useStore.getState().fleet).toBeNull();
    expect(tabHost.isConnected).toBe(true);
    expect(tabHost.style.display).toBe("none");
    expect(document.body.querySelector("h1")?.textContent).toBe("omp-ui");
  });
});

describe("guest shell (experimental native sharing)", () => {
  const guest = {
    guestId: "guest-1",
    shareId: "share-1",
    tabId: "rpc",
    role: "viewer" as const,
    displayName: "Alex",
    hostLabel: "devbox",
  };

  it("hides sidebar and admin chrome and shows the host and role", async () => {
    compact = false;
    useStore.setState({
      state: backendState({ guestSession: guest }),
      nativeSharePresence: { rpc: [{ guestId: "guest-1", displayName: "Alex", role: "viewer" }] },
    });
    renderApp();
    await settleLazy();
    expect(document.querySelector("[data-sidebar-mock]")).toBeNull();
    expect(document.querySelector("[data-rpc-tab='rpc']")).not.toBeNull();
    expect(document.body.textContent).toContain("devbox");
    expect(document.body.textContent).toContain("View-only");
    expect(document.body.textContent).toContain("Alex");
    expect(document.body.textContent).not.toContain("New session");
    expect(document.body.textContent).not.toContain("Fleet");
    expect(document.body.textContent).not.toContain("Settings");
  });

  it("shows the collaborating role for a participant guest", async () => {
    useStore.setState({
      state: backendState({ guestSession: { ...guest, role: "participant" } }),
      nativeSharePresence: {},
    });
    renderApp();
    await settleLazy();
    expect(document.body.textContent).toContain("Collaborating as Alex");
    expect(document.querySelector("[data-rpc-tab='rpc']")).not.toBeNull();
  });

  it("attaches the shared tab directly without calling openSession and suppresses owner hotkeys", async () => {
    const { openSession, openProjectQuickOpen } = useStore.getState();
    const openSessionSpy = vi.fn(async () => {});
    const quickOpenSpy = vi.fn();
    useStore.setState({
      state: backendState({ guestSession: guest }),
      tabs: [],
      activeTabId: null,
      openSession: openSessionSpy,
      openProjectQuickOpen: quickOpenSpy,
    });
    try {
      renderApp();
      await settleLazy();
      expect(openSessionSpy).not.toHaveBeenCalled();
      expect(useStore.getState().tabs.some((t) => t.tabId === "rpc")).toBe(true);
      expect(useStore.getState().activeTabId).toBe("rpc");
      act(() => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "N", ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
      });
      expect(quickOpenSpy).not.toHaveBeenCalled();
    } finally {
      act(() => useStore.setState({ openSession, openProjectQuickOpen }));
    }
  });

  it("renders a neutral boot shell on web while state is null and mounts GuestShell directly once resolved", async () => {
    useStore.setState({ state: null });
    renderApp();
    expect(document.querySelector("[data-remote-boot]")).not.toBeNull();
    expect(document.querySelector("[data-sidebar-mock]")).toBeNull();
    expect(document.body.querySelector("h1")).toBeNull();

    act(() => {
      useStore.setState({ state: backendState({ guestSession: guest }) });
    });
    await settleLazy();
    expect(document.querySelector("[data-remote-boot]")).toBeNull();
    expect(document.querySelector("[data-sidebar-mock]")).toBeNull();
    expect(document.querySelector("[data-rpc-tab='rpc']")).not.toBeNull();
    expect(document.body.textContent).toContain("devbox");
  });
});

describe("native share dialog dismissal in the full App", () => {
  it("closes via the Close button when Remote access is off", async () => {
    useStore.setState({
      state: backendState({
        nativeSharingEnabled: true,
        projects: [{
          project: {
            path: "/p", name: "p", addedAt: "", lastModel: null, lastThinkingLevel: null,
            lastAdvisor: null, lastAdvisorModel: null, defaultModel: null, defaultAdvisorModel: null,
            browserClock: false, councilRoster: null, knowledgeHome: null, repositoryKey: null, icon: null,
          },
          sessions: [{
            tabId: "rpc", projectCwd: "/p", mode: "rpc-ui", cachedTitle: "T", cachedModified: "",
            title: "T", status: null, live: "live", pendingPlan: null, planSettle: null,
            streamStalled: false, private: false, chat: false,
          } as never],
        }],
      }),
      remote: {
        status: "stopped", enabled: false, bind: "localhost", port: 0,
        tlsMode: "off", tlsFingerprint: null, advertiseLan: false, token: "",
        hasPassword: false, urls: [], tokenUrls: [], webBundleMissing: false, error: null,
      },
      shareLiveTab: null,
      nativeShareDialogTab: "rpc",
    });
    renderApp();
    await settleLazy();
    expect(document.body.textContent).toContain("Remote access is off");
    const close = [...document.body.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Close")!;
    expect(close).toBeDefined();
    act(() => {
      close.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      close.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      close.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
      close.click();
    });
    expect(useStore.getState().nativeShareDialogTab).toBeNull();
    expect(document.body.textContent).not.toContain("Remote access is off");
  });

  it("renders the full-surface Access ended alert in GuestShell when guestRevokedReason is set", async () => {
    useStore.setState({
      state: backendState({
        guestSession: {
          guestId: "g-1",
          shareId: "s-1",
          tabId: "rpc",
          role: "participant",
          displayName: "Alex",
          hostLabel: "devbox",
        },
      }),
      guestRevokedReason: "guest-kicked",
    });
    renderApp();
    await settleLazy();
    expect(document.body.textContent).toContain("Access ended");
    expect(document.body.textContent).toContain("You were removed from this shared session by the host.");
    expect(document.body.textContent).toContain("devbox");
  });
});
