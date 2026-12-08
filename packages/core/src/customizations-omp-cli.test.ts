import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OmpConfigRunner } from "./omp-settings";
import {
  discoverPlugins,
  listInstalledPlugins,
  listMarketplaces,
  manageMarketplace,
  runPluginAction,
  runSkillshareAction,
  searchSkillshare,
  validateOmpPluginId,
} from "./customizations-omp-cli";

describe("customizations-omp-cli", () => {
  const tmpDirs: string[] = [];
  function mkTmp(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-omp-cli-"));
    tmpDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    for (const dir of tmpDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  const ctx = { ompPath: "/usr/local/bin/omp", projectCwd: "/tmp/proj" };

  it("validates plugin ids and rejects leading-dash or control-char arguments", async () => {
    expect(validateOmpPluginId("my-plugin@claude-plugins-official")).toBe(
      "my-plugin@claude-plugins-official",
    );
    expect(validateOmpPluginId("simple.plugin")).toBe("simple.plugin");
    expect(() => validateOmpPluginId("-bad")).toThrow();
    expect(() => validateOmpPluginId("a@b@c")).toThrow();
    expect(() => validateOmpPluginId("bad/name")).toThrow();

    const runner = vi.fn<OmpConfigRunner>();
    await expect(
      manageMarketplace(ctx, { action: "add", target: "--evil" }, runner),
    ).rejects.toThrow(/cannot start with "-"/);
    await expect(
      runSkillshareAction(ctx, { action: "install", spec: "foo\nbar" }, runner),
    ).rejects.toThrow(/disallowed control characters/);
    expect(runner).not.toHaveBeenCalled();
  });

  it("lists marketplaces, discovers plugins, and merges upgrade --dry-run info", async () => {
    const runner = vi.fn<OmpConfigRunner>(async (args) => {
      if (args[0] === "plugin" && args[1] === "marketplace" && args[2] === "list") {
        return JSON.stringify([{ name: "claude-plugins-official", source: "anthropics/claude-plugins-official", pluginCount: 12 }]);
      }
      if (args[0] === "plugin" && args[1] === "discover") {
        return JSON.stringify({
          plugins: [
            {
              name: "typescript-lsp",
              marketplace: "claude-plugins-official",
              description: "TS language server",
              category: "languages",
              hasLsp: true,
              tags: ["ts"],
            },
          ],
        });
      }
      if (args[0] === "plugin" && args[1] === "list") {
        return JSON.stringify([
          { name: "typescript-lsp", marketplace: "claude-plugins-official", scope: "user", enabled: true, version: "1.0.0" },
        ]);
      }
      if (args[0] === "plugin" && args[1] === "upgrade" && args[2] === "--dry-run") {
        return JSON.stringify({ updates: [{ id: "typescript-lsp@claude-plugins-official", available: "1.1.0" }] });
      }
      return "[]";
    });

    const mps = await listMarketplaces(ctx, runner);
    expect(mps).toHaveLength(1);
    expect(mps[0]!.name).toBe("claude-plugins-official");

    const catalog = await discoverPlugins(ctx, { marketplace: "claude-plugins-official" }, runner);
    expect(catalog).toHaveLength(1);
    expect(catalog[0]!.id).toBe("typescript-lsp@claude-plugins-official");
    expect(catalog[0]!.hasLsp).toBe(true);

    const installed = await listInstalledPlugins(ctx, runner);
    expect(installed).toHaveLength(1);
    expect(installed[0]!.updateAvailable).toBe("1.1.0");
  });

  it("runs plugin actions with scope, dry-run, and force flags", async () => {
    const runner = vi.fn<OmpConfigRunner>(async () => "Installed ok\n");
    const res = await runPluginAction(
      ctx,
      {
        action: "install",
        pluginId: "demo@official",
        scope: { kind: "project", projectCwd: "/tmp/other" },
        dryRun: true,
        force: true,
      },
      runner,
    );
    expect(res).toEqual({ ok: true, output: "Installed ok", dryRun: true, needsRestart: false });
    expect(runner).toHaveBeenCalledWith(
      ["plugin", "install", "demo@official", "--scope", "project", "--dry-run", "--force"],
      expect.objectContaining({ cwd: "/tmp/other" }),
    );
  });

  it("searches skillshare and surfaces requiresAllowScripts on install", async () => {
    const runner = vi.fn<OmpConfigRunner>(async (args) => {
      if (args[1] === "search") {
        return JSON.stringify([{ id: "acme/foo", name: "foo", description: "desc", downloads: 10 }]);
      }
      throw new Error("Skill contains scripts; pass --allow-scripts to install");
    });

    const found = await searchSkillshare(ctx, { query: "foo" }, runner);
    expect(found.items).toHaveLength(1);
    expect(found.items[0]!.id).toBe("acme/foo");

    const installRes = await runSkillshareAction(ctx, { action: "install", spec: "acme/foo" }, runner);
    expect(installRes.ok).toBe(false);
    expect(installRes.requiresAllowScripts).toBe(true);
  });

  it("parses omp/19.4.4 plain-text marketplace list output and empty state", async () => {
    const runner = vi.fn<OmpConfigRunner>(async () => [
      "Configured Marketplaces:",
      "",
      "  claude-plugins-official  anthropics/claude-plugins-official",
      "  team-tools               https://github.com/acme/team-tools.git",
      "",
    ].join("\n"));

    const mps = await listMarketplaces(ctx, runner);
    expect(runner).toHaveBeenCalledWith(["plugin", "marketplace", "list"], expect.any(Object));
    expect(mps).toEqual([
      { name: "claude-plugins-official", source: "anthropics/claude-plugins-official", pluginCount: null },
      { name: "team-tools", source: "https://github.com/acme/team-tools.git", pluginCount: null },
    ]);

    const emptyRunner = vi.fn<OmpConfigRunner>(async () => "No marketplaces configured.\n");
    expect(await listMarketplaces(ctx, emptyRunner)).toEqual([]);
  });

  it("reads marketplaces.json and cached catalogs from disk with full metadata", async () => {
    const homeDir = mkTmp();
    const ompRoot = path.join(homeDir, ".omp");
    const cacheDir = path.join(ompRoot, "plugins", "cache", "marketplaces", "claude-plugins-official");
    fs.mkdirSync(cacheDir, { recursive: true });

    const catalogPath = path.join(cacheDir, "marketplace.json");
    fs.writeFileSync(
      catalogPath,
      JSON.stringify({
        plugins: [
          {
            name: "typescript-lsp",
            description: "TypeScript language server",
            category: "development",
            author: { name: "Anthropic", email: "support@anthropic.com" },
            version: "1.2.0",
            homepage: "https://example.com/ts",
            source: "./plugins/typescript-lsp",
            lspServers: { typescript: { command: "typescript-language-server" } },
            keywords: ["typescript", "lsp"],
          },
          {
            name: "github",
            description: "GitHub integration",
            category: "productivity",
            author: "GitHub",
            source: "./external_plugins/github",
            tags: ["git", "pr"],
          },
        ],
      }),
    );

    fs.writeFileSync(
      path.join(ompRoot, "marketplaces.json"),
      JSON.stringify({
        version: 1,
        marketplaces: [
          {
            name: "claude-plugins-official",
            sourceUri: "anthropics/claude-plugins-official",
            sourceType: "github",
            catalogPath: "~/.omp/plugins/cache/marketplaces/claude-plugins-official/marketplace.json",
          },
          {
            name: "broken-cache",
            sourceUri: "acme/broken",
            sourceType: "github",
            catalogPath: path.join(ompRoot, "missing-catalog.json"),
          },
        ],
      }),
    );

    const diskCtx = {
      ompPath: null, // proves disk path does not require spawning omp
      env: { HOME: homeDir, USERPROFILE: homeDir },
    };

    const mps = await listMarketplaces(diskCtx);
    expect(mps).toEqual([
      { name: "claude-plugins-official", source: "anthropics/claude-plugins-official", pluginCount: 2 },
      { name: "broken-cache", source: "acme/broken", pluginCount: null },
    ]);

    const all = await discoverPlugins(diskCtx);
    expect(all).toHaveLength(2);
    expect(all[0]).toEqual({
      id: "typescript-lsp@claude-plugins-official",
      name: "typescript-lsp",
      displayName: "typescript-lsp",
      marketplace: "claude-plugins-official",
      description: "TypeScript language server",
      category: "development",
      author: "Anthropic",
      version: "1.2.0",
      homepage: "https://example.com/ts",
      bundledKind: "plugins",
      hasLsp: true,
      tags: ["typescript", "lsp"],
    });
    expect(all[1]!.bundledKind).toBe("external_plugins");
    expect(all[1]!.hasLsp).toBe(false);

    const filteredByMp = await discoverPlugins(diskCtx, { marketplace: "broken-cache" });
    expect(filteredByMp).toEqual([]);

    const filteredByQuery = await discoverPlugins(diskCtx, { query: "lsp" });
    expect(filteredByQuery.map((p) => p.name)).toEqual(["typescript-lsp"]);
  });

  it("uses positional marketplace arg and parses omp/19.4.4 plain-text discover fallback", async () => {
    const runner = vi.fn<OmpConfigRunner>(async () => [
      "Available plugins in claude-plugins-official:",
      "",
      "  code-review@1.0.0",
      "    Automated code review helper",
      "  security-audit",
      "    Static security checks",
      "",
    ].join("\n"));

    const entries = await discoverPlugins(
      ctx,
      { marketplace: "claude-plugins-official", query: "review" },
      runner,
    );
    // Never passes unsupported --marketplace flag or query positional arg.
    expect(runner).toHaveBeenCalledWith(
      ["plugin", "discover", "claude-plugins-official"],
      expect.any(Object),
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      id: "code-review@claude-plugins-official",
      name: "code-review",
      marketplace: "claude-plugins-official",
      version: "1.0.0",
      description: "Automated code review helper",
    });
  });

  it("parses omp/19.4.4 plugin list --json ({ npm, marketplace }) and plain-text upgrade --dry-run", async () => {
    const runner = vi.fn<OmpConfigRunner>(async (args) => {
      if (args[1] === "list") {
        return JSON.stringify({
          npm: [{ name: "omp-extra", version: "0.4.0", enabled: true }],
          marketplace: [
            {
              id: "code-review@claude-plugins-official",
              scope: "user",
              entries: [
                {
                  scope: "user",
                  installPath: "/home/u/.omp/plugins/code-review",
                  version: "1.0.0",
                  enabled: true,
                },
              ],
            },
            {
              id: "code-review@claude-plugins-official",
              scope: "project",
              entries: [
                {
                  scope: "project",
                  installPath: "/tmp/proj/.omp/plugins/code-review",
                  version: "1.1.0",
                  enabled: false,
                },
              ],
            },
          ],
        });
      }
      return [
        "[dry-run] Would upgrade code-review@claude-plugins-official (user): 1.0.0 -> 1.2.0",
        "[dry-run] Would upgrade code-review@claude-plugins-official (project): 1.1.0 -> 1.2.5",
      ].join("\n");
    });

    const installed = await listInstalledPlugins(ctx, runner);
    expect(runner).toHaveBeenNthCalledWith(1, ["plugin", "list", "--json"], expect.any(Object));
    expect(runner).toHaveBeenNthCalledWith(2, ["plugin", "upgrade", "--dry-run"], expect.any(Object));
    expect(installed).toEqual([
      {
        id: "code-review@claude-plugins-official",
        name: "code-review",
        marketplace: "claude-plugins-official",
        scope: "user",
        enabled: true,
        version: "1.0.0",
        updateAvailable: "1.2.0",
      },
      {
        id: "code-review@claude-plugins-official",
        name: "code-review",
        marketplace: "claude-plugins-official",
        scope: "project",
        enabled: false,
        version: "1.1.0",
        updateAvailable: "1.2.5",
      },
      {
        id: "omp-extra",
        name: "omp-extra",
        marketplace: "",
        scope: "user",
        enabled: true,
        version: "0.4.0",
        updateAvailable: null,
      },
    ]);
  });

  it("parses omp/19.4.4 skill search { hits } and uses --yes and -g on skill actions", async () => {
    const runner = vi.fn<OmpConfigRunner>(async (args) => {
      if (args[1] === "search") {
        return JSON.stringify({
          hits: [
            {
              scope: "acme",
              name: "git-helper",
              version: "2.1.0",
              description: "Git workflow helpers",
              weeklyDownloads: 420,
              publisher: { username: "alice" },
            },
          ],
          page: 1,
          perPage: 20,
          total: 1,
        });
      }
      if (args[1] === "install" && !args.includes("--yes")) {
        throw new Error(
          "Skill @acme/git-helper ships scripts:\n  scripts/setup.sh\nRefusing to install scripts without confirmation; re-run with --yes to allow them.",
        );
      }
      return "Installed @acme/git-helper\n";
    });

    const found = await searchSkillshare(ctx, { query: "git" }, runner);
    expect(found.items).toEqual([
      {
        id: "@acme/git-helper",
        name: "git-helper",
        description: "Git workflow helpers",
        downloads: 420,
        author: "alice",
        version: "2.1.0",
        homepage: null,
      },
    ]);

    const blocked = await runSkillshareAction(
      ctx,
      { action: "install", spec: "@acme/git-helper", scope: { kind: "user" } },
      runner,
    );
    expect(blocked.ok).toBe(false);
    expect(blocked.requiresAllowScripts).toBe(true);
    expect(runner).toHaveBeenCalledWith(
      ["skill", "install", "@acme/git-helper", "-g"],
      expect.any(Object),
    );

    const confirmed = await runSkillshareAction(
      ctx,
      { action: "install", spec: "@acme/git-helper", scope: { kind: "user" }, allowScripts: true },
      runner,
    );
    expect(confirmed).toEqual({ ok: true, output: "Installed @acme/git-helper" });
    expect(runner).toHaveBeenCalledWith(
      ["skill", "install", "@acme/git-helper", "-g", "--yes"],
      expect.any(Object),
    );

    await runSkillshareAction(
      ctx,
      {
        action: "update",
        spec: "@acme/git-helper",
        scope: { kind: "project", projectCwd: "/tmp/proj" },
        allowScripts: true,
      },
      runner,
    );
    expect(runner).toHaveBeenCalledWith(
      ["skill", "update", "@acme/git-helper", "--yes"],
      expect.objectContaining({ cwd: "/tmp/proj" }),
    );
  });

  it("does not leak project-scoped dry-run upgrades onto a user-scoped install of the same plugin", async () => {
    const runner = vi.fn<OmpConfigRunner>(async (args) => {
      if (args[1] === "list") {
        return JSON.stringify({
          npm: [],
          marketplace: [
            {
              id: "code-review@claude-plugins-official",
              scope: "user",
              entries: [{ scope: "user", version: "1.2.5", enabled: true }],
            },
            {
              id: "code-review@claude-plugins-official",
              scope: "project",
              entries: [{ scope: "project", version: "1.1.0", enabled: true }],
            },
          ],
        });
      }
      return "[dry-run] Would upgrade code-review@claude-plugins-official (project): 1.1.0 -> 1.2.5\n";
    });

    const installed = await listInstalledPlugins(ctx, runner);
    expect(installed.find((p) => p.scope === "user")?.updateAvailable).toBeNull();
    expect(installed.find((p) => p.scope === "project")?.updateAvailable).toBe("1.2.5");
  });
});
