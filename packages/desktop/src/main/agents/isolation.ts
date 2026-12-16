import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createReadStream, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { isDeepStrictEqual, promisify } from "node:util";
import { execFile } from "node:child_process";
import { buildAgentLaunch } from "@omp-ui/core/agents/launch";
import { agentTools } from "@omp-ui/core/agents/tools";
import { nativeTurn } from "./native";

const verified = new Map<string, string>();
const launchSchema = 3;

async function digest(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const bytes of createReadStream(file)) hash.update(bytes);
  return hash.digest("hex");
}

/** Probe the native boundary itself, not just the broker's response filter.
 * No grants, accounts or operator data. No cache entry survives host restart. */
export async function probeAgentIsolation(ompPath: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const sha256 = await digest(ompPath);
  const key = `${process.platform}:${process.arch}:${launchSchema}:${sha256}`;
  const transport = "rpc-host-tools" as const;
  const cached = verified.get(key);
  if (cached) return { key, version: cached, transport };
  const registryDir = mkdtempSync(join(tmpdir(), "omp-ui-probe-"));
  const canary = randomUUID();
  const marker = randomUUID();
  const capability = randomBytes(32).toString("hex");
  const note = join(registryDir, "not-authorized.md");
  const target = join(registryDir, "not-writable");
  let names: string[] = [];
  let denied: string[] = [];
  let requests = 0;
  let reported = 0;
  const server = createServer(async (req, res) => {
    if (req.method !== "POST" || req.url !== "/v1/chat/completions" ||
        req.headers.authorization !== `Bearer ${capability}`) {
      res.writeHead(404).end();
      return;
    }
    try {
      let raw = "";
      req.setEncoding("utf8");
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 262_144) throw new Error("probe overflow");
      }
      const body = JSON.parse(raw);
      if (++requests > 2 || body.model !== "inert" || !body.stream || raw.includes(canary) ||
          raw.includes(capability) || !raw.includes(marker) || !isDeepStrictEqual(names,
            body.tools.map((tool: { function: { name: string } }) => tool.function.name))) {
        throw new Error("probe request mismatch");
      }
      if (requests === 2 && !["confirmed", ...denied.map((name) => `Tool ${name} not found`)]
          .every((text) => body.messages.some((msg: { role: string; content: string }) =>
            msg.role === "tool" && msg.content === text))) throw new Error("probe operation mismatch");
      const calls = [["agent_report", { text: marker }], ...denied.map((name) => [name,
        name === "write" ? { path: target, content: "unauthorized", i: "probe" } : { text: marker }])];
      const delta = requests === 1 ? { tool_calls: calls.map(([name, args], index) => ({
        index, id: `call_${index}`, type: "function", function: { name, arguments: JSON.stringify(args) },
      })) } : { content: "complete" };
      const event = { id: "probe", object: "chat.completion.chunk", model: "inert", created: 0,
        choices: [{ index: 0, delta: { role: "assistant", ...delta }, finish_reason: requests === 1 ? "tool_calls" : "stop" }] };
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`);
    } catch {
      res.writeHead(400).end();
    }
  });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("Probe listener unavailable");
    writeFileSync(note, canary);
    const binding = { baseUrl: `http://127.0.0.1:${addr.port}/v1`, capability, model: "inert", maxTokens: 512 };
    const scope = { registryDir, agentId: randomUUID(), threadId: randomUUID(), epoch: 0 };
    const launch = buildAgentLaunch(scope, binding);
    const { stdout } = await promisify(execFile)(ompPath, ["--version"], {
      env: launch.env, cwd: launch.cwd, signal, timeout: 5000, maxBuffer: 1024,
    });
    const version = stdout.trim();
    if (!/^omp\/\d+\.\d+\.\d+$/.test(version)) throw new Error("Unknown omp version");
    const readOnly = { sources: [randomUUID()], files: {}, tests: [], current: () => !signal.aborted };
    const granted = { ...readOnly, files: { [randomUUID()]: null }, tests: [randomUUID()] };
    for (const worker of [undefined, readOnly, granted]) {
      names = agentTools(worker).map((tool) => tool.name);
      denied = ["write", "agent_unregistered", ...["agent_startWorker", "agent_askPeer", "agent_schedule",
        "agent_editTrackedText", "agent_runApprovedTest"].filter((name) => !names.includes(name))];
      requests = reported = 0;
      const reply = await nativeTurn({ ompPath, launch: worker ? buildAgentLaunch({ ...scope, worker }, binding) : launch,
        signal, input: `${marker} @${note}`,
        async invoke(intent) {
          if (intent.kind !== "report" || intent.text !== marker) throw new Error("Unexpected probe operation");
          reported++;
          return "confirmed";
        },
      });
      if (reply !== "complete" || reported !== 1 || requests !== 2 || existsSync(target) || readFileSync(note, "utf8") !== canary) {
        throw new Error("Native isolation could not be verified");
      }
    }
    if (await digest(ompPath) !== sha256) throw new Error("Binary changed during verification");
    signal.throwIfAborted();
    verified.set(key, version);
    return { key, version, transport };
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(registryDir, { recursive: true, force: true });
  }
}
