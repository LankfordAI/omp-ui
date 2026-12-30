import { describe, expect, it } from "vitest";
import {
  RETIRED_SKILL_GATE_KEYS,
  RETIRED_SKILL_GATE_KEYS_OMP_VERSION,
  SKILL_GATE_KEYS,
  SKILLS_SETTING_KEYS,
  SKILL_SOURCES,
  TOOL_SETTING_KEYS,
} from "./omp-capability-keys";
import { readInstalledOmpVersion } from "./omp-update";
import { compareVersions } from "./semver";

/**
 * Drift guards for the version-pinned mirror tables (issue #383, plan D4):
 * the tables must agree with each other statically, and with the live binary
 * whenever one is installed. A silent rename in omp has to fail HERE, loudly,
 * not surface as a missing row in a settings dialog.
 */

function assertPublishedKeys(published: ReadonlySet<string>, version: string | null): void {
  for (const key of [...TOOL_SETTING_KEYS, ...SKILLS_SETTING_KEYS]) {
    // Added in 18.17. Only a known older binary may omit this key; an
    // unavailable version must not hide drift in a current binary.
    if (key === "skills.manualSkills" && version !== null && compareVersions(version, "18.17.0") < 0) continue;
    // Added in 19.4.1 (issue #1511): only a known older binary may omit the
    // gitlab tool gate; an unavailable version must not hide drift either.
    if (key === "gitlab.enabled" && version !== null && compareVersions(version, "19.4.1") < 0) continue;
    // Added in 19.9.0 (issue #1989, #2002): only a known older binary may omit
    // the media tool gate; an unavailable version must not hide drift either.
    if (key === "media.enabled" && version !== null && compareVersions(version, "19.9.0") < 0) continue;
    // Retired in 19.3.0 (issue #1463): only a known newer binary may omit
    // these keys; an unavailable version must not hide drift either.
    if (RETIRED_SKILL_GATE_KEYS[key] === true && version !== null && compareVersions(version, RETIRED_SKILL_GATE_KEYS_OMP_VERSION) >= 0) continue;
    expect(published.has(key), `omp no longer publishes ${key}`).toBe(true);
  }
}

describe("the mirror tables agree with their contract", () => {
  it("every gate key is an allowlisted settings key", () => {
    for (const key of SKILL_GATE_KEYS) expect(SKILLS_SETTING_KEYS).toContain(key);
    for (const spec of SKILL_SOURCES) {
      if (spec.gateKey !== null) expect(SKILL_GATE_KEYS).toContain(spec.gateKey);
    }
  });

  it.each([
    ["omp/18.1.10\n", true],
    ["omp/18.16.99\n", true],
    ["omp/18.17.0\n", false],
    ["omp/18.17.1\n", false],
    ["omp/18.18.0\n", false],
    ["omp/19.0.0\n", false],
    ["omp/development\n", false],
    ["unrecognized version output", false],
    [null, false],
  ])("manualSkills parity exemption for version output %s is %s", async (output, exempt) => {
    const version = await readInstalledOmpVersion("/bin/omp", async () => {
      if (output === null) throw new Error("version unavailable");
      return output;
    });
    const published = new Set<string>([...TOOL_SETTING_KEYS, ...SKILLS_SETTING_KEYS]);
    published.delete("skills.manualSkills");
    if (exempt) {
      expect(() => assertPublishedKeys(published, version)).not.toThrow();
    } else {
      expect(() => assertPublishedKeys(published, version)).toThrow("omp no longer publishes skills.manualSkills");
    }
  });

  it.each([
    ["omp/19.4.0\n", true],
    ["omp/19.4.0+dirty\n", true],
    ["omp/19.4.1\n", false],
    ["omp/19.5.0\n", false],
    ["omp/development\n", false],
    [null, false],
  ])("gitlab.enabled parity exemption for version output %s is %s", async (output, exempt) => {
    const version = await readInstalledOmpVersion("/bin/omp", async () => {
      if (output === null) throw new Error("version unavailable");
      return output;
    });
    const published = new Set<string>([...TOOL_SETTING_KEYS, ...SKILLS_SETTING_KEYS]);
    published.delete("gitlab.enabled");
    if (exempt) {
      expect(() => assertPublishedKeys(published, version)).not.toThrow();
    } else {
      expect(() => assertPublishedKeys(published, version)).toThrow("omp no longer publishes gitlab.enabled");
    }
  });

  it.each([
    ["omp/19.8.16\n", true],
    ["omp/19.8.16+dirty\n", true],
    ["omp/19.9.0\n", false],
    ["omp/19.10.0\n", false],
    ["omp/development\n", false],
    [null, false],
  ])("media.enabled parity exemption for version output %s is %s", async (output, exempt) => {
    const version = await readInstalledOmpVersion("/bin/omp", async () => {
      if (output === null) throw new Error("version unavailable");
      return output;
    });
    const published = new Set<string>([...TOOL_SETTING_KEYS, ...SKILLS_SETTING_KEYS]);
    published.delete("media.enabled");
    if (exempt) {
      expect(() => assertPublishedKeys(published, version)).not.toThrow();
    } else {
      expect(() => assertPublishedKeys(published, version)).toThrow("omp no longer publishes media.enabled");
    }
  });

  it.each([
    ["omp/19.2.1\n", false],
    ["omp/19.2.9\n", false],
    ["omp/19.3.0\n", true],
    ["omp/19.4.0\n", true],
    ["omp/development\n", false],
    [null, false],
  ])("retired-gate parity exemption for version output %s is %s", async (output, exempt) => {
    const version = await readInstalledOmpVersion("/bin/omp", async () => {
      if (output === null) throw new Error("version unavailable");
      return output;
    });
    const published = new Set<string>([...TOOL_SETTING_KEYS, ...SKILLS_SETTING_KEYS]);
    for (const key of Object.keys(RETIRED_SKILL_GATE_KEYS)) published.delete(key);
    if (exempt) {
      expect(() => assertPublishedKeys(published, version)).not.toThrow();
    } else {
      expect(() => assertPublishedKeys(published, version)).toThrow("omp no longer publishes skills.enableCodexUser");
    }
  });

  it.each(["18.16.0", "18.17.0", null])("still checks all other keys with version %s", (version) => {
    const published = new Set<string>([...TOOL_SETTING_KEYS, ...SKILLS_SETTING_KEYS]);
    published.delete("skills.enabled");
    expect(() => assertPublishedKeys(published, version)).toThrow("omp no longer publishes skills.enabled");
  });

  it("parity with the live omp binary — skipped when there is none", async () => {
    const { execFile } = await import("node:child_process");
    const { resolveOmpBinary } = await import("./paths");
    const ompPath = resolveOmpBinary();
    if (ompPath === null) return;
    const stdout = await new Promise<string>((resolve, reject) => {
      execFile(ompPath, ["config", "list", "--json"], { timeout: 15_000, maxBuffer: 4 * 1024 * 1024 }, (err, out) =>
        err ? reject(err) : resolve(out),
      );
    }).catch(() => null);
    if (stdout === null) return;
    const published = new Set(Object.keys(JSON.parse(stdout) as Record<string, unknown>));
    assertPublishedKeys(published, await readInstalledOmpVersion(ompPath));
  }, 30_000);
});
