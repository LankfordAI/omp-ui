import { describe, expect, it } from "vitest";
import {
  authorizeGuestChannelTable,
  parseGuestDisplayName,
  projectStateForGuest,
  type GuestSessionResolver,
  type NativeShareGuestAuth,
} from "./native-share";
import type { BackendState } from "./types";

const GUEST: NativeShareGuestAuth = {
  kind: "guest",
  guestId: "guest-1",
  shareId: "share-1",
  tabId: "tab-1",
  role: "viewer",
  displayName: "Alex",
  hostLabel: "devbox",
  credentialDigest: "digest",
};

const ELIGIBLE: GuestSessionResolver = () => ({
  live: true,
  owned: true,
  local: true,
  private: false,
  chat: false,
  mode: "rpc",
});

function table() {
  const calls: Array<{ side: "request" | "notify"; channel: string; args: unknown[] }> = [];
  const request: Record<string, (...args: unknown[]) => unknown> = {};
  const notify: Record<string, (...args: unknown[]) => void> = {};
  for (const channel of [
    "state:get", "rpc:getState", "rpc:getMessages", "plan:read", "session:readDiff",
    "session:readDiffStat", "session:readFileLines", "settings:setNativeSharingEnabled",
    "session:delete", "agents:get", "fleet:discoverPeers",
  ]) {
    request[channel] = (...args: unknown[]) => {
      calls.push({ side: "request", channel, args });
      return channel === "state:get" ? { full: true } : { ok: channel };
    };
  }
  for (const channel of [
    "rpc:send", "tab:viewed", "browser-pane:subscribe", "pty:write", "browser-pane:input",
  ]) {
    notify[channel] = (...args: unknown[]) => {
      calls.push({ side: "notify", channel, args });
    };
  }
  return { table: { request, notify }, calls };
}

describe("authorizeGuestChannelTable", () => {
  it("passes non-guest callers through untouched", () => {
    const { table: base, calls } = table();
    const gated = authorizeGuestChannelTable(base, () => null, ELIGIBLE);
    expect(gated).toBe(base);
    gated.request["session:delete"]!("tab-1");
    gated.notify["pty:write"]!("tab-1", "echo hi");
    expect(calls).toHaveLength(2);
  });

  it("default-denies unknown and owner request channels for guests", () => {
    const { table: base, calls } = table();
    const gated = authorizeGuestChannelTable(base, () => GUEST, ELIGIBLE);
    for (const ch of ["settings:setNativeSharingEnabled", "session:delete", "agents:get", "fleet:discoverPeers"]) {
      expect(() => gated.request[ch]!("tab-1")).toThrow("Forbidden");
    }
    expect(calls).toEqual([]);
  });

  it("allows read channels only for the guest's own eligible tab", () => {
    const { table: base, calls } = table();
    const gated = authorizeGuestChannelTable(base, () => GUEST, ELIGIBLE);
    expect(gated.request["rpc:getState"]!("tab-1")).toEqual({ ok: "rpc:getState" });
    expect(() => gated.request["rpc:getState"]!("tab-2")).toThrow("Forbidden");
    expect(() => gated.request["rpc:getState"]!("tab-1")).not.toThrow();
    gated.request["state:get"]!();
    expect(calls.filter((c) => c.side === "request").map((c) => c.channel)).toEqual([
      "rpc:getState", "rpc:getState", "state:get",
    ]);
  });

  it("refuses reads when the shared session becomes ineligible", () => {
    const { table: base } = table();
    const gated = authorizeGuestChannelTable(base, () => GUEST, () => ({
      live: true, owned: true, local: true, private: true, chat: false, mode: "rpc",
    }));
    expect(() => gated.request["plan:read"]!("tab-1", "/x")).toThrow("Forbidden");
    expect(() => gated.request["state:get"]!()).toThrow("Forbidden");
  });

  it("enforces viewer vs participant rpc:send command types", () => {
    const { table: viewer, calls: viewerCalls } = table();
    const viewerGate = authorizeGuestChannelTable(viewer, () => GUEST, ELIGIBLE);
    viewerGate.notify["rpc:send"]!("tab-1", { type: "prompt", message: "hi" });
    viewerGate.notify["rpc:send"]!("tab-2", { type: "prompt", message: "hi" });
    expect(viewerCalls).toEqual([]);

    const { table: participantBase, calls } = table();
    const participantGate = authorizeGuestChannelTable(
      participantBase,
      () => ({ ...GUEST, role: "participant" }),
      ELIGIBLE,
    );
    for (const type of ["prompt", "follow_up", "steer", "abort"]) {
      participantGate.notify["rpc:send"]!("tab-1", { type, message: "hi" });
    }
    for (const cmd of [
      { type: "bash", command: "rm -rf /" },
      { type: "extension_ui_response", id: "1", result: "Approve" },
      { type: "set_model", model: "x" },
    ]) {
      participantGate.notify["rpc:send"]!("tab-1", cmd);
    }
    participantGate.notify["rpc:send"]!("tab-2", { type: "prompt", message: "hi" });
    expect(calls.map((c) => (c.args[1] as { type: string }).type)).toEqual([
      "prompt", "follow_up", "steer", "abort",
    ]);
  });

  it("restricts tab-scoped notifies and drops owner notifies", () => {
    const { table: base, calls } = table();
    const gated = authorizeGuestChannelTable(base, () => GUEST, ELIGIBLE);
    gated.notify["pty:write"]!("tab-1", "echo hi");
    gated.notify["browser-pane:input"]!("tab-1", {});
    gated.notify["tab:viewed"]!("client-1", "tab-1");
    gated.notify["tab:viewed"]!("client-1", "tab-2");
    gated.notify["browser-pane:subscribe"]!("tab-1", "client-1", true);
    gated.notify["browser-pane:subscribe"]!("tab-2", "client-1", true);
    expect(calls).toEqual([
      { side: "notify", channel: "tab:viewed", args: ["client-1", "tab-1"] },
      { side: "notify", channel: "browser-pane:subscribe", args: ["tab-1", "client-1", true] },
    ]);
  });
});

