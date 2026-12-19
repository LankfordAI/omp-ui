import {
  agentAdviceText,
  agentAdviceWakeId,
  type AgentAdviceCard,
} from "@omp-ui/core/fleet-wake";
import { isNonTerminalAgentEnd } from "@omp-ui/core/run-end";
import { projectSessionMessageProse, stableMessageAnchor } from "@omp-ui/core/agents/session-prose";
import { activity, hash, type AgentStore } from "@omp-ui/core/agents/store";
import {
  applyConsult,
  applyExchangeDismissOrCancel,
  applyInvite,
  applyParticipantAction,
  claimShare,
  endAllSessionParticipants,
  endParticipantRow,
  enqueueAutoReview,
  PARTICIPATION_HEARTBEAT_TTL_MS,
  purgeSessionParticipation,
  settleShare,
} from "@omp-ui/core/agents/store-participation";
import { deriveProfile } from "@omp-ui/core/agents/store-studio";
import type {
  Actor,
  AgentRef,
  Command,
  ContextChoice,
  ContextPreview,
  Receipt,
  SessionAgentIntent,
} from "@omp-ui/core/agents/types";
import type { RpcFrame } from "@omp-ui/core";
import {
  clearIssuedContextReviews,
  previewSessionContext,
  readCurrentSessionBranchTail,
  verifySessionContext,
  type LiveAgentOrigin,
  type SessionBranchSnapshot,
} from "./session-context";
import { hasSecretPayload } from "@omp-ui/core/agents/store-studio";
import { stripOmpUiWireBlocks } from "@omp-ui/core/agents/session-prose";

export interface AgentSessionHost {
  resolve(sessionId: string): LiveAgentOrigin | null;
  resolveByTab?(tabId: string): LiveAgentOrigin | null;
  share(origin: LiveAgentOrigin, card: AgentAdviceCard, text: string): Promise<"delivered" | "unknown" | "failed">;
}

export interface AgentParticipationOptions {
  store: AgentStore;
  sessions?: AgentSessionHost;
  enabled: () => boolean;
  now: () => number;
  changed: () => void;
  wakeCoordinator: () => void;
}

interface ArmedHumanTurn {
  sessionId: string;
  actorId: string;
  digest: string;
  nonce: string;
  expiresAt: number;
  /** Eligible automatic participants snapshotted at admission (id -> revision) so a late mid-turn invite CANNOT receive an earlier message. */
  eligibleParticipants: Map<string, number>;
  /** Exact admitted client prompt text/digest matched at clientRpcSend. */
  admittedPromptDigest: string | null;
  admittedCmdId: string | null;
  admittedAt: number | null;
  /** Set once the live user message_end matches digest; once matched, does NOT expire on slow responses (>30s). */
  matchedUserText: string | null;
  /** The exact assistant reply produced during this turn (set on terminal assistant message_end). */
  matchedAssistantText: string | null;
  /** True if the turn aborted, errored, or saw an overlapping prompt. */
  tainted: boolean;
}

const HUMAN_TURN_TTL_MS = 30_000;

/**
 * Coordinates manual session consultations, bounded session invitations,
 * human-turn provenance tracking, automatic review enqueueing, heartbeat
 * lease expiry, and explicit/collaborative sharing into OMP sessions.
 */
export class AgentParticipation {
  private readonly armedTurns = new Map<string, ArmedHumanTurn>();
  private readonly tabToSession = new Map<string, string>();
  /** Tracks whether each executionId originally carried explicit autoShare consent, membership revision, and turn digest. */
  private readonly executionAutoShare = new Map<
    string,
    { participantId: string; participantRevision: number; sessionId: string; processKey: string; agentEpoch: number; turnDigest: string; leafId: string | null }
  >();
  /** Tracks latest completed turnDigest per session so stale advice from an earlier turn is NEVER auto-shared after a newer turn. */
  private readonly latestTurnDigestBySession = new Map<string, string>();
  /** Tracks issuing controller actor & reviewed knowledge snapshot per active participant so mutable knowledge edits or non-issuer heartbeats fail closed. */
  private readonly participantAuthority = new Map<
    string,
    { issuerId: string; knowledgeSnapshot: Array<{ id: string; revision: number; title: string; text: string }> }
  >();
  private disposed = false;

