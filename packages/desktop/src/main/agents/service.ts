import { randomUUID } from "node:crypto";
import { AgentStore } from "@omp-ui/core/agents/store";
import { parseAgentCommand, parseAgentQuery } from "@omp-ui/core/agents/parse";
import type {
  Actor,
  AgentFeatures,
  AgentPage,
  AgentQuery,
  AgentSettings,
  Command,
  Receipt,
} from "@omp-ui/core/agents/types";
import { activity } from "@omp-ui/core/agents/store";
import type {
  AgentToolListEntry,
  AgentToolUpdateArgs,
  AgentToolUpdateOutcome,
} from "@omp-ui/core/agents/agent-tool-args";
import { ModelCatalog } from "./catalog";
import { probeAgentIsolation } from "./isolation";
import type { RoutineService } from "../routine-service";
import { AgentCoordinator, KnownAgentFailure } from "./coordinator";
import { AgentSchedules } from "./schedules";
import { AgentRuntime, type RuntimeOptions } from "./runtime";
import { AgentSources } from "./sources";
import { Commitments } from "./commitments";
import { BudgetDenied } from "./budget";
import { promote, promotionEntries } from "./promotion";
import { AgentWorkers } from "./worker";
import { AgentPeers, type PeerCredentials } from "./peer";
import type { AgentPeerHandler } from "@omp-ui/server/agent-peer";
import { AgentImports } from "./import";
import { AgentChannels } from "./channels";
import {
  OwnerConnections,
  type AgentAccountChoice,
  type AgentConnectionHost,
  type SealedCredentialBinding,
  type WorkspaceProjectionProvider,
} from "./connections";
import { AgentJobs } from "./jobs";
import { AgentParticipation, type AgentSessionHost } from "./participation";
import type { ModelCatalogSnapshot, RpcFrame } from "@omp-ui/core";

export interface AgentServiceOptions {
  registryDir: string;
  hostId: string;
  enabled: boolean;
  override?: boolean | null;
  ompPath(): string | null;
  routinesEnabled(): boolean;
  onChange(hostId: string, seq: number): void;
  onStatus(): void;
  onAlert?(event: { id: string; category: string; seq: number }): void;
  projects?(): readonly string[];
  isPrivateSession?(sessionId: string): boolean;
  isJoined?(hostId: string): boolean;
  peerCredentials?: PeerCredentials;
  promotionSource?(sessionId: string): { root: string; lineage: string } | null;
  connections?: AgentConnectionHost;
  resolveSealedCredential?(ref: string, purpose: "model" | "mcp", endpoint: string): string | null;
  listSealedBindings?(): readonly SealedCredentialBinding[];
  listProviderAccounts?(): AgentAccountChoice[];
  isLocalOperator?(): boolean;
  workspace?: WorkspaceProjectionProvider;
  sessions?: AgentSessionHost;
  readChatModels?: () => Promise<ModelCatalogSnapshot>;
  providerEnv?: () => NodeJS.ProcessEnv;
  hostEnv?: () => NodeJS.ProcessEnv;
  now?: () => number;
  env?: NodeJS.ProcessEnv;
  probe?: typeof probeAgentIsolation;
  routines?: RoutineService;
  broker?: RuntimeOptions["broker"];
  turn?: RuntimeOptions["turn"];
}

const operator: Actor = { kind: "operator", id: "operator" };

/** One owner per registry. Closing the UI doesn't call dispose. Gate changes
 * invalidate admission synchronously, even behind a slow boot or shutdown. */
export class AgentService {
  private store?: AgentStore;
  private catalog?: ModelCatalog;
  private coordinator?: AgentCoordinator;
  private imports?: AgentImports;
  private channels?: AgentChannels;
  private lastAlert = 0;
  private workers?: AgentWorkers;
  private peers?: AgentPeers;
  readonly handlePeer: AgentPeerHandler = async (auth, args) => {
    if (!this.admitted || !this.peers) throw new Error("Agent peer unavailable");
    return this.peers.handle(auth, args);
  };
  private schedules?: AgentSchedules;
  private sources?: AgentSources;
  private commitments?: Commitments;
  private ownerConnections?: OwnerConnections;
  private activeConnections?: AgentConnectionHost;
  private jobs?: AgentJobs;
  private participation?: AgentParticipation;
  private status: AgentFeatures;
  private readonly now: () => number;
  private readonly options: AgentServiceOptions;
  private generation = 0;
  private lifetime?: AbortController;
  private admitted = false;
  private wanted = false;
  private disposed = false;
  private transition = Promise.resolve();

