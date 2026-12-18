// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BranchList, ScopedCapabilitiesResult, SessionCouncilStatus, SessionWorktree } from "@omp-ui/core/types";
import { PRECISE_STATUS_KEY, type PreciseSnapshot } from "@omp-ui/core/precise";
import type { ThemedToken } from "shiki/core";
import type { PlanDiagnostic } from "@omp-ui/core/plan";
import type { PreparedPlanState } from "../lib/plan-document";
import type * as PreparedPlanHook from "../lib/use-prepared-plan-document";
import type { ParsedPlanSource } from "../lib/plan-source";
import type { CodeTokenizer } from "../lib/plan-highlight";
import type { Theme } from "../lib/themes";
import { backendState, remoteInstance, rpcTabState, tabInfo } from "../test/fixtures";

const clipboardImageMock = vi.hoisted(() => ({
  DOCUMENT_ACCEPT:
    "image/*,application/pdf,video/mp4,video/webm,video/quicktime,audio/mpeg,audio/wav,audio/mp4,audio/ogg,audio/opus,audio/flac,audio/aac,audio/aiff,audio/x-ms-wma,.mp4,.webm,.mov,.mp3,.wav,.m4a,.ogg,.opus,.flac,.aac,.aiff,.aif,.wma",
  hasClipboardImage: vi.fn(() => false),
  hasClipboardDocument: vi.fn(() => false),
  readClipboardImages: vi.fn(),
  readClipboardDocuments: vi.fn(),
  readImageFiles: vi.fn(),
  readDocumentFiles: vi.fn(),
}));

vi.mock("../lib/clipboard-image", () => clipboardImageMock);

/**
 * Pinned settled state for the prepared-document hook: `null` runs the real
 * pipeline (parse, transforms, structural verify, plus a layout probe jsdom
 * resolves as inconclusive without ever creating a frame); an object pins
 * exactly what the surface sees, which is how the readiness and fallback
 * cases state theirs (issue #312 follow-up).
 */
const planPrepared = vi.hoisted(() => ({ state: null as PreparedPlanState | null }));

vi.mock("../lib/use-prepared-plan-document", async (importOriginal) => {
  const original = await importOriginal<typeof PreparedPlanHook>();
  return {
    usePreparedPlanDocument: (html: string | null, identity?: string, sourceKey?: string) => {
      const state = original.usePreparedPlanDocument(html, identity, sourceKey);
      return planPrepared.state ?? state;
    },
  };
});

// Issue #329: both leaf renderers sit behind a real dynamic import (mermaid
// ~440 ms, shiki ~110 ms in this environment), which raced this file's wait
// budget under full-suite load. Stubbing the renderer and the tokenizer at the
// seams the pipeline injects keeps the substitution, guardrail, verification
// and theme behaviour under test real while making the pipeline
// microtask-only. Real-engine coverage lives in lib/plan-diagrams.smoke.test.ts
// and lib/plan-highlight.smoke.test.ts.
vi.mock("../lib/plan-diagrams", async (importOriginal) => {
  const original = await importOriginal<typeof import("../lib/plan-diagrams")>();
  return {
    ...original,
    // The pipeline injects this renderer itself (issue #384), so the stub has
    // to live on the export, not on an argument.
    renderMermaid: async (id: string) =>
      `<svg data-diagram="${id}" viewBox="0 0 10 10"></svg>`,
  };
});

vi.mock("../lib/plan-highlight", async (importOriginal) => {
  const original = await importOriginal<typeof import("../lib/plan-highlight")>();
  // One coloured token per source line keeps authored text and token spans
  // observable without loading a grammar.
  const tokenizeStub: CodeTokenizer = async (source) =>
    source
      .split("\n")
      .map((line) => [{ content: line, offset: 0, color: "#0000ff" } as ThemedToken]);
  return {
    ...original,
    planHighlightTransform: (
      parsed: ParsedPlanSource,
      theme: Theme,
      tokenize: CodeTokenizer = tokenizeStub,
    ) => original.planHighlightTransform(parsed, theme, tokenize),
  };
});

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const branches: BranchList = {
  repoRoot: "/p",
  current: "main",
  branches: ["main", "feature/y"],
  defaultBranch: "main",
  upstreamRef: null,
  upstreamRemote: null,
  hasUpstream: false,
  ahead: 0,
  behind: 0,
  mergeInProgress: false,
  upstreamFetchedAt: null,
  upstreamRefreshError: null,
  defaultRemote: "origin",
};

/** The scoped-catalog shape the Run-as-goal gate consumes (issue #846). */
function emptyCatalog(): ScopedCapabilitiesResult {
  return {
    skills: {
      status: "available" as const,
      items: [],
      roots: [],
      masterEnabled: true,
      skillCommandsEnabled: true,
      note: "bundles-not-listed" as const,
      truncated: false,
    },
    tools: { status: "available" as const, items: [] },
    agentDir: "/home/u/.omp/agent",
    projectConfigPath: null,
    ompVersion: null,
  };
}

const backendMock = {
  listBranches: vi.fn(async () => branches),
  checkoutBranch: vi.fn(async () => {}),
  suggestBranchName: vi.fn(async (): Promise<string | null> => null),
  // A pinned fresh dispatch (issue #316) reaches the real executePlan, which
  // fires the fresh implementation spawn; resolve it so the fire-and-forget
  // path settles instead of rejecting on a missing mock.
  spawnSession: vi.fn(async () => ({ tabId: "fresh-tab" })),
  // The review panel loads advisor defaults on mount; the store's staged
  // model/advisor paths call the setters below.
  getAdvisorDefaults: vi.fn(async () => ({ enabled: false, model: null })),
  remoteInstanceRequest: vi.fn(
    async (instanceId: string, channel: string, args: unknown[]): Promise<unknown> => {
      void instanceId;
      void channel;
      void args;
      return undefined;
    },
  ),
  setProjectDefaultModel: vi.fn(async () => {}),
  setProjectDefaultAdvisorModel: vi.fn(async () => {}),
  setSessionModel: vi.fn(async () => {}),
  setSessionAdvisor: vi.fn(async () => {}),
  rpcSend: vi.fn(),
  // An HTML gate settles only through main's accepted answer (#312 follow-up);
  // markdown gates never reach it.
  answerPlanReview: vi.fn(async () => ({ status: "accepted" as const })),
  // The Run-as-goal gate reads omp's `goal.enabled` config truth through the
  // scoped catalog (issue #846); a catalog that says nothing about the tool
  // leaves the switch on, matching the viewer's fallback.
  getScopedCapabilities: vi.fn(async () => emptyCatalog()),
  // The council review asks the owning process for its frozen council state.
  getSessionCouncilStatus: vi.fn(async (): Promise<SessionCouncilStatus> => ({ status: "missing-session" })),
};
Object.assign(window, { ompBackend: backendMock });
// Dynamic imports are required: store.ts → ./backend (and lib/themes)
// at module load, so the mock above must land first.
const { useStore } = await import("../store");
const { PlanReview } = await import("./PlanReview");

const TAB = "tab-1";

function preciseSnapshot(overrides: Partial<PreciseSnapshot> = {}): PreciseSnapshot {
  return {
    version: 1,
    processKey: "proc-1",
    sessionId: "sess-1",
    revision: 1,
    available: true,
    unavailable: null,
    enabled: false,
    result: null,
    ...overrides,
  };
}

function publishPrecise(tabId: string, snapshot: PreciseSnapshot): void {
  useStore.getState().handleRpcFrame(tabId, {
    type: "extension_ui_request",
    id: `precise-${snapshot.revision}-${Math.random().toString(36).slice(2)}`,
    method: "setStatus",
    statusKey: PRECISE_STATUS_KEY,
    statusText: JSON.stringify(snapshot),
  });
}

/** A gated HTML proposal carries the artifact's SHA-256 (64 lowercase hex). */
const SOURCE_HASH = "1f3c".repeat(16);
const SOURCE_KEY = "review:p1:read:1";

/**
 * The standard gate. `html` puts the proposal on an HTML artifact instead,
 * which is what switches on the document review, the readiness guard, and the
 * acknowledged answer (issue #312 follow-up).
 */
function tabState(patch: Parameters<typeof rpcTabState>[0] = {}, html = false) {
  const ext = html ? "html" : "md";
  return rpcTabState({
    status: "ready",
    // Skip the auto-title latch: an agent_end must not dispatch /rename in
    // the middle of a review case.
    hasRenamed: true,
    planReview: {
      request: {
        title: "Fix the login race",
        planFilePath: `local://fix-login-race-plan.${ext}`,
        planAbsPath: `/x/fix-login-race-plan.${ext}`,
        ...(html ? { sourceHash: SOURCE_HASH } : {}),
      },
      frame: { id: "p1" },
    },
    planText: "# Fix\n\nsteps",
    planSourceKey: patch.planText === null && patch.planHtml == null ? null : SOURCE_KEY,
    ...patch,
  });
}

function sessionRecord(tabId: string, title: string) {
  return {
    tabId,
    sessionId: `session-${tabId}`,
    lineageDir: `omp-ui--p--${tabId}`,
    projectCwd: "/p",
    launchedAt: "t",
    mode: "rpc-ui" as const,
    planImplementationSource: null, experiment: null, fleet: null,
    agentMode: "build" as const,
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
    cachedTitle: title,
    cachedModified: "t",
    title,
    status: "complete" as const,
    live: "live" as const,
    pendingPlan: null,
    planSettle: null,
    streamStalled: false,
  };
}

function stateWithSessions(
  titles: Record<string, string>,
  worktrees: Record<string, SessionWorktree> = {},
  workspacePolicy: "auto" | "worktree" | "checkout" = "checkout",
) {
  return backendState({
    workspacePolicy,
    projects: [
      {
        project: {
          path: "/p",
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
        sessions: Object.entries(titles).map(([tabId, title]) => ({
          ...sessionRecord(tabId, title),
          worktree: worktrees[tabId] ?? null,
        })),
      },
    ],
  });
}

/** The standard seed: one gate-blocked review tab on a git-backed project. */
function seed(worktrees: Record<string, SessionWorktree> = {}): void {
  useStore.setState({
    tabs: [tabInfo({ tabId: TAB, projectCwd: "/p" })],
    advisorDefaults: {},
    branches: { "/p": branches },
    rpc: { [TAB]: tabState() },
    state: stateWithSessions({ [TAB]: "Planning session" }, worktrees),
  });
}

let root: Root | null = null;
let host: HTMLDivElement | null = null;

function render(fill = false): void {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<PlanReview tabId={TAB} fill={fill} />));
}

/**
 * Flushes act until the predicate holds. With the leaf renderers stubbed the
 * prepared-document pipeline is microtask-only, so each flush drains it
 * wholesale: no wall-clock budget, so suite load cannot decide the outcome
 * (issue #329). The trailing assertion names the real cause instead of letting
 * a later `toContain` miss stand in for it.
 */
async function until(ok: () => boolean): Promise<void> {
  for (let i = 0; i < 5 && !ok(); i += 1) {
    await act(async () => {});
  }
  expect(ok(), "the prepared plan document never settled").toBe(true);
}

const buttonByText = (text: string): HTMLButtonElement => {
  const found = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) => candidate.textContent === text,
  );
  expect(found).toBeDefined();
  return found!;
};

/** Palette rows are multi-span, so exact textContent matching misses them. */
const buttonContainingText = (
  text: string,
  rootEl: ParentNode = document.body,
): HTMLButtonElement => {
  const found = [...rootEl.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) => candidate.textContent?.includes(text),
  );
  expect(found).toBeDefined();
  return found!;
};

/** Branch destination segments expose their full label through aria-label. */
const branchOption = (label: string): HTMLButtonElement => {
  const found = document.body.querySelector<HTMLButtonElement>(
    `button[aria-pressed][aria-label="${label}"]`,
  );
  expect(found).not.toBeNull();
  return found!;
};

const newNameInput = (): HTMLInputElement => {
  const input = document.body.querySelector<HTMLInputElement>(
    'input[aria-label="New branch name"]',
  );
  expect(input).not.toBeNull();
  return input!;
};

const executeButton = (): HTMLButtonElement => buttonByText("Execute in this session");
/** Open the capsule's Launch setup tab (no-op if already open). */
const openSetup = (): void => {
  const trigger = document.body.querySelector<HTMLButtonElement>(
    'button[aria-label="Implementation setup"]',
  )!;
  expect(trigger).not.toBeNull();
  if (trigger.getAttribute("aria-expanded") !== "true") {
    act(() => trigger.click());
  }
};

/** Open the capsule's Refine tab (no-op if already open). */
const openRefine = (): void => {
  const trigger = [...document.body.querySelectorAll<HTMLButtonElement>("button[aria-expanded]")].find(
    (candidate) => candidate.textContent?.startsWith("Refine"),
  )!;
  expect(trigger).toBeDefined();
  if (trigger.getAttribute("aria-expanded") !== "true") {
    act(() => trigger.click());
  }
};

/** Open the capsule's Live voice tab via the header mic button (no-op if already open). */
const openVoice = (): void => {
  const trigger = document.body.querySelector<HTMLButtonElement>(
    'button[aria-label="Live voice"]',
  )!;
  expect(trigger).not.toBeNull();
  if (document.body.querySelector('section[aria-label="Live voice"]') === null) {
    act(() => trigger.click());
  }
};

/** Open the header overflow menu ("Plan actions"). */
const openMoreMenu = (): void => {
  const trigger = document.body.querySelector<HTMLButtonElement>(
    'button[aria-label="Plan actions"]',
  )!;
  expect(trigger).not.toBeNull();
  if (trigger.getAttribute("aria-expanded") !== "true") {
    act(() => trigger.click());
  }
};

const refineBarButton = (): HTMLButtonElement => {
  const trigger = [...document.body.querySelectorAll<HTMLButtonElement>("button[aria-expanded]")].find(
    (candidate) => candidate.textContent?.startsWith("Refine"),
  )!;
  expect(trigger).toBeDefined();
  return trigger;
};
const originalMatchMedia = window.matchMedia;

function setCompact(matches: boolean): void {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn(() => ({
      matches,
      media: "(max-width: 899px)",
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(() => true),
    })),
  });
}

