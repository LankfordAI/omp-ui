import {
  FIREFOX_LIMITS,
  FIREFOX_PROTOCOL_VERSION,
  FIREFOX_WS_PATH,
  parseFirefoxEnvelope,
  type FirefoxEnvelope,
} from "@omp-ui/core/firefox-companion";
import { captureTabPreview, createBackgroundTab, listNormalTabs } from "./tabs";
import {
  clearPairingKey,
  decryptEnvelope,
  deriveSessionKeys,
  encryptEnvelope,
  fromBase64,
  importHkdfBaseKey,
  loadPairingKey,
  nextReconnectDelayMs,
  parseInvitationCode,
  randomBytes,
  savePairingKey,
  toBase64,
  type DerivedSessionKeys,
} from "./transport";

interface StoredPairingMeta {
  installationId: string;
  pairingId: string;
  label: string;
  port: number;
  consented: boolean;
}

interface PendingPairingState {
  port: number;
  inviteId: string;
  label: string;
  verificationHex: string;
  ws: WebSocket;
  keys: DerivedSessionKeys;
  c2sSeq: number;
  s2cSeq: number;
}

interface SharedTabGrant {
  grantId: string;
  tabHandle: string;
  tabId: number;
  access: "view" | "interact";
  allowedOrigins: Set<string>;
  agentCreated: boolean;
  docPort: browser.runtime.Port | null;
  docNonce: string | null;
  revision: number;
}

const META_STORAGE_KEY = "ompFirefoxCompanionMeta";

let meta: StoredPairingMeta | null = null;
let pendingPairing: PendingPairingState | null = null;
let socket: WebSocket | null = null;
let sessionKeys: DerivedSessionKeys | null = null;
let connectionId = "";
let c2sSeq = 0;
let s2cSeq = 0;
let sendChain: Promise<void> = Promise.resolve();
let reconnectAttempt = 0;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
let lastPongMs = 0;

const sharedByTabId = new Map<number, SharedTabGrant>();
const sharedByHandle = new Map<string, SharedTabGrant>();
const pendingContentCalls = new Map<
  string,
  { resolve: (res: { ok: boolean; body: Record<string, unknown> }) => void; timer: ReturnType<typeof setTimeout> }
>();

async function loadMeta(): Promise<StoredPairingMeta | null> {
  const res = await browser.storage.local.get(META_STORAGE_KEY);
  const raw = res[META_STORAGE_KEY] as StoredPairingMeta | undefined;
  return raw ?? null;
}

async function saveMeta(next: StoredPairingMeta | null): Promise<void> {
  meta = next;
  if (next === null) {
    await browser.storage.local.remove(META_STORAGE_KEY);
  } else {
    await browser.storage.local.set({ [META_STORAGE_KEY]: next });
  }
}

function updateBadge(): void {
  const count = sharedByTabId.size;
  void browser.browserAction.setBadgeText({ text: count > 0 ? "•" : "" });
  void browser.browserAction.setBadgeBackgroundColor({ color: "#38BDF8" });
}

function clearAllGrants(reason: string): void {
  for (const grant of sharedByTabId.values()) {
    try {
      grant.docPort?.disconnect();
    } catch {
      // ignore
    }
  }
  sharedByTabId.clear();
  sharedByHandle.clear();
  for (const [id, pending] of pendingContentCalls.entries()) {
    clearTimeout(pending.timer);
    pending.resolve({ ok: false, body: { error: "not_shared", message: reason } });
    pendingContentCalls.delete(id);
  }
  updateBadge();
}

function sendEncrypted(payload: FirefoxEnvelope): Promise<void> {
  const ws = socket;
  const keys = sessionKeys;
  if (!ws || ws.readyState !== WebSocket.OPEN || !keys) return Promise.resolve();
  const next = sendChain.then(async () => {
    if (socket !== ws || ws.readyState !== WebSocket.OPEN || sessionKeys !== keys) return;
    const seq = c2sSeq;
    c2sSeq += 1;
    const frame = await encryptEnvelope(keys.c2sKey, keys.c2sInfo, seq, payload);
    if (socket === ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(frame));
    }
  });
  sendChain = next.catch(() => {});
  return next;
}

