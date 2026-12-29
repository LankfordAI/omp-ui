// @vitest-environment jsdom
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type { BranchList, CheckoutReservationResult, RemoteInstanceSummary, ServiceTier } from "@omp-ui/core/types";
import type { CapabilitySnapshot } from "@omp-ui/core/capabilities";
import type { AgentPage, AgentQuery, AgentSummary, Command, Receipt } from "@omp-ui/core/agents/types";
import { MAGIC_KEYWORDS, type MagicKeyword } from "@omp-ui/core/magic-keywords";
import { backendState, remoteInstance, remoteOwnedState, rpcTabState } from "../test/fixtures";
import { composerEditorHarness } from "../test/composer-editor";
import type { RpcTabState } from "../store";
import { emptySessionRuntime, type SlashCommandInfo } from "../lib/rpc-types";
import { keywordPalette, SHIMMER_PERIOD_MS } from "../lib/keyword-colors";
import { markerItem, noticeItem } from "../lib/transcript";
import { withAttachmentRoutingContext } from "../lib/attachment-routing";
import { withDocumentContext } from "../lib/document-context";
import { SESSION_DRAG_MIME } from "../lib/session-drag";
import { loadAndroidDraft } from "../lib/android-shell";
import type { ArtifactRecord, ArtifactRefreshEntry, DraftArtifactReference } from "@omp-ui/core/artifacts";
import { ARTIFACT_DRAG_MIME } from "../lib/artifact-drag";
import { MAX_ARTIFACT_REFERENCES } from "@omp-ui/core/artifact-references";
import { stashDraft, takeStashedDraft } from "../lib/draft-stash";

const clipboardImageMock = vi.hoisted(() => ({
  DOCUMENT_ACCEPT:
    "image/*,application/pdf,video/mp4,video/webm,video/quicktime,audio/mpeg,audio/wav,audio/mp4,audio/ogg,audio/opus,audio/flac,audio/aac,audio/aiff,audio/x-ms-wma,.mp4,.webm,.mov,.mp3,.wav,.m4a,.ogg,.opus,.flac,.aac,.aiff,.aif,.wma",
  hasClipboardImage: vi.fn(() => false),
  hasClipboardDocument: vi.fn(() => false),
  readClipboardImages: vi.fn(),
  readClipboardDocuments: vi.fn(),
  readImageFiles: vi.fn(),
  readDocumentFiles: vi.fn(),
  MAX_IMAGE_BYTES: 20 * 1024 * 1024,
  MAX_DOCUMENT_BYTES: 20 * 1024 * 1024,
  // The dictation hook encodes its WAV through this helper; the mock must
  // keep the export real or finish() dies on an undefined function.
  bytesToBase64: vi.fn((bytes: Uint8Array) => Buffer.from(bytes).toString("base64")),
}));

vi.mock("../lib/clipboard-image", () => clipboardImageMock);

const SKETCHED = vi.hoisted(() => ({ type: "image" as const, data: "sketched", mimeType: "image/png" }));
const sketchFocus = vi.hoisted((): { atOpen: Element | null } => ({ atOpen: null }));

// The real editor needs a canvas. Its overlay hands focus back to whatever
// held it when the editor's effects first ran, so the stub records that.
vi.mock("./SketchEditor", () => ({
  SketchEditor: function SketchEditorStub({ base, doneLabel, onDone }: {
    base: { data: string } | null;
    doneLabel: string;
    onDone: (image: typeof SKETCHED) => void;
  }) {
    useEffect(() => { sketchFocus.atOpen = document.activeElement; }, []);
    return (
      <div data-sketch-base={base?.data ?? "blank"}>
        <button onClick={() => onDone(SKETCHED)}>{doneLabel}</button>
      </div>
    );
  },
}));

const peerMocks = vi.hoisted(() => ({ available: false }));

// The live voice render gate (#968) reads canOpenLivePeer; jsdom has no
// WebRTC. Default false keeps every other suite off live voice; the
// dictation suite opts in for its live tests.
vi.mock("../lib/live-peer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/live-peer")>()),
  canOpenLivePeer: () => peerMocks.available,
}));

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
// jsdom has no layout, hence no scrollIntoView; the slash palette calls it on
// the active row exactly like CommandPalette and ModelSelector do.
HTMLElement.prototype.scrollIntoView = vi.fn();
class ResizeObserverStub {
  observe() {}
  disconnect() {}
}
(globalThis as Record<string, unknown>).ResizeObserver = ResizeObserverStub;
// jsdom does not implement these browser editing and text-geometry APIs.
Object.defineProperty(HTMLElement.prototype, "isContentEditable", {
  configurable: true,
  get(this: HTMLElement) { return this.closest("[contenteditable]")?.getAttribute("contenteditable") === "true"; },
});
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect = () => new DOMRect();

const backendMock = {
  getAgents: vi.fn<(query: AgentQuery) => Promise<AgentPage>>(),
  remoteInstanceRequest: vi.fn<(instance: string, channel: string, args: unknown[]) => Promise<unknown>>(),
  listProjectFiles: vi.fn(async (): Promise<{ files: string[]; truncated: boolean }> => ({ files: [], truncated: false })),
  checkProjectFiles: vi.fn(async () => []),
  resolveFileMentions: vi.fn(async () => ({ contextText: "", images: [] })),
  listBranches: vi.fn(async (): Promise<BranchList> => ({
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
    // Not a git repo at all: no remote to push to.
    defaultRemote: null,
  })),
  getAdvisorDefaults: vi.fn(async () => ({ enabled: false, model: null })),
  setProjectDefaultModel: vi.fn(async () => {}),
  setSessionModel: vi.fn(async () => {}),
  setProjectDefaultAdvisorModel: vi.fn(async () => {}),
  setSessionAdvisor: vi.fn(async () => {}),
  convertToWorktree: vi.fn(async () => {}),
  reserveCheckout: vi.fn(async (): Promise<CheckoutReservationResult> => ({ status: "claimed" })),
  pullBranch: vi.fn(async () => {}),
  rpcSend: vi.fn(),
  transcribeAudio: vi.fn(async () => ({ text: "dictated words" })),
  readDocument: vi.fn(async (): Promise<string> => "UERGLWJ5dGVz"),
  attachDocument: vi.fn(async (): Promise<string[]> => ["/remote/tmp/omp-ui-attach/new.pdf"]),
  artifactList: vi.fn(async (): Promise<{ artifacts: ArtifactRecord[]; nextCursor: string | null }> => ({ artifacts: [], nextCursor: null })),
  artifactReference: vi.fn<() => Promise<DraftArtifactReference>>(),
};
Object.assign(window, { ompBackend: backendMock });
// Dynamic import is required because store.ts captures window.ompBackend at module evaluation.
const { useStore } = await import("../store");
const { Composer } = await import("./Composer");
const { RpcTab } = await import("./RpcTab");
const realSetThinkingLevel = useStore.getState().setThinkingLevel;

const IMAGE_ONE = { type: "image" as const, data: "one", mimeType: "image/png" };
const IMAGE_TWO = { type: "image" as const, data: "two", mimeType: "image/jpeg" };
const TAB = "tab-compose";
const sendPrompt = vi.fn(async () => true);
const abortAndPrompt = vi.fn(async () => true);
const abortAgent = vi.fn(async () => {});
const runSlashCommand = vi.fn(async () => {});
const setFastMode = vi.fn(async () => {});
// Every composer test stays off the real bus; the ghost suite overrides these.
const predictWord = vi.fn<(tabId: string, text: string, cursor: number) => Promise<string | null>>(
  async () => null,
);
const sendWordPredictionFeedback = vi.fn();
const promoteQueuedMessage = vi.fn(async () => {});
const editQueuedMessage = vi.fn(async () => {});
let root: Root | null = null;

const state = backendState({
  projects: [{ project: { path: "/p", name: "P", addedAt: "t", lastModel: null, lastThinkingLevel: null, lastAdvisor: null, lastAdvisorModel: null, defaultModel: null, defaultAdvisorModel: null, browserClock: false, councilRoster: null, knowledgeHome: null, repositoryKey: null, icon: null }, sessions: [{
    tabId: TAB, sessionId: "s", lineageDir: "lineage", projectCwd: "/p", launchedAt: "t", mode: "rpc-ui",
    worktree: null, planImplementationSource: null, experiment: null, fleet: null, agentMode: "build", compactionMethod: null, approvalMode: null, serviceTier: null, model: null, thinkingLevel: null, advisor: false, advisorModel: null, subagentModels: null, proposedPlans: [], autoTitled: false, snoozed: false, snoozedUntilMs: null, reminderAtMs: null, pinnedAtMs: null, settledAtMs: null, heldPrompt: null, scheduledPrompt: null, routine: null, pullRequests: [], autoSettleOnMerge: null, capabilityOverrides: null, private: false, chat: false, askSource: null, cachedTitle: "Compose", cachedModified: "t", title: "Compose", status: "complete", live: "live", pendingPlan: null, planSettle: null, streamStalled: false,
  }] }],
});

function seed(status: "starting" | "ready" | "running", dead = false): void {
  useStore.setState({
    advisorDefaults: {},
    artifactDrafts: {}, artifactRefreshDrafts: {},
    state,
    exited: dead ? { [TAB]: 0 } : {},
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
        // Not a git repo at all: no remote to push to.
        defaultRemote: null,
      },
    },
    rpc: { [TAB]: rpcTabState({
      status,
      model: { id: "model-x", name: "Model X", provider: "test", input: ["text"], contextWindow: 1000 },
      session: { ...emptySessionRuntime(), thinkingLevel: "medium" },
      hasRenamed: true,
    }) },
    compactSurface: null, sendPrompt, abortAndPrompt, abortAgent, setFastMode, promoteQueuedMessage,
    editQueuedMessage,
    predictWord, sendWordPredictionFeedback,
  });
}

function renderComposer(active = true): void {
  const host = document.createElement("div"); host.dataset.tabId = TAB; document.body.append(host); root = createRoot(host);
  act(() => root!.render(<Composer tabId={TAB} active={active} />));
}

function renderRpcTab(): void {
  const host = document.createElement("div"); host.dataset.tabId = TAB; document.body.append(host); root = createRoot(host);
  act(() => root!.render(<RpcTab tabId={TAB} active={false} />));
}

// Shared ComposerEditor drivers (test/composer-editor.ts): this file is the
// convention they came from; RpcTab.test.tsx consumes the same harness.
const { composerInput, editor, draftText, selectDraft, typeDraft } = composerEditorHarness(TAB);

function press(target: HTMLElement, key: string, modifiers: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...modifiers });
  act(() => target.dispatchEvent(event));
  return event;
}

function imagePicker(): HTMLInputElement {
  return document.body.querySelector<HTMLInputElement>('input[type="file"]')!;
}

function modeSegments(): HTMLButtonElement[] {
  const group = document.body.querySelector<HTMLElement>(
    '[role="group"][aria-label="Session mode"]',
  )!;
  return [...group.querySelectorAll<HTMLButtonElement>("button")];
}

function modeSegment(name: "build" | "plan"): HTMLButtonElement {
  return modeSegments().find((button) => button.textContent?.trim().toLowerCase() === name)!;
}


/** The desktop options pill trigger (issue #939). */
function optionsTrigger(): HTMLButtonElement {
  return document.body.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"][data-tip="Prompt options"]')!;
}

function openOptions(): void {
  act(() => optionsTrigger().click());
}

function pillSegment(name: "mode" | "model" | "thinking" | "branch"): HTMLElement | null {
  return optionsTrigger().querySelector<HTMLElement>(`[data-pill-segment="${name}"]`);
}

function pullCap(): HTMLButtonElement | null {
  return document.body.querySelector<HTMLButtonElement>('button[data-pill-segment="pull"]');
}

/** The desktop `+` menu trigger (issue #939). */
function plusTrigger(): HTMLButtonElement {
  return document.body.querySelector<HTMLButtonElement>(
    'button[aria-haspopup="menu"][aria-label="Attach, voice, and commands"]',
  )!;
}

function openPlus(): void {
  act(() => plusTrigger().click());
}

function choose(input: HTMLInputElement, files: File[], value: string): void {
  Object.defineProperty(input, "files", { configurable: true, value: files });
  Object.defineProperty(input, "value", { configurable: true, writable: true, value });
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

beforeEach(() => {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  });
  vi.clearAllMocks();
  clipboardImageMock.hasClipboardImage.mockReset().mockReturnValue(false);
  clipboardImageMock.hasClipboardDocument.mockReset().mockReturnValue(false);
  clipboardImageMock.readClipboardImages.mockReset();
  clipboardImageMock.readClipboardDocuments.mockReset();
  clipboardImageMock.readImageFiles.mockReset().mockResolvedValue({ images: [], rejected: [] });
  clipboardImageMock.readDocumentFiles.mockReset().mockResolvedValue({
    documents: [],
    rejected: [],
  });
});

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe("compact Composer", () => {
  it("Android Back never aborts a focused running composer or submits its draft", () => {
    seed("running"); renderComposer();
    const input = typeDraft("keep this running draft");
    input.focus();
    const event = new Event("omp-android-back", { cancelable: true });
    act(() => { window.dispatchEvent(event); });
    expect(draftText(input)).toBe("keep this running draft");
    expect(document.activeElement).toBe(input);
    expect(useStore.getState().rpc[TAB]!.status).toBe("running");
    expect(abortAgent).not.toHaveBeenCalled();
    expect(abortAndPrompt).not.toHaveBeenCalled();
    expect(sendPrompt).not.toHaveBeenCalled();
  });

  it("sends the idle draft through prompt, clears, and refocuses", async () => {
    seed("ready"); renderComposer();
    const input = typeDraft("mobile sentinel");
    const send = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Send")!;
    await act(async () => send.click());
    expect(sendPrompt).toHaveBeenCalledWith(TAB, "mobile sentinel", "prompt", [], [], { annotations: [], references: [], artifactReferences: [], refreshes: [] });
    expect(draftText(input)).toBe("");
    expect(document.activeElement).toBe(input);
  });

  it("inserts a newline inside fenced code and sends the Markdown with Ctrl+Enter", async () => {
    seed("ready"); renderComposer();
    const input = typeDraft("Here is code:\n```js\nconst answer = 42;\nconsole.log(answer);\n```");
    const cursor = draftText(input).indexOf(";") + 1;
    selectDraft(input, cursor);
    press(input, "Enter");
    expect(sendPrompt).not.toHaveBeenCalled();
    const markdown = "Here is code:\n```js\nconst answer = 42;\n\nconsole.log(answer);\n```";
    expect(draftText(input)).toBe(markdown);
    await act(async () => { press(input, "Enter", { ctrlKey: true }); });
    expect(sendPrompt).toHaveBeenCalledWith(TAB, markdown, "follow_up", [], [], { annotations: [], references: [], artifactReferences: [], refreshes: [] });
  });

  it("keeps steer and abort primary while queue routes stay in options", async () => {
    seed("running"); renderComposer();
    typeDraft("running draft");
    const byText = (text: string) => [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.trim() === text)!;
    expect(byText("Steer")).toBeDefined();
    expect(byText("Abort")).toBeDefined();
    act(() => document.body.querySelector<HTMLButtonElement>('button[data-tip="Prompt options"]')!.click());
    await act(async () => byText("Queue").click());
    expect(sendPrompt).toHaveBeenCalledWith(TAB, "running draft", "follow_up", [], [], { annotations: [], references: [], artifactReferences: [], refreshes: [] });

    typeDraft("replace turn");
    await act(async () => byText("Interrupt-and-send").click());
    expect(abortAndPrompt).toHaveBeenCalledWith(TAB, "replace turn", [], [], { annotations: [], references: [], artifactReferences: [], refreshes: [] });
  });

  it("shows the selected thinking level and session mode in the options sheet", () => {
    seed("ready");
    useStore.setState((s) => ({
      rpc: { [TAB]: { ...s.rpc[TAB]!, model: { ...s.rpc[TAB]!.model!, thinking: { efforts: ["low", "medium", "high"] } } } },
    }));
    renderComposer();
    openOptions();
    const sheet = document.body.querySelector<HTMLElement>('[role="dialog"][aria-label="Prompt options"]:not([hidden])')!;
    const thinking = sheet.querySelector('[role="group"][aria-label="Thinking"]')!;
    const selected = [...thinking.querySelectorAll<HTMLButtonElement>('button[aria-pressed="true"]')];
    expect(selected.map((button) => button.textContent)).toEqual(["medium"]);
    expect(sheet.querySelector('button[role="switch"][aria-label="Auto"]')!.getAttribute("aria-checked")).toBe("false");
    const modes = [...sheet.querySelectorAll<HTMLButtonElement>('[role="group"][aria-label="Session mode"] button')];
    expect(modes.find((button) => button.textContent === "Build")!.getAttribute("aria-pressed")).toBe("true");
    expect(modes.find((button) => button.textContent === "Plan")!.getAttribute("aria-pressed")).toBe("false");
  });

  it("loops the copper ring around the compact input box while busy", () => {
    seed("running");
    useStore.setState((s) => ({ rpc: { [TAB]: { ...s.rpc[TAB]!, busy: true } } }));
    renderComposer();
    const ring = document.body.querySelector<HTMLElement>("[data-perimeter-sweep]")!;
    expect(ring).not.toBeNull();
    expect(ring.classList.contains("text-copper")).toBe(true);
  });

  // Issue #1204: a run paused on background work is still running — the
  // composer keeps its Stop affordance, and pressing it sends abort (omp
  // 18.21+ ends paused runs with it). This shell is compact: Stop is the
  // text control, not the desktop icon button.
  it("keeps Stop live while the run waits on background work", () => {
    seed("running");
    useStore.setState((s) => ({
      rpc: { [TAB]: { ...s.rpc[TAB]!, awaitingAsyncWork: true } },
    }));
    renderComposer();
    const stop = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === "Abort",
    );
    expect(stop).not.toBeUndefined();
    act(() => stop!.click());
    expect(abortAgent).toHaveBeenCalledWith(TAB);
  });
});

describe("compact Composer options ownership", () => {
  const BACKGROUND = "tab-compose-background";
  type UnavailableReason = "starting" | "settled" | "disconnected";

  function seedComposers(): void {
    seed("ready");
    useStore.setState((s) => ({
      activeTabId: TAB,
      state: {
        ...s.state!,
        projects: s.state!.projects.map((group) => ({
          ...group,
          sessions: [
            ...group.sessions,
            { ...group.sessions[0]!, tabId: BACKGROUND, sessionId: "background-session", title: "Background" },
          ],
        })),
      },
      rpc: {
        [TAB]: {
          ...s.rpc[TAB]!,
          model: { ...s.rpc[TAB]!.model!, thinking: { efforts: ["low", "medium", "high"] } },
        },
        [BACKGROUND]: rpcTabState({
          model: { id: "background-model", name: "Background Model", provider: "test", thinking: { efforts: ["low", "medium", "high"] } },
          session: { ...emptySessionRuntime(), thinkingLevel: "low" },
          hasRenamed: true,
        }),
      },
      setThinkingLevel: realSetThinkingLevel,
    }));
  }

  function renderComposers(displayed = TAB): void {
    if (!root) {
      const host = document.createElement("div");
      document.body.append(host);
      root = createRoot(host);
    }
    act(() => root!.render(
      <>
        {[TAB, BACKGROUND].map((tabId) => (
          <div key={tabId} data-tab-id={tabId} style={{ display: tabId === displayed ? undefined : "none" }}>
            <Composer tabId={tabId} active={tabId === displayed} />
          </div>
        ))}
      </>,
    ));
  }

  function openDisplayedOptions(tabId = TAB): void {
    const trigger = document.querySelector<HTMLButtonElement>(`[data-tab-id="${tabId}"] button[data-tip="Prompt options"]`)!;
    act(() => trigger.click());
  }

  function dialogs(): HTMLElement[] {
    return [...document.querySelectorAll<HTMLElement>('[role="dialog"][aria-label="Prompt options"]')]
      .filter((dialog) => !dialog.closest("[hidden]"));
  }

  function makeUnavailable(tabId: string, reason: UnavailableReason): void {
    act(() => useStore.setState((s) => {
      if (reason === "starting") {
        return { rpc: { ...s.rpc, [tabId]: { ...s.rpc[tabId]!, status: "starting" as const } } };
      }
      const group = s.state!.projects[0]!;
      const record = group.sessions.find((session) => session.tabId === tabId)!;
      return {
        state: {
          ...s.state!,
          projects: [{
            ...group,
            sessions: reason === "settled"
              ? group.sessions.map((session) => session.tabId === tabId ? { ...session, live: "dormant" as const } : session)
              : group.sessions.filter((session) => session.tabId !== tabId),
          }],
          ...(reason === "disconnected" ? {
            remoteInstances: [remoteInstance({
              status: "unreachable",
              projects: [{ ...group, sessions: [record] }],
            })],
          } : {}),
        },
      };
    }));
  }

  it("opens exactly one displayed-session dialog with an inactive ready composer mounted", () => {
    seedComposers();
    renderComposers();
    openDisplayedOptions();
    expect(dialogs()).toHaveLength(1);
    expect(dialogs()[0]!.querySelector('button[title="model-x"]')).not.toBeNull();
    expect(dialogs()[0]!.querySelector('button[title="background-model"]')).toBeNull();
  });

  it.each<UnavailableReason>(["starting", "settled", "disconnected"])(
    "does not let an inactive %s composer dismiss the displayed options",
    (reason) => {
      seedComposers();
      renderComposers();
      openDisplayedOptions();
      const displayedDialog = dialogs()[0]!;
      makeUnavailable(BACKGROUND, reason);
      expect(dialogs()).toEqual([displayedDialog]);
      expect(useStore.getState().compactSurface).toBe("composer-options");
      expect(displayedDialog.querySelector('button[title="model-x"]')).not.toBeNull();
    },
  );

  it.each<UnavailableReason>(["starting", "settled", "disconnected"])(
    "closes its own sheet when the displayed composer becomes %s",
    (reason) => {
      seedComposers();
      renderComposers();
      openDisplayedOptions();
      makeUnavailable(TAB, reason);
      expect(dialogs()).toHaveLength(0);
      expect(useStore.getState().compactSurface).toBeNull();
    },
  );

  it("applies options mutations only to the displayed tab across two mounted composers", async () => {
    seedComposers();
    renderComposers();
    openDisplayedOptions();

    async function chooseLevel(level: string): Promise<void> {
      const dialog = dialogs().at(-1)!;
      const button = [...dialog.querySelectorAll<HTMLButtonElement>("button")]
        .find((candidate) => candidate.textContent === level)!;
      await act(async () => {
        button.click();
        const [tabId, command] = backendMock.rpcSend.mock.calls.at(-1)! as [string, Record<string, unknown>];
        useStore.getState().handleRpcFrame(tabId, {
          type: "response", id: command.id, command: command.type, success: true, data: {},
        });
      });
    }

    await chooseLevel("high");
    expect(useStore.getState().rpc[TAB]!.session.thinkingLevel).toBe("high");
    expect(useStore.getState().rpc[BACKGROUND]!.session.thinkingLevel).toBe("low");
    expect(backendMock.setSessionModel).toHaveBeenLastCalledWith(TAB, "test/model-x", "high");

    act(() => useStore.getState().closeCompactSurface());
    act(() => useStore.setState({ activeTabId: BACKGROUND }));
    renderComposers(BACKGROUND);
    openDisplayedOptions(BACKGROUND);
    await chooseLevel("medium");
    expect(useStore.getState().rpc[BACKGROUND]!.session.thinkingLevel).toBe("medium");
    expect(useStore.getState().rpc[TAB]!.session.thinkingLevel).toBe("high");
    expect(backendMock.setSessionModel).toHaveBeenLastCalledWith(BACKGROUND, "test/background-model", "medium");
  });
});

describe("Android composer process recovery", () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.__ompAndroidViewport = { bookSplitX: null };
  });
  afterEach(() => {
    delete window.__ompAndroidViewport;
    window.localStorage.clear();
  });

  function restartComposer(): void {
    act(() => root!.unmount());
    root = null;
    document.body.replaceChildren();
    renderComposer();
  }

  it("restores the tab's unsent text but never its image/document bytes", async () => {
    seed("ready");
    renderComposer();
    clipboardImageMock.readImageFiles.mockResolvedValueOnce({
      images: [{ ...IMAGE_ONE, data: "private-image-bytes" }], rejected: [],
    });
    await act(async () => choose(imagePicker(), [new File(["image"], "private.png", { type: "image/png" })], "private.png"));
    act(() => useStore.getState().queueComposerDocument(TAB, {
      type: "document", name: "private.pdf", mimeType: "application/pdf", data: "private-document-bytes",
    }, ""));
    typeDraft("unsent recovery text\n한국어");
    expect(loadAndroidDraft(TAB)).toBe("unsent recovery text\n한국어");
    expect(loadAndroidDraft("another-tab")).toBe("");
    const stored = Array.from({ length: window.localStorage.length }, (_, i) =>
      window.localStorage.getItem(window.localStorage.key(i)!) ?? "").join("");
    expect(stored).not.toContain("private-image-bytes");
    expect(stored).not.toContain("private-document-bytes");
    restartComposer();
    expect(draftText()).toBe("unsent recovery text\n한국어");
    expect(document.body.querySelectorAll("img")).toHaveLength(0);
    expect(document.body.textContent).not.toContain("private.pdf");
  });

  it("clears sent or discarded text before a new process can recover it", async () => {
    seed("ready"); renderComposer();
    typeDraft("send only once");
    const send = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Send")!;
    await act(async () => send.click());
    expect(sendPrompt).toHaveBeenCalledWith(TAB, "send only once", "prompt", [], [], { annotations: [], references: [], artifactReferences: [], refreshes: [] });
    expect(loadAndroidDraft(TAB)).toBe("");
    restartComposer();
    expect(draftText()).toBe("");
    typeDraft("discard me");
    typeDraft("");
    restartComposer();
    expect(draftText()).toBe("");
  });

  it("recovers a rejected send's restored text", async () => {
    seed("ready"); renderComposer();
    typeDraft("rejected but not lost");
    sendPrompt.mockResolvedValueOnce(false);
    const send = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Send")!;
    await act(async () => send.click());
    restartComposer();
    expect(draftText()).toBe("rejected but not lost");
  });

  it("offers interrupted submission text for manual recovery without replaying it", async () => {
    seed("ready"); renderComposer();
    const handoff = Promise.withResolvers<boolean>();
    sendPrompt.mockReturnValueOnce(handoff.promise);
    typeDraft("delivery was not confirmed");
    const send = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Send")!;
    act(() => send.click());
    expect(draftText()).toBe("");
    restartComposer();
    expect(sendPrompt).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toContain("unconfirmed delivery");
    typeDraft("new draft");
    const recover = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Add unconfirmed text")!;
    act(() => recover.click());
    expect(draftText()).toBe("new draft\n\ndelivery was not confirmed");
    expect(sendPrompt).toHaveBeenCalledTimes(1);
    await act(async () => handoff.resolve(true));
    restartComposer();
    expect(draftText()).toBe("new draft\n\ndelivery was not confirmed");
  });

  it("an accepted handoff cannot delete a newer draft typed while waiting", async () => {
    seed("ready"); renderComposer();
    const handoff = Promise.withResolvers<boolean>();
    sendPrompt.mockReturnValueOnce(handoff.promise);
    typeDraft("accepted prompt");
    const send = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Send")!;
    act(() => send.click());
    typeDraft("new unsent draft");
    await act(async () => handoff.resolve(true));
    restartComposer();
    expect(draftText()).toBe("new unsent draft");
    expect(document.body.textContent).not.toContain("unconfirmed delivery");
  });

  it("keeps the mounted composer draft through native fold/rotation events", () => {
    let compact = true;
    const listeners = new Set<(event: MediaQueryListEvent) => void>();
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn(() => ({
        get matches() { return compact; },
        addEventListener: (_: string, listener: (event: MediaQueryListEvent) => void) => listeners.add(listener),
        removeEventListener: (_: string, listener: (event: MediaQueryListEvent) => void) => listeners.delete(listener),
      })),
    });
    seed("ready"); renderComposer();
    const input = typeDraft("keep writing while folding");
    act(() => {
      window.__ompAndroidViewport = { bookSplitX: 410.5 };
      window.dispatchEvent(new Event("omp-android-viewport"));
      window.dispatchEvent(new Event("resize"));
      compact = false;
      listeners.forEach((listener) => listener({ matches: false } as MediaQueryListEvent));
      window.__ompAndroidViewport = { bookSplitX: null };
      window.dispatchEvent(new Event("omp-android-viewport"));
    });
    expect(draftText()).toBe("keep writing while folding");
    act(() => {
      compact = true;
      listeners.forEach((listener) => listener({ matches: true } as MediaQueryListEvent));
    });
    expect(composerInput()).toBe(input);
    expect(draftText(input)).toBe("keep writing while folding");
  });

  it("does not recover Android drafts into an ordinary browser composer", () => {
    seed("ready"); renderComposer();
    typeDraft("Android only");
    delete window.__ompAndroidViewport;
    restartComposer();
    expect(draftText()).toBe("");
  });
});

describe("Composer auto thinking selector", () => {
  const asDesktop = (): void => {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    });
  };
  const seedEfforts = (sessionPatch: Record<string, unknown>): void => {
    seed("ready");
    useStore.setState((s) => ({
      rpc: {
        [TAB]: {
          ...s.rpc[TAB]!,
          model: { ...s.rpc[TAB]!.model!, thinking: { efforts: ["low", "medium", "xhigh"] } },
          session: { ...s.rpc[TAB]!.session, ...sessionPatch },
        },
      },
    }));
  };
  const segment = (): HTMLElement => {
    const found = pillSegment("thinking");
    expect(found).not.toBeNull();
    return found!;
  };
  // The slider's ticks live in the options popover's model section.
  const ladder = (): HTMLButtonElement[] => [
    ...document.body.querySelectorAll<HTMLButtonElement>('[role="group"][aria-label="Thinking"] button'),
  ];
  const autoSwitch = (): HTMLButtonElement =>
    document.body.querySelector<HTMLButtonElement>('button[role="switch"][aria-label="Auto"]')!;

  it("reads auto while the selector is configured, with the resolution in the tooltip", () => {
    asDesktop();
    seedEfforts({ thinkingLevel: "xhigh", thinkingConfigured: "auto" });
    renderComposer();
    expect(segment().textContent).toBe("Thinking: auto");
    expect(segment().title).toContain("this turn: xhigh");
  });

  it("reads the concrete level while the selector is null", () => {
    asDesktop();
    seedEfforts({ thinkingLevel: "medium", thinkingConfigured: null });
    renderComposer();
    expect(segment().textContent).toBe("Thinking: medium");
    expect(segment().title).toBe("");
  });

  it("offers every effort on the slider and an auto switch that dispatches level auto", async () => {
    asDesktop();
    seedEfforts({ thinkingLevel: "medium", thinkingConfigured: null });
    const setThinkingLevel = vi.fn(async () => {});
    useStore.setState({ setThinkingLevel });
    renderComposer();
    openOptions();
    expect(ladder().map((row) => row.textContent?.trim())).toEqual(["low", "medium", "xhigh"]);
    await act(async () => autoSwitch().click());
    expect(setThinkingLevel).toHaveBeenCalledWith(TAB, "auto");
  });

  it("checks auto, never highlights the drifting resolved row, and parks the handle on it", () => {
    asDesktop();
    seedEfforts({ thinkingLevel: "medium", thinkingConfigured: "auto" });
    renderComposer();
    openOptions();
    const rowBy = (label: string): HTMLButtonElement =>
      ladder().find((row) => row.textContent?.trim() === label)!;
    expect(autoSwitch().getAttribute("aria-checked")).toBe("true");
    expect(rowBy("medium").getAttribute("aria-pressed")).toBe("false");
    expect(document.body.querySelector("[data-thinking-thumb]")?.getAttribute("data-index")).toBe("1");
  });

  it("commits one level when a drag ends, not while it moves", async () => {
    asDesktop();
    seedEfforts({ thinkingLevel: "low", thinkingConfigured: null });
    const setThinkingLevel = vi.fn(async () => {});
    useStore.setState({ setThinkingLevel });
    renderComposer();
    openOptions();
    const track = document.body.querySelector<HTMLElement>("[data-thinking-track]")!;
    track.getBoundingClientRect = () => ({ left: 0, width: 200 }) as DOMRect;
    track.setPointerCapture = vi.fn();
    const fire = (type: string, clientX: number): void => {
      // jsdom lacks PointerEvent; React reads button/pointerId/clientX off a MouseEvent too.
      const event = new MouseEvent(type, { bubbles: true, button: 0, clientX });
      Object.defineProperty(event, "pointerId", { value: 1 });
      track.dispatchEvent(event);
    };
    await act(async () => fire("pointerdown", 0));
    await act(async () => fire("pointermove", 100));
    await act(async () => fire("pointermove", 200));
    expect(setThinkingLevel).not.toHaveBeenCalled();
    await act(async () => fire("pointerup", 200));
    expect(setThinkingLevel).toHaveBeenCalledTimes(1);
    expect(setThinkingLevel).toHaveBeenCalledWith(TAB, "xhigh");
  });

  it("turning auto off pins the resolved level", async () => {
    asDesktop();
    seedEfforts({ thinkingLevel: "medium", thinkingConfigured: "auto" });
    const setThinkingLevel = vi.fn(async () => {});
    useStore.setState({ setThinkingLevel });
    renderComposer();
    openOptions();
    await act(async () => autoSwitch().click());
    expect(setThinkingLevel).toHaveBeenCalledWith(TAB, "medium");
  });
});

