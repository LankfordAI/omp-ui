import { createContext, useContext, useEffect, useState, type MutableRefObject } from "react";

/** CSS fade duration (ms) for one `.animate-stream-chunk` span plus small safety margin. */
export const STREAM_FADE_MS = 450;
/**
 * Duration after which a faded-in streaming segment (420ms fade + up to 180ms
 * wave delay) is guaranteed opaque and can fold back into the plain settled
 * prefix string (#1426).
 */
export const STREAM_CHUNK_TTL_MS = 640;
/** Hard ceiling on concurrent animated tail spans so DOM node count stays bounded. */
export const STREAM_MAX_CHUNKS = 56;
/** Cap segments created per flushed delta so a large dump never spawns excess spans. */
export const STREAM_MAX_SEGMENTS_PER_DELTA = 18;
/** Nominal spacing (ms) between consecutive word segments in the streaming wave. */
const SEGMENT_STEP_MS = 16;
/** Max intra-batch stagger span (ms), bridging the 100ms flush window seamlessly. */
const MAX_DELTA_STAGGER_MS = 110;
/** Max head-start (ms) carried across adjacent flushes or blocks in the same flush. */
const MAX_CARRY_OFFSET_MS = 110;
/** Hard cap on any single chunk's animation-delay (ms) so text never trails far behind live output. */
const MAX_CHUNK_DELAY_MS = 180;
/** Long unbroken tokens (paths, identifiers) split near punctuation past this length. */
const LONG_TOKEN_LEN = 20;

/**
 * Shared wave-cursor ref scoped to one streaming `Markdown` tree so adjacent
 * paragraphs, list items, headings, and inline spans continue a single
 * monotonic left-to-right / top-to-bottom fade wave instead of restarting at
 * `0ms` out of order (#1426).
 */
export const StreamWaveContext = createContext<MutableRefObject<number> | null>(null);

export interface StreamChunk {
  id: number;
  text: string;
  at: number;
  /** CSS animation-delay (ms) creating a continuous left-to-right fade wave. */
  delayMs: number;
}

export interface StreamTextState {
  settled: string;
  chunks: StreamChunk[];
  fullText: string;
  nextId: number;
  /** Wall-clock timestamp (ms) when the last emitted chunk's fade begins. */
  lastStartAt: number;
  /** True once this span has participated in an active stream. */
  everActive: boolean;
}

/**
 * Splits a freshly arrived text delta into smooth word-level segments
 * (preserving every whitespace byte verbatim). Long unbroken tokens (paths,
 * URLs, code identifiers) break on punctuation so code and paths glide too,
 * and oversized dumps group evenly to stay within `STREAM_MAX_SEGMENTS_PER_DELTA`.
 */
export function splitStreamDelta(delta: string): string[] {
  if (delta === "") return [];
  // Keep leading whitespace attached to the first word so an invisible space
  // never eats the 0ms slot while concatenation still reproduces `delta` verbatim.
  const raw = delta.match(/\s*\S+\s*/g);
  if (raw === null) return [delta];

  const tokens: string[] = [];
  for (const piece of raw) {
    if (piece.length <= LONG_TOKEN_LEN) {
      tokens.push(piece);
      continue;
    }
    const sub = piece.match(/[^/._\-()[\]{}]+[/._\-()[\]{}]*|[/._\-()[\]{}]+/g);
    if (sub === null || sub.length <= 1) {
      tokens.push(piece);
    } else {
      tokens.push(...sub);
    }
  }

  if (tokens.length <= 1) return [delta];
  if (tokens.length <= STREAM_MAX_SEGMENTS_PER_DELTA) return tokens;

  const grouped: string[] = [];
  const perGroup = Math.ceil(tokens.length / STREAM_MAX_SEGMENTS_PER_DELTA);
  for (let i = 0; i < tokens.length; i += perGroup) {
    grouped.push(tokens.slice(i, i + perGroup).join(""));
  }
  return grouped;
}

function buildDeltaChunks(
  delta: string,
  startId: number,
  now: number,
  prevLastStartAt: number,
): { chunks: StreamChunk[]; nextId: number; lastStartAt: number } {
  const segments = splitStreamDelta(delta);
  if (segments.length === 0) {
    return { chunks: [], nextId: startId, lastStartAt: prevLastStartAt };
  }
  // Carry the wave cursor monotonically across adjacent flushes and sibling
  // blocks so batch 2 (or paragraph 2) picks up right behind the previous tail
  // without colliding or falling behind.
  const baseStart =
    prevLastStartAt > 0
      ? Math.min(now + MAX_CARRY_OFFSET_MS, Math.max(now, prevLastStartAt + SEGMENT_STEP_MS))
      : now;
  const maxSpan = Math.max(0, Math.min(MAX_DELTA_STAGGER_MS, now + MAX_CHUNK_DELAY_MS - baseStart));
  const span =
    segments.length <= 1
      ? 0
      : Math.min(maxSpan, (segments.length - 1) * SEGMENT_STEP_MS);
  const step = segments.length <= 1 ? 0 : span / (segments.length - 1);
  let nextId = startId;
  let lastStartAt = baseStart;
  const chunks = segments.map((segment, index) => {
    const startAt = baseStart + index * step;
    lastStartAt = startAt;
    return {
      id: nextId++,
      text: segment,
      at: now,
      delayMs: Math.min(MAX_CHUNK_DELAY_MS, Math.max(0, Math.round(startAt - now))),
    };
  });
  return { chunks, nextId, lastStartAt };
}

