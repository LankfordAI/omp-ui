#!/usr/bin/env node
// Balanced sharding for desktop live proofs (issue #1844).
//
// Vitest's built-in `--shard=i/n` partitions files in alphabetical order, which
// regularly stacks multiple 40–55 s live proofs (warm-pool, auth-broker-startup,
// persistent-agent-isolation, routines, cred-fallback) into the same shard.
// This script discovers every `src/main/**/*-live.test.ts` file, assigns each
// one via Longest Processing Time (LPT) bin packing using known heavy-file
// weights (unlisted files get a small default weight and are spread evenly),
// and runs vitest on only shard `index` of `total`.
//
// Usage: node scripts/run-live-shard.mjs <index>/<total>
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const requireFromDesktop = createRequire(path.join(desktopDir, "package.json"));
const vitestPkgPath = requireFromDesktop.resolve("vitest/package.json");
const vitestPkg = JSON.parse(fs.readFileSync(vitestPkgPath, "utf8"));
const vitestBin = path.resolve(
  path.dirname(vitestPkgPath),
  typeof vitestPkg.bin === "string" ? vitestPkg.bin : vitestPkg.bin.vitest,
);

// Approximate CI durations (seconds) for the heaviest live proofs so LPT
// places them into distinct shards. Every file under src/main/**/*-live.test.ts
// is still discovered dynamically — new live tests default to DEFAULT_WEIGHT.
const WEIGHT_SECONDS = {
  "src/main/warm-pool-live.test.ts": 52,
  "src/main/auth-broker-startup-live.test.ts": 47,
  "src/main/persistent-agent-isolation-live.test.ts": 45,
  "src/main/routines-live.test.ts": 39,
  "src/main/cred-fallback-live.test.ts": 38,
  "src/main/magic-keywords-live.test.ts": 25,
  "src/main/swarm-lifecycle-live.test.ts": 19,
  "src/main/hindsight-retention-live.test.ts": 19,
  "src/main/subagent-workers-live.test.ts": 17,
  "src/main/artifact-library-live.test.ts": 16,
  "src/main/council-extension-live.test.ts": 15,
  "src/main/mcp-preferences-live.test.ts": 12,
  "src/main/stats-collector-live.test.ts": 12,
  "src/main/foreign-omp-live.test.ts": 10,
  "src/main/ask-dialog-live.test.ts": 9,
  "src/main/hidden-context-live.test.ts": 8,
  "src/main/agent-participation-live.test.ts": 8,
  "src/main/chat-overlay-live.test.ts": 6,
  "src/main/async-jobs-live.test.ts": 6,
  "src/main/mcp-elicitation-live.test.ts": 5,
  "src/main/standing-guidance-live.test.ts": 5,
  "src/main/async-notify-live.test.ts": 5,
  "src/main/fleet-wake-live.test.ts": 5,
};
const DEFAULT_WEIGHT = 3;

function discoverLiveTests() {
  // Ask vitest itself using vitest.live.config.ts so file selection stays
  // 100% identical to `npm run test:live`.
  const stdout = execFileSync(
    process.execPath,
    [vitestBin, "list", "--filesOnly", "--config", "vitest.live.config.ts"],
    { cwd: desktopDir, encoding: "utf8" },
  );
  return stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && line.endsWith(".ts"))
    .map((line) => (path.isAbsolute(line) ? path.relative(desktopDir, line) : line).split(path.sep).join("/"))
    .sort();
}

export function partitionLiveTests(files, total) {
  const buckets = Array.from({ length: total }, () => ({ weight: 0, files: [] }));
  const weighted = files
    .map((file) => ({ file, weight: WEIGHT_SECONDS[file] ?? DEFAULT_WEIGHT }))
    .sort((a, b) => b.weight - a.weight || a.file.localeCompare(b.file));
  for (const item of weighted) {
    let minIdx = 0;
    for (let i = 1; i < buckets.length; i++) {
      if (buckets[i].weight < buckets[minIdx].weight) minIdx = i;
    }
    buckets[minIdx].weight += item.weight;
    buckets[minIdx].files.push(item.file);
  }
  return buckets.map((b) => b.files);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const arg = process.argv[2];
  const match = /^(\d+)\/(\d+)$/.exec(arg ?? "");
  if (!match) {
    console.error("Usage: node scripts/run-live-shard.mjs <index>/<total>");
    process.exit(2);
  }
  const index = Number(match[1]);
  const total = Number(match[2]);
  if (total < 1 || index < 1 || index > total) {
    console.error(`Invalid shard ${arg}: expected 1 <= index <= total`);
    process.exit(2);
  }
  const all = discoverLiveTests();
  const shardFiles = partitionLiveTests(all, total)[index - 1];
  if (shardFiles.length === 0) {
    console.log(`Live shard ${index}/${total}: 0 files assigned`);
    process.exit(0);
  }
  const est = shardFiles.reduce((s, f) => s + (WEIGHT_SECONDS[f] ?? DEFAULT_WEIGHT), 0);
  console.log(`Live shard ${index}/${total}: ${shardFiles.length} files (est ~${est}s):`);
  for (const f of shardFiles) console.log(`  - ${f}`);

  execFileSync(process.execPath, [vitestBin, "run", "--config", "vitest.live.config.ts", ...shardFiles], {
    cwd: desktopDir,
    stdio: "inherit",
  });
}
