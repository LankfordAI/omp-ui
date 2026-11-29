import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { git } from "./git";
import {
  addWorktree,
  addWorktreeForBranch,
  addWorktreeFromNewBase,
  currentWorktreeBranch,
  finalizeMintBranch,
  isEmptyCleanWorktree,
  isWithin,
  landedInDestination,
  linkProjectOmpDir,
  mergeWorktreeBranch,
  mintBranchHash,
  mintWorktreePath,
  planMergedWorktreeReclaim,
  previewMerge,
  readDestinationCheckout,
  readMergeBackStatus,
  readWorktreeDirty,
  reconcileGhostWorktrees,
  removeWorktree,
  removeWorktreeBranch,
  renameWorktreeBranch,
  resolveMergeDestination,
  sweepOrphanWorktrees,
  syncWorktree,
} from "./worktree";
import type { OwnedSessionRecord, SessionWorktree } from "./types";
import { composeWorktreeBranch } from "./worktree-branch";
import { reclaimCheckouts } from "./worktree-lifecycle";

/** Minimal OwnedSessionRecord for reconciliation tests (desktop owns the full fixture). */
function ghostRecord(tabId: string, projectCwd: string, worktree: SessionWorktree): OwnedSessionRecord {
  return {
    tabId,
    sessionId: null,
    lineageDir: `${tabId}-lineage`,
    projectCwd,
    worktree,
    planImplementationSource: null,
    experiment: null,
    fleet: null,
    launchedAt: "2026-01-01T00:00:00.000Z",
    mode: "rpc-ui",
    agentMode: "build",
    compactionMethod: null,
    approvalMode: null,
    serviceTier: null,
    model: null,
    thinkingLevel: null,
    advisor: false,
    advisorModel: null,
    subagentModels: null,
    proposedPlans: [],
    autoTitled: false,
    snoozed: false,
    snoozedUntilMs: null,
    reminderAtMs: null,
    pinnedAtMs: null,
    settledAtMs: null,
    heldPrompt: null,
    scheduledPrompt: null,
    routine: null,
    pullRequests: [],
    autoSettleOnMerge: null,
    capabilityOverrides: null,
    private: false,
    chat: false,
    askSource: null,
    cachedTitle: null,
    cachedModified: null,
  };
}

const cleanups: string[] = [];
afterEach(() => {
  // A git child spawned in the temp repo can still hold a handle on it when the
  // test returns, and Windows then refuses the removal with EBUSY even though
  // every assertion passed. git.test.ts already rides out the same lock
  // (issue #291); the worktree harness now matches it (issue #402).
  for (const dir of cleanups.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

/** A throwaway git repo with one committed seed file, like branch-diff.test.ts. */
async function tmpRepo(): Promise<string> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "worktree-test-"));
  cleanups.push(dir);
  await git(dir, ["init", "-q", "-b", "main"]);
  await git(dir, ["config", "user.email", "test@example.com"]);
  await git(dir, ["config", "user.name", "test"]);
  // Windows runners default to core.autocrlf=true, which checks files out as
  // CRLF and breaks assertions on committed LF content (issue #291).
  await git(dir, ["config", "core.autocrlf", "false"]);
  fs.writeFileSync(path.join(dir, ".seed"), "seed\n");
  await git(dir, ["add", "."]);
  await git(dir, ["commit", "-q", "-m", "init"]);
  return dir;
}

/**
 * A throwaway repo whose directory slug is exactly `name` — the fixture
 * tmpRepo's mkdtemp basename would make the branch prefix random, and
 * finalizeMintBranch derives the prefix from the project path (issue #482).
 */
async function namedRepo(name: string): Promise<string> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "worktree-mint-"));
  cleanups.push(root);
  const dir = path.join(root, name);
  fs.mkdirSync(dir);
  await git(dir, ["init", "-q", "-b", "main"]);
  await git(dir, ["config", "user.email", "test@example.com"]);
  await git(dir, ["config", "user.name", "test"]);
  await git(dir, ["config", "core.autocrlf", "false"]);
  fs.writeFileSync(path.join(dir, ".seed"), "seed\n");
  await git(dir, ["add", "."]);
  await git(dir, ["commit", "-q", "-m", "init"]);
  return dir;
}

/** Writes `file` with `content` in `dir` and commits it. */
async function commitFile(
  dir: string,
  file: string,
  content: string,
  message: string,
): Promise<void> {
  fs.writeFileSync(path.join(dir, file), content);
  await git(dir, ["add", file]);
  await git(dir, ["commit", "-q", "-m", message]);
}

/**
 * A bare remote added as `origin` with `branch` pushed and tracked (issue #414):
 * the destination needs an upstream of its own for its push facts to read.
 */
async function trackOrigin(dir: string, branch = "main"): Promise<string> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "worktree-remote-"));
  cleanups.push(root);
  const bare = path.join(root, "origin.git");
  await git(root, ["init", "-q", "--bare", "origin.git"]);
  await git(dir, ["remote", "add", "origin", bare]);
  await git(dir, ["push", "-q", "-u", "origin", `${branch}:refs/heads/${branch}`]);
  return bare;
}

/** A minted branch for the fixture repo; the git tests only need a valid, unique name. */
const mint = (segment: string | null = null): string =>
  composeWorktreeBranch("proj", segment, mintBranchHash());

describe("isWithin", () => {
  const root = "/state/worktrees";

  it("accepts strict descendants and rejects the root, prefix siblings, and escapes", () => {
    expect(isWithin(root, "/state/worktrees/proj--abc/checkout")).toBe(true);
    expect(isWithin(root, "/state/worktrees/..feature/checkout")).toBe(true);
    expect(isWithin(root, "/state/worktrees")).toBe(false);
    expect(isWithin(root, "/state/worktrees-evil/checkout")).toBe(false);
    expect(isWithin(root, "/state/worktrees/../other")).toBe(false);
    expect(isWithin(root, "/other")).toBe(false);
  });
});

describe("mintWorktreePath", () => {
  const root = "/state/omp-ui/worktrees";

  it("is stable per project and branch, keyed to the resolved project cwd", () => {
    const a = mintWorktreePath(root, "/abs/projects/my repo", "omp-ui/abcd1234");
    const b = mintWorktreePath(root, "/abs/projects/my repo", "omp-ui/abcd1234");
    expect(a).toBe(b);
    expect(path.basename(path.dirname(a))).toMatch(/^my-repo--[0-9a-f]{8}$/);
    expect(path.basename(a)).toBe("omp-ui-abcd1234");
  });

  it("stays distinct for same-named projects at different paths", () => {
    const a = mintWorktreePath(root, "/a/proj", "omp-ui/abcd1234");
    const b = mintWorktreePath(root, "/b/proj", "omp-ui/abcd1234");
    expect(a).not.toBe(b);
    // Same slug, different hash8: the distinction is the resolved-cwd digest.
    expect(path.basename(path.dirname(a))).not.toBe(path.basename(path.dirname(b)));
    expect(path.basename(path.dirname(a))).toMatch(/^proj--[0-9a-f]{8}$/);
    expect(path.basename(path.dirname(b))).toMatch(/^proj--[0-9a-f]{8}$/);
  });

  it("slugs branch separators into the checkout name", () => {
    expect(path.basename(mintWorktreePath(root, "/abs/proj", "a/b"))).toBe("a-b");
  });

  it("slugs degenerate branch names to a trimmed, capped, or fallback name", () => {
    expect(path.basename(mintWorktreePath(root, "/abs/proj", "///"))).toBe("branch");
    expect(path.basename(mintWorktreePath(root, "/abs/proj", "-a-"))).toBe("a");
    const long = mintWorktreePath(root, "/abs/proj", "x".repeat(100));
    // Deterministic (a rename reuses its slot) and bounded, with a distinct
    // tail so over-long branches never collide (issue #405).
    expect(long).toBe(mintWorktreePath(root, "/abs/proj", "x".repeat(100)));
    expect(path.basename(long).length).toBeLessThanOrEqual(66);
  });

  it("keeps the mint visible past 64 chars and separates two sessions", () => {
    const stem = "omp-ui/base-branch-whose-name-runs-on-and-on-and-on-and-on-for-miles-";
    const a = mintWorktreePath(root, "/abs/proj", `${stem}abcd1234`);
    const b = mintWorktreePath(root, "/abs/proj", `${stem}eeee5678`);
    expect(path.basename(a).endsWith("abcd1234")).toBe(true);
    expect(a).not.toBe(b);
  });
});

describe("addWorktree", () => {
  it("checks out the new branch at the given base ref", async () => {
    const dir = await tmpRepo();
    // A commit lands after the base ref: a checkout rooted at the base must
    // not contain it, which also discriminates an ignored baseRef argument.
    fs.writeFileSync(path.join(dir, "marker.txt"), "marker\n");
    await git(dir, ["add", "marker.txt"]);
    await git(dir, ["commit", "-q", "-m", "marker"]);
    const baseSha = (await git(dir, ["rev-parse", "HEAD~1"])).trim();

    const branch = mint();
    const wtPath = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wtPath, branch, baseSha);
    expect((await git(wtPath, ["rev-parse", "--abbrev-ref", "HEAD"])).trim()).toBe(branch);
    expect((await git(wtPath, ["rev-parse", "HEAD"])).trim()).toBe(baseSha);
    expect(fs.existsSync(path.join(wtPath, "marker.txt"))).toBe(false);
    expect(fs.existsSync(path.join(dir, "marker.txt"))).toBe(true);
  });

  it("resolves to the baseRef verbatim when one is given", async () => {
    const dir = await tmpRepo();
    const base = await addWorktree(dir, path.join(dir, "wt", "checkout"), mint(), "main");
    expect(base).toBe("main");
  });

  it("resolves to the project's branch name when baseRef is null", async () => {
    const dir = await tmpRepo();
    const base = await addWorktree(dir, path.join(dir, "wt", "checkout"), mint(), null);
    expect(base).toBe("main");
  });

  it("resolves to the project HEAD SHA when baseRef is null and the checkout is detached", async () => {
    const dir = await tmpRepo();
    const head = (await git(dir, ["rev-parse", "HEAD"])).trim();
    await git(dir, ["checkout", "--detach"]);
    const base = await addWorktree(dir, path.join(dir, "wt", "checkout"), mint(), null);
    expect(base).toBe(head);
  });

  it("rejects with git's own message when the branch already exists", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    await addWorktree(dir, path.join(dir, "wt", "one"), branch, "main");
    await expect(
      addWorktree(dir, path.join(dir, "wt", "two"), branch, "main"),
    ).rejects.toThrow(/already exists/);
  });

  it("rejects outside a repository", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "worktree-test-"));
    cleanups.push(dir);
    await expect(
      addWorktree(dir, path.join(dir, "wt", "checkout"), mint(), null),
    ).rejects.toThrow(/not a git repository/);
  });
});

describe("finalizeMintBranch (issue #482)", () => {
  it("adds the base segment to a base-blind mint and pins the branch as start point", async () => {
    const dir = await namedRepo("proj");
    const [branch, baseRef] = await finalizeMintBranch(dir, "proj/abcd1234", null, null);
    expect(branch).toBe("proj/main/abcd1234");
    expect(baseRef).toBe("main");
  });

  it("roots the checkout cut with the resolved ref at the base tip and records the base", async () => {
    const dir = await namedRepo("proj");
    const mainTip = (await git(dir, ["rev-parse", "main"])).trim();
    const [branch, baseRef] = await finalizeMintBranch(dir, "proj/abcd1234", null, null);
    const wtPath = path.join(dir, "wt", "checkout");
    const base = await addWorktree(dir, wtPath, branch, baseRef);
    expect(base).toBe("main");
    expect((await git(wtPath, ["rev-parse", "HEAD"])).trim()).toBe(mainTip);
  });

  it("passes a mint through untouched and HEAD-relative on a detached checkout", async () => {
    const dir = await namedRepo("proj");
    await git(dir, ["checkout", "--detach"]);
    const [branch, baseRef] = await finalizeMintBranch(dir, "proj/abcd1234", null, null);
    expect(branch).toBe("proj/abcd1234");
    expect(baseRef).toBeNull();
  });

  it("prefers defaultBranch over a checked-out feature branch when baseRef is null", async () => {
    const dir = await namedRepo("proj");
    await git(dir, ["checkout", "-q", "-b", "feat/other"]);
    const [branch, baseRef] = await finalizeMintBranch(dir, "proj/abcd1234", null, null);
    expect(branch).toBe("proj/main/abcd1234");
    expect(baseRef).toBe("main");
  });
  it("never renames a hand-typed branch and still pins the start point", async () => {
    const dir = await namedRepo("proj");
    const [branch, baseRef] = await finalizeMintBranch(dir, "feature/mine", null, null);
    expect(branch).toBe("feature/mine");
    expect(baseRef).toBe("main");
  });

  it("leaves a mint under another project's prefix untouched (#438 per-project rule)", async () => {
    const dir = await namedRepo("proj");
    const [branch, baseRef] = await finalizeMintBranch(dir, "other/abcd1234", null, null);
    expect(branch).toBe("other/abcd1234");
    expect(baseRef).toBe("main");
  });

  it("keeps a three-segment mint and its hash when the name already carries the base", async () => {
    const dir = await namedRepo("proj");
    const [branch, baseRef] = await finalizeMintBranch(dir, "proj/main/abcd1234", null, null);
    expect(branch).toBe("proj/main/abcd1234");
    expect(baseRef).toBe("main");
  });

  it("passes the #405 new-base selection through with its explicit baseRef", async () => {
    const dir = await namedRepo("proj");
    const [branch, baseRef] = await finalizeMintBranch(
      dir,
      "proj/TECH-123/abcd1234",
      "TECH-123",
      "main",
    );
    expect(branch).toBe("proj/TECH-123/abcd1234");
    // The payload's ref wins: the new base branch's own start point.
    expect(baseRef).toBe("main");
  });
});

