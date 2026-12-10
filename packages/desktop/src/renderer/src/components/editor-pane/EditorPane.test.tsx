// @vitest-environment jsdom
import { EditorView } from "@codemirror/view";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectFileReadResult, ProjectFileWriteResult } from "@omp-ui/core/types";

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
  openProject: vi.fn(),
}));

vi.mock("../../backend", () => ({
  backendFor: () => backendMocks,
  backend: backendMocks,
  displayMessage: (e: unknown) => String(e),
}));
import { useStore } from "../../store";
import { rpcTabState } from "../../test/fixtures";
import { EditorPane } from "./EditorPane";

const TAB = "tab-editor-test";
const CWD = "/project";

let mounted: { el: HTMLDivElement; root: Root } | null = null;

function mount(tabId = TAB): HTMLDivElement {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  mounted = { el, root };
  act(() => {
    root.render(<EditorPane tabId={tabId} posture="split" />);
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
  opts?: { instanceId?: string | null; branchDiffRevision?: number },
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
    items: [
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

describe("EditorPane", () => {
  beforeEach(() => {
    platform.electron = true;
    backendMocks.readProjectFile.mockReset();
    backendMocks.writeProjectFile.mockReset();
    backendMocks.openProject.mockReset();
    useStore.setState({ settingsPage: null, settingsTarget: null });
  });
  afterEach(() => {
    if (mounted) {
      const { root, el } = mounted;
      mounted = null;
      act(() => root.unmount());
      el.remove();
    }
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

  it("surfaces refusal errors cleanly for binary files", async () => {
    seedStore([{ path: "assets/logo.png" }]);
    backendMocks.readProjectFile.mockResolvedValue({
      ok: false,
      reason: "binary",
      size: 4096,
    });

    const el = mount();
    await flush();

    expect(el.textContent).toContain("Binary file cannot be edited here.");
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
});
