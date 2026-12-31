import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { isMap, isScalar, parseDocument, type Document, type YAMLMap } from "yaml";
import type { ModelCompatState } from "./types";

/** Minimum omp version that supports per-model `compat.supportsObfuscationOptOut` (#2006). */
export const RESPONSES_COMPAT_MIN_OMP = "19.9.1";

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/;

const agentDirLocks = new Map<string, Promise<unknown>>();

function serializeForAgentDir<T>(agentDir: string, fn: () => Promise<T>): Promise<T> {
  const key = path.resolve(agentDir);
  const prev = agentDirLocks.get(key) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  const tail = next.then(
    () => undefined,
    () => undefined,
  );
  agentDirLocks.set(key, tail);
  void tail.finally(() => {
    if (agentDirLocks.get(key) === tail) agentDirLocks.delete(key);
  });
  return next;
}

function assertSafeKey(label: string, value: string): void {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`Invalid ${label}`);
  }
  if (CONTROL_CHARS.test(value)) {
    throw new Error(`Invalid ${label}: contains control characters`);
  }
  if (value.includes("*")) {
    throw new Error(`Invalid ${label}: wildcards are not supported`);
  }
  if (value === "__proto__" || value === "constructor" || value === "prototype") {
    throw new Error(`Invalid ${label}: reserved key`);
  }
}

export type ModelsYamlFile = "models.yml" | "models.yaml";

/** Shared filename precedence: `models.yml`, then `models.yaml`, default `models.yml`. */
export function resolveModelsYamlFile(agentDir: string): {
  file: ModelsYamlFile;
  fullPath: string;
  exists: boolean;
} {
  const ymlPath = path.join(agentDir, "models.yml");
  try {
    fs.lstatSync(ymlPath);
    return { file: "models.yml", fullPath: ymlPath, exists: true };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      throw new Error("Could not inspect models.yml", { cause: err });
    }
  }
  const yamlPath = path.join(agentDir, "models.yaml");
  try {
    fs.lstatSync(yamlPath);
    return { file: "models.yaml", fullPath: yamlPath, exists: true };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      throw new Error("Could not inspect models.yaml", { cause: err });
    }
  }
  return { file: "models.yml", fullPath: ymlPath, exists: false };
}

function revisionFor(file: ModelsYamlFile, bytes: Buffer | null): string {
  const hash = crypto.createHash("sha256");
  hash.update(file);
  hash.update("\0");
  if (bytes === null) {
    hash.update("<ABSENT>");
  } else {
    hash.update(bytes);
  }
  return hash.digest("hex");
}

function readRegularFile(fullPath: string): { bytes: Buffer; mode: number } {
  const st = fs.lstatSync(fullPath);
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new Error("Models configuration must be a regular file");
  }
  return { bytes: fs.readFileSync(fullPath), mode: st.mode & 0o777 };
}

function parseYamlDoc(text: string): Document {
  if (/\n---\s*(?:\r?\n|$)/.test(`\n${text}`) && text.trimStart().startsWith("---")) {
    const rest = text.replace(/^\uFEFF?\s*---\s*(?:\r?\n|$)/, "");
    if (/(?:^|\r?\n)---\s*(?:\r?\n|$)/.test(rest)) {
      throw new Error("Multiple YAML documents are not supported");
    }
  }
  const doc = parseDocument(text, { uniqueKeys: true });
  if (doc.errors.length > 0) {
    throw new Error("Could not parse models configuration YAML");
  }
  return doc as unknown as Document;
}

function getExactValue(doc: Document, provider: string, id: string): boolean | null {
  const root = doc.contents;
  if (root === null || root === undefined) return null;
  if (!isMap(root)) throw new Error("Models configuration root must be a mapping");
  const providers = root.get("providers", true);
  if (providers === undefined || providers === null) return null;
  if (!isMap(providers)) throw new Error("providers must be a mapping");
  const providerNode = providers.get(provider, true);
  if (providerNode === undefined || providerNode === null) return null;
  if (!isMap(providerNode)) throw new Error("Provider entry must be a mapping");
  const overrides = providerNode.get("modelOverrides", true);
  if (overrides === undefined || overrides === null) return null;
  if (!isMap(overrides)) throw new Error("modelOverrides must be a mapping");
  const modelNode = overrides.get(id, true);
  if (modelNode === undefined || modelNode === null) return null;
  if (!isMap(modelNode)) throw new Error("Model override entry must be a mapping");
  const compat = modelNode.get("compat", true);
  if (compat === undefined || compat === null) return null;
  if (!isMap(compat)) throw new Error("compat must be a mapping");
  const leaf = compat.get("supportsObfuscationOptOut", true);
  if (leaf === undefined || leaf === null) return null;
  if (!isScalar(leaf) || typeof leaf.value !== "boolean") {
    throw new Error("supportsObfuscationOptOut must be a boolean");
  }
  return leaf.value;
}

function ensureMapAt(doc: Document, parent: YAMLMap, key: string): YAMLMap {
  const existing = parent.get(key, true);
  if (existing === undefined || existing === null) {
    const created = doc.createNode({}) as YAMLMap;
    parent.set(key, created);
    return created;
  }
  if (!isMap(existing)) {
    throw new Error(`Expected mapping at ${key}`);
  }
  return existing;
}

