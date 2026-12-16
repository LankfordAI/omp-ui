// @vitest-environment jsdom
import { EditorView } from "@codemirror/view";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  LocalFileReadResult,
  MediaBytesPayload,
  ProjectFileBytesResult,
  ProjectFileReadResult,
  ProjectFileWriteResult,
} from "@omp-ui/core/types";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
if (typeof Range !== "undefined" && typeof Range.prototype.getClientRects !== "function") {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
}
if (typeof Range !== "undefined" && typeof Range.prototype.getBoundingClientRect !== "function") {
  Range.prototype.getBoundingClientRect = () => ({
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    toJSON: () => ({}),
  }) as DOMRect;
}

const platform = vi.hoisted(() => ({ electron: true }));
vi.mock("../../lib/platform", () => ({
  get IS_ELECTRON() {
    return platform.electron;
  },
  IS_MAC: false,
  IS_WINDOWS: false,
}));

const backendMocks = vi.hoisted(() => ({
  readProjectFile: vi.fn<
    (cwd: string, filePath: string) => Promise<ProjectFileReadResult>
  >(),
  writeProjectFile: vi.fn<
    (
      cwd: string,
      filePath: string,
      content: string,
      expectedMtimeMs?: number | null,
      unlockedOutsideAbsPath?: string | null,
    ) => Promise<ProjectFileWriteResult>
  >(),
  readProjectFileBytes: vi.fn<
    (cwd: string, filePath: string) => Promise<ProjectFileBytesResult>
  >(),
  readLocalFile: vi.fn<
    (tabId: string, value: string) => Promise<LocalFileReadResult>
  >(),
  checkLocalFiles: vi.fn<
    (tabId: string, values: string[]) => Promise<string[]>
  >(),
  openProject: vi.fn(),
}));

vi.mock("../../backend", () => ({
  backendFor: () => backendMocks,
  backend: backendMocks,
  displayMessage: (e: unknown) => String(e),
}));
import { applyBackdropMotion } from "../../lib/backdrop-motion";
import type { RenderItem } from "../../lib/transcript";
import { useStore } from "../../store";
import { rpcTabState } from "../../test/fixtures";
import { TabPaintingContext } from "../TabPaintingContext";
import { EditorPane, type EditorPanePosture } from "./EditorPane";

const TAB = "tab-editor-test";
const CWD = "/project";

let mounted: { el: HTMLDivElement; root: Root } | null = null;

let urlSeq = 0;
let reducedMotion = false;
const createObjectURLMock = vi.fn<(blob: Blob) => string>(() => `blob:preview-${++urlSeq}`);
const revokeObjectURLMock = vi.fn();
const matchMediaMock = vi.fn((query: string) => ({
  matches: query.includes("prefers-reduced-motion") ? reducedMotion : false,
  media: query,
  onchange: null,
  addEventListener: vi.fn(),
  removeEventListener: vi.fn(),
  addListener: vi.fn(),
  removeListener: vi.fn(),
  dispatchEvent: () => false,
}));

function mediaMetadata(overrides: Partial<MediaBytesPayload> = {}): MediaBytesPayload {
  return {
    previewKind: "image",
    mime: "image/png",
    animated: false,
    data: "cHJldmlldw==",
    size: 8,
    mtimeMs: 1000,
    ...overrides,
  };
}

function mediaBytesResult(
  path: string,
  metadata: MediaBytesPayload = mediaMetadata(),
  opts?: { outsideProject?: boolean; absPath?: string },
): ProjectFileBytesResult {
  return {
    ok: true,
    path,
    absPath: opts?.absPath ?? `/project/${path}`,
    ...(opts?.outsideProject ? { outsideProject: true } : {}),
    metadata,
  };
}