  constructor(options: AgentServiceOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
    this.status = { hostId: options.hostId, override: options.override ?? null, isolation: "blocked",
      reason: "Persistent Agents disabled", pendingStops: 0 };
  }

  isReady(): boolean {
    return this.admitted;
  }

  intake() {
    return this.admitted ? this.channels?.intake : undefined;
  }

  private invalidate(store: AgentStore): void {
    if (this.store !== store) return;
    this.options.onChange(this.options.hostId, store.sequence());
    this.pollAlerts();
  }

  private publishStops(): void {
    if (!this.admitted) return;
    const pending = (this.coordinator?.pendingStops() ?? 0) + (this.peers?.pendingStops() ?? 0);
    if (pending === this.status.pendingStops) return;
    this.status.pendingStops = pending;
    this.options.onStatus();
  }

  private pollAlerts(): void {
    if (this.options.onAlert && this.admitted && this.channels) {
      const events = this.channels.alerts(this.lastAlert);
      this.lastAlert = events.seq;
      for (const event of events.items) this.options.onAlert(event);
    }
  }

  features(): AgentFeatures {
    return this.admitted && this.wanted
      ? { ...this.status, workspaceVersion: 1 }
      : { ...this.status };
  }

  boot(): Promise<void> {
    if (this.generation !== 0 || this.disposed) return this.transition;
    return this.setEnabled(this.status.override ?? this.options.enabled);
  }

  setEnabled(on: boolean): Promise<void> {
    if (this.disposed) throw new Error("Agent owner closed");
    if (this.status.override !== null && this.status.override !== on) throw new Error("Agent gate fixed by boot override");
    if (on === this.wanted) return this.transition;
    this.wanted = on;
    this.admitted = false;
    this.lifetime?.abort();
    const ticket = ++this.generation;
    this.transition = this.transition.then(async () => {
      if (!on) {
        await this.close(true);
        this.status = { ...this.status, isolation: "blocked", reason: "Persistent Agents disabled" };
        this.options.onStatus();
      } else if (ticket === this.generation) {
        await this.open(ticket);
      }
    });
    return this.transition;
  }

