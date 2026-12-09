// skills.sh catalog client + verified GitHub blob-SHA skill installer + local
// skill list/remove (#1641). Node only.
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { randomBytes } from "node:crypto";
import * as yaml from "js-yaml";
import { isObject } from "./guards";
import { gitBlobSha } from "./theme-repository";
import { parseThemeRepositoryRef } from "./theme-repository-format";
import { GIT_SHA, THEME_REPOSITORY_ID } from "./theme-origin";
import { isWithin } from "./worktree";
import {
  customizationsHttpGet,
  type CustomizationsHttpFetch,
} from "./customizations-http";
import {
  isValidSkillSlug,
  type CustomizationsBrowseSkillsShRequest,
  type CustomizationsInstallSkillsShRequest,
  type CustomizationsPreviewSkillsShRequest,
  type CustomizationsReadSkillsShFileRequest,
  type CustomizationsRemoveLocalSkillRequest,
  type CustomizationScope,
  type InstalledLocalSkill,
  type InstalledLocalSkillOrigin,
  type SkillsShFileContent,
  type SkillsShFrontmatter,
  type SkillsShInstallPreview,
  type SkillsShInstallPreviewFile,
  type SkillsShItem,
  type SkillsShPage,
} from "./customizations-types";

const SKILLS_SH_MAX_BYTES = 2 * 1024 * 1024;
const COMMIT_SHA_MAX_BYTES = 128;
const TREE_MAX_BYTES = 2 * 1024 * 1024;
const MAX_SKILL_FILES = 32;
const MAX_SKILL_FILE_BYTES = 256 * 1024;
const MAX_SKILL_TOTAL_BYTES = 2 * 1024 * 1024;
const ORIGIN_FILE = ".omp-ui-origin.json";
const GITHUB_API_HEADERS = { "X-GitHub-Api-Version": "2022-11-28" };
export const MAX_PREVIEW_MARKDOWN_CHARS = 65_536;
export const MAX_INSPECT_FILE_CHARS = 65_536;

const BINARY_FILE_EXTS: Record<string, true> = {
  ".png": true,
  ".jpg": true,
  ".jpeg": true,
  ".webp": true,
  ".gif": true,
  ".ico": true,
  ".pdf": true,
  ".zip": true,
  ".wasm": true,
};

const SAFE_NON_SCRIPT_EXTS: Record<string, true> = {
  ".md": true,
  ".txt": true,
  ".json": true,
  ".yaml": true,
  ".yml": true,
  ".svg": true,
  ".png": true,
  ".jpg": true,
  ".jpeg": true,
  ".webp": true,
};

function resolveHomeDir(env: NodeJS.ProcessEnv): string {
  return env.HOME || env.USERPROFILE || os.homedir();
}

