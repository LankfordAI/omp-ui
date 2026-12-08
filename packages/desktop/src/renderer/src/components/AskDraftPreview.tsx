import { Fragment, useMemo } from "react";
import {
  cardQuestionText,
  parseStreamingFormHtml,
  spansPlainText,
  type FormSpan,
  type ParsedFormBlock,
  type ParsedFormField,
  type ParsedFormHtml,
  type ParsedFormSection,
} from "../lib/form-dialog-html";
import { useTheme } from "../lib/themes";
import { svgImageSrc } from "../lib/svg-block";

function renderSpans(spans: readonly FormSpan[]): React.ReactNode {
  return spans.map((span, idx) => {
    const lines = span.text.split("\n");
    const content =
      lines.length === 1
        ? span.text
        : lines.map((line, i) => (
            <Fragment key={i}>
              {i > 0 && <br />}
              {line}
            </Fragment>
          ));
    if (span.style === "code") {
      return (
        <code key={idx} className="rounded bg-void px-1 py-0.5 font-mono text-[0.9em] text-ink">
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
      return (
        <em key={idx} className="italic">
          {content}
        </em>
      );
    }
    if (span.style === "mark") {
      return (
        <mark key={idx} className="rounded bg-copper-wash px-1 text-ink">
          {content}
        </mark>
      );
    }
    return <Fragment key={idx}>{content}</Fragment>;
  });
}

function PreviewField({ row, sectionTitle, hasPriorText }: { row: ParsedFormField; sectionTitle: string; hasPriorText: boolean }) {
  if (row.kind === "choice") {
    const fallbackLegend =
      row.label || (sectionTitle === "" && !hasPriorText ? row.field.name.replace(/[_-]+/g, " ").trim() : "");
    return (
      <div className="space-y-1">
        {fallbackLegend !== "" && (
          <div className="text-xs font-medium text-ink">
            {fallbackLegend}
            {row.field.required && <span className="ml-0.5 text-rose">*</span>}
          </div>
        )}
        <div className="space-y-0.5">
          {row.options.map((option, index) => (
            <div key={`${option.value}:${index}`} className="flex items-center gap-2 rounded-md px-2 py-1 text-xs text-ink-mid">
              <span
                aria-hidden
                className={
                  row.field.multi
                    ? "size-3 shrink-0 rounded-sm border border-line"
                    : "size-3 shrink-0 rounded-full border border-line"
                }
              />
              <span className="min-w-0 break-words">{option.label}</span>
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-1">
      {row.label !== "" && (
        <div className="text-xs font-medium text-ink">
          {row.label}
          {row.field.required && <span className="ml-0.5 text-rose">*</span>}
        </div>
      )}
      <div className="rounded-md border border-line bg-void/60 px-2 py-1 text-xs text-ink-faint">
        {row.placeholder || row.value || "…"}
      </div>
    </div>
  );
}

function PreviewBlock({
  block,
  sectionTitle,
  hasPriorText,
}: {
  block: ParsedFormBlock;
  sectionTitle: string;
  hasPriorText: boolean;
}) {
  switch (block.kind) {
    case "text":
      return block.heading ? (
        <p className="text-xs font-medium leading-snug text-ink">{renderSpans(block.spans)}</p>
      ) : (
        <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-ink-mid">
          {renderSpans(block.spans)}
        </p>
      );
    case "list": {
      const Tag = block.ordered ? "ol" : "ul";
      return (
        <Tag
          className={
            block.ordered
              ? "list-decimal space-y-0.5 pl-4 text-xs text-ink-mid"
              : "list-disc space-y-0.5 pl-4 text-xs text-ink-mid"
          }
        >
          {block.items.map((item, idx) => (
            <li key={idx}>{renderSpans(item)}</li>
          ))}
        </Tag>
      );
    }
    case "pre":
      return (
        <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-md border border-line bg-void px-2 py-1.5 font-mono text-xs text-ink">
          {block.text}
        </pre>
      );
    case "mermaid":
      return (
        <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-md border border-line bg-void px-2 py-1.5 font-mono text-xs text-ink-mid">
          {block.source}
        </pre>
      );
    case "table":
      return (
        <div className="overflow-x-auto rounded-md border border-line">
          <table className="w-full border-collapse text-left text-xs">
            <tbody>
              {block.rows.map((row, rIdx) => (
                <tr key={rIdx} className={rIdx < block.headerRows ? "border-b border-line bg-void/60 font-medium text-ink" : "border-b border-line-soft last:border-b-0 text-ink-mid"}>
                  {row.map((cell, cIdx) => (
                    <td key={cIdx} className="px-2 py-1 align-top">
                      {renderSpans(cell)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "image":
      if (block.safeDataSrc !== null) {
        return (
          <img
            src={block.safeDataSrc}
            alt={block.alt}
            className="max-h-48 max-w-full rounded-md border border-line object-contain"
          />
        );
      }
      return block.alt !== "" ? (
        <p className="rounded-md border border-line bg-void/40 px-2 py-1 text-xs text-ink-faint">{block.alt}</p>
      ) : null;
    case "svg":
      return <PreviewSvgBlock markup={block.markup} alt={block.alt} />;
    case "field":
      return <PreviewField row={block.field} sectionTitle={sectionTitle} hasPriorText={hasPriorText} />;
  }
}

function PreviewSvgBlock({ markup, alt }: { markup: string; alt: string }) {
  const theme = useTheme();
  const src = useMemo(() => svgImageSrc(markup, theme.tokens["--color-ink"]), [markup, theme.tokens]);
  if (src === null) return null;
  return (
    <img
      src={src}
      alt={alt}
      className="max-h-48 max-w-full rounded-md border border-line bg-void/30 object-contain"
    />
  );
}

function PreviewSection({ section }: { section: ParsedFormSection }) {
  const titleText = spansPlainText(section.title).trim();
  const blocks = section.blocks.map((block, bIdx) => {
    const prev = bIdx > 0 ? section.blocks[bIdx - 1] : undefined;
    return <PreviewBlock key={bIdx} block={block} sectionTitle={titleText} hasPriorText={prev?.kind === "text"} />;
  });
  if (section.fieldset) {
    return (
      <div className="space-y-1.5 rounded-lg border border-line px-2.5 py-2">
        {section.title.length > 0 && (
          <div className="text-xs font-medium text-ink">{renderSpans(section.title)}</div>
        )}
        {blocks}
      </div>
    );
  }
  return <div className="space-y-1.5">{blocks}</div>;
}

/**
 * Extracts the first readable question or deck title from a streaming `ask`
 * HTML form so the ToolCard headline can preview it while the model writes.
 */
export function streamingAskHeadline(html: string): string | undefined {
  const parsed = parseStreamingFormHtml(html);
  return firstParsedHeadline(parsed);
}

function firstParsedHeadline(parsed: ParsedFormHtml): string | undefined {
  for (const section of parsed.sections) {
    const legend = spansPlainText(section.title).trim();
    if (legend !== "") return legend;
    for (const block of section.blocks) {
      if (block.kind === "text") {
        const text = spansPlainText(block.spans).trim();
        if (text !== "") return text;
      } else if (block.kind === "field") {
        const label = block.field.label.trim();
        if (label !== "") return label;
      }
    }
  }
  if (parsed.cards.length > 0) {
    const first = cardQuestionText(parsed.cards[0]!).trim();
    if (first !== "") return first;
  }
  return undefined;
}

/**
 * Non-interactive preview of a streaming `ask` HTML form rendered inside
 * `ToolCard` while the model is still writing `args.html` (before execution
 * starts and `FormHtmlCard` takes over above the composer).
 */
export function AskDraftPreview({ html }: { html: string }) {
  const parsed = useMemo(() => parseStreamingFormHtml(html), [html]);
  const hasContent = parsed.sections.length > 0 || parsed.cards.length > 0;

  return (
    <div data-ask-draft-preview className="space-y-2 opacity-90">
      <div className="flex items-center gap-1.5 text-xs text-ink-faint">
        <span>Writing form…</span>
      </div>
      {hasContent && (
        <div className="pointer-events-none select-none space-y-2">
          {parsed.sections.map((section, idx) => (
            <PreviewSection key={idx} section={section} />
          ))}
          {parsed.cards.length > 0 && (
            <div className="space-y-1.5">
              {parsed.cards.map(card => (
                <div key={card.field.id} className="space-y-1.5 rounded-lg border border-line bg-void/40 p-2">
                  {card.blocks.length > 0 ? (
                    card.blocks.map((block, bIdx) => {
                      const prev = bIdx > 0 ? card.blocks[bIdx - 1] : undefined;
                      return (
                        <PreviewBlock
                          key={bIdx}
                          block={block}
                          sectionTitle=""
                          hasPriorText={prev?.kind === "text"}
                        />
                      );
                    })
                  ) : (
                    <p className="text-xs text-ink-mid">{card.field.name}</p>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
