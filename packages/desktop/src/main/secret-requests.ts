import * as crypto from "node:crypto";
import {
  detectCredentialPersistWarning,
  type SecretExecToolArgs,
  type SecretHttpToolArgs,
  type SecretRequestDecision,
  type SecretRequestPrompt,
} from "@omp-ui/core";
import type { CardOutcome } from "./card-request-gate";
import type { HostCallControl } from "./host-bridge";
import {
  formatSecretExecOutcome,
  resolveSecretExecCwd,
  runSecretExec,
  type SecretExecOptions,
  type SecretExecOutcome,
} from "./secret-exec";
import {
  formatSecretHttpOutcome,
  runSecretHttp,
  type SecretHttpOptions,
  type SecretHttpOutcome,
} from "./secret-http";
import type { SessionSecretStore } from "./session-secret-store";

const WATCHDOG_HEADROOM_MS = 15_000;

export interface SecretRequestServiceDeps {
  /** Returns null when `tabId` is eligible to request session secrets, else refusal reason. */
  eligibility(tabId: string): string | null;
  /** Active working directory for `tabId`, or null when unknown. */
  sessionCwd(tabId: string): string | null;
  store: SessionSecretStore;
  ask(tabId: string, prompt: SecretRequestPrompt, signal: AbortSignal): Promise<CardOutcome<SecretRequestDecision>>;
  broadcast(): Promise<void>;
  execRunner?: (args: SecretExecToolArgs, secretBuf: Buffer, opts: SecretExecOptions) => Promise<SecretExecOutcome>;
  httpRunner?: (args: SecretHttpToolArgs, secretBuf: Buffer, opts: SecretHttpOptions) => Promise<SecretHttpOutcome>;
  now?: () => Date;
}

export type SecretToolResult = { ok: true; text: string } | { ok: false; error: string };

/**
 * Orchestrates card-gated `omp-ui_secret_exec` and `omp-ui_secret_http` host
 * tool calls (ADR-0105), mirroring `FleetGrantRaiseRequests`.
 */
export class SecretRequestService {
  private readonly execRunner: NonNullable<SecretRequestServiceDeps["execRunner"]>;
  private readonly httpRunner: NonNullable<SecretRequestServiceDeps["httpRunner"]>;
  private readonly now: () => Date;

  constructor(private readonly deps: SecretRequestServiceDeps) {
    this.execRunner = deps.execRunner ?? runSecretExec;
    this.httpRunner = deps.httpRunner ?? runSecretHttp;
    this.now = deps.now ?? (() => new Date());
  }

  async exec(tabId: string, args: SecretExecToolArgs, control: HostCallControl): Promise<SecretToolResult> {
    const denied = this.deps.eligibility(tabId);
    if (denied !== null) return { ok: false, error: denied };

    const sessionCwd = this.deps.sessionCwd(tabId);
    if (sessionCwd === null) {
      return { ok: false, error: "session working directory is unavailable" };
    }
    const resolvedCwd = resolveSecretExecCwd(sessionCwd, args.cwd);
    if (!resolvedCwd.ok) return resolvedCwd;

    const held = this.deps.store.peek(tabId, args.name);
    // Fast path only for exec-created (unpinned) secrets: an origin-pinned secret
    // falls through to the held card so the argv is always shown before use.
    if (held !== null && held.alwaysUse && held.pinnedOrigin === null) {
      const acquired = this.deps.store.get(tabId, args.name);
      if (acquired === null) {
        return { ok: false, error: `secret "${args.name}" was revoked before execution` };
      }
      void this.deps.broadcast();
      try {
        control.rearmWatchdog(args.timeoutMs + WATCHDOG_HEADROOM_MS);
        const outcome = await this.execRunner(args, acquired.value, { sessionCwd, signal: control.signal });
        return formatSecretExecOutcome(outcome);
      } finally {
        acquired.value.fill(0);
      }
    }
    const prompt: SecretRequestPrompt = {
      promptId: crypto.randomUUID(),
      kind: "exec",
      name: args.name,
      reason: args.reason,
      held: held !== null,
      alwaysUse: held?.alwaysUse ?? false,
      pinnedOrigin: held?.pinnedOrigin ?? null,
      argv: args.argv,
      cwd: resolvedCwd.cwd,
      deliver: args.deliver,
      persistsWarning: detectCredentialPersistWarning(args.argv),
      requestedAt: this.now().toISOString(),
    };

    const acquired = await this.awaitCardAndAcquire(tabId, prompt, null, control);
    if (!acquired.ok) return acquired;

    try {
      control.rearmWatchdog(args.timeoutMs + WATCHDOG_HEADROOM_MS);
      const outcome = await this.execRunner(args, acquired.buf, {
        sessionCwd,
        signal: control.signal,
      });
      return formatSecretExecOutcome(outcome);
    } finally {
      acquired.buf.fill(0);
    }
  }

