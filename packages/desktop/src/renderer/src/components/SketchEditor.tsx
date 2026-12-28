import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import {
  applySketchOp,
  commitSketch,
  fitSketchSize,
  nextSketchZ,
  redoSketch,
  SKETCH_COLORS,
  SKETCH_LINE_HEIGHT,
  SKETCH_TEXT,
  sketchUnit,
  startSketch,
  undoSketch,
  type SketchBody,
  type SketchColor,
  type SketchDoc,
  type SketchSession,
  type SketchWidth,
} from "@omp-ui/core/sketch";
import type { ImageAttachment } from "@omp-ui/core/types";
import { cn } from "../lib/cn";
import { formatHotkey, matchesHotkey } from "../lib/hotkeys";
import { randomId } from "../lib/random-id";
import { exportSketch, loadSketchBase, sketchSourceOf } from "../lib/sketch-image";
import { paintSketch, paintSketchItems, placeSketchText, SKETCH_HEX, sketchFont } from "../lib/sketch-paint";
import {
  extendGesture,
  gestureBody,
  sketchPointAt,
  startGesture,
  type SketchGesture,
  type SketchPoint,
  type SketchTool,
} from "../lib/sketch-pointer";
import { Button, ChoiceCapsule, IconButton, IconClose, Modal, type ChoiceCapsuleOption } from "./ui";

const BLANK_DOC: SketchDoc = { width: 1600, height: 1000, items: [] };
/** 8K UHD: the most pixels one on-screen canvas may hold. */
const MAX_CANVAS_PIXELS = 33_177_600;
/** Small crops open enlarged, up to this scale. */
const MAX_FIT_SCALE = 4;
const MAX_TEXT_LENGTH = 500;
const NOTHING_ERASED: readonly string[] = [];

type EditorTool = SketchTool | "move";

const TOOLS: readonly { value: SketchTool; label: string; key: string }[] = [
  { value: "pen", label: "Pen", key: "p" },
  { value: "arrow", label: "Arrow", key: "a" },
  { value: "box", label: "Box", key: "b" },
  { value: "text", label: "Text", key: "t" },
  { value: "eraser", label: "Eraser", key: "e" },
];
const FIT_TOOLS: readonly ChoiceCapsuleOption<EditorTool>[] = TOOLS.map(({ value, label, key }) => ({
  value,
  label,
  title: `${label} (${formatHotkey(key)})`,
}));
const ACTUAL_TOOLS: readonly ChoiceCapsuleOption<EditorTool>[] = [
  ...FIT_TOOLS,
  { value: "move", label: "Move", title: "Scroll by touch without drawing" },
];
const WIDTHS: readonly ChoiceCapsuleOption<SketchWidth>[] = [
  { value: "thin", label: "Thin" },
  { value: "medium", label: "Medium" },
  { value: "thick", label: "Thick" },
];
const COLOR_LABEL: Record<SketchColor, string> = {
  ink: "Black",
  white: "White",
  red: "Red",
  orange: "Orange",
  green: "Green",
  blue: "Blue",
};

/** What the editor opened with. */
interface Sheet {
  readonly image: HTMLImageElement | null;
  readonly doc: SketchDoc;
}

interface OpenText extends SketchPoint {
  readonly color: SketchColor;
  readonly width: SketchWidth;
  readonly value: string;
}

function usePixelRatio(): number {
  const [ratio, setRatio] = useState(window.devicePixelRatio);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const query = window.matchMedia(`(resolution: ${ratio}dppx)`);
    const onChange = (): void => setRatio(window.devicePixelRatio);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, [ratio]);
  return ratio;
}

