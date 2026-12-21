import { useLayoutEffect, useRef, useState } from "react";
import { previewImport, validateImportFiles, type ImportFile, type ImportFileMetadata, type ImportFormat, type ImportPreview } from "@omp-ui/core/agents/import";
import type { AgentRef, Command } from "@omp-ui/core/agents/types";
import { backendFor } from "../../backend";
import { cn } from "../../lib/cn";
import { useStore } from "../../store";
import { agentRoutes } from "../../store/slices/agents";
import { Button, Chip } from "../ui";
import { agentCommand, refOf } from "./actions";
import { field, sectionCard, subCard } from "./HomeControls";

const prose = "min-w-0 select-text whitespace-pre-wrap rounded-md border border-line-soft bg-sunken/70 p-2.5 font-mono text-xs leading-relaxed text-ink [overflow-wrap:anywhere]";
type Destination = { target: AgentRef | null; revision: number; name: string };
type Step = { stage: "pick" } | { stage: "local"; preview: ImportPreview }
  | { stage: "review"; destination: Destination; preview: ImportPreview }
  | { stage: "done"; destination: Destination; digest: string; agentId: string; duplicate: boolean };
type Run = (operation: () => Promise<void>) => void;

async function readSnapshot(files: FileList, format: ImportFormat, folder: boolean) {
  if (files.length > 256) throw new Error("Choose at most 256 files.");
  // Directory inputs include the selected folder. Strip exactly one shared root,
  // never flatten nested names or accept a second profile in the same selection.
  let root: string | undefined;
  const entries = Array.from(files, (file: File & ImportFileMetadata) => {
    const path = file.webkitRelativePath;
    let name = file.name;
    if (folder !== !!path || name.includes("/")) throw new Error("Use the folder picker for nested files.");
    if (folder) {
      const slash = path.indexOf("/");
      const parent = path.slice(0, slash);
      if (slash < 1 || parent.endsWith(".") || /[\\:\p{C}]/u.test(parent) || parent !== parent.trim() ||
          (root !== undefined && root !== parent) || !path.endsWith(`/${file.name}`)) {
        throw new Error("Choose one snapshot folder with relative file names.");
      }
      root = parent;
      name = path.slice(slash + 1);
    }
    const { type, size, kind, executable, isSymbolicLink } = file;
    return { file, name, type, size, kind, executable, isSymbolicLink };
  });
  validateImportFiles(entries, format);
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const input: ImportFile[] = [];
  for (const { file, name, size } of entries) {
    try {
      const bytes = await file.arrayBuffer();
      if (bytes.byteLength !== size) throw new Error();
      input.push({ name, text: decoder.decode(bytes) });
    } catch {
      throw new Error("Could not read the snapshot. Choose unchanged UTF-8 text files.");
    }
  }
  return previewImport(input, format);
}

function SnapshotPicker({ run, onRead }: { run: Run; onRead(preview: ImportPreview): void }) {
  const [format, setFormat] = useState<ImportFormat>("hermes");
  return (
    <div className={`${sectionCard} space-y-3`}>
      <label className="block text-xs font-medium text-ink-mid">
        Snapshot format
        <select className={field} value={format} onChange={e => setFormat(e.target.value as ImportFormat)}>
          <option value="hermes">Hermes</option>
          <option value="openclaw">OpenClaw</option>
        </select>
      </label>
      <p className="text-xs leading-relaxed text-ink-dim">
        Choose a copy of one profile, not a live database. Leave out credentials, accounts, links, and scripts. Files stay on this device until you review them.
      </p>
      <p className={`${subCard} font-mono text-[11px] text-ink-mid [overflow-wrap:anywhere]`}>
        {format === "hermes"
          ? "Include SOUL.md, memories/USER.md, memories/MEMORY.md, skills/**/SKILL.md or cron/jobs.json."
          : "Include IDENTITY.md, SOUL.md, AGENTS.md, USER.md, MEMORY.md, dated memory/*.md, skills/**/SKILL.md or exported automation.json."}
      </p>
      <div className="flex flex-wrap gap-2">
        {[false, true].map(folder => (
          <label
            key={String(folder)}
            className="inline-flex min-h-7 cursor-pointer items-center rounded-md border border-line bg-raised px-3 text-sm font-medium text-ink transition-colors hover:border-line-strong hover:bg-hover focus-within:outline-2 focus-within:outline-ink-mid"
          >
            {folder ? "Choose snapshot folder" : "Choose files"}
            <input
              className="sr-only"
              type="file"
              multiple
              {...(folder ? { webkitdirectory: "" } : { accept: ".md,.json" })}
              onChange={e => {
                const input = e.currentTarget;
                if (!input.files?.length) return;
                const files = input.files;
                run(async () => {
                  try { onRead(await readSnapshot(files, format, folder)); }
                  finally { input.value = ""; }
                });
              }}
            />
          </label>
        ))}
      </div>
      <p className="text-xs text-ink-faint">UTF-8 text only. Up to 256 files, 1 MiB each and 8 MiB total. Use the folder picker to preserve subfolders.</p>
    </div>
  );
}