function skillsRootForScope(scope: CustomizationScope, env: NodeJS.ProcessEnv): string {
  if (scope.kind === "user") {
    return path.join(resolveHomeDir(env), ".agents", "skills");
  }
  return path.join(path.resolve(scope.projectCwd), ".agents", "skills");
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function parseSkillsShEntry(raw: unknown): SkillsShItem | null {
  if (!isObject(raw)) return null;
  const source = str(raw.source) ?? str(raw.repo) ?? "";
  const skillId = str(raw.skillId) ?? str(raw.skill_id) ?? str(raw.slug) ?? str(raw.id);
  if (!skillId) return null;
  const name = str(raw.name) ?? skillId;
  const id = str(raw.id) ?? (source ? `${source}/${skillId}` : skillId);
  const installs = typeof raw.installs === "number" && Number.isFinite(raw.installs) ? raw.installs : 0;
  const weeklyInstalls = Array.isArray(raw.weeklyInstalls)
    ? raw.weeklyInstalls.filter((v): v is number => typeof v === "number" && Number.isFinite(v))
    : [];
  const isOfficial = raw.isOfficial === true || raw.official === true;
  const installableViaGithub = source.length > 0 && THEME_REPOSITORY_ID.test(source.toLowerCase());
  return {
    id,
    source,
    skillId,
    name,
    installs,
    weeklyInstalls,
    isOfficial,
    installableViaGithub,
  };
}

/**
 * Fetches one page of skills from skills.sh (search or leaderboard feed).
 */
export async function fetchSkillsShPage(
  req: CustomizationsBrowseSkillsShRequest = {},
  fetchImpl?: CustomizationsHttpFetch,
  now?: () => number,
): Promise<SkillsShPage> {
  const search = typeof req.search === "string" ? req.search.trim() : "";
  let url: string;
  let feed: SkillsShPage["feed"];
  let page: number;

  if (search.length > 0) {
    const rawLimit = typeof req.limit === "number" && Number.isFinite(req.limit)
      ? Math.trunc(req.limit)
      : 24;
    const limit = Math.max(1, Math.min(50, rawLimit));
    const u = new URL("https://skills.sh/api/search");
    u.searchParams.set("q", search);
    u.searchParams.set("limit", String(limit));
    url = u.toString();
    feed = "search";
    page = 0;
  } else {
    feed = req.feed === "trending" ? "trending" : "all-time";
    const rawPage = typeof req.page === "number" && Number.isFinite(req.page) ? Math.trunc(req.page) : 0;
    page = Math.max(0, Math.min(50, rawPage));
    url = `https://skills.sh/api/skills/${feed}/${page}`;
  }

  const res = await customizationsHttpGet(url, {
    maxBytes: SKILLS_SH_MAX_BYTES,
    headers: { Accept: "application/json" },
    fetchImpl,
    now,
  });
  if (!res.ok) {
    throw new Error(res.message);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(res.bytes));
  } catch {
    throw new Error("skills.sh returned invalid JSON");
  }

  const rawList = Array.isArray(parsed)
    ? parsed
    : isObject(parsed) && Array.isArray(parsed.skills)
      ? parsed.skills
      : [];
  const skills: SkillsShItem[] = [];
  for (const item of rawList) {
    const mapped = parseSkillsShEntry(item);
    if (mapped) skills.push(mapped);
  }

  const hasMore =
    feed === "search"
      ? false
      : isObject(parsed) && typeof parsed.hasMore === "boolean"
        ? parsed.hasMore
        : skills.length > 0;

  return { feed, page, hasMore, skills };
}

interface GitTreeEntry {
  path: string;
  mode: string;
  type: string;
  sha: string;
  size: number;
}

interface ValidatedSkillTree {
  rootPath: string;
  files: Array<{ relPath: string; fullPath: string; sha: string; size: number; isScript: boolean }>;
  totalBytes: number;
  hasScripts: boolean;
}

function isSafeRelPath(relPath: string): boolean {
  if (relPath.length === 0 || relPath.startsWith("/") || relPath.includes("\\") || relPath.includes("\0")) {
    return false;
  }
  const parts = relPath.split("/");
  return parts.every((seg) => seg.length > 0 && seg !== "." && seg !== "..");
}

function isScriptFile(relPath: string, mode: string): boolean {
  if (mode === "100755") return true;
  const ext = path.posix.extname(relPath).toLowerCase();
  return SAFE_NON_SCRIPT_EXTS[ext] !== true;
}

