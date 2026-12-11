import { magicKeywordSegments, type MagicKeyword } from "@omp-ui/core/magic-keywords";
import { keywordColors } from "./keyword-colors";
import { integrationMentionRanges, mentionRanges } from "./mentions";

export interface ComposerPaintRun {
  text: string;
  color?: string;
  iris?: boolean;
  integration?: boolean;
  keyword?: MagicKeyword;
  kwIndex?: number;
}

interface PaintSpan {
  from: number;
  to: number;
  integration: boolean;
}

/** Splits draft text into keyword-color and resolved-mention paint runs. */
export function composerPaintRuns(
  text: string,
  knownPaths: ReadonlySet<string>,
  phase: number,
  firing: ReadonlySet<MagicKeyword>,
  allowIntegrations = true,
): ComposerPaintRun[] {
  const fileSpans: PaintSpan[] = mentionRanges(text, knownPaths).map((r) => ({
    from: r.from,
    to: r.to,
    integration: false,
  }));
  const integrationSpans: PaintSpan[] = allowIntegrations
    ? integrationMentionRanges(text).map((r) => ({
        from: r.from,
        to: r.to,
        integration: true,
      }))
    : [];
  // File mentions always start with `@` and integration URLs with `help://` or
  // `mcp://`, so the two span lists are disjoint.
  const mentions: PaintSpan[] =
    integrationSpans.length === 0
      ? fileSpans
      : fileSpans.length === 0
        ? integrationSpans
        : [...fileSpans, ...integrationSpans].sort((a, b) => a.from - b.from);
  const out: ComposerPaintRun[] = [];
  let base = 0;
  let mentionIndex = 0;
  for (const segment of magicKeywordSegments(text, firing)) {
    if (segment.keyword !== null) {
      const kw = segment.keyword;
      keywordColors(kw, phase).forEach((color, index) => {
        out.push({ text: segment.text[index]!, color, keyword: kw, kwIndex: index });
      });
    } else {
      const segmentStart = base;
      const segmentEnd = base + segment.text.length;
      while (
        mentionIndex < mentions.length &&
        mentions[mentionIndex]!.to <= segmentStart
      ) {
        mentionIndex += 1;
      }
      let position = 0;
      for (
        let index = mentionIndex;
        index < mentions.length && mentions[index]!.from < segmentEnd;
        index += 1
      ) {
        const span = mentions[index]!;
        const from = Math.max(span.from, segmentStart) - segmentStart;
        const to = Math.min(span.to, segmentEnd) - segmentStart;
        if (from > position) out.push({ text: segment.text.slice(position, from) });
        out.push(
          span.integration
            ? { text: segment.text.slice(from, to), iris: true, integration: true }
            : { text: segment.text.slice(from, to), iris: true },
        );
        position = to;
      }
      if (position < segment.text.length) {
        out.push({ text: segment.text.slice(position) });
      }
    }
    base += segment.text.length;
  }
  return out;
}
