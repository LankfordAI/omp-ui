import { parsePublicShareOrigin } from "@omp-ui/core/native-share";
import {
  CH,
  fleetRungAtLeast,
  redactFleetGrants,
  type BackendState,
  type ChannelTable,
  type ProjectGroup,
  type Registry,
  type RegistrySettings,
  type RemoteBind,
  type RemoteState,
  type RemoteTlsMode,
  type SessionSummary,
  type SpawnRequest,
} from "@omp-ui/core";
import {
  currentRemoteAuth,
  hashRemotePassword,
  mintRemoteToken,
  validateRemotePassword,
  type RemoteHost,
} from "@omp-ui/server";
import type { LiteSessions } from "./seams";
import type { FleetLegsHandle } from "./fleet-legs";

/**
 * The headless `lite` fleet member's RemoteHost (issue #1010): the ChannelTable
 * a joined owner talks to, built as the union of exactly three slices —
 *
 *  a. remote-access settings against this member's own Registry (the
 *     desktop's remote-handlers.ts glue, minus breadcrumbs);
 *  b. `instance:identity` with the member's stable id and version;
 *  c. `state:get`, merging LiteSessions.state() with the registry's own
 *     project grouping and modelFavorites exactly as MainBackend.buildState
 *     does — registry order, chats never in a group, favorites from the
 *     registry rather than whatever the sessions seam reported.
 *
 * Everything else the desktop table answers (desktop-only settings setters,
 * providers, vaults, artifacts, updates, …) is ABSENT from the table, never
 * stubbed with an error: the transport's own `unknown channel …` rejection is
 * what a joiner sees, which is the same contract the desktop gives an older
 * client. Routines channels come from the session bundle; host-local settings
 * setters (`settings:setRoutinesEnabled`, `settings:setRoutineSpendDefaults`)
 * stay off this table and mutate only through the OS-local control endpoint.
 */

/** The live remote-access listener, owned by serve.ts; mirrors RemoteServerManager's surface. */
export interface RemoteController {
  readonly state: RemoteState;
  /** Reconcile the listener with persisted settings (no-op when the target is unchanged). */
  apply(): Promise<void>;
  /** Stop and start even when settings are unchanged (token rotation). */
  restart(): Promise<void>;
}

export interface LiteBackendDeps {
  registry: Registry;
  sessions: LiteSessions;
  /** Stable join identity (issue #416): what a joiner compares against its own to detect `self`. */
  instanceId: string;
  /** The member's omp-ui version, reported as identity.version. */
  version: string;
  remote: RemoteController;
  /**
   * The fleet member-leg table (issue #1010 S4), merged into this host's
   * ChannelTable below the core channels. Absent = a member that answers no
   * fleet exec/terminal/project legs — every such channel is ABSENT, matching
   * the desktop giving an unupgraded client `unknown channel`.
   */
  fleet?: FleetLegsHandle;
}

type Sink = (channel: string, args: unknown[]) => void;

/** The settings subset BackendState broadcasts — remote credential and seed-marker keys excluded. */
type BroadcastSettings = Omit<
  RegistrySettings,
  | "memoryDefaultsSeeded"
  | "autoThinkingDefaultSeeded"
  | "telemetryThemesConsentId"
  | "hibernateManualDefaultSeeded"
  | "councilDefaultOnSeeded"
  | "swarmDefaultOnSeeded"
  | "themeAgentAccessDefaultOnSeeded"
  | "streamStallTenMinDefaultSeeded"
  | "transcriptStyleCleanDefaultSeeded"
  | "fleetCeilingUnifiedSeeded"
  | "settledRetentionDefaultSeeded"
  | "remoteEnabled"
  | "remoteBind"
  | "remotePort"
  | "remoteTlsMode"
  | "remoteAdvertiseLan"
  | "remotePublicOrigin"
  | "remoteToken"
  | "remotePasswordHash"
  | "remotePasswordSalt"
  | "instanceId"
  | "councilRoster"
  | "chatLastModel"
  | "chatLastThinkingLevel"
  | "webhooksEnabled"
  | "mcpEndpointEnabled"
