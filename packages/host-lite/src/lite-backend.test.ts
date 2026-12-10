import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CH, Registry, type BackendState, type RemoteState } from "@omp-ui/core";
import { LiteBackend, broadcastSettings } from "./lite-backend";
import type { LiteSessions } from "./seams";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-lite-backend-"));
  dirs.push(dir);
  return dir;
}

const idleRemoteState: RemoteState = {
  status: "stopped",
  enabled: false,
  bind: "localhost",
  port: 4677,
  token: "tok",
  hasPassword: false,
  urls: [],
  tokenUrls: [],
  webBundleMissing: false,
  error: null,
};

describe("LiteBackend editorAllowOutsideProject pin (#1693)", () => {
  it("pins editorAllowOutsideProject to false in broadcastSettings, state(), and state:changed broadcasts even when registry is true", async () => {
    const dir = tempDir();
    const registry = Registry.load(path.join(dir, "registry.json"));
    registry.setSetting("editorAllowOutsideProject", true);

    expect(broadcastSettings(registry).editorAllowOutsideProject).toBe(false);

    const emitSessionState: { fn: ((channel: string, args: unknown[]) => void) | null } = { fn: null };
    const sessions: LiteSessions = {
      handlers: {},
      state: () =>
        ({
          projects: [],
          chats: [],
          ephemeralSessions: [],
          spawnGate: { model: null, advisorModel: null },
          remoteInstances: [],
          fleetPending: [],
          fleetTerminals: [],
          swarms: [],
          planReviews: [],
          editorAllowOutsideProject: true,
        }) as unknown as BackendState,
      on: (cb) => {
        emitSessionState.fn = cb;
        return () => {
          emitSessionState.fn = null;
        };
      },
      dispose: async () => {},
    };

    const backend = new LiteBackend({
      registry,
      version: "0.0.0",
      instanceId: "lite-test-1",
      sessions,
      remote: {
        state: idleRemoteState,
        apply: async () => {},
        restart: async () => {},
      },
    });

    const initialState = await backend.state();
    expect(initialState.editorAllowOutsideProject).toBe(false);

    const broadcasted: BackendState[] = [];
    const unsubscribe = backend.addSink((channel, args) => {
      if (channel === CH.onStateChanged) {
        broadcasted.push(args[0] as BackendState);
      }
    });

    emitSessionState.fn?.(CH.onStateChanged, [
      {
        ...initialState,
        editorAllowOutsideProject: true,
      },
    ]);

    expect(broadcasted).toHaveLength(1);
    expect(broadcasted[0]?.editorAllowOutsideProject).toBe(false);
    unsubscribe();
  });
});

describe("LiteBackend settled retention broadcast omission (#1702)", () => {
  it("omits settledRetentionDefaultSeeded while broadcasting settledRetentionDays, graceFloorMs, and noticeSeen", () => {
    const dir = tempDir();
    const registry = Registry.load(path.join(dir, "registry.json"));
    const broadcast = broadcastSettings(registry) as Record<string, unknown>;
    expect("settledRetentionDefaultSeeded" in broadcast).toBe(false);
    expect(broadcast.settledRetentionDays).toBe(30);
    expect(broadcast.settledRetentionGraceFloorMs).toBeNull();
    expect(broadcast.settledRetentionNoticeSeen).toBe(true);
  });
});
