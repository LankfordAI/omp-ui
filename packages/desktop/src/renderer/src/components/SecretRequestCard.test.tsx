// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SecretRequestPrompt } from "@omp-ui/core/types";
import { backendState, remoteOwnedState } from "../test/fixtures";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const answerSecretRequestNew = vi.fn<
  (
    tabId: string,
    promptId: string,
    secret: string,
    keep: boolean,
  ) => Promise<{ ok: true } | { ok: false; reason: string }>
>(async () => ({ ok: true }));

const answerSecretRequestHeld = vi.fn<
  (
    tabId: string,
    promptId: string,
    decision: "allow" | "deny",
  ) => Promise<{ ok: true } | { ok: false; reason: string }>
>(async () => ({ ok: true }));

Object.assign(window, { ompBackend: { answerSecretRequestNew, answerSecretRequestHeld } });
const { useStore } = await import("../store");
const { SecretRequestCard } = await import("./SecretRequestCard");

const TAB = "tab-secret";

const EXEC_NEW: SecretRequestPrompt = {
  promptId: "p-exec-1",
  kind: "exec",
  name: "sudo-pass",
  reason: "Restart the local service",
  held: false,
  alwaysUse: false,
  pinnedOrigin: null,
  argv: ["sudo", "-S", "systemctl", "restart", "demo svc"],
  cwd: "/workspace/app",
  deliver: { kind: "stdin", appendNewline: true },
  persistsWarning: "sudo may cache your authentication timestamp for subsequent commands; prefer sudo -S -k to avoid reusing cached timestamps.",
  requestedAt: "2026-12-02T10:00:00.000Z",
};

const HTTP_HELD: SecretRequestPrompt = {
  promptId: "p-http-1",
  kind: "http",
  name: "stripe-api",
  reason: "Fetch invoices",
  held: true,
  alwaysUse: true,
  pinnedOrigin: "https://api.stripe.com",
  method: "GET",
  origin: "https://api.stripe.com",
  pathAndQuery: "/v1/invoices?limit=5",
  injectHeader: "Authorization",
  injectPrefix: "Bearer ",
  hasBody: false,
  requestedAt: "2026-12-02T10:01:00.000Z",
};

let root: Root | null = null;

function renderLocal(request: SecretRequestPrompt | null): void {
  const templateGroup = remoteOwnedState(TAB, "tmp").remoteInstances[0]!.projects[0]!;
  const session = { ...templateGroup.sessions[0]!, awaitingHumanAnswer: request !== null, secretRequest: request };
  const state = backendState({
    projects: [{ ...templateGroup, sessions: [session] }],
  });
  useStore.setState({ state });
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(<SecretRequestCard tabId={TAB} />));
}

function renderRemote(request: SecretRequestPrompt): void {
  const state = remoteOwnedState(TAB, "inst-remote");
  const session = state.remoteInstances[0]!.projects[0]!.sessions[0]!;
  state.remoteInstances[0]!.projects[0]!.sessions[0] = { ...session, secretRequest: request };
  useStore.setState({ state });
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(<SecretRequestCard tabId={TAB} />));
}

const card = (): Element | null => document.querySelector("[data-secret-request-card]");
const secretInput = (): HTMLInputElement | null => document.querySelector("[data-secret-request-input]");
const keepCheckbox = (): HTMLInputElement | null => document.querySelector("[data-secret-keep]");

function button(label: string): HTMLButtonElement {
  const found = [...document.querySelectorAll("button")].find((b) => b.textContent === label);
  if (!found) throw new Error(`no "${label}" button`);
  return found as HTMLButtonElement;
}

function typeSecret(value: string): void {
  const input = secretInput();
  if (!input) throw new Error("no secret input");
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  answerSecretRequestNew.mockClear();
  answerSecretRequestHeld.mockClear();
});

