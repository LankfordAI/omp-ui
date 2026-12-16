import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  CONTROL_CHARS,
  FLEET_MACHINE_TAG_PATTERN,
  FLEET_PAIR_DEFAULT_TTL_MS,
  FLEET_PAIR_MAX_TTL_MS,
  FLEET_PAIR_MIN_TTL_MS,
  FLEET_PAIR_QUERY_PARAM,
  FLEET_RUNGS,
  FleetPeerStore,
  ROUTINE_DEFAULT_MAX_COST_USD,
  ROUTINE_DEFAULT_WARN_COST_USD,
  Registry,
  fleetGrantOf,
  fleetRungAtLeast,
  isUnsafeFleetId,
  parseFleetGrants,
  parseFleetMachineTags,
  parseFleetProjectRoots,
  parseRoutineSpendDefaults,
  redactFleetGrants,
  routineActiveRunTabIds,
  type FleetGrantRecord,
  type FleetPeerView,
  type FleetRung,
  type RemoteBind,
  type RemoteTlsMode,
} from "@omp-ui/core";
import {
  computeSpkiFingerprint,
  connectInstanceClient,
  mintRemoteToken,
  type InstanceClient,
} from "@omp-ui/server";
import { pathToFileURL } from "node:url";
import { agentsEnvOverride, checkAgentsGateEdit, stopOfflineAgents } from "./agents-gate";
import { ensureInstanceId, ensureLiteHome, resolveLiteHome } from "./config";
import { acquireDataDirLockAsync, DataDirLockedError } from "./data-dir-lock";
import {
  LocalControlHttpError,
  LocalControlUnavailableError,
  createLocalPairingInvite,
  disableLocalRoutines,
  enableLocalRoutines,
  fetchLocalAccessStatus,
  fetchLocalPeers,
  fetchLocalRoutinesStatus,
  requestLocalAgents,
  revokeLocalPeer,
  setLocalAccessCeiling,
  setLocalAccessGrant,
  setLocalAccessTags,
  setLocalRoutineSpend,
  updateLocalAccessRoots,
  type LocalControlSpendPatch,
} from "./local-control";
import { bootProductionLite } from "./production-boot";
import type { LiteAccessStatus } from "./seams";
import { PACKAGE_VERSION, seedMemberDefaults } from "./serve";
/**
 * The `omp-ui-lite` command (issue #1010): `serve` runs the headless fleet member
 * in the foreground (never daemonizes); `status` probes the local listener.
 * Every effect is injectable so both commands run under vitest; the bin entry
 * wires the real ones.
 */

export interface LiteCliIo {
  stdout: (line: string) => void;
  stderr: (line: string) => void;
  env: NodeJS.ProcessEnv;
}

export interface LiteCliDeps {
  io: LiteCliIo;
  /** Boot the member; resolves when the listener settled. Injected so `status` never imports serve's pipeline at run time. */
  serve: (opts: { dataDir: string }) => Promise<{ stop(): Promise<void> }>;
  /** Dial the loopback listener with the persisted token; injectable probe seam. */
  connect: typeof connectInstanceClient;
  /** Where SIGINT/SIGTERM arrive; default `process`. */
  signals?: NodeJS.EventEmitter;
  /** Where the data dir comes from; default env-derived like serve. */
  resolveDataDir?: (env: NodeJS.ProcessEnv) => string;
  /** Injectable network interfaces seam for URL host discovery; default `os.networkInterfaces`. */
  networkInterfaces?: () => NodeJS.Dict<os.NetworkInterfaceInfo[]>;
}

export const LITE_EXIT = { OK: 0, OPERATIONAL: 1, USAGE: 2 } as const;
export type LiteExitCode = (typeof LITE_EXIT)[keyof typeof LITE_EXIT];

/** The `status` probe budget; a hung listener is unreachable, not slow. */
const PROBE_TIMEOUT_MS = 2_000;

const ROUTINES_DISABLED_MESSAGE = "Routines is disabled in Settings → Routines";

const HELP = `Usage: omp-ui-lite <command>

Commands:
  init [--root <path> ...] [--port <n>] [--bind lan|localhost] [--tls off|self-signed|custom] [--routines]
                                             Initialize the data dir, mint a join token, apply options, and print the pairing URL.
  serve                                      Run the headless fleet member in the foreground (never daemonizes).
  status                                     Print the local listener's bind/port/url and whether it answers state:get.
  token [--url]                              Print the persisted remote join token (or tokenized LAN/loopback URL(s) with --url).
  pair [--ttl <duration>]                    Create a single-use Fleet pairing invite URL (requires a live daemon; default TTL 10m).
  version, --version, -v                     Print the omp-ui-lite version.
  access [status]                            Print Fleet project roots, tags, and bind/port.
  access roots list|add <abs-path>|remove <abs-path>
                                             List, add, or remove Fleet project roots.
  access tags list|set <t1,t2,...|clear>     List or set this host's Fleet machine tags.
  access peers list|revoke <peerId>          List paired Fleet peers or revoke one peer credential.
  agents [status]                            Print the local Persistent Agents gate, isolation and boot override.
  agents enable|disable                      Change the gate locally, retaining agent records.
  agents stop-all                            Pause all owned work without changing the gate.
  routines [status]                          Print host-local Routines gate status, spend defaults, and run counts.
  routines enable [--warn <usd>] [--max <usd>]   Enable Routines on this host (optionally setting spend defaults).
  routines disable                           Disable Routines on this host without reaping live runs.
  routines spend [--warn <usd>] [--max <usd>]    Update host-wide default routine spend caps (requires Routines enabled).
  help                                       Show this help.

Environment:
  OMP_UI_LITE_HOME           Data dir override (default: <appData>/omp-ui-lite[-dev]).
  OMP_UI_LITE_PROJECT_ROOTS  Boot override for Fleet project roots (path-delimiter separated).
  OMP_UI_LITE_TAGS           Boot override for Fleet machine tags (comma-separated).
  OMP_UI_LITE_BIND           Boot override for remote bind (lan|localhost).
  OMP_UI_LITE_PORT           Boot override for remote port (1024-65535).
  OMP_UI_LITE_TLS            Boot override for remote TLS mode (off|self-signed|custom).
  OMP_UI_LITE_ADVERTISE_LAN  Boot override for mDNS LAN advertisement (1/true or 0/false).
  OMP_UI_LITE_AGENTS         Fix persistentAgentsEnabled at boot (1/true or 0/false).
  OMP_UI_LITE_ROUTINES       Boot override for routinesEnabled (1/true or 0/false).
  OMP_UI_LITE_CONTAINER      Set to 1/true in container images for immutable-image Fleet upkeep behavior.
`;

export async function runLiteCli(argv: readonly string[], deps: LiteCliDeps): Promise<LiteExitCode> {
  const command = argv[0] ?? "serve";
  if (command === "help" || command === "--help" || command === "-h") {
    deps.io.stdout(HELP);
    return LITE_EXIT.OK;
  }
  if (command === "version" || command === "--version" || command === "-v") {
    deps.io.stdout(`omp-ui-lite ${PACKAGE_VERSION}`);
    return LITE_EXIT.OK;
  }
  if (argv.includes("--help") || argv.includes("-h")) {
    deps.io.stdout(HELP);
    return LITE_EXIT.OK;
  }
  if (command === "init") return runInit(argv.slice(1), deps);
  if (command === "serve") return runServe(deps);
  if (command === "status") return runStatus(deps);
  if (command === "token") return runToken(argv.slice(1), deps);
  if (command === "pair") return runPair(argv.slice(1), deps);
  if (command === "access") return runAccess(argv.slice(1), deps);
  if (command === "agents") return runAgents(argv.slice(1), deps);
  if (command === "routines") return runRoutines(argv.slice(1), deps);
  deps.io.stderr(`omp-ui-lite: unknown command "${command}"`);
  deps.io.stdout(HELP);
  return LITE_EXIT.USAGE;
}

