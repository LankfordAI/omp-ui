import { afterEach, describe, expect, it, vi } from "vitest";
import { createSpeakerGate, openLivePeer, type PlayableSpeaker } from "./live-peer";

/** Speaker stub: jsdom has no WebRTC or audio stack; the gate only touches three members. */
function stubSpeaker(playingAtStart = false): PlayableSpeaker & {
  pauses: number;
  plays: number;
  paused: boolean;
} {
  const speaker = {
    paused: !playingAtStart,
    pauses: 0,
    plays: 0,
    pause(): void {
      speaker.pauses += 1;
      speaker.paused = true;
    },
    play(): Promise<void> {
      speaker.plays += 1;
      speaker.paused = false;
      return Promise.resolve();
    },
  };
  return speaker;
}

describe("createSpeakerGate (half-duplex, ADR-0087)", () => {
  it("pauses a playing speaker on open and resumes it exactly once on close", () => {
    const speaker = stubSpeaker(true);
    const gate = createSpeakerGate(speaker);
    gate.setMicOpen(true);
    expect(speaker.paused).toBe(true);
    expect(speaker.pauses).toBe(1);
    gate.setMicOpen(false);
    expect(speaker.plays).toBe(1);
    expect(speaker.paused).toBe(false);
  });

  it("does not resume audio that was never playing", () => {
    const speaker = stubSpeaker(false);
    const gate = createSpeakerGate(speaker);
    gate.setMicOpen(true);
    expect(speaker.pauses).toBe(1);
    gate.setMicOpen(false);
    expect(speaker.plays).toBe(0);
  });

  it("ignores repeated opens: a reply that starts mid-hold is not resumed on close", () => {
    const speaker = stubSpeaker(false);
    const gate = createSpeakerGate(speaker);
    gate.setMicOpen(true);
    // The release tail's re-press path calls setMicEnabled(true) again.
    gate.setMicOpen(true);
    expect(speaker.pauses).toBe(1);
    // A reply begins while the mic is open (server-side append plays into the
    // paused element is moot; the rule is: resume iff playing when the hold began).
    gate.setMicOpen(false);
    expect(speaker.plays).toBe(0);
  });

  it("swallows a rejecting play() from an ended remote track", async () => {
    const speaker = stubSpeaker(true);
    speaker.play = () => Promise.reject(new Error("ended"));
    const gate = createSpeakerGate(speaker);
    gate.setMicOpen(true);
    expect(() => gate.setMicOpen(false)).not.toThrow();
    await Promise.resolve();
    await Promise.resolve();
  });

  it("is inert when closed without a prior open", () => {
    const speaker = stubSpeaker(true);
    const gate = createSpeakerGate(speaker);
    gate.setMicOpen(false);
    expect(speaker.plays).toBe(0);
    expect(speaker.pauses).toBe(0);
  });

  it("startPlayback plays immediately when the microphone is closed", () => {
    const speaker = stubSpeaker(false);
    const gate = createSpeakerGate(speaker);
    gate.startPlayback();
    expect(speaker.plays).toBe(1);
    expect(speaker.paused).toBe(false);
  });

  it("startPlayback defers playback while the microphone is open and starts it on close", () => {
    const speaker = stubSpeaker(false);
    const gate = createSpeakerGate(speaker);
    gate.setMicOpen(true);
    gate.startPlayback();
    expect(speaker.plays).toBe(0);
    expect(speaker.paused).toBe(true);
    gate.setMicOpen(false);
    expect(speaker.plays).toBe(1);
    expect(speaker.paused).toBe(false);
  });
});