describe("projectStateForGuest", () => {
  const state = {
    telemetryThemesEnabled: true,
    nativeSharingEnabled: true,
    guestSession: null,
    projects: [
      {
        project: { path: "/repo" },
        sessions: [
          { tabId: "tab-1", title: "shared", private: true },
          { tabId: "tab-other", title: "other" },
        ],
      },
      { project: { path: "/other" }, sessions: [] },
    ],
    chats: [{ tabId: "chat-1" }],
    ephemeralSessions: [{ tabId: "ephemeral-1" }],
    remoteInstances: [{ id: "inst-1" }],
    fleetPeers: [{ peerId: "p" }],
    swarms: [{ id: "s" }],
    defaultMode: "rpc-ui",
  } as unknown as BackendState;

  it("projects only the single shared tab and strips owner state", () => {
    const result = projectStateForGuest(state, GUEST);
    expect(result.projects).toHaveLength(1);
    expect(result.projects[0]!.sessions).toHaveLength(1);
    expect(result.projects[0]!.sessions[0]!.tabId).toBe("tab-1");
    expect(result.projects[0]!.sessions[0]!.private).toBe(false);
    expect(result.chats).toEqual([]);
    expect(result.ephemeralSessions).toEqual([]);
    expect(result.remoteInstances).toEqual([]);
    expect(result.fleetPeers).toEqual([]);
    expect(result.swarms).toEqual([]);
    expect(result.telemetryThemesEnabled).toBe(false);
    expect(result.nativeSharingEnabled).toBe(false);
    expect(result.guestSession).toMatchObject({
      guestId: "guest-1",
      shareId: "share-1",
      tabId: "tab-1",
      role: "viewer",
      displayName: "Alex",
      hostLabel: "devbox",
    });
    expect(result.projects).toHaveLength(1);
    expect(result.storedThemes).toEqual([]);
    expect(result.htmlArtifactScripts).toBe(false);
    expect(result.artifactLibraryEnabled).toBe(false);
  });
});

describe("parseGuestDisplayName", () => {
  it("trims and rejects control characters and oversized names", () => {
    expect(parseGuestDisplayName("  Alex  ")).toBe("Alex");
    expect(parseGuestDisplayName("")).toBeNull();
    expect(parseGuestDisplayName("A\u0000B")).toBeNull();
    expect(parseGuestDisplayName("x".repeat(49))).toBeNull();
    expect(parseGuestDisplayName(42)).toBeNull();
  });
});