async function runServe(deps: LiteCliDeps): Promise<LiteExitCode> {
  const dataDir = (deps.resolveDataDir ?? resolveLiteHome)(deps.io.env);
  ensureLiteHome(dataDir);
  const signals = deps.signals ?? process;
  // Arm before booting: a stop signal that lands mid-boot still drains.
  const { promise: signaled, resolve: signalReceived } = Promise.withResolvers<void>();
  signals.once("SIGINT", signalReceived);
  signals.once("SIGTERM", signalReceived);
  try {
    const instance = await deps.serve({ dataDir });
    // Foreground forever (issue #1010: never daemonizes): park until a stop
    // signal arrives, drain the member, and return — the bin entry exits. A
    // second signal finds no listener left and the default action kills us
    // mid-drain, which is the user's own escalation.
    await signaled;
    await instance.stop();
    return LITE_EXIT.OK;
  } catch (err) {
    signals.removeListener("SIGINT", signalReceived);
    signals.removeListener("SIGTERM", signalReceived);
    deps.io.stderr(`omp-ui-lite serve: ${err instanceof Error ? err.message : String(err)}`);
    return LITE_EXIT.OPERATIONAL;
  }
}

function readPersistedTlsFingerprint(dataDir: string): string | null {
  const certPath = path.join(dataDir, "tls-cert.pem");
  if (!fs.existsSync(certPath)) return null;
  try {
    return computeSpkiFingerprint(fs.readFileSync(certPath, "utf8"));
  } catch {
    return null;
  }
}

function candidateHosts(
  bind: RemoteBind,
  getIfaces: () => NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces,
): string[] {
  if (bind === "localhost") return ["127.0.0.1"];
  const hosts: string[] = [];
  const seen = new Set<string>();
  for (const addrs of Object.values(getIfaces())) {
    for (const a of addrs ?? []) {
      if (a.family !== "IPv4" || a.internal) continue;
      if (seen.has(a.address)) continue;
      seen.add(a.address);
      hosts.push(a.address);
    }
  }
  if (hosts.length === 0) hosts.push("127.0.0.1");
  return hosts;
}

function formatCandidateUrls(opts: {
  bind: RemoteBind;
  port: number;
  tlsMode: RemoteTlsMode;
  dataDir: string;
  queryParam: string;
  queryValue: string;
  getIfaces?: () => NodeJS.Dict<os.NetworkInterfaceInfo[]>;
}): string[] {
  const scheme = opts.tlsMode !== "off" ? "https" : "http";
  const fp = opts.tlsMode !== "off" ? readPersistedTlsFingerprint(opts.dataDir) : null;
  const fpSuffix = fp !== null ? `&fp=${encodeURIComponent(fp)}` : "";
  const hosts = candidateHosts(opts.bind, opts.getIfaces);
  return hosts.map(
    (host) => `${scheme}://${host}:${opts.port}/?${opts.queryParam}=${encodeURIComponent(opts.queryValue)}${fpSuffix}`,
  );
}

function parseTlsModeArg(raw: string): RemoteTlsMode | null {
  const normalized = raw.trim().toLowerCase();
  if (normalized === "off" || normalized === "self-signed" || normalized === "custom") {
    return normalized;
  }
  return null;
}

async function runStatus(deps: LiteCliDeps): Promise<LiteExitCode> {
  const dataDir = (deps.resolveDataDir ?? resolveLiteHome)(deps.io.env);
  // `status` reads the persisted settings, never loads processes: an absent
  // registry just means nothing was ever served from this data dir.
  const registry = Registry.load(`${dataDir}/registry.json`);
  const enabled = registry.getSetting("remoteEnabled");
  const bind = registry.getSetting("remoteBind");
  const port = registry.getSetting("remotePort");
  const tlsMode = registry.getSetting("remoteTlsMode");
  const token = registry.getSetting("remoteToken");
  const scheme = tlsMode !== "off" ? "https" : "http";
  const tlsFingerprint = tlsMode !== "off" ? readPersistedTlsFingerprint(dataDir) : null;
  // No trailing slash: connectInstanceClient appends the WS path to the origin verbatim.
  const url = `${scheme}://127.0.0.1:${port}`;
  if (!enabled) {
    deps.io.stdout(`remote access off (bind ${bind}, port ${port})`);
    return LITE_EXIT.OPERATIONAL;
  }
  deps.io.stdout(`remote access on — bind ${bind}, port ${port}, url ${url}`);
  if (token === "") {
    deps.io.stdout("unreachable: no token has been minted yet");
    return LITE_EXIT.OPERATIONAL;
  }
  const verdict = await probeLocal(url, token, deps.connect, tlsFingerprint);
  if (verdict === null) {
    // The refresh pattern's proof of life: an authenticated state:get answers.
    deps.io.stdout("reachable — joined-owner handshake (state:get) answered");
    return LITE_EXIT.OK;
  }
  deps.io.stdout(`unreachable — ${verdict}`);
  return LITE_EXIT.OPERATIONAL;
}

function runToken(args: readonly string[], deps: LiteCliDeps): LiteExitCode {
  let asUrl = false;
  for (const arg of args) {
    if (arg === "--url") {
      asUrl = true;
    } else {
      deps.io.stderr(`omp-ui-lite token: unexpected argument "${arg}"`);
      return LITE_EXIT.USAGE;
    }
  }
  const dataDir = (deps.resolveDataDir ?? resolveLiteHome)(deps.io.env);
  const registryFile = path.join(dataDir, "registry.json");
  if (!fs.existsSync(registryFile)) {
    deps.io.stderr("omp-ui-lite token: no registry.json found yet; start `omp-ui-lite serve` first");
    return LITE_EXIT.OPERATIONAL;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(registryFile, "utf8"));
  } catch (err) {
    deps.io.stderr(`omp-ui-lite token: could not read ${registryFile}: ${err instanceof Error ? err.message : String(err)}`);
    return LITE_EXIT.OPERATIONAL;
  }
  const settings =
    raw !== null && typeof raw === "object" && "settings" in raw && raw.settings !== null && typeof raw.settings === "object"
      ? (raw.settings as Record<string, unknown>)
      : null;
  const token = settings !== null && typeof settings.remoteToken === "string" ? settings.remoteToken.trim() : "";
  if (token === "") {
    deps.io.stderr("omp-ui-lite token: no remote token has been minted yet; start `omp-ui-lite serve` first");
    return LITE_EXIT.OPERATIONAL;
  }
  const port =
    settings !== null && typeof settings.remotePort === "number" && Number.isInteger(settings.remotePort) && settings.remotePort > 0
      ? settings.remotePort
      : 4677;
  const bind: RemoteBind = settings !== null && settings.remoteBind === "lan" ? "lan" : "localhost";
  const rawTlsMode = settings !== null && typeof settings.remoteTlsMode === "string" ? settings.remoteTlsMode : null;
  const tlsMode: RemoteTlsMode =
    rawTlsMode === "off" || rawTlsMode === "self-signed" || rawTlsMode === "custom" ? rawTlsMode : "off";
  if (asUrl) {
    const urls = formatCandidateUrls({
      bind,
      port,
      tlsMode,
      dataDir,
      queryParam: "t",
      queryValue: token,
      getIfaces: deps.networkInterfaces,
    });
    for (const url of urls) {
      deps.io.stdout(url);
    }
  } else {
    deps.io.stdout(token);
  }
  return LITE_EXIT.OK;
}

interface ParsedSpendFlags {
  ok: true;
  patch: LocalControlSpendPatch;
}
interface SpendFlagsError {
  ok: false;
  message: string;
}

function parseSpendFlags(args: readonly string[]): ParsedSpendFlags | SpendFlagsError {
  const patch: LocalControlSpendPatch = {};
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    let flag: "--warn" | "--max";
    let rawValue: string | undefined;
    if (arg === "--warn" || arg === "--max") {
      flag = arg;
      rawValue = args[++i];
    } else if (arg.startsWith("--warn=")) {
      flag = "--warn";
      rawValue = arg.slice("--warn=".length);
    } else if (arg.startsWith("--max=")) {
      flag = "--max";
      rawValue = arg.slice("--max=".length);
    } else {
      return { ok: false, message: `unknown option "${arg}"` };
    }
    if (rawValue === undefined || rawValue.trim() === "") {
      return { ok: false, message: `${flag} requires a numeric USD value` };
    }
    const num = Number(rawValue);
    if (!Number.isFinite(num)) {
      return { ok: false, message: `${flag} must be a finite number (got "${rawValue}")` };
    }
    try {
      // Validate single-field bounds against core's canonical range.
      parseRoutineSpendDefaults({
        warnUsd: flag === "--warn" ? num : 0,
        maxUsd: flag === "--max" ? num : 0,
      });
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
    if (flag === "--warn") patch.warnUsd = num;
    else patch.maxUsd = num;
  }
  return { ok: true, patch };
}