describe("Composer fast mode row (issue #689)", () => {
  // The options pill is the non-compact surface: matches: false → desktop shell.
  const asDesktop = (): void => {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    });
  };
  const seedFast = (patch: {
    provider?: string;
    fastModeEnabled?: boolean;
    fastModeActive?: boolean;
    serviceTiers?: string[];
    serviceTier?: ServiceTier | null;
  }): void => {
    asDesktop();
    seed("ready");
    const { provider, serviceTiers, serviceTier, ...session } = patch;
    useStore.setState((s) => ({
      state: serviceTier === undefined ? s.state : {
        ...s.state!,
        projects: s.state!.projects.map((group) => ({
          ...group,
          sessions: group.sessions.map((record) =>
            record.tabId === TAB ? { ...record, serviceTier } : record,
          ),
        })),
      },
      rpc: {
        [TAB]: {
          ...s.rpc[TAB]!,
          model: {
            ...s.rpc[TAB]!.model!,
            ...(provider ? { provider } : {}),
            ...(serviceTiers ? { serviceTiers } : {}),
          },
          session: { ...s.rpc[TAB]!.session, ...session },
        },
      },
    }));
    renderComposer();
  };
  const fastSwitch = (): HTMLButtonElement | null =>
    document.body.querySelector<HTMLButtonElement>('button[role="switch"][aria-label="Fast mode"]');

  it("stays quiet on an unsupported model with no fast state", () => {
    seedFast({});
    expect(fastSwitch()).toBeNull();
  });

  it("joins the Model group on a family-backed model and enables on click", async () => {
    seedFast({ provider: "openai" });
    const button = fastSwitch();
    expect(button).not.toBeNull();
    expect(button!.dataset.tip).toBe("Fast mode off · click to enable priority serving");
    await act(async () => button!.click());
    expect(setFastMode).toHaveBeenCalledWith(TAB, true);
  });

  it("reads on for a quiet provider whose session has active tier state (arm 2)", () => {
    seedFast({ fastModeActive: true });
    expect(fastSwitch()!.dataset.tip).toBe("Fast mode active — priority serving live · click to turn off");
  });

  it("states the declined pair beside the switch", () => {
    seedFast({ provider: "openai", fastModeEnabled: true, fastModeActive: false });
    const button = fastSwitch()!;
    expect(button.dataset.tip).toBe("Fast mode enabled but the provider declined it · click to retry");
    expect(button.parentElement!.textContent).toContain("On — provider declined");
  });

  it("offers the off/priority/ultrafast choice on an ultrafast-capable model", () => {
    seedFast({
      serviceTiers: ["priority", "ultrafast"],
      serviceTier: "ultrafast",
      fastModeEnabled: true,
      fastModeActive: true,
    });
    const group = document.body.querySelector<HTMLElement>('[role="group"][aria-label="Fast mode"]');
    expect(group).not.toBeNull();
    expect(group!.querySelectorAll("button")).toHaveLength(3);
  });
});

describe("Composer relaunch handoff", () => {
  it("disables every process control while starting and restores them when ready", () => {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn(() => ({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    });
    seed("ready");
    renderComposer();
    typeDraft("send after restart");

    act(() => useStore.setState((state) => ({
      rpc: { ...state.rpc, [TAB]: { ...state.rpc[TAB]!, status: "starting" } },
    })));

    const input = composerInput();
    const buttons = [...document.body.querySelectorAll<HTMLButtonElement>("button")];
    const model = document.body.querySelector<HTMLButtonElement>('button[title="model-x"]')!;
    const advisor = buttons.find((button) => button.dataset.tip?.startsWith("advisor off"))!;
    const build = modeSegment("build");
    const plan = modeSegment("plan");
    const plus = plusTrigger();
    const send = buttons.find((button) => button.textContent?.trim() === "Send")!;
    const controls = [model, advisor, build, plan, plus, send];
    expect(controls.every((el) => el.disabled)).toBe(true);
    expect(input.getAttribute("aria-disabled")).toBe("true");
    // The pill stays usable: the branch chip's git menu works on an unavailable session.
    expect(optionsTrigger().disabled).toBe(false);

    act(() => useStore.setState((state) => ({
      rpc: { ...state.rpc, [TAB]: { ...state.rpc[TAB]!, status: "ready" } },
    })));
    expect(controls.every((el) => !el.disabled)).toBe(true);
    expect(input.getAttribute("aria-disabled")).not.toBe("true");
  });
});

describe("Composer advisor model palette", () => {
  it("opens on Favorites and resets to the configured advisor through the restart path", async () => {
    const ADVISOR = { id: "advisor-a", name: "Advisor A", provider: "p" };
    const DEFAULT = { id: "default", name: "Default Advisor", provider: "q" };
    seed("ready");
    useStore.setState((s) => ({
      state: {
        ...s.state!,
        projects: s.state!.projects.map((group) => ({
          ...group,
          project: { ...group.project, defaultAdvisorModel: "q/default" },
          sessions: group.sessions.map((session) =>
            session.tabId === TAB
              ? { ...session, advisor: true, advisorModel: "p/advisor-a" }
              : session,
          ),
        })),
      },
      advisorDefaults: { "/p": { enabled: true, model: "q/default" } },
      rpc: {
        ...s.rpc,
        [TAB]: { ...s.rpc[TAB]!, availableModels: [ADVISOR, DEFAULT] },
      },
    }));
    renderComposer();
    act(() => document.body.querySelector<HTMLButtonElement>('button[data-tip="Prompt options"]')!.click());
    const advisorButton = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === "Advisor A",
    )!;
    await act(async () => advisorButton.click());

    const overlays = document.body.querySelectorAll<HTMLElement>("[data-overlay-root]");
    const palette = overlays[overlays.length - 1]!;
    expect(palette.querySelector<HTMLButtonElement>('button[title="Favorites"]')!.getAttribute("aria-selected")).toBe("true");
    expect(palette.querySelector<HTMLButtonElement>('button[title="p"]')!.getAttribute("aria-selected")).toBe("false");
    await act(async () => palette.querySelector<HTMLButtonElement>('button[title="p"]')!.click());
    expect(palette.textContent).toContain("Use omp's configured advisor");
    expect(palette.textContent).toContain("picking one restarts this session and resumes it");
    expect(palette.textContent).toContain("Project default:");
    expect(palette.textContent).toContain("q/default");
    const advisorRow = [...palette.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.includes("Advisor A"),
    )!;
    act(() => advisorRow.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
    const setDefault = [...palette.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === "Set as default",
    )!;
    await act(async () => setDefault.click());
    expect(backendMock.setProjectDefaultAdvisorModel).toHaveBeenCalledWith(
      "/p",
      "p/advisor-a",
    );

    const configured = [...palette.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.includes("Use omp's configured advisor"),
    )!;
    await act(async () => configured.click());
    expect(backendMock.setSessionAdvisor).toHaveBeenCalledWith(TAB, true, null);
  });
});

describe("RpcTab failure presentation", () => {
  it("shows one canonical timeout banner and dismisses it locally", () => {
    seed("ready");
    const failure = {
      message: 'RPC command "prompt" timed out after its 30.0s response budget',
      kind: "command" as const,
      fatal: false,
      command: "prompt",
      timeoutMs: 30_000,
      sessionStatus: "ready" as const,
      liveState: "live" as const,
      recovery:
        "Prompt-like commands may still complete in the live session. Refresh state before continuing; resending can duplicate work.",
    };
    useStore.setState((s) => ({
      rpc: { ...s.rpc, [TAB]: { ...s.rpc[TAB]!, failure } },
    }));
    renderRpcTab();

    expect(document.body.textContent!.split(failure.message).length - 1).toBe(1);
    expect(document.body.textContent).toContain("resending can duplicate work");
    expect([...document.body.querySelectorAll("button")].map((button) => button.textContent?.trim())).toEqual(
      expect.arrayContaining(["Copy", "Refresh state", "Dismiss"]),
    );

    const dismiss = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === "Dismiss",
    )!;
    act(() => dismiss.click());
    expect(document.body.textContent).not.toContain(failure.message);
    expect(useStore.getState().rpc[TAB]!.failure).toBe(failure);

    act(() => useStore.setState((s) => ({
      rpc: { ...s.rpc, [TAB]: { ...s.rpc[TAB]!, failure: { ...failure } } },
    })));
    expect(document.body.textContent).toContain(failure.message);
  });

  it("offers retry boot rather than nonfatal recovery actions for a boot failure", () => {
    seed("ready");
    useStore.setState((s) => ({
      rpc: {
        ...s.rpc,
        [TAB]: {
          ...s.rpc[TAB]!,
          status: "error",
          failure: {
            message: "RPC boot failed",
            kind: "boot",
            fatal: true,
            recovery: "Retry boot to reconnect to the live session.",
          },
        },
      },
    }));
    renderRpcTab();

    const actions = [...document.body.querySelectorAll("button")].map((button) => button.textContent?.trim());
    expect(actions).toEqual(expect.arrayContaining(["Copy", "Retry boot"]));
    expect(actions).not.toContain("Refresh state");
    expect(actions).not.toContain("Dismiss");
  });
});

describe("Composer attachment picker", () => {
  it("exposes a compact, multi-image picker control with a 44px hit target", () => {
    seed("ready"); renderComposer();
    const input = imagePicker();
    const button = document.body.querySelector<HTMLButtonElement>('button[data-tip="Attach files"]')!;
    const click = vi.spyOn(input, "click");

    expect(input.accept).toBe(clipboardImageMock.DOCUMENT_ACCEPT);
    expect(input.multiple).toBe(true);
    expect(input.classList.contains("sr-only")).toBe(true);
    expect(button.classList.contains("min-h-11")).toBe(true);
    expect(button.classList.contains("min-w-11")).toBe(true);
    act(() => button.click());
    expect(click).toHaveBeenCalledOnce();
  });

  it("appends multiple picker images to the send payload in order", async () => {
    clipboardImageMock.readImageFiles.mockResolvedValueOnce({
      images: [IMAGE_ONE, IMAGE_TWO],
      rejected: [],
    });
    seed("ready"); renderComposer();
    const first = new File(["one"], "one.png", { type: "image/png" });
    const second = new File(["two"], "two.jpg", { type: "image/jpeg" });

    await act(async () => {
      choose(imagePicker(), [first, second], "chosen-images");
      await Promise.resolve();
    });
    typeDraft("compare these");
    await act(async () => {
      [...document.body.querySelectorAll<HTMLButtonElement>("button")]
        .find((button) => button.textContent === "Send")!
        .click();
    });

    expect(clipboardImageMock.readImageFiles).toHaveBeenCalledWith([first, second]);
    expect(sendPrompt).toHaveBeenCalledWith(TAB, "compare these", "prompt", [IMAGE_ONE, IMAGE_TWO], [], { annotations: [], references: [], artifactReferences: [], refreshes: [] });
  });

  it("resets the input immediately so the same image can be selected again", async () => {
    clipboardImageMock.readImageFiles
      .mockResolvedValueOnce({ images: [IMAGE_ONE], rejected: [] })
      .mockResolvedValueOnce({ images: [IMAGE_ONE], rejected: [] });
    seed("ready"); renderComposer();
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
    expect(document.body.querySelectorAll('img[alt^="Attachment "]')).toHaveLength(2);
  });

  it("shows picker rejections without adding an image payload", async () => {
    clipboardImageMock.readImageFiles.mockResolvedValueOnce({
      images: [],
      rejected: ["broken.png could not be read"],
    });
    seed("ready"); renderComposer();
    const broken = new File(["broken"], "broken.png", { type: "image/png" });

    await act(async () => {
      choose(imagePicker(), [broken], "rejected-selection");
      await Promise.resolve();
    });
    expect(imagePicker().value).toBe("");
    expect(document.body.textContent).toContain("broken.png could not be read");

    typeDraft("continue without it");
    await act(async () => {
      [...document.body.querySelectorAll<HTMLButtonElement>("button")]
        .find((button) => button.textContent === "Send")!
        .click();
    });
    expect(sendPrompt).toHaveBeenCalledWith(TAB, "continue without it", "prompt", [], [], { annotations: [], references: [], artifactReferences: [], refreshes: [] });
  });

});

describe("Composer sketches (issue #1946)", () => {
  const buttonByText = (text: string): HTMLButtonElement =>
    [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === text)!;
  const attach = (): void => {
    act(() => {
      useStore.getState().queueComposerAttachment(TAB, IMAGE_ONE, "");
      useStore.getState().queueComposerAttachment(TAB, IMAGE_TWO, "");
    });
  };
  const sentWith = (images: unknown[]): void => {
    expect(sendPrompt).toHaveBeenCalledExactlyOnceWith(TAB, "look here", "prompt", images, [], { annotations: [], references: [], artifactReferences: [], refreshes: [] });
  };

  it("saving a marked-up thumbnail via queueComposerReplacement replaces that image in the sent prompt", async () => {
    seed("ready"); renderComposer();
    attach();
    act(() => {
      useStore.getState().queueComposerReplacement(TAB, IMAGE_ONE, SKETCHED);
    });

    typeDraft("look here");
    await act(async () => buttonByText("Send").click());
    sentWith([SKETCHED, IMAGE_TWO]);
  });

  it("opens the unified canvas from the + menu without toggling off", async () => {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    });
    seed("ready"); renderComposer();
    attach();
    openPlus();
    act(() => [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
      .find((item) => item.textContent === "Open canvas")!.click());
    expect(useStore.getState().canvasByTab[TAB]?.layout).toBe("beside");
    act(() => {
      useStore.getState().queueComposerAttachment(TAB, SKETCHED, "");
    });

    const input = typeDraft("look here");
    await act(async () => { press(input, "Enter"); });
    sentWith([IMAGE_ONE, IMAGE_TWO, SKETCHED]);
  });

  it("opens the unified canvas from the compact options sheet and dismisses the sheet", () => {
    seed("ready"); renderComposer();
    act(() => optionsTrigger().focus());
    openOptions();
    act(() => buttonByText("Open canvas").click());
    expect(document.body.querySelector('[role="dialog"][aria-label="Prompt options"]')).toBeNull();
    expect(useStore.getState().canvasByTab[TAB]?.layout).toBe("beside");
  });
});

describe("Composer clipboard paste", () => {
  // Chromium targets paste at the caret's line, not CodeMirror's content root.
  function pasteIntoLine(clipboardData: Partial<DataTransfer>): Event {
    const line = composerInput().querySelector<HTMLElement>(".cm-line")!;
    // jsdom has no ClipboardEvent constructor; React only needs the type and clipboardData.
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: clipboardData });
    line.dispatchEvent(event);
    return event;
  }

  it("attaches a clipboard image pasted at the caret's line", async () => {
    clipboardImageMock.hasClipboardImage.mockReturnValue(true);
    clipboardImageMock.readClipboardImages.mockResolvedValueOnce({ images: [IMAGE_ONE], rejected: [] });
    seed("ready"); renderComposer();
    const clipboardData = { types: ["Files"], items: [], files: [], getData: () => "" } as unknown as DataTransfer;

    await act(async () => {
      pasteIntoLine(clipboardData);
      await Promise.resolve();
    });

    expect(clipboardImageMock.readClipboardImages).toHaveBeenCalledWith(clipboardData);
    expect(document.body.querySelectorAll('img[alt^="Attachment "]')).toHaveLength(1);

    typeDraft("look");
    await act(async () => {
      [...document.body.querySelectorAll<HTMLButtonElement>("button")]
        .find((button) => button.textContent === "Send")!
        .click();
    });
    expect(sendPrompt).toHaveBeenCalledWith(TAB, "look", "prompt", [IMAGE_ONE], [], { annotations: [], references: [], artifactReferences: [], refreshes: [] });
  });
});

describe("Composer file drop (issue #1310)", () => {
  const VIDEO_DOC = { type: "document" as const, name: "clip.mp4", mimeType: "video/mp4", data: "bXA0" };

  it("routes an OS file drop through the picker's readers and shows the video chip with its size", async () => {
    const file = new File(["clip"], "clip.mp4", { type: "video/mp4" });
    clipboardImageMock.readDocumentFiles.mockResolvedValueOnce({ documents: [VIDEO_DOC], rejected: [] });
    seed("ready"); renderComposer();
    const target = composerInput().closest<HTMLElement>(".shrink-0")!;
    const transfer = { types: ["Files"], files: [file], getData: () => "", dropEffect: "none" };
    const drop = new Event("drop", { bubbles: true, cancelable: true });
    Object.assign(drop, { dataTransfer: transfer });
    await act(async () => {
      target.dispatchEvent(drop);
      await Promise.resolve();
    });

    expect(clipboardImageMock.readDocumentFiles).toHaveBeenCalledWith([file]);
    expect(clipboardImageMock.readImageFiles).toHaveBeenCalledWith([file]);
    expect(document.body.textContent).toContain("clip.mp4");
    // 4 base64 chars → 3 decoded bytes shown next to the name.
    expect(document.body.textContent).toContain("3B");

    const remove = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.getAttribute("aria-label") === "Remove document 1",
    );
    expect(remove).toBeDefined();
    act(() => remove!.click());
    expect(document.body.textContent).not.toContain("clip.mp4");
  });

  it("surfaces a reader rejection from a dropped file without adding a chip", async () => {
    const file = new File(["huge"], "huge.mp4", { type: "video/mp4" });
    clipboardImageMock.readDocumentFiles.mockResolvedValueOnce({
      documents: [],
      rejected: ["huge.mp4 is 260.0 MB — over the 20 MB document limit"],
    });
    seed("ready"); renderComposer();
    const target = composerInput().closest<HTMLElement>(".shrink-0")!;
    const transfer = { types: ["Files"], files: [file], getData: () => "", dropEffect: "none" };
    const drop = new Event("drop", { bubbles: true, cancelable: true });
    Object.assign(drop, { dataTransfer: transfer });
    await act(async () => {
      target.dispatchEvent(drop);
      await Promise.resolve();
    });

    expect(document.body.textContent).toContain("huge.mp4 is 260.0 MB");
    expect([...document.body.querySelectorAll<HTMLButtonElement>("button")].some(
      (button) => button.getAttribute("aria-label") === "remove document 1",
    )).toBe(false);
  });
});

describe("Composer annotation chips (issue #983)", () => {
  const ANNOTATION = { quote: "the retry loop never backs off", comment: "add jitter here" };
  const sendButton = (): HTMLButtonElement =>
    [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Send")!;
  const chipGroup = (): HTMLElement | null =>
    document.body.querySelector<HTMLElement>('[role="group"][aria-label="Annotations"]');

  it("sends a queued annotation alone and returns it to the draft when the prompt is rejected", async () => {
    seed("ready"); renderComposer();
    act(() => useStore.getState().queueComposerAnnotations(TAB, [ANNOTATION]));
    expect(chipGroup()?.textContent).toContain("the retry loop never backs off");
    // An annotation with no typed words is a whole prompt.
    expect(sendButton().disabled).toBe(false);

    sendPrompt.mockResolvedValueOnce(false);
    await act(async () => sendButton().click());
    expect(sendPrompt).toHaveBeenCalledWith(TAB, "", "prompt", [], [], { annotations: [ANNOTATION], references: [], artifactReferences: [], refreshes: [] });
    // Rejected: the chip comes back for another try.
    expect(chipGroup()?.textContent).toContain("add jitter here");

    await act(async () => sendButton().click());
    expect(sendPrompt).toHaveBeenLastCalledWith(TAB, "", "prompt", [], [], { annotations: [ANNOTATION], references: [], artifactReferences: [], refreshes: [] });
    expect(chipGroup()).toBeNull();
  });

  it("keeps annotation chips through a slash command", async () => {
    seed("ready"); renderComposer();
    act(() => useStore.getState().queueComposerAnnotations(TAB, [ANNOTATION]));
    useStore.setState({ runSlashCommand });
    const box = typeDraft("/compact");
    await act(async () => { press(box, "Enter"); });
    expect(runSlashCommand).toHaveBeenCalledWith(TAB, "/compact");
    expect(chipGroup()?.textContent).toContain("add jitter here");
  });
});

describe("Composer session references (issue #984)", () => {
  const REF = { sessionId: "s-other", title: "Deploy fix", machine: "box", path: "/s/other.jsonl", instanceId: null };
  const OTHER = "tab-other";
  const referenceGroup = (): HTMLElement | null =>
    document.body.querySelector<HTMLElement>('[role="group"][aria-label="Session references"]');
  const sendButton = (): HTMLButtonElement =>
    [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Send")!;
  const withOther = (): void => {
    const project = state.projects[0]!;
    const other = { ...project.sessions[0]!, tabId: OTHER, sessionId: "s-other", title: "Deploy fix", cachedModified: "u", live: "dormant" as const };
    useStore.setState({ state: { ...state, projects: [{ ...project, sessions: [...project.sessions, other] }] } });
  };

  it("hands a dropped sidebar row to the store and sends the resulting chip", async () => {
    seed("ready");
    const referenceSession = vi.fn(async () => {});
    useStore.setState({ referenceSession });
    renderComposer();
    const target = composerInput().closest<HTMLElement>(".shrink-0")!;
    const data = new Map<string, string>([[SESSION_DRAG_MIME, OTHER]]);
    const transfer = { types: [...data.keys()], getData: (k: string) => data.get(k) ?? "", dropEffect: "none" };
    const drop = new Event("drop", { bubbles: true, cancelable: true });
    Object.assign(drop, { dataTransfer: transfer });
    act(() => target.dispatchEvent(drop));
    expect(referenceSession).toHaveBeenCalledWith(TAB, OTHER);

    // The store's resolve queues the chip; a reference alone is a whole prompt.
    act(() => useStore.getState().queueComposerReferences(TAB, [REF]));
    expect(referenceGroup()?.textContent).toContain("Deploy fix");
    await act(async () => sendButton().click());
    expect(sendPrompt).toHaveBeenCalledWith(TAB, "", "prompt", [], [], { annotations: [], references: [REF], artifactReferences: [], refreshes: [] });
    expect(referenceGroup()).toBeNull();
  });

  it("accepts a row drag whose allowed operation arrives as copy (Wayland)", () => {
    seed("ready");
    renderComposer();
    const target = composerInput().closest<HTMLElement>(".shrink-0")!;
    // Chromium on Wayland reports any in-window drag as effectAllowed "copy";
    // a dropEffect the source does not allow makes Blink skip the drop event.
    const transfer = { types: [SESSION_DRAG_MIME], effectAllowed: "copy", dropEffect: "none", getData: () => "" };
    const over = new Event("dragover", { bubbles: true, cancelable: true });
    Object.assign(over, { dataTransfer: transfer });
    act(() => target.dispatchEvent(over));
    expect(over.defaultPrevented).toBe(true);
    expect(transfer.dropEffect).toBe("copy");
    expect(target.dataset.sessionDrop).toBe("over");
  });

  it("lists other sessions in the @-palette, never itself, and swaps the @-word for a reference", async () => {
    seed("ready");
    withOther();
    const referenceSession = vi.fn(async () => {});
    useStore.setState({ referenceSession });
    renderComposer();
    typeDraft("compare @dep");
    await act(async () => {});
    const rows = [...document.body.querySelectorAll<HTMLButtonElement>("[data-mention-session]")];
    expect(rows.map((row) => row.dataset.mentionSession)).toEqual([OTHER]);
    act(() => rows[0]!.click());
    expect(referenceSession).toHaveBeenCalledWith(TAB, OTHER);
    expect(draftText()).toBe("compare ");
  });
});

describe("Composer draft stash (issue #989)", () => {
  const ANNOTATION = { quote: "the parser drops CRLF", comment: "fix this first" };
  const DOC = { type: "document" as const, name: "spec.pdf", mimeType: "application/pdf", path: "/tmp/omp-ui-attach/a.pdf" };
  const chord = (target: HTMLElement): void => {
    act(() => target.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true, altKey: true, bubbles: true, cancelable: true })));
  };
  const stashRows = (): HTMLElement[] => [...document.body.querySelectorAll<HTMLElement>('[data-stash-palette] [role="option"]')];

  it("parks the whole draft, re-captures a path-only document as bytes, and applies it back", async () => {
    seed("ready");
    useStore.setState({ activeTabId: TAB });
    renderComposer();
    act(() => useStore.getState().queueComposerDocument(TAB, DOC, ""));
    act(() => useStore.getState().queueComposerAnnotations(TAB, [ANNOTATION]));
    const box = typeDraft("half-written prompt");
    await act(async () => chord(box));
    expect(backendMock.readDocument).toHaveBeenCalledWith(TAB, DOC.path);
    expect(draftText(box)).toBe("");
    expect(document.body.textContent).not.toContain("spec.pdf");

    // An empty composer opens the picker instead of stashing nothing.
    chord(box);
    expect(stashRows()).toHaveLength(1);
    expect(stashRows()[0]!.textContent).toContain("half-written prompt");
    expect(stashRows()[0]!.textContent).toContain("+2");

    await act(async () => { press(box, "Enter"); });
    expect(document.body.querySelector("[data-stash-palette]")).toBeNull();
    expect(draftText(box)).toBe("half-written prompt");
    expect(document.body.textContent).toContain("spec.pdf");

    // The applied document carries bytes, so it materializes on this tab's host at send.
    await act(async () => { press(box, "Enter"); });
    expect(backendMock.attachDocument).toHaveBeenCalledWith(TAB, [
      { type: "document", name: "spec.pdf", mimeType: "application/pdf", data: "UERGLWJ5dGVz" },
    ]);
    chord(box);
    expect(stashRows()).toHaveLength(0);
  });

  it("keeps the draft when its document can no longer be read", async () => {
    seed("ready");
    useStore.setState({ activeTabId: TAB });
    renderComposer();
    backendMock.readDocument.mockRejectedValueOnce(new Error("document not found: /tmp/omp-ui-attach/a.pdf"));
    act(() => useStore.getState().queueComposerDocument(TAB, DOC, ""));
    const box = typeDraft("keep me");
    await act(async () => chord(box));
    expect(draftText(box)).toBe("keep me");
    expect(document.body.textContent).toContain("spec.pdf");
    expect(document.body.textContent).toContain("could not stash the draft: document not found");
  });
});

describe("Composer action row overflow", () => {
  it("compresses the options pill and keeps running actions whole", () => {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    });
    seed("running");
    useStore.setState((s) => ({
      state: {
        ...s.state!,
        projects: s.state!.projects.map((group) => ({
          ...group,
          sessions: group.sessions.map((session) =>
            session.tabId === TAB
              ? { ...session, advisor: true, advisorModel: "p/advisor-model" }
              : session,
          ),
        })),
      },
      rpc: {
        ...s.rpc,
        [TAB]: {
          ...s.rpc[TAB]!,
          model: { id: "model-x", name: "An unreasonably long model display name", provider: "test", input: ["text"], contextWindow: 1000 },
          availableModels: [{ id: "model-x", name: "An unreasonably long model display name", provider: "test", input: ["text"], contextWindow: 1000 }],
        },
      },
    }));
    renderComposer();

    const pill = optionsTrigger();
    expect(pill.classList.contains("shrink")).toBe(true);
    expect(pill.classList.contains("min-w-0")).toBe(true);
    const model = pillSegment("model")!;
    expect(model.classList.contains("truncate")).toBe(true);
    expect(model.classList.contains("min-w-0")).toBe(true);
    expect(pill.parentElement!.classList.contains("shrink")).toBe(true);

    const steer = document.querySelector<HTMLButtonElement>('button[data-tip^="Inject this"]')!;
    expect(steer.parentElement!.classList.contains("shrink-0")).toBe(true);
    const stop = document.querySelector<HTMLButtonElement>('button[data-tip^="Stop the turn"]')!;
    expect(stop.classList.contains("shrink-0")).toBe(true);
  });
});

describe("Composer dictation (issue #647)", () => {
  class PullStub {
    onaudioprocess: ((e: { inputBuffer: { getChannelData: () => Float32Array } }) => void) | null =
      null;
    disconnect = vi.fn();
    connect = vi.fn();
    fire(chunk: Float32Array): void {
      this.onaudioprocess?.({ inputBuffer: { getChannelData: () => chunk } });
    }
  }
  const node = () => ({ gain: { value: 1 }, connect: vi.fn(), disconnect: vi.fn() });
  let pull: PullStub;
  let closeCalls: number;
  let stopTrack: Mock;
  let getUserMediaMock: Mock;

  class CtxStub {
    sampleRate = 48_000;
    destination = node();
    constructor() {
      pull = new PullStub();
    }
    createMediaStreamSource = () => node();
    createGain = () => node();
    createScriptProcessor = () => pull;
    close = () => {
      closeCalls += 1;
      return Promise.resolve();
    };
  }

  beforeEach(() => {
    // The live-gate tests in this describe need a client that can open a
    // call peer (#968); without one the capsule stays hidden.
    peerMocks.available = true;
    closeCalls = 0;
    stopTrack = vi.fn();
    vi.stubGlobal("AudioContext", CtxStub);
    getUserMediaMock = vi.fn(async () => ({ getTracks: () => [{ stop: stopTrack }] }));
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: getUserMediaMock },
    });
    vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
  });

  afterEach(() => {
    peerMocks.available = false;
    vi.unstubAllGlobals();
    Reflect.deleteProperty(navigator, "mediaDevices");
  });

  const micButton = (): HTMLButtonElement | undefined =>
    [...document.body.querySelectorAll<HTMLButtonElement>("button")]
      .find((b) => b.getAttribute("aria-label")?.startsWith("Dictate a message"));

  function enableVoice(): void {
    useStore.setState((s) => ({ state: { ...s.state!, voiceInputEnabled: true }, activeTabId: TAB }));
  }

  async function settle(): Promise<void> {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  function stopButton(): HTMLButtonElement | undefined {
    return [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.getAttribute("aria-label")?.startsWith("Recording"),
    );
  }

  it("hides the mic button while Voice input is off", () => {
    seed("ready");
    renderComposer();
    expect(micButton()).toBeUndefined();
    expect(backendMock.transcribeAudio).not.toHaveBeenCalled();
  });

  it("inserts a transcript at the caret without submitting", async () => {
    seed("ready");
    enableVoice();
    renderComposer();
    const input = typeDraft("hello  world");
    selectDraft(input, 6); // the gap between the words
    const mic = micButton();
    expect(mic).toBeDefined();
    await act(async () => mic!.click());
    await settle();
    expect(stopButton()?.getAttribute("aria-pressed")).toBe("true");
    pull.fire(new Float32Array(48_000).fill(0.2));
    await act(async () => stopButton()!.click());
    await settle(); await settle();
    expect(backendMock.transcribeAudio).toHaveBeenCalledTimes(1);
    expect(sendPrompt).not.toHaveBeenCalled();
    // Joined with spaces against non-space neighbours: "hello dictated words world".
    expect(draftText(input)).toBe("hello dictated words world");
  });

  it("Escape while recording cancels instead of aborting the turn", async () => {
    seed("running");
    enableVoice();
    renderComposer();
    await act(async () => micButton()!.click());
    await settle();
    pull.fire(new Float32Array(48_000).fill(0.2));
    const input = composerInput();
    press(input, "Escape");
    await settle();
    expect(abortAgent).not.toHaveBeenCalled();
    expect(backendMock.transcribeAudio).not.toHaveBeenCalled();
    expect(stopTrack).toHaveBeenCalledTimes(1);
    expect(closeCalls).toBe(1);
  });

  it("a silent take never reaches the provider", async () => {
    seed("ready");
    enableVoice();
    renderComposer();
    await act(async () => micButton()!.click());
    await settle();
    pull.fire(new Float32Array(48_000));
    await act(async () => stopButton()!.click());
    await settle();
    expect(backendMock.transcribeAudio).not.toHaveBeenCalled();
    expect(draftText()).toBe("");
  });

  function pushKey(
    target: EventTarget,
    type: "keydown" | "keyup",
    init: KeyboardEventInit = {},
  ): void {
    act(() =>
      target.dispatchEvent(
        new KeyboardEvent(type, { key: "r", bubbles: true, cancelable: true, ...init }),
      ),
    );
  }

  /** Focus off the composer so bare `r` belongs to the window, not a field. */
  function unfocus(): void {
    act(() => composerInput().blur());
  }

  it("hold R on the window records, release R transcribes at the caret (#707)", async () => {
    seed("ready");
    enableVoice();
    renderComposer();
    const input = typeDraft("hello  world");
    selectDraft(input, 6);
    unfocus();
    pushKey(document.body, "keydown");
    await settle();
    expect(getUserMediaMock).toHaveBeenCalledTimes(1);
    const stop = stopButton();
    expect(stop?.getAttribute("aria-pressed")).toBe("true");
    expect(stop?.classList.contains("text-rose")).toBe(true);
    pull.fire(new Float32Array(48_000).fill(0.2));
    pushKey(document.body, "keyup");
    await settle(); await settle();
    expect(backendMock.transcribeAudio).toHaveBeenCalledTimes(1);
    expect(sendPrompt).not.toHaveBeenCalled();
    expect(draftText(input)).toBe("hello dictated words world");
    // The red paint leaves with the live phase.
    expect(micButton()?.classList.contains("text-rose")).toBe(false);
  });

  it("live phrases land at the caret while R is held, focus stays off the draft until release (#746)", async () => {
    seed("ready");
    enableVoice();
    renderComposer();
    const input = typeDraft("hello  world");
    selectDraft(input, 6);
    unfocus();
    pushKey(document.body, "keydown");
    await settle();
    backendMock.transcribeAudio
      .mockResolvedValueOnce({ text: "first" })
      .mockResolvedValueOnce({ text: "second" });
    pull.fire(new Float32Array(48_000).fill(0.2));
    pull.fire(new Float32Array(33_600));
    pull.fire(new Float32Array(48_000).fill(0.2));
    pull.fire(new Float32Array(33_600));
    for (let i = 0; i < 5; i += 1) await settle();
    // Both replies settle back to back: the second must read the first's draft.
    expect(draftText(input)).toBe("hello first second world");
    expect(stopButton()?.getAttribute("aria-pressed")).toBe("true");
    expect(document.activeElement).not.toBe(input);
    pushKey(document.body, "keyup");
    for (let i = 0; i < 5; i += 1) await settle();
    expect(document.activeElement).toBe(input);
    expect(sendPrompt).not.toHaveBeenCalled();
  });

  it("R while the composer input is focused stays typing, never records (#707)", async () => {
    seed("ready");
    enableVoice();
    renderComposer();
    const input = composerInput();
    pushKey(input, "keydown");
    await settle();
    expect(getUserMediaMock).not.toHaveBeenCalled();
    expect(backendMock.transcribeAudio).not.toHaveBeenCalled();
    expect(stopButton()).toBeUndefined();
  });

  it("a backgrounded tab's composer ignores R (#707)", async () => {
    seed("ready");
    enableVoice();
    renderComposer();
    useStore.setState({ activeTabId: "another-tab" });
    unfocus();
    pushKey(document.body, "keydown");
    await settle();
    expect(getUserMediaMock).not.toHaveBeenCalled();
    expect(stopButton()).toBeUndefined();
  });

  it("auto-repeat keydowns neither restart nor stop the take (#707)", async () => {
    seed("ready");
    enableVoice();
    renderComposer();
    unfocus();
    pushKey(document.body, "keydown");
    await settle();
    pushKey(document.body, "keydown", { repeat: true });
    await settle();
    expect(getUserMediaMock).toHaveBeenCalledTimes(1);
    expect(backendMock.transcribeAudio).not.toHaveBeenCalled();
    expect(stopButton()?.getAttribute("aria-pressed")).toBe("true");
    pull.fire(new Float32Array(48_000).fill(0.2));
    pushKey(document.body, "keyup");
    await settle(); await settle();
    expect(backendMock.transcribeAudio).toHaveBeenCalledTimes(1);
  });

  it("Escape on the window mid-take discards without transcribing (#707)", async () => {
    seed("running");
    enableVoice();
    renderComposer();
    unfocus();
    pushKey(document.body, "keydown");
    await settle();
    pull.fire(new Float32Array(48_000).fill(0.2));
    act(() =>
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      ),
    );
    await settle();
    expect(backendMock.transcribeAudio).not.toHaveBeenCalled();
    expect(abortAgent).not.toHaveBeenCalled();
    expect(micButton()).toBeDefined();
    expect(stopButton()).toBeUndefined();
  });

  /** Flips the shell out of compact so the desktop action row renders. */
  function desktopRow(): void {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    });
  }

  function seedLiveCapable(live: RpcTabState["live"] = null): void {
    useStore.setState((s) => ({
      rpc: {
        ...s.rpc,
        [TAB]: {
          ...s.rpc[TAB]!,
          capabilities: { ...gateSnapshot([]), ompVersion: "18.14.0" },
          live,
        },
      },
    }));
  }

  it("native live support replaces the mic with the live capsule in the mic's slot (#805)", () => {
    desktopRow();
    seed("ready");
    enableVoice();
    seedLiveCapable();
    renderComposer();
    expect(micButton()).toBeUndefined();
    expect(
      [...document.body.querySelectorAll<HTMLButtonElement>("button")].some(
        (b) => b.getAttribute("aria-label") === "Start live voice",
      ),
    ).toBe(true);
  });

  it("push-to-talk r opens no capture while a live session holds the microphone (#805)", async () => {
    seed("ready");
    enableVoice();
    seedLiveCapable({ ended: false, phase: "listening", levels: null, turns: [], error: null, connectionId: null });
    renderComposer();
    unfocus();
    pushKey(document.body, "keydown");
    await settle();
    expect(getUserMediaMock).not.toHaveBeenCalled();
    expect(backendMock.transcribeAudio).not.toHaveBeenCalled();
    pushKey(document.body, "keyup");
    await settle();
    expect(backendMock.transcribeAudio).not.toHaveBeenCalled();
  });

  const liveCapsule = (): HTMLButtonElement | undefined =>
    [...document.body.querySelectorAll<HTMLButtonElement>("button")]
      .find((b) => b.getAttribute("aria-label") === "Start live voice");

  const sentLiveStart = (): boolean =>
    backendMock.rpcSend.mock.calls
      .map((call) => call[1] as Record<string, unknown>)
      .some((frame) => frame.type === "live_connect");

  it("a client that cannot open a peer hides the capsule and keeps the dictation mic (#968)", async () => {
    // A non-secure http://<lan-ip> origin: no mediaDevices, no call.
    peerMocks.available = false;
    try {
      desktopRow();
      seed("ready");
      enableVoice();
      seedLiveCapable();
      renderComposer();
      expect(liveCapsule()).toBeUndefined();
      expect(micButton()).toBeDefined();
      // The store guard makes even a stray dispatch impossible: the mic
      // slot records dictation, and no live_connect ever reaches omp.
      await act(async () => micButton()!.click());
      await settle();
      expect(sentLiveStart()).toBe(false);
    } finally {
      peerMocks.available = true;
    }
  });

  it("a joined remote-instance tab offers the capsule: the peer runs on this client (#968)", () => {
    desktopRow();
    seed("ready");
    // The session record moves under the joined instance's projects
    // (fixtures.ts remoteOwnedState; ownerIndex gives instanceId = "inst-1").
    useStore.setState({ state: remoteOwnedState(TAB, "inst-1") });
    seedLiveCapable();
    enableVoice();
    renderComposer();
    expect(liveCapsule()).toBeDefined();
    expect(micButton()).toBeUndefined();
  });
});

