# ADR-0111: Native RPC plan mode on omp ≥ 19.8.3

Status: Superseded (default reverted to extension driver)

## Context

OMP's rpc-ui protocol had no plan-mode surface, so omp-ui generated a per-lineage
`omp-ui-plan` extension (ADR-0007 / ADR-0013) that published plan state via
`ui.setStatus` and blocked on approval through a sentinel `ui.select`. omp 19.8.3
added native RPC plan mode (upstream PR can1357/oh-my-pi#23176): `/plan on|off`
prompts, `get_state.planModeEnabled`, and a native approval `select` carrying
`approval: true` and an absolute `planFilePath`.

## Decision

- **Native supersedes the extension on omp ≥ 19.8.3**; the extension is retained
  as the fallback below it. `supportsNativePlan(ompVersion)` is a per-feature
  gate (`NATIVE_PLAN_MIN_OMP = "19.8.3"`); `MIN_SUPPORTED_OMP` stays 19.8.2.
- **Main owns the driver decision.** At spawn, main reads the installed omp
  version, stores `RpcLiveEntry.nativePlan`, skips the plan bridge, and publishes
  `bridgeAvailability.nativePlan` on every summary. The renderer reads that flag
  everywhere and never re-derives the driver from `capabilities.ompVersion`.
- **Main mirrors mode into `record.agentMode`** from successful `get_state`
  responses (`PlanGateTracker.observeNativeState`), the same persist path the
  extension's status frames used. Every main-side reader of `agentMode` (resume,
  eligibility, checkout claims, guides, scheduled prompts) works unmodified.
- **Native approve is self-executing.** omp exits plan mode and runs the plan
  itself, so native gates support only the existing execution context; fresh /
  worktree / compacted dispatch is forced off in the UI and refused in
  `executePlan`. Staged model/thinking still apply before the approve.
- **Native verdicts ride the acknowledged path only.** `answerPlanReview`
  translates verdicts to the wire labels (`"Approve and execute"` /
  `"Refine plan"`) or a `{ cancelled: true }` response for dismiss; the
  un-acknowledged `answerPlanSelect` path is never used for native gates, and
  `rpcSend`'s `ext_response` fence rejects direct answers to pending native gates.
- **Native plans are Markdown only.** No HTML preflight, no readiness guard, no
  `sourceHash`. The `planFormat` setting is ignored on native sessions.
- **Native entry re-arms omp's planning mandate and tool snapshot** (upstream
  behavior), unlike the ADR-0013 fake-state design that suppressed omp's
  planning behavior while the extension faked the mode.
- **Re-present and transcript import stay extension-only.** No `/omp-ui-plan
  review` verb exists natively; both surfaces are disabled on native sessions.

## Consequences

Supersedes ADR-0007 / ADR-0013 for the native path. The extension remains the
driver until the floor rises to 19.8.3, at which point it can be retired
(separate change). Native approval arrives as an `extension_ui_request` select
with the exact option pair `["Approve and execute", "Refine plan"]`; upstream
returns `value` verbatim with no option validation, so only the exact approve
label approves — every other answer, dismissal, or cancellation keeps plan mode
on and ends the turn.

## Amendment

Default spawn routing in `session-manager.ts` and `warm-pool.ts` reverted to
`nativePlan = false` (the generated `omp-ui-plan` extension driver) across all
omp versions. Because upstream native plan approval self-executes in-place on
`"Approve and execute"`, enabling it by default hid Worktree / Fresh / Compacted
execution contexts, branch switching, HTML plans, execution modes, prompt
keywords, advisor staging, re-present, and transcript import in Launch setup.
The native-plan parsers, tracker, and renderer compatibility branches remain in
place so remote hosts or future non-self-executing upstream gates stay supported.