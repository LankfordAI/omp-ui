import * as fs from "node:fs";
import { createHash } from "node:crypto";
import { FLEET_PEER_ID_PATTERN, type PeerCredentialRef, type RedeemedFleetCredential } from "./fleet-peers";
import { writeTextAtomic } from "./atomic-write";
import type { KeyCipher } from "./provider-keys";
import { TLS_FINGERPRINT_PATTERN, type RemoteInstanceRecord } from "./remote-instances";

/**
 * Persisted joined-instance records with their credentials (issue #416),
 * beside registry.json. Follows ProviderKeys: the credential is encrypted by
 * the injected KeyCipher and stored base64, never plaintext; an entry whose
 * blob no longer decrypts stays listed so the manager can report it as
 * needing a fresh sign-in instead of silently forgetting the instance.
 */

/** On-disk shape; `credential` is base64 of the KeyCipher blob, never plaintext. */
interface RemoteInstanceFile {
  schemaVersion: 1;
  instances: Array<RemoteInstanceRecord & { credential: string; pairing?: string }>;
}

export const REMOTE_INSTANCE_STORE_UNAVAILABLE =
  "omp-ui cannot store the credential: no OS credential store is available on this system.";

interface Entry {
  record: RemoteInstanceRecord;
  /** Decrypted credential; null when the blob would not decrypt. */
  credential: string | null;
  /** The blob as loaded, kept so a nickname rename never rewrites an undecryptable credential. */
  blob: string;
  /** Sealed proof of a pinned Fleet redemption, separate from the ordinary join secret. */
  pairing?: string;
  binding?: { localId: string; hostId: string; agentOnly: boolean; digest: string };
}

function pairingDigest(record: RemoteInstanceRecord, blob: string) {
  return createHash("sha256").update(JSON.stringify([
    "omp-ui:paired:v1", record.id, record.url, record.tlsFingerprint, blob,
  ])).digest("hex");
}

function isStoredInstance(value: unknown): value is RemoteInstanceFile["instances"][number] {
  if (value === null || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === "string" &&
    typeof v.nickname === "string" &&
    typeof v.url === "string" &&
    typeof v.addedAt === "string" &&
    typeof v.credential === "string" &&
    (v.tlsFingerprint === undefined || v.tlsFingerprint === null || typeof v.tlsFingerprint === "string")
  );
}

export class RemoteInstanceStore {
  private readonly entries: Entry[] = [];

  constructor(
    private readonly file: string,
    private readonly cipher: KeyCipher,
  ) {
    this.load();
  }

