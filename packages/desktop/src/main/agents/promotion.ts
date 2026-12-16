import { randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readFileSync, realpathSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { parseSessionPrefix } from "@omp-ui/core";
import { scanSecrets, hash, accepted, type AgentStore } from "@omp-ui/core/agents/store";
import type { Actor, Command, PromotionEntry, Receipt } from "@omp-ui/core/agents/types";

/** This reader has no access to private sessions, tools, credentials or approvals.
 * Re-read on confirmation and bind each selection to the exact displayed text. */
export function promotionEntries(root: string, lineage: string, sessionId: string): PromotionEntry[] {
  if (basename(lineage) !== lineage || lineage === "." || lineage === "..") throw new Error("Invalid session lineage");
  const dir = join(realpathSync(root), lineage);
  if (realpathSync(dir) !== dir) throw new Error("Invalid session lineage");
  const files = readdirSync(dir).filter((file) => file.endsWith(`_${sessionId}.jsonl`));
  if (files.length !== 1) throw new Error("Session not available");
  const fd = openSync(join(dir, files[0]), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 8 * 1024 * 1024) throw new Error("Session not eligible for promotion");
    // Like the session scanner, allow omp's optional padded title slot before
    // the session header. Never accept prose before the verified identity.
    const contents = readFileSync(fd, "utf8");
    if (parseSessionPrefix(contents.slice(0, 4096)).id !== sessionId) throw new Error("Wrong session");
    const lines = contents.split("\n");
    const header = JSON.parse(lines[0]).type === "title" ? 1 : 0;
    if (JSON.parse(lines[header]).type !== "session") throw new Error("Missing session header");
    const entries: PromotionEntry[] = [];
    for (const line of lines.slice(Math.max(header + 1, lines.length - 200))) {
      if (!line) continue;
      const row = JSON.parse(line);
      const message = row.message;
      if (row.type !== "message" || !["user", "assistant"].includes(message?.role)) continue;
      const text = typeof message.content === "string" ? message.content : Array.isArray(message.content)
        ? message.content.filter((part: { type: string }) => part.type === "text").map((part: { text: string }) => part.text).join("\n") : "";
      if (!text.trim() || Buffer.byteLength(text) > 4096 || scanSecrets(text) || /<system-reminder>|\b\d{7,12}:[\w-]{32,}|-----BEGIN .*PRIVATE KEY/.test(text)) continue;
      const h = hash(JSON.stringify([sessionId, row.id, message.role, text]));
      const id = `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
      entries.push({ id, role: message.role, text });
    }
    return entries.slice(-30);
  } finally { closeSync(fd); }
}

export function promote(store: AgentStore, actor: Actor, command: Command, entries: PromotionEntry[], now: number): Receipt {
  const p = command.intent;
  if (p.kind !== "promote" || command.target || actor.kind !== "operator") throw new Error("Invalid promotion");
  const selected = [...new Set([...p.messageIds, ...p.knowledgeIds, ...(p.skillIds ?? [])])];
  if (command.expectedRevision !== 0 || !selected.length || selected.length > 12 ||
      selected.some((id) => !entries.some((entry) => entry.id === id)) || p.suggestions.some((s) => scanSecrets(s))) {
    return store.reject(actor, command, now, "Review the current session selection");
  }
  return store.prepared(actor, command, now, () => {
    const id = randomUUID();
    const home = randomUUID();
    const db = store.db;
    db.prepare(`INSERT INTO agents(id,hostId,homeId,updatedAt,name,avatar,purpose,timeZone,state)
      VALUES(?,?,?,?,?,'','','UTC','paused')`).run(id, store.hostId, home, now, p.name);
    db.prepare(`INSERT INTO threads(id,agentId,kind,title,audience,epoch) VALUES(?,?,'home','Home','operator',1)`).run(home, id);
    for (const entry of entries) {
      if (p.messageIds.includes(entry.id)) db.prepare(`INSERT INTO messages(id,threadId,role,text,at,epoch,sources)
        VALUES(?,?,'system',?,?,1,?)`).run(randomUUID(), home, entry.text, now, JSON.stringify([entry.id]));
      for (const kind of ["fact", "skill"] as const) {
        if (!(kind === "fact" ? p.knowledgeIds : p.skillIds)?.includes(entry.id)) continue;
        db.prepare(`INSERT INTO knowledge(id,agentId,kind,title,text,revision,enabled,updatedAt) VALUES(?,?,?,?,?,1,?,?)`)
          .run(randomUUID(), id, kind, entry.text.slice(0, 70), entry.text, Number(kind === "fact"), now);
      }
    }
    for (const summary of p.suggestions) db.prepare(`INSERT INTO items(id,agentId,actor,kind,summary,quote,state,urgent,updatedAt)
      VALUES(?,?,?,'suggestion',?,?,'suggested',0,?)`).run(randomUUID(), id, JSON.stringify(actor), summary, summary, now);
    return accepted(id, 1);
  });
}
