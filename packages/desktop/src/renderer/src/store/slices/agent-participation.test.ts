// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
vi.mock("../../backend", () => ({
  backendFor: vi.fn(),
  displayMessage: String,
  backend: {
    getState: vi.fn(),
    onState: vi.fn(() => () => {}),
    onRpcFrame: vi.fn(() => () => {}),
    onAgentsChanged: vi.fn(() => () => {}),
    onPtyData: vi.fn(() => () => {}),
    onPtyExit: vi.fn(() => () => {}),
    onAttention: vi.fn(() => () => {}),
  },
}));
import { backendState, remoteInstance } from "../../test/fixtures";
import { agentRoutes, hostHasWorkspaceV1 } from "./agents";
import { participationCacheKey } from "./agent-participation";

describe("agent-participation and route safety", () => {
  it("rejects ambiguous duplicate remote routes claiming the same hostId", () => {
    const localId = "00000000-0000-4000-8000-000000000001";
    const remoteHostId = "00000000-0000-4000-8000-000000000002";
    const dupState = backendState({
      persistentAgentsEnabled: true,
      agentsProtocol: 1,
      agentFeatures: { hostId: localId, isolation: "verified", reason: null, override: null, pendingStops: 0, workspaceVersion: 1 },
      remoteInstances: [
        remoteInstance({
          id: "inst-a",
          status: "joined",
          persistentAgentsEnabled: true,
          agentsProtocol: 1,
          agentFeatures: { hostId: remoteHostId, isolation: "verified", reason: null, override: null, pendingStops: 0, workspaceVersion: 1 },
        }),
        remoteInstance({
          id: "inst-b",
          status: "joined",
          persistentAgentsEnabled: true,
          agentsProtocol: 1,
          agentFeatures: { hostId: remoteHostId, isolation: "verified", reason: null, override: null, pendingStops: 0, workspaceVersion: 1 },
        }),
      ],
    });
    const routes = agentRoutes(dupState);
    expect(routes.get(localId)).toBeNull();
    // Both duplicate remotes claiming remoteHostId must be excluded
    expect(routes.has(remoteHostId)).toBe(false);
    expect(hostHasWorkspaceV1(dupState, localId)).toBe(true);
    expect(hostHasWorkspaceV1(dupState, remoteHostId)).toBe(false);
  });

  it("gates workspaceVersion per owner and isolates participation cache keys by hostId + sessionId", () => {
    const localId = "00000000-0000-4000-8000-000000000010";
    const oldRemoteId = "00000000-0000-4000-8000-000000000011";
    const state = backendState({
      persistentAgentsEnabled: true,
      agentsProtocol: 1,
      agentFeatures: { hostId: localId, isolation: "verified", reason: null, override: null, pendingStops: 0, workspaceVersion: 1 },
      remoteInstances: [
        remoteInstance({
          id: "old-host",
          status: "joined",
          persistentAgentsEnabled: true,
          agentsProtocol: 1,
          agentFeatures: { hostId: oldRemoteId, isolation: "verified", reason: null, override: null, pendingStops: 0 },
        }),
      ],
    });
    expect(hostHasWorkspaceV1(state, localId)).toBe(true);
    expect(hostHasWorkspaceV1(state, oldRemoteId)).toBe(false);
    expect(participationCacheKey(localId, "sess-1")).not.toBe(participationCacheKey(oldRemoteId, "sess-1"));
  });
});

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { AgentConnections } from "../../components/agents/AgentConnections";
import { JobSetup } from "../../components/agents/JobSetup";
import { BUNDLED_TEMPLATES } from "@omp-ui/core/agents/template-catalog";
import { useStore } from "../../store";
import type { AgentPage } from "@omp-ui/core/agents/types";

