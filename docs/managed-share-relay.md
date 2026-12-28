# Self-Hosted Managed HTTPS Relay (`@omp-ui/relay`)

`@omp-ui/relay` is a lightweight, zero-Electron HTTPS guest relay for Native Multiplayer (#1935).
Your desktop host connects outbound over WSS (`/_relay/connect`) to the relay, and external
guests connect to the relay over HTTPS/WSS. Only allowlisted Native Multiplayer guest routes
are tunneled — owner sign-in, MCP, webhooks, and Fleet pairing are never exposed.

## 1. Mint a host token

```bash
node --experimental-strip-types packages/relay/src/cli.ts mint-token
```

Keep the `ompui_rly_...` token for omp-ui's **Self-hosted relay** settings, and pass only the
**SHA-256 hash** to the relay server.

## 2. Single-host mode (default — no wildcard TLS needed)

### Behind Caddy (recommended)

```caddyfile
share.example.com {
    reverse_proxy 127.0.0.1:8443
}
```

Run the relay bound to loopback with `--trust-proxy`:

```bash
OMP_UI_RELAY_PUBLIC_URL=https://share.example.com \
OMP_UI_RELAY_TOKEN_HASH=<sha256-hex> \
OMP_UI_RELAY_TRUST_PROXY=1 \
node --experimental-strip-types packages/relay/src/cli.ts serve --bind 127.0.0.1 --port 8443
```

### Direct TLS

```bash
node --experimental-strip-types packages/relay/src/cli.ts serve \
  --routing-mode single-host \
  --public-url https://share.example.com \
  --token-hash <sha256-hex> \
  --tls-cert /etc/letsencrypt/live/share.example.com/fullchain.pem \
  --tls-key /etc/letsencrypt/live/share.example.com/privkey.pem \
  --port 443
```

## 3. Wildcard subdomain mode (optional multi-host team relay)

Create `hosts.json`:

```json
[
  { "slug": "alice", "tokenHash": "<alice-sha256-hex>" },
  { "slug": "bob", "tokenHash": "<bob-sha256-hex>" }
]
```

Run with `--routing-mode subdomain`:

```bash
node --experimental-strip-types packages/relay/src/cli.ts serve \
  --routing-mode subdomain \
  --base-domain share.example.com \
  --hosts-file /etc/omp-ui-relay/hosts.json \
  --trust-proxy \
  --bind 127.0.0.1 \
  --port 8443
```

Each host enters `https://share.example.com`, selects **Subdomain**, enters their slug
(e.g. `alice`), and pastes their `ompui_rly_...` token.
