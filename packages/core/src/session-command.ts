import { compareVersions, parseSemver } from "./semver";

/** Fixed admission floor for OMP 19.9.2 RPC commands and paging protocols. */
export const RPC_1992_MIN_OMP = "19.9.2";

export function supportsRpc1992(version: string | null | undefined): boolean {
  if (typeof version !== "string" || version.trim() === "") return false;
  if (parseSemver(version) === null) return false;
  return compareVersions(version, RPC_1992_MIN_OMP) >= 0;
}

export interface SessionCommandDescriptor {
  lateAck: boolean;
  /**
   * omp dispatches the command outside its serial chain (rpc-mode
   * BACKGROUND_COMMANDS): silence while it runs proves nothing, and its
   * completion proves nothing about commands sent before it.
   */
  offChain?: true;
}

/** One policy owner for every renderer-issued rpc session command. */
export const SESSION_COMMANDS = {
  prompt: { lateAck: false },
  abort: { lateAck: true },
  abort_and_prompt: { lateAck: true },
  abort_and_restore_queue: { lateAck: true },
  // omp 19.1 remote host controls (issue #1272, docs/rpc.md v19.1.0): both are
  // dispatched in the background behind earlier user input, so their ack can
  // beat the strict budget — the `handoff` policy, and like it never offChain.
  abort_and_deliver_queue: { lateAck: true },
  resume: { lateAck: true },
  remove_queued_message: { lateAck: false },
  promote_queued_message: { lateAck: false },
  compact: { lateAck: true },
  // omp 19.3's clear_context (docs/rpc.md): reset the model's working context
  // in place — session id, title and transcript kept. Serial-chain like the
  // other session-change verbs, so its ack can be late behind a streaming
  // turn (omp answers session_busy when it refuses outright).
  clear_context: { lateAck: true },
  handoff: { lateAck: true },
  export_html: { lateAck: true },
  login: { lateAck: true },
  new_session: { lateAck: true },
  switch_session: { lateAck: true },
  branch: { lateAck: true },
  fork: { lateAck: true },
  set_model: { lateAck: true },
  cycle_model: { lateAck: true },
  get_available_models: { lateAck: true },
  bash: { lateAck: true, offChain: true },
  abort_bash: { lateAck: false },
  predict_word: { lateAck: true, offChain: true },
  predict_word_feedback: { lateAck: false },
  get_state: { lateAck: false },
  get_messages: { lateAck: false },
  get_messages_page: { lateAck: false },
  get_entries: { lateAck: false },
  get_local_files: { lateAck: false },
  resolve_local_file: { lateAck: false },
  get_forge_items: { lateAck: true, offChain: true },
  set_paused: { lateAck: false, offChain: true },
  set_sleep_prevention: { lateAck: false },
  get_tree: { lateAck: false },
  get_available_commands: { lateAck: false },
  get_session_stats: { lateAck: false },
  get_subagents: { lateAck: false },
  get_subagent_messages: { lateAck: false },
  set_subagent_subscription: { lateAck: false },
  cancel_subagent: { lateAck: true },
  steer_subagent: { lateAck: true },
  set_thinking_level: { lateAck: false },
  set_steering_mode: { lateAck: false },
  set_follow_up_mode: { lateAck: false },
  set_interrupt_mode: { lateAck: false },
  set_auto_compaction: { lateAck: false },
  set_auto_retry: { lateAck: false },
  set_fast_mode: { lateAck: false },
  set_slow_mode: { lateAck: false },
  abort_retry: { lateAck: false },
  set_session_name: { lateAck: false },
  set_todos: { lateAck: false },
  goal: { lateAck: false },
  // Live voice (issue #778, ADR-0071): the renderer owns the WebRTC peer and
  // omp signals the call; omp-ui sends these three verbs. live_connect IS in
  // omp's off-chain set (verified on the 18.14.0 binary: bash/predict_word/
  // live_start/live_connect/btw_cancel/abort_branch_summary) — silence while
  // it connects proves nothing. live_stop and live_mute are NOT listed, so
  // they queue on the serial chain.
  live_start: { lateAck: false, offChain: true },
  live_connect: { lateAck: false, offChain: true },
  live_stop: { lateAck: false },
  live_mute: { lateAck: false },
  // `btw` is NOT in omp's off-chain set (re-verified on the 18.14.0 binary:
  // bash/predict_word/live_start/live_connect/btw_cancel/abort_branch_summary):
  // it queues on the serial chain, so its ack can beat the ordinary budget
  // behind a model turn.
  btw: { lateAck: true },
  btw_cancel: { lateAck: false, offChain: true },
  get_btw_history: { lateAck: true },
} as const satisfies Record<string, SessionCommandDescriptor>;

export type SessionCommandType = keyof typeof SESSION_COMMANDS;
export type SessionCommand = { type: SessionCommandType } & Record<string, unknown>;

export function sessionCommandHasLateAck(type: SessionCommandType): boolean {
  return SESSION_COMMANDS[type].lateAck;
}

export function sessionCommandIsOffChain(type: string): boolean {
  return (
    Object.hasOwn(SESSION_COMMANDS, type) &&
    (SESSION_COMMANDS[type as SessionCommandType] as SessionCommandDescriptor).offChain === true
  );
}
