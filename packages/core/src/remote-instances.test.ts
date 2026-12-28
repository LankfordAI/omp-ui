import { describe, expect, expectTypeOf, it } from "vitest";
import type { BrowserPaneEnsureResult } from "./browser-pane";
import {
  normalizeInstanceUrl,
  REMOTE_PROXY_CHANNELS,
  REMOTE_TAB_EVENTS,
  TAB_ROUTED_NOTIFIES,
  TAB_ROUTED_REQUESTS,
  validateTlsFingerprint,
} from "./remote-instances";
import { BACKEND_CHANNELS } from "./backend-channels";

it("proxies review source checks without routing discussions away from the sharing host", () => {
  expect(REMOTE_PROXY_CHANNELS.has("session:resolveReviewSources")).toBe(true);
  for (const channel of ["native-share:getReview", "native-share:editReview"]) {
    expect(REMOTE_PROXY_CHANNELS.has(channel)).toBe(false);
    expect(TAB_ROUTED_REQUESTS.has(channel)).toBe(false);
  }
  expect(REMOTE_TAB_EVENTS.has("native-share:reviewChanged")).toBe(false);
});

it("keeps agent consent, machine work and invalidations off the operator proxy", () => {
  expect([...REMOTE_PROXY_CHANNELS].filter((ch) => ch.startsWith("agents:"))).toEqual([
    "agents:get", "agents:command",
  ]);
  for (const ch of ["settings:setPersistentAgentsEnabled", "agents:changed", "remote-agents:changed", "remote-instance:request"]) {
    expect(REMOTE_PROXY_CHANNELS.has(ch), ch).toBe(false);
    expect(REMOTE_TAB_EVENTS.has(ch), ch).toBe(false);
  }
});

// The browser pane rides the remote-instance relay (#532, ADR-0028): every
// renderer-to-main pane channel is tab-routed and proxied, and both pane events
// are mirrored, so a joined instance's pane streams with one relay hop.

const PANE_NOTIFIES = [
  "browser-pane:subscribe",
  "browser-pane:resize",
  "browser-pane:input",
  "browser-pane:navigate",
  // The session-level visibility publish (#556).
  "browser-pane:set-open",
];

describe("browser pane routing sets", () => {
  it("routes the ensure and pick requests and the five notifies by their owning tab", () => {
    expect(TAB_ROUTED_REQUESTS.has("browser-pane:ensure")).toBe(true);
    expect(TAB_ROUTED_REQUESTS.has("browser-pane:pick")).toBe(true);
    for (const channel of PANE_NOTIFIES) expect(TAB_ROUTED_NOTIFIES.has(channel)).toBe(true);
  });

  it("proxies all seven routed pane channels to a joined instance", () => {
    for (const channel of ["browser-pane:ensure", "browser-pane:pick", ...PANE_NOTIFIES]) {
      expect(REMOTE_PROXY_CHANNELS.has(channel)).toBe(true);
    }
  });

  it("mirrors frames and state from a joined instance unchanged", () => {
    expect(REMOTE_TAB_EVENTS.has("browser-pane:frame")).toBe(true);
    expect(REMOTE_TAB_EVENTS.has("browser-pane:state")).toBe(true);
  });

  it("never carries the endpoint across the relay", () => {
    // Distributes over the union so a key on any one arm is caught.
    type KeysOfArms<T> = T extends unknown ? keyof T : never;
    expectTypeOf<Extract<KeysOfArms<BrowserPaneEnsureResult>, "cdpUrl">>().toBeNever();
    expectTypeOf<Extract<BrowserPaneEnsureResult, { cdpUrl: unknown }>>().toBeNever();
  });
});

