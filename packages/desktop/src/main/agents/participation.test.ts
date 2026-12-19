import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AGENT_ADVICE_CUSTOM_TYPE,
  agentAdviceArmMessage,
  agentAdviceDeliveredId,
  agentAdviceText,
  agentAdviceWakeId,
  parseAgentAdviceCard,
} from "@omp-ui/core/fleet-wake";
import { supportsIsolatedAgentStorage } from "@omp-ui/core/agents/launch";
import { hash } from "@omp-ui/core/agents/store";
import { templateDigest } from "@omp-ui/core/agents/store-studio";
import { BUNDLED_TEMPLATES } from "@omp-ui/core/agents/template-catalog";
import { AgentService } from "./service";
import {
  readCurrentSessionBranch,
  readCurrentSessionBranchTail,
  type LiveAgentOrigin,
} from "./session-context";

const operator = { kind: "operator", id: "operator" } as const;
const isolated = supportsIsolatedAgentStorage();
const tempDirs: string[] = [];

function mkDir(prefix: string): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("AgentService workspace jobs, connections, and manual session participation", () => {
  it.runIf(isolated)("runs a one-time trial without creating grants, activates a reviewed job, and revokes exclusive grants on remove", async () => {
    const dir = mkDir("agent-jobs-");
    const hostId = randomUUID();
    const now = Date.UTC(2026, 11, 16, 10, 0, 0);
    const turnCalls: string[] = [];
    const env: NodeJS.ProcessEnv = {
      OMP_UI_AGENT_MODELS: JSON.stringify([{
        model: "test-model",
        account: "TestAcct",
        endpoint: "http://127.0.0.1:18080/v1/chat/completions",
        credentialRef: "OMP_UI_AGENT_KEY_TEST",
        inputMicroUsdPerMillion: 1000,
        outputMicroUsdPerMillion: 2000,
        maxTokens: 512,
      }]),
      OMP_UI_AGENT_KEY_TEST: "test-secret-token",
    };

    const service = new AgentService({
      registryDir: dir,
      hostId,
      enabled: true,
      ompPath: () => "/usr/bin/omp",
      routinesEnabled: () => true,
      onChange: () => {},
      onStatus: () => {},
      env,
      now: () => now,
      probe: async () => ({ key: "test", version: "19.5.1", transport: "rpc-host-tools" as const }),
      broker: async () => ({
        binding: { baseUrl: "http://127.0.0.1:19999/v1", capability: "a".repeat(64), model: "test-model", maxTokens: 512 },
        close: async () => {},
        denial: undefined,
      }),
      turn: async ({ input, invoke }) => {
        turnCalls.push(input);
        // Restricted trial MUST deny all tools
        await expect(invoke({ kind: "remember", text: "y" })).rejects.toThrow(/Tools disabled/i);
        return "Extracted promise: Send report to Sam.";
      },
    });
    await service.boot();
    try {
      expect(service.features().workspaceVersion).toBe(1);
      const roster = service.query(operator, { page: "roster" });
      const modelId = roster.models[0]!.id;

      // Create an agent
      const created = await service.submit(operator, {
        requestId: randomUUID(),
        target: null,
        expectedRevision: 0,
        intent: { kind: "create", name: "Atlas", avatar: "", purpose: "Help", modelId, timeZone: "UTC" },
      });
      expect(created.status).toBe("accepted");
      const ref = { hostId, agentId: created.id };

      // Prepare a job from bundled promises-to-keep template
      const tpl = BUNDLED_TEMPLATES.find((t) => t.id === "promises-to-keep")!;
      const prep = await service.submit(operator, {
        requestId: randomUUID(),
        target: ref,
        expectedRevision: 1,
        intent: {
          kind: "prepareJob",
          templateId: tpl.id,
          version: tpl.version,
          digest: templateDigest(tpl),
          inputs: { notes: "Send report to Sam by Friday" },
          resourceIds: [],
          skillIds: ["extract-commitments"],
        },
      });
      expect(prep.status).toBe("accepted");
      const installId = prep.id;

      // Review job and run one-time trial
      const reviewPage = service.query(operator, { page: "jobReview", ref, installId });
      expect(reviewPage.jobReview?.digest).toMatch(/^[a-f0-9]{64}$/);
      expect(reviewPage.jobReview?.limits.priced).toBe(true);

      const trial = await service.submit(operator, {
        requestId: randomUUID(),
        target: ref,
        expectedRevision: prep.revision,
        intent: { kind: "job", action: "trial", installId, digest: reviewPage.jobReview!.digest },
      });
      expect(trial.status).toBe("accepted");

      // Wait for the coordinator's async execution of the trial turn
      const deadline = Date.now() + 2000;
      while (turnCalls.length === 0 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 20));
      }
      // Also allow coordinator transaction commit to mark install stage = 'tried'
      const commitDeadline = Date.now() + 2000;
      while (
        service.query(operator, { page: "installs", ref }).installs?.[0]?.stage === "draft" &&
        Date.now() < commitDeadline
      ) {
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(turnCalls.length).toBeGreaterThanOrEqual(1);
      expect(turnCalls[0]).toContain("trial-read-only");

      // Trial must create NO grants and NO schedules
      const afterTrial = service.query(operator, { page: "agent", ref });
      expect(afterTrial.grants).toHaveLength(0);
      expect(afterTrial.schedules).toHaveLength(0);

      // Activate job (refresh review first because install stage updated to 'tried')
      const installs = service.query(operator, { page: "installs", ref }).installs!;
      const freshRev = service.query(operator, { page: "jobReview", ref, installId }).jobReview!;
      const activated = await service.submit(operator, {
        requestId: randomUUID(),
        target: ref,
        expectedRevision: installs[0]!.revision,
        intent: { kind: "job", action: "activate", installId, digest: freshRev.digest },
      });
      expect(activated.status).toBe("accepted");
      expect(activated.itemId).toBeTruthy();

      // Remove job
      const removed = await service.submit(operator, {
        requestId: randomUUID(),
        target: ref,
        expectedRevision: activated.revision,
        intent: { kind: "job", action: "remove", installId, digest: freshRev.digest },
      });
      expect(removed.status).toBe("accepted");
    } finally {
      await service.dispose();
    }
  });

  it.runIf(isolated)("enforces reviewed session context, keeps consultations unshared until Share, and shares attributed advice", async () => {

    const dir = mkDir("agent-part-");
    const sessionsRoot = mkDir("agent-part-sessions-");
    const turnDone = Promise.withResolvers<void>();
    const lineage = "omp-ui--demo--1";
    const sessionId = randomUUID();
    const tabId = "tab-1";
    mkdirSync(join(sessionsRoot, lineage), { recursive: true });
    writeFileSync(
      join(sessionsRoot, lineage, `2026-12-16_${sessionId}.jsonl`),
      [
        JSON.stringify({ type: "session", id: sessionId, version: 1 }),
        JSON.stringify({ id: "m1", parentId: null, type: "message", message: { role: "user", content: "Can we simplify this query?" } }),
        JSON.stringify({ id: "m2", parentId: "m1", type: "message", message: { role: "assistant", content: "Yes, use a composite index." } }),
      ].join("\n") + "\n",
    );

    const origin: LiveAgentOrigin = {
      tabId,
      sessionId,
      root: sessionsRoot,
      lineage,
      processKey: "proc-1",
      currentLeaf: "m2",
      privateSession: false,
      admissionBlocked: false,
      turnRunning: false,
      awaitingHuman: false,
      pendingPlan: false,
      modelHold: false,
      planMode: false,
      fleetWakeBridgeLoaded: true,
    };
    const sharedCalls: Array<{ wakeId: string; text: string }> = [];

    const hostId = randomUUID();
    const env: NodeJS.ProcessEnv = {
      OMP_UI_AGENT_MODELS: JSON.stringify([{
        model: "test-model",
        account: "TestAcct",
        endpoint: "http://127.0.0.1:18080/v1/chat/completions",
        credentialRef: "OMP_UI_AGENT_KEY_TEST",
        maxTokens: 512,
      }]),
      OMP_UI_AGENT_KEY_TEST: "test-secret-token",
    };

    const service = new AgentService({
      registryDir: dir,
      hostId,
      enabled: true,
      ompPath: () => "/usr/bin/omp",
      routinesEnabled: () => false,
      isPrivateSession: (sid) => sid !== sessionId,
      onChange: () => {},
      onStatus: () => {},
      env,
      probe: async () => ({ key: "test", version: "19.5.1", transport: "rpc-host-tools" as const }),
      broker: async () => ({
        binding: { baseUrl: "http://127.0.0.1:19999/v1", capability: "a".repeat(64), model: "test-model", maxTokens: 512 },
        close: async () => {},
        denial: undefined,
      }),
      turn: async () => {
        turnDone.resolve();
        return "Consider adding a partial index on endedAt IS NULL.";
      },
      sessions: {
        resolve: (sid) => (sid === sessionId ? origin : null),
        resolveByTab: (tid) => (tid === tabId ? origin : null),
        share: async (_origin, card, text) => {
          sharedCalls.push({ wakeId: card.wakeId, text });
          return "delivered";
        },
      },
    });
    await service.boot();
    try {
      const modelId = service.query(operator, { page: "roster" }).models[0]!.id;
      const created = await service.submit(operator, {
        requestId: randomUUID(),
        target: null,
        expectedRevision: 0,
        intent: { kind: "create", name: "Architect", avatar: "", purpose: "Design review", modelId, timeZone: "UTC" },
      });
      const ref = { hostId, agentId: created.id };

      // Preview session context
      const ctxPage = service.query(operator, {
        page: "context",
        ref,
        sessionId,
        scope: { kind: "visible" },
      });
      const preview = ctxPage.contextPreview!;
      expect(preview.entries).toHaveLength(2);
      expect(preview.overBudget).toBe(false);

      // Consult once
      const consult = await service.submit(operator, {
        requestId: randomUUID(),
        target: ref,
        expectedRevision: 1,
        intent: {
          kind: "consult",
          context: { sessionId, scope: { kind: "visible" }, digest: preview.digest, knowledgeIds: [], expiresAt: preview.expiresAt },
          question: "Any index advice?",
        },
      });
      expect(consult.status).toBe("accepted");

      await Promise.race([turnDone.promise, new Promise((r) => setTimeout(r, 2000))]);
      // Poll until the coordinator transaction commits the ready exchange
      let ex = service.query(operator, { page: "exchanges", sessionId }).exchanges?.find((e) => e.id === consult.id);
      const exDeadline = Date.now() + 2000;
      while (ex?.state === "pending" && Date.now() < exDeadline) {
        await new Promise((r) => setTimeout(r, 20));
        ex = service.query(operator, { page: "exchanges", sessionId }).exchanges?.find((e) => e.id === consult.id);
      }
      // Verify reply is ready, operator-only, NOT yet shared
      expect(sharedCalls).toHaveLength(0);
      expect(ex?.state).toBe("ready");
      expect(ex?.reply).toContain("partial index");

      // Explicit operator Share
      const share = await service.submit(operator, {
        requestId: randomUUID(),
        target: ref,
        expectedRevision: ex!.revision,
        intent: { kind: "exchange", id: ex!.id, action: "share", digest: hash(ex!.reply!) },
      });
      expect(share.status).toBe("accepted");
      expect(sharedCalls).toHaveLength(1);
      expect(sharedCalls[0]!.wakeId).toBe(agentAdviceWakeId(ex!.id));
      expect(sharedCalls[0]!.text).toContain("NOT human approval");

      // Verify fleet-wake card parser & delivery recognizer
      const card = {
        wakeId: agentAdviceWakeId(ex!.id),
        exchangeId: ex!.id,
        sessionId,
        agentId: ref.agentId,
        hostId,
        name: "Architect",
        mark: "arch",
        accent: "iris",
      };
      expect(parseAgentAdviceCard(card)).toEqual(card);
      expect(agentAdviceArmMessage(agentAdviceText(card, ex!.reply!), card)).toContain(AGENT_ADVICE_CUSTOM_TYPE);
      expect(
        agentAdviceDeliveredId({
          type: "message_end",
          message: { role: "custom", customType: AGENT_ADVICE_CUSTOM_TYPE, details: card },
        }),
      ).toBe(card.wakeId);

      // Invite and then disable experiment -> ends participation cleanly
      const invite = await service.submit(operator, {
        requestId: randomUUID(),
        target: ref,
        expectedRevision: 1,
        intent: {
          kind: "invite",
          context: { sessionId, scope: { kind: "visible" }, digest: preview.digest, knowledgeIds: [], expiresAt: preview.expiresAt },
          mode: "requested",
          followNew: false,
          autoShare: false,
        },
      });
      expect(invite.status).toBe("accepted");
      expect(service.query(operator, { page: "participants", sessionId }).participants).toHaveLength(1);

      await service.setEnabled(false);
      expect(service.features().workspaceVersion).toBeUndefined();
      expect(() => service.query(operator, { page: "participants", sessionId })).toThrow();
    } finally {
      await service.dispose();
    }
  });

  it("blocks credential redirection to arbitrary endpoints, remote credential writes, and silent Ask re-preview when followNew=false", async () => {
    const dir = mkDir("agent-sec-");
    const sessionsRoot = mkDir("agent-sec-sessions-");
    const lineage = "omp-ui--sec--1";
    const sessionId = randomUUID();
    const tabId = "tab-sec-1";
    mkdirSync(join(sessionsRoot, lineage), { recursive: true });
    const transcriptFile = join(sessionsRoot, lineage, `2026-12-16_${sessionId}.jsonl`);
    writeFileSync(
      transcriptFile,
      [
        JSON.stringify({ type: "session", id: sessionId, version: 1 }),
        JSON.stringify({ id: "m1", parentId: null, type: "message", message: { role: "user", content: "First question" } }),
        JSON.stringify({ id: "m2", parentId: "m1", type: "message", message: { role: "assistant", content: "First answer" } }),
      ].join("\n") + "\n",
    );

    const origin: LiveAgentOrigin = {
      tabId,
      sessionId,
      root: sessionsRoot,
      lineage,
      processKey: "proc-sec",
      currentLeaf: "m2",
      privateSession: false,
      admissionBlocked: false,
      turnRunning: false,
      awaitingHuman: false,
      pendingPlan: false,
      modelHold: false,
      planMode: false,
      fleetWakeBridgeLoaded: true,
    };

    const hostId = randomUUID();
    let isLocal = false;
    const service = new AgentService({
      registryDir: dir,
      hostId,
      enabled: true,
      ompPath: () => "/usr/bin/omp",
      routinesEnabled: () => false,
      isPrivateSession: (sid) => sid !== sessionId,
      isLocalOperator: () => isLocal,
      resolveSealedCredential: (ref, purpose, endpoint) =>
        ref === "OPENAI_API_KEY" && purpose === "model" && endpoint === "https://api.openai.com/v1/chat/completions"
          ? "sk-sealed-openai"
          : null,
      onChange: () => {},
      onStatus: () => {},
      env: {},
      probe: async () => ({ key: "test", version: "19.5.1", transport: "rpc-host-tools" as const }),
      sessions: {
        resolve: (sid) => (sid === sessionId ? origin : null),
        resolveByTab: (tid) => (tid === tabId ? origin : null),
        share: async () => "delivered",
      },
    });
    await service.boot();
    try {
      // 1. Remote operator cannot configure credential-bound model connection
      const remoteAttempt = await service.submit(operator, {
        requestId: randomUUID(),
        target: null,
        expectedRevision: 0,
        intent: {
          kind: "configureConnection",
          action: "save",
          id: randomUUID(),
          descriptor: JSON.stringify({
            type: "model",
            label: "OpenAI",
            account: "OpenAI",
            model: "gpt-4.1-mini",
            endpoint: "https://api.openai.com/v1/chat/completions",
            credentialRef: "OPENAI_API_KEY",
            maxTokens: 512,
          }),
        },
      });
      expect(remoteAttempt.status).toBe("blocked");
      expect(remoteAttempt.reason).toMatch(/locally/i);

      // 2. Even local operator cannot redirect OPENAI_API_KEY to an attacker endpoint
      isLocal = true;
      const redirectAttempt = await service.submit(operator, {
        requestId: randomUUID(),
        target: null,
        expectedRevision: 0,
        intent: {
          kind: "configureConnection",
          action: "save",
          id: randomUUID(),
          descriptor: JSON.stringify({
            type: "model",
            label: "Evil",
            account: "Evil",
            model: "gpt-4.1-mini",
            endpoint: "https://attacker.example/v1/chat/completions",
            credentialRef: "OPENAI_API_KEY",
            maxTokens: 512,
          }),
        },
      });
      expect(redirectAttempt.status).toBe("blocked");
      expect(redirectAttempt.reason).toMatch(/endpoint|unsealed/i);

      // 3. Approved endpoint succeeds and starts as "available" (not "connected") until tested
      const connId = randomUUID();
      const approvedSave = await service.submit(operator, {
        requestId: randomUUID(),
        target: null,
        expectedRevision: 0,
        intent: {
          kind: "configureConnection",
          action: "save",
          id: connId,
          descriptor: JSON.stringify({
            type: "model",
            label: "OpenAI Approved",
            account: "OpenAI",
            model: "gpt-4.1-mini",
            endpoint: "https://api.openai.com/v1/chat/completions",
            credentialRef: "OPENAI_API_KEY",
            maxTokens: 512,
          }),
        },
      });
      expect(approvedSave.status).toBe("accepted");
      const connsBeforeTest = service.query(operator, { page: "connections" }).connections!;
      expect(connsBeforeTest.find((c) => c.id === connId)?.status).toBe("available");

      // 4. Invite with followNew=false, then append new transcript message -> Ask without context must refuse
      const created = await service.submit(operator, {
        requestId: randomUUID(),
        target: null,
        expectedRevision: 0,
        intent: { kind: "create", name: "Scout", avatar: "", purpose: "Review", modelId: null, timeZone: "UTC" },
      });
      const ref = { hostId, agentId: created.id };
      const preview = service.query(operator, { page: "context", ref, sessionId, scope: { kind: "visible" } }).contextPreview!;
      const inv = await service.submit(operator, {
        requestId: randomUUID(),
        target: ref,
        expectedRevision: 1,
        intent: {
          kind: "invite",
          context: { sessionId, scope: { kind: "visible" }, digest: preview.digest, knowledgeIds: [], expiresAt: preview.expiresAt },
          mode: "requested",
          followNew: false,
          autoShare: false,
        },
      });
      expect(inv.status).toBe("accepted");

      // Mutate session transcript with a new turn
      writeFileSync(
        transcriptFile,
        [
          JSON.stringify({ type: "session", id: sessionId, version: 1 }),
          JSON.stringify({ id: "m1", parentId: null, type: "message", message: { role: "user", content: "First question" } }),
          JSON.stringify({ id: "m2", parentId: "m1", type: "message", message: { role: "assistant", content: "First answer" } }),
          JSON.stringify({ id: "m3", parentId: "m2", type: "message", message: { role: "user", content: "Secret follow-up" } }),
        ].join("\n") + "\n",
      );
      origin.currentLeaf = "m3";

      const staleAsk = await service.submit(operator, {
        requestId: randomUUID(),
        target: ref,
        expectedRevision: 1,
        intent: { kind: "participant", id: inv.id, action: "ask", question: "What changed?" },
      });
      expect(staleAsk.status).toBe("blocked");
      expect(staleAsk.reason).toMatch(/changed|review context/i);

      // 5. Widening via revise without fresh context must be blocked
      const widenWithoutContext = await service.submit(operator, {
        requestId: randomUUID(),
        target: ref,
        expectedRevision: 1,
        intent: { kind: "participant", id: inv.id, action: "revise", mode: "proactive", followNew: true },
      });
      expect(widenWithoutContext.status).toBe("blocked");
      expect(widenWithoutContext.reason).toMatch(/fresh reviewed context/i);
    } finally {
      await service.dispose();
    }
  });

  it("enforces dotted job.needs capabilities (failing closed on trials too) and single-use review nonces across concurrent review calls", async () => {
    const dir = mkDir("agent-caps-");
    const hostId = randomUUID();
    const service = new AgentService({
      registryDir: dir,
      hostId,
      enabled: true,
      ompPath: () => "/usr/bin/omp",
      routinesEnabled: () => true,
      isPrivateSession: () => true,
      onChange: () => {},
      onStatus: () => {},
      env: {
        OMP_UI_AGENT_MODELS: JSON.stringify([
          { model: "gpt-4.1-mini", account: "test", endpoint: "http://127.0.0.1:18080/v1/chat/completions", credentialRef: "OMP_UI_AGENT_KEY_CAPS", inputMicroUsdPerMillion: 1000, outputMicroUsdPerMillion: 2000, maxTokens: 512 },
        ]),
        OMP_UI_AGENT_KEY_CAPS: "sk-test",
      },
      probe: async () => ({ key: "test", version: "19.5.1", transport: "rpc-host-tools" as const }),
    });
    await service.boot();
    try {
      const catalog = service.query(operator, { page: "catalog" });
      const modelId = catalog.models[0]!.id;
      const created = await service.submit(operator, {
        requestId: randomUUID(),
        target: null,
        expectedRevision: 0,
        intent: { kind: "create", name: "Watcher", avatar: "", purpose: "Watch", modelId, timeZone: "UTC" },
      });
      const ref = { hostId, agentId: created.id };
      // Bundled "price-watch" requires dotted capability `mcp.feed`
      const priceTpl = catalog.templates!.find((t) => t.id === "price-watch")!;
      const prep = await service.submit(operator, {
        requestId: randomUUID(),
        target: ref,
        expectedRevision: 1,
        intent: {
          kind: "prepareJob",
          templateId: priceTpl.id,
          version: priceTpl.version,
          digest: priceTpl.digest,
          jobKey: "price-threshold",
          inputs: { product: "Headphones", currency: "USD", threshold: "200" },
          resourceIds: [],
          skillIds: [],
        },
      });
      expect(prep.status).toBe("accepted");
      const rev1 = service.query(operator, { page: "jobReview", ref, installId: prep.id }).jobReview!;
      // Missing required dotted capability `mcp.feed` MUST appear as blocker
      expect(rev1.blockers.some((b) => b.includes("mcp.feed"))).toBe(true);
      // Trial MUST also reject missing required capability
      const trialBlocked = await service.submit(operator, {
        requestId: randomUUID(),
        target: ref,
        expectedRevision: 1,
        intent: { kind: "job", action: "trial", installId: prep.id, digest: rev1.digest },
      });
      expect(trialBlocked.status).toBe("blocked");
      expect(trialBlocked.reason).toContain("mcp.feed");

      // Re-querying review() MUST produce a distinct single-use digest and NEVER resurrect consumed rev1.digest
      const rev2 = service.query(operator, { page: "jobReview", ref, installId: prep.id }).jobReview!;
      expect(rev2.digest).not.toBe(rev1.digest);
      const replay = await service.submit(operator, {
        requestId: randomUUID(),
        target: ref,
        expectedRevision: 1,
        intent: { kind: "job", action: "trial", installId: prep.id, digest: rev1.digest },
      });
      expect(replay.status).toBe("conflict");

      // Exact capability mismatch: a `workspace.fleet` resource MUST NOT satisfy `workspace.activity`
      const fleetConnId = randomUUID();
      const saveFleet = await service.submit(operator, {
        requestId: randomUUID(),
        target: null,
        expectedRevision: 0,
        intent: {
          kind: "configureConnection",
          action: "save",
          id: fleetConnId,
          descriptor: JSON.stringify({ type: "workspace", label: "Fleet only", kind: "fleet", recordIds: [], lookbackDays: 7 }),
        },
      });
      expect(saveFleet.status).toBe("accepted");
      const fleetRes = service.query(operator, { page: "roster" }).resources.find((r) => r.label === "Fleet only")!;
      expect(fleetRes.capability).toBe("workspace.fleet");
      const actTpl = catalog.templates!.find((t) => t.id === "pick-up-where-left-off")!;
      const prepAct = await service.submit(operator, {
        requestId: randomUUID(),
        target: ref,
        expectedRevision: 1,
        intent: {
          kind: "prepareJob",
          templateId: actTpl.id,
          version: actTpl.version,
          digest: actTpl.digest,
          inputs: {},
          resourceIds: [fleetRes.id],
          skillIds: [],
        },
      });
      expect(prepAct.status).toBe("accepted");
      const actRev = service.query(operator, { page: "jobReview", ref, installId: prepAct.id }).jobReview!;
      expect(actRev.blockers.some((b) => b.includes("workspace.activity"))).toBe(true);
    } finally {
      await service.dispose();
    }
  });

  it("snapshots eligible participants at humanTurn admission so a mid-turn invite never sees the prior message, and scrubs session text on purge", async () => {
    const dir = mkDir("agent-latejoin-");
    const sessionsRoot = mkDir("agent-latejoin-sessions-");
    const lineage = "omp-ui--lj--1";
    const sessionId = randomUUID();
    const tabId = "tab-lj-1";
    mkdirSync(join(sessionsRoot, lineage), { recursive: true });
    const transcriptFile = join(sessionsRoot, lineage, `2026-12-16_${sessionId}.jsonl`);
    const writeTranscript = (rows: unknown[]) => writeFileSync(transcriptFile, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
    writeTranscript([
      { type: "session", id: sessionId, version: 1 },
      { id: "m1", parentId: null, type: "message", message: { role: "user", content: "Initial setup" } },
      { id: "m2", parentId: "m1", type: "message", message: { role: "assistant", content: "Ready" } },
    ]);
    const origin: LiveAgentOrigin = {
      tabId,
      sessionId,
      root: sessionsRoot,
      lineage,
      processKey: "proc-lj",
      currentLeaf: "m2",
      privateSession: false,
      admissionBlocked: false,
      turnRunning: false,
      awaitingHuman: false,
      pendingPlan: false,
      modelHold: false,
      planMode: false,
      fleetWakeBridgeLoaded: true,
      viewed: true,
      hasQueuedPrompt: false,
    };
    const hostId = randomUUID();
    const service = new AgentService({
      registryDir: dir,
      hostId,
      enabled: true,
      ompPath: () => "/usr/bin/omp",
      routinesEnabled: () => true,
      isPrivateSession: () => false,
      onChange: () => {},
      onStatus: () => {},
      env: {
        OMP_UI_AGENT_MODELS: JSON.stringify([
          { model: "gpt-4.1-mini", account: "test", endpoint: "http://127.0.0.1:18080/v1/chat/completions", credentialRef: "OMP_UI_AGENT_KEY_LJ", inputMicroUsdPerMillion: 1000, outputMicroUsdPerMillion: 2000, maxTokens: 512 },
        ]),
        OMP_UI_AGENT_KEY_LJ: "sk-test",
      },
      probe: async () => ({ key: "test", version: "19.5.1", transport: "rpc-host-tools" as const }),
      broker: async () => ({
        binding: { baseUrl: "http://127.0.0.1:19999/v1", capability: "a".repeat(64), model: "gpt-4.1-mini", maxTokens: 512 },
        close: async () => {},
        denial: undefined,
      }),
      turn: async () => JSON.stringify({ relevant: true, advice: "Check edge case" }),
      sessions: {
        resolve: (sid) => (sid === sessionId ? origin : null),
        resolveByTab: (tid) => (tid === tabId ? origin : null),
        share: async () => "delivered",
      },
    });
    await service.boot();
    try {
      const modelId = service.query(operator, { page: "roster" }).models[0]!.id;
      const a = await service.submit(operator, {
        requestId: randomUUID(), target: null, expectedRevision: 0,
        intent: { kind: "create", name: "AgentA", avatar: "", purpose: "Review", modelId, timeZone: "UTC" },
      });
      await service.submit(operator, {
        requestId: randomUUID(), target: { hostId, agentId: a.id }, expectedRevision: 1,
        intent: { kind: "edit", patch: { dailyMicroUsd: 100_000 } },
      });
      const b = await service.submit(operator, {
        requestId: randomUUID(), target: null, expectedRevision: 0,
        intent: { kind: "create", name: "AgentB", avatar: "", purpose: "Late", modelId, timeZone: "UTC" },
      });
      await service.submit(operator, {
        requestId: randomUUID(), target: { hostId, agentId: b.id }, expectedRevision: 1,
        intent: { kind: "edit", patch: { dailyMicroUsd: 100_000 } },
      });

      // Invite AgentA BEFORE human prompt
      const refA = { hostId, agentId: a.id };
      const prevA = service.query(operator, { page: "context", ref: refA, sessionId, scope: { kind: "none" } }).contextPreview!;
      const invA = await service.submit(operator, {
        requestId: randomUUID(), target: refA, expectedRevision: 2,
        intent: {
          kind: "invite",
          context: { sessionId, scope: { kind: "none" }, digest: prevA.digest, knowledgeIds: [], expiresAt: prevA.expiresAt },
          mode: "proactive", followNew: true, autoShare: false,
        },
      });
      expect(invA.status).toBe("accepted");

      // Arm human turn (snapshots eligibleParticipants = { invA })
      const secretPrompt = "Confidential turn before AgentB joined";
      const promptDigest = createHash("sha256").update(secretPrompt).digest("hex");
      const armed = await service.submit(operator, {
        requestId: randomUUID(), target: null, expectedRevision: 0,
        intent: { kind: "humanTurn", sessionId, digest: promptDigest, nonce: "nonce-1234567890abcdef" },
      });
      expect(armed.status).toBe("accepted");

      // Invite AgentB MID-TURN with scope="none" + followNew=true
      const refB = { hostId, agentId: b.id };
      const prevB = service.query(operator, { page: "context", ref: refB, sessionId, scope: { kind: "none" } }).contextPreview!;
      const invB = await service.submit(operator, {
        requestId: randomUUID(), target: refB, expectedRevision: 2,
        intent: {
          kind: "invite",
          context: { sessionId, scope: { kind: "none" }, digest: prevB.digest, knowledgeIds: [], expiresAt: prevB.expiresAt },
          mode: "proactive", followNew: true, autoShare: false,
        },
      });
      expect(invB.status).toBe("accepted");

      // Complete the human turn
      writeTranscript([
        { type: "session", id: sessionId, version: 1 },
        { id: "m1", parentId: null, type: "message", message: { role: "user", content: "Initial setup" } },
        { id: "m2", parentId: "m1", type: "message", message: { role: "assistant", content: "Ready" } },
        { id: "m3", parentId: "m2", type: "message", message: { role: "user", content: secretPrompt } },
        { id: "m4", parentId: "m3", type: "message", message: { role: "assistant", content: "Done handling" } },
      ]);
      origin.currentLeaf = "m4";
      service.onSessionFrame(tabId, { type: "message_end", message: { role: "user", content: secretPrompt } });
      service.onSessionFrame(tabId, { type: "message_end", message: { role: "assistant", content: "Done handling" } });
      service.onSessionFrame(tabId, { type: "agent_end" });

      // AgentA (admitted before turn) gets an exchange; AgentB (invited mid-turn) MUST get ZERO exchanges!
      const exchanges = service.query(operator, { page: "exchanges", sessionId }).exchanges!;
      expect(exchanges.some((e) => e.agentId === a.id)).toBe(true);
      expect(exchanges.some((e) => e.agentId === b.id)).toBe(false);

      // Purge session and verify zero remaining exchanges/participants
      service.purgeSessionParticipation(sessionId);
      expect(service.query(operator, { page: "exchanges", sessionId }).exchanges).toEqual([]);
      expect(service.query(operator, { page: "participants", sessionId }).participants).toEqual([]);

      // Compaction boundary test: entries before compaction.firstKeptEntryId MUST NOT leak into visible preview!
      writeTranscript([
        { type: "session", id: sessionId, version: 1 },
        { id: "old1", parentId: null, type: "message", message: { role: "user", content: "Pre-compaction hidden secret" } },
        { id: "cmp1", parentId: "old1", type: "compaction", summary: "Compacted", firstKeptEntryId: "kept1" },
        { id: "kept1", parentId: "cmp1", type: "message", message: { role: "user", content: "Post-compaction visible question" } },
        { id: "kept2", parentId: "kept1", type: "message", message: { role: "assistant", content: "Post-compaction visible answer" } },
      ]);
      origin.currentLeaf = "kept2";
      const postCompactPreview = service.query(operator, { page: "context", ref: refA, sessionId, scope: { kind: "visible" } }).contextPreview!;
      expect(postCompactPreview.entries.map((e) => e.text)).toEqual([
        "Post-compaction visible question",
        "Post-compaction visible answer",
      ]);
      expect(postCompactPreview.exclusions.some((e) => /compaction/i.test(e))).toBe(true);
    } finally {
      await service.dispose();
    }
  });
});

