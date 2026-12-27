import { randomUUID } from "node:crypto";
import * as os from "node:os";
import { z } from "zod";
import {
  assertNicknameUnique,
  CH,
  defaultNickname,
  EMPTY_SWARM_ROLE_MODELS,
  FLEET_MEMBER_TERMINAL_DATA,
  FLEET_MEMBER_TERMINAL_EXIT,
  FLEET_PEER_TOKEN_PREFIX,
  normalizeInstanceUrl,
  isObject,
  parseAgentCommand,
  parseAgentQuery,
  parseGlobalMcpDisabled,
  parseSwarmRoleModels,
  REMOTE_PROXY_CHANNELS,
  REMOTE_TAB_EVENTS,
  SWARM_WORKER_TOOL_CALL_EVENT,
  validateNickname,
  validateTlsFingerprint,
  type BackendState,
  type FleetReturnInviteOffer,
  type InstanceIdentity,
  type ProjectGroup,
  type PeerCredentialRef,
  type RedeemedFleetCredential,
  type RemoteInstanceInput,
  type RemoteInstancePatch,
  type RemoteInstanceRecord,
  type RemoteInstanceStatus,
  type RemoteInstanceStore,
  type RemoteInstanceSummary,
  type RemoteInstanceTlsHint,
  type RemoteInstanceTlsProbeResult,
  type SessionSummary,
  type SwarmRoleModels,
  type SwarmWorkerToolCallPayload,
} from "@omp-ui/core";
import {
  connectInstanceClient,
  currentRemoteAuth,
  InstanceConnectError,
  probeTlsCertificate,
  redeemFleetPairingCode,
  REMOTE_CLOSE_REVOKED,
  signInForCredential,
  type InstanceClient,
} from "@omp-ui/server";
import { connectHost, HostRetry, hostRequest, identifyHost } from "@omp-ui/server/host-connection";

// Main-process client side of remote instances (issue #416): one ws client per joined
// omp-ui, the credential held here and never handed to a renderer, the remote's own
// `projects` and favorite model list (issue #440) projected into local state as
// `remoteInstances[i].projects` / `.modelFavorites`, and tab-scoped traffic routed by
// tabId → instance (remote-route.ts). Mirrors RemoteServerManager's shape: packages/server
// owns the transport, this class owns the per-instance state machine the renderer renders.

export interface RemoteInstanceManagerDeps {
  store: RemoteInstanceStore;
  /** This app's own identity; a remote answering with it is `self`. */
  localInstanceId: () => string;
  /** Local label presented during one-time Fleet pairing redemption; defaults to os.hostname(). */
  localLabel?: () => string;
  localVersion: string;
  /** Mirrors a remote tab event into local sinks unchanged (MainBackend.send). */
  send: (channel: string, args: unknown[]) => void;
  /** Delivers to this app's Electron window(s) only, never into sinks (#498):
   *  a converted event must not re-enter a socket relay and loop on a mutual join. */
  sendToRenderers: (channel: string, args: unknown[]) => void;
  /** Rebuilds and fans out BackendState (MainBackend.broadcast). */
  broadcast: () => Promise<void>;
  /** A member's own fleet terminal event (issue #991); converted locally, never mirrored into sinks. */
  onMemberTerminalEvent?: (instanceId: string, channel: string, args: unknown[]) => void;
  /** A remote swarm worker invoked a board tool (`swarm:workerToolCall`, Phase 8); routed directly to SwarmManager, never mirrored into sinks. */
  onSwarmWorkerToolCall?: (instanceId: string, payload: SwarmWorkerToolCallPayload) => void;
  /** Fired whenever a remote instance's connection status transitions (Phase 8). */
  onInstanceStatusChanged?: (instanceId: string, status: RemoteInstanceStatus) => void;
  /** Optional return invite factory used when pairing with `mutualJoin: true`. */
  createReturnInvite?: () => FleetReturnInviteOffer | null;
  /** Returns whether local controller has Persistent Agents enabled (blocks remote forwarding when false). */
  persistentAgentsEnabled?: () => boolean;
  /** This controller's own agent hostId (to reject ambiguous remote routes claiming the same ID). */
  localHostId?: () => string;
  /** Test seams. */
  connect?: typeof connectInstanceClient;
  signIn?: typeof signInForCredential;
  redeemPair?: typeof redeemFleetPairingCode;
  probeTls?: typeof probeTlsCertificate;
  setTimer?: (fn: () => void, ms: number) => NodeJS.Timeout;
  clearTimer?: (timer: NodeJS.Timeout) => void;
}

type AgentAvailability = Pick<RemoteInstanceSummary, "persistentAgentsEnabled" | "agentsProtocol" | "agentFeatures">;

// Strip extra fields rather than publishing an untrusted object in BackendState.
const agentFeatures = z.object({
  hostId: z.uuid(),
  isolation: z.enum(["checking", "verified", "blocked"]),
  reason: z.string().max(1024).nullable(),
  override: z.boolean().nullable(),
  pendingStops: z.int().nonnegative(),
  workspaceVersion: z.literal(1).optional(),
});

/** A joined socket that has not answered state:get this long is a zombie: refresh settles it as lost. */
const REFRESH_STATE_TIMEOUT_MS = 5_000;

