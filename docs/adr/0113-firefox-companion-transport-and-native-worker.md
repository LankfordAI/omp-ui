# ADR-0113: Firefox Companion transport and isolated native add-on worker

- **Status**: Accepted
- **Date**: 2026-12-20
- **Issue**: #1862 (companion to #1859)
- **Related**: ADR-0029 (Browser pane), ADR-0086, ADR-0105 (ephemeral session secrets)

## Context

Users often keep authenticated work and personal sessions open in their real
Firefox profiles, containers, and browser add-ons. The embedded Chromium
Browser Pane (ADR-0029) cannot reuse those profiles or extensions without
re-authenticating. Remote debugging flags (`--remote-debugging-port`), BiDi,
Marionette, or profile copying alter normal Firefox chrome, expose automation
banners, or risk corrupting live profile state.

## Decision

1. **Authenticated loopback WebSocket transport (`127.0.0.1` only)**:
   Desktop main hosts a dedicated `ws` upgrade server bound exclusively to
   `127.0.0.1` at `/firefox/v1`, accepting only `moz-extension://<uuid>`
   origins. Pairing uses a single-use, 2-minute invitation secret with
   HKDF-SHA-256 direction-separated keys, AES-256-GCM 96-bit monotonic
   sequence envelopes, and mutual verification hex confirmation before
   provisioning a permanent pairing secret. Desktop persists secrets via
   `electronKeyCipher()` in `firefox-companion.json` (with explicit
   in-memory-only fallback when OS keyring encryption is unavailable); the
   extension stores a nonextractable Web Crypto key in extension-origin
   IndexedDB.

2. **Signed MV2 WebExtension (`@omp-ui/firefox-companion`)**:
   One extension (`firefox-companion@lankford.ai`, minimum Firefox 140,
   `incognito: not_allowed`) owns tab discovery, isolated-world DOM
   snapshots/actions, same-container background tab creation, and
   `tabs.captureTab` previews.

3. **Isolated native accessibility worker (`firefox-native-worker`)**:
   Firefox forbids content scripts in other extensions' popups and privileged
   browser UI. Explicitly opted-in toolbar add-on UI is handled by a separate
   Electron `utilityProcess` (`firefox-native-worker.js`) that loads pinned
   `@crowecawcaw/xa11y@0.17.0` with a minimal environment and a 3-second call
   bound. Stop terminates the worker immediately without waiting on OS
   accessibility providers.

4. **Local desktop owner only**:
   `window.ompFirefox` and `firefox:frame` are exposed only to the desktop
   app's root main frame — never on web, Android, joined remote instances,
   Host Lite, PTY, Routines, or delegated sessions.

## Consequences

- Normal web automation stays in the background without focus stealing,
  automation banners, or browser restarts.
- Missing native accessibility prerequisites never break the web path.
- Real Firefox and packaged proof remain required per platform before
  claiming native add-on support on that OS/desktop combination.
