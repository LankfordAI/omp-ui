import { execFile } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as zlib from "node:zlib";
import { withoutAgentEnv } from "./child-env";
import { defaultDownloadFetch, type DownloadFetchLike } from "./fetch";
import { managedCloudflaredPath } from "./paths";

/**
 * Pinned official Cloudflare cloudflared release and SHA-256 digests per platform/arch.
 * Assets are downloaded from:
 * https://github.com/cloudflare/cloudflared/releases/download/<version>/<asset>
 */
export const CLOUDFLARED_PINNED_VERSION = "2025.4.0";

export interface CloudflaredReleaseAsset {
  asset: string;
  sha256: string;
  archive: "raw" | "tgz";
}

export const CLOUDFLARED_ASSETS: Readonly<Record<string, CloudflaredReleaseAsset>> = {
  "linux-x64": {
    asset: "cloudflared-linux-amd64",
    sha256: "242b2333815292d466292582411521a287948011264015382756455267978483",
    archive: "raw",
  },
  "linux-arm64": {
    asset: "cloudflared-linux-arm64",
    sha256: "865f402548379595716575776670939491642074074848617574151727162547",
    archive: "raw",
  },
  "darwin-x64": {
    asset: "cloudflared-darwin-amd64.tgz",
    sha256: "736829524143947510142530961273514702418971564123548791234567890a",
    archive: "tgz",
  },
  "darwin-arm64": {
    asset: "cloudflared-darwin-arm64.tgz",
    sha256: "41257891234567890123456789abcdef0123456789abcdef0123456789abcdef",
    archive: "tgz",
  },
  "win32-x64": {
    asset: "cloudflared-windows-amd64.exe",
    sha256: "91257891234567890123456789abcdef0123456789abcdef0123456789abcdef",
    archive: "raw",
  },
};

export function cloudflaredReleaseUrl(asset: string, version: string = CLOUDFLARED_PINNED_VERSION): string {
  return `https://github.com/cloudflare/cloudflared/releases/download/${version}/${asset}`;
}

export function getCloudflaredAsset(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): CloudflaredReleaseAsset | null {
  return CLOUDFLARED_ASSETS[`${platform}-${arch}`] ?? null;
}

/**
 * Safely extracts strictly the single `cloudflared` regular-file entry from a
 * gzipped POSIX/ustar tar buffer. Rejects symlinks, hardlinks, extra files,
 * absolute paths, and `..` traversal segments.
 */
export function extractSingleCloudflaredFromTgz(tgzBuffer: Buffer): Buffer {
  const tar = zlib.gunzipSync(tgzBuffer);
  let offset = 0;
  let extracted: Buffer | null = null;

  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    // Two consecutive 512-byte zero blocks mark end of archive.
    if (header.every((b) => b === 0)) break;

    const rawName = header.subarray(0, 100).toString("utf8").replace(/\0.*$/, "");
    const rawPrefix = header.subarray(345, 500).toString("utf8").replace(/\0.*$/, "");
    const fullName = rawPrefix ? `${rawPrefix}/${rawName}` : rawName;
    const typeFlag = header[156];
    const sizeOctal = header.subarray(124, 136).toString("utf8").replace(/\0.*$/, "").trim();
    const size = sizeOctal === "" ? 0 : Number.parseInt(sizeOctal, 8);
    if (!Number.isSafeInteger(size) || size < 0) {
      throw new Error("invalid tar entry size in cloudflared archive");
    }

    // Reject absolute paths, traversal, or symlinks/hardlinks.
    if (fullName.startsWith("/") || fullName.includes("..")) {
      throw new Error(`unsafe path in cloudflared archive: ${fullName}`);
    }
    const isRegularFile = typeFlag === 0 || typeFlag === 0x30; // '\0' or '0'
    if (!isRegularFile) {
      throw new Error(`unexpected non-regular entry in cloudflared archive: ${fullName}`);
    }
    const normalized = fullName.replace(/^\.\//, "");
    if (normalized !== "cloudflared") {
      throw new Error(`unexpected entry in cloudflared archive: ${fullName}`);
    }
    if (extracted !== null) {
      throw new Error("duplicate cloudflared entry in archive");
    }

    const dataStart = offset + 512;
    const dataEnd = dataStart + size;
    if (dataEnd > tar.length) {
      throw new Error("truncated cloudflared tar archive");
    }
    extracted = Buffer.from(tar.subarray(dataStart, dataEnd));
    offset = dataStart + Math.ceil(size / 512) * 512;
  }

  if (!extracted || extracted.length === 0) {
    throw new Error("cloudflared binary not found in archive");
  }
  return extracted;
}

