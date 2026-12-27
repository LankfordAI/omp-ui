/**
 * Atomic 0600 JSON persistence for native share links and guests (`native-shares.json`).
 *
 * Zero plaintext secrets on disk: only SHA-256 hex digests of invite secrets
 * and guest tokens are stored. Copyable `#secret` URLs live in memory only.
 */

import * as fs from "node:fs";
import { writeTextAtomic } from "@omp-ui/core";
import {
  parseGuestDisplayName,
  parseShareLabel,
  parseShareMaxUses,
  type NativeShareRole,
  type NativeShareScopeKind,
} from "@omp-ui/core/native-share";

export interface PersistedNativeShareLink {
  shareId: string;
  scopeKind?: NativeShareScopeKind;
  tabId: string;
  projectCwd?: string;
  instanceId?: string | null;
  projectName?: string;
  role: NativeShareRole;
  label: string;
  /** 64-char lowercase SHA-256 hex digest of the invite secret. */
  secretHashHex: string;
  maxUses: number | null;
  usesCount: number;
  createdAtMs: number;
  expiresAtMs: number;
}

export interface PersistedNativeShareGuest {
  guestId: string;
  shareId: string | null;
  scopeKind?: NativeShareScopeKind;
  tabId: string;
  projectCwd?: string;
  instanceId?: string | null;
  projectName?: string;
  role: NativeShareRole;
  displayName: string;
  hostLabel: string;
  /** 64-char lowercase SHA-256 hex digest of the guest cookie token. */
  tokenHashHex: string;
  joinedAtMs: number;
  expiresAtMs: number;
}

export interface NativeSharesFile {
  schemaVersion: 1 | 2;
  links: PersistedNativeShareLink[];
  guests: PersistedNativeShareGuest[];
}

const HEX_64_RE = /^[0-9a-f]{64}$/;

function isValidRole(value: unknown): value is NativeShareRole {
  return value === "viewer" || value === "participant";
}

function isNonEmptyId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 128;
}

function isFiniteTime(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function parsePersistedLink(raw: unknown, nowMs: number): PersistedNativeShareLink | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const scopeKind: NativeShareScopeKind =
    r.scopeKind === "project" ? "project" : r.scopeKind === undefined || r.scopeKind === "tab" ? "tab" : (null as never);
  if (scopeKind !== "tab" && scopeKind !== "project") return null;
  if (!isNonEmptyId(r.shareId)) return null;
  let tabId: string;
  let projectCwd: string | undefined;
  let instanceId: string | null | undefined;
  let projectName: string | undefined;
  if (scopeKind === "tab") {
    if (!isNonEmptyId(r.tabId)) return null;
    tabId = r.tabId;
  } else {
    if (typeof r.projectCwd !== "string" || r.projectCwd.length === 0) return null;
    projectCwd = r.projectCwd;
    instanceId = typeof r.instanceId === "string" && r.instanceId.length > 0 ? r.instanceId : null;
    projectName = typeof r.projectName === "string" ? r.projectName : undefined;
    tabId = typeof r.tabId === "string" ? r.tabId : "";
  }
  if (!isValidRole(r.role)) return null;
  const label = parseShareLabel(r.label);
  if (label === null) return null;
  if (typeof r.secretHashHex !== "string" || !HEX_64_RE.test(r.secretHashHex)) return null;
  const maxUses = parseShareMaxUses(r.maxUses);
  if (maxUses === "invalid") return null;
  if (typeof r.usesCount !== "number" || !Number.isInteger(r.usesCount) || r.usesCount < 0) {
    return null;
  }
  if (!isFiniteTime(r.createdAtMs) || !isFiniteTime(r.expiresAtMs)) return null;
  if (r.expiresAtMs <= nowMs) return null;
  return {
    shareId: r.shareId,
    scopeKind,
    tabId,
    ...(projectCwd !== undefined ? { projectCwd, instanceId: instanceId ?? null } : {}),
    ...(projectName !== undefined ? { projectName } : {}),
    role: r.role,
    label,
    secretHashHex: r.secretHashHex,
    maxUses,
    usesCount: r.usesCount,
    createdAtMs: r.createdAtMs,
    expiresAtMs: r.expiresAtMs,
  };
}

