import { useCallback, useEffect, useRef, useState } from "react";
import {
  decodeFirefoxFrame,
  FIREFOX_LIMITS,
  type FirefoxAccess,
} from "@omp-ui/core/firefox-companion";
import { firefoxBridge, onFirefoxFrame } from "../../backend";
import type {
  FirefoxInventoryItem,
  FirefoxSessionProjection,
  FirefoxSettingsProjection,
} from "../../../../firefox-protocol";
import { createFramePainter } from "../../lib/browser-pane-frame";
import { Button } from "../ui";

export function FirefoxPane({
  tabId,
  onClose,
}: {
  tabId: string;
  onClose: () => void;
}) {
  const [settings, setSettings] = useState<FirefoxSettingsProjection | null>(null);
  const [session, setSession] = useState<FirefoxSessionProjection | null>(null);
  const [selectedProfileId, setSelectedProfileId] = useState<string>("");
  const [inventory, setInventory] = useState<FirefoxInventoryItem[]>([]);
  const [selectedTabIds, setSelectedTabIds] = useState<number[]>([]);
  const [search, setSearch] = useState("");
  const [access, setAccess] = useState<FirefoxAccess>("view");
  const [allowCreate, setAllowCreate] = useState(false);
  const [allowImageResults, setAllowImageResults] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [frameAgeSec, setFrameAgeSec] = useState<number | null>(null);
  const lastFrameMsRef = useRef<number | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const painterRef = useRef<ReturnType<typeof createFramePainter> | null>(null);

  const refresh = useCallback(async () => {
    if (!firefoxBridge) return;
    const [sRes, sessRes] = await Promise.all([
      firefoxBridge.request({ kind: "settings" }),
      firefoxBridge.request({ kind: "sessionState", tabId }),
    ]);
    if (sRes.ok && "settings" in sRes) {
      setSettings(sRes.settings);
      if (!selectedProfileId && sRes.settings.profiles.length > 0) {
        const connected = sRes.settings.profiles.find((p) => p.connected) ?? sRes.settings.profiles[0]!;
        setSelectedProfileId(connected.pairingId);
      }
    }
    if (sessRes.ok && "session" in sessRes) {
      setSession(sessRes.session);
    }
  }, [tabId, selectedProfileId]);

  useEffect(() => {
    if (!firefoxBridge) return;
    void refresh();
    return firefoxBridge.onChange(() => {
      void refresh();
    });
  }, [refresh]);

  useEffect(() => {
    setInventory([]);
    setSelectedTabIds([]);
    if (!firefoxBridge || !selectedProfileId) return;
    if (session && session.phase !== "choosing" && session.phase !== "unpaired" && session.phase !== "offline") {
      return;
    }
    let cancelled = false;
    void firefoxBridge.request({ kind: "inventory", pairingId: selectedProfileId }).then((res) => {
      if (cancelled) return;
      if (res.ok && "tabs" in res) {
        setInventory(res.tabs);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [selectedProfileId, session?.phase]);

  // Visible-view lease renewal while watching/acting
  useEffect(() => {
    if (!firefoxBridge || !session) return;
    if (session.phase !== "watching" && session.phase !== "acting") return;
    const sendWatch = () => {
      if (document.visibilityState !== "visible") return;
      void firefoxBridge?.request({
        kind: "watch",
        tabId,
        expectedGeneration: session.generation,
      });
    };
    sendWatch();
    const timer = setInterval(sendWatch, FIREFOX_LIMITS.viewLeaseRenewMs);
    return () => clearInterval(timer);
  }, [tabId, session?.phase, session?.generation]);

  const phase = session?.phase ?? "unpaired";
  const isShared =
    phase === "watching" ||
    phase === "acting" ||
    phase === "paused" ||
    phase === "handoff" ||
    phase === "native";
  const showCanvas = isShared && phase !== "paused" && phase !== "handoff";

  // Frame painter for firefox:frame — re-attaches whenever the preview canvas mounts
  useEffect(() => {
    if (!showCanvas) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const painter = createFramePainter(
      canvas,
      () => {
        lastFrameMsRef.current = Date.now();
        setFrameAgeSec(0);
      },
      (bytes) => {
        const decoded = decodeFirefoxFrame(bytes);
        if (!decoded) return null;
        return {
          header: { width: decoded.header.width, height: decoded.header.height, dsf: 1 },
          jpeg: decoded.jpeg,
        };
      },
    );
    painterRef.current = painter;
    const unsub = onFirefoxFrame((frameTabId, bytes) => {
      if (frameTabId !== tabId) return;
      return painter.write(bytes);
    });
    return () => {
      unsub();
      painter.dispose();
      painterRef.current = null;
    };
  }, [tabId, showCanvas]);

  useEffect(() => {
    const timer = setInterval(() => {
      if (lastFrameMsRef.current !== null) {
        setFrameAgeSec(Math.floor((Date.now() - lastFrameMsRef.current) / 1000));
      }
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  if (!firefoxBridge) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-xs text-ink-faint">
        Firefox Companion is only available in the local desktop app.
      </div>
    );
  }

  const bridge = firefoxBridge;
  const handleShare = async () => {
    setError(null);
    const picked = inventory.filter((t) => selectedTabIds.includes(t.tabId) && !t.discarded);
    if (picked.length === 0) {
      setError("Select at least one non-discarded tab.");
      return;
    }
    const first = picked[0]!;
    const res = await bridge.request({
      kind: "grant",
      tabId,
      expectedGeneration: session?.generation ?? 0,
      pairingId: selectedProfileId,
      access,
      allowCreate,
      allowImageResults,
      createContext: allowCreate
        ? { windowId: first.windowId, cookieStoreId: first.cookieStoreId }
        : undefined,
      tabs: picked.map((t) => ({
        tabId: t.tabId,
        windowId: t.windowId,
        cookieStoreId: t.cookieStoreId,
        title: t.title,
        origin: t.origin,
      })),
    });
    if (!res.ok) setError(res.error);
    else await refresh();
  };

  const handlePause = async () => {
    await bridge.request({
      kind: "handoff",
      tabId,
      expectedGeneration: session?.generation ?? 0,
      reason: "User takeover",
    });
    await refresh();
  };

  const handleResume = async () => {
    await bridge.request({
      kind: "resume",
      tabId,
      expectedGeneration: session?.generation ?? 0,
    });
    await refresh();
  };

  const handleStop = async () => {
    lastFrameMsRef.current = null;
    setFrameAgeSec(null);
    await bridge.request({
      kind: "stop",
      tabId,
      expectedGeneration: session?.generation ?? 0,
    });
    await refresh();
  };


  const filteredInventory = inventory.filter((t) => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return t.title.toLowerCase().includes(q) || t.origin.toLowerCase().includes(q);
  });

  return (
    <div className="flex h-full flex-col bg-surface text-xs text-ink">
      <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-2">
        <div className="min-w-0 truncate font-medium">
          {isShared
            ? `${session?.profileLabel ?? "Firefox"} · ${phase}`
            : "Firefox Companion"}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {isShared && (phase === "watching" || phase === "acting") && (
            <Button size="sm" variant="ghost" onClick={() => void handlePause()}>
              Take over
            </Button>
          )}
          {isShared && (phase === "paused" || phase === "handoff") && (
            <Button size="sm" onClick={() => void handleResume()}>
              Resume
            </Button>
          )}
          {isShared && (
            <Button size="sm" variant="ghost" onClick={() => void handleStop()}>
              Stop
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>

      {error && (
        <div className="border-b border-red-500/30 bg-red-500/10 px-3 py-1.5 text-red-400">
          {error}
        </div>
      )}

      {!settings?.enabled ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-ink-faint">
          <p>Firefox Companion is turned off.</p>
          <p>Enable it under Settings → Features → Experimental → Firefox Companion.</p>
        </div>
      ) : !isShared ? (
        <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-3">
          <div className="flex items-center gap-2">
            <label htmlFor="ff-profile-select" className="text-ink-faint">
              Profile
            </label>
            <select
              id="ff-profile-select"
              className="flex-1 rounded border border-line bg-surface-raised px-2 py-1 text-xs"
              value={selectedProfileId}
              onChange={(e) => setSelectedProfileId(e.target.value)}
            >
              {settings.profiles.map((p) => (
                <option key={p.pairingId} value={p.pairingId}>
                  {p.label} ({p.connected ? "Connected" : "Offline"})
                </option>
              ))}
            </select>
          </div>

          <input
            type="search"
            placeholder="Filter tabs by title or origin..."
            className="rounded border border-line bg-surface-raised px-2 py-1 text-xs"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />

          <div className="flex-1 space-y-1 overflow-y-auto rounded border border-line bg-surface-raised p-2">
            {filteredInventory.length === 0 ? (
              <p className="p-2 text-ink-faint">No eligible tabs found in this profile.</p>
            ) : (
              filteredInventory.map((tab) => {
                const checked = selectedTabIds.includes(tab.tabId);
                return (
                  <label
                    key={tab.tabId}
                    className="flex cursor-pointer items-start gap-2 rounded px-1.5 py-1 hover:bg-surface"
                  >
                    <input
                      type="checkbox"
                      disabled={tab.discarded || tab.shared}
                      checked={checked}
                      onChange={(e) => {
                        setSelectedTabIds((prev) =>
                          e.target.checked
                            ? [...prev, tab.tabId]
                            : prev.filter((id) => id !== tab.tabId),
                        );
                      }}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium">{tab.title || tab.origin}</div>
                      <div className="truncate text-[11px] text-ink-faint">
                        {tab.origin} · {tab.cookieStoreId}
                        {tab.discarded ? " · Discarded (restore in Firefox first)" : ""}
                        {tab.shared ? " · Already shared" : ""}
                      </div>
                    </div>
                  </label>
                );
              })
            )}
          </div>

          <div className="space-y-1.5 rounded border border-line bg-surface-raised p-2.5">
            <div className="flex items-center gap-3">
              <label className="flex items-center gap-1.5">
                <input
                  type="radio"
                  name="ff-access"
                  checked={access === "view"}
                  onChange={() => setAccess("view")}
                />
                <span>View only</span>
              </label>
              <label className="flex items-center gap-1.5">
                <input
                  type="radio"
                  name="ff-access"
                  checked={access === "interact"}
                  onChange={() => setAccess("interact")}
                />
                <span>Interact</span>
              </label>
            </div>
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={allowCreate}
                onChange={(e) => setAllowCreate(e.target.checked)}
              />
              <span>Allow opening background tabs in the selected container</span>
            </label>
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={allowImageResults}
                onChange={(e) => setAllowImageResults(e.target.checked)}
              />
              <span>Allow sending screenshots to the model provider (may include sensitive content)</span>
            </label>
            <p className="text-[11px] text-ink-faint">
              Shared page text and explicitly enabled screenshots are sent to this session&apos;s model provider and persisted in the local transcript.
            </p>
            <Button size="sm" onClick={() => void handleShare()}>
              Share with this session
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-1 flex-col overflow-hidden">
          <div className="flex items-center justify-between border-b border-line bg-surface-raised px-3 py-1.5 text-[11px] text-ink-faint">
            <span>
              {session?.tabs.length ?? 0} shared tab(s)
              {session?.lastActionSummary ? ` · Last: ${session.lastActionSummary}` : ""}
            </span>
            <span>{frameAgeSec !== null ? `Preview ${frameAgeSec}s ago` : "Waiting for preview"}</span>
          </div>
          {phase === "paused" || phase === "handoff" ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
              <p className="font-medium text-ink">Paused for human control</p>
              {session?.handoffReason && (
                <p className="text-ink-faint">{session.handoffReason}</p>
              )}
              <p className="text-ink-faint">
                Complete sign-in or sensitive steps in Firefox, then click Resume.
              </p>
            </div>
          ) : (
            <div className="relative flex flex-1 items-center justify-center overflow-hidden bg-black/20">
              <canvas ref={canvasRef} className="max-h-full max-w-full object-contain" />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
