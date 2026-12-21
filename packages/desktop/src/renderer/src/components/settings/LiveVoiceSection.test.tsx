// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OmpSettingEntry, OmpSettingValue } from "@omp-ui/core/types";
import {
  LIVE_AUTO_GAIN_KEY,
  LIVE_ECHO_CANCELLATION_KEY,
  LIVE_IDLE_STOP_MINUTES_KEY,
  LIVE_INPUT_DEVICE_KEY,
  LIVE_NOISE_SUPPRESSION_KEY,
  LIVE_OUTPUT_DEVICE_KEY,
  LIVE_PROVIDER_SETTING_KEY,
  LIVE_VOICE_SETTING_KEY,
  SPEECH_CLOUD_SETTING_KEY,
  SPEECH_SPEED_SETTING_KEY,
} from "@omp-ui/core/omp-settings-keys";
import { backendState } from "../../test/fixtures";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
HTMLElement.prototype.scrollIntoView = vi.fn();
// Dynamic import is required because store.ts captures window.ompBackend at module evaluation.
Object.assign(window, { ompBackend: {} });
const { useStore } = await import("../../store");
const { LiveVoiceSection } = await import("./LiveVoiceSection");

function voiceEntry(): OmpSettingEntry {
  return {
    key: LIVE_VOICE_SETTING_KEY,
    type: "enum",
    description: "",
    value: "sol",
    globalValue: "sol",
    options: [],
    layer: "global",
  };
}

function speedEntry(value: OmpSettingValue): OmpSettingEntry {
  return {
    key: SPEECH_SPEED_SETTING_KEY,
    type: "number",
    description: "",
    value,
    globalValue: value,
    options: null,
    layer: "global",
  };
}

let root: Root | null = null;

function mount(commit = vi.fn()): HTMLDivElement {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <LiveVoiceSection
        entry={voiceEntry()}
        speechSpeedEntry={speedEntry(1)}
        pendingKey={null}
        commit={commit}
      />,
    ),
  );
  return host;
}

function speedField(): HTMLInputElement {
  const found = document.body.querySelector<HTMLInputElement>(
    `input[aria-label="${SPEECH_SPEED_SETTING_KEY}"]`,
  );
  if (found === null) throw new Error("speed field not found");
  return found;
}

async function typeInto(el: HTMLInputElement, value: string): Promise<void> {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function pressEnter(el: HTMLInputElement): Promise<void> {
  await act(async () => {
    el.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  useStore.setState({
    state: backendState(),
    ompUpdate: { ...useStore.getState().ompUpdate, installedVersion: null },
  });
});

afterEach(() => {
  if (root !== null) {
    act(() => root!.unmount());
    root = null;
  }
  document.body.replaceChildren();
});

function cloudEntry(value: boolean): OmpSettingEntry {
  return {
    key: SPEECH_CLOUD_SETTING_KEY,
    type: "boolean",
    description: "",
    value,
    globalValue: value,
    options: null,
    layer: "global",
  };
}

function mountWith(
  props: {
    providerEntry?: OmpSettingEntry;
    entry?: OmpSettingEntry;
    speechCloudEntry?: OmpSettingEntry;
    inputDeviceEntry?: OmpSettingEntry;
    outputDeviceEntry?: OmpSettingEntry;
    echoCancellationEntry?: OmpSettingEntry;
    noiseSuppressionEntry?: OmpSettingEntry;
    autoGainEntry?: OmpSettingEntry;
    idleStopMinutesEntry?: OmpSettingEntry;
  },
  commit = vi.fn(),
): void {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <LiveVoiceSection
        providerEntry={props.providerEntry}
        entry={props.entry}
        speechCloudEntry={props.speechCloudEntry}
        inputDeviceEntry={props.inputDeviceEntry}
        outputDeviceEntry={props.outputDeviceEntry}
        echoCancellationEntry={props.echoCancellationEntry}
        noiseSuppressionEntry={props.noiseSuppressionEntry}
        autoGainEntry={props.autoGainEntry}
        idleStopMinutesEntry={props.idleStopMinutesEntry}
        pendingKey={null}
        commit={commit}
      />,
    ),
  );
}

function liveStringEntry(key: string, value: string): OmpSettingEntry {
  return {
    key,
    type: "string",
    description: `${key} description`,
    value,
    globalValue: value,
    options: null,
    layer: "global",
  };
}

