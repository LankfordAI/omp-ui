/**
 * The member-side fleet channel table for the headless lite host (issue
 * #1010). `registerFleetLegs` returns the request/notify slice a composition
 * root merges into its ChannelTable. Arguments reach these handlers already
 * decoded by the shared codecs at `dispatchRequest` — the same single
 * boundary the desktop backend uses — so handler signatures match
 * `RequestHandlers` exactly and refusals stay answers, never transport errors.
 *
 * Ladder semantics mirror `packages/desktop/src/main/fleet-server.ts`
 * decision-for-decision: effective rung = min(grant ?? "dispatch", ceiling);
 * Full control and above additionally require the master switch; every
 * accepted-or-refused action lands in a 200-entry audit ring (same truncation
 * rule) through `auditSink`. First sight records a label-only grant row — it
 * names the dispatcher without granting anything.
 *
 * Absent-not-denied (#449): a channel whose machinery the host was not given
 * is simply missing from the returned table, so the transport answers
 * "unknown channel" like any older peer would. Deliberately never registered:
 * `fleet:updateMember` / `fleet:updatePoll` (a SEA binary has no updater to
 * drive — nothing can arm an install-on-quit hook, and a refused-with-reason
 * answer would pretend otherwise), and the owner-local fleet verbs, which are
 * off REMOTE_PROXY_CHANNELS by design.
 */
import { CH, FLEET_LABEL_MAX, FLEET_BINDING_REFUSAL, MIN_SUPPORTED_OMP, compareVersions, fleetEffectiveRung, fleetGrantOf, fleetRungAtLeast, fleetRungRank, isUnsafeFleetId } from "@omp-ui/core";
import type {
  ChannelTable,
  FleetAuditEntry,
  FleetDetachedExecRequest,
  FleetDetachedExecStartOutcome,
  FleetExecOutcome,
  FleetExecPollRequest,
  FleetExecRequest,
  FleetFinishOutcome,
  FleetFinishRequest,
  FleetGitBundlePullAbortRequest,
  FleetGitBundlePullChunkOutcome,
  FleetGitBundlePullChunkRequest,
  FleetGitBundlePullStartOutcome,
  FleetGitBundlePullStartRequest,
  FleetGitBundlePushChunkOutcome,
  FleetGitBundlePushChunkRequest,
  FleetGitBundlePushFinishOutcome,
  FleetGitBundlePushFinishRequest,
  FleetGitBundlePushStartOutcome,
  FleetGitBundlePushStartRequest,
  FleetGitHasCommitOutcome,
  FleetGitHasCommitRequest,
  FleetGrantRaiseOutcome,
  FleetGrantRaiseRequest,
  FleetGrantRecord,
  FleetHostReport,
  FleetProjectFilesRequest,
  FleetProjectManageRequest,
  FleetProviderKeysRequest,
  FleetRequester,
  FleetRung,
  FleetSendOutcome,
  FleetSendRequest,
  FleetSessionRequest,
  FleetSettleOutcome,
  FleetStopOutcome,
  FleetTerminalEndRequest,
  FleetTerminalOpenOutcome,
  FleetTerminalOpenRequest,
  FleetTerminalRenewRequest,
  FleetUpdateAck,
  FleetUpdateMemberRequest,
  FleetUpdatePollOutcome,
  FleetUpdatePollRequest,
  RequestHandlers,
} from "@omp-ui/core";
import { credentialDigest, currentRemoteAuth, currentRemoteCredentialDigest, passwordSessionCredential, tokenMatches, verifyRemotePassword } from "@omp-ui/server";
import { realpathSync } from "node:fs";
import * as os from "node:os";
import type { FleetLegsDeps, FleetLegsHandle, FleetLegsRegistry } from "./types.js";

const AUDIT_RING_CAPACITY = 200;
const AUDIT_DETAIL_LIMIT = 200;

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** The same identity clamp the desktop member reports under. */
function fleetLabel(): string {
  return [...os.hostname()].slice(0, FLEET_LABEL_MAX).join("") || "omp-ui";
}

const DEFAULT_FLEET_USER: string | null = (() => {
  try {
    return os.userInfo().username;
  } catch {
    return null;
  }
})();

type RungGate = { ok: true; rung: FleetRung } | { ok: false; reason: string };