async function runAgents(args: readonly string[], deps: LiteCliDeps): Promise<LiteExitCode> {
  const action = args[0] ?? "status";
  if (args.length > 1 || (action !== "status" && action !== "enable" && action !== "disable" && action !== "stop-all")) {
    deps.io.stderr("usage: omp-ui-lite agents status|enable|disable|stop-all");
    return LITE_EXIT.USAGE;
  }
  const { io } = deps;
  const dataDir = (deps.resolveDataDir ?? resolveLiteHome)(io.env);
  try {
    // A running daemon owns the gate, including its own boot environment.
    // Never turn a refusal (including an older daemon's 404) into an offline edit.
    try {
      const state = await requestLocalAgents(dataDir, action);
      const override = state.override === null ? "" : `; boot override OMP_UI_LITE_AGENTS=${state.override}`;
      io.stdout(`agents: ${state.enabled ? "enabled" : "disabled"}${override}`);
      io.stdout(`owner: ${state.ready ? "ready" : "unavailable"}; isolation: ${state.isolation}${state.reason ? ` — ${state.reason}` : ""}`);
      if (action === "stop-all") io.stdout("stop-all: accepted");
      io.stdout(`pending stops: ${state.pendingStops}`);
      return LITE_EXIT.OK;
    } catch (error) {
      if (!(error instanceof LocalControlUnavailableError)) throw error;
    }

    const file = path.join(dataDir, "registry.json");
    // A malformed boot flag must not prevent an emergency stop.
    const override = action === "stop-all" ? null : agentsEnvOverride(io.env);
    let enabled: boolean;
    if (action === "status") {
      // Never use Registry.load for a read-only command: it can migrate or quarantine files.
      const raw: unknown = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
      const settings = raw && typeof raw === "object" && "settings" in raw ? raw.settings : null;
      enabled = settings !== null && typeof settings === "object" && "persistentAgentsEnabled" in settings
        && settings.persistentAgentsEnabled === true;
    } else {
      if (action !== "stop-all") checkAgentsGateEdit(override, action === "enable");
      const lock = await acquireDataDirLockAsync(dataDir);
      try {
        const fresh = !fs.existsSync(file);
        const registry = Registry.load(file);
        if (action !== "enable") {
          const stopped = stopOfflineAgents(dataDir, registry.getSetting("instanceId"));
          if (action === "stop-all") {
            if (!stopped) throw new Error("no initialized agent store on this host");
            io.stdout("stop-all: accepted — daemon offline");
            return LITE_EXIT.OK;
          }
        }
        enabled = action === "enable";
        if (enabled) seedMemberDefaults(registry, fresh);
        registry.setSetting("persistentAgentsEnabled", enabled);
        registry.flush();
      } finally {
        if (lock.releaseAsync) await lock.releaseAsync();
        else lock.release();
      }
    }
    const nextBoot = override === null ? "" : `; next boot override OMP_UI_LITE_AGENTS=${override}`;
    io.stdout(`agents: ${enabled ? "enabled" : "disabled"} — daemon offline (persisted setting${nextBoot})`);
    return LITE_EXIT.OK;
  } catch (error) {
    io.stderr(`omp-ui-lite agents ${action}: ${error instanceof Error ? error.message : String(error)}`);
    return LITE_EXIT.OPERATIONAL;
  }
}

/** Side-effect-free read of persisted routine settings from registry.json (never creates files). */
function readOfflineRoutineSettings(dataDir: string): {
  enabled: boolean;
  warnUsd: number;
  maxUsd: number;
} {
  const defaults = {
    enabled: false,
    warnUsd: ROUTINE_DEFAULT_WARN_COST_USD,
    maxUsd: ROUTINE_DEFAULT_MAX_COST_USD,
  };
  const registryFile = path.join(dataDir, "registry.json");
  let raw: string;
  try {
    raw = fs.readFileSync(registryFile, "utf8");
  } catch {
    return defaults;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || !("settings" in parsed)) return defaults;
    const settings = parsed.settings;
    if (settings === null || typeof settings !== "object") return defaults;
    const rec = settings as Record<string, unknown>;
    return {
      enabled: typeof rec.routinesEnabled === "boolean" ? rec.routinesEnabled : defaults.enabled,
      warnUsd: typeof rec.routineWarnCostUsd === "number" && Number.isFinite(rec.routineWarnCostUsd)
        ? rec.routineWarnCostUsd
        : defaults.warnUsd,
      maxUsd: typeof rec.routineMaxCostUsd === "number" && Number.isFinite(rec.routineMaxCostUsd)
        ? rec.routineMaxCostUsd
        : defaults.maxUsd,
    };
  } catch {
    return defaults;
  }
}

