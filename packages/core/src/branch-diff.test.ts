import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { readBranchDiff, readBranchDiffStat, readBranchFileLines } from "./branch-diff";

const execFileP = promisify(execFile);

const cleanups: string[] = [];
afterEach(() => {
  for (const dir of cleanups.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** A throwaway git repo with one committed seed file and a HEAD to diff against. */
async function tmpRepo(): Promise<string> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "branch-diff-test-"));
  cleanups.push(dir);
  const git = (args: string[]) => execFileP("git", args, { cwd: dir });
  await git(["init", "-q", "-b", "main"]);
  await git(["config", "user.email", "test@example.com"]);
  await git(["config", "user.name", "test"]);
  fs.writeFileSync(path.join(dir, ".seed"), "seed\n");
  await git(["add", "."]);
  await git(["commit", "-q", "-m", "init"]);
  return dir;
}
/**
 * Points a remote-tracking ref at main's commit and aims the origin/HEAD
 * symref at it, so `readDefaultBranch` resolves the default the way a
 * cloned repo's would — no network remote needed.
 */
async function seedOriginMain(dir: string): Promise<void> {
  const git = (args: string[]) => execFileP("git", args, { cwd: dir });
  await git(["update-ref", "refs/remotes/origin/main", "refs/heads/main"]);
  await git(["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"]);
}

/** Seeds origin/main + origin/HEAD and makes origin/main the upstream of local main. */
async function trackOriginMain(dir: string): Promise<void> {
  const git = (args: string[]) => execFileP("git", args, { cwd: dir });
  // A remote that is never contacted, so `branch -u` accepts origin/main.
  await git(["remote", "add", "origin", "https://example.invalid/repo.git"]);
  await seedOriginMain(dir);
  await git(["branch", "-q", "-u", "origin/main", "main"]);
}