describe("readMergeBackStatus", () => {
  it("reports a mergeable branch against its destination in the project checkout", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await commitFile(wt, "one.txt", "one\n", "one");
    await commitFile(wt, "two.txt", "two\n", "two");
    const status = await readMergeBackStatus(dir, branch, "main", wt);
    expect(status).toEqual({
      destination: "main",
      destinationExists: true,
      destinationCheckout: "project",
      branchExists: true,
      mergeInProgress: false,
      alreadyMerged: false,
      ahead: 2,
      behind: 0,
      worktreeDirty: false,
      destinationDirtyFiles: [],
      destinationUpstream: null,
      destinationAhead: null,
      preview: { kind: "clean" },
    });
  });

  it("reports a destination checked out in another worktree as other", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await commitFile(wt, "one.txt", "one\n", "one");
    await git(dir, ["worktree", "add", "-q", "-b", "held", path.join(dir, "wt", "held"), "main"]);
    const status = await readMergeBackStatus(dir, branch, "held", wt);
    expect(status.destinationCheckout).toBe("other");
    expect(status.destinationExists).toBe(true);
    expect(status.ahead).toBe(1);
  });

  it("reports a destination checked out nowhere as none", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await commitFile(wt, "one.txt", "one\n", "one");
    await git(dir, ["branch", "loose", "main"]);
    expect((await readMergeBackStatus(dir, branch, "loose", wt)).destinationCheckout).toBe("none");
  });

  it("counts behind as the commits on destination that branch lacks", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await commitFile(wt, "branch.txt", "b\n", "branch work");
    await commitFile(dir, "a.txt", "a\n", "main one");
    await commitFile(dir, "b.txt", "b\n", "main two");
    const status = await readMergeBackStatus(dir, branch, "main", wt);
    expect(status.ahead).toBe(1);
    expect(status.behind).toBe(2);
  });

  it("reads the worktree checkout's dirtiness, and null without a path", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    expect((await readMergeBackStatus(dir, branch, "main", wt)).worktreeDirty).toBe(false);
    fs.writeFileSync(path.join(wt, "scratch.txt"), "uncommitted\n");
    expect((await readMergeBackStatus(dir, branch, "main", wt)).worktreeDirty).toBe(true);
    expect((await readMergeBackStatus(dir, branch, "main", null)).worktreeDirty).toBeNull();
  });

  it("previews conflicts when both sides edit the same line", async () => {
    const dir = await tmpRepo();
    await commitFile(dir, "conflict.txt", "line\n", "seed");
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await commitFile(wt, "conflict.txt", "worktree side\n", "branch edit");
    await commitFile(dir, "conflict.txt", "main side\n", "main edit");
    const status = await readMergeBackStatus(dir, branch, "main", wt);
    expect(status.preview).toEqual({ kind: "conflicts", files: ["conflict.txt"] });
  });

  it("previews clean when the sides touch different files", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await commitFile(wt, "branch.txt", "b\n", "branch edit");
    await commitFile(dir, "main.txt", "m\n", "main edit");
    expect((await readMergeBackStatus(dir, branch, "main", wt)).preview).toEqual({
      kind: "clean",
    });
  });

  it("reports an already-merged branch ahead 0 with a clean preview", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await commitFile(wt, "one.txt", "one\n", "one");
    await git(dir, ["merge", "-q", "--no-ff", "-m", "fold", branch]);
    const status = await readMergeBackStatus(dir, branch, "main", wt);
    expect(status.alreadyMerged).toBe(true);
    expect(status.ahead).toBe(0);
    expect(status.preview).toEqual({ kind: "clean" });
  });

  it("reports mergeInProgress when the project checkout is mid-merge", async () => {
    const dir = await tmpRepo();
    await commitFile(dir, "conflict.txt", "line\n", "seed");
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await commitFile(wt, "conflict.txt", "B\n", "B");
    await commitFile(dir, "conflict.txt", "main\n", "main edit");
    await expect(git(dir, ["merge", "--no-edit", branch])).rejects.toThrow();
    const status = await readMergeBackStatus(dir, branch, "main", wt);
    expect(status.mergeInProgress).toBe(true);
  });

  it("answers a missing destination ref with destinationExists false and unknown preview", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    const status = await readMergeBackStatus(dir, branch, "ghost", wt);
    expect(status).toEqual({
      destination: "ghost",
      destinationExists: false,
      destinationCheckout: "none",
      branchExists: true,
      mergeInProgress: false,
      alreadyMerged: false,
      ahead: 0,
      behind: 0,
      worktreeDirty: false,
      destinationDirtyFiles: null,
      destinationUpstream: null,
      destinationAhead: null,
      preview: { kind: "unknown" },
    });
  });

  it("answers a missing branch ref with branchExists false", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    await addWorktree(dir, path.join(dir, "wt", "checkout"), branch, "main");
    await git(dir, ["update-ref", "-d", `refs/heads/${branch}`]);
    const status = await readMergeBackStatus(dir, branch, "main", null);
    expect(status.branchExists).toBe(false);
    expect(status.destinationExists).toBe(true);
    expect(status.preview).toEqual({ kind: "unknown" });
  });

  it("answers all-false for a directory that is not a git repo", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "worktree-test-"));
    cleanups.push(dir);
    const status = await readMergeBackStatus(dir, mint(), "main", null);
    expect(status).toEqual({
      destination: "main",
      destinationExists: false,
      destinationCheckout: "none",
      branchExists: false,
      mergeInProgress: false,
      alreadyMerged: false,
      ahead: 0,
      behind: 0,
      worktreeDirty: null,
      destinationDirtyFiles: null,
      destinationUpstream: null,
      destinationAhead: null,
      preview: { kind: "unknown" },
    });
  });

  it("reads destination push facts from the destination's own upstream", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await commitFile(wt, "branch.txt", "b\n", "branch work");
    await trackOrigin(dir);

    const tracked = await readMergeBackStatus(dir, branch, "main", wt);
    expect(tracked.destinationUpstream).toBe("origin/main");
    // 0, not null: main sits exactly on origin/main even while the branch is ahead.
    expect(tracked.destinationAhead).toBe(0);
    expect(tracked.ahead).toBe(1);

    await commitFile(dir, "main.txt", "m\n", "main work");
    const ahead = await readMergeBackStatus(dir, branch, "main", wt);
    expect(ahead.destinationUpstream).toBe("origin/main");
    expect(ahead.destinationAhead).toBe(1);
    expect(ahead.behind).toBe(1);
  });

  it("answers null destination push facts without an upstream, and never throws", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await commitFile(wt, "one.txt", "one\n", "one");

    // No remote configured at all.
    const noRemote = await readMergeBackStatus(dir, branch, "main", wt);
    expect([noRemote.destinationUpstream, noRemote.destinationAhead]).toEqual([null, null]);

    // Upstream configured but its tracking ref deleted: unverifiable (issue #399).
    await trackOrigin(dir);
    await git(dir, ["update-ref", "-d", "refs/remotes/origin/main"]);
    const unresolvable = await readMergeBackStatus(dir, branch, "main", wt);
    expect([unresolvable.destinationUpstream, unresolvable.destinationAhead]).toEqual([null, null]);
  });

  it("keeps destination work visible after the branch itself is merged", async () => {
    // `ahead` compares branch to destination, so it reads 0 once the merge
    // lands; destinationAhead is what still tells the finish dialog that
    // destination carries unpushed commits (issue #414).
    const dir = await tmpRepo();
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await commitFile(wt, "branch.txt", "b\n", "branch work");
    await trackOrigin(dir);
    await commitFile(dir, "main.txt", "m\n", "main work");

    const before = await readMergeBackStatus(dir, branch, "main", wt);
    expect([before.ahead, before.destinationAhead]).toEqual([1, 1]);

    const merged = await mergeWorktreeBranch(dir, branch, "main", {
      scratchRoot: path.join(dir, "scratch"),
    });
    expect(merged.kind).toBe("merged");

    const after = await readMergeBackStatus(dir, branch, "main", wt);
    expect(after.alreadyMerged).toBe(true);
    expect(after.ahead).toBe(0);
    // origin/main still lacks all three: main's own commit, the branch's, and
    // the merge commit that joined them.
    expect([after.destinationUpstream, after.destinationAhead]).toEqual(["origin/main", 3]);
  });

  it("names the destination's uncommitted overlap that git would refuse to overwrite (issue #1050)", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await commitFile(wt, "tracked.txt", "branch side\n", "branch edit");
    await commitFile(wt, "new-file.txt", "from the branch\n", "branch adds");
    // The project checkout edits the same tracked file (unstaged) and owns an
    // untracked file at the path the branch adds.
    fs.writeFileSync(path.join(dir, "tracked.txt"), "local edit\n");
    fs.writeFileSync(path.join(dir, "new-file.txt"), "mine\n");
    const status = await readMergeBackStatus(dir, branch, "main", wt);
    // The ref-level preview stays clean: the refusal is a working-tree fact.
    expect(status.preview).toEqual({ kind: "clean" });
    expect(status.destinationDirtyFiles).toEqual(["new-file.txt", "tracked.txt"]);
  });

  it("counts a staged destination edit in the overlap (issue #1050)", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await commitFile(wt, "one.txt", "branch side\n", "branch edit");
    fs.writeFileSync(path.join(dir, "one.txt"), "staged local\n");
    await git(dir, ["add", "one.txt"]);
    const status = await readMergeBackStatus(dir, branch, "main", wt);
    expect(status.destinationDirtyFiles).toEqual(["one.txt"]);
  });

  it("keeps unrelated dirty work out of the overlap (issue #1050)", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await commitFile(wt, "one.txt", "branch side\n", "branch edit");
    // Dirty in the project checkout, but the branch never touches these.
    fs.writeFileSync(path.join(dir, ".seed"), "local seed edit\n");
    fs.writeFileSync(path.join(dir, "scratch.txt"), "untracked scratch\n");
    const status = await readMergeBackStatus(dir, branch, "main", wt);
    expect(status.destinationDirtyFiles).toEqual([]);
  });

  it("lists an untracked file inside a fresh branch directory only on exact collision (issue #1050)", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    fs.mkdirSync(path.join(wt, "fresh"));
    await commitFile(wt, "fresh/landed.txt", "from the branch\n", "branch adds fresh/landed.txt");
    // An untracked sibling in the same directory is NOT a collision: git
    // merges fine. The exact path is.
    fs.mkdirSync(path.join(dir, "fresh"));
    fs.writeFileSync(path.join(dir, "fresh/sibling.txt"), "mine\n");
    expect((await readMergeBackStatus(dir, branch, "main", wt)).destinationDirtyFiles).toEqual([]);
    fs.writeFileSync(path.join(dir, "fresh/landed.txt"), "mine\n");
    expect((await readMergeBackStatus(dir, branch, "main", wt)).destinationDirtyFiles).toEqual([
      "fresh/landed.txt",
    ]);
  });

  it("counts a destination edit at a branch-rename's old path (issue #1050)", async () => {
    const dir = await tmpRepo();
    // F must exist on main for the rename to rewrite it; then the branch
    // renames F -> G: `git diff main...branch` with rename detection lists
    // only G, but git refuses the merge over a local edit to F — the old
    // path still participates.
    await commitFile(dir, "F.txt", "seed content\n", "add F");
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await git(wt, ["mv", "F.txt", "G.txt"]);
    await git(wt, ["commit", "-q", "-m", "rename F to G"]);
    fs.writeFileSync(path.join(dir, "F.txt"), "local edit\n");
    expect((await readMergeBackStatus(dir, branch, "main", wt)).destinationDirtyFiles).toEqual([
      "F.txt",
    ]);
    // The unstaged case is enough; the guard refuses on the same read.
    await expect(
      mergeWorktreeBranch(dir, branch, "main", { scratchRoot: path.join(dir, "scratch") }),
    ).rejects.toThrow(/F\.txt[\s\S]*commit or stash/);
    expect(fs.readFileSync(path.join(dir, "F.txt"), "utf8")).toBe("local edit\n");
  });

  it("counts a file/directory collision in either direction (issue #1050)", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    // Branch introduces the FILE `dir`; the checkout owns untracked `dir/file.txt`.
    fs.writeFileSync(path.join(wt, "dir"), "branch file at dir\n");
    await git(wt, ["add", "dir"]);
    await git(wt, ["commit", "-q", "-m", "add file dir"]);
    fs.mkdirSync(path.join(dir, "dir"));
    fs.writeFileSync(path.join(dir, "dir/file.txt"), "mine\n");
    // The dirty path is what the user must move: the untracked file itself.
    expect((await readMergeBackStatus(dir, branch, "main", wt)).destinationDirtyFiles).toEqual([
      "dir/file.txt",
    ]);
    await expect(
      mergeWorktreeBranch(dir, branch, "main", { scratchRoot: path.join(dir, "scratch") }),
    ).rejects.toThrow(/dir\/file\.txt[\s\S]*commit or stash/);

    // Reverse direction on a fresh pair: branch adds `deep/file.txt`, the
    // checkout owns an untracked FILE at `deep`.
    const dir2 = await tmpRepo();
    const branch2 = mint();
    const wt2 = path.join(dir2, "wt", "checkout");
    await addWorktree(dir2, wt2, branch2, "main");
    fs.mkdirSync(path.join(wt2, "deep"));
    await commitFile(wt2, "deep/file.txt", "branch\n", "add deep/file.txt");
    fs.writeFileSync(path.join(dir2, "deep"), "mine as file\n");
    expect((await readMergeBackStatus(dir2, branch2, "main", wt2)).destinationDirtyFiles).toEqual([
      "deep",
    ]);
  });

  it("keeps sibling paths under a shared directory unrelated (issue #1050)", async () => {
    // The collision test is component-bounded: `dir` vs `dir/one` collides,
    // `dir/one` vs `dir/two` never does.
    const dir = await tmpRepo();
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    fs.mkdirSync(path.join(wt, "nest"));
    await commitFile(wt, "nest/one.txt", "branch\n", "add nest/one.txt");
    fs.mkdirSync(path.join(dir, "nest"));
    fs.writeFileSync(path.join(dir, "nest/two.txt"), "mine\n");
    expect((await readMergeBackStatus(dir, branch, "main", wt)).destinationDirtyFiles).toEqual([]);
  });

  it("does not block merges into a collapsed untracked directory (issue #1050)", async () => {
    // A nested repository is the one record `-uall` still collapses (`v/`).
    // git merges branch files INSIDE it and refuses only a branch FILE named
    // `v` itself, so the collapsed entry must match exactly, never as an
    // ancestor set.
    const dir = await tmpRepo();
    const nested = path.join(dir, "v");
    fs.mkdirSync(nested);
    await git(nested, ["init", "-q"]);
    // A freshly initialized repo is its own repository: `dir`'s fixture identity
    // does not reach it, so the inner commit needs one of its own. A developer's
    // global git config hides this; clean CI has none (issue #1080).
    await git(nested, ["config", "user.email", "test@example.com"]);
    await git(nested, ["config", "user.name", "test"]);
    fs.writeFileSync(path.join(nested, "inner.txt"), "inner\n");
    await git(nested, ["add", "."]);
    await git(nested, ["commit", "-q", "-m", "inner"]);
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    fs.mkdirSync(path.join(wt, "v"));
    await commitFile(wt, "v/x.txt", "from the branch\n", "add v/x.txt");

    const inside = await readMergeBackStatus(dir, branch, "main", wt);
    expect(inside.destinationDirtyFiles).toEqual([]);
    const merged = await mergeWorktreeBranch(dir, branch, "main", {
      scratchRoot: path.join(dir, "scratch"),
    });
    expect(merged.kind).toBe("merged");

    // Same nested repo still collapsed as `?? v/`; a second branch brings a
    // FILE named exactly `v` — git aborts that merge, and the collapsed entry
    // matches on its exact name.
    await git(dir, ["reset", "-q", "--hard", "HEAD~1"]);
    const branch2 = mint();
    const wt2 = path.join(dir, "wt", "two");
    await addWorktree(dir, wt2, branch2, "main");
    fs.writeFileSync(path.join(wt2, "v"), "branch file named v\n");
    await git(wt2, ["add", "v"]);
    await git(wt2, ["commit", "-q", "-m", "add file v"]);
    const atName = await readMergeBackStatus(dir, branch2, "main", wt2);
    expect(atName.destinationDirtyFiles).toEqual(["v"]);
    await expect(
      mergeWorktreeBranch(dir, branch2, "main", { scratchRoot: path.join(dir, "scratch") }),
    ).rejects.toThrow(/v — commit or stash/);
    // The nested repo still stands untouched.
    expect(fs.readFileSync(path.join(nested, "inner.txt"), "utf8")).toBe("inner\n");
  });

  it("reports no destination overlap when the merge would not run in the project checkout (issue #1050)", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await commitFile(wt, "one.txt", "branch side\n", "branch edit");
    fs.writeFileSync(path.join(dir, "one.txt"), "local edit\n");
    // Held by another worktree: the merge runs nowhere near this working tree.
    await git(dir, ["worktree", "add", "-q", "-b", "held", path.join(dir, "wt", "held"), "main"]);
    const held = await readMergeBackStatus(dir, branch, "held", wt);
    expect(held.destinationCheckout).toBe("other");
    expect(held.destinationDirtyFiles).toBeNull();
    // Checked out nowhere: the merge runs in a scratch worktree.
    await git(dir, ["branch", "loose", "main"]);
    const loose = await readMergeBackStatus(dir, branch, "loose", wt);
    expect(loose.destinationCheckout).toBe("none");
    expect(loose.destinationDirtyFiles).toBeNull();
  });

  it("reports no destination overlap once the work is already in (issue #1050)", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await commitFile(wt, "one.txt", "branch side\n", "branch edit");
    await git(dir, ["merge", "-q", "--no-ff", "-m", "fold", branch]);
    fs.writeFileSync(path.join(dir, "one.txt"), "local edit\n");
    const status = await readMergeBackStatus(dir, branch, "main", wt);
    expect(status.alreadyMerged).toBe(true);
    // Nothing left to merge: nothing can be overwritten.
    expect(status.destinationDirtyFiles).toBeNull();
  });
});

