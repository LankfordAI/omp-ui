import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  capabilityOverridesOverlayPath,
  writeCapabilityOverridesOverlay,
  type ResolvedSkillOverrides,
} from "./capability-overrides-overlay";

let lineageDir: string;

beforeEach(() => {
  lineageDir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-overrides-"));
});

afterEach(() => {
  fs.rmSync(lineageDir, { recursive: true, force: true });
});

function write(
  resolved: ResolvedSkillOverrides | null,
): string | null {
  return writeCapabilityOverridesOverlay(lineageDir, resolved);
}

describe("writeCapabilityOverridesOverlay", () => {
  it("returns null and removes a stale artifact for null resolved", () => {
    expect(write({ ignoredSkills: ["a"], includeSkills: [] })).not.toBeNull();
    expect(write(null)).toBeNull();
    expect(fs.existsSync(capabilityOverridesOverlayPath(lineageDir))).toBe(false);
  });

  it("returns null when both arrays are empty", () => {
    expect(write({ ignoredSkills: [], includeSkills: [] })).toBeNull();
    expect(fs.existsSync(capabilityOverridesOverlayPath(lineageDir))).toBe(false);
  });

  it("emits the complete merged ignore array, quoting values", () => {
    const file = write({ ignoredSkills: ["alpha", "beta glob"], includeSkills: [] });
    expect(file).not.toBeNull();
    const text = fs.readFileSync(file!, "utf8");
    expect(text).toContain("skills:");
    expect(text).toContain('ignoredSkills: ["alpha", "beta glob"]');
    expect(text).not.toContain("includeSkills");
  });

  it("emits an explicit empty ignore array when the merge contributed", () => {
    const file = write({ ignoredSkills: [], includeSkills: ["rescued"] });
    expect(file).not.toBeNull();
    const text = fs.readFileSync(file!, "utf8");
    expect(text).toContain("ignoredSkills: []");
    expect(text).toContain('includeSkills: ["rescued"]');
  });

  it("rewrites the artifact in place on every write", () => {
    write({ ignoredSkills: ["one"], includeSkills: [] });
    write({ ignoredSkills: ["one", "two"], includeSkills: [] });
    const text = fs.readFileSync(capabilityOverridesOverlayPath(lineageDir), "utf8");
    expect(text).toContain('"two"');
  });
});
