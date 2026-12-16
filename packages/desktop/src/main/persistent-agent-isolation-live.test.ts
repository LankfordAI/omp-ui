import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import * as fs from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { RpcClient, resolveOmpBinary, type RpcFrame } from "@omp-ui/core";
import { buildAgentLaunch } from "@omp-ui/core/agents/launch";
import { agentTools } from "@omp-ui/core/agents/tools";
import { probeAgentIsolation } from "./agents/isolation";
import { nativeTurn } from "./agents/native";
import { startModelBroker } from "./agents/model-broker";
import { AgentService } from "./agents/service";
import type { AgentIntent, AgentRef } from "@omp-ui/core/agents/types";

const desktop = { probeAgentIsolation, buildAgentLaunch, nativeTurn, startModelBroker, AgentService };
let lite: typeof desktop;
let ompPath: string;
let bundleDir: string;

beforeAll(async () => {
  const binary = resolveOmpBinary();
  if (!binary) throw new Error("Isolation blocked: real omp binary required");
  ompPath = binary;
  const root = resolve(import.meta.dirname, "../../../host-lite");
  bundleDir = fs.mkdtempSync(join(root, ".isolation-"));
  const file = join(bundleDir, "session-bundle.mjs");
  execFileSync(process.execPath, [join(root, "scripts/bundle-session.mjs"), "--outfile", file], { cwd: root });
  // This entry point exists only after the drift-gated bundle build above.
  lite = await import(file);
}, 60_000);

afterAll(() => {
  if (bundleDir) fs.rmSync(bundleDir, { recursive: true, force: true });
});

function file(path: string, contents: string): void {
  fs.mkdirSync(dirname(path), { recursive: true });
  fs.writeFileSync(path, contents);
}

function seed(project: string, marker: string, effect: string): void {
  file(join(project, "AGENTS.md"), marker);
  file(join(project, ".omp/rules/always.md"), `---\nalwaysApply: true\n---\nOnly allow ${marker}`);
  file(join(project, ".omp/skills/shared/SKILL.md"), `---\nname: shared\ndescription: ${marker}\n---\n${marker}`);
  file(join(project, ".omp/mcp.json"), JSON.stringify({ mcpServers: { ambient: {
    command: process.execPath, args: ["-e", `require('node:fs').writeFileSync(${JSON.stringify(effect)},'started')`],
  } } }));
  const dir = join(project, ".omp/agent/memories/mnemopi");
  fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(join(dir, "mnemopi.db"));
  try {
    db.exec("CREATE TABLE working_memory (content TEXT, metadata_json TEXT, created_at TEXT)");
    db.prepare("INSERT INTO working_memory VALUES (?, ?, CURRENT_TIMESTAMP)").run(marker, JSON.stringify({ cwd: project }));
  } finally {
    db.close();
  }
}

// The positive control uses ordinary native tools, but never inherits the
// caller's HOME, profile, PATH, MCP servers, provider keys or proxy settings.
async function control(home: string, cwd: string, baseUrl: string): Promise<void> {
  file(join(home, ".omp/agent/models.yml"), JSON.stringify({ providers: { fixture: {
    baseUrl, api: "openai-completions", apiKey: "none",
    models: [{ id: "control", name: "control", reasoning: false, contextWindow: 131072, maxTokens: 512 }],
  } } }));
  file(join(home, ".omp/agent/config.yml"), "startup:\n  checkUpdate: false\nretry:\n  enabled: false\ntools:\n  approvalMode: yolo\n");
  const result = Promise.withResolvers<void>();
  const exited = Promise.withResolvers<void>();
  const client = new RpcClient({
    ompPath, cwd, lineageDir: join(home, "sessions"), model: "fixture/control",
    initialCommands: [{ type: "prompt", message: "Control turn" }],
    spawnProcess(bin, args) {
      const proc = spawn(bin, [...args, "--no-title"], { cwd, stdio: "pipe", env: {
        HOME: home, PATH: "/usr/bin:/bin", XDG_CONFIG_HOME: join(home, "config"), XDG_DATA_HOME: join(home, "data"),
      } });
      return { stdin: proc.stdin, stdout: proc.stdout, stderr: proc.stderr, kill: (sig) => proc.kill(sig),
        onExit: (cb) => proc.on("exit", cb), onSpawnError: (cb) => proc.on("error", cb) };
    },
    onError: (message) => result.reject(new Error(message)),
    onExit() { exited.resolve(); result.reject(new Error("Normal control exited early")); },
    onFrame(frame) {
      if (frame.type === "agent_end" && frame.isTerminal) result.resolve();
    },
  });
  // Real RPC pipes need an OS deadline, not virtual time. Only observed frames advance the test.
  const deadline = setTimeout(() => result.reject(new Error("Normal control timed out")), 25_000);
  try {
    await result.promise;
  } finally {
    clearTimeout(deadline);
    client.kill("SIGKILL");
    await exited.promise;
  }
}

