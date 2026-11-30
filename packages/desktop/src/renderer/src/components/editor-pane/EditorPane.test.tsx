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
) {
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
  useStore.setState({
    state: {
      projects: [
        {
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
        },
      ],
      chats: [],
      remoteInstances: [],
    } as never,
    rpc: { [TAB]: base },
  });
}

describe("EditorPane", () => {
  beforeEach(() => {
    backendMocks.readProjectFile.mockReset();
    backendMocks.writeProjectFile.mockReset();
    backendMocks.openProject.mockReset();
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
    );
    expect(el.querySelector('[aria-label="Unsaved changes"]')).toBeNull();
  });
});
