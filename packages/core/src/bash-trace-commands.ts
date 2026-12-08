/**
 * Work Tape program breakdown for embedded-shell `bash` calls (issue #1623).
 *
 * Pure, zero-import module (Web `TextEncoder`/`TextDecoder` only) so both
 * `packages/core` and renderer/browser bundles can parse `details.trace`
 * (`ShellTrace`) and subagent `currentToolCommands` (`TspTapeCommand[]`).
 */

export type BashProgramState = "running" | "ok" | "fail";

export interface BashProgramEntry {
  name?: string;
  command: string;
  startMs: number;
  durationMs?: number;
  exitCode?: number;
  state: BashProgramState;
  runs?: number;
}

const PROGRAM_RESOLUTIONS: Record<string, true> = {
  external: true,
  native: true,
  tool: true,
  device: true,
  self_shell: true,
  not_found: true,
};

/** A command word that is its own literal text: nothing to unquote, expand or glob. */
const LITERAL_WORD = /^[\w./+@%:,-]+$/;

const MAX_COMMAND_CHARS = 160;
const MAX_TITLE_SEGMENTS = 4;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8");

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isByteArray(value: unknown): value is number[] {
  return (
    Array.isArray(value) &&
    value.every((b) => typeof b === "number" && Number.isInteger(b) && b >= 0 && b <= 255)
  );
}

function collapseCommand(text: string): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (collapsed.length <= MAX_COMMAND_CHARS) return collapsed;
  return `${collapsed.slice(0, MAX_COMMAND_CHARS - 1)}…`;
}

function nodeSpan(node: Record<string, unknown>): [number, number] | undefined {
  if (isFiniteNumber(node.lo) && isFiniteNumber(node.hi)) {
    return [node.lo, node.hi];
  }
  if (
    Array.isArray(node.span) &&
    node.span.length === 2 &&
    isFiniteNumber(node.span[0]) &&
    isFiniteNumber(node.span[1])
  ) {
    return [node.span[0], node.span[1]];
  }
  return undefined;
}

function extractCommandName(
  nodes: readonly unknown[],
  id: number,
  cmdLo: number,
  cmdHi: number,
  source: Uint8Array,
): string | undefined {
  for (let i = id + 1; i < nodes.length; i++) {
    const child = nodes[i];
    if (!isRecord(child)) continue;
    const span = nodeSpan(child);
    if (!span) continue;
    const [lo, hi] = span;
    if (lo < cmdLo || hi > cmdHi) return undefined;
    if (child.p !== id || child.k !== "word") continue;
    if (lo < 0 || hi < lo || hi > source.length) return undefined;
    const word = decoder.decode(source.subarray(lo, hi));
    if (!LITERAL_WORD.test(word)) return undefined;
    const base = word.slice(word.lastIndexOf("/") + 1);
    return base.length > 0 ? base : undefined;
  }
  return undefined;
}

function resolveUnitBytes(
  unit: Record<string, unknown>,
  scriptText: string,
  scriptBytesRef: { bytes?: Uint8Array },
): Uint8Array | undefined {
  if (isFiniteNumber(unit.at) && Number.isInteger(unit.at) && unit.at >= 0) {
    const scriptBytes = (scriptBytesRef.bytes ??= encoder.encode(scriptText));
    if (unit.at > scriptBytes.length) return undefined;
    return scriptBytes.subarray(unit.at);
  }
  if (typeof unit.source === "string") {
    return encoder.encode(unit.source);
  }
  if (isByteArray(unit.source)) {
    return Uint8Array.from(unit.source);
  }
  return undefined;
}

/**
 * Extract executed programs from a bash tool result's `details.trace` (`ShellTrace`),
 * sorted ascending by `startMs`. Returns `[]` when `trace` is absent or malformed.
 */
