/**
 * Session handoff (issue #1858): host-side handlers and the acting-main
 * orchestrator that moves one owned session to another joined fleet host.
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import {
  CH,
  adoptIntoLineage,
  cleanupSyncRefs,
  getArchiveRoot,
  git,
  hydrateSessionFile,
  isValidGitSha,
  materializeHandoffWorktree,
  parseSessionMoveRef,
  preflightHandoffWorktree,
  resolveProjectCloneUrl,
  resolveSessionLocation,
  sanitizeLocalPullBranchName,
  shredFile,
  supportsSessionHandoff,
  unpackSessionArchive,
  type AuthCarryResult,
  type ContinueOnHostOutcome,
  type ContinueOnHostRequest,
  type FleetGitBundlePullAbortRequest,
  type FleetGitBundlePullChunkOutcome,
  type FleetGitBundlePullChunkRequest,
  type FleetGitBundlePushChunkOutcome,
  type FleetGitBundlePushChunkRequest,
  type FleetGitBundlePushFinishOutcome,
  type FleetGitBundlePushFinishRequest,
  type FleetGitBundlePushStartOutcome,
  type FleetGitBundlePushStartRequest,
  type FleetGitHasCommitOutcome,
  type FleetGitHasCommitRequest,
  type FleetProjectManageOutcome,
  type FleetProjectManageRequest,
  type FleetRequester,
  type IngestFinishResult,
  type MaterializedHandoffWorktree,
  type PackStartResult,
  type Registry,
  type SessionHandoffCarry,
  type SessionHandoffFinishGitSpec,
  type SessionHandoffFinishOutcome,
  type SessionHandoffFinishRequest,
  type SessionHandoffGitCleanupRequest,
  type SessionHandoffGitOpenOutcome,
  type SessionHandoffGitOpenRequest,
  type SessionHandoffInfoOutcome,
  type SessionHandoffInfoRequest,
  type SessionHandoffMarkMovedOutcome,
  type SessionHandoffMarkMovedRequest,
  type SessionHandoffPreflightOutcome,
  type SessionHandoffPreflightRequest,
  type SessionHandoffPreviewRequest,
  type SessionHandoffProgress,
  type SessionHandoffStopOutcome,
  type SessionHandoffStopRequest,
  type SessionMoveRef,
  type SessionWorktree,
  type OwnedSessionRecord,
} from "@omp-ui/core";
import { FleetServer as FleetServerClass } from "./fleet-server";
import { FleetHostManager as FleetHostManagerClass } from "./fleet-host-manager";
import { RemoteInstanceManager as RemoteInstanceManagerClass } from "./remote-instance-manager";
import { SessionManager as SessionManagerClass } from "./session-manager";
import { TransferState } from "./transfer-state";

export interface SessionHandoffDeps {
  registry: Registry;
  sessions: SessionManagerClass;
  fleetServer: FleetServerClass;
  remoteInstances: RemoteInstanceManagerClass;
  fleetHosts: FleetHostManagerClass;
  transfers: TransferState;
  sessionsRoot: string;
  worktreesRoot: string;
  ompPath: () => string | null;
  ompVersion: () => Promise<string | null>;
  registeredProjectPath: (path: string) => string;
  registeredProjectOrWorktreePath: (cwd: string) => string;
  markSessionMoved: (tabId: string, label: string) => Promise<AuthCarryResult>;
  packStartLocal: (tabId: string) => Promise<PackStartResult>;
  broadcast: () => Promise<void> | void;
  emitProgress: (progress: SessionHandoffProgress) => void;
  refreshRemote: (instanceId: string) => Promise<void>;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

const MARK_MOVED_ATTEMPTS = 3;
const MARK_MOVED_RETRY_DELAY_MS = 200;

function stoppedNote(stoppedSource: boolean): string {
  return stoppedSource ? " — source stopped; resume it from the sidebar" : "";
}

function unconfirmedFinishNote(targetLabel: string, stoppedSource: boolean): string {
  return stoppedSource
    ? ` — source stopped; could not confirm the move on ${targetLabel}; check the target before resuming the source`
    : ` — could not confirm the move on ${targetLabel}; check the target before continuing`;
}

function parseWorktree(raw: unknown): SessionWorktree | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  // Boundary: target state:get rows carry SessionWorktree records from the target registry.
  const fields = raw as { path?: unknown; branch?: unknown; base?: unknown };
  if (typeof fields.path !== "string" || typeof fields.branch !== "string") return null;
  const base = fields.base === undefined ? null : fields.base;
  if (base !== null && typeof base !== "string") return null;
  return { path: fields.path, branch: fields.branch, base };
}

function rowsFromRemoteState(state: unknown): Array<{
  tabId: string;
  worktree: SessionWorktree | null;
  movedFrom: SessionMoveRef | null;
}> {
  if (typeof state !== "object" || state === null || Array.isArray(state)) return [];
  // Boundary: target state:get carries BackendState; only projects[].sessions[] are read.
  const stateFields = state as { projects?: unknown };
  if (!Array.isArray(stateFields.projects)) return [];
  const rows: Array<{
    tabId: string;
    worktree: SessionWorktree | null;
    movedFrom: SessionMoveRef | null;
  }> = [];
  for (const project of stateFields.projects) {
    if (typeof project !== "object" || project === null || Array.isArray(project)) continue;
    const projectFields = project as { sessions?: unknown };
    if (!Array.isArray(projectFields.sessions)) continue;
    for (const session of projectFields.sessions) {
      if (typeof session !== "object" || session === null || Array.isArray(session)) continue;
      const sessionFields = session as { tabId?: unknown; worktree?: unknown; movedFrom?: unknown };
      if (typeof sessionFields.tabId !== "string") continue;
      rows.push({
        tabId: sessionFields.tabId,
        worktree: parseWorktree(sessionFields.worktree),
        movedFrom: parseSessionMoveRef(sessionFields.movedFrom),
      });
    }
  }
  return rows;
}

export class SessionHandoff {
  readonly #deps: SessionHandoffDeps;
  readonly #inFlight = new Set<string>();

  constructor(deps: SessionHandoffDeps) {
    this.#deps = deps;
  }

  get #archiveRoot(): string {
    return getArchiveRoot(this.#deps.sessionsRoot);
  }

  #hostLabel(instanceId: string | null): string {
    if (instanceId === null) return "This computer";
    return this.#deps.remoteInstances.summaries().find((remote) => remote.id === instanceId)?.nickname ?? instanceId;
  }

  #summary(instanceId: string | null) {
    if (instanceId === null) return null;
    return this.#deps.remoteInstances.summaries().find((remote) => remote.id === instanceId) ?? null;
  }

  #refuse(reason: string): { status: "refused"; reason: string } {
    return { status: "refused", reason };
  }

  async #hostRequest(instanceId: string | null, channel: string, args: unknown[]): Promise<unknown> {
    if (instanceId !== null) return this.#deps.remoteInstances.request(instanceId, channel, args);
    const first = args[0];
    switch (channel) {
      case CH.handoffInfo:
        return this.sourceInfo(first as SessionHandoffInfoRequest);
      case CH.handoffStop:
        return this.stopSource(first as SessionHandoffStopRequest);
      case CH.handoffGitOpen:
        return this.openSourceGit(first as SessionHandoffGitOpenRequest);
      case CH.handoffPreflight:
        return this.preflightTarget(first as SessionHandoffPreflightRequest);
      case CH.handoffGitCleanup:
        return this.cleanupTargetGit(first as SessionHandoffGitCleanupRequest);
      case CH.handoffFinish:
        return this.finishTarget(first as SessionHandoffFinishRequest);
      case CH.handoffMarkMoved:
        return this.markSourceMoved(first as SessionHandoffMarkMovedRequest);
      case CH.packStart:
        return this.#deps.packStartLocal(first as string);
      case CH.packChunk:
        return this.#deps.transfers.readChunk(first as string, args[1] as number);
      case CH.packAbort:
        return this.#deps.transfers.abortPack(first as string);
      case CH.ingestStart:
        return this.#deps.transfers.startIngest();
      case CH.ingestPush:
        return this.#deps.transfers.push(first as string, args[1] as string);
      case CH.ingestAbort:
        return this.#deps.transfers.abortIngest(first as string);
      case CH.fleetProjectManage:
        return this.#deps.fleetServer.projectManage(first as FleetProjectManageRequest);
      case CH.fleetGitHasCommit:
        return this.#deps.fleetServer.gitHasCommit(first as FleetGitHasCommitRequest);
      case CH.fleetGitBundlePushStart:
        return this.#deps.fleetServer.gitBundlePushStart(first as FleetGitBundlePushStartRequest);
      case CH.fleetGitBundlePushChunk:
        return this.#deps.fleetServer.gitBundlePushChunk(first as FleetGitBundlePushChunkRequest);
      case CH.fleetGitBundlePushFinish:
        return this.#deps.fleetServer.gitBundlePushFinish(first as FleetGitBundlePushFinishRequest);
      case CH.fleetGitBundlePullChunk:
        return this.#deps.fleetServer.gitBundlePullChunk(first as FleetGitBundlePullChunkRequest);
      case CH.fleetGitBundlePullAbort:
        this.#deps.fleetServer.gitBundlePullAbort(first as FleetGitBundlePullAbortRequest);
        return undefined;
      default:
        throw new Error(`unknown channel ${channel}`);
    }
  }

  async #callHost<T>(instanceId: string | null, label: string, channel: string, args: unknown[]): Promise<T> {
    try {
      return (await this.#hostRequest(instanceId, channel, args)) as T;
    } catch (err) {
      const message = errorMessage(err);
      if (message.includes("unknown channel")) {
        throw new Error(`${label} runs an older omp-ui without session handoff — update it there`, { cause: err });
      }
      throw err instanceof Error ? err : new Error(message, { cause: err });
    }
  }

  #requester(): FleetRequester {
    return this.#deps.fleetHosts.requester("user", null);
  }

  async #requireOmp(which: "source" | "target"): Promise<string | null> {
    if (this.#deps.ompPath() === null) return `${which} omp binary not resolved`;
    let version: string | null;
    try {
      version = await this.#deps.ompVersion();
    } catch {
      version = null;
    }
    if (!supportsSessionHandoff(version)) return `${which} omp is below 18.10.0`;
    return null;
  }

  #liveBlocker(record: OwnedSessionRecord, tabId: string): string | null {
    if (!this.#deps.sessions.isLive(tabId)) return null;
    if (record.mode !== "rpc-ui") return "live terminal sessions cannot be moved; settle them first";
    if (this.#deps.sessions.isTurnRunning(tabId)) return "the session is mid-turn; wait until it is idle";
    if (this.#deps.sessions.pendingAnswer(tabId)) return "the session is awaiting your answer; wait until it is idle";
    if (this.#deps.sessions.planGate(tabId)?.pending != null) return "the session has a pending plan gate; wait until it is idle";
    if (this.#deps.sessions.isStreamStalled(tabId)) return "the session stream is stalled; wait until it is idle";
    return null;
  }

  async #checkSourceEligible(tabId: string): Promise<{ status: "ok"; record: OwnedSessionRecord } | { status: "refused"; reason: string }> {
    const record = this.#deps.registry.sessions.find((s) => s.tabId === tabId);
    if (!record) return this.#refuse("session not found");
    if (record.movedTo != null) return this.#refuse(`this session was moved to ${record.movedTo.label} — open it there`);
    if (record.chat) return this.#refuse("chats are host-local and cannot be moved");
    if (record.untrusted === true) {
      return this.#refuse("untrusted sessions stay on the computer that started them");
    }
    if (record.sessionId === null) return this.#refuse("no transcript to carry yet");
    const ompRefusal = await this.#requireOmp("source");
    if (ompRefusal !== null) return this.#refuse(ompRefusal);
    const loc = await resolveSessionLocation(this.#deps.sessionsRoot, this.#archiveRoot, record.lineageDir, record.sessionId);
    if (loc.where === "missing") return this.#refuse("session file not found");
    const blocker = this.#liveBlocker(record, tabId);
    if (blocker !== null) return this.#refuse(blocker);
    return { status: "ok", record };
  }

  async previewSource(req: SessionHandoffPreviewRequest): Promise<SessionHandoffInfoOutcome> {
    const requester = this.#requester();
    const label = this.#hostLabel(req.sourceInstanceId);
    try {
      const outcome = await this.#callHost<SessionHandoffInfoOutcome>(
        req.sourceInstanceId,
        label,
        CH.handoffInfo,
        [{ requester, tabId: req.sourceTabId }],
      );
      return outcome;
    } catch (err) {
      return this.#refuse(errorMessage(err));
    }
  }

  async sourceInfo(req: SessionHandoffInfoRequest): Promise<SessionHandoffInfoOutcome> {
    const gate = this.#deps.fleetServer.check(req.requester, "dispatch");
    if (!gate.ok) return this.#refuse(gate.reason);
    const eligible = await this.#checkSourceEligible(req.tabId);
    if (eligible.status !== "ok") return eligible;
    const record = eligible.record;
    let worktree: { branch: string; base: string | null; branchSha: string } | null = null;
    if (record.worktree != null) {
      const checkout = record.worktree.path;
      let exists: boolean;
      try {
        exists = fs.existsSync(checkout) && fs.statSync(checkout).isDirectory();
      } catch {
        exists = false;
      }
      if (!exists) return this.#refuse("source worktree checkout is gone");
      const safeBranch = sanitizeLocalPullBranchName(record.worktree.branch);
      if (safeBranch === null) return this.#refuse(`source branch "${record.worktree.branch}" is invalid`);
      let branchSha: string;
      try {
        const out = await git(checkout, ["rev-parse", "--verify", "--quiet", `refs/heads/${safeBranch}^{commit}`], {
          timeoutMs: 10_000,
        });
        branchSha = out.trim().toLowerCase();
      } catch {
        branchSha = "";
      }
      if (!isValidGitSha(branchSha)) return this.#refuse(`source branch "${record.worktree.branch}" has no commit`);
      worktree = { branch: record.worktree.branch, base: record.worktree.base, branchSha };
    }
    let cloneUrl: string | null;
    let cloneRemote: "https" | "ssh" | "none";
    try {
      const clone = await resolveProjectCloneUrl(record.projectCwd);
      cloneUrl = clone.repositoryUrl;
      cloneRemote = clone.remote;
    } catch {
      cloneUrl = null;
      cloneRemote = "none";
    }
    const carry: SessionHandoffCarry = {
      mode: record.mode,
      agentMode: record.agentMode,
      compactionMethod: record.compactionMethod,
      approvalMode: record.approvalMode,
      serviceTier: record.serviceTier,
      model: record.model,
      thinkingLevel: record.thinkingLevel,
      advisor: record.advisor,
      advisorModel: record.advisorModel,
      subagentModels: record.subagentModels,
      private: record.private,
      autoTitled: record.autoTitled,
      capabilityOverrides: record.capabilityOverrides,
      cachedTitle: record.cachedTitle,
    };
    return {
      status: "ok",
      carry,
      worktree,
      cloneUrl,
      cloneRemote,
      live: this.#deps.sessions.isLive(req.tabId),
      title: record.cachedTitle ?? "",
    };
  }

  async stopSource(req: SessionHandoffStopRequest): Promise<SessionHandoffStopOutcome> {
    const gate = this.#deps.fleetServer.check(req.requester, "dispatch");
    if (!gate.ok) return this.#refuse(gate.reason);
    const record = this.#deps.registry.sessions.find((s) => s.tabId === req.tabId);
    if (!record) return this.#refuse("session not found");
    if (record.movedTo != null) return this.#refuse(`this session was moved to ${record.movedTo.label} — open it there`);
    if (record.chat) return this.#refuse("chats are host-local and cannot be moved");
    if (record.untrusted === true) {
      return this.#refuse("untrusted sessions stay on the computer that started them");
    }
    if (record.sessionId === null) return this.#refuse("no transcript to carry yet");
    if (!this.#deps.sessions.isLive(req.tabId)) return { status: "ok", stopped: false };
    const blocker = this.#liveBlocker(record, req.tabId);
    if (blocker !== null) return this.#refuse(blocker);
    try {
      const settled = await this.#deps.sessions.settleSession(req.tabId, { reclaimWorktree: false });
      if (!settled) return this.#refuse("the session did not stop");
      return { status: "ok", stopped: true };
    } catch (err) {
      return this.#refuse(errorMessage(err));
    }
  }

  async openSourceGit(req: SessionHandoffGitOpenRequest): Promise<SessionHandoffGitOpenOutcome> {
    const gate = this.#deps.fleetServer.check(req.requester, "dispatch");
    if (!gate.ok) return this.#refuse(gate.reason);
    const record = this.#deps.registry.sessions.find((s) => s.tabId === req.tabId);
    if (!record) return this.#refuse("session not found");
    if (req.part === "session") {
      if (record.worktree == null) return this.#refuse("session has no worktree checkout");
      const outcome = await this.#deps.fleetServer.gitBundlePullStart({
        requester: req.requester,
        worktreePath: record.worktree.path,
        baseRef: record.worktree.base,
        branch: record.worktree.branch,
        includeDirty: true,
      });
      if (outcome.status !== "accepted") return outcome;
      if (typeof outcome.branchSha !== "string" || !isValidGitSha(outcome.branchSha)) {
        return this.#refuse("source host runs an older omp-ui without session handoff — update it there");
      }
      return {
        status: "accepted",
        transferId: outcome.transferId,
        totalBytes: outcome.totalBytes,
        headSha: outcome.headSha.toLowerCase(),
        branchSha: outcome.branchSha.toLowerCase(),
        baseSha: outcome.baseSha ?? null,
        branch: outcome.branch,
        dirtyCount: outcome.dirtyCount,
        hasSubmodules: outcome.hasSubmodules,
        base: record.worktree.base,
      };
    }
    if (req.sha === undefined || !isValidGitSha(req.sha)) {
      return this.#refuse("base commit SHA is required");
    }
    const sha = req.sha.toLowerCase();
    const outcome = await this.#deps.fleetServer.gitBundlePullStart({
      requester: req.requester,
      worktreePath: record.projectCwd,
      baseRef: null,
      branch: sha,
      includeDirty: false,
    });
    if (outcome.status !== "accepted") return outcome;
    if (outcome.headSha.toLowerCase() !== sha) {
      return this.#refuse("base bundle did not resolve to the requested commit");
    }
    return {
      status: "accepted",
      transferId: outcome.transferId,
      totalBytes: outcome.totalBytes,
      headSha: sha,
      branchSha: sha,
      baseSha: null,
      branch: outcome.branch,
      dirtyCount: outcome.dirtyCount,
      hasSubmodules: outcome.hasSubmodules,
      base: null,
    };
  }

  async preflightTarget(req: SessionHandoffPreflightRequest): Promise<SessionHandoffPreflightOutcome> {
    const gate = this.#deps.fleetServer.check(req.requester, "dispatch");
    if (!gate.ok) return this.#refuse(gate.reason);
    let projectCwd: string;
    try {
      projectCwd = this.#deps.registeredProjectPath(req.projectCwd);
    } catch (err) {
      return this.#refuse(errorMessage(err));
    }
    const ompRefusal = await this.#requireOmp("target");
    if (ompRefusal !== null) return this.#refuse(ompRefusal);
    if (req.branch === null) return { status: "ok", worktreePath: null };
    const preflight = await preflightHandoffWorktree(projectCwd, req.branch, req.branchSha, this.#deps.worktreesRoot);
    return preflight.ok
      ? { status: "ok", worktreePath: preflight.worktreePath }
      : { status: "refused", reason: preflight.reason };
  }

  async cleanupTargetGit(req: SessionHandoffGitCleanupRequest): Promise<void> {
    const gate = this.#deps.fleetServer.check(req.requester, "dispatch");
    if (!gate.ok) return;
    let projectCwd: string;
    try {
      projectCwd = this.#deps.registeredProjectPath(req.projectCwd);
    } catch {
      return;
    }
    await cleanupSyncRefs(projectCwd, req.syncIds).catch(() => undefined);
  }

  async #markSourceMovedWithRetry(
    sourceInstanceId: string | null,
    sourceLabel: string,
    sourceTabId: string,
    requester: FleetRequester,
    target: SessionMoveRef,
  ): Promise<{ ok: true; warning: string | null } | { ok: false; error: string }> {
    let lastError = "the source host did not answer";
    for (let attempt = 1; attempt <= MARK_MOVED_ATTEMPTS; attempt += 1) {
      try {
        const outcome = await this.#callHost<SessionHandoffMarkMovedOutcome>(
          sourceInstanceId,
          sourceLabel,
          CH.handoffMarkMoved,
          [{ requester, tabId: sourceTabId, target }],
        );
        if (outcome.status === "ok") return { ok: true, warning: outcome.warning };
        lastError = outcome.reason;
      } catch (err) {
        lastError = errorMessage(err);
      }
      if (attempt < MARK_MOVED_ATTEMPTS) {
        if (sourceInstanceId !== null) {
          await this.#deps.refreshRemote(sourceInstanceId).catch(() => undefined);
        }
        const deferred = Promise.withResolvers<void>();
        setTimeout(() => deferred.resolve(), MARK_MOVED_RETRY_DELAY_MS * attempt);
        await deferred.promise;
      }
    }
    return { ok: false, error: lastError };
  }

  async #findFinishedTargetRow(
    sourceInstanceId: string | null,
    sourceTabId: string,
    targetInstanceId: string | null,
  ): Promise<{ tabId: string; worktree: SessionWorktree | null } | null> {
    let rows: Array<{
      tabId: string;
      worktree: SessionWorktree | null;
      movedFrom: SessionMoveRef | null;
    }>;
    if (targetInstanceId === null) {
      rows = this.#deps.registry.sessions.map((record) => ({
        tabId: record.tabId,
        worktree: record.worktree,
        movedFrom: record.movedFrom ?? null,
      }));
    } else {
      let state: unknown;
      try {
        state = await this.#deps.remoteInstances.request(targetInstanceId, CH.getState, []);
      } catch {
        return null;
      }
      rows = rowsFromRemoteState(state);
    }
    const matches = rows.filter(
      (row) =>
        row.movedFrom !== null &&
        row.movedFrom.instanceId === sourceInstanceId &&
        row.movedFrom.tabId === sourceTabId,
    );
    const [match] = matches;
    if (matches.length !== 1 || match === undefined) return null;
    return { tabId: match.tabId, worktree: match.worktree };
  }

  async #cleanupTargetSyncIds(
    targetInstanceId: string | null,
    targetLabel: string,
    projectCwd: string,
    requester: FleetRequester,
    syncIds: readonly string[],
  ): Promise<void> {
    if (syncIds.length === 0) return;
    try {
      await this.#callHost(targetInstanceId, targetLabel, CH.handoffGitCleanup, [
        { requester, projectCwd, syncIds: [...syncIds] },
      ]);
    } catch {
      // Best-effort cleanup.
    }
  }

  async #abortSourcePull(
    sourceInstanceId: string | null,
    sourceLabel: string,
    requester: FleetRequester,
    transferId: string,
  ): Promise<void> {
    try {
      await this.#callHost(sourceInstanceId, sourceLabel, CH.fleetGitBundlePullAbort, [
        { requester, transferId },
      ]);
    } catch {
      // Best-effort abort.
    }
  }

  async #pushGitBundle(
    sourceInstanceId: string | null,
    sourceLabel: string,
    targetInstanceId: string | null,
    targetLabel: string,
    projectCwd: string,
    requester: FleetRequester,
    syncId: string,
    sourceTransferId: string,
    totalBytes: number,
  ): Promise<string> {
    const start = await this.#callHost<FleetGitBundlePushStartOutcome>(
      targetInstanceId,
      targetLabel,
      CH.fleetGitBundlePushStart,
      [{ requester, projectCwd, syncId, totalBytes }],
    );
    if (start.status !== "accepted") throw new Error(start.reason);
    try {
      let seq = 0;
      for (;;) {
        const chunk = await this.#callHost<FleetGitBundlePullChunkOutcome>(
          sourceInstanceId,
          sourceLabel,
          CH.fleetGitBundlePullChunk,
          [{ requester, transferId: sourceTransferId }],
        );
        if (chunk.status === "refused") throw new Error(chunk.reason);
        const pushed = await this.#callHost<FleetGitBundlePushChunkOutcome>(
          targetInstanceId,
          targetLabel,
          CH.fleetGitBundlePushChunk,
          [{ requester, transferId: start.transferId, seq, data: chunk.data }],
        );
        if (pushed.status === "refused") throw new Error(pushed.reason);
        seq += 1;
        if (chunk.done) break;
      }
      const finish = await this.#callHost<FleetGitBundlePushFinishOutcome>(
        targetInstanceId,
        targetLabel,
        CH.fleetGitBundlePushFinish,
        [{ requester, transferId: start.transferId }],
      );
      if (finish.status !== "accepted") throw new Error(finish.reason);
      return finish.sha.toLowerCase();
    } catch (err) {
      await this.#abortSourcePull(sourceInstanceId, sourceLabel, requester, sourceTransferId);
      throw err;
    }
  }

  async finishTarget(req: SessionHandoffFinishRequest): Promise<SessionHandoffFinishOutcome> {
    const gate = this.#deps.fleetServer.check(req.requester, "dispatch");
    if (!gate.ok) return this.#refuse(gate.reason);
    let projectCwd: string;
    try {
      projectCwd = this.#deps.registeredProjectPath(req.projectCwd);
    } catch (err) {
      await this.#deps.transfers.abortIngest(req.transferId).catch(() => undefined);
      return this.#refuse(errorMessage(err));
    }
    let bundleFile: string | null = null;
    let shredded = false;
    const shred = async (): Promise<void> => {
      if (shredded || bundleFile === null) return;
      shredded = true;
      const file = bundleFile;
      bundleFile = null;
      await shredFile(file).catch(() => undefined);
      await fs.promises.rm(path.dirname(file), { recursive: true, force: true }).catch(() => undefined);
    };
    const syncIds: string[] = [];
    if (req.git !== null) {
      syncIds.push(req.git.syncId);
      if (req.git.baseSyncId !== null) syncIds.push(req.git.baseSyncId);
    }
    const cleanup = async (): Promise<void> => {
      if (syncIds.length > 0) await cleanupSyncRefs(projectCwd, syncIds).catch(() => undefined);
    };
    let materialized: MaterializedHandoffWorktree | null = null;
    try {
      if (this.#deps.ompPath() === null) {
        await cleanup();
        return this.#refuse("omp binary not resolved");
      }
      try {
        bundleFile = await this.#deps.transfers.finishIngest(req.transferId);
      } catch (err) {
        await cleanup();
        return this.#refuse(errorMessage(err));
      }
      if (req.git !== null) {
        const result = await materializeHandoffWorktree({
          projectCwd,
          worktreesRoot: this.#deps.worktreesRoot,
          branch: req.git.branch,
          base: req.git.base,
          baseSha: req.git.baseSha,
          branchSha: req.git.branchSha,
          headSha: req.git.headSha,
          dirtyCount: req.git.dirtyCount,
          syncId: req.git.syncId,
          baseSyncId: req.git.baseSyncId,
        });
        if (!result.ok) {
          await cleanup();
          return this.#refuse(result.reason);
        }
        materialized = result.materialized;
      }
      let registered: IngestFinishResult;
      try {
        registered = await this.#adoptAndRegister(projectCwd, bundleFile, {
          worktree: materialized?.worktree ?? null,
          carry: req.carry,
          movedFrom: req.movedFrom,
        });
      } catch (err) {
        if (materialized !== null) await materialized.rollback();
        await cleanup();
        return this.#refuse(errorMessage(err));
      }
      if (!registered.ok) {
        if (materialized !== null) await materialized.rollback();
        await cleanup();
        return this.#refuse(registered.message ?? "failed to register the moved session");
      }
      await cleanup();
      await shred();
      try {
        await this.#deps.broadcast();
      } catch {
        // A broadcast failure must not undo a registered move.
      }
      return {
        status: "ok",
        tabId: registered.tabId!,
        worktree: materialized?.worktree ?? null,
        warnings: materialized?.warnings ?? [],
      };
    } finally {
      await shred();
    }
  }

  async markSourceMoved(req: SessionHandoffMarkMovedRequest): Promise<SessionHandoffMarkMovedOutcome> {
    const gate = this.#deps.fleetServer.check(req.requester, "dispatch");
    if (!gate.ok) return this.#refuse(gate.reason);
    const record = this.#deps.registry.sessions.find((s) => s.tabId === req.tabId);
    if (!record) return this.#refuse("session not found");
    if (
      record.movedTo != null &&
      record.movedTo.instanceId === req.target.instanceId &&
      record.movedTo.tabId === req.target.tabId
    ) {
      return { status: "ok", warning: null };
    }
    this.#deps.registry.updateSession(req.tabId, {
      movedTo: req.target,
      settledAtMs: record.settledAtMs ?? Date.now(),
      snoozed: false,
      snoozedUntilMs: null,
      reminderAtMs: null,
      heldPrompt: null,
      scheduledPrompt: null,
    });
    let warning: string | null = null;
    try {
      const marked = await this.#deps.markSessionMoved(req.tabId, req.target.label);
      if (!marked.ok) warning = marked.message ?? "omp session moved failed";
    } catch (err) {
      warning = errorMessage(err);
    }
    try {
      await this.#deps.broadcast();
    } catch {
      // Source record update succeeded; a broadcast retry follows on next state.
    }
    return { status: "ok", warning };
  }

  async #adoptAndRegister(
    projectCwd: string,
    bundleFile: string,
    overrides: {
      worktree?: SessionWorktree | null;
      carry?: SessionHandoffCarry;
      movedFrom?: SessionMoveRef | null;
    } = {},
  ): Promise<IngestFinishResult> {
    // The ingest target must be a registered project or an owned worktree (same
    // gate getBranchDiff/listBranches/checkoutBranch use): a chat scratch dir is
    // deliberately excluded — chats are host-local (ADR-0059).
    this.#deps.registeredProjectOrWorktreePath(projectCwd);
    const ompPath = this.#deps.ompPath();
    if (ompPath === null) return { ok: false, tabId: null, message: "omp binary not resolved" };
    if (!fs.existsSync(projectCwd) || !fs.statSync(projectCwd).isDirectory()) {
      return { ok: false, tabId: null, message: `target directory ${projectCwd} does not exist` };
    }
    const unpacked = await unpackSessionArchive(ompPath, bundleFile, projectCwd);
    if (!unpacked.ok) return { ok: false, tabId: null, message: unpacked.message };
    let adopted: { lineageDir: string; sessionId: string };
    try {
      adopted = await adoptIntoLineage(this.#deps.sessionsRoot, unpacked.sessionFile, projectCwd);
    } catch (err) {
      return { ok: false, tabId: null, message: errorMessage(err) };
    }
    const dir = path.join(this.#deps.sessionsRoot, adopted.lineageDir);
    try {
      let hydratedTitle: string | null = null;
      if (overrides.carry === undefined) {
        try {
          const hydrated = await hydrateSessionFile(path.join(dir, path.basename(unpacked.sessionFile)));
          hydratedTitle = hydrated.title?.trim() ? hydrated.title : null;
        } catch {
          hydratedTitle = null;
        }
      }
      const project = this.#deps.registry.projects.find((p) => p.path === projectCwd);
      const now = new Date().toISOString();
      const carry = overrides.carry;
      const added = this.#deps.registry.addSession({
        tabId: randomUUID(),
        sessionId: adopted.sessionId,
        lineageDir: adopted.lineageDir,
        projectCwd,
        worktree: overrides.worktree ?? null,
        planImplementationSource: null,
        experiment: null,
        fleet: null,
        launchedAt: now,
        mode: carry?.mode ?? this.#deps.registry.getSetting("defaultMode"),
        agentMode: carry?.agentMode ?? "build",
        compactionMethod: carry
          ? carry.compactionMethod
          : this.#deps.registry.getSetting("defaultCompactionMethod"),
        approvalMode: carry?.approvalMode ?? null,
        serviceTier: carry?.serviceTier ?? null,
        model: carry ? carry.model : (project?.defaultModel ?? project?.lastModel ?? null),
        thinkingLevel: carry
          ? carry.thinkingLevel
          : this.#deps.registry.getSetting("defaultAutoThinking")
            ? "auto"
            : null,
        advisor: carry?.advisor ?? false,
        advisorModel: carry?.advisorModel ?? null,
        subagentModels: carry?.subagentModels ?? null,
        proposedPlans: [],
        cachedTitle: carry ? carry.cachedTitle : hydratedTitle,
        cachedModified: now,
        autoTitled: carry?.autoTitled ?? false,
        snoozed: false,
        snoozedUntilMs: null,
        reminderAtMs: null,
        routine: null,
        swarm: null,
        planReview: null,
        pinnedAtMs: null,
        settledAtMs: null,
        heldPrompt: null,
        scheduledPrompt: null,
        pullRequests: [],
        autoSettleOnMerge: null,
        capabilityOverrides: carry?.capabilityOverrides ?? null,
        private: carry?.private ?? false,
        chat: false,
        askSource: null,
        ephemeralWorkspace: null,
        movedTo: null,
        movedFrom: overrides.movedFrom ?? null,
      });
      return { ok: true, tabId: added.tabId };
    } catch (err) {
      await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => undefined);
      return { ok: false, tabId: null, message: errorMessage(err) };
    }
  }

  async ingestTranscript(transferId: string, projectCwd: string): Promise<IngestFinishResult> {
    const bundleFile = await this.#deps.transfers.finishIngest(transferId).catch((err: unknown) => {
      throw err instanceof Error ? err : new Error(String(err));
    });
    try {
      const result = await this.#adoptAndRegister(projectCwd, bundleFile);
      if (result.ok) {
        try {
          await this.#deps.broadcast();
        } catch {
          // #888 preserved behavior: broadcast is best-effort after registration.
        }
      }
      return result;
    } finally {
      await shredFile(bundleFile).catch(() => undefined);
      await fs.promises.rm(path.dirname(bundleFile), { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async continueOnHost(req: ContinueOnHostRequest): Promise<ContinueOnHostOutcome> {
    if (this.#inFlight.has(req.sourceTabId)) {
      return this.#refuse("this session is already moving to another host — wait for that move to finish");
    }
    this.#inFlight.add(req.sourceTabId);
    try {
      return await this.#continueOnHost(req);
    } finally {
      this.#inFlight.delete(req.sourceTabId);
    }
  }

  async #continueOnHost(req: ContinueOnHostRequest): Promise<ContinueOnHostOutcome> {
    const sourceLabel = this.#hostLabel(req.sourceInstanceId);
    const targetLabel = this.#hostLabel(req.targetInstanceId);
    if (req.sourceInstanceId === req.targetInstanceId) {
      return this.#refuse("choose a different host for the target");
    }
    if (req.sourceInstanceId !== null && this.#summary(req.sourceInstanceId)?.status !== "joined") {
      return this.#refuse(`${sourceLabel} is not joined`);
    }
    if (req.targetInstanceId !== null && this.#summary(req.targetInstanceId)?.status !== "joined") {
      return this.#refuse(`${targetLabel} is not joined`);
    }
    const requester = this.#requester();
    const warnings: string[] = [];
    let stoppedSource = false;
    let targetProjectCwd: string;
    const sourceTransferIds: string[] = [];
    const syncIds: string[] = [];
    let baseSyncId: string | null = null;
    let gitSpec: SessionHandoffFinishGitSpec | null = null;
    let packId: string | null = null;
    let ingestTransferId: string | null = null;

    const info = await this.#callHost<SessionHandoffInfoOutcome>(
      req.sourceInstanceId,
      sourceLabel,
      CH.handoffInfo,
      [{ requester, tabId: req.sourceTabId }],
    ).catch((err: unknown): SessionHandoffInfoOutcome => this.#refuse(errorMessage(err)));
    if (info.status !== "ok") return this.#refuse(info.reason);

    // Resolve the target checkout before stopping anything.
    if (req.cloneOnTarget) {
      if (info.cloneUrl === null) {
        return this.#refuse("no clone URL is available for this repository");
      }
      const cloned = await this.#callHost<FleetProjectManageOutcome>(
        req.targetInstanceId,
        targetLabel,
        CH.fleetProjectManage,
        [{ requester, verb: "clone", repositoryUrl: info.cloneUrl }],
      ).catch((err: unknown): FleetProjectManageOutcome => this.#refuse(errorMessage(err)));
      if (cloned.status !== "accepted") {
        return this.#refuse(cloned.reason);
      }
      targetProjectCwd = cloned.path;
    } else {
      if (req.targetProjectCwd === null) return this.#refuse("no target project checkout was chosen");
      targetProjectCwd = req.targetProjectCwd;
    }

    const preflight = await this.#callHost<SessionHandoffPreflightOutcome>(
      req.targetInstanceId,
      targetLabel,
      CH.handoffPreflight,
      [
        {
          requester,
          projectCwd: targetProjectCwd,
          branch: info.worktree?.branch ?? null,
          branchSha: info.worktree?.branchSha ?? null,
        },
      ],
    ).catch((err: unknown): SessionHandoffPreflightOutcome => this.#refuse(errorMessage(err)));
    if (preflight.status !== "ok") return this.#refuse(preflight.reason);

    // Stop the source only after target preflight succeeds.
    if (info.live) {
      this.#deps.emitProgress({ tabId: req.sourceTabId, phase: "stopping", percent: 0 });
      const stopped = await this.#callHost<SessionHandoffStopOutcome>(
        req.sourceInstanceId,
        sourceLabel,
        CH.handoffStop,
        [{ requester, tabId: req.sourceTabId }],
      ).catch((err: unknown): SessionHandoffStopOutcome => this.#refuse(errorMessage(err)));
      if (stopped.status !== "ok") return this.#refuse(stopped.reason);
      // The source may have settled between preview and stop; an already
      // stopped source still moves, with the target arriving dormant.
      stoppedSource = stopped.stopped;
    }

    if (info.worktree !== null) {
      this.#deps.emitProgress({ tabId: req.sourceTabId, phase: "git", percent: 0 });
      try {
        const open = await this.#callHost<SessionHandoffGitOpenOutcome>(
          req.sourceInstanceId,
          sourceLabel,
          CH.handoffGitOpen,
          [{ requester, tabId: req.sourceTabId, part: "session" }],
        );
        if (open.status !== "accepted") throw new Error(open.reason);
        sourceTransferIds.push(open.transferId);
        if (open.branchSha.toLowerCase() !== info.worktree.branchSha.toLowerCase()) {
          throw new Error("source branch moved after preflight — try again");
        }
        const syncId = `handoff-${randomUUID()}`;
        syncIds.push(syncId);
        if (open.baseSha !== null) {
          const hasBase = await this.#callHost<FleetGitHasCommitOutcome>(
            req.targetInstanceId,
            targetLabel,
            CH.fleetGitHasCommit,
            [{ requester, projectCwd: targetProjectCwd, sha: open.baseSha }],
          );
          if (hasBase.status !== "ok") throw new Error(hasBase.reason);
          if (!hasBase.has) {
            const baseOpen = await this.#callHost<SessionHandoffGitOpenOutcome>(
              req.sourceInstanceId,
              sourceLabel,
              CH.handoffGitOpen,
              [{ requester, tabId: req.sourceTabId, part: "base", sha: open.baseSha }],
            );
            if (baseOpen.status !== "accepted") throw new Error(baseOpen.reason);
            sourceTransferIds.push(baseOpen.transferId);
            if (baseOpen.branchSha.toLowerCase() !== open.baseSha.toLowerCase()) {
              throw new Error("base bundle did not resolve to the requested commit");
            }
            baseSyncId = `handoff-base-${randomUUID()}`;
            syncIds.push(baseSyncId);
            const sha = await this.#pushGitBundle(
              req.sourceInstanceId,
              sourceLabel,
              req.targetInstanceId,
              targetLabel,
              targetProjectCwd,
              requester,
              baseSyncId,
              baseOpen.transferId,
              baseOpen.totalBytes,
            );
            if (sha !== open.baseSha.toLowerCase()) {
              throw new Error("base bundle landed with an unexpected SHA");
            }
          }
        }
        const sessionSha = await this.#pushGitBundle(
          req.sourceInstanceId,
          sourceLabel,
          req.targetInstanceId,
          targetLabel,
          targetProjectCwd,
          requester,
          syncId,
          open.transferId,
          open.totalBytes,
        );
        if (sessionSha !== open.headSha.toLowerCase()) {
          throw new Error("session bundle landed with an unexpected SHA");
        }
        gitSpec = {
          syncId,
          baseSyncId,
          baseSha: open.baseSha?.toLowerCase() ?? null,
          branch: info.worktree.branch,
          base: open.base ?? info.worktree.base,
          branchSha: open.branchSha.toLowerCase(),
          headSha: open.headSha.toLowerCase(),
          dirtyCount: open.dirtyCount,
          hasSubmodules: open.hasSubmodules,
        };
      } catch (err) {
        for (const transferId of sourceTransferIds) {
          await this.#abortSourcePull(req.sourceInstanceId, sourceLabel, requester, transferId);
        }
        await this.#cleanupTargetSyncIds(req.targetInstanceId, targetLabel, targetProjectCwd, requester, syncIds);
        return this.#refuse(`${errorMessage(err)}${stoppedNote(stoppedSource)}`);
      }
    }

    let targetTransferId: string;
    try {
      this.#deps.emitProgress({ tabId: req.sourceTabId, phase: "packing", percent: 0 });
      const pack = await this.#callHost<PackStartResult>(
        req.sourceInstanceId,
        sourceLabel,
        CH.packStart,
        [req.sourceTabId],
      );
      if (!pack.ok) throw new Error(pack.message ?? "session pack failed");
      packId = pack.packId;
      if (pack.missingBlobs > 0) {
        warnings.push(
          `${pack.missingBlobs} referenced image(s) are already gone from this machine — they will not appear in the moved copy.`,
        );
      }
      targetTransferId = await this.#callHost<string>(
        req.targetInstanceId,
        targetLabel,
        CH.ingestStart,
        [],
      );
      ingestTransferId = targetTransferId;
      let index = 0;
      let sent = 0;
      while (sent < pack.sizeBytes) {
        const chunk = await this.#callHost<string>(
          req.sourceInstanceId,
          sourceLabel,
          CH.packChunk,
          [pack.packId, index],
        );
        if (chunk === "") break;
        sent += (chunk.length * 3) >>> 2;
        this.#deps.emitProgress({
          tabId: req.sourceTabId,
          phase: "transferring",
          percent: Math.min(100, Math.round((sent / Math.max(pack.sizeBytes, 1)) * 100)),
        });
        await this.#callHost<void>(
          req.targetInstanceId,
          targetLabel,
          CH.ingestPush,
          [targetTransferId, chunk],
        );
        index += 1;
      }
      await this.#callHost<void>(req.sourceInstanceId, sourceLabel, CH.packAbort, [pack.packId]).catch(
        () => undefined,
      );
      packId = null;
    } catch (err) {
      if (packId !== null) {
        await this.#callHost<void>(req.sourceInstanceId, sourceLabel, CH.packAbort, [packId]).catch(
          () => undefined,
        );
      }
      if (ingestTransferId !== null) {
        await this.#callHost<void>(req.targetInstanceId, targetLabel, CH.ingestAbort, [ingestTransferId]).catch(
          () => undefined,
        );
      }
      await this.#cleanupTargetSyncIds(req.targetInstanceId, targetLabel, targetProjectCwd, requester, syncIds);
      return this.#refuse(`${errorMessage(err)}${stoppedNote(stoppedSource)}`);
    }

    this.#deps.emitProgress({ tabId: req.sourceTabId, phase: "finishing", percent: 100 });
    const movedAt = Date.now();
    let finish: SessionHandoffFinishOutcome;
    try {
      finish = await this.#callHost<SessionHandoffFinishOutcome>(
        req.targetInstanceId,
        targetLabel,
        CH.handoffFinish,
        [
          {
            requester,
            transferId: targetTransferId,
            projectCwd: targetProjectCwd,
            git: gitSpec,
            carry: info.carry,
            movedFrom: {
              instanceId: req.sourceInstanceId,
              tabId: req.sourceTabId,
              label: sourceLabel,
              movedAtMs: movedAt,
            },
          },
        ],
      );
    } catch (err) {
      await this.#cleanupTargetSyncIds(req.targetInstanceId, targetLabel, targetProjectCwd, requester, syncIds);
      const recovered = await this.#findFinishedTargetRow(
        req.sourceInstanceId,
        req.sourceTabId,
        req.targetInstanceId,
      );
      if (recovered === null) {
        return this.#refuse(`${errorMessage(err)}${unconfirmedFinishNote(targetLabel, stoppedSource)}`);
      }
      warnings.push(
        "The target host did not return a finish response; recovered the moved session from its row.",
      );
      finish = {
        status: "ok",
        tabId: recovered.tabId,
        worktree: recovered.worktree,
        warnings: [],
      };
    }
    if (finish.status !== "ok") {
      await this.#cleanupTargetSyncIds(req.targetInstanceId, targetLabel, targetProjectCwd, requester, syncIds);
      return this.#refuse(`${finish.reason}${stoppedNote(stoppedSource)}`);
    }
    warnings.push(...finish.warnings);

    const targetRef: SessionMoveRef = {
      instanceId: req.targetInstanceId,
      tabId: finish.tabId,
      label: targetLabel,
      movedAtMs: movedAt,
    };
    const marked = await this.#markSourceMovedWithRetry(
      req.sourceInstanceId,
      sourceLabel,
      req.sourceTabId,
      requester,
      targetRef,
    );
    if (marked.ok) {
      if (marked.warning !== null) warnings.push(marked.warning);
    } else {
      warnings.push(
        `The source copy was not marked as moved after ${MARK_MOVED_ATTEMPTS} attempts: ${marked.error}`,
      );
    }

    const remotes = [...new Set([req.sourceInstanceId, req.targetInstanceId].filter((id): id is string => id !== null))];
    for (const instanceId of remotes) {
      try {
        await this.#deps.refreshRemote(instanceId);
      } catch (err) {
        warnings.push(`Could not refresh ${this.#hostLabel(instanceId)}: ${errorMessage(err)}`);
      }
    }

    return {
      status: "ok",
      targetTabId: finish.tabId,
      targetInstanceId: req.targetInstanceId,
      targetLabel,
      worktree: finish.worktree,
      stoppedSource,
      warnings,
    };
  }
}