describe("readWorktreeDirty", () => {
  it("reads untracked files, clean trees, and unreadable paths", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    expect(await readWorktreeDirty(dir, wt)).toBe(false);
    fs.writeFileSync(path.join(wt, "draft.txt"), "work in progress\n");
    expect(await readWorktreeDirty(dir, wt)).toBe(true);
    expect(await readWorktreeDirty(dir, path.join(dir, "nowhere"))).toBeNull();
  });

  it("ignores the generated project .omp link", async () => {
    const dir = await tmpRepo();
    await commitFile(dir, ".gitignore", ".omp/\n", "ignore project config");
    fs.mkdirSync(path.join(dir, ".omp"));
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await linkProjectOmpDir(dir, wt);

    expect(await readWorktreeDirty(dir, wt)).toBe(false);
    expect((await readMergeBackStatus(dir, branch, "main", wt)).worktreeDirty).toBe(false);
    fs.writeFileSync(path.join(wt, "draft.txt"), "work in progress\n");
    expect(await readWorktreeDirty(dir, wt)).toBe(true);
  });

  it("counts a different .omp link as the user's own work", async () => {
    // Nothing ignores `.omp` here, so git reports the link itself: the lone
    // symlink entry `?? .omp` on POSIX, and the Windows junction's directory
    // form `?? .omp/` (issue #423). Both are excused only while they resolve to
    // the project's own `.omp`.
    const dir = await tmpRepo();
    fs.mkdirSync(path.join(dir, ".omp"));
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await linkProjectOmpDir(dir, wt);
    expect(await readWorktreeDirty(dir, wt)).toBe(false);

    const elsewhere = path.join(dir, "elsewhere");
    fs.mkdirSync(elsewhere);
    fs.writeFileSync(path.join(elsewhere, "notes.md"), "mine\n");
    fs.rmSync(path.join(wt, ".omp"));
    fs.symlinkSync(elsewhere, path.join(wt, ".omp"), "junction");
    expect(await readWorktreeDirty(dir, wt)).toBe(true);
  });

  it("counts the checkout's own .omp directory as dirty work", async () => {
    // The directory form must not excuse a real `.omp` the checkout owns —
    // resolution, not the entry text, decides (issue #423).
    const dir = await tmpRepo();
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    fs.mkdirSync(path.join(wt, ".omp"));
    fs.writeFileSync(path.join(wt, ".omp", "notes.md"), "mine\n");
    expect(await readWorktreeDirty(dir, wt)).toBe(true);
  });

  it.runIf(process.platform === "win32")(
    "reads a junction behind a .omp/ ignore as clean, for git hides it there",
    async () => {
      // A junction is a directory to git, so the `.omp/` rule matches it and
      // status reports nothing at all — the probe has no entry to excuse, and
      // the different-link case above is why that case ignores nothing.
      const dir = await tmpRepo();
      await commitFile(dir, ".gitignore", ".omp/\n", "ignore project config");
      fs.mkdirSync(path.join(dir, ".omp"));
      const branch = mint();
      const wt = path.join(dir, "wt", "checkout");
      await addWorktree(dir, wt, branch, "main");
      const elsewhere = path.join(dir, "elsewhere");
      fs.mkdirSync(elsewhere);
      fs.writeFileSync(path.join(elsewhere, "notes.md"), "mine\n");
      fs.symlinkSync(elsewhere, path.join(wt, ".omp"), "junction");
      expect(await readWorktreeDirty(dir, wt)).toBe(false);
    },
  );
});

describe("readDestinationCheckout", () => {
  it("locates the destination across project, other worktree, and nowhere", async () => {
    const dir = await tmpRepo();
    expect(await readDestinationCheckout(dir, "main")).toBe("project");
    await git(dir, ["worktree", "add", "-q", "-b", "held", path.join(dir, "wt", "held"), "main"]);
    expect(await readDestinationCheckout(dir, "held")).toBe("other");
    expect(await readDestinationCheckout(dir, "ghost")).toBe("none");
  });

  it("answers none outside a repository", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "worktree-test-"));
    cleanups.push(dir);
    expect(await readDestinationCheckout(dir, "main")).toBe("none");
  });
});