  private async open(ticket: number): Promise<void> {
    const options = this.options;
    this.lifetime = new AbortController();
    this.status = { ...this.status, isolation: "checking", reason: null };
    options.onStatus();
    try {
      const store = new AgentStore({ registryDir: options.registryDir, hostId: options.hostId });
      this.store = store;
      store.reconcile(this.now());
      this.imports = new AgentImports(store, this.now);
      this.lastAlert = store.sequence();
    } catch {
      this.store?.close();
      this.store = undefined;
      this.status = { ...this.status, isolation: "blocked", reason: "Agent database unavailable; check schema and integrity" };
      options.onStatus();
      return;
    }
    try {
      const binary = options.ompPath();
      if (!binary) throw new Error("Missing binary");
      await (options.probe ?? probeAgentIsolation)(binary, this.lifetime.signal);
      if (ticket !== this.generation) return;
      const store = this.store;
      const env = options.env ?? process.env;
      const ownerConnections = new OwnerConnections({
        store,
        resolveSealedCredential: options.resolveSealedCredential,
        listSealedBindings: options.listSealedBindings,
        listProviderAccounts: options.listProviderAccounts,
        isLocalOperator: options.isLocalOperator,
        workspace: options.workspace,
        now: this.now,
      });
      this.ownerConnections = ownerConnections;
      const connectionHost: AgentConnectionHost = options.connections ?? ownerConnections;
      this.activeConnections = connectionHost;
      const catalog = new ModelCatalog(
        env,
        connectionHost,
        options.readChatModels
          ? {
              readChatModels: options.readChatModels,
              providerEnv: options.providerEnv ?? (() => ({})),
              hostEnv: options.hostEnv ?? (() => env),
            }
          : undefined,
      );
      await catalog.refreshOmp().catch(() => false);
      if (ticket !== this.generation) return;
      const sources = new AgentSources({ store, env, projects: options.projects ?? (() => []), connections: connectionHost });
      const commitments = new Commitments(store, this.now, options.routinesEnabled);
      const changed = () => this.invalidate(store);
      const enabled = () => this.admitted && ticket === this.generation;
      const jobs = new AgentJobs({ store, catalog, sources, routinesEnabled: options.routinesEnabled, enabled, now: this.now });
      this.jobs = jobs;
      const participation = new AgentParticipation({
        store,
        sessions: options.sessions,
        enabled,
        now: this.now,
        changed,
        wakeCoordinator: () => this.coordinator?.wake(),
      });
      this.participation = participation;
      const workers = this.workers = new AgentWorkers({ store, env, catalog, changed, registryDir: options.registryDir,
        projects: options.projects ?? (() => []), ompPath: options.ompPath, now: this.now,
        probe: options.probe, broker: options.broker, turn: options.turn });
      const schedules = new AgentSchedules({ store, now: this.now, routines: options.routines,
        routinesEnabled: options.routinesEnabled, sources });
      const peers = this.peers = new AgentPeers({ store, hostId: options.hostId, env, now: this.now, enabled,
        changed: () => {
          this.publishStops();
          changed();
        },
        peerCredentials: options.peerCredentials, permits: (itemId) => schedules.permits(itemId),
        runtime: { registryDir: options.registryDir, ompPath: options.ompPath, catalog, probe: options.probe,
          broker: options.broker, turn: options.turn } });
      const runtime = new AgentRuntime({ store, sources, catalog, commitments, now: this.now,
        registryDir: options.registryDir, ompPath: options.ompPath, probe: options.probe,
        broker: options.broker, turn: options.turn, enabled,
        workerApproval: (run, grant, text) => workers.approval(run, grant, text),
        delegate: (run, grant, text, signal, claim) => grant.source === "worker"
          ? workers.invoke(run, grant, text, signal, claim) : peers.invoke(run, grant, text, signal),
        routinesEnabled: options.routinesEnabled, permits: (itemId) => schedules.permits(itemId) });
      const coordinator = new AgentCoordinator({ store, now: this.now, routinesEnabled: options.routinesEnabled,
        isPrivateSession: options.isPrivateSession,
        changed,
        stopsChanged: () => this.publishStops(),
        pollAlerts: () => this.pollAlerts(),
        onExchangeReady: (execId) => void this.participation?.onExchangeReady(execId),
        read: (agentId, grantId, signal) => runtime.read(agentId, grantId, signal),
        schedule: (now) => schedules.tick(now),
        permits: (itemId) => schedules.permits(itemId),
        run: async (execution, signal) => {
          try { return await runtime.run(execution, signal); }
          catch (error) {
            if (error instanceof BudgetDenied) throw new KnownAgentFailure("Agent spending allowance exhausted");
            throw error;
          }
        },
      });
      await coordinator.reconcile();
      if (ticket !== this.generation) { await coordinator.dispose(); return; }
      // Purge any session participation records belonging to sessions deleted or marked Private
      // while Persistent Agents was disabled (without ever opening storage while disabled).
      if (options.isPrivateSession) {
        const storedSessions = store.db.prepare(`
          SELECT DISTINCT sessionId FROM agent_participants
          UNION SELECT DISTINCT sessionId FROM agent_exchanges
        `).all().map((r) => String(r.sessionId));
        for (const sid of storedSessions) {
          if (options.isPrivateSession(sid)) {
            participation.purgeSession(sid);
          }
        }
      }
      this.catalog = catalog;
      this.sources = sources;
      this.schedules = schedules;
      this.commitments = commitments;
      this.channels = new AgentChannels({ store, env, now: this.now, enabled, changed,
        accept: (event) => coordinator.accept(event), runtime: { registryDir: options.registryDir, ompPath: options.ompPath,
          catalog, probe: options.probe, broker: options.broker, turn: options.turn } });
      this.coordinator = coordinator;
      this.status = { ...this.status, isolation: "verified", reason: null };
    } catch {
      if (ticket !== this.generation) return;
      await this.peers?.dispose();
      await this.workers?.dispose();
      this.peers = undefined;
      this.workers = undefined;
      if (ticket !== this.generation) return;
      this.status = { ...this.status, isolation: "blocked", reason: "Agent isolation or model configuration could not be verified" };
    }
    // Include any persisted peer cancellations in the initial ready broadcast.
    this.status.pendingStops = this.peers?.pendingStops() ?? 0;
    this.admitted = true;
    this.coordinator?.start();
    this.peers?.start();
    this.channels?.start();
    options.onStatus();
  }

