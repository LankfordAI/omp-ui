/**
 * Session scheduler (issues #899, #1629; ADR-0061, ADR-0107): resolves a
 * dispatch request to concrete targets using `FleetHostManager`'s inventory,
 * sends one `session:spawn` per target carrying the prompt, tracks unresolved
 * outcomes in memory until observed, and routes child-session lifecycle verbs
 * (`statusText`, `send`, `finish`, `stop`, `settle`).
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  CH,
  FLEET_GIT_BUNDLE_CHUNK_BYTES,
  FLEET_STATUS_WAIT_MAX_MS,
  LOCAL_MACHINE_KEY,
  PLACEMENT_WEIGHT,
  PROVIDER_ENV_NAMES,
  PROVIDER_KEY_SPECS,
  NoNewCommitsError,
  choosePlacement,
  createDeterministicEphemeralBaseCommit,
  createLocalGitBundle,
  defaultPullBranchName,
  deriveFleetTitle,
  eligibleMachineCount,
  fleetChildBusy,
  fleetChoiceText,
  fleetMachineName,
  fleetSessionState,
  git,
  isForwardableProviderEnv,
  mintBranchName,
  parseFleetDispatchRequest,
  parseFleetInteractiveSpawnRequest,
  parseFleetModelChoice,
  providerEnvNamesForModel,
  sanitizeLocalPullBranchName,
  snapshotLocalWipCommit,
  unbundleAndRebaseEphemeralBranch,
  unbundlePulledBranch,
  unmetFleetRequirements,
  validateFleetTitle,
  worktreeBranchPrefix,
  type FleetDispatchOutcome,
  type FleetDispatchRequest,
  type FleetDispatchResult,
  type FleetEphemeralWorkspace,
  type FleetFinishOutcome,
  type FleetFinishRequest,
  type FleetInteractiveSpawnRequest,
  type FleetInteractiveSpawnResult,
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
  type FleetHostProject,
  type FleetMachine,
  type FleetPendingDispatch,
  type FleetPullBranchOptions,
  type FleetPullBranchResult,
  type FleetRequester,
  type FleetSendOutcome,
  type FleetSendRequest,
  type FleetSessionRequest,
  type FleetSettleOutcome,
  type FleetStopOutcome,
  type FleetToolFinishArgs,
  type FleetToolSendArgs,
  type NewPtySpawnRequest,
  type NewRpcSpawnRequest,
  type PlacementCandidate,
  type SessionCapabilityOverrides,
  type SessionMode,
  type SessionRoutine,
  type SessionSummary,
  type SpawnAnswer,
} from "@omp-ui/core";
import type { FleetHostManager } from "./fleet-host-manager";
import { TIMED_OUT, callFleetMember, messageOf, within } from "./fleet-member-call";

/** Matches the pre-fix spawnRequestCodec message that stripped parseSpawnRequest detail. */
function isBareSpawnCodecError(msg: string): boolean {
  return (
    msg.includes("argument 0 must be a valid spawn request") &&
    !msg.includes("argument 0 must be a valid spawn request (")
  );
}

/** Each status summary races this window; a slow owner reads "summary unavailable". */
const SUMMARY_TIMEOUT_MS = 5_000;
/**
 * The user-path ceiling for one spawn answer (issue #907): a wedged remote
 * session:spawn must settle as "unknown" — pending row plus retry — instead
 * of holding the New session dialog forever. A legit spawn settles in
 * milliseconds; the worst legit case rides the git worktree ceiling
 * (ADD_TIMEOUT_MS = 60 s, packages/core/src/worktree.ts) plus relay and
 * boot writes, so 90 s leaves ~30 s of margin. The agent path keeps its own
 * tighter bound (AGENT_FLEET_DEADLINE_MS, 45 s, inside the 60 s host-answer
 * watchdog).
 */
const USER_FLEET_DEADLINE_MS = 90_000;

export type DispatchOrigin =
  | { kind: "user" }
  | { kind: "webhook" }
  | { kind: "agent"; sourceTabId: string }
  | { kind: "mcp"; sourceTabId: string }
  | { kind: "routine"; routine: SessionRoutine };

export interface SessionSchedulerDeps {
  hosts: Pick<FleetHostManager, "machines" | "requester"> & {
    localMachine?: FleetHostManager["localMachine"];
  };
  spawnLocal(req: NewRpcSpawnRequest): Promise<SpawnAnswer>;
  request(id: string, channel: string, args: unknown[]): Promise<unknown>;
  knownDispatchIds(): Set<string>;
  fleetSessions(): Promise<Array<{ machineKey: string; nickname: string | null; summary: SessionSummary }>>;
  localSummary(tabId: string): Promise<string>;
  broadcast(): Promise<void>;
  watchAgentDispatch(sourceTabId: string, dispatches: Array<{ dispatchId: string; machineKey: string }>): void;
  nextBroadcast(timeoutMs: number): Promise<void>;
  sendLocal(req: FleetSendRequest): Promise<FleetSendOutcome>;
  finishLocal(req: FleetFinishRequest): Promise<FleetFinishOutcome>;
  stopLocal(req: FleetSessionRequest): Promise<FleetStopOutcome>;
  settleLocal(req: FleetSessionRequest): Promise<FleetSettleOutcome>;
  sessionCapabilityOverrides(tabId: string): SessionCapabilityOverrides | null;
  /** Optional: reads local provider API key value (stored/env/shell) for RAM-only forwarding to remote workers. */
  providerKeyValue?: (envName: string) => string | null;
  /** Optional: returns local favorite model selectors (star order) for fallback model selection when forwarding keys. */
  localModelFavorites?: () => string[];
  now?: () => number;
  uuid?: () => string;
}

/** One resolved target: where the copy goes, or why it cannot. */
interface ResolvedTarget {
  machine: FleetMachine | null;
  machineKey: string;
  projectCwd: string;
  project: FleetHostProject | null;
  failure: string | null;
  /** True when the remote machine lacks a matching checkout and will receive a disposable ephemeral workspace. */
  ephemeralFallback?: boolean;
  /** Local source checkout used for commit sync or ephemeral workspace staging, when available. */
  localSourceCwd?: string | null;
  /** Normalized repositoryKey of the local source project, if any. */
  localRepositoryKey?: string | null;
  /** Display name of the local source project, if any. */
  localProjectName?: string | null;
}

/** True when `cwd` exists on disk as a git checkout (`.git` dir or file). */
function hasLocalGitCheckout(cwd: string | null | undefined): cwd is string {
  if (!cwd) return false;
  try {
    return fs.existsSync(path.join(cwd, ".git"));
  } catch {
    return false;
  }
}

const EPHEMERAL_BASE_REF_PREFIX = "refs/omp-ui/ephemeral-base/";

function modelProviderPrefix(selector: string | null | undefined): string | null {
  if (!selector) return null;
  const trimmed = selector.trim();
  const slash = trimmed.indexOf("/");
  if (slash <= 0) return null;
  return trimmed.slice(0, slash).toLowerCase();
}

/** Streams a local bundle file to a remote member via pushStart/pushChunk/pushFinish. */
async function pushBundleToMember(
  request: SessionSchedulerDeps["request"],
  machineKey: string,
  machineName: string,
  startReq: FleetGitBundlePushStartRequest,
  bundlePath: string,
  deadlineMs: number,
): Promise<FleetGitBundlePushFinishOutcome> {
  const started = await callFleetMember<FleetGitBundlePushStartOutcome>(
    request,
    machineKey,
    CH.fleetGitBundlePushStart,
    [startReq],
    machineName,
    deadlineMs,
  );
  if (started.status !== "accepted") {
    return { status: "refused", reason: started.reason };
  }
  const transferId = started.transferId;
  const fd = fs.openSync(bundlePath, "r");
  try {
    const buf = Buffer.allocUnsafe(FLEET_GIT_BUNDLE_CHUNK_BYTES);
    let seq = 0;
    for (;;) {
      const bytesRead = fs.readSync(fd, buf, 0, buf.length, null);
      if (bytesRead <= 0) break;
      const chunkReq: FleetGitBundlePushChunkRequest = {
        requester: startReq.requester,
        transferId,
        seq,
        data: buf.subarray(0, bytesRead).toString("base64"),
      };
      const chunkOutcome = await callFleetMember<FleetGitBundlePushChunkOutcome>(
        request,
        machineKey,
        CH.fleetGitBundlePushChunk,
        [chunkReq],
        machineName,
        deadlineMs,
      );
      if (chunkOutcome.status !== "accepted") {
        return { status: "refused", reason: chunkOutcome.reason };
      }
      seq += 1;
    }
  } finally {
    try {
      fs.closeSync(fd);
    } catch {
      // Best-effort close.
    }
  }
  const finishReq: FleetGitBundlePushFinishRequest = {
    requester: startReq.requester,
    transferId,
  };
  return callFleetMember<FleetGitBundlePushFinishOutcome>(
    request,
    machineKey,
    CH.fleetGitBundlePushFinish,
    [finishReq],
    machineName,
    deadlineMs,
  );
}

