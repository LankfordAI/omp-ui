import { Fragment, useEffect, useId, useMemo, useRef, useState } from "react";
import type { FormDialogSelection } from "@omp-ui/core/form-dialog";
import {
  formCardNameConflicts,
  formDialogResponse,
  formFieldKey,
  validateFormDialog,
} from "@omp-ui/core/form-dialog";
import {
  cardQuestionText,
  parseFormHtml,
  spansPlainText,
  type FormSpan,
  type ParsedFormBlock,
  type ParsedFormField,
  type ParsedFormSection,
} from "../lib/form-dialog-html";
import { cn } from "../lib/cn";
import { useDiagramSvg } from "../lib/diagram";
import { field } from "../lib/fields";
import { svgImageSrc } from "../lib/svg-block";
import { useTheme } from "../lib/themes";
import { Button } from "./ui";
import {
  AskImageChips,
  composeTextWithImages,
  hasReadyImages,
  useFieldImagePaste,
  type AttachImageFn,
} from "./AskImageChips";
/**
 * The whole-HTML-form dialog (issue #1271): one card carrying the complete
 * `<form>` a `method: "form"` frame ships — omp 19.1's answer for the `ask`
 * tool and for extension `ui.formDialog` calls.
 *
 * All untrusted HTML is parsed inertly by {@link parseFormHtml} into safe
 * structured sections, context blocks, and native controls (never inserted as
 * raw HTML). Controls open at the model's defaults (`checked`, `selected`,
 * prefilled text), validate constraints before sending (omp rejects invalid
 * `data` without a retry round), and submit `{ data }` built by core's
 * {@link formDialogResponse}. Escape, Skip & send, and Cancel send
 * `{ cancelled: true }`.
 */

/** HTML `<input type>` values rendered natively; everything else falls back to `text`. */
const SUPPORTED_INPUT_TYPES: Record<string, true> = {
  text: true,
  number: true,
  range: true,
  email: true,
  url: true,
  date: true,
  time: true,
  "datetime-local": true,
  tel: true,
  search: true,
  password: true,
};

/** Input types where pasting an image path makes no sense (numeric/date/secret). */
const NON_IMAGE_PASTE_TYPES: Record<string, true> = {
  number: true,
  range: true,
  date: true,
  time: true,
  "datetime-local": true,
  password: true,
};

/** The form opened the way a browser opens it: every default answer in. */
function initialSelections(fields: readonly ParsedFormField[]): Record<string, FormDialogSelection> {
  const seeded: Record<string, FormDialogSelection> = {};
  for (const row of fields) {
    const key = formFieldKey(row.field);
    if (row.kind === "text") {
      seeded[key] = { text: row.value };
      continue;
    }
    const checked = row.options.filter(o => o.checked && !o.disabled).map(o => o.value);
    if (checked.length > 0) {
      seeded[key] = { values: row.field.multi ? checked : [checked[0]!] };
    }
  }
  return seeded;
}

function renderSpans(spans: readonly FormSpan[]): React.ReactNode {
  return spans.map((span, idx) => {
    const parts = span.text.split("\n");
    const content = parts.map((part, pIdx) => (
      <Fragment key={pIdx}>
        {pIdx > 0 && <br />}
        {part}
      </Fragment>
    ));
    if (span.style === "code") {
      return (
        <code key={idx} className="rounded bg-void px-1 py-px font-mono text-[0.9em] text-ink">
          {content}
        </code>
      );
    }
    if (span.style === "strong") {
      return (
        <strong key={idx} className="font-semibold text-ink">
          {content}
        </strong>
      );
    }
    if (span.style === "em") {
      return <em key={idx}>{content}</em>;
    }
    if (span.style === "mark") {
      return (
        <mark key={idx} className="rounded-sm bg-copper-wash px-0.5 text-ink">
          {content}
        </mark>
      );
    }
    return <Fragment key={idx}>{content}</Fragment>;
  });
}

const SWIPE_X_THRESHOLD = 72;
const SWIPE_Y_THRESHOLD = 64;
const SWIPE_PREVIEW_THRESHOLD = 24;
const SWIPE_IGNORE_SELECTOR = "button, a, input, select, textarea, pre, code";