describe("openLivePeer dialect handling (#1829)", () => {
  function installWebRtcStubs() {
    const sent: string[] = [];
    const channel = {
      readyState: "open",
      onopen: null as (() => void) | null,
      onclose: null as (() => void) | null,
      onmessage: null as ((e: { data: string }) => void) | null,
      send: vi.fn((payload: string) => sent.push(payload)),
      close: vi.fn(),
    };
    const track = { enabled: true, stop: vi.fn(), onended: null as (() => void) | null };
    const mic = { getAudioTracks: () => [track], getTracks: () => [track] };
    class StubRTCPeerConnection {
      iceGatheringState = "complete";
      connectionState = "connected";
      localDescription: { sdp: string } | null = null;
      ontrack: ((e: unknown) => void) | null = null;
      onconnectionstatechange: (() => void) | null = null;
      onicegatheringstatechange: (() => void) | null = null;
      createDataChannel() { return channel; }
      addTrack() {}
      async createOffer() { return { sdp: "v=0 stub-offer" }; }
      async setLocalDescription(desc: { sdp: string }) { this.localDescription = desc; }
      async setRemoteDescription() {}
      close = vi.fn();
    }
    class StubAudioContext {
      createAnalyser() { return { fftSize: 8, getFloatTimeDomainData: vi.fn() }; }
      createMediaStreamSource() { return { connect: vi.fn() }; }
      close = vi.fn(async () => {});
    }
    class StubAudio {
      paused = true;
      srcObject: unknown = null;
      pause = vi.fn(() => { this.paused = true; });
      play = vi.fn(async () => { this.paused = false; });
    }
    vi.stubGlobal("window", globalThis);
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: vi.fn(async () => mic) } });
    vi.stubGlobal("RTCPeerConnection", StubRTCPeerConnection);
    vi.stubGlobal("AudioContext", StubAudioContext);
    vi.stubGlobal("Audio", StubAudio);
    return { channel, sent };
  }

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("handles Codex frameless dialect and runtime self-correction to public dialect", async () => {
    const { channel, sent } = installWebRtcStubs();
    const onSessionStarted = vi.fn();
    const onUserTurnDone = vi.fn();
    const peer = await openLivePeer({
      onSessionStarted,
      onLevels: vi.fn(),
      onUserTurnDone,
      onFailed: vi.fn(),
    });
    expect(peer.dialect).toBe("frameless");

    channel.onmessage?.({ data: JSON.stringify({ type: "session.started" }) });
    expect(onSessionStarted).toHaveBeenCalledTimes(1);

    peer.sendContextAppend({ text: "hello", channel: "commentary" });
    expect(JSON.parse(sent.at(-1)!)).toEqual({
      type: "session.context.append",
      channel: "commentary",
      content: [{ type: "input_text", text: "hello" }],
    });

    channel.onmessage?.({ data: JSON.stringify({ type: "turn.done", turn: { role: "user" } }) });
    expect(onUserTurnDone).toHaveBeenCalledTimes(1);

    // Self-correct to public dialect on first Stencil event.
    channel.onmessage?.({
      data: JSON.stringify({ type: "session.input_transcript.delta", start_ms: 0, end_ms: 100 }),
    });
    expect(peer.dialect).toBe("public");
    peer.sendContextAppend({ text: "after switch", channel: "commentary" });
    expect(JSON.parse(sent.at(-1)!)).toEqual({
      type: "session.commentary.append",
      delegation_id: null,
      content: "after switch",
    });

    peer.close();
  });

  it("flushes Stencil Cloud appends via channel.onopen fallback and detects quiet/gap turn end", async () => {
    vi.useFakeTimers();
    const { channel, sent } = installWebRtcStubs();
    const onSessionStarted = vi.fn();
    const onUserTurnDone = vi.fn();
    const peer = await openLivePeer({
      initialDialect: "public",
      onSessionStarted,
      onLevels: vi.fn(),
      onUserTurnDone,
      onFailed: vi.fn(),
    });
    expect(peer.dialect).toBe("public");

    channel.onopen?.();
    vi.advanceTimersByTime(300);
    expect(onSessionStarted).toHaveBeenCalledTimes(1);

    peer.sendContextAppend({ text: "recap" });
    expect(JSON.parse(sent.at(-1)!)).toEqual({
      type: "session.commentary.append",
      delegation_id: null,
      content: "recap",
    });

    // Gap >= 800ms with assistant activity closes prior user turn.
    channel.onmessage?.({
      data: JSON.stringify({ type: "session.input_transcript.delta", start_ms: 100, end_ms: 300 }),
    });
    channel.onmessage?.({
      data: JSON.stringify({ type: "session.output_transcript.delta" }),
    });
    channel.onmessage?.({
      data: JSON.stringify({ type: "session.input_transcript.delta", start_ms: 1200, end_ms: 1500 }),
    });
    expect(onUserTurnDone).toHaveBeenCalledTimes(1);

    // Quiet timer (2000ms) closes the second user turn.
    vi.advanceTimersByTime(2_100);
    expect(onUserTurnDone).toHaveBeenCalledTimes(2);

    peer.close();
  });
});