async function runRoutines(args: readonly string[], deps: LiteCliDeps): Promise<LiteExitCode> {
  const sub = args[0] ?? "status";
  const rest = args.slice(1);
  const dataDir = (deps.resolveDataDir ?? resolveLiteHome)(deps.io.env);

  if (sub === "status") {
    if (rest.length > 0) {
      deps.io.stderr(`omp-ui-lite routines status: unexpected argument "${rest[0]}"`);
      return LITE_EXIT.USAGE;
    }
    try {
      const state = await fetchLocalRoutinesStatus(dataDir);
      const total = state.routines.length;
      const enabledCount = state.routines.filter((r) => r.enabled).length;
      const waitingApproval = state.runs.filter((r) => r.outcome === "waiting-approval").length;
      const activeIds = routineActiveRunTabIds(state);
      const activeSummary =
        activeIds.length === 0
          ? "active runs: none"
          : `active runs (${activeIds.length}): ${activeIds.join(", ")}`;
      deps.io.stdout(
        `routines: ${state.enabled ? "enabled" : "disabled"} (spend warn=$${state.defaultWarnCostUsd} max=$${state.defaultMaxCostUsd})`,
      );
      deps.io.stdout(
        `configured: ${enabledCount}/${total} enabled; ${activeSummary}; waiting approval: ${waitingApproval}`,
      );
      return LITE_EXIT.OK;
    } catch (err) {
      if (err instanceof LocalControlHttpError) {
        deps.io.stderr(`omp-ui-lite routines status: ${err.message}`);
        return LITE_EXIT.OPERATIONAL;
      }
      if (!(err instanceof LocalControlUnavailableError)) {
        deps.io.stderr(`omp-ui-lite routines status: ${err instanceof Error ? err.message : String(err)}`);
        return LITE_EXIT.OPERATIONAL;
      }
      const persisted = readOfflineRoutineSettings(dataDir);
      deps.io.stdout(
        `routines: ${persisted.enabled ? "enabled" : "disabled"} (spend warn=$${persisted.warnUsd} max=$${persisted.maxUsd}) — daemon offline`,
      );
      return LITE_EXIT.OK;
    }
  }

  if (sub === "enable") {
    const parsed = parseSpendFlags(rest);
    if (!parsed.ok) {
      deps.io.stderr(`omp-ui-lite routines enable: ${parsed.message}`);
      return LITE_EXIT.USAGE;
    }
    try {
      const state = await enableLocalRoutines(dataDir, parsed.patch);
      deps.io.stdout(
        `routines: enabled (spend warn=$${state.defaultWarnCostUsd} max=$${state.defaultMaxCostUsd})`,
      );
      return LITE_EXIT.OK;
    } catch (err) {
      if (err instanceof LocalControlHttpError) {
        deps.io.stderr(`omp-ui-lite routines enable: ${err.message}`);
        return LITE_EXIT.OPERATIONAL;
      }
      if (!(err instanceof LocalControlUnavailableError)) {
        deps.io.stderr(`omp-ui-lite routines enable: ${err instanceof Error ? err.message : String(err)}`);
        return LITE_EXIT.OPERATIONAL;
      }
    }
    // Offline path: acquire exclusive lock before touching registry.json.
    let lock;
    try {
      lock = await acquireDataDirLockAsync(dataDir);
    } catch (err) {
      deps.io.stderr(
        `omp-ui-lite routines enable: ${err instanceof DataDirLockedError ? err.message : err instanceof Error ? err.message : String(err)}`,
      );
      return LITE_EXIT.OPERATIONAL;
    }
    try {
      const registryFile = path.join(dataDir, "registry.json");
      const fresh = !fs.existsSync(registryFile);
      const registry = Registry.load(registryFile);
      seedMemberDefaults(registry, fresh);
      const patch: { routinesEnabled: boolean; routineWarnCostUsd?: number; routineMaxCostUsd?: number } = {
        routinesEnabled: true,
      };
      if (parsed.patch.warnUsd !== undefined || parsed.patch.maxUsd !== undefined) {
        const validated = parseRoutineSpendDefaults({
          warnUsd: parsed.patch.warnUsd ?? registry.getSetting("routineWarnCostUsd"),
          maxUsd: parsed.patch.maxUsd ?? registry.getSetting("routineMaxCostUsd"),
        });
        patch.routineWarnCostUsd = validated.warnUsd;
        patch.routineMaxCostUsd = validated.maxUsd;
      }
      registry.setSettings(patch);
      registry.flush();
      deps.io.stdout(
        `routines: enabled (spend warn=$${registry.getSetting("routineWarnCostUsd")} max=$${registry.getSetting("routineMaxCostUsd")}) — daemon offline`,
      );
      return LITE_EXIT.OK;
    } finally {
      await (lock.releaseAsync ? lock.releaseAsync() : Promise.resolve(lock.release()));
    }
  }

  if (sub === "disable") {
    if (rest.length > 0) {
      deps.io.stderr(`omp-ui-lite routines disable: unexpected argument "${rest[0]}"`);
      return LITE_EXIT.USAGE;
    }
    try {
      await disableLocalRoutines(dataDir);
      deps.io.stdout("routines: disabled");
      return LITE_EXIT.OK;
    } catch (err) {
      if (err instanceof LocalControlHttpError) {
        deps.io.stderr(`omp-ui-lite routines disable: ${err.message}`);
        return LITE_EXIT.OPERATIONAL;
      }
      if (!(err instanceof LocalControlUnavailableError)) {
        deps.io.stderr(`omp-ui-lite routines disable: ${err instanceof Error ? err.message : String(err)}`);
        return LITE_EXIT.OPERATIONAL;
      }
    }
    let lock;
    try {
      lock = await acquireDataDirLockAsync(dataDir);
    } catch (err) {
      deps.io.stderr(
        `omp-ui-lite routines disable: ${err instanceof DataDirLockedError ? err.message : err instanceof Error ? err.message : String(err)}`,
      );
      return LITE_EXIT.OPERATIONAL;
    }
    try {
      const registryFile = path.join(dataDir, "registry.json");
      // On a fresh data dir, routines are already off by default; avoid
      // creating/seeding remote-access settings from `routines disable`.
      if (!fs.existsSync(registryFile)) {
        deps.io.stdout("routines: disabled — daemon offline");
        return LITE_EXIT.OK;
      }
      const registry = Registry.load(registryFile);
      registry.setSetting("routinesEnabled", false);
      registry.flush();
      deps.io.stdout("routines: disabled — daemon offline");
      return LITE_EXIT.OK;
    } finally {
      await (lock.releaseAsync ? lock.releaseAsync() : Promise.resolve(lock.release()));
    }
  }

  if (sub === "spend") {
    const parsed = parseSpendFlags(rest);
    if (!parsed.ok) {
      deps.io.stderr(`omp-ui-lite routines spend: ${parsed.message}`);
      return LITE_EXIT.USAGE;
    }
    if (parsed.patch.warnUsd === undefined && parsed.patch.maxUsd === undefined) {
      deps.io.stderr("omp-ui-lite routines spend: specify at least one of --warn <usd> or --max <usd>");
      return LITE_EXIT.USAGE;
    }
    try {
      const state = await setLocalRoutineSpend(dataDir, parsed.patch);
      deps.io.stdout(
        `routines spend defaults: warn=$${state.defaultWarnCostUsd} max=$${state.defaultMaxCostUsd}`,
      );
      return LITE_EXIT.OK;
    } catch (err) {
      if (err instanceof LocalControlHttpError) {
        deps.io.stderr(`omp-ui-lite routines spend: ${err.message}`);
        return LITE_EXIT.OPERATIONAL;
      }
      if (!(err instanceof LocalControlUnavailableError)) {
        deps.io.stderr(`omp-ui-lite routines spend: ${err instanceof Error ? err.message : String(err)}`);
        return LITE_EXIT.OPERATIONAL;
      }
    }
    let lock;
    try {
      lock = await acquireDataDirLockAsync(dataDir);
    } catch (err) {
      deps.io.stderr(
        `omp-ui-lite routines spend: ${err instanceof DataDirLockedError ? err.message : err instanceof Error ? err.message : String(err)}`,
      );
      return LITE_EXIT.OPERATIONAL;
    }
    try {
      const registryFile = path.join(dataDir, "registry.json");
      // On a fresh data dir, routines are off by default; refuse without
      // creating/seeding registry.json or enabling remote access.
      if (!fs.existsSync(registryFile)) {
        deps.io.stderr(`omp-ui-lite routines spend: ${ROUTINES_DISABLED_MESSAGE}`);
        return LITE_EXIT.OPERATIONAL;
      }
      const registry = Registry.load(registryFile);
      if (!registry.getSetting("routinesEnabled")) {
        deps.io.stderr(`omp-ui-lite routines spend: ${ROUTINES_DISABLED_MESSAGE}`);
        return LITE_EXIT.OPERATIONAL;
      }
      const validated = parseRoutineSpendDefaults({
        warnUsd: parsed.patch.warnUsd ?? registry.getSetting("routineWarnCostUsd"),
        maxUsd: parsed.patch.maxUsd ?? registry.getSetting("routineMaxCostUsd"),
      });
      registry.setSettings({
        routineWarnCostUsd: validated.warnUsd,
        routineMaxCostUsd: validated.maxUsd,
      });
      registry.flush();
      deps.io.stdout(
        `routines spend defaults: warn=$${validated.warnUsd} max=$${validated.maxUsd} — daemon offline`,
      );
      return LITE_EXIT.OK;
    } finally {
      await (lock.releaseAsync ? lock.releaseAsync() : Promise.resolve(lock.release()));
    }
  }

  deps.io.stderr(`omp-ui-lite routines: unknown subcommand "${sub}"`);
  deps.io.stdout(HELP);
  return LITE_EXIT.USAGE;
}

function parseFleetRungArg(raw: string): FleetRung | null {
  const normalized = raw.trim().toLowerCase();
  return (FLEET_RUNGS as readonly string[]).includes(normalized) ? (normalized as FleetRung) : null;
}

function parsePortArg(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const port = Number(trimmed);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return null;
  return port;
}

function parseBindArg(raw: string): RemoteBind | null {
  const normalized = raw.trim().toLowerCase();
  if (normalized === "lan" || normalized === "localhost") return normalized;
  return null;
}

/** Side-effect-free read of persisted Fleet access settings from registry.json (never creates files). */
function readOfflineAccessStatus(dataDir: string): LiteAccessStatus {
  const defaults: LiteAccessStatus = {
    ceiling: "dispatch",
    projectRoots: [],
    grants: {},
    remoteBind: "localhost",
    remotePort: 4677,
    tags: [],
  };
  const registryFile = path.join(dataDir, "registry.json");
  let raw: string;
  try {
    raw = fs.readFileSync(registryFile, "utf8");
  } catch {
    return defaults;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || !("settings" in parsed)) return defaults;
    const settings = parsed.settings;
    if (settings === null || typeof settings !== "object") return defaults;
    const rec = settings as Record<string, unknown>;
    let ceiling: FleetRung =
      typeof rec.fleetExecCeiling === "string" && (FLEET_RUNGS as readonly string[]).includes(rec.fleetExecCeiling)
        ? (rec.fleetExecCeiling as FleetRung)
        : defaults.ceiling;
    if (
      rec.fleetCeilingUnifiedSeeded !== true &&
      rec.fleetExecEnabled === false &&
      fleetRungAtLeast(ceiling, "full")
    ) {
      ceiling = "manage";
    }
    const remoteBind: RemoteBind = rec.remoteBind === "lan" ? "lan" : "localhost";
    const remotePort =
      typeof rec.remotePort === "number" &&
      Number.isInteger(rec.remotePort) &&
      rec.remotePort >= 1024 &&
      rec.remotePort <= 65535
        ? rec.remotePort
        : defaults.remotePort;
    return {
      ceiling,
      projectRoots: parseFleetProjectRoots(rec.fleetProjectRoots),
      grants: redactFleetGrants(parseFleetGrants(rec.fleetGrants)),
      remoteBind,
      remotePort,
      tags: parseFleetMachineTags(rec.fleetMachineTags),
    };
  } catch {
    return defaults;
  }
}