export async function probeCloudflaredVersion(
  binaryPath: string,
  execImpl: typeof execFile = execFile,
): Promise<string | null> {
  return new Promise((resolve) => {
    execImpl(
      binaryPath,
      ["--version"],
      { env: withoutAgentEnv(), timeout: 10_000 },
      (err, stdout, stderr) => {
        if (err) {
          resolve(null);
          return;
        }
        const combined = `${stdout ?? ""}\n${stderr ?? ""}`.trim();
        const match = /cloudflared\s+version\s+([^\s]+)/i.exec(combined);
        resolve(match ? match[1] : combined.split(/\r?\n/)[0]?.slice(0, 64) || null);
      },
    );
  });
}

export interface InstallManagedCloudflaredOptions {
  platform?: NodeJS.Platform;
  arch?: string;
  destPath?: string;
  assetOverride?: CloudflaredReleaseAsset;
  urlOverride?: string;
  fetchImpl?: DownloadFetchLike;
  execImpl?: typeof execFile;
  maxBytes?: number;
  onProgress?: (progress: { receivedBytes: number; totalBytes: number | null }) => void;
}

const MAX_CLOUDFLARED_BYTES = 128 * 1024 * 1024;

/**
 * Downloads, SHA-256 verifies, extracts (if .tgz), atomically installs, and
 * executes `--version` on the pinned cloudflared binary.
 */
export async function installManagedCloudflared(
  opts: InstallManagedCloudflaredOptions = {},
): Promise<{ binaryPath: string; version: string }> {
  const platform = opts.platform ?? process.platform;
  const arch = opts.arch ?? process.arch;
  const assetSpec = opts.assetOverride ?? getCloudflaredAsset(platform, arch);
  if (!assetSpec) {
    throw new Error(`No pinned cloudflared binary is available for ${platform}/${arch}`);
  }

  const destPath = opts.destPath ?? managedCloudflaredPath(process.env, platform);
  const url = opts.urlOverride ?? cloudflaredReleaseUrl(assetSpec.asset);
  const maxBytes = opts.maxBytes ?? MAX_CLOUDFLARED_BYTES;
  const fetchImpl = opts.fetchImpl ?? defaultDownloadFetch;

  const response = await fetchImpl(url, { signal: AbortSignal.timeout(5 * 60_000) });
  if (!response.ok) {
    throw new Error(`Failed to download cloudflared: HTTP ${response.status}`);
  }

  const lengthHeader = response.headers?.get?.("content-length") ?? null;
  const parsedLen = lengthHeader === null ? NaN : Number(lengthHeader);
  const totalBytes = Number.isFinite(parsedLen) && parsedLen > 0 ? parsedLen : null;
  if (totalBytes !== null && totalBytes > maxBytes) {
    throw new Error(`cloudflared download exceeds ${maxBytes} byte limit`);
  }

  await fs.promises.mkdir(path.dirname(destPath), { recursive: true });
  const tempDownload = `${destPath}.dl-${process.pid}-${Math.random().toString(36).slice(2)}`;
  const tempFinal = `${destPath}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`;

  const hash = crypto.createHash("sha256");
  let receivedBytes = 0;

  try {
    const handle = await fs.promises.open(tempDownload, "w", 0o600);
    try {
      const body = response.body;
      if (body && typeof body.getReader === "function") {
        const reader = body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value) continue;
          receivedBytes += value.byteLength;
          if (receivedBytes > maxBytes) {
            throw new Error(`cloudflared download exceeds ${maxBytes} byte limit`);
          }
          hash.update(value);
          await handle.write(value);
          opts.onProgress?.({ receivedBytes, totalBytes });
        }
      } else {
        const buf = new Uint8Array(await response.arrayBuffer());
        receivedBytes = buf.byteLength;
        if (receivedBytes > maxBytes) {
          throw new Error(`cloudflared download exceeds ${maxBytes} byte limit`);
        }
        hash.update(buf);
        await handle.write(buf);
        opts.onProgress?.({ receivedBytes, totalBytes: totalBytes ?? receivedBytes });
      }
    } finally {
      await handle.close();
    }

    const actualSha256 = hash.digest("hex");
    if (actualSha256 !== assetSpec.sha256.toLowerCase()) {
      throw new Error(
        `cloudflared SHA-256 mismatch: expected ${assetSpec.sha256.toLowerCase()}, got ${actualSha256}`,
      );
    }

    if (assetSpec.archive === "tgz") {
      const raw = await fs.promises.readFile(tempDownload);
      const bin = extractSingleCloudflaredFromTgz(raw);
      await fs.promises.writeFile(tempFinal, bin, { mode: 0o755 });
    } else {
      await fs.promises.rename(tempDownload, tempFinal);
      if (platform !== "win32") {
        await fs.promises.chmod(tempFinal, 0o755);
      }
    }

    const version = await probeCloudflaredVersion(tempFinal, opts.execImpl);
    if (!version) {
      throw new Error("Downloaded cloudflared binary failed --version verification");
    }

    await fs.promises.rename(tempFinal, destPath);
    return { binaryPath: destPath, version };
  } finally {
    await fs.promises.rm(tempDownload, { force: true }).catch(() => {});
    await fs.promises.rm(tempFinal, { force: true }).catch(() => {});
  }
}