export class SessionScheduler {
  readonly #deps: SessionSchedulerDeps;
  readonly #now: () => number;
  readonly #uuid: () => string;
  /** Unknown outcomes by dispatchId; in memory only (BackendState.fleetPending). */
  readonly #pending = new Map<string, FleetPendingDispatch>();

  constructor(deps: SessionSchedulerDeps) {
    this.#deps = deps;
    this.#now = deps.now ?? Date.now;
    this.#uuid = deps.uuid ?? randomUUID;
  }

  async dispatch(
    raw: FleetDispatchRequest,
    who: DispatchOrigin,
    opts: { deadlineMs?: number } = {},
  ): Promise<FleetDispatchResult> {
    // The channel codec already parsed a user request; the agent path arrives unparsed.
    const req = parseFleetDispatchRequest(raw);
    const machines = await this.#deps.hosts.machines();
    const targets = this.#resolveTargets(req, machines);
    const title = validateFleetTitle(req.title?.trim() || deriveFleetTitle(req.prompt));
    const batchId = req.retryOf !== undefined ? req.retryOf.batchId : targets.length > 1 ? this.#uuid() : null;
    const requestedBy = this.#deps.hosts.requester(
      who.kind,
      who.kind === "agent" || who.kind === "mcp" ? who.sourceTabId : null,
    );
    // An agent/MCP-dispatched child inherits its source session's
    // capability overrides (issue #1431, plan §1.4): the source's owned
    // record carries the map; a user/routine/webhook dispatch starts
    // clean (a routine's tool policy already owns scope — ADR-0100). An
    // MCP endpoint's client id is not an owned tab, so an unresolvable
    // source simply starts clean. Carried even to remote hosts — an older
    // one gets the #1329 retry-without-key below.
    const inheritedOverrides =
      who.kind === "agent" || who.kind === "mcp"
        ? this.#deps.sessionCapabilityOverrides(who.sourceTabId)
        : null;
    let pendingAdded = false;
    const outcomes = await Promise.all(
      targets.map(async (target): Promise<FleetDispatchOutcome> => {
        const dispatchId = req.retryOf?.dispatchId ?? this.#uuid();
        let projectCwd = target.projectCwd;
        if (target.failure !== null || (target.project === null && !target.ephemeralFallback)) {
          return { dispatchId, machineKey: target.machineKey, projectCwd, status: "failed", message: target.failure ?? "no project" };
        }
        const local = target.machineKey === LOCAL_MACHINE_KEY;
        if (who.kind === "routine" && !local) {
          return { dispatchId, machineKey: target.machineKey, projectCwd, status: "failed", message: "routines only target local projects" };
        }
        // Every dispatch is bounded (issue #907): the caller's deadline wins,
        // the user path defaults to USER_FLEET_DEADLINE_MS. A wedged answer
        // settles as "unknown" below instead of hanging the New session
        // dialog; a local spawn rides the same bound, but its worst legit
        // case (~65 s on the git ceiling) stays under the default.
        const deadlineMs = opts.deadlineMs ?? USER_FLEET_DEADLINE_MS;
        const machineName = target.machine ? fleetMachineName(target.machine) : target.machineKey;
        let baseRef: string | null = null;
        const memberHeadSha: string | null = target.project?.headCommit ?? null;
        let ephemeralWorkspace: FleetEphemeralWorkspace | null = null;
        let pinnedWipRef: { localCwd: string; ref: string } | null = null;

        // Resolve RAM-only provider key forwarding before staging anything on the worker.
        let ephemeralProviderEnv: Record<string, string> | undefined;
        let effectivePreferredModel = req.preferredModel;
        if (!local && target.machine !== null) {
          const keyPlan = this.resolveEphemeralProviderEnv(
            target.machine,
            req.model ?? null,
            req.preferredModel ?? null,
            { preferLocalFavorites: target.ephemeralFallback === true },
          );
          if (!keyPlan.ok) {
            return { dispatchId, machineKey: target.machineKey, projectCwd, status: "failed", message: keyPlan.reason };
          }
          ephemeralProviderEnv = keyPlan.env;
          if (keyPlan.preferredModel !== undefined && effectivePreferredModel === undefined && req.model === undefined) {
            effectivePreferredModel = keyPlan.preferredModel;
          }
        }

        const syncMode = req.syncBase ?? "commit";
        // Fallback zero-setup ephemeral workspace when the remote host lacks the repo.
        if (!local && target.ephemeralFallback) {
          const staged = await this.#stageEphemeralWorkspace({
            localCwd: target.localSourceCwd ?? "",
            projectName: target.localProjectName ?? path.basename(target.localSourceCwd ?? projectCwd),
            repositoryKey: target.localRepositoryKey ?? null,
            machineKey: target.machineKey,
            machineName,
            dispatchId,
            syncMode: syncMode === "none" ? "commit" : syncMode,
            explicitBaseCommit: req.baseCommit ?? null,
            requester: requestedBy,
            deadlineMs,
          });
          if (!staged.ok) {
            return { dispatchId, machineKey: target.machineKey, projectCwd, status: "failed", message: staged.reason };
          }
          projectCwd = staged.ephemeralWorkspace.workspacePath;
          ephemeralWorkspace = staged.ephemeralWorkspace;
          pinnedWipRef = staged.pinnedWipRef;
        } else if (
          !local &&
          syncMode !== "none" &&
          req.workspace === "worktree" &&
          hasLocalGitCheckout(target.localSourceCwd)
        ) {
          // Persistent path: exact-commit dispatch sync from a local git repo to a remote worktree target.
          const synced = await this.#syncBaseCommitToMember({
            localCwd: target.localSourceCwd,
            machineKey: target.machineKey,
            machineName,
            projectCwd,
            memberHeadSha,
            dispatchId,
            syncMode,
            explicitBaseCommit: req.baseCommit ?? null,
            requester: requestedBy,
            deadlineMs,
          });
          if (!synced.ok) {
            return { dispatchId, machineKey: target.machineKey, projectCwd, status: "failed", message: synced.reason };
          }
          baseRef = synced.baseRef;
        }

        const spawn: NewRpcSpawnRequest = {
          origin: "new",
          mode: "rpc-ui",
          projectCwd,
          cols: 80,
          rows: 24,
          advisor: target.project?.advisor ?? false,
          advisorModel: target.project?.advisorModel ?? null,
          planMode: req.planMode,
          ...(who.kind === "routine" ? { private: true } : {}),
          ...(inheritedOverrides === null
            ? {}
            : {
                capabilityOverrides: {
                  mcpServers: { ...inheritedOverrides.mcpServers },
                  skills: { ...inheritedOverrides.skills },
                },
              }),
          ...(ephemeralProviderEnv !== undefined ? { ephemeralProviderEnv } : {}),
          worktree:
            ephemeralWorkspace !== null
              ? null
              : req.workspace === "worktree"
                ? {
                    mint: {
                      branch: mintBranchName(worktreeBranchPrefix(projectCwd)),
                      baseRef,
                      baseBranch: null,
                    },
                  }
                : null,
          fleet: {
            dispatchId,
            batchId,
            title,
            prompt: req.prompt,
            requestedBy,
            ...(req.model === undefined ? {} : { model: req.model }),
            ...(effectivePreferredModel === undefined ? {} : { preferredModel: effectivePreferredModel }),
            ...(req.thinkingLevel === undefined ? {} : { thinkingLevel: req.thinkingLevel }),
            ...(who.kind === "routine" ? { routine: who.routine } : {}),
            ...(ephemeralWorkspace === null ? {} : { ephemeralWorkspace }),
          },
        };
        const sendSpawn = (s: NewRpcSpawnRequest): Promise<SpawnAnswer> =>
          local
            ? this.#deps.spawnLocal(s)
            : (this.#deps.request(target.machineKey, CH.spawnSession, [s]) as Promise<SpawnAnswer>);
        let unknown: string;
        try {
          let currentSpawn = spawn;
          let answer: SpawnAnswer | typeof TIMED_OUT;
          for (let attempt = 0; ; attempt += 1) {
            try {
              answer = await within(sendSpawn(currentSpawn), deadlineMs);
              break;
            } catch (err) {
              if (local) throw err;
              const msg = messageOf(err);
              if (msg.includes("unknown field ephemeralProviderEnv")) {
                throw new Error(
                  `${machineName} runs an older omp-ui without ephemeral key forwarding — update omp-ui there.`,
                  { cause: err },
                );
              }
              if (msg.includes("unknown field ephemeralWorkspace")) {
                throw new Error(
                  `${machineName} runs an older omp-ui without ephemeral workspaces — update omp-ui there.`,
                  { cause: err },
                );
              }
              // #1329: an older remote owner predating `preferredModel` rejects
              // the unknown key before minting anything. Retry without the soft
              // preference so the remote falls back to its own favorites/project chain.
              if (
                attempt < 2 &&
                currentSpawn.fleet?.preferredModel !== undefined &&
                msg.includes("unknown field preferredModel")
              ) {
                const { preferredModel: _dropped, ...compatFleet } = currentSpawn.fleet;
                currentSpawn = { ...currentSpawn, fleet: compatFleet };
                continue;
              }
              // #1431: an older remote owner predating `capabilityOverrides`
              // rejects the unknown key before minting anything. Retry without
              // the key — the child falls back to clean overrides, and
              // everything else about the dispatch is unchanged.
              if (
                attempt < 2 &&
                currentSpawn.capabilityOverrides !== undefined &&
                msg.includes("unknown field capabilityOverrides")
              ) {
                const { capabilityOverrides: _dropped, ...compatSpawn } = currentSpawn;
                currentSpawn = compatSpawn;
                continue;
              }
              if (isBareSpawnCodecError(msg)) {
                if (ephemeralWorkspace !== null) {
                  throw new Error(
                    `${machineName} runs an older omp-ui without ephemeral workspaces — update omp-ui there.`,
                    { cause: err },
                  );
                }
                if (ephemeralProviderEnv !== undefined) {
                  throw new Error(
                    `${machineName} runs an older omp-ui without ephemeral key forwarding — update omp-ui there.`,
                    { cause: err },
                  );
                }
                if (
                  attempt === 0 &&
                  (currentSpawn.fleet?.preferredModel !== undefined ||
                    currentSpawn.capabilityOverrides !== undefined)
                ) {
                  const { capabilityOverrides: _droppedCap, ...withoutCap } = currentSpawn;
                  if (withoutCap.fleet?.preferredModel !== undefined) {
                    const { preferredModel: _droppedPref, ...compatFleet } = withoutCap.fleet;
                    currentSpawn = { ...withoutCap, fleet: compatFleet };
                  } else {
                    currentSpawn = withoutCap;
                  }
                  continue;
                }
              }
              throw err;
            }
          }
          if (answer !== TIMED_OUT) {
            this.#pending.delete(dispatchId);
            return {
              dispatchId,
              machineKey: target.machineKey,
              projectCwd,
              status: "started",
              tabId: answer.tabId,
              choice: parseFleetModelChoice(answer.choice),
            };
          }
          unknown = `no answer within ${Math.round(deadlineMs / 1000)} s; the session may still start`;
        } catch (err) {
          if (pinnedWipRef !== null) {
            await git(pinnedWipRef.localCwd, ["update-ref", "-d", pinnedWipRef.ref], { timeoutMs: 5_000 }).catch(() => {});
          }
          const message = messageOf(err);
          if (local || !message.includes("remote connection lost")) {
            return { dispatchId, machineKey: target.machineKey, projectCwd, status: "failed", message };
          }
          unknown = `${message}; the session may have started`;
        }
        this.#pending.set(dispatchId, {
          dispatchId,
          batchId,
          machineKey: target.machineKey,
          nickname: target.machine?.nickname ?? null,
          projectCwd,
          title,
          since: new Date(this.#now()).toISOString(),
          message: unknown,
        });
        pendingAdded = true;
        return { dispatchId, machineKey: target.machineKey, projectCwd, status: "unknown", message: unknown };
      }),
    );
    if (who.kind === "agent") {
      try {
        this.#deps.watchAgentDispatch(
          who.sourceTabId,
          outcomes.filter((o) => o.status !== "failed").map((o) => ({ dispatchId: o.dispatchId, machineKey: o.machineKey })),
        );
      } catch (err) {
        console.warn(`[fleet] ${who.sourceTabId}: recording the dispatch for wake-up failed:`, err);
      }
    }
    if (pendingAdded) await this.#deps.broadcast();
    return { batchId, outcomes };
  }

  /**
   * Launches one interactive session on a joined remote fleet member, reusing
   * ephemeral workspace staging, base-commit sync, and RAM-only API key forwarding.
   */
  async spawnInteractive(
    raw: FleetInteractiveSpawnRequest,
    opts: { deadlineMs?: number } = {},
  ): Promise<FleetInteractiveSpawnResult> {
    const req = parseFleetInteractiveSpawnRequest(raw);
    const totalDeadlineMs = opts.deadlineMs ?? USER_FLEET_DEADLINE_MS;
    const deadlineAt = this.#now() + totalDeadlineMs;
    const remainingMs = (): number => Math.max(1_000, deadlineAt - this.#now());
    const ensureBudget = (machineName: string): void => {
      if (this.#now() >= deadlineAt) {
        throw new Error(
          `No answer from ${machineName} within ${Math.round(totalDeadlineMs / 1000)} s; the session may still start there.`,
        );
      }
    };

    const machinesResult = await within(this.#deps.hosts.machines(), remainingMs());
    if (machinesResult === TIMED_OUT) {
      throw new Error(
        `Timed out reading fleet machine status within ${Math.round(totalDeadlineMs / 1000)} s.`,
      );
    }
    const targetMachine = machinesResult.find((m) => m.key === req.machineKey);
    if (!targetMachine) {
      throw new Error(`Remote machine "${req.machineKey}" is not joined.`);
    }
    const machineName = fleetMachineName(targetMachine);
    if (targetMachine.status !== "ready" || targetMachine.report === null) {
      throw new Error(`${machineName} is not ready (${targetMachine.status}).`);
    }

    const localMachine = machinesResult.find((m) => m.key === LOCAL_MACHINE_KEY);
    const localProjects = localMachine?.report?.projects ?? [];
    const remoteProjects = targetMachine.report.projects;
    const localProject = localProjects.find((p) => p.path === req.projectCwd);
    const remoteProject =
      req.remoteProjectCwd != null
        ? remoteProjects.find((p) => p.path === req.remoteProjectCwd)
        : localProject?.repositoryKey != null
          ? remoteProjects.find((p) => p.repositoryKey === localProject.repositoryKey)
          : remoteProjects.find((p) => p.path === req.projectCwd);

    let spawn: NewPtySpawnRequest | NewRpcSpawnRequest;
    let ephemeralWorkspace: FleetEphemeralWorkspace | null = null;
    let pinnedWipRef: { localCwd: string; ref: string } | null = null;
    let forwardedKeys: boolean;

    if (remoteProject !== undefined) {
      const keyPlan = this.resolveEphemeralProviderEnv(targetMachine, null, null);
      if (!keyPlan.ok) {
        throw new Error(keyPlan.reason);
      }
      forwardedKeys = keyPlan.env !== undefined;
      const mode: SessionMode = req.mode ?? "rpc-ui";
      if (mode === "pty" && keyPlan.env !== undefined) {
        throw new Error(
          `Forwarding API keys to ${machineName} requires a native (rpc-ui) session, not a terminal (PTY) session.`,
        );
      }
      let effectiveWorktree = req.worktree ?? null;
      const syncBase = req.syncBase ?? "commit";
      if (
        effectiveWorktree !== null &&
        "mint" in effectiveWorktree &&
        effectiveWorktree.mint.baseRef === null &&
        syncBase !== "none" &&
        hasLocalGitCheckout(localProject?.path)
      ) {
        ensureBudget(machineName);
        const synced = await this.#syncBaseCommitToMember({
          localCwd: localProject.path,
          machineKey: targetMachine.key,
          machineName,
          projectCwd: remoteProject.path,
          memberHeadSha: remoteProject.headCommit,
          dispatchId: this.#uuid(),
          syncMode: syncBase === "commit-and-wip" ? "commit-and-wip" : "commit",
          explicitBaseCommit: null,
          requester: this.#deps.hosts.requester("user", null),
          deadlineMs: remainingMs(),
        });
        if (!synced.ok) {
          throw new Error(`Failed to sync local base commit to ${machineName}: ${synced.reason}`);
        }
        if (synced.baseRef !== null) {
          effectiveWorktree = {
            mint: {
              ...effectiveWorktree.mint,
              baseRef: synced.baseRef,
            },
          };
        }
      }
      const advisor = req.advisor ?? remoteProject.advisor;
      const advisorModel = req.advisorModel !== undefined ? req.advisorModel : remoteProject.advisorModel;
      if (mode === "pty") {
        spawn = {
          origin: "new",
          mode: "pty",
          projectCwd: remoteProject.path,
          advisor,
          advisorModel,
          cols: req.cols,
          rows: req.rows,
          worktree: effectiveWorktree,
          ...(req.private === true ? { private: true } : {}),
          ...(req.untrusted === true ? { untrusted: true } : {}),
        };
      } else {
        spawn = {
          origin: "new",
          mode: "rpc-ui",
          projectCwd: remoteProject.path,
          advisor,
          advisorModel,
          cols: req.cols,
          rows: req.rows,
          worktree: effectiveWorktree,
          ...(req.planMode === true ? { planMode: true } : {}),
          ...(req.private === true ? { private: true } : {}),
          ...(req.untrusted === true ? { untrusted: true } : {}),
          ...(keyPlan.env !== undefined ? { ephemeralProviderEnv: keyPlan.env } : {}),
          ...(keyPlan.preferredModel !== undefined ? { preferredModel: keyPlan.preferredModel } : {}),
        };
      }
    } else {
      const projectLabel = localProject?.name ?? (path.basename(req.projectCwd) || req.projectCwd);
      if (
        localProject === undefined ||
        localProject.isGitRepo === false ||
        !hasLocalGitCheckout(localProject.path)
      ) {
        throw new Error(
          `${machineName} does not have a checkout of ${projectLabel}, and ephemeral workspaces require a local git repository.`,
        );
      }
      if (req.mode === "pty") {
        throw new Error(`Ephemeral workspaces on ${machineName} require a native (rpc-ui) session.`);
      }
      if (req.worktree !== undefined && req.worktree !== null) {
        throw new Error(
          "Ephemeral workspaces are already isolated branches and cannot also request a git worktree.",
        );
      }
      const keyPlan = this.resolveEphemeralProviderEnv(targetMachine, null, null, {
        preferLocalFavorites: true,
      });
      if (!keyPlan.ok) {
        throw new Error(keyPlan.reason);
      }
      forwardedKeys = keyPlan.env !== undefined;
      ensureBudget(machineName);
      const syncId = this.#uuid();
      const staged = await this.#stageEphemeralWorkspace({
        localCwd: localProject.path,
        projectName: localProject.name,
        repositoryKey: localProject.repositoryKey,
        machineKey: targetMachine.key,
        machineName,
        dispatchId: syncId,
        syncMode: req.syncBase === "commit-and-wip" ? "commit-and-wip" : "commit",
        explicitBaseCommit: null,
        branch: req.ephemeralBranch ?? undefined,
        requester: this.#deps.hosts.requester("user", null),
        deadlineMs: remainingMs(),
      });
      if (!staged.ok) {
        throw new Error(staged.reason);
      }
      ephemeralWorkspace = staged.ephemeralWorkspace;
      pinnedWipRef = staged.pinnedWipRef;
      const advisor = req.advisor ?? localProject.advisor;
      const advisorModel = req.advisorModel !== undefined ? req.advisorModel : localProject.advisorModel;
      spawn = {
        origin: "new",
        mode: "rpc-ui",
        projectCwd: staged.ephemeralWorkspace.workspacePath,
        advisor,
        advisorModel,
        cols: req.cols,
        rows: req.rows,
        worktree: null,
        ephemeralWorkspace: staged.ephemeralWorkspace,
        ...(req.planMode === true ? { planMode: true } : {}),
        ...(req.private === true ? { private: true } : {}),
        ...(req.untrusted === true ? { untrusted: true } : {}),
        ...(keyPlan.env !== undefined ? { ephemeralProviderEnv: keyPlan.env } : {}),
        ...(keyPlan.preferredModel !== undefined ? { preferredModel: keyPlan.preferredModel } : {}),
      };
    }

    let answer: SpawnAnswer | typeof TIMED_OUT;
    try {
      if (this.#now() >= deadlineAt) {
        throw new Error(
          `Timed out preparing session on ${machineName} within ${Math.round(totalDeadlineMs / 1000)} s.`,
        );
      }
      try {
        answer = await within(
          this.#deps.request(req.machineKey, CH.spawnSession, [spawn]) as Promise<SpawnAnswer>,
          remainingMs(),
        );
      } catch (err) {
        const msg = messageOf(err);
        if (msg.includes("unknown field ephemeralWorkspace")) {
          throw new Error(
            `${machineName} runs an older omp-ui without interactive ephemeral workspaces — update omp-ui there.`,
            { cause: err },
          );
        }
        if (msg.includes("unknown field ephemeralProviderEnv")) {
          throw new Error(
            `${machineName} runs an older omp-ui without ephemeral key forwarding — update omp-ui there.`,
            { cause: err },
          );
        }
        if (spawn.mode === "rpc-ui" && spawn.preferredModel !== undefined && msg.includes("unknown field preferredModel")) {
          if (forwardedKeys) {
            throw new Error(
              `${machineName} runs an older omp-ui without interactive model selection for forwarded keys — update omp-ui there.`,
              { cause: err },
            );
          }
          const { preferredModel: _dropped, ...compatSpawn } = spawn;
          answer = await within(
            this.#deps.request(req.machineKey, CH.spawnSession, [compatSpawn]) as Promise<SpawnAnswer>,
            remainingMs(),
          );
        } else if (isBareSpawnCodecError(msg)) {
          if (ephemeralWorkspace !== null) {
            throw new Error(
              `${machineName} runs an older omp-ui without interactive ephemeral workspaces — update omp-ui there.`,
              { cause: err },
            );
          }
          if (forwardedKeys) {
            throw new Error(
              `${machineName} runs an older omp-ui without ephemeral key forwarding — update omp-ui there.`,
              { cause: err },
            );
          }
          if (spawn.mode === "rpc-ui" && spawn.preferredModel !== undefined) {
            const { preferredModel: _dropped, ...compatSpawn } = spawn;
            answer = await within(
              this.#deps.request(req.machineKey, CH.spawnSession, [compatSpawn]) as Promise<SpawnAnswer>,
              remainingMs(),
            );
          } else {
            throw err;
          }
        } else {
          throw err;
        }
      }
    } catch (err) {
      const msg = messageOf(err);
      if (msg.includes("remote connection lost")) {
        throw err;
      }
      if (pinnedWipRef !== null) {
        await git(pinnedWipRef.localCwd, ["update-ref", "-d", pinnedWipRef.ref], { timeoutMs: 5_000 }).catch(() => {});
      }
      throw err;
    }

    if (answer === TIMED_OUT) {
      throw new Error(
        `No answer from ${machineName} within ${Math.round(totalDeadlineMs / 1000)} s; the session may still start there.`,
      );
    }

    return {
      tabId: answer.tabId,
      mode: spawn.mode,
      projectCwd: spawn.projectCwd,
      ephemeralWorkspace,
      forwardedKeys,
    };
  }

  /** True when the orchestrator has at least one forwardable model-group API key. */
  hasForwardableModelKey(): boolean {
    const read = this.#deps.providerKeyValue;
    if (!read) return false;
    for (const spec of PROVIDER_KEY_SPECS) {
      if (spec.group !== "models") continue;
      const names = [spec.env, ...(spec.alsoRead ?? [])].filter(isForwardableProviderEnv);
      for (const name of names) {
        try {
          const val = read(name);
          if (val !== null && val.trim() !== "") return true;
        } catch {
          // Skip invalid/unreadable env name.
        }
      }
    }
    return false;
  }

  /**
   * Computes the RAM-only `ephemeralProviderEnv` overlay for a remote spawn.
   * Forwards nothing when the worker already configures the target model's provider;
   * forwards only missing API keys when available locally; returns an actionable
   * error if an OAuth-only or absent provider is required.
   */
  resolveEphemeralProviderEnv(
    machine: FleetMachine,
    requestedModel: string | null,
    preferredModel: string | null,
    opts: { preferLocalFavorites?: boolean } = {},
  ): { ok: true; env?: Record<string, string>; preferredModel?: string } | { ok: false; reason: string } {
    const read = this.#deps.providerKeyValue;
    const isSearchProvider = (id: string): boolean =>
      PROVIDER_KEY_SPECS.some((s) => s.group === "search" && s.id === id);
    const workerProviders = new Set(
      (machine.report?.configuredProviders ?? [])
        .map((p) => p.toLowerCase())
        .filter((p) => !isSearchProvider(p)),
    );
    const workerHasAnyProvider =
      workerProviders.size > 0 || (machine.report?.projects.some((p) => p.providerReady) ?? false);
    const collect = (envNames: readonly string[]): Record<string, string> => {
      const out: Record<string, string> = {};
      if (!read) return out;
      for (const name of envNames) {
        if (!isForwardableProviderEnv(name)) continue;
        try {
          const val = read(name);
          if (val !== null && val.trim() !== "" && !/\s/.test(val) && !val.includes("\0")) {
            out[name] = val;
          }
        } catch {
          // Ignore unreadable key.
        }
      }
      return out;
    };
    const favorites = this.#deps.localModelFavorites?.() ?? [];
    if (requestedModel === null && preferredModel === null && workerHasAnyProvider) {
      if (opts.preferLocalFavorites !== true) {
        return { ok: true };
      }
      for (const fav of favorites) {
        const favProvider = modelProviderPrefix(fav);
        if (favProvider === null) continue;
        if (workerProviders.has(favProvider)) {
          return { ok: true, preferredModel: fav };
        }
        if (!read) continue;
        const forwarded = collect(providerEnvNamesForModel(fav));
        const spec = PROVIDER_KEY_SPECS.find((s) => s.id === favProvider && s.group === "models");
        const hasFavKey =
          spec !== undefined &&
          [spec.env, ...(spec.alsoRead ?? [])].some((n) => isForwardableProviderEnv(n) && forwarded[n] !== undefined);
        if (hasFavKey) {
          return { ok: true, env: forwarded, preferredModel: fav };
        }
      }
      return { ok: true };
    }
    const machineName = fleetMachineName(machine);
    const selector = requestedModel ?? preferredModel ?? favorites[0] ?? null;
    const targetProvider = modelProviderPrefix(selector);

    if (targetProvider !== null && workerProviders.has(targetProvider)) {
      return { ok: true };
    }

    if (requestedModel === null && workerHasAnyProvider && (targetProvider === null || !read)) {
      return { ok: true };
    }
    if (selector === null && !workerHasAnyProvider) {
      const all = collect(PROVIDER_ENV_NAMES);
      const hasModelKey = PROVIDER_KEY_SPECS.some(
        (s) =>
          s.group === "models" &&
          [s.env, ...(s.alsoRead ?? [])].some((n) => isForwardableProviderEnv(n) && all[n] !== undefined),
      );
      if (!hasModelKey) {
        return {
          ok: false,
          reason: `${machineName} has no model provider configured and this computer has no API keys to forward.`,
        };
      }
      return {
        ok: true,
        env: all,
        ...(favorites[0] !== undefined ? { preferredModel: favorites[0] } : {}),
      };
    }

    if (targetProvider !== null) {
      const needed = providerEnvNamesForModel(selector);
      const forwarded = collect(needed);
      const spec = PROVIDER_KEY_SPECS.find((s) => s.id === targetProvider && s.group === "models");
      const hasTargetKey =
        spec !== undefined &&
        [spec.env, ...(spec.alsoRead ?? [])].some((n) => isForwardableProviderEnv(n) && forwarded[n] !== undefined);
      if (hasTargetKey) {
        return {
          ok: true,
          env: forwarded,
          ...(requestedModel === null && preferredModel === null && selector !== null ? { preferredModel: selector } : {}),
        };
      }
      if (requestedModel !== null) {
        return {
          ok: false,
          reason: `${machineName} has no credential for provider ${targetProvider}; sign in on ${machineName} or choose a model backed by an API key.`,
        };
      }
      if (workerHasAnyProvider) {
        return { ok: true };
      }
      const all = collect(PROVIDER_ENV_NAMES);
      const hasAnyModelKey = PROVIDER_KEY_SPECS.some(
        (s) =>
          s.group === "models" &&
          [s.env, ...(s.alsoRead ?? [])].some((n) => isForwardableProviderEnv(n) && all[n] !== undefined),
      );
      if (hasAnyModelKey) {
        const fallbackFav = favorites.find((fav) => {
          const p = modelProviderPrefix(fav);
          const s = p ? PROVIDER_KEY_SPECS.find((x) => x.id === p && x.group === "models") : undefined;
          return (
            s !== undefined &&
            [s.env, ...(s.alsoRead ?? [])].some((n) => isForwardableProviderEnv(n) && all[n] !== undefined)
          );
        });
        return {
          ok: true,
          env: all,
          ...(fallbackFav !== undefined ? { preferredModel: fallbackFav } : {}),
        };
      }
      return {
        ok: false,
        reason: `${machineName} has no credential for provider ${targetProvider}; sign in on ${machineName} or choose a model backed by an API key.`,
      };
    }

    return { ok: true };
  }

  #machineProviderEligible(machine: FleetMachine, project: FleetHostProject | null): boolean {
    if (machine.key === LOCAL_MACHINE_KEY) return project?.providerReady === true;
    if (project?.providerReady === true) return true;
    const hasModelProvider = (machine.report?.configuredProviders ?? []).some(
      (p) => !PROVIDER_KEY_SPECS.some((s) => s.group === "search" && s.id === p.toLowerCase()),
    );
    if (hasModelProvider) return true;
    return this.hasForwardableModelKey();
  }
  #resolveTargets(req: FleetDispatchRequest, machines: FleetMachine[]): ResolvedTarget[] {
    const byKey = new Map(machines.map((m) => [m.key, m]));
    const localMachine = byKey.get(LOCAL_MACHINE_KEY);
    const localProjects = localMachine?.report?.projects ?? [];
    const findLocalByRepoKey = (repositoryKey: string | null): FleetHostProject | undefined =>
      repositoryKey === null ? undefined : localProjects.find((p) => p.repositoryKey === repositoryKey);
    const wantsChoice = req.model !== undefined || req.thinkingLevel !== undefined;
    const requires = req.requires ?? [];
    const SKEW = (name: string) => `${name} runs an omp-ui without dispatch model selection; update omp-ui there`;

    if (req.targets.kind === "explicit") {
      return req.targets.picks.map((pick): ResolvedTarget => {
        const machine = byKey.get(pick.machineKey) ?? null;
        const target: ResolvedTarget = { machine, ...pick, project: null, failure: null };
        if (machine === null) return { ...target, failure: `no fleet machine ${pick.machineKey}` };
        const name = fleetMachineName(machine);
        if (machine.status !== "ready" || machine.report === null) {
          return { ...target, failure: `${name} is not ready (${machine.status}${machine.error ? `: ${machine.error}` : ""})` };
        }
        if (requires.length > 0) {
          const missing = unmetFleetRequirements(machine.report.capabilities, requires);
          if (missing.length > 0) {
            return { ...target, failure: `${name} is missing required capabilities: ${missing.join(", ")}` };
          }
        }
        const localSource =
          localProjects.find((p) => p.path === pick.projectCwd) ??
          localProjects.find((p) => p.repositoryKey !== null && p.repositoryKey === pick.projectCwd);
        const project =
          machine.report.projects.find((p) => p.path === pick.projectCwd) ??
          (localSource?.repositoryKey != null
            ? machine.report.projects.find((p) => p.repositoryKey === localSource.repositoryKey)
            : undefined);
        if (project === undefined) {
          if (machine.key !== LOCAL_MACHINE_KEY && localSource !== undefined) {
            if (localSource.isGitRepo === false || !hasLocalGitCheckout(localSource.path)) {
              return {
                ...target,
                failure: `${name} does not have a checkout of ${localSource.name}, and ephemeral workspaces require a git repository.`,
              };
            }
            if (!this.#machineProviderEligible(machine, null)) {
              return { ...target, failure: `no model provider on ${name}` };
            }
            if (wantsChoice && machine.report.modelFavorites === null) return { ...target, failure: SKEW(name) };
            return {
              ...target,
              ephemeralFallback: true,
              localSourceCwd: localSource.path,
              localRepositoryKey: localSource.repositoryKey,
              localProjectName: localSource.name,
            };
          }
          return { ...target, failure: `${name} has no project ${pick.projectCwd}` };
        }
        if (!this.#machineProviderEligible(machine, project)) return { ...target, failure: `no model provider on ${name}` };
        if (wantsChoice && machine.report.modelFavorites === null) return { ...target, failure: SKEW(name) };
        const localMatch =
          machine.key === LOCAL_MACHINE_KEY
            ? project
            : (findLocalByRepoKey(project.repositoryKey) ??
                localProjects.find((p) => p.path === pick.projectCwd));
        return { ...target, projectCwd: project.path, project, localSourceCwd: localMatch?.path ?? null };
      });
    }
    const { reference, count } = req.targets;
    const refMachine = byKey.get(reference.machineKey);
    const refProject = refMachine?.report?.projects.find((p) => p.path === reference.projectCwd);
    if (refMachine === undefined || refMachine.status !== "ready" || refProject === undefined) {
      throw new Error(`${reference.projectCwd} is not a ready project on that fleet machine`);
    }
    const key = refProject.repositoryKey;
    const localSource =
      refMachine.key === LOCAL_MACHINE_KEY ? refProject : (findLocalByRepoKey(key) ?? null);
    const localSourceCwd = localSource?.path ?? null;
    const canEphemeralFallback = localSource !== null && localSource.isGitRepo !== false && hasLocalGitCheckout(localSourceCwd);
    const holders: Array<{ machine: FleetMachine; project: FleetHostProject | null; ephemeralFallback: boolean }> = [];
    for (const machine of machines) {
      if (machine.status !== "ready" || machine.report === null) continue;
      const project =
        machine === refMachine
          ? refProject
          : key === null
            ? undefined
            : machine.report.projects.find((p) => p.repositoryKey === key);
      if (project !== undefined) {
        holders.push({ machine, project, ephemeralFallback: false });
      } else if (machine.key !== LOCAL_MACHINE_KEY && canEphemeralFallback) {
        holders.push({ machine, project: null, ephemeralFallback: true });
      }
    }
    const baseHolders = holders.filter(
      (h) =>
        this.#machineProviderEligible(h.machine, h.project) &&
        (!wantsChoice || h.machine.report!.modelFavorites !== null),
    );
    const excludedForRequires: Array<{ name: string; missing: string[] }> = [];
    const eligibleHolders = baseHolders.filter((h) => {
      if (requires.length === 0) return true;
      const missing = unmetFleetRequirements(h.machine.report?.capabilities, requires);
      if (missing.length > 0) {
        excludedForRequires.push({ name: fleetMachineName(h.machine), missing });
        return false;
      }
      return true;
    });
    const candidates: PlacementCandidate[] = eligibleHolders.map((h) => ({
      machineKey: h.machine.key,
      projectCwd: h.project?.path ?? localSourceCwd ?? reference.projectCwd,
      weight: PLACEMENT_WEIGHT[h.machine.preference],
      report: h.machine.report,
      receivedAt: h.machine.receivedAt,
    }));
    const now = this.#now();
    const picked = choosePlacement(candidates, now, count);
    if (picked.length === 0) {
      const available = eligibleMachineCount(candidates, now);
      if (requires.length > 0 && excludedForRequires.length > 0) {
        const details = excludedForRequires.map((e) => `${e.name} (missing: ${e.missing.join(", ")})`).join(", ");
        const reqList = requires.join(", ");
        if (available === 0) {
          throw new Error(`No fleet machines satisfy requires [${reqList}]: ${details}`);
        }
        throw new Error(`Only ${available} fleet machines satisfy requires [${reqList}]: ${details}`);
      }
      throw new Error(
        `Only ${available} fleet machines can take this work now (needs: same repository or local git checkout, a ready model provider${wantsChoice ? ", an omp-ui that supports model selection" : ""}${requires.length > 0 ? `, requires [${requires.join(", ")}]` : ""}, CPU under 95%, more than 5% memory free). Choose machines manually.`,
      );
    }
    return picked.map((c) => {
      const holder = holders.find((h) => h.machine.key === c.machineKey)!;
      return {
        machine: holder.machine,
        machineKey: c.machineKey,
        projectCwd: c.projectCwd,
        project: holder.project,
        failure: null,
        ephemeralFallback: holder.ephemeralFallback,
        localSourceCwd,
        localRepositoryKey: localSource?.repositoryKey ?? null,
        localProjectName: localSource?.name ?? null,
      };
    });
  }

  /**
   * Stages a zero-setup disposable ephemeral workspace on `machineKey` from a
   * single-tree deterministic root snapshot commit (zero git history transferred).
   */
  async #stageEphemeralWorkspace(params: {
    localCwd: string;
    projectName: string;
    repositoryKey: string | null;
    machineKey: string;
    machineName: string;
    dispatchId: string;
    syncMode: "commit" | "commit-and-wip";
    explicitBaseCommit: string | null;
    branch?: string;
    requester: FleetRequester;
    deadlineMs: number;
  }): Promise<
    | { ok: true; ephemeralWorkspace: FleetEphemeralWorkspace; pinnedWipRef: { localCwd: string; ref: string } | null }
    | { ok: false; reason: string }
  > {
    const {
      localCwd,
      projectName,
      repositoryKey,
      machineKey,
      machineName,
      dispatchId,
      syncMode,
      explicitBaseCommit,
      requester,
      deadlineMs,
    } = params;
    if (!hasLocalGitCheckout(localCwd)) {
      return {
        ok: false,
        reason: `${machineName} does not have a checkout of ${projectName}, and ephemeral workspaces require a git repository.`,
      };
    }
    let originBaseSha: string;
    let headSha: string;
    try {
      headSha = (await git(localCwd, ["rev-parse", "HEAD"], { timeoutMs: 10_000 })).trim().toLowerCase();
      if (explicitBaseCommit !== null) {
        originBaseSha = explicitBaseCommit.toLowerCase();
      } else if (syncMode === "commit-and-wip") {
        originBaseSha = await snapshotLocalWipCommit(localCwd);
      } else {
        originBaseSha = headSha;
      }
    } catch (err) {
      return { ok: false, reason: `failed to resolve local base commit for ephemeral workspace: ${messageOf(err)}` };
    }
    let pinnedWipRef: { localCwd: string; ref: string } | null = null;
    if (originBaseSha !== headSha) {
      const ref = `${EPHEMERAL_BASE_REF_PREFIX}${dispatchId}`;
      try {
        await git(localCwd, ["update-ref", ref, originBaseSha], { timeoutMs: 5_000 });
        pinnedWipRef = { localCwd, ref };
      } catch {
        // Non-fatal; commit still exists in local object DB.
      }
    }
    let ephemeralBaseSha: string;
    try {
      ephemeralBaseSha = await createDeterministicEphemeralBaseCommit(localCwd, originBaseSha);
    } catch (err) {
      if (pinnedWipRef !== null) {
        await git(pinnedWipRef.localCwd, ["update-ref", "-d", pinnedWipRef.ref], { timeoutMs: 5_000 }).catch(() => {});
      }
      return { ok: false, reason: `failed to create ephemeral snapshot commit: ${messageOf(err)}` };
    }
    let bundle: { bundlePath: string; totalBytes: number; cleanup: () => void };
    try {
      bundle = await createLocalGitBundle(localCwd, ephemeralBaseSha, null);
    } catch (err) {
      if (pinnedWipRef !== null) {
        await git(pinnedWipRef.localCwd, ["update-ref", "-d", pinnedWipRef.ref], { timeoutMs: 5_000 }).catch(() => {});
      }
      return { ok: false, reason: messageOf(err) };
    }
    const branch = params.branch ?? mintBranchName(worktreeBranchPrefix(localCwd));
    try {
      const pushed = await pushBundleToMember(
        this.#deps.request,
        machineKey,
        machineName,
        {
          requester,
          projectCwd: "",
          syncId: dispatchId,
          totalBytes: bundle.totalBytes,
          ephemeral: {
            projectName,
            branch,
            originRepositoryKey: repositoryKey,
            originProjectCwd: localCwd,
            originInstanceId: requester.instanceId,
            originBaseSha,
          },
        },
        bundle.bundlePath,
        deadlineMs,
      );
      if (pushed.status !== "accepted") {
        if (pinnedWipRef !== null) {
          await git(pinnedWipRef.localCwd, ["update-ref", "-d", pinnedWipRef.ref], { timeoutMs: 5_000 }).catch(() => {});
        }
        const reason =
          pushed.reason.includes("unknown field") || pushed.reason.includes("unknown channel")
            ? `${machineName} runs an older omp-ui without ephemeral workspaces — update omp-ui there.`
            : pushed.reason;
        return { ok: false, reason };
      }
      return {
        ok: true,
        ephemeralWorkspace: {
          workspacePath: pushed.projectCwd,
          projectName,
          originRepositoryKey: repositoryKey,
          originProjectCwd: localCwd,
          originInstanceId: requester.instanceId,
          originBaseSha,
          ephemeralBaseSha: pushed.sha,
          branch,
          syncId: dispatchId,
        },
        pinnedWipRef,
      };
    } finally {
      bundle.cleanup();
    }
  }

  /** Public helper for /swarm remote worker ephemeral workspace staging. */
  async stageEphemeralWorkspaceForRemote(params: {
    localCwd: string;
    projectName: string;
    repositoryKey: string | null;
    machineKey: string;
    machineName: string;
    branch: string;
    syncId?: string;
    deadlineMs?: number;
  }): Promise<
    | { ok: true; ephemeralWorkspace: FleetEphemeralWorkspace }
    | { ok: false; reason: string }
  > {
    const res = await this.#stageEphemeralWorkspace({
      localCwd: params.localCwd,
      projectName: params.projectName,
      repositoryKey: params.repositoryKey,
      machineKey: params.machineKey,
      machineName: params.machineName,
      dispatchId: params.syncId ?? this.#uuid(),
      syncMode: "commit",
      explicitBaseCommit: null,
      branch: params.branch,
      requester: this.#deps.hosts.requester("user", null),
      deadlineMs: params.deadlineMs ?? USER_FLEET_DEADLINE_MS,
    });
    return res.ok ? { ok: true, ephemeralWorkspace: res.ephemeralWorkspace } : res;
  }
  /** Ensures the remote member has the local target commit (or WIP snapshot) and returns `baseRef`. */
  async #syncBaseCommitToMember(params: {
    localCwd: string;
    machineKey: string;
    machineName: string;
    projectCwd: string;
    memberHeadSha: string | null;
    dispatchId: string;
    syncMode: "commit" | "commit-and-wip";
    explicitBaseCommit: string | null;
    requester: FleetRequester;
    deadlineMs: number;
  }): Promise<{ ok: true; baseRef: string | null } | { ok: false; reason: string }> {
    const {
      localCwd,
      machineKey,
      machineName,
      projectCwd,
      memberHeadSha,
      dispatchId,
      syncMode,
      explicitBaseCommit,
      requester,
      deadlineMs,
    } = params;
    let targetSha: string;
    try {
      if (explicitBaseCommit !== null) {
        targetSha = explicitBaseCommit;
      } else if (syncMode === "commit-and-wip") {
        targetSha = await snapshotLocalWipCommit(localCwd);
      } else {
        targetSha = (await git(localCwd, ["rev-parse", "HEAD"], { timeoutMs: 10_000 })).trim();
      }
    } catch (err) {
      return { ok: false, reason: `failed to resolve local base commit: ${messageOf(err)}` };
    }
    if (!targetSha) return { ok: true, baseRef: null };

    const hasReq: FleetGitHasCommitRequest = { requester, projectCwd, sha: targetSha };
    const hasOutcome = await callFleetMember<FleetGitHasCommitOutcome>(
      this.#deps.request,
      machineKey,
      CH.fleetGitHasCommit,
      [hasReq],
      machineName,
      deadlineMs,
    );
    if (hasOutcome.status === "refused") {
      // Older peers without Phase 6 git-sync channels answer "unknown channel": degrade gracefully.
      if (hasOutcome.reason.includes("unknown channel")) {
        return { ok: true, baseRef: null };
      }
      return { ok: false, reason: hasOutcome.reason };
    }
    if (hasOutcome.has) {
      return { ok: true, baseRef: targetSha };
    }

    let bundle: { bundlePath: string; totalBytes: number; cleanup: () => void };
    try {
      bundle = await createLocalGitBundle(localCwd, targetSha, memberHeadSha);
    } catch (err) {
      return { ok: false, reason: messageOf(err) };
    }
    try {
      const pushed = await pushBundleToMember(
        this.#deps.request,
        machineKey,
        machineName,
        {
          requester,
          projectCwd,
          syncId: dispatchId,
          totalBytes: bundle.totalBytes,
        },
        bundle.bundlePath,
        deadlineMs,
      );
      if (pushed.status !== "accepted") {
        if (pushed.reason.includes("unknown channel")) {
          return { ok: true, baseRef: null };
        }
        return { ok: false, reason: pushed.reason };
      }
      return { ok: true, baseRef: pushed.ref };
    } finally {
      bundle.cleanup();
    }
  }

  /**
   * Ensures `machineKey`'s checkout at `projectCwd` contains the local checkout's
   * HEAD commit via Phase 6 git-bundle sync, returning `baseRef` for worktree minting.
   */
  async syncBaseCommitToRemote(params: {
    localCwd: string;
    machineKey: string;
    machineName: string;
    projectCwd: string;
    memberHeadSha: string | null;
    syncId?: string;
    deadlineMs?: number;
  }): Promise<{ ok: true; baseRef: string | null } | { ok: false; reason: string }> {
    if (!hasLocalGitCheckout(params.localCwd)) {
      return { ok: true, baseRef: null };
    }
    return this.#syncBaseCommitToMember({
      localCwd: params.localCwd,
      machineKey: params.machineKey,
      machineName: params.machineName,
      projectCwd: params.projectCwd,
      memberHeadSha: params.memberHeadSha,
      dispatchId: params.syncId ?? this.#uuid(),
      syncMode: "commit",
      explicitBaseCommit: null,
      requester: this.#deps.hosts.requester("user", null),
      deadlineMs: params.deadlineMs ?? USER_FLEET_DEADLINE_MS,
    });
  }

  /** Unknown outcomes still unresolved; an entry drops once a session carries its dispatchId. */
  pending(): FleetPendingDispatch[] {
    if (this.#pending.size === 0) return [];
    const known = this.#deps.knownDispatchIds();
    for (const id of this.#pending.keys()) if (known.has(id)) this.#pending.delete(id);
    return [...this.#pending.values()];
  }

  dismissPending(dispatchId: string): void {
    this.#pending.delete(dispatchId);
  }

  /** The `omp-ui_session_status` answer: one line per matching session, then unresolved outcomes. */
  async statusText(sel: { batchId: string } | { dispatchId: string }, waitMs = 0): Promise<string> {
    const matches = (f: { batchId: string | null; dispatchId: string }): boolean =>
      "batchId" in sel ? f.batchId === sel.batchId : f.dispatchId === sel.dispatchId;
    if (waitMs > 0) {
      // Busy: working, or idle/dormant before its first run finished (a fresh child is idle with no transcript yet).
      // The wait ends only when some session leaves busy — settles or starts awaiting an answer.
      const signature = async (): Promise<{ key: string; busy: boolean }> => {
        const states = (await this.#deps.fleetSessions())
          .filter((s) => s.summary.fleet != null && matches(s.summary.fleet))
          .map((s) => {
            const state = fleetSessionState(s.summary);
            const busy = fleetChildBusy(s.summary);
            return { id: s.summary.fleet!.dispatchId, state: busy ? "busy" : state };
          });
        const pending = this.pending().filter(matches);
        return {
          key: [...states.map((s) => `${s.id}=${s.state}`), ...pending.map((p) => `${p.dispatchId}=busy`)].sort().join("|"),
          busy: states.some((s) => s.state === "busy") || pending.length > 0,
        };
      };
      const first = await signature();
      const deadline = this.#now() + Math.min(waitMs, FLEET_STATUS_WAIT_MAX_MS);
      while (first.busy) {
        const left = deadline - this.#now();
        if (left <= 0) break;
        await this.#deps.nextBroadcast(left);
        if ((await signature()).key !== first.key) break;
      }
    }
    const sessions = (await this.#deps.fleetSessions()).filter((s) => {
      // An older remote's summary carries no fleet field at all.
      const fleet = s.summary.fleet as SessionSummary["fleet"] | undefined;
      return fleet != null && matches(fleet);
    });
    const pending = this.pending().filter(matches);
    if (sessions.length === 0 && pending.length === 0) {
      return "batchId" in sel
        ? `No fleet dispatch matches batch ${sel.batchId}.`
        : `No fleet dispatch matches dispatch ${sel.dispatchId}.`;
    }
    const lines = await Promise.all(
      sessions.map(async ({ machineKey, nickname, summary }) => {
        const state = fleetSessionState(summary);
        const head = `- ${fleetMachineName({ nickname })} · ${summary.title} · ${state} (dispatch ${summary.fleet!.dispatchId}, tab ${summary.tabId}${fleetChoiceText({ model: summary.model ?? null, thinkingLevel: summary.thinkingLevel ?? null })})`;
        if (state === "working") return head;
        const read =
          machineKey === LOCAL_MACHINE_KEY
            ? this.#deps.localSummary(summary.tabId)
            : this.#deps.request(machineKey, CH.fleetSessionSummary, [summary.tabId]);
        const text = await within(read, SUMMARY_TIMEOUT_MS).catch(() => TIMED_OUT);
        return `${head}\n\n${typeof text === "string" ? text.trim() : "summary unavailable"}\n`;
      }),
    );
    for (const p of pending) {
      lines.push(
        `- ${fleetMachineName(p)} · ${p.title} · outcome unknown (dispatch ${p.dispatchId}, since ${p.since}): ${p.message}`,
      );
    }
    return lines.join("\n");
  }

  /** The scheduler-side pre-check every session verb shares: the child exists and this requester started it. The owner re-checks. */
  async #ownedChild(
    dispatchId: string,
    kind: "agent" | "mcp",
    sourceId: string,
    verb: "send to" | "finish" | "stop" | "settle",
  ): Promise<
    { ok: true; row: { machineKey: string; nickname: string | null }; requester: FleetRequester } | { ok: false; reason: string }
  > {
    const s = (await this.#deps.fleetSessions()).find((x) => x.summary.fleet?.dispatchId === dispatchId);
    if (s === undefined) {
      return {
        ok: false,
        reason: this.pending().some((p) => p.dispatchId === dispatchId)
          ? "that dispatch's outcome is still unknown"
          : `no dispatched session has dispatch ${dispatchId}`,
      };
    }
    const requester = this.#deps.hosts.requester(kind, sourceId);
    const by = s.summary.fleet!.requestedBy;
    if (by.kind !== kind || by.instanceId !== requester.instanceId || by.sourceTabId !== requester.sourceTabId) {
      return {
        ok: false,
        reason:
          kind === "mcp"
            ? `only the MCP client that started this session can ${verb} it`
            : `only the session that dispatched this work can ${verb} it`,
      };
    }
    return { ok: true, row: s, requester };
  }

  /** This computer's verbs go straight to its FleetServer; a member's ride the proxied channel inside the member-call deadline. */
  #toOwner<O>(
    row: { machineKey: string; nickname: string | null },
    channel: string,
    req: unknown,
    local: () => Promise<O>,
  ): Promise<O | { status: "refused"; reason: string }> {
    if (row.machineKey === LOCAL_MACHINE_KEY) return local();
    return callFleetMember<O>(
      this.#deps.request,
      row.machineKey,
      channel,
      [req],
      fleetMachineName({ nickname: row.nickname ?? row.machineKey }),
    );
  }

  /**
   * `omp-ui_session_send` (issue #959): a message to a child this session
   * dispatched — or, with kind "mcp", one an MCP client started (ADR-0080);
   * then `tabId` is the client id. Pre-checked here; the owner re-checks the requester.
   */
  async send(tabId: string, args: FleetToolSendArgs, kind: "agent" | "mcp" = "agent"): Promise<FleetSendOutcome> {
    const owned = await this.#ownedChild(args.dispatchId, kind, tabId, "send to");
    if (!owned.ok) return { status: "refused", reason: owned.reason };
    const req: FleetSendRequest = { requester: owned.requester, dispatchId: args.dispatchId, message: args.message, mode: args.mode };
    return this.#toOwner(owned.row, CH.fleetSend, req, () => this.#deps.sendLocal(req));
  }

  /**
   * `omp-ui_session_finish` (issue #978): clean up an already-landed worktree
   * session this session dispatched — or, with kind "mcp", one an MCP client
   * started (#1166). Pre-checked here; the owner re-checks the requester and
   * every git fact.
   */
  async finish(tabId: string, args: FleetToolFinishArgs, kind: "agent" | "mcp" = "agent"): Promise<FleetFinishOutcome> {
    const owned = await this.#ownedChild(args.dispatchId, kind, tabId, "finish");
    if (!owned.ok) return { status: "refused", reason: owned.reason };
    // #1013: spread-guard so an unset landedOn emits no own key on the wire.
    const req: FleetFinishRequest = {
      requester: owned.requester,
      dispatchId: args.dispatchId,
      ...(args.landedOn === undefined ? {} : { landedOn: args.landedOn }),
    };
    return this.#toOwner(owned.row, CH.fleetFinish, req, () => this.#deps.finishLocal(req));
  }

  /** MCP stop_session (#1164) or `omp-ui_session_stop` (#1400): abort the running turn. */
  async stop(tabId: string, dispatchId: string, kind: "agent" | "mcp" = "agent"): Promise<FleetStopOutcome> {
    const owned = await this.#ownedChild(dispatchId, kind, tabId, "stop");
    if (!owned.ok) return { status: "refused", reason: owned.reason };
    const req: FleetSessionRequest = { requester: owned.requester, dispatchId };
    return this.#toOwner(owned.row, CH.fleetStop, req, () => this.#deps.stopLocal(req));
  }

  /** MCP settle_session (#1165) or `omp-ui_session_settle` (#1400): reap the child. */
  async settle(tabId: string, dispatchId: string, kind: "agent" | "mcp" = "agent"): Promise<FleetSettleOutcome> {
    const owned = await this.#ownedChild(dispatchId, kind, tabId, "settle");
    if (!owned.ok) return { status: "refused", reason: owned.reason };
    const req: FleetSessionRequest = { requester: owned.requester, dispatchId };
    return this.#toOwner(owned.row, CH.fleetSettle, req, () => this.#deps.settleLocal(req));
  }

  /** Pulls a remote fleet session's branch into the matching local checkout by tabId. */
  async pullBranch(
    tabId: string,
    localBranchName?: string | null,
    opts?: FleetPullBranchOptions,
  ): Promise<FleetPullBranchResult> {
    const rows = await this.#deps.fleetSessions();
    const row = rows.find((r) => r.summary.tabId === tabId);
    if (row === undefined) {
      return { ok: false, reason: `no fleet session found for tab ${tabId}` };
    }
    return this.#pullFromSessionRow(row, localBranchName ?? null, opts);
  }

  /** Pulls a remote fleet session's branch into the matching local checkout by dispatchId. */
  async pullBranchByDispatchId(
    dispatchId: string,
    localBranchName?: string | null,
    opts?: FleetPullBranchOptions,
  ): Promise<FleetPullBranchResult> {
    const rows = await this.#deps.fleetSessions();
    const row = rows.find((r) => r.summary.fleet?.dispatchId === dispatchId);
    if (row === undefined) {
      return {
        ok: false,
        reason: this.pending().some((p) => p.dispatchId === dispatchId)
          ? "that dispatch's outcome is still unknown"
          : `no dispatched session has dispatch ${dispatchId}`,
      };
    }
    return this.#pullFromSessionRow(row, localBranchName ?? null, opts);
  }

  async #pullFromSessionRow(
    row: { machineKey: string; nickname: string | null; summary: SessionSummary },
    localBranchName: string | null,
    opts?: FleetPullBranchOptions,
  ): Promise<FleetPullBranchResult> {
    if (row.machineKey === LOCAL_MACHINE_KEY) {
      return { ok: false, reason: "that session already runs on this computer" };
    }
    const machines = await this.#deps.hosts.machines();
    const localMachine = machines.find((m) => m.key === LOCAL_MACHINE_KEY) ??
      (this.#deps.hosts.localMachine ? await this.#deps.hosts.localMachine() : undefined);
    const remoteMachine = machines.find((m) => m.key === row.machineKey);
    const ew = row.summary.ephemeralWorkspace ?? null;
    const remoteProject =
      ew === null ? remoteMachine?.report?.projects.find((p) => p.path === row.summary.projectCwd) : undefined;
    const localProjects = localMachine?.report?.projects ?? [];
    const localProject =
      ew !== null
        ? (localProjects.find((p) => p.path === ew.originProjectCwd) ??
            (ew.originRepositoryKey !== null
              ? localProjects.find((p) => p.repositoryKey === ew.originRepositoryKey)
              : undefined))
        : ((remoteProject?.repositoryKey != null
            ? localProjects.find((p) => p.repositoryKey === remoteProject.repositoryKey)
            : undefined) ??
            localProjects.find((p) => p.path === row.summary.projectCwd));
    if (localProject === undefined) {
      return {
        ok: false,
        reason:
          ew !== null
            ? `no matching local checkout found for ephemeral workspace (${ew.originRepositoryKey ?? ew.originProjectCwd})`
            : remoteProject?.repositoryKey
              ? `no local checkout matches repository ${remoteProject.repositoryKey}`
              : `no matching local checkout found for ${row.summary.projectCwd}`,
      };
    }
    const localCheckout = localProject.path;
    const remoteWorktreePath = ew !== null ? ew.workspacePath : (row.summary.worktree?.path ?? row.summary.projectCwd);
    const remoteBranch = ew !== null ? ew.branch : (row.summary.worktree?.branch ?? "HEAD");
    const baseRef = ew !== null ? ew.ephemeralBaseSha : (row.summary.worktree?.base ?? null);
    const nickname = row.nickname ?? remoteMachine?.nickname ?? row.machineKey;
    const machineName = fleetMachineName({ nickname });
    const requester = this.#deps.hosts.requester("user", null);

    const requestedBranch = localBranchName !== null && localBranchName.trim() !== ""
      ? sanitizeLocalPullBranchName(localBranchName)
      : defaultPullBranchName(nickname, remoteBranch);
    if (requestedBranch === null) {
      return { ok: false, reason: `invalid local branch name "${localBranchName}"` };
    }

    const startReq: FleetGitBundlePullStartRequest = {
      requester,
      worktreePath: remoteWorktreePath,
      baseRef,
      branch: remoteBranch,
      ...(opts?.includeDirty === true ? { includeDirty: true } : {}),
    };
    const started = await callFleetMember<FleetGitBundlePullStartOutcome>(
      this.#deps.request,
      row.machineKey,
      CH.fleetGitBundlePullStart,
      [startReq],
      machineName,
    );
    if (started.status !== "accepted") {
      return { ok: false, reason: started.reason };
    }
    if (ew !== null && started.headSha.toLowerCase() === ew.ephemeralBaseSha.toLowerCase()) {
      const abortReq: FleetGitBundlePullAbortRequest = { requester, transferId: started.transferId };
      await this.#deps.request(row.machineKey, CH.fleetGitBundlePullAbort, [abortReq]).catch(() => {});
      return { ok: false, reason: "Remote session has no new commits to pull" };
    }

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-fleet-pull-"));
    const tmpBundle = path.join(tmpDir, "pulled.bundle");
    const abortRemote = async (): Promise<void> => {
      const abortReq: FleetGitBundlePullAbortRequest = { requester, transferId: started.transferId };
      await this.#deps.request(row.machineKey, CH.fleetGitBundlePullAbort, [abortReq]).catch(() => {});
    };
    let fd: number | null = null;
    try {
      fd = fs.openSync(tmpBundle, "wx", 0o600);
      let expectedSeq = 0;
      for (;;) {
        const chunkReq: FleetGitBundlePullChunkRequest = { requester, transferId: started.transferId };
        const chunk = await callFleetMember<FleetGitBundlePullChunkOutcome>(
          this.#deps.request,
          row.machineKey,
          CH.fleetGitBundlePullChunk,
          [chunkReq],
          machineName,
        );
        if (chunk.status !== "chunk") {
          await abortRemote();
          return { ok: false, reason: chunk.reason };
        }
        if (chunk.seq !== expectedSeq) {
          await abortRemote();
          return { ok: false, reason: `out-of-order git bundle chunk ${chunk.seq} (expected ${expectedSeq})` };
        }
        expectedSeq += 1;
        if (chunk.data.length > 0) {
          fs.writeSync(fd, Buffer.from(chunk.data, "base64"));
        }
        if (chunk.done) break;
      }
      fs.closeSync(fd);
      fd = null;

      const finalBranch =
        localBranchName !== null && localBranchName.trim() !== ""
          ? requestedBranch
          : defaultPullBranchName(nickname, started.branch);
      const { headSha } =
        ew !== null
          ? await unbundleAndRebaseEphemeralBranch(localCheckout, tmpBundle, finalBranch, {
              originBaseSha: ew.originBaseSha,
              ephemeralBaseSha: ew.ephemeralBaseSha,
            })
          : await unbundlePulledBranch(localCheckout, tmpBundle, finalBranch);

      const pinKey = ew?.syncId ?? row.summary.fleet?.dispatchId ?? null;
      if (ew !== null && pinKey !== null) {
        const pinRef = `${EPHEMERAL_BASE_REF_PREFIX}${pinKey}`;
        await git(localCheckout, ["update-ref", "-d", pinRef], { timeoutMs: 5_000 }).catch(() => {});
      }

      const warnings: string[] = [];
      if (started.dirtyCount > 0 && opts?.includeDirty !== true) {
        warnings.push(
          `Remote worktree has ${started.dirtyCount} uncommitted change(s) not included in the pulled commits`,
        );
      }
      if (started.hasSubmodules) {
        warnings.push("Repository contains .gitmodules; submodules resolve from their git remotes locally");
      }
      return {
        ok: true,
        localBranch: finalBranch,
        localCheckout,
        headSha,
        dirtyCount: started.dirtyCount,
        hasSubmodules: started.hasSubmodules,
        warning: warnings.length > 0 ? warnings.join("; ") : null,
      };
    } catch (err) {
      await abortRemote();
      if (err instanceof NoNewCommitsError) {
        return { ok: false, reason: err.message };
      }
      return { ok: false, reason: messageOf(err) };
    } finally {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          // Best-effort close.
        }
      }
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // Best-effort temp cleanup.
      }
    }
  }
}
