import { useEffect, useId, useMemo, useState } from "react";
import type { AgentInstall, AgentPage, AgentScheduleInput, AgentSummary, JobReview } from "@omp-ui/core/agents/types";
import type { AgentTemplate } from "@omp-ui/core/agents/templates";
import { isValidTimeZone } from "@omp-ui/core/scheduled-prompt";
import { cn } from "../../lib/cn";
import { thinkingDisplayLabel } from "../../lib/thinking-labels";
import { useStore } from "../../store";
import { Markdown } from "../Markdown";
import { availableTimeZones, buildSchedule, scheduleDraftOf, weekdayName, type Repeat } from "../routines/routine-format";
import { Button, Chip } from "../ui";
import { agentCommand, refOf } from "./actions";
import { AgentMark } from "./AgentMark";
import {
  AgentModelControl,
  pickDefaultAgentModel,
  useAgentHostCatalog,
  useAgentHostFavorites,
} from "./AgentModelControl";
import { BudgetSummary, field, heading, hint, localZone, row, subCard, when } from "./HomeControls";

/**
 * Guided "Try once, then decide" job setup flow:
 * 1. Choose existing agent or create a specialist (preserving existing identity/grants)
 * 2. Fill declared template fields, select resources/skills, review exact scope
 * 3. Try once (single execution-bound read consent, no reusable grant) OR Keep doing this (confirm schedule & limits)
 */
