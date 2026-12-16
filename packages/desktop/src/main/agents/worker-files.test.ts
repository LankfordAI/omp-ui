import { createHash } from "node:crypto";
import {
  chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync,
  realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { WorkerFiles } from "./worker-files";

function fixture() {
  const base = mkdtempSync(join(realpathSync.native(tmpdir()), "worker-files-"));
  onTestFinished(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, "tree");
  const dir = join(root, "lib");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "input.txt");
  const outside = join(base, "private");
  writeFileSync(file, "\ufeffbefore\r\n");
  writeFileSync(outside, "private");
  const grant = { id: "one", path: "lib/input.txt" };
  const create = { id: "two", path: "lib/new.txt", create: true };
  const edit = { kind: "editTrackedText" as const, fileGrantId: grant.id,
    expectedHash: createHash("sha256").update(readFileSync(file)).digest("hex"), text: "after" };
  return { root, base, dir, file, outside, grant, create, edit };
}

describe.skipIf(process.platform !== "linux")("private worker files", () => {
  it("binds lookups and updates to task IDs and byte-exact hashes, including BOM and CRLF", () => {
    const { root, dir, file, grant, create, edit } = fixture();
    chmodSync(file, 0o750);
    const files = new WorkerFiles(root, [grant, create]);
    const hashes = files.hashes;
    expect(hashes).toEqual({ one: edit.expectedHash, two: null });
    expect(files.lookup(grant.id)).toBe("\ufeffbefore\r\n");
    expect(() => files.lookup(grant.path)).toThrow();
    expect(() => files.lookup("toString")).toThrow();
    expect(() => files.lookup(create.id)).toThrow();
    expect(() => files.edit({ ...edit, fileGrantId: grant.path })).toThrow();
    expect(() => files.edit({ ...edit, expectedHash: null })).toThrow();
    expect(files.edit(edit)).toBe(createHash("sha256").update("after").digest("hex"));
    expect(readFileSync(file, "utf8")).toBe("after");
    expect(lstatSync(file).mode & 0o777).toBe(0o750);
    expect(() => files.edit(edit)).toThrow();
    files.edit({ ...edit, expectedHash: hashes.one, text: "again" });
    const add = { ...edit, fileGrantId: create.id, expectedHash: null, text: "created" };
    expect([...files.snapshot()]).toEqual([{ path: grant.path, text: "again" }]);
    files.edit(add);
    expect(() => files.edit(add)).toThrow();
    expect(files.lookup(create.id)).toBe("created");
    expect(lstatSync(join(root, create.path)).nlink).toBe(1);
    expect(readdirSync(dir).sort()).toEqual(["input.txt", "new.txt"]);
  });

  it("denies traversal, metadata aliases, hook directories and credential stores even for create grants", () => {
    const { root, create, grant } = fixture();
    for (const path of ["../escape", "/tmp/escape", "lib/../escape", "lib\\file", "C:escape", "a//b", "./a",
      "file:stream", "lib/file.", "lib/name ", "aux.txt", "file\0x", ".GIT", ".gitattributes", ".gitmodules",
      "lib/.Git/config", "git~1", "hooks", ".husky", ".npmrc", ".env", "credentials.json", "key.pem", "id_rsa"]) {
      expect(() => new WorkerFiles(root, [{ ...create, path }]), path).toThrow(/Unsafe/);
    }
    expect(() => new WorkerFiles(root, [grant, { ...create, id: grant.id }])).toThrow();
    expect(() => new WorkerFiles(root, [grant, { ...grant, id: "alias" }])).toThrow();
    expect(() => new WorkerFiles(root, [{ ...grant, create: true }])).toThrow();
    expect(() => new WorkerFiles(root, [{ ...create, create: false }])).toThrow();
  });

  it("blocks binary data, lossy UTF-8, oversized edits and credential-like material", () => {
    const { root, file, grant, edit } = fixture();
    const files = new WorkerFiles(root, [grant]);
    for (const text of ["\ud800", "a\0b", "\u0007", "é".repeat(16_385), "-----BEGIN PRIVATE KEY-----", "API_KEY=synthetic"]) {
      expect(() => files.edit({ ...edit, text })).toThrow();
    }
    expect(files.lookup(grant.id)).toBe("\ufeffbefore\r\n");
    for (const bytes of [Buffer.from([0xc0, 0x80]), Buffer.from("a\0b"), Buffer.alloc(32_769, 65)]) {
      writeFileSync(file, bytes);
      expect(() => new WorkerFiles(root, [grant])).toThrow();
    }
  });

  it.each(["symlink", "hardlink", "parent", "root", "in-place", "same bytes"])("blocks %s replacement on every operation", kind => {
    const { root, base, dir, outside, file, grant, edit } = fixture();
    const files = new WorkerFiles(root, [grant]);
    if (kind === "parent" || kind === "root") {
      const swap = kind === "root" ? root : dir;
      const saved = join(base, "saved");
      renameSync(swap, saved);
      symlinkSync(saved, swap);
    } else if (kind === "in-place") writeFileSync(file, "changed");
    else if (kind === "same bytes") {
      renameSync(file, join(dir, "old"));
      writeFileSync(file, "\ufeffbefore\r\n");
    } else {
      unlinkSync(file);
      if (kind === "symlink") symlinkSync(outside, file);
      else linkSync(outside, file);
    }
    expect(() => files.lookup(grant.id)).toThrow();
    expect(() => files.edit(edit)).toThrow();
    expect(() => [...files.snapshot()]).toThrow();
    if (!["in-place", "same bytes"].includes(kind)) expect(() => new WorkerFiles(root, [grant])).toThrow();
    expect(readFileSync(outside, "utf8")).toBe("private");
    expect(readFileSync(file, "utf8")).not.toBe(edit.text);
  });

  it("never overwrites a concurrent create or follows a dangling link", () => {
    const { root, base, create, edit } = fixture();
    const files = new WorkerFiles(root, [create]);
    const path = join(root, create.path);
    const add = { ...edit, fileGrantId: create.id, expectedHash: null };
    writeFileSync(path, "operator");
    expect(() => files.edit(add)).toThrow();
    expect(readFileSync(path, "utf8")).toBe("operator");
    unlinkSync(path);
    const escape = join(base, "absent");
    symlinkSync(escape, path);
    expect(() => files.edit(add)).toThrow();
    expect(existsSync(escape)).toBe(false);
  });
});
