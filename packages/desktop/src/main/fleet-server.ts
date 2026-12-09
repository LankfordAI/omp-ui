/**
 * Fleet exec ladder, node side (issue #901, ADR-0062 as amended): the owner
 * half. The controlled machine holds its own ceiling — every rung decision,
 * command run, project verb, and grant raise lands here, keyed on the
 * CLAIMED dispatcher identity in the request. Refusals are answers: they ride
 * the outcome's `reason`, never a transport error.
 */
import { execFile as execFileCb } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  FLEET_APP_NO_RELEASE_DETAIL,
  FLEET_CLONE_TIMEOUT_MS,
  FLEET_EXEC_OUTPUT_MAX,
  FLEET_EXEC_TIMEOUT_MIN_MS,
  FLEET_EXEC_TIMEOUT_MS,
  cloneRepositoryName,
  fleetEffectiveRung,
  fleetGrantOf,
  fleetRungAtLeast,
  fleetRungRank,
  isUnsafeFleetId,
  maskCommandSecrets,
  FLEET_BINDING_REFUSAL,
  FleetGitBundleService,
  type AppUpdateState,
  type FleetAuditEntry,
  type FleetDetachedExecRequest,
  type FleetDetachedExecStartOutcome,
  type FleetExecOutcome,
  type FleetExecPollOutcome,
  type FleetExecPollRequest,
  type FleetExecRequest,
  type FleetGitBundlePullAbortRequest,
  type FleetGitBundlePullChunkOutcome,
  type FleetGitBundlePullChunkRequest,
  type FleetGitBundlePullStartOutcome,
  type FleetGitBundlePullStartRequest,
  type FleetGitBundlePushChunkOutcome,
  type FleetGitBundlePushChunkRequest,
  type FleetGitBundlePushFinishOutcome,
  type FleetGitBundlePushFinishRequest,
  type FleetGitBundlePushStartOutcome,
  type FleetGitBundlePushStartRequest,
  type FleetGitHasCommitOutcome,
  type FleetGitHasCommitRequest,
  type FleetGitBundleServiceOptions,
  type FleetGrantRaiseOutcome,
  type FleetGrantRaiseRequest,
  type FleetGrantRecord,
  type FleetProjectFilesOutcome,
  type FleetProjectFilesRequest,
  type FleetProjectManageOutcome,
  type FleetProjectManageRequest,
  type FleetProviderKeysOutcome,
  type FleetProviderKeysRequest,
  type FleetRequester,
  type FleetRung,
  type FleetTerminalEndRequest,
  type FleetTerminalOpenOutcome,
  type FleetTerminalOpenRequest,
  type FleetTerminalRenewOutcome,
  type FleetTerminalRenewRequest,
  type FleetSendOutcome,
  type FleetSendRequest,
  type FleetFinishOutcome,
  type FleetFinishRequest,
  type FleetSessionRequest,
  type FleetSettleOutcome,
  type FleetStopOutcome,
  type FleetUpdateAck,
  type FleetUpdateMemberRequest,
  type FleetUpdatePollOutcome,
  type FleetUpdatePollRequest,
  Registry,
  checkOmpUpdate as coreCheckOmpUpdate,
  downloadOmp,
  fetchLatestOmpVersion,
  managedOmpPath,
  readInstalledOmpVersion,
  stampOmpManager,
  withoutProviderKeys,
  type FleetPeerStore,
} from "@omp-ui/core";
import {
  credentialDigest,
  currentRemoteAuth,
  currentRemoteCredentialDigest,
  passwordSessionCredential,
  tokenMatches,
  verifyRemotePassword,
} from "@omp-ui/server";
import { FleetDetachedExecs } from "./fleet-detached-exec";
import { FleetMaintenance } from "./fleet-maintenance";
import { FleetTerminals, type FleetTerminalsDeps } from "./fleet-terminals";
import { launchFleetShell, messageOf, resolveFleetCwd, type FleetCommandDeps, type FleetCommandSpec } from "./fleet-shell";
import { isAutoUpdateFormat } from "./app-update";
import { appendMainLog } from "./main-log";

const AUDIT_RING_CAPACITY = 200;
const AUDIT_DETAIL_LIMIT = 200;
function isRootDir(realPath: string): boolean {
  return path.parse(realPath).root === realPath;
}

/**
 * Run one bounded command: fresh child, no PTY, no stdin, byte-capped output,
 * hard timeout with a tree kill. Inherits the node user's environment; the
 * caller can never override env or argv shape.
 */
export function runFleetCommand(spec: FleetCommandSpec, deps: FleetCommandDeps = {}): Promise<FleetExecOutcome> {
  const timeoutMs =
    spec.timeoutMs === null
      ? FLEET_EXEC_TIMEOUT_MS
      : Math.min(FLEET_EXEC_TIMEOUT_MS, Math.max(FLEET_EXEC_TIMEOUT_MIN_MS, Math.floor(spec.timeoutMs)));
  const resolved = resolveFleetCwd(spec.cwd, deps.homeDir ?? os.homedir);
  if (!resolved.ok) return Promise.resolve({ status: "refused", reason: resolved.reason });
  const sinks = { stdout: { chunks: [] as Buffer[], length: 0 }, stderr: { chunks: [] as Buffer[], length: 0 } };
  let truncated = false;
  let timedOut = false;
  const handle = launchFleetShell(spec.command, resolved.cwd, deps, (stream, data) => {
    const sink = sinks[stream];
    const room = FLEET_EXEC_OUTPUT_MAX - sink.length;
    if (room <= 0) {
      truncated = true;
      return;
    }
    const keep = data.subarray(0, room);
    sink.chunks.push(keep);
    sink.length += keep.length;
    if (keep.length < data.length) truncated = true;
  });
  const timer = setTimeout(() => {
    timedOut = true;
    handle.kill();
  }, timeoutMs);
  // A kill race: the child exits between the timeout and the signal — keep
  // its exit code and output, timedOut stays true.
  return handle.done.then(
    ({ exitCode, spawnError }): FleetExecOutcome => {
      clearTimeout(timer);
      // Byte caps land before decode; a split multibyte tail decodes to one
      // replacement character — acceptable, never a crash. A spawn error keeps
      // timedOut as observed but reports no exit code.
      return {
        status: "accepted",
        exitCode,
        stdout: Buffer.concat(sinks.stdout.chunks).toString("utf8"),
        stderr: spawnError === null ? Buffer.concat(sinks.stderr.chunks).toString("utf8") : spawnError,
        truncated,
        timedOut,
      };
    },
    (err: unknown): FleetExecOutcome => {
      clearTimeout(timer);
      return { status: "refused", reason: `could not start the shell: ${messageOf(err)}` };
    },
  );
}

