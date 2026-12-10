// Remote host controls (issue #1272, omp 19.1): continue and
// interrupt-and-deliver-queue for sessions this app steers remotely — joined
// remote-instance tabs, fleet dispatch targets — the surfaces whose composer
// already rides `rpc:send` to the owning host.
//
// Rejection discipline (docs/rpc.md): an omp without these verbs answers
// `Unknown command: <type>`. The first such answer latches the tab's control
// off (`hostControlsUnsupported`) until the process is replaced — nothing is
// ever retried with a fallback verb, because a `prompt`/`steer` retry would
// duplicate work omp already queued. Never fall back; never re-send.
import {
  HOST_CONTROLS_MIN_OMP,
  parseDeliverQueueResult,
  supportsHostControls,
} from "@omp-ui/core/host-controls";
import type { UiStore } from "../types";
import { respData, type GetState, type StoreMachinery } from "./shared";

/** omp's dispatch answer for a verb its build does not know (rpc-mode.ts). */
const UNKNOWN_COMMAND_PREFIX = "Unknown command:";

/** The hint every refused host-control shows: the verbs shipped together in
 *  omp 19.1, so one sentence serves both continue and deliver-queue. */
export const HOST_CONTROLS_UPDATE_HINT = `this omp has no remote host controls — update omp to ${HOST_CONTROLS_MIN_OMP} or later`;

export type HostControlsSlice = Pick<UiStore, "continueRun" | "deliverQueue">;

export function createHostControlsSlice(
  get: GetState,
  m: StoreMachinery,
): HostControlsSlice {
  /** Latch the tab's host controls off for this process lifetime. */
  const latchUnsupported = (tabId: string): void => {
    m.patchRpc(tabId, { hostControlsUnsupported: true });
  };

  /** True when the tab already refused one of these verbs this process. */
  const latched = (tabId: string): boolean =>
    get().rpc[tabId]?.hostControlsUnsupported === true;

  /**
   * The gate before the send, exactly as `abortAgent` picks its verb from
   * the host version (issue #776's discipline): an omp the roster reports as
   * older than 19.1 never sees a command it would only reject, and an
   * unknown version is treated as old. The latch covers the reverse lie — a
   * runtime that claims 19.1 but answers `Unknown command`.
   */
  const gateOpen = (tabId: string): boolean =>
    supportsHostControls(get().rpc[tabId]?.capabilities?.ompVersion ?? null);

  /** Send permission: gated, not yet latched by a refusal. */
  const allowed = (tabId: string): boolean => !latched(tabId) && gateOpen(tabId);

  /**
   * `runCommand` swallows the failure text into the tab's banner; this reads
   * the banner back so an old-host refusal can latch the control, while every
   * other failure keeps surfacing there unchanged.
   */
  const refusedUnknown = (tabId: string, command: string): boolean => {
    const failure = get().rpc[tabId]?.failure;
    return (
      failure?.command === command &&
      failure.message.includes(UNKNOWN_COMMAND_PREFIX)
    );
  };

  const continueRun = async (tabId: string): Promise<boolean> => {
    if (!m.acceptsCommands(tabId) || !allowed(tabId)) return false;
    const response = await m.runCommand(tabId, { type: "resume" });
    if (response === null) {
      if (refusedUnknown(tabId, "resume")) latchUnsupported(tabId);
      return false;
    }
    // omp answers once the continuation is under way; re-read so the tab's
    // running state settles without waiting for the next pushed frame.
    void get().refreshState(tabId);
    return true;
  };

  const deliverQueue = async (tabId: string): Promise<boolean> => {
    if (!m.acceptsCommands(tabId) || !allowed(tabId)) return false;
    const response = await m.runCommand(tabId, { type: "abort_and_deliver_queue" });
    if (response === null) {
      if (refusedUnknown(tabId, "abort_and_deliver_queue")) latchUnsupported(tabId);
      return false;
    }
    // `aborted: false` is a success-shaped no-op (nothing streaming or
    // queued): say nothing and re-read nothing — the queue did not move. A
    // real interrupt-and-deliver settles the chip and the running state, so
    // only then does the tab re-read.
    if (parseDeliverQueueResult(respData(response)) === true) void get().refreshState(tabId);
    return true;
  };

  return { continueRun, deliverQueue };
}
