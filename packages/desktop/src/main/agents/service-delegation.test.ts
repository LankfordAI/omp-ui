import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AgentIntent, AgentRef } from "@omp-ui/core/agents/types";
import { AgentService, type AgentServiceOptions } from "./service";
import { AgentPeers } from "./peer";
import type { NativeTurn } from "./native";

const actor = { kind: "operator", id: "operator" } as const;
const start = Date.UTC(2030, 0, 7, 8, 59, 50);
let dir: string;
let host: AgentService;
let ref: AgentRef;
let options: AgentServiceOptions;
const turn = vi.fn<(input: NativeTurn) => Promise<string>>();

beforeEach(() => {
  vi.useFakeTimers({ now: start });
  turn.mockReset();
  dir = mkdtempSync(join(tmpdir(), "delegated-home-"));
  options = { registryDir: dir, hostId: randomUUID(), enabled: true, ompPath: () => "/fixture/omp",
    env: { OMP_UI_AGENT_MODELS: JSON.stringify([{ model: "inert", account: "owner", maxTokens: 256,
      endpoint: "http://127.0.0.1:8999/v1/chat/completions", credentialRef: "OMP_UI_AGENT_KEY_FIXTURE" }]),
      OMP_UI_AGENT_KEY_FIXTURE: "no-provider" },
    onChange: vi.fn(), onStatus: vi.fn(), routinesEnabled: () => true,
    probe: async () => ({ key: "test", version: "fixture", transport: "rpc-host-tools" }), turn,
    broker: async (input) => {
      const callId = randomUUID();
      const reservation = input.budget!.reserve({ ...input, worker: !!input.worker }, callId, input.maxTokens);
      expect(reservation.settle({ callId, input: 15, output: 12 })).toBe(true);
      return { binding: { model: input.model, maxTokens: input.maxTokens, baseUrl: "http://127.0.0.1:8999/v1", capability: "c".repeat(64) },
        close: async () => {}, denial: undefined };
    } };
});
afterEach(async () => {
  await host?.dispose();
  vi.restoreAllMocks();
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

async function send(intent: AgentIntent, expectedRevision = 0) {
  const receipt = await host.submit(actor, { requestId: randomUUID(), target: intent.kind === "create" ? null : ref,
    intent, expectedRevision });
  expect(receipt.status, receipt.reason ?? intent.kind).toBe("accepted");
  return receipt;
}
async function boot(mode: "observe" | "act") {
  host = new AgentService(options);
  await host.boot();
  const roster = host.query(actor, { page: "roster" });
  const { id } = await send({ kind: "create", name: "Atlas", purpose: "Only assigned work", avatar: "A",
    modelId: roster.models[0].id, timeZone: "UTC" });
  ref = { agentId: id, hostId: options.hostId };
  await send({ kind: "edit", patch: { mode, dailyCalls: 4, dailyTokens: 800_000, discovery: false } }, 1);
  return roster;
}
async function recurring(quote: string) {
  const item = await send({ kind: "manageItem", action: "assign", value: { quote, summary: "Check status", dueAt: null,
    condition: null, urgent: false } });
  await send({ kind: "manageSchedule", action: "upsert", itemId: item.id, value: { schedule: { kind: "cron", expr: "0 9 * * 1-5" },
    timeZone: "UTC", enabled: true, locked: true } });
  await vi.advanceTimersByTimeAsync(10_001);
}

it("creates a weekday briefing through Home and revises its only clock on a trusted turn", async () => {
  await boot("observe");
  const first = await send({ kind: "send", text: "Brief me every weekday at 09:00 UTC" }, 2);
  const before = host.query(actor, { page: "agent", ref });
  expect(before.schedules).toMatchObject([{ itemId: first.itemId, enabled: true, schedule: { expr: "0 9 * * 1-5" } }]);
  turn.mockImplementationOnce(async ({ invoke }) => {
    await invoke({ kind: "schedule", itemId: first.itemId!, schedule: "30 10 * * 1-5" });
    return "Moved to 10:30";
  });
  await send({ kind: "send", text: "Move the morning briefing to 10:30 on weekdays" }, 2);
  await vi.advanceTimersByTimeAsync(1);
  const after = host.query(actor, { page: "agent", ref });
  expect(after.schedules).toMatchObject([{ id: before.schedules[0].id, revision: 2, schedule: { expr: "30 10 * * 1-5" } }]);
  expect(after.items).toHaveLength(1);
  expect(turn).toHaveBeenCalledOnce();
});

it("never applies a workspace stop addressed to a previously joined owner", async () => {
  await boot("observe");
  const wrong = await host.submit(actor, { requestId: randomUUID(), target: null, expectedHostId: randomUUID(),
    expectedRevision: 0, intent: { kind: "stopAll" } });
  expect(wrong.status).toBe("blocked");
  expect(host.query(actor, { page: "roster" }).agents[0].state).toBe("active");
});

it.runIf(process.platform === "linux").each(["approval", "scheduled"])("executes one exact local edit via %s", async (scenario) => {
  const project = join(dir, "fixture");
  mkdirSync(project);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: project, encoding: "utf8",
    env: { PATH: "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: devNull } }).trim();
  git("init", "-q", "--template=", "--initial-branch=main");
  writeFileSync(join(project, "file.txt"), "original");
  git("add", "file.txt");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "fixture");
  const commit = git("rev-parse", "HEAD");
  options.projects = () => [project];
  options.env!.OMP_UI_AGENT_WORKERS = JSON.stringify([{ label: "Local edit", project, commit, files: [{ path: "file.txt" }] }]);
  const { resources } = await boot("act");
  const { id: grantId } = await send({ kind: "grant", grant: { resourceId: resources[0].id, source: "worker", verb: "delegate",
    effect: scenario === "approval" ? "prompt" : "allow", expiresAt: null, fields: ["task"] } }, 2);
  const finished = Promise.withResolvers<void>();
  const changed = options.onChange;
  turn.mockImplementation(async ({ launch, invoke }) => {
    if (!launch.worker) {
      await invoke({ kind: "startWorker", grantId, text: "Fix file.txt locally" });
      return "Review the worker";
    }
    const fileGrantId = launch.worker.sources[0];
    await invoke({ kind: "editTrackedText", fileGrantId, expectedHash: launch.worker.files[fileGrantId], text: "fixed" });
    return "Fixed locally";
  });
  vi.mocked(changed).mockImplementation(() => {
    if (!host.isReady()) return;
    const worker = host.query(actor, { page: "agent", ref }).workers?.[0];
    if (worker?.status === "delivered") finished.resolve();
    else if (worker && worker.status !== "running") finished.reject(new Error(`Unexpected worker status ${worker.status}`));
  });
  if (scenario === "scheduled") await recurring(`Use grant ${grantId}.`);
  else {
    await send({ kind: "send", text: "Please fix file.txt locally" }, 3);
    await vi.advanceTimersByTimeAsync(1);
    const { decisions, workers } = host.query(actor, { page: "agent", ref });
    expect(workers).toEqual([]);
    expect(decisions[0]?.effect).toContain(commit);
    const decision = decisions[0];
    const intent = { kind: "decide", decisionId: decision.id, digest: decision.digest, verdict: "approve" } as const;
    await send(intent, decision.revision);
    expect((await host.submit(actor, { requestId: randomUUID(), target: ref, expectedRevision: decision.revision, intent })).status).toBe("duplicate");
    await vi.advanceTimersByTimeAsync(1);
  }
  await finished.promise;
  const { workers } = host.query(actor, { page: "agent", ref });
  expect(workers).toHaveLength(1);
  expect(workers![0].diff).toContain("fixed");
  expect(readFileSync(join(workers![0].worktree, "file.txt"), "utf8")).toBe("fixed");
  expect(readFileSync(join(project, "file.txt"), "utf8")).toBe("original");
  expect(turn).toHaveBeenCalledTimes(2);
});

it.each(["exact", "unassigned", "partial"])("limits Observe briefing status to an %s peer grant", async scenario => {
  const id = randomUUID();
  const peer = { hostId: randomUUID(), agentId: randomUUID() };
  vi.spyOn(AgentPeers.prototype, "list").mockReturnValue([{ id, peer, verb: "status", label: "Fixture", source: "peer", fields: ["pending"] }]);
  vi.spyOn(AgentPeers.prototype, "allows").mockReturnValue(true);
  const remote = vi.spyOn(AgentPeers.prototype, "invoke").mockResolvedValue('{"pending":2}');
  await boot("observe");
  const grant = await send({ kind: "grant", grant: { source: "peer", peer, resourceId: id, effect: "allow", verb: "status",
    fields: ["pending"], expiresAt: null } }, 2);
  turn.mockImplementation(async ({ invoke }) => {
    const result = await invoke({ kind: "askPeer", grantId: grant.id, text: "Status" });
    expect(result).toContain("pending");
    return "2 pending";
  });
  await recurring(scenario === "exact" ? `Status ${grant.id}` : scenario === "partial" ? `${grant.id}x` : "Not assigned");
  expect(turn).toHaveBeenCalledOnce();
  expect(remote).toHaveBeenCalledTimes(scenario === "exact" ? 1 : 0);
  if (scenario === "exact") expect(host.query(actor, { page: "thread", ref }).messages.at(-1)?.text).toBe("2 pending");
});
