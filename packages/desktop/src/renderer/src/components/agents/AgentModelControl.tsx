import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { CatalogModelOption } from "@omp-ui/core/types";
import type { ModelInfo } from "../../lib/rpc-types";
import type { AgentModel } from "@omp-ui/core/agents/types";
import { shortModelLabel } from "../../lib/format";
import { thinkingDisplayLabel, thinkingLevelTitle } from "../../lib/thinking-labels";
import { findInstance, useStore } from "../../store";
import { agentRoutes } from "../../store/slices/agents";
import { ModelPalette } from "../ModelSelector";
import { ModelThinkingCapsule, type ThinkingMenuOption } from "../ModelThinkingCapsule";

const ISOLATED_PREFIX = "isolated/";
const EMPTY_FAVORITES: readonly string[] = [];

interface AgentCatalogContextValue {
  hostId: string;
  ompModels: readonly CatalogModelOption[];
  loading: boolean;
  error: string | null;
  instanceId: string | null;
  hostLabel: string;
  retry: () => void;
}

const AgentCatalogContext = createContext<AgentCatalogContextValue | null>(null);

function brokerModelToModelInfo(m: AgentModel): ModelInfo {
  const cost =
    m.inputMicroUsdPerMillion !== null || m.outputMicroUsdPerMillion !== null
      ? {
          ...(m.inputMicroUsdPerMillion !== null ? { input: m.inputMicroUsdPerMillion / 1_000_000 } : {}),
          ...(m.outputMicroUsdPerMillion !== null ? { output: m.outputMicroUsdPerMillion / 1_000_000 } : {}),
        }
      : undefined;
  return {
    provider: "isolated",
    id: m.id,
    name: `${m.account} · ${m.model}`,
    maxTokens: m.maxTokens,
    ...(m.contextWindow !== undefined ? { contextWindow: m.contextWindow } : {}),
    ...(m.reasoning !== undefined ? { reasoning: m.reasoning } : {}),
    ...(cost ? { cost } : {}),
  };
}

function ompAgentModelToModelInfo(m: AgentModel): ModelInfo | null {
  const slash = m.id.indexOf("/");
  if (slash <= 0 || slash === m.id.length - 1) return null;
  const provider = m.id.slice(0, slash);
  const id = m.id.slice(slash + 1);
  const cost =
    m.inputMicroUsdPerMillion !== null || m.outputMicroUsdPerMillion !== null
      ? {
          ...(m.inputMicroUsdPerMillion !== null ? { input: m.inputMicroUsdPerMillion / 1_000_000 } : {}),
          ...(m.outputMicroUsdPerMillion !== null ? { output: m.outputMicroUsdPerMillion / 1_000_000 } : {}),
        }
      : undefined;
  return {
    provider,
    id,
    name: m.name ?? m.model,
    maxTokens: m.maxTokens,
    ...(m.contextWindow !== undefined ? { contextWindow: m.contextWindow } : {}),
    ...(m.reasoning !== undefined ? { reasoning: m.reasoning } : {}),
    ...(m.thinkingEfforts?.length ? { thinking: { efforts: m.thinkingEfforts } } : {}),
    ...(m.input ? { input: m.input } : {}),
    ...(cost ? { cost } : {}),
  };
}