export interface FleetServerDeps {
  registry: Registry;
  peers?: FleetPeerStore;
  logDir: string;
  broadcast: () => void;
  /** The backend's shared registration path (project:add's body, issue #904); rejects with a user-facing reason. */
  addProject: (dir: string) => Promise<void>;
  /** ProviderKeys.setKey on this machine; throws a user-facing reason. */
  installProviderKey: (envName: string, value: string) => void;
  /** Fleet remote version update (issue #901 fleet family): this machine's omp install.
   *  null when no binary resolves (fresh machine); the managed path is where a
   *  fleet-staged omp installs regardless. */
  ompInstallPath: () => string | null;
  /** Fires only after a fleet-staged omp install succeeded, so the backend
   *  re-resolves the binary and restarts nothing that pinned the old one. */
  onOmpApplied: (version: string) => void;
  /** AppUpdater's live state — `app / check` reads it, never a new network call. */
  appUpdateState: () => AppUpdateState;
  /** AppUpdater staging (download-and-verify only; NEVER an install). */
  stageAppUpdate: () => Promise<"staged" | "up-to-date" | "unavailable" | "failed">;
  /** AppUpdater.setInstallOnQuit(true) equivalent; false when the updater declined. */
  armAppUpdateOnQuit: () => boolean;
  /** Sessions running on this machine right now (apply safety). */
  liveSessions: () => number;
  /** Core's pin rule: OMP_UI_OMP_PATH names an existing file. */
  pinned: () => boolean;
  /** SessionManager.fleetSend on this machine (issue #959): stage, then deliver or resume. */
  deliverSend: (req: FleetSendRequest) => Promise<FleetSendOutcome>;
  /** SessionManager.fleetFinish on this machine (issue #978): settle, then release an already-landed worktree. */
  deliverFinish: (req: FleetFinishRequest) => Promise<FleetFinishOutcome>;
  /** SessionManager.fleetStop on this machine (issue #1164): abort the running turn. */
  deliverStop: (req: FleetSessionRequest) => Promise<FleetStopOutcome>;
  /** SessionManager.fleetSettle on this machine (issue #1165): the sidebar Settle reap. */
  deliverSettle: (req: FleetSessionRequest) => Promise<FleetSettleOutcome>;
  /** Fans a member terminal event to this machine's socket clients (issue #991); never its own window. */
  sendToClients: (channel: string, args: unknown[]) => void;
  /** Test seams. */
  commandDeps?: FleetCommandDeps;
  terminalSpawn?: FleetTerminalsDeps["spawn"];
  execGit?: (file: string, args: string[], opts: { cwd: string; timeout: number }) => Promise<{ stdout: Buffer }>;
  gitBundleOptions?: FleetGitBundleServiceOptions;
}

export class FleetServer {
  readonly #deps: FleetServerDeps;
  readonly #ring: FleetAuditEntry[] = [];
  readonly #detached: FleetDetachedExecs;
  readonly #maintenance: FleetMaintenance;
  readonly #terminals: FleetTerminals;
  /** jobId → the omp version an accepted stage was about to install; consumed
   *  by the registry's onFinish so onOmpApplied never fires for revoked work. */
  readonly #ompJobVersions = new Map<string, string>();
  readonly #gitBundles: FleetGitBundleService;
  /** transferId -> whether the push transfer requests on-demand repo initialization (requires "manage" rung). */
  readonly #gitPushInitTransfers = new Set<string>();