const CREDENTIAL_UNREADABLE = "stored credential could not be read";
const CREDENTIAL_REJECTED = "credential rejected — sign in again";
const TLS_FINGERPRINT_CHANGED = "certificate fingerprint changed — re-verify in Edit";
const CONNECTION_LOST = "connection lost";
const REMOTE_TOO_OLD = "remote omp-ui is older than this app and cannot be joined";
interface Entry {
  record: RemoteInstanceRecord;
  status: RemoteInstanceStatus;
  error: string | null;
  tlsHint: RemoteInstanceTlsHint | null;
  version: string | null;
  client: InstanceClient | null;
  /** The direct socket identity, never a renderer-supplied ID or a Fleet peer credential. */
  operatorHostId: string | null;
  pairedHostId: string | null;
  agents: AgentAvailability;
  agentEpoch: number;
  /** The remote's own registry groups, kept dimmed across a loss so tabs stay mounted. */
  projects: ProjectGroup[];
  /** Ephemeral fleet sessions on the remote host (never merged into `projects`). */
  ephemeralSessions: SessionSummary[];
  /** The remote's own favorite model list (issue #440), kept across a loss like projects. */
  modelFavorites: string[];
  /** Whether Settings → Routines is enabled on the remote host (issue #1306). */
  routinesEnabled: boolean;
  /** Whether experimental /swarm orchestration is enabled on the remote host (ADR-0103). */
  swarmEnabled: boolean;
  /** Per-role default model selectors for /swarm on the remote host. */
  swarmModels: SwarmRoleModels;
  /** Globally disabled MCP server names on the remote host (issue #1567). */
  mcpDisabled: string[];
  /** Host-global host-tool switches on the remote host (omitted by older peers). */
  renderUiAgentAccess?: boolean;
  renderHtmlAgentAccess?: boolean;
  sessionToolsAgentAccess?: boolean;
  projectToolsAgentAccess?: boolean;
  /** Compact swarm summaries owned by the remote host (ADR-0103). */
  swarms: BackendState["swarms"];
  tabIds: Set<string>;
  /** Tab ids returned by proxied `session:spawn` before `state:changed` adopts them (#1636). */
  provisionalTabIds: Set<string>;
  retry: HostRetry;
  generation: number;
}

function agentOwner(entry: Entry): string | null {
  const { operatorHostId, agents } = entry;
  return entry.status === "joined" && entry.client !== null && agents.persistentAgentsEnabled &&
    agents.agentsProtocol === 1 && agents.agentFeatures?.hostId === operatorHostId ? operatorHostId : null;
}

/** Partial events preserve omitted fields. A full state without a protocol withdraws support. */
function adoptAgents(entry: Entry, state: Partial<BackendState>, full: boolean): boolean {
  if (!entry.operatorHostId) return false;
  if (!full && !("persistentAgentsEnabled" in state || "agentsProtocol" in state || "agentFeatures" in state)) return false;
  const before = entry.agents;
  const enabled = full || "persistentAgentsEnabled" in state ? state.persistentAgentsEnabled : before.persistentAgentsEnabled;
  const features = full || "agentFeatures" in state
    ? agentFeatures.safeParse(state.agentFeatures).data
    : enabled === false ? undefined : before.agentFeatures;
  const protocol = full || "agentsProtocol" in state ? state.agentsProtocol : before.agentsProtocol;
  const next: AgentAvailability = {};
  if (typeof enabled === "boolean") next.persistentAgentsEnabled = enabled;
  if (features?.hostId === entry.operatorHostId) {
    const clean: AgentAvailability["agentFeatures"] = {
      hostId: features.hostId,
      isolation: features.isolation,
      reason: features.reason,
      override: features.override,
      pendingStops: features.pendingStops,
      ...(enabled === true && protocol === 1 && features.workspaceVersion === 1 ? { workspaceVersion: 1 as const } : {}),
    };
    next.agentFeatures = clean;
    if (enabled === true && protocol === 1 && features.isolation !== "checking") next.agentsProtocol = 1;
  }
  if (before.agentsProtocol && !next.agentsProtocol) entry.agentEpoch++;
  entry.agents = next;
  return true;
}

export class RemoteInstanceManager {
  /** Insertion order is store order, which is also the `ownerOf` tie-break order. */
  readonly #entries = new Map<string, Entry>();
  /** Which instance each client last viewed a tab of, so a switch away can clear it there. */
  readonly #lastInstanceByClient = new Map<string, string>();
  /** Tab ids already reported as claimed by two instances; each is warned once. */
  readonly #warnedDuplicates = new Set<string>();
  #stopped = false;

  readonly #connect: typeof connectInstanceClient;
  readonly #signIn: typeof signInForCredential;
  readonly #redeemPair: typeof redeemFleetPairingCode;
  readonly #probeTls: typeof probeTlsCertificate;
  readonly #setTimer: NonNullable<RemoteInstanceManagerDeps["setTimer"]>;
  readonly #clearTimer: NonNullable<RemoteInstanceManagerDeps["clearTimer"]>;

  constructor(private readonly deps: RemoteInstanceManagerDeps) {
    this.#connect = deps.connect ?? connectInstanceClient;
    this.#signIn = deps.signIn ?? signInForCredential;
    this.#redeemPair = deps.redeemPair ?? redeemFleetPairingCode;
    this.#probeTls = deps.probeTls ?? probeTlsCertificate;
    this.#setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.#clearTimer = deps.clearTimer ?? ((timer) => clearTimeout(timer));
    for (const record of deps.store.list()) this.#entries.set(record.id, this.#newEntry(record));
  }

  /** Only directly authenticated pinned Fleet joins qualify. No search through
   * snapshots, shared login fallback or credential exposure in summaries. */
  readonly peerCredentials = (localId: string, ref: PeerCredentialRef): string | null => {
    const entry = this.#entries.get(ref.credentialRef);
    // An outage on the human-facing socket isn't a revocation. The machine
    // reconnect independently verifies the same host and pin before any send.
    if (this.#stopped || !entry || entry.pairedHostId !== ref.hostId || localId !== this.deps.localInstanceId() ||
        (entry.status !== "joined" && entry.status !== "unreachable" && entry.status !== "connecting")) return null;
    return this.deps.store.pairedCredential(localId, ref, false);
  };