function locateAndValidateSkillTree(entries: readonly GitTreeEntry[], skillId: string): ValidatedSkillTree {
  const candidates = [
    `skills/${skillId}/SKILL.md`,
    `.agents/skills/${skillId}/SKILL.md`,
    `${skillId}/SKILL.md`,
  ];

  let skillMdPath: string | null = null;
  for (const candidate of candidates) {
    if (entries.some((e) => e.path === candidate && e.type === "blob")) {
      skillMdPath = candidate;
      break;
    }
  }

  if (skillMdPath === null) {
    const suffix = `/${skillId}/SKILL.md`;
    const suffixMatches = entries.filter((e) => e.type === "blob" && e.path.endsWith(suffix));
    if (suffixMatches.length === 1) {
      skillMdPath = suffixMatches[0]!.path;
    } else if (suffixMatches.length > 1) {
      throw new Error(`Ambiguous skill path for "${skillId}": multiple SKILL.md matches found`);
    }
  }

  if (skillMdPath === null) {
    throw new Error(`Skill "${skillId}" (SKILL.md) not found in repository`);
  }

  const rootPath = skillMdPath.slice(0, -"/SKILL.md".length);
  const prefix = `${rootPath}/`;
  const files: ValidatedSkillTree["files"] = [];
  let totalBytes = 0;

  for (const entry of entries) {
    if (!entry.path.startsWith(prefix)) continue;
    if (entry.type === "tree") continue;
    if (entry.mode === "120000") {
      throw new Error(`Refusing skill "${skillId}": symlinks are not allowed (${entry.path})`);
    }
    if (entry.mode === "160000" || entry.type === "commit") {
      throw new Error(`Refusing skill "${skillId}": submodules are not allowed (${entry.path})`);
    }
    if (entry.type !== "blob" || (entry.mode !== "100644" && entry.mode !== "100755")) {
      throw new Error(`Refusing skill "${skillId}": unsupported git tree mode ${entry.mode} at ${entry.path}`);
    }

    const relPath = entry.path.slice(prefix.length);
    if (!isSafeRelPath(relPath)) {
      throw new Error(`Refusing skill "${skillId}": unsafe path "${relPath}"`);
    }
    if (entry.size > MAX_SKILL_FILE_BYTES) {
      throw new Error(`Refusing skill "${skillId}": file "${relPath}" exceeds ${MAX_SKILL_FILE_BYTES} bytes`);
    }
    totalBytes += entry.size;
    if (totalBytes > MAX_SKILL_TOTAL_BYTES) {
      throw new Error(`Refusing skill "${skillId}": total size exceeds ${MAX_SKILL_TOTAL_BYTES} bytes`);
    }
    files.push({
      relPath,
      fullPath: entry.path,
      sha: entry.sha,
      size: entry.size,
      isScript: isScriptFile(relPath, entry.mode),
    });
    if (files.length > MAX_SKILL_FILES) {
      throw new Error(`Refusing skill "${skillId}": exceeds maximum of ${MAX_SKILL_FILES} files`);
    }
  }

  files.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return {
    rootPath,
    files,
    totalBytes,
    hasScripts: files.some((f) => f.isScript),
  };
}

async function fetchRepoTree(
  canonicalRepo: string,
  commit: string,
  fetchImpl?: CustomizationsHttpFetch,
  now?: () => number,
): Promise<GitTreeEntry[]> {
  const res = await customizationsHttpGet(
    `https://api.github.com/repos/${canonicalRepo}/git/trees/${commit}?recursive=1`,
    {
      maxBytes: TREE_MAX_BYTES,
      headers: { ...GITHUB_API_HEADERS, Accept: "application/vnd.github+json" },
      fetchImpl,
      now,
    },
  );
  if (!res.ok) throw new Error(res.message);

  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(res.bytes));
  } catch {
    throw new Error("GitHub returned invalid tree JSON");
  }
  if (!isObject(parsed) || !Array.isArray(parsed.tree)) {
    throw new Error("GitHub returned an unexpected tree shape");
  }
  if (parsed.truncated === true) {
    throw new Error("Repository tree is truncated; cannot verify skill contents safely");
  }

  const out: GitTreeEntry[] = [];
  for (const item of parsed.tree) {
    if (!isObject(item)) continue;
    if (
      typeof item.path !== "string" ||
      typeof item.mode !== "string" ||
      typeof item.type !== "string" ||
      typeof item.sha !== "string"
    ) {
      continue;
    }
    const size = typeof item.size === "number" && Number.isFinite(item.size) ? item.size : 0;
    out.push({ path: item.path, mode: item.mode, type: item.type, sha: item.sha, size });
  }
  return out;
}

function readOriginFile(skillDir: string): InstalledLocalSkillOrigin | null {
  try {
    const raw = fs.readFileSync(path.join(skillDir, ORIGIN_FILE), "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (!isObject(parsed)) return null;
    if (
      parsed.source !== "skills.sh" ||
      typeof parsed.repo !== "string" ||
      typeof parsed.skillId !== "string" ||
      typeof parsed.commit !== "string" ||
      typeof parsed.installedAt !== "string"
    ) {
      return null;
    }
    return {
      source: "skills.sh",
      repo: parsed.repo,
      skillId: parsed.skillId,
      commit: parsed.commit,
      installedAt: parsed.installedAt,
    };
  } catch {
    return null;
  }
}

function scalarStr(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return null;
}

function splitAllowedTools(raw: string): string[] {
  const out: string[] = [];
  let current = "";
  let depth = 0;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (ch === "(") {
      depth += 1;
      current += ch;
    } else if (ch === ")") {
      depth = Math.max(0, depth - 1);
      current += ch;
    } else if (depth === 0 && (ch === "," || /\s/.test(ch))) {
      const trimmed = current.trim();
      if (trimmed.length > 0) out.push(trimmed);
      current = "";
    } else {
      current += ch;
    }
  }
  const tail = current.trim();
  if (tail.length > 0) out.push(tail);
  return out;
}