describe("Composer focus treatment", () => {
  it("focuses the input on mount so a new session is ready to type", () => {
    seed("ready");
    renderComposer();
    expect(document.activeElement).toBe(composerInput());
  });


  function setStatus(status: "starting" | "ready" | "running"): void {
    act(() => seed(status));
  }

  it("focuses the box when a fresh session's boot clears its starting state (regression, #102)", () => {
    seed("starting");
    renderComposer();
    const box = composerInput();
    // Boot disables the box, so the mount-time focus is a no-op.
    expect(box.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).not.toBe(box);
    setStatus("ready");
    expect(box.getAttribute("aria-disabled")).not.toBe("true");
    expect(document.activeElement).toBe(box);
  });

  it("refocuses after the box is disabled mid-boot and re-enabled (case A)", () => {
    seed("ready");
    useStore.setState({ rpc: {} }); // record absent: the box mounts enabled
    renderComposer();
    const box = composerInput();
    expect(document.activeElement).toBe(box);
    setStatus("starting"); // bootRpcTab's synchronous patch disables the box
    expect(box.getAttribute("aria-disabled")).toBe("true");
    setStatus("ready");
    expect(document.activeElement).toBe(box);
  });

  it("does not steal focus on status churn that leaves the box usable", () => {
    seed("ready");
    renderComposer();
    const box = composerInput();
    expect(document.activeElement).toBe(box);
    // The compact shell's prompt-options control is the only action-row button
    // that survives the ready→running row swap with an empty draft — Send is
    // disabled without a draft and the running row replaces it.
    const options = document.body.querySelector<HTMLButtonElement>('button[data-tip="Prompt options"]')!;
    act(() => options.focus());
    expect(document.activeElement).toBe(options);
    setStatus("running"); // unavailable stays false: no re-arm
    expect(document.activeElement).toBe(options);
  });
});

describe("Composer BuildPlanControl", () => {
  const setPlanMode = vi.fn(async () => {});
  const runSlashCommand = vi.fn(async () => {});


  beforeEach(() => {
    // The suite-wide beforeEach forces the compact shell; these exercise the
    // desktop control row.
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    });
    useStore.setState({ setPlanMode, runSlashCommand });
  });

  it("selects Build and unselects Plan when plan mode is disabled", () => {
    seed("ready");
    useStore.setState({
      rpc: {
        [TAB]: {
          ...useStore.getState().rpc[TAB]!,
          plan: { enabled: false, planFilePath: null, planAbsPath: null, approved: false },
        },
      },
    });
    renderComposer();
    expect(modeSegment("build").getAttribute("aria-pressed")).toBe("true");
    expect(modeSegment("plan").getAttribute("aria-pressed")).toBe("false");
  });

  it("orders the safe default as Plan then Build (issue #141)", () => {
    seed("ready");
    renderComposer();
    expect(
      modeSegments().map((button) => button.textContent?.trim()),
    ).toEqual(["Plan", "Build"]);
  });

  it("mounts no mode control in a chat tab, which is Build-only (issue #894)", () => {
    seed("ready");
    useStore.setState((s) => {
      const record = { ...s.state!.projects[0]!.sessions[0]!, chat: true };
      return { state: { ...s.state!, projects: [], chats: [record] } };
    });
    renderComposer();
    expect(document.body.querySelector('[role="group"][aria-label="Session mode"]')).toBeNull();
    expect(pillSegment("mode")).toBeNull();
    expect(pillSegment("branch")).toBeNull();
  });

  it("puts a Build default first and accents alternate Plan when selected (issue #143)", () => {
    seed("ready");
    useStore.setState((s) => ({
      state: { ...s.state!, defaultAgentMode: "build" },
      rpc: {
        ...s.rpc,
        [TAB]: {
          ...s.rpc[TAB]!,
          plan: { enabled: false, planFilePath: null, planAbsPath: null, approved: false },
        },
      },
    }));
    renderComposer();

    expect(
      modeSegments().map((button) => button.textContent?.trim()),
    ).toEqual(["Build", "Plan"]);
    expect(modeSegment("build").className).not.toContain("bg-iris-wash");

    act(() => useStore.setState((s) => ({
      rpc: {
        ...s.rpc,
        [TAB]: {
          ...s.rpc[TAB]!,
          plan: { enabled: true, planFilePath: null, planAbsPath: null, approved: false },
        },
      },
    })));
    expect(modeSegment("plan").className).toContain("bg-iris-wash");
  });

  it("gives Build, not Plan, the stronger active emphasis (issue #141)", () => {
    seed("ready");
    renderComposer();
    expect(modeSegment("build").className).toContain("bg-iris-wash");
    expect(modeSegment("plan").className).not.toContain("bg-iris-wash");
  });

  it("selects Plan and reclaims the input caret", () => {
    seed("ready");
    renderComposer();
    openOptions();
    const plan = modeSegment("plan");
    act(() => plan.focus());
    expect(document.activeElement).toBe(plan);
    act(() => plan.click());
    expect(setPlanMode).toHaveBeenCalledWith(TAB, true);
    expect(document.activeElement).toBe(composerInput());
    expect(optionsTrigger().getAttribute("aria-expanded")).toBe("false");
  });

  it("selects Plan and unselects Build when plan mode is enabled", () => {
    seed("ready");
    useStore.setState({
      rpc: {
        [TAB]: {
          ...useStore.getState().rpc[TAB]!,
          plan: { enabled: true, planFilePath: "local://x-plan.md", planAbsPath: "/x-plan.md", approved: false },
        },
      },
    });
    renderComposer();
    expect(modeSegment("plan").getAttribute("aria-pressed")).toBe("true");
    expect(modeSegment("build").getAttribute("aria-pressed")).toBe("false");
  });

  it("selects Build from Plan mode", () => {
    seed("ready");
    useStore.setState({
      rpc: {
        [TAB]: {
          ...useStore.getState().rpc[TAB]!,
          plan: { enabled: true, planFilePath: "local://x-plan.md", planAbsPath: "/x-plan.md", approved: false },
        },
      },
    });
    renderComposer();
    act(() => modeSegment("build").click());
    expect(setPlanMode).toHaveBeenCalledWith(TAB, false);
  });

  it("does not transition an already-selected segment and still reclaims focus", () => {
    seed("ready");
    renderComposer();
    openOptions();
    const build = modeSegment("build");
    act(() => build.focus());
    expect(document.activeElement).toBe(build);
    act(() => build.click());
    expect(setPlanMode).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(composerInput());
    expect(optionsTrigger().getAttribute("aria-expanded")).toBe("false");
  });

  it("disables only unavailable Plan while keeping Build selected", () => {
    seed("ready");
    useStore.setState({
      rpc: {
        [TAB]: {
          ...useStore.getState().rpc[TAB]!,
          plan: {
            enabled: false,
            planFilePath: null,
            planAbsPath: null,
            approved: false,
            unavailable: "no active omp session",
          },
        },
      },
    });
    renderComposer();
    const build = modeSegment("build");
    const plan = modeSegment("plan");
    expect(build.getAttribute("aria-pressed")).toBe("true");
    expect(build.disabled).toBe(false);
    expect(plan.getAttribute("aria-pressed")).toBe("false");
    expect(plan.disabled).toBe(true);
    expect(plan.dataset.tip).toBe("Plan mode unavailable: no active omp session");
  });

  it("shows Plan and dispatches setPlanMode(TAB, false) when record is Plan and rpc.plan is null (#1457)", () => {
    seed("ready");
    const planState = {
      ...state,
      projects: [{
        ...state.projects[0]!,
        sessions: [{ ...state.projects[0]!.sessions[0]!, agentMode: "plan" as const }],
      }],
    };
    useStore.setState({ state: planState });
    renderComposer();
    expect(optionsTrigger().textContent).toContain("Plan");
    expect(modeSegment("plan").getAttribute("aria-pressed")).toBe("true");
    act(() => modeSegment("build").click());
    expect(setPlanMode).toHaveBeenCalledWith(TAB, false);
  });

  it("still dispatches setPlanMode(TAB, false) on Build click when stale Build disagrees with Plan record (#1457)", () => {
    seed("ready");
    const planState = {
      ...state,
      projects: [{
        ...state.projects[0]!,
        sessions: [{ ...state.projects[0]!.sessions[0]!, agentMode: "plan" as const }],
      }],
    };
    useStore.setState({
      state: planState,
      rpc: {
        [TAB]: {
          ...useStore.getState().rpc[TAB]!,
          plan: { enabled: false, planFilePath: null, planAbsPath: null, approved: false },
        },
      },
    });
    renderComposer();
    act(() => modeSegment("build").click());
    expect(setPlanMode).toHaveBeenCalledWith(TAB, false);
  });

  it("sends nothing on Plan or Build click when bridgeAvailability.plan is false even if agentMode is plan (#1457)", () => {
    seed("ready");
    const unavailableState = {
      ...state,
      projects: [{
        ...state.projects[0]!,
        sessions: [{
          ...state.projects[0]!.sessions[0]!,
          agentMode: "plan" as const,
          bridgeAvailability: { plan: false, advisorStats: true },
        }],
      }],
    };
    // With an initialized RPC slot (plan still null)
    useStore.setState({ state: unavailableState });
    renderComposer();
    expect(modeSegment("plan").disabled).toBe(true);
    act(() => modeSegment("build").click());
    act(() => modeSegment("plan").click());
    expect(setPlanMode).not.toHaveBeenCalled();

    // Without an initialized RPC slot
    act(() => useStore.setState({ rpc: {} }));
    act(() => modeSegment("build").click());
    act(() => modeSegment("plan").click());
    expect(setPlanMode).not.toHaveBeenCalled();
  });

  it("shows one canonical plan row in the palette and runs it", () => {
    seed("ready");
    // omp's TUI-only `plan` and the extension's driver command are both
    // filtered out of the palette; only the omp-ui entry remains.
    useStore.setState({
      rpc: {
        [TAB]: {
          ...useStore.getState().rpc[TAB]!,
          commands: [
            { name: "plan", description: "tui only", source: "builtin" },
            { name: "omp-ui-plan", description: "driver", source: "extension" },
          ],
        },
      },
    });
    renderComposer();
    typeDraft("/plan");
    const rows = [...document.body.querySelectorAll<HTMLButtonElement>("button")].filter((b) =>
      b.textContent?.includes("/plan"),
    );
    expect(rows).toHaveLength(1);
    expect(document.body.textContent).not.toContain("omp-ui-plan");
    act(() => rows[0]!.click());
    expect(runSlashCommand).toHaveBeenCalledWith(TAB, "/plan");
  });

  it("refuses Plan entry while the session still owns a goal (#381)", () => {
    seed("ready");
    useStore.setState({
      rpc: {
        [TAB]: {
          ...useStore.getState().rpc[TAB]!,
          goal: {
            enabled: false,
            exiting: false,
            goal: {
              id: "g1",
              objective: "finish the migration",
              status: "paused",
              tokenBudget: null,
              tokensUsed: 10,
              timeUsedSeconds: 5,
              createdAt: 1,
              updatedAt: 2,
            },
          },
        },
      },
    });
    renderComposer();
    const plan = modeSegment("plan");
    expect(plan.disabled).toBe(true);
    expect(plan.dataset.tip).toBe("Drop the current goal before entering plan mode");
    act(() => plan.click());
    expect(setPlanMode).not.toHaveBeenCalled();
  });

  it("releases Plan entry once the goal is complete", () => {
    seed("ready");
    useStore.setState({
      rpc: {
        [TAB]: {
          ...useStore.getState().rpc[TAB]!,
          goal: {
            enabled: false,
            exiting: true,
            goal: {
              id: "g1",
              objective: "finish the migration",
              status: "complete",
              tokenBudget: null,
              tokensUsed: 10,
              timeUsedSeconds: 5,
              createdAt: 1,
              updatedAt: 2,
            },
          },
        },
      },
    });
    renderComposer();
    const plan = modeSegment("plan");
    expect(plan.disabled).toBe(false);
    expect(plan.title).not.toContain("Drop the current goal");
  });

  it("offers the goal family once, with its subcommands", () => {
    seed("ready");
    // OMP's own `/goal` spec is TUI-only and reaches the client as an advertised
    // command; the palette must show one goal entry, not two (#381).
    useStore.setState({
      rpc: {
        [TAB]: {
          ...useStore.getState().rpc[TAB]!,
          commands: [{ name: "goal", description: "tui only", source: "builtin" }],
        },
      },
    });
    renderComposer();
    typeDraft("/goal");
    const texts = [...document.body.querySelectorAll<HTMLButtonElement>("button")]
      .map((b) => b.textContent?.trim() ?? "")
      .filter((text) => text.startsWith("/goal"));
    // OMP's TUI-only builtin `goal` is filtered out of the roster, so the family
    // appears exactly once, parent plus its five subcommands (#381).
    expect(texts.filter((t) => /^\/goal(?:\[|$)/.test(t))).toHaveLength(1);
    for (const verb of ["set", "show", "pause", "resume", "drop"]) {
      expect(texts.filter((t) => t.startsWith(`/goal ${verb}`))).toHaveLength(1);
    }
    expect(texts).toHaveLength(7);
    expect(document.body.textContent).toContain(
      "Goal — one objective this session works toward on its own",
    );
    const parent = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent?.trim().startsWith("/goal[") ?? false,
    )!;
    // The parent row takes an argument, so picking it completes the draft rather
    // than dispatching a bare `/goal`.
    act(() => parent.click());
    expect(runSlashCommand).not.toHaveBeenCalled();
    expect(draftText()).toBe("/goal ");
  });

  it("offers omp's autoresearch family once, as omp-ui's own row with its four verbs", () => {
    seed("ready");
    // omp advertises `autoresearch` itself and its hidden arming command; with
    // the Lab flag on, the palette shows omp-ui's one row (ADR-0030), never a
    // second for the same action.
    useStore.setState({
      state: { ...state, experimentsEnabled: true },
      rpc: {
        [TAB]: {
          ...useStore.getState().rpc[TAB]!,
          commands: [
            { name: "autoresearch", description: "omp's own", source: "extension" },
            { name: "omp-ui-autoresearch", description: "hidden arm", source: "extension" },
          ],
        },
      },
    });
    renderComposer();
    typeDraft("/autoresearch");
    const labels = [...document.body.querySelectorAll<HTMLButtonElement>("button")]
      .map((b) => b.getAttribute("aria-label") ?? "")
      .filter((label) => label.startsWith("/"));
    expect(labels.filter((l) => l.startsWith("/autoresearch:"))).toEqual([
      "/autoresearch: Autoresearch experiments: start, lab, off, clear",
    ]);
    expect(labels.some((l) => l.startsWith("/omp-ui-autoresearch"))).toBe(false);
    expect(labels.filter((l) => /^\/autoresearch (start|lab|off|clear):/.test(l))).toHaveLength(4);
  });

  it("leaves the autoresearch row to omp while the Lab flag is off", () => {
    seed("ready");
    useStore.setState({
      rpc: {
        [TAB]: {
          ...useStore.getState().rpc[TAB]!,
          commands: [
            { name: "autoresearch", description: "omp's own", source: "extension" },
            { name: "omp-ui-autoresearch", description: "hidden arm", source: "extension" },
          ],
        },
      },
    });
    renderComposer();
    typeDraft("/autoresearch");
    const labels = [...document.body.querySelectorAll<HTMLButtonElement>("button")]
      .map((b) => b.getAttribute("aria-label") ?? "")
      .filter((label) => label.startsWith("/"));
    // The flag-off palette carries only omp's advertised row; the hidden arming
    // command stays filtered, and omp-ui's subcommand verbs are absent.
    expect(labels.filter((l) => l.startsWith("/autoresearch"))).toEqual([
      "/autoresearch: omp's own",
    ]);
  });

  it("keeps the council row out of the palette while the council flag is off, even with the other flags on", () => {
    seed("ready");
    // The council gate is its own switch: Lab and autoresearch on don't offer
    // omp-ui's council row; only omp's advertised one remains.
    useStore.setState({
      state: { ...state, experimentsEnabled: true, autoresearchEnabled: true, councilEnabled: false },
      rpc: {
        [TAB]: {
          ...useStore.getState().rpc[TAB]!,
          commands: [{ name: "council", description: "omp's own", source: "extension" }],
        },
      },
    });
    renderComposer();
    typeDraft("/council");
    const labels = [...document.body.querySelectorAll<HTMLButtonElement>("button")]
      .map((b) => b.getAttribute("aria-label") ?? "")
      .filter((label) => label.startsWith("/"));
    expect(labels.filter((l) => l.startsWith("/council"))).toEqual(["/council: omp's own"]);
  });

  it("offers omp-ui's council row with its review verb once the council flag is on", () => {
    seed("ready");
    useStore.setState({
      state: { ...state, councilEnabled: true },
      rpc: {
        [TAB]: {
          ...useStore.getState().rpc[TAB]!,
          commands: [{ name: "council", description: "omp's own", source: "extension" }],
        },
      },
    });
    renderComposer();
    typeDraft("/council");
    const labels = [...document.body.querySelectorAll<HTMLButtonElement>("button")]
      .map((b) => b.getAttribute("aria-label") ?? "")
      .filter((label) => label.startsWith("/"));
    expect(labels.filter((l) => l.startsWith("/council:"))).toEqual([
      "/council: Ask the council: each member model answers independently",
    ]);
    expect(labels.filter((l) => l.startsWith("/council review:"))).toHaveLength(1);
  });

  it("completes the guided-goal draft with its argument", () => {
    seed("ready");
    renderComposer();
    typeDraft("/guided-goal");
    const row = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes("/guided-goal"),
    )!;
    // Its palette row takes an argument, so the pick completes the draft instead
    // of dispatching it half-written.
    act(() => row.click());
    expect(draftText()).toBe("/guided-goal ");
  });

  it("offers /guided-routine iff owning host has routinesEnabled and sender is not outside-sender", () => {
    // 1) Local host with routinesEnabled: false -> omitted.
    seed("ready");
    useStore.setState({ state: { ...state, routinesEnabled: false } });
    renderComposer();
    typeDraft("/guided-r");
    const findRow = () =>
      [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
        b.textContent?.includes("/guided-routine"),
      );
    expect(findRow()).toBeUndefined();

    // 2) Local host with routinesEnabled: true -> shown and picking inserts trailing space.
    act(() => useStore.setState({ state: { ...state, routinesEnabled: true } }));
    typeDraft("/guided-r");
    const row = findRow();
    expect(row).toBeDefined();
    act(() => row!.click());
    expect(draftText()).toBe("/guided-routine ");
    expect(editor().state.selection.main.head).toBe("/guided-routine ".length);

    // 3) Outside-sender session (routine run) -> omitted even when routinesEnabled is true.
    const outsideState = backendState({
      routinesEnabled: true,
      projects: [
        {
          project: state.projects[0]!.project,
          sessions: [
            {
              ...state.projects[0]!.sessions[0]!,
              fleet: {
                batchId: "b1",
                dispatchId: "d1",
                dispatchedAt: "2026-11-30T00:00:00.000Z",
                requestedBy: { kind: "routine", label: "Daily", instanceId: "local", sourceTabId: null },
              },
            },
          ],
        },
      ],
    });
    act(() => useStore.setState({ state: outsideState }));
    typeDraft("/guided-r");
    expect(findRow()).toBeUndefined();

    // 4) Remote host owns tab: follows remote instance's routinesEnabled, not local.
    const baseRemote = remoteOwnedState(TAB, "inst-r");
    const remoteOn = {
      ...baseRemote,
      routinesEnabled: false,
      remoteInstances: [{ ...baseRemote.remoteInstances[0]!, routinesEnabled: true }],
    };
    act(() => useStore.setState({ state: remoteOn }));
    typeDraft("/guided-r");
    expect(findRow()).toBeDefined();

    const remoteOff = {
      ...baseRemote,
      routinesEnabled: true,
      remoteInstances: [{ ...baseRemote.remoteInstances[0]!, routinesEnabled: false }],
    };
    act(() => useStore.setState({ state: remoteOff }));
    typeDraft("/guided-r");
    expect(findRow()).toBeUndefined();
  });

  it("drains queued '/guided-routine ' with caret at the end, slash palette closed, and focus gated on active", () => {
    seed("ready");
    useStore.setState({ state: { ...state, routinesEnabled: true } });
    renderComposer(true);

    act(() => useStore.getState().queueComposerText(TAB, "/guided-routine "));
    expect(draftText()).toBe("/guided-routine ");
    expect(editor().state.selection.main.head).toBe("/guided-routine ".length);
    // Trailing space keeps the slash palette closed (no subcommands on /guided-routine).
    const slashButtons = [...document.body.querySelectorAll<HTMLButtonElement>("button")].filter((b) =>
      (b.getAttribute("aria-label") ?? "").startsWith("/"),
    );
    expect(slashButtons).toEqual([]);

    // Inactive tab: populates with caret at the end without stealing focus.
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
    const outside = document.createElement("button");
    document.body.append(outside);
    outside.focus();

    seed("ready");
    useStore.setState({ state: { ...state, routinesEnabled: true } });
    renderComposer(false);
    outside.focus();
    act(() => useStore.getState().queueComposerText(TAB, "/guided-routine "));
    expect(draftText()).toBe("/guided-routine ");
    expect(editor().state.selection.main.head).toBe("/guided-routine ".length);
    expect(document.activeElement).not.toBe(composerInput());
  });

});

describe("Composer slash completion (#382)", () => {
  beforeEach(() => {
    useStore.setState({ runSlashCommand });
  });

  /** The mounted palette rows as `/command sub` labels (the part before ": "). */
  function slashRows(): string[] {
    return [...document.body.querySelectorAll<HTMLButtonElement>("button")]
      .map((button) => button.getAttribute("aria-label") ?? "")
      .filter((label) => label.startsWith("/"))
      .map((label) => label.split(": ")[0]!);
  }

  it("completes into the subcommand stage", async () => {
    seed("ready");
    renderComposer();
    const input = typeDraft("/goal");
    press(input, "Tab");
    expect(draftText(input)).toBe("/goal ");
    // The completion opens the second stage instead of dismissing: the five
    // goal verbs in advertised order, no parent row, no guided-goal row.
    expect(slashRows()).toEqual([
      "/goal set",
      "/goal budget",
      "/goal show",
      "/goal pause",
      "/goal resume",
      "/goal drop",
    ]);
    typeDraft("/goal s");
    // Fuzzy names: set/show start with s, resume/pause merely contain it.
    expect(slashRows()).toEqual(["/goal set", "/goal show", "/goal resume", "/goal pause"]);
    press(input, "Tab");
    expect(draftText(input)).toBe("/goal set ");
    // `set <objective>` takes a required argument, so Tab completes; the
    // needle ("set ") matches no sibling name, so the palette steps aside.
    expect(slashRows()).toEqual([]);
    expect(runSlashCommand).not.toHaveBeenCalled();
    typeDraft("/goal set finish the migration");
    press(input, "Enter");
    await act(async () => {});
    expect(runSlashCommand).toHaveBeenCalledWith(TAB, "/goal set finish the migration");
  });

  it("steps aside for a free-form argument so Enter runs the line", async () => {
    seed("ready");
    const compact: SlashCommandInfo = {
      name: "compact",
      description: "compact the context",
      source: "builtin",
      input: { hint: "[soft|remote|snapcompact] [focus]" },
      subcommands: [
        { name: "soft", description: "soft compaction", usage: "[focus]" },
        { name: "remote", description: "remote compaction", usage: "[focus]" },
        { name: "snapcompact", description: "snap compaction" },
      ],
    };
    useStore.setState({
      rpc: { [TAB]: { ...useStore.getState().rpc[TAB]!, commands: [compact] } },
    });
    renderComposer();
    const input = typeDraft("/compact s");
    expect(slashRows()).toEqual(["/compact soft", "/compact snapcompact"]);
    // The argument matches no subcommand name — the regression: the palette
    // must not swallow Enter and rewrite the typed argument into a completion.
    typeDraft("/compact focus on db");
    expect(slashRows()).toEqual([]);
    press(input, "Enter");
    await act(async () => {});
    expect(runSlashCommand).toHaveBeenCalledWith(TAB, "/compact focus on db");
    expect(draftText(input)).toBe("");
  });

  it("Escape dismisses the exact draft only", () => {
    seed("ready");
    renderComposer();
    const input = typeDraft("/goal ");
    expect(slashRows()).toHaveLength(6);
    press(input, "Escape");
    expect(slashRows()).toEqual([]);
    expect(abortAgent).not.toHaveBeenCalled();
    typeDraft("/goal s");
    // A different exact draft reopens: dismissal keys "goal " and "goal s".
    expect(slashRows()).toHaveLength(4);
  });
});