async function ensureContentPort(grant: SharedTabGrant): Promise<browser.runtime.Port | null> {
  if (grant.docPort) return grant.docPort;
  try {
    await browser.scripting.executeScript({
      target: { tabId: grant.tabId },
      files: ["content.js"],
    });
  } catch {
    return null;
  }
  // Wait briefly for content port connection
  for (let i = 0; i < 20; i += 1) {
    if (grant.docPort) return grant.docPort;
    await new Promise((r) => setTimeout(r, 50));
  }
  return grant.docPort;
}

async function callContent(
  grant: SharedTabGrant,
  op: string,
  params: Record<string, unknown>,
  timeoutMs: number,
): Promise<{ ok: boolean; body: Record<string, unknown> }> {
  const port = await ensureContentPort(grant);
  if (!port) {
    return { ok: false, body: { error: "unsupported", message: "Content bridge unavailable on this page." } };
  }
  const id = crypto.randomUUID();
  const { promise, resolve } = Promise.withResolvers<{ ok: boolean; body: Record<string, unknown> }>();
  const timer = setTimeout(() => {
    pendingContentCalls.delete(id);
    resolve({ ok: false, body: { error: "outcome_unknown", message: "Content operation timed out." } });
  }, timeoutMs);
  pendingContentCalls.set(id, { resolve, timer });
  port.postMessage({ id, op, ...params });
  return promise;
}