  async http(tabId: string, args: SecretHttpToolArgs, control: HostCallControl): Promise<SecretToolResult> {
    const denied = this.deps.eligibility(tabId);
    if (denied !== null) return { ok: false, error: denied };

    const held = this.deps.store.peek(tabId, args.name);
    if (held !== null && held.pinnedOrigin !== null && held.pinnedOrigin !== args.origin) {
      return {
        ok: false,
        error: `secret "${args.name}" is pinned to ${held.pinnedOrigin} and cannot be sent to ${args.origin}; use a distinct secret name for this origin`,
      };
    }

    // Fast path: held secret kept for the session (alwaysUse) and pinned to this origin.
    if (held !== null && held.pinnedOrigin !== null && held.pinnedOrigin === args.origin && held.alwaysUse) {
      const acquired = this.deps.store.get(tabId, args.name);
      if (acquired === null) {
        return { ok: false, error: `secret "${args.name}" was revoked before execution` };
      }
      void this.deps.broadcast();
      try {
        control.rearmWatchdog(args.timeoutMs + WATCHDOG_HEADROOM_MS);
        const outcome = await this.httpRunner(args, acquired.value, { signal: control.signal });
        return formatSecretHttpOutcome(outcome);
      } finally {
        acquired.value.fill(0);
      }
    }

    const parsed = new URL(args.url);
    const prompt: SecretRequestPrompt = {
      promptId: crypto.randomUUID(),
      kind: "http",
      name: args.name,
      reason: args.reason,
      held: held !== null,
      alwaysUse: held?.alwaysUse ?? false,
      pinnedOrigin: held?.pinnedOrigin ?? null,
      method: args.method,
      origin: args.origin,
      pathAndQuery: `${parsed.pathname}${parsed.search}`,
      injectHeader: args.inject.header,
      injectPrefix: args.inject.prefix,
      hasBody: args.body !== null,
      requestedAt: this.now().toISOString(),
    };

    const acquired = await this.awaitCardAndAcquire(tabId, prompt, args.origin, control);
    if (!acquired.ok) return acquired;

    try {
      control.rearmWatchdog(args.timeoutMs + WATCHDOG_HEADROOM_MS);
      const outcome = await this.httpRunner(args, acquired.buf, { signal: control.signal });
      return formatSecretHttpOutcome(outcome);
    } finally {
      acquired.buf.fill(0);
    }
  }

  private async awaitCardAndAcquire(
    tabId: string,
    prompt: SecretRequestPrompt,
    httpOrigin: string | null,
    control: HostCallControl,
  ): Promise<{ ok: true; buf: Buffer } | { ok: false; error: string }> {
    control.suspendWatchdog();
    const outcome = await this.deps.ask(tabId, prompt, control.signal);
    if (outcome === "cancelled") {
      return { ok: false, error: "the secret request was cancelled" };
    }
    if ("kind" in outcome && outcome.kind === "refused") {
      return { ok: false, error: outcome.reason };
    }
    if ("kind" in outcome && outcome.kind === "deny") {
      return { ok: false, error: "the user declined the secret request" };
    }

    if (outcome.kind === "allow-new") {
      if (outcome.secret.length === 0) {
        return { ok: false, error: "secret value must not be empty" };
      }
      if (outcome.keep) {
        const stored = this.deps.store.set(tabId, prompt.name, outcome.secret, {
          pinnedOrigin: httpOrigin,
          alwaysUse: true,
          now: this.now(),
        });
        if (!stored.ok) return { ok: false, error: stored.reason };
        const acquired = this.deps.store.get(tabId, prompt.name);
        if (acquired === null) {
          return { ok: false, error: `secret "${prompt.name}" was revoked before execution` };
        }
        void this.deps.broadcast();
        return { ok: true, buf: acquired.value };
      }
      return { ok: true, buf: Buffer.from(outcome.secret, "utf8") };
    }

    // allow-held: re-fetch right after Allow in case the user revoked while the card was open.
    const acquired = this.deps.store.get(tabId, prompt.name);
    if (acquired === null) {
      return { ok: false, error: `secret "${prompt.name}" was revoked before execution` };
    }
    if (httpOrigin !== null) {
      if (acquired.pinnedOrigin !== null && acquired.pinnedOrigin !== httpOrigin) {
        acquired.value.fill(0);
        return {
          ok: false,
          error: `secret "${prompt.name}" is pinned to ${acquired.pinnedOrigin} and cannot be sent to ${httpOrigin}; use a distinct secret name for this origin`,
        };
      }
      this.deps.store.updateOriginPolicy(tabId, prompt.name, httpOrigin);
    }
    void this.deps.broadcast();
    return { ok: true, buf: acquired.value };
  }
}