export function initStreamTextState(
  text: string,
  animateInitial: boolean,
  now: number,
  cursor = 0,
  everActive = animateInitial,
): StreamTextState {
  if (animateInitial && text !== "") {
    const { chunks, nextId, lastStartAt } = buildDeltaChunks(text, 1, now, cursor);
    return {
      settled: "",
      chunks,
      fullText: text,
      nextId,
      lastStartAt,
      everActive: true,
    };
  }
  return {
    settled: text,
    chunks: [],
    fullText: text,
    nextId: 1,
    lastStartAt: cursor,
    everActive,
  };
}

/**
 * Advances the streaming tail chunks from `prev` to `nextText` without
 * restarting still-fading chunk keys or letting the chunk list grow unbounded.
 */
export function advanceStreamTextState(
  prev: StreamTextState,
  nextText: string,
  now: number,
  cursor = prev.lastStartAt,
  everActive = prev.everActive,
): StreamTextState {
  if (nextText === prev.fullText) {
    return prev.everActive === everActive ? prev : { ...prev, everActive };
  }

  // Longest common prefix between the previous committed text and nextText.
  const limit = Math.min(prev.fullText.length, nextText.length);
  let prefix = 0;
  while (prefix < limit && prev.fullText.charCodeAt(prefix) === nextText.charCodeAt(prefix)) {
    prefix += 1;
  }

  let settled = prev.settled.slice(0, Math.min(prev.settled.length, prefix));
  let offset = settled.length;
  const kept: StreamChunk[] = [];

  for (const chunk of prev.chunks) {
    if (offset >= prefix) break;
    const end = offset + chunk.text.length;
    if (end <= prefix) {
      kept.push(chunk);
      offset = end;
    } else {
      const slice = chunk.text.slice(0, prefix - offset);
      if (slice !== "") kept.push({ ...chunk, text: slice });
      break;
    }
  }

  const fresh = nextText.slice(prefix);
  const effectiveCursor = Math.max(prev.lastStartAt, cursor);
  const built = buildDeltaChunks(fresh, prev.nextId, now, effectiveCursor);

  // Fold expired or excess leading chunks into the plain settled prefix.
  while (
    kept.length > 0 &&
    (now - kept[0]!.at >= STREAM_CHUNK_TTL_MS ||
      kept.length + built.chunks.length > STREAM_MAX_CHUNKS)
  ) {
    settled += kept.shift()!.text;
  }

  return {
    settled,
    chunks: [...kept, ...built.chunks],
    fullText: nextText,
    nextId: built.nextId,
    lastStartAt: built.lastStartAt,
    everActive,
  };
}

/**
 * Renders live-streamed text with a smooth, monotonic left-to-right opacity
 * wave across arriving words and code tokens (#1426). In-flight chunks always
 * finish fading to full opacity after a block or turn settles instead of
 * snapping, then fold back to plain text with zero extra wrapper spans.
 */
export function StreamText({
  text,
  active,
  animateInitial = false,
}: {
  text: string;
  active: boolean;
  /** Fade in the initial text when this span itself appeared mid-stream. */
  animateInitial?: boolean;
}) {
  const waveRef = useContext(StreamWaveContext);
  const [state, setState] = useState<StreamTextState>(() => {
    const now = Date.now();
    const initial = initStreamTextState(
      text,
      animateInitial,
      now,
      waveRef?.current ?? 0,
      active || animateInitial,
    );
    if (waveRef && initial.chunks.length > 0) {
      waveRef.current = Math.min(
        now + MAX_CHUNK_DELAY_MS,
        Math.max(waveRef.current, initial.lastStartAt),
      );
    }
    return initial;
  });

  if (active && (text !== state.fullText || !state.everActive)) {
    const now = Date.now();
    const next = advanceStreamTextState(state, text, now, waveRef?.current ?? 0, true);
    if (waveRef && next.lastStartAt > waveRef.current) {
      waveRef.current = Math.min(now + MAX_CHUNK_DELAY_MS, next.lastStartAt);
    }
    setState(next);
  } else if (!active && text !== state.fullText) {
    if (state.everActive) {
      // Final words delivered on the same frame the block/turn settled still
      // fade in smoothly instead of popping (#1426).
      const now = Date.now();
      const next = advanceStreamTextState(state, text, now, waveRef?.current ?? 0, false);
      if (waveRef && next.lastStartAt > waveRef.current) {
        waveRef.current = Math.min(now + MAX_CHUNK_DELAY_MS, next.lastStartAt);
      }
      setState(next);
    } else {
      setState(initStreamTextState(text, false, 0, 0, false));
    }
  }

  // Fold finished chunks back into the plain settled string once their fade
  // completes so settled prose carries zero extra DOM spans without ever
  // snapping mid-fade.
  const lastChunk = state.chunks.at(-1);
  const lastChunkId = lastChunk?.id ?? 0;
  const lastChunkDoneAt = lastChunk ? lastChunk.at + lastChunk.delayMs + STREAM_FADE_MS : 0;
  useEffect(() => {
    if (lastChunkId === 0) return;
    const remaining = Math.max(0, lastChunkDoneAt - Date.now());
    const timer = window.setTimeout(() => {
      setState((prev) =>
        prev.chunks.length === 0
          ? prev
          : {
              ...prev,
              settled: prev.fullText,
              chunks: [],
              everActive: active,
            },
      );
    }, remaining);
    return () => window.clearTimeout(timer);
  }, [active, lastChunkDoneAt, lastChunkId]);

  if (state.chunks.length === 0) {
    return <>{text}</>;
  }

  return (
    <>
      {state.settled}
      {state.chunks.map((chunk) => (
        <span
          key={chunk.id}
          data-stream-chunk
          className="animate-stream-chunk"
          style={chunk.delayMs > 0 ? { animationDelay: `${chunk.delayMs}ms` } : undefined}
        >
          {chunk.text}
        </span>
      ))}
    </>
  );
}