>;

/** Registry settings minus the omit list — what `state:get` and `state:changed` may carry. */
export function broadcastSettings(registry: Registry): BroadcastSettings {
  const snapshot = registry.settingsSnapshot();
  // Destructure-away, mirroring the type-level Omit at runtime: the token and
  // password hash must never ride a broadcast or a `state:get` answer.
  const {
    memoryDefaultsSeeded: _m1,
    autoThinkingDefaultSeeded: _m2,
    telemetryThemesConsentId: _themeConsent,
    hibernateManualDefaultSeeded: _m3,
    councilDefaultOnSeeded: _m4,
    themeAgentAccessDefaultOnSeeded: _m5,
    streamStallTenMinDefaultSeeded: _m6,
    swarmDefaultOnSeeded: _m7,
    transcriptStyleCleanDefaultSeeded: _m8,
    fleetCeilingUnifiedSeeded: _m9,
    settledRetentionDefaultSeeded: _m10,
    remoteEnabled: _e,
    remoteBind: _b,
    remotePort: _p,
    remoteTlsMode: _tm,
    remoteAdvertiseLan: _al,
    remotePublicOrigin: _po,
    remoteToken: _t,
    remotePasswordHash: _ph,
    remotePasswordSalt: _ps,
    instanceId: _id,
    councilRoster: _cr,
    chatLastModel: _cm,
    chatLastThinkingLevel: _cl,
    webhooksEnabled: _w,
    mcpEndpointEnabled: _mcp,
    ...broadcast
  } = snapshot;
  return {
    ...broadcast,
    fleetExecEnabled: fleetRungAtLeast(broadcast.fleetExecCeiling, "full"),
    fleetGrants: redactFleetGrants(broadcast.fleetGrants),
    artifactLibraryEnabled: false,
    editorAllowOutsideProject: false,
    swarmEnabled: false,
    planReviewLoopMode: "off",
    planReviewLoopMaxExchanges: 5,
  };
}

export class LiteBackend implements RemoteHost {
  readonly #sinks = new Set<Sink>();
  #table: ChannelTable;
  /** The fleet member legs merged into the table; set at construction or via attachFleet. */
  #fleet: FleetLegsHandle | null;
  /** Serializes async merged state:changed broadcasts when a seam emits without full rows. */
  #stateChain: Promise<void> = Promise.resolve();
  #pendingAsyncState = 0;

