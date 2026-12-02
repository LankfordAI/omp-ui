// Upstream omp 19.4.1 assistant-abort classification and label resolution
// (`packages/ai/src/error/flags.ts`, `packages/coding-agent/src/session/transcript/messages.ts`).
// Pure TypeScript with zero Node or Electron imports so the desktop renderer
// can import it through the `@omp-ui/core/assistant-abort` subpath.

/**
 * pi-ai `Flag.SilentAbort` bit (omp 19.4.1 `errorId`).
 * Set on internal aborts that close as done rather than interrupted
 * (for example plan transitions and TTSR rewinds).
 */
export const OMP_ERROR_FLAG_SILENT_ABORT = 0x0200_0000;

/**
 * pi-ai `Flag.UserInterrupt` bit (omp 19.4.1 `errorId`).
 * Set on user interrupts (Esc / RPC abort) and parent-agent stops.
 */
export const OMP_ERROR_FLAG_USER_INTERRUPT = 0x0400_0000;

/**
 * pi-ai `Flag.Abort` bit (omp 19.4.1 `errorId`).
 * Set on generic `AbortError` failures without a specific user-facing reason.
 */
export const OMP_ERROR_FLAG_ABORT = 0x0800_0000;

/** Legacy / fallback sentinel `errorMessage` for silent aborts. */
export const SILENT_ABORT_MARKER = "__omp.silent_abort__";

/** Standard `errorMessage` stamped on user-initiated interrupts. */
export const USER_INTERRUPT_LABEL = "Interrupted by user";

/** Standard `errorMessage` stamped when a parent agent stops a child agent. */
export const AGENT_KILL_LABEL = "Stopped by parent agent";

/** Default `AbortError` message treated as a generic abort. */
export const GENERIC_ABORT_SENTINEL = "Request was aborted";

export interface AssistantAbortLike {
  stopReason?: unknown;
  errorId?: unknown;
  errorMessage?: unknown;
  interrupted?: unknown;
}

/** True when the assistant abort is an internal silent abort that closes as done. */
export function isSilentAbort(
  message: Pick<AssistantAbortLike, "errorId" | "errorMessage">,
): boolean {
  return (
    (typeof message.errorId === "number" &&
      (message.errorId & OMP_ERROR_FLAG_SILENT_ABORT) !== 0) ||
    message.errorMessage === SILENT_ABORT_MARKER
  );
}

/** True when `reason` is one of omp's explicit interrupt reasons. */
export function isInterruptReason(reason: unknown): boolean {
  return reason === USER_INTERRUPT_LABEL || reason === AGENT_KILL_LABEL;
}

/** True when the abort originated from a user interrupt or parent-agent stop. */
export function isUserInterruptAbort(
  message: Pick<AssistantAbortLike, "errorId" | "errorMessage">,
): boolean {
  return (
    (typeof message.errorId === "number" &&
      (message.errorId & OMP_ERROR_FLAG_USER_INTERRUPT) !== 0) ||
    isInterruptReason(message.errorMessage)
  );
}

/**
 * True when an assistant reply should be treated as interrupted (no answer).
 * An explicit boolean `interrupted` flag takes precedence over `stopReason`.
 */
export function isInterruptedAssistant(message: AssistantAbortLike): boolean {
  if (typeof message.interrupted === "boolean") return message.interrupted;
  return message.stopReason === "aborted" && !isSilentAbort(message);
}

/**
 * True when an interrupted assistant reply should display an inline abort reason.
 * Silent aborts and user/parent-agent interrupts draw no inline abort label.
 */
export function shouldRenderAbortReason(message: AssistantAbortLike): boolean {
  return isInterruptedAssistant(message) && !isUserInterruptAbort(message);
}

/** Resolves the display label for an aborted assistant reply. */
export function resolveAbortLabel(
  message: Pick<AssistantAbortLike, "errorId" | "errorMessage">,
): string {
  if (
    (typeof message.errorId === "number" &&
      (message.errorId & OMP_ERROR_FLAG_ABORT) !== 0) ||
    typeof message.errorMessage !== "string" ||
    message.errorMessage.trim() === "" ||
    message.errorMessage === GENERIC_ABORT_SENTINEL ||
    isSilentAbort(message)
  ) {
    return "Operation aborted";
  }
  return message.errorMessage.trim();
}
