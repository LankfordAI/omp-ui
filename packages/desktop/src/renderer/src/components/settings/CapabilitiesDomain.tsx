import { CouncilRosterEditor } from "../CouncilRoster";
import { SwarmModelsEditor } from "../SwarmModelsEditor";
import { ArtifactsPage } from "./ArtifactsPage";
import { CouncilPage } from "./CouncilPage";
import { ExperimentalPage } from "./ExperimentalPage";
import type { DomainViewContext } from "./omp-helpers";
import { RoutinesPage } from "./RoutinesPage";
import { SwarmPage } from "./SwarmPage";

export function CapabilitiesDomain({ ctx }: { ctx: DomainViewContext }) {
  if (ctx.scope === "project") {
    if (ctx.project === null) return null;
    if (ctx.subTab === "swarm") {
      return (
        <section
          data-setting-id="project-swarm"
          aria-labelledby="project-settings-swarm"
          className="pb-3"
        >
          <h3 id="project-settings-swarm" className="px-4 pt-4 text-sm font-semibold text-ink">
            Swarm
          </h3>
          <div className="px-4 pt-3">
            <SwarmModelsEditor project={ctx.project} instanceId={ctx.instanceId} />
          </div>
          <p className="px-4 pt-2 text-xs text-ink-faint">
            Overrides global swarm role defaults for this project. Applied to swarms started afterwards and members spawned without an explicit model.
          </p>
        </section>
      );
    }

    return (
      <section
        data-setting-id="project-council"
        aria-labelledby="project-settings-council"
        className="pb-3"
      >
        <h3 id="project-settings-council" className="px-4 pt-4 text-sm font-semibold text-ink">
          Council
        </h3>
        <CouncilRosterEditor scopeCwd={ctx.project.path} instanceId={ctx.instanceId} />
        <p className="px-4 pt-2 text-xs text-ink-faint">
          Stored in omp-ui's own state, per project. /council asks these members; running sessions pick up changes on restart.
        </p>
      </section>
    );
  }

  if (ctx.subTab === "routines-artifacts") {
    return (
      <div className="divide-y divide-line-soft">
        <div data-setting-id="routines">
          <RoutinesPage />
        </div>
        <div data-setting-id="artifacts">
          <ArtifactsPage />
        </div>
      </div>
    );
  }

  if (ctx.subTab === "experimental") {
    return (
      <div data-setting-id="experimental">
        <ExperimentalPage />
      </div>
    );
  }

  // Council & Swarm
  return (
    <div className="divide-y divide-line-soft">
      <div data-setting-id="council">
        <CouncilPage />
      </div>
      <div data-setting-id="swarm">
        <SwarmPage />
      </div>
    </div>
  );
}