  constructor(private readonly options: AgentParticipationOptions) {}

  preview(ref: AgentRef, sessionId: string, scope: ContextChoice, knowledgeIds: readonly string[]): ContextPreview {
    if (!this.options.enabled() || this.disposed) throw new Error("Persistent Agents disabled");
    const origin = this.options.sessions?.resolve(sessionId) ?? null;
    if (!origin) throw new Error("Live native session unavailable");
    return previewSessionContext(this.options.store, origin, ref, scope, knowledgeIds, this.options.now());
  }

  async submit(actor: Actor, command: Command): Promise<Receipt> {
    const { store, sessions, now } = this.options;
    const at = now();
    if (!this.options.enabled() || this.disposed) {
      return store.reject(actor, command, at, "Persistent Agents disabled");
    }
    const intent = command.intent as SessionAgentIntent;

    if (intent.kind === "humanTurn") {
      // Explicit typed disarm bound to the original armed nonce cleans up after a rejected Composer submit.
      if (intent.disarm === true) {
        const cur = this.armedTurns.get(intent.sessionId);
        if (cur && cur.nonce === intent.nonce && cur.actorId === actor.id) {
          this.armedTurns.delete(intent.sessionId);
        }
        return { id: command.requestId, revision: 0, status: "accepted", itemId: null, reason: null };
      }
      // Snapshot ONLY currently active automatic participants at admission so any agent invited mid-turn
      // CANNOT retroactively receive a human message sent before its invitation.
      const eligibleRows = store.db.prepare(
        `SELECT id,revision FROM agent_participants WHERE sessionId=? AND endedAt IS NULL AND mode!='requested' AND followNew=1`,
      ).all(intent.sessionId);
      if (eligibleRows.length === 0) {
        return { id: command.requestId, revision: 0, status: "accepted", itemId: null, reason: null };
      }
      const origin = sessions?.resolve(intent.sessionId);
      if (!origin || origin.privateSession || origin.admissionBlocked || origin.turnRunning || origin.viewed === false || origin.hasQueuedPrompt === true) {
        return { id: command.requestId, revision: 0, status: "blocked", itemId: null, reason: "Session unavailable, unviewed, or busy" };
      }
      // Disarm on overlapping arm attempt instead of silently replacing an active turn
      const existing = this.armedTurns.get(intent.sessionId);
      if (existing && (existing.matchedUserText !== null || existing.expiresAt > at)) {
        this.armedTurns.delete(intent.sessionId);
        return { id: command.requestId, revision: 0, status: "blocked", itemId: null, reason: "Overlapping turn; staying on request" };
      }
      const eligibleParticipants = new Map<string, number>();
      for (const r of eligibleRows) eligibleParticipants.set(String(r.id), Number(r.revision));
      this.armedTurns.set(intent.sessionId, {
        sessionId: intent.sessionId,
        actorId: actor.id,
        digest: intent.digest,
        nonce: intent.nonce,
        expiresAt: at + HUMAN_TURN_TTL_MS,
        eligibleParticipants,
        admittedPromptDigest: null,
        admittedCmdId: null,
        admittedAt: null,
        matchedUserText: null,
        matchedAssistantText: null,
        tainted: false,
      });
      this.tabToSession.set(origin.tabId, origin.sessionId);
      return { id: command.requestId, revision: 0, status: "accepted", itemId: null, reason: null };
    }

    if (!command.target) return store.reject(actor, command, at, "Agent required");
    const agentId = command.target.agentId;

    if (intent.kind === "consult") {
      if (hasSecretPayload(intent.question)) {
        return store.reject(actor, command, at, "Question contains a secret-like payload");
      }
      const origin = sessions?.resolve(intent.context.sessionId) ?? null;
      if (!origin) return store.reject(actor, command, at, "Live native session unavailable");
      let verified;
      try {
        verified = verifySessionContext(store, origin, command.target, intent.context, at);
      } catch (err) {
        return store.reject(actor, command, at, err instanceof Error ? err.message : "Context verification failed");
      }
      const receipt = store.prepared(actor, command, at, () =>
        applyConsult(store.db, actor, agentId, command.expectedRevision, intent, verified, at),
      );
      if (receipt.status === "accepted") {
        this.tabToSession.set(origin.tabId, origin.sessionId);
        this.options.changed();
        this.options.wakeCoordinator();
      }
      return receipt;
    }

    if (intent.kind === "invite") {
      if (intent.question && hasSecretPayload(intent.question)) {
        return store.reject(actor, command, at, "Question contains a secret-like payload");
      }
      const origin = sessions?.resolve(intent.context.sessionId) ?? null;
      if (!origin) return store.reject(actor, command, at, "Live native session unavailable");
      let verified;
      try {
        verified = verifySessionContext(store, origin, command.target, intent.context, at);
      } catch (err) {
        return store.reject(actor, command, at, err instanceof Error ? err.message : "Context verification failed");
      }
      const receipt = store.prepared(actor, command, at, () =>
        applyInvite(store.db, actor, agentId, command.expectedRevision, intent, verified, at),
      );
      if (receipt.status === "accepted") {
        const snap = verified.knowledge.map((k) => {
          const r = store.db.prepare("SELECT revision FROM knowledge WHERE id=? AND agentId=?").get(k.id, agentId);
          return { id: k.id, revision: Number(r?.revision ?? 0), title: k.title, text: k.text };
        });
        this.participantAuthority.set(receipt.id, { issuerId: actor.id, knowledgeSnapshot: snap });
        this.tabToSession.set(origin.tabId, origin.sessionId);
        this.options.changed();
        if (intent.question) this.options.wakeCoordinator();
      }
      return receipt;
    }

    if (intent.kind === "participant") {
      if (intent.action === "ask" && intent.question && hasSecretPayload(intent.question)) {
        return store.reject(actor, command, at, "Question contains a secret-like payload");
      }
      // Heartbeat must come from the issuing controller identity (when known)
      if (intent.action === "heartbeat") {
        const auth = this.participantAuthority.get(intent.id);
        if (auth && auth.issuerId !== actor.id) {
          return store.reject(actor, command, at, "Heartbeat must originate from the inviting controller");
        }
      }
      let verified = null;
      if (intent.action === "ask" || (intent.action === "revise" && intent.context)) {
        const pRow = store.db.prepare("SELECT sessionId,scope,contextDigest,followNew,knowledgeIds,processKey FROM agent_participants WHERE id=? AND agentId=?")
          .get(intent.id, agentId);
        if (!pRow) return store.reject(actor, command, at, "Participant not found");
        const origin = sessions?.resolve(String(pRow.sessionId)) ?? null;
        if (!origin) return store.reject(actor, command, at, "Live native session unavailable");
        if (origin.processKey !== String(pRow.processKey)) {
          return store.reject(actor, command, at, "Session process changed; invite again");
        }
        if (intent.context) {
          try {
            verified = verifySessionContext(store, origin, command.target, intent.context, at);
          } catch (err) {
            return store.reject(actor, command, at, err instanceof Error ? err.message : "Context verification failed");
          }
        } else {
          // participant:ask without fresh context:
          // - If scope is "none", send question only (no transcript read).
          // - If followNew is false, NEVER silently re-preview newer messages; verify the frozen digest
          //   still matches or require fresh review.
          const scope = JSON.parse(String(pRow.scope)) as ContextChoice;
          const kIds = JSON.parse(String(pRow.knowledgeIds)) as string[];
          if (scope.kind === "none") {
            const preview = previewSessionContext(store, origin, command.target, scope, kIds, at);
            if (preview.overBudget) return store.reject(actor, command, at, preview.error ?? "Context exceeds budget");
            verified = verifySessionContext(
              store,
              origin,
              command.target,
              { sessionId: origin.sessionId, scope, digest: preview.digest, knowledgeIds: kIds, expiresAt: preview.expiresAt },
              at,
              { allowInternalReverify: true },
            );
          } else {
            const preview = previewSessionContext(store, origin, command.target, scope, kIds, at);
            if (preview.overBudget) return store.reject(actor, command, at, preview.error ?? "Context exceeds budget");
            if (pRow.followNew !== 1 && preview.digest !== String(pRow.contextDigest)) {
              return store.reject(actor, command, at, "Session changed since invite and sharing new messages is off; review context before asking");
            }
            verified = verifySessionContext(
              store,
              origin,
              command.target,
              { sessionId: origin.sessionId, scope, digest: preview.digest, knowledgeIds: kIds, expiresAt: preview.expiresAt },
              at,
              { allowInternalReverify: true },
            );
          }
        }
      }
      const receipt = store.prepared(actor, command, at, () =>
        applyParticipantAction(store.db, actor, agentId, command.expectedRevision, intent, verified, at),
      );
      if (receipt.status === "accepted") {
        if (intent.action === "remove") {
          this.participantAuthority.delete(intent.id);
        } else if (intent.action === "revise" && verified) {
          const snap = verified.knowledge.map((k) => {
            const r = store.db.prepare("SELECT revision FROM knowledge WHERE id=? AND agentId=?").get(k.id, agentId);
            return { id: k.id, revision: Number(r?.revision ?? 0), title: k.title, text: k.text };
          });
          this.participantAuthority.set(intent.id, { issuerId: actor.id, knowledgeSnapshot: snap });
        }
        if (intent.action !== "heartbeat") this.options.changed();
        if (intent.action === "ask") this.options.wakeCoordinator();
      }
      return receipt;
    }

    if (intent.kind === "exchange") {
      if (intent.action === "dismiss" || intent.action === "cancel") {
        const action = intent.action;
        const receipt = store.prepared(actor, command, at, () =>
          applyExchangeDismissOrCancel(store.db, agentId, intent.id, command.expectedRevision, action, at),
        );
        if (receipt.status === "accepted") this.options.changed();
        return receipt;
      }
      // intent.action === "share": explicit operator share to live OMP session
      return this.shareExchange(actor, command, agentId, intent.id, intent.digest);
    }

    return store.reject(actor, command, at, "Unsupported participation intent");
  }

