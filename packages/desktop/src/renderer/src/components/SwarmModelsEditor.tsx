import { useEffect, useMemo, useRef, useState } from "react";
import {
  EMPTY_SWARM_ROLE_MODELS,
  normalizeSwarmRoleModelSelector,
  SWARM_ROLES,
  type SwarmRole,
} from "@omp-ui/core/swarm";
import type { ModelCatalogSnapshot, ProjectRecord, SwarmRoleModels } from "@omp-ui/core/types";
import { displayMessage } from "../backend";
import type { ModelInfo } from "../lib/rpc-types";
import { findInstance, useStore } from "../store";
import { ModelPalette } from "./ModelSelector";
import { Button, Chip, Label } from "./ui";

type ChatCatalogLoad =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "loaded"; snapshot: ModelCatalogSnapshot };

const EMPTY_MODELS: ModelInfo[] = [];

const ROLE_META: Record<SwarmRole, { label: string; hint: string }> = {
  coordinator: {
    label: "Coordinator",
    hint: "Orchestrates the swarm, decomposes work, and manages members. Applied when /swarm starts.",
  },
  worker: {
    label: "Worker",
    hint: "Implements delegated slices (isolated worktree by default). Used when add_member omits a model.",
  },
  verifier: {
    label: "Verifier",
    hint: "Independently inspects diffs and runs checks (shared checkout by default). Used when add_member omits a model.",
  },
};

function draftsFromModels(models: SwarmRoleModels): Record<SwarmRole, string> {
  return {
    coordinator: models.coordinator ?? "",
    worker: models.worker ?? "",
    verifier: models.verifier ?? "",
  };
}

function emptyErrors(): Record<SwarmRole, string | null> {
  return { coordinator: null, worker: null, verifier: null };
}

/**
 * Per-agent-type default model configuration for /swarm (issue #1495).
 * Shared between Settings → Experimental (global defaults, `project === null`)
 * and Project settings → Swarm (per-project overrides).
 */
