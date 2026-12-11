import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { capabilityOverrideMessage, capabilityToolMutationMessage } from "@omp-ui/core";
import type { CapabilityOverrideRequest, CapabilityToolMutationRequest } from "@omp-ui/core";
import { CapabilityControlTracker } from "./capability-control-tracker";
import type { LiveEntry } from "./live-entry";

/** A minimal live entry double: tracker identity is the object, not its contents. */
function entry(): LiveEntry {
  return { kind: "rpc-ui" } as unknown as LiveEntry;
}

function toolRequest(overrides: Partial<CapabilityToolMutationRequest> = {}): CapabilityToolMutationRequest {
  return {
    id: "tool-1",
    processKey: "proc-1",
    sessionId: null,
    name: "read",
    enabled: false,
    expiresAt: Date.now() + 30_000,
    ...overrides,
  };
}

function overrideRequest(overrides: Partial<CapabilityOverrideRequest> = {}): CapabilityOverrideRequest {
  return {
    id: "ovr-1",
    processKey: "proc-1",
    sessionId: null,
    mcpServers: { drive: false },
    expiresAt: Date.now() + 30_000,
    ...overrides,
  };
}

function snapshot(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 1,
    processKey: "proc-1",
    sessionId: null,
    revision: 2,
    updatedAt: 0,
    ompVersion: "19.0.0",
    skillCommandsEnabled: true,
    skills: { status: "available", items: [] },
    tools: { status: "available", items: [] },
    magicKeywords: { status: "unavailable", reason: "missing-api" },
    mcpResources: { status: "unavailable", reason: "missing-api" },
    toolControl: "available",
    toolMutation: null,
    overrideMutation: null,
    ...overrides,
  };
}

describe("CapabilityControlTracker override lane (issue #1431)", () => {
  let registry: { sessions: unknown[] };

  beforeEach(() => {
    vi.useFakeTimers();
    registry = { sessions: [{ tabId: "tab-1" }] };
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function tracker(): CapabilityControlTracker {
    return new CapabilityControlTracker({
      registry: registry as never,
      getLive: () => undefined,
    });
  }

  it("settles applied only when the roster shows no masked server's tool enabled", () => {
    const t = tracker();
    const e = entry();
    const request = overrideRequest();
    const seen: string[] = [];
    t.trackOverride("tab-1", request, e, (result) => seen.push(result));
    // The masked server's tool still enabled → the ack waits.
    t.observe("tab-1", snapshot({
      overrideMutation: { id: request.id, mcpServers: request.mcpServers, status: "applied" },
      tools: { status: "available", items: [{ name: "drive.upload", enabled: true, mcpServerName: "drive", mcpToolName: "upload" }] },
    }) as never, e);
    expect(seen).toEqual([]);
    // Roster agrees → applied.
    t.observe("tab-1", snapshot({
      overrideMutation: { id: request.id, mcpServers: request.mcpServers, status: "applied" },
      tools: { status: "available", items: [{ name: "drive.upload", enabled: false, mcpServerName: "drive", mcpToolName: "upload" }] },
    }) as never, e);
    expect(seen).toEqual(["applied"]);
  });

  it("settles a refusal status from the override record without a roster check", () => {
    const t = tracker();
    const e = entry();
    const request = overrideRequest();
    const seen: string[] = [];
    t.trackOverride("tab-1", request, e, (result) => seen.push(result));
    t.observe("tab-1", snapshot({
      overrideMutation: { id: request.id, mcpServers: request.mcpServers, status: "busy" },
    }) as never, e);
    expect(seen).toEqual(["busy"]);
  });

  it("correlates its own override prompt in onSend without disturbing the tool lane", () => {
    const t = tracker();
    const e = entry();
    const request = overrideRequest();
    const seen: string[] = [];
    t.trackOverride("tab-1", request, e, (result) => seen.push(result));
    // A tool-lane-shaped message never captures the id.
    t.onSend("tab-1", { type: "prompt", id: "other", message: capabilityToolMutationMessage(toolRequest()) });
    // A refused response frame proves nothing — the mutation may still land.
    t.onFrame("tab-1", { type: "response", id: "other", success: false } as never, e);
    expect(seen).toEqual([]);
    // Our own prompt captures the id, and its refusal settles apply-failed.
    t.onSend("tab-1", { type: "prompt", id: "ours", message: capabilityOverrideMessage(request) });
    t.onFrame("tab-1", { type: "response", id: "ours", success: false } as never, e);
    expect(seen).toEqual(["apply-failed"]);
  });

  it("lands unconfirmed at the deadline", () => {
    const t = tracker();
    const e = entry();
    const request = overrideRequest({ expiresAt: Date.now() + 1_000 });
    const seen: string[] = [];
    t.trackOverride("tab-1", request, e, (result) => seen.push(result));
    vi.advanceTimersByTime(1_001);
    expect(seen).toEqual(["unconfirmed"]);
  });

  it("a process exit maps to stale when the record survives, not-live otherwise", () => {
    const t = tracker();
    const e = entry();
    const seen: string[] = [];
    t.trackOverride("tab-1", overrideRequest(), e, (result) => seen.push(result));
    t.onExit("tab-1");
    expect(seen).toEqual(["stale"]);

    registry.sessions = [];
    const t2 = tracker();
    const seen2: string[] = [];
    t2.trackOverride("tab-2", overrideRequest(), entry(), (result) => seen2.push(result));
    t2.onExit("tab-2");
    expect(seen2).toEqual(["not-live"]);
  });

  it("an entry mismatch never settles — a predecessor's publish cannot answer a successor", () => {
    const t = tracker();
    const request = overrideRequest();
    const seen: string[] = [];
    t.trackOverride("tab-1", request, entry(), (result) => seen.push(result));
    t.observe("tab-1", snapshot({
      overrideMutation: { id: request.id, mcpServers: request.mcpServers, status: "applied" },
    }) as never, entry());
    expect(seen).toEqual([]);
  });
});
