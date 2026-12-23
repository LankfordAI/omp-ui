import { useEffect, useState } from "react";
import {
  COMPOSER_PREDICTION_ALTERNATIVES_KEY,
  COMPOSER_PREDICTION_TIMEOUT_MS_KEY,
  COMPOSER_PREDICTIONS_KEY,
  DISPLAY_SHOW_TOKEN_USAGE_KEY,
  DISPLAY_STEP_SUMMARIES_KEY,
  DISPLAY_USAGE_ENABLED_KEY,
  DISPLAY_USAGE_ITEMS_KEY,
  LIVE_AUTO_GAIN_KEY,
  LIVE_ECHO_CANCELLATION_KEY,
  LIVE_IDLE_STOP_MINUTES_KEY,
  LIVE_INPUT_DEVICE_KEY,
  LIVE_NOISE_SUPPRESSION_KEY,
  LIVE_MODEL_SETTING_KEY,
  LIVE_OUTPUT_DEVICE_KEY,
  LIVE_PROVIDER_SETTING_KEY,
  LIVE_SLEEP_PREVENTION_SETTING_KEY,
  LIVE_VOICE_SETTING_KEY,
  SPEECH_CLOUD_SETTING_KEY,
  SPEECH_SPEED_SETTING_KEY,
  STATUS_LINE_SEGMENT_OPTIONS_KEY,
  TTS_LOCAL_SPEED_SETTING_KEY,
} from "@omp-ui/core/omp-settings-keys";
import { displayMessage } from "../../backend";
import { playNotificationCue } from "../../lib/notification-cues";
import { IS_ELECTRON } from "../../lib/platform";
import { SCALE_STEPS, setTranscriptScale, useTranscriptScale } from "../../lib/text-scale";
import { useStore } from "../../store";
import { Button, Switch } from "../ui";
import { DisplaySection, ThemesTab } from "./AppearancePage";
import { AudioDevicePicker, type AudioDevicesLoad } from "./AudioDevicePicker";
import { ComposerPredictionSection } from "./ComposerPredictionSection";
import { StepSummariesSection } from "./StepSummariesSection";
import { UsageDisplaySection } from "./UsageDisplaySection";
import {
  DictationModelPicker,
  NOTIFICATION_CUE_PREVIEWS,
  type SttModelsLoad,
} from "./GeneralPage";
import { KeyboardPage } from "./KeyboardPage";
import { LiveVoiceSection } from "./LiveVoiceSection";
import {
  OmpSettingGroupBlocks,
  OmpStatusBanner,
  ompEntriesByKey,
  type DomainViewContext,
} from "./omp-helpers";
import { FIELD, Row } from "./rows";
import { SessionRowsTab } from "./SessionRowsTab";
import { StatusLineSection } from "./StatusLineSection";

