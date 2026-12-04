// Host-side OpenUI Lang 1.0 spec and validator (issue #1584, ADR-0106).
// Pure Node/TS with zero Electron or React imports (ADR-0002) so desktop main
// and host-lite share the exact same validation and spec document.

import {
  createParser,
  type LibraryJSONSchema,
  type OpenUIError,
  type ParseResult,
  type Parser,
  type ValidationError,
} from "@openuidev/lang-core";
import openUiSpecRaw from "./openui-spec.generated.json";
import { OPENUI_SPEC_URI } from "./openui-contract";

export * from "./openui-contract";

interface OpenUiGeneratedSpec {
  root: string;
  schema: LibraryJSONSchema;
  prompt: string;
}

const openUiSpec = openUiSpecRaw as unknown as OpenUiGeneratedSpec;

export interface OpenUiValidationOk {
  ok: true;
  statementCount: number;
  warnings: OpenUIError[];
}

export interface OpenUiValidationFailure {
  ok: false;
  errors: OpenUIError[];
  reason: string;
}

export type OpenUiValidationResult = OpenUiValidationOk | OpenUiValidationFailure;

let cachedParser: Parser | null = null;

function defaultParser(): Parser {
  if (cachedParser === null) {
    cachedParser = createParser(openUiSpec.schema, openUiSpec.root);
  }
  return cachedParser;
}

/** Returns the generated hardened OpenUI Lang 1.0 component spec & prompt guide. */
export function openUiSpecDocument(): string {
  return openUiSpec.prompt;
}

function toOpenUiError(error: ValidationError): OpenUIError {
  return {
    source: "parser",
    code: error.code,
    message: error.message,
    ...(error.component ? { component: error.component } : {}),
    ...(error.path ? { path: error.path } : {}),
    ...(error.statementId ? { statementId: error.statementId } : {}),
    ...(error.severity ? { severity: error.severity } : {}),
  };
}

function formatOpenUiError(error: OpenUIError): string {
  const target = [error.statementId, error.component].filter(Boolean).join("/");
  const head = target ? `[${error.code} ${target}]` : `[${error.code}]`;
  return error.hint ? `${head} ${error.message} (hint: ${error.hint})` : `${head} ${error.message}`;
}

const MAX_FORMATTED_ERRORS = 10;
const SPEC_GUIDANCE = `Read ${OPENUI_SPEC_URI} for exact component signatures and positional argument order.`;

/** Validates an OpenUI Lang 1.0 program using an explicit parser instance. */
export function validateOpenUiProgramWithParser(
  ui: string,
  parser: Parser,
): OpenUiValidationResult {
  let parsed: ParseResult;
  try {
    parsed = parser.parse(ui);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    const synthetic: OpenUIError = {
      source: "parser",
      code: "parse-exception",
      message: detail || "Parser threw on input",
    };
    return {
      ok: false,
      errors: [synthetic],
      reason: `Invalid OpenUI Lang program: ${formatOpenUiError(synthetic)}. ${SPEC_GUIDANCE}`,
    };
  }

  if (parsed.queryStatements.length > 0 || parsed.mutationStatements.length > 0) {
    const reason =
      "Query() and Mutation() live tool calls are not supported in omp-ui_render_ui; inline your data directly in OpenUI Lang statements.";
    const errors: OpenUIError[] = [
      ...parsed.queryStatements.map((q) => ({
        source: "query" as const,
        code: "tool-error" as const,
        statementId: q.statementId,
        component: "Query",
        message: reason,
      })),
      ...parsed.mutationStatements.map((m) => ({
        source: "mutation" as const,
        code: "tool-error" as const,
        statementId: m.statementId,
        component: "Mutation",
        message: reason,
      })),
    ];
    return { ok: false, errors, reason };
  }

  const fatalErrors: OpenUIError[] = [];
  const warnings: OpenUIError[] = [];
  for (const rawError of parsed.meta.errors) {
    const error = toOpenUiError(rawError);
    if (error.severity === "warning") warnings.push(error);
    else fatalErrors.push(error);
  }

  if (parsed.root === null && fatalErrors.length === 0) {
    fatalErrors.push({
      source: "parser",
      code: "no-root",
      message: "Program produced no root element; define root = Card([...]) as the first statement.",
    });
  }

  if (fatalErrors.length > 0) {
    const lines = fatalErrors.slice(0, MAX_FORMATTED_ERRORS).map(formatOpenUiError);
    const extra =
      fatalErrors.length > MAX_FORMATTED_ERRORS
        ? ` (+${fatalErrors.length - MAX_FORMATTED_ERRORS} more)`
        : "";
    const reason = `Invalid OpenUI Lang program: ${lines.join("; ")}${extra}. ${SPEC_GUIDANCE}`;
    return { ok: false, errors: fatalErrors, reason };
  }

  return {
    ok: true,
    statementCount: parsed.meta.statementCount,
    warnings,
  };
}

/** Validates an OpenUI Lang 1.0 program against the checked-in omp-ui component spec. */
export function validateOpenUiProgram(ui: string): OpenUiValidationResult {
  return validateOpenUiProgramWithParser(ui, defaultParser());
}
