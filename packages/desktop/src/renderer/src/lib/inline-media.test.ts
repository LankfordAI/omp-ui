import { describe, expect, it } from "vitest";
import type { FileScope, SessionFileIndex } from "./file-links";
import { collectInlineMediaTargets } from "./inline-media";

function makeIndex(
  entries: ReadonlyArray<{ scope: FileScope; path: string }>,
): SessionFileIndex {
  const files = entries.map((entry) => ({
    ...entry,
    base: entry.path.split("/").pop() ?? entry.path,
    kind: "edit" as const,
  }));
  const byPath = new Map<string, string>();
  const byBasename = new Map<string, string[]>();
  for (const entry of files) {
    byPath.set(entry.path.toLowerCase(), entry.path);
    const base = entry.base.toLowerCase();
    const list = byBasename.get(base);
    if (list === undefined) byBasename.set(base, [entry.path]);
    else list.push(entry.path);
  }
  return { files, byPath, byBasename };
}

describe("collectInlineMediaTargets", () => {
  it("collects prose references across blocks, skips fenced code, and dedupes canonical targets in first-reference order", () => {
    const index = makeIndex([
      { scope: "local", path: "local://hero.png" },
      { scope: "local", path: "local://diagram.svg" },
      { scope: "local", path: "local://demo.mp4" },
      { scope: "local", path: "local://chime.mp3" },
      { scope: "project", path: "README.md" },
      { scope: "project", path: "src/shot.png" },
    ]);
    const prose = [
      "# Heading `local://hero.png`",
      "",
      "Paragraph [readme](README.md).",
      "",
      "- list `local://demo.mp4`",
      "- [diagram](local://diagram.svg)",
      "",
      "| A | B |",
      "| --- | --- |",
      "| `local://chime.mp3` | `README.md` |",
      "",
      ":::note Heads up",
      "Inside `local://hero.png`",
      ":::",
      "",
      "> Quote `local://chime.mp3`",
      "",
      "Bare src/shot.png:42 and explicit [shot](src/shot.png), plus `src/app.ts` and [pdf](docs/report.pdf).",
      "",
      "```ts",
      "const skip = `local://ignored.png`;",
      "const link = '[ignored](local://ignored.svg)';",
      "```",
    ].join("\n");

    const targets = collectInlineMediaTargets(prose, index, "/project", undefined);
    expect(targets).toEqual([
      { scope: "local", path: "local://hero.png" },
      { scope: "project", path: "README.md" },
      { scope: "local", path: "local://demo.mp4" },
      { scope: "local", path: "local://diagram.svg" },
      { scope: "local", path: "local://chime.mp3" },
      { scope: "project", path: "src/shot.png", line: 42 },
    ]);
    expect(targets.map((t) => t.path)).not.toContain("local://ignored.png");
    expect(targets.map((t) => t.path)).not.toContain("local://ignored.svg");
    expect(targets.map((t) => t.path)).not.toContain("src/app.ts");
    expect(targets.map((t) => t.path)).not.toContain("docs/report.pdf");
  });

  it("fails closed for unindexed inline-code candidates while allowing explicit links and verified existingFiles", () => {
    const empty = makeIndex([]);
    const prose = [
      "Inline `local://new.png` and `assets/candidate.png`.",
      "Explicit [missing](local://missing.png).",
    ].join(" ");

    expect(collectInlineMediaTargets(prose, empty, "/project", undefined)).toEqual([
      { scope: "local", path: "local://missing.png" },
    ]);

    const existingFiles = new Set(["local://new.png", "assets/candidate.png"]);
    expect(
      collectInlineMediaTargets(prose, empty, "/project", existingFiles),
    ).toEqual([
      { scope: "local", path: "local://new.png" },
      { scope: "project", path: "assets/candidate.png" },
      { scope: "local", path: "local://missing.png" },
    ]);
  });

  it("keeps same-name project and local targets distinct and preserves the first occurrence lines", () => {
    const index = makeIndex([]);
    const existingFiles = new Set(["local://hero.png"]);
    const prose = [
      "[local](local://hero.png#L4-L6)",
      "[project](hero.png#L7)",
      "Inline `local://hero.png#L9`.",
    ].join(" ");

    const targets = collectInlineMediaTargets(prose, index, "/project", existingFiles);
    expect(targets).toEqual([
      { scope: "local", path: "local://hero.png", line: 4, endLine: 6 },
      { scope: "project", path: "hero.png", line: 7 },
    ]);
  });

  it("ignores non-preview extensions, rejected URI schemes, malformed local names, and unknown binary targets", () => {
    const index = makeIndex([
      { scope: "project", path: "src/app.ts" },
      { scope: "project", path: "data.json" },
      { scope: "local", path: "local://file.bin" },
    ]);
    const prose = [
      "`src/app.ts` and `data.json` and `local://file.bin`",
      "[http](https://example.com/x.png)",
      "[mailto](mailto:a@example.com)",
      "[out](out://x.png)",
      "[artifact](artifact://x.png)",
      "[traversal](local://../hero.png)",
      "[drive](local://C:/hero.png)",
    ].join(" ");

    expect(collectInlineMediaTargets(prose, index, "/project", undefined)).toEqual([]);
  });

  it("excludes .html/.htm links from inline media cards while including ![alt](local://*.webp)", () => {
    const index = makeIndex([]);
    const prose = [
      "**[Open the interactive prototype](local://atlas-workspace.html)**",
      "![Meet Atlas](local://meet-atlas.webp)",
    ].join("\n\n");

    expect(collectInlineMediaTargets(prose, index, "/project", undefined)).toEqual([
      { scope: "local", path: "local://meet-atlas.webp" },
    ]);
  });
});
