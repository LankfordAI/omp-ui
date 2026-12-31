import { useEffect, useMemo, useRef, useState } from "react";
import {
  validateCanvasTitle,
  type SharedSketchSummary,
} from "@omp-ui/core/native-share-sketches";
import type { SketchDoc } from "@omp-ui/core/sketch";
import type { ImageAttachment } from "@omp-ui/core/types";
import { backend, displayMessage } from "../backend";
import { readImageFiles } from "../lib/clipboard-image";
import { nativeShareEligibility } from "../lib/native-share-eligibility";
import { loadSketchBase } from "../lib/sketch-image";
import { paintSketch, SKETCH_PREVIEW_BACKGROUND } from "../lib/sketch-paint";
import { useStore } from "../store";
import type { CanvasRef, PrivateSheet, SharedSketchActivity } from "../store/slices/shared-sketches";
import type { SoloSketchAccessLevel, SoloSketchSummary } from "@omp-ui/core/solo-sketch";
import { Button, Label } from "./ui";

const NO_PRIVATE: readonly PrivateSheet[] = [];
const NO_SOLO: readonly SoloSketchSummary[] = [];

export function soloSheetDisplayName(sheet: Pick<SoloSketchSummary, "number" | "title">): string {
  return sheet.title?.trim() ? sheet.title.trim() : `Agent canvas ${sheet.number}`;
}
const NO_SHARED: readonly SharedSketchSummary[] = [];
const NO_ACTIVITY: readonly SharedSketchActivity[] = [];

const PREVIEW_W = 64;
const PREVIEW_H = 40;

export function sharedSheetDisplayName(sheet: Pick<SharedSketchSummary, "number" | "title">): string {
  return sheet.title ?? `Canvas ${sheet.number}`;
}

export function privateSheetDisplayName(sheet: Pick<PrivateSheet, "number" | "title">): string {
  return sheet.title.trim() || `Canvas ${sheet.number}`;
}

function renderPreviewToCanvas(
  canvas: HTMLCanvasElement,
  doc: SketchDoc,
  base: HTMLImageElement | null,
): void {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.round(PREVIEW_W * dpr);
  canvas.height = Math.round(PREVIEW_H * dpr);
  canvas.style.background = base === null ? SKETCH_PREVIEW_BACKGROUND : "#ffffff";
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.save();
  ctx.scale(dpr, dpr);
  const scale = Math.min(PREVIEW_W / Math.max(1, doc.width), PREVIEW_H / Math.max(1, doc.height));
  const dw = doc.width * scale;
  const dh = doc.height * scale;
  ctx.translate((PREVIEW_W - dw) / 2, (PREVIEW_H - dh) / 2);
  ctx.scale(scale, scale);
  paintSketch(ctx, doc, base, "screen");
  ctx.restore();
}

function PrivatePreview({ sheet }: { sheet: PrivateSheet }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [decodedBase, setDecodedBase] = useState<{
    base: ImageAttachment | null;
    img: HTMLImageElement | null;
  }>({ base: null, img: null });
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    if (sheet.base === null) {
      setDecodedBase({ base: null, img: null });
      return undefined;
    }
    const targetBase = sheet.base;
    void loadSketchBase(targetBase)
      .then((img) => {
        if (!cancelled) setDecodedBase({ base: targetBase, img });
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [sheet.base]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || failed) return;
    if (sheet.base !== null && decodedBase.base !== sheet.base) return;
    renderPreviewToCanvas(canvas, sheet.session.doc, sheet.base === null ? null : decodedBase.img);
  }, [sheet.base, sheet.session.doc, decodedBase, failed]);

  if (failed) {
    return (
      <div
        className="flex h-10 w-16 shrink-0 items-center justify-center rounded border border-line bg-sunken text-[9px] text-ink-soft"
        aria-hidden="true"
      >
        Image
      </div>
    );
  }
  return (
    <canvas
      ref={canvasRef}
      style={{ width: PREVIEW_W, height: PREVIEW_H }}
      className="h-10 w-16 shrink-0 rounded border border-line bg-sunken"
      aria-hidden="true"
    />
  );
}