async function typeInto(input: HTMLInputElement, value: string): Promise<void> {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function typeIntoTextarea(el: HTMLTextAreaElement, value: string): Promise<void> {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** The refine change-notes box: the only textarea in the pane. */
const notesBox = (): HTMLTextAreaElement =>
  document.body.querySelector<HTMLTextAreaElement>("textarea")!;

/** The verdict frame answering the blocked plan-review select, if one was sent. */
function verdictFrame(): Record<string, unknown> | undefined {
  const call = backendMock.rpcSend.mock.calls.find(
    (c) => (c[1] as Record<string, unknown>).type === "extension_ui_response",
  );
  return call?.[1] as Record<string, unknown> | undefined;
}

/** The refine notes' prompt frame, if refinePlan steered the planner. */
function promptFrame(): Record<string, unknown> | undefined {
  const call = backendMock.rpcSend.mock.calls.find(
    (c) => (c[1] as Record<string, unknown>).type === "prompt",
  );
  return call?.[1] as Record<string, unknown> | undefined;
}

function imagePicker(): HTMLInputElement {
  const input = document.body.querySelector<HTMLInputElement>('input[type="file"]');
  expect(input).not.toBeNull();
  return input!;
}

function choose(input: HTMLInputElement, files: File[], value: string): void {
  Object.defineProperty(input, "files", { configurable: true, value: files });
  Object.defineProperty(input, "value", { configurable: true, writable: true, value });
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

beforeEach(() => {
  vi.clearAllMocks();
  backendMock.listBranches.mockResolvedValue(branches);
  backendMock.suggestBranchName.mockResolvedValue(null);
  backendMock.getScopedCapabilities.mockResolvedValue(emptyCatalog());
  backendMock.getSessionCouncilStatus.mockResolvedValue({ status: "missing-session" });
  clipboardImageMock.hasClipboardImage.mockReset().mockReturnValue(false);
  clipboardImageMock.hasClipboardDocument.mockReset().mockReturnValue(false);
  clipboardImageMock.readClipboardImages.mockReset();
  clipboardImageMock.readClipboardDocuments.mockReset();
  clipboardImageMock.readImageFiles.mockReset().mockResolvedValue({ images: [], rejected: [] });
  clipboardImageMock.readDocumentFiles.mockReset().mockResolvedValue({
    documents: [],
    rejected: [],
  });
  setCompact(false);
  seed();
});

afterEach(() => {
  if (root !== null) {
    act(() => root!.unmount());
    root = null;
  }
  host = null;
  document.body.replaceChildren();
  document.body.style.overflow = "";
  Object.defineProperty(window, "matchMedia", { configurable: true, value: originalMatchMedia });
  // A pinned prepared state never outlives the case that pinned it.
  planPrepared.state = null;
});

describe("PlanReview git branch section (issue #25)", () => {
  it("blocks Android Back without executing, refining, or cancelling the held plan", () => {
    const held = useStore.getState().rpc[TAB]!.planReview;
    render();
    const event = new Event("omp-android-back", { cancelable: true });
    act(() => { window.dispatchEvent(event); });
    expect(event.defaultPrevented).toBe(true);
    expect(useStore.getState().rpc[TAB]!.planReview).toBe(held);
    expect(host!.querySelector('[aria-labelledby="plan-review-title"]')).not.toBeNull();
    expect(backendMock.rpcSend).not.toHaveBeenCalled();
    expect(backendMock.answerPlanReview).not.toHaveBeenCalled();
    expect(backendMock.spawnSession).not.toHaveBeenCalled();
  });

  it("renders no git branch section off-git", () => {
    useStore.setState({
      branches: {
        "/p": {
          repoRoot: null,
          current: null,
          branches: [],
          defaultBranch: null,
          upstreamRef: null,
          upstreamRemote: null,
          hasUpstream: false,
          ahead: 0,
          behind: 0,
          mergeInProgress: false,
          upstreamFetchedAt: null,
          upstreamRefreshError: null,
          // Off-git: not a repo, so no push-target remote.
          defaultRemote: null,
        },
      },
    });
    render();
    openSetup();
    expect(document.body.textContent).not.toContain("Git branch");
  });

  it("prefills the new-branch name from the plan slug", async () => {
    render();
    openSetup();
    await act(async () => branchOption("New branch").click());
    expect(newNameInput().value).toBe("fix-login-race");
  });

  it("executes on the current branch without touching git", async () => {
    render();
    await act(async () => executeButton().click());
    expect(verdictFrame()).toMatchObject({ id: "p1", value: "execute" });
    expect(backendMock.checkoutBranch).not.toHaveBeenCalled();
  });

  it.each([
    ["current", "main"],
    ["new", "feat/exact"],
    ["existing", "feature/y"],
  ] as const)("submits the exact %s project destination", async (choice, expectedBranch) => {
    const realExecutePlan = useStore.getState().executePlan;
    const executePlanSpy = vi.fn();
    useStore.setState({ executePlan: executePlanSpy });
    try {
      render();
      if (choice === "new") {
        openSetup();
        await act(async () => branchOption("New branch").click());
        await typeInto(newNameInput(), expectedBranch);
      } else if (choice === "existing") {
        openSetup();
        await act(async () => branchOption("Existing branch").click());
        await act(async () => buttonByText(expectedBranch).click());
      }
      await act(async () => executeButton().click());
      expect(executePlanSpy).toHaveBeenCalledWith(
        TAB,
        "existing",
        expect.objectContaining({
          destination: { kind: "project-checkout", branch: expectedBranch },
        }),
      );
    } finally {
      useStore.setState({ executePlan: realExecutePlan });
    }
  });

  it("creates and switches to a new branch before answering the gate", async () => {
    render();
    openSetup();
    await act(async () => branchOption("New branch").click());
    await typeInto(newNameInput(), "feat/x");
    await act(async () => executeButton().click());
    expect(backendMock.checkoutBranch).toHaveBeenCalledWith("/p", "feat/x", { create: true });
    expect(verdictFrame()).toMatchObject({ id: "p1", value: "execute" });
    // The checkout must land first: a verdict before it would dispatch the
    // implementation onto the wrong branch.
    const verdictCall = backendMock.rpcSend.mock.calls.findIndex(
      (c) => (c[1] as Record<string, unknown>).type === "extension_ui_response",
    );
    expect(backendMock.checkoutBranch.mock.invocationCallOrder[0]!).toBeLessThan(
      backendMock.rpcSend.mock.invocationCallOrder[verdictCall]!,
    );
  });

  it("keeps the gate blocked when git refuses the checkout", async () => {
    backendMock.checkoutBranch.mockRejectedValueOnce(
      new Error("error: pathspec 'feat/x' did not match any file(s) known to git"),
    );
    render();
    openSetup();
    await act(async () => branchOption("New branch").click());
    await typeInto(newNameInput(), "feat/x");
    await act(async () => executeButton().click());
    expect(document.body.textContent).toContain("pathspec 'feat/x' did not match");
    expect(verdictFrame()).toBeUndefined();
    // The review is still pending — the agent stays blocked on its select.
    expect(useStore.getState().rpc[TAB]!.planReview).not.toBeNull();
  });

  it("confirms before switching branches under a mid-turn session", async () => {
    useStore.setState({
      tabs: [
        tabInfo({ tabId: TAB, projectCwd: "/p" }),
        tabInfo({ tabId: "tab-2", projectCwd: "/p" }),
      ],
      rpc: {
        [TAB]: tabState(),
        "tab-2": tabState({ planReview: null, planText: null, status: "running" }),
      },
      state: stateWithSessions({ [TAB]: "Planning session", "tab-2": "Busy work" }),
    });
    render();
    openSetup();
    await act(async () => branchOption("Existing branch").click());
    await act(async () => buttonByText("feature/y").click());
    await act(async () => executeButton().click());
    expect(document.body.textContent).toContain("is mid-turn");
    expect(backendMock.checkoutBranch).not.toHaveBeenCalled();
    expect(verdictFrame()).toBeUndefined();

    await act(async () => buttonByText("Switch anyway").click());
    expect(backendMock.checkoutBranch).toHaveBeenCalledWith("/p", "feature/y", undefined);
    expect(verdictFrame()).toMatchObject({ id: "p1", value: "execute" });
  });

  it("does not confirm for a running worktree session of the project (issue #292)", async () => {
    useStore.setState({
      tabs: [
        tabInfo({ tabId: TAB, projectCwd: "/p" }),
        tabInfo({ tabId: "tab-2", projectCwd: "/p" }),
      ],
      rpc: {
        [TAB]: tabState(),
        "tab-2": tabState({ planReview: null, planText: null, status: "running" }),
      },
      state: stateWithSessions(
        { [TAB]: "Planning session", "tab-2": "Busy work" },
        { "tab-2": { path: "/wt/busy", branch: "feat/busy", base: null } },
      ),
    });
    render();
    openSetup();
    await act(async () => branchOption("Existing branch").click());
    await act(async () => buttonByText("feature/y").click());
    await act(async () => executeButton().click());
    // The worktree session guards its own checkout, not the project root.
    expect(document.body.textContent).not.toContain("is mid-turn");
    expect(backendMock.checkoutBranch).toHaveBeenCalledWith("/p", "feature/y", undefined);
    expect(verdictFrame()).toMatchObject({ id: "p1", value: "execute" });
  });

  it("lets the model's suggestion replace an untouched prefill", async () => {
    backendMock.suggestBranchName.mockResolvedValue("feat/model-name");
    render();
    await act(async () => {}); // flush the suggestion's .then
    openSetup();
    await act(async () => branchOption("New branch").click());
    expect(newNameInput().value).toBe("feat/model-name");
  });
  it("never overwrites a typed name with the model's suggestion", async () => {
    // Executor form required: this tsconfig's lib predates Promise.withResolvers.
    let resolveSuggest!: (value: string | null) => void;
    backendMock.suggestBranchName.mockReturnValue(
      new Promise((resolve) => {
        resolveSuggest = resolve;
      }),
    );
    render();
    openSetup();
    await act(async () => branchOption("New branch").click());
    await typeInto(newNameInput(), "my-branch");
    await act(async () => {
      resolveSuggest("feat/model-name");
    });
    expect(newNameInput().value).toBe("my-branch");
  });

  it.each(["close", "not now"])("defers from desktop %s without a verdict", async (route) => {
    render();
    if (route === "close") {
      await act(async () => {
        document.body.querySelector<HTMLButtonElement>('button[aria-label="Leave plan pending"]')!.click();
      });
    } else {
      openMoreMenu();
      await act(async () => {
        buttonByText("Not now").click();
      });
    }
    expect(verdictFrame()).toBeUndefined();
    expect(useStore.getState().rpc[TAB]!.planReview).not.toBeNull();
    expect(useStore.getState().rpc[TAB]!.planDeferred).toBe(true);
  });

  it("keeps the desktop review pending when Escape is pressed", async () => {
    render();
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(verdictFrame()).toBeUndefined();
    expect(useStore.getState().rpc[TAB]!.planDeferred).toBe(false);
    expect(host!.querySelector("h2#plan-review-title")).not.toBeNull();
  });

  it("renders the review as a dock instead of an overlay", () => {
    expect(document.body.style.overflow).toBe("");
    render();
    expect(host!.querySelector("[data-overlay-root]")).toBeNull();
    expect(document.body.style.overflow).toBe("");
  });
});

describe("PlanReview worktree execution context (issue #313)", () => {
  /** A Session-fieldset context row (aria-pressed, label-led text). */
  const contextRow = (label: string): HTMLButtonElement => {
    const found = [...document.body.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")].find(
      (candidate) => candidate.textContent?.startsWith(label),
    );
    expect(found).toBeDefined();
    return found!;
  };

  it("offers four contexts; picking worktree mints a branch and shows the worktree fields", async () => {
    render();
    openSetup();
    for (const label of [
      "This session",
      "This session, compacted",
      "Fresh session",
      "Worktree session",
    ]) {
      expect(contextRow(label)).toBeDefined();
    }
    await act(async () => contextRow("Worktree session").click());
    const input = document.body.querySelector<HTMLInputElement>("#plan-worktree-branch")!;
    expect(input).not.toBeNull();
    // Prefilled from the plan slug so Plan->Build worktrees start with a PR-ready name.
    expect(input.value).toBe("fix-login-race");
    const base = document.body.querySelector<HTMLSelectElement>("#plan-worktree-base")!;
    expect(base).not.toBeNull();
    // Base defaults to defaultBranch once the fields mount.
    await act(async () => {});
    expect(base.value).toBe("main");
    // The Git-branch fieldset is a same-session-contexts concern: hidden here.
    expect(document.body.textContent).not.toContain("Git branch");

    // Re-picking the active selection keeps the current name (issue #225).
    const chosen = input.value;
    await act(async () => contextRow("Worktree session").click());
    expect(document.body.querySelector<HTMLInputElement>("#plan-worktree-branch")!.value).toBe(
      chosen,
    );
  });

  it("disables the worktree context off-git and leaves the other contexts alone", () => {
    useStore.setState({
      branches: {
        "/p": {
          repoRoot: null,
          current: null,
          branches: [],
          defaultBranch: null,
          upstreamRef: null,
          upstreamRemote: null,
          hasUpstream: false,
          ahead: 0,
          behind: 0,
          mergeInProgress: false,
          upstreamFetchedAt: null,
          upstreamRefreshError: null,
          defaultRemote: null,
        },
      },
    });
    render();
    openSetup();
    const row = contextRow("Worktree session");
    expect(row.disabled).toBe(true);
    expect(row.title).toBe("The project isn't a git repo");
    for (const label of ["This session", "Fresh session"]) {
      expect(contextRow(label).disabled).toBe(false);
    }
    expect(buttonByText("Execute in this session")).toBeDefined();
    expect(document.body.querySelector("#plan-worktree-branch")).toBeNull();
  });

  it("keeps execute disabled while the worktree branch name is empty", async () => {
    render();
    openSetup();
    await act(async () => contextRow("Worktree session").click());
    await act(async () => {});
    const input = document.body.querySelector<HTMLInputElement>("#plan-worktree-branch")!;

    expect(buttonByText("Execute in worktree session").disabled).toBe(false);
    await typeInto(input, "");
    expect(buttonByText("Execute in worktree session").disabled).toBe(true);
    await typeInto(input, "omp-ui/renamed");
    expect(buttonByText("Execute in worktree session").disabled).toBe(false);
  });

  it("executes the worktree context with the staged spec and no checkout", async () => {
    const realExecutePlan = useStore.getState().executePlan;
    const executePlanSpy = vi.fn();
    useStore.setState({ executePlan: executePlanSpy });
    try {
      render();
      openSetup();
      await act(async () => contextRow("Worktree session").click());
      await act(async () => {});
      const input = document.body.querySelector<HTMLInputElement>("#plan-worktree-branch")!;
      const base = document.body.querySelector<HTMLSelectElement>("#plan-worktree-base")!;
      await act(async () => {
        buttonByText("Execute in worktree session").click();
        await Promise.resolve();
      });

      expect(executePlanSpy).toHaveBeenCalledTimes(1);
      expect(executePlanSpy).toHaveBeenCalledWith(
        TAB,
        "worktree",
        expect.objectContaining({
          worktree: { branch: input.value, baseRef: base.value === "" ? null : base.value, baseBranch: null },
          destination: { kind: "worktree", branch: input.value },
        }),
      );
      expect(backendMock.checkoutBranch).not.toHaveBeenCalled();
    } finally {
      useStore.setState({ executePlan: realExecutePlan });
    }
  });

  it("stages a dispatch whose base is a new branch with baseBranch (issue #405)", async () => {
    const realExecutePlan = useStore.getState().executePlan;
    const executePlanSpy = vi.fn();
    useStore.setState({ executePlan: executePlanSpy });
    try {
      render();
      openSetup();
      await act(async () => contextRow("Worktree session").click());
      await act(async () => {});
      const base = document.body.querySelector<HTMLSelectElement>("#plan-worktree-base")!;
      act(() => {
        base.value = "__new__";
        base.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await typeInto(
        document.body.querySelector<HTMLInputElement>("#plan-worktree-new-base")!,
        "TECH-123",
      );
      await act(async () => {
        buttonByText("Execute in worktree session").click();
        await Promise.resolve();
      });

      expect(executePlanSpy).toHaveBeenCalledTimes(1);
      const options = executePlanSpy.mock.calls[0]![2] as {
        worktree: { branch: string; baseRef: string | null; baseBranch: string | null };
        destination: { kind: "worktree"; branch: string };
      };
      expect(options.worktree).toEqual({
        branch: "fix-login-race",
        baseRef: "main",
        baseBranch: "TECH-123",
      });
      expect(options).toMatchObject({
        destination: { kind: "worktree", branch: "fix-login-race" },
      });
    } finally {
      useStore.setState({ executePlan: realExecutePlan });
    }
  });

  it("re-mints the worktree branch for a revised proposal", async () => {
    render();
    openSetup();
    await act(async () => contextRow("Worktree session").click());
    await act(async () => {});
    const first = document.body.querySelector<HTMLInputElement>("#plan-worktree-branch")!.value;

    // A refined-and-reproposed plan re-seeds the pane while it stays mounted.
    await act(async () => {
      useStore.setState({
        rpc: {
          [TAB]: tabState({
            planReview: {
              request: {
                title: "Fix the login race",
                planFilePath: "local://fix-login-race-plan.md",
                planAbsPath: "/x/fix-login-race-plan.md",
              },
              frame: { id: "p2" },
            },
          }),
        },
      });
    });
    // A refined-and-reproposed gate collapses the sheet and returns to the safe visible default.
    expect(document.body.querySelector("#plan-worktree-branch")).toBeNull();
    expect(buttonByText("Execute in this session").disabled).toBe(false);
    openSetup();
    expect(document.body.textContent).toContain("Git branch");

    await act(async () => contextRow("Worktree session").click());
    const second = document.body.querySelector<HTMLInputElement>("#plan-worktree-branch")!.value;
    expect(second).toBe("fix-login-race");
    expect(first).toBe("fix-login-race");
  });

  it("routes the worktree fields to the owning remote instance (issue #488)", async () => {
    const INSTANCE = "inst-remote";
    const local = stateWithSessions({ "local-tab": "Local planning session" });
    const remoteProject = {
      ...local.projects[0]!,
      sessions: [{ ...sessionRecord(TAB, "Remote planning session"), worktree: null }],
    };
    // The joiner's local git has no such repo: emptyBranchList() shape
    // (packages/core/src/branches.ts).
    backendMock.listBranches.mockResolvedValue({
      ...branches,
      repoRoot: null,
      current: null,
      branches: [],
      defaultBranch: null,
    });
    backendMock.remoteInstanceRequest.mockImplementation(async (_id, channel) => {
      if (channel === "branch:list") return branches;
      if (channel === "advisor:defaults") return { enabled: false, model: null };
      return null;
    });
    useStore.setState({
      tabs: [tabInfo({ tabId: TAB, projectCwd: "/p", instanceId: INSTANCE })],
      advisorDefaults: {},
      branches: {},
      rpc: { [TAB]: tabState() },
      state: {
        ...local,
        remoteInstances: [remoteInstance({ id: INSTANCE, projects: [remoteProject] })],
      },
    });
    render();
    // The owning host's listing must land (via useExecutionBranch's mount
    // refresh) before the worktree context row unlocks.
    await act(async () => {});
    await act(async () => {});
    openSetup();
    await act(async () => contextRow("Worktree session").click());
    await act(async () => {});
    await act(async () => {});
    expect(backendMock.remoteInstanceRequest).toHaveBeenCalledWith(
      INSTANCE,
      "branch:list",
      ["/p", undefined],
    );
    const base = document.body.querySelector<HTMLSelectElement>("#plan-worktree-base")!;
    expect([...base.options].map((o) => o.textContent)).toContain("feature/y");
    expect(
      document.body.querySelector<HTMLInputElement>("#plan-worktree-branch")!.value,
    ).toBe("fix-login-race");
  });

  it("picking the worktree context from a worktree planning session prefills the planning branch and hides the base (issue #316)", async () => {
    seed({ [TAB]: { path: "/wt/planning", branch: "omp-ui/planning1", base: "main" } });
    render();
    openSetup();
    await act(async () => contextRow("Worktree session").click());
    const input = document.body.querySelector<HTMLInputElement>("#plan-worktree-branch")!;
    // Prefilled with the planning branch, not a fresh mint.
    expect(input.value).toBe("omp-ui/planning1");
    // Nothing is cut from a base while the branch matches: the select hides.
    expect(document.body.querySelector("#plan-worktree-base")).toBeNull();
    expect(document.body.textContent).toContain("reuses this checkout in place");
    // The Git-branch fieldset is a project-checkout concern: hidden here.
    expect(document.body.textContent).not.toContain("Git branch");
  });

  it("dispatching on the planning checkout sends no base and keeps its branch (issue #405)", async () => {
    const realExecutePlan = useStore.getState().executePlan;
    const executePlanSpy = vi.fn();
    useStore.setState({ executePlan: executePlanSpy });
    try {
      seed({ [TAB]: { path: "/wt/planning", branch: "omp-ui/planning1", base: "main" } });
      render();
      openSetup();
      await act(async () => contextRow("Worktree session").click());
      await act(async () => {});
      await act(async () => {
        buttonByText("Execute in worktree session").click();
        await Promise.resolve();
      });

      expect(executePlanSpy).toHaveBeenCalledTimes(1);
      const options = executePlanSpy.mock.calls[0]![2] as {
        worktree: { branch: string; baseBranch: string | null };
        destination: { kind: "worktree"; branch: string };
      };
      expect(options.worktree.branch).toBe("omp-ui/planning1");
      expect(options.worktree.baseBranch).toBeNull();
      expect(options).toMatchObject({
        destination: { kind: "worktree", branch: "omp-ui/planning1" },
      });
    } finally {
      useStore.setState({ executePlan: realExecutePlan });
    }
  });

  it("editing the branch away from the planning branch restores the base select (issue #316)", async () => {
    seed({ [TAB]: { path: "/wt/planning", branch: "omp-ui/planning1", base: "main" } });
    render();
    openSetup();
    await act(async () => contextRow("Worktree session").click());
    const input = document.body.querySelector<HTMLInputElement>("#plan-worktree-branch")!;

    await typeInto(input, "omp-ui/fresh-cut");

    expect(document.body.querySelector("#plan-worktree-base")).not.toBeNull();
    expect(document.body.textContent).not.toContain("reuses this checkout in place");
  });

  it.each([
    ["This session", "existing"],
    ["This session, compacted", "compacted"],
    ["Fresh session", "fresh"],
  ] as const)(
    "pins %s execution to the planning worktree",
    async (contextLabel, context) => {
      const realExecutePlan = useStore.getState().executePlan;
      const executePlanSpy = vi.fn();
      useStore.setState({ executePlan: executePlanSpy });
      try {
        seed({ [TAB]: { path: "/wt/planning", branch: "omp-ui/planning1", base: "main" } });
        render();
        openSetup();
        if (context !== "existing") {
          await act(async () => contextRow(contextLabel).click());
        }
        expect(document.body.textContent).toContain("Fixed target");
        expect(
          [...document.body.querySelectorAll<HTMLElement>("[data-tip]")].some((el) =>
            el.getAttribute("data-tip")?.includes("This context stays in the planning session's worktree"),
          ),
        ).toBe(true);
        expect(document.body.textContent).toContain("omp-ui/planning1");
        expect(document.body.textContent).not.toContain("Git branch");

        await act(async () => buttonByText(`Execute in ${contextLabel.toLowerCase()}`).click());
        expect(executePlanSpy).toHaveBeenCalledWith(
          TAB,
          context,
          expect.objectContaining({
            destination: { kind: "worktree", branch: "omp-ui/planning1" },
          }),
        );
        expect(backendMock.checkoutBranch).not.toHaveBeenCalled();
      } finally {
        useStore.setState({ executePlan: realExecutePlan });
      }
    },
  );

  it("a fresh context from a non-worktree planning session keeps the git-branch section (issue #316)", async () => {
    render();
    openSetup();
    await act(async () => contextRow("Fresh session").click());
    // No planning worktree: the project-checkout branch dance still applies.
    expect(document.body.textContent).toContain("Git branch");
  });

  // The mint is the session branch's durable name (issue #428): the plan's
  // name lands in the new base's field only — never typed text.
  const branchInput = (): HTMLInputElement =>
    document.body.querySelector<HTMLInputElement>("#plan-worktree-branch")!;
  const baseSelect = (): HTMLSelectElement =>
    document.body.querySelector<HTMLSelectElement>("#plan-worktree-base")!;
  const newBaseInput = (): HTMLInputElement =>
    document.body.querySelector<HTMLInputElement>("#plan-worktree-new-base")!;

  /** Base → *new branch…*, the select's reveal transition. */
  async function revealNewBase(): Promise<void> {
    act(() => {
      baseSelect().value = "__new__";
      baseSelect().dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => {});
  }

  /** A suggestion whose answer the case delivers by hand, so it controls
   * whether the model lands before or after the user's own edit. */
  function deferredSuggestion(): { resolveSuggest: (value: string | null) => void } {
    let resolveSuggest!: (value: string | null) => void;
    backendMock.suggestBranchName.mockReturnValue(
      new Promise<string | null>((resolve) => {
        resolveSuggest = resolve;
      }),
    );
    return { resolveSuggest };
  }

  it("prefills the worktree branch from the resolved model suggestion (Slice 2)", async () => {
    backendMock.suggestBranchName.mockResolvedValue("fix/login-race");
    render();
    openSetup();
    await act(async () => contextRow("Worktree session").click());
    await act(async () => {});
    expect(branchInput().value).toBe("fix/login-race");
    expect(backendMock.suggestBranchName).toHaveBeenCalledTimes(1);
  });

  it("updates an untouched slug prefill when the model suggestion arrives late", async () => {
    const { resolveSuggest } = deferredSuggestion();
    render();
    openSetup();
    await act(async () => contextRow("Worktree session").click());
    await act(async () => {});
    expect(branchInput().value).toBe("fix-login-race");

    await act(async () => {
      resolveSuggest("fix/login-race");
    });

    expect(branchInput().value).toBe("fix/login-race");
  });

  it("prefills the new base with the plan slug and follows the model after it (issue #422)", async () => {
    const { resolveSuggest } = deferredSuggestion();
    render();
    openSetup();
    await act(async () => contextRow("Worktree session").click());
    await act(async () => {});
    // The reveal never waits on the model: the plan's slug is already there.
    await revealNewBase();
    expect(newBaseInput().value).toBe("fix-login-race");
    // Selected, so typing replaces the prefill instead of appending to it.
    expect(newBaseInput().selectionStart).toBe(0);
    expect(newBaseInput().selectionEnd).toBe(newBaseInput().value.length);

    await act(async () => {
      resolveSuggest("feat/x");
    });

    expect(newBaseInput().value).toBe("feat/x");
  });

  it("prefills a resolved suggestion on reveal of new base", async () => {
    backendMock.suggestBranchName.mockResolvedValue("feat/x");
    render();
    openSetup();
    await act(async () => contextRow("Worktree session").click());
    await act(async () => {});
    expect(branchInput().value).toBe("feat/x");

    await revealNewBase();

    expect(newBaseInput().value).toBe("feat/x");
  });
  it("never overwrites a typed branch or base name with the suggestion (issue #422)", async () => {
    const { resolveSuggest } = deferredSuggestion();
    render();
    openSetup();
    await act(async () => contextRow("Worktree session").click());
    await revealNewBase();
    await typeInto(branchInput(), "omp-ui/mine");
    await typeInto(newBaseInput(), "tech-123");

    await act(async () => {
      resolveSuggest("feat/x");
    });

    expect(branchInput().value).toBe("omp-ui/mine");
    expect(newBaseInput().value).toBe("tech-123");
  });

  it("keeps a cleared base name cleared instead of refilling the suggestion (issue #422)", async () => {
    backendMock.suggestBranchName.mockResolvedValue("feat/x");
    render();
    openSetup();
    await act(async () => contextRow("Worktree session").click());
    await act(async () => {});
    await revealNewBase();
    expect(newBaseInput().value).toBe("feat/x");

    await typeInto(newBaseInput(), "");

    // The reveal transition was null → ""; this is "" → "", so it stays put
    // and the empty-name gate blocks execute.
    expect(newBaseInput().value).toBe("");
    expect(buttonByText("Execute in worktree session").disabled).toBe(true);
  });

  it("leaves the planning checkout's branch alone when the suggestion lands (issue #316, #422)", async () => {
    const realExecutePlan = useStore.getState().executePlan;
    const executePlanSpy = vi.fn();
    useStore.setState({ executePlan: executePlanSpy });
    try {
      backendMock.suggestBranchName.mockResolvedValue("fix/login-race");
      seed({ [TAB]: { path: "/wt/planning", branch: "omp-ui/planning1", base: "main" } });
      render();
      openSetup();
      await act(async () => contextRow("Worktree session").click());
      await act(async () => {});
      expect(branchInput().value).toBe("omp-ui/planning1");

      await act(async () => {
        buttonByText("Execute in worktree session").click();
        await Promise.resolve();
      });
      const options = executePlanSpy.mock.calls[0]![2] as {
        worktree: { branch: string; baseBranch: string | null };
      };
      expect(options.worktree.branch).toBe("omp-ui/planning1");
      expect(options.worktree.baseBranch).toBeNull();
    } finally {
      useStore.setState({ executePlan: realExecutePlan });
    }
  });

  it("falls back to the plan slug when the model declines (issue #422)", async () => {
    backendMock.suggestBranchName.mockResolvedValue(null);
    render();
    openSetup();
    await act(async () => contextRow("Worktree session").click());
    await act(async () => {});
    expect(branchInput().value).toBe("fix-login-race");
    await revealNewBase();
    expect(newBaseInput().value).toBe("fix-login-race");
  });

  it("dispatches the suggested worktree branch with no base to create", async () => {
    const realExecutePlan = useStore.getState().executePlan;
    const executePlanSpy = vi.fn();
    useStore.setState({ executePlan: executePlanSpy });
    try {
      backendMock.suggestBranchName.mockResolvedValue("fix/login-race");
      render();
      openSetup();
      await act(async () => contextRow("Worktree session").click());
      await act(async () => {});
      await act(async () => {
        buttonByText("Execute in worktree session").click();
        await Promise.resolve();
      });

      const options = executePlanSpy.mock.calls[0]![2] as {
        worktree: { branch: string; baseRef: string | null; baseBranch: string | null };
        destination: { kind: "worktree"; branch: string };
      };
      expect(options.worktree).toEqual({ branch: "fix/login-race", baseRef: "main", baseBranch: null });
      expect(options.destination).toEqual({ kind: "worktree", branch: "fix/login-race" });
    } finally {
      useStore.setState({ executePlan: realExecutePlan });
    }
  });

  it("defaults PlanReview context to existing under auto policy on a free checkout, and to worktree when occupied or under worktree policy", async () => {
    // Free checkout on defaultBranch under auto keeps "existing".
    useStore.setState({
      state: stateWithSessions({ [TAB]: "Planning session" }, {}, "auto"),
      branches: { "/p": { ...branches, current: "main", defaultBranch: "main" } },
    });
    render();
    await act(async () => {});
    expect(buttonByText("Execute in this session")).toBeDefined();
    openSetup();
    expect(document.body.querySelector("#plan-worktree-branch")).toBeNull();

    // Occupied checkout under auto defaults to "worktree".
    act(() => root!.unmount());
    useStore.setState({
      state: stateWithSessions({ [TAB]: "Planning session", "tab-other": "Other Build" }, {}, "auto"),
      branches: { "/p": { ...branches, current: "main", defaultBranch: "main" } },
    });
    render();
    await act(async () => {});
    expect(buttonByText("Execute in worktree session")).toBeDefined();
    openSetup();
    expect(document.body.querySelector("#plan-worktree-branch")).not.toBeNull();

    // Explicit worktree policy on a free checkout defaults to "worktree".
    act(() => root!.unmount());
    useStore.setState({
      state: stateWithSessions({ [TAB]: "Planning session" }, {}, "worktree"),
      branches: { "/p": { ...branches, current: "main", defaultBranch: "main" } },
    });
    render();
    await act(async () => {});
    expect(buttonByText("Execute in worktree session")).toBeDefined();
    openSetup();
    expect(document.body.querySelector("#plan-worktree-branch")).not.toBeNull();

    // Explicit checkout policy keeps "existing" even when checkout is occupied.
    act(() => root!.unmount());
    useStore.setState({
      state: stateWithSessions({ [TAB]: "Planning session", "tab-other": "Other Build" }, {}, "checkout"),
      branches: { "/p": { ...branches, current: "main", defaultBranch: "main" } },
    });
    render();
    await act(async () => {});
    expect(buttonByText("Execute in this session")).toBeDefined();
    openSetup();
    expect(document.body.querySelector("#plan-worktree-branch")).toBeNull();
  });
});

describe("PlanReview dock controls (issue #277)", () => {
  it.each([false, true])("keeps the review workflow available in fill mode %s", (fill) => {
    render(fill);
    expect(host!.querySelector('[role="region"][aria-labelledby="plan-review-title"]')).not.toBeNull();
    expect(refineBarButton().disabled).toBe(false);
    expect(executeButton().disabled).toBe(false);
    openRefine();
    expect(notesBox()).not.toBeNull();
    openMoreMenu();
    expect(buttonByText("Not now").disabled).toBe(false);
  });
});

const IMAGE_ONE = { type: "image" as const, data: "one", mimeType: "image/png" };
const IMAGE_TWO = { type: "image" as const, data: "two", mimeType: "image/jpeg" };

describe("PlanReview refine attachment picker (issue #65)", () => {
  it("offers a paperclip that opens a multi-image picker", () => {
    render();
    openRefine();
    const input = imagePicker();
    const button = document.body.querySelector<HTMLButtonElement>('button[data-tip="Attach files"]')!;
    const click = vi.spyOn(input, "click");

    expect(button).not.toBeNull();
    expect(input.accept).toBe(clipboardImageMock.DOCUMENT_ACCEPT);
    expect(input.multiple).toBe(true);
    act(() => button.click());
    expect(click).toHaveBeenCalledOnce();
  });

  it("drops the paste tail from the refine placeholder", () => {
    render();
    openRefine();
    const textarea = document.body.querySelector<HTMLTextAreaElement>("textarea")!;
    expect(textarea.placeholder).toBe("What should change before implementation?");
  });

  it("adds picked files to the thumbnail strip and removes one", async () => {
    clipboardImageMock.readImageFiles.mockResolvedValueOnce({
      images: [IMAGE_ONE, IMAGE_TWO],
      rejected: [],
    });
    render();
    openRefine();
    const first = new File(["one"], "one.png", { type: "image/png" });
    const second = new File(["two"], "two.jpg", { type: "image/jpeg" });

    await act(async () => {
      choose(imagePicker(), [first, second], "chosen-images");
      await Promise.resolve();
    });
    expect(clipboardImageMock.readImageFiles).toHaveBeenCalledWith([first, second]);
    expect(document.body.querySelectorAll('img[alt^="Change note "]')).toHaveLength(2);
    expect(document.body.textContent).toContain("2 attachments");

    await act(async () => {
      document.body
        .querySelector<HTMLButtonElement>('button[aria-label="Remove change note 1"]')!
        .click();
    });
    expect(document.body.querySelectorAll('img[alt^="Change note "]')).toHaveLength(1);
    expect(document.body.textContent).toContain("1 attachment");
  });

  it("resets the input immediately so the same file can be picked again", async () => {
    clipboardImageMock.readImageFiles
      .mockResolvedValueOnce({ images: [IMAGE_ONE], rejected: [] })
      .mockResolvedValueOnce({ images: [IMAGE_ONE], rejected: [] });
    render();
    openRefine();
    const input = imagePicker();
    const file = new File(["one"], "one.png", { type: "image/png" });
    await act(async () => {
      choose(input, [file], "first-selection");
      expect(input.value).toBe("");
      await Promise.resolve();
    });
    await act(async () => {
      choose(input, [file], "same-file-selection");
      expect(input.value).toBe("");
      await Promise.resolve();
    });

    expect(clipboardImageMock.readImageFiles).toHaveBeenNthCalledWith(1, [file]);
    expect(clipboardImageMock.readImageFiles).toHaveBeenNthCalledWith(2, [file]);
    expect(document.body.querySelectorAll('img[alt^="Change note "]')).toHaveLength(2);
  });

  it("surfaces picker rejections as the paste error", async () => {
    clipboardImageMock.readImageFiles.mockResolvedValueOnce({
      images: [],
      rejected: ["broken.png could not be read"],
    });
    render();
    openRefine();
    const broken = new File(["broken"], "broken.png", { type: "image/png" });

    await act(async () => {
      choose(imagePicker(), [broken], "rejected-selection");
      await Promise.resolve();
    });
    expect(imagePicker().value).toBe("");
    expect(document.body.textContent).toContain("broken.png could not be read");
    expect(document.body.querySelectorAll('img[alt^="Change note "]')).toHaveLength(0);
  });

  it("sends picked images with the refine verdict", async () => {
    clipboardImageMock.readImageFiles.mockResolvedValueOnce({
      images: [IMAGE_ONE],
      rejected: [],
    });
    render();
    openRefine();
    const file = new File(["one"], "one.png", { type: "image/png" });

    await act(async () => {
      choose(imagePicker(), [file], "chosen-image");
      await Promise.resolve();
    });
    // Flush beyond the click: sendPrompt awaits runCommand before its rpcSend lands.
    await act(async () => {
      buttonByText("Send changes").click();
      await Promise.resolve();
    });
    expect(verdictFrame()).toMatchObject({ id: "p1", value: "refine" });
    expect(promptFrame()).toMatchObject({
      type: "prompt",
      images: [IMAGE_ONE],
    });
    expect((promptFrame()?.message as string).split("\n\n").at(-1)).toBe(
      "[omp-ui attachment routing: For tool calls, this prompt's attached image is available as attachment://1. Attachment handles restart at 1 for each prompt.]",
    );
  });
});

describe("PlanReview change notes (issue #113)", () => {
  it("clears text and attachments on refine, so the revised proposal opens empty", async () => {
    clipboardImageMock.readImageFiles.mockResolvedValueOnce({ images: [IMAGE_ONE], rejected: [] });
    render();
    openRefine();
    await act(async () => {
      choose(imagePicker(), [new File(["one"], "one.png", { type: "image/png" })], "picked");
      await Promise.resolve();
    });
    await typeIntoTextarea(notesBox(), "drop the API layer");

    await act(async () => {
      buttonByText("Send changes").click();
      await Promise.resolve();
    });
    expect(promptFrame()?.message).toContain("drop the API layer");

    // The revised proposal lands while the pane is still mounted — the exact
    // condition that used to leave the draft standing.
    await act(async () => {
      useStore.setState({
        rpc: {
          [TAB]: tabState({
            planReview: {
              request: {
                title: "Fix the login race",
                planFilePath: "local://fix-login-race-plan.md",
                planAbsPath: "/x/fix-login-race-plan.md",
              },
              frame: { id: "p2" },
            },
          }),
        },
      });
    });
    openRefine();
    expect(notesBox().value).toBe("");
    expect(document.body.querySelectorAll('img[alt^="Change note "]')).toHaveLength(0);
  });

  it("keeps the draft when the review is only deferred", async () => {
    render();
    openRefine();
    await typeIntoTextarea(notesBox(), "still thinking");
    openMoreMenu();
    await act(async () => buttonByText("Not now").click());
    await act(async () => useStore.getState().showPlanReview(TAB));
    openRefine();
    expect(notesBox().value).toBe("still thinking");
  });
});

describe("PlanReview council review", () => {
  const AVAILABLE: SessionCouncilStatus = { status: "available", memberCount: 2 };
  const councilButton = (): HTMLButtonElement | undefined =>
    [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Council review");

  function seedCouncil(options: {
    enabled: boolean;
    status: SessionCouncilStatus | Error;
    bridge: boolean;
    planFilePath?: string;
  }): void {
    const tab = tabState({
      commands: options.bridge ? [{ name: "council", description: "", source: "extension" }] : [],
    });
    if (options.planFilePath !== undefined) tab.planReview!.request.planFilePath = options.planFilePath;
    useStore.setState({
      state: { ...stateWithSessions({ [TAB]: "Planning session" }), councilEnabled: options.enabled },
      rpc: { [TAB]: tab },
    });
    if (options.status instanceof Error) backendMock.getSessionCouncilStatus.mockRejectedValue(options.status);
    else backendMock.getSessionCouncilStatus.mockResolvedValue(options.status);
  }

  it.each([
    ["the switch is off", { enabled: false, status: AVAILABLE, bridge: true }],
    ["the process captured an empty council", { enabled: true, status: { status: "empty", configWarnings: [] }, bridge: true }],
    ["the process launched with the council disabled", { enabled: true, status: { status: "disabled" }, bridge: true }],
    ["the bridge command is not advertised", { enabled: true, status: AVAILABLE, bridge: false }],
    ["the status query fails", { enabled: true, status: new Error("Unknown channel"), bridge: true }],
    ["the plan path is not an omp plan artifact", { enabled: true, status: AVAILABLE, bridge: true, planFilePath: "local://PLAN.md" }],
  ] as const)("is hidden when %s", async (_label, options) => {
    seedCouncil(options as Parameters<typeof seedCouncil>[0]);
    render();
    await act(async () => {});
    openRefine();
    expect(councilButton()).toBeUndefined();
    openMoreMenu();
    expect(councilButton()).toBeUndefined();
  });

  it("shows the process's member count", async () => {
    seedCouncil({ enabled: true, status: AVAILABLE, bridge: true });
    render();
    await act(async () => {});
    openRefine();
    expect(councilButton()?.dataset.tip).toContain("2-model council");
    expect(backendMock.getSessionCouncilStatus).toHaveBeenCalledWith(TAB);
  });

  it("answers refine, steers the council request with the notes, and spends the draft", async () => {
    seedCouncil({ enabled: true, status: AVAILABLE, bridge: true });
    render();
    await act(async () => {});
    openRefine();
    await typeIntoTextarea(notesBox(), "keep the cache");
    await act(async () => {
      councilButton()!.click();
      await Promise.resolve();
    });
    expect(verdictFrame()?.value).toBe("refine");
    const prompt = promptFrame();
    expect(prompt?.streamingBehavior).toBe("steer");
    expect(String(prompt?.message)).toContain("omp-ui_council");
    expect(String(prompt?.message)).toContain("`local://fix-login-race-plan.md`");
    expect(String(prompt?.message)).toContain("keep the cache");
    // The revised proposal lands in the still-mounted pane (issue #113).
    await act(async () => {
      useStore.setState({ rpc: { [TAB]: tabState({ commands: [{ name: "council", description: "", source: "extension" }] }) } });
    });
    openRefine();
    expect(notesBox().value).toBe("");
  });

  it("sits beside send changes in the compact refine step", async () => {
    setCompact(true);
    seedCouncil({ enabled: true, status: AVAILABLE, bridge: true });
    render();
    await act(async () => {});
    expect(councilButton()).toBeUndefined();
    openRefine();
    expect(councilButton()).toBeDefined();
    expect(buttonByText("Send changes")).toBeDefined();
  });
});

describe("PlanReview model + orchestrate staging (issues #95, #96)", () => {
  it("shows the session's model and all three keyword switches off by default", () => {
    useStore.setState({
      rpc: {
        [TAB]: tabState({
          model: { id: "k3", name: "Kimi K3", provider: "openrouter" },
        }),
      },
    });
    render();
    openSetup();

    expect(document.body.textContent).toContain("Kimi K3");
    for (const label of [
      "ultrathink the implementation",
      "orchestrate the implementation",
      "workflowz the implementation",
    ]) {
      const keywordSwitch = document.body.querySelector<HTMLButtonElement>(
        `button[role="switch"][aria-label="${label}"]`,
      );
      expect(keywordSwitch).not.toBeNull();
      expect(keywordSwitch!.getAttribute("aria-checked")).toBe("false");
    }
  });

  it("toggling orchestrate prepends the keyword to the implementation prompt", async () => {
    render();
    openSetup();
    const orchestrateSwitch = document.body.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="orchestrate the implementation"]',
    )!;
    await act(async () => orchestrateSwitch.click());
    await act(async () => {
      executeButton().click();
      await Promise.resolve();
    });

    expect(verdictFrame()).toMatchObject({ id: "p1", value: "execute" });
    expect(promptFrame()).toBeDefined();
    expect(String(promptFrame()!.message).startsWith("orchestrate\n\n")).toBe(true);
  });

  it("toggling ultrathink and workflowz prepends both keywords in notice order", async () => {
    render();
    openSetup();
    for (const label of ["ultrathink the implementation", "workflowz the implementation"]) {
      const keywordSwitch = document.body.querySelector<HTMLButtonElement>(
        `button[role="switch"][aria-label="${label}"]`,
      )!;
      await act(async () => keywordSwitch.click());
    }
    await act(async () => {
      executeButton().click();
      await Promise.resolve();
    });

    expect(verdictFrame()).toMatchObject({ id: "p1", value: "execute" });
    expect(promptFrame()).toBeDefined();
    expect(String(promptFrame()!.message).startsWith("ultrathink\n\nworkflowz\n\n")).toBe(true);
  });

  it("holds a keyword omp's settings switched off disabled, and never dispatches it", async () => {
    useStore.setState({
      rpc: {
        [TAB]: tabState({
          capabilities: {
            version: 1,
            processKey: "p",
            sessionId: null,
            revision: 1,
            updatedAt: 0,
            ompVersion: null,
            skillCommandsEnabled: null,
            skills: { status: "unavailable", reason: "missing-api" },
            tools: { status: "unavailable", reason: "missing-api" },
            magicKeywords: {
              status: "available",
              items: [
                { id: "ultrathink", word: "ultrathink", requires: [], enabled: true },
                { id: "orchestrate", word: "orchestrate", requires: ["task"], enabled: true },
                { id: "workflow", word: "workflowz", requires: ["task", "eval"], enabled: false },
                { id: "jevify", word: "jevify", requires: ["eval"], enabled: true },
              ],
            },
            mcpResources: { status: "unavailable", reason: "missing-api" },
            toolControl: "unsupported",
            toolMutation: null,
            overrideMutation: null,
          },
        }),
      },
    });
    render();
    openSetup();
    const workflowSwitch = document.body.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="workflowz the implementation"]',
    )!;
    expect(workflowSwitch.disabled).toBe(true);
    expect(workflowSwitch.getAttribute("data-tip")).toBe(
      "Off in omp's magicKeywords settings — omp would ignore it.",
    );
    // The switch is inert: clicking cannot arm it, and execute stays clean.
    await act(async () => {
      workflowSwitch.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
    });
    await act(async () => {
      executeButton().click();
      await Promise.resolve();
    });
    const message = String(promptFrame()!.message);
    expect(message).not.toContain("workflowz\n\n");
  });

  it("arming Run as goal flows goal: true into executePlan and the summary chip", async () => {
    const realExecutePlan = useStore.getState().executePlan;
    const executePlanSpy = vi.fn();
    useStore.setState({ executePlan: executePlanSpy });
    try {
      render();
      openSetup();
      await act(async () => {
        document
          .body.querySelector<HTMLButtonElement>('button[role="switch"][aria-label="Run the implementation as a goal"]')!
          .click();
      });
      expect(document.body.textContent).toContain("goal");
      await act(async () => {
        executeButton().click();
        await Promise.resolve();
      });
      expect(executePlanSpy).toHaveBeenCalledWith(
        TAB,
        "existing",
        expect.objectContaining({ goal: true }),
      );
    } finally {
      useStore.setState({ executePlan: realExecutePlan });
    }
  });

  it("holds Run as goal disabled when omp's goal.enabled setting is off, and never dispatches it", async () => {
    // The gate is config truth, not the session roster: plan mode detaches
    // the goal tool from the roster while the setting stays on, so a roster
    // read would disable the switch on every review.
    backendMock.getScopedCapabilities.mockResolvedValue({
      ...emptyCatalog(),
      tools: {
        status: "available" as const,
        items: [{ tool: "goal", key: "goal.enabled", enabled: false, layer: "default" as const }],
      },
    });
    const realExecutePlan = useStore.getState().executePlan;
    const executePlanSpy = vi.fn();
    useStore.setState({ executePlan: executePlanSpy });
    try {
      render();
      openSetup();
      await until(() =>
        document
          .body!.querySelector<HTMLButtonElement>(
            'button[role="switch"][aria-label="Run the implementation as a goal"]',
          )!
          .disabled,
      );
      const goalSwitch = document.body.querySelector<HTMLButtonElement>(
        'button[role="switch"][aria-label="Run the implementation as a goal"]',
      )!;
      expect(goalSwitch.getAttribute("data-tip")).toBe(
        "Off in omp's goal.enabled setting — omp would refuse it.",
      );
      await act(async () => {
        goalSwitch.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        await Promise.resolve();
      });
      await act(async () => {
        executeButton().click();
        await Promise.resolve();
      });
      expect(executePlanSpy).toHaveBeenCalledWith(
        TAB,
        "existing",
        expect.objectContaining({ goal: false }),
      );
      expect(document.body.querySelector('button[aria-label="Implementation setup"]')!.textContent).not.toContain("goal");
    } finally {
      useStore.setState({ executePlan: realExecutePlan });
    }
  });

  it("holds Run as goal disabled while the session already carries a goal, and never dispatches it", async () => {
    const busyTab = {
      ...tabState(),
      goal: {
        enabled: true,
        exiting: false,
        goal: {
          id: "g1",
          objective: "something else",
          status: "active" as const,
          tokenBudget: null,
          tokensUsed: 0,
          timeUsedSeconds: 0,
          createdAt: 0,
          updatedAt: 0,
        },
      },
    };
    const realExecutePlan = useStore.getState().executePlan;
    const executePlanSpy = vi.fn();
    useStore.setState({ rpc: { [TAB]: busyTab }, executePlan: executePlanSpy });
    try {
      render();
      openSetup();
      const goalSwitch = document.body.querySelector<HTMLButtonElement>(
        'button[role="switch"][aria-label="Run the implementation as a goal"]',
      )!;
      expect(goalSwitch.disabled).toBe(true);
      expect(goalSwitch.getAttribute("data-tip")).toBe(
        "This session already has a goal — drop it before running one.",
      );
      await act(async () => {
        goalSwitch.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        await Promise.resolve();
      });
      await act(async () => {
        executeButton().click();
        await Promise.resolve();
      });
      expect(executePlanSpy).toHaveBeenCalledWith(
        TAB,
        "existing",
        expect.objectContaining({ goal: false }),
      );
    } finally {
      useStore.setState({ executePlan: realExecutePlan });
    }
  });

  it("a staged model pick flows to the set_model frame at execute", async () => {
    const MODEL_A = { id: "a", name: "Model A", provider: "p" };
    const MODEL_B = { id: "b", name: "Model B", provider: "p" };
    useStore.setState({
      rpc: { [TAB]: tabState({ model: MODEL_A, availableModels: [MODEL_A, MODEL_B] }) },
    });
    render();
    openSetup();

    await act(async () => buttonByText("Model A").click());
    // The palette is the only overlay root; the review itself is docked.
    const overlays = document.body.querySelectorAll<HTMLElement>("[data-overlay-root]");
    const palette = overlays[overlays.length - 1]!;
    // The palette opens on its (empty) favorites tab — the models list under
    // their provider tab.
    await act(async () => palette.querySelector<HTMLButtonElement>('button[title="p"]')!.click());
    await act(async () => buttonContainingText("Model B", palette).click());
    await act(async () => {
      executeButton().click();
      await Promise.resolve();
    });

    // setModel awaits a response that never arrives here, so the chain stalls
    // before the prompt — the set_model frame is the observable effect.
    const setModelFrame = backendMock.rpcSend.mock.calls
      .map((c) => c[1] as Record<string, unknown>)
      .find((frame) => frame.type === "set_model");
    expect(setModelFrame).toMatchObject({ type: "set_model", provider: "p", modelId: "b" });
  });

  it("stages the configured advisor from the favorites-default palette", async () => {
    const ADVISOR = { id: "advisor-a", name: "Advisor A", provider: "p" };
    const DEFAULT = { id: "default", name: "Default Advisor", provider: "q" };
    const persisted = stateWithSessions({ [TAB]: "Planning session" });
    useStore.setState({
      state: {
        ...persisted,
        projects: persisted.projects.map((group) => ({
          ...group,
          sessions: group.sessions.map((session) =>
            session.tabId === TAB
              ? { ...session, advisor: true, advisorModel: "p/advisor-a" }
              : session,
          ),
        })),
      },
      advisorDefaults: { "/p": { enabled: true, model: "q/default" } },
      rpc: { [TAB]: tabState({ availableModels: [ADVISOR, DEFAULT] }) },
    });
    render();
    openSetup();

    await act(async () => buttonByText("Advisor A").click());
    const overlays = document.body.querySelectorAll<HTMLElement>("[data-overlay-root]");
    const palette = overlays[overlays.length - 1]!;
    expect(palette.querySelector<HTMLButtonElement>('button[title="Favorites"]')!.getAttribute("aria-selected")).toBe("true");
    expect(palette.querySelector<HTMLButtonElement>('button[title="p"]')!.getAttribute("aria-selected")).toBe("false");
    await act(async () => palette.querySelector<HTMLButtonElement>('button[title="p"]')!.click());
    expect(palette.textContent).toContain("picking one restarts this session and resumes it");

    await act(async () => buttonContainingText("Use omp's configured advisor", palette).click());
    expect(buttonByText("Default Advisor")).toBeDefined();
  });

  it("uses the remote review's advisor defaults and favorites when paths collide (issue #440)", async () => {
    const INSTANCE = "inst-remote";
    const LOCAL_MAIN = { id: "local-main", name: "Local Main Favorite", provider: "p" };
    const LOCAL_ADVISOR = {
      id: "local-advisor",
      name: "Local Advisor Favorite",
      provider: "p",
    };
    const REMOTE_MAIN = { id: "remote-main", name: "Remote Main Favorite", provider: "p" };
    const REMOTE_ADVISOR = {
      id: "remote-advisor",
      name: "Remote Advisor Favorite",
      provider: "p",
    };
    const localDefaults = { enabled: true, model: "p/local-default" };
    const remoteDefaults = { enabled: true, model: "p/remote-default" };
    const local = stateWithSessions({ "local-tab": "Local planning session" });
    const remoteProject = {
      ...local.projects[0]!,
      sessions: [
        {
          ...sessionRecord(TAB, "Remote planning session"),
          worktree: null,
          model: "p/remote-main",
          advisor: true,
          advisorModel: "p/remote-advisor",
        },
      ],
    };
    backendMock.remoteInstanceRequest.mockImplementation(async (_instanceId, channel) => {
      if (channel === "advisor:defaults") return remoteDefaults;
      if (channel === "branch:list") return branches;
      return null;
    });
    useStore.setState({
      tabs: [tabInfo({ tabId: TAB, projectCwd: "/p", instanceId: INSTANCE })],
      branches: { "/p": branches, [`${INSTANCE}::/p`]: branches },
      state: {
        ...local,
        modelFavorites: ["p/local-main", "p/local-advisor"],
        remoteInstances: [
          remoteInstance({
            id: INSTANCE,
            projects: [remoteProject],
            modelFavorites: ["p/remote-main", "p/remote-advisor"],
          }),
        ],
      },
      advisorDefaults: { "/p": localDefaults },
      rpc: {
        [TAB]: tabState({
          model: REMOTE_MAIN,
          availableModels: [LOCAL_MAIN, LOCAL_ADVISOR, REMOTE_MAIN, REMOTE_ADVISOR],
        }),
      },
    });

    render();
    await act(async () => {});
    openSetup();

    expect(backendMock.remoteInstanceRequest).toHaveBeenCalledWith(
      INSTANCE,
      "advisor:defaults",
      ["/p"],
    );
    expect(useStore.getState().advisorDefaults).toMatchObject({
      "/p": localDefaults,
      [`${INSTANCE}::/p`]: remoteDefaults,
    });

    await act(async () => buttonByText("Remote Main Favorite").click());
    const mainOverlays = document.body.querySelectorAll<HTMLElement>("[data-overlay-root]");
    const mainPalette = mainOverlays[mainOverlays.length - 1]!;
    expect(
      mainPalette
        .querySelector<HTMLButtonElement>('button[title="Favorites"]')!
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(mainPalette.textContent).toContain("Remote Main Favorite");
    expect(mainPalette.textContent).toContain("Remote Advisor Favorite");
    expect(mainPalette.textContent).not.toContain("Local Main Favorite");
    expect(mainPalette.textContent).not.toContain("Local Advisor Favorite");

    await act(async () => buttonContainingText("Remote Main Favorite", mainPalette).click());
    await act(async () => buttonByText("Remote Advisor Favorite").click());
    const advisorOverlays = document.body.querySelectorAll<HTMLElement>("[data-overlay-root]");
    const advisorPalette = advisorOverlays[advisorOverlays.length - 1]!;
    expect(
      advisorPalette
        .querySelector<HTMLButtonElement>('button[title="Favorites"]')!
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(advisorPalette.textContent).toContain("Remote Main Favorite");
    expect(advisorPalette.textContent).toContain("Remote Advisor Favorite");
    expect(advisorPalette.textContent).not.toContain("Local Main Favorite");
    expect(advisorPalette.textContent).not.toContain("Local Advisor Favorite");
  });
});

describe("PlanReview plan rendering (issue #109)", () => {
  const planFrame = (): HTMLIFrameElement | null =>
    document.body.querySelector<HTMLIFrameElement>('iframe[title="Proposed plan"]');
  it("renders the html rendition in an empty-sandbox iframe, markdown suppressed", async () => {
    useStore.setState({
      rpc: {
        [TAB]: tabState(
          {
            planText: "# Fix\n\nmarkdown-only-body",
            planHtml: "<h1>Fix</h1><p>html-body</p>",
          },
          true,
        ),
      },
    });
    render();

    // The document area names the wait instead of painting an empty frame
    // first (issue #652): the iframe is there when preparation reports a doc.
    await until(() => planFrame() !== null);
    const frame = planFrame()!;
    // The review frame's one token is allow-same-origin, so the dock can read
    // a selection for Comment… (ADR-0077). Without allow-scripts the document
    // still runs nothing, submits no form, opens no popup, never navigates.
    expect(frame.getAttribute("sandbox")).toBe("allow-same-origin");
    // Diagram substitution + guardrail injection resolve asynchronously.
    expect(frame.getAttribute("srcdoc")).toContain("<h1>Fix</h1><p>html-body</p>");
    // The document also carries its own restrictive policy, so the sandbox is
    // not the only thing keeping it inert.
    expect(frame.getAttribute("srcdoc")).toContain(
      '<meta http-equiv="Content-Security-Policy"',
    );
    expect(document.body.textContent).not.toContain("markdown-only-body");
    // Only the plan area changes — refine and defer still answer the gate.
    expect(refineBarButton()).toBeDefined();
    expect(executeButton()).toBeDefined();
    openMoreMenu();
    expect(buttonByText("Not now")).toBeDefined();
    openSetup();
    expect(document.body.querySelector('[aria-label="Implementation setup"]')).not.toBeNull();
  });

  it("renders the markdown plan when there is no html rendition", () => {
    useStore.setState({
      rpc: { [TAB]: tabState({ planText: "# Fix\n\nmarkdown-only-body", planHtml: null }) },
    });
    render();

    expect(planFrame()).toBeNull();
    expect(document.body.textContent).toContain("markdown-only-body");
    expect(executeButton()).toBeDefined();
  });

  it.each([
    { requested: "html", absolute: "md" },
    { requested: "md", absolute: "html" },
  ])("renders the requested $requested artifact when its absolute path ends in $absolute", async ({ requested, absolute }) => {
    const html = requested === "html";
    const source = html
      ? "<h1>Requested HTML document</h1><p>authored implementation</p>"
      : "# Requested Markdown document\n\nauthored implementation";
    const tab = tabState({ planText: source, planHtml: html ? source : null }, html);
    tab.planReview = {
      ...tab.planReview!,
      request: {
        ...tab.planReview!.request,
        planAbsPath: `/x/fix-login-race-plan.${absolute}`,
      },
    };
    useStore.setState({ rpc: { [TAB]: tab } });
    render();

    if (html) {
      await until(() => planFrame() !== null);
      const document = new DOMParser().parseFromString(planFrame()!.srcdoc, "text/html");
      expect(document.querySelector("h1")?.textContent).toBe("Requested HTML document");
      expect(document.body.textContent).toContain("authored implementation");
      expect(planFrame()!.getAttribute("sandbox")).toBe("allow-same-origin");
    } else {
      expect(planFrame()).toBeNull();
      expect(document.body.textContent).toContain("Requested Markdown document");
      expect(document.body.textContent).toContain("authored implementation");
      expect(executeButton().disabled).toBe(false);
    }
  });

  it("keeps the unreadable-plan warning when neither rendition loaded", () => {
    useStore.setState({
      rpc: { [TAB]: tabState({ planText: null, planHtml: null }) },
    });
    render();

    expect(planFrame()).toBeNull();
    expect(document.body.textContent).toContain("The plan file could not be read");
  });

  it("names the diagnostics and the raw source instead of the iframe when preparation fails", async () => {
    const diagnostics: PlanDiagnostic[] = [
      {
        code: "LAYOUT_EMPTY",
        stage: "layout",
        repair: "source",
        severity: "error",
        message: "the document laid out no visible content",
        detail: "0 painted elements at 800px",
        location: { startOffset: 13, endOffset: 35, line: 2, column: 7 },
      },
    ];
    planPrepared.state = { status: "failed", sourceKey: SOURCE_KEY, doc: null, diagnostics };
    useStore.setState({
      rpc: {
        [TAB]: tabState(
          {
            planText: "<html><body></body></html>",
            planHtml: "<html><body></body></html>",
          },
          true,
        ),
      },
    });
    render();
    await act(async () => {});

    expect(planFrame()).toBeNull();
    expect(document.body.textContent).toContain("could not be displayed as a document");
    // Named from the stable code through the localized catalog, with its
    // source location and the engine's own detail.
    expect(document.body.textContent).toContain("The document laid out no visible content");
    expect(document.body.textContent).toContain("2:7");
    expect(document.body.textContent).toContain("0 painted elements at 800px");
    // The raw plan source is shown as escaped text, and the wording sends
    // nobody off to have the agent rewrite anything.
    expect(document.body.querySelector("pre[data-selectable]")!.textContent).toContain(
      "<html><body></body></html>",
    );
    expect(document.body.textContent).not.toContain("rewrite");
    // The fallback keeps the review real: refine and defer still answer the
    // gate, while execute — which would act on a document that does not exist —
    // stays disabled.
    expect(refineBarButton().disabled).toBe(false);
    expect(executeButton().disabled).toBe(true);
  });
  it("says the plan is being prepared instead of painting an empty iframe while it waits", async () => {
    // The blank white pane of issue #652: `pending` bound srcDoc="" and
    // Chromium painted an empty about:srcdoc the theme never reached.
    planPrepared.state = { status: "pending", sourceKey: SOURCE_KEY };
    useStore.setState({
      rpc: {
        [TAB]: tabState({ planText: "<h1>Fix</h1>", planHtml: "<h1>Fix</h1>" }, true),
      },
    });
    render();
    await act(async () => {});

    expect(planFrame()).toBeNull();
    expect(document.body.querySelector("iframe")).toBeNull();
    expect(document.body.textContent).toContain("Preparing the plan");
    // Waiting is not a verdict: no diagnostic is claimed about the source,
    // and execute still waits for a ready preparation.
    expect(document.body.querySelector("pre[data-selectable]")).toBeNull();
    expect(document.body.textContent).not.toContain("could not be displayed");
    expect(executeButton().disabled).toBe(true);
    expect(refineBarButton().disabled).toBe(false);
  });
  it("shows the prepared document under an incomplete-verification note when the probe cannot conclude", async () => {
    // The false-failure state from issue #415: a valid prepared document in
    // the iframe while the local probe timed out. The note must say the
    // CHECK did not finish — never that display failed.
    const diagnostics: PlanDiagnostic[] = [
      {
        code: "VERIFIER_TIMEOUT",
        stage: "layout",
        repair: "application",
        severity: "warning",
        message: "verification timed out",
        detail: "no measurement after document load within 4000 ms",
      },
    ];
    planPrepared.state = { status: "unavailable", sourceKey: SOURCE_KEY, doc: "<h1>Fix</h1>", diagnostics };
    useStore.setState({
      rpc: {
        [TAB]: tabState({ planText: "<h1>Fix</h1>", planHtml: "<h1>Fix</h1>" }, true),
      },
    });
    render();
    await act(async () => {});

    const frame = planFrame();
    expect(frame).not.toBeNull();
    expect(frame!.getAttribute("srcdoc")).toContain("<h1>Fix</h1>");
    expect(document.body.textContent).toContain("could not finish checking its layout");
    expect(document.body.textContent).not.toContain("could not be displayed as a document");
    // The escaped-source fallback is NOT this state: no raw source block.
    expect(document.body.querySelector("pre[data-selectable]")).toBeNull();
    // Execute still requires a ready preparation; refine stays live.
    expect(executeButton().disabled).toBe(true);
    expect(refineBarButton().disabled).toBe(false);
  });
});
describe("PlanReview mermaid diagrams (issue #285)", () => {
  const planFrame = (): HTMLIFrameElement | null =>
    document.body.querySelector<HTMLIFrameElement>('iframe[title="Proposed plan"]');

  it("renders a mermaid block to contained SVG inside the guardrailed document", async () => {
    const source = '<h1>Fix</h1><pre class="mermaid">flowchart TD; A--&gt;B</pre><p>after the diagram</p>';
    useStore.setState({
      rpc: { [TAB]: tabState({ planText: source, planHtml: source }, true) },
    });
    render();

    await until(() => planFrame() !== null);
    const frame = planFrame()!;
    const document = new DOMParser().parseFromString(frame.srcdoc, "text/html");
    expect(document.querySelectorAll("svg[data-diagram]")).toHaveLength(1);
    expect(document.querySelector("pre.mermaid")).toBeNull();
    expect(document.querySelector("p")?.textContent).toBe("after the diagram");
    expect(frame.getAttribute("sandbox")).toBe("allow-same-origin");
  });
});

describe("PlanReview code highlighting (issue #319)", () => {
  const planFrame = (): HTMLIFrameElement | null =>
    document.body.querySelector<HTMLIFrameElement>('iframe[title="Proposed plan"]');

  it("tokenizes a language-classed block without changing either block's authored text", async () => {
    const source = '<h1>Fix</h1><pre><code class="language-python">def f():\n    return 1</code></pre><p>plain block:</p><pre><code>no class stays plain</code></pre>';
    useStore.setState({
      rpc: { [TAB]: tabState({ planText: source, planHtml: source }, true) },
    });
    render();

    await until(() => planFrame() !== null);
    const frame = planFrame()!;
    const document = new DOMParser().parseFromString(frame.srcdoc, "text/html");
    const blocks = document.querySelectorAll("pre code");
    expect(blocks).toHaveLength(2);
    expect(blocks[0]!.textContent).toBe("def f():\n    return 1");
    expect(blocks[0]!.querySelectorAll("span").length).toBeGreaterThan(0);
    expect(blocks[1]!.textContent).toBe("no class stays plain");
    expect(blocks[1]!.querySelector("span")).toBeNull();
    expect(frame.getAttribute("sandbox")).toBe("allow-same-origin");
  });
});

describe("PlanReview compact flow (issue #216)", () => {
  const step = (): HTMLElement => document.body.querySelector<HTMLElement>("[data-plan-review-step]")!;
  const planFrame = (): HTMLIFrameElement | null =>
    document.body.querySelector<HTMLIFrameElement>('iframe[title="Proposed plan"]');

  beforeEach(() => {
    setCompact(true);
    // The compact surface reviews the HTML document, so the gate carries the
    // identity main validated and the preparation the guard reads is ready.
    planPrepared.state = {
      status: "ready",
      doc: "<h1>Fix</h1><p>long plan</p>",
      diagnostics: [],
      identity: SOURCE_HASH,
      sourceKey: SOURCE_KEY,
    };
    useStore.setState({
      rpc: { [TAB]: tabState({ planHtml: "<h1>Fix</h1><p>long plan</p>" }, true) },
    });
  });

  it("starts with only the plan surface mounted", () => {
    render();
    expect(step().dataset.planReviewStep).toBe("review");
    expect(planFrame()).not.toBeNull();
    expect(document.body.querySelector("textarea")).toBeNull();
    expect(document.body.querySelector('div[aria-label="Implementation setup"]')).toBeNull();
  });

  it("preserves refinement notes across back navigation and sends only on submit", async () => {
    render();
    openRefine();
    expect(step().dataset.planReviewStep).toBe("refine");
    expect(planFrame()).toBeNull();
    await typeIntoTextarea(notesBox(), "keep the retry bounded");
    await act(async () => buttonByText("Back to plan").click());
    openRefine();
    expect(notesBox().value).toBe("keep the retry bounded");
    expect(verdictFrame()).toBeUndefined();

    await act(async () => buttonByText("Send changes").click());
    // An HTML refine verdict travels through main's acknowledged answer —
    // never as a direct reply to the blocked select.
    expect(backendMock.answerPlanReview).toHaveBeenCalledWith(
      TAB,
      "p1",
      "refine",
      SOURCE_HASH,
    );
    expect(verdictFrame()).toBeUndefined();
    expect(promptFrame()?.message).toBe("Revise the plan to incorporate these requested changes:\n\nkeep the retry bounded");
  });

  it("opens setup without a verdict and executes with staged branch state", async () => {
    render();
    openSetup();
    expect(step().dataset.planReviewStep).toBe("setup");
    expect(document.body.querySelector('div[aria-label="Implementation setup"]')).not.toBeNull();
    expect(document.body.querySelector('[aria-label="Proposed plan"]')).toBeNull();
    expect(verdictFrame()).toBeUndefined();
    await act(async () => branchOption("New branch").click());
    await typeInto(newNameInput(), "feat/mobile-review");
    await act(async () => executeButton().click());
    expect(backendMock.checkoutBranch).toHaveBeenCalledWith("/p", "feat/mobile-review", { create: true });
    expect(backendMock.answerPlanReview).toHaveBeenCalledWith(
      TAB,
      "p1",
      "execute",
      SOURCE_HASH,
    );
    expect(verdictFrame()).toBeUndefined();
  });

  it.each(["close", "not now"])("defers from compact review via %s without a verdict", async (route) => {
    render();
    if (route === "close") {
      await act(async () => {
        document.body.querySelector<HTMLButtonElement>('button[aria-label="Leave plan pending"]')!.click();
      });
    } else {
      openMoreMenu();
      await act(async () => {
        buttonByText("Not now").click();
      });
    }
    expect(verdictFrame()).toBeUndefined();
    expect(useStore.getState().rpc[TAB]!.planDeferred).toBe(true);
  });

  it("keeps the compact review pending when Escape is pressed", async () => {
    render();
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(verdictFrame()).toBeUndefined();
    expect(useStore.getState().rpc[TAB]!.planDeferred).toBe(false);
    expect(host!.querySelector("h2#plan-review-title")).not.toBeNull();
  });

  it("returns to review for a revised proposal and after defer while retaining its draft", async () => {
    render();
    openRefine();
    await typeIntoTextarea(notesBox(), "unsent draft");
    await act(async () => buttonByText("Back to plan").click());
    openRefine();
    await act(async () => document.body.querySelector<HTMLButtonElement>('button[aria-label="Leave plan pending"]')!.click());
    await act(async () => useStore.getState().showPlanReview(TAB));
    expect(step().dataset.planReviewStep).toBe("review");
    openRefine();
    expect(notesBox().value).toBe("unsent draft");

    await act(async () => {
      useStore.setState({ rpc: { [TAB]: tabState({ planReview: { request: { title: "Revised", planFilePath: "local://revised-plan.html", planAbsPath: "/x/revised-plan.html" }, frame: { id: "p2" } }, planHtml: "<h1>Revised</h1>" }, true) } });
    });
    expect(step().dataset.planReviewStep).toBe("review");
  });

  it("keeps the full-canvas reader and collapsed floating capsule on desktop", () => {
    setCompact(false);
    render();
    expect(document.body.querySelector("[data-plan-review-step]")).toBeNull();
    expect(planFrame()).not.toBeNull();
    expect(document.body.querySelector("textarea")).toBeNull();
    expect(document.body.querySelector('div[aria-label="Implementation setup"]')).toBeNull();
    expect(document.body.querySelector('button[aria-label="Implementation setup"]')).not.toBeNull();
    expect(refineBarButton()).toBeDefined();
    expect(executeButton()).toBeDefined();
  });
  it("keeps compact setup visible for busy-session confirmation", async () => {
    useStore.setState({
      tabs: [tabInfo({ tabId: TAB, projectCwd: "/p" }), tabInfo({ tabId: "tab-2", projectCwd: "/p" })],
      rpc: { [TAB]: tabState({ planHtml: "<h1>Fix</h1>" }, true), "tab-2": tabState({ planReview: null, planText: null, status: "running" }) },
      state: stateWithSessions({ [TAB]: "Planning session", "tab-2": "Busy work" }),
    });
    render();
    openSetup();
    await act(async () => branchOption("Existing branch").click());
    await act(async () => buttonByText("feature/y").click());
    await act(async () => executeButton().click());
    expect(step().dataset.planReviewStep).toBe("setup");
    expect(document.body.textContent).toContain("is mid-turn");
    expect(verdictFrame()).toBeUndefined();
    expect(backendMock.answerPlanReview).not.toHaveBeenCalled();
  });

  it("keeps compact setup visible when checkout fails", async () => {
    backendMock.checkoutBranch.mockRejectedValueOnce(new Error("checkout rejected"));
    render();
    openSetup();
    await act(async () => branchOption("New branch").click());
    await typeInto(newNameInput(), "feat/rejected");
    await act(async () => executeButton().click());
    expect(step().dataset.planReviewStep).toBe("setup");
    expect(document.body.textContent).toContain("checkout rejected");
    expect(verdictFrame()).toBeUndefined();
    expect(backendMock.answerPlanReview).not.toHaveBeenCalled();
  });
});


describe("PlanReview html readiness gate (issue #312 follow-up)", () => {
  /** The same gate on the html artifact, reviewing a document surface. */
  const htmlGate = (): void => {
    useStore.setState({
      rpc: { [TAB]: tabState({ planText: "<h1>Fix</h1>", planHtml: "<h1>Fix</h1>" }, true) },
    });
  };

  const notReady: Array<{ label: string; state: PreparedPlanState }> = [
    { label: "a preparation that failed", state: { status: "failed", sourceKey: SOURCE_KEY, doc: null, diagnostics: [] } },
    {
      label: "a preparation that could not conclude",
      state: { status: "unavailable", sourceKey: SOURCE_KEY, doc: "<h1>Fix</h1>", diagnostics: [] },
    },
    {
      label: "a ready preparation of another source identity",
      state: {
        status: "ready",
        doc: "<h1>Fix</h1>",
        diagnostics: [],
        identity: "0".repeat(64),
        sourceKey: SOURCE_KEY,
      },
    },
    {
      label: "a ready preparation of an older read with the same hash",
      state: {
        status: "ready", doc: "<h1>Old</h1>", diagnostics: [],
        identity: SOURCE_HASH, sourceKey: "review:p1:read:0",
      },
    },
  ];

  it.each(notReady)("keeps execute disabled for $label while refine stays live", async ({ state }) => {
    planPrepared.state = state;
    htmlGate();
    render();
    await act(async () => {});

    expect(executeButton().disabled).toBe(true);
    expect(refineBarButton().disabled).toBe(false);
    // A click that cannot land must not answer the gate either way.
    await act(async () => executeButton().click());
    expect(backendMock.answerPlanReview).not.toHaveBeenCalled();
    expect(verdictFrame()).toBeUndefined();
  });

  it("never stamps an old preparation with the newly loaded source key", async () => {
    planPrepared.state = {
      status: "ready", doc: "<h1>Old</h1>", diagnostics: [],
      identity: SOURCE_HASH, sourceKey: "review:p1:read:0",
    };
    htmlGate();
    render();
    await act(async () => {});
    expect(useStore.getState().rpc[TAB]!.planReadiness).toBeNull();
    expect(executeButton().disabled).toBe(true);

    planPrepared.state = {
      status: "ready", doc: "<h1>Current</h1>", diagnostics: [],
      identity: SOURCE_HASH, sourceKey: SOURCE_KEY,
    };
    act(() => root!.render(<PlanReview tabId={TAB} />));
    expect(useStore.getState().rpc[TAB]!.planReadiness).toMatchObject({
      status: "ready", sourceKey: SOURCE_KEY, identity: SOURCE_HASH,
    });
    expect(executeButton().disabled).toBe(false);
  });

  it("executes through main's acknowledged answer once the document is ready", async () => {
    planPrepared.state = {
      status: "ready",
      doc: "<h1>Fix</h1>",
      diagnostics: [],
      identity: SOURCE_HASH,
      sourceKey: SOURCE_KEY,
    };
    htmlGate();
    render();
    await act(async () => {});

    expect(executeButton().disabled).toBe(false);
    await act(async () => executeButton().click());
    // Settling takes the acknowledge round-trip, then the accepted answer's
    // own microtasks; the pane closes only once main has accepted.
    await act(async () => {});
    await act(async () => {});
    expect(useStore.getState().rpc[TAB]!.planReview).toBeNull();

    expect(backendMock.answerPlanReview).toHaveBeenCalledWith(
      TAB,
      "p1",
      "execute",
      SOURCE_HASH,
    );
    // The select reply is main's to send once it has accepted; this client
    // never answers the blocked frame itself.
    expect(verdictFrame()).toBeUndefined();
  });
});

describe("PlanReview hydrated gate (issue #215)", () => {
  it("answers with the frame id the reconciler hydrated, not a stale one", async () => {
    // Seed the tab exactly as reconcilePlanGates does: a minimal
    // reconstructed frame carrying the record's proposal id, plus the
    // loaded document.
    useStore.setState({
      rpc: {
        [TAB]: tabState({
          planReview: {
            request: {
              title: "Fix the login race",
              planFilePath: "local://fix-login-race-plan.md",
              planAbsPath: "/x/fix-login-race-plan.md",
            },
            frame: { id: "p9" },
          },
        }),
      },
    });
    render();
    // The modal opened for the hydrated review...
    expect(document.body.textContent).toContain("Fix the login race");

    await act(async () => executeButton().click());
    // ...and its execute verdict echoes the hydrated frame id, so the
    // main process recognizes it as the answer to the pending gate.
    expect(verdictFrame()).toMatchObject({ id: "p9", value: "execute" });
  });
});

describe("PlanReview dev/test advisor override (issue #372)", () => {
  const PIN = "p/advisor-a";
  const GATE = "gate/advisor-x:low";

  /** The standard seed with a saved advisor pin that conflicts with the gate. */
  function seedGated(gate: string | null = GATE, advisor = true): void {
    seed();
    useStore.setState((s) => ({
      state: {
        ...s.state!,
        projects: s.state!.projects.map((g) => ({
          ...g,
          sessions: g.sessions.map((session) =>
            session.tabId === TAB ? { ...session, advisor, advisorModel: PIN } : session,
          ),
        })),
        spawnGate: { model: null, advisorModel: gate },
      },
    }));
  }

  const executeAnyButton = (): HTMLButtonElement => {
    const found = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
      (candidate) => candidate.textContent?.startsWith("Execute in"),
    );
    expect(found).toBeDefined();
    return found!;
  };

  it("shows the gate instead of the conflicting saved pin, read-only", async () => {
    seedGated();
    render();
    openSetup();
    await until(() => document.body.textContent?.includes("Advisor model") === true);

    const text = document.body.textContent ?? "";
    expect(text).toContain("This app instance overrides the advisor model with");
    expect(text).toContain(GATE);
    expect(text).toContain("dev/test");
    // Staging stays the record's choice — the display row carries the gate.
    const advisorRow = document.body.querySelector<HTMLButtonElement>(
      'button[aria-label="Advisor model"]',
    )!;
    expect(advisorRow).not.toBeNull();
    expect(advisorRow.getAttribute("data-tip")?.startsWith("Dev/test advisor override")).toBe(true);
    expect(advisorRow.disabled).toBe(true);
    await act(async () => {
      advisorRow.click();
    });
    // The advisor palette never opens from a gated row.
    expect(
      document.body.querySelector<HTMLButtonElement>(
        'button[title*="Use omp\'s configured advisor"]',
      ),
    ).toBeNull();
  });

  it("worded as pending when the advisor is off", async () => {
    seedGated(GATE, false);
    render();
    openSetup();
    await until(() => document.body.textContent?.includes("Advisor") === true);
    expect(document.body.textContent ?? "").toContain("When the advisor is enabled");
    expect(document.body.textContent ?? "").toContain(GATE);
  });

  it("a same-session execute never routes the gate through the advisor setter", async () => {
    seedGated();
    render();
    await act(async () => executeAnyButton().click());
    expect(verdictFrame()).toMatchObject({ id: "p1", value: "execute" });
    // The staged tuple equals the record's, so nothing relaunches the
    // advisor — and no call could carry the gate's selector anyway.
    expect(backendMock.setSessionAdvisor).not.toHaveBeenCalled();
    const rec = useStore
      .getState()
      .state!.projects[0]!.sessions.find((session) => session.tabId === TAB)!;
    expect(rec.advisorModel).toBe(PIN);
  });

  it("a fresh dispatch spawns with the saved selector, not the displayed gate", async () => {
    seedGated();
    render();
    openSetup();
    await act(async () => {
      const row = [...document.body.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")].find(
        (candidate) => candidate.textContent?.startsWith("Fresh session"),
      )!;
      row.click();
    });
    await act(async () => executeAnyButton().click());
    expect(verdictFrame()).toMatchObject({ id: "p1", value: "execute" });
    // The zero-arg stub's typing hides the real request payload; retype it
    // once here — spawnSession's contract is SpawnRequest.
    const calls = backendMock.spawnSession.mock.calls as unknown as Array<
      [{ advisor: boolean; advisorModel: string | null }]
    >;
    const request = calls.at(-1)![0];
    expect(request.advisor).toBe(true);
    expect(request.advisorModel).toBe(PIN);
    expect(request.advisorModel).not.toBe(GATE);
  });

  it("compacted and worktree contexts submit the staged tuple too", async () => {
    const real = useStore.getState().executePlan;
    const spy = vi.fn();
    useStore.setState({ executePlan: spy });
    try {
      seedGated();
      render();
      openSetup();
      await act(async () => {
        const row = [...document.body.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")].find(
          (candidate) => candidate.textContent?.startsWith("This session, compacted"),
        )!;
        row.click();
      });
      await act(async () => executeAnyButton().click());
      expect(spy).toHaveBeenCalledWith(
        TAB,
        "compacted",
        expect.objectContaining({ advisor: true, advisorModel: PIN }),
      );

      spy.mockClear();
      await act(async () => {
        const row = [...document.body.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")].find(
          (candidate) => candidate.textContent?.startsWith("Worktree session"),
        )!;
        row.click();
      });
      await act(async () => executeAnyButton().click());
      expect(spy).toHaveBeenCalledWith(
        TAB,
        "worktree",
        expect.objectContaining({ advisor: true, advisorModel: PIN }),
      );
    } finally {
      useStore.setState({ executePlan: real });
    }
  });

  it("ungated rows keep the ordinary palette path", async () => {
    seedGated(null);
    useStore.setState({
      // Pin plus a configured advisor default plus a catalog holding both —
      // the same seed the ordinary staging test uses; the presence of the
      // entry also short-circuits the mount defaults fetch.
      advisorDefaults: { "/p": { enabled: true, model: "q/default" } },
      rpc: {
        [TAB]: tabState({
          availableModels: [
            { id: "advisor-a", name: "Advisor A", provider: "p" },
            { id: "default", name: "Default Advisor", provider: "q" },
          ],
        }),
      },
    });
    render();
    openSetup();
    await until(() => document.body.textContent?.includes("Advisor model") === true);
    const text = document.body.textContent ?? "";
    expect(text).not.toContain("dev/test");
    expect(text).not.toContain("This app instance overrides");
    // The saved pin is what the row shows, and it opens the picker.
    expect(text).toContain("Advisor A");
    const advisorRow = document.body.querySelector<HTMLButtonElement>(
      'button[aria-label="Advisor model"]',
    );
    expect(advisorRow).not.toBeNull();
    expect(advisorRow!.getAttribute("data-tip")).toBe(PIN);
    expect(advisorRow!.disabled).toBe(false);
    await act(async () => {
      advisorRow!.click();
    });
    const overlays = document.body.querySelectorAll<HTMLElement>("[data-overlay-root]");
    const palette = overlays[overlays.length - 1]!;
    expect(palette).toBeDefined();
    await act(async () => {
      palette.querySelector<HTMLButtonElement>('button[title="p"]')!.click();
    });
    expect(palette.textContent).toContain("Use omp's configured advisor");
  });
});

describe("PlanReview auto thinking staging", () => {
  const levelButton = (): HTMLButtonElement =>
    document.body.querySelector<HTMLButtonElement>(
      'button[aria-label="Implementation thinking level"]',
    )!;
  const ladderRows = (trigger: HTMLButtonElement): HTMLButtonElement[] => {
    const menu = trigger.closest("span.relative")!.querySelector<HTMLElement>('[role="menu"]');
    return menu ? [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')] : [];
  };
  const rowLabel = (row: HTMLButtonElement): string =>
    (row.lastElementChild?.textContent ?? row.textContent ?? "").trim();
  const seedModel = (sessionPatch: Record<string, unknown> = {}): void => {
    seed();
    useStore.setState((s) => ({
      rpc: {
        [TAB]: {
          ...s.rpc[TAB]!,
          model: {
            id: "m1",
            name: "Model M1",
            provider: "p",
            thinking: { efforts: ["low", "medium", "xhigh"] },
          },
          session: { ...s.rpc[TAB]!.session, ...sessionPatch },
        },
      },
    }));
  };

  it("seeds the staged level from the selector, not the resolved value", () => {
    seedModel({ thinkingLevel: "medium", thinkingConfigured: "auto" });
    render();
    openSetup();
    expect(levelButton().textContent).toBe("auto");
  });

  it("offers auto above the ladder and stages it on click", () => {
    seedModel();
    render();
    openSetup();
    expect(levelButton().getAttribute("data-tip")).toBe(
      "The session's thinking level for the implementation",
    );
    act(() => levelButton().click());
    expect(ladderRows(levelButton()).map(rowLabel)).toEqual([
      "auto",
      "low",
      "medium",
      "xhigh",
    ]);
    act(() => ladderRows(levelButton())[0]!.click());
    expect(levelButton().textContent).toBe("auto");
  });

  it("keeps the advisor menu free of an auto row — the advisor binds one selector at start", () => {
    seedModel();
    act(() =>
      useStore.setState((s) => ({
        state: {
          ...s.state!,
          projects: s.state!.projects.map((group) => ({
            ...group,
            sessions: group.sessions.map((session) =>
              session.tabId === TAB
                ? { ...session, advisor: true, advisorModel: "p/adv" }
                : session,
            ),
          })),
        },
        rpc: {
          [TAB]: {
            ...s.rpc[TAB]!,
            availableModels: [
              { id: "adv", name: "Adv", provider: "p", thinking: { efforts: ["low", "high"] } },
            ],
          },
        },
      })),
    );
    render();
    openSetup();
    const advisorLevel = document.body.querySelector<HTMLButtonElement>(
      'button[aria-label="Advisor thinking level"]',
    );
    expect(advisorLevel).not.toBeNull();
    expect(advisorLevel!.getAttribute("data-tip")).toBe(
      "The advisor's thinking level for the implementation",
    );
    act(() => advisorLevel!.click());
    const labels = ladderRows(advisorLevel!).map(rowLabel);
    expect(labels).toEqual(["Default", "low", "high"]);
    expect(labels).not.toContain("auto");
  });
});

describe("PlanReview live voice tray", () => {
  const actions = {
    explainPlanVoice: useStore.getState().explainPlanVoice,
    startLiveVoice: useStore.getState().startLiveVoice,
    stopLiveVoice: useStore.getState().stopLiveVoice,
    setLiveTalking: useStore.getState().setLiveTalking,
    listLiveHistory: useStore.getState().listLiveHistory,
    loadLiveRecording: useStore.getState().loadLiveRecording,
    playLiveRecording: useStore.getState().playLiveRecording,
  };
  const explain = vi.fn(async () => {});
  const start = vi.fn(async () => {});
  const stop = vi.fn(async () => {});
  const talk = vi.fn(async () => {});
  const play = vi.fn(async () => {});
  const history = vi.fn<typeof actions.listLiveHistory>(async () => []);
  const recording = vi.fn<typeof actions.loadLiveRecording>(async () => ({ status: "ready" }));
  const capabilities = (ompVersion: string | null) => ({
    version: 1 as const, processKey: "voice-process", sessionId: null,
    revision: 1, updatedAt: 0, ompVersion, skillCommandsEnabled: null,
    skills: { status: "unavailable" as const, reason: "missing-api" as const },
    tools: { status: "unavailable" as const, reason: "missing-api" as const },
    magicKeywords: { status: "unavailable" as const, reason: "missing-api" as const },
    mcpResources: { status: "unavailable" as const, reason: "missing-api" as const },
    toolControl: "unsupported" as const, toolMutation: null, overrideMutation: null,
  });
  const live = (phase: "listening" | "muted" = "listening") => ({
    phase, levels: null, turns: [], ended: false, error: null, connectionId: "call:1",
  });
  const tray = (): HTMLElement | null =>
    document.body.querySelector('section[aria-label="Live voice"]');
  const accessibleButton = (label: string): HTMLButtonElement => {
    const button = document.body.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
    expect(button).not.toBeNull();
    return button!;
  };
  const patch = (value: Parameters<typeof rpcTabState>[0]): void => {
    act(() => useStore.setState((s) => ({ rpc: { [TAB]: { ...s.rpc[TAB]!, ...value } } })));
  };
  /** jsdom has no PointerEvent; React's pointer handlers read button/pointerId off a MouseEvent. */
  const pointer = (el: Element, type: "pointerdown" | "pointerup"): void => {
    act(() => { el.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0 })); });
  };

  beforeEach(() => {
    HTMLElement.prototype.setPointerCapture = vi.fn();
    talk.mockClear();
    history.mockReset().mockResolvedValue([]);
    recording.mockReset().mockResolvedValue({ status: "ready" });
    useStore.setState({
      rpc: { [TAB]: tabState({
        capabilities: capabilities("18.14.0"),
        planVoice: { ready: true, busy: false, error: null },
      }) },
      exited: {}, liveVoice: {}, liveReplay: null,
      explainPlanVoice: explain, startLiveVoice: start, stopLiveVoice: stop,
      setLiveTalking: talk, listLiveHistory: history, loadLiveRecording: recording,
      playLiveRecording: play,
    });
  });

  afterEach(() => useStore.setState(actions));

  it.each([null, "18.5.0"])("mounts the tray disabled when the native version is %s", (version) => {
    patch({ capabilities: capabilities(version) });
    render();
    openVoice();
    // Floor plan §6: the section stays mounted when opened and names the requirement.
    expect(tray()).not.toBeNull();
    expect(tray()!.getAttribute("title")).toContain("18.14.0");
    expect(accessibleButton("Start live voice").disabled).toBe(true);
    expect(refineBarButton().disabled).toBe(false);
  });

  it("offers an explicit microphone start and explanation without answering the human gate", async () => {
    render();
    openVoice();
    expect(tray()).not.toBeNull();
    expect(accessibleButton("Start live voice").disabled).toBe(false);
    const explanation = buttonByText("Start live voice and explain");
    expect(explanation.disabled).toBe(false);
    await act(async () => explanation.click());
    expect(explain).toHaveBeenCalledWith(TAB);
    expect(start).not.toHaveBeenCalled();
    expect(verdictFrame()).toBeUndefined();
    expect(backendMock.answerPlanReview).not.toHaveBeenCalled();
    expect(useStore.getState().rpc[TAB]!.planReview).not.toBeNull();
  });

  it("disables explanation and new starts during HTML preparation but keeps talk and stop accessible", async () => {
    planPrepared.state = { status: "pending", sourceKey: SOURCE_KEY };
    patch({
      planReview: tabState({}, true).planReview,
      planHtml: "<h1>Fix</h1>", live: live("muted"),
      planVoice: { ready: false, busy: false, error: null },
    });
    render();
    // Active live voice promotes the strip beneath the header automatically.
    expect(tray()!.querySelector('[role="status"]')).not.toBeNull();
    expect(buttonByText("Explain this plan").disabled).toBe(true);
    expect(accessibleButton("Hold to talk").disabled).toBe(false);
    expect(accessibleButton("Stop live voice").disabled).toBe(false);
    pointer(accessibleButton("Hold to talk"), "pointerdown");
    expect(talk).toHaveBeenLastCalledWith(TAB, true);
    pointer(accessibleButton("Hold to talk"), "pointerup");
    expect(talk).toHaveBeenLastCalledWith(TAB, false);
    await act(async () => accessibleButton("Stop live voice").click());
    expect(stop).toHaveBeenCalledWith(TAB);
    expect(explain).not.toHaveBeenCalled();
    patch({ live: null });
    openVoice();
    expect(accessibleButton("Start live voice").disabled).toBe(true);
  });

  it("does not offer a loading HTML source as Markdown or enable either start path", () => {
    patch({
      planReview: tabState({}, true).planReview,
      planHtml: null, planText: null, planSourceKey: null,
      planVoice: { ready: false, busy: false, error: null },
    });
    render();
    openVoice();
    expect(tray()!.querySelector('[role="status"]')).not.toBeNull();
    expect(executeButton().disabled).toBe(true);
    expect(buttonByText("Start live voice and explain").disabled).toBe(true);
    expect(document.body.querySelector('iframe[title="Proposed plan"]')).toBeNull();
    expect(document.body.querySelector('pre[data-selectable]')).toBeNull();
  });

  it("keeps explanation available with the microphone muted and while armed/parked", async () => {
    patch({ live: live("muted") });
    render();
    expect(accessibleButton("Hold to talk").getAttribute("aria-pressed")).toBe("false");
    await act(async () => buttonByText("Explain this plan").click());
    expect(explain).toHaveBeenCalledWith(TAB);
    expect(talk).not.toHaveBeenCalled();
    patch({ live: null });
    act(() => useStore.setState({ liveVoice: { [TAB]: { armed: true, parked: true, pending: false, talking: false } } }));
    expect(buttonByText("Explain this plan").disabled).toBe(false);
    expect(accessibleButton("Stop live voice").disabled).toBe(false);
  });

  it("disables only starts and explanation during a context switch", () => {
    patch({ live: live(), planVoice: { ready: true, busy: true, error: null } });
    render();
    expect(buttonByText("Explain this plan").disabled).toBe(true);
    expect(accessibleButton("Hold to talk").disabled).toBe(false);
    expect(accessibleButton("Stop live voice").disabled).toBe(false);
    patch({ live: null });
    openVoice();
    expect(accessibleButton("Start live voice").disabled).toBe(true);
  });

  it.each(["projection cannot be read", "voice is owned by another view"])("shows the current refusal: %s", (error) => {
    patch({ planVoice: { ready: false, busy: false, error } });
    render();
    // Error promotes the live voice strip beneath the header automatically.
    expect(tray()!.querySelector('[role="alert"]')?.textContent).toBe(error);
    expect(tray()!.querySelector('[role="status"]')).not.toBeNull();
    expect(buttonByText("Start live voice and explain").disabled).toBe(true);
  });

  it.each(["starting", "error"] as const)("disables explanation and voice controls for disconnected status %s", (status) => {
    patch({ status, live: live() });
    render();
    expect(buttonByText("Explain this plan").disabled).toBe(true);
    expect(accessibleButton("Hold to talk").disabled).toBe(true);
    expect(accessibleButton("Stop live voice").disabled).toBe(true);
  });

  it("respects an exited process and local dictation conflict", () => {
    render();
    openVoice();
    act(() => root!.render(<PlanReview tabId={TAB} dictationActive />));
    expect(buttonByText("Start live voice and explain").disabled).toBe(true);
    expect(accessibleButton("Start live voice").disabled).toBe(true);
    act(() => root!.render(<PlanReview tabId={TAB} />));
    expect(buttonByText("Start live voice and explain").disabled).toBe(false);
    act(() => useStore.setState({ exited: { [TAB]: 1 } }));
    expect(buttonByText("Start live voice and explain").disabled).toBe(true);
  });

  it("keeps voice available through compact review, refinement and implementation setup", async () => {
    setCompact(true);
    patch({ live: live("muted") });
    render();
    const initialTray = tray();
    expect(initialTray).not.toBeNull();
    openRefine();
    expect(tray()).toBe(initialTray);
    expect(notesBox()).not.toBeNull();
    await act(async () => buttonByText("Back to plan").click());
    openSetup();
    expect(tray()).toBe(initialTray);
    expect(document.body.querySelector('div[aria-label="Implementation setup"]')).not.toBeNull();
    expect(buttonByText("Explain this plan").disabled).toBe(false);
  });

  it("preserves prior exchanges, replay and command errors in the review strip", async () => {
    history.mockResolvedValue([{
      connectionId: "call:old", role: "assistant", turn: 1, text: "Earlier overview",
    }]);
    patch({ live: { ...live(), error: "command failed" } });
    render();
    await act(async () => {});
    expect(tray()!.textContent).toContain("Earlier overview");
    expect(tray()!.textContent).toContain("command failed");
    await act(async () => accessibleButton("Play recording").click());
    expect(play).toHaveBeenCalledWith(TAB, expect.objectContaining({ connectionId: "call:old" }));
    await act(async () => accessibleButton("Dismiss live voice message").click());
    expect(tray()!.textContent).not.toContain("command failed");
    expect(tray()!.textContent).toContain("Earlier overview");
  });
});

describe("PlanReview Run as swarm switch", () => {
  const swarmSwitch = () =>
    document.body.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="Run the implementation as a swarm"]',
    );
  const goalSwitch = () =>
    document.body.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="Run the implementation as a goal"]',
    )!;
  const keywordSwitch = (word: string) =>
    document.body.querySelector<HTMLButtonElement>(
      `button[role="switch"][aria-label="${word} the implementation"]`,
    )!;

  it("hides Run as swarm when swarmEnabled is false or on chat/routine sessions, and shows it for local and remote swarm-enabled hosts", () => {
    // Default fixture has swarmEnabled: false
    render();
    openSetup();
    expect(swarmSwitch()).toBeNull();

    // Local swarmEnabled: true shows the switch on ordinary rpc-ui sessions
    const enabledState = { ...stateWithSessions({ [TAB]: "Plan" }), swarmEnabled: true };
    useStore.setState({ state: enabledState });
    render();
    openSetup();
    expect(swarmSwitch()).not.toBeNull();

    // Hidden on routine sessions
    const routineState = {
      ...enabledState,
      projects: [
        {
          ...enabledState.projects[0]!,
          sessions: [
            {
              ...enabledState.projects[0]!.sessions[0]!,
              routine: {
                id: "r1",
                name: "Daily",
                approvalEntries: {},
                deniedBuiltins: [],
                warnCostUsd: 0,
                maxCostUsd: 0,
              },
            },
          ],
        },
      ],
    };
    useStore.setState({ state: routineState });
    render();
    openSetup();
    expect(swarmSwitch()).toBeNull();

    // Hidden on chat sessions
    const chatState = {
      ...enabledState,
      projects: [
        {
          ...enabledState.projects[0]!,
          sessions: [{ ...enabledState.projects[0]!.sessions[0]!, chat: true }],
        },
      ],
    };
    useStore.setState({ state: chatState });
    render();
    openSetup();
    expect(swarmSwitch()).toBeNull();

    // Visible on a remote instance whose swarmEnabled is true even if local swarmEnabled is false
    const remoteTab = "remote-tab";
    const remoteState = backendState({
      swarmEnabled: false,
      projects: [],
      remoteInstances: [
        remoteInstance({
          id: "inst-1",
          status: "joined",
          swarmEnabled: true,
          projects: enabledState.projects.map((g) => ({
            ...g,
            sessions: [{ ...sessionRecord(remoteTab, "Remote plan"), worktree: null }],
          })),
        }),
      ],
    });
    useStore.setState({
      state: remoteState,
      tabs: [tabInfo({ tabId: remoteTab, projectCwd: "/p", instanceId: "inst-1" })],
      rpc: { [remoteTab]: tabState() },
    });
    act(() => root!.render(<PlanReview tabId={remoteTab} />));
    openSetup();
    expect(swarmSwitch()).not.toBeNull();
  });

  it("arming Run as swarm clears goal/orchestrate/workflowz, disables orchestrate/workflowz, keeps ultrathink, updates button & summary, and flows into executePlan", async () => {
    const realExecutePlan = useStore.getState().executePlan;
    const executePlanSpy = vi.fn();
    useStore.setState({
      state: { ...stateWithSessions({ [TAB]: "Plan" }), swarmEnabled: true },
      executePlan: executePlanSpy,
    });
    try {
      render();
      openSetup();
      // Arm ultrathink, orchestrate, workflowz, and goal first
      await act(async () => {
        keywordSwitch("ultrathink").click();
        keywordSwitch("orchestrate").click();
        keywordSwitch("workflowz").click();
        goalSwitch().click();
      });
      expect(document.body.querySelector('button[aria-label="Implementation setup"]')!.textContent).toContain("+4 modes");

      // Arm Run as swarm
      await act(async () => {
        swarmSwitch()!.click();
      });
      expect(swarmSwitch()!.getAttribute("aria-checked")).toBe("true");
      expect(goalSwitch().getAttribute("aria-checked")).toBe("false");
      expect(keywordSwitch("ultrathink").getAttribute("aria-checked")).toBe("true");
      expect(keywordSwitch("ultrathink").disabled).toBe(false);
      expect(keywordSwitch("orchestrate").getAttribute("aria-checked")).toBe("false");
      expect(keywordSwitch("orchestrate").disabled).toBe(true);
      expect(keywordSwitch("orchestrate").getAttribute("data-tip")).toBe(
        "Swarm coordinates named worker sessions instead of subagent magic keywords.",
      );
      expect(keywordSwitch("workflowz").disabled).toBe(true);
      const summaryText = document.body.querySelector('button[aria-label="Implementation setup"]')!.textContent ?? "";
      expect(summaryText).toContain("swarm");
      expect(summaryText).not.toContain("goal");
      expect(summaryText).not.toContain("orchestrate");

      const startBtn = buttonByText("Start swarm in this session");
      expect(startBtn).toBeDefined();
      await act(async () => {
        startBtn.click();
        await Promise.resolve();
      });
      expect(executePlanSpy).toHaveBeenCalledWith(
        TAB,
        "existing",
        expect.objectContaining({
          swarm: true,
          swarmUseRoleModel: false,
          goal: false,
          ultrathink: true,
          orchestrate: false,
          workflowz: false,
        }),
      );

      // Clicking Run as goal flips swarm off and goal on
      await act(async () => {
        goalSwitch().click();
      });
      expect(goalSwitch().getAttribute("aria-checked")).toBe("true");
      expect(swarmSwitch()!.getAttribute("aria-checked")).toBe("false");
      expect(keywordSwitch("orchestrate").disabled).toBe(false);
    } finally {
      useStore.setState({ executePlan: realExecutePlan });
    }
  });

  it("hides top single-session Model/Thinking when Run as swarm is on, expands inline role capsules, keeps Advisor visible, and threads swarmRoleModels + swarmUseRoleModel", async () => {
    const MODEL_SESSION = {
      id: "sonnet-4",
      name: "Sonnet 4",
      provider: "anthropic",
      thinking: { efforts: ["low", "medium", "high"] },
    };
    const MODEL_COORD = {
      id: "opus-5",
      name: "Opus 5",
      provider: "anthropic",
      thinking: { efforts: ["medium", "high", "xhigh"] },
    };
    const MODEL_WORKER = {
      id: "gpt-5",
      name: "GPT 5",
      provider: "openai",
      thinking: { efforts: ["low", "medium"] },
    };
    const realExecutePlan = useStore.getState().executePlan;
    const executePlanSpy = vi.fn();
    const baseState = stateWithSessions({ [TAB]: "Plan" });
    useStore.setState({
      state: {
        ...baseState,
        swarmEnabled: true,
        swarmModels: {
          coordinator: "anthropic/opus-5:high",
          worker: "openai/gpt-5:medium",
          verifier: "anthropic/sonnet-4",
        },
      },
      rpc: {
        [TAB]: tabState({
          model: MODEL_SESSION,
          availableModels: [MODEL_SESSION, MODEL_COORD, MODEL_WORKER],
          session: {
            ...rpcTabState().session,
            thinkingLevel: "low",
            thinkingConfigured: "low",
          },
        }),
      },
      executePlan: executePlanSpy,
    });
    try {
      render();
      openSetup();
      // Before arming swarm, planning session model shows and role capsules are hidden
      expect(document.body.textContent).toContain("Sonnet 4");
      expect(document.querySelector('button[aria-label="Coordinator model"]')).toBeNull();
      expect(document.querySelector('button[aria-label="Advisor for the implementation"]')).not.toBeNull();

      // Arm swarm -> top Model/Thinking hide, note appears, Advisor stays, role capsules expand inline
      await act(async () => {
        swarmSwitch()!.click();
      });
      expect(document.body.textContent).toContain(
        "Swarm role models (coordinator, worker, verifier) are configured under Run as swarm.",
      );
      expect(document.querySelector('button[aria-label="Advisor for the implementation"]')).not.toBeNull();
      const coordBtn = document.querySelector<HTMLButtonElement>('button[aria-label="Coordinator model"]')!;
      const workerBtn = document.querySelector<HTMLButtonElement>('button[aria-label="Worker model"]')!;
      const verifierBtn = document.querySelector<HTMLButtonElement>('button[aria-label="Verifier model"]')!;
      expect(coordBtn.textContent).toContain("Opus 5");
      expect(workerBtn.textContent).toContain("GPT 5");
      expect(verifierBtn.textContent).toContain("Sonnet 4");

      await act(async () => {
        buttonByText("Start swarm in this session").click();
        await Promise.resolve();
      });
      expect(executePlanSpy).toHaveBeenLastCalledWith(
        TAB,
        "existing",
        expect.objectContaining({
          swarm: true,
          swarmUseRoleModel: true,
          swarmRoleModels: undefined,
        }),
      );

      // Changing coordinator thinking level via capsule menu sets a per-run override and keeps swarmUseRoleModel true
      const coordThinkBtn = document.querySelector<HTMLButtonElement>('button[aria-label="Coordinator thinking level"]')!;
      expect(coordThinkBtn.textContent).toBe("high");
      await act(async () => {
        coordThinkBtn.click();
      });
      const xhighItem = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find(
        (el) => el.textContent?.includes("xhigh"),
      )!;
      await act(async () => {
        xhighItem.click();
      });
      expect(coordThinkBtn.textContent).toBe("xhigh");
      expect(document.body.textContent).toContain("This run");

      await act(async () => {
        buttonByText("Start swarm in this session").click();
        await Promise.resolve();
      });
      expect(executePlanSpy).toHaveBeenLastCalledWith(
        TAB,
        "existing",
        expect.objectContaining({
          swarm: true,
          swarmUseRoleModel: true,
          swarmRoleModels: { coordinator: "anthropic/opus-5:xhigh" },
        }),
      );

      // Selecting back the inherited thinking level ("high") normalizes override back to null
      await act(async () => {
        coordThinkBtn.click();
      });
      const highItem = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find(
        (el) => el.textContent?.includes("high") && !el.textContent?.includes("xhigh"),
      )!;
      await act(async () => {
        highItem.click();
      });
      expect(document.querySelector('button[aria-label="Reset coordinator model"]')).toBeNull();
    } finally {
      useStore.setState({ executePlan: realExecutePlan });
    }
  });

  it("picks role models via ModelPalette, preserves compatible thinking, drops incompatible thinking, and supports Reset / Reset all", async () => {
    const MODEL_OPUS = {
      id: "opus-5",
      name: "Opus 5",
      provider: "anthropic",
      thinking: { efforts: ["medium", "high", "xhigh"] },
    };
    const MODEL_SONNET = {
      id: "sonnet-4",
      name: "Sonnet 4",
      provider: "anthropic",
      thinking: { efforts: ["low", "medium", "high"] },
    };
    const MODEL_MINI = {
      id: "gpt-mini",
      name: "GPT Mini",
      provider: "openai",
      thinking: { efforts: ["low"] },
    };
    const realExecutePlan = useStore.getState().executePlan;
    const executePlanSpy = vi.fn();
    const baseState = stateWithSessions({ [TAB]: "Plan" });
    useStore.setState({
      state: {
        ...baseState,
        swarmEnabled: true,
        swarmModels: {
          coordinator: "anthropic/opus-5:high",
          worker: "anthropic/opus-5:xhigh",
          verifier: null,
        },
      },
      rpc: {
        [TAB]: tabState({
          model: MODEL_SONNET,
          availableModels: [MODEL_OPUS, MODEL_SONNET, MODEL_MINI],
          session: {
            ...rpcTabState().session,
            thinkingLevel: "low",
            thinkingConfigured: "low",
          },
        }),
      },
      executePlan: executePlanSpy,
    });
    try {
      render();
      openSetup();
      await act(async () => {
        swarmSwitch()!.click();
      });

      // Pick Sonnet 4 for Coordinator: "high" is supported by Sonnet 4 -> preserved
      await act(async () => {
        document.querySelector<HTMLButtonElement>('button[aria-label="Coordinator model"]')!.click();
      });
      await act(async () => {
        document.querySelector<HTMLButtonElement>('[role="dialog"] button[data-rail-tab="anthropic"]')!.click();
      });
      const sonnetRow = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((b) =>
        b.textContent?.includes("Sonnet 4"),
      )!;
      await act(async () => {
        sonnetRow.click();
      });
      expect(document.querySelector('button[aria-label="Coordinator model"]')!.textContent).toContain("Sonnet 4");
      expect(document.querySelector('button[aria-label="Coordinator thinking level"]')!.textContent).toBe("high");
      // Only 1 override -> no Reset all yet
      expect([...document.querySelectorAll("button")].find((b) => b.textContent === "Reset all")).toBeUndefined();

      // Pick GPT Mini for Worker: "xhigh" is NOT supported by GPT Mini -> dropped to Default
      await act(async () => {
        document.querySelector<HTMLButtonElement>('button[aria-label="Worker model"]')!.click();
      });
      await act(async () => {
        document.querySelector<HTMLButtonElement>('[role="dialog"] button[data-rail-tab="openai"]')!.click();
      });
      const miniRow = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((b) =>
        b.textContent?.includes("GPT Mini"),
      )!;
      await act(async () => {
        miniRow.click();
      });
      expect(document.querySelector('button[aria-label="Worker model"]')!.textContent).toContain("GPT Mini");
      expect(document.querySelector('button[aria-label="Worker thinking level"]')!.textContent).toBe("Default");
      // 2+ overrides -> Reset all appears
      const resetAllBtn = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
        (b) => b.textContent === "Reset all",
      );
      expect(resetAllBtn).toBeDefined();

      await act(async () => {
        buttonByText("Start swarm in this session").click();
        await Promise.resolve();
      });
      expect(executePlanSpy).toHaveBeenLastCalledWith(
        TAB,
        "existing",
        expect.objectContaining({
          swarm: true,
          swarmUseRoleModel: true,
          swarmRoleModels: {
            coordinator: "anthropic/sonnet-4:high",
            worker: "openai/gpt-mini",
          },
        }),
      );

      // Reset single role (Worker)
      await act(async () => {
        document.querySelector<HTMLButtonElement>('button[aria-label="Reset worker model"]')!.click();
      });
      expect(document.querySelector('button[aria-label="Worker model"]')!.textContent).toContain("Opus 5");
      expect([...document.querySelectorAll("button")].find((b) => b.textContent === "Reset all")).toBeUndefined();

      // Override Verifier too, then Reset all clears both
      await act(async () => {
        document.querySelector<HTMLButtonElement>('button[aria-label="Verifier model"]')!.click();
      });
      await act(async () => {
        document.querySelector<HTMLButtonElement>('[role="dialog"] button[data-rail-tab="openai"]')!.click();
      });
      const miniRow2 = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((b) =>
        b.textContent?.includes("GPT Mini"),
      )!;
      await act(async () => {
        miniRow2.click();
      });
      await act(async () => {
        [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Reset all")!.click();
      });
      expect(document.querySelector('button[aria-label="Reset coordinator model"]')).toBeNull();
      expect(document.querySelector('button[aria-label="Reset verifier model"]')).toBeNull();
    } finally {
      useStore.setState({ executePlan: realExecutePlan });
    }
  });

  it("pins and clears a project role default from ModelPalette footer via setProjectSwarmModels", async () => {
    const MODEL_OPUS = {
      id: "opus-5",
      name: "Opus 5",
      provider: "anthropic",
      thinking: { efforts: ["medium", "high"] },
    };
    const realSetProjectSwarmModels = useStore.getState().setProjectSwarmModels;
    const setProjectSwarmModelsSpy = vi.fn(async () => {});
    const baseState = stateWithSessions({ [TAB]: "Plan" });
    useStore.setState({
      state: {
        ...baseState,
        swarmEnabled: true,
      },
      rpc: {
        [TAB]: tabState({
          model: MODEL_OPUS,
          availableModels: [MODEL_OPUS],
        }),
      },
      setProjectSwarmModels: setProjectSwarmModelsSpy,
    });
    try {
      render();
      openSetup();
      await act(async () => {
        swarmSwitch()!.click();
      });
      await act(async () => {
        document.querySelector<HTMLButtonElement>('button[aria-label="Worker model"]')!.click();
      });
      const dialog = document.querySelector('[role="dialog"]')!;
      expect(dialog.textContent).toContain("Project worker default:");
      await act(async () => {
        dialog.querySelector<HTMLButtonElement>('button[data-rail-tab="anthropic"]')!.click();
      });
      const searchInput = dialog.querySelector<HTMLInputElement>("input")!;
      await act(async () => {
        searchInput.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
      });
      const pinBtn = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find(
        (b) => b.textContent?.trim() === "Set as default",
      )!;
      await act(async () => {
        pinBtn.click();
        await Promise.resolve();
      });
      expect(setProjectSwarmModelsSpy).toHaveBeenCalledWith(
        "/p",
        { coordinator: null, worker: "anthropic/opus-5", verifier: null },
        null,
      );
    } finally {
      useStore.setState({ setProjectSwarmModels: realSetProjectSwarmModels });
    }
  });

  it("preserves colon-tagged model IDs (e.g. openrouter/model:exacto) when displaying and editing thinking level", async () => {
    const MODEL_EXACTO = {
      id: "model:exacto",
      name: "Model Exacto",
      provider: "openrouter",
      thinking: { efforts: ["low", "high"] },
    };
    const realExecutePlan = useStore.getState().executePlan;
    const executePlanSpy = vi.fn();
    const baseState = stateWithSessions({ [TAB]: "Plan" });
    useStore.setState({
      state: {
        ...baseState,
        swarmEnabled: true,
        swarmModels: {
          coordinator: "openrouter/model:exacto",
          worker: null,
          verifier: null,
        },
      },
      rpc: {
        [TAB]: tabState({
          model: MODEL_EXACTO,
          availableModels: [MODEL_EXACTO],
        }),
      },
      executePlan: executePlanSpy,
    });
    try {
      render();
      openSetup();
      await act(async () => {
        swarmSwitch()!.click();
      });
      const coordBtn = document.querySelector<HTMLButtonElement>('button[aria-label="Coordinator model"]')!;
      expect(coordBtn.textContent).toContain("Model Exacto");
      const coordThinkBtn = document.querySelector<HTMLButtonElement>('button[aria-label="Coordinator thinking level"]')!;
      expect(coordThinkBtn.textContent).toBe("Default");

      await act(async () => {
        coordThinkBtn.click();
      });
      const highItem = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find(
        (el) => el.textContent?.includes("high"),
      )!;
      await act(async () => {
        highItem.click();
      });
      await act(async () => {
        buttonByText("Start swarm in this session").click();
        await Promise.resolve();
      });
      expect(executePlanSpy).toHaveBeenLastCalledWith(
        TAB,
        "existing",
        expect.objectContaining({
          swarm: true,
          swarmRoleModels: { coordinator: "openrouter/model:exacto:high" },
        }),
      );
    } finally {
      useStore.setState({ executePlan: realExecutePlan });
    }
  });

  it("toggling Run as swarm off restores single-session stagedModel/stagedThinking untouched and toggling back on retains role overrides", async () => {
    const MODEL_SESSION = {
      id: "sonnet-4",
      name: "Sonnet 4",
      provider: "anthropic",
      thinking: { efforts: ["low", "medium", "high"] },
    };
    const MODEL_OPUS = {
      id: "opus-5",
      name: "Opus 5",
      provider: "anthropic",
      thinking: { efforts: ["medium", "high"] },
    };
    const baseState = stateWithSessions({ [TAB]: "Plan" });
    useStore.setState({
      state: {
        ...baseState,
        swarmEnabled: true,
      },
      rpc: {
        [TAB]: tabState({
          model: MODEL_SESSION,
          availableModels: [MODEL_SESSION, MODEL_OPUS],
          session: {
            ...rpcTabState().session,
            thinkingLevel: "low",
            thinkingConfigured: "low",
          },
        }),
      },
    });
    render();
    openSetup();
    await act(async () => {
      swarmSwitch()!.click();
    });
    // Override Worker to Opus 5
    await act(async () => {
      document.querySelector<HTMLButtonElement>('button[aria-label="Worker model"]')!.click();
    });
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[role="dialog"] button[data-rail-tab="anthropic"]')!.click();
    });
    const opusRow = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((b) =>
      b.textContent?.includes("Opus 5"),
    )!;
    await act(async () => {
      opusRow.click();
    });
    expect(document.querySelector('button[aria-label="Worker model"]')!.textContent).toContain("Opus 5");

    // Toggle swarm off -> single-session Sonnet 4 / low is untouched
    await act(async () => {
      swarmSwitch()!.click();
    });
    expect(document.body.textContent).toContain("Sonnet 4");
    expect(document.body.textContent).toContain("low");
    expect(document.querySelector('button[aria-label="Worker model"]')).toBeNull();

    // Toggle swarm back on -> Worker override is retained
    await act(async () => {
      swarmSwitch()!.click();
    });
    expect(document.querySelector('button[aria-label="Worker model"]')!.textContent).toContain("Opus 5");
  });

  it("disables Run as swarm on existing/compacted when session has an active goal and enables it on fresh/worktree", async () => {
    useStore.setState({
      state: { ...stateWithSessions({ [TAB]: "Plan" }), swarmEnabled: true },
      rpc: {
        [TAB]: tabState({
          goal: {
            enabled: true,
            exiting: false,
            goal: {
              id: "g1",
              objective: "Active goal",
              status: "active",
              tokenBudget: null,
              tokensUsed: 0,
              timeUsedSeconds: 0,
              createdAt: 0,
              updatedAt: 0,
            },
          },
        }),
      },
    });
    render();
    openSetup();
    expect(swarmSwitch()!.disabled).toBe(true);
    expect(swarmSwitch()!.getAttribute("data-tip")).toContain("Fresh session or Worktree session");

    // Switch to Fresh session -> Run as swarm unlocks
    const freshButton = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
      (candidate) => candidate.textContent?.startsWith("Fresh session"),
    )!;
    await act(async () => {
      freshButton.click();
    });
    expect(swarmSwitch()!.disabled).toBe(false);
  });

  it("threads swarmSpendCapUsd into executePlan when Run as swarm is armed", async () => {
    const executePlan = vi.fn();
    useStore.setState({
      state: backendState({
        ...useStore.getState().state!,
        swarmEnabled: true,
        swarmDefaultSpendCapUsd: 10,
      }),
      executePlan,
    });
    render();
    openSetup();
    await act(async () => {
      swarmSwitch()!.click();
    });
    const capInput = document.body.querySelector<HTMLInputElement>("#plan-swarm-spend-cap")!;
    expect(capInput).not.toBeNull();
    expect(capInput.value).toBe("10");
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(capInput, "18.5");
      capInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const execBtn = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes("Start swarm"),
    )!;
    await act(async () => {
      execBtn.click();
    });
    expect(executePlan).toHaveBeenCalledWith(
      TAB,
      expect.any(String),
      expect.objectContaining({ swarm: true, swarmSpendCapUsd: 18.5 }),
    );
  });
});

