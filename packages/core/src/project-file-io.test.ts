import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  checkProjectFiles,
  MAX_CHECK_PROJECT_FILES,
  MAX_EDITOR_FILE_BYTES,
  readProjectFile,
  writeProjectFile,
} from "./project-file-io";

const tempDirs: string[] = [];

function makeTempDir(prefix = "omp-project-file-io-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("readProjectFile", () => {
  it("reads a UTF-8 file by relative and absolute path", async () => {
    const dir = makeTempDir();
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    const file = path.join(dir, "src", "hello.ts");
    fs.writeFileSync(file, "export const x = 1;\n", "utf8");

    const rel = await readProjectFile(dir, "src/hello.ts");
    expect(rel.ok).toBe(true);
    if (rel.ok) {
      expect(rel.path).toBe("src/hello.ts");
      expect(rel.content).toBe("export const x = 1;\n");
      expect(rel.size).toBe(20);
      expect(rel.mtimeMs).toBeGreaterThan(0);
    }

    const abs = await readProjectFile(dir, file);
    expect(abs.ok).toBe(true);
    if (abs.ok) {
      expect(abs.path).toBe("src/hello.ts");
      expect(abs.content).toBe("export const x = 1;\n");
    }
  });

  it("refuses path traversal and symlink escapes", async () => {
    const dir = makeTempDir();
    const outside = makeTempDir();
    const secret = path.join(outside, "secret.txt");
    fs.writeFileSync(secret, "top-secret", "utf8");

    const traversal = await readProjectFile(dir, path.relative(dir, secret));
    expect(traversal).toEqual({ ok: false, reason: "outside" });

    const escapeLink = path.join(dir, "escape.txt");
    fs.symlinkSync(secret, escapeLink);
    const viaSymlink = await readProjectFile(dir, "escape.txt");
    expect(viaSymlink).toEqual({ ok: false, reason: "outside" });
  });

  it("reports not-found, not-file, binary, and too-large cleanly", async () => {
    const dir = makeTempDir();
    fs.mkdirSync(path.join(dir, "subdir"));
    fs.writeFileSync(path.join(dir, "bin.dat"), Buffer.from([0x89, 0x50, 0x00, 0x47]));
    fs.writeFileSync(path.join(dir, "huge.txt"), "a".repeat(MAX_EDITOR_FILE_BYTES + 1));

    expect(await readProjectFile(dir, "missing.ts")).toEqual({ ok: false, reason: "not-found" });
    expect(await readProjectFile(dir, "subdir")).toEqual({ ok: false, reason: "not-file" });
    expect(await readProjectFile(dir, "bin.dat")).toMatchObject({ ok: false, reason: "binary" });
    expect(await readProjectFile(dir, "huge.txt")).toMatchObject({
      ok: false,
      reason: "too-large",
      maxBytes: MAX_EDITOR_FILE_BYTES,
    });
  });

  it("refuses explicit tilde paths when allowOutside is false without expanding $HOME", async () => {
    const dir = makeTempDir();
    const homeDir = makeTempDir("omp-home-");
    const homeFile = path.join(homeDir, "notes.txt");
    fs.writeFileSync(homeFile, "home note\n", "utf8");

    const prevHome = process.env.HOME;
    const prevUserProfile = process.env.USERPROFILE;
    process.env.HOME = homeDir;
    process.env.USERPROFILE = homeDir;
    try {
      expect(await readProjectFile(dir, "~/notes.txt")).toEqual({ ok: false, reason: "outside" });
      expect(await readProjectFile(dir, "~")).toEqual({ ok: false, reason: "outside" });
      expect(await readProjectFile(dir, "~\\notes.txt")).toEqual({ ok: false, reason: "outside" });
    } finally {
      if (prevHome === undefined) delete process.env.HOME;
      else process.env.HOME = prevHome;
      if (prevUserProfile === undefined) delete process.env.USERPROFILE;
      else process.env.USERPROFILE = prevUserProfile;
    }
  });

  it("reads outside absolute paths, ~/ paths, and escaping symlinks when allowOutside is true", async () => {
    const dir = makeTempDir();
    const outside = makeTempDir();
    const homeDir = makeTempDir("omp-home-");
    const inProj = path.join(dir, "local.ts");
    const extFile = path.join(outside, "ext.toml");
    const homeFile = path.join(homeDir, "cfg.toml");
    const linkPath = path.join(dir, "ext-link.toml");
    fs.writeFileSync(inProj, "export const a = 1;\n", "utf8");
    fs.writeFileSync(extFile, "key = 'val'\n", "utf8");
    fs.writeFileSync(homeFile, "home = true\n", "utf8");
    fs.symlinkSync(extFile, linkPath);

    const localRes = await readProjectFile(dir, "local.ts", { allowOutside: true });
    expect(localRes.ok).toBe(true);
    if (localRes.ok) {
      expect(localRes.outsideProject).toBe(false);
      expect(localRes.path).toBe("local.ts");
    }

    const extRes = await readProjectFile(dir, extFile, { allowOutside: true });
    expect(extRes.ok).toBe(true);
    if (extRes.ok) {
      expect(extRes.outsideProject).toBe(true);
      expect(extRes.absPath).toBe(fs.realpathSync.native(extFile));
      expect(extRes.path).toBe(fs.realpathSync.native(extFile).split(path.sep).join("/"));
      expect(extRes.content).toBe("key = 'val'\n");
    }

    const symlinkRes = await readProjectFile(dir, "ext-link.toml", { allowOutside: true });
    expect(symlinkRes.ok).toBe(true);
    if (symlinkRes.ok) {
      expect(symlinkRes.outsideProject).toBe(true);
      expect(symlinkRes.absPath).toBe(fs.realpathSync.native(extFile));
    }

    const prevHome = process.env.HOME;
    const prevUserProfile = process.env.USERPROFILE;
    process.env.HOME = homeDir;
    process.env.USERPROFILE = homeDir;
    try {
      const tildeRes = await readProjectFile(dir, "~/cfg.toml", { allowOutside: true });
      expect(tildeRes.ok).toBe(true);
      if (tildeRes.ok) {
        expect(tildeRes.outsideProject).toBe(true);
        expect(tildeRes.absPath).toBe(fs.realpathSync.native(homeFile));
        expect(tildeRes.content).toBe("home = true\n");
      }
    } finally {
      if (prevHome === undefined) delete process.env.HOME;
      else process.env.HOME = prevHome;
      if (prevUserProfile === undefined) delete process.env.USERPROFILE;
      else process.env.USERPROFILE = prevUserProfile;
    }

    // Still refuses binary, directory, missing, and >2 MiB outside files.
    fs.writeFileSync(path.join(outside, "bin.dat"), Buffer.from([1, 0, 2]));
    fs.writeFileSync(path.join(outside, "huge.txt"), "x".repeat(MAX_EDITOR_FILE_BYTES + 1));
    expect(await readProjectFile(dir, path.join(outside, "missing.txt"), { allowOutside: true })).toEqual({
      ok: false,
      reason: "not-found",
    });
    expect(await readProjectFile(dir, outside, { allowOutside: true })).toEqual({
      ok: false,
      reason: "not-file",
    });
    expect(await readProjectFile(dir, path.join(outside, "bin.dat"), { allowOutside: true })).toMatchObject({
      ok: false,
      reason: "binary",
    });
    expect(await readProjectFile(dir, path.join(outside, "huge.txt"), { allowOutside: true })).toMatchObject({
      ok: false,
      reason: "too-large",
      maxBytes: MAX_EDITOR_FILE_BYTES,
    });
  });

  it("enforces bounded descriptor read cap when a file exceeds MAX_EDITOR_FILE_BYTES", async () => {
    const dir = makeTempDir();
    const exact = path.join(dir, "exact.txt");
    const over = path.join(dir, "over.txt");
    fs.writeFileSync(exact, "a".repeat(MAX_EDITOR_FILE_BYTES), "utf8");
    fs.writeFileSync(over, "a".repeat(MAX_EDITOR_FILE_BYTES + 1), "utf8");

    const exactRes = await readProjectFile(dir, "exact.txt");
    expect(exactRes.ok).toBe(true);
    if (exactRes.ok) {
      expect(exactRes.size).toBe(MAX_EDITOR_FILE_BYTES);
    }
    const overRes = await readProjectFile(dir, "over.txt");
    expect(overRes).toMatchObject({
      ok: false,
      reason: "too-large",
      maxBytes: MAX_EDITOR_FILE_BYTES,
    });
  });

  it("enforces bounded descriptor read cap for 0-size virtual/growing files on Linux (/proc)", async () => {
    if (process.platform !== "linux") return;
    const dir = makeTempDir();
    if (!fs.existsSync("/proc/self/cmdline")) return;
    const res = await readProjectFile(dir, "/proc/self/cmdline", { allowOutside: true });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.reason).toBe("binary");
      if (res.reason === "binary") expect(res.size).toBeGreaterThan(0);
    }
  });
});

