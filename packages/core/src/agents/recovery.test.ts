import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { supportsIsolatedAgentStorage } from "./launch";
import { stageAgentRestore } from "./recovery";
import { AgentStore } from "./store";
import { BACKUP } from "./store-schema";

const isolated = supportsIsolatedAgentStorage();

it.runIf(isolated)("stages an offline same-owner backup without reviving work or changing the source", () => {
  const root = mkdtempSync(join(tmpdir(), "agent-restore-"));
  const hostId = randomUUID();
  const actor = { kind: "operator", id: "op" } as const;
  const registryDir = join(root, "restored");
  const stagingDir = join(registryDir, "agents");
  const backupFile = join(root, "state.bak");
  try {
    const original = new AgentStore({ registryDir: root, hostId });
    try {
      const { id } = original.apply(actor, { requestId: randomUUID(), expectedRevision: 0, target: null,
        intent: { kind: "create", name: "Atlas", purpose: "follow up", avatar: "A", modelId: null, timeZone: "UTC" } }, 1);
      const send = original.apply(actor, { requestId: randomUUID(), expectedRevision: 1, target: { hostId, agentId: id },
        intent: { kind: "send", text: "check" } }, 2);
      expect(send.status).toBe("accepted");
      original.db.prepare("VACUUM INTO ?").run(backupFile);
    } finally { original.close(); }
    chmodSync(backupFile, 0o600);
    const backup = new DatabaseSync(backupFile);
    try { backup.exec(`PRAGMA application_id=${BACKUP}`); } finally { backup.close(); }
    mkdirSync(stagingDir, { recursive: true, mode: 0o700 });
    const options = { backupFile, stagingDir, hostId, now: 5, enabled: false };
    expect(() => stageAgentRestore({ ...options, enabled: true })).toThrow(/Disable/);
    expect(() => stageAgentRestore({ ...options, hostId: randomUUID() })).toThrow(/Invalid/);
    stageAgentRestore(options);
    const restored = new AgentStore({ registryDir, hostId });
    try {
      expect(restored.snapshot(actor, { page: "roster" }).agents).toMatchObject([{ state: "paused", name: "Atlas" }]);
      expect(restored.claimDue(10, 1)).toEqual([]);
      expect(restored.db.prepare("SELECT status FROM executions").get()?.status).toBe("unknown");
    } finally { restored.close(); }
    const copy = new DatabaseSync(backupFile, { readOnly: true });
    try { expect(copy.prepare("SELECT state FROM agents").get()?.state).toBe("active"); } finally { copy.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it.runIf(!isolated)("refuses to stage a restore where owner-only storage cannot be established", () => {
  const root = mkdtempSync(join(tmpdir(), "agent-restore-refusal-"));
  try {
    const backupFile = join(root, "state.bak");
    writeFileSync(backupFile, "");
    const stagingDir = join(root, "staging");
    mkdirSync(stagingDir);
    expect(() => stageAgentRestore({ backupFile, stagingDir, hostId: randomUUID(), now: 1, enabled: false }))
      .toThrow(/Unsafe|Cannot enforce/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
