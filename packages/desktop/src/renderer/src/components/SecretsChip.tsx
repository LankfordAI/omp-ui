import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { HeldSecretSummary } from "@omp-ui/core/types";
import { cn } from "../lib/cn";
import { useDismissal } from "../lib/use-dismissal";
import { useStore } from "../store";
import { Button, Chip, IconLock, Label, Menu, MenuSeparator, Panel, tipProps } from "./ui";

/**
 * Session HUD chip showing the count of RAM-held ephemeral secrets for this tab
 * (ADR-0105). Never displays secret values; clicking opens a popover to inspect
 * labels, pinned origins, use counts, and revoke one or all secrets.
 */
export function SecretsChip({
  secrets,
  tabId,
  className,
}: {
  secrets: HeldSecretSummary[];
  tabId: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const revokeSessionSecret = useStore((s) => s.revokeSessionSecret);
  const revokeAllSessionSecrets = useStore((s) => s.revokeAllSessionSecrets);

  const rootRef = useRef<HTMLSpanElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const close = (): void => setOpen(false);

  useDismissal({
    open,
    refs: [rootRef, panelRef],
    onClose: close,
    onEscape: close,
    restoreFocus: () => triggerRef.current?.focus(),
  });

  if (secrets.length === 0) return null;

  const toggle = (): void => {
    if (open) {
      close();
      return;
    }
    const rect = triggerRef.current?.getBoundingClientRect();
    setPos(rect ? { x: rect.left, y: rect.bottom + 4 } : null);
    setOpen(true);
  };

  const countLabel = `${secrets.length} ${secrets.length === 1 ? "secret" : "secrets"}`;
  const tooltip = `Held in memory until this session settles: ${secrets.map((s) => s.name).join(", ")}`;

  const handleRevokeOne = async (name: string): Promise<void> => {
    setBusy(name);
    try {
      await revokeSessionSecret(tabId, name);
      if (secrets.length <= 1) close();
    } finally {
      setBusy(null);
    }
  };

  const handleRevokeAll = async (): Promise<void> => {
    setBusy("__all__");
    try {
      await revokeAllSessionSecrets(tabId);
      close();
    } finally {
      setBusy(null);
    }
  };

  return (
    <span ref={rootRef} className={cn("inline-flex", className)}>
      <button
        ref={triggerRef}
        type="button"
        data-secrets-chip
        aria-haspopup="menu"
        aria-expanded={open}
        {...tipProps(tooltip)}
        onClick={toggle}
        className="rounded-full"
      >
        <Chip tone="copper" mono>
          <IconLock className="mr-1 inline size-3" />
          {countLabel}
        </Chip>
      </button>
      {open &&
        pos !== null &&
        createPortal(
          <Menu ref={panelRef} data-hud-fold-layer="" data-secrets-popover className="fixed z-50" style={{ left: pos.x, top: pos.y }}>
            <Panel
              className={cn(
                "edge-lit animate-pop-down origin-top w-80 p-2",
                pos.x > window.innerWidth / 2 && "-translate-x-full",
              )}
            >
              <div className="flex items-center justify-between gap-2 px-1.5 pb-1">
                <Label>Session secrets</Label>
                <span className="text-[11px] text-ink-faint">RAM only · cleared on settle</span>
              </div>
              <div className="max-h-64 space-y-1 overflow-y-auto py-1">
                {secrets.map((item) => (
                  <div
                    key={item.name}
                    data-secret-row={item.name}
                    className="flex items-start justify-between gap-2 rounded-sm px-1.5 py-1.5 hover:bg-hover/60"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate font-mono text-xs text-ink" title={item.name}>
                          {item.name}
                        </span>
                        <span className="shrink-0 text-[11px] text-ink-faint">
                          {item.useCount} {item.useCount === 1 ? "use" : "uses"}
                        </span>
                      </div>
                      {item.pinnedOrigin !== null && (
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-ink-faint">
                          <span className="truncate font-mono" title={item.pinnedOrigin}>
                            {item.pinnedOrigin}
                          </span>
                        </div>
                      )}
                      {item.alwaysUse && (
                        <div>
                          <span className="rounded bg-copper/15 px-1 py-0.25 text-[10px] text-copper">
                            Always use
                          </span>
                        </div>
                      )}
                    </div>
                    <Button
                      variant="ghost"
                      size="xs"
                      disabled={busy !== null}
                      onClick={() => void handleRevokeOne(item.name)}
                    >
                      Revoke
                    </Button>
                  </div>
                ))}
              </div>
              <MenuSeparator />
              <div className="flex items-center justify-end px-1 pt-1">
                <Button
                  variant="ghost"
                  tone="rose"
                  size="xs"
                  disabled={busy !== null}
                  onClick={() => void handleRevokeAll()}
                >
                  Revoke all
                </Button>
              </div>
            </Panel>
          </Menu>,
          document.body,
        )}
    </span>
  );
}