describe("readBranchDiff", () => {
  it("confines strict untracked reads to regular files under the project", async () => {
    const repo = await tmpRepo();
    const root = path.join(repo, "sub");
    fs.mkdirSync(root);
    fs.writeFileSync(path.join(repo, "sibling"), "outside");
    fs.writeFileSync(path.join(root, "note"), "inside");
    if (process.platform !== "win32") fs.symlinkSync("../sibling", path.join(root, "escape"));
    const diff = await readBranchDiff(root, null, { strictRoot: true });
    expect(diff.untracked).toEqual([{ path: "sub/note", text: "inside", binary: false }]);
  });

  it("reads the branch, tracked changes vs HEAD, and untracked files", async () => {
    const dir = await tmpRepo();
    fs.writeFileSync(path.join(dir, "app.ts"), "export const a = 1;\n");
    await execFileP("git", ["add", ".", "-A"], { cwd: dir });
    await execFileP("git", ["commit", "-q", "-m", "add app"], { cwd: dir });

    fs.writeFileSync(path.join(dir, "app.ts"), "export const a = 2;\n");
    fs.writeFileSync(path.join(dir, "notes.md"), "# new\n");

    const diff = await readBranchDiff(dir);
    expect(diff.repoRoot).toBe(fs.realpathSync.native(dir));
    expect(diff.branch).toBe("main");
    expect(diff.diff).toContain("diff --git a/app.ts b/app.ts");
    expect(diff.diff).toContain("-export const a = 1;");
    expect(diff.diff).toContain("+export const a = 2;");
    expect(diff.untracked).toEqual([{ path: "notes.md", text: "# new\n", binary: false }]);
    expect(diff.mergeBase).toBeNull();
    // On the default branch itself there is no branch-local work: the plain
    // HEAD reading stands (issue #711).
    expect(diff.baseRef).toBeNull();
  });

  it("reports non-repo projects as null fields, not an error", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "branch-diff-test-"));
    cleanups.push(dir);
    expect(await readBranchDiff(dir)).toEqual({
      branch: null,
      repoRoot: null,
      diff: "",
      untracked: [],
      mergeBase: null,
      baseRef: null,
    });
  });

  it("survives an unborn HEAD with a fallback diff", async () => {
    // `git diff HEAD` rejects before the first commit; the staged/unstaged
    // halves must still surface a change.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "branch-diff-test-"));
    cleanups.push(dir);
    await execFileP("git", ["init", "-q", "-b", "main"], { cwd: dir });
    await execFileP("git", ["config", "user.email", "test@example.com"], { cwd: dir });
    await execFileP("git", ["config", "user.name", "test"], { cwd: dir });
    fs.writeFileSync(path.join(dir, "draft.ts"), "export const d = 1;\n");
    await execFileP("git", ["add", "."], { cwd: dir });

    const diff = await readBranchDiff(dir);
    expect(diff.branch).toBe("main");
    expect(diff.diff).toContain("+export const d = 1;");
  });

  it("marks untracked binary files as binary", async () => {
    const dir = await tmpRepo();
    fs.writeFileSync(path.join(dir, "blob.bin"), Buffer.from([0, 1, 2, 3]));
    const diff = await readBranchDiff(dir);
    expect(diff.untracked).toEqual([{ path: "blob.bin", text: "", binary: true }]);
  });

  it("skips oversized untracked files", async () => {
    const dir = await tmpRepo();
    fs.writeFileSync(path.join(dir, "big.txt"), "x".repeat(400_000));
    const diff = await readBranchDiff(dir);
    expect(diff.untracked).toEqual([]);
  });

  it("diffs from the merge-base when a worktree base is given", async () => {
    const dir = await tmpRepo();
    const git = (args: string[]) => execFileP("git", args, { cwd: dir });
    await git(["checkout", "-q", "-b", "omp-ui/session"]);
    fs.writeFileSync(path.join(dir, "feature.ts"), "export const f = 1;\n");
    await git(["add", "feature.ts"]);
    await git(["commit", "-q", "-m", "feature"]);

    const diff = await readBranchDiff(dir, "main");
    const expectedBase = (await git(["merge-base", "main", "HEAD"])).stdout.trim();
    expect(diff.mergeBase).toBe(expectedBase);
    expect(diff.baseRef).toBe("main");
    expect(diff.diff).toContain("diff --git a/feature.ts b/feature.ts");
    expect(diff.diff).toContain("+export const f = 1;");
  });

  it("keeps the diff scoped to the session branch after the base advances", async () => {
    const dir = await tmpRepo();
    const git = (args: string[]) => execFileP("git", args, { cwd: dir });
    await git(["checkout", "-q", "-b", "omp-ui/session"]);
    fs.writeFileSync(path.join(dir, "feature.ts"), "export const f = 1;\n");
    await git(["add", "feature.ts"]);
    await git(["commit", "-q", "-m", "feature"]);

    // main moves on after the cut — its new file must not enter the diff.
    await git(["checkout", "-q", "main"]);
    fs.writeFileSync(path.join(dir, "mainline.ts"), "export const m = 1;\n");
    await git(["add", "mainline.ts"]);
    await git(["commit", "-q", "-m", "mainline"]);
    await git(["checkout", "-q", "omp-ui/session"]);

    const diff = await readBranchDiff(dir, "main");
    expect(diff.mergeBase).toBe((await git(["merge-base", "main", "HEAD"])).stdout.trim());
    expect(diff.baseRef).toBe("main");
    expect(diff.diff).toContain("+export const f = 1;");
    expect(diff.diff).not.toContain("mainline.ts");
  });

  it("folds uncommitted edits into the single merge-base diff", async () => {
    const dir = await tmpRepo();
    const git = (args: string[]) => execFileP("git", args, { cwd: dir });
    await git(["checkout", "-q", "-b", "omp-ui/session"]);
    fs.writeFileSync(path.join(dir, "feature.ts"), "export const f = 1;\n");
    await git(["add", "feature.ts"]);
    await git(["commit", "-q", "-m", "feature"]);
    fs.writeFileSync(path.join(dir, "feature.ts"), "export const f = 2;\n");

    const diff = await readBranchDiff(dir, "main");
    // One diff covers the commit plus the working-tree edit — a single
    // file entry, showing the working-tree content.
    expect(diff.baseRef).toBe("main");
    expect(diff.diff.match(/^diff --git a\/feature\.ts b\/feature\.ts$/gm)).toHaveLength(1);
    expect(diff.diff).toContain("+export const f = 2;");
    expect(diff.diff).not.toContain("+export const f = 1;");
  });

  it("falls back to the HEAD diff with a null mergeBase for a nonexistent base", async () => {
    const dir = await tmpRepo();
    fs.writeFileSync(path.join(dir, ".seed"), "changed\n");

    const diff = await readBranchDiff(dir, "no-such-ref");
    expect(diff.mergeBase).toBeNull();
    expect(diff.baseRef).toBeNull();
    expect(diff.diff).toContain("+changed");
  });

  it("auto-bases a plain-checkout branch on the default branch's merge-base", async () => {
    // Issue #711: the first commit must not erase the session's work.
    const dir = await tmpRepo();
    const git = (args: string[]) => execFileP("git", args, { cwd: dir });
    await git(["checkout", "-q", "-b", "feat/x"]);
    fs.writeFileSync(path.join(dir, "feature.ts"), "export const f = 1;\n");
    await git(["add", "feature.ts"]);
    await git(["commit", "-q", "-m", "feature"]);

    // main advances after the cut — its commit is not this branch's work.
    await git(["checkout", "-q", "main"]);
    fs.writeFileSync(path.join(dir, "mainline.ts"), "export const m = 1;\n");
    await git(["add", "mainline.ts"]);
    await git(["commit", "-q", "-m", "mainline"]);
    await git(["checkout", "-q", "feat/x"]);

    fs.writeFileSync(path.join(dir, "feature.ts"), "export const f = 2;\n");

    const diff = await readBranchDiff(dir);
    expect(diff.mergeBase).toBe((await git(["merge-base", "main", "HEAD"])).stdout.trim());
    expect(diff.baseRef).toBe("main");
    expect(diff.diff).toContain("+export const f = 2;");
    expect(diff.diff).not.toContain("mainline.ts");
  });

  it("retries the origin/<default> ref when the local default branch is gone", async () => {
    const dir = await tmpRepo();
    const git = (args: string[]) => execFileP("git", args, { cwd: dir });
    await seedOriginMain(dir);
    await git(["checkout", "-q", "-b", "feat/x"]);
    fs.writeFileSync(path.join(dir, "feature.ts"), "export const f = 1;\n");
    await git(["add", "feature.ts"]);
    await git(["commit", "-q", "-m", "feature"]);
    await git(["branch", "-q", "-D", "main"]);

    const diff = await readBranchDiff(dir);
    expect(diff.mergeBase).toBe((await git(["merge-base", "origin/main", "HEAD"])).stdout.trim());
    expect(diff.baseRef).toBe("origin/main");
    expect(diff.diff).toContain("+export const f = 1;");
  });

  it("diffs vs HEAD on a detached HEAD with no recorded base", async () => {
    const dir = await tmpRepo();
    const git = (args: string[]) => execFileP("git", args, { cwd: dir });
    const sha = (await git(["rev-parse", "HEAD"])).stdout.trim();
    await git(["checkout", "-q", "--detach", sha]);
    fs.writeFileSync(path.join(dir, ".seed"), "detached\n");

    const diff = await readBranchDiff(dir);
    expect(diff.branch).toBeNull();
    expect(diff.mergeBase).toBeNull();
    expect(diff.baseRef).toBeNull();
    expect(diff.diff).toContain("+detached");
  });

  it("diffs vs HEAD when no default branch resolves", async () => {
    const dir = await tmpRepo();
    const git = (args: string[]) => execFileP("git", args, { cwd: dir });
    await git(["branch", "-m", "feature"]);
    fs.writeFileSync(path.join(dir, ".seed"), "changed\n");

    const diff = await readBranchDiff(dir);
    expect(diff.branch).toBe("feature");
    expect(diff.mergeBase).toBeNull();
    expect(diff.baseRef).toBeNull();
    expect(diff.diff).toContain("+changed");
  });

  it("keeps unpushed default-branch commits visible against the upstream", async () => {
    // Issue #711: a commit on the default branch must not erase the work.
    const dir = await tmpRepo();
    const git = (args: string[]) => execFileP("git", args, { cwd: dir });
    await trackOriginMain(dir);
    fs.writeFileSync(path.join(dir, "feature.ts"), "export const f = 1;\n");
    await git(["add", "feature.ts"]);
    await git(["commit", "-q", "-m", "feature"]);
    fs.writeFileSync(path.join(dir, "feature.ts"), "export const f = 2;\n");

    const diff = await readBranchDiff(dir);
    expect(diff.branch).toBe("main");
    expect(diff.baseRef).toBe("origin/main");
    expect(diff.mergeBase).toBe((await git(["rev-parse", "origin/main"])).stdout.trim());
    expect(diff.diff.match(/^diff --git a\/feature\.ts /gm)).toHaveLength(1);
    expect(diff.diff).toContain("+export const f = 2;");
  });

  it("prefers the default branch over a feature branch's own upstream", async () => {
    const dir = await tmpRepo();
    const git = (args: string[]) => execFileP("git", args, { cwd: dir });
    await git(["remote", "add", "origin", "https://example.invalid/repo.git"]);
    await git(["checkout", "-q", "-b", "feat/x"]);
    fs.writeFileSync(path.join(dir, "feature.ts"), "export const f = 1;\n");
    await git(["add", "feature.ts"]);
    await git(["commit", "-q", "-m", "feature"]);
    // Fully pushed: the upstream sits at HEAD.
    await git(["update-ref", "refs/remotes/origin/feat/x", "HEAD"]);
    await git(["branch", "-q", "-u", "origin/feat/x"]);

    const diff = await readBranchDiff(dir);
    expect(diff.baseRef).toBe("main");
    expect(diff.diff).toContain("+export const f = 1;");
  });

  it("diffs vs HEAD on the default branch when its upstream is gone", async () => {
    const dir = await tmpRepo();
    const git = (args: string[]) => execFileP("git", args, { cwd: dir });
    await trackOriginMain(dir);
    await git(["update-ref", "-d", "refs/remotes/origin/main"]);
    fs.writeFileSync(path.join(dir, ".seed"), "changed\n");

    const diff = await readBranchDiff(dir);
    expect(diff.mergeBase).toBeNull();
    expect(diff.baseRef).toBeNull();
    expect(diff.diff).toContain("+changed");
  });
});