async function handleEnvelope(env: FirefoxEnvelope): Promise<void> {
  if (env.kind === "pong") {
    lastPongMs = Date.now();
    return;
  }

  if (env.kind === "revoke") {
    if (env.grant) {
      for (const [tabId, g] of Array.from(sharedByTabId.entries())) {
        if (g.grantId !== env.grant) continue;
        try {
          g.docPort?.disconnect();
        } catch {
          // ignore
        }
        sharedByTabId.delete(tabId);
        sharedByHandle.delete(g.tabHandle);
      }
      updateBadge();
    } else {
      clearAllGrants("Revoked by omp-ui.");
    }
    return;
  }

  if (env.kind === "inventory") {
    const tabs = await listNormalTabs(new Set(sharedByTabId.keys()));
    await sendEncrypted({
      v: FIREFOX_PROTOCOL_VERSION,
      kind: "reply",
      id: env.id,
      connection: connectionId,
      body: { ok: true, tabs },
    });
    return;
  }

  if (env.kind === "share") {
    const grantId = String(env.body.grantId ?? "");
    const access = env.body.access === "interact" ? "interact" : "view";
    const items = Array.isArray(env.body.tabs)
      ? (env.body.tabs as Array<{ tabId: number; tabHandle: string; origin: string }>)
      : [];
    for (const [tabId, g] of Array.from(sharedByTabId.entries())) {
      if (g.grantId !== grantId) continue;
      try {
        g.docPort?.disconnect();
      } catch {
        // ignore
      }
      sharedByTabId.delete(tabId);
      sharedByHandle.delete(g.tabHandle);
    }
    for (const item of items) {
      const grant: SharedTabGrant = {
        grantId,
        tabHandle: item.tabHandle,
        tabId: item.tabId,
        access,
        allowedOrigins: new Set([item.origin]),
        agentCreated: false,
        docPort: null,
        docNonce: null,
        revision: 1,
      };
      sharedByTabId.set(item.tabId, grant);
      sharedByHandle.set(item.tabHandle, grant);
    }
    updateBadge();
    await sendEncrypted({
      v: FIREFOX_PROTOCOL_VERSION,
      kind: "reply",
      id: env.id,
      connection: connectionId,
      grant: grantId,
      body: { ok: true, sharedCount: sharedByTabId.size },
    });
    return;
  }

  if (env.kind === "preview") {
    const tabHandle = String(env.body.tab ?? "");
    const grant = sharedByHandle.get(tabHandle);
    if (!grant) {
      await sendEncrypted({
        v: FIREFOX_PROTOCOL_VERSION,
        kind: "reply",
        id: env.id,
        connection: connectionId,
        body: { ok: false, error: "not_shared" },
      });
      return;
    }
    const shot = await captureTabPreview(grant.tabId);
    await sendEncrypted({
      v: FIREFOX_PROTOCOL_VERSION,
      kind: "reply",
      id: env.id,
      connection: connectionId,
      grant: grant.grantId,
      body: shot
        ? { ok: true, jpegB64: shot.jpegB64, width: shot.width, height: shot.height, revision: grant.revision }
        : { ok: false, error: "unsupported" },
    });
    return;
  }

  if (env.kind === "command") {
    const op = String(env.body.op ?? "");
    if (op === "open") {
      const windowId = Number(env.body.windowId);
      const cookieStoreId = String(env.body.cookieStoreId ?? "firefox-default");
      const url = String(env.body.url ?? "");
      const tabHandle = String(env.body.tabHandle ?? crypto.randomUUID());
      const grantId = String(env.grant ?? "");
      const created = await createBackgroundTab({ windowId, cookieStoreId, url });
      if (!created) {
        await sendEncrypted({
          v: FIREFOX_PROTOCOL_VERSION,
          kind: "reply",
          id: env.id,
          connection: connectionId,
          body: { ok: false, error: "unsupported", message: "Failed to create background tab in context." },
        });
        return;
      }
      const origin = new URL(url).origin;
      const grant: SharedTabGrant = {
        grantId,
        tabHandle,
        tabId: created.tabId,
        access: "interact",
        allowedOrigins: new Set([origin]),
        agentCreated: true,
        docPort: null,
        docNonce: null,
        revision: 1,
      };
      sharedByTabId.set(created.tabId, grant);
      sharedByHandle.set(tabHandle, grant);
      updateBadge();
      await sendEncrypted({
        v: FIREFOX_PROTOCOL_VERSION,
        kind: "reply",
        id: env.id,
        connection: connectionId,
        grant: grantId,
        body: { ok: true, tabHandle, tabId: created.tabId, cookieStoreId: created.cookieStoreId },
      });
      return;
    }

    const tabHandle = String(env.body.tab ?? "");
    const grant = sharedByHandle.get(tabHandle);
    if (!grant) {
      await sendEncrypted({
        v: FIREFOX_PROTOCOL_VERSION,
        kind: "reply",
        id: env.id,
        connection: connectionId,
        body: { ok: false, error: "not_shared" },
      });
      return;
    }

    if (op === "navigate") {
      const url = String(env.body.url ?? "");
      await browser.tabs.update(grant.tabId, { url });
      grant.revision += 1;
      await sendEncrypted({
        v: FIREFOX_PROTOCOL_VERSION,
        kind: "reply",
        id: env.id,
        connection: connectionId,
        grant: grant.grantId,
        body: { ok: true, url, revision: grant.revision },
      });
      return;
    }

    if (op === "back") {
      await browser.tabs.goBack(grant.tabId);
      grant.revision += 1;
      await sendEncrypted({
        v: FIREFOX_PROTOCOL_VERSION,
        kind: "reply",
        id: env.id,
        connection: connectionId,
        grant: grant.grantId,
        body: { ok: true, revision: grant.revision },
      });
      return;
    }

    if (op === "forward") {
      await browser.tabs.goForward(grant.tabId);
      grant.revision += 1;
      await sendEncrypted({
        v: FIREFOX_PROTOCOL_VERSION,
        kind: "reply",
        id: env.id,
        connection: connectionId,
        grant: grant.grantId,
        body: { ok: true, revision: grant.revision },
      });
      return;
    }

    if (op === "reload") {
      await browser.tabs.reload(grant.tabId);
      grant.revision += 1;
      await sendEncrypted({
        v: FIREFOX_PROTOCOL_VERSION,
        kind: "reply",
        id: env.id,
        connection: connectionId,
        grant: grant.grantId,
        body: { ok: true, revision: grant.revision },
      });
      return;
    }

    if (op === "close") {
      if (!grant.agentCreated) {
        await sendEncrypted({
          v: FIREFOX_PROTOCOL_VERSION,
          kind: "reply",
          id: env.id,
          connection: connectionId,
          grant: grant.grantId,
          body: { ok: false, error: "permission_required", message: "Cannot close a user-owned tab." },
        });
        return;
      }
      await browser.tabs.remove(grant.tabId);
      sharedByTabId.delete(grant.tabId);
      sharedByHandle.delete(grant.tabHandle);
      updateBadge();
      await sendEncrypted({
        v: FIREFOX_PROTOCOL_VERSION,
        kind: "reply",
        id: env.id,
        connection: connectionId,
        grant: grant.grantId,
        body: { ok: true },
      });
      return;
    }

    if (op === "screenshot") {
      const shot = await captureTabPreview(grant.tabId);
      await sendEncrypted({
        v: FIREFOX_PROTOCOL_VERSION,
        kind: "reply",
        id: env.id,
        connection: connectionId,
        grant: grant.grantId,
        body: shot
          ? { ok: true, jpegB64: shot.jpegB64, width: shot.width, height: shot.height }
          : { ok: false, error: "unsupported" },
      });
      return;
    }

    const timeoutMs = op === "snapshot" ? FIREFOX_LIMITS.readTimeoutMs : FIREFOX_LIMITS.actionTimeoutMs;
    const res = await callContent(grant, op, env.body, timeoutMs);
    await sendEncrypted({
      v: FIREFOX_PROTOCOL_VERSION,
      kind: "reply",
      id: env.id,
      connection: connectionId,
      grant: grant.grantId,
      body: { ok: res.ok, ...res.body },
    });
  }
}

