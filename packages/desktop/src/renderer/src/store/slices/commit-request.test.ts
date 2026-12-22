// A commit asked for during a turn waits in this window until the session is
// idle, then goes to the agent exactly once.
import type { BranchList } from "@omp-ui/core/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RpcTabState } from "../../store";
import { rpcTabState, tabInfo } from "../../test/fixtures";
import { h } from "../../test/store-harness";
import { COMMIT_IDLE_MS, COMMIT_START_TIMEOUT_MS, installCommitRequestRunner } from "./commit-request";

// The app installs it at startup.
installCommitRequestRunner(h.useStore);

const branches = (patch: Partial<BranchList> = {}): BranchList =>
  ({
    current: "feat/x",
    repoRoot: "/p",
    mergeInProgress: false,
    upstreamRef: null,
    defaultRemote: "origin",
    defaultBranch: "main",
    ...patch,
  }) as BranchList;

const s = () => h.useStore.getState();
const request = () => s().commitRequests[h.TAB];
const prompts = (): Record<string, unknown>[] =>
  h.sent.filter(({ cmd }) => cmd.type === "prompt" || cmd.type === "follow_up").map(({ cmd }) => cmd);
const patchTab = (patch: Partial<RpcTabState>): void =>
  h.useStore.setState((state) => ({ rpc: { ...state.rpc, [h.TAB]: { ...state.rpc[h.TAB]!, ...patch } } }));
/** Answers the commit prompt the way omp does. */
async function answer(ok: boolean): Promise<void> {
  h.respond(h.TAB, prompts().at(-1)!, {}, ok);
  await vi.advanceTimersByTimeAsync(0);
}

function setup(status: RpcTabState["status"], info: BranchList = branches()): void {
  h.backendState = h.stateWithRecord("sess-1");
  h.sent.length = 0;
  const cwd = h.backendState.projects[0]!.sessions[0]!.projectCwd;
  h.useStore.setState({
    state: h.backendState,
    tabs: [tabInfo({ tabId: h.TAB, mode: "rpc-ui" })],
    exited: {},
    errorNotices: [],
    branches: { [cwd]: info },
    commitRequests: {},
    rpc: { [h.TAB]: rpcTabState({ status }) },
  });
}

describe("commit requests", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    h.useStore.setState({ commitRequests: {} });
    vi.useRealTimers();
  });

  it("sends at once from an idle session and clears when the turn ends", async () => {
    setup("ready");
    s().requestCommit(h.TAB, "commit");
    await vi.advanceTimersByTimeAsync(0);
    expect(prompts()).toHaveLength(1);
    expect(String(prompts()[0]!.message)).toContain("feat/x");
    await answer(true);
    patchTab({ status: "running" });
    expect(request()?.phase).toBe("running");
    patchTab({ status: "ready" });
    expect(request()).toBeUndefined();
  });

  it("waits out the turn, and one request sends one prompt however often it is asked", async () => {
    setup("running");
    s().requestCommit(h.TAB, "commit");
    s().requestCommit(h.TAB, "commit-push");
    expect(request()).toEqual({ action: "commit", phase: "waiting" });
    patchTab({ status: "ready" });
    await vi.advanceTimersByTimeAsync(COMMIT_IDLE_MS - 1);
    expect(prompts()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(prompts()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(COMMIT_IDLE_MS * 3);
    expect(prompts()).toHaveLength(1);
  });

  it("starts the wait over when an automatic follow-up begins inside it", async () => {
    setup("running");
    s().requestCommit(h.TAB, "commit");
    patchTab({ status: "ready" });
    await vi.advanceTimersByTimeAsync(COMMIT_IDLE_MS - 50);
    patchTab({ status: "running" });
    await vi.advanceTimersByTimeAsync(COMMIT_IDLE_MS);
    expect(prompts()).toHaveLength(0);
    expect(request()?.phase).toBe("waiting");
  });

  it("waits for running agents, and a cancelled request never sends", async () => {
    setup("ready");
    patchTab({ subagents: [{ id: "a", status: "running" }] });
    s().requestCommit(h.TAB, "commit");
    expect(request()?.phase).toBe("waiting");
    s().cancelCommit(h.TAB);
    patchTab({ subagents: [] });
    await vi.advanceTimersByTimeAsync(COMMIT_IDLE_MS * 2);
    expect(prompts()).toHaveLength(0);
  });

  it("drops a waiting request, saying why, when a merge started meanwhile", async () => {
    setup("running");
    s().requestCommit(h.TAB, "commit");
    h.useStore.setState((state) => ({
      branches: Object.fromEntries(Object.keys(state.branches).map((key) => [key, branches({ mergeInProgress: true })])),
    }));
    patchTab({ status: "ready" });
    await vi.advanceTimersByTimeAsync(COMMIT_IDLE_MS);
    expect(prompts()).toHaveLength(0);
    expect(request()).toBeUndefined();
    expect(JSON.stringify(s().errorNotices)).toContain("a merge is in progress");
  });

  it("drops the request when the session exits", () => {
    setup("running");
    s().requestCommit(h.TAB, "commit");
    h.useStore.setState({ exited: { [h.TAB]: 1 } });
    expect(request()).toBeUndefined();
  });

  it("reports a refused prompt and offers Commit again", async () => {
    setup("ready");
    s().requestCommit(h.TAB, "commit");
    await vi.advanceTimersByTimeAsync(0);
    await answer(false);
    expect(request()).toBeUndefined();
    expect(JSON.stringify(s().errorNotices)).toContain("did not accept the commit request");
  });

  it("forgets an accepted request whose turn never starts", async () => {
    setup("ready");
    s().requestCommit(h.TAB, "commit");
    await vi.advanceTimersByTimeAsync(0);
    await answer(true);
    expect(request()?.phase).toBe("sending");
    await vi.advanceTimersByTimeAsync(COMMIT_START_TIMEOUT_MS);
    expect(request()).toBeUndefined();
  });
});
