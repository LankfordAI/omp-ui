// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const backendMocks = vi.hoisted(() => ({
  getBranchDiff: vi.fn(),
  getBranchFileLines: vi.fn(),
  browserPaneSetOpen: vi.fn(),
  devicePaneSetOpen: vi.fn(),
}));

vi.mock("../../backend", () => ({
  backend: new Proxy(backendMocks, {
    get: (target, prop: string) => (target as Record<string, unknown>)[prop] ?? vi.fn(async () => undefined),
  }),
  backendFor: () =>
    new Proxy(backendMocks, {
      get: (target, prop: string) => (target as Record<string, unknown>)[prop] ?? vi.fn(async () => undefined),
    }),
}));

vi.mock(import("../../lib/highlight"), async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, useHighlightTokens: () => null };
});

import type { BackendState } from "@omp-ui/core/types";
import type { RenderItem } from "../../lib/transcript";
import { useStore } from "../../store";
import { rpcTabState } from "../../test/fixtures";
import { DiffPane } from "./DiffPane";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const TAB = "tab-diff";
const PROJECT = "/repo/app";
let root: Root | null = null;

function seedStore(items: RenderItem[], scope: "turn" | "branch" = "turn"): void {
  const tab = rpcTabState({ items });
  tab.diffPane = { ...tab.diffPane, open: true, scope };
  useStore.setState({
    rpc: { [TAB]: tab },
    diffViewLayout: "unified",
    diffViewWrap: false,
    state: {
      projects: [
        {
          cwd: PROJECT,
          name: "app",
          sessions: [
            {
              tabId: TAB,
              sessionId: "s1",
              projectCwd: PROJECT,
              mode: "rpc-ui",
              live: "live",
              title: "Test",
              launchedAt: 1,
              settledAtMs: null,
              snoozed: false,
              snoozedUntilMs: null,
              reminderAtMs: null,
              pinnedAtMs: null,
              worktree: null,
            },
          ],
        },
      ],
      chats: [],
      remoteInstances: [],
    } as unknown as BackendState,
  });
}

afterEach(() => {
  if (root !== null) {
    act(() => root!.unmount());
    root = null;
  }
  document.body.replaceChildren();
  backendMocks.getBranchDiff.mockReset();
  backendMocks.getBranchFileLines.mockReset();
  useStore.setState({ rpc: {}, state: null });
});

function renderPane(): void {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root!.render(<DiffPane tabId={TAB} posture="split" />);
  });
}

describe("DiffPane", () => {
  it("lists turn-edited files in the sidebar, filters them, marks viewed, and queues inline comments to the composer", async () => {
    backendMocks.getBranchDiff.mockResolvedValue({
      branch: "main",
      repoRoot: PROJECT,
      diff: "",
      untracked: [],
      mergeBase: null,
      baseRef: null,
    });
    seedStore([
      { kind: "user", id: "u1", text: "edit two files" },
      {
        kind: "tool",
        id: "t1",
        toolCallId: "c1",
        name: "edit",
        args: {},
        status: "done",
        path: `${PROJECT}/src/alpha.ts`,
        op: "update",
        diff: [
          { kind: "del", lineNum: 5, text: "const a = 1;" },
          { kind: "add", lineNum: 5, text: "const a = 2;" },
        ],
      },
      {
        kind: "tool",
        id: "t2",
        toolCallId: "c2",
        name: "write",
        args: {},
        status: "done",
        path: `${PROJECT}/src/beta.ts`,
        op: "create",
        diff: [{ kind: "add", lineNum: 1, text: "export const b = 1;" }],
      },
      { kind: "assistant", id: "a1", text: "done", thinking: "", narration: "", streaming: false },
    ]);

    renderPane();

    // Sidebar lists both files.
    const sidebar = document.body.querySelector('aside[aria-label="Changed files"]');
    expect(sidebar).not.toBeNull();
    expect(sidebar!.textContent).toContain("alpha.ts");
    expect(sidebar!.textContent).toContain("beta.ts");

    // Mark alpha.ts viewed.
    const viewedBtn = sidebar!.querySelector<HTMLButtonElement>('button[aria-label="Mark alpha.ts as viewed"]');
    expect(viewedBtn).not.toBeNull();
    act(() => viewedBtn!.click());
    expect(useStore.getState().rpc[TAB]!.diffPane.viewedPaths).toEqual([`${PROJECT}/src/alpha.ts`]);
    expect(document.body.textContent).toContain("1/2 viewed");

    // Filter to beta.ts.
    const filterInput = sidebar!.querySelector<HTMLInputElement>('input[aria-label="Filter changed files"]');
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(filterInput, "beta");
      filterInput!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(sidebar!.textContent).not.toContain("alpha.ts");
    expect(sidebar!.textContent).toContain("beta.ts");

    // Add an inline review comment on beta.ts line 1 and verify composerQueue receives it.
    const commentTrigger = document.body.querySelector<HTMLButtonElement>('button[aria-label="Comment on line 1"]');
    expect(commentTrigger).not.toBeNull();
    act(() => commentTrigger!.click());
    const textarea = document.body.querySelector<HTMLTextAreaElement>("textarea");
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      setter?.call(textarea, "Add a docstring here");
      textarea!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const addBtn = Array.from(document.body.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Add to composer"),
    );
    act(() => addBtn!.click());

    const queued = useStore.getState().rpc[TAB]!.composerQueue?.annotations ?? [];
    expect(queued).toHaveLength(1);
    expect(queued[0]!.quote).toContain("beta.ts:1");
    expect(queued[0]!.comment).toBe("Add a docstring here");
  });

  it("switches to Branch scope and renders git working-tree diffs", async () => {
    backendMocks.getBranchDiff.mockResolvedValue({
      branch: "feat/diff",
      repoRoot: PROJECT,
      diff:
        "diff --git a/src/git-file.ts b/src/git-file.ts\n" +
        "--- a/src/git-file.ts\n" +
        "+++ b/src/git-file.ts\n" +
        "@@ -1,2 +1,2 @@\n" +
        "-oldLine\n" +
        "+newLine\n" +
        " ctx\n",
      untracked: [],
      mergeBase: "abc1234",
      baseRef: "main",
    });
    seedStore([], "branch");

    await act(async () => {
      renderPane();
      await Promise.resolve();
    });

    expect(document.body.textContent).toContain("feat/diff");
    expect(document.body.textContent).toContain("since main");
    expect(document.body.textContent).toContain("git-file.ts");
    expect(document.body.textContent).toContain("newLine");
  });

  it("closes BrowserPane when opening DiffPane in the shared split slot", () => {
    seedStore([], "turn");
    useStore.setState((s) => ({
      rpc: {
        ...s.rpc,
        [TAB]: {
          ...s.rpc[TAB]!,
          browserPane: { ...s.rpc[TAB]!.browserPane, open: true },
          diffPane: { ...s.rpc[TAB]!.diffPane, open: false },
        },
      },
    }));

    useStore.getState().openDiffPane(TAB, { scope: "branch" });
    expect(useStore.getState().rpc[TAB]!.diffPane.open).toBe(true);
    expect(useStore.getState().rpc[TAB]!.browserPane.open).toBe(false);
  });
});
