import type { SharedSketchLive } from "@omp-ui/core/native-share-sketches";
import type { SketchItem } from "@omp-ui/core/sketch";
import type { SketchPoint } from "./sketch-pointer";

/** About 15 updates a second. */
const INTERVAL_MS = 66;

/** Sends one person's pointer and unfinished mark. A pen stroke goes out in parts, each with only its new points. */
export function createLiveSender(send: (live: SharedSketchLive | null) => void): {
  update(at: SketchPoint | null, mark: SketchItem | null): void;
  stop(): void;
} {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let waiting: { at: SketchPoint; mark: SketchItem | null } | null = null;
  let shown = false;
  let pen = { id: "", sent: 0 };

  const flush = (): void => {
    timer = undefined;
    if (waiting === null) return;
    const { at, mark } = waiting;
    waiting = null;
    shown = true;
    timer = setTimeout(flush, INTERVAL_MS);
    if (mark === null || mark.kind === "text") {
      send({ ...at, mark: null });
      return;
    }
    const { z: _z, ...live } = mark;
    if (live.kind !== "pen") {
      send({ ...at, mark: live });
      return;
    }
    if (pen.id !== live.id) pen = { id: live.id, sent: 0 };
    send({ ...at, mark: { ...live, from: pen.sent, points: live.points.slice(pen.sent) } });
    pen.sent = live.points.length;
  };

  const stop = (): void => {
    clearTimeout(timer);
    timer = undefined;
    waiting = null;
    if (shown) send(null);
    shown = false;
  };

  return {
    update(at, mark) {
      if (at === null) {
        stop();
        return;
      }
      waiting = { at, mark };
      if (timer === undefined) flush();
    },
    stop,
  };
}