function normalizeAllowedTools(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .map((item) => (typeof item === "string" ? item.trim() : ""))
      .filter((item) => item.length > 0);
  }
  if (typeof value === "string") {
    return splitAllowedTools(value);
  }
  return [];
}

function stripQuotes(raw: string): string {
  const trimmed = raw.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function parseSkillFrontmatterFallback(block: string, fallbackName: string): SkillsShFrontmatter {
  let name = fallbackName;
  let description = "";
  let license: string | null = null;
  let version: string | null = null;
  let author: string | null = null;
  let compatibility: string | null = null;
  let allowedTools: string[] = [];

  for (const line of block.split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_-]+):\s*(.+)$/.exec(line);
    if (!kv) continue;
    const key = kv[1]!.toLowerCase();
    const val = stripQuotes(kv[2]!);
    if (!val) continue;
    if (key === "name") name = val;
    else if (key === "description") description = val;
    else if (key === "license") license = val;
    else if (key === "version") version = val;
    else if (key === "author") author = val;
    else if (key === "compatibility") compatibility = val;
    else if (key === "allowed-tools" || key === "allowedtools") {
      allowedTools = splitAllowedTools(val);
    }
  }
  return {
    name: name || fallbackName,
    description,
    license,
    version,
    author,
    compatibility,
    allowedTools,
  };
}

/**
 * Parses a `SKILL.md` document into normalized frontmatter metadata and a
 * stripped Markdown body. Uses `js-yaml` with a safe line-scanner fallback
 * when a skill contains non-strict YAML (such as unquoted colons).
 */
export function parseSkillMarkdown(
  rawText: string,
  fallbackName: string,
): { frontmatter: SkillsShFrontmatter; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(rawText);
  if (!match) {
    return {
      frontmatter: {
        name: fallbackName,
        description: "",
        license: null,
        version: null,
        author: null,
        compatibility: null,
        allowedTools: [],
      },
      body: rawText.trim(),
    };
  }

  const block = match[1]!;
  const body = rawText.slice(match[0].length).replace(/^(?:\r?\n)+/, "");

  try {
    const parsed: unknown = yaml.load(block, { schema: yaml.JSON_SCHEMA });
    if (isObject(parsed)) {
      const meta = isObject(parsed.metadata) ? parsed.metadata : null;
      const name = scalarStr(parsed.name) ?? fallbackName;
      const description = scalarStr(parsed.description) ?? "";
      const license = scalarStr(parsed.license);
      const version = scalarStr(parsed.version) ?? (meta ? scalarStr(meta.version) : null);
      const author = scalarStr(parsed.author) ?? (meta ? scalarStr(meta.author) : null);
      const compatibility = scalarStr(parsed.compatibility);
      const allowedTools = normalizeAllowedTools(parsed["allowed-tools"] ?? parsed.allowedTools);
      return {
        frontmatter: {
          name,
          description,
          license,
          version,
          author,
          compatibility,
          allowedTools,
        },
        body,
      };
    }
  } catch {
    // Fall through to permissive line-by-line parser for unquoted colons etc.
  }

  return {
    frontmatter: parseSkillFrontmatterFallback(block, fallbackName),
    body,
  };
}

function parseSkillFrontmatter(skillMdText: string, fallbackName: string): SkillsShFrontmatter {
  return parseSkillMarkdown(skillMdText, fallbackName).frontmatter;
}

function isBinaryContent(relPath: string, bytes: Uint8Array): boolean {
  const ext = path.posix.extname(relPath).toLowerCase();
  if (BINARY_FILE_EXTS[ext] === true) return true;
  const scanLen = Math.min(bytes.length, 8192);
  for (let i = 0; i < scanLen; i++) {
    if (bytes[i] === 0) return true;
  }
  return false;
}

/**
 * Previews a skills.sh skill install by resolving HEAD, inspecting the git tree,
 * checking safety caps and scripts, fetching & verifying `SKILL.md` from
 * `raw.githubusercontent.com`, and checking local install state.
 */
