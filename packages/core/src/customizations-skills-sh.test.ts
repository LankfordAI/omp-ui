import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { gitBlobSha } from "./theme-repository";
import {
  fetchSkillsShPage,
  installSkillsShSkill,
  listInstalledLocalSkills,
  previewSkillsShInstall,
  removeLocalSkill,
} from "./customizations-skills-sh";
import type { CustomizationsHttpFetch, CustomizationsHttpResponse } from "./customizations-http";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-skills-sh-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function bytesResponse(bytes: Uint8Array, status = 200): CustomizationsHttpResponse {
  let sent = false;
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    body: {
      getReader: () => ({
        read: async () => {
          if (sent) return { done: true as const, value: undefined };
          sent = true;
          return { done: false as const, value: bytes };
        },
        cancel: async () => {},
      }) as unknown as ReadableStreamDefaultReader<Uint8Array>,
    },
  };
}

function textResponse(text: string, status = 200): CustomizationsHttpResponse {
  return bytesResponse(new TextEncoder().encode(text), status);
}

const COMMIT_SHA = "a".repeat(40);

describe("fetchSkillsShPage", () => {
  it("queries search endpoint when search is non-empty", async () => {
    const fetchImpl = vi.fn<CustomizationsHttpFetch>(async () =>
      textResponse(
        JSON.stringify({
          skills: [
            { id: "owner/repo/my-skill", source: "owner/repo", skillId: "my-skill", name: "My Skill", installs: 42 },
            { id: "bad/x", source: "not a repo", skillId: "x", name: "X", installs: 1 },
          ],
        }),
      ),
    );

    const page = await fetchSkillsShPage({ search: "my", limit: 10 }, fetchImpl);
    expect(page.feed).toBe("search");
    expect(page.hasMore).toBe(false);
    expect(page.skills).toHaveLength(2);
    expect(page.skills[0]!.installableViaGithub).toBe(true);
    expect(page.skills[1]!.installableViaGithub).toBe(false);
  });
});

describe("previewSkillsShInstall / installSkillsShSkill / removeLocalSkill", () => {
  it("previews, installs with verified blob SHA, lists, and removes an omp-ui-owned skill", async () => {
    const home = makeTempDir();
    const env = { HOME: home };
    const skillMd = new TextEncoder().encode("---\nname: Demo Skill\ndescription: Does demo things\n---\n# Demo\n");
    const helperSh = new TextEncoder().encode("#!/bin/sh\necho hi\n");

    const fetchImpl = vi.fn<CustomizationsHttpFetch>(async (url) => {
      if (url.endsWith("/commits/HEAD")) return textResponse(`${COMMIT_SHA}\n`);
      if (url.includes("/git/trees/")) {
        return textResponse(
          JSON.stringify({
            truncated: false,
            tree: [
              {
                path: "skills/demo/SKILL.md",
                mode: "100644",
                type: "blob",
                sha: gitBlobSha(skillMd),
                size: skillMd.length,
              },
              {
                path: "skills/demo/run.sh",
                mode: "100755",
                type: "blob",
                sha: gitBlobSha(helperSh),
                size: helperSh.length,
              },
            ],
          }),
        );
      }
      if (url.endsWith("/skills/demo/SKILL.md")) return bytesResponse(skillMd);
      if (url.endsWith("/skills/demo/run.sh")) return bytesResponse(helperSh);
      return textResponse("not found", 404);
    });

    const preview = await previewSkillsShInstall(
      { repo: "acme/skills", skillId: "demo", scope: { kind: "user" } },
      env,
      fetchImpl,
    );
    expect(preview.commit).toBe(COMMIT_SHA);
    expect(preview.hasScripts).toBe(true);
    expect(preview.alreadyExists).toBe(false);
    expect(preview.files).toHaveLength(2);

    const installed = await installSkillsShSkill(
      { repo: "acme/skills", skillId: "demo", commit: COMMIT_SHA, scope: { kind: "user" } },
      env,
      fetchImpl,
      () => 1_700_000_000_000,
    );
    expect(installed.name).toBe("Demo Skill");
    expect(installed.description).toBe("Does demo things");
    expect(installed.origin?.commit).toBe(COMMIT_SHA);

    const listed = listInstalledLocalSkills(null, env);
    expect(listed).toHaveLength(1);
    expect(listed[0]!.skillId).toBe("demo");

    removeLocalSkill({ skillId: "demo", scope: { kind: "user" } }, env);
    expect(listInstalledLocalSkills(null, env)).toHaveLength(0);
  });

  it("refuses blob SHA mismatch during install", async () => {
    const home = makeTempDir();
    const env = { HOME: home };
    const skillMd = new TextEncoder().encode("# Real\n");
    const tampered = new TextEncoder().encode("# Tampered\n");

    const fetchImpl = vi.fn<CustomizationsHttpFetch>(async (url) => {
      if (url.includes("/git/trees/")) {
        return textResponse(
          JSON.stringify({
            truncated: false,
            tree: [
              {
                path: "skills/demo/SKILL.md",
                mode: "100644",
                type: "blob",
                sha: gitBlobSha(skillMd),
                size: skillMd.length,
              },
            ],
          }),
        );
      }
      return bytesResponse(tampered);
    });

    await expect(
      installSkillsShSkill(
        { repo: "acme/skills", skillId: "demo", commit: COMMIT_SHA, scope: { kind: "user" } },
        env,
        fetchImpl,
      ),
    ).rejects.toThrow(/Integrity check failed/);
  });

  it("refuses symlinks in git tree and protects hand-written skills from removal", async () => {
    const home = makeTempDir();
    const env = { HOME: home };
    const fetchImpl = vi.fn<CustomizationsHttpFetch>(async (url) => {
      if (url.endsWith("/commits/HEAD")) return textResponse(COMMIT_SHA);
      return textResponse(
        JSON.stringify({
          truncated: false,
          tree: [
            { path: "skills/demo/SKILL.md", mode: "100644", type: "blob", sha: "b".repeat(40), size: 10 },
            { path: "skills/demo/link", mode: "120000", type: "blob", sha: "c".repeat(40), size: 5 },
          ],
        }),
      );
    });

    await expect(
      previewSkillsShInstall({ repo: "acme/skills", skillId: "demo", scope: { kind: "user" } }, env, fetchImpl),
    ).rejects.toThrow(/symlinks are not allowed/);

    const manualDir = path.join(home, ".agents", "skills", "manual");
    fs.mkdirSync(manualDir, { recursive: true });
    fs.writeFileSync(path.join(manualDir, "SKILL.md"), "# Hand-written\n");
    expect(() => removeLocalSkill({ skillId: "manual", scope: { kind: "user" } }, env)).toThrow(
      /not installed by omp-ui/,
    );
  });
});