describe("Composer shell dispatch (issue #678)", () => {
  const runShellCommand = vi.fn(async () => {});

  beforeEach(() => {
    useStore.setState({ runShellCommand });
  });

  it("runs a leading ! as a shell command, never a prompt", async () => {
    seed("ready"); renderComposer();
    const input = typeDraft("!echo hi");
    press(input, "Enter");
    await act(async () => {});
    expect(runShellCommand).toHaveBeenCalledWith(TAB, "echo hi", { excludeFromContext: false });
    expect(sendPrompt).not.toHaveBeenCalled();
    expect(runSlashCommand).not.toHaveBeenCalled();
    expect(draftText(input)).toBe("");
  });

  it("dispatches ! mid-stream instead of steering", async () => {
    seed("running"); renderComposer();
    const input = typeDraft("!git status");
    press(input, "Enter");
    await act(async () => {});
    expect(runShellCommand).toHaveBeenCalledWith(TAB, "git status", { excludeFromContext: false });
    expect(sendPrompt).not.toHaveBeenCalled();
  });

  // Issue #1195: omp's TUI treats `!!` as the exclude-from-context bash form;
  // both bangs are stripped and the run asks for excludeFromContext (#1200).
  it("strips both bangs of a !! draft and asks to exclude it from context", async () => {
    seed("ready"); renderComposer();
    const input = typeDraft("!!echo hi");
    press(input, "Enter");
    await act(async () => {});
    expect(runShellCommand).toHaveBeenCalledWith(TAB, "echo hi", { excludeFromContext: true });
    expect(sendPrompt).not.toHaveBeenCalled();
    expect(draftText(input)).toBe("");
  });

  it("sends nothing for a bare !! and still clears the draft", async () => {
    seed("ready"); renderComposer();
    const input = typeDraft("!!");
    press(input, "Enter");
    await act(async () => {});
    expect(runShellCommand).not.toHaveBeenCalled();
    expect(sendPrompt).not.toHaveBeenCalled();
    expect(draftText(input)).toBe("");
  });

  it("treats bang-space as the single-bang form", async () => {
    seed("ready"); renderComposer();
    const input = typeDraft("! !echo hi");
    press(input, "Enter");
    await act(async () => {});
    expect(runShellCommand).toHaveBeenCalledWith(TAB, "!echo hi", { excludeFromContext: false });
  });

  it("sends nothing for a bare !", async () => {
    seed("ready"); renderComposer();
    const input = typeDraft("!");
    press(input, "Enter");
    await act(async () => {});
    expect(runShellCommand).not.toHaveBeenCalled();
    expect(sendPrompt).not.toHaveBeenCalled();
    expect(draftText(input)).toBe("");
  });

  it("never triggers on a mid-line !", async () => {
    seed("ready"); renderComposer();
    const input = typeDraft("look at this !");
    press(input, "Enter");
    await act(async () => {});
    expect(runShellCommand).not.toHaveBeenCalled();
    expect(sendPrompt).toHaveBeenCalledWith(TAB, "look at this !", "prompt", [], [], { annotations: [], references: [], artifactReferences: [], refreshes: [] });
  });

  function pasteIntoEditor(text: string): HTMLElement {
    const input = composerInput();
    const view = EditorView.findFromDOM(input)!;
    act(() => {
      const { from, to } = view.state.selection.main;
      view.dispatch({
        changes: { from, to, insert: text },
        selection: { anchor: from + text.length },
        userEvent: "input.paste",
      });
    });
    return input;
  }

  it("sends pasted leading-! markdown as a prompt, never as bash (#1818)", async () => {
    seed("ready"); renderComposer();
    const input = pasteIntoEditor("![diagram](https://example.com/a.png)");
    press(input, "Enter");
    await act(async () => {});
    expect(runShellCommand).not.toHaveBeenCalled();
    expect(sendPrompt).toHaveBeenCalledWith(
      TAB,
      "![diagram](https://example.com/a.png)",
      "prompt",
      [],
      [],
      { annotations: [], references: [], artifactReferences: [], refreshes: [] },
    );
  });

  it("keeps pasted leading-! as prompt after appending text at the end (#1818)", async () => {
    seed("ready"); renderComposer();
    const input = pasteIntoEditor("![a](b)");
    const view = EditorView.findFromDOM(input)!;
    act(() => {
      const end = view.state.doc.length;
      view.dispatch({
        changes: { from: end, to: end, insert: " explain this" },
        selection: { anchor: end + " explain this".length },
        userEvent: "input.type",
      });
    });
    press(input, "Enter");
    await act(async () => {});
    expect(runShellCommand).not.toHaveBeenCalled();
    expect(sendPrompt).toHaveBeenCalledWith(
      TAB,
      "![a](b) explain this",
      "prompt",
      [],
      [],
      { annotations: [], references: [], artifactReferences: [], refreshes: [] },
    );
  });

  it("runs bash when typing ! then pasting the command after it (#1818)", async () => {
    seed("ready"); renderComposer();
    const input = typeDraft("!");
    const view = EditorView.findFromDOM(input)!;
    act(() => {
      const end = view.state.doc.length;
      view.dispatch({
        changes: { from: end, to: end, insert: "echo hi" },
        selection: { anchor: end + "echo hi".length },
        userEvent: "input.paste",
      });
    });
    press(input, "Enter");
    await act(async () => {});
    expect(runShellCommand).toHaveBeenCalledWith(TAB, "echo hi", { excludeFromContext: false });
    expect(sendPrompt).not.toHaveBeenCalled();
  });

  it("runs bash after deleting a pasted leading ! and typing ! manually (#1818)", async () => {
    seed("ready"); renderComposer();
    const input = pasteIntoEditor("!echo hi");
    const view = EditorView.findFromDOM(input)!;
    act(() => {
      view.dispatch({ changes: { from: 0, to: 1, insert: "" }, userEvent: "delete.backward" });
    });
    act(() => {
      view.dispatch({ changes: { from: 0, to: 0, insert: "!" }, userEvent: "input.type" });
    });
    press(input, "Enter");
    await act(async () => {});
    expect(runShellCommand).toHaveBeenCalledWith(TAB, "echo hi", { excludeFromContext: false });
    expect(sendPrompt).not.toHaveBeenCalled();
  });

  it("runs bash when recalling a previous !ls via ArrowUp (#1818)", async () => {
    seed("ready"); renderComposer();
    const input = typeDraft("!ls");
    press(input, "Enter");
    await act(async () => {});
    runShellCommand.mockClear();
    press(input, "ArrowUp");
    press(input, "Enter");
    await act(async () => {});
    expect(runShellCommand).toHaveBeenCalledWith(TAB, "ls", { excludeFromContext: false });
    expect(sendPrompt).not.toHaveBeenCalled();
  });

  it("shows Model has no audio chip for audio attachments only when active model lacks audio input (#1820)", async () => {
    seed("ready");
    useStore.setState((s) => ({
      rpc: {
        ...s.rpc,
        [TAB]: {
          ...s.rpc[TAB]!,
          model: { id: "claude-sonnet", name: "Claude Sonnet", provider: "anthropic", input: ["text", "image"] },
        },
      },
    }));
    renderComposer();
    act(() =>
      useStore.getState().queueComposerDocument(
        TAB,
        { type: "document", name: "clip.wav", mimeType: "audio/wav", data: "UklGRg==" },
        "",
      ),
    );
    expect(document.body.textContent).toContain("clip.wav");
    expect(document.body.textContent).toContain("Model has no audio");

    act(() =>
      useStore.setState((s) => ({
        rpc: {
          ...s.rpc,
          [TAB]: {
            ...s.rpc[TAB]!,
            model: { id: "gpt-4o-audio", name: "GPT-4o Audio", provider: "openai", input: ["text", "audio"] },
          },
        },
      })),
    );
    expect(document.body.textContent).not.toContain("Model has no audio");
  });

  it("shows Model has no video chip for video attachments when model does not take video (#1927)", async () => {
    seed("ready");
    useStore.setState((s) => ({
      rpc: {
        ...s.rpc,
        [TAB]: {
          ...s.rpc[TAB]!,
          model: { id: "claude-sonnet", name: "Claude Sonnet", provider: "anthropic", input: ["text", "image"] },
        },
      },
    }));
    renderComposer();
    act(() =>
      useStore.getState().queueComposerDocument(
        TAB,
        { type: "document", name: "clip.mp4", mimeType: "video/mp4", data: "AAAA" },
        "",
      ),
    );
    expect(document.body.textContent).toContain("clip.mp4");
    expect(document.body.textContent).toContain("Model has no video");

    // Gemini video model: chip hidden
    act(() =>
      useStore.setState((s) => ({
        rpc: {
          ...s.rpc,
          [TAB]: {
            ...s.rpc[TAB]!,
            model: {
              id: "gemini-2.5-pro",
              name: "Gemini 2.5 Pro",
              provider: "google",
              api: "google-generative-ai",
              input: ["text", "image", "video"],
            },
          },
        },
      })),
    );
    expect(document.body.textContent).not.toContain("Model has no video");

    // Video model on unsupported API: chip shown
    act(() =>
      useStore.setState((s) => ({
        rpc: {
          ...s.rpc,
          [TAB]: {
            ...s.rpc[TAB]!,
            model: {
              id: "custom-video",
              name: "Custom Video",
              provider: "custom",
              api: "anthropic-messages",
              input: ["text", "video"],
            },
          },
        },
      })),
    );
    expect(document.body.textContent).toContain("Model has no video");

    // supportsVideoRead model: chip hidden
    act(() =>
      useStore.setState((s) => ({
        rpc: {
          ...s.rpc,
          [TAB]: {
            ...s.rpc[TAB]!,
            model: {
              id: "step-5",
              name: "Step 5",
              provider: "stepfun",
              api: "anthropic-messages",
              input: ["text"],
              supportsVideoRead: true,
            },
          },
        },
      })),
    );
    expect(document.body.textContent).not.toContain("Model has no video");
  });
});

describe("Composer onPrompt", () => {
  beforeEach(() => {
    useStore.setState({ runSlashCommand });
  });

  function renderWithPrompt(spy: () => void): void {
    const host = document.createElement("div"); host.dataset.tabId = TAB; document.body.append(host); root = createRoot(host);
    act(() => root!.render(<Composer tabId={TAB} active onPrompt={spy} />));
  }

  it("fires once for a plain draft", async () => {
    const spy = vi.fn();
    seed("ready"); renderWithPrompt(spy);
    typeDraft("do the thing");
    const send = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Send")!;
    await act(async () => send.click());
    expect(spy).toHaveBeenCalledTimes(1);
    expect(sendPrompt).toHaveBeenCalledTimes(1);
  });

  it("does not fire for a slash command", async () => {
    const spy = vi.fn();
    seed("ready"); renderWithPrompt(spy);
    typeDraft("/compact");
    const run = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Run")!;
    await act(async () => run.click());
    expect(spy).not.toHaveBeenCalled();
    expect(runSlashCommand).toHaveBeenCalledTimes(1);
  });

  it("does not fire for an empty draft", async () => {
    const spy = vi.fn();
    seed("ready"); renderWithPrompt(spy);
    const send = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Send")!;
    await act(async () => send.click());
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("RpcTab hero", () => {
  function desktop(): void {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    });
  }

  it("shows the greeting for a fresh ready session", () => {
    seed("ready");
    desktop(); renderRpcTab();
    expect(document.body.textContent).toContain("What's next");
    expect(composerInput()).not.toBeNull();
    expect(document.body.textContent).not.toContain("Nothing yet");
  });

  it("keeps the hero for ambient-only items and renders them in the footer", () => {
    seed("ready");
    useStore.setState((s) => ({
      rpc: { ...s.rpc, [TAB]: { ...s.rpc[TAB]!, items: [noticeItem("xd:// mounted"), markerItem("THINKING LEVEL")] } },
    }));
    desktop(); renderRpcTab();
    expect(document.body.textContent).toContain("What's next");
    expect(document.body.textContent).toContain("xd:// mounted");
    expect(document.body.textContent).toContain("THINKING LEVEL");
  });

  it("docks from first render when an exchange exists", () => {
    seed("ready");
    useStore.setState((s) => ({
      rpc: { ...s.rpc, [TAB]: { ...s.rpc[TAB]!, items: [{ kind: "user" as const, id: "u1", text: "hello" }] } },
    }));
    desktop(); renderRpcTab();
    expect(document.body.textContent).not.toContain("What's next");
    expect(document.body.textContent).toContain("hello");
  });

  it("latches on the first local prompt with no items arriving", async () => {
    seed("ready");
    desktop(); renderRpcTab();
    typeDraft("ship it");
    const send = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.trim() === "Send")!;
    await act(async () => send.click());
    expect(document.body.textContent).not.toContain("What's next");
    expect(sendPrompt).toHaveBeenCalledTimes(1);
  });

  it("never shows the hero in the compact shell", () => {
    seed("ready"); renderRpcTab();
    expect(document.body.textContent).not.toContain("What's next");
  });

  it("does not show the hero for an exited session", () => {
    seed("ready", true);
    desktop(); renderRpcTab();
    expect(document.body.textContent).not.toContain("What's next");
  });

  it("centers the composer during boot with the skeleton above it", () => {
    seed("starting");
    desktop(); renderRpcTab();
    expect(document.body.querySelectorAll(".animate-pulse").length).toBe(3);
    expect(composerInput()).not.toBeNull();
    expect(document.body.textContent).not.toContain("What's next");
    // hero spacer below the composer => centered geometry
    expect(document.body.querySelector('[class*="flex-[0.85]"]')).not.toBeNull();
  });

  it("keeps the centered boot layout when ambient notices stream in", () => {
    seed("starting");
    useStore.setState((s) => ({
      rpc: { ...s.rpc, [TAB]: { ...s.rpc[TAB]!, items: [noticeItem("xd:// mounted")] } },
    }));
    desktop(); renderRpcTab();
    expect(document.body.querySelectorAll(".animate-pulse").length).toBe(3);
    expect(document.body.textContent).toContain("xd:// mounted");
    expect(document.body.querySelector('[class*="flex-[0.85]"]')).not.toBeNull();
  });

  it("keeps the boot skeleton docked in the compact shell", () => {
    seed("starting"); renderRpcTab(); // no desktop() mock => compact shell
    expect(document.body.querySelectorAll(".animate-pulse").length).toBe(3);
    expect(document.body.querySelector('[class*="flex-[0.85]"]')).toBeNull();
  });
});

describe("desktop Composer running sweep", () => {
  it("keeps the copper sweep on the card after prompt RPC busy clears", () => {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    });
    seed("running");
    renderComposer();
    const card = document.body.querySelector(".shadow-float")!;
    const ring = card.querySelector<HTMLElement>("[data-perimeter-sweep]")!;
    expect(ring).not.toBeNull();
    expect(ring.classList.contains("text-copper")).toBe(true);
  });
});

describe("Composer queue chip list (issue #714)", () => {
  /** omp's queue-chip text for a prompt with two images and one document. */
  const WIRE = withAttachmentRoutingContext(
    withDocumentContext("fix the parser", [{ name: "spec.pdf", path: "/p/spec.pdf" }]),
    2,
  );
  function desktop(): void {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    });
  }
  function seedListed(ompVersion: string | null, listed = true): void {
    seed("ready");
    useStore.setState((s) => ({
      rpc: {
        ...s.rpc,
        [TAB]: {
          ...s.rpc[TAB]!,
          capabilities: { ...gateSnapshot([]), ompVersion },
          session: {
            ...s.rpc[TAB]!.session,
            queuedMessageCount: 2,
            queuedMessages: listed ? { steering: ["s1"], followUp: [WIRE] } : null,
          },
        },
      },
    }));
  }
  const chipButton = (): HTMLButtonElement | null =>
    [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "parked: 2") ?? null;
  const promoteButtons = (): HTMLButtonElement[] =>
    [...document.body.querySelectorAll<HTMLButtonElement>("button")].filter((b) => b.textContent === "Promote");
  const editButtons = (): HTMLButtonElement[] =>
    [...document.body.querySelectorAll<HTMLButtonElement>("button")].filter((b) => b.textContent === "Edit");

  it("lists both queues with cleaned text and promotes the raw follow-up", async () => {
    desktop();
    seedListed("18.4.10");
    renderComposer();
    const chip = chipButton()!;
    expect(chip).not.toBeNull();
    expect(chip.getAttribute("aria-expanded")).toBe("false");
    act(() => chip.click());
    expect(chip.getAttribute("aria-expanded")).toBe("true");
    const body = document.body.textContent!;
    expect(body).toContain("steering");
    expect(body).toContain("s1");
    expect(body).toContain("fix the parser");
    // The row reads like the transcript: omp-ui's wire context is hidden.
    expect(body).not.toContain("attachment routing");
    expect(body).not.toContain("<attached documents>");
    // Only the follow-up row is promotable.
    expect(promoteButtons()).toHaveLength(1);
    await act(async () => promoteButtons()[0]!.click());
    expect(promoteQueuedMessage).toHaveBeenCalledWith(TAB, WIRE);
  });

  it("mounts promote and edit disabled with the required version when the omp version is unknown", () => {
    desktop();
    seedListed(null);
    renderComposer();
    act(() => chipButton()!.click());
    expect(document.body.textContent).toContain("fix the parser");
    // Floor plan §6: the affordance stays visible and says why it waits.
    expect(promoteButtons()).toHaveLength(1);
    expect(editButtons()).toHaveLength(2);
    expect(promoteButtons()[0]!.disabled).toBe(true);
    expect(promoteButtons()[0]!.dataset.tip).toContain("18.4.6");
    expect(editButtons()[0]!.disabled).toBe(true);
    expect(editButtons()[0]!.dataset.tip).toContain("18.6.3");
  });

  it("gates edit at 18.6.3: every row edits, and the follow-up sends its raw text", async () => {
    desktop();
    seedListed("18.6.3");
    renderComposer();
    act(() => chipButton()!.click());
    // Steering rows gain edit too — withdrawal-to-draft is what they lacked.
    expect(editButtons()).toHaveLength(2);
    await act(async () => editButtons()[1]!.click());
    expect(editQueuedMessage).toHaveBeenCalledWith(TAB, WIRE, "followUp");
  });

  it("between 18.4.6 and 18.6.3 promotes but edit stays mounted disabled", () => {
    desktop();
    seedListed("18.4.10");
    renderComposer();
    act(() => chipButton()!.click());
    expect(promoteButtons()).toHaveLength(1);
    expect(promoteButtons()[0]!.disabled).toBe(false);
    expect(editButtons()).toHaveLength(2);
    expect(editButtons().every((b) => b.disabled)).toBe(true);
    expect(editButtons()[0]!.dataset.tip).toContain("18.6.3");
  });

  it("keeps the plain chip when the runtime reports no queue text", () => {
    desktop();
    seedListed("18.4.10", false);
    renderComposer();
    expect(chipButton()).toBeNull();
    expect(document.body.textContent).toContain("parked: 2");
  });
});

/** A capabilities snapshot carrying only the keyword rows, tools unreadable. */
function gateSnapshot(
  items: Array<{ id: string; word: string; requires: string[]; enabled: boolean }>,
): CapabilitySnapshot {
  return {
    version: 1,
    processKey: "p",
    sessionId: null,
    revision: 1,
    updatedAt: 0,
    ompVersion: null,
    skillCommandsEnabled: null,
    skills: { status: "unavailable", reason: "missing-api" },
    tools: { status: "unavailable", reason: "missing-api" },
    magicKeywords: { status: "available", items },
    mcpResources: { status: "unavailable", reason: "missing-api" },
    toolControl: "unsupported",
    toolMutation: null,
    overrideMutation: null,
  };
}

describe("Composer keyword glow", () => {
  it("runs the armed keyword's ring around the box, phase-locked palette", () => {
    seed("ready"); renderComposer();
    typeDraft("please orchestrate this");
    const glow = document.body.querySelector<HTMLElement>("[data-perimeter-glow]");
    expect(glow).not.toBeNull();
    // orchestrate's hue origin — the ring is the keyword's own palette.
    expect(glow!.style.getPropertyValue("--perimeter-glow")).toContain("hsl(150 90% 62%)");
  });

  it("shows no ring for plain prose or a masked keyword", () => {
    seed("ready"); renderComposer();
    typeDraft("plain text");
    expect(document.body.querySelector("[data-perimeter-glow]")).toBeNull();
    typeDraft("fix `orchestrate` now");
    expect(document.body.querySelector("[data-perimeter-glow]")).toBeNull();
  });

  it("rings jevify with its own wrap-past-red palette", () => {
    seed("ready"); renderComposer();
    typeDraft("please jevify this");
    const glow = document.body.querySelector<HTMLElement>("[data-perimeter-glow]");
    expect(glow).not.toBeNull();
    expect(glow!.style.getPropertyValue("--perimeter-glow")).toContain("hsl(300 90% 62%)");
  });

  it("shows no ring for a keyword omp's settings switched off", () => {
    seed("ready");
    act(() => {
      useStore.setState((s) => ({
        rpc: {
          ...s.rpc,
          [TAB]: { ...s.rpc[TAB]!, capabilities: gateSnapshot([
            { id: "ultrathink", word: "ultrathink", requires: [], enabled: true },
            { id: "orchestrate", word: "orchestrate", requires: ["task"], enabled: false },
          ]) },
        },
      }));
    });
    renderComposer();
    typeDraft("please orchestrate this");
    expect(document.body.querySelector("[data-perimeter-glow]")).toBeNull();
    typeDraft("please ultrathink this");
    expect(document.body.querySelector("[data-perimeter-glow]")).not.toBeNull();
  });

  it("shows no ring for a keyword whose tool the session lacks", () => {
    seed("ready");
    act(() => {
      useStore.setState((s) => ({
        rpc: {
          ...s.rpc,
          [TAB]: {
            ...s.rpc[TAB]!,
            capabilities: {
              ...gateSnapshot([
                { id: "ultrathink", word: "ultrathink", requires: [], enabled: true },
                { id: "orchestrate", word: "orchestrate", requires: ["task"], enabled: true },
              ]),
              tools: {
                status: "available",
                items: [
                  {
                    name: "read",
                    description: "",
                    descriptionTruncated: false,
                    source: "builtin",
                    sourcePath: null,
                    enabled: true,
                    direct: null,
                    mounted: null,
                    evalBridge: null,
                    mcpServerName: null,
                    mcpToolName: null,
                  },
                ],
              },
            },
          },
        },
      }));
    });
    renderComposer();
    typeDraft("please orchestrate this");
    expect(document.body.querySelector("[data-perimeter-glow]")).toBeNull();
    typeDraft("please ultrathink this");
    expect(document.body.querySelector("[data-perimeter-glow]")).not.toBeNull();
  });
});

