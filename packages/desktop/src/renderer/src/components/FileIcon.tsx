import { cn } from "../lib/cn";
import { useTheme } from "../lib/themes";
import { ICON_STROKE } from "./ui";

import astroDark from "../assets/file-icons/astro-icon-dark.svg";
import astroLight from "../assets/file-icons/astro-icon-light.svg";
import bashDark from "../assets/file-icons/bash_dark.svg";
import bashLight from "../assets/file-icons/bash.svg";
import cIcon from "../assets/file-icons/c.svg";
import cppIcon from "../assets/file-icons/c-plusplus.svg";
import csharpIcon from "../assets/file-icons/csharp.svg";
import cssIcon from "../assets/file-icons/css.svg";
import dockerIcon from "../assets/file-icons/docker.svg";
import eslintDark from "../assets/file-icons/eslint-icon-dark.svg";
import eslintLight from "../assets/file-icons/eslint-icon-light.svg";
import gitIcon from "../assets/file-icons/git.svg";
import goDark from "../assets/file-icons/golang_dark.svg";
import goLight from "../assets/file-icons/golang.svg";
import graphqlIcon from "../assets/file-icons/graphql.svg";
import html5Icon from "../assets/file-icons/html5.svg";
import javaIcon from "../assets/file-icons/java.svg";
import javascriptIcon from "../assets/file-icons/javascript.svg";
import jsonIcon from "../assets/file-icons/json.svg";
import kotlinIcon from "../assets/file-icons/kotlin.svg";
import luaIcon from "../assets/file-icons/lua.svg";
import markdownDark from "../assets/file-icons/markdown-dark.svg";
import markdownLight from "../assets/file-icons/markdown-light.svg";
import npmIcon from "../assets/file-icons/npm.svg";
import phpDark from "../assets/file-icons/php_dark.svg";
import phpLight from "../assets/file-icons/php.svg";
import postcssIcon from "../assets/file-icons/postcss.svg";
import postgresqlIcon from "../assets/file-icons/postgresql.svg";
import powershellIcon from "../assets/file-icons/powershell.svg";
import prettierDark from "../assets/file-icons/prettier-icon-dark.svg";
import prettierLight from "../assets/file-icons/prettier-icon-light.svg";
import prismaDark from "../assets/file-icons/prisma_dark.svg";
import prismaLight from "../assets/file-icons/prisma.svg";
import pythonIcon from "../assets/file-icons/python.svg";
import reactDark from "../assets/file-icons/react_dark.svg";
import reactLight from "../assets/file-icons/react_light.svg";
import rubyIcon from "../assets/file-icons/ruby.svg";
import rustDark from "../assets/file-icons/rust_dark.svg";
import rustLight from "../assets/file-icons/rust.svg";
import sassIcon from "../assets/file-icons/sass.svg";
import sqliteIcon from "../assets/file-icons/sqlite.svg";
import svelteIcon from "../assets/file-icons/svelte.svg";
import svgIcon from "../assets/file-icons/svg.svg";
import swiftIcon from "../assets/file-icons/swift.svg";
import tailwindIcon from "../assets/file-icons/tailwindcss.svg";
import terraformIcon from "../assets/file-icons/terraform.svg";
import typescriptIcon from "../assets/file-icons/typescript.svg";
import viteIcon from "../assets/file-icons/vite.svg";
import vitestIcon from "../assets/file-icons/vitest.svg";
import vueIcon from "../assets/file-icons/vue.svg";
import zigIcon from "../assets/file-icons/zig.svg";

type IconSpec = string | { light: string; dark: string };

const REACT: IconSpec = { light: reactLight, dark: reactDark };
const RUST: IconSpec = { light: rustLight, dark: rustDark };
const GO: IconSpec = { light: goLight, dark: goDark };
const BASH: IconSpec = { light: bashLight, dark: bashDark };
const MARKDOWN: IconSpec = { light: markdownLight, dark: markdownDark };
const PHP: IconSpec = { light: phpLight, dark: phpDark };
const ASTRO: IconSpec = { light: astroLight, dark: astroDark };
const PRISMA: IconSpec = { light: prismaLight, dark: prismaDark };
const ESLINT: IconSpec = { light: eslintLight, dark: eslintDark };
const PRETTIER: IconSpec = { light: prettierLight, dark: prettierDark };

const BY_BASENAME: Record<string, IconSpec> = {
  "package.json": npmIcon,
  "package-lock.json": npmIcon,
  ".npmrc": npmIcon,
  "dockerfile": dockerIcon,
  ".dockerignore": dockerIcon,
  ".gitignore": gitIcon,
  ".gitattributes": gitIcon,
  ".gitmodules": gitIcon,
  ".terraformrc": terraformIcon,
  "terraform.rc": terraformIcon,
  ".terraformignore": terraformIcon,
  ".terraform.lock.hcl": terraformIcon,
  ".terraform-version": terraformIcon,
};