/** Added and removed lines counted from the patch and untracked text, as the Diff pane does. */
async function countedFromDiff(dir: string, base: string | null = null) {
  const { diff, untracked } = await readBranchDiff(dir, base);
  let added = 0;
  let removed = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++ ")) added++;
    else if (line.startsWith("-") && !line.startsWith("--- ")) removed++;
  }
  for (const file of untracked) {
    if (!file.binary && file.text !== "") added += file.text.replace(/\n$/, "").split("\n").length;
  }
  return { added, removed };
}

describe("readBranchDiffStat", () => {
  it("totals exactly what readBranchDiff shows and counts uncommitted paths apart", async () => {
    const dir = await tmpRepo();
    const git = (args: string[]) => execFileP("git", args, { cwd: dir });
    const write = (name: string, body: string | Buffer) => fs.writeFileSync(path.join(dir, name), body);
    write("staged.txt", "a\nb\nc\n");
    write("unstaged.txt", "a\nb\nc\n");
    write("old name.txt", "one\ntwo\nthree\nfour\nfive\nsix\n");
    write("blob.bin", Buffer.from([0, 1, 2]));
    await git(["add", "-A"]);
    await git(["commit", "-q", "-m", "base files"]);
    await git(["checkout", "-q", "-b", "feature"]);

    write("committed.txt", "x\ny\n");
    await git(["add", "-A"]);
    await git(["commit", "-q", "-m", "committed"]);
    write("staged.txt", "a\nB\nc\n");
    await git(["add", "staged.txt"]);
    await git(["mv", "old name.txt", "new name.txt"]);
    write("unstaged.txt", "a\nc\n");
    write("blob.bin", Buffer.from([0, 9, 9, 9]));
    write("untracked.txt", "p\nq");
    write("untracked.bin", Buffer.from([0, 1]));
    write("empty.txt", "");

    const stat = await readBranchDiffStat(dir, "main");
    const { uncommittedFiles, repoRoot, ...totals } = stat;
    expect(totals).toEqual(await countedFromDiff(dir, "main"));
    expect(totals).toEqual({ added: 5, removed: 2 });
    expect(repoRoot).toBe(fs.realpathSync.native(dir));
    // staged, rename (one path, not two), unstaged, blob, three untracked.
    expect(uncommittedFiles).toBe(7);

    await git(["add", "-A"]);
    await git(["commit", "-q", "-m", "everything"]);
    const after = await readBranchDiffStat(dir, "main");
    expect(after).toEqual({ ...totals, repoRoot, uncommittedFiles: 0 });
  });

  it("answers zeros outside a repository", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "branch-diff-test-"));
    cleanups.push(dir);
    expect(await readBranchDiffStat(dir)).toEqual({
      repoRoot: null,
      added: 0,
      removed: 0,
      uncommittedFiles: 0,
    });
  });

  it("counts staged and untracked files before the first commit", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "branch-diff-test-"));
    cleanups.push(dir);
    await execFileP("git", ["init", "-q", "-b", "main"], { cwd: dir });
    fs.writeFileSync(path.join(dir, "staged.txt"), "a\nb\n");
    await execFileP("git", ["add", "."], { cwd: dir });
    fs.writeFileSync(path.join(dir, "loose.txt"), "c\n");
    expect(await readBranchDiffStat(dir)).toMatchObject({ added: 3, removed: 0, uncommittedFiles: 2 });
  });
});

