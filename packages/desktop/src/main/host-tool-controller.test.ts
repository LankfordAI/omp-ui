import { afterEach, describe, expect, it, vi } from "vitest";
import { HostToolController } from "./host-tool-controller";
import { createRpcLiveEntry, type RpcLiveEntry } from "./live-entry";
import { ownedSessionRecord } from "./test/fixtures";
import { fleetToolAccess, type RpcFrame } from "@omp-ui/core";

const controllers: HostToolController[] = [];
afterEach(() => {
  for (const controller of controllers.splice(0)) controller.close();
  vi.useRealTimers();
});

function fixture() {
  let enabled = true;
  const entry = createRpcLiveEntry(
    ownedSessionRecord(),
    fleetToolAccess({ chat: false, agentDispatchEnabled: true, requestedByKind: null }),
  );
  let current: RpcLiveEntry | null = entry;
  const sent: RpcFrame[] = [];
  const errors: string[] = [];
  entry.rpc = { send: (command: RpcFrame) => sent.push(command) } as never;
  const controller = new HostToolController({
    enabled: () => enabled,
    current: () => current,
    error: (_tab, message) => errors.push(message),
  });
  controllers.push(controller);
  const initial = controller.initial(entry, {
    vault: true,
    fleet: true,
    device: true,
    theme: false,
    issues: false,
    artifacts: true,
    routines: false,
    swarmRole: "none",
  }) as RpcFrame;
  const ack = (command: RpcFrame, success = true) =>
    controller.observe(entry, {
      type: "response",
      id: command.id,
      command: "set_host_tools",
      success,
      ...(!success ? { error: "runtime refused roster" } : {}),
    });
  return {
    entry,
    sent,
    errors,
    controller,
    initial,
    ack,
    enable: (value: boolean) => {
      enabled = value;
      return controller.sync(value);
    },
    replace: () => {
      current = null;
    },
  };
}

describe("HostToolController", () => {
  it("keeps pending authoring unavailable and sends no hot commands before ready", async () => {
    const f = fixture();
    const off = f.enable(false);
    f.ack(f.initial);
    await Promise.resolve();
    expect(f.sent).toEqual([]);
    expect(f.entry.artifactHostToolsEpoch).toBe(-1);
    f.controller.ready(f.entry);
    await Promise.resolve();
    expect(f.sent[0]).toMatchObject({ type: "set_host_tools" });
    f.ack(f.sent[0]!);
    await off;
    expect(f.entry.hostToolOptions).toEqual({
      vault: true,
      fleet: true,
      device: true,
      theme: false,
      issues: false,
      artifacts: false,
      routines: false,
      swarmRole: "none",
    });
    expect(f.entry.artifactHostToolsEpoch).toBe(f.controller.currentEpoch);
  });

  it("coalesces rapid artifact desires without allowing an old acknowledgement to enable authoring", async () => {
    const f = fixture();
    f.controller.ready(f.entry);
    const off = f.enable(false);
    const on = f.enable(true);
    const offAgain = f.enable(false);
    f.ack(f.initial);
    expect(f.entry.artifactHostToolsEpoch).toBe(-1);
    await Promise.resolve();
    expect(f.sent).toHaveLength(1);
    f.ack(f.sent[0]!);
    await Promise.all([off, on, offAgain]);
    expect(f.entry.hostToolOptions?.artifacts).toBe(false);
    expect(f.entry.hostToolOptions?.vault).toBe(true);
    expect(f.entry.hostToolOptions?.fleet).toBe(true);
    expect(f.entry.hostToolOptions?.device).toBe(true);
    expect(f.entry.artifactAuthoringError).toBeNull();
  });

  it("serializes concurrent artifact toggle and coordinator role upgrade without clobbering either option", async () => {
    const f = fixture();
    f.controller.ready(f.entry);
    f.ack(f.initial);

    // Concurrent artifact flip + swarmRole upgrade in the same turn
    const artifactDone = f.enable(false);
    const swarmDone = f.controller.setSwarmRole(f.entry, "coordinator");
    await Promise.resolve();

    expect(f.sent).toHaveLength(1);
    const tools = (f.sent[0]!.tools as Array<{ name: string }>).map((t) => t.name);
    expect(tools).toContain("omp-ui_swarm");
    expect(tools).toContain("omp-ui_swarm_post");
    expect(tools).toContain("omp-ui_swarm_read");
    expect(tools).not.toContain("omp-ui_artifact_capture");

    f.ack(f.sent[0]!);
    expect(await swarmDone).toBe(true);
    await artifactDone;
    expect(f.entry.hostToolOptions).toMatchObject({
      artifacts: false,
      swarmRole: "coordinator",
    });

    // Subsequent artifact toggle preserves swarmRole === "coordinator"
    const reEnable = f.enable(true);
    await Promise.resolve();
    expect(f.sent).toHaveLength(2);
    const tools2 = (f.sent[1]!.tools as Array<{ name: string }>).map((t) => t.name);
    expect(tools2).toContain("omp-ui_swarm");
    expect(tools2).toContain("omp-ui_artifact_capture");
    f.ack(f.sent[1]!);
    await reEnable;
    expect(f.entry.hostToolOptions).toMatchObject({
      artifacts: true,
      swarmRole: "coordinator",
    });
  });

  it("reports rejection, timeout, and forget cleanly without hanging waiters", async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.controller.ready(f.entry);
    f.ack(f.initial, false);
    expect(f.entry.artifactAuthoringError).toBe("runtime refused roster");

    const swarmTimeout = f.controller.setSwarmRole(f.entry, "coordinator");
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await swarmTimeout).toBe(false);

    const pending = f.enable(false);
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(30_000);
    await pending;
    expect(f.entry.artifactAuthoringError).toContain("timed out");

    const nextSwarm = f.controller.setSwarmRole(f.entry, "none");
    const nextArtifact = f.enable(true);
    await Promise.resolve();
    f.replace();
    f.controller.forget(f.entry);
    f.ack(f.sent.at(-1)!);
    expect(await nextSwarm).toBe(false);
    await nextArtifact;
    expect(f.entry.artifactAuthoringError).not.toBeNull();
  });

  it("queues setSwarmRole called before initial() and resolves once OMP acks the initial roster", async () => {
    const sent: Array<Record<string, unknown>> = [];
    const entry = {
      kind: "rpc-ui",
      record: { tabId: "tab-boot" },
      rpc: { send: (cmd: object) => sent.push(cmd as Record<string, unknown>) },
      hostToolsReady: false,
      hostToolOptions: null,
      artifactHostToolsEpoch: -1,
      artifactAuthoringError: null,
    } as unknown as RpcLiveEntry;
    const controller = new HostToolController({
      enabled: () => false,
      current: (id) => (id === "tab-boot" ? entry : null),
      error: () => {},
    });

    const swarmDone = controller.setSwarmRole(entry, "coordinator");
    const initialCmd = controller.initial(entry, {
      vault: false,
      fleet: false,
      device: false,
      theme: false,
      issues: false,
      artifacts: false,
      routines: false,
      swarmRole: "none",
    }) as Record<string, unknown>;

    const tools = (initialCmd.tools as Array<{ name: string }>).map((t) => t.name);
    expect(tools).toContain("omp-ui_swarm");
    expect(tools).toContain("omp-ui_swarm_post");
    expect(tools).toContain("omp-ui_swarm_read");

    controller.ready(entry);
    controller.observe(entry, {
      type: "response",
      id: initialCmd.id,
      command: "set_host_tools",
      success: true,
    });
    expect(await swarmDone).toBe(true);
  });
});
