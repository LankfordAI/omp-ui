import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { AgentStore } from "@omp-ui/core/agents/store";
import { promote, promotionEntries } from "./promotion";

it.each([true, false])("promotes only reviewed prose and revalidates identity (padded title: %s)", (slot) => {
  const root = mkdtempSync(join(tmpdir(), "agent-promotion-"));
  const sessionId = randomUUID();
  const hostId = randomUUID();
  const actor = { kind: "operator", id: "operator" } as const;
  const store = new AgentStore({ hostId, registryDir: root });
  try {
    mkdirSync(join(root, "lineage"));
    const file = join(root, "lineage", `fixture_${sessionId}.jsonl`);
    const raw = [
      ...(slot ? [{ type: "title", v: 1, title: "Fixture", pad: " ".repeat(768) }] : []),
      { type: "session", version: 3, id: sessionId },
      { type: "message", id: "1", message: { role: "user", content: [{ type: "text", text: "Review this" }] } },
      { type: "message", id: "2", message: { role: "assistant", content: "Unselected" } },
      { type: "message", id: "3", message: { role: "assistant", content: "sk-" + "x".repeat(40) } },
      { type: "message", id: "4", message: { role: "toolResult", content: "private result" } },
    ].map((row) => JSON.stringify(row)).join("\n");
    writeFileSync(file, raw);
    const preview = promotionEntries(root, "lineage", sessionId);
    expect(preview.map((entry) => entry.text)).toEqual(["Review this", "Unselected"]);
    const receipt = promote(store, actor, { requestId: randomUUID(), expectedRevision: 0, target: null,
      intent: { kind: "promote", name: "Cedar", sessionId, messageIds: [preview[0].id], knowledgeIds: [], suggestions: [] } }, preview, 100);
    const ref = { hostId, agentId: receipt.id };
    expect(store.snapshot(actor, { page: "thread", ref }).messages.map((m) => m.text)).toEqual(["Review this"]);
    expect(store.snapshot(actor, { page: "agent", ref }).agents[0]).toMatchObject({ state: "paused", modelId: null });
    expect(readFileSync(file, "utf8")).toBe(raw);
    writeFileSync(file, raw.replace(sessionId, randomUUID()));
    expect(() => promotionEntries(root, "lineage", sessionId)).toThrow(/Wrong session/);
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});
