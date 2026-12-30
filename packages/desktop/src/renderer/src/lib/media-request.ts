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

/** Format a plain, unambiguous draft prompt asking the agent to run one eval media call. */
export function formatMediaRequest(params: MediaRequestParams): string {
  const header = "@media Use `eval` to run this single media operation once. Do not substitute models or retry a submission.";
  let call: string;
  switch (params.op) {
    case "models": {
      const opts: Record<string, unknown> = {};
      if (params.kind) opts.kind = params.kind;
      if (params.category) opts.category = params.category;
      if (params.cursor) opts.cursor = params.cursor;
      if (typeof params.limit === "number" && Number.isInteger(params.limit)) {
        opts.limit = Math.max(1, Math.min(200, params.limit));
      }
      call = `await media.job.models(${JSON.stringify(params.query ?? "")}, ${JSON.stringify(opts)})`;
      break;
    }
    case "schema":
      call = `await media.job.schema(${JSON.stringify(params.model)})`;
      break;
    case "run": {
      const opts: Record<string, unknown> = {};
      if (params.outputPath) opts.output = params.outputPath;
      call =
        Object.keys(opts).length > 0
          ? `await media.job.run(${JSON.stringify(params.model)}, ${JSON.stringify(params.input)}, ${JSON.stringify(opts)})`
          : `await media.job.run(${JSON.stringify(params.model)}, ${JSON.stringify(params.input)})`;
      break;
    }
    case "submit":
      call = `await media.job.submit(${JSON.stringify(params.model)}, ${JSON.stringify(params.input)})`;
      break;
    case "get": {
      const opts: Record<string, unknown> = { wait: params.wait };
      if (params.outputPath) opts.output = params.outputPath;
      call = `await media.job.get(${JSON.stringify(params.jobId)}, ${JSON.stringify(opts)})`;
      break;
    }
    case "cancel":
      call = `await media.job.cancel(${JSON.stringify(params.jobId)})`;
      break;
  }

  return `${header}\n\n\`\`\`js\n${call}\n\`\`\`\n\nAfter it completes, print one bounded JSON line prefixed with \`omp-ui-media:\` containing the operation name and only the returned summary fields (no raw provider payloads, signed links, or file bytes).`;
}
