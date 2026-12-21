import { FIREFOX_LIMITS } from "@omp-ui/core/firefox-companion";

declare global {
  interface Window {
    __ompFirefoxCompanionInstalled?: boolean;
  }
}

interface SnapshotNode {
  ref: string;
  role: string;
  name: string;
  disabled?: boolean;
  checked?: boolean;
  expanded?: boolean;
}

const SENSITIVE_AUTOCOMPLETE = new Set([
  "current-password",
  "new-password",
  "one-time-code",
  "cc-number",
  "cc-csc",
  "cc-exp",
]);

function isSensitiveElement(el: Element): boolean {
  if (el instanceof HTMLInputElement) {
    if (el.type === "password") return true;
    const ac = (el.getAttribute("autocomplete") ?? "").toLowerCase();
    for (const token of ac.split(/\s+/)) {
      if (SENSITIVE_AUTOCOMPLETE.has(token)) return true;
    }
  }
  return false;
}

function hasSensitiveFormOnPage(): boolean {
  const inputs = document.querySelectorAll("input");
  for (const input of inputs) {
    if (isSensitiveElement(input)) return true;
  }
  return false;
}

function getAccessibleName(el: Element): string {
  const aria = el.getAttribute("aria-label");
  if (aria) return aria.trim().slice(0, 120);
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
    const id = el.id;
    if (id) {
      const label = document.querySelector(`label[for="${CSS.escape(id)}"]`);
      if (label?.textContent) return label.textContent.trim().slice(0, 120);
    }
    if ("placeholder" in el && el.placeholder) return el.placeholder.trim().slice(0, 120);
  }
  return (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
}

function getRole(el: Element): string {
  const explicit = el.getAttribute("role");
  if (explicit) return explicit;
  const tag = el.tagName.toLowerCase();
  if (tag === "a" && el.hasAttribute("href")) return "link";
  if (tag === "button") return "button";
  if (tag === "input") {
    const t = (el as HTMLInputElement).type;
    if (t === "checkbox") return "checkbox";
    if (t === "radio") return "radio";
    if (t === "submit" || t === "button") return "button";
    return "textbox";
  }
  if (tag === "textarea") return "textbox";
  if (tag === "select") return "combobox";
  if (/^h[1-6]$/.test(tag)) return "heading";
  return tag;
}

function isVisible(el: Element): boolean {
  if (!(el instanceof HTMLElement)) return false;
  const style = window.getComputedStyle(el);
  if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
    return false;
  }
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

