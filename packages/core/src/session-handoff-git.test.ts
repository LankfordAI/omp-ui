import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FleetGitBundleService, snapshotLocalWipCommit, type FleetGitRunner } from "./fleet-git-bundle";
import type { FleetRequester } from "./fleet";
import { FLEET_GIT_BUNDLE_MAX_BYTES } from "./fleet-git-sync";
import { git, type GitOptions } from "./git";
import { resolveProjectCloneUrl } from "./project-copy";
import {
  cleanupSyncRefs,
  materializeHandoffWorktree,
  preflightHandoffWorktree,
} from "./session-handoff-git";
import { mintWorktreePath } from "./worktree";

const REQUESTER: FleetRequester = {
  instanceId: "dispatcher-1",
  label: "workstation",
  kind: "user",
  sourceTabId: null,
};

const tempRoots: string[] = [];
function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempRoots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

async function initRepo(dir: string): Promise<void> {
  fs.mkdirSync(dir, { recursive: true });
  await git(dir, ["init", "-q", "-b", "main"]);
  await git(dir, ["config", "user.name", "Test User"]);
  await git(dir, ["config", "user.email", "test@example.com"]);
}

async function commitFile(repo: string, rel: string, content: string | Buffer, message: string): Promise<string> {
  const full = path.join(repo, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
  await git(repo, ["add", rel]);
  await git(repo, ["commit", "-m", message]);
  return (await git(repo, ["rev-parse", "HEAD"])).trim();
}

async function cloneRepo(source: string, target: string): Promise<void> {
  await git(path.dirname(target), ["clone", "-q", source, target]);
  await git(target, ["config", "user.name", "Test User"]);
  await git(target, ["config", "user.email", "test@example.com"]);
}

/** Transfers `branch` from `sourceRepo` into `syncId` on `targetRepo` via the real bundle service. */
async function transferBundle(
  sourceRepo: string,
  targetRepo: string,
  worktreePath: string,
  branch: string,
  baseRef: string | null,
  includeDirty: boolean,
  syncId: string,
): Promise<{ branchSha: string; baseSha: string | null; headSha: string }> {
  const root = tempDir("omp-ui-handoff-bundle-");
  const sourceService = new FleetGitBundleService({ tmpDir: path.join(root, "src") });
  const targetService = new FleetGitBundleService({ tmpDir: path.join(root, "dst") });
  const start = await sourceService.pullStart("owner", {
    requester: REQUESTER,
    worktreePath,
    baseRef,
    branch,
    includeDirty,
  });
  if (start.status !== "accepted") throw new Error(`pullStart refused: ${start.reason}`);
  const push = targetService.pushStart("owner", {
    requester: REQUESTER,
    projectCwd: targetRepo,
    syncId,
    totalBytes: start.totalBytes,
  });
  if (push.status !== "accepted") throw new Error(`pushStart refused: ${push.reason}`);
  let seq = 0;
  for (;;) {
    const chunk = sourceService.pullChunk("owner", { requester: REQUESTER, transferId: start.transferId });
    if (chunk.status === "refused") throw new Error(chunk.reason);
    const pushed = targetService.pushChunk("owner", { requester: REQUESTER, transferId: push.transferId, seq, data: chunk.data });
    if (pushed.status === "refused") throw new Error(pushed.reason);
    seq += 1;
    if (chunk.done) break;
  }
  const finish = await targetService.pushFinish(
    "owner",
    { requester: REQUESTER, transferId: push.transferId },
    { resolveProjectDir: (projectCwd) => projectCwd },
  );
  if (finish.status !== "accepted") throw new Error(`pushFinish refused: ${finish.reason}`);
  if (typeof start.branchSha !== "string") throw new Error("pullStart did not report branchSha");
  return { branchSha: start.branchSha, baseSha: start.baseSha ?? null, headSha: start.headSha };
}

async function setupSourceAndTarget(): Promise<{
  root: string;
  source: string;
  target: string;
  worktreesRoot: string;
  baseSha: string;
  branchSha: string;
}> {
  const root = tempDir("omp-ui-handoff-git-");
  const source = path.join(root, "source");
  const target = path.join(root, "target");
  const worktreesRoot = path.join(root, "worktrees");
  await initRepo(source);
  fs.writeFileSync(path.join(source, "remove.txt"), "remove me\n");
  fs.writeFileSync(path.join(source, "src.txt"), "base\n");
  fs.writeFileSync(path.join(source, "bin.dat"), Buffer.from("base"));
  await git(source, ["add", "remove.txt", "src.txt", "bin.dat"]);
  await git(source, ["commit", "-m", "base"]);
  const baseSha = (await git(source, ["rev-parse", "HEAD"])).trim();
  await git(source, ["checkout", "-q", "-b", "feature"]);
  fs.writeFileSync(path.join(source, "src.txt"), "feature\n");
  await git(source, ["add", "src.txt"]);
  await git(source, ["commit", "-m", "feature"]);
  const branchSha = (await git(source, ["rev-parse", "HEAD"])).trim();
  await cloneRepo(source, target);
  // The source has feature checked out (clone's remote HEAD); target runs on
  // main with no local feature branch so branch-absent paths are exercised.
  await git(target, ["checkout", "-q", "-b", "main", "origin/main"]);
  await git(target, ["branch", "-D", "feature"]);
  return { root, source, target, worktreesRoot, baseSha, branchSha };
}

describe("resolveProjectCloneUrl (issue #1858)", () => {
  it("reports https, ssh, and none remotes", async () => {
    const root = tempDir("omp-ui-clone-url-");
    for (const [name, remote, expected] of [
      ["https", "https://github.com/Acme/App.git", { repositoryUrl: "https://github.com/Acme/App", remote: "https" }],
      ["ssh", "git@github.com:Acme/App.git", { repositoryUrl: "https://github.com/Acme/App", remote: "ssh" }],
      ["none", null, { repositoryUrl: null, remote: "none" }],
    ] as const) {
      const repo = path.join(root, name);
      await initRepo(repo);
      if (remote !== null) await git(repo, ["remote", "add", "origin", remote]);
      await expect(resolveProjectCloneUrl(repo)).resolves.toEqual(expected);
    }
  });
});

describe("session handoff git helpers (issue #1858)", () => {
  it("preflights clean branches, allows fast-forward, and refuses divergence", async () => {
    const { target, worktreesRoot, baseSha, branchSha } = await setupSourceAndTarget();
    const clean = await preflightHandoffWorktree(target, "feature", branchSha, worktreesRoot);
    expect(clean).toEqual({
      ok: true,
      worktreePath: mintWorktreePath(worktreesRoot, target, "feature"),
    });

    await git(target, ["update-ref", "refs/heads/feature", baseSha]);
    const fastForward = await preflightHandoffWorktree(target, "feature", branchSha, worktreesRoot);
    expect(fastForward.ok).toBe(true);

    const diverge = await commitFile(target, "diverge.txt", "x", "diverge");
    await git(target, ["update-ref", "refs/heads/feature", diverge]);
    const refused = await preflightHandoffWorktree(target, "feature", branchSha, worktreesRoot);
    expect(refused).toMatchObject({ ok: false, reason: 'target branch "feature" already has commits the source lacks' });
  });

  it("refuses a checked-out branch, an existing worktree path, a non-git checkout, and checkout sessions pass", async () => {
    const { target, worktreesRoot, branchSha } = await setupSourceAndTarget();
    await git(target, ["update-ref", "refs/heads/feature", branchSha]);
    await git(target, ["checkout", "-q", "feature"]);
    expect(await preflightHandoffWorktree(target, "feature", branchSha, worktreesRoot)).toMatchObject({
      ok: false,
      reason: expect.stringContaining('is checked out in'),
    });

    await git(target, ["checkout", "-q", "main"]);
    await git(target, ["branch", "-D", "feature"]);
    const existingPath = mintWorktreePath(worktreesRoot, target, "feature");
    fs.mkdirSync(existingPath, { recursive: true });
    expect(await preflightHandoffWorktree(target, "feature", branchSha, worktreesRoot)).toMatchObject({
      ok: false,
      reason: expect.stringContaining("worktree path already exists"),
    });

    expect(await preflightHandoffWorktree(target, null, null, worktreesRoot)).toEqual({
      ok: true,
      worktreePath: null,
    });
    const plain = path.join(path.dirname(target), "plain");
    fs.mkdirSync(plain);
    expect(await preflightHandoffWorktree(plain, null, null, worktreesRoot)).toMatchObject({
      ok: false,
      reason: expect.stringContaining("is not a git checkout"),
    });
  });

  it("materializes a clean branch, fast-forwards an existing branch, and cleans sync refs", async () => {
    const { source, target, worktreesRoot, baseSha, branchSha } = await setupSourceAndTarget();
    const transferred = await transferBundle(source, target, source, "feature", "main", false, "handoff-clean");
    expect(transferred.branchSha).toBe(branchSha);
    expect(transferred.baseSha).toBe(baseSha);
    expect(transferred.headSha).toBe(branchSha);

    const first = await materializeHandoffWorktree({
      projectCwd: target,
      worktreesRoot,
      branch: "feature",
      base: "main",
      baseSha,
      branchSha,
      headSha: branchSha,
      dirtyCount: 0,
      syncId: "handoff-clean",
      baseSyncId: null,
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.materialized.worktree).toEqual({
      path: mintWorktreePath(worktreesRoot, target, "feature"),
      branch: "feature",
      base: "main",
    });
    expect(first.materialized.appliedDirty).toBe(false);
    expect(fs.readFileSync(path.join(first.materialized.worktree.path, "src.txt"), "utf8")).toBe("feature\n");
    await cleanupSyncRefs(target, ["handoff-clean"]);
    await expect(git(target, ["rev-parse", "--verify", "--quiet", "refs/omp-ui/sync/handoff-clean"])).rejects.toThrow();

    // Existing target branch fast-forwards from base to feature.
    await cleanupSyncRefs(target, []);
    await fs.rmSync(first.materialized.worktree.path, { recursive: true, force: true });
    await git(target, ["worktree", "prune"]);
    await git(target, ["update-ref", "refs/heads/feature", baseSha]);
    await transferBundle(source, target, source, "feature", "main", false, "handoff-ff");
    const second = await materializeHandoffWorktree({
      projectCwd: target,
      worktreesRoot,
      branch: "feature",
      base: "main",
      baseSha,
      branchSha,
      headSha: branchSha,
      dirtyCount: 0,
      syncId: "handoff-ff",
      baseSyncId: null,
    });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect((await git(target, ["rev-parse", "refs/heads/feature"])).trim()).toBe(branchSha);
    expect(fs.readFileSync(path.join(second.materialized.worktree.path, "src.txt"), "utf8")).toBe("feature\n");
  });

  it("carries tracked edits, untracked files, binary content, and deletions as unstaged/untracked", async () => {
    const { source, target, worktreesRoot, baseSha, branchSha } = await setupSourceAndTarget();
    // Dirty the source worktree without committing it.
    fs.writeFileSync(path.join(source, "src.txt"), "dirty tracked\n");
    fs.writeFileSync(path.join(source, "new.txt"), "untracked file\n");
    fs.writeFileSync(path.join(source, "bin.dat"), Buffer.from([0, 1, 2, 3, 4]));
    fs.writeFileSync(path.join(source, "newbin.dat"), Buffer.from([9, 8, 7]));
    fs.rmSync(path.join(source, "remove.txt"));
    const wipSha = await snapshotLocalWipCommit(source);
    expect(wipSha).not.toBe(branchSha);

    const transferred = await transferBundle(source, target, source, "feature", "main", true, "handoff-wip");
    expect(transferred.headSha).toBe(wipSha);
    expect(transferred.branchSha).toBe(branchSha);

    const diffOptions: GitOptions[] = [];
    const runGit: FleetGitRunner = (cwd, args, options) => {
      if (args[0] === "diff" && args.includes("--binary")) diffOptions.push(options ?? {});
      return git(cwd, args, options);
    };
    const result = await materializeHandoffWorktree({
      projectCwd: target,
      worktreesRoot,
      branch: "feature",
      base: "main",
      baseSha,
      branchSha,
      headSha: wipSha,
      dirtyCount: 5,
      syncId: "handoff-wip",
      baseSyncId: null,
      runGit,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.materialized.appliedDirty).toBe(true);
    expect(diffOptions).toHaveLength(1);
    expect(diffOptions[0]!.maxBuffer).toBe(FLEET_GIT_BUNDLE_MAX_BYTES);
    const wt = result.materialized.worktree.path;
    expect(fs.readFileSync(path.join(wt, "src.txt"), "utf8")).toBe("dirty tracked\n");
    expect(fs.readFileSync(path.join(wt, "new.txt"), "utf8")).toBe("untracked file\n");
    expect(fs.readFileSync(path.join(wt, "bin.dat"))).toEqual(Buffer.from([0, 1, 2, 3, 4]));
    expect(fs.readFileSync(path.join(wt, "newbin.dat"))).toEqual(Buffer.from([9, 8, 7]));
    expect(fs.existsSync(path.join(wt, "remove.txt"))).toBe(false);
    const status = await git(wt, ["status", "--porcelain"]);
    expect(status).toContain("?? new.txt");
    expect(status).toContain("?? newbin.dat");
    expect(status).toMatch(/ src\.txt/);
    expect(status).toMatch(/ remove\.txt/);
    expect((await git(target, ["rev-parse", "refs/heads/feature"])).trim()).toBe(branchSha);
  });

  it("refuses a dirty submodule gitlink change and rolls back the worktree and branch", async () => {
    const { source, target, worktreesRoot, baseSha, branchSha } = await setupSourceAndTarget();
    const indexDir = tempDir("omp-ui-gitlink-");
    const env = { GIT_INDEX_FILE: path.join(indexDir, "index") };
    await git(source, ["read-tree", branchSha], { env });
    await git(source, ["update-index", "--add", "--cacheinfo", `160000,${"c".repeat(40)},submod`], { env });
    const tree = (await git(source, ["write-tree"], { env })).trim();
    const headSha = (
      await git(source, ["commit-tree", tree, "-p", branchSha, "-m", "add gitlink"], { env })
    ).trim();
    await git(source, ["update-ref", "refs/heads/feature", headSha]);
    await transferBundle(source, target, source, "feature", "main", false, "handoff-gitlink");

    const refused = await materializeHandoffWorktree({
      projectCwd: target,
      worktreesRoot,
      branch: "feature",
      base: "main",
      baseSha,
      branchSha,
      headSha,
      dirtyCount: 1,
      syncId: "handoff-gitlink",
      baseSyncId: null,
    });
    expect(refused).toEqual({ ok: false, reason: "submodule changes cannot be carried; commit and push them first" });
    const pathAfter = mintWorktreePath(worktreesRoot, target, "feature");
    expect(fs.existsSync(pathAfter)).toBe(false);
    await expect(git(target, ["rev-parse", "--verify", "--quiet", "refs/heads/feature"])).rejects.toThrow();
  });

  it("rollback removes a new worktree and restores an existing branch", async () => {
    const { source, target, worktreesRoot, baseSha, branchSha } = await setupSourceAndTarget();
    await git(target, ["update-ref", "refs/heads/feature", baseSha]);
    await transferBundle(source, target, source, "feature", "main", false, "handoff-rollback");
    const result = await materializeHandoffWorktree({
      projectCwd: target,
      worktreesRoot,
      branch: "feature",
      base: "main",
      baseSha,
      branchSha,
      headSha: branchSha,
      dirtyCount: 0,
      syncId: "handoff-rollback",
      baseSyncId: null,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    await result.materialized.rollback();
    expect(fs.existsSync(result.materialized.worktree.path)).toBe(false);
    expect((await git(target, ["rev-parse", "refs/heads/feature"])).trim()).toBe(baseSha);
  });

  it("rollback force-removes a dirty carried worktree and restores the branch ref", async () => {
    const { source, target, worktreesRoot, baseSha, branchSha } = await setupSourceAndTarget();
    fs.writeFileSync(path.join(source, "src.txt"), "dirty tracked\n");
    fs.writeFileSync(path.join(source, "new.txt"), "untracked file\n");
    const wipSha = await snapshotLocalWipCommit(source);
    const transferred = await transferBundle(source, target, source, "feature", "main", true, "handoff-rollback-dirty");
    expect(transferred.headSha).toBe(wipSha);
    expect(transferred.branchSha).toBe(branchSha);
    await git(target, ["update-ref", "refs/heads/feature", baseSha]);
    const result = await materializeHandoffWorktree({
      projectCwd: target,
      worktreesRoot,
      branch: "feature",
      base: "main",
      baseSha,
      branchSha,
      headSha: transferred.headSha,
      dirtyCount: 2,
      syncId: "handoff-rollback-dirty",
      baseSyncId: null,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.materialized.appliedDirty).toBe(true);
    const wt = result.materialized.worktree.path;
    const dirtyStatus = await git(wt, ["status", "--porcelain"]);
    expect(dirtyStatus).toMatch(/ src\.txt/);
    expect(dirtyStatus).toContain("?? new.txt");
    await result.materialized.rollback();
    expect(fs.existsSync(wt)).toBe(false);
    expect((await git(target, ["rev-parse", "refs/heads/feature"])).trim()).toBe(baseSha);
    const listed = await git(target, ["worktree", "list", "--porcelain"]);
    expect(listed).not.toContain(wt);
  });

  it("allows a fast-forward preflight when the source commit is absent and materializes after the bundle lands", async () => {
    const root = tempDir("omp-ui-handoff-late-ff-");
    const source = path.join(root, "source");
    const target = path.join(root, "target");
    const worktreesRoot = path.join(root, "worktrees");
    await initRepo(source);
    const baseSha = await commitFile(source, "src.txt", "base\n", "base");
    await cloneRepo(source, target);
    await git(source, ["checkout", "-q", "-b", "feature"]);
    const branchSha = await commitFile(source, "src.txt", "feature\n", "feature");
    await expect(git(target, ["cat-file", "-e", branchSha])).rejects.toThrow();
    await git(target, ["update-ref", "refs/heads/feature", baseSha]);

    const preflight = await preflightHandoffWorktree(target, "feature", branchSha, worktreesRoot);
    expect(preflight).toEqual({
      ok: true,
      worktreePath: mintWorktreePath(worktreesRoot, target, "feature"),
    });

    const transferred = await transferBundle(source, target, source, "feature", "main", false, "handoff-late-ff");
    expect(transferred.headSha).toBe(branchSha);
    const result = await materializeHandoffWorktree({
      projectCwd: target,
      worktreesRoot,
      branch: "feature",
      base: "main",
      baseSha,
      branchSha,
      headSha: branchSha,
      dirtyCount: 0,
      syncId: "handoff-late-ff",
      baseSyncId: null,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect((await git(target, ["rev-parse", "refs/heads/feature"])).trim()).toBe(branchSha);
    expect(fs.readFileSync(path.join(result.materialized.worktree.path, "src.txt"), "utf8")).toBe("feature\n");
  });

  it("verifies the base commit SHA and base sync ref when the base branch name is absent locally", async () => {
    const root = tempDir("omp-ui-handoff-base-sha-");
    const source = path.join(root, "source");
    const target = path.join(root, "target");
    const worktreesRoot = path.join(root, "worktrees");
    await initRepo(source);
    const baseSha = await commitFile(source, "src.txt", "base\n", "base");
    await git(source, ["branch", "develop"]);
    await git(source, ["checkout", "-q", "-b", "feature"]);
    const branchSha = await commitFile(source, "src.txt", "feature\n", "feature");
    await cloneRepo(source, target);
    await git(target, ["checkout", "-q", "-b", "main", "origin/main"]);
    await git(target, ["branch", "-D", "feature"]);
    await expect(git(target, ["rev-parse", "--verify", "--quiet", "refs/heads/develop"])).rejects.toThrow();

    const transferred = await transferBundle(source, target, source, "feature", "develop", false, "handoff-base-sha");
    expect(transferred.baseSha).toBe(baseSha);
    expect(transferred.headSha).toBe(branchSha);
    await git(target, ["update-ref", "refs/omp-ui/sync/handoff-base-sha-base", baseSha]);

    const result = await materializeHandoffWorktree({
      projectCwd: target,
      worktreesRoot,
      branch: "feature",
      base: "develop",
      baseSha,
      branchSha,
      headSha: branchSha,
      dirtyCount: 0,
      syncId: "handoff-base-sha",
      baseSyncId: "handoff-base-sha-base",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.materialized.worktree.base).toBe("develop");
    expect((await git(target, ["rev-parse", "refs/heads/feature"])).trim()).toBe(branchSha);
    expect(fs.readFileSync(path.join(result.materialized.worktree.path, "src.txt"), "utf8")).toBe("feature\n");
  });

  it("refuses a mismatched base sync ref and a missing base commit object", async () => {
    const { target, worktreesRoot, baseSha, branchSha } = await setupSourceAndTarget();
    await git(target, ["update-ref", "refs/omp-ui/sync/session-mismatch", branchSha]);
    await git(target, ["update-ref", "refs/omp-ui/sync/base-mismatch", branchSha]);
    expect(
      await materializeHandoffWorktree({
        projectCwd: target,
        worktreesRoot,
        branch: "feature",
        base: "main",
        baseSha,
        branchSha,
        headSha: branchSha,
        dirtyCount: 0,
        syncId: "session-mismatch",
        baseSyncId: "base-mismatch",
      }),
    ).toEqual({ ok: false, reason: "base git bundle sync ref does not match the base commit SHA" });

    await git(target, ["update-ref", "refs/omp-ui/sync/session-missing-base", branchSha]);
    expect(
      await materializeHandoffWorktree({
        projectCwd: target,
        worktreesRoot,
        branch: "feature",
        base: "main",
        baseSha: "d".repeat(40),
        branchSha,
        headSha: branchSha,
        dirtyCount: 0,
        syncId: "session-missing-base",
        baseSyncId: null,
      }),
    ).toEqual({ ok: false, reason: "base commit object is missing on the target" });
    expect(fs.existsSync(mintWorktreePath(worktreesRoot, target, "feature"))).toBe(false);
  });
});