/** The text box in view pixels, laid out by the same rules the committed mark will follow. */
function textFrame(ctx: CanvasRenderingContext2D, doc: SketchDoc, scale: number, text: OpenText) {
  const size = SKETCH_TEXT[text.width] * sketchUnit(doc);
  const placed = placeSketchText(ctx, doc, text.width, text, text.value);
  const lines = placed.text.split("\n");
  ctx.save();
  ctx.font = sketchFont(doc, text.width);
  // One spare em keeps the caret and the next letter on the line.
  const width = Math.min(doc.width, Math.max(...lines.map((line) => ctx.measureText(line).width)) + size);
  // Canvas "top" and a CSS line box put the baseline at different heights.
  // Shift by the difference, or the text would jump when it is committed.
  ctx.textBaseline = "top";
  const aboveTop = ctx.measureText("x").fontBoundingBoxAscent;
  ctx.textBaseline = "alphabetic";
  const { fontBoundingBoxAscent: ascent, fontBoundingBoxDescent: descent } = ctx.measureText("x");
  ctx.restore();
  const shift = ascent - aboveTop - (size * SKETCH_LINE_HEIGHT + ascent - descent) / 2;
  return {
    left: Math.min(placed.x, doc.width - width) * scale,
    top: (placed.y + shift) * scale,
    width: width * scale,
    height: lines.length * size * SKETCH_LINE_HEIGHT * scale,
  };
}

/**
 * Draws over an image, or on a blank sheet, and returns one flattened image.
 * `base` is read once: every open mounts a new editor. It must not import the
 * store, because ImageViewer.test.tsx loads it before the backend is stubbed.
 */