function formatGrantEntries(grants: Readonly<Record<string, FleetGrantRecord>>): string[] {
  const entries = Object.entries(grants).sort(([a], [b]) => a.localeCompare(b));
  return entries.map(([id, grant]) => {
    const labelSuffix = grant.label !== "" ? ` (${grant.label})` : "";
    return `${id}${labelSuffix}: ${grant.rung ?? "dispatch (default)"}`;
  });
}

function printAccessStatus(io: LiteCliIo, status: LiteAccessStatus, offline: boolean): void {
  const suffix = offline ? " — daemon offline" : "";
  io.stdout(`ceiling: ${status.ceiling}${suffix}`);
  io.stdout(`bind: ${status.remoteBind}, port: ${status.remotePort}`);
  io.stdout(
    status.projectRoots.length === 0
      ? "project roots: (none)"
      : `project roots: ${status.projectRoots.join(", ")}`,
  );
  const tags = status.tags ?? [];
  io.stdout(tags.length === 0 ? "tags: (none)" : `tags: ${tags.join(", ")}`);
  const grantLines = formatGrantEntries(status.grants);
  if (grantLines.length === 0) {
    io.stdout("grants: (none)");
  } else {
    io.stdout("grants:");
    for (const line of grantLines) {
      io.stdout(`  ${line}`);
    }
  }
}

async function fetchAccessStatusOrOffline(
  dataDir: string,
  cmdLabel: string,
  deps: LiteCliDeps,
): Promise<{ ok: true; status: LiteAccessStatus; offline: boolean } | { ok: false; code: LiteExitCode }> {
  try {
    const status = await fetchLocalAccessStatus(dataDir);
    return { ok: true, status, offline: false };
  } catch (err) {
    if (err instanceof LocalControlHttpError) {
      deps.io.stderr(`${cmdLabel}: ${err.message}`);
      return { ok: false, code: LITE_EXIT.OPERATIONAL };
    }
    if (!(err instanceof LocalControlUnavailableError)) {
      deps.io.stderr(`${cmdLabel}: ${err instanceof Error ? err.message : String(err)}`);
      return { ok: false, code: LITE_EXIT.OPERATIONAL };
    }
    return { ok: true, status: readOfflineAccessStatus(dataDir), offline: true };
  }
}