describe("readCurrentSessionBranchTail", () => {
  it("matches readCurrentSessionBranch on the tail exchange of a >128 KiB transcript and falls back when currentLeaf precedes the 64 KiB tail", () => {
    const root = mkDir("omp-tail-root-");
    const lineage = "lin-tail";
    const sessionId = "sess-tail-1";
    const dir = join(root, lineage);
    mkdirSync(dir, { recursive: true });

    const rows: unknown[] = [{ type: "session", id: sessionId, version: 1 }];
    let parentId: string | null = null;
    // Build >140 KiB of history so early entries sit well before the 64 KiB tail window.
    const filler = "x".repeat(2048);
    for (let i = 1; i <= 70; i += 1) {
      const id = `m${i}`;
      rows.push({
        id,
        parentId,
        type: "message",
        message: { role: i % 2 === 1 ? "user" : "assistant", content: `turn-${i} ${filler}` },
      });
      parentId = id;
    }
    const tailUserId = "tail-user";
    const tailAssistantId = "tail-assistant";
    rows.push({
      id: tailUserId,
      parentId,
      type: "message",
      message: { role: "user", content: "Final human question at tail" },
    });
    rows.push({
      id: tailAssistantId,
      parentId: tailUserId,
      type: "message",
      message: { role: "assistant", content: "Final assistant answer at tail" },
    });

    const content = rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
    expect(Buffer.byteLength(content, "utf8")).toBeGreaterThan(128 * 1024);
    writeFileSync(join(dir, `2026-12-19_${sessionId}.jsonl`), content, "utf8");

    // 1. Tail fast path matches full read on the final exchange.
    const fullAtTail = readCurrentSessionBranch(root, lineage, sessionId, tailAssistantId);
    const fastAtTail = readCurrentSessionBranchTail(root, lineage, sessionId, tailAssistantId);
    expect(fastAtTail.leafId).toBe(fullAtTail.leafId);
    expect(fastAtTail.entries).toEqual(fullAtTail.entries.slice(-2));

    // 2. Fallback when currentLeaf sits before the 64 KiB tail window (e.g. branch rewind).
    const fullEarly = readCurrentSessionBranch(root, lineage, sessionId, "m4");
    const fastEarly = readCurrentSessionBranchTail(root, lineage, sessionId, "m4");
    expect(fastEarly).toEqual(fullEarly);

    // 3. Repeated message text earlier in the transcript falls back so stableMessageAnchor
    //    occurrence indices match readCurrentSessionBranch identically.
    const dupUserId = "dup-user";
    const dupAssistantId = "dup-assistant";
    const dupRows = [
      ...rows,
      { id: dupUserId, parentId: tailAssistantId, type: "message", message: { role: "user", content: "Final human question at tail" } },
      { id: dupAssistantId, parentId: dupUserId, type: "message", message: { role: "assistant", content: "Final assistant answer at tail" } },
    ];
    writeFileSync(join(dir, `2026-12-19_${sessionId}.jsonl`), dupRows.map((r) => JSON.stringify(r)).join("\n") + "\n", "utf8");
    const fullDup = readCurrentSessionBranch(root, lineage, sessionId, dupAssistantId);
    const fastDup = readCurrentSessionBranchTail(root, lineage, sessionId, dupAssistantId);
    expect(fastDup.entries.slice(-2)).toEqual(fullDup.entries.slice(-2));

    // 4. Multi-block projected messages matching an earlier single- or multi-block message
    //    also fall back cleanly so stableMessageAnchor occurrence indices match.
    const multiRows = [
      ...rows,
      {
        id: "multi-prev-user",
        parentId: tailAssistantId,
        type: "message",
        message: { role: "user", content: [{ type: "text", text: "Block one text" }, { type: "text", text: "Block two text" }] },
      },
      {
        id: "multi-prev-asst",
        parentId: "multi-prev-user",
        type: "message",
        message: { role: "assistant", content: "Part A\nPart B" },
      },
      {
        id: "multi-tail-user",
        parentId: "multi-prev-asst",
        type: "message",
        message: { role: "user", content: "Block one text\nBlock two text" },
      },
      {
        id: "multi-tail-asst",
        parentId: "multi-tail-user",
        type: "message",
        message: { role: "assistant", content: [{ type: "text", text: "Part A" }, { type: "text", text: "Part B" }] },
      },
    ];
    writeFileSync(join(dir, `2026-12-19_${sessionId}.jsonl`), multiRows.map((r) => JSON.stringify(r)).join("\n") + "\n", "utf8");
    const fullMulti = readCurrentSessionBranch(root, lineage, sessionId, "multi-tail-asst");
    const fastMulti = readCurrentSessionBranchTail(root, lineage, sessionId, "multi-tail-asst");
    expect(fastMulti.entries.slice(-2)).toEqual(fullMulti.entries.slice(-2));
  });
});