/**
 * `Partial<T>` keeps the mapped type's `readonly` modifiers, which blocks
 * per-key assignment while assembling; strip them for the builder and hand
 * out the readonly Partial through `FleetLegsHandle`.
 */
type MutableTable<T> = { -readonly [K in keyof T]?: T[K] };

/**
 * Build the lite member's fleet legs. Every seam in `deps` is optional except
 * `registry` and `host`: pass nothing else and the host still answers
 * grantRung / grantRaise / hostReport (the ladder bookkeeping a join needs),
 * while the execution channels stay absent.
 */
export function registerFleetLegs(deps: FleetLegsDeps): FleetLegsHandle {
  const registry: FleetLegsRegistry = deps.registry;
  const label = deps.label ?? fleetLabel();
  const ring: FleetAuditEntry[] = [];

  const audit = (
    action: FleetAuditEntry["action"],
    requester: FleetRequester,
    rung: FleetAuditEntry["rung"],
    accepted: boolean,
    detail: string,
    exitCode: number | null,
  ): void => {
    const entry: FleetAuditEntry = {
      at: new Date().toISOString(),
      dispatcherId: requester.instanceId,
      dispatcherLabel: requester.label,
      sourceTabId: requester.sourceTabId,
      action,
      rung,
      accepted,
      detail: detail.length > AUDIT_DETAIL_LIMIT ? `${detail.slice(0, AUDIT_DETAIL_LIMIT - 1)}…` : detail,
      exitCode,
    };
    ring.push(entry);
    if (ring.length > AUDIT_RING_CAPACITY) ring.shift();
    deps.auditSink?.(entry);
  };

  const recordFirstSight = (requester: FleetRequester): void => {
    if (isUnsafeFleetId(requester.instanceId)) return;
    const grants = registry.getSetting("fleetGrants");
    if (Object.hasOwn(grants, requester.instanceId)) return;
    const next: Record<string, FleetGrantRecord> = {
      ...grants,
      [requester.instanceId]: { label: requester.label, updatedAt: new Date().toISOString() },
    };
    registry.setSetting("fleetGrants", next);
  };

  /** The ladder check — identical decision text to the desktop node's `check`. */
  const check = (requester: FleetRequester, need: FleetRung): RungGate => {
    if (isUnsafeFleetId(requester.instanceId)) {
      return { ok: false, reason: "dispatcher id must not be a prototype key" };
    }
    const ceiling = registry.getSetting("fleetExecCeiling");
    const auth = currentRemoteAuth();
    if (auth?.kind === "peer") {
      if (requester.instanceId !== auth.instanceId) {
        return { ok: false, reason: "peer identity mismatch" };
      }
      const peer = deps.peers?.get(auth.peerId) ?? null;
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
    recordFirstSight(requester);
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
  };

  const enforceLadder = (): void => {
    const ceiling = registry.getSetting("fleetExecCeiling");
    const grants = registry.getSetting("fleetGrants");
    const allPeers = deps.peers?.list({ includeRevoked: true }) ?? [];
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
    deps.exec?.revokeWhere((id) => holds(id, "full"));
    deps.terminals?.revokeWhere((id) => holds(id, "terminal"));
  };

  const request: MutableTable<RequestHandlers> = {};
  const notify: MutableTable<ChannelTable["notify"]> = {};

  // ── Ladder bookkeeping: always served (a join needs rung visibility + raise) ──

  // `fleet:grantRung`: the dispatcher's effective rung here (observe floor — never refused).
  request[CH.fleetGrantRung] = (requester: FleetRequester) => {
    const ceiling = registry.getSetting("fleetExecCeiling");
    const auth = currentRemoteAuth();
    if (auth?.kind === "peer" && requester.instanceId === auth.instanceId) {
      const peer = deps.peers?.get(auth.peerId) ?? null;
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
    recordFirstSight(requester);
    return {
      rung: fleetEffectiveRung(fleetGrantOf(registry.getSetting("fleetGrants"), requester.instanceId), ceiling),
      ceiling,
      execEnabled: fleetRungAtLeast(ceiling, "full"),
    };
  };

  const verifiedCredentialDigest = (credential: string): string | null => {
    if (credential === "") return null;
    const remoteToken = registry.getSetting("remoteToken");
    if (tokenMatches(remoteToken, credential)) return credentialDigest(remoteToken);
    const hash = registry.getSetting("remotePasswordHash");
    if (hash === "") return null;
    const sessionCred = passwordSessionCredential(hash);
    // A password holder's browser session credential and raw password both
    // bind to the high-entropy session credential digest (never unsalted sha256(password)).
    if (tokenMatches(sessionCred, credential)) return credentialDigest(sessionCred);
    if (verifyRemotePassword(credential, registry.getSetting("remotePasswordSalt"), hash)) {
      return credentialDigest(sessionCred);
    }
    return null;
  };

  // `fleet:grantRaise`: the dispatcher re-presents this node's join credential;
  // it is verified against OUR settings before any grant is written. The
  // credential never enters a log or the ring. The presented credential is
  // also the binding check: a dispatcher id is bound to the high-entropy
  // credential digest first presented with it (finding 6), and a mismatched
  // re-presentation is refused without revealing which credential the grant holds.
  request[CH.fleetGrantRaise] = (req: FleetGrantRaiseRequest): FleetGrantRaiseOutcome => {
    if (isUnsafeFleetId(req.requester.instanceId)) {
      return { ok: false, reason: "dispatcher id must not be a prototype key" };
    }
    const presented = verifiedCredentialDigest(req.credential);
    if (presented === null) {
      audit("grant-raise", req.requester, "raise", false, `target ${req.targetRung}: wrong credential`, null);
      return { ok: false, reason: "the token or password does not match this machine" };
    }
    const existing = fleetGrantOf(registry.getSetting("fleetGrants"), req.requester.instanceId);
    if (existing !== undefined && existing.credentialDigest !== undefined && existing.credentialDigest !== presented) {
      audit("grant-raise", req.requester, "raise", false, `target ${req.targetRung}: dispatcher id bound to a different credential`, null);
      return { ok: false, reason: FLEET_BINDING_REFUSAL };
    }
    const ceiling = registry.getSetting("fleetExecCeiling");
    if (fleetRungRank(req.targetRung) > fleetRungRank(ceiling)) {
      audit("grant-raise", req.requester, "raise", false, `target ${req.targetRung}: above ceiling ${ceiling}`, null);
      return { ok: false, reason: `this machine's ceiling is "${ceiling}"; a grant above it never takes effect` };
    }
    const grants = { ...registry.getSetting("fleetGrants") };
    grants[req.requester.instanceId] = {
      rung: req.targetRung,
      label: req.requester.label,
      updatedAt: new Date().toISOString(),
      // Backfill on an unbound (legacy) row; rewrite on an already-bound one.
      credentialDigest: presented,
    };
    registry.setSetting("fleetGrants", grants);
    deps.stateChanged?.();
    audit("grant-raise", req.requester, "raise", true, `raised to ${req.targetRung}`, null);
    // A "raise" may name a lower rung: a dispatcher it drops below Full loses its running detached execs.
    enforceLadder();
    return { ok: true, rung: req.targetRung };
  };

  // ── Execution ladder legs: registered only when the machinery was given ──

  const exec = deps.exec;
  if (exec !== undefined) {
    // `fleet:exec`: ladder (Full control + master switch), then the bounded runner.
    request[CH.fleetExec] = async (req: FleetExecRequest): Promise<FleetExecOutcome> => {
      const gate = check(req.requester, "full");
      if (!gate.ok) {
        audit("exec", req.requester, "full", false, req.command, null);
        return { status: "refused", reason: gate.reason };
      }
      const outcome = await exec.run({ command: req.command, cwd: req.cwd, timeoutMs: req.timeoutMs });
      audit(
        "exec",
        req.requester,
        gate.rung,
        outcome.status === "accepted",
        req.command,
        outcome.status === "accepted" ? outcome.exitCode : null,
      );
      return outcome;
    };
    // `fleet:execDetach`: same ladder as exec; the member keeps the process running past the call.
    request[CH.fleetExecDetach] = (req: FleetDetachedExecRequest): FleetDetachedExecStartOutcome => {
      const gate = check(req.requester, "full");
      if (!gate.ok) {
        audit("exec-detached", req.requester, "full", false, req.command, null);
        return { status: "refused", reason: gate.reason };
      }
      const outcome = exec.start(req.requester, gate.rung, { command: req.command, cwd: req.cwd, timeoutMs: req.timeoutMs });
      audit(
        "exec-detached",
        req.requester,
        gate.rung,
        outcome.status === "accepted",
        outcome.status === "accepted" ? `${outcome.execId.slice(0, 8)} ${req.command}` : req.command,
        null,
      );
      return outcome;
    };
    // `fleet:execPoll`: no ladder check — only the dispatcher that started the
    // exec can see it (the seam owns that rule). Never audited.
    request[CH.fleetExecPoll] = (req: FleetExecPollRequest) => {
      recordFirstSight(req.requester);
      return exec.poll(req.requester, req.execId, req.waitMs, req.cancel);
    };
  }

  const terminals = deps.terminals;
  if (terminals !== undefined) {
    // `fleet:terminalOpen` (ADR-0084): the Terminal rung plus the master
    // switch, then one login shell under the dispatcher's own id.
    request[CH.fleetTerminalOpen] = (req: FleetTerminalOpenRequest): FleetTerminalOpenOutcome => {
      const gate = check(req.requester, "terminal");
      if (!gate.ok) {
        audit("terminal", req.requester, "terminal", false, "open", null);
        return { status: "refused", reason: gate.reason };
      }
      const outcome = terminals.open(req.requester, gate.rung, req.terminalId, req.cols, req.rows);
      const detail = outcome.status === "accepted" ? `${req.terminalId.slice(0, 8)} opened` : `open: ${outcome.reason}`;
      audit("terminal", req.requester, gate.rung, outcome.status === "accepted", detail, null);
      return outcome;
    };
    // `fleet:terminalRenew`: no ladder check — only the requester's own ids
    // renew, and revocation ends them. Never audited.
    request[CH.fleetTerminalRenew] = (req: FleetTerminalRenewRequest) => ({ alive: terminals.renew(req.requester, req.terminalIds) });
    // `fleet:terminalEnd`: the requester's own terminal only; the end lands in
    // the audit through the seam's onEnd callback (the adapter wires it).
    request[CH.fleetTerminalEnd] = (req: FleetTerminalEndRequest): void => {
      terminals.end(req.requester, req.terminalId);
    };
    // `fleet:terminalWrite` / `fleet:terminalSize`: keystrokes and geometry
    // into the claimed dispatcher's own terminal; anything else is dropped by
    // the seam's ownership check.
    notify[CH.fleetTerminalWrite] = (dispatcherId: string, terminalId: string, data: string): void => {
      terminals.write(dispatcherId, terminalId, data);
    };
    notify[CH.fleetTerminalSize] = (dispatcherId: string, terminalId: string, cols: number, rows: number): void => {
      terminals.resize(dispatcherId, terminalId, cols, rows);
    };
  }

  const project = deps.project;
  if (project !== undefined) {
    // `fleet:projectManage`: rung 3 + declared roots; the fixed clone/register verbs.
    request[CH.fleetProjectManage] = async (req: FleetProjectManageRequest) => {
      const gate = check(req.requester, "manage");
      if (!gate.ok) {
        audit("manage", req.requester, "manage", false, req.verb, null);
        return { status: "refused" as const, reason: gate.reason };
      }
      const roots = registry.getSetting("fleetProjectRoots");
      if (roots.length === 0) {
        audit("manage", req.requester, gate.rung, false, req.verb, null);
        return { status: "refused" as const, reason: "no project roots are declared on this machine" };
      }
      const outcome =
        req.verb === "clone" ? await project.clone(req.repositoryUrl, roots) : await project.register(req.path, roots);
      audit(
        "manage",
        req.requester,
        gate.rung,
        outcome.status === "accepted",
        `${req.verb} ${outcome.status === "accepted" ? outcome.path : ""}`.trim(),
        null,
      );
      return outcome;
    };
    // `fleet:projectFiles` (Project copy, #992): rung 3; the write rules — new
    // files only, roots containment, symlink escape refusal — run on the seam
    // against this machine's filesystem, with the registry's project list as
    // the registration gate.
    request[CH.fleetProjectFiles] = async (req: FleetProjectFilesRequest) => {
      const gate = check(req.requester, "manage");
      if (!gate.ok) {
        audit("manage", req.requester, "manage", false, "files", null);
        return { status: "refused" as const, reason: gate.reason };
      }
      const roots = registry.getSetting("fleetProjectRoots");
      const isRegisteredPath = (realPath: string): boolean =>
        registry.projects.some((p) => {
          try {
            return realpathSync(p.path) === realPath;
          } catch {
            return false;
          }
        });
      const outcome = await project.writeFiles(req, roots, isRegisteredPath);
      if (outcome.status === "refused") {
        audit("manage", req.requester, gate.rung, false, `files ${req.path}`, null);
        return outcome;
      }
      // Every file attempted ≠ every file written: a failed entry marks the
      // action refused in the ring (the desktop member's rule).
      audit("manage", req.requester, gate.rung, outcome.failed.length === 0, `files ${outcome.written.length}/${req.files.length}`, null);
      return outcome;
    };
  }

  const sessions = deps.sessions;
  if (sessions !== undefined) {
    // The fleet session verbs' shared gate (#959, #978, #1164, #1165), as
    // FleetServer's: a foreign instance needs the Dispatch rung, the own
    // instance skips the ladder. Message text never enters the ring.
    const sessionVerb = async <O extends { status: string }>(
      action: "send" | "finish" | "stop" | "settle",
      req: { requester: FleetRequester; dispatchId: string },
      deliver: () => Promise<O>,
      accepted: (outcome: O) => boolean,
    ): Promise<O | { status: "refused"; reason: string }> => {
      const own = req.requester.instanceId === registry.getSetting("instanceId");
      let rung: FleetRung = "dispatch";
      if (!own) {
        const gate = check(req.requester, "dispatch");
        if (!gate.ok) {
          audit(action, req.requester, "dispatch", false, req.dispatchId.slice(0, 8), null);
          return { status: "refused", reason: gate.reason };
        }
        rung = gate.rung;
      }
      const outcome = await deliver();
      audit(action, req.requester, rung, accepted(outcome), `${req.dispatchId.slice(0, 8)} ${outcome.status}`, null);
      return outcome;
    };
    request[CH.fleetSend] = (req: FleetSendRequest): Promise<FleetSendOutcome> =>
      sessionVerb("send", req, () => sessions.deliverSend(req), (o) => o.status !== "refused");
    request[CH.fleetFinish] = (req: FleetFinishRequest): Promise<FleetFinishOutcome> =>
      sessionVerb("finish", req, () => sessions.deliverFinish(req), (o) => o.status === "finished");
    request[CH.fleetStop] = (req: FleetSessionRequest): Promise<FleetStopOutcome> =>
      sessionVerb("stop", req, () => sessions.deliverStop(req), (o) => o.status !== "refused");
    request[CH.fleetSettle] = (req: FleetSessionRequest): Promise<FleetSettleOutcome> =>
      sessionVerb("settle", req, () => sessions.deliverSettle(req), (o) => o.status === "settled");
  }

  const providerKeys = deps.providerKeys;
  if (providerKeys !== undefined) {
    // `fleet:providerKeys` (#905, ADR-0065): Full control + master switch, then
    // each key into this machine's own credential store. The audit names env
    // names only; a key value never reaches a log or the ring.
    request[CH.fleetProviderKeys] = (req: FleetProviderKeysRequest) => {
      const names = req.keys.map((k) => k.envName).join(", ");
      const gate = check(req.requester, "full");
      if (!gate.ok) {
        audit("keys", req.requester, "full", false, names, null);
        return { status: "refused" as const, reason: gate.reason };
      }
      const installed: string[] = [];
      const failed: Array<{ envName: string; reason: string }> = [];
      for (const { envName, value } of req.keys) {
        try {
          providerKeys.install(envName, value);
          installed.push(envName);
        } catch (err) {
          failed.push({ envName, reason: messageOf(err) });
        }
      }
      audit(
        "keys",
        req.requester,
        gate.rung,
        failed.length === 0,
        `installed ${installed.join(", ") || "none"}${failed.length > 0 ? `; failed ${failed.map((f) => f.envName).join(", ")}` : ""}`,
        null,
      );
      return { status: "accepted", installed, failed };
    };
  }

  // ── fleet:updateMember / fleet:updatePoll: wired only for immutable container images ──

  const update = deps.update;
  if (update !== undefined) {
    request[CH.fleetUpdateMember] = async (req: FleetUpdateMemberRequest): Promise<FleetUpdateAck> => {
      const gate = check(req.requester, "full");
      if (!gate.ok) {
        audit("update", req.requester, "full", false, `${req.target} ${req.action}`, null);
        return { status: "refused", reason: gate.reason };
      }
      if (req.action === "check") {
        const result = await update.check(req.target);
        audit("update", req.requester, gate.rung, true, `${req.target} check`, null);
        return { status: "accepted", check: result };
      }
      const reason = update.refuseMutation(req.target, req.action);
      audit("update", req.requester, gate.rung, false, `${req.target} ${req.action}`, null);
      return { status: "refused", reason };
    };
    request[CH.fleetUpdatePoll] = (req: FleetUpdatePollRequest): FleetUpdatePollOutcome => {
      const gate = check(req.requester, "full");
      if (!gate.ok) {
        return { status: "refused", reason: gate.reason };
      }
      return { status: "refused", reason: update.pollRefusal() };
    };
  }

  // ── fleet:git* bundle sync legs ──

  const gitBundles = deps.gitBundles;
  if (gitBundles !== undefined) {
    // Track which active push transfers requested `initRepoName` so `pushFinish`
    // enforces the same `"manage"` rung gate even if the requester's grant drops
    // between `pushStart` and `pushFinish`.
    const initPushTransfers = new Set<string>();

    request[CH.fleetGitHasCommit] = async (req: FleetGitHasCommitRequest): Promise<FleetGitHasCommitOutcome> => {
      const gate = check(req.requester, "dispatch");
      if (!gate.ok) {
        audit("send", req.requester, "dispatch", false, `git hasCommit ${req.sha.slice(0, 12)}`, null);
        return { status: "refused", reason: gate.reason };
      }
      const outcome = await gitBundles.hasCommit(req);
      audit(
        "send",
        req.requester,
        gate.rung,
        outcome.status === "ok",
        `git hasCommit ${req.sha.slice(0, 12)} ${outcome.status === "ok" ? String(outcome.has) : "refused"}`,
        null,
      );
      return outcome;
    };

    request[CH.fleetGitBundlePushStart] = async (
      req: FleetGitBundlePushStartRequest,
    ): Promise<FleetGitBundlePushStartOutcome> => {
      const isInit = typeof req.initRepoName === "string" && req.initRepoName.length > 0;
      const need: FleetRung = isInit ? "manage" : "dispatch";
      const action: FleetAuditEntry["action"] = isInit ? "manage" : "send";
      const labelDetail = isInit ? `git bundle init ${req.initRepoName}` : `git bundle pushStart ${req.syncId}`;
      const gate = check(req.requester, need);
      if (!gate.ok) {
        audit(action, req.requester, need, false, labelDetail, null);
        return { status: "refused", reason: gate.reason };
      }
      const outcome = await gitBundles.pushStart(req);
      if (outcome.status === "accepted" && isInit) {
        initPushTransfers.add(outcome.transferId);
      }
      audit(action, req.requester, gate.rung, outcome.status === "accepted", labelDetail, null);
      return outcome;
    };

    request[CH.fleetGitBundlePushChunk] = async (
      req: FleetGitBundlePushChunkRequest,
    ): Promise<FleetGitBundlePushChunkOutcome> => {
      const gate = check(req.requester, "dispatch");
      if (!gate.ok) {
        audit("send", req.requester, "dispatch", false, `git bundle pushChunk ${req.transferId.slice(0, 8)}#${req.seq}`, null);
        return { status: "refused", reason: gate.reason };
      }
      const outcome = await gitBundles.pushChunk(req);
      if (outcome.status === "refused") {
        audit("send", req.requester, gate.rung, false, `git bundle pushChunk ${req.transferId.slice(0, 8)}#${req.seq}`, null);
      }
      return outcome;
    };

    request[CH.fleetGitBundlePushFinish] = async (
      req: FleetGitBundlePushFinishRequest,
    ): Promise<FleetGitBundlePushFinishOutcome> => {
      const isInit = initPushTransfers.has(req.transferId);
      const need: FleetRung = isInit ? "manage" : "dispatch";
      const action: FleetAuditEntry["action"] = isInit ? "manage" : "send";
      const detailPrefix = isInit ? "git bundle initFinish" : "git bundle pushFinish";
      const gate = check(req.requester, need);
      if (!gate.ok) {
        audit(action, req.requester, need, false, `${detailPrefix} ${req.transferId.slice(0, 8)}`, null);
        return { status: "refused", reason: gate.reason };
      }
      initPushTransfers.delete(req.transferId);
      const outcome = await gitBundles.pushFinish(req);
      audit(
        action,
        req.requester,
        gate.rung,
        outcome.status === "accepted",
        `${detailPrefix} ${outcome.status === "accepted" ? outcome.sha.slice(0, 12) : req.transferId.slice(0, 8)}`,
        null,
      );
      return outcome;
    };

    request[CH.fleetGitBundlePullStart] = async (
      req: FleetGitBundlePullStartRequest,
    ): Promise<FleetGitBundlePullStartOutcome> => {
      const gate = check(req.requester, "dispatch");
      if (!gate.ok) {
        audit("send", req.requester, "dispatch", false, `git bundle pullStart ${req.branch}`, null);
        return { status: "refused", reason: gate.reason };
      }
      const outcome = await gitBundles.pullStart(req);
      audit(
        "send",
        req.requester,
        gate.rung,
        outcome.status === "accepted",
        `git bundle pullStart ${req.branch}${outcome.status === "accepted" ? ` ${outcome.headSha.slice(0, 12)}` : ""}`,
        null,
      );
      return outcome;
    };

    request[CH.fleetGitBundlePullChunk] = async (
      req: FleetGitBundlePullChunkRequest,
    ): Promise<FleetGitBundlePullChunkOutcome> => {
      const gate = check(req.requester, "dispatch");
      if (!gate.ok) {
        audit("send", req.requester, "dispatch", false, `git bundle pullChunk ${req.transferId.slice(0, 8)}`, null);
        return { status: "refused", reason: gate.reason };
      }
      const outcome = await gitBundles.pullChunk(req);
      if (outcome.status === "refused") {
        audit("send", req.requester, gate.rung, false, `git bundle pullChunk ${req.transferId.slice(0, 8)}`, null);
      }
      return outcome;
    };

    request[CH.fleetGitBundlePullAbort] = (req: FleetGitBundlePullAbortRequest): void => {
      const gate = check(req.requester, "dispatch");
      if (!gate.ok) {
        audit("send", req.requester, "dispatch", false, `git bundle pullAbort ${req.transferId.slice(0, 8)}`, null);
        return;
      }
      gitBundles.pullAbort(req);
      audit("send", req.requester, gate.rung, true, `git bundle pullAbort ${req.transferId.slice(0, 8)}`, null);
    };
  }

  // ── fleet:hostReport: always served (placement reads it before dispatch) ──

  const host = deps.host;
  request[CH.fleetHostReport] = async (): Promise<FleetHostReport> => {
    const now = Date.now();
    const resources = await host.resources();
    const [projects, hostOs, packageManagers, ompVersion] = await Promise.all([
      host.projects(),
      // A failed optional probe reports as null (the owner reads that as the
      // pre-feature member) and never rejects the whole report.
      host.os === undefined ? Promise.resolve(null) : host.os().catch(() => null),
      host.packageManagers === undefined ? Promise.resolve(null) : host.packageManagers().catch(() => null),
      host.ompVersion === undefined ? Promise.resolve(null) : host.ompVersion().catch(() => null),
    ]);
    const activity = host.activity();
    const tags = registry.getSetting("fleetMachineTags") ?? [];
    return {
      instanceId: registry.getSetting("instanceId"),
      label,
      version: deps.version ?? "0.0.0",
      platform: process.platform,
      arch: process.arch,
      ...resources,
      liveSessions: activity.liveSessions,
      runningTurns: activity.runningTurns,
      sampledAt: now,
      projects,
      user: DEFAULT_FLEET_USER,
      projectRoots: registry.getSetting("fleetProjectRoots"),
      os: hostOs,
      packageManagers,
      ompVersion,
      ompPath: host.ompPath?.() ?? null,
      ompPinned: host.ompPinned?.() ?? false,
      ompBelowMinimum: ompVersion !== null && compareVersions(ompVersion, MIN_SUPPORTED_OMP) < 0,
      // Issue #1010 ships no app updater for the SEA binary: these three
      // answer exactly as a member that predates the update feature does —
      // absent-not-denied nulls, and `fleet:updateMember` stays unregistered.
      packageFormat: host.packageFormat ?? null,
      appLatestVersion: null,
      appUpdateStaged: false,
      modelFavorites: [...registry.getSetting("modelFavorites")],
      capabilities: host.capabilities?.(tags) ?? null,
    };
  };

  return {
    request,
    notify,
    check,
    enforceLadder,
    dispose(): void {
      deps.exec?.dispose();
      deps.terminals?.dispose();
      deps.gitBundles?.dispose();
      deps.host.dispose?.();
    },
  };
}