export function parseBashPrograms(details: unknown): BashProgramEntry[] {
  const trace = isRecord(details) ? details.trace : undefined;
  if (!isRecord(trace) || typeof trace.script !== "string" || !Array.isArray(trace.units)) {
    return [];
  }

  const entries: BashProgramEntry[] = [];
  const scriptBytesRef: { bytes?: Uint8Array } = {};

  for (const rawUnit of trace.units) {
    if (!isRecord(rawUnit)) continue;
    if (rawUnit.callout === true) continue;
    if (!Array.isArray(rawUnit.nodes)) continue;

    const source = resolveUnitBytes(rawUnit, trace.script, scriptBytesRef);
    if (!source) continue;

    for (let n = 0; n < rawUnit.nodes.length; n++) {
      const node = rawUnit.nodes[n];
      if (!isRecord(node)) continue;
      if (node.k !== "simple") continue;
      if (!isFiniteNumber(node.at)) continue;
      if (typeof node.res !== "string" || PROGRAM_RESOLUTIONS[node.res] !== true) continue;
      if (node.state === "pending" || node.state === "skipped") continue;

      const span = nodeSpan(node);
      if (!span) continue;
      const [lo, hi] = span;
      if (lo < 0 || hi < lo || hi > source.length) continue;

      const command = collapseCommand(decoder.decode(source.subarray(lo, hi)));
      if (command.length === 0) continue;

      const name = extractCommandName(rawUnit.nodes, n, lo, hi, source);
      const startMs = Math.max(0, Math.round(node.at / 1e6));
      const exitCode =
        typeof node.st === "number" && Number.isInteger(node.st) ? node.st : undefined;
      const isLive =
        node.state === "running" ||
        (isFiniteNumber(node.live) && node.live > 0) ||
        node.live === true;
      const state: BashProgramState = isLive
        ? "running"
        : node.state === "fail" || (exitCode !== undefined && exitCode !== 0)
          ? "fail"
          : "ok";
      const durationMs =
        isFiniteNumber(node.ns) && node.ns >= 0 && !(state === "running" && node.ns === 0)
          ? Math.round(node.ns / 1e6)
          : undefined;
      const runs =
        typeof node.runs === "number" && Number.isInteger(node.runs) && node.runs > 1
          ? node.runs
          : undefined;

      entries.push({
        ...(name !== undefined ? { name } : {}),
        command,
        startMs,
        ...(durationMs !== undefined ? { durationMs } : {}),
        ...(exitCode !== undefined ? { exitCode } : {}),
        state,
        ...(runs !== undefined ? { runs } : {}),
      });
    }
  }

  entries.sort((a, b) => a.startMs - b.startMs);
  return entries;
}

/**
 * Parse subagent `TspTapeCommand[]` (`currentToolCommands` / `recentTools[].commands`)
 * into `BashProgramEntry[]`.
 */
export function parseTapeCommands(raw: unknown): BashProgramEntry[] {
  if (!Array.isArray(raw)) return [];
  const entries: BashProgramEntry[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    if (!isFiniteNumber(item.t0)) continue;
    if (typeof item.label !== "string") continue;
    if (item.state !== "run" && item.state !== "ok" && item.state !== "err") continue;

    const command = collapseCommand(item.label);
    if (command.length === 0) continue;

    const state: BashProgramState =
      item.state === "run" ? "running" : item.state === "err" ? "fail" : "ok";
    const name = typeof item.name === "string" && item.name.length > 0 ? item.name : undefined;
    const durationMs =
      isFiniteNumber(item.t1) && item.t1 >= item.t0
        ? Math.round(item.t1 - item.t0)
        : undefined;
    const runs =
      typeof item.runs === "number" && Number.isInteger(item.runs) && item.runs > 1
        ? item.runs
        : undefined;

    entries.push({
      ...(name !== undefined ? { name } : {}),
      command,
      startMs: Math.round(item.t0),
      ...(durationMs !== undefined ? { durationMs } : {}),
      state,
      ...(runs !== undefined ? { runs } : {}),
    });
  }
  return entries;
}

/**
 * Format a compact multi-program headline (`rg · sed · python3`, `rg ×3 · sed`,
 * or `a · b · c · +N` when > 4 consecutive named groups).
 * Returns `undefined` when fewer than 2 distinct consecutive named groups exist.
 */
export function formatBashProgramsTitle(
  programs: readonly BashProgramEntry[],
): string | undefined {
  const groups: Array<{ name: string; count: number }> = [];
  for (const entry of programs) {
    if (!entry.name) continue;
    const weight = entry.runs ?? 1;
    const prev = groups[groups.length - 1];
    if (prev && prev.name === entry.name) {
      prev.count += weight;
    } else {
      groups.push({ name: entry.name, count: weight });
    }
  }
  if (groups.length < 2) return undefined;

  const formatGroup = (g: { name: string; count: number }) =>
    g.count > 1 ? `${g.name} ×${g.count}` : g.name;

  if (groups.length <= MAX_TITLE_SEGMENTS) {
    return groups.map(formatGroup).join(" · ");
  }
  const head = groups.slice(0, MAX_TITLE_SEGMENTS - 1).map(formatGroup);
  head.push(`+${groups.length - (MAX_TITLE_SEGMENTS - 1)}`);
  return head.join(" · ");
}

/** Structural equality for heartbeat deduplication on `tool_execution_update`. */
export function sameBashPrograms(
  a: readonly BashProgramEntry[] | undefined,
  b: readonly BashProgramEntry[] | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!;
    const y = b[i]!;
    if (
      x.name !== y.name ||
      x.command !== y.command ||
      x.startMs !== y.startMs ||
      x.durationMs !== y.durationMs ||
      x.exitCode !== y.exitCode ||
      x.state !== y.state ||
      x.runs !== y.runs
    ) {
      return false;
    }
  }
  return true;
}
