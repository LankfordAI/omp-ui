import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import {
  Compartment,
  EditorSelection,
  EditorState,
  RangeSetBuilder,
  StateEffect,
  StateField,
  type Extension,
} from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import { useEffect, useRef } from "react";
import type { ThemedToken } from "shiki/core";
import { langFromPath, resolveLang, tokenizeCode } from "../../lib/highlight";
import { useTheme } from "../../lib/themes";
import type { EditorLineSelection } from "../../store/types";

/** Maximum file size (chars) tokenized with Shiki inside the live editor. */
const EDITOR_HIGHLIGHT_CHAR_CAP = 120_000;
const EDITOR_HIGHLIGHT_LINE_CAP = 4_000;
const HIGHLIGHT_DEBOUNCE_MS = 90;

export interface EditorCursorPos {
  line: number;
  col: number;
}

const setSyntaxDecos = StateEffect.define<DecorationSet>();
const setJumpDecos = StateEffect.define<DecorationSet>();

const syntaxField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(decos, tr) {
    for (const eff of tr.effects) {
      if (eff.is(setSyntaxDecos)) return eff.value;
    }
    return tr.docChanged ? decos.map(tr.changes) : decos;
  },
  provide: (field) => EditorView.decorations.from(field),
});

const jumpField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(decos, tr) {
    for (const eff of tr.effects) {
      if (eff.is(setJumpDecos)) return eff.value;
    }
    return tr.docChanged ? decos.map(tr.changes) : decos;
  },
  provide: (field) => EditorView.decorations.from(field),
});

const jumpLineDeco = Decoration.line({ class: "code-editor-jump-line" });

function resolveEditorLang(filePath: string): string | null {
  const base = (filePath.split("/").pop() ?? "").toLowerCase();
  if (base === "dockerfile" || base.startsWith("dockerfile.")) return resolveLang("dockerfile");
  return resolveLang(langFromPath(filePath));
}

function hasOverlongLine(text: string): boolean {
  let start = 0;
  for (;;) {
    const nl = text.indexOf("\n", start);
    if ((nl === -1 ? text.length : nl) - start >= EDITOR_HIGHLIGHT_LINE_CAP) return true;
    if (nl === -1) return false;
    start = nl + 1;
  }
}

function buildTokenDecorations(
  doc: EditorState["doc"],
  tokenLines: ThemedToken[][],
  defaultColor: string,
): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  const count = Math.min(doc.lines, tokenLines.length);
  for (let i = 0; i < count; i++) {
    const lineObj = doc.line(i + 1);
    const tokens = tokenLines[i];
    if (!tokens) continue;
    let offset = 0;
    for (const token of tokens) {
      const len = token.content.length;
      if (len === 0) continue;
      const from = lineObj.from + offset;
      const to = Math.min(lineObj.to, from + len);
      offset += len;
      if (to <= from) continue;
      if (!token.color || token.color.toLowerCase() === defaultColor.toLowerCase()) continue;
      const fontStyle =
        token.fontStyle !== undefined && (token.fontStyle & 1) !== 0 ? ";font-style:italic" : "";
      builder.add(
        from,
        to,
        Decoration.mark({ attributes: { style: `color:${token.color}${fontStyle}` } }),
      );
    }
  }
  return builder.finish();
}

function buildJumpDecorations(
  doc: EditorState["doc"],
  selection: EditorLineSelection | null | undefined,
): { decos: DecorationSet; anchorPos: number | null } {
  if (!selection || doc.lines === 0) {
    return { decos: Decoration.none, anchorPos: null };
  }
  const startLine = Math.max(1, Math.min(doc.lines, selection.line));
  const endLine =
    selection.endLine !== undefined
      ? Math.max(startLine, Math.min(doc.lines, selection.endLine))
      : startLine;
  const builder = new RangeSetBuilder<Decoration>();
  for (let l = startLine; l <= endLine; l++) {
    const lineObj = doc.line(l);
    builder.add(lineObj.from, lineObj.from, jumpLineDeco);
  }
  return { decos: builder.finish(), anchorPos: doc.line(startLine).from };
}

function readOnlyExtensions(readOnly: boolean): Extension {
  return readOnly ? [EditorState.readOnly.of(true), EditorView.editable.of(false)] : [];
}

interface CachedEditorSlot {
  state: EditorState;
  scrollTop: number;
  resetNonce: number;
}

