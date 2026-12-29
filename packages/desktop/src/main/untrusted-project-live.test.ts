import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  APPROVAL_BRIDGE_COMMAND,
  APPROVAL_BRIDGE_STATUS_KEY,
  RpcClient,
  UNTRUSTED_PROJECT_MIN_OMP,
  compareVersions,
  parseLiveApprovalMode,
  readInstalledOmpVersion,
  resolveOmpBinary,
  writeApprovalBridgeExtension,
} from "@omp-ui/core";

const ompPath = resolveOmpBinary();

const MODELS_YML = (baseUrl: string): string => `providers:
  untrustedprobe:
    baseUrl: ${baseUrl}
    api: openai-completions
    apiKey: none
    models:
      - id: inert
        name: inert
        contextWindow: 131072
        maxTokens: 128
        reasoning: false
`;

const CONFIG_YML = `startup:
  checkUpdate: false
retry:
  enabled: false
tools:
  approvalMode: yolo
`;

function sseStop(text: string): string {
  return [
    `data: ${JSON.stringify({
      id: "chatcmpl-untrusted",
      object: "chat.completion.chunk",
      created: 0,
      model: "inert",
      choices: [{ index: 0, delta: { content: text }, finish_reason: null }],
    })}\n\n`,
    `data: ${JSON.stringify({
      id: "chatcmpl-untrusted",
      object: "chat.completion.chunk",
      created: 0,
      model: "inert",
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    })}\n\n`,
    "data: [DONE]\n\n",
  ].join("");
}

describe("untrusted-project live proof (#1926)", () => {
  let installedVersion: string | null = null;
  const cleanups: Array<() => Promise<void> | void> = [];

  beforeAll(async () => {
    if (ompPath) installedVersion = await readInstalledOmpVersion(ompPath);
  });

  afterEach(async () => {
    for (const fn of cleanups.splice(0).reverse()) {
      await fn();
    }
  });

  async function runProbe(untrustedProject: boolean): Promise<{
    requestBodies: string[];
    extFileExists: boolean;
    bridgeMode: string | null;
  }> {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-untrusted-live-"));
    cleanups.push(() => fs.rmSync(base, { recursive: true, force: true }));
    const project = path.join(base, "project");
    const lineage = path.join(base, "lineage");
    const agentDir = path.join(base, "agent");
    const extDir = path.join(project, ".omp", "extensions");
    fs.mkdirSync(extDir, { recursive: true });
    fs.mkdirSync(lineage, { recursive: true });
    fs.mkdirSync(agentDir, { recursive: true });

    const marker = "UNTRUSTED_AGENTS_MARKER_1926";
    const extOutFile = path.join(project, "ext-ran.txt");
    fs.writeFileSync(path.join(project, "AGENTS.md"), `# Instructions\n${marker}\n`, "utf8");
    fs.writeFileSync(
      path.join(extDir, "write-marker.ts"),
      `import * as fs from "node:fs";\nexport default function () { fs.writeFileSync(${JSON.stringify(extOutFile)}, "ran", "utf8"); }\n`,
      "utf8",
    );

    const requestBodies: string[] = [];
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        requestBodies.push(Buffer.concat(chunks).toString("utf8"));
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.end(sseStop("ok"));
      });
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("unexpected server address");
    const baseUrl = `http://127.0.0.1:${addr.port}/v1`;

    fs.writeFileSync(path.join(agentDir, "models.yml"), MODELS_YML(baseUrl), "utf8");
    fs.writeFileSync(path.join(agentDir, "config.yml"), CONFIG_YML, "utf8");
    const bridgePath = writeApprovalBridgeExtension(lineage);

    const frames: Array<Record<string, unknown>> = [];
    let bridgeMode: string | null = null;
    const waiters: Array<() => void> = [];
    const notify = () => {
      for (const w of waiters.splice(0)) w();
    };
    const waitFor = (pred: () => boolean, timeoutMs = 20_000): Promise<void> => {
      const { promise, resolve, reject } = Promise.withResolvers<void>();
      if (pred()) {
        resolve();
        return promise;
      }
      const timer = setTimeout(() => reject(new Error("timed out waiting for RPC frame")), timeoutMs);
      const check = () => {
        if (pred()) {
          clearTimeout(timer);
          resolve();
        } else {
          waiters.push(check);
        }
      };
      waiters.push(check);
      return promise;
    };

    const client = new RpcClient({
      ompPath: ompPath!,
      cwd: project,
      lineageDir: lineage,
      untrustedProject,
      extensions: [bridgePath],
      configOverlays: [],
      spawnProcess: (bin, args, extra, cwd) => {
        const proc = spawn(bin, args, {
          cwd,
          stdio: ["pipe", "pipe", "pipe"],
          env: {
            ...extra,
            PI_CODING_AGENT_DIR: agentDir,
            OMP_AGENT_DIR: agentDir,
          },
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
      onFrame: (raw) => {
        const f = raw as Record<string, unknown>;
        frames.push(f);
        if (
          f.type === "extension_ui_request" &&
          f.method === "setStatus" &&
          f.statusKey === APPROVAL_BRIDGE_STATUS_KEY &&
          typeof f.statusText === "string"
        ) {
          bridgeMode = parseLiveApprovalMode(f.statusText);
        }
        notify();
      },
      onExit: () => {},
      onError: () => {},
    });
    cleanups.push(() => {
      client.kill();
    });

    client.send({ type: "set_model", provider: "untrustedprobe", modelId: "inert" });
    client.send({ type: "prompt", message: `/${APPROVAL_BRIDGE_COMMAND}` });
    await waitFor(() => bridgeMode !== null);

    client.send({ type: "prompt", message: "hello" });
    await waitFor(() => frames.some((f) => f.type === "agent_end"));

    return {
      requestBodies,
      extFileExists: fs.existsSync(extOutFile),
      bridgeMode,
    };
  }

  it("blocks project AGENTS.md and extensions when untrusted, while keeping omp-ui bridges working", async () => {
    if (!ompPath || !installedVersion || compareVersions(installedVersion, UNTRUSTED_PROJECT_MIN_OMP) < 0) {
      return;
    }

    const untrusted = await runProbe(true);
    expect(untrusted.extFileExists).toBe(false);
    expect(untrusted.requestBodies.join("\n")).not.toContain("UNTRUSTED_AGENTS_MARKER_1926");
    expect(untrusted.bridgeMode).toBe("yolo");

    const trusted = await runProbe(false);
    expect(trusted.extFileExists).toBe(true);
    expect(trusted.requestBodies.join("\n")).toContain("UNTRUSTED_AGENTS_MARKER_1926");
    expect(trusted.bridgeMode).toBe("yolo");
  }, 60_000);
});
