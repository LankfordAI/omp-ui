import * as fs from "node:fs";
import * as os from "node:os";
import * as pty from "node-pty";
import { withoutAppImageRuntime } from "./appimage-env";
import { addChildEnv, withoutAgentEnv } from "./child-env";
import { ompChildEnv } from "./omp-process";
import { withFdSweep } from "./fd-sweep";
import { batched } from "./pty-batch";
import type { ConsoleProgram, OmpLoginProgram } from "./types";

/** Narrows the structured console program {@link ConsoleProgram} (issue #1197). */
export function isOmpLoginProgram(program: ConsoleProgram): program is OmpLoginProgram {
  return typeof program === "object";
}

export interface PtyHandle {
  readonly id: string;
  /**
   * The child's OS pid. On Unix the fd-sweep wrapper `exec`s in place, so
   * this is the omp process itself — the key the collab tracker matches
   * against `omp collab list` rows (issue #686).
   */
  readonly pid: number;
  /** Returns an unsubscribe — teardown must detach so a dying process cannot deliver into its successor. */
  onData(cb: (data: Buffer) => void): () => void;
  onExit(cb: (e: { exitCode: number; signal?: number }) => void): void;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  /** Default is adapter-owned. Unix signals are forwarded; ConPTY is terminate-only. */
  kill(signal?: string): void;
}

/** xterm.js renders 24-bit SGR colour; a native terminal advertises that through COLORTERM. */
const XTERM_ENV = { COLORTERM: "truecolor" } as const;

/** ConPTY has no Unix-signal escalation; its kill operation only terminates. */
export function normalizePtyKillSignal(
  signal: string | undefined,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  return platform === "win32" ? undefined : signal;
}

/** node-pty ignores `encoding: null` on Windows and emits UTF-8 strings. */
export function ptyChunkToBuffer(data: string | Buffer): Buffer {
  return Buffer.isBuffer(data) ? data : Buffer.from(data, "utf8");
}

/** Batched in core (5 ms coalescing) so every transport inherits it. */
function adapt(id: string, proc: pty.IPty): PtyHandle {
  return batched({
    id,
    pid: proc.pid,
    onData: (cb) => {
      const disposable = proc.onData((data) => cb(ptyChunkToBuffer(data)));
      return () => disposable.dispose();
    },
    onExit: (cb) => proc.onExit(cb),
    write: (d) => proc.write(d),
    resize: (c, r) => proc.resize(c, r),
    kill: (signal) => proc.kill(normalizePtyKillSignal(signal)),
  });
}

export function spawnOmp(opts: {
  id: string;
  cwd: string;
  /** Absolute lineage dir (ADR-0003), passed to omp as --session-dir. */
  lineageDir: string;
  /** True passes `--untrusted-project` and starts omp in `lineageDir` (#1926). */
  untrustedProject?: boolean;
  ompPath: string;
  resumeSessionId?: string;
  /**
   * omp `--restore` (#872): resume like --resume, then continue the session's
   * interrupted turn and its subagents. The binary refuses it alongside
   * --print/--mode, --continue, --fork, imports, --goal and --no-session, so
   * callers pass exactly one of restoreSessionId/resumeSessionId — restore
   * wins when both are set.
   */
  restoreSessionId?: string;
  /**
   * Exact per-process model selector (`provider/model[:level]`) passed to omp as
   * `--model`. Only the dev/test spawn gate sets it; it is the one mechanism that
   * reaches a resumed session, whose model otherwise comes from the transcript.
   */
  model?: string;
  /**
   * Thinking level passed to omp as `--thinking`, symmetric with
   * `RpcClientOpts`. omp-ui sets `"auto"` (#843): the overlay's
   * `defaultThinkingLevel` key sits below the model catalog's own default in
   * omp's boot resolver and never sets omp's auto flag, so only this param
   * makes a catalog-default model boot auto.
   */
  thinking?: string;
  cols: number;
  rows: number;
  advisor?: boolean;
  /** Extra `--config` overlays — the advisor-model pin (see advisor-overlay.ts). */
  configOverlays?: string[];
  /**
   * Spawn-scoped environment pins merged OVER the sanitized base env at
   * spawn (#1094), symmetric with `RpcClientOpts.childEnv`: a private
   * session's PTY child carries `HINDSIGHT_AUTO_RETAIN=false` so the
   * env-backed setting handle cannot outrank the quiet overlay. Child-scoped
   * only — omp-ui's own environment and ordinary spawns are untouched.
   */
  childEnv?: NodeJS.ProcessEnv;
  /**
   * Provider-credential overlay (`providerKeyEnv`), merged over the sanitized
   * base env at spawn. `ompChildEnv` strips credentials from inheritance, so
   * this is the only delivery path to the omp child (finding 9, ADR-0010).
   */
  providerEnv?: NodeJS.ProcessEnv;
}): PtyHandle {
  const args = ["--cwd", opts.cwd, "--session-dir", opts.lineageDir];
  if (opts.untrustedProject === true) args.push("--untrusted-project");
  if (opts.restoreSessionId) args.push(`--restore=${opts.restoreSessionId}`);
  else if (opts.resumeSessionId) args.push(`--resume=${opts.resumeSessionId}`);
  if (opts.model) args.push("--model", opts.model);
  if (opts.thinking) args.push("--thinking", opts.thinking);
  if (opts.advisor) args.push("--advisor");
  for (const overlay of opts.configOverlays ?? []) args.push("--config", overlay);

  fs.mkdirSync(opts.lineageDir, { recursive: true });

  const cmd = withFdSweep(opts.ompPath, args);
  const proc = pty.spawn(cmd.file, cmd.args, {
    name: "xterm-256color",
    cols: opts.cols,
    rows: opts.rows,
    cwd: opts.untrustedProject === true ? opts.lineageDir : opts.cwd,
    env: addChildEnv(ompChildEnv(opts.ompPath), XTERM_ENV, opts.providerEnv, opts.childEnv),
    encoding: null, // raw Buffers, not decoded strings
  });

  return adapt(opts.id, proc);
}

