import { useCallback } from "react";
import type {
  MemoryOverview,
  OmpSettingEntry,
  OmpSettingValue,
} from "@omp-ui/core/types";
import { HINDSIGHT_CONVERSATION_TAGS_KEY, HINDSIGHT_CONVERSATION_TAGS_SETTING_GROUP, MEMORY_SETTING_GROUP } from "@omp-ui/core/omp-settings-keys";
import { backend } from "../../backend";
import { useStore } from "../../store";
import { Button, Chip, Empty, Label, Panel } from "../ui";
import { Row, SettingControl, layerBadge } from "./rows";
import { StringListSettingSection } from "./StringListSettingSection";
import { useLoad, type Load as AsyncLoad } from "../../lib/load";
import { OMP_MISSING, type FooterContext, type Load } from "./types";

/**
 * Localized descriptions that override the omp snapshot's hint for specific
 * rows, mirroring `OmpPage.tsx`. omp ships an empty or stale description for
 * these keys; the wording here is ours (#1511).
 */
const ROW_HINTS: Partial<Record<string, string>> = {
  "mnemopi.denseMinCosine":
    "Minimum cosine similarity for vector-only memory recall. Overrides both the MNEMOPI_DENSE_MIN_COSINE environment variable and omp’s per-model default (0.5 for Qwen3/Harrier embedders in omp 19.5.1, previously 0.65). Unset uses omp’s built-in behavior. Changes apply to sessions started afterwards.",
  "hindsight.mentalModelMaxTokens":
    "Token budget for Hindsight mental-model refreshes (env HINDSIGHT_MENTAL_MODEL_MAX_TOKENS). Unset uses omp's built-in seed budget (4096 tokens in omp 19.4.1+). Changes apply to sessions started afterwards.",
};


function MemoryBankPath({
  label,
  path,
  exists,
}: {
  label: string;
  path: string;
  exists: boolean;
}) {
  return (
    <div className="grid grid-cols-[4.5rem_minmax(0,1fr)_auto] items-baseline gap-2">
      <span className="chrome-label text-ink-faint">
        {label}
      </span>
      <span className="truncate font-mono text-xs text-ink-mid" title={path}>
        {path}
      </span>
      <Chip tone={exists ? undefined : "copper"}>
        {exists ? "Exists" : "Not created"}
      </Chip>
    </div>
  );
}

function MemoryOverviewPanel({
  load,
  projectCwd,
  retry,
}: {
  load: AsyncLoad<MemoryOverview>;
  projectCwd: string | null;
  retry: () => void;
}) {
  if (projectCwd === null) {
    return (
      <Panel className="px-3 py-2.5">
        <Label>Resolved memory</Label>
        <p className="mt-1 text-sm leading-relaxed text-ink-faint">
          Focus a session tab to inspect its resolved backend and bank locations.
        </p>
      </Panel>
    );
  }
  if (load.status === "idle" || load.status === "loading") {
    return (
      <Panel className="px-3 py-2.5">
        <Label>Resolved memory</Label>
        <p className="mt-1 text-xs text-ink-faint">Discovering banks…</p>
      </Panel>
    );
  }
  if (load.status === "error") {
    return (
      <Panel className="px-3 py-2.5">
        <div className="flex items-center justify-between gap-3">
          <p className="text-sm leading-relaxed text-rose">{load.message}</p>
          <Button size="xs" onClick={retry}>Retry</Button>
        </div>
      </Panel>
    );
  }

  const overview = load.value;
  return (
    <Panel className="space-y-2 px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <Label className="mr-auto">Resolved memory</Label>
        <Chip mono>{overview.backend}</Chip>
        <Chip mono>{overview.scoping}</Chip>
        {overview.hindsightGlobalScope !== null && (
          <Chip mono>
            {overview.hindsightGlobalScope
              ? "Global scope on"
              : "Global scope off"}
          </Chip>
        )}
      </div>
      {overview.error !== null && (
        <div className="flex items-center justify-between gap-3 rounded border border-rose-dim/50 bg-rose-wash px-2 py-1.5">
          <p className="text-sm leading-relaxed text-rose">{overview.error}</p>
          <Button size="xs" onClick={retry}>Retry</Button>
        </div>
      )}
      <div className="grid grid-cols-[4.5rem_minmax(0,1fr)] items-baseline gap-2">
        <span className="chrome-label text-ink-faint">base</span>
        <span className="truncate font-mono text-xs text-ink-mid" title={overview.baseDir}>
          {overview.baseDir}
        </span>
      </div>
      <MemoryBankPath
        label="global"
        path={overview.global.dbPath}
        exists={overview.global.exists}
      />
      {overview.project !== null ? (
        <MemoryBankPath
          label="project"
          path={overview.project.dbPath}
          exists={overview.project.exists}
        />
      ) : (
        <p className="text-sm leading-relaxed text-ink-faint">
          {overview.scoping === "global"
            ? "This project uses the global bank."
            : "No project bank has been discovered yet."}
        </p>
      )}
    </Panel>
  );
}

