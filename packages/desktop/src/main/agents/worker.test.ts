import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { AgentStore, hash } from "@omp-ui/core/agents/store";
import { agentTools, parseAgentTool } from "@omp-ui/core/agents/tools";
import type { AgentIntent } from "@omp-ui/core/agents/types";
import { ModelCatalog } from "./catalog";
import { Commitments } from "./commitments";
import type { startModelBroker } from "./model-broker";
import type { NativeTurn } from "./native";
import { AgentWorkers, startWorker } from "./worker";
import { WorkerTree } from "./worker-tree";

type Script = (turn: NativeTurn) => Promise<string>;

function fixture(script: Script, effect: "allow" | "prompt" = "allow") {
  const dir = mkdtempSync(join(tmpdir(), "worker-lifecycle-"));
  const registryDir = join(dir, "registry");
  const project = join(dir, "fixture");
  const hostId = randomUUID();
  const store = new AgentStore({ registryDir, hostId });
  const git = (...args: string[]) => execFileSync("git", args, {
    cwd: project, encoding: "utf8", env: { PATH: "/usr/bin:/bin", GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: "1" },
  }).trim();
  mkdirSync(project);
  git("init", "--quiet", "--template=", "--initial-branch=main");
  writeFileSync(join(project, "task.txt"), "pinned\n");
  writeFileSync(join(project, ".gitignore"), "ignored\n");
  writeFileSync(join(project, ".gitattributes"), "task.txt filter=trap\n");
  symlinkSync("task.txt", join(project, "alias"));
  git("add", ".");
  const commit = () => git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "fixture");
  commit();
  const spec = { project, label: "Fix fixture", commit: git("rev-parse", "HEAD"),
    files: [{ path: "task.txt" }, { path: "new.txt", create: true }],
    tests: [{ image: `registry.invalid/test@sha256:${"1".repeat(64)}`, argv: ["test-command"] }] };
  writeFileSync(join(project, "task.txt"), "new head\n");
  git("add", "task.txt");
  commit();
  writeFileSync(join(project, "task.txt"), "uncommitted\n");
  writeFileSync(join(project, "untracked"), "not authorized");
  const marker = join(dir, "trap");
  mkdirSync(join(project, ".git/hooks"), { recursive: true });
  writeFileSync(join(project, ".git/hooks/post-checkout"), `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o700 });
  git("config", "filter.trap.smudge", `touch '${marker}'`);
  const env: NodeJS.ProcessEnv = {
    OMP_UI_AGENT_WORKERS: JSON.stringify([spec]),
    OMP_UI_AGENT_MODELS: JSON.stringify([{ model: "inert", account: "fixture", endpoint: "http://127.0.0.1:9999/v1/chat/completions",
      credentialRef: "OMP_UI_AGENT_KEY_FIXTURE" }]), OMP_UI_AGENT_KEY_FIXTURE: "synthetic-fixture-credential",
  };
  const catalog = new ModelCatalog(env);
  const operator = { kind: "operator", id: "owner" } as const;
  const now = () => 1000;
  const { id: agentId } = store.apply(operator, { requestId: randomUUID(), target: null, expectedRevision: 0,
    intent: { kind: "create", name: "Test", purpose: "private purpose", avatar: "A", modelId: catalog.available()[0].id, timeZone: "UTC" } }, now());
  const ref = { hostId, agentId };
  const apply = (intent: AgentIntent, revision: number) => store.apply(operator,
    { requestId: randomUUID(), target: ref, expectedRevision: revision, intent }, now());
  const projects = [project];
  const close = vi.fn(async () => {});
  const broker = vi.fn<typeof startModelBroker>(async options => {
    const call = randomUUID();
    const reservation = options.budget!.reserve({ ...options, worker: true }, call, 8);
    reservation.settle({ callId: call, input: 5, output: 8 });
    return { binding: { baseUrl: "http://127.0.0.1:8888/v1", capability: "a".repeat(64), model: "inert", maxTokens: 2048 },
      denial: undefined, close };
  });
  const turn = vi.fn(script);
  const options = { registryDir, store, projects: () => projects, now, env, catalog, ompPath: () => "/fixture/omp",
    changed: vi.fn(), broker, turn,
    probe: vi.fn(async () => ({ key: "test", version: "inert", transport: "rpc-host-tools" as const })) };
  const workers = new AgentWorkers(options);
  onTestFinished(async () => {
    await workers.dispose();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const [resource] = workers.list();
  apply({ kind: "edit", patch: { mode: "act", dailyCalls: 4, dailyTokens: 500_000 } }, 1);
  apply({ kind: "grant", grant: { source: "worker", resourceId: resource.id, verb: "delegate", fields: resource.fields,
    effect, expiresAt: null } }, 2);
  const grant = store.snapshot(operator, { page: "agent", ref }).grants[0];
  apply({ kind: "send", text: "parent-private-history" }, 3);
  const [execution] = store.claimDue(now(), 1);
  const controller = new AbortController();
  const start = () => startWorker({ workers, execution, signal: controller.signal }, { grant, text: "fix task" });
  return { project, store, marker, spec, resource, grant, agentId, env, workers, start, execution, options, close, projects, apply };
}

describe.skipIf(process.platform !== "linux")("restricted agent workers", () => {
  it.each(["direct", "assignment", "withdrawn"])("spends one exact prompt claim for %s", async source => {
    const f = fixture(async () => "Review the fix", "prompt");
    const { store, grant, workers, execution, agentId } = f;
    const work = new Commitments(store, f.options.now);
    const operator = { kind: "operator", id: "owner" } as const;
    const text = "fix task";
    if (source === "assignment") {
      const id = randomUUID();
      store.db.prepare(`INSERT INTO items(id,agentId,actor,kind,summary,quote,state,urgent,updatedAt)
        VALUES(?,?,?,'assignment','Fix',?,'active',0,1000)`).run(id, agentId, JSON.stringify(operator), `use ${grant.id}x`);
      store.db.prepare("UPDATE executions SET itemId=?,kind='check' WHERE id=?").run(id, execution.id);
      execution.itemId = id;
      execution.kind = "check";
      expect(() => workers.approval(execution, grant, text)).toThrow();
      store.db.prepare("UPDATE items SET quote=? WHERE id=?").run(`use ${grant.id}.`, id);
    }
    await expect(f.start()).rejects.toThrow();
    const effect = { intent: { kind: "startWorker" as const, grantId: grant.id, text }, resourceId: grant.resourceId,
      resourceRevision: grant.revision, evidence: [grant.id], limits: workers.approval(execution, grant, text) };
    const decision = work.createDecision(execution, effect);
    expect(decision.effect).toContain(f.spec.commit);
    expect(work.submit(operator, { requestId: randomUUID(), target: { hostId: store.hostId, agentId }, expectedRevision: 1,
      intent: { kind: "decide", decisionId: decision.id, digest: decision.digest, verdict: "approve" } }).status).toBe("accepted");
    const [run] = store.claimDue(1000, 1);
    const claim = work.claimDecision(run, effect)!;
    const invoke = (id?: string, task = text) => workers.invoke(run, grant, task, new AbortController().signal, id);
    await expect(invoke()).rejects.toThrow();
    await expect(invoke(randomUUID())).rejects.toThrow();
    await expect(invoke(claim.id, text + " ")).rejects.toThrow();
    if (source === "withdrawn") {
      f.options.turn.mockImplementationOnce(async ({ launch, invoke }) => {
        store.db.prepare("UPDATE effects SET status='blocked' WHERE id=?").run(claim.id);
        await invoke({ kind: "editTrackedText", fileGrantId: launch.worker!.sources[0], expectedHash: hash("pinned\n"), text: "changed" });
        return "unexpected";
      });
      await expect(invoke(claim.id)).rejects.toThrow();
      expect(workers.details(agentId)[0].transcript).not.toContain("Edited task.txt");
    } else await expect(invoke(claim.id)).resolves.toContain("Review the fix");
    await expect(invoke(claim.id)).rejects.toThrow();
    expect(f.options.turn).toHaveBeenCalledTimes(1);
  });
  it("binds the whole operator grant to one registered project, commit, file and test bundle", () => {
    const { env, resource, projects, spec, workers } = fixture(async () => "done");
    expect(resource).toMatchObject({ source: "worker", fields: ["task"], verb: "delegate" });
    for (const change of [{ commit: "HEAD" }, { files: [{ path: "../file" }] }, { files: [{ path: ".git/hooks/pre-commit" }] },
      { tests: [{ image: "registry.invalid/test:latest", argv: ["test-command"] }] }, { shell: true }]) {
      env.OMP_UI_AGENT_WORKERS = JSON.stringify([{ ...spec, ...change }]);
      expect(workers.list()).toEqual([]);
    }
    env.OMP_UI_AGENT_WORKERS = JSON.stringify([{ ...spec, tests: [] }]);
    expect(workers.list()[0].id).not.toBe(resource.id);
    projects.length = 0;
    expect(workers.list()).toEqual([]);
  });

  it("rejects symlink blobs, missing tracked files and creates over existing paths before checkout", async () => {
    const f = fixture(async () => "unused");
    for (const file of [{ path: "alias", create: false }, { path: "missing", create: false }, { path: "task.txt", create: true }]) {
      const tree = new WorkerTree(f.options.registryDir, randomUUID());
      try {
        await expect(tree.prepare({ ...f.spec, files: [file] }, new AbortController().signal)).rejects.toThrow();
        expect(existsSync(tree.path)).toBe(false);
      } finally { await tree.cleanup(); }
    }
  });

  it("reclaims only an unchanged owned checkout after success", async () => {
    let tree = "";
    const f = fixture(async () => {
      tree = f.workers.details(f.agentId)[0].worktree;
      return "No changes required";
    });
    await (await f.start()).result;
    expect(tree).toContain("worker-");
    expect(existsSync(tree)).toBe(false);
    expect(f.workers.details(f.agentId)[0]).toMatchObject({ worktree: "", status: "delivered" });
  });

  it("isolates a pinned checkout, persists only scoped results and preserves a reviewable diff", async () => {
    let tree = "";
    let visible: string[] = [];
    const f = fixture(async ({ input, launch, invoke, onFrame }) => {
      const role = launch.worker!;
      const job = JSON.parse(input);
      visible = agentTools(role).map(tool => tool.name);
      expect(parseAgentTool("agent_startWorker", { grantId: f.grant.id, text: "recurse" }, role)).toBeNull();
      expect(input).not.toMatch(/parent-private|private purpose|fixture-credential|test-command/);
      expect(job.task).toBe("fix task");
      expect(job.tests[0].testId).toEqual(role.tests[0]);
      onFrame!({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "Investigating" } }, 42);
      const [detail] = f.workers.details(f.agentId);
      tree = detail.worktree;
      expect(detail.transcript).toContain("Investigating");
      expect(launch.cwd).not.toBe(tree);
      expect(existsSync(join(tree, "untracked"))).toBe(false);
      expect(readFileSync(join(tree, "task.txt"), "utf8")).toBe("pinned\n");
      expect(job.files[0].expectedHash).toBe(hash("pinned\n"));
      expect(await invoke({ kind: "lookup", grantId: role.sources[0] })).toContain("pinned");
      await invoke({ kind: "editTrackedText", fileGrantId: role.sources[0], expectedHash: hash("pinned\n"), text: "fixed\n" });
      await invoke({ kind: "editTrackedText", fileGrantId: role.sources[1], expectedHash: null, text: "new\n" });
      return "Review the fix";
    });
    const handle = await f.start();
    await expect(f.start()).rejects.toThrow();
    expect(JSON.parse(await handle.result)).toMatchObject({ untrusted: true, workerId: handle.id, reply: "Review the fix" });
    expect(visible).toEqual(["agent_editTrackedText", "agent_lookup", "agent_report", "agent_runApprovedTest"]);
    expect(f.workers.details(randomUUID())).toEqual([]);
    const [detail] = f.workers.details(f.agentId);
    expect(detail.status).toBe("delivered");
    expect(detail.diff).toContain("fixed");
    expect(detail.diff).toContain("new.txt");
    expect(existsSync(f.marker)).toBe(false);
    expect(readFileSync(join(tree, "new.txt"), "utf8")).toBe("new\n");
    expect(readFileSync(join(f.project, "task.txt"), "utf8")).toBe("uncommitted\n");
    expect(f.store.db.prepare("SELECT authorizationId,rootId,status FROM allocations WHERE executionId=?").get(handle.id))
      .toMatchObject({ authorizationId: f.agentId, rootId: f.execution.rootId, status: "settled" });
    expect(f.store.db.prepare("SELECT hash FROM inbox WHERE eventKey=?").get(handle.id)?.hash).toBe(hash("Review the fix"));
    await f.workers.dispose();
    const restarted = new AgentWorkers(f.options);
    expect(restarted.details(f.agentId)).toEqual([detail]);
    await expect(restarted.invoke(f.execution, f.grant, "retry", new AbortController().signal)).rejects.toThrow();
    await restarted.dispose();
  });

  it("joins child termination before removing a clean tree on stop", async () => {
    const ready = Promise.withResolvers<void>();
    const exited = Promise.withResolvers<void>();
    const f = fixture(async ({ signal }) => {
      ready.resolve();
      await exited.promise;
      signal.throwIfAborted();
      return "must not arrive";
    });
    const handle = await f.start();
    await Promise.race([ready.promise, handle.result]);
    const tree = f.workers.details(f.agentId)[0].worktree;
    const stop = handle.stop();
    expect(existsSync(tree)).toBe(true);
    expect(f.close).not.toHaveBeenCalled();
    exited.resolve();
    await stop;
    await expect(handle.result).rejects.toThrow();
    expect(f.close).toHaveBeenCalledOnce();
    expect(existsSync(tree)).toBe(false);
    expect(f.workers.details(f.agentId)[0].status).toBe("cancelled");
  });

  it("rechecks authority before edits and release, retaining even ignored human changes", async () => {
    let tree = "";
    const f = fixture(async ({ launch, invoke }) => {
      tree = f.workers.details(f.agentId)[0].worktree;
      writeFileSync(join(tree, "ignored"), "human work");
      f.apply({ kind: "revoke", grantId: f.grant.id }, f.grant.revision);
      await expect(invoke({ kind: "editTrackedText", fileGrantId: launch.worker!.sources[0],
        expectedHash: hash("pinned\n"), text: "unauthorized" })).rejects.toThrow();
      return "must not arrive";
    });
    const handle = await f.start();
    await expect(handle.result).rejects.toThrow();
    expect(readFileSync(join(tree, "ignored"), "utf8")).toBe("human work");
    expect(readFileSync(join(tree, "task.txt"), "utf8")).toBe("pinned\n");
    expect(f.store.db.prepare("SELECT 1 FROM results WHERE executionId=?").get(handle.id)).toBeUndefined();
  });

  it("blocks forged authority, zero budget, discovery, expired leases and registration changes before dispatch", async () => {
    const f = fixture(async () => "must not run");
    const invoke = (grant = f.grant) => f.workers.invoke(f.execution, grant, "task", new AbortController().signal);
    await expect(invoke({ ...f.grant, id: randomUUID() })).rejects.toThrow();
    await expect(invoke({ ...f.grant, revision: 2 })).rejects.toThrow();
    f.store.db.exec("UPDATE agents SET dailyCalls=0");
    await expect(invoke()).rejects.toThrow();
    f.store.db.exec("UPDATE agents SET dailyCalls=4; UPDATE executions SET kind='discovery'");
    await expect(invoke()).rejects.toThrow();
    f.store.db.exec("UPDATE executions SET kind='direct',leaseUntil=1000");
    await expect(invoke()).rejects.toThrow();
    f.store.db.exec("UPDATE executions SET leaseUntil=50000");
    f.projects.length = 0;
    await expect(invoke()).rejects.toThrow();
    expect(f.options.probe).not.toHaveBeenCalled();
    expect(f.workers.details(f.agentId)).toEqual([]);
  });

  it("blocks overlapping denials and refuses to promote automatic suggestions to worker assignments", async () => {
    const f = fixture(async () => "unused");
    f.store.db.prepare(`INSERT INTO grants(id,agentId,actor,source,resourceId,verb,fields,effect)
      SELECT ?,agentId,actor,source,resourceId,verb,'[]','deny' FROM grants WHERE id=?`).run(randomUUID(), f.grant.id);
    await expect(f.start()).rejects.toThrow();
    f.store.db.exec("DELETE FROM grants WHERE effect='deny'");
    const id = randomUUID();
    f.store.db.prepare(`INSERT INTO items(id,agentId,actor,kind,summary,quote,state,urgent,updatedAt)
      VALUES(?,?,?,'suggestion','Fix',?,'active',0,1000)`).run(id, f.agentId, JSON.stringify({ kind: "operator", id: "owner" }), f.grant.id);
    f.store.db.prepare("UPDATE executions SET itemId=?,kind='check' WHERE id=?").run(id, f.execution.id);
    f.execution.itemId = id;
    f.execution.kind = "check";
    await expect(f.start()).rejects.toThrow();
    expect(f.workers.details(f.agentId)).toEqual([]);
  });

  it("does not start inference when approval disappears during isolation preparation", async () => {
    const f = fixture(async () => "must not run");
    f.options.probe.mockImplementationOnce(async () => {
      f.env.OMP_UI_AGENT_WORKERS = JSON.stringify([{ ...f.spec, commit: "b".repeat(40) }]);
      return { key: "test", version: "inert", transport: "rpc-host-tools" as const };
    });
    const handle = await f.start();
    await expect(handle.result).rejects.toThrow();
    expect(f.options.broker).not.toHaveBeenCalled();
    expect(f.workers.details(f.agentId)[0].status).toBe("blocked");
  });
});
