import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn } from "node:child_process";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  ProviderOAuth,
  compareVersions,
  readInstalledOmpVersion,
  resolveOmpBinary,
  type ProviderOAuthState,
  type RpcSpawnFn,
} from "@omp-ui/core";
import { writeInertLiveModel } from "./test/live-model";

/**
 * Pins issue #1669 to the REAL `omp --mode rpc` wire: omp 19.4.10 added the
 * `google-ai-ultra` login ("Sign in with Google (AI Ultra)") and lists it
 * FIRST in `get_login_providers`, ahead of the `google` Gemini-API-key row.
 * The probe against 19.4.10 shows the roster entry carries no risk suffix,
 * so the sign-in rides the ordinary RPC flow: omp sends an `open_url`
 * (accounts.google.com consent URL plus its own instructions text), a
 * `notify` this host declines, then an `input` asking to paste the
 * authorization code or redirect URL.
 *
 * The flow runs through `ProviderOAuth` itself — the same bare child and
 * frames production uses. The host records the consent URL instead of
 * opening a browser, and the flow ends on `cancel()` at the paste-code
 * prompt: answering with a fake code would spend a real Google token
 * exchange, so no provider account is touched and nothing leaves the
 * machine beyond omp's own OAuth URL request.
 *
 * Skips without an omp binary, and per test below omp 19.4.10, where the
 * provider landed; on an older roster the row simply does not exist, so a
 * hard assertion would fail the 19.4.9 CI pin (#1675 will move it).
 */

const ompPath = resolveOmpBinary();
/** The first omp whose login roster offers google-ai-ultra. */
const GOOGLE_AI_ULTRA_MIN_OMP = "19.4.10";
const ULTRA_ID = "google-ai-ultra";

function sleep(ms: number): Promise<void> {
  // Promise.withResolvers needs ES2024; the node tsconfig lib predates it.
  // A real process is the thing waited on, so a real timer is the only clock.
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Polls a condition an OS process drives; fake timers cannot advance it. */
async function pollUntil<T>(
  probe: () => T | undefined,
  timeoutMs: number,
  what: string,
): Promise<T> {
  const start = Date.now();
  for (;;) {
    const value = probe();
    if (value !== undefined) return value;
    if (Date.now() - start > timeoutMs) throw new Error(`timeout waiting for ${what}`);
    await sleep(50);
  }
}

interface Scope {
  oauth: ProviderOAuth;
  base: string;
  /** Every state main would publish to the renderer, in order. */
  states: ProviderOAuthState[];
  /** URLs ProviderOAuth handed to the host browser launcher (recorded, never opened). */
  openedUrls: string[];
}

/**
 * A real sign-in flow over one bare rpc child, exactly as MainBackend runs
 * it, with HOME/XDG redirected to a scope carrying an inert models.yml —
 * omp refuses to boot rpc-ui when no default model resolves (#1229), so the
 * roster read must not silently fall back to the static catalog.
 */
function liveScope(): Scope {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-ultra-live-"));
  const scratchDir = path.join(base, "scratch");
  fs.mkdirSync(scratchDir, { recursive: true });
  const home = path.join(base, "home");
  writeInertLiveModel(home);
  const spawnProcess: RpcSpawnFn = (bin, args, extra) => {
    const proc = spawn(bin, args, {
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...extra,
        HOME: home,
        XDG_CONFIG_HOME: path.join(home, ".config"),
        XDG_DATA_HOME: path.join(home, ".local", "share"),
      },
    });
    return {
      stdin: proc.stdin,
      stdout: proc.stdout,
      stderr: proc.stderr,
      kill: (signal) => void proc.kill(signal),
      onExit: (cb) => proc.on("exit", (code) => cb(code)),
      onSpawnError: (cb) => proc.on("error", cb),
    };
  };
  const states: ProviderOAuthState[] = [];
  const openedUrls: string[] = [];
  const oauth = new ProviderOAuth({
    getOmpPath: () => ompPath,
    scratchDir,
    spawnProcess,
    send: (state) => states.push(state),
    // Record instead of launching: the proof asserts the plumbing, a human
    // Google consent is never required.
    onOpenUrl: (url) => openedUrls.push(url),
  });
  return { oauth, base, states, openedUrls };
}

