# @omp-ui/firefox-companion

Firefox MV2 WebExtension (`firefox-companion@lankford.ai`) for omp-ui Firefox Companion.

## Reproducible Build (Mozilla Add-ons Review)

Requirements:
- Node.js 22+
- npm 10+

From the repository root:

```bash
npm ci
npm run build -w @omp-ui/firefox-companion
npm run lint:extension -w @omp-ui/firefox-companion
```

The built, self-contained extension lives in `packages/firefox-companion/dist/`.
All entrypoints (`background.js`, `content.js`, `popup.js`, `options.js`) are bundled
independently with esbuild as browser IIFEs with no minification, no dynamic imports,
no remote code, and no `eval`.

To create an unsigned review archive from `dist/` only:

```bash
npx --workspace @omp-ui/firefox-companion web-ext build --source-dir dist --artifacts-dir web-ext-artifacts --overwrite-dest
```