export function MemoryPage({
  load,
  projectCwd,
  pendingKey,
  writeError,
  commit,
  retry,
  overviewRevision,
}: {
  load: Load;
  projectCwd: string | null;
  pendingKey: string | null;
  writeError: string | null;
  commit: (key: string, value: OmpSettingValue) => void;
  retry: () => void;
  overviewRevision: number;
}) {
  const openSettings = useStore((state) => state.openSettings);
  const readOverview = useCallback(
    () => backend.memoryOverview(projectCwd as string),
    [projectCwd, overviewRevision],
  );
  const {
    load: overviewLoad,
    retry: retryOverview,
  } = useLoad(projectCwd === null ? null : readOverview);

  const overviewPanel = (
    <MemoryOverviewPanel
      load={overviewLoad}
      projectCwd={projectCwd}
      retry={retryOverview}
    />
  );

  if (load.status === "loading") {
    return (
      <div className="space-y-3 px-4 py-3">
        {overviewPanel}
        <Empty title="Reading memory configuration…" />
      </div>
    );
  }
  const failure =
    load.status === "error"
      ? load.message
      : load.snapshot.error !== null
        ? load.snapshot.error
        : null;
  if (failure !== null || load.status !== "loaded") {
    const missing = failure === OMP_MISSING;
    return (
      <div className="space-y-3 px-4 py-3">
        {overviewPanel}
        <Empty
          title="Could not read memory configuration"
          hint={missing ? "omp is not installed, so there is nothing to configure yet." : (failure ?? undefined)}
          action={
            <div className="flex items-center gap-2">
              <Button size="xs" onClick={retry}>Retry</Button>
              {missing && (
                <Button size="xs" variant="ghost" onClick={() => openSettings("system", "updates")}>
                  Install omp from System &amp; Privacy
                </Button>
              )}
            </div>
          }
        />
      </div>
    );
  }

  const byKey = new Map(load.snapshot.entries.map((entry) => [entry.key, entry]));
  const entries = MEMORY_SETTING_GROUP.keys
    .map((key) => byKey.get(key))
    .filter((entry): entry is OmpSettingEntry => entry !== undefined);

  return (
    <div className="space-y-3 px-4 py-3">
      <div>
        <p className="text-base font-semibold text-ink">Durable recall configuration</p>
        <p className="mt-0.5 text-sm leading-relaxed text-ink-faint">
          Configure what future sessions retain and recall, and inspect the resolved memory banks for the focused project.
        </p>
      </div>
      {overviewPanel}
      {writeError !== null && (
        <p className="rounded-md border border-rose-dim/50 bg-rose-wash px-3 py-2 text-xs text-rose">
          {writeError}
        </p>
      )}
      {entries.length > 0 && (
        <section>
          <div className="flex items-center gap-2">
            <Label>{MEMORY_SETTING_GROUP.title}</Label>
          </div>
          {MEMORY_SETTING_GROUP.description !== undefined && (
            <p className="mt-0.5 text-sm leading-relaxed text-ink-faint">
              {MEMORY_SETTING_GROUP.description}
            </p>
          )}
          <div className="mt-1 divide-y divide-line-soft">
            {entries.map((entry) => (
              <Row
                key={entry.key}
                title={entry.key}
                hint={ROW_HINTS[entry.key] ?? entry.description}
                badge={layerBadge(entry.layer)}
              >
                <SettingControl entry={entry} pendingKey={pendingKey} commit={commit} />
              </Row>
            ))}
          </div>
        </section>
      )}

      {/* omp 19.4.10's Hindsight conversation tags (issue #1666): array-valued,
          so the generic row above would show it as a read-only JSON span —
          this section owns the editable rows with whole-array replace writes,
          like the omp page's 19.4.3 rosters. */}
      <StringListSettingSection
        title={HINDSIGHT_CONVERSATION_TAGS_SETTING_GROUP.title}
        description="Labels synced onto Hindsight conversations (omp 19.4.10+); they change neither manual memory writes nor recall. Edits write the global layer."
        rows={[
          {
            entry: byKey.get(HINDSIGHT_CONVERSATION_TAGS_KEY),
            label: HINDSIGHT_CONVERSATION_TAGS_KEY,
            placeholder: "work",
          },
        ]}
        pendingKey={pendingKey}
        commit={commit}
      />
    </div>
  );
}

export function MemoryFooter({ agentDir }: FooterContext) {
  return (
    <p>
      Writes go to omp's global config (
      <span className="font-mono">{agentDir ?? "…"}/config.yml</span>
      {"); a project's "}
      <span className="font-mono">.omp/config.yml</span>
      {" can win and is shown as "}
      <span className="font-mono">Project</span>
      . Memory configuration applies to sessions started after the change.
    </p>
  );
}
