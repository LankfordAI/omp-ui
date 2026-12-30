// Shared eval media evidence parser for live frames and transcript replay
// (omp 19.9.0, issues #1989/#1991).

import { evalMediaPaths } from "@omp-ui/core/eval-media";

export type EvalMediaJobStatus = "queued" | "running" | "succeeded" | "failed" | "cancelled";

export interface EvalMediaJobSummary {
  jobId: string;
  model?: string;
  status?: EvalMediaJobStatus;
  queuePosition?: number;
  adjustments?: string;
  error?: string;
}

export interface EvalMedia {
  paths?: string[];
  methods?: string[];
  provider?: string;
  model?: string;
  size?: string;
  quality?: string;
  voice?: string;
  jobs?: EvalMediaJobSummary[];
}

const MAX_ID_LEN = 256;
const KNOWN_JOB_STATUSES: Readonly<Record<string, EvalMediaJobStatus>> = {
  queued: "queued",
  running: "running",
  succeeded: "succeeded",
  failed: "failed",
  cancelled: "cancelled",
};

function capId(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_ID_LEN) return undefined;
  if (/\s/.test(trimmed)) return undefined;
  return trimmed;
}

function extractMediaMethods(details: unknown): string[] | undefined {
  if (details === null || typeof details !== "object") return undefined;
  const cells = (details as Record<string, unknown>).cells;
  if (!Array.isArray(cells)) return undefined;

  const seen = new Set<string>();
  const methods: string[] = [];
  for (const cell of cells) {
    if (cell === null || typeof cell !== "object") continue;
    const events = (cell as Record<string, unknown>).statusEvents;
    if (!Array.isArray(events)) continue;
    for (const ev of events) {
      if (ev === null || typeof ev !== "object") continue;
      const e = ev as Record<string, unknown>;
      if (e.op !== "media") continue;
      const raw = typeof e.detail === "string" ? e.detail : typeof e.error === "string" ? e.error : "";
      const m = /^([a-zA-Z0-9_.]+)/.exec(raw.trim());
      if (m === null) continue;
      const token = m[1]!;
      if (seen.has(token)) continue;
      seen.add(token);
      methods.push(token);
    }
  }
  return methods.length > 0 ? methods : undefined;
}

function extractSummaryLines(details: unknown, text: string): string[] {
  const lines: string[] = [];
  if (details !== null && typeof details === "object") {
    const cells = (details as Record<string, unknown>).cells;
    if (Array.isArray(cells)) {
      for (const cell of cells) {
        if (cell === null || typeof cell !== "object") continue;
        const c = cell as Record<string, unknown>;
        const events = c.statusEvents;
        if (Array.isArray(events)) {
          for (const ev of events) {
            if (ev === null || typeof ev !== "object") continue;
            const e = ev as Record<string, unknown>;
            if (e.op === "log" && typeof e.message === "string") {
              lines.push(...e.message.split(/\r?\n/));
            }
          }
        }
        if (typeof c.output === "string" && c.output.length > 0) {
          lines.push(...c.output.split(/\r?\n/));
        }
      }
    }
  }
  if (lines.length === 0 && text.length > 0) {
    lines.push(...text.split(/\r?\n/));
  }
  return lines;
}

/**
 * Parse structured media evidence from an `eval` tool result.
 * Requires media evidence (`details.mediaPaths` or `statusEvents` with `op: "media"`)
 * before interpreting summary lines.
 */
export function parseEvalMedia(
  name: unknown,
  details: unknown,
  text: string,
): EvalMedia | undefined {
  if (name !== "eval") return undefined;
  const paths = evalMediaPaths(name, details);
  const methods = extractMediaMethods(details);

  if (paths === undefined && methods === undefined) return undefined;

  const result: EvalMedia = {};
  if (paths !== undefined) result.paths = paths;
  if (methods !== undefined) result.methods = methods;

  const lines = extractSummaryLines(details, text);
  const jobsById = new Map<string, EvalMediaJobSummary>();
  let currentJob: EvalMediaJobSummary | null = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.length === 0) continue;

    let m: RegExpExecArray | null;
    if ((m = /^Provider:\s*(.+)$/.exec(line)) !== null) {
      if (result.provider === undefined) result.provider = m[1]!.trim();
    } else if ((m = /^Model:\s*(.+)$/.exec(line)) !== null) {
      const model = m[1]!.trim();
      if (currentJob !== null && currentJob.model === undefined) {
        currentJob.model = model;
      } else if (result.model === undefined) {
        result.model = model;
      }
    } else if ((m = /^Voice:\s*(.+)$/i.exec(line)) !== null) {
      if (result.voice === undefined) result.voice = m[1]!.trim();
    } else if ((m = /^Size:\s*(.+)$/i.exec(line)) !== null) {
      if (result.size === undefined) result.size = m[1]!.trim();
    } else if ((m = /^Quality:\s*(.+)$/i.exec(line)) !== null) {
      if (result.quality === undefined) result.quality = m[1]!.trim();
    } else if ((m = /^Job:\s*(\S+)$/.exec(line)) !== null) {
      const id = capId(m[1]!);
      if (id !== undefined) {
        const existing = jobsById.get(id);
        if (existing !== undefined) {
          currentJob = existing;
        } else {
          currentJob = { jobId: id };
          if (result.model !== undefined) currentJob.model = result.model;
          jobsById.set(id, currentJob);
        }
      }
    } else if ((m = /^Status:\s*([a-zA-Z]+)(?:\s+\(position\s+(\d+)\))?$/i.exec(line)) !== null) {
      if (currentJob !== null) {
        const st = KNOWN_JOB_STATUSES[m[1]!.toLowerCase()];
        if (st !== undefined) currentJob.status = st;
        if (m[2] !== undefined) {
          const pos = Number.parseInt(m[2], 10);
          if (Number.isFinite(pos)) currentJob.queuePosition = pos;
        }
      }
    } else if ((m = /^Adjusted:\s*(.+)$/.exec(line)) !== null) {
      if (currentJob !== null) currentJob.adjustments = m[1]!.trim();
    } else if ((m = /^Error:\s*(.+)$/.exec(line)) !== null) {
      if (currentJob !== null) currentJob.error = m[1]!.trim();
    }
  }

  if (jobsById.size > 0) {
    result.jobs = Array.from(jobsById.values());
  }

  return result;
}
