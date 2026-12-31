// Pure formatter for user-initiated media discovery and job requests (#1991).
// Never interpolates raw user input into executable expressions: every argument
// is JSON-serialized, and the agent invokes eval on the user's Send.

export type MediaRequestOp = "models" | "schema" | "run" | "submit" | "get" | "cancel";

export type MediaRequestParams =
  | {
      op: "models";
      query?: string;
      kind?: string;
      category?: string;
      cursor?: string;
      limit?: number;
    }
  | { op: "schema"; model: string }
  | { op: "run"; model: string; input: Record<string, unknown>; outputPath?: string }
  | { op: "submit"; model: string; input: Record<string, unknown> }
  | { op: "get"; jobId: string; wait: boolean; outputPath?: string }
  | { op: "cancel"; jobId: string };

export const HOSTED_MEDIA_KINDS = ["image", "tts", "stt", "video", "audio", "3d"] as const;

export const MAX_MEDIA_JSON_LINE_BYTES = 64 * 1024;
export const MAX_MEDIA_JSON_ROWS = 200;

const MEDIA_OPS: Readonly<Record<MediaRequestOp, string>> = {
  models: "models",
  schema: "schema",
  run: "run",
  submit: "submit",
  get: "get",
  cancel: "cancel",
};

function encodeObjectArg(input: Record<string, unknown>): string {
  return `JSON.parse(${JSON.stringify(JSON.stringify(input))})`;
}

function buildEmitSnippet(op: MediaRequestOp, modelExpr?: string): string {
  const maxBytes = MAX_MEDIA_JSON_LINE_BYTES;
  const maxRows = MAX_MEDIA_JSON_ROWS;
  const helper = `const __emit = (obj) => {
  const clean = Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined));
  let line = "omp-ui-media:" + JSON.stringify(clean);
  if (line.length > ${maxBytes}) {
    if (Array.isArray(clean.models)) {
      const models = clean.models.slice();
      while (models.length > 0 && ("omp-ui-media:" + JSON.stringify({ ...clean, models })).length > ${maxBytes}) {
        models.pop();
      }
      line = "omp-ui-media:" + JSON.stringify({ ...clean, models });
    } else if (typeof clean.summary === "string") {
      const summary = clean.summary.slice(0, Math.max(0, clean.summary.length - (line.length - ${maxBytes}) - 32));
      line = "omp-ui-media:" + JSON.stringify({ ...clean, summary });
    } else {
      line = "omp-ui-media:" + JSON.stringify({ op: clean.op });
    }
  }
  console.log(line);
};`;
  if (op === "models") {
    return `${helper}
const __models = Array.isArray(__res?.models) ? __res.models.slice(0, ${maxRows}).map((m) => ({ id: m?.id, name: m?.name, kind: m?.kind, category: m?.category })) : [];
__emit({ op: "models", models: __models, nextCursor: typeof __res?.nextCursor === "string" ? __res.nextCursor : undefined });`;
  }
  if (op === "schema") {
    return `${helper}
__emit({
  op: "schema",
  model: ${modelExpr ?? "undefined"},
  required: Array.isArray(__res?.required) ? __res.required.slice(0, ${maxRows}) : undefined,
  requiredAlternatives: Array.isArray(__res?.requiredAlternatives) ? __res.requiredAlternatives.slice(0, ${maxRows}) : undefined,
  summary: typeof __res?.summary === "string" ? __res.summary.slice(0, 4096) : undefined,
});`;
  }
  return `${helper}
__emit({
  op: ${JSON.stringify(op)},
  jobId: typeof __res?.jobId === "string" ? __res.jobId : (typeof __res?.id === "string" ? __res.id : undefined),
  model: typeof __res?.model === "string" ? __res.model : ${modelExpr ?? "undefined"},
  status: typeof __res?.status === "string" ? __res.status : undefined,
  queuePosition: Number.isInteger(__res?.queuePosition) && __res.queuePosition >= 0 ? __res.queuePosition : undefined,
  adjustments: typeof __res?.adjustments === "string" ? __res.adjustments.slice(0, 1024) : undefined,
  provider: typeof __res?.provider === "string" ? __res.provider : undefined,
});`;
}

/** Format a plain, unambiguous draft prompt asking the agent to run one eval media call. */
export function formatMediaRequest(params: MediaRequestParams): string {
  const op = MEDIA_OPS[params.op] as MediaRequestOp;
  const header = `Use \`eval\` (see \`help://eval/media\`) to run this single media operation once. Do not substitute models or retry a submission.`;
  let call: string;
  let modelExpr: string | undefined;
  switch (params.op) {
    case "models": {
      const opts: Record<string, unknown> = {};
      if (params.kind) opts.kind = params.kind;
      if (params.category) opts.category = params.category;
      if (params.cursor) opts.cursor = params.cursor;
      if (typeof params.limit === "number" && Number.isInteger(params.limit)) {
        opts.limit = Math.max(1, Math.min(MAX_MEDIA_JSON_ROWS, params.limit));
      }
      call = `const __res = await media.job.models(${JSON.stringify(params.query ?? "")}, ${encodeObjectArg(opts)});`;
      break;
    }
    case "schema":
      modelExpr = JSON.stringify(params.model);
      call = `const __res = await media.job.schema(${modelExpr});`;
      break;
    case "run": {
      modelExpr = JSON.stringify(params.model);
      const opts: Record<string, unknown> = {};
      if (params.outputPath) opts.outputPath = params.outputPath;
      call =
        Object.keys(opts).length > 0
          ? `const __res = await media.job.run(${modelExpr}, ${encodeObjectArg(params.input)}, ${encodeObjectArg(opts)});`
          : `const __res = await media.job.run(${modelExpr}, ${encodeObjectArg(params.input)});`;
      break;
    }
    case "submit":
      modelExpr = JSON.stringify(params.model);
      call = `const __res = await media.job.submit(${modelExpr}, ${encodeObjectArg(params.input)});`;
      break;
    case "get": {
      const opts: Record<string, unknown> = { wait: params.wait };
      if (params.outputPath) opts.outputPath = params.outputPath;
      call = `const __res = await media.job.get(${JSON.stringify(params.jobId)}, ${encodeObjectArg(opts)});`;
      break;
    }
    case "cancel":
      call = `const __res = await media.job.cancel(${JSON.stringify(params.jobId)});`;
      break;
  }

  return `${header}\n\n\`\`\`js\n${call}\n${buildEmitSnippet(op, modelExpr)}\n\`\`\``;
}