function pruneIfEmpty(parent: YAMLMap, key: string): void {
  const child = parent.get(key, true);
  if (isMap(child) && child.items.length === 0) {
    parent.delete(key);
  }
}

async function writeAtomicPrivate(fullPath: string, content: Buffer, mode: number | null): Promise<void> {
  const dir = path.dirname(fullPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpName = `.${path.basename(fullPath)}.${crypto.randomBytes(12).toString("hex")}.tmp`;
  const tmpPath = path.join(dir, tmpName);
  let fd: number | null = null;
  try {
    fd = fs.openSync(tmpPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600);
    fs.writeFileSync(fd, content);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    if (mode !== null) {
      fs.chmodSync(tmpPath, mode);
    }
    fs.renameSync(tmpPath, fullPath);
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close failure on error path
      }
    }
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup failure
    }
    throw err;
  }
}

/** Read the exact per-model `compat.supportsObfuscationOptOut` override from `models.yml`/`models.yaml`. */
export async function readModelCompatFile(
  agentDir: string,
  provider: string,
  id: string,
): Promise<ModelCompatState> {
  assertSafeKey("provider", provider);
  assertSafeKey("model id", id);
  const resolved = resolveModelsYamlFile(agentDir);
  if (!resolved.exists) {
    return {
      provider,
      id,
      value: null,
      revision: revisionFor(resolved.file, null),
      file: resolved.file,
    };
  }
  const { bytes } = readRegularFile(resolved.fullPath);
  const text = bytes.toString("utf8").replace(/^\uFEFF/, "");
  const doc = parseYamlDoc(text);
  const value = getExactValue(doc, provider, id);
  return {
    provider,
    id,
    value,
    revision: revisionFor(resolved.file, bytes),
    file: resolved.file,
  };
}

/**
 * Write or remove (`value === null`) the exact per-model
 * `providers.<provider>.modelOverrides.<id>.compat.supportsObfuscationOptOut`
 * override using an optimistic revision check and exclusive private temp file.
 */
export async function writeModelCompatFile(
  agentDir: string,
  provider: string,
  id: string,
  value: boolean | null,
  revision: string,
): Promise<ModelCompatState> {
  assertSafeKey("provider", provider);
  assertSafeKey("model id", id);
  if (value !== null && typeof value !== "boolean") {
    throw new Error("Override value must be a boolean or null");
  }
  return serializeForAgentDir(agentDir, async () => {
    const resolved = resolveModelsYamlFile(agentDir);
    const existing = resolved.exists ? readRegularFile(resolved.fullPath) : null;
    const currentRevision = revisionFor(resolved.file, existing?.bytes ?? null);
    if (currentRevision !== revision) {
      throw new Error("Models configuration changed on disk; reload and try again");
    }

    const hadBom = existing ? existing.bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])) : false;
    const rawText = existing ? existing.bytes.toString("utf8").replace(/^\uFEFF/, "") : "providers: {}\n";
    const doc = parseYamlDoc(rawText);
    const currentValue = getExactValue(doc, provider, id);
    if (currentValue === value) {
      return {
        provider,
        id,
        value: currentValue,
        revision: currentRevision,
        file: resolved.file,
      };
    }

    if (doc.contents === null || doc.contents === undefined) {
      doc.contents = doc.createNode({}) as YAMLMap;
    }
    if (!isMap(doc.contents)) {
      throw new Error("Models configuration root must be a mapping");
    }
    const root = doc.contents;

    if (value === null) {
      const providers = root.get("providers", true);
      if (isMap(providers)) {
        const providerNode = providers.get(provider, true);
        if (isMap(providerNode)) {
          const overrides = providerNode.get("modelOverrides", true);
          if (isMap(overrides)) {
            const modelNode = overrides.get(id, true);
            if (isMap(modelNode)) {
              const compat = modelNode.get("compat", true);
              if (isMap(compat)) {
                compat.delete("supportsObfuscationOptOut");
                pruneIfEmpty(modelNode, "compat");
              }
              pruneIfEmpty(overrides, id);
            }
            pruneIfEmpty(providerNode, "modelOverrides");
          }
          pruneIfEmpty(providers, provider);
        }
      }
    } else {
      const providers = ensureMapAt(doc, root, "providers");
      const providerNode = ensureMapAt(doc, providers, provider);
      const overrides = ensureMapAt(doc, providerNode, "modelOverrides");
      const modelNode = ensureMapAt(doc, overrides, id);
      const compat = ensureMapAt(doc, modelNode, "compat");
      compat.set("supportsObfuscationOptOut", value);
    }

    let output = doc.toString();
    if (existing && rawText.includes("\r\n") && !output.includes("\r\n")) {
      output = output.replace(/\n/g, "\r\n");
    }
    const nextBytes = Buffer.from((hadBom ? "\uFEFF" : "") + output, "utf8");
    // Reparse candidate to verify validity before replacing the original.
    const verifiedDoc = parseYamlDoc(nextBytes.toString("utf8").replace(/^\uFEFF/, ""));
    if (getExactValue(verifiedDoc, provider, id) !== value) {
      throw new Error("Failed to verify updated models configuration");
    }

    await writeAtomicPrivate(resolved.fullPath, nextBytes, existing?.mode ?? null);
    return {
      provider,
      id,
      value,
      revision: revisionFor(resolved.file, nextBytes),
      file: resolved.file,
    };
  });
}