function stopHeartbeat(): void {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}

function scheduleReconnect(): void {
  if (!meta || reconnectTimer) return;
  const delay = nextReconnectDelayMs(reconnectAttempt);
  reconnectAttempt += 1;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    void connectPaired();
  }, delay);
}

async function connectPaired(): Promise<void> {
  if (!meta) return;
  const baseKey = await loadPairingKey();
  if (!baseKey) return;
  if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
    return;
  }

  const ws = new WebSocket(`ws://127.0.0.1:${meta.port}${FIREFOX_WS_PATH}`);
  socket = ws;
  const clientNonce = randomBytes(32);
  let stage: "hello" | "challenge" | "open" = "hello";
  let recvChain: Promise<void> = Promise.resolve();

  ws.onopen = () => {
    ws.send(
      JSON.stringify({
        type: "pair_auth",
        v: FIREFOX_PROTOCOL_VERSION,
        pairingId: meta!.pairingId,
        installationId: meta!.installationId,
        clientNonceB64: toBase64(clientNonce),
      }),
    );
    stage = "challenge";
  };

  ws.onmessage = (event) => {
    const rawData = String(event.data);
    recvChain = recvChain
      .then(async () => {
        if (socket !== ws || ws.readyState !== WebSocket.OPEN) return;
        const msg = JSON.parse(rawData) as Record<string, unknown>;
        if (stage === "challenge") {
        if (msg.type !== "server_challenge" || typeof msg.serverNonceB64 !== "string") {
          ws.close();
          return;
        }
        const serverNonce = fromBase64(msg.serverNonceB64);
        const keys = await deriveSessionKeys(baseKey, meta!.pairingId, clientNonce, serverNonce);
        const challenge = (await decryptEnvelope(
          keys.s2cKey,
          keys.s2cInfo,
          0,
          msg.frame as { seq: number; ct: string },
        )) as { clientNonceB64?: string; connectionId?: string };
        if (
          challenge.clientNonceB64 !== toBase64(clientNonce) ||
          typeof challenge.connectionId !== "string"
        ) {
          ws.close();
          return;
        }
        sessionKeys = keys;
        connectionId = challenge.connectionId;
        c2sSeq = 0;
        s2cSeq = 1;
        const confirmFrame = await encryptEnvelope(keys.c2sKey, keys.c2sInfo, 0, {
          serverNonceB64: msg.serverNonceB64,
        });
        c2sSeq = 1;
        ws.send(JSON.stringify({ type: "client_confirm", frame: confirmFrame }));
        stage = "open";
        reconnectAttempt = 0;
        lastPongMs = Date.now();
        stopHeartbeat();
        heartbeatTimer = setInterval(() => {
          if (Date.now() - lastPongMs > FIREFOX_LIMITS.heartbeatTimeoutMs) {
            ws.close();
            return;
          }
          void sendEncrypted({
            v: FIREFOX_PROTOCOL_VERSION,
            kind: "ping",
            id: crypto.randomUUID(),
            connection: connectionId,
            body: {},
          });
        }, FIREFOX_LIMITS.heartbeatIntervalMs);
        return;
      }

      if (stage === "open" && sessionKeys) {
        const plain = await decryptEnvelope(
          sessionKeys.s2cKey,
          sessionKeys.s2cInfo,
          s2cSeq,
          msg as { seq: number; ct: string },
        );
        s2cSeq += 1;
        const env = parseFirefoxEnvelope(plain);
        if (env) {
          void handleEnvelope(env).catch((err) => {
            if (
              env.kind === "inventory" ||
              env.kind === "share" ||
              env.kind === "preview" ||
              env.kind === "command"
            ) {
              void sendEncrypted({
                v: FIREFOX_PROTOCOL_VERSION,
                kind: "reply",
                id: env.id,
                connection: connectionId,
                ...(env.grant ? { grant: env.grant } : {}),
                body: {
                  ok: false,
                  error: "unsupported",
                  message: err instanceof Error ? err.message : "Firefox command failed.",
                },
              });
            }
          });
        }
      }
      })
      .catch(() => {
        ws.close();
      });
  };

  ws.onclose = () => {
    stopHeartbeat();
    clearAllGrants("Connection closed.");
    if (socket === ws) {
      socket = null;
      sessionKeys = null;
      connectionId = "";
    }
    scheduleReconnect();
  };
}

