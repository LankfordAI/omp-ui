import type { ItemInput } from "@omp-ui/core/agents/types";

// Only private notifications. Source checks require an explicit immutable
// grant and a literal predicate, never an inferred account or search query.
const condition = /^if (?:source|grant) ([a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}) (contains|is missing) "([^"\r\n]+)"$/i;
const request = /^(?:(?:can|could|would) you )?(?:please )?(?:remind me|(?:set|create|schedule) (?:a )?reminder(?: for me)?|ping me|notify me)\b[,:]? */i;
const needsScope = /^(?:(?:can|could|would) you )?(?:please )?(?:(?:follow up|check back|keep an eye on|monitor|watch|schedule|remind|alert me)\b|(?:if|when|unless)\b.*\b(?:remind|notify|ping|alert|follow up)\b)/i;
const timing = /\b(?:at|by|on) (\d{4}-\d{2}-\d{2})[T ]([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.(\d{1,3}))?)? *(Z|UTC|[+-](?:0\d|1[0-3]):[0-5]\d|[+-]14:00)\b|\bin ([1-9]\d{0,5}) *(minutes?|mins?|hours?|hrs?|m|h)\b/i;
const unclear = /\b(?:if|when|unless|until|once|after|before|or|instead|maybe|every|recurring|daily|weekly|monthly|tomorrow|today|tonight|later|soon|again|it|this|that|them|then|something|someone)\b|\b(?:at|on|by|in) \d|\d{4}-\d\d-\d\d|[;?`]/i;

export function parseCommitment(text: string, now: number): ItemInput | "ask" | null {
  const line = text.trim().replace(/[.!?]$/, "");
  if (/^(?:please )?remind me (?:what|how|where|why|who)\b/i.test(line)) return null;
  const prefix = request.exec(line);
  if (!prefix) return needsScope.test(line) ? "ask" : null;
  if (/\p{C}|\p{Zl}|\p{Zp}/u.test(line)) return "ask";
  const body = line.slice(prefix[0].length);
  const match = timing.exec(body);
  if (!match) return "ask";
  const end = match.index + match[0].length;
  if (match.index !== 0 && end !== body.length) return "ask";
  const subject = (match.index === 0 ? body.slice(end) : body.slice(0, match.index))
    .trim().replace(/^[:,] *|[:,]$/g, "").trim();
  const predicate = condition.exec(subject);
  if (!predicate && (!subject.replace(/^(?:to|about|for)\b/i, "").trim() || unclear.test(subject))) return "ask";
  const summary = `Remind me ${subject}`;
  if (Buffer.byteLength(summary) > 4096) return "ask";
  const [, date, hour, minute, second = "00", fraction = "0", zone, count, unit] = match;
  let dueAt: number;
  if (date) {
    // Date.parse normalizes invalid calendar dates (e.g. February 30).
    const day = new Date(`${date}T00:00:00Z`);
    if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== date || zone === "-00:00") return "ask";
    const offset = /^utc$/i.test(zone!) ? "Z" : zone;
    dueAt = Date.parse(`${date}T${hour}:${minute}:${second}.${fraction.padEnd(3, "0")}${offset}`);
  } else {
    dueAt = now + Number(count) * (/^h/i.test(unit!) ? 3_600_000 : 60_000);
  }
  if (!Number.isSafeInteger(dueAt) || dueAt <= now || dueAt > 8_640_000_000_000_000) return "ask";
  return { summary, quote: text, dueAt, urgent: false, condition: predicate ? {
    grantId: predicate[1]!.toLowerCase(), op: predicate[2]!.toLowerCase() === "contains" ? "contains" : "missing", value: predicate[3]!,
  } : null };
}
