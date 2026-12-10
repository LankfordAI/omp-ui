import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ASYNC_JOBS_COMMAND,
  ASYNC_JOBS_STATUS_KEY,
  parseAsyncJobsSnapshot,
  type AsyncJobsSnapshot,
} from "./async-jobs";
import { asyncJobsExtensionPath, writeAsyncJobsExtension } from "./async-jobs-extension";
import { transpileGeneratedExtension, typecheckGeneratedExtension } from "./generated-extension-test-utils";

// The generated source lowers node-builtin imports to require() in CJS form,
// so the harness serves them exactly like session-spend-extension.test.ts.
const nodeRequire = createRequire(import.meta.url);
const dirs: string[] = [];

function tempLineage(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-async-jobs-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.useRealTimers();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** The fake root's job surface, all optional — absence is the degradation case. */
interface FakeJobApi {
  getAsyncJobTree?: (options: { recentLimit: number }) => unknown;
  getAsyncJobSnapshot?: (options: { recentLimit: number }) => unknown;
  inspectAsyncJob?: (id: string) => unknown;
  cancelAsyncJob?: (id: string) => unknown;
  /** omp's session-held job manager; a plain prototype value like omp's field. */
  asyncJobManager?: unknown;
}

interface FakeRoot {
  prompt(): Promise<void>;
  dispose(): void;
}

interface JobsHarness {
  FakeAgentSession: new () => FakeRoot;
  published: AsyncJobsSnapshot[];
  arm(): Promise<void>;
  invoke(args: string): Promise<void>;
  latest(): AsyncJobsSnapshot;
}

function executableExtension(api: FakeJobApi): JobsHarness {
  class FakeAgentSession {
    promptCalls = 0;
    disposeCalls = 0;
    async prompt(): Promise<void> {
      this.promptCalls += 1;
    }
    dispose(): void {
      this.disposeCalls += 1;
    }
  }
  Object.assign(FakeAgentSession.prototype, api);

  const file = writeAsyncJobsExtension(tempLineage());
  const source = fs.readFileSync(file, "utf8");
  const output = transpileGeneratedExtension(source, "cjs");
  const loaded = { exports: {} as { default?: (extensionApi: unknown) => void } };
  Function("module", "exports", "require", output)(loaded, loaded.exports, nodeRequire);
  const factory = loaded.exports.default;
  if (!factory) throw new Error("generated extension has no default factory");

  let handler:
    | ((args: string, ctx: { ui: { setStatus: (key: string, text: string | undefined) => void } }) => Promise<void>)
    | undefined;
  const published: AsyncJobsSnapshot[] = [];
  factory({
    pi: { AgentSession: FakeAgentSession },
    registerCommand: (name: string, options: { handler: typeof handler }): void => {
      expect(name).toBe(ASYNC_JOBS_COMMAND);
      handler = options.handler;
    },
  });

  const invoke = async (args: string): Promise<void> => {
    if (!handler) throw new Error("generated extension did not register its command");
    await handler(args, {
      ui: {
        setStatus: (key, text): void => {
          expect(key).toBe(ASYNC_JOBS_STATUS_KEY);
          const parsed = parseAsyncJobsSnapshot(text);
          if (parsed !== null) published.push(parsed);
        },
      },
    });
  };
  return {
    FakeAgentSession,
    published,
    arm: (): Promise<void> => invoke(""),
    invoke,
    latest: (): AsyncJobsSnapshot => {
      const value = published.at(-1);
      if (!value) throw new Error("generated extension published no snapshot");
      return value;
    },
  };
}

function rawJob(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "bg_1",
    type: "bash",
    status: "running",
    label: "sleep 30",
    command: "sleep 30",
    startTime: 1_000,
    ...overrides,
  };
}

/** A valid live widget view as omp's inspectAsyncJob returns it. */
function liveView(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    state: "live",
    title: "Migration",
    updatedAt: 5,
    headline: { text: "412", label: "files", trend: { text: "+12", tone: "good" } },
    stage: null,
    blocks: [{ kind: "text", text: "halfway" }],
    ...overrides,
  };
}

/** Binds the prompt hook's root: the first prompt captures the session. */
async function bindRoot(harness: JobsHarness): Promise<FakeRoot> {
  const session = new harness.FakeAgentSession();
  await session.prompt();
  return session;
}

