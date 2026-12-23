import { useState } from "react";
import type { ModelCatalogSnapshot, OmpSettingEntry, OmpSettingValue } from "@omp-ui/core/types";
import {
  OMP_JUDGE_ROLE_ID,
  OMP_MODEL_ROLE_IDS,
  OMP_MODEL_ROLES_KEY,
  OMP_SPEECH_ROLE_ID,
} from "@omp-ui/core/omp-settings-keys";
import { useStore } from "../../store";
import { displayMessage } from "../../backend";
import { Button, Label } from "../ui";
import { ModelPalette } from "../ModelSelector";
import { JudgeRoleRow } from "./JudgeRoleRow";
import { SpeechRoleRow } from "./SpeechRoleRow";
import { CommitField, Row, SettingControl, layerBadge } from "./rows";

type ChatCatalogLoad =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "loaded"; snapshot: ModelCatalogSnapshot };

/**
 * The omp page's model-roles section: ten free-text chat-role rows plus the
 * catalog-backed judge row. Every chat row also browses (issue #797): the
 * palette lists the installed binary's `omp models --kind chat` catalog —
 * never a curated omp-ui list (ADR-0027 lineage) — so the model that names
 * new sessions (omp's tiny title chain) is picked instead of typed.
 *
 * `omp config set modelRoles` is REPLACE-not-merge: every pick merges against
 * the GLOBAL-layer record (never the effective value, so a project layer is
 * not baked into the global file) and posts the WHOLE record; a cleared role
 * simply omits its key. Picking from the palette emits a bare `provider/id`
 * and drops any existing `:level` suffix on that role — the text field stays
 * for suffixes and for values outside the catalog.
 */
