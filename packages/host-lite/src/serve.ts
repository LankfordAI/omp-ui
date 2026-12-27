import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import {
  CH,
  FLEET_MACHINE_TAG_PATTERN,
  FLEET_PAIR_QUERY_PARAM,
  FleetPairingInviteManager,
  FleetPeerStore,
  fleetEffectiveRung,
  fleetGrantOf,
  fleetRungAtLeast,
  isUnsafeFleetId,
  parseFleetMachineTags,
  parseFleetProjectRoots,
  redactFleetGrants,
  Registry,
  resolveRepositoryKey,
  sweepOrphanFleetWorkspaces,
  type FleetPairingInviteView,
  type RemoteBind,
  type RemoteState,
  type RemoteTlsMode,
} from "@omp-ui/core";
import { mintRemoteToken, type FleetPeerAuth } from "@omp-ui/server";
import { applyAgentsEnvOverride, stopOfflineAgents } from "./agents-gate";
import { ensureInstanceId, ensureLiteHome, resolveLiteHome } from "./config";
import { acquireDataDirLockAsync, type DataDirLock } from "./data-dir-lock";
import { startLocalControlServer, type LocalControlServer } from "./local-control";
import { LiteBackend, registryOnlySessions } from "./lite-backend";
import { LiteRemoteServer } from "./remote-server";
import type { FleetLegsHandle } from "./fleet-legs";
import type { LiteAccessControl, LiteAccessStatus, LiteKeyCipher, LiteSessions } from "./seams";

export { applyAgentsEnvOverride };

/**
 * The headless `lite` fleet member's boot (issue #1010): data dir → registry →
 * stable instance id → the sessions seam (S2; injected, defaults to an honest
 * empty backend) → LiteBackend as RemoteHost → the remote listener on the
 * bind/port/token persisted in the member's own settings. `omp-ui-lite serve`
 * calls this and nothing else does; tests boot the same pipeline with fakes.
 */

export interface LiteServeOptions {
  /** Overrides the `OMP_UI_LITE_HOME`/appData-derived data dir. */
  dataDir?: string;
  /** The version `instance:identity` reports; default from this package's manifest. */
  version?: string;
  /** S2's sessions slice; absent = a member that broadcasts its registry and no session rows. */
  sessions?: LiteSessions;
  /** S3's sealed-secret codec; threaded to the handle for stores that need it, used by nothing yet. */
  cipher?: LiteKeyCipher;
  /**
   * The fleet member-leg table (S4), for tests: a pre-built handle is attached
   * to the backend before the listener starts; absent/null = no fleet channels
   * (owners see `unknown channel`, the same contract an unupgraded desktop
   * gives). Production uses `buildFleet` instead — legs cannot exist before
   * the backend does (their terminal fan-out emits through it).
   */
  fleet?: FleetLegsHandle | null;
  /**
   * Production seam: build the member legs once the backend exists. Called
   * after LiteBackend construction and BEFORE the listener starts, and the
   * handle is attached to the backend before serving, so joined owners see the
   * fleet channels from their very first request. A rejection degrades to a
   * legs-absent member with one log line — broken exec must not prevent the
   * box from joining and being watched.
   */
  buildFleet?: (ctx: {
    backend: LiteBackend;
    sessions: LiteSessions;
    registry: Registry;
    dataDir: string;
    version: string;
    peers: FleetPeerStore;
  }) => Promise<FleetLegsHandle>;
  /**
   * Production seam: build the session cluster AFTER serve has loaded the one
   * authoritative `Registry` (so the cluster and the backend never hold two
   * divergent in-memory registries for the same file). Called before the
   * backend is constructed; its return replaces `opts.sessions`. Failing here
   * is fatal — a member with no session machinery answers joins with an empty
   * backend, so the CLI's production boot lets the rejection surface.
   */
  buildSessions?: (ctx: {
    registry: Registry;
    dataDir: string;
    version: string;
    instanceId: string;
    agentsOverride: boolean | null;
    peerStore: FleetPeerStore;
  }) => Promise<LiteSessions>;
  env?: NodeJS.ProcessEnv;
  /**
   * Skip bringing up the remote listener (status-style unit tests that assert
   * pipeline wiring without grabbing a port). Production boots always listen.
   */
  listen?: boolean;
  /** One line per boot/teardown event; default console. */
  log?: (line: string) => void;
}

