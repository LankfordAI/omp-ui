import { describe, expect, it } from "vitest";
import {
  classifyInlineFileRef,
  collectCandidateFilePaths,
  collectSessionFiles,
  EMPTY_SESSION_FILE_INDEX,
  formatLineRangeSuffix,
  normalizeSessionFilePath,
  parseFileLinkHref,
  resolveInlineFileRef,
  splitPathAndLines,
} from "./file-links";
import { parseMarkdownCached } from "./markdown";
import type { RenderItem } from "./transcript";

function toolItem(
  id: string,
  name: string,
  args: Record<string, unknown>,
  path?: string,
  status: "running" | "done" | "error" = "done",
): RenderItem {
  return {
    kind: "tool",
    id,
    toolCallId: id,
    name,
    args,
    path,
    status,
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

    // Unindexed relative path fails closed until verified in existingFiles.
    expect(resolveInlineFileRef("src/lib/new-file.ts:8", EMPTY_SESSION_FILE_INDEX, "/repo")).toBeNull();
    expect(
      resolveInlineFileRef(
        "src/lib/new-file.ts:8",
        EMPTY_SESSION_FILE_INDEX,
        "/repo",
        new Set(["src/lib/new-file.ts"]),
      ),
    ).toEqual({
      path: "src/lib/new-file.ts",
      line: 8,
    });

    // False-positive non-file paths stay null when absent from existingFiles,
    // while real project files containing `@` link once verified.
    expect(
      resolveInlineFileRef(
        "AWSReservedSSO_TechOPS_769b38b516a4f502/alankford@insiderealestate.com",
        index,
        "/repo",
        new Set(["assets/icon@2x.png"]),
      ),
    ).toBeNull();
    expect(
      resolveInlineFileRef(
        "bucket/prefix/policy.json",
        index,
        "/repo",
        new Set(["assets/icon@2x.png"]),
      ),
    ).toBeNull();
    expect(classifyInlineFileRef("//cdn.example.com/app.js", index, "/repo")).toBeNull();
    expect(
      resolveInlineFileRef(
        "assets/icon@2x.png",
        EMPTY_SESSION_FILE_INDEX,
        "/repo",
        new Set(["assets/icon@2x.png"]),
      ),
    ).toEqual({ path: "assets/icon@2x.png" });

    // file:// inline code classifies as session when indexed, else candidate.
    expect(
      classifyInlineFileRef("file:///repo/packages/desktop/src/DiffViewer.tsx#L5", index, "/repo"),
    ).toEqual({
      target: { path: "packages/desktop/src/DiffViewer.tsx", line: 5 },
      source: "session",
    });
    expect(
      classifyInlineFileRef("file:///repo/src/unseen.ts#L5", index, "/repo"),
    ).toEqual({
      target: { path: "src/unseen.ts", line: 5 },
      source: "candidate",
    });
    // Explicit file:// URI must require exact path match, not unique basename match.
    expect(
      classifyInlineFileRef("file:///repo/DiffViewer.tsx", index, "/repo"),
    ).toEqual({
      target: { path: "DiffViewer.tsx" },
      source: "candidate",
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
      "//cdn.example.com/app.js",
    ]) {
      expect(resolveInlineFileRef(nonFile, index, "/repo"), nonFile).toBeNull();
    }
  });

  it("excludes errored tool calls from sessionFiles", () => {
    const items: RenderItem[] = [
      toolItem("t1", "read", { path: "src/exists.ts" }, "src/exists.ts", "done"),
      toolItem("t2", "read", { path: "src/missing.ts" }, "src/missing.ts", "error"),
      toolItem("t3", "edit", { path: "src/failed-edit.ts" }, "src/failed-edit.ts", "error"),
    ];

    const index = collectSessionFiles(items, "/repo");
    expect(index.files.map((f) => f.path)).toEqual(["src/exists.ts"]);
    expect(resolveInlineFileRef("exists.ts", index, "/repo")).toEqual({ path: "src/exists.ts" });
    expect(resolveInlineFileRef("missing.ts", index, "/repo")).toBeNull();
    expect(resolveInlineFileRef("src/missing.ts", index, "/repo")).toBeNull();
  });

  it("collects unique candidate paths across markdown blocks while skipping fences, links, and session files", () => {
    const index = collectSessionFiles(
      [toolItem("t1", "read", { path: "src/indexed.ts" }, "src/indexed.ts")],
      "/repo",
    );
    const md = [
      "# Heading `src/in-heading.ts:4`",
      "",
      "Para `src/indexed.ts`, **`src/in-strong.ts`**, *`src/in-em.ts`*, `src/in-strong.ts:20`, and [`src/in-link.ts`](https://example.com).",
      "",
      "- item `src/in-list.ts`",
      "  - nested `src/in-nested-list.ts`",
      "",
      "> quote `src/in-quote.ts`",
      "> | `src/in-quote-header.ts` |",
      "> | --- |",
      "> | `src/in-quote-cell.ts` |",
      "",
      "| `src/in-table-header.ts` |",
      "| --- |",
      "| `src/in-table-cell.ts` |",
      "",
      "```ts",
      "const x = `src/in-fence.ts`;",
      "```",
    ].join("\n");

    const candidates = collectCandidateFilePaths(parseMarkdownCached(md), index, "/repo");
    expect(candidates).toEqual([
      "src/in-heading.ts",
      "src/in-strong.ts",
      "src/in-em.ts",
      "src/in-list.ts",
      "src/in-nested-list.ts",
      "src/in-quote.ts",
      "src/in-quote-header.ts",
      "src/in-quote-cell.ts",
      "src/in-table-header.ts",
      "src/in-table-cell.ts",
    ]);
  });

  it("formats line range suffixes cleanly", () => {
    expect(formatLineRangeSuffix(undefined)).toBe("");
    expect(formatLineRangeSuffix(12)).toBe(":12");
    expect(formatLineRangeSuffix(12, 12)).toBe(":12");
    expect(formatLineRangeSuffix(12, 24)).toBe(":12–24");
  });

  it("handles en-dash ranges, comma-separated line lists, directives, and bare locations (#1752)", () => {
    expect(splitPathAndLines("src/x.ts:4–9")).toEqual({ pathPart: "src/x.ts", line: 4, endLine: 9 });
    expect(splitPathAndLines("src/y.rs:108,234")).toEqual({ pathPart: "src/y.rs", line: 108 });

    const index = collectSessionFiles([], "/repo");
    const md = [
      ":::note See `src/in-title.ts:5`",
      "Check src/bare-loc.ts:42 and `src/in-directive.ts:10,20`.",
      ":::",
    ].join("\n");
    expect(collectCandidateFilePaths(parseMarkdownCached(md), index, "/repo")).toEqual([
      "src/in-title.ts",
      "src/bare-loc.ts",
      "src/in-directive.ts",
    ]);
  });
});
