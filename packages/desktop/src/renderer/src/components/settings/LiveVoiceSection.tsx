import { useEffect, useState } from "react";
import type { OmpSettingEntry, OmpSettingValue } from "@omp-ui/core/types";
import {
  LIVE_IDLE_STOP_MINUTES_KEY,
  LIVE_MODEL_SETTING_KEY,
  LIVE_PROVIDER_SETTING_KEY,
  LIVE_VOICE_SETTING_GROUP,
} from "@omp-ui/core/omp-settings-keys";
import { SPEECH_SPEED_BAND } from "../../lib/live-voice";
import { Label } from "../ui";
import { ROW_HINTS } from "./OmpPage";
import { CommitField, Row, SettingControl, layerBadge } from "./rows";
import arborSample from "../../assets/live-voice/arbor.mp3?url";
import breezeSample from "../../assets/live-voice/breeze.mp3?url";
import coveSample from "../../assets/live-voice/cove.mp3?url";
import emberSample from "../../assets/live-voice/ember.mp3?url";
import juniperSample from "../../assets/live-voice/juniper.mp3?url";
import mapleSample from "../../assets/live-voice/maple.mp3?url";
import solSample from "../../assets/live-voice/sol.mp3?url";
import spruceSample from "../../assets/live-voice/spruce.mp3?url";
import valeSample from "../../assets/live-voice/vale.mp3?url";

/**
 * Bundled previews for the nine GPT-Live realtime voices (#813). The names
 * are ChatGPT's proprietary voices; no public sample audio exists (the TTS
 * endpoint and `omp say` reject them), so short clips were rendered once
 * through the realtime API and committed beside this file. A curated map,
 * not a glob: an omp voice list that drifts from the nine degrades to the
 * dropdown alone — an option with no entry here gets no play button.
 */
const SAMPLE_BY_VOICE: Record<string, string> = {
  arbor: arborSample,
  breeze: breezeSample,
  cove: coveSample,
  ember: emberSample,
  juniper: juniperSample,
  maple: mapleSample,
  sol: solSample,
  spruce: spruceSample,
  vale: valeSample,
};

// One clip at a time across every mount of this section: starting a sample
// stops the previous one, which is the behavior a list of buttons needs.
const previewAudio = new Audio();

/**
 * The omp page's "Live voice" section (#802, #813): the generic enum row for
 * `live.voice`, the two local-speech-rate rows (#836), plus a play button per
 * voice with a bundled sample, so a picking user hears the timbre before
 * committing it through `omp config set`. Playback is local static audio only
 * — no getUserMedia, no autoplay, and omp-ui never touches the realtime API
 * here (the #778 shape).
 */
const LIVE_MODEL_LABELS: Record<string, string> = {
  "openai/gpt-live-1.1": "GPT-Live 1.1",
  "xai/grok-voice-3.0": "Grok Voice 3.0",
};

