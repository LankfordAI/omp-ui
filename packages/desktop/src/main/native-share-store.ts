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
import {
  isShareCapability,
  normalizeShareCapabilities,
  normalizeShareLaunchPolicy,
  normalizeShareSessionRestriction,
  type MemberCredentialType,
  type ShareCapability,
  type SharePersonStatus,
  type ShareProjectGrant,
  type ShareProjectLaunchPolicy,
  type ShareRolePreset,
  type ShareSessionGrant,
  type ShareSessionRestriction,
  type ShareSessionRestrictionEntry,
} from "@omp-ui/core/share-people";

export interface PersistedNativeShareLink {
  shareId: string;
  scopeKind?: NativeShareScopeKind;
  tabId: string;
  projectCwd?: string;
  instanceId?: string | null;
  projectName?: string;
  role: NativeShareRole;
  label: string;
  /** Host-preconfigured display name bound to this one-time link. */
  guestDisplayName?: string;
  /** 64-char lowercase SHA-256 hex digest of the invite secret. */
  secretHashHex: string;
  maxUses: number | null;
  usesCount: number;
  createdAtMs: number;
  expiresAtMs: number;
  allowStartSession?: boolean;
  allowResumeSession?: boolean;
  launchPolicy?: ShareProjectLaunchPolicy;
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
  allowStartSession?: boolean;
  allowResumeSession?: boolean;
  launchPolicy?: ShareProjectLaunchPolicy;
}

export interface PersistedMemberInvite {
  inviteId: string;
  /** 64-char lowercase SHA-256 hex digest of the invite secret. */
  secretHashHex: string;
  createdAtMs: number;
  expiresAtMs: number;
  requireApproval: boolean;
  reissueCount: number;
}

export interface PersistedMemberPasskey {
  credentialId: string;
  spkiBase64: string;
  alg: "ES256" | "EdDSA" | "RS256";
  signCount: number;
}

export interface PersistedMemberDevice {
  deviceId: string;
  label: string;
  credentialType: MemberCredentialType;
  status: "active";
  credentialEpoch: number;
  /** 64-char lowercase SHA-256 hex digest of the member session cookie token. */
  sessionTokenHashHex: string;
  passkey?: PersistedMemberPasskey;
  createdAtMs: number;
  lastSeenAtMs: number;
  userAgent: string;
  remoteAddress: string;
}

export interface PersistedSharePerson {
  personId: string;
  displayName: string;
  note: string;
  status: SharePersonStatus;
  defaultPreset: ShareRolePreset;
  expiresAtMs: number | null;
  credentialEpoch: number;
  projectGrants: ShareProjectGrant[];
  sessionGrants: ShareSessionGrant[];
  sessionRestrictions: ShareSessionRestrictionEntry[];
  activeInvite: PersistedMemberInvite | null;
  devices: PersistedMemberDevice[];
  createdAtMs: number;
  updatedAtMs: number;
}

export interface PersistedShareGroup {
  groupId: string;
  name: string;
  description: string;
  memberPersonIds: string[];
  projectGrants: ShareProjectGrant[];
  sessionGrants: ShareSessionGrant[];
  sessionRestrictions: ShareSessionRestrictionEntry[];
  createdAtMs: number;
  updatedAtMs: number;
}

