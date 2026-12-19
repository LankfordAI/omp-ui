// @vitest-environment jsdom
import { act, memo } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { projectKey } from "../lib/project-key";
import type { RenderItem } from "../lib/transcript";
import { rpcTabState } from "../test/fixtures";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const checkProjectFilesMock = vi.fn<(cwd: string, paths: string[]) => Promise<string[]>>();
const checkLocalFilesMock = vi.fn<(tabId: string, values: string[]) => Promise<string[]>>();
interface BackendMock {
  checkProjectFiles?: typeof checkProjectFilesMock;
  checkLocalFiles?: typeof checkLocalFilesMock;
}
const backendForMock = vi.fn<(instanceId: string | null) => BackendMock>(
  () => ({ checkProjectFiles: checkProjectFilesMock, checkLocalFiles: checkLocalFilesMock }),
);

vi.mock("../backend", () => ({
  backendFor: (instanceId: string | null) => backendForMock(instanceId),
}));
import { useMarkdownFileLink } from "./MarkdownFileLinkContext";

import { useStore } from "../store";
import { Markdown } from "./Markdown";
import { MarkdownFileLinkProvider } from "./MarkdownFileLinkProvider";

const TAB = "tab-file-links";
const CWD = "/repo";

let mounted: { el: HTMLDivElement; root: Root } | null = null;

function seedStore(opts?: {
  cwd?: string;
  instanceId?: string | null;
  branchDiffRevision?: number;
  items?: RenderItem[];
}) {
  const cwd = opts?.cwd ?? CWD;
  const instanceId = opts?.instanceId ?? null;
  const session = {
    tabId: TAB,
    sessionId: "sess-1",
    lineageDir: "lin-1",
    projectCwd: cwd,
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
  };
  const project = { path: cwd, name: "repo", sessions: [session] };
  const state =
    instanceId === null
      ? { projects: [project], chats: [], remoteInstances: [] }
      : {
          projects: [],
          chats: [],
          remoteInstances: [{ id: instanceId, projects: [project], chats: [] }],
        };
  const key = projectKey(instanceId, cwd);
  useStore.setState({
    state: state as never,
    rpc: { [TAB]: rpcTabState({ items: opts?.items ?? [] }) },
    branchDiffRevision:
      opts?.branchDiffRevision !== undefined ? { [key]: opts.branchDiffRevision } : {},
  });
}

function renderTree(node: React.ReactNode): HTMLDivElement {
  if (!mounted) {
    const el = document.createElement("div");
    document.body.appendChild(el);
    mounted = { el, root: createRoot(el) };
  }
  act(() => {
    mounted!.root.render(node);
  });
  return mounted.el;
}

async function flushMicrotasks(turns = 4): Promise<void> {
  for (let i = 0; i < turns; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  checkProjectFilesMock.mockReset();
  checkLocalFilesMock.mockReset();
  backendForMock.mockClear();
  seedStore();
});

afterEach(() => {
  if (mounted) {
    const { el, root } = mounted;
    mounted = null;
    act(() => root.unmount());
    el.remove();
  }
  vi.useRealTimers();
});

