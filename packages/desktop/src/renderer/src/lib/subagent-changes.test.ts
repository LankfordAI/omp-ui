// Spawned-agent edit accounting for the exchange receipt (issue #1653):
// reads land once per spawn id, buffer-only sessions need no RPC at all, and
// a quiet failure leaves the receipt main-only.
import { beforeEach, describe, expect, it } from "vitest";
import { ASYNC_JOBS_SNAPSHOT_VERSION, type AsyncJob, type AsyncJobsSnapshot } from "@omp-ui/core/async-jobs";
import { rpcTabState } from "../test/fixtures";
import { h } from "../test/store-harness";
import { createMachinery } from "../store/slices/shared";
import type { RenderItem, ToolItem } from "./transcript";
import {
  collectSpawnChanges,
  ensureSpawnChanges,
  resetSpawnChangesForTests,
} from "./subagent-changes";

function task(id: string, spawns: { index: number; id: string }[], async = false): ToolItem {
  return {
    kind: "tool",
    id,
    toolCallId: `${id}-call`,
    name: "task",
    args: {},
    status: "done",
    taskSpawns: spawns,
    ...(async ? { taskAsync: true } : {}),
  };
}

/** A child transcript with one settled edit — what the backfill answers with. */
function childMessages(diffPath = "src/child.ts"): object[] {
  return [
    { role: "assistant", content: [{ type: "toolCall", id: "e1", name: "edit", arguments: {} }] },
    {
      role: "toolResult",
      toolCallId: "e1",
      content: [],
      isError: false,
      details: { path: diffPath, op: "update", diff: "+1|x\n-2|y" },
    },
  ];
}

function job(overrides: Partial<AsyncJob> = {}): AsyncJob {
  return {
    id: "A",
    type: "task",
    status: "running",
    label: "l",
    command: null,
    cwd: null,
    startTime: 0,
    endTime: null,
    agentId: "A",
    ownerId: null,
    pids: [],
    exitCode: null,
    outputTail: "",
    outputTruncated: false,
    widget: null,
    completionPercent: null,
    stage: null,
    intent: null,
    caption: null,
    outputFile: null,
    ...overrides,
  };
}

function snapshot(overrides: Partial<AsyncJobsSnapshot> = {}): AsyncJobsSnapshot {
  return {
    version: ASYNC_JOBS_SNAPSHOT_VERSION,
    processKey: "p",
    revision: 1,
    available: true,
    unavailable: null,
    canInspect: true,
    canCancel: true,
    canCancelNested: false,
    running: [],
    recent: [],
    rootId: null,
    agents: [],
    result: null,
    ...overrides,
  };
}

const spawnReads = () =>
  h.sent.filter(({ cmd }) => cmd.type === "get_subagent_messages");

function setTab(patch: Parameters<typeof rpcTabState>[0]): void {
  h.useStore.setState({ rpc: { [h.TAB]: rpcTabState(patch) } });
}

const machinery = () => createMachinery(h.useStore.setState, h.useStore.getState, h.useStore);

beforeEach(() => {
  resetSpawnChangesForTests();
});

describe("collectSpawnChanges", () => {
  it("derives child entries from the live buffer with no RPC and no cache", () => {
    const items: RenderItem[] = [task("t1", [{ index: 0, id: "A" }])];
    const buffered: RenderItem[] = [
      {
        kind: "tool",
        id: "ce1",
        toolCallId: "e1",
        name: "edit",
        args: {},
        status: "done",
        path: "src/live.ts",
        diff: [{ kind: "add", lineNum: 1, text: "z" }],
      },
    ];
    const map = collectSpawnChanges(items, (id) => (id === "A" ? buffered : undefined), h.TAB);
    const entries = map.get("t1-call")!;
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ spawnId: "A", path: "src/live.ts" });
    expect(h.sent).toEqual([]);
  });

  it("returns the shared empty map when no card carries spawns", () => {
    const items: RenderItem[] = [
      { kind: "tool", id: "e1", toolCallId: "e1", name: "edit", args: {}, status: "done" },
    ];
    expect(collectSpawnChanges(items, () => undefined)).toBe(collectSpawnChanges([], () => undefined));
  });

  it("ignores spawn rows on a non-agent-kind card", () => {
    const items: RenderItem[] = [
      { ...task("b1", [{ index: 0, id: "A" }]), name: "bash" },
    ];
    expect(collectSpawnChanges(items, () => [{ kind: "tool", id: "x", toolCallId: "x", name: "edit", args: {}, status: "done", diff: [] }] as RenderItem[], h.TAB).size).toBe(0);
  });
});