describe("writeProjectFile", () => {
  it("writes content back and enforces optimistic mtime conflict detection", async () => {
    const dir = makeTempDir();
    const file = path.join(dir, "note.ts");
    fs.writeFileSync(file, "const v = 1;\n", "utf8");

    const initial = await readProjectFile(dir, "note.ts");
    expect(initial.ok).toBe(true);
    if (!initial.ok) return;

    const firstWrite = await writeProjectFile(dir, "note.ts", "const v = 2;\n", initial.mtimeMs);
    expect(firstWrite.ok).toBe(true);
    expect(fs.readFileSync(file, "utf8")).toBe("const v = 2;\n");

    // Simulate external modification with bumped mtime.
    const future = new Date(Date.now() + 10_000);
    fs.utimesSync(file, future, future);

    const conflict = await writeProjectFile(dir, "note.ts", "const v = 3;\n", initial.mtimeMs);
    expect(conflict.ok).toBe(false);
    if (!conflict.ok) expect(conflict.reason).toBe("conflict");
    expect(fs.readFileSync(file, "utf8")).toBe("const v = 2;\n");

    // Passing null bypasses conflict check (explicit force overwrite).
    const forced = await writeProjectFile(dir, "note.ts", "const v = 4;\n", null);
    expect(forced.ok).toBe(true);
    expect(fs.readFileSync(file, "utf8")).toBe("const v = 4;\n");
  });

  it("refuses writes outside root, through symlinks, into .git, and above size cap", async () => {
    const dir = makeTempDir();
    const outside = makeTempDir();
    const secret = path.join(outside, "secret.txt");
    fs.writeFileSync(secret, "original", "utf8");
    fs.symlinkSync(secret, path.join(dir, "link.txt"));
    fs.mkdirSync(path.join(dir, ".git"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".git", "config"), "[core]\n", "utf8");
    fs.writeFileSync(path.join(dir, "ok.txt"), "hi", "utf8");

    expect(await writeProjectFile(dir, secret, "pwned")).toEqual({ ok: false, reason: "outside" });
    expect(await writeProjectFile(dir, "link.txt", "pwned")).toEqual({ ok: false, reason: "outside" });
    expect(await writeProjectFile(dir, ".git/config", "pwned")).toEqual({ ok: false, reason: "outside" });
    expect(
      await writeProjectFile(dir, "ok.txt", "a".repeat(MAX_EDITOR_FILE_BYTES + 1)),
    ).toEqual({ ok: false, reason: "too-large", maxBytes: MAX_EDITOR_FILE_BYTES });
    expect(fs.readFileSync(secret, "utf8")).toBe("original");
  });

  it("requires matching unlockedOutsideAbsPath for outside writes and prevents symlink swaps", async () => {
    const dir = makeTempDir();
    const outside = makeTempDir();
    const extA = path.join(outside, "a.txt");
    const extB = path.join(outside, "b.txt");
    fs.writeFileSync(extA, "alpha\n", "utf8");
    fs.writeFileSync(extB, "beta\n", "utf8");
    const extAReal = fs.realpathSync.native(extA);
    const extBReal = fs.realpathSync.native(extB);

    // Omitted or null unlockedOutsideAbsPath keeps write strictly confined even when allowOutside is true.
    expect(await writeProjectFile(dir, extA, "edited\n", null, { allowOutside: true })).toEqual({
      ok: false,
      reason: "outside",
    });
    expect(
      await writeProjectFile(dir, extA, "edited\n", null, {
        allowOutside: true,
        unlockedOutsideAbsPath: null,
      }),
    ).toEqual({ ok: false, reason: "outside" });

    // Mismatched unlockedOutsideAbsPath is refused.
    expect(
      await writeProjectFile(dir, extA, "edited\n", null, {
        allowOutside: true,
        unlockedOutsideAbsPath: extBReal,
      }),
    ).toEqual({ ok: false, reason: "outside" });

    // Matching unlockedOutsideAbsPath succeeds and honors optimistic mtime conflict detection.
    const readA = await readProjectFile(dir, extA, { allowOutside: true });
    expect(readA.ok).toBe(true);
    if (!readA.ok) return;
    const okWrite = await writeProjectFile(dir, extA, "alpha-2\n", readA.mtimeMs, {
      allowOutside: true,
      unlockedOutsideAbsPath: extAReal,
    });
    expect(okWrite.ok).toBe(true);
    expect(fs.readFileSync(extA, "utf8")).toBe("alpha-2\n");

    const future = new Date(Date.now() + 10_000);
    fs.utimesSync(extA, future, future);
    const conflict = await writeProjectFile(dir, extA, "alpha-3\n", readA.mtimeMs, {
      allowOutside: true,
      unlockedOutsideAbsPath: extAReal,
    });
    expect(conflict).toMatchObject({ ok: false, reason: "conflict" });

    // Symlink inside project swapped to outside target between read and force-save:
    // caller read it as confined so unlockedOutsideAbsPath is null → refused.
    const localPath = path.join(dir, "swap.txt");
    fs.symlinkSync(extB, localPath);
    expect(
      await writeProjectFile(dir, "swap.txt", "pwned\n", null, {
        allowOutside: true,
        unlockedOutsideAbsPath: null,
      }),
    ).toEqual({ ok: false, reason: "outside" });
    expect(fs.readFileSync(extB, "utf8")).toBe("beta\n");

    // Even if symlink was opened outside as extA and then repointed to extB, mismatch refuses.
    fs.unlinkSync(localPath);
    fs.symlinkSync(extB, localPath);
    expect(
      await writeProjectFile(dir, "swap.txt", "pwned\n", null, {
        allowOutside: true,
        unlockedOutsideAbsPath: extAReal,
      }),
    ).toEqual({ ok: false, reason: "outside" });
    expect(fs.readFileSync(extB, "utf8")).toBe("beta\n");
  });

  it("enforces unconditional .git and forbiddenWriteRoots fences with owned-workspace carve-out", async () => {
    const userData = makeTempDir("omp-userdata-");
    const worktree = path.join(userData, "worktrees", "wt-1");
    const siblingWorktree = path.join(userData, "worktrees", "wt-2");
    const otherRepo = makeTempDir("omp-other-repo-");
    const xdgOmp = makeTempDir("omp-xdg-");
    fs.mkdirSync(path.join(worktree, ".git"), { recursive: true });
    fs.mkdirSync(siblingWorktree, { recursive: true });
    fs.mkdirSync(path.join(otherRepo, ".git"), { recursive: true });

    const wtFile = path.join(worktree, "src.ts");
    const wtGitCfg = path.join(worktree, ".git", "config");
    const registryJson = path.join(userData, "registry.json");
    const siblingFile = path.join(siblingWorktree, "other.ts");
    const otherGitCfg = path.join(otherRepo, ".git", "config");
    const xdgFile = path.join(xdgOmp, "marketplaces.json");
    const symlinkToXdg = path.join(otherRepo, "link-to-xdg.json");

    fs.writeFileSync(wtFile, "export const v = 1;\n", "utf8");
    fs.writeFileSync(wtGitCfg, "[core]\n", "utf8");
    fs.writeFileSync(registryJson, "{}\n", "utf8");
    fs.writeFileSync(siblingFile, "sibling\n", "utf8");
    fs.writeFileSync(otherGitCfg, "[core]\n", "utf8");
    fs.writeFileSync(xdgFile, "{}\n", "utf8");
    fs.symlinkSync(xdgFile, symlinkToXdg);

    const forbiddenWriteRoots = [userData, xdgOmp];

    // Owned workspace (worktree under userData): confined saves succeed with setting OFF and ON.
    expect(
      await writeProjectFile(worktree, "src.ts", "export const v = 2;\n", null, {
        allowOutside: false,
        forbiddenWriteRoots,
      }),
    ).toMatchObject({ ok: true });
    expect(
      await writeProjectFile(worktree, "src.ts", "export const v = 3;\n", null, {
        allowOutside: true,
        forbiddenWriteRoots,
      }),
    ).toMatchObject({ ok: true });

    // Confined .git write returns "outside" when allowOutside is false, "forbidden" when true.
    expect(
      await writeProjectFile(worktree, ".git/config", "bad\n", null, {
        allowOutside: false,
        forbiddenWriteRoots,
      }),
    ).toEqual({ ok: false, reason: "outside" });
    expect(
      await writeProjectFile(worktree, ".git/config", "bad\n", null, {
        allowOutside: true,
        forbiddenWriteRoots,
      }),
    ).toEqual({ ok: false, reason: "forbidden" });

    // Outside targets under userData (registry.json, sibling worktree) are unconditionally forbidden.
    expect(
      await writeProjectFile(worktree, registryJson, "{}", null, {
        allowOutside: true,
        forbiddenWriteRoots,
        unlockedOutsideAbsPath: fs.realpathSync.native(registryJson),
      }),
    ).toEqual({ ok: false, reason: "forbidden" });
    expect(
      await writeProjectFile(worktree, siblingFile, "x", null, {
        allowOutside: true,
        forbiddenWriteRoots,
        unlockedOutsideAbsPath: fs.realpathSync.native(siblingFile),
      }),
    ).toEqual({ ok: false, reason: "forbidden" });

    // Outside repo .git/config and XDG omp data root (direct + via symlink) are forbidden.
    expect(
      await writeProjectFile(worktree, otherGitCfg, "bad\n", null, {
        allowOutside: true,
        forbiddenWriteRoots,
        unlockedOutsideAbsPath: fs.realpathSync.native(otherGitCfg),
      }),
    ).toEqual({ ok: false, reason: "forbidden" });
    expect(
      await writeProjectFile(worktree, xdgFile, "bad\n", null, {
        allowOutside: true,
        forbiddenWriteRoots,
        unlockedOutsideAbsPath: fs.realpathSync.native(xdgFile),
      }),
    ).toEqual({ ok: false, reason: "forbidden" });
    expect(
      await writeProjectFile(worktree, symlinkToXdg, "bad\n", null, {
        allowOutside: true,
        forbiddenWriteRoots,
        unlockedOutsideAbsPath: fs.realpathSync.native(xdgFile),
      }),
    ).toEqual({ ok: false, reason: "forbidden" });

    // On POSIX, a filename containing a literal backslash next to .git is not mis-split as a .git segment.
    if (process.platform !== "win32") {
      const literalBackslash = path.join(otherRepo, "foo\\.git\\bar.txt");
      fs.writeFileSync(literalBackslash, "ok\n", "utf8");
      const realLiteral = fs.realpathSync.native(literalBackslash);
      expect(
        await writeProjectFile(worktree, literalBackslash, "updated\n", null, {
          allowOutside: true,
          forbiddenWriteRoots,
          unlockedOutsideAbsPath: realLiteral,
        }),
      ).toMatchObject({ ok: true });
    }
  });
});