  private owner(actor: Actor): AgentStore {
    if (actor.kind !== "operator" || !actor.id) throw new Error("Authenticated operator required");
    if (!this.admitted || !this.store) throw new Error(this.status.reason ?? "Agent owner not ready");
    return this.store;
  }

  private preview(sessionId: string) {
    const source = this.options.promotionSource?.(sessionId);
    if (!source || this.options.isPrivateSession?.(sessionId) !== false) throw new Error("Private or missing session");
    try { return promotionEntries(source.root, source.lineage, sessionId); }
    catch { throw new Error("Session cannot be previewed"); }
  }

  async refreshModels(): Promise<void> {
    if (!this.admitted || !this.catalog || !this.store) return;
    const ticket = this.generation;
    const store = this.store;
    const changed = await this.catalog.refreshOmp().catch(() => false);
    if (!changed || !this.admitted || this.store !== store || this.generation !== ticket) return;
    this.jobs?.clearReviews();
    this.invalidate(store);
  }

  onSessionFrame(tabId: string, frame: RpcFrame): void {
    if (!this.admitted) return;
    this.participation?.onFrame(tabId, frame);
  }

  onAdmittedClientPrompt(sessionId: string, tabId: string, message: string, cmdId: string | null): void {
    if (!this.admitted) return;
    this.participation?.onAdmittedClientPrompt(sessionId, tabId, message, cmdId);
  }

  onSessionExit(tabId: string, reason = "exit"): void {
    if (!this.admitted) return;
    this.participation?.onTabExit(tabId, reason);
  }

  endSessionParticipation(sessionId: string, reason: string): void {
    if (!this.admitted) return;
    this.participation?.endSession(sessionId, reason);
  }

  purgeSessionParticipation(sessionId: string): void {
    if (!this.admitted) return;
    this.participation?.purgeSession(sessionId);
  }

  query(actor: Actor, q: AgentQuery): AgentPage {
    const store = this.owner(actor);
    const query = parseAgentQuery(q);
    // Reject participation reads on private or missing sessions
    if ((query.page === "participants" || query.page === "exchanges") && this.options.isPrivateSession?.(query.sessionId) === true) {
      this.participation?.purgeSession(query.sessionId);
      throw new Error("Private or missing session");
    }
    const page = store.snapshot(actor, query);
    if ("promotionSessionId" in query && query.promotionSessionId) {
      if (query.page !== "importPreview") throw new Error("Invalid preview request");
      page.promotion = this.preview(query.promotionSessionId);
    }
    if (query.page === "importPreview" && !("promotionSessionId" in query && query.promotionSessionId)) {
      page.importPreview = this.imports?.preview(actor);
    }
    const referencedIds = new Set<string>();
    for (const a of page.agents) {
      if (a.modelId) referencedIds.add(a.modelId);
    }
    page.models = this.catalog?.availableForPage(referencedIds) ?? [];
    page.ompModelCount = this.catalog?.ompCount() ?? 0;
    if (query.page === "agent" || query.page === "roster" || query.page === "catalog" || query.page === "connections") {
      page.resources = [
        ...this.sources?.list() ?? [], ...this.workers?.list() ?? [], ...this.peers?.list() ?? [],
      ];
    }
    if (query.page === "connections" && page.connections && this.ownerConnections) {
      page.connections = this.ownerConnections.enrichConnections(page.connections);
    }
    if (query.page === "agent" && query.ref) page.workers = this.workers?.details(query.ref.agentId) ?? [];
    if (query.page === "agent") page.failedBindings = this.channels?.failedBindings(page.bindings) ?? [];
    if (query.page === "context") {
      if (!this.participation) throw new Error("Session participation unavailable");
      page.contextPreview = this.participation.preview(query.ref, query.sessionId, query.scope, query.knowledgeIds ?? []);
    }
    if (query.page === "jobReview") {
      if (!this.jobs) throw new Error("Job review unavailable");
      page.jobReview = this.jobs.review(actor, query.ref.agentId, query.installId);
    }
    return page;
  }