export interface LiteInstance {
  readonly dataDir: string;
  readonly instanceId: string;
  readonly registry: Registry;
  readonly backend: LiteBackend;
  readonly remote: LiteRemoteServer;
  /** OS-local control endpoint (`control.sock` on POSIX; loopback HTTP + nonce on Windows). */
  readonly localControl: LocalControlServer;
  /** S3's cipher when injected; null until the keyed store slice lands. */
  readonly cipher: LiteKeyCipher | null;
  readonly sessions: LiteSessions;
  /** Stops the listener, local control server, sessions, and releases the data-dir lock. Idempotent. */
  stop(): Promise<void>;
}

/** A member ships enabled on `lan` with full personal-fleet access. */
const MEMBER_DEFAULTS = {
  remoteEnabled: true,
  remoteBind: "lan" as const,
  fleetExecCeiling: "terminal" as const,
  fleetExecEnabled: true,
};
/**
 * Seed the fleet-member defaults on a never-persisted registry (no registry
 * file yet): a headless member nobody has configured should answer joins out
 * of the box. After the first boot the user's `remote:*` choices are law,
 * same as desktop. True = seeded.
 */
export function seedMemberDefaults(registry: Registry, freshInstall: boolean): boolean {
  if (!freshInstall) return false;
  registry.setSettings(MEMBER_DEFAULTS);
  return true;
}

/**
 * Boot-time override for `routinesEnabled` via `OMP_UI_LITE_ROUTINES` (issue #1368).
 * Unset or whitespace-only leaves the persisted setting untouched; `"1"`/`"true"`
 * (case-insensitive) enables; `"0"`/`"false"` disables; any other value throws.
 */
export function applyRoutinesEnvOverride(registry: Registry, env: NodeJS.ProcessEnv): boolean | null {
  const raw = env.OMP_UI_LITE_ROUTINES;
  if (raw === undefined) return null;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "") return null;
  if (normalized === "1" || normalized === "true") {
    registry.setSetting("routinesEnabled", true);
    return true;
  }
  if (normalized === "0" || normalized === "false") {
    registry.setSetting("routinesEnabled", false);
    return false;
  }
  throw new Error(`OMP_UI_LITE_ROUTINES must be 1, true, 0, or false (got "${raw}")`);
}

/**
 * Boot-time overrides for Fleet access and listener settings via environment
 * variables (`OMP_UI_LITE_CEILING`, `OMP_UI_LITE_PROJECT_ROOTS`,
 * `OMP_UI_LITE_TAGS`, `OMP_UI_LITE_BIND`, `OMP_UI_LITE_PORT`,
 * `OMP_UI_LITE_TLS`, `OMP_UI_LITE_ADVERTISE_LAN`). Unset or whitespace-only leaves the persisted
 * setting untouched; any invalid value throws loudly so misconfigured
 * containers/services fail fast at startup.
 */
