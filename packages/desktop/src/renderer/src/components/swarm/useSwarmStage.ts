import type { SwarmDetail, SwarmSummary } from "@omp-ui/core/types";
import { findRecord, useStore } from "../../store";
import type { SwarmTabCache } from "../../store/slices/swarm";

export function useSwarmStage(tabId: string): {
  swarmId: string | null;
  summary: SwarmSummary | null;
  detail: SwarmDetail | null;
  cache: SwarmTabCache | null;
} {
  const swarmId = useStore((s) => findRecord(s.state, tabId)?.swarm?.swarmId ?? null);
  const cache = useStore((s) => (swarmId ? s.swarmsById[swarmId] ?? null : null));
  const summaryFromState = useStore(
    (s) =>
      (swarmId
        ? s.state?.swarms.find((sw) => sw.swarmId === swarmId) ??
          s.state?.remoteInstances.flatMap((i) => i.swarms ?? []).find((sw) => sw.swarmId === swarmId)
        : undefined) ?? null,
  );
  const detail = cache?.detail ?? null;
  const summary = summaryFromState ?? detail?.summary ?? null;
  return { swarmId, summary, detail, cache };
}
