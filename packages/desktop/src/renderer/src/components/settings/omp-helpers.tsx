import type { OmpSettingEntry, OmpSettingValue, ProjectRecord } from "@omp-ui/core/types";
import { OMP_SETTING_GROUPS } from "@omp-ui/core/omp-settings-keys";
import { useStore } from "../../store";
import { Button, Label } from "../ui";
import { Row, SettingControl, layerBadge } from "./rows";
import { ROW_HINTS } from "./OmpPage";
import { OMP_MISSING, type Load } from "./types";

export interface DomainViewContext {
  load: Load;
  /** Effective local projectCwd for omp snapshot & local .omp/config.yml edits (null when remote or none). */
  projectCwd: string | null;
  /** Selected project record when in Project scope (or null in Global scope). */
  project: ProjectRecord | null;
  /** Owning remote instance ID in Project scope; null for this computer. */
  instanceId: string | null;
  pendingKey: string | null;
  writeError: string | null;
  commit: (key: string, value: OmpSettingValue) => void;
  retry: () => void;
  revision: number;
  subTab: string;
  scope: "global" | "project";
}

export function ompEntriesByKey(load: Load): Map<string, OmpSettingEntry> {
  if (load.status !== "loaded") return new Map();
  return new Map(load.snapshot.entries.map((e) => [e.key, e]));
}

/**
 * Compact inline banner shown inside mixed app + omp domains when the omp
 * snapshot is loading, errored, or missing — keeping all omp-ui controls
 * interactive rather than blanking the whole domain.
 */
export function OmpStatusBanner({
  load,
  writeError,
  retry,
}: {
  load: Load;
  writeError: string | null;
  retry: () => void;
}) {
  const openSettings = useStore((s) => s.openSettings);

  if (load.status === "loading") {
    return (
      <p className="mx-4 mt-3 rounded-md border border-line bg-raised px-3 py-2 text-xs text-ink-faint">
        Reading omp configuration…
      </p>
    );
  }

  const failure =
    load.status === "error"
      ? load.message
      : load.snapshot.error !== null
        ? load.snapshot.error
        : null;

  if (failure !== null) {
    const missing = failure === OMP_MISSING;
    return (
      <div className="mx-4 mt-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-copper-dim/50 bg-copper-wash px-3 py-2 text-xs text-copper">
        <span>
          {missing
            ? "omp is not installed — omp-backed settings are hidden until omp is installed."
            : `Could not read omp configuration: ${failure}`}
        </span>
        <div className="flex items-center gap-1.5">
          <Button size="xs" onClick={retry}>
            Retry
          </Button>
          {missing && (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => openSettings("updates")}
            >
              Install omp from System &amp; Privacy
            </Button>
          )}
        </div>
      </div>
    );
  }

  if (writeError !== null) {
    return (
      <p className="mx-4 mt-3 rounded-md border border-rose-dim/50 bg-rose-wash px-3 py-2 text-xs text-rose">
        {writeError}
      </p>
    );
  }

  return null;
}

/** Renders a curated subset of `OMP_SETTING_GROUPS` by group title. */
export function OmpSettingGroupBlocks({
  titles,
  byKey,
  pendingKey,
  commit,
}: {
  titles: readonly string[];
  byKey: Map<string, OmpSettingEntry>;
  pendingKey: string | null;
  commit: (key: string, value: OmpSettingValue) => void;
}) {
  const groups = titles
    .map((t) => OMP_SETTING_GROUPS.find((g) => g.title === t))
    .filter((g): g is NonNullable<typeof g> => g !== undefined);

  return (
    <>
      {groups.map((group) => {
        const entries = group.keys
          .map((key) => byKey.get(key))
          .filter((e): e is OmpSettingEntry => e !== undefined);
        if (entries.length === 0) return null;
        return (
          <section key={group.title} className="px-4 pt-3">
            <Label>{group.title}</Label>
            {group.description !== undefined && (
              <p className="mt-0.5 text-sm leading-relaxed text-ink-faint">
                {group.description}
              </p>
            )}
            <div className="mt-1 divide-y divide-line-soft">
              {entries.map((entry) => (
                <Row
                  key={entry.key}
                  settingId={`omp:${entry.key}`}
                  title={entry.key}
                  hint={ROW_HINTS[entry.key] ?? entry.description}
                  badge={layerBadge(entry.layer)}
                >
                  <SettingControl
                    entry={entry}
                    pendingKey={pendingKey}
                    commit={commit}
                  />
                </Row>
              ))}
            </div>
          </section>
        );
      })}
    </>
  );
}
