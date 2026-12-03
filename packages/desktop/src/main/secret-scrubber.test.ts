import { describe, expect, it } from "vitest";
import { SECRET_OUTPUT_MAX_BYTES } from "@omp-ui/core";
import { scrubSecretOutput, truncateUtf8Bytes } from "./secret-scrubber";

describe("scrubSecretOutput (ADR-0105)", () => {
  it("scrubs raw, base64, base64url, URI-encoded, and JSON-escaped forms", () => {
    const raw = 'my/secret+val"with\nline';
    const buf = Buffer.from(raw, "utf8");
    const b64 = buf.toString("base64");
    const b64url = buf.toString("base64url");
    const uri = encodeURIComponent(raw);
    const jsonEscaped = JSON.stringify(raw).slice(1, -1);

    const payload = [
      `raw=${raw}`,
      `b64=${b64}`,
      `b64url=${b64url}`,
      `uri=${uri}`,
      `json=${jsonEscaped}`,
    ].join(" | ");

    const scrubbed = scrubSecretOutput(payload, buf);
    expect(scrubbed).toBe("raw=[REDACTED] | b64=[REDACTED] | b64url=[REDACTED] | uri=[REDACTED] | json=[REDACTED]");
    for (const form of [raw, b64, b64url, uri, jsonEscaped]) {
      expect(scrubbed).not.toContain(form);
    }
  });

  it("scrubs a canary straddling the 64 KiB truncation boundary before truncating", () => {
    const canary = "CANARY_SECRET_STRADDLING_BOUNDARY_987654321";
    const buf = Buffer.from(canary, "utf8");
    // Place the canary so half sits before 64 KiB and half sits after.
    const prefixLen = SECRET_OUTPUT_MAX_BYTES - 15;
    const output = "x".repeat(prefixLen) + canary + "y".repeat(200);

    const scrubbed = scrubSecretOutput(output, buf);
    const truncated = truncateUtf8Bytes(scrubbed, SECRET_OUTPUT_MAX_BYTES);

    expect(truncated.truncated).toBe(true);
    expect(truncated.text).not.toContain("CANARY_SECRET");
    expect(truncated.text).not.toContain("987654321");
    expect(truncated.text).toContain("[REDACTED]");
  });

  it("leaves output unchanged for secrets shorter than 6 bytes", () => {
    const shortBuf = Buffer.from("12345", "utf8");
    expect(scrubSecretOutput("count=12345 ok", shortBuf)).toBe("count=12345 ok");
  });
});
