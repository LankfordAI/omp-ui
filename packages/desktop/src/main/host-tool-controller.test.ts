import { afterEach, describe, expect, it, vi } from "vitest";
import { HostToolController } from "./host-tool-controller";
import { createRpcLiveEntry, type RpcLiveEntry } from "./live-entry";
import { ownedSessionRecord } from "./test/fixtures";
import { sessionToolAccess, type RpcFrame } from "@omp-ui/core";

const controllers: HostToolController[] = [];
afterEach(() => {
  for (const controller of controllers.splice(0)) controller.close();
  vi.useRealTimers();
});

function fixture() {
  let enabled = true;
  const entry = createRpcLiveEntry(
    ownedSessionRecord(),
    sessionToolAccess({ enabled: true, requestedByKind: null }),
    true,
  );
  let current: RpcLiveEntry | null = entry;
  const sent: RpcFrame[] = [];
  const errors: string[] = [];
  let failSend = false;
  entry.rpc = {
    send: (command: RpcFrame) => {
      if (failSend) throw new Error("pipe closed");
      sent.push(command);
    },
  } as never;
  const controller = new HostToolController({
    enabled: () => enabled,
    current: () => current,
    error: (_tab, message) => errors.push(message),
  });
  controllers.push(controller);
  const initial = controller.initial(entry, {
    vault: true,
    sessions: true,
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
    setFailSend: (value: boolean) => {
      failSend = value;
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
      sessions: true,
      fleet: true,
      device: true,
      theme: false,
      issues: false,
      artifacts: false,
      artifactCapture: false,
      routines: false,
      swarmRole: "none",
      planReviewRole: "none",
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

  it("serializes concurrent artifact toggle, artifactCapture, and coordinator role upgrade without clobbering any option", async () => {
    const f = fixture();
    f.controller.ready(f.entry);
    f.ack(f.initial);
    expect((f.initial.tools as Array<{ name: string }>).map((t) => t.name)).not.toContain("omp-ui_artifact_capture");

    // Enable artifactCapture mid-session while artifacts are on.
    const captureOn = f.controller.setArtifactCapture(f.entry, true);
    await Promise.resolve();
    expect(f.sent).toHaveLength(1);
    expect((f.sent[0]!.tools as Array<{ name: string }>).map((t) => t.name)).toContain("omp-ui_artifact_capture");
    f.ack(f.sent[0]!);
    expect(await captureOn).toBe(true);
    // Idempotent when already acknowledged.
    expect(await f.controller.setArtifactCapture(f.entry, true)).toBe(true);
    expect(f.sent).toHaveLength(1);

    // Concurrent artifact flip off + swarmRole upgrade in the same turn strips capture while keeping desiredArtifactCapture.
    const artifactDone = f.enable(false);
    const swarmDone = f.controller.setSwarmRole(f.entry, "coordinator");
    await Promise.resolve();

    expect(f.sent).toHaveLength(2);
    const tools = (f.sent[1]!.tools as Array<{ name: string }>).map((t) => t.name);
    expect(tools).toContain("omp-ui_swarm");
    expect(tools).toContain("omp-ui_swarm_post");
    expect(tools).toContain("omp-ui_swarm_read");
    expect(tools).not.toContain("omp-ui_artifact_capture");

    f.ack(f.sent[1]!);
    expect(await swarmDone).toBe(true);
    await artifactDone;
    expect(f.entry.hostToolOptions).toMatchObject({
      artifacts: false,
      artifactCapture: true,
      swarmRole: "coordinator",
    });

    // Subsequent artifact toggle preserves swarmRole === "coordinator" and restores omp-ui_artifact_capture.
    const reEnable = f.enable(true);
    await Promise.resolve();
    expect(f.sent).toHaveLength(3);
    const tools2 = (f.sent[2]!.tools as Array<{ name: string }>).map((t) => t.name);
    expect(tools2).toContain("omp-ui_swarm");
    expect(tools2).toContain("omp-ui_artifact_capture");
    f.ack(f.sent[2]!);
    await reEnable;
    expect(f.entry.hostToolOptions).toMatchObject({
      artifacts: true,
      artifactCapture: true,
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

  it("never reports a refused, timed-out, or unsendable role registration as acknowledged on retry", async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.controller.ready(f.entry);
    f.ack(f.initial);

    // Refusal: the retry must send a fresh set_host_tools and only succeed on its own ack.
    const refused = f.controller.setSwarmRole(f.entry, "coordinator");
    await Promise.resolve();
    expect(f.sent).toHaveLength(1);
    f.ack(f.sent[0]!, false);
    expect(await refused).toBe(false);
    const retry = f.controller.setSwarmRole(f.entry, "coordinator");
    await Promise.resolve();
    expect(f.sent).toHaveLength(2);
    f.ack(f.sent[1]!);
    expect(await retry).toBe(true);
    // A genuinely acknowledged identical role is idempotent: no extra frame.
    expect(await f.controller.setSwarmRole(f.entry, "coordinator")).toBe(true);
    expect(f.sent).toHaveLength(2);

    // Timeout: same contract.
    const timedOut = f.controller.setSwarmRole(f.entry, "none");
    await Promise.resolve();
    expect(f.sent).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await timedOut).toBe(false);
    const afterTimeout = f.controller.setSwarmRole(f.entry, "none");
    await Promise.resolve();
    expect(f.sent).toHaveLength(4);
    f.ack(f.sent[3]!);
    expect(await afterTimeout).toBe(true);

    // Send failure: same contract.
    f.setFailSend(true);
    const unsendable = f.controller.setSwarmRole(f.entry, "coordinator");
    await Promise.resolve();
    expect(await unsendable).toBe(false);
    f.setFailSend(false);
    const afterSendFailure = f.controller.setSwarmRole(f.entry, "coordinator");
    await Promise.resolve();
    expect(f.sent).toHaveLength(5);
    f.ack(f.sent[4]!);
    expect(await afterSendFailure).toBe(true);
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

  it("queues setArtifactCapture called before initial() and settles cleanly on ack, rejection, timeout, and forget", async () => {
    vi.useFakeTimers();
    const sent: Array<Record<string, unknown>> = [];
    const entry = {
      kind: "rpc-ui",
      record: { tabId: "tab-cap" },
      rpc: { send: (cmd: object) => sent.push(cmd as Record<string, unknown>) },
      hostToolsReady: false,
      hostToolOptions: null,
      artifactHostToolsEpoch: -1,
      artifactAuthoringError: null,
    } as unknown as RpcLiveEntry;
    let current: RpcLiveEntry | null = entry;
    const controller = new HostToolController({
      enabled: () => true,
      current: (id) => (id === "tab-cap" ? current : null),
      error: () => {},
    });
    controllers.push(controller);

    const preCapture = controller.setArtifactCapture(entry, true);
    const initialCmd = controller.initial(entry, {
      vault: false,
      fleet: false,
      device: false,
      theme: false,
      issues: false,
      artifacts: true,
      artifactCapture: false,
      routines: false,
      swarmRole: "none",
    }) as Record<string, unknown>;

    expect((initialCmd.tools as Array<{ name: string }>).map((t) => t.name)).toContain("omp-ui_artifact_capture");
    controller.ready(entry);
    controller.observe(entry, {
      type: "response",
      id: initialCmd.id,
      command: "set_host_tools",
      success: true,
    });
    expect(await preCapture).toBe(true);

    // Rejection -> false
    const rejected = controller.setArtifactCapture(entry, false);
    await Promise.resolve();
    expect(sent).toHaveLength(1);
    controller.observe(entry, { type: "response", id: sent[0]!.id, command: "set_host_tools", success: false, error: "no" });
    expect(await rejected).toBe(false);

    // Timeout -> false
    const timedOut = controller.setArtifactCapture(entry, false);
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await timedOut).toBe(false);

    // Forget -> false
    const forgotten = controller.setArtifactCapture(entry, false);
    await Promise.resolve();
    current = null;
    controller.forget(entry);
    expect(await forgotten).toBe(false);
  });

  it("keeps the two canvas scopes apart", async () => {
    const f = fixture();
    f.controller.ready(f.entry);
    f.ack(f.initial);
    const setting = f.controller.setCanvas(f.entry, "shared", "view");
    await Promise.resolve();
    const command = f.sent.at(-1) as RpcFrame & { tools: { name: string }[] };
    const canvasTools = command.tools.map((tool) => tool.name).filter((name) => name.includes("canvas_"));
    expect(canvasTools).toHaveLength(4);
    expect(canvasTools.every((name) => name.startsWith("omp-ui_shared_canvas_"))).toBe(true);
    f.ack(command);
    expect(await setting).toBe(true);
    expect(f.entry.hostToolOptions).not.toHaveProperty("soloCanvas");
  });
});