  /** Dials every stored record. Called once from index.ts after the embedded server starts. */
  start(): void {
    for (const entry of this.#entries.values()) void this.#dial(entry);
  }

  summaries(): RemoteInstanceSummary[] {
    const out: RemoteInstanceSummary[] = [];
    for (const e of this.#entries.values()) {
      out.push({
        id: e.record.id,
        nickname: e.record.nickname,
        url: e.record.url,
        status: e.status,
        tlsFingerprint: e.record.tlsFingerprint ?? null,
        ...(e.tlsHint !== null ? { tlsHint: e.tlsHint } : {}),
        error: e.error,
        version: e.version,
        projects: e.projects,
        ephemeralSessions: e.ephemeralSessions,
        modelFavorites: e.modelFavorites,
        routinesEnabled: e.routinesEnabled,
        ...e.agents,
        swarmEnabled: e.swarmEnabled,
        swarmModels: e.swarmModels,
        mcpDisabled: e.mcpDisabled,
        ...(e.renderUiAgentAccess !== undefined ? { renderUiAgentAccess: e.renderUiAgentAccess } : {}),
        ...(e.renderHtmlAgentAccess !== undefined ? { renderHtmlAgentAccess: e.renderHtmlAgentAccess } : {}),
        ...(e.sessionToolsAgentAccess !== undefined ? { sessionToolsAgentAccess: e.sessionToolsAgentAccess } : {}),
        ...(e.projectToolsAgentAccess !== undefined ? { projectToolsAgentAccess: e.projectToolsAgentAccess } : {}),
        swarms: e.swarms,
        ...(e.provisionalTabIds.size > 0 ? { provisionalTabIds: [...e.provisionalTabIds] } : {}),
      });
    }
    return out;
  }

  /**
   * The instance whose registry owns `tabId`, or null for a local tab. A tab of an unreachable
   * instance still resolves to it: the request must fail as "not joined", not as a local
   * unknown tab. Two instances claiming one id resolve to the first joined, else the first.
   */
  ownerOf(tabId: string): string | null {
    let fallback: string | null = null;
    for (const e of this.#entries.values()) {
      if (!e.tabIds.has(tabId) && !e.provisionalTabIds.has(tabId)) continue;
      if (e.status === "joined") return e.record.id;
      fallback ??= e.record.id;
    }
    return fallback;
  }

  /** Primary references use the owner's stable identity, not this app's join record ID. */
  isAgentOwner(hostId: string): boolean {
    for (const entry of this.#entries.values()) {
      if (agentOwner(entry) === hostId) return true;
    }
    return false;
  }

  /** Validates, signs in or adopts the token, stores, connects. Nothing is stored on failure. */
  async add(input: RemoteInstanceInput): Promise<void> {
    const { origin, token, pairingCode, tlsFingerprint: urlFp } = normalizeInstanceUrl(input.url);
    const rawFp = input.tlsFingerprint ?? urlFp ?? null;
    const tlsFingerprint =
      rawFp !== null && rawFp.trim() !== "" ? validateTlsFingerprint(rawFp) : null;
    const nickname =
      input.nickname.trim() === "" ? defaultNickname(origin) : validateNickname(input.nickname);
    assertNicknameUnique(nickname, this.deps.store.list(), null);
    const explicitPair = input.secret.kind === "pair" ? input.secret.value.trim() : "";
    const pairCode =
      input.secret.kind === "pair"
        ? explicitPair || pairingCode
        : pairingCode;
    let credential: string | RedeemedFleetCredential;
    if (input.secret.kind === "pair" || pairCode !== null) {
      if (!pairCode) throw new Error("pairing code is empty");
      credential = await this.#redeemPairingCredential(
        origin,
        pairCode,
        input.mutualJoin === true,
        tlsFingerprint,
      );
    } else {
      credential = await this.#credentialFor(origin, token, input.secret, tlsFingerprint);
    }
    const record: RemoteInstanceRecord = {
      id: randomUUID(),
      nickname,
      url: origin,
      addedAt: new Date().toISOString(),
      ...(tlsFingerprint !== null ? { tlsFingerprint } : {}),
    };
    this.deps.store.add(record, credential);
    const entry = this.#newEntry(record);
    this.#entries.set(record.id, entry);
    await this.#dial(entry);
  }