describe("Composer active-turn keyword glow (issue #726)", () => {
  let now: number;
  let nextFrame: number;
  let frames: Map<number, FrameRequestCallback>;

  beforeEach(() => {
    now = 0;
    nextFrame = 0;
    frames = new Map();
    vi.spyOn(Date, "now").mockImplementation(() => now);
    // This clock measures the perimeter animator, not CodeMirror layout.
    vi.spyOn(EditorView.prototype, "requestMeasure").mockImplementation(() => {});
    vi.stubGlobal("requestAnimationFrame", vi.fn((callback: FrameRequestCallback) => {
      frames.set(++nextFrame, callback);
      return nextFrame;
    }));
    vi.stubGlobal("cancelAnimationFrame", vi.fn((id: number) => frames.delete(id)));
  });

  afterEach(() => vi.restoreAllMocks());

  function media(compact: boolean, reducedMotion = true): void {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn((query: string) => ({
        matches: query === "(prefers-reduced-motion: reduce)" ? reducedMotion : compact,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    });
  }

  function patchRpc(patch: Partial<RpcTabState>): void {
    act(() => useStore.setState((s) => ({
      rpc: { ...s.rpc, [TAB]: { ...s.rpc[TAB]!, ...patch } },
    })));
  }

  function ringStyle(): string | null {
    return document.body.querySelector<HTMLElement>("[data-perimeter-glow]")
      ?.style.getPropertyValue("--perimeter-glow") ?? null;
  }

  function ringSpinning(): boolean {
    return document.body.querySelector<HTMLElement>("[data-perimeter-rotor]")
      ?.classList.contains("animate-perimeter-spin") ?? false;
  }

  function gradient(keywords: readonly MagicKeyword[], angle = 0): string {
    const colors = keywords.flatMap((keyword) => keywordPalette(keyword));
    return `conic-gradient(from ${angle}deg, ${colors.join(", ")}, ${colors[0]})`;
  }

  function tick(phase: number): void {
    now = SHIMMER_PERIOD_MS * phase;
    const callbacks = [...frames.values()];
    frames.clear();
    act(() => callbacks.forEach((callback) => callback(now)));
  }

  it.each([
    { compact: false, busy: false },
    { compact: false, busy: true },
    { compact: true, busy: false },
    { compact: true, busy: true },
  ])("keeps the consumed keyword after submission and ignores the next draft ($compact, $busy)", ({ compact, busy }) => {
    media(compact);
    seed("ready");
    renderComposer();
    const input = typeDraft("please orchestrate this");
    press(input, "Enter");
    expect(draftText(input)).toBe("");
    expect(ringStyle()).toBeNull();
    patchRpc({ status: "running", busy, activeTurnKeywords: ["orchestrate"] });
    expect(ringStyle()).toBe(gradient(["orchestrate"]));
    expect(document.body.querySelectorAll("[data-perimeter-glow]")).toHaveLength(1);
    expect(document.body.querySelector("[data-perimeter-sweep]")).toBeNull();
    expect(document.body.querySelector(".shadow-float") !== null).toBe(!compact);

    typeDraft("please jevify the next task");
    expect(ringStyle()).toBe(gradient(["orchestrate"]));
    expect(document.body.querySelector("[data-perimeter-sweep]")).toBeNull();

    patchRpc({ status: "ready", busy: false, activeTurnKeywords: [] });
    expect(ringStyle()).toBe(gradient(["jevify"]));
    typeDraft("");
    expect(ringStyle()).toBeNull();
    expect(document.body.querySelector("[data-perimeter-sweep]")).toBeNull();
  });

  it.each(MAGIC_KEYWORDS.map((keyword) => keyword.word))("uses %s's unchanged palette without consulting draft capabilities", (word) => {
    seed("running");
    patchRpc({ activeTurnKeywords: [word], capabilities: gateSnapshot([]) });
    renderComposer();
    typeDraft(word);
    expect(ringStyle()).toBe(gradient([word]));
    expect(document.body.querySelector("[data-perimeter-sweep]")).toBeNull();
  });

  it("combines distinct palettes once in canonical order rather than notice arrival order", () => {
    seed("running");
    patchRpc({ activeTurnKeywords: ["jevify", "workflowz", "orchestrate", "ultrathink", "jevify"] });
    renderComposer();
    expect(ringStyle()).toBe(gradient(["ultrathink", "orchestrate", "workflowz", "jevify"]));
    expect(document.body.querySelectorAll("[data-perimeter-glow]")).toHaveLength(1);
    expect(document.body.querySelector("[data-perimeter-sweep]")).toBeNull();
  });

  it.each([
    { compact: false, busy: false },
    { compact: false, busy: true },
    { compact: true, busy: false },
    { compact: true, busy: true },
  ])("suppresses the next draft ring during ordinary work while preserving sweep visibility ($compact, $busy)", ({ compact, busy }) => {
    media(compact);
    seed("running");
    patchRpc({ busy });
    renderComposer();
    typeDraft("please jevify this later");
    expect(ringStyle()).toBeNull();
    const sweep = document.body.querySelector("[data-perimeter-sweep]");
    expect(sweep !== null).toBe(!compact || busy);
    if (sweep !== null) expect(sweep.classList.contains("text-copper")).toBe(true);
  });

  it.each([false, true])("prefers the idle first keyword to the non-running signal sweep (compact=%s)", (compact) => {
    media(compact);
    seed("ready");
    patchRpc({ busy: true });
    renderComposer();
    expect(document.body.querySelector("[data-perimeter-sweep]")?.classList.contains("text-signal")).toBe(true);
    typeDraft("jevify then orchestrate");
    expect(ringStyle()).toBe(gradient(["jevify"]));
    expect(document.body.querySelector("[data-perimeter-sweep]")).toBeNull();
  });

  it.each(["ready", "starting"] as const)("does not show an active-turn ring while %s", (status) => {
    seed(status);
    patchRpc({ activeTurnKeywords: ["orchestrate"] });
    renderComposer();
    expect(ringStyle()).toBeNull();
  });

  it("does not show an active-turn ring when its session is unavailable", () => {
    seed("running");
    patchRpc({ activeTurnKeywords: ["orchestrate"] });
    useStore.setState({ state: backendState({ projects: [] }) });
    renderComposer();
    expect(ringStyle()).toBeNull();
  });

  it("keeps the compositor active ring spinning after blur while stopping the draft shimmer rAF", () => {
    media(false, false);
    seed("running");
    patchRpc({ activeTurnKeywords: ["orchestrate"] });
    renderComposer();
    const input = typeDraft("jevify");
    expect(ringStyle()).toBe(gradient(["orchestrate"]));
    expect(ringSpinning()).toBe(true);
    expect(frames.size).toBe(1);
    const initialColor = document.body.querySelector<HTMLElement>('[data-kw="jevify"][data-kw-i="0"]')?.style.color;
    tick(0.25);
    expect(document.body.querySelector<HTMLElement>('[data-kw="jevify"][data-kw-i="0"]')?.style.color).not.toBe(initialColor);
    expect(ringStyle()).toBe(gradient(["orchestrate"]));

    act(() => input.blur());
    expect(ringSpinning()).toBe(true);
    expect(frames.size).toBe(0);
  });

  it("stops the idle draft ring and shimmer after blur", () => {
    media(true, false);
    seed("ready");
    renderComposer();
    const input = typeDraft("orchestrate");
    expect(ringSpinning()).toBe(true);
    expect(frames.size).toBe(1);
    act(() => input.blur());
    expect(ringStyle()).toBe(gradient(["orchestrate"]));
    expect(ringSpinning()).toBe(false);
    expect(frames.size).toBe(0);
  });

  it.each([false, true])("keeps a visible static active gradient under reduced motion (compact=%s)", (compact) => {
    media(compact, true);
    seed("running");
    patchRpc({ activeTurnKeywords: ["orchestrate", "jevify"] });
    renderComposer();
    const input = typeDraft("workflowz");
    expect(ringStyle()).toBe(gradient(["orchestrate", "jevify"]));
    expect(document.body.querySelector<HTMLElement>("[data-perimeter-rotor]")?.classList.contains("motion-reduce:animate-none")).toBe(true);
    expect(frames.size).toBe(0);
    act(() => input.blur());
    tick(0.5);
    expect(ringStyle()).toBe(gradient(["orchestrate", "jevify"]));
    expect(document.body.querySelector("[data-perimeter-sweep]")).toBeNull();
    expect(frames.size).toBe(0);
  });

  it("pins and resumes draft shimmer when reduced motion changes", () => {
    let reduced = false;
    const motion = new EventTarget();
    Object.defineProperty(motion, "matches", { get: () => reduced });
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn((query: string) => query === "(prefers-reduced-motion: reduce)"
        ? motion
        : { matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
    });
    seed("ready");
    renderComposer();
    typeDraft("workflowz");
    expect(frames.size).toBe(1);
    tick(0.25);
    act(() => {
      reduced = true;
      motion.dispatchEvent(new Event("change"));
    });
    expect(frames.size).toBe(0);
    act(() => {
      reduced = false;
      motion.dispatchEvent(new Event("change"));
    });
    expect(frames.size).toBe(1);
  });

  it("cancels the draft shimmer rAF with no consumers and on unmount", () => {
    media(false, false);
    seed("running");
    patchRpc({ activeTurnKeywords: ["orchestrate"] });
    renderComposer();
    const input = composerInput();
    act(() => input.blur());
    expect(ringSpinning()).toBe(true);
    expect(frames.size).toBe(0);
    patchRpc({ status: "ready", activeTurnKeywords: [] });
    expect(frames.size).toBe(0);
    typeDraft("jevify");
    expect(ringStyle()).toBe(gradient(["jevify"]));
    expect(frames.size).toBe(0);
    act(() => input.focus());
    expect(ringSpinning()).toBe(true);
    expect(frames.size).toBe(1);
    typeDraft("plain prose");
    expect(frames.size).toBe(0);
    typeDraft("jevify");
    expect(frames.size).toBe(1);
    act(() => root!.unmount());
    root = null;
    expect(frames.size).toBe(0);
  });

  it("suppresses glow spin and draft shimmer rAF while the tab is hidden (active=false)", () => {
    media(false, false);
    seed("running");
    patchRpc({ activeTurnKeywords: ["orchestrate"] });
    renderComposer(false);
    typeDraft("jevify");
    expect(ringStyle()).toBe(gradient(["orchestrate"]));
    expect(ringSpinning()).toBe(false);
    expect(frames.size).toBe(0);
  });
});

describe("worktree conversion through the branch chip (issue #227)", () => {
  const gitBranches = {
    repoRoot: "/p", current: "main", branches: ["main", "feature/x"], defaultBranch: "main",
    upstreamRef: null, upstreamRemote: null, hasUpstream: false, ahead: 0, behind: 0,
    mergeInProgress: false, upstreamFetchedAt: null, upstreamRefreshError: null, defaultRemote: "origin",
  };

  // Most cases use the desktop row. The compact regression renders the full
  // tab so workspace availability cannot accidentally depend on hero layout.
  beforeEach(() => {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    });
    seed("ready");
    // Without this, the chip's per-open refresh would replace the seeded git
    // state with the mock's non-git default and unmount the chip.
    backendMock.listBranches.mockResolvedValue(gitBranches);
    useStore.setState({ branches: { "/p": gitBranches } });
  });

  function renderUnprompted(): void {
    const host = document.createElement("div"); host.dataset.tabId = TAB; document.body.append(host); root = createRoot(host);
    act(() => root!.render(<Composer tabId={TAB} active unprompted />));
  }

  const chipTrigger = (): HTMLButtonElement =>
    document.body.querySelector<HTMLButtonElement>('button[data-pill-segment="branch"]')!;
  const buttonByText = (text: string): HTMLButtonElement =>
    [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.trim() === text)!;

  const flush = async (): Promise<void> => { await act(async () => {}); };

  async function enterWorktreeSection(): Promise<void> {
    act(() => chipTrigger().click());
    await flush();
    act(() => buttonByText("Worktree…").click());
    // Let WorktreeBranchFields default the base to the checkout's current branch.
    await flush();
  }

  it("the first send converts, then prompts", async () => {
    const realConvert = useStore.getState().convertSessionToWorktree;
    const gatedCalls: boolean[] = [];
    useStore.setState({
      convertSessionToWorktree: async (id, opts) => {
        if ("checkout" in opts) return realConvert(id, opts);
        gatedCalls.push(opts.waitForPromptReady === true);
        return realConvert(id, { branch: opts.branch, baseRef: opts.baseRef, baseBranch: opts.baseBranch });
      },
    });
    try {
      renderUnprompted();
      await enterWorktreeSection();
      typeDraft("hello");
      await act(async () => buttonByText("Send").click());
      await flush();
      expect(gatedCalls).toEqual([true]);
      expect(backendMock.convertToWorktree).toHaveBeenCalledTimes(1);
      expect(backendMock.convertToWorktree).toHaveBeenCalledWith(TAB, expect.stringMatching(/^p\/main\/[0-9a-f]{8}$/), "main", null);
      expect(sendPrompt).toHaveBeenCalledWith(TAB, "hello", "prompt", [], [], { annotations: [], references: [], artifactReferences: [], refreshes: [] });
      // A successful conversion resets the selection; the chip reads the checkout's branch again.
      expect(chipTrigger().textContent).toContain("main");
      expect(chipTrigger().textContent).not.toContain("worktree");
    } finally {
      useStore.setState({ convertSessionToWorktree: realConvert });
    }
  });

  it("prepares a worktree from compact options before the first exchange", async () => {
    const realConvert = useStore.getState().convertSessionToWorktree;
    const gatedCalls: boolean[] = [];
    useStore.setState({
      convertSessionToWorktree: async (id, opts) => {
        if ("checkout" in opts) return realConvert(id, opts);
        gatedCalls.push(opts.waitForPromptReady === true);
        return realConvert(id, { branch: opts.branch, baseRef: opts.baseRef, baseBranch: opts.baseBranch });
      },
    });
    try {
      Object.defineProperty(window, "matchMedia", {
        configurable: true,
        value: vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
      });
      const host = document.createElement("div"); host.dataset.tabId = TAB;
      document.body.append(host);
      root = createRoot(host);
      act(() => root!.render(<RpcTab tabId={TAB} active />));
      act(() => document.querySelector<HTMLButtonElement>('button[data-tip="Prompt options"]')!.click());
      const sheet = document.querySelector<HTMLElement>('[data-overlay-root] [role="dialog"][aria-label="Prompt options"]')!;
      act(() => sheet.querySelector<HTMLButtonElement>('section[aria-label="Workspace"] button[aria-expanded]')!.click());
      await flush();
      const worktree = [...sheet.querySelectorAll<HTMLButtonElement>("button")]
        .find((button) => button.textContent?.trim() === "Worktree…")!;
      act(() => worktree.click());
      await flush();
      act(() => sheet.querySelector<HTMLButtonElement>('button[aria-label="Close Prompt options"]')!.click());
      const box = typeDraft("hello from compact");
      await act(async () => { press(box, "Enter"); });
      await flush();
      expect(gatedCalls).toEqual([true]);
      expect(backendMock.convertToWorktree).toHaveBeenCalledWith(TAB, expect.stringMatching(/^p\/main\/[0-9a-f]{8}$/), "main", null);
      expect(sendPrompt).toHaveBeenCalledWith(TAB, "hello from compact", "prompt", [], [], { annotations: [], references: [], artifactReferences: [], refreshes: [] });
    } finally {
      useStore.setState({ convertSessionToWorktree: realConvert });
    }
  });

  it("a conversion failure keeps the draft and shows the error", async () => {
    backendMock.convertToWorktree.mockRejectedValueOnce(new Error("branch already exists"));
    renderUnprompted();
    await enterWorktreeSection();
    const input = typeDraft("hello");
    await act(async () => buttonByText("Send").click());
    await flush();
    expect(sendPrompt).not.toHaveBeenCalled();
    expect(draftText(input)).toBe("hello");
    expect(document.body.textContent).toContain("branch already exists");
    expect(document.body.querySelector('button[aria-label="Dismiss worktree error"]')).not.toBeNull();

  });
  it("create cuts the worktree now, without a prompt", async () => {
    renderUnprompted();
    await enterWorktreeSection();
    await act(async () => buttonByText("Create").click());
    await flush();
    expect(backendMock.convertToWorktree).toHaveBeenCalledTimes(1);
    expect(backendMock.convertToWorktree).toHaveBeenCalledWith(
      TAB,
      expect.stringMatching(/^p\/main\/[0-9a-f]{8}$/),
      "main",
      null,
    );
    expect(sendPrompt).not.toHaveBeenCalled();
    // The selection resets; the chip reads the checkout's branch again.
    expect(chipTrigger().textContent).toContain("main");
    expect(chipTrigger().textContent).not.toContain("worktree");
  });

  it("a create failure keeps the selection and shows the error", async () => {
    backendMock.convertToWorktree.mockRejectedValueOnce(new Error("branch already exists"));
    renderUnprompted();
    await enterWorktreeSection();
    await act(async () => buttonByText("Create").click());
    await flush();
    expect(sendPrompt).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("branch already exists");
    expect(document.body.querySelector('button[aria-label="Dismiss worktree error"]')).not.toBeNull();
    // The worktree selection survives for a fix-and-retry.
    expect(chipTrigger().textContent).toContain("worktree");
  });

  it("create shows the in-flight state and blocks re-entry", async () => {
    // A never-settling conversion holds the in-flight state without a store.
    const neverSettled = Promise.withResolvers<void>();
    backendMock.convertToWorktree.mockImplementationOnce(() => neverSettled.promise);
    renderUnprompted();
    await enterWorktreeSection();
    await act(async () => buttonByText("Create").click());
    await flush();
    expect(document.body.textContent).toContain("Cutting the worktree…");
    expect(buttonByText("Creating…").disabled).toBe(true);
  });

  it("create with a typed new base sends baseBranch and the composed branch (issue #405)", async () => {
    renderUnprompted();
    await enterWorktreeSection();
    const base = document.body.querySelector<HTMLSelectElement>("#composer-worktree-base")!;
    act(() => {
      base.value = "__new__";
      base.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const name = document.body.querySelector<HTMLInputElement>("#composer-worktree-new-base")!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setter.call(name, "TECH-123");
      name.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => buttonByText("Create").click());
    await flush();
    expect(backendMock.convertToWorktree).toHaveBeenCalledWith(
      TAB,
      expect.stringMatching(/^p\/TECH-123\/[0-9a-f]{8}$/),
      "main",
      "TECH-123",
    );
  });

  it("create stays disabled while the new base name is blank (issue #405)", async () => {
    renderUnprompted();
    await enterWorktreeSection();
    const base = document.body.querySelector<HTMLSelectElement>("#composer-worktree-base")!;
    act(() => {
      base.value = "__new__";
      base.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(buttonByText("Create").disabled).toBe(true);
    expect(backendMock.convertToWorktree).not.toHaveBeenCalled();
  });

});

describe("workspacePolicy defaults (issue #1460)", () => {
  const gitBranches = {
    repoRoot: "/p", current: "main", branches: ["main", "feature/x"], defaultBranch: "main",
    upstreamRef: null, upstreamRemote: null, hasUpstream: false, ahead: 0, behind: 0,
    mergeInProgress: false, upstreamFetchedAt: null, upstreamRefreshError: null, defaultRemote: "origin",
  };

  const chipTrigger = (): HTMLButtonElement =>
    document.body.querySelector<HTMLButtonElement>('button[data-pill-segment="branch"]')!;
  const buttonByText = (text: string): HTMLButtonElement =>
    [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.trim() === text)!;
  const flush = async (): Promise<void> => { await act(async () => {}); };

  function setupPolicy(opts: {
    workspacePolicy: "auto" | "worktree" | "checkout";
    agentMode?: "build" | "plan";
    occupied?: boolean;
  }): void {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    });
    seed("ready");
    backendMock.listBranches.mockResolvedValue(gitBranches);
    const baseSession = state.projects[0]!.sessions[0]!;
    const sessions = [
      { ...baseSession, agentMode: opts.agentMode ?? ("build" as const) },
      ...(opts.occupied
        ? [{
            ...baseSession,
            tabId: "tab-other",
            sessionId: "s-other",
            lineageDir: "lineage-other",
            title: "Other Build",
            cachedTitle: "Other Build",
            agentMode: "build" as const,
            live: "live" as const,
          }]
        : []),
    ];
    useStore.setState({
      branches: { "/p": gitBranches },
      state: {
        ...state,
        workspacePolicy: opts.workspacePolicy,
        projects: [{ ...state.projects[0]!, sessions }],
      },
    });
    const host = document.createElement("div"); host.dataset.tabId = TAB; document.body.append(host); root = createRoot(host);
    act(() => root!.render(<Composer tabId={TAB} active unprompted />));
  }

  it("auto + Build mode + free checkout stays on shared checkout and reserves without converting", async () => {
    setupPolicy({ workspacePolicy: "auto" });
    await flush();
    expect(chipTrigger().textContent).not.toContain("worktree");
    typeDraft("hello");
    await act(async () => buttonByText("Send").click());
    await flush();
    expect(backendMock.reserveCheckout).toHaveBeenCalledTimes(1);
    expect(backendMock.reserveCheckout).toHaveBeenCalledWith(TAB);
    expect(backendMock.convertToWorktree).not.toHaveBeenCalled();
    expect(sendPrompt).toHaveBeenCalledWith(TAB, "hello", "prompt", [], [], { annotations: [], references: [], artifactReferences: [], refreshes: [] });
  });

  it("auto + Build mode + occupied checkout pre-arms a worktree and converts on first prompt", async () => {
    const realConvert = useStore.getState().convertSessionToWorktree;
    const gatedCalls: boolean[] = [];
    useStore.setState({
      convertSessionToWorktree: async (id, opts) => {
        if ("checkout" in opts) return realConvert(id, opts);
        gatedCalls.push(opts.waitForPromptReady === true);
        return realConvert(id, { branch: opts.branch, baseRef: opts.baseRef, baseBranch: opts.baseBranch });
      },
    });
    try {
      setupPolicy({ workspacePolicy: "auto", occupied: true });
      await flush();
      expect(chipTrigger().textContent).toContain("worktree");
      typeDraft("hello");
      await act(async () => buttonByText("Send").click());
      await flush();
      expect(gatedCalls).toEqual([true]);
      expect(backendMock.convertToWorktree).toHaveBeenCalledTimes(1);
      expect(backendMock.convertToWorktree).toHaveBeenCalledWith(TAB, expect.stringMatching(/^p\/main\/[0-9a-f]{8}$/), "main", null);
      expect(sendPrompt).toHaveBeenCalledWith(TAB, "hello", "prompt", [], [], { annotations: [], references: [], artifactReferences: [], refreshes: [] });
    } finally {
      useStore.setState({ convertSessionToWorktree: realConvert });
    }
  });

  it("auto + Build mode + host reservation conflict converts to a worktree on first prompt", async () => {
    const realConvert = useStore.getState().convertSessionToWorktree;
    const gatedCalls: boolean[] = [];
    useStore.setState({
      convertSessionToWorktree: async (id, opts) => {
        if ("checkout" in opts) return realConvert(id, opts);
        gatedCalls.push(opts.waitForPromptReady === true);
        return realConvert(id, { branch: opts.branch, baseRef: opts.baseRef, baseBranch: opts.baseBranch });
      },
    });
    try {
      setupPolicy({ workspacePolicy: "auto" });
      await flush();
      expect(chipTrigger().textContent).not.toContain("worktree");
      backendMock.reserveCheckout.mockResolvedValueOnce({
        status: "occupied",
        occupantTabId: "tab-other",
        occupantTitle: "Other",
      });
      typeDraft("hello");
      await act(async () => buttonByText("Send").click());
      await flush();
      expect(gatedCalls).toEqual([true]);
      expect(backendMock.reserveCheckout).toHaveBeenCalledWith(TAB);
      expect(backendMock.convertToWorktree).toHaveBeenCalledTimes(1);
      expect(backendMock.convertToWorktree).toHaveBeenCalledWith(TAB, expect.stringMatching(/^p\/main\/[0-9a-f]{8}$/), "main", null);
      expect(sendPrompt).toHaveBeenCalledWith(TAB, "hello", "prompt", [], [], { annotations: [], references: [], artifactReferences: [], refreshes: [] });
    } finally {
      useStore.setState({ convertSessionToWorktree: realConvert });
    }
  });

  it("worktree + Build mode + free checkout pre-arms a worktree and converts on first prompt", async () => {
    const realConvert = useStore.getState().convertSessionToWorktree;
    const gatedCalls: boolean[] = [];
    useStore.setState({
      convertSessionToWorktree: async (id, opts) => {
        if ("checkout" in opts) return realConvert(id, opts);
        gatedCalls.push(opts.waitForPromptReady === true);
        return realConvert(id, { branch: opts.branch, baseRef: opts.baseRef, baseBranch: opts.baseBranch });
      },
    });
    try {
      setupPolicy({ workspacePolicy: "worktree" });
      await flush();
      expect(chipTrigger().textContent).toContain("worktree");
      typeDraft("hello");
      await act(async () => buttonByText("Send").click());
      await flush();
      expect(gatedCalls).toEqual([true]);
      expect(backendMock.convertToWorktree).toHaveBeenCalledTimes(1);
      expect(sendPrompt).toHaveBeenCalledWith(TAB, "hello", "prompt", [], [], { annotations: [], references: [], artifactReferences: [], refreshes: [] });
    } finally {
      useStore.setState({ convertSessionToWorktree: realConvert });
    }
  });

  it("checkout + Build mode + occupied checkout stays on shared checkout without reserving or converting", async () => {
    setupPolicy({ workspacePolicy: "checkout", occupied: true });
    await flush();
    expect(chipTrigger().textContent).not.toContain("worktree");
    typeDraft("hello");
    await act(async () => buttonByText("Send").click());
    await flush();
    expect(backendMock.reserveCheckout).not.toHaveBeenCalled();
    expect(backendMock.convertToWorktree).not.toHaveBeenCalled();
    expect(sendPrompt).toHaveBeenCalledWith(TAB, "hello", "prompt", [], [], { annotations: [], references: [], artifactReferences: [], refreshes: [] });
  });

  it("auto + Plan mode + occupied checkout stays on shared checkout without reserving or converting", async () => {
    setupPolicy({ workspacePolicy: "auto", agentMode: "plan", occupied: true });
    await flush();
    expect(chipTrigger().textContent).not.toContain("worktree");
    typeDraft("hello");
    await act(async () => buttonByText("Send").click());
    await flush();
    expect(backendMock.reserveCheckout).not.toHaveBeenCalled();
    expect(backendMock.convertToWorktree).not.toHaveBeenCalled();
    expect(sendPrompt).toHaveBeenCalledWith(TAB, "hello", "prompt", [], [], { annotations: [], references: [], artifactReferences: [], refreshes: [] });
  });

  it("gates occupied-checkout first send end-to-end until ready-frame boot and worktree publication (#1947)", async () => {
    const realRpcCommand = useStore.getState().rpcCommand;
    useStore.setState({
      rpcCommand: async (_tabId, cmd) => ({
        type: "response",
        id: "mock",
        command: String(cmd.type),
        success: true,
        data:
          cmd.type === "get_state"
            ? {
                model: { id: "model-x", name: "Model X", provider: "test", input: ["text", "image"], contextWindow: 1000 },
                thinkingLevel: "medium",
                isStreaming: false,
                isCompacting: false,
                steeringMode: "all",
                followUpMode: "all",
                sessionId: "s-wt",
                sessionFile: "/s-wt.jsonl",
                autoCompactionEnabled: false,
                messageCount: 0,
                pendingMessageCount: 0,
              }
            : cmd.type === "get_available_models"
              ? { models: [] }
              : cmd.type === "get_available_commands"
                ? { commands: [] }
                : cmd.type === "get_messages"
                  ? { messages: [] }
                  : {},
      }),
    });
    try {
      let resolveConvert!: () => void;
      backendMock.convertToWorktree.mockImplementationOnce(
        () => new Promise<void>((resolve) => { resolveConvert = resolve; }),
      );
      setupPolicy({ workspacePolicy: "auto", occupied: true });
      await flush();
      const box = typeDraft("ship it");
      act(() => useStore.getState().queueComposerAttachment(TAB, IMAGE_ONE, ""));
      expect(draftText(box)).toBe("ship it");
      expect(document.body.querySelectorAll('img[alt^="Attachment "]')).toHaveLength(1);

      await act(async () => { press(box, "Enter"); });
      await flush();
      // Repeated Enter while converting must neither re-mint nor prompt early.
      await act(async () => { press(box, "Enter"); });
      await flush();
      expect(backendMock.convertToWorktree).toHaveBeenCalledTimes(1);
      expect(sendPrompt).not.toHaveBeenCalled();
      expect(draftText(box)).toBe("ship it");
      expect(document.body.querySelectorAll('img[alt^="Attachment "]')).toHaveLength(1);

      // Conversion IPC settles, but replacement ready-frame boot and worktree record have not arrived.
      await act(async () => { resolveConvert(); });
      await flush();
      expect(sendPrompt).not.toHaveBeenCalled();
      expect(draftText(box)).toBe("ship it");
      expect(document.body.querySelectorAll('img[alt^="Attachment "]')).toHaveLength(1);

      // Publish worktree record + replacement ready frame (without touching readyFrameBooted directly).
      await act(async () => {
        const cur = useStore.getState().state!;
        useStore.setState({
          state: {
            ...cur,
            projects: [{
              ...cur.projects[0]!,
              sessions: cur.projects[0]!.sessions.map((s) =>
                s.tabId === TAB
                  ? { ...s, worktree: { path: "/wt", branch: "p/main/wt", base: "main" } }
                  : s,
              ),
            }],
          },
        });
        useStore.getState().handleRpcFrame(TAB, { type: "ready" });
      });
      await flush();
      await flush();

      expect(sendPrompt).toHaveBeenCalledTimes(1);
      expect(sendPrompt).toHaveBeenCalledWith(
        TAB,
        "ship it",
        "prompt",
        [IMAGE_ONE],
        [],
        { annotations: [], references: [], artifactReferences: [], refreshes: [] },
      );
      expect(draftText(box)).toBe("");
      expect(document.body.querySelectorAll('img[alt^="Attachment "]')).toHaveLength(0);

      // Pressing Enter on the cleared draft sends nothing.
      await act(async () => { press(box, "Enter"); });
      await flush();
      expect(sendPrompt).toHaveBeenCalledTimes(1);
    } finally {
      useStore.setState({ rpcCommand: realRpcCommand });
    }
  });

  it("abandons gated first send when the draft changes mid-conversion (#1947)", async () => {
    const realRpcCommand = useStore.getState().rpcCommand;
    useStore.setState({
      rpcCommand: async (_tabId, cmd) => ({
        type: "response",
        id: "mock",
        command: String(cmd.type),
        success: true,
        data: cmd.type === "get_state" ? { isStreaming: false, isCompacting: false, thinkingLevel: "medium" } : {},
      }),
    });
    try {
      let resolveConvert!: () => void;
      backendMock.convertToWorktree.mockImplementationOnce(
        () => new Promise<void>((resolve) => { resolveConvert = resolve; }),
      );
      setupPolicy({ workspacePolicy: "auto", occupied: true });
      await flush();
      const box = typeDraft("initial draft");
      act(() => useStore.getState().queueComposerAttachment(TAB, IMAGE_ONE, ""));
      await act(async () => { press(box, "Enter"); });
      await flush();

      // Edit draft while conversion is in flight.
      typeDraft("edited draft");
      await act(async () => {
        resolveConvert();
        const cur = useStore.getState().state!;
        useStore.setState({
          state: {
            ...cur,
            projects: [{
              ...cur.projects[0]!,
              sessions: cur.projects[0]!.sessions.map((s) =>
                s.tabId === TAB
                  ? { ...s, worktree: { path: "/wt", branch: "p/main/wt", base: "main" } }
                  : s,
              ),
            }],
          },
        });
        useStore.getState().handleRpcFrame(TAB, { type: "ready" });
      });
      await flush();
      await flush();

      expect(sendPrompt).not.toHaveBeenCalled();
      expect(draftText(box)).toBe("edited draft");
      expect(document.body.querySelectorAll('img[alt^="Attachment "]')).toHaveLength(1);
      expect(document.body.textContent).toContain(
        "The draft changed while the worktree started. Review it and send again.",
      );
    } finally {
      useStore.setState({ rpcCommand: realRpcCommand });
    }
  });

  it("restores text and image once when the first prompt is refused after gated conversion (#1947)", async () => {
    const realRpcCommand = useStore.getState().rpcCommand;
    useStore.setState({
      rpcCommand: async (_tabId, cmd) => ({
        type: "response",
        id: "mock",
        command: String(cmd.type),
        success: true,
        data: cmd.type === "get_state" ? { isStreaming: false, isCompacting: false, thinkingLevel: "medium" } : {},
      }),
    });
    sendPrompt.mockResolvedValueOnce(false);
    try {
      setupPolicy({ workspacePolicy: "auto", occupied: true });
      await flush();
      const box = typeDraft("retry me");
      act(() => useStore.getState().queueComposerAttachment(TAB, IMAGE_ONE, ""));
      await act(async () => { press(box, "Enter"); });
      await flush();

      await act(async () => {
        const cur = useStore.getState().state!;
        useStore.setState({
          state: {
            ...cur,
            projects: [{
              ...cur.projects[0]!,
              sessions: cur.projects[0]!.sessions.map((s) =>
                s.tabId === TAB
                  ? { ...s, worktree: { path: "/wt", branch: "p/main/wt", base: "main" } }
                  : s,
              ),
            }],
          },
        });
        useStore.getState().handleRpcFrame(TAB, { type: "ready" });
      });
      await flush();
      await flush();

      expect(sendPrompt).toHaveBeenCalledTimes(1);
      expect(draftText(box)).toBe("retry me");
      expect(document.body.querySelectorAll('img[alt^="Attachment "]')).toHaveLength(1);
    } finally {
      useStore.setState({ rpcCommand: realRpcCommand });
    }
  });
});

describe("Composer answers pending questions (desktop, issue #421)", () => {
  const OTHER = "Other (type your own)";
  function desktop(): void {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    });
  }
  function seedQueue(frames: unknown[]): void {
    seed("ready");
    useStore.setState((s) => ({
      rpc: { ...s.rpc, [TAB]: { ...s.rpc[TAB]!, extensionQueue: frames } },
    }));
  }
  const answerFrames = () =>
    backendMock.rpcSend.mock.calls
      .map((call) => call[1] as Record<string, unknown>)
      .filter((frame) => frame.type === "extension_ui_response");

  it("routes free text through the Other row instead of cancelling the ask (issue #1190)", () => {
    // A select reply that matches no option label resolves to no option in
    // askChoice and cancels the whole ask — the composer never sends unlisted
    // text as the value. First Enter answers the frame's Other row and keeps
    // the draft; omp's follow-up input collects it on the second.
    desktop();
    seedQueue([{ id: "q", method: "select", title: "Pick?", options: ["Alpha", OTHER] }]);
    renderRpcTab();
    const box = typeDraft("forty-two");
    press(box, "Enter");
    expect(sendPrompt).not.toHaveBeenCalled();
    expect(answerFrames()).toEqual([{ type: "extension_ui_response", id: "q", value: OTHER }]);
    expect(draftText(box)).toBe("forty-two");
    act(() => useStore.setState((s) => ({
      rpc: { ...s.rpc, [TAB]: { ...s.rpc[TAB]!, extensionQueue: [{ id: "in", method: "input", title: "Pick?" }] } },
    })));
    press(box, "Enter");
    expect(answerFrames()[1]).toMatchObject({ id: "in", value: "forty-two" });
    expect(draftText(box)).toBe("");
  });

  it("answers a select whose draft names a listed option with that option verbatim", () => {
    desktop();
    seedQueue([{ id: "q", method: "select", title: "Pick?", options: ["Alpha", OTHER] }]);
    renderRpcTab();
    const box = typeDraft("Alpha");
    press(box, "Enter");
    expect(sendPrompt).not.toHaveBeenCalled();
    expect(answerFrames()).toEqual([{ type: "extension_ui_response", id: "q", value: "Alpha" }]);
    expect(draftText(box)).toBe("");
  });

  it("does not push an answer into the recall history", () => {
    desktop();
    seedQueue([{ id: "q", method: "select", title: "Pick?", options: ["Alpha", OTHER] }]);
    renderRpcTab();
    const box = typeDraft("forty-two");
    press(box, "Enter");
    // The Other swap keeps the draft for the follow-up frame; collecting it
    // there clears the box, and ↑ still finds no history — an answer is not
    // a prompt at any step.
    act(() => useStore.setState((s) => ({
      rpc: { ...s.rpc, [TAB]: { ...s.rpc[TAB]!, extensionQueue: [{ id: "in", method: "input", title: "Pick?" }] } },
    })));
    press(box, "Enter");
    expect(draftText(box)).toBe("");
    press(box, "ArrowUp");
    expect(draftText(box)).toBe("");
  });

  it("answers an editor frame in one Enter", () => {
    desktop();
    seedQueue([{ id: "ed", method: "editor", title: "Enter your response:" }]);
    renderRpcTab();
    const box = typeDraft("custom answer");
    press(box, "Enter");
    expect(sendPrompt).not.toHaveBeenCalled();
    expect(answerFrames()).toEqual([{ type: "extension_ui_response", id: "ed", value: "custom answer" }]);
    expect(draftText(box)).toBe("");
  });

  it("seeds the draft from an editor frame's prefill so the default submits (issue #1190)", () => {
    // ask.ts askText sends ui.editor(title, field.value): the prefill is the
    // field's current value. Where the composer owns the answer it opens on
    // that text — a blank box would erase the model's default on submit.
    desktop();
    seedQueue([{ id: "ed", method: "editor", title: "Session lifetime (days)?", prefill: "30" }]);
    renderRpcTab();
    const box = composerInput();
    expect(draftText(box)).toBe("30");
    press(box, "Enter");
    expect(sendPrompt).not.toHaveBeenCalled();
    expect(answerFrames()).toEqual([{ type: "extension_ui_response", id: "ed", value: "30" }]);
    expect(draftText(box)).toBe("");
  });

  it("keeps a draft under way over an editor frame's prefill", () => {
    // The kept-draft hand-off from an Other swap arrives with the follow-up
    // frame: whatever the user typed wins over any prefill on that frame.
    desktop();
    seedQueue([{ id: "q", method: "select", title: "Pick?", options: ["Alpha", OTHER] }]);
    renderRpcTab();
    const box = typeDraft("my own answer");
    press(box, "Enter");
    act(() => useStore.setState((s) => ({
      rpc: { ...s.rpc, [TAB]: { ...s.rpc[TAB]!, extensionQueue: [{ id: "ed", method: "editor", title: "Pick?", prefill: "30" }] } },
    })));
    expect(draftText(box)).toBe("my own answer");
    press(box, "Enter");
    expect(answerFrames()[1]).toMatchObject({ id: "ed", value: "my own answer" });
  });

  it("keeps the draft on a loop frame until the editor frame answers it", () => {
    desktop();
    seedQueue([{ id: "m", method: "select", title: "(1 selected) Which?", options: ["Alpha", "✔ Done selecting", OTHER] }]);
    renderRpcTab();
    const box = typeDraft("a plus b");
    press(box, "Enter");
    expect(answerFrames()).toEqual([{ type: "extension_ui_response", id: "m", value: OTHER }]);
    expect(draftText(box)).toBe("a plus b");
    act(() => useStore.setState((s) => ({
      rpc: { ...s.rpc, [TAB]: { ...s.rpc[TAB]!, extensionQueue: [{ id: "ed", method: "editor", title: "Enter your response:" }] } },
    })));
    press(box, "Enter");
    expect(answerFrames()[1]).toMatchObject({ id: "ed", value: "a plus b" });
    expect(draftText(box)).toBe("");
    expect(sendPrompt).not.toHaveBeenCalled();
  });

  it("keeps the prompt path while a confirm frame is pending", () => {
    desktop();
    seedQueue([{ id: "c", method: "confirm", title: "Run it?" }]);
    renderRpcTab();
    const box = typeDraft("hello");
    press(box, "Enter");
    expect(sendPrompt).toHaveBeenCalledWith(TAB, "hello", "prompt", [], [], { annotations: [], references: [], artifactReferences: [], refreshes: [] });
    expect(answerFrames()).toHaveLength(0);
  });

  it("routes slash commands and interrupt around the question", () => {
    desktop();
    seedQueue([{ id: "q", method: "select", title: "Pick?", options: ["Alpha", OTHER] }]);
    renderRpcTab();
    const box = typeDraft("/compact");
    press(box, "Enter");
    expect(runSlashCommand).toHaveBeenCalledWith(TAB, "/compact");
    expect(answerFrames()).toHaveLength(0);
    typeDraft("abort this");
    act(() => box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, shiftKey: true, bubbles: true, cancelable: true })));
    expect(abortAndPrompt).toHaveBeenCalledWith(TAB, "abort this", [], [], { annotations: [], references: [], artifactReferences: [], refreshes: [] });
    expect(answerFrames()).toHaveLength(0);
  });

  it("shows the answer placeholder only in question mode", () => {
    desktop();
    seedQueue([{ id: "q", method: "select", title: "Pick?", options: ["Alpha", OTHER] }]);
    renderRpcTab();
    expect(composerInput().getAttribute("aria-placeholder")).toContain("Answer the question");
    act(() => useStore.setState((s) => ({
      rpc: { ...s.rpc, [TAB]: { ...s.rpc[TAB]!, extensionQueue: [{ id: "c", method: "confirm", title: "Run it?" }] } },
    })));
    expect(composerInput().getAttribute("aria-placeholder")).toContain("Message the agent");
  });

  it("keeps steering from the composer in the compact shell", () => {
    // No desktop() override: the compact guard must leave the sheet flow and
    // the prompt route untouched while a question is pending (issue #421).
    seedQueue([{ id: "q", method: "select", title: "Pick?", options: ["Alpha", OTHER] }]);
    renderRpcTab();
    const box = typeDraft("compact steer");
    press(box, "Enter");
    expect(sendPrompt).toHaveBeenCalledWith(TAB, "compact steer", "prompt", [], [], { annotations: [], references: [], artifactReferences: [], refreshes: [] });
    expect(answerFrames()).toHaveLength(0);
  });
});