  private load(): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(this.file, "utf8"));
    } catch {
      return;
    }
    if (parsed === null || typeof parsed !== "object") return;
    const instances = (parsed as Partial<RemoteInstanceFile>).instances;
    if (!Array.isArray(instances)) return;
    for (const raw of instances) {
      if (!isStoredInstance(raw)) continue;
      const { credential: blob, pairing, ...record } = raw;
      let credential: string | null = null;
      try {
        const value = this.cipher.decrypt(Buffer.from(blob, "base64"));
        credential = value === "" ? null : value;
      } catch {
        // Wrong keyring, rotated master key, or a truncated file: kept, flagged.
      }
      const entry: Entry = { record, credential, blob };
      if (pairing !== undefined) {
        entry.pairing = pairing;
        try {
          const binding = JSON.parse(this.cipher.decrypt(Buffer.from(pairing, "base64")));
          if (binding?.digest === pairingDigest(record, blob) && typeof binding.localId === "string" &&
              typeof binding.hostId === "string" && typeof binding.agentOnly === "boolean") entry.binding = binding;
        } catch { /* Failed authentication: keep the entry for a fresh sign-in. */ }
        // Don't forward a stale secret on the general join socket either.
        if (!entry.binding) entry.credential = null;
      }
      this.entries.push(entry);
    }
  }

  /** 0600 — the file holds credentials even when the cipher is only obfuscation. */
  private save(): void {
    const data: RemoteInstanceFile = {
      schemaVersion: 1,
      instances: this.entries.map((e) => ({ ...e.record, credential: e.blob, pairing: e.pairing })),
    };
    writeTextAtomic(this.file, `${JSON.stringify(data, null, 2)}\n`, 0o600);
  }

  private encrypt(credential: string): string {
    if (!this.cipher.available) throw new Error(REMOTE_INSTANCE_STORE_UNAVAILABLE);
    return this.cipher.encrypt(credential).toString("base64");
  }

  private entry(id: string): Entry {
    const found = this.entries.find((e) => e.record.id === id);
    if (!found) throw new Error(`unknown instance ${id}`);
    return found;
  }

  /** True when the underlying credential cipher can encrypt and store new records. */
  get canStore(): boolean {
    return this.cipher.available;
  }

  /** Records in persisted order; credentials stay inside the store. */
  list(): RemoteInstanceRecord[] {
    return this.entries.map((e) => ({ ...e.record }));
  }

  /** Decrypted credential, or null when the blob would not decrypt (entry kept, flagged). */
  credential(id: string): string | null {
    return this.entries.find((e) => e.record.id === id)?.credential ?? null;
  }

  /** A token-shaped string entered manually (or loaded from a legacy join) is
   * not evidence of a pairing. Bind the sealed proof to both principals, the
   * exact encrypted blob, record, pin and endpoint used at redemption. */
  pairedCredential(localId: string, ref: PeerCredentialRef, agentOnly: boolean): string | null {
    const entry = this.entries.find(e => e.record.id === ref.credentialRef);
    if (!this.canStore || !entry?.binding || localId === ref.hostId || entry.binding.localId !== localId ||
        entry.record.url !== ref.origin || entry.record.tlsFingerprint !== ref.tlsFingerprint ||
        entry.binding.hostId !== ref.hostId || entry.binding.agentOnly !== agentOnly) return null;
    return entry.credential;
  }

  private seal(record: RemoteInstanceRecord, value: string | RedeemedFleetCredential): Entry {
    const credential = typeof value === "string" ? value : value.receipt.peerToken;
    const entry: Entry = { record, credential, blob: this.encrypt(credential) };
    if (typeof value !== "string" && FLEET_PEER_ID_PATTERN.test(value.receipt.peerId) &&
        /^ompui_peer_[\w-]{43}$/.test(credential) && record.tlsFingerprint && TLS_FINGERPRINT_PATTERN.test(record.tlsFingerprint) &&
        record.url.startsWith("https://") && URL.parse(record.url)?.origin === record.url) {
      entry.binding = { localId: value.localId, hostId: value.receipt.memberInstanceId,
        agentOnly: !!value.receipt.agentOnly, digest: pairingDigest(record, entry.blob) };
      entry.pairing = this.encrypt(JSON.stringify(entry.binding));
    }
    return entry;
  }

  add(record: RemoteInstanceRecord, credential: string | RedeemedFleetCredential): void {
    if (this.entries.some((e) => e.record.id === record.id)) {
      throw new Error(`instance ${record.id} already exists`);
    }
    this.entries.push(this.seal({ ...record }, credential));
    try { this.save(); } catch (error) { this.entries.pop(); throw error; }
  }

  update(
    id: string,
    patch: { nickname?: string; url?: string; credential?: string | RedeemedFleetCredential; tlsFingerprint?: string | null },
  ): void {
    const entry = this.entry(id);
    const record = { ...entry.record };
    if (patch.nickname !== undefined) record.nickname = patch.nickname;
    if (patch.url !== undefined) record.url = patch.url;
    if (patch.tlsFingerprint !== undefined) record.tlsFingerprint = patch.tlsFingerprint;
    if (entry.pairing && patch.credential === undefined &&
        (record.url !== entry.record.url || record.tlsFingerprint !== entry.record.tlsFingerprint)) {
      throw new Error("Pair again before changing the paired endpoint or pin");
    }
    const index = this.entries.indexOf(entry);
    this.entries[index] = patch.credential === undefined ? { ...entry, record } : this.seal(record, patch.credential);
    try { this.save(); } catch (error) { this.entries[index] = entry; throw error; }
  }

  remove(id: string): void {
    const index = this.entries.findIndex((e) => e.record.id === id);
    if (index === -1) return;
    this.entries.splice(index, 1);
    this.save();
  }
}
