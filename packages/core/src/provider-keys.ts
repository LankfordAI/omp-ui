import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { withoutAppImageRuntime } from "./appimage-env";
import { writeTextAtomic } from "./atomic-write";
import { withoutAgentEnv } from "./child-env";
import { PROVIDER_ENV_NAMES, PROVIDER_KEY_SPECS } from "./provider-catalog";
import type { ProviderKeyStatus, ProviderKeySource } from "./types";

/**
 * Provider credentials omp-ui supplies to every omp it launches.
 *
 * The problem this solves: omp authenticates from environment variables, and a
 * GUI launched from a .desktop entry, an AppImage, or a dock icon inherits the
 * session-manager environment — never `~/.zshrc`. omp then sees no keys and its
 * catalog collapses to whatever needs none (issue: only the local `vllm`
 * provider appeared in the model picker, because `OPENROUTER_API_KEY` was
 * exported in the user's shell rc and nowhere the GUI could see it).
 *
 * Three sources are consulted, highest priority first:
 *
 * 1. **stored** — typed into the providers settings page, encrypted at rest by
 *    the injected {@link KeyCipher} (Electron's safeStorage in the app). An
 *    explicit in-app value outranks the ambient environment: otherwise typing a
 *    key would silently do nothing whenever a stale variable was inherited.
 * 2. **environment** — genuinely inherited, i.e. omp-ui was launched from a
 *    terminal that had the key. Snapshotted at construction, before the first
 *    apply, so it stays reportable after stored values are installed.
 * 3. **login-shell** — captured by asking the user's own login shell to print
 *    the variables it exports. This is what repairs the .desktop launch with no
 *    user action at all.
 *
 * Model-calling omp launches receive resolved provider values via explicit
 * per-spawn overlays, not by writing into the owner's `process.env`.
 *
 * Project `.env` / `.env.local` files are read for **reporting only**. omp
 * loads those itself (verified against v17.1.8: a key in the project `.env`
 * yields the full catalog), so injecting them here would duplicate omp's own
 * loader and its precedence rules. The providers page still surfaces them so a
 * key that is already working is never labelled "not set".
 */

/** Encrypts stored key material. Electron's safeStorage in the desktop app. */
export interface KeyCipher {
  /** False when the platform offers no encryption; writes are then refused. */
  readonly available: boolean;
  /** Backend label for display (e.g. `gnome_libsecret`, `basic_text`). */
  readonly backend: string;
  encrypt(plain: string): Buffer;
  decrypt(blob: Buffer): string;
}

/** On-disk shape. Values are base64 of the cipher's blob, never plaintext. */
interface KeyFile {
  schemaVersion: 1;
  /** Keyed by environment variable name. */
  keys: Record<string, string>;
}

/** Longest credential accepted — well past any real token, short of a paste accident. */
const MAX_KEY_BYTES = 8192;

/** How long the login shell gets to print its exports before we give up. */
const SHELL_CAPTURE_TIMEOUT_MS = 5_000;

/** The dotenv files omp itself loads from a project, in omp's own order. */
const DOTENV_FILES = [".env", ".env.local"] as const;

/**
 * Rejects anything that cannot be an API credential. Surrounding whitespace is
 * a normal paste artifact and is trimmed, but *interior* whitespace is not:
 * every credential in the catalog is an opaque token with none, so a value
 * containing any is a mis-paste — a whole `export NAME=value` line, a shell
 * snippet, a PEM — and is refused with a message instead of being stored as a
 * credential that could never work.
 */
function validateKey(value: string): string {
  const trimmed = value.trim();
  if (trimmed === "") throw new Error("key is empty");
  if (trimmed.includes("\0")) throw new Error("key must not contain null bytes");
  if (/\s/.test(trimmed)) {
    throw new Error("key must be a single token — paste only the key itself, not a whole line");
  }
  if (Buffer.byteLength(trimmed, "utf8") > MAX_KEY_BYTES) {
    throw new Error(`key is longer than ${MAX_KEY_BYTES} bytes`);
  }
  return trimmed;
}

/** Only variables this feature knows about may be written or injected into omp spawns. */
function knownEnvName(name: string): boolean {
  return PROVIDER_ENV_NAMES.includes(name);
}

/** Sealed agent-only alias names (stored encrypted in owner key file, NEVER injected into omp spawn env). */
export function isAgentSealedAlias(name: string): boolean {
  return /^OMP_UI_AGENT_(?:MCP|MODEL)_[A-Z0-9_]{1,48}$/.test(name);
}

