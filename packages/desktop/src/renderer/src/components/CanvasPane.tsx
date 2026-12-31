import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent as ReactClipboardEvent, type MutableRefObject } from "react";
import { canvasToolName, type CanvasScope } from "@omp-ui/core/canvas-tools";
import { effectiveGuestViewRole, GUEST_MAX_ATTACHMENT_BYTES } from "@omp-ui/core/native-share";
import { SHARED_SKETCH_MAX_POINTS, type SharedSketchSummary } from "@omp-ui/core/native-share-sketches";

const EMPTY_SHARED_LIST: readonly SharedSketchSummary[] = [];
import type { SketchDoc, SketchOp } from "@omp-ui/core/sketch";
import type { ImageAttachment } from "@omp-ui/core/types";
import { backend, displayMessage } from "../backend";
import { useAndroidBack } from "../lib/android-back";
import { clipboardImageFiles, hasClipboardImage, readImageFiles } from "../lib/clipboard-image";
import { cn } from "../lib/cn";
import { nativeShareEligibility } from "../lib/native-share-eligibility";
import { CANVAS_PANE_MIN_WIDTH, canvasPaneDefaultWidth } from "../lib/panel-layout";
import { useViewportWidth } from "../lib/responsive";
import { exportSketch, exportSketchPng, loadSketchBase } from "../lib/sketch-image";
import { createLiveSender } from "../lib/sketch-live";
import { useStore } from "../store";
import {
  isUntouchedBlank,
  PRIVATE_CANVAS_MAX_PER_SESSION,
  privatePasteRoom,
  type CanvasPasteImage,
  type CanvasRef,
  type PrivateSheet,
} from "../store/slices/shared-sketches";
import { CanvasSwitcher, privateSheetDisplayName, sharedSheetDisplayName, soloSheetDisplayName } from "./CanvasSwitcher";
import { AgentAccessControl, agentAccessLabel } from "./AgentAccessControl";
import { SOLO_SKETCH_MAX_POINTS } from "@omp-ui/core/solo-sketch";
import { SketchSurface, type SketchSurfaceHandle } from "./SketchSurface";
import { useTabPainting } from "./TabPaintingContext";
import { Button, Modal, ResizeHandle, Sheet } from "./ui";

export interface CanvasPaneProps {
  tabId: string;
  /** Layout placement computed by RpcTab. */
  placement: "beside" | "narrow" | "focus";
  /** Split width in px when placement === "beside". */
  splitWidth?: number;
  /** Widest the split may be dragged; absent when the pane has no split. */
  splitMax?: number;
  /** Composer inset CSS value to reserve below when placement === "narrow". */
  composerInset?: string;
  /** Explicit guest draw gate from GuestShell (default false for guests). */
  guestCanDraw?: boolean;
  compact?: boolean;
  /** Temporarily hidden while a blocking dialog, approval, plan review, or subagent view is active. */
  suppressed?: boolean;
}

function hasExternalModal(root: HTMLElement): boolean {
  const modals = document.querySelectorAll('[aria-modal="true"]');
  for (const modal of modals) {
    if (!root.contains(modal)) return true;
  }
  return false;
}

function isEditableElement(node: EventTarget | Element | null): boolean {
  if (!(node instanceof Element)) return false;
  return node.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]') !== null;
}

function pasteCapacityMessage(): string {
  return `This session can have up to ${PRIVATE_CANVAS_MAX_PER_SESSION} private canvases. Paste fewer images or remove a canvas from the switcher.`;
}

/** An agent edit older than this is not replayed when its canvas opens. */
const AGENT_CURSOR_MAX_AGE_MS = 2_000;

interface PreloadedBase {
  base: ImageAttachment;
  element: HTMLImageElement;
}

export function CanvasPane({
  tabId,
  placement,
  splitWidth,
  splitMax,
  composerInset = "var(--transcript-bottom-inset, 0px)",
  guestCanDraw = false,
  compact = false,
  suppressed = false,
}: CanvasPaneProps) {
  const canvas = useStore((s) => s.canvasByTab[tabId]);
  const isGuest = useStore((s) => s.state?.guestSession != null);
  const hideCanvas = useStore((s) => s.hideCanvas);
  const selectedHasPrivateBase = useStore((s) =>
    canvas?.selected?.kind === "private"
      ? (s.privateSheetsByTab[tabId] ?? []).some(
          (sheet) => sheet.id === canvas.selected!.id && sheet.base !== null,
        )
      : false,
  );
  const preloadedRef = useRef<PreloadedBase | null>(null);
  const selectedPrivateBase = useStore((s) =>
    canvas?.selected?.kind === "private"
      ? ((s.privateSheetsByTab[tabId] ?? []).find((sheet) => sheet.id === canvas.selected!.id)?.base ?? null)
      : null,
  );

  useEffect(() => {
    if (!canvas || canvas.layout === "hidden" || canvas.selected?.kind !== "private") {
      preloadedRef.current = null;
      return;
    }
    if (preloadedRef.current && preloadedRef.current.base !== selectedPrivateBase) {
      preloadedRef.current = null;
    }
  }, [canvas, selectedPrivateBase]);

  if (!canvas || canvas.layout === "hidden") return null;

  const selected = canvas.selected;
  const key = selected
    ? `${tabId}:${selected.kind}:${selected.id}${selected.kind === "private" ? (selectedHasPrivateBase ? ":image" : ":blank") : ""}`
    : `${tabId}:empty`;

  return (
    <CanvasPaneBody
      key={key}
      tabId={tabId}
      selected={selected}
      layout={canvas.layout}
      placement={placement}
      splitWidth={splitWidth}
      splitMax={splitMax}
      composerInset={composerInset}
      isGuest={isGuest}
      canDraw={isGuest ? guestCanDraw : true}
      compact={compact}
      suppressed={suppressed}
      preloadedRef={preloadedRef}
      onHide={() => hideCanvas(tabId)}
    />
  );
}

interface CanvasPaneBodyProps {
  tabId: string;
  selected: CanvasRef | null;
  layout: "beside" | "focus";
  placement: "beside" | "narrow" | "focus";
  splitWidth?: number;
  splitMax?: number;
  composerInset: string;
  isGuest: boolean;
  canDraw: boolean;
  compact: boolean;
  suppressed: boolean;
  preloadedRef: MutableRefObject<PreloadedBase | null>;
  onHide: () => void;
}

