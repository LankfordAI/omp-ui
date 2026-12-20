import { isAndroidShell } from "../../lib/android-shell";
import { resetTranscriptScale, stepTranscriptScale } from "../../lib/text-scale";
import { hasAnyRoutinesHost, useStore } from "../../store";
import { Button, Chip } from "../ui";

export function RemoteHostsView() {
  const state = useStore((s) => s.state);
  const reconnectRemoteInstance = useStore((s) => s.reconnectRemoteInstance);
  const openRoutines = useStore((s) => s.openRoutines);
  const openAgents = useStore((s) => s.openAgents);

  const remoteInstances = state?.remoteInstances ?? [];
  const showRoutines = hasAnyRoutinesHost(state);
  const showAgents = state?.persistentAgentsEnabled === true;
  const android = isAndroidShell();

  return (
    <div data-testid="remote-hosts-view" className="flex flex-1 flex-col gap-4 overflow-y-auto p-3">
      {android && (
        <section className="space-y-2">
          <h2 className="chrome-label px-1 text-ink-dim">Connection</h2>
          <a
            href="omp-ui://host-connection"
            className="flex min-h-11 items-center justify-between rounded-lg border border-line bg-raised px-3.5 py-2.5 text-sm font-medium text-ink hover:bg-hover"
          >
            <span>Switch host</span>
            <span className="text-xs text-ink-dim">Native settings</span>
          </a>
        </section>
      )}

      <section className="space-y-2">
        <h2 className="chrome-label px-1 text-ink-dim">Hosts</h2>
        <div className="space-y-2">
          <div className="flex min-h-11 items-center justify-between rounded-lg border border-line bg-raised px-3.5 py-2.5">
            <div>
              <div className="text-sm font-medium text-ink">Primary host</div>
              <div className="text-xs text-ink-dim">
                {state === null ? "Connecting…" : "Connected"}
              </div>
            </div>
            <Chip tone={state === null ? "neutral" : "signal"}>
              {state === null ? "Loading" : "Online"}
            </Chip>
          </div>

          {remoteInstances.map((inst) => (
            <div
              key={inst.id}
              className="flex min-h-11 items-center justify-between gap-2 rounded-lg border border-line bg-raised px-3.5 py-2.5"
            >
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium text-ink">{inst.nickname}</div>
                <div className="text-xs text-ink-dim">{inst.status}</div>
              </div>
              {inst.status !== "joined" ? (
                <Button
                  variant="ghost"
                  className="min-h-11 shrink-0 px-3"
                  onClick={() => void reconnectRemoteInstance(inst.id)}
                >
                  Reconnect
                </Button>
              ) : (
                <Chip tone="signal">Joined</Chip>
              )}
            </div>
          ))}
        </div>
      </section>

      {(showRoutines || showAgents) && (
        <section className="space-y-2">
          <h2 className="chrome-label px-1 text-ink-dim">Automation</h2>
          <div className="space-y-2">
            {showRoutines && (
              <button
                type="button"
                onClick={() => openRoutines()}
                className="flex min-h-11 w-full items-center justify-between rounded-lg border border-line bg-raised px-3.5 py-2.5 text-left hover:bg-hover"
              >
                <div>
                  <div className="text-sm font-medium text-ink">Routines</div>
                  <div className="text-xs text-ink-dim">Run now, stop runs, and answer approvals</div>
                </div>
                <span className="text-ink-dim">›</span>
              </button>
            )}
            {showAgents && (
              <button
                type="button"
                onClick={() => openAgents({ page: "briefing" })}
                className="flex min-h-11 w-full items-center justify-between rounded-lg border border-line bg-raised px-3.5 py-2.5 text-left hover:bg-hover"
              >
                <div>
                  <div className="text-sm font-medium text-ink">Persistent Agents</div>
                  <div className="text-xs text-ink-dim">Briefing, work queue, and agent conversations</div>
                </div>
                <span className="text-ink-dim">›</span>
              </button>
            )}
          </div>
        </section>
      )}

      <section className="space-y-2">
        <h2 className="chrome-label px-1 text-ink-dim">Transcript text size</h2>
        <div className="flex items-center gap-2 rounded-lg border border-line bg-raised p-2">
          <Button
            variant="ghost"
            className="min-h-11 flex-1"
            onClick={() => stepTranscriptScale(-1)}
          >
            Smaller
          </Button>
          <Button
            variant="ghost"
            className="min-h-11 flex-1"
            onClick={() => resetTranscriptScale()}
          >
            Reset
          </Button>
          <Button
            variant="ghost"
            className="min-h-11 flex-1"
            onClick={() => stepTranscriptScale(1)}
          >
            Larger
          </Button>
        </div>
      </section>
    </div>
  );
}
