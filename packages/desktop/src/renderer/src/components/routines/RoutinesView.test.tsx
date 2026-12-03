// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ROUTINE_HOST_MAX_CONCURRENT_RUNS,
  type RoutineCatalogSnapshot,
  type RoutineDryRunResult,
  type RoutineInput,
  type RoutinePatch,
  type RoutineRecord,
  type RoutineRunRow,
  type RoutinesState,
} from "@omp-ui/core/routine";
import type { CatalogModelOption } from "@omp-ui/core/types";
import { backendState, remoteInstance } from "../../test/fixtures";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
const backendMock = {
  artifactList: vi.fn(async () => ({
    artifacts: [] as unknown[],
    nextCursor: null,
    libraryBytesUsed: 0,
    totalCount: 0,
    pendingReviewCount: 0,
    pendingReviewPreview: [],
    origins: [],
  })),
  artifactDescribe: vi.fn(),
};
Object.assign(window, { ompBackend: backendMock });
// Dynamic import: store.ts captures window.ompBackend at module evaluation.
const { useStore } = await import("../../store");
const { RoutinesView } = await import("./RoutinesView");

const PROJECT = "/projects/one";
const CATALOG: RoutineCatalogSnapshot = {
  tools: [
    { key: "read", source: "builtin", group: "builtin", groupLabel: "Built-in tools", description: "Read files" },
    { key: "bash", source: "builtin", group: "builtin", groupLabel: "Built-in tools", description: "Run a shell" },
    { key: "mcp__gmail_list", source: "mcp", group: "mcp:gmail", groupLabel: "gmail", description: "" },
    { key: "mcp__gmail_send", source: "mcp", group: "mcp:gmail", groupLabel: "gmail", description: "" },
  ],
  staleServers: [],
  enumerationError: null,
  capturedAt: "2026-11-22T00:00:00.000Z",
};

function routine(patch: Partial<RoutineRecord> = {}): RoutineRecord {
  return {
    id: "a".repeat(22),
    name: "Morning overview",
    instructions: "Summarize my inbox.",
    schedule: { kind: "cron", expr: "0 8 * * 1-5" },
    timeZone: "UTC",
    destination: { projectCwd: PROJECT, workspace: "worktree" },
    mode: "build",
    model: null,
    thinkingLevel: null,
    spend: { warnUsd: null, maxUsd: null },
    // gmail_send was not in the catalog the user reviewed: drift.
    toolPolicy: { allow: ["read", "mcp__gmail_list"], deny: [], lastReviewedAt: "2026-11-01T00:00:00.000Z", reviewedCatalog: ["read", "bash", "mcp__gmail_list"] },
    scripts: { pre: "", post: "" },
    timeoutMinutes: null,
    notifications: { onStart: false, onComplete: false, onFail: false, onApproval: false, agentMessage: false },
    artifact: null,
    enabled: true,
    createdAt: "2026-11-01T00:00:00.000Z",
    nextRunAtMs: Date.UTC(2026, 10, 23, 8),
    lastRunAtMs: null,
    lastRunTabId: null,
    notices: [],
    ...patch,
  };
}

function run(patch: Partial<RoutineRunRow>): RoutineRunRow {
  return {
    id: `run-${patch.outcome ?? "on-time"}`,
    routineId: "a".repeat(22),
    routineName: "Morning overview",
    firedAtMs: Date.UTC(2026, 10, 21, 8),
    scheduledForMs: null,
    trigger: "clock",
    outcome: "on-time",
    tabId: null,
    reasonCode: null,
    missed: 0,
    pruned: false,
    staleCatalog: false,
    ...patch,
  };
}

function routinesState(patch: Partial<RoutinesState> = {}): RoutinesState {
  return {
    enabled: true,
    machineLabel: "work-laptop",
    routines: [routine()],
    runs: [],
    activeRunTabId: null,
    defaultWarnCostUsd: 2,
    defaultMaxCostUsd: 5,
    ...patch,
  };
}

const runRoutineNow = vi.fn();
const stopRoutineRun = vi.fn(async () => true);
const reportError = vi.fn();
const dryRunRoutine = vi.fn();
const loadRoutineToolCatalog = vi.fn(async () => CATALOG);
const readChatModels = vi.fn(async () => ({ models: [] as CatalogModelOption[], discovered: true, error: null }));
const closeRoutines = vi.fn();
const startGuidedRoutine = vi.fn<() => Promise<string | null>>(async () => "chat-guided");
let root: Root | null = null;

function render(): HTMLElement {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(<RoutinesView />));
  return host;
}

async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function buttonNamed(label: string): HTMLButtonElement {
  const found = [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
  if (!found) throw new Error(`no "${label}" button`);
  return found as HTMLButtonElement;
}

function routineTab(tab: "config" | "policy" | "history"): HTMLButtonElement {
  const found = document.querySelector<HTMLButtonElement>(`[data-routine-tab="${tab}"]`);
  if (!found) throw new Error(`no routine tab "${tab}"`);
  return found;
}

/** Wide-mode drill-down: a row click lands directly in the full editor. */
async function openEditor(id = "a".repeat(22)): Promise<void> {
  act(() => document.querySelector<HTMLElement>(`[data-routine-row="${id}"]`)!.click());
  await settle();
}

beforeEach(() => {
  // Wide shell: split list + editor.
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  });
  useStore.setState({
    state: backendState({
      routinesEnabled: true,
      projects: [
        {
          project: {
            path: PROJECT,
            name: "Project One",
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
    }),
    routinesState: routinesState(),
    routinesOpen: true,
    routinesInstanceId: null,
    routineFocusId: null,
    routineEditorDirty: false,
    pendingRoutineDiscard: null,
    sidebarCollapsed: false,
    closeRoutines,
    runRoutineNow,
    stopRoutineRun,
    reportError,
    dryRunRoutine,
    loadRoutineToolCatalog,
    readChatModels,
    startGuidedRoutine,
  });
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  vi.clearAllMocks();
});

describe("RoutinesView (ADR-0100, issue #1261)", () => {
  it("names the serving host in the header", async () => {
    const host = render();
    await settle();
    expect(host.querySelector("header")?.textContent).toContain("work-laptop");
  });

  it("lists each routine with its schedule and last outcome", async () => {
    useStore.setState({ routinesState: routinesState({ runs: [run({ outcome: "skipped", reasonCode: "host-lane-busy" })] }) });
    const host = render();
    await settle();
    const row = host.querySelector(`[data-routine-row="${"a".repeat(22)}"]`)!;
    expect(row.textContent).toContain("Morning overview");
    expect(row.textContent).toContain("Weekdays at 08:00");
    expect(row.textContent).toContain("Skipped");
    expect(row.textContent).toContain("Another routine was running");
  });

  it("shows main's Run now refusal verbatim and starts nothing", async () => {
    runRoutineNow.mockRejectedValueOnce(
      new Error("Error invoking remote method 'routines:runNow': Error: Another routine is running on this project — try again in a moment"),
    );
    render();
    await settle();
    await openEditor();
    await act(async () => buttonNamed("Run now").click());
    await settle();
    expect(runRoutineNow).toHaveBeenCalledWith("a".repeat(22), null);
    expect(document.querySelector("[data-routine-action-error]")?.textContent).toBe(
      "Another routine is running on this project — try again in a moment",
    );
  });

  it("previews the saved routine's compiled policy on Dry run", async () => {
    const result: RoutineDryRunResult = {
      routineId: "a".repeat(22),
      nextFireAtMs: Date.UTC(2026, 10, 23, 8),
      compiled: {
        approvalMode: "always-ask",
        overlayEntries: { bash: "deny", mcp__gmail_list: "allow", mcp__gmail_send: "prompt", read: "allow" },
        deniedBuiltins: ["bash"],
        addedLater: ["mcp__gmail_send"],
        missingFromCatalog: [],
        cliBypassToolsAllowed: [],
        cliBypassWarning: false,
        overlayYamlPreview: "tools:\n",
        warnings: [],
      },
      warnCostUsd: 2,
      maxCostUsd: 5,
      staleServers: [],
      enumerationError: null,
      scripts: { pre: "", post: "" },
      timeoutMinutes: 30,
      notifications: { onStart: false, onComplete: false, onFail: false, onApproval: false, agentMessage: false },
    };
    dryRunRoutine.mockResolvedValueOnce(result);
    render();
    await settle();
    await openEditor();
    await act(async () => buttonNamed("Dry run").click());
    await settle();
    expect(dryRunRoutine).toHaveBeenCalledWith({ kind: "saved", id: "a".repeat(22) }, null);
    const panel = document.querySelector("[data-dry-run]")!.parentElement!;
    expect(panel.textContent).toContain("Auto-allowed (2)");
    expect(panel.textContent).toContain("Will pause on Approval card (1)");
    expect(panel.textContent).toContain("Hard denied (1)");
    expect(panel.textContent).toContain("Added after last review: mcp__gmail_send");
  });

  it("marks a tool added since the review, and warns when a shell is allowed", async () => {
    render();
    await settle();
    await openEditor();
    act(() => routineTab("policy").click());
    const sendRow = document.querySelector('[data-tool-row="mcp__gmail_send"]')!;
    expect(sendRow.textContent).toContain("Added later · not allowed");
    expect(document.querySelector('[data-tool-row="read"]')!.textContent).not.toContain("Added later");
    expect(document.body.textContent).not.toContain("A shell reaches any service");
    const bash = document.querySelector<HTMLInputElement>('[data-tool-row="bash"] input[type="checkbox"]')!;
    act(() => bash.click());
    expect(document.body.textContent).toContain("A shell reaches any service without asking");
  });

  it("lists run history outcomes with their fixed reasons and pruned runs without a session link", async () => {
    useStore.setState({
      routinesState: routinesState({
        runs: [
          run({ id: "r1", outcome: "skipped", reasonCode: "overlap", firedAtMs: 4 }),
          run({ id: "r2", outcome: "failed", reasonCode: "cost-cap", tabId: "gone", firedAtMs: 3 }),
          run({ id: "r3", outcome: "failed", reasonCode: "wall-clock", firedAtMs: 2 }),
          run({ id: "r4", outcome: "on-time", tabId: "old", pruned: true, firedAtMs: 1 }),
        ],
      }),
    });
    render();
    await settle();
    await openEditor();
    act(() => routineTab("history").click());
    const history = document.querySelector("[data-run-history]")!;
    expect(history.textContent).toContain("Previous run still open");
    expect(history.textContent).toContain("Stopped at spend cap");
    expect(history.textContent).toContain("Timed out (wall-clock limit reached)");
    expect(history.textContent).toContain("pruned");
    expect([...history.querySelectorAll("button")]).toHaveLength(0);
  });

  it("starts a new routine from the default allow set the project offers", async () => {
    useStore.setState({ routinesState: routinesState({ routines: [] }) });
    render();
    await settle();
    expect(document.body.textContent).toContain("No routines on this host");
    act(() => buttonNamed("New routine").click());
    await settle();
    expect(loadRoutineToolCatalog).toHaveBeenCalledWith(PROJECT, null);
    // Run history tab is hidden for an unsaved routine.
    expect(document.querySelector('[data-routine-tab="history"]')).toBeNull();
    act(() => routineTab("policy").click());
    const read = document.querySelector<HTMLInputElement>('[data-tool-row="read"] input[type="checkbox"]')!;
    const send = document.querySelector<HTMLInputElement>('[data-tool-row="mcp__gmail_send"] input[type="checkbox"]')!;
    expect(read.checked).toBe(true);
    expect(send.checked).toBe(false);
    // Nothing reviewed yet: no drift chips on a new routine.
    expect(document.body.textContent).not.toContain("Added later · not allowed");
  });

  it("shows Dry run preview from any active tab", async () => {
    const result: RoutineDryRunResult = {
      routineId: "a".repeat(22),
      nextFireAtMs: Date.UTC(2026, 10, 23, 8),
      compiled: {
        approvalMode: "always-ask",
        overlayEntries: { read: "allow" },
        deniedBuiltins: [],
        addedLater: [],
        missingFromCatalog: [],
        cliBypassToolsAllowed: [],
        cliBypassWarning: false,
        overlayYamlPreview: "tools:\n",
        warnings: [],
      },
      warnCostUsd: 2,
      maxCostUsd: 5,
      staleServers: [],
      enumerationError: null,
      scripts: { pre: "", post: "" },
      timeoutMinutes: 30,
      notifications: { onStart: false, onComplete: false, onFail: false, onApproval: false, agentMessage: false },
    };
    dryRunRoutine.mockResolvedValueOnce(result);
    render();
    await settle();
    await openEditor();
    act(() => routineTab("policy").click());
    await act(async () => buttonNamed("Dry run").click());
    await settle();
    expect(document.querySelector("[data-dry-run]")).not.toBeNull();
    expect(routineTab("policy").getAttribute("aria-selected")).toBe("true");
  });

  it("opens ModelPalette, picks a reasoning model with catalog-only thinking, and clears incompatible thinking on switch", async () => {
    HTMLElement.prototype.scrollIntoView = vi.fn();
    readChatModels.mockResolvedValueOnce({
      models: [
        {
          provider: "anthropic",
          id: "claude-opus",
          name: "Claude Opus",
          reasoning: true,
          thinking: { efforts: ["low", "medium", "high"] },
        },
        {
          provider: "openai",
          id: "gpt-plain",
          name: "GPT Plain",
          reasoning: false,
        },
      ],
      discovered: true,
      error: null,
    });
    const updateRoutine = vi.fn(async (_id: string, patch: unknown) => ({ ...routine(), ...(patch as Partial<RoutineRecord>) }));
    useStore.setState({ updateRoutine });
    render();
    await settle();
    await openEditor();

    // Unpinned project with draft.model === null hides the thinking slider (no fallback ladder).
    expect(document.querySelector("[data-thinking-track]")).toBeNull();
    expect(document.body.textContent).toContain("Follows project default");

    // Open ModelPalette and select Claude Opus (reasoning).
    const modelBtn = document.querySelector<HTMLButtonElement>('button[aria-label="Model"]')!;
    act(() => modelBtn.click());
    const anthropicTab = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
      (b) => b.title === "anthropic",
    )!;
    act(() => anthropicTab.click());
    const opusBtn = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
      (b) => b.textContent?.includes("Claude Opus"),
    )!;
    act(() => opusBtn.click());

    // Catalog-reported efforts appear on ThinkingSliderControl.
    expect(document.querySelector("[data-thinking-track]")).not.toBeNull();
    const autoSwitch = document.querySelector<HTMLButtonElement>('button[role="switch"][aria-label="Auto"]')!;
    act(() => autoSwitch.click());
    expect(autoSwitch.getAttribute("aria-checked")).toBe("true");

    // Clicking a specific effort pins it and disables auto.
    act(() => buttonNamed("high").click());
    expect(autoSwitch.getAttribute("aria-checked")).toBe("false");
    expect(buttonNamed("high").getAttribute("aria-pressed")).toBe("true");

    // Switch to a non-reasoning model: slider hides and thinking clears to null.
    act(() => document.querySelector<HTMLButtonElement>('button[aria-label="Model"]')!.click());
    const openaiTab = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
      (b) => b.title === "openai",
    )!;
    act(() => openaiTab.click());
    const plainBtn = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
      (b) => b.textContent?.includes("GPT Plain"),
    )!;
    act(() => plainBtn.click());
    expect(document.querySelector("[data-thinking-track]")).toBeNull();
    expect(document.body.textContent).toContain("Not supported by model");

    // Save sends model: "openai/gpt-plain" and thinkingLevel: null.
    await act(async () => buttonNamed("Save routine").click());
    await settle();
    expect(updateRoutine).toHaveBeenCalledWith(
      "a".repeat(22),
      expect.objectContaining({ model: "openai/gpt-plain", thinkingLevel: null }),
      null,
    );

    // Saving returns to the plain gallery without opening the inspector drawer; drill back in.
    expect(document.querySelector("[data-routine-editor]")).toBeNull();
    expect(document.querySelector("[data-routine-inspector]")).toBeNull();
    await openEditor();

    // Pick Project default from the palette and verify model returns to null.
    act(() => document.querySelector<HTMLButtonElement>('button[aria-label="Model"]')!.click());
    const projDefaultBtn = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
      (b) => b.textContent?.includes("Project default"),
    )!;
    act(() => projDefaultBtn.click());
    expect(document.querySelector<HTMLButtonElement>('button[aria-label="Model"]')!.textContent).toContain("Project default");
  });
});

