import * as path from "node:path";
import { TOOL_ENABLED_KEYS } from "./omp-capability-keys";
import { removeLineageArtifact, writeLineageArtifact } from "./lineage-artifact";

/**
 * A Chat (ADR-0059) runs in a fresh scratch directory per chat. Under the
 * `per-project-tagged` memory scoping omp-ui seeds, every scratch cwd would
 * mint its own empty project bank, so nothing one chat learned would reach
 * the next. A per-run `--config` overlay (the ADR-0038 pattern, same as the
 * private pin) points every chat at omp's global bank instead.
 *
 * The same overlay carries the Chat-scope tool-enable overrides (issue
 * #1579): entries of the registry's `chatToolOverrides` map projected to their
 * `<tool>.enabled` gate key as nested YAML blocks (`bash:\n  enabled: false`).
 * CLI overlays outrank project/user config in omp's precedence chain, so the
 * chat-only map wins over the global settings for chats. Names outside
 * `TOOL_ENABLED_KEYS` (a tool retired by an omp upgrade) are dropped — the
 * registry entry stays inert and nothing unknown is ever written to a config
 * file. The overlay deep-merges with the private overlay (ADR-0031) when a
 * chat is also private. Binds at process start; every spawn and resume
 * re-derives it from the record.
 */

const OVERLAY_NAME = "omp-ui-chat.yml";

export function chatOverlayPath(lineageDir: string): string {
  return path.join(lineageDir, OVERLAY_NAME);
}

/** Writes the global-bank pin (and any chat tool gates), or removes a stale artifact and returns null. */
export function writeChatOverlay(
  lineageDir: string,
  chat: boolean,
  toolOverrides: Record<string, boolean> = {},
): string | null {
  const file = chatOverlayPath(lineageDir);
  if (chat !== true) {
    removeLineageArtifact(file);
    return null;
  }
  // One nested block per gate key, deduplicated: `checkpoint`/`rewind` share
  // `checkpoint.enabled`, and duplicate YAML keys would make omp reject the
  // whole overlay. Unknown tool names never reach the file.
  const gates = new Map<string, boolean>();
  for (const [tool, enabled] of Object.entries(toolOverrides)) {
    const gate = TOOL_ENABLED_KEYS.find((row) => row.tool === tool);
    if (gate === undefined) continue;
    gates.set(gate.key, enabled);
  }
  let content = "mnemopi:\n  scoping: global\n";
  for (const [key, enabled] of gates) {
    const [section, leaf] = key.split(".");
    if (section === undefined || leaf === undefined) continue;
    content += `${section}:\n  ${leaf}: ${enabled ? "true" : "false"}\n`;
  }
  return writeLineageArtifact(lineageDir, file, content);
}
