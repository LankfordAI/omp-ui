import { useState } from "react";
import type { OwnedSessionRecord } from "@omp-ui/core/types";
import {
  EMPTY_SWARM_ROLE_MODELS,
  normalizeSwarmRoleModelSelector,
  type SwarmRole,
  type SwarmRoleModels,
} from "@omp-ui/core/swarm";
import type { ModelInfo } from "./rpc-types";
import type { PlanExecutionOptions, StagedKeyword } from "./plan-concerns";

/** The staged Execute options the hook owns: the keyword switches plus goal, swarm, and precise. */
export type StagedSwitches = Required<
  Pick<PlanExecutionOptions, StagedKeyword | "goal" | "swarm" | "precise">
>;

const EMPTY_SWITCHES: StagedSwitches = {
  ultrathink: false,
  orchestrate: false,
  workflowz: false,
  goal: false,
  swarm: false,
  precise: false,
};

export function usePlanDispatchStaging(
  review: unknown,
  sessionRecord: OwnedSessionRecord | undefined,
  model: ModelInfo | null,
  thinkingLevel: string | null,
) {
  const [stagedModel, setStagedModelRaw] = useState<ModelInfo | null>(model);
  const [stagedThinking, setStagedThinkingRaw] = useState<string | null>(thinkingLevel);
  const [modelTouched, setModelTouched] = useState(false);
  const [stagedAdvisor, setStagedAdvisor] = useState(sessionRecord?.advisor ?? false);
  const [stagedAdvisorModel, setStagedAdvisorModel] = useState<string | null>(
    sessionRecord?.advisorModel ?? null,
  );
  const [switches, setSwitches] = useState<StagedSwitches>(EMPTY_SWITCHES);
  const [pickingModel, setPickingModel] = useState(false);
  const [pickingAdvisorModel, setPickingAdvisorModel] = useState(false);
  const [swarmRoleOverrides, setSwarmRoleOverrides] = useState<SwarmRoleModels>({
    ...EMPTY_SWARM_ROLE_MODELS,
  });
  const [pickingSwarmRole, setPickingSwarmRole] = useState<SwarmRole | null>(null);
  const [seededFor, setSeededFor] = useState<unknown>(null);

  if (review !== seededFor) {
    setSeededFor(review);
    setStagedModelRaw(model);
    setStagedThinkingRaw(thinkingLevel);
    setModelTouched(false);
    setStagedAdvisor(sessionRecord?.advisor ?? false);
    setStagedAdvisorModel(sessionRecord?.advisorModel ?? null);
    setSwitches(EMPTY_SWITCHES);
    setPickingModel(false);
    setPickingAdvisorModel(false);
    setSwarmRoleOverrides({ ...EMPTY_SWARM_ROLE_MODELS });
    setPickingSwarmRole(null);
  }

  const setStagedModel = (next: ModelInfo | null): void => {
    setModelTouched(true);
    setStagedModelRaw(next);
  };

  const setStagedThinking = (next: string | null): void => {
    setModelTouched(true);
    setStagedThinkingRaw(next);
  };

  const setSwitch = <K extends keyof StagedSwitches>(key: K, armed: boolean): void => {
    setSwitches((current) => {
      if (key === "swarm" && armed) {
        return {
          ...current,
          swarm: true,
          goal: false,
          precise: false,
          orchestrate: false,
          workflowz: false,
        };
      }
      if (key === "goal" && armed) {
        return { ...current, goal: true, swarm: false, precise: false };
      }
      if (key === "precise" && armed) {
        return { ...current, precise: true, goal: false, swarm: false };
      }
      return { ...current, [key]: armed };
    });
  };

  const setSwarmRoleOverride = (role: SwarmRole, selector: string | null): void => {
    const normalized = selector === null ? null : normalizeSwarmRoleModelSelector(selector);
    setSwarmRoleOverrides((current) => ({ ...current, [role]: normalized }));
  };

  const resetSwarmRoleOverrides = (): void => {
    setSwarmRoleOverrides({ ...EMPTY_SWARM_ROLE_MODELS });
  };

  return {
    stagedModel,
    setStagedModel,
    stagedThinking,
    setStagedThinking,
    modelTouched,
    stagedAdvisor,
    setStagedAdvisor,
    stagedAdvisorModel,
    setStagedAdvisorModel,
    switches,
    setSwitch,
    pickingModel,
    setPickingModel,
    pickingAdvisorModel,
    setPickingAdvisorModel,
    swarmRoleOverrides,
    setSwarmRoleOverride,
    resetSwarmRoleOverrides,
    pickingSwarmRole,
    setPickingSwarmRole,
  };
}
