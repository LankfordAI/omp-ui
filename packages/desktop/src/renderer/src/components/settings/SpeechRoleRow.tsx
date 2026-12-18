import { useState } from "react";
import type { TtsModelSnapshot } from "@omp-ui/core/types";
import { OMP_SPEECH_ROLE_ID } from "@omp-ui/core/omp-settings-keys";
import { useStore } from "../../store";
import { displayMessage } from "../../backend";
import { cn } from "../../lib/cn";
import { Button } from "../ui";
import { CommitField } from "./rows";

type TtsModelsLoad =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "loaded"; snapshot: TtsModelSnapshot };

/**
 * The omp page's speech (TTS) model-role row (issue #1816). The browse list
 * comes from the installed binary's `omp models --kind tts` catalog — never a
 * curated omp-ui list (ADR-0027 lineage). Selectors are OPAQUE: matched,
 * stored, and committed by string equality, never through parseModelRole, so a
 * trailing `:word` stays part of the id (the JudgeRoleRow precedent). A stored
 * value outside the current catalog stays visible, pressed and labelled.
 */
export function SpeechRoleRow({
  value,
  pending,
  onCommit,
}: {
  value: string;
  pending: boolean;
  onCommit: (raw: string) => void;
}) {
  const readTtsModels = useStore((s) => s.readTtsModels);
  const [open, setOpen] = useState(false);
  const [load, setLoad] = useState<TtsModelsLoad>({ status: "idle" });

  const toggle = (): void => {
    const next = !open;
    setOpen(next);
    if (next && load.status === "idle") {
      setLoad({ status: "loading" });
      readTtsModels().then(
        (snapshot) => setLoad({ status: "loaded", snapshot }),
        (err: unknown) =>
          setLoad({
            status: "loaded",
            snapshot: { models: [], discovered: false, error: displayMessage(err) },
          }),
      );
    }
  };

  const pick = (raw: string): void => {
    setOpen(false);
    onCommit(raw);
  };

  const trimmed = value.trim();
  return (
    <div className="py-1.5">
      <div className="flex items-center gap-3">
        <span className="w-20 shrink-0 font-mono text-xs text-ink-mid">
          {OMP_SPEECH_ROLE_ID}
        </span>
        <CommitField
          current={value}
          kind="text"
          label={`Model role ${OMP_SPEECH_ROLE_ID}`}
          placeholder="provider/model — blank = unset"
          disabled={pending}
          className="flex-1"
          onCommit={onCommit}
        />
        <Button size="xs" disabled={pending} onClick={toggle}>
          Browse…
        </Button>
      </div>
      {open && load.status === "loading" && (
        <p className="mt-1.5 text-xs text-ink-faint">Reading omp configuration…</p>
      )}
      {open && load.status === "loaded" && (
        <div className="mt-1.5 flex min-w-0 flex-col gap-2">
          <div
            role="group"
            aria-label={`Model role ${OMP_SPEECH_ROLE_ID}`}
            className="divide-y divide-line-soft rounded-md border border-line bg-raised"
          >
            {(() => {
              const options: Array<{ id: string; label: string }> = [
                { id: "", label: "Unset — omp's built-in speech chain" },
              ];
              if (
                trimmed !== "" &&
                !load.snapshot.models.some((m) => m.selector === trimmed)
              ) {
                options.push({
                  id: trimmed,
                  label: `${trimmed}${" · not in omp's catalog"}`,
                });
              }
              for (const model of load.snapshot.models) {
                options.push({ id: model.selector, label: `${model.name} · ${model.selector}` });
              }
              return options.map((option) => {
                const selected = option.id === trimmed;
                return (
                  <button
                    key={option.id || "unset"}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => pick(option.id)}
                    className={cn(
                      "flex w-full items-center gap-2 px-2.5 py-1.5 text-left transition-colors duration-150",
                      selected
                        ? "bg-hover text-ink"
                        : "text-ink-mid hover:bg-hover/50 focus-visible:bg-hover/50",
                    )}
                  >
                    <span
                      className={cn(
                        "min-w-0 truncate font-mono text-xs",
                        selected && "font-medium",
                      )}
                    >
                      {option.label}
                    </span>
                  </button>
                );
              });
            })()}
          </div>
          {load.snapshot.discovered && load.snapshot.models.length === 0 && (
            <p className="text-xs text-ink-faint">omp published no tts-kind models</p>
          )}
          {!load.snapshot.discovered && (
            <p className="text-xs text-ink-faint">
              {`Model list failed: ${load.snapshot.error ?? ""} — the field stays editable`}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