function NotificationsVoiceTab({ ctx }: { ctx: DomainViewContext }) {
  const state = useStore((s) => s.state);
  const setDesktopNotifications = useStore((s) => s.setDesktopNotifications);
  const setDesktopNotificationSounds = useStore((s) => s.setDesktopNotificationSounds);
  const setVoiceInputEnabled = useStore((s) => s.setVoiceInputEnabled);
  const setAudioDevice = useStore((s) => s.setAudioDevice);
  const readAudioDevices = useStore((s) => s.readAudioDevices);
  const setSttModel = useStore((s) => s.setSttModel);
  const readSttModels = useStore((s) => s.readSttModels);

  const [audioDevices, setAudioDevices] = useState<AudioDevicesLoad>({ status: "loading" });
  const [sttModels, setSttModels] = useState<SttModelsLoad>({ status: "loading" });

  useEffect(() => {
    readSttModels().then(
      (snapshot) => setSttModels({ status: "loaded", snapshot }),
      (err: unknown) =>
        setSttModels({
          status: "loaded",
          snapshot: { models: [], discovered: false, error: displayMessage(err) },
        }),
    );
  }, [readSttModels]);

  useEffect(() => {
    if (!IS_ELECTRON) return;
    readAudioDevices().then(
      (snapshot) => setAudioDevices({ status: "loaded", snapshot }),
      (err: unknown) =>
        setAudioDevices({
          status: "loaded",
          snapshot: {
            devices: [],
            currentInput: null,
            currentOutput: null,
            supported: false,
            error: displayMessage(err),
          },
        }),
    );
  }, [readAudioDevices]);

  const byKey = ompEntriesByKey(ctx.load);

  return (
    <div className="pb-3">
      <div className="divide-y divide-line-soft px-4">
        <Row
          settingId="desktop-notifications"
          title="Desktop notifications"
          hint="Posts an OS notification when a background session finishes a turn or waits on your answer."
        >
          <Switch
            on={state?.desktopNotifications ?? true}
            onChange={(next) => void setDesktopNotifications(next)}
            label="Desktop notifications"
          />
        </Row>
        <Row
          settingId="desktop-notification-sounds"
          title="Desktop notification sounds"
          hint="Plays a synthesized cue alongside each desktop notification."
        >
          <div className="flex flex-wrap items-center justify-end gap-2">
            <div className="flex flex-wrap items-center gap-1">
              {NOTIFICATION_CUE_PREVIEWS.map(({ cue, label }) => (
                <Button
                  key={cue}
                  size="xs"
                  variant="ghost"
                  onClick={() => playNotificationCue(cue)}
                >
                  {label}
                </Button>
              ))}
            </div>
            <Switch
              on={state?.desktopNotificationSounds ?? true}
              onChange={(next) => void setDesktopNotificationSounds(next)}
              label="Desktop notification sounds"
            />
          </div>
        </Row>
        <Row
          settingId="voice-input"
          title="Voice input"
          hint="Adds a microphone button to every composer; each phrase is transcribed by the provider below when you pause and inserted into the draft, never sent."
        >
          <Switch
            on={state?.voiceInputEnabled === true}
            onChange={(next) => void setVoiceInputEnabled(next)}
            label="Voice input"
          />
        </Row>
        {IS_ELECTRON && (
          <Row
            title="Audio device"
            hint={
              audioDevices.status === "loaded" && !audioDevices.snapshot.supported
                ? "Device selection isn’t supported on this platform yet; the system default is used."
                : "Microphone and speakers for dictation and live voice. Sets the system-wide default for each role while active."
            }
            stacked
          >
            <AudioDevicePicker
              valueInput={state?.audioInputDevice ?? null}
              valueOutput={state?.audioOutputDevice ?? null}
              load={audioDevices}
              onSelect={(role, id) => void setAudioDevice(role, id)}
            />
          </Row>
        )}
        <Row
          title="Dictation model"
          hint="Discovered from the installed OMP's speech-to-text catalog. Auto uses the first model a stored provider key makes callable."
          stacked
        >
          <DictationModelPicker
            value={state?.sttModel ?? null}
            load={sttModels}
            onSelect={(selector) => void setSttModel(selector)}
          />
        </Row>
      </div>

      <OmpStatusBanner load={ctx.load} writeError={ctx.writeError} retry={ctx.retry} />
      {ctx.load.status === "loaded" && ctx.load.snapshot.error === null && (
        <div data-setting-id={`omp:${LIVE_VOICE_SETTING_KEY}`}>
          <LiveVoiceSection
            providerEntry={byKey.get(LIVE_PROVIDER_SETTING_KEY)}
            modelEntry={byKey.get(LIVE_MODEL_SETTING_KEY)}
            entry={byKey.get(LIVE_VOICE_SETTING_KEY)}
            speechCloudEntry={byKey.get(SPEECH_CLOUD_SETTING_KEY)}
            speechSpeedEntry={byKey.get(SPEECH_SPEED_SETTING_KEY)}
            localSpeedEntry={byKey.get(TTS_LOCAL_SPEED_SETTING_KEY)}
            sleepPreventionEntry={byKey.get(LIVE_SLEEP_PREVENTION_SETTING_KEY)}
            inputDeviceEntry={byKey.get(LIVE_INPUT_DEVICE_KEY)}
            outputDeviceEntry={byKey.get(LIVE_OUTPUT_DEVICE_KEY)}
            echoCancellationEntry={byKey.get(LIVE_ECHO_CANCELLATION_KEY)}
            noiseSuppressionEntry={byKey.get(LIVE_NOISE_SUPPRESSION_KEY)}
            autoGainEntry={byKey.get(LIVE_AUTO_GAIN_KEY)}
            idleStopMinutesEntry={byKey.get(LIVE_IDLE_STOP_MINUTES_KEY)}
            pendingKey={ctx.pendingKey}
            commit={ctx.commit}
          />
        </div>
      )}
    </div>
  );
}