export interface NativeSharesFile {
  schemaVersion: 1 | 2 | 3;
  links: PersistedNativeShareLink[];
  guests: PersistedNativeShareGuest[];
  requireApprovalByDefault?: boolean;
  people?: PersistedSharePerson[];
  groups?: PersistedShareGroup[];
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
  let parsedGuestDisplayName: string | null = null;
  if (r.guestDisplayName !== undefined) {
    parsedGuestDisplayName = parseGuestDisplayName(r.guestDisplayName);
    if (parsedGuestDisplayName === null) return null;
  }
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
    ...(parsedGuestDisplayName !== null ? { guestDisplayName: parsedGuestDisplayName } : {}),
    secretHashHex: r.secretHashHex,
    maxUses,
    usesCount: r.usesCount,
    createdAtMs: r.createdAtMs,
    expiresAtMs: r.expiresAtMs,
    ...(scopeKind === "project" && r.allowStartSession === true ? { allowStartSession: true } : {}),
    ...(scopeKind === "project" && r.allowResumeSession === true
      ? { allowResumeSession: true }
      : {}),
    ...(scopeKind === "project" && r.launchPolicy && typeof r.launchPolicy === "object"
      ? { launchPolicy: normalizeShareLaunchPolicy(r.launchPolicy as Partial<ShareProjectLaunchPolicy>) }
      : {}),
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
    ...(scopeKind === "project" && r.allowStartSession === true ? { allowStartSession: true } : {}),
    ...(scopeKind === "project" && r.allowResumeSession === true
      ? { allowResumeSession: true }
      : {}),
    ...(scopeKind === "project" && r.launchPolicy && typeof r.launchPolicy === "object"
      ? { launchPolicy: normalizeShareLaunchPolicy(r.launchPolicy as Partial<ShareProjectLaunchPolicy>) }
      : {}),
  };
}

export interface LoadNativeSharesResult {
  data: NativeSharesFile;
  /** Non-null when the file existed but could not be read or parsed cleanly. */
  error: string | null;
  /** Distinguishes transient/permission read failures from corrupt/unparseable content. */
  errorKind: "read" | "corrupt" | null;
}

function parsePersistedCapabilities(raw: unknown): ShareCapability[] | null {
  if (!Array.isArray(raw)) return null;
  const out: ShareCapability[] = [];
  for (const item of raw) {
    if (!isShareCapability(item)) return null;
    out.push(item);
  }
  return normalizeShareCapabilities(out);
}

function parsePersistedProjectGrants(raw: unknown): ShareProjectGrant[] {
  if (!Array.isArray(raw)) return [];
  const out: ShareProjectGrant[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
    const r = item as Record<string, unknown>;
    if (!isNonEmptyId(r.grantId) || typeof r.projectCwd !== "string" || r.projectCwd.length === 0) continue;
    const caps = parsePersistedCapabilities(r.capabilities);
    if (!caps || caps.length === 0) continue;
    const instanceId = typeof r.instanceId === "string" && r.instanceId.length > 0 ? r.instanceId : null;
    const projectName = typeof r.projectName === "string" ? r.projectName : undefined;
    out.push({
      grantId: r.grantId,
      projectCwd: r.projectCwd,
      instanceId,
      ...(projectName !== undefined ? { projectName } : {}),
      capabilities: caps,
      ...(r.launchPolicy && typeof r.launchPolicy === "object"
        ? { launchPolicy: normalizeShareLaunchPolicy(r.launchPolicy as Partial<ShareProjectLaunchPolicy>) }
        : {}),
    });
  }
  return out;
}

function parsePersistedSessionGrants(raw: unknown): ShareSessionGrant[] {
  if (!Array.isArray(raw)) return [];
  const out: ShareSessionGrant[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
    const r = item as Record<string, unknown>;
    if (!isNonEmptyId(r.grantId) || !isNonEmptyId(r.tabId)) continue;
    const caps = parsePersistedCapabilities(r.capabilities);
    if (!caps || caps.length === 0) continue;
    out.push({ grantId: r.grantId, tabId: r.tabId, capabilities: caps });
  }
  return out;
}

function parsePersistedRestrictions(raw: unknown): ShareSessionRestrictionEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: ShareSessionRestrictionEntry[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
    const r = item as Record<string, unknown>;
    if (!isNonEmptyId(r.restrictionId) || !isNonEmptyId(r.tabId)) continue;
    if (typeof r.restriction !== "object" || r.restriction === null || Array.isArray(r.restriction)) continue;
    const rr = r.restriction as Record<string, unknown>;
    let restriction: ShareSessionRestriction;
    if (rr.kind === "deny") {
      restriction = { kind: "deny" };
    } else if (rr.kind === "cap") {
      const caps = parsePersistedCapabilities(rr.maxCapabilities);
      if (!caps) continue;
      restriction = normalizeShareSessionRestriction({ kind: "cap", maxCapabilities: caps });
    } else {
      continue;
    }
    out.push({ restrictionId: r.restrictionId, tabId: r.tabId, restriction });
  }
  return out;
}

