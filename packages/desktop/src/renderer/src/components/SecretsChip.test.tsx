// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HeldSecretSummary } from "@omp-ui/core/types";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const revokeSessionSecret = vi.fn<(tabId: string, name: string) => Promise<{ ok: boolean }>>(async () => ({ ok: true }));
const revokeAllSessionSecrets = vi.fn<(tabId: string) => Promise<{ revoked: number }>>(async () => ({ revoked: 2 }));

Object.assign(window, { ompBackend: { revokeSessionSecret, revokeAllSessionSecrets } });
const { SecretsChip } = await import("./SecretsChip");

const TAB = "tab-hud";
const SECRETS: HeldSecretSummary[] = [
  {
    name: "deploy-token",
    pinnedOrigin: null,
    autoApproveOrigin: false,
    useCount: 1,
    createdAt: "2026-12-02T09:00:00.000Z",
  },
  {
    name: "stripe-api",
    pinnedOrigin: "https://api.stripe.com",
    autoApproveOrigin: true,
    useCount: 3,
    createdAt: "2026-12-02T09:05:00.000Z",
  },
];

let root: Root | null = null;

function render(secrets: HeldSecretSummary[]): void {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(<SecretsChip secrets={secrets} tabId={TAB} />));
}

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  revokeSessionSecret.mockClear();
  revokeAllSessionSecrets.mockClear();
});

describe("SecretsChip (ADR-0105)", () => {
  it("renders nothing when no secrets are held", () => {
    render([]);
    expect(document.querySelector("[data-secrets-chip]")).toBeNull();
  });

  it("shows secret count, opens popover with metadata only, and dispatches Revoke and Revoke all", async () => {
    render(SECRETS);
    const chip = document.querySelector("[data-secrets-chip]") as HTMLButtonElement;
    expect(chip).not.toBeNull();
    expect(chip.textContent).toContain("2 secrets");

    act(() => chip.click());
    const popover = document.querySelector("[data-secrets-popover]");
    expect(popover).not.toBeNull();
    expect(popover!.textContent).toContain("deploy-token");
    expect(popover!.textContent).toContain("1 use");
    expect(popover!.textContent).toContain("stripe-api");
    expect(popover!.textContent).toContain("https://api.stripe.com");
    expect(popover!.textContent).toContain("auto-approve");
    expect(popover!.textContent).toContain("3 uses");

    const deployRow = popover!.querySelector('[data-secret-row="deploy-token"]')!;
    const revokeBtn = deployRow.querySelector("button")!;
    await act(async () => revokeBtn.click());
    expect(revokeSessionSecret).toHaveBeenCalledWith(TAB, "deploy-token");

    const revokeAllBtn = [...popover!.querySelectorAll("button")].find((b) => b.textContent === "Revoke all")!;
    await act(async () => revokeAllBtn.click());
    expect(revokeAllSessionSecrets).toHaveBeenCalledWith(TAB);
  });
});