describe("mergeWorktreeBranch", () => {
  it("writes a merge commit even when the destination is an ancestor", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await commitFile(wt, "one.txt", "one\n", "one");
    await commitFile(wt, "two.txt", "two\n", "two (Fixes #7)");
    const before = (await git(dir, ["rev-parse", "main"])).trim();
    const tip = (await git(wt, ["rev-parse", "HEAD"])).trim();

    const result = await mergeWorktreeBranch(dir, branch, "main", {
      scratchRoot: path.join(dir, "scratch"),
    });

    expect(result).toEqual({
      kind: "merged",
      destination: "main",
      commits: 2,
      files: [],
      conflictsLeftIn: null,
    });
    // No fast-forward: two parents, the old destination first.
    const parents = (await git(dir, ["log", "--format=%P", "-1", "main"])).trim().split(" ");
    expect(parents).toEqual([before, tip]);
    expect((await git(dir, ["log", "--format=%B", "-1", "main"])).trim()).toBe(
      `Merge work into main (2 commits)\n\n- one\n- two (Fixes #7)\n\nFixes #7`,
    );
  });

  it("refuses a dash-leading branch name before merging", async () => {
    const dir = await tmpRepo();
    const before = (await git(dir, ["rev-parse", "main"])).trim();
    await expect(
      mergeWorktreeBranch(dir, "--force", "main", {
        scratchRoot: path.join(dir, "scratch"),
      }),
    ).rejects.toThrow(/refusing ref-like argument/);
    expect((await git(dir, ["rev-parse", "main"])).trim()).toBe(before);
  });

  it("borrows the subject of a single folded commit", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await commitFile(wt, "only.txt", "only\n", "fix: only change\n\nCloses #12\n");

    const result = await mergeWorktreeBranch(dir, branch, "main", {
      scratchRoot: path.join(dir, "scratch"),
    });

    expect(result).toEqual({
      kind: "merged",
      destination: "main",
      commits: 1,
      files: [],
      conflictsLeftIn: null,
    });
    expect((await git(dir, ["log", "--format=%B", "-1", "main"])).trim()).toBe(
      `fix: only change\n\nFixes #12`,
    );
  });

  it("excludes merge commits on the branch from the message", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await commitFile(wt, "one.txt", "one\n", "one");
    await commitFile(dir, "two.txt", "two\n", "two");
    // The session syncs main in: that merge commit is not its own work.
    await git(wt, ["merge", "-q", "--no-ff", "-m", "sync main", "main"]);

    const result = await mergeWorktreeBranch(dir, branch, "main", {
      scratchRoot: path.join(dir, "scratch"),
    });

    expect(result.kind).toBe("merged");
    expect((await git(dir, ["log", "--format=%B", "-1", "main"])).trim()).toBe(
      "one",
    );
  });

  it("refuses in the project checkout before git does, naming the overlapping files (issue #1050)", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await commitFile(wt, "one.txt", "branch side\n", "branch edit");
    // The status preflight said clean; the file went dirty between the read
    // and this call. The guard reads the working tree fresh at merge time.
    fs.writeFileSync(path.join(dir, "one.txt"), "late local edit\n");
    const before = (await git(dir, ["rev-parse", "main"])).trim();

    await expect(
      mergeWorktreeBranch(dir, branch, "main", { scratchRoot: path.join(dir, "scratch") }),
    ).rejects.toThrow(/one\.txt[\s\S]*commit or stash/);

    // Nothing moved and nothing was discarded: the edit stands untouched.
    expect((await git(dir, ["rev-parse", "main"])).trim()).toBe(before);
    expect(fs.readFileSync(path.join(dir, "one.txt"), "utf8")).toBe("late local edit\n");
  });

  it("still merges with the project checkout dirty on unrelated files (issue #1050)", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await commitFile(wt, "one.txt", "branch side\n", "branch edit");
    fs.writeFileSync(path.join(dir, ".seed"), "unrelated local edit\n");
    fs.writeFileSync(path.join(dir, "scratch.txt"), "untracked, untouched by the branch\n");

    const result = await mergeWorktreeBranch(dir, branch, "main", {
      scratchRoot: path.join(dir, "scratch"),
    });

    expect(result.kind).toBe("merged");
    expect(fs.readFileSync(path.join(dir, ".seed"), "utf8")).toBe("unrelated local edit\n");
  });

  it("merges in a scratch worktree despite a dirty project checkout (issue #1050)", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await commitFile(wt, "one.txt", "branch side\n", "branch edit");
    await git(dir, ["branch", "loose", "main"]);
    // The same path is dirty in the project checkout — irrelevant: the merge
    // runs against `loose` in a scratch worktree, not this working tree.
    fs.writeFileSync(path.join(dir, "one.txt"), "local edit\n");

    const result = await mergeWorktreeBranch(dir, branch, "loose", {
      scratchRoot: path.join(dir, "scratch"),
    });

    expect(result.kind).toBe("merged");
    expect(fs.readFileSync(path.join(dir, "one.txt"), "utf8")).toBe("local edit\n");
  });

  it("creates a two-parent merge commit when the histories have diverged", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await commitFile(wt, "one.txt", "one\n", "one");
    await commitFile(dir, "two.txt", "two\n", "two");
    const result = await mergeWorktreeBranch(dir, branch, "main", {
      scratchRoot: path.join(dir, "scratch"),
    });
    expect(result).toEqual({
      kind: "merged",
      destination: "main",
      commits: 1,
      files: [],
      conflictsLeftIn: null,
    });
    const parents = (await git(dir, ["log", "--format=%P", "-1", "main"])).trim().split(" ");
    expect(parents).toHaveLength(2);
    expect(fs.readFileSync(path.join(dir, "one.txt"), "utf8")).toBe("one\n");
    expect(fs.readFileSync(path.join(dir, "two.txt"), "utf8")).toBe("two\n");
  });

  it("leaves a conflicted merge in the project with the file list", async () => {
    const dir = await tmpRepo();
    await commitFile(dir, "conflict.txt", "line\n", "seed");
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await commitFile(wt, "conflict.txt", "B1\n", "B1");
    await commitFile(wt, "conflict.txt", "B2\n", "B2");
    await commitFile(dir, "conflict.txt", "main\n", "main edit");
    const before = (await git(dir, ["rev-parse", "main"])).trim();
    const result = await mergeWorktreeBranch(dir, branch, "main", {
      scratchRoot: path.join(dir, "scratch"),
    });
    expect(result).toEqual({
      kind: "conflicts",
      destination: "main",
      commits: 2,
      files: ["conflict.txt"],
      conflictsLeftIn: "project",
    });
    expect(fs.existsSync(path.join(dir, ".git", "MERGE_HEAD"))).toBe(true);
    expect((await git(dir, ["rev-parse", "main"])).trim()).toBe(before);
    // The generated message waits for the user's `git merge --continue`.
    expect(fs.readFileSync(path.join(dir, ".git", "MERGE_MSG"), "utf8")).toContain(
      `Merge work into main (2 commits)`,
    );
  });

  it("reports already-merged without touching the destination", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await commitFile(wt, "one.txt", "one\n", "one");
    await git(dir, ["merge", "-q", "--no-ff", "-m", "fold", branch]);
    const before = (await git(dir, ["rev-parse", "main"])).trim();
    const result = await mergeWorktreeBranch(dir, branch, "main", {
      scratchRoot: path.join(dir, "scratch"),
    });
    expect(result).toEqual({
      kind: "already-merged",
      destination: "main",
      commits: 0,
      files: [],
      conflictsLeftIn: null,
    });
    expect((await git(dir, ["rev-parse", "main"])).trim()).toBe(before);
  });

  it("rejects when the branch no longer exists", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    await addWorktree(dir, path.join(dir, "wt", "checkout"), branch, "main");
    await git(dir, ["update-ref", "-d", `refs/heads/${branch}`]);
    await expect(
      mergeWorktreeBranch(dir, branch, "main", { scratchRoot: path.join(dir, "scratch") }),
    ).rejects.toThrow(/no longer exists/);
  });

  it("merges in a scratch worktree when the destination is checked out nowhere", async () => {
    const dir = await tmpRepo();
    const scratchRoot = path.join(dir, "scratch");
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await commitFile(wt, "one.txt", "one\n", "one");
    await git(dir, ["branch", "loose", "main"]);
    const before = (await git(dir, ["rev-parse", "loose"])).trim();
    const tip = (await git(wt, ["rev-parse", "HEAD"])).trim();

    const result = await mergeWorktreeBranch(dir, branch, "loose", { scratchRoot });

    expect(result).toEqual({
      kind: "merged",
      destination: "loose",
      commits: 1,
      files: [],
      conflictsLeftIn: null,
    });
    // The destination advances to a merge commit whose first parent is the
    // old destination tip.
    const parents = (await git(dir, ["log", "--format=%P", "-1", "loose"])).trim().split(" ");
    expect(parents).toEqual([before, tip]);
    // The scratch checkout is gone from disk and from git's ledger; the
    // project checkout never moved.
    expect(fs.readdirSync(scratchRoot)).toEqual([]);
    expect(await git(dir, ["worktree", "list", "--porcelain"])).not.toContain("scratch");
    expect((await git(dir, ["branch", "--show-current"])).trim()).toBe("main");
  });

  it("aborts a conflicted scratch merge and leaves nothing behind", async () => {
    const dir = await tmpRepo();
    const scratchRoot = path.join(dir, "scratch");
    await commitFile(dir, "conflict.txt", "line\n", "seed");
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await commitFile(wt, "conflict.txt", "worktree side\n", "branch edit");
    await git(dir, ["branch", "loose", "main"]);
    // Diverge loose without leaving it checked out anywhere.
    const tmp = path.join(dir, "wt", "tmp");
    await git(dir, ["worktree", "add", "-q", tmp, "loose"]);
    await commitFile(tmp, "conflict.txt", "loose side\n", "loose edit");
    await git(dir, ["worktree", "remove", "--force", tmp]);
    const before = (await git(dir, ["rev-parse", "loose"])).trim();

    const result = await mergeWorktreeBranch(dir, branch, "loose", { scratchRoot });

    expect(result).toEqual({
      kind: "conflicts",
      destination: "loose",
      commits: 1,
      files: ["conflict.txt"],
      conflictsLeftIn: null,
    });
    expect((await git(dir, ["rev-parse", "loose"])).trim()).toBe(before);
    await expect(git(dir, ["rev-parse", "--verify", "--quiet", "MERGE_HEAD"])).rejects.toThrow();
    expect(fs.readdirSync(scratchRoot)).toEqual([]);
  });

  it("rejects when the destination is checked out in another worktree", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await commitFile(wt, "one.txt", "one\n", "one");
    await git(dir, ["worktree", "add", "-q", "-b", "held", path.join(dir, "wt", "held"), "main"]);
    await expect(
      mergeWorktreeBranch(dir, branch, "held", { scratchRoot: path.join(dir, "scratch") }),
    ).rejects.toThrow(/checked out in another worktree — pick another destination/);
  });

  it("lands under the repo's own commit-msg hook when commits cite issues bare", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await commitFile(wt, "one.txt", "one\n", "one (#5)");
    await commitFile(wt, "two.txt", "two\n", "two\n\nRefs #6");
    await git(dir, [
      "config",
      "core.hooksPath",
      path.resolve(import.meta.dirname, "../../../.githooks"),
    ]);
    const result = await mergeWorktreeBranch(dir, branch, "main", {
      scratchRoot: path.join(dir, "scratch"),
    });
    expect(result.kind).toBe("merged");
    expect((await git(dir, ["log", "--format=%b", "-1", "main"])).trim()).toBe(
      "- one (#5)\n- two\n\nRefs #5\nRefs #6",
    );
  });

  it("aborts the staged merge when a commit-msg hook refuses it", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    // The checkout and the hooks live outside the repo so its status stays empty.
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "worktree-hook-"));
    cleanups.push(outside);
    const wt = path.join(outside, "checkout");
    await addWorktree(dir, wt, branch, "main");
    await commitFile(wt, "one.txt", "one\n", "one");
    const hooks = path.join(outside, "hooks");
    fs.mkdirSync(hooks);
    fs.writeFileSync(path.join(hooks, "commit-msg"), "#!/bin/sh\necho refused >&2\nexit 1\n", {
      mode: 0o755,
    });
    await git(dir, ["config", "core.hooksPath", hooks]);
    const before = (await git(dir, ["rev-parse", "main"])).trim();
    await expect(
      mergeWorktreeBranch(dir, branch, "main", { scratchRoot: path.join(outside, "scratch") }),
    ).rejects.toThrow(/refused/);
    await expect(git(dir, ["rev-parse", "-q", "--verify", "MERGE_HEAD"])).rejects.toThrow();
    expect((await git(dir, ["rev-parse", "main"])).trim()).toBe(before);
    expect(await git(dir, ["status", "--porcelain"])).toBe("");
  });
});


describe("resolveMergeDestination", () => {
  it("resolves a branch base to that branch name", async () => {
    const dir = await tmpRepo();
    await git(dir, ["branch", "feature"]);
    expect(await resolveMergeDestination(dir, "feature")).toEqual({
      destination: "feature",
      reason: null,
    });
  });

  it("resolves a SHA base to the local branch still at that tip", async () => {
    const dir = await tmpRepo();
    const sha = (await git(dir, ["rev-parse", "HEAD"])).trim();
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    // A branch-side commit, so main is the unique branch still at the SHA.
    await commitFile(wt, "one.txt", "one\n", "one");
    expect(await resolveMergeDestination(dir, sha)).toEqual({
      destination: "main",
      reason: null,
    });
  });

  it("resolves a moved-on SHA base to the project's current branch that contains it", async () => {
    const dir = await tmpRepo();
    const cut = (await git(dir, ["rev-parse", "HEAD"])).trim();
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await commitFile(wt, "one.txt", "one\n", "one");
    // main moves past the cut point, so no branch points at it anymore.
    await commitFile(dir, "two.txt", "two\n", "two");
    expect(await resolveMergeDestination(dir, cut)).toEqual({
      destination: "main",
      reason: null,
    });
  });

  it("resolves to no-branch-match when a detached project matches no branch", async () => {
    const dir = await tmpRepo();
    const cut = (await git(dir, ["rev-parse", "HEAD"])).trim();
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await commitFile(wt, "one.txt", "one\n", "one");
    await commitFile(dir, "two.txt", "two\n", "two");
    await git(dir, ["checkout", "--detach"]);
    expect(await resolveMergeDestination(dir, cut)).toEqual({
      destination: null,
      reason: "no-branch-match",
    });
  });

  it("resolves to base-gone for a deleted name and for a null base", async () => {
    const dir = await tmpRepo();
    await git(dir, ["branch", "feature"]);
    await git(dir, ["branch", "-D", "feature"]);
    expect(await resolveMergeDestination(dir, "feature")).toEqual({
      destination: null,
      reason: "base-gone",
    });
    expect(await resolveMergeDestination(dir, null)).toEqual({
      destination: null,
      reason: "base-gone",
    });
  });

  it("resolves to no-repo instead of throwing outside a repository", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "worktree-test-"));
    cleanups.push(dir);
    expect(await resolveMergeDestination(dir, "main")).toEqual({
      destination: null,
      reason: "no-repo",
    });
  });
});

