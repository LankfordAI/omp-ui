import { useEffect, useMemo, useState } from "react";
import type { ModelCatalogSnapshot, SwarmMember, SwarmStatus } from "@omp-ui/core/types";
import type { ModelInfo } from "../../lib/rpc-types";
import { displayMessage } from "../../backend";
import { findOwner, useStore } from "../../store";
import { ModelPalette } from "../ModelSelector";
import { Button, Chip, Dot, type Tone } from "../ui";

type ChatCatalogState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "loaded"; snapshot: ModelCatalogSnapshot };
export const MEMBER_TONE: Record<SwarmMember["state"], Tone> = {
  booting: "signal",
  active: "signal",
  waiting: "neutral",
  paused: "rose",
  retired: "neutral",
};

function MemberRow({
  tabId,
  instanceId,
  member,
  swarmStatus,
  isCurrentTab,
  isPendingApproval,
  catalog,
  availableModels,
  onEnsureCatalog,
  onOpenMember,
  onMessageMember,
  onSwapModel,
  onRetire,
}: {
  tabId: string;
  instanceId: string | null;
  member: SwarmMember;
  swarmStatus: SwarmStatus | null;
  isCurrentTab: boolean;
  isPendingApproval: boolean;
  catalog: ChatCatalogState;
  availableModels: readonly ModelInfo[];
  onEnsureCatalog: () => void;
  onOpenMember: (memberTabId: string) => void;
  onMessageMember: (memberId: string) => void;
  onSwapModel: (memberId: string, model: string, thinkingLevel: string | null) => Promise<boolean>;
  onRetire: (memberId: string) => Promise<void>;
}) {
  const [editingModel, setEditingModel] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [modelInput, setModelInput] = useState(member.model ?? "");
  const [thinkingInput, setThinkingInput] = useState(member.thinkingLevel ?? "");
  const [confirmRetire, setConfirmRetire] = useState(false);
  const [busy, setBusy] = useState(false);

  const isBusyState = member.state === "active" || member.state === "booting";
  const tone: Tone = isPendingApproval ? "copper" : MEMBER_TONE[member.state];
  const pulse =
    isPendingApproval || member.state === "active" || member.state === "booting";

  useEffect(() => {
    if (!confirmRetire) return;
    const timer = setTimeout(() => setConfirmRetire(false), 5_000);
    return () => clearTimeout(timer);
  }, [confirmRetire]);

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

  const commitModel = async () => {
    const trimmed = modelInput.trim();
    if (!trimmed) return;
    setBusy(true);
    try {
      const ok = await onSwapModel(member.memberId, trimmed, thinkingInput.trim() || null);
      if (ok) {
        setEditingModel(false);
        setPaletteOpen(false);
      }
    } finally {
      setBusy(false);
    }
  };
  return (
    <li
      data-swarm-member-handle={member.handle}
      className={`rounded-md border border-line px-2 py-1.5 transition-colors ${
        isCurrentTab ? "bg-selected" : "bg-raised"
      } ${member.state === "retired" ? "opacity-65" : ""}`}
    >
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => onOpenMember(member.tabId)}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left hover:text-ink"
          title={`Open @${member.handle}'s tab`}
        >
          <Dot tone={tone} pulse={pulse} />
          <span className="truncate font-mono text-xs font-medium text-ink">
            {`@${member.handle}`}
          </span>
          <Chip tone={member.role === "verifier" ? "iris" : "neutral"} className="shrink-0 text-[10px]">
            {member.role}
          </Chip>
          {member.group && (
            <Chip mono className="shrink-0 text-[10px]">
              {`group:${member.group}`}
            </Chip>
          )}
        </button>
        {member.lastPostSeq > 0 && (
          <span className="shrink-0 font-mono text-[10px] text-ink-faint">{`#${member.lastPostSeq}`}</span>
        )}
      </div>

      <div className="mt-1 flex flex-wrap items-center gap-1.5 pl-3 text-[11px] text-ink-faint">
        <span>{isPendingApproval ? "awaiting approval" : member.state}</span>
        <span>·</span>
        <Chip mono className="text-[10px]">
          {member.workspace === "worktree" && member.worktreeBranch
            ? member.worktreeBranch
            : member.workspace}
        </Chip>
        {member.pauseReason && (
          <span className="text-rose">{member.pauseReason}</span>
        )}
      </div>

      {member.state !== "retired" && (
        <div className="mt-1.5 flex flex-wrap items-center justify-between gap-1 pl-3">
          <div className="flex min-w-0 items-center gap-1 text-[11px] text-ink-dim">
            <span className="truncate font-mono">
              {member.model ?? "default model"}
              {member.thinkingLevel ? `:${member.thinkingLevel}` : ""}
            </span>
            <button
              type="button"
              disabled={busy || isBusyState}
              onClick={() => {
                setModelInput(member.model ?? "");
                setThinkingInput(member.thinkingLevel ?? "");
                onEnsureCatalog();
                setEditingModel((v) => !v);
              }}
              title={isBusyState ? "Wait until idle to swap model" : "Swap model"}
              className="shrink-0 rounded px-1 py-px text-[10px] text-signal hover:bg-hover disabled:cursor-not-allowed disabled:opacity-45"
            >
              Swap
            </button>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {swarmStatus !== "closed" && (
              <button
                type="button"
                onClick={() => onMessageMember(member.memberId)}
                className="shrink-0 rounded px-1 py-px text-[10px] text-ink-faint hover:bg-hover hover:text-ink"
                title={`Message @${member.handle} on the board`}
              >
                Message
              </button>
            )}
            {member.role !== "coordinator" &&
              (confirmRetire ? (
                <>
                  <button
                    type="button"
                    disabled={busy || isBusyState}
                    onClick={() => {
                      setBusy(true);
                      setConfirmRetire(false);
                      void onRetire(member.memberId).finally(() => setBusy(false));
                    }}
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
              ) : (
                <button
                  type="button"
                  disabled={busy || isBusyState}
                  onClick={() => setConfirmRetire(true)}
                  className="shrink-0 rounded px-1 py-px text-[10px] text-ink-faint hover:bg-hover hover:text-rose disabled:cursor-not-allowed disabled:opacity-45"
                  title={
                    isBusyState
                      ? "Wait until idle to retire member"
                      : "Retire member (preserves unlanded worktree for Finish)"
                  }
                >
                  Retire
                </button>
              ))}
          </div>
        </div>
      )}

      {editingModel && member.state !== "retired" && (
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
            <input
              type="text"
              aria-label={`Thinking level for @${member.handle}`}
              placeholder="Level"
              value={thinkingInput}
              onChange={(e) => setThinkingInput(e.target.value)}
              className="w-16 rounded border border-line bg-raised px-1.5 py-0.5 font-mono text-xs text-ink"
            />
          </div>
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
                setEditingModel(false);
                setPaletteOpen(false);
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
              models={paletteModels}
              current={currentModelInfo}
              onClose={() => setPaletteOpen(false)}
              onPick={(picked) => {
                setModelInput(`${picked.provider}/${picked.id}`);
                setPaletteOpen(false);
              }}
            />
          )}
        </div>
      )}
      <span className="sr-only">{tabId}</span>
    </li>
  );
}