  private async shareExchange(
    actor: Actor,
    command: Command,
    agentId: string,
    exchangeId: string,
    expectedDigest: string,
  ): Promise<Receipt> {
    const { store, sessions, now } = this.options;
    const at = now();
    const wakeId = agentAdviceWakeId(exchangeId);
    const agentRow = store.db.prepare("SELECT name,discovery,state FROM agents WHERE id=?").get(agentId);
    if (!agentRow || agentRow.state === "archived") {
      return store.reject(actor, command, at, "Agent unavailable");
    }
    const profile = deriveProfile(store.db, agentId, String(agentRow.name), agentRow.discovery === 1);

    // Pre-check origin before claiming
    const exRow = store.db.prepare("SELECT sessionId,reply FROM agent_exchanges WHERE id=? AND agentId=?")
      .get(exchangeId, agentId);
    if (!exRow || !exRow.reply) return store.reject(actor, command, at, "Exchange reply unavailable");
    const origin = sessions?.resolve(String(exRow.sessionId)) ?? null;
    if (!origin || origin.privateSession || origin.admissionBlocked || !origin.fleetWakeBridgeLoaded) {
      return store.reject(actor, command, at, "Live session unavailable for sharing");
    }
    if (origin.modelHold || origin.turnRunning || origin.awaitingHuman || origin.pendingPlan) {
      return store.reject(actor, command, at, "Session is busy or awaiting input; wait until idle to share");
    }

    const card: AgentAdviceCard = {
      wakeId,
      exchangeId,
      sessionId: origin.sessionId,
      agentId,
      hostId: store.hostId,
      name: String(agentRow.name),
      mark: profile.mark,
      accent: profile.accent,
    };
    let text: string;
    try {
      text = agentAdviceText(card, String(exRow.reply));
    } catch (err) {
      return store.reject(actor, command, at, err instanceof Error ? err.message : "Advice too long to share");
    }

    const claimed = store.transaction(() =>
      claimShare(store.db, agentId, exchangeId, command.expectedRevision, expectedDigest, wakeId, at),
    );
    if (!claimed.ok) return claimed.receipt;

    const outcome = await sessions!.share(origin, card, text);
    // Guard against shutdown / disable / store close while awaiting sessions.share
    if (this.disposed || !this.options.enabled()) {
      return {
        id: exchangeId,
        revision: claimed.revision,
        status: "blocked",
        itemId: null,
        reason: "Persistent Agents disabled during share",
      };
    }
    const doneAt = now();
    store.transaction(() => {
      settleShare(store.db, exchangeId, outcome, doneAt);
      activity(store.db, agentId, doneAt, `exchange:share:${outcome}`);
    });
    this.options.changed();

    if (outcome === "delivered") {
      return store.prepared(actor, command, doneAt, () => ({
        id: exchangeId,
        revision: claimed.revision + 1,
        status: "accepted",
        itemId: null,
        reason: null,
      }));
    }
    return {
      id: exchangeId,
      revision: claimed.revision + 1,
      status: "blocked",
      itemId: null,
      reason: outcome === "unknown"
        ? "Share confirmation timed out; check session transcript before retrying"
        : "Session rejected shared advice",
    };
  }

