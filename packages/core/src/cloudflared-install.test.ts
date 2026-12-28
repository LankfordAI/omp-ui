import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as zlib from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  extractSingleCloudflaredFromTgz,
  installManagedCloudflared,
} from "./cloudflared-install";

function buildTarEntry(name: string, content: Buffer, typeFlag = "0"): Buffer {
  const header = Buffer.alloc(512, 0);
  header.write(name, 0, Math.min(100, name.length), "utf8");
  header.write("0000755\0", 100, 8, "utf8");
  header.write("0000000\0", 108, 8, "utf8");
  header.write("0000000\0", 116, 8, "utf8");
  header.write(`${content.length.toString(8).padStart(11, "0")}\0`, 124, 12, "utf8");
  header.write("00000000000\0", 136, 12, "utf8");
  header.write("        ", 148, 8, "utf8");
  header.write(typeFlag, 156, 1, "utf8");
  header.write("ustar\0", 257, 6, "utf8");
  header.write("00", 263, 2, "utf8");
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += header[i]!;
  header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8, "utf8");

  const padLen = (512 - (content.length % 512)) % 512;
  return Buffer.concat([header, content, Buffer.alloc(padLen, 0)]);
}

function makeTgz(entries: Array<{ name: string; content: Buffer; typeFlag?: string }>): Buffer {
  const tar = Buffer.concat([
    ...entries.map((e) => buildTarEntry(e.name, e.content, e.typeFlag ?? "0")),
    Buffer.alloc(1024, 0),
  ]);
  return zlib.gzipSync(tar);
}

describe("cloudflared-install", () => {
  it("extracts strictly the single cloudflared file from a tgz and rejects unsafe archives", () => {
    const payload = Buffer.from("#!/bin/sh\necho cloudflared\n", "utf8");
    const good = makeTgz([{ name: "./cloudflared", content: payload }]);
    expect(extractSingleCloudflaredFromTgz(good).toString("utf8")).toBe(payload.toString("utf8"));

    const traversal = makeTgz([{ name: "../cloudflared", content: payload }]);
    expect(() => extractSingleCloudflaredFromTgz(traversal)).toThrow(/unsafe path/i);

    const symlink = makeTgz([{ name: "cloudflared", content: Buffer.alloc(0), typeFlag: "2" }]);
    expect(() => extractSingleCloudflaredFromTgz(symlink)).toThrow(/non-regular/i);

    const extra = makeTgz([
      { name: "cloudflared", content: payload },
      { name: "extra.txt", content: Buffer.from("x") },
    ]);
    expect(() => extractSingleCloudflaredFromTgz(extra)).toThrow(/unexpected entry/i);
  });

  it("verifies SHA-256 and rejects digest mismatches without leaving temp files", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-cf-test-"));
    try {
      const dest = path.join(tmpDir, "cloudflared");
      const content = Buffer.from("fake-cloudflared-binary", "utf8");
      const sha = crypto.createHash("sha256").update(content).digest("hex");

      const mockFetch = async () =>
        ({
          ok: true,
          status: 200,
          headers: new Headers({ "content-length": String(content.length) }),
          arrayBuffer: async () => content.buffer.slice(content.byteOffset, content.byteOffset + content.byteLength),
        }) as unknown as Response;

      // Mismatch rejects and leaves no dest file
      await expect(
        installManagedCloudflared({
          destPath: dest,
          assetOverride: { asset: "cloudflared-test", sha256: "0".repeat(64), archive: "raw" },
          urlOverride: "https://example.invalid/cloudflared",
          fetchImpl: mockFetch,
        }),
      ).rejects.toThrow(/SHA-256 mismatch/i);
      expect(fs.existsSync(dest)).toBe(false);

      // Matching SHA-256 succeeds and runs --version
      const progressCalls: number[] = [];
      const installed = await installManagedCloudflared({
        destPath: dest,
        assetOverride: { asset: "cloudflared-test", sha256: sha, archive: "raw" },
        urlOverride: "https://example.invalid/cloudflared",
        fetchImpl: mockFetch,
        execImpl: ((_file: string, _args: string[], _opts: unknown, cb: (err: Error | null, stdout: string, stderr: string) => void) => {
          cb(null, "cloudflared version 2025.4.0 (built 2025-04-01)\n", "");
        }) as unknown as typeof import("node:child_process").execFile,
        onProgress: (p) => progressCalls.push(p.receivedBytes),
      });

      expect(installed).toEqual({ binaryPath: dest, version: "2025.4.0" });
      expect(fs.existsSync(dest)).toBe(true);
      expect(progressCalls.length).toBeGreaterThan(0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
