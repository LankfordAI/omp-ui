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
    applyTranscriptStyle("detailed");
    window.localStorage.removeItem("omp-ui.transcriptStyle");
  });

  it("exposes detailed and clean with detailed as default", () => {
    expect(TRANSCRIPT_STYLES).toEqual(["detailed", "clean"]);
    expect(DEFAULT_TRANSCRIPT_STYLE_ID).toBe("detailed");
    expect(resolveTranscriptStyle(undefined)).toBe("detailed");
    expect(resolveTranscriptStyle("detailed")).toBe("detailed");
    expect(resolveTranscriptStyle("clean")).toBe("clean");
  });

  it("degrades unknown values to detailed without throwing", () => {
    expect(resolveTranscriptStyle("compact")).toBe("detailed");
    expect(resolveTranscriptStyle("")).toBe("detailed");
  });

  it("writes dataset.transcriptStyle and localStorage mirror on apply", () => {
    applyTranscriptStyle("clean");
    expect(currentTranscriptStyleId()).toBe("clean");
    expect(document.documentElement.dataset.transcriptStyle).toBe("clean");
    expect(window.localStorage.getItem("omp-ui.transcriptStyle")).toBe("clean");

    applyTranscriptStyle("detailed");
    expect(currentTranscriptStyleId()).toBe("detailed");
    expect(document.documentElement.dataset.transcriptStyle).toBe("detailed");
    expect(window.localStorage.getItem("omp-ui.transcriptStyle")).toBe("detailed");
  });
});
