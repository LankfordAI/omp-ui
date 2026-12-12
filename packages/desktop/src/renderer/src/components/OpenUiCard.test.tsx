// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OPENUI_TOOL_NAME } from "@omp-ui/core/openui-contract";
import { historyToItems, type ToolItem } from "../lib/transcript";
import { artifactCanonicalJson } from "@omp-ui/core/artifacts";
import {
  OPENUI_ACTION_PROMPT_MAX_BYTES,
  canDispatchOpenUiAction,
  formatOpenUiActionPrompt,
} from "../lib/openui-actions";
import { backendState, remoteOwnedState, rpcTabState } from "../test/fixtures";
import { TabMachineContext } from "./MarkdownMachineContext";
import type { SessionSummary } from "@omp-ui/core/types";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  electron: true,
}));

vi.mock("../lib/platform", () => ({
  get IS_ELECTRON() {
    return mocks.electron;
  },
  IS_MAC: false,
  IS_WINDOWS: false,
}));
Object.assign(window, { ompBackend: {} });
const { backend } = await import("../backend");
const { useStore } = await import("../store");
const { OpenUiCard } = await import("./OpenUiCard");
const { applyTheme, resolveTheme } = await import("../lib/themes");

const TAB = "openui-tab-1";
const INLINE_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

function openUiTool(overrides: Partial<ToolItem> = {}): ToolItem {
  return {
    kind: "tool",
    id: "tool-openui-1",
    toolCallId: "call-openui-1",
    name: OPENUI_TOOL_NAME,
    args: {
      title: "Sample Card",
      ui: 'root = Card([TextContent("Hello OpenUI")])',
    },
    status: "done",
    resultText: "Rendered OpenUI card.",
    ...overrides,
  };
}

function makeSessionSummary(overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    tabId: TAB,
    sessionId: "sess-openui-1",
    title: "Test Session",
    mode: "rpc-ui",
    live: "live",
    cwd: "/tmp/test",
    createdAt: 1_000,
    updatedAt: 1_000,
    modelHold: null,
    ...overrides,
  } as SessionSummary;
}

function seedLiveTab(
  recordOverrides: Partial<SessionSummary> = {},
  rpcOverrides: Partial<ReturnType<typeof rpcTabState>> = {},
  opts: { exited?: boolean } = {},
) {
  const rec = makeSessionSummary(recordOverrides);
  useStore.setState({
    state: backendState({ chats: [rec] }),
    rpc: {
      [TAB]: rpcTabState({
        status: "ready",
        busy: false,
        extensionQueue: [],
        approvalPrompt: null,
        planReview: null,
        planDeferred: false,
        ...rpcOverrides,
      }),
    },
    exited: opts.exited ? { [TAB]: 0 } : {},
  });
}

async function flushLazy(): Promise<void> {
  const deadline = Date.now() + 25_000;
  do {
    await act(async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 25);
      await promise;
    });
    if (container!.querySelector("[data-openui-scope]") !== null) {
      return;
    }
  } while (Date.now() <= deadline);
  throw new Error("Timed out waiting for lazy OpenUiSurface to mount");
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let realSendPrompt: ReturnType<typeof useStore.getState>["sendPrompt"];
let openSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  mocks.electron = true;
  realSendPrompt = useStore.getState().sendPrompt;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  openSpy = vi.spyOn(window, "open").mockReturnValue(null);
  document.body.style.overflow = "";
});

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  root = null;
  container?.remove();
  container = null;
  useStore.setState({ sendPrompt: realSendPrompt, exited: {}, rpc: {} });
  openSpy.mockRestore();
  document.body.style.overflow = "";
});

