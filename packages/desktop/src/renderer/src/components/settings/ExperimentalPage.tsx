import { useState } from "react";
import type { NativeShareInventory } from "@omp-ui/core/native-share";
import type { PlanReviewLoopMode } from "@omp-ui/core/types";
import {
  PLAN_REVIEW_DEFAULT_MAX_EXCHANGES,
  PLAN_REVIEW_MAX_EXCHANGES,
  PLAN_REVIEW_MIN_EXCHANGES,
} from "@omp-ui/core/plan-review";
import { useStore } from "../../store";
import { IS_ELECTRON } from "../../lib/platform";
import { agentCommand } from "../agents/actions";
import { Button, ChoiceCapsule, Modal, Switch } from "../ui";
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
  const sharedSketchViews = useStore((s) => s.sharedSketchViews);
  const finishActiveCanvas = useStore((s) => s.finishActiveCanvas);
  const clearAllSharedCanvasState = useStore((s) => s.clearAllSharedCanvasState);
  const nativeSharingOn = state?.nativeSharingEnabled === true;
  const [mpBusy, setMpBusy] = useState(false);
  const [mpError, setMpError] = useState<string | null>(null);
  const [mpModal, setMpModal] = useState<null | "pause" | "enable" | "purge">(null);
  const [mpInventory, setMpInventory] = useState<NativeShareInventory | null>(null);
  const hasQueuedCanvasEdits = Object.values(sharedSketchViews ?? {}).some((v) => (v?.pending.length ?? 0) > 0);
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
        title="Native Multiplayer"
        hint="Experimental: share native sessions, projects, and canvases with teammates in a browser. Turning this off pauses access and disconnects guests without deleting saved shared work."
      >
        <div className="flex items-center gap-2">
          {IS_ELECTRON && !nativeSharingOn && (
            <Button
              size="sm"
              disabled={mpBusy}
              onClick={() => {
                setMpError(null);
                setMpBusy(true);
                void Promise.resolve(window.ompBackend?.nativeShareInventory?.())
                  .then((inv) => {
                    setMpInventory(inv ?? null);
                    setMpModal("purge");
                  })
                  .catch((err) => {
                    setMpError(err instanceof Error ? err.message : String(err));
                  })
                  .finally(() => setMpBusy(false));
              }}
            >
              Delete shared work…
            </Button>
          )}
          <Switch
            label="Native Multiplayer"
            on={nativeSharingOn}
            disabled={!IS_ELECTRON || mpBusy}
            onChange={(next) => {
              setMpError(null);
              if (!next) {
                const { canvasByTab } = useStore.getState();
                for (const [tabId, cv] of Object.entries(canvasByTab)) {
                  if (cv?.selected?.kind === "shared") finishActiveCanvas(tabId);
                }
                setMpModal("pause");
                return;
              }
              setMpBusy(true);
              void (async () => {
                try {
                  let inv: NativeShareInventory | null | undefined;
                  let inventoryFailed = false;
                  try {
                    inv = await window.ompBackend?.nativeShareInventory?.();
                  } catch {
                    inv = null;
                    inventoryFailed = true;
                  }
                  const hasPriorAccess =
                    inv != null &&
                    (inv.usableLinks > 0 || inv.temporaryGuests > 0 || inv.activeMembers > 0);
                  if (hasPriorAccess || inventoryFailed) {
                    setMpInventory(inv ?? null);
                    setMpModal("enable");
                    return;
                  }
                  await setNativeSharingEnabled(true);
                } catch (err) {
                  setMpError(err instanceof Error ? err.message : String(err));
                } finally {
                  setMpBusy(false);
                }
              })();
            }}
          />
        </div>
      </Row>
      {mpError && (
        <p className="text-xs text-danger mt-1" role="alert">
          {mpError}
        </p>
      )}
      {mpModal === "pause" && (
        <Modal onClose={() => { if (!mpBusy) setMpModal(null); }} width="w-[28rem]">
          <div className="space-y-3 p-5 text-xs text-ink-mid">
            <h3 className="text-sm font-semibold text-ink">Pause Multiplayer?</h3>
            <p>
              {"Pause Multiplayer? Guests will disconnect. Saved work stays here. Unsent edits on other devices may be lost."}
            </p>
            <p>
              Expiration clocks keep running on temporary links and guest access, and in-memory
              People discussion is cleared when pausing.
            </p>
            {hasQueuedCanvasEdits && (
              <p className="text-rose" role="alert">
                This window has queued shared canvas edits. Finish syncing or use Save image in
                Canvas before pausing.
              </p>
            )}
            {mpError && (
              <p className="text-rose" role="alert">
                {mpError}
              </p>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <Button initialFocus disabled={mpBusy} onClick={() => setMpModal(null)}>
                Cancel
              </Button>
              {hasQueuedCanvasEdits && (
                <Button
                  variant="outline"
                  tone="rose"
                  disabled={mpBusy}
                  onClick={() => {
                    setMpBusy(true);
                    setMpError(null);
                    clearAllSharedCanvasState();
                    void setNativeSharingEnabled(false)
                      .then(() => setMpModal(null))
                      .catch((err) => {
                        setMpError(err instanceof Error ? err.message : String(err));
                      })
                      .finally(() => setMpBusy(false));
                  }}
                >
                  Discard queued &amp; pause
                </Button>
              )}
              <Button
                variant="solid"
                disabled={mpBusy || hasQueuedCanvasEdits}
                onClick={() => {
                  setMpBusy(true);
                  setMpError(null);
                  void setNativeSharingEnabled(false)
                    .then(() => setMpModal(null))
                    .catch((err) => {
                      setMpError(err instanceof Error ? err.message : String(err));
                    })
                    .finally(() => setMpBusy(false));
                }}
              >
                Pause Multiplayer
              </Button>
            </div>
          </div>
        </Modal>
      )}
      {mpModal === "enable" && (
        <Modal onClose={() => { if (!mpBusy) setMpModal(null); }} width="w-[28rem]">
          <div className="space-y-3 p-5 text-xs text-ink-mid">
            <h3 className="text-sm font-semibold text-ink">Resume Native Multiplayer?</h3>
            <p>Unexpired invitations, guests and members may regain access.</p>
            {mpInventory ? (
              <ul className="list-disc pl-4 space-y-0.5">
                <li>Usable invitations: {mpInventory.usableLinks}</li>
                <li>Temporary guests: {mpInventory.temporaryGuests}</li>
                <li>Active named members: {mpInventory.activeMembers}</li>
              </ul>
            ) : (
              <p>Saved access counts could not be verified on disk.</p>
            )}
            {mpError && (
              <p className="text-rose" role="alert">
                {mpError}
              </p>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <Button initialFocus disabled={mpBusy} onClick={() => setMpModal(null)}>
                Cancel
              </Button>
              <Button
                variant="solid"
                disabled={mpBusy}
                onClick={() => {
                  setMpBusy(true);
                  setMpError(null);
                  void setNativeSharingEnabled(true)
                    .then(() => setMpModal(null))
                    .catch((err) => {
                      setMpError(err instanceof Error ? err.message : String(err));
                    })
                    .finally(() => setMpBusy(false));
                }}
              >
                Enable Multiplayer
              </Button>
            </div>
          </div>
        </Modal>
      )}
      {mpModal === "purge" && mpInventory && (
        <Modal onClose={() => { if (!mpBusy) setMpModal(null); }} width="w-[30rem]">
          <div className="space-y-3 p-5 text-xs text-ink-mid">
            <h3 className="text-sm font-semibold text-ink">Delete shared work permanently?</h3>
            <p>This permanently deletes host-saved shared work and cannot be undone:</p>
            <ul className="list-disc pl-4 space-y-0.5">
              <li>Shared canvases: {mpInventory.canvases}</li>
              <li>Shared documents: {mpInventory.documents}</li>
              <li>Artifact publications: {mpInventory.publications}</li>
              <li>Usable temporary links: {mpInventory.usableLinks}</li>
              <li>Temporary guests: {mpInventory.temporaryGuests}</li>
            </ul>
            {mpInventory.unsaved > 0 && (
              <p className="text-rose" role="alert">
                {`${mpInventory.unsaved} unsaved shared item(s) could not be written to disk. Retry saves before deleting.`}
              </p>
            )}
            <p>
              Retained: private canvases, session transcripts, library originals, named people,
              groups, their devices, and membership policies ({mpInventory.activeMembers} active
              member(s)).
            </p>
            {mpError && (
              <p className="text-rose" role="alert">
                {mpError}
              </p>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <Button initialFocus disabled={mpBusy} onClick={() => setMpModal(null)}>
                Cancel
              </Button>
              {mpInventory.unsaved > 0 && (
                <Button
                  disabled={mpBusy}
                  onClick={() => {
                    setMpBusy(true);
                    setMpError(null);
                    void Promise.resolve(window.ompBackend?.nativeShareRetrySaves?.())
                      .then((nextInv) => {
                        if (nextInv) setMpInventory(nextInv);
                      })
                      .catch((err) => {
                        setMpError(err instanceof Error ? err.message : String(err));
                      })
                      .finally(() => setMpBusy(false));
                  }}
                >
                  Retry saves
                </Button>
              )}
              <Button
                variant="solid"
                tone="rose"
                disabled={mpBusy || mpInventory.unsaved > 0}
                onClick={() => {
                  setMpBusy(true);
                  setMpError(null);
                  void Promise.resolve(window.ompBackend?.nativeSharePurge?.(mpInventory.revision))
                    .then(() => setMpModal(null))
                    .catch((err) => {
                      setMpError(err instanceof Error ? err.message : String(err));
                      void Promise.resolve(window.ompBackend?.nativeShareInventory?.())
                        .then((fresh) => { if (fresh) setMpInventory(fresh); })
                        .catch(() => {});
                    })
                    .finally(() => setMpBusy(false));
                }}
              >
                Delete permanently
              </Button>
            </div>
          </div>
        </Modal>
      )}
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