  /** A nickname change is a rename in place; a url, secret, or tlsFingerprint change stores and reconnects. */
  async update(id: string, patch: RemoteInstancePatch): Promise<void> {
    const entry = this.#entry(id);
    const nickname = patch.nickname === undefined ? undefined : validateNickname(patch.nickname);
    if (nickname !== undefined) assertNicknameUnique(nickname, this.deps.store.list(), id);

    const reconnect =
      patch.url !== undefined ||
      patch.secret !== undefined ||
      patch.tlsFingerprint !== undefined;
    let url: string | undefined;
    let credential: string | RedeemedFleetCredential | undefined;
    let tlsFingerprint: string | null | undefined;
    if (reconnect) {
      const { origin, token, pairingCode, tlsFingerprint: urlFp } = normalizeInstanceUrl(
        patch.url ?? entry.record.url,
      );
      url = origin;
      if (patch.tlsFingerprint !== undefined) {
        tlsFingerprint =
          patch.tlsFingerprint !== null && patch.tlsFingerprint.trim() !== ""
            ? validateTlsFingerprint(patch.tlsFingerprint)
            : null;
      } else if (urlFp !== null) {
        tlsFingerprint = validateTlsFingerprint(urlFp);
      }
      const effectiveFp =
        tlsFingerprint !== undefined ? tlsFingerprint : (entry.record.tlsFingerprint ?? null);
      if (patch.secret !== undefined) {
        if (patch.secret.kind === "pair") {
          const code = patch.secret.value.trim() || pairingCode;
          if (!code) throw new Error("pairing code is empty");
          credential = await this.#redeemPairingCredential(origin, code, false, effectiveFp);
        } else if (pairingCode !== null) {
          credential = await this.#redeemPairingCredential(origin, pairingCode, false, effectiveFp);
        } else {
          credential = await this.#credentialFor(origin, token, patch.secret, effectiveFp);
        }
      } else if (pairingCode !== null) {
        credential = await this.#redeemPairingCredential(origin, pairingCode, false, effectiveFp);
      } else if (token !== null) {
        credential = token;
      }
    }

    // Every check above passed: one write, then the in-memory record follows the store.
    this.deps.store.update(id, { nickname, url, credential, tlsFingerprint });
    if (credential !== undefined) entry.pairedHostId = null;
    const stored = this.deps.store.list().find((r) => r.id === id);
    if (stored) entry.record = stored;
    if (reconnect) {
      entry.retry.reset();
      await this.#dial(entry);
    } else {
      this.#set(entry, {});
    }
  }

  /** Disconnects and forgets the record with its credential. Idempotent. */
  async remove(id: string): Promise<void> {
    const entry = this.#entries.get(id);
    this.deps.store.remove(id);
    if (!entry) return;
    const prevStatus = entry.status;
    entry.retry.cancel();
    this.#detach(entry);
    this.#entries.delete(id);
    this.#forgetViewed(id);
    if (prevStatus === "joined") {
      this.deps.onInstanceStatusChanged?.(id, "unreachable");
    }
    await this.deps.broadcast();
  }

  /** Resets the backoff and dials now, from any status. */
  async reconnect(id: string): Promise<void> {
    const entry = this.#entry(id);
    entry.retry.reset();
    await this.#dial(entry);
  }

  /** Probes a remote host's TLS certificate without sending any HTTP request or credentials. */
  async probeTls(rawUrl: string): Promise<RemoteInstanceTlsProbeResult> {
    const { origin } = normalizeInstanceUrl(rawUrl);
    const parsed = new URL(origin);
    const port =
      parsed.port === ""
        ? parsed.protocol === "https:"
          ? 443
          : 80
        : Number.parseInt(parsed.port, 10);
    const probed = await this.#probeTls(parsed.hostname, port);
    return {
      origin: `https://${parsed.host}`,
      ...probed,
    };
  }

