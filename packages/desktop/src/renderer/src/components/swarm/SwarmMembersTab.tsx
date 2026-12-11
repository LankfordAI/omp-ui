import { useState } from "react";
import { LOCAL_MACHINE_KEY } from "@omp-ui/core/fleet";
import type { SwarmMember, SwarmStatus } from "@omp-ui/core/types";
import type { ModelInfo } from "../../lib/rpc-types";
import { findRecord, useStore } from "../../store";
import { Chip, Dot, type Tone } from "../ui";
import {
  SwarmMemberActions,
  SwarmMemberModelEditor,
  useSwarmModelCatalog,
  type ChatCatalogState,
} from "./SwarmMemberModelEditor";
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
  favoritesInstanceId,
  member,
  remoteMachineLabel,
  swarmStatus,
  isCurrentTab,
  isPendingApproval,
  catalog,
  availableModels,
  onEnsureCatalog,
  onOpenMember,
  onMessageMember,
  onSwapModel,
}: {
  tabId: string;
  instanceId: string | null;
  favoritesInstanceId: string | null;
  member: SwarmMember;
  remoteMachineLabel: string | null;
  swarmStatus: SwarmStatus | null;
  isCurrentTab: boolean;
  isPendingApproval: boolean;
  catalog: ChatCatalogState;
  availableModels: readonly ModelInfo[];
  onEnsureCatalog: () => void;
  onOpenMember: (memberTabId: string) => void;
  onMessageMember: (memberId: string) => void;
  onSwapModel: (memberId: string, model: string, thinkingLevel: string | null) => Promise<boolean>;
}) {
  const [editingModel, setEditingModel] = useState(false);
  const tone: Tone = isPendingApproval ? "copper" : MEMBER_TONE[member.state];
  const pulse =
    isPendingApproval || member.state === "active" || member.state === "booting";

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
          {remoteMachineLabel && member.machineKey && (
            <span data-swarm-member-machine={member.machineKey} className="shrink-0">
              <Chip className="text-[10px]">{remoteMachineLabel}</Chip>
            </span>
          )}
        </button>
        {member.lastPostSeq > 0 && (
          <span className="shrink-0 font-mono text-[10px] text-ink-faint">{`#${member.lastPostSeq}`}</span>
        )}
      </div>

      <div className="mt-1 flex flex-wrap items-center gap-1.5 pl-3 text-[11px] text-ink-faint">
        <span>{isPendingApproval ? "awaiting approval" : member.state}</span>
        <span>·</span>
        <span className="font-mono tabular-nums">{`$${(member.spendUsd ?? 0).toFixed(2)}`}</span>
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

      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-1 pl-3">
        <span className="min-w-0 truncate font-mono text-[11px] text-ink-dim">
          {member.model ?? "default model"}
          {member.thinkingLevel ? `:${member.thinkingLevel}` : ""}
        </span>
        <SwarmMemberActions
          tabId={tabId}
          member={member}
          swarmStatus={swarmStatus}
          onEditModel={() => {
            onEnsureCatalog();
            setEditingModel((v) => !v);
          }}
          onMessage={() => onMessageMember(member.memberId)}
        />
      </div>

      {editingModel && member.state !== "retired" && swarmStatus !== "closed" && (
        <SwarmMemberModelEditor
          member={member}
          instanceId={instanceId}
          favoritesInstanceId={favoritesInstanceId}
          catalog={catalog}
          availableModels={availableModels}
          onEnsureCatalog={onEnsureCatalog}
          onSwapModel={onSwapModel}
          onClose={() => setEditingModel(false)}
        />
      )}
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
  const openSession = useStore((s) => s.openSession);
  const state = useStore((s) => s.state);
  const setSwarmMemberModel = useStore((s) => s.setSwarmMemberModel);
  const { instanceId, catalog, availableModels, ensureCatalog } = useSwarmModelCatalog(tabId);
  const tabIsEphemeral = findRecord(state, tabId)?.ephemeralWorkspace != null;

  const approvalSet = new Set(pendingApprovalTabIds);
  const needsYou = members.filter((m) => approvalSet.has(m.tabId));
  const coordinator = members.filter(
    (m) => m.role === "coordinator" && !approvalSet.has(m.tabId),
  );
  const active = members.filter(
    (m) =>
      m.role !== "coordinator" &&
      !approvalSet.has(m.tabId) &&
      (m.state === "active" || m.state === "booting"),
  );
  const standingBy = members.filter(
    (m) =>
      m.role !== "coordinator" &&
      !approvalSet.has(m.tabId) &&
      (m.state === "waiting" || m.state === "paused"),
  );
  const retired = members.filter(
    (m) => m.role !== "coordinator" && !approvalSet.has(m.tabId) && m.state === "retired",
  );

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

  const resolveRemoteMachineLabel = (m: SwarmMember): string | null => {
    if (!m.machineKey || m.machineKey === LOCAL_MACHINE_KEY) return null;
    return (
      m.machineLabel ??
      state?.remoteInstances.find((i) => i.id === m.machineKey)?.nickname ??
      m.machineKey
    );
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
              favoritesInstanceId={
                tabIsEphemeral || findRecord(state, m.tabId)?.ephemeralWorkspace != null ? null : instanceId
              }
              member={m}
              remoteMachineLabel={resolveRemoteMachineLabel(m)}
              swarmStatus={swarmStatus}
              isCurrentTab={m.tabId === tabId}
              isPendingApproval={approvalSet.has(m.tabId)}
              catalog={catalog}
              availableModels={availableModels}
              onEnsureCatalog={ensureCatalog}
              onOpenMember={handleOpen}
              onMessageMember={onMessageMember}
              onSwapModel={handleSwap}
            />
          ))}
        </ul>
      </section>
    );
  };

  return (
    <div className="flex flex-col gap-3 px-2.5 py-2">
      {renderGroup(`Needs you (${needsYou.length})`, needsYou)}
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
                  favoritesInstanceId={
                    tabIsEphemeral || findRecord(state, m.tabId)?.ephemeralWorkspace != null ? null : instanceId
                  }
                  member={m}
                  remoteMachineLabel={resolveRemoteMachineLabel(m)}
                  swarmStatus={swarmStatus}
                  isCurrentTab={m.tabId === tabId}
                  isPendingApproval={false}
                  catalog={catalog}
                  availableModels={availableModels}
                  onEnsureCatalog={ensureCatalog}
                  onOpenMember={handleOpen}
                  onMessageMember={onMessageMember}
                  onSwapModel={handleSwap}
                />
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}

