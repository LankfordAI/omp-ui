import { describe, expect, it, vi } from "vitest";
import type { OwnedSessionRecord } from "@omp-ui/core";
import { isGhPrCreateCommand, PullRequestCreationTracker } from "./pull-request-creation-tracker";
import type { LiveEntry } from "./live-entry";
import { ownedSessionRecord } from "./test/fixtures";

const rpcEntry = { kind: "rpc-ui" } as unknown as LiveEntry;
const ptyEntry = { kind: "pty" } as unknown as LiveEntry;

function setup(opts: {
  records: OwnedSessionRecord[];
  repoUrls?: readonly string[];
}) {
  const records = opts.records;
  const broadcast = vi.fn();
  const onPullRequestCaptured = vi.fn();
  const tracker = new PullRequestCreationTracker({
    sessions: () => records,
    updateSession: (tabId, patch) => Object.assign(records.find((r) => r.tabId === tabId)!, patch),
    broadcast,
    onPullRequestCaptured,
    resolveRepoWebUrls: async () => opts.repoUrls ?? ["https://github.com/acme/app"],
  });
  return { tracker, records, broadcast, onPullRequestCaptured };
}

async function flushAsync() {
  for (let i = 0; i < 6; i++) await Promise.resolve();
}

describe("isGhPrCreateCommand", () => {
  it("matches gh pr create and ignores read/other gh pr subcommands", () => {
    expect(isGhPrCreateCommand("gh pr create --fill")).toBe(true);
    expect(isGhPrCreateCommand("git push -u origin feat && gh pr create --draft")).toBe(true);
    expect(isGhPrCreateCommand("gh pr view 42")).toBe(false);
    expect(isGhPrCreateCommand("gh pr list")).toBe(false);
    expect(isGhPrCreateCommand("gh pr comment 42 --body hi")).toBe(false);
    expect(isGhPrCreateCommand("gh pr merge 42")).toBe(false);
  });
});