describe("ensureSpawnChanges", () => {
  it("reads each uncached id once; a cached id never re-reads and the host card is touched", async () => {
    const host = task("t1", [{ index: 0, id: "A" }]);
    setTab({ items: [host] });
    // The read's response settles the helper: trigger, answer, then await.
    const pending = ensureSpawnChanges(h.TAB, h.useStore.getState, machinery());
    expect(spawnReads().map(({ cmd }) => cmd.subagentId)).toEqual(["A"]);
    const read = spawnReads()[0]!;
    h.respond(h.TAB, read.cmd, { messages: childMessages() });
    expect(await pending).toBe(true);
    await h.flushMicrotasks();

    // The cache holds the child's edit and the receipt merge sees it.
    const map = collectSpawnChanges(
      h.useStore.getState().rpc[h.TAB]!.items,
      () => undefined,
      h.TAB,
    );
    expect(map.get("t1-call")).toEqual([
      expect.objectContaining({ spawnId: "A", toolCallId: "e1", fileIndex: 0, path: "src/child.ts" }),
    ]);

    // A repeat find: no second read, and the card keeps its ids (fresh array).
    h.sent.splice(0);
    expect(await ensureSpawnChanges(h.TAB, h.useStore.getState, machinery())).toBe(false);
    expect(spawnReads()).toEqual([]);
    const touched = h.useStore.getState().rpc[h.TAB]!.items[0] as ToolItem;
    expect(touched.taskSpawns).toEqual([{ index: 0, id: "A" }]);
    expect(touched.taskSpawns).not.toBe(host.taskSpawns);
  });

  it("fires one read per id and never re-issues while a read is in flight", async () => {
    setTab({ items: [task("t1", [{ index: 0, id: "A" }, { index: 1, id: "B" }])] });
    const first = ensureSpawnChanges(h.TAB, h.useStore.getState, machinery());
    // Concurrent trigger while the reads hang: nothing extra may be sent.
    const second = ensureSpawnChanges(h.TAB, h.useStore.getState, machinery());
    expect(spawnReads().map(({ cmd }) => cmd.subagentId).sort()).toEqual(["A", "B"]);
    for (const { cmd } of spawnReads()) h.respond(h.TAB, cmd, { messages: childMessages("src/read.ts") });
    await first;
    await second;
    h.sent.splice(0);
    await ensureSpawnChanges(h.TAB, h.useStore.getState, machinery());
    expect(spawnReads()).toEqual([]);
  });

  it("a rejected read stays main-only: no cache entries, no touch churn", async () => {
    const host = task("t1", [{ index: 0, id: "A" }]);
    setTab({ items: [host], subagentItems: {} });
    const pending = ensureSpawnChanges(h.TAB, h.useStore.getState, machinery());
    const read = spawnReads()[0]!;
    h.respond(h.TAB, read.cmd, "Unknown subagent or session file unavailable: A", false);
    await pending;
    await h.flushMicrotasks();
    expect(collectSpawnChanges(h.useStore.getState().rpc[h.TAB]!.items, () => undefined, h.TAB).size).toBe(0);
    // Settled: the unknown id never re-fans out on the next trigger.
    h.sent.splice(0);
    await ensureSpawnChanges(h.TAB, h.useStore.getState, machinery());
    expect(spawnReads()).toEqual([]);
  });

  it("defers an async-dispatched spawn while its job still runs, reads once terminal", async () => {
    setTab({
      items: [task("t1", [{ index: 0, id: "A" }], true)],
      asyncJobs: snapshot({ running: [job({ id: "A", agentId: "A", status: "running" })] }),
    });
    await ensureSpawnChanges(h.TAB, h.useStore.getState, machinery());
    expect(spawnReads()).toEqual([]);

    // The child's job turned terminal: its transcript is whole, so it reads now.
    setTab({
      items: [task("t1", [{ index: 0, id: "A" }], true)],
      asyncJobs: snapshot({ running: [], recent: [job({ id: "A", agentId: "A", status: "completed" })] }),
    });
    const pending = ensureSpawnChanges(h.TAB, h.useStore.getState, machinery());
    expect(spawnReads().map(({ cmd }) => cmd.subagentId)).toEqual(["A"]);
    for (const { cmd } of spawnReads()) h.respond(h.TAB, cmd, { messages: childMessages("src/read.ts") });
    expect(await pending).toBe(true);
  });

  it("defers an async spawn with no snapshot during the live turn; a finished row leaving the lists reads", async () => {
    // Mid-turn settle race: the bridge has not published yet — nothing proves
    // the child done, and a partial read would stick, so nothing reads.
    setTab({ status: "running", items: [task("t1", [{ index: 0, id: "A" }], true)] });
    await ensureSpawnChanges(h.TAB, h.useStore.getState, machinery());
    expect(spawnReads()).toEqual([]);

    // A terminal snapshot whose finished rows then evicted (recent cap): the
    // child cannot grow — the read lands.
    setTab({
      status: "ready",
      items: [task("t1", [{ index: 0, id: "A" }], true)],
      asyncJobs: snapshot({ running: [], recent: [] }),
    });
    const pending = ensureSpawnChanges(h.TAB, h.useStore.getState, machinery());
    expect(spawnReads().map(({ cmd }) => cmd.subagentId)).toEqual(["A"]);
    for (const { cmd } of spawnReads()) h.respond(h.TAB, cmd, { messages: childMessages("src/read.ts") });
    await pending;
  });

  it("an empty child transcript never settles: the next trigger retries and lands the run", async () => {
    // The async dispatch settles its card mid-registration, so a read that
    // races the child's first flushed message answers empty. Caching zero
    // would pin the undercount forever — the id stays uncached and retries.
    setTab({ status: "ready", asyncJobs: null, items: [task("t1", [{ index: 0, id: "A" }], true)] });
    const pending = ensureSpawnChanges(h.TAB, h.useStore.getState, machinery());
    for (const { cmd } of spawnReads()) h.respond(h.TAB, cmd, { messages: [] });
    await pending;
    expect(collectSpawnChanges(h.useStore.getState().rpc[h.TAB]!.items, () => undefined, h.TAB).size).toBe(0);
    // The child has flushed since: the retry reads and settles it.
    h.sent.splice(0);
    const retry = ensureSpawnChanges(h.TAB, h.useStore.getState, machinery());
    expect(spawnReads().map(({ cmd }) => cmd.subagentId)).toEqual(["A"]);
    for (const { cmd } of spawnReads()) h.respond(h.TAB, cmd, { messages: childMessages() });
    await retry;
    expect(
      collectSpawnChanges(h.useStore.getState().rpc[h.TAB]!.items, () => undefined, h.TAB).get("t1-call"),
    ).toEqual([expect.objectContaining({ spawnId: "A", path: "src/child.ts" })]);
  });

  it("a replayed async spawn on an idle tab with no snapshot ever published reads the persisted transcript", async () => {
    // Resumed session: the child's transcript file survived the reboot and
    // cannot grow; the successor's bridge never armed. Reading is what makes
    // the receipt count a resumed delegation at all.
    setTab({ status: "ready", asyncJobs: null, items: [task("t1", [{ index: 0, id: "A" }], true)] });
    const pending = ensureSpawnChanges(h.TAB, h.useStore.getState, machinery());
    expect(spawnReads().map(({ cmd }) => cmd.subagentId)).toEqual(["A"]);
    for (const { cmd } of spawnReads()) h.respond(h.TAB, cmd, { messages: childMessages() });
    await pending;
    expect(
      collectSpawnChanges(h.useStore.getState().rpc[h.TAB]!.items, () => undefined, h.TAB).get("t1-call"),
    ).toEqual([expect.objectContaining({ spawnId: "A", path: "src/child.ts" })]);
  });

  it("a buffer-sourced child counts once even after the card is touched", async () => {
    setTab({ items: [task("t1", [{ index: 0, id: "A" }])] });
    const pending = ensureSpawnChanges(h.TAB, h.useStore.getState, machinery());
    const read = spawnReads()[0]!;
    h.respond(h.TAB, read.cmd, { messages: childMessages() });
    await pending;
    await h.flushMicrotasks();
    // The opened subagent view's buffer streams the same edit: the settled
    // cache wins, so the child's lines never double.
    const buffered: RenderItem[] = [
      {
        kind: "tool",
        id: "ce1",
        toolCallId: "e1",
        name: "edit",
        args: {},
        status: "done",
        path: "src/child.ts",
        diff: [{ kind: "add", lineNum: 1, text: "x" }, { kind: "del", lineNum: 2, text: "y" }],
      },
    ];
    const map = collectSpawnChanges(
      h.useStore.getState().rpc[h.TAB]!.items,
      () => buffered,
      h.TAB,
    );
    expect(map.get("t1-call")).toHaveLength(1);
  });
});
