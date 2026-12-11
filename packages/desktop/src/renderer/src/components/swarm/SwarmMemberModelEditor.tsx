import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ModelCatalogSnapshot, SwarmMember, SwarmStatus } from "@omp-ui/core/types";
import type { ModelInfo } from "../../lib/rpc-types";
import { displayMessage } from "../../backend";
import { findOwner, findRecord, useStore } from "../../store";
import { ModelPalette } from "../ModelSelector";
import { Button } from "../ui";

export type ChatCatalogState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "loaded"; snapshot: ModelCatalogSnapshot }
  | { status: "error"; error: string };

const EMPTY_MODELS: readonly ModelInfo[] = [];

export function formatResetCountdown(
  resetsAtMs: number | null | undefined,
  nowMs = Date.now(),
): string | null {
  if (resetsAtMs == null) return null;
  const remainingSec = Math.max(0, Math.ceil((resetsAtMs - nowMs) / 1000));
  if (remainingSec === 0) return "reset ready";
  const hours = Math.floor(remainingSec / 3600);
  const mins = Math.floor((remainingSec % 3600) / 60);
  const secs = remainingSec % 60;
  if (hours > 0) return `resets in ${hours}h ${mins}m`;
  if (mins > 0) return `resets in ${mins}m ${secs}s`;
  return `resets in ${secs}s`;
}

export function useSwarmModelCatalog(tabId: string) {
  const readChatModels = useStore((s) => s.readChatModels);
  const instanceId = useStore((s) => findOwner(s.state, tabId)?.instanceId ?? null);
  const availableModels = useStore((s) => s.rpc[tabId]?.availableModels ?? EMPTY_MODELS);
  const [catalog, setCatalog] = useState<ChatCatalogState>({ status: "idle" });
  const statusRef = useRef<ChatCatalogState["status"]>("idle");
  const genRef = useRef(0);

  useEffect(() => {
    genRef.current += 1;
    statusRef.current = "idle";
    setCatalog({ status: "idle" });
    return () => {
      genRef.current += 1;
    };
  }, [instanceId]);

  const ensureCatalog = useCallback(() => {
    if (statusRef.current !== "idle" && statusRef.current !== "error") return;
    const gen = ++genRef.current;
    statusRef.current = "loading";
    setCatalog({ status: "loading" });
    void readChatModels(instanceId).then(
      (snapshot) => {
        if (genRef.current !== gen) return;
        statusRef.current = "loaded";
        setCatalog({ status: "loaded", snapshot });
      },
      (err: unknown) => {
        if (genRef.current !== gen) return;
        statusRef.current = "error";
        setCatalog({ status: "error", error: displayMessage(err) });
      },
    );
  }, [instanceId, readChatModels]);

  return { instanceId, catalog, availableModels, ensureCatalog };
}