  async submit(actor: Actor, cmd: Command): Promise<Receipt> {
    const store = this.owner(actor);
    const ticket = this.generation;
    const isStillAdmitted = () => this.admitted && this.store === store && this.generation === ticket;
    const command = parseAgentCommand(cmd);
    const previous = store.previous(actor, command);
    if (previous) return previous;
    const { intent } = command;
    const blocked = (reason: string): Receipt => store.reject(actor, command, this.now(), reason);
    if ((command.target && command.target.hostId !== this.options.hostId) ||
        (command.expectedHostId && command.expectedHostId !== this.options.hostId)) return blocked("Wrong home host");
    if (intent.kind === "send" && intent.originSessionId && this.options.isPrivateSession?.(intent.originSessionId) !== false) {
      return blocked("Cannot attach to a Private or missing session");
    }
    if (intent.kind === "setPrimary" && intent.ref && intent.ref.hostId !== this.options.hostId && !this.options.isJoined?.(intent.ref.hostId)) {
      return blocked("Primary must be available on a directly joined owner");
    }
    if (intent.kind === "promote" && this.options.isPrivateSession?.(intent.sessionId) !== false) {
      return blocked("Private or missing session");
    }
    if (intent.kind === "create") {
      const modelError = this.catalog?.validateSelection(intent.modelId, intent.thinkingLevel ?? null);
      if (modelError) return blocked(modelError);
    } else if (intent.kind === "edit" && (intent.patch.modelId !== undefined || intent.patch.thinkingLevel !== undefined)) {
      const targetId = command.target?.agentId;
      const existing = targetId
        ? store.db.prepare("SELECT modelId,thinkingLevel FROM agents WHERE id=?").get(targetId)
        : undefined;
      const existingModelId = existing && typeof existing.modelId === "string" ? existing.modelId : null;
      const existingThinking = existing && typeof existing.thinkingLevel === "string" ? existing.thinkingLevel : null;
      const nextModelId = intent.patch.modelId !== undefined ? intent.patch.modelId : existingModelId;
      const nextThinking = intent.patch.thinkingLevel !== undefined
        ? intent.patch.thinkingLevel
        : intent.patch.modelId === null
          ? null
          : existingThinking;
      const modelError = this.catalog?.validateSelection(nextModelId, nextThinking);
      if (modelError) return blocked(modelError);
    }
    if (intent.kind === "manageSchedule" && !this.options.routinesEnabled() &&
        !["stop", "pause", "delete", "unlink"].includes(intent.action)) return blocked("Routines disabled");
    if (this.status.isolation !== "verified" && (intent.kind === "send" || intent.kind === "startTopic" ||
        intent.kind === "resume" || intent.kind === "decide" || intent.kind === "manageItem" ||
        intent.kind === "draftTemplate" || intent.kind === "consult" || intent.kind === "invite" ||
        (intent.kind === "job" && (intent.action === "trial" || intent.action === "activate")) ||
        (intent.kind === "participant" && (intent.action === "ask" || intent.action === "revise")) ||
        (intent.kind === "exchange" && intent.action === "share") ||
        (intent.kind === "manageSchedule" && !["pause", "stop", "delete"].includes(intent.action)))) {
      return blocked(this.status.reason ?? "Execution unavailable");
    }
    if (intent.kind === "grant" && intent.grant.effect !== "deny") {
      const grant = intent.grant;
      const resource = this.query(actor, { page: "roster" }).resources.find((r) => r.id === grant.resourceId && r.source === grant.source);
      if (!resource || grant.verb !== (resource.verb ?? "read") || grant.fields.length === 0 ||
          !grant.fields.every((f) => resource.fields.includes(f)) || grant.recipientId ||
          (grant.source === "peer" ? !this.peers?.allows(grant) : grant.peer !== undefined) ||
          (grant.source === "worker" && (grant.fields.length !== 1 || grant.verb !== "delegate"))) {
        return blocked("Resource or capability unavailable");
      }
    }
    if (intent.kind === "stopWorker" && command.target) {
      const agentId = command.target.agentId;
      if (!this.workers?.details(agentId).some((w) => w.id === intent.workerId)) return blocked("Worker unavailable");
      const revision = store.db.prepare("SELECT revision FROM agents WHERE id=?").get(agentId)?.revision;
      if (command.expectedRevision !== revision) return blocked("Worker scope changed");
      await this.workers.stop(intent.workerId);
      return this.owner(actor).prepared(actor, command, this.now(), () => ({ id: intent.workerId, status: "accepted",
        revision: command.expectedRevision, itemId: null, reason: null }));
    }
    if (intent.kind === "reconnectTelegram" && command.target) {
      const { bindingId } = intent;
      if (!this.channels?.reconnect(command.target.agentId, bindingId, command.expectedRevision)) {
        return blocked("Channel unavailable or binding changed");
      }
      const receipt = store.prepared(actor, command, this.now(), () => ({ id: bindingId, status: "accepted",
        revision: command.expectedRevision, itemId: null, reason: null }));
      this.invalidate(store);
      return receipt;
    }
    if (intent.kind === "manageBinding" && !this.channels && ["connect", "rotate"].includes(intent.action)) {
      return blocked("Channel owner unavailable");
    }
    if (intent.kind === "configureConnection") {
      if (!this.ownerConnections) return blocked("Connection host unavailable");
      const conn = this.ownerConnections;
      if (intent.action === "test") {
        try {
          const tested = await conn.testConnection(intent.id, this.lifetime?.signal ?? AbortSignal.timeout(10_000));
          if (!isStillAdmitted()) throw new Error("Agent owner disabled");
          return {
            id: intent.id,
            revision: command.expectedRevision,
            status: tested.ok ? "accepted" : "blocked",
            itemId: null,
            reason: tested.detail,
          };
        } catch (err) {
          if (!isStillAdmitted()) throw new Error("Agent owner disabled", { cause: err });
          return blocked(err instanceof Error ? err.message : "Connection test failed");
        }
      }
      try {
        const res = store.prepared(actor, command, this.now(), () => {
          if (intent.action === "save") {
            const saved = conn.saveConnection(intent.id, intent.descriptor!, command.expectedRevision);
            return { id: saved.id, revision: saved.revision, status: "accepted", itemId: null, reason: null };
          }
          const revoked = conn.revokeConnection(intent.id, command.expectedRevision);
          return { id: revoked.id, revision: revoked.revision, status: "accepted", itemId: null, reason: null };
        });
        if (res.status === "accepted" && isStillAdmitted()) {
          this.jobs?.clearReviews();
          this.invalidate(store);
        }
        return res;
      } catch (err) {
        if (!isStillAdmitted()) throw new Error("Agent owner disabled", { cause: err });
        return blocked(err instanceof Error ? err.message : "Connection update failed");
      }
    }
    if (intent.kind === "prepareJob" || intent.kind === "job" || intent.kind === "draftTemplate") {
      if (!this.jobs) return blocked("Job manager unavailable");
      const receipt = await this.jobs.submit(actor, command);
      if (!isStillAdmitted()) throw new Error("Agent owner disabled");
      if (receipt.status === "accepted") {
        this.invalidate(store);
        this.coordinator?.wake();
      }
      return receipt;
    }
    if (intent.kind === "consult" || intent.kind === "invite" || intent.kind === "participant" ||
        intent.kind === "exchange" || intent.kind === "humanTurn") {
      if (!this.participation) return blocked("Session participation unavailable");
      const receipt = await this.participation.submit(actor, command);
      if (!isStillAdmitted()) throw new Error("Agent owner disabled");
      return receipt;
    }
    const receipt = (intent.kind === "previewImport" || intent.kind === "confirmImport") && this.imports
      ? this.imports.submit(actor, command)
      : intent.kind === "promote" ? promote(store, actor, command, this.preview(intent.sessionId), this.now())
      : intent.kind === "manageSchedule" && this.schedules
      ? await this.schedules.submit(actor, command)
      : (intent.kind === "send" || intent.kind === "decide" ||
          (intent.kind === "manageItem" && intent.action === "assign")) && this.commitments
        ? this.commitments.submit(actor, command)
        : store.apply(actor, command, this.now());
    if (receipt.status === "accepted" && this.store === store) {
      this.invalidate(store);
      this.channels?.changed();
      if (intent.kind === "manageBinding" && this.channels) {
        if (intent.binding.kind === "alerts" && (intent.action === "connect" || intent.action === "rotate")) {
          // Return the single-use code once, never persist it in the receipt or history.
          return { ...receipt, reason: this.channels.pair(receipt.id) };
        }
      }
      if (this.coordinator && (intent.kind === "stop" || intent.kind === "stopAll" || intent.kind === "archive")) {
        await this.coordinator.cancel(command.target);
        await this.peers?.cancel(command.target?.agentId ?? null);
      }
      if (this.admitted) this.coordinator?.wake();
    }
    return receipt;
  }

