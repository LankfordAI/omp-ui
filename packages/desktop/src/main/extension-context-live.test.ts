import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { describe, expect, it } from "vitest";
import { RpcClient, resolveOmpBinary, writeContextBreakdownExtension } from "@omp-ui/core";
import {
  CONTEXT_BREAKDOWN_COMMAND,
  CONTEXT_BREAKDOWN_STATUS_KEY,
  parseContextBreakdown,
} from "@omp-ui/core/context-breakdown";

/**
 * Live drift guard for the extension context shape used by the generated
 * context-breakdown extension (issue #1900): omp 19.8.14 gives the armed
 * command a full context (`model`, `sessionManager.getBranch()`, no
 * `ompVersion`), but gives `turn_end` only `{ ui }`. The extension therefore
 * caches the last full context so turn-end republishes keep the server
 * occupancy marker. This test asserts both context shapes and the cached
 * occupancy behavior against a real `omp --mode=rpc-ui` binary.
 */

const ompPath = resolveOmpBinary();

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function probeExtension(dir: string, outFile: string): string {
  const file = path.join(dir, "omp-ui-extension-probe.ts");
  fs.writeFileSync(
    file,
    [
      "import * as fs from 'node:fs';",
      `const OUT = ${JSON.stringify(outFile)};`,
      "export default function (pi: { on: (event: string, handler: (event: unknown, ctx: unknown) => void) => void; registerCommand: (name: string, options: { handler: (args: string, ctx: unknown) => Promise<void> }) => void }) {",
      "  const dump = (ctx: unknown, source: string) => {",
      "    const record = ctx && typeof ctx === 'object' ? ctx as Record<string, unknown> : {};",
      "    const manager = record.sessionManager;",
      "    const managerRecord = manager && typeof manager === 'object' ? manager as Record<string, unknown> : {};",
      "    const getBranch = managerRecord.getBranch;",
      "    const entries = typeof getBranch === 'function' ? getBranch.call(manager) : undefined;",
      "    const snapshot = {",
      "      keys: Object.keys(record).sort(),",
      "      ompVersion: record.ompVersion ?? null,",
                  "      model: record.model ?? null,",
      "      hasGetBranch: typeof getBranch === 'function',",
      "      branchIsArray: Array.isArray(entries),",
      
      "    };",
      "    const out = OUT.replace('context.command.json', 'context.' + source + '.json'); fs.writeFileSync(out, JSON.stringify(snapshot));",
      "  };",
      "  pi.on('turn_end', (_event: unknown, ctx: unknown) => dump(ctx, 'event'));",
      "  pi.registerCommand('omp-ui:probe-extension-context', {",
      "    description: 'dump extension context fields',",
      "    handler: async (_args: string, ctx: unknown) => dump(ctx, 'command'),",
      "  });",
      "}",
      "",
    ].join("\n"),
    "utf8",
  );
  return file;
}

interface ProbedContext {
  keys: string[];
  ompVersion: string | null;
  model: { provider?: string; id?: string } | null;
  hasGetBranch: boolean;
  branchIsArray: boolean;
}