export function applyFleetEnvOverrides(registry: Registry, env: NodeJS.ProcessEnv): void {
  const rawCeiling = env.OMP_UI_LITE_CEILING;
  if (rawCeiling !== undefined && rawCeiling.trim() !== "") {
    console.warn(
      `[omp-ui-lite] OMP_UI_LITE_CEILING="${rawCeiling}" is deprecated and ignored (personal fleet grants full access to joined peers).`,
    );
  }
  const rawRoots = env.OMP_UI_LITE_PROJECT_ROOTS;
  if (rawRoots !== undefined && rawRoots.trim() !== "") {
    const entries = rawRoots
      .split(path.delimiter)
      .map((entry) => entry.trim())
      .filter((entry) => entry !== "");
    for (const entry of entries) {
      if (parseFleetProjectRoots([entry]).length === 0) {
        throw new Error(`OMP_UI_LITE_PROJECT_ROOTS contains invalid root "${entry}"`);
      }
    }
    registry.setSetting("fleetProjectRoots", parseFleetProjectRoots(entries));
  }
  const rawTags = env.OMP_UI_LITE_TAGS;
  if (rawTags !== undefined && rawTags.trim() !== "") {
    const entries = rawTags
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry !== "");
    for (const entry of entries) {
      const normalized = entry.toLowerCase();
      if (!FLEET_MACHINE_TAG_PATTERN.test(normalized)) {
        throw new Error(`OMP_UI_LITE_TAGS contains invalid machine tag "${entry}"`);
      }
    }
    registry.setSetting("fleetMachineTags", parseFleetMachineTags(entries));
  }


  const rawBind = env.OMP_UI_LITE_BIND;
  if (rawBind !== undefined) {
    const normalized = rawBind.trim().toLowerCase();
    if (normalized !== "") {
      if (normalized !== "lan" && normalized !== "localhost") {
        throw new Error(`OMP_UI_LITE_BIND must be "lan" or "localhost" (got "${rawBind}")`);
      }
      registry.setSetting("remoteBind", normalized as RemoteBind);
    }
  }

  const rawPort = env.OMP_UI_LITE_PORT;
  if (rawPort !== undefined) {
    const normalized = rawPort.trim();
    if (normalized !== "") {
      if (!/^\d+$/.test(normalized)) {
        throw new Error(`OMP_UI_LITE_PORT must be an integer between 1024 and 65535 (got "${rawPort}")`);
      }
      const port = Number(normalized);
      if (!Number.isSafeInteger(port) || port < 1024 || port > 65535) {
        throw new Error(`OMP_UI_LITE_PORT must be an integer between 1024 and 65535 (got "${rawPort}")`);
      }
      registry.setSetting("remotePort", port);
    }
  }

  const rawTls = env.OMP_UI_LITE_TLS;
  if (rawTls !== undefined) {
    const normalized = rawTls.trim().toLowerCase();
    if (normalized !== "") {
      if (normalized !== "off" && normalized !== "self-signed" && normalized !== "custom") {
        throw new Error(`OMP_UI_LITE_TLS must be "off", "self-signed", or "custom" (got "${rawTls}")`);
      }
      registry.setSetting("remoteTlsMode", normalized as RemoteTlsMode);
    }
  }

  const rawAdvertiseLan = env.OMP_UI_LITE_ADVERTISE_LAN;
  if (rawAdvertiseLan !== undefined) {
    const normalized = rawAdvertiseLan.trim().toLowerCase();
    if (normalized !== "") {
      if (normalized === "1" || normalized === "true") {
        registry.setSetting("remoteAdvertiseLan", true);
      } else if (normalized === "0" || normalized === "false") {
        registry.setSetting("remoteAdvertiseLan", false);
      } else {
        throw new Error(`OMP_UI_LITE_ADVERTISE_LAN must be 1, true, 0, or false (got "${rawAdvertiseLan}")`);
      }
    }
  }
}

/**
 * Resolve `repositoryKey` for every project that still has null (issue #903,
 * #1374) so pre-existing registries learn their fleet repo keys without a
 * re-add. One shared callback when any key lands; a failed probe skips just
 * that project and retries on the next boot.
 */
