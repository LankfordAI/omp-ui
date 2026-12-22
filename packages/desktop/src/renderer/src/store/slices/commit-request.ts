// Commit requests: the session card and Diff pane ask a session's agent to
// commit. A request made during a turn waits here, in this window's memory,
// until the session is idle.
import type { StoreApi } from "zustand";
import { commitPrompt, type CommitAction } from "../../lib/commit-prompt";
import { projectKey } from "../../lib/project-key";
import { agentPhase } from "../../lib/subagent-roster";
import type { CommitRequest, UiStore } from "../types";
import type { GetState, SetState } from "./shared";
import { effectivePlanEnabled, findOwner, sessionCwd } from "./view";

export type CommitRequestSlice = Pick<UiStore, "commitRequests" | "requestCommit" | "cancelCommit">;

/** A waiting request sends after this much idle time, so queued messages and automatic follow-ups go first. */
export const COMMIT_IDLE_MS = 750;
/** An accepted request whose turn never starts is forgotten after this long. */
export const COMMIT_START_TIMEOUT_MS = 10_000;

/** Why a commit cannot be sent right now: a turn (or queued message), or running agents. */
export function commitBlocker(s: Pick<UiStore, "rpc">, tabId: string): "turn" | "agents" | null {
  const tab = s.rpc[tabId];
  if (tab === undefined || tab.status !== "ready" || tab.session.queuedMessageCount > 0) return "turn";
  return tab.subagents.some((agent) => agentPhase(agent.status) === "running") ? "agents" : null;
}

function putRequest(set: SetState, tabId: string, request: CommitRequest): void {
  set((s) => ({ commitRequests: { ...s.commitRequests, [tabId]: request } }));
}

function dropRequest(set: SetState, tabId: string): void {
  set((s) => {
    if (s.commitRequests[tabId] === undefined) return s;
    const commitRequests = { ...s.commitRequests };
    delete commitRequests[tabId];
    return { commitRequests };
  });
}

async function sendCommit(set: SetState, get: GetState, tabId: string, action: CommitAction): Promise<void> {
  const s = get();
  const owner = findOwner(s.state, tabId);
  const cwd = sessionCwd(owner?.record);
  const info = cwd === undefined ? undefined : s.branches[projectKey(owner?.instanceId ?? null, cwd)];
  // The checkout can change while a request waits, so its state is read again here.
  const refusal = effectivePlanEnabled(s, tabId)
    ? "this session is in Plan mode"
    : cwd === undefined || info === undefined || info.current === null
      ? "no branch is checked out"
      : info.mergeInProgress
        ? "a merge is in progress"
        : null;
  if (refusal !== null || cwd === undefined || info === undefined || info.current === null) {
    dropRequest(set, tabId);
    s.reportError(`Commit request dropped: ${refusal}.`);
    return;
  }
  const request: CommitRequest = { action, phase: "sending" };
  putRequest(set, tabId, request);
  const accepted = await s.sendPrompt(
    tabId,
    commitPrompt({
      action,
      cwd,
      branch: info.current,
      upstreamRef: info.upstreamRef,
      upstreamRemote: info.upstreamRemote,
      defaultRemote: info.defaultRemote,
      defaultBranch: info.defaultBranch,
    }),
    // Queues behind a turn that starts in the gap instead of interrupting it.
    "follow_up",
  );
  if (!accepted) {
    // An exit already removed the request and explains itself.
    if (get().commitRequests[tabId] === undefined) return;
    dropRequest(set, tabId);
    get().reportError("The agent did not accept the commit request.");
    return;
  }
  setTimeout(() => {
    if (get().commitRequests[tabId] === request) dropRequest(set, tabId);
  }, COMMIT_START_TIMEOUT_MS);
}

export function createCommitRequestSlice(set: SetState, get: GetState): CommitRequestSlice {
  return {
    commitRequests: {},
    requestCommit(tabId, action) {
      if (get().commitRequests[tabId] !== undefined) return;
      if (commitBlocker(get(), tabId) === null) void sendCommit(set, get, tabId, action);
      else putRequest(set, tabId, { action, phase: "waiting" });
    },
    cancelCommit(tabId) {
      if (get().commitRequests[tabId]?.phase === "waiting") dropRequest(set, tabId);
    },
  };
}

const runnerInstalled = new WeakSet<StoreApi<UiStore>>();

/** Moves every commit request along as its session goes idle, starts a turn, ends one, or exits. */
export function installCommitRequestRunner(api: StoreApi<UiStore>): void {
  if (runnerInstalled.has(api)) return;
  runnerInstalled.add(api);
  const { setState: set, getState: get } = api;
  const idleTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const stopTimer = (tabId: string): void => {
    clearTimeout(idleTimers.get(tabId));
    idleTimers.delete(tabId);
  };

  api.subscribe((s, previous) => {
    if (
      s.commitRequests === previous.commitRequests &&
      s.rpc === previous.rpc &&
      s.exited === previous.exited
    ) {
      return;
    }
    for (const tabId of idleTimers.keys()) {
      if (s.commitRequests[tabId]?.phase !== "waiting") stopTimer(tabId);
    }
    for (const [tabId, request] of Object.entries(s.commitRequests)) {
      const tab = s.rpc[tabId];
      if (tab === undefined || s.exited[tabId] !== undefined) {
        stopTimer(tabId);
        dropRequest(set, tabId);
      } else if (request.phase === "waiting") {
        if (commitBlocker(s, tabId) !== null) stopTimer(tabId);
        else if (!idleTimers.has(tabId)) {
          idleTimers.set(
            tabId,
            setTimeout(() => {
              idleTimers.delete(tabId);
              void sendCommit(set, get, tabId, request.action);
            }, COMMIT_IDLE_MS),
          );
        }
      } else if (request.phase === "sending") {
        if (tab.status === "running") putRequest(set, tabId, { ...request, phase: "running" });
      } else if (tab.status !== "running") {
        dropRequest(set, tabId);
      }
    }
  });
}