// The device pane rides the same relay (#1006): its controls run on the
// instance that owns the tab, and its frames and state mirror back unchanged.
describe("device pane routing sets", () => {
  const DEVICE_REQUESTS = ["device-pane:ensure", "device-pane:act"];
  const DEVICE_NOTIFIES = ["device-pane:subscribe", "device-pane:input", "device-pane:set-open"];

  it("routes the device requests and notifies by their owning tab and proxies them", () => {
    for (const channel of DEVICE_REQUESTS) expect(TAB_ROUTED_REQUESTS.has(channel)).toBe(true);
    for (const channel of DEVICE_NOTIFIES) expect(TAB_ROUTED_NOTIFIES.has(channel)).toBe(true);
    for (const channel of [...DEVICE_REQUESTS, ...DEVICE_NOTIFIES]) {
      expect(REMOTE_PROXY_CHANNELS.has(channel)).toBe(true);
    }
  });

  it("mirrors device frames and state from a joined instance", () => {
    expect(REMOTE_TAB_EVENTS.has("device-pane:frame")).toBe(true);
    expect(REMOTE_TAB_EVENTS.has("device-pane:state")).toBe(true);
  });

  it("never proxies the device agent access setting to a joined instance", () => {
    expect(REMOTE_PROXY_CHANNELS.has("settings:setDeviceAgentAccess")).toBe(false);
  });

  it("never proxies settings:setFleetAgentHostTools to a joined instance (#1629)", () => {
    expect(REMOTE_PROXY_CHANNELS.has("settings:setFleetAgentHostTools")).toBe(false);
  });
});

describe("autoresearch proxy channels (issue #559)", () => {
  it("proxies the three Lab reads to a joined instance", () => {
    for (const channel of ["autoresearch:overview", "autoresearch:experiment", "autoresearch:runLog"]) {
      expect(REMOTE_PROXY_CHANNELS.has(channel)).toBe(true);
    }
  });
});

describe("sidebar snooze routing (issue #935)", () => {
  it("tab-routes session snooze to the owning instance", () => {
    expect(TAB_ROUTED_REQUESTS.has("session:setSnoozed")).toBe(true);
    expect(REMOTE_PROXY_CHANNELS.has("session:setSnoozed")).toBe(true);
  });

});

describe("session handoff proxy routing (issue #1858)", () => {
  const hostLegs = [
    "session:handoff-info",
    "session:handoff-stop",
    "session:handoff-git-open",
    "session:handoff-preflight",
    "session:handoff-git-cleanup",
    "session:handoff-finish",
    "session:handoff-mark-moved",
    "session:ingest-abort",
  ];

  it("proxies every source/target host leg and ingest abort to joined instances", () => {
    for (const channel of hostLegs) expect(REMOTE_PROXY_CHANNELS.has(channel), channel).toBe(true);
  });

  it("keeps acting-app orchestration, preview, and progress local-only", () => {
    for (const channel of ["session:handoffPreview", "session:continueOnHost", "session:handoffProgress"]) {
      expect(REMOTE_PROXY_CHANNELS.has(channel), channel).toBe(false);
      expect(TAB_ROUTED_REQUESTS.has(channel), channel).toBe(false);
      expect(REMOTE_TAB_EVENTS.has(channel), channel).toBe(false);
    }
  });
});

describe("knowledge vault channels (issue #764)", () => {
  // The registry and Obsidian's vault list are host-local: no vault:* channel
  // but the names-only list is proxied to a joined instance.
  it("never proxies a vault channel to a joined instance", () => {
    expect(REMOTE_PROXY_CHANNELS.has("vault:open")).toBe(false);
    expect(REMOTE_PROXY_CHANNELS.has("vault:add")).toBe(false);
    for (const channel of [
      "vault:detect",
      "vault:add",
      "vault:import",
      "vault:remove",
      "vault:setDefault",
      "vault:setHomeFolder",
      "vault:setWritesOutsideHome",
      "vault:open",
    ]) {
      expect(REMOTE_PROXY_CHANNELS.has(channel), channel).toBe(false);
    }
  });

  it("proxies the Knowledge home write and the vault names list (issue #766)", () => {
    expect(REMOTE_PROXY_CHANNELS.has("project:setKnowledgeHome")).toBe(true);
    expect(REMOTE_PROXY_CHANNELS.has("vault:names")).toBe(true);
  });
});

it("proxies the session card's change totals and host stats", () => {
  for (const channel of ["branch:diffStat", "host:stats"]) {
    expect(REMOTE_PROXY_CHANNELS.has(channel), channel).toBe(true);
  }
});