/**
 * Last four characters behind a fixed-width mask. The renderer never receives
 * key material, so this is all a status row can show; a value too short to
 * mask meaningfully shows none of itself.
 */
export function maskKey(value: string): string {
  const tail = value.length >= 12 ? value.slice(-4) : "";
  return tail === "" ? "••••" : `••••${tail}`;
}

/** Minimal `KEY=value` reader for the report-only dotenv scan. */
function parseDotenv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const name = line.slice(0, eq).replace(/^export[ \t]+/, "").trim();
    if (!knownEnvName(name)) continue;
    let value = line.slice(eq + 1).trim();
    const quote = value[0];
    if ((quote === '"' || quote === "'" || quote === "`") && value.endsWith(quote) && value.length > 1) {
      value = value.slice(1, -1);
    }
    if (value !== "") out[name] = value;
  }
  return out;
}

/** Provider variables set by a project's dotenv files. Never throws. */
export function readDotenvKeys(projectCwd: string | null): Record<string, string> {
  if (projectCwd === null) return {};
  const found: Record<string, string> = {};
  for (const name of DOTENV_FILES) {
    try {
      Object.assign(found, parseDotenv(fs.readFileSync(path.join(projectCwd, name), "utf8")));
    } catch {
      // Absent or unreadable: this scan is a courtesy, not a requirement.
    }
  }
  return found;
}

export type ShellCaptureFn = (script: string, shell: string) => Promise<string>;

function defaultShellCapture(script: string, shell: string): Promise<string> {
  return new Promise((resolve) => {
    let out = "";
    let child;
    try {
      // `-i` matters: interactive is the only mode that sources ~/.zshrc or the
      // interactive half of ~/.bashrc, which is where users actually export
      // keys. `-l` adds the profile files. Verified: `-lc` alone sees nothing.
      child = spawn(shell, ["-ilc", script], {
        stdio: ["ignore", "pipe", "ignore"],
        env: withoutAgentEnv(withoutAppImageRuntime()),
      });
    } catch {
      resolve("");
      return;
    }
    const timer = setTimeout(() => child.kill("SIGKILL"), SHELL_CAPTURE_TIMEOUT_MS);
    child.stdout.on("data", (chunk: Buffer) => {
      out += chunk.toString("utf8");
    });
    child.on("error", () => {
      clearTimeout(timer);
      resolve("");
    });
    child.on("close", () => {
      clearTimeout(timer);
      resolve(out);
    });
  });
}

/**
 * Asks the user's login shell to print the provider variables it exports.
 *
 * Only the known names are requested, one `NAME=value` line each, rather than
 * dumping the whole environment: it keeps the parse unambiguous and means an
 * unrelated variable holding a secret is never read at all. Best-effort — a
 * missing shell, an rc file that hangs, or a non-zero exit all yield `{}`.
 */
export async function captureLoginShellKeys(
  opts: { shell?: string; platform?: string; capture?: ShellCaptureFn } = {},
): Promise<Record<string, string>> {
  const platform = opts.platform ?? process.platform;
  // No login-shell rc convention on Windows; cmd.exe would just fail the flags.
  if (platform === "win32") return {};
  const shell = opts.shell ?? process.env.SHELL ?? "/bin/bash";
  const script = PROVIDER_ENV_NAMES.map(
    (name) => `printf '%s=%s\\n' ${name} "$${name}"`,
  ).join("; ");
  const raw = await (opts.capture ?? defaultShellCapture)(script, shell);
  const found: Record<string, string> = {};
  for (const line of raw.split("\n")) {
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const name = line.slice(0, eq);
    const value = line.slice(eq + 1).trim();
    if (value !== "" && knownEnvName(name)) found[name] = value;
  }
  return found;
}

export function credentialStoreUnavailableMessage(
  platform: NodeJS.Platform = process.platform,
): string {
  const alternative =
    platform === "win32"
      ? "set it in Settings → Providers or as a Windows user environment variable"
      : "export the variable from your shell instead";
  return `no OS credential store is available, so a key cannot be saved securely — ${alternative}`;
}

/**
 * The credential set omp-ui hands to omp, plus the reporting the providers page
 * renders. One instance per app, owned by MainBackend.
 */
export class ProviderKeys {
  /** Plaintext keys, keyed by env name. Never leaves the main process. */
  private stored = new Map<string, string>();
  /** Original accepted ciphertext, including entries that cannot currently be read. */
  private encrypted = new Map<string, string>();
  private shellKeys: Record<string, string> = {};
  private shellCaptured = false;
  /** The environment as inherited, captured before any value is installed. */
  private readonly baseEnv: Record<string, string>;