describe("addWorktreeForBranch", () => {
  it("checks out an existing branch and records the default branch as base", async () => {
    const dir = await tmpRepo();
    await git(dir, ["branch", "topic"]);
    const tmp = path.join(dir, "wt", "tmp");
    await git(dir, ["worktree", "add", "-q", tmp, "topic"]);
    await commitFile(tmp, "topic.txt", "t\n", "topic work");
    await git(dir, ["worktree", "remove", "--force", tmp]);

    const wtPath = path.join(dir, "wt", "topic");
    const base = await addWorktreeForBranch(dir, wtPath, "topic");

    expect(base).toBe("main");
    expect((await git(wtPath, ["branch", "--show-current"])).trim()).toBe("topic");
    // The branch's prior work is present in the checkout.
    expect(fs.readFileSync(path.join(wtPath, "topic.txt"), "utf8")).toBe("t\n");
  });

  it("rejects when the branch is held by another worktree", async () => {
    const dir = await tmpRepo();
    await git(dir, ["branch", "topic"]);
    await addWorktreeForBranch(dir, path.join(dir, "wt", "one"), "topic");
    await expect(
      addWorktreeForBranch(dir, path.join(dir, "wt", "two"), "topic"),
    ).rejects.toThrow(/already used by worktree|already checked out/);
  });

  it("rejects for a branch that does not exist", async () => {
    const dir = await tmpRepo();
    await expect(
      addWorktreeForBranch(dir, path.join(dir, "wt", "ghost"), "ghost"),
    ).rejects.toThrow(/ghost/);
  });
});

describe("addWorktreeFromNewBase (issue #405)", () => {
  const listBranches = async (dir: string): Promise<string[]> =>
    (await git(dir, ["for-each-ref", "refs/heads", "--format=%(refname:short)"]))
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "");

  it("creates both branches, cuts the session from the base, records the base", async () => {
    const dir = await tmpRepo();
    await commitFile(dir, "other.txt", "o\n", "base tip");
    const wtPath = path.join(dir, "wt", "omp-ui-TECH-123-f918c1d1");

    const base = await addWorktreeFromNewBase(
      dir, wtPath, "omp-ui/TECH-123/f918c1d1", "TECH-123", "main");

    expect(base).toBe("TECH-123");
    expect((await listBranches(dir)).sort()).toEqual(
      ["TECH-123", "main", "omp-ui/TECH-123/f918c1d1"].sort(),
    );
    // The project's checkout never moved.
    expect((await git(dir, ["branch", "--show-current"])).trim()).toBe("main");
    // The session branch is cut AT the new base's commit: same tip until
    // session work lands on top of it.
    const sessionTip = (await git(wtPath, ["rev-parse", "HEAD"])).trim();
    const tip = (await git(dir, ["rev-parse", "TECH-123"])).trim();
    expect(sessionTip).toBe(tip);
    expect((await git(wtPath, ["branch", "--show-current"])).trim()).toBe(
      "omp-ui/TECH-123/f918c1d1",
    );
  });

  it("cuts the base at HEAD when no start point is given", async () => {
    const dir = await tmpRepo();
    const head = (await git(dir, ["rev-parse", "HEAD"])).trim();
    const wtPath = path.join(dir, "wt", "s");

    const base = await addWorktreeFromNewBase(dir, wtPath, "omp-ui/s1a2b3c4", "NEWBASE", null);

    expect(base).toBe("NEWBASE");
    expect((await git(dir, ["rev-parse", "NEWBASE"])).trim()).toBe(head);
  });

  it("rolls the new base back when the session branch collides with it", async () => {
    const dir = await tmpRepo();
    await expect(
      addWorktreeFromNewBase(dir, path.join(dir, "wt", "x"), "TECH-123", "TECH-123", "main"),
    ).rejects.toThrow(/already exists/);
    // Neither the checkout nor the created ref survives the rollback.
    expect(await listBranches(dir)).toEqual(["main"]);
    expect(fs.existsSync(path.join(dir, "wt", "x"))).toBe(false);
  });

  it("propagates git's refusal for a taken base name and creates nothing", async () => {
    const dir = await tmpRepo();
    await git(dir, ["branch", "TECH-123"]);
    await expect(
      addWorktreeFromNewBase(
        dir, path.join(dir, "wt", "y"), "omp-ui/TECH-123/f918c1d1", "TECH-123", "main"),
    ).rejects.toThrow(/already exists/);
    expect(await listBranches(dir)).toEqual(["TECH-123", "main"].sort());
    expect(fs.existsSync(path.join(dir, "wt", "y"))).toBe(false);
  });
});

describe("previewMerge", () => {
  it("answers unknown where the probe cannot run", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "worktree-test-"));
    cleanups.push(dir);
    expect(await previewMerge(dir, "main", "other")).toEqual({ kind: "unknown" });
  });

  it("names the conflicted file without touching either tree", async () => {
    const dir = await tmpRepo();
    await commitFile(dir, "conflict.txt", "line\n", "seed");
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await commitFile(wt, "conflict.txt", "side A\n", "A");
    await commitFile(dir, "conflict.txt", "side B\n", "B");
    expect(await previewMerge(dir, "main", branch)).toEqual({
      kind: "conflicts",
      files: ["conflict.txt"],
    });
    // A prediction moves nothing: no merge is in progress anywhere.
    await expect(git(dir, ["rev-parse", "--verify", "--quiet", "MERGE_HEAD"])).rejects.toThrow();
  });
});

describe("syncWorktree", () => {
  it("merges the destination's new commits into the worktree", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await commitFile(dir, "new.txt", "n\n", "main moves on");

    expect(await syncWorktree(dir, wt, "main")).toEqual({ kind: "merged", source: "main", files: [] });
    expect(fs.readFileSync(path.join(wt, "new.txt"), "utf8")).toBe("n\n");
    // Catching up twice is a no-op, not an empty merge.
    expect(await syncWorktree(dir, wt, "main")).toEqual({
      kind: "up-to-date",
      source: "main",
      files: [],
    });
  });

  it("leaves conflicts in the worktree, mid-merge, and reports them", async () => {
    const dir = await tmpRepo();
    await commitFile(dir, "conflict.txt", "line\n", "seed");
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await commitFile(wt, "conflict.txt", "worktree side\n", "branch edit");
    await commitFile(dir, "conflict.txt", "main side\n", "main edit");

    const result = await syncWorktree(dir, wt, "main");
    expect(result).toEqual({ kind: "conflicts", source: "main", files: ["conflict.txt"] });
    // The merge is in progress in the WORKTREE — that is the point (issue #387).
    await expect(git(wt, ["rev-parse", "--verify", "MERGE_HEAD"])).resolves.toBeTruthy();
    expect(fs.readFileSync(path.join(wt, "conflict.txt"), "utf8")).toContain("<<<<<<<");
  });

  it("refuses a dirty checkout before touching git", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await commitFile(dir, "new.txt", "n\n", "main moves on");
    fs.writeFileSync(path.join(wt, "draft.txt"), "uncommitted\n");

    await expect(syncWorktree(dir, wt, "main")).rejects.toThrow(
      /commit or discard the worktree's changes before syncing/,
    );
    expect((await git(wt, ["rev-parse", "HEAD"])).trim()).toBe(
      (await git(dir, ["rev-parse", branch])).trim(),
    );
    await expect(git(wt, ["rev-parse", "--verify", "--quiet", "MERGE_HEAD"])).rejects.toThrow();
  });

  it("rejects when the source branch no longer exists", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await expect(syncWorktree(dir, wt, "gone")).rejects.toThrow(/no longer exists/);
  });
});

describe("renameWorktreeBranch", () => {
  it("follows the checkout's HEAD and retires the old name", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await commitFile(wt, "one.txt", "one\n", "one");

    await renameWorktreeBranch(wt, branch, "feat/renamed");

    expect((await git(wt, ["branch", "--show-current"])).trim()).toBe("feat/renamed");
    expect((await git(dir, ["branch", "--list", branch])).trim()).toBe("");
    expect((await git(dir, ["branch", "--format=%(refname:short)", "--list", "feat/renamed"])).trim()).toBe("feat/renamed");
    // The commit history moved with the name.
    expect(fs.readFileSync(path.join(wt, "one.txt"), "utf8")).toBe("one\n");
  });

  it("rejects with git's message on a name collision", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await expect(renameWorktreeBranch(wt, branch, "main")).rejects.toThrow(/already exists/);
  });

  it("refuses dash-leading names", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await expect(renameWorktreeBranch(wt, branch, "--force")).rejects.toThrow(
      /refusing ref-like argument/,
    );
    expect((await git(wt, ["branch", "--show-current"])).trim()).toBe(branch);
  });
});

describe("landedInDestination (issue #1313)", () => {
  it("accepts a merge landing by raw ancestry", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await commitFile(wt, "one.txt", "one\n", "one");
    await git(dir, ["merge", "-q", "--no-ff", "-m", "fold", branch]);
    expect(await landedInDestination(dir, branch, "main")).toBe(true);
  });

  it("accepts a rebased landing: the tip is not an ancestor, its patch twin is", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await commitFile(wt, "one.txt", "one\n", "one");
    const sha = (await git(wt, ["rev-parse", "HEAD"])).trim();
    // The landing moved the content as an equivalent copy onto advanced main
    // (rebase + ff, or a cherry-pick after other work): different parent, so
    // a different SHA carrying the same patch. Raw ancestry fails; the finish
    // gate must not. (On an unmoved base git re-creates the identical commit
    // object, which would test nothing.)
    await commitFile(dir, "other.txt", "other\n", "other work lands first");
    await git(dir, ["cherry-pick", "--quiet", sha]);
    await expect(git(dir, ["merge-base", "--is-ancestor", branch, "main"])).rejects.toThrow();
    expect(await landedInDestination(dir, branch, "main")).toBe(true);
    // The finish read hands HEAD's SHA to the same probe, not a ref name.
    expect(await landedInDestination(dir, sha, "main")).toBe(true);
  });

  it("refuses work whose patch is not in the destination", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await commitFile(wt, "one.txt", "one\n", "one");
    expect(await landedInDestination(dir, branch, "main")).toBe(false);
  });

  it("refuses a squash landing: the combined commit shares no patch-id", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await commitFile(wt, "one.txt", "one\n", "one");
    await commitFile(wt, "two.txt", "two\n", "two");
    // Squashing two commits into one drops the per-commit provenance git
    // cherry needs: the CONTENT is landed but no individual patch twin
    // exists, so the conservative refusal stays. (A single-commit squash does
    // match — its combined diff is that commit's patch — and is accepted,
    // correctly: the provenance survives.)
    await git(dir, ["merge", "-q", "--squash", branch]);
    await git(dir, ["commit", "-q", "-m", "squashed"]);
    expect(await landedInDestination(dir, branch, "main")).toBe(false);
  });

  it("refuses a branch carrying a merge even when every parent patch landed", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    const side = mint("side");
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await commitFile(wt, "b.txt", "b\n", "B");
    const shaB = (await git(wt, ["rev-parse", "HEAD"])).trim();
    await git(wt, ["checkout", "-q", "-b", side]);
    await commitFile(wt, "c.txt", "c\n", "C");
    const shaC = (await git(wt, ["rev-parse", "HEAD"])).trim();
    await git(wt, ["checkout", "-q", branch]);
    await git(wt, ["merge", "-q", "--no-ff", "-m", "M", side]);
    await git(dir, ["cherry-pick", "--quiet", shaB]);
    await git(dir, ["cherry-pick", "--quiet", shaC]);
    // git cherry ignores merge commits and would answer yes here; an evil
    // merge's conflict-resolution content lives in no parent patch, so the
    // merge-count guard keeps this refused.
    const cherry = await git(dir, ["cherry", "-v", "main", branch]);
    expect(cherry.split(/\r?\n/).some((line) => line.startsWith("+"))).toBe(false);
    expect(await landedInDestination(dir, branch, "main")).toBe(false);
  });
});