export async function previewSkillsShInstall(
  req: CustomizationsPreviewSkillsShRequest,
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl?: CustomizationsHttpFetch,
  now?: () => number,
): Promise<SkillsShInstallPreview> {
  const canonicalRepo = parseThemeRepositoryRef(req.repo);
  if (!canonicalRepo) {
    throw new Error(`Invalid GitHub repository reference: ${req.repo}`);
  }
  if (!isValidSkillSlug(req.skillId)) {
    throw new Error(`Invalid skill slug: ${req.skillId}`);
  }

  const headRes = await customizationsHttpGet(
    `https://api.github.com/repos/${canonicalRepo}/commits/HEAD`,
    {
      maxBytes: COMMIT_SHA_MAX_BYTES,
      headers: { ...GITHUB_API_HEADERS, Accept: "application/vnd.github.sha" },
      fetchImpl,
      now,
    },
  );
  if (!headRes.ok) throw new Error(headRes.message);
  const commit = new TextDecoder().decode(headRes.bytes).trim();
  if (!GIT_SHA.test(commit)) {
    throw new Error("GitHub did not return a valid 40-hex commit SHA");
  }

  const treeEntries = await fetchRepoTree(canonicalRepo, commit, fetchImpl, now);
  const validated = locateAndValidateSkillTree(treeEntries, req.skillId);

  const rootDir = skillsRootForScope(req.scope, env);
  const targetDir = path.join(rootDir, req.skillId);
  const alreadyExists = fs.existsSync(targetDir);
  const installedOrigin = alreadyExists ? readOriginFile(targetDir) : null;
  const ownedByOmpUi = installedOrigin !== null;

  let frontmatter: SkillsShFrontmatter | null = null;
  let skillMarkdown: string | null = null;
  let skillMarkdownTruncated = false;
  let skillMarkdownError: string | null = null;

  const skillMdEntry = validated.files.find((f) => f.relPath === "SKILL.md");
  if (skillMdEntry) {
    try {
      const encodedSkillMdPath = skillMdEntry.fullPath.split("/").map(encodeURIComponent).join("/");
      const rawRes = await customizationsHttpGet(
        `https://raw.githubusercontent.com/${canonicalRepo}/${commit}/${encodedSkillMdPath}`,
        {
          maxBytes: MAX_SKILL_FILE_BYTES,
          fetchImpl,
          now,
        },
      );
      if (!rawRes.ok) {
        skillMarkdownError = rawRes.message;
      } else {
        const actualSha = gitBlobSha(rawRes.bytes);
        if (actualSha !== skillMdEntry.sha) {
          skillMarkdownError = `Integrity check failed for "SKILL.md"`;
        } else {
          const decoded = new TextDecoder("utf-8", { fatal: false }).decode(rawRes.bytes);
          const parsed = parseSkillMarkdown(decoded, req.skillId);
          frontmatter = parsed.frontmatter;
          if (parsed.body.length > MAX_PREVIEW_MARKDOWN_CHARS) {
            skillMarkdown = parsed.body.slice(0, MAX_PREVIEW_MARKDOWN_CHARS);
            skillMarkdownTruncated = true;
          } else {
            skillMarkdown = parsed.body;
          }
        }
      }
    } catch (err) {
      skillMarkdownError = err instanceof Error ? err.message : String(err);
    }
  }

  const files: SkillsShInstallPreviewFile[] = validated.files.map((f) => ({
    relPath: f.relPath,
    size: f.size,
    isScript: f.isScript,
    sha: f.sha,
  }));

  return {
    repo: canonicalRepo,
    skillId: req.skillId,
    commit,
    rootPath: validated.rootPath,
    files,
    totalBytes: validated.totalBytes,
    hasScripts: validated.hasScripts,
    alreadyExists,
    ownedByOmpUi,
    installedOrigin,
    frontmatter,
    skillMarkdown,
    skillMarkdownTruncated,
    skillMarkdownError,
  };
}

/**
 * Fetches and blob-SHA-verifies a single file inside a skills.sh skill directory
 * via `raw.githubusercontent.com` for on-demand inspection in the drawer.
 */