function localTextResult(
  path: string,
  content: string,
  overrides: Partial<Extract<LocalFileReadResult, { ok: true; kind: "text" }>> = {},
): LocalFileReadResult {
  const value = path.replace(/^local:\/\//, "");
  return {
    ok: true,
    kind: "text",
    path: `local://${value}`,
    content,
    size: content.length,
    mtimeMs: 1000,
    ...overrides,
  };
}

function mount(
  tabId = TAB,
  posture: EditorPanePosture = "split",
  painting?: boolean,
): HTMLDivElement {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  mounted = { el, root };
  const editor = <EditorPane tabId={tabId} posture={posture} />;
  act(() => {
    root.render(
      painting === undefined ? (
        editor
      ) : (
        <TabPaintingContext.Provider value={painting}>{editor}</TabPaintingContext.Provider>
      ),
    );
  });
  return el;
}

async function flush(turns = 5): Promise<void> {
  for (let i = 0; i < turns; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

function seedStore(
  openFiles: Array<{ path: string; selection?: { line: number; endLine?: number } | null }> = [],
  opts?: { instanceId?: string | null; branchDiffRevision?: number; items?: RenderItem[] },
) {
  const instanceId = opts?.instanceId ?? null;
  const base = rpcTabState({
    editorPane: {
      open: true,
      fullscreen: false,
      openFiles,
      activePath: openFiles[0]?.path ?? null,
      jumpNonce: 1,
    },
    items:
      opts?.items ??
      [
        {
          kind: "tool",
          id: "t1",
          toolCallId: "t1",
          name: "edit",
          args: { path: "src/app.ts" },
          path: "src/app.ts",
          status: "done",
        },
      ],
  });
  const project = {
    project: {
      path: CWD,
      name: "project",
    },
    path: CWD,
    name: "project",
    sessions: [
      {
        tabId: TAB,
        sessionId: "sess-1",
        lineageDir: "lin-1",
        projectCwd: CWD,
        mode: "rpc-ui",
        live: "live",
        launchedAt: 1,
        cachedTitle: "Test",
        cachedModified: 1,
        settledAtMs: null,
        pinnedAtMs: null,
        snoozed: false,
        snoozedUntilMs: null,
        reminderAtMs: null,
      },
    ],
  };
  const state =
    instanceId === null
      ? { projects: [project], chats: [], remoteInstances: [] }
      : {
          projects: [],
          chats: [],
          remoteInstances: [{ id: instanceId, projects: [project], chats: [] }],
        };
  useStore.setState({
    state: state as never,
    rpc: { [TAB]: base },
    branchDiffRevision:
      opts?.branchDiffRevision !== undefined
        ? { [instanceId === null ? CWD : `${instanceId}::${CWD}`]: opts.branchDiffRevision }
        : {},
  });
}

function buttonWithText(el: HTMLElement, text: string): HTMLButtonElement | undefined {
  return Array.from(el.querySelectorAll("button")).find(
    (b) => b.textContent?.trim() === text,
  ) as HTMLButtonElement | undefined;
}

function buttonByTip(el: HTMLElement, tip: string): HTMLButtonElement | undefined {
  return Array.from(el.querySelectorAll("button")).find(
    (b) => b.getAttribute("data-tip") === tip,
  ) as HTMLButtonElement | undefined;
}

function copyButton(el: HTMLElement): HTMLButtonElement {
  const found = Array.from(el.querySelectorAll("button")).find((b) => {
    const text = b.textContent?.trim();
    return text === "Copy path" || text === "Copied";
  });
  expect(found, "Copy path button not found").toBeDefined();
  return found as HTMLButtonElement;
}

function tabButton(el: HTMLElement, label: string): HTMLButtonElement {
  const found = Array.from(el.querySelectorAll('[role="tab"] button')).find((b) =>
    b.textContent?.includes(label),
  );
  expect(found, `tab button for ${label} not found`).toBeDefined();
  return found as HTMLButtonElement;
}

describe("EditorPane", () => {
  beforeEach(() => {
    platform.electron = true;
    urlSeq = 0;
    reducedMotion = false;
    createObjectURLMock.mockClear();
    revokeObjectURLMock.mockClear();
    matchMediaMock.mockClear();
    backendMocks.readProjectFile.mockReset();
    backendMocks.writeProjectFile.mockReset();
    backendMocks.readProjectFileBytes.mockReset();
    backendMocks.readLocalFile.mockReset();
    backendMocks.checkLocalFiles.mockReset();
    backendMocks.openProject.mockReset();
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      writable: true,
      value: createObjectURLMock,
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      writable: true,
      value: revokeObjectURLMock,
    });
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: matchMediaMock,
    });
    applyBackdropMotion(true);
    useStore.setState({ settingsPage: null, settingsTarget: null });
  });
  afterEach(() => {
    if (mounted) {
      const { root, el } = mounted;
      mounted = null;
      act(() => root.unmount());
      el.remove();
    }
    Reflect.deleteProperty(document, "hidden");
    vi.unstubAllGlobals();
  });

  it("loads and renders a file with its line selection badge", async () => {
    seedStore([{ path: "src/app.ts", selection: { line: 2, endLine: 3 } }]);
    backendMocks.readProjectFile.mockResolvedValue({
      ok: true,
      path: "src/app.ts",
      absPath: "/project/src/app.ts",
      content: "const a = 1;\nconst b = 2;\nconst c = 3;\n",
      mtimeMs: 1000,
      size: 39,
    });

    const el = mount();
    await flush();

    expect(backendMocks.readProjectFile).toHaveBeenCalledWith(CWD, "src/app.ts");
    expect(el.querySelector("[data-editor-surface]")).not.toBeNull();
    expect(el.textContent).toContain(":2–3");
    expect(el.querySelector(".cm-editor")?.textContent).toContain("const b = 2;");
  });

  it("shows session-touched files in the empty state and opens on click", async () => {
    seedStore([]);
    backendMocks.readProjectFile.mockResolvedValue({
      ok: true,
      path: "src/app.ts",
      absPath: "/project/src/app.ts",
      content: "export const ok = true;\n",
      mtimeMs: 2000,
      size: 24,
    });

    const el = mount();
    expect(el.textContent).toContain("Files touched in this session");

    const fileBtn = Array.from(el.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("app.ts"),
    );
    expect(fileBtn).toBeDefined();
    act(() => fileBtn!.click());
    await flush();

    expect(backendMocks.readProjectFile).toHaveBeenCalledWith(CWD, "src/app.ts");
    expect(el.querySelector(".cm-editor")?.textContent).toContain("export const ok = true;");
  });

  it("surfaces refusal errors cleanly for unknown binary files without Retry", async () => {
    seedStore([{ path: "assets/blob.bin" }]);
    backendMocks.readProjectFile.mockResolvedValue({
      ok: false,
      reason: "binary",
      size: 4096,
    });

    const el = mount();
    await flush();

    expect(el.textContent).toContain("This file cannot be previewed.");
    expect(el.textContent).toContain("Binary files have no text source");
    expect(Array.from(el.querySelectorAll("button")).find((b) => b.textContent?.trim() === "Retry")).toBeUndefined();
  });

  it("supports switching and closing open file tabs", async () => {
    seedStore([{ path: "src/one.ts" }, { path: "src/two.ts" }]);
    backendMocks.readProjectFile.mockImplementation(async (_cwd, p) => ({
      ok: true,
      path: p,
      absPath: `/project/${p}`,
      content: `// ${p}\n`,
      mtimeMs: 1000,
      size: 12,
    }));

    const el = mount();
    await flush();
    expect(el.querySelector(".cm-editor")?.textContent).toContain("// src/one.ts");

    const twoTab = Array.from(el.querySelectorAll('[role="tab"] button')).find((b) =>
      b.textContent?.includes("two.ts"),
    ) as HTMLButtonElement | undefined;
    expect(twoTab).toBeDefined();
    act(() => twoTab!.click());
    await flush();
    expect(el.querySelector(".cm-editor")?.textContent).toContain("// src/two.ts");

    const closeTwo = el.querySelector<HTMLButtonElement>('button[aria-label="Close two.ts"]');
    expect(closeTwo).not.toBeNull();
    act(() => closeTwo!.click());
    expect(useStore.getState().rpc[TAB]?.editorPane.activePath).toBe("src/one.ts");
  });

  it("saves dirty edits with expectedMtimeMs and handles mtime conflict with overwrite option", async () => {
    seedStore([{ path: "src/app.ts" }]);
    backendMocks.readProjectFile.mockResolvedValue({
      ok: true,
      path: "src/app.ts",
      absPath: "/project/src/app.ts",
      content: "const a = 1;\n",
      mtimeMs: 5000,
      size: 13,
    });
    backendMocks.writeProjectFile
      .mockResolvedValueOnce({ ok: false, reason: "conflict", mtimeMs: 9000 })
      .mockResolvedValueOnce({ ok: true, mtimeMs: 9100, size: 17 });

    const el = mount();
    await flush();

    const cmEditor = el.querySelector<HTMLElement>(".cm-editor");
    expect(cmEditor).not.toBeNull();
    const cmView = EditorView.findFromDOM(cmEditor!);
    expect(cmView).not.toBeNull();
    act(() => {
      cmView!.dispatch({ changes: { from: 0, to: 13, insert: "const a = 2222;\n" } });
    });
    await flush();

    const saveBtn = Array.from(el.querySelectorAll("button")).find(
      (b) => b.getAttribute("data-tip") === "Save file (Mod+S)",
    );
    expect(saveBtn).toBeDefined();
    expect(saveBtn!.disabled).toBe(false);
    expect(el.querySelector('[aria-label="Unsaved changes"]')).not.toBeNull();

    act(() => saveBtn!.click());
    await flush();

    expect(backendMocks.writeProjectFile).toHaveBeenCalledWith(
      CWD,
      "src/app.ts",
      "const a = 2222;\n",
      5000,
      null,
    );
    expect(el.textContent).toContain("This file changed on disk since you opened it.");

    const overwriteBtn = Array.from(el.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Overwrite anyway"),
    );
    expect(overwriteBtn).toBeDefined();
    act(() => overwriteBtn!.click());
    await flush();

    expect(backendMocks.writeProjectFile).toHaveBeenLastCalledWith(
      CWD,
      "src/app.ts",
      "const a = 2222;\n",
      null,
      null,
    );
    expect(el.querySelector('[aria-label="Unsaved changes"]')).toBeNull();
  });

  it("opens outside-project files read-only with real path, Read-only badge, pencil tooltip, and hidden Save/Diff/VS Code", async () => {
    seedStore([{ path: "/hosts" }]);
    backendMocks.readProjectFile.mockResolvedValue({
      ok: true,
      path: "/hosts",
      absPath: "/hosts",
      outsideProject: true,
      content: "127.0.0.1 localhost\n",
      mtimeMs: 3000,
      size: 20,
    });

    const el = mount();
    await flush();

    const surface = el.querySelector("[data-editor-surface]");
    expect(surface?.getAttribute("data-readonly")).toBe("true");
    // Root-level path renders /hosts without doubling the slash.
    expect(el.textContent).toContain("/hosts");
    expect(el.textContent).not.toContain("//hosts");
    expect(el.textContent).toContain("Read-only");

    const pencilBtn = el.querySelector<HTMLButtonElement>('button[aria-label="Edit file"]');
    expect(pencilBtn).not.toBeNull();
    expect(pencilBtn?.getAttribute("data-tip")).toBe("Edit file");
    expect(pencilBtn?.getAttribute("title")).toBeNull();
    expect(pencilBtn?.getAttribute("aria-pressed")).toBe("false");

    // Save, View in Diff pane, and VS Code jump are hidden.
    expect(
      Array.from(el.querySelectorAll("button")).find((b) => b.getAttribute("data-tip") === "Save file (Mod+S)"),
    ).toBeUndefined();
    expect(el.querySelector('button[aria-label="View in Diff pane"]')).toBeNull();
    expect(el.textContent).not.toContain("VS Code ↗");
  });

  it("unlocks editing via pencil, passes unlockedOutsideAbsPath on save, keeps second read-only file locked on switch, preserves unlock on clean reload, and re-locks when clean", async () => {
    seedStore([{ path: "/outside/one.toml" }, { path: "/outside/two.toml" }]);
    backendMocks.readProjectFile.mockImplementation(async (_cwd, p) => ({
      ok: true,
      path: p,
      absPath: p,
      outsideProject: true,
      content: p.endsWith("one.toml") ? "a = 1\n" : "b = 2\n",
      mtimeMs: 4000,
      size: 6,
    }));
    backendMocks.writeProjectFile.mockResolvedValue({ ok: true, mtimeMs: 4100, size: 7 });

    const el = mount();
    await flush();
    expect(el.querySelector("[data-editor-surface]")?.getAttribute("data-readonly")).toBe("true");

    // Switch to second outside file — newly created EditorState must stay read-only.
    const twoTab = Array.from(el.querySelectorAll('[role="tab"] button')).find((b) =>
      b.textContent?.includes("two.toml"),
    ) as HTMLButtonElement | undefined;
    act(() => twoTab!.click());
    await flush();
    expect(el.querySelector("[data-editor-surface]")?.getAttribute("data-readonly")).toBe("true");
    const cmTwo = EditorView.findFromDOM(el.querySelector<HTMLElement>(".cm-editor")!);
    expect(cmTwo?.state.readOnly).toBe(true);

    // Switch back to one.toml and unlock with pencil.
    const oneTab = Array.from(el.querySelectorAll('[role="tab"] button')).find((b) =>
      b.textContent?.includes("one.toml"),
    ) as HTMLButtonElement | undefined;
    act(() => oneTab!.click());
    await flush();

    const pencilBtn = el.querySelector<HTMLButtonElement>('button[aria-label="Edit file"]');
    act(() => pencilBtn!.click());
    await flush();

    expect(el.querySelector("[data-editor-surface]")?.getAttribute("data-readonly")).toBeNull();
    expect(el.textContent).toContain("Outside project");
    const unlockedPencil = el.querySelector<HTMLButtonElement>('button[aria-label="Return to read-only"]');
    expect(unlockedPencil?.getAttribute("aria-pressed")).toBe("true");
    expect(unlockedPencil?.disabled).toBe(false);

    // Clean reload preserves editingUnlocked.
    const reloadBtn = el.querySelector<HTMLButtonElement>('button[aria-label="Reload file from disk"]');
    act(() => reloadBtn!.click());
    await flush();
    expect(el.querySelector("[data-editor-surface]")?.getAttribute("data-readonly")).toBeNull();
    expect(el.querySelector<HTMLButtonElement>('button[aria-label="Return to read-only"]')).not.toBeNull();

    // Edit in CodeMirror: pencil becomes disabled while dirty; save sends unlockedOutsideAbsPath.
    const cmOne = EditorView.findFromDOM(el.querySelector<HTMLElement>(".cm-editor")!);
    act(() => {
      cmOne!.dispatch({ changes: { from: 0, to: 6, insert: "a = 99\n" } });
    });
    await flush();

    const dirtyPencil = el.querySelector<HTMLButtonElement>(
      'button[aria-label="Save or reload to return to read-only"]',
    );
    expect(dirtyPencil?.disabled).toBe(true);

    const saveBtn = Array.from(el.querySelectorAll("button")).find(
      (b) => b.getAttribute("data-tip") === "Save file (Mod+S)",
    );
    expect(saveBtn).toBeDefined();
    act(() => saveBtn!.click());
    await flush();

    expect(backendMocks.writeProjectFile).toHaveBeenCalledWith(
      CWD,
      "/outside/one.toml",
      "a = 99\n",
      4000,
      "/outside/one.toml",
    );

    // Once clean again, pencil re-enables and returns buffer to read-only on click.
    const cleanPencil = el.querySelector<HTMLButtonElement>('button[aria-label="Return to read-only"]');
    expect(cleanPencil?.disabled).toBe(false);
    act(() => cleanPencil!.click());
    await flush();
    expect(el.querySelector("[data-editor-surface]")?.getAttribute("data-readonly")).toBe("true");
  });

  it("preserves dirty outside edits on opt-out silent refresh, manual reload failure, and alias re-open", async () => {
    seedStore([{ path: "/outside/cfg.toml" }], { branchDiffRevision: 0 });
    backendMocks.readProjectFile.mockResolvedValueOnce({
      ok: true,
      path: "/outside/cfg.toml",
      absPath: "/outside/cfg.toml",
      outsideProject: true,
      content: "v = 1\n",
      mtimeMs: 1000,
      size: 6,
    });

    const el = mount();
    await flush();

    // Unlock and dirty the buffer.
    act(() => el.querySelector<HTMLButtonElement>('button[aria-label="Edit file"]')!.click());
    await flush();
    const cmView = EditorView.findFromDOM(el.querySelector<HTMLElement>(".cm-editor")!);
    act(() => {
      cmView!.dispatch({ changes: { from: 0, to: 6, insert: "v = 2\n" } });
    });
    await flush();

    // User turns setting OFF, then branchDiffRevision bumps (silent check returns "outside").
    backendMocks.readProjectFile.mockResolvedValueOnce({ ok: false, reason: "outside" });
    act(() => {
      useStore.setState({ branchDiffRevision: { [CWD]: 1 } });
    });
    await flush();
    expect(el.querySelector("[data-editor-surface]")).not.toBeNull();
    expect(el.querySelector(".cm-editor")?.textContent).toContain("v = 2");
    expect(el.textContent).toContain("Outside project root.");

    // Manual reload also fails with "outside" — dirty edits stay intact instead of wiping to error screen.
    backendMocks.readProjectFile.mockResolvedValueOnce({ ok: false, reason: "outside" });
    act(() => el.querySelector<HTMLButtonElement>('button[aria-label="Reload file from disk"]')!.click());
    await flush();
    expect(el.querySelector("[data-editor-surface]")).not.toBeNull();
    expect(el.querySelector(".cm-editor")?.textContent).toContain("v = 2");

    // Re-opening via alias (~/cfg.toml) resolves to canonical /outside/cfg.toml and preserves dirty edits.
    backendMocks.readProjectFile.mockResolvedValueOnce({
      ok: true,
      path: "/outside/cfg.toml",
      absPath: "/outside/cfg.toml",
      outsideProject: true,
      content: "v = 1\n",
      mtimeMs: 1000,
      size: 6,
    });
    act(() => {
      useStore.getState().openEditorPane(TAB, { path: "~/cfg.toml", line: 1 });
    });
    await flush();
    expect(useStore.getState().rpc[TAB]?.editorPane.activePath).toBe("/outside/cfg.toml");
    expect(el.querySelector(".cm-editor")?.textContent).toContain("v = 2");
  });

  it("renders Open settings button on outside read error only for local desktop sessions and navigates to safety/host-access", async () => {
    seedStore([{ path: "/outside/a.ts" }]);
    backendMocks.readProjectFile.mockResolvedValue({ ok: false, reason: "outside" });

    const el = mount();
    await flush();
    const openBtn = Array.from(el.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Open settings",
    );
    expect(openBtn).toBeDefined();
    act(() => openBtn!.click());
    expect(useStore.getState().settingsPage).not.toBeNull();
    expect(useStore.getState().settingsTarget).toMatchObject({
      domain: "safety",
      subTab: "host-access",
    });

    // Unmount and check web client (IS_ELECTRON = false): no Open settings button.
    act(() => mounted!.root.unmount());
    mounted!.el.remove();
    mounted = null;
    platform.electron = false;
    seedStore([{ path: "/outside/a.ts" }]);
    const webEl = mount();
    await flush();
    expect(
      Array.from(webEl.querySelectorAll("button")).find((b) => b.textContent?.trim() === "Open settings"),
    ).toBeUndefined();

    // Remote instance on desktop: no Open settings button.
    act(() => mounted!.root.unmount());
    mounted!.el.remove();
    mounted = null;
    platform.electron = true;
    seedStore([{ path: "/outside/a.ts" }], { instanceId: "inst-remote" });
    const remoteEl = mount();
    await flush();
    expect(
      Array.from(remoteEl.querySelectorAll("button")).find((b) => b.textContent?.trim() === "Open settings"),
    ).toBeUndefined();
  });

  it("surfaces the protected-path error banner when writeProjectFile returns forbidden", async () => {
    seedStore([{ path: "/other-repo/.git/config" }]);
    backendMocks.readProjectFile.mockResolvedValue({
      ok: true,
      path: "/other-repo/.git/config",
      absPath: "/other-repo/.git/config",
      outsideProject: true,
      content: "[core]\n",
      mtimeMs: 5000,
      size: 7,
    });
    backendMocks.writeProjectFile.mockResolvedValue({ ok: false, reason: "forbidden" });

    const el = mount();
    await flush();
    act(() => el.querySelector<HTMLButtonElement>('button[aria-label="Edit file"]')!.click());
    await flush();

    const cmView = EditorView.findFromDOM(el.querySelector<HTMLElement>(".cm-editor")!);
    act(() => {
      cmView!.dispatch({ changes: { from: 0, to: 7, insert: "[core]\n\tbare = true\n" } });
    });
    await flush();

    const saveBtn = Array.from(el.querySelectorAll("button")).find(
      (b) => b.getAttribute("data-tip") === "Save file (Mod+S)",
    );
    act(() => saveBtn!.click());
    await flush();

    expect(el.textContent).toContain(
      "Protected path cannot be edited here (.git and omp/omp-ui data folders are read-only).",
    );
  });

  it.each(["split", "column", "sheet"] as const)(
    "opens image, SVG, Markdown, video, and audio viewers in %s posture",
    async (posture) => {
      seedStore([
        { path: "assets/shot.png" },
        { path: "assets/diagram.svg" },
        { path: "README.md" },
        { path: "assets/clip.mp4" },
        { path: "assets/tone.mp3" },
      ]);
      backendMocks.readProjectFileBytes.mockImplementation(async (_cwd, p) => {
        if (p === "assets/shot.png") {
          return mediaBytesResult(p, mediaMetadata({ size: 2048 }));
        }
        if (p === "assets/clip.mp4") {
          return mediaBytesResult(
            p,
            mediaMetadata({ previewKind: "video", mime: "video/mp4", size: 4096 }),
          );
        }
        return mediaBytesResult(
          p,
          mediaMetadata({ previewKind: "audio", mime: "audio/mpeg", size: 1024 }),
        );
      });
      backendMocks.readProjectFile.mockImplementation(async (_cwd, p) => ({
        ok: true,
        path: p,
        absPath: `/project/${p}`,
        content: p.endsWith(".svg")
          ? '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>'
          : "# Notes\n\nBody\n",
        mtimeMs: 1000,
        size: 20,
      }));

      const el = mount(TAB, posture);
      await flush();

      expect(backendMocks.readProjectFileBytes).toHaveBeenCalledWith(CWD, "assets/shot.png");
      expect(el.querySelector('[data-editor-viewer="image"] img')).not.toBeNull();
      expect(el.querySelector('[data-editor-viewer="image"] .preview-checker')).not.toBeNull();
      expect(el.querySelector(".cm-editor")).toBeNull();
      expect(buttonByTip(el, "Save file (Mod+S)")).toBeUndefined();
      expect(el.querySelector('button[aria-label="Enable line wrap"]')).toBeNull();
      expect(el.querySelector('button[aria-label="Reload file from disk"]')).not.toBeNull();
      expect(el.textContent).toContain("VS Code ↗");
      if (posture === "sheet") {
        expect(el.querySelector('button[aria-label="Expand editor to full column"]')).toBeNull();
      } else {
        expect(
          el.querySelector('button[aria-label="Expand editor to full column"]'),
        ).not.toBeNull();
      }

      act(() => tabButton(el, "diagram.svg").click());
      await flush();
      expect(backendMocks.readProjectFile).toHaveBeenCalledWith(CWD, "assets/diagram.svg");
      expect(
        el.querySelector<HTMLImageElement>('[data-editor-viewer="svg"] img')?.src.startsWith(
          "data:image/svg+xml",
        ),
      ).toBe(true);
      expect(el.querySelector('[data-editor-viewer="svg"] script')).toBeNull();

      act(() => tabButton(el, "README.md").click());
      await flush();
      expect(el.querySelector('[data-editor-viewer="markdown"]')?.textContent).toContain("Notes");
      expect(el.querySelector("iframe")).toBeNull();

      act(() => tabButton(el, "clip.mp4").click());
      await flush();
      const video = el.querySelector<HTMLVideoElement>('[data-editor-viewer="video"] video');
      expect(video).not.toBeNull();
      expect(video!.controls).toBe(true);
      expect(video!.autoplay).toBe(false);
      expect(video!.preload).toBe("metadata");
      expect(video!.src.startsWith("blob:")).toBe(true);

      act(() => tabButton(el, "tone.mp3").click());
      await flush();
      const audio = el.querySelector<HTMLAudioElement>('[data-editor-viewer="audio"] audio');
      expect(audio).not.toBeNull();
      expect(audio!.controls).toBe(true);
      expect(audio!.autoplay).toBe(false);
      expect(audio!.preload).toBe("metadata");
      expect(audio!.src.startsWith("blob:")).toBe(true);
    },
  );

  it("renders raster images with facts, zoom toggle, checkerboard, and revokes blob URLs on close and unmount", async () => {
    seedStore([{ path: "assets/hero.png" }]);
    backendMocks.readProjectFileBytes.mockResolvedValue(
      mediaBytesResult("assets/hero.png", mediaMetadata({ size: 2048 })),
    );

    const el = mount();
    await flush();

    expect(backendMocks.readProjectFileBytes).toHaveBeenCalledWith(CWD, "assets/hero.png");
    expect(backendMocks.readProjectFile).not.toHaveBeenCalled();
    expect(createObjectURLMock).toHaveBeenCalledTimes(1);
    const url = createObjectURLMock.mock.results[0]!.value as string;
    expect(el.querySelector('[data-editor-viewer="image"]')).not.toBeNull();
    expect(el.querySelector(".preview-checker")).not.toBeNull();
    const img = el.querySelector<HTMLImageElement>('[data-editor-viewer="image"] img')!;
    expect(img.getAttribute("src")).toBe(url);
    expect(el.querySelector("[data-editor-facts]")?.textContent).toBe("Image · 2.0KB");

    const zoomGroup = el.querySelector('[role="group"][aria-label="Image zoom"]')!;
    const fitBtn = Array.from(zoomGroup.querySelectorAll("button")).find(
      (b) => b.textContent === "Fit",
    ) as HTMLButtonElement;
    const actualBtn = Array.from(zoomGroup.querySelectorAll("button")).find(
      (b) => b.textContent === "100%",
    ) as HTMLButtonElement;
    expect(fitBtn.getAttribute("aria-pressed")).toBe("true");
    expect(actualBtn.getAttribute("aria-pressed")).toBe("false");
    act(() => actualBtn.click());
    await flush();
    expect(el.querySelector(".preview-checker")?.getAttribute("data-image-fit")).toBe("actual");
    expect(actualBtn.getAttribute("aria-pressed")).toBe("true");
    expect(fitBtn.getAttribute("aria-pressed")).toBe("false");

    Object.defineProperty(img, "naturalWidth", { configurable: true, value: 1240 });
    Object.defineProperty(img, "naturalHeight", { configurable: true, value: 820 });
    act(() => {
      img.dispatchEvent(new Event("load"));
    });
    await flush();
    expect(el.querySelector("[data-editor-facts]")?.textContent).toBe(
      "Image · 1240×820 · 2.0KB",
    );

    act(() => el.querySelector<HTMLButtonElement>('button[aria-label="Close hero.png"]')!.click());
    await flush();
    expect(useStore.getState().rpc[TAB]?.editorPane.openFiles).toHaveLength(0);
    expect(revokeObjectURLMock).toHaveBeenCalledWith(url);

    act(() => mounted!.root.unmount());
    mounted!.el.remove();
    mounted = null;

    seedStore([{ path: "assets/hero.png" }]);
    backendMocks.readProjectFileBytes.mockResolvedValue(
      mediaBytesResult("assets/hero.png", mediaMetadata({ size: 2048 })),
    );
    const el2 = mount();
    await flush();
    const url2 = createObjectURLMock.mock.results[1]!.value as string;
    act(() => mounted!.root.unmount());
    mounted!.el.remove();
    mounted = null;
    expect(revokeObjectURLMock).toHaveBeenCalledWith(url2);
    expect(el2.querySelector('[data-editor-viewer="image"]')).toBeNull();
  });

  it("transfers a media buffer and owned blob URL when the backend returns a canonical path", async () => {
    seedStore([{ path: "~/short.png" }]);
    backendMocks.readProjectFileBytes.mockResolvedValue(
      mediaBytesResult("assets/real.png", mediaMetadata(), {
        absPath: "/project/assets/real.png",
      }),
    );

    const el = mount();
    await flush();

    expect(backendMocks.readProjectFileBytes).toHaveBeenCalledWith(CWD, "~/short.png");
    expect(useStore.getState().rpc[TAB]?.editorPane.openFiles.map((f) => f.path)).toEqual([
      "assets/real.png",
    ]);
    expect(useStore.getState().rpc[TAB]?.editorPane.activePath).toBe("assets/real.png");
    expect(revokeObjectURLMock).not.toHaveBeenCalled();
    const url = createObjectURLMock.mock.results[0]!.value as string;
    expect(el.querySelector<HTMLImageElement>('[data-editor-viewer="image"] img')?.getAttribute("src")).toBe(
      url,
    );
    expect(el.querySelector('[role="tab"]')?.textContent).toContain("real.png");
  });

  it("discards stale media responses after tab close and revokes the generated URL", async () => {
    const deferred = Promise.withResolvers<ProjectFileBytesResult>();
    seedStore([{ path: "assets/slow.png" }]);
    backendMocks.readProjectFileBytes.mockReturnValueOnce(deferred.promise);

    const el = mount();
    await flush();
    expect(createObjectURLMock).not.toHaveBeenCalled();

    act(() => el.querySelector<HTMLButtonElement>('button[aria-label="Close slow.png"]')!.click());
    await flush();
    expect(useStore.getState().rpc[TAB]?.editorPane.openFiles).toHaveLength(0);

    await act(async () => {
      deferred.resolve(mediaBytesResult("assets/slow.png"));
      await Promise.resolve();
    });
    await flush();

    expect(createObjectURLMock).toHaveBeenCalledTimes(1);
    expect(revokeObjectURLMock).toHaveBeenCalledWith(
      createObjectURLMock.mock.results[0]!.value as string,
    );
    expect(el.querySelector('[data-editor-viewer="image"]')).toBeNull();
    expect(useStore.getState().rpc[TAB]?.editorPane.openFiles).toHaveLength(0);
  });

  it("renders settled SVG inertly, switches to editable Source, saves updates, and updates the preview", async () => {
    seedStore([{ path: "assets/diagram.svg" }]);
    const initial =
      '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20"/></svg>';
    const updated =
      '<svg xmlns="http://www.w3.org/2000/svg" width="30" height="30"><circle cx="10" cy="10" r="5"/><script>window.__svgRan=true</script><image href="https://example.invalid/x.png"/></svg>';
    backendMocks.readProjectFile.mockResolvedValue({
      ok: true,
      path: "assets/diagram.svg",
      absPath: "/project/assets/diagram.svg",
      content: initial,
      mtimeMs: 1000,
      size: initial.length,
    });
    backendMocks.writeProjectFile.mockResolvedValue({ ok: true, mtimeMs: 2000, size: updated.length });

    const el = mount();
    await flush();

    expect(backendMocks.readProjectFileBytes).not.toHaveBeenCalled();
    expect(
      el.querySelector('[data-editor-viewer="svg"] img')?.getAttribute("src"),
    ).toContain("data:image/svg+xml");
    expect(el.querySelector('[data-editor-viewer="svg"] script')).toBeNull();
    expect((window as unknown as Record<string, unknown>).__svgRan).toBeUndefined();
    expect(el.querySelector("[data-editor-facts]")?.textContent).toContain("SVG");
    expect(buttonByTip(el, "Save file (Mod+S)")).toBeUndefined();
    expect(el.querySelector('button[aria-label="Enable line wrap"]')).toBeNull();
    expect(buttonWithText(el, "Preview")?.getAttribute("aria-pressed")).toBe("true");
    expect(buttonWithText(el, "Source")?.getAttribute("aria-pressed")).toBe("false");

    act(() => buttonWithText(el, "Source")!.click());
    await flush();
    expect(el.querySelector('[data-editor-viewer="svg"]')).toBeNull();
    expect(el.querySelector(".cm-editor")).not.toBeNull();
    expect(buttonWithText(el, "Source")?.getAttribute("aria-pressed")).toBe("true");
    expect(buttonByTip(el, "Save file (Mod+S)")).toBeDefined();
    expect(buttonByTip(el, "Save file (Mod+S)")?.disabled).toBe(true);
    expect(el.querySelector('button[aria-label="Enable line wrap"]')).not.toBeNull();

    const cm = EditorView.findFromDOM(el.querySelector<HTMLElement>(".cm-editor")!);
    act(() => {
      cm!.dispatch({ changes: { from: 0, to: initial.length, insert: updated } });
    });
    await flush();
    expect(el.querySelector('[aria-label="Unsaved changes"]')).not.toBeNull();
    const saveBtn = buttonByTip(el, "Save file (Mod+S)")!;
    expect(saveBtn.disabled).toBe(false);
    act(() => saveBtn.click());
    await flush();
    expect(backendMocks.writeProjectFile).toHaveBeenCalledWith(
      CWD,
      "assets/diagram.svg",
      updated,
      1000,
      null,
    );
    expect(el.querySelector('[aria-label="Unsaved changes"]')).toBeNull();

    act(() => buttonWithText(el, "Preview")!.click());
    await flush();
    const img = el.querySelector<HTMLImageElement>('[data-editor-viewer="svg"] img')!;
    expect(img).not.toBeNull();
    const decoded = decodeURIComponent((img.getAttribute("src") ?? "").slice((img.getAttribute("src") ?? "").indexOf(",") + 1));
    expect(decoded).toContain('width="30"');
    expect(decoded).toContain("<circle");
    expect(decoded).toContain("<script>");
    expect(el.querySelector('[data-editor-viewer="svg"] script')).toBeNull();
    expect((window as unknown as Record<string, unknown>).__svgRan).toBeUndefined();
    expect(buttonByTip(el, "Save file (Mod+S)")).toBeUndefined();
    expect(el.querySelector('button[aria-label="Enable line wrap"]')).toBeNull();
  });

  it("shows an inline SVG error state and preserves the Preview/Source toggle", async () => {
    seedStore([{ path: "assets/broken.svg" }]);
    backendMocks.readProjectFile.mockResolvedValue({
      ok: true,
      path: "assets/broken.svg",
      absPath: "/project/assets/broken.svg",
      content: "not an svg",
      mtimeMs: 1000,
      size: 10,
    });

    const el = mount();
    await flush();
    expect(el.textContent).toContain("SVG could not be rendered.");
    expect(el.textContent).toContain("Open Source to inspect the markup.");
    expect(buttonWithText(el, "Preview")?.getAttribute("aria-pressed")).toBe("true");
    expect(buttonWithText(el, "Source")?.getAttribute("aria-pressed")).toBe("false");
    expect(buttonByTip(el, "Save file (Mod+S)")).toBeUndefined();
    expect(el.querySelector(".cm-editor")).toBeNull();
  });

  it("renders Markdown with HTML-plan fences kept as code, supports editable Source, and updates the preview after save", async () => {
    seedStore([{ path: "docs/notes.md" }]);
    const plan =
      "<!doctype html>\n<html><body><h1>plan-body</h1></body></html>";
    const markdown = `# Notes\n\n- item\n\n\`\`\`html\n${plan}\n\`\`\`\n`;
    const changed = "# Changed\n\nBody\n";
    backendMocks.readProjectFile.mockResolvedValue({
      ok: true,
      path: "docs/notes.md",
      absPath: "/project/docs/notes.md",
      content: markdown,
      mtimeMs: 1000,
      size: markdown.length,
    });
    backendMocks.writeProjectFile.mockResolvedValue({ ok: true, mtimeMs: 2000, size: changed.length });

    const el = mount();
    await flush();
    const viewer = el.querySelector('[data-editor-viewer="markdown"]');
    expect(viewer?.textContent).toContain("Notes");
    expect(viewer?.textContent).toContain("plan-body");
    expect(el.querySelector("iframe")).toBeNull();
    expect(el.querySelector('[data-editor-viewer="markdown"] script')).toBeNull();
    expect(buttonByTip(el, "Save file (Mod+S)")).toBeUndefined();
    expect(el.querySelector('button[aria-label="Enable line wrap"]')).toBeNull();
    expect(buttonWithText(el, "Preview")?.getAttribute("aria-pressed")).toBe("true");
    expect(el.querySelector("[data-editor-facts]")?.textContent).toContain("Markdown");

    act(() => buttonWithText(el, "Source")!.click());
    await flush();
    expect(el.querySelector(".cm-editor")).not.toBeNull();
    expect(buttonByTip(el, "Save file (Mod+S)")).toBeDefined();
    expect(el.querySelector('button[aria-label="Enable line wrap"]')).not.toBeNull();

    const cm = EditorView.findFromDOM(el.querySelector<HTMLElement>(".cm-editor")!);
    act(() => {
      cm!.dispatch({ changes: { from: 0, to: markdown.length, insert: changed } });
    });
    await flush();
    act(() => buttonByTip(el, "Save file (Mod+S)")!.click());
    await flush();
    expect(backendMocks.writeProjectFile).toHaveBeenCalledWith(
      CWD,
      "docs/notes.md",
      changed,
      1000,
      null,
    );

    act(() => buttonWithText(el, "Preview")!.click());
    await flush();
    expect(el.querySelector('[data-editor-viewer="markdown"]')?.textContent).toContain("Changed");
    expect(el.querySelector("iframe")).toBeNull();
  });

  it("renders canonical local:// text and media files read-only with local breadcrumb, facts, and Copy path", async () => {
    seedStore([{ path: "local://reports/summary.md" }, { path: "local://assets/shot.png" }]);
    backendMocks.readLocalFile.mockImplementation(async (_tabId, value) => {
      if (value === "reports/summary.md") {
        return localTextResult("local://reports/summary.md", "# Local notes\n");
      }
      return {
        ok: true,
        kind: "bytes",
        path: "local://assets/shot.png",
        metadata: mediaMetadata({ size: 4096 }),
      };
    });
    const clipboardWrite = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: clipboardWrite },
    });

    const el = mount();
    await flush();

    expect(backendMocks.readLocalFile).toHaveBeenCalledWith(TAB, "reports/summary.md");
    expect(el.textContent).toContain("local://reports/");
    expect(el.textContent).toContain("summary.md");
    expect(el.textContent).toContain("Read-only");
    expect(buttonByTip(el, "Save file (Mod+S)")).toBeUndefined();
    expect(el.textContent).not.toContain("VS Code ↗");
    expect(el.querySelector('[data-editor-viewer="markdown"]')?.textContent).toContain(
      "Local notes",
    );
    expect(el.querySelector("[data-editor-facts]")?.textContent).toContain("Markdown");

    act(() => copyButton(el).click());
    await flush();
    expect(clipboardWrite).toHaveBeenCalledWith("local://reports/summary.md");

    act(() => buttonWithText(el, "Source")!.click());
    await flush();
    expect(el.querySelector("[data-editor-surface]")?.getAttribute("data-readonly")).toBe("true");
    expect(buttonByTip(el, "Save file (Mod+S)")).toBeUndefined();

    act(() => tabButton(el, "shot.png").click());
    await flush();
    expect(backendMocks.readLocalFile).toHaveBeenCalledWith(TAB, "assets/shot.png");
    expect(el.querySelector('[data-editor-viewer="image"] img')).not.toBeNull();
    expect(el.textContent).toContain("Read-only");
    expect(el.querySelector("[data-editor-facts]")?.textContent).toBe("Image · 4.0KB");
    expect(el.textContent).not.toContain("VS Code ↗");
    expect(buttonByTip(el, "Save file (Mod+S)")).toBeUndefined();
    expect(buttonWithText(el, "Preview")).toBeUndefined();

    act(() => copyButton(el).click());
    await flush();
    expect(clipboardWrite).toHaveBeenLastCalledWith("local://assets/shot.png");
    expect(useStore.getState().rpc[TAB]?.editorPane.openFiles.map((f) => f.path)).toEqual([
      "local://reports/summary.md",
      "local://assets/shot.png",
    ]);
  });

  it("lists session-touched local:// files in the empty state and opens them from the local root", async () => {
    seedStore([], {
      items: [
        {
          kind: "tool",
          id: "t-local",
          toolCallId: "t-local",
          name: "write",
          args: { path: "local://reports/out.md" },
          path: "local://reports/out.md",
          status: "done",
        },
        {
          kind: "tool",
          id: "t-proj",
          toolCallId: "t-proj",
          name: "edit",
          args: { path: "src/app.ts" },
          path: "src/app.ts",
          status: "done",
        },
      ],
    });
    backendMocks.readLocalFile.mockResolvedValue(
      localTextResult("local://reports/out.md", "# Out\n"),
    );

    const el = mount();
    expect(el.textContent).toContain("out.md");
    expect(el.textContent).toContain("local://reports/");
    const outBtn = Array.from(el.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("out.md"),
    ) as HTMLButtonElement | undefined;
    expect(outBtn).toBeDefined();
    act(() => outBtn!.click());
    await flush();
    expect(backendMocks.readLocalFile).toHaveBeenCalledWith(TAB, "reports/out.md");
    expect(useStore.getState().rpc[TAB]?.editorPane.activePath).toBe("local://reports/out.md");
    expect(el.querySelector('[data-editor-viewer="markdown"]')?.textContent).toContain("Out");
  });

  it("reports legacy and missing local files without Retry", async () => {
    seedStore([{ path: "local://legacy.md" }, { path: "local://missing.png" }]);
    backendMocks.readLocalFile.mockImplementation(async (_tabId, value) => {
      if (value === "legacy.md") return { ok: false, reason: "legacy" };
      return { ok: false, reason: "not-found" };
    });

    const el = mount();
    await flush();
    expect(el.textContent).toContain("Local session files are unavailable.");
    expect(el.textContent).toContain("This session's harness predates local:// file storage.");
    expect(buttonWithText(el, "Retry")).toBeUndefined();

    act(() => tabButton(el, "missing.png").click());
    await flush();
    expect(el.textContent).toContain("File not found in this session's local folder.");
    expect(el.textContent).toContain("It may have been removed, renamed, or never written.");
    expect(buttonWithText(el, "Retry")).toBeUndefined();
  });

  it("shows outside-project media read-only with real path breadcrumb, absolute Copy path, and hidden VS Code", async () => {
    seedStore([{ path: "/hosts/shot.png" }]);
    backendMocks.readProjectFileBytes.mockResolvedValue(
      mediaBytesResult("/hosts/shot.png", mediaMetadata({ size: 1024 }), {
        outsideProject: true,
        absPath: "/hosts/shot.png",
      }),
    );
    const clipboardWrite = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: clipboardWrite },
    });

    const el = mount();
    await flush();

    expect(el.querySelector('[data-editor-viewer="image"] img')).not.toBeNull();
    expect(el.textContent).toContain("Outside project");
    expect(el.textContent).toContain("/hosts/");
    expect(el.textContent).toContain("shot.png");
    expect(el.textContent).not.toContain("VS Code ↗");
    expect(buttonByTip(el, "Save file (Mod+S)")).toBeUndefined();
    act(() => copyButton(el).click());
    await flush();
    expect(clipboardWrite).toHaveBeenCalledWith("/hosts/shot.png");
  });

  it("renders explicit media errors for too-large, forbidden, unsupported, and retryable read failures", async () => {
    seedStore([
      { path: "assets/big.png" },
      { path: "assets/locked.png" },
      { path: "assets/odd.png" },
      { path: "assets/retry.png" },
    ]);
    let retryCalls = 0;
    backendMocks.readProjectFileBytes.mockImplementation(async (_cwd, p) => {
      switch (p) {
        case "assets/big.png":
          return {
            ok: false,
            reason: "too-large",
            size: 30 * 1024 * 1024,
            maxBytes: 24 * 1024 * 1024,
            previewKind: "image",
          };
        case "assets/locked.png":
          return { ok: false, reason: "forbidden" };
        case "assets/odd.png":
          return { ok: false, reason: "unsupported" };
        case "assets/retry.png":
          retryCalls += 1;
          if (retryCalls === 1) {
            return { ok: false, reason: "read-error", message: "EIO" };
          }
          return mediaBytesResult(p, mediaMetadata({ size: 512 }));
        default:
          throw new Error(`unexpected media path: ${p}`);
      }
    });

    const el = mount();
    await flush();

    expect(el.textContent).toContain("Too large to preview.");
    expect(el.textContent).toContain("30.0MB exceeds the 24.0MB Image preview limit.");
    expect(buttonWithText(el, "Retry")).toBeUndefined();
    expect(el.querySelector("[data-editor-facts]")).toBeNull();
    expect(createObjectURLMock).not.toHaveBeenCalled();
    expect(backendMocks.readProjectFile).not.toHaveBeenCalled();

    act(() => tabButton(el, "locked.png").click());
    await flush();
    expect(el.textContent).toContain("Protected path cannot be previewed.");
    expect(el.textContent).toContain("Files under .git and protected omp/omp-ui data folders");
    expect(buttonWithText(el, "Retry")).toBeUndefined();
    expect(buttonWithText(el, "Open settings")).toBeUndefined();

    act(() => tabButton(el, "odd.png").click());
    await flush();
    expect(el.textContent).toContain("This file cannot be previewed.");
    expect(el.textContent).toContain("Binary files have no text source");
    expect(buttonWithText(el, "Retry")).toBeUndefined();

    act(() => tabButton(el, "retry.png").click());
    await flush();
    expect(el.textContent).toContain("Could not read file.");
    expect(el.textContent).toContain("EIO");
    const retryBtn = buttonWithText(el, "Retry");
    expect(retryBtn).toBeDefined();
    act(() => retryBtn!.click());
    await flush();
    expect(backendMocks.readProjectFileBytes).toHaveBeenCalledWith(CWD, "assets/retry.png");
    expect(el.querySelector('[data-editor-viewer="image"] img')).not.toBeNull();
    expect(createObjectURLMock).toHaveBeenCalledTimes(1);
    expect(el.querySelector("[data-editor-facts]")?.textContent).toBe("Image · 512B");
  });

  it("silently reloads media on branchDiffRevision and keeps the previous preview with an error banner when reload fails", async () => {
    seedStore([{ path: "assets/shot.png" }], { branchDiffRevision: 0 });
    backendMocks.readProjectFileBytes.mockResolvedValueOnce(
      mediaBytesResult("assets/shot.png", mediaMetadata({ data: "b2xk", size: 3 })),
    );

    const el = mount();
    await flush();
    const firstUrl = createObjectURLMock.mock.results[0]!.value as string;
    expect(
      el.querySelector<HTMLImageElement>('[data-editor-viewer="image"] img')?.getAttribute("src"),
    ).toBe(firstUrl);

    backendMocks.readProjectFileBytes.mockResolvedValueOnce(
      mediaBytesResult("assets/shot.png", mediaMetadata({ data: "bmV3", size: 3 })),
    );
    act(() => {
      useStore.setState({ branchDiffRevision: { [CWD]: 1 } });
    });
    await flush(8);

    expect(backendMocks.readProjectFileBytes).toHaveBeenCalledTimes(2);
    const secondUrl = createObjectURLMock.mock.results[1]!.value as string;
    expect(
      el.querySelector<HTMLImageElement>('[data-editor-viewer="image"] img')?.getAttribute("src"),
    ).toBe(secondUrl);
    expect(revokeObjectURLMock).toHaveBeenCalledWith(firstUrl);

    backendMocks.readProjectFileBytes.mockResolvedValueOnce({
      ok: false,
      reason: "read-error",
      message: "EIO",
    });
    act(() => {
      useStore.setState({ branchDiffRevision: { [CWD]: 2 } });
    });
    await flush(8);

    expect(
      el.querySelector<HTMLImageElement>('[data-editor-viewer="image"] img')?.getAttribute("src"),
    ).toBe(secondUrl);
    expect(revokeObjectURLMock).not.toHaveBeenCalledWith(secondUrl);
    const alert = el.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("Could not read file.");
    const dismiss = buttonWithText(el, "Dismiss");
    expect(dismiss).toBeDefined();
    act(() => dismiss!.click());
    await flush();
    expect(el.querySelector('[role="alert"]')).toBeNull();
    expect(
      el.querySelector<HTMLImageElement>('[data-editor-viewer="image"] img')?.getAttribute("src"),
    ).toBe(secondUrl);
  });

  it("pauses native video while the tab is inactive or the document is hidden and reports duration facts", async () => {
    seedStore([{ path: "assets/clip.mp4" }]);
    backendMocks.readProjectFileBytes.mockResolvedValue(
      mediaBytesResult(
        "assets/clip.mp4",
        mediaMetadata({ previewKind: "video", mime: "video/mp4", size: 8192 }),
      ),
    );
    const el = mount(TAB, "split", true);
    await flush();
    const video = el.querySelector<HTMLVideoElement>('[data-editor-viewer="video"] video')!;
    expect(video).not.toBeNull();
    expect(video.controls).toBe(true);
    expect(video.autoplay).toBe(false);
    expect(video.preload).toBe("metadata");
    expect(video.getAttribute("src")).toBe(
      createObjectURLMock.mock.results[0]!.value as string,
    );

    let paused = false;
    const pause = vi.fn(() => {
      paused = true;
    });
    Object.defineProperty(video, "paused", { configurable: true, get: () => paused });
    Object.defineProperty(video, "pause", { configurable: true, value: pause });

    act(() => {
      mounted!.root.render(
        <TabPaintingContext.Provider value={false}>
          <EditorPane tabId={TAB} posture="split" />
        </TabPaintingContext.Provider>,
      );
    });
    await flush();
    expect(pause).toHaveBeenCalledTimes(1);

    paused = false;
    pause.mockClear();
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(pause).toHaveBeenCalledTimes(1);

    paused = false;
    pause.mockClear();
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    act(() => {
      mounted!.root.render(
        <TabPaintingContext.Provider value={true}>
          <EditorPane tabId={TAB} posture="split" />
        </TabPaintingContext.Provider>,
      );
    });
    await flush();

    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    act(() => {
      video.dispatchEvent(new Event("play"));
    });
    expect(pause).toHaveBeenCalledTimes(1);

    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    Object.defineProperty(video, "duration", { configurable: true, value: 125 });
    act(() => {
      video.dispatchEvent(new Event("loadedmetadata", { bubbles: true }));
    });
    await flush();
    expect(el.querySelector("[data-editor-facts]")?.textContent).toBe("Video · 2:05 · 8.0KB");
  });

  it("shows explicit codec errors for undecodable video and audio without Retry or Save", async () => {
    seedStore([{ path: "assets/broken.webm" }, { path: "assets/broken.ogg" }]);
    backendMocks.readProjectFileBytes.mockImplementation(async (_cwd, p) =>
      mediaBytesResult(
        p,
        mediaMetadata({
          previewKind: p.endsWith(".ogg") ? "audio" : "video",
          mime: p.endsWith(".ogg") ? "audio/ogg" : "video/webm",
          size: 1024,
        }),
      ),
    );

    const el = mount();
    await flush();
    const video = el.querySelector<HTMLVideoElement>('[data-editor-viewer="video"] video')!;
    expect(video).not.toBeNull();
    act(() => {
      video.dispatchEvent(new Event("error", { bubbles: true }));
    });
    await flush();
    expect(el.textContent).toContain("Cannot decode this video.");
    expect(el.textContent).toContain(
      "This Chromium build does not support this file's encoding.",
    );
    expect(el.querySelector('[data-editor-viewer="video"] video')).toBeNull();
    expect(buttonWithText(el, "Retry")).toBeUndefined();
    expect(buttonByTip(el, "Save file (Mod+S)")).toBeUndefined();
    expect(el.querySelector('button[aria-label="Reload file from disk"]')).not.toBeNull();
    expect(el.querySelector('[data-editor-viewer="video"] [role="alert"]')).not.toBeNull();

    act(() => tabButton(el, "broken.ogg").click());
    await flush();
    const audio = el.querySelector<HTMLAudioElement>('[data-editor-viewer="audio"] audio')!;
    expect(audio).not.toBeNull();
    act(() => {
      audio.dispatchEvent(new Event("error", { bubbles: true }));
    });
    await flush();
    expect(el.textContent).toContain("Cannot decode this audio.");
    expect(el.querySelector('[data-editor-viewer="audio"] audio')).toBeNull();
    expect(buttonWithText(el, "Retry")).toBeUndefined();
  });

  it("decodes an owned still frame for animated images while motion is off and revokes it on unmount", async () => {
    applyBackdropMotion(false);
    const frame = {
      displayWidth: 2,
      displayHeight: 2,
      codedWidth: 2,
      codedHeight: 2,
      close: vi.fn(),
    };
    const decoder = {
      decode: vi.fn().mockResolvedValue({ image: frame }),
      close: vi.fn(),
    };
    class FakeImageDecoder {
      static isTypeSupported = vi.fn().mockResolvedValue(true);
      decode = decoder.decode;
      close = decoder.close;
    }
    const drawImage = vi.fn();
    class FakeOffscreenCanvas {
      getContext = vi.fn(() => ({ drawImage }));
      convertToBlob = vi.fn().mockResolvedValue(new Blob(["still"], { type: "image/png" }));
    }
    vi.stubGlobal("ImageDecoder", FakeImageDecoder);
    vi.stubGlobal("OffscreenCanvas", FakeOffscreenCanvas);

    seedStore([{ path: "assets/anim.gif" }]);
    backendMocks.readProjectFileBytes.mockResolvedValue(
      mediaBytesResult(
        "assets/anim.gif",
        mediaMetadata({ mime: "image/gif", animated: true, size: 40 }),
      ),
    );

    const el = mount();
    await flush(8);

    const animatedUrl = createObjectURLMock.mock.results[0]!.value as string;
    const stillUrl = createObjectURLMock.mock.results[1]!.value as string;
    const img = el.querySelector<HTMLImageElement>('[data-editor-viewer="image"] img')!;
    expect(img.getAttribute("src")).toBe(stillUrl);
    expect(img.getAttribute("src")).not.toBe(animatedUrl);
    expect(FakeImageDecoder.isTypeSupported).toHaveBeenCalledWith("image/gif");
    expect(drawImage).toHaveBeenCalledWith(frame, 0, 0, 2, 2);
    expect(frame.close).toHaveBeenCalled();
    expect(decoder.close).toHaveBeenCalled();

    act(() => mounted!.root.unmount());
    mounted!.el.remove();
    mounted = null;
    expect(revokeObjectURLMock).toHaveBeenCalledWith(stillUrl);
    expect(revokeObjectURLMock).toHaveBeenCalledWith(animatedUrl);
  });

  it("shows the paused message for animated images while motion is off when WebCodecs decode is unavailable", async () => {
    applyBackdropMotion(false);
    vi.stubGlobal("ImageDecoder", undefined);
    vi.stubGlobal("OffscreenCanvas", undefined);

    seedStore([{ path: "assets/anim.gif" }]);
    backendMocks.readProjectFileBytes.mockResolvedValue(
      mediaBytesResult(
        "assets/anim.gif",
        mediaMetadata({ mime: "image/gif", animated: true, size: 40 }),
      ),
    );

    const el = mount();
    await flush(8);

    expect(el.textContent).toContain("Animated image paused while motion is off.");
    expect(el.querySelector('[data-editor-viewer="image"] img')).toBeNull();
    const animatedUrl = createObjectURLMock.mock.results[0]!.value as string;
    act(() => mounted!.root.unmount());
    mounted!.el.remove();
    mounted = null;
    expect(revokeObjectURLMock).toHaveBeenCalledWith(animatedUrl);
  });

  it("defaults local:// HTML files to Preview mode and project .html files to Source mode with Preview/Source toggle", async () => {
    seedStore([{ path: "local://demo.html" }, { path: "src/index.html" }]);
    backendMocks.readLocalFile.mockResolvedValue({
      ok: true,
      kind: "text",
      path: "local://demo.html",
      content: "<!doctype html><html><body><h1>Demo</h1></body></html>",
      size: 54,
      mtimeMs: 100,
    });
    backendMocks.readProjectFile.mockResolvedValue({
      ok: true,
      path: "src/index.html",
      absPath: "/repo/src/index.html",
      content: "<!doctype html><html><body><h1>Demo</h1></body></html>",
      mtimeMs: 100,
      size: 54,
      outsideProject: false,
    });

    const el = mount();
    await flush(6);
    expect(el.querySelector('[data-editor-viewer="html"]')).not.toBeNull();

    // Switch to project src/index.html -> defaults to Source mode.
    const projectTab = [...el.querySelectorAll("button")].find((b) => b.textContent?.includes("index.html"));
    expect(projectTab).toBeDefined();
    act(() => { projectTab!.click(); });
    await flush(6);
    expect(el.querySelector('[data-editor-viewer="html"]')).toBeNull();

    // Clicking Preview switches project .html to the HTML viewer.
    const previewBtn = [...el.querySelectorAll("button")].find((b) => b.textContent === "Preview");
    expect(previewBtn).toBeDefined();
    act(() => { previewBtn!.click(); });
    await flush(4);
    expect(el.querySelector('[data-editor-viewer="html"]')).not.toBeNull();
  });
});
