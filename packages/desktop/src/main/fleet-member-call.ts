/**
 * Shared fleet member transport helpers (issue #1629): common deadline,
 * timeout sentinel, error formatting, member-prefixed refusal semantics, and
 * `callFleetMember()` shared by `FleetHostManager` and `SessionScheduler`.
 */

/** Exec/project/grant/session-verb calls race this bound: inside the 60 s host-answer watchdog. */
export const MEMBER_CALL_DEADLINE_MS = 45_000;

export const TIMED_OUT = Symbol("timed out");

export function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** `work`, or TIMED_OUT once `ms` pass first; a rejection still rejects. Executor
 *  form, not Promise.withResolvers: the node tsconfig lib is ES2022 (system-open.ts). */
export function within<T>(work: Promise<T>, ms: number): Promise<T | typeof TIMED_OUT> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Prefixes a member's own refusal with the machine it happened on (issue
 * #1398): on the manager, "fleet exec is off on this machine" reads as this
 * computer's switch. `On <nickname>: ` names the member without matching any
 * string — every refusal that came back from that member rides through here.
 */
export function onMember(name: string, reason: string): string {
  return `On ${name}: ${reason}`;
}

/** Structural check for the `{ status: "refused"; reason: string }` member refusal shape. */
export function isRefusalOutcome(outcome: unknown): outcome is { status: "refused"; reason: string } {
  return (
    typeof outcome === "object" &&
    outcome !== null &&
    "status" in outcome &&
    outcome.status === "refused" &&
    "reason" in outcome &&
    typeof outcome.reason === "string"
  );
}

/**
 * One member call inside the deadline; every failure reads as a refusal. A
 * refusal that came back from the member (or the call failing / timing out)
 * is prefixed with that member's name (issue #1398): the strings members say —
 * "on this machine", "this machine's ceiling" — read as the manager's own
 * computer otherwise.
 */
export async function callFleetMember<Outcome>(
  request: (id: string, channel: string, args: unknown[]) => Promise<unknown>,
  machineKey: string,
  channel: string,
  args: unknown[],
  name: string,
  deadlineMs = MEMBER_CALL_DEADLINE_MS,
): Promise<Outcome | { status: "refused"; reason: string }> {
  try {
    const answer = await within(request(machineKey, channel, args), deadlineMs);
    if (answer === TIMED_OUT) {
      return { status: "refused", reason: onMember(name, `no answer within ${deadlineMs / 1000} s`) };
    }
    const outcome = answer as Outcome;
    if (isRefusalOutcome(outcome)) {
      return { ...outcome, reason: onMember(name, outcome.reason) };
    }
    return outcome;
  } catch (err) {
    return { status: "refused", reason: onMember(name, messageOf(err)) };
  }
}