  constructor(private readonly deps: LiteBackendDeps) {
    // One sessions subscription for the backend's whole life. When the seam's
    // `state:changed` payload already covers every non-chat registry session
    // (production `session-bundle/entry.ts`), merge and emit synchronously so
    // `state:changed` reaches WebSocket sinks strictly before a following
    // `rpc:frame` (`ready`) or `session:spawn` reply. Incomplete seam signals
    // fall back to `await this.state()` serialized on `#stateChain`.
    // The unsubscribe is dead by construction once close() drops the backend.
    deps.sessions.on((channel, args) => {
      if (channel !== CH.onStateChanged) {
        this.emit(channel, args);
        return;
      }
      const payload = args[0];
      if (coversRegistrySessions(deps.registry, payload)) {
        if (this.#pendingAsyncState === 0) {
          try {
            this.emit(channel, [mergeRegistryState(deps.registry, payload)]);
          } catch (err: unknown) {
            console.warn(`[host-lite] state:changed broadcast failed: ${String(err)}`);
          }
          return;
        }
        const merged = (() => {
          try {
            return { ok: true as const, value: mergeRegistryState(deps.registry, payload) };
          } catch (err: unknown) {
            return { ok: false as const, err };
          }
        })();
        this.#enqueueStateBroadcast(() => {
          if (!merged.ok) throw merged.err;
          this.emit(channel, [merged.value]);
        });
        return;
      }
      this.#enqueueStateBroadcast(async () => {
        this.emit(channel, [await this.state()]);
      });
    });
    this.#fleet = deps.fleet ?? null;
    this.#table = this.#buildTable();
  }

  /**
   * Merge the fleet legs built AFTER construction (issue #1010 integration):
   * the production terminals seam needs `backend.emit` to exist, so
   * serve builds the backend first, then hands the finished legs here. The
   * table is rebuilt through the same precedence as construction, so core
   * channels stay law over a leg that tries to shadow them; calling twice
   * replaces the previous legs wholesale.
   */
  attachFleet(legs: FleetLegsHandle): void {
    this.#fleet = legs;
    this.#table = this.#buildTable();
  }

  handlers(): ChannelTable {
    return this.#table;
  }

  addSink(sink: Sink): () => void {
    this.#sinks.add(sink);
    return () => this.#sinks.delete(sink);
  }

  /** Fan one host event out to every sink (the per-server transport fan-out). */
  emit(channel: string, args: unknown[]): void {
    for (const sink of this.#sinks) sink(channel, args);
  }

  /** The merged owner-facing BackendState: sessions rows over registry membership. */
  async state(): Promise<BackendState> {
    const base = await this.deps.sessions.state();
    return mergeRegistryState(this.deps.registry, base);
  }

  #enqueueStateBroadcast(run: () => void | Promise<void>): void {
    this.#pendingAsyncState += 1;
    this.#stateChain = this.#stateChain
      .then(run)
      .catch((err: unknown) => {
        console.warn(`[host-lite] state:changed broadcast failed: ${String(err)}`);
      })
      .finally(() => {
        this.#pendingAsyncState -= 1;
      });
  }

  #buildTable(): ChannelTable {
    const { registry, remote } = this.deps;
    // Sessions channels first, core channels after: the core's `state:get`,
    // `instance:identity` and `remote:*` always win over a seam that tries to
    // shadow them (see seams.ts). Fleet legs ride the same precedence — they
    // carry no key that collides with the core's, but the ordering keeps the
    // "core is law" rule a single readable line.
    const baseSpawn = this.deps.sessions.handlers[CH.spawnSession];
    const fleetCheck = this.#fleet?.check;
    const gatedSpawn =
      baseSpawn !== undefined
        ? (req: SpawnRequest) => {
            // Rung-2 gate (issue #901): a fleet-provenanced spawn arriving from
            // another instance needs dispatch access here. Fail closed when the
            // member has no fleet ladder check wired; local dispatches (same
            // instanceId) skip this gate.
            const provenance = req.fleet;
            if (provenance !== undefined && provenance.requestedBy.instanceId !== this.deps.instanceId) {
              if (fleetCheck === undefined) {
                throw new Error("fleet access refused — fleet dispatch gate is unavailable on this machine");
              }
              const gate = fleetCheck(provenance.requestedBy, "dispatch");
              if (!gate.ok) throw new Error(`fleet access refused — ${gate.reason}`);
            }
            return baseSpawn(req);
          }
        : undefined;
    const request = {
      ...this.deps.sessions.handlers,
      ...(this.#fleet?.request ?? {}),
      ...(gatedSpawn !== undefined ? { [CH.spawnSession]: gatedSpawn } : {}),
      [CH.getState]: () => this.state(),
      [CH.getInstanceIdentity]: () => ({
        instanceId: this.deps.instanceId,
        version: this.deps.version,
      }),
      // Remote-access settings (packages/desktop/src/main/remote-handlers.ts,
      // ported without the breadcrumb sink — a lite member has no Electron log).
      [CH.getRemoteState]: () => remote.state,
      [CH.setRemoteEnabled]: async (on: boolean) => {
        registry.setSetting("remoteEnabled", on);
        await remote.apply();
      },
      [CH.setRemoteBind]: async (bind: RemoteBind) => {
        registry.setSetting("remoteBind", bind);
        await remote.apply();
      },
      [CH.setRemotePort]: async (port: number) => {
        if (!Number.isInteger(port) || port < 1024 || port > 65535) {
          throw new Error("port must be a whole number between 1024 and 65535");
        }
        registry.setSetting("remotePort", port);
        await remote.apply();
      },
      [CH.setRemoteTlsMode]: async (mode: RemoteTlsMode) => {
        if (mode !== "off" && mode !== "self-signed" && mode !== "custom") {
          throw new Error(`invalid remote TLS mode "${String(mode)}"`);
        }
        registry.setSetting("remoteTlsMode", mode);
        await remote.apply();
      },
      [CH.setRemoteAdvertiseLan]: async (on: boolean) => {
        registry.setSetting("remoteAdvertiseLan", on);
        await remote.apply();
      },
      [CH.setRemotePublicOrigin]: async (origin: string) => {
        const parsed = parsePublicShareOrigin(origin);
        if (parsed === "invalid") {
          throw new Error("Public share URL must be a bare http:// or https:// origin (no path, query, or fragment).");
        }
        registry.setSetting("remotePublicOrigin", parsed ?? "");
        await remote.apply();
      },
      [CH.regenerateRemoteToken]: async () => {
        registry.setSetting("remoteToken", mintRemoteToken());
        await remote.restart();
      },
      [CH.setRemotePassword]: async (password: string) => {
        const problem = validateRemotePassword(password);
        if (problem !== null) throw new Error(problem);
        const { salt, hash } = hashRemotePassword(password);
        registry.setSettings({ remotePasswordHash: hash, remotePasswordSalt: salt });
        await remote.apply();
      },
      [CH.clearRemotePassword]: async () => {
        registry.setSettings({ remotePasswordHash: "", remotePasswordSalt: "" });
        await remote.apply();
      },
    };
    // The request auth context lives in the transport's @omp-ui/server copy,
    // not in the separately built session bundle. Do not elevate Fleet peers.
    delete request[CH.setPersistentAgentsEnabled];
    const getAgents = request[CH.getAgents];
    const commandAgent = request[CH.commandAgent];
    if (getAgents) {
      request[CH.getAgents] = (query) => {
        requireAgentOperator();
        return getAgents(query);
      };
    }
    if (commandAgent) {
      request[CH.commandAgent] = (command) => {
        requireAgentOperator();
        return commandAgent(command);
      };
    }
    // The spread union cannot name every RequestHandlers key; the channel keys
    // this table installs are exactly the CH entries above plus S2's seam.
    return {
      request: request as ChannelTable["request"],
      // Notify rails from both slices: S2's LiteSessions ships the pty/shell/
      // rpc/tabViewed channels; the fleet terminal write/size legs ride #fleet.
      // Same precedence as the request side — sessions first, fleet after; a
      // slice without either leaves the transport's ignore-every-notify shape
      // (dispatchNotify drops unknown channels).
      notify: {
        ...this.deps.sessions.notify,
        ...(this.#fleet?.notify ?? {}),
      } as ChannelTable["notify"],
    };
  }
}

