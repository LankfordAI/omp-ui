import { describe, expect, it } from "vitest";
import { ALL_MAGIC_KEYWORDS } from "@omp-ui/core/magic-keywords";
import { composerPaintRuns } from "./composer-paint";

describe("composerPaintRuns", () => {
  it("paints resolved mentions without changing draft geometry", () => {
    const text = "inspect @src/app.ts now";
    const runs = composerPaintRuns(text, new Set(["src/app.ts"]), 0, ALL_MAGIC_KEYWORDS);
    expect(runs.map((run) => run.text).join("")).toBe(text);
    expect(runs.find((run) => run.iris)?.text).toBe("@src/app.ts");
  });

  it("preserves every keyword character as a colored run", () => {
    const text = "orchestrate this";
    const runs = composerPaintRuns(text, new Set(), 0, ALL_MAGIC_KEYWORDS);
    expect(runs.map((run) => run.text).join("")).toBe(text);
    expect(runs.filter((run) => run.color !== undefined).map((run) => run.text).join(""))
      .toBe("orchestrate");
  });

  it("paints a keyword missing from the firing set as a plain run", () => {
    const text = "orchestrate this";
    const runs = composerPaintRuns(text, new Set(), 0, new Set());
    expect(runs.map((run) => run.text).join("")).toBe(text);
    expect(runs.some((run) => run.color !== undefined)).toBe(false);
  });

  it("paints help://eval/* and mcp://* integration URLs alongside file mentions and keywords (#1720)", () => {
    const text = "orchestrate help://eval/computer with @src/app.ts and mcp://notes/today.";
    const runs = composerPaintRuns(text, new Set(["src/app.ts"]), 0, ALL_MAGIC_KEYWORDS, true);
    expect(runs.map((run) => run.text).join("")).toBe(text);
    expect(runs.filter((run) => run.integration).map((run) => run.text)).toEqual([
      "help://eval/computer",
      "mcp://notes/today",
    ]);
    expect(runs.filter((run) => run.iris && !run.integration).map((run) => run.text)).toEqual([
      "@src/app.ts",
    ]);
  });

  it("suppresses integration painting when allowIntegrations is false", () => {
    const text = "check help://eval/browser and mcp://notes/today";
    const runs = composerPaintRuns(text, new Set(), 0, ALL_MAGIC_KEYWORDS, false);
    expect(runs.map((run) => run.text).join("")).toBe(text);
    expect(runs.some((run) => run.integration)).toBe(false);
    expect(runs.some((run) => run.iris)).toBe(false);
  });

  it("paints @person mentions with person flag without colliding with file mentions", () => {
    const text = 'Hey @Alex and @"Sam Lee", check @src/app.ts';
    const runs = composerPaintRuns(
      text,
      new Set(["src/app.ts"]),
      0,
      ALL_MAGIC_KEYWORDS,
      true,
      ["Alex", "Sam Lee"],
    );
    expect(runs.map((run) => run.text).join("")).toBe(text);
    expect(runs.filter((run) => run.person).map((run) => run.text)).toEqual(["@Alex", '@"Sam Lee"']);
    expect(runs.filter((run) => run.iris).map((run) => run.text)).toEqual(["@src/app.ts"]);
  });
});