describe("checkProjectFiles", () => {
  it("verifies existing relative and absolute files while rejecting missing, dot-named dirs, outside paths, and symlink escapes", async () => {
    const dir = makeTempDir();
    const outside = makeTempDir();
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.mkdirSync(path.join(dir, "assets"), { recursive: true });
    fs.mkdirSync(path.join(dir, "packages", "app.web"), { recursive: true });

    const srcFile = path.join(dir, "src", "hello.ts");
    const atFile = path.join(dir, "assets", "icon@2x.png");
    const secretFile = path.join(outside, "secret.json");
    fs.writeFileSync(srcFile, "export const x = 1;\n", "utf8");
    fs.writeFileSync(atFile, "png", "utf8");
    fs.writeFileSync(secretFile, "{}", "utf8");
    fs.symlinkSync(secretFile, path.join(dir, "src", "escape.json"));

    const result = await checkProjectFiles(dir, [
      "src/hello.ts",
      "src/hello.ts", // duplicate
      srcFile,
      "assets/icon@2x.png",
      "src/missing.ts",
      "packages/app.web", // directory with dot in name
      "src/escape.json", // symlink escape outside root
      secretFile, // absolute path outside root
      "../outside.ts",
      "AWSReservedSSO_TechOPS_769b38b516a4f502/alankford@insiderealestate.com",
      "",
    ]);

    expect(result).toEqual(["src/hello.ts", srcFile, "assets/icon@2x.png"]);
    expect(await checkProjectFiles(dir, [])).toEqual([]);
    expect(await checkProjectFiles(path.join(dir, "nonexistent-root"), ["src/hello.ts"])).toEqual([]);
  });

  it("resolves files relative to an enclosing git repository root", async () => {
    const repo = makeTempDir();
    const sub = path.join(repo, "packages", "desktop");
    fs.mkdirSync(sub, { recursive: true });
    execFileSync("git", ["init", "-q"], { cwd: repo, stdio: "ignore" });
    fs.writeFileSync(path.join(repo, "README.md"), "# repo\n", "utf8");
    fs.writeFileSync(path.join(sub, "local.ts"), "export {};\n", "utf8");

    const result = await checkProjectFiles(sub, ["README.md", "local.ts", "missing.ts"]);
    expect(result).toEqual(["README.md", "local.ts"]);
  });

  it("caps unique paths inspected at MAX_CHECK_PROJECT_FILES", async () => {
    const dir = makeTempDir();
    const first = path.join(dir, "first.ts");
    const beyond = path.join(dir, "beyond.ts");
    fs.writeFileSync(first, "export {};\n", "utf8");
    fs.writeFileSync(beyond, "export {};\n", "utf8");

    const batch: string[] = ["first.ts"];
    for (let i = 1; i < MAX_CHECK_PROJECT_FILES; i++) {
      batch.push(`missing/file-${i}.ts`);
    }
    // Entry at unique index MAX_CHECK_PROJECT_FILES + 1 must be skipped by the cap.
    batch.push("beyond.ts");

    const result = await checkProjectFiles(dir, batch);
    expect(result).toEqual(["first.ts"]);
  });

  it("includes existing outside files only when allowOutside is true", async () => {
    const dir = makeTempDir();
    const outside = makeTempDir();
    const inFile = path.join(dir, "in.ts");
    const outFile = path.join(outside, "out.ts");
    fs.writeFileSync(inFile, "1", "utf8");
    fs.writeFileSync(outFile, "2", "utf8");

    expect(await checkProjectFiles(dir, ["in.ts", outFile])).toEqual(["in.ts"]);
    expect(await checkProjectFiles(dir, ["in.ts", outFile], { allowOutside: false })).toEqual([
      "in.ts",
    ]);
    expect(await checkProjectFiles(dir, ["in.ts", outFile], { allowOutside: true })).toEqual([
      "in.ts",
      outFile,
    ]);
  });
});