export async function backfillRepositoryKeys(
  registry: Registry,
  onChanged: () => void,
  resolveKey: (cwd: string) => Promise<string | null> = resolveRepositoryKey,
  warn: (line: string) => void = (line) => console.warn(line),
): Promise<void> {
  let changed = false;
  for (const project of registry.projects) {
    if (project.repositoryKey !== null) continue;
    try {
      const key = await resolveKey(project.path);
      if (key === null) continue;
      registry.setProjectRepositoryKey(project.path, key);
      changed = true;
    } catch (err) {
      warn(
        `omp-ui-lite: repositoryKey backfill skipped for ${project.path}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  if (changed) onChanged();
}

export async function startLiteFleetMember(opts: LiteServeOptions = {}): Promise<LiteInstance> {
  const env = opts.env ?? process.env;
  const log = opts.log ?? ((line: string) => console.log(line));
  const dataDir = ensureLiteHome(opts.dataDir ?? resolveLiteHome(env));
  // Exclusive ownership BEFORE loading Registry or RoutineRunHistory so a
  // duplicate `serve` cannot rewrite persisted state or mark running rows
  // interrupted while another daemon is live.
  let stopFn: (() => Promise<void>) | null = null;
  const lock: DataDirLock = await acquireDataDirLockAsync(dataDir, {
    onLockLost: (reason) => {
      log(`omp-ui-lite: fatal — lost exclusive data-dir lock (${reason}); shutting down to protect data integrity`);
      const shutdown = stopFn ? stopFn() : Promise.resolve();
      void shutdown.finally(() => {
        process.kill(process.pid, "SIGTERM");
      });
    },
  });

  let sessions: LiteSessions | null = null;
  let liveFleet: FleetLegsHandle | null = opts.fleet ?? null;
  let remote: LiteRemoteServer | null = null;
  let localControl: LocalControlServer | null = null;
  let registry: Registry | null = null;
  let backfillPromise: Promise<void> = Promise.resolve();
  let stopped = false;
  let stopping: Promise<void> | undefined;
  // Start fencing agents before the first await. A failed listener teardown must
  // not strand the owner or let another process in while its store is draining.
  const shutdown = async (): Promise<void> => {
    stopped = true;
    const errors: unknown[] = [];
    const drain = async (close: () => void | Promise<void>): Promise<void> => {
      try {
        await close();
      } catch (error) {
        errors.push(error);
      }
    };
    try {
      await Promise.all([
        drain(() => sessions?.disposeAgents?.()),
        drain(() => remote?.stop()),
        drain(() => localControl?.close()),
      ]);
      await drain(() => liveFleet?.dispose());
      await drain(() => sessions?.dispose());
      await Promise.allSettled([backfillPromise]);
      registry?.flush();
      if (errors.length > 0) throw errors[0];
    } finally {
      await (lock.releaseAsync ? lock.releaseAsync() : Promise.resolve(lock.release()));
    }
  };
  const stop = (): Promise<void> => (stopping ??= shutdown());

  try {
    const registryFile = `${dataDir}/registry.json`;
    // Fresh member (no persisted settings yet): seed the fleet-member defaults
    // once. After that the user's `remote:*` choices are law, same as desktop.
    const freshMember = !fs.existsSync(registryFile);
    registry = Registry.load(registryFile);
    if (seedMemberDefaults(registry, freshMember)) {
      log(`omp-ui-lite: first boot — remote access on ${MEMBER_DEFAULTS.remoteBind}`);
    }
    applyRoutinesEnvOverride(registry, env);
    const agentsOverride = applyAgentsEnvOverride(registry, env);
    applyFleetEnvOverrides(registry, env);
    // Mint at boot so `status` and pairing always have a credential, even before the listener first runs.
    if (registry.getSetting("remoteToken") === "") registry.setSetting("remoteToken", mintRemoteToken());
    const instanceId = ensureInstanceId(dataDir, randomUUID);
    if (registry.getSetting("instanceId") !== instanceId) {
      registry.setSetting("instanceId", instanceId);
    }
    if (agentsOverride === false) stopOfflineAgents(dataDir, instanceId);

    // Sessions resolve before the backend (whose constructor subscribes to
    // LiteSessions.on). Production builds the real cluster here through the one
    // authoritative Registry serve just loaded; tests pass `sessions` directly.
    const version = opts.version ?? PACKAGE_VERSION;
    const peerStore = new FleetPeerStore(path.join(dataDir, "fleet-peers.json"));
    if (opts.buildSessions !== undefined) {
      sessions = await opts.buildSessions({ registry, dataDir, version, instanceId, agentsOverride, peerStore });
    } else {
      sessions = opts.sessions ?? registryOnlySessions(registry);
    }
    // Fleet member legs (S4). A pre-built handle (tests) rides the backend's
    // deps; production builds legs AFTER the backend exists — its terminal
    // fan-out emits through `backend.emit` — and attaches them via a table
    // rebuild BEFORE the listener starts, so a joined owner sees the fleet
    // channels from its very first request. A build failure degrades to a
    // legs-absent member (`unknown channel` on every fleet:*, exactly what an
    // unupgraded desktop gives): broken exec must not stop the box joining.
    // `liveFleet` is whichever handle became active; stop() disposes it.
    const loadedRegistry = registry;
    const inviteManager = new FleetPairingInviteManager();
    const fleetPeers: FleetPeerAuth = {
      verifyPeerToken(token) {
        const peer = peerStore.match(token);
        if (peer === null) return null;
        return { peerId: peer.peerId, instanceId: peer.instanceId, label: peer.label, agentOnly: peer.agentOnly };
      },
      redeemInvite(req) {
        const ceiling = loadedRegistry.getSetting("fleetExecCeiling");
        const redeemed = inviteManager.redeem(req.pairingCode, ceiling);
        if (!redeemed.ok) {
          return { status: redeemed.status, error: redeemed.reason };
        }
        const created = peerStore.createPeer({
          instanceId: req.instanceId,
          label: req.label,
          rung: redeemed.rung,
          agentOnly: req.agentOnly,
        });
        const effectiveRung = fleetEffectiveRung(
          { label: created.peer.label, rung: created.peer.rung, updatedAt: created.peer.createdAt },
          ceiling,
        );
        void broadcastState().catch(() => {});
        return {
          status: 200,
          body: {
            peerToken: created.token,
            agentOnly: created.peer.agentOnly,
            peerId: created.peer.peerId,
            memberInstanceId: instanceId,
            effectiveRung,
            ceiling,
          },
        };
      },
    };
    remote = new LiteRemoteServer({
      host: { handlers: () => backend.handlers(), addSink: (s) => backend.addSink(s) },
      // A member carries no browser bundle unless one is staged beside it; "" serves transport only.
      webRoot: env.OMP_UI_LITE_WEB_ROOT ?? "",
      getSettings: () => ({
        enabled: loadedRegistry.getSetting("remoteEnabled"),
        bind: loadedRegistry.getSetting("remoteBind"),
        port: loadedRegistry.getSetting("remotePort"),
        token: loadedRegistry.getSetting("remoteToken"),
        passwordHash: loadedRegistry.getSetting("remotePasswordHash"),
        passwordSalt: loadedRegistry.getSetting("remotePasswordSalt"),
        tlsMode: loadedRegistry.getSetting("remoteTlsMode"),
        advertiseLan: loadedRegistry.getSetting("remoteAdvertiseLan"),
        publicOrigin: loadedRegistry.getSetting("remotePublicOrigin"),
      }),
      setToken: (token) => loadedRegistry.setSetting("remoteToken", token),
      send: (state: RemoteState) => {
        // Joined owners watch `remote:state` like the desktop renderer does.
        backend.emit(CH.onRemoteState, [state]);
      },
      version,
      fleetPeers,
      agentPeer: sessions.agentPeer,
      agentIntake: sessions.agentIntake,
      tlsDir: dataDir,
      instanceId: () => instanceId,
      label: () => os.hostname(),
      log,
    });
    const backend: LiteBackend = new LiteBackend({
      registry: loadedRegistry,
      sessions,
      instanceId,
      version,
      remote,
      fleet: liveFleet ?? undefined,
    });
    backfillPromise = backfillRepositoryKeys(
      loadedRegistry,
      () => {
        if (stopped) return;
        void backend
          .state()
          .then((state) => {
            if (!stopped) backend.emit(CH.onStateChanged, [state]);
          })
          .catch(() => {});
      },
      undefined,
      log,
    );
    void sweepOrphanFleetWorkspaces(path.join(dataDir, "fleet-workspaces"), (abs) =>
      loadedRegistry.sessions.some(
        (s) =>
          s.ephemeralWorkspace != null &&
          s.settledAtMs === null &&
          !s.ephemeralWorkspace.cleanedAt &&
          path.resolve(s.ephemeralWorkspace.workspacePath) === abs,
      ),
    ).catch(() => {});
    // Production legs exist only after the backend (terminal fan-out needs its
    // emit); build-then-attach lands them in the table before any listener runs.
    if (opts.buildFleet !== undefined) {
      try {
        liveFleet = await opts.buildFleet({ backend, sessions, registry: loadedRegistry, dataDir, version, peers: peerStore });
        backend.attachFleet(liveFleet);
      } catch (err) {
        log(`omp-ui-lite: fleet legs unavailable (${err instanceof Error ? err.message : String(err)}); fleet channels stay absent`);
      }
    }

    const readAccessStatus = (): LiteAccessStatus => ({
      ceiling: loadedRegistry.getSetting("fleetExecCeiling"),
      projectRoots: [...loadedRegistry.getSetting("fleetProjectRoots")],
      grants: redactFleetGrants(loadedRegistry.getSetting("fleetGrants")),
      remoteBind: loadedRegistry.getSetting("remoteBind"),
      remotePort: loadedRegistry.getSetting("remotePort"),
      tags: [...loadedRegistry.getSetting("fleetMachineTags")],
    });
    const broadcastState = async (): Promise<void> => {
      if (stopped) return;
      backend.emit(CH.onStateChanged, [await backend.state()]);
    };
    const accessControl: LiteAccessControl = {
      status: readAccessStatus,
      async setCeiling(ceiling) {
        loadedRegistry.setSettings({
          fleetExecCeiling: ceiling,
          fleetExecEnabled: fleetRungAtLeast(ceiling, "full"),
        });
        liveFleet?.enforceLadder();
        await broadcastState();
        return readAccessStatus();
      },
      async updateRoots(action, paths) {
        if (action === "add" || action === "set") {
          for (const rawPath of paths) {
            if (parseFleetProjectRoots([rawPath]).length === 0) {
              throw new Error(`invalid project root: "${rawPath}"`);
            }
          }
          const current = loadedRegistry.getSetting("fleetProjectRoots");
          const next =
            action === "add"
              ? parseFleetProjectRoots([...current, ...paths])
              : parseFleetProjectRoots(paths);
          loadedRegistry.setSetting("fleetProjectRoots", next);
        } else {
          const current = loadedRegistry.getSetting("fleetProjectRoots");
          const targets = new Set<string>(paths);
          for (const normalized of parseFleetProjectRoots(paths)) {
            targets.add(normalized);
          }
          const next = current.filter((root) => !targets.has(root));
          loadedRegistry.setSetting("fleetProjectRoots", next);
        }
        await broadcastState();
        return readAccessStatus();
      },
      async setGrant(dispatcherId, rung) {
        if (dispatcherId.trim() === "" || isUnsafeFleetId(dispatcherId)) {
          throw new Error("dispatcher id must be a non-empty safe identifier");
        }
        const grants = { ...loadedRegistry.getSetting("fleetGrants") };
        const existing = fleetGrantOf(grants, dispatcherId);
        if (rung === null) {
          if (existing !== undefined) {
            grants[dispatcherId] = {
              label: existing.label,
              updatedAt: new Date().toISOString(),
            };
            loadedRegistry.setSetting("fleetGrants", grants);
          }
        } else {
          grants[dispatcherId] = {
            label: existing?.label ?? dispatcherId,
            rung,
            updatedAt: new Date().toISOString(),
            ...(existing?.credentialDigest === undefined ? {} : { credentialDigest: existing.credentialDigest }),
          };
          loadedRegistry.setSetting("fleetGrants", grants);
        }
        liveFleet?.enforceLadder();
        await broadcastState();
        return readAccessStatus();
      },
      async setTags(tags) {
        for (const rawTag of tags) {
          const normalized = rawTag.trim().toLowerCase();
          if (!FLEET_MACHINE_TAG_PATTERN.test(normalized)) {
            throw new Error(`invalid machine tag: "${rawTag}"`);
          }
        }
        loadedRegistry.setSetting("fleetMachineTags", parseFleetMachineTags(tags));
        await broadcastState();
        return readAccessStatus();
      },
      createPairingInvite(inviteOpts): FleetPairingInviteView {
        const created = inviteManager.create({
          presetRung: "terminal",
          ttlMs: inviteOpts?.ttlMs,
        });
        const liveState = remote!.state;
        const scheme =
          liveState.tlsFingerprint !== null && liveState.tlsFingerprint !== undefined
            ? "https"
            : (liveState.tlsMode ?? loadedRegistry.getSetting("remoteTlsMode")) !== "off"
              ? "https"
              : "http";
        const baseUrls =
          liveState.urls.length > 0
            ? liveState.urls.map((u) => {
                try {
                  const parsed = new URL(u);
                  return `${parsed.origin}/`;
                } catch {
                  return u;
                }
              })
            : [`${scheme}://127.0.0.1:${liveState.port || loadedRegistry.getSetting("remotePort")}/`];
        const fpSuffix =
          liveState.tlsFingerprint !== null && liveState.tlsFingerprint !== undefined
            ? `&fp=${encodeURIComponent(liveState.tlsFingerprint)}`
            : "";
        const urls = baseUrls.map(
          (u) => `${u}?${FLEET_PAIR_QUERY_PARAM}=${encodeURIComponent(created.code)}${fpSuffix}`,
        );
        return {
          presetRung: created.presetRung,
          expiresAt: new Date(created.expiresAtMs).toISOString(),
          code: created.code,
          urls,
        };
      },
      listPeers() {
        return peerStore.list();
      },
      async revokePeer(peerId) {
        const revoked = peerStore.revoke(peerId);
        if (revoked === null) return false;
        remote!.disconnectPeer(peerId);
        liveFleet?.enforceLadder();
        await broadcastState();
        return true;
      },
    };

    localControl = await startLocalControlServer({
      dataDir,
      routinesControl: sessions.routinesControl,
      agentsControl: sessions.agentsControl,
      accessControl,
    });

    if (opts.listen !== false) {
      await remote.apply();
    }
    const live = remote.state;
    if (live.status === "error") throw new Error(`remote listener failed: ${live.error}`);
    if (opts.listen === false) {
      // Boot wiring verified without a socket: nothing to listen on or report.
    } else if (live.status !== "listening") {
      log("omp-ui-lite: remote access is off; set remoteEnabled or use `remote:setEnabled`");
    } else {
      // Never log token-bearing URLs (in token-only mode `live.urls` equals
      // `tokenUrls`): a token in journald outlives rotation. Read pairing URLs
      // via the CLI `status` subcommand or `registry.json` (0600).
      log(`omp-ui-lite: listening on ${live.bind} port ${live.port}; check health with \`omp-ui-lite status\` or read the join token with \`omp-ui-lite token\``);
    }
    if (loadedRegistry.getSetting("routinesEnabled")) {
      const warn = loadedRegistry.getSetting("routineWarnCostUsd");
      const max = loadedRegistry.getSetting("routineMaxCostUsd");
      log(`omp-ui-lite: routines enabled (default spend warn=$${warn} max=$${max})`);
    }

    stopFn = stop;
    return {
      dataDir,
      instanceId,
      registry: loadedRegistry,
      backend,
      remote,
      localControl,
      cipher: opts.cipher ?? null,
      sessions,
      stop,
    };
  } catch (err) {
    // Preserve the original boot error, even if a component also failed to drain.
    await stop().catch(() => {});
    throw err;
  }
}