  constructor(
    private readonly file: string,
    private readonly cipher: KeyCipher,
    /**
     * The environment this instance reads its baseline from AND installs into.
     * One reference, so a capture that happens later cannot apply somewhere
     * other than where the baseline came from.
     */
    private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly platform: NodeJS.Platform = process.platform,
  ) {
    const snapshot: Record<string, string> = {};
    for (const name of PROVIDER_ENV_NAMES) {
      const value = env[name]?.trim();
      if (value) snapshot[name] = value;
    }
    this.baseEnv = snapshot;
    this.load();
  }

  get backend(): string {
    return this.cipher.backend;
  }

  get encryptionAvailable(): boolean {
    return this.cipher.available;
  }

  /** Retain saved entries independently of whether the current cipher can read them. */
  private load(): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(this.file, "utf8"));
    } catch {
      return;
    }
    if (parsed === null || typeof parsed !== "object" || !("keys" in parsed)) return;
    const keys = (parsed as KeyFile).keys;
    if (keys === null || typeof keys !== "object") return;
    for (const [name, blob] of Object.entries(keys)) {
      if ((!knownEnvName(name) && !isAgentSealedAlias(name)) || typeof blob !== "string") continue;
      this.encrypted.set(name, blob);
      try {
        const value = this.cipher.decrypt(Buffer.from(blob, "base64")).trim();
        if (value !== "") this.stored.set(name, value);
      } catch {
        // Retained for a later restart with a compatible credential store.
      }
    }
  }

  /** Persist a candidate without re-encrypting untouched entries. */
  private save(keys: ReadonlyMap<string, string>): void {
    const data: KeyFile = { schemaVersion: 1, keys: Object.fromEntries(keys) };
    writeTextAtomic(this.file, `${JSON.stringify(data, null, 2)}\n`, 0o600);
  }

  /**
   * One-shot login-shell capture. Awaited at boot before the first session
   * can spawn; repeated calls are no-ops so a refresh from the settings page
   * cannot pile up shell processes. The captured keys are read per-spawn
   * through `rolloutValue` — no process.env write (finding 9).
   */
  async captureLoginShell(opts?: { capture?: ShellCaptureFn }): Promise<void> {
    if (this.shellCaptured) return;
    this.shellCaptured = true;
    this.shellKeys = await captureLoginShellKeys({ ...opts, platform: this.platform });
  }

  /** Stores one credential and installs it immediately. Rejects unknown names. */
  setKey(envName: string, value: string): void {
    if (!knownEnvName(envName)) throw new Error(`unknown provider variable: ${envName}`);
    if (!this.cipher.available) {
      throw new Error(credentialStoreUnavailableMessage(this.platform));
    }
    const plain = validateKey(value);
    const blob = this.cipher.encrypt(plain).toString("base64");
    const candidate = new Map(this.encrypted);
    candidate.set(envName, blob);
    this.save(candidate);
    this.encrypted = candidate;
    this.stored.set(envName, plain);
    // No process.env write: since finding 9 the omp spawn overlay is the
    // only delivery path (ADR-0010's guarantee, now per-spawn).
  }

  /**
   * Forgets a stored credential. The value falls back to whatever the
   * environment or login shell supplies — the spawn overlay recomputes that
   * per-spawn, so no process.env mutation is needed (or made).
   */
  clearKey(envName: string): void {
    if (!knownEnvName(envName)) throw new Error(`unknown provider variable: ${envName}`);
    if (!this.encrypted.has(envName)) return;
    const candidate = new Map(this.encrypted);
    candidate.delete(envName);
    this.save(candidate);
    this.encrypted = candidate;
    this.stored.delete(envName);
  }

  /**
   * The value omp-ui injects for envName (stored, then environment, then login
   * shell), or null. Never a project dotenv value. Provider key rollout
   * (issue #905) reads it in main; it never reaches a renderer.
   */
  rolloutValue(envName: string): string | null {
    if (!knownEnvName(envName)) throw new Error(`unknown provider variable: ${envName}`);
    return this.stored.get(envName) ?? this.baseEnv[envName] ?? this.shellKeys[envName] ?? null;
  }

  /**
   * Locally seals an agent-only credential alias (`OMP_UI_AGENT_MCP_*` or `OMP_UI_AGENT_MODEL_*`)
   * in the encrypted key file without ever adding it to omp's global spawn overlay.
   */
  setAgentAlias(alias: string, value: string): void {
    if (!isAgentSealedAlias(alias)) throw new Error(`invalid agent alias: ${alias}`);
    if (!this.cipher.available) throw new Error(credentialStoreUnavailableMessage(this.platform));
    const plain = validateKey(value);
    const blob = this.cipher.encrypt(plain).toString("base64");
    const candidate = new Map(this.encrypted);
    candidate.set(alias, blob);
    this.save(candidate);
    this.encrypted = candidate;
    this.stored.set(alias, plain);
  }

  /** Removes a sealed agent-only alias from the encrypted key file. */
  clearAgentAlias(alias: string): void {
    if (!isAgentSealedAlias(alias)) throw new Error(`invalid agent alias: ${alias}`);
    if (!this.encrypted.has(alias)) return;
    const candidate = new Map(this.encrypted);
    candidate.delete(alias);
    this.save(candidate);
    this.encrypted = candidate;
    this.stored.delete(alias);
  }

  /**
   * Returns ONLY a credential explicitly sealed and stored in this owner's
   * encrypted key file (never inherited process.env or login-shell captures).
   * Supports standard provider keys and local agent-only sealed aliases.
   */
  storedValue(envName: string): string | null {
    if (!knownEnvName(envName) && !isAgentSealedAlias(envName)) return null;
    return this.stored.get(envName) ?? null;
  }

  /** Returns the known provider & agent-sealed env names currently present in the sealed store. */
  storedEnvNames(): string[] {
    return [...this.stored.keys()];
  }

  /** Where a variable's effective value comes from, in injection order. */
  private sourceOf(envName: string, dotenv: Record<string, string>): ProviderKeySource {
    if (this.stored.has(envName)) return "stored";
    if (this.baseEnv[envName] !== undefined) return "environment";
    if (this.shellKeys[envName] !== undefined) return "login-shell";
    if (dotenv[envName] !== undefined) return "dotenv";
    return "none";
  }

  private valueOf(envName: string, dotenv: Record<string, string>): string | undefined {
    return (
      this.stored.get(envName) ??
      this.baseEnv[envName] ??
      this.shellKeys[envName] ??
      dotenv[envName]
    );
  }

  /**
   * Whether any model-group provider has an effective credential. A session is
   * doomed without one — search-only keys (Exa, Brave, …) cannot run a model —
   * so this gates session spawn. `dotenv` counts, because omp loads project
   * `.env` files itself and would see the key at spawn.
   */
  hasModelProvider(projectCwd: string | null): boolean {
    return this.statuses(projectCwd).some((s) => s.group === "models" && s.source !== "none");
  }

  /** Non-secret list of model provider IDs currently configured on this host (stored, env, login-shell, or dotenv). */
  configuredProviderIds(projectCwd: string | null = null): string[] {
    return this.statuses(projectCwd)
      .filter((s) => s.group === "models" && s.source !== "none")
      .map((s) => s.id);
  }
  /**
   * One row per catalogued provider for the settings page. Key material is
   * masked here, at the process boundary — the renderer never sees a full
   * credential, only its tail.
   */
  statuses(projectCwd: string | null): ProviderKeyStatus[] {
    const dotenv = readDotenvKeys(projectCwd);
    return PROVIDER_KEY_SPECS.map((spec) => {
      const names = [spec.env, ...(spec.alsoRead ?? [])];
      // The primary variable decides the row; an alternate only counts when the
      // primary is unset, mirroring how omp falls back between them.
      const active = names.find((name) => this.sourceOf(name, dotenv) !== "none") ?? spec.env;
      const value = this.valueOf(active, dotenv);
      return {
        id: spec.id,
        label: spec.label,
        group: spec.group,
        env: spec.env,
        activeEnv: active,
        source: this.sourceOf(active, dotenv),
        masked: value === undefined ? null : maskKey(value),
        unreadableStoredEnvs: names.filter(
          (name) => this.encrypted.has(name) && !this.stored.has(name),
        ),
        hint: spec.hint ?? null,
        sunsetAt: spec.sunsetAt ?? null,
        /**
         * A stored value shadows the ambient one; the page says so rather than
         * leaving the user to wonder why their shell export stopped mattering.
         */
        shadowsEnvironment:
          this.stored.has(active) &&
          (this.baseEnv[active] !== undefined || this.shellKeys[active] !== undefined),
      };
    });
  }
}