function FormMermaidBlock({ source }: { source: string }) {
  const { svg, error } = useDiagramSvg(source, true);
  if (svg !== null) {
    return (
      <div
        className="md-diagram overflow-x-auto rounded-md border border-line bg-sunken p-2"
        role="img"
        aria-label="Mermaid diagram"
        dangerouslySetInnerHTML={{ __html: svg }}
      />
    );
  }
  if (error !== null) {
    const oneLine = error.replace(/\s+/g, " ").trim();
    return (
      <div className="space-y-1">
        <p className="text-xs text-copper">
          {oneLine ? `Diagram failed to render: ${oneLine}` : "Diagram failed to render"}
        </p>
        <pre className="overflow-x-auto whitespace-pre-wrap break-words rounded-md border border-line bg-void px-2.5 py-2 font-mono text-xs text-ink">
          {source}
        </pre>
      </div>
    );
  }
  return (
    <pre className="overflow-x-auto whitespace-pre-wrap break-words rounded-md border border-line bg-void px-2.5 py-2 font-mono text-xs text-ink">
      {source}
    </pre>
  );
}

function FormSvgBlock({ markup, alt }: { markup: string; alt: string }) {
  const theme = useTheme();
  const src = useMemo(
    () => svgImageSrc(markup, theme.tokens["--color-ink"]),
    [markup, theme],
  );
  if (src !== null) {
    return (
      <div className="md-svg flex justify-center overflow-x-auto rounded-md border border-line bg-sunken p-2">
        <img
          src={src}
          alt={alt || "Diagram"}
          draggable={false}
          className="max-h-56 max-w-full object-contain"
        />
      </div>
    );
  }
  return alt !== "" ? (
    <p className="rounded-md border border-line bg-void px-2.5 py-1.5 text-xs text-ink-dim">
      {`[Image: ${alt}]`}
    </p>
  ) : null;
}

