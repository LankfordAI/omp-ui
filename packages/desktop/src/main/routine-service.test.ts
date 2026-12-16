import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import {
  ARTIFACT_CAPTURE_TOOL_NAME,
  ROUTINE_ARTIFACT_PLAN_MODE_ERROR,
  DEFAULT_ROUTINE_NOTIFICATIONS,
  ROUTINE_NOTIFY_TOOL_KEY,
  ROUTINE_ID_PATTERN,
  RoutineRunHistory,
  RoutineStore,
  type FleetDispatchResult,
  type OwnedSessionRecord,
  type RoutineCatalogSnapshot,
  type RoutineInput,
  type RoutinesState,
} from "@omp-ui/core";
import { AgentStore } from "@omp-ui/core/agents/store";
import type { Actor, AgentIntent, Command } from "@omp-ui/core/agents/types";
import { duplicateRoutineInput } from "@omp-ui/core/routine";
import { AgentSchedules } from "./agents/schedules";
import { RoutineLifecycleManager } from "./routine-lifecycle";
import { ROUTINES_DISABLED_ERROR } from "./routine-scheduler";
import { RoutineService } from "./routine-service";
import { cancelAllRoutineScripts, runRoutineScript } from "./routine-scripts";

vi.mock("./routine-scripts", () => ({
  ROUTINE_SCRIPT_ENV_PREFIX: "OMP_UI_ROUTINE_",
  ROUTINE_TEST_OUTPUT_CAP: 16_384,
  cancelAllRoutineScripts: vi.fn(),
  runRoutineScript: vi.fn(async () => ({ kind: "ok" as const })),
  runRoutineScriptForTest: vi.fn(async () => ({
    kind: "ok" as const,
    timedOut: false,
    exitCode: 0,
    stdout: "hello\n",
    stderr: "",
  })),
}));

