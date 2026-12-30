import { COUNCIL_AGENT } from "@omp-ui/core/council";

export interface ParsedCouncilBatch {
  context: string;
  tasks: Array<Record<string, unknown>>;
}

function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const part of content) {
    if (typeof part === "string") {
      parts.push(part);
    } else if (
      part !== null &&
      typeof part === "object" &&
      (part as Record<string, unknown>).type === "text" &&
      typeof (part as Record<string, unknown>).text === "string"
    ) {
      parts.push((part as Record<string, unknown>).text as string);
    }
  }
  return parts.join("\n");
}

function extractJsonFences(text: string): string[] {
  const out: string[] = [];
  const lines = text.split(/\r?\n/);
  let i = 0;
  while (i < lines.length) {
    const open = /^(`{3,})json\s*$/.exec(lines[i] ?? "");
    if (!open) {
      i += 1;
      continue;
    }
    const fence = open[1]!;
    const body: string[] = [];
    i += 1;
    while (i < lines.length && lines[i] !== fence) {
      body.push(lines[i]!);
      i += 1;
    }
    if (i < lines.length && lines[i] === fence) {
      out.push(body.join("\n"));
    }
    i += 1;
  }
  return out;
}

/**
 * Walks parsed provider messages newest-first and parses the latest Council
 * launch's variable-length JSON fences into exact `task` batch arguments.
 */
export function readCouncilBatches(messages: unknown): ParsedCouncilBatch[] {
  if (!Array.isArray(messages)) return [];
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg === null || typeof msg !== "object") continue;
    const text = messageText((msg as Record<string, unknown>).content);
    if (!text.includes("Council launch:")) continue;
    const fences = extractJsonFences(text);
    const batches: ParsedCouncilBatch[] = [];
    for (const raw of fences) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        continue;
      }
      if (parsed === null || typeof parsed !== "object") continue;
      const rec = parsed as Record<string, unknown>;
      if (typeof rec.context !== "string" || !rec.context.includes("Council launch:")) continue;
      if (!Array.isArray(rec.tasks) || rec.tasks.length === 0) continue;
      const allCouncil = rec.tasks.every(
        (t) =>
          t !== null &&
          typeof t === "object" &&
          (t as Record<string, unknown>).agent === COUNCIL_AGENT,
      );
      if (!allCouncil) continue;
      batches.push({
        context: rec.context,
        tasks: rec.tasks as Array<Record<string, unknown>>,
      });
    }
    if (batches.length > 0) return batches;
  }
  return [];
}
