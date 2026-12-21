import { FIREFOX_LIMITS, validateFirefoxWebUrl } from "@omp-ui/core/firefox-companion";

export interface InventoryTabItem {
  tabId: number;
  windowId: number;
  cookieStoreId: string;
  title: string;
  origin: string;
  active: boolean;
  discarded: boolean;
  shared: boolean;
}

export async function listNormalTabs(sharedTabIds: ReadonlySet<number>): Promise<InventoryTabItem[]> {
  const windows = await browser.windows.getAll({ windowTypes: ["normal"] });
  const normalWindowIds = new Set(
    windows.filter((w) => !w.incognito && typeof w.id === "number").map((w) => w.id as number),
  );
  const tabs = await browser.tabs.query({});
  const result: InventoryTabItem[] = [];
  for (const tab of tabs) {
    if (
      typeof tab.id !== "number" ||
      typeof tab.windowId !== "number" ||
      !normalWindowIds.has(tab.windowId) ||
      tab.incognito ||
      tab.hidden
    ) {
      continue;
    }
    const url = tab.url ?? "";
    const validated = validateFirefoxWebUrl(url);
    if (!validated.ok) continue;
    result.push({
      tabId: tab.id,
      windowId: tab.windowId,
      cookieStoreId: tab.cookieStoreId ?? "firefox-default",
      title: (tab.title ?? "").slice(0, 200),
      origin: validated.origin,
      active: tab.active === true,
      discarded: tab.discarded === true,
      shared: sharedTabIds.has(tab.id),
    });
  }
  return result;
}

export async function captureTabPreview(
  tabId: number,
  maxLongEdge = FIREFOX_LIMITS.maxPreviewLongEdgePx,
): Promise<{ jpegB64: string; width: number; height: number } | null> {
  const tab = await browser.tabs.get(tabId);
  if (!tab || tab.incognito || tab.discarded) return null;
  const w = tab.width ?? 1280;
  const h = tab.height ?? 800;
  const longEdge = Math.max(w, h, 1);
  const scale = longEdge > maxLongEdge ? maxLongEdge / longEdge : 1;
  const dataUrl = await browser.tabs.captureTab(tabId, {
    format: "jpeg",
    quality: FIREFOX_LIMITS.previewJpegQuality,
    scale,
  });
  const prefix = "data:image/jpeg;base64,";
  if (!dataUrl.startsWith(prefix)) return null;
  const jpegB64 = dataUrl.slice(prefix.length);
  const estBytes = Math.floor((jpegB64.length * 3) / 4);
  if (estBytes === 0 || estBytes > FIREFOX_LIMITS.maxImagePayloadBytes) return null;
  return {
    jpegB64,
    width: Math.max(1, Math.round(w * scale)),
    height: Math.max(1, Math.round(h * scale)),
  };
}

export async function createBackgroundTab(opts: {
  windowId: number;
  cookieStoreId: string;
  url: string;
}): Promise<{ tabId: number; windowId: number; cookieStoreId: string } | null> {
  const created = await browser.tabs.create({
    windowId: opts.windowId,
    cookieStoreId: opts.cookieStoreId,
    active: false,
    url: opts.url,
  });
  if (
    typeof created.id !== "number" ||
    created.windowId !== opts.windowId ||
    (created.cookieStoreId ?? "firefox-default") !== opts.cookieStoreId
  ) {
    return null;
  }
  return {
    tabId: created.id,
    windowId: created.windowId,
    cookieStoreId: created.cookieStoreId ?? "firefox-default",
  };
}
