import type { StateCreator } from "zustand";
import type {
  SwarmActivityEntry,
  SwarmDetail,
  SwarmEvent,
  SwarmMember,
  SwarmPost,
  SwarmResumeOptions,
  SwarmStartOptions,
  SwarmSummary,
} from "@omp-ui/core/types";
import { backend } from "../../backend";
import { findSwarmSummary } from "../../lib/sidebar-sessions";
import type { UiStore } from "../types";
import { peekTabRuntime, type StoreMachinery } from "./shared";
import { unreadRaisePredicate } from "./unread";
import { findRecord } from "./view";
export interface SwarmTabCache {
  detail: SwarmDetail | null;
  posts: SwarmPost[];
  hasMore: boolean;
  headSeq: number;
  activity: SwarmActivityEntry[];
  activityLoadedSeq: number;
  loading: boolean;
  error: string | null;
  lastRevision: number;
}

export interface SwarmSlice {
  /** Cached swarm details + board posts + activity log keyed by swarmId. */
  swarmsById: Record<string, SwarmTabCache>;
  startSwarm(tabId: string, task: string, opts?: SwarmStartOptions): Promise<SwarmSummary | null>;
  loadSwarm(tabId: string): Promise<void>;
  loadMoreSwarmPosts(tabId: string, swarmId: string): Promise<void>;
  loadSwarmActivity(tabId: string, swarmId: string): Promise<void>;
  fillSwarmPosts(tabId: string, swarmId: string): Promise<void>;
  applySwarmEvent(event: SwarmEvent): void;
  setSwarmMemberModel(
    tabId: string,
    memberId: string,
    model: string,
    thinkingLevel: string | null,
  ): Promise<SwarmMember | null>;
  removeSwarmMember(
    tabId: string,
    memberId: string,
    forceKeepWorktree?: boolean,
  ): Promise<SwarmMember | null>;
  messageSwarmMember(tabId: string, memberId: string, text: string): Promise<boolean>;
  steerSwarm(tabId: string, to: string, text: string): Promise<boolean>;
  pauseSwarm(tabId: string): Promise<void>;
  abortSwarmMember(tabId: string, memberId: string): Promise<void>;
  unpauseSwarmMember(tabId: string, memberId: string): Promise<void>;
  stopSwarm(tabId: string): Promise<SwarmSummary | null>;
  resumeSwarm(tabId: string, opts?: SwarmResumeOptions): Promise<SwarmSummary | null>;
}

const EMPTY_CACHE: SwarmTabCache = {
  detail: null,
  posts: [],
  hasMore: false,
  headSeq: 0,
  activity: [],
  activityLoadedSeq: 0,
  loading: false,
  error: null,
  lastRevision: 0,
};

const ACTIVITY_PAGE_LIMIT = 500;
const activityLoadsInFlight = new Set<string>();
const postFillsInFlight = new Set<string>();

