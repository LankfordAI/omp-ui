import {
  SECRET_MAX_HELD_PER_TAB,
  type HeldSecretSummary,
} from "@omp-ui/core";

interface HeldSecretRecord {
  name: string;
  value: Buffer;
  pinnedOrigin: string | null;
  autoApproveOrigin: boolean;
  useCount: number;
  createdAt: string;
}

export interface SetSessionSecretOptions {
  pinnedOrigin?: string | null;
  autoApproveOrigin?: boolean;
  now?: Date;
}

export interface AcquiredSessionSecret {
  /** Fresh copy of the secret bytes; caller must zero via `.fill(0)` in `finally`. */
  value: Buffer;
  pinnedOrigin: string | null;
  autoApproveOrigin: boolean;
}

/**
 * RAM-only store of held session secrets partitioned strictly by owning `tabId`
 * (ADR-0105). Never persisted to disk, never shared across tabs, and every
 * removed or overwritten Buffer is zeroed in place via `.fill(0)`.
 */
export class SessionSecretStore {
  private readonly tabs = new Map<string, Map<string, HeldSecretRecord>>();

  /** Non-sensitive metadata lookup without mutating useCount or exposing bytes. */
  peek(tabId: string, name: string): HeldSecretSummary | null {
    const rec = this.tabs.get(tabId)?.get(name);
    if (rec === undefined) return null;
    return {
      name: rec.name,
      pinnedOrigin: rec.pinnedOrigin,
      autoApproveOrigin: rec.autoApproveOrigin,
      useCount: rec.useCount,
      createdAt: rec.createdAt,
    };
  }

  has(tabId: string, name: string): boolean {
    return this.tabs.get(tabId)?.has(name) ?? false;
  }

  /**
   * Stores exact UTF-8 secret bytes (never trimmed). When passed a Buffer, the
   * store takes ownership of that Buffer directly and zeroes it on revoke/clear.
   */
  set(
    tabId: string,
    name: string,
    secret: string | Buffer,
    opts?: SetSessionSecretOptions,
  ): { ok: true } | { ok: false; reason: string } {
    const buf = typeof secret === "string" ? Buffer.from(secret, "utf8") : secret;
    if (buf.length === 0) {
      return { ok: false, reason: "secret value must not be empty" };
    }
    let tabMap = this.tabs.get(tabId);
    if (tabMap === undefined) {
      tabMap = new Map();
      this.tabs.set(tabId, tabMap);
    }
    const existing = tabMap.get(name);
    if (existing === undefined && tabMap.size >= SECRET_MAX_HELD_PER_TAB) {
      if (typeof secret === "string") buf.fill(0);
      return {
        ok: false,
        reason: `session already holds the maximum of ${SECRET_MAX_HELD_PER_TAB} secrets; revoke an unused secret first`,
      };
    }
    if (existing !== undefined) {
      existing.value.fill(0);
    }
    const pinnedOrigin = opts?.pinnedOrigin ?? null;
    const autoApproveOrigin = pinnedOrigin !== null && opts?.autoApproveOrigin === true;
    tabMap.set(name, {
      name,
      value: buf,
      pinnedOrigin,
      autoApproveOrigin,
      useCount: 0,
      createdAt: (opts?.now ?? new Date()).toISOString(),
    });
    return { ok: true };
  }

  /**
   * Returns an isolated Buffer copy for a single execution and increments
   * `useCount` atomically before I/O. Caller must zero the returned Buffer.
   */
  get(tabId: string, name: string): AcquiredSessionSecret | null {
    const rec = this.tabs.get(tabId)?.get(name);
    if (rec === undefined) return null;
    rec.useCount += 1;
    return {
      value: Buffer.from(rec.value),
      pinnedOrigin: rec.pinnedOrigin,
      autoApproveOrigin: rec.autoApproveOrigin,
    };
  }

  /** Pins an unpinned held secret to `origin` and updates its per-origin auto-approve flag. */
  updateOriginPolicy(tabId: string, name: string, origin: string, autoApproveOrigin: boolean): boolean {
    const rec = this.tabs.get(tabId)?.get(name);
    if (rec === undefined) return false;
    if (rec.pinnedOrigin !== null && rec.pinnedOrigin !== origin) return false;
    rec.pinnedOrigin = origin;
    rec.autoApproveOrigin = autoApproveOrigin;
    return true;
  }

  /** Zeroes and deletes one secret for `tabId`. Returns true if it existed. */
  revoke(tabId: string, name: string): boolean {
    const tabMap = this.tabs.get(tabId);
    if (tabMap === undefined) return false;
    const rec = tabMap.get(name);
    if (rec === undefined) return false;
    rec.value.fill(0);
    tabMap.delete(name);
    if (tabMap.size === 0) this.tabs.delete(tabId);
    return true;
  }

  /** Zeroes and deletes every secret held for `tabId`. Returns the number cleared. */
  clearTab(tabId: string): number {
    const tabMap = this.tabs.get(tabId);
    if (tabMap === undefined) return 0;
    let count = 0;
    for (const rec of tabMap.values()) {
      rec.value.fill(0);
      count += 1;
    }
    tabMap.clear();
    this.tabs.delete(tabId);
    return count;
  }

  /** Zeroes and deletes every secret across all tabs (app exit). */
  disposeAll(): number {
    let count = 0;
    for (const tabMap of this.tabs.values()) {
      for (const rec of tabMap.values()) {
        rec.value.fill(0);
        count += 1;
      }
      tabMap.clear();
    }
    this.tabs.clear();
    return count;
  }

  /** Non-sensitive summaries sorted by createdAt, then name, for SessionHud. */
  summaries(tabId: string): HeldSecretSummary[] {
    const tabMap = this.tabs.get(tabId);
    if (tabMap === undefined || tabMap.size === 0) return [];
    return Array.from(tabMap.values(), (rec): HeldSecretSummary => ({
      name: rec.name,
      pinnedOrigin: rec.pinnedOrigin,
      autoApproveOrigin: rec.autoApproveOrigin,
      useCount: rec.useCount,
      createdAt: rec.createdAt,
    })).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.name.localeCompare(b.name));
  }
}