describe("PlanReview single-line model and advisor capsules", () => {
  const menuRadios = (trigger: HTMLButtonElement): HTMLButtonElement[] => {
    const menu = trigger.closest("span.relative")?.querySelector<HTMLElement>('[role="menu"]');
    return menu ? [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')] : [];
  };
  const radioLabel = (row: HTMLButtonElement): string =>
    (row.lastElementChild?.textContent ?? row.textContent ?? "").trim();

  it("combines main model and thinking in one capsule, hides thinking when efforts are empty, and reflects overrides in capsule tone", async () => {
    const MODEL_WITH_EFFORTS = {
      id: "m1",
      name: "Model One",
      provider: "p",
      thinking: { efforts: ["low", "high"] },
    };
    const MODEL_NO_EFFORTS = {
      id: "m2",
      name: "Model Plain",
      provider: "p",
    };
    useStore.setState((s) => ({
      rpc: {
        [TAB]: tabState({
          model: MODEL_WITH_EFFORTS,
          availableModels: [MODEL_WITH_EFFORTS, MODEL_NO_EFFORTS],
          session: {
            ...s.rpc[TAB]!.session,
            thinkingLevel: "low",
            thinkingConfigured: "low",
          },
        }),
      },
    }));
    render();
    openSetup();

    const mainModelBtn = () =>
      document.body.querySelector<HTMLButtonElement>('button[aria-label="Implementation model"]')!;
    const mainThinkBtn = () =>
      document.body.querySelector<HTMLButtonElement>(
        'button[aria-label="Implementation thinking level"]',
      );

    expect(mainModelBtn()).not.toBeNull();
    expect(mainThinkBtn()).not.toBeNull();
    const capsule = mainModelBtn().parentElement!;
    expect(capsule.contains(mainThinkBtn()!)).toBe(true);
    expect(capsule.className).toContain("border-line-strong");
    expect(capsule.className).not.toContain("border-copper-dim/50");

    // Changing thinking flips the capsule tone to copper; reverting returns to neutral.
    await act(async () => mainThinkBtn()!.click());
    const highRow = menuRadios(mainThinkBtn()!).find((r) => radioLabel(r) === "high")!;
    await act(async () => highRow.click());
    expect(mainModelBtn().parentElement!.className).toContain("border-copper-dim/50");

    await act(async () => mainThinkBtn()!.click());
    const lowRow = menuRadios(mainThinkBtn()!).find((r) => radioLabel(r) === "low")!;
    await act(async () => lowRow.click());
    expect(mainModelBtn().parentElement!.className).toContain("border-line-strong");
    expect(mainModelBtn().parentElement!.className).not.toContain("border-copper-dim/50");

    // Switching to a model with no thinking efforts hides the right segment and turns the capsule copper.
    await act(async () => mainModelBtn().click());
    const overlays = document.body.querySelectorAll<HTMLElement>("[data-overlay-root]");
    const palette = overlays[overlays.length - 1]!;
    await act(async () => palette.querySelector<HTMLButtonElement>('button[title="p"]')!.click());
    await act(async () => buttonContainingText("Model Plain", palette).click());
    expect(mainThinkBtn()).toBeNull();
    expect(mainModelBtn().parentElement!.className).toContain("border-copper-dim/50");
  });

  it("pins and clears advisor thinking level via Default and mirrors gated advisor level rules in the capsule", async () => {
    const executePlan = vi.fn();
    const persisted = stateWithSessions({ [TAB]: "Planning session" });
    const seedAdvisor = (advisorModel: string | null, gate: string | null = null) => {
      useStore.setState({
        state: {
          ...persisted,
          spawnGate: { model: null, advisorModel: gate },
          projects: persisted.projects.map((group) => ({
            ...group,
            sessions: group.sessions.map((session) =>
              session.tabId === TAB ? { ...session, advisor: true, advisorModel } : session,
            ),
          })),
        },
        advisorDefaults: { "/p": { enabled: true, model: "p/adv" } },
        rpc: {
          [TAB]: tabState({
            availableModels: [
              { id: "adv", name: "Adv Model", provider: "p", thinking: { efforts: ["low", "high"] } },
            ],
          }),
        },
        executePlan,
      });
    };

    seedAdvisor("p/adv");
    render();
    openSetup();

    const advModelBtn = () =>
      document.body.querySelector<HTMLButtonElement>('button[aria-label="Advisor model"]')!;
    const advThinkBtn = () =>
      document.body.querySelector<HTMLButtonElement>('button[aria-label="Advisor thinking level"]');

    expect(advModelBtn().parentElement!.contains(advThinkBtn()!)).toBe(true);
    expect(advThinkBtn()!.textContent).toBe("Default");

    // Pinning high sends provider/model:high to executePlan and tones the capsule copper.
    await act(async () => advThinkBtn()!.click());
    const highRow = menuRadios(advThinkBtn()!).find((r) => radioLabel(r) === "high")!;
    await act(async () => highRow.click());
    expect(advThinkBtn()!.textContent).toBe("high");
    expect(advModelBtn().parentElement!.className).toContain("border-copper-dim/50");

    await act(async () => executeButton().click());
    expect(executePlan).toHaveBeenLastCalledWith(
      TAB,
      "existing",
      expect.objectContaining({ advisor: true, advisorModel: "p/adv:high" }),
    );

    // Selecting Default clears the :level suffix back to bare provider/model and returns to neutral.
    await act(async () => advThinkBtn()!.click());
    const defaultRow = menuRadios(advThinkBtn()!).find((r) => radioLabel(r) === "Default")!;
    await act(async () => defaultRow.click());
    expect(advThinkBtn()!.textContent).toBe("Default");
    expect(advModelBtn().parentElement!.className).not.toContain("border-copper-dim/50");

    await act(async () => executeButton().click());
    expect(executePlan).toHaveBeenLastCalledWith(
      TAB,
      "existing",
      expect.objectContaining({ advisor: true, advisorModel: "p/adv" }),
    );

    // Gated advisor WITH a level shows the disabled thinking segment in the same capsule.
    await act(async () => seedAdvisor("p/adv", "p/adv:high"));
    openSetup();
    expect(advModelBtn().disabled).toBe(true);
    expect(advThinkBtn()).not.toBeNull();
    expect(advThinkBtn()!.disabled).toBe(true);
    expect(advThinkBtn()!.textContent).toBe("high");
    expect(advModelBtn().parentElement!.contains(advThinkBtn()!)).toBe(true);
    expect(advModelBtn().parentElement!.className).not.toContain("border-copper-dim/50");

    // Gated advisor WITHOUT a level hides the thinking segment.
    await act(async () => seedAdvisor("p/adv", "p/adv"));
    openSetup();
    expect(advModelBtn().disabled).toBe(true);
    expect(advThinkBtn()).toBeNull();
  });

  it("closes an open main or advisor thinking menu on Escape and restores focus to its trigger", async () => {
    const persisted = stateWithSessions({ [TAB]: "Planning session" });
    useStore.setState({
      state: {
        ...persisted,
        projects: persisted.projects.map((group) => ({
          ...group,
          sessions: group.sessions.map((session) =>
            session.tabId === TAB ? { ...session, advisor: true, advisorModel: "p/adv" } : session,
          ),
        })),
      },
      advisorDefaults: { "/p": { enabled: true, model: "p/adv" } },
      rpc: {
        [TAB]: tabState({
          model: { id: "m1", name: "M1", provider: "p", thinking: { efforts: ["low", "high"] } },
          availableModels: [
            { id: "m1", name: "M1", provider: "p", thinking: { efforts: ["low", "high"] } },
            { id: "adv", name: "Adv", provider: "p", thinking: { efforts: ["low", "high"] } },
          ],
        }),
      },
    });
    render();
    openSetup();

    for (const label of ["Implementation thinking level", "Advisor thinking level"]) {
      const trigger = document.body.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
      await act(async () => trigger.click());
      expect(trigger.closest("span.relative")!.querySelector('[role="menu"]')).not.toBeNull();
      await act(async () => {
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      });
      expect(trigger.closest("span.relative")!.querySelector('[role="menu"]')).toBeNull();
      expect(document.activeElement).toBe(trigger);
    }
  });
});

describe("PlanReview Review in planner switch (issue #1690)", () => {
  const unmountCurrent = () => {
    if (root) {
      act(() => root!.unmount());
      root = null;
    }
    host?.remove();
    host = null;
  };
  it("hides when off, defaults off on manual and on when mode=on for fresh/worktree, enforces mutual exclusion with swarm, disables without supportsLinkedExecute, and locks worktree branch when sourceWorktree exists", async () => {
    const executePlan = vi.fn();
    const baseState = stateWithSessions({ [TAB]: "Planner" });
    const withMode = (
      mode: "off" | "manual" | "on",
      wt: { path: string; branch: string; base: string | null } | null = null,
    ) => ({
      ...baseState,
      swarmEnabled: true,
      planReviewLoopMode: mode,
      projects: baseState.projects.map((g) => ({
        ...g,
        sessions: g.sessions.map((s) => (s.tabId === TAB ? { ...s, worktree: wt } : s)),
      })),
    });

    // 1. Off: switch hidden
    useStore.setState({
      state: withMode("off"),
      executePlan,
      rpc: {
        [TAB]: tabState({
          plan: { enabled: true, planFilePath: "local://a-plan.md", planAbsPath: null, approved: false, supportsLinkedExecute: true },
        }),
      },
    });
    render();
    openSetup();
    expect(document.body.querySelector('button[aria-label="Review in planner"]')).toBeNull();
    unmountCurrent();

    // 2. Manual: visible, disabled on existing, enabled (default off) on fresh, mutually exclusive with swarm
    useStore.setState({
      state: withMode("manual"),
      executePlan,
      rpc: {
        [TAB]: tabState({
          plan: { enabled: true, planFilePath: "local://a-plan.md", planAbsPath: null, approved: false, supportsLinkedExecute: true },
        }),
      },
    });
    render();
    openSetup();
    const reviewSwitch = () => document.body.querySelector<HTMLButtonElement>('button[aria-label="Review in planner"]')!;
    const swarmSwitch = () => document.body.querySelector<HTMLButtonElement>('button[aria-label="Run the implementation as a swarm"]')!;
    expect(reviewSwitch().disabled).toBe(true);

    const freshBtn = [...document.body.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Fresh session"),
    )!;
    await act(async () => freshBtn.click());
    expect(reviewSwitch().disabled).toBe(false);
    expect(reviewSwitch().getAttribute("aria-checked")).toBe("false");

    // Turn on Review in planner, then turn on Swarm → Review in planner turns off
    await act(async () => reviewSwitch().click());
    expect(reviewSwitch().getAttribute("aria-checked")).toBe("true");
    await act(async () => swarmSwitch().click());
    expect(swarmSwitch().getAttribute("aria-checked")).toBe("true");
    expect(reviewSwitch().getAttribute("aria-checked")).toBe("false");

    // Turn Review in planner back on → Swarm turns off
    await act(async () => reviewSwitch().click());
    expect(reviewSwitch().getAttribute("aria-checked")).toBe("true");
    expect(swarmSwitch().getAttribute("aria-checked")).toBe("false");
    await act(async () => buttonByText("Execute in fresh session").click());
    expect(executePlan).toHaveBeenLastCalledWith(
      TAB,
      "fresh",
      expect.objectContaining({ linkedReview: true, swarm: false }),
    );
    unmountCurrent();

    // 3. Mode=on with sourceWorktree: defaults on for worktree context and locks branch field
    useStore.setState({
      state: withMode("on", { path: "/wt/plan-branch", branch: "feat/plan-branch", base: "main" }),
      executePlan,
      branches: {
        "/p": {
          repoRoot: "/p",
          current: "main",
          defaultBranch: "main",
          branches: ["main", "feat/plan-branch"],
          upstreamRef: null,
          upstreamRemote: null,
          hasUpstream: false,
          ahead: 0,
          behind: 0,
          mergeInProgress: false,
          upstreamFetchedAt: null,
          upstreamRefreshError: null,
          defaultRemote: "origin",
        },
      },
      rpc: {
        [TAB]: tabState({
          plan: { enabled: true, planFilePath: "local://a-plan.md", planAbsPath: null, approved: false, supportsLinkedExecute: true },
        }),
      },
    });
    render();
    openSetup();
    const wtBtn = [...document.body.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Worktree session"),
    )!;
    await act(async () => wtBtn.click());
    expect(reviewSwitch().getAttribute("aria-checked")).toBe("true");
    const branchInput = document.body.querySelector<HTMLInputElement>("#plan-worktree-branch")!;
    expect(branchInput.disabled).toBe(true);
    expect(branchInput.value).toBe("feat/plan-branch");
    expect(document.body.textContent).toContain(
      "Linked review shares this session's worktree. Turn off Review in planner to cut a second worktree.",
    );
    unmountCurrent();

    // 4. Missing supportsLinkedExecute disables switch even on Fresh session
    useStore.setState({
      state: withMode("on"),
      executePlan,
      rpc: {
        [TAB]: tabState({
          plan: { enabled: true, planFilePath: "local://a-plan.md", planAbsPath: null, approved: false },
        }),
      },
    });
    render();
    openSetup();
    const freshBtn2 = [...document.body.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Fresh session"),
    )!;
    await act(async () => freshBtn2.click());
    expect(reviewSwitch().disabled).toBe(true);
    expect(reviewSwitch().getAttribute("data-tip")).toBe("Relaunch this session to use linked plan review");
  });
});

describe("PlanReview Floating Launch Capsule interactions", () => {
  it("starts with Setup, Refine, and idle Live voice collapsed behind the 3-control bar", () => {
    render();
    expect(document.body.querySelector('button[aria-label="Implementation setup"]')).not.toBeNull();
    expect(document.body.querySelector('div[aria-label="Implementation setup"]')).toBeNull();
    expect(document.body.querySelector("textarea")).toBeNull();
    expect(document.body.querySelector('section[aria-label="Live voice"]')).toBeNull();
    expect(refineBarButton()).toBeDefined();
    expect(executeButton()).toBeDefined();
  });

  it("closes an open capsule sheet on Escape and restores trigger focus without deferring the plan", async () => {
    render();
    const setupTrigger = document.body.querySelector<HTMLButtonElement>(
      'button[aria-label="Implementation setup"]',
    )!;
    openSetup();
    expect(document.body.querySelector('div[aria-label="Implementation setup"]')).not.toBeNull();

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(document.body.querySelector('div[aria-label="Implementation setup"]')).toBeNull();
    expect(document.activeElement).toBe(setupTrigger);
    expect(useStore.getState().rpc[TAB]!.planDeferred).toBe(false);

    // A second Escape while closed leaves the gate open and un-deferred.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(useStore.getState().rpc[TAB]!.planDeferred).toBe(false);
    expect(host!.querySelector("h2#plan-review-title")).not.toBeNull();
  });

  it("keeps the Launch setup sheet open while picking a model from the portaled ModelPalette", async () => {
    const MODEL_A = { id: "a", name: "Model A", provider: "p" };
    const MODEL_B = { id: "b", name: "Model B", provider: "p" };
    useStore.setState({
      rpc: { [TAB]: tabState({ model: MODEL_A, availableModels: [MODEL_A, MODEL_B] }) },
    });
    render();
    openSetup();
    await act(async () => {
      document.body.querySelector<HTMLButtonElement>('button[aria-label="Implementation model"]')!.click();
    });
    const dialog = document.body.querySelector<HTMLElement>('[data-overlay-root] [role="dialog"]')!;
    expect(dialog).not.toBeNull();

    // Pointerdown inside the portaled palette must not dismiss the setup sheet underneath.
    await act(async () => {
      dialog.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    });
    expect(document.body.querySelector('div[aria-label="Implementation setup"]')).not.toBeNull();

    // Escape closes ModelPalette first while keeping the Launch setup sheet open.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(document.body.querySelector("[data-overlay-root]")).toBeNull();
    expect(document.body.querySelector('div[aria-label="Implementation setup"]')).not.toBeNull();
  });

  it("auto-opens Launch setup when Execute hits a busy-session checkout confirm or checkout error while collapsed", async () => {
    useStore.setState({
      tabs: [
        tabInfo({ tabId: TAB, projectCwd: "/p" }),
        tabInfo({ tabId: "tab-2", projectCwd: "/p" }),
      ],
      rpc: {
        [TAB]: tabState(),
        "tab-2": tabState({ planReview: null, planText: null, status: "running" }),
      },
      state: stateWithSessions({ [TAB]: "Planning session", "tab-2": "Busy work" }),
    });
    render();
    openSetup();
    await act(async () => branchOption("Existing branch").click());
    await act(async () => buttonByText("feature/y").click());
    // Collapse the sheet before pressing Execute.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(document.body.querySelector('div[aria-label="Implementation setup"]')).toBeNull();

    await act(async () => executeButton().click());
    expect(document.body.querySelector('div[aria-label="Implementation setup"]')).not.toBeNull();
    expect(document.body.textContent).toContain("is mid-turn");
    expect(buttonByText("Switch anyway")).toBeDefined();

    // Also test checkout refusal auto-opening when collapsed.
    backendMock.checkoutBranch.mockRejectedValueOnce(new Error("checkout conflict"));
    await act(async () => buttonByText("Switch anyway").click());
    expect(document.body.querySelector('div[aria-label="Implementation setup"]')).not.toBeNull();
    expect(document.body.textContent).toContain("checkout conflict");
  });

  it("promotes active Live voice beneath the header without duplicating section[aria-label='Live voice']", () => {
    useStore.setState((s) => ({
      rpc: {
        [TAB]: {
          ...s.rpc[TAB]!,
          live: { phase: "listening", levels: null, turns: [], ended: false, error: null, connectionId: "c1" },
          planVoice: { ready: true, busy: false, error: null },
        },
      },
    }));
    render();
    expect(document.body.querySelectorAll('section[aria-label="Live voice"]')).toHaveLength(1);
    // Opening the Live voice tab inside the capsule must NOT duplicate the section.
    act(() => {
      document.body.querySelector<HTMLButtonElement>('button[aria-label="Live voice"]')!.click();
    });
    expect(document.body.querySelectorAll('section[aria-label="Live voice"]')).toHaveLength(1);
  });

  it("supports Not now and Dismiss plan from the header overflow menu", async () => {
    const realDismiss = useStore.getState().dismissPlanReview;
    const dismissSpy = vi.fn(async () => {});
    useStore.setState({ dismissPlanReview: dismissSpy });
    try {
      render();
      openMoreMenu();
      await act(async () => buttonByText("Dismiss plan").click());
      expect(dismissSpy).toHaveBeenCalledWith(TAB);
    } finally {
      useStore.setState({ dismissPlanReview: realDismiss });
    }
  });
  it("auto-opens the Refine sheet with the chip and increments the Refine badge when saving a selection comment", async () => {
    useStore.setState({
      rpc: { [TAB]: tabState({ planText: "# Fix\n\nTarget paragraph for annotation" }) },
    });
    render();
    const paragraph = [...document.body.querySelectorAll("p")].find((p) =>
      p.textContent?.includes("Target paragraph for annotation"),
    )!;
    expect(paragraph).toBeDefined();
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);
    // Trigger context menu on the plan document and choose Comment.
    await act(async () => {
      paragraph.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }));
    });
    const commentItem = [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) =>
      b.textContent?.includes("Comment"),
    )!;
    expect(commentItem).toBeDefined();
    await act(async () => commentItem.click());

    // Save a comment in SelectionCommentPopover.
    const commentField = document.body.querySelector<HTMLTextAreaElement>("textarea")!;
    expect(commentField).not.toBeNull();
    await typeIntoTextarea(commentField, "Clarify retry limit");
    await act(async () => {
      commentField.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });

    // Refine tab auto-opened with the chip and the bar's Refine button shows badge "1".
    expect(refineBarButton().getAttribute("aria-expanded")).toBe("true");
    expect(refineBarButton().textContent).toContain("1");
    expect(notesBox()).not.toBeNull();
    expect(document.body.textContent).toContain("Clarify retry limit");
  });

  it("renders worktree Branch and Base in an inline grid and keeps New branch… full-width underneath", async () => {
    render();
    openSetup();
    const worktreeBtn = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes("Worktree session"),
    )!;
    expect(worktreeBtn).toBeDefined();
    await act(async () => {
      worktreeBtn.click();
      await Promise.resolve();
    });
    const branchInput = document.querySelector<HTMLInputElement>("#plan-worktree-branch")!;
    const baseSelect = document.querySelector<HTMLSelectElement>("#plan-worktree-base")!;
    expect(branchInput).not.toBeNull();
    expect(baseSelect).not.toBeNull();
    const inlineGrid = branchInput.closest("div.grid");
    expect(inlineGrid).not.toBeNull();
    expect(inlineGrid!.contains(baseSelect)).toBe(true);

    // Selecting "New branch…" renders the new-base panel outside the 2-column grid (full width).
    await act(async () => {
      baseSelect.value = "__new__";
      baseSelect.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const newBaseInput = document.querySelector<HTMLInputElement>("#plan-worktree-new-base")!;
    expect(newBaseInput).not.toBeNull();
    expect(inlineGrid!.contains(newBaseInput)).toBe(false);
  });

  it("exposes extended tooltips on shortened Launch setup hints without overwriting disabled Switch tooltips", async () => {
    backendMock.getScopedCapabilities.mockResolvedValue({
      ...emptyCatalog(),
      tools: {
        status: "available" as const,
        items: [{ tool: "goal", key: "goal.enabled", enabled: false, layer: "default" as const }],
      },
    });
    useStore.setState({
      rpc: {
        [TAB]: tabState({
          capabilities: {
            version: 1,
            processKey: "p",
            sessionId: null,
            revision: 1,
            updatedAt: 0,
            ompVersion: null,
            skillCommandsEnabled: null,
            skills: { status: "unavailable", reason: "missing-api" },
            tools: { status: "unavailable", reason: "missing-api" },
            magicKeywords: {
              status: "available",
              items: [
                { id: "ultrathink", word: "ultrathink", requires: [], enabled: true },
                { id: "orchestrate", word: "orchestrate", requires: ["task"], enabled: false },
                { id: "workflow", word: "workflowz", requires: ["task", "eval"], enabled: true },
              ],
            },
            mcpResources: { status: "unavailable", reason: "missing-api" },
            toolControl: "unsupported",
            toolMutation: null,
            overrideMutation: null,
          },
        }),
      },
    });
    render();
    openSetup();
    await until(() =>
      document.querySelector<HTMLButtonElement>('button[role="switch"][aria-label="Run the implementation as a goal"]')!
        .disabled,
    );

    const setup = document.querySelector('div[aria-label="Implementation setup"]')!;
    const tipped = [...setup.querySelectorAll<HTMLElement>("[data-tip]")].map((el) => el.getAttribute("data-tip"));

    expect(tipped).toContain(
      "After dispatch, set the plan as this session's goal — omp keeps working until it is complete. Auto-continue follows omp's goal.continuationModes setting; keeping the interactive default carries it into rpc-ui.",
    );
    expect(tipped).toContain(
      "Careful multi-step reasoning — leads the prompt; under auto-thinking the turn also jumps to the model's highest level.",
    );
    expect(tipped).toContain("A change restarts a same-session implementation at execute time.");

    const goalBtn = document.querySelector<HTMLButtonElement>('button[role="switch"][aria-label="Run the implementation as a goal"]')!;
    expect(goalBtn.getAttribute("data-tip")).toBe("Off in omp's goal.enabled setting — omp would refuse it.");
    const orchBtn = document.querySelector<HTMLButtonElement>('button[role="switch"][aria-label="orchestrate the implementation"]')!;
    expect(orchBtn.getAttribute("data-tip")).toBe("Off in omp's magicKeywords settings — omp would ignore it.");
  });

  it("shows ∞ persistent in the ModelThinkingCapsule menu only when the staged model advertises it (#1748)", () => {
    useStore.setState({
      rpc: {
        [TAB]: tabState({
          model: {
            id: "gpt-6.3-astra",
            name: "GPT-6.3 Astra",
            provider: "openai-codex",
            thinking: {
              mode: "reasoning",
              efforts: ["low", "medium", "high", "xhigh", "persistent"],
            },
          },
        }),
      },
    });
    render();
    openSetup();

    const trigger = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Implementation thinking level"]',
    )!;
    act(() => trigger.click());
    expect(document.body.textContent).toContain("∞ persistent");
  });
});

