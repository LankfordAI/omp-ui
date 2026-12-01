// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OmpSettingEntry, OmpSettingValue } from "@omp-ui/core/types";
import { AUTH_ENCRYPT_KEY } from "@omp-ui/core/omp-settings-keys";
import { backendState } from "../../test/fixtures";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
HTMLElement.prototype.scrollIntoView = vi.fn();
// Dynamic import is required because store.ts captures window.ompBackend at module evaluation.
const backendMock = {
  resetOmpSetting: vi.fn(async () => {}),
};
Object.assign(window, { ompBackend: backendMock });
const { useStore } = await import("../../store");
const { AuthEncryptSection } = await import("./AuthEncryptSection");

function encryptEntry(
  value: OmpSettingValue | undefined,
  globalValue: OmpSettingValue | undefined = value,
  layer: OmpSettingEntry["layer"] = "global",
): OmpSettingEntry {
  return {
    key: AUTH_ENCRYPT_KEY,
    type: "boolean",
    description: "",
    value,
    globalValue,
    options: null,
    layer,
  };
}

let root: Root | null = null;

function mount(
  entry: OmpSettingEntry | undefined,
  commit = vi.fn(),
  retry = vi.fn(),
  pendingKey: string | null = null,
): HTMLDivElement {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(
    <AuthEncryptSection entry={entry} pendingKey={pendingKey} commit={commit} retry={retry} />,
  ));
  return host;
}

function selector(): HTMLSelectElement {
  const found = document.body.querySelector<HTMLSelectElement>(
    `select[aria-label="${AUTH_ENCRYPT_KEY}"]`,
  );
  if (found === null) throw new Error("selector not found");
  return found;
}

async function choose(value: string): Promise<void> {
  const el = selector();
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(el, value);
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  backendMock.resetOmpSetting.mockResolvedValue(undefined);
  useStore.setState({ state: backendState() });
});

afterEach(() => {
  if (root !== null) {
    act(() => root!.unmount());
    root = null;
  }
  document.body.replaceChildren();
});

describe("AuthEncryptSection (issue #1511)", () => {
  it("renders nothing when the snapshot has no entry", () => {
    const host = mount(undefined);
    expect(host.textContent).toBe("");
  });

  it("maps an unset globalValue to auto", () => {
    mount(encryptEntry(undefined));
    expect(selector().value).toBe("auto");
  });

  it("maps a true globalValue to on", () => {
    mount(encryptEntry(true));
    expect(selector().value).toBe("on");
  });

  it("maps a false globalValue to off", () => {
    mount(encryptEntry(false));
    expect(selector().value).toBe("off");
  });

  it("commits true and false for on and off", async () => {
    const commit = vi.fn();
    mount(encryptEntry(undefined), commit);
    await choose("on");
    expect(commit).toHaveBeenCalledWith(AUTH_ENCRYPT_KEY, true);
    await choose("off");
    expect(commit).toHaveBeenCalledWith(AUTH_ENCRYPT_KEY, false);
  });

  it("commits nothing when the choice is unchanged", async () => {
    const commit = vi.fn();
    mount(encryptEntry(true), commit);
    await choose("on");
    expect(commit).not.toHaveBeenCalled();
    expect(backendMock.resetOmpSetting).not.toHaveBeenCalled();
  });

  it("resets the key and retries when switching back to auto", async () => {
    const retry = vi.fn();
    mount(encryptEntry(true), vi.fn(), retry);
    await choose("auto");
    expect(backendMock.resetOmpSetting).toHaveBeenCalledWith(AUTH_ENCRYPT_KEY);
    expect(retry).toHaveBeenCalled();
  });

  it("surfaces a reset rejection inline", async () => {
    backendMock.resetOmpSetting.mockRejectedValue(new Error("vault locked"));
    const retry = vi.fn();
    const host = mount(encryptEntry(true), vi.fn(), retry);
    await choose("auto");
    expect(host.textContent).toContain("vault locked");
    expect(retry).not.toHaveBeenCalled();
  });

  it("shows the project override notice while the selector stays on the global layer", () => {
    const host = mount(encryptEntry(false, true, "project"));
    expect(selector().value).toBe("on");
    expect(host.textContent).toContain("overrides auth.encrypt to off");
  });

  it("stays quiet when the project layer agrees with global", () => {
    const host = mount(encryptEntry(true, true, "project"));
    expect(host.textContent).not.toContain("overrides");
  });
});
