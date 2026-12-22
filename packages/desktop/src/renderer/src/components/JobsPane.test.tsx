// @vitest-environment jsdom
import { ASYNC_JOBS_SNAPSHOT_VERSION } from "@omp-ui/core/async-jobs";
import { act } from "react";
import { beforeEach, describe, expect, it } from "vitest";
import { TAB, backendMock, renderPage, runtime, useStore } from "../test/page-harness";

// Dynamic for the same reason as the harness store import.
const { JobsPane } = await import("./JobsPane");

describe("Jobs pane (issue #835)", () => {
  const runningJob = {
    id: "bg_1",
    type: "bash",
    status: "running" as const,
    label: "sleep 300; echo done",
    command: "sleep 300; echo done",
    cwd: "/tmp/scratch",
    startTime: 1_000,
    endTime: null,
    agentId: null,
    pids: [4242],
    exitCode: null,
    outputTail: "still sleeping",
    outputTruncated: false,
  };
  const finishedJob = {
    ...runningJob,
    id: "bg_0",
    status: "completed" as const,
    endTime: 5_000,
    pids: [],
    exitCode: 0,
    outputTail: "done",
  };
  function publishJobs(patch: Record<string, unknown> = {}): void {
    act(() => {
      useStore.getState().handleRpcFrame(TAB, {
        type: "extension_ui_request",
        id: "frame-jobs",
        method: "setStatus",
        statusKey: "omp-ui:async-jobs",
        statusText: JSON.stringify({
          version: 1,
          processKey: "omp-ui-proc-1",
          revision: 1,
          available: true,
          unavailable: null,
          canInspect: true,
          canCancel: true,
          running: [runningJob],
          recent: [finishedJob],
          result: null,
          ...patch,
        }),
      });
    });
  }
  function publishJobsV3(running: Array<Record<string, unknown>>): void {
    act(() => {
      useStore.getState().handleRpcFrame(TAB, {
        type: "extension_ui_request",
        id: "frame-jobs-v3",
        method: "setStatus",
        statusKey: "omp-ui:async-jobs",
        statusText: JSON.stringify({
          version: 3,
          processKey: "omp-ui-proc-1",
          revision: 1,
          available: true,
          unavailable: null,
          canInspect: true,
          canCancel: true,
          running,
          recent: [],
          rootId: null,
          agents: [],
          result: null,
        }),
      });
    });
  }
  /** A v6 envelope: every job states all current keys, outputFile included. */
  function publishJobsV6(running: Array<Record<string, unknown>>): void {
    act(() => {
      useStore.getState().handleRpcFrame(TAB, {
        type: "extension_ui_request",
        id: "frame-jobs-v6",
        method: "setStatus",
        statusKey: "omp-ui:async-jobs",
        statusText: JSON.stringify({
          version: 6,
          processKey: "omp-ui-proc-1",
          revision: 1,
          available: true,
          unavailable: null,
          canInspect: true,
          canCancel: true,
          canCancelNested: true,
          running,
          recent: [],
          rootId: null,
          agents: [],
          result: null,
        }),
      });
    });
  }
  function v6Job(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      ...runningJob,
      ownerId: null,
      widget: null,
      completionPercent: null,
      stage: null,
      intent: null,
      caption: null,
      outputFile: null,
      ...overrides,
    };
  }
  function expandRow(label: string): void {
    act(() => document.body.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click());
  }

  function liveJob(widget: Record<string, unknown>): Record<string, unknown> {
    return {
      ...runningJob,
      id: "agent-7",
      type: "task",
      agentId: "agent-7",
      ownerId: null,
      completionPercent: 42,
      stage: "migrating schema",
      widget: { title: "Migration", headline: null, stage: null, updatedAt: 5_000, ...widget },
    };
  }
  function killFrames(): Array<{ id: string; message: string }> {
    return backendMock.rpcSend.mock.calls
      .map((call) => call[1] as { id: string; type?: string; message?: string })
      .filter((frame) => frame?.type === "prompt" && String(frame.message).startsWith("/omp-ui-async-jobs kill"))
      .map((frame) => ({ id: frame.id, message: String(frame.message) }));
  }
  function settleKill(frames: Array<{ id: string; message: string }>, requestId: string): void {
    act(() => {
      useStore.getState().handleRpcFrame(TAB, {
        type: "response",
        id: frames[0]!.id,
        command: "prompt",
        success: true,
        data: {},
      });
    });
    publishJobs({
      revision: 2,
      running: [],
      recent: [{ ...finishedJob, id: "bg_1", status: "cancelled" }],
      result: { requestId, ok: true, cancelled: ["bg_1"], text: "Cancelled background job bg_1." },
    });
  }

  beforeEach(() => backendMock.rpcSend.mockReset());

  it("lists running and finished jobs, under their own headings", () => {
    publishJobs();
    renderPage(<JobsPane tabId={TAB} />);
    expect(document.body.textContent).toContain("bg_1");
    expect(document.body.textContent).toContain("bg_0");
    expect(document.body.textContent).toContain("Running · 1");
    expect(document.body.textContent).toContain("Finished · 1");
  });

  it("expanding a row shows command, cwd, pids, and the output tail", () => {
    publishJobs();
    renderPage(<JobsPane tabId={TAB} />);
    act(() => document.body.querySelector<HTMLButtonElement>('button[aria-label="show details for job bg_1"]')!.click());
    expect(document.body.textContent).toContain("sleep 300; echo done");
    expect(document.body.textContent).toContain("/tmp/scratch");
    expect(document.body.textContent).toContain("4242");
    expect(document.body.textContent).toContain("still sleeping");
    // A plain capture still labels its tail bare "output" (issue #1154).
    const labels = () => [...document.body.querySelectorAll("dt")].map((dt) => dt.textContent);
    expect(labels()).toContain("output");
  });

  it("a tailed redirect target labels the output field with the file path (issue #1154)", () => {
    publishJobsV6([v6Job({
      command: "npm run smoke:artifact-library > /tmp/smoke.log 2>&1",
      outputTail: "passing",
      outputFile: "/tmp/smoke.log",
    })]);
    renderPage(<JobsPane tabId={TAB} />);
    expandRow("show details for job bg_1");
    const labels = [...document.body.querySelectorAll("dt")].map((dt) => dt.textContent);
    expect(labels).toContain("output · /tmp/smoke.log");
    expect(labels).not.toContain("output");
    expect(document.body.textContent).toContain("passing");
  });

  it("the file label carries the path even on an empty tail", () => {
    publishJobsV6([v6Job({ outputTail: "", outputTruncated: false, outputFile: "/tmp/smoke.log" })]);
    renderPage(<JobsPane tabId={TAB} />);
    expandRow("show details for job bg_1");
    const labels = [...document.body.querySelectorAll("dt")].map((dt) => dt.textContent);
    expect(labels).toContain("output · /tmp/smoke.log");
    expect(document.body.textContent).toContain("No output yet");
  });

  it("kill sends the kill frame with the job's guard and settles on the result", async () => {
    publishJobs();
    renderPage(<JobsPane tabId={TAB} />);
    const kill = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent?.trim() === "Kill",
    )!;
    await act(async () => kill.click());
    const frames = killFrames();
    expect(frames).toHaveLength(1);
    const request = JSON.parse(frames[0]!.message.slice("/omp-ui-async-jobs kill ".length));
    expect(request).toMatchObject({ processKey: "omp-ui-proc-1", jobId: "bg_1", startTime: 1_000 });
    expect(request.requestId).toBeTruthy();
    settleKill(frames, request.requestId);
    expect(useStore.getState().rpc[TAB]?.asyncJobsKill).toBeNull();
    expect(useStore.getState().rpc[TAB]?.asyncJobsKillError).toBeNull();
  });

  it("kill all sends jobId null", async () => {
    publishJobs();
    renderPage(<JobsPane tabId={TAB} />);
    const killAll = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent?.trim() === "Kill all",
    )!;
    await act(async () => killAll.click());
    const request = JSON.parse(killFrames()[0]!.message.slice("/omp-ui-async-jobs kill ".length));
    expect(request).toMatchObject({ jobId: null, startTime: null });
  });

  it("kill buttons are absent when canCancel is false", () => {
    publishJobs({ canCancel: false });
    renderPage(<JobsPane tabId={TAB} />);
    expect(
      [...document.body.querySelectorAll<HTMLButtonElement>("button")].some(
        (b) => b.textContent?.trim() === "Kill" || b.textContent?.trim() === "Kill all",
      ),
    ).toBe(false);
  });

  // Issue #1077: a subagent-owned row is cancellable only through the bridge's
  // owner-scoped route; without it the row shows no Kill that can never land.
  const nestedTree = (canCancelNested: boolean): Record<string, unknown> => ({
    version: ASYNC_JOBS_SNAPSHOT_VERSION,
    running: [
      {
        ...runningJob,
        id: "Probe0",
        type: "task",
        agentId: "Probe0",
        ownerId: "root",
        widget: null,
        completionPercent: null,
        stage: null,
        intent: null,
        caption: null,
        outputFile: null,
      },
      { ...runningJob, id: "bg_7", ownerId: "Probe0", widget: null, completionPercent: null, stage: null, intent: null, caption: null, outputFile: null },
    ],
    rootId: "root",
    agents: [{ id: "Probe0", parentId: "root" }],
    recent: [],
    canCancelNested,
  });
  const killButtons = (): HTMLButtonElement[] =>
    [...document.body.querySelectorAll<HTMLButtonElement>("button")].filter(
      (b) => b.textContent?.trim() === "Kill",
    );

  it("a nested row without canCancelNested shows no Kill; its root-owned task still does", () => {
    publishJobs(nestedTree(false));
    renderPage(<JobsPane tabId={TAB} />);
    expect(killButtons()).toHaveLength(1);
    expect(killButtons()[0]!.dataset.tip).toBe("Cancel background job Probe0");
  });

  it("a nested row with canCancelNested offers Kill that rides the bridge", async () => {
    publishJobs(nestedTree(true));
    renderPage(<JobsPane tabId={TAB} />);
    expect(killButtons()).toHaveLength(2);
    const nested = killButtons().find((b) => b.dataset.tip === "Cancel background job bg_7")!;
    await act(async () => nested.click());
    const frames = killFrames();
    expect(frames).toHaveLength(1);
    const request = JSON.parse(frames[0]!.message.slice("/omp-ui-async-jobs kill ".length));
    expect(request).toMatchObject({ jobId: "bg_7", startTime: 1_000 });
  });

  it("kill all stays for a nested tree whose rows the owner route covers", () => {
    publishJobs(nestedTree(true));
    renderPage(<JobsPane tabId={TAB} />);
    expect(
      [...document.body.querySelectorAll<HTMLButtonElement>("button")].some(
        (b) => b.textContent?.trim() === "Kill all",
      ),
    ).toBe(true);
  });

  it("kill buttons are disabled while a kill is pending", async () => {
    publishJobs();
    renderPage(<JobsPane tabId={TAB} />);
    const kill = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent?.trim() === "Kill",
    )!;
    await act(async () => kill.click());
    const again = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent?.trim() === "Kill",
    )!;
    expect(again.disabled).toBe(true);
  });

  it("an unavailable snapshot shows its reason", () => {
    publishJobs({ available: false, unavailable: "this omp build has no background-job API", running: [], recent: [] });
    renderPage(<JobsPane tabId={TAB} />);
    expect(document.body.textContent).toContain("Background jobs unavailable");
    expect(document.body.textContent).toContain("no background-job API");
  });

  it("a rostered task job offers open, which selects the subagent", () => {
    useStore.setState({
      rpc: { [TAB]: runtime({ subagents: [{ id: "agent-1", name: "worker", status: "working" }] }) },
    });
    publishJobs({
      running: [{ ...runningJob, id: "agent-1", type: "task", agentId: "agent-1", command: null }],
    });
    renderPage(<JobsPane tabId={TAB} />);
    const open = document.body.querySelector<HTMLButtonElement>('button[aria-label="Open agent agent-1"]')!;
    act(() => open.click());
    expect(useStore.getState().rpc[TAB]?.selectedSubagent).toBe("agent-1");
  });

  it("a running job draws its widget glance, stage, and completion ring", () => {
    publishJobsV3([
      liveJob({
        headline: { text: "412", label: "files", trend: null },
        blocks: [{ kind: "spark", label: "rate", values: [1, 3, 2], min: 0, max: 4, last: "2/s", marks: [], tone: null }],
      }),
    ]);
    renderPage(<JobsPane tabId={TAB} />);
    expect(document.body.textContent).toContain("files");
    expect(document.body.textContent).toContain("412");
    expect(document.body.textContent).toContain("migrating schema");
    expect(document.body.querySelector('svg[aria-label="the agent\'s own completion estimate: 42%"]')).not.toBeNull();
    expect(document.body.querySelector('[data-job-widget-glance] svg[role="img"]')).not.toBeNull();
  });

  it("expanding a widget row draws every block", () => {
    publishJobsV3([
      liveJob({
        headline: { text: "412", label: null, trend: null },
        blocks: [
          { kind: "bars", label: "tables", items: [{ label: "users-table", value: 3, text: "3", tone: null }], max: 4 },
          { kind: "grid", label: "shards", items: [{ label: "s1", text: "shard-ok", tone: "success" }] },
          { kind: "stat", items: [{ label: "rows-copied", text: "9k", trend: null }] },
          { kind: "text", text: "copying the last table" },
        ],
      }),
    ]);
    renderPage(<JobsPane tabId={TAB} />);
    expect(document.body.querySelector("[data-job-widget]")).toBeNull();
    act(() => document.body.querySelector<HTMLButtonElement>('button[aria-label="show details for job agent-7"]')!.click());
    const blocks = document.body.querySelector("[data-job-widget]")?.textContent ?? "";
    expect(blocks).toContain("users-table");
    expect(blocks).toContain("shard-ok");
    expect(blocks).toContain("rows-copied");
    expect(blocks).toContain("copying the last table");
  });

  // #1235: omp 19 matching-output notices ride the row they belong to; a
  // source no row lists (service, evicted job) groups under one trailing
  // section instead of vanishing.
  const notifyFrame = (reports: Array<Record<string, unknown>>, timestamp = 1_000): void => {
    act(() => {
      useStore.getState().handleRpcFrame(TAB, {
        type: "message_end",
        message: {
          role: "custom",
          customType: "async-notify",
          content: "<system-notice>raw text never rendered</system-notice>",
          display: true,
          attribution: "agent",
          timestamp,
          details: { reports },
        },
      });
    });
  };
  const bashReport = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
    id: "bg_1",
    type: "bash",
    pattern: "ERROR",
    lines: ["ERROR boom"],
    omitted: 0,
    running: true,
    stopped: false,
    ...overrides,
  });

  it("a matching-output notice draws its newest line on the owning job row", () => {
    publishJobs();
    notifyFrame([bashReport({ lines: ["ERROR one", "ERROR boom"] })]);
    renderPage(<JobsPane tabId={TAB} />);
    expect(document.body.textContent).toContain("ERROR boom");
    expect(document.body.textContent).toContain("2 reported lines");
    // It belongs to bg_1's row, never the other row's card.
    const blocks = document.body.querySelectorAll("[data-notify-block]");
    expect(blocks).toHaveLength(1);
    // Collapsed shows only the newest line.
    expect(document.body.textContent).not.toContain("ERROR one");
  });

  it("expanding the row keeps every reported line with omp's omitted counter", () => {
    publishJobs();
    notifyFrame([bashReport({ lines: ["ERROR one", "ERROR boom"], omitted: 7 })]);
    renderPage(<JobsPane tabId={TAB} />);
    expandRow("show details for job bg_1");
    expect(document.body.textContent).toContain("ERROR one");
    expect(document.body.textContent).toContain("ERROR boom");
    expect(document.body.textContent).toContain("+7 omp left out");
  });

  it("a service notice with no job row groups under other background output", () => {
    publishJobs();
    notifyFrame([bashReport({ id: "web", type: "service", pattern: "FATAL", lines: ["FATAL down"], stopped: true })]);
    renderPage(<JobsPane tabId={TAB} />);
    expect(document.body.textContent).toContain("Other background output · 1");
    expect(document.body.textContent).toContain("FATAL down");
    expect(document.body.textContent).toContain("Notices stopped");
  });

  it("a notice for a job missing from the snapshot still renders", () => {
    publishJobs();
    notifyFrame([bashReport({ id: "bg_evicted" })]);
    renderPage(<JobsPane tabId={TAB} />);
    expect(document.body.textContent).toContain("Other background output · 1");
    expect(document.body.textContent).toContain("bg_evicted");
    expect(document.body.textContent).toContain("ERROR boom");
  });

  it("notices stay readable before the first snapshot arrives", () => {
    notifyFrame([bashReport({ id: "web", type: "service" })]);
    renderPage(<JobsPane tabId={TAB} />);
    expect(document.body.textContent).toContain("Waiting for omp");
    expect(document.body.textContent).toContain("Other background output · 1");
  });

  it("a cancelled job keeps its notices and stops pulsing", () => {
    publishJobs({ running: [], recent: [{ ...finishedJob, status: "cancelled" as const, exitCode: null }] });
    notifyFrame([bashReport({ id: "bg_0", running: false })]);
    renderPage(<JobsPane tabId={TAB} />);
    expect(document.body.textContent).toContain("ERROR boom");
    expect(document.body.querySelector('span[title="running"]')).toBeNull();
  });
});