describe("ghost completion (issue #715)", () => {
  const DRAFT = "please implement the featu";
  const SLASH_DRAFT = "/goal set finish the featu"; // lead "/goal " elided → 6
  const SLASH_ASK = "set finish the featu"; // omp is asked about this
  /** Pending predictWord answers, oldest first. */
  let answers: Array<(suffix: string | null) => void>;
  let predict: Mock<(tabId: string, text: string, cursor: number) => Promise<string | null>>;

  beforeEach(() => {
    vi.useFakeTimers();
    seed("ready");
    answers = [];
    predict = vi.fn<(tabId: string, text: string, cursor: number) => Promise<string | null>>(
      () => new Promise<string | null>((resolve) => answers.push(resolve)),
    );
    useStore.setState({ predictWord: predict });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function elapse(ms: number): void {
    act(() => vi.advanceTimersByTime(ms));
  }

  /** Settles the oldest outstanding request and lets its promise chain land. */
  async function answer(suffix: string | null): Promise<void> {
    await act(async () => answers.shift()!(suffix));
  }

  function ghostText(): string | null {
    return document.body.querySelector("[data-ghost-suffix]")?.textContent ?? null;
  }

  /** The draft typed, the debounce elapsed, and omp's "res" painted after it. */
  async function showGhost(): Promise<HTMLElement> {
    renderComposer();
    const box = typeDraft(DRAFT);
    elapse(100);
    await answer("res");
    expect(ghostText()).toBe("res");
    return box;
  }

  it("asks omp once the draft has idled 100 ms and paints its suffix", async () => {
    renderComposer();
    typeDraft(DRAFT);
    elapse(99);
    expect(predict).not.toHaveBeenCalled();
    elapse(1);
    expect(predict).toHaveBeenCalledTimes(1);
    expect(predict).toHaveBeenCalledWith(TAB, DRAFT, 26);
    expect(ghostText()).toBeNull();
    await answer("res");
    expect(ghostText()).toBe("res");
  });

  it("Tab takes the ghost with a provisional space and reports the accept", async () => {
    const box = await showGhost();
    const tab = press(box, "Tab");
    expect(tab.defaultPrevented).toBe(true);
    expect(draftText(box)).toBe("please implement the features ");
    expect(ghostText()).toBeNull();
    expect(sendWordPredictionFeedback).toHaveBeenCalledTimes(1);
    expect(sendWordPredictionFeedback).toHaveBeenCalledWith(TAB, {
      text: DRAFT,
      cursor: 26,
      suggestion: "res",
      accepted: true,
    });
  });

  it("→ takes the ghost without a space", async () => {
    const box = await showGhost();
    const right = press(box, "ArrowRight");
    expect(right.defaultPrevented).toBe(true);
    expect(draftText(box)).toBe("please implement the features");
    expect(sendWordPredictionFeedback).toHaveBeenCalledWith(TAB, {
      text: DRAFT,
      cursor: 26,
      suggestion: "res",
      accepted: true,
    });
  });

  it("closing punctuation after a Tab accept replaces the provisional space", async () => {
    const box = await showGhost();
    press(box, "Tab");
    const dot = press(box, ".");
    expect(dot.defaultPrevented).toBe(true);
    expect(draftText(box)).toBe("please implement the features.");
  });

  it("a typed space after a Tab accept is swallowed by the provisional one", async () => {
    const box = await showGhost();
    press(box, "Tab");
    const space = press(box, " ");
    expect(space.defaultPrevented).toBe(true);
    expect(draftText(box)).toBe("please implement the features ");
  });

  it("typing through the ghost projects the rest; diverging rejects it", async () => {
    await showGhost();
    typeDraft(`${DRAFT}r`);
    // No timer advanced: the remainder shows at once, without a new answer.
    expect(ghostText()).toBe("es");
    expect(sendWordPredictionFeedback).not.toHaveBeenCalled();

    typeDraft(`${DRAFT}rx`);
    expect(ghostText()).toBeNull();
    expect(sendWordPredictionFeedback).toHaveBeenCalledTimes(1);
    // The rejection carries the ghost as it stood before the keystroke.
    expect(sendWordPredictionFeedback).toHaveBeenCalledWith(TAB, {
      text: `${DRAFT}r`,
      cursor: 27,
      suggestion: "es",
      accepted: false,
    });
  });

  it("drops an answer for a draft that changed while it was in flight", async () => {
    renderComposer();
    typeDraft(DRAFT);
    elapse(100);
    expect(predict).toHaveBeenCalledTimes(1);
    typeDraft(`${DRAFT}r`);
    await answer("res");
    expect(ghostText()).toBeNull();
  });

  it("asks about a slash command's argument with the command word elided", async () => {
    renderComposer();
    typeDraft(SLASH_DRAFT);
    elapse(100);
    expect(predict).toHaveBeenCalledWith(TAB, SLASH_ASK, 20);
    await answer("re");
    expect(ghostText()).toBe("re");
  });

  it("never asks while the command word is all there is", () => {
    renderComposer();
    typeDraft("/goal");
    elapse(1000);
    typeDraft("/goal ");
    elapse(1000);
    expect(predict).not.toHaveBeenCalled();
  });

  it("Tab takes a ghost inside a slash argument and reports the elided accept", async () => {
    renderComposer();
    const box = typeDraft(SLASH_DRAFT);
    elapse(100);
    await answer("re");
    expect(ghostText()).toBe("re");
    const tab = press(box, "Tab");
    expect(tab.defaultPrevented).toBe(true);
    expect(draftText(box)).toBe("/goal set finish the feature ");
    expect(ghostText()).toBeNull();
    expect(sendWordPredictionFeedback).toHaveBeenCalledWith(TAB, {
      text: SLASH_ASK,
      cursor: 20,
      suggestion: "re",
      accepted: true,
    });
  });

  it("typing through a slash argument ghost projects; diverging rejects elided", async () => {
    renderComposer();
    typeDraft(SLASH_DRAFT);
    elapse(100);
    await answer("re");
    expect(ghostText()).toBe("re");
    typeDraft(`${SLASH_DRAFT}r`);
    expect(ghostText()).toBe("e");
    expect(sendWordPredictionFeedback).not.toHaveBeenCalled();

    typeDraft(`${SLASH_DRAFT}rx`);
    expect(ghostText()).toBeNull();
    expect(sendWordPredictionFeedback).toHaveBeenCalledTimes(1);
    // The rejection carries the elided ghost as it stood before the keystroke.
    expect(sendWordPredictionFeedback).toHaveBeenCalledWith(TAB, {
      text: "set finish the featur",
      cursor: 21,
      suggestion: "e",
      accepted: false,
    });
  });

  it("a prose ghost never re-paints for a slash draft", async () => {
    // The ghost state is keyed on the real draft, not the elided text omp was
    // given: an answer for prose must not answer a command that merely ends
    // with the same words.
    await showGhost();
    typeDraft(`/goal set ${DRAFT}`);
    expect(ghostText()).toBeNull();
  });

  it("never asks about a shell draft", () => {
    renderComposer();
    typeDraft("!ls");
    elapse(1000);
    // omp's own gate WOULD answer "re" for this line — the host's exclusion of
    // shell commands is deliberate, not a shared gate (#861).
    typeDraft("!echo please implement the featu");
    elapse(1000);
    expect(predict).not.toHaveBeenCalled();
  });

  it("the slash palette owns Tab, and the ghost takes over when it steps aside", () => {
    const compact: SlashCommandInfo = {
      name: "compact",
      description: "compact the context",
      source: "builtin",
      input: { hint: "[soft|remote|snapcompact] [focus]" },
      subcommands: [
        { name: "soft", description: "soft compaction", usage: "[focus]" },
        { name: "remote", description: "remote compaction", usage: "[focus]" },
        { name: "snapcompact", description: "snap compaction" },
      ],
    };
    useStore.setState({
      rpc: { [TAB]: { ...useStore.getState().rpc[TAB]!, commands: [compact] } },
    });
    renderComposer();
    /** The mounted palette rows as `/command sub` labels (#382 suite's helper). */
    const slashRows = (): string[] =>
      [...document.body.querySelectorAll<HTMLButtonElement>("button")]
        .map((button) => button.getAttribute("aria-label") ?? "")
        .filter((label) => label.startsWith("/"))
        .map((label) => label.split(": ")[0]!);
    typeDraft("/compact s");
    elapse(100);
    // Palette open over the subcommand needle: the ghost stays out of its way.
    expect(slashRows()).toEqual(["/compact soft", "/compact snapcompact"]);
    expect(predict).not.toHaveBeenCalled();
    // The argument matches no subcommand name: the palette steps aside and the
    // ghost asks with the command word elided (prefix 9).
    typeDraft("/compact focus on db");
    expect(slashRows()).toEqual([]);
    elapse(100);
    expect(predict).toHaveBeenCalledWith(TAB, "focus on db", 11);
  });

  it("never asks while the caret sits before the end of the draft", () => {
    renderComposer();
    const box = typeDraft(DRAFT);
    selectDraft(box, 6);
    elapse(1000);
    expect(predict).not.toHaveBeenCalled();
  });

  it("never asks while the @ palette is open, and Tab still picks its row", async () => {
    backendMock.listProjectFiles.mockResolvedValueOnce({ files: ["src/feature.ts"], truncated: false });
    renderComposer();
    const box = typeDraft("see @featu");
    // Let the listing land so the palette has a row to pick.
    await act(async () => {});
    elapse(1000);
    expect(predict).not.toHaveBeenCalled();
    const tab = press(box, "Tab");
    expect(tab.defaultPrevented).toBe(true);
    expect(draftText(box)).toBe("see @src/feature.ts ");
    expect(sendWordPredictionFeedback).not.toHaveBeenCalled();
  });

  it("never asks while the box is unfocused", () => {
    renderComposer();
    act(() => composerInput().blur());
    typeDraft(DRAFT);
    elapse(1000);
    expect(predict).not.toHaveBeenCalled();
  });
});
describe("@-mentions on slash drafts", () => {
  beforeEach(() => {
    useStore.setState({ runSlashCommand });
  });

  /** The mounted palette rows as `/command sub` labels (the #382 suite's helper). */
  function slashRows(): string[] {
    return [...document.body.querySelectorAll<HTMLButtonElement>("button")]
      .map((button) => button.getAttribute("aria-label") ?? "")
      .filter((label) => label.startsWith("/"))
      .map((label) => label.split(": ")[0]!);
  }

  /** The mention palette's file rows: path buttons carrying no aria-label
   *  (every slash row is labelled `/command sub: …`, so it filters out). */
  function mentionRows(): string[] {
    return [...document.body.querySelectorAll<HTMLButtonElement>("button")]
      .filter((button) => button.getAttribute("aria-label") === null)
      .map((button) => button.textContent?.trim() ?? "")
      .filter((text) => text.includes("/"));
  }

  /** A ready session, a seeded file listing, and the draft typed; resolves once the listing lands. */
  async function seedSlashMention(draft: string): Promise<HTMLElement> {
    backendMock.listProjectFiles.mockResolvedValueOnce({ files: ["src/feature.ts"], truncated: false });
    seed("ready");
    renderComposer();
    const box = typeDraft(draft);
    await act(async () => {});
    return box;
  }

  it("opens the mention palette on an @-word inside a slash argument (#889)", async () => {
    await seedSlashMention("/goal set @featu");
    expect(mentionRows()).toEqual(["src/feature.ts"]);
    // The argument matches no subcommand name, so slash-completion steps
    // aside entirely — the mention palette owns the draft.
    expect(slashRows()).toEqual([]);
  });

  it("Tab picks the mention into the command line", async () => {
    const box = await seedSlashMention("/goal set @featu");
    const tab = press(box, "Tab");
    expect(tab.defaultPrevented).toBe(true);
    // insertMention swaps the @-word for `@path` plus one trailing space.
    expect(draftText(box)).toBe("/goal set @src/feature.ts ");
  });

  it("Enter runs the finished command line verbatim and clears the draft", async () => {
    const box = await seedSlashMention("/goal set @featu");
    press(box, "Tab");
    expect(draftText(box)).toBe("/goal set @src/feature.ts ");
    press(box, "Enter");
    await act(async () => {});
    expect(runSlashCommand).toHaveBeenCalledWith(TAB, "/goal set @src/feature.ts");
    expect(sendPrompt).not.toHaveBeenCalled();
    expect(draftText(box)).toBe("");
  });

  it("leaves command-word completion untouched", async () => {
    seed("ready");
    renderComposer();
    typeDraft("/goa");
    expect(slashRows()).toContain("/goal");
    // No `@` at all: the mention palette never opens, hence never lists.
    expect(backendMock.listProjectFiles).not.toHaveBeenCalled();
    expect(mentionRows()).toEqual([]);
  });

  it("never triggers inside the command word", async () => {
    seed("ready");
    renderComposer();
    typeDraft("/@x");
    // detectAtQuery requires the `@` to lead its word; `/@x` has no boundary
    // before it, so no mention palette mounts — and it never lists files.
    expect(backendMock.listProjectFiles).not.toHaveBeenCalled();
    expect(mentionRows()).toEqual([]);
    // The slash palette mounts but offers nothing: no command name fuzzy-
    // matches "@x", so it renders its empty state with zero rows.
    expect(slashRows()).toEqual([]);
    expect(document.body.textContent).toContain("no command matches");
  });
});

describe("Composer machine chip (issue #936)", () => {
  const KEY = "github.com/o/r";
  const sharedProject = (path: string) => ({ ...state.projects[0]!.project, path, name: "R", repositoryKey: KEY });

  /** /p (unprompted; sessionId null unless given) keyed into KEY, plus the given remote instances. */
  function seedRepository(remoteInstances: RemoteInstanceSummary[], sessionId: string | null = null): void {
    seed("ready");
    const group = state.projects[0]!;
    useStore.setState({
      state: backendState({
        projects: [{ project: { ...group.project, repositoryKey: KEY }, sessions: [{ ...group.sessions[0]!, sessionId }] }],
        remoteInstances,
      }),
    });
  }

  // The chip lives in the non-compact action row; the global stub reports compact.
  beforeEach(() => {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    });
  });

  function renderUnprompted(): void {
    const host = document.createElement("div"); host.dataset.tabId = TAB; document.body.append(host); root = createRoot(host);
    act(() => root!.render(<Composer tabId={TAB} active unprompted />));
  }

  const machineChip = (): HTMLButtonElement | null =>
    document.body.querySelector<HTMLButtonElement>(`button[aria-label="${"Machine"}"]`);

  it("renders for an unprompted session whose repository has 2+ members", () => {
    seedRepository([remoteInstance({ projects: [{ project: sharedProject("/remote/r"), sessions: [] }] })]);
    renderUnprompted();
    expect(machineChip()).not.toBeNull();
    expect(machineChip()!.textContent).toContain("This computer");
  });

  it("is absent when the repository has only this checkout", () => {
    seedRepository([remoteInstance({ projects: [{ project: { ...sharedProject("/remote/r"), repositoryKey: "github.com/o/other" }, sessions: [] }] })]);
    renderUnprompted();
    expect(machineChip()).toBeNull();
  });

  it("is absent once the tab is no longer unprompted", () => {
    seedRepository([remoteInstance({ projects: [{ project: sharedProject("/remote/r"), sessions: [] }] })]);
    renderComposer();
    expect(machineChip()).toBeNull();
  });

  it("is absent once the record carries a sessionId", () => {
    seedRepository([remoteInstance({ projects: [{ project: sharedProject("/remote/r"), sessions: [] }] })], "s");
    renderUnprompted();
    expect(machineChip()).toBeNull();
  });

  it("lists an unjoined remote member as a disabled menu row", () => {
    seedRepository([
      remoteInstance({ projects: [{ project: sharedProject("/remote/r"), sessions: [] }] }),
      remoteInstance({ id: "inst-2", nickname: "box-b", status: "unreachable", projects: [{ project: sharedProject("/remote/u"), sessions: [] }] }),
    ]);
    renderUnprompted();
    act(() => machineChip()!.click());
    const rows = [...document.body.querySelectorAll<HTMLButtonElement>('[role="menu"] [role="menuitemradio"]')];
    expect(rows.map((row) => row.querySelector(".font-mono")!.textContent)).toEqual(["This computer", "box-a", "box-b"]);
    expect(rows.map((row) => row.getAttribute("aria-checked"))).toEqual(["true", "false", "false"]);
    expect(rows.map((row) => row.disabled)).toEqual([false, false, true]);
    expect(rows[2]!.getAttribute("data-tip")).toBe("Not connected");
  });
});

describe("Composer + menu (issue #939)", () => {
  beforeEach(() => {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    });
  });
  const row = (label: string): HTMLButtonElement =>
    [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
      (item) => item.textContent?.includes(label),
    )!;

  it("starts a slash draft from an empty composer and opens the palette", () => {
    seed("ready");
    renderComposer();
    openPlus();
    act(() => row("Commands").click());
    const input = composerInput();
    expect(draftText(input)).toBe("/");
    expect(document.activeElement).toBe(input);
    expect(document.body.querySelector('[role="menu"]')).toBeNull();
    const slashRows = [...document.body.querySelectorAll<HTMLButtonElement>("button")]
      .map((button) => button.getAttribute("aria-label") ?? "")
      .filter((label) => label.startsWith("/"));
    expect(slashRows.length).toBeGreaterThan(0);
  });

  it("disables the line-start triggers on a non-empty draft", () => {
    seed("ready");
    renderComposer();
    typeDraft("prose already here");
    openPlus();
    for (const label of ["Commands", "Shell command"]) {
      expect(row(label).disabled).toBe(true);
      expect(row(label).dataset.tip).toBe("Starts a new draft — clear the current draft first");
    }
    expect(row("Mention a file").disabled).toBe(false);
  });

  it("appends an @ after a word and opens the mention palette", async () => {
    backendMock.listProjectFiles.mockResolvedValueOnce({ files: ["src/feature.ts"], truncated: false });
    seed("ready");
    renderComposer();
    const input = typeDraft("look at");
    selectDraft(input, 7);
    await act(async () => {});
    openPlus();
    act(() => row("Mention a file").click());
    await act(async () => {});
    expect(draftText(input)).toBe("look at @");
    expect(editor(input).state.selection.main.head).toBe(9);
    const mentionRows = [...document.body.querySelectorAll<HTMLButtonElement>("button")]
      .filter((button) => button.getAttribute("aria-label") === null)
      .map((button) => button.textContent?.trim() ?? "");
    expect(mentionRows).toContain("src/feature.ts");
  });

  it("the attach row clicks the file input and closes the menu", () => {
    seed("ready");
    renderComposer();
    const click = vi.spyOn(imagePicker(), "click").mockImplementation(() => {});
    openPlus();
    act(() => row("Attach files").click());
    expect(click).toHaveBeenCalledOnce();
    expect(document.body.querySelector('[role="menu"]')).toBeNull();
  });
});

describe("Composer options popover (issue #939)", () => {
  const gitBranches = {
    repoRoot: "/p", current: "main", branches: ["main", "feature/x"], defaultBranch: "main",
    upstreamRef: "origin/main", upstreamRemote: "origin", hasUpstream: true, ahead: 0, behind: 2,
    mergeInProgress: false, upstreamFetchedAt: null, upstreamRefreshError: null, defaultRemote: "origin",
  };
  beforeEach(() => {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    });
  });
  // Hand later suites back the non-git default rather than the git snapshot.
  const nonGitListing = backendMock.listBranches.getMockImplementation()!;
  afterEach(() => {
    backendMock.listBranches.mockImplementation(nonGitListing);
    backendMock.pullBranch.mockReset();
    backendMock.pullBranch.mockResolvedValue(undefined);
    useStore.setState({ branchActivity: {} });
  });
  const panel = (): HTMLElement =>
    document.body.querySelector<HTMLElement>('[role="dialog"][aria-label="Prompt options"]')!;
  const escape = (): void => {
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
  };

  it("loads the desktop strip branch cap without the options panel ever opening", async () => {
    backendMock.listBranches.mockResolvedValue(gitBranches);
    seed("ready");
    useStore.setState({ branches: {} });
    renderComposer();
    await act(async () => {});
    expect(panel().hidden).toBe(true);
    expect(pillSegment("branch")).toBeNull();
    const branchCap = document.body.querySelector<HTMLButtonElement>('button[data-pill-segment="branch"]');
    expect(branchCap?.textContent).toContain("main");
    expect(branchCap?.textContent).not.toContain("↓ 2");
    expect(pullCap()?.textContent).toBe("↓ 2");
  });
  it("omits the pull cap when behind === 0", () => {
    seed("ready");
    useStore.setState({ branches: { "/p": { ...gitBranches, behind: 0 } } });
    renderComposer();
    expect(pullCap()).toBeNull();
  });

  it("shows the strip branch chip on an up-to-date default branch and omits it from the Workspace group", async () => {
    const listing = { ...gitBranches, behind: 0 };
    backendMock.listBranches.mockResolvedValue(listing);
    seed("ready");
    useStore.setState({ branches: { "/p": listing } });
    renderComposer();
    await act(async () => {});
    const chip = document.body.querySelector<HTMLButtonElement>('button[data-pill-segment="branch"]');
    expect(chip?.textContent).toContain("main");
    const pill = document.body.querySelector<HTMLButtonElement>('button[data-tip="Prompt options"]')!;
    expect(pill.className).toContain("rounded-l-md");
    expect(pill.className).not.toContain("rounded-md");
    expect(panel().querySelector('section[aria-label="Workspace"] button[aria-expanded]')).toBeNull();
  });

  it.each([
    ["off the default branch", { current: "feature/x" }],
    ["on a detached head", { current: null }],
    ["behind the upstream", { behind: 2 }],
  ] as const)("shows the strip branch chip %s", async (_label, patch) => {
    const listing = { ...gitBranches, behind: 0, ...patch };
    backendMock.listBranches.mockResolvedValue(listing);
    seed("ready");
    useStore.setState({ branches: { "/p": listing } });
    renderComposer();
    await act(async () => {});
    expect(document.body.querySelector('button[data-pill-segment="branch"]')).not.toBeNull();
    expect(panel().querySelector('section[aria-label="Workspace"] button[aria-expanded]')).toBeNull();
  });

  it("omits the strip branch chip and keeps full pill rounding on non-git projects", async () => {
    const listing = {
      ...gitBranches,
      repoRoot: null, current: null, branches: [], defaultBranch: null,
      upstreamRef: null, upstreamRemote: null, hasUpstream: false, ahead: 0, behind: 0,
    };
    backendMock.listBranches.mockResolvedValue(listing);
    seed("ready");
    useStore.setState({ branches: { "/p": listing } });
    renderComposer();
    await act(async () => {});
    expect(document.body.querySelector('button[data-pill-segment="branch"]')).toBeNull();
    const pill = document.body.querySelector<HTMLButtonElement>('button[data-tip="Prompt options"]')!;
    expect(pill.className).toContain("rounded-md");
    expect(pill.className).not.toContain("rounded-l-md");
    expect(panel().querySelector('section[aria-label="Workspace"] button[aria-expanded]')).toBeNull();
  });

  it("clicking the pull cap fast-forwards in one click without opening the options dialog", async () => {
    backendMock.listBranches.mockResolvedValue({ ...gitBranches, behind: 0 });
    seed("ready");
    useStore.setState({ branches: { "/p": gitBranches } });
    renderComposer();
    await act(async () => {
      pullCap()!.click();
    });
    expect(backendMock.pullBranch).toHaveBeenCalledOnce();
    expect(backendMock.pullBranch).toHaveBeenCalledWith("/p");
    expect(panel().hidden).toBe(true);
  });

  it("clicking the pull cap while a session is mid-turn opens the strip BranchChip to the busy pull confirmation without opening prompt options", async () => {
    backendMock.listBranches.mockResolvedValue({ ...gitBranches, behind: 0 });
    seed("running");
    useStore.setState({
      branches: { "/p": gitBranches },
      tabs: [{ tabId: TAB, mode: "rpc-ui", projectCwd: "/p", hidden: false, instanceId: null }],
    });
    renderComposer();
    await act(async () => {
      pullCap()!.click();
    });
    expect(backendMock.pullBranch).not.toHaveBeenCalled();
    expect(panel().hidden).toBe(true);
    const chip = document.body.querySelector<HTMLButtonElement>('button[data-pill-segment="branch"]')!;
    expect(chip.getAttribute("aria-expanded")).toBe("true");
    const pullAnyway = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === "pull anyway",
    );
    expect(pullAnyway).toBeDefined();
    await act(async () => {
      pullAnyway!.click();
    });
    expect(backendMock.pullBranch).toHaveBeenCalledWith("/p");
  });

  it("clicking the pull cap when diverged opens the strip BranchChip showing divergence without opening prompt options", async () => {
    seed("ready");
    useStore.setState({
      branches: { "/p": { ...gitBranches, ahead: 1, behind: 2 } },
    });
    renderComposer();
    expect(pullCap()!.className).toContain("text-copper");
    await act(async () => {
      pullCap()!.click();
    });
    expect(backendMock.pullBranch).not.toHaveBeenCalled();
    expect(panel().hidden).toBe(true);
    const chip = document.body.querySelector<HTMLButtonElement>('button[data-pill-segment="branch"]')!;
    expect(chip.getAttribute("aria-expanded")).toBe("true");
    expect(document.body.textContent).toContain("1 ahead, 2 behind origin/main");
  });

  it("keeps prompt options and strip BranchChip mutually exclusive and closes BranchChip on Escape", async () => {
    backendMock.listBranches.mockResolvedValue(gitBranches);
    seed("ready");
    useStore.setState({ branches: { "/p": gitBranches } });
    renderComposer();
    openOptions();
    expect(panel().hidden).toBe(false);
    const chip = document.body.querySelector<HTMLButtonElement>('button[data-pill-segment="branch"]')!;
    act(() => chip.click());
    await act(async () => {});
    expect(chip.getAttribute("aria-expanded")).toBe("true");
    expect(panel().hidden).toBe(true);

    escape();
    expect(chip.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(chip);
  });
  it("keeps the panel open through a pick in the portaled model palette", async () => {
    const setModel = vi.fn(async () => {});
    const OTHER = { id: "model-y", name: "Model Y", provider: "test", input: ["text"], contextWindow: 1000 };
    seed("ready");
    useStore.setState((s) => ({
      setModel,
      state: { ...s.state!, modelFavorites: ["test/model-y"] },
      rpc: { ...s.rpc, [TAB]: { ...s.rpc[TAB]!, availableModels: [s.rpc[TAB]!.model!, OTHER] } },
    }));
    renderComposer();
    openOptions();
    await act(async () => panel().querySelector<HTMLButtonElement>('button[title="test/model-x"]')!.click());
    const overlays = document.body.querySelectorAll<HTMLElement>("[data-overlay-root]");
    const palette = overlays[overlays.length - 1]!;
    const pick = [...palette.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.includes("Model Y"),
    )!;
    act(() => pick.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })));
    expect(panel().hidden).toBe(false);
    await act(async () => pick.click());
    expect(setModel).toHaveBeenCalledWith(TAB, OTHER);
  });
});

describe("send in background from the hero (issue #982)", () => {
  const launchSession = vi.fn<(projectCwd: string, opts: Record<string, unknown>) => Promise<string | null>>();

  function chord(input: HTMLElement): KeyboardEvent {
    const event = new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, altKey: true, bubbles: true, cancelable: true });
    act(() => input.dispatchEvent(event));
    return event;
  }

  function renderHero(): void {
    const host = document.createElement("div"); host.dataset.tabId = TAB; document.body.append(host); root = createRoot(host);
    act(() => root!.render(<Composer tabId={TAB} active unprompted />));
  }

  beforeEach(() => {
    seed("ready");
    launchSession.mockReset().mockResolvedValue("fresh");
    useStore.setState({ launchSession: launchSession as never });
  });

  it("starts a background session in this project, clears the draft, and prompts nothing here", async () => {
    renderHero();
    const input = typeDraft("  look into the flaky test  ");
    expect(chord(input).defaultPrevented).toBe(true);
    await act(async () => {});

    expect(launchSession).toHaveBeenCalledExactlyOnceWith("/p", expect.objectContaining({
      instanceId: null,
      prompt: "  look into the flaky test  ",
      planMode: false,
      worktree: null,
      background: true,
      private: false,
    }));
    expect(draftText(input)).toBe("");
    expect(document.activeElement).toBe(input);
    expect(sendPrompt).not.toHaveBeenCalled();
  });

  it("gives the draft back when the background spawn never lands", async () => {
    launchSession.mockResolvedValue(null);
    renderHero();
    const input = typeDraft("keep me");
    chord(input);
    await act(async () => {});
    expect(draftText(input)).toBe("keep me");
  });

  it("is unbound past the hero: neither a launch nor a queued follow-up", async () => {
    renderComposer();
    const input = typeDraft("not a follow-up");
    expect(chord(input).defaultPrevented).toBe(true);
    await act(async () => {});
    expect(launchSession).not.toHaveBeenCalled();
    expect(sendPrompt).not.toHaveBeenCalled();
    expect(draftText(input)).toBe("not a follow-up");
  });
});

describe("Composer context halo (issue #1025, round-9: one outline at rest and running)", () => {
  it("rings the idle desktop send button with the rounded-square halo, plain title", () => {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    });
    seed("ready");
    useStore.setState((s) => ({
      rpc: {
        ...s.rpc,
        [TAB]: {
          ...s.rpc[TAB]!,
          session: {
            ...emptySessionRuntime(),
            thinkingLevel: "medium",
            contextUsage: { tokens: 128000, contextWindow: 256000, percent: 50 },
          },
        },
      },
    }));
    renderComposer();
    const send = [...document.body.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent?.trim() === "Send")!;
    expect(send.parentElement!.querySelector("svg[data-progress-halo]")).not.toBeNull();
    expect(send.title).not.toContain("128,000 of 256,000");
  });
});

describe("Composer artifact references", () => {
  const REF: DraftArtifactReference = {
    version: 1, referenceId: "00000000-0000-4000-8000-000000000001", ownerInstanceId: "00000000-0000-4000-8000-000000000002",
    artifactId: "00000000-0000-4000-8000-000000000003", codeRevisionId: "00000000-0000-4000-8000-000000000004", dataSnapshotId: "00000000-0000-4000-8000-000000000005",
    title: "Kept budget", machine: "desktop", snapshotAt: "2026-11-09T06:00:00.000Z", includeData: false, instanceId: null,
    manifestUri: "omp-ui://artifacts/reference/00000000-0000-4000-8000-000000000001/manifest", definitionUri: "omp-ui://artifacts/reference/00000000-0000-4000-8000-000000000001/definition",
  };
  const ACCEPTED: ArtifactRecord = { artifactId: REF.artifactId, ownerInstanceId: REF.ownerInstanceId, title: REF.title, managed: true, currentCodeRevisionId: REF.codeRevisionId, currentDataSnapshotId: REF.dataSnapshotId, generation: 1, keptAt: REF.snapshotAt, createdAt: REF.snapshotAt, updatedAt: REF.snapshotAt, pinnedAt: null, originContext: { kind: "chat" }, sourceDraftId: REF.referenceId, origin: { ownerInstanceId: REF.ownerInstanceId, lineageDir: "saved-lineage", sessionId: null, runtimeKey: null, toolCallId: null, sourceHash: "a".repeat(64), createdAt: REF.snapshotAt } };
  const listArtifacts = backendMock.artifactList;
  const makeReference = backendMock.artifactReference;
  const REFRESH: ArtifactRefreshEntry = { version: 1, refreshRequestId: "00000000-0000-4000-8000-000000000006", artifactId: "00000000-0000-4000-8000-000000000003", title: "Kept budget", datasetIds: ["quarter"] };
  const stashChord = (box: HTMLElement): void => {
    box.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true, altKey: true, bubbles: true, cancelable: true }));
  };
  const stashRow = (text: string): HTMLElement | undefined =>
    [...document.body.querySelectorAll<HTMLElement>('[data-stash-palette] [role="option"]')].find(row => row.textContent?.includes(text));
  const grant = (n: number): DraftArtifactReference => {
    const referenceId = `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    return { ...REF, referenceId, manifestUri: `omp-ui://artifacts/reference/${referenceId}/manifest`, definitionUri: `omp-ui://artifacts/reference/${referenceId}/definition` };
  };
  beforeEach(() => {
    seed("ready");
    listArtifacts.mockResolvedValue({ artifacts: [], nextCursor: null });
    makeReference.mockResolvedValue(REF);
    useStore.setState({ state: { ...state, artifactLibraryEnabled: true }, activeTabId: TAB });
    useStore.getState().attachArtifactReference(TAB, REF);
  });
  it("turns an accepted-artifact @ row into a definition-only grant without sending", async () => {
    useStore.getState().clearArtifactReferences(TAB);
    listArtifacts.mockResolvedValue({ artifacts: [ACCEPTED], nextCursor: null });
    renderComposer();
    const box = typeDraft("compare @Kept");
    await act(async () => {});
    const row = document.body.querySelector<HTMLButtonElement>("button[data-mention-artifact]")!;
    await act(async () => row.click());
    expect(makeReference).toHaveBeenCalledWith({ targetTabId: TAB, artifactId: REF.artifactId, codeRevisionId: REF.codeRevisionId, dataSnapshotId: REF.dataSnapshotId, includeData: false });
    expect(draftText(box)).toBe("compare ");
    expect(useStore.getState().artifactDrafts[TAB]).toEqual([REF]);
    expect(sendPrompt).not.toHaveBeenCalled();
  });
  it("uses the artifact drag MIME only to request a definition-only grant", async () => {
    useStore.getState().clearArtifactReferences(TAB);
    renderComposer();
    const drop = new Event("drop", { bubbles: true, cancelable: true });
    const payload = JSON.stringify({ artifactId: REF.artifactId, codeRevisionId: REF.codeRevisionId, dataSnapshotId: REF.dataSnapshotId, instanceId: null });
    Object.assign(drop, { dataTransfer: { types: [ARTIFACT_DRAG_MIME], getData: (type: string) => type === ARTIFACT_DRAG_MIME ? payload : "", dropEffect: "none" } });
    await act(async () => composerInput().dispatchEvent(drop));
    expect(makeReference).toHaveBeenCalledWith({ targetTabId: TAB, artifactId: REF.artifactId, codeRevisionId: REF.codeRevisionId, dataSnapshotId: REF.dataSnapshotId, includeData: false });
    expect(useStore.getState().artifactDrafts[TAB]).toEqual([REF]);
    expect(sendPrompt).not.toHaveBeenCalled();
  });
  it("sends a reference-only prompt through the final references argument and retains refusals", async () => {
    renderComposer();
    sendPrompt.mockResolvedValueOnce(false);
    const send = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent?.trim().toLowerCase() === "send")!;
    expect(send.disabled).toBe(false);
    await act(async () => send.click());
    expect(sendPrompt).toHaveBeenCalledWith(TAB, "", "prompt", [], [], { annotations: [], references: [], artifactReferences: [REF], refreshes: [] });
    expect(useStore.getState().artifactDrafts[TAB]).toEqual([REF]);
  });
  it("keeps disabled-feature chips and prose until the user removes them", async () => {
    useStore.setState({ state: { ...state, artifactLibraryEnabled: false } });
    renderComposer();
    const box = typeDraft("keep this draft");
    await act(async () => { press(box, "Enter"); });
    expect(sendPrompt).not.toHaveBeenCalled();
    expect(draftText(box)).toBe("keep this draft");
    expect(useStore.getState().artifactDrafts[TAB]).toEqual([REF]);
    const remove = document.body.querySelector<HTMLButtonElement>('button[aria-label="' + `Remove ${REF.title} reference` + '"]')!;
    act(() => remove.click());
    expect(useStore.getState().artifactDrafts[TAB]).toEqual([]);
  });
  it.each([true, false])("never consumes artifact references for shell or slash commands with the gate %s", async (artifactLibraryEnabled) => {
    const shell = vi.fn(async () => {});
    const slash = vi.fn(async () => {});
    useStore.setState({ runShellCommand: shell, runSlashCommand: slash, state: { ...state, artifactLibraryEnabled } });
    renderComposer();
    const box = typeDraft("!echo hello");
    await act(async () => { press(box, "Enter"); });
    expect(shell).toHaveBeenCalledWith(TAB, "echo hello", { excludeFromContext: false });
    expect(useStore.getState().artifactDrafts[TAB]).toEqual([REF]);
    typeDraft("/compact");
    await act(async () => { press(box, "Enter"); });
    expect(slash).toHaveBeenCalledWith(TAB, "/compact");
    expect(useStore.getState().artifactDrafts[TAB]).toEqual([REF]);
    expect(sendPrompt).not.toHaveBeenCalled();
    expect(abortAndPrompt).not.toHaveBeenCalled();
    expect(makeReference).not.toHaveBeenCalled();
  });
  it("answers extensions without consuming artifact references even while the feature is off", async () => {
    Object.defineProperty(window, "matchMedia", { configurable: true, value: vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })) });
    useStore.setState(current => ({ state: { ...state, artifactLibraryEnabled: false }, rpc: { ...current.rpc, [TAB]: { ...current.rpc[TAB]!, extensionQueue: [{ id: "artifact-question", method: "editor", title: "Answer" }] } } }));
    renderRpcTab();
    const box = typeDraft("answer only");
    await act(async () => { press(box, "Enter"); });
    expect(sendPrompt).not.toHaveBeenCalled();
    expect(backendMock.rpcSend).toHaveBeenCalledWith(TAB, { type: "extension_ui_response", id: "artifact-question", value: "answer only" });
    expect(useStore.getState().artifactDrafts[TAB]).toEqual([REF]);
  });
  it("sends a reference-only draft as a prompt rather than an empty extension answer", async () => {
    Object.defineProperty(window, "matchMedia", { configurable: true, value: vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })) });
    useStore.setState(current => ({ rpc: { ...current.rpc, [TAB]: { ...current.rpc[TAB]!, extensionQueue: [{ id: "artifact-question", method: "editor", title: "Answer" }] } } }));
    renderRpcTab();
    const box = composerInput();
    await act(async () => { press(box, "Enter"); });
    expect(sendPrompt).toHaveBeenCalledWith(TAB, "", "prompt", [], [], { annotations: [], references: [], artifactReferences: [REF], refreshes: [] });
    expect(backendMock.rpcSend).not.toHaveBeenCalledWith(TAB, expect.objectContaining({ type: "extension_ui_response" }));
    expect(useStore.getState().rpc[TAB]!.extensionQueue).toEqual([{ id: "artifact-question", method: "editor", title: "Answer" }]);
  });
  it("refuses a foreign artifact drag without replacing existing consent chips", async () => {
    renderComposer();
    const drop = new Event("drop", { bubbles: true, cancelable: true });
    const payload = JSON.stringify({ artifactId: REF.artifactId, codeRevisionId: REF.codeRevisionId, dataSnapshotId: REF.dataSnapshotId, instanceId: REF.ownerInstanceId });
    Object.assign(drop, { dataTransfer: { types: [ARTIFACT_DRAG_MIME], getData: (type: string) => type === ARTIFACT_DRAG_MIME ? payload : "", dropEffect: "none" } });
    await act(async () => composerInput().dispatchEvent(drop));
    expect(makeReference).not.toHaveBeenCalled();
    expect(sendPrompt).not.toHaveBeenCalled();
    expect(useStore.getState().artifactDrafts[TAB]).toEqual([REF]);
  });
  it("renders a removable refresh chip without touching the prose draft", async () => {
    renderComposer();
    const box = typeDraft("My existing draft");
    await act(async () => { useStore.getState().attachArtifactRefresh(TAB, REFRESH); });
    expect(draftText(box)).toBe("My existing draft");
    const chip = document.body.querySelector('[aria-label="' + `Refresh request: ${REFRESH.title}` + '"]')!;
    expect(chip.textContent).toContain(REFRESH.title);
    expect(chip.textContent).not.toContain(REFRESH.refreshRequestId);
    expect(chip.getAttribute("data-tip")).toContain(REFRESH.refreshRequestId);
    expect(chip.getAttribute("data-tip")).toContain(REFRESH.datasetIds.join(", "));
    expect(sendPrompt).not.toHaveBeenCalled();
    const remove = document.body.querySelector<HTMLButtonElement>('button[aria-label="' + `Remove refresh request for ${REFRESH.title}` + '"]')!;
    act(() => remove.click());
    expect(useStore.getState().artifactRefreshDrafts[TAB] ?? []).toEqual([]);
  });
  it("shows the dataset count only when a refresh spans several datasets", async () => {
    const multi: ArtifactRefreshEntry = { ...REFRESH, refreshRequestId: "00000000-0000-4000-8000-000000000007", artifactId: "00000000-0000-4000-8000-000000000008", title: "Wide budget", datasetIds: ["quarter", "annual"] };
    renderComposer();
    await act(async () => { useStore.getState().attachArtifactRefresh(TAB, multi); });
    const chip = document.body.querySelector('[aria-label="' + `Refresh request: ${multi.title}` + '"]')!;
    expect(chip.textContent).toContain("(2)");
    await act(async () => { useStore.getState().attachArtifactRefresh(TAB, REFRESH); });
    const single = document.body.querySelector('[aria-label="' + `Refresh request: ${REFRESH.title}` + '"]')!;
    expect(single.textContent).not.toContain("(");
  });
  it("sends a refresh-only draft with the refreshes attachment and no prose", async () => {
    useStore.getState().clearArtifactReferences(TAB);
    renderComposer();
    await act(async () => { useStore.getState().attachArtifactRefresh(TAB, REFRESH); });
    const send = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent?.trim().toLowerCase() === "send")!;
    expect(send.disabled).toBe(false);
    await act(async () => send.click());
    expect(sendPrompt).toHaveBeenCalledWith(TAB, "", "prompt", [], [], { annotations: [], references: [], artifactReferences: [], refreshes: [REFRESH] });
  });
  it("drops the pending refresh with a warning when the draft launches in the background", async () => {
    const notices: Array<[string, string]> = [];
    useStore.setState({ launchSession: vi.fn(async () => "fresh"), appendNotice: (tabId: string, message: string) => { notices.push([tabId, message]); } });
    const host = document.createElement("div"); host.dataset.tabId = TAB; document.body.append(host); root = createRoot(host);
    act(() => root!.render(<Composer tabId={TAB} active unprompted />));
    await act(async () => { useStore.getState().attachArtifactRefresh(TAB, REFRESH); });
    const box = typeDraft("background ask");
    act(() => box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, altKey: true, bubbles: true, cancelable: true })));
    await act(async () => {});
    expect(useStore.getState().artifactRefreshDrafts[TAB] ?? []).toEqual([]);
    expect(notices).toContainEqual([TAB, "The pending refresh request belonged to this session's old tab and was dropped. Prepare a new refresh from the library."]);
  });
  it("parks and restores artifact chips with a stashed draft", async () => {
    renderComposer();
    const box = typeDraft("stashed artifact request");
    const stash = () => box.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true, altKey: true, bubbles: true, cancelable: true }));
    await act(async () => { stash(); });
    expect(useStore.getState().artifactDrafts[TAB]).toEqual([]);
    expect(draftText(box)).toBe("");
    act(() => { stash(); });
    const row = [...document.body.querySelectorAll<HTMLElement>('[data-stash-palette] [role="option"]')].find(entry => entry.textContent?.includes("stashed artifact request"))!;
    await act(async () => row.querySelector<HTMLButtonElement>("button")!.click());
    expect(useStore.getState().artifactDrafts[TAB]).toEqual([REF]);
    expect(draftText(box)).toBe("stashed artifact request");
  });
  it("restores exact same-version grants from a stash without merging their consent", async () => {
    const prepared = grant(20);
    const second = { ...prepared, includeData: true, dataUri: `omp-ui://artifacts/reference/${prepared.referenceId}/state` };
    await stashDraft({ text: "separate artifact grants", images: [], documents: [], annotations: [], artifactReferences: [REF, second] });
    useStore.getState().clearArtifactReferences(TAB);
    renderComposer();
    const box = composerInput();
    act(() => stashChord(box));
    await act(async () => stashRow("separate artifact grants")!.querySelector<HTMLButtonElement>("button")!.click());
    expect(draftText(box)).toBe("separate artifact grants");
    expect(useStore.getState().artifactDrafts[TAB]).toEqual([REF, second]);
    expect(sendPrompt).not.toHaveBeenCalled();
  });
  it("parks a refresh chip with its draft and re-attaches it on the tab that prepared it", async () => {
    await stashDraft({ text: "same-tab refresh draft", images: [], documents: [], annotations: [], artifactRefreshes: [REFRESH], artifactRefreshTabId: TAB });
    useStore.getState().clearArtifactReferences(TAB);
    renderComposer();
    const box = composerInput();
    act(() => stashChord(box));
    const row = stashRow("same-tab refresh draft")!;
    expect(row.textContent).toContain(`↻ ${REFRESH.title}`);
    await act(async () => row.querySelector<HTMLButtonElement>("button")!.click());
    expect(draftText(box)).toBe("same-tab refresh draft");
    expect(useStore.getState().artifactRefreshDrafts[TAB]).toEqual([REFRESH]);
    expect(sendPrompt).not.toHaveBeenCalled();
  });
  it("refuses a whole stash whose refresh belongs to another tab and warns", async () => {
    const notices: Array<[string, string]> = [];
    useStore.setState({ appendNotice: (tabId: string, message: string) => { notices.push([tabId, message]); } });
    const draft = await stashDraft({ text: "foreign-tab refresh draft", images: [], documents: [], annotations: [], artifactRefreshes: [REFRESH], artifactRefreshTabId: "tab-somewhere-else" });
    useStore.getState().clearArtifactReferences(TAB);
    renderComposer();
    const box = composerInput();
    act(() => stashChord(box));
    await act(async () => stashRow("foreign-tab refresh draft")!.querySelector<HTMLButtonElement>("button")!.click());
    expect(notices).toContainEqual([TAB, "This refresh request belongs to the session it was prepared for and cannot move with a stashed draft. Prepare a new refresh from the library."]);
    expect(draftText(box)).toBe("");
    expect(useStore.getState().artifactRefreshDrafts[TAB] ?? []).toEqual([]);
    act(() => stashChord(box));
    expect(stashRow("foreign-tab refresh draft")).toBeDefined();
    await act(async () => { expect(await takeStashedDraft(draft.id)).toEqual(draft); });
  });
  it.each(["foreign", "over-limit"] as const)("keeps a %s artifact stash available instead of consuming it", async (reason) => {
    const artifactReferences = reason === "foreign"
      ? [{ ...REF, instanceId: REF.ownerInstanceId }]
      : Array.from({ length: MAX_ARTIFACT_REFERENCES + 1 }, (_, n) => grant(n + 30));
    const text = `preserved ${reason} artifact stash`;
    const draft = await stashDraft({ text, images: [], documents: [], annotations: [], artifactReferences });
    useStore.getState().clearArtifactReferences(TAB);
    renderComposer();
    const box = composerInput();
    act(() => stashChord(box));
    await act(async () => stashRow(text)!.querySelector<HTMLButtonElement>("button")!.click());
    expect(draftText(box)).toBe("");
    expect(useStore.getState().artifactDrafts[TAB]).toBeUndefined();
    expect(sendPrompt).not.toHaveBeenCalled();
    act(() => stashChord(box));
    expect(stashRow(text)).toBeDefined();
    await act(async () => { expect(await takeStashedDraft(draft.id)).toEqual(draft); });
  });
});

