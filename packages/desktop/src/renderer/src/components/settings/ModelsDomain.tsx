import {
  OMP_MAX_CONCURRENCY_KEY,
  OMP_MODEL_ROLE_STORAGE_KEY,
  OMP_MODEL_ROLES_KEY,
  OMP_SUBAGENT_MODELS_KEY,
  SESSION_MAX_COST_KEY,
  SESSION_WARN_COST_KEY,
  UNPAUSED_PROVIDERS_KEY,
} from "@omp-ui/core/omp-settings-keys";
import { useStore } from "../../store";
import { ProjectModelPins } from "../ProjectSettings";
import { Switch } from "../ui";
import { ModelRolesSection } from "./ModelRolesSection";
import {
  OmpSettingGroupBlocks,
  OmpStatusBanner,
  ompEntriesByKey,
  type DomainViewContext,
} from "./omp-helpers";
import { ProvidersPage } from "./ProvidersPage";
import { Row } from "./rows";
import { SpendCapSection } from "./SpendCapSection";
import { SubagentConcurrencySection } from "./SubagentConcurrencySection";
import { SubagentModelsSection } from "./SubagentModelsSection";
import { UnpausedProvidersSection } from "./UnpausedProvidersSection";

export function ModelsDomain({ ctx }: { ctx: DomainViewContext }) {
  const state = useStore((s) => s.state);
  const setSubagentModelInheritByDefault = useStore((s) => s.setSubagentModelInheritByDefault);
  const byKey = ompEntriesByKey(ctx.load);
  const ompReady = ctx.load.status === "loaded" && ctx.load.snapshot.error === null;

  if (ctx.scope === "project") {
    if (ctx.project === null) return null;
    if (ctx.subTab === "subagents") {
      if (ctx.instanceId !== null) {
        return (
          <p className="px-4 py-4 text-xs text-ink-faint">
            Subagent models, concurrency, and spend caps edit this host's local .omp/config.yml and are only available for projects on this computer.
          </p>
        );
      }
      return (
        <div className="pb-3">
          <OmpStatusBanner load={ctx.load} writeError={ctx.writeError} retry={ctx.retry} />
          {ompReady && (
            <>
              <div data-setting-id="project-subagents-spend">
                <SubagentModelsSection
                  entry={byKey.get(OMP_SUBAGENT_MODELS_KEY)}
                  projectCwd={ctx.project.path}
                  pendingKey={ctx.pendingKey}
                  commit={ctx.commit}
                  retry={ctx.retry}
                  forcedScope="project"
                />
                <SubagentConcurrencySection
                  entry={byKey.get(OMP_MAX_CONCURRENCY_KEY)}
                  projectCwd={ctx.project.path}
                  pendingKey={ctx.pendingKey}
                  commit={ctx.commit}
                  retry={ctx.retry}
                  forcedScope="project"
                />
                <SpendCapSection
                  warnEntry={byKey.get(SESSION_WARN_COST_KEY)}
                  maxEntry={byKey.get(SESSION_MAX_COST_KEY)}
                  projectCwd={ctx.project.path}
                  pendingKey={ctx.pendingKey}
                  commit={ctx.commit}
                  retry={ctx.retry}
                  forcedScope="project"
                />
              </div>
            </>
          )}
        </div>
      );
    }

    return (
      <section
        data-setting-id="project-models"
        aria-labelledby="project-settings-models"
        className="px-4 py-4"
      >
        <h3 id="project-settings-models" className="mb-4 text-sm font-semibold text-ink">
          Default models
        </h3>
        <ProjectModelPins project={ctx.project} instanceId={ctx.instanceId} />
      </section>
    );
  }

  const showProviders = ctx.subTab === "all" || ctx.subTab === "providers";
  const showTransport = ctx.subTab === "all" || ctx.subTab === "transport";
  const showRoles = ctx.subTab === "all" || ctx.subTab === "roles";
  const showSpend = ctx.subTab === "all" || ctx.subTab === "spend";
  const rolesEntry = byKey.get(OMP_MODEL_ROLES_KEY);
  const showOmpBanner = showTransport || showRoles || showSpend;

  return (
    <div className="pb-3">
      {showProviders && (
        <div data-setting-id="providers">
          <ProvidersPage
            projectCwd={ctx.projectCwd}
            load={ctx.load}
            pendingKey={ctx.pendingKey}
            ompError={ctx.writeError}
            commit={ctx.commit}
            retry={ctx.retry}
            hidePrivacy
          />
          {ompReady && (
            <div data-setting-id={`omp:${UNPAUSED_PROVIDERS_KEY}`}>
              <UnpausedProvidersSection
                entry={byKey.get(UNPAUSED_PROVIDERS_KEY)}
                pendingKey={ctx.pendingKey}
                commit={ctx.commit}
              />
            </div>
          )}
        </div>
      )}

      {showOmpBanner && (
        <OmpStatusBanner load={ctx.load} writeError={ctx.writeError} retry={ctx.retry} />
      )}

      {showTransport && ompReady && (
        <div className={ctx.subTab === "all" ? "mt-2 border-t border-line-soft" : undefined}>
          <OmpSettingGroupBlocks
            titles={["Providers"]}
            byKey={byKey}
            pendingKey={ctx.pendingKey}
            commit={ctx.commit}
          />
        </div>
      )}

      {showRoles && (
        <div className={ctx.subTab === "all" ? "mt-2 border-t border-line-soft" : undefined}>
          <div className="px-4">
            <Row
              settingId="subagent-model-inherit"
              title="Subagents inherit the session model"
              hint="New sessions spawn every subagent on the session's own model unless a narrower choice says otherwise. Applies to sessions launched afterwards, and to running sessions whose per-agent choice is unset."
            >
              <Switch
                on={state?.subagentModelInheritByDefault ?? true}
                onChange={(next) => void setSubagentModelInheritByDefault(next)}
                label="Subagents inherit the session model"
              />
            </Row>
          </div>
          {ompReady && (
            <>
              {rolesEntry !== undefined && (
                <div data-setting-id={`omp:${OMP_MODEL_ROLES_KEY}`}>
                  <ModelRolesSection
                    entry={rolesEntry}
                    storageEntry={byKey.get(OMP_MODEL_ROLE_STORAGE_KEY)}
                    pendingKey={ctx.pendingKey}
                    commit={ctx.commit}
                  />
                </div>
              )}
              <div data-setting-id={`omp:${OMP_SUBAGENT_MODELS_KEY}`}>
                <SubagentModelsSection
                  entry={byKey.get(OMP_SUBAGENT_MODELS_KEY)}
                  projectCwd={ctx.projectCwd}
                  pendingKey={ctx.pendingKey}
                  commit={ctx.commit}
                  retry={ctx.retry}
                  forcedScope="global"
                />
              </div>
              <div data-setting-id={`omp:${OMP_MAX_CONCURRENCY_KEY}`}>
                <SubagentConcurrencySection
                  entry={byKey.get(OMP_MAX_CONCURRENCY_KEY)}
                  projectCwd={ctx.projectCwd}
                  pendingKey={ctx.pendingKey}
                  commit={ctx.commit}
                  retry={ctx.retry}
                  forcedScope="global"
                />
              </div>
              <OmpSettingGroupBlocks
                titles={["Subagents"]}
                byKey={byKey}
                pendingKey={ctx.pendingKey}
                commit={ctx.commit}
              />
            </>
          )}
        </div>
      )}

      {showSpend && ompReady && (
        <div
          data-setting-id={`omp:${SESSION_MAX_COST_KEY}`}
          className={ctx.subTab === "all" ? "mt-2 border-t border-line-soft" : undefined}
        >
          <SpendCapSection
            warnEntry={byKey.get(SESSION_WARN_COST_KEY)}
            maxEntry={byKey.get(SESSION_MAX_COST_KEY)}
            projectCwd={ctx.projectCwd}
            pendingKey={ctx.pendingKey}
            commit={ctx.commit}
            retry={ctx.retry}
            forcedScope="global"
          />
        </div>
      )}
    </div>
  );
}
