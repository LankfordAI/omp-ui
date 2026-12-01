import { useState } from "react";
import type { OmpSettingEntry, OmpSettingValue } from "@omp-ui/core/types";
import { AUTH_ENCRYPT_KEY, AUTH_ENCRYPT_SETTING_GROUP } from "@omp-ui/core/omp-settings-keys";
import { backend, displayMessage } from "../../backend";
import { Label } from "../ui";
import { FIELD, Row, layerBadge } from "./rows";

type EncryptChoice = "auto" | "on" | "off";

/** omp's reading of `auth.encrypt`: a real boolean forces the mode (On/Off),
 *  anything else — including no entry at all — is Auto. */
export function choiceOf(value: OmpSettingValue | undefined): EncryptChoice {
  if (value === true) return "on";
  if (value === false) return "off";
  return "auto";
}

/**
 * The omp page's "Credential encryption" section (omp 19.4.1, issue #1511):
 * the tri-state `auth.encrypt` switch over encrypting agent.db credentials with
 * a master key in the OS credential vault. Auto lets omp encrypt whenever the
 * vault is usable without a prompt; On/Off force the mode regardless — and the
 * OMP_AUTH_ENCRYPT environment variable still overrides both.
 *
 * A tri-state boolean, so Auto is not a value but the absence of one: picking
 * Auto clears the key through `omp config reset`, while On/Off write the real
 * booleans at the global layer (ADR-0031). The selector stays bound to
 * globalValue — a focused project's `.omp/config.yml` can override the
 * effective value, and that override is surfaced as a note, never edited
 * through this row. Older omp publishes no entry, so the section hides itself.
 */
export function AuthEncryptSection({
  entry,
  pendingKey,
  commit,
  retry,
}: {
  /** The auth.encrypt snapshot entry; undefined when omp predates the key. */
  entry: OmpSettingEntry | undefined;
  pendingKey: string | null;
  commit: (key: string, value: OmpSettingValue) => void;
  retry: () => void;
}) {
  const [localError, setLocalError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  if (entry === undefined) return null;

  const globalChoice = choiceOf(entry.globalValue);
  const effectiveChoice = choiceOf(entry.value);
  const projectWins = entry.layer === "project" && effectiveChoice !== globalChoice;

  const pick = (raw: string): void => {
    if (raw !== "auto" && raw !== "on" && raw !== "off") return;
    if (raw === globalChoice) return;
    if (raw === "on") {
      setLocalError(null);
      commit(AUTH_ENCRYPT_KEY, true);
      return;
    }
    if (raw === "off") {
      setLocalError(null);
      commit(AUTH_ENCRYPT_KEY, false);
      return;
    }
    // Auto is the absence of the key: reset it at the global layer, then
    // re-read — nothing is optimistic.
    setPending(true);
    backend.resetOmpSetting(AUTH_ENCRYPT_KEY).then(
      () => {
        setLocalError(null);
        setPending(false);
        retry();
      },
      (err: unknown) => {
        setPending(false);
        setLocalError(displayMessage(err));
      },
    );
  };

  return (
    <section className="px-4 pt-3">
      <Label>{AUTH_ENCRYPT_SETTING_GROUP.title}</Label>
      {localError !== null && (
        <p className="mt-1 rounded-md border border-rose-dim/50 bg-rose-wash px-3 py-2 text-xs text-rose">
          {localError}
        </p>
      )}
      <div className="mt-1 divide-y divide-line-soft">
        <Row
          title={AUTH_ENCRYPT_KEY}
          badge={layerBadge(entry.layer)}
          hint="Encrypt credentials stored in agent.db with a master key in the OS credential vault. Auto encrypts automatically when the vault is usable without a prompt; On or Off forces encryption regardless (overridden by OMP_AUTH_ENCRYPT). Use omp auth key to print or install the master key. Changes apply to sessions started afterwards."
        >
          <select
            aria-label={AUTH_ENCRYPT_KEY}
            value={globalChoice}
            disabled={pendingKey === AUTH_ENCRYPT_KEY || pending}
            onChange={(event) => pick(event.target.value)}
            className={FIELD}
          >
            <option value="auto">Auto (default)</option>
            <option value="on">On (force encrypt)</option>
            <option value="off">Off (force plaintext)</option>
          </select>
        </Row>
      </div>
      {projectWins && (
        <p className="mt-1 rounded-md border border-copper-dim/50 bg-copper-wash px-3 py-2 text-xs text-copper">
          The focused project&apos;s .omp/config.yml overrides auth.encrypt to {effectiveChoice}; edits here change the global layer.
        </p>
      )}
    </section>
  );
}
