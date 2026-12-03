import { useStore } from "../../store";
import { SwarmModelsEditor } from "../SwarmModelsEditor";
import { Switch } from "../ui";
import { CommitField, Row } from "./rows";

/**
 * Parse a committed USD spend cap draft: blank or `0` clears the cap (`null`);
 * finite values in `(0, 1000]` set the cap; anything else is dropped (`undefined`).
 */
function parseSwarmSpendCapUsd(raw: string): number | null | undefined {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const value = Number(trimmed);
  if (!Number.isFinite(value)) return undefined;
  if (value === 0) return null;
  return value > 0 && value <= 1000 ? value : undefined;
}

/**
 * Settings → Swarm: host-local Swarm orchestration gate (ADR-0103), default
 * spend cap, and default per-role model overrides. Graduated out of
 * Experimental.
 */
export function SwarmPage() {
  const state = useStore((s) => s.state);
  const setSwarmEnabled = useStore((s) => s.setSwarmEnabled);
  const setSwarmDefaultSpendCapUsd = useStore((s) => s.setSwarmDefaultSpendCapUsd);
  const swarmOn = state?.swarmEnabled === true;
  const defaultCap = state?.swarmDefaultSpendCapUsd ?? null;
  return (
    <div className="px-4 py-3">
      <Row
        title="Swarm"
        hint="Coordinate named workers and a verifier via /swarm, Plan Review dispatch, or New session with isolated worktrees, per-project overrides, and the Swarm stage's Board, Lanes, and Constellation views."
      >
        <Switch
          on={swarmOn}
          onChange={(next) => void setSwarmEnabled(next)}
          label="Swarm"
        />
      </Row>
      {swarmOn && (
        <>
          <div className="ml-4 border-l border-line-soft pl-3">
            <Row
              title="Default swarm spend cap (USD)"
              hint="Applied to new swarms unless overridden at launch. Leave blank or 0 for uncapped."
            >
              <CommitField
                kind="number"
                step="0.01"
                current={defaultCap !== null ? String(defaultCap) : ""}
                placeholder="Uncapped"
                label="Default swarm spend cap (USD)"
                disabled={false}
                className="w-24"
                onCommit={(raw) => {
                  const value = parseSwarmSpendCapUsd(raw);
                  if (value !== undefined) void setSwarmDefaultSpendCapUsd(value);
                }}
              />
            </Row>
          </div>
          <div className="mt-2 border-t border-line-soft pt-3">
            <SwarmModelsEditor project={null} instanceId={null} />
          </div>
        </>
      )}
    </div>
  );
}

export function SwarmFooter() {
  return (
    <p>
      Disabling Swarm pauses active swarms and cancels wake timers without deleting transcripts, boards, or worktrees.
    </p>
  );
}
