# ADR-0107: Split Session Scheduling, Project Tools, and Fleet Host Management

- **Status:** Accepted
- **Date:** 2026-12-08
- **Issues:** [#1629](https://github.com/LankfordAI/omp-ui/issues/1629)
- **Amends:** [ADR-0061](0061-fleet-dispatch-rides-the-spawn-request.md), [ADR-0062](0062-fleet-exec-runs-one-command-on-the-owners-shell.md), [ADR-0098](0098-agents-dispatch-cross-project-work-and-the-sidebar-tethers-it.md), [ADR-0099](0099-agents-add-projects-on-this-computer-through-a-confirmation-card.md)

## Context

Previously, 12 monolithic `omp-ui_fleet_*` host tools and a single `FleetDispatcher` service in desktop main conflated three distinct responsibilities:

1. **Session scheduling** — dispatching child sessions, polling status, sending follow-ups, stopping, settling, and finishing landed worktrees (useful on a single machine with zero joined remotes).
2. **Local project management** — listing registered projects and asking the user to register a local directory or clone a repository on this computer via a confirmation card (ADR-0099), previously overloaded onto `omp-ui_fleet_project` with `machine: "this computer"`.
3. **Remote Fleet host management** — inspecting joined machines, running bounded or detached remote commands, managing projects on remote members, triggering remote self-updates, and requesting higher access rungs on remote members.

Coupling all three under one `omp-ui_fleet_*` namespace and one `fleetAgentDispatch` toggle meant single-machine users who only wanted cross-project session dispatch received remote host management tools they never used, while multi-machine users could not allow session dispatch without also exposing remote host management tools to project sessions.

## Decision

Split the host tools, main-process orchestration, and user settings into three explicit namespaces and two independent gates, with a clean cutover (no legacy tool aliases) and no wire-protocol breaks for joined remote hosts.

### 1. Three Tool Namespaces (14 Tools Total)

- **Session scheduling (6 tools — `SESSION_TOOLS`, `SessionScheduler`):**
  - `omp-ui_session_dispatch`
  - `omp-ui_session_status`
  - `omp-ui_session_send`
  - `omp-ui_session_stop`
  - `omp-ui_session_finish`
  - `omp-ui_session_settle`
- **Local project tools (2 tools — `PROJECT_TOOLS`, `LocalProjectRequests` + local/fleet project list):**
  - `omp-ui_project_list`
  - `omp-ui_project_add` — registers an existing local directory or clones an https/SSH URL on this computer through the ADR-0099 confirmation card; carries no `machine` parameter.
- **Remote Fleet host management (6 tools — `FLEET_TOOLS`, `FleetHostManager`):**
  - `omp-ui_fleet_machines`
  - `omp-ui_fleet_exec`
  - `omp-ui_fleet_exec_poll`
  - `omp-ui_fleet_project` — remote fleet members only; refuses `"this computer"` and directs callers to `omp-ui_project_add`.
  - `omp-ui_fleet_update`
  - `omp-ui_fleet_grant_raise`

### 2. Main-Process & Core Module Split

- Delete `packages/desktop/src/main/fleet-dispatcher.ts` and extract shared member-call helpers into `packages/desktop/src/main/fleet-member-call.ts`.
- **`FleetHostManager`** (`packages/desktop/src/main/fleet-host-manager.ts`) owns remote-host inventory (`machines()`, `machine()`, `localMachine()`), `requester()`, remote exec/detach/poll, remote project management, grant raises, provider key rollout, project copy, and remote updates (`updateMachine`, `update`, `updateAll`).
- **`SessionScheduler`** (`packages/desktop/src/main/session-scheduler.ts`) sits above `FleetHostManager`, owns child-session lifecycle (`dispatch`, `pending`, `dismissPending`, `statusText`, `send`, `finish`, `stop`, `settle`), and consumes `FleetHostManager`'s `machines()` and `requester()` purely as placement input.
- **`packages/core/src/session-dispatch.ts`** holds `SESSION_TOOLS`, `PROJECT_TOOLS`, `sessionToolAccess`, `sessionToolsRegistered`, `fleetHostToolsRegistered`, `parseSessionToolArguments`, `parseProjectToolArguments`, `sessionToolDispatchRequest`, and `formatProjectList`.
- **Unchanged inter-host wire protocol:** `session:spawn`, `fleet:hostReport`, `fleet:send`, `fleet:stop`, `fleet:finish`, `fleet:settle`, `NewRpcSpawnRequest.fleet`, and `OwnedSessionRecord.fleet` remain unchanged so joined remote hosts (`desktop` and `host-lite`) stay fully compatible without coordinated upgrades.

### 3. Independent Gating, 0-Remotes Suppression & Call-Time Authorization

- `HostToolOptions` splits registration into `sessions: boolean` (registers `SESSION_TOOLS` + `PROJECT_TOOLS`) and `fleet: boolean` (registers `FLEET_TOOLS`).
- **Session & project tools (`sessionToolAccess`):**
  - **Chats** are always granted.
  - **Agent-dispatched sessions and swarm workers** are withheld (`agent-recursion`).
  - **Webhooks, MCP sessions, and routines** are withheld (`external-sender`).
  - **Ordinary human project sessions** follow `fleetAgentDispatch` (UI label: **Let agents dispatch sessions**).
- **Remote Fleet host tools (`fleetHostToolsRegistered`):**
  - Withheld whenever `sessionAccess !== "granted"` or when 0 remote instances are joined (`!hasRemoteInstances`).
  - Otherwise granted for **Chats** or when `fleetAgentHostTools` (UI label: **Let agents manage remote fleet hosts**) is enabled.
  - **Upgrade seed:** when `fleetAgentHostTools` is absent from persisted settings, it seeds from `fleetAgentDispatch` so existing multi-machine users keep their prior behavior until they change it.
- **Call-time authorization:** enforced in `HostBridge` (`isAllowed(tabId)`) and `SessionManager` (`projectRequestEligibility` checks `sessionToolAccess`; `grantRaiseEligibility` checks `fleetHostToolsRegistered`), so registration and execution share one policy.

## Consequences

- Single-machine sessions see only `omp-ui_session_*` and `omp-ui_project_*` when dispatch is enabled, keeping tool rosters smaller and eliminating remote-only tools when no remote instances are joined.
- Multi-machine users can grant cross-project session dispatch to project sessions without exposing remote shell exec, project management, update, or grant-raise tools.
- `SessionScheduler` and `FleetHostManager` separate session lifecycle from host administration with a one-way dependency (`SessionScheduler` → `FleetHostManager`), making each surface easier to reason about and test.
- Clean cutover removes the old `omp-ui_fleet_dispatch`, `omp-ui_fleet_status`, `omp-ui_fleet_send`, `omp-ui_fleet_finish` names; prompts, docs, and skills must use the new `omp-ui_session_*` and `omp-ui_project_*` names.

## Amendments

- **ADR-0061:** Session scheduling tools move from `omp-ui_fleet_*` to `omp-ui_session_*` under `SessionScheduler`; `fleetAgentDispatch` is labelled *Let agents dispatch sessions* and gates `SESSION_TOOLS` + `PROJECT_TOOLS`.
- **ADR-0062:** Remote Fleet host tools (`omp-ui_fleet_machines`, `_exec`, `_exec_poll`, `_project`, `_update`, `_grant_raise`) move under `FleetHostManager` and the independent `fleetAgentHostTools` gate (*Let agents manage remote fleet hosts*), suppressed when 0 remote instances are joined.
- **ADR-0098:** Project scope guidance now directs cross-project work to `omp-ui_session_dispatch` and local project registration to `omp-ui_project_add`, gated by `sessionToolAccess`.
- **ADR-0099:** Local project registration and cloning on this computer move from `omp-ui_fleet_project` (`machine: "this computer"`) to `omp-ui_project_add` (no `machine` parameter); `omp-ui_fleet_project` serves remote members only.