describe.skipIf(!ompPath)("extension context contract live (real omp)", () => {
  it("caches the full command context for UI-only turn_end republishes", { timeout: 180_000 }, async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-ext-probe-"));
    const project = path.join(base, "proj");
    const home = path.join(base, "home");
    const outFile = path.join(base, "context.command.json");
    const eventFile = path.join(base, "context.event.json");
    fs.mkdirSync(path.join(home, ".omp", "agent"), { recursive: true });
    fs.mkdirSync(project, { recursive: true });

    const provider = createServer((request, response) => {
      if (request.method !== "POST" || request.url !== "/v1/chat/completions") {
        response.writeHead(404).end();
        return;
      }
      request.resume();
      request.on("end", () => {
        response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
        const chunk = (delta: Record<string, unknown>, finishReason: string | null) =>
          `data: ${JSON.stringify({
            id: "extprobe-1",
            object: "chat.completion.chunk",
            created: Math.floor(Date.now() / 1000),
            model: "inert",
            choices: [{ index: 0, delta, finish_reason: finishReason }],
            ...(finishReason === null
              ? {}
              : { usage: { prompt_tokens: 15, completion_tokens: 6, total_tokens: 21 } }),
          })}\n\n`;
        response.end(
          chunk({ role: "assistant", content: "Done." }, null) +
            chunk({}, "stop") +
            "data: [DONE]\n\n",
        );
      });
    });
    await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
    const address = provider.address();
    if (address === null || typeof address === "string") throw new Error("no loopback port");

    fs.writeFileSync(
      path.join(home, ".omp", "agent", "models.yml"),
      [
        "providers:",
        "  bdprobe:",
        `    baseUrl: http://127.0.0.1:${address.port}/v1`,
        "    api: openai-completions",
        "    apiKey: none",
        "    models:",
        "      - id: inert",
        "        name: inert",
        "        contextWindow: 4096",
        "        maxTokens: 128",
        "        reasoning: false",
        "",
      ].join("\n"),
    );
    fs.writeFileSync(
      path.join(home, ".omp", "agent", "config.yml"),
      "startup:\n  checkUpdate: false\nretry:\n  enabled: false\n",
    );

    const frames: Array<{ type: string; statusKey?: string; statusText?: string }> = [];
    const exited = Promise.withResolvers<void>();
    const breakdownPath = writeContextBreakdownExtension(base, "19.8.14");
    const client = new RpcClient({
      cwd: project,
      lineageDir: base,
      ompPath: ompPath!,
      model: "bdprobe/inert",
      extensions: [probeExtension(base, outFile), breakdownPath],
      spawnProcess: (bin, args, extra) => {
        const proc = spawn(bin, args, {
          stdio: ["pipe", "pipe", "pipe"],
          env: {
            ...extra,
            HOME: home,
            XDG_CONFIG_HOME: path.join(home, ".config"),
            XDG_DATA_HOME: path.join(home, ".local", "share"),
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
      onFrame: (frame) => frames.push(frame as { type: string; statusKey?: string; statusText?: string }),
      onExit: () => exited.resolve(),
      onError: () => {},
    });
    try {
      const start = Date.now();
      while (!frames.some((f) => f.type === "response") && Date.now() - start < 60_000) {
        await sleep(25);
      }
      expect(frames.some((f) => f.type === "response"), "omp never answered the first rpc frame").toBe(true);
      client.send({ type: "prompt", message: "hello" } as never);
      client.send({ type: "prompt", message: "/omp-ui:probe-extension-context" } as never);
      const deadline = Date.now() + 30_000;
      while ((!fs.existsSync(outFile) || !fs.existsSync(eventFile)) && Date.now() < deadline) {
        await sleep(25);
      }
      expect(fs.existsSync(outFile), "the extension command never received an omp context").toBe(true);
      expect(fs.existsSync(eventFile), "the extension never received a turn_end event context").toBe(true);
      const context = JSON.parse(fs.readFileSync(outFile, "utf8")) as ProbedContext;
      const eventContext = JSON.parse(fs.readFileSync(eventFile, "utf8")) as ProbedContext;
      expect(context.keys).toContain("model");
      expect(context.keys).toContain("sessionManager");
      expect(typeof context.model?.provider).toBe("string");
      expect(typeof context.model?.id).toBe("string");
      expect(context.hasGetBranch).toBe(true);
      expect(context.branchIsArray).toBe(true);
      // turn_end hands the extension only the ui channel; the generated
      // breakdown extension must cache the full command context above.
      expect(eventContext.keys).toEqual(["ui"]);

      const from = frames.length;
      client.send({ type: "prompt", message: `/${CONTEXT_BREAKDOWN_COMMAND}` } as never);
      const published = await (async () => {
        const until = Date.now() + 30_000;
        while (Date.now() < until) {
          const frame = frames.find(
            (f, i) =>
              i >= from &&
              f.type === "extension_ui_request" &&
              f.statusKey === CONTEXT_BREAKDOWN_STATUS_KEY,
          );
          if (frame !== undefined) return parseContextBreakdown(frame.statusText);
          await sleep(25);
        }
        return null;
      })();
      expect(published, "the breakdown command never published a status frame").not.toBeNull();
      expect(published!.available).toBe(true);
      expect(published!.occupancySource === undefined || published!.occupancySource === "estimate").toBe(true);
      // ompVersion is informational: 19.8.14 omits it, and the generated
      // extension prefers the host version baked in at spawn time if a future
      // omp starts advertising the field.
    } finally {
      client.kill();
      await Promise.race([exited.promise, sleep(5_000)]);
      await new Promise<void>((resolve) => provider.close(() => resolve()));
      fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
});
