import { isApprovalMode } from "./approval";
import type { ApprovalMode } from "./types";

/** `setStatus` key carrying the JSON live approval mode snapshot. Routed, never rendered raw. */
export const APPROVAL_BRIDGE_STATUS_KEY = "omp-ui:approval";

/** Slash command the renderer sends to read live approval mode or deny a pending call with a reason. */
export const APPROVAL_BRIDGE_COMMAND = "omp-ui-approval";

/** Maximum length of a user-supplied denial reason sent to omp. */
export const DENIAL_REASON_MAX = 500;

/** Encodes the JSON argument for denying one pending tool approval with a reason. */
export function denyApprovalArgs(toolCallId: string, reason: string): string {
  return JSON.stringify({
    toolCallId,
    reason: reason.trim().slice(0, DENIAL_REASON_MAX),
  });
}

/** Parses the JSON published on {@link APPROVAL_BRIDGE_STATUS_KEY}; null when malformed or absent. */
export function parseLiveApprovalMode(text: string | undefined): ApprovalMode | null {
  if (!text) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== "object") return null;
  const mode = (parsed as Record<string, unknown>).mode;
  return isApprovalMode(mode) ? mode : null;
}
