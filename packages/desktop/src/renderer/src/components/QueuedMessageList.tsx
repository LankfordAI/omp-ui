import { useState, type ReactNode } from "react";
import { PROMOTE_QUEUED_MIN_OMP, queueEntryDisplayText, RESTORE_QUEUE_MIN_OMP, supportsPromoteQueued, supportsRestoreQueue } from "../lib/queue-chip";
import { useStore } from "../store";
import { Button, Chip, Label } from "./ui";

/**
 * omp's queue, listed from its own queue-chip text (issue #714): steering
 * rows carry only an edit action, follow-up rows carry promote and edit;
 * edit withdraws the message from omp and restores it to the composer draft
 * (issue #776). Store-aware on `tabId` — the same idiom as AdvisorControl
 * and BuildPlanControl — so the composer popover and the compact sheet
 * mount it identically.
 *
 * Actions send the RAW text: omp matches it exactly, while the row shows it
 * cleaned the way the transcript does. An action renders disabled with the
 * required version in its title when the runtime predates its verb — a
 * rejected command must never fall back to another verb, so offering it
 * blind would only ever fail, and hiding it would leave no upgrade hint.
 */
export function QueuedMessageList({ tabId, disabled }: { tabId: string; disabled: boolean }) {
  const queued = useStore((s) => s.rpc[tabId]?.session.queuedMessages ?? null);
  const count = useStore((s) => s.rpc[tabId]?.session.queuedMessageCount ?? 0);
  const running = useStore((s) => s.rpc[tabId]?.status === "running");
  const canPromote = useStore((s) => supportsPromoteQueued(s.rpc[tabId]?.capabilities?.ompVersion ?? null));
  const canEdit = useStore((s) => supportsRestoreQueue(s.rpc[tabId]?.capabilities?.ompVersion ?? null));
  const promoteQueuedMessage = useStore((s) => s.promoteQueuedMessage);
  const editQueuedMessage = useStore((s) => s.editQueuedMessage);
  const cancelQueuedMessage = useStore((s) => s.cancelQueuedMessage);
  const guestSession = useStore((s) => s.state?.guestSession ?? null);
  const queueOwners = useStore((s) => s.nativeShareQueueOwners[tabId] ?? null);
  const hasShare = useStore(
    (s) =>
      s.state?.guestSession != null ||
      (s.nativeSharePresence[tabId]?.length ?? 0) > 0 ||
      s.nativeShares.some((share) => share.tabId === tabId),
  );
  // One action at a time: omp re-sends the list after each mutation, so a
  // second click before it lands could target a row index that shifted.
  const [pending, setPending] = useState<number | null>(null);

  if (queued === null) return null;

  const isGuest = guestSession !== null;
  const act = async (index: number, run: () => Promise<void>): Promise<void> => {
    setPending(index);
    try {
      await run();
    } finally {
      setPending(null);
    }
  };
  const promote = (index: number, raw: string): Promise<void> =>
    act(index, () => promoteQueuedMessage(tabId, raw));
  const edit = (index: number, raw: string, queue: "steering" | "followUp"): Promise<void> =>
    act(index, () => editQueuedMessage(tabId, raw, queue));
  const cancel = (index: number, raw: string, queue: "steering" | "followUp"): Promise<void> =>
    act(index, () => cancelQueuedMessage(tabId, raw, queue));
  // Advisor cards and deferred items are counted but never listed.
  const unlisted = Math.max(0, count - (queued.steering.length + queued.followUp.length));

  const rowOwnership = (queue: "steering" | "followUp", index: number) => {
    const owner = queueOwners?.[queue]?.[index] ?? null;
    const isOwnRow = isGuest
      ? owner !== null && owner.senderKind === "guest" && owner.senderId === guestSession.guestId
      : owner === null || owner.senderKind === "host";
    const ownerLabel = owner ? (owner.senderKind === "host" ? "Host" : owner.senderName) : "Host";
    return { owner, isOwnRow, ownerLabel };
  };

  return (
    <div className="flex flex-col gap-2">
      {queued.steering.length > 0 && (
        <section className="flex flex-col gap-1" title="Steers reach the agent at the next tool boundary — GPT models over the Codex WebSocket take them mid-response only when providers.openaiLiveSteering is on (Settings → omp → Providers)">
          <Label>steering</Label>
          {queued.steering.map((raw, index) => {
            const { isOwnRow, ownerLabel } = rowOwnership("steering", index);
            return (
              <QueueRow
                key={`steering-${index}`}
                raw={raw}
                ownerLabel={hasShare ? ownerLabel : undefined}
                rowTitle={isGuest && !isOwnRow ? `Queued by ${ownerLabel}` : undefined}
              >
                {isOwnRow && (
                  <EditButton
                    disabled={disabled || !canEdit}
                    title={canEdit ? "Remove from the queue and return to the draft" : `This omp does not support this queue action — update omp to ${RESTORE_QUEUE_MIN_OMP} or later`}
                    pending={pending !== null}
                    onEdit={() => void edit(index, raw, "steering")}
                  />
                )}
                {(isOwnRow || !isGuest) && (
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={disabled || pending !== null || !canEdit}
                    title="Remove from the queue without restoring to draft"
                    onClick={() => void cancel(index, raw, "steering")}
                    className="shrink-0"
                  >
                    Cancel
                  </Button>
                )}
              </QueueRow>
            );
          })}
        </section>
      )}
      {queued.followUp.length > 0 && (
        <section className="flex flex-col gap-1">
          <Label>follow-up</Label>
          {queued.followUp.map((raw, index) => {
            const { isOwnRow, ownerLabel } = rowOwnership("followUp", index);
            return (
              <QueueRow
                key={`followUp-${index}`}
                raw={raw}
                ownerLabel={hasShare ? ownerLabel : undefined}
                rowTitle={isGuest && !isOwnRow ? `Queued by ${ownerLabel}` : undefined}
              >
                {isOwnRow && (
                  <Button
                    size="xs"
                    tone="copper"
                    disabled={disabled || pending !== null || !canPromote}
                    title={canPromote ? (running ? "Move to steering — delivered at the next tool boundary" : "Move to steering and start a turn now") : `This omp does not support this queue action — update omp to ${PROMOTE_QUEUED_MIN_OMP} or later`}
                    onClick={() => void promote(index, raw)}
                    className="shrink-0"
                  >
                    Promote
                  </Button>
                )}
                {isOwnRow && (
                  <EditButton
                    disabled={disabled || !canEdit}
                    title={canEdit ? "Remove from the queue and return to the draft" : `This omp does not support this queue action — update omp to ${RESTORE_QUEUE_MIN_OMP} or later`}
                    pending={pending !== null}
                    onEdit={() => void edit(index, raw, "followUp")}
                  />
                )}
                {(isOwnRow || !isGuest) && (
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={disabled || pending !== null || !canEdit}
                    title="Remove from the queue without restoring to draft"
                    onClick={() => void cancel(index, raw, "followUp")}
                    className="shrink-0"
                  >
                    Cancel
                  </Button>
                )}
              </QueueRow>
            );
          })}
        </section>
      )}
      {unlisted > 0 && (
        <p className="font-mono text-xs text-ink-faint">{`+${unlisted} more queued (advisor cards, deferred items)`}</p>
      )}
    </div>
  );
}

function QueueRow({
  raw,
  ownerLabel,
  rowTitle,
  children,
}: {
  raw: string;
  ownerLabel?: string;
  rowTitle?: string;
  children?: ReactNode;
}) {
  // An entry that is nothing but omp-ui's own context still shows something.
  const display = queueEntryDisplayText(raw) || raw;
  return (
    <div className="flex items-start gap-2" title={rowTitle}>
      {ownerLabel !== undefined && (
        <Chip tone="signal" className="shrink-0">
          {ownerLabel}
        </Chip>
      )}
      <span title={display} className="min-w-0 flex-1 line-clamp-3 whitespace-pre-wrap break-words font-mono text-xs">
        {display}
      </span>
      {children}
    </div>
  );
}

function EditButton({
  disabled,
  title,
  pending,
  onEdit,
}: {
  disabled: boolean;
  title: string;
  pending: boolean;
  onEdit: () => void;
}) {
  return (
    <Button
      size="xs"
      tone="copper"
      disabled={disabled || pending}
      title={title}
      onClick={onEdit}
      className="shrink-0"
    >
      Edit
    </Button>
  );
}
