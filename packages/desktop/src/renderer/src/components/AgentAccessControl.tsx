import { useState } from "react";
import type { CanvasAccessLevel, CanvasAccessState, CanvasScope } from "@omp-ui/core/canvas-tools";
import { displayMessage } from "../backend";
import { useStore } from "../store";
import { Button } from "./ui";

const LEVELS: readonly { level: CanvasAccessLevel; label: string }[] = [
  { level: "off", label: "Off" },
  { level: "view", label: "View" },
  { level: "edit", label: "Edit" },
];

const COPY: Record<CanvasScope, { group: string; note: string | null }> = {
  solo: { group: "All You + agent canvases in this session", note: null },
  shared: {
    group: "Agent access to all shared canvases in this session",
    note: "Edit lets the agent draw without asking each time. Anyone who can prompt the agent can direct it.",
  },
};

/** "Agent: View" or "Agent: Edit", or null while the agent has no access. */
export function agentAccessLabel(access: CanvasAccessState | undefined): string | null {
  if (access === undefined || access.effectiveLevel === "off") return null;
  return access.effectiveLevel === "edit" ? "Agent: Edit" : "Agent: View";
}

/** The host's Off / View / Edit choice for one canvas scope. */
export function AgentAccessControl({ tabId, scope }: { tabId: string; scope: CanvasScope }) {
  const access = useStore((s) => (scope === "solo" ? s.soloSketchAccessByTab : s.sharedSketchAgentAccessByTab)[tabId]);
  const setAccess = useStore((s) => (scope === "solo" ? s.setSoloSketchAccess : s.setSharedSketchAgentAccess));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { group, note } = COPY[scope];
  const current = access?.level ?? "off";
  const blocked = access?.blockedReason ?? null;

  const choose = async (level: CanvasAccessLevel): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      setError((await setAccess(tabId, level)).error ?? null);
    } catch (cause) {
      setError(displayMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex items-center gap-1.5">
        <span className="text-[11px] text-ink-mid">Agent access</span>
        <div className="flex items-center gap-0.5" role="group" aria-label={group}>
          {LEVELS.map(({ level, label }) => (
            <Button
              key={level}
              size="xs"
              variant="ghost"
              selected={current === level}
              disabled={busy || (level !== "off" && blocked !== null)}
              onClick={() => void choose(level)}
            >
              {label}
            </Button>
          ))}
        </div>
      </div>
      {note !== null && <p className="text-[10px] text-ink-soft">{note}</p>}
      {error !== null && error !== blocked ? (
        <p role="alert" className="text-[10px] text-rose">
          {error}
        </p>
      ) : (
        blocked !== null && <p className="text-[10px] text-amber-500">{blocked}</p>
      )}
    </div>
  );
}
