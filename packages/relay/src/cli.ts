#!/usr/bin/env node
import * as fs from "node:fs";
import { startShareRelayServer, type RelaySubdomainHostEntry } from "./index.ts";
import { mintRelayToken } from "./protocol.ts";

function readFlag(args: string[], name: string): string | undefined {
  const idx = args.indexOf(name);
  if (idx === -1 || idx + 1 >= args.length) return undefined;
  return args[idx + 1];
}

function hasFlag(args: string[], name: string): boolean {
  return args.includes(name);
}

async function main(): Promise<void> {
  const [, , cmd, ...rest] = process.argv;

  if (cmd === "mint-token") {
    const { token, sha256Hex } = mintRelayToken();
    process.stdout.write(`Token (paste into omp-ui once — never stored in relay config):\n${token}\n\n`);
    process.stdout.write(`SHA-256 hash (pass via --token-hash or OMP_UI_RELAY_TOKEN_HASH):\n${sha256Hex}\n`);
    return;
  }

  if (cmd === "serve" || cmd === undefined) {
    const args = cmd === "serve" ? rest : [cmd, ...rest].filter((x): x is string => x !== undefined);
    const routingMode = (readFlag(args, "--routing-mode") ?? process.env.OMP_UI_RELAY_ROUTING_MODE ?? "single-host") as
      | "single-host"
      | "subdomain";
    const bind = readFlag(args, "--bind") ?? process.env.OMP_UI_RELAY_BIND;
    const port = Number(readFlag(args, "--port") ?? process.env.OMP_UI_RELAY_PORT ?? "8443");
    const publicUrl = readFlag(args, "--public-url") ?? process.env.OMP_UI_RELAY_PUBLIC_URL;
    const tokenHash = readFlag(args, "--token-hash") ?? process.env.OMP_UI_RELAY_TOKEN_HASH;
    const baseDomain = readFlag(args, "--base-domain") ?? process.env.OMP_UI_RELAY_BASE_DOMAIN;
    const hostsFile = readFlag(args, "--hosts-file") ?? process.env.OMP_UI_RELAY_HOSTS_FILE;
    const tlsCert = readFlag(args, "--tls-cert") ?? process.env.OMP_UI_RELAY_TLS_CERT;
    const tlsKey = readFlag(args, "--tls-key") ?? process.env.OMP_UI_RELAY_TLS_KEY;
    const trustProxy = hasFlag(args, "--trust-proxy") || process.env.OMP_UI_RELAY_TRUST_PROXY === "1";

    let hosts: RelaySubdomainHostEntry[] | undefined;
    if (routingMode === "subdomain") {
      if (!hostsFile) {
        throw new Error("--hosts-file is required in subdomain mode");
      }
      hosts = JSON.parse(fs.readFileSync(hostsFile, "utf8")) as RelaySubdomainHostEntry[];
    }

    const tls =
      tlsCert && tlsKey
        ? { cert: fs.readFileSync(tlsCert), key: fs.readFileSync(tlsKey) }
        : undefined;

    const handle = await startShareRelayServer({
      bind,
      port,
      routingMode,
      publicUrl,
      tokenHash,
      baseDomain,
      hosts,
      tls,
      trustProxy,
    });

    process.stderr.write(`omp-ui-relay listening on port ${handle.port} (${routingMode})\n`);
    const shutdown = (): void => {
      void handle.close().finally(() => process.exit(0));
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
    return;
  }

  process.stderr.write("Usage:\n  omp-ui-relay mint-token\n  omp-ui-relay serve [options]\n");
  process.exit(1);
}

main().catch((err) => {
  process.stderr.write(`omp-ui-relay error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
