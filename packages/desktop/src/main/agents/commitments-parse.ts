import type { AgentScheduleInput, ItemInput } from "@omp-ui/core/agents/types";
import { isValidTimeZone, presetCron } from "@omp-ui/core/scheduled-prompt";

// Only private notifications. Source checks require an explicit immutable
// grant and a literal predicate, never an inferred account or search query.
const condition = /^if (?:source|grant) ([a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}) (contains|is missing) "([^"\r\n]+)"$/i;
const request = /^(?:(?:can|could|would) you )?(?:please )?(?:remind me|(?:set|create|schedule) (?:a )?reminder(?: for me)?|ping me|notify me)\b[,:]? */i;
const needsScope = /^(?:(?:can|could|would) you )?(?:please )?(?:(?:follow up|check back|keep an eye on|monitor|watch|schedule|remind|alert me)\b|(?:if|when|unless)\b.*\b(?:remind|notify|ping|alert|follow up)\b)/i;
const timing = /\b(?:at|by|on) (\d{4}-\d{2}-\d{2})[T ]([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.(\d{1,3}))?)? *(Z|UTC|[+-](?:0\d|1[0-3]):[0-5]\d|[+-]14:00)\b|\bin ([1-9]\d{0,5}) *(minutes?|mins?|hours?|hrs?|m|h)\b/i;
const unclear = /\b(?:if|when|unless|until|once|after|before|or|instead|maybe|every|recurring|daily|weekly|monthly|tomorrow|today|tonight|later|soon|again|it|this|that|them|then|something|someone)\b|\b(?:at|on|by|in) \d|\d{4}-\d\d-\d\d|[;?`]/i;

type Commitment = ItemInput & { schedule?: AgentScheduleInput };

// A complete request for a private briefing, not a quoted instruction,
// conditional request or a request to notify some other audience.
const briefing = /^(?:brief me|(?:(?:send|give|prepare for) me|schedule|create|set up|prepare|i want) (?:a |my )?(weekday )?(?:morning )?briefing)\b[,:]? */i;
const weekdays = /^(?:(?:every|each) weekday|(?:on )?weekdays)\b[,:]? */i;
const clock = /^at (\d{1,2})(?::([0-5]\d))?(?: *(am|pm))? +(?:in )?(UTC|[a-z]+\/[\w+/-]{1,90})$/i;

function parseBriefing(line: string, quote: string): Commitment | "ask" | null {
  const body = line.replace(/^(?:(?:can|could|would) you )?(?:please )?/i, "");
  const prefix = briefing.exec(body);
  const first = weekdays.exec(body);
  if (!first && (!prefix || !/\b(?:weekdays?|at|daily|weekly|recurring|every|schedule)\b/i.test(body))) return null;
  if (/\p{C}|\p{Zl}|\p{Zp}/u.test(line)) return "ask";
  let time: string;
  if (prefix) {
    const tail = body.slice(prefix[0].length);
    const cadence = weekdays.exec(tail);
    if (prefix[1]) time = tail;
    else if (cadence) time = tail.slice(cadence[0].length);
    else {
      const suffix = / (?:every weekday|each weekday|(?:on )?weekdays)$/i.exec(tail);
      if (!suffix) return "ask";
      time = tail.slice(0, suffix.index);
    }
  } else {
    const tail = body.slice(first![0].length);
    const at = tail.search(/,? (?:brief me|send me|give me|prepare|schedule|create|set up)\b/i);
    if (at < 0) return null;
    const action = tail.slice(at).replace(/^,? /, "");
    if (briefing.exec(action)?.[0] !== action) return "ask";
    time = tail.slice(0, at);
  }
  const match = clock.exec(time);
  if (!match) return "ask";
  const [, hh, mm, meridiem, zone] = match;
  const timeZone = zone!.toUpperCase() === "UTC" ? "UTC" : zone!;
  let hour = Number(hh);
  if (!isValidTimeZone(timeZone)) return "ask";
  if (meridiem) {
    if (hour < 1 || hour > 12) return "ask";
    hour = hour % 12 + (meridiem.toLowerCase() === "pm" ? 12 : 0);
  } else if (!mm || hour > 23) return "ask";
  const expr = presetCron({ kind: "weekdays", hour, minute: Number(mm ?? 0) });
  return { summary: "Prepare my weekday briefing", quote, condition: null, dueAt: null, urgent: false,
    schedule: { schedule: { kind: "cron", expr }, enabled: true, locked: false, timeZone } };
}

export function parseCommitment(text: string, now: number): Commitment | "ask" | null {
  const line = text.trim().replace(/[.!?]$/, "");
  const recurring = parseBriefing(line, text);
  if (recurring) return recurring;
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
