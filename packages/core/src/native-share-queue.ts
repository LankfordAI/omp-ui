/**
 * Pure, browser-safe per-tab queue ownership ledger for Native Live Share (#1919).
 *
 * Tracks FIFO ownership of omp's `steering` and `followUp` queued wire strings so
 * participant guests can only edit/cancel/promote their own queued messages and
 * `abort_and_restore_queue` can be partitioned back to each sender cleanly.
 */

import {
  redactGuestAttachmentPaths,
  splitChatDigestContext,
  splitGuestPromptPrefix,
  type NativeShareQueueOwners,
  type NativeShareRestoredDrafts,
  type NativeShareRestoredEntry,
  type QueueEntryOwner,
} from "./native-share";

export type NativeShareQueueKind = "steering" | "followUp";

interface TabQueueLedger {
  /** FIFO pending/live owners keyed by raw wire text per queue. */
  steering: Map<string, QueueEntryOwner[]>;
  followUp: Map<string, QueueEntryOwner[]>;
  /** Last reconciled parallel arrays matching omp's authoritative queue order. */
  lastSteering: Array<{ rawText: string; owner: QueueEntryOwner }>;
  lastFollowUp: Array<{ rawText: string; owner: QueueEntryOwner }>;
}

function emptyTabLedger(): TabQueueLedger {
  return {
    steering: new Map(),
    followUp: new Map(),
    lastSteering: [],
    lastFollowUp: [],
  };
}

function hostOwner(fallbackHostName: string): QueueEntryOwner {
  return {
    senderKind: "host",
    senderId: "host",
    senderName: fallbackHostName || "Host",
  };
}

function stripGuestWireWrappers(rawText: string): string {
  const { text: afterPrefix } = splitGuestPromptPrefix(rawText);
  const { text: afterDigest } = splitChatDigestContext(afterPrefix);
  return afterDigest;
}

export class NativeShareQueueLedger {
  private readonly tabs = new Map<string, TabQueueLedger>();

  private ensure(tabId: string): TabQueueLedger {
    let tab = this.tabs.get(tabId);
    if (!tab) {
      tab = emptyTabLedger();
      this.tabs.set(tabId, tab);
    }
    return tab;
  }

  /** Records one newly enqueued wire message at the tail of its FIFO bucket. */
  recordEnqueue(
    tabId: string,
    queue: NativeShareQueueKind,
    wireText: string,
    owner: QueueEntryOwner,
  ): void {
    const tab = this.ensure(tabId);
    const map = queue === "steering" ? tab.steering : tab.followUp;
    let list = map.get(wireText);
    if (!list) {
      list = [];
      map.set(wireText, list);
    }
    list.push({ ...owner });
    const last = queue === "steering" ? tab.lastSteering : tab.lastFollowUp;
    last.push({ rawText: wireText, owner: { ...owner } });
  }

  /** Transfers one matching owner entry from `followUp` to `steering` when promoted. */
  recordPromote(
    tabId: string,
    wireText: string,
    senderKind?: "host" | "guest",
    senderId?: string,
  ): void {
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    const bucket = tab.followUp.get(wireText);
    if (!bucket || bucket.length === 0) return;
    const idx =
      senderKind && senderId
        ? bucket.findIndex((o) => o.senderKind === senderKind && o.senderId === senderId)
        : 0;
    if (idx < 0) return;
    const [owner] = bucket.splice(idx, 1);
    if (!owner) return;
    if (bucket.length === 0) tab.followUp.delete(wireText);
    let steeringBucket = tab.steering.get(wireText);
    if (!steeringBucket) {
      steeringBucket = [];
      tab.steering.set(wireText, steeringBucket);
    }
    steeringBucket.push(owner);
  }

