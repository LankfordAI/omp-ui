// @vitest-environment jsdom
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PROJECT, TAB, button, renderPage, runtime, state, useStore } from "../../test/page-harness";

const { CommitControl } = await import("./CommitControl");

const requestCommit = vi.fn();
const info = {
  current: "feat/x",
  repoRoot: PROJECT,
  mergeInProgress: false,
  upstreamRef: null,
  upstreamRemote: null,
  defaultRemote: "origin",
  defaultBranch: "main",
};
const seed = (tab: Parameters<typeof runtime>[0] = {}, branch: Partial<Record<keyof typeof info, unknown>> = {}): void =>
  useStore.setState({
    state,
    exited: {},
    commitRequests: {},
    requestCommit,
    branches: { [PROJECT]: { ...info, ...branch } as never },
    rpc: { [TAB]: runtime({ subagents: [], ...tab }) },
  });
const row = (): HTMLButtonElement => document.querySelector<HTMLButtonElement>('button[data-card-row="commit"]')!;
const byText = (text: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === text);
const render = (files: number | null): void =>
  renderPage(<CommitControl tabId={TAB} uncommittedFiles={files} variant="row" />);

beforeEach(() => {
  requestCommit.mockReset();
  seed();
});

describe("CommitControl", () => {
  it("commits a dirty checkout and says how many files go in", () => {
    render(3);
    expect(row().textContent).toContain("3 files");
    act(() => row().click());
    expect(requestCommit).toHaveBeenCalledWith(TAB, "commit");
  });

  it("offers nothing on a clean checkout", () => {
    render(0);
    expect(row().textContent).toContain("Nothing to commit");
    expect(row().disabled).toBe(true);
  });

  it("stays available during a turn, when a clean checkout may not stay clean", () => {
    seed({ status: "running" });
    render(0);
    expect(row().textContent).toContain("Commit after this turn");
    expect(row().disabled).toBe(false);
  });

  it("waits for agents when only they are running", () => {
    seed({ subagents: [{ id: "a", status: "running" }] });
    render(1);
    expect(row().textContent).toContain("Commit after agents finish");
  });

  it("refuses in Plan mode, on a detached head, and mid-merge", () => {
    render(1);
    const refused = (tab: Parameters<typeof runtime>[0], branch: Parameters<typeof seed>[1]): boolean => {
      act(() => seed(tab, branch));
      return row().disabled;
    };
    expect(refused({}, {})).toBe(false);
    expect(refused({}, { current: null })).toBe(true);
    expect(refused({}, { mergeInProgress: true })).toBe(true);
    expect(refused({ plan: { enabled: true } as never }, {})).toBe(true);
  });

  it("lets a queued commit be cancelled", () => {
    const cancelCommit = vi.fn();
    useStore.setState({ cancelCommit, commitRequests: { [TAB]: { action: "commit", phase: "waiting" } } });
    render(1);
    expect(document.body.textContent).toContain("Commit queued");
    act(() => byText("Cancel")!.click());
    expect(cancelCommit).toHaveBeenCalledWith(TAB);
  });

  it("offers no pull request from the default branch and no push without a remote", () => {
    const disabled = (text: string): boolean | undefined =>
      [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) => b.textContent?.trim() === text)?.disabled;
    seed({}, { current: "main", upstreamRef: "origin/main", upstreamRemote: "origin" });
    render(1);
    act(() => button("Commit options")!.click());
    expect(disabled("Commit all and push")).toBe(false);
    expect(disabled("Commit all, push and open PR")).toBe(true);
    act(() => seed({}, { defaultRemote: null }));
    expect(disabled("Commit all and push")).toBe(true);
  });

  it("asks before committing over another live session's changes", () => {
    const group = state.projects[0]!;
    const other = { ...group.sessions[0]!, tabId: "other", sessionId: "other", title: "Other work" };
    useStore.setState({
      state: { ...state, projects: [{ ...group, sessions: [...group.sessions, other] }] },
      rpc: { [TAB]: runtime({ subagents: [] }), other: runtime({ status: "running" }) },
    });
    render(1);
    act(() => row().click());
    expect(requestCommit).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Other work");
    act(() => byText("Commit anyway")!.click());
    expect(requestCommit).toHaveBeenCalledWith(TAB, "commit");
  });
});
