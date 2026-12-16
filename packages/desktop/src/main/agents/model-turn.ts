import { rmSync } from "node:fs";
import { buildAgentLaunch, type AgentLaunch, type AgentScope } from "@omp-ui/core/agents/launch";
import type { BrokerBudget, Usage } from "./budget";
import type { ModelCatalog, ResolvedAgentModel } from "./catalog";
import { startModelBroker } from "./model-broker";
import type { NativeOmpBudget } from "./native";

export interface ModelTurnRequest<T> {
  scope: AgentScope;
  ompPath: string;
  resolved: ResolvedAgentModel;
  thinkingLevel: string | null;
  maxTokens?: number;
  maxCalls: number;
  signal: AbortSignal;
  authorize: () => boolean;
  revalidate?: () => Promise<boolean>;
  budget: BrokerBudget;
  broker?: typeof startModelBroker;
  onUsage?: (usage: Usage | null) => void;
  run: (ctx: {
    launch: AgentLaunch;
    ompBudget?: NativeOmpBudget;
    redactSecrets: readonly string[];
  }) => Promise<T>;
}

/** Verify that a previously resolved model still maps to the same transport and identity. */
export function isResolvedModelCurrent(
  catalog: ModelCatalog,
  modelId: string | null,
  resolved: ResolvedAgentModel,
): boolean {
  const latest = catalog.resolve(modelId);
  if (!latest || latest.kind !== resolved.kind) return false;
  if (resolved.kind === "broker" && latest.kind === "broker") {
    return latest.credential === resolved.credential;
  }
  return latest.id === resolved.id;
}

/**
 * Shared broker-vs-omp launch wrapper so runtime, worker, channel, and peer
 * execution sites keep identical isolation, budget, cleanup, and denial rules.
 */
export async function runAgentModelTurn<T>(req: ModelTurnRequest<T>): Promise<T> {
  const maxTokens = req.maxTokens ?? req.resolved.maxTokens;
  if (req.resolved.kind === "broker") {
    const broker = await (req.broker ?? startModelBroker)({
      worker: req.scope.worker,
      endpoint: req.resolved.endpoint,
      accountId: req.resolved.account,
      model: req.resolved.model,
      credential: req.resolved.credential,
      maxTokens,
      maxCalls: req.maxCalls,
      signal: req.signal,
      authorize: req.authorize,
      revalidate: req.revalidate,
      budget: req.budget,
      onUsage: req.onUsage,
    });
    try {
      if (!req.authorize()) throw new Error("Agent scope changed");
      const launch = buildAgentLaunch(req.scope, broker.binding);
      try {
        return await req.run({
          launch,
          redactSecrets: [req.resolved.credential, broker.binding.capability],
        });
      } finally {
        rmSync(launch.runDir, { recursive: true, force: true });
      }
    } catch (error) {
      throw broker.denial ?? error;
    } finally {
      await broker.close();
    }
  }

  if (!req.authorize()) throw new Error("Agent scope changed");
  const providerEnv = req.resolved.providerEnv();
  const redactSecrets = Object.values(providerEnv).filter(
    (value): value is string => typeof value === "string" && value.length >= 8,
  );
  const launch = buildAgentLaunch(req.scope, {
    kind: "omp",
    provider: req.resolved.provider,
    model: req.resolved.model,
    thinkingLevel: req.thinkingLevel,
    maxTokens,
    ompPath: req.ompPath,
    hostEnv: req.resolved.hostEnv(),
    providerEnv,
  });
  try {
    return await req.run({
      launch,
      ompBudget: {
        budget: req.budget,
        grant: {
          model: req.resolved.model,
          accountId: req.resolved.account,
          maxTokens,
          maxCalls: req.maxCalls,
          ...(req.scope.worker ? { worker: true } : {}),
        },
        authorize: req.authorize,
        onUsage: req.onUsage,
      },
      redactSecrets,
    });
  } finally {
    rmSync(launch.runDir, { recursive: true, force: true });
  }
}
