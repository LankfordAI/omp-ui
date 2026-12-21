import { FIREFOX_LIMITS } from "@omp-ui/core/firefox-companion";

// Isolated Electron utilityProcess worker for Firefox Companion native add-on UI.
// Loads @crowecawcaw/xa11y only inside this worker; communicates solely via process.parentPort.

type WorkerReq =
  | { id: string; op: "check_readiness" }
  | { id: string; op: "arm_window"; marker: string }
  | { id: string; op: "extension_open"; buttonId: string }
  | { id: string; op: "extension_snapshot" }
  | { id: string; op: "extension_press"; ref: string }
  | { id: string; op: "extension_fill"; ref: string; value: string }
  | { id: string; op: "reset" };

interface Xa11yElement {
  role?: string;
  name?: string;
  description?: string;
  enabled?: boolean;
  password?: boolean;
  checked?: boolean;
  expanded?: boolean;
  checkAlive?: () => boolean;
  sameAs?: (other: Xa11yElement) => boolean;
  children?: () => Xa11yElement[];
  press?: () => void;
  setValue?: (val: string) => void;
}

interface Xa11yModule {
  App?: {
    foreground?: (opts?: { timeout?: number }) => {
      name?: string;
      windows?: () => Xa11yElement[];
    } | null;
  };
}

let xa11y: Xa11yModule | null = null;
let xa11yLoadError: string | null = null;
let armedWindow: Xa11yElement | null = null;
const approvedButtons = new Map<string, Xa11yElement>();
let activePanel: Xa11yElement | null = null;
const panelRefs = new Map<string, Xa11yElement>();

function loadXa11y(): Xa11yModule | null {
  if (xa11y) return xa11y;
  if (xa11yLoadError) return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    xa11y = require("@crowecawcaw/xa11y") as Xa11yModule;
    return xa11y;
  } catch (err) {
    xa11yLoadError = err instanceof Error ? err.message : String(err);
    return null;
  }
}

function resetState(): void {
  armedWindow = null;
  approvedButtons.clear();
  activePanel = null;
  panelRefs.clear();
}

function collectNodes(
  root: Xa11yElement,
  maxDepth: number,
  maxNodes: number,
): Array<{ ref: string; role: string; name: string; checked?: boolean; expanded?: boolean }> {
  panelRefs.clear();
  const out: Array<{ ref: string; role: string; name: string; checked?: boolean; expanded?: boolean }> = [];
  const walk = (el: Xa11yElement, depth: number) => {
    if (depth > maxDepth || out.length >= maxNodes) return;
    if (el.password) return;
    const ref = `n${out.length + 1}`;
    panelRefs.set(ref, el);
    out.push({
      ref,
      role: String(el.role ?? "unknown"),
      name: String(el.name ?? "").slice(0, 120),
      ...(typeof el.checked === "boolean" ? { checked: el.checked } : {}),
      ...(typeof el.expanded === "boolean" ? { expanded: el.expanded } : {}),
    });
    const kids = typeof el.children === "function" ? el.children() : [];
    for (const kid of kids) {
      if (out.length >= maxNodes) break;
      walk(kid, depth + 1);
    }
  };
  walk(root, 0);
  return out;
}