export interface CodeEditorSurfaceProps {
  /** Stable key for the currently displayed file (used to preserve per-file undo & scroll). */
  fileKey: string;
  /** Current document text for the active file. */
  content: string;
  /** Bumped when the file is reloaded from disk to replace cached EditorState cleanly. */
  resetNonce: number;
  /** Line wrapping toggle. */
  wrap: boolean;
  /** Prevent edits and Mod+S saves when viewing a read-only buffer (#1693). */
  readOnly?: boolean;
  /** Optional jump target line or line range. */
  selection?: EditorLineSelection | null;
  /** Bumped on every explicit jump so re-clicking the same link re-scrolls to it. */
  jumpNonce: number;
  /** Called whenever the user edits the document. */
  onChange(nextContent: string): void;
  /** Called on Mod+S inside the editor. */
  onSave(): void;
  /** Called when the caret moves. */
  onCursorChange?(pos: EditorCursorPos): void;
}

/**
 * CodeMirror 6 code editor canvas with Shiki-backed syntax highlighting matching
 * the active omp-ui theme, line numbers, jump-to-line/range highlights, word wrap,
 * undo/redo history, and per-file state preservation across tab switches (#1437).
 */
export function CodeEditorSurface({
  fileKey,
  content,
  resetNonce,
  wrap,
  readOnly,
  selection,
  jumpNonce,
  onChange,
  onSave,
  onCursorChange,
}: CodeEditorSurfaceProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const activeKeyRef = useRef<string>(fileKey);
  const cacheRef = useRef<Map<string, CachedEditorSlot>>(new Map());
  const wrapCompartmentRef = useRef(new Compartment());
  const readOnlyCompartmentRef = useRef(new Compartment());

  const isReadOnly = readOnly === true;
  const readOnlyRef = useRef(isReadOnly);
  readOnlyRef.current = isReadOnly;

  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;
  const onCursorChangeRef = useRef(onCursorChange);
  onCursorChangeRef.current = onCursorChange;

  const theme = useTheme();
  const themeRef = useRef(theme);
  themeRef.current = theme;

  const highlightTimerRef = useRef<number | null>(null);
  const highlightRunRef = useRef(0);

  const scheduleHighlight = (view: EditorView, pathKey: string, immediate: boolean): void => {
    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = null;
    }
    const runId = ++highlightRunRef.current;
    const run = () => {
      highlightTimerRef.current = null;
      const currentView = viewRef.current;
      if (!currentView || currentView !== view || activeKeyRef.current !== pathKey) return;
      const lang = resolveEditorLang(pathKey);
      const docText = currentView.state.doc.toString();
      if (
        lang === null ||
        docText.length === 0 ||
        docText.length >= EDITOR_HIGHLIGHT_CHAR_CAP ||
        hasOverlongLine(docText)
      ) {
        currentView.dispatch({ effects: setSyntaxDecos.of(Decoration.none) });
        return;
      }
      const activeTheme = themeRef.current;
      void tokenizeCode(lang, docText, activeTheme)
        .then((lines) => {
          if (highlightRunRef.current !== runId) return;
          const live = viewRef.current;
          if (!live || activeKeyRef.current !== pathKey) return;
          if (live.state.doc.toString() !== docText) return;
          const decos = buildTokenDecorations(live.state.doc, lines, activeTheme.code.foreground);
          live.dispatch({ effects: setSyntaxDecos.of(decos) });
        })
        .catch(() => {
          // Grammar or Shiki failure gracefully degrades to plain monospace text.
        });
    };

    if (immediate) run();
    else highlightTimerRef.current = window.setTimeout(run, HIGHLIGHT_DEBOUNCE_MS);
  };

  const buildExtensions = (initialWrap: boolean, initialReadOnly: boolean): Extension[] => [
    lineNumbers(),
    highlightActiveLineGutter(),
    highlightActiveLine(),
    highlightSpecialChars(),
    drawSelection(),
    history(),
    syntaxField,
    jumpField,
    wrapCompartmentRef.current.of(initialWrap ? EditorView.lineWrapping : []),
    readOnlyCompartmentRef.current.of(readOnlyExtensions(initialReadOnly)),
    keymap.of([
      {
        key: "Mod-s",
        preventDefault: true,
        run: () => {
          if (!readOnlyRef.current) onSaveRef.current();
          return true;
        },
      },
      indentWithTab,
      ...historyKeymap,
      ...defaultKeymap,
    ]),
    EditorView.updateListener.of((update) => {
      if (update.docChanged) {
        const text = update.state.doc.toString();
        onChangeRef.current(text);
        scheduleHighlight(update.view, activeKeyRef.current, false);
      }
      if (update.selectionSet || update.docChanged) {
        const head = update.state.selection.main.head;
        const line = update.state.doc.lineAt(head);
        onCursorChangeRef.current?.({ line: line.number, col: head - line.from + 1 });
      }
    }),
  ];

  // Mount the single EditorView once and clean up on unmount.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const state = EditorState.create({
      doc: content,
      extensions: buildExtensions(wrap, isReadOnly),
    });
    const view = new EditorView({ state, parent: host });
    viewRef.current = view;
    activeKeyRef.current = fileKey;
    cacheRef.current.set(fileKey, { state, scrollTop: 0, resetNonce });

    const line = state.doc.lineAt(0);
    onCursorChangeRef.current?.({ line: line.number, col: 1 });
    scheduleHighlight(view, fileKey, true);

    return () => {
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
        highlightTimerRef.current = null;
      }
      highlightRunRef.current++;
      view.destroy();
      viewRef.current = null;
    };
    // Mount once; file switches and reloads are coordinated by the effect below.
  }, []);

  // Switch active file or handle explicit disk reload (resetNonce change).
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const prevKey = activeKeyRef.current;
    const cached = cacheRef.current.get(fileKey);
    const sameFileSameReset = prevKey === fileKey && cached?.resetNonce === resetNonce;
    if (sameFileSameReset) {
      // External content update without key/reset change: keep editor authoritative unless doc matches.
      return;
    }

    // Save outgoing file's EditorState (undo history + cursor + scroll).
    if (prevKey !== fileKey) {
      const prevSlot = cacheRef.current.get(prevKey);
      cacheRef.current.set(prevKey, {
        state: view.state,
        scrollTop: view.scrollDOM.scrollTop,
        resetNonce: prevSlot?.resetNonce ?? 0,
      });
    }

    activeKeyRef.current = fileKey;

    if (cached && cached.resetNonce === resetNonce) {
      view.setState(cached.state);
      view.dispatch({
        effects: [
          wrapCompartmentRef.current.reconfigure(wrap ? EditorView.lineWrapping : []),
          readOnlyCompartmentRef.current.reconfigure(readOnlyExtensions(isReadOnly)),
        ],
      });
      view.scrollDOM.scrollTop = cached.scrollTop;
    } else {
      const freshState = EditorState.create({
        doc: content,
        extensions: buildExtensions(wrap, isReadOnly),
      });
      view.setState(freshState);
      cacheRef.current.set(fileKey, { state: freshState, scrollTop: 0, resetNonce });
      view.scrollDOM.scrollTop = 0;
    }

    const head = view.state.selection.main.head;
    const lineObj = view.state.doc.lineAt(head);
    onCursorChangeRef.current?.({ line: lineObj.number, col: head - lineObj.from + 1 });
    scheduleHighlight(view, fileKey, true);
  }, [fileKey, resetNonce]);

  // Reconfigure line wrapping dynamically.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: wrapCompartmentRef.current.reconfigure(wrap ? EditorView.lineWrapping : []),
    });
  }, [wrap]);

  // Reconfigure read-only state dynamically without recreating EditorState.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: readOnlyCompartmentRef.current.reconfigure(readOnlyExtensions(isReadOnly)),
    });
  }, [isReadOnly]);

  // Re-tokenize when the active omp-ui theme changes.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    scheduleHighlight(view, activeKeyRef.current, true);
  }, [theme]);

  // Apply jump-to-line / line-range highlight and scroll smoothly into view.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const { decos, anchorPos } = buildJumpDecorations(view.state.doc, selection);
    if (anchorPos !== null) {
      view.dispatch({
        effects: [
          setJumpDecos.of(decos),
          EditorView.scrollIntoView(anchorPos, { y: "center" }),
        ],
        selection: EditorSelection.cursor(anchorPos),
      });
    } else {
      view.dispatch({ effects: setJumpDecos.of(Decoration.none) });
    }
  }, [fileKey, resetNonce, selection?.line, selection?.endLine, jumpNonce]);

  return (
    <div
      ref={hostRef}
      data-editor-surface
      data-readonly={isReadOnly ? "true" : undefined}
      className="code-editor-surface min-h-0 flex-1 overflow-hidden bg-sunken"
    />
  );
}
