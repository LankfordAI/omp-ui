import { useEffect, useRef, useState } from "react";
import { Globe, Square } from "lucide-react";
import { formatWait, pendingDnsWait, slowDnsNote } from "../lib/managed-share-progress";
import { useNow } from "../lib/use-now";
import { useStore } from "../store";
import { Button, Chip, Dot, type Tone } from "./ui";

/**
 * Always-visible TitleBar chip whenever Managed HTTPS public access is active
 * (`connecting`, `reachable`, or `interrupted`). Provides a one-click popover
 * to inspect the active public origin and stop public access from any tab.
 */
export function ManagedShareChip() {
  const managedShare = useStore((s) => s.managedShare);
  const stopManagedShare = useStore((s) => s.stopManagedShare);
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const dns = pendingDnsWait(managedShare);
  const now = useNow(dns !== null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  if (managedShare.status === "stopped") return null;

  const tone: Tone =
    managedShare.status === "reachable"
      ? "signal"
      : managedShare.status === "connecting"
        ? "copper"
        : "rose";

  const dnsNote = dns ? slowDnsNote(dns, now) : null;
  const label = dns
    ? `Waiting on Cloudflare DNS · ${formatWait(now - dns.startedAtMs)}`
    : managedShare.status === "reachable"
      ? `Public HTTPS · ${managedShare.connectedGuests}`
      : managedShare.status === "connecting"
        ? "Connecting public link…"
        : "Public link interrupted";

  return (
    <div ref={rootRef} className="relative">
      <Button
        size="xs"
        variant="outline"
        tone={tone}
        className="bg-surface/90 backdrop-glass"
        title="Managed public HTTPS status"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <Dot tone={tone} pulse={managedShare.status === "connecting"} />
        <Globe className="size-3" aria-hidden />
        <span className="tabular-nums">{label}</span>
      </Button>

      {open && (
        <div className="absolute right-0 z-50 mt-1.5 w-72 space-y-2.5 rounded-lg border border-line-strong chrome-overlay p-3 shadow-xl">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-ink">Managed public HTTPS</span>
            <Chip tone={tone} className="capitalize">
              {managedShare.status}
            </Chip>
          </div>
          {managedShare.publicOrigin && (
            <div className="truncate rounded border border-line bg-sunken px-2 py-1 font-mono text-xs text-ink">
              {managedShare.publicOrigin}
            </div>
          )}
          <div className="text-xs text-ink-dim">
            Provider:{" "}
            {managedShare.activeProvider === "relay"
              ? "Self-hosted relay"
              : "Cloudflare Quick Tunnel"}{" "}
            · {managedShare.connectedGuests} connected{" "}
            {managedShare.connectedGuests === 1 ? "guest" : "guests"}
          </div>
          {managedShare.status === "connecting" && managedShare.phaseDetail && (
            <div className="text-xs text-ink-mid">{managedShare.phaseDetail}</div>
          )}
          {dnsNote && <div className="text-xs tabular-nums text-ink-dim">{dnsNote}</div>}
          {managedShare.error && (
            <div className="text-xs text-rose">{managedShare.error}</div>
          )}
          <Button
            size="xs"
            variant="outline"
            tone="rose"
            className="w-full justify-center"
            onClick={() => {
              setOpen(false);
              void stopManagedShare();
            }}
          >
            <Square className="size-3 fill-current" aria-hidden />
            Stop public access
          </Button>
        </div>
      )}
    </div>
  );
}