// The `?` side-question draft (issue #1233): on a native tab whose omp speaks
// the native btw verb, a `? <question>` draft rides submitSideQuestionDraft —
// never sendPrompt — and a refusal puts the draft back. A bare `?`, an old
// omp, or an attachment-bearing draft keeps today's prompt behavior.
describe("Composer side-question draft (issue #1233)", () => {
  function seedBtwRoute(ompVersion: string | null): void {
    useStore.setState((s) => ({
      rpc: {
        ...s.rpc,
        [TAB]: { ...s.rpc[TAB]!, capabilities: { ...gateSnapshot([]), ompVersion } },
      },
    }));
  }

  it("routes a ? draft through the native btw dispatch and clears the box", async () => {
    seed("ready");
    seedBtwRoute("18.7.0");
    const draft = vi.fn(async (): Promise<boolean> => true);
    useStore.setState({ submitSideQuestionDraft: draft });
    renderComposer();
    const box = typeDraft("? what did we just change?");
    await act(async () => { press(box, "Enter"); });
    expect(draft).toHaveBeenCalledWith(TAB, "what did we just change?");
    expect(sendPrompt).not.toHaveBeenCalled();
    expect(draftText(box)).toBe("");
  });

  it("shows the side-question chip while the draft is claimed", () => {
    seed("ready");
    seedBtwRoute("18.7.0");
    renderComposer();
    typeDraft("? still there?");
    expect(document.body.textContent).toContain("? side question");
  });

  it("hides the chip below the omp floor and sends the draft as typed", async () => {
    seed("ready");
    seedBtwRoute("18.6.2");
    const draft = vi.fn(async (): Promise<boolean> => true);
    useStore.setState({ submitSideQuestionDraft: draft });
    renderComposer();
    const box = typeDraft("? what changed?");
    await act(async () => { press(box, "Enter"); });
    expect(draft).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain("? side question");
    expect(sendPrompt).toHaveBeenCalledWith(TAB, "? what changed?", "prompt", [], [], { annotations: [], references: [], artifactReferences: [], refreshes: [] });
  });

  it("sends a bare ? as ordinary text instead of an empty side question", async () => {
    seed("ready");
    seedBtwRoute("18.7.0");
    const draft = vi.fn(async (): Promise<boolean> => true);
    useStore.setState({ submitSideQuestionDraft: draft });
    renderComposer();
    const box = typeDraft("?");
    await act(async () => { press(box, "Enter"); });
    expect(draft).not.toHaveBeenCalled();
    expect(sendPrompt).toHaveBeenCalledWith(TAB, "?", "prompt", [], [], { annotations: [], references: [], artifactReferences: [], refreshes: [] });
  });

  it("returns the draft to the box when the side question is refused", async () => {
    seed("ready");
    seedBtwRoute("18.7.0");
    useStore.setState({ submitSideQuestionDraft: async (): Promise<boolean> => false });
    renderComposer();
    const box = typeDraft("? keep me intact");
    await act(async () => { press(box, "Enter"); });
    expect(draftText(box)).toBe("? keep me intact");
  });

  it("sends a draft carrying an image as the plain prompt it was", async () => {
    clipboardImageMock.readImageFiles.mockResolvedValueOnce({ images: [IMAGE_ONE], rejected: [] });
    seed("ready");
    seedBtwRoute("18.7.0");
    const draft = vi.fn(async (): Promise<boolean> => true);
    useStore.setState({ submitSideQuestionDraft: draft });
    renderComposer();
    await act(async () => {
      choose(imagePicker(), [new File(["one"], "one.png", { type: "image/png" })], "pick");
      await Promise.resolve();
    });
    const box = typeDraft("? look at this");
    await act(async () => { press(box, "Enter"); });
    expect(draft).not.toHaveBeenCalled();
    expect(sendPrompt).toHaveBeenCalledWith(TAB, "? look at this", "prompt", [IMAGE_ONE], [], { annotations: [], references: [], artifactReferences: [], refreshes: [] });
  });

  it("never answers a pending dialog with a side-question draft", async () => {
    // Upstream `#draftSkipsAsk`: a btw-mode draft is not the dialog's answer.
    seed("ready");
    seedBtwRoute("18.7.0");
    useStore.setState((s) => ({
      rpc: { ...s.rpc, [TAB]: { ...s.rpc[TAB]!, extensionQueue: [{ id: "q", method: "input", title: "Pick?" }] } },
    }));
    const draft = vi.fn(async (): Promise<boolean> => true);
    useStore.setState({ submitSideQuestionDraft: draft });
    renderComposer();
    const box = typeDraft("? answer to your dialog?");
    await act(async () => { press(box, "Enter"); });
    expect(draft).toHaveBeenCalledWith(TAB, "answer to your dialog?");
    const answered = backendMock.rpcSend.mock.calls
      .map((call) => call[1] as Record<string, unknown>)
      .filter((frame) => frame.type === "extension_ui_response");
    expect(answered).toEqual([]);
  });
});

describe("Composer skip & send with a multi-question ask (issue #1234)", () => {
  const flush = async (): Promise<void> => { await act(async () => {}); };
  // The probed wire frame: method:"ask" carries questions and no title.
  const ASK_FRAME = {
    id: "ask1",
    method: "ask",
    questions: [
      { id: "db", question: "Which database?", options: [{ label: "Postgres" }, { label: "SQLite" }], recommended: 1 },
      { id: "features", question: "Which features?", options: [{ label: "Auth" }], multi: true },
    ],
  };
  function desktop(): void {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    });
  }
  function seedQueue(frames: unknown[]): void {
    seed("ready");
    useStore.setState((s) => ({
      rpc: { ...s.rpc, [TAB]: { ...s.rpc[TAB]!, extensionQueue: frames } },
    }));
  }
  const answerFrames = () =>
    backendMock.rpcSend.mock.calls
      .map((call) => call[1] as Record<string, unknown>)
      .filter((frame) => frame.type === "extension_ui_response");

  it("settles the ask cancelled before sending the draft as a prompt", async () => {
    desktop();
    seedQueue([ASK_FRAME]);
    renderRpcTab();
    const box = typeDraft("let's just talk");
    press(box, "Enter");
    await flush();
    // One response — the bare cancel. A skip sends no partial answers (the
    // form was never touched here, and upstream never carries them anyway).
    expect(answerFrames()).toEqual([{ type: "extension_ui_response", id: "ask1", cancelled: true }]);
    expect(sendPrompt).toHaveBeenCalledWith(TAB, "let's just talk", "prompt", [], [], { annotations: [], references: [], artifactReferences: [], refreshes: [] });
    expect(draftText(box)).toBe("");
  });

  it("shows the skip placeholder and names the send control while an ask waits", () => {
    desktop();
    seedQueue([ASK_FRAME]);
    renderRpcTab();
    expect(composerInput().getAttribute("aria-placeholder")).toContain("skips the questions");
    const send = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
      (candidate) => candidate.textContent?.trim() === "skip & send",
    );
    // The label appears with a plain draft: an empty box promises nothing.
    expect(send).toBeUndefined();
    typeDraft("anything");
    const pill = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
      (candidate) => candidate.textContent?.trim() === "skip & send",
    )!;
    expect(pill.dataset.tip).toContain("Settle the questions above unanswered");
  });

  it("leaves the keyboard to the form when the tab mounts over a waiting ask", () => {
    // The composer's mount autofocus would otherwise yank the caret out of
    // the card (caught in the live proof): upstream mounts an ask with the
    // keys, so the draft yields while one waits and takes them back after.
    desktop();
    seedQueue([ASK_FRAME]);
    renderRpcTab();
    const scope = document.querySelector(`[data-tab-id="${TAB}"]`)!;
    const active = document.activeElement as HTMLElement | null;
    expect(active).not.toBeNull();
    expect(scope.contains(active)).toBe(true);
    expect(active!.closest(".cm-editor")).toBeNull();
    // Dismissing the form hands the keyboard back to the draft.
    act(() => useStore.setState((s) => ({
      rpc: { ...s.rpc, [TAB]: { ...s.rpc[TAB]!, extensionQueue: [] } },
    })));
    const back = document.activeElement as HTMLElement | null;
    expect(back?.closest(".cm-editor")).not.toBeNull();
  });

  it("keeps slash commands off the skip route", () => {
    desktop();
    useStore.setState({ runSlashCommand });
    seedQueue([ASK_FRAME]);
    renderRpcTab();
    const box = typeDraft("/compact");
    press(box, "Enter");
    expect(runSlashCommand).toHaveBeenCalledWith(TAB, "/compact");
    expect(answerFrames()).toHaveLength(0);
  });

  it("routes a ? side question around the ask without settling it (issue #1233 ordering)", async () => {
    // The btw branch runs before both dialog-answer paths: an ask stays held
    // while a side question goes out (upstream's isBtwFocused excludes it).
    desktop();
    seedQueue([ASK_FRAME]);
    useStore.setState((s) => ({
      rpc: { ...s.rpc, [TAB]: { ...s.rpc[TAB]!, capabilities: { ...gateSnapshot([]), ompVersion: "18.7.0" } } },
    }));
    const draft = vi.fn(async (): Promise<boolean> => true);
    useStore.setState({ submitSideQuestionDraft: draft });
    renderRpcTab();
    const box = typeDraft("? quick aside");
    press(box, "Enter");
    await flush();
    expect(draft).toHaveBeenCalledWith(TAB, "quick aside");
    expect(answerFrames()).toHaveLength(0);
    expect(sendPrompt).not.toHaveBeenCalled();
  });

  it("follows up an aside only while its topic is still in the history (issue #1987)", async () => {
    seed("running");
    const topic = { id: "gone", question: "q", answer: "a", status: "complete" as const, updatedAt: 1 };
    const patch = (rpc: Partial<RpcTabState>): void =>
      useStore.setState((s) => ({ rpc: { ...s.rpc, [TAB]: { ...s.rpc[TAB]!, ...rpc } } }));
    patch({
      capabilities: { ...gateSnapshot([]), ompVersion: "19.8.11" },
      asideCards: [
        {
          id: "aside-1", recordId: "gone", turnIndex: 0, question: "q", answer: "a", injectText: null,
          status: "complete", delivery: "pending", afterItemId: null, parked: true, folded: true,
          userExpanded: false, settledAtMs: 1, mainTurnsSinceSettled: 0,
        },
      ],
      sideQuestions: { available: true, active: null, publishedAt: 1, topics: [{ ...topic, turns: [topic] }] },
    });
    const ask = vi.fn(async (): Promise<boolean> => true);
    useStore.setState({
      askSideQuestion: ask,
      steeringTargetSettings: { "": "aside", "/project": "aside", [state.projects[0]!.project.path]: "aside" },
    });
    renderComposer();
    press(typeDraft("first aside"), "Enter");
    await flush();
    expect(ask).toHaveBeenLastCalledWith(TAB, "first aside", "gone", undefined, { aside: true });
    act(() => patch({ sideQuestions: { available: true, active: null, publishedAt: 2, topics: [] } }));
    press(typeDraft("second aside"), "Enter");
    await flush();
    expect(ask).toHaveBeenLastCalledWith(TAB, "second aside", undefined, undefined, { aside: true });
  });

  it("sends an image-only draft as a prompt without settling the ask", async () => {
    // Attachments alone are not "the message" upstream skips on; the cancel
    // only rides a plain text draft.
    desktop();
    clipboardImageMock.readImageFiles.mockResolvedValueOnce({ images: [IMAGE_ONE], rejected: [] });
    seedQueue([ASK_FRAME]);
    renderRpcTab();
    await act(async () => {
      choose(imagePicker(), [new File(["one"], "one.png", { type: "image/png" })], "pick");
      await Promise.resolve();
    });
    press(composerInput(), "Enter");
    await flush();
    expect(answerFrames()).toHaveLength(0);
    expect(sendPrompt).toHaveBeenCalledWith(
      TAB,
      "",
      "prompt",
      [IMAGE_ONE],
      [],
      { annotations: [], references: [], artifactReferences: [], refreshes: [] },
    );
  });

  it("leaves the steering path untouched in the compact shell", () => {
    // No desktop(): a compact send with an ask queued prompts as today — the
    // sheet never promises skip & send and settles nothing.
    seedQueue([ASK_FRAME]);
    renderRpcTab();
    const box = typeDraft("compact steer");
    press(box, "Enter");
    expect(sendPrompt).toHaveBeenCalledWith(TAB, "compact steer", "prompt", [], [], { annotations: [], references: [], artifactReferences: [], refreshes: [] });
    expect(answerFrames()).toHaveLength(0);
  });

  it("treats a whole-HTML-form ask like an ask for Skip & send, placeholder, and focus yield (issue #1271)", async () => {
    const FORM_FRAME = {
      id: "form1",
      method: "form",
      html: '<form><p>Which store?</p><label><input type="radio" name="db" value="sqlite" checked> SQLite</label></form>',
    };
    desktop();
    seedQueue([FORM_FRAME]);
    renderRpcTab();
    // Mount autofocus yields to the waiting form card instead of yanking focus to the composer.
    const active = document.activeElement as HTMLElement | null;
    expect(active).not.toBeNull();
    expect(active!.closest(".cm-editor")).toBeNull();
    expect(composerInput().getAttribute("aria-placeholder")).toContain("skips the questions");
    const box = typeDraft("skip the form");
    const pill = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
      (candidate) => candidate.textContent?.trim() === "skip & send",
    );
    expect(pill).toBeDefined();
    press(box, "Enter");
    await flush();
    expect(answerFrames()).toEqual([{ type: "extension_ui_response", id: "form1", cancelled: true }]);
    expect(sendPrompt).toHaveBeenCalledWith(TAB, "skip the form", "prompt", [], [], { annotations: [], references: [], artifactReferences: [], refreshes: [] });
  });
});

