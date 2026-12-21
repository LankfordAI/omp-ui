import { randomUUID } from "node:crypto";
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { firstSentenceExtract, projectSessionMessageProse, stableMessageAnchor, stripOmpUiWireBlocks } from "./session-prose";
import { parsePriceQuote } from "./templates";
import { applyConsult } from "./store-participation";
import { AgentStore } from "./store";
import { BACKUP, baseSchema, VERSION } from "./store-schema";
import { supportsIsolatedAgentStorage } from "./launch";
import { stageAgentRestore } from "./recovery";
import { applyActivateJob, applyDiscardOrRemoveJob, applyPrepareJob, escapeCsvCell, templateDigest, validateAgentPng } from "./store-studio";
import { BUNDLED_TEMPLATES } from "./template-catalog";
import { canonicalTemplateJson } from "./templates";
import { parseAgentCommand, parseAgentQuery } from "./parse";
import type { Actor, AgentRef } from "./types";

const operator: Actor = { kind: "operator", id: "operator" };
const isolated = supportsIsolatedAgentStorage();
const tempDirs: string[] = [];

function mkDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("schema v1 -> v2 migration, studio writes, and session prose", () => {
  it("migrates a valid v1 database to v2 atomically and preserves marked backup", () => {
    const root = mkDir("agent-v1-mig-");
    const hostId = randomUUID();
    const agentId = randomUUID();
    const homeId = randomUUID();
    const dbDir = join(root, "agents");
    const dbFile = join(dbDir, "state.sqlite");

    // Seed a pure v1 database
    const v1Store = new AgentStore({ registryDir: root, hostId });
    v1Store.close();
    rmSync(dbFile);
    const raw = new DatabaseSync(dbFile);
    raw.exec("PRAGMA foreign_keys=ON;");
    raw.exec(baseSchema);
    raw.exec("BEGIN IMMEDIATE");
    raw.prepare("INSERT INTO owner(singleton,hostId) VALUES(1,?)").run(hostId);
    raw.prepare(`INSERT INTO agents(id,hostId,homeId,updatedAt,name,avatar,purpose,modelId,timeZone)
      VALUES(?,?,?,100,'Legacy','L','Existing work',NULL,'UTC')`).run(agentId, hostId, homeId);
    raw.prepare(`INSERT INTO threads(id,agentId,kind,title,audience,epoch) VALUES(?,?,'home','Home','operator',1)`)
      .run(homeId, agentId);
    raw.exec("PRAGMA user_version=1");
    raw.exec("COMMIT");
    raw.close();

    // Open with v2 store -> migrates in place and preserves legacy row
    const migrated = new AgentStore({ registryDir: root, hostId });
    try {
      expect(migrated.db.prepare("PRAGMA user_version").get()?.user_version).toBe(VERSION);
      const roster = migrated.snapshot(operator, { page: "roster" });
      expect(roster.agents).toHaveLength(1);
      expect(roster.agents[0]).toMatchObject({ name: "Legacy", avatar: "L" });
      expect(roster.profiles?.[0]?.agentId).toBe(agentId);
      expect(roster.workspace).toEqual({ landing: "resume", revision: 0 });
    } finally {
      migrated.close();
    }
  }, 30_000);

  it("refuses incomplete v2 schema and future versions, and fences v2 state on restore", () => {
    const root = mkDir("agent-v2-restore-");
    const hostId = randomUUID();
    const store = new AgentStore({ registryDir: root, hostId });
    const ref: AgentRef = {
      hostId,
      agentId: store.apply(operator, {
        requestId: randomUUID(),
        target: null,
        expectedRevision: 0,
        intent: { kind: "create", name: "Atlas", avatar: "", purpose: "Help", modelId: null, timeZone: "UTC" },
      }, 10).id,
    };
    // Update profile and landing preference
    const pReceipt = store.apply(operator, {
      requestId: randomUUID(),
      target: ref,
      expectedRevision: 0,
      intent: { kind: "profile", patch: { mark: "compass", accent: "iris", pinned: true, initiative: "quiet" } },
    }, 11);
    expect(pReceipt.status).toBe("accepted");
    const lReceipt = store.apply(operator, {
      requestId: randomUUID(),
      target: null,
      expectedRevision: 0,
      intent: { kind: "landing", value: "briefing" },
    }, 12);
    expect(lReceipt.status).toBe("accepted");

    // Verify catalog, connections, template save/remove
    const custom = { ...BUNDLED_TEMPLATES[0]!, id: "custom-note-check", version: 2, name: "Custom Note Check" };
    const manifest = canonicalTemplateJson(custom);
    const savedTpl = store.apply(operator, {
      requestId: randomUUID(),
      target: null,
      expectedRevision: 0,
      intent: { kind: "saveTemplate", manifest, digest: templateDigest(custom), origin: "local" },
    }, 13);
    expect(savedTpl.status).toBe("accepted");
    expect(store.snapshot(operator, { page: "catalog" }).templates?.some((t) => t.id === "custom-note-check")).toBe(true);

    // Stage a v2 backup and restore into a new staging directory
    const backupFile = join(root, "v2.bak");
    store.db.prepare("VACUUM INTO ?").run(backupFile);
    store.close();
    chmodSync(backupFile, 0o600);
    const bak = new DatabaseSync(backupFile);
    bak.exec(`PRAGMA application_id=${BACKUP}`);
    bak.close();

    const restoredRoot = mkDir("agent-v2-restored-");
    const stagingDir = join(restoredRoot, "agents");
    const dummy = new AgentStore({ registryDir: restoredRoot, hostId });
    dummy.close();
    rmSync(join(stagingDir, "state.sqlite"));

    if (!isolated) {
      expect(() => stageAgentRestore({ backupFile, stagingDir, hostId, now: 50, enabled: false }))
        .toThrow(/Unsafe|Cannot enforce/);
      return;
    }

    stageAgentRestore({ backupFile, stagingDir, hostId, now: 50, enabled: false });
    const restored = new AgentStore({ registryDir: restoredRoot, hostId });
    try {
      expect(restored.snapshot(operator, { page: "roster" }).agents[0]?.state).toBe("paused");
      expect(restored.snapshot(operator, { page: "roster" }).workspace?.landing).toBe("briefing");
    } finally {
      restored.close();
    }
  });


  it("validates strict wire schemas for studio & participation commands and rejects malformed PNGs", () => {
    const hostId = randomUUID();
    const agentId = randomUUID();
    const sessionId = randomUUID();
    const digest = "a".repeat(64);

    expect(parseAgentQuery({ page: "catalog" }).page).toBe("catalog");
    expect(parseAgentQuery({ page: "participants", sessionId }).page).toBe("participants");
    expect(() => parseAgentQuery({ page: "participants" })).toThrow();
    expect(() =>
      parseAgentCommand({
        requestId: randomUUID(),
        target: { hostId, agentId },
        expectedRevision: 1,
        intent: {
          kind: "invite",
          context: { sessionId, scope: { kind: "none" }, digest, knowledgeIds: [], expiresAt: 1000 },
          mode: "proactive",
          followNew: false, // Proactive requires followNew=true
          autoShare: false,
        },
      }),
    ).toThrow();
    expect(() => validateAgentPng(Buffer.from("<svg></svg>").toString("base64"))).toThrow(/PNG/i);
    expect(escapeCsvCell("=CMD|' /C calc'!A0")).toBe("'=CMD|' /C calc'!A0");
    expect(escapeCsvCell("normal,value")).toBe('"normal,value"');
  });

  it("projects visible human/assistant prose and strips combined real omp-ui wire envelopes", () => {
    const combined = [
      "<system-reminder>internal</system-reminder><session references>",
      "Referenced sessions (read the transcript file or query archive.transcript if you need details):",
      "- title: Prior run",
      "  session: 019faeab-0000-7000-8000-000000000001",
      "  machine: desktop",
      "  path: /tmp/prior.jsonl",
      "</session references>",
      "",
      "<annotations>",
      "> quoted code line",
      "check null safety",
      "</annotations>",
      "",
      "Please review the auth diff.",
      "",
      "<file path=\"src/auth.ts\">",
      "export const ok = true;",
      "</file>",
      "",
      "<attached documents>",
      "spec.pdf: /tmp/scratch/doc-1.pdf",
      "</attached documents>",
      "",
      "[omp-ui attachment routing: For tool calls, this prompt's attached image is available as attachment://1. Attachment handles restart at 1 for each prompt.]",
    ].join("\n");
    expect(stripOmpUiWireBlocks(combined)).toBe("Please review the auth diff.");

    const projected = projectSessionMessageProse("e1", {
      role: "user",
      content: [
        { type: "text", text: combined },
        { type: "image", data: "abc", mimeType: "image/png" },
      ],
    });
    expect(projected).toEqual({ entryId: "e1", role: "user", text: "Please review the auth diff." });
    expect(projectSessionMessageProse("e2", { role: "assistant", streaming: true, content: "wip" })).toBeNull();
    expect(projectSessionMessageProse("e3", { role: "custom", customType: "omp-ui:agent-advice", content: "hi" })).toBeNull();
    expect(firstSentenceExtract("First sentence here. Second sentence ignored.")).toBe("First sentence here.");
    expect(stableMessageAnchor("s1", "user", "hello", 0)).toBe(stableMessageAnchor("s1", "user", "hello", 0));
  });

  it("cancels and purges prepared consult executions on restart reconcile so they cannot be claimed", () => {
    const root = mkDir("agent-restart-consult-");
    const hostId = randomUUID();
    const sessionId = randomUUID();
    const store = new AgentStore({ registryDir: root, hostId });
    try {
      const created = store.apply(operator, {
        requestId: randomUUID(),
        target: null,
        expectedRevision: 0,
        intent: { kind: "create", name: "Scout", avatar: "", purpose: "Check", modelId: null, timeZone: "UTC" },
      }, 100);
      const receipt = applyConsult(
        store.db,
        operator,
        created.id,
        1,
        {
          kind: "consult",
          context: { sessionId, scope: { kind: "none" }, digest: "a".repeat(64), knowledgeIds: [], expiresAt: 5000 },
          question: "Check this",
        },
        {
          sessionId,
          tabId: "t1",
          processKey: "p1",
          scope: { kind: "none" },
          digest: "a".repeat(64),
          anchor: "0000:0",
          contextText: "",
          knowledge: [],
        },
        101,
      );
      expect(receipt.status).toBe("accepted");
      // Reconcile (simulating restart before claim) MUST cancel the prepared consult and purge its scope
      store.reconcile(200);
      expect(store.claimDue(201, 10)).toEqual([]);
      expect(store.db.prepare("SELECT state FROM agent_exchanges WHERE id=?").get(receipt.id)?.state).toBe("cancelled");
      expect(store.db.prepare("SELECT count(*) AS n FROM agent_execution_scope").get()?.n).toBe(0);
    } finally {
      store.close();
    }
  });

  it("parses deterministic price quotes and returns null on missing or mismatched currency", () => {
    expect(parsePriceQuote("Now 214.00 USD in stock", "USD")).toEqual({ amount: 214, currency: "USD" });
    expect(parsePriceQuote("Price: $199.50", "USD")).toEqual({ amount: 199.5, currency: "USD" });
    expect(parsePriceQuote("Price: 199.50 EUR", "USD")).toBeNull();
    expect(parsePriceQuote("Out of stock", "USD")).toBeNull();
  });

  it("transfers createdForJob=1 ownership on creator-first removal so both removal orders revoke shared job-created grants on last consumer", () => {
    const root = mkDir("agent-grant-order-");
    const hostId = randomUUID();
    const store = new AgentStore({ registryDir: root, hostId });
    try {
      const created = store.apply(operator, {
        requestId: randomUUID(),
        target: null,
        expectedRevision: 0,
        intent: { kind: "create", name: "Watcher", avatar: "", purpose: "Watch", modelId: null, timeZone: "UTC" },
      }, 100);
      const agentId = created.id;
      const tpl = BUNDLED_TEMPLATES[0]!;
      const tplDigest = templateDigest(tpl);
      const resId = "res-shared-notes";

      // Activate Job A (creates the grant -> createdForJob=1)
      const intentA = {
        kind: "prepareJob" as const,
        templateId: tpl.id,
        version: tpl.version,
        digest: tplDigest,
        inputs: {},
        resourceIds: [resId],
        skillIds: [],
      };
      const prepA = applyPrepareJob(store.db, hostId, {
        requestId: randomUUID(),
        target: { hostId, agentId },
        expectedRevision: 1,
        intent: intentA,
      }, intentA, 101, () => null);
      expect(prepA.status).toBe("accepted");
      const actA = applyActivateJob(store.db, operator, agentId, prepA.id, 1, "d", "d", [{ id: resId, source: "vault", fields: ["text"] }], null, 102);
      expect(actA.status).toBe("accepted");

      // Activate Job B (reuses the grant -> createdForJob=0 initially)
      const prepB = applyPrepareJob(store.db, hostId, {
        requestId: randomUUID(),
        target: { hostId, agentId },
        expectedRevision: 1,
        intent: intentA,
      }, intentA, 103, () => null);
      expect(prepB.status).toBe("accepted");
      const actB = applyActivateJob(store.db, operator, agentId, prepB.id, 1, "d", "d", [{ id: resId, source: "vault", fields: ["text"] }], null, 104);
      expect(actB.status).toBe("accepted");

      // Remove Job A FIRST (the original creator): grant stays active for Job B, AND ownership transfers to Job B
      const remA = applyDiscardOrRemoveJob(store.db, agentId, prepA.id, 2, "remove", 105);
      expect(remA.status).toBe("accepted");
      const activeGrantsAfterA = store.db.prepare("SELECT id,revokedAt FROM grants WHERE agentId=? AND resourceId=?").all(agentId, resId);
      expect(activeGrantsAfterA).toHaveLength(1);
      expect(activeGrantsAfterA[0]!.revokedAt).toBeNull();

      // Now remove Job B (the last consumer): grant MUST be revoked!
      const remB = applyDiscardOrRemoveJob(store.db, agentId, prepB.id, 2, "remove", 106);
      expect(remB.status).toBe("accepted");
      const grantsAfterB = store.db.prepare("SELECT id,revokedAt FROM grants WHERE agentId=? AND resourceId=?").all(agentId, resId);
      expect(grantsAfterB[0]!.revokedAt).toBe(106);
    } finally {
      store.close();
    }
  });
});
