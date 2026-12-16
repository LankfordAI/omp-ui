import { describe, expect, it } from "vitest";
import { parseAgentCommand, parseAgentQuery } from "./parse";
import type { AgentIntent, AgentRef, Command } from "./types";

const requestId = "8513246e-ab67-4ea5-8ecc-c5b0d38b7652";
const hostId = "59d93fbb-11ee-43cb-911a-68345ea13500";
const agentId = "5a8bec2b-a4e6-4980-8391-bf7dbf36d75c";
const id = "a6930b4b-3a67-4d90-94ce-6a8879599ba4";
const ref = { hostId, agentId };
const base = { requestId, expectedRevision: 0, target: ref };
const create = { kind: "create", name: "Reader", avatar: "", purpose: "Review", modelId: null, timeZone: "UTC" } as const;
const grant = { source: "project", resourceId: id, verb: "read", fields: ["title"], effect: "allow", expiresAt: null } as const;
const item = { summary: "Read", quote: "", urgent: false, dueAt: null, condition: { grantId: id, op: "changed", value: "" } } as const;
const binding = { id, agentId, kind: "telegram", accountId: "primary", recipientId: "-123", enabled: true, revision: 0 } as const;
const upsert = { kind: "manageSchedule", action: "upsert", itemId: id } as const;
const schedule = { timeZone: "America/New_York", enabled: true, locked: true, schedule: { kind: "cron", expr: "30 2 * * 1-5" } } as const;
const digest = "1".repeat(64);

function submit(intent: unknown, target: AgentRef | null = ref): Command {
  return parseAgentCommand({ ...base, target, intent });
}

describe("agent queries", () => {
  it("defaults only the page size and preserves cursor zero and explicit maximum", () => {
    expect(parseAgentQuery({ page: "roster" })).toEqual({ page: "roster", limit: 50 });
    const query = { page: "thread", ref, threadId: id, cursor: 0, limit: 100 };
    expect(parseAgentQuery(query)).toEqual(query);
  });

  it("rejects unknown pages, authorities, invalid scope and unbounded paging", () => {
    for (const query of [null, [], {}, { page: "admin" }, { page: "agent", ref: { ...ref, hostId: "local" } },
      { page: "thread", threadId: "../thread" }, { page: "roster", actor: {} }, { page: "queue", cursor: -1 },
      { page: "briefing", cursor: Number.MAX_SAFE_INTEGER + 1 }, { page: "activity", cursor: NaN },
      ...[0, 1.5, 101, Infinity, null, "50"].map(limit => ({ page: "memory", limit }))]) {
      expect(() => parseAgentQuery(query)).toThrow();
    }
  });
});