describe("PullRequestCreationTracker", () => {
  it("captures PR URL from successful gh pr create (open and --draft), broadcasts, and notifies poller", async () => {
    const rec = ownedSessionRecord({ tabId: "t1", worktree: null });
    const { tracker, broadcast, onPullRequestCaptured } = setup({ records: [rec] });

    tracker.onFrame(
      "t1",
      { type: "tool_execution_start", toolCallId: "c1", toolName: "bash", args: { command: "gh pr create --fill" } },
      rpcEntry,
    );
    tracker.onFrame(
      "t1",
      {
        type: "tool_execution_end",
        toolCallId: "c1",
        isError: false,
        result: { content: [{ type: "text", text: "Creating pull request...\nhttps://github.com/acme/app/pull/101\n" }] },
      },
      rpcEntry,
    );
    await flushAsync();

    expect(rec.pullRequests).toEqual([
      { number: 101, url: "https://github.com/acme/app/pull/101", state: "open", checks: null },
    ]);
    expect(broadcast).toHaveBeenCalledTimes(1);
    expect(onPullRequestCaptured).toHaveBeenCalledWith("t1");

    // Second PR created with --draft prepends newest-first
    tracker.onFrame(
      "t1",
      { type: "tool_execution_start", toolCallId: "c2", toolName: "bash", args: { command: "gh pr create --draft" } },
      rpcEntry,
    );
    tracker.onFrame(
      "t1",
      { type: "tool_execution_end", toolCallId: "c2", isError: false, result: "https://github.com/acme/app/pull/102" },
      rpcEntry,
    );
    await flushAsync();

    expect(rec.pullRequests).toEqual([
      { number: 102, url: "https://github.com/acme/app/pull/102", state: "draft", checks: null },
      { number: 101, url: "https://github.com/acme/app/pull/101", state: "open", checks: null },
    ]);
    expect(broadcast).toHaveBeenCalledTimes(2);
    expect(onPullRequestCaptured).toHaveBeenCalledTimes(2);
  });

  it("ignores non-create gh pr commands, failed calls, /pull/new/ compare URLs, chat sessions, PTY entries, and unrelated repos", async () => {
    const rec = ownedSessionRecord({ tabId: "t1", worktree: null });
    const chat = ownedSessionRecord({ tabId: "t-chat", worktree: null, chat: true });
    const { tracker, broadcast, onPullRequestCaptured } = setup({ records: [rec, chat] });

    // gh pr view
    tracker.onFrame(
      "t1",
      { type: "tool_execution_start", toolCallId: "v1", toolName: "bash", args: { command: "gh pr view 55" } },
      rpcEntry,
    );
    tracker.onFrame(
      "t1",
      { type: "tool_execution_end", toolCallId: "v1", isError: false, result: "https://github.com/acme/app/pull/55" },
      rpcEntry,
    );

    // Failed gh pr create
    tracker.onFrame(
      "t1",
      { type: "tool_execution_start", toolCallId: "e1", toolName: "bash", args: { command: "gh pr create" } },
      rpcEntry,
    );
    tracker.onFrame(
      "t1",
      { type: "tool_execution_end", toolCallId: "e1", isError: true, result: "https://github.com/acme/app/pull/56" },
      rpcEntry,
    );

    // /pull/new/ compare URL from git push
    tracker.onFrame(
      "t1",
      { type: "tool_execution_start", toolCallId: "n1", toolName: "bash", args: { command: "git push && gh pr create" } },
      rpcEntry,
    );
    tracker.onFrame(
      "t1",
      { type: "tool_execution_end", toolCallId: "n1", isError: false, result: "remote: https://github.com/acme/app/pull/new/feat" },
      rpcEntry,
    );

    // Unrelated repo URL
    tracker.onFrame(
      "t1",
      { type: "tool_execution_start", toolCallId: "u1", toolName: "bash", args: { command: "gh pr create" } },
      rpcEntry,
    );
    tracker.onFrame(
      "t1",
      { type: "tool_execution_end", toolCallId: "u1", isError: false, result: "https://github.com/other/repo/pull/77" },
      rpcEntry,
    );

    // Chat session
    tracker.onFrame(
      "t-chat",
      { type: "tool_execution_start", toolCallId: "ch1", toolName: "bash", args: { command: "gh pr create" } },
      rpcEntry,
    );
    tracker.onFrame(
      "t-chat",
      { type: "tool_execution_end", toolCallId: "ch1", isError: false, result: "https://github.com/acme/app/pull/88" },
      rpcEntry,
    );

    // PTY entry
    tracker.onFrame(
      "t1",
      { type: "tool_execution_start", toolCallId: "p1", toolName: "bash", args: { command: "gh pr create" } },
      ptyEntry,
    );
    tracker.onFrame(
      "t1",
      { type: "tool_execution_end", toolCallId: "p1", isError: false, result: "https://github.com/acme/app/pull/89" },
      ptyEntry,
    );

    await flushAsync();
    expect(rec.pullRequests).toEqual([]);
    expect(chat.pullRequests).toEqual([]);
    expect(broadcast).not.toHaveBeenCalled();
    expect(onPullRequestCaptured).not.toHaveBeenCalled();
  });

  it("deduplicates repeated captures and cleans up pending state on onExit and dispose", async () => {
    const rec = ownedSessionRecord({
      tabId: "t1",
      worktree: null,
      pullRequests: [{ number: 101, url: "https://github.com/acme/app/pull/101", state: "open", checks: "passing" }],
    });
    const { tracker, broadcast, onPullRequestCaptured } = setup({ records: [rec] });

    // Duplicate PR number is ignored
    tracker.onFrame(
      "t1",
      { type: "tool_execution_start", toolCallId: "d1", toolName: "bash", args: { command: "gh pr create" } },
      rpcEntry,
    );
    tracker.onFrame(
      "t1",
      { type: "tool_execution_end", toolCallId: "d1", isError: false, result: "https://github.com/acme/app/pull/101" },
      rpcEntry,
    );

    // Pending call cleared by onExit
    tracker.onFrame(
      "t1",
      { type: "tool_execution_start", toolCallId: "x1", toolName: "bash", args: { command: "gh pr create" } },
      rpcEntry,
    );
    tracker.onExit("t1");
    tracker.onFrame(
      "t1",
      { type: "tool_execution_end", toolCallId: "x1", isError: false, result: "https://github.com/acme/app/pull/202" },
      rpcEntry,
    );

    // Pending call cleared by dispose
    tracker.onFrame(
      "t1",
      { type: "tool_execution_start", toolCallId: "x2", toolName: "bash", args: { command: "gh pr create" } },
      rpcEntry,
    );
    tracker.dispose("t1");
    tracker.onFrame(
      "t1",
      { type: "tool_execution_end", toolCallId: "x2", isError: false, result: "https://github.com/acme/app/pull/203" },
      rpcEntry,
    );

    await flushAsync();
    expect(rec.pullRequests).toHaveLength(1);
    expect(broadcast).not.toHaveBeenCalled();
    expect(onPullRequestCaptured).not.toHaveBeenCalled();
  });

  it("scopes draft detection to the gh pr create segment and handles trailing punctuation on PR URLs", async () => {
    const rec = ownedSessionRecord({ tabId: "t1", worktree: null });
    const { tracker } = setup({ records: [rec] });

    // `-d` in an earlier compound command and `--draft` inside quoted `--body` must not mark as draft.
    tracker.onFrame(
      "t1",
      {
        type: "tool_execution_start",
        toolCallId: "c1",
        toolName: "bash",
        args: { command: 'ls -d && gh pr create --title "fix" --body "not --draft"' },
      },
      rpcEntry,
    );
    tracker.onFrame(
      "t1",
      {
        type: "tool_execution_end",
        toolCallId: "c1",
        isError: false,
        result: "Created https://github.com/acme/app/pull/301.",
      },
      rpcEntry,
    );
    await flushAsync();

    expect(rec.pullRequests).toEqual([
      { number: 301, url: "https://github.com/acme/app/pull/301", state: "open", checks: null },
    ]);
  });
});
