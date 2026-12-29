import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  APPROVAL_BRIDGE_COMMAND,
  RpcClient,
  compareVersions,
  denyApprovalArgs,
  readInstalledOmpVersion,
  resolveOmpBinary,
  writeApprovalBridgeExtension,
} from "@omp-ui/core";

const ompPath = resolveOmpBinary();
const APPROVAL_REASON_FLOOR = "19.8.16";

const MODELS_YML = (baseUrl: string): string => `providers:
  apprprobe:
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
  approvalMode: always-ask
`;

function sseTurn(
  chunks: Array<{ content?: string; tool_calls?: unknown[] }>,
  finishReason: "stop" | "tool_calls",
): string {
  const lines = chunks.map(
    (delta, idx) =>
      `data: ${JSON.stringify({
        id: "chatcmpl-appr",
        object: "chat.completion.chunk",
        created: 0,
        model: "inert",
        choices: [{ index: 0, delta: idx === 0 ? { role: "assistant", ...delta } : delta, finish_reason: null }],
      })}\n\n`,
  );
  lines.push(
    `data: ${JSON.stringify({
      id: "chatcmpl-appr",
      object: "chat.completion.chunk",
      created: 0,
      model: "inert",
      choices: [{ index: 0, delta: {}, finish_reason: finishReason }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    })}\n\n`,
  );
  lines.push("data: [DONE]\n\n");
  return lines.join("");
}

describe("approval denial reason bridge live proof (#1971)", () => {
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

  it("delivers the user's denial reason to the next model request without running the command", async () => {
    if (!ompPath || !installedVersion || compareVersions(installedVersion, APPROVAL_REASON_FLOOR) < 0) {
      return;
    }

    const base = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-appr-live-"));
    cleanups.push(() => fs.rmSync(base, { recursive: true, force: true }));
    const project = path.join(base, "project");
    const lineage = path.join(base, "lineage");
    const home = path.join(base, "home");
    const agentDir = path.join(home, ".omp", "agent");
    fs.mkdirSync(project, { recursive: true });
    fs.mkdirSync(lineage, { recursive: true });
    fs.mkdirSync(agentDir, { recursive: true });

    const sentinel = path.join(project, "should-not-exist.txt");
    const requestBodies: string[] = [];

    const server = createServer((req, res) => {
      if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
        res.writeHead(404).end();
        return;
      }
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        requestBodies.push(body);
        res.writeHead(200, { "content-type": "text/event-stream" });
        if (requestBodies.length === 1) {
          res.end(
            sseTurn(
              [
                {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_deny_me",
                      type: "function",
                      function: {
                        name: "bash",
                        arguments: JSON.stringify({
                          command: `echo ran > ${JSON.stringify(sentinel)}`,
                          i: "create sentinel",
                        }),
                      },
                    },
                  ],
                },
              ],
              "tool_calls",
            ),
          );
        } else {
          res.end(sseTurn([{ content: "Understood, I will not create the file." }], "stop"));
        }
      });
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("unexpected server address");
    const baseUrl = `http://127.0.0.1:${addr.port}/v1`;

    fs.writeFileSync(path.join(agentDir, "models.yml"), MODELS_YML(baseUrl), "utf8");
    fs.writeFileSync(path.join(agentDir, "config.yml"), CONFIG_YML, "utf8");
    const extPath = writeApprovalBridgeExtension(lineage);

    const frames: Array<Record<string, unknown>> = [];
    const waiters: Array<() => void> = [];
    const notify = () => {
      for (const w of waiters.splice(0)) w();
    };
    const waitFor = (pred: () => boolean, timeoutMs = 20_000): Promise<void> =>
      new Promise((resolve, reject) => {
        if (pred()) {
          resolve();
          return;
        }
        const timer = setTimeout(
          () =>
            reject(
              new Error(
                `timed out waiting for RPC frame; requests=${requestBodies.length} frames=${JSON.stringify(
                  frames.map((f) => ({ type: f.type, method: f.method, toolCallId: f.toolCallId })),
                )}`,
              ),
            ),
          timeoutMs,
        );
        const check = () => {
          if (pred()) {
            clearTimeout(timer);
            resolve();
          } else {
            waiters.push(check);
          }
        };
        waiters.push(check);
      });

    const client = new RpcClient({
      ompPath,
      cwd: project,
      lineageDir: lineage,
      model: "apprprobe/inert",
      extensions: [extPath],
      configOverlays: [],
      spawnProcess: (bin, args, extra, cwd) => {
        const proc = spawn(bin, [...args, "--tools=bash"], {
          cwd,
          stdio: ["pipe", "pipe", "pipe"],
          env: {
            ...extra,
            HOME: home,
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
      onFrame: (f) => {
        frames.push(f as Record<string, unknown>);
        notify();
      },
      onExit: () => {},
      onError: () => {},
    });
    cleanups.push(() => {
      client.kill();
    });

    client.send({ type: "prompt", message: "run the command" });

    await waitFor(() =>
      frames.some(
        (f) => f.type === "extension_ui_request" && typeof f.toolCallId === "string",
      ),
    );
    const reqFrame = frames.find(
      (f) => f.type === "extension_ui_request" && typeof f.toolCallId === "string",
    )!;
    const callId = reqFrame.toolCallId as string;

    client.send({
      type: "prompt",
      message: `/${APPROVAL_BRIDGE_COMMAND} ${denyApprovalArgs(callId, "do not create sentinel files")}`,
      streamingBehavior: "steer",
    });

    await waitFor(() => frames.some((f) => f.type === "agent_end"));

    expect(fs.existsSync(sentinel)).toBe(false);
    expect(requestBodies.length).toBeGreaterThanOrEqual(2);
    expect(requestBodies[1]).toContain("do not create sentinel files");
  }, 45_000);
});