  constructor(deps: FleetServerDeps) {
    this.#deps = deps;
    this.#detached = new FleetDetachedExecs({
      commandDeps: deps.commandDeps,
      onFinish: (rec) =>
        this.#audit("exec-detached", rec.requester, rec.rung, true, `${rec.execId.slice(0, 8)} ${rec.state}`, rec.exitCode),
    });
    this.#maintenance = new FleetMaintenance({
      broadcast: deps.broadcast,
      onFinish: (rec) => {
        this.#audit("update", rec.requester, rec.rung, true, `${rec.kind} ${rec.state}${rec.detail === null ? "" : `: ${rec.detail}`}`, null);
        // A succeeded omp install changed the binary on disk; the backend
        // re-resolves it. Only on success — revoked/failed jobs installed
        // nothing, and dispose() never earns a callback.
        const version = this.#ompJobVersions.get(rec.jobId);
        this.#ompJobVersions.delete(rec.jobId);
        if (rec.kind === "omp" && rec.state === "succeeded" && version !== undefined) this.#deps.onOmpApplied(version);
      },
    });
    this.#terminals = new FleetTerminals({
      sendToClients: deps.sendToClients,
      spawn: deps.terminalSpawn,
      onEnd: (rec, reason, exitCode) =>
        this.#audit("terminal", rec.requester, rec.rung, true, `${rec.terminalId.slice(0, 8)} ended (${reason})`, exitCode),
    });
    this.#gitBundles = new FleetGitBundleService(deps.gitBundleOptions);
  }

  /**
   * The ladder check: effective rung = min(grant ?? "dispatch", ceiling).
   * The ceiling is the sole member-side master gate.
   * First sight of a dispatcher records it (label only) so the Fleet-access
   * UI can name it.
   */
  check(requester: FleetRequester, need: FleetRung): { ok: true; rung: FleetRung } | { ok: false; reason: string } {
    if (isUnsafeFleetId(requester.instanceId)) {
      return { ok: false, reason: "dispatcher id must not be a prototype key" };
    }
    const registry = this.#deps.registry;
    const ceiling = registry.getSetting("fleetExecCeiling");
    const auth = currentRemoteAuth();
    if (auth?.kind === "peer") {
      if (requester.instanceId !== auth.instanceId) {
        return { ok: false, reason: "peer identity mismatch" };
      }
      const peer = this.#deps.peers?.get(auth.peerId) ?? null;
      if (peer === null || peer.revokedAt !== null) {
        return { ok: false, reason: "peer credential revoked" };
      }
      const rung = fleetEffectiveRung(
        { label: peer.label, rung: peer.rung, updatedAt: peer.createdAt },
        ceiling,
      );
      if (!fleetRungAtLeast(rung, need)) {
        return { ok: false, reason: `${peer.label} holds fleet access "${rung}" on this machine; this call needs "${need}"` };
      }
      return { ok: true, rung };
    }
    this.#recordFirstSight(requester);
    const grant = fleetGrantOf(registry.getSetting("fleetGrants"), requester.instanceId);
    const connectionDigest = currentRemoteCredentialDigest();
    if (
      connectionDigest !== null &&
      grant?.credentialDigest !== undefined &&
      grant.credentialDigest !== connectionDigest
    ) {
      return {
        ok: false,
        reason: FLEET_BINDING_REFUSAL,
      };
    }
    const rung = fleetEffectiveRung(grant, ceiling);
    if (!fleetRungAtLeast(rung, need)) {
      return { ok: false, reason: `${requester.label} holds fleet access "${rung}" on this machine; this call needs "${need}"` };
    }
    return { ok: true, rung };
  }

  /** `fleet:grantRung`: the dispatcher's effective rung here (observe floor — never refused). */
  grantRung(requester: FleetRequester): { rung: FleetRung; ceiling: FleetRung; execEnabled: boolean } {
    const registry = this.#deps.registry;
    const ceiling = registry.getSetting("fleetExecCeiling");
    const auth = currentRemoteAuth();
    if (auth?.kind === "peer" && requester.instanceId === auth.instanceId) {
      const peer = this.#deps.peers?.get(auth.peerId) ?? null;
      if (peer !== null && peer.revokedAt === null) {
        return {
          rung: fleetEffectiveRung(
            { label: peer.label, rung: peer.rung, updatedAt: peer.createdAt },
            ceiling,
          ),
          ceiling,
          execEnabled: fleetRungAtLeast(ceiling, "full"),
        };
      }
    }
    this.#recordFirstSight(requester);
    return {
      rung: fleetEffectiveRung(fleetGrantOf(registry.getSetting("fleetGrants"), requester.instanceId), ceiling),
      ceiling,
      execEnabled: fleetRungAtLeast(ceiling, "full"),
    };
  }

  /** `fleet:exec`: ladder (rung 4 + master switch), then the bounded runner. */
  async exec(req: FleetExecRequest): Promise<FleetExecOutcome> {
    const gate = this.check(req.requester, "full");
    if (!gate.ok) {
      this.#audit("exec", req.requester, "full", false, req.command, null);
      return { status: "refused", reason: gate.reason };
    }
    const outcome = await runFleetCommand({ command: req.command, cwd: req.cwd, timeoutMs: req.timeoutMs }, this.#deps.commandDeps);
    this.#audit(
      "exec",
      req.requester,
      gate.rung,
      outcome.status === "accepted",
      req.command,
      outcome.status === "accepted" ? outcome.exitCode : null,
    );
    return outcome;
  }

  /** `fleet:execDetach`: same ladder as exec; the member keeps the process running past the call. */
  execDetach(req: FleetDetachedExecRequest): FleetDetachedExecStartOutcome {
    const gate = this.check(req.requester, "full");
    if (!gate.ok) {
      this.#audit("exec-detached", req.requester, "full", false, req.command, null);
      return { status: "refused", reason: gate.reason };
    }
    const outcome = this.#detached.start(req.requester, gate.rung, { command: req.command, cwd: req.cwd, timeoutMs: req.timeoutMs });
    if (outcome.status === "accepted") {
      this.#audit("exec-detached", req.requester, gate.rung, true, `${outcome.execId.slice(0, 8)} ${req.command}`, null);
    } else {
      this.#audit("exec-detached", req.requester, gate.rung, false, req.command, null);
    }
    return outcome;
  }

  /** `fleet:execPoll`: no ladder check — only the dispatcher that started the exec can see it. Never audited. */
  execPoll(req: FleetExecPollRequest): Promise<FleetExecPollOutcome> {
    this.#recordFirstSight(req.requester);
    return this.#detached.poll(req.requester, req.execId, req.waitMs, req.cancel);
  }

  /**
   * `fleet:terminalOpen` (issue #991, ADR-0084): the Terminal rung plus the
   * master switch, then one login shell under the dispatcher's own id. A user
   * opens it from the Fleet view; agents never reach this channel.
   */
  terminalOpen(req: FleetTerminalOpenRequest): FleetTerminalOpenOutcome {
    const gate = this.check(req.requester, "terminal");
    if (!gate.ok) {
      this.#audit("terminal", req.requester, "terminal", false, "open", null);
      return { status: "refused", reason: gate.reason };
    }
    const outcome = this.#terminals.open(req.requester, gate.rung, req.terminalId, req.cols, req.rows);
    const detail = outcome.status === "accepted" ? `${req.terminalId.slice(0, 8)} opened` : `open: ${outcome.reason}`;
    this.#audit("terminal", req.requester, gate.rung, outcome.status === "accepted", detail, null);
    return outcome;
  }

  /** `fleet:terminalRenew`: no ladder check — only the requester's own ids renew, and revocation ends them. Never audited. */
  terminalRenew(req: FleetTerminalRenewRequest): FleetTerminalRenewOutcome {
    return { alive: this.#terminals.renew(req.requester, req.terminalIds) };
  }

  /** `fleet:terminalEnd`: the requester's own terminal only; the end lands in the audit through onEnd. */
  terminalEnd(req: FleetTerminalEndRequest): void {
    this.#terminals.end(req.requester, req.terminalId);
  }

  /** `fleet:terminalWrite`: keystrokes into the claimed dispatcher's own terminal; anything else is dropped. */
  terminalWrite(dispatcherId: string, terminalId: string, data: string): void {
    this.#terminals.write(dispatcherId, terminalId, data);
  }

  terminalSize(dispatcherId: string, terminalId: string, cols: number, rows: number): void {
    this.#terminals.resize(dispatcherId, terminalId, cols, rows);
  }

  /**
   * The fleet session verbs' shared gate (#959, #978, #1164, #1165): a foreign
   * instance needs the Dispatch rung, the own instance skips the ladder, and
   * SessionManager re-checks the requester. Message text never enters the log.
   */
  async #sessionVerb<O extends { status: string }>(
    action: "send" | "finish" | "stop" | "settle",
    req: { requester: FleetRequester; dispatchId: string },
    deliver: () => Promise<O>,
    accepted: (outcome: O) => boolean,
  ): Promise<O | { status: "refused"; reason: string }> {
    const own = req.requester.instanceId === this.#deps.registry.getSetting("instanceId");
    let rung: FleetRung = "dispatch";
    if (!own) {
      const gate = this.check(req.requester, "dispatch");
      if (!gate.ok) {
        this.#audit(action, req.requester, "dispatch", false, req.dispatchId.slice(0, 8), null);
        return { status: "refused", reason: gate.reason };
      }
      rung = gate.rung;
    }
    const outcome = await deliver();
    this.#audit(action, req.requester, rung, accepted(outcome), `${req.dispatchId.slice(0, 8)} ${outcome.status}`, null);
    return outcome;
  }

  /**
   * `fleet:send` (issue #959): a foreign instance needs the Dispatch rung; the
   * own instance skips the ladder. SessionManager re-checks the dispatcher.
   * The message text never enters the audit log.
   */
  send(req: FleetSendRequest): Promise<FleetSendOutcome> {
    return this.#sessionVerb("send", req, () => this.#deps.deliverSend(req), (o) => o.status !== "refused");
  }

  /**
   * `fleet:finish` (issue #978): the same gate as send — a foreign instance
   * needs the Dispatch rung, the own instance skips the ladder, and
   * SessionManager re-checks the dispatcher before touching anything.
   */
  finish(req: FleetFinishRequest): Promise<FleetFinishOutcome> {
    return this.#sessionVerb("finish", req, () => this.#deps.deliverFinish(req), (o) => o.status === "finished");
  }

  /** `fleet:stop` (issue #1164): the same gate; SessionManager re-checks the requester. */
  stop(req: FleetSessionRequest): Promise<FleetStopOutcome> {
    return this.#sessionVerb("stop", req, () => this.#deps.deliverStop(req), (o) => o.status !== "refused");
  }

  /** `fleet:settle` (issue #1165): the same gate; SessionManager re-checks the requester. */
  settle(req: FleetSessionRequest): Promise<FleetSettleOutcome> {
    return this.#sessionVerb("settle", req, () => this.#deps.deliverSettle(req), (o) => o.status === "settled");
  }

  /**
   * `fleet:providerKeys` (Provider key rollout): rung 4 + master switch, then
   * each key into this machine's own credential store. The audit names env
   * names only; a key value never reaches a log, the ring, or a reason.
   */
  providerKeys(req: FleetProviderKeysRequest): FleetProviderKeysOutcome {
    const names = req.keys.map((k) => k.envName).join(", ");
    const gate = this.check(req.requester, "full");
    if (!gate.ok) {
      this.#audit("keys", req.requester, "full", false, names, null);
      return { status: "refused", reason: gate.reason };
    }
    const installed: string[] = [];
    const failed: Array<{ envName: string; reason: string }> = [];
    for (const { envName, value } of req.keys) {
      try {
        this.#deps.installProviderKey(envName, value);
        installed.push(envName);
      } catch (err) {
        failed.push({ envName, reason: messageOf(err) });
      }
    }
    this.#audit(
      "keys",
      req.requester,
      gate.rung,
      failed.length === 0,
      `installed ${installed.join(", ") || "none"}${failed.length > 0 ? `; failed ${failed.map((f) => f.envName).join(", ")}` : ""}`,
      null,
    );
    return { status: "accepted", installed, failed };
  }

  /**
   * `fleet:updateMember` (Fleet remote version update): rung 4 + master switch,
   * then the member acts on ITS OWN versions. `omp / check` reads this machine's
   * install plus the npm registry; `omp / stage` downloads into the managed path
   * as a maintenance job (the binary installs as it downloads — there is no
   * separate apply). `app / check` reads the updater state without any new
   * network call; `app / stage` downloads-and-verifies through the app's own
   * updater; `app / apply` only arms the install-on-quit hook. Nothing here can
   * restart the app or call quitAndInstall: apply is always deferred to the
   * owner quitting this machine by hand.
   */
  async updateMember(req: FleetUpdateMemberRequest): Promise<FleetUpdateAck> {
    const gate = this.check(req.requester, "full");
    if (!gate.ok) {
      this.#audit("update", req.requester, "full", false, `${req.target} ${req.action}`, null);
      return { status: "refused", reason: gate.reason };
    }
    if (req.target === "omp") {
      if (req.action === "apply") {
        // The parser refuses this combination; the member stays defensive.
        const reason = "the omp binary installs as it downloads; there is no separate apply for it";
        this.#audit("update", req.requester, gate.rung, false, `omp ${req.action}`, null);
        return { status: "refused", reason };
      }
      if (req.action === "check") {
        const info = await coreCheckOmpUpdate({ installPath: this.#deps.ompInstallPath() });
        this.#audit(
          "update",
          req.requester,
          gate.rung,
          true,
          `omp check ${info.installedVersion ?? "none"}→${info.latestVersion ?? "none"}`,
          null,
        );
        return {
          status: "accepted",
          check: {
            target: "omp",
            installedVersion: info.installedVersion,
            installPath: info.installPath,
            latestVersion: info.latestVersion,
            updateAvailable: info.updateAvailable,
            belowMinimum: info.belowMinimum,
            pinned: this.#deps.pinned(),
          },
        };
      }
      if (this.#deps.pinned()) {
        // A dev pin outranks the managed copy, so installing there would be
        // silently ignored. The reason names the variable, never a path.
        this.#audit("update", req.requester, gate.rung, false, `omp ${req.action}`, null);
        return {
          status: "refused",
          reason: "omp is pinned by OMP_UI_OMP_PATH on this machine; install into the managed path or clear the pin",
        };
      }
      const version = req.version ?? (await fetchLatestOmpVersion());
      if (version === null) {
        this.#audit("update", req.requester, gate.rung, false, `omp ${req.action}`, null);
        return { status: "refused", reason: "no omp release is available for this machine" };
      }
      const installPath = this.#deps.ompInstallPath();
      const outcome = this.#maintenance.start(req.requester, gate.rung, "omp", async (ctx) => {
        const targetPath = managedOmpPath();
        const from = await readInstalledOmpVersion(installPath ?? targetPath);
        await downloadOmp({
          version,
          targetPath,
          shouldCommit: ctx.shouldCommit,
          onProgress: (percent) => ctx.report({ percent, phase: "downloading" }),
        });
        // The binary is already installed. A manifest failure must not turn
        // that into a failed install or prevent onOmpApplied from refreshing it.
        let detail = `omp ${from ?? "none"} → ${version} at ${targetPath}`;
        try {
          stampOmpManager(targetPath, { pinned: false });
        } catch (err) {
          detail += `; warning: could not write manager.json: ${messageOf(err)}`;
        }
        return { detail };
      });
      if (outcome.status === "refused") {
        this.#audit("update", req.requester, gate.rung, false, `omp ${req.action}`, null);
        return outcome;
      }
      this.#ompJobVersions.set(outcome.jobId, version);
      this.#audit("update", req.requester, gate.rung, true, `omp → ${version} (job ${outcome.jobId.slice(0, 8)})`, null);
      return { status: "accepted", jobId: outcome.jobId };
    }
    const st = this.#deps.appUpdateState();
    if (req.action === "check") {
      // No new network call, no audit line: the updater's own state is the answer.
      return {
        status: "accepted",
        check: {
          target: "app",
          currentVersion: st.currentVersion,
          latestVersion: st.latestVersion,
          format: st.format,
          staged: st.status === "downloaded",
          installOnQuit: st.installOnQuit,
          liveSessions: this.#deps.liveSessions(),
        },
      };
    }
    if (req.action === "stage") {
      const disabled = "omp-ui auto-update is off in this install (Settings → Updates)";
      if (st.status === "disabled") {
        this.#audit("update", req.requester, gate.rung, false, `app ${req.action}`, null);
        return { status: "refused", reason: disabled };
      }
      if (!isAutoUpdateFormat(st.format)) {
        this.#audit("update", req.requester, gate.rung, false, `app ${req.action}`, null);
        return {
          status: "refused",
          reason:
            st.format === "container"
              ? "this machine runs omp-ui in a container image; pull a newer image tag and redeploy it to update"
              : st.format === "deb" || st.format === "rpm" || st.format === "flatpak"
                ? `this machine installs omp-ui as a ${st.format} package; update it with its package manager`
                : "omp-ui does not know how this machine's omp-ui was installed; update it manually",
        };
      }
      const outcome = this.#maintenance.start(req.requester, gate.rung, "app", async (ctx) => {
        ctx.report({ percent: null, phase: "staging" });
        const stagedAt = st.latestVersion ?? this.#deps.appUpdateState().latestVersion;
        const result = await this.#deps.stageAppUpdate();
        if (result === "staged") return { detail: `app staged ${stagedAt ?? ""}`.trim() };
        // A stale check costs one round trip and keeps `app / check` cheap: an
        // up-to-date train FAILS the job so the dispatcher reads the reason.
        if (result === "up-to-date") throw new Error(FLEET_APP_NO_RELEASE_DETAIL);
        if (result === "unavailable") throw new Error(disabled);
        throw new Error("the omp-ui update could not be staged on this machine");
      });
      if (outcome.status === "refused") {
        this.#audit("update", req.requester, gate.rung, false, `app ${req.action}`, null);
        return outcome;
      }
      this.#audit(
        "update",
        req.requester,
        gate.rung,
        true,
        `app → ${st.latestVersion ?? "unknown"} (job ${outcome.jobId.slice(0, 8)})`,
        null,
      );
      return { status: "accepted", jobId: outcome.jobId };
    }
    // app / apply: arm only. Re-check the ladder; this machine restarts when
    // its owner quits it — never here.
    const applyGate = this.check(req.requester, "full");
    if (!applyGate.ok) {
      this.#audit("update", req.requester, "full", false, `app ${req.action}`, null);
      return { status: "refused", reason: applyGate.reason };
    }
    const live = this.#deps.liveSessions();
    if (live > 0 && !req.allowLiveSessions) {
      this.#audit("update", req.requester, applyGate.rung, false, `app ${req.action}`, null);
      return { status: "refused", reason: `${live} live session(s) run on this machine; stop them or choose Install when I quit` };
    }
    if (this.#deps.appUpdateState().status !== "downloaded") {
      this.#audit("update", req.requester, applyGate.rung, false, `app ${req.action}`, null);
      return { status: "refused", reason: "no omp-ui update is staged on this machine" };
    }
    if (!this.#deps.armAppUpdateOnQuit()) {
      this.#audit("update", req.requester, applyGate.rung, false, `app ${req.action}`, null);
      return { status: "refused", reason: "this machine's updater declined to arm the install" };
    }
    this.#audit("update", req.requester, gate.rung, true, "app apply arm-on-quit", null);
    return { status: "accepted", detail: "arm-on-quit" };
  }

  /** `fleet:updatePoll`: no ladder check — only the dispatcher that started the job can see it. Never audited. */
  updatePoll(req: FleetUpdatePollRequest): Promise<FleetUpdatePollOutcome> {
    this.#recordFirstSight(req.requester);
    return this.#maintenance.poll(req.requester, req.jobId, req.waitMs);
  }

  /**
   * Revoke every running detached exec or maintenance job whose starter no
   * longer holds Full control here, and end every fleet terminal whose
   * dispatcher no longer holds the Terminal rung (issue #991).
   */
  enforceLadder(): void {
    const registry = this.#deps.registry;
    const ceiling = registry.getSetting("fleetExecCeiling");
    const grants = registry.getSetting("fleetGrants");
    const allPeers = this.#deps.peers?.list({ includeRevoked: true }) ?? [];
    const holds = (id: string, need: FleetRung): boolean => {
      const peersForId = allPeers.filter((p) => p.instanceId === id);
      const activePeers = peersForId.filter((p) => p.revokedAt === null);
      if (
        activePeers.some((p) =>
          fleetRungAtLeast(
            fleetEffectiveRung({ label: p.label, rung: p.rung, updatedAt: p.createdAt }, ceiling),
            need,
          ),
        )
      ) {
        return true;
      }
      const grant = fleetGrantOf(grants, id);
      if (peersForId.length > 0 && grant === undefined) {
        return false;
      }
      return fleetRungAtLeast(fleetEffectiveRung(grant, ceiling), need);
    };
    this.#detached.revokeWhere((id) => holds(id, "full"));
    this.#maintenance.revokeWhere((id) => holds(id, "full"));
    this.#terminals.revokeWhere((id) => holds(id, "terminal"));
  }

  /** Quit path: kill every running detached exec and fleet terminal, revoke every maintenance job (never install on the way out). */
  dispose(): void {
    this.#detached.dispose();
    this.#maintenance.dispose();
    this.#terminals.dispose();
    this.#gitBundles.dispose();
    this.#gitPushInitTransfers.clear();
  }

  /** `fleet:projectManage`: rung 3 + declared roots; the fixed clone/register verbs. */
  async projectManage(req: FleetProjectManageRequest): Promise<FleetProjectManageOutcome> {
    const gate = this.check(req.requester, "manage");
    if (!gate.ok) {
      this.#audit("manage", req.requester, "manage", false, req.verb, null);
      return { status: "refused", reason: gate.reason };
    }
    const roots = this.#deps.registry.getSetting("fleetProjectRoots");
    if (roots.length === 0) {
      this.#audit("manage", req.requester, gate.rung, false, req.verb, null);
      return { status: "refused", reason: "no project roots are declared on this machine" };
    }
    const outcome = req.verb === "clone" ? await this.#clone(req.repositoryUrl, roots) : await this.#register(req.path, roots);
    this.#audit(
      "manage",
      req.requester,
      gate.rung,
      outcome.status === "accepted",
      `${req.verb} ${outcome.status === "accepted" ? outcome.path : ""}`.trim(),
      null,
    );
    return outcome;
  }

  async #clone(repositoryUrl: string, roots: string[]): Promise<FleetProjectManageOutcome> {
    let url: URL;
    try {
      url = new URL(repositoryUrl);
    } catch {
      return { status: "refused", reason: "repositoryUrl must be a valid URL" };
    }
    if (url.protocol !== "https:") return { status: "refused", reason: "clone accepts https URLs only" };
    if (url.username !== "" || url.password !== "") return { status: "refused", reason: "repositoryUrl must not carry credentials" };
    const name = cloneRepositoryName(url.pathname);
    if (name === null) return { status: "refused", reason: "repositoryUrl has no usable repository name" };
    let dest: string | null = null;
    for (const root of roots) {
      let realRoot: string;
      try {
        realRoot = fs.realpathSync(root);
      } catch {
        continue;
      }
      if (isRootDir(realRoot)) continue;
      const candidate = path.join(root, name);
      if (!fs.existsSync(candidate)) {
        dest = candidate;
        break;
      }
    }
    if (dest === null) return { status: "refused", reason: `every project root already holds a directory named ${name}` };
    try {
      await this.#git(["clone", "--filter=blob:none", "--", url.toString(), dest], { cwd: path.dirname(dest), timeout: FLEET_CLONE_TIMEOUT_MS });
    } catch (err) {
      const message = messageOf(err);
      if (/timed out|ETIMEDOUT/i.test(message)) {
        return { status: "refused", reason: "clone timed out — use fleet.exec for long-running setup" };
      }
      const capped = message.length > 2000 ? `…${message.slice(-2000)}` : message;
      return { status: "refused", reason: `git clone failed: ${capped}` };
    }
    try {
      await this.#deps.addProject(dest);
    } catch (err) {
      return { status: "refused", reason: `cloned to ${dest} but registration failed: ${messageOf(err)}` };
    }
    return { status: "accepted", path: dest, headCommit: await this.#headCommit(dest) };
  }

  async #register(rawPath: string, roots: string[]): Promise<FleetProjectManageOutcome> {
    let real: string;
    try {
      real = fs.realpathSync(rawPath);
    } catch {
      return { status: "refused", reason: `${rawPath} does not exist on this machine` };
    }
    let isDir: boolean;
    try {
      isDir = fs.statSync(real).isDirectory();
    } catch {
      isDir = false;
    }
    if (!isDir) return { status: "refused", reason: `${real} is not a directory on this machine` };
    const underRoot = roots.some((root) => {
      let realRoot: string;
      try {
        realRoot = fs.realpathSync(root);
      } catch {
        return false;
      }
      if (isRootDir(realRoot)) return false;
      return real === realRoot || real.startsWith(realRoot + path.sep);
    });
    if (!underRoot) return { status: "refused", reason: `${real} is not under a declared project root` };
    try {
      await this.#deps.addProject(real);
    } catch (err) {
      return { status: "refused", reason: `registration failed: ${messageOf(err)}` };
    }
    const headCommit = fs.existsSync(path.join(real, ".git")) ? await this.#headCommit(real) : null;
    return { status: "accepted", path: real, headCommit };
  }

  /**
   * `fleet:projectFiles` (Project copy, issue #992): rung 3, then each carried
   * gitignored file into a registered checkout under a declared root. New
   * files only — an existing path is never overwritten — and a write whose
   * parent resolves outside the checkout (a tracked symlink) is refused. Files
   * land owner-only (0600, or 0700 when executable). The audit names the
   * checkout and counts, never a file's bytes.
   */
  async projectFiles(req: FleetProjectFilesRequest): Promise<FleetProjectFilesOutcome> {
    const gate = this.check(req.requester, "manage");
    if (!gate.ok) {
      this.#audit("manage", req.requester, "manage", false, "files", null);
      return { status: "refused", reason: gate.reason };
    }
    const refuse = (reason: string): FleetProjectFilesOutcome => {
      this.#audit("manage", req.requester, gate.rung, false, `files ${req.path}`, null);
      return { status: "refused", reason };
    };
    let real: string;
    try {
      real = fs.realpathSync(req.path);
    } catch {
      return refuse(`${req.path} does not exist on this machine`);
    }
    const roots = this.#deps.registry.getSetting("fleetProjectRoots");
    const underRoot = roots.some((root) => {
      let realRoot: string;
      try {
        realRoot = fs.realpathSync(root);
      } catch {
        return false;
      }
      if (isRootDir(realRoot)) return false;
      return real.startsWith(realRoot + path.sep);
    });
    if (!underRoot) return refuse(`${real} is not under a declared project root`);
    const registered = this.#deps.registry.projects.some((p) => {
      try {
        return fs.realpathSync(p.path) === real;
      } catch {
        return false;
      }
    });
    if (!registered) return refuse(`${real} is not a registered project`);
    const written: string[] = [];
    const failed: Array<{ path: string; reason: string }> = [];
    for (const file of req.files) {
      const target = path.join(real, ...file.path.split("/"));
      try {
        // The deepest folder that already exists must resolve inside the
        // checkout before mkdir can follow a tracked symlink out of it.
        let existing = path.dirname(target);
        while (!fs.existsSync(existing)) existing = path.dirname(existing);
        const resolved = await fs.promises.realpath(existing);
        if (resolved !== real && !resolved.startsWith(real + path.sep)) throw new Error("its folder resolves outside the checkout");
        await fs.promises.mkdir(path.dirname(target), { recursive: true });
        // "wx": refuse an existing path, including one a symlink names.
        await fs.promises.writeFile(target, Buffer.from(file.data, "base64"), { flag: "wx", mode: file.executable ? 0o700 : 0o600 });
        written.push(file.path);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        failed.push({ path: file.path, reason: code === "EEXIST" ? "already exists in the new checkout" : messageOf(err) });
      }
    }
    this.#audit(
      "manage",
      req.requester,
      gate.rung,
      failed.length === 0,
      `files ${written.length}/${req.files.length} into ${real}`,
      null,
    );
    return { status: "accepted", written, failed };
  }

  /** Resolves `projectCwd` if it matches a registered project on this machine, else null. */
  #resolveRegisteredProject(projectCwd: string): string | null {
    let real: string;
    try {
      real = fs.realpathSync(projectCwd);
    } catch {
      return null;
    }
    for (const p of this.#deps.registry.projects) {
      try {
        if (fs.realpathSync(p.path) === real) return real;
      } catch {
        // Skip missing/unreadable project path.
      }
    }
    return null;
  }

  /** Resolves `worktreePath` if it matches an owned session worktree or a registered project on this machine, else null. */
  #resolveAuthorizedPullPath(worktreePath: string): string | null {
    let real: string;
    try {
      real = fs.realpathSync(worktreePath);
    } catch {
      return null;
    }
    for (const s of this.#deps.registry.sessions) {
      const candidate = s.worktree?.path ?? s.projectCwd;
      try {
        if (fs.realpathSync(candidate) === real) return real;
      } catch {
        // Skip missing/unreadable path.
      }
    }
    return this.#resolveRegisteredProject(real);
  }

  /**
   * `fleet:gitHasCommit`: rung `dispatch`, verifies `projectCwd` is registered, probes commit presence.
   * Dispatch-level peers already have full read/write session access to registered projects and their
   * worktrees (via `session:spawn`, `branch:diff`, `project:readFile`), so git-bundle sync and pull
   * intentionally share the `dispatch` rung while isolating incoming commits under `refs/omp-ui/sync/*`.
   */
  async gitHasCommit(req: FleetGitHasCommitRequest): Promise<FleetGitHasCommitOutcome> {
    const gate = this.check(req.requester, "dispatch");
    if (!gate.ok) {
      return { status: "refused", reason: gate.reason };
    }
    const resolved = this.#resolveRegisteredProject(req.projectCwd);
    if (resolved === null) {
      return { status: "refused", reason: `${req.projectCwd} is not a registered project on this machine` };
    }
    const has = await this.#gitBundles.hasCommit(resolved, req.sha);
    return { status: "ok", has };
  }

  /** `fleet:gitBundlePushStart`: rung `manage` when `initRepoName` is set, else `dispatch`. */
  gitBundlePushStart(req: FleetGitBundlePushStartRequest): FleetGitBundlePushStartOutcome {
    const isInit = req.initRepoName !== undefined && req.initRepoName !== null;
    const need: FleetRung = isInit ? "manage" : "dispatch";
    const gate = this.check(req.requester, need);
    if (!gate.ok) {
      if (isInit) this.#audit("manage", req.requester, "manage", false, `git-init ${req.initRepoName}`, null);
      return { status: "refused", reason: gate.reason };
    }
    let normalizedReq = req;
    if (!isInit) {
      const resolved = this.#resolveRegisteredProject(req.projectCwd);
      if (resolved === null) {
        return { status: "refused", reason: `${req.projectCwd} is not a registered project on this machine` };
      }
      normalizedReq = { ...req, projectCwd: resolved };
    }
    const outcome = this.#gitBundles.pushStart(req.requester.instanceId, normalizedReq);
    if (outcome.status === "accepted" && isInit) {
      this.#gitPushInitTransfers.add(outcome.transferId);
    }
    return outcome;
  }

  /** `fleet:gitBundlePushChunk`: rung `dispatch`, appends a chunk to an active push transfer. */
  gitBundlePushChunk(req: FleetGitBundlePushChunkRequest): FleetGitBundlePushChunkOutcome {
    const gate = this.check(req.requester, "dispatch");
    if (!gate.ok) {
      return { status: "refused", reason: gate.reason };
    }
    return this.#gitBundles.pushChunk(req.requester.instanceId, req);
  }

  /** `fleet:gitBundlePushFinish`: rung `manage` if init transfer else `dispatch`; unbundles and optionally initializes+registers repo. */
  async gitBundlePushFinish(req: FleetGitBundlePushFinishRequest): Promise<FleetGitBundlePushFinishOutcome> {
    const isInit = this.#gitPushInitTransfers.has(req.transferId);
    const need: FleetRung = isInit ? "manage" : "dispatch";
    const gate = this.check(req.requester, need);
    if (!gate.ok) {
      return { status: "refused", reason: gate.reason };
    }
    this.#gitPushInitTransfers.delete(req.transferId);
    const roots = this.#deps.registry.getSetting("fleetProjectRoots");
    const outcome = await this.#gitBundles.pushFinish(req.requester.instanceId, req, {
      resolveProjectDir: (projectCwd) => this.#resolveRegisteredProject(projectCwd),
      projectRoots: roots,
      addProject: this.#deps.addProject,
    });
    if (isInit) {
      this.#audit(
        "manage",
        req.requester,
        gate.rung,
        outcome.status === "accepted",
        outcome.status === "accepted" ? `git-init ${outcome.projectCwd}` : `git-init failed`,
        null,
      );
    }
    return outcome;
  }

  /**
   * `fleet:gitBundlePullStart`: rung `dispatch`, verifies `worktreePath` belongs to an owned session or
   * registered project. Intentionally a Dispatch-level read capability matching `branch:diff` and
   * `session:spawn` over registered projects on this member.
   */
  async gitBundlePullStart(req: FleetGitBundlePullStartRequest): Promise<FleetGitBundlePullStartOutcome> {
    const gate = this.check(req.requester, "dispatch");
    if (!gate.ok) {
      return { status: "refused", reason: gate.reason };
    }
    const resolved = this.#resolveAuthorizedPullPath(req.worktreePath);
    if (resolved === null) {
      return {
        status: "refused",
        reason: `${req.worktreePath} is not an owned session worktree or registered project on this machine`,
      };
    }
    return this.#gitBundles.pullStart(req.requester.instanceId, { ...req, worktreePath: resolved });
  }

  /** `fleet:gitBundlePullChunk`: rung `dispatch`, streams next chunk of an active pull transfer. */
  gitBundlePullChunk(req: FleetGitBundlePullChunkRequest): FleetGitBundlePullChunkOutcome {
    const gate = this.check(req.requester, "dispatch");
    if (!gate.ok) {
      return { status: "refused", reason: gate.reason };
    }
    return this.#gitBundles.pullChunk(req.requester.instanceId, req);
  }

  /** `fleet:gitBundlePullAbort`: rung `dispatch`, aborts an active pull transfer. */
  gitBundlePullAbort(req: FleetGitBundlePullAbortRequest): void {
    const gate = this.check(req.requester, "dispatch");
    if (!gate.ok) return;
    this.#gitBundles.pullAbort(req.requester.instanceId, req);
  }

  async #headCommit(dir: string): Promise<string | null> {
    try {
      const { stdout } = await this.#git(["rev-parse", "HEAD"], { cwd: dir, timeout: 5_000 });
      const head = stdout.toString("utf8").trim();
      return head === "" ? null : head;
    } catch {
      return null;
    }
  }

  #git(args: string[], opts: { cwd: string; timeout: number }): Promise<{ stdout: Buffer }> {
    const injected = this.#deps.execGit;
    if (injected !== undefined) return injected("git", args, opts);
    const { promise, resolve, reject } = Promise.withResolvers<{ stdout: Buffer }>();
    execFileCb("git", args, { ...opts, env: withoutProviderKeys(process.env), maxBuffer: 1_048_576 }, (err, stdout) => {
      if (err !== null) reject(err);
      else resolve({ stdout: Buffer.from(stdout) });
    });
    return promise;
  }

  /**
   * `fleet:grantRaise`: the manager re-presents the node's join credential;
   * this node verifies it against its OWN settings before writing any grant.
   * The credential never enters a log or the audit ring.
   */
  grantRaise(req: FleetGrantRaiseRequest): FleetGrantRaiseOutcome {
    const registry = this.#deps.registry;
    if (isUnsafeFleetId(req.requester.instanceId)) {
      return { ok: false, reason: "dispatcher id must not be a prototype key" };
    }
    const presented = this.#verifiedCredentialDigest(req.credential);
    if (presented === null) {
      this.#audit("grant-raise", req.requester, "raise", false, `target ${req.targetRung}: wrong credential`, null);
      return { ok: false, reason: "the token or password does not match this machine" };
    }
    // Finding 6: a dispatcher id is bound to the high-entropy credential digest
    // first presented with it (token digest or passwordSessionCredential digest,
    // never an unsalted raw-password hash). A mismatched re-presentation is
    // refused without revealing which credential the grant holds; an unbound
    // (legacy) row backfills here.
    const existing = fleetGrantOf(registry.getSetting("fleetGrants"), req.requester.instanceId);
    if (existing !== undefined && existing.credentialDigest !== undefined && existing.credentialDigest !== presented) {
      this.#audit("grant-raise", req.requester, "raise", false, `target ${req.targetRung}: dispatcher id bound to a different credential`, null);
      return { ok: false, reason: FLEET_BINDING_REFUSAL };
    }
    const ceiling = registry.getSetting("fleetExecCeiling");
    if (fleetRungRank(req.targetRung) > fleetRungRank(ceiling)) {
      this.#audit("grant-raise", req.requester, "raise", false, `target ${req.targetRung}: above ceiling ${ceiling}`, null);
      return { ok: false, reason: `this machine's ceiling is "${ceiling}"; a grant above it never takes effect` };
    }
    const grants = { ...registry.getSetting("fleetGrants") };
    grants[req.requester.instanceId] = {
      rung: req.targetRung,
      label: req.requester.label,
      updatedAt: new Date().toISOString(),
      credentialDigest: presented,
    };
    registry.setSetting("fleetGrants", grants);
    this.#deps.broadcast();
    this.#audit("grant-raise", req.requester, "raise", true, `raised to ${req.targetRung}`, null);
    // A "raise" may name a lower rung: a dispatcher it drops below Full loses its running detached execs.
    this.enforceLadder();
    return { ok: true, rung: req.targetRung };
  }

  /**
   * Node-local grant edit (Settings → Fleet access). null resets to the join
   * default: the label-only record stays so the dispatcher keeps its row, and
   * its credential binding is dropped — the owner's re-grant path after a
   * token or password rotation.
   */
  setGrant(dispatcherId: string, rung: FleetRung | null): void {
    if (dispatcherId === "" || isUnsafeFleetId(dispatcherId)) {
      throw new Error("dispatcher id must not be a prototype key");
    }
    const registry = this.#deps.registry;
    const grants = { ...registry.getSetting("fleetGrants") };
    const prev = fleetGrantOf(grants, dispatcherId);
    const label = prev?.label ?? "";
    if (rung === null && prev?.rung === undefined && prev?.credentialDigest === undefined) return;
    grants[dispatcherId] = {
      ...(rung === null ? {} : { rung }),
      label,
      updatedAt: new Date().toISOString(),
      // A rung edit keeps the credential binding so it cannot be stolen; a
      // reset to the default ALSO drops it — the owner-local unbind path for
      // token/password rotation (the old credential can no longer verify, so
      // without this a rotated machine could never re-grant from the UI).
      ...(rung === null || prev?.credentialDigest === undefined ? {} : { credentialDigest: prev.credentialDigest }),
    };
    registry.setSetting("fleetGrants", grants);
    this.#audit(
      "grant-set",
      { instanceId: dispatcherId, label, kind: "user", sourceTabId: null },
      "set",
      true,
      rung === null ? "reset to default" : `set ${rung}`,
      null,
    );
    this.enforceLadder();
  }

  /**
   * Verifies `credential` against this machine's settings and returns the
   * high-entropy binding digest (or null when invalid). Both the raw password
   * and its derived `passwordSessionCredential(hash)` map to the same
   * session-credential digest, so a raw password is never hashed with unsalted
   * SHA-256 and a password holder's WS cookie/session matches a password raise.
   */
  #verifiedCredentialDigest(credential: string): string | null {
    const registry = this.#deps.registry;
    if (credential === "") return null;
    const remoteToken = registry.getSetting("remoteToken");
    if (tokenMatches(remoteToken, credential)) return credentialDigest(remoteToken);
    const hash = registry.getSetting("remotePasswordHash");
    if (hash === "") return null;
    const sessionCred = passwordSessionCredential(hash);
    if (tokenMatches(sessionCred, credential)) return credentialDigest(sessionCred);
    if (verifyRemotePassword(credential, registry.getSetting("remotePasswordSalt"), hash)) {
      return credentialDigest(sessionCred);
    }
    return null;
  }

  #recordFirstSight(requester: FleetRequester): void {
    if (isUnsafeFleetId(requester.instanceId)) return;
    const registry = this.#deps.registry;
    const grants = registry.getSetting("fleetGrants");
    if (Object.hasOwn(grants, requester.instanceId)) return;
    // Label-only record: the default rung stays in force (rung omitted).
    const next: Record<string, FleetGrantRecord> = {
      ...grants,
      [requester.instanceId]: { label: requester.label, updatedAt: new Date().toISOString() },
    };
    registry.setSetting("fleetGrants", next);
  }

  /** Newest last, ring-capped (the breadcrumbs idiom; fleet-audit.log on disk). */
  auditEntries(): FleetAuditEntry[] {
    return [...this.#ring];
  }

  #audit(
    action: FleetAuditEntry["action"],
    requester: FleetRequester,
    rung: FleetAuditEntry["rung"],
    accepted: boolean,
    detail: string,
    exitCode: number | null,
  ): void {
    // Mask first, then truncate: a secret straddling the boundary is still
    // masked before the cut (security review, finding 8).
    const masked = maskCommandSecrets(detail);
    const entry: FleetAuditEntry = {
      at: new Date().toISOString(),
      dispatcherId: requester.instanceId,
      dispatcherLabel: requester.label,
      sourceTabId: requester.sourceTabId,
      action,
      rung,
      accepted,
      detail: masked.length > AUDIT_DETAIL_LIMIT ? `${masked.slice(0, AUDIT_DETAIL_LIMIT - 1)}…` : masked,
      exitCode,
    };
    this.#ring.push(entry);
    if (this.#ring.length > AUDIT_RING_CAPACITY) this.#ring.shift();
    appendMainLog(this.#deps.logDir, "fleet-audit.log", JSON.stringify(entry));
  }
}