describe("removeWorktreeBranch", () => {
  it("removes a branch verified merged into a named candidate", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await commitFile(wt, "one.txt", "one\n", "one");
    await git(dir, ["merge", "-q", "--no-ff", "-m", "fold", branch]);
    // The delete path runs after the checkout is gone — mirror that order.
    await removeWorktree(dir, wt);
    const result = await removeWorktreeBranch(dir, branch, ["main"]);
    expect(result).toEqual({ kind: "removed" });
    expect((await git(dir, ["branch", "--list", branch])).trim()).toBe("");
  });

  it("removes a branch merged into a candidate that is not HEAD (-D after verified ancestry)", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await commitFile(wt, "one.txt", "one\n", "one");
    await git(dir, ["merge", "-q", "--no-ff", "-m", "fold", branch]);
    await removeWorktree(dir, wt);
    // The project moves off main to a branch without the commit: plain -d
    // would refuse; the caller's ancestry check licenses -D (issue #385).
    await git(dir, ["checkout", "-q", "-b", "elsewhere", "HEAD~1"]);
    const result = await removeWorktreeBranch(dir, branch, ["main"]);
    expect(result).toEqual({ kind: "removed" });
    expect((await git(dir, ["branch", "--list", branch])).trim()).toBe("");
  });

  it("removes a branch landed by patch equivalence only (#1313: rebased landing)", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await commitFile(wt, "one.txt", "one\n", "one");
    // The supervisor landed the content as a copy onto advanced main (the
    // rebase + ff recipe), then removed the checkout: ancestry fails, patch
    // equivalence holds, and deleting unlanded-work safety still rides that
    // check.
    const sha = (await git(wt, ["rev-parse", "HEAD"])).trim();
    await commitFile(dir, "other.txt", "other\n", "other work lands first");
    await git(dir, ["cherry-pick", "--quiet", sha]);
    await removeWorktree(dir, wt);
    const result = await removeWorktreeBranch(dir, branch, ["main"]);
    expect(result).toEqual({ kind: "removed" });
    expect((await git(dir, ["branch", "--list", branch])).trim()).toBe("");
  });

  it("keeps a branch merged into none of the candidates", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await commitFile(wt, "one.txt", "one\n", "one");
    await removeWorktree(dir, wt);
    const result = await removeWorktreeBranch(dir, branch, ["main", "release/x"]);
    expect(result).toEqual({ kind: "kept-unmerged" });
    expect((await git(dir, ["branch", "--list", branch])).trim()).toBe(branch);
  });

  it("keeps the branch when no candidate exists as a local branch", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await commitFile(wt, "one.txt", "one\n", "one");
    await removeWorktree(dir, wt);
    const result = await removeWorktreeBranch(dir, branch, ["deleted-candidate"]);
    expect(result).toEqual({ kind: "kept-no-destination" });
    expect((await git(dir, ["branch", "--list", branch])).trim()).toBe(branch);
  });

  it("reports already-gone when the branch ref no longer exists", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    await addWorktree(dir, path.join(dir, "wt", "checkout"), branch, "main");
    await git(dir, ["update-ref", "-d", `refs/heads/${branch}`]);
    expect(await removeWorktreeBranch(dir, branch, ["main"])).toEqual({ kind: "already-gone" });
  });

  it("reports kept-refused with git's detail when git itself refuses", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    // Merged into main, but the checkout still lives: -D refuses a branch
    // another worktree holds — the caller removes the checkout first.
    expect(await removeWorktreeBranch(dir, branch, ["main"])).toEqual({
      kind: "kept-refused",
      detail: expect.stringContaining(branch),
    });
    expect(
      (await git(dir, ["branch", "--format=%(refname:short)", "--list", branch])).trim(),
    ).toBe(branch);
  });

  it("never deletes a branch when the only destination candidate is the branch itself (#1363)", async () => {
    const dir = await tmpRepo();
    // Move project checkout off main so main can be held by a worktree, then removed.
    await git(dir, ["checkout", "-q", "-b", "other"]);
    const wt = path.join(dir, "wt", "main");
    await addWorktreeForBranch(dir, wt, "main");
    await removeWorktree(dir, wt);
    const result = await removeWorktreeBranch(dir, "main", ["main"]);
    expect(result).toEqual({ kind: "kept-no-destination" });
    expect(
      (await git(dir, ["branch", "--format=%(refname:short)", "--list", "main"])).trim(),
    ).toBe("main");
  });

  it("deletes an unmerged local branch when mergedCommits covers it even with no local destination branch (#1408)", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await commitFile(wt, "squash.txt", "squash\n", "squash work");
    const headSha = (await git(wt, ["rev-parse", "HEAD"])).trim();
    await removeWorktree(dir, wt);
    const result = await removeWorktreeBranch(dir, branch, ["deleted-candidate"], { mergedCommits: [headSha] });
    expect(result).toEqual({ kind: "removed" });
    expect((await git(dir, ["branch", "--list", branch])).trim()).toBe("");
  });

  it("refuses deletion on branch/tag name collision when only the tag is covered (#1408)", async () => {
    const dir = await tmpRepo();
    const branch = "v1-collision";
    const wt = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wt, branch, "main");
    await commitFile(wt, "unmerged.txt", "unmerged\n", "unmerged");
    const mainSha = (await git(dir, ["rev-parse", "refs/heads/main"])).trim();
    // Tag shares the branch name and points to main (which is covered by main).
    await git(dir, ["tag", branch, mainSha]);
    await removeWorktree(dir, wt);
    const result = await removeWorktreeBranch(dir, branch, ["main"], { mergedCommits: [mainSha] });
    expect(result).toEqual({ kind: "kept-unmerged" });
    expect((await git(dir, ["branch", "--list", branch])).trim()).toBe(branch);
  });

  it("refuses deleting the repo default branch or a destination branch even when a second candidate contains it (#1408)", async () => {
    const dir = await tmpRepo();
    await git(dir, ["checkout", "-q", "-b", "topic"]);
    await commitFile(dir, "topic.txt", "topic\n", "topic ahead of main");
    const topicSha = (await git(dir, ["rev-parse", "HEAD"])).trim();
    // Default branch main is an ancestor of topic, yet must never be deleted.
    const defaultResult = await removeWorktreeBranch(dir, "main", ["topic"], { mergedCommits: [topicSha] });
    expect(defaultResult).toEqual({
      kind: "kept-refused",
      detail: "refusing to delete the repository's default branch",
    });
    expect((await git(dir, ["branch", "--list", "main"])).trim()).toBe("main");

    // Destination branch release/x included in destinations alongside topic (which contains release/x).
    await git(dir, ["branch", "release/x", "main"]);
    const destResult = await removeWorktreeBranch(dir, "release/x", ["release/x", "topic"], {
      mergedCommits: [topicSha],
    });
    expect(destResult).toEqual({ kind: "kept-no-destination" });
    expect((await git(dir, ["branch", "--list", "release/x"])).trim()).toBe("release/x");
  });
});

describe("removeWorktree", () => {
  it("removes a dirty checkout, keeping the branch", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    const wtPath = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wtPath, branch, "main");
    fs.writeFileSync(path.join(wtPath, "untracked.txt"), "dirty\n");
    await removeWorktree(dir, wtPath);
    expect(fs.existsSync(wtPath)).toBe(false);
    expect((await git(dir, ["branch", "--list", branch])).trim()).toBe(branch);
  });

  it("falls back to fs removal and prune when the checkout dir is already gone", async () => {
    const dir = await tmpRepo();
    const branch = mint();
    const wtPath = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wtPath, branch, "main");
    fs.rmSync(wtPath, { recursive: true, force: true });
    await removeWorktree(dir, wtPath);
    const list = await git(dir, ["worktree", "list", "--porcelain"]);
    // git emits porcelain paths in forward-slash form on every platform,
    // but fs.realpathSync.native carries the platform separator — normalize
    // both sides so the comparison holds on Windows too (issue #230).
    expect(
      list.split("\n").filter((l) => l.startsWith("worktree ")).map(path.normalize),
    ).toEqual([path.normalize(`worktree ${fs.realpathSync.native(dir)}`)]);
    expect((await git(dir, ["branch", "--list", branch])).trim()).toBe(branch);
  });

  it("unlinks a linked project .omp instead of deleting through it (issue #325)", async () => {
    const dir = await tmpRepo();
    const wtPath = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wtPath, mint(), "main");
    fs.mkdirSync(path.join(dir, ".omp"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".omp", "mcp.json"), "{}\n");
    await linkProjectOmpDir(dir, wtPath);
    // Break the checkout's git metadata so `git worktree remove` fails and the
    // recursive-rm fallback runs (issue #291's cleanup path). Either delete can
    // now reach the tree only after the generated link is gone, so the project's
    // own `.omp` is unreachable from the checkout on every platform (#325, #424).

    await removeWorktree(dir, wtPath);

    expect(fs.existsSync(wtPath)).toBe(false);
    expect(fs.readFileSync(path.join(dir, ".omp", "mcp.json"), "utf8")).toBe("{}\n");
  });

  it("unlinks the generated .omp link before git removes the checkout (issue #424)", async () => {
    // The git path, not the fallback: Git for Windows reads the junction's
    // directory attribute, so handing it the linked tree walks into the
    // project's real `.omp` and leaves the checkout standing.
    const dir = await tmpRepo();
    const wtPath = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wtPath, mint(), "main");
    fs.mkdirSync(path.join(dir, ".omp"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".omp", "mcp.json"), "{}\n");
    await linkProjectOmpDir(dir, wtPath);

    await removeWorktree(dir, wtPath);

    expect(fs.existsSync(wtPath)).toBe(false);
    expect(fs.readFileSync(path.join(dir, ".omp", "mcp.json"), "utf8")).toBe("{}\n");
  });

  it("removes a clean checkout with generated .omp link under requireClean without --force (#1408)", async () => {
    const dir = await tmpRepo();
    const wtPath = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wtPath, mint(), "main");
    fs.mkdirSync(path.join(dir, ".omp"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".omp", "mcp.json"), "{}\n");
    await linkProjectOmpDir(dir, wtPath);

    await removeWorktree(dir, wtPath, { requireClean: true });

    expect(fs.existsSync(wtPath)).toBe(false);
    expect(fs.readFileSync(path.join(dir, ".omp", "mcp.json"), "utf8")).toBe("{}\n");
  });

  it("refuses dirty or locked checkouts under requireClean, leaving dirty files untouched and restoring .omp (#1408)", async () => {
    const dir = await tmpRepo();
    const wtPath = path.join(dir, "wt", "checkout");
    await addWorktree(dir, wtPath, mint(), "main");
    fs.mkdirSync(path.join(dir, ".omp"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".omp", "mcp.json"), "{}\n");
    await linkProjectOmpDir(dir, wtPath);
    const dirtyFile = path.join(wtPath, "dirty.txt");
    fs.writeFileSync(dirtyFile, "keep me\n");

    await expect(removeWorktree(dir, wtPath, { requireClean: true })).rejects.toThrow();
    expect(fs.readFileSync(dirtyFile, "utf8")).toBe("keep me\n");
    expect(fs.lstatSync(path.join(wtPath, ".omp")).isSymbolicLink()).toBe(true);

    // Clean checkout locked in git: dirty pre-check passes, .omp unlinks, git refuses without --force,
    // and removeWorktree restores the .omp symlink before rethrowing.
    fs.rmSync(dirtyFile);
    await git(dir, ["worktree", "lock", wtPath]);
    await expect(removeWorktree(dir, wtPath, { requireClean: true })).rejects.toThrow();
    expect(fs.existsSync(wtPath)).toBe(true);
    expect(fs.lstatSync(path.join(wtPath, ".omp")).isSymbolicLink()).toBe(true);
    await git(dir, ["worktree", "unlock", wtPath]);
  });
});