function Warnings({ warnings }: { warnings: string[] }) {
  return warnings.length ? <ul className="list-disc pl-5 text-copper">{warnings.map((warning, i) => <li key={i}>{warning}</li>)}</ul> : null;
}

function LocalReview({ hostId, preview, onCompare }: {
  hostId: string; preview: ImportPreview; onCompare(destination: Destination, instanceId: string | null): void;
}) {
  const agents = useStore(s => s.agentsByHost[hostId]?.agents);
  const instanceId = useStore(s => agentRoutes(s.state).get(hostId));
  const [id, setId] = useState("");
  const [name, setName] = useState("");
  const [reviewed, setReviewed] = useState(false);
  const paused = agents?.filter(a => a.hostId === hostId && a.state === "paused");
  const agent = paused?.find(a => a.agentId === id);
  return (
    <div className="space-y-3">
      <h3 className="font-semibold text-ink">Review on this device</h3>
      <Warnings warnings={preview.warnings} />
      {!preview.items.length && <p role="status">No supported items to import. Choose a different snapshot.</p>}
      {preview.files.map(file => (
        <details key={file.name} open={preview.files.length <= 3} className={`${sectionCard} space-y-2`}>
          <summary className="cursor-pointer font-mono text-xs font-medium text-ink">{file.name}</summary>
          <pre className={prose}>{file.text}</pre>
        </details>
      ))}
      {!!preview.items.length && (
        <div className={`${sectionCard} space-y-3 text-xs`}>
          <label className="block font-medium text-ink-mid">
            Destination
            <select className={field} value={id} onChange={e => { setId(e.target.value); setReviewed(false); }}>
              <option value="">New paused agent</option>
              {id && !agent && <option value={id} disabled>Agent unavailable</option>}
              {paused?.map(a => <option key={a.agentId} value={a.agentId}>{a.name} ({a.agentId.slice(0, 8)})</option>)}
            </select>
          </label>
          {id ? !agent && <p role="alert" className="text-rose">This agent is no longer paused or available.</p> : (
            <label className="block font-medium text-ink-mid">
              Agent name
              <input className={field} maxLength={80} value={name} onChange={e => setName(e.target.value)} />
            </label>
          )}
          <label className="flex items-start gap-2 text-ink">
            <input className="mt-1" type="checkbox" checked={reviewed} onChange={e => setReviewed(e.target.checked)} />
            I reviewed the text and file names above for secrets. Send them to the selected host for comparison only.
          </label>
          <Button
            variant="solid"
            disabled={!reviewed || instanceId === undefined || (id ? !agent : !name.trim())}
            onClick={() => instanceId !== undefined && onCompare({ target: agent ? refOf(agent) : null,
              name: agent?.name ?? name.trim(), revision: agent?.revision ?? 0 }, instanceId)}
          >
            Compare on host
          </Button>
        </div>
      )}
    </div>
  );
}

