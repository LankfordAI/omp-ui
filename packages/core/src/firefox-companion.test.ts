import { describe, expect, it } from "vitest";
import {
  decodeFirefoxFrame,
  encodeFirefoxFrameHeader,
  FIREFOX_EXTENSION_ID,
  FIREFOX_FRAME_HEADER_BYTES,
  FIREFOX_LIMITS,
  firefoxViewIdsEqual,
  isValidFirefoxExtensionOrigin,
  parseFirefoxAction,
  parseFirefoxEnvelope,
  validateAmoListingResponse,
  validateFirefoxWebUrl,
} from "./firefox-companion";

describe("firefox-companion contract", () => {
  describe("parseFirefoxAction", () => {
    it("accepts valid actions across the discriminated union", () => {
      expect(parseFirefoxAction({ op: "state" })).toEqual({ ok: true, action: { op: "state" } });
      expect(parseFirefoxAction({ op: "tabs" })).toEqual({ ok: true, action: { op: "tabs" } });
      expect(parseFirefoxAction({ op: "pause" })).toEqual({ ok: true, action: { op: "pause" } });
      expect(
        parseFirefoxAction({ op: "open", url: "https://example.com", context: "ctx_1" }),
      ).toEqual({
        ok: true,
        action: { op: "open", url: "https://example.com", context: "ctx_1" },
      });
      expect(
        parseFirefoxAction({ op: "scroll", tab: "tab_1", dy: -400, ref: "r1" }),
      ).toEqual({
        ok: true,
        action: { op: "scroll", tab: "tab_1", dy: -400, ref: "r1" },
      });
      expect(parseFirefoxAction({ op: "key", ref: "r2", key: "Enter" })).toEqual({
        ok: true,
        action: { op: "key", ref: "r2", key: "Enter" },
      });
      expect(
        parseFirefoxAction({ op: "handoff", tab: "tab_1", reason: "JumpCloud MFA required" }),
      ).toEqual({
        ok: true,
        action: { op: "handoff", tab: "tab_1", reason: "JumpCloud MFA required" },
      });
      expect(parseFirefoxAction({ op: "extension_open", extension: "ext_1" })).toEqual({
        ok: true,
        action: { op: "extension_open", extension: "ext_1" },
      });
      expect(parseFirefoxAction({ op: "extension_snapshot" })).toEqual({
        ok: true,
        action: { op: "extension_snapshot" },
      });
      expect(parseFirefoxAction({ op: "extension_press", ref: "n1" })).toEqual({
        ok: true,
        action: { op: "extension_press", ref: "n1" },
      });
      expect(
        parseFirefoxAction({ op: "extension_fill", ref: "n2", value: "hello" }),
      ).toEqual({
        ok: true,
        action: { op: "extension_fill", ref: "n2", value: "hello" },
      });
    });

    it("rejects unknown keys, empty handles, invalid enums, and out-of-bounds values", () => {
      expect(parseFirefoxAction({ op: "state", extra: 1 }).ok).toBe(false);
      expect(parseFirefoxAction({ op: "snapshot", tab: "" }).ok).toBe(false);
      expect(
        parseFirefoxAction({ op: "snapshot", tab: "a".repeat(FIREFOX_LIMITS.maxHandleChars + 1) })
          .ok,
      ).toBe(false);
      expect(
        parseFirefoxAction({
          op: "navigate",
          tab: "t1",
          url: "https://example.com/" + "a".repeat(FIREFOX_LIMITS.maxUrlChars),
        }).ok,
      ).toBe(false);
      expect(
        parseFirefoxAction({
          op: "fill",
          ref: "r1",
          value: "x".repeat(FIREFOX_LIMITS.maxValueChars + 1),
        }).ok,
      ).toBe(false);
      expect(
        parseFirefoxAction({
          op: "handoff",
          tab: "t1",
          reason: "r".repeat(FIREFOX_LIMITS.maxReasonChars + 1),
        }).ok,
      ).toBe(false);
      expect(parseFirefoxAction({ op: "scroll", tab: "t1", dy: 2001 }).ok).toBe(false);
      expect(parseFirefoxAction({ op: "scroll", tab: "t1", dy: -2001 }).ok).toBe(false);
      expect(parseFirefoxAction({ op: "scroll", tab: "t1", dy: 12.5 }).ok).toBe(false);
      expect(parseFirefoxAction({ op: "key", ref: "r1", key: "Tab" }).ok).toBe(false);
      expect(parseFirefoxAction({ op: "eval", code: "1+1" }).ok).toBe(false);
    });
  });

  describe("parseFirefoxEnvelope", () => {
    it("accepts a valid v1 envelope and rejects unknown keys or bad versions", () => {
      const env = {
        v: 1,
        kind: "command",
        id: "msg-1",
        connection: "conn-1",
        grant: "grant-1",
        body: { op: "tabs" },
      };
      expect(parseFirefoxEnvelope(env)).toEqual(env);
      expect(parseFirefoxEnvelope({ ...env, v: 2 })).toBeNull();
      expect(parseFirefoxEnvelope({ ...env, extra: true })).toBeNull();
      expect(parseFirefoxEnvelope({ ...env, kind: "bogus" })).toBeNull();
    });
  });

  describe("frame header codec", () => {
    it("round-trips 32-byte header and rejects corrupt dimensions or magic", () => {
      const viewId = new Uint8Array(16);
      for (let i = 0; i < 16; i += 1) viewId[i] = i + 1;
      const headerBytes = encodeFirefoxFrameHeader({
        width: 1280,
        height: 720,
        viewId,
        revision: 42,
        sequence: 7,
      });
      expect(headerBytes.length).toBe(FIREFOX_FRAME_HEADER_BYTES);
      const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
      const packet = new Uint8Array(headerBytes.length + jpeg.length);
      packet.set(headerBytes, 0);
      packet.set(jpeg, headerBytes.length);

      const decoded = decodeFirefoxFrame(packet);
      expect(decoded).not.toBeNull();
      expect(decoded!.header.width).toBe(1280);
      expect(decoded!.header.height).toBe(720);
      expect(decoded!.header.revision).toBe(42);
      expect(decoded!.header.sequence).toBe(7);
      expect(decoded!.header.dsf).toBe(1);
      expect(firefoxViewIdsEqual(decoded!.header.viewId, viewId)).toBe(true);
      expect(Array.from(decoded!.jpeg)).toEqual([0xff, 0xd8, 0xff, 0xd9]);

      // Corrupt magic
      const badMagic = packet.slice();
      badMagic[0] = 0x00;
      expect(decodeFirefoxFrame(badMagic)).toBeNull();

      // Zero width
      const zeroWidth = packet.slice();
      zeroWidth[4] = 0;
      zeroWidth[5] = 0;
      expect(decodeFirefoxFrame(zeroWidth)).toBeNull();

      // Empty JPEG payload
      expect(decodeFirefoxFrame(headerBytes)).toBeNull();
    });
  });

  describe("validateFirefoxWebUrl", () => {
    it("allows ordinary http/https and rejects credentials, non-http schemes, and unapproved loopback", () => {
      expect(validateFirefoxWebUrl("https://example.com/path")).toEqual({
        ok: true,
        url: "https://example.com/path",
        origin: "https://example.com",
      });
      expect(validateFirefoxWebUrl("https://user:pass@example.com/").ok).toBe(false);
      expect(validateFirefoxWebUrl("about:config").ok).toBe(false);
      expect(validateFirefoxWebUrl("moz-extension://1234/popup.html").ok).toBe(false);
      expect(validateFirefoxWebUrl("file:///etc/passwd").ok).toBe(false);
      expect(validateFirefoxWebUrl("http://127.0.0.1:3000/").ok).toBe(false);
      expect(validateFirefoxWebUrl("http://0.0.0.0:9222/").ok).toBe(false);
      expect(validateFirefoxWebUrl("http://[::]:9222/").ok).toBe(false);
      expect(validateFirefoxWebUrl("http://[::ffff:127.0.0.1]:9222/").ok).toBe(false);
      expect(validateFirefoxWebUrl("http://localhost.:9222/").ok).toBe(false);
      expect(validateFirefoxWebUrl("http://sub.localhost.:3000/").ok).toBe(false);

      const allowed = new Set(["http://127.0.0.1:3000"]);
      const blocked = new Set([9222]);
      expect(
        validateFirefoxWebUrl("http://127.0.0.1:3000/app", {
          allowedLoopbackOrigins: allowed,
          blockedPorts: blocked,
        }).ok,
      ).toBe(true);
      expect(
        validateFirefoxWebUrl("http://127.0.0.1:9222/json", {
          allowedLoopbackOrigins: new Set(["http://127.0.0.1:9222"]),
          blockedPorts: blocked,
        }).ok,
      ).toBe(false);
      expect(
        validateFirefoxWebUrl("http://127.0.0.1.nip.io:9222/json", {
          blockedPorts: blocked,
        }).ok,
      ).toBe(false);
    });
  });

  describe("origin and AMO validation", () => {
    it("validates Firefox extension UUID origins strictly", () => {
      expect(
        isValidFirefoxExtensionOrigin("moz-extension://123e4567-e89b-12d3-a456-426614174000"),
      ).toBe(true);
      expect(isValidFirefoxExtensionOrigin("moz-extension://not-a-uuid")).toBe(false);
      expect(isValidFirefoxExtensionOrigin("https://example.com")).toBe(false);
      expect(isValidFirefoxExtensionOrigin("null")).toBe(false);
      expect(isValidFirefoxExtensionOrigin(undefined)).toBe(false);
    });

    it("validates AMO v5 listing response GUID and HTTPS addons.mozilla.org URL", () => {
      expect(
        validateAmoListingResponse({
          guid: FIREFOX_EXTENSION_ID,
          url: "https://addons.mozilla.org/en-US/firefox/addon/omp-ui-firefox-companion/",
        }),
      ).toEqual({
        ok: true,
        guid: FIREFOX_EXTENSION_ID,
        listingUrl: "https://addons.mozilla.org/en-US/firefox/addon/omp-ui-firefox-companion/",
      });
      expect(
        validateAmoListingResponse({
          guid: "other@example.com",
          url: "https://addons.mozilla.org/en-US/firefox/addon/other/",
        }).ok,
      ).toBe(false);
      expect(
        validateAmoListingResponse({
          guid: FIREFOX_EXTENSION_ID,
          url: "https://evil.example.com/addon",
        }).ok,
      ).toBe(false);
    });
  });
});
