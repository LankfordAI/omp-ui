// Session-only saved model preset switcher (omp 19.9.0, issue #1990).
// Does not depend on a non-empty chat-model catalog or alter ModelPalette.

import { useState } from "react";
import { useStore } from "../store";
import { cn } from "../lib/cn";
import { canChangePreset, MODEL_PRESET_NAME_RE as PRESET_NAME_RE, visiblePresets } from "../lib/model-presets";

export function ModelPresetControl({
  tabId,
  disabled = false,
}: {
  tabId: string;
  disabled?: boolean;
}) {
  const tab = useStore((s) => s.rpc[tabId]);
  const presets = visiblePresets(tab);
  const isGuest = useStore((s) => s.state?.guestSession != null);
  const switchModelPreset = useStore((s) => s.switchModelPreset);
  const refreshState = useStore((s) => s.refreshState);

  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState<{ name: string | null } | null>(null);
  const [switching, setSwitching] = useState(false);

  if (presets === null) return null;

  const canSwitch =
    !disabled &&
    !isGuest &&
    (canChangePreset(tab, isGuest, null) ||
      presets.names.some((name) => canChangePreset(tab, isGuest, name)));

  const label = presets.active ?? "No active preset";

  const handleOpenToggle = () => {
    const next = !open;
    setOpen(next);
    setConfirming(null);
    if (next && !isGuest) {
      void refreshState(tabId);
    }
  };

  const handleApply = async (name: string | null) => {
    setConfirming(null);
    setOpen(false);
    setSwitching(true);
    try {
      await switchModelPreset(tabId, name);
    } finally {
      setSwitching(false);
    }
  };

  return (
    <div className="relative flex min-w-0 flex-1 items-center justify-end gap-1.5">
      <button
        type="button"
        disabled={switching}
        aria-expanded={open}
        aria-label={`Model preset: ${label}`}
        onClick={handleOpenToggle}
        className={cn(
          "max-w-full truncate rounded-md px-2 py-1 text-xs transition-colors",
          presets.active !== null
            ? "font-medium text-ink hover:bg-surface-hover"
            : "text-ink-dim hover:bg-surface-hover hover:text-ink",
        )}
      >
        {label}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Saved model presets"
          className="absolute right-0 top-full z-30 mt-1 w-64 rounded-lg border border-line bg-surface-raised p-1.5 shadow-lg"
        >
          {confirming !== null ? (
            <div className="space-y-2 p-2">
              <p className="text-xs leading-relaxed text-ink">
                {confirming.name === null
                  ? "Leave the active preset?"
                  : `Switch to preset "${confirming.name}"?`}
              </p>
              <p className="text-[11px] leading-relaxed text-ink-faint">
                Replaces unsaved role edits and may change omp&apos;s configured default. Launch overrides still win.
              </p>
              <div className="flex items-center justify-end gap-1.5 pt-1">
                <button
                  type="button"
                  onClick={() => setConfirming(null)}
                  className="rounded px-2 py-1 text-xs text-ink-mid hover:bg-surface-hover"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => void handleApply(confirming.name)}
                  className="rounded bg-accent px-2 py-1 text-xs font-medium text-accent-ink hover:opacity-90"
                >
                  Apply
                </button>
              </div>
            </div>
          ) : (
            <ul className="max-h-60 overflow-y-auto py-0.5">
              {presets.names.length === 0 ? (
                <li className="px-2 py-1.5 text-xs text-ink-faint">No saved presets</li>
              ) : (
                presets.names.map((name) => {
                  const isActive = presets.active === name;
                  const valid = PRESET_NAME_RE.test(name);
                  return (
                    <li key={name}>
                      <button
                        type="button"
                        disabled={!canSwitch || !valid || isActive}
                        title={
                          !valid
                            ? "Preset name contains characters that cannot be switched safely"
                            : name
                        }
                        onClick={() => setConfirming({ name })}
                        className={cn(
                          "flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left text-xs",
                          isActive
                            ? "bg-accent-wash font-medium text-accent"
                            : canSwitch && valid
                              ? "text-ink hover:bg-surface-hover"
                              : "cursor-not-allowed text-ink-faint",
                        )}
                      >
                        <span className="truncate">{name}</span>
                        {isActive && <span className="shrink-0 text-[10px]">Active</span>}
                      </button>
                    </li>
                  );
                })
              )}
              {presets.active !== null && canSwitch && (
                <li className="mt-1 border-t border-line-soft pt-1">
                  <button
                    type="button"
                    onClick={() => setConfirming({ name: null })}
                    className="w-full rounded px-2 py-1.5 text-left text-xs text-ink-mid hover:bg-surface-hover hover:text-ink"
                  >
                    Leave preset
                  </button>
                </li>
              )}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