function parsePersistedInvite(raw: unknown, nowMs: number): PersistedMemberInvite | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (!isNonEmptyId(r.inviteId)) return null;
  if (typeof r.secretHashHex !== "string" || !HEX_64_RE.test(r.secretHashHex)) return null;
  if (!isFiniteTime(r.createdAtMs) || !isFiniteTime(r.expiresAtMs)) return null;
  if (r.expiresAtMs <= nowMs) return null;
  const requireApproval = typeof r.requireApproval === "boolean" ? r.requireApproval : false;
  const reissueCount =
    typeof r.reissueCount === "number" && Number.isInteger(r.reissueCount) && r.reissueCount >= 0
      ? r.reissueCount
      : 0;
  return {
    inviteId: r.inviteId,
    secretHashHex: r.secretHashHex,
    createdAtMs: r.createdAtMs,
    expiresAtMs: r.expiresAtMs,
    requireApproval,
    reissueCount,
  };
}

function parsePersistedDevice(raw: unknown): PersistedMemberDevice | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  // Drop pending_approval devices on load; only active devices persist across restarts.
  if (r.status !== "active") return null;
  if (!isNonEmptyId(r.deviceId)) return null;
  if (r.credentialType !== "passkey" && r.credentialType !== "device-token") return null;
  if (typeof r.credentialEpoch !== "number" || !Number.isInteger(r.credentialEpoch) || r.credentialEpoch < 1) {
    return null;
  }
  if (typeof r.sessionTokenHashHex !== "string" || !HEX_64_RE.test(r.sessionTokenHashHex)) return null;
  if (!isFiniteTime(r.createdAtMs) || !isFiniteTime(r.lastSeenAtMs)) return null;
  const label = typeof r.label === "string" ? r.label.slice(0, 64) : "Browser";
  const userAgent = typeof r.userAgent === "string" ? r.userAgent.slice(0, 256) : "";
  const remoteAddress = typeof r.remoteAddress === "string" ? r.remoteAddress.slice(0, 128) : "";

  let passkey: PersistedMemberPasskey | undefined;
  if (r.credentialType === "passkey") {
    if (typeof r.passkey !== "object" || r.passkey === null || Array.isArray(r.passkey)) return null;
    const pk = r.passkey as Record<string, unknown>;
    if (typeof pk.credentialId !== "string" || pk.credentialId.length === 0) return null;
    if (typeof pk.spkiBase64 !== "string" || pk.spkiBase64.length === 0) return null;
    if (pk.alg !== "ES256" && pk.alg !== "EdDSA" && pk.alg !== "RS256") return null;
    if (typeof pk.signCount !== "number" || !Number.isInteger(pk.signCount) || pk.signCount < 0) return null;
    passkey = {
      credentialId: pk.credentialId,
      spkiBase64: pk.spkiBase64,
      alg: pk.alg,
      signCount: pk.signCount,
    };
  }

  return {
    deviceId: r.deviceId,
    label,
    credentialType: r.credentialType,
    status: "active",
    credentialEpoch: r.credentialEpoch,
    sessionTokenHashHex: r.sessionTokenHashHex,
    ...(passkey ? { passkey } : {}),
    createdAtMs: r.createdAtMs,
    lastSeenAtMs: r.lastSeenAtMs,
    userAgent,
    remoteAddress,
  };
}