  /** Called by Coordinator when a restricted participation execution finishes.
   * Handles automatic collaborative sharing if preconsented, idle, and under caps. */
  async onExchangeReady(executionId: string): Promise<void> {
    const consent = this.executionAutoShare.get(executionId);
    this.executionAutoShare.delete(executionId);
    if (!consent || !this.options.enabled() || this.disposed) return;
    const { store, sessions, now } = this.options;
    const at = now();
    const ex = store.db.prepare(
      `SELECT id,agentId,sessionId,participantId,reply,state,revision FROM agent_exchanges WHERE executionId=?`,
    ).get(executionId);
    if (!ex || ex.state !== "ready" || !ex.reply || !ex.participantId) return;
    if (String(ex.participantId) !== consent.participantId || String(ex.sessionId) !== consent.sessionId) return;
    // Never auto-share stale advice if a newer turn has already completed on this session
    if (this.latestTurnDigestBySession.get(consent.sessionId) !== consent.turnDigest) return;
    const p = store.db.prepare(
      `SELECT id,mode,followNew,autoShare,autoSharesLeft,endedAt,processKey,agentEpoch,expiresAt,heartbeatAt,revision FROM agent_participants WHERE id=?`,
    ).get(ex.participantId);
    if (!p || p.endedAt !== null || p.mode !== "collaborative" || p.followNew !== 1 || p.autoShare !== 1 ||
        Number(p.autoSharesLeft) <= 0 || Number(p.expiresAt) <= at ||
        Number(p.agentEpoch) !== consent.agentEpoch ||
        Number(p.revision) !== consent.participantRevision) {
      return;
    }
    // Check live heartbeat lease (60s window)
    if (p.heartbeatAt !== null && Number(p.heartbeatAt) + PARTICIPATION_HEARTBEAT_TTL_MS <= at) return;
    const origin = sessions?.resolve(String(ex.sessionId)) ?? null;
    // If occupied, unviewed, queued, held, branch leaf changed, or process changed when advice arrives,
    // display only (require manual Share).
    if (!origin || origin.privateSession || origin.admissionBlocked ||
        origin.viewed === false || origin.hasQueuedPrompt === true ||
        (consent.leafId !== null && origin.currentLeaf !== null && origin.currentLeaf !== consent.leafId) ||
        origin.processKey !== consent.processKey || origin.processKey !== String(p.processKey) ||
        origin.turnRunning || origin.awaitingHuman || origin.pendingPlan || origin.modelHold ||
        origin.planMode || !origin.fleetWakeBridgeLoaded) {
      return;
    }
    const agentId = String(ex.agentId);
    const exchangeId = String(ex.id);
    const agentRow = store.db.prepare("SELECT name,discovery,state,epoch FROM agents WHERE id=?").get(agentId);
    if (!agentRow || agentRow.state !== "active" || Number(agentRow.epoch) !== consent.agentEpoch) return;
    const profile = deriveProfile(store.db, agentId, String(agentRow.name), agentRow.discovery === 1);
    const wakeId = agentAdviceWakeId(exchangeId);
    const card: AgentAdviceCard = {
      wakeId,
      exchangeId,
      sessionId: origin.sessionId,
      agentId,
      hostId: store.hostId,
      name: String(agentRow.name),
      mark: profile.mark,
      accent: profile.accent,
    };
    let text: string;
    try {
      text = agentAdviceText(card, String(ex.reply));
    } catch {
      return;
    }
    const replyDigest = hash(String(ex.reply));
    const claimed = store.transaction(() => {
      const c = claimShare(store.db, agentId, exchangeId, Number(ex.revision), replyDigest, wakeId, at);
      if (c.ok) {
        store.db.prepare("UPDATE agent_participants SET autoSharesLeft=autoSharesLeft-1 WHERE id=? AND autoSharesLeft>0")
          .run(p.id!);
      }
      return c;
    });
    if (!claimed.ok) return;
    const outcome = await sessions!.share(origin, card, text);
    // Guard against disable/dispose while awaiting sessions.share
    if (this.disposed || !this.options.enabled()) return;
    store.transaction(() => {
      settleShare(store.db, exchangeId, outcome, now());
      activity(store.db, agentId, now(), `exchange:autoShare:${outcome}`);
      const remaining = Number(
        store.db.prepare("SELECT autoSharesLeft FROM agent_participants WHERE id=?").get(p.id!)?.autoSharesLeft ?? 0,
      );
      if (remaining <= 0) {
        store.db.prepare("UPDATE agent_participants SET mode='requested',followNew=0,autoShare=0,revision=revision+1 WHERE id=?")
          .run(p.id!);
      }
    });
    this.options.changed();
  }