  /**
   * Reconciles omp's authoritative `steering` / `followUp` arrays against recorded
   * FIFO owners, preserving ownership across same-queue FIFO order and cross-queue
   * promotions (`followUp` ↔ `steering`) before defaulting untracked entries to host.
   */
  reconcile(
    tabId: string,
    queued: { steering: readonly string[]; followUp: readonly string[] },
    fallbackHostName = "Host",
  ): NativeShareQueueOwners {
    const tab = this.ensure(tabId);
    const prevSteering = tab.steering;
    const prevFollowUp = tab.followUp;

    const matchSameQueue = (
      prevMap: Map<string, QueueEntryOwner[]>,
      items: readonly string[],
    ): Array<QueueEntryOwner | null> =>
      items.map((rawText) => {
        const bucket = prevMap.get(rawText);
        return bucket && bucket.length > 0 ? bucket.shift()! : null;
      });

    // Pass 1: match entries staying in their own queue so same-queue FIFO stays intact.
    const steeringOwners = matchSameQueue(prevSteering, queued.steering);
    const followUpOwners = matchSameQueue(prevFollowUp, queued.followUp);

    // Pass 2: match promoted/moved entries from the other queue's leftover owners.
    const finalize = (
      items: readonly string[],
      matched: Array<QueueEntryOwner | null>,
      otherLeftover: Map<string, QueueEntryOwner[]>,
    ): {
      map: Map<string, QueueEntryOwner[]>;
      last: Array<{ rawText: string; owner: QueueEntryOwner }>;
      owners: QueueEntryOwner[];
    } => {
      const map = new Map<string, QueueEntryOwner[]>();
      const last: Array<{ rawText: string; owner: QueueEntryOwner }> = [];
      const owners: QueueEntryOwner[] = [];
      for (let i = 0; i < items.length; i++) {
        const rawText = items[i]!;
        let owner = matched[i] ?? null;
        if (owner === null) {
          const cross = otherLeftover.get(rawText);
          owner = cross && cross.length > 0 ? cross.shift()! : hostOwner(fallbackHostName);
        }
        let nextBucket = map.get(rawText);
        if (!nextBucket) {
          nextBucket = [];
          map.set(rawText, nextBucket);
        }
        nextBucket.push(owner);
        last.push({ rawText, owner });
        owners.push(owner);
      }
      return { map, last, owners };
    };

    const nextSteering = finalize(queued.steering, steeringOwners, prevFollowUp);
    const nextFollowUp = finalize(queued.followUp, followUpOwners, prevSteering);

    tab.steering = nextSteering.map;
    tab.lastSteering = nextSteering.last;
    tab.followUp = nextFollowUp.map;
    tab.lastFollowUp = nextFollowUp.last;

    return {
      steering: nextSteering.owners,
      followUp: nextFollowUp.owners,
    };
  }

  /** Returns the last reconciled owner arrays for `tabId`. */
  getOwners(tabId: string): NativeShareQueueOwners {
    const tab = this.tabs.get(tabId);
    if (!tab) return { steering: [], followUp: [] };
    return {
      steering: tab.lastSteering.map((e) => ({ ...e.owner })),
      followUp: tab.lastFollowUp.map((e) => ({ ...e.owner })),
    };
  }

  /**
   * Resolves a caller-supplied queue string (either exact raw wire text or the
   * guest-redacted projection from `projectGuestRpcFrame`) to the exact unredacted
   * raw wire string owned by `(senderKind, senderId)`, or `null` if not owned.
   */
  resolveOwnedRawText(
    tabId: string,
    queue: NativeShareQueueKind,
    wireOrRedactedText: string,
    senderKind: "host" | "guest",
    senderId: string,
  ): string | null {
    const tab = this.tabs.get(tabId);
    if (!tab) return null;
    const map = queue === "steering" ? tab.steering : tab.followUp;
    const exact = map.get(wireOrRedactedText);
    if (exact && exact.some((o) => o.senderKind === senderKind && o.senderId === senderId)) {
      return wireOrRedactedText;
    }
    for (const [rawText, owners] of map) {
      if (!owners.some((o) => o.senderKind === senderKind && o.senderId === senderId)) continue;
      if (redactGuestAttachmentPaths(rawText) === wireOrRedactedText) {
        return rawText;
      }
    }
    return null;
  }