describe("openui-actions pure helpers", () => {
  it("formats humanFriendlyMessage, clicked card context, and unwrapped formState, capping at 32 KiB", () => {
    const prompt = formatOpenUiActionPrompt({
      humanFriendlyMessage: "Approve release",
      params: { context: { title: "v2.4.0", id: "rel-42" } },
      formName: "deploy",
      formState: {
        deploy: {
          env: { value: "prod", componentType: "Select" },
          notes: { value: "ship it", componentType: "TextArea" },
        },
      },
    });
    expect(prompt).toContain("Approve release");
    expect(prompt).toContain('"title": "v2.4.0"');
    expect(prompt).toContain('"env": "prod"');
    expect(prompt).toContain('"notes": "ship it"');
    expect(prompt).not.toContain("componentType");

    const huge = formatOpenUiActionPrompt({
      humanFriendlyMessage: "Big payload",
      params: { context: { blob: "x".repeat(40_000) } },
    });
    expect(new TextEncoder().encode(huge).byteLength).toBeLessThanOrEqual(OPENUI_ACTION_PROMPT_MAX_BYTES);
    expect(huge).toContain("[truncated]");
  });

  it("enforces all dispatch admission guards", () => {
    const baseRecord = makeSessionSummary();
    const baseRpc = rpcTabState({
      status: "ready",
      busy: false,
      extensionQueue: [],
      approvalPrompt: null,
      planReview: null,
      planDeferred: false,
    });

    expect(
      canDispatchOpenUiAction({
        tabId: TAB,
        isStreaming: false,
        itemStatus: "done",
        sending: false,
        record: baseRecord,
        rpc: baseRpc,
        exited: false,
      }),
    ).toEqual({ ok: true });

    expect(
      canDispatchOpenUiAction({
        tabId: undefined,
        isStreaming: false,
        itemStatus: "done",
        sending: false,
        record: baseRecord,
        rpc: baseRpc,
      }).ok,
    ).toBe(false);

    expect(
      canDispatchOpenUiAction({
        tabId: TAB,
        isStreaming: true,
        itemStatus: "running",
        sending: false,
        record: baseRecord,
        rpc: baseRpc,
      }).ok,
    ).toBe(false);

    expect(
      canDispatchOpenUiAction({
        tabId: TAB,
        isStreaming: false,
        itemStatus: "done",
        sending: false,
        record: { ...baseRecord, live: "dormant" },
        rpc: baseRpc,
      }).ok,
    ).toBe(false);

    expect(
      canDispatchOpenUiAction({
        tabId: TAB,
        isStreaming: false,
        itemStatus: "done",
        sending: false,
        record: baseRecord,
        rpc: baseRpc,
        exited: true,
      }).ok,
    ).toBe(false);

    expect(
      canDispatchOpenUiAction({
        tabId: TAB,
        isStreaming: false,
        itemStatus: "done",
        sending: false,
        record: baseRecord,
        rpc: { ...baseRpc, status: "running" },
      }).ok,
    ).toBe(false);

    expect(
      canDispatchOpenUiAction({
        tabId: TAB,
        isStreaming: false,
        itemStatus: "done",
        sending: false,
        record: baseRecord,
        rpc: { ...baseRpc, busy: true },
      }).ok,
    ).toBe(false);

    expect(
      canDispatchOpenUiAction({
        tabId: TAB,
        isStreaming: false,
        itemStatus: "done",
        sending: false,
        record: { ...baseRecord, modelHold: { kind: "quota", message: "hold" } as never },
        rpc: baseRpc,
      }).ok,
    ).toBe(false);

    expect(
      canDispatchOpenUiAction({
        tabId: TAB,
        isStreaming: false,
        itemStatus: "done",
        sending: false,
        record: baseRecord,
        rpc: { ...baseRpc, extensionQueue: [{ id: "q1" }] },
      }).ok,
    ).toBe(false);

    expect(
      canDispatchOpenUiAction({
        tabId: TAB,
        isStreaming: false,
        itemStatus: "done",
        sending: false,
        record: baseRecord,
        rpc: { ...baseRpc, approvalPrompt: { prompt: {} as never, frame: {} } },
      }).ok,
    ).toBe(false);

    expect(
      canDispatchOpenUiAction({
        tabId: TAB,
        isStreaming: false,
        itemStatus: "done",
        sending: false,
        record: baseRecord,
        rpc: { ...baseRpc, planReview: { request: {} as never, frame: {} }, planDeferred: false },
      }).ok,
    ).toBe(false);

    // Deferred plan review does NOT block.
    expect(
      canDispatchOpenUiAction({
        tabId: TAB,
        isStreaming: false,
        itemStatus: "done",
        sending: false,
        record: baseRecord,
        rpc: { ...baseRpc, planReview: { request: {} as never, frame: {} }, planDeferred: true },
      }),
    ).toEqual({ ok: true });

    // Single-flight guard.
    expect(
      canDispatchOpenUiAction({
        tabId: TAB,
        isStreaming: false,
        itemStatus: "done",
        sending: true,
        record: baseRecord,
        rpc: baseRpc,
      }).ok,
    ).toBe(false);
  });
});