export async function readSkillsShFile(
  req: CustomizationsReadSkillsShFileRequest,
  fetchImpl?: CustomizationsHttpFetch,
  now?: () => number,
): Promise<SkillsShFileContent> {
  const canonicalRepo = parseThemeRepositoryRef(req.repo);
  if (!canonicalRepo) {
    throw new Error(`Invalid GitHub repository reference: ${req.repo}`);
  }
  if (!GIT_SHA.test(req.commit)) {
    throw new Error("Commit SHA must be a 40-character lowercase hex string");
  }
  if (!GIT_SHA.test(req.expectedSha)) {
    throw new Error("Expected blob SHA must be a 40-character lowercase hex string");
  }
  if (!isSafeRelPath(req.rootPath)) {
    throw new Error(`Unsafe root path "${req.rootPath}"`);
  }
  if (!isSafeRelPath(req.relPath)) {
    throw new Error(`Unsafe file path "${req.relPath}"`);
  }

  const fullPath = `${req.rootPath}/${req.relPath}`;
  const encodedPath = fullPath.split("/").map(encodeURIComponent).join("/");
  const res = await customizationsHttpGet(
    `https://raw.githubusercontent.com/${canonicalRepo}/${req.commit}/${encodedPath}`,
    {
      maxBytes: MAX_SKILL_FILE_BYTES,
      fetchImpl,
      now,
    },
  );
  if (!res.ok) throw new Error(res.message);

  const actualSha = gitBlobSha(res.bytes);
  if (actualSha !== req.expectedSha) {
    throw new Error(`Integrity check failed for "${req.relPath}"`);
  }

  if (isBinaryContent(req.relPath, res.bytes)) {
    return {
      relPath: req.relPath,
      size: res.bytes.length,
      isBinary: true,
      truncated: false,
      text: null,
    };
  }

  const decoded = new TextDecoder("utf-8", { fatal: false }).decode(res.bytes);
  const truncated = decoded.length > MAX_INSPECT_FILE_CHARS;
  const text = truncated ? decoded.slice(0, MAX_INSPECT_FILE_CHARS) : decoded;
  return {
    relPath: req.relPath,
    size: res.bytes.length,
    isBinary: false,
    truncated,
    text,
  };
}

/**
 * Downloads a skills.sh skill at a pinned commit, verifies every file's git
 * blob SHA-1, stages into a sibling temp dir, and swaps atomically into place.
 */
export async function installSkillsShSkill(
  req: CustomizationsInstallSkillsShRequest,
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl?: CustomizationsHttpFetch,
  now: () => number = Date.now,
): Promise<InstalledLocalSkill> {
  const canonicalRepo = parseThemeRepositoryRef(req.repo);
  if (!canonicalRepo) {
    throw new Error(`Invalid GitHub repository reference: ${req.repo}`);
  }
  if (!isValidSkillSlug(req.skillId)) {
    throw new Error(`Invalid skill slug: ${req.skillId}`);
  }
  if (!GIT_SHA.test(req.commit)) {
    throw new Error("Commit SHA must be a 40-character lowercase hex string");
  }

  const rootDir = skillsRootForScope(req.scope, env);
  const targetDir = path.join(rootDir, req.skillId);
  if (!isWithin(rootDir, targetDir)) {
    throw new Error("Resolved skill path escapes target skills directory");
  }

  const alreadyExists = fs.existsSync(targetDir);
  const existingOrigin = alreadyExists ? readOriginFile(targetDir) : null;
  if (alreadyExists && existingOrigin === null && req.overwrite !== true) {
    throw new Error(
      `Skill "${req.skillId}" already exists and is not managed by omp-ui; pass overwrite: true to replace it`,
    );
  }

  const treeEntries = await fetchRepoTree(canonicalRepo, req.commit, fetchImpl, now);
  const validated = locateAndValidateSkillTree(treeEntries, req.skillId);

  const downloaded = new Map<string, Uint8Array>();
  for (const file of validated.files) {
    const encodedPath = file.fullPath.split("/").map(encodeURIComponent).join("/");
    const res = await customizationsHttpGet(
      `https://raw.githubusercontent.com/${canonicalRepo}/${req.commit}/${encodedPath}`,
      {
        maxBytes: MAX_SKILL_FILE_BYTES,
        fetchImpl,
        now,
      },
    );
    if (!res.ok) throw new Error(res.message);
    const actualSha = gitBlobSha(res.bytes);
    if (actualSha !== file.sha) {
      throw new Error(
        `Integrity check failed for "${file.relPath}": expected blob ${file.sha}, got ${actualSha}`,
      );
    }
    downloaded.set(file.relPath, res.bytes);
  }

  fs.mkdirSync(rootDir, { recursive: true });
  const stageDir = path.join(rootDir, `.${req.skillId}.stage-${randomBytes(6).toString("hex")}`);
  const backupDir = path.join(rootDir, `.${req.skillId}.bak-${randomBytes(6).toString("hex")}`);
  const origin: InstalledLocalSkillOrigin = {
    source: "skills.sh",
    repo: canonicalRepo,
    skillId: req.skillId,
    commit: req.commit,
    installedAt: new Date(now()).toISOString(),
  };

  let movedBackup = false;
  try {
    fs.mkdirSync(stageDir, { recursive: true });
    for (const [relPath, bytes] of downloaded) {
      const dest = path.join(stageDir, ...relPath.split("/"));
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, bytes);
    }
    fs.writeFileSync(path.join(stageDir, ORIGIN_FILE), `${JSON.stringify(origin, null, 2)}\n`, "utf8");

    if (fs.existsSync(targetDir)) {
      fs.renameSync(targetDir, backupDir);
      movedBackup = true;
    }
    fs.renameSync(stageDir, targetDir);
    if (movedBackup) {
      fs.rmSync(backupDir, { recursive: true, force: true });
    }
  } catch (err) {
    fs.rmSync(stageDir, { recursive: true, force: true });
    if (movedBackup && !fs.existsSync(targetDir) && fs.existsSync(backupDir)) {
      fs.renameSync(backupDir, targetDir);
    }
    throw err;
  }

  const skillMdBytes = downloaded.get("SKILL.md");
  const meta = skillMdBytes
    ? parseSkillFrontmatter(new TextDecoder().decode(skillMdBytes), req.skillId)
    : { name: req.skillId, description: "" };

  return {
    skillId: req.skillId,
    name: meta.name,
    description: meta.description,
    scope: req.scope.kind,
    dirPath: targetDir,
    origin,
  };
}

