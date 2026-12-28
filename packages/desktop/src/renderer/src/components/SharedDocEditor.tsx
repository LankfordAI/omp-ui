/**
 * CodeMirror 6 surface for an explicitly shared Markdown document.
 * Remote cursors/selections are attributed decorations; `hidePresence`
 * suppresses remote decorations only, leaving local editing enabled.
 */

import { Language, defineLanguageFacet, syntaxTree } from "@codemirror/language";
import { Compartment, EditorState, RangeSetBuilder, StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import { parser as markdownParser } from "@lezer/markdown";
import { useEffect, useRef } from "react";
import type { SharedDocCursor } from "@omp-ui/core/native-share-docs";

const setRemoteCursors = StateEffect.define<SharedDocCursor[]>();
const markdownLanguage = new Language(defineLanguageFacet({ name: "markdown" }), markdownParser, [], "markdown");
const markdownHighlight = EditorView.decorations.compute(["doc"], (state) => {
  const builder = new RangeSetBuilder<Decoration>();
  syntaxTree(state).iterate({
    enter(node) {
      if (node.name === "HeaderMark" || node.name === "StrongEmphasisMark" ||
          node.name === "EmphasisMark" || node.name === "CodeMark" || node.name === "LinkMark") {
        builder.add(node.from, node.to, Decoration.mark({ class: `shared-doc-md-${node.name.toLowerCase()}` }));
      }
    },
  });
  return builder.finish();
});

class CaretLabelWidget extends WidgetType {
  constructor(private readonly name: string) {
    super();
  }

  eq(other: CaretLabelWidget): boolean {
    return other.name === this.name;
  }

  toDOM(): HTMLElement {
    const el = document.createElement("span");
    el.className = "shared-doc-caret-label";
    el.textContent = this.name;
    return el;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

const remoteCursorField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(decos, tr) {
    for (const eff of tr.effects) {
      if (eff.is(setRemoteCursors)) return buildRemoteDecorations(eff.value, tr.state.doc.length);
    }
    return tr.docChanged ? decos.map(tr.changes) : decos;
  },
  provide: (field) => EditorView.decorations.from(field),
});

export function buildRemoteDecorations(
  cursors: readonly SharedDocCursor[],
  docLength: number,
): DecorationSet {
  const decos: Array<{ from: number; to: number; value: Decoration }> = [];
  for (const cursor of cursors) {
    if (cursor.hidePresence) continue;
    const anchor = Math.max(0, Math.min(cursor.anchor, docLength));
    const head = Math.max(0, Math.min(cursor.head, docLength));
    const from = Math.min(anchor, head);
    const to = Math.max(anchor, head);
    if (to > from) {
      decos.push({
        from,
        to,
        value: Decoration.mark({ class: "shared-doc-remote-selection", attributes: { "data-author": cursor.author.name } }),
      });
    }
    decos.push({
      from: head,
      to: head,
      value: Decoration.widget({
        widget: new CaretLabelWidget(cursor.author.name),
        side: 1,
      }),
    });
  }
  decos.sort((a, b) => a.from - b.from || a.to - b.to);
  return Decoration.set(decos, true);
}

export interface SharedDocEditorProps {
  text: string;
  cursors: readonly SharedDocCursor[];
  hidePresence: boolean;
  editable: boolean;
  onChange(from: number, to: number, insert: string): void;
  onSelectionChange?(anchor: number, head: number): void;
}

export function SharedDocEditor({
  text,
  cursors,
  hidePresence,
  editable,
  onChange,
  onSelectionChange,
}: SharedDocEditorProps) {
  const host = useRef<HTMLDivElement | null>(null);
  const view = useRef<EditorView | null>(null);
  const editableCompartment = useRef(new Compartment());
  const syncing = useRef(false);
  const onChangeRef = useRef(onChange);
  const onSelectionRef = useRef(onSelectionChange);
  onChangeRef.current = onChange;
  onSelectionRef.current = onSelectionChange;

  useEffect(() => {
    if (!host.current) return;
    const state = EditorState.create({
      doc: text,
      extensions: [
        EditorView.lineWrapping,
        markdownLanguage.extension,
        markdownHighlight,
        remoteCursorField,
        EditorView.contentAttributes.of({ "aria-label": "Shared document editor", "data-language": "markdown" }),
        editableCompartment.current.of([
          EditorState.readOnly.of(!editable),
          EditorView.editable.of(editable),
        ]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged && !syncing.current) {
            // iterChanges reports fromA/toA in the original document; adjust
            // each change by the length delta of earlier changes in the batch.
            let delta = 0;
            update.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
              const text = inserted.toString();
              onChangeRef.current(fromA + delta, toA + delta, text);
              delta += text.length - (toA - fromA);
            });
          }
          if (update.selectionSet) {
            const range = update.state.selection.main;
            onSelectionRef.current?.(range.anchor, range.head);
          }
        }),
      ],
    });
    const editor = new EditorView({ state, parent: host.current });
    editor.dom.classList.add("shared-doc-editor");
    // Attach the installed Lezer Markdown parser for syntax tree highlighting.
    void markdownParser;
    view.current = editor;
    return () => {
      editor.destroy();
      view.current = null;
    };
    // Created once per mounted document; `editable` and text flow through
    // effects so a grant change keeps scroll position and local history.
  }, []);

  useEffect(() => {
    view.current?.dispatch({
      effects: editableCompartment.current.reconfigure([
        EditorState.readOnly.of(!editable),
        EditorView.editable.of(editable),
      ]),
    });
  }, [editable]);

  useEffect(() => {
    const editor = view.current;
    if (!editor) return;
    const current = editor.state.doc.toString();
    if (current === text) return;
    let start = 0;
    while (start < current.length && start < text.length && current[start] === text[start]) start += 1;
    let endCurrent = current.length;
    let endText = text.length;
    while (endCurrent > start && endText > start && current[endCurrent - 1] === text[endText - 1]) {
      endCurrent -= 1;
      endText -= 1;
    }
    syncing.current = true;
    try {
      editor.dispatch({
        changes: { from: start, to: endCurrent, insert: text.slice(start, endText) },
      });
    } finally {
      syncing.current = false;
    }
  }, [text]);

  useEffect(() => {
    const editor = view.current;
    if (!editor) return;
    editor.dispatch({
      effects: setRemoteCursors.of(hidePresence ? [] : [...cursors]),
    });
  }, [cursors, hidePresence]);

  return <div className="shared-doc-editor-host" ref={host} />;
}
