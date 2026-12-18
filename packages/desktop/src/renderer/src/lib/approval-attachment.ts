import { approvalAnchorToolCallId, type ApprovalPrompt } from "@omp-ui/core/approval";
import type { RenderItem } from "./transcript";

/**
 * Returns the render-item `id` of the visible ToolItem that should host the
 * tab's active approval card, or `null` when the card must render floating
 * above the composer (issue #1817).
 */
export function resolveApprovalHostItemId(
  items: readonly RenderItem[],
  windowStart: number,
  prompt: ApprovalPrompt | null,
): string | null {
  if (prompt === null) return null;
  const anchorCallId = approvalAnchorToolCallId(prompt);
  if (anchorCallId === null) return null;
  for (let i = items.length - 1; i >= windowStart; i -= 1) {
    const item = items[i]!;
    if (item.kind === "tool" && item.toolCallId === anchorCallId) {
      return item.id;
    }
  }
  // Fallback: if parentToolCallId wasn't found directly, try toolCallId itself.
  if (prompt.parentToolCallId !== undefined && prompt.toolCallId !== undefined) {
    for (let i = items.length - 1; i >= windowStart; i -= 1) {
      const item = items[i]!;
      if (item.kind === "tool" && item.toolCallId === prompt.toolCallId) {
        return item.id;
      }
    }
  }
  return null;
}