const hasBrowserUrl = (
  state: ProviderOAuthState,
): state is ProviderOAuthState & { url: string } =>
  state.phase === "browser" && typeof state.url === "string" && state.url !== "";

const isInputPrompt = (
  state: ProviderOAuthState,
): state is ProviderOAuthState & { prompt: NonNullable<ProviderOAuthState["prompt"]> } =>
  state.phase === "input" && state.prompt !== null;

let scope: Scope | null = null;
afterEach(() => {
  if (scope !== null) {
    scope.oauth.dispose();
    // rmSync retries cover the child still holding its cwd for a moment.
    fs.rmSync(scope.base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    scope = null;
  }
});

describe.skipIf(ompPath === null)("Google AI Ultra sign-in on the real runtime (#1669)", () => {
  let version: string | null = null;
  beforeAll(async () => {
    version = await readInstalledOmpVersion(ompPath!);
  });
  const skipIfOlder = (ctx: { skip: (message?: string) => void }): void => {
    if (version === null || compareVersions(version, GOOGLE_AI_ULTRA_MIN_OMP) < 0) {
      ctx.skip(`omp ${version ?? "unknown"} predates google-ai-ultra (${GOOGLE_AI_ULTRA_MIN_OMP})`);
    }
  };

  it("lists the curated Ultra row first, ahead of the Gemini API-key row, risk-free", async (ctx) => {
    skipIfOlder(ctx);
    const h = liveScope();
    scope = h;
    const rows = await h.oauth.refresh();
    const ultra = rows.find((row) => row.providerId === ULTRA_ID);
    expect(ultra, `omp ${version ?? "?"} must offer ${ULTRA_ID}`).toBeDefined();
    // Curated label wins over omp's roster name, and Ultra stays ahead of the
    // Gemini API-key row (omp 19.8.0 places Stencil first in /login, #1821).
    expect(ultra?.label).toBe("Google AI Ultra");
    const ultraIdx = rows.findIndex((row) => row.providerId === ULTRA_ID);
    const google = rows.findIndex((row) => row.providerId === "google");
    expect(ultraIdx).toBeGreaterThanOrEqual(0);
    expect(google, "the Gemini API-key row must still be listed").toBeGreaterThan(ultraIdx);
    // The probe shows no risk suffix on this roster entry: never terminal-only.
    expect(ultra).not.toHaveProperty("requiresTerminalLogin");
    expect(h.oauth.terminalLoginProviderIds()).not.toContain(ULTRA_ID);
  });

  it("drives the device sign-in over RPC: consent URL then paste-code input", async (ctx) => {
    skipIfOlder(ctx);
    const h = liveScope();
    scope = h;
    await h.oauth.refresh();
    // Unknown provider would throw here on an older binary; the gate above
    // already skipped those, so a throw now is a real regression.
    h.oauth.start(ULTRA_ID);

    // omp delivers the consent URL as an ordinary open_url with its own
    // instructions (upstream oauth/google-ai-ultra.ts loginGoogleAiUltra).
    const urlState = await pollUntil(
      () => h.states.find(hasBrowserUrl),
      60_000,
      "the Google consent URL frame",
    );
    expect(urlState.url).toContain("accounts.google.com");
    expect(urlState.instructions ?? "").toContain("Google AI Ultra");
    expect(h.openedUrls).toContain(urlState.url);

    // Then the paste-code prompt arrives as a plain input frame.
    const promptState = await pollUntil(
      () => h.states.find(isInputPrompt),
      60_000,
      "the paste-code input frame",
    );
    expect(promptState.prompt.title).toMatch(/authorization code/i);

    // Cancelling at the paste-code prompt ends the flow locally: answering
    // with a fake code would spend a real Google token-exchange request (the
    // probe showed omp replying "Google sign-in failed (400 Malformed auth
    // code.)"), so this follows provider-login-risk-live's no-network shape.
    h.oauth.cancel();
    await pollUntil(
      () => (h.states.at(-1)?.phase === "idle" ? true : undefined),
      30_000,
      "the idle state after cancel",
    );
    // No browser was ever launched by the host: only recorded, and exactly
    // the one consent URL arrived.
    expect(h.openedUrls).toHaveLength(1);
    expect(h.states.every((state) => (state.error ?? "") === "" || state.phase === "idle")).toBe(true);
  });
});