export function AppearanceDomain({ ctx }: { ctx: DomainViewContext }) {
  const scale = useTranscriptScale();
  const byKey = ompEntriesByKey(ctx.load);

  if (ctx.subTab === "themes") {
    return (
      <div data-setting-id="themes" className="px-4 pb-3">
        <ThemesTab />
      </div>
    );
  }

  if (ctx.subTab === "rows") {
    return (
      <div data-setting-id="session-rows" className="px-4 pb-3">
        <SessionRowsTab />
      </div>
    );
  }

  if (ctx.subTab === "notifications") {
    return <NotificationsVoiceTab ctx={ctx} />;
  }

  if (ctx.subTab === "keyboard") {
    return (
      <div className="pb-3">
        <div data-setting-id="keyboard-shortcuts">
          <KeyboardPage />
        </div>
        <OmpStatusBanner load={ctx.load} writeError={ctx.writeError} retry={ctx.retry} />
        {ctx.load.status === "loaded" && ctx.load.snapshot.error === null && (
          <OmpSettingGroupBlocks
            titles={["Input", "Terminal (Vim)"]}
            byKey={byKey}
            pendingKey={ctx.pendingKey}
            commit={ctx.commit}
          />
        )}
      </div>
    );
  }

  // Display sub-tab
  return (
    <div className="pb-3">
      <div className="px-4">
        <DisplaySection />
        <div className="border-t border-line-soft">
          <Row
            settingId="transcript-text-size"
            title="Transcript text size"
            hint="Native transcripts only — the rest of the chrome is an app, not a document."
          >
            <select
              aria-label="Transcript text size"
              value={String(scale)}
              onChange={(e) => setTranscriptScale(Number(e.target.value))}
              className={FIELD}
            >
              {SCALE_STEPS.map((step) => (
                <option key={step} value={String(step)}>
                  {Math.round(step * 100)}%
                </option>
              ))}
            </select>
          </Row>
        </div>
      </div>

      <OmpStatusBanner load={ctx.load} writeError={ctx.writeError} retry={ctx.retry} />
      {ctx.load.status === "loaded" && ctx.load.snapshot.error === null && (
        <>
          <OmpSettingGroupBlocks
            titles={["Display"]}
            byKey={byKey}
            pendingKey={ctx.pendingKey}
            commit={ctx.commit}
          />
          <UsageDisplaySection
            enabledEntry={byKey.get(DISPLAY_USAGE_ENABLED_KEY)}
            itemsEntry={byKey.get(DISPLAY_USAGE_ITEMS_KEY)}
            pendingKey={ctx.pendingKey}
            commit={ctx.commit}
          />
          <div data-setting-id={`omp:${STATUS_LINE_SEGMENT_OPTIONS_KEY}`}>
            <StatusLineSection
              entry={byKey.get(STATUS_LINE_SEGMENT_OPTIONS_KEY)}
              pendingKey={ctx.pendingKey}
              commit={ctx.commit}
            />
          </div>
          <div data-setting-id={`omp:${COMPOSER_PREDICTIONS_KEY}`}>
            <ComposerPredictionSection
              masterEntry={byKey.get(COMPOSER_PREDICTIONS_KEY)}
              alternativesEntry={byKey.get(COMPOSER_PREDICTION_ALTERNATIVES_KEY)}
              timeoutEntry={byKey.get(COMPOSER_PREDICTION_TIMEOUT_MS_KEY)}
              pendingKey={ctx.pendingKey}
              commit={ctx.commit}
            />
          </div>
          <div data-setting-id={`omp:${DISPLAY_STEP_SUMMARIES_KEY}`}>
            <StepSummariesSection
              tokenUsageEntry={byKey.get(DISPLAY_SHOW_TOKEN_USAGE_KEY)}
              usageEnabledEntry={byKey.get(DISPLAY_USAGE_ENABLED_KEY)}
              usageItemsEntry={byKey.get(DISPLAY_USAGE_ITEMS_KEY)}
              stepSummariesEntry={byKey.get(DISPLAY_STEP_SUMMARIES_KEY)}
              pendingKey={ctx.pendingKey}
              commit={ctx.commit}
            />
          </div>
        </>
      )}
    </div>
  );
}