function scanSkillsDir(rootDir: string, scope: "user" | "project"): InstalledLocalSkill[] {
  if (!fs.existsSync(rootDir)) return [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(rootDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const out: InstalledLocalSkill[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name.startsWith(".") || !isValidSkillSlug(entry.name)) continue;
    const dirPath = path.join(rootDir, entry.name);
    const skillMdPath = path.join(dirPath, "SKILL.md");
    if (!fs.existsSync(skillMdPath)) continue;
    let text: string;
    try {
      text = fs.readFileSync(skillMdPath, "utf8");
    } catch {
      continue;
    }
    const meta = parseSkillFrontmatter(text, entry.name);
    out.push({
      skillId: entry.name,
      name: meta.name,
      description: meta.description,
      scope,
      dirPath,
      origin: readOriginFile(dirPath),
    });
  }
  out.sort((a, b) => a.skillId.localeCompare(b.skillId));
  return out;
}

/**
 * Lists installed local skills from user (`~/.agents/skills`) and optionally
 * project (`<projectCwd>/.agents/skills`).
 */
export function listInstalledLocalSkills(
  projectCwd: string | null,
  env: NodeJS.ProcessEnv = process.env,
): InstalledLocalSkill[] {
  const userSkills = scanSkillsDir(skillsRootForScope({ kind: "user" }, env), "user");
  if (!projectCwd) return userSkills;
  const projectSkills = scanSkillsDir(
    skillsRootForScope({ kind: "project", projectCwd }, env),
    "project",
  );
  return [...projectSkills, ...userSkills];
}

/**
 * Removes an omp-ui-managed local skill directory. Refuses to delete hand-written
 * skills that lack a valid `.omp-ui-origin.json`.
 */
export function removeLocalSkill(
  req: CustomizationsRemoveLocalSkillRequest,
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (!isValidSkillSlug(req.skillId)) {
    throw new Error(`Invalid skill slug: ${req.skillId}`);
  }
  const rootDir = skillsRootForScope(req.scope, env);
  const targetDir = path.join(rootDir, req.skillId);
  if (!isWithin(rootDir, targetDir)) {
    throw new Error("Resolved skill path escapes target skills directory");
  }
  if (!fs.existsSync(targetDir)) {
    return;
  }
  const origin = readOriginFile(targetDir);
  if (origin === null) {
    throw new Error(
      `Refusing to remove "${req.skillId}": not installed by omp-ui (missing valid ${ORIGIN_FILE})`,
    );
  }
  fs.rmSync(targetDir, { recursive: true, force: true });
}
