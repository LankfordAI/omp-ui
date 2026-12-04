import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, "..");
const repoRoot = path.resolve(desktopDir, "../..");
const libraryEntry = path.resolve(desktopDir, "src/renderer/src/lib/openui-library.tsx");
const outputPath = path.resolve(repoRoot, "packages/core/src/openui-spec.generated.json");

function canonicalize(value, parentKey) {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalize(item));
  }
  if (value !== null && typeof value === "object") {
    const out = {};
    const keys = parentKey === "properties" ? Object.keys(value) : Object.keys(value).sort();
    for (const key of keys) {
      const v = value[key];
      if (v !== undefined) {
        out[key] = canonicalize(v, key);
      }
    }
    return out;
  }
  return value;
}

const IMAGE_URL_RE = /https?:\/\/[^\s"'`)>]+\.(?:png|jpe?g|webp|gif|avif|svg)(?:[?#][^\s"'`)>]*)?/gi;
const CONTRADICTORY_IMAGE_POLICY_RE =
  /picsum\.photos|Use real, publicly accessible image URLs|src must be a real image URL|bgImageSrc must be a real URL|ONLY when you have real URLs/i;

const MANAGED_OPENUI_ARTIFACT_SECTION = `

## Managed OpenUI Artifacts (Artifacts Library & Scheduled Refreshes)

When authoring a persistent/refreshable OpenUI artifact for the user's Artifacts library via \`omp-ui_render_ui\`:
- Pass \`artifact: { protocolVersion: 1, stateSchema, initialState, datasets, basedOn?: { referenceId } }\` alongside \`title\` and \`ui\`.
- Declare refreshable datasets in \`artifact.datasets\` and read them in OpenUI Lang using \`Query("<datasetId>", {}, defaultValue)\` (for example: \`rows = Query("metrics", {}, [])\`).
- Only declared dataset IDs may be queried; live mutations are not supported.
- Reactive \`$state\` variables (for example \`$filter = "all"\`) automatically persist to \`ArtifactDataSnapshot.userState\` under the stripped key name (\`filter\`) when the artifact is kept.
- When revising an existing kept OpenUI artifact, pass \`artifact.basedOn: { referenceId }\` and preserve \`protocolVersion\`, \`stateSchema\`, and \`datasets\` IDs/schemas to remain revision-compatible.
`;

function sanitizeGeneratedPrompt(prompt) {
  // Upstream openuiChatLibrary's Layout componentGroup bakes an external-image
  // note directly into library.prompt(); replace it with omp-ui's egress policy.
  const sanitized = prompt.replace(
    /^- Use real, publicly accessible image URLs[^\n]*$/m,
    "- External http(s) image URLs are blocked in omp-ui; only inline data:image/* or blob: URIs are rendered (otherwise prefer Icon, charts, or tinted ContextCardItems).",
  );
  return sanitized + MANAGED_OPENUI_ARTIFACT_SECTION;
}

async function extractSpec() {
  const result = await build({
    stdin: {
      contents: `
        import { ompUiOpenUiLibrary, ompUiOpenUiPromptOptions } from ${JSON.stringify(libraryEntry)};
        export const spec = {
          root: ompUiOpenUiLibrary.root,
          schema: ompUiOpenUiLibrary.toJSONSchema(),
          prompt: ompUiOpenUiLibrary.prompt(ompUiOpenUiPromptOptions),
        };
      `,
      resolveDir: desktopDir,
      loader: "ts",
    },
    bundle: true,
    write: false,
    platform: "node",
    format: "cjs",
    target: "node22",
    jsx: "automatic",
    external: ["react", "react-dom", "react/jsx-runtime", "lucide-react", "zod", "zod/v4"],
    loader: {
      ".css": "empty",
      ".scss": "empty",
      ".sass": "empty",
      ".svg": "empty",
      ".png": "empty",
      ".jpg": "empty",
      ".webp": "empty",
      ".woff": "empty",
      ".woff2": "empty",
    },
    plugins: [
      {
        name: "stub-renderer-components",
        setup(pluginBuild) {
          // Stub browser-only renderer components (Markdown, ui Modal, MarkdownMachineContext)
          // because spec extraction only calls .toJSONSchema() and .prompt() — never renders.
          pluginBuild.onResolve(
            { filter: /^\.\.\/components\/(Markdown|MarkdownMachineContext|ui)$/ },
            (args) => ({
              path: args.path,
              namespace: "renderer-stub",
            }),
          );
          pluginBuild.onLoad({ filter: /.*/, namespace: "renderer-stub" }, () => ({
            contents: `
              export const Markdown = () => null;
              export const Modal = () => null;
              export const useTabMachine = () => null;
            `,
            loader: "js",
          }));
        },
      },
    ],
  });

  const code = result.outputFiles[0].text;
  const mod = { exports: {} };
  const req = createRequire(import.meta.url);
  const fn = new Function("require", "module", "exports", "__filename", "__dirname", code);
  fn(req, mod, mod.exports, libraryEntry, path.dirname(libraryEntry));
  const spec = mod.exports.spec;
  if (spec && typeof spec.prompt === "string") {
    spec.prompt = sanitizeGeneratedPrompt(spec.prompt);
  }
  return spec;
}

function validateSpec(spec) {
  if (!spec || typeof spec !== "object") {
    throw new Error("Extracted OpenUI spec is not an object.");
  }
  if (spec.root !== "Card") {
    throw new Error(`Expected OpenUI root to be "Card", got ${JSON.stringify(spec.root)}.`);
  }
  if (!spec.schema || typeof spec.schema !== "object") {
    throw new Error("Extracted OpenUI schema is not a valid JSON object.");
  }
  const defs = spec.schema.$defs ?? spec.schema.definitions ?? spec.schema.properties;
  if (!defs || typeof defs !== "object" || Object.keys(defs).length === 0) {
    throw new Error("Extracted OpenUI schema has no component definitions.");
  }
  const colProps = defs.Col?.properties;
  const colKeys = colProps && typeof colProps === "object" ? Object.keys(colProps) : [];
  if (colKeys[0] !== "label" || colKeys[1] !== "data") {
    throw new Error(
      `Expected Col.properties positional order to start with ["label", "data"], got ${JSON.stringify(colKeys)}.`,
    );
  }
  if (typeof spec.prompt !== "string" || spec.prompt.trim().length === 0) {
    throw new Error("Extracted OpenUI prompt is empty.");
  }
  if (/\bMutation\s*\(/.test(spec.prompt)) {
    throw new Error("Extracted OpenUI prompt must not contain Mutation(...) instructions.");
  }
  const leakedImageUrls = spec.prompt.match(IMAGE_URL_RE);
  if (leakedImageUrls && leakedImageUrls.length > 0) {
    throw new Error(
      `Extracted OpenUI prompt contains external image URLs: ${leakedImageUrls.slice(0, 3).join(", ")}`,
    );
  }
  const policyContradiction = spec.prompt.match(CONTRADICTORY_IMAGE_POLICY_RE);
  if (policyContradiction) {
    throw new Error(
      `Extracted OpenUI prompt contradicts external-image egress policy: ${policyContradiction[0]}`,
    );
  }
}

async function main() {
  const checkOnly = process.argv.includes("--check");
  const spec = await extractSpec();
  validateSpec(spec);

  const rendered = `${JSON.stringify(canonicalize(spec), null, 2)}\n`;

  if (checkOnly) {
    const existing = existsSync(outputPath)
      ? readFileSync(outputPath, "utf8").replaceAll("\r\n", "\n")
      : "";
    if (existing !== rendered) {
      process.stderr.write(
        `${outputPath} is out of date. Run: npm run openui:generate --workspace @omp-ui/desktop\n`,
      );
      process.exit(1);
    }
    return;
  }

  writeFileSync(outputPath, rendered, "utf8");
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exit(1);
});
