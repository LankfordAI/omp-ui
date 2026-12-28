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
    sha256: "df13e7e0a027f648c410b5cc701fbcff028724d0e93209796cdbb79ec38695d4",
    archive: "raw",
  },
  "linux-arm64": {
    asset: "cloudflared-linux-arm64",
    sha256: "2561391ee9abdc828afcc52f5ac314b6551a9a6a31ff59cbc64efc63aec04615",
    archive: "raw",
  },
  "darwin-x64": {
    asset: "cloudflared-darwin-amd64.tgz",
    sha256: "e401a9731a5975d441023c0c0e13184032fcedfda030d7397242025a98efe45d",
    archive: "tgz",
  },
  "darwin-arm64": {
    asset: "cloudflared-darwin-arm64.tgz",
    sha256: "7326d8684d759ff93d728ad35f136f987dd275712ae65b68589f5d544e6e6622",
    archive: "tgz",
  },
  "win32-x64": {
    asset: "cloudflared-windows-amd64.exe",
    sha256: "0f62fae4c3e0fdad2b173d8c4387ecb69142f0647e5bf3b0d0ab70ca457d52f5",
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
  signal?: AbortSignal;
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

  if (opts.signal?.aborted) {
    throw new Error("cloudflared download cancelled");
  }
  const timeoutSignal = AbortSignal.timeout(5 * 60_000);
  const combinedSignal = opts.signal ? AbortSignal.any([timeoutSignal, opts.signal]) : timeoutSignal;
  const response = await fetchImpl(url, { signal: combinedSignal });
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
          if (opts.signal?.aborted) {
            if ("cancel" in reader && typeof reader.cancel === "function") {
              await (reader.cancel as () => Promise<void>)().catch(() => {});
            }
            throw new Error("cloudflared download cancelled");
          }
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
    if (opts.signal?.aborted) {
      throw new Error("cloudflared download cancelled");
    }

    await fs.promises.rename(tempFinal, destPath);
    return { binaryPath: destPath, version };
  } finally {
    await fs.promises.rm(tempDownload, { force: true }).catch(() => {});
    await fs.promises.rm(tempFinal, { force: true }).catch(() => {});
  }
}