async function runAccess(args: readonly string[], deps: LiteCliDeps): Promise<LiteExitCode> {
  const sub = args[0] ?? "status";
  const rest = args.slice(1);
  const dataDir = (deps.resolveDataDir ?? resolveLiteHome)(deps.io.env);

  if (sub === "status") {
    if (rest.length > 0) {
      deps.io.stderr(`omp-ui-lite access status: unexpected argument "${rest[0]}"`);
      return LITE_EXIT.USAGE;
    }
    const res = await fetchAccessStatusOrOffline(dataDir, "omp-ui-lite access status", deps);
    if (!res.ok) return res.code;
    printAccessStatus(deps.io, res.status, res.offline);
    return LITE_EXIT.OK;
  }

  if (sub === "ceiling") {
    if (rest.length !== 1) {
      deps.io.stderr(`omp-ui-lite access ceiling: expected one rung (${FLEET_RUNGS.join("|")})`);
      return LITE_EXIT.USAGE;
    }
    const rung = parseFleetRungArg(rest[0]!);
    if (rung === null) {
      deps.io.stderr(`omp-ui-lite access ceiling: invalid rung "${rest[0]}" (expected ${FLEET_RUNGS.join("|")})`);
      return LITE_EXIT.USAGE;
    }
    try {
      const status = await setLocalAccessCeiling(dataDir, rung);
      deps.io.stdout(`ceiling: ${status.ceiling}`);
      return LITE_EXIT.OK;
    } catch (err) {
      if (err instanceof LocalControlHttpError) {
        deps.io.stderr(`omp-ui-lite access ceiling: ${err.message}`);
        return LITE_EXIT.OPERATIONAL;
      }
      if (!(err instanceof LocalControlUnavailableError)) {
        deps.io.stderr(`omp-ui-lite access ceiling: ${err instanceof Error ? err.message : String(err)}`);
        return LITE_EXIT.OPERATIONAL;
      }
    }
    let lock;
    try {
      lock = await acquireDataDirLockAsync(dataDir);
    } catch (err) {
      deps.io.stderr(
        `omp-ui-lite access ceiling: ${err instanceof DataDirLockedError ? err.message : err instanceof Error ? err.message : String(err)}`,
      );
      return LITE_EXIT.OPERATIONAL;
    }
    try {
      const registryFile = path.join(dataDir, "registry.json");
      const fresh = !fs.existsSync(registryFile);
      const registry = Registry.load(registryFile);
      seedMemberDefaults(registry, fresh);
      registry.setSettings({
        fleetExecCeiling: rung,
        fleetExecEnabled: fleetRungAtLeast(rung, "full"),
      });
      registry.flush();
      deps.io.stdout(`ceiling: ${rung} — daemon offline`);
      return LITE_EXIT.OK;
    } finally {
      await (lock.releaseAsync ? lock.releaseAsync() : Promise.resolve(lock.release()));
    }
  }

  if (sub === "roots") {
    const action = rest[0] ?? "list";
    const actionRest = rest.slice(1);

    if (action === "list") {
      if (actionRest.length > 0) {
        deps.io.stderr(`omp-ui-lite access roots list: unexpected argument "${actionRest[0]}"`);
        return LITE_EXIT.USAGE;
      }
      const res = await fetchAccessStatusOrOffline(dataDir, "omp-ui-lite access roots list", deps);
      if (!res.ok) return res.code;
      if (res.status.projectRoots.length === 0) {
        deps.io.stdout("(none)");
      } else {
        for (const root of res.status.projectRoots) {
          deps.io.stdout(root);
        }
      }
      return LITE_EXIT.OK;
    }

    if (action === "add" || action === "remove") {
      if (actionRest.length !== 1 || actionRest[0]!.trim() === "") {
        deps.io.stderr(`omp-ui-lite access roots ${action}: expected one absolute path`);
        return LITE_EXIT.USAGE;
      }
      const rawPath = actionRest[0]!;
      const normalized = parseFleetProjectRoots([rawPath]);
      if (action === "add" && normalized.length !== 1) {
        deps.io.stderr(
          `omp-ui-lite access roots add: invalid project root "${rawPath}" (must be an absolute non-root path without traversal segments)`,
        );
        return LITE_EXIT.USAGE;
      }
      try {
        const status = await updateLocalAccessRoots(dataDir, action, [rawPath]);
        deps.io.stdout(
          status.projectRoots.length === 0
            ? "project roots: (none)"
            : `project roots: ${status.projectRoots.join(", ")}`,
        );
        return LITE_EXIT.OK;
      } catch (err) {
        if (err instanceof LocalControlHttpError) {
          deps.io.stderr(`omp-ui-lite access roots ${action}: ${err.message}`);
          return LITE_EXIT.OPERATIONAL;
        }
        if (!(err instanceof LocalControlUnavailableError)) {
          deps.io.stderr(`omp-ui-lite access roots ${action}: ${err instanceof Error ? err.message : String(err)}`);
          return LITE_EXIT.OPERATIONAL;
        }
      }
      let lock;
      try {
        lock = await acquireDataDirLockAsync(dataDir);
      } catch (err) {
        deps.io.stderr(
          `omp-ui-lite access roots ${action}: ${err instanceof DataDirLockedError ? err.message : err instanceof Error ? err.message : String(err)}`,
        );
        return LITE_EXIT.OPERATIONAL;
      }
      try {
        const registryFile = path.join(dataDir, "registry.json");
        const fresh = !fs.existsSync(registryFile);
        const registry = Registry.load(registryFile);
        seedMemberDefaults(registry, fresh);
        const current = registry.getSetting("fleetProjectRoots");
        let next: string[];
        if (action === "add") {
          next = parseFleetProjectRoots([...current, normalized[0]!]);
        } else {
          const targets = new Set<string>([rawPath, ...normalized]);
          next = current.filter((root) => !targets.has(root));
        }
        registry.setSetting("fleetProjectRoots", next);
        registry.flush();
        deps.io.stdout(
          next.length === 0
            ? "project roots: (none) — daemon offline"
            : `project roots: ${next.join(", ")} — daemon offline`,
        );
        return LITE_EXIT.OK;
      } finally {
        await (lock.releaseAsync ? lock.releaseAsync() : Promise.resolve(lock.release()));
      }
    }

    deps.io.stderr(`omp-ui-lite access roots: unknown subcommand "${action}"`);
    deps.io.stdout(HELP);
    return LITE_EXIT.USAGE;
  }

  if (sub === "grants") {
    const action = rest[0] ?? "list";
    const actionRest = rest.slice(1);

    if (action === "list") {
      if (actionRest.length > 0) {
        deps.io.stderr(`omp-ui-lite access grants list: unexpected argument "${actionRest[0]}"`);
        return LITE_EXIT.USAGE;
      }
      const res = await fetchAccessStatusOrOffline(dataDir, "omp-ui-lite access grants list", deps);
      if (!res.ok) return res.code;
      const lines = formatGrantEntries(res.status.grants);
      if (lines.length === 0) {
        deps.io.stdout("(none)");
      } else {
        for (const line of lines) {
          deps.io.stdout(line);
        }
      }
      return LITE_EXIT.OK;
    }

    if (action === "set") {
      if (actionRest.length !== 2) {
        deps.io.stderr(
          `omp-ui-lite access grants set: expected <dispatcherId> <${FLEET_RUNGS.join("|")}|reset>`,
        );
        return LITE_EXIT.USAGE;
      }
      const dispatcherId = actionRest[0]!;
      const rawValue = actionRest[1]!;
      if (dispatcherId === "" || dispatcherId.length > 128 || CONTROL_CHARS.test(dispatcherId) || isUnsafeFleetId(dispatcherId)) {
        deps.io.stderr(`omp-ui-lite access grants set: invalid dispatcher id "${dispatcherId}"`);
        return LITE_EXIT.USAGE;
      }
      const normalizedValue = rawValue.trim().toLowerCase();
      let rung: FleetRung | null;
      if (normalizedValue === "reset") {
        rung = null;
      } else {
        const parsedRung = parseFleetRungArg(rawValue);
        if (parsedRung === null) {
          deps.io.stderr(
            `omp-ui-lite access grants set: invalid rung "${rawValue}" (expected ${FLEET_RUNGS.join("|")}|reset)`,
          );
          return LITE_EXIT.USAGE;
        }
        rung = parsedRung;
      }
      try {
        await setLocalAccessGrant(dataDir, dispatcherId, rung);
        deps.io.stdout(`grant ${dispatcherId}: ${rung ?? "dispatch (default)"}`);
        return LITE_EXIT.OK;
      } catch (err) {
        if (err instanceof LocalControlHttpError) {
          deps.io.stderr(`omp-ui-lite access grants set: ${err.message}`);
          return LITE_EXIT.OPERATIONAL;
        }
        if (!(err instanceof LocalControlUnavailableError)) {
          deps.io.stderr(`omp-ui-lite access grants set: ${err instanceof Error ? err.message : String(err)}`);
          return LITE_EXIT.OPERATIONAL;
        }
      }
      let lock;
      try {
        lock = await acquireDataDirLockAsync(dataDir);
      } catch (err) {
        deps.io.stderr(
          `omp-ui-lite access grants set: ${err instanceof DataDirLockedError ? err.message : err instanceof Error ? err.message : String(err)}`,
        );
        return LITE_EXIT.OPERATIONAL;
      }
      try {
        const registryFile = path.join(dataDir, "registry.json");
        const fresh = !fs.existsSync(registryFile);
        const registry = Registry.load(registryFile);
        seedMemberDefaults(registry, fresh);
        const grants = { ...registry.getSetting("fleetGrants") };
        const prev = fleetGrantOf(grants, dispatcherId);
        if (rung === null) {
          if (prev !== undefined) {
            grants[dispatcherId] = {
              label: prev.label,
              updatedAt: new Date().toISOString(),
            };
          } else {
            delete grants[dispatcherId];
          }
        } else {
          grants[dispatcherId] = {
            ...(prev?.credentialDigest === undefined ? {} : { credentialDigest: prev.credentialDigest }),
            label: prev?.label ?? dispatcherId,
            rung,
            updatedAt: new Date().toISOString(),
          };
        }
        registry.setSetting("fleetGrants", grants);
        registry.flush();
        deps.io.stdout(`grant ${dispatcherId}: ${rung ?? "dispatch (default)"} — daemon offline`);
        return LITE_EXIT.OK;
      } finally {
        await (lock.releaseAsync ? lock.releaseAsync() : Promise.resolve(lock.release()));
      }
    }

    deps.io.stderr(`omp-ui-lite access grants: unknown subcommand "${action}"`);
    deps.io.stdout(HELP);
    return LITE_EXIT.USAGE;
  }
  if (sub === "tags") {
    const action = rest[0] ?? "list";
    const actionRest = rest.slice(1);

    if (action === "list") {
      if (actionRest.length > 0) {
        deps.io.stderr(`omp-ui-lite access tags list: unexpected argument "${actionRest[0]}"`);
        return LITE_EXIT.USAGE;
      }
      const res = await fetchAccessStatusOrOffline(dataDir, "omp-ui-lite access tags list", deps);
      if (!res.ok) return res.code;
      const tags = res.status.tags ?? [];
      if (tags.length === 0) {
        deps.io.stdout(res.offline ? "(none) — daemon offline" : "(none)");
      } else {
        for (const tag of tags) {
          deps.io.stdout(tag);
        }
      }
      return LITE_EXIT.OK;
    }

    if (action === "set") {
      if (actionRest.length !== 1) {
        deps.io.stderr("omp-ui-lite access tags set: expected <t1,t2,...> or clear|--clear");
        return LITE_EXIT.USAGE;
      }
      const rawArg = actionRest[0]!.trim();
      let parsedTags: string[];
      if (rawArg === "" || rawArg === "clear" || rawArg === "--clear") {
        parsedTags = [];
      } else {
        const rawEntries = rawArg
          .split(",")
          .map((entry) => entry.trim())
          .filter((entry) => entry !== "");
        if (rawEntries.length === 0) {
          parsedTags = [];
        } else {
          for (const entry of rawEntries) {
            const normalized = entry.toLowerCase();
            if (!FLEET_MACHINE_TAG_PATTERN.test(normalized)) {
              deps.io.stderr(
                `omp-ui-lite access tags set: invalid machine tag "${entry}" (must match ${FLEET_MACHINE_TAG_PATTERN.source})`,
              );
              return LITE_EXIT.USAGE;
            }
          }
          parsedTags = parseFleetMachineTags(rawEntries);
        }
      }
      try {
        const status = await setLocalAccessTags(dataDir, parsedTags);
        const nextTags = status.tags ?? [];
        deps.io.stdout(nextTags.length === 0 ? "tags: (none)" : `tags: ${nextTags.join(", ")}`);
        return LITE_EXIT.OK;
      } catch (err) {
        if (err instanceof LocalControlHttpError) {
          deps.io.stderr(`omp-ui-lite access tags set: ${err.message}`);
          return LITE_EXIT.OPERATIONAL;
        }
        if (!(err instanceof LocalControlUnavailableError)) {
          deps.io.stderr(`omp-ui-lite access tags set: ${err instanceof Error ? err.message : String(err)}`);
          return LITE_EXIT.OPERATIONAL;
        }
      }
      let lock;
      try {
        lock = await acquireDataDirLockAsync(dataDir);
      } catch (err) {
        deps.io.stderr(
          `omp-ui-lite access tags set: ${err instanceof DataDirLockedError ? err.message : err instanceof Error ? err.message : String(err)}`,
        );
        return LITE_EXIT.OPERATIONAL;
      }
      try {
        const registryFile = path.join(dataDir, "registry.json");
        const fresh = !fs.existsSync(registryFile);
        const registry = Registry.load(registryFile);
        seedMemberDefaults(registry, fresh);
        registry.setSetting("fleetMachineTags", parsedTags);
        registry.flush();
        deps.io.stdout(
          parsedTags.length === 0
            ? "tags: (none) — daemon offline"
            : `tags: ${parsedTags.join(", ")} — daemon offline`,
        );
        return LITE_EXIT.OK;
      } finally {
        await (lock.releaseAsync ? lock.releaseAsync() : Promise.resolve(lock.release()));
      }
    }

    deps.io.stderr(`omp-ui-lite access tags: unknown subcommand "${action}"`);
    deps.io.stdout(HELP);
    return LITE_EXIT.USAGE;
  }


  if (sub === "peers") {
    const action = rest[0] ?? "list";
    const actionRest = rest.slice(1);

    if (action === "list") {
      if (actionRest.length > 0) {
        deps.io.stderr(`omp-ui-lite access peers list: unexpected argument "${actionRest[0]}"`);
        return LITE_EXIT.USAGE;
      }
      let peers: FleetPeerView[];
      let offline = false;
      try {
        peers = await fetchLocalPeers(dataDir);
      } catch (err) {
        if (err instanceof LocalControlHttpError) {
          deps.io.stderr(`omp-ui-lite access peers list: ${err.message}`);
          return LITE_EXIT.OPERATIONAL;
        }
        if (!(err instanceof LocalControlUnavailableError)) {
          deps.io.stderr(`omp-ui-lite access peers list: ${err instanceof Error ? err.message : String(err)}`);
          return LITE_EXIT.OPERATIONAL;
        }
        peers = readOfflinePeers(dataDir);
        offline = true;
      }
      if (peers.length === 0) {
        deps.io.stdout(offline ? "(none) — daemon offline" : "(none)");
      } else {
        for (const line of formatPeerEntries(peers)) {
          deps.io.stdout(line);
        }
      }
      return LITE_EXIT.OK;
    }

    if (action === "revoke") {
      if (actionRest.length !== 1 || actionRest[0]!.trim() === "") {
        deps.io.stderr("omp-ui-lite access peers revoke: expected <peerId>");
        return LITE_EXIT.USAGE;
      }
      const peerId = actionRest[0]!.trim();
      try {
        const { revoked } = await revokeLocalPeer(dataDir, peerId);
        if (!revoked) {
          deps.io.stderr(`omp-ui-lite access peers revoke: unknown peer "${peerId}"`);
          return LITE_EXIT.OPERATIONAL;
        }
        deps.io.stdout(`revoked peer ${peerId}`);
        return LITE_EXIT.OK;
      } catch (err) {
        if (err instanceof LocalControlHttpError) {
          deps.io.stderr(`omp-ui-lite access peers revoke: ${err.message}`);
          return LITE_EXIT.OPERATIONAL;
        }
        if (!(err instanceof LocalControlUnavailableError)) {
          deps.io.stderr(`omp-ui-lite access peers revoke: ${err instanceof Error ? err.message : String(err)}`);
          return LITE_EXIT.OPERATIONAL;
        }
      }
      let lock;
      try {
        lock = await acquireDataDirLockAsync(dataDir);
      } catch (err) {
        deps.io.stderr(
          `omp-ui-lite access peers revoke: ${err instanceof DataDirLockedError ? err.message : err instanceof Error ? err.message : String(err)}`,
        );
        return LITE_EXIT.OPERATIONAL;
      }
      try {
        const peersFile = path.join(dataDir, "fleet-peers.json");
        if (!fs.existsSync(peersFile)) {
          deps.io.stderr(`omp-ui-lite access peers revoke: unknown peer "${peerId}"`);
          return LITE_EXIT.OPERATIONAL;
        }
        const store = new FleetPeerStore(peersFile);
        const revoked = store.revoke(peerId);
        if (revoked === null) {
          deps.io.stderr(`omp-ui-lite access peers revoke: unknown peer "${peerId}"`);
          return LITE_EXIT.OPERATIONAL;
        }
        deps.io.stdout(`revoked peer ${peerId} — daemon offline`);
        return LITE_EXIT.OK;
      } finally {
        await (lock.releaseAsync ? lock.releaseAsync() : Promise.resolve(lock.release()));
      }
    }

    deps.io.stderr(`omp-ui-lite access peers: unknown subcommand "${action}"`);
    deps.io.stdout(HELP);
    return LITE_EXIT.USAGE;
  }

  deps.io.stderr(`omp-ui-lite access: unknown subcommand "${sub}"`);
  deps.io.stdout(HELP);
  return LITE_EXIT.USAGE;
}

