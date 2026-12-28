import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  branchReviewRevision, reviewRange, reviewRevision, sameReviewRange, sameReviewSource,
  type ReviewSource, type ReviewThread,
} from "@omp-ui/core/native-share-review";
import { canEditReview } from "../../store/slices/native-share-review";
import { PreviewSelection, ReviewDiscussion, ReviewDrafts, type InlineReview } from "./ReviewDiscussion";
import { ReviewViewport } from "./ReviewViewport";
import { useShallow } from "zustand/react/shallow";
import { backendFor } from "../../backend";
import { cn } from "../../lib/cn";
import {
  groupExchangeFiles,
  splitDisplayPath,
  summarizeExchanges,
  type ExchangeChangeEntry,
} from "../../lib/exchange-changes";
import { shortBase } from "../../lib/format";
import { collectSpawnChanges } from "../../lib/subagent-changes";
import { diffCounts, parseBranchDiff, type DiffFile, type DiffRow } from "@omp-ui/core/diff-rows";
import { formatDiffCommentAnnotation, type DiffLineComment } from "../../lib/omp-diff";
import { projectKey } from "../../lib/project-key";
import { useBranchDiffStat } from "../../lib/use-branch-diff-stat";
import { findOwner, finishWorktreeTabId, sessionCwd, useStore } from "../../store";
import { BranchChip } from "../BranchChip";
import { DiffViewer } from "../DiffViewer";
import { FileIcon } from "../FileIcon";
import { CommitControl } from "../session-card/CommitControl";
import { useTabPainting } from "../TabPaintingContext";
import {
  Button,
  Chip,
  Empty,
  ICON_STROKE,
  IconButton,
  IconClose,
  IconRefresh,
} from "../ui";

export type DiffPanePosture = "split" | "column" | "sheet";

interface BranchDiffLoad {
  status: "idle" | "loading" | "error" | "loaded";
  message?: string;
  branch?: string | null;
  repoRoot?: string | null;
  isRepo?: boolean;
  files?: DiffFile[];
  mergeBase?: string | null;
  baseRef?: string | null;
}

/** Unified file descriptor shared by Turn and Branch scopes inside DiffPane. */
interface ReviewFile {
  key: string;
  path?: string;
  op?: string;
  renamedFrom?: string;
  binary?: boolean;
  added: number;
  removed: number;
  /** Branch files carry one entry with optional raw patch; Turn files may carry multiple edits. */
  entries: Array<{
    key: string;
    rows: DiffRow[];
    op?: string;
    patch?: string;
    source?: ReviewSource;
    revision?: string;
  }>;
}

function turnSource(entry: ExchangeChangeEntry): ReviewSource | undefined {
  if (!entry.toolCallId || entry.fileIndex === undefined) return undefined;
  return { kind: "turn", toolCallId: entry.toolCallId, spawnId: entry.spawnId ?? null, fileIndex: entry.fileIndex };
}


function matches(entry: ReviewFile["entries"][number], thread: ReviewThread): boolean {
  const { anchor } = thread;
  if (!entry.source || !entry.revision || entry.revision !== anchor.revision || anchor.status !== "current") return false;
  try {
    const { range } = reviewRange(entry.rows, entry.source, entry.revision, anchor.side, anchor.firstRow, anchor.lastRow);
    return sameReviewRange(range, anchor);
  } catch {
    return false;
  }
}

const NO_ITEMS: never[] = [];
const SIDEBAR_AUTO_HIDE_PX = 720;

/* ------------------------------------------------------------------- icons */

function IconSidebar() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className="size-3.5" {...ICON_STROKE}>
      <rect x="2.2" y="2.8" width="11.6" height="10.4" rx="1.4" />
      <path d="M6 2.8v10.4" />
    </svg>
  );
}

function IconFullscreen({ active }: { active: boolean }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className="size-3.5" {...ICON_STROKE}>
      {active ? (
        <>
          <path d="M6.2 3v3.2H3M9.8 3v3.2H13M6.2 13V9.8H3M9.8 13V9.8H13" />
        </>
      ) : (
        <>
          <path d="M3 6.2V3h3.2M13 6.2V3H9.8M3 9.8V13h3.2M13 9.8V13H9.8" />
        </>
      )}
    </svg>
  );
}

function IconUnified() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className="size-3.5" {...ICON_STROKE}>
      <path d="M2.5 4h11M2.5 8h11M2.5 12h11" />
    </svg>
  );
}

function IconSplit() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className="size-3.5" {...ICON_STROKE}>
      <path d="M2.5 4h4.6M8.9 4h4.6M2.5 8h4.6M8.9 8h4.6M2.5 12h4.6M8.9 12h4.6" />
    </svg>
  );
}

function IconWrap() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className="size-3.5" {...ICON_STROKE}>
      <path d="M2.5 4h11M2.5 8h8.5a2 2 0 0 1 0 4H8.5" />
      <path d="M10.2 10.3L8.5 12l1.7 1.7M2.5 12h3.5" />
    </svg>
  );
}

