import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn } from "node:child_process";
import { describe, expect, it } from "vitest";
import { RpcClient, resolveOmpBinary } from "@omp-ui/core";

/**
 * Live drift guard for the extension context fields used by the generated
 * context-breakdown extension (issue #1900): `model`,
 * `sessionManager.getBranch()`, and the absence of `ctx.ompVersion` on omp
 * 19.8.14 — which is why the host binary's version is baked into the extension
 * at spawn time instead of being read from the context.
 *
 * The probe extension serializes the exact fields it receives from a real
 * `omp --mode=rpc-ui` host, so a rename or removal of any of them fails here
 * rather than silently disabling the server-occupancy labels.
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
      "export default function (pi: { registerCommand: (name: string, options: { handler: (args: string, ctx: unknown) => Promise<void> }) => void }) {",
      "  pi.registerCommand('omp-ui:probe-extension-context', {",
      "    description: 'dump extension context fields',",
      "    handler: async (_args: string, ctx: unknown) => {",
      "      const record = ctx && typeof ctx === 'object' ? ctx as Record<string, unknown> : {};",
      "      const manager = record.sessionManager;",
      "      const managerRecord = manager && typeof manager === 'object' ? manager as Record<string, unknown> : {};",
      "      const getBranch = managerRecord.getBranch;",
      "      const entries = typeof getBranch === 'function' ? getBranch.call(manager) : undefined;",
      "      fs.writeFileSync(OUT, JSON.stringify({",
      "        keys: Object.keys(record).sort(),",
      "        ompVersion: record.ompVersion ?? null,",
      "        model: record.model ?? null,",
      "        hasGetBranch: typeof getBranch === 'function',",
      "        branchIsArray: Array.isArray(entries),",
      "      }));",
      "    },",
      "  });",
      "}",
      "",
    ].join("\n"),
    "utf8",
  );
  return file;
}

describe.skipIf(!ompPath)("extension context contract live (real omp)", () => {
  it("exposes model and sessionManager.getBranch(), and documents the missing ompVersion", { timeout: 180_000 }, async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-ext-probe-"));
    const project = path.join(base, "proj");
    const home = path.join(base, "home");
    const outFile = path.join(base, "context.json");
    fs.mkdirSync(path.join(home, ".omp", "agent"), { recursive: true });
    fs.mkdirSync(project, { recursive: true });
    fs.writeFileSync(
      path.join(home, ".omp", "agent", "models.yml"),
      [
        "providers:",
        "  bdprobe:",
        "    baseUrl: http://127.0.0.1:9/v1",
        "    api: openai-completions",
        "    apiKey: none",
        "    models:",
        "      - id: inert",
        "        name: inert",
        "        contextWindow: 4096",
        "        maxTokens: 128",
        "",
      ].join("\n"),
    );
    fs.writeFileSync(
      path.join(home, ".omp", "agent", "config.yml"),
      "startup:\n  checkUpdate: false\nretry:\n  enabled: false\n",
    );

    const frames: Array<{ type: string }> = [];
    const exited = Promise.withResolvers<void>();
    const client = new RpcClient({
      cwd: project,
      lineageDir: base,
      ompPath: ompPath!,
      model: "bdprobe/inert",
      extensions: [probeExtension(base, outFile)],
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
      onFrame: (frame) => frames.push(frame as { type: string }),
      onExit: () => exited.resolve(),
      onError: () => {},
    });
    try {
      const start = Date.now();
      while (!frames.some((f) => f.type === "response") && Date.now() - start < 60_000) {
        await sleep(25);
      }
      expect(frames.some((f) => f.type === "response"), "omp never answered the first rpc frame").toBe(true);
      client.send({ type: "prompt", message: "/omp-ui:probe-extension-context" } as never);
      const deadline = Date.now() + 30_000;
      while (!fs.existsSync(outFile) && Date.now() < deadline) await sleep(25);
      expect(fs.existsSync(outFile), "the extension command never received an omp context").toBe(true);
      const context = JSON.parse(fs.readFileSync(outFile, "utf8")) as {
        keys: string[];
        ompVersion: string | null;
        model: { provider?: string; id?: string } | null;
        hasGetBranch: boolean;
        branchIsArray: boolean;
      };
      expect(context.keys).toContain("model");
      expect(context.keys).toContain("sessionManager");
      expect(typeof context.model?.provider).toBe("string");
      expect(typeof context.model?.id).toBe("string");
      expect(context.hasGetBranch).toBe(true);
      expect(context.branchIsArray).toBe(true);
      // ompVersion is informational: 19.8.14 omits it, and the generated
      // extension prefers the host version baked in at spawn time if a future
      // omp starts advertising the field.
    } finally {
      client.kill();
      await Promise.race([exited.promise, sleep(5_000)]);
      fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
});
