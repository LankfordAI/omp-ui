# Live voice turn control: Quicksilver wire probe and client-buffered turn path

> **Status:** Accepted, 2026-12-09.

Amends [ADR-0070](0070-live-voice-holds-to-talk.md) and
[ADR-0071](0071-live-voice-runs-on-a-renderer-owned-peer.md).
Verified against `omp 19.4.9` (`gpt-live-1.1-codex` over
`POST /codex/realtime/calls?intent=quicksilver&architecture=avas`,
`OpenAI-Alpha: quicksilver=v2`).

Long spoken prompts (30 to 120 seconds with natural thinking pauses) get cut
off mid-thought in Live Voice. The realtime server hears a pause, closes the
user turn early, replies with "Mm-hmm" or "Great. Go ahead.", and splits or
delegates an incomplete prompt. Hold-to-talk (ADR-0070) only stops audio from
leaving the microphone outside a hold; while the user holds `R`, server-side
turn detection stays active.

Before designing a fix, we probed the live `oai-events` data channel against
`omp 19.4.9` to test whether `gpt-live-1.1-codex` accepts standard OpenAI
Realtime turn-detection or audio-buffer controls, and to test the fallback
path through `session.context.append`.

## Findings

All probes ran against a real `omp 19.4.9 --mode=rpc-ui` process using
`live_connect` and a headless Chromium `RTCPeerConnection` with synthetic
speech clips (`espeak-ng`, decoded through `AudioContext`) and a 3.5-second
pause between clauses.

### Supported client events on `quicksilver=v2`

Sending an unsupported event type returns an `invalid_request_error` that
enumerates the exact client event allowlist on the `oai-events` channel:

`session.update`, `output_audio.playback.play`, `session.feedback`,
`input_audio.pause`, `input_audio.resume`, `session.context.append`,
`response.item.create`, `response.create`, `delegation.context.append`,
`delegation.function_call_output.create`, `transport.dtmf.send`,
`session.close`.

Any `error` frame from the server causes `omp`'s `live/controller.ts` to close
the call immediately (`live_phase: error`, `live_end`).

### Probe 1: manual turn commit (Branch A1)

| Payload sent after `session.started` | Server reply | Call state |
|---|---|---|
| `{ type: "session.update", session: { type: "realtime", audio: { input: { turn_detection: null } } } }` | `unknown_parameter`: `Unknown parameter: 'session.type'.` | Terminated by `omp` |
| `{ type: "session.update", session: { audio: { input: { turn_detection: null } } } }` | `unknown_parameter`: `Unknown parameter: 'session.audio.input'.` | Terminated by `omp` |
| `{ type: "session.update", session: { turn_detection: null } }` | `unknown_parameter`: `Unknown parameter: 'session.turn_detection'.` | Terminated by `omp` |
| `{ type: "input_audio_buffer.commit" }` | `invalid_value`: not in supported client event list | Terminated by `omp` |

Branch A1 is ruled out. `quicksilver=v2` is not the public OpenAI Realtime
WebRTC schema; it rejects `session.type`, `session.audio.input`,
`session.turn_detection`, and all `input_audio_buffer.*` events.

### Probe 2: relaxed server VAD and Quicksilver alternatives (Branch A2)

| Payload sent after `session.started` | Server reply | Call state |
|---|---|---|
| `{ type: "session.update", session: { turn_detection: { type: "server_vad", silence_duration_ms: 4000, create_response: true } } }` | `unknown_parameter`: `Unknown parameter: 'session.turn_detection'.` | Terminated by `omp` |
| `{ type: "session.update", session: { audio: { input: { turn_detection: { type: "semantic_vad", eagerness: "low" } } } } }` | `unknown_parameter`: `Unknown parameter: 'session.audio.input'.` | Terminated by `omp` |
| `{ type: "session.update", session: { vad / input_audio / turn_taking / barge_in / interruption } }` | `unknown_parameter` on every tested key | Terminated by `omp` |
| `{ type: "session.update", session: {} }` and `{ session: { audio: { output: { voice: "sol" } } } }` | `session.updated` (accepted) | Open |
| `{ type: "response.item.create", item: { type: "message", role: "user", content: [...] } }` | `invalid_request_error`: `response.item.create requires a session with Responses delegation.` | Terminated by `omp` |
| `{ type: "input_audio.pause" }` / `{ type: "input_audio.resume" }` | `input_audio.paused` / `input_audio.resumed` (accepted) | Open |

We tested `input_audio.pause` and `input_audio.resume` with live speech to see
whether pausing holds an open user turn across a thinking pause:

- **Baseline (no pause, 3.5 s silence between part 1 and part 2):** The server
  closed turn 1 ~1.6 s after part 1 ended and immediately replied `"Great. Go
  ahead."`, splitting part 2 into user turn 2.
- **Pause before speech:** Sending `input_audio.pause` before speaking dropped
  all incoming audio cleanly while paused (0 transcript or turn events).