if (!window.__ompFirefoxCompanionInstalled) {
  window.__ompFirefoxCompanionInstalled = true;

  const nonceBytes = new Uint8Array(16);
  crypto.getRandomValues(nonceBytes);
  const docNonce = Array.from(nonceBytes, (b) => b.toString(16).padStart(2, "0")).join("");
  let snapshotRevision = 0;
  let refMap = new Map<string, WeakRef<Element>>();

  const port = browser.runtime.connect({ name: `omp-doc:${docNonce}` });

  const notifyHumanActivity = (ev: Event) => {
    if (!ev.isTrusted) return;
    try {
      port.postMessage({ type: "human_activity", docNonce });
    } catch {
      // Port closed.
    }
  };

  window.addEventListener("pointerdown", notifyHumanActivity, { capture: true, passive: true });
  window.addEventListener("keydown", notifyHumanActivity, { capture: true, passive: true });
  window.addEventListener("wheel", notifyHumanActivity, { capture: true, passive: true });
  window.addEventListener("pagehide", () => {
    refMap.clear();
    try {
      port.postMessage({ type: "pagehide", docNonce });
    } catch {
      // ignore
    }
  });

  function buildSnapshot(): {
    revision: number;
    sensitive: boolean;
    truncated: boolean;
    nodes: SnapshotNode[];
  } {
    snapshotRevision += 1;
    refMap = new Map();
    const sensitive = hasSensitiveFormOnPage();
    const nodes: SnapshotNode[] = [];
    let truncated = false;
    let totalBytes = 0;

    const interactiveSelector =
      "a[href], button, input, textarea, select, [role='button'], [role='link'], [role='textbox'], [role='checkbox'], [role='radio'], [role='combobox'], h1, h2, h3";

    const walkRoot = (root: Document | ShadowRoot) => {
      const elements = root.querySelectorAll(interactiveSelector);
      for (const el of elements) {
        if (nodes.length >= FIREFOX_LIMITS.maxSnapshotNodes) {
          truncated = true;
          return;
        }
        if (!isVisible(el) || isSensitiveElement(el)) continue;
        const ref = `r${snapshotRevision}_${nodes.length + 1}`;
        refMap.set(ref, new WeakRef(el));
        const node: SnapshotNode = {
          ref,
          role: getRole(el),
          name: getAccessibleName(el),
        };
        if ("disabled" in el && (el as HTMLButtonElement).disabled) node.disabled = true;
        if (el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio")) {
          node.checked = el.checked;
        }
        const exp = el.getAttribute("aria-expanded");
        if (exp === "true" || exp === "false") node.expanded = exp === "true";

        const size = JSON.stringify(node).length;
        if (totalBytes + size > FIREFOX_LIMITS.maxSnapshotBytes) {
          truncated = true;
          return;
        }
        totalBytes += size;
        nodes.push(node);
        if (el.shadowRoot) walkRoot(el.shadowRoot);
      }
    };

    walkRoot(document);
    return { revision: snapshotRevision, sensitive, truncated, nodes };
  }

  function resolveRef(ref: string): Element | null {
    const weak = refMap.get(ref);
    const el = weak?.deref() ?? null;
    if (!el || !el.isConnected || el.ownerDocument !== document) return null;
    if (!isVisible(el) || isSensitiveElement(el)) return null;
    return el;
  }

  port.onMessage.addListener((msg: unknown) => {
    const req = msg as { id?: string; op?: string; ref?: string; value?: string; key?: string; dy?: number };
    if (!req || typeof req.id !== "string" || typeof req.op !== "string") return;

    const reply = (ok: boolean, body: Record<string, unknown>) => {
      port.postMessage({ type: "reply", id: req.id, ok, body });
    };

    if (req.op === "snapshot") {
      reply(true, buildSnapshot());
      return;
    }

    if (req.op === "scroll") {
      const dy = typeof req.dy === "number" ? req.dy : 0;
      const target = req.ref ? resolveRef(req.ref) : null;
      if (target) {
        target.scrollBy({ top: dy, behavior: "instant" });
      } else {
        window.scrollBy({ top: dy, behavior: "instant" });
      }
      reply(true, { scrollY: Math.round(window.scrollY), synthetic: true });
      return;
    }

    const el = req.ref ? resolveRef(req.ref) : null;
    if (!el) {
      reply(false, { error: "stale", message: "Element ref is stale or no longer visible." });
      return;
    }

    if (req.op === "click") {
      if (el instanceof HTMLElement) el.click();
      reply(true, { clicked: true, synthetic: true, url: location.href });
      return;
    }

    if (req.op === "fill") {
      const value = req.value ?? "";
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
        const proto =
          el instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
        if (setter) setter.call(el, value);
        else el.value = value;
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
        const readbackMatched = el.value === value;
        reply(readbackMatched, {
          synthetic: true,
          readbackMatched,
          error: readbackMatched ? undefined : "outcome_unknown",
        });
        return;
      }
      reply(false, { error: "unsupported", message: "Target is not a text input." });
      return;
    }

    if (req.op === "select") {
      const value = req.value ?? "";
      if (el instanceof HTMLSelectElement) {
        el.value = value;
        el.dispatchEvent(new Event("change", { bubbles: true }));
        reply(el.value === value, { synthetic: true, readbackMatched: el.value === value });
        return;
      }
      reply(false, { error: "unsupported", message: "Target is not a select element." });
      return;
    }

    if (req.op === "key") {
      const key = req.key ?? "Enter";
      el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      el.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true, cancelable: true }));
      reply(true, { key, synthetic: true });
      return;
    }

    reply(false, { error: "unsupported", message: `Unsupported content op: ${req.op}` });
  });
}