function parsePersistedPerson(raw: unknown, nowMs: number): PersistedSharePerson | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (!isNonEmptyId(r.personId)) return null;
  const displayName = parseGuestDisplayName(r.displayName);
  if (displayName === null) return null;
  const note = typeof r.note === "string" ? r.note.slice(0, 256) : "";
  const status: SharePersonStatus = r.status === "suspended" ? "suspended" : "active";
  const defaultPreset: ShareRolePreset =
    r.defaultPreset === "collaborator" || r.defaultPreset === "custom" ? r.defaultPreset : "viewer";
  const expiresAtMs =
    r.expiresAtMs === null || r.expiresAtMs === undefined
      ? null
      : isFiniteTime(r.expiresAtMs)
        ? r.expiresAtMs
        : null;
  const credentialEpoch =
    typeof r.credentialEpoch === "number" && Number.isInteger(r.credentialEpoch) && r.credentialEpoch >= 1
      ? r.credentialEpoch
      : 1;
  const createdAtMs = isFiniteTime(r.createdAtMs) ? r.createdAtMs : nowMs;
  const updatedAtMs = isFiniteTime(r.updatedAtMs) ? r.updatedAtMs : createdAtMs;
  const activeInvite = r.activeInvite ? parsePersistedInvite(r.activeInvite, nowMs) : null;
  const devices: PersistedMemberDevice[] = [];
  if (Array.isArray(r.devices)) {
    for (const d of r.devices) {
      const parsed = parsePersistedDevice(d);
      if (parsed) devices.push(parsed);
    }
  }
  return {
    personId: r.personId,
    displayName,
    note,
    status,
    defaultPreset,
    expiresAtMs,
    credentialEpoch,
    projectGrants: parsePersistedProjectGrants(r.projectGrants),
    sessionGrants: parsePersistedSessionGrants(r.sessionGrants),
    sessionRestrictions: parsePersistedRestrictions(r.sessionRestrictions),
    activeInvite,
    devices,
    createdAtMs,
    updatedAtMs,
  };
}

function parsePersistedGroup(raw: unknown, nowMs: number): PersistedShareGroup | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (!isNonEmptyId(r.groupId)) return null;
  const name = typeof r.name === "string" ? r.name.trim().slice(0, 64) : "";
  if (name.length === 0) return null;
  const description = typeof r.description === "string" ? r.description.slice(0, 256) : "";
  const memberPersonIds = Array.isArray(r.memberPersonIds)
    ? Array.from(new Set(r.memberPersonIds.filter((id): id is string => isNonEmptyId(id))))
    : [];
  const createdAtMs = isFiniteTime(r.createdAtMs) ? r.createdAtMs : nowMs;
  const updatedAtMs = isFiniteTime(r.updatedAtMs) ? r.updatedAtMs : createdAtMs;
  return {
    groupId: r.groupId,
    name,
    description,
    memberPersonIds,
    projectGrants: parsePersistedProjectGrants(r.projectGrants),
    sessionGrants: parsePersistedSessionGrants(r.sessionGrants),
    sessionRestrictions: parsePersistedRestrictions(r.sessionRestrictions),
    createdAtMs,
    updatedAtMs,
  };
}

export function loadNativeShares(file: string, nowMs: number = Date.now()): LoadNativeSharesResult {
  const empty: NativeSharesFile = {
    schemaVersion: 3,
    links: [],
    guests: [],
    requireApprovalByDefault: false,
    people: [],
    groups: [],
  };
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
  if (raw.schemaVersion !== 1 && raw.schemaVersion !== 2 && raw.schemaVersion !== 3) {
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

  const people: PersistedSharePerson[] = [];
  const seenPersonIds = new Set<string>();
  if (Array.isArray(raw.people)) {
    for (const item of raw.people) {
      const person = parsePersistedPerson(item, nowMs);
      if (person === null || seenPersonIds.has(person.personId)) continue;
      seenPersonIds.add(person.personId);
      people.push(person);
    }
  }

  const groups: PersistedShareGroup[] = [];
  const seenGroupIds = new Set<string>();
  if (Array.isArray(raw.groups)) {
    for (const item of raw.groups) {
      const group = parsePersistedGroup(item, nowMs);
      if (group === null || seenGroupIds.has(group.groupId)) continue;
      seenGroupIds.add(group.groupId);
      groups.push(group);
    }
  }

  return {
    data: {
      schemaVersion: 3,
      links,
      guests,
      requireApprovalByDefault: raw.requireApprovalByDefault === true,
      people,
      groups,
    },
    error: null,
    errorKind: null,
  };
}

export function saveNativeShares(file: string, data: NativeSharesFile): void {
  writeTextAtomic(file, `${JSON.stringify(data, null, 2)}\n`, 0o600);
}
