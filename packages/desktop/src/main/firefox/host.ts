import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import {
  encodeFirefoxFrameHeader,
  FIREFOX_AMO_API_URL,
  FIREFOX_LIMITS,
  parseFirefoxAction,
  validateAmoListingResponse,
  validateFirefoxWebUrl,
  type FirefoxAccess,
  type FirefoxAction,
  type FirefoxEnvelope,
  type FirefoxErrorCode,
  type FirefoxOwner,
  type FirefoxPhase,
  type FirefoxToolResponse,
} from "@omp-ui/core/firefox-companion";
import type { HostToolContent } from "@omp-ui/core/host-bridge";
import type { KeyCipher } from "@omp-ui/core";
import { FirefoxNativeBridge } from "./native";
import { FirefoxPairingStore } from "./pairings";
import { FirefoxRelayServer, type ActiveInvitation } from "./relay";

export interface FirefoxSharedTabRecord {
  tabHandle: string;
  tabId: number;
  windowId: number;
  cookieStoreId: string;
  title: string;
  origin: string;
  agentCreated: boolean;
  revision: number;
}

export interface FirefoxGrantSelection {
  pairingId: string;
  access: FirefoxAccess;
  allowCreate: boolean;
  allowImageResults?: boolean;
  createContext?: { windowId: number; cookieStoreId: string };
  tabs: Array<{
    tabId: number;
    windowId: number;
    cookieStoreId: string;
    title: string;
    origin: string;
  }>;
}

export interface FirefoxSessionGrant {
  grantId: string;
  generation: number;
  owner: FirefoxOwner;
  pairingId: string;
  connectionId: string;
  access: FirefoxAccess;
  allowCreate: boolean;
  allowImageResults: boolean;
  createContext: { contextHandle: string; windowId: number; cookieStoreId: string } | null;
  phase: FirefoxPhase;
  activeTabHandle: string | null;
  lastActionSummary: string | null;
  handoffReason: string | null;
  tabs: Map<string, FirefoxSharedTabRecord>;
  allowedOrigins: Set<string>;
  viewId: Uint8Array;
  frameSequence: number;
  viewLeaseExpiresAtMs: number;
  createdAtMs: number;
  lastUsedAtMs: number;
  nativeArmed: boolean;
  nativeExpiresAtMs: number;
  nativeApprovedExtensions: Map<string, { buttonId: string; name: string }>;
}

export interface FirefoxHostCallbacks {
  onChange: () => void;
  onFrame: (tabId: string, frame: Uint8Array) => void;
  onSyncToolRoster?: (owner: FirefoxOwner, enabled: boolean) => Promise<boolean>;
  blockedPorts?: () => ReadonlySet<number>;
}

export interface FirefoxHostRunResult {
  content: HostToolContent[];
  details: Record<string, unknown>;
  isError: boolean;
}

export class FirefoxCompanionHost {
  readonly #store: FirefoxPairingStore;
  readonly #relay: FirefoxRelayServer;
  readonly #native: FirefoxNativeBridge;
  readonly #callbacks: FirefoxHostCallbacks;
  readonly #grantsByTab = new Map<string, FirefoxSessionGrant>();
  readonly #tabOwnerByFirefoxTab = new Map<string, string>(); // `${pairingId}:${ffTabId}` -> omp tabId
  #generationCounter = 1;
  #inFlightTabMutations = new Set<string>();
  #inFlightNative = false;
  #disposed = false;