  routinesChanged(): void {
    if (!this.admitted) return;
    if (!this.options.routinesEnabled()) this.schedules?.tick(this.now());
    this.coordinator?.wake();
  }

  /**
   * The read-only identity roster behind `omp-ui_agents_list`: projected down
   * to the tool's fields — never memory, messages, grants, outputs, or
   * bindings. Rides the existing roster query; no new query page.
   */
  listForAgentTool(args: { agentId?: string }): AgentToolListEntry[] {
    const page = this.query(operator, { page: "roster" });
    const entries = page.agents
      .filter((agent) => args.agentId === undefined || agent.agentId === args.agentId)
      .map((agent): AgentToolListEntry => ({
        agentId: agent.agentId,
        name: agent.name,
        purpose: agent.purpose,
        instructions: agent.instructions,
        avatar: agent.avatar,
        modelId: agent.modelId,
        thinkingLevel: agent.thinkingLevel ?? null,
        timeZone: agent.timeZone,
        revision: agent.revision,
        state: agent.state,
      }));
    if (args.agentId !== undefined && entries.length === 0) {
      throw new Error("Agent not found");
    }
    return entries;
  }

  /**
   * The fenced identity edit behind `omp-ui_agents_update`. Rides the store's
   * own operator path (`edit` intent, `expectedRevision` lock, `scanSecrets`,
   * epoch invalidation); what it adds around the store is the field
   * whitelist, the forced pause on any behavioral change, and one activity
   * row so the audit trail distinguishes a session tool edit from a UI edit.
   */
  async updateForAgentTool(args: AgentToolUpdateArgs): Promise<AgentToolUpdateOutcome> {
    if (!this.admitted || !this.store) {
      return { ok: false, error: this.status.reason ?? "Agent owner not ready" };
    }
    const store = this.store;
    const row = store.db
      .prepare("SELECT revision,state FROM agents WHERE id=? AND hostId=?")
      .get(args.agentId, this.options.hostId) as { revision: number; state: string } | undefined;
    if (!row) return { ok: false, error: "Agent not found" };
    if (row.state === "archived") return { ok: false, error: "Archived" };
    const patch: Partial<AgentSettings> = {};
    if (args.name !== undefined) patch.name = args.name;
    if (args.avatar !== undefined) patch.avatar = args.avatar;
    if (args.purpose !== undefined) patch.purpose = args.purpose;
    if (args.instructions !== undefined) patch.instructions = args.instructions;
    if (args.modelId !== undefined) patch.modelId = args.modelId;
    if (args.thinkingLevel !== undefined) patch.thinkingLevel = args.thinkingLevel;
    if (args.timeZone !== undefined) patch.timeZone = args.timeZone;
    if (Object.keys(patch).length === 0) {
      return { ok: false, error: "No editable identity field was sent" };
    }
    const behavioral = Object.keys(patch).some((key) => key !== "name" && key !== "avatar");
    const editReceipt = await this.submit(operator, {
      requestId: randomUUID(),
      target: { hostId: this.options.hostId, agentId: args.agentId },
      expectedRevision: args.expectedRevision,
      intent: { kind: "edit", patch },
    });
    if (editReceipt.status === "blocked") {
      return { ok: false, error: editReceipt.reason ?? "Edit blocked" };
    }
    if (editReceipt.status === "conflict") {
      return { ok: false, error: `Revision conflict: the agent is at revision ${editReceipt.revision}; re-list and retry only if the user confirms.` };
    }
    if (editReceipt.status !== "accepted") {
      return { ok: false, error: `Edit did not apply (${editReceipt.status}).` };
    }
    // Keep the audit trail distinguishable from a UI edit: the store already
    // wrote its own "edit" row; this marks the session-tool origin.
    activity(store.db, args.agentId, this.now(), "agentTool:edit");
    if (behavioral && row.state === "active") {
      const pauseReceipt = await this.submit(operator, {
        requestId: randomUUID(),
        target: { hostId: this.options.hostId, agentId: args.agentId },
        expectedRevision: editReceipt.revision,
        intent: { kind: "pause" },
      });
      if (pauseReceipt.status !== "accepted") {
        // The edit landed but the forced pause did not: report honestly
        // instead of claiming a pause that never happened.
        return {
          ok: true,
          agentId: args.agentId,
          name: args.name,
          revision: editReceipt.revision,
          state: "active",
          forcedPause: false,
        };
      }
    }
    // Same owner predicate as the pre-edit read: a foreign id from another
    // host must never report another host's row.
    const after = store.db
      .prepare("SELECT revision,state FROM agents WHERE id=? AND hostId=?")
      .get(args.agentId, this.options.hostId) as
      | { revision: number; state: string }
      | undefined;
    return {
      ok: true,
      agentId: args.agentId,
      name: args.name,
      revision: after?.revision ?? editReceipt.revision,
      state: after?.state === "active" ? "active" : "paused",
      forcedPause: behavioral && row.state === "active",
    };
  }

