import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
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
});