const T0 = Date.parse("2026-11-22T07:30:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

const CATALOG: RoutineCatalogSnapshot = {
  tools: [
    { key: "read", source: "builtin", group: "builtin", groupLabel: "Built-in tools", description: "" },
    { key: "mcp__jira_search", source: "mcp", group: "mcp:jira", groupLabel: "jira", description: "" },
  ],
  staleServers: [],
  enumerationError: null,
  capturedAt: new Date(T0).toISOString(),
};

function input(overrides: Partial<RoutineInput> = {}): RoutineInput {
  return {
    name: "Morning overview",
    instructions: "Summarize yesterday.",
    schedule: { kind: "cron", expr: "0 8 * * *" },
    timeZone: "UTC",
    destination: { projectCwd: "/proj", workspace: "worktree" },
    mode: "build",
    model: null,
    thinkingLevel: null,
    spend: { warnUsd: null, maxUsd: null },
    toolPolicy: { allow: ["read"], deny: [], lastReviewedAt: "2026-01-01T00:00:00.000Z", reviewedCatalog: [] },
    scripts: { pre: "", post: "" },
    timeoutMinutes: null,
    notifications: { ...DEFAULT_ROUTINE_NOTIFICATIONS },
    artifact: null,
    enabled: true,
    ...overrides,
  };
}

let dir: string;

function harness() {
  const store = new RoutineStore(path.join(dir, "routines.json"));
  const history = new RoutineRunHistory(path.join(dir, "routine-runs.json"));
  const enabled = { value: true };
  const sessions: OwnedSessionRecord[] = [];
  const live = new Set<string>();
  const running = new Set<string>();
  const settleSession = vi.fn(async () => true);
  const deleteSession = vi.fn(async () => undefined);
  const dispatch = vi.fn(async (): Promise<FleetDispatchResult> => {
    const tabId = `tab-${dispatch.mock.calls.length}`;
    live.add(tabId);
    running.add(tabId);
    return {
      batchId: null,
      outcomes: [{ dispatchId: "d", machineKey: "local", projectCwd: "/proj", status: "started", tabId, choice: null }],
    } as unknown as FleetDispatchResult;
  });
  const listCatalog = vi.fn(async () => CATALOG);
  const published: RoutinesState[] = [];
  const lifecycle = new RoutineLifecycleManager({
    history,
    isEnabled: () => enabled.value,
    isRoutineTab: () => true,
    inRun: (t) => running.has(t),
    awaitingHumanAnswer: () => false,
    isViewed: () => false,
    openDialogIds: () => [],
    settleSession,
    rpcSend: () => {},
    runScript: async () => ({ kind: "failed", timedOut: false, exitCode: null }),
    runDirectory: () => "/work/run-dir",
    publish: () => {},
  });
  const service = new RoutineService({
    agentRegistryDir: dir,
    store,
    history,
    catalog: { list: listCatalog, clearCache: () => {} },
    lifecycle,
    isEnabled: () => enabled.value,
    defaultWarnCostUsd: () => 2,
    defaultMaxCostUsd: () => 5,
    hasProject: (cwd) => cwd === "/proj",
    sessions: () => sessions,
    clearSessionRoutine: (tabId) => {
      const s = sessions.find((x) => x.tabId === tabId);
      if (s) s.routine = null;
    },
    markSessionSettled: (tabId, settledAtMs) => {
      const s = sessions.find((x) => x.tabId === tabId);
      if (s) s.settledAtMs = settledAtMs;
    },
    isLive: (t) => live.has(t),
    isTurnRunning: (t) => running.has(t),
    awaitingHumanAnswer: () => false,
    deleteSession,
    dispatch,
    machineLabel: () => "desk",
    send: (state) => published.push(state),
    broadcast: () => {},
    now: () => Date.now(),
  });
  return { service, store, history, enabled, sessions, live, running, settleSession, deleteSession, dispatch, listCatalog, published, lifecycle };
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-routine-svc-"));
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});
afterEach(() => {
  vi.useRealTimers();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("Routine ownership transfer", () => {
  const actor: Actor = { kind: "operator", id: "operator" };
  let store: AgentStore;
  let h: {
    service: RoutineService; store: RoutineStore; history: RoutineRunHistory; live: Set<string>; enabled: { value: boolean };
    listCatalog: Mock<() => Promise<RoutineCatalogSnapshot>>; dispatch: Mock<() => Promise<FleetDispatchResult>>;
  };
  let schedules: AgentSchedules;
  let itemId: string;
  let target: { hostId: string; agentId: string };
  let routineId: string;

  function command(intent: AgentIntent, expectedRevision = 0): Command {
    return { requestId: randomUUID(), target, intent, expectedRevision };
  }

  function preview() {
    return schedules.submit(actor, command({ kind: "manageSchedule", itemId, action: "dryRun", routineId }));
  }

  function confirm(digest: string) {
    const request = command({ kind: "manageSchedule", itemId, action: "associate", routineId, digest });
    return schedules.submit(actor, request);
  }

  beforeEach(async () => {
    h = harness();
    routineId = (await h.service.create(input())).id;
    const hostId = randomUUID();
    store = new AgentStore({ registryDir: dir, hostId });
    schedules = new AgentSchedules({ store, now: Date.now, routinesEnabled: () => h.enabled.value, routines: h.service });
    const owner = store.apply(actor, { requestId: randomUUID(), target: null, expectedRevision: 0,
      intent: { kind: "create", name: "Agent", avatar: "A", purpose: "Review", timeZone: "UTC", modelId: null } }, T0);
    target = { hostId, agentId: owner.id };
    itemId = store.apply(actor, command({ kind: "manageItem", action: "assign", value: {
      summary: "Review status", quote: "Check progress", dueAt: null, condition: null, urgent: false,
    } }), T0).id;
  });
  afterEach(() => {
    store.close();
    h.service.dispose();
  });

  it("requires a current, explicit review and prevents re-enable, removal, host-tool edits and replacement copies", async () => {
    const review = await preview();
    expect(review).toMatchObject({ status: "accepted", id: expect.stringMatching(/^[a-f0-9]{64}$/), reason: expect.stringMatching(/Observe/) });
    expect(h.store.get(routineId)?.enabled).toBe(true);
    const original = await h.service.update(routineId, { name: "Changed" });
    expect(await confirm(review.id)).toMatchObject({ status: "conflict" });
    expect(h.store.get(routineId)?.enabled).toBe(true);
    const copy = await h.service.create(duplicateRoutineInput(original, [original.name]));
    const request = command({ kind: "manageSchedule", itemId, action: "associate", routineId, digest: (await preview()).id });
    expect(await schedules.submit(actor, request)).toMatchObject({ status: "accepted", revision: 1 });
    expect(await schedules.submit(actor, request)).toMatchObject({ status: "duplicate" });
    expect(h.service.state().routines).toMatchObject([{ id: copy.id }]);
    expect(h.store.get(routineId)).toMatchObject({ enabled: false, nextRunAtMs: null });
    expect(store.snapshot(actor, { page: "schedules" }).schedules).toMatchObject([
      { kind: "agent", routineId, enabled: false, nextAt: null, locked: true, schedule: original.schedule },
    ]);
    await expect(h.service.update(routineId, { enabled: true })).rejects.toThrow(/linked/);
    await expect(h.service.updateFromAgent({ id: routineId, enabled: true }, new Date().toISOString())).rejects.toThrow(/linked/);
    await expect(h.service.runNow(routineId)).rejects.toThrow(/linked/);
    await expect(h.service.dryRun({ kind: "saved", id: routineId })).rejects.toThrow(/linked/);
    expect(() => h.service.remove(routineId)).toThrow(/linked/);
    await expect(h.service.create(duplicateRoutineInput(original, []))).rejects.toThrow(/duplicate/);
    await expect(h.service.update(copy.id, { enabled: true })).rejects.toThrow(/duplicate/);
    await expect(h.service.runNow(copy.id)).rejects.toThrow(/linked/);
    expect(await schedules.submit(actor, command({ kind: "manageSchedule", action: "delete", itemId }, 1)))
      .toMatchObject({ status: "blocked" });
    const value = { schedule: original.schedule, timeZone: original.timeZone, enabled: true, locked: true };
    expect(schedules.upsertSchedule(target, itemId, value, 1)).toMatchObject({ status: "accepted" });
    schedules.tick(T0 + 30 * 60_000);
    expect(store.db.prepare("SELECT input,status FROM executions").all()).toMatchObject([{ input: "Review status", status: "prepared" }]);
    expect(h.dispatch).not.toHaveBeenCalled();
  });

  it("retains history and restores the source disabled on unlink, even across a stale catalog edit", async () => {
    const run = await h.service.runNow(routineId);
    expect(await preview()).toMatchObject({ status: "blocked", reason: expect.stringMatching(/active/) });
    h.live.delete(run.tabId);
    h.history.update(run.runId, { outcome: "on-time", finishedAtMs: T0 });
    const review = await preview();
    const slow = Promise.withResolvers<RoutineCatalogSnapshot>();
    h.listCatalog.mockImplementationOnce(() => slow.promise);
    const editing = h.service.update(routineId, { toolPolicy: input().toolPolicy, enabled: true });
    expect(await confirm(review.id)).toMatchObject({ status: "accepted" });
    h.enabled.value = false;
    expect(await schedules.submit(actor, command({ kind: "manageSchedule", action: "unlink", itemId }, 1)))
      .toMatchObject({ status: "accepted", revision: 2 });
    h.enabled.value = true;
    slow.resolve(CATALOG);
    await expect(editing).rejects.toThrow(/linked/);
    expect(h.service.state().routines).toMatchObject([{ id: routineId, enabled: false, nextRunAtMs: null }]);
    expect(h.history.list(routineId)).toMatchObject([{ id: run.runId, outcome: "on-time" }]);
    expect(store.snapshot(actor, { page: "schedules" }).schedules).toMatchObject([{ enabled: false, routineId: null }]);
    await h.service.update(routineId, { enabled: true });
    expect(h.store.get(routineId)?.nextRunAtMs).toBe(T0 + 30 * 60_000);
  });

  it("refuses in-flight dispatches, arbitrary tools, hooks and artifact bindings", async () => {
    const slow = Promise.withResolvers<RoutineCatalogSnapshot>();
    h.listCatalog.mockImplementationOnce(() => slow.promise);
    const run = h.service.runNow(routineId);
    expect(await preview()).toMatchObject({ status: "blocked", reason: expect.stringMatching(/active/) });
    slow.resolve(CATALOG);
    const { runId, tabId } = await run;
    h.live.delete(tabId);
    h.history.update(runId, { outcome: "on-time" });
    await h.service.update(routineId, { scripts: { pre: "", post: "test" } });
    expect((await preview()).reason).toMatch(/hooks/);
    await h.service.update(routineId, { scripts: { pre: "", post: "" }, toolPolicy: { ...input().toolPolicy, allow: ["bash"] } });
    expect((await preview()).reason).toMatch(/tool/);
    await h.service.update(routineId, { toolPolicy: input().toolPolicy, artifact: { artifactId: randomUUID(), datasetIds: ["data"], autoApply: false } });
    expect((await preview()).reason).toMatch(/artifact/);
    expect(h.store.get(routineId)?.enabled).toBe(true);
  });

  it("rejects broader Project access and invalidates a link if cost policy later widens", async () => {
    const grant = store.apply(actor, command({ kind: "grant", grant: { source: "project", resourceId: randomUUID(), verb: "read",
      effect: "allow", expiresAt: null, fields: ["text"] } }, 1), T0);
    expect((await preview()).reason).toMatch(/Project/);
    store.apply(actor, command({ kind: "revoke", grantId: grant.id }, 1), T0);
    expect(await confirm((await preview()).id)).toMatchObject({ status: "accepted" });
    expect(schedules.permits(itemId)).toBe(true);
    store.apply(actor, command({ kind: "edit", patch: { dailyMicroUsd: 6_000_000 } }, 3), T0);
    expect(schedules.permits(itemId)).toBe(false);
    expect(await schedules.submit(actor, command({ kind: "manageSchedule", itemId, action: "run" }, 1)))
      .toMatchObject({ status: "blocked", reason: expect.stringMatching(/limits/) });
  });

  it("keeps both clocks paused if unlink is interrupted before releasing ownership", async () => {
    await confirm((await preview()).id);
    const { schedule, timeZone } = input();
    schedules.upsertSchedule(target, itemId, { schedule, timeZone, enabled: true, locked: true }, 1);
    vi.spyOn(h.service.transfers, "prepareUnlink").mockImplementationOnce(() => { throw new Error("interrupted"); });
    expect(await schedules.submit(actor, command({ kind: "manageSchedule", itemId, action: "unlink" }, 2)))
      .toMatchObject({ status: "blocked" });
    schedules.tick(T0 + DAY);
    expect(store.snapshot(actor, { page: "schedules" }).schedules).toMatchObject([{ routineId, enabled: false, nextAt: null }]);
    expect(h.store.get(routineId)?.enabled).toBe(false);
    await expect(h.service.runNow(routineId)).rejects.toThrow(/linked/);
    expect(await schedules.submit(actor, command({ kind: "manageSchedule", itemId, action: "unlink" }, 2)))
      .toMatchObject({ status: "accepted" });
    expect(h.service.state().routines).toMatchObject([{ id: routineId, enabled: false }]);
  });

  it.each(["before", "after"])("recovers a crash %s the source write without opening the Agents gate", async boundary => {
    const review = await preview();
    const update = h.store.update.bind(h.store);
    vi.spyOn(h.store, "update").mockImplementationOnce((id, changes) => {
      if (boundary === "after") update(id, changes);
      throw new Error("power loss");
    });
    await expect(confirm(review.id)).rejects.toThrow("power loss");
    await expect(h.service.runNow(routineId)).rejects.toThrow(/linked/);
    expect(schedules.permits(itemId)).toBe(false);
    expect(store.snapshot(actor, { page: "schedules" }).schedules).toMatchObject([{ routineId, enabled: false }]);
    h.service.dispose();
    store.close();
    vi.setSystemTime(T0 + DAY);
    h = harness();
    h.service.boot();
    expect(h.store.get(routineId)).toMatchObject({ enabled: false, nextRunAtMs: null });
    expect(h.service.state().routines).toEqual([]);
    await expect(h.service.runNow(routineId)).rejects.toThrow(/linked/);
    await expect(h.service.update(routineId, { enabled: true })).rejects.toThrow(/linked/);
    expect(h.dispatch).not.toHaveBeenCalled();
  });
});

describe("RoutineService CRUD", () => {
  it("create mints a 128-bit base64url id, computes nextRunAtMs, and snapshots the reviewed catalog", async () => {
    const h = harness();
    const rec = await h.service.create(input());
    expect(rec.id).toMatch(ROUTINE_ID_PATTERN);
    expect(rec.nextRunAtMs).toBe(Date.parse("2026-11-22T08:00:00.000Z"));
    expect(rec.toolPolicy.reviewedCatalog).toEqual(["mcp__jira_search", "read"]);
    expect(rec.toolPolicy.lastReviewedAt).toBe(new Date(T0).toISOString());
    expect(h.store.get(rec.id)).toEqual(rec);
    expect(h.published.at(-1)).toMatchObject({ enabled: true, machineLabel: "desk", activeRunTabId: null, activeRunTabIds: [] });
    h.service.dispose();
  });

  it("refuses an unregistered destination project", async () => {
    const h = harness();
    await expect(h.service.create(input({ destination: { projectCwd: "/elsewhere", workspace: "checkout" } }))).rejects.toThrow(
      /registered project/,
    );
    h.service.dispose();
  });

  it("dryRun compiles over the live catalog with zero writes and zero spawns", async () => {
    const h = harness();
    const rec = await h.service.create(input());
    const routinesBefore = fs.readFileSync(path.join(dir, "routines.json"), "utf8");
    const result = await h.service.dryRun({ kind: "saved", id: rec.id });
    expect(result.compiled.overlayEntries).toEqual({ mcp__jira_search: "prompt", read: "allow" });
    expect(result).toMatchObject({ routineId: rec.id, warnCostUsd: 2, maxCostUsd: 5, timeoutMinutes: 30 });
    const draft = await h.service.dryRun({ kind: "draft", input: input({ spend: { warnUsd: 0, maxUsd: 1 }, timeoutMinutes: 90 }) });
    expect(draft).toMatchObject({ routineId: null, warnCostUsd: 0, maxCostUsd: 1, timeoutMinutes: 90 });
    expect(draft.compiled.addedLater).toEqual(["mcp__jira_search"]);
    expect(h.dispatch).not.toHaveBeenCalled();
    expect(fs.readFileSync(path.join(dir, "routines.json"), "utf8")).toBe(routinesBefore);
    expect(fs.existsSync(path.join(dir, "routine-runs.json"))).toBe(false);
    h.service.dispose();
  });

  it("round-trips custom and unlimited timeoutMinutes and pins the fire-time timeout against mid-run edits", async () => {
    const h = harness();
    const custom = await h.service.create(input({ timeoutMinutes: 10 }));
    expect(custom.timeoutMinutes).toBe(10);
    expect((await h.service.dryRun({ kind: "saved", id: custom.id })).timeoutMinutes).toBe(10);

    const unlimited = await h.service.create(input({ name: "Long", timeoutMinutes: 0 }));
    expect((await h.service.dryRun({ kind: "saved", id: unlimited.id })).timeoutMinutes).toBe(0);

    // Start a run with a 10-minute timeout, then edit the routine to unlimited mid-run.
    const { tabId } = await h.service.runNow(custom.id);
    await h.service.update(custom.id, { timeoutMinutes: 0 });
    expect(h.store.get(custom.id)?.timeoutMinutes).toBe(0);

    // The live run still honors its fire-time 10-minute pin.
    await vi.advanceTimersByTimeAsync(9 * 60_000);
    expect(h.settleSession).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.settleSession).toHaveBeenCalledWith(tabId);
    expect(h.history.list().find((r) => r.tabId === tabId)).toMatchObject({
      outcome: "failed",
      reasonCode: "wall-clock",
    });
    h.service.dispose();
  });
});

describe("RoutineService updateFromAgent (ADR-0100 amendment 2)", () => {
  it("throws for an unknown id and disarms a stored enabled routine, reporting wasEnabled", async () => {
    const h = harness();
    await expect(
      h.service.updateFromAgent({ id: "AbCdEfGhIjKlMnOpQrStUv", name: "x" }, new Date(T0).toISOString()),
    ).rejects.toThrow(/unknown routine/);
    const rec = await h.service.create(input());
    expect(rec.enabled).toBe(true);
    const { record, wasEnabled } = await h.service.updateFromAgent(
      { id: rec.id, instructions: "Summarize twice.", allow: ["read", "grep"] },
      new Date(T0).toISOString(),
    );
    expect(wasEnabled).toBe(true);
    expect(record.enabled).toBe(false);
    expect(record.instructions).toBe("Summarize twice.");
    // update() restamped the review against the live catalog.
    expect(record.toolPolicy.reviewedCatalog).toEqual(["mcp__jira_search", "read"]);
    expect(h.store.get(rec.id)?.enabled).toBe(false);
    h.service.dispose();
  });
});

describe("RoutineService gate (U12)", () => {
  it("gate off rejects every mutation and run with the exact message and the clock fires nothing", async () => {
    const h = harness();
    const rec = await h.service.create(input());
    h.enabled.value = false;
    h.service.onEnabledChanged(false);
    for (const call of [
      () => h.service.create(input()),
      () => h.service.update(rec.id, { enabled: false }),
      () => Promise.resolve().then(() => h.service.remove(rec.id)),
      () => h.service.runNow(rec.id),
      () => h.service.dryRun({ kind: "saved", id: rec.id }),
      () => Promise.resolve().then(() => h.service.toolCatalog("/proj")),
    ]) {
      await expect(call()).rejects.toThrow(ROUTINES_DISABLED_ERROR);
    }
    await vi.advanceTimersByTimeAsync(2 * 60 * 60_000);
    expect(h.dispatch).not.toHaveBeenCalled();
    expect(h.service.state().enabled).toBe(false);
    expect(h.store.list()).toHaveLength(1);
    h.service.dispose();
  });

  it("toggling off mid-run parks the per-run timers without reaping; re-enable resumes scheduling and timers", async () => {
    const h = harness();
    const rec = await h.service.create(input());
    const { tabId } = await h.service.runNow(rec.id);
    h.enabled.value = false;
    h.service.onEnabledChanged(false);
    await vi.advanceTimersByTimeAsync(2 * 60 * 60_000);
    expect(h.settleSession).not.toHaveBeenCalled();
    expect(h.live.has(tabId)).toBe(true);
    expect(h.history.list()[0]).toMatchObject({ tabId, outcome: "running" });

    h.enabled.value = true;
    h.service.onEnabledChanged(true);
    await vi.advanceTimersByTimeAsync(0);
    // The parked 30-min wall clock was already past: it fires on resume.
    expect(h.settleSession).toHaveBeenCalledWith(tabId);
    expect(h.history.list().find((r) => r.tabId === tabId)).toMatchObject({ outcome: "failed", reasonCode: "wall-clock" });
    h.service.dispose();
  });

  it("gate re-enable runs retention", async () => {
    const h = harness();
    h.sessions.push({
      tabId: "old",
      routine: { id: "AAAAAAAAAAAAAAAAAAAAAA", name: "x", approvalEntries: {}, deniedBuiltins: [], warnCostUsd: 2, maxCostUsd: 5 },
      launchedAt: new Date(T0 - 40 * DAY).toISOString(),
      cachedModified: null,
    } as unknown as OwnedSessionRecord);
    h.enabled.value = false;
    h.service.onEnabledChanged(false);
    expect(h.deleteSession).not.toHaveBeenCalled();
    h.enabled.value = true;
    h.service.onEnabledChanged(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.deleteSession).toHaveBeenCalledWith("old", false);
    h.service.dispose();
  });
});

describe("RoutineService remove (U12)", () => {
  it("removes record and history without reaping and clears routine: null on surviving records", async () => {
    const h = harness();
    const keep = await h.service.create(input({ name: "Keep" }));
    const doomed = await h.service.create(input({ name: "Doomed" }));
    const { tabId } = await h.service.runNow(doomed.id);
    const mark = { id: doomed.id, name: "Doomed", approvalEntries: {}, deniedBuiltins: [], warnCostUsd: 2, maxCostUsd: 5 };
    const otherMark = { ...mark, id: keep.id, name: "Keep" };
    h.sessions.push(
      { tabId, routine: { ...mark } } as unknown as OwnedSessionRecord,
      { tabId: "retained", routine: { ...mark } } as unknown as OwnedSessionRecord,
      { tabId: "other", routine: otherMark } as unknown as OwnedSessionRecord,
    );
    expect(h.service.remove(doomed.id)).toEqual({ releasedSessions: 2 });
    expect(h.store.get(doomed.id)).toBeNull();
    expect(h.history.list(doomed.id)).toEqual([]);
    expect(h.sessions.find((s) => s.tabId === tabId)!.routine).toBeNull();
    expect(h.sessions.find((s) => s.tabId === "retained")!.routine).toBeNull();
    expect(h.sessions.find((s) => s.tabId === "other")!.routine).toEqual(otherMark);
    expect(h.settleSession).not.toHaveBeenCalled();
    expect(h.deleteSession).not.toHaveBeenCalled();
    expect(h.live.has(tabId)).toBe(true);
    h.service.dispose();
  });
});

describe("RoutineService diagnostics", () => {
  it("reports counts and flags only", async () => {
    const h = harness();
    const a = await h.service.create(input());
    await h.service.create(input({ name: "Paused", enabled: false }));
    const { tabId } = await h.service.runNow(a.id);
    h.sessions.push({
      tabId,
      projectCwd: "/proj",
      worktree: null,
      launchedAt: new Date(T0).toISOString(),
      routine: { id: a.id, name: "Morning overview", approvalEntries: {}, deniedBuiltins: [], warnCostUsd: 2, maxCostUsd: 5 },
    } as unknown as OwnedSessionRecord);
    const diag = h.service.diagnostics();
    expect(diag).toEqual({
      enabled: true,
      warnCostUsd: 2,
      maxCostUsd: 5,
      routineCount: 2,
      enabledCount: 1,
      activeRunTabId: tabId,
      activeRunTabIds: [tabId],
      waitingApprovalCount: 0,
      recentOutcomeCounts: { running: 1, "waiting-approval": 0, "on-time": 0, late: 0, skipped: 0, failed: 0 },
    });
    expect(h.service.state()).toMatchObject({ activeRunTabId: tabId, activeRunTabIds: [tabId] });
    expect(JSON.stringify(diag)).not.toContain("Morning overview");
    h.service.dispose();
  });
});

describe("RoutineService script hooks (#1283)", () => {
  it("the Test action refuses with the gate off or an unregistered project and touches nothing", async () => {
    const h = harness();
    await expect(h.service.testScript({ projectCwd: "/proj", command: "true" })).resolves.toEqual({
      kind: "ok",
      timedOut: false,
      exitCode: 0,
      stdout: "hello\n",
      stderr: "",
    });
    await expect(h.service.testScript({ projectCwd: "/nope", command: "true" })).rejects.toThrow(/registered project/);
    h.enabled.value = false;
    await expect(h.service.testScript({ projectCwd: "/proj", command: "true" })).rejects.toThrow(
      ROUTINES_DISABLED_ERROR,
    );
    // No store or history writes from any of the three calls.
    expect(h.store.list()).toHaveLength(0);
    expect(h.history.list()).toHaveLength(0);
    h.service.dispose();
  });

  it("dryRun returns scripts verbatim without invoking the runner", async () => {
    const h = harness();
    const created = await h.service.create(input({ scripts: { pre: "git fetch", post: "echo done" } }));
    const dry = await h.service.dryRun({ kind: "saved", id: created.id });
    expect(dry.scripts).toEqual({ pre: "git fetch", post: "echo done" });
    expect(vi.mocked(runRoutineScript)).not.toHaveBeenCalled();
    h.service.dispose();
  });

  it("gate-off and dispose cancel live hook children", async () => {
    const h = harness();
    const before = vi.mocked(cancelAllRoutineScripts).mock.calls.length;
    h.service.onEnabledChanged(false);
    expect(vi.mocked(cancelAllRoutineScripts).mock.calls.length).toBe(before + 1);
    h.service.dispose();
    expect(vi.mocked(cancelAllRoutineScripts).mock.calls.length).toBe(before + 2);
  });

  it("a save round-trips hooks through update", async () => {
    const h = harness();
    const created = await h.service.create(input());
    const updated = await h.service.update(created.id, { scripts: { pre: "", post: "echo bye" } });
    expect(updated.scripts).toEqual({ pre: "", post: "echo bye" });
    expect(h.store.get(created.id)!.scripts.post).toBe("echo bye");
    h.service.dispose();
  });
});

describe("RoutineService notifications (#1294)", () => {
  it("round-trips notifications through CRUD and compiles omp-ui_notify in dryRun when onComplete && agentMessage", async () => {
    const h = harness();
    const notif = { ...DEFAULT_ROUTINE_NOTIFICATIONS, onStart: true, onComplete: true, agentMessage: true };
    const created = await h.service.create(input({ notifications: notif }));
    expect(created.notifications).toEqual(notif);

    const dry = await h.service.dryRun({ kind: "saved", id: created.id });
    expect(dry.notifications).toEqual(notif);
    expect(dry.compiled.overlayEntries[ROUTINE_NOTIFY_TOOL_KEY]).toBe("allow");

    const updated = await h.service.update(created.id, {
      notifications: { ...notif, onComplete: false },
    });
    const dryOff = await h.service.dryRun({ kind: "saved", id: updated.id });
    expect(dryOff.compiled.overlayEntries[ROUTINE_NOTIFY_TOOL_KEY]).toBeUndefined();

    const agentUpdated = await h.service.updateFromAgent(
      { id: created.id, notifications: { onComplete: true, onFail: true } },
      new Date(T0).toISOString(),
    );
    expect(agentUpdated.record.enabled).toBe(false);
    expect(agentUpdated.record.notifications).toEqual({
      onStart: true,
      onComplete: true,
      onFail: true,
      onApproval: false,
      agentMessage: true,
    });
    h.service.dispose();
  });
});

describe("RoutineService boot hygiene (#1305)", () => {
  it("stamps settledAtMs on dormant unsettled routine records without touching live or non-routine records", () => {
    const h = harness();
    h.enabled.value = false;
    const routine = { id: "r".repeat(22), name: "Daily", approvalEntries: {}, deniedBuiltins: [], warnCostUsd: 2, maxCostUsd: 5 };
    const base = {
      projectCwd: "/proj",
      lineageDir: "lin",
      mode: "rpc-ui" as const,
      sessionId: "s",
      title: "t",
      agentMode: "build" as const,
      launchedAt: "2026-11-22T06:00:00.000Z",
      cachedModified: "2026-11-22T06:30:00.000Z",
      settledAtMs: null as number | null,
      routine,
    } as unknown as OwnedSessionRecord;
    h.sessions.push(
      { ...base, tabId: "dormant-unsettled" },
      { ...base, tabId: "live-routine" },
      { ...base, tabId: "dormant-settled", settledAtMs: 1234 },
      { ...base, tabId: "ordinary-dormant", routine: null },
    );
    h.live.add("live-routine");

    h.service.boot();

    expect(h.sessions.find((s) => s.tabId === "dormant-unsettled")?.settledAtMs).toBe(
      Date.parse("2026-11-22T06:30:00.000Z"),
    );
    expect(h.sessions.find((s) => s.tabId === "live-routine")?.settledAtMs).toBeNull();
    expect(h.sessions.find((s) => s.tabId === "dormant-settled")?.settledAtMs).toBe(1234);
    expect(h.sessions.find((s) => s.tabId === "ordinary-dormant")?.settledAtMs).toBeNull();
    h.service.dispose();
  });
});

describe("RoutineService artifact binding mode invariant and dryRun (#1361)", () => {
  const binding = {
    artifactId: "0e9d8c7b-6a5f-4e3d-8c1b-0a9f8e7d6c5b",
    datasetIds: ["tickets"],
    autoApply: false,
  };

  it("rejects creating or transitioning into Plan mode while bound, and allows atomic transitions", async () => {
    const h = harness();
    await expect(h.service.create(input({ mode: "plan", artifact: binding }))).rejects.toThrow(
      ROUTINE_ARTIFACT_PLAN_MODE_ERROR,
    );
    expect(h.store.list()).toEqual([]);

    const bound = await h.service.create(input({ mode: "build", artifact: binding }));
    await expect(h.service.update(bound.id, { mode: "plan" })).rejects.toThrow(ROUTINE_ARTIFACT_PLAN_MODE_ERROR);
    await expect(
      h.service.updateFromAgent({ id: bound.id, mode: "plan" }, new Date(T0).toISOString()),
    ).rejects.toThrow(ROUTINE_ARTIFACT_PLAN_MODE_ERROR);
    expect(h.store.get(bound.id)?.mode).toBe("build");

    const unboundPlan = await h.service.update(bound.id, { mode: "plan", artifact: null });
    expect(unboundPlan).toMatchObject({ mode: "plan", artifact: null });

    await expect(h.service.update(bound.id, { artifact: binding })).rejects.toThrow(ROUTINE_ARTIFACT_PLAN_MODE_ERROR);
    await expect(
      h.service.updateFromAgent({ id: bound.id, artifact: binding }, new Date(T0).toISOString()),
    ).rejects.toThrow(ROUTINE_ARTIFACT_PLAN_MODE_ERROR);
    expect(h.store.get(bound.id)?.artifact).toBeNull();

    const reboundBuild = await h.service.update(bound.id, { mode: "build", artifact: binding });
    expect(reboundBuild).toMatchObject({ mode: "build", artifact: binding });
    h.service.dispose();
  });

  it("includes omp-ui_artifact_capture: allow in dryRun for bound routines", async () => {
    const h = harness();
    const bound = await h.service.create(input({ mode: "build", artifact: binding }));
    const dryBound = await h.service.dryRun({ kind: "saved", id: bound.id });
    expect(dryBound.compiled.overlayEntries[ARTIFACT_CAPTURE_TOOL_NAME]).toBe("allow");

    const plain = await h.service.create(input({ mode: "plan", artifact: null }));
    const dryPlain = await h.service.dryRun({ kind: "saved", id: plain.id });
    expect(dryPlain.compiled.overlayEntries[ARTIFACT_CAPTURE_TOOL_NAME]).toBeUndefined();
    h.service.dispose();
  });
});

describe("RoutineService.update nextRunAtMs preservation (#1447)", () => {
  it("preserves nextRunAtMs on unrelated full-input saves and equivalent cron spellings even after due time passes", async () => {
    const h = harness();
    const created = await h.service.create(input({ schedule: { kind: "cron", expr: "0 0 * * *" } }));
    const originalNext = created.nextRunAtMs!;
    expect(originalNext).toBe(Date.parse("2026-11-23T00:00:00.000Z"));

    // Advance past originalNext without firing (e.g., editing instructions/name).
    vi.setSystemTime(originalNext + 30 * 60 * 1000);
    const sameCron = await h.service.update(
      created.id,
      input({
        name: "Renamed overview",
        instructions: "Updated instructions.",
        schedule: { kind: "cron", expr: "  0   0 * * *  " },
        timeZone: "UTC",
        enabled: true,
      }),
    );
    expect(sameCron.nextRunAtMs).toBe(originalNext);
    h.service.dispose();

    // Fresh harness for macro-equivalent check (the first sync above already evaluated due routines).
    vi.setSystemTime(T0);
    const h2 = harness();
    const macroRoutine = await h2.service.create(input({ schedule: { kind: "cron", expr: "0 0 * * *" } }));
    const macroOriginalNext = macroRoutine.nextRunAtMs!;
    vi.setSystemTime(macroOriginalNext + 30 * 60 * 1000);
    const macroEquivalent = await h2.service.update(
      macroRoutine.id,
      input({
        name: "Macro equivalent",
        schedule: { kind: "cron", expr: "@daily" },
        timeZone: "UTC",
        enabled: true,
      }),
    );
    expect(macroEquivalent.nextRunAtMs).toBe(macroOriginalNext);
    h2.service.dispose();
  });

  it("re-arms nextRunAtMs when schedule changes, timeZone changes, or enabled flips false to true", async () => {
    const h = harness();
    const created = await h.service.create(input({ schedule: { kind: "cron", expr: "0 8 * * *" }, timeZone: "UTC" }));
    expect(created.nextRunAtMs).toBe(Date.parse("2026-11-22T08:00:00.000Z"));

    // Schedule change re-arms from now.
    const resched = await h.service.update(created.id, { schedule: { kind: "cron", expr: "0 10 * * *" } });
    expect(resched.nextRunAtMs).toBe(Date.parse("2026-11-22T10:00:00.000Z"));

    // Time zone change re-arms from now (10:00 America/New_York in Nov is 15:00 UTC).
    const rezone = await h.service.update(created.id, { timeZone: "America/New_York" });
    expect(rezone.nextRunAtMs).toBe(Date.parse("2026-11-22T15:00:00.000Z"));

    // Pause, advance past scheduled time, then re-enable -> re-arms from new now.
    await h.service.update(created.id, { enabled: false });
    vi.setSystemTime(Date.parse("2026-11-22T16:00:00.000Z"));
    const rearmed = await h.service.update(created.id, { enabled: true });
    expect(rearmed.nextRunAtMs).toBe(Date.parse("2026-11-23T15:00:00.000Z"));
    h.service.dispose();
  });
});

describe("RoutineService.stopRun (#1449)", () => {
  it("refuses when gate is off or tabId is not a routine run, and delegates to lifecycle.stopRun for routine tabs", async () => {
    const h = harness();
    const created = await h.service.create(input());
    const fired = await h.service.runNow(created.id);

    // Non-routine coding session tab is refused.
    await expect(Promise.resolve().then(() => h.service.stopRun("tab-coding"))).rejects.toThrow(
      "unknown routine run tab-coding",
    );

    // Gate off refuses.
    h.enabled.value = false;
    await expect(Promise.resolve().then(() => h.service.stopRun(fired.tabId))).rejects.toThrow(
      "Routines is disabled",
    );

    // Gate on delegates to lifecycle.stopRun and settles the live run as stopped.
    h.enabled.value = true;
    const stopped = await h.service.stopRun(fired.tabId);
    expect(stopped).toBe(true);
    expect(h.settleSession).toHaveBeenCalledWith(fired.tabId);
    expect(h.history.list().find((r) => r.id === fired.runId)).toMatchObject({
      outcome: "failed",
      reasonCode: "stopped",
    });
    h.service.dispose();
  });
});
