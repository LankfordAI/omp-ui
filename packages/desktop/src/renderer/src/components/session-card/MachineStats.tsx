import { useState } from "react";
import type { HostStats } from "@omp-ui/core/types";
import { cn } from "../../lib/cn";
import { formatBytes } from "../../lib/format";

const COPPER_FROM = 0.85;
const ROSE_FROM = 0.95;

/** One labelled load bar. Neutral until it needs attention: mint is reserved for agent liveness. */
function StatBar({ label, used }: { label: string; used: number | null }) {
  const tone = used === null || used < COPPER_FROM ? "neutral" : used < ROSE_FROM ? "copper" : "rose";
  const percent = used === null ? null : Math.round(used * 100);
  return (
    <span className="min-w-0 flex-1">
      <span className="flex items-baseline justify-between gap-1 text-xs">
        <span className="text-ink-dim">{label}</span>
        <span
          className={cn(
            "tabular-nums",
            tone === "rose" ? "text-rose" : tone === "copper" ? "text-copper" : "text-ink-mid",
          )}
        >
          {percent === null ? "–" : `${percent}%`}
        </span>
      </span>
      <span aria-hidden className="mt-1 block h-1 overflow-hidden rounded-full bg-line">
        <span
          data-stat-tone={tone}
          className={cn(
            "block h-full rounded-full transition-[width] duration-500",
            tone === "rose" ? "bg-rose" : tone === "copper" ? "bg-copper" : "bg-ink-dim",
          )}
          style={{ width: `${percent ?? 0}%` }}
        />
      </span>
    </span>
  );
}

/** The session host's CPU, memory and disk use; a click spells the figures out. */
export function MachineStats({
  stats,
  machine,
}: {
  stats: HostStats | "unavailable" | null;
  /** The host as it reads mid-sentence: "this computer" or a nickname. */
  machine: string;
}) {
  const [open, setOpen] = useState(false);
  if (stats === "unavailable") {
    return (
      <p data-card-row="stats" className="px-2 py-1.5 text-xs text-ink-dim">
        {`No stats from ${machine}`}
      </p>
    );
  }
  const usedMemory = stats === null ? null : stats.totalMemoryBytes - stats.availableMemoryBytes;
  const disk = stats?.disk ?? null;
  return (
    <div data-card-row="stats">
      <button
        type="button"
        aria-expanded={open}
        aria-label="Machine load"
        onClick={() => setOpen(!open)}
        className="flex w-full gap-3 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-hover"
      >
        <StatBar label="CPU" used={stats?.cpuUtilization ?? null} />
        <StatBar label="Mem" used={stats === null ? null : usedMemory! / stats.totalMemoryBytes} />
        <StatBar label="Disk" used={disk === null ? null : 1 - disk.availableBytes / disk.totalBytes} />
      </button>
      {open && stats !== null && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 px-2 pb-1.5 pt-1 text-xs">
          <dt className="text-ink-dim">CPU</dt>
          <dd className="text-ink-mid">{`${stats.cpuCount} cores`}</dd>
          <dt className="text-ink-dim">Memory</dt>
          <dd className="text-ink-mid">{`${formatBytes(usedMemory!)} of ${formatBytes(stats.totalMemoryBytes)} used`}</dd>
          <dt className="text-ink-dim">Disk</dt>
          <dd className="text-ink-mid">
            {disk === null ? "Could not be read" : `${formatBytes(disk.availableBytes)} free of ${formatBytes(disk.totalBytes)}`}
          </dd>
        </dl>
      )}
    </div>
  );
}
