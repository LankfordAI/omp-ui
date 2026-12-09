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

const SPEC_SECTION_KEYS = ["artifacts", "cards", "examples", "forms", "functions"];
const CORE_PROMPT_MAX_CHARS = 28_000;

const EXTERNAL_IMAGE_POLICY_NOTE =
  "- External http(s) image URLs are blocked in omp-ui; only inline data:image/* or blob: URIs are rendered (otherwise prefer Icon, charts, or tinted ContextCardItems).";

const MANAGED_OPENUI_ARTIFACT_SECTION = `## Managed OpenUI Artifacts (Artifacts Library & Scheduled Refreshes)

When authoring a persistent/refreshable OpenUI artifact for the user's Artifacts library via \`omp-ui_render_ui\`:
- Pass \`artifact: { protocolVersion: 1, stateSchema, initialState, datasets, basedOn?: { referenceId } }\` alongside \`title\` and \`ui\`.
- Declare refreshable datasets in \`artifact.datasets\` and read them in OpenUI Lang using \`Query("<datasetId>", {}, defaultValue)\` (for example: \`rows = Query("metrics", {}, [])\`).
- Only declared dataset IDs may be queried; live mutations are not supported.
- Reactive \`$state\` variables (for example \`$filter = "all"\`) automatically persist to \`ArtifactDataSnapshot.userState\` under the stripped key name (\`filter\`) when the artifact is kept.
- When revising an existing kept OpenUI artifact, pass \`artifact.basedOn: { referenceId }\` and preserve \`protocolVersion\`, \`stateSchema\`, and \`datasets\` IDs/schemas to remain revision-compatible.`;

