import { randomUUID } from "node:crypto";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import type { Registry } from "@omp-ui/core";
import { AgentStore } from "@omp-ui/core/agents/store";

/** Caller holds the data-dir lock and no service owns the database. A gate
 * edit alone would let due work from an earlier enabled boot replay later. */
export function stopOfflineAgents(registryDir: string, hostId: string): boolean {
  if (!lstatSync(join(registryDir, "agents", "state.sqlite"), { throwIfNoEntry: false })) return false;
  const store = new AgentStore({ registryDir, hostId });
  try {
    const now = Date.now();
    store.reconcile(now);
    const receipt = store.apply({ kind: "operator", id: "operator" }, {
      requestId: randomUUID(), target: null, expectedRevision: 0, intent: { kind: "stopAll" },
    }, now);
    if (receipt.status !== "accepted") throw new Error(receipt.reason ?? "Could not stop all agents");
    return true;
  } finally {
    store.close();
  }
}

/** Match the Routines boot override. Reading offline status must not load or migrate the registry. */
export function agentsEnvOverride(env: NodeJS.ProcessEnv): boolean | null {
  switch (env.OMP_UI_LITE_AGENTS?.trim().toLowerCase()) {
    case undefined:
    case "":
      return null;
    case "1":
    case "true":
      return true;
    case "0":
    case "false":
      return false;
    default:
      throw new Error("OMP_UI_LITE_AGENTS must be 1, true, 0, or false");
  }
}

export function applyAgentsEnvOverride(registry: Registry, env: NodeJS.ProcessEnv): boolean | null {
  const override = agentsEnvOverride(env);
  if (override !== null) registry.setSetting("persistentAgentsEnabled", override);
  return override;
}

export function checkAgentsGateEdit(override: boolean | null, on: boolean): void {
  if (override !== null && override !== on) {
    throw new Error(`Agent gate fixed by OMP_UI_LITE_AGENTS=${override}; change the boot override first`);
  }
}