  /**
   * Re-reads the instance's owner state now. Joined: one `state:get` on the
   * live socket behind a watchdog — a dead-but-unresponsive socket settles
   * as lost (backoff redial from the base delay) instead of leaving the
   * sidebar stale forever. Any other status except `self`: resets the backoff
   * and dials, exactly like {@link reconnect}; a `self` entry holds no socket
   * and dialing it only re-detects itself.
   */
  async refresh(id: string): Promise<void> {
    const entry = this.#entry(id);
    if (entry.status === "self") return;
    const client = entry.client;
    if (entry.status !== "joined" || client === null) {
      entry.retry.reset();
      await this.#dial(entry);
      return;
    }
    const generation = entry.generation;
    const agents = entry.agents;
    let timer: NodeJS.Timeout | undefined;
    const raced = await Promise.race([
      client
        .request<BackendState>("state:get", [])
        .then((state) => ({ state, error: null }))
        .catch((err: unknown) => ({
          state: null,
          error: err instanceof Error ? err.message : String(err),
        })),
      new Promise<{ state: null; error: string }>((resolve) => {
        timer = this.#setTimer(
          () => resolve({ state: null, error: CONNECTION_LOST }),
          REFRESH_STATE_TIMEOUT_MS,
        );
      }),
    ]);
    if (timer !== undefined) this.#clearTimer(timer);
    // onClose or a concurrent dial may have replaced the socket mid-flight;
    // whichever generation owns the entry now answers for it.
    if (entry.generation !== generation || entry.client !== client) return;
    if (raced.state !== null && Array.isArray(raced.state?.projects)) {
      this.#adoptSnapshot(entry, raced.state, agents);
      this.#set(entry, {});
      return;
    }
    // The socket owns neither an answer nor a close event: take it down and
    // let the loss path arm the retry, so a late close cannot double-arm it.
    this.#detach(entry);
    this.#lost(entry, raced.error ?? "invalid remote state");
  }

  /** Forwards one allowlisted request to a joined instance. */
  request(id: string, channel: string, args: unknown[]): Promise<unknown> {
    const entry = this.#entries.get(id);
    if (!entry) return Promise.reject(new Error(`unknown instance ${id}`));
    if (entry.status !== "joined" || entry.client === null) {
      return Promise.reject(new Error(`${entry.record.nickname} is not joined`));
    }
    if (!REMOTE_PROXY_CHANNELS.has(channel)) {
      return Promise.reject(new Error(`channel ${channel} is not proxied`));
    }
    if (channel === CH.getAgents || channel === CH.commandAgent) {
      return this.#agentRequest(entry, entry.client, channel, args);
    }
    // Chats are host-local (ADR-0059): a joining instance never creates one here.
    const first = args[0];
    if (
      channel === "session:spawn" &&
      typeof first === "object" &&
      first !== null &&
      "chat" in first &&
      first.chat === true
    ) {
      return Promise.reject(new Error("chats are host-local; start one on that instance"));
    }
    const client = entry.client;
    const pending = client.request(channel, args);
    if (channel !== "session:spawn") return pending;
    return pending.then(async (result) => {
      if (entry.client === client && isObject(result) && typeof result.tabId === "string") {
        if (!entry.tabIds.has(result.tabId)) {
          entry.provisionalTabIds.add(result.tabId);
        }
        try {
          await this.deps.broadcast();
        } catch (err: unknown) {
          console.warn(
            `[remote-instances] post-spawn broadcast failed: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
      return result;
    });
  }

  async #agentRequest(entry: Entry, client: InstanceClient, channel: string, args: unknown[]): Promise<unknown> {
    const hostId = agentOwner(entry);
    if (currentRemoteAuth()?.kind === "peer") throw new Error("Authenticated operator required");
    if (this.deps.persistentAgentsEnabled && !this.deps.persistentAgentsEnabled()) {
      throw new Error("Persistent Agents is disabled on this controller");
    }
    if (!hostId) throw new Error("Agent owner unavailable on this instance");
    // Enforce unique route: reject if local host or another joined instance claims the same hostId.
    if (this.deps.localHostId?.() === hostId) throw new Error("Ambiguous agent owner route");
    let matchingEntries = 0;
    for (const other of this.#entries.values()) {
      if (agentOwner(other) === hostId) matchingEntries++;
    }
    if (matchingEntries !== 1) throw new Error("Ambiguous agent owner route");
    if (args.length !== 1) throw new Error("Invalid agent request");
    // The outer remote-instance:request codec only knows that the payload is an array.
    const payload = channel === CH.getAgents ? parseAgentQuery(args[0]) : parseAgentCommand(args[0]);
    // Enforce negotiated workspaceVersion === 1 capability for v1 Studio/Participation pages & intents.
    const needsWorkspaceV1 = "page" in payload
      ? ["catalog", "connections", "outputs", "installs", "image", "participants", "exchanges", "context", "jobReview"].includes(payload.page)
      : ["profile", "landing", "saveTemplate", "removeTemplate", "configureConnection", "prepareJob", "job", "draftTemplate",
          "saveOutput", "deleteOutput", "suppressSuggestion", "restoreSuggestions", "recordHandoff",
          "consult", "invite", "participant", "exchange", "humanTurn"].includes(payload.intent.kind);
    if (needsWorkspaceV1 && entry.agents.agentFeatures?.workspaceVersion !== 1) {
      throw new Error("Remote agent owner does not support workspace v1 actions");
    }
    const ref = "target" in payload ? payload.target : "ref" in payload ? payload.ref : undefined;
    if (ref && ref.hostId !== hostId) throw new Error("Wrong agent owner");
    const epoch = entry.agentEpoch;
    const result = await client.request(channel, [payload]);
    if (
      (this.deps.persistentAgentsEnabled && !this.deps.persistentAgentsEnabled()) ||
      entry.client !== client ||
      epoch !== entry.agentEpoch ||
      agentOwner(entry) !== hostId
    ) {
      throw new Error("Agent owner disconnected or disabled");
    }
    if (channel === CH.getAgents && (!isObject(result) || result.hostId !== hostId ||
        !Array.isArray(result.agents) || result.agents.some((row) => !isObject(row) || row.hostId !== hostId))) {
      throw new Error("Wrong agent owner in response");
    }
    return result;
  }

  /** Agent operations require request authentication; never relay them as notifications. */
  notify(id: string, channel: string, args: unknown[]): void {
    this.tryNotify(id, channel, args);
  }

  /** Like `notify`, returning true only when forwarded to an open joined instance socket. */
  tryNotify(id: string, channel: string, args: unknown[]): boolean {
    if (channel === CH.getAgents || channel === CH.commandAgent || !REMOTE_PROXY_CHANNELS.has(channel)) return false;
    const client = this.#joined(id);
    if (client === null) return false;
    client.notify(channel, args);
    return true;
  }

  /** The open socket of a joined instance, or null. */
  #joined(id: string): InstanceClient | null {
    const entry = this.#entries.get(id);
    return entry !== undefined && entry.status === "joined" ? entry.client : null;
  }

  /**
   * Mirrors a client's viewed-tab report to the owning instance (hibernation bookkeeping,
   * issue #271): the instance it moved away from hears `null`, the one it moved to hears the tab.
   * `tab:viewed` is main's own to forward — it is not on the renderer-facing proxy allowlist.
   */
  forwardViewed(clientId: string, tabId: string | null): void {
    const next = tabId === null ? null : this.ownerOf(tabId);
    const previous = this.#lastInstanceByClient.get(clientId) ?? null;
    if (previous !== null && previous !== next) {
      this.#joined(previous)?.notify("tab:viewed", [clientId, null]);
    }
    if (next !== null) this.#joined(next)?.notify("tab:viewed", [clientId, tabId]);
    if (next === null) this.#lastInstanceByClient.delete(clientId);
    else this.#lastInstanceByClient.set(clientId, next);
  }

  /** Closes every socket and cancels every retry; nothing reconnects afterwards. */
  stop(): void {
    this.#stopped = true;
    for (const entry of this.#entries.values()) {
      entry.retry.cancel();
      this.#detach(entry);
    }
  }

  #newEntry(record: RemoteInstanceRecord): Entry {
    return {
      record,
      status: "connecting",
      error: null,
      tlsHint: null,
      version: null,
      client: null,
      operatorHostId: null,
      pairedHostId: null,
      agents: {},
      agentEpoch: 0,
      projects: [],
      ephemeralSessions: [],
      modelFavorites: [],
      routinesEnabled: false,
      swarmEnabled: false,
      swarmModels: { ...EMPTY_SWARM_ROLE_MODELS },
      mcpDisabled: [],
      swarms: [],
      tabIds: new Set(),
      provisionalTabIds: new Set(),
      retry: new HostRetry(this.#setTimer, this.#clearTimer),
      generation: 0,
    };
  }

  #entry(id: string): Entry {
    const entry = this.#entries.get(id);
    if (!entry) throw new Error(`unknown instance ${id}`);
    return entry;
  }

  /**
   * The credential to store: the token itself, the `?t=` from a pasted token URL when the
   * secret field was left empty, or the session credential the remote's /login hands back.
   */
  async #redeemPairingCredential(
    origin: string,
    pairingCode: string,
    mutualJoin: boolean,
    tlsFingerprint: string | null,
  ): Promise<RedeemedFleetCredential> {
    // Fail before consuming a single-use pairing code if local credential storage is unavailable.
    if (!this.deps.store.canStore) {
      throw new Error(
        "omp-ui cannot store the credential: no OS credential store is available on this system.",
      );
    }
    const returnInvite = mutualJoin ? (this.deps.createReturnInvite?.() ?? null) : null;
    const req = {
      pairingCode,
      instanceId: this.deps.localInstanceId(),
      label: this.deps.localLabel?.() ?? os.hostname(),
      returnInvite,
    };
    const redeemed =
      tlsFingerprint !== null
        ? await this.#redeemPair(origin, req, { tlsFingerprint })
        : await this.#redeemPair(origin, req);
    return { localId: req.instanceId, receipt: redeemed };
  }

  async #credentialFor(
    origin: string,
    urlToken: string | null,
    secret: Exclude<RemoteInstanceInput["secret"], { kind: "pair" }>,
    tlsFingerprint: string | null,
  ): Promise<string> {
    const value = secret.value.trim();
    if (value === "") {
      if (urlToken !== null) return urlToken;
      throw new Error(secret.kind === "token" ? "access token is empty" : "password is empty");
    }
    if (secret.kind === "token") return value;
    return tlsFingerprint !== null
      ? this.#signIn(origin, value, { tlsFingerprint })
      : this.#signIn(origin, value);
  }

  /** Every status change goes through here so the renderer never misses one. */
  #set(
    entry: Entry,
    patch: Partial<Pick<Entry, "status" | "error" | "tlsHint" | "version">>,
  ): void {
    const prevStatus = entry.status;
    Object.assign(entry, patch);
    if (patch.status !== undefined && patch.status !== prevStatus) {
      this.deps.onInstanceStatusChanged?.(entry.record.id, entry.status);
    }
    void this.deps.broadcast().catch((err: unknown) => {
      console.warn(
        `[remote-instances] broadcast failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    });
  }

  /** Drops the socket without treating its close as a loss: the close callback checks identity. */
  #detach(entry: Entry): void {
    const client = entry.client;
    entry.client = null;
    entry.operatorHostId = null;
    entry.agents = {};
    entry.agentEpoch++;
    client?.close();
  }

  #forgetViewed(instanceId: string): void {
    for (const [clientId, id] of this.#lastInstanceByClient) {
      if (id === instanceId) this.#lastInstanceByClient.delete(clientId);
    }
  }

  /** True while this attempt is still the one the entry is waiting on. */
  #current(entry: Entry, generation: number): boolean {
    return (
      !this.#stopped &&
      this.#entries.get(entry.record.id) === entry &&
      entry.generation === generation
    );
  }

  /** One connect attempt end to end; resolves once the entry has settled on a status. Never throws. */
  async #dial(entry: Entry): Promise<void> {
    const generation = ++entry.generation;
    entry.retry.cancel();
    this.#detach(entry);
    this.#set(entry, { status: "connecting", error: null, tlsHint: null });

    const credential = this.deps.store.credential(entry.record.id);
    if (credential === null) {
      this.#set(entry, { status: "needs-sign-in", error: CREDENTIAL_UNREADABLE, tlsHint: null });
      return;
    }

    let client: InstanceClient;
    try {
      client = await connectHost({
        origin: entry.record.url, credential, tlsFingerprint: entry.record.tlsFingerprint ?? null, connect: this.#connect,
      });
    } catch (err) {
      if (!this.#current(entry, generation)) return;
      if (err instanceof InstanceConnectError) {
        if (err.failure.kind === "unauthorized") {
          this.#set(entry, { status: "needs-sign-in", error: CREDENTIAL_REJECTED, tlsHint: null });
          return;
        }
        if (err.failure.kind === "tls-mismatch") {
          this.#set(entry, {
            status: "needs-sign-in",
            error: TLS_FINGERPRINT_CHANGED,
            tlsHint: { kind: "tls-mismatch", observedFingerprint: err.failure.actual },
          });
          return;
        }
        if (err.failure.kind === "https-required") {
          this.#set(entry, {
            status: "needs-sign-in",
            error: err.failure.message,
            tlsHint: {
              kind: "https-required",
              suggestedUrl: err.failure.httpsOrigin,
              observedFingerprint: err.failure.fingerprint,
            },
          });
          return;
        }
        if (err.failure.kind === "tls-untrusted") {
          this.#set(entry, {
            status: "needs-sign-in",
            error: err.failure.message,
            tlsHint: {
              kind: "tls-untrusted",
              observedFingerprint: err.failure.fingerprint,
            },
          });
          return;
        }
      }
      this.#lost(entry, err instanceof Error ? err.message : String(err));
      return;
    }
    if (!this.#current(entry, generation)) {
      client.close();
      return;
    }

    entry.client = client;
    client.onEvent((channel, args) => {
      if (entry.client === client) this.#onEvent(entry, channel, args);
    });
    client.onClose((code) => {
      if (entry.client !== client) return;
      this.#detach(entry);
      if (code === REMOTE_CLOSE_REVOKED) {
        this.#forgetViewed(entry.record.id);
        this.#set(entry, { status: "needs-sign-in", error: CREDENTIAL_REJECTED });
        return;
      }
      this.#lost(entry, CONNECTION_LOST);
    });

    let identity: InstanceIdentity;
    try {
      identity = await identifyHost(client);
    } catch (err) {
      // A close mid-handshake rejects the request and then fires onClose, which owns that path.
      if (entry.client !== client) return;
      const message = err instanceof Error ? err.message : String(err);
      this.#detach(entry);
      if (message.startsWith("unknown channel")) {
        this.#set(entry, { status: "incompatible", error: REMOTE_TOO_OLD });
      } else {
        this.#lost(entry, message);
      }
      return;
    }
    if (entry.client !== client) return;
    if (identity.instanceId === this.deps.localInstanceId()) {
      this.#detach(entry);
      this.#set(entry, { status: "self", error: null, version: identity.version });
      return;
    }

    if (!credential.startsWith(FLEET_PEER_TOKEN_PREFIX)) entry.operatorHostId = identity.instanceId;
    else entry.pairedHostId = identity.instanceId;
    const agents = entry.agents;
    let state: BackendState;
    try {
      state = await hostRequest(client, CH.getState, []) as BackendState;
      if (!Array.isArray(state?.projects)) throw new Error("invalid remote state");
    } catch (err) {
      if (entry.client !== client) return;
      this.#detach(entry);
      this.#lost(entry, err instanceof Error ? err.message : String(err));
      return;
    }
    if (entry.client !== client) return;
    entry.provisionalTabIds.clear();
    this.#adoptSnapshot(entry, state, agents);
    this.#set(entry, { status: "joined", error: null, tlsHint: null, version: identity.version });
  }

  /** Read only the direct owner's fields, never the owner's own remoteInstances. */
  #adoptSnapshot(entry: Entry, state: BackendState, agentsAtRequest: AgentAvailability): void {
    // A newer state:changed (especially disable) wins over an in-flight snapshot.
    if (entry.agents === agentsAtRequest) adoptAgents(entry, state, true);
    this.#adopt(entry, state.projects, state.ephemeralSessions);
    entry.modelFavorites = this.#favorites(state.modelFavorites);
    entry.routinesEnabled = state.routinesEnabled === true;
    entry.swarmEnabled = state.swarmEnabled === true;
    entry.swarmModels = parseSwarmRoleModels(state.swarmModels);
    entry.mcpDisabled = parseGlobalMcpDisabled(state.mcpDisabled);
    entry.renderUiAgentAccess = typeof state.renderUiAgentAccess === "boolean" ? state.renderUiAgentAccess : undefined;
    entry.renderHtmlAgentAccess = typeof state.renderHtmlAgentAccess === "boolean" ? state.renderHtmlAgentAccess : undefined;
    entry.sessionToolsAgentAccess = typeof state.sessionToolsAgentAccess === "boolean" ? state.sessionToolsAgentAccess : undefined;
    entry.projectToolsAgentAccess = typeof state.projectToolsAgentAccess === "boolean" ? state.projectToolsAgentAccess : undefined;
    entry.swarms = Array.isArray(state.swarms) ? state.swarms : [];
    entry.retry.reset();
  }

  #onEvent(entry: Entry, channel: string, args: unknown[]): void {
    if (channel === CH.onAgentsChanged) {
      const [hostId, seq] = args;
      if (args.length === 2 && typeof hostId === "string" && hostId === agentOwner(entry) &&
          typeof seq === "number" && Number.isSafeInteger(seq) && seq >= 0) {
        // Never forward the source channel or a nested invalidation on a mutual join.
        this.deps.send(CH.onRemoteAgentsChanged, [entry.record.id, seq]);
      }
      return;
    }
    if (channel === "state:changed") {
      // Each field of the remote's owner state lands independently (issue #440):
      // a valid projects array rebuilds tab ownership, a valid favorites array
      // only swaps the list. A missing or malformed later field never erases
      // the last good value; an event carrying neither is ignored.
      if (!isObject(args[0])) return;
      const partial = args[0] as Partial<BackendState>;
      const hasAgents = adoptAgents(entry, partial, Array.isArray(partial.projects) && Array.isArray(partial.remoteInstances));
      const projects = partial?.projects;
      const ephemeralSessions = partial?.ephemeralSessions;
      const favorites = partial?.modelFavorites;
      const hasProjects = Array.isArray(projects);
      const hasEphemeral = Array.isArray(ephemeralSessions);
      const hasFavorites = Array.isArray(favorites);
      const hasRoutinesEnabled = typeof partial?.routinesEnabled === "boolean";
      const hasSwarmEnabled = typeof partial?.swarmEnabled === "boolean";
      const hasSwarmModels = partial?.swarmModels !== undefined && isObject(partial.swarmModels);
      const hasMcpDisabled = Array.isArray(partial?.mcpDisabled);
      const hasRenderUi = typeof partial?.renderUiAgentAccess === "boolean";
      const hasRenderHtml = typeof partial?.renderHtmlAgentAccess === "boolean";
      const hasSessionTools = typeof partial?.sessionToolsAgentAccess === "boolean";
      const hasProjectTools = typeof partial?.projectToolsAgentAccess === "boolean";
      const hasSwarms = Array.isArray(partial?.swarms);
      if (hasProjects || hasEphemeral) {
        this.#adopt(
          entry,
          hasProjects ? (projects as ProjectGroup[]) : entry.projects,
          hasEphemeral ? (ephemeralSessions as SessionSummary[]) : entry.ephemeralSessions,
        );
      }
      if (hasFavorites) entry.modelFavorites = this.#favorites(favorites);
      if (hasRoutinesEnabled) entry.routinesEnabled = partial.routinesEnabled === true;
      if (hasSwarmEnabled) entry.swarmEnabled = partial.swarmEnabled === true;
      if (hasSwarmModels) entry.swarmModels = parseSwarmRoleModels(partial.swarmModels);
      if (hasMcpDisabled) entry.mcpDisabled = parseGlobalMcpDisabled(partial.mcpDisabled);
      if (hasRenderUi) entry.renderUiAgentAccess = partial.renderUiAgentAccess;
      if (hasRenderHtml) entry.renderHtmlAgentAccess = partial.renderHtmlAgentAccess;
      if (hasSessionTools) entry.sessionToolsAgentAccess = partial.sessionToolsAgentAccess;
      if (hasProjectTools) entry.projectToolsAgentAccess = partial.projectToolsAgentAccess;
      if (hasSwarms) entry.swarms = partial.swarms as BackendState["swarms"];
      if (
        hasAgents ||
        hasProjects ||
        hasEphemeral ||
        hasFavorites ||
        hasRoutinesEnabled ||
        hasSwarmEnabled ||
        hasSwarmModels ||
        hasMcpDisabled ||
        hasRenderUi ||
        hasRenderHtml ||
        hasSessionTools ||
        hasProjectTools ||
        hasSwarms
      ) this.#set(entry, {});
      return;
    }
    // #498: a host branch:changed is host-scoped (instanceId null). Re-stamp it
    // with this entry's id and deliver to local renderers only — sending it into
    // the sink set would relay it to other instances and loop on mutual joins.
    if (channel === "branch:changed") {
      const projectCwd = args[0];
      if (typeof projectCwd === "string")
        this.deps.sendToRenderers(channel, [projectCwd, entry.record.id]);
      return;
    }
    // #1306: a joined host's routines:state arrives on the socket; re-emit as
    // remote-routines:state(instanceId, state) into local sinks so desktop and
    // browser clients stay live, while mutual joiners ignore remote-routines:state
    // (never in REMOTE_TAB_EVENTS) and cannot loop.
    if (channel === "routines:state") {
      const state = args[0];
      if (typeof state === "object" && state !== null && "routines" in state && Array.isArray(state.routines)) {
        this.deps.send("remote-routines:state", [entry.record.id, state]);
      }
      return;
    }
    // #991: the member's own terminal events. The dispatcher converts only the
    // ids it opened; relaying them would loop on a mutual join.
    if (channel === FLEET_MEMBER_TERMINAL_DATA || channel === FLEET_MEMBER_TERMINAL_EXIT) {
      this.deps.onMemberTerminalEvent?.(entry.record.id, channel, args);
      return;
    }
    if (channel === SWARM_WORKER_TOOL_CALL_EVENT) {
      const payload = args[0];
      if (isObject(payload)) {
        this.deps.onSwarmWorkerToolCall?.(entry.record.id, payload as unknown as SwarmWorkerToolCallPayload);
      }
      return;
    }
    if (channel === "swarm:event") {
      const event = args[0];
      if (isObject(event) && typeof event.swarmId === "string") {
        this.deps.send("remote-swarm:event", [entry.record.id, event]);
      }
      return;
    }
    if (REMOTE_TAB_EVENTS.has(channel)) this.deps.send(channel, args);
    // App-scoped events (updates, remote-access state, provider flows) describe the remote
    // app, not ours, and are dropped.
  }

  /**
   * Sanitizes the remote's favorite model list (issue #440): only string
   * entries survive, and anything that is not an array at all yields [].
   */
  #favorites(raw: unknown): string[] {
    return Array.isArray(raw) ? raw.filter((key): key is string => typeof key === "string") : [];
  }

  #adopt(entry: Entry, projects: ProjectGroup[], ephemeralSessions: SessionSummary[] = []): void {
    entry.projects = projects;
    entry.ephemeralSessions = Array.isArray(ephemeralSessions) ? ephemeralSessions : [];
    const tabIds = new Set<string>();
    for (const group of projects) for (const session of group.sessions) tabIds.add(session.tabId);
    for (const session of entry.ephemeralSessions) tabIds.add(session.tabId);
    entry.tabIds = tabIds;
    for (const tabId of tabIds) entry.provisionalTabIds.delete(tabId);
    for (const tabId of tabIds) {
      if (this.#warnedDuplicates.has(tabId)) continue;
      for (const other of this.#entries.values()) {
        if (other === entry || !other.tabIds.has(tabId)) continue;
        this.#warnedDuplicates.add(tabId);
        console.warn(
          `[remote-instances] tab ${tabId} is claimed by both "${other.record.nickname}" and ` +
            `"${entry.record.nickname}"; routing it to whichever is joined first`,
        );
        break;
      }
    }
  }

  /** Connection refused or lost: projects stay so tabs remain mounted; a capped backoff retries. */
  #lost(entry: Entry, message: string): void {
    this.#forgetViewed(entry.record.id);
    this.#set(entry, { status: "unreachable", error: message });
    if (this.#stopped) return;
    entry.retry.schedule(() => void this.#dial(entry));
  }
}