describe("readBranchFileLines", () => {
  it("reads an inclusive 1-based line slice from a file inside the project", async () => {
    const dir = await tmpRepo();
    fs.writeFileSync(path.join(dir, "sample.ts"), "one\ntwo\nthree\nfour\nfive\n");

    const slice = await readBranchFileLines(dir, "sample.ts", 2, 4);
    expect(slice).toEqual({
      startLine: 2,
      lines: ["two", "three", "four"],
      totalLines: 5,
    });
  });

  it("resolves files relative to an enclosing git repository root from a subdirectory", async () => {
    const dir = await tmpRepo();
    const sub = path.join(dir, "packages", "desktop");
    fs.mkdirSync(sub, { recursive: true });
    fs.writeFileSync(path.join(dir, "README.md"), "line 1\nline 2\nline 3\n");

    const slice = await readBranchFileLines(sub, "README.md", 2, 3);
    expect(slice).toEqual({
      startLine: 2,
      lines: ["line 2", "line 3"],
      totalLines: 3,
    });
  });

  it("refuses path traversal and symlink escapes outside the project root", async () => {
    const dir = await tmpRepo();
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "omp-outside-"));
    const secret = path.join(outside, "secret.txt");
    fs.writeFileSync(secret, "top-secret\n");
    fs.symlinkSync(secret, path.join(dir, "escape.txt"));

    try {
      expect(await readBranchFileLines(dir, "../secret.txt", 1, 5)).toBeNull();
      expect(await readBranchFileLines(dir, secret, 1, 5)).toBeNull();
      expect(await readBranchFileLines(dir, "escape.txt", 1, 5)).toBeNull();
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it("returns null for binary or missing files", async () => {
    const dir = await tmpRepo();
    fs.writeFileSync(path.join(dir, "bin.dat"), Buffer.from([0x61, 0x00, 0x62]));

    expect(await readBranchFileLines(dir, "bin.dat", 1, 5)).toBeNull();
    expect(await readBranchFileLines(dir, "missing.ts", 1, 5)).toBeNull();
  });
});