describe("fleet channels (issue #899)", () => {
  it("proxies only the host report and the tab-routed session summary", () => {
    expect(REMOTE_PROXY_CHANNELS.has("fleet:hostReport")).toBe(true);
    expect(REMOTE_PROXY_CHANNELS.has("fleet:sessionSummary")).toBe(true);
    expect(TAB_ROUTED_REQUESTS.has("fleet:sessionSummary")).toBe(true);
  });

  it("never proxies fleet orchestration to a joined instance", () => {
    for (const channel of ["fleet:dispatch", "fleet:machines", "fleet:dismissPending"]) {
      expect(REMOTE_PROXY_CHANNELS.has(channel), channel).toBe(false);
    }
  });

  it("proxies the ladder's owner-enforced channels (issue #901)", () => {
    for (const channel of ["fleet:exec", "fleet:projectManage", "fleet:grantRung", "fleet:grantRaise"]) {
      expect(REMOTE_PROXY_CHANNELS.has(channel), channel).toBe(true);
    }
  });

  it("never proxies grant edits, the audit, the manager ceremony, or ladder settings (issue #901)", () => {
    // A joined manager reaching these would set its own grant without the ceremony.
    for (const channel of [
      "fleet:grantSet",
      "fleet:grantRequest",
      "fleet:audit",
      "settings:setFleetExecEnabled",
      "settings:setFleetExecCeiling",
      "settings:setFleetProjectRoots",
      "settings:setFleetMachineTags",
      "fleet:pickProjectRoot",
    ]) {
      expect(REMOTE_PROXY_CHANNELS.has(channel), channel).toBe(false);
    }
  });

  it("proxies detached exec and the member's Provider key leg, never the local rollout (issue #905)", () => {
    for (const channel of ["fleet:execDetach", "fleet:execPoll", "fleet:providerKeys"]) {
      expect(REMOTE_PROXY_CHANNELS.has(channel), channel).toBe(true);
    }
    expect(REMOTE_PROXY_CHANNELS.has("fleet:rolloutProviderKeys")).toBe(false);
  });

  it("proxies the member update and poll legs, never the local orchestration", () => {
    for (const channel of ["fleet:updateMember", "fleet:updatePoll"]) {
      expect(REMOTE_PROXY_CHANNELS.has(channel), channel).toBe(true);
    }
    expect(REMOTE_PROXY_CHANNELS.has("fleet:updateMachine")).toBe(false);
  });

  it("proxies fleet send to the owner (#959)", () => {
    expect(REMOTE_PROXY_CHANNELS.has("fleet:send")).toBe(true);
  });

  it("never proxies per-peer invite, rung, revoke, or return-invite channels", () => {
    for (const channel of [
      "fleet:peerCreateInvite",
      "fleet:peerSetRung",
      "fleet:peerRevoke",
      "fleet:acceptReturnInvite",
      "fleet:dismissReturnInvite",
    ]) {
      expect(REMOTE_PROXY_CHANNELS.has(channel), channel).toBe(false);
    }
  });
  it("never proxies TLS, LAN advertise, discovery, or Tailscale info channels", () => {
    for (const channel of [
      "remote:setTlsMode",
      "remote:setAdvertiseLan",
      "fleet:discoverPeers",
      "remote:tailscaleInfo",
    ]) {
      expect(REMOTE_PROXY_CHANNELS.has(channel), channel).toBe(false);
    }
  });
  it("proxies the seven fleet git-bundle channels and keeps fleet:pullBranch local-only", () => {
    for (const channel of [
      "fleet:gitHasCommit",
      "fleet:gitBundlePushStart",
      "fleet:gitBundlePushChunk",
      "fleet:gitBundlePushFinish",
      "fleet:gitBundlePullStart",
      "fleet:gitBundlePullChunk",
      "fleet:gitBundlePullAbort",
    ]) {
      expect(REMOTE_PROXY_CHANNELS.has(channel), channel).toBe(true);
    }
    expect(REMOTE_PROXY_CHANNELS.has("fleet:pullBranch")).toBe(false);
  });
});