function useLoadHostCatalog(hostId: string, ompModelCount?: number, enabled = true): AgentCatalogContextValue {
  const state = useStore((s) => s.state);
  const readChatModels = useStore((s) => s.readChatModels);
  const instanceId = useMemo(() => {
    if (!state) return null;
    return agentRoutes(state).get(hostId) ?? null;
  }, [state, hostId]);
  const hostLabel = useMemo(() => {
    if (instanceId === null) return "this host";
    return findInstance(state, instanceId)?.nickname || instanceId;
  }, [state, instanceId]);

  const [ompModels, setOmpModels] = useState<CatalogModelOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (!enabled || !readChatModels) {
      setOmpModels([]);
      setLoading(false);
      setError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    void Promise.resolve()
      .then(() => readChatModels(instanceId))
      .then((snap) => {
        if (cancelled) return;
        setOmpModels(snap.discovered ? snap.models : []);
        setError(snap.discovered ? null : snap.error);
      })
      .catch((err) => {
        if (cancelled) return;
        setOmpModels([]);
        setError(err instanceof Error ? err.message : "Could not read host models");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, readChatModels, instanceId, ompModelCount, nonce]);

  const retry = useCallback(() => setNonce((n) => n + 1), []);
  return { hostId, ompModels, loading, error, instanceId, hostLabel, retry };
}

export function AgentCatalogProvider({
  hostId,
  ompModelCount,
  children,
}: {
  hostId: string;
  ompModelCount?: number;
  children: ReactNode;
}) {
  const value = useLoadHostCatalog(hostId, ompModelCount);
  return <AgentCatalogContext.Provider value={value}>{children}</AgentCatalogContext.Provider>;
}

/**
 * Resolve merged omp + legacy broker models for a host. Uses the enclosing
 * AgentCatalogProvider when mounted inside AgentsView, or falls back to a
 * direct fetch for standalone renders (unit tests, onboarding modal).
 */
export function useAgentHostCatalog(hostId: string, pageModels: readonly AgentModel[]) {
  const ctx = useContext(AgentCatalogContext);
  const matchedCtx = ctx && ctx.hostId === hostId ? ctx : null;
  const fallback = useLoadHostCatalog(hostId, undefined, matchedCtx === null);
  const active = matchedCtx ?? fallback;

  const models = useMemo<ModelInfo[]>(() => {
    const merged: ModelInfo[] = [];
    const seen = new Set<string>();
    for (const m of active.ompModels) {
      const key = `${m.provider}/${m.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(m);
    }
    for (const m of pageModels) {
      if (m.source === "omp") {
        if (seen.has(m.id)) continue;
        const converted = ompAgentModelToModelInfo(m);
        if (converted) {
          seen.add(m.id);
          merged.push(converted);
        }
        continue;
      }
      const key = `${ISOLATED_PREFIX}${m.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(brokerModelToModelInfo(m));
    }
    return merged;
  }, [active.ompModels, pageModels]);

  return {
    models,
    loading: active.loading,
    error: active.error,
    instanceId: active.instanceId,
    hostLabel: active.hostLabel,
    retry: active.retry,
  };
}

/** Pick the first favorite available in the catalog, else the first model. */
export function pickDefaultAgentModel(
  models: readonly ModelInfo[],
  favorites: readonly string[],
): string | null {
  if (models.length === 0) return null;
  const bySelector = new Map<string, ModelInfo>();
  for (const m of models) bySelector.set(`${m.provider}/${m.id}`, m);
  for (const fav of favorites) {
    const found = bySelector.get(fav);
    if (found) return found.provider === "isolated" ? found.id : fav;
  }
  const first = models[0]!;
  return first.provider === "isolated" ? first.id : `${first.provider}/${first.id}`;
}

export function useAgentHostFavorites(instanceId: string | null): readonly string[] {
  return useStore((s) => {
    if (instanceId === null) return s.state?.modelFavorites ?? EMPTY_FAVORITES;
    return findInstance(s.state, instanceId)?.modelFavorites ?? EMPTY_FAVORITES;
  });
}

export interface AgentModelControlProps {
  hostId: string;
  pageModels: readonly AgentModel[];
  modelId: string | null;
  thinkingLevel: string | null;
  disabled?: boolean;
  label?: string;
  emptyHint?: string;
  onChange: (next: { modelId: string | null; thinkingLevel: string | null }) => void;
}

export function AgentModelControl({
  hostId,
  pageModels,
  modelId,
  thinkingLevel,
  disabled = false,
  label = "Model",
  emptyHint,
  onChange,
}: AgentModelControlProps) {
  const { models, loading, error, instanceId, hostLabel, retry } = useAgentHostCatalog(hostId, pageModels);
  const openSettings = useStore((s) => s.openSettings);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [thinkingMenuOpen, setThinkingMenuOpen] = useState(false);

  const brokerModel = useMemo(
    () => (modelId ? pageModels.find((m) => m.id === modelId && m.source !== "omp") ?? null : null),
    [modelId, pageModels],
  );
  const paletteSelector = modelId === null ? null : brokerModel ? `${ISOLATED_PREFIX}${brokerModel.id}` : modelId;
  const matchedModel = useMemo(
    () => (paletteSelector ? models.find((m) => `${m.provider}/${m.id}` === paletteSelector) ?? null : null),
    [models, paletteSelector],
  );
  const unavailable = modelId !== null && !loading && matchedModel === null && brokerModel === null;

  const efforts = matchedModel?.thinking?.efforts ?? [];
  const showThinking = modelId !== null && (efforts.length > 0 || thinkingLevel !== null);

  const thinkingOptions = useMemo<ThinkingMenuOption[]>(() => {
    const opts: ThinkingMenuOption[] = [
      { value: null, label: "Default", title: "Use omp's default thinking level for this model" },
    ];
    if (efforts.length > 0) {
      opts.push({ value: "auto", label: "auto", title: "Let omp choose thinking automatically" });
    }
    for (const effort of efforts) {
      opts.push({
        value: effort,
        label: thinkingDisplayLabel(effort),
        title: thinkingLevelTitle(effort),
      });
    }
    return opts;
  }, [efforts]);

  const modelLabel =
    modelId === null
      ? "No model (inactive draft)"
      : matchedModel
        ? matchedModel.name || matchedModel.id
        : brokerModel
          ? `${brokerModel.account} · ${brokerModel.model}`
          : unavailable
            ? `Unavailable: ${shortModelLabel(modelId)}`
            : shortModelLabel(modelId);

  const thinkingLabel = thinkingLevel !== null ? thinkingDisplayLabel(thinkingLevel) : "Default";

  function handlePick(selector: string | null) {
    setPaletteOpen(false);
    if (selector === null) {
      onChange({ modelId: null, thinkingLevel: null });
      return;
    }
    if (selector.startsWith(ISOLATED_PREFIX)) {
      const nextId = selector.slice(ISOLATED_PREFIX.length);
      onChange({ modelId: nextId, thinkingLevel: null });
      return;
    }
    const picked = models.find((m) => `${m.provider}/${m.id}` === selector) ?? null;
    const nextEfforts = picked?.thinking?.efforts ?? [];
    const keepThinking =
      thinkingLevel !== null &&
      ((thinkingLevel === "auto" && nextEfforts.length > 0) || nextEfforts.includes(thinkingLevel));
    onChange({
      modelId: selector,
      thinkingLevel: keepThinking ? thinkingLevel : null,
    });
  }

  return (
    <div className="min-w-0 space-y-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <ModelThinkingCapsule
          tone={unavailable ? "copper" : "neutral"}
          modelLabel={modelLabel}
          modelAriaLabel={`${label}: ${modelLabel}`}
          modelTitle={modelId ?? "No model selected (inactive draft)"}
          modelDisabled={disabled}
          onOpenModelPicker={() => {
            setThinkingMenuOpen(false);
            setPaletteOpen(true);
          }}
          showThinking={showThinking}
          thinkingLabel={thinkingLabel}
          thinkingDim={thinkingLevel === null}
          thinkingAriaLabel={`Thinking level: ${thinkingLabel}`}
          thinkingTitle={thinkingLevel ? thinkingLevelTitle(thinkingLevel) : "Model default thinking level"}
          thinkingDisabled={disabled}
          thinkingMenuOpen={thinkingMenuOpen}
          onToggleThinkingMenu={() => setThinkingMenuOpen((open) => !open)}
          onCloseThinkingMenu={() => setThinkingMenuOpen(false)}
          thinkingValue={thinkingLevel}
          thinkingOptions={thinkingOptions}
          onSelectThinking={(value) => {
            setThinkingMenuOpen(false);
            onChange({ modelId, thinkingLevel: value });
          }}
        />
        {loading && <span className="text-xs text-ink-faint">Loading models…</span>}
      </div>

      {!loading && models.length === 0 && (
        <p className="text-xs text-copper">
          {error ? `Could not load models (${error}). ` : "No models available on this host. "}
          {instanceId === null ? (
            <button
              type="button"
              onClick={() => openSettings("providers")}
              className="underline decoration-dotted hover:text-ink"
            >
              Provider keys
            </button>
          ) : (
            <span>Configure providers on {hostLabel}.</span>
          )}
          {error && (
            <>
              {" · "}
              <button type="button" onClick={retry} className="underline decoration-dotted hover:text-ink">
                Retry
              </button>
            </>
          )}
        </p>
      )}

      {paletteOpen && (
        <ModelPalette
          variant="agent"
          models={models}
          current={paletteSelector}
          emptyHint={emptyHint}
          instanceId={instanceId}
          onPick={handlePick}
          onClose={() => setPaletteOpen(false)}
        />
      )}
    </div>
  );
}
