import { magicKeywordSegments, type MagicKeyword } from "@omp-ui/core/magic-keywords";
import { extractPersonMentions } from "@omp-ui/core/native-share";
import { keywordColors } from "./keyword-colors";
import { integrationMentionRanges, mentionRanges } from "./mentions";

export interface ComposerPaintRun {
  text: string;
  color?: string;
  iris?: boolean;
  integration?: boolean;
  person?: boolean;
  keyword?: MagicKeyword;
  kwIndex?: number;
}

interface PaintSpan {
  from: number;
  to: number;
  kind: "file" | "integration" | "person";
}

/** Splits draft text into keyword-color and resolved-mention paint runs. */
export function composerPaintRuns(
  text: string,
  knownPaths: ReadonlySet<string>,
  phase: number,
  firing: ReadonlySet<MagicKeyword>,
  allowIntegrations = true,
  knownPeople: readonly string[] = [],
): ComposerPaintRun[] {
  const fileSpans: PaintSpan[] = mentionRanges(text, knownPaths).map((r) => ({
    from: r.from,
    to: r.to,
    kind: "file",
  }));
  const integrationSpans: PaintSpan[] = allowIntegrations
    ? integrationMentionRanges(text).map((r) => ({
        from: r.from,
        to: r.to,
        kind: "integration",
      }))
    : [];
  const personSpans: PaintSpan[] =
    knownPeople.length > 0
      ? extractPersonMentions(text, knownPeople)
          .filter(
            (p) =>
              !fileSpans.some((f) => p.from < f.to && f.from < p.to) &&
              !integrationSpans.some((s) => p.from < s.to && s.from < p.to),
          )
          .map((p) => ({ from: p.from, to: p.to, kind: "person" as const }))
      : [];
  const mentions: PaintSpan[] = [...fileSpans, ...integrationSpans, ...personSpans].sort(
    (a, b) => a.from - b.from,
  );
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
          span.kind === "integration"
            ? { text: segment.text.slice(from, to), iris: true, integration: true }
            : span.kind === "person"
              ? { text: segment.text.slice(from, to), person: true }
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
