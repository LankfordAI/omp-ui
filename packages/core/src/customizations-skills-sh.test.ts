import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { gitBlobSha } from "./theme-repository";
import {
  fetchSkillsShPage,
  installSkillsShSkill,
  listInstalledLocalSkills,
  MAX_INSPECT_FILE_CHARS,
  parseSkillMarkdown,
  previewSkillsShInstall,
  readSkillsShFile,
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
    expect(preview.installedOrigin).toBeNull();
    expect(preview.files).toHaveLength(2);
    expect(preview.files[0]!.sha).toBe(gitBlobSha(helperSh));
    expect(preview.files[1]!.sha).toBe(gitBlobSha(skillMd));
    expect(preview.frontmatter).toMatchObject({
      name: "Demo Skill",
      description: "Does demo things",
    });
    expect(preview.skillMarkdown).toBe("# Demo\n");
    expect(preview.skillMarkdownTruncated).toBe(false);
    expect(preview.skillMarkdownError).toBeNull();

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

    // Re-previewing after install surfaces installedOrigin and ownedByOmpUi.
    const previewInstalled = await previewSkillsShInstall(
      { repo: "acme/skills", skillId: "demo", scope: { kind: "user" } },
      env,
      fetchImpl,
    );
    expect(previewInstalled.alreadyExists).toBe(true);
    expect(previewInstalled.ownedByOmpUi).toBe(true);
    expect(previewInstalled.installedOrigin).toMatchObject({
      source: "skills.sh",
      repo: "acme/skills",
      skillId: "demo",
      commit: COMMIT_SHA,
    });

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

  it("falls back non-fatally when raw SKILL.md fetch fails during preview", async () => {
    const home = makeTempDir();
    const env = { HOME: home };
    const skillMd = new TextEncoder().encode("# Demo\n");
    const fetchImpl = vi.fn<CustomizationsHttpFetch>(async (url) => {
      if (url.endsWith("/commits/HEAD")) return textResponse(COMMIT_SHA);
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
      return textResponse("upstream outage", 502);
    });

    const preview = await previewSkillsShInstall(
      { repo: "acme/skills", skillId: "demo", scope: { kind: "user" } },
      env,
      fetchImpl,
    );
    expect(preview.commit).toBe(COMMIT_SHA);
    expect(preview.files).toHaveLength(1);
    expect(preview.frontmatter).toBeNull();
    expect(preview.skillMarkdown).toBeNull();
    expect(preview.skillMarkdownTruncated).toBe(false);
    expect(preview.skillMarkdownError).toMatch(/502/);
  });
});

describe("parseSkillMarkdown", () => {
  it("parses multiline YAML description, allowed-tools string/array, and nested metadata", () => {
    const rawStringTools = [
      "---",
      "name: Agent Browser",
      "description: >",
      "  Automates web browsing",
      "  with headless Chromium.",
      "license: MIT",
      "compatibility: Claude Code & omp",
      "allowed-tools: Bash(agent-browser:*) Read, Grep",
      "metadata:",
      "  author: vercel-labs",
      "  version: 1.4",
      "---",
      "",
      "# Agent Browser",
      "",
      "Use this skill to inspect web apps.",
    ].join("\n");

    const parsed = parseSkillMarkdown(rawStringTools, "agent-browser");
    expect(parsed.frontmatter).toEqual({
      name: "Agent Browser",
      description: "Automates web browsing with headless Chromium.",
      license: "MIT",
      version: "1.4",
      author: "vercel-labs",
      compatibility: "Claude Code & omp",
      allowedTools: ["Bash(agent-browser:*)", "Read", "Grep"],
    });
    expect(parsed.body).toBe("# Agent Browser\n\nUse this skill to inspect web apps.");

    const rawArrayTools = [
      "---",
      "name: Array Tools",
      "allowed-tools:",
      "  - Read",
      "  - Bash(git:*)",
      "---",
      "Body text",
    ].join("\n");
    const parsedArr = parseSkillMarkdown(rawArrayTools, "array-tools");
    expect(parsedArr.frontmatter.allowedTools).toEqual(["Read", "Bash(git:*)"]);
    expect(parsedArr.body).toBe("Body text");
  });

  it("falls back safely on malformed YAML with unquoted colons", () => {
    const raw = [
      "---",
      "name: Broken YAML",
      "description: Note: handles unquoted: colons gracefully",
      "license: Apache-2.0",
      "allowed-tools: Bash(npm:*) Read",
      "---",
      "# Heading",
    ].join("\n");

    const parsed = parseSkillMarkdown(raw, "broken");
    expect(parsed.frontmatter).toEqual({
      name: "Broken YAML",
      description: "Note: handles unquoted: colons gracefully",
      license: "Apache-2.0",
      version: null,
      author: null,
      compatibility: null,
      allowedTools: ["Bash(npm:*)", "Read"],
    });
    expect(parsed.body).toBe("# Heading");
  });
});

