import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  RESPONSES_COMPAT_MIN_OMP,
  readModelCompatFile,
  writeModelCompatFile,
} from "./model-compat";

const tmpDirs: string[] = [];
function mkDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-model-compat-"));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("model-compat", () => {
  it("exports RESPONSES_COMPAT_MIN_OMP at 19.9.1", () => {
    expect(RESPONSES_COMPAT_MIN_OMP).toBe("19.9.1");
  });

  it("creates, reads, updates, and prunes an exact override with nested IDs", async () => {
    const dir = mkDir();
    const initial = await readModelCompatFile(dir, "proxy", "team/model.v2");
    expect(initial.file).toBe("models.yml");
    expect(initial.value).toBeNull();

    const written = await writeModelCompatFile(dir, "proxy", "team/model.v2", false, initial.revision);
    expect(written.value).toBe(false);
    expect(written.revision).not.toBe(initial.revision);

    const reread = await readModelCompatFile(dir, "proxy", "team/model.v2");
    expect(reread.value).toBe(false);

    const updated = await writeModelCompatFile(dir, "proxy", "team/model.v2", true, reread.revision);
    expect(updated.value).toBe(true);

    const cleared = await writeModelCompatFile(dir, "proxy", "team/model.v2", null, updated.revision);
    expect(cleared.value).toBeNull();
    const raw = fs.readFileSync(path.join(dir, "models.yml"), "utf8");
    expect(raw).not.toContain("team/model.v2");
  });

  it("prefers models.yml over models.yaml and uses models.yaml when present alone", async () => {
    const dir = mkDir();
    fs.writeFileSync(path.join(dir, "models.yaml"), "providers: {}\n");
    const yamlState = await readModelCompatFile(dir, "proxy", "m1");
    expect(yamlState.file).toBe("models.yaml");

    fs.writeFileSync(path.join(dir, "models.yml"), "providers: {}\n");
    const ymlState = await readModelCompatFile(dir, "proxy", "m1");
    expect(ymlState.file).toBe("models.yml");
  });

  it("rejects stale revisions, symlinks, wildcards, and reserved keys", async () => {
    const dir = mkDir();
    const initial = await readModelCompatFile(dir, "proxy", "m1");
    await writeModelCompatFile(dir, "proxy", "m1", false, initial.revision);
    await expect(
      writeModelCompatFile(dir, "proxy", "m1", true, initial.revision),
    ).rejects.toThrow(/changed on disk/);

    await expect(readModelCompatFile(dir, "proxy", "team/*")).rejects.toThrow(/wildcards/);
    await expect(readModelCompatFile(dir, "__proto__", "m1")).rejects.toThrow(/reserved key/);
    await expect(readModelCompatFile(dir, "proxy", "bad\nkey")).rejects.toThrow(/control/);

    const linkDir = mkDir();
    const target = path.join(linkDir, "real.yml");
    fs.writeFileSync(target, "providers: {}\n");
    fs.symlinkSync(target, path.join(linkDir, "models.yml"));
    await expect(readModelCompatFile(linkDir, "proxy", "m1")).rejects.toThrow(/regular file/);
  });

  it("preserves unrelated comments and sibling providers", async () => {
    const dir = mkDir();
    const file = path.join(dir, "models.yml");
    fs.writeFileSync(
      file,
      "# Keep this comment\r\nproviders:\r\n  other:\r\n    baseUrl: https://example.com\r\n",
    );
    const initial = await readModelCompatFile(dir, "proxy", "m1");
    await writeModelCompatFile(dir, "proxy", "m1", false, initial.revision);
    const after = fs.readFileSync(file, "utf8");
    expect(after).toContain("# Keep this comment");
    expect(after).toContain("https://example.com");
    expect(after).toContain("\r\n");
  });

  it("allows --- inside a block scalar and rejects actual multi-document YAML", async () => {
    const dir = mkDir();
    const file = path.join(dir, "models.yml");
    fs.writeFileSync(
      file,
      "---\nproviders:\n  note: |\n    line one\n    ---\n    line two\n",
    );
    const single = await readModelCompatFile(dir, "proxy", "m1");
    expect(single.value).toBeNull();

    fs.writeFileSync(file, "---\nproviders: {}\n---\nproviders: {}\n");
    await expect(readModelCompatFile(dir, "proxy", "m1")).rejects.toThrow(
      /Multiple YAML documents/,
    );
  });
});
