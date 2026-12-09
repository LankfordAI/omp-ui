/**
 * Session scheduler (issues #899, #1629; ADR-0061, ADR-0107): resolves a
 * dispatch request to concrete targets using `FleetHostManager`'s inventory,
 * sends one `session:spawn` per target carrying the prompt, tracks unresolved
 * outcomes in memory until observed, and routes child-session lifecycle verbs
 * (`statusText`, `send`, `finish`, `stop`, `settle`).
 */
import { randomUUID } from "node:crypto";
import {
  CH,
  FLEET_STATUS_WAIT_MAX_MS,
  LOCAL_MACHINE_KEY,
  PLACEMENT_WEIGHT,
  choosePlacement,
  deriveFleetTitle,
  eligibleMachineCount,
  fleetChildBusy,
  fleetChoiceText,
  fleetMachineName,
  fleetSessionState,
  mintBranchName,
  parseFleetDispatchRequest,
  parseFleetModelChoice,
  unmetFleetRequirements,
  validateFleetTitle,
  worktreeBranchPrefix,
  type FleetDispatchOutcome,
  type FleetDispatchRequest,
  type FleetDispatchResult,
  type FleetFinishOutcome,
  type FleetFinishRequest,
  type FleetHostProject,
  type FleetMachine,
  type FleetPendingDispatch,
  type FleetRequester,
  type FleetSendOutcome,
  type FleetSendRequest,
  type FleetSessionRequest,
  type FleetSettleOutcome,
  type FleetStopOutcome,
  type FleetToolFinishArgs,
  type FleetToolSendArgs,
  type NewRpcSpawnRequest,
  type PlacementCandidate,
  type SessionCapabilityOverrides,
  type SessionRoutine,
  type SessionSummary,
  type SpawnAnswer,
} from "@omp-ui/core";
import type { FleetHostManager } from "./fleet-host-manager";
import { TIMED_OUT, callFleetMember, messageOf, within } from "./fleet-member-call";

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
  hosts: Pick<FleetHostManager, "machines" | "requester">;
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
        const base = { dispatchId, machineKey: target.machineKey, projectCwd: target.projectCwd };
        if (target.failure !== null || target.project === null) {
          return { ...base, status: "failed", message: target.failure ?? "no project" };
        }
        const local = target.machineKey === LOCAL_MACHINE_KEY;
        if (who.kind === "routine" && !local) {
          return { ...base, status: "failed", message: "routines only target local projects" };
        }
        const spawn: NewRpcSpawnRequest = {
          origin: "new",
          mode: "rpc-ui",
          projectCwd: target.projectCwd,
          cols: 80,
          rows: 24,
          advisor: target.project.advisor,
          advisorModel: target.project.advisorModel,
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
          worktree:
            req.workspace === "worktree"
              ? {
                  mint: {
                    branch: mintBranchName(worktreeBranchPrefix(target.projectCwd)),
                    baseRef: null,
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
            ...(req.preferredModel === undefined ? {} : { preferredModel: req.preferredModel }),
            ...(req.thinkingLevel === undefined ? {} : { thinkingLevel: req.thinkingLevel }),
            ...(who.kind === "routine" ? { routine: who.routine } : {}),
          },
        };
        const sendSpawn = (s: NewRpcSpawnRequest): Promise<SpawnAnswer> =>
          local
            ? this.#deps.spawnLocal(s)
            : (this.#deps.request(target.machineKey, CH.spawnSession, [s]) as Promise<SpawnAnswer>);
        // Every dispatch is bounded (issue #907): the caller's deadline wins,
        // the user path defaults to USER_FLEET_DEADLINE_MS. A wedged answer
        // settles as "unknown" below instead of hanging the New session
        // dialog; a local spawn rides the same bound, but its worst legit
        // case (~65 s on the git ceiling) stays under the default.
        const deadlineMs = opts.deadlineMs ?? USER_FLEET_DEADLINE_MS;
        let unknown: string;
        try {
          let answer: SpawnAnswer | typeof TIMED_OUT;
          try {
            answer = await within(sendSpawn(spawn), deadlineMs);
          } catch (err) {
            // #1329: an older remote owner predating `preferredModel` rejects
            // the unknown key before minting anything. Retry once without the
            // soft preference so the remote falls back to its own favorites/project chain.
            const msg = messageOf(err);
            if (!local && spawn.fleet?.preferredModel !== undefined && msg.includes("unknown field preferredModel")) {
              const { preferredModel: _dropped, ...compatFleet } = spawn.fleet;
              answer = await within(sendSpawn({ ...spawn, fleet: compatFleet }), deadlineMs);
            }
            // #1431: an older remote owner predating `capabilityOverrides`
            // rejects the unknown key before minting anything. Retry once
            // without the key — the child falls back to clean overrides, and
            // everything else about the dispatch is unchanged.
            else if (!local && spawn.capabilityOverrides !== undefined && msg.includes("unknown field capabilityOverrides")) {
              const { capabilityOverrides: _dropped, ...compatSpawn } = spawn;
              answer = await within(sendSpawn(compatSpawn), deadlineMs);
            } else {
              throw err;
            }
          }
          if (answer !== TIMED_OUT) {
            this.#pending.delete(dispatchId);
            return { ...base, status: "started", tabId: answer.tabId, choice: parseFleetModelChoice(answer.choice) };
          }
          unknown = `no answer within ${Math.round(deadlineMs / 1000)} s; the session may still start`;
        } catch (err) {
          const message = messageOf(err);
          if (local || !message.includes("remote connection lost")) return { ...base, status: "failed", message };
          unknown = `${message}; the session may have started`;
        }
        this.#pending.set(dispatchId, {
          dispatchId,
          batchId,
          machineKey: target.machineKey,
          nickname: target.machine?.nickname ?? null,
          projectCwd: target.projectCwd,
          title,
          since: new Date(this.#now()).toISOString(),
          message: unknown,
        });
        pendingAdded = true;
        return { ...base, status: "unknown", message: unknown };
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

  #resolveTargets(req: FleetDispatchRequest, machines: FleetMachine[]): ResolvedTarget[] {
    const byKey = new Map(machines.map((m) => [m.key, m]));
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
        const project = machine.report.projects.find((p) => p.path === pick.projectCwd);
        if (project === undefined) return { ...target, failure: `${name} has no project ${pick.projectCwd}` };
        if (!project.providerReady) return { ...target, failure: `no model provider on ${name}` };
        if (wantsChoice && machine.report.modelFavorites === null) return { ...target, failure: SKEW(name) };
        if (requires.length > 0) {
          const missing = unmetFleetRequirements(machine.report.capabilities, requires);
          if (missing.length > 0) {
            return { ...target, failure: `${name} is missing required capabilities: ${missing.join(", ")}` };
          }
        }
        return { ...target, project };
      });
    }
    const { reference, count } = req.targets;
    const refMachine = byKey.get(reference.machineKey);
    const refProject = refMachine?.report?.projects.find((p) => p.path === reference.projectCwd);
    if (refMachine === undefined || refMachine.status !== "ready" || refProject === undefined) {
      throw new Error(`${reference.projectCwd} is not a ready project on that fleet machine`);
    }
    const key = refProject.repositoryKey;
    const holders: Array<{ machine: FleetMachine; project: FleetHostProject }> = [];
    if (key === null) {
      holders.push({ machine: refMachine, project: refProject });
    } else {
      for (const machine of machines) {
        if (machine.status !== "ready" || machine.report === null) continue;
        const project =
          machine === refMachine ? refProject : machine.report.projects.find((p) => p.repositoryKey === key && p.providerReady);
        if (project !== undefined) holders.push({ machine, project });
      }
    }
    const baseHolders = holders.filter(
      (h) => h.project.providerReady && (!wantsChoice || h.machine.report!.modelFavorites !== null),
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
      projectCwd: h.project.path,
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
        `Only ${available} fleet machines can take this work now (needs: same repository, a ready model provider${wantsChoice ? ", an omp-ui that supports model selection" : ""}${requires.length > 0 ? `, requires [${requires.join(", ")}]` : ""}, CPU under 95%, more than 5% memory free). Choose machines manually.`,
      );
    }
    return picked.map((c) => {
      const holder = holders.find((h) => h.machine.key === c.machineKey)!;
      return { machine: holder.machine, machineKey: c.machineKey, projectCwd: c.projectCwd, project: holder.project, failure: null };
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
}
