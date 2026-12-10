import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  mcpPreferencesOverlayPath,
  resolveMcpDisabledExtensions,
  writeMcpPreferencesOverlay,
} from "./mcp-preferences-overlay";

const tmpDirs: string[] = [];

function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-mcp-pref-overlay-"));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("mcp-preferences-overlay", () => {
  it("returns null overlay and removes stale file when no preferences disable servers", () => {
    const root = makeTmpDir();
    const agentDir = path.join(root, "agent");
    const lineageDir = path.join(root, "lineage");
    fs.mkdirSync(agentDir, { recursive: true });
    fs.mkdirSync(lineageDir, { recursive: true });
    fs.writeFileSync(
      path.join(agentDir, "config.yml"),
      "disabledExtensions:\n  - mcp:from-base\n  - ext:other\n",
    );
    const stalePath = mcpPreferencesOverlayPath(lineageDir);
    fs.writeFileSync(stalePath, "disabledExtensions: [\"mcp:stale\"]\n");

    const result = writeMcpPreferencesOverlay(lineageDir, null, [], null, {
      env: { PI_CODING_AGENT_DIR: agentDir },
    });

    expect(result.path).toBeNull();
    expect(result.failedClosed).toBe(false);
    expect([...result.effectiveDisabledMcp]).toEqual(["from-base"]);
    expect(fs.existsSync(stalePath)).toBe(false);
  });

  it("merges base disabledExtensions with preference-disabled MCP servers and writes overlay", () => {
    const root = makeTmpDir();
    const agentDir = path.join(root, "agent");
    const projectDir = path.join(root, "project");
    const lineageDir = path.join(root, "lineage");
    fs.mkdirSync(agentDir, { recursive: true });
    fs.mkdirSync(path.join(projectDir, ".omp"), { recursive: true });
    fs.writeFileSync(
      path.join(agentDir, "config.yml"),
      "disabledExtensions:\n  - ext:global-only\n",
    );
    fs.writeFileSync(
      path.join(projectDir, ".omp", "config.yml"),
      "disabledExtensions:\n  - ext:keep-me\n  - mcp:base-mcp\n",
    );

    const result = writeMcpPreferencesOverlay(
      lineageDir,
      projectDir,
      ["alpha", "beta"],
      { beta: true, gamma: false },
      { env: { PI_CODING_AGENT_DIR: agentDir } },
    );

    expect(result.failedClosed).toBe(false);
    expect(result.path).toBe(mcpPreferencesOverlayPath(lineageDir));
    expect([...result.effectiveDisabledMcp].sort()).toEqual(["alpha", "base-mcp", "gamma"]);
    expect(fs.readFileSync(result.path!, "utf8")).toBe(
      'disabledExtensions: ["ext:keep-me", "mcp:alpha", "mcp:base-mcp", "mcp:gamma"]\n',
    );
  });

  it("fails closed when base config is unreadable/malformed and preferences want to disable servers", () => {
    const root = makeTmpDir();
    const agentDir = path.join(root, "agent");
    const lineageDir = path.join(root, "lineage");
    fs.mkdirSync(agentDir, { recursive: true });
    fs.mkdirSync(lineageDir, { recursive: true });
    fs.writeFileSync(path.join(agentDir, "config.yml"), "disabledExtensions: not-an-array\n");
    const stalePath = mcpPreferencesOverlayPath(lineageDir);
    fs.writeFileSync(stalePath, "disabledExtensions: [\"mcp:stale\"]\n");

    const res = resolveMcpDisabledExtensions(null, ["alpha"], null, {
      PI_CODING_AGENT_DIR: agentDir,
    });
    expect(res.ok).toBe(false);

    const warn = vi.fn();
    const writeRes = writeMcpPreferencesOverlay(lineageDir, null, ["alpha"], null, {
      env: { PI_CODING_AGENT_DIR: agentDir },
      warn,
    });
    expect(writeRes.failedClosed).toBe(true);
    expect(writeRes.path).toBeNull();
    expect(writeRes.effectiveDisabledMcp.size).toBe(0);
    expect(fs.existsSync(stalePath)).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("under union semantics (>= 19.4.11) writes only preference entries and honours enabledExtensions (#1688)", () => {
    const root = makeTmpDir();
    const agentDir = path.join(root, "agent");
    const projectDir = path.join(root, "project");
    const lineageDir = path.join(root, "lineage");
    fs.mkdirSync(agentDir, { recursive: true });
    fs.mkdirSync(path.join(projectDir, ".omp"), { recursive: true });
    fs.mkdirSync(lineageDir, { recursive: true });
    fs.writeFileSync(
      path.join(agentDir, "config.yml"),
      "disabledExtensions:\n  - ext:global-only\n  - mcp:kept-on\n",
    );
    fs.writeFileSync(
      path.join(projectDir, ".omp", "config.yml"),
      "disabledExtensions:\n  - mcp:beta\nenabledExtensions:\n  - mcp:kept-on\n",
    );

    const result = writeMcpPreferencesOverlay(lineageDir, projectDir, ["alpha", "kept-on"], null, {
      env: { PI_CODING_AGENT_DIR: agentDir },
      ompVersion: "19.4.11",
    });

    expect(result.failedClosed).toBe(false);
    // The overlay carries base ∪ preferences as a whole array, which is correct
    // under add semantics too (a set union of what is already below), except
    // that `kept-on` — rescued by the project layer's enabledExtensions — never
    // re-enters the base list, and it is dropped from the effective set: omp's
    // subtraction outranks the overlay entry, so it is never actually off.
    expect(fs.readFileSync(result.path!, "utf8")).toBe(
      'disabledExtensions: ["ext:global-only", "mcp:alpha", "mcp:beta", "mcp:kept-on"]\n',
    );
    expect([...result.effectiveDisabledMcp].sort()).toEqual(["alpha", "beta"]);
  });

  it("lets an empty project disabledExtensions clear the global layer under union semantics (#1688)", () => {
    const root = makeTmpDir();
    const agentDir = path.join(root, "agent");
    const projectDir = path.join(root, "project");
    const lineageDir = path.join(root, "lineage");
    fs.mkdirSync(agentDir, { recursive: true });
    fs.mkdirSync(path.join(projectDir, ".omp"), { recursive: true });
    fs.mkdirSync(lineageDir, { recursive: true });
    fs.writeFileSync(
      path.join(agentDir, "config.yml"),
      "disabledExtensions:\n  - mcp:cleared\n",
    );
    fs.writeFileSync(path.join(projectDir, ".omp", "config.yml"), "disabledExtensions: []\n");

    const res = resolveMcpDisabledExtensions(projectDir, ["alpha"], null, {
      PI_CODING_AGENT_DIR: agentDir,
    }, "19.4.11");
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    // The cleared global entry must NOT be re-added through the overlay array.
    expect(res.disabledExtensions).toEqual(["mcp:alpha"]);
    expect([...res.effectiveDisabledMcp]).toEqual(["alpha"]);
  });

  it("keeps whole-array replace behaviour for older binaries", () => {
    const root = makeTmpDir();
    const agentDir = path.join(root, "agent");
    const lineageDir = path.join(root, "lineage");
    fs.mkdirSync(agentDir, { recursive: true });
    fs.mkdirSync(lineageDir, { recursive: true });
    fs.writeFileSync(
      path.join(agentDir, "config.yml"),
      "disabledExtensions:\n  - ext:global-only\n",
    );

    const result = writeMcpPreferencesOverlay(lineageDir, null, ["alpha"], null, {
      env: { PI_CODING_AGENT_DIR: agentDir },
      ompVersion: "19.4.10",
    });
    expect(fs.readFileSync(result.path!, "utf8")).toBe(
      'disabledExtensions: ["ext:global-only", "mcp:alpha"]\n',
    );
  });
});

