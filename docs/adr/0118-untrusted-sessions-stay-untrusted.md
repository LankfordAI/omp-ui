# ADR-0118: Untrusted sessions stay untrusted

- **Status:** Accepted
- **Issue:** #1926

## Context

omp 19.8.15 added `--untrusted-project` so a user can open an untrusted repository without letting project-local config, `AGENTS.md` instructions, extensions, or language servers execute or steer the harness.

omp-ui also reads project-local config for overlays, runs worktree setup commands, links `.omp/`, warms background children, and exposes agent tools that can spawn new sessions.

## Decision

1. **Per-session, permanent mark.** `OwnedSessionRecord.untrusted` records the choice at creation time. Resume, relaunch, and switching between native and terminal mode all re-apply `--untrusted-project` and start omp outside the project directory.
2. **Inherited across derived sessions.** Forks, swarm workers, plan-review partners, plan-implementation sessions, background sends, and sessions reusing an untrusted worktree inherit `untrusted: true`.
3. **Fail closed on unsupported omp.** `assertUntrustedSupported` refuses to start an untrusted session when the installed omp version is older than `19.8.15` or unknown.
4. **Close omp-ui's own project paths.** For untrusted sessions, omp-ui skips warm starts and warm-pool refills, passes `null` as the config directory for overlays and displayed settings, skips `.omp/` linking and worktree setup, withholds session/project/routines agent tools, and refuses cross-host session moves.

## Limits

- This is not a sandbox. The agent's own tools still run under the session's approval mode.
- Downgrading to an omp-ui build older than this change ignores the stored mark and would resume the session as trusted.
