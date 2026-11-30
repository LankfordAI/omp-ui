// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type { RoutineCatalogSnapshot, RoutineToolPolicy } from "@omp-ui/core/routine";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
Object.assign(window, { ompBackend: {} });
// Dynamic import: the i18n catalog and components load after the backend stub.
const { ToolPolicyEditor } = await import("./ToolPolicyEditor");

const CATALOG: RoutineCatalogSnapshot = {
  tools: [
    { key: "read", source: "builtin", group: "builtin", groupLabel: "Built-in tools", description: "Read files" },
    { key: "bash", source: "builtin", group: "builtin", groupLabel: "Built-in tools", description: "Run a shell" },
    { key: "mcp__demo_ping", source: "mcp", group: "mcp:demo", groupLabel: "demo", description: "" },
  ],
  staleServers: [],
  enumerationError: null,
  capturedAt: "2026-11-22T00:00:00.000Z",
};

function policy(patch: Partial<RoutineToolPolicy> = {}): RoutineToolPolicy {
  return {
    allow: ["read"],
    deny: ["bash"],
    lastReviewedAt: "2026-11-01T00:00:00.000Z",
    reviewedCatalog: ["read", "bash", "mcp__demo_ping"],
    ...patch,
  };
}

let root: Root | null = null;
let onChange: Mock<(next: RoutineToolPolicy) => void>;

function renderEditor(overrides: Partial<Parameters<typeof ToolPolicyEditor>[0]> = {}): void {
  if (!root) throw new Error("root not mounted");
  const props: Parameters<typeof ToolPolicyEditor>[0] = {
    policy: policy(),
    catalog: CATALOG,
    catalogError: null,
    reviewed: false,
    disabled: false,
    onChange,
    ...overrides,
  };
  act(() => root!.render(<ToolPolicyEditor {...props} />));
}

function visibleRows(): string[] {
  return [...document.querySelectorAll("[data-tool-row]")].map((el) => el.getAttribute("data-tool-row")!);
}

function chip(label: string): HTMLButtonElement {
  const button = [...document.querySelectorAll<HTMLButtonElement>("[data-decision-filter] button")].find(
    (b) => b.textContent?.startsWith(label),
  );
  if (!button) throw new Error(`chip "${label}" not found`);
  return button;
}

