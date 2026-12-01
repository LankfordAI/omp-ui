import { useStore } from "../../store";
import { SwarmModelsEditor } from "../SwarmModelsEditor";
import { Switch } from "../ui";
import { Row } from "./rows";

/**
 * Settings → Experimental: independent app-global gates. Lab and the
 * autoresearch bridge remain separately controlled. Routines (#1244) and
 * Artifacts (#1307) graduated to their own Settings pages.
 */
export function ExperimentalPage() {
  const state = useStore((s) => s.state);
  const setExperimentsEnabled = useStore((s) => s.setExperimentsEnabled);
  const setAutoresearchEnabled = useStore((s) => s.setAutoresearchEnabled);
  const setSwarmEnabled = useStore((s) => s.setSwarmEnabled);
  return (
    <div className="px-4 py-3">
      <Row
        title="Experiments lab (beta)"
        hint="Adds the Lab, the New experiment dialog, and the /autoresearch start and lab verbs. Off hides those surfaces and leaves /autoresearch to OMP."
      >
        <Switch
          on={state?.experimentsEnabled === true}
          onChange={(next) => void setExperimentsEnabled(next)}
          label="Experiments lab (beta)"
        />
      </Row>
      <Row
        title="Autoresearch bridge (beta)"
        hint="Arms new sessions with omp-ui's autoresearch bridge: the /autoresearch chip, live mode and goal for the Lab, and the propose_experiment interview tool. Off leaves OMP's own loop untouched; experiments launched from the Lab still run without the chip."
      >
        <Switch
          on={state?.autoresearchEnabled === true}
          onChange={(next) => void setAutoresearchEnabled(next)}
          label="Autoresearch bridge (beta)"
        />
      </Row>
      <Row
        title="Swarm orchestration (experimental)"
        hint="Enables /swarm in native Build-mode project sessions to coordinate named workers and a verifier over a shared durable board with isolated worktrees and an Inspector Rail Swarm pane."
      >
        <Switch
          on={state?.swarmEnabled === true}
          onChange={(next) => void setSwarmEnabled(next)}
          label="Swarm orchestration (experimental)"
        />
      </Row>
      {state?.swarmEnabled === true && (
        <div className="mt-2 border-t border-line-soft pt-3">
          <SwarmModelsEditor project={null} instanceId={null} />
        </div>
      )}
    </div>
  );
}

export function ExperimentalFooter() {
  return <p>Applies to sessions started afterwards; a running session keeps the bridges it launched with.</p>;
}