- **Pause right after part 1, or mid-speech 2 s into part 1:** Both produced
  `input_audio.paused`, yet the server still closed turn 1 ~1.5 s later and
  replied `"Go ahead—I'm listening."` or `"Go on, I'm listening."`.

`input_audio.pause` behaves as server-side mic mute (gating incoming audio
frames so the server sees silence), not as a turn hold. Branch A2 is ruled
out: `quicksilver=v2` exposes no client-writable VAD, turn-taking, or
response-creation control.

### Probe 3: buffer clear

| Payload sent after `session.started` | Server reply | Call state |
|---|---|---|
| `{ type: "input_audio_buffer.clear" }` | `invalid_value`: not in supported client event list | Terminated by `omp` |

There is no server-side input buffer clear event. Guarding accidental short
holds must happen client-side before audio or text is committed.

### Probe 4: `session.context.append` behavior and delegation constraint (Branch B)

We probed `session.context.append` with the WebRTC microphone track kept
muted (`track.enabled = false`):

| Test | Observed behavior |
|---|---|
| Invalid channel (`channel: "user"`) | Rejected with enum: `Supported values are: 'speakable', 'commentary', and 'developer'.` |
| Size cap (`600` bytes vs `2500` bytes) | `600` ASCII bytes (`~150` tokens) accepted; `2500` bytes rejected with `Context append text must not exceed 500 tokens.` (omp's `chunkContextText` uses a conservative 500-byte cap). |
| Single speakable append (default channel or `channel: "speakable"`) | Accepted (`session.context.appended`), model answered aloud in ~1.0 s (`"Silver dolphin."`), `live_transcript` emitted for `assistant` only (no `user` turn emitted by server). |
| Multi-chunk `commentary` + final speakable append | Accepted and recalled all three parts, but the model prefaced its answer with `"Mm-hhmm."` (matches ADR-0073's observation that `commentary` can elicit unprompted backchannels). |
| 3x `channel: "developer"` chunks + 3 s wait + 1 `channel: "speakable"` chunk | Completely silent during the 3 s wait (no backchannel); after the speakable chunk, the model recalled every detail from all three `developer` chunks in one clean spoken turn. |
| **Delegation via `session.context.append`** (4 trials with default omp instructions and explicit file-listing/file-creation prompts, both before and after a real spoken turn) | **Zero `delegation.created` events.** In all 4 trials the voice model replied aloud (`"On it—I'll take a look."`, `"On it, I'll take care of that."`) without emitting `delegation.created`, so `omp` never started an agent turn. |
| **Control: identical prompt spoken as WebRTC audio** | Immediately emitted `delegation.created` (`user_bidi_turn_id: "turn_..."`), triggering `omp`'s `live-delegation` turn. |
| **Hybrid: `channel: "developer"` full prompt + short spoken audio (`"Please do that now."`)** | Emitted `delegation.created`, but its `content` contained **only** the spoken user turn (`"Please do that now"`), ignoring the developer context. |

That delegation finding is load-bearing for Branch B. On `quicksilver=v2`,
`delegation.created` binds to a real spoken `user_bidi_turn_id` and copies
that audio turn's transcript into `item.content`. A turn delivered purely via
`session.context.append` can talk to the voice model (discussion, plan
review, Q&A) and recall long multi-chunk text cleanly, but it **cannot**
trigger `delegation.created` on its own.

Additionally, inspecting `omp 19.4.9` `live/controller.ts` shows that `omp`
only appends an agent turn's final message back to the live call (`#X`) when
`#activeDelegationId` is set by `delegation.created`. If `omp-ui` sends an
ordinary RPC `prompt` while a live call is open, `omp` runs the coding turn
but does not automatically forward the final answer to the voice call; the
renderer must append the completed answer over `oai-events` (the same
`"Agent Final Message"` frame ADR-0071 already uses on visibility resume).

## Viability of branches

- **Branch A1 (Manual turn commit):** Not viable. Rejected by `quicksilver=v2`
  with fatal errors.
- **Branch A2 (Relaxed server VAD):** Not viable. No VAD or turn-taking
  parameters exist on `session.update`, and `input_audio.pause` only mutes
  input without holding the turn open.
- **Branch B (Client-side buffered turn via `PhraseSegmenter` + `backend.transcribeAudio`):**
  Viable, and the **only** path that eliminates mid-thought cutoffs on
  `omp 19.4.9`, with one architectural constraint uncovered by Probe 4.

## Recommended direction: Branch B with explicit delegation routing + Phase 2 controls

Because neither A1 nor A2 exists on `quicksilver=v2`, **Branch B** is the
recommended architecture, designed around the delegation constraint found in
Probe 4:

1. **Client-side buffered capture for long turns.** While the user is talking
   in buffered/hold mode (or talk-lock mode), keep the WebRTC microphone track
   disabled (`track.enabled = false`) so server VAD never hears pauses or
   interrupts. Capture audio locally with the existing `PhraseSegmenter`
   (`lib/stt-segmenter.ts`, chunking phrases at pauses up to `MAX_PHRASE_MS =
   25_000`) and transcribe each phrase in the background via
   `backend.transcribeAudio` while the user keeps speaking. Short accidental
   holds below `MIN_VOICED_MS` (250 ms) are dropped locally with zero wire
   traffic, replacing Probe 3's missing `input_audio_buffer.clear`.
2. **Delivery on release (resolving the Probe 4 delegation gap).** Sending
   the joined transcript only to `session.context.append` works for voice-only
   discussion (for example during an active plan review, where ADR-0073
   forbids delegation anyway), using `channel: "developer"` for prefix chunks
   (capped at 500 bytes, silent) and one trailing `channel: "speakable"`
   chunk. For ordinary coding turns where delegation must actually run,
   `session.context.append` alone will make the voice model say `"On it"`
   while starting no agent turn. Two concrete ways to close that gap in Phase
   1 design:
   - **Direct RPC prompt + renderer spoken readout (recommended for coding
     turns):** On release in normal (non-plan-review) mode, submit the
     complete transcribed prompt through `omp`'s ordinary RPC `prompt`
     command (preserving verbatim long text, full transcript history, and
     guaranteed execution) and record it in `liveRecap`. When that turn
     finishes (`agent_end`), if the call is still open and had no
     `delegation.created` for it, the renderer appends `"Agent Final
     Message":\n\n...` over `oai-events` (reusing ADR-0071's exact speakable
     frame) so the voice still speaks the result aloud. Optionally send a
     short `channel: "developer"` summary of the user prompt to the live call
     so voice follow-ups keep conversational context.
   - **Mode split (optional refinement):** Keep direct WebRTC audio available
     for quick conversational back-and-forth (or during plan review where
     `session.context.append` suffices with no delegation needed), and route
     buffered/locked turns through `PhraseSegmenter` + `transcribeAudio`.
   - Note that Branch B requires a callable STT dictation model
     (`readSttModels` / `transcribeAudio`); when none is configured, fall back
     gracefully to the existing live WebRTC mic track with Phase 2's
     premature-split indicator.
3. **Pairing with Phase 2 (talk-lock toggle + premature turn-split indicator).**
   - **Talk-lock toggle surviving window blur:** Currently
     `useLiveTalkHotkey` releases a held `R` key on `window` `blur` (and
     `LiveVoiceControl` releases on pointer up or blur) so a lost `keyup`
     after Alt-Tab cannot stick the mic open. For 30 to 120 second prompts,
     users often switch windows to read code, logs, or docs while speaking. A
     distinct **talk-lock** state (e.g. double-tap `R`, `Shift+R`, or a lock
     button on `LiveVoiceControl`) stays latched across `blur` and does not
     release until explicitly unlocked/submitted (or call stop / tab park),
     with a persistent visible "Recording / Locked" indicator in the capsule
     and header badge. Under Branch B, talk-lock pairs naturally with
     `PhraseSegmenter`: phrases transcribe incrementally in the background
     while the user alt-tabs across windows, and unlocking commits the single
     complete prompt with zero mid-pause cutoffs.
   - **Premature turn-split indicator:** Whenever the raw WebRTC mic path is
     active (fallback when no STT model is configured, or quick direct-audio
     mode), `LivePeer` already receives `turn.done` (`role: "user"`) and
     `turn.created` (`role: "assistant"`) on `oai-events`. If a `turn.done`
     for `role: "user"` arrives while `rt.liveTalking === true` (before key
     release), the server split the turn mid-hold. Surfacing a subtle inline
     indicator on the capsule (for example `"Split mid-hold"` / pause cue)
     makes the server cutoff immediately legible instead of silently dropping
     half a prompt, and nudges the user toward buffered/locked mode.

## Consequences

- `omp-ui` does not need an upstream `omp` or OpenAI server change to stop
  long-prompt cutoffs; all pieces (`PhraseSegmenter`, `transcribeAudio`,
  `oai-events` `session.context.append`, and RPC `prompt`) already exist.
- Because `session.context.append` never emits `delegation.created` on
  `quicksilver=v2`, Branch B must **not** naively send coding prompts only as
  `session.context.append` and expect the voice model to delegate. Doing so
  produces hallucinated `"On it"` acknowledgements with zero agent execution.
- Branch B adds a dependency on a configured STT model for buffered turns;
  users without STT configured stay on raw WebRTC audio and still benefit from
  talk-lock and the premature turn-split indicator.
- Latency at turn release under Branch B is bounded by the final phrase's
  `transcribeAudio` call (earlier phrases transcribe while the user is still
  speaking), rather than the full 30 to 120 second recording length.
- `channel: "developer"` is strictly quieter than `channel: "commentary"` on
  `quicksilver=v2` for silent multi-chunk context injection and should be
  preferred for buffered prompt chunks (and evaluated for ADR-0073's plan
  chunks in a separate change).