function click(element: HTMLElement): void {
  act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

function typeFilter(value: string): void {
  const search = document.querySelector<HTMLInputElement>('input[type="search"]')!;
  act(() => {
    // React's value tracker ignores a direct .value assignment; go through the
    // native setter so the controlled input sees an onChange.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, value);
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(() => {
  onChange = vi.fn();
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root!.unmount());
  root = null;
  document.body.innerHTML = "";
});

describe("ToolPolicyEditor decision filter", () => {
  it("shows every row by default with global chip counts", () => {
    renderEditor();
    expect(visibleRows().sort()).toEqual(["bash", "mcp__demo_ping", "read"]);
    expect(chip("All").textContent).toBe("All3");
    expect(chip("Allowed").textContent).toBe("Allowed1");
    expect(chip("Denied").textContent).toBe("Denied1");
    expect(chip("Ask").textContent).toBe("Ask1");
  });

  it("Allowed chip narrows to checked tools only", () => {
    renderEditor();
    click(chip("Allowed"));
    expect(visibleRows()).toEqual(["read"]);
  });

  it("Denied chip narrows to hard-denied tools", () => {
    renderEditor();
    click(chip("Denied"));
    expect(visibleRows()).toEqual(["bash"]);
  });

  it("Ask chip composes with the text filter", () => {
    renderEditor();
    click(chip("Ask"));
    expect(visibleRows()).toEqual(["mcp__demo_ping"]);
    typeFilter("ping");
    expect(visibleRows()).toEqual(["mcp__demo_ping"]);
  });

  it("an empty narrowed view prints the no-matches line", () => {
    renderEditor();
    click(chip("Denied"));
    typeFilter("read");
    expect(visibleRows()).toEqual([]);
    expect(document.querySelector("[data-policy-empty]")).not.toBeNull();
  });

  it("chip clicks never mutate the policy", () => {
    renderEditor();
    click(chip("Allowed"));
    click(chip("Denied"));
    click(chip("Ask"));
    click(chip("All"));
    expect(onChange).not.toHaveBeenCalled();
  });

  it("counts include policy keys the catalog dropped", () => {
    renderEditor({
      policy: policy({ allow: ["read", "gone_tool"], reviewedCatalog: [] }),
    });
    expect(chip("Allowed").textContent).toBe("Allowed2");
    click(chip("Allowed"));
    expect(visibleRows().sort()).toEqual(["gone_tool", "read"]);
  });

  it("filters by Sources directory while keeping global decision counts stable", () => {
    renderEditor();
    const allSrc = document.querySelector<HTMLButtonElement>('[data-tool-source="all"]')!;
    const demoSrc = document.querySelector<HTMLButtonElement>('[data-tool-source="mcp:demo"]')!;
    const builtinSrc = document.querySelector<HTMLButtonElement>('[data-tool-source="builtin"]')!;
    expect(allSrc.textContent).toContain("1/3");
    expect(demoSrc.textContent).toContain("0/1");
    expect(builtinSrc.textContent).toContain("1/2");

    // Narrowing to mcp:demo shows only its tool; global decision chip counts do not drift.
    click(demoSrc);
    expect(visibleRows()).toEqual(["mcp__demo_ping"]);
    expect(chip("All").textContent).toBe("All3");
    expect(chip("Allowed").textContent).toBe("Allowed1");
    expect(chip("Denied").textContent).toBe("Denied1");
    expect(chip("Ask").textContent).toBe("Ask1");

    // Composes with decision chips and search.
    click(chip("Allowed"));
    expect(visibleRows()).toEqual([]);
    expect(document.querySelector("[data-policy-empty]")).not.toBeNull();

    click(builtinSrc);
    expect(visibleRows()).toEqual(["read"]);
    typeFilter("read");
    expect(visibleRows()).toEqual(["read"]);
    typeFilter("bash");
    expect(visibleRows()).toEqual([]);
  });
});

describe("ToolPolicyEditor safe per-group bulk actions (#1448)", () => {
  it("provides Ask all and Deny all without nested buttons or any Allow all control", () => {
    renderEditor();
    const askBtn = document.querySelector<HTMLButtonElement>('[data-group-ask-all="builtin"]')!;
    const denyBtn = document.querySelector<HTMLButtonElement>('[data-group-deny-all="builtin"]')!;
    expect(askBtn).not.toBeNull();
    expect(denyBtn).not.toBeNull();
    // Bulk buttons must never be nested inside another <button>.
    expect(askBtn.parentElement?.closest("button")).toBeNull();
    expect(denyBtn.parentElement?.closest("button")).toBeNull();
    // Zero Allow all buttons anywhere.
    const allButtons = [...document.querySelectorAll("button")].map((b) => b.textContent?.trim().toLowerCase() ?? "");
    expect(allButtons.some((text) => text.includes("allow all"))).toBe(false);
    // Ask all tooltip discloses clearing denied rows when deniedInGroup > 0.
    expect(askBtn.title).toContain("clears 1 denied");

    // Clicking Ask all resets both allowed ("read") and denied ("bash") in builtin back to Ask.
    click(askBtn);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0]![0]).toMatchObject({ allow: [], deny: [] });

    // Clicking Deny all denies both visible builtin tools while leaving mcp__demo_ping untouched.
    onChange.mockClear();
    click(denyBtn);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0]![0]).toMatchObject({ allow: [], deny: ["read", "bash"] });
  });

  it("works in single-source view and scopes strictly to currently visible filtered tools", () => {
    renderEditor({
      policy: policy({ allow: ["read", "mcp__demo_ping"], deny: ["bash"] }),
    });
    // Switch to Built-in tools single-source view
    click(document.querySelector<HTMLButtonElement>('[data-tool-source="builtin"]')!);
    expect(document.querySelector('[data-group-ask-all="builtin"]')).not.toBeNull();
    expect(document.querySelector('[data-group-deny-all="builtin"]')).not.toBeNull();

    // Filter text to "read" only -> Deny all must only deny "read", leaving "bash" and "mcp__demo_ping" intact.
    typeFilter("read");
    expect(visibleRows()).toEqual(["read"]);
    click(document.querySelector<HTMLButtonElement>('[data-group-deny-all="builtin"]')!);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0]![0]).toMatchObject({
      allow: ["mcp__demo_ping"],
      deny: ["bash", "read"],
    });

    // Filter by decision view (Allowed) on all sources: Ask all in builtin only touches "read", leaving "bash" denied.
    onChange.mockClear();
    typeFilter("");
    click(document.querySelector<HTMLButtonElement>('[data-tool-source="all"]')!);
    click(chip("Allowed"));
    expect(visibleRows().sort()).toEqual(["mcp__demo_ping", "read"]);
    click(document.querySelector<HTMLButtonElement>('[data-group-ask-all="builtin"]')!);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0]![0]).toMatchObject({
      allow: ["mcp__demo_ping"],
      deny: ["bash"],
    });
  });

  it("disables Ask all when all visible tools are Ask, and Deny all when all visible tools are Denied", () => {
    // mcp:demo has only mcp__demo_ping which is Ask -> Ask all disabled, Deny all enabled.
    renderEditor({
      policy: policy({ allow: [], deny: ["read", "bash"] }),
    });
    expect(document.querySelector<HTMLButtonElement>('[data-group-ask-all="mcp:demo"]')!.disabled).toBe(true);
    expect(document.querySelector<HTMLButtonElement>('[data-group-deny-all="mcp:demo"]')!.disabled).toBe(false);
    // builtin has all tools denied -> Deny all disabled, Ask all enabled.
    expect(document.querySelector<HTMLButtonElement>('[data-group-deny-all="builtin"]')!.disabled).toBe(true);
    expect(document.querySelector<HTMLButtonElement>('[data-group-ask-all="builtin"]')!.disabled).toBe(false);
  });
});
