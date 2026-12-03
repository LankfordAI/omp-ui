// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_TRANSCRIPT_STYLE_ID,
  TRANSCRIPT_STYLES,
  applyTranscriptStyle,
  currentTranscriptStyleId,
  resolveTranscriptStyle,
} from "./transcript-style";

describe("transcript-style (issue #1487)", () => {
  afterEach(() => {
    applyTranscriptStyle("clean");
    window.localStorage.removeItem("omp-ui.transcriptStyle");
  });

  it("exposes clean and detailed with clean as default", () => {
    expect(TRANSCRIPT_STYLES).toEqual(["clean", "detailed"]);
    expect(DEFAULT_TRANSCRIPT_STYLE_ID).toBe("clean");
    expect(resolveTranscriptStyle(undefined)).toBe("clean");
    expect(resolveTranscriptStyle("clean")).toBe("clean");
    expect(resolveTranscriptStyle("detailed")).toBe("detailed");
  });

  it("degrades unknown values to clean without throwing", () => {
    expect(resolveTranscriptStyle("compact")).toBe("clean");
    expect(resolveTranscriptStyle("")).toBe("clean");
  });

  it("writes dataset.transcriptStyle and localStorage mirror on apply", () => {
    applyTranscriptStyle("detailed");
    expect(currentTranscriptStyleId()).toBe("detailed");
    expect(document.documentElement.dataset.transcriptStyle).toBe("detailed");
    expect(window.localStorage.getItem("omp-ui.transcriptStyle")).toBe("detailed");

    applyTranscriptStyle("clean");
    expect(currentTranscriptStyleId()).toBe("clean");
    expect(document.documentElement.dataset.transcriptStyle).toBe("clean");
    expect(window.localStorage.getItem("omp-ui.transcriptStyle")).toBe("clean");
  });
});