  /**
   * Called by SessionManager.clientRpcSend when an operator prompt is admitted to a live rpc-ui session.
   * Consumes the armed humanTurn nonce against this exact RPC prompt so unrelated same-text or
   * tool/system prompts cannot satisfy human provenance.
   */
  onAdmittedClientPrompt(sessionId: string, tabId: string, rawMessage: string, cmdId: string | null): void {
    if (!this.options.enabled() || this.disposed) return;
    const armed = this.armedTurns.get(sessionId);
    if (!armed) return;
    const at = this.options.now();
    if (armed.admittedAt !== null || armed.expiresAt <= at) {
      this.armedTurns.delete(sessionId);
      return;
    }
    const clean = stripOmpUiWireBlocks(rawMessage).trim();
    if (hash(clean) !== armed.digest && hash(rawMessage.trim()) !== armed.digest) {
      this.armedTurns.delete(sessionId);
      return;
    }
    armed.admittedPromptDigest = hash(clean);
    armed.admittedCmdId = cmdId ?? armed.nonce;
    armed.admittedAt = at;
    this.tabToSession.set(tabId, sessionId);
  }

  /** Lazy observer wired alongside swarm/plan review in SessionManager. */
  onFrame(tabId: string, frame: RpcFrame): void {
    if (!this.options.enabled() || this.disposed) return;
    const origin = this.options.sessions?.resolveByTab?.(tabId) ?? null;
    const sessionId = origin?.sessionId ?? this.tabToSession.get(tabId);
    if (!sessionId) return;
    const at = this.options.now();

    // Match armed human turn on live user message_end; capture exact assistant reply on assistant message_end.
    if (frame.type === "message_end" && frame.message && typeof frame.message === "object") {
      const armed = this.armedTurns.get(sessionId);
      if (!armed) return;
      const msg = frame.message as Record<string, unknown>;
      // Disarm if assistant message failed/aborted
      if (msg.role === "assistant" && (msg.stopReason === "aborted" || msg.stopReason === "error" || msg.errorMessage)) {
        armed.tainted = true;
        return;
      }
      const projected = projectSessionMessageProse("live-frame", msg);
      if (!projected) return;
      if (projected.role === "user") {
        // Expiry applies only BEFORE user prompt matches; once matched, slow responses (>30s) stay valid.
        // When wired to real SessionManager (tracksAdmittedPrompts), also require that the armed turn
        // was consumed by an admitted clientRpcSend prompt — prevents an unrelated same-text message
        // (e.g. from a tool or wake) from satisfying human provenance.
        if (
          armed.matchedUserText !== null ||
          armed.expiresAt <= at ||
          (origin?.tracksAdmittedPrompts && armed.admittedAt === null)
        ) {
          this.armedTurns.delete(sessionId);
          return;
        }
        if (hash(projected.text) === armed.digest) {
          armed.matchedUserText = projected.text;
        } else {
          this.armedTurns.delete(sessionId);
        }
      } else if (projected.role === "assistant" && armed.matchedUserText !== null && !armed.tainted) {
        armed.matchedAssistantText = projected.text;
      }
      return;
    }

    if (frame.type !== "agent_end") return;
    if (isNonTerminalAgentEnd(frame)) return;
    const { store } = this.options;
    // Any terminal session turn advances the session's turn watermark so stale advice is never auto-shared.
    const turnWatermark = hash(`${sessionId}:${at}:${Math.random()}`);
    this.latestTurnDigestBySession.set(sessionId, turnWatermark);

    const armed = this.armedTurns.get(sessionId);
    this.armedTurns.delete(sessionId);

    // Require matched human prompt + exact successful non-tainted assistant reply in THIS turn (never pair an older reply
    // and never count non-human wake turns against the 20-human-exchange participation ceiling).
    if (!armed || armed.tainted || !armed.matchedUserText || !armed.matchedAssistantText) return;
    if (origin?.tracksAdmittedPrompts && (armed.admittedCmdId === null || armed.admittedPromptDigest !== armed.digest)) return;

    // Count exactly ONE turn per completed human exchange across active participants on this session.
    const allActive = store.db.prepare(
      `SELECT id,agentId,turnsLeft,expiresAt,revision FROM agent_participants WHERE sessionId=? AND endedAt IS NULL`,
    ).all(sessionId);
    if (allActive.length === 0) return;
    store.transaction(() => {
      for (const row of allActive) {
        const nextTurns = Number(row.turnsLeft) - 1;
        if (nextTurns <= 0 || Number(row.expiresAt) <= at) {
          endParticipantRow(store.db, String(row.id), String(row.agentId), Number(row.revision), "expired", at);
        } else {
          store.db.prepare("UPDATE agent_participants SET turnsLeft=? WHERE id=? AND endedAt IS NULL").run(nextTurns, row.id!);
        }
      }
    });

    if (!origin || origin.privateSession || origin.admissionBlocked || origin.modelHold ||
        origin.pendingPlan || origin.awaitingHuman || origin.viewed === false || origin.hasQueuedPrompt === true) {
      return;
    }

    const participants = store.db.prepare(
      `SELECT id,agentId,processKey,agentEpoch,mode,followNew,autoShare,autoSharesLeft,knowledgeIds,heartbeatAt,revision
       FROM agent_participants
       WHERE sessionId=? AND endedAt IS NULL AND mode!='requested' AND followNew=1`,
    ).all(sessionId);
    if (participants.length === 0) return;

    // Never widen history on stale/missing leaf: require a verified branch snapshot strictly from origin.currentLeaf.
    let branch: SessionBranchSnapshot;
    try {
      branch = readCurrentSessionBranchTail(origin.root, origin.lineage, sessionId, origin.currentLeaf);
    } catch {
      return;
    }
    // Verify the exact matched user + assistant pair sits consecutively at the tail of the current branch.
    const tail = branch.entries.slice(-2);
    if (tail.length < 2 || tail[0]!.role !== "user" || tail[1]!.role !== "assistant") return;
    if (hash(tail[0]!.text) !== armed.digest || tail[1]!.text !== armed.matchedAssistantText) return;

    const lastUser = tail[0]!;
    const lastAssistant = tail[1]!;
    const turnDigest = hash(`${sessionId}:${lastUser.entryId}:${lastAssistant.entryId}`);
    this.latestTurnDigestBySession.set(sessionId, turnDigest);
    const anchor = lastAssistant.anchor || stableMessageAnchor(sessionId, "assistant", lastAssistant.text, 0);
    const contextText = `User: ${lastUser.text}\n\nAssistant: ${lastAssistant.text}`;
    if (Buffer.byteLength(contextText, "utf8") > 16 * 1024) return;
    const contextDigest = hash(contextText);

    let enqueuedAny = false;
    store.transaction(() => {
      for (const p of participants) {
        const pid = String(p.id);
        const aid = String(p.agentId);
        // Late-join & mid-turn revision fence: ONLY participants eligible at human-turn admission
        // with unchanged membership revision may review this exchange.
        const snapRev = armed.eligibleParticipants.get(pid);
        if (snapRev === undefined || snapRev !== Number(p.revision)) continue;
        if (String(p.processKey) !== origin.processKey) {
          endParticipantRow(store.db, pid, aid, Number(p.revision), "process-changed", at);
          continue;
        }
        if (p.heartbeatAt !== null && Number(p.heartbeatAt) + PARTICIPATION_HEARTBEAT_TTL_MS <= at) {
          store.db.prepare(
            "UPDATE agent_participants SET mode='requested',followNew=0,autoShare=0,revision=revision+1 WHERE id=?",
          ).run(pid);
          activity(store.db, aid, at, "participant:lease-expired");
          continue;
        }
        const kIds = JSON.parse(String(p.knowledgeIds)) as string[];
        const authSnap = this.participantAuthority.get(pid);
        // Recheck approved knowledge revisions & exact content against reviewed snapshot + 4 KiB combined budget.
        let kBytes = 0;
        let kInvalid = false;
        const knowledge: Array<{ id: string; title: string; text: string }> = [];
        for (const id of kIds) {
          const r = store.db.prepare("SELECT id,revision,title,text FROM knowledge WHERE id=? AND agentId=? AND enabled=1 AND kind!='draft'").get(id, aid);
          if (!r) { kInvalid = true; break; }
          if (authSnap) {
            const expected = authSnap.knowledgeSnapshot.find((k) => k.id === id);
            if (!expected || expected.revision !== Number(r.revision) || expected.text !== String(r.text)) {
              kInvalid = true;
              break;
            }
          }
          const item = { id: String(r.id), title: String(r.title), text: String(r.text) };
          kBytes += Buffer.byteLength(item.title, "utf8") + Buffer.byteLength(item.text, "utf8");
          if (kBytes > 4096) { kInvalid = true; break; }
          knowledge.push(item);
        }
        if (kInvalid) continue;
        const exId = enqueueAutoReview(store.db, pid, turnDigest, anchor, contextText, contextDigest, knowledge, at);
        if (exId) {
          enqueuedAny = true;
          if (p.mode === "collaborative" && p.autoShare === 1 && Number(p.autoSharesLeft) > 0) {
            const exRow = store.db.prepare("SELECT executionId FROM agent_exchanges WHERE id=?").get(exId);
            if (exRow?.executionId) {
              this.executionAutoShare.set(String(exRow.executionId), {
                participantId: pid,
                participantRevision: Number(p.revision),
                sessionId,
                processKey: origin.processKey,
                agentEpoch: Number(p.agentEpoch),
                turnDigest,
                leafId: branch.leafId,
              });
            }
          }
        }
      }
    });
    if (enqueuedAny) {
      this.options.changed();
      this.options.wakeCoordinator();
    }
  }

  onTabExit(tabId: string, reason = "exit"): void {
    const sessionId = this.tabToSession.get(tabId);
    this.tabToSession.delete(tabId);
    if (sessionId) this.endSession(sessionId, reason);
  }

  endSession(sessionId: string, reason: string): void {
    this.armedTurns.delete(sessionId);
    if (this.disposed) return;
    const ended = this.options.store.transaction(() =>
      endAllSessionParticipants(this.options.store.db, sessionId, reason, this.options.now()),
    );
    if (ended > 0) this.options.changed();
  }

  purgeSession(sessionId: string): void {
    this.armedTurns.delete(sessionId);
    if (this.disposed) return;
    this.options.store.transaction(() =>
      purgeSessionParticipation(this.options.store.db, sessionId, this.options.now()),
    );
    this.options.changed();
  }

  disarmTurn(sessionId: string): void {
    this.armedTurns.delete(sessionId);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.armedTurns.clear();
    this.tabToSession.clear();
    this.executionAutoShare.clear();
    this.latestTurnDigestBySession.clear();
    this.participantAuthority.clear();
    clearIssuedContextReviews(this.options.store.hostId);
  }
}
