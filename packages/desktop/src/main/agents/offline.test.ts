import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentIntent, AgentRef } from "@omp-ui/core/agents/types";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AgentService } from "./service";

const operator = { kind: "operator", id: "operator" } as const;
const noon = Date.parse("2026-12-16T12:00:00Z");
const hostId = randomUUID();
let registryDir: string;
let source: string;
let owner: AgentService;
let ref: AgentRef;
function open() {
  return new AgentService({ registryDir, hostId, enabled: true, env: { OMP_UI_AGENT_SOURCES: JSON.stringify([
    { source: "vault", label: "Responses", root: join(registryDir, "notes"), path: "replies.md" },
  ]) }, ompPath: () => "/inert/omp", routinesEnabled: () => false,
    probe: async () => ({ key: "test", version: "inert", transport: "rpc-host-tools" }),
    onStatus: () => {}, onChange: () => {},
  });
}
async function submit(intent: AgentIntent, expectedRevision: number) {
  const r = await owner.submit(operator, { requestId: randomUUID(), target: intent.kind === "create" ? null : ref, expectedRevision, intent });
  expect(r.status, r.reason ?? intent.kind).toBe("accepted");
  return r.id;
}

beforeEach(async () => {
  vi.useFakeTimers({ now: noon });
  // Only the native binding expands a short (8.3) temp spelling on Windows.
  registryDir = realpathSync.native(mkdtempSync(join(tmpdir(), "agents-offline-")));
  mkdirSync(join(registryDir, "notes"), { mode: 0o700 });
  source = join(registryDir, "notes/replies.md");
  writeFileSync(source, "No updates");
  owner = open();
  await owner.boot();
  const agentId = await submit({ kind: "create", name: "Atlas", avatar: "A", purpose: "Follow up", timeZone: "UTC", modelId: null }, 0);
  ref = { agentId, hostId };
  const page = owner.query(operator, { page: "agent", ref });
  expect(page.primary).toBeNull();
  const grantId = await submit({ kind: "grant", grant: { resourceId: page.resources[0].id, source: "vault", verb: "read",
    fields: ["text"], effect: "allow", expiresAt: null } }, 1);
  await submit({ kind: "edit", patch: { discovery: false, dailyCalls: 1, dailyTokens: 200_000 } }, 2);
  await submit({ kind: "manageItem", action: "assign", value: {
    quote: "Remind me in 20 minutes if there is no reply", summary: "Check the reply", dueAt: noon + 1_200_000,
    condition: { grantId, op: "missing", value: "CONFIRMED" }, urgent: true,
  } }, 0);
  await owner.dispose();
});

afterEach(async () => {
  await owner?.dispose();
  vi.useRealTimers();
  rmSync(registryDir, { recursive: true, force: true });
});

it.each(["missing", "answered", "unavailable"])("reconciles %s evidence without a primary or a connected client", async (condition) => {
  if (condition === "answered") writeFileSync(source, "CONFIRMED");
  if (condition === "unavailable") unlinkSync(source);
  vi.setSystemTime(noon + 1_201_000);
  owner = open();
  await owner.boot();
  await vi.advanceTimersByTimeAsync(60_000);
  await owner.dispose();
  owner = open();
  await owner.boot();
  await vi.advanceTimersByTimeAsync(60_000);
  const { items } = owner.query(operator, { page: "queue" });
  const { messages } = owner.query(operator, { page: "thread", ref });
  expect(items).toHaveLength(1);
  if (condition === "unavailable") expect(items[0].state).not.toBe("resolved");
  else expect(items[0].state).toBe("resolved");
  expect(messages.filter((m) => m.role === "agent" && m.text.includes("Check the reply"))).toHaveLength(condition === "missing" ? 1 : 0);
});