function readOfflinePeers(dataDir: string): FleetPeerView[] {
  const peersFile = path.join(dataDir, "fleet-peers.json");
  if (!fs.existsSync(peersFile)) return [];
  return new FleetPeerStore(peersFile).list();
}

function formatPeerEntries(peers: readonly FleetPeerView[]): string[] {
  return peers.map((peer) => {
    const seen = peer.lastSeenAt !== null ? `, last seen ${peer.lastSeenAt}` : "";
    return `${peer.peerId} (${peer.label}, instance ${peer.instanceId}): ${peer.rung}${seen}`;
  });
}

function parsePairDurationMs(raw: string): number | null {
  const match = /^(\d+)(s|m|h)$/i.exec(raw.trim());
  if (match === null) return null;
  const amount = Number(match[1]);
  if (!Number.isSafeInteger(amount) || amount <= 0) return null;
  const unit = match[2]!.toLowerCase();
  const multiplier = unit === "s" ? 1_000 : unit === "m" ? 60_000 : 3_600_000;
  const ms = amount * multiplier;
  if (ms < FLEET_PAIR_MIN_TTL_MS || ms > FLEET_PAIR_MAX_TTL_MS) return null;
  return ms;
}

interface ParsedPairFlags {
  rung?: FleetRung;
  ttlMs: number;
}

function parsePairFlags(args: readonly string[]): { ok: true; flags: ParsedPairFlags } | { ok: false; message: string } {
  const flags: ParsedPairFlags = { ttlMs: FLEET_PAIR_DEFAULT_TTL_MS };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    let flag: "--rung" | "--ttl";
    let rawValue: string | undefined;
    if (arg === "--rung" || arg === "--ttl") {
      flag = arg;
      rawValue = args[++i];
    } else if (arg.startsWith("--rung=")) {
      flag = "--rung";
      rawValue = arg.slice("--rung=".length);
    } else if (arg.startsWith("--ttl=")) {
      flag = "--ttl";
      rawValue = arg.slice("--ttl=".length);
    } else {
      return { ok: false, message: `unknown option "${arg}"` };
    }
    if (rawValue === undefined || rawValue.trim() === "") {
      return { ok: false, message: `${flag} requires a value` };
    }
    if (flag === "--rung") {
      const rung = parseFleetRungArg(rawValue);
      if (rung === null) {
        return { ok: false, message: `--rung must be one of ${FLEET_RUNGS.join("|")} (got "${rawValue}")` };
      }
      flags.rung = rung;
    } else {
      const ttlMs = parsePairDurationMs(rawValue);
      if (ttlMs === null) {
        return {
          ok: false,
          message: `--ttl must be a duration like 30s, 10m, or 1h between ${FLEET_PAIR_MIN_TTL_MS / 1000}s and ${FLEET_PAIR_MAX_TTL_MS / 3_600_000}h (got "${rawValue}")`,
        };
      }
      flags.ttlMs = ttlMs;
    }
  }
  return { ok: true, flags };
}

async function runPair(args: readonly string[], deps: LiteCliDeps): Promise<LiteExitCode> {
  const parsed = parsePairFlags(args);
  if (!parsed.ok) {
    deps.io.stderr(`omp-ui-lite pair: ${parsed.message}`);
    return LITE_EXIT.USAGE;
  }
  if (parsed.flags.rung !== undefined) {
    deps.io.stderr("omp-ui-lite pair: --rung is deprecated and ignored (pairing invites grant full personal-fleet access)");
  }
  const dataDir = (deps.resolveDataDir ?? resolveLiteHome)(deps.io.env);
  try {
    const invite = await createLocalPairingInvite(dataDir, {
      ttlMs: parsed.flags.ttlMs,
    });
    if (invite.urls.length > 0) {
      for (const url of invite.urls) {
        deps.io.stdout(url);
      }
    } else {
      const registry = Registry.load(path.join(dataDir, "registry.json"));
      const fallbackUrls = formatCandidateUrls({
        bind: registry.getSetting("remoteBind"),
        port: registry.getSetting("remotePort"),
        tlsMode: registry.getSetting("remoteTlsMode"),
        dataDir,
        queryParam: FLEET_PAIR_QUERY_PARAM,
        queryValue: invite.code,
        getIfaces: deps.networkInterfaces,
      });
      for (const url of fallbackUrls) {
        deps.io.stdout(url);
      }
    }
    deps.io.stdout(`expires: ${invite.expiresAt}`);
    return LITE_EXIT.OK;
  } catch (err) {
    if (err instanceof LocalControlUnavailableError) {
      deps.io.stderr("omp-ui-lite pair: daemon is not running; start `omp-ui-lite serve` first (pairing invites live in memory only)");
      return LITE_EXIT.OPERATIONAL;
    }
    if (err instanceof LocalControlHttpError) {
      deps.io.stderr(`omp-ui-lite pair: ${err.message}`);
      return LITE_EXIT.OPERATIONAL;
    }
    deps.io.stderr(`omp-ui-lite pair: ${err instanceof Error ? err.message : String(err)}`);
    return LITE_EXIT.OPERATIONAL;
  }
}

