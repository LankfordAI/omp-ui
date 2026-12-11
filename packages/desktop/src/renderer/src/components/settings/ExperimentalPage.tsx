import { useState } from "react";
import type { PlanReviewLoopMode } from "@omp-ui/core/types";
import {
  PLAN_REVIEW_DEFAULT_MAX_EXCHANGES,
  PLAN_REVIEW_MAX_EXCHANGES,
  PLAN_REVIEW_MIN_EXCHANGES,
} from "@omp-ui/core/plan-review";
import { useStore } from "../../store";
import { ChoiceCapsule, Switch } from "../ui";
import { Row } from "./rows";

/**
 * Settings → Experimental: independent app-global gates. Lab and the
 * autoresearch bridge remain separately controlled. Routines (#1244),
 * Artifacts (#1307), and Swarm graduated to their own Settings pages.
 */
export function ExperimentalPage() {
  const state = useStore((s) => s.state);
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