describe("RoutinesView review-link focus (ADR-0100 amendment)", () => {
  it("picks the routine a transcript review link asked for and consumes the request", async () => {
    const second = routine({ id: "b".repeat(22), name: "Gmail triage" });
    useStore.setState({ routinesState: routinesState({ routines: [routine(), second] }), routineFocusId: second.id });
    const host = render();
    await settle();
    // The focus request opens the drawer over the gallery for that routine.
    expect(host.querySelector("[data-routine-inspector]")?.textContent).toContain("Gmail triage");
    expect(useStore.getState().routineFocusId).toBeNull();
  });

  it("clears a focus request for a routine that no longer exists", async () => {
    useStore.setState({ routinesState: routinesState(), routineFocusId: "g".repeat(22) });
    render();
    await settle();
    expect(useStore.getState().routineFocusId).toBeNull();
  });
});

describe("RoutinesView inspector drawer", () => {
  it("row click opens the full editor directly", async () => {
    const host = render();
    await settle();
    expect(host.querySelector("[data-routine-inspector]")).toBeNull();

    act(() => document.querySelector<HTMLElement>(`[data-routine-row="${"a".repeat(22)}"]`)!.click());
    await settle();
    expect(host.querySelector("[data-routine-editor]")).not.toBeNull();
    expect(host.querySelector("[data-routine-inspector]")).toBeNull();
  });

  it("Inspect opens the drawer, Escape closes it, and the switch toggles via updateRoutine", async () => {
    const updateRoutine = vi.fn(async (_id: string, patch: unknown) => ({ ...routine(), ...(patch as Partial<RoutineRecord>) }));
    useStore.setState({ updateRoutine });
    const host = render();
    await settle();
    expect(host.querySelector("[data-routine-inspector]")).toBeNull();

    await act(async () => buttonNamed("Inspect").click());
    await settle();
    const drawer = host.querySelector("[data-routine-inspector]")!;
    expect(drawer.textContent).toContain("Morning overview");
    expect(drawer.textContent).toContain("Weekdays at 08:00");

    // The switch inside the drawer routes through updateRoutine.
    const toggle = drawer.querySelector<HTMLButtonElement>('button[role="switch"]')!;
    act(() => toggle.click());
    expect(updateRoutine).toHaveBeenCalledWith("a".repeat(22), { enabled: false }, null);

    // Escape closes the drawer.
    act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    await settle();
    expect(host.querySelector("[data-routine-inspector]")).toBeNull();
  });

  it("Inspect opens the drawer, Edit full routine drills to the editor, ← All routines returns to the gallery without the drawer", async () => {
    const host = render();
    await settle();
    await act(async () => buttonNamed("Inspect").click());
    await settle();
    await act(async () => buttonNamed("Edit full routine →").click());
    await settle();
    expect(host.querySelector("[data-routine-editor]")).not.toBeNull();
    expect(host.querySelector("[data-routine-inspector]")).toBeNull();

    await act(async () => buttonNamed("← All routines").click());
    await settle();
    expect(host.querySelector("[data-routine-editor]")).toBeNull();
    expect(host.querySelector("[data-routine-inspector]")).toBeNull();
  });

  it("direct row click → ← All routines (clean and after dirty discard) returns to the gallery without the drawer", async () => {
    const host = render();
    await settle();

    // Clean exit from direct row click.
    await openEditor();
    expect(host.querySelector("[data-routine-editor]")).not.toBeNull();
    await act(async () => buttonNamed("← All routines").click());
    await settle();
    expect(host.querySelector("[data-routine-editor]")).toBeNull();
    expect(host.querySelector("[data-routine-inspector]")).toBeNull();

    // Dirty exit: Keep editing preserves draft; Discard changes returns to plain gallery.
    await openEditor();
    const nameInput = host.querySelector<HTMLInputElement>('input[aria-label="Name"]')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setter.call(nameInput, "Morning overview edited");
      nameInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => buttonNamed("← All routines").click());
    expect(document.querySelector("[data-routine-discard-dialog]")).not.toBeNull();
    await act(async () => buttonNamed("Keep editing").click());
    expect(host.querySelector("[data-routine-editor]")).not.toBeNull();
    expect(nameInput.value).toBe("Morning overview edited");

    await act(async () => buttonNamed("← All routines").click());
    await act(async () => buttonNamed("Discard changes").click());
    await settle();
    expect(host.querySelector("[data-routine-editor]")).toBeNull();
    expect(host.querySelector("[data-routine-inspector]")).toBeNull();
  });

  it("compact save clears selection so widening the viewport does not reveal the inspector drawer", async () => {
    let compactMatches = true;
    const listeners = new Set<(event: MediaQueryListEvent) => void>();
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn(() => ({
        get matches() {
          return compactMatches;
        },
        addEventListener: (_type: string, fn: (event: MediaQueryListEvent) => void) => listeners.add(fn),
        removeEventListener: (_type: string, fn: (event: MediaQueryListEvent) => void) => listeners.delete(fn),
      })),
    });
    const updateRoutine = vi.fn(async () => routine());
    useStore.setState({ updateRoutine });

    const host = render();
    await settle();
    act(() => host.querySelector<HTMLButtonElement>(`[data-routine-row="${"a".repeat(22)}"] button`)!.click());
    await settle();
    expect(host.querySelector("[data-routine-editor]")).not.toBeNull();

    const nameInput = host.querySelector<HTMLInputElement>('input[aria-label="Name"]')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setter.call(nameInput, "Morning overview updated");
      nameInput.dispatchEvent(new Event("input", { bubbles: true }));
    });

    await act(async () => buttonNamed("Save routine").click());
    await settle();
    expect(updateRoutine).toHaveBeenCalledTimes(1);
    expect(host.querySelector("[data-routine-editor]")).toBeNull();

    // Widen to desktop shell: no stale selection should mount RoutineInspector.
    compactMatches = false;
    act(() => {
      for (const fn of listeners) fn({ matches: false } as MediaQueryListEvent);
    });
    await settle();
    expect(host.querySelector("[data-routine-inspector]")).toBeNull();
  });

  it("a waiting-approval run raises the attention strip and its button inspects that routine", async () => {
    const second = routine({ id: "b".repeat(22), name: "Gmail triage" });
    useStore.setState({
      routinesState: routinesState({
        routines: [routine(), second],
        runs: [run({ routineId: second.id, outcome: "waiting-approval" })],
      }),
    });
    const host = render();
    await settle();
    const strip = host.querySelector("[data-routines-attention-strip]")!;
    expect(strip.textContent).toContain("1 run waiting on an Approval card");
    const jump = [...strip.querySelectorAll("button")].find((b) => b.textContent?.includes("Gmail triage"))!;
    await act(async () => jump.click());
    await settle();
    expect(host.querySelector("[data-routine-inspector]")?.getAttribute("data-routine-inspector")).toBe(
      "b".repeat(22),
    );
  });

  it("search and filter pills narrow the table", async () => {
    const second = routine({ id: "b".repeat(22), name: "Gmail triage", enabled: false });
    useStore.setState({ routinesState: routinesState({ routines: [routine(), second] }) });
    const host = render();
    await settle();
    expect(host.querySelectorAll("[data-routine-row]")).toHaveLength(2);

    act(() => {
      const search = host.querySelector<HTMLInputElement>('input[type="search"]')!;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(search, "triage");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    // Search is debounced 150 ms; wait a real beat past it.
    const { promise: beat, resolve: done } = Promise.withResolvers<void>();
    setTimeout(done, 220);
    await act(async () => beat);
    await settle();
    expect(host.querySelectorAll("[data-routine-row]")).toHaveLength(1);
    expect(host.querySelector("[data-routine-row]")?.textContent).toContain("Gmail triage");
  });
});