function IconChevronLeft() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className="size-3" {...ICON_STROKE}>
      <path d="M10 3.5L5.5 8 10 12.5" />
    </svg>
  );
}

function IconChevronRight() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className="size-3" {...ICON_STROKE}>
      <path d="M6 3.5L10.5 8 6 12.5" />
    </svg>
  );
}

function IconCheckTiny() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className="size-2.5" {...ICON_STROKE}>
      <path d="M3.5 8.5l3 3 6-6.5" />
    </svg>
  );
}

function statusBadge(file: Pick<ReviewFile, "op" | "renamedFrom">): { letter: string; className: string; title: string } {
  if (file.renamedFrom !== undefined) {
    return { letter: "R", className: "text-iris", title: `Renamed from ${file.renamedFrom}` };
  }
  if (file.op === "create") {
    return { letter: "A", className: "text-signal", title: "Added" };
  }
  if (file.op === "delete") {
    return { letter: "D", className: "text-rose", title: "Deleted" };
  }
  return { letter: "M", className: "text-copper", title: "Modified" };
}

/**
 * Antigravity-inspired Diff Review split pane (#1430):
 * - Resizable split beside the transcript, fullscreen column, or compact bottom sheet
 * - Scope switcher: Turn (grouped tool edits per exchange) vs Branch (git working-tree diff)
 * - Collapsible file list sidebar with svgl.app icons, status badges, filter, and viewed checkmarks
 * - Reworked DiffViewer cards with dual line numbers, wrap, unified/split, expandable context gaps,
 *   and inline line/range comments queued straight into the composer.
 */
