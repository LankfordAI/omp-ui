import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { councilOverlayPath, writeCouncilOverlay } from "./council-overlay";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-council-overlay-test-"));
  dirs.push(dir);
  return dir;
}

const BASE = 'async:\n  enabled: true\ntask:\n  batch: true\n  steps: false\n  perCallModel: "on"\n';

describe("writeCouncilOverlay", () => {
  it("turns per-call models on without granting any role when the council is empty", () => {
    const dir = tempDir();
    const file = writeCouncilOverlay(dir, [], null);
    expect(file).toBe(councilOverlayPath(dir));
    expect(fs.readFileSync(file, "utf8")).toBe(BASE);
  });

  it("grants one numbered role per member, in launch order", () => {
    const dir = tempDir();
    const file = writeCouncilOverlay(dir, ["openai/gpt-6-sol", "anthropic/claude-opus-5.5:high"], null);
    expect(fs.readFileSync(file, "utf8")).toBe(
      BASE +
        "modelRoles:\n" +
        '  "omp-ui-council-1": "openai/gpt-6-sol"\n' +
        '  "omp-ui-council-2": "anthropic/claude-opus-5.5:high"\n',
    );
  });

  it("rewrites a stale overlay from an earlier spawn of the same lineage", () => {
    const dir = tempDir();
    writeCouncilOverlay(dir, ["openai/gpt-6-sol"], null);
    const file = writeCouncilOverlay(dir, [], null);
    expect(fs.readFileSync(file, "utf8")).toBe(BASE);
  });

  it("throws on a selector that could break the strict config loader", () => {
    const dir = tempDir();
    expect(() => writeCouncilOverlay(dir, ["openai/gpt-6-sol", "openai/gpt\n  evil: true"], null)).toThrow(Error);
    expect(() => writeCouncilOverlay(dir, ["openai/gpt 6"], null)).toThrow(Error);
    expect(fs.existsSync(councilOverlayPath(dir))).toBe(false);
  });

  it("grants the trial role last, after the numbered member roles (#1140)", () => {
    const dir = tempDir();
    writeCouncilOverlay(dir, ["openai/gpt-6-sol", "anthropic/claude-opus-5.5:high"], "azure/falcon");
    expect(fs.readFileSync(councilOverlayPath(dir), "utf8")).toBe(
      BASE +
        "modelRoles:\n" +
        '  "omp-ui-council-1": "openai/gpt-6-sol"\n' +
        '  "omp-ui-council-2": "anthropic/claude-opus-5.5:high"\n' +
        '  "omp-ui-council-trial": "azure/falcon"\n',
    );
  });

  it("throws on an unsafe trial selector and writes no file (#1140)", () => {
    const dir = tempDir();
    expect(() => writeCouncilOverlay(dir, ["openai/gpt-6-sol"], "openai/falcon 6")).toThrow(Error);
    expect(fs.existsSync(councilOverlayPath(dir))).toBe(false);
  });

  it("writes the base content only for a trial model with no member models (#1140)", () => {
    const dir = tempDir();
    writeCouncilOverlay(dir, [], "azure/falcon");
    const text = fs.readFileSync(councilOverlayPath(dir), "utf8");
    expect(text).toBe(BASE);
    expect(text).not.toContain("modelRoles");
  });

  it("grants numbered roles 1..4 with no trial role when 4 members launch (#1536)", () => {
    const dir = tempDir();
    writeCouncilOverlay(
      dir,
      ["openai/gpt-6-sol", "anthropic/claude-opus-5.5:high", "google/gemini-3-pro", "azure/falcon"],
      null,
    );
    const text = fs.readFileSync(councilOverlayPath(dir), "utf8");
    expect(text).toBe(
      BASE +
        "modelRoles:\n" +
        '  "omp-ui-council-1": "openai/gpt-6-sol"\n' +
        '  "omp-ui-council-2": "anthropic/claude-opus-5.5:high"\n' +
        '  "omp-ui-council-3": "google/gemini-3-pro"\n' +
        '  "omp-ui-council-4": "azure/falcon"\n',
    );
    expect(text).not.toContain("omp-ui-council-trial");
  });
});