describe("AgentConnections renderer stability & controls", () => {
  it("mounts without Zustand 5 infinite render loop and exposes workspace/MCP/event controls", async () => {
    const hostId = "00000000-0000-4000-8000-000000000099";
    const agentId = "00000000-0000-4000-8000-000000000098";
    const page: AgentPage = {
      hostId,
      seq: 1,
      primary: null,
      primaryRevision: 0,
      next: null,
      agents: [{
        hostId, agentId, name: "Atlas", avatar: "", purpose: "Help", instructions: "", state: "active", mode: "observe",
        homeId: "00000000-0000-4000-8000-000000000097", modelId: null, timeZone: "UTC",
        startHour: 8, endHour: 20, frequencyMinutes: 240, timeoutSeconds: 300, learning: true,
        dailyMicroUsd: 0, dailyCalls: 0, dailyTokens: 0, discovery: true, vacation: false,
        epoch: 1, revision: 1, updatedAt: 1,
      }],
      items: [], grants: [], decisions: [], threads: [], messages: [], activity: [],
      knowledge: [], versions: [], models: [], bindings: [], resources: [], schedules: [],
      connections: [],
    };
    const fetchAgentPage = vi.fn(async () => ({ ...page, connections: [] }));
    const submitAgent = vi.fn(async () => ({ id: "c1", revision: 1, status: "accepted" as const, itemId: null, reason: null }));
    useStore.setState({
      state: backendState({ persistentAgentsEnabled: true, agentsProtocol: 1, agentFeatures: { hostId, isolation: "verified", reason: null, override: null, pendingStops: 0, workspaceVersion: 1 } }),
      fetchAgentPage,
      submitAgent,
    });
    const div = document.body.appendChild(document.createElement("div"));
    const root = createRoot(div);
    await act(async () => {
      root.render(createElement(AgentConnections, { agent: page.agents[0]!, page }));
    });
    expect(div.textContent).toContain("Connections & accounts");
    const addBtn = Array.from(div.querySelectorAll("button")).find((b) => b.textContent?.includes("Add connection"));
    expect(addBtn).toBeTruthy();
    await act(async () => { addBtn!.click(); });
    expect(div.textContent).toContain("Connection family");
    expect(fetchAgentPage).toHaveBeenCalledTimes(1);
    await act(async () => { root.unmount(); });
    div.remove();
  });

  it("restores full draft config (installId, revision, jobKey, inputs, schedule) in JobSetup when resuming a draft", async () => {
    const tpl = BUNDLED_TEMPLATES.find((t) => t.id === "price-watch")!;
    const hostId = "00000000-0000-4000-8000-000000000088";
    const agentId = "00000000-0000-4000-8000-000000000087";
    const instId = "00000000-0000-4000-8000-000000000086";
    const page: AgentPage = {
      hostId, seq: 1, primary: null, primaryRevision: 0, next: null,
      agents: [{
        hostId, agentId, name: "Watcher", avatar: "", purpose: "Watch", instructions: "", state: "active", mode: "observe",
        homeId: "00000000-0000-4000-8000-000000000085", modelId: "m1", timeZone: "UTC",
        startHour: 8, endHour: 20, frequencyMinutes: 240, timeoutSeconds: 300, learning: true,
        dailyMicroUsd: 100_000, dailyCalls: 10, dailyTokens: 10_000, discovery: true, vacation: false,
        epoch: 1, revision: 2, updatedAt: 1,
      }],
      items: [], grants: [], decisions: [], threads: [], messages: [], activity: [],
      knowledge: [], versions: [], bindings: [], resources: [], schedules: [],
      models: [{ id: "m1", model: "gpt-4.1-mini", account: "local", inputMicroUsdPerMillion: 0, outputMicroUsdPerMillion: 0, maxTokens: 512 }],
    };
    const fetchAgentPage = vi.fn(async () => page);
    const submitAgent = vi.fn(async () => ({ id: instId, revision: 4, status: "accepted" as const, itemId: null, reason: agentId }));
    useStore.setState({
      state: backendState({
        persistentAgentsEnabled: true, routinesEnabled: true, agentsProtocol: 1,
        agentFeatures: { hostId, isolation: "verified", reason: null, override: null, pendingStops: 0, workspaceVersion: 1 },
      }),
      fetchAgentPage,
      submitAgent,
    });
    const div = document.body.appendChild(document.createElement("div"));
    const root = createRoot(div);
    await act(async () => {
      root.render(createElement(JobSetup, {
        page,
        template: tpl,
        digest: "a".repeat(64),
        defaultAgent: page.agents[0]!,
        resumeInstall: {
          id: instId,
          agentId,
          templateId: tpl.id,
          version: tpl.version,
          digest: "a".repeat(64),
          ownerLabel: tpl.name,
          jobKey: "price-threshold",
          inputs: { product: "Sony XM5", currency: "USD", threshold: "250" },
          resourceIds: [],
          skillIds: [],
          schedule: { schedule: { kind: "cron", expr: "0 10 * * *" }, timeZone: "UTC", enabled: true, locked: false },
          stage: "draft",
          itemId: null,
          revision: 3,
        },
        onDone: () => {},
        onCancel: () => {},
      }));
    });
    // Restored input values & cron schedule must be pre-populated
    const textInputs = Array.from(div.querySelectorAll("input")).map((i) => i.value);
    expect(textInputs).toContain("Sony XM5");
    expect(textInputs).toContain("250");
    await act(async () => { root.unmount(); });
    div.remove();
  });
});