  stopAll(): Promise<Receipt> {
    return this.submit(operator, { requestId: randomUUID(), target: null, expectedRevision: 0, intent: { kind: "stopAll" } });
  }

  private async close(disable: boolean): Promise<void> {
    const store = this.store;
    if (!store) return;
    try {
      if (disable) {
        store.apply(operator, { requestId: randomUUID(), target: null, expectedRevision: 0, intent: { kind: "stopAll" } }, this.now());
        this.options.onChange(this.options.hostId, store.sequence());
        await this.coordinator?.cancel(null);
        await this.peers?.cancel(null);
      }
    } finally {
      this.participation?.dispose();
      this.participation = undefined;
      this.jobs?.clearReviews();
      this.jobs = undefined;
      await this.activeConnections?.dispose();
      this.activeConnections = undefined;
      this.ownerConnections = undefined;
      await this.channels?.dispose();
      this.channels = undefined;
      this.imports = undefined;
      await this.coordinator?.dispose();
      await this.workers?.dispose();
      await this.peers?.dispose();
      this.status.pendingStops = this.peers?.pendingStops() ?? 0;
      this.workers = undefined;
      this.peers = undefined;
      this.coordinator = undefined;
      this.schedules = undefined;
      this.commitments = undefined;
      this.sources = undefined;
      store.close();
      this.store = undefined;
      this.catalog = undefined;
      this.lifetime = undefined;
    }
  }

  dispose(): Promise<void> {
    if (this.disposed) return this.transition;
    this.disposed = true;
    this.admitted = false;
    this.generation++;
    this.lifetime?.abort();
    this.transition = this.transition.then(() => this.close(false));
    return this.transition;
  }
}
