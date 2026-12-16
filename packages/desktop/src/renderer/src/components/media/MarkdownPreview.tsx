import { Markdown } from "../Markdown";

/**
 * Rendered-file Markdown preview using the transcript renderer. HTML-plan
 * fences stay code blocks: no HtmlPlanBlock iframe is mounted in Editor pane
 * or transcript cards.
 */
export function MarkdownPreview({
  text,
  compact = false,
  className,
}: {
  text: string;
  compact?: boolean;
  className?: string;
}) {
  return (
    <Markdown
      text={text}
      compact={compact}
      streaming={false}
      allowHtmlPlan={false}
      className={className}
    />
  );
}
