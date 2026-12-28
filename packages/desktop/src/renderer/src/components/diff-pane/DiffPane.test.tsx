// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const backendMocks = vi.hoisted(() => ({
  getBranchDiff: vi.fn(),
  nativeShareGetReview: vi.fn(),
  nativeShareEditReview: vi.fn(),
  getBranchFileLines: vi.fn(),
  getBranchDiffStat: vi.fn(async () => ({ added: 1, removed: 0, uncommittedFiles: 2 })),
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

import type { BackendState, BranchDiff, BranchList } from "@omp-ui/core/types";
import { reviewRange, reviewRevision, type ReviewSnapshot } from "@omp-ui/core/native-share-review";
import type { RenderItem } from "../../lib/transcript";
import { useStore } from "../../store";
import { rpcTabState } from "../../test/fixtures";
import { DiffPane } from "./DiffPane";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const TAB = "tab-diff";
const PROJECT = "/repo/app";
const gitInfo = {
  current: "feat/diff",
  repoRoot: PROJECT,
  branches: ["feat/diff", "main"],
  mergeInProgress: false,
  ahead: 0,
  behind: 0,
  upstreamRef: null,
  defaultRemote: "origin",
  defaultBranch: "main",
} as unknown as BranchList;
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
  backendMocks.nativeShareGetReview.mockReset();
  backendMocks.nativeShareEditReview.mockReset();
  useStore.getState().clearReview(TAB);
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
  it("keeps same-file Turn notes on the exact edit, preserves private shortcuts, and lists outdated replies without a file", async () => {
    const rows = [{ kind: "add" as const, lineNum: 1, text: "identical" }];
    const source = { kind: "turn" as const, toolCallId: "second", fileIndex: 0, spawnId: null };
    const { range, quote } = reviewRange(rows, source, reviewRevision(rows, "update", null), "new", 0, 0);
    const author = { kind: "guest" as const, name: "Dana", key: "012345" };
    const snapshot: ReviewSnapshot = {
      epoch: "shared", version: 1, threads: [{
        id: "theme", version: 1, resolved: false, changedBy: author, changedAtMs: 0,
        anchor: { ...range, path: "app.ts", quote, status: "current" },
        messages: [
          { id: "first", author, atMs: 0, text: "Check the second edit" },
          { id: "reply", author, atMs: 1, text: "This reply only" },
        ],
      }],
    };
    backendMocks.nativeShareGetReview.mockResolvedValue(snapshot);
    backendMocks.getBranchDiff.mockResolvedValue({ ...diffOf("unused"), diff: "", untracked: [] });
    seedStore(["first", "second"].map((toolCallId) => ({
      kind: "tool", name: "edit", status: "done", id: toolCallId, toolCallId,
      path: "app.ts", op: "update", args: {}, diff: rows,
    })));
    useStore.setState((s) => ({ state: { ...s.state!, nativeSharingEnabled: true } }));
    renderPane();
    await settle();
    const editors = document.querySelectorAll("[data-selectable]");
    expect(editors[0]?.textContent).not.toContain("Check the second edit");
    expect(editors[1]?.textContent).toContain("Check the second edit");
    act(() => document.querySelector<HTMLButtonElement>('button[aria-label="Comment on line 1"]')!.click());
    const draft = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Review draft"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(draft, "Private note");
      draft.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => {
      draft.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }));
    });
    expect(useStore.getState().rpc[TAB]!.composerQueue?.annotations?.[0]?.comment).toBe("Private note");
    expect(backendMocks.nativeShareEditReview).not.toHaveBeenCalled();
    const thread = snapshot.threads[0]!;
    backendMocks.nativeShareGetReview.mockResolvedValue({
      ...snapshot, threads: [{ ...thread, anchor: { ...thread.anchor, quote: null, status: "outdated" } }],
    });
    await act(async () => { await useStore.getState().refreshReview(TAB); });
    expect(document.querySelector("[data-review-thread]")).toBeNull();
    act(() => useStore.getState().setDiffPaneScope(TAB, "branch"));
    act(() => Array.from(document.querySelectorAll("button")).find((b) => b.textContent === "Review (1)")!.click());
    const list = document.querySelector('[aria-label="Review discussions"]')!;
    expect(list.textContent).toContain("Outdated");
    expect(list.textContent).not.toContain("identical");
    act(() => list.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[1]!.click());
    expect(useStore.getState().reviewLocalByTab[TAB]?.messageIds).toEqual(["reply"]);
    expect(useStore.getState().rpc[TAB]!.diffPane.scope).toBe("branch");
  });

  it("keeps a newer Branch draft when a posted selection is acknowledged late", async () => {
    const receipt = Promise.withResolvers<{ version: number; threadId: string; messageId: string }>();
    const snapshot = { epoch: "branch", version: 0, threads: [] };
    backendMocks.nativeShareGetReview.mockResolvedValue(snapshot);
    backendMocks.nativeShareEditReview.mockReturnValue(receipt.promise);
    backendMocks.getBranchDiff.mockResolvedValue(diffOf("test.ts"));
    seedStore([], "branch");
    useStore.setState((s) => ({ state: { ...s.state!, nativeSharingEnabled: true } }));
    renderPane();
    await settle();
    act(() => document.querySelector<HTMLButtonElement>('button[aria-label="Comment on line 1"]')!.click());
    const draft = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Review draft"]')!;
    const type = (value: string) => act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(draft, value);
      draft.dispatchEvent(new Event("input", { bubbles: true }));
    });
    type("Keep this line");
    expect(backendMocks.nativeShareEditReview).not.toHaveBeenCalled();
    act(() => Array.from(document.querySelectorAll("button")).find((b) => b.textContent === "Post to review")!.click());
    expect(backendMocks.nativeShareEditReview.mock.calls[0]?.[1]).toMatchObject({
      kind: "post", text: "Keep this line",
      range: { source: { kind: "branch", path: "test.ts" }, side: "new", startLine: 1, endLine: 1 },
    });
    type("Actually, change it");
    backendMocks.nativeShareGetReview.mockResolvedValue({ ...snapshot, version: 1 });
    await act(async () => receipt.resolve({ version: 1, threadId: "t", messageId: "m" }));
    expect(document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Review draft"]')?.value).toBe("Actually, change it");
    expect(useStore.getState().rpc[TAB]?.composerQueue?.annotations ?? []).toEqual([]);
  });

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
    useStore.setState({ branches: { [PROJECT]: gitInfo } });

    await act(async () => {
      renderPane();
      await Promise.resolve();
    });

    expect(document.body.textContent).toContain("feat/diff");
    expect(document.body.textContent).toContain("since main");
    expect(document.body.textContent).toContain("git-file.ts");
    expect(document.body.textContent).toContain("newLine");
  });

  const diffOf = (path: string): BranchDiff => ({
    branch: "feat/diff",
    repoRoot: PROJECT,
    diff: "",
    untracked: [{ path, text: "one\n", binary: false }],
    mergeBase: "abc1234",
    baseRef: "main",
  });
  const settle = (): Promise<void> => act(async () => {});
  const bump = (revision: Record<string, number>): Promise<void> =>
    act(async () => useStore.setState({ branchDiffRevision: revision }));

  it("re-reads the branch diff only when its own checkout's revision changes", async () => {
    useStore.setState({ branchDiffRevision: {} });
    backendMocks.getBranchDiff.mockResolvedValueOnce(diffOf("first.txt")).mockResolvedValueOnce(diffOf("second.txt"));
    seedStore([], "branch");
    renderPane();
    await settle();
    expect(document.body.textContent).toContain("first.txt");
    await bump({ "/repo/other": 1 });
    expect(backendMocks.getBranchDiff).toHaveBeenCalledTimes(1);
    await bump({ "/repo/other": 1, [PROJECT]: 1 });
    expect(backendMocks.getBranchDiff).toHaveBeenCalledTimes(2);
    expect(document.body.textContent).toContain("second.txt");
    expect(document.body.textContent).not.toContain("first.txt");
  });

  it("keeps a newer branch diff when an older request resolves last", async () => {
    const older = Promise.withResolvers<BranchDiff>();
    const newer = Promise.withResolvers<BranchDiff>();
    useStore.setState({ branchDiffRevision: {} });
    backendMocks.getBranchDiff.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
    seedStore([], "branch");
    renderPane();
    await settle();
    await bump({ [PROJECT]: 1 });
    await act(async () => newer.resolve(diffOf("newer.txt")));
    await act(async () => older.resolve(diffOf("older.txt")));
    expect(document.body.textContent).toContain("newer.txt");
    expect(document.body.textContent).not.toContain("older.txt");
  });

  it("reads a worktree session's own checkout against its recorded base (issue #261)", async () => {
    backendMocks.getBranchDiff.mockResolvedValue(diffOf("change.txt"));
    seedStore([], "branch");
    useStore.setState((s) => {
      const group = s.state!.projects[0]!;
      const worktree = { path: "/worktrees/feature", branch: "feat/diff", base: "main" };
      return {
        state: { ...s.state!, projects: [{ ...group, sessions: [{ ...group.sessions[0]!, worktree }] }] } as BackendState,
      };
    });
    renderPane();
    await settle();
    expect(backendMocks.getBranchDiff).toHaveBeenCalledWith("/worktrees/feature", "main");
  });

  it("keeps the branch and Commit row in both scopes", async () => {
    backendMocks.getBranchDiff.mockResolvedValue(diffOf("change.txt"));
    for (const scope of ["turn", "branch"] as const) {
      seedStore([], scope);
      useStore.setState({ branches: { [PROJECT]: gitInfo } });
      renderPane();
      await settle();
      const row = document.querySelector<HTMLElement>("[data-diff-checkout]")!;
      expect(row.textContent).toContain("feat/diff");
      expect(row.textContent).toContain("Commit all");
      expect(row.textContent).toContain("2 files");
      act(() => root!.unmount());
      document.body.replaceChildren();
    }
    root = null;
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