export function SwarmMemberModelEditor({
  member,
  instanceId,
  favoritesInstanceId,
  catalog,
  availableModels,
  onEnsureCatalog,
  onSwapModel,
  onClose,
}: {
  member: SwarmMember;
  instanceId: string | null;
  favoritesInstanceId?: string | null;
  catalog: ChatCatalogState;
  availableModels: readonly ModelInfo[];
  onEnsureCatalog: () => void;
  onSwapModel: (memberId: string, model: string, thinkingLevel: string | null) => Promise<boolean>;
  onClose: () => void;
}) {
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [modelInput, setModelInput] = useState(member.model ?? "");
  const [thinkingInput, setThinkingInput] = useState(member.thinkingLevel ?? "");
  const [busy, setBusy] = useState(false);

  const paletteModels = useMemo<readonly ModelInfo[]>(() => {
    if (catalog.status === "loaded" && catalog.snapshot.models.length > 0) {
      return catalog.snapshot.models;
    }
    return availableModels;
  }, [catalog, availableModels]);

  const currentModelInfo = useMemo<ModelInfo | null>(() => {
    const key = modelInput.trim();
    if (!key) return null;
    return paletteModels.find((m) => `${m.provider}/${m.id}` === key) ?? null;
  }, [modelInput, paletteModels]);

  const thinkingEfforts = useMemo<readonly string[]>(() => {
    const efforts = currentModelInfo?.thinking?.efforts ?? [];
    if (thinkingInput && !efforts.includes(thinkingInput)) {
      return [...efforts, thinkingInput];
    }
    return efforts;
  }, [currentModelInfo, thinkingInput]);

  const commitModel = async () => {
    const trimmed = modelInput.trim();
    if (!trimmed) return;
    setBusy(true);
    try {
      const ok = await onSwapModel(member.memberId, trimmed, thinkingInput.trim() || null);
      if (ok) {
        setPaletteOpen(false);
        onClose();
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-1.5 flex flex-col gap-1.5 rounded border border-line bg-sunken p-1.5">
      <div className="flex items-center gap-1">
        <button
          type="button"
          aria-label={`Choose model for @${member.handle}`}
          disabled={busy || (catalog.status === "loading" && paletteModels.length === 0)}
          onClick={() => {
            onEnsureCatalog();
            setPaletteOpen(true);
          }}
          className="min-w-0 flex-1 truncate rounded border border-line bg-raised px-1.5 py-0.5 text-left font-mono text-xs text-ink hover:border-line-strong disabled:opacity-60"
        >
          {modelInput.trim() ||
            (catalog.status === "loading" && paletteModels.length === 0
              ? "Loading models…"
              : "Select model…")}
        </button>
        <select
          aria-label={`Thinking level for @${member.handle}`}
          value={thinkingInput}
          disabled={busy}
          onChange={(e) => setThinkingInput(e.target.value)}
          className="w-24 rounded border border-line bg-raised px-1.5 py-0.5 font-mono text-xs text-ink"
        >
          <option value="">Default</option>
          {thinkingEfforts.map((effort) => (
            <option key={effort} value={effort}>
              {effort}
            </option>
          ))}
        </select>
      </div>
      {catalog.status === "error" && (
        <div className="flex flex-col gap-1">
          <div className="flex items-center justify-between gap-2 text-[11px] text-rose">
            <span className="truncate">{`Could not load models: ${catalog.error}`}</span>
            <Button size="xs" onClick={onEnsureCatalog}>
              Retry
            </Button>
          </div>
          <input
            type="text"
            aria-label={`Model selector for @${member.handle}`}
            placeholder="Provider/model-id"
            value={modelInput}
            onChange={(e) => setModelInput(e.target.value)}
            className="rounded border border-line bg-raised px-1.5 py-0.5 font-mono text-xs text-ink"
          />
        </div>
      )}
      {catalog.status === "loaded" && !catalog.snapshot.discovered && paletteModels.length === 0 && (
        <div className="flex flex-col gap-1">
          <p className="text-[11px] text-ink-faint">
            {`Model list unavailable${catalog.snapshot.error ? `: ${catalog.snapshot.error}` : ""} — enter selector directly`}
          </p>
          <input
            type="text"
            aria-label={`Model selector for @${member.handle}`}
            placeholder="Provider/model-id"
            value={modelInput}
            onChange={(e) => setModelInput(e.target.value)}
            className="rounded border border-line bg-raised px-1.5 py-0.5 font-mono text-xs text-ink"
          />
        </div>
      )}
      <div className="flex justify-end gap-1">
        <Button
          size="xs"
          onClick={() => {
            setPaletteOpen(false);
            onClose();
          }}
        >
          Cancel
        </Button>
        <Button size="xs" disabled={busy || !modelInput.trim()} onClick={() => void commitModel()}>
          Apply
        </Button>
      </div>
      {paletteOpen && paletteModels.length > 0 && (
        <ModelPalette
          variant="main"
          instanceId={instanceId}
          favoritesInstanceId={favoritesInstanceId}
          models={paletteModels}
          current={currentModelInfo}
          onClose={() => setPaletteOpen(false)}
          onPick={(picked) => {
            setModelInput(`${picked.provider}/${picked.id}`);
            const nextEfforts = picked.thinking?.efforts ?? [];
            if (thinkingInput && !nextEfforts.includes(thinkingInput)) {
              setThinkingInput("");
            }
            setPaletteOpen(false);
          }}
        />
      )}
    </div>
  );
}

export function SwarmMemberActions({
  tabId,
  member,
  swarmStatus,
  onEditModel,
  onMessage,
}: {
  tabId: string;
  member: SwarmMember;
  swarmStatus: SwarmStatus | null;
  onEditModel: () => void;
  onMessage?: () => void;
}) {
  const [confirmRetire, setConfirmRetire] = useState(false);
  const [busy, setBusy] = useState(false);
  const liveWorktree = useStore((s) => findRecord(s.state, member.tabId)?.worktree ?? null);
  const abortSwarmMember = useStore((s) => s.abortSwarmMember);
  const unpauseSwarmMember = useStore((s) => s.unpauseSwarmMember);
  const removeSwarmMember = useStore((s) => s.removeSwarmMember);
  const openFinishWorktree = useStore((s) => s.openFinishWorktree);

  const isBusyState = member.state === "active" || member.state === "booting";
  const isWorktreeMember = member.workspace === "worktree";
  const resetCountdown = member.state === "paused" ? formatResetCountdown(member.resetsAtMs) : null;

  useEffect(() => {
    if (!confirmRetire) return;
    const timer = setTimeout(() => setConfirmRetire(false), 5_000);
    return () => clearTimeout(timer);
  }, [confirmRetire]);

  const handleRetire = (forceKeepWorktree: boolean) => {
    setBusy(true);
    setConfirmRetire(false);
    void removeSwarmMember(tabId, member.memberId, forceKeepWorktree).finally(() => setBusy(false));
  };

  return (
    <div className="flex flex-wrap items-center gap-1">
      {member.state !== "retired" && swarmStatus !== "closed" && (
        <button
          type="button"
          disabled={busy || isBusyState}
          onClick={onEditModel}
          title={isBusyState ? "Wait until idle to swap model" : "Swap model"}
          className="shrink-0 rounded px-1 py-px text-[10px] text-signal hover:bg-hover disabled:cursor-not-allowed disabled:opacity-45"
        >
          Swap
        </button>
      )}
      {swarmStatus !== "closed" && isBusyState && (
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void abortSwarmMember(tabId, member.memberId).finally(() => setBusy(false));
          }}
          title={`Abort @${member.handle}'s running turn`}
          className="shrink-0 rounded px-1 py-px text-[10px] text-rose hover:bg-hover disabled:opacity-45"
        >
          Abort
        </button>
      )}
      {swarmStatus !== "closed" && member.state === "paused" && (
        <>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void unpauseSwarmMember(tabId, member.memberId).finally(() => setBusy(false));
            }}
            title={`Unpause @${member.handle}`}
            className="shrink-0 rounded px-1 py-px text-[10px] text-signal hover:bg-hover disabled:opacity-45"
          >
            Unpause
          </button>
          {resetCountdown && (
            <span className="font-mono text-[10px] text-ink-faint">{resetCountdown}</span>
          )}
        </>
      )}
      {member.state !== "retired" && swarmStatus !== "closed" && onMessage && (
        <button
          type="button"
          onClick={onMessage}
          className="shrink-0 rounded px-1 py-px text-[10px] text-ink-faint hover:bg-hover hover:text-ink"
          title={`Message @${member.handle} on the board`}
        >
          Message
        </button>
      )}
      {isWorktreeMember && liveWorktree !== null && (
        <button
          type="button"
          onClick={() => openFinishWorktree(member.tabId)}
          className="shrink-0 rounded border border-copper/40 bg-copper-wash px-1 py-px text-[10px] font-medium text-copper hover:bg-hover"
          title={`Finish worktree ${liveWorktree.branch}`}
        >
          Finish worktree…
        </button>
      )}
      {member.state !== "retired" &&
        swarmStatus !== "closed" &&
        member.role !== "coordinator" &&
        (confirmRetire ? (
          isWorktreeMember ? (
            <>
              <button
                type="button"
                disabled={busy || isBusyState}
                onClick={() => handleRetire(false)}
                className="shrink-0 rounded border border-rose-dim/50 bg-rose-wash px-1 py-px text-[10px] font-medium text-rose hover:bg-hover disabled:opacity-45"
              >
                Retire (verify landed)
              </button>
              <button
                type="button"
                disabled={busy || isBusyState}
                onClick={() => handleRetire(true)}
                className="shrink-0 rounded border border-copper/40 bg-copper-wash px-1 py-px text-[10px] font-medium text-copper hover:bg-hover disabled:opacity-45"
              >
                Retire &amp; keep worktree
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirmRetire(false)}
                className="shrink-0 rounded px-1 py-px text-[10px] text-ink-faint hover:bg-hover hover:text-ink"
              >
                Cancel
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                disabled={busy || isBusyState}
                onClick={() => handleRetire(false)}
                className="shrink-0 rounded border border-rose-dim/50 bg-rose-wash px-1 py-px text-[10px] font-medium text-rose hover:bg-hover disabled:opacity-45"
              >
                Confirm retire
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirmRetire(false)}
                className="shrink-0 rounded px-1 py-px text-[10px] text-ink-faint hover:bg-hover hover:text-ink"
              >
                Cancel
              </button>
            </>
          )
        ) : (
          <button
            type="button"
            disabled={busy || isBusyState}
            onClick={() => setConfirmRetire(true)}
            className="shrink-0 rounded px-1 py-px text-[10px] text-ink-faint hover:bg-hover hover:text-rose disabled:cursor-not-allowed disabled:opacity-45"
            title={
              isBusyState
                ? "Wait until idle to retire member"
                : "Retire member"
            }
          >
            Retire
          </button>
        ))}
    </div>
  );
}