/** Default console shell; Windows intentionally stays on COMSPEC for this preview. */
export function defaultShell(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): { file: string; args: string[] } {
  return platform === "win32"
    ? { file: env.COMSPEC ?? "cmd.exe", args: [] }
    : { file: env.SHELL ?? "/bin/bash", args: ["-l"] };
}

/** The user's login shell for the console drawer's terminal (issue #42). */
export function spawnShell(opts: {
  id: string;
  cwd: string;
  cols: number;
  rows: number;
}): PtyHandle {
  const { file, args } = defaultShell();
  const cmd = withFdSweep(file, args);
  const proc = pty.spawn(cmd.file, cmd.args, {
    name: "xterm-256color",
    cols: opts.cols,
    rows: opts.rows,
    cwd: opts.cwd,
    env: Object.assign(withoutAgentEnv(withoutAppImageRuntime()), XTERM_ENV),
    encoding: null, // raw Buffers, same as spawnOmp
  });
  return adapt(opts.id, proc);
}

/**
 * Argv for a handoff TUI. Deliberately no `--session-dir`, `--resume`,
 * `--advisor` or `--config` overlays: this omp must not join the tab's lineage
 * (ADR-0003), and `--no-session` keeps the errand out of session storage.
 * `model` is the dev/test spawn gate's selector — this TUI runs real turns, so
 * a gated app instance must not hand off to the frontier model.
 */
export function ompTuiArgs(cwd: string, model?: string, untrustedProject?: boolean): string[] {
  return [
    "--cwd",
    cwd,
    "--no-session",
    ...(untrustedProject === true ? ["--untrusted-project"] : []),
    ...(model ? ["--model", model] : []),
  ];
}

/**
 * Argv for `omp login <providerId>` in a PTY (issue #1197). Providers whose
 * auth rule declares `login-warning` prompt "type yes to accept the risk"
 * before any auth URL, which omp's rpc `login` handler rejects outright, so
 * the sign-in only completes interactively. No `--cwd`/`--no-session`: login
 * touches no session, and no model — login runs no turn, so the dev/test spawn
 * gate's model selector deliberately does not reach this child.
 */
export function ompLoginArgs(providerId: string): string[] {
  return ["login", providerId];
}

/**
 * `omp login <providerId>` in a terminal (issue #1197): the interactive
 * sign-in for risk-warning providers RPC cannot drive. The user answers omp's
 * own risk prompt and pastes any code in the PTY; omp opens the browser
 * itself. Same env treatment as `spawnOmpTui` (ompChildEnv + XTERM_ENV).
 */
export function spawnOmpLogin(opts: {
  id: string;
  cwd: string;
  ompPath: string;
  providerId: string;
  cols: number;
  rows: number;
}): PtyHandle {
  const cmd = withFdSweep(opts.ompPath, ompLoginArgs(opts.providerId));
  const proc = pty.spawn(cmd.file, cmd.args, {
    name: "xterm-256color",
    cols: opts.cols,
    rows: opts.rows,
    cwd: opts.cwd,
    env: Object.assign(ompChildEnv(opts.ompPath), XTERM_ENV),
    encoding: null, // raw Buffers, same as spawnOmp
  });
  return adapt(opts.id, proc);
}

/**
 * A throwaway omp TUI in the tab's console drawer (issue #243). Some omp flows
 * — `/mcp reauth` and friends — are refused outside the TUI client, so omp-ui
 * hands the errand to a real TUI instead of re-implementing MCP OAuth.
 */
export function spawnOmpTui(opts: {
  id: string;
  cwd: string;
  ompPath: string;
  cols: number;
  rows: number;
  /** Dev/test spawn gate selector; see `ompTuiArgs`. */
  model?: string;
  /** Provider-credential overlay merged onto the sanitized omp child env (finding 9). */
  providerEnv?: NodeJS.ProcessEnv;
  /** True passes `--untrusted-project` and starts omp in the home directory (#1926). */
  untrustedProject?: boolean;
}): PtyHandle {
  const cmd = withFdSweep(opts.ompPath, ompTuiArgs(opts.cwd, opts.model, opts.untrustedProject));
  const proc = pty.spawn(cmd.file, cmd.args, {
    name: "xterm-256color",
    cols: opts.cols,
    rows: opts.rows,
    cwd: opts.untrustedProject === true ? os.homedir() : opts.cwd,
    env: addChildEnv(ompChildEnv(opts.ompPath), XTERM_ENV, opts.providerEnv),
    encoding: null, // raw Buffers, same as spawnOmp
  });
  return adapt(opts.id, proc);
}