export function SketchEditor({
  base,
  doneLabel,
  onDone,
  onClose,
}: {
  /** Null opens a blank sheet. */
  base: ImageAttachment | null;
  doneLabel: "Save markup" | "Add to prompt";
  onDone: (image: ImageAttachment) => void;
  onClose: () => void;
}): ReactNode {
  const titleId = useId();
  const questionId = useId();
  const [source] = useState(() => (base === null ? { base: null, doc: BLANK_DOC } : sketchSourceOf(base)));
  /** The picture under the marks. A saved markup reopens on its original, which can be a blank sheet. */
  const original = source === undefined ? base : source.base;
  const blank = original === null;

  const [sheet, setSheet] = useState<Sheet | null>(() =>
    source !== undefined && blank ? { image: null, doc: source.doc } : null,
  );
  const [failed, setFailed] = useState(false);
  const [session, setSession] = useState<SketchSession | null>(() => (sheet === null ? null : startSketch(sheet.doc)));
  const [tool, setTool] = useState<EditorTool>("pen");
  const [color, setColor] = useState<SketchColor>(blank ? "ink" : "red");
  const [width, setWidth] = useState<SketchWidth>("medium");
  const [actual, setActual] = useState(false);
  const [available, setAvailable] = useState({ width: 0, height: 0 });
  const [erased, setErased] = useState(NOTHING_ERASED);
  const [openText, setOpenText] = useState<OpenText | null>(null);
  const [asking, setAsking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fontLoads, setFontLoads] = useState(0);
  const ratio = usePixelRatio();

  // Several steps can run inside one event (blur, then click, then finish), so
  // whatever they hand each other lives in refs. State only mirrors it for paint.
  const latest = useRef(session);
  const typing = useRef<OpenText | null>(null);
  const gesture = useRef<SketchGesture | null>(null);
  const busy = useRef(false);
  const finished = useRef(false);
  const mounted = useRef(false);
  const frame = useRef(0);

  const surface = useRef<HTMLDivElement>(null);
  const area = useRef<HTMLDivElement>(null);
  const footer = useRef<HTMLElement>(null);
  const sheetCanvas = useRef<HTMLCanvasElement>(null);
  const markCanvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      cancelAnimationFrame(frame.current);
      frame.current = 0;
    };
  }, []);

  useEffect(() => {
    if (original === null) return;
    let live = true;
    loadSketchBase(original).then(
      (image) => {
        if (!live) return;
        const doc = source?.doc ?? { ...fitSketchSize(image.naturalWidth, image.naturalHeight), items: [] };
        latest.current = startSketch(doc);
        setSession(latest.current);
        setSheet({ image, doc });
      },
      () => {
        if (live) setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, []);

  // clientWidth, not a client rect: the dialog opens with a scale animation.
  useLayoutEffect(() => {
    const element = area.current!;
    const measure = (): void => {
      const next = { width: element.clientWidth, height: element.clientHeight };
      setAvailable((now) => (now.width === next.width && now.height === next.height ? now : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [actual]);

  const doc = session?.doc ?? null;
  const shown = useMemo(() => (doc === null ? null : applySketchOp(doc, { type: "remove", ids: erased })), [doc, erased]);

  const size = sheet?.doc ?? BLANK_DOC;
  const scale =
    actual || available.width === 0 || available.height === 0
      ? 1
      : Math.min(available.width / size.width, available.height / size.height, MAX_FIT_SCALE);
  const viewWidth = size.width * scale;
  const viewHeight = size.height * scale;
  const density = Math.min(ratio, Math.sqrt(MAX_CANVAS_PIXELS / (viewWidth * viewHeight)));
  const pixelWidth = Math.max(1, Math.floor(viewWidth * density));
  const pixelHeight = Math.max(1, Math.floor(viewHeight * density));

  const paintMark = (): void => {
    const canvas = markCanvas.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const current = gesture.current;
    const body = current === null ? null : gestureBody(current);
    if (current === null || body === null) return;
    ctx.setTransform(canvas.width / size.width, 0, 0, canvas.height / size.height, 0, 0);
    paintSketchItems(ctx, size, [{ ...body, id: "", z: 0, color: current.color, width: current.width }], !blank);
  };

  const scheduleMark = (): void => {
    if (frame.current !== 0) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      paintMark();
    });
  };

  useLayoutEffect(() => {
    if (sheet === null || shown === null) return;
    // Assigning a canvas size clears it even when the value is the same.
    for (const canvas of [sheetCanvas.current!, markCanvas.current!]) {
      if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
      if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
    }
    const ctx = sheetCanvas.current!.getContext("2d");
    if (ctx !== null) {
      ctx.setTransform(pixelWidth / shown.width, 0, 0, pixelHeight / shown.height, 0, 0);
      paintSketch(ctx, shown, sheet.image);
    }
    paintMark();
  }, [sheet, shown, pixelWidth, pixelHeight, fontLoads]);

  // Canvas text paints in a fallback font until the webfont arrives, and does
  // not repaint by itself.
  useEffect(() => {
    // jsdom has no FontFaceSet.
    const fonts = document.fonts as FontFaceSet | undefined;
    if (doc === null || fonts === undefined) return;
    const loads = doc.items.flatMap((item) => {
      if (item.kind !== "text") return [];
      const font = sketchFont(doc, item.width);
      return fonts.check(font, item.text) ? [] : [fonts.load(font, item.text)];
    });
    if (loads.length === 0) return;
    let live = true;
    void Promise.allSettled(loads).then(() => {
      if (live) setFontLoads((count) => count + 1);
    });
    return () => {
      live = false;
    };
  }, [doc]);

  // A focused control that unmounts or becomes disabled drops focus to the
  // body, where the key handler below would no longer hear anything.
  const keepFocus = (): void => {
    const host = surface.current;
    const active = document.activeElement;
    if (host === null) return;
    if (active === null || active === document.body || (host.contains(active) && active.matches(":disabled"))) {
      host.focus({ preventScroll: true });
    }
  };
  useLayoutEffect(keepFocus);
  useLayoutEffect(() => {
    if (asking) footer.current?.querySelector("button")?.focus();
  }, [asking]);

  /** Every change to the drawing goes through here, so the ref and the state agree. */
  const update = (change: (session: SketchSession) => SketchSession): void => {
    if (latest.current === null || busy.current) return;
    const next = change(latest.current);
    if (next === latest.current) return;
    latest.current = next;
    setSession(next);
    setAsking(false);
    setError(null);
  };
  const addMark = (body: SketchBody, style: { color: SketchColor; width: SketchWidth }): void =>
    update((now) =>
      commitSketch(now, {
        type: "add",
        items: [{ ...body, id: randomId(), z: nextSketchZ(now.doc), color: style.color, width: style.width }],
      }),
    );

  const changeText = (next: OpenText | null): void => {
    typing.current = next;
    setOpenText(next);
  };

  /** Closes the text box and keeps what it holds. False when none was open. */
  const commitText = (): boolean => {
    const text = typing.current;
    if (text === null) return false;
    changeText(null);
    if (text.value.trim() === "") return true;
    const ctx = sheetCanvas.current?.getContext("2d");
    const placed = ctx
      ? placeSketchText(ctx, size, text.width, text, text.value)
      : { x: text.x, y: text.y, text: text.value };
    addMark({ kind: "text", ...placed }, text);
    return true;
  };

  const dropGesture = (): void => {
    gesture.current = null;
    setErased(NOTHING_ERASED);
    scheduleMark();
  };

  const commitGesture = (): void => {
    const current = gesture.current;
    if (current === null) return;
    dropGesture();
    if (current.tool === "eraser") {
      update((now) => commitSketch(now, { type: "remove", ids: current.erased }));
      return;
    }
    const body = gestureBody(current);
    if (body !== null) addMark(body, current);
  };

  const isChanged = (): boolean => {
    if (latest.current === null || sheet === null) return false;
    // Undo and redo put the same item objects back, so identity is enough.
    const now = latest.current.doc.items;
    const before = sheet.doc.items;
    return now.length !== before.length || now.some((item, i) => item !== before[i]);
  };

  const finish = async (): Promise<void> => {
    if (busy.current) return;
    commitText();
    commitGesture();
    if (latest.current === null || sheet === null) return;
    const drawing = latest.current.doc;
    const empty = drawing.items.length === 0;
    if (empty && original === null) return;
    busy.current = true;
    if (base !== null && !isChanged()) {
      finished.current = true;
      onDone(base);
      return;
    }
    if (empty && original !== null) {
      finished.current = true;
      onDone(original);
      return;
    }
    setSaving(true);
    setAsking(false);
    setError(null);
    try {
      const image = await exportSketch({ base: original, doc: drawing }, sheet.image);
      if (!mounted.current) return;
      finished.current = true;
      onDone(image);
    } catch (cause) {
      if (!mounted.current) return;
      busy.current = false;
      finished.current = false;
      setSaving(false);
      setError(cause instanceof Error ? cause.message : "The drawing could not be saved.");
    }
  };

  const requestClose = (): void => {
    if (busy.current) return;
    if (!commitText()) {
      if (gesture.current !== null) dropGesture();
      else if (asking) setAsking(false);
      else if (isChanged()) setAsking(true);
      else {
        onClose();
        return;
      }
    }
    // Modal's own close button sits outside the key handler.
    surface.current?.focus({ preventScroll: true });
  };

  const onKeyDown = (event: ReactKeyboardEvent): void => {
    const key = event.nativeEvent;
    const pressed = (combo: string): boolean => matchesHotkey(key, combo);
    if (pressed("mod+enter")) {
      void finish();
    } else if (typing.current !== null) {
      // Safari reports the Enter that ends a composition as key code 229.
      if (!pressed("enter") || key.keyCode === 229) return;
      commitText();
    } else if (pressed("mod+z")) {
      update(undoSketch);
    } else if (pressed("mod+shift+z") || pressed("mod+y")) {
      update(redoSketch);
    } else {
      const next = TOOLS.find((option) => pressed(option.key));
      if (next === undefined) return;
      setTool(next.value);
    }
    event.preventDefault();
    event.stopPropagation();
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    if (!event.isPrimary || event.button !== 0) return;
    const closedText = commitText();
    surface.current?.focus({ preventScroll: true });
    if (closedText || busy.current || tool === "move" || latest.current === null) return;
    if (gesture.current !== null && gesture.current.pointerId !== event.pointerId) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const rect = event.currentTarget.getBoundingClientRect();
    const started = startGesture(
      { pointerId: event.pointerId, tool, color, width, pixel: size.width / rect.width },
      latest.current.doc,
      sketchPointAt(event, rect, size),
    );
    gesture.current = started;
    setErased(started.erased);
    scheduleMark();
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    const current = gesture.current;
    if (current === null || current.pointerId !== event.pointerId || latest.current === null) return;
    const rect = event.currentTarget.getBoundingClientRect();
    current.pixel = size.width / rect.width;
    // Untrusted events and pointerup report an empty list.
    const coalesced = event.nativeEvent.getCoalescedEvents?.() ?? [];
    for (const sample of coalesced.length > 0 ? coalesced : [event.nativeEvent]) {
      extendGesture(current, latest.current.doc, sketchPointAt(sample, rect, size));
    }
    if (current.tool === "eraser") setErased(current.erased);
    else scheduleMark();
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    const current = gesture.current;
    if (current === null || current.pointerId !== event.pointerId) return;
    onPointerMove(event);
    commitGesture();
    if (current.tool === "text") {
      const [x, y] = current.points as [number, number];
      changeText({ x, y, color: current.color, width: current.width, value: "" });
    }
  };

  const textContext = openText === null ? null : sheetCanvas.current?.getContext("2d");
  const locked = saving || session === null;
  const nothingToAdd = blank && doc?.items.length === 0 && (openText === null || openText.value.trim() === "");

  return (
    <Modal
      onClose={requestClose}
      restoreFocusTo={() =>
        finished.current
          ? ([
              ...document.querySelectorAll<HTMLElement>(
                '[data-composer-input]:not([disabled]):not([aria-disabled="true"])',
              ),
            ].find((input) => input.closest<HTMLElement>("[data-tab-id]")?.style.display !== "none") ?? null)
          : null
      }
      labelledBy={titleId}
      width="w-[min(1400px,96vw)]"
      mobile="fullscreen"
      className="flex h-[min(92dvh,var(--app-viewport-height,92dvh))] max-h-[min(92dvh,var(--app-viewport-height,92dvh))] flex-col max-[899px]:[&>.compact-modal-close]:size-11"
    >
      <div
        ref={surface}
        tabIndex={-1}
        data-modal-initial-focus
        data-focus-ring="none"
        className="flex min-h-0 flex-1 flex-col"
        onKeyDown={onKeyDown}
        onBlur={(event) => {
          // A press on the backdrop moves focus to the body after this event.
          if (event.relatedTarget === null) requestAnimationFrame(keepFocus);
        }}
      >
        <header className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-2 max-[899px]:min-h-15 max-[899px]:pr-15">
          <h2 id={titleId} className="shrink-0 text-xs font-semibold text-ink">
            {blank ? "Draw a sketch" : "Mark up image"}
          </h2>
          <span className="min-w-0 flex-1 truncate font-mono text-xs text-ink-faint">
            {sheet !== null && `${size.width} × ${size.height} px`}
          </span>
          {!failed && (
            <Button
              disabled={locked}
              onClick={() => {
                setActual(!actual);
                if (tool === "move") setTool("pen");
              }}
              className="max-[899px]:min-h-11"
            >
              {actual ? "Fit to window" : "Actual size"}
            </Button>
          )}
          {/* Modal shows its own close button under the compact shell's 899px rule. */}
          <IconButton label="Close dialog" disabled={saving} onClick={requestClose} className="max-[899px]:hidden">
            <IconClose />
          </IconButton>
        </header>

        {!failed && (
          <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-3 py-2">
            <ChoiceCapsule
              label="Tool"
              value={tool}
              options={actual ? ACTUAL_TOOLS : FIT_TOOLS}
              onChange={setTool}
              disabled={locked}
              optionClassName="max-[899px]:min-h-11 max-[899px]:min-w-11"
            />
            <div role="group" aria-label="Color" className="flex items-center gap-0.5">
              {SKETCH_COLORS.filter((name) => !blank || name !== "white").map((name) => (
                <IconButton
                  key={name}
                  label={COLOR_LABEL[name]}
                  pressed={color === name}
                  disabled={locked}
                  onClick={() => setColor(name)}
                  className={cn("max-[899px]:size-11", color === name && "ring-1 ring-inset ring-ink-mid")}
                >
                  <span
                    aria-hidden
                    className="size-3.5 rounded-full border border-line-strong"
                    style={{ backgroundColor: SKETCH_HEX[name] }}
                  />
                </IconButton>
              ))}
            </div>
            <ChoiceCapsule
              label="Width"
              value={width}
              options={WIDTHS}
              onChange={setWidth}
              disabled={locked}
              optionClassName="max-[899px]:min-h-11 max-[899px]:min-w-11"
            />
            <div className="flex items-center gap-2">
              <Button
                title="Undo"
                keys={formatHotkey("mod+z")}
                disabled={locked || session.undo.length === 0}
                onClick={() => update(undoSketch)}
                className="max-[899px]:min-h-11"
              >
                Undo
              </Button>
              <Button
                title="Redo"
                keys={formatHotkey("mod+shift+z")}
                disabled={locked || session.redo.length === 0}
                onClick={() => update(redoSketch)}
                className="max-[899px]:min-h-11"
              >
                Redo
              </Button>
            </div>
          </div>
        )}

        <div className="flex min-h-0 flex-1 bg-sunken p-3">
          {/* Clip, not hidden, when fitted: focusing the text box must not scroll it. */}
          <div
            ref={area}
            className={cn(
              "min-h-0 min-w-0 flex-1",
              actual ? "overflow-auto overscroll-contain" : "overflow-clip [overflow-clip-margin:2px]",
            )}
          >
            <div className={cn("grid min-h-full min-w-full place-items-center", actual && "w-max")}>
              {failed ? (
                <p role="alert" className="text-sm text-ink-mid">
                  This image can't be opened for markup.
                </p>
              ) : sheet === null ? (
                <p role="status" className="text-sm text-ink-dim">
                  Opening image…
                </p>
              ) : (
                <div className="relative ring-1 ring-line-strong" style={{ width: viewWidth, height: viewHeight }}>
                  <canvas ref={sheetCanvas} aria-hidden className="absolute inset-0 size-full" />
                  <canvas
                    ref={markCanvas}
                    role="img"
                    aria-label="Drawing area"
                    className={cn(
                      "absolute inset-0 size-full",
                      tool === "move" ? "touch-auto" : "touch-none",
                      tool === "text" ? "cursor-text" : tool !== "move" && "cursor-crosshair",
                    )}
                    // The default would move focus. After a tap it runs later than
                    // pointerup, so it would close the text box that just opened.
                    onMouseDown={(event) => event.preventDefault()}
                    onPointerDown={onPointerDown}
                    onPointerMove={onPointerMove}
                    onPointerUp={onPointerUp}
                    onPointerCancel={(event) => {
                      if (gesture.current?.pointerId === event.pointerId) dropGesture();
                    }}
                  />
                  {openText !== null && (
                    <textarea
                      autoFocus
                      aria-label="Text"
                      maxLength={MAX_TEXT_LENGTH}
                      value={openText.value}
                      onChange={(event) => changeText({ ...openText, value: event.target.value })}
                      onBlur={commitText}
                      className="absolute m-0 resize-none overflow-hidden whitespace-pre-wrap border-0 bg-transparent p-0 ring-1 ring-signal [overflow-wrap:anywhere]"
                      style={{
                        ...(textContext && textFrame(textContext, size, scale, openText)),
                        font: sketchFont(size, openText.width),
                        fontSize: SKETCH_TEXT[openText.width] * sketchUnit(size) * scale,
                        lineHeight: SKETCH_LINE_HEIGHT,
                        // The app's font features do not apply to canvas text.
                        fontFeatureSettings: "normal",
                        color: SKETCH_HEX[openText.color],
                        textShadow: blank
                          ? undefined
                          : `0 0 3px ${SKETCH_HEX[openText.color === "white" ? "ink" : "white"]}`,
                      }}
                    />
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        <footer
          ref={footer}
          className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-line px-3 py-2"
        >
          {failed ? (
            <Button onClick={requestClose} className="max-[899px]:min-h-11">
              Close
            </Button>
          ) : asking ? (
            <div role="group" aria-labelledby={questionId} className="flex flex-wrap items-center justify-end gap-2">
              <p id={questionId} className="mr-1 text-sm text-ink">
                Discard this drawing?
              </p>
              <Button onClick={() => setAsking(false)} className="max-[899px]:min-h-11">
                Keep drawing
              </Button>
              <Button variant="solid" tone="rose" onClick={onClose} className="max-[899px]:min-h-11">
                Discard
              </Button>
            </div>
          ) : (
            <>
              {error !== null && (
                <p role="alert" className="min-w-0 flex-1 text-sm text-rose">
                  {error}
                </p>
              )}
              <Button disabled={saving} onClick={requestClose} className="max-[899px]:min-h-11">
                Cancel
              </Button>
              <Button
                variant="solid"
                disabled={locked || nothingToAdd}
                onClick={() => void finish()}
                className="max-[899px]:min-h-11"
              >
                {doneLabel}
              </Button>
            </>
          )}
        </footer>
      </div>
    </Modal>
  );
}