const BY_COMPOUND_SUFFIX: readonly (readonly [string, IconSpec])[] = [
  [".tf.json", terraformIcon],
  [".tfvars.json", terraformIcon],
  [".tftest.json", terraformIcon],
  [".tfmock.json", terraformIcon],
  [".tfstate.backup", terraformIcon],
];

const BY_EXTENSION: Record<string, IconSpec> = {
  tsx: REACT,
  jsx: REACT,
  ts: typescriptIcon,
  mts: typescriptIcon,
  cts: typescriptIcon,
  js: javascriptIcon,
  mjs: javascriptIcon,
  cjs: javascriptIcon,
  json: jsonIcon,
  jsonc: jsonIcon,
  json5: jsonIcon,
  html: html5Icon,
  htm: html5Icon,
  css: cssIcon,
  scss: sassIcon,
  sass: sassIcon,
  py: pythonIcon,
  pyi: pythonIcon,
  rs: RUST,
  go: GO,
  kt: kotlinIcon,
  kts: kotlinIcon,
  java: javaIcon,
  swift: swiftIcon,
  c: cIcon,
  h: cIcon,
  cpp: cppIcon,
  cc: cppIcon,
  cxx: cppIcon,
  hpp: cppIcon,
  hxx: cppIcon,
  cs: csharpIcon,
  rb: rubyIcon,
  php: PHP,
  sh: BASH,
  bash: BASH,
  zsh: BASH,
  ps1: powershellIcon,
  psm1: powershellIcon,
  md: MARKDOWN,
  mdx: MARKDOWN,
  vue: vueIcon,
  svelte: svelteIcon,
  astro: ASTRO,
  graphql: graphqlIcon,
  gql: graphqlIcon,
  prisma: PRISMA,
  sqlite: sqliteIcon,
  sqlite3: sqliteIcon,
  db: sqliteIcon,
  sql: postgresqlIcon,
  svg: svgIcon,
  lua: luaIcon,
  zig: zigIcon,
  tf: terraformIcon,
  tfvars: terraformIcon,
  tftpl: terraformIcon,
  tfstate: terraformIcon,
  tfplan: terraformIcon,
  hcl: terraformIcon,
};

/** Resolves a file path to a bundled svgl.app asset URL, or null when no language icon matches. */
export function resolveFileIconUrl(filePath: string | undefined, dark: boolean): string | null {
  if (!filePath) return null;
  const clean = filePath.replace(/#\d+$/, "").replace(/[\\/]+$/, "");
  const base = (clean.split(/[\\/]/).pop() ?? "").toLowerCase();
  if (!base) return null;

  let spec: IconSpec | undefined = BY_BASENAME[base];
  if (spec === undefined) {
    if (base.startsWith("dockerfile.") || base.startsWith("docker-compose.") || base.startsWith("compose.")) {
      spec = dockerIcon;
    } else if (base.startsWith("vitest.config.")) {
      spec = vitestIcon;
    } else if (base.startsWith("vite.config.") || base.startsWith("electron.vite.config.")) {
      spec = viteIcon;
    } else if (base.startsWith("eslint.config.") || base.startsWith(".eslintrc")) {
      spec = ESLINT;
    } else if (base.startsWith("prettier.config.") || base.startsWith(".prettierrc")) {
      spec = PRETTIER;
    } else if (base.startsWith("tailwind.config.")) {
      spec = tailwindIcon;
    } else if (base.startsWith("postcss.config.")) {
      spec = postcssIcon;
    } else {
      for (const [suffix, icon] of BY_COMPOUND_SUFFIX) {
        if (base.length > suffix.length && base.endsWith(suffix)) {
          spec = icon;
          break;
        }
      }
      if (spec === undefined) {
        const dot = base.lastIndexOf(".");
        if (dot > 0 && dot < base.length - 1) {
          spec = BY_EXTENSION[base.slice(dot + 1)];
        }
      }
    }
  }
  if (spec === undefined) return null;
  return typeof spec === "string" ? spec : dark ? spec.dark : spec.light;
}

/** Language / file-type icon sourced from svgl.app, with a monochrome fallback glyph. */
export function FileIcon({
  path,
  className,
}: {
  path: string | undefined;
  className?: string;
}) {
  const { dark } = useTheme();
  const url = resolveFileIconUrl(path, dark);
  if (url !== null) {
    return (
      <img
        src={url}
        alt=""
        aria-hidden
        draggable={false}
        className={cn("size-3.5 shrink-0 object-contain", className)}
      />
    );
  }
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden
      className={cn("size-3.5 shrink-0 text-ink-faint", className)}
      {...ICON_STROKE}
    >
      <path d="M4 2.2h5.2l3.3 3.3v8.3a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V3.2a1 1 0 0 1 1-1z" />
      <path d="M9.2 2.2v3.3h3.3" />
    </svg>
  );
}