function requireAgentOperator(): void {
  if (currentRemoteAuth()?.kind !== "shared") throw new Error("Authenticated operator required");
}

function coversRegistrySessions(registry: Registry, candidate: unknown): candidate is BackendState {
  if (candidate === null || typeof candidate !== "object") return false;
  const projects = (candidate as Partial<BackendState>).projects;
  if (!Array.isArray(projects)) return false;
  const present = new Set<string>();
  for (const group of projects) {
    if (group === null || typeof group !== "object" || !Array.isArray(group.sessions)) return false;
    for (const session of group.sessions) {
      if (session !== null && typeof session === "object" && typeof session.tabId === "string") {
        present.add(session.tabId);
      }
    }
  }
  const ephemeral = (candidate as Partial<BackendState>).ephemeralSessions;
  if (Array.isArray(ephemeral)) {
    for (const session of ephemeral) {
      if (session !== null && typeof session === "object" && typeof session.tabId === "string") {
        present.add(session.tabId);
      }
    }
  }
  for (const record of registry.sessions) {
    if (!record.chat && !present.has(record.tabId)) return false;
  }
  return true;
}

/**
 * Registry-membership merge, mirroring MainBackend.buildState: groups follow
 * `registry.projects` order; within a group sessions follow registry record
 * order (non-chat only); summaries come from LiteSessions.state() keyed by
 * tabId — the merge never invents a summary S2 did not report. Chats pass
 * through untouched (host-local, ADR-0059). The registry's own settings are
 * law over whatever the seam returned (desktop builds every field from the
 * registry), and the credential/omitted keys are stripped from the seam's
 * object at runtime too: S2 is a separate slice, and `remoteToken` must never
 * ride a broadcast even in a misbehaving payload.
 */