describe("readSkillsShFile", () => {
  it("returns blob-verified UTF-8 text and detects binary and truncated content", async () => {
    const scriptBytes = new TextEncoder().encode("#!/bin/sh\necho ok\n");
    const binBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]);
    const longText = "x".repeat(MAX_INSPECT_FILE_CHARS + 50);
    const longBytes = new TextEncoder().encode(longText);

    const fetchImpl = vi.fn<CustomizationsHttpFetch>(async (url) => {
      if (url.endsWith("/skills/demo/run.sh")) return bytesResponse(scriptBytes);
      if (url.endsWith("/skills/demo/icon.bin")) return bytesResponse(binBytes);
      if (url.endsWith("/skills/demo/big.txt")) return bytesResponse(longBytes);
      return textResponse("not found", 404);
    });

    const scriptRes = await readSkillsShFile(
      {
        repo: "acme/skills",
        commit: COMMIT_SHA,
        rootPath: "skills/demo",
        relPath: "run.sh",
        expectedSha: gitBlobSha(scriptBytes),
      },
      fetchImpl,
    );
    expect(scriptRes).toEqual({
      relPath: "run.sh",
      size: scriptBytes.length,
      isBinary: false,
      truncated: false,
      text: "#!/bin/sh\necho ok\n",
    });

    const binRes = await readSkillsShFile(
      {
        repo: "acme/skills",
        commit: COMMIT_SHA,
        rootPath: "skills/demo",
        relPath: "icon.bin",
        expectedSha: gitBlobSha(binBytes),
      },
      fetchImpl,
    );
    expect(binRes).toEqual({
      relPath: "icon.bin",
      size: binBytes.length,
      isBinary: true,
      truncated: false,
      text: null,
    });

    const bigRes = await readSkillsShFile(
      {
        repo: "acme/skills",
        commit: COMMIT_SHA,
        rootPath: "skills/demo",
        relPath: "big.txt",
        expectedSha: gitBlobSha(longBytes),
      },
      fetchImpl,
    );
    expect(bigRes.isBinary).toBe(false);
    expect(bigRes.truncated).toBe(true);
    expect(bigRes.text?.length).toBe(MAX_INSPECT_FILE_CHARS);
  });

  it("rejects SHA mismatch and path traversal", async () => {
    const real = new TextEncoder().encode("real");
    const tampered = new TextEncoder().encode("tampered");
    const fetchImpl = vi.fn<CustomizationsHttpFetch>(async () => bytesResponse(tampered));

    await expect(
      readSkillsShFile(
        {
          repo: "acme/skills",
          commit: COMMIT_SHA,
          rootPath: "skills/demo",
          relPath: "run.sh",
          expectedSha: gitBlobSha(real),
        },
        fetchImpl,
      ),
    ).rejects.toThrow(/Integrity check failed/);

    await expect(
      readSkillsShFile(
        {
          repo: "acme/skills",
          commit: COMMIT_SHA,
          rootPath: "skills/demo",
          relPath: "../secret.txt",
          expectedSha: gitBlobSha(real),
        },
        fetchImpl,
      ),
    ).rejects.toThrow(/Unsafe file path/);
  });
});