describe("Composer next-message prediction ghost (issue #1239)", () => {
  const PREDICTED = "Sounds good — ship it.";
  /** requestId the hook asked for, captured from the mocked bridge action. */
  let asked: Array<[string, string]>;

  beforeEach(() => {
    vi.useFakeTimers();
    asked = [];
    // The file default stubs every media query as matching (compact sheet);
    // predictions ride the full composer only, so this suite runs desktop.
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn(() => ({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    });
    useStore.setState({
      requestComposerPrediction: async (tabId: string, requestId: string): Promise<void> => {
        asked.push([tabId, requestId]);
      },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function elapse(ms: number): void {
    act(() => vi.advanceTimersByTime(ms));
  }

  /** The composer's placeholder text, or null while CodeMirror paints none. */
  function placeholderText(): string | null {
    return document.querySelector(".cm-placeholder")?.textContent ?? null;
  }

  /** ready → the grace elapses → the hook has asked (or declined) once. */
  async function settleAndArm(predictions: RpcTabState["composerPredictions"]): Promise<void> {
    seed("running");
    useStore.setState((s) => ({
      rpc: { ...s.rpc, [TAB]: { ...s.rpc[TAB]!, composerPredictions: predictions } },
    }));
    renderComposer();
    await act(async () => {
      useStore.setState((s) => ({
        rpc: { ...s.rpc, [TAB]: { ...s.rpc[TAB]!, status: "ready" } },
      }));
    });
    elapse(500);
  }

  function publishResult(requestId: string, ok: boolean, revision = 2): void {
    act(() => {
      useStore.setState((s) => ({
        rpc: {
          ...s.rpc,
          [TAB]: {
            ...s.rpc[TAB]!,
            composerPredictions: {
              version: 1,
              processKey: "p",
              revision,
              available: true,
              unavailable: null,
              result: ok
                ? { requestId, ok: true, choices: [PREDICTED, "Run the tests first"] }
                : { requestId, ok: false, reason: "skipped" },
            },
          },
        },
      }));
    });
  }

  it("arms exactly one billed request when the turn settles over an empty focused composer", async () => {
    await settleAndArm({ version: 1, processKey: "p", revision: 1, available: true, unavailable: null, result: null });
    expect(asked).toEqual([[TAB, expect.any(String)]]);
    // The idle placeholder stays ordinary while nothing has answered yet.
    expect(placeholderText()).toBe("Message the agent… · / commands · @ files");
  });

  it("paints the correlated choice as the empty composer's placeholder and chips the billed request", async () => {
    await settleAndArm({ version: 1, processKey: "p", revision: 1, available: true, unavailable: null, result: null });
    publishResult(asked[0]![1], true);
    expect(placeholderText()).toBe(PREDICTED);
    // The empty draft shows only choices[0]; the rest wait for Tab (#1030).
    expect(document.body.textContent).not.toContain("Run the tests first");
    const chip = [...document.body.querySelectorAll<HTMLElement>("*")].find(
      (element) => element.textContent?.trim() === "Next message",
    );
    expect(chip).toBeDefined();
    expect(chip!.dataset.tip).toContain("one extra model request");
  });

  it("Tab inserts the prediction into the draft and never sends it", async () => {
    await settleAndArm({ version: 1, processKey: "p", revision: 1, available: true, unavailable: null, result: null });
    publishResult(asked[0]![1], true);
    const box = composerInput();
    const tab = press(box, "Tab");
    expect(tab.defaultPrevented).toBe(true);
    expect(draftText(box)).toBe(PREDICTED);
    expect(sendPrompt).not.toHaveBeenCalled();
    // The ghost retires with the draft it belonged to.
    expect(placeholderText()).not.toBe(PREDICTED);
  });

  it("→ inserts it too; a second Tab opens the alternatives list, never a send", async () => {
    await settleAndArm({ version: 1, processKey: "p", revision: 1, available: true, unavailable: null, result: null });
    publishResult(asked[0]![1], true);
    const box = composerInput();
    expect(press(box, "ArrowRight").defaultPrevented).toBe(true);
    expect(draftText(box)).toBe(PREDICTED);
    selectDraft(box, PREDICTED.length);
    // The buffer equals one of two predictions: Tab opens their list instead
    // of extending (#1030) — and Right never opens it (it stays cursor
    // movement; only the list's own absence proves that here).
    press(box, "ArrowRight");
    expect(document.querySelector("[data-prediction-picklist]")).toBeNull();
    const tab = press(box, "Tab");
    expect(tab.defaultPrevented).toBe(true);
    expect(draftText(box)).toBe(PREDICTED);
    expect(sendPrompt).not.toHaveBeenCalled();
    expect(asked).toHaveLength(1);
    expect(document.querySelector("[data-prediction-picklist]")).not.toBeNull();
  });

  it("the first keystroke retires the placeholder", async () => {
    await settleAndArm({ version: 1, processKey: "p", revision: 1, available: true, unavailable: null, result: null });
    publishResult(asked[0]![1], true);
    expect(placeholderText()).toBe(PREDICTED);
    const box = typeDraft("z");
    expect(placeholderText()).not.toBe(PREDICTED);
    press(box, "Tab");
    expect(draftText(box)).toBe("z");
  });

  it("a bridge-off publish keeps the placeholder ordinary and bills nothing", async () => {
    await settleAndArm({
      version: 1,
      processKey: "p",
      revision: 1,
      available: false,
      unavailable: "settings-off",
      result: null,
    });
    expect(asked).toHaveLength(0);
    expect(placeholderText()).toBe("Message the agent… · / commands · @ files");
  });

  it("a declined prediction leaves the placeholder ordinary", async () => {
    await settleAndArm({ version: 1, processKey: "p", revision: 1, available: true, unavailable: null, result: null });
    publishResult(asked[0]![1], false);
    expect(placeholderText()).toBe("Message the agent… · / commands · @ files");
    expect(press(composerInput(), "Tab").defaultPrevented).toBe(false);
  });

  it("no prediction is asked for while an extension dialog holds the composer", async () => {
    seed("running");
    useStore.setState((s) => ({
      rpc: {
        ...s.rpc,
        [TAB]: {
          ...s.rpc[TAB]!,
          composerPredictions: { version: 1, processKey: "p", revision: 1, available: true, unavailable: null, result: null },
          extensionQueue: [{ type: "extension_ui_request", id: "d1", method: "notify", message: "hold" }],
        },
      },
    }));
    renderComposer();
    await act(async () => {
      useStore.setState((s) => ({
        rpc: { ...s.rpc, [TAB]: { ...s.rpc[TAB]!, status: "ready" } },
      }));
    });
    elapse(500);
    expect(asked).toHaveLength(0);
  });

  // ── #1030: typing ghosts the first MATCHING alternative; Tab opens the pick list ──

  function publishChoices(choices: string[], revision = 2): void {
    act(() => {
      useStore.setState((s) => ({
        rpc: {
          ...s.rpc,
          [TAB]: {
            ...s.rpc[TAB]!,
            composerPredictions: {
              version: 1,
              processKey: "p",
              revision,
              available: true,
              unavailable: null,
              result: { requestId: asked[0]![1], ok: true, choices },
            },
          },
        },
      }));
    });
  }

  function pickList(): HTMLElement | null {
    return document.querySelector<HTMLElement>("[data-prediction-picklist]");
  }

  function ghostText(): string | null {
    return document.body.querySelector("[data-ghost-suffix]")?.textContent ?? null;
  }

  function hintText(): string | null {
    return document.body.querySelector("[data-ghost-hint]")?.textContent ?? null;
  }

  it("typing letters ghosts the first matching alternative over a non-empty draft", async () => {
    await settleAndArm({ version: 1, processKey: "p", revision: 1, available: true, unavailable: null, result: null });
    publishChoices(["Run the tests", "Run the build"]);
    const box = typeDraft("Run ");
    // The placeholder retires (draft non-empty); the ghost widget takes over.
    expect(placeholderText()).not.toBe("Run the tests");
    expect(ghostText()).toBe("the tests");
    // Past the divergence only the second matches — and its Tab inserts, no send.
    typeDraft("Run the bu");
    expect(ghostText()).toBe("ild");
    expect(press(box, "Tab").defaultPrevented).toBe(true);
    expect(draftText(box)).toBe("Run the build");
    expect(sendPrompt).not.toHaveBeenCalled();
  });

  it("Tab over an inserted alternative opens the pick list; choosing swaps the draft", async () => {
    await settleAndArm({ version: 1, processKey: "p", revision: 1, available: true, unavailable: null, result: null });
    publishChoices(["Sounds good — ship it.", "Run the tests first", "Just merge it"]);
    const box = composerInput();
    press(box, "Tab");
    expect(draftText(box)).toBe("Sounds good — ship it.");
    // The inserted choice of ≥2 shows no extending ghost, only the hint.
    expect(ghostText()).toBeNull();
    expect(hintText()).toBe(" · tab 2 more");
    press(box, "Tab");
    const list = pickList();
    expect(list).not.toBeNull();
    expect(list!.getAttribute("role")).toBe("listbox");
    const options = [...list!.querySelectorAll('[role="option"]')];
    expect(options.map((row) => row.textContent?.trim())).toEqual([
      "Sounds good — ship it.",
      "Run the tests first",
      "Just merge it",
    ]);
    // The list opens with the buffer's own choice selected.
    expect(options[0]!.getAttribute("aria-selected")).toBe("true");
    // Down moves, Enter swaps in the new one — never sends, focus stays.
    press(box, "ArrowDown");
    expect(options[1]!.getAttribute("aria-selected")).toBe("true");
    press(box, "Enter");
    expect(draftText(box)).toBe("Run the tests first");
    expect(sendPrompt).not.toHaveBeenCalled();
    expect(pickList()).toBeNull();
    // The swapped-in choice hints again.
    expect(hintText()).toBe(" · tab 2 more");
  });

  it("Tab inside the open list chooses; Escape closes without touching the draft", async () => {
    await settleAndArm({ version: 1, processKey: "p", revision: 1, available: true, unavailable: null, result: null });
    publishChoices(["Sounds good — ship it.", "Run the tests first"]);
    const box = composerInput();
    press(box, "Tab"); // accept choices[0]
    press(box, "Tab"); // open the list
    expect(pickList()).not.toBeNull();
    press(box, "ArrowDown");
    press(box, "Tab"); // Tab inside the list chooses the selection
    expect(draftText(box)).toBe("Run the tests first");
    press(box, "Tab"); // open again
    press(box, "ArrowUp");
    const escape = press(box, "Escape");
    expect(escape.defaultPrevented).toBe(true);
    expect(pickList()).toBeNull();
    expect(draftText(box)).toBe("Run the tests first");
    expect(abortAgent).not.toHaveBeenCalled(); // Escape belonged to the list
  });

  it("→ at the draft's end chooses the selected row too (upstream assist parity)", async () => {
    await settleAndArm({ version: 1, processKey: "p", revision: 1, available: true, unavailable: null, result: null });
    publishChoices(["Sounds good — ship it.", "Run the tests first"]);
    const box = composerInput();
    press(box, "Tab"); // accept choices[0]
    press(box, "Tab"); // open the list
    press(box, "ArrowDown");
    expect(press(box, "ArrowRight").defaultPrevented).toBe(true);
    expect(draftText(box)).toBe("Run the tests first");
    expect(pickList()).toBeNull();
    // Mid-line, Right falls through to cursor movement instead (no accept).
    press(box, "Tab");
    selectDraft(box, 3);
    press(box, "ArrowRight");
    expect(draftText(box)).toBe("Run the tests first"); // unchanged
  });

  it("a mouse click on a row chooses it without stealing the caret", async () => {
    await settleAndArm({ version: 1, processKey: "p", revision: 1, available: true, unavailable: null, result: null });
    publishChoices(["Sounds good — ship it.", "Run the tests first"]);
    const box = composerInput();
    press(box, "Tab");
    press(box, "Tab");
    const row = pickList()!.querySelectorAll<HTMLElement>('[role="option"] button')[1]!;
    act(() => row.click());
    expect(draftText(box)).toBe("Run the tests first");
    expect(pickList()).toBeNull();
    expect(sendPrompt).not.toHaveBeenCalled();
  });

  it("a closed list claims no keys: ArrowUp never raises it", async () => {
    await settleAndArm({ version: 1, processKey: "p", revision: 1, available: true, unavailable: null, result: null });
    publishChoices(["Sounds good — ship it.", "Run the tests first"]);
    const box = composerInput();
    press(box, "Tab"); // accept into the draft
    expect(pickList()).toBeNull();
    press(box, "ArrowUp");
    expect(pickList()).toBeNull();
  });
});

describe("Composer /swarm command and @handle steering (ADR-0103)", () => {
  it("gates /swarm on swarmEnabled, refuses mid-turn/worker/chat, and calls startSwarm when valid", async () => {
    const startSwarm = vi.fn(async () => null);
    const appendNotice = vi.fn();
    seed("ready");
    useStore.setState({
      state: backendState({
        swarmEnabled: false,
        projects: [
          {
            project: {
              path: "/repo",
              name: "repo",
              lastModel: null,
              addedAt: "2026-12-01T10:00:00.000Z",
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
              workspacePolicy: null,
              lastFinishOutcome: null,
              worktreeSetup: null,
            },
            sessions: [
              {
                tabId: TAB,
                sessionId: "s-1",
                lineageDir: "lin-1",
                projectCwd: "/repo",
                worktree: null,
                planImplementationSource: null,
                experiment: null,
                fleet: null,
                launchedAt: "2026-12-01T10:00:00.000Z",
                mode: "rpc-ui",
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
                swarm: null,
                pullRequests: [],
                autoSettleOnMerge: null,
                capabilityOverrides: null,
                private: false,
                chat: false,
                askSource: null,
                cachedTitle: "Main",
                cachedModified: null,
                title: "Main",
                status: "complete",
                live: "live",
                pendingPlan: null,
                planSettle: null,
                streamStalled: false,
              },
            ],
          },
        ],
      }),
      startSwarm,
      appendNotice,
    });

    renderComposer();
    const box = typeDraft("/swarm refactor auth");
    press(box, "Enter");
    expect(startSwarm).not.toHaveBeenCalled();
    expect(appendNotice).toHaveBeenCalledWith(TAB, expect.stringMatching(/disabled/i), "error");

    // Enable swarmEnabled -> invokes startSwarm
    appendNotice.mockClear();
    useStore.setState({
      state: { ...useStore.getState().state!, swarmEnabled: true },
    });
    const box2 = typeDraft("/swarm refactor auth");
    press(box2, "Enter");
    expect(startSwarm).toHaveBeenCalledWith(TAB, "refactor auth");
  });

  it("routes @<handle> direct steering off-board when viewing a swarm coordinator tab", async () => {
    const messageSwarmMember = vi.fn(async () => true);
    const appendNotice = vi.fn();
    seed("ready");
    useStore.setState({
      state: backendState({
        swarmEnabled: true,
        projects: [
          {
            project: {
              path: "/repo",
              name: "repo",
              addedAt: "2026-12-01T10:00:00.000Z",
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
              workspacePolicy: null,
              lastFinishOutcome: null,
              worktreeSetup: null,
            },
            sessions: [
              {
                tabId: TAB,
                sessionId: "s-1",
                lineageDir: "lin-1",
                projectCwd: "/repo",
                worktree: null,
                planImplementationSource: null,
                experiment: null,
                fleet: null,
                launchedAt: "2026-12-01T10:00:00.000Z",
                mode: "rpc-ui",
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
                swarm: {
                  swarmId: "sw-1",
                  role: "coordinator",
                  handle: "coordinator",
                  group: null,
                  coordinatorTabId: TAB,
                },
                pullRequests: [],
                autoSettleOnMerge: null,
                capabilityOverrides: null,
                private: false,
                chat: false,
                askSource: null,
                cachedTitle: "Coord",
                cachedModified: null,
                title: "Coord",
                status: "complete",
                live: "live",
                pendingPlan: null,
                planSettle: null,
                streamStalled: false,
              },
            ],
          },
        ],
      }),
      swarmsById: {
        "sw-1": {
          detail: {
            meta: {
              schemaVersion: 1,
              swarmId: "sw-1",
              title: "Refactor Auth",
              projectCwd: "/repo",
              coordinatorTabId: TAB,
              status: "active",
              pauseReason: null,
              revision: 2,
              postCount: 2,
              totalWakes: 0,
              totalSpendUsd: 0,
              spendCapUsd: null,
              approvalMode: null,
              lastQuiescencePostSeq: 0,
              members: [
                {
                  memberId: "m-coord",
                  handle: "coordinator",
                  group: null,
                  role: "coordinator",
                  tabId: TAB,
                  sessionId: "s-1",
                  workspace: "shared",
                  worktreeBranch: null,
                  worktreePath: null,
                  model: null,
                  thinkingLevel: null,
                  state: "waiting",
                  pauseReason: null,
                  resetsAtMs: null,
                  briefPostSeq: 1,
                  lastReadSeq: 1,
                  deliveredSeq: 1,
                  lastPostSeq: 0,
                  wakeCount: 0,
                  lastActivityMs: 1_000,
                  retiredAtMs: null,
                },
                {
                  memberId: "m-parser",
                  handle: "parser",
                  group: null,
                  role: "worker",
                  tabId: "tab-parser",
                  sessionId: "s-2",
                  workspace: "worktree",
                  worktreeBranch: "swarm/parser",
                  worktreePath: "/tmp/wt",
                  model: null,
                  thinkingLevel: null,
                  state: "waiting",
                  pauseReason: null,
                  resetsAtMs: null,
                  briefPostSeq: 2,
                  lastReadSeq: 2,
                  deliveredSeq: 2,
                  lastPostSeq: 0,
                  wakeCount: 0,
                  lastActivityMs: 1_000,
                  retiredAtMs: null,
                },
              ],
              deliveredWakeIds: [],
              createdAtMs: 1_000,
              closedAtMs: null,
            },
            summary: {
              swarmId: "sw-1",
              title: "Refactor Auth",
              projectCwd: "/repo",
              coordinatorTabId: TAB,
              status: "active",
              revision: 2,
              postCount: 2,
              activeCount: 0,
              waitingCount: 2,
              pausedCount: 0,
              retiredCount: 0,
              pendingApprovalTabIds: [],
              unlandedWorktreeCount: 0,
              totalSpendUsd: 0,
              spendCapUsd: null,
              createdAtMs: 1_000,
              closedAtMs: null,
            },
          },
          posts: [],
          hasMore: false,
          headSeq: 2,
          activity: [],
          activityLoadedSeq: 0,
          loading: false,
          error: null,
          lastRevision: 2,
        },
      },
      messageSwarmMember,
      appendNotice,
    });

    renderComposer();
    const box = typeDraft("@parser handle edge case");
    press(box, "Enter");
    expect(messageSwarmMember).toHaveBeenCalledWith(TAB, "m-parser", "handle edge case");
    expect(sendPrompt).not.toHaveBeenCalled();
  });

  it("does not intercept @handle steering when the swarm is closed and references Settings -> Swarm when disabled", async () => {
    const messageSwarmMember = vi.fn(async () => true);
    const sendPrompt = vi.fn(async () => true);
    const appendNotice = vi.fn();
    const base = { ...useStore.getState().state!, swarmEnabled: false };
    const baseSession = base.projects[0]!.sessions[0]!;
    useStore.setState({
      state: {
        ...base,
        projects: [
          {
            ...base.projects[0]!,
            sessions: [
              {
                ...baseSession,
                tabId: TAB,
                swarm: {
                  swarmId: "sw-closed",
                  role: "coordinator",
                  handle: "coordinator",
                  group: null,
                  coordinatorTabId: TAB,
                },
              },
            ],
          },
        ],
      },
      swarmsById: {
        "sw-closed": {
          detail: {
            meta: {
              schemaVersion: 1,
              swarmId: "sw-closed",
              title: "Done",
              projectCwd: "/repo",
              coordinatorTabId: TAB,
              status: "closed",
              revision: 3,
              members: [
                {
                  memberId: "m-parser",
                  handle: "parser",
                  role: "worker",
                  group: null,
                  tabId: "tab-parser",
                  sessionId: "s-2",
                  workspace: "worktree",
                  worktreeBranch: null,
                  worktreePath: null,
                  model: null,
                  thinkingLevel: null,
                  state: "retired",
                  pauseReason: null,
                  resetsAtMs: null,
                  briefPostSeq: 2,
                  lastReadSeq: 0,
                  deliveredSeq: 0,
                  lastPostSeq: 0,
                  wakeCount: 0,
                  lastActivityMs: 2_000,
                  retiredAtMs: 2_000,
                },
              ],
              deliveredWakeIds: [],
              pauseReason: null,
              postCount: 0,
              totalWakes: 0,
              lastQuiescencePostSeq: 0,
              totalSpendUsd: 0,
              spendCapUsd: null,
              approvalMode: null,
              createdAtMs: 1_000,
              closedAtMs: 2_000,
              closeReason: "completed",
            },
            summary: {
              swarmId: "sw-closed",
              title: "Done",
              projectCwd: "/repo",
              coordinatorTabId: TAB,
              status: "closed",
              revision: 3,
              postCount: 0,
              activeCount: 0,
              waitingCount: 0,
              pausedCount: 0,
              retiredCount: 1,
              pendingApprovalTabIds: [],
              unlandedWorktreeCount: 0,
              totalSpendUsd: 0,
              spendCapUsd: null,
              createdAtMs: 1_000,
              closedAtMs: 2_000,
            },
          },
          posts: [],
          hasMore: false,
          headSeq: 0,
          activity: [],
          activityLoadedSeq: 0,
          loading: false,
          error: null,
          lastRevision: 3,
        },
      },
      messageSwarmMember,
      sendPrompt,
      appendNotice,
    });

    renderComposer();
    const box = typeDraft("@parser follow up note");
    press(box, "Enter");
    expect(messageSwarmMember).not.toHaveBeenCalled();
    expect(sendPrompt).toHaveBeenCalled();

    const box2 = typeDraft("/swarm restart");
    press(box2, "Enter");
    expect(appendNotice).toHaveBeenCalledWith(
      TAB,
      "/swarm orchestration is disabled. Enable it in Settings → Swarm.",
      "error",
    );
  });
});

describe("Composer agent recipients", () => {
  const hostId = "00000000-0000-4000-8000-000000000001";
  const sessionId = "00000000-0000-4000-8000-000000000002";
  const otherSession = "00000000-0000-4000-8000-000000000003";
  const homeId = "00000000-0000-4000-8000-000000000004";
  const agentId = "00000000-0000-4000-8000-000000000005";
  const first: AgentSummary = {
    hostId, agentId, homeId, state: "active", name: "Lark", avatar: "L", purpose: "Reports", instructions: "",
    mode: "observe", modelId: null, revision: 7, epoch: 1, updatedAt: 0, learning: false, discovery: false,
    vacation: false, timeZone: "UTC", frequencyMinutes: 30, startHour: 9, endHour: 18, dailyMicroUsd: 0,
    dailyCalls: 0, dailyTokens: 0, timeoutSeconds: 30,
  };
  const second = { ...first, agentId: "00000000-0000-4000-8000-000000000006" };
  const base: AgentPage = {
    hostId, seq: 1, primary: null, primaryRevision: 0, agents: [first, second], next: null, grants: [], items: [],
    schedules: [], decisions: [], threads: [], messages: [], knowledge: [], versions: [], activity: [],
    bindings: [], resources: [], models: [],
  };
  const availability = {
    persistentAgentsEnabled: true, agentsProtocol: 1 as const,
    agentFeatures: { hostId, isolation: "verified" as const, reason: null, pendingStops: 0, override: null },
  };
  const receipt: Receipt = { status: "accepted", id: homeId, revision: 7, itemId: null, reason: null };
  const submitAgent = vi.fn<(command: Command) => Promise<Receipt>>();
  const openAgents = vi.fn();
  const original = useStore.getState();

  function thread(seq: number, text: string): AgentPage {
    const reply = { id: "reply", seq, text, role: "agent" as const, epoch: 1, at: 1, sources: [], originSessionId: sessionId, threadId: homeId };
    return { ...base, seq, threads: [{ id: homeId, agentId, title: "Home", epoch: 1, kind: "home", audience: "operator", origin: null }],
      messages: [reply, { ...reply, id: "foreign", text: "private reply", originSessionId: otherSession },
        { ...reply, id: "notice", text: "system note", role: "system" }] };
  }

  function setup(remote = false) {
    seed("running");
    const current = remote ? remoteOwnedState(TAB, "box") : structuredClone(state);
    const owner = remote ? current.remoteInstances[0]! : current;
    Object.assign(owner, availability);
    if (remote) Object.assign(current, availability, { agentFeatures: { ...availability.agentFeatures, hostId: otherSession } });
    owner.projects[0]!.sessions[0]!.sessionId = sessionId;
    useStore.setState({ state: current, agentsByHost: { [hostId]: base }, submitAgent, openAgents });
    submitAgent.mockResolvedValue(receipt);
    backendMock.getAgents.mockResolvedValue(thread(1, "local answer"));
    return current;
  }

  afterEach(() => {
    if (root) act(() => root!.unmount());
    root = null;
    useStore.setState({ agentsByHost: {}, submitAgent: original.submitAgent, openAgents: original.openAgents });
    backendMock.remoteInstanceRequest.mockReset();
  });

  it("selects namesakes by keyboard, isolates the draft and never steers or interrupts the live session", async () => {
    setup();
    renderComposer();
    act(() => useStore.getState().queueComposerAnnotations(TAB, [{ quote: "sensitive", comment: "do not pass" }]));
    const input = typeDraft("question @lar");
    const rows = document.querySelectorAll<HTMLButtonElement>("[data-mention-agent]");
    expect(rows[0]!.textContent).not.toEqual(rows[1]!.textContent);
    press(input, "ArrowDown");
    press(input, "Tab");
    expect(document.body.textContent).toContain("Message only");
    expect(document.body.textContent).toContain("Attachments stay here");
    expect(draftText()).toBe("question ");
    expect(document.activeElement).toBe(composerInput());
    const message = typeDraft("/new @file");
    press(message, "Enter", { shiftKey: true });
    expect(draftText()).toBe("/new @file\n");
    await act(async () => { press(message, "Enter"); });
    expect(submitAgent).toHaveBeenCalledWith({ requestId: expect.any(String), expectedRevision: 7,
      target: { hostId, agentId: second.agentId }, intent: { kind: "send", text: "/new @file", originSessionId: sessionId } });
    expect(sendPrompt).not.toHaveBeenCalled();
    expect(abortAndPrompt).not.toHaveBeenCalled();
    expect(backendMock.resolveFileMentions).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("sensitive");
    expect(draftText()).toBe("");
    expect(document.activeElement).toBe(composerInput());
  });

  it.each(["Recorded reminder", "Which deadline?", "Agent unavailable. Review settings and retry.",
    "Outcome unknown. Reconcile before retrying."])("shows only the correlated agent response: %s", async text => {
    setup();
    const reply = thread(1, "stale answer");
    const system = reply.messages.at(-1)!;
    reply.messages.push({ ...system, id: receipt.id, originSessionId: otherSession, text: "unrelated origin" },
      { ...system, id: receipt.id, text }, { ...system, id: "other", text: "unrelated" });
    backendMock.getAgents.mockResolvedValue(reply);
    renderComposer();
    press(typeDraft("remind me @lark"), "Enter");
    await act(async () => { press(composerInput(), "Enter"); });
    expect(document.body.textContent).toContain(text);
    expect(document.body.textContent).not.toMatch(/Waiting for a reply|unrelated|stale answer/);
  });

  it("requires explicit context selection and Escape discards agent-only text without aborting", async () => {
    setup();
    const rpc = useStore.getState().rpc[TAB]!;
    useStore.setState({ rpc: { [TAB]: { ...rpc, items: [{ kind: "assistant", id: "reply-1", streaming: false,
      text: "selected prose", narration: "hidden narration", thinking: "hidden reasoning" }] } } });
    renderComposer();
    press(typeDraft("check @lark"), "Enter");
    const add = [...document.querySelectorAll("button")].find(button => button.textContent === "Add context")!;
    act(() => add.click());
    act(() => document.querySelector<HTMLButtonElement>('[aria-label="Quote a recent message"] button')!.click());
    submitAgent.mockResolvedValueOnce({ ...receipt, status: "blocked", reason: "Budget exhausted" });
    await act(async () => { press(composerInput(), "Enter"); });
    expect(submitAgent.mock.calls[0]![0].intent).toEqual({ kind: "send", originSessionId: sessionId,
      text: "check\n\nCoding model:\n> selected prose" });
    expect(document.body.textContent).toContain("Budget exhausted");
    press(typeDraft("agent-only edits"), "Escape");
    expect(draftText()).toBe("check ");
    expect(document.activeElement).toBe(composerInput());
    expect(abortAgent).not.toHaveBeenCalled();
  });

  it("keeps pasted mentions literal and Enter on a matching file picks that file", async () => {
    setup(); renderComposer();
    const view = editor();
    act(() => view.dispatch({ changes: { from: 0, insert: "@Lark" }, userEvent: "input.paste", selection: { anchor: 5 } }));
    expect(document.querySelector("[data-mention-agent]")).toBeNull();
    await act(async () => { press(composerInput(), "Enter"); });
    expect(sendPrompt.mock.calls[0]).toEqual(expect.arrayContaining(["@Lark"]));
    backendMock.listProjectFiles.mockResolvedValueOnce({ files: ["Lark"], truncated: false });
    typeDraft("open @Lar");
    await act(async () => {});
    press(composerInput(), "Enter");
    expect(draftText()).toBe("open @Lark ");
    expect(submitAgent).not.toHaveBeenCalled();
  });

  it("never addresses a Private, unresolved, or newly switched origin with a former recipient", () => {
    const current = setup();
    const change = (id: string | null, hidden = false) => {
      const next = structuredClone(current);
      Object.assign(next.projects[0]!.sessions[0]!, { sessionId: id, private: hidden });
      act(() => useStore.setState({ state: next }));
    };
    change(sessionId, true);
    renderComposer();
    typeDraft("@Lark");
    expect(document.querySelector("[data-mention-agent]")).toBeNull();
    change(null);
    expect(document.querySelector("[data-mention-agent]")).toBeNull();
    change("not-a-uuid");
    expect(document.querySelector("[data-mention-agent]")).toBeNull();
    change(sessionId);
    expect(document.querySelector("[data-mention-agent]")).toBeNull();
    press(typeDraft("@Lar"), "Enter");
    typeDraft("do not carry this");
    change(otherSession);
    expect(draftText()).toBe("");
    expect(document.body.textContent).not.toContain("Message only");
    expect(submitAgent).not.toHaveBeenCalled();
  });

  it("never sends a stale draft, and ignores completion after host revocation", async () => {
    setup();
    Object.defineProperty(window, "matchMedia", {
      configurable: true, value: vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    });
    renderComposer();
    press(typeDraft("one @lark"), "Enter");
    act(() => useStore.setState({ agentsByHost: { [hostId]: { ...base, agents: [{ ...first, revision: 8 }] } } }));
    press(composerInput(), "Enter");
    expect(submitAgent).not.toHaveBeenCalled();
    expect(sendPrompt).not.toHaveBeenCalled();
    press(composerInput(), "Escape");
    press(typeDraft("two @lark"), "Enter");
    const pending = Promise.withResolvers<Receipt>();
    submitAgent.mockReturnValueOnce(pending.promise);
    press(composerInput(), "Enter");
    expect(submitAgent).toHaveBeenCalledTimes(1);
    act(() => useStore.setState({ agentsByHost: {} }));
    typeDraft("new coding draft");
    await act(async () => pending.resolve(receipt));
    expect(draftText()).toBe("new coding draft");
    expect(backendMock.getAgents).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain("Open topic");
  });

  it("reads only the joined owner's reply for this session, ignores stale reads and links the correct topic", async () => {
    setup(true);
    const { promise: late, resolve } = Promise.withResolvers<AgentPage>();
    backendMock.remoteInstanceRequest.mockImplementation(async (instance, channel) =>
      channel === "agents:get" && instance === "box" ? (useStore.getState().agentsByHost[hostId]!.seq === 1 ? late : thread(2, "updated answer")) : { files: [], truncated: false, branches: [], current: null, defaultBranch: null, repoRoot: null });
    renderComposer();
    typeDraft("ask @Lark");
    await act(async () => {});
    act(() => document.querySelector<HTMLButtonElement>("[data-mention-agent]")!.click());
    await act(async () => { press(composerInput(), "Enter"); });
    await act(async () => useStore.setState({ agentsByHost: { [hostId]: { ...base, seq: 2 } } }));
    await act(async () => resolve(thread(1, "stale answer")));
    expect(document.body.textContent).toContain("updated answer");
    expect(document.body.textContent).not.toMatch(/private reply|system note|stale answer/);
    expect(backendMock.getAgents).not.toHaveBeenCalled();
    expect(useStore.getState().rpc[TAB]!.items).toEqual([]);
    const topic = [...document.querySelectorAll("button")].find(button => button.textContent === "Open topic")!;
    act(() => topic.click());
    expect(openAgents).toHaveBeenCalledWith({ page: "team", ref: { hostId, agentId }, threadId: homeId, itemId: null }, hostId);
    act(() => useStore.setState({ agentsByHost: {} }));
    expect(document.body.textContent).not.toContain("updated answer");
  });
});

describe("Composer integration mentions (#1720)", () => {
  function seedCapabilities(
    ompVersion: string | null,
    mcpItems: Array<{ server: string; uri: string; label: string; description: string }> = [],
  ): void {
    seed("ready");
    act(() => {
      useStore.setState((s) => ({
        rpc: {
          ...s.rpc,
          [TAB]: {
            ...s.rpc[TAB]!,
            capabilities: {
              ...gateSnapshot([]),
              ompVersion,
              mcpResources: { status: "available", items: mcpItems },
            },
          },
        },
      }));
    });
  }

  it("ranks Computer use ahead of files on @computer and inserts help://eval/computer + space on Enter", async () => {
    backendMock.listProjectFiles.mockResolvedValueOnce({
      files: ["src/computer.ts", "src/browser.ts"],
      truncated: false,
    });
    seedCapabilities("19.5.0");
    renderComposer();
    const box = typeDraft("check @computer");
    await act(async () => {});

    const integrationRows = [
      ...document.body.querySelectorAll<HTMLButtonElement>("button[data-mention-integration]"),
    ];
    expect(integrationRows.map((row) => row.dataset.mentionIntegration)).toEqual([
      "help://eval/computer",
    ]);

    press(box, "Enter");
    expect(draftText(box)).toBe("check help://eval/computer ");
    const painted = box.querySelector('[data-mention-kind="integration"]');
    expect(painted?.textContent).toBe("help://eval/computer");
  });

  it("picks Browser on @browser with Tab", async () => {
    seedCapabilities("19.5.0");
    renderComposer();
    const box = typeDraft("open @browser");
    await act(async () => {});

    press(box, "Tab");
    expect(draftText(box)).toBe("open help://eval/browser ");
  });

  it("transitions from @int namespace shortcut into locked @int: view and picks MCP resources", async () => {
    backendMock.listProjectFiles.mockResolvedValueOnce({
      files: ["src/internal.ts", "src/notes.ts"],
      truncated: false,
    });
    seedCapabilities("19.5.0", [
      {
        server: "vault",
        uri: "vault://notes/today",
        label: "Today's notes",
        description: "Daily scratchpad",
      },
    ]);
    renderComposer();
    const box = typeDraft("read @int");
    await act(async () => {});

    const nsButton = document.body.querySelector<HTMLButtonElement>(
      'button[data-mention-namespace="@int:"]',
    );
    expect(nsButton).not.toBeNull();
    press(box, "Enter");
    expect(draftText(box)).toBe("read @int:");

    // Locked mode: only Integrations (2 preludes + 1 MCP resource), no project files.
    const lockedRows = [
      ...document.body.querySelectorAll<HTMLButtonElement>("button[data-mention-integration]"),
    ];
    expect(lockedRows.map((row) => row.dataset.mentionIntegration)).toEqual([
      "help://eval/computer",
      "help://eval/browser",
      "mcp://vault://notes/today",
    ]);
    expect(document.body.textContent).not.toContain("src/internal.ts");

    // Narrow to MCP resource (ranked first ahead of any weaker fuzzy hit) and pick with Enter.
    typeDraft("read @int:notes");
    await act(async () => {});
    const filtered = [
      ...document.body.querySelectorAll<HTMLButtonElement>("button[data-mention-integration]"),
    ];
    expect(filtered[0]?.dataset.mentionIntegration).toBe("mcp://vault://notes/today");
    press(box, "Enter");
    expect(draftText(box)).toBe("read mcp://vault://notes/today ");

    // Locked mode shows integration-specific empty copy when nothing matches.
    typeDraft("read @int:zzz_nope");
    await act(async () => {});
    expect(document.body.textContent).toContain("no integration matches @int:zzz_nope");
  });

  it("hides integration rows and disables integration painting on pre-19.5.0 binaries", async () => {
    seedCapabilities("19.4.11", [
      { server: "vault", uri: "vault://notes/today", label: "Notes", description: "" },
    ]);
    renderComposer();
    const box = typeDraft("check @computer");
    await act(async () => {});
    expect(document.body.querySelector("button[data-mention-integration]")).toBeNull();

    typeDraft("check help://eval/computer");
    expect(box.querySelector('[data-mention-kind="integration"]')).toBeNull();
  });

  it("suppresses integration rows and painting on local ! shell drafts", async () => {
    seedCapabilities("19.5.0");
    renderComposer();
    const box = typeDraft("!echo @computer");
    await act(async () => {});
    expect(document.body.querySelector("button[data-mention-integration]")).toBeNull();

    typeDraft("!echo help://eval/computer");
    expect(box.querySelector('[data-mention-kind="integration"]')).toBeNull();
  });
});

describe("persistent thinking level (#1748)", () => {
  it("renders ∞ tick for persistent, selects it, labels pill, and avoids auto-picking it on Auto-off", async () => {
    seed("ready");
    const setThinkingLevel = vi.fn(async () => {});
    useStore.setState((s) => ({
      setThinkingLevel,
      rpc: {
        ...s.rpc,
        [TAB]: {
          ...s.rpc[TAB]!,
          model: {
            id: "gpt-6.3-astra",
            name: "GPT-6.3 Astra",
            provider: "openai-codex",
            thinking: {
              mode: "reasoning",
              efforts: ["low", "medium", "high", "xhigh", "persistent"],
            },
          },
          session: {
            ...s.rpc[TAB]!.session,
            thinkingLevel: null,
            thinkingConfigured: "auto",
          },
        },
      },
    }));
    renderComposer();

    act(() =>
      document.body.querySelector<HTMLButtonElement>('button[data-tip="Prompt options"]')!.click(),
    );

    const persistentTick = document.body.querySelector<HTMLButtonElement>(
      'button[aria-label="persistent"]',
    );
    expect(persistentTick).not.toBeNull();
    expect(persistentTick!.textContent).toBe("∞");

    // Turning Auto off without a resolved level falls back to highest standard effort (xhigh), never persistent.
    const autoSwitch = document.body.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="Auto"]',
    )!;
    await act(async () => autoSwitch.click());
    expect(setThinkingLevel).toHaveBeenCalledWith(TAB, "xhigh");

    // Clicking the ∞ tick selects persistent explicitly.
    setThinkingLevel.mockClear();
    await act(async () => persistentTick!.click());
    expect(setThinkingLevel).toHaveBeenCalledWith(TAB, "persistent");

    // Once active, the pill shows "Thinking: ∞ persistent".
    act(() =>
      useStore.setState((s) => ({
        rpc: {
          ...s.rpc,
          [TAB]: {
            ...s.rpc[TAB]!,
            session: {
              ...s.rpc[TAB]!.session,
              thinkingLevel: "persistent",
              thinkingConfigured: "persistent",
            },
          },
        },
      })),
    );
    const pill = document.body.querySelector<HTMLButtonElement>('button[data-tip="Prompt options"]')!;
    expect(pill.textContent).toContain("Thinking: ∞ persistent");
  });

  it("never shows persistent when the active model does not advertise it", () => {
    seed("ready");
    useStore.setState((s) => ({
      rpc: {
        ...s.rpc,
        [TAB]: {
          ...s.rpc[TAB]!,
          model: {
            id: "claude-opus-5",
            name: "Claude Opus",
            provider: "anthropic",
            thinking: {
              mode: "reasoning",
              efforts: ["low", "medium", "high", "max"],
            },
          },
        },
      },
    }));
    renderComposer();
    act(() =>
      document.body.querySelector<HTMLButtonElement>('button[data-tip="Prompt options"]')!.click(),
    );
    expect(document.body.querySelector('button[aria-label="persistent"]')).toBeNull();
  });
});

describe("precise mode toggle and status chip (#1747)", () => {
  it("hides toggle when unavailable and shows active chip + Precise mode pill when enabled", () => {
    seed("ready");
    useStore.setState((s) => ({
      rpc: {
        ...s.rpc,
        [TAB]: {
          ...s.rpc[TAB]!,
          precise: {
            version: 1,
            processKey: "p1",
            sessionId: "s1",
            revision: 1,
            available: false,
            unavailable: "requires omp 19.6.0+",
            enabled: false,
            result: null,
          },
        },
      },
    }));
    renderComposer();
    act(() =>
      document.body.querySelector<HTMLButtonElement>('button[data-tip="Prompt options"]')!.click(),
    );
    expect(document.body.querySelector('button[role="switch"][aria-label="Precise mode"]')).toBeNull();

    // Enable precise mode with 2/3 corrections
    act(() =>
      useStore.setState((s) => ({
        rpc: {
          ...s.rpc,
          [TAB]: {
            ...s.rpc[TAB]!,
            precise: {
              version: 1,
              processKey: "p1",
              sessionId: "s1",
              revision: 2,
              available: true,
              unavailable: null,
              enabled: true,
              result: null,
            },
            preciseCorrections: { count: 2, max: 3, lastPrediction: "Run tests" },
          },
        },
      })),
    );
    expect(
      document.body.querySelector('button[role="switch"][aria-label="Precise mode"]'),
    ).not.toBeNull();
    const chip = document.body.querySelector<HTMLButtonElement>(
      'button[aria-label="Precise mode 2/3"]',
    );
    expect(chip).not.toBeNull();
    expect(chip!.textContent).toContain("precise");
    expect(chip!.textContent).toContain("2/3");

    const modeSegment = document.body.querySelector('[data-pill-segment="mode"]');
    expect(modeSegment?.textContent).toBe("Precise");
  });
});

describe("omp 19.8.3 fastModeSupported & computerActive (#1838)", () => {
  it("shows Fast mode on a non-heuristic host when fastModeSupported is true and hides when false", () => {
    seed("ready");
    useStore.setState((s) => ({
      rpc: {
        ...s.rpc,
        [TAB]: {
          ...s.rpc[TAB]!,
          model: { id: "claude-sonnet", name: "Sonnet", provider: "custom-host" },
          session: { ...s.rpc[TAB]!.session, fastModeSupported: true },
        },
      },
    }));
    renderComposer();
    act(() =>
      document.body.querySelector<HTMLButtonElement>('button[data-tip="Prompt options"]')!.click(),
    );
    expect(document.body.querySelector('button[role="switch"][aria-label="Fast mode"]')).not.toBeNull();

    act(() =>
      useStore.setState((s) => ({
        rpc: {
          ...s.rpc,
          [TAB]: {
            ...s.rpc[TAB]!,
            session: { ...s.rpc[TAB]!.session, fastModeSupported: false },
          },
        },
      })),
    );
    expect(document.body.querySelector('button[role="switch"][aria-label="Fast mode"]')).toBeNull();
  });

  it("shows Loaded chip on @computer in MentionPalette when computerActive is true and omits it when false", async () => {
    seed("ready");
    useStore.setState((s) => ({
      rpc: {
        ...s.rpc,
        [TAB]: {
          ...s.rpc[TAB]!,
          session: { ...s.rpc[TAB]!.session, computerActive: true },
        },
      },
    }));
    renderComposer();
    typeDraft("check @computer");
    await act(async () => {});
    expect(document.body.textContent ?? "").toContain("Loaded");

    act(() =>
      useStore.setState((s) => ({
        rpc: {
          ...s.rpc,
          [TAB]: {
            ...s.rpc[TAB]!,
            session: { ...s.rpc[TAB]!.session, computerActive: false },
          },
        },
      })),
    );
    expect(document.body.textContent ?? "").not.toContain("Loaded");
  });
});

describe("Composer /dose preset picker (issue #1905)", () => {
  const doseRun = vi.fn(async () => {});
  const DOSE_MODEL = {
    id: "dose-model",
    name: "Dose model",
    provider: "stencil",
    supportsDoses: true,
    dosePresets: { cheese: "L43N1087+0.2", zen: "L12N3-0.1" },
  };

  function seedDose(overrides: Partial<typeof DOSE_MODEL> = {}, advertise = true): void {
    seed("ready");
    useStore.setState({ runSlashCommand: doseRun });
    useStore.setState((s) => ({
      rpc: {
        ...s.rpc,
        [TAB]: {
          ...s.rpc[TAB]!,
          commands: advertise ? [{ name: "dose", description: "", source: "builtin" }] : [],
          model: { ...DOSE_MODEL, ...overrides },
        },
      },
    }));
  }

  const doseRows = (): HTMLButtonElement[] =>
    [...document.body.querySelectorAll<HTMLButtonElement>("button")].filter((b) =>
      b.textContent?.includes("/dose"),
    );

  const menuButton = (label: string): HTMLButtonElement => {
    const found = [...document.body.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]')].find(
      (b) => b.textContent?.trim() === label,
    );
    if (!found) throw new Error(`menu item ${label} not found`);
    return found;
  };

  beforeEach(() => doseRun.mockClear());

  it("keeps the plain advertised /dose row when the model lacks dose support, and hides it when unadvertised", () => {
    for (const overrides of [{ supportsDoses: false }, { supportsDoses: undefined }, { dosePresets: undefined }]) {
      seedDose(overrides);
      renderComposer();
      typeDraft("/");
      expect(doseRows()).toHaveLength(1);
      expect(document.body.querySelector('[role="menu"][aria-label="Dose presets"]')).toBeNull();
      act(() => doseRows()[0]!.click());
      expect(doseRun).toHaveBeenCalledWith(TAB, "/dose");
      doseRun.mockClear();
      act(() => root!.unmount());
      document.body.replaceChildren();
    }
    seedDose({}, false);
    renderComposer();
    typeDraft("/");
    expect(doseRows()).toHaveLength(0);
  });

  it("shows exactly one /dose row when supported and opens the preset menu", () => {
    seedDose();
    renderComposer();
    typeDraft("/dose");
    expect(doseRows()).toHaveLength(1);
    act(() => doseRows()[0]!.click());
    expect(document.body.querySelector('[role="menu"][aria-label="Dose presets"]')).not.toBeNull();
    expect(doseRun).not.toHaveBeenCalled();
  });

  it("sends a scaled preset and mixes multiple presets", async () => {
    seedDose();
    renderComposer();
    typeDraft("/dose");
    act(() => doseRows()[0]!.click());

    await act(async () => menuButton("cheese").click());
    await act(async () => menuButton("0.5×").click());
    await act(async () => menuButton("Apply").click());
    expect(doseRun).toHaveBeenCalledWith(TAB, "/dose cheese*0.5");

    doseRun.mockClear();
    typeDraft("/dose");
    act(() => doseRows()[0]!.click());
    await act(async () => menuButton("cheese").click());
    await act(async () => menuButton("zen").click());
    await act(async () => menuButton("Apply").click());
    expect(doseRun).toHaveBeenCalledWith(TAB, "/dose cheese zen");
  });

  it("sends status and off commands, and Escape closes without sending", async () => {
    seedDose();
    renderComposer();
    typeDraft("/dose");
    act(() => doseRows()[0]!.click());
    await act(async () => menuButton("Show status").click());
    expect(doseRun).toHaveBeenCalledWith(TAB, "/dose");

    doseRun.mockClear();
    typeDraft("/dose");
    act(() => doseRows()[0]!.click());
    await act(async () => menuButton("Off").click());
    expect(doseRun).toHaveBeenCalledWith(TAB, "/dose off");

    doseRun.mockClear();
    typeDraft("/dose");
    act(() => doseRows()[0]!.click());
    const menu = document.body.querySelector<HTMLElement>('[role="menu"][aria-label="Dose presets"]')!;
    press(menu, "Escape");
    expect(document.body.querySelector('[role="menu"][aria-label="Dose presets"]')).toBeNull();
    expect(doseRun).not.toHaveBeenCalled();
  });

  it("closes the menu on Escape from the focused editor", () => {
    seedDose();
    renderComposer();
    typeDraft("/dose");
    act(() => doseRows()[0]!.click());
    expect(document.body.querySelector('[role="menu"][aria-label="Dose presets"]')).not.toBeNull();
    const editor = document.body.querySelector<HTMLElement>('[contenteditable="true"]')!;
    press(editor, "Escape");
    expect(document.body.querySelector('[role="menu"][aria-label="Dose presets"]')).toBeNull();
    expect(doseRun).not.toHaveBeenCalled();
  });
});