export function SwarmMembersTab({
  tabId,
  members,
  swarmStatus,
  pendingApprovalTabIds,
  onMessageMember,
  onJump,
}: {
  tabId: string;
  members: readonly SwarmMember[];
  swarmStatus: SwarmStatus | null;
  pendingApprovalTabIds: readonly string[];
  onMessageMember: (memberId: string) => void;
  onJump?: () => void;
}) {
  const [showRetired, setShowRetired] = useState(false);
  const [catalog, setCatalog] = useState<ChatCatalogState>({ status: "idle" });
  const openSession = useStore((s) => s.openSession);
  const setSwarmMemberModel = useStore((s) => s.setSwarmMemberModel);
  const removeSwarmMember = useStore((s) => s.removeSwarmMember);
  const readChatModels = useStore((s) => s.readChatModels);
  const instanceId = useStore((s) => findOwner(s.state, tabId)?.instanceId ?? null);
  const availableModels = useStore((s) => s.rpc[tabId]?.availableModels ?? EMPTY_MODELS);

  const ensureCatalog = () => {
    if (catalog.status !== "idle") return;
    setCatalog({ status: "loading" });
    readChatModels(instanceId).then(
      (snapshot) => setCatalog({ status: "loaded", snapshot }),
      (err: unknown) =>
        setCatalog({
          status: "loaded",
          snapshot: { models: [], discovered: false, error: displayMessage(err) },
        }),
    );
  };

  const approvalSet = new Set(pendingApprovalTabIds);
  const coordinator = members.filter((m) => m.role === "coordinator");
  const active = members.filter(
    (m) => m.role !== "coordinator" && (m.state === "active" || m.state === "booting"),
  );
  const standingBy = members.filter(
    (m) => m.role !== "coordinator" && (m.state === "waiting" || m.state === "paused"),
  );
  const retired = members.filter((m) => m.role !== "coordinator" && m.state === "retired");

  const handleOpen = (memberTabId: string) => {
    void openSession(memberTabId);
    onJump?.();
  };

  const handleSwap = async (
    memberId: string,
    model: string,
    thinkingLevel: string | null,
  ): Promise<boolean> => {
    const updated = await setSwarmMemberModel(tabId, memberId, model, thinkingLevel);
    return updated !== null;
  };

  const handleRetire = async (memberId: string) => {
    await removeSwarmMember(tabId, memberId, true);
  };

  const renderGroup = (heading: string, list: readonly SwarmMember[]) => {
    if (list.length === 0) return null;
    return (
      <section className="flex flex-col gap-1">
        <h4 className="px-0.5 text-[10px] font-semibold uppercase tracking-wider text-ink-faint">
          {heading}
        </h4>
        <ul className="flex flex-col gap-1">
          {list.map((m) => (
            <MemberRow
              key={m.memberId}
              tabId={tabId}
              instanceId={instanceId}
              member={m}
              swarmStatus={swarmStatus}
              isCurrentTab={m.tabId === tabId}
              isPendingApproval={approvalSet.has(m.tabId)}
              catalog={catalog}
              availableModels={availableModels}
              onEnsureCatalog={ensureCatalog}
              onOpenMember={handleOpen}
              onMessageMember={onMessageMember}
              onSwapModel={handleSwap}
              onRetire={handleRetire}
            />
          ))}
        </ul>
      </section>
    );
  };

  return (
    <div className="flex flex-col gap-3 px-2.5 py-2">
      {renderGroup("Coordinator", coordinator)}
      {renderGroup(`Active (${active.length})`, active)}
      {renderGroup(`Standing by (${standingBy.length})`, standingBy)}
      {retired.length > 0 && (
        <section className="flex flex-col gap-1">
          <button
            type="button"
            aria-expanded={showRetired}
            onClick={() => setShowRetired((v) => !v)}
            className="flex items-center gap-1 px-0.5 text-left text-[10px] font-semibold uppercase tracking-wider text-ink-faint hover:text-ink"
          >
            <span>{showRetired ? "▾" : "▸"}</span>
            <span>{`Retired (${retired.length})`}</span>
          </button>
          {showRetired && (
            <ul className="flex flex-col gap-1">
              {retired.map((m) => (
                <MemberRow
                  key={m.memberId}
                  tabId={tabId}
                  instanceId={instanceId}
                  member={m}
                  swarmStatus={swarmStatus}
                  isCurrentTab={m.tabId === tabId}
                  isPendingApproval={false}
                  catalog={catalog}
                  availableModels={availableModels}
                  onEnsureCatalog={ensureCatalog}
                  onOpenMember={handleOpen}
                  onMessageMember={onMessageMember}
                  onSwapModel={handleSwap}
                  onRetire={handleRetire}
                />
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}

const EMPTY_MODELS: readonly ModelInfo[] = [];