  constructor(filePath: string, cipher: KeyCipher, callbacks: FirefoxHostCallbacks) {
    this.#callbacks = callbacks;
    this.#store = new FirefoxPairingStore(filePath, cipher);
    this.#native = new FirefoxNativeBridge();
    this.#relay = new FirefoxRelayServer(this.#store, {
      onChange: () => this.#callbacks.onChange(),
      onEnvelope: (pairingId, connectionId, env) => this.#onPeerEnvelope(pairingId, connectionId, env),
      onPeerDisconnected: (pairingId, connectionId) => this.#onPeerDisconnected(pairingId, connectionId),
    });
    if (this.#store.enabled) {
      void this.#relay.start();
    }
  }

  get enabled(): boolean {
    return this.#store.enabled;
  }

  get relayPort(): number | null {
    return this.#relay.port;
  }

  get portError(): string | null {
    return this.#relay.portError;
  }

  #resolveDevManifestPath(): string | null {
    const candidates = [
      path.resolve(__dirname, "../../../firefox-companion/dist/manifest.json"),
      path.resolve(process.cwd(), "packages/firefox-companion/dist/manifest.json"),
      path.resolve(process.cwd(), "../firefox-companion/dist/manifest.json"),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) return candidate;
    }
    return null;
  }

  getSettingsProjection(): {
    enabled: boolean;
    running: boolean;
    port: number | null;
    portError: string | null;
    encryptionAvailable: boolean;
    encryptionBackend: string;
    devManifestPath: string | null;
    invitation: ActiveInvitation | null;
    profiles: Array<{
      pairingId: string;
      installationId: string;
      label: string;
      connected: boolean;
      nativeEnabled: boolean;
      inMemoryOnly: boolean;
    }>;
  } {
    return {
      enabled: this.#store.enabled,
      running: this.#relay.running,
      port: this.#relay.port,
      portError: this.#relay.portError,
      encryptionAvailable: this.#store.encryptionAvailable,
      encryptionBackend: this.#store.encryptionBackend,
      devManifestPath: this.#resolveDevManifestPath(),
      invitation: this.#relay.getActiveInvitation(),
      profiles: this.#store.listProfiles().map((p) => ({
        pairingId: p.pairingId,
        installationId: p.installationId,
        label: p.label,
        connected: this.#relay.isPeerConnected(p.pairingId),
        nativeEnabled: p.nativeEnabled,
        inMemoryOnly: p.inMemoryOnly,
      })),
    };
  }

  getSessionProjection(tabId: string): {
    phase: FirefoxPhase;
    generation: number;
    pairingId: string | null;
    profileLabel: string | null;
    access: FirefoxAccess | null;
    allowCreate: boolean;
    allowImageResults: boolean;
    activeTabHandle: string | null;
    lastActionSummary: string | null;
    handoffReason: string | null;
    nativeArmed: boolean;
    tabs: Array<{
      tabHandle: string;
      title: string;
      origin: string;
      cookieStoreId: string;
      agentCreated: boolean;
    }>;
  } {
    const g = this.#grantsByTab.get(tabId);
    if (!g) {
      const hasPaired = this.#store.listProfiles().length > 0;
      const anyConnected = this.#store
        .listProfiles()
        .some((p) => this.#relay.isPeerConnected(p.pairingId));
      return {
        phase: !this.#store.enabled || !hasPaired ? "unpaired" : anyConnected ? "choosing" : "offline",
        generation: 0,
        pairingId: null,
        profileLabel: null,
        access: null,
        allowCreate: false,
        allowImageResults: false,
        activeTabHandle: null,
        lastActionSummary: null,
        handoffReason: null,
        nativeArmed: false,
        tabs: [],
      };
    }
    const profile = this.#store.getByPairingId(g.pairingId);
    return {
      phase: g.phase,
      generation: g.generation,
      pairingId: g.pairingId,
      profileLabel: profile?.label ?? null,
      access: g.access,
      allowCreate: g.allowCreate,
      allowImageResults: g.allowImageResults,
      activeTabHandle: g.activeTabHandle,
      lastActionSummary: g.lastActionSummary,
      handoffReason: g.handoffReason,
      nativeArmed: g.nativeArmed,
      tabs: Array.from(g.tabs.values()).map((t) => ({
        tabHandle: t.tabHandle,
        title: t.title,
        origin: t.origin,
        cookieStoreId: t.cookieStoreId,
        agentCreated: t.agentCreated,
      })),
    };
  }

  async setEnabled(enabled: boolean): Promise<{ ok: boolean; error?: string }> {
    this.#store.setEnabled(enabled);
    if (!enabled) {
      for (const tabId of Array.from(this.#grantsByTab.keys())) {
        const g = this.#grantsByTab.get(tabId);
        if (g) await this.revoke(g.owner, "feature_disabled");
      }
      await this.#relay.stop();
      return { ok: true };
    }
    const res = await this.#relay.start();
    return { ok: res.ok, error: res.error };
  }

  async resetPortAndRestart(): Promise<{ ok: boolean; error?: string }> {
    await this.#relay.stop();
    this.#store.setPort(null);
    if (!this.#store.enabled) return { ok: true };
    const res = await this.#relay.start();
    return { ok: res.ok, error: res.error };
  }

  async resolveInstallListing(): Promise<
    { ok: true; guid: string; listingUrl: string } | { ok: false; error: string }
  > {
    try {
      const resp = await fetch(FIREFOX_AMO_API_URL, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(8_000),
      });
      if (!resp.ok) {
        return { ok: false, error: `Mozilla Add-ons API returned HTTP ${resp.status}.` };
      }
      const data = (await resp.json()) as unknown;
      const validated = validateAmoListingResponse(data);
      if (!validated.ok) return { ok: false, error: validated.reason };
      return validated;
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "Could not reach addons.mozilla.org.",
      };
    }
  }

  createInvitation(): ActiveInvitation | null {
    return this.#relay.createInvitation();
  }

  confirmInvitation(): boolean {
    return this.#relay.confirmInvitation();
  }

  cancelInvitation(): void {
    this.#relay.cancelInvitation();
  }

  async forgetProfile(pairingId: string): Promise<boolean> {
    for (const g of Array.from(this.#grantsByTab.values())) {
      if (g.pairingId === pairingId) {
        await this.revoke(g.owner, "profile_forgotten");
      }
    }
    this.#relay.disconnectPeer(pairingId);
    const removed = this.#store.removePairing(pairingId);
    this.#callbacks.onChange();
    return removed;
  }

  setProfileNativeEnabled(pairingId: string, enabled: boolean): boolean {
    const ok = this.#store.setNativeEnabled(pairingId, enabled);
    if (ok) this.#callbacks.onChange();
    return ok;
  }

  async checkNativeReadiness(): Promise<{ available: boolean; platform: string; error?: string | null }> {
    const res = await this.#native.call("check_readiness");
    return {
      available: res.ok && res.body.available === true,
      platform: String(res.body.platform ?? process.platform),
      error: typeof res.body.error === "string" ? res.body.error : null,
    };
  }

  async fetchInventory(pairingId: string): Promise<{
    ok: boolean;
    tabs?: Array<{
      tabId: number;
      windowId: number;
      cookieStoreId: string;
      title: string;
      origin: string;
      active: boolean;
      discarded: boolean;
      shared: boolean;
    }>;
    error?: string;
  }> {
    if (!this.#relay.isPeerConnected(pairingId)) {
      return { ok: false, error: "Profile is offline." };
    }
    try {
      const reply = await this.#relay.request(
        pairingId,
        { kind: "inventory", body: {} },
        FIREFOX_LIMITS.readTimeoutMs,
      );
      if (reply.body.ok !== true || !Array.isArray(reply.body.tabs)) {
        return { ok: false, error: "Failed to read Firefox tab inventory." };
      }
      return { ok: true, tabs: reply.body.tabs as never };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : "Inventory request failed." };
    }
  }

  async grant(
    owner: FirefoxOwner,
    selection: FirefoxGrantSelection,
  ): Promise<{ ok: boolean; generation?: number; error?: string }> {
    const connId = this.#relay.getConnectionId(selection.pairingId);
    if (!connId) {
      return { ok: false, error: "Selected Firefox profile is offline." };
    }
    // Enforce exclusive ownership of each Firefox tab
    for (const t of selection.tabs) {
      const key = `${selection.pairingId}:${t.tabId}`;
      const existingOwner = this.#tabOwnerByFirefoxTab.get(key);
      if (existingOwner && existingOwner !== owner.tabId) {
        return { ok: false, error: "One of the selected tabs is already shared with another session." };
      }
    }

    // Revoke any prior grant on this session tab first
    if (this.#grantsByTab.has(owner.tabId)) {
      await this.revoke(owner, "grant_replaced");
    }

    const generation = ++this.#generationCounter;
    const grantId = crypto.randomUUID();
    const tabsMap = new Map<string, FirefoxSharedTabRecord>();
    const allowedOrigins = new Set<string>();
    const sharePayloadTabs: Array<{ tabId: number; tabHandle: string; origin: string }> = [];

    for (const t of selection.tabs) {
      const tabHandle = `ft_${crypto.randomBytes(6).toString("hex")}`;
      tabsMap.set(tabHandle, {
        tabHandle,
        tabId: t.tabId,
        windowId: t.windowId,
        cookieStoreId: t.cookieStoreId,
        title: t.title,
        origin: t.origin,
        agentCreated: false,
        revision: 1,
      });
      allowedOrigins.add(t.origin);
      sharePayloadTabs.push({ tabId: t.tabId, tabHandle, origin: t.origin });
      this.#tabOwnerByFirefoxTab.set(`${selection.pairingId}:${t.tabId}`, owner.tabId);
    }

    const now = Date.now();
    const grantRecord: FirefoxSessionGrant = {
      grantId,
      generation,
      owner: { ...owner },
      pairingId: selection.pairingId,
      connectionId: connId,
      access: selection.access,
      allowCreate: selection.allowCreate,
      allowImageResults: selection.allowImageResults === true,
      createContext: selection.createContext
        ? {
            contextHandle: `ctx_${crypto.randomBytes(6).toString("hex")}`,
            windowId: selection.createContext.windowId,
            cookieStoreId: selection.createContext.cookieStoreId,
          }
        : null,
      phase: "watching",
      activeTabHandle: sharePayloadTabs[0]?.tabHandle ?? null,
      lastActionSummary: null,
      handoffReason: null,
      tabs: tabsMap,
      allowedOrigins,
      viewId: crypto.randomBytes(16),
      frameSequence: 0,
      viewLeaseExpiresAtMs: now + FIREFOX_LIMITS.viewLeaseTtlMs,
      createdAtMs: now,
      lastUsedAtMs: now,
      nativeArmed: false,
      nativeExpiresAtMs: 0,
      nativeApprovedExtensions: new Map(),
    };

    try {
      await this.#relay.request(
        selection.pairingId,
        {
          kind: "share",
          grant: grantId,
          body: { grantId, access: selection.access, tabs: sharePayloadTabs },
        },
        FIREFOX_LIMITS.readTimeoutMs,
      );
    } catch {
      for (const t of selection.tabs) {
        this.#tabOwnerByFirefoxTab.delete(`${selection.pairingId}:${t.tabId}`);
      }
      return { ok: false, error: "Firefox Companion did not acknowledge the share grant." };
    }

    this.#grantsByTab.set(owner.tabId, grantRecord);

    if (this.#callbacks.onSyncToolRoster) {
      const acked = await this.#callbacks.onSyncToolRoster(owner, true);
      const stillCurrent = this.#grantsByTab.get(owner.tabId);
      if (!acked || !stillCurrent || stillCurrent.generation !== generation) {
        await this.revoke(owner, "roster_ack_failed");
        return { ok: false, error: "Session did not acknowledge omp-ui_firefox tool attachment." };
      }
    }

    this.#callbacks.onChange();
    return { ok: true, generation };
  }

  renewViewLease(tabId: string): boolean {
    const g = this.#grantsByTab.get(tabId);
    if (!g) return false;
    g.viewLeaseExpiresAtMs = Date.now() + FIREFOX_LIMITS.viewLeaseTtlMs;
    return true;
  }

  async pause(owner: FirefoxOwner, reason: string): Promise<boolean> {
    const g = this.#grantsByTab.get(owner.tabId);
    if (!g || g.owner.runtimeKey !== owner.runtimeKey) return false;
    g.phase = "paused";
    g.handoffReason = reason;
    if (g.nativeArmed) {
      g.nativeArmed = false;
      g.nativeApprovedExtensions.clear();
      this.#native.terminate("paused");
      for (const other of this.#grantsByTab.values()) {
        if (other !== g && other.nativeArmed) {
          other.nativeArmed = false;
          other.nativeApprovedExtensions.clear();
        }
      }
    }
    this.#callbacks.onChange();
    return true;
  }

  async resume(owner: FirefoxOwner): Promise<boolean> {
    const g = this.#grantsByTab.get(owner.tabId);
    if (!g || g.owner.runtimeKey !== owner.runtimeKey) return false;
    if (g.phase !== "paused" && g.phase !== "handoff") return false;
    g.phase = "watching";
    g.handoffReason = null;
    g.viewId = crypto.randomBytes(16);
    g.frameSequence = 0;
    this.#callbacks.onChange();
    return true;
  }

  async armNative(owner: FirefoxOwner): Promise<{ ok: boolean; error?: string }> {
    const g = this.#grantsByTab.get(owner.tabId);
    if (!g || g.owner.runtimeKey !== owner.runtimeKey) {
      return { ok: false, error: "No active Firefox Companion grant for this session." };
    }
    const profile = this.#store.getByPairingId(g.pairingId);
    if (!profile?.nativeEnabled) {
      return { ok: false, error: "Native add-on UI is not enabled for this paired profile." };
    }
    const res = await this.#native.call("arm_window", { marker: "omp-ui Firefox Companion" });
    if (!res.ok) {
      return { ok: false, error: String(res.body.message ?? "Could not arm Firefox window.") };
    }
    g.nativeApprovedExtensions.clear();
    const rawButtons = Array.isArray(res.body.buttons)
      ? (res.body.buttons as Array<{ id?: unknown; name?: unknown }>)
      : [];
    for (const b of rawButtons) {
      if (typeof b.id === "string" && b.id.length > 0) {
        g.nativeApprovedExtensions.set(b.id, {
          buttonId: b.id,
          name: typeof b.name === "string" ? b.name : b.id,
        });
      }
    }
    for (const other of this.#grantsByTab.values()) {
      if (other !== g && other.nativeArmed) {
        other.nativeArmed = false;
        other.nativeApprovedExtensions.clear();
        if (other.phase === "native") other.phase = "watching";
      }
    }
    g.nativeArmed = true;
    g.nativeExpiresAtMs = Date.now() + FIREFOX_LIMITS.nativeGrantTtlMs;
    g.phase = "native";
    this.#callbacks.onChange();
    return { ok: true };
  }

  async revoke(owner: FirefoxOwner, reason: string): Promise<void> {
    const g = this.#grantsByTab.get(owner.tabId);
    if (!g) return;
    // Only revoke if the owner matches (so a late old-process exit cannot revoke its successor)
    if (owner.runtimeKey && g.owner.runtimeKey !== owner.runtimeKey) return;
    g.generation = ++this.#generationCounter;
    g.phase = "revoked";
    this.#grantsByTab.delete(owner.tabId);
    for (const t of g.tabs.values()) {
      this.#tabOwnerByFirefoxTab.delete(`${g.pairingId}:${t.tabId}`);
    }
    if (g.nativeArmed) {
      g.nativeArmed = false;
      g.nativeApprovedExtensions.clear();
      this.#native.terminate(reason);
      for (const other of this.#grantsByTab.values()) {
        if (other.nativeArmed) {
          other.nativeArmed = false;
          other.nativeApprovedExtensions.clear();
        }
      }
    }
    this.#relay.sendEnvelope(g.pairingId, {
      kind: "revoke",
      id: crypto.randomUUID(),
      grant: g.grantId,
      body: { reason },
    });
    if (this.#callbacks.onSyncToolRoster) {
      void this.#callbacks.onSyncToolRoster(g.owner, false);
    }
    this.#callbacks.onChange();
  }

  async requestPreviewFrame(tabId: string): Promise<boolean> {
    const g = this.#grantsByTab.get(tabId);
    if (!g || !g.activeTabHandle) return false;
    if (g.phase !== "watching" && g.phase !== "acting") return false;
    if (Date.now() > g.viewLeaseExpiresAtMs) return false;
    try {
      const reply = await this.#relay.request(
        g.pairingId,
        { kind: "preview", grant: g.grantId, body: { tab: g.activeTabHandle } },
        FIREFOX_LIMITS.readTimeoutMs,
      );
      if (reply.body.ok !== true || typeof reply.body.jpegB64 !== "string") return false;
      const jpeg = Buffer.from(reply.body.jpegB64, "base64");
      const width = Number(reply.body.width ?? 0);
      const height = Number(reply.body.height ?? 0);
      const revision = Number(reply.body.revision ?? 1);
      if (width <= 0 || height <= 0 || jpeg.length === 0 || jpeg.length > FIREFOX_LIMITS.maxImagePayloadBytes) {
        return false;
      }
      g.frameSequence += 1;
      const header = encodeFirefoxFrameHeader({
        width,
        height,
        viewId: g.viewId,
        revision,
        sequence: g.frameSequence,
      });
      const packet = new Uint8Array(header.length + jpeg.length);
      packet.set(header, 0);
      packet.set(jpeg, header.length);
      this.#callbacks.onFrame(tabId, packet);
      return true;
    } catch {
      return false;
    }
  }

  async run(
    owner: FirefoxOwner,
    rawArgs: unknown,
    signal?: AbortSignal,
  ): Promise<FirefoxHostRunResult> {
    const parsed = parseFirefoxAction(rawArgs);
    if (!parsed.ok) {
      return this.#errorResult("unsupported", parsed.error);
    }
    const action = parsed.action;
    const g = this.#grantsByTab.get(owner.tabId);
    if (!g || g.owner.runtimeKey !== owner.runtimeKey) {
      return this.#errorResult("not_shared", "No active Firefox Companion grant for this session.");
    }
    if (Date.now() - g.lastUsedAtMs > FIREFOX_LIMITS.unusedGrantTtlMs) {
      await this.revoke(owner, "unused_grant_expired");
      return this.#errorResult("not_shared", "Firefox Companion grant expired after 5 minutes of inactivity.");
    }
    if (!this.#relay.isPeerConnected(g.pairingId)) {
      g.phase = "offline";
      this.#callbacks.onChange();
      return this.#errorResult("offline", "Paired Firefox profile is offline.");
    }
    if (g.phase === "paused" || g.phase === "handoff") {
      return this.#errorResult(
        "handoff_required",
        g.handoffReason ?? "Grant is paused; waiting for the user to resume in omp-ui.",
      );
    }
    if (signal?.aborted) {
      return this.#errorResult("outcome_unknown", "Operation aborted.");
    }
    g.lastUsedAtMs = Date.now();
    return this.#executeAction(g, action, signal);
  }

  async #executeAction(
    g: FirefoxSessionGrant,
    action: FirefoxAction,
    signal?: AbortSignal,
  ): Promise<FirefoxHostRunResult> {
    if (action.op === "state") {
      return this.#okResult({
        status: "ok",
        phase: g.phase,
        observed: {
          access: g.access,
          allowCreate: g.allowCreate,
          allowImageResults: g.allowImageResults,
          createContext: g.createContext?.contextHandle ?? null,
          sharedTabCount: g.tabs.size,
          nativeArmed: g.nativeArmed,
          nativeExtensions: Array.from(g.nativeApprovedExtensions.entries()).map(([handle, info]) => ({
            extension: handle,
            name: info.name,
          })),
        },
        nextActions: ["tabs", "snapshot", "pause"],
      });
    }

    if (action.op === "tabs") {
      return this.#okResult({
        status: "ok",
        phase: g.phase,
        observed: {
          tabs: Array.from(g.tabs.values()).map((t) => ({
            tab: t.tabHandle,
            title: t.title,
            origin: t.origin,
            agentCreated: t.agentCreated,
          })),
        },
        nextActions: ["snapshot", "navigate", "open"],
      });
    }

    if (action.op === "pause") {
      await this.pause(g.owner, "Paused by agent.");
      return this.#okResult({
        status: "ok",
        phase: "paused",
        observed: { paused: true },
      });
    }

    if (action.op === "handoff") {
      await this.pause(g.owner, action.reason);
      g.phase = "handoff";
      this.#callbacks.onChange();
      return this.#okResult({
        status: "ok",
        phase: "handoff",
        observed: { handoff: true, reason: action.reason },
      });
    }

    // Native extension operations
    if (
      action.op === "extension_open" ||
      action.op === "extension_snapshot" ||
      action.op === "extension_press" ||
      action.op === "extension_fill"
    ) {
      if (action.op !== "extension_snapshot" && g.access !== "interact") {
        return this.#errorResult(
          "permission_required",
          "Grant is View-only; native extension mutations require Interact access.",
        );
      }
      if (!g.nativeArmed || Date.now() > g.nativeExpiresAtMs) {
        g.nativeArmed = false;
        return this.#errorResult(
          "permission_required",
          "Native extension mode is not armed. Ask the user to arm it from the Browser Pane.",
        );
      }
      if (this.#inFlightNative) {
        return this.#errorResult("busy", "Another native extension operation is already in progress.");
      }
      this.#inFlightNative = true;
      try {
        let workerParams: Record<string, unknown> = action as Record<string, unknown>;
        if (action.op === "extension_open") {
          const mapped = g.nativeApprovedExtensions.get(action.extension);
          if (!mapped) {
            return this.#errorResult("not_shared", "Extension handle is not in the armed allow-list.");
          }
          workerParams = { buttonId: mapped.buttonId };
        }
        const res = await this.#native.call(action.op, workerParams);
        if (!res.ok) {
          const code = (res.body.error as FirefoxErrorCode | undefined) ?? "unsupported";
          return this.#errorResult(code, String(res.body.message ?? "Native operation failed."));
        }
        return this.#okResult({ status: "ok", phase: "native", observed: res.body });
      } finally {
        this.#inFlightNative = false;
      }
    }

    // Background tab creation
    if (action.op === "open") {
      if (g.access !== "interact" || !g.allowCreate || !g.createContext) {
        return this.#errorResult("permission_required", "Background tab creation is not enabled for this grant.");
      }
      if (action.context !== g.createContext.contextHandle) {
        return this.#errorResult("not_shared", "Unknown or unauthorized context handle.");
      }
      const validated = validateFirefoxWebUrl(action.url, {
        allowedLoopbackOrigins: g.allowedOrigins,
        blockedPorts: this.#callbacks.blockedPorts?.(),
      });
      if (!validated.ok) {
        return this.#errorResult("permission_required", validated.reason);
      }
      const tabHandle = `ft_${crypto.randomBytes(6).toString("hex")}`;
      try {
        const reply = await this.#relay.request(
          g.pairingId,
          {
            kind: "command",
            grant: g.grantId,
            body: {
              op: "open",
              windowId: g.createContext.windowId,
              cookieStoreId: g.createContext.cookieStoreId,
              url: validated.url,
              tabHandle,
            },
          },
          FIREFOX_LIMITS.actionTimeoutMs,
        );
        if (reply.body.ok !== true) {
          return this.#errorResult("unsupported", String(reply.body.message ?? "Failed to open tab."));
        }
        const ffTabId = Number(reply.body.tabId);
        g.tabs.set(tabHandle, {
          tabHandle,
          tabId: ffTabId,
          windowId: g.createContext.windowId,
          cookieStoreId: g.createContext.cookieStoreId,
          title: validated.origin,
          origin: validated.origin,
          agentCreated: true,
          revision: 1,
        });
        g.allowedOrigins.add(validated.origin);
        g.activeTabHandle = tabHandle;
        this.#tabOwnerByFirefoxTab.set(`${g.pairingId}:${ffTabId}`, g.owner.tabId);
        this.#callbacks.onChange();
        return this.#okResult({
          status: "ok",
          phase: g.phase,
          observed: { tab: tabHandle, origin: validated.origin },
        });
      } catch {
        return this.#errorResult("outcome_unknown", "Timed out opening background tab.");
      }
    }

    // Tab-scoped operations
    const tabHandle = "tab" in action ? action.tab : g.activeTabHandle;
    const tab = tabHandle ? g.tabs.get(tabHandle) : null;
    if (!tab) {
      return this.#errorResult("not_shared", "Tab handle is not part of this session's grant.");
    }
    if ("tab" in action) {
      g.activeTabHandle = tab.tabHandle;
    }

    const isRead = action.op === "snapshot" || action.op === "screenshot";
    if (!isRead && g.access !== "interact") {
      return this.#errorResult("permission_required", "Grant is View-only; interaction is not permitted.");
    }
    if (action.op === "screenshot" && !g.allowImageResults) {
      return this.#errorResult(
        "permission_required",
        "Image results are not enabled for this grant. The owner must opt in before screenshots can be sent to the model.",
      );
    }
    if (action.op === "navigate") {
      const validated = validateFirefoxWebUrl(action.url, {
        allowedLoopbackOrigins: g.allowedOrigins,
        blockedPorts: this.#callbacks.blockedPorts?.(),
      });
      if (!validated.ok) {
        return this.#errorResult("permission_required", validated.reason);
      }
    }

    const lockKey = `${g.pairingId}:${tab.tabId}`;
    if (!isRead) {
      if (this.#inFlightTabMutations.has(lockKey)) {
        return this.#errorResult("busy", "Another mutation is already running on this tab.");
      }
      this.#inFlightTabMutations.add(lockKey);
      g.phase = "acting";
      g.lastActionSummary = action.op;
      this.#callbacks.onChange();
    }

    try {
      if (signal?.aborted) {
        return this.#errorResult("outcome_unknown", "Operation aborted.");
      }
      const reply = await this.#relay.request(
        g.pairingId,
        {
          kind: "command",
          grant: g.grantId,
          body: { ...action, tab: tab.tabHandle },
        },
        isRead ? FIREFOX_LIMITS.readTimeoutMs : FIREFOX_LIMITS.actionTimeoutMs,
      );
      if (reply.body.ok !== true) {
        const code = (reply.body.error as FirefoxErrorCode | undefined) ?? "unsupported";
        return this.#errorResult(code, String(reply.body.message ?? "Firefox command failed."));
      }
      if (action.op === "screenshot" && typeof reply.body.jpegB64 === "string") {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({ status: "ok", tab: tab.tabHandle, width: reply.body.width, height: reply.body.height }),
            },
            { type: "image", data: reply.body.jpegB64, mimeType: "image/jpeg" },
          ],
          details: { status: "ok", tab: tab.tabHandle },
          isError: false,
        };
      }
      return this.#okResult({
        status: "ok",
        phase: "watching",
        observed: reply.body,
      });
    } catch {
      return this.#errorResult("outcome_unknown", "Firefox command timed out or disconnected.");
    } finally {
      if (!isRead) {
        this.#inFlightTabMutations.delete(lockKey);
        if (g.phase === "acting") {
          g.phase = "watching";
          this.#callbacks.onChange();
        }
      }
    }
  }

  #onPeerEnvelope(pairingId: string, connectionId: string, env: FirefoxEnvelope): void {
    for (const g of Array.from(this.#grantsByTab.values())) {
      if (g.pairingId !== pairingId || g.connectionId !== connectionId) continue;
      if (env.grant && g.grantId !== env.grant) continue;
      if (env.kind === "pause") {
        void this.pause(g.owner, String(env.body.reason ?? "Paused by user activity in Firefox."));
      } else if (env.kind === "revoke") {
        void this.revoke(g.owner, String(env.body.reason ?? "Stopped from Firefox."));
      } else if (env.kind === "change" && env.body.event === "tab_removed") {
        const handle = String(env.body.tab ?? "");
        const removed = g.tabs.get(handle);
        if (removed) {
          g.tabs.delete(handle);
          this.#tabOwnerByFirefoxTab.delete(`${pairingId}:${removed.tabId}`);
          if (g.activeTabHandle === handle) {
            g.activeTabHandle = g.tabs.keys().next().value ?? null;
          }
          this.#callbacks.onChange();
        }
      }
    }
  }

  #onPeerDisconnected(pairingId: string, connectionId: string): void {
    for (const g of Array.from(this.#grantsByTab.values())) {
      if (g.pairingId === pairingId && g.connectionId === connectionId) {
        void this.revoke(g.owner, "peer_disconnected");
      }
    }
  }

  #okResult(payload: FirefoxToolResponse): FirefoxHostRunResult {
    return {
      content: [{ type: "text", text: JSON.stringify(payload) }],
      details: payload as unknown as Record<string, unknown>,
      isError: false,
    };
  }

  #errorResult(error: FirefoxErrorCode, message: string): FirefoxHostRunResult {
    const payload: FirefoxToolResponse = { status: "error", error, message };
    return {
      content: [{ type: "text", text: JSON.stringify(payload) }],
      details: payload as unknown as Record<string, unknown>,
      isError: true,
    };
  }

  async dispose(): Promise<void> {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const g of Array.from(this.#grantsByTab.values())) {
      await this.revoke(g.owner, "host_disposed");
    }
    this.#native.terminate("host_disposed");
    await this.#relay.stop();
  }
}