function CanvasPaneBody({
  tabId,
  selected,
  layout,
  placement,
  splitWidth,
  splitMax,
  composerInset,
  isGuest,
  canDraw,
  compact,
  suppressed,
  preloadedRef,
  onHide,
}: CanvasPaneBodyProps) {
  const isPainting = useTabPainting();
  const headingId = useId();
  const rootRef = useRef<HTMLElement>(null);
  const surfaceRef = useRef<SketchSurfaceHandle>(null);
  const pasteRequestRef = useRef(0);
  const pasteBusyRef = useRef(false);
  const initialFocusDoneRef = useRef(false);

  const privateSheet = useStore((s) =>
    selected?.kind === "private"
      ? (s.privateSheetsByTab[tabId] ?? []).find((sheet) => sheet.id === selected.id)
      : undefined,
  );
  const soloSummary = useStore((s) =>
    selected?.kind === "solo"
      ? (s.soloSketchesByTab[tabId] ?? []).find((sheet) => sheet.sketchId === selected.id)
      : undefined,
  );
  const soloView = useStore((s) => (selected?.kind === "solo" ? s.soloSketchViews[selected.id] : undefined));
  const soloError = useStore((s) => (selected?.kind === "solo" ? s.soloSketchErrors[selected.id] : undefined));
  const soloSave = useStore((s) => (selected?.kind === "solo" ? s.soloSketchSaveById[selected.id] : undefined));
  const soloAccess = useStore((s) => s.soloSketchAccessByTab[tabId]);
  const soloLastAgent = useStore((s) =>
    selected?.kind === "solo" ? s.soloSketchLastAgentEvent[selected.id] : undefined,
  );
  const loadSoloSketch = useStore((s) => s.loadSoloSketch);
  const editSoloSketch = useStore((s) => s.editSoloSketch);
  const drainSoloSketchEdits = useStore((s) => s.drainSoloSketchEdits);
  const retrySoloSketchSave = useStore((s) => s.retrySoloSketchSave);
  const sendPrompt = useStore((s) => s.sendPrompt);
  const [sendOpen, setSendOpen] = useState(false);
  const [sendNote, setSendNote] = useState("");
  const [sendingAgent, setSendingAgent] = useState(false);
  const [agentCursor, setAgentCursor] = useState<{ x: number; y: number } | null>(null);
  const sharedSummary = useStore((s) =>
    selected?.kind === "shared"
      ? (s.sharedSketchesByTab[tabId] ?? []).find((sheet) => sheet.sketchId === selected.id)
      : undefined,
  );
  const sharedView = useStore((s) =>
    selected?.kind === "shared" ? s.sharedSketchViews[selected.id] : undefined,
  );
  const sharedError = useStore((s) =>
    selected?.kind === "shared" ? s.sharedSketchErrors[selected.id] : undefined,
  );
  const sharedPointers = useStore((s) =>
    selected?.kind === "shared" ? s.sharedSketchPointers[selected.id] : undefined,
  );
  const sharedSave = useStore((s) =>
    selected?.kind === "shared" ? s.sharedSketchSaveById[selected.id] : undefined,
  );
  const sharedAgentAccess = useStore((s) => s.sharedSketchAgentAccessByTab[tabId]);
  const sharedLastAgent = useStore((s) =>
    selected?.kind === "shared" ? s.sharedSketchLastAgentEdit[selected.id] : undefined,
  );
  const refreshSharedSketchAgentAccess = useStore((s) => s.refreshSharedSketchAgentAccess);
  const drainSharedSketchEdits = useStore((s) => s.drainSharedSketchEdits);
  const sharedOffline = useStore((s) => s.sharedSketchOffline);
  const sharedRefreshing = useStore((s) =>
    selected?.kind === "shared" ? s.sharedSketchRefreshingById[selected.id] === true : false,
  );
  const sharedList = useStore((s) => s.sharedSketchesByTab[tabId] ?? EMPTY_SHARED_LIST);
  const sharedListStatus = useStore((s) => s.sharedSketchListStatusByTab[tabId] ?? "idle");
  const sharedListError = useStore((s) => s.sharedSketchListErrorByTab[tabId]);
  const composerReady = useStore((s) => s.reviewComposerReady[tabId] === true);
  const draftTarget = useStore((s) => s.canvasDraftTargetByTab[tabId]);
  const eligibilityKind = useStore((s) => nativeShareEligibility(s, tabId).kind);

  const setCanvasFocus = useStore((s) => s.setCanvasFocus);
  const registerCanvasFinisher = useStore((s) => s.registerCanvasFinisher);
  const editPrivateCanvas = useStore((s) => s.editPrivateCanvas);
  const pastePrivateCanvases = useStore((s) => s.pastePrivateCanvases);
  const advancePrivateCanvasSaved = useStore((s) => s.advancePrivateCanvasSaved);
  const openCanvas = useStore((s) => s.openCanvas);
  const refreshSharedSketches = useStore((s) => s.refreshSharedSketches);
  const loadSharedSketch = useStore((s) => s.loadSharedSketch);
  const editSharedSketch = useStore((s) => s.editSharedSketch);
  const createSharedSketch = useStore((s) => s.createSharedSketch);
  const retrySharedSketchSave = useStore((s) => s.retrySharedSketchSave);
  const setComposerChatMode = useStore((s) => s.setComposerChatMode);
  const queueComposerAttachment = useStore((s) => s.queueComposerAttachment);
  const queueComposerReplacement = useStore((s) => s.queueComposerReplacement);

  const setCanvasPaneWidth = useStore((s) => s.setCanvasPaneWidth);
  const viewportWidth = useViewportWidth();
  const [previewWidth, setPreviewWidth] = useState<number | null>(null);
  const besideWidth = previewWidth ?? splitWidth;
  // The handle can unmount mid-drag, as when the window shrinks, and then never commits.
  useEffect(() => {
    setPreviewWidth(null);
  }, [placement, splitWidth]);

  const [actual, setActual] = useState(false);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [shareConfirm, setShareConfirm] = useState<{ sheetId: string } | null>(null);
  const [sharing, setSharing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [retryingSave, setRetryingSave] = useState(false);
  const [savingImage, setSavingImage] = useState(false);
  const [pendingHandoff, setPendingHandoff] = useState<{
    exported: ImageAttachment;
    latestDoc: SketchDoc;
    replace: ImageAttachment | null;
    privateSheetId: string | null;
    expectedTarget: "people-draft";
  } | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [pasteStatus, setPasteStatus] = useState<string | null>(null);
  const [pasteAlert, setPasteAlert] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const [picture, setPicture] = useState<{ base: ImageAttachment; element: HTMLImageElement } | null>(null);

  const others = useMemo(() => Object.values(sharedPointers ?? {}), [sharedPointers]);

  const sharedId = selected?.kind === "shared" ? selected.id : null;
  const [live] = useState(() =>
    sharedId
      ? createLiveSender((update) => backend.sharedSketchPointer(tabId, sharedId, update))
      : null,
  );

  // Stop live pointer stream on unmount, role loss, or suppression; flush in-flight edits before hiding.
  useEffect(() => {
    if (!canDraw || suppressed) live?.stop();
    if (suppressed) surfaceRef.current?.finish();
  }, [canDraw, suppressed, live]);
  useEffect(() => () => live?.stop(), [live]);

  // Register tab-and-selection-scoped finish callback so voluntary switch/hide/snapshot flushes text/marks.
  useEffect(() => {
    if (!selected) return;
    return registerCanvasFinisher(tabId, selected, () => {
      surfaceRef.current?.finish();
    });
  }, [registerCanvasFinisher, tabId, selected]);

  // Load shared sheet on mount or retry.
  useEffect(() => {
    if (!sharedId) return;
    void loadSharedSketch(tabId, sharedId);
    void refreshSharedSketchAgentAccess(tabId);
  }, [loadSharedSketch, refreshSharedSketchAgentAccess, tabId, sharedId, tries]);

  // Decode base image for private or shared sheet (only active sheet holds decoded full-size image).
  // Load solo sheet snapshot when selected.
  const soloId = selected?.kind === "solo" ? selected.id : null;
  useEffect(() => {
    if (!soloId) return;
    void loadSoloSketch(tabId, soloId);
  }, [tabId, soloId, loadSoloSketch]);

  // Brief local agent preview cursor on agent delta (respects reduced motion).
  const agentPuts = soloLastAgent?.event.delta.put ?? sharedLastAgent?.puts;
  const agentEditAt = soloLastAgent?.receivedAt ?? sharedLastAgent?.receivedAt ?? 0;
  useEffect(() => {
    if (agentPuts === undefined || Date.now() - agentEditAt > AGENT_CURSOR_MAX_AGE_MS) {
      setAgentCursor(null);
      return;
    }
    const reduced =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      setAgentCursor(null);
      return;
    }
    const puts = agentPuts.slice(0, 20);
    if (puts.length === 0) {
      setAgentCursor(null);
      return;
    }
    let idx = 0;
    const pointOf = (item: (typeof puts)[number]): { x: number; y: number } => {
      if (item.kind === "pen") return { x: item.points[0] ?? 0, y: item.points[1] ?? 0 };
      if (item.kind === "arrow") return { x: item.x2, y: item.y2 };
      return { x: item.x, y: item.y };
    };
    setAgentCursor(pointOf(puts[0]!));
    const stepMs = Math.min(100, Math.floor(2000 / Math.max(1, puts.length)));
    const timer = window.setInterval(() => {
      idx += 1;
      if (idx >= puts.length) {
        window.clearInterval(timer);
        setAgentCursor(null);
      } else {
        setAgentCursor(pointOf(puts[idx]!));
      }
    }, stepMs);
    return () => window.clearInterval(timer);
  }, [agentPuts, agentEditAt]);

  const privateBase = privateSheet?.base ?? null;
  const sharedHasBase = sharedView?.hasBase === true;
  const soloHasBase = soloView?.hasBase === true;
  useEffect(() => {
    let cancelled = false;
    setPicture(null);
    setFailure(null);

    if (selected?.kind === "solo" && soloHasBase) {
      void backend
        .soloSketchBase(tabId, selected.id)
        .then(async (base) => {
          if (cancelled || !base) return;
          const element = await loadSketchBase(base);
          if (!cancelled) setPicture({ base, element });
        })
        .catch((err) => {
          if (!cancelled) setFailure(displayMessage(err));
        });
      return () => {
        cancelled = true;
      };
    }

    if (selected?.kind === "private") {
      if (!privateBase) return;
      const preloaded = preloadedRef.current;
      if (preloaded && preloaded.base === privateBase) {
        preloadedRef.current = null;
        setPicture({ base: privateBase, element: preloaded.element });
        return undefined;
      }
      preloadedRef.current = null;
      void loadSketchBase(privateBase)
        .then((element) => {
          if (!cancelled) setPicture({ base: privateBase, element });
        })
        .catch((err) => {
          if (!cancelled) setFailure(displayMessage(err));
        });
      return () => {
        cancelled = true;
      };
    }

    if (selected?.kind === "shared" && sharedHasBase) {
      void backend
        .sharedSketchBase(tabId, selected.id)
        .then(async (base) => {
          if (cancelled || !base) return;
          const element = await loadSketchBase(base);
          if (!cancelled) setPicture({ base, element });
        })
        .catch((err) => {
          if (!cancelled) setFailure(displayMessage(err));
        });
      return () => {
        cancelled = true;
      };
    }
    return undefined;
  }, [selected, privateBase, sharedHasBase, soloHasBase, tabId, tries, preloadedRef]);

  const handleBack = useCallback((): void => {
    if (switcherOpen) {
      setSwitcherOpen(false);
      return;
    }
    if (shareConfirm) {
      setShareConfirm(null);
      return;
    }
    if (surfaceRef.current?.cancel()) return;
    if (layout === "focus") {
      setCanvasFocus(tabId, false);
      return;
    }
    onHide();
  }, [switcherOpen, shareConfirm, layout, setCanvasFocus, tabId, onHide]);

  useAndroidBack({
    open: !suppressed,
    refs: rootRef,
    kind: "overlay",
    onBack: handleBack,
  });

  // Scope Escape to the active canvas (not text editing in composer or stacked external modals).
  useEffect(() => {
    if (suppressed) return undefined;
    const onKeyDown = (ev: KeyboardEvent): void => {
      if (ev.key !== "Escape" || ev.isComposing || ev.defaultPrevented) return;
      const root = rootRef.current;
      if (!root) return;
      const modals = document.querySelectorAll('[aria-modal="true"]');
      for (const modal of modals) {
        if (!root.contains(modal)) return;
      }
      const active = document.activeElement;
      const insideCanvas = active instanceof Node && root.contains(active);
      if (layout === "focus" || insideCanvas) {
        ev.preventDefault();
        ev.stopPropagation();
        handleBack();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [suppressed, layout, handleBack]);

  // Invalidate any in-flight paste operation when ownership, visibility, or UI state changes.
  useLayoutEffect(() => {
    const invalidate = (): void => {
      pasteRequestRef.current += 1;
      pasteBusyRef.current = false;
      setPasteStatus(null);
    };
    if (
      !isPainting ||
      suppressed ||
      isGuest ||
      switcherOpen ||
      shareConfirm !== null ||
      pendingHandoff !== null ||
      adding ||
      savingImage ||
      sharing
    ) {
      invalidate();
    }
    return invalidate;
  }, [isPainting, suppressed, isGuest, switcherOpen, shareConfirm, pendingHandoff, adding, savingImage, sharing]);

  const doc: SketchDoc | null =
    selected?.kind === "private"
      ? privateSheet && (!privateSheet.base || picture !== null)
        ? privateSheet.session.doc
        : null
      : selected?.kind === "solo"
        ? soloView && (!soloHasBase || picture !== null)
          ? soloView.doc
          : null
        : selected?.kind === "shared"
          ? sharedView && (!sharedHasBase || picture !== null)
            ? sharedView.session.doc
            : null
          : null;

  const canUndo =
    selected?.kind === "private"
      ? (privateSheet?.session.undo.length ?? 0) > 0
      : selected?.kind === "solo"
        ? Boolean(soloView?.canUndo && !soloView.inFlight && soloView.pending.length === 0)
        : (sharedView?.session.undo.length ?? 0) > 0;
  const canRedo =
    selected?.kind === "private"
      ? (privateSheet?.session.redo.length ?? 0) > 0
      : selected?.kind === "solo"
        ? Boolean(soloView?.canRedo && !soloView.inFlight && soloView.pending.length === 0)
        : (sharedView?.session.redo.length ?? 0) > 0;

  const title =
    selected?.kind === "private"
      ? privateSheet
        ? privateSheetDisplayName(privateSheet)
        : "Canvas"
      : selected?.kind === "solo"
        ? soloSummary
          ? soloSheetDisplayName(soloSummary)
          : soloView
            ? soloSheetDisplayName(soloView)
            : "You + agent canvas"
        : selected?.kind === "shared"
          ? sharedSummary
            ? sharedSheetDisplayName(sharedSummary)
            : sharedView
              ? sharedSheetDisplayName(sharedView)
              : "Shared canvas"
          : "Canvas";

  // Move focus once on a newly opened, visible owner pane.
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root || !isPainting || suppressed || isGuest) return;
    if (switcherOpen || shareConfirm !== null || pendingHandoff !== null) return;
    if (hasExternalModal(root)) return;
    if (isEditableElement(document.activeElement)) return;

    if (!initialFocusDoneRef.current) {
      initialFocusDoneRef.current = true;
      if (doc !== null && surfaceRef.current) {
        surfaceRef.current.focus();
      } else {
        root.focus({ preventScroll: true });
      }
      return;
    }

    if (doc !== null && document.activeElement === root && surfaceRef.current) {
      surfaceRef.current.focus();
    }
  }, [isPainting, suppressed, isGuest, switcherOpen, shareConfirm, pendingHandoff, doc]);

  const isPrivateReplace = selected?.kind === "private" && privateSheet?.replace != null;
  const isUntouchedPrivateBlank =
    selected?.kind === "private" && privateSheet !== undefined && isUntouchedBlank(privateSheet);
  const isEmptyBlank = doc !== null && doc.items.length === 0 && picture === null;
  const problem =
    failure ??
    (selected?.kind === "solo" ? soloError : selected?.kind === "shared" ? sharedError : undefined) ??
    null;

  const canSubmitPrompt =
    canDraw &&
    composerReady &&
    doc !== null &&
    !adding &&
    !isEmptyBlank &&
    problem === null;

  const handleEdit = (change: SketchOp | "undo" | "redo"): void => {
    if (!selected || !canDraw) return;
    setStatusMessage(null);
    setAgentCursor(null);
    if (selected.kind === "private") {
      editPrivateCanvas(tabId, selected.id, change);
    } else if (selected.kind === "solo") {
      editSoloSketch(tabId, selected.id, change);
    } else {
      editSharedSketch(selected.id, change);
    }
  };

  const currentDoc = useCallback((): SketchDoc | null => {
    if (!selected) return null;
    const s = useStore.getState();
    if (selected.kind === "private") {
      const sheet = (s.privateSheetsByTab[tabId] ?? []).find((item) => item.id === selected.id);
      return sheet?.session.doc ?? null;
    }
    if (selected.kind === "solo") {
      return s.soloSketchViews[selected.id]?.doc ?? null;
    }
    return s.sharedSketchViews[selected.id]?.session.doc ?? null;
  }, [selected, tabId]);

  const agentScope: CanvasScope | null =
    selected?.kind === "solo" && !isGuest ? "solo" : selected?.kind === "shared" && canDraw ? "shared" : null;
  const agentAccess = agentScope === "solo" ? soloAccess : agentScope === "shared" ? sharedAgentAccess : undefined;
  const agentHasAccess = agentAccess !== undefined && agentAccess.effectiveLevel !== "off";
  const canSendToAgent =
    agentScope !== null &&
    agentHasAccess &&
    composerReady &&
    (agentScope === "solo" ? soloView !== undefined : sharedView !== undefined) &&
    !sendingAgent;

  const handleSendToAgent = async (): Promise<void> => {
    if (!canSendToAgent || agentScope === null || !selected) return;
    surfaceRef.current?.finish();
    setSendingAgent(true);
    setFailure(null);
    try {
      await (agentScope === "solo" ? drainSoloSketchEdits : drainSharedSketchEdits)(selected.id);
      const state = useStore.getState();
      const latestDoc = currentDoc();
      const latest = (agentScope === "solo" ? state.soloSketchViews : state.sharedSketchViews)[selected.id];
      const access = (agentScope === "solo" ? state.soloSketchAccessByTab : state.sharedSketchAgentAccessByTab)[tabId];
      if (!latest || !latestDoc || access === undefined || access.effectiveLevel === "off") {
        setFailure("Agent canvas access is no longer active.");
        return;
      }
      const { width: w, height: h } = latestDoc;
      const payload = JSON.stringify({
        epoch: latest.epoch,
        revision: latest.revision,
        region: surfaceRef.current?.visibleRegion() ?? { x: 0, y: 0, w, h },
        ...(sendNote.trim().length > 0 ? { note: sendNote.trim() } : {}),
      });
      const message =
        `[Canvas ${selected.id}]\n` +
        `${payload}\n` +
        `Inspect the current region with ${canvasToolName(agentScope, "view")} or ${canvasToolName(agentScope, "read")} ` +
        "before answering, and reconcile any later revisions.";
      if (!(await sendPrompt(tabId, message, "follow_up"))) {
        setFailure("Could not send this canvas to the agent. Try again.");
        return;
      }
      setSendNote("");
      setSendOpen(false);
      setStatusMessage("Sent to agent");
    } catch (err) {
      setFailure(displayMessage(err));
    } finally {
      setSendingAgent(false);
    }
  };

  const handlePromptAction = async (): Promise<void> => {
    if (!selected || !canDraw || adding) return;
    surfaceRef.current?.finish();
    const state = useStore.getState();
    if (state.reviewComposerReady[tabId] !== true) {
      setFailure("Composer is not ready right now.");
      return;
    }

    const currentSheet: PrivateSheet | undefined =
      selected.kind === "private"
        ? (state.privateSheetsByTab[tabId] ?? []).find((s) => s.id === selected.id)
        : undefined;
    const currentSolo = selected.kind === "solo" ? state.soloSketchViews[selected.id] : undefined;
    const currentShared = selected.kind === "shared" ? state.sharedSketchViews[selected.id] : undefined;
    const latestDoc =
      selected.kind === "private"
        ? currentSheet?.session.doc
        : selected.kind === "solo"
          ? currentSolo?.doc
          : currentShared?.session.doc;
    if (!latestDoc) return;
    if (latestDoc.items.length === 0 && picture === null) return;

    setAdding(true);
    setFailure(null);
    setStatusMessage(null);
    try {
      const maxBytes = isGuest ? GUEST_MAX_ATTACHMENT_BYTES : undefined;
      let exported: ImageAttachment;
      if (isPrivateReplace && currentSheet?.replace && latestDoc.items.length === 0 && currentSheet.base !== null) {
        // Return original base when all marks are erased.
        exported = currentSheet.base;
      } else {
        exported = await exportSketch(
          { doc: latestDoc, base: picture?.base ?? null },
          picture?.element ?? null,
          maxBytes,
        );
      }

      // Recheck composer readiness, access, target, and selection identity after async export.
      const after = useStore.getState();
      if (after.reviewComposerReady[tabId] !== true) {
        setFailure("Composer became unavailable before the image could be attached.");
        return;
      }
      if (isGuest) {
        const stillParticipant =
          after.guestRevokedReason === null &&
          effectiveGuestViewRole(after.state?.guestSession, tabId) === "participant";
        if (!stillParticipant) {
          setFailure("Access changed before the image could be attached.");
          return;
        }
      }
      const afterTarget = after.canvasDraftTargetByTab[tabId];
      if (afterTarget === "people-draft") {
        setPendingHandoff({
          exported,
          latestDoc,
          replace: isPrivateReplace && currentSheet?.replace ? currentSheet.replace : null,
          privateSheetId: isPrivateReplace && currentSheet ? currentSheet.id : null,
          expectedTarget: "people-draft",
        });
        return;
      }
      if (afterTarget === "people-empty") {
        setComposerChatMode(tabId, "agent");
      }
      if (isPrivateReplace && currentSheet?.replace) {
        queueComposerReplacement(tabId, currentSheet.replace, exported);
        advancePrivateCanvasSaved(tabId, currentSheet.id, exported, latestDoc);
        if (layout === "focus") setCanvasFocus(tabId, false);
        setStatusMessage("Saved markup to draft");
      } else {
        queueComposerAttachment(tabId, exported, "");
        if (layout === "focus") setCanvasFocus(tabId, false);
        setStatusMessage("Added to draft");
      }
    } catch (err) {
      setFailure(displayMessage(err));
    } finally {
      setAdding(false);
    }
  };

  const confirmPeopleHandoff = (): void => {
    if (!pendingHandoff) return;
    const after = useStore.getState();
    if (
      after.reviewComposerReady[tabId] !== true ||
      after.canvasDraftTargetByTab[tabId] !== pendingHandoff.expectedTarget
    ) {
      setPendingHandoff(null);
      setFailure("Draft changed before transfer. Please try again.");
      return;
    }
    setComposerChatMode(tabId, "agent");
    if (pendingHandoff.replace && pendingHandoff.privateSheetId) {
      queueComposerReplacement(tabId, pendingHandoff.replace, pendingHandoff.exported);
      advancePrivateCanvasSaved(tabId, pendingHandoff.privateSheetId, pendingHandoff.exported, pendingHandoff.latestDoc);
      setStatusMessage("Saved markup to agent draft");
    } else {
      queueComposerAttachment(tabId, pendingHandoff.exported, "");
      setStatusMessage("Added to agent draft");
    }
    setPendingHandoff(null);
    if (layout === "focus") setCanvasFocus(tabId, false);
  };

  const handleSaveImage = async (): Promise<void> => {
    if (!selected || savingImage) return;
    if (selected.kind === "shared" && !canDraw) return;
    surfaceRef.current?.finish();
    const latestDoc = currentDoc();
    if (!latestDoc || (latestDoc.items.length === 0 && picture === null)) return;
    setSavingImage(true);
    setFailure(null);
    try {
      const blob = await exportSketchPng(latestDoc, picture?.element ?? null);
      const num =
        selected.kind === "private"
          ? (privateSheet?.number ?? 1)
          : (sharedSummary?.number ?? sharedView?.number ?? 1);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `canvas-${num}.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1_000);
    } catch (err) {
      setFailure(displayMessage(err));
    } finally {
      setSavingImage(false);
    }
  };

  const handleOpenShareCopy = (): void => {
    if (selected?.kind !== "private" || !privateSheet || doc === null) return;
    if (privateSheet.base !== null && picture === null) return;
    setShareConfirm({ sheetId: privateSheet.id });
  };

  const handlePaste = (event: ReactClipboardEvent<HTMLElement>): void => {
    if (event.defaultPrevented) return;
    if (!isPainting || suppressed || isGuest || !selected || doc === null) return;
    if (switcherOpen || shareConfirm !== null || pendingHandoff !== null) return;
    if (adding || savingImage || sharing) return;
    const root = rootRef.current;
    if (!root || hasExternalModal(root)) return;

    const target = event.target;
    const active = document.activeElement;
    if (!(target instanceof Node) || !root.contains(target)) return;
    if (!(active instanceof Node) || !root.contains(active)) return;
    if (isEditableElement(target) || isEditableElement(active)) return;

    if (!hasClipboardImage(event.clipboardData)) return;
    event.preventDefault();
    event.stopPropagation();

    if (pasteBusyRef.current) {
      setPasteAlert("Still loading images. Paste again when ready.");
      return;
    }

    const files = clipboardImageFiles(event.clipboardData);
    if (files.length === 0) {
      setPasteAlert("Could not read the clipboard image.");
      return;
    }

    const expected = selected;
    const initialSheets = useStore.getState().privateSheetsByTab[tabId] ?? [];
    if (files.length > privatePasteRoom(initialSheets, expected)) {
      setPasteAlert(pasteCapacityMessage());
      return;
    }

    const token = pasteRequestRef.current + 1;
    pasteRequestRef.current = token;
    pasteBusyRef.current = true;
    setPasteAlert(null);
    setPasteStatus("Loading images…");

    const isStillCurrent = (): boolean => {
      if (pasteRequestRef.current !== token) return false;
      const curRoot = rootRef.current;
      if (!curRoot || !curRoot.isConnected) return false;
      const state = useStore.getState();
      if (state.state?.guestSession != null) return false;
      const canvasState = state.canvasByTab[tabId];
      if (!canvasState || canvasState.layout === "hidden") return false;
      const curSel = canvasState.selected;
      if (!curSel || curSel.kind !== expected.kind || curSel.id !== expected.id) return false;
      const curActive = document.activeElement;
      if (!(curActive instanceof Node) || !curRoot.contains(curActive)) return false;
      return true;
    };

    void (async () => {
      try {
        const prepared = new Array<CanvasPasteImage>(files.length);
        let firstElement: PreloadedBase | null = null;
        // Decode index 0 last so only its element needs to survive for display.
        for (let i = files.length - 1; i >= 0; i -= 1) {
          const file = files[i]!;
          const read = await readImageFiles([file]);
          if (!isStillCurrent()) return;
          if (read.images.length === 0) {
            setPasteAlert(read.rejected[0] ?? "Could not read the clipboard image.");
            return;
          }
          const image = read.images[0]!;
          let element: HTMLImageElement;
          try {
            element = await loadSketchBase(image);
          } catch {
            if (!isStillCurrent()) return;
            setPasteAlert("Could not open this image. Try a PNG or JPEG.");
            return;
          }
          if (!isStillCurrent()) return;
          prepared[i] = {
            base: image,
            width: element.naturalWidth,
            height: element.naturalHeight,
          };
          if (i === 0) {
            firstElement = { base: image, element };
          }
        }

        if (!isStillCurrent()) return;
        preloadedRef.current = firstElement;
        try {
          const committed = pastePrivateCanvases(tabId, expected, prepared);
          if (!committed) {
            preloadedRef.current = null;
            return;
          }
          setPasteAlert(null);
        } catch (err) {
          preloadedRef.current = null;
          if (isStillCurrent()) setPasteAlert(displayMessage(err));
        }
      } finally {
        if (pasteRequestRef.current === token) {
          pasteBusyRef.current = false;
          setPasteStatus(null);
        }
      }
    })();
  };

  const handleConfirmShareCopy = async (): Promise<void> => {
    if (!shareConfirm || sharing) return;
    surfaceRef.current?.finish();
    const state = useStore.getState();
    if (nativeShareEligibility(state, tabId).kind !== "ready") {
      setFailure("Multiplayer sharing is not ready for this session.");
      setShareConfirm(null);
      return;
    }
    const fresh = (state.privateSheetsByTab[tabId] ?? []).find((s) => s.id === shareConfirm.sheetId);
    if (!fresh || (fresh.base !== null && picture === null)) {
      setShareConfirm(null);
      return;
    }
    setSharing(true);
    setFailure(null);
    try {
      const exported = await exportSketch(
        { doc: fresh.session.doc, base: fresh.base },
        picture?.element ?? null,
      );
      await createSharedSketch(tabId, exported);
      setShareConfirm(null);
    } catch (err) {
      setFailure(displayMessage(err));
      void useStore.getState().refreshSharedSketches(tabId);
    } finally {
      setSharing(false);
    }
  };

  const containerClass =
    placement === "focus"
      ? "absolute inset-0 z-30 flex flex-col bg-surface"
      : placement === "narrow"
        ? "absolute inset-x-0 top-0 z-20 flex flex-col border-b border-line bg-surface"
        : "relative flex h-full shrink-0 flex-col border-l border-line bg-surface";

  const containerStyle =
    placement === "beside" && besideWidth
      ? { width: `${besideWidth}px` }
      : placement === "narrow"
        ? { bottom: composerInset }
        : undefined;

  return (
    <aside
      ref={rootRef}
      tabIndex={-1}
      aria-labelledby={headingId}
      hidden={suppressed}
      onPaste={handlePaste}
      className={cn(containerClass, suppressed && "hidden")}
      style={containerStyle}
      data-canvas-placement={placement}
    >
      {placement === "beside" && besideWidth !== undefined && splitMax !== undefined && (
        <ResizeHandle
          label="Resize canvas"
          edge="left"
          value={besideWidth}
          min={CANVAS_PANE_MIN_WIDTH}
          max={splitMax}
          defaultValue={canvasPaneDefaultWidth(viewportWidth)}
          // A cancelled drag previews its starting width; keep no override then.
          onPreview={(width) => setPreviewWidth(width === splitWidth ? null : width)}
          onCommit={(width) => {
            setCanvasPaneWidth(width);
            setPreviewWidth(null);
          }}
        />
      )}
      {/* Top bar */}
      <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-sunken px-3 py-1.5 text-xs">
        <div className="relative flex min-w-0 items-center gap-1.5">
          <button
            id={headingId}
            type="button"
            onClick={() => setSwitcherOpen((v) => !v)}
            className="flex min-w-0 items-center gap-1 rounded px-1.5 py-0.5 font-medium text-ink hover:bg-raised"
            aria-expanded={switcherOpen}
            aria-haspopup="dialog"
          >
            <span className="truncate">{title}</span>
            <span aria-hidden="true" className="text-[10px] text-ink-mid">
              ▾
            </span>
          </button>

          {switcherOpen && !compact && (
            <div className="absolute left-0 top-full z-40 mt-1.5 rounded-lg border border-line bg-surface p-3 shadow-xl">
              <CanvasSwitcher
                tabId={tabId}
                isGuest={isGuest}
                onClose={() => setSwitcherOpen(false)}
              />
            </div>
          )}
        </div>

        {/* Scope indicator */}
        {selected?.kind === "private" && (
          <span
            className="inline-flex shrink-0 items-center gap-1 rounded bg-raised px-1.5 py-0.5 text-[11px] text-ink-mid"
            title="Only you can see this canvas. Closing the window or removing the tab loses unsent drawings."
          >
            <svg viewBox="0 0 16 16" className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <rect x="3" y="7" width="10" height="7" rx="1.5" />
              <path d="M5 7V5a3 3 0 016 0v2" />
            </svg>
            <span>Only you · This window</span>
          </span>
        )}
        {selected?.kind === "solo" && (
          <span className="inline-flex shrink-0 items-center rounded bg-signal/15 px-1.5 py-0.5 text-[11px] text-signal">
            You + agent
          </span>
        )}
        {selected?.kind === "shared" && (
          <span
            className="inline-flex shrink-0 items-center gap-1 rounded bg-signal/15 px-1.5 py-0.5 text-[11px] text-signal"
            title="Everyone with access to this session can see this canvas."
          >
            <svg viewBox="0 0 16 16" className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <circle cx="6" cy="5.5" r="2.2" />
              <path d="M2 13c0-2 1.8-3.5 4-3.5s4 1.5 4 3.5" />
              <circle cx="11.5" cy="6" r="1.7" />
              <path d="M10.5 9.8c1.7.3 3 1.4 3 3.2" />
            </svg>
            <span>Shared with session</span>
          </span>
        )}
        {selected?.kind === "shared" && isGuest && agentAccessLabel(sharedAgentAccess) !== null && (
          <span className="shrink-0 rounded bg-raised px-1.5 py-0.5 text-[11px] text-ink-mid">
            {agentAccessLabel(sharedAgentAccess)}
          </span>
        )}

        <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
          {selected?.kind === "private" && !isGuest && eligibilityKind === "ready" && doc !== null && (
            <Button size="xs" variant="ghost" onClick={handleOpenShareCopy}>
              Share a copy…
            </Button>
          )}

          {doc !== null && (selected?.kind === "private" || canDraw) && (doc.items.length > 0 || picture !== null) && (
            <Button
              size="xs"
              variant="ghost"
              disabled={savingImage}
              onClick={() => void handleSaveImage()}
              title="Download canvas as PNG"
            >
              {savingImage ? "Saving…" : "Save image"}
            </Button>
          )}

          {doc !== null && (
            <Button
              size="xs"
              variant="ghost"
              selected={actual}
              onClick={() => setActual((v) => !v)}
              title={actual ? "Fit to pane" : "Actual size (1:1)"}
            >
              {actual ? "Actual" : "Fit"}
            </Button>
          )}

          <Button
            size="xs"
            variant="ghost"
            onClick={() => setCanvasFocus(tabId, layout !== "focus")}
            aria-label={layout === "focus" ? "Return to Beside" : "Focus canvas"}
            title={layout === "focus" ? "Return to Beside (Esc)" : "Focus canvas"}
          >
            {layout === "focus" ? "Return to Beside" : "Focus canvas"}
          </Button>

          <Button size="xs" variant="ghost" onClick={onHide} aria-label="Close canvas" title="Hide canvas">
            ✕
          </Button>
        </div>
      </header>

      {!isGuest && (selected?.kind === "solo" || selected?.kind === "shared") && (
        <div className="shrink-0 border-b border-line bg-sunken px-3 py-1.5">
          <AgentAccessControl tabId={tabId} scope={selected.kind} />
        </div>
      )}

      {/* Share a copy confirmation */}
      {shareConfirm && (
        <div className="flex flex-col gap-2 border-b border-line bg-raised px-3 py-2.5 text-xs">
          <p className="font-medium text-ink">Share a copy with this session?</p>
          <p className="text-ink-mid">
            Everyone in this session can see this image. Collaborators can draw on it. Your original stays private.
            Existing marks become part of the picture.
          </p>
          <div className="flex justify-end gap-1.5">
            <Button size="xs" variant="ghost" disabled={sharing} onClick={() => setShareConfirm(null)}>
              Cancel
            </Button>
            <Button size="xs" variant="solid" disabled={sharing} onClick={() => void handleConfirmShareCopy()}>
              {sharing ? "Sharing…" : "Share copy"}
            </Button>
          </div>
        </div>
      )}

      {/* Main drawing surface or empty/error state */}
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {selected === null ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-xs text-ink-mid">
            {isGuest && sharedListStatus === "error" && sharedList.length === 0 ? (
              <>
                <p role="alert" className="text-rose">
                  {sharedListError || "Could not load shared canvases."}
                </p>
                <Button size="xs" variant="solid" onClick={() => void refreshSharedSketches(tabId)}>
                  Retry
                </Button>
              </>
            ) : isGuest && sharedListStatus === "loading" && sharedList.length === 0 ? (
              <p>Loading canvases…</p>
            ) : isGuest && sharedList.length > 0 ? (
              <div className="flex flex-col items-center gap-2" aria-live="polite">
                <p>The host shared {sharedSheetDisplayName(sharedList[sharedList.length - 1]!)}</p>
                <Button
                  size="xs"
                  variant="solid"
                  onClick={() =>
                    openCanvas(tabId, {
                      kind: "shared",
                      id: sharedList[sharedList.length - 1]!.sketchId,
                    })
                  }
                >
                  Open canvas
                </Button>
              </div>
            ) : (
              <p>{isGuest ? "The host hasn’t shared a canvas yet." : "No canvas selected."}</p>
            )}
          </div>
        ) : doc === null ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-xs text-ink-mid">
            {problem ? (
              <>
                <p role="alert" className="text-rose">
                  {problem}
                </p>
                <Button size="xs" variant="solid" onClick={() => setTries((n) => n + 1)}>
                  Retry
                </Button>
              </>
            ) : (
              <p>Loading canvas…</p>
            )}
          </div>
        ) : (
          <SketchSurface
            ref={surfaceRef}
            doc={doc}
            current={currentDoc}
            image={picture?.element ?? null}
            blank={
              selected.kind === "private"
                ? privateSheet?.base === null
                : selected.kind === "solo"
                  ? !soloHasBase
                  : !sharedHasBase
            }
            actual={actual}
            tools={canDraw}
            disabled={!canDraw || adding}
            canUndo={canUndo}
            canRedo={canRedo}
            placeholder={null}
            header={null}
            footer={null}
            onEdit={handleEdit}
            others={selected.kind === "shared" ? others : undefined}
            agentPreview={agentCursor}
            onLive={selected.kind === "shared" && canDraw && live ? live.update : undefined}
            maxPoints={
              selected.kind === "shared"
                ? SHARED_SKETCH_MAX_POINTS
                : selected.kind === "solo"
                  ? SOLO_SKETCH_MAX_POINTS
                  : undefined
            }
            onSubmit={canSubmitPrompt ? () => void handlePromptAction() : undefined}
          />
        )}
      </div>

      {pendingHandoff && (
        <Modal onClose={() => setPendingHandoff(null)} width="w-[26rem]">
          <div className="space-y-3 p-5 text-xs text-ink-mid">
            <h3 className="text-sm font-semibold text-ink">Switch this entire draft to Agent?</h3>
            <p>
              Switch this entire draft to Agent? Your existing text and attachments will move with it.
              Nothing will be sent.
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <Button initialFocus onClick={() => setPendingHandoff(null)}>
                Cancel
              </Button>
              <Button variant="solid" onClick={confirmPeopleHandoff}>
                Switch to Agent draft
              </Button>
            </div>
          </div>
        </Modal>
      )}

      {pasteAlert && (
        <div
          role="alert"
          className="flex shrink-0 items-start justify-between gap-2 border-t border-line bg-raised px-3 py-1.5 text-xs text-rose"
        >
          <span className="min-w-0 flex-1 whitespace-normal break-words">{pasteAlert}</span>
          <Button size="xs" variant="ghost" aria-label="Dismiss paste error" onClick={() => setPasteAlert(null)}>
            ✕
          </Button>
        </div>
      )}

      {/* Footer */}
      <footer className="flex shrink-0 items-center justify-between gap-2 border-t border-line bg-sunken px-3 py-1.5 text-xs">
        <div className="flex min-w-0 flex-1 items-center gap-2 truncate text-ink-mid">
          {problem ? (
            <span role="alert" className="text-rose">
              {problem}
            </span>
          ) : selected?.kind === "solo" && soloSave?.failed ? (
            <>
              <span role="alert" className="text-rose">
                Not saved
              </span>
              <Button
                size="xs"
                variant="ghost"
                disabled={retryingSave}
                onClick={() => {
                  setRetryingSave(true);
                  setFailure(null);
                  void retrySoloSketchSave(tabId, selected.id)
                    .catch((err) => setFailure(displayMessage(err)))
                    .finally(() => setRetryingSave(false));
                }}
              >
                {retryingSave ? "Retrying…" : "Retry save"}
              </Button>
            </>
          ) : selected?.kind === "shared" && sharedSave?.failed ? (
            <>
              <span role="alert" className="text-rose">
                Not saved on host{sharedOffline ? " · Disconnected" : ""}
              </span>
              {!isGuest ? (
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={retryingSave}
                  onClick={() => {
                    setRetryingSave(true);
                    setFailure(null);
                    void retrySharedSketchSave(tabId, selected.id)
                      .catch((err) => setFailure(displayMessage(err)))
                      .finally(() => setRetryingSave(false));
                  }}
                >
                  {retryingSave ? "Retrying…" : "Retry save"}
                </Button>
              ) : (
                <span className="text-ink-faint">Ask the host to retry.</span>
              )}
            </>
          ) : selected?.kind === "shared" && (sharedOffline || sharedRefreshing || (sharedView?.pending.length ?? 0) > 0) ? (
            <span>
              {sharedOffline
                ? `Waiting to reconnect${(sharedView?.pending.length ?? 0) > 0 ? ` · ${sharedView!.pending.length} pending` : ""}`
                : "Syncing…"}
            </span>
          ) : pasteStatus ? (
            <span aria-live="polite">{pasteStatus}</span>
          ) : statusMessage ? (
            <span className="text-signal">{statusMessage}</span>
          ) : selected === null ? null : selected.kind === "private" ? (
            <span>{isUntouchedPrivateBlank ? "Draw or paste an image" : "Unsent private canvas"}</span>
          ) : sharedSave &&
            sharedView &&
            sharedSave.epoch === sharedView.epoch &&
            sharedSave.savedRevision === sharedView.revision &&
            sharedView.pending.length === 0 ? (
            <span>Saved on host</span>
          ) : (
            <span>Synced to host</span>
          )}
          {!canDraw && isGuest && selected !== null && (
            <span className="shrink-0 text-ink-faint">· View only</span>
          )}
        </div>
        {(agentScope === "solo" || (agentScope === "shared" && agentHasAccess)) && (
          <div className="relative flex shrink-0 items-center gap-1.5">
            {sendOpen && (
              <div className="absolute bottom-full right-0 z-30 mb-2 flex w-72 flex-col gap-2 rounded-lg border border-line bg-surface p-2.5 shadow-xl">
                <div className="text-[11px] font-medium text-ink">Send “{title}” to agent</div>
                <textarea
                  aria-label="Optional note for agent"
                  maxLength={4000}
                  rows={3}
                  value={sendNote}
                  onChange={(e) => setSendNote(e.target.value)}
                  placeholder="Optional note (e.g. connect and label the flow)…"
                  className="w-full resize-none rounded border border-line bg-sunken p-1.5 text-xs text-ink"
                />
                <div className="flex justify-end gap-1.5">
                  <Button size="xs" variant="ghost" onClick={() => setSendOpen(false)}>
                    Cancel
                  </Button>
                  <Button
                    size="xs"
                    variant="solid"
                    disabled={!canSendToAgent}
                    onClick={() => void handleSendToAgent()}
                  >
                    {sendingAgent ? "Sending…" : "Send"}
                  </Button>
                </div>
              </div>
            )}
            <Button
              size="xs"
              variant="ghost"
              disabled={!canSendToAgent}
              onClick={() => setSendOpen((v) => !v)}
            >
              Send to agent
            </Button>
          </div>
        )}
        {canDraw && selected !== null && (
          <Button
            size="xs"
            variant="solid"
            disabled={!canSubmitPrompt}
            onClick={() => void handlePromptAction()}
            className={cn("shrink-0")}
          >
            {adding
              ? "Exporting…"
              : draftTarget === "people-empty" || draftTarget === "people-draft"
                ? isPrivateReplace
                  ? "Save markup to agent draft"
                  : "Add to agent draft"
                : isPrivateReplace
                  ? "Save markup"
                  : "Add to prompt"}
          </Button>
        )}
      </footer>

      {compact && (
        <Sheet open={switcherOpen} placement="bottom" label="Canvases" onClose={() => setSwitcherOpen(false)}>
          <CanvasSwitcher tabId={tabId} isGuest={isGuest} onClose={() => setSwitcherOpen(false)} />
        </Sheet>
      )}
    </aside>
  );
}
