import { bytesToBase64 } from "./clipboard-image";
import { PhraseSegmenter } from "./stt-segmenter";
import { concatChunks, encodeWavPcm16, resampleLinear, STT_SAMPLE_RATE } from "./stt-wav";

/**
 * Shared microphone-to-STT phrase capture (issue #647, #746, ADR-0109).
 *
 * Used by both composer dictation (`use-dictation.ts`) and Live Voice buffered
 * long-turn capture (`session-params.ts`). Pulls audio through a
 * `ScriptProcessorNode` (no MediaRecorder/Blob, which throws NotReadableError
 * under Electron's sandbox), segments phrases with `PhraseSegmenter`, resamples
 * to 16 kHz mono WAV, and dispatches `backend.transcribeAudio` while capture
 * continues, delivering transcribed phrases strictly in spoken order.
 */

/** ½ s at 16 kHz: a shorter phrase is a mis-click and is never billed. */
export const MIN_STT_SAMPLES_AT_16K = 8_000;

/** A rejected invoke's message without Electron's remote-method wrapper. */
export function sttInvokeMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw.replace(/^Error invoking remote method '[^']*': (?:Error: )?/, "");
}

/** Human-readable error for a failed `getUserMedia` call. */
export function sttMicErrorMessage(err: unknown): string {
  const name = err instanceof Error && "name" in err ? (err as DOMException).name : "";
  return name === "NotAllowedError"
    ? "microphone access was blocked — check your OS privacy settings"
    : name === "NotReadableError"
      ? "the microphone is busy or missing"
      : `could not open the microphone: ${err instanceof Error ? err.message : String(err)}`;
}

/** Encodes a phrase's PCM chunks to 16 kHz mono WAV base64, or null if shorter than MIN_STT_SAMPLES_AT_16K. */
export function encodeSttPhrase(
  chunks: Float32Array[],
  sampleRate: number,
  minSamples: number = MIN_STT_SAMPLES_AT_16K,
): string | null {
  const mono16 = resampleLinear(concatChunks(chunks).samples, sampleRate, STT_SAMPLE_RATE);
  if (mono16.length < minSamples) return null;
  return bytesToBase64(encodeWavPcm16(mono16, STT_SAMPLE_RATE));
}

export interface SttCaptureEvents {
  /** Transcribes one 16 kHz mono WAV base64 phrase. */
  transcribe(audioBase64: string): Promise<{ text: string }>;
  /** Fired in spoken order as each non-empty phrase transcribes. */
  onPhrase(text: string): void;
  /** Fired if a phrase transcription request rejects. */
  onError(message: string): void;
}

export interface SttCaptureHandle {
  /** Stops the microphone, flushes the open phrase, and resolves when all
   *  in-flight phrase transcriptions have settled. Returns all joined text
   *  (or empty string if nothing voiced or cancelled/errored). */
  finish(): Promise<string>;
  /** Stops the microphone immediately and drops any in-flight replies. */
  cancel(): void;
}

export type SttCaptureFactory = (events: SttCaptureEvents) => Promise<SttCaptureHandle>;

async function openBrowserSttCapture(events: SttCaptureEvents): Promise<SttCaptureHandle> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
  });
  const ctx = new AudioContext();
  const source = ctx.createMediaStreamSource(stream);
  const sink = ctx.createGain();
  sink.gain.value = 0; // muted: pulls audio without feedback
  source.connect(sink);
  sink.connect(ctx.destination);
  const segmenter = new PhraseSegmenter(ctx.sampleRate);
  const processor = ctx.createScriptProcessor(4096, 1, 1);

  let closed = false;
  let cancelled = false;
  let failed = false;
  let tail = Promise.resolve();
  const phrases: string[] = [];

  const closeAudio = (): Promise<void> => {
    if (closed) return Promise.resolve();
    closed = true;
    processor.onaudioprocess = null;
    processor.disconnect();
    source.disconnect();
    sink.disconnect();
    for (const track of stream.getTracks()) track.stop();
    return ctx.close().catch(() => undefined);
  };

  const dispatch = (chunks: Float32Array[]): void => {
    const audioBase64 = encodeSttPhrase(chunks, ctx.sampleRate);
    if (audioBase64 === null) return;
    const request = events.transcribe(audioBase64);
    request.catch(() => undefined);
    tail = tail.then(async () => {
      let text: string;
      try {
        ({ text } = await request);
      } catch (err) {
        if (cancelled || failed) return;
        failed = true;
        void closeAudio();
        events.onError(sttInvokeMessage(err));
        return;
      }
      if (cancelled || failed) return;
      const trimmed = text.trim();
      if (trimmed === "") return;
      phrases.push(trimmed);
      events.onPhrase(trimmed);
    });
  };

  processor.onaudioprocess = (event) => {
    if (closed || cancelled || failed) return;
    const phrase = segmenter.push(new Float32Array(event.inputBuffer.getChannelData(0)));
    if (phrase !== null) dispatch(phrase);
  };
  source.connect(processor);
  processor.connect(sink);

  return {
    finish: async () => {
      if (cancelled) return "";
      const last = segmenter.flush();
      await closeAudio();
      if (!cancelled && !failed && last !== null) dispatch(last);
      await tail;
      if (cancelled || failed) return "";
      return phrases.join(" ");
    },
    cancel: () => {
      cancelled = true;
      void closeAudio();
    },
  };
}

let captureFactory: SttCaptureFactory = openBrowserSttCapture;

export function openSttCapture(events: SttCaptureEvents): Promise<SttCaptureHandle> {
  return captureFactory(events);
}

/** Test seam: null restores the browser capture implementation. */
export function setSttCaptureFactoryForTests(next: SttCaptureFactory | null): void {
  captureFactory = next ?? openBrowserSttCapture;
}
