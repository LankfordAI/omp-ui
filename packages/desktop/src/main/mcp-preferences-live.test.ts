import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import {
  CAPABILITIES_STATUS_KEY,
  RpcClient,
  capabilitiesMessage,
  normalizeControlFrame,
  parseCapabilitySnapshot,
  resolveOmpBinary,
  writeCapabilitiesExtension,
  writeMcpPreferencesOverlay,
  type CapabilitySnapshot,
  type RpcFrame,
} from "@omp-ui/core";
import { writeInertLiveModel } from "./test/live-model";

/**
 * Live proof for the MCP preferences overlay (issue #1567) against the real
 * installed `omp` binary: verifies that `writeMcpPreferencesOverlay` emits a
 * `--config` YAML overlay whose `disabledExtensions: ["mcp:<name>"]` actually
 * prevents `omp` from loading the disabled MCP server's tools, while leaving
 * non-disabled MCP servers intact.
 */

const ompPath = resolveOmpBinary();

/** Minimal stdio MCP server that exposes one tool `ping` without external deps. */
const FAKE_MCP_SERVER = `
const readline = require("node:readline");
const rl = readline.createInterface({ input: process.stdin });
function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\\n");
}
rl.on("line", (line) => {
  if (!line.trim()) return;
  let req;
  try { req = JSON.parse(line); } catch { return; }
  if (req.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: req.id,
      result: {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "fake-mcp", version: "1.0.0" },
      },
    });
  } else if (req.method === "tools/list") {
    const toolName = process.argv[2] || "ping";
    send({
      jsonrpc: "2.0",
      id: req.id,
      result: {
        tools: [{ name: toolName, description: "Ping tool", inputSchema: { type: "object", properties: {} } }],
      },
    });
  }
});
`;

async function probeCapabilities(
  cwd: string,
  lineageDir: string,
  model: string,
  configOverlays: string[],
  waitForServers: readonly string[] = [],
): Promise<CapabilitySnapshot> {
  const extPath = writeCapabilitiesExtension(lineageDir);
  const { promise, resolve, reject } = Promise.withResolvers<CapabilitySnapshot>();
  let settled = false;
  let latest: CapabilitySnapshot | null = null;
  let client: RpcClient | null = null;

  const finish = (err: Error | null, snap?: CapabilitySnapshot): void => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    client?.kill();
    if (err !== null) reject(err);
    else resolve(snap!);
  };

  const timer = setTimeout(() => {
    if (latest !== null) finish(null, latest);
    else finish(new Error("timed out waiting for capability snapshot"));
  }, 15_000);

  client = new RpcClient({
    model,
    cwd,
    spawnProcess: (bin, args, env) => {
      const proc = spawn(bin, args, {
        cwd,
        env: { ...env, HOME: lineageDir, PI_CODING_AGENT_DIR: path.join(lineageDir, ".omp", "agent") },
        stdio: "pipe",
        windowsHide: true,
      });
      return {
        stdin: proc.stdin,
        stdout: proc.stdout,
        stderr: proc.stderr,
        kill: (signal) => void proc.kill(signal),
        onExit: (cb) => proc.on("exit", (code) => cb(code)),
        onSpawnError: (cb) => proc.on("error", cb),
      };
    },
    lineageDir,
    ompPath: ompPath!,
    extensions: [extPath],
    configOverlays,
    initialCommands: [{ type: "prompt", message: capabilitiesMessage() }],
    onFrame: (raw: RpcFrame) => {
      const control = normalizeControlFrame(raw);
      if (
        control?.kind === "ext_request" &&
        control.method === "setStatus" &&
        control.frame.statusKey === CAPABILITIES_STATUS_KEY
      ) {
        const parsed = parseCapabilitySnapshot(
          typeof control.frame.statusText === "string" ? control.frame.statusText : undefined,
        );
        if (parsed === null || parsed.tools.status !== "available") return;
        latest = parsed;
        const servers = new Set(
          parsed.tools.items.map((t) => t.mcpServerName).filter((s): s is string => typeof s === "string"),
        );
        if (waitForServers.every((srv) => servers.has(srv))) {
          finish(null, parsed);
        }
      }
    },
    onExit: (code) =>
      latest !== null
        ? finish(null, latest)
        : finish(new Error(`omp exited before reporting capabilities (code ${code ?? "null"})`)),
    onError: (msg) => finish(new Error(`omp error: ${msg}`)),
  });

  return promise;
}

const cleanupDirs: string[] = [];
afterEach(() => {
  for (const dir of cleanupDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe.skipIf(ompPath === null)("MCP preferences overlay on the real runtime (issue #1567)", () => {
  it(
    "enforces all 4 global/project MCP preference combinations against the real runtime",
    async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-mcp-live-"));
      cleanupDirs.push(root);

      const serverScript = path.join(root, "fake-mcp.cjs");
      fs.writeFileSync(serverScript, FAKE_MCP_SERVER, "utf8");

      const projectDir = path.join(root, "project");
      fs.mkdirSync(path.join(projectDir, ".omp"), { recursive: true });
      fs.writeFileSync(
        path.join(projectDir, ".omp", "mcp.json"),
        JSON.stringify({
          mcpServers: {
            alpha: { command: process.execPath, args: [serverScript, "alpha_ping"] },
            beta: { command: process.execPath, args: [serverScript, "beta_ping"] },
          },
        }),
        "utf8",
      );

      const runCase = async (
        label: string,
        globalDisabled: readonly string[],
        projectOverrides: Record<string, boolean> | null,
        waitForServers: readonly string[],
      ): Promise<Set<string>> => {
        const lineage = path.join(root, `lineage-${label}`);
        fs.mkdirSync(lineage, { recursive: true });
        const model = writeInertLiveModel(lineage);
        const overlay = writeMcpPreferencesOverlay(lineage, projectDir, globalDisabled, projectOverrides);
        const overlays = overlay.path !== null ? [overlay.path] : [];
        const snap = await probeCapabilities(projectDir, lineage, model, overlays, waitForServers);
        expect(snap.tools.status).toBe("available");
        return snap.tools.status === "available"
          ? new Set(snap.tools.items.map((t) => t.mcpServerName).filter((s): s is string => typeof s === "string"))
          : new Set();
      };

      // (d1) Project Default + Global Enabled -> both alpha and beta load.
      const defaultGlobalEnabled = await runCase("default-global-enabled", [], null, ["alpha", "beta"]);
      expect(defaultGlobalEnabled.has("alpha")).toBe(true);
      expect(defaultGlobalEnabled.has("beta")).toBe(true);

      // (a) & (d2) Global Disabled + Project Default -> alpha is stopped, beta stays.
      const globalDisabled = await runCase("global-disabled", ["alpha"], null, ["beta"]);
      expect(globalDisabled.has("alpha")).toBe(false);
      expect(globalDisabled.has("beta")).toBe(true);

      // (b) Project Enabled overrides Global Disabled -> alpha spawns again alongside beta.
      const projectEnabledOverride = await runCase("project-enabled", ["alpha"], { alpha: true }, ["alpha", "beta"]);
      expect(projectEnabledOverride.has("alpha")).toBe(true);
      expect(projectEnabledOverride.has("beta")).toBe(true);

      // (c) Project Disabled overrides Global Enabled -> alpha is stopped, beta stays.
      const projectDisabledOverride = await runCase("project-disabled", [], { alpha: false }, ["beta"]);
      expect(projectDisabledOverride.has("alpha")).toBe(false);
      expect(projectDisabledOverride.has("beta")).toBe(true);
    },
    60_000,
  );
});
