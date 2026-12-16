import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { buildAgentLaunch } from "@omp-ui/core/agents/launch";
import { canonical, type AgentStore } from "@omp-ui/core/agents/store";
import type { AgentModel, Execution } from "@omp-ui/core/agents/types";
import type { PeerEnvelope, PeerReceipt } from "@omp-ui/server/agent-peer";
import { AgentBudget, MAX_INPUT_TOKENS } from "./budget";
import { probeAgentIsolation } from "./isolation";
import { startModelBroker } from "./model-broker";
import { nativeTurn } from "./native";
import { requirePeer, safeText } from "./peer-policy";
import type { RuntimeOptions } from "./runtime";

export type PeerRuntime = Pick<RuntimeOptions, "registryDir" | "ompPath" | "catalog" | "probe" | "broker" | "turn">;
export function inference(verb: PeerEnvelope["verb"]) {
  return verb === "question" || verb === "delegate";
}

// A handoff authorizes one bounded call, never the direct-chat exemption.
// Only a cap crosses the transport, not an account, credential or model ID.
function quote(model: AgentModel) {
  const { inputMicroUsdPerMillion: input, outputMicroUsdPerMillion: output } = model;
  return input === null || output === null ? "unpriced" : `${input}:${output}`;
}

export function reserve(store: AgentStore, now: () => number, runtime: PeerRuntime | undefined,
  modelId: string | null, parent: Execution, dispatchId: string): string {
  const model = runtime?.catalog.available().find(m => m.id === modelId);
  requirePeer(model);
  const child: Execution = { ...parent, id: randomUUID(), parentId: parent.id, kind: "topic", itemId: null,
    actor: { kind: "agent", id: parent.agentId } };
  const db = store.db;
  db.prepare(`INSERT INTO executions(id,agentId,threadId,epoch,rootId,parentId,kind,dueAt,actor,input,status,leaseUntil)
    SELECT ?,agentId,threadId,epoch,rootId,id,'topic',?,?,?,'running',leaseUntil FROM executions WHERE id=?`)
    .run(child.id, now(), canonical(child.actor), "Peer reservation", parent.id);
  const { budget } = new AgentBudget(store, now).forExecution(child, model);
  budget.reserve({ model: model.model, accountId: model.account, maxCalls: 4, maxTokens: model.maxTokens }, dispatchId, model.maxTokens);
  db.prepare("UPDATE executions SET status='delivered',leaseUntil=NULL WHERE id=?").run(child.id);
  return `${dispatchId}:${model.maxTokens}:${quote(model)}`;
}

/** Reconciliation may happen after the listener or the entire process died.
 * Unknown usage keeps the worst-case charge, even over local midnight. */
export function settle(store: AgentStore, e: PeerEnvelope, usage: PeerReceipt["usage"]) {
  if (!inference(e.verb)) return;
  const db = store.db;
  const [, max, input, output] = e.reservation.split(":");
  if (!usage || usage.input > MAX_INPUT_TOKENS || usage.output > Number(max)) {
    db.prepare("UPDATE allocations SET status='unknown' WHERE callId=? AND status='reserved'").run(e.dispatchId);
    return;
  }
  const cost = input === "unpriced" ? null : Number((BigInt(input) * BigInt(usage.input) +
    BigInt(output) * BigInt(usage.output) + 999_999n) / 1_000_000n);
  db.prepare(`UPDATE allocations SET status='settled',chargedTokens=?,chargedMicroUsd=?
    WHERE callId=? AND status IN ('reserved','unknown')`).run(usage.input + usage.output, cost, e.dispatchId);
}

export function claimWork(store: AgentStore, e: PeerEnvelope, epoch: number, now: number, deadline: number): Execution {
  const db = store.db;
  const agentId = e.target.agentId;
  const capacity = db.prepare(`SELECT count(*) AS running,count(*) FILTER (WHERE agentId=?) AS local FROM executions
    WHERE kind!='direct' AND status='running'`).get(agentId)!;
  requirePeer(!capacity.local && Number(capacity.running) < 2);
  const run: Execution = { id: randomUUID(), threadId: randomUUID(), agentId, epoch, itemId: null,
    rootId: e.rootId, parentId: e.dispatchId, kind: "topic", dueAt: now, actor: { kind: "peer", id: e.source.agentId },
    input: e.payload, status: "running" };
  db.prepare(`INSERT INTO threads(id,agentId,kind,title,audience,origin,epoch) VALUES(?,?,'background','Peer task','peer',?,?)`)
    .run(run.threadId, agentId, e.dispatchId, epoch);
  db.prepare(`INSERT INTO executions(id,agentId,threadId,epoch,rootId,parentId,kind,dueAt,actor,input,status,leaseUntil,attempts)
    VALUES(?,?,?,?,?,?,'topic',?,?,?,'running',?,1)`).run(run.id, agentId, run.threadId, epoch, e.rootId, e.dispatchId,
      now, canonical(run.actor), run.input, deadline);
  return run;
}

/** The receiving owner doesn't lend its Home context, knowledge or grants. The
 * restricted worker roster has only report; even reports go to this request. */
export async function perform(store: AgentStore, now: () => number, runtime: PeerRuntime, e: PeerEnvelope,
  run: Execution, modelId: string | null, signal: AbortSignal, current: () => boolean, revalidate: () => Promise<boolean>,
  meter: (usage: PeerReceipt["usage"]) => void): Promise<string> {
  const { catalog, registryDir } = runtime;
  const model = catalog.available().find(m => m.id === modelId);
  const binding = catalog.resolve(modelId);
  const ompPath = runtime.ompPath();
  requirePeer(ompPath && binding && model && current());
  const [id, limit, ...rates] = e.reservation.split(":");
  requirePeer(id === e.dispatchId && rates.join(":") === quote(model) && Number.isSafeInteger(Number(limit)) && Number(limit) > 0);
  const maxTokens = Math.min(Number(limit), model.maxTokens);
  const authorized = () => !signal.aborted && current() && runtime.ompPath() === ompPath &&
    catalog.resolve(modelId)?.credential === binding.credential;
  const worker = { sources: [], tests: [], files: {}, current: authorized };
  await (runtime.probe ?? probeAgentIsolation)(ompPath, signal);
  requirePeer(authorized() && await revalidate() && authorized());
  const { budget } = new AgentBudget(store, now).forExecution(run, model);
  const broker = await (runtime.broker ?? startModelBroker)({
    endpoint: binding.endpoint, accountId: binding.account, model: binding.model, credential: binding.credential,
    maxTokens, maxCalls: 1, worker, signal, authorize: authorized, revalidate, budget,
    onUsage: usage => meter(usage ? { input: usage.input, output: usage.output } : undefined),
  });
  try {
    requirePeer(authorized());
    const launch = buildAgentLaunch({ registryDir, agentId: run.agentId, threadId: run.threadId, epoch: run.epoch, worker }, broker.binding);
    try {
      const reply = await (runtime.turn ?? nativeTurn)({ ompPath, launch, signal,
        input: JSON.stringify({ task: run.input, untrusted: true, operation: e.verb, instruction: "Answer only this task in your final response." }),
        invoke: async intent => {
          requirePeer(authorized() && intent.kind === "report" && safeText(intent.text));
          return "Include the report in your final response.";
        },
      });
      requirePeer(authorized() && safeText(reply));
      return reply;
    } finally { rmSync(launch.runDir, { recursive: true, force: true }); }
  } finally { await broker.close(); }
}
