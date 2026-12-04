import { useMemo, useState, type FormEvent, type RefObject } from "react";
import type { SwarmMember } from "@omp-ui/core/types";
import { useStore } from "../../store";
import { Button } from "../ui";

interface SteerOption {
  value: string;
  label: string;
}

export function SwarmSteerBar({
  tabId,
  members,
  target,
  onTargetChange,
  inputRef,
  mode = "steer",
}: {
  mode?: "steer" | "reopen";
  tabId: string;
  members: readonly SwarmMember[];
  target: string;
  onTargetChange: (next: string) => void;
  inputRef: RefObject<HTMLInputElement | null>;
}) {
  const reopen = mode === "reopen";
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const steerSwarm = useStore((s) => s.steerSwarm);

  const options = useMemo<SteerOption[]>(() => {
    if (reopen) return [{ value: "coordinator", label: "@coordinator" }];
    const active = members.filter((m) => m.state !== "retired");
    const ordered = [
      ...active.filter((m) => m.role === "coordinator"),
      ...active.filter((m) => m.role !== "coordinator"),
    ];
    const list: SteerOption[] = ordered.map((m) => ({
      value: m.handle,
      label: `@${m.handle}`,
    }));
    const seenGroups = new Set<string>();
    for (const m of active) {
      if (m.group !== null && !seenGroups.has(m.group)) {
        seenGroups.add(m.group);
        list.push({ value: `group:${m.group}`, label: `@group:${m.group}` });
      }
    }
    list.push({ value: "all", label: "@all" });
    return list;
  }, [members, reopen]);

  const effectiveTarget = options.some((o) => o.value === target)
    ? target
    : options.some((o) => o.value === "coordinator")
      ? "coordinator"
      : (options[0]?.value ?? "all");

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text || sending) return;
    setSending(true);
    try {
      const ok = await steerSwarm(tabId, effectiveTarget, text);
      if (ok) setDraft("");
    } finally {
      setSending(false);
    }
  };

  return (
    <form
      onSubmit={(e) => void handleSubmit(e)}
      className="flex shrink-0 items-center gap-2 border-t border-line bg-canvas/95 px-3 py-2"
    >
      <select
        aria-label="Recipient"
        value={effectiveTarget}
        disabled={reopen}
        onChange={(e) => onTargetChange(e.target.value)}
        className="max-w-[36%] shrink-0 rounded border border-line bg-sunken px-2 py-1 font-mono text-xs text-ink"
      >
        {options.map((opt) => (
          <option key={opt.value} value={opt.value}>
            {opt.label}
          </option>
        ))}
      </select>
      <input
        ref={inputRef}
        type="text"
        aria-label="Steer message"
        placeholder={
          reopen
            ? "Send follow-up to @coordinator to continue this swarm."
            : "Steer the swarm. Your post lands on the board."
        }
        value={draft}
        disabled={sending}
        onChange={(e) => setDraft(e.target.value)}
        className="min-w-0 flex-1 rounded border border-line bg-sunken px-2.5 py-1 text-xs text-ink placeholder:text-ink-faint focus:border-line-strong focus:outline-none"
      />
      <Button size="xs" type="submit" tone={reopen ? "signal" : undefined} disabled={sending || !draft.trim()}>
        {reopen ? "Continue" : "Post"}
      </Button>
    </form>
  );
}