function parsePersistedGuest(raw: unknown, nowMs: number): PersistedNativeShareGuest | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const scopeKind: NativeShareScopeKind =
    r.scopeKind === "project" ? "project" : r.scopeKind === undefined || r.scopeKind === "tab" ? "tab" : (null as never);
  if (scopeKind !== "tab" && scopeKind !== "project") return null;
  if (!isNonEmptyId(r.guestId)) return null;
  let tabId: string;
  let projectCwd: string | undefined;
  let instanceId: string | null | undefined;
  let projectName: string | undefined;
  if (scopeKind === "tab") {
    if (!isNonEmptyId(r.tabId)) return null;
    tabId = r.tabId;
  } else {
    if (typeof r.projectCwd !== "string" || r.projectCwd.length === 0) return null;
    projectCwd = r.projectCwd;
    instanceId = typeof r.instanceId === "string" && r.instanceId.length > 0 ? r.instanceId : null;
    projectName = typeof r.projectName === "string" ? r.projectName : undefined;
    tabId = typeof r.tabId === "string" ? r.tabId : "";
  }
  let shareId: string | null = null;
  if (r.shareId !== null && r.shareId !== undefined) {
    if (!isNonEmptyId(r.shareId)) return null;
    shareId = r.shareId;
  }
  if (!isValidRole(r.role)) return null;
  const displayName = parseGuestDisplayName(r.displayName);
  if (displayName === null) return null;
  if (typeof r.hostLabel !== "string" || r.hostLabel.length > 256) return null;
  if (typeof r.tokenHashHex !== "string" || !HEX_64_RE.test(r.tokenHashHex)) return null;
  if (!isFiniteTime(r.joinedAtMs) || !isFiniteTime(r.expiresAtMs)) return null;
  if (r.expiresAtMs <= nowMs) return null;
  return {
    guestId: r.guestId,
    shareId,
    scopeKind,
    tabId,
    ...(projectCwd !== undefined ? { projectCwd, instanceId: instanceId ?? null } : {}),
    ...(projectName !== undefined ? { projectName } : {}),
    role: r.role,
    displayName,
    hostLabel: r.hostLabel,
    tokenHashHex: r.tokenHashHex,
    joinedAtMs: r.joinedAtMs,
    expiresAtMs: r.expiresAtMs,
  };
}

export interface LoadNativeSharesResult {
  data: NativeSharesFile;
  /** Non-null when the file existed but could not be read or parsed cleanly. */
  error: string | null;
  /** Distinguishes transient/permission read failures from corrupt/unparseable content. */
  errorKind: "read" | "corrupt" | null;
}

export function loadNativeShares(file: string, nowMs: number = Date.now()): LoadNativeSharesResult {
  const empty: NativeSharesFile = { schemaVersion: 2, links: [], guests: [] };
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === "ENOENT") return { data: empty, error: null, errorKind: null };
    return {
      data: empty,
      error: err instanceof Error ? err.message : String(err),
      errorKind: "read",
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    return {
      data: empty,
      error: err instanceof Error ? err.message : String(err),
      errorKind: "corrupt",
    };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { data: empty, error: "Invalid native-shares.json root shape", errorKind: "corrupt" };
  }
  const raw = parsed as Partial<NativeSharesFile>;
  if (raw.schemaVersion !== 1 && raw.schemaVersion !== 2) {
    return {
      data: empty,
      error: `Unsupported native-shares.json schemaVersion: ${String(raw.schemaVersion)}`,
      errorKind: "corrupt",
    };
  }

  const links: PersistedNativeShareLink[] = [];
  const seenShareIds = new Set<string>();
  if (Array.isArray(raw.links)) {
    for (const item of raw.links) {
      const link = parsePersistedLink(item, nowMs);
      if (link === null || seenShareIds.has(link.shareId)) continue;
      seenShareIds.add(link.shareId);
      links.push(link);
    }
  }

  const guests: PersistedNativeShareGuest[] = [];
  const seenGuestIds = new Set<string>();
  const seenTokenHashes = new Set<string>();
  if (Array.isArray(raw.guests)) {
    for (const item of raw.guests) {
      const guest = parsePersistedGuest(item, nowMs);
      if (
        guest === null ||
        seenGuestIds.has(guest.guestId) ||
        seenTokenHashes.has(guest.tokenHashHex)
      ) {
        continue;
      }
      seenGuestIds.add(guest.guestId);
      seenTokenHashes.add(guest.tokenHashHex);
      guests.push(guest);
    }
  }

  return { data: { schemaVersion: 2, links, guests }, error: null, errorKind: null };
}

export function saveNativeShares(file: string, data: NativeSharesFile): void {
  writeTextAtomic(file, `${JSON.stringify(data, null, 2)}\n`, 0o600);
}