describe("reclaimCheckouts", () => {
  it("uses the explicit survivor snapshot and reclaims a distinct checkout once", async () => {
    const project = await tmpRepo();
    const worktreesRoot = fs.mkdtempSync(path.join(os.tmpdir(), "worktree-lifecycle-"));
    cleanups.push(worktreesRoot);
    const branch = mint();
    const worktreePath = mintWorktreePath(worktreesRoot, project, branch);
    const base = await addWorktree(project, worktreePath, branch, null);
    const checkout = { projectCwd: project, worktree: { path: worktreePath, branch, base } };

    await expect(
      reclaimCheckouts([checkout], {
        worktreesRoot,
        survivingSessions: [{ worktree: checkout.worktree }],
      }),
    ).resolves.toEqual([
      expect.objectContaining({ checkoutKept: "shared", branchOutcome: "not-attempted" }),
    ]);
    expect(fs.existsSync(worktreePath)).toBe(true);

    const reclaimed = await reclaimCheckouts([checkout, checkout], {
      worktreesRoot,
      survivingSessions: [],
    });
    expect(reclaimed).toHaveLength(1);
    expect(reclaimed[0]).toEqual(
      expect.objectContaining({ checkoutKept: null, branchOutcome: "removed" }),
    );
    expect(fs.existsSync(worktreePath)).toBe(false);
    expect((await git(project, ["branch", "--list", branch])).trim()).toBe("");
  });

  it("never removes a checkout whose descriptor is non-canonical", async () => {
    const project = await tmpRepo();
    const worktreesRoot = fs.mkdtempSync(path.join(os.tmpdir(), "worktree-lifecycle-"));
    cleanups.push(worktreesRoot);
    const branch = mint();
    const worktreePath = path.join(worktreesRoot, "not-the-minted-path");
    await addWorktree(project, worktreePath, branch, null);

    const [result] = await reclaimCheckouts(
      [{ projectCwd: project, worktree: { path: worktreePath, branch, base: "main" } }],
      { worktreesRoot, survivingSessions: [], warn: () => {} },
    );
    expect(result?.checkoutKept).toBe("non-canonical");
    expect(fs.existsSync(worktreePath)).toBe(true);
  });

  it("reclaims a checkout whose branch was renamed in place (canonical keys on the slot dir)", async () => {
    const project = await tmpRepo();
    const worktreesRoot = fs.mkdtempSync(path.join(os.tmpdir(), "worktree-lifecycle-"));
    cleanups.push(worktreesRoot);
    const branch = mint();
    const worktreePath = mintWorktreePath(worktreesRoot, project, branch);
    const base = await addWorktree(project, worktreePath, branch, null);
    // Issues #386/#389: auto-naming renames the branch; the path stays put.
    await renameWorktreeBranch(worktreePath, branch, "feat/renamed");

    const [result] = await reclaimCheckouts(
      [{ projectCwd: project, worktree: { path: worktreePath, branch: "feat/renamed", base } }],
      { worktreesRoot, survivingSessions: [], warn: () => {} },
    );
    expect(result).toEqual(
      expect.objectContaining({ checkoutKept: null, branchOutcome: "removed" }),
    );
    expect(fs.existsSync(worktreePath)).toBe(false);
    expect((await git(project, ["branch", "--list", "feat/renamed"])).trim()).toBe("");
  });

  it("honours keepBranch: checkout gone, ref survives, kept-requested reported", async () => {
    const project = await tmpRepo();
    const worktreesRoot = fs.mkdtempSync(path.join(os.tmpdir(), "worktree-lifecycle-"));
    cleanups.push(worktreesRoot);
    const branch = mint();
    const worktreePath = mintWorktreePath(worktreesRoot, project, branch);
    const base = await addWorktree(project, worktreePath, branch, null);
    await commitFile(worktreePath, "one.txt", "one\n", "one");

    const [result] = await reclaimCheckouts(
      [{ projectCwd: project, worktree: { path: worktreePath, branch, base }, keepBranch: true }],
      { worktreesRoot, survivingSessions: [] },
    );
    expect(result).toEqual(
      expect.objectContaining({ checkoutKept: null, branchOutcome: "kept-requested" }),
    );
    expect(fs.existsSync(worktreePath)).toBe(false);
    expect((await git(project, ["branch", "--list", branch])).trim()).toBe(branch);
  });

  it("deletes the branch via mergedInto when the base destination does not contain it", async () => {
    const project = await tmpRepo();
    const worktreesRoot = fs.mkdtempSync(path.join(os.tmpdir(), "worktree-lifecycle-"));
    cleanups.push(worktreesRoot);
    const branch = mint();
    const worktreePath = mintWorktreePath(worktreesRoot, project, branch);
    const base = await addWorktree(project, worktreePath, branch, null);
    await commitFile(worktreePath, "one.txt", "one\n", "one");
    // release/x (checked out nowhere) was just merged to contain the branch.
    await git(project, ["branch", "release/x", branch]);

    const [result] = await reclaimCheckouts(
      [
        {
          projectCwd: project,
          worktree: { path: worktreePath, branch, base },
          mergedInto: "release/x",
        },
      ],
      { worktreesRoot, survivingSessions: [] },
    );
    expect(result).toEqual(
      expect.objectContaining({ checkoutKept: null, branchOutcome: "removed" }),
    );
    expect((await git(project, ["branch", "--list", branch])).trim()).toBe("");
    expect((await git(project, ["branch", "--list", "release/x"])).trim()).toBe("release/x");
  });

  it("forwards mergedCommits and requireClean, keeping checkout and branch on dirty refusal (#1408)", async () => {
    const project = await tmpRepo();
    const worktreesRoot = fs.mkdtempSync(path.join(os.tmpdir(), "worktree-lifecycle-"));
    cleanups.push(worktreesRoot);
    const branch = mint();
    const worktreePath = mintWorktreePath(worktreesRoot, project, branch);
    const base = await addWorktree(project, worktreePath, branch, null);
    await commitFile(worktreePath, "feat.txt", "feat\n", "feat");
    const headSha = (await git(worktreePath, ["rev-parse", "HEAD"])).trim();

    // Dirty checkout under requireClean fails cleanly without touching the branch.
    fs.writeFileSync(path.join(worktreePath, "uncommitted.txt"), "wip\n");
    const [dirtyResult] = await reclaimCheckouts(
      [
        {
          projectCwd: project,
          worktree: { path: worktreePath, branch, base },
          mergedCommits: [headSha],
          requireClean: true,
        },
      ],
      { worktreesRoot, survivingSessions: [], warn: () => {} },
    );
    expect(dirtyResult).toEqual(
      expect.objectContaining({ checkoutKept: "failed", branchOutcome: "not-attempted" }),
    );
    expect(fs.existsSync(worktreePath)).toBe(true);
    expect(
      (await git(project, ["branch", "--format=%(refname:short)", "--list", branch])).trim(),
    ).toBe(branch);

    // Once clean, requireClean removes the checkout and mergedCommits deletes the local branch.
    fs.rmSync(path.join(worktreePath, "uncommitted.txt"));
    const [cleanResult] = await reclaimCheckouts(
      [
        {
          projectCwd: project,
          worktree: { path: worktreePath, branch, base },
          mergedCommits: [headSha],
          requireClean: true,
        },
      ],
      { worktreesRoot, survivingSessions: [], warn: () => {} },
    );
    expect(cleanResult).toEqual(
      expect.objectContaining({ checkoutKept: null, branchOutcome: "removed" }),
    );
    expect(fs.existsSync(worktreePath)).toBe(false);
    expect((await git(project, ["branch", "--list", branch])).trim()).toBe("");
  });
});

describe("sweepOrphanWorktrees", () => {
  /** A bare temp dir standing in for the worktrees root — the sweep is pure fs. */
  function tmpRoot(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "worktree-sweep-"));
    cleanups.push(dir);
    return dir;
  }

  it("removes unreferenced leaves while a referenced sibling keeps its project dir", async () => {
    const root = tmpRoot();
    const kept = path.join(root, "proj--aaaa1111", "kept");
    const orphan = path.join(root, "proj--aaaa1111", "orphan");
    fs.mkdirSync(kept, { recursive: true });
    fs.mkdirSync(orphan, { recursive: true });
    fs.writeFileSync(path.join(orphan, "file.txt"), "x\n");

    const removed = await sweepOrphanWorktrees(root, new Set([path.resolve(kept)]));
    expect(removed).toEqual([path.join(path.resolve(root), "proj--aaaa1111", "orphan")]);
    expect(fs.existsSync(kept)).toBe(true);
    expect(fs.existsSync(orphan)).toBe(false);
    expect(fs.existsSync(path.join(root, "proj--aaaa1111"))).toBe(true);
  });

  it("prunes a project dir emptied by the sweep", async () => {
    const root = tmpRoot();
    fs.mkdirSync(path.join(root, "gone--bbbb2222", "leaf"), { recursive: true });

    const removed = await sweepOrphanWorktrees(root, new Set());
    expect(removed).toEqual([path.join(path.resolve(root), "gone--bbbb2222", "leaf")]);
    expect(fs.existsSync(path.join(root, "gone--bbbb2222"))).toBe(false);
  });

  it("removes a stray non-directory entry at the project level", async () => {
    const root = tmpRoot();
    fs.writeFileSync(path.join(root, "stray.txt"), "junk\n");

    const removed = await sweepOrphanWorktrees(root, new Set());
    expect(removed).toEqual([path.join(path.resolve(root), "stray.txt")]);
    expect(fs.existsSync(path.join(root, "stray.txt"))).toBe(false);
  });

  it("resolves to [] when the root does not exist", async () => {
    const root = path.join(tmpRoot(), "never-created");
    expect(await sweepOrphanWorktrees(root, new Set())).toEqual([]);
  });

  it("unlinks a linked project .omp instead of deleting through it (issue #325)", async () => {
    const root = tmpRoot();
    const project = tmpRoot();
    const leaf = path.join(root, "proj--cccc3333", "leaf");
    fs.mkdirSync(leaf, { recursive: true });
    fs.mkdirSync(path.join(project, ".omp"), { recursive: true });
    fs.writeFileSync(path.join(project, ".omp", "mcp.json"), "{}\n");
    await linkProjectOmpDir(project, leaf);

    const removed = await sweepOrphanWorktrees(root, new Set());

    expect(removed).toEqual([path.join(path.resolve(root), "proj--cccc3333", "leaf")]);
    expect(fs.readFileSync(path.join(project, ".omp", "mcp.json"), "utf8")).toBe("{}\n");
  });
});

describe("linkProjectOmpDir", () => {
  /** A project dir and a checkout dir outside it — the link is pure fs. */
  function pair(): { project: string; checkout: string } {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "worktree-omp-link-"));
    cleanups.push(dir);
    const project = path.join(dir, "project");
    const checkout = path.join(dir, "worktrees", "proj--aaaa1111", "branch");
    fs.mkdirSync(project, { recursive: true });
    fs.mkdirSync(checkout, { recursive: true });
    return { project, checkout };
  }

  it("links the project's .omp into the checkout, so a write there lands on the project file", async () => {
    const { project, checkout } = pair();
    fs.mkdirSync(path.join(project, ".omp"), { recursive: true });
    fs.writeFileSync(path.join(project, ".omp", "mcp.json"), '{"mcpServers":{}}\n');

    await linkProjectOmpDir(project, checkout);

    const link = path.join(checkout, ".omp");
    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
    // One source of truth: omp reads the project's file in the checkout, and a
    // write through the link is the project's own file, not a drifting copy.
    expect(fs.readFileSync(path.join(link, "mcp.json"), "utf8")).toBe('{"mcpServers":{}}\n');
    fs.writeFileSync(path.join(link, "mcp.json"), '{"mcpServers":{"a":{}}}\n');
    expect(fs.readFileSync(path.join(project, ".omp", "mcp.json"), "utf8")).toBe(
      '{"mcpServers":{"a":{}}}\n',
    );
  });

  it("leaves a checkout that already owns a real .omp alone", async () => {
    const { project, checkout } = pair();
    fs.mkdirSync(path.join(project, ".omp"), { recursive: true });
    fs.writeFileSync(path.join(project, ".omp", "mcp.json"), "project\n");
    // A repo that tracks `.omp/` checks its own copy out; the branch's config
    // is what omp reads there, so the link must not shadow it.
    fs.mkdirSync(path.join(checkout, ".omp"), { recursive: true });
    fs.writeFileSync(path.join(checkout, ".omp", "mcp.json"), "tracked\n");

    await linkProjectOmpDir(project, checkout);

    expect(fs.lstatSync(path.join(checkout, ".omp")).isSymbolicLink()).toBe(false);
    expect(fs.readFileSync(path.join(checkout, ".omp", "mcp.json"), "utf8")).toBe("tracked\n");
  });

  it("is a no-op without a project .omp, and idempotent when there is one", async () => {
    const { project, checkout } = pair();

    await linkProjectOmpDir(project, checkout);
    expect(fs.existsSync(path.join(checkout, ".omp"))).toBe(false);

    fs.mkdirSync(path.join(project, ".omp"), { recursive: true });
    await linkProjectOmpDir(project, checkout);
    await linkProjectOmpDir(project, checkout);
    expect(fs.lstatSync(path.join(checkout, ".omp")).isSymbolicLink()).toBe(true);
    expect(fs.readlinkSync(path.join(checkout, ".omp"))).toBe(path.join(project, ".omp"));
  });

  it("skips a project .omp that is a file rather than a directory", async () => {
    const { project, checkout } = pair();
    fs.writeFileSync(path.join(project, ".omp"), "not a directory\n");

    await linkProjectOmpDir(project, checkout);

    expect(fs.existsSync(path.join(checkout, ".omp"))).toBe(false);
  });
});

describe("isEmptyCleanWorktree (Slice 3.2)", () => {
  it("returns true for a clean 0-ahead worktree (including generated .omp symlink), false for dirty, ahead, or unreadable", async () => {
    const dir = await tmpRepo();
    fs.mkdirSync(path.join(dir, ".omp"), { recursive: true });
    const wtParent = fs.mkdtempSync(path.join(os.tmpdir(), "worktree-clean-"));
    cleanups.push(wtParent);
    const wtPath = path.join(wtParent, "wt-clean");
    await addWorktree(dir, wtPath, "feat/empty", "main");
    await linkProjectOmpDir(dir, wtPath);
    const wt = { path: wtPath, branch: "feat/empty", base: "main" };

    expect(await isEmptyCleanWorktree(dir, wt)).toBe(true);

    // Dirty file -> false
    fs.writeFileSync(path.join(wtPath, "dirty.txt"), "x\n");
    expect(await isEmptyCleanWorktree(dir, wt)).toBe(false);
    fs.rmSync(path.join(wtPath, "dirty.txt"));
    expect(await isEmptyCleanWorktree(dir, wt)).toBe(true);

    // 1 commit ahead -> false
    await commitFile(wtPath, "ahead.txt", "ahead\n", "ahead");
    expect(await isEmptyCleanWorktree(dir, wt)).toBe(false);

    // Unreadable path -> false (fail-safe)
    expect(await isEmptyCleanWorktree(dir, { path: path.join(dir, "missing"), branch: "feat/empty", base: "main" })).toBe(false);

    // Worktree checked out directly on main (branch === resolved base): never treated as empty/deletable (#1363).
    await git(dir, ["checkout", "-q", "-b", "topic"]);
    const mainWtPath = path.join(wtParent, "wt-main");
    await addWorktreeForBranch(dir, mainWtPath, "main");
    expect(await isEmptyCleanWorktree(dir, { path: mainWtPath, branch: "main", base: "main" })).toBe(false);
  });

  it("rejects clean worktree with detached unpushed HEAD and worktree on repo default branch (#1408)", async () => {
    const dir = await tmpRepo();
    const wtParent = fs.mkdtempSync(path.join(os.tmpdir(), "worktree-clean-guards-"));
    cleanups.push(wtParent);

    // Branch is 0 ahead of main, but worktree HEAD is detached on an unpushed commit.
    const detachedWt = path.join(wtParent, "wt-detached");
    await addWorktree(dir, detachedWt, "feat/detached", "main");
    await git(detachedWt, ["checkout", "-q", "--detach", "HEAD"]);
    await commitFile(detachedWt, "orphan.txt", "orphan\n", "orphan detached commit");
    expect(await isEmptyCleanWorktree(dir, { path: detachedWt, branch: "feat/detached", base: "main" })).toBe(false);

    // Worktree checked out on repo default branch `main`, with recorded base pointing at
    // another branch `topic` that contains `main`: must still refuse.
    await git(dir, ["checkout", "-q", "-b", "topic"]);
    await commitFile(dir, "topic.txt", "topic\n", "topic commit");
    const mainWt = path.join(wtParent, "wt-main-default");
    await addWorktreeForBranch(dir, mainWt, "main");
    expect(await isEmptyCleanWorktree(dir, { path: mainWt, branch: "main", base: "topic" })).toBe(false);
  });
});