export function LiveVoiceSection({
  providerEntry,
  modelEntry,
  entry,
  speechCloudEntry,
  speechSpeedEntry,
  localSpeedEntry,
  sleepPreventionEntry,
  inputDeviceEntry,
  outputDeviceEntry,
  echoCancellationEntry,
  noiseSuppressionEntry,
  autoGainEntry,
  idleStopMinutesEntry,
  pendingKey,
  commit,
}: {
  /** The live.provider snapshot entry (omp 19.8.2, issue #1827). */
  providerEntry?: OmpSettingEntry;
  /** The live.model snapshot entry (omp 19.8.9, issue #1878). */
  modelEntry?: OmpSettingEntry;
  /** The live.voice snapshot entry; undefined when omp predates the key. */
  entry: OmpSettingEntry | undefined;
  /** The speech.cloud snapshot entry; undefined when omp predates the key. */
  speechCloudEntry?: OmpSettingEntry;
  /** The speech.speed snapshot entry; undefined when omp predates the key. */
  speechSpeedEntry?: OmpSettingEntry;
  /** The tts.localSpeed snapshot entry; undefined when omp predates the key. */
  localSpeedEntry?: OmpSettingEntry;
  /** The live.sleepPrevention snapshot entry (omp 19.4.3, issue #1576). */
  sleepPreventionEntry?: OmpSettingEntry;
  /** The live.inputDevice snapshot entry (omp 19.7.0, issue #1765). */
  inputDeviceEntry?: OmpSettingEntry;
  /** The live.outputDevice snapshot entry (omp 19.7.0, issue #1765). */
  outputDeviceEntry?: OmpSettingEntry;
  /** The live.echoCancellation snapshot entry (omp 19.7.0, issue #1765). */
  echoCancellationEntry?: OmpSettingEntry;
  /** The live.noiseSuppression snapshot entry (omp 19.7.0, issue #1765). */
  noiseSuppressionEntry?: OmpSettingEntry;
  /** The live.autoGain snapshot entry (omp 19.7.0, issue #1765). */
  autoGainEntry?: OmpSettingEntry;
  /** The live.idleStopMinutes snapshot entry (omp 19.8.6, issue #1853). */
  idleStopMinutesEntry?: OmpSettingEntry;
  pendingKey: string | null;
  commit: (key: string, value: OmpSettingValue) => void;
}) {
  const [playing, setPlaying] = useState<string | null>(null);

  // A section unmount (navigating away from Settings) ends the clip; a clip
  // that simply runs out clears the stop button's state.
  useEffect(() => {
    const ended = (): void => setPlaying(null);
    previewAudio.addEventListener("ended", ended);
    return () => {
      previewAudio.removeEventListener("ended", ended);
      previewAudio.pause();
    };
  }, []);

  if (
    providerEntry === undefined &&
    modelEntry === undefined &&
    entry === undefined &&
    speechCloudEntry === undefined &&
    speechSpeedEntry === undefined &&
    localSpeedEntry === undefined &&
    sleepPreventionEntry === undefined &&
    inputDeviceEntry === undefined &&
    outputDeviceEntry === undefined &&
    echoCancellationEntry === undefined &&
    noiseSuppressionEntry === undefined &&
    autoGainEntry === undefined &&
    idleStopMinutesEntry === undefined
  ) {
    return null;
  }

  const samples =
    entry === undefined
      ? []
      : (entry.options ?? []).filter(
          (option) => SAMPLE_BY_VOICE[option] !== undefined,
        );

  const toggle = (voice: string): void => {
    if (playing === voice) {
      previewAudio.pause();
      setPlaying(null);
      return;
    }
    previewAudio.pause();
    previewAudio.src = SAMPLE_BY_VOICE[voice];
    previewAudio.currentTime = 0;
    setPlaying(voice);
    void previewAudio.play().catch(() => setPlaying(null));
  };

  return (
    <section className="px-4 pt-3">
      <Label>{LIVE_VOICE_SETTING_GROUP.title}</Label>
      <div className="mt-1 divide-y divide-line-soft">
        {providerEntry !== undefined && (
          <Row
            settingId={`omp:${LIVE_PROVIDER_SETTING_KEY}`}
            title={providerEntry.key}
            hint={ROW_HINTS[providerEntry.key] ?? providerEntry.description}
            badge={layerBadge(providerEntry.layer)}
          >
            <SettingControl entry={providerEntry} pendingKey={pendingKey} commit={commit} />
          </Row>
        )}
        {modelEntry !== undefined && (
          <Row
            settingId={`omp:${LIVE_MODEL_SETTING_KEY}`}
            title={modelEntry.key}
            hint={ROW_HINTS[modelEntry.key] ?? modelEntry.description}
            badge={layerBadge(modelEntry.layer)}
          >
            <SettingControl
              entry={modelEntry}
              pendingKey={pendingKey}
              commit={commit}
              optionLabels={LIVE_MODEL_LABELS}
            />
          </Row>
        )}
        {entry !== undefined && (
          <Row
            title={entry.key}
            hint={entry.description}
            badge={layerBadge(entry.layer)}
          >
            <SettingControl entry={entry} pendingKey={pendingKey} commit={commit} />
          </Row>
        )}
        {speechCloudEntry !== undefined && (
          <Row
            title={speechCloudEntry.key}
            hint={ROW_HINTS[speechCloudEntry.key] ?? speechCloudEntry.description}
            badge={layerBadge(speechCloudEntry.layer)}
          >
            <SettingControl entry={speechCloudEntry} pendingKey={pendingKey} commit={commit} />
          </Row>
        )}
        {speechSpeedEntry !== undefined && (
          <SpeedRow entry={speechSpeedEntry} pendingKey={pendingKey} commit={commit} />
        )}
        {localSpeedEntry !== undefined && (
          <SpeedRow entry={localSpeedEntry} pendingKey={pendingKey} commit={commit} />
        )}
        {sleepPreventionEntry !== undefined && (
          <Row
            title={sleepPreventionEntry.key}
            hint={sleepPreventionEntry.description}
            badge={layerBadge(sleepPreventionEntry.layer)}
          >
            <SettingControl
              entry={sleepPreventionEntry}
              pendingKey={pendingKey}
              commit={commit}
            />
          </Row>
        )}
        {[
          inputDeviceEntry,
          outputDeviceEntry,
          echoCancellationEntry,
          noiseSuppressionEntry,
          autoGainEntry,
        ].map((rowEntry) =>
          rowEntry === undefined ? null : (
            <Row
              key={rowEntry.key}
              settingId={`omp:${rowEntry.key}`}
              title={rowEntry.key}
              hint={rowEntry.description}
              badge={layerBadge(rowEntry.layer)}
            >
              <SettingControl
                entry={rowEntry}
                pendingKey={pendingKey}
                commit={commit}
              />
            </Row>
          ),
        )}
        {idleStopMinutesEntry !== undefined && (
          <Row
            settingId={`omp:${LIVE_IDLE_STOP_MINUTES_KEY}`}
            title={idleStopMinutesEntry.key}
            hint={ROW_HINTS[idleStopMinutesEntry.key] ?? idleStopMinutesEntry.description}
            badge={layerBadge(idleStopMinutesEntry.layer)}
          >
            <SettingControl
              entry={idleStopMinutesEntry}
              pendingKey={pendingKey}
              commit={commit}
            />
          </Row>
        )}
        {samples.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 py-2.5">
            {samples.map((voice) => (
              <button
                key={voice}
                type="button"
                onClick={() => toggle(voice)}
                title={playing === voice ? `stop the ${voice} sample` : `play a ${voice} sample`}
                className={
                  "chrome-label h-6 rounded-md border px-2 transition-colors duration-150 " +
                  (playing === voice
                    ? "border-line-strong bg-raised text-ink"
                    : "border-line bg-transparent text-ink-mid hover:border-line-strong hover:text-ink")
                }
              >
                {playing === voice ? `■ ${voice}` : `▶ ${voice}`}
              </button>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

/**
 * One local-speech-rate row (issue #836). omp clamps at synthesis time but
 * stores whatever was written, so the draft is clamped here too and the
 * config file keeps the value the user actually meant. Phonon clamps speech
 * to 0.8–1.3 at synthesis time (issue #1198).
 * Empty/non-finite reverts, mirroring SettingControl's number rule.
 */
function SpeedRow({
  entry,
  pendingKey,
  commit,
}: {
  entry: OmpSettingEntry;
  pendingKey: string | null;
  commit: (key: string, value: OmpSettingValue) => void;
}) {
  const { min, max } = SPEECH_SPEED_BAND;
  const onCommit = (raw: string): void => {
    const value = Number(raw);
    if (raw.trim() === "" || !Number.isFinite(value)) return;
    commit(entry.key, Math.min(max, Math.max(min, value)));
  };
  return (
    <Row
      title={entry.key}
      hint={entry.description}
      badge={layerBadge(entry.layer)}
    >
      <CommitField
        current={entry.value === undefined ? "" : String(entry.value)}
        kind="number"
        label={entry.key}
        disabled={pendingKey === entry.key}
        className="w-24"
        onCommit={onCommit}
      />
    </Row>
  );
}