describe("RoutinesView run hooks (#1283)", () => {
  function textareaByLabel(label: string): HTMLTextAreaElement {
    const found = document.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${label}"]`);
    if (!found) throw new Error(`no textarea "${label}"`);
    return found;
  }

  function typeInto(el: HTMLTextAreaElement | HTMLInputElement, value: string): void {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(proto.prototype, "value")!.set!;
    act(() => {
      setter.call(el, value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  it("hydrates both saved hooks and preserves them through an unrelated edit + save", async () => {
    const saved = routine({ scripts: { pre: "git fetch --all", post: "notify-done" } });
    useStore.setState({ routinesState: routinesState({ routines: [saved] }), routineFocusId: saved.id });
    const updateRoutine = vi.fn(async (_id: string, patch: unknown) => ({ ...saved, ...(patch as Partial<RoutineRecord>) }));
    useStore.setState({ updateRoutine });
    render();
    await settle();
    await openEditor(saved.id);

    expect(textareaByLabel("Run shell before starting").value).toBe("git fetch --all");
    expect(textareaByLabel("Run shell after the run ends").value).toBe("notify-done");

    // An unrelated edit (name) then save: both hooks must survive verbatim.
    typeInto(document.querySelector<HTMLInputElement>('input[aria-label="Name"]')!, "Renamed");
    await act(async () => buttonNamed("Save routine").click());
    await settle();
    expect(updateRoutine).toHaveBeenCalledWith(
      saved.id,
      expect.objectContaining({ name: "Renamed", scripts: { pre: "git fetch --all", post: "notify-done" } }),
      null,
    );
  });

  it("the copper hook warning replaces the green safe box when only a hook is set", async () => {
    const saved = routine({ scripts: { pre: "", post: "echo done" } });
    useStore.setState({ routinesState: routinesState({ routines: [saved] }), routineFocusId: saved.id });
    render();
    await settle();
    await openEditor(saved.id);
    expect(document.body.textContent).toContain("Run hooks execute as you, unattended");
    expect(document.body.textContent).not.toContain("No shell tool allowed");
  });

  it("Dry run lists a post-only routine's hook and never the empty pre phase", async () => {
    const saved = routine({ scripts: { pre: "", post: "npm test" } });
    useStore.setState({ routinesState: routinesState({ routines: [saved] }), routineFocusId: saved.id });
    dryRunRoutine.mockResolvedValueOnce({
      routineId: saved.id,
      nextFireAtMs: null,
      compiled: {
        approvalMode: "always-ask",
        overlayEntries: { read: "allow" },
        deniedBuiltins: [],
        addedLater: [],
        missingFromCatalog: [],
        cliBypassToolsAllowed: [],
        cliBypassWarning: false,
        overlayYamlPreview: "tools:\n",
        warnings: [],
      },
      warnCostUsd: 2,
      maxCostUsd: 5,
      staleServers: [],
      enumerationError: null,
      scripts: { pre: "", post: "npm test" },
      timeoutMinutes: 30,
      notifications: { onStart: false, onComplete: false, onFail: false, onApproval: false, agentMessage: false },
    });
    render();
    await settle();
    await openEditor(saved.id);
    await act(async () => buttonNamed("Dry run").click());
    await settle();
    expect(document.querySelector("[data-dry-run-hook='post']")?.textContent).toContain("npm test");
    expect(document.querySelector("[data-dry-run-hook='pre']")).toBeNull();
  });

  it("Run now on a pre-skip (empty tabId) shows the neutral line, not a failure", async () => {
    const saved = routine({ scripts: { pre: "exit 78", post: "" } });
    useStore.setState({ routinesState: routinesState({ routines: [saved] }), routineFocusId: saved.id });
    runRoutineNow.mockResolvedValueOnce({ tabId: "", runId: "run-x" });
    render();
    await settle();
    await openEditor(saved.id);
    await act(async () => buttonNamed("Run now").click());
    await settle();
    expect(document.querySelector("[data-routine-skipped-now]")?.textContent).toContain("Nothing to do");
    expect(document.querySelector("[data-routine-action-error]")).toBeNull();
  });
});

describe("RoutinesView Variant B layout and Flight check (#1284)", () => {
  it("closes Routines from the header ← Sessions button and renders on studio-stage", async () => {
    const host = render();
    await settle();
    const view = host.querySelector("[data-routines-view]")!;
    expect(view.classList.contains("studio-stage")).toBe(true);
    expect(view.classList.contains("stage-void")).toBe(false);

    // The routines-specific inner sidebar is gone: the gallery fills the pane.
    expect(host.querySelector("[data-routines-sidebar]")).toBeNull();
    const header = host.querySelector("header")!;
    expect(header.textContent).toContain("Routines on work-laptop");
    const backButton = [...header.querySelectorAll("button")].find((b) => b.textContent?.includes("Sessions"));
    expect(backButton).toBeDefined();
    await act(async () => backButton!.click());
    expect(closeRoutines).toHaveBeenCalledTimes(1);
  });

  it("keeps the header host label and return path while sidebarCollapsed is true", async () => {
    useStore.setState({ sidebarCollapsed: true });
    const host = render();
    await settle();
    const header = host.querySelector("header")!;
    expect(header.textContent).toContain("Routines on work-laptop");
    const backButton = [...header.querySelectorAll("button")].find((b) => b.textContent?.includes("Sessions"));
    expect(backButton).toBeDefined();
    await act(async () => backButton!.click());
    expect(closeRoutines).toHaveBeenCalledTimes(1);
  });

  it("keeps the host-named header and ← Sessions return path in the empty state", async () => {
    useStore.setState({ routinesState: routinesState({ routines: [] }) });
    const host = render();
    await settle();
    expect(host.textContent).toContain("No routines on this host");
    const header = host.querySelector("header")!;
    expect(header.textContent).toContain("Routines on work-laptop");
    const backButton = [...header.querySelectorAll("button")].find((b) => b.textContent?.includes("Sessions"));
    expect(backButton).toBeDefined();
    await act(async () => backButton!.click());
    expect(closeRoutines).toHaveBeenCalledTimes(1);
  });

  it("renders the integrated Flight check bar in Configuration and links to Tool policy", async () => {
    const host = render();
    await settle();
    await openEditor();
    expect(host.querySelector('aside[aria-label="Flight check"]')).toBeNull();

    const bar = host.querySelector('[aria-label="Flight check"]')!;
    expect(bar).not.toBeNull();
    expect(bar.textContent).toContain("Policy enforced");
    expect(bar.textContent).not.toContain("Shell bypass enabled");

    const reviewButton = [...bar.querySelectorAll("button")].find((b) => b.textContent?.includes("Review all tools"));
    expect(reviewButton).toBeDefined();
    await act(async () => reviewButton!.click());
    expect(routineTab("policy").getAttribute("aria-selected")).toBe("true");
  });

  it("switches the Flight check chip to Shell bypass enabled when bash is allowed", async () => {
    const withBash = routine({
      toolPolicy: {
        allow: ["read", "bash"],
        deny: [],
        lastReviewedAt: "2026-11-01T00:00:00.000Z",
        reviewedCatalog: ["read", "bash", "mcp__gmail_list"],
      },
    });
    useStore.setState({ routinesState: routinesState({ routines: [withBash] }) });
    const host = render();
    await settle();
    await openEditor();
    const bar = host.querySelector('[aria-label="Flight check"]')!;
    expect(bar.textContent).toContain("Shell bypass enabled");
    expect(bar.textContent).not.toContain("Policy enforced");
  });

  it("opens the new-routine editor from the filter bar New routine button", async () => {
    useStore.setState({ routinesState: routinesState({ routines: [] }) });
    const host = render();
    await settle();
    expect(host.querySelector("[data-routine-editor]")).toBeNull();

    await act(async () => buttonNamed("New routine").click());
    await settle();
    expect(host.querySelector("[data-routine-editor]")).not.toBeNull();
  });
});

describe("RoutinesView configurable timeout (#1290)", () => {
  function typeInto(el: HTMLInputElement, value: string): void {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setter.call(el, value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  function timeoutInput(): HTMLInputElement | null {
    return document.querySelector<HTMLInputElement>('input[aria-label="Run timeout (minutes)"]');
  }

  it("defaults to 30 min in Flight check, saves custom minutes, switches to Unlimited, and resets back to Limit", async () => {
    let current = routine();
    const updateRoutine = vi.fn(async (_id: string, patch: unknown) => {
      current = { ...current, ...(patch as Partial<RoutineRecord>) };
      useStore.setState({ routinesState: routinesState({ routines: [current] }) });
      return current;
    });
    useStore.setState({ updateRoutine });
    render();
    await settle();
    await openEditor();

    expect(document.querySelector("[data-flight-timeout]")?.textContent).toBe("30 min");
    expect(timeoutInput()?.value).toBe("");

    // Enter 90 minutes -> formats as 1 h 30 min and saves timeoutMinutes: 90.
    typeInto(timeoutInput()!, "90");
    expect(document.querySelector("[data-flight-timeout]")?.textContent).toBe("1 h 30 min");
    await act(async () => buttonNamed("Save routine").click());
    await settle();
    expect(updateRoutine).toHaveBeenLastCalledWith(current.id, expect.objectContaining({ timeoutMinutes: 90 }), null);

    // Save returns to the plain gallery without opening the inspector drawer; drill back in for the next edit.
    expect(document.querySelector("[data-routine-inspector]")).toBeNull();
    await openEditor();

    // Switch to Unlimited -> Flight check shows Unlimited, lane warning appears, saves timeoutMinutes: 0.
    act(() => buttonNamed("Unlimited").click());
    expect(document.querySelector("[data-flight-timeout]")?.textContent).toBe("Unlimited");
    expect(timeoutInput()).toBeNull();
    expect(document.body.textContent).toContain("No wall-clock limit — a stuck run holds its project's routine lane (and one host concurrency slot)");
    await act(async () => buttonNamed("Save routine").click());
    await settle();
    expect(updateRoutine).toHaveBeenLastCalledWith(current.id, expect.objectContaining({ timeoutMinutes: 0 }), null);

    await openEditor();

    // Switch back to Limit -> resets to default (timeoutMinutes: null).
    act(() => buttonNamed("Limit").click());
    expect(document.querySelector("[data-flight-timeout]")?.textContent).toBe("30 min");
    expect(timeoutInput()?.value).toBe("");
    await act(async () => buttonNamed("Save routine").click());
    await settle();
    expect(updateRoutine).toHaveBeenLastCalledWith(current.id, expect.objectContaining({ timeoutMinutes: null }), null);
  });

  it("surfaces validation error and disables Save for invalid timeout values", async () => {
    render();
    await settle();
    await openEditor();

    for (const bad of ["-5", "1.5", "1441"]) {
      typeInto(timeoutInput()!, bad);
      expect(document.body.textContent).toContain("Run timeout is blank (30 min default)");
      expect(buttonNamed("Save routine").disabled).toBe(true);
    }

    // Whole hours format cleanly and re-enable Save.
    typeInto(timeoutInput()!, "120");
    expect(document.querySelector("[data-flight-timeout]")?.textContent).toBe("2 h");
    expect(buttonNamed("Save routine").disabled).toBe(false);
  });

  it("renders resolved timeout (custom and Unlimited) in Dry run summary", async () => {
    const baseDryRun: RoutineDryRunResult = {
      routineId: "a".repeat(22),
      nextFireAtMs: Date.UTC(2026, 10, 23, 8),
      compiled: {
        approvalMode: "always-ask",
        overlayEntries: { read: "allow" },
        deniedBuiltins: [],
        addedLater: [],
        missingFromCatalog: [],
        cliBypassToolsAllowed: [],
        cliBypassWarning: false,
        overlayYamlPreview: "tools:\n",
        warnings: [],
      },
      warnCostUsd: 2,
      maxCostUsd: 5,
      staleServers: [],
      enumerationError: null,
      scripts: { pre: "", post: "" },
      timeoutMinutes: 120,
      notifications: { onStart: false, onComplete: false, onFail: false, onApproval: false, agentMessage: false },
    };
    dryRunRoutine.mockResolvedValueOnce(baseDryRun);
    render();
    await settle();
    await openEditor();
    await act(async () => buttonNamed("Dry run").click());
    await settle();
    expect(document.querySelector("[data-dry-run]")?.textContent).toContain("timeout 2 h");

    dryRunRoutine.mockResolvedValueOnce({ ...baseDryRun, timeoutMinutes: 0 });
    await act(async () => buttonNamed("Dry run").click());
    await settle();
    expect(document.querySelector("[data-dry-run]")?.textContent).toContain("timeout Unlimited");
  });
});

describe("RoutinesView notifications (#1294)", () => {
  function checkbox(label: string): HTMLInputElement {
    const found = [...document.querySelectorAll<HTMLLabelElement>("[data-routine-notifications] label")].find(
      (l) => l.textContent?.trim() === label,
    );
    if (!found) throw new Error(`no "${label}" checkbox`);
    return found.querySelector("input")!;
  }

  it("defaults all off, gates agentMessage on onComplete, and saves the selections", async () => {
    let current = routine();
    const updateRoutine = vi.fn(async (_id: string, patch: unknown) => {
      current = { ...current, ...(patch as Partial<RoutineRecord>) };
      useStore.setState({ routinesState: routinesState({ routines: [current] }) });
      return current;
    });
    useStore.setState({ updateRoutine });
    render();
    await settle();
    await openEditor();

    for (const label of ["When routine starts", "When approval is needed", "When routine completes", "Let agent write completion message", "When routine fails"]) {
      expect(checkbox(label).checked).toBe(false);
    }
    expect(checkbox("Let agent write completion message").disabled).toBe(true);

    act(() => checkbox("When routine completes").click());
    expect(checkbox("Let agent write completion message").disabled).toBe(false);
    act(() => checkbox("Let agent write completion message").click());
    act(() => checkbox("When routine fails").click());
    await act(async () => buttonNamed("Save routine").click());
    await settle();
    expect(updateRoutine).toHaveBeenLastCalledWith(
      current.id,
      expect.objectContaining({
        notifications: { onStart: false, onComplete: true, onFail: true, onApproval: false, agentMessage: true },
      }),
      null,
    );
  });

  it("links to Settings when desktop notifications are off globally", async () => {
    const openSettings = vi.fn();
    useStore.setState((s) => ({ state: { ...s.state!, desktopNotifications: false }, openSettings }));
    render();
    await settle();
    await openEditor();
    const note = document.querySelector("[data-routine-notifications-disabled-note]");
    expect(note?.textContent).toContain("Desktop notifications are off in Settings → Appearance & Input.");
    act(() => buttonNamed("Open Settings").click());
    expect(openSettings).toHaveBeenCalledWith("appearance", "notifications");
  });

  it("summarizes active notification events in the Dry run panel", async () => {
    dryRunRoutine.mockResolvedValueOnce({
      routineId: "a".repeat(22),
      nextFireAtMs: null,
      compiled: {
        approvalMode: "always-ask",
        overlayEntries: { read: "allow", "omp-ui_notify": "allow" },
        deniedBuiltins: [],
        addedLater: [],
        missingFromCatalog: [],
        cliBypassToolsAllowed: [],
        cliBypassWarning: false,
        overlayYamlPreview: "tools:\n",
        warnings: [],
      },
      warnCostUsd: 2,
      maxCostUsd: 5,
      staleServers: [],
      enumerationError: null,
      scripts: { pre: "", post: "" },
      timeoutMinutes: 30,
      notifications: { onStart: true, onComplete: true, onFail: true, onApproval: true, agentMessage: true },
    } satisfies RoutineDryRunResult);
    render();
    await settle();
    await openEditor();
    await act(async () => buttonNamed("Dry run").click());
    await settle();
    expect(document.querySelector("[data-dry-run-notifications]")?.textContent).toBe(
      "Notifications: start, approval, complete (agent message), fail",
    );
    expect(document.body.textContent).toContain("omp-ui_notify");
  });

  it("selects a focused routine once routinesState arrives after navigation", async () => {
    const second = routine({ id: "b".repeat(22), name: "Evening digest" });
    useStore.setState({ routinesState: null, routineFocusId: second.id });
    render();
    await settle();
    // Focus request survives while state is still null.
    expect(useStore.getState().routineFocusId).toBe(second.id);
    act(() => useStore.setState({ routinesState: routinesState({ routines: [routine(), second] }) }));
    await settle();
    expect(useStore.getState().routineFocusId).toBeNull();
    // The focus request opens the gallery drawer on that routine.
    expect(document.querySelector("[data-routine-inspector]")?.textContent).toContain("Evening digest");
  });
});

describe("RoutinesView remote hosts (issue #1306)", () => {
  it("displays remote routines, preserves ADR-0101 artifact bindings read-only on save, and passes remote instanceId to updateRoutine", async () => {
    const updateRoutine = vi.fn(async () => remoteRoutine);
    const remoteProject = "/remote/proj";
    const remoteRoutine = routine({
      id: "r".repeat(22),
      name: "Remote digest",
      destination: { projectCwd: remoteProject, workspace: "worktree" },
      artifact: { artifactId: "art-1", datasetIds: ["ds-1"], autoApply: true },
    });
    const remote = remoteInstance({
      id: "inst-studio",
      nickname: "studio",
      url: "https://studio.tailnet:4677",
      status: "joined",
      routinesEnabled: true,
      projects: [
        {
          project: {
            path: remoteProject,
            name: "Studio Repo",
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
    useStore.setState({
      state: backendState({ routinesEnabled: true, remoteInstances: [remote] }),
      routinesInstanceId: "inst-studio",
      routinesByInstance: {
        "inst-studio": routinesState({ machineLabel: "studio", routines: [remoteRoutine] }),
      },
      routinesLoadError: {},
      routinesLoading: {},
      updateRoutine,
      loadRoutineToolCatalog,
      readChatModels,
    });
    render();
    await settle();
    await openEditor("r".repeat(22));

    expect(document.body.textContent).toContain("Remote · studio");
    expect(readChatModels).toHaveBeenCalledWith("inst-studio");
    expect(loadRoutineToolCatalog).toHaveBeenCalledWith(remoteProject, "inst-studio");
    const preserved = document.querySelector("[data-routine-artifact-remote-preserved]");
    expect(preserved?.textContent).toContain("Artifact refresh binding configured on studio — preserved on save.");

    // Edit the name and save: the artifact binding must survive verbatim and route to inst-studio.
    const nameInput = document.querySelector<HTMLInputElement>('input[aria-label="Name"]')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setter.call(nameInput, "Remote digest v2");
      nameInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => buttonNamed("Save routine").click());
    await settle();
    expect(updateRoutine).toHaveBeenCalledWith(
      remoteRoutine.id,
      expect.objectContaining({
        name: "Remote digest v2",
        artifact: { artifactId: "art-1", datasetIds: ["ds-1"], autoApply: true },
      }),
      "inst-studio",
    );
  });

  it("shows read-only cached banner when remote disconnects, unsupported state on unknown channel, and disabled state when routinesEnabled is off", async () => {
    const reconnectRemoteInstance = vi.fn(async () => {});
    const cached = routinesState({ machineLabel: "studio", routines: [routine({ name: "Cached job" })] });
    const offline = remoteInstance({ id: "inst-studio", nickname: "studio", status: "unreachable", routinesEnabled: true });
    useStore.setState({
      state: backendState({ routinesEnabled: true, remoteInstances: [offline] }),
      routinesInstanceId: "inst-studio",
      routinesByInstance: { "inst-studio": cached },
      routinesLoadError: {},
      routinesLoading: {},
      reconnectRemoteInstance,
    });
    render();
    await settle();

    expect(document.querySelector("[data-routines-disconnected-banner]")?.textContent).toContain(
      "studio is not connected — viewing cached snapshot",
    );
    // Read-only cached snapshot: the gallery renders no row Run/Inspect actions.
    const readOnlyRow = document.querySelector(`[data-routine-row="${"a".repeat(22)}"]`)!;
    expect([...readOnlyRow.querySelectorAll("button")].some((b) => b.textContent?.includes("Run"))).toBe(false);
    act(() => buttonNamed("Reconnect").click());
    expect(reconnectRemoteInstance).toHaveBeenCalledWith("inst-studio");

    // Unsupported (older omp-ui): unknown channel routines:getState.
    act(() =>
      useStore.setState({
        state: backendState({
          routinesEnabled: true,
          remoteInstances: [remoteInstance({ id: "inst-lite", nickname: "lite", status: "joined", routinesEnabled: false })],
        }),
        routinesInstanceId: "inst-lite",
        routinesByInstance: {},
        routinesLoadError: { "inst-lite": "unknown channel routines:getState" },
      }),
    );
    await settle();
    expect(document.querySelector("[data-routines-unsupported]")?.textContent).toContain("lite does not support Routines");
    expect(document.querySelector("[data-routines-unsupported]")?.textContent).not.toContain("Host Lite does not run Routines");

    // Routines disabled on remote host.
    act(() =>
      useStore.setState({
        state: backendState({
          routinesEnabled: true,
          remoteInstances: [remoteInstance({ id: "inst-off", nickname: "gpu-box", status: "joined", routinesEnabled: false })],
        }),
        routinesInstanceId: "inst-off",
        routinesByInstance: { "inst-off": routinesState({ enabled: false, machineLabel: "gpu-box", routines: [] }) },
        routinesLoadError: {},
      }),
    );
    await settle();
    expect(document.querySelector("[data-routines-disabled]")?.textContent).toContain("Routines are off on gpu-box");
    expect(document.querySelector("[data-routines-disabled]")?.textContent).toContain("omp-ui-lite routines enable");
  });
});

describe("RoutinesView Schedule refresh shortcut from Artifacts (#1307)", () => {
  it("preserves openNewRoutineForArtifact seed across store clear and resolves bound artifacts beyond page 1", async () => {
    const beyondPageId = "99999999-9999-4999-8999-999999999999";
    backendMock.artifactList.mockResolvedValueOnce({
      artifacts: [],
      nextCursor: null,
      libraryBytesUsed: 0,
      totalCount: 60,
      pendingReviewCount: 0,
      pendingReviewPreview: [],
      origins: [],
    });
    backendMock.artifactDescribe.mockResolvedValueOnce({
      artifact: {
        artifactId: beyondPageId,
        ownerInstanceId: "11111111-1111-4111-8111-111111111111",
        title: "Older Dashboard",
        managed: true,
        currentCodeRevisionId: "22222222-2222-4222-8222-222222222222",
        currentDataSnapshotId: "33333333-3333-4333-8333-333333333333",
        generation: 1,
        keptAt: "2026-11-01T00:00:00.000Z",
        createdAt: "2026-11-01T00:00:00.000Z",
        updatedAt: "2026-11-01T00:00:00.000Z",
        pinnedAt: null,
        origin: { ownerInstanceId: "11111111-1111-4111-8111-111111111111", lineageDir: "l", sessionId: null, runtimeKey: null, toolCallId: null, sourceHash: "a".repeat(64), createdAt: "2026-11-01T00:00:00.000Z" },
        originContext: { kind: "project", label: "one", path: PROJECT },
        sourceDraftId: "44444444-4444-4444-8444-444444444444",
      },
      code: {
        artifactId: beyondPageId,
        codeRevisionId: "22222222-2222-4222-8222-222222222222",
        revisionNumber: 1,
        baseRevisionId: null,
        definition: { protocolVersion: 1, stateSchema: "s-v1", datasets: [{ id: "metrics", title: "Metrics", schema: "m-v1" }] },
        source: { ownerInstanceId: "11111111-1111-4111-8111-111111111111", lineageDir: "l", sessionId: null, runtimeKey: null, toolCallId: null, sourceHash: "a".repeat(64), createdAt: "2026-11-01T00:00:00.000Z" },
        createdAt: "2026-11-01T00:00:00.000Z",
      },
      snapshot: { artifactId: beyondPageId, dataSnapshotId: "33333333-3333-4333-8333-333333333333", stateRevision: 0, cause: "initial", createdAt: "2026-11-01T00:00:00.000Z", datasets: [] },
      revisions: [],
      snapshots: [],
      references: [],
      captures: [],
      refreshRequests: [],
      candidates: [],
      retainedBytes: 512,
      libraryBytesUsed: 512,
      thumbnails: { dark: null, light: null },
    });
    const artifactList = backendMock.artifactList;
    const artifactDescribe = backendMock.artifactDescribe;

    useStore.setState({
      state: backendState({
        routinesEnabled: true,
        artifactLibraryEnabled: true,
        projects: [{
          project: { path: PROJECT, name: "one", addedAt: "2026-11-01T00:00:00.000Z", lastModel: null, lastThinkingLevel: null, lastAdvisor: null, lastAdvisorModel: null, defaultModel: null, defaultAdvisorModel: null, browserClock: false, councilRoster: null, knowledgeHome: null, repositoryKey: null, icon: null },
          sessions: [],
        }],
      }),
      routinesState: routinesState({ routines: [] }),
      routinesInstanceId: null,
      refreshRoutines: vi.fn(async () => {}),
      loadRoutineToolCatalog: vi.fn(async () => CATALOG),
      readChatModels: vi.fn(async () => ({ models: [], discovered: true, error: null })),
    });

    act(() => {
      useStore.getState().openNewRoutineForArtifact({
        artifactId: beyondPageId,
        datasetIds: ["metrics"],
        projectCwd: PROJECT,
        title: "Older Dashboard",
      });
    });
    render();
    await settle();

    // Store cleared the seed once copied to local state, while editor retained prefilled values.
    expect(useStore.getState().routineDraftArtifact).toBeNull();
    const nameInput = document.querySelector<HTMLInputElement>('input[aria-label="Name"]');
    expect(nameInput?.value).toBe("Refresh Older Dashboard");
    expect(artifactList).toHaveBeenCalledWith({ filter: "managed", limit: 50 });
    expect(artifactDescribe).toHaveBeenCalledWith({ artifactId: beyondPageId });
    expect(document.body.textContent).toContain("Older Dashboard");
    expect(document.body.textContent).not.toContain("no longer exists");
  });
});

describe("RoutineEditor Plan-mode artifact guard (#1361)", () => {
  const ARTIFACT_ID = "0e9d8c7b-6a5f-4e3d-8c1b-0a9f8e7d6c5b";

  it("auto-switches Plan to Build when binding an artifact, disables Plan while bound, and re-enables Plan when cleared", async () => {
    backendMock.artifactList.mockResolvedValue({
      artifacts: [
        {
          artifactId: ARTIFACT_ID,
          ownerInstanceId: "11111111-1111-4111-8111-111111111111",
          title: "Jira Tickets",
          managed: true,
          currentCodeRevisionId: "22222222-2222-4222-8222-222222222222",
          currentDataSnapshotId: "33333333-3333-4333-8333-333333333333",
          generation: 1,
          keptAt: "2026-11-01T00:00:00.000Z",
          createdAt: "2026-11-01T00:00:00.000Z",
          updatedAt: "2026-11-01T00:00:00.000Z",
          pinnedAt: null,
          origin: {
            ownerInstanceId: "11111111-1111-4111-8111-111111111111",
            lineageDir: "l",
            sessionId: null,
            runtimeKey: null,
            toolCallId: null,
            sourceHash: "a".repeat(64),
            createdAt: "2026-11-01T00:00:00.000Z",
          },
          originContext: { kind: "project", label: "one", path: PROJECT },
          sourceDraftId: "44444444-4444-4444-8444-444444444444",
        },
      ],
      nextCursor: null,
      libraryBytesUsed: 0,
      totalCount: 1,
      pendingReviewCount: 0,
      pendingReviewPreview: [],
      origins: [],
    });
    backendMock.artifactDescribe.mockResolvedValue({
      artifact: {
        artifactId: ARTIFACT_ID,
        ownerInstanceId: "11111111-1111-4111-8111-111111111111",
        title: "Jira Tickets",
        managed: true,
        currentCodeRevisionId: "22222222-2222-4222-8222-222222222222",
        currentDataSnapshotId: "33333333-3333-4333-8333-333333333333",
        generation: 1,
        keptAt: "2026-11-01T00:00:00.000Z",
        createdAt: "2026-11-01T00:00:00.000Z",
        updatedAt: "2026-11-01T00:00:00.000Z",
        pinnedAt: null,
        origin: {
          ownerInstanceId: "11111111-1111-4111-8111-111111111111",
          lineageDir: "l",
          sessionId: null,
          runtimeKey: null,
          toolCallId: null,
          sourceHash: "a".repeat(64),
          createdAt: "2026-11-01T00:00:00.000Z",
        },
        originContext: { kind: "project", label: "one", path: PROJECT },
        sourceDraftId: "44444444-4444-4444-8444-444444444444",
      },
      code: {
        artifactId: ARTIFACT_ID,
        codeRevisionId: "22222222-2222-4222-8222-222222222222",
        revisionNumber: 1,
        baseRevisionId: null,
        definition: { protocolVersion: 1, stateSchema: "s-v1", datasets: [{ id: "tickets", title: "Tickets", schema: "t-v1" }] },
        source: {
          ownerInstanceId: "11111111-1111-4111-8111-111111111111",
          lineageDir: "l",
          sessionId: null,
          runtimeKey: null,
          toolCallId: null,
          sourceHash: "a".repeat(64),
          createdAt: "2026-11-01T00:00:00.000Z",
        },
        createdAt: "2026-11-01T00:00:00.000Z",
      },
      snapshot: { artifactId: ARTIFACT_ID, dataSnapshotId: "33333333-3333-4333-8333-333333333333", stateRevision: 0, cause: "initial", createdAt: "2026-11-01T00:00:00.000Z", datasets: [] },
      revisions: [],
      snapshots: [],
      references: [],
      captures: [],
      refreshRequests: [],
      candidates: [],
      retainedBytes: 512,
      libraryBytesUsed: 512,
      thumbnails: { dark: null, light: null },
    });
    const existing = routine({ mode: "plan", artifact: null });
    useStore.setState({
      state: backendState({
        routinesEnabled: true,
        artifactLibraryEnabled: true,
        projects: [{
          project: {
            path: PROJECT,
            name: "one",
            addedAt: "2026-11-01T00:00:00.000Z",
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
        }],
      }),
      routinesState: routinesState({ routines: [existing] }),
      routinesInstanceId: null,
      refreshRoutines: vi.fn(async () => {}),
      loadRoutineToolCatalog: vi.fn(async () => CATALOG),
      readChatModels: vi.fn(async () => ({ models: [], discovered: true, error: null })),
    });

    render();
    await settle();
    await openEditor(existing.id);

    const modeButtons = () => {
      const group = document.querySelector('[role="group"][aria-label="Mode"]')!;
      const buttons = [...group.querySelectorAll("button")];
      return {
        build: buttons.find((b) => b.textContent === "Build")!,
        plan: buttons.find((b) => b.textContent === "Plan")!,
      };
    };
    expect(modeButtons().plan.getAttribute("aria-pressed")).toBe("true");
    expect(modeButtons().plan.disabled).toBe(false);

    const select = document.querySelector<HTMLSelectElement>("[data-routine-artifact-select]")!;
    const selectSetter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!;
    await act(async () => {
      selectSetter.call(select, ARTIFACT_ID);
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await settle();

    expect(modeButtons().build.getAttribute("aria-pressed")).toBe("true");
    expect(modeButtons().plan.disabled).toBe(true);
    expect(modeButtons().plan.dataset.tip).toContain("Build mode");

    await act(async () => {
      selectSetter.call(select, "");
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await settle();

    expect(modeButtons().plan.disabled).toBe(false);
  });

  it("surfaces validation alert and blocks Save for a remote routine in legacy Plan mode with an artifact until switched to Build", async () => {
    const remoteProject = "/remote/proj";
    const legacyRemote = routine({
      id: "p".repeat(22),
      name: "Legacy remote refresh",
      mode: "plan",
      destination: { projectCwd: remoteProject, workspace: "worktree" },
      artifact: { artifactId: ARTIFACT_ID, datasetIds: ["tickets"], autoApply: false },
    });
    const remote = remoteInstance({
      id: "inst-studio",
      nickname: "studio",
      url: "https://studio.tailnet:4677",
      status: "joined",
      routinesEnabled: true,
      projects: [{
        project: {
          path: remoteProject,
          name: "Studio Repo",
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
      }],
    });
    useStore.setState({
      state: backendState({ routinesEnabled: true, remoteInstances: [remote] }),
      routinesInstanceId: "inst-studio",
      routinesByInstance: {
        "inst-studio": routinesState({ machineLabel: "studio", routines: [legacyRemote] }),
      },
      routinesLoadError: {},
      routinesLoading: {},
      loadRoutineToolCatalog: vi.fn(async () => CATALOG),
      readChatModels: vi.fn(async () => ({ models: [], discovered: true, error: null })),
    });
    render();
    await settle();
    await openEditor(legacyRemote.id);

    const alert = document.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("Artifact refresh routines must run in Build mode");
    expect(buttonNamed("Save routine").disabled).toBe(true);

    const group = document.querySelector('[role="group"][aria-label="Mode"]')!;
    const buildBtn = [...group.querySelectorAll("button")].find((b) => b.textContent === "Build")!;
    const planBtn = [...group.querySelectorAll("button")].find((b) => b.textContent === "Plan")!;
    expect(planBtn.disabled).toBe(true);
    expect(buildBtn.disabled).toBe(false);

    act(() => buildBtn.click());
    await settle();
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(buttonNamed("Save routine").disabled).toBe(false);
  });
});

describe("RoutineInspector review surface completeness (#1447)", () => {
  async function inspectRoutine(rec: RoutineRecord): Promise<HTMLElement> {
    useStore.setState({ routinesState: routinesState({ routines: [rec] }), routineFocusId: rec.id });
    const host = render();
    await settle();
    return host.querySelector<HTMLElement>(`[data-routine-inspector="${rec.id}"]`)!;
  }

  it("shows verbatim pre/post hooks with host-named copper warning and hides section when blank", async () => {
    const withHooks = routine({
      scripts: { pre: "  git fetch --prune\n  echo ready", post: "npm run lint\n  # done" },
    });
    const inspector = await inspectRoutine(withHooks);
    expect(inspector.querySelector("[data-routine-inspector-hooks]")).not.toBeNull();
    expect(inspector.querySelector("[data-routine-inspector-hooks-warning]")?.textContent).toContain(
      "Runs on work-laptop as the host user, outside Tool policy.",
    );
    expect(inspector.querySelector("[data-routine-inspector-hook='pre'] pre")?.textContent).toBe(
      "  git fetch --prune\n  echo ready",
    );
    expect(inspector.querySelector("[data-routine-inspector-hook='post'] pre")?.textContent).toBe(
      "npm run lint\n  # done",
    );

    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";

    const blankHooks = routine({ scripts: { pre: "   ", post: "\n" } });
    const cleanInspector = await inspectRoutine(blankHooks);
    expect(cleanInspector.querySelector("[data-routine-inspector-hooks]")).toBeNull();
  });

  it("gates the CLI-bypass note on allowed bash/eval tools", async () => {
    const safe = await inspectRoutine(routine());
    expect(safe.querySelector("[data-routine-inspector-cli-bypass]")).toBeNull();
    expect(safe.textContent).not.toContain("always bypass the policy");

    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";

    const risky = routine({
      toolPolicy: {
        allow: ["read", "eval", "bash"],
        deny: [],
        lastReviewedAt: "2026-11-01T00:00:00.000Z",
        reviewedCatalog: ["read", "bash", "eval"],
      },
    });
    const riskyInspector = await inspectRoutine(risky);
    const note = riskyInspector.querySelector("[data-routine-inspector-cli-bypass]");
    expect(note).not.toBeNull();
    expect(note?.textContent).toContain("bash, eval");
    expect(note?.textContent).toContain("bypass Tool policy");
  });

  it("displays configured notification flags, effective agentMessage, inactive agentMessage, and hard-denied override", async () => {
    // All off -> compact Off row, no Notifications section.
    const offInspector = await inspectRoutine(routine());
    expect(offInspector.querySelector("[data-routine-inspector-notifications]")).toBeNull();
    expect(offInspector.textContent).toContain("Notifications");
    expect(offInspector.textContent).toContain("Off");

    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";

    // onComplete: false + agentMessage: true -> no Agent message chip or warning.
    const inactiveAgent = routine({
      notifications: { onStart: true, onApproval: false, onComplete: false, onFail: true, agentMessage: true },
    });
    const inactiveInspector = await inspectRoutine(inactiveAgent);
    const inactiveSection = inactiveInspector.querySelector("[data-routine-inspector-notifications]")!;
    expect(inactiveSection.textContent).toContain("On start");
    expect(inactiveSection.textContent).toContain("On fail");
    expect(inactiveSection.textContent).not.toContain("Agent message");
    expect(inactiveInspector.querySelector("[data-routine-inspector-agent-notify]")).toBeNull();

    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";

    // onComplete: true + agentMessage: true -> shows Agent message chip and omp-ui_notify allow callout.
    const effectiveAgent = routine({
      notifications: { onStart: false, onApproval: true, onComplete: true, onFail: false, agentMessage: true },
    });
    const effectiveInspector = await inspectRoutine(effectiveAgent);
    expect(effectiveInspector.querySelector("[data-routine-inspector-notifications]")?.textContent).toContain(
      "Agent message",
    );
    expect(effectiveInspector.querySelector("[data-routine-inspector-agent-notify]")?.textContent).toContain(
      "Compiles omp-ui_notify to allow without prompting.",
    );

    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";

    // Effective agentMessage with omp-ui_notify hard-denied -> surfaces deny override.
    const deniedNotify = routine({
      notifications: { onStart: false, onApproval: false, onComplete: true, onFail: false, agentMessage: true },
      toolPolicy: {
        allow: ["read"],
        deny: ["omp-ui_notify"],
        lastReviewedAt: "2026-11-01T00:00:00.000Z",
        reviewedCatalog: ["read"],
      },
    });
    const deniedInspector = await inspectRoutine(deniedNotify);
    expect(deniedInspector.querySelector("[data-routine-inspector-agent-notify]")?.textContent).toContain(
      "omp-ui_notify is hard-denied in Tool policy.",
    );
  });
});

describe("RoutineEditor dirty-state guards, Save & Run now, and Card 2 label (#1447)", () => {
  function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")!.set!;
    act(() => {
      setter.call(el, value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  it("renames Card 2 label to Execution & spend", async () => {
    const host = render();
    await settle();
    await openEditor();
    expect(host.textContent).toContain("Execution & spend");
    expect(host.textContent).not.toContain("Schedule & execution");
  });

  it("treats an untouched new routine as clean after async catalog filtering and navigates back without prompting", async () => {
    render();
    await settle();
    await act(async () => buttonNamed("New routine").click());
    await settle();
    expect(useStore.getState().routineEditorDirty).toBe(false);

    await act(async () => buttonNamed("← All routines").click());
    expect(document.querySelector("[data-routine-discard-dialog]")).toBeNull();
    expect(document.querySelector("[data-routine-editor]")).toBeNull();
  });

  it("guards Back, Close Routines, New routine, host switch, and same-host routineFocusId when dirty, ignoring vanished focus ids", async () => {
    const second = routine({ id: "b".repeat(22), name: "Evening wrap" });
    const remote = remoteInstance({ id: "inst-studio", nickname: "studio", status: "joined", routinesEnabled: true });
    const selectRoutinesHost = vi.fn((id: string | null) =>
      useStore.setState({
        routinesInstanceId: id,
        routineFocusId: null,
        routineEditorDirty: false,
        pendingRoutineDiscard: null,
      }),
    );
    useStore.setState({
      state: { ...useStore.getState().state!, remoteInstances: [remote] },
      routinesState: routinesState({ routines: [routine(), second] }),
      routinesInstanceId: null,
      selectRoutinesHost,
    });
    render();
    await settle();
    await openEditor(routine().id);

    const nameInput = document.querySelector<HTMLInputElement>('input[aria-label="Name"]')!;
    setInputValue(nameInput, "Morning overview edited");
    expect(useStore.getState().routineEditorDirty).toBe(true);

    // 1) Vanished focus id clears without prompting.
    act(() => useStore.setState({ routineFocusId: "z".repeat(22) }));
    await settle();
    expect(document.querySelector("[data-routine-discard-dialog]")).toBeNull();
    expect(useStore.getState().routineFocusId).toBeNull();
    expect(nameInput.value).toBe("Morning overview edited");

    // 2) Back prompts -> Keep editing preserves draft.
    await act(async () => buttonNamed("← All routines").click());
    expect(document.querySelector("[data-routine-discard-dialog]")).not.toBeNull();
    await act(async () => buttonNamed("Keep editing").click());
    expect(document.querySelector("[data-routine-discard-dialog]")).toBeNull();
    expect(document.querySelector<HTMLInputElement>('input[aria-label="Name"]')?.value).toBe(
      "Morning overview edited",
    );

    // 3) Close Routines prompts -> Keep editing does not close.
    await act(async () => buttonNamed("← Sessions").click());
    expect(document.querySelector("[data-routine-discard-dialog]")).not.toBeNull();
    expect(closeRoutines).not.toHaveBeenCalled();
    await act(async () => buttonNamed("Keep editing").click());
    expect(closeRoutines).not.toHaveBeenCalled();

    // 4) Host switch via RoutinesHostMenu prompts -> Keep editing stays on local host.
    const hostTrigger = document.querySelector<HTMLButtonElement>("[data-routines-host-trigger]")!;
    await act(async () => hostTrigger.click());
    const studioItem = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find((b) =>
      b.textContent?.includes("studio"),
    )!;
    await act(async () => studioItem.click());
    expect(selectRoutinesHost).not.toHaveBeenCalled();
    expect(document.querySelector("[data-routine-discard-dialog]")).not.toBeNull();
    await act(async () => buttonNamed("Keep editing").click());
    expect(selectRoutinesHost).not.toHaveBeenCalled();

    // 5) Wide toolbar New routine prompts -> Keep editing keeps draft.
    await act(async () => buttonNamed("New routine").click());
    expect(document.querySelector("[data-routine-discard-dialog]")).not.toBeNull();
    await act(async () => buttonNamed("Keep editing").click());
    expect(document.querySelector<HTMLInputElement>('input[aria-label="Name"]')?.value).toBe(
      "Morning overview edited",
    );

    // 6) Existing same-host routineFocusId prompts -> Discard changes focuses target routine.
    act(() => useStore.setState({ routineFocusId: second.id }));
    await settle();
    expect(document.querySelector("[data-routine-discard-dialog]")).not.toBeNull();
    await act(async () => buttonNamed("Discard changes").click());
    await settle();
    expect(document.querySelector("[data-routine-discard-dialog]")).toBeNull();
    expect(document.querySelector(`[data-routine-inspector="${second.id}"]`)).not.toBeNull();
    expect(useStore.getState().routineEditorDirty).toBe(false);

    // 7) Confirming Close Routines while dirty invokes closeRoutines.
    await openEditor(second.id);
    setInputValue(document.querySelector<HTMLInputElement>('input[aria-label="Name"]')!, "Evening wrap edited");
    await act(async () => buttonNamed("← Sessions").click());
    expect(document.querySelector("[data-routine-discard-dialog]")).not.toBeNull();
    await act(async () => buttonNamed("Discard changes").click());
    expect(closeRoutines).toHaveBeenCalledTimes(1);
  });

  it("disables plain Run now when dirty, offers Save & Run now, and preserves refusal across store echo", async () => {
    let current = routine();
    const updateRoutine = vi.fn(async (_id: string, patch: Partial<RoutineRecord>) => {
      current = { ...current, ...patch };
      return current;
    });
    useStore.setState({ updateRoutine });
    render();
    await settle();
    await openEditor(current.id);

    // Clean state: Run now enabled, Save & Run now absent.
    expect(buttonNamed("Run now").disabled).toBe(false);
    expect([...document.querySelectorAll("button")].some((b) => b.textContent?.trim() === "Save & Run now")).toBe(
      false,
    );

    // Make invalid dirty edit -> plain Run now disabled, Save & Run now disabled.
    const nameInput = document.querySelector<HTMLInputElement>('input[aria-label="Name"]')!;
    setInputValue(nameInput, "   ");
    expect(buttonNamed("Run now").disabled).toBe(true);
    expect(buttonNamed("Run now").dataset.tip).toContain("Save changes first");
    expect(buttonNamed("Save & Run now").disabled).toBe(true);

    // Make valid dirty edit -> Save fails -> runRoutineNow not called, draft stays dirty.
    setInputValue(nameInput, "Morning overview v2");
    expect(buttonNamed("Save & Run now").disabled).toBe(false);
    updateRoutine.mockRejectedValueOnce(new Error("disk full"));
    await act(async () => buttonNamed("Save & Run now").click());
    await settle();
    expect(runRoutineNow).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("disk full");
    expect(useStore.getState().routineEditorDirty).toBe(true);

    // Save succeeds, scheduler refuses -> message shown, editor clean, survives delayed routines:state echo.
    runRoutineNow.mockRejectedValueOnce(new Error("Another routine is already running."));
    await act(async () => buttonNamed("Save & Run now").click());
    await settle();
    expect(updateRoutine).toHaveBeenCalledWith(
      current.id,
      expect.objectContaining({ name: "Morning overview v2" }),
      null,
    );
    expect(runRoutineNow).toHaveBeenCalledWith(current.id, null);
    expect(useStore.getState().routineEditorDirty).toBe(false);
    expect(document.querySelector("[data-routine-action-error]")?.textContent).toBe(
      "Routine saved, not run: Another routine is already running.",
    );

    // Simulate delayed routines:state broadcast echo from main process.
    act(() => useStore.setState({ routinesState: routinesState({ routines: [current] }) }));
    await settle();
    expect(document.querySelector("[data-routine-action-error]")?.textContent).toBe(
      "Routine saved, not run: Another routine is already running.",
    );
  });

  it("guards Open session from the Run history tab while the editor has unsaved edits", async () => {
    const openSession = vi.fn(async () => {});
    const runTabId = "tab-run-1";
    const baseState = useStore.getState().state!;
    useStore.setState({
      state: {
        ...baseState,
        projects: [
          {
            ...baseState.projects[0]!,
            sessions: [
              {
                tabId: runTabId,
                sessionId: "s-run-1",
                lineageDir: "lineage",
                projectCwd: PROJECT,
                launchedAt: "t",
                mode: "rpc-ui",
                worktree: null,
                planImplementationSource: null,
                experiment: null,
                fleet: null,
                agentMode: "build",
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
                chat: false,
                askSource: null,
                cachedTitle: "Morning run",
                cachedModified: "t",
                title: "Morning run",
                status: "complete",
                live: "live",
                pendingPlan: null,
                planSettle: null,
                streamStalled: false,
              },
            ],
          },
        ],
      },
      routinesState: routinesState({
        runs: [run({ id: "run-1", tabId: runTabId, outcome: "on-time", pruned: false })],
      }),
      openSession,
    });
    render();
    await settle();
    await openEditor();

    setInputValue(document.querySelector<HTMLInputElement>('input[aria-label="Name"]')!, "Edited before history");
    await act(async () => routineTab("history").click());
    await act(async () => buttonNamed("Open session").click());

    // Must prompt before opening session or closing Routines.
    expect(document.querySelector("[data-routine-discard-dialog]")).not.toBeNull();
    expect(openSession).not.toHaveBeenCalled();
    expect(closeRoutines).not.toHaveBeenCalled();

    // Keep editing preserves draft and stays in editor.
    await act(async () => buttonNamed("Keep editing").click());
    expect(document.querySelector("[data-routine-discard-dialog]")).toBeNull();
    expect(openSession).not.toHaveBeenCalled();
    expect(closeRoutines).not.toHaveBeenCalled();
    expect(document.querySelector<HTMLInputElement>('input[aria-label="Name"]')?.value).toBe("Edited before history");

    // Discard changes opens the session and closes Routines.
    await act(async () => buttonNamed("Open session").click());
    await act(async () => buttonNamed("Discard changes").click());
    expect(openSession).toHaveBeenCalledWith(runTabId);
    expect(closeRoutines).toHaveBeenCalledTimes(1);
  });
});

describe("Routines authoring ergonomics, Failed filter, compact parity, and quick-run confirm (#1448)", () => {
  function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")!.set!;
    act(() => {
      setter.call(el, value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  function setSelectValue(el: HTMLSelectElement, value: string): void {
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!;
    act(() => {
      setter.call(el, value);
      el.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }

  it("renders a 5-fire preview distinguishing armed vs paused and preserves rose Never for 0-fire valid crons", async () => {
    render();
    await settle();
    await openEditor();

    // Armed routine shows 5 upcoming fires and armed copy.
    const nextRun = document.querySelector("[data-next-run]")!;
    expect(nextRun.textContent).toContain("Next 5 scheduled fires (UTC)");
    expect(nextRun.hasAttribute("data-schedule-preview-paused")).toBe(false);
    expect(document.querySelectorAll("[data-schedule-preview] li")).toHaveLength(5);

    // Toggle paused -> paused framing with chip and muted preview.
    const enabledSwitch = document.querySelector<HTMLButtonElement>('button[role="switch"][aria-label="Enabled"]')!;
    act(() => enabledSwitch.click());
    await settle();
    const pausedRun = document.querySelector("[data-next-run]")!;
    expect(pausedRun.hasAttribute("data-schedule-preview-paused")).toBe(true);
    expect(pausedRun.textContent).toContain("Paused — if enabled, next 5 fires (UTC)");
    expect(document.querySelectorAll("[data-schedule-preview] li")).toHaveLength(5);

    // Valid 0-fire cron (Feb 30) shows rose "Never" and no preview list.
    act(() => buttonNamed("Cron").click());
    await settle();
    setInputValue(
      document.querySelector<HTMLInputElement>('input[aria-label="Cron expression or @macro"]')!,
      "0 8 30 2 *",
    );
    await settle();
    expect(document.querySelector("[data-next-run]")?.textContent).toBe("Never");
    expect(document.querySelector("[data-schedule-preview]")).toBeNull();
  });

  it("edits timeZone, rejects invalid zones, saves edited zone, and preserves Save & Run now refusal across store echo", async () => {
    let current = routine({ timeZone: "UTC" });
    const updateRoutine = vi.fn(async (_id: string, patch: RoutinePatch) => {
      current = { ...current, ...patch };
      return current;
    });
    runRoutineNow.mockRejectedValueOnce(new Error("Host busy right now."));
    useStore.setState({
      routinesState: routinesState({ routines: [current] }),
      updateRoutine,
    });
    render();
    await settle();
    await openEditor();

    const tzInput = document.querySelector<HTMLInputElement>('input[aria-label="Time zone"]')!;
    expect(tzInput.value).toBe("UTC");

    // Invalid zone marks dirty and blocks Save.
    setInputValue(tzInput, "Mars/Base");
    await settle();
    expect(useStore.getState().routineEditorDirty).toBe(true);
    expect(buttonNamed("Save routine").disabled).toBe(true);
    expect(document.querySelector("[data-next-run]")?.textContent).toContain("Enter a valid IANA time zone");

    // Valid zone enables Save and Save & Run now; preserves refusal across store echo.
    setInputValue(tzInput, "America/New_York");
    await settle();
    expect(buttonNamed("Save routine").disabled).toBe(false);
    expect(document.querySelector("[data-next-run]")?.textContent).toContain("(America/New_York)");

    await act(async () => buttonNamed("Save & Run now").click());
    await settle();
    expect(updateRoutine).toHaveBeenCalledWith(
      current.id,
      expect.objectContaining({ timeZone: "America/New_York" }),
      null,
    );
    expect(document.querySelector("[data-routine-action-error]")?.textContent).toBe(
      "Routine saved, not run: Host busy right now.",
    );
    // Simulate store echo arriving after Save & Run now.
    act(() => useStore.setState({ routinesState: routinesState({ routines: [current] }) }));
    await settle();
    expect(document.querySelector("[data-routine-action-error]")?.textContent).toBe(
      "Routine saved, not run: Host busy right now.",
    );
  });

  it("shows advisory schedule collision banner for same-project, same-artifact (reacting to artifactId edits), and host-ceiling breaches while ignoring 2 unrelated projects (#1450)", async () => {
    const ART_ID = "11111111-1111-4111-8111-111111111111";
    backendMock.artifactList.mockResolvedValue({
      artifacts: [
        {
          artifactId: ART_ID,
          ownerInstanceId: "11111111-1111-4111-8111-111111111111",
          title: "Daily metrics",
          managed: true,
          currentCodeRevisionId: "22222222-2222-4222-8222-222222222222",
          currentDataSnapshotId: "33333333-3333-4333-8333-333333333333",
          generation: 1,
          keptAt: "2026-11-22T00:00:00.000Z",
          createdAt: "2026-11-22T00:00:00.000Z",
          updatedAt: "2026-11-22T00:00:00.000Z",
          pinnedAt: null,
        },
      ],
      nextCursor: null,
      libraryBytesUsed: 0,
      totalCount: 1,
      pendingReviewCount: 0,
      pendingReviewPreview: [],
      origins: [],
    });
    backendMock.artifactDescribe.mockResolvedValue({
      artifact: {
        artifactId: ART_ID,
        ownerInstanceId: "11111111-1111-4111-8111-111111111111",
        title: "Daily metrics",
        managed: true,
        currentCodeRevisionId: "22222222-2222-4222-8222-222222222222",
        currentDataSnapshotId: "33333333-3333-4333-8333-333333333333",
        generation: 1,
        keptAt: "2026-11-22T00:00:00.000Z",
        createdAt: "2026-11-22T00:00:00.000Z",
        updatedAt: "2026-11-22T00:00:00.000Z",
        pinnedAt: null,
      },
      datasets: [{ id: "metrics", title: "Metrics", schema: "v1" }],
    });

    // 1. Two unrelated Projects sharing a minute produce NO collision banner.
    const main = routine({ id: "a".repeat(22), name: "Morning overview", schedule: { kind: "cron", expr: "0 8 * * 1-5" }, timeZone: "UTC" });
    const otherProj = routine({ id: "c".repeat(22), name: "Other repo check", schedule: { kind: "cron", expr: "0 8 * * 1-5" }, timeZone: "UTC", destination: { projectCwd: "/projects/two", workspace: "worktree" } });
    useStore.setState({
      state: { ...useStore.getState().state!, artifactLibraryEnabled: true },
      routinesState: routinesState({ routines: [main, otherProj] }),
    });
    render();
    await settle();
    await openEditor(main.id);
    expect(document.querySelector("[data-routine-schedule-collisions]")).toBeNull();

    // 2. Same-project routine shows the banner with Same project chip (and excludes the unrelated otherProj).
    const sameProj = routine({ id: "b".repeat(22), name: "Inbox digest", schedule: { kind: "cron", expr: "0 8 * * 1-5" }, timeZone: "UTC", destination: { projectCwd: PROJECT, workspace: "worktree" } });
    act(() => {
      useStore.setState({ routinesState: routinesState({ routines: [main, sameProj, otherProj] }) });
    });
    await settle();
    const callout = document.querySelector("[data-routine-schedule-collisions]");
    expect(callout).not.toBeNull();
    expect(callout!.textContent).toContain("Shares a scheduled minute with 1 enabled routine on work-laptop");
    expect(callout!.textContent).toContain(`up to ${ROUTINE_HOST_MAX_CONCURRENT_RUNS} concurrent active runs per host`);
    expect(callout!.textContent).toContain("Inbox digest");
    expect(callout!.textContent).not.toContain("Other repo check");
    expect(callout!.querySelectorAll("[data-collision-same-project]")).toHaveLength(1);

    // Advisory only: editing name still allows saving.
    setInputValue(document.querySelector<HTMLInputElement>('input[aria-label="Name"]')!, "Morning overview v2");
    await settle();
    expect(buttonNamed("Save routine").disabled).toBe(false);

    // 3. Changing only draft.artifactId to match another Project's routine immediately surfaces Same artifact chip.
    const sharedArtOther = routine({
      id: "d".repeat(22),
      name: "Artifact refresher",
      schedule: { kind: "cron", expr: "0 8 * * 1-5" },
      timeZone: "UTC",
      destination: { projectCwd: "/projects/three", workspace: "worktree" },
      artifact: { artifactId: ART_ID, datasetIds: ["metrics"], autoApply: false },
    });
    act(() => {
      useStore.setState({ routinesState: routinesState({ routines: [main, sharedArtOther] }) });
    });
    await settle();
    expect(document.querySelector("[data-routine-schedule-collisions]")).toBeNull();

    const artifactSelect = document.querySelector<HTMLSelectElement>("[data-routine-artifact-select]")!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!;
      setter.call(artifactSelect, ART_ID);
      artifactSelect.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await settle();
    const artCallout = document.querySelector("[data-routine-schedule-collisions]");
    expect(artCallout).not.toBeNull();
    expect(artCallout!.textContent).toContain("Artifact refresher");
    expect(artCallout!.querySelectorAll("[data-collision-same-artifact]")).toHaveLength(1);

    // 4. ROUTINE_HOST_MAX_CONCURRENT_RUNS + 1 distinct Projects at the same minute triggers host-ceiling warning.
    const ceilingOthers = Array.from({ length: ROUTINE_HOST_MAX_CONCURRENT_RUNS }, (_, i) =>
      routine({
        id: `${String(i + 1).padStart(2, "0")}${"e".repeat(20)}`,
        name: `Peer project ${i + 1}`,
        schedule: { kind: "cron", expr: "0 8 * * 1-5" },
        timeZone: "UTC",
        destination: { projectCwd: `/projects/peer-${i + 1}`, workspace: "worktree" },
      }),
    );
    act(() => {
      useStore.setState({ routinesState: routinesState({ routines: [main, ...ceilingOthers] }) });
    });
    await settle();
    const hostCallout = document.querySelector("[data-routine-schedule-collisions]");
    expect(hostCallout).not.toBeNull();
    expect(hostCallout!.textContent).toContain(
      `Shares a scheduled minute with ${ROUTINE_HOST_MAX_CONCURRENT_RUNS} enabled routines on work-laptop`,
    );
  });

  it("duplicates from table, inspector, and editor as paused with artifact: null, and guards delayed host switch / navigation", async () => {
    const source = routine({
      id: "a".repeat(22),
      name: "Morning overview",
      enabled: true,
      artifact: {
        artifactId: "11111111-1111-4111-8111-111111111111",
        datasetIds: ["inbox"],
        autoApply: true,
      },
    });
    const second = routine({ id: "b".repeat(22), name: "Second routine" });
    let nextCopyNum = 1;
    const createRoutine = vi.fn(async (input: RoutineInput) => {
      const id = `${String(nextCopyNum++)}`.repeat(22);
      return routine({ ...input, id });
    });
    useStore.setState({
      routinesState: routinesState({ routines: [source, second] }),
      createRoutine,
    });
    render();
    await settle();

    // 1. Table row Duplicate -> opens new paused copy in editor even before store echo arrives.
    const row = document.querySelector<HTMLElement>(`[data-routine-row="${source.id}"]`)!;
    const rowDup = [...row.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Duplicate")!;
    await act(async () => rowDup.click());
    await settle();
    expect(createRoutine).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Morning overview (copy)", enabled: false, artifact: null }),
      null,
    );
    expect(document.querySelector("[data-routine-editor]")).not.toBeNull();
    expect(document.querySelector<HTMLInputElement>('input[aria-label="Name"]')?.value).toBe("Morning overview (copy)");

    // 2. Editor Duplicate -> creates another copy.
    await act(async () => buttonNamed("Duplicate").click());
    await settle();
    expect(createRoutine).toHaveBeenCalledTimes(2);

    // 3. Go back and open Inspector -> check Time zone row and Duplicate button.
    await act(async () => buttonNamed("← All routines").click());
    await settle();
    expect(document.querySelector("[data-routine-inspector]")).toBeNull();
    const inspectBtn = [...document.querySelector(`[data-routine-row="${source.id}"]`)!.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "Inspect",
    )!;
    await act(async () => inspectBtn.click());
    await settle();
    const inspector = document.querySelector("[data-routine-inspector]")!;
    expect(inspector.textContent).toContain("Time zone");
    expect(inspector.textContent).toContain("UTC");
    const inspDup = [...inspector.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Duplicate")!;
    await act(async () => inspDup.click());
    await settle();
    expect(createRoutine).toHaveBeenCalledTimes(3);

    // 4. Delayed duplicate: navigating to another routine before resolution must NOT hijack selection.
    let resolveNav!: (r: RoutineRecord) => void;
    createRoutine.mockImplementationOnce(
      () =>
        new Promise<RoutineRecord>((resolve) => {
          resolveNav = resolve;
        }),
    );
    await act(async () => buttonNamed("← All routines").click());
    await settle();
    expect(document.querySelector("[data-routine-inspector]")).toBeNull();
    const tableDup = [...document.querySelector(`[data-routine-row="${source.id}"]`)!.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "Duplicate",
    )!;
    act(() => tableDup.click());
    // Navigate to second routine before duplicate resolves.
    await openEditor(second.id);
    await act(async () => {
      resolveNav(routine({ id: "9".repeat(22), name: "Late copy", enabled: false, artifact: null }));
      await Promise.resolve();
    });
    await settle();
    expect(document.querySelector<HTMLInputElement>('input[aria-label="Name"]')?.value).toBe("Second routine");

    // 5. Delayed duplicate: switching host before resolution must NOT hijack or pollute new host.
    let resolveHost!: (r: RoutineRecord) => void;
    createRoutine.mockImplementationOnce(
      () =>
        new Promise<RoutineRecord>((resolve) => {
          resolveHost = resolve;
        }),
    );
    const remote = remoteInstance({ id: "inst-2", nickname: "studio-box", status: "joined", routinesEnabled: true });
    useStore.setState({
      state: backendState({
        routinesEnabled: true,
        projects: useStore.getState().state!.projects,
        remoteInstances: [remote],
      }),
      routinesByInstance: { "inst-2": routinesState({ machineLabel: "studio-box", routines: [] }) },
    });
    await act(async () => buttonNamed("Duplicate").click());
    act(() => useStore.setState({ routinesInstanceId: "inst-2" }));
    await settle();
    await act(async () => {
      resolveHost(routine({ id: "8".repeat(22), name: "Old host copy", enabled: false, artifact: null }));
      await Promise.resolve();
    });
    await settle();
    expect(document.querySelector("[data-routine-editor]")).toBeNull();
    expect(document.body.textContent).not.toContain("Old host copy");
  });

  it("supports Failed filter pill and consecutive failure streak indicators in table and inspector", async () => {
    const broken = routine({ id: "a".repeat(22), name: "Broken job" });
    const skippedAfterFail = routine({ id: "b".repeat(22), name: "Skipped after fail" });
    const healthy = routine({ id: "c".repeat(22), name: "Healthy job" });
    useStore.setState({
      routinesState: routinesState({
        routines: [broken, skippedAfterFail, healthy],
        runs: [
          run({ id: "f1", routineId: broken.id, firedAtMs: 300, outcome: "failed" }),
          run({ id: "f2", routineId: broken.id, firedAtMs: 200, outcome: "failed" }),
          run({ id: "s1", routineId: skippedAfterFail.id, firedAtMs: 300, outcome: "skipped" }),
          run({ id: "s2", routineId: skippedAfterFail.id, firedAtMs: 200, outcome: "failed" }),
          run({ id: "h1", routineId: healthy.id, firedAtMs: 300, outcome: "on-time" }),
          run({ id: "h2", routineId: healthy.id, firedAtMs: 200, outcome: "failed" }),
        ],
      }),
    });
    render();
    await settle();

    const failedPill = buttonNamed("Failed (2)");
    act(() => failedPill.click());
    await settle();
    const visibleIds = [...document.querySelectorAll("[data-routine-row]")].map((el) =>
      el.getAttribute("data-routine-row"),
    );
    expect(visibleIds.sort()).toEqual([broken.id, skippedAfterFail.id]);
    expect(
      document.querySelector(`[data-routine-row="${broken.id}"] [data-routine-failure-streak="2"]`)?.textContent,
    ).toBe("2 failed in a row");
    expect(
      document.querySelector(`[data-routine-row="${skippedAfterFail.id}"] [data-routine-failure-streak="1"]`)
        ?.textContent,
    ).toBe("Last completed failed");

    // Inspector also renders the failure streak chip.
    const inspectBroken = [...document.querySelector(`[data-routine-row="${broken.id}"]`)!.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "Inspect",
    )!;
    await act(async () => inspectBroken.click());
    await settle();
    expect(
      document.querySelector("[data-routine-inspector] [data-routine-failure-streak='2']")?.textContent,
    ).toBe("2 failed in a row");
  });

  it("gives compact shell search/filter/sort parity and snapshot-verified quick-run confirmation", async () => {
    // Compact shell (<900px)
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    });
    const fast = routine({ id: "a".repeat(22), name: "Alpha clean", enabled: true, scripts: { pre: "", post: "" } });
    const paused = routine({ id: "b".repeat(22), name: "Beta paused", enabled: false, scripts: { pre: "", post: "" } });
    const hooked = routine({ id: "c".repeat(22), name: "Gamma hooked", enabled: true, scripts: { pre: "echo pre", post: "" } });
    useStore.setState({
      routinesState: routinesState({ routines: [fast, paused, hooked] }),
    });
    render();
    await settle();

    // Compact search + filter + sort present
    const search = document.querySelector<HTMLInputElement>('input[type="search"]')!;
    const sortSelect = document.querySelector<HTMLSelectElement>('select[aria-label="Sort routines"]')!;
    expect(search).not.toBeNull();
    expect(sortSelect).not.toBeNull();

    // Sort by name
    setSelectValue(sortSelect, "name");
    await settle();
    expect([...document.querySelectorAll("[data-routine-row]")].map((el) => el.getAttribute("data-routine-row"))).toEqual([
      fast.id,
      paused.id,
      hooked.id,
    ]);

    // Filter to Paused
    act(() => buttonNamed("Paused").click());
    await settle();
    expect([...document.querySelectorAll("[data-routine-row]")].map((el) => el.getAttribute("data-routine-row"))).toEqual([
      paused.id,
    ]);

    // Back to All -> quick-run on clean enabled routine runs immediately without dialog
    act(() => buttonNamed("All").click());
    await settle();
    runRoutineNow.mockResolvedValue({ tabId: "tab-1" });
    const fastRunBtn = [...document.querySelector(`[data-routine-row="${fast.id}"]`)!.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "▶ Run",
    )!;
    await act(async () => fastRunBtn.click());
    await settle();
    expect(document.querySelector("[data-routine-quick-run-dialog]")).toBeNull();
    expect(runRoutineNow).toHaveBeenCalledWith(fast.id, null);

    // Quick-run on paused routine opens confirmation dialog
    runRoutineNow.mockClear();
    const pausedRunBtn = [...document.querySelector(`[data-routine-row="${paused.id}"]`)!.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "▶ Run",
    )!;
    await act(async () => pausedRunBtn.click());
    await settle();
    expect(document.querySelector("[data-routine-quick-run-dialog]")?.textContent).toContain("paused");
    expect(runRoutineNow).not.toHaveBeenCalled();
    await act(async () => buttonNamed("Run now").click());
    await settle();
    expect(runRoutineNow).toHaveBeenCalledWith(paused.id, null);

    // Quick-run on hooked routine: if hook changes while dialog is open, first confirm refreshes & requires re-confirm.
    runRoutineNow.mockClear();
    const hookedRunBtn = [...document.querySelector(`[data-routine-row="${hooked.id}"]`)!.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "▶ Run",
    )!;
    await act(async () => hookedRunBtn.click());
    await settle();
    expect(document.querySelector("[data-routine-quick-run-dialog]")?.textContent).toContain("echo pre");

    // Mutate the routine's pre hook in the store while the dialog is open
    const updatedHooked = { ...hooked, scripts: { pre: "rm -rf /tmp/changed", post: "" } };
    act(() =>
      useStore.setState({
        routinesState: routinesState({ routines: [fast, paused, updatedHooked] }),
      }),
    );
    await settle();

    // First click must NOT dispatch; shows changed notice with updated hook text
    await act(async () => buttonNamed("Run now").click());
    await settle();
    expect(runRoutineNow).not.toHaveBeenCalled();
    expect(document.querySelector("[data-routine-quick-run-changed]")).not.toBeNull();
    expect(document.querySelector("[data-routine-quick-run-dialog]")?.textContent).toContain("rm -rf /tmp/changed");

    // Second confirm dispatches
    await act(async () => buttonNamed("Run now").click());
    await settle();
    expect(runRoutineNow).toHaveBeenCalledWith(hooked.id, null);

    // Filtered empty state in compact shell
    act(() => buttonNamed("Refresh").click());
    await settle();
    expect(document.body.textContent).toContain("No routines match these filters");
  });
});

describe("Routines live Cancel control, duration/spend observability, and passive drift (#1449)", () => {
  function attachLiveSession(tabId: string, spend: { cost: number; aiuNano: number; aiuUnknownCalls: number; premiumRequests: number; requests?: number } | null = null): void {
    const baseState = useStore.getState().state!;
    useStore.setState({
      state: {
        ...baseState,
        projects: [
          {
            ...baseState.projects[0]!,
            sessions: [
              {
                tabId,
                sessionId: `s-${tabId}`,
                lineageDir: "lineage",
                projectCwd: PROJECT,
                launchedAt: "t",
                mode: "rpc-ui",
                worktree: null,
                planImplementationSource: null,
                experiment: null,
                fleet: null,
                agentMode: "build",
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
                routine: {
                  id: "a".repeat(22),
                  name: "Morning overview",
                  approvalEntries: {},
                  deniedBuiltins: [],
                  warnCostUsd: 2,
                  maxCostUsd: 5,
                },
                pullRequests: [],
                autoSettleOnMerge: null,
                capabilityOverrides: null,
                private: true,
                chat: false,
                askSource: null,
                cachedTitle: "Morning overview · 2026-11-21 08:00",
                cachedModified: "t",
                title: "Morning overview · 2026-11-21 08:00",
                status: null,
                live: "live",
                forkSourceTabId: null,
                spend:
                  spend === null
                    ? null
                    : {
                        requests: spend.requests ?? 2,
                        input: 100,
                        output: 50,
                        reasoning: 0,
                        cacheRead: 0,
                        cacheWrite: 0,
                        totalTokens: 150,
                        cost: spend.cost,
                        aiuNano: spend.aiuNano,
                        aiuUnknownCalls: spend.aiuUnknownCalls,
                        premiumRequests: spend.premiumRequests,
                      },
                pendingPlan: null,
                planSettle: null,
                streamStalled: false,
                turnRunning: true,
                turnAwaitingAsyncWork: false,
                awaitingHumanAnswer: false,
                pendingDialogs: [],
                projectRequest: null,
                cloneProgress: null,
                grantRaiseRequest: null,
                modelHold: null,
              },
            ],
          },
        ],
      },
    });
  }

  it("surfaces live-runs strip independent of filters, supports Open live run and confirm-once Cancel run with stale-run guard", async () => {
    const openSession = vi.fn(async () => {});
    const r1 = routine({ id: "a".repeat(22), name: "Stalled monitor", enabled: true, scripts: { pre: "", post: "echo done" } });
    const r2 = routine({ id: "b".repeat(22), name: "Paused other", enabled: false });
    const liveRun = run({
      id: "run-live-1",
      routineId: r1.id,
      routineName: r1.name,
      firedAtMs: Date.now() - 95_000,
      outcome: "running",
      tabId: "tab-live-1",
    });
    attachLiveSession("tab-live-1", { cost: 0.0421, aiuNano: 0, aiuUnknownCalls: 0, premiumRequests: 0 });
    useStore.setState({
      openSession,
      routinesState: routinesState({ routines: [r1, r2], runs: [liveRun] }),
    });
    render();
    await settle();

    // Live-runs strip is visible even when filtered to Paused (hiding r1 from the table).
    act(() => buttonNamed("Paused").click());
    await settle();
    const strip = document.querySelector("[data-routines-live-strip]")!;
    expect(strip).not.toBeNull();
    expect(strip.textContent).toContain("Stalled monitor");
    expect(strip.textContent).toContain("$0.0421");
    expect(strip.querySelector("[data-run-duration]")?.textContent).toMatch(/1m \d+s/);

    // Open live run opens session and closes Routines.
    const openBtn = [...strip.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Open live run")!;
    act(() => openBtn.click());
    expect(openSession).toHaveBeenCalledWith("tab-live-1");
    expect(closeRoutines).toHaveBeenCalled();

    // Cancel run opens confirm-once dialog mentioning post hook skip.
    const cancelBtn = [...strip.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Cancel run")!;
    act(() => cancelBtn.click());
    await settle();
    const dialog = document.querySelector("[data-routine-cancel-run-dialog]")!;
    expect(dialog).not.toBeNull();
    expect(dialog.textContent).toContain("Stopped by user");
    expect(dialog.textContent).toContain("post-run hook will be skipped");
    expect(stopRoutineRun).not.toHaveBeenCalled();

    // Confirm calls stopRoutineRun.
    const confirmBtn = [...document.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "Cancel run" && !strip.contains(b),
    )!;
    await act(async () => confirmBtn.click());
    await settle();
    expect(stopRoutineRun).toHaveBeenCalledWith("tab-live-1", null);

    // Stale-run guard: if run finishes while confirmation dialog is open, confirming does nothing.
    stopRoutineRun.mockClear();
    act(() => cancelBtn.click());
    await settle();
    expect(document.querySelector("[data-routine-cancel-run-dialog]")).not.toBeNull();
    act(() =>
      useStore.setState({
        routinesState: routinesState({
          routines: [r1, r2],
          runs: [{ ...liveRun, outcome: "on-time", finishedAtMs: Date.now() }],
        }),
      }),
    );
    await settle();
    const staleConfirmBtn = [...document.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "Cancel run",
    )!;
    await act(async () => staleConfirmBtn.click());
    await settle();
    expect(stopRoutineRun).not.toHaveBeenCalled();
  });

  it("degrades gracefully with an update-required message on older remote hosts returning unknown channel", async () => {
    const remote = remoteInstance({ id: "inst-old", nickname: "Old Box", status: "joined", routinesEnabled: true });
    const r1 = routine({ id: "a".repeat(22), name: "Remote worker" });
    const liveRun = run({
      id: "run-rem-1",
      routineId: r1.id,
      routineName: r1.name,
      firedAtMs: Date.now() - 10_000,
      outcome: "running",
      tabId: "tab-rem-1",
    });
    const baseState = useStore.getState().state!;
    useStore.setState({
      state: { ...baseState, skipTerminateConfirmation: true, remoteInstances: [remote] },
      routinesInstanceId: "inst-old",
      routinesByInstance: { "inst-old": routinesState({ machineLabel: "Old Box", routines: [r1], runs: [liveRun] }) },
    });
    stopRoutineRun.mockRejectedValueOnce(new Error("unknown channel routines:stopRun"));
    render();
    await settle();

    const strip = document.querySelector("[data-routines-live-strip]")!;
    const cancelBtn = [...strip.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Cancel run")!;
    await act(async () => cancelBtn.click());
    await settle();
    expect(reportError).toHaveBeenCalledWith("Cancelling live runs requires updating omp-ui on Old Box.");
  });

  it("shows persisted duration, Copilot AIU spend on pruned rows, neutral Stopped chip, and passive drift without calling loadRoutineToolCatalog", async () => {
    const tFire = Date.UTC(2026, 10, 21, 8, 0, 0);
    const rDrifted = routine({
      id: "a".repeat(22),
      name: "Inbox digest",
      toolPolicy: {
        allow: ["read"],
        deny: [],
        lastReviewedAt: new Date(tFire - 60_000).toISOString(),
        reviewedCatalog: ["read"],
      },
    });
    const rStopped = routine({ id: "b".repeat(22), name: "Manual stopped" });
    const prunedAiuRun = run({
      id: "run-pruned-aiu",
      routineId: rDrifted.id,
      routineName: rDrifted.name,
      firedAtMs: tFire,
      finishedAtMs: tFire + 134_000,
      outcome: "on-time",
      tabId: "tab-gone",
      pruned: true,
      addedLaterCount: 2,
      spend: { cost: 0, aiuNano: 1_500_000_000, aiuUnknownCalls: 1, premiumRequests: 2 },
    });
    const stoppedRun = run({
      id: "run-stopped-1",
      routineId: rStopped.id,
      routineName: rStopped.name,
      firedAtMs: tFire,
      finishedAtMs: tFire + 15_000,
      outcome: "failed",
      reasonCode: "stopped",
      tabId: "tab-stopped",
    });
    loadRoutineToolCatalog.mockClear();
    useStore.setState({
      routinesState: routinesState({ routines: [rDrifted, rStopped], runs: [prunedAiuRun, stoppedRun] }),
    });
    render();
    await settle();

    // Zero live catalog probes on gallery open!
    expect(loadRoutineToolCatalog).not.toHaveBeenCalled();

    const rowDrifted = document.querySelector(`[data-routine-row="${rDrifted.id}"]`)!;
    expect(rowDrifted.textContent).toContain("2m 14s");
    expect(rowDrifted.textContent).toContain("1.50+ AI Credits");
    expect(rowDrifted.querySelector("[data-routine-policy-drift]")?.textContent).toContain("2 new tools · as of last fire");

    const rowStopped = document.querySelector(`[data-routine-row="${rStopped.id}"]`)!;
    expect(rowStopped.textContent).toContain("Stopped");
    expect(rowStopped.textContent).toContain("Stopped by user");
    expect(rowStopped.textContent).toContain("15s");
    expect(rowStopped.querySelector("[data-routine-failure-streak]")).toBeNull();
  });
});

describe("Guided routine entry in RoutinesView", () => {
  it("invokes startGuidedRoutine in wide and compact layouts and disables while in flight", async () => {
    const launch = Promise.withResolvers<string | null>();
    startGuidedRoutine.mockImplementationOnce(() => launch.promise);
    render();
    await settle();

    const btn = buttonNamed("Guided routine");
    expect(btn.disabled).toBe(false);
    act(() => btn.click());
    expect(startGuidedRoutine).toHaveBeenCalledTimes(1);

    // Button shows in-flight state and ignores duplicate clicks until settled.
    const startingBtn = buttonNamed("Starting…");
    expect(startingBtn.disabled).toBe(true);
    act(() => startingBtn.click());
    expect(startGuidedRoutine).toHaveBeenCalledTimes(1);

    await act(async () => {
      launch.resolve(null);
      await Promise.resolve();
    });
    expect(buttonNamed("Guided routine").disabled).toBe(false);

    // Compact layout parity.
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn((query: string) => ({
        matches: query.includes("max-width"),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    });
    startGuidedRoutine.mockClear();
    render();
    await settle();
    const compactBtn = buttonNamed("Guided routine");
    expect(compactBtn.disabled).toBe(false);
    await act(async () => compactBtn.click());
    expect(startGuidedRoutine).toHaveBeenCalledTimes(1);
  });

  it("disables Guided routine with an explanatory tooltip when viewing a remote host", async () => {
    const remote = remoteInstance({ id: "inst-studio", nickname: "studio", status: "joined", routinesEnabled: true });
    useStore.setState({
      state: { ...useStore.getState().state!, remoteInstances: [remote] },
      routinesInstanceId: "inst-studio",
      routinesByInstance: { "inst-studio": routinesState({ machineLabel: "studio" }) },
    });
    render();
    await settle();

    const btn = buttonNamed("Guided routine");
    expect(btn.disabled).toBe(true);
    expect(btn.getAttribute("data-tip")).toContain("local Chat");
    act(() => btn.click());
    expect(startGuidedRoutine).not.toHaveBeenCalled();
  });

  it("guards unsaved RoutineEditor edits before launching a guided routine", async () => {
    render();
    await settle();
    await openEditor(routine().id);

    const nameInput = document.querySelector<HTMLInputElement>('input[aria-label="Name"]')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setter.call(nameInput, "Morning overview dirty");
      nameInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(useStore.getState().routineEditorDirty).toBe(true);

    // Clicking Guided routine prompts instead of launching immediately.
    await act(async () => buttonNamed("Guided routine").click());
    expect(document.querySelector("[data-routine-discard-dialog]")).not.toBeNull();
    expect(startGuidedRoutine).not.toHaveBeenCalled();

    // Keep editing preserves the draft.
    await act(async () => buttonNamed("Keep editing").click());
    expect(document.querySelector("[data-routine-discard-dialog]")).toBeNull();
    expect(startGuidedRoutine).not.toHaveBeenCalled();

    // Confirming Discard changes launches startGuidedRoutine.
    await act(async () => buttonNamed("Guided routine").click());
    await act(async () => buttonNamed("Discard changes").click());
    expect(startGuidedRoutine).toHaveBeenCalledTimes(1);
  });
});
