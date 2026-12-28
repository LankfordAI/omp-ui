import { useState } from "react";
import { Globe, Square } from "lucide-react";
import { useStore } from "../store";

/**
 * Always-visible TitleBar chip whenever Managed HTTPS public access is active
 * (`connecting`, `reachable`, or `interrupted`). Provides a one-click popover
 * to inspect the active public origin and stop public access from any tab.
 */
export function ManagedShareChip() {
  const managedShare = useStore((s) => s.managedShare);
  const stopManagedShare = useStore((s) => s.stopManagedShare);
  const [open, setOpen] = useState(false);

  if (managedShare.status === "stopped") return null;

  const dotClass =
    managedShare.status === "reachable"
      ? "bg-emerald-500"
      : managedShare.status === "connecting"
        ? "bg-amber-500 animate-pulse"
        : "bg-rose-500";

  const label =
    managedShare.status === "reachable"
      ? `Public HTTPS · ${managedShare.connectedGuests}`
      : managedShare.status === "connecting"
        ? "Connecting public link…"
        : "Public link interrupted";

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-1.5 rounded-full border border-hairline bg-surface-2/80 px-2.5 py-1 text-[11px] font-medium text-ink hover:bg-surface-3"
        title="Managed public HTTPS status"
      >
        <span className={`w-1.5 h-1.5 rounded-full ${dotClass}`} />
        <Globe className="w-3 h-3 text-ink-2" />
        <span>{label}</span>
      </button>

      {open && (
        <div className="absolute right-0 mt-1.5 w-72 rounded-xl border border-hairline bg-surface-1 p-3 shadow-xl z-50 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-ink">Managed public HTTPS</span>
            <span className="text-[11px] text-ink-3 capitalize">{managedShare.status}</span>
          </div>
          {managedShare.publicOrigin && (
            <div className="rounded bg-surface-2 px-2 py-1 text-[11px] font-mono text-ink truncate">
              {managedShare.publicOrigin}
            </div>
          )}
          <div className="text-[11px] text-ink-3">
            Provider:{" "}
            {managedShare.activeProvider === "relay"
              ? "Self-hosted relay"
              : "Cloudflare Quick Tunnel"}{" "}
            · {managedShare.connectedGuests} connected{" "}
            {managedShare.connectedGuests === 1 ? "guest" : "guests"}
          </div>
          {managedShare.error && (
            <div className="text-[11px] text-rose-400">{managedShare.error}</div>
          )}
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              void stopManagedShare();
            }}
            className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-rose-500"
          >
            <Square className="w-3 h-3 fill-current" />
            Stop public access
          </button>
        </div>
      )}
    </div>
  );
}