describe("writeAsyncJobsExtension", () => {
  it("writes the file beside the lineage dir and interpolates the wire constants", () => {
    const dir = tempLineage();
    const file = writeAsyncJobsExtension(dir);
    expect(file).toBe(asyncJobsExtensionPath(dir));
    const source = fs.readFileSync(file, "utf8");
    expect(source).toContain(`"${ASYNC_JOBS_STATUS_KEY}"`);
    expect(source).toContain(`"${ASYNC_JOBS_COMMAND}"`);
    expect(source).toContain("const POLL_MS = 1500;");
    expect(source).toContain("const BYTE_LIMIT = 262144;");
    typecheckGeneratedExtension(file);
  });

  it("the arm publishes the job with inspect details after the root bound", async () => {
    const harness = executableExtension({
      getAsyncJobSnapshot: ({ recentLimit }) => ({
        running: [rawJob()],
        recent: recentLimit > 0 ? [rawJob({ id: "bg_0", status: "completed", endTime: 2_000 })] : [],
        delivery: null,
      }),
      inspectAsyncJob: (id: string) =>
        id === "bg_1"
          ? { command: "sleep 30", cwd: "/tmp/scratch", pids: [4242], exitCode: null, output: "hi" }
          : undefined,
      cancelAsyncJob: () => true,
    });
    await bindRoot(harness);
    await harness.arm();
    const snapshot = harness.latest();
    expect(snapshot.available).toBe(true);
    expect(snapshot.canInspect).toBe(true);
    expect(snapshot.canCancel).toBe(true);
    expect(snapshot.running[0]).toMatchObject({
      id: "bg_1",
      type: "bash",
      status: "running",
      command: "sleep 30",
      cwd: "/tmp/scratch",
      pids: [4242],
      exitCode: null,
      outputTail: "hi",
    });
    expect(snapshot.recent[0]?.status).toBe("completed");
    expect(snapshot.result).toBeNull();
  });

  it("publishes the last 2000 chars of the output, ANSI stripped, newlines kept", async () => {
    const long = "x".repeat(4_990) + "\u001b[31m" + "tail\nend";
    const harness = executableExtension({
      getAsyncJobSnapshot: () => ({ running: [rawJob()], recent: [], delivery: null }),
      inspectAsyncJob: () => ({ output: long }),
      cancelAsyncJob: () => true,
    });
    await bindRoot(harness);
    await harness.arm();
    const job = harness.latest().running[0]!;
    expect(job.outputTail).toHaveLength(2_000);
    expect(job.outputTail.endsWith("tail\nend")).toBe(true);
    expect(job.outputTail).not.toContain("\u001b");
    expect(job.outputTruncated).toBe(true);
  });

  it("an unchanged poll publishes nothing; changed output publishes revision + 1", async () => {
    vi.useFakeTimers();
    let output = "first";
    const harness = executableExtension({
      getAsyncJobSnapshot: () => ({ running: [rawJob()], recent: [], delivery: null }),
      inspectAsyncJob: () => ({ output }),
      cancelAsyncJob: () => true,
    });
    await bindRoot(harness);
    await harness.arm();
    expect(harness.published).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(4_500);
    expect(harness.published).toHaveLength(1);
    output = "second";
    // An unchanged digest idles the chain to the 10s cadence; the next tick
    // (t=11500) picks the change up — the settle a quiet session accepts.
    await vi.advanceTimersByTimeAsync(5_500); // t=10000: the idle arm is at t=11500
    expect(harness.published).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(harness.published).toHaveLength(2);
    expect(harness.published[1]?.revision).toBe(2);
    expect(harness.published[1]?.running[0]?.outputTail).toBe("second");
  });

  it("an oversized snapshot falls to the short tail, then to unavailable", async () => {
    const wide = executableExtension({
      getAsyncJobSnapshot: () => ({
        running: Array.from({ length: 150 }, (_, i) => rawJob({ id: `bg_${i}`, startTime: 1_000 + i })),
        recent: [],
        delivery: null,
      }),
      inspectAsyncJob: () => ({ output: "y".repeat(5_000) }),
      cancelAsyncJob: () => true,
    });
    await bindRoot(wide);
    await wide.arm();
    const short = wide.latest();
    expect(short.available).toBe(true);
    expect(short.running).toHaveLength(150);
    expect(short.running[0]?.outputTail).toHaveLength(200);
    // Past even the empty-tail rung: no job is ever published in half.
    const huge = executableExtension({
      getAsyncJobSnapshot: () => ({
        running: Array.from({ length: 200 }, (_, i) =>
          rawJob({ id: `bg_${i}`, startTime: 1_000 + i, label: "l".repeat(512), command: "c".repeat(1_024) }),
        ),
        recent: [],
        delivery: null,
      }),
    });
    await bindRoot(huge);
    await huge.arm();
    expect(huge.latest().available).toBe(false);
    expect(huge.latest().unavailable).toContain("262144 bytes");
  });

  it("without getAsyncJobSnapshot the snapshot is unavailable with the reason", async () => {
    const harness = executableExtension({});
    await bindRoot(harness);
    await harness.arm();
    expect(harness.latest().available).toBe(false);
    expect(harness.latest().unavailable).toContain("no background-job API");
  });

  it("prefers getAsyncJobTree over the owner-scoped snapshot when both exist", async () => {
    const calls = { tree: 0, flat: 0 };
    const harness = executableExtension({
      getAsyncJobTree: () => {
        calls.tree += 1;
        return {
          running: [rawJob(), rawJob({ id: "bg_5", ownerId: "a-1" })],
          recent: [],
          rootId: "root",
          agents: [{ id: "a-1", parentId: "root" }],
        };
      },
      getAsyncJobSnapshot: () => {
        calls.flat += 1;
        return { running: [], recent: [], delivery: null };
      },
    });
    await bindRoot(harness);
    await harness.arm();
    const snapshot = harness.latest();
    expect(calls).toEqual({ tree: 1, flat: 0 });
    expect(snapshot.rootId).toBe("root");
    expect(snapshot.agents).toEqual([{ id: "a-1", parentId: "root" }]);
    expect(snapshot.running.map((job) => job.ownerId)).toEqual([null, "a-1"]);
  });

  it("keeps the flat shape when the tree publishes no agents", async () => {
    const harness = executableExtension({
      getAsyncJobTree: () => ({ running: [rawJob()], recent: [], rootId: null, agents: [] }),
    });
    await bindRoot(harness);
    await harness.arm();
    const snapshot = harness.latest();
    expect(snapshot.available).toBe(true);
    expect(snapshot.rootId).toBeNull();
    expect(snapshot.agents).toEqual([]);
  });

  it("names getAsyncJobTree when only the tree method throws", async () => {
    const harness = executableExtension({
      getAsyncJobTree: () => {
        throw new Error("boom");
      },
      getAsyncJobSnapshot: () => ({ running: [rawJob()], recent: [], delivery: null }),
    });
    await bindRoot(harness);
    await harness.arm();
    expect(harness.latest().available).toBe(false);
    expect(harness.latest().unavailable).toContain("getAsyncJobTree failed");
  });

  it("drops malformed tree agents but keeps the well-formed rows", async () => {
    const harness = executableExtension({
      getAsyncJobTree: () => ({
        running: [rawJob()],
        recent: [],
        rootId: "root",
        agents: [{ id: "", parentId: null }, { id: "a-1" }, 7, { id: "a-2", parentId: null }],
      }),
    });
    await bindRoot(harness);
    await harness.arm();
    // The empty id and the bare number drop; a missing parentId reads null —
    // the bridge cleans toward the parser's shape, which then validates it.
    expect(harness.latest().agents).toEqual([
      { id: "a-1", parentId: null },
      { id: "a-2", parentId: null },
    ]);
  });

  it("before any prompt the snapshot reports no bound session", async () => {
    const harness = executableExtension({
      getAsyncJobSnapshot: () => ({ running: [], recent: [], delivery: null }),
    });
    await harness.arm();
    expect(harness.latest().available).toBe(false);
    expect(harness.latest().unavailable).toContain("no omp session has prompted yet");
  });

  it("without inspectAsyncJob the flags clear and detail fields stay null", async () => {
    const harness = executableExtension({
      getAsyncJobSnapshot: () => ({ running: [rawJob()], recent: [], delivery: null }),
      cancelAsyncJob: () => true,
    });
    await bindRoot(harness);
    await harness.arm();
    const snapshot = harness.latest();
    expect(snapshot.canInspect).toBe(false);
    expect(snapshot.running[0]).toMatchObject({
      command: "sleep 30",
      cwd: null,
      pids: [],
      exitCode: null,
      outputTail: "",
    });
  });

  it("without cancelAsyncJob kill reports ok:false and a hint", async () => {
    const harness = executableExtension({
      getAsyncJobSnapshot: () => ({ running: [rawJob()], recent: [], delivery: null }),
    });
    await bindRoot(harness);
    await harness.arm();
    const processKey = harness.latest().processKey;
    await harness.invoke(
      `kill ${JSON.stringify({ requestId: "r1", processKey, jobId: "bg_1", startTime: 1_000 })}`,
    );
    const result = harness.latest().result!;
    expect(result).toMatchObject({ requestId: "r1", ok: false, cancelled: [] });
    expect(result.text).toContain("18.4.9");
  });

  it("kill cancels the job and publishes the matching result", async () => {
    const cancelled: string[] = [];
    const harness = executableExtension({
      getAsyncJobSnapshot: () => ({ running: [rawJob()], recent: [], delivery: null }),
      inspectAsyncJob: () => ({ command: "sleep 30", cwd: "/tmp/scratch", pids: [4242] }),
      cancelAsyncJob: (id: string) => {
        cancelled.push(id);
        return true;
      },
    });
    await bindRoot(harness);
    await harness.arm();
    const processKey = harness.latest().processKey;
    await harness.invoke(
      `kill ${JSON.stringify({ requestId: "r7", processKey, jobId: "bg_1", startTime: 1_000 })}`,
    );
    expect(cancelled).toEqual(["bg_1"]);
    expect(harness.latest().result).toEqual({
      requestId: "r7",
      ok: true,
      cancelled: ["bg_1"],
      text: "Cancelled background job bg_1.",
    });
  });

  it("a foreign processKey never cancels anything", async () => {
    const cancelled: string[] = [];
    const harness = executableExtension({
      getAsyncJobSnapshot: () => ({ running: [rawJob()], recent: [], delivery: null }),
      cancelAsyncJob: (id: string) => {
        cancelled.push(id);
        return true;
      },
    });
    await bindRoot(harness);
    await harness.arm();
    await harness.invoke(
      `kill ${JSON.stringify({ requestId: "r1", processKey: "omp-ui-other-key", jobId: "bg_1", startTime: 1_000 })}`,
    );
    expect(cancelled).toEqual([]);
    expect(harness.latest().result?.ok).toBe(false);
  });

  it("a startTime mismatch never cancels a reused bg_N", async () => {
    const cancelled: string[] = [];
    const harness = executableExtension({
      getAsyncJobSnapshot: () => ({ running: [rawJob()], recent: [], delivery: null }),
      cancelAsyncJob: (id: string) => {
        cancelled.push(id);
        return true;
      },
    });
    await bindRoot(harness);
    await harness.arm();
    const processKey = harness.latest().processKey;
    await harness.invoke(
      `kill ${JSON.stringify({ requestId: "r1", processKey, jobId: "bg_1", startTime: 999_999 })}`,
    );
    expect(cancelled).toEqual([]);
    const result = harness.latest().result!;
    expect(result.ok).toBe(false);
    expect(result.text).toContain("a newer job now uses that id");
  });

  it("kill all cancels running jobs only", async () => {
    const cancelled: string[] = [];
    const harness = executableExtension({
      getAsyncJobSnapshot: () => ({
        running: [rawJob(), rawJob({ id: "bg_2", startTime: 1_500 })],
        recent: [rawJob({ id: "bg_9", status: "completed", endTime: 2_000 })],
        delivery: null,
      }),
      cancelAsyncJob: (id: string) => {
        cancelled.push(id);
        return true;
      },
    });
    await bindRoot(harness);
    await harness.arm();
    const processKey = harness.latest().processKey;
    await harness.invoke(
      `kill ${JSON.stringify({ requestId: "r1", processKey, jobId: null, startTime: null })}`,
    );
    expect(cancelled).toEqual(["bg_1", "bg_2"]);
    const result = harness.latest().result!;
    expect(result).toMatchObject({ requestId: "r1", ok: true, cancelled: ["bg_1", "bg_2"] });
    expect(result.text).toContain("2 background jobs");
  });

  it("kill of a job that already finished reports it", async () => {
    const cancelled: string[] = [];
    const harness = executableExtension({
      getAsyncJobSnapshot: () => ({ running: [rawJob()], recent: [], delivery: null }),
      cancelAsyncJob: (id: string) => {
        cancelled.push(id);
        return true;
      },
    });
    await bindRoot(harness);
    await harness.arm();
    const processKey = harness.latest().processKey;
    await harness.invoke(
      `kill ${JSON.stringify({ requestId: "r1", processKey, jobId: "bg_5", startTime: 1_000 })}`,
    );
    expect(cancelled).toEqual([]);
    expect(harness.latest().result?.text).toContain('No running background job with id "bg_5"');
  });

  // Issue #1077: cancelAsyncJob is root-owner-only; a subagent-owned row goes
  // through the manager's owner-guarded cancel with that job's own owner.
  /** A tree with a root bash job, a task row for agent a-1, and a-1's own bash. */
  function nestedHarness(
    api: { managerCancel?: unknown; cancelAsyncJob?: (id: string) => boolean },
  ): JobsHarness {
    return executableExtension({
      getAsyncJobTree: () => ({
        running: [
          rawJob({ id: "Probe0", type: "task", agentId: "Probe0", ownerId: "root" }),
          rawJob({ id: "bg_1", ownerId: "Probe0", command: "sleep 600", startTime: 2_000 }),
        ],
        recent: [],
        rootId: "root",
        agents: [{ id: "Probe0", parentId: "root" }],
      }),
      cancelAsyncJob: api.cancelAsyncJob ?? (() => false),
      asyncJobManager:
        api.managerCancel === undefined
          ? { getJob: () => null }
          : { getJob: () => null, cancel: api.managerCancel },
    });
  }

  it("v5 publishes canCancelNested from the manager's cancel presence", async () => {
    const withCancel = nestedHarness({ managerCancel: () => true });
    await bindRoot(withCancel);
    await withCancel.arm();
    expect(withCancel.latest().canCancel).toBe(true);
    expect(withCancel.latest().canCancelNested).toBe(true);

    const withoutCancel = nestedHarness({});
    await bindRoot(withoutCancel);
    await withoutCancel.arm();
    expect(withoutCancel.latest().canCancelNested).toBe(false);
  });

  it("a nested kill goes through the manager cancel with the job's own owner", async () => {
    const calls: Array<{ id: string; ownerId: unknown }> = [];
    const harness = nestedHarness({
      managerCancel: (id: string, options: { ownerId: string }) => {
        calls.push({ id, ownerId: options.ownerId });
        return true;
      },
    });
    await bindRoot(harness);
    await harness.arm();
    const processKey = harness.latest().processKey;
    await harness.invoke(
      `kill ${JSON.stringify({ requestId: "n1", processKey, jobId: "bg_1", startTime: 2_000 })}`,
    );
    expect(calls).toEqual([{ id: "bg_1", ownerId: "Probe0" }]);
    expect(harness.latest().result).toEqual({
      requestId: "n1",
      ok: true,
      cancelled: ["bg_1"],
      text: "Cancelled background job bg_1.",
    });
  });

  it("a nested kill with no owner-scoped cancel route fails honestly and touches nothing", async () => {
    const asRoot: string[] = [];
    const harness = nestedHarness({
      cancelAsyncJob: (id: string) => {
        asRoot.push(id);
        return true;
      },
    });
    await bindRoot(harness);
    await harness.arm();
    const processKey = harness.latest().processKey;
    await harness.invoke(
      `kill ${JSON.stringify({ requestId: "n2", processKey, jobId: "bg_1", startTime: 2_000 })}`,
    );
    // The root verb is never aimed at a job the root cannot cancel, and the
    // owning task job is untouched.
    expect(asRoot).toEqual([]);
    const result = harness.latest().result!;
    expect(result.ok).toBe(false);
    expect(result.cancelled).toEqual([]);
    expect(result.text).toContain("belongs to a subagent");
  });

  it("kill all orders a grandchild before its nested owner before the root task", async () => {
    // Three levels: root -> Probe0 (task) -> deep (task) -> bg_9 (bash). The
    // two-level root-vs-nested split would put both tasks ahead of bg_9 and
    // could reap it under an owner; depth ordering must cancel bg_9, then the
    // nested task, then anything shallower.
    const asRoot: string[] = [];
    const nestedCalls: string[] = [];
    const harness = executableExtension({
      getAsyncJobTree: () => ({
        running: [
          rawJob({ id: "Probe0", type: "task", agentId: "Probe0", ownerId: "root" }),
          rawJob({ id: "deep", type: "task", agentId: "deep", ownerId: "Probe0", startTime: 3_000 }),
          rawJob({ id: "bg_9", ownerId: "deep", command: "sleep 900", startTime: 4_000 }),
        ],
        recent: [],
        rootId: "root",
        agents: [
          { id: "Probe0", parentId: "root" },
          { id: "deep", parentId: "Probe0" },
        ],
      }),
      cancelAsyncJob: (id: string) => {
        asRoot.push(id);
        return true;
      },
      asyncJobManager: {
        getJob: () => null,
        cancel: (id: string) => {
          nestedCalls.push(id);
          return true;
        },
      },
    });
    await bindRoot(harness);
    await harness.arm();
    const processKey = harness.latest().processKey;
    await harness.invoke(
      `kill ${JSON.stringify({ requestId: "d1", processKey, jobId: null, startTime: null })}`,
    );
    expect(nestedCalls).toEqual(["bg_9", "deep"]);
    expect(asRoot).toEqual(["Probe0"]);
    const result = harness.latest().result!;
    expect(result).toMatchObject({ requestId: "d1", ok: true });
    expect(result.cancelled).toEqual(["bg_9", "deep", "Probe0"]);
  });

  it("kill all cancels nested jobs before their owning task row", async () => {
    const asRoot: string[] = [];
    const nestedCalls: string[] = [];
    const harness = nestedHarness({
      cancelAsyncJob: (id: string) => {
        asRoot.push(id);
        return true;
      },
      managerCancel: (id: string) => {
        nestedCalls.push(id);
        return true;
      },
    });
    await bindRoot(harness);
    await harness.arm();
    const processKey = harness.latest().processKey;
    await harness.invoke(
      `kill ${JSON.stringify({ requestId: "n3", processKey, jobId: null, startTime: null })}`,
    );
    expect(nestedCalls).toEqual(["bg_1"]);
    expect(asRoot).toEqual(["Probe0"]);
    const result = harness.latest().result!;
    expect(result).toMatchObject({ requestId: "n3", ok: true });
    // Both rows report their own cancellation; the nested order is the gate.
    expect(result.cancelled).toEqual(["bg_1", "Probe0"]);
  });

  it("a root-owned kill on the tree path still rides cancelAsyncJob", async () => {
    const asRoot: string[] = [];
    const harness = nestedHarness({
      cancelAsyncJob: (id: string) => {
        asRoot.push(id);
        return true;
      },
      managerCancel: () => true,
    });
    await bindRoot(harness);
    await harness.arm();
    const processKey = harness.latest().processKey;
    await harness.invoke(
      `kill ${JSON.stringify({ requestId: "n4", processKey, jobId: "Probe0", startTime: 1_000 })}`,
    );
    expect(asRoot).toEqual(["Probe0"]);
    expect(harness.latest().result?.ok).toBe(true);
  });

  it("unsupported or malformed args throw instead of faking a result", async () => {
    const harness = executableExtension({
      getAsyncJobSnapshot: () => ({ running: [], recent: [], delivery: null }),
      cancelAsyncJob: () => true,
    });
    await bindRoot(harness);
    await expect(harness.invoke("list")).rejects.toThrow("unsupported command args");
    await expect(harness.invoke("kill not-json")).rejects.toThrow("malformed kill request");
    await expect(
      harness.invoke(
        `kill ${JSON.stringify({ requestId: "r", processKey: "k", jobId: "bg_1", startTime: "nope" })}`,
      ),
    ).rejects.toThrow("malformed kill request");
  });

  it("disposing the root session stops the poll", async () => {
    vi.useFakeTimers();
    let output = "one";
    const harness = executableExtension({
      getAsyncJobSnapshot: () => ({ running: [rawJob()], recent: [], delivery: null }),
      inspectAsyncJob: () => ({ output }),
      cancelAsyncJob: () => true,
    });
    const session = await bindRoot(harness);
    await harness.arm();
    expect(harness.published).toHaveLength(1);
    session.dispose();
    output = "two";
    await vi.advanceTimersByTimeAsync(4_500);
    expect(harness.published).toHaveLength(1);
  });

  it("publishes inspectAsyncJob's live widget reduced to the wire shape", async () => {
    const cell = "w".repeat(300);
    const harness = executableExtension({
      getAsyncJobSnapshot: () => ({ running: [rawJob()], recent: [], delivery: null }),
      inspectAsyncJob: () => ({
        output: "",
        widget: liveView({
          blocks: [
            { kind: "pie", label: "slices", values: [1, 2] },
            {
              kind: "spark",
              label: "\u001b[32mrate\u001b[0m",
              values: [1, 2, 3],
              tips: ["a", "b", "c"],
              min: 0,
              max: 4,
              last: "3/s",
            },
            { kind: "grid", label: "cells", items: [{ label: "long", text: cell }] },
            { kind: "meter", label: "done", value: 0.5, text: "50%" },
            { kind: "stat", items: [{ label: "errors", text: "0" }] },
            { kind: "text", text: "dropped by the four-block cap" },
          ],
        }),
      }),
      cancelAsyncJob: () => true,
    });
    await bindRoot(harness);
    await harness.arm();
    // The harness keeps only snapshots parseAsyncJobsSnapshot accepts.
    expect(harness.published).toHaveLength(1);
    const widget = harness.latest().running[0]!.widget!;
    expect(widget.blocks.map((b) => b.kind)).toEqual(["spark", "grid", "meter", "stat"]);
    const spark = widget.blocks[0] as unknown as Record<string, unknown>;
    expect(spark).not.toHaveProperty("tips");
    expect(spark.label).toBe("rate");
    const grid = widget.blocks[1] as unknown as { items: { text: string }[] };
    expect(grid.items[0]!.text).toHaveLength(200);
    expect(grid.items[0]!.text.endsWith("\u2026")).toBe(true);
  });

  it.each(["authoring", "fallback"])("an %s view publishes a null widget", async (state) => {
    const harness = executableExtension({
      getAsyncJobSnapshot: () => ({ running: [rawJob()], recent: [], delivery: null }),
      inspectAsyncJob: () => ({ output: "", widget: liveView({ state }) }),
      cancelAsyncJob: () => true,
    });
    await bindRoot(harness);
    await harness.arm();
    expect(harness.latest().running[0]!.widget).toBeNull();
  });

  describe("reads a running task job's completion estimate and stage from the job manager", () => {
    const managed = {
      id: "bg_1",
      type: "task",
      agentId: "A",
      latestDetails: {
        progress: [
          { id: "B", completionPercent: 10 },
          { id: "A", completionPercent: 41.6, stage: "  writing\n tests " },
        ],
      },
    };

    async function publishWith(status: string, asyncJobManager: unknown): Promise<AsyncJobsSnapshot> {
      const job = rawJob({ type: "task", status, ...(status === "running" ? {} : { endTime: 2_000 }) });
      const harness = executableExtension({
        getAsyncJobSnapshot: () => ({
          running: status === "running" ? [job] : [],
          recent: status === "running" ? [] : [job],
          delivery: null,
        }),
        inspectAsyncJob: () => ({ output: "" }),
        cancelAsyncJob: () => true,
        ...(asyncJobManager === undefined ? {} : { asyncJobManager }),
      });
      await bindRoot(harness);
      await harness.arm();
      return harness.latest();
    }

    it("a running job reads its own agent's entry", async () => {
      const job = (await publishWith("running", { getJob: () => managed })).running[0]!;
      expect(job.completionPercent).toBe(42);
      expect(job.stage).toBe("writing tests");
    });

    it("a finished job reads null", async () => {
      const job = (await publishWith("completed", { getJob: () => managed })).recent[0]!;
      expect(job.completionPercent).toBeNull();
      expect(job.stage).toBeNull();
    });

    it("no asyncJobManager reads null", async () => {
      const job = (await publishWith("running", undefined)).running[0]!;
      expect(job.completionPercent).toBeNull();
      expect(job.stage).toBeNull();
    });

    it("a throwing getJob reads null and the snapshot stays available", async () => {
      const snapshot = await publishWith("running", {
        getJob: () => {
          throw new Error("boom");
        },
      });
      expect(snapshot.available).toBe(true);
      expect(snapshot.running[0]!.completionPercent).toBeNull();
      expect(snapshot.running[0]!.stage).toBeNull();
    });
  });

  it("asks the manager's widget view only when inspect has no widget key", async () => {
    let views = 0;
    let inspectHasKey = true;
    const harness = executableExtension({
      getAsyncJobSnapshot: () => ({ running: [rawJob()], recent: [], delivery: null }),
      inspectAsyncJob: () => (inspectHasKey ? { output: "", widget: undefined } : { output: "" }),
      cancelAsyncJob: () => true,
      asyncJobManager: {
        getJob: (id: string) => ({ id, type: "bash" }),
        widgets: {
          view: () => {
            views += 1;
            return liveView();
          },
        },
      },
    });
    await bindRoot(harness);
    await harness.arm();
    await harness.arm();
    expect(views).toBe(0);
    expect(harness.latest().running[0]!.widget).toBeNull();
    inspectHasKey = false;
    await harness.arm();
    expect(views).toBe(1);
    await harness.arm();
    expect(views).toBe(2);
    expect(harness.latest().running[0]!.widget?.title).toBe("Migration");
  });

  it("an oversized snapshot drops widgets before giving up", async () => {
    const grid = {
      kind: "grid",
      label: "cells",
      items: Array.from({ length: 48 }, (_, i) => ({ label: `c${i}`, text: "z".repeat(200) })),
    };
    const harness = executableExtension({
      getAsyncJobSnapshot: () => ({
        running: Array.from({ length: 8 }, (_, i) => rawJob({ id: `bg_${i}`, type: "task", startTime: 1_000 + i })),
        recent: [],
        delivery: null,
      }),
      inspectAsyncJob: () => ({ output: "", widget: liveView({ blocks: [grid, grid, grid, grid] }) }),
      cancelAsyncJob: () => true,
      asyncJobManager: {
        getJob: (id: string) => ({
          id,
          type: "task",
          agentId: "A",
          latestDetails: { progress: [{ id: "A", completionPercent: 30 }] },
        }),
      },
    });
    await bindRoot(harness);
    await harness.arm();
    const snapshot = harness.latest();
    expect(snapshot.available).toBe(true);
    expect(snapshot.running).toHaveLength(8);
    for (const job of snapshot.running) {
      expect(job.widget).toBeNull();
      expect(job.completionPercent).toBe(30);
    }
  });

  it("publishes omp's intent and caption cleaned and clipped; absent keys publish null", async () => {
    const harness = executableExtension({
      getAsyncJobSnapshot: () => ({
        running: [
          rawJob({ intent: "  Run \u001b[1mthe suite\u001b[0m ", caption: "c".repeat(600) }),
          rawJob({ id: "bg_2", intent: "", caption: undefined }),
          rawJob({ id: "bg_3" }),
        ],
        recent: [],
        delivery: null,
      }),
      inspectAsyncJob: () => ({ output: "" }),
    });
    await bindRoot(harness);
    await harness.arm();
    const [first, second, third] = harness.latest().running;
    expect(first).toMatchObject({ intent: "Run the suite", label: "sleep 30" });
    expect(first!.caption).toBe("c".repeat(511) + "\u2026");
    expect(second).toMatchObject({ intent: null, caption: null });
    expect(third).toMatchObject({ intent: null, caption: null });
  });

  it("an oversized snapshot drops captions before the job list", async () => {
    const harness = executableExtension({
      getAsyncJobSnapshot: () => ({
        running: Array.from({ length: 600 }, (_, i) =>
          rawJob({ id: `bg_${i}`, startTime: 1_000 + i, intent: "purpose", caption: "k".repeat(512) }),
        ),
        recent: [],
        delivery: null,
      }),
      inspectAsyncJob: () => ({ output: "" }),
    });
    await bindRoot(harness);
    await harness.arm();
    const snapshot = harness.latest();
    expect(snapshot.available).toBe(true);
    expect(snapshot.running).toHaveLength(600);
    for (const job of snapshot.running) expect(job).toMatchObject({ intent: "purpose", caption: null });
  });
});

