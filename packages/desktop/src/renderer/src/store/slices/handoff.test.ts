import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BackendState } from "@omp-ui/core/types";
import type { ContinueOnHostRequest, SessionHandoffProgress } from "@omp-ui/core/session-handoff";
import { backendState } from "../../test/fixtures";
import { h } from "../../test/store-harness";

const SOURCE = "tab-source";
const TARGET = "tab-target";

function stateWithTarget(): BackendState {
  const base = h.stateWithRecord("sess-1", "dormant");
  const project = base.projects[0]!;
  return backendState({
    ...base,
    projects: [
      {
        project: project.project,
        sessions: [
          { ...project.sessions[0]!, tabId: SOURCE, title: "Handoff session", cachedTitle: "Handoff session" },
          { ...project.sessions[0]!, tabId: TARGET, title: "Handoff session", cachedTitle: "Handoff session" },
        ],
      },
    ],
  });
}

function request(): ContinueOnHostRequest {
  return {
    sourceTabId: SOURCE,
    sourceInstanceId: null,
    targetInstanceId: null,
    targetProjectCwd: null,
    cloneOnTarget: true,
  };
}

describe("handoff store slice (issue #1858)", () => {
  const openSession = vi.fn(async () => {});

  beforeEach(() => {
    vi.clearAllMocks();
    h.mockBackend.continueOnHost.mockReset();
    openSession.mockReset();
    h.useStore.setState({
      state: stateWithTarget(),
      tabs: [],
      activeTabId: null,
      handoffDialog: null,
      handoffProgress: {},
      infoNotices: [],
      errorNotices: [],
      openSession,
    });
  });

  it("opens and closes the dialog and tracks per-tab progress immutably", () => {
    const before = h.useStore.getState();
    before.openHandoffDialog(SOURCE);
    expect(h.useStore.getState().handoffDialog).toEqual({ tabId: SOURCE });

    before.applyHandoffProgress({ tabId: SOURCE, phase: "stopping", percent: 0 });
    expect(h.useStore.getState().handoffProgress).toEqual({
      [SOURCE]: { tabId: SOURCE, phase: "stopping", percent: 0 },
    });
    const progressRef = h.useStore.getState().handoffProgress;
    before.applyHandoffProgress({ tabId: SOURCE, phase: "git", percent: 40 });
    expect(h.useStore.getState().handoffProgress).not.toBe(progressRef);
    expect(h.useStore.getState().handoffProgress[SOURCE]).toEqual({ tabId: SOURCE, phase: "git", percent: 40 });
    before.applyHandoffProgress({ tabId: "other", phase: "packing", percent: 10 } satisfies SessionHandoffProgress);
    expect(Object.keys(h.useStore.getState().handoffProgress)).toEqual([SOURCE, "other"]);

    before.closeHandoffDialog();
    expect(h.useStore.getState().handoffDialog).toBeNull();
  });

  it("guards single flight, opens a resumed target, reports notices/warnings, and clears progress", async () => {
    const deferred = h.deferred<Awaited<ReturnType<typeof h.mockBackend.continueOnHost>>>();
    h.mockBackend.continueOnHost.mockReturnValue(deferred.promise);

    const req = request();
    const first = h.useStore.getState().continueOnHost(req);
    const second = h.useStore.getState().continueOnHost(req);
    expect(h.useStore.getState().handoffProgress[SOURCE]).toEqual({ tabId: SOURCE, phase: "stopping", percent: 0 });
    expect(h.mockBackend.continueOnHost).toHaveBeenCalledTimes(1);
    expect(h.mockBackend.continueOnHost).toHaveBeenCalledWith(req);
    await second;

    deferred.resolve({
      status: "ok",
      targetTabId: TARGET,
      targetInstanceId: null,
      targetLabel: "box-a",
      worktree: null,
      stoppedSource: true,
      warnings: ["1 referenced image(s) are gone"],
    });
    await first;

    expect(openSession).toHaveBeenCalledWith(TARGET);
    expect(h.useStore.getState().handoffProgress).toEqual({});
    expect(h.useStore.getState().infoNotices.map((n) => n.message)).toEqual([
      "Moved “Handoff session” to box-a — resumed there",
      "1 referenced image(s) are gone",
    ]);
  });

  it("does not open a dormant target and names the stopped arrival", async () => {
    h.mockBackend.continueOnHost.mockResolvedValue({
      status: "ok",
      targetTabId: TARGET,
      targetInstanceId: null,
      targetLabel: "box-a",
      worktree: null,
      stoppedSource: false,
      warnings: [],
    });
    await h.useStore.getState().continueOnHost(request());
    expect(openSession).not.toHaveBeenCalled();
    expect(h.useStore.getState().infoNotices.map((n) => n.message)).toEqual([
      "Moved “Handoff session” to box-a — it arrived stopped; open it from its project there",
    ]);
    expect(h.useStore.getState().handoffProgress).toEqual({});
  });

  it("reports a refusal or thrown failure and always clears progress", async () => {
    h.mockBackend.continueOnHost.mockResolvedValueOnce({ status: "refused", reason: "chats are host-local" });
    await h.useStore.getState().continueOnHost(request());
    expect(h.errorMessages()).toEqual(["chats are host-local"]);
    expect(openSession).not.toHaveBeenCalled();
    expect(h.useStore.getState().handoffProgress).toEqual({});

    h.mockBackend.continueOnHost.mockRejectedValueOnce(new Error("target vanished"));
    await h.useStore.getState().continueOnHost(request());
    expect(h.errorMessages()).toEqual(["chats are host-local", "target vanished"]);
    expect(h.useStore.getState().handoffProgress).toEqual({});
  });
});