describe("OpenUiCard", { timeout: 30_000 }, () => {
  it("streams progressively from empty running args to partial UI to settled done card and disables devtools autoMount", async () => {
    act(() => {
      root!.render(
        <OpenUiCard
          item={openUiTool({ status: "running", args: {} })}
          tabId={TAB}
        />,
      );
    });
    expect(container!.textContent).toContain("Running");

    act(() => {
      root!.render(
        <OpenUiCard
          item={openUiTool({
            status: "running",
            args: { ui: 'root = Card([TextContent("Streaming now")])' },
          })}
          tabId={TAB}
        />,
      );
    });
    await flushLazy();
    expect(container!.textContent).toContain("Streaming now");
    expect(container!.textContent).toContain("Running");
    expect((globalThis as Record<PropertyKey, unknown>)[Symbol.for("openui.devtools.autoMount")]).toBe(true);

    act(() => {
      root!.render(
        <OpenUiCard
          item={openUiTool({
            status: "done",
            args: { ui: 'root = Card([TextContent("Settled view")])' },
          })}
          tabId={TAB}
        />,
      );
    });
    await flushLazy();
    expect(container!.textContent).toContain("Settled view");
    expect(container!.textContent).not.toContain("Running");
  });

  it("injects OpenUI theme tokens scoped off body and updates on theme switch", async () => {
    act(() => {
      root!.render(<OpenUiCard item={openUiTool()} tabId={TAB} />);
    });
    await flushLazy();

    const scopeEl = container!.querySelector<HTMLElement>("[data-openui-scope]");
    expect(scopeEl).not.toBeNull();
    const scopeClass = scopeEl!.getAttribute("data-openui-scope")!;
    const styles = [...document.head.querySelectorAll("style[data-openui-theme]")];
    expect(styles.length).toBeGreaterThan(0);
    const initialCss = styles.map((s) => s.textContent ?? "").join("\n");
    expect(initialCss).toContain(`.${scopeClass}`);
    expect(initialCss).not.toMatch(/^\s*body\s*[,{]/m);

    act(() => {
      applyTheme(resolveTheme("light"));
    });
    await flushLazy();
    const updatedCss = [...document.head.querySelectorAll("style[data-openui-theme]")]
      .map((s) => s.textContent ?? "")
      .join("\n");
    expect(updatedCss).not.toBe(initialCss);

    act(() => {
      applyTheme(resolveTheme("graphite"));
    });
  });

  it("emits zero outbound image/favicon egress while allowing inline data:image URIs", async () => {
    const ui = [
      'img1 = Image("Remote", "https://evil.example/a.png")',
      `img2 = Image("Inline", "${INLINE_PNG}")`,
      `gal = ImageGallery([Image("RemoteGal", "https://evil.example/b.png"), Image("InlineGal", "${INLINE_PNG}")])`,
      'root = Card([img1, img2, gal], [{ title: "Example Docs", url: "https://example.com/docs" }])',
    ].join("\n");

    act(() => {
      root!.render(<OpenUiCard item={openUiTool({ args: { ui } })} tabId={TAB} />);
    });
    await flushLazy();

    const imgs = [...container!.querySelectorAll("img")];
    for (const img of imgs) {
      const srcAttr = img.getAttribute("src") ?? "";
      expect(srcAttr).not.toMatch(/^https?:/i);
      expect(srcAttr).not.toContain("google.com/s2/favicons");
    }
    expect(imgs.some((img) => img.getAttribute("src")?.startsWith("data:image/png;base64,"))).toBe(true);
    expect(container!.innerHTML).not.toContain("google.com/s2/favicons");
  });

  it("dispatches @ToAssistant actions when live+idle, enforces single-flight, and refuses with inline notice when blocked", async () => {
    let resolveSend!: (ok: boolean) => void;
    const sendPrompt = vi.fn().mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          resolveSend = resolve;
        }),
    );
    seedLiveTab();
    useStore.setState({ sendPrompt: sendPrompt as never });

    const ui = 'root = Card([Button("Ship It", Action([@ToAssistant("Deploy v2")]))])';
    act(() => {
      root!.render(<OpenUiCard item={openUiTool({ args: { ui } })} tabId={TAB} />);
    });
    await flushLazy();

    const btn = [...container!.querySelectorAll("button")].find((b) => b.textContent?.includes("Ship It"));
    expect(btn).toBeDefined();

    // First click starts send; second rapid click is blocked by single-flight guard.
    act(() => {
      btn!.click();
      btn!.click();
    });
    expect(sendPrompt).toHaveBeenCalledTimes(1);
    expect(sendPrompt).toHaveBeenCalledWith(TAB, "Deploy v2", "prompt");
    expect(container!.querySelector('[role="status"]')?.textContent).toContain("Sending previous action");

    await act(async () => {
      resolveSend(true);
    });

    // Blocked when session is running.
    seedLiveTab({}, { status: "running" });
    useStore.setState({ sendPrompt: sendPrompt as never });
    act(() => {
      btn!.click();
    });
    expect(sendPrompt).toHaveBeenCalledTimes(1);
    expect(container!.querySelector('[role="status"]')?.textContent).toContain("Wait for the current turn");

    // Blocked when tabId is absent (read-only transcript).
    act(() => {
      root!.render(<OpenUiCard item={openUiTool({ args: { ui } })} />);
    });
    await flushLazy();
    const roBtn = [...container!.querySelectorAll("button")].find((b) => b.textContent?.includes("Ship It"));
    act(() => {
      roBtn!.click();
    });
    expect(container!.querySelector('[role="status"]')?.textContent).toContain("read-only");
  });
  it("handles @OpenUrl and raw anchor clicks with scheme blocking, remote loopback guard, and Electron vs browser popup notice", async () => {
    const ui = [
      'b1 = Button("Unsafe", @OpenUrl("javascript:alert(1)"))',
      'b2 = Button("Loopback", @OpenUrl("http://localhost:3000"))',
      'b3 = Button("Safe", @OpenUrl("https://example.com/guide"))',
      'root = Card([b1, b2, b3])',
    ].join("\n");

    act(() => {
      root!.render(
        <TabMachineContext.Provider value="remote-box">
          <OpenUiCard item={openUiTool({ args: { ui } })} tabId={TAB} />
        </TabMachineContext.Provider>,
      );
    });
    await flushLazy();

    const clickBtn = (label: string) => {
      const btn = [...container!.querySelectorAll("button")].find((b) => b.textContent?.includes(label));
      expect(btn).toBeDefined();
      act(() => {
        btn!.click();
      });
    };

    // Unsafe scheme blocked.
    clickBtn("Unsafe");
    expect(openSpy).not.toHaveBeenCalled();
    expect(container!.querySelector('[role="status"]')?.textContent).toContain("Blocked unsafe link scheme");

    // Remote loopback blocked.
    clickBtn("Loopback");
    expect(openSpy).not.toHaveBeenCalled();
    expect(container!.querySelector('[role="status"]')?.textContent).toContain("remote-box");

    // Safe https on Electron: window.open returns null, silent success (no popup-blocked notice).
    mocks.electron = true;
    openSpy.mockReturnValue(null);
    clickBtn("Safe");
    expect(openSpy).toHaveBeenCalledWith("https://example.com/guide", "_blank", "noopener,noreferrer");
    expect(container!.querySelector('[role="status"]')?.textContent ?? "").not.toContain("Pop-up");

    // Safe https outside Electron when window.open returns null: shows popup-blocked notice.
    mocks.electron = false;
    openSpy.mockReturnValue(null);
    clickBtn("Safe");
    expect(container!.querySelector('[role="status"]')?.textContent).toContain("Pop-up was blocked");
  });

  it("renders refusal Slab on error or cancelled status", () => {
    act(() => {
      root!.render(
        <OpenUiCard
          item={openUiTool({ status: "error", resultText: "Validation refused: too large." })}
          tabId={TAB}
        />,
      );
    });
    expect(container!.textContent).toContain("Validation refused: too large.");
    expect(container!.querySelector("[data-openui-card]")).toBeNull();
  });

  it("surfaces draft state save errors in an alert banner when artifactPatchDraftState fails", async () => {
    const draftId = "10000000-0000-4000-8000-000000000088";
    const resolveSourceMock = vi.fn(async () => ({
      status: "draft" as const,
      draft: {
        draftId,
        title: "Managed Card",
        format: "openui" as const,
        source: {
          ownerInstanceId: "10000000-0000-4000-8000-000000000001",
          lineageDir: "/tmp/lineage",
          sessionId: "sess-openui-1",
          runtimeKey: null,
          toolCallId: "call-openui-managed",
          sourceHash: "c".repeat(64),
          createdAt: "2026-12-04T00:00:00.000Z",
        },
        originContext: { kind: "chat" as const },
        managed: true,
        basedOnReferenceId: null,
        createdAt: "2026-12-04T00:00:00.000Z",
        artifactId: null,
        stateRevision: 0,
        draftStateId: "10000000-0000-4000-8000-000000000089",
        previewDataSnapshotId: null,
      },
    }));
    const patchDraftStateMock = vi.fn(async () => {
      throw new Error("Draft state conflict; reload required");
    });
    Object.assign(backend, {
      artifactResolveSource: resolveSourceMock,
      artifactPatchDraftState: patchDraftStateMock,
    });
    useStore.setState({
      state: backendState({
        artifactLibraryEnabled: true,
        chats: [makeSessionSummary()],
      }),
    });

    const ui = [
      'root = Card([btn])',
      '$count = 0',
      'btn = Button("Increment", @Set($count, 1))',
    ].join("\n");

    act(() => {
      root!.render(
        <OpenUiCard
          item={openUiTool({
            toolCallId: "call-openui-managed",
            artifactDraft: { version: 1, draftId, sourceHash: "c".repeat(64) },
            args: {
              title: "Managed Card",
              ui,
              artifact: {
                protocolVersion: 1,
                stateSchema: "counter-v1",
                initialState: { count: 0 },
                datasets: [],
              },
            },
          })}
          tabId={TAB}
        />,
      );
    });
    await flushLazy();
    expect(resolveSourceMock).toHaveBeenCalledTimes(1);

    const btn = [...container!.querySelectorAll("button")].find((b) => b.textContent?.includes("Increment"));
    expect(btn).toBeDefined();
    act(() => {
      btn!.click();
    });
    await flushLazy();

    expect(patchDraftStateMock).toHaveBeenCalledTimes(1);
    const alert = container!.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("Draft state conflict; reload required");
  });

  it("hydrates valueFile datasets from the resolved draft and leaves tool-call args untouched", async () => {
    const draftId = "10000000-0000-4000-8000-0000000000aa";
    const resolveSourceMock = vi.fn(async () => ({
      status: "draft" as const,
      draft: {
        draftId,
        title: "Pi-Blade v2.2",
        format: "openui" as const,
        source: {
          ownerInstanceId: "10000000-0000-4000-8000-000000000001",
          lineageDir: "/tmp/lineage",
          sessionId: "sess-openui-1",
          runtimeKey: null,
          toolCallId: "call-renders",
          sourceHash: "c".repeat(64),
          createdAt: "2026-12-12T00:00:00.000Z",
        },
        originContext: { kind: "chat" as const },
        managed: true,
        basedOnReferenceId: null,
        createdAt: "2026-12-12T00:00:00.000Z",
        artifactId: null,
        stateRevision: 0,
        draftStateId: "10000000-0000-4000-8000-0000000000ab",
        previewDataSnapshotId: null,
      },
    }));
    const readDraftDataMock = vi.fn(async () => ({
      state: {},
      datasets: { renders: { items: [{ src: INLINE_PNG, alt: "Pi-Blade" }] } },
    }));
    Object.assign(backend, {
      artifactResolveSource: resolveSourceMock,
      artifactReadDraftData: readDraftDataMock,
    });
    useStore.setState({
      state: backendState({ artifactLibraryEnabled: true, chats: [makeSessionSummary()] }),
    });
    const args = {
      title: "Pi-Blade v2.2",
      ui: [
        'root = Card([gallery])',
        'views = Query("renders", {}, {items: []})',
        'gallery = ImageGallery(views.items)',
      ].join("\n"),
      artifact: {
        protocolVersion: 1 as const,
        stateSchema: "gallery-v1",
        initialState: {},
        datasets: [{
          id: "renders",
          title: "Renders",
          schema: "images-v1",
          valueFile: "local://renders.json",
          provenance: {
            source: { kind: "file", label: "Renders", locator: "renders.json" },
            method: { kind: "import", description: "Read gallery" },
            refresh: { kind: "session", instructions: "Read renders.json", requiredSources: ["renders.json"] },
          },
        }],
      },
    };
    const item = openUiTool({ toolCallId: "call-renders", args });

    act(() => {
      root!.render(<OpenUiCard item={item} tabId={TAB} />);
    });
    await flushLazy();
    await vi.waitFor(() => {
      expect(container!.querySelector('img[src^="data:image/png;base64,"]')).not.toBeNull();
    });

    expect(readDraftDataMock).toHaveBeenCalledWith({ draftId });
    expect(item.args).not.toHaveProperty("artifact.datasets.0.value");
    expect((item.args as typeof args).artifact.datasets[0]).toMatchObject({ valueFile: "local://renders.json" });
  });

  it("renders replayed historyToItems omp-ui_render_ui cards carrying args.i on local and remote-owned tabs", async () => {
    const argsWithoutIntent = {
      title: "Replayed Dashboard",
      ui: 'root = Card([TextContent("Replayed OpenUI body")])',
    };
    const argsWithIntent = { i: "Rendering dashboard card", ...argsWithoutIntent };
    const items = historyToItems([
      {
        role: "assistant",
        content: [{ type: "toolCall", id: "call-replay-1", name: OPENUI_TOOL_NAME, arguments: argsWithIntent }],
      },
      {
        role: "toolResult",
        toolCallId: "call-replay-1",
        toolName: OPENUI_TOOL_NAME,
        isError: false,
        content: [{ type: "text", text: 'Rendered "Replayed Dashboard" (48 bytes) inline in the transcript.' }],
      },
    ]);
    const replayed = items.find((entry): entry is ToolItem => entry.kind === "tool");
    expect(replayed).toBeDefined();
    expect(replayed!.args).toEqual(argsWithIntent);

    // Local tab without artifactDraft metadata: fallback WebCrypto hash matches args without i.
    const expectedDigest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(artifactCanonicalJson(argsWithoutIntent)),
    );
    const expectedHash = [...new Uint8Array(expectedDigest)].map((v) => v.toString(16).padStart(2, "0")).join("");
    const resolveSourceMock = vi.fn(async () => ({ status: "missing" as const }));
    Object.assign(backend, { artifactResolveSource: resolveSourceMock });
    useStore.setState({
      state: backendState({ artifactLibraryEnabled: true, chats: [makeSessionSummary()] }),
    });

    act(() => {
      root!.render(<OpenUiCard item={replayed!} tabId={TAB} />);
    });
    await flushLazy();
    expect(container!.textContent).toContain("Replayed OpenUI body");
    expect(container!.textContent).not.toContain('Rendered "Replayed Dashboard"');
    await vi.waitFor(() => expect(resolveSourceMock).toHaveBeenCalledTimes(1));
    expect(resolveSourceMock).toHaveBeenCalledWith(expect.objectContaining({ sourceHash: expectedHash }));

    // Remote-owned tab: still renders cleanly without invoking local resolveSource.
    resolveSourceMock.mockClear();
    useStore.setState({
      state: remoteOwnedState(TAB, "remote-1"),
    });
    act(() => {
      root!.render(<OpenUiCard item={replayed!} tabId={TAB} />);
    });
    await flushLazy();
    expect(container!.textContent).toContain("Replayed OpenUI body");
    expect(resolveSourceMock).not.toHaveBeenCalled();
  });

  it("displays parsed.reason (not success resultText) when status is done and args fail contract validation", () => {
    act(() => {
      root!.render(
        <OpenUiCard
          item={openUiTool({
            status: "done",
            args: {
              title: "Broken",
              ui: 'root = Card([TextContent("Hello")])',
              extra: true,
            },
            resultText: 'Rendered "Broken" (40 bytes) inline in the transcript.',
          })}
          tabId={TAB}
        />,
      );
    });
    expect(container!.querySelector("[data-openui-card]")).toBeNull();
    expect(container!.textContent).toContain("Unknown field: extra");
    expect(container!.textContent).not.toContain('Rendered "Broken"');
  });
});