/** Redirect tailing (issue #1154): the bridge tails a detected literal
 *  redirect target when omp captured nothing. POSIX-only: the gate, the O_NOFOLLOW
 *  probe, and mkfifo all assume a POSIX host. */
describe.skipIf(process.platform === "win32")("async-jobs redirect tail (issue #1154)", () => {
  const tails: string[] = [];

  /** A temp dir whose removal is registered with the outer afterEach. */
  function tailDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-tail-"));
    tails.push(dir);
    return dir;
  }

  afterEach(() => {
    for (const dir of tails.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  /** Binds a root with one silent bash job redirecting to `command`'s target. */
  async function tailHarness(options: {
    command: string;
    cwd?: string | null;
    output?: string;
    job?: Record<string, unknown>;
    api?: FakeJobApi;
  }): Promise<JobsHarness> {
    const harness = executableExtension(
      options.api ?? {
        getAsyncJobSnapshot: () => ({
          running: [rawJob(options.job ?? {})],
          recent: [],
          delivery: null,
        }),
        inspectAsyncJob: () => ({
          command: options.command,
          cwd: options.cwd === undefined || options.cwd === null ? "" : options.cwd,
          output: options.output ?? "",
        }),
      },
    );
    await bindRoot(harness);
    await harness.arm();
    return harness;
  }

  it("recognizes the motivating form and tails the growing file", async () => {
    const dir = tailDir();
    const file = path.join(dir, "smoke.log");
    fs.writeFileSync(file, "line one\n");
    const harness = await tailHarness({ command: `npm run smoke > ${file} 2>&1` });
    const job = harness.latest().running[0]!;
    expect(job.outputFile).toBe(file);
    expect(job.outputTail).toBe("line one\n");
    expect(job.outputTruncated).toBe(false);
  });

  it("accepts append, &>, quoted and escaped targets, and numeric filenames", async () => {
    const dir = tailDir();
    const plain = path.join(dir, "a.log");
    const numeric = path.join(dir, "2026.log");
    // The shell creates the target at exec time; a probed job's file exists.
    fs.writeFileSync(plain, "1\n");
    fs.writeFileSync(numeric, "n\n");
    for (const [command, target] of [
      [`sleep 1 > ${plain}`, plain],
      [`sleep 1 >> ${plain}`, plain],
      [`sleep 1 &> ${plain}`, plain],
      [`sleep 1 > '${plain}'`, plain],
      [`sleep 1 > "${plain}"`, plain],
      [`sleep 1 > ${path.join(dir, "a\\ b.log")}`, path.join(dir, "a b.log")],
      [`sleep 1 > ${numeric}`, numeric],
    ] as Array<[string, string]>) {
      if (command.includes("a\\ b")) fs.writeFileSync(path.join(dir, "a b.log"), "sp\n");
      const harness = await tailHarness({ command });
      expect(harness.latest().running[0]!.outputFile, command).toBe(target);
    }
  });

  it.each([
    ["a compound command", `sleep 1 > /tmp/a.log && sleep 2`],
    ["a pipeline", `sleep 1 | tee /tmp/a.log > /tmp/b.log`],
    ["two destinations", `sleep 1 > /tmp/a.log 2> /tmp/b.log`],
    ["a here-document", `cat <<EOF > /tmp/a.log\nhi\nEOF`],
    ["an input redirect", `cmd < /tmp/in > /tmp/a.log`],
    ["a variable target", "sleep 1 > $LOG"],
    ["a glob target", "sleep 1 > /tmp/*.log"],
    ["a tilde target", "sleep 1 > ~/a.log"],
    ["a command substitution", "sleep 1 > $(echo /tmp/a.log)"],
    ["a quoted operator", `awk '{print > "/tmp/a.log"}' data`],
    ["a comment redirect", `sleep 600 # > /tmp/a.log`],
    ["backgrounding", `sleep 1 > /tmp/a.log &`],
    ["descriptor duplication only", "sleep 1 2>&1"],
    ["no redirect at all", "sleep 30"],
  ])("declines %s wholesale", async (_name, command) => {
    const harness = await tailHarness({ command });
    const job = harness.latest().running[0]!;
    expect(job.outputFile).toBeNull();
    expect(job.outputTail).toBe("");
  });

  it("declines a relative target when the inspected cwd is null", async () => {
    const harness = await tailHarness({ command: "sleep 1 > out.log", cwd: null });
    expect(harness.latest().running[0]!.outputFile).toBeNull();
  });

  it("resolves a relative target against the inspected cwd", async () => {
    const dir = tailDir();
    fs.writeFileSync(path.join(dir, "out.log"), "rel\n");
    const harness = await tailHarness({ command: "sleep 1 > out.log", cwd: dir });
    expect(harness.latest().running[0]!).toMatchObject({
      outputFile: path.join(dir, "out.log"),
      outputTail: "rel\n",
    });
  });

  it("native capture wins: non-empty output publishes no file fields", async () => {
    const dir = tailDir();
    const file = path.join(dir, "smoke.log");
    fs.writeFileSync(file, "file text\n");
    const harness = await tailHarness({ command: `sleep 1 > ${file} 2>&1`, output: "pty text" });
    expect(harness.latest().running[0]).toMatchObject({ outputFile: null, outputTail: "pty text" });
  });

  it("gates a running row on the mtime window", async () => {
    const dir = tailDir();
    const file = path.join(dir, "stale.log");
    fs.writeFileSync(file, "old\n");
    // The job "started" well after the file was last touched: lookalike.
    const harness = await tailHarness({ command: `sleep 1 > ${file} 2>&1`, job: { startTime: Date.now() + 60_000 } });
    expect(harness.latest().running[0]!.outputFile).toBeNull();
  });

  it("tails a finished row whose native output is omp's placeholder, within the endTime cap", async () => {
    const dir = tailDir();
    const file = path.join(dir, "done.log");
    fs.writeFileSync(file, "tick\n");
    const finished = rawJob({ id: "bg_0", status: "completed", endTime: Date.now(), pids: [], exitCode: 0 });
    const harness = executableExtension({
      getAsyncJobSnapshot: () => ({ running: [], recent: [finished], delivery: null }),
      inspectAsyncJob: () => ({ command: `printf tick > ${file} 2>&1`, cwd: "", output: "(no output, exit code 0)" }),
    });
    await bindRoot(harness);
    await harness.arm();
    expect(harness.latest().recent[0]).toMatchObject({ outputFile: file, outputTail: "tick\n" });
    // A later unrelated overwrite is never attributed to an old job: endTime
    // far in the past while the file's mtime is now.
    const stale = rawJob({ id: "bg_0", status: "completed", endTime: 1_000, pids: [], exitCode: 1 });
    const lateHarness = executableExtension({
      getAsyncJobSnapshot: () => ({ running: [], recent: [stale], delivery: null }),
      inspectAsyncJob: () => ({ command: `printf tick > ${file} 2>&1`, cwd: "", output: "(no output)" }),
    });
    await bindRoot(lateHarness);
    await lateHarness.arm();
    expect(lateHarness.latest().recent[0]!.outputFile).toBeNull();
    // omp 19.4.10's passive (&) rows finish with the bare "exit N" status line
    // instead of the parenthesised placeholder; that also reads as silent.
    const passive = rawJob({ id: "bg_1", status: "completed", endTime: Date.now(), pids: [], exitCode: 0 });
    const passiveHarness = executableExtension({
      getAsyncJobSnapshot: () => ({ running: [], recent: [passive], delivery: null }),
      inspectAsyncJob: () => ({ command: `printf tick >> ${file} 2>&1`, cwd: "", output: "exit 0" }),
    });
    await bindRoot(passiveHarness);
    await passiveHarness.arm();
    expect(passiveHarness.latest().recent[0]).toMatchObject({ outputFile: file, outputTail: "tick\n" });
  });

  it("refuses a FIFO leaf without hanging", async () => {
    const dir = tailDir();
    const fifo = path.join(dir, "pipe.log");
    execFileSync("mkfifo", [fifo]);
    const harness = await tailHarness({ command: `sleep 1 > ${fifo} 2>&1` });
    expect(harness.latest().running[0]!.outputFile).toBeNull();
  });

  it("refuses a symlinked leaf (O_NOFOLLOW)", async () => {
    const dir = tailDir();
    const real = path.join(dir, "secret");
    fs.writeFileSync(real, "content\n");
    const link = path.join(dir, "smoke.log");
    fs.symlinkSync(real, link);
    const harness = await tailHarness({ command: `sleep 1 > ${link} 2>&1` });
    expect(harness.latest().running[0]!.outputFile).toBeNull();
  });

  it("declines a binary tail (NUL in the read chunk)", async () => {
    const dir = tailDir();
    const file = path.join(dir, "bin.log");
    fs.writeFileSync(file, Buffer.from([0x61, 0x00, 0x62]));
    const harness = await tailHarness({ command: `sleep 1 > ${file} 2>&1` });
    expect(harness.latest().running[0]!.outputFile).toBeNull();
  });

  it("normalizes CRLF and lone CR to newlines", async () => {
    const dir = tailDir();
    const file = path.join(dir, "bar.log");
    fs.writeFileSync(file, "a\r\nb\rc\n");
    const harness = await tailHarness({ command: `sleep 1 > ${file} 2>&1` });
    expect(harness.latest().running[0]!.outputTail).toBe("a\nb\nc\n");
  });

  it("reports outputTruncated from the pre-cut even when the visible tail is under budget", async () => {
    const dir = tailDir();
    const file = path.join(dir, "big.log");
    // 6 KiB of filler then a short final line: the 4 KiB EOF read cuts through
    // the filler, the head-strip leaves ~11 visible chars, far under budget.
    fs.writeFileSync(file, "x".repeat(6_000) + "\nshort tail\n");
    const harness = await tailHarness({ command: `sleep 1 > ${file} 2>&1` });
    const job = harness.latest().running[0]!;
    expect(job.outputTail).toBe("short tail\n");
    expect(job.outputTruncated).toBe(true);
    expect(job.outputFile).toBe(file);
  });

  it("publishes an empty qualified file so the watched path shows before the first flush", async () => {
    const dir = tailDir();
    const file = path.join(dir, "quiet.log");
    fs.writeFileSync(file, "");
    const harness = await tailHarness({ command: `sleep 1 > ${file} 2>&1` });
    expect(harness.latest().running[0]).toMatchObject({ outputFile: file, outputTail: "" });
  });

  it("an unchanged file costs no new frame; growth republishes; a shrink reads the new end", async () => {
    vi.useFakeTimers();
    const dir = tailDir();
    const file = path.join(dir, "grow.log");
    fs.writeFileSync(file, "one\n");
    const harness = await tailHarness({ command: `sleep 1 > ${file} 2>&1` });
    expect(harness.published).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(harness.published, "unchanged file must not publish a new frame").toHaveLength(1);
    fs.appendFileSync(file, "two\n");
    // The silent tick idled the chain (POLL_IDLE_MS), so the next tick is at +10 s.
    await vi.advanceTimersByTimeAsync(10_000);
    const grew = harness.published.at(-1)!;
    expect(grew.running[0]!.outputTail).toBe("one\ntwo\n");
    // The growth publish snapped the chain back to fast.
    fs.writeFileSync(file, "e\n"); // truncate (rotation shape)
    await vi.advanceTimersByTimeAsync(1_500);
    expect(harness.published.at(-1)!.running[0]!.outputTail).toBe("e\n");
  });
});
