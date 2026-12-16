import { randomUUID } from "node:crypto";
import { once } from "node:events";
import * as fs from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { resolveOmpBinary } from "@omp-ui/core";
import { hash } from "@omp-ui/core/agents/store";
import { templateDigest } from "@omp-ui/core/agents/store-studio";
import { BUNDLED_TEMPLATES } from "@omp-ui/core/agents/template-catalog";
import { AgentService } from "./agents/service";
import type { LiveAgentOrigin } from "./agents/session-context";

const operator = { kind: "operator", id: "operator" } as const;

describe("agent-participation live isolated execution", () => {
  it("runs a real isolated trial and session consultation against a local scripted provider without leaking ambient tools", async () => {
    const ompPath = resolveOmpBinary();
    if (!ompPath) throw new Error("Real omp binary required for live test");

    const requests: Array<{ body: string; auth: string | undefined }> = [];
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        requests.push({ body, auth: req.headers.authorization });
        const content = body.includes("trial-read-only")
          ? "Trial summary: 1 open commitment found."
          : "Consultation advice: add a composite index on (sessionId, agentId).";
        const chunk = {
          id: "chatcmpl-live-1",
          object: "chat.completion.chunk",
          model: "scripted-live",
          created: 0,
          choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: "stop" }],
          usage: { prompt_tokens: 40, completion_tokens: 15, total_tokens: 55 },
        };
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.end(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`);
      });
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("Missing listener address");
    const port = addr.port;

    const root = fs.mkdtempSync(join(tmpdir(), "agent-live-part-"));
    const sessionsRoot = join(root, "sessions");
    const lineage = "omp-ui--live--1";
    const sessionId = randomUUID();
    const tabId = "tab-live-1";
    fs.mkdirSync(join(sessionsRoot, lineage), { recursive: true });
    fs.writeFileSync(
      join(sessionsRoot, lineage, `2026-12-16_${sessionId}.jsonl`),
      [
        JSON.stringify({ type: "session", id: sessionId, version: 1 }),
        JSON.stringify({ id: "u1", parentId: null, type: "message", message: { role: "user", content: "How should we index agent_participants?" } }),
        JSON.stringify({ id: "a1", parentId: "u1", type: "message", message: { role: "assistant", content: "We currently scan by sessionId." } }),
      ].join("\n") + "\n",
    );

    const origin: LiveAgentOrigin = {
      tabId,
      sessionId,
      root: sessionsRoot,
      lineage,
      processKey: "live-proc-1",
      currentLeaf: "a1",
      privateSession: false,
      admissionBlocked: false,
      turnRunning: false,
      awaitingHuman: false,
      pendingPlan: false,
      modelHold: false,
      planMode: false,
      fleetWakeBridgeLoaded: true,
    };
    const shared: string[] = [];
    const hostId = randomUUID();
    const env: NodeJS.ProcessEnv = {
      OMP_UI_AGENT_MODELS: JSON.stringify([{
        model: "scripted-live",
        account: "Fixture",
        endpoint: `http://127.0.0.1:${port}/v1/chat/completions`,
        credentialRef: "OMP_UI_AGENT_KEY_LIVE",
        maxTokens: 256,
      }]),
      OMP_UI_AGENT_KEY_LIVE: "live-fixture-secret-key",
    };

    const service = new AgentService({
      registryDir: root,
      hostId,
      enabled: true,
      ompPath: () => ompPath,
      routinesEnabled: () => false,
      isPrivateSession: (sid) => sid !== sessionId,
      onChange: () => {},
      onStatus: () => {},
      env,
      sessions: {
        resolve: (sid) => (sid === sessionId ? origin : null),
        resolveByTab: (tid) => (tid === tabId ? origin : null),
        share: async (_origin, _card, text) => {
          shared.push(text);
          return "delivered";
        },
      },
    });

    try {
      await service.boot();
      expect(service.features()).toMatchObject({ isolation: "verified", workspaceVersion: 1 });
      const modelId = service.query(operator, { page: "roster" }).models[0]!.id;

      const created = await service.submit(operator, {
        requestId: randomUUID(),
        target: null,
        expectedRevision: 0,
        intent: { kind: "create", name: "Atlas", avatar: "", purpose: "Help", modelId, timeZone: "UTC" },
      });
      expect(created.status).toBe("accepted");
      const ref = { hostId, agentId: created.id };

      // 1. Live restricted trial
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
          inputs: { notes: "Send status update to Sam" },
          resourceIds: [],
          skillIds: [],
        },
      });
      const rev = service.query(operator, { page: "jobReview", ref, installId: prep.id }).jobReview!;
      const trial = await service.submit(operator, {
        requestId: randomUUID(),
        target: ref,
        expectedRevision: prep.revision,
        intent: { kind: "job", action: "trial", installId: prep.id, digest: rev.digest },
      });
      expect(trial.status).toBe("accepted");

      const trialDeadline = Date.now() + 25_000;
      while (Date.now() < trialDeadline) {
        const inst = service.query(operator, { page: "installs", ref }).installs?.[0];
        if (inst?.stage === "tried") break;
        await new Promise((r) => setTimeout(r, 100));
      }
      expect(service.query(operator, { page: "installs", ref }).installs?.[0]?.stage).toBe("tried");
      expect(service.query(operator, { page: "agent", ref }).grants).toHaveLength(0);

      // 2. Live session consultation -> stays unshared until Share
      const preview = service.query(operator, {
        page: "context",
        ref,
        sessionId,
        scope: { kind: "visible" },
      }).contextPreview!;
      const consult = await service.submit(operator, {
        requestId: randomUUID(),
        target: ref,
        expectedRevision: 1,
        intent: {
          kind: "consult",
          context: { sessionId, scope: { kind: "visible" }, digest: preview.digest, knowledgeIds: [], expiresAt: preview.expiresAt },
          question: "Should we add an index?",
        },
      });
      expect(consult.status).toBe("accepted");

      let exchange = service.query(operator, { page: "exchanges", sessionId }).exchanges?.find((e) => e.id === consult.id);
      const consultDeadline = Date.now() + 25_000;
      while (exchange?.state === "pending" && Date.now() < consultDeadline) {
        await new Promise((r) => setTimeout(r, 100));
        exchange = service.query(operator, { page: "exchanges", sessionId }).exchanges?.find((e) => e.id === consult.id);
      }
      expect(exchange?.state).toBe("ready");
      expect(exchange?.reply).toContain("composite index");
      expect(shared).toHaveLength(0);

      // Explicit share delivers once
      const shareRes = await service.submit(operator, {
        requestId: randomUUID(),
        target: ref,
        expectedRevision: exchange!.revision,
        intent: { kind: "exchange", id: exchange!.id, action: "share", digest: hash(exchange!.reply!) },
      });
      expect(shareRes.status).toBe("accepted");
      expect(shared).toHaveLength(1);
      expect(shared[0]).toContain("composite index");

      // Upstream provider received the owner credential only through the broker, never in prompt text
      expect(requests.length).toBeGreaterThanOrEqual(2);
      for (const req of requests) {
        expect(req.auth).toBe("Bearer live-fixture-secret-key");
        expect(req.body).not.toContain("live-fixture-secret-key");
      }
    } finally {
      await service.dispose();
      server.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 90_000);
});
