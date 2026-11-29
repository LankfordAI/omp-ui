import { describe, expect, it } from "vitest";
import {
  collectSessionFiles,
  EMPTY_SESSION_FILE_INDEX,
  formatLineRangeSuffix,
  normalizeSessionFilePath,
  parseFileLinkHref,
  resolveInlineFileRef,
  splitPathAndLines,
} from "./file-links";
import type { RenderItem } from "./transcript";

function toolItem(
  id: string,
  name: string,
  args: Record<string, unknown>,
  path?: string,
): RenderItem {
  return {
    kind: "tool",
    id,
    toolCallId: id,
    name,
    args,
    path,
    status: "done",
  };
}

describe("file-links", () => {
  it("normalizes absolute paths inside projectCwd to POSIX relative paths", () => {
    expect(
      normalizeSessionFilePath(
        "/repo/packages/desktop/src/DiffViewer.tsx",
        "/repo",
      ),
    ).toBe("packages/desktop/src/DiffViewer.tsx");
    expect(normalizeSessionFilePath("./src/app.ts", "/repo")).toBe("src/app.ts");
  });

  it("splits :line, :line:col, :line-end, and #Lline-Lend suffixes", () => {
    expect(splitPathAndLines("src/a.ts:42")).toEqual({ pathPart: "src/a.ts", line: 42 });
    expect(splitPathAndLines("src/a.ts:42:7")).toEqual({ pathPart: "src/a.ts", line: 42 });
    expect(splitPathAndLines("src/a.ts:10-25")).toEqual({
      pathPart: "src/a.ts",
      line: 10,
      endLine: 25,
    });
    expect(splitPathAndLines("src/a.ts#L10-L20")).toEqual({
      pathPart: "src/a.ts",
      line: 10,
      endLine: 20,
    });
    expect(splitPathAndLines("C:\\proj\\a.ts:15")).toEqual({
      pathPart: "C:\\proj\\a.ts",
      line: 15,
    });
  });

  it("parses file:// and relative markdown hrefs while rejecting other schemes and globs", () => {
    expect(
      parseFileLinkHref(
        "file:///repo/packages/desktop/src/DiffViewer.tsx#L10-L24",
        "/repo",
      ),
    ).toEqual({
      path: "packages/desktop/src/DiffViewer.tsx",
      line: 10,
      endLine: 24,
    });

    expect(parseFileLinkHref("src/components/DiffPane.tsx#L5", "/repo")).toEqual({
      path: "src/components/DiffPane.tsx",
      line: 5,
    });

    expect(parseFileLinkHref("https://example.com/a.ts", "/repo")).toBeNull();
    expect(parseFileLinkHref("obsidian://open?vault=x", "/repo")).toBeNull();
    expect(parseFileLinkHref("out://reply.md", "/repo")).toBeNull();
    expect(parseFileLinkHref("javascript:alert(1)", "/repo")).toBeNull();
    expect(parseFileLinkHref("src/**/*.ts", "/repo")).toBeNull();
    expect(parseFileLinkHref("#section-heading", "/repo")).toBeNull();
  });

  it("collects session-touched files with edit precedence and resolves inline refs without false positives", () => {
    const items: RenderItem[] = [
      toolItem("t1", "read", { path: "/repo/packages/desktop/src/DiffViewer.tsx" }),
      toolItem("t2", "edit", { path: "packages/desktop/src/DiffViewer.tsx" }),
      toolItem("t3", "read", { path: "packages/core/src/index.ts" }),
      toolItem("t4", "read", { path: "packages/desktop/src/index.ts" }),
      toolItem("t5", "write", { path: "out://summary.md" }),
    ];

    const index = collectSessionFiles(items, "/repo");
    expect(index.files.map((f) => [f.path, f.kind])).toEqual([
      ["packages/desktop/src/index.ts", "read"],
      ["packages/core/src/index.ts", "read"],
      ["packages/desktop/src/DiffViewer.tsx", "edit"],
    ]);

    // Unique basename resolves directly to the session-touched path.
    expect(resolveInlineFileRef("DiffViewer.tsx", index, "/repo")).toEqual({
      path: "packages/desktop/src/DiffViewer.tsx",
    });
    expect(resolveInlineFileRef("DiffViewer.tsx:120-140", index, "/repo")).toEqual({
      path: "packages/desktop/src/DiffViewer.tsx",
      line: 120,
      endLine: 140,
    });

    // Ambiguous bare basename refuses to guess; disambiguating suffix resolves.
    expect(resolveInlineFileRef("index.ts", index, "/repo")).toBeNull();
    expect(resolveInlineFileRef("core/src/index.ts", index, "/repo")).toEqual({
      path: "packages/core/src/index.ts",
    });

    // Relative path with extension resolves even when not in session index.
    expect(resolveInlineFileRef("src/lib/new-file.ts:8", EMPTY_SESSION_FILE_INDEX, "/repo")).toEqual({
      path: "src/lib/new-file.ts",
      line: 8,
    });

    // Non-file code tokens stay plain code chips.
    for (const nonFile of [
      "shrink-0",
      "overflow-hidden",
      "npm run lint",
      "DiffViewer",
      "useStore",
      "text/plain",
      "wrap/unified/split",
      "--flag",
      "v1/2.0",
    ]) {
      expect(resolveInlineFileRef(nonFile, index, "/repo"), nonFile).toBeNull();
    }
  });

  it("formats line range suffixes cleanly", () => {
    expect(formatLineRangeSuffix(undefined)).toBe("");
    expect(formatLineRangeSuffix(12)).toBe(":12");
    expect(formatLineRangeSuffix(12, 12)).toBe(":12");
    expect(formatLineRangeSuffix(12, 24)).toBe(":12–24");
  });
});
