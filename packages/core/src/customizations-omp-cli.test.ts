import { describe, expect, it, vi } from "vitest";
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
});