function liveBooleanEntry(key: string, value: boolean): OmpSettingEntry {
  return {
    key,
    type: "boolean",
    description: `${key} description`,
    value,
    globalValue: value,
    options: null,
    layer: "global",
  };
}

describe("LiveVoiceSection omp 19.7.0 rows (#1765)", () => {
  it("renders live device and audio-processing rows (#1765)", async () => {
    const commit = vi.fn();
    mountWith(
      {
        entry: voiceEntry(),
        inputDeviceEntry: liveStringEntry(LIVE_INPUT_DEVICE_KEY, "mic-0"),
        outputDeviceEntry: liveStringEntry(LIVE_OUTPUT_DEVICE_KEY, ""),
        echoCancellationEntry: liveBooleanEntry(LIVE_ECHO_CANCELLATION_KEY, true),
        noiseSuppressionEntry: liveBooleanEntry(LIVE_NOISE_SUPPRESSION_KEY, true),
        autoGainEntry: liveBooleanEntry(LIVE_AUTO_GAIN_KEY, true),
      },
      commit,
    );

    const inputField = document.body.querySelector<HTMLInputElement>(
      `input[aria-label="${LIVE_INPUT_DEVICE_KEY}"]`,
    );
    const outputField = document.body.querySelector<HTMLInputElement>(
      `input[aria-label="${LIVE_OUTPUT_DEVICE_KEY}"]`,
    );
    const echo = document.body.querySelector<HTMLButtonElement>(
      `button[role="switch"][aria-label="${LIVE_ECHO_CANCELLATION_KEY}"]`,
    );
    const noise = document.body.querySelector<HTMLButtonElement>(
      `button[role="switch"][aria-label="${LIVE_NOISE_SUPPRESSION_KEY}"]`,
    );
    const gain = document.body.querySelector<HTMLButtonElement>(
      `button[role="switch"][aria-label="${LIVE_AUTO_GAIN_KEY}"]`,
    );
    expect(inputField).not.toBeNull();
    expect(outputField).not.toBeNull();
    expect(echo).not.toBeNull();
    expect(noise).not.toBeNull();
    expect(gain).not.toBeNull();

    await typeInto(inputField!, "mic-1");
    await pressEnter(inputField!);
    expect(commit).toHaveBeenCalledWith(LIVE_INPUT_DEVICE_KEY, "mic-1");

    commit.mockClear();
    await typeInto(inputField!, "");
    await pressEnter(inputField!);
    expect(commit).toHaveBeenCalledWith(LIVE_INPUT_DEVICE_KEY, "");

    commit.mockClear();
    await act(async () => {
      echo!.click();
    });
    expect(commit).toHaveBeenCalledWith(LIVE_ECHO_CANCELLATION_KEY, false);
    await act(async () => {
      noise!.click();
    });
    expect(commit).toHaveBeenCalledWith(LIVE_NOISE_SUPPRESSION_KEY, false);
    await act(async () => {
      gain!.click();
    });
    expect(commit).toHaveBeenCalledWith(LIVE_AUTO_GAIN_KEY, false);
  });

  it("renders when only a new live entry is known", () => {
    mountWith({ inputDeviceEntry: liveStringEntry(LIVE_INPUT_DEVICE_KEY, "") });
    expect(document.body.textContent).toContain("Live voice");
    expect(
      document.body.querySelector(`input[aria-label="${LIVE_INPUT_DEVICE_KEY}"]`),
    ).not.toBeNull();
  });

  it("omits device and audio-processing rows when omp predates them", () => {
    mountWith({ entry: voiceEntry() });
    for (const label of [
      LIVE_INPUT_DEVICE_KEY,
      LIVE_OUTPUT_DEVICE_KEY,
      LIVE_ECHO_CANCELLATION_KEY,
      LIVE_NOISE_SUPPRESSION_KEY,
      LIVE_AUTO_GAIN_KEY,
    ]) {
      expect(document.body.querySelector(`[aria-label="${label}"]`)).toBeNull();
    }
    expect(
      document.body.querySelector(`select[aria-label="${LIVE_VOICE_SETTING_KEY}"]`),
    ).not.toBeNull();
  });

  it("renders live.provider row before live.voice and commits enum choice (#1827)", async () => {
    const commit = vi.fn();
    const providerEntry: OmpSettingEntry = {
      key: LIVE_PROVIDER_SETTING_KEY,
      type: "enum",
      description: "Live voice backend",
      value: "auto",
      globalValue: "auto",
      options: ["auto", "codex", "stencil"],
      layer: "default",
    };
    mountWith({ providerEntry, entry: voiceEntry() }, commit);
    const providerSelect = document.body.querySelector<HTMLSelectElement>(
      `select[aria-label="${LIVE_PROVIDER_SETTING_KEY}"]`,
    );
    const voiceSelect = document.body.querySelector<HTMLSelectElement>(
      `select[aria-label="${LIVE_VOICE_SETTING_KEY}"]`,
    );
    expect(providerSelect).not.toBeNull();
    expect(voiceSelect).not.toBeNull();
    expect(
      Boolean(
        providerSelect!.compareDocumentPosition(voiceSelect!) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ).toBe(true);

    await act(async () => {
      providerSelect!.value = "stencil";
      providerSelect!.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(commit).toHaveBeenCalledWith(LIVE_PROVIDER_SETTING_KEY, "stencil");
  });
});

describe("LiveVoiceSection speech.cloud row (issue #1511)", () => {
  it("renders the switch and commits boolean writes", async () => {
    const commit = vi.fn();
    mountWith({ entry: voiceEntry(), speechCloudEntry: cloudEntry(false) }, commit);
    const toggle = document.body.querySelector<HTMLButtonElement>(
      `button[aria-label="${SPEECH_CLOUD_SETTING_KEY}"]`,
    );
    expect(toggle).not.toBeNull();
    await act(async () => {
      toggle!.click();
    });
    expect(commit).toHaveBeenCalledWith(SPEECH_CLOUD_SETTING_KEY, true);
  });

  it("stays omitted when omp predates the key", () => {
    mountWith({ entry: voiceEntry() });
    expect(
      document.body.querySelector(`[aria-label="${SPEECH_CLOUD_SETTING_KEY}"]`),
    ).toBeNull();
    expect(document.body.textContent).toContain(LIVE_VOICE_SETTING_KEY);
  });

  it("still renders the section when only speech.cloud is known", () => {
    mountWith({ speechCloudEntry: cloudEntry(true) });
    expect(document.body.querySelector(`[aria-label="${SPEECH_CLOUD_SETTING_KEY}"]`)).not.toBeNull();
    expect(
      document.body.querySelector(`select[aria-label="${LIVE_VOICE_SETTING_KEY}"]`),
    ).toBeNull();
  });
});

describe("LiveVoiceSection speed clamp (issue #1198)", () => {
  it("clamps writes to the Phonon band", async () => {
    const commit = vi.fn();
    mount(commit);
    const field = speedField();
    await typeInto(field, "2.0");
    await pressEnter(field);
    expect(commit).toHaveBeenCalledWith(SPEECH_SPEED_SETTING_KEY, 1.3);
    await typeInto(field, "0.2");
    await pressEnter(field);
    expect(commit).toHaveBeenLastCalledWith(SPEECH_SPEED_SETTING_KEY, 0.8);
    await typeInto(field, "1.1");
    await pressEnter(field);
    expect(commit).toHaveBeenLastCalledWith(SPEECH_SPEED_SETTING_KEY, 1.1);
  });
});

describe("LiveVoiceSection idleStopMinutes (omp 19.8.6, issue #1853)", () => {
  it("renders as a numeric field, commits 15 and 0, and shows its hint", async () => {
    const commit = vi.fn();
    mountWith(
      {
        idleStopMinutesEntry: {
          key: LIVE_IDLE_STOP_MINUTES_KEY,
          type: "number",
          description: "fallback description",
          value: 10,
          globalValue: 10,
          options: null,
          layer: "global",
        },
      },
      commit,
    );
    const field = document.body.querySelector<HTMLInputElement>(
      `input[aria-label="${LIVE_IDLE_STOP_MINUTES_KEY}"]`,
    );
    expect(field).not.toBeNull();
    expect(document.body.textContent).toContain("auto-stops");
    expect(document.body.textContent).toContain("0 keeps calls open");
    await typeInto(field!, "15");
    await pressEnter(field!);
    expect(commit).toHaveBeenCalledWith(LIVE_IDLE_STOP_MINUTES_KEY, 15);
    await typeInto(field!, "0");
    await pressEnter(field!);
    expect(commit).toHaveBeenLastCalledWith(LIVE_IDLE_STOP_MINUTES_KEY, 0);
  });
});