describe("planMergedWorktreeReclaim (issue #1408)", () => {
  const mergedPr = (headRefOid?: string) => ({
    number: 42,
    url: "https://github.com/acme/repo/pull/42",
    state: "merged" as const,
    checks: "passing" as const,
    ...(headRefOid !== undefined ? { headRefOid } : {}),
  });

  it("approves Tier 1 (deleteBranch: true) for clean squash-merged branch matching headRefOid, and rejects dirty/ahead/detached/default", async () => {
    const dir = await tmpRepo();
    const wtParent = fs.mkdtempSync(path.join(os.tmpdir(), "worktree-plan-"));
    cleanups.push(wtParent);
    const wtPath = path.join(wtParent, "wt-squash");
    await addWorktree(dir, wtPath, "feat/squash", "main");
    await commitFile(wtPath, "feature.txt", "v1\n", "feature work");
    const mergedSha = (await git(wtPath, ["rev-parse", "HEAD"])).trim();
    const wt = { path: wtPath, branch: "feat/squash", base: "main" };

    // Tier 1: local main is unpulled, headRefOid matches HEAD and branch.
    expect(await planMergedWorktreeReclaim(dir, wt, [mergedPr(mergedSha)])).toEqual({
      reclaim: true,
      deleteBranch: true,
      mergedCommits: [mergedSha],
    });

    // Dirty file -> refuse.
    fs.writeFileSync(path.join(wtPath, "dirty.txt"), "wip\n");
    expect(await planMergedWorktreeReclaim(dir, wt, [mergedPr(mergedSha)])).toEqual({ reclaim: false });
    fs.rmSync(path.join(wtPath, "dirty.txt"));

    // Detached unpushed HEAD -> refuse.
    await git(wtPath, ["checkout", "-q", "--detach", mergedSha]);
    await commitFile(wtPath, "detached.txt", "detached\n", "detached commit");
    expect(await planMergedWorktreeReclaim(dir, wt, [mergedPr(mergedSha)])).toEqual({ reclaim: false });
    await git(wtPath, ["checkout", "-q", "feat/squash"]);

    // Extra local commit beyond headRefOid -> refuse (and never fall through to Tier 2).
    await git(dir, ["remote", "add", "origin", "https://github.com/acme/repo.git"]);
    await commitFile(wtPath, "extra.txt", "extra\n", "extra local commit");
    const extraSha = (await git(wtPath, ["rev-parse", "HEAD"])).trim();
    await git(dir, ["update-ref", "refs/remotes/origin/feat/squash", extraSha]);
    expect(await planMergedWorktreeReclaim(dir, wt, [mergedPr(mergedSha)])).toEqual({ reclaim: false });

    // Worktree directly on default branch main -> refuse.
    await git(dir, ["checkout", "-q", "-b", "other"]);
    const mainWt = path.join(wtParent, "wt-main");
    await addWorktreeForBranch(dir, mainWt, "main");
    const mainSha = (await git(mainWt, ["rev-parse", "HEAD"])).trim();
    expect(
      await planMergedWorktreeReclaim(dir, { path: mainWt, branch: "main", base: "other" }, [mergedPr(mainSha)]),
    ).toEqual({ reclaim: false });
  });

  it("uses Tier 2 (deleteBranch: false) when headRefOid is remote-only, and enforces HEAD, remote URL, and configured remote guards", async () => {
    const dir = await tmpRepo();
    await git(dir, ["remote", "add", "origin", "https://github.com/acme/repo.git"]);
    const wtParent = fs.mkdtempSync(path.join(os.tmpdir(), "worktree-plan-t2-"));
    cleanups.push(wtParent);
    const wtPath = path.join(wtParent, "wt-t2");
    await addWorktree(dir, wtPath, "feat/web-commit", "main");
    await commitFile(wtPath, "f.txt", "v1\n", "local commit");
    const pushedSha = (await git(wtPath, ["rev-parse", "HEAD"])).trim();
    await git(dir, ["update-ref", "refs/remotes/origin/feat/web-commit", pushedSha]);
    const wt = { path: wtPath, branch: "feat/web-commit", base: "main" };
    // Remote-only SHA (e.g. GitHub UI "Update branch" commit not fetched locally).
    const remoteOnlySha = "deadbeef".repeat(5);

    expect(await planMergedWorktreeReclaim(dir, wt, [mergedPr(remoteOnlySha)])).toEqual({
      reclaim: true,
      deleteBranch: false,
      mergedCommits: [],
    });

    // Detached HEAD outside local branch -> refuse (never orphan detached HEAD).
    await git(wtPath, ["checkout", "-q", "--detach", pushedSha]);
    await commitFile(wtPath, "side.txt", "side\n", "detached side commit");
    const sideSha = (await git(wtPath, ["rev-parse", "HEAD"])).trim();
    // Even if remoteRef somehow pointed at sideSha, HEAD is not in refs/heads/feat/web-commit.
    await git(dir, ["update-ref", "refs/remotes/origin/feat/web-commit", sideSha]);
    expect(await planMergedWorktreeReclaim(dir, wt, [mergedPr(remoteOnlySha)])).toEqual({ reclaim: false });
    await git(wtPath, ["checkout", "-q", "feat/web-commit"]);
    await git(dir, ["update-ref", "refs/remotes/origin/feat/web-commit", pushedSha]);

    // Mismatched fetch vs push URL -> refuse.
    await git(dir, ["remote", "set-url", "--push", "origin", "https://github.com/fork/repo.git"]);
    expect(await planMergedWorktreeReclaim(dir, wt, [mergedPr(remoteOnlySha)])).toEqual({ reclaim: false });
    await git(dir, ["remote", "set-url", "--push", "origin", "https://github.com/acme/repo.git"]);

    // Missing configured branch remote -> refuse (never fall back to origin).
    await git(dir, ["config", "branch.feat/web-commit.remote", "deleted-remote"]);
    expect(await planMergedWorktreeReclaim(dir, wt, [mergedPr(remoteOnlySha)])).toEqual({ reclaim: false });
  });
});

describe("currentWorktreeBranch", () => {
  it("reads the checked-out branch and answers null on failure", async () => {
    const dir = await tmpRepo();
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "worktree-current-"));
    cleanups.push(scratch);
    const wtPath = path.join(scratch, "wt-current");
    await addWorktree(dir, wtPath, "feat/current", "main");
    expect(await currentWorktreeBranch(wtPath)).toBe("feat/current");

    // Detached HEAD: no branch name.
    await git(wtPath, ["checkout", "-q", "--detach", "HEAD"]);
    expect(await currentWorktreeBranch(wtPath)).toBeNull();

    // Missing checkout / non-repo: null, never throws.
    expect(await currentWorktreeBranch(path.join(dir, "nope"))).toBeNull();
    // The project repo itself answers its own checked-out branch.
    expect(await currentWorktreeBranch(dir)).toBe("main");
  });
});

describe("reconcileGhostWorktrees", () => {
  /** A managed root plus a record whose checkout lives in its canonical slot. */
  async function ghostFixture(): Promise<{
    root: string;
    project: string;
    checkout: string;
    clearCalls: string[];
  }> {
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "worktree-reconcile-"));
    cleanups.push(scratch);
    const root = path.join(scratch, "worktrees");
    const project = await tmpRepo();
    const checkout = path.join(root, `${path.basename(project)}--deadbeef`, "feat/ghost");
    fs.mkdirSync(path.dirname(checkout), { recursive: true });
    return { root, project, checkout, clearCalls: [] };
  }

  const recordAt = (project: string, checkout: string): OwnedSessionRecord =>
    ghostRecord("ghost-tab", project, { path: checkout, branch: "feat/ghost", base: "main" });

  it("clears a record whose canonical checkout is verifiably gone", async () => {
    const f = await ghostFixture();
    const rec = recordAt(f.project, f.checkout);
    // Slot parent readable, checkout ENOENT, project exists.
    const cleared = await reconcileGhostWorktrees(() => [rec], {
      worktreesRoot: f.root,
      clear: async (tabId) => {
        f.clearCalls.push(tabId);
      },
    });
    expect(cleared).toBe(1);
    expect(f.clearCalls).toEqual(["ghost-tab"]);
  });

  it("keeps the record when the checkout is present", async () => {
    const f = await ghostFixture();
    fs.mkdirSync(f.checkout, { recursive: true });
    const rec = recordAt(f.project, f.checkout);
    expect(
      await reconcileGhostWorktrees(() => [rec], { worktreesRoot: f.root, clear: async () => { f.clearCalls.push("x"); } }),
    ).toBe(0);
    expect(f.clearCalls).toEqual([]);
  });

  // chmod 0o000 cannot deny directory access on Windows (mode bits are not
  // enforced there), so the unreadability these tests simulate is POSIX-only;
  // the Windows lane has no equivalent failure to prove (issue #1446).
  it.skipIf(process.platform === "win32")(
    "keeps the record on a stat error that is not ENOENT (EACCES-shaped)",
    async () => {
    const f = await ghostFixture();
    const rec = recordAt(f.project, f.checkout);
    // Simulate a non-ENOENT stat failure by unreadable parents: replace the
    // stat surface — an unreadable slot parent answers the same keep verdict.
    fs.chmodSync(path.dirname(f.checkout), 0o000);
    try {
      expect(
        await reconcileGhostWorktrees(() => [rec], { worktreesRoot: f.root, clear: async () => { f.clearCalls.push("x"); } }),
      ).toBe(0);
    } finally {
      fs.chmodSync(path.dirname(f.checkout), 0o755);
    }
    expect(f.clearCalls).toEqual([]);
  },
  );

  it.skipIf(process.platform === "win32")(
    "keeps the record when the managed root is unreadable (unmounted volume)",
    async () => {
    const f = await ghostFixture();
    fs.chmodSync(f.root, 0o000);
    try {
      expect(
        await reconcileGhostWorktrees(() => [recordAt(f.project, f.checkout)], {
          worktreesRoot: f.root,
          clear: async () => { f.clearCalls.push("x"); },
          warn: () => {},
        }),
      ).toBe(0);
    } finally {
      fs.chmodSync(f.root, 0o755);
    }
    expect(f.clearCalls).toEqual([]);
  },
  );

  it("keeps external (non-canonical) paths untouched", async () => {
    const f = await ghostFixture();
    const outside = path.join(path.dirname(f.root), "outside-checkout");
    const rec = recordAt(f.project, outside);
    expect(
      await reconcileGhostWorktrees(() => [rec], { worktreesRoot: f.root, clear: async () => { f.clearCalls.push("x"); } }),
    ).toBe(0);
    expect(f.clearCalls).toEqual([]);
  });

  it("keeps the record when projectCwd is gone", async () => {
    const f = await ghostFixture();
    const missingProject = path.join(path.dirname(f.project), "gone-project");
    const rec = recordAt(missingProject, f.checkout);
    expect(
      await reconcileGhostWorktrees(() => [rec], { worktreesRoot: f.root, clear: async () => { f.clearCalls.push("x"); } }),
    ).toBe(0);
    expect(f.clearCalls).toEqual([]);
  });

  it("does not clear a pointer replaced mid-flight to a different checkout", async () => {
    const f = await ghostFixture();
    const newerCheckout = path.join(f.root, "newer-slot", "feat/newer");
    fs.mkdirSync(path.dirname(newerCheckout), { recursive: true });
    fs.mkdirSync(newerCheckout, { recursive: true });
    const rec = recordAt(f.project, f.checkout);
    // A genuinely refreshed registry (an accessor, not a static array): the
    // first read (the pass's iteration) still names the ghost checkout, and a
    // later read — the guard, as a concurrent mutation would interleave after
    // the awaited stat calls — answers the live different checkout. Never
    // cleared.
    let reads = 0;
    const live: OwnedSessionRecord = {
      ...rec,
      worktree: { path: newerCheckout, branch: "feat/newer", base: "main" },
    };
    const accessor = (): readonly OwnedSessionRecord[] => {
      reads += 1;
      return reads > 1 ? [live] : [rec];
    };
    expect(
      await reconcileGhostWorktrees(accessor, {
        worktreesRoot: f.root,
        clear: async () => { f.clearCalls.push("x"); },
      }),
    ).toBe(0);
    expect(f.clearCalls).toEqual([]);
  });
});
