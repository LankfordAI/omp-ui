import * as fs from "node:fs";
import * as path from "node:path";
import { writeTextAtomic } from "@omp-ui/core/atomic-write";
import type { KeyCipher } from "@omp-ui/core";

export interface FirefoxPairedProfileRecord {
  pairingId: string;
  installationId: string;
  label: string;
  nativeEnabled: boolean;
  createdAtMs: number;
  /** Encrypted secret (base64) when persisted via electronKeyCipher; absent for memory-only. */
  encryptedSecretB64?: string;
}

export interface FirefoxCompanionPersistedConfig {
  version: 1;
  enabled: boolean;
  port: number | null;
  profiles: FirefoxPairedProfileRecord[];
}

export interface FirefoxPairedProfileRuntime {
  pairingId: string;
  installationId: string;
  label: string;
  nativeEnabled: boolean;
  createdAtMs: number;
  secret: Buffer;
  inMemoryOnly: boolean;
}

export class FirefoxPairingStore {
  readonly #filePath: string;
  readonly #cipher: KeyCipher;
  #enabled = false;
  #port: number | null = null;
  readonly #profiles = new Map<string, FirefoxPairedProfileRuntime>();
  readonly #byInstallation = new Map<string, string>();
  readonly #preservedUnloaded: FirefoxPairedProfileRecord[] = [];

  constructor(filePath: string, cipher: KeyCipher) {
    this.#filePath = filePath;
    this.#cipher = cipher;
    this.#load();
  }

  get enabled(): boolean {
    return this.#enabled;
  }

  get port(): number | null {
    return this.#port;
  }

  get encryptionAvailable(): boolean {
    return this.#cipher.available;
  }

  get encryptionBackend(): string {
    return this.#cipher.backend;
  }

  listProfiles(): Array<{
    pairingId: string;
    installationId: string;
    label: string;
    nativeEnabled: boolean;
    createdAtMs: number;
    inMemoryOnly: boolean;
  }> {
    return Array.from(this.#profiles.values()).map((p) => ({
      pairingId: p.pairingId,
      installationId: p.installationId,
      label: p.label,
      nativeEnabled: p.nativeEnabled,
      createdAtMs: p.createdAtMs,
      inMemoryOnly: p.inMemoryOnly,
    }));
  }

  getByPairingId(pairingId: string): FirefoxPairedProfileRuntime | null {
    return this.#profiles.get(pairingId) ?? null;
  }

  getByInstallationId(installationId: string): FirefoxPairedProfileRuntime | null {
    const id = this.#byInstallation.get(installationId);
    return id ? (this.#profiles.get(id) ?? null) : null;
  }

  setEnabled(enabled: boolean): void {
    this.#enabled = enabled;
    this.#save();
  }

  setPort(port: number | null): void {
    this.#port = port;
    this.#save();
  }

  setNativeEnabled(pairingId: string, nativeEnabled: boolean): boolean {
    const profile = this.#profiles.get(pairingId);
    if (!profile) return false;
    profile.nativeEnabled = nativeEnabled;
    this.#save();
    return true;
  }

  addPairing(entry: {
    pairingId: string;
    installationId: string;
    label: string;
    secret: Buffer;
    nativeEnabled?: boolean;
  }): FirefoxPairedProfileRuntime {
    // Remove any existing pairing for the same installationId
    const prevId = this.#byInstallation.get(entry.installationId);
    if (prevId) {
      this.#profiles.delete(prevId);
    }
    const runtime: FirefoxPairedProfileRuntime = {
      pairingId: entry.pairingId,
      installationId: entry.installationId,
      label: entry.label,
      nativeEnabled: entry.nativeEnabled ?? false,
      createdAtMs: Date.now(),
      secret: Buffer.from(entry.secret),
      inMemoryOnly: !this.#cipher.available,
    };
    this.#profiles.set(runtime.pairingId, runtime);
    this.#byInstallation.set(runtime.installationId, runtime.pairingId);
    this.#save();
    return runtime;
  }

  removePairing(pairingId: string): boolean {
    const existing = this.#profiles.get(pairingId);
    if (!existing) return false;
    existing.secret.fill(0);
    this.#profiles.delete(pairingId);
    if (this.#byInstallation.get(existing.installationId) === pairingId) {
      this.#byInstallation.delete(existing.installationId);
    }
    this.#save();
    return true;
  }

  resetAll(): void {
    for (const p of this.#profiles.values()) {
      p.secret.fill(0);
    }
    this.#profiles.clear();
    this.#byInstallation.clear();
    this.#preservedUnloaded.length = 0;
    this.#port = null;
    this.#save();
  }

  #load(): void {
    if (!fs.existsSync(this.#filePath)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.#filePath, "utf8")) as Partial<FirefoxCompanionPersistedConfig>;
      if (raw.version !== 1) return;
      this.#enabled = raw.enabled === true;
      this.#port = typeof raw.port === "number" && Number.isInteger(raw.port) ? raw.port : null;
      if (!Array.isArray(raw.profiles)) return;
      for (const rec of raw.profiles) {
        if (
          !rec ||
          typeof rec.pairingId !== "string" ||
          typeof rec.installationId !== "string" ||
          typeof rec.label !== "string" ||
          typeof rec.encryptedSecretB64 !== "string"
        ) {
          continue;
        }
        if (!this.#cipher.available) {
          this.#preservedUnloaded.push(rec);
          continue;
        }
        try {
          const plainHex = this.#cipher.decrypt(Buffer.from(rec.encryptedSecretB64, "base64"));
          const secret = Buffer.from(plainHex, "hex");
          if (secret.length !== 32) {
            this.#preservedUnloaded.push(rec);
            continue;
          }
          const runtime: FirefoxPairedProfileRuntime = {
            pairingId: rec.pairingId,
            installationId: rec.installationId,
            label: rec.label,
            nativeEnabled: rec.nativeEnabled === true,
            createdAtMs: typeof rec.createdAtMs === "number" ? rec.createdAtMs : Date.now(),
            secret,
            inMemoryOnly: false,
          };
          this.#profiles.set(runtime.pairingId, runtime);
          this.#byInstallation.set(runtime.installationId, runtime.pairingId);
        } catch {
          // Keyring temporarily locked or rotated; preserve record on disk instead of wiping it.
          this.#preservedUnloaded.push(rec);
        }
      }
    } catch {
      // Corrupt config file; start clean.
    }
  }

  #save(): void {
    fs.mkdirSync(path.dirname(this.#filePath), { recursive: true });
    const profiles: FirefoxPairedProfileRecord[] = [...this.#preservedUnloaded];
    for (const p of this.#profiles.values()) {
      if (p.inMemoryOnly || !this.#cipher.available) continue;
      const encrypted = this.#cipher.encrypt(p.secret.toString("hex"));
      profiles.push({
        pairingId: p.pairingId,
        installationId: p.installationId,
        label: p.label,
        nativeEnabled: p.nativeEnabled,
        createdAtMs: p.createdAtMs,
        encryptedSecretB64: encrypted.toString("base64"),
      });
    }
    const payload: FirefoxCompanionPersistedConfig = {
      version: 1,
      enabled: this.#enabled,
      port: this.#port,
      profiles,
    };
    writeTextAtomic(this.#filePath, JSON.stringify(payload, null, 2), 0o600);
  }
}