function Changes({ preview, destination, onConfirm }: {
  preview: ImportPreview; destination: Destination; onConfirm(selected: string[], replace: string[]): void;
}) {
  const [choices, setChoices] = useState<Record<string, string>>({});
  const { target } = destination;
  const current = useStore(s => target && s.agentsByHost[target.hostId]?.agents.find(a => a.agentId === target.agentId));
  const stale = !!target && (current?.state !== "paused" || current.revision !== destination.revision);
  const selected: string[] = [];
  const replace: string[] = [];
  let unresolved = false;
  for (const { id, status } of preview.items) {
    if (status === "duplicate") continue;
    if (status === "conflict" && !choices[id]) unresolved = true;
    if (choices[id] === "replace") replace.push(id);
    if (choices[id] === "add" || choices[id] === "replace") selected.push(id);
  }
  return (
    <div className="space-y-3">
      <h3 className="font-semibold text-ink">Changes for {destination.name}</h3>
      <p className="text-xs text-ink-dim">
        {destination.target ? "Existing permissions and settings stay unchanged." : "The agent starts paused with no grants, channels, learning or discovery."} Skills stay inactive and schedules stay paused. Nothing runs during import.
      </p>
      <Warnings warnings={preview.warnings} />
      {preview.items.map(item => (
        <section key={item.id} className={`${sectionCard} grid min-w-0 gap-2 text-xs`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="font-semibold text-ink">{item.title}</h4>
            <Chip>{item.kind}</Chip>
          </div>
          {item.status === "duplicate" ? (
            <p className="text-ink-dim">Identical · skipped</p>
          ) : (
            <>
              {item.status === "conflict" && (
                <>
                  <p className="font-medium text-rose">Current</p>
                  <pre className={`${prose} border-rose-dim`}>{item.before}</pre>
                </>
              )}
              <p className="font-medium text-signal">{item.status === "new" ? "New" : "Proposed"}</p>
              {item.schedule && (
                <p className="font-mono text-[11px] text-ink-dim">
                  {item.schedule.kind === "once" ? new Date(item.schedule.atMs).toISOString() : `${item.schedule.expr} ${item.timeZone}`}
                </p>
              )}
              <pre className={`${prose} border-signal-dim`}>{item.text}</pre>
              {item.status === "conflict" ? (
                <label className="font-medium text-ink-mid">
                  Resolve conflict
                  <select
                    className={field}
                    aria-label={`Resolve ${item.title}`}
                    value={choices[item.id] ?? ""}
                    onChange={e => setChoices({ ...choices, [item.id]: e.target.value })}
                  >
                    <option value="">Choose an action</option>
                    <option value="skip">Keep current</option>
                    <option value="replace">Replace with proposed</option>
                  </select>
                </label>
              ) : (
                <label className="flex min-h-8 cursor-pointer items-center gap-2 text-ink">
                  <input type="checkbox" checked={choices[item.id] === "add"} onChange={e => setChoices({ ...choices, [item.id]: e.target.checked ? "add" : "skip" })} />
                  Add {item.title}
                </label>
              )}
            </>
          )}
        </section>
      ))}
      {stale && <p role="alert" className="text-xs text-rose">This agent changed after comparison. Start over to review the current version.</p>}
      {selected.length > 256 && <p role="alert" className="text-xs text-copper">Select at most 256 items per import. Deselect {selected.length - 256} to continue.</p>}
      <Button variant="solid" disabled={stale || unresolved || !selected.length || selected.length > 256} onClick={() => onConfirm(selected, replace)}>
        Import selected ({selected.length})
      </Button>
    </div>
  );
}

export function AgentImport({ hostId, onFinish }: { hostId: string; onFinish(agentId: string): void }) {
  const [step, setStep] = useState<Step>({ stage: "pick" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [undone, setUndone] = useState(false);
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, [hostId]);
  async function run(operation: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setError(""); setUndone(false);
    try { await operation(); }
    catch (err) { setError(err instanceof Error ? err.message : "Import failed. Check the snapshot and try again."); }
    finally { setBusy(false); }
  }
  async function submit(command: Command) {
    const result = await useStore.getState().submitAgent(command, hostId);
    if (result.status === "conflict" || result.status === "blocked") {
      throw new Error(result.reason ?? "The host could not apply this change. Start over to refresh the comparison.");
    }
    return result;
  }
  const importSteps = [
    { id: "pick", label: "1. Pick snapshot" },
    { id: "local", label: "2. Local review" },
    { id: "review", label: "3. Host diff" },
    { id: "done", label: "4. Done" },
  ] as const;
  const stepIndex = importSteps.findIndex((s) => s.id === step.stage);

  return (
    <fieldset className="grid min-w-0 gap-4 text-sm text-ink-dim [overflow-wrap:anywhere]" disabled={busy} aria-busy={busy}>
      <ol className="grid grid-cols-2 gap-1.5 text-xs sm:grid-cols-4" aria-label="Import steps">
        {importSteps.map((s, idx) => (
          <li
            key={s.id}
            className={cn(
              "rounded-md border px-2 py-1.5 text-center font-medium",
              idx === stepIndex
                ? "border-signal-dim bg-signal-wash/35 text-ink"
                : idx < stepIndex
                  ? "border-line-soft bg-sunken/70 text-signal"
                  : "border-line-soft bg-sunken/40 text-ink-faint",
            )}
          >
            {s.label}
          </li>
        ))}
      </ol>
      {undone && <p role="status" className="text-xs text-signal">Undo complete. Edited records were kept.</p>}
      {step.stage === "pick" && <SnapshotPicker run={run} onRead={preview => setStep({ stage: "local", preview })} />}
      {step.stage === "local" && <LocalReview hostId={hostId} preview={step.preview} onCompare={(destination, instanceId) => run(async () => {
        const { format, files, sourceDigest } = step.preview;
        const receipt = await submit(agentCommand(destination.target, { kind: "previewImport", format, files }, destination.revision));
        const current = () => active.current && agentRoutes(useStore.getState().state).get(hostId) === instanceId;
        if (!current()) throw new Error("Agent host disconnected");
        const page = await backendFor(instanceId).getAgents({ page: "importPreview" });
        const preview = page.importPreview;
        if (!current() || page.hostId !== hostId || !preview || preview.digest !== receipt.id || preview.sourceDigest !== sourceDigest || preview.format !== format) {
          throw new Error("The host preview changed. Compare again before importing.");
        }
        setStep({ stage: "review", destination, preview });
      })} />}
      {step.stage === "review" && <Changes preview={step.preview} destination={step.destination} onConfirm={(selected, replace) => run(async () => {
        const { target, revision, name } = step.destination;
        const digest = step.preview.digest;
        const result = await submit(agentCommand(target, { kind: "confirmImport", digest, name, selected, replace }, revision));
        setStep({ stage: "done", destination: { target, name, revision: result.revision }, digest,
          agentId: result.id, duplicate: result.status === "duplicate" });
      })} />}
      {step.stage === "done" ? (
        <div className={`${sectionCard} space-y-3`}>
          <p role="status" className="font-medium text-ink">
            {step.duplicate ? "Already imported. No changes made." : `Imported into ${step.destination.name}.`}
          </p>
          {!step.duplicate && <p className="text-xs text-ink-dim">Undo removes only untouched imported records. Your snapshot is unchanged.</p>}
          <div className="flex flex-wrap gap-2">
            <Button variant="solid" onClick={() => onFinish(step.agentId)}>Open agent</Button>
            {!step.duplicate && (
              <Button variant="ghost" onClick={() => void run(async () => {
                const { target, revision, name } = step.destination;
                await submit(agentCommand(target, { kind: "confirmImport", digest: step.digest, name, selected: [], replace: [], undo: true }, revision));
                setStep({ stage: "pick" }); setUndone(true);
              })}>
                Undo import
              </Button>
            )}
          </div>
        </div>
      ) : step.stage !== "pick" && (
        <div>
          <Button size="xs" variant="ghost" onClick={() => { setStep({ stage: "pick" }); setError(""); }}>
            Start over
          </Button>
        </div>
      )}
      {busy && <p role="status" className="text-xs text-ink-mid">{step.stage === "pick" ? "Checking files locally…" : "Waiting for the host…"}</p>}
      {error && <p role="alert" className="text-xs text-rose">{error}</p>}
    </fieldset>
  );
}
