import { useState } from "react";
import type { PlanReviewLoopMode } from "@omp-ui/core/types";
import {
  PLAN_REVIEW_DEFAULT_MAX_EXCHANGES,
  PLAN_REVIEW_MAX_EXCHANGES,
  PLAN_REVIEW_MIN_EXCHANGES,
} from "@omp-ui/core/plan-review";
import { useStore } from "../../store";
import { IS_ELECTRON } from "../../lib/platform";
import { agentCommand } from "../agents/actions";
import { Button, ChoiceCapsule, Switch } from "../ui";
import { Row } from "./rows";
import { FirefoxSettings } from "./FirefoxSettings";

function StopAgents({ hostId }: { hostId: string }) {
  const submitAgent = useStore((s) => s.submitAgent);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");

  async function stopAll() {
    setBusy(true);
    setStatus("Requesting stop…");
    try {
      const receipt = await submitAgent(agentCommand(null, { kind: "stopAll" }, 0), hostId);
      setStatus(receipt.status === "blocked" || receipt.status === "conflict"
        ? receipt.reason ?? "Stop request refused."
        : "Stop requested.");
    } catch {
      setStatus("Could not confirm the stop request. Check the host connection.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button size="xs" disabled={busy} onClick={() => void stopAll()}>Stop all agents</Button>
      <span role="status" className="text-xs text-ink-mid">{status}</span>
    </div>
  );
}

/**
 * Settings → Experimental: independent app-global gates. Lab and the
 * autoresearch bridge remain separately controlled. Routines (#1244),
 * Artifacts (#1307), and Swarm graduated to their own Settings pages.
 */
export function ExperimentalPage() {
  const state = useStore((s) => s.state);
  const setAgentsEnabled = useStore((s) => s.setPersistentAgentsEnabled);
  const setNativeSharingEnabled = useStore((s) => s.setNativeSharingEnabled);
  const features = state?.agentFeatures;
  const agentsOn = features?.override ?? state?.persistentAgentsEnabled === true;
  const [saving, setSaving] = useState(false);
  const local = IS_ELECTRON && !!features;
  const setExperimentsEnabled = useStore((s) => s.setExperimentsEnabled);
  const setAutoresearchEnabled = useStore((s) => s.setAutoresearchEnabled);
  const setPlanReviewLoopMode = useStore((s) => s.setPlanReviewLoopMode);
  const setPlanReviewLoopMaxExchanges = useStore((s) => s.setPlanReviewLoopMaxExchanges);
  const loopMode: PlanReviewLoopMode = state?.planReviewLoopMode ?? "off";
  const storedMax = state?.planReviewLoopMaxExchanges ?? PLAN_REVIEW_DEFAULT_MAX_EXCHANGES;
  const [maxDraft, setMaxDraft] = useState<string | null>(null);
  const displayedMax = maxDraft ?? String(storedMax);

  const commitMaxExchanges = (raw: string) => {
    const parsed = Number.parseInt(raw.trim(), 10);
    setMaxDraft(null);
    if (!Number.isFinite(parsed)) return;
    const clamped = Math.max(
      PLAN_REVIEW_MIN_EXCHANGES,
      Math.min(PLAN_REVIEW_MAX_EXCHANGES, parsed),
    );
    if (clamped !== storedMax) {
      void setPlanReviewLoopMaxExchanges(clamped);
    }
  };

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
        title="Persistent Agents"
        hint="Exposes personal assistance, reviewed jobs, and manual session invitations with your permissions. Your home host keeps approved background work running while this client is disconnected. Turning this off stops this owner and hides agents here without stopping other joined owners or deleting data."
      >
        <Switch
          label="Persistent Agents"
          on={agentsOn}
          disabled={!local || features.override !== null || saving}
          onChange={(next) => {
            setSaving(true);
            void setAgentsEnabled(next).finally(() => setSaving(false));
          }}
        />
      </Row>
      <Row
        title="Native session sharing"
        hint="Experimental: share one live native session with coworkers in any browser over Remote access. Guests need no omp-ui install; the share lives only in memory and stops when Remote access or this app stops. Remote access must be enabled for coworkers on the same network or VPN to connect."
      >
        <Switch
          label="Native session sharing"
          on={state?.nativeSharingEnabled === true}
          disabled={!IS_ELECTRON}
          onChange={(next) => void setNativeSharingEnabled(next)}
        />
      </Row>
      <div className="space-y-1 text-xs text-ink-mid" role="status">
        {!local && <p>Change this setting in the local desktop app.</p>}
        {features?.override != null && <p>Boot override: locked {features.override ? "on" : "off"}.</p>}
        {agentsOn && features?.isolation === "checking" && <p>Checking runtime isolation…</p>}
        {agentsOn && features?.isolation === "blocked" && (
          <p>Runtime blocked: {features.reason ?? "Isolation could not be verified."}</p>
        )}
        {features && features.pendingStops > 0 && <p>Pending stops: {features.pendingStops}</p>}
      </div>
      {local && agentsOn && state?.agentsProtocol === 1 && (
        <StopAgents key={features.hostId} hostId={features.hostId} />
      )}
      <div className="mt-4 -mx-4">
        <FirefoxSettings />
      </div>
      <Row
        title="Linked Plan → Build review (beta)"
        hint="Launches the fresh or worktree builder as the main session with its planning session nested underneath in read-only Plan mode so the builder can ask questions and the planner verifies the finished diff automatically."
      >
        <ChoiceCapsule
          label="Linked Plan → Build review mode"
          value={loopMode}
          options={[
            { value: "off", label: "Off" },
            { value: "manual", label: "Manual" },
            { value: "on", label: "On" },
          ]}
          onChange={(next) => void setPlanReviewLoopMode(next as PlanReviewLoopMode)}
        />
      </Row>
      {loopMode !== "off" && (
        <Row
          title="Max automated exchanges"
          hint="Maximum combined builder questions and planner review bounce-backs before pausing for human input (1–20)."
        >
          <input
            type="number"
            aria-label="Max automated exchanges"
            min={PLAN_REVIEW_MIN_EXCHANGES}
            max={PLAN_REVIEW_MAX_EXCHANGES}
            step={1}
            value={displayedMax}
            onChange={(e) => {
              const raw = e.target.value;
              setMaxDraft(raw);
              const parsed = Number.parseInt(raw.trim(), 10);
              if (
                Number.isInteger(parsed) &&
                parsed >= PLAN_REVIEW_MIN_EXCHANGES &&
                parsed <= PLAN_REVIEW_MAX_EXCHANGES
              ) {
                void setPlanReviewLoopMaxExchanges(parsed);
              }
            }}
            onBlur={(e) => commitMaxExchanges(e.target.value)}
            className="w-20 rounded-md border border-line bg-void px-2 py-1 text-right font-mono text-xs text-ink outline-none focus:border-ink-mid"
          />
        </Row>
      )}
    </div>
  );
}

export function ExperimentalFooter() {
  return <p>Applies to sessions started afterwards; a running session keeps the bridges it launched with.</p>;
}