interface ParsedInitFlags {
  ceiling?: FleetRung;
  roots: string[];
  port?: number;
  bind?: RemoteBind;
  tls?: RemoteTlsMode;
  routines: boolean;
}

function parseInitFlags(args: readonly string[]): { ok: true; flags: ParsedInitFlags } | { ok: false; message: string } {
  const flags: ParsedInitFlags = { roots: [], routines: false };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === "--routines") {
      flags.routines = true;
      continue;
    }
    let flag: "--ceiling" | "--root" | "--port" | "--bind" | "--tls";
    let rawValue: string | undefined;
    if (arg === "--ceiling" || arg === "--root" || arg === "--port" || arg === "--bind" || arg === "--tls") {
      flag = arg;
      rawValue = args[++i];
    } else if (arg.startsWith("--ceiling=")) {
      flag = "--ceiling";
      rawValue = arg.slice("--ceiling=".length);
    } else if (arg.startsWith("--root=")) {
      flag = "--root";
      rawValue = arg.slice("--root=".length);
    } else if (arg.startsWith("--port=")) {
      flag = "--port";
      rawValue = arg.slice("--port=".length);
    } else if (arg.startsWith("--bind=")) {
      flag = "--bind";
      rawValue = arg.slice("--bind=".length);
    } else if (arg.startsWith("--tls=")) {
      flag = "--tls";
      rawValue = arg.slice("--tls=".length);
    } else {
      return { ok: false, message: `unknown option "${arg}"` };
    }
    if (rawValue === undefined || rawValue.trim() === "") {
      return { ok: false, message: `${flag} requires a value` };
    }
    if (flag === "--ceiling") {
      const rung = parseFleetRungArg(rawValue);
      if (rung === null) {
        return { ok: false, message: `--ceiling must be one of ${FLEET_RUNGS.join("|")} (got "${rawValue}")` };
      }
      flags.ceiling = rung;
    } else if (flag === "--root") {
      const normalized = parseFleetProjectRoots([rawValue]);
      if (normalized.length !== 1) {
        return {
          ok: false,
          message: `--root "${rawValue}" must be an absolute non-root path without traversal segments`,
        };
      }
      flags.roots.push(normalized[0]!);
    } else if (flag === "--port") {
      const port = parsePortArg(rawValue);
      if (port === null) {
        return { ok: false, message: `--port must be an integer between 1024 and 65535 (got "${rawValue}")` };
      }
      flags.port = port;
    } else if (flag === "--bind") {
      const bind = parseBindArg(rawValue);
      if (bind === null) {
        return { ok: false, message: `--bind must be "lan" or "localhost" (got "${rawValue}")` };
      }
      flags.bind = bind;
    } else {
      const tlsMode = parseTlsModeArg(rawValue);
      if (tlsMode === null) {
        return { ok: false, message: `--tls must be "off", "self-signed", or "custom" (got "${rawValue}")` };
      }
      flags.tls = tlsMode;
    }
  }
  return { ok: true, flags };
}

async function runInit(args: readonly string[], deps: LiteCliDeps): Promise<LiteExitCode> {
  const parsed = parseInitFlags(args);
  if (!parsed.ok) {
    deps.io.stderr(`omp-ui-lite init: ${parsed.message}`);
    return LITE_EXIT.USAGE;
  }
  const dataDir = (deps.resolveDataDir ?? resolveLiteHome)(deps.io.env);
  ensureLiteHome(dataDir);
  let lock;
  try {
    lock = await acquireDataDirLockAsync(dataDir);
  } catch (err) {
    deps.io.stderr(
      `omp-ui-lite init: ${err instanceof DataDirLockedError ? err.message : err instanceof Error ? err.message : String(err)}`,
    );
    return LITE_EXIT.OPERATIONAL;
  }
  try {
    const registryFile = path.join(dataDir, "registry.json");
    const fresh = !fs.existsSync(registryFile);
    const registry = Registry.load(registryFile);
    seedMemberDefaults(registry, fresh);
    let token = registry.getSetting("remoteToken").trim();
    if (token === "") {
      token = mintRemoteToken();
      registry.setSetting("remoteToken", token);
    }
    const instanceId = ensureInstanceId(dataDir, randomUUID);
    if (registry.getSetting("instanceId") !== instanceId) {
      registry.setSetting("instanceId", instanceId);
    }
    const { ceiling, roots, port, bind, tls, routines } = parsed.flags;
    if (ceiling !== undefined) {
      deps.io.stderr("omp-ui-lite init: --ceiling is deprecated and ignored (personal fleet grants full access to joined peers)");
    }
    if (roots.length > 0) {
      const merged = parseFleetProjectRoots([...registry.getSetting("fleetProjectRoots"), ...roots]);
      registry.setSetting("fleetProjectRoots", merged);
    }
    if (port !== undefined) {
      registry.setSetting("remotePort", port);
    }
    if (bind !== undefined) {
      registry.setSetting("remoteBind", bind);
    }
    if (tls !== undefined) {
      registry.setSetting("remoteTlsMode", tls);
    }
    if (routines) {
      registry.setSetting("routinesEnabled", true);
    }
    registry.flush();
    const effectivePort = registry.getSetting("remotePort");
    const effectiveBind = registry.getSetting("remoteBind");
    const effectiveTls = registry.getSetting("remoteTlsMode");
    const urls = formatCandidateUrls({
      bind: effectiveBind,
      port: effectivePort,
      tlsMode: effectiveTls,
      dataDir,
      queryParam: "t",
      queryValue: token,
      getIfaces: deps.networkInterfaces,
    });
    for (const url of urls) {
      deps.io.stdout(url);
    }
    return LITE_EXIT.OK;
  } finally {
    await (lock.releaseAsync ? lock.releaseAsync() : Promise.resolve(lock.release()));
  }
}

/** Null = alive; otherwise the one-line human reason. */
async function probeLocal(
  url: string,
  token: string,
  connect: typeof connectInstanceClient,
  tlsFingerprint: string | null = null,
): Promise<string | null> {
  let client: InstanceClient | null = null;
  try {
    const connectOpts = tlsFingerprint !== null ? { tlsFingerprint } : undefined;
    client = await withTimeout(
      connectOpts ? connect(url, token, connectOpts) : connect(url, token),
      PROBE_TIMEOUT_MS,
      "connect timed out",
    );
    await withTimeout(client.request("state:get", []), PROBE_TIMEOUT_MS, "state:get timed out");
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  } finally {
    client?.close();
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  const { promise: settled, resolve, reject } = Promise.withResolvers<T>();
  const timer = setTimeout(() => reject(new Error(message)), ms);
  timer.unref();
  void promise.then(resolve, reject);
  return settled.finally(() => clearTimeout(timer));
}

// Direct execution (`tsx src/cli.ts …` / a packaged bin): wire the real seams.
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const code = await runLiteCli(process.argv.slice(2), {
    io: {
      stdout: (line) => console.log(line),
      stderr: (line) => console.error(line),
      env: process.env,
    },
    // Production member: open the cipher, build the session cluster over the
    // bundle, and answer the fleet ladder — all composed by bootProductionLite.
    // A legs-build failure still degrades inside serve (one log line, fleet
    // channels absent), so a box with broken exec boots, joins, and gets watched.
    serve: ({ dataDir }) => bootProductionLite({ dataDir }),
    connect: connectInstanceClient,
  });
  process.exit(code);
}
