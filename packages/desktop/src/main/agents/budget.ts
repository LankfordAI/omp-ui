import type { AgentStore } from "@omp-ui/core/agents/store";
import type { AgentModel, AgentSettings, Execution } from "@omp-ui/core/agents/types";

// Reserve the full advertised input window, not an estimate based on the
// user's message. The broker also bounds the normalized request (including
// history and tool schemas), the provider's meter and the requested output.
export const MAX_INPUT_TOKENS = 128 * 1024;

export class BudgetDenied extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BudgetDenied";
  }
}

export type Usage = { callId: string; input: number; output: number };
type Grant = { model: string; accountId: string; maxTokens: number; maxCalls: number; worker?: boolean };
type Limits = Pick<AgentSettings, "timeZone" | "dailyMicroUsd" | "dailyCalls" | "dailyTokens">;
export interface Reservation {
  settle(usage: Usage): boolean;
  unknown(): void;
}
export interface BrokerBudget {
  current(grant: Grant): boolean;
  reserve(grant: Grant, callId: string, output: number): Reservation;
}

function allowed(ok: unknown, message: string): asserts ok {
  if (!ok) throw new BudgetDenied(message);
}

function price(model: AgentModel) {
  const { inputMicroUsdPerMillion: input, outputMicroUsdPerMillion: output } = model;
  if (input === null || output === null) return null;
  allowed(Number.isSafeInteger(input) && input >= 0 && Number.isSafeInteger(output) && output >= 0, "Invalid model pricing");
  // A rate can be a safe integer while its product with a token count isn't.
  // Round up once per call, never down to zero for a fractional microdollar.
  return (prompt: number, completion: number) => Number(
    (BigInt(input) * BigInt(prompt) + BigInt(output) * BigInt(completion) + 999_999n) / 1_000_000n,
  );
}

export class AgentBudget {
  constructor(private readonly store: AgentStore, private readonly now: () => number) {}

