export const PERSISTENT_THINKING_LEVEL = "persistent";

export function isPersistentThinking(level: string | null | undefined): boolean {
  return level === PERSISTENT_THINKING_LEVEL;
}

/**
 * Highest standard depth for Auto-off fallback and Auto preview; never auto-picks
 * opt-in `persistent` unless it is the only advertised effort.
 */
export function defaultManualEffort(efforts: readonly string[]): string | undefined {
  for (let i = efforts.length - 1; i >= 0; i--) {
    if (efforts[i] !== PERSISTENT_THINKING_LEVEL) return efforts[i];
  }
  return efforts[efforts.length - 1];
}

/**
 * Default Auto preview stop index: second-highest standard effort so Auto preview
 * never lands on opt-in `persistent`.
 */
export function defaultAutoPreviewIndex(efforts: readonly string[]): number {
  const standardIndices: number[] = [];
  for (let i = 0; i < efforts.length; i++) {
    if (efforts[i] !== PERSISTENT_THINKING_LEVEL) standardIndices.push(i);
  }
  if (standardIndices.length > 0) {
    return standardIndices[Math.max(0, standardIndices.length - 2)]!;
  }
  return Math.max(0, efforts.length - 2);
}

/** Compact slider tick glyph (omp 19.6.0 pi-tui uses ∞ for persistent). */
export function thinkingTickLabel(level: string): string {
  return level === PERSISTENT_THINKING_LEVEL ? "∞" : level;
}

/** Menu / capsule / pill display text. */
export function thinkingDisplayLabel(level: string): string {
  return level === PERSISTENT_THINKING_LEVEL ? "∞ persistent" : level;
}

export function thinkingLevelTitle(level: string): string | undefined {
  return level === PERSISTENT_THINKING_LEVEL
    ? "Persistent — sustained reasoning for long-running tasks with a renewable deadline"
    : undefined;
}
