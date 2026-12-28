import { redactPathForLog } from "./allowlist.ts";

export interface RelayLogEntry {
  ts: string;
  event: string;
  slot?: string;
  method?: string;
  redactedPath?: string;
  status?: number;
  durationMs?: number;
}

export type RelayLogSink = (entry: RelayLogEntry) => void;

export const defaultRelayLogSink: RelayLogSink = (entry) => {
  process.stdout.write(`${JSON.stringify(entry)}\n`);
};

export function emitRelayLog(
  sink: RelayLogSink | null | undefined,
  event: string,
  fields: Omit<RelayLogEntry, "ts" | "event" | "redactedPath"> & { rawPath?: string } = {},
): void {
  if (!sink) return;
  const { rawPath, ...rest } = fields;
  const entry: RelayLogEntry = {
    ts: new Date().toISOString(),
    event,
    ...rest,
  };
  if (rawPath !== undefined) {
    entry.redactedPath = redactPathForLog(rawPath);
  }
  sink(entry);
}