declare const __OMP_UI_LITE_VERSION__: string | undefined;

function readManifestVersion(url: URL): string | null {
  try {
    const raw = fs.readFileSync(url, "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (parsed !== null && typeof parsed === "object" && "version" in parsed) {
      const version: unknown = parsed.version;
      if (typeof version === "string" && version.trim() !== "") return version.trim();
    }
  } catch {
    // Fall through to next candidate.
  }
  return null;
}

/**
 * Resolve the host-lite package version with strict precedence:
 * 1. Compile-time esbuild define (`__OMP_UI_LITE_VERSION__`), when non-empty and not "0.0.0".
 * 2. Sibling `./package.json` (flat container/install layout beside `cli.js`).
 * 3. Parent `../package.json` (workspace `src/` or `dist/` layout).
 * 4. Fallback `"0.0.0"`.
 */
export function resolveLitePackageVersion(
  metaUrl: string = import.meta.url,
  injectedVersion: string | undefined = typeof __OMP_UI_LITE_VERSION__ === "string" ? __OMP_UI_LITE_VERSION__ : undefined,
): string {
  const trimmedInjected = injectedVersion?.trim();
  if (trimmedInjected !== undefined && trimmedInjected !== "" && trimmedInjected !== "0.0.0") {
    return trimmedInjected;
  }
  const sibling = readManifestVersion(new URL("./package.json", metaUrl));
  if (sibling !== null && sibling !== "0.0.0") return sibling;
  const parent = readManifestVersion(new URL("../package.json", metaUrl));
  if (parent !== null) return parent;
  if (sibling !== null) return sibling;
  return "0.0.0";
}

/** Read from compile-time define or manifest at import time; tests override via options. */
export const PACKAGE_VERSION: string = resolveLitePackageVersion(import.meta.url);