  forExecution(execution: Execution, model: AgentModel): { budget: BrokerBudget } {
    const { db, hostId } = this.store;
    const { id, agentId, epoch, rootId, threadId, itemId, parentId, kind, actor } = execution;
    const { kind: actorKind, id: actorId } = actor;
    const { id: modelId, model: modelName, account, maxTokens } = model;
    const cost = price(model);
    // A direct turn is a single authenticated root, not a privilege inherited
    // by its topics, delegated work, retries or other follow-on executions.
    const direct = kind === "direct" && actorKind === "operator" && id === rootId && parentId === null && itemId === null;
    const authorizationId = direct ? `direct:${agentId}` : agentId;
    const authority = db.prepare(`SELECT a.timeZone,a.dailyMicroUsd,a.dailyCalls,a.dailyTokens FROM executions e
      JOIN agents a ON a.id=e.agentId JOIN threads t ON t.id=e.threadId AND t.agentId=a.id
      WHERE e.id=? AND e.agentId=? AND e.threadId=? AND e.epoch=? AND e.rootId=? AND e.kind=?
        AND e.parentId IS ? AND e.itemId IS ? AND json_extract(e.actor,'$.kind')=? AND json_extract(e.actor,'$.id')=?
        AND e.status='running' AND e.leaseUntil>? AND a.hostId=? AND a.modelId=? AND a.epoch=e.epoch AND t.epoch=e.epoch
        AND (a.state='active' OR (a.state='paused' AND ?)) AND (e.kind!='discovery' OR a.discovery=1)
        AND (NOT ? OR (t.audience='operator' AND (t.kind IN ('home','topic') OR
          (t.kind='background' AND EXISTS (SELECT 1 FROM agent_execution_scope sc WHERE sc.executionId=e.id AND sc.kind='consult')))))
        AND (e.itemId IS NULL OR EXISTS (SELECT 1 FROM items WHERE id=e.itemId AND agentId=a.id AND state='active'))`);
    const read = (at: number, grant?: Grant) => {
      if (grant && (grant.model !== modelName || grant.accountId !== account || grant.maxTokens > maxTokens ||
          (grant.worker && direct))) return undefined;
      return authority.get(id, agentId, threadId, epoch, rootId, kind, parentId, itemId,
        actorKind, actorId, at, hostId, modelId, Number(direct), Number(direct)) as Limits | undefined;
    };
    const limits = (at: number, grant?: Grant) => {
      const row = read(at, grant);
      allowed(row, "Execution authority expired");
      if (!direct && cost) allowed(row.dailyMicroUsd > 0, "Daily cost allowance required");
      if (!direct && !cost) {
        allowed(row.dailyCalls > 0 && row.dailyTokens > 0, "Unpriced model requires call and token allowances");
        allowed(!row.dailyMicroUsd, "Cannot enforce a monetary cap without model pricing");
      }
      return row;
    };
    // Time zone edits invalidate the epoch. Use the zone-local calendar date
    // at each reservation, not a fixed UTC offset or a rolling 24-hour window.
    const { timeZone } = limits(this.now());
    const calendar = new Intl.DateTimeFormat("sv-SE", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
    const log = (event: string, at: number) => db.prepare("INSERT INTO activity(agentId,at,event,itemId) VALUES(?,?,?,?)")
      .run(agentId, at, event, itemId);

    const reserve = (grant: Grant, callId: string, output: number): Reservation => {
      allowed(Number.isSafeInteger(output) && output > 0 && output <= grant.maxTokens, "Invalid inference grant");
      const tokens = MAX_INPUT_TOKENS + output;
      const microUsd = cost?.(MAX_INPUT_TOKENS, output) ?? null;
      this.store.transaction(() => {
        const at = this.now();
        const row = limits(at, grant);
        const day = calendar.format(at);
        // The broker's run limit also applies across listeners for this root.
        // Never blindly retry a possibly dispatched request.
        const root = db.prepare(`SELECT count(*) AS calls,count(*) FILTER (WHERE status='unknown') AS uncertain
          FROM allocations WHERE rootId=? AND authorizationId=?`).get(rootId, authorizationId)!;
        allowed(root.uncertain === 0 && Number(root.calls) < grant.maxCalls, "Root inference allowance unavailable");
        if (!direct) this.checkDay(authorizationId, day, row, tokens, microUsd);
        const result = db.prepare(`INSERT INTO allocations(callId,authorizationId,executionId,rootId,day,reservedMicroUsd,reservedTokens,status)
          VALUES(?,?,?,?,?,?,?,'reserved') ON CONFLICT(callId) DO NOTHING`)
          .run(callId, authorizationId, id, rootId, day, microUsd, tokens);
        allowed(result.changes === 1, "Call already claimed");
        log("budget:reserved", at);
      });

      return {
        settle: (usage) => {
          if (usage.callId !== callId || !Number.isSafeInteger(usage.input) || usage.input < 0 || usage.input > MAX_INPUT_TOKENS ||
              !Number.isSafeInteger(usage.output) || usage.output < 0 || usage.output > output) return false;
          const charge = cost?.(usage.input, usage.output) ?? null;
          return this.store.transaction(() => {
            const result = db.prepare(`UPDATE allocations SET status='settled',chargedTokens=?,chargedMicroUsd=?
              WHERE callId=? AND executionId=? AND status='reserved'`).run(usage.input + usage.output, charge, callId, id);
            if (!result.changes) return false;
            log(charge === null ? "budget:unpriced" : "budget:settled", this.now());
            return true;
          });
        },
        unknown: () => this.store.transaction(() => {
          const result = db.prepare(`UPDATE allocations SET status='unknown' WHERE callId=? AND executionId=? AND status='reserved'`)
            .run(callId, id);
          if (result.changes) log("budget:unknown", this.now());
        }),
      };
    };
    return { budget: { current: (grant) => !!read(this.now(), grant), reserve } };
  }

  private checkDay(authorizationId: string, day: string, limits: Limits, tokens: number, microUsd: number | null): void {
    // A new local date retires only *settled* calls. Outstanding and unknown
    // bounds still consume today's allowance, even across restarts or edits.
    const used = this.store.db.prepare(`SELECT count(*) AS calls,coalesce(sum(tokens),0) AS tokens,
      coalesce(sum(cost),0) AS cost,count(*) FILTER (WHERE cost IS NULL) AS unpriced FROM (
        SELECT chargedTokens AS tokens,chargedMicroUsd AS cost FROM allocations
          WHERE authorizationId=? AND day=? AND status='settled'
        UNION ALL SELECT reservedTokens,reservedMicroUsd FROM allocations
          WHERE authorizationId=? AND status!='settled'
      )`).get(authorizationId, day, authorizationId)!;
    if (limits.dailyCalls) allowed(Number(used.calls) < limits.dailyCalls, "Daily call allowance exhausted");
    if (limits.dailyTokens) allowed(Number(used.tokens) <= limits.dailyTokens - tokens, "Daily token allowance exhausted");
    if (limits.dailyMicroUsd) {
      allowed(microUsd !== null && used.unpriced === 0 && Number(used.cost) <= limits.dailyMicroUsd - microUsd,
        "Daily cost allowance unavailable");
    }
  }
}
