import type { ServiceTier } from "@omp-ui/core/types";
import { cn } from "../lib/cn";
import { modelFastTier } from "../lib/rpc-types";
import type { Tone } from "../lib/tone";
import { findRecord, useStore } from "../store";
import { Capsule, CAPSULE_SEGMENT, ChoiceCapsule, Dot, Switch } from "./ui";

/**
 * omp's fast mode (issue #677): the setting and the computed truth are
 * distinct. `enabled` is what /fast toggles; `active` is whether priority
 * serving is live — a direct Anthropic rejection leaves it false while the
 * setting stays true, and Fireworks' provider tier can keep it true while
 * the setting is false. The display follows `active`, the click verb follows
 * `enabled`: from the declined state a click re-sends enable, which is
 * exactly the retry — omp clears the sticky fallback on an explicit enable.
 *
 * Where the catalog row advertises the ultrafast tier (issue #719), the
 * sheet control becomes an off/priority/ultrafast choice: the tier is
 * omp-ui-owned (the registry record's `serviceTier`), so the capsule's
 * selection reads the record while the on/declined truth keeps riding
 * `active` — declined is a tone/title modifier, never a fourth choice.
 */
export type FastModeState = "on" | "declined" | "off";

export function fastModeState(enabled: boolean, active: boolean): FastModeState {
  return active ? "on" : enabled ? "declined" : "off";
}

const DOT_TONE: Record<FastModeState, Tone> = {
  on: "signal",
  declined: "copper",
  off: "neutral",
};

const CAPSULE_TONE: Record<FastModeState, Tone> = DOT_TONE;

const FAST_MODE_LABEL: Record<FastModeState, string> = {
  on: "On",
  declined: "On — provider declined",
  off: "Off",
};

const FAST_MODE_TITLE: Record<FastModeState, string> = {
  on: "Fast mode active — priority serving live · click to turn off",
  declined: "Fast mode enabled but the provider declined it · click to retry",
  off: "Fast mode off · click to enable priority serving",
};

/** The capsule's choices (issue #719); "off" is the same set_fast_mode(false)
 *  rail the switch's off position rides — one verb clears either tier. */
type TierChoice = "off" | ServiceTier;

