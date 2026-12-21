import * as crypto from "node:crypto";
import * as path from "node:path";
import { utilityProcess, type UtilityProcess } from "electron";
import { FIREFOX_LIMITS } from "@omp-ui/core/firefox-companion";

export interface NativeWorkerReply {
  ok: boolean;
  body: Record<string, unknown>;
}

/**
 * Supervises the isolated `firefox-native-worker` utilityProcess.
 * Never loads `@crowecawcaw/xa11y` in the main process; bounds every call to 3 s,
 * terminates on hang/crash, and never waits for an accessibility provider on Stop.
 */
export class FirefoxNativeBridge {
  readonly #workerScript: string;
  #proc: UtilityProcess | null = null;
  readonly #pending = new Map<
    string,
    { resolve: (res: NativeWorkerReply) => void; timer: NodeJS.Timeout }
  >();

  constructor(workerScript = path.join(__dirname, "firefox-native-worker.js")) {
    this.#workerScript = workerScript;
  }

  async call(
    op: string,
    params: Record<string, unknown> = {},
    timeoutMs = FIREFOX_LIMITS.nativeTimeoutMs,
  ): Promise<NativeWorkerReply> {
    const proc = this.#ensureWorker();
    if (!proc) {
      return { ok: false, body: { error: "unsupported", message: "Native worker unavailable." } };
    }
    const id = crypto.randomUUID();
    const { promise, resolve } = Promise.withResolvers<NativeWorkerReply>();
    const timer = setTimeout(() => {
      this.#pending.delete(id);
      this.terminate("timeout");
      resolve({
        ok: false,
        body: { error: "outcome_unknown", message: "Native accessibility call timed out." },
      });
    }, timeoutMs);
    this.#pending.set(id, { resolve, timer });
    proc.postMessage({ id, op, ...params });
    return promise;
  }

  terminate(reason = "revoked"): void {
    for (const [id, pending] of this.#pending.entries()) {
      clearTimeout(pending.timer);
      pending.resolve({ ok: false, body: { error: "outcome_unknown", message: reason } });
      this.#pending.delete(id);
    }
    if (this.#proc) {
      try {
        this.#proc.kill();
      } catch {
        // ignore
      }
      this.#proc = null;
    }
  }

  #ensureWorker(): UtilityProcess | null {
    if (this.#proc) return this.#proc;
    try {
      const minimalEnv: Record<string, string> = {};
      for (const key of [
        "PATH",
        "HOME",
        "USER",
        "DISPLAY",
        "WAYLAND_DISPLAY",
        "XDG_RUNTIME_DIR",
        "DBUS_SESSION_BUS_ADDRESS",
        "SystemRoot",
        "APPDATA",
        "LOCALAPPDATA",
      ]) {
        if (process.env[key]) minimalEnv[key] = process.env[key]!;
      }
      const proc = utilityProcess.fork(this.#workerScript, [], {
        env: minimalEnv,
        stdio: "ignore",
      });
      proc.on("message", (msg: unknown) => {
        const rec = msg as { id?: string; ok?: boolean; body?: Record<string, unknown> };
        if (!rec || typeof rec.id !== "string") return;
        const pending = this.#pending.get(rec.id);
        if (!pending) return;
        clearTimeout(pending.timer);
        this.#pending.delete(rec.id);
        pending.resolve({ ok: rec.ok === true, body: rec.body ?? {} });
      });
      proc.on("exit", () => {
        if (this.#proc === proc) {
          this.#proc = null;
          this.terminate("worker_exited");
        }
      });
      this.#proc = proc;
      return proc;
    } catch {
      return null;
    }
  }
}