const FORM_RULE_RE =
  /^For forms,|^Never nest Form inside Form\.|^Every Form MUST|^Prefer structured inputs|^Validation rules \(|^Form inputs work ONLY/;
const CARD_RULE_RE =
  /^Card blocks \(|^The card-block action is BLOCK-LEVEL|^Card items have NO per-item action|^Text, BoldText, IconText|^EntityList size "small" is reserved for CompositeCardItem/;

function replaceExternalImagePolicyNote(text) {
  // Upstream openuiChatLibrary's Layout componentGroup bakes an external-image
  // note directly into library.prompt(); replace it with omp-ui's egress policy.
  return text.replace(/^- Use real, publicly accessible image URLs[^\n]*$/m, EXTERNAL_IMAGE_POLICY_NOTE);
}

function formatSig(comp) {
  return comp.description ? `${comp.signature} — ${comp.description}` : comp.signature;
}

function renderComponentGroupSection({
  heading,
  group,
  components,
  rules,
  example,
  exampleNote,
  extraRules = [],
}) {
  const lines = [
    `## ${heading}`,
    "",
    "Arguments are positional; `?` marks optional arguments. Sub-components can be inline or referenced; prefer references for better streaming.",
    "",
  ];
  for (const name of group.components) {
    const comp = components[name];
    if (!comp) {
      throw new Error(`Component "${name}" listed in group "${group.name}" is missing from library spec.`);
    }
    lines.push(formatSig(comp));
  }
  const allRules = [...(group.notes ?? []), ...rules, ...extraRules];
  if (allRules.length > 0) {
    lines.push("", "### Rules", "");
    for (const rule of allRules) {
      const trimmed = rule.trim();
      lines.push(trimmed.startsWith("- ") ? trimmed : `- ${trimmed}`);
    }
  }
  lines.push("", "## Example", "");
  if (exampleNote) {
    lines.push(exampleNote, "");
  }
  lines.push(example.trim());
  return lines.join("\n");
}

function renderSectionIndex(cardsGroup, formsGroup) {
  return [
    "",
    "## Additional Sections (Read On Demand)",
    "",
    "Before using components or features below, read the matching section URI once for exact positional signatures, rules, and examples:",
    `- \`omp-ui://openui/spec/cards\` — Card blocks & inline building blocks: ${cardsGroup.components.join(", ")}`,
    `- \`omp-ui://openui/spec/forms\` — Forms & inputs: ${formsGroup.components.join(", ")}`,
    "- `omp-ui://openui/spec/functions` — Data functions (`@Count`, `@First`, `@Last`, `@Sum`, `@Avg`, `@Min`, `@Max`, `@Sort`, `@Filter`, `@Round`, `@Abs`, `@Floor`, `@Ceil`, `@Each`) for `$state` and `Query()` cards",
    '- `omp-ui://openui/spec/artifacts` — Managed OpenUI Artifacts (`artifact` envelope, `Query("<datasetId>", {}, default)`, persistent `$state`, revisions)',
    "- `omp-ui://openui/spec/examples` — Complete multi-section informational and analytics dashboard examples",
  ].join("\n");
}

function extractBuiltinFunctionsSection(generateSystemPrompt, root) {
  const rendered = generateSystemPrompt({
    library: { root, components: {}, componentGroups: [] },
    promptOptions: {
      preamble: "",
      toolCalls: false,
      bindings: true,
      builtinFunctions: true,
      examples: [],
      additionalRules: [],
    },
  });
  const startMarker = "## Built-in Functions";
  const endMarker = "\n\n## Hoisting";
  const start = rendered.indexOf(startMarker);
  const end = start === -1 ? -1 : rendered.indexOf(endMarker, start);
  if (start === -1 || end === -1) {
    throw new Error("Could not extract ## Built-in Functions section from @openuidev/lang-core.");
  }
  const section = rendered.slice(start, end).trim();
  if (!section.includes("@Count") || !section.includes("@Each")) {
    throw new Error("Extracted Built-in Functions section is missing expected functions (@Count, @Each).");
  }
  return section;
}

function buildSplitSpec({ root, schema, libSpec, promptOpts, generateSystemPrompt }) {
  const groups = libSpec.componentGroups ?? [];
  const cardsGroup = groups.find((group) => group.name === "Cards");
  const formsGroup = groups.find((group) => group.name === "Forms");
  if (!cardsGroup || !Array.isArray(cardsGroup.components) || cardsGroup.components.length === 0) {
    throw new Error('Expected non-empty "Cards" componentGroup in ompUiOpenUiLibrary.');
  }
  if (!formsGroup || !Array.isArray(formsGroup.components) || formsGroup.components.length === 0) {
    throw new Error('Expected non-empty "Forms" componentGroup in ompUiOpenUiLibrary.');
  }

  const formRules = [];
  const cardRules = [];
  const coreRules = [];
  for (const rule of promptOpts.additionalRules ?? []) {
    if (FORM_RULE_RE.test(rule)) {
      formRules.push(rule);
    } else if (CARD_RULE_RE.test(rule)) {
      cardRules.push(rule);
    } else {
      coreRules.push(rule);
    }
  }
  if (formRules.length === 0) {
    throw new Error("Expected at least one form-specific rule when partitioning additionalRules.");
  }
  if (cardRules.length === 0) {
    throw new Error("Expected at least one card-specific rule when partitioning additionalRules.");
  }

  const examples = promptOpts.examples ?? [];
  const findExample = (prefix) => {
    const matches = examples.filter((ex) => ex.trimStart().startsWith(prefix));
    if (matches.length !== 1) {
      throw new Error(`Expected exactly 1 example starting with ${JSON.stringify(prefix)}, found ${matches.length}.`);
    }
    return matches[0];
  };
  const example1 = findExample("Example 1 —");
  const example2 = findExample("Example 2 —");
  const example3 = findExample("Example 3 —");
  const example4 = findExample("Example 4 —");
  const example5 = findExample("Example 5 —");
  if (examples.length !== 5) {
    throw new Error(`Expected exactly 5 prompt examples so none are orphaned, found ${examples.length}.`);
  }

  const excludedFromCore = new Set([...cardsGroup.components, ...formsGroup.components]);
  const coreComponents = Object.fromEntries(
    Object.entries(libSpec.components).filter(([name]) => !excludedFromCore.has(name)),
  );
  const coreGroups = groups.filter((group) => group.name !== "Cards" && group.name !== "Forms");

  const rawCorePrompt = generateSystemPrompt({
    library: {
      ...libSpec,
      components: coreComponents,
      componentGroups: coreGroups,
    },
    promptOptions: {
      ...promptOpts,
      builtinFunctions: false,
      examples: [example5],
      additionalRules: coreRules,
    },
  });
  const corePrompt =
    replaceExternalImagePolicyNote(rawCorePrompt).trimEnd() + "\n" + renderSectionIndex(cardsGroup, formsGroup);

  const sections = {
    artifacts: MANAGED_OPENUI_ARTIFACT_SECTION.trim(),
    cards: replaceExternalImagePolicyNote(
      renderComponentGroupSection({
        heading: "Cards",
        group: cardsGroup,
        components: libSpec.components,
        rules: cardRules,
        extraRules: [EXTERNAL_IMAGE_POLICY_NOTE],
        example: example4,
      }),
    ),
    examples: `## Additional Examples\n\n${example1.trim()}\n\n${example2.trim()}`,
    forms: replaceExternalImagePolicyNote(
      renderComponentGroupSection({
        heading: "Forms",
        group: formsGroup,
        components: libSpec.components,
        rules: formRules,
        example: example3,
        exampleNote:
          "Note: The inspiration cards above the form below use `VisualCardBlock`/`VisualCardItem` (see `omp-ui://openui/spec/cards` for card-block signatures). When you have no inline images, start directly with the form or use core `CardHeader`/`Callout`.",
      }),
    ),
    functions: extractBuiltinFunctionsSection(generateSystemPrompt, root),
  };

  const componentSections = {};
  for (const name of cardsGroup.components) {
    componentSections[name] = "cards";
  }
  for (const name of formsGroup.components) {
    componentSections[name] = "forms";
  }

  return {
    root,
    schema,
    prompt: corePrompt,
    sections,
    componentSections,
  };
}

async function extractSpec() {
  const result = await build({
    stdin: {
      contents: `
        import { generateSystemPrompt } from "@openuidev/lang-core";
        import { ompUiOpenUiLibrary, ompUiOpenUiPromptOptions } from ${JSON.stringify(libraryEntry)};
        export const extracted = {
          root: ompUiOpenUiLibrary.root,
          schema: ompUiOpenUiLibrary.toJSONSchema(),
          libSpec: ompUiOpenUiLibrary.toSpec(),
          promptOpts: ompUiOpenUiPromptOptions,
          generateSystemPrompt,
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
          // because spec extraction only calls .toJSONSchema(), .toSpec(), and generateSystemPrompt() — never renders.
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
  return buildSplitSpec(mod.exports.extracted);
}

function validateDocumentText(label, text) {
  if (typeof text !== "string" || text.trim().length === 0) {
    throw new Error(`Extracted OpenUI ${label} is empty.`);
  }
  if (/\bMutation\s*\(/.test(text)) {
    throw new Error(`Extracted OpenUI ${label} must not contain Mutation(...) instructions.`);
  }
  const leakedImageUrls = text.match(IMAGE_URL_RE);
  if (leakedImageUrls && leakedImageUrls.length > 0) {
    throw new Error(
      `Extracted OpenUI ${label} contains external image URLs: ${leakedImageUrls.slice(0, 3).join(", ")}`,
    );
  }
  const policyContradiction = text.match(CONTRADICTORY_IMAGE_POLICY_RE);
  if (policyContradiction) {
    throw new Error(
      `Extracted OpenUI ${label} contradicts external-image egress policy: ${policyContradiction[0]}`,
    );
  }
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

  validateDocumentText("core prompt", spec.prompt);
  if (spec.prompt.length >= CORE_PROMPT_MAX_CHARS) {
    throw new Error(
      `Core OpenUI prompt exceeded compact budget: ${spec.prompt.length} chars (limit < ${CORE_PROMPT_MAX_CHARS}).`,
    );
  }
  for (const forbidden of ["### Cards\n", "### Forms\n", "## Built-in Functions\n", "## Managed OpenUI Artifacts"]) {
    if (spec.prompt.includes(forbidden)) {
      throw new Error(`Core OpenUI prompt must not inline extracted section header ${JSON.stringify(forbidden)}.`);
    }
  }

  if (!spec.sections || typeof spec.sections !== "object") {
    throw new Error("Extracted OpenUI spec is missing sections.");
  }
  const sectionKeys = Object.keys(spec.sections).sort();
  if (JSON.stringify(sectionKeys) !== JSON.stringify(SPEC_SECTION_KEYS)) {
    throw new Error(
      `Expected sections keys ${JSON.stringify(SPEC_SECTION_KEYS)}, got ${JSON.stringify(sectionKeys)}.`,
    );
  }
  for (const slug of SPEC_SECTION_KEYS) {
    validateDocumentText(`section "${slug}"`, spec.sections[slug]);
    const uri = `omp-ui://openui/spec/${slug}`;
    if (!spec.prompt.includes(uri)) {
      throw new Error(`Core OpenUI prompt must reference section URI ${uri}.`);
    }
  }

  if (!spec.componentSections || typeof spec.componentSections !== "object") {
    throw new Error("Extracted OpenUI spec is missing componentSections.");
  }
  const mappedEntries = Object.entries(spec.componentSections);
  if (mappedEntries.length === 0) {
    throw new Error("Extracted OpenUI componentSections map is empty.");
  }
  let cardsCount = 0;
  let formsCount = 0;
  for (const [component, section] of mappedEntries) {
    if (!(component in defs)) {
      throw new Error(`componentSections references unknown schema component "${component}".`);
    }
    if (section === "cards") cardsCount += 1;
    else if (section === "forms") formsCount += 1;
    else {
      throw new Error(`componentSections maps "${component}" to unexpected section "${section}".`);
    }
  }
  if (cardsCount === 0 || formsCount === 0) {
    throw new Error(
      `Expected non-empty cards and forms entries in componentSections (got cards=${cardsCount}, forms=${formsCount}).`,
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