export function FastModeControl({
  tabId,
  layout = "inline",
  disabled = false,
  className,
}: {
  tabId: string;
  layout?: "inline" | "sheet";
  disabled?: boolean;
  className?: string;
}) {
  const enabled = useStore((s) => s.rpc[tabId]?.session.fastModeEnabled ?? false);
  const active = useStore((s) => s.rpc[tabId]?.session.fastModeActive ?? false);
  const supported = useStore((s) => s.rpc[tabId]?.session.fastModeSupported ?? null);
  const model = useStore((s) => s.rpc[tabId]?.model ?? null);
  const recordTier = useStore((s) => findRecord(s.state, tabId)?.serviceTier ?? null);
  const ultrafastCapable = modelFastTier(model) === "ultrafast";
  // Capability probe (issue #719): hide the ultrafast choice only when the
  // runtime advertises /fast yet lists no ultra/ultrafast subcommand
  // (omp < 18.4.4). Commands not yet loaded → show it; omp's own notice is
  // the backstop if the catalog lied.
  const ultraAdvertised = useStore((s) => {
    const fast = s.rpc[tabId]?.commands.find((command) => command.name === "fast");
    return (
      fast === undefined ||
      (fast.subcommands ?? []).some(
        (sub) => sub.name === "ultra" || sub.name === "ultrafast",
      )
    );
  });
  const setFastMode = useStore((s) => s.setFastMode);
  const lastAnthropicReply = useStore((s) => s.rpc[tabId]?.sessionSpend?.lastAnthropicReply ?? null);
  const lastReplyText = lastAnthropicReply
    ? lastAnthropicReply.tier === "priority"
      ? "Last reply: Fast"
      : lastAnthropicReply.tier === "default"
        ? "Last reply: Standard"
        : "Last reply: tier unreported"
    : null;
  const lastReplyTitle = lastAnthropicReply
    ? `Observed on last reply from ${lastAnthropicReply.model} (independent of current Fast setting)`
    : undefined;
  const setServiceTier = useStore((s) => s.setServiceTier);
  const state = fastModeState(enabled, active);
  const unsupported = supported === false;
  // Forced-Fast SKU or provider-forced tier where /fast cannot toggle it.
  const forcedActive = unsupported && active && !enabled;
  // Do not offer enable when omp >= 19.8.3 reports fastModeSupported: false.
  const enableBlocked = unsupported && !enabled;

  // Never guard on `target !== enabled`: the declined retry IS a same-value
  // enable. runCommand admission (starting/hibernated tabs) is runCommand's
  // own gate, matching setAutoCompaction. Same-value tier picks send for the
  // same reason: the declined ultrafast retry re-runs `/fast ultra`.
  const click = () => {
    if (enableBlocked) return;
    if (unsupported && enabled) {
      void setFastMode(tabId, false);
      return;
    }
    void setFastMode(tabId, state !== "on");
  };
  const pick = (choice: TierChoice) => {
    if (choice === "off") void setFastMode(tabId, false);
    else if (!unsupported) void setServiceTier(tabId, choice);
  };
  const isUltra = ultrafastCapable && recordTier === "ultrafast";
  const inlineTitle = forcedActive
    ? "Fast mode active — always on for this model"
    : enableBlocked
      ? "Fast mode is not supported for the active model"
      : unsupported && enabled
        ? active
          ? "Fast mode active — click to turn off"
          : "Fast mode not supported for this model · click to turn off"
        : isUltra && enabled
          ? state === "declined"
            ? "Fast mode enabled but the provider declined it · click to retry"
            : "Fast mode active — ultrafast serving live · click to turn off"
          : FAST_MODE_TITLE[state];

  if (layout === "sheet") {
    if (ultrafastCapable && (!unsupported || enabled)) {
      const tierValue: TierChoice = !enabled
        ? "off"
        : recordTier === "ultrafast" && ultraAdvertised
          ? "ultrafast"
          : "priority";
      const tierDisabled = disabled || unsupported;
      const titleFor = (choice: TierChoice): string =>
        choice === "off"
          ? unsupported
            ? "Fast mode not supported for the active model · click to turn off"
            : "Fast mode off · click to enable priority serving"
          : unsupported
            ? "Fast mode is not supported for the active model"
            : choice === tierValue && state === "declined"
              ? "Fast mode enabled but the provider declined it · click to retry"
              : choice === "priority"
                ? "Priority serving · click to set this tier"
                : enabled && active
                  ? "Fast mode active — ultrafast serving live · click to turn off"
                  : "Ultrafast serving · click to set this tier";
      return (
        <div className={cn("flex min-h-11 items-center justify-between gap-2", className)}>
          <span className="flex min-w-0 flex-col">
            <span className="text-xs">Fast mode</span>
            <span className="font-mono text-xs">
              {unsupported && !active ? "Not supported" : FAST_MODE_LABEL[state]}
            </span>
            {lastReplyText && (
              <span className="text-[11px] text-ink-faint" title={lastReplyTitle}>
                {lastReplyText}
              </span>
            )}
          </span>
          <ChoiceCapsule
            label="Fast mode"
            tone={CAPSULE_TONE[state]}
            value={tierValue}
            options={[
              { value: "off" as const, label: "Off", title: titleFor("off"), disabled },
              { value: "priority" as const, label: "Priority", title: titleFor("priority"), disabled: tierDisabled },
              ...(ultraAdvertised
                ? [{ value: "ultrafast" as const, label: "Ultrafast", title: titleFor("ultrafast"), disabled: tierDisabled }]
                : []),
            ]}
            onChange={pick}
          />
        </div>
      );
    }
    // The switch position (`enabled`) and the state text (`active`)
    // deliberately disagree in the declined case — that disagreement IS the
    // feature: the setting is on, the provider refused to honor it.
    const sheetLabel = forcedActive
      ? "Always on"
      : enableBlocked || (unsupported && enabled && !active)
        ? "Not supported"
        : FAST_MODE_LABEL[state];
    const sheetTitle = forcedActive
      ? "Fast mode is always active for this model"
      : enableBlocked
        ? "Fast mode is not supported for the active model"
        : unsupported && enabled
          ? "Fast mode is not supported for the active model · click to turn off"
          : FAST_MODE_TITLE[state];
    return (
      <div className={cn("flex min-h-11 items-center justify-between gap-2", className)}>
        <span className="flex min-w-0 flex-col">
          <span className="text-xs">Fast mode</span>
          <span className="font-mono text-xs">{sheetLabel}</span>
          {lastReplyText && (
            <span className="text-[11px] text-ink-faint" title={lastReplyTitle}>
              {lastReplyText}
            </span>
          )}
        </span>
        <Switch
          on={forcedActive ? true : enabled}
          disabled={disabled || enableBlocked}
          label="Fast mode"
          title={sheetTitle}
          onChange={(next) => {
            if (next && unsupported) return;
            void setFastMode(tabId, next);
          }}
        />
      </div>
    );
  }

  return (
    <Capsule
      tone={CAPSULE_TONE[state]}
      title={inlineTitle}
      className={cn("h-6", className)}
    >
      <button
        type="button"
        disabled={disabled || enableBlocked}
        onClick={click}
        aria-label={inlineTitle}
        className={cn(CAPSULE_SEGMENT, "text-xs font-mono")}
      >
        <Dot tone={DOT_TONE[state]} />
        fast
      </button>
    </Capsule>
  );
}
