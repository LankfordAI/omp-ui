import * as fs from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import {
  FLEET_LABEL_MAX, FLEET_PEER_ID_PATTERN, normalizeInstanceUrl, RemoteInstanceStore, validateTlsFingerprint,
  type FleetPeerStore, type KeyCipher, type PeerCredentialRef,
} from "@omp-ui/core";
import { redeemFleetPairingCode } from "@omp-ui/server";

const inviteName = /^agent-peer-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.invite$/i;

/** A private, operator-supplied one-time Fleet URL, never an environment secret,
 * bearer token or remotely supplied return invite. The filename pins the owner. */
function invite(file: string) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > 4096 || stat.nlink !== 1 || (process.platform !== "win32" &&
        (stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0))) return;
    const raw = fs.readFileSync(fd, "utf8").trim();
    const { origin, tlsFingerprint, pairingCode } = normalizeInstanceUrl(raw);
    const url = new URL(raw);
    if (!origin.startsWith("https://") || url.pathname !== "/" || url.hash || url.searchParams.size !== 2 ||
        !tlsFingerprint || !pairingCode || !/^[\w-]{43}$/.test(pairingCode)) return;
    return { origin, pairingCode, tlsFingerprint: validateTlsFingerprint(tlsFingerprint), stat };
  } finally { fs.closeSync(fd); }
}

/** The owner may pair before the other side knows its inbound peer ID. Neither
 * direction becomes usable until both IDs are explicitly approved in policy. */
export function litePeerCredentials(dataDir: string, localId: string, inbound: FleetPeerStore, cipher: KeyCipher) {
  const file = join(dataDir, "agent-peer-credentials.json");
  let store: RemoteInstanceStore | undefined;
  return {
    inbound,
    outbound(owner: string, ref: PeerCredentialRef) {
      if (owner !== localId || ref.credentialRef !== ref.hostId) return null;
      return store?.pairedCredential(owner, ref, true) ?? null;
    },
    async pair(signal: AbortSignal) {
      if (!cipher.available || signal.aborted) return false;
      const records = store = new RemoteInstanceStore(file, cipher);
      let changed = false;
      for (const name of fs.readdirSync(dataDir)) {
        const hostId = inviteName.exec(name)?.[1];
        if (!hostId || hostId === localId) continue;
        if (signal.aborted) break;
        try {
          const path = join(dataDir, name);
          const offer = invite(path);
          if (!offer) continue;
          const { origin, tlsFingerprint, pairingCode, stat } = offer;
          const receipt = await redeemFleetPairingCode(origin, {
            instanceId: localId, label: [...hostname()].slice(0, FLEET_LABEL_MAX).join(""), pairingCode, agentOnly: true,
          }, { tlsFingerprint, signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]) });
          if (signal.aborted || !receipt.agentOnly || receipt.memberInstanceId !== hostId ||
              !FLEET_PEER_ID_PATTERN.test(receipt.peerId) || !/^ompui_peer_[\w-]{43}$/.test(receipt.peerToken)) continue;
          const latest = fs.lstatSync(path);
          if (latest.dev !== stat.dev || latest.ino !== stat.ino || latest.ctimeMs !== stat.ctimeMs) continue;
          const credential = { localId, receipt };
          if (records.list().some(entry => entry.id === hostId)) {
            records.update(hostId, { url: origin, tlsFingerprint, credential });
          } else {
            records.add({ id: hostId, nickname: "Agent peer", addedAt: new Date().toISOString(), url: origin, tlsFingerprint }, credential);
          }
          changed = true;
          fs.unlinkSync(path);
        } catch {
          // Retain the file for replacement. Neither the URL nor a remote error
          // can be included in logs, service status or model context.
          if (!signal.aborted) console.warn("omp-ui-lite: agent pairing failed; check the private invite and TLS pin");
        }
      }
      return changed;
    },
  };
}