describe("MarkdownFileLinkProvider (#1538)", () => {
  it("coalesces candidate probes across multiple Markdown trees within 32ms and upgrades only existing files", async () => {
    checkProjectFilesMock.mockResolvedValue(["src/a.ts", "assets/icon@2x.png"]);

    const el = renderTree(
      <MarkdownFileLinkProvider tabId={TAB}>
        <Markdown text="First `src/a.ts:12` and `AWSReservedSSO_TechOPS_769b38b516a4f502/alankford@insiderealestate.com`." />
        <Markdown text="Second `assets/icon@2x.png`, `src/a.ts:99`, and `bucket/prefix/policy.json`." />
      </MarkdownFileLinkProvider>,
    );

    // Fails closed before the 32ms batch fires.
    expect(checkProjectFilesMock).not.toHaveBeenCalled();
    expect(el.querySelectorAll("a[data-file-link]")).toHaveLength(0);

    await act(async () => {
      vi.advanceTimersByTime(32);
    });
    await flushMicrotasks();

    expect(checkProjectFilesMock).toHaveBeenCalledTimes(1);
    expect(checkProjectFilesMock).toHaveBeenCalledWith(CWD, [
      "src/a.ts",
      "AWSReservedSSO_TechOPS_769b38b516a4f502/alankford@insiderealestate.com",
      "assets/icon@2x.png",
      "bucket/prefix/policy.json",
    ]);

    const linkTexts = Array.from(el.querySelectorAll("a[data-file-link]")).map((a) => a.textContent);
    expect(linkTexts).toEqual(["src/a.ts:12", "assets/icon@2x.png", "src/a.ts:99"]);

    const codeTexts = Array.from(el.querySelectorAll("code")).map((c) => c.textContent);
    expect(codeTexts).toEqual([
      "AWSReservedSSO_TechOPS_769b38b516a4f502/alankford@insiderealestate.com",
      "bucket/prefix/policy.json",
    ]);
  });

  it("serves cached true and false results without issuing duplicate IPC calls", async () => {
    checkProjectFilesMock.mockResolvedValueOnce(["src/a.ts"]);

    renderTree(
      <MarkdownFileLinkProvider tabId={TAB}>
        <Markdown text="Check `src/a.ts` and `src/missing.ts`." />
      </MarkdownFileLinkProvider>,
    );

    await act(async () => {
      vi.advanceTimersByTime(32);
    });
    await flushMicrotasks();
    expect(checkProjectFilesMock).toHaveBeenCalledTimes(1);

    // Re-rendering with only already-cached candidates triggers zero IPC calls.
    renderTree(
      <MarkdownFileLinkProvider tabId={TAB}>
        <Markdown text="Check `src/a.ts` and `src/missing.ts`." />
        <Markdown text="Again `src/a.ts:5` and `src/missing.ts`." />
      </MarkdownFileLinkProvider>,
    );
    await act(async () => {
      vi.advanceTimersByTime(50);
    });
    await flushMicrotasks();
    expect(checkProjectFilesMock).toHaveBeenCalledTimes(1);

    // Adding one unseen candidate probes only the unseen path.
    checkProjectFilesMock.mockResolvedValueOnce(["src/new.ts"]);
    const el = renderTree(
      <MarkdownFileLinkProvider tabId={TAB}>
        <Markdown text="Check `src/a.ts` and `src/missing.ts`." />
        <Markdown text="Now `src/new.ts` too." />
      </MarkdownFileLinkProvider>,
    );
    await act(async () => {
      vi.advanceTimersByTime(32);
    });
    await flushMicrotasks();

    expect(checkProjectFilesMock).toHaveBeenCalledTimes(2);
    expect(checkProjectFilesMock).toHaveBeenLastCalledWith(CWD, ["src/new.ts"]);
    expect(Array.from(el.querySelectorAll("a[data-file-link]")).map((a) => a.textContent)).toEqual([
      "src/a.ts",
      "src/new.ts",
    ]);
  });

  it("re-probes known candidates on branchDiffRevision without flickering existing links", async () => {
    checkProjectFilesMock.mockResolvedValueOnce(["src/kept.ts", "src/deleted.ts"]);

    const el = renderTree(
      <MarkdownFileLinkProvider tabId={TAB}>
        <Markdown text="Files: `src/kept.ts`, `src/deleted.ts`, `src/created.ts`." />
      </MarkdownFileLinkProvider>,
    );

    await act(async () => {
      vi.advanceTimersByTime(32);
    });
    await flushMicrotasks();
    expect(Array.from(el.querySelectorAll("a[data-file-link]")).map((a) => a.textContent)).toEqual([
      "src/kept.ts",
      "src/deleted.ts",
    ]);

    const reprobe = Promise.withResolvers<string[]>();
    checkProjectFilesMock.mockReturnValueOnce(reprobe.promise);

    const key = projectKey(null, CWD);
    act(() => {
      useStore.setState({ branchDiffRevision: { [key]: 1 } });
    });

    // Existing links remain clickable while the refresh is pending / in flight (no flicker).
    expect(Array.from(el.querySelectorAll("a[data-file-link]")).map((a) => a.textContent)).toEqual([
      "src/kept.ts",
      "src/deleted.ts",
    ]);

    await act(async () => {
      vi.advanceTimersByTime(32);
    });
    expect(checkProjectFilesMock).toHaveBeenCalledTimes(2);
    expect(checkProjectFilesMock).toHaveBeenLastCalledWith(CWD, [
      "src/kept.ts",
      "src/deleted.ts",
      "src/created.ts",
    ]);
    expect(Array.from(el.querySelectorAll("a[data-file-link]")).map((a) => a.textContent)).toEqual([
      "src/kept.ts",
      "src/deleted.ts",
    ]);

    reprobe.resolve(["src/kept.ts", "src/created.ts"]);
    await flushMicrotasks();

    expect(Array.from(el.querySelectorAll("a[data-file-link]")).map((a) => a.textContent)).toEqual([
      "src/kept.ts",
      "src/created.ts",
    ]);
    expect(Array.from(el.querySelectorAll("code")).map((c) => c.textContent)).toEqual([
      "src/deleted.ts",
    ]);
  });

  it("fails closed without retry storms when checkProjectFiles rejects, while session files still link", async () => {
    seedStore({
      instanceId: "remote-1",
      items: [
        {
          kind: "tool",
          id: "t1",
          toolCallId: "t1",
          name: "read",
          args: { path: "src/session.ts" },
          path: "src/session.ts",
          status: "done",
        },
      ],
    });
    checkProjectFilesMock.mockRejectedValue(new Error("unknown channel project-files:exists"));

    const el = renderTree(
      <MarkdownFileLinkProvider tabId={TAB}>
        <Markdown text="Touched `src/session.ts` and unindexed `src/unverified.ts`." />
      </MarkdownFileLinkProvider>,
    );

    // Session-touched file links synchronously before any IPC.
    expect(Array.from(el.querySelectorAll("a[data-file-link]")).map((a) => a.textContent)).toEqual([
      "src/session.ts",
    ]);

    await act(async () => {
      vi.advanceTimersByTime(32);
    });
    await flushMicrotasks();

    expect(backendForMock).toHaveBeenCalledWith("remote-1");
    expect(checkProjectFilesMock).toHaveBeenCalledTimes(1);
    expect(Array.from(el.querySelectorAll("code")).map((c) => c.textContent)).toEqual([
      "src/unverified.ts",
    ]);

    // A second Markdown referencing the same candidate must not trigger a retry storm.
    renderTree(
      <MarkdownFileLinkProvider tabId={TAB}>
        <Markdown text="Touched `src/session.ts` and unindexed `src/unverified.ts`." />
        <Markdown text="Repeated `src/unverified.ts`." />
      </MarkdownFileLinkProvider>,
    );
    await act(async () => {
      vi.advanceTimersByTime(64);
    });
    await flushMicrotasks();
    expect(checkProjectFilesMock).toHaveBeenCalledTimes(1);
  });

  it("removes stale verified links when a revision re-probe rejects", async () => {
    checkProjectFilesMock.mockResolvedValueOnce(["src/a.ts"]);

    const el = renderTree(
      <MarkdownFileLinkProvider tabId={TAB}>
        <Markdown text="Check `src/a.ts`." />
      </MarkdownFileLinkProvider>,
    );

    await act(async () => {
      vi.advanceTimersByTime(32);
    });
    await flushMicrotasks();
    expect(Array.from(el.querySelectorAll("a[data-file-link]")).map((a) => a.textContent)).toEqual([
      "src/a.ts",
    ]);

    checkProjectFilesMock.mockRejectedValueOnce(new Error("host disconnected"));
    const key = projectKey(null, CWD);
    act(() => {
      useStore.setState({ branchDiffRevision: { [key]: 1 } });
    });
    await act(async () => {
      vi.advanceTimersByTime(32);
    });
    await flushMicrotasks();

    expect(el.querySelectorAll("a[data-file-link]")).toHaveLength(0);
    expect(Array.from(el.querySelectorAll("code")).map((c) => c.textContent)).toEqual(["src/a.ts"]);
  });

  it("keeps context and sessionFiles referentially stable across non-tool streaming deltas", async () => {
    seedStore({
      items: [
        {
          kind: "tool",
          id: "t1",
          toolCallId: "t1",
          name: "read",
          args: { path: "src/session.ts" },
          path: "src/session.ts",
          status: "done",
        },
      ],
    });

    let contextRenders = 0;
    const seenSessionFiles: unknown[] = [];
    const MemoConsumer = memo(function MemoConsumer() {
      const ctx = useMarkdownFileLink();
      contextRenders += 1;
      seenSessionFiles.push(ctx?.sessionFiles);
      return <Markdown text="Static `src/session.ts`" />;
    });

    renderTree(
      <MarkdownFileLinkProvider tabId={TAB}>
        <MemoConsumer />
      </MarkdownFileLinkProvider>,
    );
    expect(contextRenders).toBe(1);

    // Streaming text update creates a new items array without changing tool files.
    act(() => {
      useStore.setState({
        rpc: {
          [TAB]: rpcTabState({
            items: [
              {
                kind: "tool",
                id: "t1",
                toolCallId: "t1",
                name: "read",
                args: { path: "src/session.ts" },
                path: "src/session.ts",
                status: "done",
              },
              {
                kind: "assistant",
                id: "a1",
                text: "streaming delta...",
              } as RenderItem,
            ],
          }),
        },
      });
    });

    expect(contextRenders).toBe(1);
    expect(seenSessionFiles).toHaveLength(1);
  });

  it("re-probes candidate paths when editorAllowOutsideProject toggles on and off (#1693)", async () => {
    checkProjectFilesMock.mockResolvedValueOnce([]);

    const el = renderTree(
      <MarkdownFileLinkProvider tabId={TAB}>
        <Markdown text="Check `~/.config/foo.toml` and `/other-repo/src/a.ts`." />
      </MarkdownFileLinkProvider>,
    );

    await act(async () => {
      vi.advanceTimersByTime(32);
    });
    await flushMicrotasks();
    expect(checkProjectFilesMock).toHaveBeenCalledTimes(1);
    expect(el.querySelectorAll("a[data-file-link]")).toHaveLength(0);

    // Turn setting ON → re-probes known candidates and upgrades existing outside files.
    checkProjectFilesMock.mockResolvedValueOnce(["~/.config/foo.toml", "/other-repo/src/a.ts"]);
    act(() => {
      const prev = useStore.getState().state as unknown as Record<string, unknown>;
      useStore.setState({ state: { ...prev, editorAllowOutsideProject: true } as never });
    });
    await act(async () => {
      vi.advanceTimersByTime(32);
    });
    await flushMicrotasks();
    expect(checkProjectFilesMock).toHaveBeenCalledTimes(2);
    expect(Array.from(el.querySelectorAll("a[data-file-link]")).map((a) => a.textContent)).toEqual([
      "~/.config/foo.toml",
      "/other-repo/src/a.ts",
    ]);

    // Turn setting OFF → re-probes and demotes outside links back to plain code.
    checkProjectFilesMock.mockResolvedValueOnce([]);
    act(() => {
      const prev = useStore.getState().state as unknown as Record<string, unknown>;
      useStore.setState({ state: { ...prev, editorAllowOutsideProject: false } as never });
    });
    await act(async () => {
      vi.advanceTimersByTime(32);
    });
    await flushMicrotasks();
    expect(checkProjectFilesMock).toHaveBeenCalledTimes(3);
    expect(el.querySelectorAll("a[data-file-link]")).toHaveLength(0);
  });

  it("checks local candidates via checkLocalFiles and keeps project/local keys distinct", async () => {
    checkProjectFilesMock.mockResolvedValue(["assets/hero.png"]);
    checkLocalFilesMock.mockResolvedValue(["assets/hero.png"]);

    const el = renderTree(
      <MarkdownFileLinkProvider tabId={TAB}>
        <Markdown text="Files `assets/hero.png` and `local://assets/hero.png`." />
      </MarkdownFileLinkProvider>,
    );

    await act(async () => {
      vi.advanceTimersByTime(32);
    });
    await flushMicrotasks();

    expect(checkProjectFilesMock).toHaveBeenCalledTimes(1);
    expect(checkProjectFilesMock).toHaveBeenCalledWith(CWD, ["assets/hero.png"]);
    expect(checkLocalFilesMock).toHaveBeenCalledTimes(1);
    expect(checkLocalFilesMock).toHaveBeenCalledWith(TAB, ["assets/hero.png"]);
    expect(Array.from(el.querySelectorAll("a[data-file-link]")).map((a) => a.textContent)).toEqual([
      "assets/hero.png",
      "local://assets/hero.png",
    ]);
  });

  it("fails closed without hiding project links when checkLocalFiles is rejected or absent", async () => {
    checkProjectFilesMock.mockResolvedValue(["src/project.png"]);
    checkLocalFilesMock.mockRejectedValue(new Error("unknown channel session:checkLocalFiles"));

    const el = renderTree(
      <MarkdownFileLinkProvider tabId={TAB}>
        <Markdown text="Files `src/project.png` and `local://assets/hero.png`." />
      </MarkdownFileLinkProvider>,
    );

    await act(async () => {
      vi.advanceTimersByTime(32);
    });
    await flushMicrotasks();
    expect(checkLocalFilesMock).toHaveBeenCalledTimes(1);
    expect(Array.from(el.querySelectorAll("a[data-file-link]")).map((a) => a.textContent)).toEqual([
      "src/project.png",
    ]);
    expect(Array.from(el.querySelectorAll("code")).map((c) => c.textContent)).toEqual([
      "local://assets/hero.png",
    ]);

    // A repeated reference after rejection stays cached false (no retry storm).
    renderTree(
      <MarkdownFileLinkProvider tabId={TAB}>
        <Markdown text="Again `local://assets/hero.png`." />
      </MarkdownFileLinkProvider>,
    );
    await act(async () => {
      vi.advanceTimersByTime(64);
    });
    await flushMicrotasks();
    expect(checkLocalFilesMock).toHaveBeenCalledTimes(1);
    expect(el.querySelectorAll("a[data-file-link]")).toHaveLength(0);

    // Absent method also fails closed while project candidates still resolve.
    checkProjectFilesMock.mockReset();
    checkLocalFilesMock.mockReset();
    backendForMock.mockReturnValueOnce({ checkProjectFiles: checkProjectFilesMock });
    checkProjectFilesMock.mockResolvedValue(["src/project.png"]);
    renderTree(
      <MarkdownFileLinkProvider tabId={TAB}>
        <Markdown text="Files `src/project.png` and `local://hero.png`." />
      </MarkdownFileLinkProvider>,
    );
    await act(async () => {
      vi.advanceTimersByTime(32);
    });
    await flushMicrotasks();
    expect(checkLocalFilesMock).not.toHaveBeenCalled();
    expect(Array.from(el.querySelectorAll("a[data-file-link]")).map((a) => a.textContent)).toEqual([
      "src/project.png",
    ]);
  });

  it("fails closed without hiding local links when checkProjectFiles is absent", async () => {
    backendForMock.mockReturnValueOnce({ checkLocalFiles: checkLocalFilesMock });
    checkLocalFilesMock.mockResolvedValue(["hero.png"]);

    const el = renderTree(
      <MarkdownFileLinkProvider tabId={TAB}>
        <Markdown text="Files `src/project.png` and `local://hero.png`." />
      </MarkdownFileLinkProvider>,
    );

    await act(async () => {
      vi.advanceTimersByTime(32);
    });
    await flushMicrotasks();
    expect(checkProjectFilesMock).not.toHaveBeenCalled();
    expect(checkLocalFilesMock).toHaveBeenCalledWith(TAB, ["hero.png"]);
    expect(Array.from(el.querySelectorAll("a[data-file-link]")).map((a) => a.textContent)).toEqual([
      "local://hero.png",
    ]);
  });

  it("re-probes known local candidates on item growth and branchDiffRevision", async () => {
    checkLocalFilesMock.mockResolvedValueOnce([]);

    const el = renderTree(
      <MarkdownFileLinkProvider tabId={TAB}>
        <Markdown text="File `local://hero.png`." />
      </MarkdownFileLinkProvider>,
    );

    await act(async () => {
      vi.advanceTimersByTime(32);
    });
    await flushMicrotasks();
    expect(checkLocalFilesMock).toHaveBeenCalledTimes(1);
    expect(el.querySelectorAll("a[data-file-link]")).toHaveLength(0);

    checkLocalFilesMock.mockResolvedValueOnce(["hero.png"]);
    act(() => {
      useStore.setState({
        rpc: {
          [TAB]: rpcTabState({
            items: [{ kind: "assistant", id: "a1", text: "settled" }] as RenderItem[],
          }),
        },
      });
    });
    await act(async () => {
      vi.advanceTimersByTime(32);
    });
    await flushMicrotasks();
    expect(checkLocalFilesMock).toHaveBeenCalledTimes(2);
    expect(checkLocalFilesMock).toHaveBeenLastCalledWith(TAB, ["hero.png"]);
    expect(Array.from(el.querySelectorAll("a[data-file-link]")).map((a) => a.textContent)).toEqual([
      "local://hero.png",
    ]);

    checkLocalFilesMock.mockResolvedValueOnce([]);
    const key = projectKey(null, CWD);
    act(() => {
      useStore.setState({ branchDiffRevision: { [key]: 1 } });
    });
    await act(async () => {
      vi.advanceTimersByTime(32);
    });
    await flushMicrotasks();
    expect(checkLocalFilesMock).toHaveBeenCalledTimes(3);
    expect(el.querySelectorAll("a[data-file-link]")).toHaveLength(0);
  });

  it("does not re-probe project candidates on streaming or settled items, while settled items re-probe local and branchDiffRevision re-probes both", async () => {
    checkProjectFilesMock.mockResolvedValue(["src/app.ts"]);
    checkLocalFilesMock.mockResolvedValueOnce([]);

    const el = renderTree(
      <MarkdownFileLinkProvider tabId={TAB}>
        <Markdown text="Check `src/app.ts` and `local://plan.md`." />
      </MarkdownFileLinkProvider>,
    );

    await act(async () => {
      vi.advanceTimersByTime(32);
    });
    await flushMicrotasks();
    expect(checkProjectFilesMock).toHaveBeenCalledTimes(1);
    expect(checkLocalFilesMock).toHaveBeenCalledTimes(1);

    // Appending a streaming assistant item must not re-probe either project or local candidates.
    act(() => {
      useStore.setState({
        rpc: {
          [TAB]: rpcTabState({
            items: [
              { kind: "assistant", id: "a-stream", text: "still typing", streaming: true },
            ] as RenderItem[],
          }),
        },
      });
    });
    await act(async () => {
      vi.advanceTimersByTime(64);
    });
    await flushMicrotasks();
    expect(checkProjectFilesMock).toHaveBeenCalledTimes(1);
    expect(checkLocalFilesMock).toHaveBeenCalledTimes(1);

    // Settling the assistant item re-probes local:// candidates only; project stays cached.
    checkLocalFilesMock.mockResolvedValueOnce(["plan.md"]);
    act(() => {
      useStore.setState({
        rpc: {
          [TAB]: rpcTabState({
            items: [
              { kind: "assistant", id: "a-stream", text: "done", streaming: false },
            ] as RenderItem[],
          }),
        },
      });
    });
    await act(async () => {
      vi.advanceTimersByTime(32);
    });
    await flushMicrotasks();
    expect(checkProjectFilesMock).toHaveBeenCalledTimes(1);
    expect(checkLocalFilesMock).toHaveBeenCalledTimes(2);
    expect(Array.from(el.querySelectorAll("a[data-file-link]")).map((a) => a.textContent)).toEqual([
      "src/app.ts",
      "local://plan.md",
    ]);

    // Bumping branchDiffRevision re-probes both project and local candidates.
    checkProjectFilesMock.mockResolvedValueOnce(["src/app.ts"]);
    checkLocalFilesMock.mockResolvedValueOnce(["plan.md"]);
    const key = projectKey(null, CWD);
    act(() => {
      useStore.setState({ branchDiffRevision: { [key]: 1 } });
    });
    await act(async () => {
      vi.advanceTimersByTime(32);
    });
    await flushMicrotasks();
    expect(checkProjectFilesMock).toHaveBeenCalledTimes(2);
    expect(checkLocalFilesMock).toHaveBeenCalledTimes(3);
  });
});