export function mergeRegistryState(registry: Registry, base: BackendState): BackendState {
  const rows = new Map<string, SessionSummary>();
  for (const group of base.projects) {
    for (const session of group.sessions) rows.set(session.tabId, session);
  }
  for (const session of base.ephemeralSessions ?? []) {
    rows.set(session.tabId, session);
  }
  const byProject = new Map<string, SessionSummary[]>();
  const ephemeralSessions: SessionSummary[] = [];
  for (const record of registry.sessions) {
    if (record.chat) continue;
    const row = rows.get(record.tabId);
    if (row === undefined) continue;
    if (record.ephemeralWorkspace != null) {
      ephemeralSessions.push(row);
      continue;
    }
    const bucket = byProject.get(record.projectCwd);
    if (bucket) bucket.push(row);
    else byProject.set(record.projectCwd, [row]);
  }
  const projects: ProjectGroup[] = registry.projects.map((project) => ({
    project,
    sessions: byProject.get(project.path) ?? [],
  }));
  const merged: Partial<BackendState> = { ...base };
  // An in-flight snapshot from before a local disable cannot re-advertise readiness.
  if (!registry.getSetting("persistentAgentsEnabled")) {
    delete merged.agentsProtocol;
    if (merged.agentFeatures?.override !== false) delete merged.agentFeatures;
  }
  // Runtime boundary against S2 payloads: BackendBroadcastSettings omits these
  // internal keys at the type level; strip them from the spread as well.
  for (const key of NEVER_BROADCAST_KEYS) delete (merged as Record<string, unknown>)[key];
  return {
    ...(merged as BackendState),
    ...broadcastSettings(registry),
    telemetryThemesEnabled: false,
    nativeSharingEnabled: false,
    guestSession: null,
    projects,
    ephemeralSessions,
    modelFavorites: registry.getFavorites(),
    // A lite member is joined; it never joins anyone (the fleet is one level deep).
    remoteInstances: [],
  };
}

const NEVER_BROADCAST_KEYS: readonly string[] = [
  "telemetryThemesConsentId",
  "remoteEnabled",
  "remoteBind",
  "remotePort",
  "remoteTlsMode",
  "remoteAdvertiseLan",
  "remotePublicOrigin",
  "remoteToken",
  "remotePasswordHash",
  "remotePasswordSalt",
  "instanceId",
  "webhooksEnabled",
  "mcpEndpointEnabled",
  "chatLastModel",
  "chatLastThinkingLevel",
  "councilRoster",
];

/**
 * The default LiteSessions for a member whose sessions slice (S2) has not been
 * injected: an honest empty backend — the registry's settings broadcast with no
 * session rows anywhere. Injecting a real S2 replaces this wholesale; nothing
 * here pretends to run or list sessions.
 */
export function registryOnlySessions(registry: Registry): LiteSessions {
  return {
    handlers: {},
    state: () => ({
      ...broadcastSettings(registry),
      telemetryThemesEnabled: false,
      nativeSharingEnabled: false,
      guestSession: null,
      projects: [],
      chats: [],
      spawnGate: { model: null, advisorModel: null },
      remoteInstances: [],
      fleetPending: [],
      fleetTerminals: [],
      swarms: [],
      planReviews: [],
    }),
    on: () => () => {},
    dispose: async () => {},
  };
}