function mergePostsOrdered(existing: readonly SwarmPost[], incoming: readonly SwarmPost[]): SwarmPost[] {
  const bySeq = new Map<number, SwarmPost>();
  for (const p of existing) bySeq.set(p.seq, p);
  for (const p of incoming) bySeq.set(p.seq, p);
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

function mergeActivityOrdered(
  existing: readonly SwarmActivityEntry[],
  incoming: readonly SwarmActivityEntry[],
): SwarmActivityEntry[] {
  const bySeq = new Map<number, SwarmActivityEntry>();
  for (const e of existing) bySeq.set(e.seq, e);
  for (const e of incoming) bySeq.set(e.seq, e);
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

function advanceActivityLoadedSeq(
  entries: readonly SwarmActivityEntry[],
  currentLoadedSeq: number,
): number {
  let loaded = currentLoadedSeq;
  for (const e of entries) {
    if (e.seq <= loaded) continue;
    if (e.seq === loaded + 1) {
      loaded++;
    } else {
      break;
    }
  }
  return loaded;
}

function highestMissingPostSeq(posts: readonly SwarmPost[], headSeq: number): number | null {
  if (headSeq <= 0) return null;
  const present = new Set<number>();
  for (const p of posts) present.add(p.seq);
  for (let seq = headSeq; seq >= 1; seq--) {
    if (!present.has(seq)) return seq;
  }
  return null;
}

/** Attention-stack preview from a swarm event: trim to the first non-empty
 *  line, capped at unread.ts's SNIPPET_MAX_CHARS (140); null when empty. */
function truncateSnippet(text: string): string | null {
  const line = text
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l !== "");
  if (line === undefined) return null;
  return line.length > 140 ? line.slice(0, 140) : line;
}
export const createSwarmSlice = (
  set: Parameters<StateCreator<UiStore, [], [], SwarmSlice>>[0],
  get: Parameters<StateCreator<UiStore, [], [], SwarmSlice>>[1],
  m: StoreMachinery,
): SwarmSlice => ({
  swarmsById: {},

  async startSwarm(tabId, task, opts) {
    // A direct `/swarm` run is the session's first turn as often as not: arm
    // the title before dispatch so the kickoff user `message_start` fires the
    // shot (same arm the prompt routes share via `setInitialPrompt`). The
    // brief (`opts.title`) wins over the raw task; low-signal text defers to a
    // later prompt exactly as in `armTitle`. A rejected dispatch rolls its own
    // arm back so a later prompt still gets the shot.
    const titleSeed = opts?.title?.trim() || task.trim();
    const prevTab = get().rpc[tabId];
    const prevHadInitialPrompt = Boolean(prevTab?.initialPrompt);
    const prevHasRenamed = prevTab?.hasRenamed === true;
    const prevDeferred = peekTabRuntime(tabId)?.deferredTitle;
    if (titleSeed !== "") {
      get().setInitialPrompt(tabId, titleSeed);
    }
    try {
      const summary = await backend.startSwarm(tabId, task, opts);
      void get().loadSwarm(tabId);
      return summary;
    } catch (err) {
      if (titleSeed !== "" && !prevHadInitialPrompt && !prevHasRenamed) {
        const curTab = get().rpc[tabId];
        if (curTab && !curTab.hasRenamed && curTab.initialPrompt === titleSeed) {
          m.patchRpc(tabId, { initialPrompt: null });
        }
        const curRt = peekTabRuntime(tabId);
        if (
          prevDeferred === undefined &&
          curRt?.deferredTitle !== undefined &&
          curRt.deferredTitle.words === 0
        ) {
          m.patchRuntime(tabId, { deferredTitle: undefined });
        }
      }
      get().reportError(err);
      return null;
    }
  },

  async loadSwarm(tabId) {
    try {
      const detail = await backend.getSwarm(tabId);
      if (!detail) {
        const record = findRecord(get().state, tabId);
        const swarmId = record?.swarm?.swarmId;
        if (swarmId) {
          set((s) => ({
            swarmsById: {
              ...s.swarmsById,
              [swarmId]: {
                ...(s.swarmsById[swarmId] ?? EMPTY_CACHE),
                loading: false,
                error: "Swarm details are unavailable.",
              },
            },
          }));
        }
        return;
      }
      const swarmId = detail.meta.swarmId;
      set((s) => {
        const prev = s.swarmsById[swarmId] ?? EMPTY_CACHE;
        const nextDetail =
          prev.detail !== null && prev.detail.meta.revision > detail.meta.revision
            ? prev.detail
            : detail;
        return {
          swarmsById: {
            ...s.swarmsById,
            [swarmId]: {
              ...prev,
              detail: nextDetail,
              loading: true,
              error: null,
              lastRevision: Math.max(prev.lastRevision, nextDetail.meta.revision),
            },
          },
        };
      });
      const page = await backend.listSwarmPosts(tabId, 0, 50);
      set((s) => {
        const prev = s.swarmsById[swarmId] ?? EMPTY_CACHE;
        const nextDetail =
          prev.detail !== null && prev.detail.meta.revision > detail.meta.revision
            ? prev.detail
            : detail;
        return {
          swarmsById: {
            ...s.swarmsById,
            [swarmId]: {
              ...prev,
              detail: nextDetail,
              posts: mergePostsOrdered(prev.posts, page.posts),
              hasMore: page.hasMore,
              headSeq: Math.max(prev.headSeq, page.headSeq),
              loading: false,
              error: null,
              lastRevision: Math.max(prev.lastRevision, nextDetail.meta.revision),
            },
          },
        };
      });
      await get().loadSwarmActivity(tabId, swarmId);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const record = findRecord(get().state, tabId);
      const swarmId = record?.swarm?.swarmId;
      if (swarmId) {
        set((s) => ({
          swarmsById: {
            ...s.swarmsById,
            [swarmId]: {
              ...(s.swarmsById[swarmId] ?? EMPTY_CACHE),
              loading: false,
              error: msg,
            },
          },
        }));
      }
    }
  },

  async loadMoreSwarmPosts(tabId, swarmId) {
    const cur = get().swarmsById[swarmId];
    if (!cur || cur.loading || !cur.hasMore) return;
    const earliest = cur.posts[0]?.seq;
    if (earliest === undefined || earliest <= 1) return;
    set((s) => ({
      swarmsById: {
        ...s.swarmsById,
        [swarmId]: { ...(s.swarmsById[swarmId] ?? EMPTY_CACHE), loading: true },
      },
    }));
    try {
      // Negative afterSeq requests posts strictly before `earliest`
      const page = await backend.listSwarmPosts(tabId, -earliest, 50);
      set((s) => {
        const prev = s.swarmsById[swarmId] ?? EMPTY_CACHE;
        return {
          swarmsById: {
            ...s.swarmsById,
            [swarmId]: {
              ...prev,
              posts: mergePostsOrdered(prev.posts, page.posts),
              hasMore: page.hasMore,
              headSeq: Math.max(prev.headSeq, page.headSeq),
              loading: false,
              error: null,
            },
          },
        };
      });
    } catch (err) {
      set((s) => ({
        swarmsById: {
          ...s.swarmsById,
          [swarmId]: {
            ...(s.swarmsById[swarmId] ?? EMPTY_CACHE),
            loading: false,
            error: err instanceof Error ? err.message : String(err),
          },
        },
      }));
    }
  },

  async loadSwarmActivity(tabId, swarmId) {
    if (activityLoadsInFlight.has(swarmId)) return;
    activityLoadsInFlight.add(swarmId);
    try {
      while (true) {
        const beforeLoadedSeq = get().swarmsById[swarmId]?.activityLoadedSeq ?? 0;
        const page = await backend.listSwarmActivity(
          tabId,
          swarmId,
          beforeLoadedSeq,
          ACTIVITY_PAGE_LIMIT,
        );
        if (page.length === 0) break;
        let afterLoadedSeq = beforeLoadedSeq;
        set((s) => {
          const prev = s.swarmsById[swarmId] ?? EMPTY_CACHE;
          const merged = mergeActivityOrdered(prev.activity, page);
          afterLoadedSeq = advanceActivityLoadedSeq(merged, prev.activityLoadedSeq);
          return {
            swarmsById: {
              ...s.swarmsById,
              [swarmId]: {
                ...prev,
                activity: merged,
                activityLoadedSeq: afterLoadedSeq,
                error: null,
              },
            },
          };
        });
        if (page.length < ACTIVITY_PAGE_LIMIT || afterLoadedSeq <= beforeLoadedSeq) {
          break;
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      set((s) => ({
        swarmsById: {
          ...s.swarmsById,
          [swarmId]: {
            ...(s.swarmsById[swarmId] ?? EMPTY_CACHE),
            error: msg,
          },
        },
      }));
    } finally {
      activityLoadsInFlight.delete(swarmId);
    }
  },

  async fillSwarmPosts(tabId, swarmId) {
    if (postFillsInFlight.has(swarmId)) return;
    postFillsInFlight.add(swarmId);
    try {
      while (true) {
        if (findRecord(get().state, tabId)?.swarm?.swarmId !== swarmId) break;
        const cur = get().swarmsById[swarmId];
        if (!cur || cur.headSeq <= 0) break;
        const missing = highestMissingPostSeq(cur.posts, cur.headSeq);
        if (missing === null) break;
        const page = await backend.listSwarmPosts(tabId, -(missing + 1), 100);
        let addedCount = 0;
        set((s) => {
          const prev = s.swarmsById[swarmId] ?? EMPTY_CACHE;
          const merged = mergePostsOrdered(prev.posts, page.posts);
          addedCount = merged.length - prev.posts.length;
          const nextHeadSeq = Math.max(prev.headSeq, page.headSeq);
          const nextHasMore =
            merged.length > 0 && merged[0]!.seq > 1 ? page.hasMore : false;
          return {
            swarmsById: {
              ...s.swarmsById,
              [swarmId]: {
                ...prev,
                posts: merged,
                headSeq: nextHeadSeq,
                hasMore: nextHasMore,
                error: null,
              },
            },
          };
        });
        if (addedCount === 0) break;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      set((s) => ({
        swarmsById: {
          ...s.swarmsById,
          [swarmId]: {
            ...(s.swarmsById[swarmId] ?? EMPTY_CACHE),
            error: msg,
          },
        },
      }));
    } finally {
      postFillsInFlight.delete(swarmId);
    }
  },

  applySwarmEvent(event) {
    const prev = get().swarmsById[event.swarmId];
    // Attention-stack transitions (ADR-0103): capture the pre-event status so
    // a completed/paused edge is detectable against exactly one event.
    const prevStatus =
      prev?.detail?.meta.status ?? findSwarmSummary(get().state, event.swarmId)?.status ?? null;
    const prevCoordPaused =
      prev?.detail?.meta.members.find((m) => m.role === "coordinator")?.state === "paused";
    // Detect revision gap: re-fetch full detail & posts
    if (prev && prev.lastRevision > 0 && event.revision > prev.lastRevision + 1) {
      void get().loadSwarm(event.tabId);
    }
    let needsActivityBackfill = false;
    set((s) => {
      const existing = s.swarmsById[event.swarmId] ?? EMPTY_CACHE;
      const nextPosts = event.post ? mergePostsOrdered(existing.posts, [event.post]) : existing.posts;
      const nextHeadSeq = event.post ? Math.max(existing.headSeq, event.post.seq) : existing.headSeq;
      const nextActivity = event.activity
        ? mergeActivityOrdered(existing.activity, [event.activity])
        : existing.activity;
      const nextActivityLoadedSeq = event.activity
        ? advanceActivityLoadedSeq(nextActivity, existing.activityLoadedSeq)
        : existing.activityLoadedSeq;
      if (event.activity && event.activity.seq > nextActivityLoadedSeq) {
        needsActivityBackfill = true;
      }
      return {
        swarmsById: {
          ...s.swarmsById,
          [event.swarmId]: {
            ...existing,
            detail: event.detail ?? existing.detail,
            posts: nextPosts,
            headSeq: nextHeadSeq,
            activity: nextActivity,
            activityLoadedSeq: nextActivityLoadedSeq,
            lastRevision: Math.max(existing.lastRevision, event.revision),
            error: null,
          },
        },
      };
    });
    // Attention-stack transitions (ADR-0103): frame-reduction suppresses a
    // swarm session's routine reply marks, so these edges carry its only
    // marks — completed and paused raise one (out of view), stopped/deleted
    // clear the coordinator's mark instead.
    const nextMeta = event.detail?.meta;
    if (nextMeta !== undefined && prevStatus === "closed") {
      // Closed -> active (reopen on user follow-up from any client): drop the stale completion mark.
      // Closed -> closed stays a no-op.
      if (nextMeta.status === "active") get().clearUnread(nextMeta.coordinatorTabId);
    } else if (nextMeta !== undefined) {
      const outOfView = unreadRaisePredicate(nextMeta.coordinatorTabId, get().activeTabId);
      if (nextMeta.status === "closed") {
        if (nextMeta.closeReason === "completed") {
          if (outOfView) {
            get().markUnread(
              nextMeta.coordinatorTabId,
              truncateSnippet(event.post?.body ?? "Swarm completed."),
            );
          }
        } else {
          get().clearUnread(nextMeta.coordinatorTabId);
        }
      } else if (nextMeta.status === "paused") {
        if (prevStatus !== "paused" && outOfView) {
          get().markUnread(
            nextMeta.coordinatorTabId,
            truncateSnippet(nextMeta.pauseReason ?? "Swarm paused"),
          );
        }
      } else if (nextMeta.status === "active") {
        // Paused -> active (resume from a worker tab or remote client): drop the stale "Swarm paused" mark.
        if (prevStatus === "paused") get().clearUnread(nextMeta.coordinatorTabId);
        if (!prevCoordPaused) {
          const coord = nextMeta.members.find((m) => m.role === "coordinator");
          if (coord?.state === "paused" && outOfView) {
            get().markUnread(
              nextMeta.coordinatorTabId,
              truncateSnippet(coord.pauseReason ?? "Coordinator paused"),
            );
          }
        }
      }
    }
    if (needsActivityBackfill) {
      void get().loadSwarmActivity(event.tabId, event.swarmId);
    }
  },

  async setSwarmMemberModel(tabId, memberId, model, thinkingLevel) {
    try {
      const member = await backend.setSwarmMemberModel(tabId, memberId, model, thinkingLevel);
      void get().loadSwarm(tabId);
      return member;
    } catch (err) {
      get().reportError(err);
      return null;
    }
  },

  async removeSwarmMember(tabId, memberId, forceKeepWorktree) {
    try {
      const member = await backend.removeSwarmMember(tabId, memberId, forceKeepWorktree);
      void get().loadSwarm(tabId);
      return member;
    } catch (err) {
      get().reportError(err);
      return null;
    }
  },

  async messageSwarmMember(tabId, memberId, text) {
    try {
      await backend.messageSwarmMember(tabId, memberId, text);
      return true;
    } catch (err) {
      get().reportError(err);
      return false;
    }
  },

  async steerSwarm(tabId, to, text) {
    try {
      await backend.steerSwarm(tabId, to, text);
      return true;
    } catch (err) {
      get().reportError(err);
      return false;
    }
  },

  async pauseSwarm(tabId) {
    try {
      await backend.pauseSwarm(tabId);
      void get().loadSwarm(tabId);
    } catch (err) {
      get().reportError(err);
    }
  },

  async abortSwarmMember(tabId, memberId) {
    try {
      await backend.abortSwarmMember(tabId, memberId);
      void get().loadSwarm(tabId);
    } catch (err) {
      get().reportError(err);
    }
  },

  async unpauseSwarmMember(tabId, memberId) {
    try {
      await backend.unpauseSwarmMember(tabId, memberId);
      void get().loadSwarm(tabId);
    } catch (err) {
      get().reportError(err);
    }
  },

  async stopSwarm(tabId) {
    try {
      const summary = await backend.stopSwarm(tabId);
      void get().loadSwarm(tabId);
      return summary;
    } catch (err) {
      get().reportError(err);
      return null;
    }
  },

  async resumeSwarm(tabId, opts) {
    try {
      const summary = await backend.resumeSwarm(tabId, opts);
      void get().loadSwarm(tabId);
      return summary;
    } catch (err) {
      get().reportError(err);
      return null;
    }
  },
});