export function JobSetup({
  page,
  template,
  digest,
  defaultAgent,
  resumeInstall,
  onDone,
  onCancel,
}: {
  page: AgentPage;
  template: AgentTemplate;
  digest: string;
  defaultAgent?: AgentSummary | null;
  resumeInstall?: AgentInstall | null;
  onDone: (agentId: string) => void;
  onCancel: () => void;
}) {
  const submitAgent = useStore((s) => s.submitAgent);
  const fetchAgentPage = useStore((s) => s.fetchAgentPage);
  // Read Routines gate from the TARGET owner host (local or joined remote), not only the local client.
  const routinesEnabled = useStore((s) => {
    const local = s.state?.agentFeatures?.hostId;
    if (local === page.hostId) return s.state?.routinesEnabled === true;
    const remote = s.state?.remoteInstances.find((r) => r.agentFeatures?.hostId === page.hostId);
    return remote?.routinesEnabled === true;
  });
  const [selectedJobKey, setSelectedJobKey] = useState(resumeInstall?.jobKey ?? template.jobs[0]!.key);
  const job = template.jobs.find((j) => j.key === selectedJobKey) ?? template.jobs[0]!;

  const activeAgents = useMemo(() => page.agents.filter((a) => a.state !== "archived"), [page.agents]);
  const [targetMode, setTargetMode] = useState<"existing" | "specialist">(
    defaultAgent || activeAgents.length > 0 ? "existing" : "specialist",
  );
  const [selectedAgentId, setSelectedAgentId] = useState<string>(
    defaultAgent?.agentId ?? activeAgents[0]?.agentId ?? "",
  );
  const { models: catalogModels, instanceId } = useAgentHostCatalog(page.hostId, page.models);
  const favorites = useAgentHostFavorites(instanceId);
  const [specialistName, setSpecialistName] = useState(template.name);
  const [specialistModelId, setSpecialistModelId] = useState<string | null>(page.models[0]?.id ?? null);
  const [specialistThinkingLevel, setSpecialistThinkingLevel] = useState<string | null>(null);
  const [specialistModelTouched, setSpecialistModelTouched] = useState(false);

  useEffect(() => {
    if (specialistModelTouched || specialistModelId !== null || catalogModels.length === 0) return;
    const picked = pickDefaultAgentModel(catalogModels, favorites);
    if (picked !== null) setSpecialistModelId(picked);
  }, [catalogModels, favorites, specialistModelId, specialistModelTouched]);

  const [inputs, setInputs] = useState<Record<string, string>>(() => ({
    ...Object.fromEntries(job.inputs.map((f) => [f.key, ""])),
    ...(resumeInstall?.inputs ?? {}),
  }));
  const [resourceIds, setResourceIds] = useState<string[]>(() => resumeInstall?.resourceIds ?? []);
  const [skillIds, setSkillIds] = useState<string[]>(() => resumeInstall?.skillIds ?? template.skills.map((s) => s.id));
  const [enableRepeat, setEnableRepeat] = useState(() => resumeInstall?.schedule?.enabled ?? false);
  const [schedDraft, setSchedDraft] = useState(() =>
    scheduleDraftOf(resumeInstall?.schedule?.schedule.kind === "cron" ? resumeInstall.schedule.schedule.expr : (job.cron ?? "0 9 * * 1-5")),
  );
  const [schedZone, setSchedZone] = useState(() => resumeInstall?.schedule?.timeZone ?? localZone);
  const zonesId = useId();
  const zones = useMemo(() => availableTimeZones([schedZone]), [schedZone]);

  const [installId, setInstallId] = useState<string | null>(resumeInstall?.id ?? null);
  const [installRev, setInstallRev] = useState(resumeInstall?.revision ?? 0);
  const [boundAgentId, setBoundAgentId] = useState<string | null>(resumeInstall?.agentId ?? null);
  const [review, setReview] = useState<JobReview | null>(null);
  const [stage, setStage] = useState<"configure" | "review" | "tried">("configure");
  const [trialExecId, setTrialExecId] = useState<string | null>(null);
  const [trialResult, setTrialResult] = useState<string | null>(null);
  const [trialState, setTrialState] = useState<"idle" | "running" | "done" | "failed">("idle");
  const [hostResources, setHostResources] = useState(page.resources);
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Fetch host-scoped resources (catalog/roster returns full resources; briefing base may omit them).
  useEffect(() => {
    let active = true;
    void fetchAgentPage(page.hostId, { page: "roster", limit: 50 })
      .then((res) => { if (active) setHostResources(res.resources); })
      .catch(() => {});
    return () => { active = false; };
  }, [fetchAgentPage, page.hostId, page.seq]);

  const chosenAgent = activeAgents.find((a) => a.agentId === (boundAgentId ?? selectedAgentId)) ?? null;
  const readableResources = hostResources.filter((r) => r.source !== "worker" && r.source !== "peer");

  async function refreshReview(agentId: string, instId: string) {
    const [revPage, instPage] = await Promise.all([
      fetchAgentPage(page.hostId, {
        page: "jobReview",
        ref: { hostId: page.hostId, agentId },
        installId: instId,
      }),
      fetchAgentPage(page.hostId, {
        page: "installs",
        ref: { hostId: page.hostId, agentId },
        limit: 50,
      }),
    ]);
    if (revPage.jobReview) setReview(revPage.jobReview);
    const matched = instPage.installs?.find((i) => i.id === instId);
    if (matched) setInstallRev(matched.revision);
    return matched ?? null;
  }

  // Re-sync install revision + review digest whenever host seq advances, and capture terminal trial result.
  useEffect(() => {
    if (!boundAgentId || !installId) return;
    if (stage === "review") {
      void refreshReview(boundAgentId, installId);
    } else if (stage === "tried" && trialState === "running" && trialExecId) {
      void (async () => {
        const [, threadPage, actPage] = await Promise.all([
          refreshReview(boundAgentId, installId),
          fetchAgentPage(page.hostId, {
            page: "thread",
            ref: { hostId: page.hostId, agentId: boundAgentId },
            limit: 30,
          }).catch(() => null),
          fetchAgentPage(page.hostId, {
            page: "activity",
            ref: { hostId: page.hostId, agentId: boundAgentId },
            limit: 40,
          }).catch(() => null),
        ]);
        // Correlate strictly by exact trialExecId (NEVER mark failed based on an unrelated older activity row!).
        // Both succeeded trials (role='agent') and failed/expired/cancelled trials (role='system') write
        // a message under id === trialExecId, so exact ID match is deterministic and race-free.
        const exactMsg = threadPage?.messages.find((m) => m.id === trialExecId);
        if (exactMsg) {
          if (exactMsg.role === "system") {
            setTrialState("failed");
            setTrialResult(exactMsg.text);
          } else {
            setTrialState("done");
            setTrialResult(exactMsg.text);
          }
        } else if (actPage?.activity.some((a) => a.itemId === trialExecId && /execution:(?:blocked|unknown|cancelled)|scope:expired:trial/i.test(a.event))) {
          setTrialState("failed");
          setTrialResult("Trial execution did not complete (cancelled, expired, or blocked). Review settings and retry.");
        }
      })();
    }
  }, [boundAgentId, fetchAgentPage, installId, page.hostId, page.seq, stage, trialExecId, trialState]);

  async function prepareDraft() {
    setBusy(true);
    setError(null);
    setStatusMsg(null);
    try {
      let schedule: AgentScheduleInput | undefined;
      if (enableRepeat && job.trigger === "clock") {
        const built = buildSchedule(schedDraft);
        const zone = schedZone.trim() || localZone;
        if (!built) {
          setError("Enter a valid schedule time or five-field cron expression.");
          return;
        }
        if (!isValidTimeZone(zone)) {
          setError("Enter a valid IANA time zone such as America/Chicago or UTC.");
          return;
        }
        schedule = {
          schedule: built,
          timeZone: zone,
          enabled: true,
          locked: resumeInstall?.schedule?.locked ?? false,
        };
      }

      const isNewSpecialist = targetMode === "specialist" && !boundAgentId;
      const targetAgent = isNewSpecialist ? null : activeAgents.find((a) => a.agentId === (boundAgentId ?? selectedAgentId));
      if (!isNewSpecialist && !targetAgent) {
        setError("Choose an agent or create a specialist.");
        return;
      }

      const cmd = agentCommand(
        isNewSpecialist ? null : refOf(targetAgent!),
        {
          kind: "prepareJob",
          ...(installId ? { installId } : {}),
          templateId: template.id,
          version: template.version,
          digest,
          jobKey: job.key,
          inputs,
          resourceIds,
          skillIds,
          ...(schedule ? { schedule } : {}),
          ...(isNewSpecialist
            ? {
                identity: {
                  name: specialistName.trim() || template.name,
                  mark: template.mark,
                  accent: template.accent,
                  modelId: specialistModelId,
                  thinkingLevel: specialistThinkingLevel,
                  timeZone: localZone,
                },
              }
            : {}),
        },
        installId ? installRev : isNewSpecialist ? 0 : targetAgent!.revision,
      );

      const receipt = await submitAgent(cmd, page.hostId);
      if (receipt.status === "blocked" || receipt.status === "conflict") {
        setError(receipt.reason ?? "Could not prepare job draft.");
        return;
      }

      // Exact owning agentId: existing target, bound owner, or exact specialist ID returned in receipt.reason.
      const ownerId = targetAgent?.agentId ?? boundAgentId ?? (receipt.reason && /^[0-9a-f-]{36}$/i.test(receipt.reason) ? receipt.reason : null);
      if (!ownerId) {
        setError("Specialist created, but owner ID was not returned. Refresh and resume draft.");
        return;
      }
      setInstallId(receipt.id);
      setInstallRev(receipt.revision);
      setBoundAgentId(ownerId);
      await refreshReview(ownerId, receipt.id);
      setStage("review");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to prepare job.");
    } finally {
      setBusy(false);
    }
  }

  async function runAction(action: "trial" | "activate" | "discard") {
    if (!boundAgentId || !installId || !review) return;
    setBusy(true);
    setError(null);
    setStatusMsg(null);
    try {
      const receipt = await submitAgent(
        agentCommand(
          { hostId: page.hostId, agentId: boundAgentId },
          { kind: "job", action, installId, digest: review.digest },
          installRev,
        ),
        page.hostId,
      );
      if (receipt.status === "conflict") {
        await refreshReview(boundAgentId, installId);
        setError(receipt.reason ?? "Review updated. Check details and confirm again.");
        return;
      }
      if (receipt.status === "blocked") {
        setError(receipt.reason ?? "Action blocked.");
        return;
      }
      setInstallRev(receipt.revision);
      if (action === "trial") {
        setTrialExecId(receipt.id);
        setTrialResult(null);
        setTrialState("running");
        setStage("tried");
        setStatusMsg("One-time trial queued. Results appear privately in Home without creating reusable grants.");
      } else if (action === "activate") {
        onDone(boundAgentId);
      } else {
        onCancel();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Request failed.");
    } finally {
      setBusy(false);
    }
  }

  const steps = [
    { id: "configure", label: "1. Configure" },
    { id: "review", label: "2. Review scope" },
    { id: "tried", label: "3. Try once" },
  ] as const;
  const activeStepIdx = steps.findIndex((s) => s.id === stage);

  return (
    <div className="edge-lit space-y-5 rounded-xl border border-line bg-surface p-5">
      <header className="flex items-start gap-3">
        <AgentMark profile={{ mark: template.mark, accent: template.accent, imageDigest: null }} size={36} busy={false} decorative />
        <div className="min-w-0 flex-1">
          <h3 className="font-display text-lg font-semibold text-ink">{template.name}</h3>
          <p className="text-xs text-ink-mid">{job.firstQuestion}</p>
        </div>
        <Button size="xs" variant="ghost" onClick={onCancel}>Back</Button>
      </header>

      <ol className="grid grid-cols-3 gap-1.5 text-xs" aria-label="Setup steps">
        {steps.map((s, idx) => (
          <li
            key={s.id}
            className={cn(
              "rounded-md border px-2.5 py-1.5 text-center font-medium",
              idx === activeStepIdx
                ? "border-signal-dim bg-signal-wash/35 text-ink"
                : idx < activeStepIdx
                  ? "border-line-soft bg-sunken/70 text-signal"
                  : "border-line-soft bg-sunken/40 text-ink-faint",
            )}
          >
            {s.label}
          </li>
        ))}
      </ol>

      {stage === "configure" && (
        <div className="space-y-4 text-sm">
          {template.jobs.length > 1 && (
            <label className="grid gap-1 text-xs">
              <span className="font-medium text-ink">Job in template</span>
              <select className={field} value={selectedJobKey} onChange={(e) => setSelectedJobKey(e.target.value)}>
                {template.jobs.map((j) => (
                  <option key={j.key} value={j.key}>{j.title}</option>
                ))}
              </select>
            </label>
          )}
          {!boundAgentId && (
            <fieldset className="space-y-2 rounded-md border border-line bg-sunken p-3">
              <legend className="text-xs font-medium text-ink-mid">Where should this job live?</legend>
              <div className="flex flex-wrap gap-3 text-xs">
                {activeAgents.length > 0 && (
                  <label className="flex min-h-9 cursor-pointer items-center gap-2">
                    <input
                      type="radio"
                      name="job-target"
                      checked={targetMode === "existing"}
                      onChange={() => setTargetMode("existing")}
                    />
                    Add to existing agent (preserves identity & grants)
                  </label>
                )}
                <label className="flex min-h-9 cursor-pointer items-center gap-2">
                  <input
                    type="radio"
                    name="job-target"
                    checked={targetMode === "specialist"}
                    onChange={() => setTargetMode("specialist")}
                  />
                  Create specialist (separate Home, memory & access)
                </label>
              </div>
              {targetMode === "existing" ? (
                <select
                  aria-label="Target agent"
                  className={field}
                  value={selectedAgentId}
                  onChange={(e) => setSelectedAgentId(e.target.value)}
                >
                  {activeAgents.map((a) => <option key={a.agentId} value={a.agentId}>{a.name}</option>)}
                </select>
              ) : (
                <div className="grid gap-2 sm:grid-cols-2">
                  <label className="grid gap-1 text-xs">
                    Specialist name
                    <input className={field} value={specialistName} onChange={(e) => setSpecialistName(e.target.value)} />
                  </label>
                  <div className="grid gap-1 text-xs">
                    <span>Model &amp; thinking</span>
                    <AgentModelControl
                      hostId={page.hostId}
                      pageModels={page.models}
                      modelId={specialistModelId}
                      thinkingLevel={specialistThinkingLevel}
                      disabled={busy}
                      label="Specialist model"
                      onChange={(next) => {
                        setSpecialistModelTouched(true);
                        setSpecialistModelId(next.modelId);
                        setSpecialistThinkingLevel(next.thinkingLevel);
                      }}
                    />
                  </div>
                </div>
              )}
            </fieldset>
          )}

          {job.inputs.length > 0 && (
            <div className="space-y-3">
              <h4 className={heading}>Job inputs</h4>
              {job.inputs.map((inp) => (
                <label key={inp.key} className="grid gap-1 text-xs text-ink-mid">
                  <span>{inp.label}{inp.required ? " *" : " (optional)"}</span>
                  {inp.kind === "choice" && inp.choices ? (
                    <select
                      className={field}
                      value={inputs[inp.key] ?? ""}
                      onChange={(e) => setInputs({ ...inputs, [inp.key]: e.target.value })}
                    >
                      <option value="">Select…</option>
                      {inp.choices.map((c) => <option key={c} value={c}>{c}</option>)}
                    </select>
                  ) : (
                    <input
                      type={inp.kind === "number" ? "number" : "text"}
                      className={field}
                      placeholder={inp.example}
                      value={inputs[inp.key] ?? ""}
                      onChange={(e) => setInputs({ ...inputs, [inp.key]: e.target.value })}
                    />
                  )}
                </label>
              ))}
            </div>
          )}

          {readableResources.length > 0 && (
            <fieldset className="space-y-1.5">
              <legend className={heading}>Authorized read sources (optional)</legend>
              <p className={hint}>Only selected resources are visible to this job. Never grants access to unrelated sources.</p>
              {readableResources.map((r) => {
                const checked = resourceIds.includes(r.id);
                return (
                  <label key={r.id} className="flex min-h-9 cursor-pointer items-center gap-2 text-xs">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) =>
                        setResourceIds(e.target.checked ? [...resourceIds, r.id] : resourceIds.filter((id) => id !== r.id))
                      }
                    />
                    <span>{r.label}</span>
                    <Chip>{r.source}</Chip>
                  </label>
                );
              })}
            </fieldset>
          )}

          {template.skills.length > 0 && (
            <fieldset className="space-y-1.5">
              <legend className={heading}>Included text skills</legend>
              {template.skills.map((sk) => {
                const checked = skillIds.includes(sk.id);
                return (
                  <label key={sk.id} className="flex min-h-9 cursor-pointer items-start gap-2 text-xs">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) =>
                        setSkillIds(e.target.checked ? [...skillIds, sk.id] : skillIds.filter((id) => id !== sk.id))
                      }
                    />
                    <span>
                      <strong className="text-ink">{sk.title}</strong> — <span className="text-ink-dim">{sk.text}</span>
                    </span>
                  </label>
                );
              })}
            </fieldset>
          )}

          {job.trigger === "clock" && (
            <div className={`${subCard} space-y-2.5 text-xs`}>
              <label className="flex min-h-8 cursor-pointer items-center gap-2 font-medium text-ink">
                <input type="checkbox" checked={enableRepeat} onChange={(e) => setEnableRepeat(e.target.checked)} />
                Plan to repeat on a schedule (starts off until final confirmation)
              </label>
              {enableRepeat && (
                <>
                  <div className="grid gap-2.5 sm:grid-cols-3">
                    <label className="grid gap-1 text-ink-mid">
                      Repeat
                      <select
                        className={field}
                        value={schedDraft.repeat}
                        onChange={(e) => setSchedDraft({ ...schedDraft, repeat: e.target.value as Repeat })}
                      >
                        <option value="daily">Daily</option>
                        <option value="weekdays">Weekdays</option>
                        <option value="weekly">Weekly</option>
                        <option value="cron">Cron</option>
                      </select>
                    </label>
                    {schedDraft.repeat === "cron" ? (
                      <label className="grid gap-1 text-ink-mid sm:col-span-2">
                        Cron expression
                        <input
                          className={`${field} font-mono`}
                          value={schedDraft.expr}
                          onChange={(e) => setSchedDraft({ ...schedDraft, expr: e.target.value })}
                        />
                      </label>
                    ) : (
                      <>
                        {schedDraft.repeat === "weekly" && (
                          <label className="grid gap-1 text-ink-mid">
                            Day
                            <select
                              className={field}
                              value={schedDraft.weekday}
                              onChange={(e) => setSchedDraft({ ...schedDraft, weekday: Number(e.target.value) })}
                            >
                              {[0, 1, 2, 3, 4, 5, 6].map((day) => (
                                <option key={day} value={day}>{weekdayName(day)}</option>
                              ))}
                            </select>
                          </label>
                        )}
                        <label className="grid gap-1 text-ink-mid">
                          Time
                          <input
                            className={field}
                            type="time"
                            value={schedDraft.time}
                            onChange={(e) => setSchedDraft({ ...schedDraft, time: e.target.value })}
                          />
                        </label>
                      </>
                    )}
                    <label className="grid gap-1 text-ink-mid sm:col-span-3">
                      Time zone
                      <input
                        className={field}
                        list={zonesId}
                        value={schedZone}
                        onChange={(e) => setSchedZone(e.target.value)}
                      />
                      <datalist id={zonesId}>{zones.map((z) => <option key={z} value={z} />)}</datalist>
                    </label>
                  </div>
                  {!routinesEnabled && (
                    <p className="text-copper">Routines are currently off. You can still run a one-time trial now, or enable Routines in Settings before activating recurrence.</p>
                  )}
                </>
              )}
            </div>
          )}

          <p className={hint}>Boundary: {job.limits}</p>
          {error && <p role="alert" className="text-xs text-rose">{error}</p>}
          <div className={row}>
            <Button variant="solid" disabled={busy} onClick={() => void prepareDraft()}>
              {busy ? "Preparing review…" : "Review inputs & scope"}
            </Button>
            <Button variant="ghost" onClick={onCancel}>Cancel</Button>
          </div>
        </div>
      )}

      {stage === "review" && review && (
        <div className="space-y-4 text-xs">
          <div className="space-y-2 rounded-md border border-line bg-sunken p-3">
            <h4 className="font-semibold text-ink">Review before running</h4>
            <p className="text-ink-mid">
              Model:{" "}
              <strong>
                {review.model ? `${review.model.name ?? review.model.model} (${review.model.account})` : "None selected"}
              </strong>
              {review.thinkingLevel && (
                <span> · {thinkingDisplayLabel(review.thinkingLevel)} thinking</span>
              )}
            </p>
            <p className="text-ink-mid">
              Sources: {review.sourceLabels.length > 0 ? review.sourceLabels.join(", ") : "None (provided inputs / sample only)"}
            </p>
            <p className="text-ink-mid">
              Output destination: Private Home thread only. Will not send external messages, edit files, or post to coding sessions.
            </p>
            {review.schedule && (
              <p className="text-ink-mid">
                Schedule: {review.schedule.schedule.kind === "cron" ? review.schedule.schedule.expr : "One-time"} ({review.schedule.timeZone})
                {review.nextAt ? ` · Next due: ${when(review.nextAt)}` : ""}
              </p>
            )}
            <p className="text-ink-mid">
              Reservation bound per run: {review.limits.reservationTokens.toLocaleString()} tokens
              {review.limits.priced && review.limits.reservationMicroUsd !== null
                ? ` · max $${(review.limits.reservationMicroUsd / 1_000_000).toFixed(4)}`
                : " · model price unknown (call & token caps apply)"}
            </p>
            {chosenAgent && <BudgetSummary settings={chosenAgent} model={review.model ?? undefined} />}
            {review.grantDiff.length > 0 && (
              <div>
                <p className="font-medium text-ink">Grants if kept as an active job:</p>
                <ul className="list-disc pl-4 text-ink-mid">
                  {review.grantDiff.map((g) => (
                    <li key={g.resourceId}>{g.action === "create" ? "Create scoped read grant" : "Reuse existing read grant"}: {g.label} ({g.source})</li>
                  ))}
                </ul>
              </div>
            )}
            {review.skillDiff.length > 0 && (
              <div>
                <p className="font-medium text-ink">Skill changes:</p>
                <ul className="list-disc pl-4 text-ink-mid">
                  {review.skillDiff.map((s) => (
                    <li key={s.id}>{s.title}: {s.action === "conflict" ? "existing skill kept (no silent overwrite)" : s.action}</li>
                  ))}
                </ul>
              </div>
            )}
            {review.blockers.length > 0 && (
              <ul className="list-disc pl-4 text-copper" role="status">
                {review.blockers.map((b, i) => <li key={i}>{b}</li>)}
              </ul>
            )}
          </div>
          {error && <p role="alert" className="text-rose">{error}</p>}
          <div className="flex flex-wrap gap-2">
            <Button variant="solid" disabled={busy || !review.model} onClick={() => void runAction("trial")}>
              Try once (no reusable grant)
            </Button>
            <Button
              variant="ghost"
              disabled={busy || review.blockers.length > 0}
              onClick={() => void runAction("activate")}
            >
              Keep doing this
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => setStage("configure")}>Adjust</Button>
            <Button variant="ghost" tone="rose" disabled={busy} onClick={() => void runAction("discard")}>Discard draft</Button>
          </div>
        </div>
      )}

      {stage === "tried" && review && (
        <div className="space-y-3 rounded-md border border-signal/40 bg-signal-wash/20 p-4 text-xs">
          <p className="font-medium text-ink">
            {trialState === "done" ? "Trial finished." : trialState === "failed" ? "Trial did not complete." : statusMsg}
          </p>
          {trialResult && (
            <div className="max-h-60 overflow-auto rounded-md border border-line bg-surface p-3 text-xs text-ink">
              <Markdown text={trialResult} compact allowHtmlPlan={false} />
            </div>
          )}
          <p className="text-ink-mid">No reusable grant or schedule was created. Decide whether to keep this as an active job or leave it as a one-time run.</p>
          {error && <p role="alert" className="text-rose">{error}</p>}
          <div className="flex flex-wrap gap-2">
            <Button variant="solid" disabled={busy || review.blockers.length > 0} onClick={() => void runAction("activate")}>
              Keep doing this
            </Button>
            <Button variant="ghost" onClick={() => boundAgentId && onDone(boundAgentId)}>
              Just once — open Home
            </Button>
            <Button variant="ghost" onClick={() => setStage("configure")}>Adjust</Button>
          </div>
        </div>
      )}
    </div>
  );
}
