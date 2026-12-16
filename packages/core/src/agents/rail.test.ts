import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RpcClient } from "../rpc/client";
import type { RpcFrame } from "../rpc/codec";
import { buildAgentLaunch, supportsIsolatedAgentStorage } from "./launch";
import { AgentRail } from "./rail";
import { agentTools } from "./tools";

const isolated = supportsIsolatedAgentStorage();

let root: string;
beforeEach(() => {
  vi.useFakeTimers();
  root = mkdtempSync(join(tmpdir(), "agent-rail-"));
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(root, { recursive: true, force: true });
});

function harness() {
  const binding = { capability: "a".repeat(64), baseUrl: "http://127.0.0.1:4321/v1", model: "inert", maxTokens: 128 };
  const launch = buildAgentLaunch({ registryDir: root, agentId: randomUUID(), threadId: randomUUID(), epoch: 1 }, binding);
  const sent: RpcFrame[] = [];
  const fail = vi.fn();
  const rail = new AgentRail(launch, (command) => {
    sent.push(command);
    return true;
  }, fail);
  function ack(data: unknown) {
    const command = sent.at(-1)!;
    return rail.receive({ type: "response", id: command.id, command: command.type, data, success: true });
  }
  const roster = agentTools();
  const state = { dumpTools: roster, sessionFile: join(launch.lineageDir, "session.jsonl"), messageCount: 0,
    hasPendingAsyncWork: false, queuedMessageCount: 0,
    model: { provider: "isolated", id: binding.model, api: "openai-completions", baseUrl: binding.baseUrl, maxTokens: 128 } };
  rail.start();
  return { launch, sent, fail, rail, ack, state, registered: { toolNames: roster.map((tool) => tool.name) } };
}

it.runIf(isolated)("rejects unsafe launch options before spawning, including stale native resumes", () => {
  const { launch } = harness();
  for (const conflict of [{ bare: true }, { advisor: true }, { childEnv: {} }, { providerEnv: {} }, { deferArm: true },
    { extensions: ["evil"] }, { model: "wrong" }, { configOverlays: ["bad"] }, { resumeSessionId: "../escape" },
    { cwd: root }, { lineageDir: root }, { initialCommands: [{ type: "prompt", message: "injected" }] }]) {
    expect(() => new RpcClient({ ompPath: "never", cwd: launch.cwd, lineageDir: launch.lineageDir,
      isolatedAgent: launch, onError: vi.fn(), onExit: vi.fn(), onFrame: vi.fn(), ...conflict })).toThrow(/Incompatible/);
  }
});

it.runIf(isolated)("does not accept a queued write, an uncorrelated reply or silence as negotiation", () => {
  const { rail, sent, fail } = harness();
  expect(rail.send({ type: "prompt", message: "not yet" })).toBe(false);
  expect(rail.receive({ type: "response", id: "wrong", command: "negotiate_protocol", success: true,
    data: { protocolVersion: 2 } })).toBe(false);
  expect(fail).toHaveBeenCalledWith(expect.stringContaining("unconfirmed"));
  expect(sent.map((frame) => frame.type)).toEqual(["negotiate_protocol"]);
  const silent = harness();
  silent.ack({ protocolVersion: 2 });
  vi.advanceTimersByTime(10_000);
  expect(silent.fail).toHaveBeenCalledWith(expect.stringContaining("set_host_tools timeout"));
  expect(silent.rail.ready).toBe(false);
});

it.runIf(isolated)("blocks even acknowledged rosters with a hidden extra capability, wrong model or borrowed history", () => {
  for (const override of [{ dumpTools: [...agentTools(), { name: "bash" }] }, { model: { id: "other" } },
    { messageCount: 1 }, { sessionFile: join(root, "outside") }]) {
    const { rail, ack, state, registered, fail } = harness();
    ack({ protocolVersion: 2 });
    ack(registered);
    expect(ack({ ...state, ...override })).toBe(false);
    expect(fail).toHaveBeenCalledOnce();
    expect(rail.ready).toBe(false);
  }
});

it.runIf(isolated)("rejects control inputs, runtime refresh and unregistered tool responses", () => {
  const { rail, ack, state, registered, fail, sent } = harness();
  ack({ protocolVersion: 2 });
  ack(registered);
  ack(state);
  expect(rail.ready).toBe(true);
  for (const cmd of [{ type: "bash" }, { type: "prompt", message: "  /new" }, { type: "prompt", message: "!id" },
    { type: "prompt", message: "ok", images: [] }, { type: "host_tool_result", id: "unknown" }]) {
    expect(rail.send(cmd)).toBe(false);
  }
  expect(rail.send({ type: "prompt", message: "see @/untrusted" })).toBe(true);
  expect(sent.at(-1)?.message).not.toContain("@");
  expect(rail.send({ type: "prompt", message: "another" })).toBe(false);
  ack({});
  expect(rail.receive({ type: "tools_changed" })).toBe(false);
  expect(fail).toHaveBeenCalledOnce();
});

it.runIf(isolated)("verifies omp-transport model provider and id on get_state and message_end", () => {
  const launch = buildAgentLaunch(
    { registryDir: root, agentId: randomUUID(), threadId: randomUUID(), epoch: 1 },
    {
      kind: "omp",
      provider: "anthropic",
      model: "claude-fable-5",
      thinkingLevel: "high",
      maxTokens: 4096,
      ompPath: "/usr/local/bin/omp",
    },
  );
  const sent: RpcFrame[] = [];
  const fail = vi.fn();
  const rail = new AgentRail(launch, (cmd) => { sent.push(cmd); return true; }, fail);
  const ack = (data: unknown) => {
    const cmd = sent.at(-1)!;
    return rail.receive({ type: "response", id: cmd.id, command: cmd.type, data, success: true });
  };
  const roster = agentTools();
  rail.start();
  expect(ack({ protocolVersion: 2 })).toBe(true);
  expect(ack({ toolNames: roster.map((t) => t.name) })).toBe(true);
  expect(ack({
    dumpTools: roster,
    sessionFile: join(launch.lineageDir, "session.jsonl"),
    messageCount: 0,
    hasPendingAsyncWork: false,
    queuedMessageCount: 0,
    model: { provider: "anthropic", id: "claude-fable-5" },
  })).toBe(true);
  expect(rail.ready).toBe(true);
  expect(rail.receive({
    type: "message_end",
    message: { role: "assistant", provider: "anthropic", model: "claude-fable-5" },
  })).toBe(true);
  expect(rail.receive({
    type: "message_end",
    message: { role: "assistant", provider: "openai", model: "gpt-other" },
  })).toBe(false);
  expect(fail).toHaveBeenCalledWith(expect.stringContaining("assistant identity changed"));
});