browser.runtime.onConnect.addListener((port) => {
  if (!port.name.startsWith("omp-doc:")) return;
  const tabId = port.sender?.tab?.id;
  if (typeof tabId !== "number") {
    port.disconnect();
    return;
  }
  const grant = sharedByTabId.get(tabId);
  if (!grant) {
    port.disconnect();
    return;
  }
  grant.docPort = port;
  grant.docNonce = port.name.slice("omp-doc:".length);

  port.onMessage.addListener((msg: unknown) => {
    const rec = msg as { type?: string; id?: string; ok?: boolean; body?: Record<string, unknown> };
    if (rec.type === "reply" && typeof rec.id === "string") {
      const pending = pendingContentCalls.get(rec.id);
      if (pending) {
        clearTimeout(pending.timer);
        pendingContentCalls.delete(rec.id);
        pending.resolve({ ok: rec.ok === true, body: rec.body ?? {} });
      }
    } else if (rec.type === "human_activity") {
      void sendEncrypted({
        v: FIREFOX_PROTOCOL_VERSION,
        kind: "pause",
        id: crypto.randomUUID(),
        connection: connectionId,
        grant: grant.grantId,
        body: { tab: grant.tabHandle, reason: "human_activity" },
      });
    } else if (rec.type === "pagehide") {
      grant.revision += 1;
      grant.docPort = null;
      grant.docNonce = null;
    }
  });

  port.onDisconnect.addListener(() => {
    if (grant.docPort === port) {
      grant.docPort = null;
      grant.docNonce = null;
    }
  });
});

browser.tabs.onRemoved.addListener((tabId) => {
  const grant = sharedByTabId.get(tabId);
  if (!grant) return;
  sharedByTabId.delete(tabId);
  sharedByHandle.delete(grant.tabHandle);
  updateBadge();
  void sendEncrypted({
    v: FIREFOX_PROTOCOL_VERSION,
    kind: "change",
    id: crypto.randomUUID(),
    connection: connectionId,
    grant: grant.grantId,
    body: { event: "tab_removed", tab: grant.tabHandle },
  });
});