describe("agent commands", () => {
  it("decodes owner and targeted operations without granting new privileges", () => {
    const global: AgentIntent[] = [create, { kind: "stopAll" }, { kind: "setPrimary", ref }, { kind: "setPrimary", ref: null },
      { kind: "promote", sessionId: id, name: "Reader", messageIds: [id], knowledgeIds: [], suggestions: [] },
      { kind: "previewImport", format: "hermes", files: [{ name: "skills/x/SKILL.md", text: "Review" }] },
      { kind: "confirmImport", digest, name: "Reader", selected: [digest], replace: [] }];
    const targeted: AgentIntent[] = [
      { kind: "edit", patch: { mode: "observe", dailyMicroUsd: 0, vacation: true, modelId: id } },
      { kind: "grant", grant: { ...grant, fields: ["title"] } }, { kind: "revoke", grantId: id },
      { kind: "pause" }, { kind: "resume" }, { kind: "archive" }, { kind: "restore" }, { kind: "stop" },
      { kind: "send", text: "hello", threadId: id, contextIds: [id], originSessionId: id },
      { kind: "startTopic", title: "hello" }, { kind: "decide", decisionId: id, digest, verdict: "decline" },
      { kind: "manageItem", action: "assign", value: item }, { kind: "manageItem", action: "edit", value: item, itemId: id },
      { kind: "manageItem", action: "dismiss", itemId: id }, { ...upsert, value: schedule },
      { ...upsert, value: { ...schedule, schedule: { kind: "once", atMs: 1_900_000_000_000 } } },
      { ...upsert, action: "associate", routineId: "AbCdEfGhIjKlMnOpQrStUv", digest: "a".repeat(64) }, { ...upsert, action: "unlink" },
      { kind: "editKnowledge", title: "Info", text: "fact", knowledgeKind: "fact", enabled: false },
      { kind: "revert", id, version: 1 }, { kind: "forget", id }, { kind: "manageBinding", action: "connect", binding },
    ];
    for (const intent of global) expect(submit(intent, null)).toEqual({ ...base, target: null, intent });
    for (const intent of targeted) expect(submit(intent)).toEqual({ ...base, intent });
    const input = { kind: "send", text: "hello", contextIds: [id] };
    const result = submit(input);
    input.contextIds.push(requestId);
    expect(result.intent).toMatchObject({ contextIds: [id] });
  });

  it("rejects prototype pollution, invisible, inherited, accessor and decorated values at any depth", () => {
    let getterRan = false;
    const getter = { get mode() { getterRan = true; return "act"; } };
    for (const patch of [JSON.parse('{"__proto__":{"admin":true},"mode":"observe"}'), { constructor: {}, mode: "act" },
      Object.assign(Object.create({ admin: true }), { mode: "act" }), Object.defineProperty({ mode: "act" }, "admin", { value: true }),
      { mode: "act", [Symbol()]: true }, getter, new Date(), [], { mode: undefined }]) {
      expect(() => submit({ kind: "edit", patch })).toThrow();
    }
    expect(getterRan).toBe(false);
    for (const contextIds of [Array(3), Object.assign([id], { actor: "operator" }), Array(257).fill(id)]) {
      expect(() => submit({ kind: "send", text: "ok", contextIds })).toThrow();
    }
  });

  it("rejects injected actors, authority, paths and non-UUID identities without reflecting secrets", () => {
    const command = { ...base, intent: { kind: "stop" } };
    for (const fields of [{ actor: "operator" }, { expectedRevision: -1 }, { expectedRevision: 1.2 }, { requestId: "request" },
      { target: null }, { target: { ...ref, agentId: "name" } }, { target: { ...ref, role: "operator" } }]) {
      expect(() => parseAgentCommand({ ...command, ...fields })).toThrow();
    }
    for (const intent of [create, { kind: "stopAll" }, { kind: "edit", patch: { modelId: "../bad/model" } },
      { kind: "edit", patch: { mode: "observe", epoch: 2 } }, { kind: "send", text: "ok", cwd: "/private" },
      { kind: "grant", grant: { ...grant, resourceId: "../project" } }, { kind: "grant", grant: { ...grant, actor: "operator" } },
      { kind: "grant", grant: { ...grant, fields: ["__proto__"] } }, { kind: "revoke", grantId: "invalid" },
      { kind: "manageBinding", action: "connect", binding: { ...binding, agentId: hostId } },
      { kind: "manageBinding", action: "connect", binding: { ...binding, secret: "do-not-echo" } }]) {
      expect(() => submit(intent)).toThrow(/^invalid agent/);
    }
    expect(() => submit({ kind: "stop", "do-not-echo": "secret" })).toThrow(/^invalid agent intent$/);
  });

  it("fails closed on unknown enums and malformed operation-specific payloads", () => {
    for (const intent of [{ kind: "terminate" }, { kind: "edit", patch: {} }, { kind: "edit", patch: { mode: "build" } },
      { kind: "edit", patch: { dailyCalls: Infinity } }, { kind: "edit", patch: { frequencyMinutes: 14 } },
      { kind: "grant", grant: { ...grant, source: "host" } }, { kind: "grant", grant: { ...grant, effect: "yes" } },
      { kind: "grant", grant: { ...grant, verb: "execute" } }, { kind: "decide", decisionId: id, digest, verdict: "yes" },
      { kind: "manageItem", action: "edit", itemId: id }, { kind: "manageItem", action: "assign", itemId: id, value: item },
      { kind: "manageItem", action: "assign", value: { ...item, condition: { ...item.condition, grantId: "path" } } },
      { kind: "manageItem", action: "accept", itemId: id, value: item }, { kind: "manageBinding", action: "sign", binding }]) {
      expect(() => submit(intent)).toThrow();
    }
  });

  it("distinguishes Unicode character limits from UTF-8 byte limits and rejects malformed text", () => {
    const name = "𐐀".repeat(80);
    const instructions = "文".repeat(20_000);
    const text = "𐐀".repeat(16_384);
    expect(submit({ ...create, name }, null).intent).toMatchObject({ name });
    expect(submit({ kind: "edit", patch: { instructions } }).intent).toMatchObject({ patch: { instructions } });
    expect(submit({ kind: "send", text }).intent).toMatchObject({ text });
    for (const value of ["   ", name + "a", "a\nb"]) expect(() => submit({ ...create, name: value }, null)).toThrow();
    expect(() => submit({ kind: "edit", patch: { instructions: instructions + "a" } })).toThrow();
    for (const bad of [text + "!", "文".repeat(22_000), "\ud800", "a\0b", "   "]) {
      expect(() => submit({ kind: "send", text: bad })).toThrow();
    }
  });

  it("accepts canonical omp model selectors and valid thinking levels, and rejects malformed ones", () => {
    for (const selector of [
      "anthropic/claude-fable-5",
      "openrouter/google/gemini-4-neon",
      "openrouter/openai/gpt-5:exacto",
      "local.vllm/org/model@v2",
    ]) {
      expect(submit({ ...create, modelId: selector, thinkingLevel: "high" }, null).intent)
        .toMatchObject({ modelId: selector, thinkingLevel: "high" });
      expect(submit({ kind: "edit", patch: { modelId: selector, thinkingLevel: "auto" } }).intent)
        .toMatchObject({ patch: { modelId: selector, thinkingLevel: "auto" } });
    }
    expect(submit({ ...create, modelId: null, thinkingLevel: null }, null).intent)
      .toMatchObject({ modelId: null, thinkingLevel: null });
    for (const badSelector of [
      "",
      "bare-model",
      "provider/",
      "/model",
      "provider/model/",
      "provider/model:",
      "provider/bad space",
      "provider/a..b",
      " provider/model",
      "provider/model\n",
      "-provider/model",
    ]) {
      expect(() => submit({ kind: "edit", patch: { modelId: badSelector } })).toThrow(/^invalid agent/);
    }
    for (const badThinking of ["High", "ultra", "", "none"]) {
      expect(() => submit({ kind: "edit", patch: { thinkingLevel: badThinking } })).toThrow(/^invalid agent/);
    }
  });

  it("uses the schedule grammar and requires the correct action-specific arguments", () => {
    for (const value of [undefined, { ...schedule, timeZone: "Moon/Fake" }, { ...schedule, timeZone: "+03:30" },
      { ...schedule, locked: 1 }, { ...schedule, schedule: { kind: "once", atMs: 1.5 } },
      { ...schedule, schedule: { kind: "once", atMs: 100, expr: "@daily" } },
      ...["60 3 * * *", "constructor", "0 8 * *", "@never"].map(expr => ({ ...schedule, schedule: { kind: "cron", expr } }))]) {
      expect(() => submit({ ...upsert, value })).toThrow();
    }
    expect(() => submit({ ...upsert, action: "associate" })).toThrow();
    expect(() => submit({ ...upsert, action: "delete", value: schedule })).toThrow();
    expect(() => submit({ ...upsert, action: "run", routineId: id })).toThrow();
  });

  it("bounds import file count, byte sizes and relative names before any preview", () => {
    const file = { name: "SOUL.md", text: "文" };
    const mib = "𐐀".repeat(262_144);
    const maxFiles = Array.from({ length: 8 }, (_, i) => ({ name: `memory/${i}.md`, text: mib }));
    const preview = submit({ kind: "previewImport", format: "openclaw", files: maxFiles }, null);
    expect(preview.intent).toEqual({ kind: "previewImport", format: "openclaw", files: maxFiles });
    for (const files of [[], [file, file], [file, { ...file, name: "soul.MD" }], [{ ...file, text: mib + "x" }],
      [...maxFiles, file], Array.from({ length: 257 }, (_, i) => ({ ...file, name: `${i}.md` })),
      ...["../x.md", "/x.md", "C:\\x.md", "a//x.md", "a/../x.md", "x.sh", "bundle.zip"].map(name => [{ ...file, name }])]) {
      expect(() => submit({ kind: "previewImport", format: "openclaw", files }, null)).toThrow();
    }
  });
});
