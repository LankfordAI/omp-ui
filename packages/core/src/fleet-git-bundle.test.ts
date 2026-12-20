import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createDeterministicEphemeralBaseCommit,
  createLocalGitBundle,
  FleetGitBundleService,
  NoNewCommitsError,
  snapshotLocalWipCommit,
  unbundleAndRebaseEphemeralBranch,
  unbundlePulledBranch,
} from "./fleet-git-bundle";
import { FLEET_WORKSPACE_DIR_RE } from "./fleet-workspace";
import {
  defaultPullBranchName,
  FLEET_GIT_BUNDLE_CHUNK_BYTES,
  FLEET_GIT_BUNDLE_MAX_BYTES,
  FLEET_GIT_SYNC_REF_PREFIX,
  isSafeSyncId,
  isValidGitSha,
  sanitizeLocalPullBranchName,
} from "./fleet-git-sync";
import type { FleetRequester } from "./fleet";
import { git } from "./git";

const REQUESTER: FleetRequester = {
  instanceId: "dispatcher-1",
  label: "workstation",
  kind: "user",
  sourceTabId: null,
};

const tempRoots: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

async function initRepo(dir: string): Promise<void> {
  fs.mkdirSync(dir, { recursive: true });
  await git(dir, ["init", "-b", "main"]);
  await git(dir, ["config", "user.name", "Test User"]);
  await git(dir, ["config", "user.email", "test@example.com"]);
}

async function commitFile(dir: string, relPath: string, content: string, message: string): Promise<string> {
  const fullPath = path.join(dir, relPath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content, "utf8");
  await git(dir, ["add", relPath]);
  await git(dir, ["commit", "-m", message]);
  return (await git(dir, ["rev-parse", "HEAD"])).trim();
}

async function cloneRepo(src: string, dest: string): Promise<void> {
  await git(path.dirname(dest), ["clone", src, dest]);
  await git(dest, ["config", "user.name", "Test User"]);
  await git(dest, ["config", "user.email", "test@example.com"]);
}

function readFileChunks(filePath: string, chunkBytes = 16 * 1024): string[] {
  const buf = fs.readFileSync(filePath);
  const chunks: string[] = [];
  for (let offset = 0; offset < buf.length; offset += chunkBytes) {
    chunks.push(buf.subarray(offset, Math.min(buf.length, offset + chunkBytes)).toString("base64"));
  }
  return chunks;
}

afterEach(() => {
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Best-effort test cleanup.
    }
  }
});

describe("fleet-git-sync pure validators and branch helpers", () => {
  it("validates syncIds, git SHAs, and local pull branch names", () => {
    expect(isSafeSyncId("dispatch-123_abc.1")).toBe(true);
    expect(isSafeSyncId("../escape")).toBe(false);
    expect(isSafeSyncId("bad..id")).toBe(false);
    expect(isSafeSyncId("bad.lock")).toBe(false);
    expect(isSafeSyncId("-leading-dash")).toBe(false);

    expect(isValidGitSha("a".repeat(40))).toBe(true);
    expect(isValidGitSha("0123456789abcdef".repeat(4))).toBe(true);
    expect(isValidGitSha("deadbeef")).toBe(false);
    expect(isValidGitSha("g".repeat(40))).toBe(false);

    expect(sanitizeLocalPullBranchName("  fleet/studio/feat-1  ")).toBe("fleet/studio/feat-1");
    expect(sanitizeLocalPullBranchName("refs/heads/fleet/studio/feat-1")).toBe("fleet/studio/feat-1");
    expect(sanitizeLocalPullBranchName("-bad")).toBeNull();
    expect(sanitizeLocalPullBranchName("bad..ref")).toBeNull();
    expect(sanitizeLocalPullBranchName("bad@{1}")).toBeNull();
    expect(sanitizeLocalPullBranchName("bad.lock")).toBeNull();
    expect(sanitizeLocalPullBranchName("bad space")).toBeNull();
  });

  it("derives default pull branch names as fleet/<slug(nickname)>/<short-branch>", () => {
    expect(defaultPullBranchName("Mac Studio", "feature/my-work")).toBe("fleet/mac-studio/my-work");
    expect(defaultPullBranchName("GPU Box #1", "app/main/a1b2c3d4")).toBe("fleet/gpu-box-1/main-a1b2c3d4");
  });
});