// Serialized preview decode queue so the switcher reads visible missing previews one at a time.
let previewQueue: Promise<void> = Promise.resolve();
function enqueuePreviewDecode(task: () => Promise<void>): void {
  previewQueue = previewQueue.then(task, task);
}

function SharedPreview({ tabId, sheet }: { tabId: string; sheet: SharedSketchSummary }) {
  const view = useStore((s) => s.sharedSketchViews[sheet.sketchId]);
  const tick = useStore((s) => s.sharedSketchPreviewTick[sheet.sketchId] ?? 0);
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // Base image is immutable per shared sheet; decode (or cache unavailability) at most once per sheet.
  const baseCacheRef = useRef<{
    key: string;
    img: HTMLImageElement | null;
    status: "idle" | "loaded" | "unavailable";
  }>({
    key: "",
    img: null,
    status: "idle",
  });
  const [visible, setVisible] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setVisible(true);
      },
      { threshold: 0.01 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    setFailed(false);
    const cacheKey = `${tabId}:${sheet.sketchId}`;

    const resolveBase = async (hasBase: boolean): Promise<HTMLImageElement | null> => {
      if (!hasBase) return null;
      if (baseCacheRef.current.key === cacheKey && baseCacheRef.current.status === "loaded") {
        return baseCacheRef.current.img;
      }
      if (baseCacheRef.current.key === cacheKey && baseCacheRef.current.status === "unavailable") {
        throw new Error("The shared canvas image is unavailable.");
      }
      const base = await backend.sharedSketchBase(tabId, sheet.sketchId);
      if (cancelled) return null;
      if (base === null) {
        baseCacheRef.current = { key: cacheKey, img: null, status: "unavailable" };
        throw new Error("The shared canvas image is unavailable.");
      }
      const img = await loadSketchBase(base);
      if (cancelled) return null;
      baseCacheRef.current = { key: cacheKey, img, status: "loaded" };
      return img;
    };

    if (view !== undefined) {
      if (!view.hasBase) {
        if (canvasRef.current) {
          renderPreviewToCanvas(canvasRef.current, view.session.doc, null);
        }
        return undefined;
      }
      if (baseCacheRef.current.key === cacheKey && baseCacheRef.current.status === "unavailable") {
        setFailed(true);
        return undefined;
      }
      if (baseCacheRef.current.key === cacheKey && baseCacheRef.current.status === "loaded") {
        if (canvasRef.current) {
          renderPreviewToCanvas(canvasRef.current, view.session.doc, baseCacheRef.current.img);
        }
        return undefined;
      }
      enqueuePreviewDecode(async () => {
        if (cancelled) return;
        try {
          const img = await resolveBase(view.hasBase);
          if (!cancelled && canvasRef.current) {
            renderPreviewToCanvas(canvasRef.current, view.session.doc, img);
          }
        } catch {
          if (!cancelled) setFailed(true);
        }
      });
      return () => {
        cancelled = true;
      };
    }

    if (baseCacheRef.current.key === cacheKey && baseCacheRef.current.status === "unavailable") {
      setFailed(true);
      return undefined;
    }

    enqueuePreviewDecode(async () => {
      if (cancelled) return;
      try {
        const snap = await backend.sharedSketchOpen(tabId, sheet.sketchId);
        if (cancelled) return;
        const img = await resolveBase(snap.hasBase);
        if (!cancelled && canvasRef.current) {
          renderPreviewToCanvas(canvasRef.current, snap, img);
        }
      } catch {
        if (!cancelled) setFailed(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [visible, tabId, sheet.sketchId, view, tick]);

  return (
    <div ref={wrapRef} className="h-10 w-16 shrink-0">
      {failed ? (
        <div
          className="flex h-10 w-16 items-center justify-center rounded border border-line bg-sunken text-[9px] text-ink-soft"
          aria-hidden="true"
        >
          Image
        </div>
      ) : (
        <canvas
          ref={canvasRef}
          style={{ width: PREVIEW_W, height: PREVIEW_H }}
          className="h-10 w-16 rounded border border-line bg-sunken"
          aria-hidden="true"
        />
      )}
    </div>
  );
}

export interface CanvasSwitcherProps {
  tabId: string;
  isGuest?: boolean;
  onClose: () => void;
  onSelected?: () => void;
}

export function CanvasSwitcher({ tabId, isGuest = false, onClose, onSelected }: CanvasSwitcherProps) {
  const privateSheets = useStore((s) => s.privateSheetsByTab[tabId]) ?? NO_PRIVATE;
  const soloSheets = useStore((s) => s.soloSketchesByTab[tabId]) ?? NO_SOLO;
  const soloAccess = useStore((s) => s.soloSketchAccessByTab[tabId]);
  const refreshSoloSketches = useStore((s) => s.refreshSoloSketches);
  const createSoloSketch = useStore((s) => s.createSoloSketch);
  const copyPrivateToSoloSketch = useStore((s) => s.copyPrivateToSoloSketch);
  const renameSoloSketch = useStore((s) => s.renameSoloSketch);
  const removeSoloSketch = useStore((s) => s.removeSoloSketch);
  const setSoloSketchAccess = useStore((s) => s.setSoloSketchAccess);
  const soloFileRef = useRef<HTMLInputElement>(null);
  const [confirmCopyPrivate, setConfirmCopyPrivate] = useState<{ id: string; name: string } | null>(null);

  useEffect(() => {
    if (!isGuest) void refreshSoloSketches(tabId);
  }, [isGuest, tabId, refreshSoloSketches]);
  const sharedSheets = useStore((s) => s.sharedSketchesByTab[tabId]) ?? NO_SHARED;
  const activities = useStore((s) => s.sharedSketchActivityByTab[tabId]) ?? NO_ACTIVITY;
  const selected = useStore((s) => s.canvasByTab[tabId]?.selected ?? null);
  const eligibilityKind = useStore((s) => nativeShareEligibility(s, tabId).kind);

  const openCanvas = useStore((s) => s.openCanvas);
  const newPrivateCanvas = useStore((s) => s.newPrivateCanvas);
  const renamePrivateCanvas = useStore((s) => s.renamePrivateCanvas);
  const removePrivateCanvas = useStore((s) => s.removePrivateCanvas);
  const createSharedSketch = useStore((s) => s.createSharedSketch);
  const renameSharedSketch = useStore((s) => s.renameSharedSketch);
  const removeSharedSketch = useStore((s) => s.removeSharedSketch);
  const refreshSharedSketches = useStore((s) => s.refreshSharedSketches);
  const openNativeShareDialog = useStore((s) => s.openNativeShareDialog);

  const canListShared = isGuest || eligibilityKind === "ready" || eligibilityKind === "remote-off";
  const canCreateShared = !isGuest && eligibilityKind === "ready";
  const canManageShared = !isGuest && (eligibilityKind === "ready" || eligibilityKind === "remote-off");

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ ref: CanvasRef; value: string } | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<{ ref: CanvasRef; label: string } | null>(null);
  const [pendingSharedImage, setPendingSharedImage] = useState<ImageAttachment | null>(null);

  const privateFileRef = useRef<HTMLInputElement>(null);
  const sharedFileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (canListShared) void refreshSharedSketches(tabId);
  }, [canListShared, refreshSharedSketches, tabId]);

  // Newest first within each group, never reordered on pointer movement.
  const privateOrdered = useMemo(() => [...privateSheets].reverse(), [privateSheets]);
  const sharedOrdered = useMemo(() => [...sharedSheets].reverse(), [sharedSheets]);

  const privateNameCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of privateSheets) {
      const n = privateSheetDisplayName(s);
      counts.set(n, (counts.get(n) ?? 0) + 1);
    }
    return counts;
  }, [privateSheets]);

  const sharedNameCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of sharedSheets) {
      const n = sharedSheetDisplayName(s);
      counts.set(n, (counts.get(n) ?? 0) + 1);
    }
    return counts;
  }, [sharedSheets]);

  const selectSheet = (ref: CanvasRef): void => {
    openCanvas(tabId, ref);
    onClose();
    onSelected?.();
  };

  const run = async (action: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (cause) {
      setError(displayMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const handleRenameSubmit = async (): Promise<void> => {
    if (!renaming) return;
    const check = validateCanvasTitle(renaming.value);
    if (!check.ok) {
      setError(check.error);
      return;
    }
    if (renaming.ref.kind === "private") {
      renamePrivateCanvas(tabId, renaming.ref.id, check.title);
      setRenaming(null);
      setError(null);
      return;
    }
    if (renaming.ref.kind === "solo") {
      const targetId = renaming.ref.id;
      await run(async () => {
        await renameSoloSketch(tabId, targetId, check.title);
        setRenaming(null);
      });
      return;
    }
    const targetId = renaming.ref.id;
    await run(async () => {
      await renameSharedSketch(tabId, targetId, check.title);
      setRenaming(null);
    });
  };

  const handleConfirmRemove = async (): Promise<void> => {
    if (!confirmRemove) return;
    const target = confirmRemove.ref;
    if (target.kind === "private") {
      removePrivateCanvas(tabId, target.id);
      setConfirmRemove(null);
      return;
    }
    if (target.kind === "solo") {
      const targetId = target.id;
      await run(async () => {
        await removeSoloSketch(tabId, targetId);
        setConfirmRemove(null);
      });
      return;
    }
    const targetId = target.id;
    await run(async () => {
      await removeSharedSketch(tabId, targetId);
      setConfirmRemove(null);
    });
  };

  const handlePrivateImagePick = async (files: FileList | null): Promise<void> => {
    if (!files || files.length === 0) return;
    await run(async () => {
      const { images, rejected } = await readImageFiles(files);
      if (images.length === 0 && rejected.length > 0) throw new Error(rejected[0]);
      if (images.length === 0) return;
      await newPrivateCanvas(tabId, images[0]);
      onClose();
      onSelected?.();
    });
  };

  const handleSharedImagePick = async (files: FileList | null): Promise<void> => {
    if (!files || files.length === 0) return;
    await run(async () => {
      const { images, rejected } = await readImageFiles(files);
      if (images.length === 0 && rejected.length > 0) throw new Error(rejected[0]);
      if (images.length === 0) return;
      setPendingSharedImage(images[0]);
    });
  };

  return (
    <div className="flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-3 text-xs text-ink" role="dialog" aria-label="Canvas switcher">
      {!isGuest && (
        <div className="flex flex-col gap-1.5">
          <div className="flex flex-wrap gap-1.5">
            <Button
              size="xs"
              variant="solid"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await newPrivateCanvas(tabId, null);
                  onClose();
                  onSelected?.();
                })
              }
            >
              New private canvas
            </Button>
            <Button
              size="xs"
              variant="ghost"
              disabled={busy}
              onClick={() => privateFileRef.current?.click()}
            >
              From image…
            </Button>
            <input
              ref={privateFileRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                void handlePrivateImagePick(e.target.files);
                e.target.value = "";
              }}
            />
          </div>

          {canCreateShared && (
            <div className="flex flex-col gap-1">
              <div className="flex flex-wrap gap-1.5">
                <Button
                  size="xs"
                  variant="solid"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await createSharedSketch(tabId, null);
                      onClose();
                      onSelected?.();
                    })
                  }
                >
                  New shared canvas
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => sharedFileRef.current?.click()}
                >
                  Shared from image…
                </Button>
                <input
                  ref={sharedFileRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => {
                    void handleSharedImagePick(e.target.files);
                    e.target.value = "";
                  }}
                />
              </div>
              <p className="text-[11px] text-ink-soft">
                Shared canvases are visible to current and future session participants and viewers.
              </p>
            </div>
          )}

          {eligibilityKind === "flag-off" && (
            <p className="text-[11px] text-ink-soft">
              Enable Multiplayer in Settings to create shared canvases.
            </p>
          )}
          {eligibilityKind === "remote-off" && (
            <p className="text-[11px] text-ink-soft">
              Enable Managed HTTPS or Remote access in Settings to share new canvases.
            </p>
          )}
        </div>
      )}

      {pendingSharedImage && (
        <div className="flex flex-col gap-2 rounded border border-line bg-raised p-2.5">
          <p className="font-medium text-ink">Share this image with the session?</p>
          <p className="text-[11px] text-ink-mid">
            Everyone in this session can see this image. Collaborators can draw on it.
          </p>
          <div className="flex justify-end gap-1.5">
            <Button size="xs" variant="ghost" disabled={busy} onClick={() => setPendingSharedImage(null)}>
              Cancel
            </Button>
            <Button
              size="xs"
              variant="solid"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const img = pendingSharedImage;
                  await createSharedSketch(tabId, img);
                  setPendingSharedImage(null);
                  onClose();
                  onSelected?.();
                })
              }
            >
              Share image
            </Button>
          </div>
        </div>
      )}

      {confirmRemove && (
        <div className="flex flex-col gap-2 rounded border border-rose/40 bg-raised p-2.5">
          <p className="font-medium text-ink">
            {confirmRemove.ref.kind === "private" ? "Discard private canvas?" : "Delete for everyone?"}
          </p>
          <p className="text-[11px] text-ink-mid">
            {confirmRemove.ref.kind === "private"
              ? `“${confirmRemove.label}” will be discarded from this window.`
              : `“${confirmRemove.label}” will be permanently deleted for everyone in this session.`}
          </p>
          <div className="flex justify-end gap-1.5">
            <Button size="xs" variant="ghost" disabled={busy} onClick={() => setConfirmRemove(null)}>
              Cancel
            </Button>
            <Button size="xs" variant="solid" disabled={busy} onClick={() => void handleConfirmRemove()}>
              {confirmRemove.ref.kind === "private" ? "Discard private canvas" : "Delete for everyone"}
            </Button>
          </div>
        </div>
      )}

      {renaming && (
        <form
          className="flex flex-col gap-1.5 rounded border border-line bg-raised p-2"
          onSubmit={(e) => {
            e.preventDefault();
            void handleRenameSubmit();
          }}
        >
          <Label>Rename canvas</Label>
          <input
            type="text"
            value={renaming.value}
            onChange={(e) => setRenaming({ ...renaming, value: e.target.value })}
            autoFocus
            maxLength={80}
            aria-label="Canvas name"
            className="w-full rounded border border-line bg-surface px-2 py-1 text-xs text-ink outline-none focus:border-signal"
          />
          <div className="flex justify-end gap-1.5">
            <Button type="button" size="xs" variant="ghost" disabled={busy} onClick={() => setRenaming(null)}>
              Cancel
            </Button>
            <Button type="submit" size="xs" variant="solid" disabled={busy}>
              Save
            </Button>
          </div>
        </form>
      )}

      {error && (
        <p role="alert" className="text-[11px] text-rose">
          {error}
        </p>
      )}

      <div className="flex max-h-80 flex-col gap-3 overflow-y-auto pr-0.5">
        {!isGuest && (
          <section className="flex flex-col gap-1">
            <div className="flex items-center justify-between">
              <Label>Only you</Label>
              <span className="text-[10px] text-ink-soft">This window</span>
            </div>
            {privateOrdered.length === 0 ? (
              <p className="py-1 text-[11px] text-ink-soft">No private canvases yet.</p>
            ) : (
              privateOrdered.map((sheet) => {
                const name = privateSheetDisplayName(sheet);
                const dup = (privateNameCounts.get(name) ?? 0) > 1;
                const isSelected = selected?.kind === "private" && selected.id === sheet.id;
                const rowKey = `private:${sheet.id}`;
                return (
                  <div
                    key={sheet.id}
                    className={`flex items-center gap-2 rounded border px-1.5 py-1 ${
                      isSelected ? "border-signal/60 bg-signal/10" : "border-transparent hover:bg-raised"
                    }`}
                  >
                    <button
                      type="button"
                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                      onClick={() => selectSheet({ kind: "private", id: sheet.id })}
                    >
                      <PrivatePreview sheet={sheet} />
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium text-ink">
                          {name}
                          {dup && <span className="ml-1 text-[10px] text-ink-soft">#{sheet.number}</span>}
                        </div>
                        <div className="text-[10px] text-ink-soft">Only you</div>
                      </div>
                      {isSelected && (
                        <span className="text-signal" aria-label="Current canvas">
                          ✓
                        </span>
                      )}
                    </button>
                    <div className="relative shrink-0">
                      <Button
                        size="xs"
                        variant="ghost"
                        aria-label={`More actions for ${name}`}
                        onClick={() => setMenuFor(menuFor === rowKey ? null : rowKey)}
                      >
                        ⋯
                      </Button>
                      {menuFor === rowKey && (
                        <div className="absolute right-0 top-full z-20 mt-1 flex w-32 flex-col rounded border border-line bg-surface p-1 shadow-lg">
                          <button
                            type="button"
                            className="rounded px-2 py-1 text-left hover:bg-raised"
                            onClick={() => {
                              setMenuFor(null);
                              setRenaming({ ref: { kind: "private", id: sheet.id }, value: name });
                            }}
                          >
                            Rename
                          </button>
                          <button
                            type="button"
                            className="rounded px-2 py-1 text-left hover:bg-raised"
                            onClick={() => {
                              setMenuFor(null);
                              setConfirmCopyPrivate({ id: sheet.id, name });
                            }}
                          >
                            Copy to You + agent…
                          </button>
                          <button
                            type="button"
                            className="rounded px-2 py-1 text-left text-rose hover:bg-raised"
                            onClick={() => {
                              setMenuFor(null);
                              setConfirmRemove({ ref: { kind: "private", id: sheet.id }, label: name });
                            }}
                          >
                            Remove
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </section>
        )}

        {!isGuest && (
          <section className="flex flex-col gap-1.5 border-t border-line/50 pt-2">
            <div className="flex items-center justify-between gap-2">
              <Label>You + agent</Label>
              <div className="flex items-center gap-1" role="group" aria-label="All You + agent canvases in this session">
                {(["off", "view", "edit"] as const satisfies readonly SoloSketchAccessLevel[]).map((lvl) => {
                  const active = (soloAccess?.level ?? "off") === lvl;
                  return (
                    <Button
                      key={lvl}
                      size="xs"
                      variant={active ? "solid" : "ghost"}
                      disabled={busy || (lvl !== "off" && soloAccess?.blockedReason != null)}
                      onClick={() =>
                        void run(async () => {
                          const res = await setSoloSketchAccess(tabId, lvl);
                          if (res.error) setError(res.error);
                        })
                      }
                    >
                      {lvl === "off" ? "Off" : lvl === "view" ? "View" : "Edit"}
                    </Button>
                  );
                })}
              </div>
            </div>
            <p className="text-[10px] text-ink-soft">
              All You + agent canvases in this session. Switching sessions drops agent access until re-enabled.
            </p>
            {soloAccess?.blockedReason && (
              <p className="text-[10px] text-amber-500">{soloAccess.blockedReason}</p>
            )}
            <div className="flex flex-wrap gap-1.5">
              <Button
                size="xs"
                variant="ghost"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await createSoloSketch(tabId, null, null);
                    onClose();
                    onSelected?.();
                  })
                }
              >
                New blank
              </Button>
              <Button
                size="xs"
                variant="ghost"
                disabled={busy}
                onClick={() => soloFileRef.current?.click()}
              >
                From image…
              </Button>
              <input
                ref={soloFileRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  const files = e.target.files;
                  e.target.value = "";
                  if (!files || files.length === 0) return;
                  void run(async () => {
                    const { images, rejected } = await readImageFiles(files);
                    if (images.length === 0 && rejected.length > 0) throw new Error(rejected[0]);
                    if (images.length === 0) return;
                    await createSoloSketch(tabId, images[0]!, null);
                    onClose();
                    onSelected?.();
                  });
                }}
              />
            </div>

            {confirmCopyPrivate && (
              <div className="flex flex-col gap-1.5 rounded border border-line bg-raised p-2 text-[11px]">
                <p className="font-medium text-ink">Copy “{confirmCopyPrivate.name}” to You + agent?</p>
                <p className="text-[10px] text-ink-soft">
                  Copies individual marks and base image independently; your private canvas stays unchanged.
                  Live agent access for all You + agent canvases in this session is currently{" "}
                  <strong>{(soloAccess?.level ?? "off").toUpperCase()}</strong>.
                </p>
                <div className="flex flex-wrap gap-1.5">
                  <Button
                    size="xs"
                    variant="solid"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        await copyPrivateToSoloSketch(tabId, confirmCopyPrivate.id);
                        setConfirmCopyPrivate(null);
                        onClose();
                        onSelected?.();
                      })
                    }
                  >
                    Copy
                  </Button>
                  {(soloAccess?.level ?? "off") === "off" && !soloAccess?.blockedReason && (
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          await copyPrivateToSoloSketch(tabId, confirmCopyPrivate.id);
                          await setSoloSketchAccess(tabId, "edit");
                          setConfirmCopyPrivate(null);
                          onClose();
                          onSelected?.();
                        })
                      }
                    >
                      Copy &amp; allow Edit
                    </Button>
                  )}
                  <Button size="xs" variant="ghost" disabled={busy} onClick={() => setConfirmCopyPrivate(null)}>
                    Cancel
                  </Button>
                </div>
              </div>
            )}

            {soloSheets.length === 0 ? (
              <p className="py-1 text-[11px] text-ink-soft">No You + agent canvases yet.</p>
            ) : (
              soloSheets.map((sheet) => {
                const name = soloSheetDisplayName(sheet);
                const isSelected = selected?.kind === "solo" && selected.id === sheet.sketchId;
                const rowKey = `solo:${sheet.sketchId}`;
                return (
                  <div
                    key={sheet.sketchId}
                    className={`flex items-center gap-2 rounded border px-1.5 py-1 ${
                      isSelected ? "border-signal/60 bg-signal/10" : "border-transparent hover:bg-raised"
                    }`}
                  >
                    <button
                      type="button"
                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                      onClick={() => selectSheet({ kind: "solo", id: sheet.sketchId })}
                    >
                      <div className="flex h-10 w-16 shrink-0 items-center justify-center rounded border border-line bg-sunken text-[10px] text-ink-soft">
                        #{sheet.number}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium text-ink">{name}</div>
                        <div className="text-[10px] text-ink-soft">
                          You + agent · r{sheet.revision}
                        </div>
                      </div>
                      {isSelected && (
                        <span className="text-signal" aria-label="Current canvas">
                          ✓
                        </span>
                      )}
                    </button>
                    <div className="relative shrink-0">
                      <Button
                        size="xs"
                        variant="ghost"
                        aria-label={`More actions for ${name}`}
                        onClick={() => setMenuFor(menuFor === rowKey ? null : rowKey)}
                      >
                        ⋯
                      </Button>
                      {menuFor === rowKey && (
                        <div className="absolute right-0 top-full z-20 mt-1 flex w-32 flex-col rounded border border-line bg-surface p-1 shadow-lg">
                          <button
                            type="button"
                            className="rounded px-2 py-1 text-left hover:bg-raised"
                            onClick={() => {
                              setMenuFor(null);
                              setRenaming({ ref: { kind: "solo", id: sheet.sketchId }, value: name });
                            }}
                          >
                            Rename
                          </button>
                          <button
                            type="button"
                            className="rounded px-2 py-1 text-left text-rose hover:bg-raised"
                            onClick={() => {
                              setMenuFor(null);
                              setConfirmRemove({ ref: { kind: "solo", id: sheet.sketchId }, label: name });
                            }}
                          >
                            Remove
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </section>
        )}

        {canListShared && (
          <section className="flex flex-col gap-1">
            <div className="flex items-center justify-between">
              <Label>Shared with session</Label>
              {canManageShared && (
                <button
                  type="button"
                  className="text-[11px] text-signal hover:underline"
                  onClick={() => {
                    onClose();
                    openNativeShareDialog(tabId);
                  }}
                >
                  Manage access
                </button>
              )}
            </div>
            {sharedOrdered.length === 0 ? (
              <p className="py-1 text-[11px] text-ink-soft">
                {isGuest ? "The host hasn’t shared a canvas yet." : "No shared canvases yet."}
              </p>
            ) : (
              sharedOrdered.map((sheet) => {
                const name = sharedSheetDisplayName(sheet);
                const dup = (sharedNameCounts.get(name) ?? 0) > 1;
                const isSelected = selected?.kind === "shared" && selected.id === sheet.sketchId;
                const rowKey = `shared:${sheet.sketchId}`;
                const sheetAct = activities.filter((a) => a.sketchId === sheet.sketchId);
                return (
                  <div
                    key={sheet.sketchId}
                    className={`flex items-center gap-2 rounded border px-1.5 py-1 ${
                      isSelected ? "border-signal/60 bg-signal/10" : "border-transparent hover:bg-raised"
                    }`}
                  >
                    <button
                      type="button"
                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                      onClick={() => selectSheet({ kind: "shared", id: sheet.sketchId })}
                    >
                      <SharedPreview tabId={tabId} sheet={sheet} />
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium text-ink">
                          {name}
                          {dup && <span className="ml-1 text-[10px] text-ink-soft">#{sheet.number}</span>}
                        </div>
                        <div className="truncate text-[10px] text-ink-soft">
                          {sheetAct.length > 0
                            ? `${sheetAct[0].authorName} is ${sheetAct[0].drawing ? "drawing" : "pointing"}${
                                sheetAct.length > 1 ? ` +${sheetAct.length - 1}` : ""
                              }`
                            : "Shared with session"}
                        </div>
                      </div>
                      {isSelected && (
                        <span className="text-signal" aria-label="Current canvas">
                          ✓
                        </span>
                      )}
                    </button>
                    {canManageShared && (
                      <div className="relative shrink-0">
                        <Button
                          size="xs"
                          variant="ghost"
                          aria-label={`More actions for ${name}`}
                          onClick={() => setMenuFor(menuFor === rowKey ? null : rowKey)}
                        >
                          ⋯
                        </Button>
                        {menuFor === rowKey && (
                          <div className="absolute right-0 top-full z-20 mt-1 flex w-32 flex-col rounded border border-line bg-surface p-1 shadow-lg">
                            <button
                              type="button"
                              className="rounded px-2 py-1 text-left hover:bg-raised"
                              onClick={() => {
                                setMenuFor(null);
                                setRenaming({ ref: { kind: "shared", id: sheet.sketchId }, value: name });
                              }}
                            >
                              Rename
                            </button>
                            <button
                              type="button"
                              className="rounded px-2 py-1 text-left text-rose hover:bg-raised"
                              onClick={() => {
                                setMenuFor(null);
                                setConfirmRemove({ ref: { kind: "shared", id: sheet.sketchId }, label: name });
                              }}
                            >
                              Remove
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </section>
        )}
      </div>
    </div>
  );
}