export function FormHtmlCard({
  frame,
  onAnswer,
  onAttachImage,
  booldeckSupported = true,
}: {
  frame: unknown;
  /** Sends the wire response for this frame (data or cancelled). */
  onAnswer: (response: Record<string, unknown>) => void;
  /** Materializes a pasted clipboard image into a scratch path. */
  onAttachImage?: AttachImageFn;
  /** False on pre-19.4 omp binaries that reject booldeck boolean answers. */
  booldeckSupported?: boolean;
}) {
  const scopeId = useId();
  const parsed = useMemo(
    () => parseFormHtml(field(frame, "html"), { enableBooldeck: booldeckSupported }),
    [frame, booldeckSupported],
  );
  const conflicts = useMemo(
    () =>
      formCardNameConflicts(
        parsed.fields.map(f => f.field),
        parsed.cards.map(c => c.field),
      ),
    [parsed],
  );
  const [selections, setSelections] = useState<Record<string, FormDialogSelection>>(() =>
    initialSelections(parsed.fields),
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const {
    imagesByField,
    noticesByField,
    hasPendingUploads,
    handlePaste,
    handleBackspaceOnEmpty,
    removeImage,
  } = useFieldImagePaste(onAttachImage);
  const [cardIndex, setCardIndex] = useState(0);
  const [dragOffset, setDragOffset] = useState<{ dx: number; dy: number }>({ dx: 0, dy: 0 });
  const dragRef = useRef<{ pointerId: number; startX: number; startY: number } | null>(null);
  const body = useRef<HTMLFormElement | null>(null);
  const deckRef = useRef<HTMLDivElement | null>(null);

  const isPureDeck = conflicts.length === 0 && parsed.cards.length > 0 && parsed.fields.length === 0;

  // Focus lands on the form's first control when it opens; the card only
  // mounts with a form frame at the queue head, so mount IS the open.
  useEffect(() => {
    if (isPureDeck) return;
    body.current
      ?.querySelector<HTMLElement>("input:not([disabled]), select:not([disabled]), textarea:not([disabled])")
      ?.focus({ preventScroll: true });
  }, [isPureDeck]);

  // Keep keyboard focus inside the booldeck container across step transitions
  // so unmounting or disabling step buttons never drops focus to document.body.
  useEffect(() => {
    if (!isPureDeck) return;
    const deck = deckRef.current;
    if (deck !== null && !deck.contains(document.activeElement)) {
      deck.focus({ preventScroll: true });
    }
  }, [cardIndex, isPureDeck]);
  const dismiss = (): void => {
    onAnswer({ cancelled: true });
  };

  function clearError(fieldKey: string): void {
    setErrors(prev => {
      if (!Object.prototype.hasOwnProperty.call(prev, fieldKey)) return prev;
      const next = { ...prev };
      delete next[fieldKey];
      return next;
    });
  }
  function toggleChoice(fieldKey: string, multi: boolean, value: string): void {
    clearError(fieldKey);
    setSelections(prev => {
      const current = prev[fieldKey]?.values ?? [];
      if (multi) {
        const next = current.includes(value) ? current.filter(v => v !== value) : [...current, value];
        return { ...prev, [fieldKey]: { ...prev[fieldKey], values: next } };
      }
      // Single-select choice clears any typed "Other" so the picked option wins clearly.
      return { ...prev, [fieldKey]: { values: [value], other: "" } };
    });
  }

  function setOther(fieldKey: string, multi: boolean, text: string): void {
    clearError(fieldKey);
    setSelections(prev => ({
      ...prev,
      [fieldKey]: multi
        ? { ...prev[fieldKey], other: text }
        : {
            values: text.trim() !== "" ? [] : (prev[fieldKey]?.values ?? []),
            other: text,
          },
    }));
  }

  function setText(fieldKey: string, text: string): void {
    clearError(fieldKey);
    setSelections(prev => ({ ...prev, [fieldKey]: { text } }));
  }

  function setCardVerdict(fieldKey: string, verdict: boolean | undefined): void {
    setSelections(prev => {
      if (verdict === undefined) {
        if (!Object.prototype.hasOwnProperty.call(prev, fieldKey)) return prev;
        const next = { ...prev };
        delete next[fieldKey];
        return next;
      }
      return { ...prev, [fieldKey]: { verdict } };
    });
  }

  const submit = (): void => {
    if (hasPendingUploads) return;
    const wireFields = [
      ...parsed.fields.map(f => f.field),
      ...parsed.cards.map(c => c.field),
    ];
    const effectiveSelections: Record<string, FormDialogSelection> = { ...selections };
    for (const row of parsed.fields) {
      const key = formFieldKey(row.field);
      const pasted = imagesByField[key];
      if (!hasReadyImages(pasted)) continue;
      if (row.kind === "text") {
        const currentText = effectiveSelections[key]?.text ?? row.value;
        effectiveSelections[key] = {
          ...effectiveSelections[key],
          text: composeTextWithImages(currentText, pasted),
        };
      } else if (row.field.other) {
        const currentOther = effectiveSelections[key]?.other ?? "";
        effectiveSelections[key] = {
          ...effectiveSelections[key],
          values: row.field.multi ? (effectiveSelections[key]?.values ?? []) : [],
          other: composeTextWithImages(currentOther, pasted),
        };
      }
    }
    const found = validateFormDialog(wireFields, effectiveSelections);
    const invalidKeys = Object.keys(found);
    if (invalidKeys.length > 0) {
      setErrors(found);
      const firstKey = invalidKeys[0]!;
      const container = Array.from(body.current?.querySelectorAll<HTMLElement>("[data-form-field]") ?? []).find(
        el => el.dataset.formField === firstKey,
      );
      container
        ?.querySelector<HTMLElement>("input:not([disabled]), select:not([disabled]), textarea:not([disabled])")
        ?.focus({ preventScroll: true });
      return;
    }
    onAnswer(formDialogResponse(wireFields, effectiveSelections));
  };
  function renderField(row: ParsedFormField, sectionTitle: string, hasPriorText: boolean): React.ReactNode {
    const key = formFieldKey(row.field);
    const error = errors[key];
    if (row.kind === "choice") {
      const selection = selections[key];
      const checked = new Set(selection?.values ?? []);
      if (row.field.select && !row.field.multi) {
        const currentValue = selection?.values?.[0] ?? "";
        return (
          <label key={key} data-form-field={key} className="block space-y-1">
            <span className="text-xs font-medium text-ink">
              {row.label}
              {row.field.required && <span className="ml-0.5 text-rose">*</span>}
            </span>
            <select
              value={currentValue}
              aria-invalid={error !== undefined || undefined}
              onChange={e => toggleChoice(key, false, e.target.value)}
              className={cn(
                "w-full rounded-md border bg-void px-2 py-1.5 text-sm text-ink outline-none focus:border-ink-mid",
                error !== undefined ? "border-rose" : "border-line",
              )}
            >
              {row.options.map((option, index) => (
                <option key={`${option.value}:${index}`} value={option.value} disabled={option.disabled}>
                  {option.label}
                </option>
              ))}
            </select>
            {error !== undefined && (
              <p role="alert" className="text-xs text-rose">
                {error}
              </p>
            )}
          </label>
        );
      }

      // Radio/checkbox groups inherit their question from the section legend or
      // preceding text block; fall back to a readable name only when neither exists.
      const fallbackLegend =
        row.label || (sectionTitle === "" && !hasPriorText ? row.field.name.replace(/[_-]+/g, " ").trim() : "");
      const radioGroupName = `${scopeId}:${key}`;
      return (
        <fieldset key={key} data-form-field={key} className="space-y-1">
          {fallbackLegend !== "" && (
            <legend className="mb-1 text-xs font-medium text-ink">
              {fallbackLegend}
              {row.field.required && <span className="ml-0.5 text-rose">*</span>}
            </legend>
          )}
          {row.options.map((option, index) => {
            const isChecked = !option.disabled && checked.has(option.value);
            return (
              <label
                key={`${option.value}:${index}`}
                className={cn(
                  "flex cursor-pointer items-center gap-2 rounded-md border px-2 py-1.5 text-sm text-ink",
                  isChecked ? "border-signal-dim bg-signal-wash" : "border-transparent hover:bg-hover",
                  option.disabled && "cursor-not-allowed opacity-50",
                )}
              >
                <input
                  type={row.field.multi ? "checkbox" : "radio"}
                  name={row.field.multi ? undefined : radioGroupName}
                  value={option.value}
                  disabled={option.disabled}
                  checked={isChecked}
                  onChange={() => toggleChoice(key, row.field.multi, option.value)}
                />
                <span className="min-w-0 break-words">{option.label}</span>
              </label>
            );
          })}
          {row.field.other && (
            <div>
              <input
                type="text"
                aria-label={`Other (${fallbackLegend || sectionTitle || row.field.name})`}
                aria-invalid={error !== undefined || undefined}
                className={cn(
                  "mt-1 w-full rounded-md border bg-void px-2 py-1.5 text-sm text-ink outline-none focus:border-ink-mid",
                  error !== undefined ? "border-rose" : "border-line",
                )}
                placeholder="Other (type your own)"
                value={selection?.other ?? ""}
                onChange={e => setOther(key, row.field.multi, e.target.value)}
                onPaste={e =>
                  handlePaste(key, e, () => {
                    clearError(key);
                    if (!row.field.multi) {
                      setSelections(prev => ({
                        ...prev,
                        [key]: { values: [], other: prev[key]?.other ?? "" },
                      }));
                    }
                  })
                }
                onKeyDown={e => handleBackspaceOnEmpty(key, selection?.other ?? "", e)}
              />
              <AskImageChips
                images={imagesByField[key]}
                notice={noticesByField[key]}
                onRemove={id => removeImage(key, id)}
              />
            </div>
          )}
          {error !== undefined && (
            <p role="alert" className="text-xs text-rose">
              {error}
            </p>
          )}
        </fieldset>
      );
    }

    const selection = selections[key];
    const textValue = selection?.text ?? row.value;
    const rawType = row.field.type ?? "text";
    const inputType = SUPPORTED_INPUT_TYPES[rawType] === true ? rawType : "text";
    const allowImagePaste = row.multiline || NON_IMAGE_PASTE_TYPES[inputType] !== true;
    const control = row.multiline ? (
      <textarea
        rows={row.rows}
        aria-invalid={error !== undefined || undefined}
        className={cn(
          "w-full resize-y rounded-md border bg-void px-2 py-1.5 text-sm text-ink outline-none focus:border-ink-mid",
          error !== undefined ? "border-rose" : "border-line",
        )}
        placeholder={row.placeholder}
        value={textValue}
        onChange={e => setText(key, e.target.value)}
        onPaste={e => handlePaste(key, e, () => clearError(key))}
        onKeyDown={e => handleBackspaceOnEmpty(key, textValue, e)}
      />
    ) : (
      <div className={cn(inputType === "range" && "flex items-center gap-2")}>
        <input
          type={inputType}
          min={row.field.min}
          max={row.field.max}
          step={row.step}
          aria-invalid={error !== undefined || undefined}
          className={cn(
            inputType === "range"
              ? "flex-1 accent-signal"
              : "w-full rounded-md border bg-void px-2 py-1.5 text-sm text-ink outline-none focus:border-ink-mid",
            inputType !== "range" && (error !== undefined ? "border-rose" : "border-line"),
          )}
          placeholder={row.placeholder}
          value={textValue}
          onChange={e => setText(key, e.target.value)}
          onPaste={allowImagePaste ? e => handlePaste(key, e, () => clearError(key)) : undefined}
          onKeyDown={allowImagePaste ? e => handleBackspaceOnEmpty(key, textValue, e) : undefined}
        />
        {inputType === "range" && (
          <span className="shrink-0 font-mono text-xs tabular-nums text-ink-mid">{textValue}</span>
        )}
      </div>
    );
    return (
      <label key={key} data-form-field={key} className="block space-y-1">
        <span className="text-xs font-medium text-ink">
          {row.label}
          {row.field.required && <span className="ml-0.5 text-rose">*</span>}
        </span>
        {control}
        {allowImagePaste && (
          <AskImageChips
            images={imagesByField[key]}
            notice={noticesByField[key]}
            onRemove={id => removeImage(key, id)}
          />
        )}
        {error !== undefined && (
          <p role="alert" className="text-xs text-rose">
            {error}
          </p>
        )}
      </label>
    );
  }

  function renderBlock(
    block: ParsedFormBlock,
    blockIndex: number,
    sectionTitle: string,
    hasPriorText: boolean,
  ): React.ReactNode {
    switch (block.kind) {
      case "text":
        return block.heading ? (
          <h3 key={blockIndex} className="text-xs font-semibold leading-snug text-ink">
            {renderSpans(block.spans)}
          </h3>
        ) : (
          <p key={blockIndex} className="whitespace-pre-wrap break-words text-xs leading-relaxed text-ink-mid">
            {renderSpans(block.spans)}
          </p>
        );
      case "list": {
        const ListTag = block.ordered ? "ol" : "ul";
        return (
          <ListTag
            key={blockIndex}
            className={cn(
              "space-y-0.5 pl-4 text-xs leading-relaxed text-ink-mid",
              block.ordered ? "list-decimal" : "list-disc",
            )}
          >
            {block.items.map((item, idx) => (
              <li key={idx} className="break-words">
                {renderSpans(item)}
              </li>
            ))}
          </ListTag>
        );
      }
      case "pre":
        return (
          <pre
            key={blockIndex}
            className="overflow-x-auto whitespace-pre-wrap break-words rounded-md border border-line bg-void px-2.5 py-2 font-mono text-xs text-ink"
          >
            {block.text}
          </pre>
        );
      case "mermaid":
        return <FormMermaidBlock key={`${blockIndex}:${block.source}`} source={block.source} />;
      case "table": {
        const headRows = block.rows.slice(0, block.headerRows);
        const bodyRows = block.rows.slice(block.headerRows);
        return (
          <div key={blockIndex} className="overflow-x-auto rounded-md border border-line">
            <table className="w-full border-collapse text-left text-xs">
              {headRows.length > 0 && (
                <thead className="bg-void text-ink">
                  {headRows.map((row, rIdx) => (
                    <tr key={rIdx} className="border-b border-line">
                      {row.map((cell, cIdx) => (
                        <th key={cIdx} className="px-2 py-1.5 font-medium">
                          {renderSpans(cell)}
                        </th>
                      ))}
                    </tr>
                  ))}
                </thead>
              )}
              {bodyRows.length > 0 && (
                <tbody className="divide-y divide-line text-ink-mid">
                  {bodyRows.map((row, rIdx) => (
                    <tr key={rIdx}>
                      {row.map((cell, cIdx) => (
                        <td key={cIdx} className="px-2 py-1.5">
                          {renderSpans(cell)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              )}
            </table>
          </div>
        );
      }
      case "image":
        if (block.safeDataSrc !== null) {
          return (
            <img
              key={blockIndex}
              src={block.safeDataSrc}
              alt={block.alt}
              className="max-h-48 max-w-full rounded-md border border-line object-contain"
            />
          );
        }
        return block.alt !== "" ? (
          <p
            key={blockIndex}
            className="rounded-md border border-line bg-void px-2.5 py-1.5 text-xs text-ink-dim"
          >
            {`[Image: ${block.alt}]`}
          </p>
        ) : null;
      case "svg":
        return <FormSvgBlock key={blockIndex} markup={block.markup} alt={block.alt} />;
      case "field":
        return renderField(block.field, sectionTitle, hasPriorText);
    }
  }

  function renderSection(section: ParsedFormSection, sectionIndex: number): React.ReactNode {
    const titleText = spansPlainText(section.title).trim();
    const blocks = section.blocks.map((block, bIdx) => {
      const prev = bIdx > 0 ? section.blocks[bIdx - 1] : undefined;
      const hasPriorText = prev?.kind === "text";
      return renderBlock(block, bIdx, titleText, hasPriorText);
    });
    if (section.fieldset) {
      return (
        <fieldset key={sectionIndex} className="space-y-2 rounded-lg border border-line px-2.5 py-2">
          {section.title.length > 0 && (
            <legend className="px-1 text-xs font-medium text-ink">{renderSpans(section.title)}</legend>
          )}
          {blocks}
        </fieldset>
      );
    }
    return (
      <div key={sectionIndex} className="space-y-2">
        {blocks}
      </div>
    );
  }

  if (conflicts.length > 0) {
    return (
      <div
        className="space-y-2"
        onKeyDown={e => {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            e.nativeEvent.stopPropagation();
            dismiss();
          }
        }}
      >
        {parsed.sections.map((section, idx) => renderSection(section, idx))}
        <p role="alert" className="rounded-md border border-rose-dim/50 bg-rose-wash p-3 text-xs text-rose">
          {`This form declares conflicting names (${conflicts.join(", ")}) and cannot be submitted.`}
        </p>
        <div className="flex justify-end">
          <Button size="xs" onClick={dismiss}>
            Cancel
          </Button>
        </div>
      </div>
    );
  }

  if (parsed.fields.length === 0 && parsed.cards.length === 0) {
    // A form with no answerable control: still a blocking request omp waits
    // on, so it stays dismissible rather than disappearing.
    return (
      <div
        className="space-y-2"
        onKeyDown={e => {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            e.nativeEvent.stopPropagation();
            dismiss();
          }
        }}
      >
        {parsed.sections.map((section, idx) => renderSection(section, idx))}
        <p className="rounded-md border border-line p-3 text-xs text-ink-dim">
          This form carries no answerable controls.
        </p>
        <div className="flex justify-end">
          <Button onClick={dismiss}>Cancel</Button>
        </div>
      </div>
    );
  }

  if (isPureDeck) {
    const total = parsed.cards.length;
    const activeCard = cardIndex < total ? parsed.cards[cardIndex] : undefined;
    const answeredCount = parsed.cards.filter(
      card => typeof selections[formFieldKey(card.field)]?.verdict === "boolean",
    ).length;

    const goToCard = (nextIndex: number): void => {
      dragRef.current = null;
      setDragOffset({ dx: 0, dy: 0 });
      setCardIndex(Math.max(0, Math.min(nextIndex, total)));
    };

    const commitVerdict = (verdict: boolean | undefined): void => {
      if (activeCard === undefined) return;
      setCardVerdict(formFieldKey(activeCard.field), verdict);
      dragRef.current = null;
      setDragOffset({ dx: 0, dy: 0 });
      setCardIndex(i => Math.min(i + 1, total));
    };

    let dragPreview: { label: string; tone: "yes" | "no" | "skip" } | null = null;
    if (activeCard !== undefined) {
      const { dx, dy } = dragOffset;
      if (dx >= SWIPE_PREVIEW_THRESHOLD && Math.abs(dx) >= Math.abs(dy)) {
        dragPreview = { label: activeCard.field.yes, tone: "yes" };
      } else if (dx <= -SWIPE_PREVIEW_THRESHOLD && Math.abs(dx) >= Math.abs(dy)) {
        dragPreview = { label: activeCard.field.no, tone: "no" };
      } else if (dy <= -SWIPE_PREVIEW_THRESHOLD && Math.abs(dy) > Math.abs(dx)) {
        dragPreview = { label: "Skip", tone: "skip" };
      }
    }

    return (
      <div
        ref={deckRef}
        tabIndex={-1}
        data-focus-ring="none"
        className="space-y-3"
        onKeyDown={e => {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            e.nativeEvent.stopPropagation();
            dismiss();
            return;
          }
          if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
          const target = e.target;
          if (
            target instanceof HTMLInputElement ||
            target instanceof HTMLTextAreaElement ||
            target instanceof HTMLSelectElement ||
            (target instanceof HTMLElement && target.isContentEditable)
          ) {
            return;
          }
          const lower = e.key.toLowerCase();
          if (activeCard !== undefined) {
            if (e.key === "ArrowRight" || lower === "y") {
              e.preventDefault();
              commitVerdict(true);
            } else if (e.key === "ArrowLeft" || lower === "n") {
              e.preventDefault();
              commitVerdict(false);
            } else if (e.key === "ArrowUp" || lower === "s") {
              e.preventDefault();
              commitVerdict(undefined);
            } else if ((e.key === "Backspace" || lower === "z") && cardIndex > 0) {
              e.preventDefault();
              goToCard(cardIndex - 1);
            }
            return;
          }
          if (e.key === "Backspace" || lower === "z") {
            e.preventDefault();
            goToCard(total - 1);
          } else if (
            e.key === "Enter" &&
            !(target instanceof HTMLElement && target.closest("button, a, input, select, textarea"))
          ) {
            e.preventDefault();
            submit();
          }
        }}
      >
        {parsed.sections.map((section, idx) => renderSection(section, idx))}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-medium text-ink">
            {activeCard !== undefined
              ? `Card ${cardIndex + 1} of ${total}`
              : `Review — ${answeredCount} of ${total} answered`}
          </span>
          <div className="flex flex-wrap items-center gap-1" role="tablist" aria-label="Deck cards">
            {parsed.cards.map((card, idx) => {
              const verdict = selections[formFieldKey(card.field)]?.verdict;
              const isCurrent = idx === cardIndex;
              const stateLabel =
                verdict === true ? card.field.yes : verdict === false ? card.field.no : "Skipped";
              return (
                <button
                  key={card.field.id}
                  type="button"
                  aria-label={`Card ${idx + 1}: ${cardQuestionText(card)} (${stateLabel})`}
                  aria-current={isCurrent ? "step" : undefined}
                  onClick={() => goToCard(idx)}
                  className={cn(
                    "h-2.5 min-w-2.5 rounded-full border transition-colors",
                    isCurrent && "w-5 border-ink bg-ink",
                    !isCurrent && verdict === true && "border-signal-dim bg-signal",
                    !isCurrent && verdict === false && "border-rose-dim bg-rose",
                    !isCurrent && verdict === undefined && "border-line bg-void hover:border-ink-dim",
                  )}
                />
              );
            })}
          </div>
        </div>

        {activeCard !== undefined ? (
          <div className="space-y-2.5">
            <div
              key={activeCard.field.id}
              data-booldeck-card={activeCard.field.name}
              className="relative select-none touch-none space-y-2 rounded-lg border border-line bg-void/60 p-3 transition-transform"
              style={
                dragOffset.dx !== 0 || dragOffset.dy !== 0
                  ? {
                      transform: `translate3d(${Math.max(-48, Math.min(48, dragOffset.dx * 0.45))}px, ${Math.max(-36, Math.min(18, dragOffset.dy * 0.45))}px, 0)`,
                    }
                  : undefined
              }
              onPointerDown={e => {
                if (e.pointerType === "mouse" && e.button !== 0) return;
                if (e.target instanceof Element && e.target.closest(SWIPE_IGNORE_SELECTOR) !== null) {
                  return;
                }
                dragRef.current = { pointerId: e.pointerId, startX: e.clientX, startY: e.clientY };
                setDragOffset({ dx: 0, dy: 0 });
                if (typeof e.currentTarget.setPointerCapture === "function") {
                  try {
                    e.currentTarget.setPointerCapture(e.pointerId);
                  } catch {
                    // Synthetic PointerEvents in tests carry no active pointer id.
                  }
                }
              }}
              onPointerMove={e => {
                const drag = dragRef.current;
                if (drag === null || drag.pointerId !== e.pointerId) return;
                setDragOffset({ dx: e.clientX - drag.startX, dy: e.clientY - drag.startY });
              }}
              onPointerUp={e => {
                const drag = dragRef.current;
                if (drag === null || drag.pointerId !== e.pointerId) return;
                const dx = e.clientX - drag.startX;
                const dy = e.clientY - drag.startY;
                dragRef.current = null;
                setDragOffset({ dx: 0, dy: 0 });
                if (dx >= SWIPE_X_THRESHOLD && Math.abs(dx) >= Math.abs(dy)) {
                  commitVerdict(true);
                } else if (dx <= -SWIPE_X_THRESHOLD && Math.abs(dx) >= Math.abs(dy)) {
                  commitVerdict(false);
                } else if (dy <= -SWIPE_Y_THRESHOLD && Math.abs(dy) > Math.abs(dx)) {
                  commitVerdict(undefined);
                }
              }}
              onPointerCancel={e => {
                if (dragRef.current?.pointerId !== e.pointerId) return;
                dragRef.current = null;
                setDragOffset({ dx: 0, dy: 0 });
              }}
            >
              {dragPreview !== null && (
                <span
                  className={cn(
                    "pointer-events-none absolute right-2 top-2 rounded border px-1.5 py-0.5 text-[11px] font-medium",
                    dragPreview.tone === "yes" && "border-signal-dim bg-signal-wash text-signal",
                    dragPreview.tone === "no" && "border-rose-dim bg-rose-wash text-rose",
                    dragPreview.tone === "skip" && "border-line bg-surface text-ink-dim",
                  )}
                >
                  {dragPreview.label}
                </span>
              )}
              {activeCard.blocks.length > 0 ? (
                activeCard.blocks.map((block, bIdx) => {
                  const prev = bIdx > 0 ? activeCard.blocks[bIdx - 1] : undefined;
                  return renderBlock(block, bIdx, "", prev?.kind === "text");
                })
              ) : (
                <p className="text-xs text-ink-mid">{activeCard.field.name}</p>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
              <div className="flex items-center gap-1.5">
                <Button variant="ghost" size="xs" disabled={cardIndex === 0} onClick={() => goToCard(cardIndex - 1)}>
                  Back
                </Button>
                <Button variant="ghost" size="xs" onClick={dismiss}>
                  Cancel
                </Button>
              </div>
              <div className="flex items-center gap-1.5">
                <Button variant="outline" size="xs" onClick={() => commitVerdict(false)}>
                  {activeCard.field.no}
                </Button>
                <Button variant="ghost" size="xs" onClick={() => commitVerdict(undefined)}>
                  Skip
                </Button>
                <Button variant="solid" tone="signal" size="xs" onClick={() => commitVerdict(true)}>
                  {activeCard.field.yes}
                </Button>
              </div>
            </div>
            <p className="text-xs text-ink-faint">
              {`Swipe or use keys: ← ${activeCard.field.no} · ↑ Skip · → ${activeCard.field.yes} · Esc cancels`}
            </p>
          </div>
        ) : (
          <div className="space-y-2.5">
            <div className="divide-y divide-line rounded-lg border border-line bg-void/40">
              {parsed.cards.map((card, idx) => {
                const verdict = selections[formFieldKey(card.field)]?.verdict;
                const label =
                  verdict === true ? card.field.yes : verdict === false ? card.field.no : "Skipped";
                return (
                  <button
                    key={card.field.id}
                    type="button"
                    onClick={() => goToCard(idx)}
                    className="flex w-full items-center justify-between gap-3 px-2.5 py-2 text-left text-xs transition-colors hover:bg-hover"
                  >
                    <span className="min-w-0 truncate text-ink">{cardQuestionText(card)}</span>
                    <span
                      className={cn(
                        "shrink-0 rounded border px-1.5 py-0.5 text-[11px] font-medium",
                        verdict === true && "border-signal-dim bg-signal-wash text-signal",
                        verdict === false && "border-rose-dim bg-rose-wash text-rose",
                        verdict === undefined && "border-line bg-void text-ink-dim",
                      )}
                    >
                      {label}
                    </span>
                  </button>
                );
              })}
            </div>
            <div className="flex items-center justify-between pt-0.5">
              <Button variant="ghost" size="xs" onClick={() => goToCard(total - 1)}>
                Back
              </Button>
              <div className="flex gap-2">
                <Button variant="ghost" size="xs" onClick={dismiss}>
                  Cancel
                </Button>
                <Button variant="solid" tone="signal" size="xs" onClick={submit}>
                  Submit
                </Button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <form
      ref={body}
      noValidate
      className="space-y-3"
      onSubmit={e => {
        e.preventDefault();
        submit();
      }}
      onKeyDown={e => {
        // ExtensionDialogHost's window listener ignores events originating inside
        // inputs/textareas so the composer keeps Escape; handle Escape here for
        // all controls inside the form card and stop native bubbling so the
        // window listener cannot double-cancel.
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          e.nativeEvent.stopPropagation();
          dismiss();
        }
      }}
    >
      {parsed.sections.map((section, idx) => renderSection(section, idx))}
      {parsed.cards.length > 0 && (
        <div className="space-y-2">
          {parsed.cards.map(card => {
            const key = formFieldKey(card.field);
            const verdict = selections[key]?.verdict;
            return (
              <div
                key={card.field.id}
                data-form-field={key}
                className="space-y-2 rounded-lg border border-line bg-void/40 p-2.5"
              >
                {card.blocks.length > 0 ? (
                  card.blocks.map((block, bIdx) => {
                    const prev = bIdx > 0 ? card.blocks[bIdx - 1] : undefined;
                    return renderBlock(block, bIdx, "", prev?.kind === "text");
                  })
                ) : (
                  <p className="text-xs text-ink-mid">{card.field.name}</p>
                )}
                <div className="flex justify-end gap-1.5">
                  <Button
                    type="button"
                    size="xs"
                    variant={verdict === false ? "solid" : "outline"}
                    tone={verdict === false ? "rose" : undefined}
                    onClick={() => setCardVerdict(key, false)}
                  >
                    {card.field.no}
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant={verdict === undefined ? "outline" : "ghost"}
                    onClick={() => setCardVerdict(key, undefined)}
                  >
                    Skip
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant={verdict === true ? "solid" : "outline"}
                    tone={verdict === true ? "signal" : undefined}
                    onClick={() => setCardVerdict(key, true)}
                  >
                    {card.field.yes}
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}
      <div className="flex items-center justify-between pt-1">
        <span className="text-xs text-ink-faint">Esc cancels</span>
        <div className="flex gap-2">
          <Button variant="ghost" size="xs" onClick={dismiss}>
            Cancel
          </Button>
          <Button type="submit" variant="solid" tone="signal" size="xs" disabled={hasPendingUploads}>
            Submit
          </Button>
        </div>
      </div>
    </form>
  );
}
