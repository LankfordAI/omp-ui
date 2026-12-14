import { describe, expect, it } from "vitest";
import { diffInfoPath, isDiffLanguage, parseDiffFenceSections } from "./markdown-diff";

describe("markdown-diff (#1752)", () => {
  it("identifies diff and patch languages case-insensitively", () => {
    expect(isDiffLanguage("diff")).toBe(true);
    expect(isDiffLanguage("DIFF")).toBe(true);
    expect(isDiffLanguage("patch")).toBe(true);
    expect(isDiffLanguage("ts")).toBe(false);
    expect(isDiffLanguage(null)).toBe(false);
  });

  it("extracts file paths from fence info strings", () => {
    expect(diffInfoPath("diff src/foo.ts")).toBe("src/foo.ts");
    expect(diffInfoPath("patch path=src/bar.ts")).toBe("src/bar.ts");
    expect(diffInfoPath('diff "src/my file.ts"')).toBe("src/my file.ts");
    expect(diffInfoPath("diff")).toBeUndefined();
  });

  it("parses multi-file git diffs with per-file paths and counts", () => {
    const raw = [
      "diff --git a/src/a.ts b/src/a.ts",
      "index 111..222 100644",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1,2 +1,3 @@",
      " const x = 1;",
      "-const y = 2;",
      "+const y = 3;",
      "+const z = 4;",
      "diff --git a/src/deleted.ts b/src/deleted.ts",
      "deleted file mode 100644",
      "--- a/src/deleted.ts",
      "+++ /dev/null",
      "@@ -1,1 +0,0 @@",
      "-export const old = true;",
      "\\ No newline at end of file",
    ].join("\n");

    const sections = parseDiffFenceSections(raw);
    expect(sections).toHaveLength(2);
    expect(sections[0]!.path).toBe("src/a.ts");
    expect(sections[0]!.counts).toEqual({ added: 2, removed: 1 });
    expect(sections[1]!.path).toBe("src/deleted.ts");
    expect(sections[1]!.counts).toEqual({ added: 0, removed: 1 });
    expect(sections[1]!.rows.some((r) => r.kind === "meta" && r.text.startsWith("\\ No newline"))).toBe(true);
  });

  it("parses headerless +/- snippets and preserves info-string path", () => {
    const raw = [" const a = 1;", "-const b = 2;", "+const b = 3;"].join("\n");
    const sections = parseDiffFenceSections(raw, "diff src/snippet.ts");
    expect(sections).toHaveLength(1);
    expect(sections[0]!.path).toBe("src/snippet.ts");
    expect(sections[0]!.counts).toEqual({ added: 1, removed: 1 });
    expect(sections[0]!.rows.map((r) => r.kind)).toEqual(["ctx", "del", "add"]);
  });
});