describe("PlanReview precise mode switch", () => {
  const preciseSwitch = (): HTMLButtonElement | null =>
    document.body.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="Enable precise mode for the execution session"]',
    );
  const goalSwitch = (): HTMLButtonElement =>
    document.body.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="Run the implementation as a goal"]',
    )!;
  const swarmSwitch = (): HTMLButtonElement =>
    document.body.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="Run the implementation as a swarm"]',
    )!;
  const keywordSwitch = (keyword: string): HTMLButtonElement =>
    document.body.querySelector<HTMLButtonElement>(
      `button[role="switch"][aria-label="${keyword} the implementation"]`,
    )!;

  it("hides the precise switch when no snapshot is present", () => {
    useStore.setState({ rpc: { [TAB]: tabState({ precise: null }) } });
    render();
    openSetup();
    expect(preciseSwitch()).toBeNull();
  });

  it("hides the precise switch when precise is unavailable", () => {
    publishPrecise(TAB, preciseSnapshot({ available: false, unavailable: "requires omp 19.6.0+" }));
    render();
    openSetup();
    expect(preciseSwitch()).toBeNull();
  });

  it("shows an enabled precise switch when precise is available", () => {
    publishPrecise(TAB, preciseSnapshot());
    render();
    openSetup();
    const sw = preciseSwitch();
    expect(sw).not.toBeNull();
    expect(sw!.disabled).toBe(false);
    expect(sw!.getAttribute("aria-checked")).toBe("false");
  });

  it("keeps precise visible and enabled when omp's goal.enabled setting is off", async () => {
    backendMock.getScopedCapabilities.mockResolvedValue({
      ...emptyCatalog(),
      tools: {
        status: "available" as const,
        items: [{ tool: "goal", key: "goal.enabled", enabled: false, layer: "default" as const }],
      },
    });
    publishPrecise(TAB, preciseSnapshot());
    render();
    openSetup();
    await until(() => goalSwitch().disabled);
    const sw = preciseSwitch();
    expect(sw).not.toBeNull();
    expect(sw!.disabled).toBe(false);
  });

  it("keeps precise, goal, and swarm mutually exclusive and dispatches precise only", async () => {
    const state = useStore.getState().state!;
    useStore.setState({ state: { ...state, swarmEnabled: true } });
    publishPrecise(TAB, preciseSnapshot());
    const realExecutePlan = useStore.getState().executePlan;
    const executePlanSpy = vi.fn();
    useStore.setState({ executePlan: executePlanSpy });
    try {
      render();
      openSetup();

      await act(async () => {
        preciseSwitch()!.click();
        await Promise.resolve();
      });
      expect(preciseSwitch()!.getAttribute("aria-checked")).toBe("true");
      expect(
        document.body.querySelector('button[aria-label="Implementation setup"]')?.textContent ?? "",
      ).toContain("precise");

      await act(async () => {
        goalSwitch().click();
        await Promise.resolve();
      });
      expect(goalSwitch().getAttribute("aria-checked")).toBe("true");
      expect(preciseSwitch()!.getAttribute("aria-checked")).toBe("false");

      await act(async () => {
        preciseSwitch()!.click();
        await Promise.resolve();
      });
      expect(preciseSwitch()!.getAttribute("aria-checked")).toBe("true");
      expect(goalSwitch().getAttribute("aria-checked")).toBe("false");

      await act(async () => {
        swarmSwitch().click();
        await Promise.resolve();
      });
      expect(swarmSwitch().getAttribute("aria-checked")).toBe("true");
      expect(preciseSwitch()!.getAttribute("aria-checked")).toBe("false");
      expect(keywordSwitch("orchestrate").disabled).toBe(true);
      expect(keywordSwitch("workflowz").disabled).toBe(true);

      await act(async () => {
        preciseSwitch()!.click();
        await Promise.resolve();
      });
      expect(preciseSwitch()!.getAttribute("aria-checked")).toBe("true");
      expect(swarmSwitch().getAttribute("aria-checked")).toBe("false");
      expect(keywordSwitch("orchestrate").disabled).toBe(false);
      expect(keywordSwitch("workflowz").disabled).toBe(false);

      await act(async () => {
        executeButton().click();
        await Promise.resolve();
      });
      expect(executePlanSpy).toHaveBeenCalledWith(
        TAB,
        "existing",
        expect.objectContaining({ precise: true, goal: false, swarm: false }),
      );
    } finally {
      useStore.setState({ executePlan: realExecutePlan });
    }
  });

  it("disables precise while the session already carries a goal and dispatches precise false", async () => {
    useStore.setState({
      rpc: {
        [TAB]: tabState({
          goal: {
            enabled: true,
            exiting: false,
            goal: {
              id: "g1",
              objective: "something else",
              status: "active" as const,
              tokenBudget: null,
              tokensUsed: 0,
              timeUsedSeconds: 0,
              createdAt: 0,
              updatedAt: 0,
            },
          },
          precise: preciseSnapshot({ available: true }),
        }),
      },
    });
    const realExecutePlan = useStore.getState().executePlan;
    const executePlanSpy = vi.fn();
    useStore.setState({ executePlan: executePlanSpy });
    try {
      render();
      openSetup();
      const sw = preciseSwitch()!;
      expect(sw.disabled).toBe(true);
      expect(sw.getAttribute("data-tip")).toBe(
        "This session already has a goal — drop it before enabling precise mode.",
      );
      await act(async () => {
        sw.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        await Promise.resolve();
      });
      expect(sw.getAttribute("aria-checked")).toBe("false");
      await act(async () => {
        executeButton().click();
        await Promise.resolve();
      });
      expect(executePlanSpy).toHaveBeenCalledWith(
        TAB,
        "existing",
        expect.objectContaining({ precise: false }),
      );
    } finally {
      useStore.setState({ executePlan: realExecutePlan });
    }
  });
});
