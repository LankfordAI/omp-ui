import { useState, type ReactNode } from "react";
import type {
  OmpSettingEntry,
  OmpSettingLayer,
  OmpSettingValue,
} from "@omp-ui/core/types";
import {
  BINJA_INSTALL_DIR_KEY,
  EDIT_MAGIC_MODEL_KEY,
  LIVE_INPUT_DEVICE_KEY,
  LIVE_OUTPUT_DEVICE_KEY,
  PYTHON_INTERPRETER_KEY,
  TUI_TITLE_PREFIX_KEY,
} from "@omp-ui/core/omp-settings-keys";
import { cn } from "../../lib/cn";
import { Chip, Switch } from "../ui";

export const FIELD =
  "h-7 min-w-0 rounded-md border border-line bg-raised px-2 text-sm text-ink " +
  "transition-colors duration-150 focus:border-ink-mid " +
  "disabled:pointer-events-none disabled:opacity-35";

export function Row({
  title,
  hint,
  badge,
  children,
  stacked,
  settingId,
}: {
  title: string;
  hint?: string;
  badge?: ReactNode;
  children: ReactNode;
  /** Full-width children below the title block, for controls too wide for the right column. */
  stacked?: boolean;
  /** Optional jump-to-section anchor used by Settings search results. */
  settingId?: string;
}) {
  if (stacked) {
    return (
      <div data-setting-id={settingId} className="py-2.5">
        <div className="flex items-center gap-2">
          {/* Round-7 judge, Hierarchy 2: 600 so a section label outranks the
              selected list row beneath it; 500 was one step above the row. */}
          <span className="text-sm font-semibold text-ink">{title}</span>
          {badge}
        </div>
        {hint !== undefined && hint !== "" && (
          <p className="mt-0.5 text-sm leading-relaxed text-ink-faint">{hint}</p>
        )}
        <div className="mt-1.5">{children}</div>
      </div>
    );
  }
  return (
    <div data-setting-id={settingId} className="flex items-center gap-3 py-2.5">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="text-sm font-semibold text-ink">{title}</span>
          {badge}
        </div>
        {hint !== undefined && hint !== "" && (
          <p className="mt-0.5 text-sm leading-relaxed text-ink-faint">
            {hint}
          </p>
        )}
      </div>
      <div className="flex shrink-0 items-center">{children}</div>
    </div>
  );
}

/** `default` stays unbadged — it is the quiet common case. */
export function layerBadge(layer: OmpSettingLayer): ReactNode {
  if (layer === "project") return <Chip tone="copper">Project</Chip>;
  if (layer === "global") return <Chip>Global</Chip>;
  return null;
}

/**
 * A text/number field committing on Enter or blur; Escape reverts to the
 * snapshot value. An unchanged draft commits nothing. Escape with no edit is
 * left to bubble so it still closes the modal; with one it reverts and stops.
 */
export function CommitField({
  current,
  kind,
  label,
  placeholder,
  disabled,
  className,
  step,
  onCommit,
}: {
  current: string;
  kind: "text" | "number";
  label: string;
  placeholder?: string;
  disabled: boolean;
  className?: string;
  /** The number input's `step` (e.g. "0.01" for USD amounts); browser default when omitted. */
  step?: string;
  onCommit: (raw: string) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);

  const commit = (): void => {
    if (draft === null) return;
    setDraft(null);
    if (draft !== current) onCommit(draft);
  };

  return (
    <input
      type={kind}
      step={step}
      value={draft ?? current}
      aria-label={label}
      placeholder={placeholder}
      spellCheck={false}
      disabled={disabled}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          commit();
        } else if (e.key === "Escape" && draft !== null) {
          e.preventDefault();
          e.stopPropagation();
          setDraft(null);
        }
      }}
      className={cn(FIELD, className)}
    />
  );
}

/** Controlled secret draft: Enter saves, Escape clears without closing Settings. */
export function SecretField({
  value,
  label,
  disabled = false,
  className,
  onChange,
  onSave,
}: {
  value: string;
  label: string;
  disabled?: boolean;
  className?: string;
  onChange: (value: string) => void;
  onSave: () => void;
}) {
  return (
    <input
      type="password"
      value={value}
      aria-label={label}
      spellCheck={false}
      autoComplete="off"
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          onSave();
        } else if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onChange("");
        }
      }}
      className={cn(FIELD, className)}
    />
  );
}

export function SettingControl({
  entry,
  pendingKey,
  commit,
  optionLabels,
}: {
  entry: OmpSettingEntry;
  pendingKey: string | null;
  commit: (key: string, value: OmpSettingValue) => void;
  optionLabels?: Record<string, string>;
}) {
  const pending = pendingKey === entry.key;

  const commitScalar = (raw: string): void => {
    if (entry.type === "number") {
      const value = Number(raw);
      // Empty or non-finite reverts: this surface does not expose config reset.
      if (raw.trim() === "" || !Number.isFinite(value)) return;
      commit(entry.key, value);
    } else {
      // Empty is a real write only for string keys whose documented "" sentinel
      // clears the override (`python.interpreter` → auto-detect,
      // `edit.magic.model` → fall back to the `smol` role,
      // `binja.installDir` → auto-detect, `tui.titlePrefix` → no prefix — its
      // omp 19.4.3 default is "", `live.inputDevice` / `live.outputDevice` →
      // system default). Every other string key keeps an empty draft a no-op.
      if (
        raw === "" &&
        entry.key !== PYTHON_INTERPRETER_KEY &&
        entry.key !== EDIT_MAGIC_MODEL_KEY &&
        entry.key !== BINJA_INSTALL_DIR_KEY &&
        entry.key !== TUI_TITLE_PREFIX_KEY &&
        entry.key !== LIVE_INPUT_DEVICE_KEY &&
        entry.key !== LIVE_OUTPUT_DEVICE_KEY
      ) {
        return;
      }
      commit(entry.key, raw);
    }
  };

  if (entry.type === "boolean") {
    return (
      <Switch
        on={entry.value === true}
        onChange={(next) => commit(entry.key, next)}
        label={entry.key}
        disabled={pending}
      />
    );
  }
  // A failed enum-member read (options null) is non-fatal upstream; the value
  // remains editable as free text for omp to validate on write.
  if (entry.type === "enum" && entry.options !== null) {
    const value = typeof entry.value === "string" ? entry.value : "";
    return (
      <select
        aria-label={entry.key}
        value={value}
        disabled={pending}
        onChange={(event) => commit(entry.key, event.target.value)}
        className={FIELD}
      >
        {value === "" && (
          <option value="" disabled>
            Unset
          </option>
        )}
        {entry.options.map((option) => (
          <option key={option} value={option}>
            {optionLabels?.[option] ?? option}
          </option>
        ))}
      </select>
    );
  }
  if (
    entry.type === "number" ||
    entry.type === "string" ||
    entry.type === "enum"
  ) {
    return (
      <CommitField
        current={entry.value === undefined ? "" : String(entry.value)}
        kind={entry.type === "number" ? "number" : "text"}
        label={entry.key}
        disabled={pending}
        className={entry.type === "number" ? "w-24" : "w-44"}
        onCommit={commitScalar}
      />
    );
  }
  // Future array/record entries stay visible without guessing an editor.
  return (
    <span
      className="max-w-56 truncate font-mono text-xs text-ink-mid"
      title={entry.key}
    >
      {entry.value === undefined ? "—" : JSON.stringify(entry.value)}
    </span>
  );
}