describe("normalizeInstanceUrl", () => {
  it("extracts ?t= tokens, ?pair= pairing codes, and ?fp= TLS fingerprints independently and together", () => {
    expect(normalizeInstanceUrl("http://192.168.1.10:4242")).toEqual({
      origin: "http://192.168.1.10:4242",
      token: null,
      pairingCode: null,
      tlsFingerprint: null,
    });
    expect(normalizeInstanceUrl("https://host.local:4242/?t=tok123")).toEqual({
      origin: "https://host.local:4242",
      token: "tok123",
      pairingCode: null,
      tlsFingerprint: null,
    });
    expect(normalizeInstanceUrl("https://host.local:4242/?pair=code_abc")).toEqual({
      origin: "https://host.local:4242",
      token: null,
      pairingCode: "code_abc",
      tlsFingerprint: null,
    });
    expect(normalizeInstanceUrl("http://host.local:4242/?t=tok123&pair=code_abc")).toEqual({
      origin: "http://host.local:4242",
      token: "tok123",
      pairingCode: "code_abc",
      tlsFingerprint: null,
    });
    const fp = "sha256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
    expect(normalizeInstanceUrl(`https://host.local:4242/?fp=${encodeURIComponent(fp)}`)).toEqual({
      origin: "https://host.local:4242",
      token: null,
      pairingCode: null,
      tlsFingerprint: fp,
    });
    expect(
      normalizeInstanceUrl(`https://host.local:4242/?t=tok123&pair=code_abc&fp=${encodeURIComponent(fp)}`),
    ).toEqual({
      origin: "https://host.local:4242",
      token: "tok123",
      pairingCode: "code_abc",
      tlsFingerprint: fp,
    });
    expect(normalizeInstanceUrl("http://host.local:4242/?t=&pair=&fp=")).toEqual({
      origin: "http://host.local:4242",
      token: null,
      pairingCode: null,
      tlsFingerprint: null,
    });
  });
});

describe("ephemeral session secret channels (ADR-0105)", () => {
  it("never puts plaintext secret entry in TAB_ROUTED_REQUESTS or REMOTE_PROXY_CHANNELS", () => {
    expect(TAB_ROUTED_REQUESTS.has("secret-request:answer-new")).toBe(false);
    expect(REMOTE_PROXY_CHANNELS.has("secret-request:answer-new")).toBe(false);
  });

  it("tab-routes held-secret answers, denials, and revocations (zero secret bytes)", () => {
    for (const channel of ["secret-request:answer-held", "secret:revoke", "secret:revoke-all"]) {
      expect(TAB_ROUTED_REQUESTS.has(channel), channel).toBe(true);
      expect(REMOTE_PROXY_CHANNELS.has(channel), channel).toBe(true);
    }
  });
});

describe("council roster channels (issue #1049)", () => {
  it("proxies the roster read and write to the instance that owns the registry", () => {
    for (const channel of ["council:roster", "council:roster:set"]) {
      expect(REMOTE_PROXY_CHANNELS.has(channel), channel).toBe(true);
    }
  });

  it("never proxies the council enable setting to a joined instance", () => {
    // Settings stay app-local, like every other settings:* channel.
    expect(REMOTE_PROXY_CHANNELS.has("settings:setCouncilEnabled")).toBe(false);
  });
});