describe("FleetGitBundleService and local helpers (real git repos)", () => {
  it("reports hasCommit accurately for present, absent, and invalid SHAs", async () => {
    const root = makeTempDir("omp-git-has-");
    const repo = path.join(root, "repo");
    await initRepo(repo);
    const commit1 = await commitFile(repo, "README.md", "hello\n", "initial");

    const service = new FleetGitBundleService({ tmpDir: path.join(root, "tmp") });
    try {
      expect(await service.hasCommit(repo, commit1)).toBe(true);
      expect(await service.hasCommit(repo, "f".repeat(40))).toBe(false);
      expect(await service.hasCommit(repo, "not-a-sha")).toBe(false);
    } finally {
      service.dispose();
    }
  });

  it("pushes a delta bundle and unbundles into refs/omp-ui/sync/<id> without touching target HEAD or branches", async () => {
    const root = makeTempDir("omp-git-push-");
    const localRepo = path.join(root, "local");
    const memberRepo = path.join(root, "member");
    await initRepo(localRepo);
    const baseSha = await commitFile(localRepo, "file.txt", "base\n", "base commit");
    await cloneRepo(localRepo, memberRepo);

    // Local advances ahead of member.
    const localCommit2 = await commitFile(localRepo, "file.txt", "updated\n", "local change");
    const memberHeadBefore = (await git(memberRepo, ["rev-parse", "HEAD"])).trim();
    const memberMainBefore = (await git(memberRepo, ["rev-parse", "refs/heads/main"])).trim();
    expect(memberHeadBefore).toBe(baseSha);

    const bundle = await createLocalGitBundle(localRepo, localCommit2, memberHeadBefore, {
      tmpDir: path.join(root, "local-tmp"),
    });

    const service = new FleetGitBundleService({ tmpDir: path.join(root, "member-tmp") });
    try {
      expect(await service.hasCommit(memberRepo, localCommit2)).toBe(false);

      const start = service.pushStart(REQUESTER.instanceId, {
        requester: REQUESTER,
        projectCwd: memberRepo,
        syncId: "dispatch-42",
        totalBytes: bundle.totalBytes,
      });
      expect(start.status).toBe("accepted");
      if (start.status !== "accepted") throw new Error("expected accepted");

      const chunks = readFileChunks(bundle.bundlePath, 4096);
      for (let seq = 0; seq < chunks.length; seq += 1) {
        const res = service.pushChunk(REQUESTER.instanceId, {
          requester: REQUESTER,
          transferId: start.transferId,
          seq,
          data: chunks[seq]!,
        });
        expect(res).toEqual({ status: "accepted" });
      }

      const finish = await service.pushFinish(REQUESTER.instanceId, {
        requester: REQUESTER,
        transferId: start.transferId,
      });
      expect(finish).toEqual({
        status: "accepted",
        ref: `${FLEET_GIT_SYNC_REF_PREFIX}dispatch-42`,
        sha: localCommit2,
        projectCwd: memberRepo,
        hasSubmodules: false,
      });

      // Verify sync ref resolves to localCommit2 while member's HEAD and main branch stayed untouched.
      expect((await git(memberRepo, ["rev-parse", `${FLEET_GIT_SYNC_REF_PREFIX}dispatch-42`])).trim()).toBe(localCommit2);
      expect((await git(memberRepo, ["rev-parse", "HEAD"])).trim()).toBe(memberHeadBefore);
      expect((await git(memberRepo, ["rev-parse", "refs/heads/main"])).trim()).toBe(memberMainBefore);
      expect(await service.hasCommit(memberRepo, localCommit2)).toBe(true);
    } finally {
      bundle.cleanup();
      service.dispose();
    }
  });

  it("initializes a new repo under the first free declared project root when initRepoName is set", async () => {
    const root = makeTempDir("omp-git-init-");
    const localRepo = path.join(root, "local");
    const projectRoot = path.join(root, "projects");
    fs.mkdirSync(projectRoot, { recursive: true });
    await initRepo(localRepo);
    const headSha = await commitFile(localRepo, "hello.txt", "world\n", "init");

    const bundle = await createLocalGitBundle(localRepo, headSha, null, {
      tmpDir: path.join(root, "local-tmp"),
    });

    const registered: string[] = [];
    const service = new FleetGitBundleService({ tmpDir: path.join(root, "member-tmp") });
    try {
      const start = service.pushStart(REQUESTER.instanceId, {
        requester: REQUESTER,
        projectCwd: "",
        syncId: "provision-1",
        totalBytes: bundle.totalBytes,
        initRepoName: "my-new-app",
      });
      if (start.status !== "accepted") throw new Error("expected accepted");

      const chunks = readFileChunks(bundle.bundlePath, 4096);
      for (let seq = 0; seq < chunks.length; seq += 1) {
        expect(
          service.pushChunk(REQUESTER.instanceId, {
            requester: REQUESTER,
            transferId: start.transferId,
            seq,
            data: chunks[seq]!,
          }),
        ).toEqual({ status: "accepted" });
      }

      const finish = await service.pushFinish(
        REQUESTER.instanceId,
        { requester: REQUESTER, transferId: start.transferId },
        {
          projectRoots: [projectRoot],
          addProject: (dir) => {
            registered.push(dir);
          },
        },
      );
      expect(finish.status).toBe("accepted");
      if (finish.status !== "accepted") throw new Error("expected accepted");
      expect(finish.sha).toBe(headSha);
      expect(finish.projectCwd).toBe(path.join(fs.realpathSync(projectRoot), "my-new-app"));
      expect(registered).toEqual([finish.projectCwd]);
      expect(fs.readFileSync(path.join(finish.projectCwd, "hello.txt"), "utf8").replace(/\r\n/g, "\n")).toBe("world\n");
    } finally {
      bundle.cleanup();
      service.dispose();
    }
  });

  it("snapshots uncommitted tracked and untracked edits without mutating the working tree", async () => {
    const root = makeTempDir("omp-git-wip-");
    const repo = path.join(root, "repo");
    await initRepo(repo);
    const headSha = await commitFile(repo, "a.txt", "original\n", "initial");

    // Clean tree returns HEAD verbatim.
    expect(await snapshotLocalWipCommit(repo)).toBe(headSha);

    // Modify tracked file and add an untracked file.
    fs.writeFileSync(path.join(repo, "a.txt"), "modified\n", "utf8");
    fs.writeFileSync(path.join(repo, "untracked.txt"), "brand new\n", "utf8");
    const statusBefore = await git(repo, ["status", "--porcelain"]);

    const wipSha = await snapshotLocalWipCommit(repo);
    expect(wipSha).not.toBe(headSha);
    expect(isValidGitSha(wipSha)).toBe(true);

    // Working tree, index, and HEAD must remain untouched.
    expect((await git(repo, ["rev-parse", "HEAD"])).trim()).toBe(headSha);
    expect(await git(repo, ["status", "--porcelain"])).toBe(statusBefore);

    // Snapshot commit contains both edits.
    expect(await git(repo, ["show", `${wipSha}:a.txt`])).toBe("modified\n");
    expect(await git(repo, ["show", `${wipSha}:untracked.txt`])).toBe("brand new\n");
  });

  it("pulls a remote branch back, detects dirty count and .gitmodules, and refuses non-FF divergent overwrite", async () => {
    const root = makeTempDir("omp-git-pull-");
    const localRepo = path.join(root, "local");
    const memberRepo = path.join(root, "member");
    await initRepo(localRepo);
    const baseSha = await commitFile(localRepo, "app.txt", "v1\n", "base");
    await cloneRepo(localRepo, memberRepo);

    // Member works on a feature branch, adds .gitmodules, and leaves one dirty file.
    await git(memberRepo, ["checkout", "-b", "feature/remote-work"]);
    await commitFile(memberRepo, ".gitmodules", "[submodule \"sub\"]\n\tpath = sub\n\turl = https://example.com/sub.git\n", "add gitmodules");
    const remoteHead = await commitFile(memberRepo, "app.txt", "v2 from member\n", "remote work");
    fs.writeFileSync(path.join(memberRepo, "dirty.txt"), "uncommitted\n", "utf8");

    const service = new FleetGitBundleService({
      tmpDir: path.join(root, "member-tmp"),
      chunkBytes: 1024,
    });
    const pullBundlePath = path.join(root, "pulled.bundle");

    try {
      const start = await service.pullStart(REQUESTER.instanceId, {
        requester: REQUESTER,
        worktreePath: memberRepo,
        baseRef: baseSha,
        branch: "feature/remote-work",
        includeDirty: false,
      });
      expect(start.status).toBe("accepted");
      if (start.status !== "accepted") throw new Error("expected accepted");
      expect(start.headSha).toBe(remoteHead);
      expect(start.dirtyCount).toBe(1);
      expect(start.hasSubmodules).toBe(true);

      const received: Buffer[] = [];
      let expectedSeq = 0;
      for (;;) {
        const chunk = service.pullChunk(REQUESTER.instanceId, {
          requester: REQUESTER,
          transferId: start.transferId,
        });
        expect(chunk.status).toBe("chunk");
        if (chunk.status !== "chunk") throw new Error("expected chunk");
        expect(chunk.seq).toBe(expectedSeq);
        expectedSeq += 1;
        if (chunk.data.length > 0) received.push(Buffer.from(chunk.data, "base64"));
        if (chunk.done) break;
      }
      fs.writeFileSync(pullBundlePath, Buffer.concat(received));

      const localBranch = defaultPullBranchName("studio", "feature/remote-work");
      expect(localBranch).toBe("fleet/studio/remote-work");
      const unbundled = await unbundlePulledBranch(localRepo, pullBundlePath, localBranch);
      expect(unbundled.headSha).toBe(remoteHead);
      expect((await git(localRepo, ["rev-parse", `refs/heads/${localBranch}`])).trim()).toBe(remoteHead);
      expect(await git(localRepo, ["show", `${localBranch}:app.txt`])).toBe("v2 from member\n");

      // Create a divergent commit on the same local branch, then verify non-FF overwrite is refused.
      await git(localRepo, ["checkout", localBranch]);
      await commitFile(localRepo, "divergent.txt", "local only\n", "divergent local commit");
      await git(localRepo, ["checkout", "main"]);

      await expect(unbundlePulledBranch(localRepo, pullBundlePath, localBranch)).rejects.toThrow(/diverged/i);
    } finally {
      service.dispose();
    }
  });

  it("reports branchSha before WIP snapshot, baseSha only for strict-ancestor bundles, and branchSha for base parts", async () => {
    const root = makeTempDir("omp-git-pull-shas-");
    const repo = path.join(root, "repo");
    await initRepo(repo);
    const baseSha = await commitFile(repo, "app.txt", "base\n", "base");
    await git(repo, ["checkout", "-b", "feature/work"]);
    const branchSha = await commitFile(repo, "app.txt", "feature\n", "feature");

    const service = new FleetGitBundleService({ tmpDir: path.join(root, "tmp") });
    try {
      const clean = await service.pullStart(REQUESTER.instanceId, {
        requester: REQUESTER,
        worktreePath: repo,
        baseRef: baseSha,
        branch: "feature/work",
        includeDirty: false,
      });
      expect(clean).toMatchObject({ status: "accepted", branchSha, baseSha, headSha: branchSha });
      if (clean.status === "accepted") service.pullAbort(REQUESTER.instanceId, { requester: REQUESTER, transferId: clean.transferId });

      fs.writeFileSync(path.join(repo, "dirty.txt"), "dirty\n");
      const dirty = await service.pullStart(REQUESTER.instanceId, {
        requester: REQUESTER,
        worktreePath: repo,
        baseRef: baseSha,
        branch: "feature/work",
        includeDirty: true,
      });
      expect(dirty.status).toBe("accepted");
      if (dirty.status !== "accepted") throw new Error("expected accepted");
      expect(dirty.branchSha).toBe(branchSha);
      expect(dirty.baseSha).toBe(baseSha);
      expect(dirty.headSha).not.toBe(branchSha);
      service.pullAbort(REQUESTER.instanceId, { requester: REQUESTER, transferId: dirty.transferId });

      // No base: full bundle, so no baseSha.
      const full = await service.pullStart(REQUESTER.instanceId, {
        requester: REQUESTER,
        worktreePath: repo,
        baseRef: null,
        branch: "feature/work",
        includeDirty: false,
      });
      expect(full).toMatchObject({ status: "accepted", branchSha, baseSha: null, headSha: branchSha });
      if (full.status === "accepted") service.pullAbort(REQUESTER.instanceId, { requester: REQUESTER, transferId: full.transferId });

      // Base commit itself: baseRef not ancestor of branchSha, so full bundle.
      const basePart = await service.pullStart(REQUESTER.instanceId, {
        requester: REQUESTER,
        worktreePath: repo,
        baseRef: baseSha,
        branch: baseSha,
        includeDirty: false,
      });
      expect(basePart).toMatchObject({ status: "accepted", branchSha: baseSha, baseSha: null, headSha: baseSha });
      if (basePart.status === "accepted") service.pullAbort(REQUESTER.instanceId, { requester: REQUESTER, transferId: basePart.transferId });
    } finally {
      service.dispose();
    }
  });

  it("refuses bundles exceeding the max-bytes cap on pushStart, pushChunk, and pullStart", async () => {
    const root = makeTempDir("omp-git-cap-");
    const repo = path.join(root, "repo");
    await initRepo(repo);
    await commitFile(repo, "big.bin", "x".repeat(4096), "initial");

    // 1. Default 32 MiB cap refusal on pushStart.
    const defaultService = new FleetGitBundleService({ tmpDir: path.join(root, "tmp-default") });
    try {
      const startRefused = defaultService.pushStart(REQUESTER.instanceId, {
        requester: REQUESTER,
        projectCwd: repo,
        syncId: "too-big",
        totalBytes: FLEET_GIT_BUNDLE_MAX_BYTES + 1,
      });
      expect(startRefused.status).toBe("refused");
      if (startRefused.status === "refused") {
        expect(startRefused.reason).toContain("git remote");
      }
    } finally {
      defaultService.dispose();
    }

    // 2. Running byte cap enforcement on pushChunk & pullStart via configurable maxBytes test seam.
    const cappedService = new FleetGitBundleService({
      tmpDir: path.join(root, "tmp-capped"),
      maxBytes: 128,
      chunkBytes: FLEET_GIT_BUNDLE_CHUNK_BYTES,
    });
    try {
      const start = cappedService.pushStart(REQUESTER.instanceId, {
        requester: REQUESTER,
        projectCwd: repo,
        syncId: "chunk-overflow",
        totalBytes: 100,
      });
      expect(start.status).toBe("accepted");
      if (start.status !== "accepted") throw new Error("expected accepted");

      const chunk0 = cappedService.pushChunk(REQUESTER.instanceId, {
        requester: REQUESTER,
        transferId: start.transferId,
        seq: 0,
        data: Buffer.alloc(80, 0x41).toString("base64"),
      });
      expect(chunk0).toEqual({ status: "accepted" });

      const chunk1 = cappedService.pushChunk(REQUESTER.instanceId, {
        requester: REQUESTER,
        transferId: start.transferId,
        seq: 1,
        data: Buffer.alloc(80, 0x42).toString("base64"),
      });
      expect(chunk1.status).toBe("refused");
      if (chunk1.status === "refused") {
        expect(chunk1.reason).toContain("git remote");
      }

      // pullStart refuses when generated bundle exceeds maxBytes.
      const pullRefused = await cappedService.pullStart(REQUESTER.instanceId, {
        requester: REQUESTER,
        worktreePath: repo,
        baseRef: null,
        branch: "HEAD",
      });
      expect(pullRefused.status).toBe("refused");
      if (pullRefused.status === "refused") {
        expect(pullRefused.reason).toContain("git remote");
      }
    } finally {
      cappedService.dispose();
    }
  });

  it("createDeterministicEphemeralBaseCommit is deterministic across runs and has zero parents", async () => {
    const repo = makeTempDir("fleet-ephem-base-");
    await initRepo(repo);
    const c1 = await commitFile(repo, "a.txt", "one\n", "first");
    const c2 = await commitFile(repo, "b.txt", "two\n", "second");

    const s1 = await createDeterministicEphemeralBaseCommit(repo, c2);
    const s2 = await createDeterministicEphemeralBaseCommit(repo, c2.toUpperCase());
    expect(s1).toBe(s2);
    expect(s1).not.toBe(c1);
    expect(s1).not.toBe(c2);

    const parents = (await git(repo, ["show", "-s", "--format=%P", s1])).trim();
    expect(parents).toBe("");
    const origTree = (await git(repo, ["rev-parse", `${c2}^{tree}`])).trim();
    const ephemTree = (await git(repo, ["rev-parse", `${s1}^{tree}`])).trim();
    expect(ephemTree).toBe(origTree);
  });

  it("pushFinish ephemeral staging creates ws-<uuid> and never calls addProject", async () => {
    const origin = makeTempDir("fleet-ephem-origin-");
    const wsRoot = makeTempDir("fleet-ephem-wsroot-");
    await initRepo(origin);
    const originBaseSha = await commitFile(origin, "app.txt", "hello\n", "init");
    const ephemeralBaseSha = await createDeterministicEphemeralBaseCommit(origin, originBaseSha);

    const bundle = await createLocalGitBundle(origin, ephemeralBaseSha, null);
    const service = new FleetGitBundleService({ tmpDir: makeTempDir("fleet-ephem-tmp-") });
    const addProject = vi.fn();
    try {
      const start = service.pushStart(REQUESTER.instanceId, {
        requester: REQUESTER,
        projectCwd: "",
        syncId: "sync-ephem-1",
        totalBytes: bundle.totalBytes,
        ephemeral: {
          projectName: "demo",
          branch: "main",
          originRepositoryKey: null,
          originProjectCwd: origin,
          originInstanceId: REQUESTER.instanceId,
          originBaseSha,
        },
      });
      expect(start.status).toBe("accepted");
      if (start.status !== "accepted") throw new Error("expected accepted");

      const chunks = readFileChunks(bundle.bundlePath);
      for (let seq = 0; seq < chunks.length; seq += 1) {
        expect(
          service.pushChunk(REQUESTER.instanceId, {
            requester: REQUESTER,
            transferId: start.transferId,
            seq,
            data: chunks[seq]!,
          }),
        ).toEqual({ status: "accepted" });
      }

      const finish = await service.pushFinish(
        REQUESTER.instanceId,
        { requester: REQUESTER, transferId: start.transferId },
        { fleetWorkspacesRoot: wsRoot, addProject },
      );
      expect(finish.status).toBe("accepted");
      if (finish.status !== "accepted") throw new Error("expected accepted");

      expect(finish.sha).toBe(ephemeralBaseSha);
      expect(finish.projectCwd).toBeDefined();
      expect(path.dirname(finish.projectCwd!)).toBe(path.resolve(wsRoot));
      expect(FLEET_WORKSPACE_DIR_RE.test(path.basename(finish.projectCwd!))).toBe(true);
      expect(fs.readFileSync(path.join(finish.projectCwd!, "app.txt"), "utf8").replace(/\r\n/g, "\n")).toBe("hello\n");
      expect(addProject).not.toHaveBeenCalled();
    } finally {
      bundle.cleanup();
      service.dispose();
    }
  });

  it("unbundleAndRebaseEphemeralBranch replays linear commits, fast-forwards repeat pulls, and throws NoNewCommitsError when HEAD === ephemeralBaseSha", async () => {
    const origin = makeTempDir("fleet-ephem-rebase-origin-");
    const wsRoot = makeTempDir("fleet-ephem-rebase-wsroot-");
    await initRepo(origin);
    const originBaseSha = await commitFile(origin, "base.txt", "base\n", "base commit");
    const ephemeralBaseSha = await createDeterministicEphemeralBaseCommit(origin, originBaseSha);

    // Stage ephemeral workspace via pushStart/pushChunk/pushFinish.
    const pushBundle = await createLocalGitBundle(origin, ephemeralBaseSha, null);
    const service = new FleetGitBundleService({ tmpDir: makeTempDir("fleet-ephem-rebase-tmp-") });
    let remoteWs: string;
    try {
      const start = service.pushStart(REQUESTER.instanceId, {
        requester: REQUESTER,
        projectCwd: "",
        syncId: "sync-ephem-2",
        totalBytes: pushBundle.totalBytes,
        ephemeral: {
          projectName: "demo",
          branch: "main",
          originRepositoryKey: null,
          originProjectCwd: origin,
          originInstanceId: REQUESTER.instanceId,
          originBaseSha,
        },
      });
      if (start.status !== "accepted") throw new Error("expected accepted");
      const chunks = readFileChunks(pushBundle.bundlePath);
      for (let seq = 0; seq < chunks.length; seq += 1) {
        service.pushChunk(REQUESTER.instanceId, {
          requester: REQUESTER,
          transferId: start.transferId,
          seq,
          data: chunks[seq]!,
        });
      }
      const finish = await service.pushFinish(
        REQUESTER.instanceId,
        { requester: REQUESTER, transferId: start.transferId },
        { fleetWorkspacesRoot: wsRoot },
      );
      if (finish.status !== "accepted" || !finish.projectCwd) throw new Error("expected accepted ephemeral workspace");
      remoteWs = finish.projectCwd;
    } finally {
      pushBundle.cleanup();
    }

    try {
      // Case 1: No new commits (HEAD === ephemeralBaseSha) -> NoNewCommitsError.
      const emptyBundle = await createLocalGitBundle(remoteWs, ephemeralBaseSha, null);
      try {
        await expect(
          unbundleAndRebaseEphemeralBranch(origin, emptyBundle.bundlePath, "fleet/ephem-pull", {
            originBaseSha,
            ephemeralBaseSha,
          }),
        ).rejects.toBeInstanceOf(NoNewCommitsError);
      } finally {
        emptyBundle.cleanup();
      }

      // Case 2: Linear commits on remote ephemeral workspace -> rebased onto originBaseSha.
      await commitFile(remoteWs, "feat1.txt", "f1\n", "feat 1");
      const feat2Sha = await commitFile(remoteWs, "feat2.txt", "f2\n", "feat 2");
      const delta1 = await createLocalGitBundle(remoteWs, feat2Sha, ephemeralBaseSha);
      let head1: string;
      try {
        const res1 = await unbundleAndRebaseEphemeralBranch(origin, delta1.bundlePath, "fleet/ephem-pull", {
          originBaseSha,
          ephemeralBaseSha,
        });
        head1 = res1.headSha;
        const log = (await git(origin, ["log", "--format=%s", `${originBaseSha}..${head1}`])).trim().split("\n");
        expect(log).toEqual(["feat 2", "feat 1"]);
        const parentOfFirst = (await git(origin, ["rev-parse", `${head1}~2`])).trim();
        expect(parentOfFirst).toBe(originBaseSha);
      } finally {
        delta1.cleanup();
      }

      // Case 3: Repeat pull with an additional commit fast-forwards idempotently.
      const feat3Sha = await commitFile(remoteWs, "feat3.txt", "f3\n", "feat 3");
      const delta2 = await createLocalGitBundle(remoteWs, feat3Sha, ephemeralBaseSha);
      try {
        const res2 = await unbundleAndRebaseEphemeralBranch(origin, delta2.bundlePath, "fleet/ephem-pull", {
          originBaseSha,
          ephemeralBaseSha,
        });
        expect((await git(origin, ["rev-parse", `${res2.headSha}~1`])).trim()).toBe(head1);
        expect((await git(origin, ["rev-parse", "refs/heads/fleet/ephem-pull"])).trim()).toBe(res2.headSha);
      } finally {
        delta2.cleanup();
      }
    } finally {
      service.dispose();
    }
  });

  it("reclaims unclaimed staged ephemeral workspaces after TTL while preserving claimed ones", async () => {
    const origin = makeTempDir("fleet-ephem-ttl-origin-");
    await initRepo(origin);
    const originBaseSha = await commitFile(origin, "a.txt", "hello\n", "init");
    const ephemeralBaseSha = await createDeterministicEphemeralBaseCommit(origin, originBaseSha);
    const wsRoot = makeTempDir("fleet-ephem-ttl-root-");
    const service = new FleetGitBundleService({ ephemeralWorkspaceTtlMs: 300 });

    const stageOne = async (syncId: string, retained: () => boolean): Promise<string> => {
      const bundle = await createLocalGitBundle(origin, ephemeralBaseSha, null);
      try {
        const start = service.pushStart(REQUESTER.instanceId, {
          requester: REQUESTER,
          projectCwd: "",
          syncId,
          totalBytes: bundle.totalBytes,
          ephemeral: {
            projectName: "demo",
            branch: "main",
            originRepositoryKey: null,
            originProjectCwd: origin,
            originInstanceId: REQUESTER.instanceId,
            originBaseSha,
          },
        });
        if (start.status !== "accepted") throw new Error("expected accepted");
        const chunks = readFileChunks(bundle.bundlePath);
        for (let seq = 0; seq < chunks.length; seq += 1) {
          service.pushChunk(REQUESTER.instanceId, {
            requester: REQUESTER,
            transferId: start.transferId,
            seq,
            data: chunks[seq]!,
          });
        }
        const finish = await service.pushFinish(
          REQUESTER.instanceId,
          { requester: REQUESTER, transferId: start.transferId },
          { fleetWorkspacesRoot: wsRoot, isEphemeralWorkspaceRetained: retained },
        );
        if (finish.status !== "accepted" || !finish.projectCwd) throw new Error("expected accepted");
        return finish.projectCwd;
      } finally {
        bundle.cleanup();
      }
    };

    try {
      const unclaimed = await stageOne("ttl-unclaimed", () => false);
      expect(fs.existsSync(unclaimed)).toBe(true);
      const claimed = await stageOne("ttl-claimed", () => true);
      expect(fs.existsSync(claimed)).toBe(true);
      // Wait for real TTL expiry against filesystem cleanup (git subprocesses preclude fake timers).
      const deadline = Date.now() + 3_000;
      while (fs.existsSync(unclaimed) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(fs.existsSync(unclaimed)).toBe(false);
      await new Promise((r) => setTimeout(r, 350));
      expect(fs.existsSync(claimed)).toBe(true);
    } finally {
      service.dispose();
    }
  });
});
