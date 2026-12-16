import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Actor, Command, Receipt } from "./types";

export function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v) => v && typeof v === "object" && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(key => [key, v[key]])) : v);
}

export function hash(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export function replay(db: DatabaseSync, actor: Actor, command: Command, digest: string): Receipt | null {
  const prior = db.prepare("SELECT hash,receipt FROM inbox WHERE source=? AND eventKey=?").get(canonical(actor), command.requestId);
  if (!prior) return null;
  const receipt: Receipt = JSON.parse(String(prior.receipt));
  if (prior.hash !== digest) return conflict(command.requestId, receipt.revision, "Request ID reused with different command");
  return receipt.status === "accepted" ? { ...receipt, status: "duplicate" } : receipt;
}

export function accepted(id: string, revision: number, itemId: string | null = null): Receipt {
  return { id, revision, status: "accepted", itemId, reason: null };
}
export function conflict(id: string, revision: number, reason = "Revision changed"): Receipt {
  return { id, revision, status: "conflict", itemId: null, reason };
}
export function blocked(id: string, revision: number, reason: string): Receipt {
  return { id, revision, status: "blocked", itemId: null, reason };
}