  /** True iff at least one live entry for `(queue, wireText)` belongs to `(senderKind, senderId)`. */
  isOwnedBy(
    tabId: string,
    queue: NativeShareQueueKind,
    wireText: string,
    senderKind: "host" | "guest",
    senderId: string,
  ): boolean {
    return this.resolveOwnedRawText(tabId, queue, wireText, senderKind, senderId) !== null;
  }

  /** Lists exact queued wire entries owned by one sender for selective abort withdrawal. */
  entriesOwnedBy(
    tabId: string,
    senderKind: "host" | "guest",
    senderId: string,
  ): Array<{ queue: NativeShareQueueKind; rawText: string }> {
    const tab = this.tabs.get(tabId);
    if (!tab) return [];
    const out: Array<{ queue: NativeShareQueueKind; rawText: string }> = [];
    for (const entry of tab.lastSteering) {
      if (entry.owner.senderKind === senderKind && entry.owner.senderId === senderId) {
        out.push({ queue: "steering", rawText: entry.rawText });
      }
    }
    for (const entry of tab.lastFollowUp) {
      if (entry.owner.senderKind === senderKind && entry.owner.senderId === senderId) {
        out.push({ queue: "followUp", rawText: entry.rawText });
      }
    }
    return out;
  }

  /**
   * Partitions omp's global `abort_and_restore_queue` result into host-only drafts
   * plus one draft bundle per guestId. Strips leading `[From <name>]\n` and
   * `<chat>…</chat>` wrappers from guest entries so guests never see wire prefixes.
   */
  partitionRestored(
    tabId: string,
    restored: NativeShareRestoredDrafts,
    fallbackHostName = "Host",
  ): {
    host: NativeShareRestoredDrafts;
    byGuest: Map<string, NativeShareRestoredDrafts>;
  } {
    const tab = this.tabs.get(tabId);
    const host: NativeShareRestoredDrafts = {
      steering: [],
      followUp: [],
      imagesDropped: restored.imagesDropped,
      truncated: restored.truncated,
    };
    const byGuest = new Map<string, NativeShareRestoredDrafts>();

    const ensureGuest = (guestId: string): NativeShareRestoredDrafts => {
      let bundle = byGuest.get(guestId);
      if (!bundle) {
        bundle = {
          steering: [],
          followUp: [],
          imagesDropped: restored.imagesDropped,
          truncated: restored.truncated,
        };
        byGuest.set(guestId, bundle);
      }
      return bundle;
    };

    const assign = (queue: NativeShareQueueKind, entries: readonly NativeShareRestoredEntry[]) => {
      const map = tab ? (queue === "steering" ? tab.steering : tab.followUp) : null;
      for (const entry of entries) {
        const bucket = map?.get(entry.text);
        const owner = bucket && bucket.length > 0 ? bucket.shift()! : hostOwner(fallbackHostName);
        if (owner.senderKind === "guest") {
          const cleaned: NativeShareRestoredEntry = {
            text: stripGuestWireWrappers(entry.text),
            images: entry.images,
          };
          ensureGuest(owner.senderId)[queue].push(cleaned);
        } else {
          const cleaned: NativeShareRestoredEntry = {
            text: splitChatDigestContext(entry.text).text,
            images: entry.images,
          };
          host[queue].push(cleaned);
        }
      }
    };

    assign("steering", restored.steering);
    assign("followUp", restored.followUp);

    if (tab) {
      tab.steering.clear();
      tab.followUp.clear();
      tab.lastSteering = [];
      tab.lastFollowUp = [];
    }

    return { host, byGuest };
  }

  /** Drops all ledger state for `tabId`. */
  clearTab(tabId: string): void {
    this.tabs.delete(tabId);
  }
}
