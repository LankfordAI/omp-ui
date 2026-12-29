import type { ModelInfo } from "./rpc-types";

const VIDEO_APIS: Record<string, true> = {
  "google-generative-ai": true,
  "google-vertex": true,
  "google-interactions": true,
  "openai-completions": true,
};

/** Whether omp sends this model the video itself rather than a preview. */
export function modelTakesVideo(model: ModelInfo): boolean {
  if (model.supportsVideoRead === true) return true;
  if (model.input?.includes("video") !== true) return false;
  return model.api === undefined || VIDEO_APIS[model.api] === true;
}
