import type { FirefoxAccess, FirefoxPhase } from "@omp-ui/core/firefox-companion";

export const FIREFOX_IPC_REQUEST = "firefox:request";
export const FIREFOX_IPC_CHANGE = "firefox:change";

export interface FirefoxProfileProjection {
  pairingId: string;
  installationId: string;
  label: string;
  connected: boolean;
  nativeEnabled: boolean;
  inMemoryOnly: boolean;
}

export interface FirefoxInvitationProjection {
  inviteId: string;
  port: number;
  code: string;
  expiresAtMs: number;
  verificationHex: string | null;
  pendingLabel: string | null;
}

export interface FirefoxSettingsProjection {
  enabled: boolean;
  running: boolean;
  port: number | null;
  portError: string | null;
  encryptionAvailable: boolean;
  encryptionBackend: string;
  devManifestPath: string | null;
  invitation: FirefoxInvitationProjection | null;
  profiles: FirefoxProfileProjection[];
}

export interface FirefoxInventoryItem {
  tabId: number;
  windowId: number;
  cookieStoreId: string;
  title: string;
  origin: string;
  active: boolean;
  discarded: boolean;
  shared: boolean;
}

export interface FirefoxSessionProjection {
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
}

export type FirefoxCommand =
  // Pairing & settings commands (local owner only)
  | { kind: "settings" }
  | { kind: "enable"; enabled: boolean }
  | { kind: "resetPort" }
  | { kind: "install" }
  | { kind: "invite" }
  | { kind: "confirm" }
  | { kind: "cancel" }
  | { kind: "forget"; pairingId: string }
  | { kind: "setNative"; pairingId: string; enabled: boolean }
  | { kind: "nativeReadiness" }
  | { kind: "inventory"; pairingId: string }
  // Session-scoped commands (carry tabId and expectedGeneration)
  | { kind: "sessionState"; tabId: string }
  | {
      kind: "grant";
      tabId: string;
      expectedGeneration: number;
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
  | { kind: "watch"; tabId: string; expectedGeneration: number }
  | { kind: "pause"; tabId: string; expectedGeneration: number; reason?: string }
  | { kind: "handoff"; tabId: string; expectedGeneration: number; reason?: string }
  | { kind: "resume"; tabId: string; expectedGeneration: number }
  | { kind: "armNative"; tabId: string; expectedGeneration: number }
  | { kind: "stop"; tabId: string; expectedGeneration: number };

export type FirefoxReply =
  | { ok: true; settings: FirefoxSettingsProjection }
  | { ok: true; session: FirefoxSessionProjection }
  | { ok: true; listingUrl: string; guid: string }
  | { ok: true; invitation: FirefoxInvitationProjection | null }
  | { ok: true; tabs: FirefoxInventoryItem[] }
  | { ok: true; available: boolean; platform: string; error?: string | null }
  | { ok: true; generation?: number }
  | { ok: false; error: string };

export interface FirefoxBridge {
  request(command: FirefoxCommand): Promise<FirefoxReply>;
  onChange(listener: () => void): () => void;
}