browser.runtime.onMessage.addListener(async (msg: unknown) => {
  const req = msg as Record<string, unknown>;
  if (req.type === "get_status") {
    return {
      paired: meta !== null,
      connected: socket?.readyState === WebSocket.OPEN && sessionKeys !== null,
      label: meta?.label ?? "",
      sharedCount: sharedByTabId.size,
      consented: meta?.consented ?? false,
      pendingVerification: pendingPairing?.verificationHex ?? null,
    };
  }

  if (req.type === "stop_all") {
    clearAllGrants("Stopped by user from Firefox.");
    await sendEncrypted({
      v: FIREFOX_PROTOCOL_VERSION,
      kind: "revoke",
      id: crypto.randomUUID(),
      connection: connectionId,
      body: { reason: "user_stop_in_firefox" },
    });
    return { ok: true };
  }

  if (req.type === "start_pairing") {
    const invite = parseInvitationCode(String(req.code ?? ""));
    const label = String(req.label ?? "").trim() || "Firefox";
    if (!invite) {
      return { ok: false, error: "Invalid invitation code." };
    }
    const baseKey = await importHkdfBaseKey(fromBase64(invite.secretB64), false);
    const clientNonce = randomBytes(32);
    const installationId = meta?.installationId ?? crypto.randomUUID();
    const ws = new WebSocket(`ws://127.0.0.1:${invite.port}${FIREFOX_WS_PATH}`);

    const { promise, resolve } = Promise.withResolvers<{ ok: boolean; verificationHex?: string; error?: string }>();
    const timer = setTimeout(() => {
      ws.close();
      resolve({ ok: false, error: "Pairing handshake timed out." });
    }, FIREFOX_LIMITS.handshakeTimeoutMs);

    ws.onopen = () => {
      ws.send(
        JSON.stringify({
          type: "invite_hello",
          v: FIREFOX_PROTOCOL_VERSION,
          inviteId: invite.id,
          installationId,
          label,
          clientNonceB64: toBase64(clientNonce),
        }),
      );
    };

    ws.onmessage = async (event) => {
      try {
        const data = JSON.parse(String(event.data)) as Record<string, unknown>;
        if (data.type === "server_challenge" && typeof data.serverNonceB64 === "string") {
          const serverNonce = fromBase64(data.serverNonceB64);
          const keys = await deriveSessionKeys(baseKey, invite.id, clientNonce, serverNonce);
          const challenge = (await decryptEnvelope(
            keys.s2cKey,
            keys.s2cInfo,
            0,
            data.frame as { seq: number; ct: string },
          )) as { clientNonceB64?: string };
          if (challenge.clientNonceB64 !== toBase64(clientNonce)) {
            clearTimeout(timer);
            ws.close();
            resolve({ ok: false, error: "Challenge mismatch." });
            return;
          }
          const confirmFrame = await encryptEnvelope(keys.c2sKey, keys.c2sInfo, 0, {
            serverNonceB64: data.serverNonceB64,
          });
          ws.send(JSON.stringify({ type: "client_confirm", frame: confirmFrame }));
          pendingPairing = {
            port: invite.port,
            inviteId: invite.id,
            label,
            verificationHex: keys.verificationHex,
            ws,
            keys,
            c2sSeq: 1,
            s2cSeq: 1,
          };
          clearTimeout(timer);
          resolve({ ok: true, verificationHex: keys.verificationHex });
        } else if (pendingPairing && data.seq !== undefined && typeof data.ct === "string") {
          const plain = (await decryptEnvelope(
            pendingPairing.keys.s2cKey,
            pendingPairing.keys.s2cInfo,
            pendingPairing.s2cSeq,
            data as { seq: number; ct: string },
          )) as { type?: string; pairingId?: string; secretB64?: string };
          pendingPairing.s2cSeq += 1;
          if (plain.type === "provision" && plain.pairingId && plain.secretB64) {
            const permanentKey = await importHkdfBaseKey(fromBase64(plain.secretB64), false);
            await savePairingKey(permanentKey);
            await saveMeta({
              installationId,
              pairingId: plain.pairingId,
              label: pendingPairing.label,
              port: pendingPairing.port,
              consented: true,
            });
            const ack = await encryptEnvelope(
              pendingPairing.keys.c2sKey,
              pendingPairing.keys.c2sInfo,
              pendingPairing.c2sSeq,
              { type: "provision_ack", pairingId: plain.pairingId },
            );
            pendingPairing.c2sSeq += 1;
            ws.send(JSON.stringify(ack));
            pendingPairing = null;
            ws.close();
            void connectPaired();
          }
        }
      } catch {
        clearTimeout(timer);
        ws.close();
        resolve({ ok: false, error: "Handshake failed." });
      }
    };

    ws.onerror = () => {
      clearTimeout(timer);
      resolve({ ok: false, error: "Could not reach omp-ui on 127.0.0.1." });
    };

    return promise;
  }

  if (req.type === "confirm_pairing") {
    if (!pendingPairing) return { ok: false, error: "No pending pairing." };
    const frame = await encryptEnvelope(
      pendingPairing.keys.c2sKey,
      pendingPairing.keys.c2sInfo,
      pendingPairing.c2sSeq,
      { type: "client_approved" },
    );
    pendingPairing.c2sSeq += 1;
    pendingPairing.ws.send(JSON.stringify(frame));
    return { ok: true };
  }

  if (req.type === "unpair") {
    clearAllGrants("Unpaired by user.");
    if (socket) {
      socket.close();
      socket = null;
    }
    await clearPairingKey();
    await saveMeta(null);
    return { ok: true };
  }

  return { ok: false, error: "Unknown message" };
});

void loadMeta().then((loaded) => {
  meta = loaded;
  if (meta) {
    void connectPaired();
  }
});
