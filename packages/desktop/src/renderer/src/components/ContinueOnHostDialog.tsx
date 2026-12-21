import { useEffect, useState } from "react";
import type { BackendState } from "@omp-ui/core/types";
import type { SessionHandoffInfoOutcome } from "@omp-ui/core/session-handoff";
import { backend, displayMessage } from "../backend";
import { repositoryMembers } from "../lib/repository-members";
import { findOwner, useStore } from "../store";
import { Button, ConfirmDialog } from "./ui";

interface TargetOption {
  key: string;
  instanceId: string | null;
  hostLabel: string;
  subline: string;
  cloneOnTarget: boolean;
  targetProjectCwd: string | null;
}

type PreviewLoad =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "loaded"; info: SessionHandoffInfoOutcome }
  | { status: "error"; message: string };

function hostLabelFor(state: BackendState | null, instanceId: string | null): string {
  if (instanceId === null) return "This computer";
  return state?.remoteInstances.find((instance) => instance.id === instanceId)?.nickname ?? instanceId;
}

/**
 * Continue a session on another joined fleet host (issue #1858): preview the
 * source session's carry data, pick an existing checkout or a clone-on-target
 * host, then hand the move to the store slice and retire once progress clears.
 */
export function ContinueOnHostDialog({ tabId }: { tabId: string }) {
  const state = useStore((store) => store.state);
  const closeHandoffDialog = useStore((store) => store.closeHandoffDialog);
  const continueOnHost = useStore((store) => store.continueOnHost);
  const progress = useStore((store) => store.handoffProgress[tabId]);
  const owner = findOwner(state, tabId);
  const sourceInstanceId = owner?.instanceId ?? null;
  const record = owner?.record;
  const stateReady = state !== null;

  const [load, setLoad] = useState<PreviewLoad>({ status: "idle" });
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [started, setStarted] = useState(false);

  useEffect(() => {
    if (!stateReady) return;
    let cancelled = false;
    setLoad({ status: "loading" });
    void backend
      .handoffPreview({ sourceTabId: tabId, sourceInstanceId })
      .then((info) => {
        if (!cancelled) setLoad({ status: "loaded", info });
      })
      .catch((error: unknown) => {
        if (!cancelled) setLoad({ status: "error", message: displayMessage(error) });
      });
    return () => {
      cancelled = true;
    };
  }, [tabId, sourceInstanceId, stateReady]);

  const busy = progress !== undefined;
  useEffect(() => {
    if (started && progress === undefined) closeHandoffDialog();
  }, [started, progress, closeHandoffDialog]);

  const close = (): void => {
    if (busy) return;
    closeHandoffDialog();
  };

  const info = load.status === "loaded" && load.info.status === "ok" ? load.info : null;
  const options: TargetOption[] = [];
  if (info !== null && state !== null) {
    const members = repositoryMembers(state, sourceInstanceId, record?.projectCwd ?? "");
    const seen = new Set<string | null>();
    for (const member of members) {
      if (member.instanceId === sourceInstanceId) continue;
      if (member.instanceId !== null && state.remoteInstances.find((i) => i.id === member.instanceId)?.status !== "joined") {
        continue;
      }
      seen.add(member.instanceId);
      options.push({
        key: `checkout:${member.instanceId ?? "local"}:${member.projectCwd}`,
        instanceId: member.instanceId,
        hostLabel: hostLabelFor(state, member.instanceId),
        subline: member.projectCwd,
        cloneOnTarget: false,
        targetProjectCwd: member.projectCwd,
      });
    }
    if (info.cloneUrl !== null) {
      const hosts: Array<{ id: string | null; label: string }> = [];
      if (sourceInstanceId !== null) hosts.push({ id: null, label: "This computer" });
      for (const instance of state.remoteInstances) {
        if (instance.status === "joined" && instance.id !== sourceInstanceId) {
          hosts.push({ id: instance.id, label: instance.nickname });
        }
      }
      for (const host of hosts) {
        if (seen.has(host.id)) continue;
        seen.add(host.id);
        options.push({
          key: `clone:${host.id ?? "local"}`,
          instanceId: host.id,
          hostLabel: host.label,
          subline: `Clone ${info.cloneUrl}`,
          cloneOnTarget: true,
          targetProjectCwd: null,
        });
      }
    }
  }
  const selectedOption =
    selectedKey !== null
      ? options.find((option) => option.key === selectedKey) ?? null
      : (options.find((option) => !option.cloneOnTarget) ?? options.find((option) => option.cloneOnTarget) ?? null);

  const submit = (): void => {
    if (busy || selectedOption === null || info === null) return;
    setStarted(true);
    void continueOnHost({
      sourceTabId: tabId,
      sourceInstanceId,
      targetInstanceId: selectedOption.instanceId,
      targetProjectCwd: selectedOption.targetProjectCwd,
      cloneOnTarget: selectedOption.cloneOnTarget,
    });
  };

  return (
    <ConfirmDialog
      kicker="Move session"
      title={`Continue “${record?.cachedTitle ?? record?.title ?? tabId}” on another host`}
      tone="copper"
      onClose={close}
      androidBack={busy ? "block" : undefined}
      width="w-[32rem]"
      actions={
        <>
          <Button variant="ghost" disabled={busy} onClick={close}>
            Cancel
          </Button>
          <Button
            variant="solid"
            tone="copper"
            initialFocus
            disabled={busy || selectedOption === null || info === null}
            onClick={() => void submit()}
          >
            {busy ? `Moving ${progress?.percent ?? 0}%` : "Continue on host"}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {load.status === "idle" || load.status === "loading" ? (
          <p className="text-xs text-ink-faint">Checking the session and other hosts…</p>
        ) : null}
        {load.status === "error" ? <p className="text-xs text-rose">{load.message}</p> : null}
        {load.status === "loaded" && load.info.status === "refused" ? (
          <p className="text-xs text-rose">{load.info.reason}</p>
        ) : null}
        {info !== null ? (
          <>
            <div>
              <p className="text-xs text-ink-dim">Target host</p>
              {options.length === 0 ? (
                <p className="mt-1.5 text-xs text-ink-faint">
                  No other host has this repository's checkout, and no web remote is available to clone it.
                </p>
              ) : (
                <ul className="mt-1.5 space-y-1.5" role="radiogroup" aria-label="Target host">
                  {options.map((option) => (
                    <li key={option.key}>
                      <label className="flex cursor-pointer items-center gap-2.5 rounded-md border border-line bg-raised px-3 py-2 text-xs text-ink-mid transition-colors hover:border-line-strong hover:text-ink">
                        <input
                          type="radio"
                          name="continue-on-host-target"
                          checked={selectedOption?.key === option.key}
                          disabled={busy}
                          onChange={() => setSelectedKey(option.key)}
                          data-target-instance={option.instanceId ?? "local"}
                          data-clone={option.cloneOnTarget ? "true" : undefined}
                          className="size-3.5 accent-current"
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-ink">{option.hostLabel}</span>
                          {option.cloneOnTarget ? (
                            <span className="block text-xs text-ink-dim">Clone and move</span>
                          ) : null}
                          <span className="block truncate font-mono text-xs text-ink-faint">
                            {option.subline}
                          </span>
                        </span>
                      </label>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            {info.worktree !== null ? (
              <>
                <p className="font-mono text-xs text-ink-mid">
                  Branch {info.worktree.branch}
                  {info.worktree.base !== null ? ` · Base ${info.worktree.base}` : ""}
                </p>
                <p className="text-xs leading-relaxed text-ink-faint">
                  Carries branch commits, uncommitted edits, and untracked files (up to 64 MiB). Ignored files stay on the source host.
                  Submodules are not carried. The source copy becomes read-only.
                </p>
              </>
            ) : (
              <p className="text-xs leading-relaxed text-ink-faint">
                Only the transcript moves; commits and uncommitted edits stay on the source host.
              </p>
            )}
            <p className="text-xs leading-relaxed text-ink-faint">
              {info.live
                ? "Stopped before moving and resumes on the target host."
                : "Arrives stopped; open it on the target host when ready."}
            </p>
          </>
        ) : null}
      </div>
    </ConfirmDialog>
  );
}


