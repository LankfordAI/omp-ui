import { createHash } from "node:crypto";
import { z } from "zod";
import type { AgentModel } from "@omp-ui/core/agents/types";

const price = z.int().nonnegative().nullable();
const model = z.strictObject({
  model: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/),
  account: z.string().trim().min(1).max(80),
  endpoint: z.string().max(2048).refine((s) => {
    const url = URL.parse(s);
    return url?.href === s && !url.username && !url.password && !/[?#]/.test(s) &&
      url.pathname.endsWith("/chat/completions") && (url.protocol === "https:" ||
        (url.protocol === "http:" && url.hostname === "127.0.0.1"));
  }),
  credentialRef: z.string().regex(/^OMP_UI_AGENT_KEY_[A-Z0-9_]{1,64}$/),
  inputMicroUsdPerMillion: price.default(null), outputMicroUsdPerMillion: price.default(null),
  maxTokens: z.int().min(1).max(16384).default(2048),
});

/** Host-only opt-in. A changed endpoint, price or account invalidates selections;
 * secret rotation under the same reference doesn't. Never enumerate environment keys. */
export class ModelCatalog {
  private readonly entries = new Map<string, z.infer<typeof model>>();
  constructor(private readonly env: NodeJS.ProcessEnv) {
    const config = env.OMP_UI_AGENT_MODELS;
    if (!config) return;
    try {
      for (const entry of z.array(model).max(64).parse(JSON.parse(config))) {
        const digest = createHash("sha256").update(JSON.stringify(entry)).digest("hex");
        const id = `${digest.slice(0, 8)}-${digest.slice(8, 12)}-4${digest.slice(13, 16)}-8${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
        this.entries.set(id, entry);
      }
    } catch {
      throw new Error("Invalid agent model configuration");
    }
  }

  available(): AgentModel[] {
    const models: AgentModel[] = [];
    for (const [id, entry] of this.entries) {
      if (!this.resolve(id)) continue;
      const { model, account, maxTokens, inputMicroUsdPerMillion, outputMicroUsdPerMillion } = entry;
      models.push({ id, model, account, maxTokens, inputMicroUsdPerMillion, outputMicroUsdPerMillion });
    }
    return models;
  }

  resolve(id: string | null) {
    const entry = id && this.entries.get(id);
    if (!entry) return null;
    const credential = this.env[entry.credentialRef];
    if (!credential || !/^[\x21-\x7e]{1,4096}$/.test(credential)) return null;
    return { ...entry, credential };
  }
}
