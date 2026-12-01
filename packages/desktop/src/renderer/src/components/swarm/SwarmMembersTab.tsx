import { useState } from "react";
import type { SwarmMember } from "@omp-ui/core/types";
import { useStore } from "../../store";
import { Button, Chip, Dot, type Tone } from "../ui";

const MEMBER_TONE: Record<SwarmMember["state"], Tone> = {
  booting: "copper",
  active: "copper",
  waiting: "signal",
  paused: "rose",
  retired: "neutral",
};

const EMPTY_FAVORITES: readonly string[] = [];
function MemberRow({
  tabId,
  member,
  isCurrentTab,
  isPendingApproval,
  modelFavorites,
  onOpenMember,
  onSwapModel,
  onRetire,
}: {
  tabId: string;
  member: SwarmMember;
  isCurrentTab: boolean;
  isPendingApproval: boolean;
  modelFavorites: readonly string[];
  onOpenMember: (memberTabId: string) => void;
  onSwapModel: (memberId: string, model: string, thinkingLevel: string | null) => Promise<void>;
  onRetire: (memberId: string) => Promise<void>;
}) {
  const [editingModel, setEditingModel] = useState(false);
  const [modelInput, setModelInput] = useState(member.model ?? modelFavorites[0] ?? "");
  const [thinkingInput, setThinkingInput] = useState(member.thinkingLevel ?? "");
  const [busy, setBusy] = useState(false);

  const tone: Tone = isPendingApproval ? "iris" : MEMBER_TONE[member.state];
  const pulse =
    isPendingApproval || member.state === "active" || member.state === "booting";

  const commitModel = async () => {
    const trimmed = modelInput.trim();
    if (!trimmed) return;
    setBusy(true);
    try {
      await onSwapModel(member.memberId, trimmed, thinkingInput.trim() || null);
      setEditingModel(false);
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
              onClick={() => {
                setModelInput(member.model ?? modelFavorites[0] ?? "");
                setThinkingInput(member.thinkingLevel ?? "");
                setEditingModel((v) => !v);
              }}
              className="shrink-0 rounded px-1 py-px text-[10px] text-signal hover:bg-hover"
            >
              Swap
            </button>
          </div>
          {member.role !== "coordinator" && (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                void onRetire(member.memberId).finally(() => setBusy(false));
              }}
              className="shrink-0 rounded px-1 py-px text-[10px] text-ink-faint hover:bg-hover hover:text-rose"
              title="Retire member (preserves unlanded worktree for Finish)"
            >
              Retire
            </button>
          )}
        </div>
      )}

      {editingModel && member.state !== "retired" && (
        <div className="mt-1.5 flex flex-col gap-1 rounded border border-line bg-sunken p-1.5">
          {modelFavorites.length > 0 && (
            <select
              aria-label={`Favorite models for @${member.handle}`}
              value={modelFavorites.includes(modelInput) ? modelInput : ""}
              onChange={(e) => {
                if (e.target.value) setModelInput(e.target.value);
              }}
              className="rounded border border-line bg-raised px-1.5 py-0.5 text-xs text-ink"
            >
              <option value="">Choose favorite or enter selector...</option>
              {modelFavorites.map((fav) => (
                <option key={fav} value={fav}>
                  {fav}
                </option>
              ))}
            </select>
          )}
          <div className="flex items-center gap-1">
            <input
              type="text"
              aria-label={`Model selector for @${member.handle}`}
              placeholder="Provider/model-id"
              value={modelInput}
              onChange={(e) => setModelInput(e.target.value)}
              className="min-w-0 flex-1 rounded border border-line bg-raised px-1.5 py-0.5 font-mono text-xs text-ink"
            />
            <input
              type="text"
              aria-label={`Thinking level for @${member.handle}`}
              placeholder="Level"
              value={thinkingInput}
              onChange={(e) => setThinkingInput(e.target.value)}
              className="w-16 rounded border border-line bg-raised px-1.5 py-0.5 font-mono text-xs text-ink"
            />
          </div>
          <div className="flex justify-end gap-1">
            <Button size="xs" onClick={() => setEditingModel(false)}>
              Cancel
            </Button>
            <Button size="xs" disabled={busy || !modelInput.trim()} onClick={() => void commitModel()}>
              Apply
            </Button>
          </div>
        </div>
      )}
      <span className="sr-only">{tabId}</span>
    </li>
  );
}

export function SwarmMembersTab({
  tabId,
  members,
  pendingApprovalTabIds,
  onJump,
}: {
  tabId: string;
  members: readonly SwarmMember[];
  pendingApprovalTabIds: readonly string[];
  onJump?: () => void;
}) {
  const [showRetired, setShowRetired] = useState(false);
  const openSession = useStore((s) => s.openSession);
  const setSwarmMemberModel = useStore((s) => s.setSwarmMemberModel);
  const removeSwarmMember = useStore((s) => s.removeSwarmMember);
  const modelFavorites = useStore((s) => s.state?.modelFavorites ?? EMPTY_FAVORITES);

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

  const handleSwap = async (memberId: string, model: string, thinkingLevel: string | null) => {
    await setSwarmMemberModel(tabId, memberId, model, thinkingLevel);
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
              member={m}
              isCurrentTab={m.tabId === tabId}
              isPendingApproval={approvalSet.has(m.tabId)}
              modelFavorites={modelFavorites}
              onOpenMember={handleOpen}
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
                  member={m}
                  isCurrentTab={m.tabId === tabId}
                  isPendingApproval={false}
                  modelFavorites={modelFavorites}
                  onOpenMember={handleOpen}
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