describe("SecretRequestCard (ADR-0105)", () => {
  it("renders nothing when no secret request is pending", () => {
    renderLocal(null);
    expect(card()).toBeNull();
  });

  it("renders argv tokens, persistence warning, preserves spaces, and submits keep toggle on first entry", async () => {
    renderLocal(EXEC_NEW);
    const el = card()!;
    expect(el.textContent).toContain("Secret: sudo-pass");
    expect(el.textContent).toContain("Restart the local service");
    expect(el.querySelector("[data-secret-argv]")?.textContent).toContain('"demo svc"');
    expect(el.querySelector("[data-secret-persist-warning]")?.textContent).toContain("sudo -S -k");

    expect(button("Allow").disabled).toBe(true);
    typeSecret("  exact password  ");
    expect(button("Allow").disabled).toBe(false);

    // Keep defaults unchecked; check it and submit via Enter.
    expect(keepCheckbox()!.checked).toBe(false);
    act(() => keepCheckbox()!.click());
    expect(keepCheckbox()!.checked).toBe(true);

    await act(async () => {
      secretInput()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(answerSecretRequestNew).toHaveBeenCalledWith(TAB, "p-exec-1", "  exact password  ", true);
    expect(el.textContent).toContain("Always use until this session settles");
  });

  it("renders 1-click Allow/Deny without password input for held secrets and no auto-approve toggle", async () => {
    renderLocal(HTTP_HELD);
    expect(secretInput()).toBeNull();
    expect(card()!.textContent).toContain("GET https://api.stripe.com/v1/invoices?limit=5");
    expect(card()!.textContent).toContain("Using held secret");
    expect(card()!.textContent).toContain("It is always used until this session settles");
    expect(document.querySelector("[data-secret-auto-approve]")).toBeNull();
    await act(async () => button("Allow").click());
    expect(answerSecretRequestHeld).toHaveBeenCalledWith(TAB, "p-http-1", "allow");
  });

  it("renders read-only notice with working Deny on remote instances for first entry, but allows held reuse", async () => {
    renderRemote(EXEC_NEW);
    expect(secretInput()).toBeNull();
    expect(document.querySelector("[data-secret-remote-notice]")?.textContent).toContain("desktop app hosting this session");
    await act(async () => button("Deny").click());
    expect(answerSecretRequestHeld).toHaveBeenCalledWith(TAB, "p-exec-1", "deny");

    // Clean up and render held reuse on remote instance.
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
    renderRemote(HTTP_HELD);
    expect(secretInput()).toBeNull();
    await act(async () => button("Allow").click());
    expect(answerSecretRequestHeld).toHaveBeenCalledWith(TAB, "p-http-1", "allow");
  });

  it("denies on Escape key", async () => {
    renderLocal(EXEC_NEW);
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(answerSecretRequestHeld).toHaveBeenCalledWith(TAB, "p-exec-1", "deny");
  });

  it("wraps long unbroken argv tokens without truncating and bounds argv height", () => {
    const longScript =
      "import base64,http.client,json\nc=http.client.HTTPSConnection('teamcity.example.com');c.request('GET','/app/rest/builds/id:1234567890?fields=build(id,status,webUrl,artifacts)&token=abcdefghijklmnopqrstuvwxyz0123456789');print(c.getresponse().read().decode())";
    renderLocal({
      ...EXEC_NEW,
      argv: ["/usr/bin/python3", "-I", "-c", longScript],
    });

    const argvBox = document.querySelector("[data-secret-argv]");
    expect(argvBox).not.toBeNull();
    expect(argvBox!.classList.contains("max-h-64")).toBe(true);
    expect(argvBox!.classList.contains("overflow-y-auto")).toBe(true);

    const pills = Array.from(argvBox!.querySelectorAll("span"));
    expect(pills).toHaveLength(4);
    expect(pills[3]!.textContent).toBe(JSON.stringify(longScript));
    for (const pill of pills) {
      expect(pill.classList.contains("min-w-0")).toBe(true);
      expect(pill.classList.contains("max-w-full")).toBe(true);
      expect(pill.classList.contains("whitespace-pre-wrap")).toBe(true);
      expect(pill.classList.contains("[overflow-wrap:anywhere]")).toBe(true);
    }
  });
});
