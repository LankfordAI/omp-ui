import { useMemo, useRef, useState } from "react";
import { cn } from "../lib/cn";
import { selectableHostsForSession, type SelectableHost } from "../lib/repository-members";
import { useDismissal } from "../lib/use-dismissal";
import { findOwner, useStore } from "../store";
import { ICON_STROKE, Menu, MenuItem, tipProps } from "./ui";

/**
 * The composer's machine chip (issue #936): on an unprompted native session
 * whose repository has checkouts on 2+ machines, names the session's machine
 * and lists the other members. Picking one hands it to the composer, which
 * owns the move (moveUnpromptedSession). Neutral chrome only — signal mint is
 * reserved for liveness (ADR-0004).
 */
export function MachineChip({
  tabId,
  disabled,
  onPick,
  placement = "float",
  density = "desktop",
}: {
  tabId: string;
  disabled: boolean;
  /** Called with the picked host; the composer owns the move. */
  onPick: (host: SelectableHost) => void;
  /** `flow` expands the menu in-flow instead of floating above the chip. */
  placement?: "float" | "flow";
  /** `touch` applies 44px mobile touch targets. */
  density?: "desktop" | "touch";
}) {
  const state = useStore((s) => s.state);
  const branches = useStore((s) => s.branches);
  const owner = useMemo(() => findOwner(state, tabId), [state, tabId]);
  const instanceId = owner?.instanceId ?? null;
  const projectCwd = owner?.record.projectCwd ?? null;
  const isEphemeralRecord = owner?.record.ephemeralWorkspace != null;
  const hosts = useMemo(
    () => selectableHostsForSession(state, owner, { branches }),
    [state, branches, owner],
  );
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLSpanElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  useDismissal({
    open,
    refs: rootRef,
    onClose: () => setOpen(false),
    onEscape: () => setOpen(false),
    restoreFocus: () => triggerRef.current?.focus(),
  });

  if (hosts.length < 2) return null;

  const nicknames = new Map((state?.remoteInstances ?? []).map((i) => [i.id, i.nickname]));
  const local = "This computer";
  return (
    <span
      ref={rootRef}
      className={cn(
        "relative flex min-w-0",
        placement === "flow" && "w-full flex-wrap",
        density === "touch" && "[&_button]:min-h-11",
      )}
    >
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-expanded={open}
        aria-label="Machine"
        {...tipProps("Run this session on another machine with the same repository")}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex h-6 min-w-0 items-center gap-1 rounded-md border border-line px-1.5 font-mono text-xs leading-4 text-ink-mid transition-colors duration-150 hover:bg-hover hover:text-ink disabled:pointer-events-none disabled:text-ink-dim"
      >
        <svg viewBox="0 0 16 16" aria-hidden className="size-3.5">
          <rect x="2" y="3" width="12" height="8" rx="1" {...ICON_STROKE} />
          <path d="M6 13.5h4M8 11v2.5" {...ICON_STROKE} />
        </svg>
        <span className="min-w-0 max-w-32 truncate">
          {instanceId === null ? local : (nicknames.get(instanceId) ?? instanceId)}
        </span>
      </button>

      {open && (
        <Menu
          label="Machine"
          className={cn(
            "animate-rise edge-lit z-20 flex flex-col rounded-md border border-line-strong bg-overlay p-1",
            placement === "flow" ? "mt-1 w-full basis-full" : "absolute bottom-full left-0 mb-1 w-60",
          )}
        >
          {hosts.map((host) => {
            const current =
              host.instanceId === instanceId &&
              (isEphemeralRecord ? host.ephemeral : !host.ephemeral && host.projectCwd === projectCwd);
            const unreachable = !host.reachable;
            // The path (or "Ephemeral workspace") disambiguates remote checkouts and same-machine twins.
            const showSublabel =
              host.ephemeral ||
              host.instanceId !== null ||
              hosts.filter((o) => o.instanceId === host.instanceId).length > 1;
            const sublabel = host.ephemeral ? "Ephemeral workspace" : host.projectCwd;
            return (
              <MenuItem
                key={`${host.instanceId ?? "local"}\u0000${host.ephemeral ? "ephemeral" : host.projectCwd}`}
                role="menuitemradio"
                aria-checked={current}
                disabled={unreachable}
                title={unreachable ? "Not connected" : (host.title ?? host.projectCwd)}
                onSelect={() => {
                  setOpen(false);
                  if (!current) onPick(host);
                }}
                className={cn("flex-col items-start", current && "text-iris")}
              >
                <span className="block truncate font-mono text-xs">{host.label}</span>
                {showSublabel && (
                  <span className="block truncate font-mono text-xs text-ink-faint">{sublabel}</span>
                )}
              </MenuItem>
            );
          })}
        </Menu>
      )}
    </span>
  );
}
