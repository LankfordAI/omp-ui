// Remote host controls (issue #1272, omp 19.1): the RPC-host verbs an omp-ui
// client sends into a session it does not own — continue a parked run and
// interrupt-and-deliver the queued input. Pure module: tolerant response
// parsing and the version gate; the subprocess transport stays in the desktop
// packages (ADR-0002).
//
// Older runtimes REJECT every verb here with a failure response. The gate is
// the honest first filter; the renderer additionally latches the refusal
// ("Unknown command") so a host that misreports its version degrades to a
// disabled control — never to a fallback verb like `prompt`/`steer`, which
// would duplicate queued work (omp docs/rpc.md).
import { compareVersions } from "./semver";
import { isObject } from "./guards";

/** First omp with `resume` and `abort_and_deliver_queue`. */
export const HOST_CONTROLS_MIN_OMP = "19.1.0";

/** Unknown version hides the control: an older runtime rejects the verb. */
export function supportsHostControls(ompVersion: string | null): boolean {
  return ompVersion !== null && compareVersions(ompVersion, HOST_CONTROLS_MIN_OMP) >= 0;
}

// `resume` and `abort_and_deliver_queue` carry no payload; the command union
// in session-command.ts types them as plain `{ type }` frames. omp semantics
// (docs/rpc.md v19.1.0): `resume` is the TUI's `.`/`c` continue — a running
// turn is interrupted first, and queued input continues the run instead of
// the continue directive; it fails `Nothing to resume` with no conversation.
// `abort_and_deliver_queue` is the TUI's empty Enter — interrupt a streaming
// run that has queued input and continue it with that input, answering
// `aborted: false` (no-op) when nothing is streaming or queued.

/** Parses the `abort_and_deliver_queue` payload's `aborted` flag; null when
 *  the response carries no usable answer (the caller says nothing). */
export function parseDeliverQueueResult(value: unknown): boolean | null {
  if (!isObject(value)) return null;
  return typeof value.aborted === "boolean" ? value.aborted : null;
}