export function ModelRolesSection({
  entry,
  storageEntry,
  pendingKey,
  commit,
}: {
  entry: OmpSettingEntry;
  storageEntry?: OmpSettingEntry;
  pendingKey: string | null;
  commit: (key: string, value: OmpSettingValue) => void;
}) {
  const readChatModels = useStore((s) => s.readChatModels);
  const [paletteRole, setPaletteRole] = useState<string | null>(null);
  const [catalog, setCatalog] = useState<ChatCatalogLoad>({ status: "idle" });
  // Display the effective merged values, but merge edits against the GLOBAL
  // layer record so a project override is never baked into the global file.
  const effectiveRecord: Record<string, unknown> =
    typeof entry.value === "object" && entry.value !== null && !Array.isArray(entry.value)
      ? (entry.value as Record<string, unknown>)
      : {};
  const globalRecord: Record<string, unknown> =
    typeof entry.globalValue === "object" &&
    entry.globalValue !== null &&
    !Array.isArray(entry.globalValue)
      ? (entry.globalValue as Record<string, unknown>)
      : effectiveRecord;

  const commitRole = (role: string, raw: string): void => {
    const next = raw.trim();
    const merged: Record<string, unknown> = { ...globalRecord };
    if (next === "") delete merged[role];
    else merged[role] = next;
    commit(OMP_MODEL_ROLES_KEY, merged);
  };

  const browse = (role: string): void => {
    setPaletteRole(role);
    // One probe per mount-session, like the judge row's probe-per-open: the
    // catalog belongs to the installed omp binary and the provider keys.
    if (catalog.status === "idle") {
      setCatalog({ status: "loading" });
      readChatModels().then(
        (snapshot) => setCatalog({ status: "loaded", snapshot }),
        (err: unknown) =>
          setCatalog({
            status: "loaded",
            snapshot: { models: [], discovered: false, error: displayMessage(err) },
          }),
      );
    }
  };

  const pending = pendingKey === OMP_MODEL_ROLES_KEY;
  const storageScope = typeof storageEntry?.value === "string" ? storageEntry.value : null;

  return (
    <section className="px-4 pt-3">
      <div className="flex items-center gap-2">
        <Label>Model roles</Label>
        {layerBadge(entry.layer)}
      </div>
      {entry.description !== "" && (
        <p className="mt-0.5 text-sm leading-relaxed text-ink-faint">
          {entry.description}
        </p>
      )}
      {storageEntry !== undefined && (
        <div className="mt-1.5 border-b border-line-soft pb-1">
          <Row
            title={storageEntry.key}
            hint={
              storageEntry.description !== ""
                ? storageEntry.description
                : "Where in-session /models changes save role edits and preset switches."
            }
            badge={layerBadge(storageEntry.layer)}
          >
            <SettingControl
              entry={storageEntry}
              pendingKey={pendingKey}
              commit={commit}
            />
          </Row>
          {storageScope === "session" && (
            <p className="pb-1 text-xs text-ink-faint">
              Session-only storage is active: in-session /models changes stay local to each session; edits here update global defaults for new sessions.
            </p>
          )}
          {storageScope === "project" && (
            <p className="pb-1 text-xs text-ink-faint">
              Project storage is active: in-session /models changes save to each project's .omp/config.yml; edits here update global defaults.
            </p>
          )}
        </div>
      )}
      <p className="mt-0.5 text-sm leading-relaxed text-ink-faint">
        browse picks a bare provider/id from omp's chat catalog and drops any :level suffix on that role; the field stays editable for suffixes and values outside the catalog.
      </p>
      <div className="mt-1.5 divide-y divide-line-soft">
        {OMP_MODEL_ROLE_IDS.map((role) => (
          <div key={role} className="flex items-center gap-3 py-1.5">
            <span className="w-20 shrink-0 font-mono text-xs text-ink-mid">
              {role}
            </span>
            <CommitField
              current={
                typeof effectiveRecord[role] === "string"
                  ? (effectiveRecord[role] as string)
                  : ""
              }
              kind="text"
              label={`Model role ${role}`}
              placeholder="model[:level] — blank = unset"
              disabled={pending}
              className="flex-1"
              onCommit={(raw) => commitRole(role, raw)}
            />
            <Button size="xs" disabled={pending} onClick={() => browse(role)}>
              Browse…
            </Button>
          </div>
        ))}
        <JudgeRoleRow
          value={
            typeof effectiveRecord[OMP_JUDGE_ROLE_ID] === "string"
              ? (effectiveRecord[OMP_JUDGE_ROLE_ID] as string)
              : ""
          }
          pending={pending}
          onCommit={(raw) => commitRole(OMP_JUDGE_ROLE_ID, raw)}
        />
        <SpeechRoleRow
          value={
            typeof effectiveRecord[OMP_SPEECH_ROLE_ID] === "string"
              ? (effectiveRecord[OMP_SPEECH_ROLE_ID] as string)
              : ""
          }
          pending={pending}
          onCommit={(raw) => commitRole(OMP_SPEECH_ROLE_ID, raw)}
        />
      </div>
      {paletteRole !== null && catalog.status === "loading" && (
        <p className="mt-1.5 text-sm text-ink-faint">Reading models…</p>
      )}
      {paletteRole !== null &&
        catalog.status === "loaded" &&
        !catalog.snapshot.discovered && (
          <p className="mt-1.5 text-xs text-ink-faint">
            {`Model list failed: ${catalog.snapshot.error ?? ""} — the field stays editable`}
          </p>
        )}
      {paletteRole !== null && catalog.status === "loaded" && catalog.snapshot.discovered && (
        <ModelPalette
          variant="subagent"
          instanceId={null}
          models={catalog.snapshot.models}
          current={
            typeof effectiveRecord[paletteRole] === "string"
              ? (effectiveRecord[paletteRole] as string)
              : null
          }
          allowInherit={false}
          onClose={() => setPaletteRole(null)}
          onPick={(selector) => {
            const role = paletteRole;
            setPaletteRole(null);
            commitRole(role, selector ?? "");
          }}
        />
      )}
    </section>
  );
}