describe("routines channels (ADR-0100 §8 amendment, #1306)", () => {
  const PROXIED_ROUTINE_CHANNELS = [
    "routines:create",
    "routines:dryRun",
    "routines:getState",
    "routines:remove",
    "routines:runNow",
    "routines:stopRun",
    "routines:testScript",
    "routines:toolCatalog",
    "routines:update",
  ];
  const LOCAL_ONLY_ROUTINE_CHANNELS = [
    "routines:focus",
    "routines:state",
    "remote-routines:state",
    "settings:setRoutineSpendDefaults",
    "settings:setRoutinesEnabled",
  ];

  it("proxies the nine routines:* request channels and models:readChat while keeping routine settings and events off the allowlist", () => {
    const routineChannels = Object.values(BACKEND_CHANNELS)
      .map((d) => d.channel)
      .filter(
        (c) =>
          c.startsWith("routines:") ||
          c === "remote-routines:state" ||
          c === "settings:setRoutinesEnabled" ||
          c === "settings:setRoutineSpendDefaults",
      );
    expect(routineChannels.sort()).toEqual([...PROXIED_ROUTINE_CHANNELS, ...LOCAL_ONLY_ROUTINE_CHANNELS].sort());
    for (const channel of PROXIED_ROUTINE_CHANNELS) {
      expect(REMOTE_PROXY_CHANNELS.has(channel), channel).toBe(true);
      expect(TAB_ROUTED_REQUESTS.has(channel), channel).toBe(false);
      expect(TAB_ROUTED_NOTIFIES.has(channel), channel).toBe(false);
      expect(REMOTE_TAB_EVENTS.has(channel), channel).toBe(false);
    }
    expect(REMOTE_PROXY_CHANNELS.has("models:readChat")).toBe(true);
    for (const channel of LOCAL_ONLY_ROUTINE_CHANNELS) {
      expect(REMOTE_PROXY_CHANNELS.has(channel), channel).toBe(false);
      expect(TAB_ROUTED_REQUESTS.has(channel), channel).toBe(false);
      expect(TAB_ROUTED_NOTIFIES.has(channel), channel).toBe(false);
      expect(REMOTE_TAB_EVENTS.has(channel), channel).toBe(false);
    }
  });
});

describe("editor media preview routing (#1756/#1757)", () => {
  it("proxies project media bytes and tab-routed session-local reads/checks", () => {
    expect(REMOTE_PROXY_CHANNELS.has("project-files:readBytes")).toBe(true);
    expect(TAB_ROUTED_REQUESTS.has("project-files:readBytes")).toBe(false);
    for (const channel of ["session:readLocalFile", "session:checkLocalFiles"]) {
      expect(TAB_ROUTED_REQUESTS.has(channel), channel).toBe(true);
      expect(REMOTE_PROXY_CHANNELS.has(channel), channel).toBe(true);
    }
  });
});

describe("swarm role models proxy channels (#1495)", () => {
  it("proxies project:setSwarmModels while keeping global settings:setSwarmModels host-local", () => {
    expect(REMOTE_PROXY_CHANNELS.has("project:setSwarmModels")).toBe(true);
    expect(TAB_ROUTED_REQUESTS.has("project:setSwarmModels")).toBe(false);
    expect(REMOTE_PROXY_CHANNELS.has("settings:setSwarmModels")).toBe(false);
  });
  it("proxies cross-host swarm worker lifecycle and tool reply channels while keeping swarm:workerToolCall out of REMOTE_TAB_EVENTS", () => {
    for (const channel of ["swarm:workerPark", "swarm:workerResume", "swarm:workerToolReply"]) {
      expect(REMOTE_PROXY_CHANNELS.has(channel), channel).toBe(true);
    }
    expect(REMOTE_TAB_EVENTS.has("swarm:workerToolCall")).toBe(false);
    expect(REMOTE_PROXY_CHANNELS.has("swarm:workerToolCall")).toBe(false);
  });
});

describe("validateTlsFingerprint", () => {
  it("accepts canonical 43-char base64url pins and trims surrounding whitespace", () => {
    const valid = "sha256:AbCdEf0123456789_-AbCdEf0123456789_-AbCdEf0";
    expect(validateTlsFingerprint(`  ${valid}\n`)).toBe(valid);
  });

  it("rejects standard base64 characters, wrong lengths, and missing sha256 prefix", () => {
    expect(() =>
      validateTlsFingerprint("sha256:AbCdEf0123456789+/AbCdEf0123456789+/AbCdEf="),
    ).toThrow(/sha256:/);
    expect(() => validateTlsFingerprint("sha256:too-short")).toThrow(/sha256:/);
    expect(() =>
      validateTlsFingerprint("AbCdEf0123456789_-AbCdEf0123456789_-AbCdEf0"),
    ).toThrow(/sha256:/);
  });

  it("keeps remote-instance:probeTls host-local (never proxied)", () => {
    expect(REMOTE_PROXY_CHANNELS.has("remote-instance:probeTls")).toBe(false);
  });
});