export function DiffPane({ tabId, posture }: { tabId: string; posture: DiffPanePosture }) {
  const diffPane = useStore((s) => s.rpc[tabId]?.diffPane);
  const items = useStore((s) => s.rpc[tabId]?.items ?? NO_ITEMS);
  const closeDiffPane = useStore((s) => s.closeDiffPane);
  const setDiffPaneFullscreen = useStore((s) => s.setDiffPaneFullscreen);
  const setDiffPaneScope = useStore((s) => s.setDiffPaneScope);
  const selectDiffPaneFile = useStore((s) => s.selectDiffPaneFile);
  const toggleDiffPaneViewed = useStore((s) => s.toggleDiffPaneViewed);
  const openEditorPane = useStore((s) => s.openEditorPane);
  const queueComposerAnnotations = useStore((s) => s.queueComposerAnnotations);
  const layout = useStore((s) => s.diffViewLayout);
  const setLayout = useStore((s) => s.setDiffViewLayout);
  const wrap = useStore((s) => s.diffViewWrap);
  const setWrap = useStore((s) => s.setDiffViewWrap);

  const { cwd, base, instanceId, chat, finishTabId } = useStore(
    useShallow((s) => {
      const owner = findOwner(s.state, tabId);
      const rec = owner?.record;
      return {
        cwd: sessionCwd(rec),
        base: rec?.worktree?.base ?? null,
        instanceId: owner?.instanceId ?? null,
        chat: rec?.chat === true,
        finishTabId: finishWorktreeTabId(rec, tabId),
      };
    }),
  );
  const projKey = cwd === undefined ? undefined : projectKey(instanceId, cwd);
  const currentBranch = useStore((s) => (projKey ? s.branches[projKey]?.current : undefined));
  const isRepo = useStore((s) => projKey !== undefined && s.branches[projKey]?.repoRoot != null);
  const branchDiffRevision = useStore((s) => (projKey ? (s.branchDiffRevision[projKey] ?? 0) : 0));
  const refreshBranchDiff = useStore((s) => s.refreshBranchDiff);
  const painting = useTabPainting();
  const stat = useBranchDiffStat(tabId, painting);
  const snapshot = useStore((s) => s.reviewsByTab[tabId]);
  const reviewUnavailable = useStore((s) => s.reviewUnavailable[tabId]);
  const editable = useStore((s) => canEditReview(s, tabId));
  const shared = !!snapshot;
  const hasDrafts = useStore((s) => {
    const drafts = s.reviewLocalByTab[tabId]?.drafts;
    return !!drafts && Object.keys(drafts).length > 0;
  });
  const watchReview = useStore((s) => s.watchReview);
  const [listOpen, setListOpen] = useState(() => !!useStore.getState().reviewLocalByTab[tabId]?.messageIds.length);
  const [jumpId, setJumpId] = useState<string | null>(null);
  const [reviewError, setReviewError] = useState("");
  const refreshReview = useCallback(() => {
    setReviewError("");
    void useStore.getState().refreshReview(tabId).catch(() => setReviewError("Could not refresh review. Try again."));
  }, [tabId]);
  useEffect(() => {
    if (!painting || chat) return;
    return watchReview(tabId);
  }, [painting, chat, watchReview, tabId]);

  const scope = chat ? "turn" : (diffPane?.scope ?? "branch");
  const anchorId = diffPane?.anchorId ?? null;
  const selectedPath = diffPane?.selectedPath ?? null;
  const focusNonce = diffPane?.focusNonce ?? 0;
  const fullscreen = diffPane?.fullscreen === true;
  const viewedSet = useMemo(() => new Set(diffPane?.viewedPaths ?? []), [diffPane?.viewedPaths]);

  // Responsive sidebar posture: open by default on wide panes, collapsed on narrow panes/sheets.
  const containerRef = useRef<HTMLDivElement>(null);
  const [narrowPane, setNarrowPane] = useState(posture === "sheet");
  const [sidebarManual, setSidebarManual] = useState<boolean | null>(null);
  useEffect(() => {
    if (posture === "sheet") {
      setNarrowPane(true);
      return;
    }
    const el = containerRef.current;
    if (el === null || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      setNarrowPane(el.clientWidth > 0 && el.clientWidth < SIDEBAR_AUTO_HIDE_PX);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [posture]);

  // Turn scope data: exchanges with diff-bearing tool cards — including each
  // spawned agent's own edits (#1653), so the file list, per-file counts, and
  // Review payload match the transcript receipt exactly.
  const subagentItems = useStore((s) => s.rpc[tabId]?.subagentItems);
  const exchangesMap = useMemo(
    () => summarizeExchanges(items, collectSpawnChanges(items, (id) => subagentItems?.[id], tabId)),
    [items, subagentItems],
  );
  const exchangesList = useMemo(() => [...exchangesMap.values()], [exchangesMap]);
  const activeExchangeIdx = useMemo(() => {
    if (exchangesList.length === 0) return -1;
    if (anchorId !== null) {
      const idx = exchangesList.findIndex((ex) => ex.anchorId === anchorId);
      if (idx !== -1) return idx;
    }
    return exchangesList.length - 1;
  }, [exchangesList, anchorId]);
  const activeExchange = activeExchangeIdx >= 0 ? exchangesList[activeExchangeIdx] : undefined;

  const turnFiles = useMemo<ReviewFile[]>(() => {
    if (!activeExchange) return [];
    return groupExchangeFiles(activeExchange).map((group) => ({
      key: group.key,
      path: group.path,
      op: group.op,
      added: group.added,
      removed: group.removed,
      entries: group.entries.map((entry: ExchangeChangeEntry) => ({
        key: entry.itemId,
        rows: entry.rows,
        op: entry.op,
        source: turnSource(entry),
        revision: shared && entry.toolCallId ? reviewRevision(entry.rows, entry.op, null) : undefined,
      })),
    }));
  }, [activeExchange, shared]);

  // Branch scope data: git working-tree diff.
  const isGuest = useStore((s) => s.state?.guestSession != null);
  const guestDiffRevision = useStore((s) => s.guestDiffRevision[tabId] ?? 0);
  const [branchLoad, setBranchLoad] = useState<BranchDiffLoad>({ status: "idle" });
  const requestIdRef = useRef(0);
  const refreshBranch = useCallback(async () => {
    const requestId = ++requestIdRef.current;
    if (!isGuest && !cwd) {
      setBranchLoad({ status: "loaded", repoRoot: null, isRepo: false, branch: null, files: [], mergeBase: null });
      return;
    }
    setBranchLoad((prev) => (prev.status === "loaded" ? prev : { status: "loading" }));
    try {
      const branch = isGuest
        ? await backendFor(null).nativeShareDiff(tabId)
        : await backendFor(instanceId).getBranchDiff(cwd!, base);
      if (requestId !== requestIdRef.current) return;
      const branchIsRepo = "isRepo" in branch ? branch.isRepo : branch.repoRoot !== null;
      setBranchLoad({
        status: "loaded",
        branch: branch.branch,
        repoRoot: "repoRoot" in branch && typeof branch.repoRoot === "string" ? branch.repoRoot : null,
        isRepo: branchIsRepo,
        mergeBase: branch.mergeBase,
        baseRef: branch.baseRef,
        files: parseBranchDiff(branch.diff, branch.untracked),
      });
    } catch (err) {
      if (requestId !== requestIdRef.current) return;
      setBranchLoad({ status: "error", message: err instanceof Error ? err.message : String(err) });
    }
  }, [isGuest, tabId, cwd, base, instanceId]);

  useEffect(() => {
    void refreshBranch();
  }, [refreshBranch, currentBranch, branchDiffRevision, guestDiffRevision]);

  const branchFiles = useMemo<ReviewFile[]>(() => {
    return (branchLoad.files ?? []).map((f) => {
      const counts = diffCounts(f.rows);
      return {
        key: f.path,
        path: f.path,
        op: f.op,
        renamedFrom: f.renamedFrom,
        binary: f.binary,
        added: counts.added,
        removed: counts.removed,
        entries: [{
          key: f.path, rows: f.rows, op: f.op, patch: f.patch,
          source: { kind: "branch" as const, path: f.path },
          revision: shared ? branchReviewRevision(f, {
            branch: branchLoad.branch ?? null,
            mergeBase: branchLoad.mergeBase ?? null,
            baseRef: branchLoad.baseRef ?? null,
          }) : undefined,
        }],
      };
    });
  }, [branchLoad, shared]);

  const review = useMemo(() => {
    if (!snapshot) return null;
    const byEntry = new Map<ReviewFile["entries"][number], InlineReview>();
    const locations = new Map<string, { key: string; anchorId?: string }>();
    const mismatches: string[] = [];
    for (const files of [branchFiles, turnFiles]) {
      for (const file of files) {
        for (const entry of file.entries) {
          const { source, revision } = entry;
          if (!source || !revision) continue;
          const threads: ReviewThread[] = [];
          byEntry.set(entry, { tabId, epoch: snapshot.epoch, editable, source, revision, threads });
          for (const thread of snapshot.threads) {
            const { anchor } = thread;
            // A child can occur under more than one host task card. One
            // discussion still has only one inline home in this exchange.
            if (locations.has(thread.id) || !sameReviewSource(source, anchor.source)) continue;
            if (matches(entry, thread)) {
              threads.push(thread);
              locations.set(thread.id, { key: file.key, anchorId: source.kind === "turn" ? activeExchange?.anchorId : undefined });
            } else if (anchor.status === "current" || (anchor.status === "outdated" && revision === anchor.revision)) {
              mismatches.push(`${source.kind}:${thread.id}:${anchor.status}`);
            }
          }
        }
      }
    }
    if (branchLoad.status === "loaded") {
      for (const { id, anchor } of snapshot.threads) {
        const { source } = anchor;
        if (anchor.status === "current" && source.kind === "branch" && !branchFiles.some((file) => file.key === source.path)) {
          mismatches.push(`branch:${id}:current`);
        }
      }
    }
    // Historical turns need not be the currently displayed exchange.
    for (const thread of snapshot.threads) {
      const { anchor } = thread;
      if (anchor.status !== "current" || anchor.source.kind !== "turn" || locations.has(thread.id)) continue;
      for (const exchange of exchangesList) {
        if (exchange === activeExchange) continue;
        const entry = exchange.entries.find((candidate) => {
          const source = turnSource(candidate);
          return source && sameReviewSource(source, anchor.source);
        });
        if (entry && matches({
          key: entry.itemId, rows: entry.rows, source: turnSource(entry),
          revision: reviewRevision(entry.rows, entry.op, null),
        }, thread)) {
          locations.set(thread.id, { key: entry.path ?? "diff", anchorId: exchange.anchorId });
          break;
        }
      }
    }
    return { byEntry, locations, mismatches };
  }, [snapshot, branchLoad.status, branchFiles, turnFiles, tabId, editable, activeExchange, exchangesList]);

  const lastMismatch = useRef(new Set<string>());
  useEffect(() => {
    if (!painting) return;
    const mismatches = review?.mismatches ?? [];
    const fresh = mismatches.filter((key) => !lastMismatch.current.has(key));
    lastMismatch.current = new Set(mismatches);
    if (fresh.some((key) => key.startsWith("branch:"))) void refreshBranch();
    // Re-read the authoritative historical source; never replace transcript items.
    if (fresh.some((key) => key.startsWith("turn:"))) refreshReview();
  }, [painting, review, refreshBranch, refreshReview]);

  const files = scope === "turn" ? turnFiles : branchFiles;
  // Auto-hide the file sidebar for single-file diffs or narrow panes so the
  // code gets full width; users can still toggle it open anytime.
  const sidebarOpen = sidebarManual ?? (!narrowPane && files.length > 1);
  const [filter, setFilter] = useState("");
  const visibleFiles = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return files;
    return files.filter((f) => (f.path ?? f.key).toLowerCase().includes(q));
  }, [files, filter]);

  const totals = useMemo(
    () =>
      files.reduce(
        (acc, f) => ({ added: acc.added + f.added, removed: acc.removed + f.removed }),
        { added: 0, removed: 0 },
      ),
    [files],
  );
  const viewedCount = useMemo(
    () => files.filter((f) => viewedSet.has(f.key)).length,
    [files, viewedSet],
  );

  // Per-file open/collapsed state: every file starts expanded so scrolling reads like a review wall.
  const [collapsedKeys, setCollapsedKeys] = useState<ReadonlySet<string>>(new Set());
  const expandableFiles = useMemo(
    () => visibleFiles.filter((f) => f.entries.some((e) => e.rows.length > 0)),
    [visibleFiles],
  );
  const allCollapsed =
    expandableFiles.length > 0 && expandableFiles.every((f) => collapsedKeys.has(f.key));

  // Scroll to selected file whenever focusNonce advances.
  const canvasRef = useRef<HTMLDivElement>(null);
  const lastHandledNonce = useRef(0);
  useEffect(() => {
    if (!jumpId) return;
    const row = Array.from(canvasRef.current?.querySelectorAll<HTMLElement>("[data-review-thread]") ?? [])
      .find((node) => node.dataset.reviewThread === jumpId);
    row?.scrollIntoView?.({ block: "center" });
    setJumpId(null);
  }, [jumpId]);
  useEffect(() => {
    if (selectedPath === null || focusNonce === lastHandledNonce.current) return;
    lastHandledNonce.current = focusNonce;
    setCollapsedKeys((prev) => {
      if (!prev.has(selectedPath)) return prev;
      const next = new Set(prev);
      next.delete(selectedPath);
      return next;
    });
    const host = canvasRef.current;
    if (!host) return;
    const target = Array.from(host.querySelectorAll<HTMLElement>("[data-diff-file-key]")).find(
      (el) => el.dataset.diffFileKey === selectedPath,
    );
    if (target && typeof target.scrollIntoView === "function") {
      target.scrollIntoView({ block: "start", behavior: "smooth" });
    }
  }, [selectedPath, focusNonce, scope, files.length]);

  const handleToggleViewed = useCallback(
    (key: string) => {
      const willBeViewed = !viewedSet.has(key);
      toggleDiffPaneViewed(tabId, key);
      // Checking a file off as viewed folds it away cleanly; unchecking reopens it.
      setCollapsedKeys((prev) => {
        const next = new Set(prev);
        if (willBeViewed) next.add(key);
        else next.delete(key);
        return next;
      });
    },
    [tabId, toggleDiffPaneViewed, viewedSet],
  );

  const handleAddComment = useCallback(
    (comment: DiffLineComment) => {
      queueComposerAnnotations(tabId, [formatDiffCommentAnnotation(comment)]);
    },
    [queueComposerAnnotations, tabId],
  );

  const makeContextLoader = useCallback(
    (filePath: string | undefined, op: string | undefined) => {
      if (!filePath || op === "delete") return undefined;
      if (isGuest) {
        return async (startLine: number, endLine: number): Promise<string[] | null> => {
          const res = await backendFor(null).nativeShareDiffFileLines(tabId, filePath, startLine, endLine);
          return res ? res.lines : null;
        };
      }
      if (!cwd) return undefined;
      return async (startLine: number, endLine: number): Promise<string[] | null> => {
        const res = await backendFor(instanceId).getBranchFileLines(cwd, filePath, startLine, endLine);
        return res ? res.lines : null;
      };
    },
    [isGuest, tabId, cwd, instanceId],
  );

  const diffBase = base ?? (branchLoad.baseRef ?? null);

  return (
    <div ref={containerRef} className="flex min-h-0 flex-1 flex-col bg-surface">
      {/* Top toolbar */}
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-raised px-2.5 py-1.5">
        {files.length > 0 && (
          <IconButton
            label={sidebarOpen ? "Hide file list" : "Show file list"}
            pressed={sidebarOpen}
            onClick={() => setSidebarManual(!sidebarOpen)}
          >
            <IconSidebar />
          </IconButton>
        )}

        {/* Scope switcher: Turn vs Branch (chats stay on Turn scope) */}
        <div
          role="group"
          aria-label="Diff scope"
          className="inline-flex items-center rounded-md border border-line bg-sunken p-0.5 text-xs"
        >
          <button
            type="button"
            aria-pressed={scope === "turn"}
            onClick={() => setDiffPaneScope(tabId, "turn")}
            className={cn(
              "rounded px-2 py-0.5 font-medium transition-colors",
              scope === "turn" ? "bg-hover text-ink" : "text-ink-dim hover:text-ink",
            )}
          >
            <span>Turn</span>
            {turnFiles.length > 0 && (
              <span className="ml-1 font-mono text-[11px] tabular-nums text-ink-faint">
                {turnFiles.length}
              </span>
            )}
          </button>
          {!chat && (
            <button
              type="button"
              aria-pressed={scope === "branch"}
              onClick={() => setDiffPaneScope(tabId, "branch")}
              className={cn(
                "rounded px-2 py-0.5 font-medium transition-colors",
                scope === "branch" ? "bg-hover text-ink" : "text-ink-dim hover:text-ink",
              )}
            >
              <span>Branch</span>
              {branchFiles.length > 0 && (
                <span className="ml-1 font-mono text-[11px] tabular-nums text-ink-faint">
                  {branchFiles.length}
                </span>
              )}
            </button>
          )}
        </div>

        {reviewUnavailable && (
          <span role="alert" className="flex items-center gap-1 text-xs text-ink-dim">
            Review unavailable
            <IconButton label="Retry review" onClick={refreshReview}><IconRefresh /></IconButton>
          </span>
        )}
        {snapshot && <>
          <button type="button" className="rounded px-2 py-1 text-xs font-medium text-ink hover:bg-hover aria-expanded:bg-iris-wash"
            aria-expanded={listOpen} onClick={() => setListOpen(!listOpen)}>
            Review ({snapshot.threads.filter((thread) => !thread.resolved).length})
          </button>
          {hasDrafts && !listOpen && (
            <Button size="xs" variant="ghost" onClick={() => setListOpen(true)}>Private drafts</Button>
          )}
          {editable && <PreviewSelection tabId={tabId} split={posture === "split"} />}
        </>}

        {/* Turn pager when multiple exchanges edited files */}
        {scope === "turn" && exchangesList.length > 1 && (
          <div className="flex items-center gap-0.5 text-xs tabular-nums text-ink-dim">
            <IconButton
              label="Previous turn with edits"
              disabled={activeExchangeIdx <= 0}
              onClick={() => {
                const prev = exchangesList[activeExchangeIdx - 1];
                if (prev) setDiffPaneScope(tabId, "turn", prev.anchorId);
              }}
            >
              <IconChevronLeft />
            </IconButton>
            <span className="px-1 font-mono text-[11px]">
              {`${activeExchangeIdx + 1}/${exchangesList.length}`}
            </span>
            <IconButton
              label="Next turn with edits"
              disabled={activeExchangeIdx >= exchangesList.length - 1}
              onClick={() => {
                const next = exchangesList[activeExchangeIdx + 1];
                if (next) setDiffPaneScope(tabId, "turn", next.anchorId);
              }}
            >
              <IconChevronRight />
            </IconButton>
          </div>
        )}

        {/* Branch metadata + refresh */}
        {scope === "branch" && branchLoad.status === "loaded" && branchLoad.isRepo && (
          <div className="flex min-w-0 items-center gap-1">
            {branchLoad.mergeBase != null && diffBase !== null && (
              <Chip mono title={branchLoad.mergeBase}>
                {`since ${shortBase(diffBase)}`}
              </Chip>
            )}
            {/* Bumps the revision, so the uncommitted count re-reads with the diff. */}
            <IconButton
              label="Refresh branch diff"
              onClick={() => {
                if (shared) refreshReview();
                if (isGuest) void refreshBranch();
                else if (cwd !== undefined) refreshBranchDiff(cwd, instanceId);
              }}
            >
              <IconRefresh />
            </IconButton>
          </div>
        )}

        <div className="flex-1" />

        {/* Totals & viewed progress */}
        {files.length > 0 && (
          <div className="hidden items-center gap-2 text-xs tabular-nums sm:flex">
            <span className="font-mono">
              <span className="text-signal">+{totals.added}</span>{" "}
              <span className="text-rose">−{totals.removed}</span>
            </span>
            {viewedCount > 0 && (
              <span className="rounded bg-signal-wash px-1.5 py-0.5 text-[11px] text-signal">
                {`${viewedCount}/${files.length} viewed`}
              </span>
            )}
          </div>
        )}

        {/* Global diff controls */}
        {expandableFiles.length > 1 && (
          <Button
            size="xs"
            variant="ghost"
            onClick={() =>
              setCollapsedKeys(allCollapsed ? new Set() : new Set(expandableFiles.map((f) => f.key)))
            }
          >
            {allCollapsed ? "Expand all" : "Collapse all"}
          </Button>
        )}
        <span className="flex shrink-0 items-center gap-0.5" role="group" aria-label="Diff view mode">
          <IconButton label="Wrap lines" pressed={wrap} onClick={() => setWrap(!wrap)}>
            <IconWrap />
          </IconButton>
          <IconButton
            label="Unified view"
            pressed={layout === "unified"}
            onClick={() => setLayout("unified")}
          >
            <IconUnified />
          </IconButton>
          <IconButton
            label="Split view"
            pressed={layout === "split"}
            onClick={() => setLayout("split")}
          >
            <IconSplit />
          </IconButton>
        </span>

        {posture !== "sheet" && (
          <IconButton
            label={fullscreen ? "Restore split view" : "Expand to full column"}
            pressed={fullscreen}
            onClick={() => setDiffPaneFullscreen(tabId, !fullscreen)}
          >
            <IconFullscreen active={fullscreen} />
          </IconButton>
        )}
        <IconButton label="Close diff pane" onClick={() => closeDiffPane(tabId)}>
          <IconClose />
        </IconButton>
      </div>

      {snapshot && listOpen && (
        <section aria-label="Review discussions" className="max-h-[45%] shrink-0 overflow-y-auto border-b border-line bg-surface text-xs [container-type:inline-size]">
          <div className="flex items-center justify-between gap-2 px-3 py-1 text-ink-dim">
            <span>{snapshot.threads.length ? "All discussions" : "No discussions yet."}</span>
            <IconButton label="Refresh review" onClick={refreshReview}><IconRefresh /></IconButton>
          </div>
          {reviewError && <p className="px-3 text-rose" role="alert">{reviewError}</p>}
          <ReviewDrafts tabId={tabId} />
          {snapshot.threads.map((thread) => {
            const target = review?.locations.get(thread.id);
            return <ReviewDiscussion key={thread.id} tabId={tabId} editable={editable} thread={thread}
              jump={target && (() => {
                setFilter("");
                setDiffPaneScope(tabId, thread.anchor.source.kind, target.anchorId);
                setCollapsedKeys((prev) => {
                  const next = new Set(prev);
                  next.delete(target.key);
                  return next;
                });
                setListOpen(false);
                setJumpId(thread.id);
              })}
            />;
          })}
        </section>
      )}

      {/* The checkout itself, in either scope: its branch, and Commit. Aligned
          to the top so an open branch menu grows down without moving Commit.
          The branch row asks for the branch, so it mounts before a repo is known. */}
      {!chat && (isGuest ? branchLoad.status === "loaded" && branchLoad.isRepo === true : cwd !== undefined) && (
        <div
          data-diff-checkout=""
          className={cn(
            "shrink-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-2 border-b border-line bg-raised px-1.5 py-1",
            isGuest || isRepo ? "grid" : "hidden",
          )}
        >
          {isGuest ? (
            <span className="truncate px-1.5 py-0.5 font-mono text-xs text-ink-2">
              {branchLoad.status === "loaded" && branchLoad.branch ? branchLoad.branch : "Read-only diff"}
            </span>
          ) : (
            <>
              <BranchChip
                tabId={tabId}
                projectCwd={cwd}
                instanceId={instanceId}
                finishTabId={finishTabId}
                placement="flow"
                triggerVariant="row"
                density={posture === "sheet" ? "touch" : "desktop"}
              />
              <CommitControl tabId={tabId} uncommittedFiles={stat?.uncommittedFiles ?? null} variant="button" />
            </>
          )}
        </div>
      )}

      {/* Main content area */}
      <div className="flex min-h-0 flex-1">
        {/* File list sidebar */}
        {sidebarOpen && files.length > 0 && (
          <aside
            aria-label="Changed files"
            className="flex w-52 shrink-0 flex-col border-r border-line bg-sunken/70"
          >
            <div className="border-b border-line-soft p-2">
              <div className="relative flex items-center">
                <input
                  type="text"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                  placeholder="Filter files…"
                  aria-label="Filter changed files"
                  className="w-full rounded-md border border-line bg-surface px-2 py-1 pr-6 text-xs text-ink placeholder:text-ink-faint focus:border-ink-mid"
                />
                {filter !== "" && (
                  <button
                    type="button"
                    aria-label="Clear filter"
                    onClick={() => setFilter("")}
                    className="absolute right-1.5 text-xs text-ink-faint hover:text-ink"
                  >
                    ×
                  </button>
                )}
              </div>
            </div>
            <ul className="min-h-0 flex-1 overflow-y-auto py-1">
              {visibleFiles.map((file) => {
                const { base: name, dir, full } = splitDisplayPath(file.path ?? file.key, cwd);
                const badge = statusBadge(file);
                const active = selectedPath === file.key;
                const viewed = viewedSet.has(file.key);
                return (
                  <li key={file.key} className="px-1.5 py-0.5">
                    <div
                      className={cn(
                        "flex items-center gap-1.5 rounded-md px-1.5 py-1 text-xs transition-colors",
                        active ? "bg-hover text-ink" : "text-ink-mid hover:bg-hover/60 hover:text-ink",
                        viewed && "opacity-65",
                      )}
                    >
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={viewed}
                        aria-label={`Mark ${name} as viewed`}
                        onClick={() => handleToggleViewed(file.key)}
                        className={cn(
                          "flex size-3.5 shrink-0 items-center justify-center rounded-sm border transition-colors",
                          viewed
                            ? "border-signal bg-signal text-void"
                            : "border-line-strong bg-surface hover:border-ink-dim",
                        )}
                      >
                        {viewed && <IconCheckTiny />}
                      </button>
                      <button
                        type="button"
                        title={full}
                        onClick={() => selectDiffPaneFile(tabId, file.key)}
                        className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                      >
                        <FileIcon path={file.path} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium text-ink">{name}</span>
                          {dir !== "" && (
                            <span className="block truncate text-[11px] text-ink-faint">{dir}</span>
                          )}
                        </span>
                        <span
                          className={cn("shrink-0 font-mono text-[10px] font-semibold", badge.className)}
                          title={badge.title}
                        >
                          {badge.letter}
                        </span>
                        <span className="shrink-0 font-mono text-[11px] tabular-nums">
                          {file.added > 0 && <span className="text-signal">+{file.added}</span>}
                          {file.added > 0 && file.removed > 0 && " "}
                          {file.removed > 0 && <span className="text-rose">−{file.removed}</span>}
                        </span>
                      </button>
                    </div>
                  </li>
                );
              })}
              {visibleFiles.length === 0 && (
                <li className="px-3 py-4 text-center text-xs text-ink-faint">No matching files</li>
              )}
            </ul>
          </aside>
        )}

        {/* Diff canvas */}
        <ReviewViewport canvas={canvasRef} snapshot={snapshot}>
          {scope === "branch" && (branchLoad.status === "idle" || branchLoad.status === "loading") ? (
            <Empty title="Reading branch…" hint="Gathering the working-tree diff." />
          ) : scope === "branch" && branchLoad.status === "error" ? (
            <Empty
              title="Could not read the diff"
              hint={branchLoad.message}
              action={
                <Button size="xs" onClick={() => void refreshBranch()}>
                  Retry
                </Button>
              }
            />
          ) : scope === "branch" && !branchLoad.isRepo ? (
            <Empty
              title="No git repository"
              hint="This project isn't inside a git repo, so there's no branch diff to display."
            />
          ) : files.length === 0 ? (
            scope === "turn" ? (
              <Empty
                title="No file edits in this session yet"
                hint="Edited files from each exchange appear here. Switch to Branch to inspect working-tree changes."
                action={
                  <Button size="xs" onClick={() => setDiffPaneScope(tabId, "branch")}>
                    View branch diff
                  </Button>
                }
              />
            ) : (
              <Empty
                title="Working tree clean"
                hint={
                  branchLoad.mergeBase != null && diffBase !== null
                    ? `No changes on ${branchLoad.branch ?? "this branch"} since ${shortBase(diffBase)}.`
                    : `No changes on ${branchLoad.branch ?? "this branch"} since HEAD.`
                }
              />
            )
          ) : visibleFiles.length === 0 ? (
            <Empty
              title="No matching files"
              hint={`No changed files match “${filter}”.`}
              action={
                <Button size="xs" onClick={() => setFilter("")}>
                  Clear filter
                </Button>
              }
            />
          ) : (
            <div className="space-y-3">
              {visibleFiles.map((file) => {
                const { base: name, dir } = splitDisplayPath(file.path ?? file.key, cwd);
                const relDisplay = dir !== "" ? `${dir}/${name}` : name;
                const open = !collapsedKeys.has(file.key);
                const viewed = viewedSet.has(file.key);
                const setFileOpen = (nextOpen: boolean) =>
                  setCollapsedKeys((prev) => {
                    const next = new Set(prev);
                    if (nextOpen) next.delete(file.key);
                    else next.add(file.key);
                    return next;
                  });
                const onLoadContext = makeContextLoader(file.path, file.op);
                const onOpenFile =
                  file.path && file.op !== "delete" && !file.binary
                    ? () => openEditorPane(tabId, { path: file.path })
                    : undefined;

                if (file.entries.length === 1) {
                  const entry = file.entries[0]!;
                  return (
                    <div key={file.key} data-diff-file-key={file.key}>
                      <DiffViewer
                        rows={entry.rows}
                        path={file.path}
                        displayPath={relDisplay}
                        op={file.op}
                        patch={entry.patch}
                        renamedFrom={file.renamedFrom}
                        binary={file.binary}
                        open={open}
                        onOpenChange={setFileOpen}
                        viewed={viewed}
                        onViewedChange={() => handleToggleViewed(file.key)}
                        onOpenFile={onOpenFile}
                        openFileLabel={isGuest ? "View" : undefined}
                        onLoadContext={onLoadContext}
                        onAddComment={isGuest ? undefined : handleAddComment}
                        review={review?.byEntry.get(entry)}
                        headerVariant="review"
                        stickyHeader
                      />
                    </div>
                  );
                }

                // Multiple tool edits to the same file in one exchange: group under one file block.
                return (
                  <div
                    key={file.key}
                    data-diff-file-key={file.key}
                    className="space-y-2 rounded-lg border border-line bg-sunken/50 p-2"
                  >
                    <div className="flex items-center justify-between gap-2 px-1">
                      <div className="flex min-w-0 items-center gap-2 font-mono text-xs">
                        <FileIcon path={file.path} />
                        <span className="shrink-0 font-semibold text-ink">{name}</span>
                        {dir !== "" && <span className="min-w-0 truncate text-ink-faint">{dir}</span>}
                        <Chip>{`${file.entries.length} edits`}</Chip>
                      </div>
                      <div className="flex shrink-0 items-center gap-2 font-mono text-xs tabular-nums">
                        <span>
                          <span className="text-signal">+{file.added}</span>{" "}
                          <span className="text-rose">−{file.removed}</span>
                        </span>
                        {onOpenFile !== undefined && (
                          <Button size="xs" variant="ghost" onClick={onOpenFile}>
                            {isGuest ? "View" : "Edit"}
                          </Button>
                        )}
                        <Button size="xs" variant="ghost" onClick={() => handleToggleViewed(file.key)}>
                          {viewed ? "Viewed ✓" : "Mark viewed"}
                        </Button>
                      </div>
                    </div>
                    {file.entries.map((entry, idx) => (
                      <DiffViewer
                        key={entry.key}
                        rows={entry.rows}
                        path={file.path}
                        displayPath={`${relDisplay} (edit ${idx + 1}/${file.entries.length})`}
                        op={entry.op}
                        open={open}
                        onOpenChange={setFileOpen}
                        onLoadContext={onLoadContext}
                        onAddComment={isGuest ? undefined : handleAddComment}
                        review={review?.byEntry.get(entry)}
                        headerVariant="review"
                      />
                    ))}
                  </div>
                );
              })}
            </div>
          )}
        </ReviewViewport>
      </div>
    </div>
  );
}