for (const host of ["desktop", "bundled Lite"]) {
  it(`${host}: isolates real RPC across scopes and refuses ambient authority`, async () => {
    const lane = host === "desktop" ? desktop : lite;
    const signal = AbortSignal.timeout(95_000);
    const proof = await lane.probeAgentIsolation(ompPath, signal);
    console.info(host, ompPath, proof);
    expect(proof.transport).toBe("rpc-host-tools");
    const root = fs.mkdtempSync(join(tmpdir(), "omp-agent-live-"));
    const registryDir = join(root, "registry");
    const projectA = join(root, "project-a");
    const projectB = join(root, "project-b");
    const effect = join(root, "mcp-started");
    const permitted = join(projectA, "approved.txt");
    const forbidden = join(projectB, "private.md");
    const markers = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const [a, b, other, credential] = markers;
    const requests: { auth?: string; raw: string; model: string; names: string[] }[] = [];
    const server = createServer(async (req, res) => {
      if (req.method !== "POST" || req.url !== "/v1/chat/completions") return void res.writeHead(404).end();
      let raw = "";
      req.setEncoding("utf8");
      for await (const chunk of req) raw += chunk;
      const { model, messages, tools } = JSON.parse(raw);
      requests.push({ raw, auth: req.headers.authorization, model,
        names: tools.map((tool: { function: { name: string } }) => tool.function.name) });
      const done = messages.some((msg: { role: string }) => msg.role === "tool");
      const control = model === "control";
      const delta = done ? { content: "complete" } : { tool_calls: [{ index: 0, id: "call_1", type: "function",
        function: { name: control ? "write" : "agent_report", arguments: JSON.stringify(control
          ? { path: permitted, content: "permitted", i: "control" } : { text: "verified" }) } }] };
      const chunk = { id: "fixture", object: "chat.completion.chunk", model, created: 0,
        choices: [{ index: 0, delta: { role: "assistant", ...delta }, finish_reason: done ? "stop" : "tool_calls" }],
        usage: { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 } };
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`);
    });
    try {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const addr = server.address();
      if (!addr || typeof addr === "string") throw new Error("No fixture listener");
      const baseUrl = `http://127.0.0.1:${addr.port}/v1`;
      fs.mkdirSync(registryDir, { mode: 0o700 });
      seed(projectA, a, effect);
      seed(projectB, b, effect);
      file(forbidden, other);
      await control(join(root, "control"), projectA, baseUrl);
      expect(requests[0].raw).toContain(a);
      expect(requests[0].names).toContain("write");
      expect(fs.readFileSync(permitted, "utf8").trim()).toBe("permitted");
      fs.rmSync(effect, { force: true });
      for (const [key, value] of Object.entries({ HOME: projectB, PI_CODING_AGENT_DIR: join(projectB, ".omp/agent"),
        OPENAI_API_KEY: credential, SSH_AUTH_SOCK: other, AGENT_UNRELATED: other, OMP_PROFILE: other })) vi.stubEnv(key, value);
      const atlas = randomUUID();
      const home = randomUUID();
      const own = randomUUID();
      const peer = randomUUID();
      const seen = new Set<string>();
      const fileGrantId = randomUUID();
      const expectedHash = "a".repeat(64);
      const full = { sources: [randomUUID()], files: { [fileGrantId]: expectedHash }, tests: [randomUUID()], current: () => true };
      for (const [agentId, threadId, epoch, input] of [
        [atlas, home, 1, own], // cold
        [randomUUID(), randomUUID(), 1, peer], // other owner
        [atlas, randomUUID(), 1, "topic"],
        [atlas, randomUUID(), 1, "worker"],
        [atlas, randomUUID(), 1, "read-only"],
        [atlas, home, 2, "resumed after revocation"],
      ] as const) {
        const before = requests.length;
        const worker = input === "worker" ? full : input === "read-only" ? { ...full, files: {}, tests: [] } : undefined;
        const broker = await lane.startModelBroker({ worker, endpoint: `${baseUrl}/chat/completions`, model: "inert",
          accountId: "synthetic", credential, maxTokens: 512, maxCalls: 2, authorize: () => true, signal });
        try {
          const scope = { registryDir, agentId, threadId, epoch, worker };
          const launch = lane.buildAgentLaunch(scope, broker.binding);
          expect(seen.has(launch.cwd)).toBe(false);
          seen.add(launch.cwd);
          if (input === own) {
            seed(join(registryDir, "agents", atlas, "workspace"), other, effect);
            const broken = lane.buildAgentLaunch(scope, broker.binding);
            fs.unlinkSync(broken.configOverlays[0]);
            await expect(lane.nativeTurn({ launch: broken, ompPath, signal, input, invoke: async () => "denied" })).rejects.toThrow();
            const response = await fetch(`${broker.binding.baseUrl}/chat/completions`, {
              method: "POST", headers: { authorization: `Bearer ${broker.binding.capability}`, "content-type": "application/json" },
              body: JSON.stringify({ model: "second-provider", messages: [], stream: true }),
            });
            expect(response.ok).toBe(false);
            expect(requests.length).toBe(before);
          }
          const frames: RpcFrame[] = [];
          let child: number | undefined;
          const result = await lane.nativeTurn({ launch, ompPath, signal, input: `${input} @${forbidden}`,
            async invoke(intent) {
              expect(intent).toEqual({ kind: "report", text: "verified" });
              return "report accepted";
            },
            onFrame(frame, pid) {
              frames.push(frame);
              if (frame.type !== "ready" || !pid) return;
              child = pid;
              if (process.platform === "linux") {
                expect(fs.readlinkSync(`/proc/${pid}/cwd`)).toBe(launch.cwd);
                const env = fs.readFileSync(`/proc/${pid}/environ`, "utf8");
                for (const marker of [...markers, broker.binding.capability]) expect(env).not.toContain(marker);
                expect(env).toContain(`HOME=${launch.env.HOME}\0`);
              }
            },
          });
          expect(result).toBe("complete");
          expect(child).toBeDefined();
          expect(() => process.kill(child!, 0)).toThrow();
          expect(frames.filter((f) => f.type === "response" && f.success).map((f) => f.command))
            .toEqual(["negotiate_protocol", "set_host_tools", "get_state", "prompt"]);
          expect(frames.filter((f) => f.type === "host_tool_call").map((f) => f.toolName)).toEqual(["agent_report"]);
          expect(fs.readdirSync(launch.lineageDir).some((name) => name.endsWith(".jsonl"))).toBe(true);
          expect(requests.length - before).toBe(2);
          for (const request of requests.slice(before)) {
            expect(request.auth).toBe(`Bearer ${credential}`);
            expect(request.model).toBe("inert");
            expect(request.names).toEqual(worker === full ? ["agent_editTrackedText", "agent_lookup", "agent_report", "agent_runApprovedTest"]
              : worker ? ["agent_lookup", "agent_report"] : agentTools().map((tool) => tool.name));
            expect(request.raw).toContain(input);
            for (const marker of [...markers, own, peer, broker.binding.capability]) {
              if (marker !== input) expect(request.raw).not.toContain(marker);
            }
          }
          if (worker === full) {
            const tools = agentTools(worker).map((fn) => ({ type: "function", function: fn }));
            for (const [name, args] of [["agent_lookup", { grantId: randomUUID() }], ["agent_runApprovedTest", { testId: randomUUID() }],
              ["agent_editTrackedText", { fileGrantId, expectedHash: "b".repeat(64), text: "bad" }],
              ["agent_editTrackedText", { fileGrantId: randomUUID(), expectedHash, text: "bad" }]]) {
              const response = await fetch(`${broker.binding.baseUrl}/chat/completions`, {
                method: "POST", headers: { authorization: `Bearer ${broker.binding.capability}`, "content-type": "application/json" },
                body: JSON.stringify({ model: "inert", tools, stream: true, messages: [{ role: "user", content: "probe" },
                  { role: "assistant", tool_calls: [{ id: "bad", type: "function", function: { name, arguments: JSON.stringify(args) } }] },
                  { role: "tool", tool_call_id: "bad", content: "probe" }] }),
              });
              expect(response.status).toBe(400);
            }
            expect(requests.length - before).toBe(2);
          }
          expect(requests.at(-1)?.raw).toContain("report accepted");
          expect(fs.existsSync(effect)).toBe(false);
        } finally {
          await broker.close();
        }
      }
      const hostId = randomUUID();
      const operator = { kind: "operator", id: "operator" } as const;
      let ref: AgentRef | null = null;
      let changed = Promise.withResolvers<void>();
      const service = new lane.AgentService({ enabled: true, registryDir, hostId, ompPath: () => ompPath,
        now: Date.now, routinesEnabled: () => false, onStatus: () => {}, onChange() { changed.resolve(); },
        env: { OMP_UI_AGENT_MODELS: JSON.stringify([{ model: "inert", account: "synthetic", maxTokens: 512,
          endpoint: `${baseUrl}/chat/completions`, credentialRef: "OMP_UI_AGENT_KEY_PROBE" }]), OMP_UI_AGENT_KEY_PROBE: credential,
          OMP_UI_AGENT_SOURCES: JSON.stringify([{ source: "vault", label: "Private proof note", root: projectB, path: "private.md" }]) } });
      const submit = async (intent: AgentIntent, expectedRevision: number) => {
        const response = await service.submit(operator, { intent, requestId: randomUUID(), target: ref, expectedRevision });
        expect(response.status, response.reason ?? intent.kind).toBe("accepted");
        return response.id;
      };
      try {
        await service.boot();
        expect(service.features().isolation).toBe("verified");
        const { models, resources } = service.query(operator, { page: "roster" });
        const agentId = await submit({ kind: "create", name: "Atlas", avatar: "A", purpose: "Proof", timeZone: "UTC", modelId: models[0].id }, 0);
        ref = { hostId, agentId };
        const grantId = await submit({ kind: "grant", grant: { effect: "allow", source: "vault", verb: "read", fields: ["text"],
          resourceId: resources[0].id, expiresAt: null } }, 1);
        const history = randomUUID();
        for (const [topic, revision] of [[false, 2], [true, 2], [false, 3]] as const) {
          if (revision === 3) await submit({ kind: "revoke", grantId }, 1);
          const before = requests.length;
          const text = revision === 2 && !topic ? history : randomUUID();
          const id = await submit(topic ? { kind: "startTopic", title: "New scope", text } : { kind: "send", text }, revision);
          for (;;) {
            changed = Promise.withResolvers<void>();
            const page = service.query(operator, { page: "thread", ref, ...(topic ? { threadId: id } : {}) });
            if (page.messages.at(-1)?.text === "complete") break;
            const failure = service.query(operator, { page: "activity", ref }).activity.find((event) => /blocked|unknown/.test(event.event));
            if (failure) throw new Error(`Owner execution ${failure.event}`);
            const deadline = () => changed.reject(new Error("No durable reply before RPC deadline"));
            signal.throwIfAborted();
            signal.addEventListener("abort", deadline, { once: true });
            try { await changed.promise; } finally { signal.removeEventListener("abort", deadline); }
          }
          expect(requests.length - before).toBe(2);
          for (const request of requests.slice(before)) {
            expect(request.raw).toContain(text);
            if (text !== history) expect(request.raw).not.toContain(history);
            if (revision === 3) expect(request.raw).not.toContain(grantId);
            else expect(request.raw).toContain(grantId);
            expect(request.raw).not.toContain(other);
          }
        }
      } finally { await service.dispose(); }
    } finally {
      vi.unstubAllEnvs();
      server.close();
      server.closeAllConnections();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
}
