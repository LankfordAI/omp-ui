import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SharedSketchLive } from "@omp-ui/core/native-share-sketches";
import type { SketchItem } from "@omp-ui/core/sketch";
import { createLiveSender } from "./sketch-live";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const pen = (points: number[]): SketchItem => ({ id: "m", z: 0, color: "red", width: "thin", kind: "pen", points });

it("sends each part of a stroke once and clears the pointer at the end", () => {
  const send = vi.fn<(live: SharedSketchLive | null) => void>();
  const live = createLiveSender(send);
  live.update({ x: 1, y: 1 }, pen([1, 1]));
  live.update({ x: 2, y: 2 }, pen([1, 1, 2, 2]));
  live.update({ x: 3, y: 3 }, pen([1, 1, 2, 2, 3, 3]));
  expect(send).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(66);
  expect(send.mock.calls.map(([update]) => update?.mark)).toMatchObject([
    { from: 0, points: [1, 1] },
    { from: 2, points: [2, 2, 3, 3] },
  ]);
  live.update(null, null);
  live.stop();
  expect(send).toHaveBeenCalledTimes(3);
  expect(send).toHaveBeenLastCalledWith(null);
});