async function handleRequest(req: WorkerReq): Promise<{ ok: boolean; body: Record<string, unknown> }> {
  if (req.op === "reset") {
    resetState();
    return { ok: true, body: {} };
  }

  const mod = loadXa11y();
  if (req.op === "check_readiness") {
    return {
      ok: mod !== null,
      body: {
        available: mod !== null,
        platform: process.platform,
        error: xa11yLoadError,
      },
    };
  }

  if (!mod || !mod.App?.foreground) {
    return {
      ok: false,
      body: { error: "unsupported", message: xa11yLoadError ?? "Native accessibility unavailable." },
    };
  }

  if (req.op === "arm_window") {
    resetState();
    const fg = mod.App.foreground({ timeout: 500 });
    if (!fg || !fg.windows) {
      return { ok: false, body: { error: "handoff_required", message: "No foreground Firefox window detected." } };
    }
    const wins = fg.windows();
    if (wins.length !== 1) {
      return {
        ok: false,
        body: { error: "handoff_required", message: "Expected exactly one active Firefox window." },
      };
    }
    const win = wins[0]!;
    // Search browser chrome toolbars (excluding page documents) for the unique marker
    let matched = false;
    const scan = (el: Xa11yElement, depth: number) => {
      if (depth > 8) return;
      const role = String(el.role ?? "").toLowerCase();
      if (role === "document" || role === "webarea") return;
      if (
        (typeof el.name === "string" && el.name.includes(req.marker)) ||
        (typeof el.description === "string" && el.description.includes(req.marker))
      ) {
        matched = true;
      }
      if (role === "pushbutton" || role === "button") {
        const label = String(el.name ?? "").trim();
        const desc = String(el.description ?? "").trim();
        if (label.includes(req.marker) || desc.includes(req.marker)) {
          approvedButtons.set(`ext_${approvedButtons.size + 1}`, el);
        }
      }
      const kids = typeof el.children === "function" ? el.children() : [];
      for (const kid of kids) scan(kid, depth + 1);
    };
    scan(win, 0);
    if (!matched) {
      resetState();
      return {
        ok: false,
        body: { error: "unsupported", message: "Could not verify Firefox Companion toolbar marker." },
      };
    }
    armedWindow = win;
    const buttons = Array.from(approvedButtons.entries()).map(([id, el]) => ({
      id,
      name: String(el.name ?? "").slice(0, 80),
    }));
    return { ok: true, body: { buttons } };
  }

  if (!armedWindow || (armedWindow.checkAlive && !armedWindow.checkAlive())) {
    resetState();
    return { ok: false, body: { error: "stale", message: "Armed Firefox window is no longer valid." } };
  }

  if (req.op === "extension_open") {
    const btn = approvedButtons.get(req.buttonId);
    if (!btn || (btn.checkAlive && !btn.checkAlive()) || typeof btn.press !== "function") {
      return { ok: false, body: { error: "stale", message: "Approved extension button unavailable." } };
    }
    btn.press();
    // Locate the opened extension popup/panel in the armed Firefox window's accessibility tree.
    let foundPanel: Xa11yElement | null = null;
    const findPanel = (el: Xa11yElement, depth: number) => {
      if (foundPanel || depth > 6) return;
      const role = String(el.role ?? "").toLowerCase();
      if (role === "document" || role === "webarea") return;
      if (role === "panel" || role === "dialog" || role === "popup" || role === "popover") {
        const kids = typeof el.children === "function" ? el.children() : [];
        if (kids.length > 0) {
          foundPanel = el;
          return;
        }
      }
      const kids = typeof el.children === "function" ? el.children() : [];
      for (const kid of kids) findPanel(kid, depth + 1);
    };
    const deadline = Date.now() + 500;
    while (!foundPanel && Date.now() < deadline) {
      if (armedWindow) findPanel(armedWindow, 0);
      if (!foundPanel) {
        await new Promise((r) => setTimeout(r, 50));
      }
    }
    activePanel = foundPanel ?? btn;
    return { ok: true, body: { opened: true, panelLocated: foundPanel !== null } };
  }

  if (req.op === "extension_snapshot") {
    if (!activePanel || (activePanel.checkAlive && !activePanel.checkAlive())) {
      return { ok: false, body: { error: "stale", message: "No active extension panel." } };
    }
    const nodes = collectNodes(activePanel, FIREFOX_LIMITS.maxNativeDepth, FIREFOX_LIMITS.maxNativeNodes);
    return { ok: true, body: { nodes } };
  }

  if (req.op === "extension_press") {
    const el = panelRefs.get(req.ref);
    if (!el || el.password || el.enabled === false || typeof el.press !== "function") {
      return { ok: false, body: { error: "unsupported", message: "Control cannot be pressed." } };
    }
    el.press();
    return { ok: true, body: { pressed: true } };
  }

  if (req.op === "extension_fill") {
    const el = panelRefs.get(req.ref);
    if (!el || el.password || el.enabled === false || typeof el.setValue !== "function") {
      return { ok: false, body: { error: "unsupported", message: "Control cannot be filled." } };
    }
    el.setValue(req.value);
    return { ok: true, body: { filled: true } };
  }

  return { ok: false, body: { error: "unsupported" } };
}

const parentPort = (process as unknown as {
  parentPort?: {
    on: (ev: "message", fn: (e: { data: unknown }) => void) => void;
    postMessage: (msg: unknown) => void;
  };
}).parentPort;

if (parentPort) {
  parentPort.on("message", (event) => {
    const req = event.data as WorkerReq;
    if (!req || typeof req.id !== "string") return;
    void handleRequest(req)
      .then((res) => {
        parentPort.postMessage({ id: req.id, ...res });
      })
      .catch((err) => {
        parentPort.postMessage({
          id: req.id,
          ok: false,
          body: {
            error: "unsupported",
            message: err instanceof Error ? err.message : "Native accessibility call failed.",
          },
        });
      });
  });
}