export function SwarmModelsEditor({
  project,
  instanceId = null,
}: {
  project: ProjectRecord | null;
  instanceId?: string | null;
}) {
  const state = useStore((s) => s.state);
  const rpc = useStore((s) => s.rpc);
  const readChatModels = useStore((s) => s.readChatModels);
  const setSwarmModels = useStore((s) => s.setSwarmModels);
  const setProjectSwarmModels = useStore((s) => s.setProjectSwarmModels);

  const isProject = project !== null;
  const scopeCwd = project?.path ?? null;

  const globalModels = useMemo<SwarmRoleModels>(
    () =>
      instanceId === null
        ? (state?.swarmModels ?? EMPTY_SWARM_ROLE_MODELS)
        : (findInstance(state, instanceId)?.swarmModels ?? EMPTY_SWARM_ROLE_MODELS),
    [state, instanceId],
  );

  const storedModels = useMemo<SwarmRoleModels>(
    () => (isProject ? (project.swarmModels ?? EMPTY_SWARM_ROLE_MODELS) : globalModels),
    [isProject, project?.swarmModels, globalModels],
  );

  const [drafts, setDrafts] = useState<Record<SwarmRole, string>>(() =>
    draftsFromModels(storedModels),
  );
  const [roleErrors, setRoleErrors] = useState<Record<SwarmRole, string | null>>(emptyErrors);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [pickRole, setPickRole] = useState<SwarmRole | null>(null);
  const [catalog, setCatalog] = useState<ChatCatalogLoad>({ status: "idle" });

  const lastCommittedRef = useRef<SwarmRoleModels>({ ...storedModels });
  const prevStoredRef = useRef<SwarmRoleModels>({ ...storedModels });
  const prevScopeRef = useRef<{ scopeCwd: string | null; instanceId: string | null }>({
    scopeCwd,
    instanceId,
  });
  const scopeTokenRef = useRef(0);
  const pendingSavesRef = useRef(0);
  const saveChainRef = useRef<Promise<unknown>>(Promise.resolve());

  useEffect(() => {
    const scopeChanged =
      prevScopeRef.current.scopeCwd !== scopeCwd ||
      prevScopeRef.current.instanceId !== instanceId;
    if (scopeChanged) {
      scopeTokenRef.current += 1;
      prevScopeRef.current = { scopeCwd, instanceId };
      prevStoredRef.current = { ...storedModels };
      lastCommittedRef.current = { ...storedModels };
      setDrafts(draftsFromModels(storedModels));
      setRoleErrors(emptyErrors());
      setSaveError(null);
      setPickRole(null);
      return;
    }

    const prevStored = prevStoredRef.current;
    prevStoredRef.current = { ...storedModels };

    setDrafts((current) => {
      let changed = false;
      const next = { ...current };
      for (const role of SWARM_ROLES) {
        if (storedModels[role] === prevStored[role]) continue;
        const expectedBefore = prevStored[role] ?? "";
        const committedNow = lastCommittedRef.current[role] ?? "";
        if (current[role] === expectedBefore || current[role] === committedNow) {
          const incoming = storedModels[role] ?? "";
          if (next[role] !== incoming) {
            next[role] = incoming;
            changed = true;
          }
        }
      }
      return changed ? next : current;
    });

    if (pendingSavesRef.current === 0) {
      lastCommittedRef.current = { ...storedModels };
    }
  }, [scopeCwd, instanceId, storedModels.coordinator, storedModels.worker, storedModels.verifier]);

  // Remote projects list a live session's catalog from that instance; local
  // uses omp's chat catalog with fallback to live session models if needed.
  const liveModels = useMemo(() => {
    if (instanceId !== null) {
      if (scopeCwd === null) return EMPTY_MODELS;
      const group = findInstance(state, instanceId)?.projects.find(
        (g) => g.project.path === scopeCwd,
      );
      for (const session of group?.sessions ?? []) {
        if (session.live !== "live") continue;
        const list = rpc[session.tabId]?.availableModels;
        if (list !== undefined && list.length > 0) return list;
      }
      return EMPTY_MODELS;
    }
    const projects = state?.projects ?? [];
    if (scopeCwd !== null) {
      const group = projects.find((g) => g.project.path === scopeCwd);
      for (const session of group?.sessions ?? []) {
        if (session.live !== "live") continue;
        const list = rpc[session.tabId]?.availableModels;
        if (list !== undefined && list.length > 0) return list;
      }
    }
    for (const group of projects) {
      for (const session of group.sessions) {
        if (session.live !== "live") continue;
        const list = rpc[session.tabId]?.availableModels;
        if (list !== undefined && list.length > 0) return list;
      }
    }
    return EMPTY_MODELS;
  }, [state, rpc, scopeCwd, instanceId]);

  const canPick = instanceId === null || liveModels.length > 0;

  const paletteModels = useMemo<ModelInfo[] | null>(() => {
    if (instanceId !== null) return liveModels.length > 0 ? liveModels : null;
    if (catalog.status !== "loaded") return null;
    if (catalog.snapshot.discovered && catalog.snapshot.models.length > 0) {
      return catalog.snapshot.models;
    }
    if (liveModels.length > 0) return liveModels;
    return null;
  }, [instanceId, catalog, liveModels]);

  const enqueueSave = <T,>(work: () => Promise<T>): Promise<T> => {
    pendingSavesRef.current += 1;
    const run = saveChainRef.current
      .catch(() => undefined)
      .then(work)
      .finally(() => {
        pendingSavesRef.current = Math.max(0, pendingSavesRef.current - 1);
      });
    saveChainRef.current = run.catch(() => undefined);
    return run;
  };

  const persistModels = (next: SwarmRoleModels, scopeToken: number): Promise<boolean> =>
    enqueueSave(async () => {
      if (scopeTokenRef.current === scopeToken) setSaveError(null);
      try {
        if (project !== null) {
          const allEmpty = SWARM_ROLES.every((r) => next[r] === null);
          await setProjectSwarmModels(project.path, allEmpty ? null : next, instanceId);
        } else {
          await setSwarmModels(next);
        }
        return true;
      } catch (err) {
        if (scopeTokenRef.current === scopeToken) setSaveError(displayMessage(err));
        return false;
      }
    });

  const commitValue = (role: SwarmRole, nextValue: string | null): void => {
    const scopeToken = scopeTokenRef.current;
    const prev = lastCommittedRef.current[role];
    const nextModels: SwarmRoleModels = { ...lastCommittedRef.current, [role]: nextValue };
    lastCommittedRef.current = nextModels;
    setDrafts((d) => ({ ...d, [role]: nextValue ?? "" }));
    setRoleErrors((e) => ({ ...e, [role]: null }));
    void persistModels(nextModels, scopeToken).then((ok) => {
      if (!ok && scopeTokenRef.current === scopeToken) {
        lastCommittedRef.current = { ...lastCommittedRef.current, [role]: prev };
      }
    });
  };

  const commitDraft = (role: SwarmRole): void => {
    const trimmed = drafts[role].trim();
    const committed = lastCommittedRef.current[role];
    if (trimmed === "") {
      setRoleErrors((e) => ({ ...e, [role]: null }));
      setDrafts((d) => ({ ...d, [role]: "" }));
      if (committed !== null) {
        commitValue(role, null);
      }
      return;
    }
    const normalized = normalizeSwarmRoleModelSelector(trimmed);
    if (normalized === null) {
      setRoleErrors((e) => ({
        ...e,
        [role]: "Use provider/model-id or provider/model-id:level",
      }));
      return;
    }
    setRoleErrors((e) => ({ ...e, [role]: null }));
    setDrafts((d) => ({ ...d, [role]: normalized }));
    if (normalized !== committed) {
      commitValue(role, normalized);
    }
  };

  const openPicker = (role: SwarmRole): void => {
    setPickRole(role);
    if (instanceId !== null || catalog.status !== "idle") return;
    setCatalog({ status: "loading" });
    readChatModels().then(
      (snapshot) => setCatalog({ status: "loaded", snapshot }),
      (err: unknown) =>
        setCatalog({
          status: "loaded",
          snapshot: { models: [], discovered: false, error: displayMessage(err) },
        }),
    );
  };

  const hasProjectOverrides =
    isProject && SWARM_ROLES.some((role) => storedModels[role] !== null);

  const resetAllToGlobal = (): void => {
    if (project === null) return;
    const scopeToken = scopeTokenRef.current;
    const prev = { ...lastCommittedRef.current };
    lastCommittedRef.current = { ...EMPTY_SWARM_ROLE_MODELS };
    setDrafts(draftsFromModels(EMPTY_SWARM_ROLE_MODELS));
    setRoleErrors(emptyErrors());
    setSaveError(null);
    void enqueueSave(async () => {
      try {
        await setProjectSwarmModels(project.path, null, instanceId);
      } catch (err) {
        if (scopeTokenRef.current === scopeToken) {
          lastCommittedRef.current = prev;
          setSaveError(displayMessage(err));
        }
      }
    });
  };

  const defaultPlaceholder = "provider/model-id[:level] — blank = default";

  return (
    <div className="space-y-3" data-testid="swarm-models-editor">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <Label>Default models by agent type</Label>
          <p className="mt-0.5 text-xs leading-relaxed text-ink-faint">
            {isProject
              ? "Override global swarm defaults for this project. Leave a role blank to inherit the global setting."
              : "App-wide defaults for /swarm agent roles. Projects can override any role in Project settings under Swarm."}
          </p>
        </div>
        {hasProjectOverrides && (
          <Button
            size="xs"
            variant="ghost"
            tone="rose"
            data-swarm-role-action="reset"
            onClick={resetAllToGlobal}
          >
            Reset all to global
          </Button>
        )}
      </div>

      <div className="divide-y divide-line-soft">
        {SWARM_ROLES.map((role) => {
          const { label, hint } = ROLE_META[role];
          const storedVal = storedModels[role];
          const globalVal = globalModels[role];
          const draft = drafts[role];
          const roleError = roleErrors[role];
          const sourceLabel = isProject
            ? storedVal !== null
              ? "Project"
              : globalVal !== null
                ? "Global"
                : "Default"
            : storedVal !== null
              ? "Global"
              : "Default";
          const placeholder =
            isProject && globalVal !== null
              ? `Inherit global (${globalVal})`
              : defaultPlaceholder;

          return (
            <div key={role} className="space-y-1.5 py-2.5 first:pt-1 last:pb-1">
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-ink">{label}</span>
                <Chip tone={sourceLabel === "Project" ? "copper" : "neutral"}>
                  {sourceLabel}
                </Chip>
              </div>
              <p className="text-xs leading-relaxed text-ink-faint">{hint}</p>
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  spellCheck={false}
                  aria-label={`${label} model`}
                  value={draft}
                  placeholder={placeholder}
                  onChange={(event) => {
                    const next = event.target.value;
                    setDrafts((d) => ({ ...d, [role]: next }));
                    if (roleError !== null) {
                      setRoleErrors((e) => ({ ...e, [role]: null }));
                    }
                  }}
                  onBlur={(event) => {
                    const nextTarget = event.relatedTarget as HTMLElement | null;
                    const actionEl = nextTarget?.closest?.("[data-swarm-role-action]") as HTMLElement | null;
                    const action = actionEl?.dataset?.swarmRoleAction;
                    const actionRole = actionEl?.dataset?.swarmRole;
                    if (action === "reset" || (action === "clear" && actionRole === role)) {
                      return;
                    }
                    commitDraft(role);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      commitDraft(role);
                    } else if (event.key === "Escape") {
                      event.preventDefault();
                      setDrafts((d) => ({ ...d, [role]: storedVal ?? "" }));
                      setRoleErrors((e) => ({ ...e, [role]: null }));
                    }
                  }}
                  className="h-8 min-w-0 flex-1 rounded-md border border-line bg-void px-2 font-mono text-xs text-ink outline-none placeholder:text-ink-faint focus:border-ink-mid disabled:opacity-60"
                />
                <Button
                  size="xs"
                  disabled={!canPick}
                  onClick={() => openPicker(role)}
                >
                  Pick…
                </Button>
                {storedVal !== null && (
                  <Button
                    size="xs"
                    tone="rose"
                    data-swarm-role-action="clear"
                    data-swarm-role={role}
                    onClick={() => commitValue(role, null)}
                  >
                    Clear
                  </Button>
                )}
              </div>
              {roleError !== null ? (
                <p role="alert" className="text-xs text-rose">
                  {roleError}
                </p>
              ) : (
                draft.trim() === "" && (
                  <p className="text-xs text-ink-faint">
                    {isProject && globalVal !== null
                      ? `Inherits global: ${globalVal}`
                      : "Uses session or project default"}
                  </p>
                )
              )}
            </div>
          );
        })}
      </div>

      {saveError !== null && (
        <p role="alert" className="text-xs text-rose">
          {saveError}
        </p>
      )}

      {pickRole !== null && instanceId === null && catalog.status === "loading" && (
        <p className="text-xs text-ink-faint">Reading models…</p>
      )}
      {pickRole !== null &&
        instanceId === null &&
        catalog.status === "loaded" &&
        paletteModels === null && (
          <p className="text-xs text-ink-faint">
            {`Model list failed: ${catalog.snapshot.error ?? "No models discovered"} — the field stays editable`}
          </p>
        )}
      {pickRole !== null && paletteModels !== null && (
        <ModelPalette
          variant="subagent"
          models={paletteModels}
          current={storedModels[pickRole]}
          allowInherit={false}
          instanceId={instanceId}
          onClose={() => setPickRole(null)}
          onPick={(selector) => {
            const target = pickRole;
            setPickRole(null);
            commitValue(target, selector);
          }}
        />
      )}
    </div>
  );
}
