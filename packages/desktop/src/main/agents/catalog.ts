import { createHash } from "node:crypto";
import { z } from "zod";
import type { CatalogModelOption, ModelCatalogSnapshot } from "@omp-ui/core";
import { isValidOmpModelSelector } from "@omp-ui/core/agents/parse";
import type { AgentModel } from "@omp-ui/core/agents/types";
import type { AgentConnectionHost } from "./connections";

export interface OmpCatalogDeps {
  readChatModels: () => Promise<ModelCatalogSnapshot>;
  providerEnv: () => NodeJS.ProcessEnv;
  hostEnv?: () => NodeJS.ProcessEnv;
}

export type ResolvedAgentModel =
  | {
      kind: "broker";
      id: string;
      model: string;
      account: string;
      endpoint: string;
      credentialRef: string;
      credential: string;
      inputMicroUsdPerMillion: number | null;
      outputMicroUsdPerMillion: number | null;
      maxTokens: number;
    }
  | {
      kind: "omp";
      id: string;
      provider: string;
      model: string;
      account: string;
      name: string;
      inputMicroUsdPerMillion: number | null;
      outputMicroUsdPerMillion: number | null;
      maxTokens: number;
      thinkingEfforts: readonly string[];
      providerEnv(): NodeJS.ProcessEnv;
      hostEnv(): NodeJS.ProcessEnv;
    };

interface OmpCatalogEntry {
  id: string;
  provider: string;
  model: string;
  name: string;
  inputMicroUsdPerMillion: number | null;
  outputMicroUsdPerMillion: number | null;
  maxTokens: number;
  contextWindow?: number;
  reasoning?: boolean;
  thinkingEfforts: string[];
  input?: string[];
}

function toMicroUsdPerMillion(usdPerMillion: unknown): number | null {
  return typeof usdPerMillion === "number" && Number.isFinite(usdPerMillion) && usdPerMillion >= 0
    ? Math.round(usdPerMillion * 1_000_000)
    : null;
}

function toOmpEntry(m: CatalogModelOption): OmpCatalogEntry | null {
  const id = `${m.provider}/${m.id}`;
  if (!isValidOmpModelSelector(id)) return null;
  const maxTokens = typeof m.maxTokens === "number" && Number.isFinite(m.maxTokens)
    ? Math.min(16384, Math.max(1, Math.trunc(m.maxTokens)))
    : 4096;
  return {
    id,
    provider: m.provider,
    model: m.id,
    name: m.name || m.id,
    inputMicroUsdPerMillion: toMicroUsdPerMillion(m.cost?.input),
    outputMicroUsdPerMillion: toMicroUsdPerMillion(m.cost?.output),
    maxTokens,
    ...(typeof m.contextWindow === "number" && Number.isFinite(m.contextWindow) ? { contextWindow: m.contextWindow } : {}),
    ...(typeof m.reasoning === "boolean" ? { reasoning: m.reasoning } : {}),
    thinkingEfforts: Array.isArray(m.thinking?.efforts) ? [...m.thinking.efforts] : [],
    ...(Array.isArray(m.input) ? { input: [...m.input] } : {}),
  };
}

function toAgentModelFromOmp(entry: OmpCatalogEntry): AgentModel {
  return {
    id: entry.id,
    model: entry.model,
    account: entry.provider,
    name: entry.name,
    source: "omp",
    maxTokens: entry.maxTokens,
    inputMicroUsdPerMillion: entry.inputMicroUsdPerMillion,
    outputMicroUsdPerMillion: entry.outputMicroUsdPerMillion,
    ...(entry.contextWindow !== undefined ? { contextWindow: entry.contextWindow } : {}),
    ...(entry.reasoning !== undefined ? { reasoning: entry.reasoning } : {}),
    ...(entry.thinkingEfforts.length > 0 ? { thinkingEfforts: [...entry.thinkingEfforts] } : {}),
    ...(entry.input ? { input: [...entry.input] } : {}),
  };
}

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
  private readonly ompEntries = new Map<string, OmpCatalogEntry>();
  private ompSummary = "";

  constructor(
    private readonly env: NodeJS.ProcessEnv,
    private readonly connections?: AgentConnectionHost,
    private readonly omp?: OmpCatalogDeps,
  ) {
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

  async refreshOmp(): Promise<boolean> {
    if (!this.omp) return false;
    const snapshot = await this.omp.readChatModels();
    const next = new Map<string, OmpCatalogEntry>();
    if (snapshot.discovered) {
      for (const opt of snapshot.models) {
        const entry = toOmpEntry(opt);
        if (entry && !next.has(entry.id)) next.set(entry.id, entry);
      }
    }
    const summary = JSON.stringify([...next.values()]);
    if (summary === this.ompSummary) return false;
    this.ompEntries.clear();
    for (const [k, v] of next) this.ompEntries.set(k, v);
    this.ompSummary = summary;
    return true;
  }

  ompCount(): number {
    return this.ompEntries.size;
  }

  private brokerModels(): AgentModel[] {
    const models: AgentModel[] = [];
    const ids = new Set<string>();
    for (const [id, entry] of this.entries) {
      if (!this.resolveBroker(id)) continue;
      const { model, account, maxTokens, inputMicroUsdPerMillion, outputMicroUsdPerMillion } = entry;
      models.push({ id, model, account, source: "broker", maxTokens, inputMicroUsdPerMillion, outputMicroUsdPerMillion });
      ids.add(id);
    }
    if (this.connections) {
      for (const acc of this.connections.listAccounts()) {
        if (!acc.compatible || ids.has(acc.id)) continue;
        const resolvedCred = "resolveCredentialForAccount" in this.connections &&
          typeof this.connections.resolveCredentialForAccount === "function"
          ? (this.connections.resolveCredentialForAccount as (a: typeof acc) => string | null)(acc)
          : this.connections.resolveCredential(acc.credentialRef);
        if (!resolvedCred) continue;
        models.push({
          id: acc.id,
          model: acc.model,
          account: acc.account,
          source: "broker",
          maxTokens: acc.maxTokens,
          inputMicroUsdPerMillion: acc.inputMicroUsdPerMillion,
          outputMicroUsdPerMillion: acc.outputMicroUsdPerMillion,
        });
        ids.add(acc.id);
      }
    }
    return models;
  }

  available(): AgentModel[] {
    const models = this.brokerModels();
    const ids = new Set(models.map((m) => m.id));
    for (const entry of this.ompEntries.values()) {
      if (ids.has(entry.id)) continue;
      models.push(toAgentModelFromOmp(entry));
      ids.add(entry.id);
    }
    return models;
  }

  availableForPage(referencedModelIds: Iterable<string>): AgentModel[] {
    const models = this.brokerModels();
    const ids = new Set(models.map((m) => m.id));
    for (const refId of referencedModelIds) {
      if (ids.has(refId)) continue;
      const ompEntry = this.ompEntries.get(refId);
      if (!ompEntry) continue;
      models.push(toAgentModelFromOmp(ompEntry));
      ids.add(refId);
    }
    return models;
  }

  private resolveBroker(id: string): Extract<ResolvedAgentModel, { kind: "broker" }> | null {
    const entry = this.entries.get(id);
    if (entry) {
      const credential = this.env[entry.credentialRef];
      if (!credential || !/^[\x21-\x7e]{1,4096}$/.test(credential)) return null;
      return { kind: "broker", id, ...entry, credential };
    }
    if (this.connections) {
      const matches = this.connections.listAccounts().filter((a) => a.id === id && a.compatible);
      if (matches.length !== 1) return null; // Reject ambiguous IDs
      const acc = matches[0]!;
      const credential = "resolveCredentialForAccount" in this.connections &&
        typeof this.connections.resolveCredentialForAccount === "function"
        ? (this.connections.resolveCredentialForAccount as (a: typeof acc) => string | null)(acc)
        : this.connections.resolveCredential(acc.credentialRef);
      if (!credential) return null;
      return {
        kind: "broker",
        id: acc.id,
        model: acc.model,
        account: acc.account,
        endpoint: acc.endpoint,
        credentialRef: acc.credentialRef,
        inputMicroUsdPerMillion: acc.inputMicroUsdPerMillion,
        outputMicroUsdPerMillion: acc.outputMicroUsdPerMillion,
        maxTokens: acc.maxTokens,
        credential,
      };
    }
    return null;
  }

  resolve(id: string | null): ResolvedAgentModel | null {
    if (!id) return null;
    const broker = this.resolveBroker(id);
    if (broker) return broker;
    const ompEntry = this.ompEntries.get(id);
    if (ompEntry && this.omp) {
      const ompDeps = this.omp;
      return {
        kind: "omp",
        id: ompEntry.id,
        provider: ompEntry.provider,
        model: ompEntry.model,
        account: ompEntry.provider,
        name: ompEntry.name,
        inputMicroUsdPerMillion: ompEntry.inputMicroUsdPerMillion,
        outputMicroUsdPerMillion: ompEntry.outputMicroUsdPerMillion,
        maxTokens: ompEntry.maxTokens,
        thinkingEfforts: ompEntry.thinkingEfforts,
        providerEnv: () => ompDeps.providerEnv(),
        hostEnv: () => ompDeps.hostEnv?.() ?? this.env,
      };
    }
    return null;
  }

  validateSelection(modelId: string | null, thinkingLevel: string | null): string | null {
    if (modelId === null) {
      return thinkingLevel !== null ? "Choose a model before setting a thinking level" : null;
    }
    const resolved = this.resolve(modelId);
    if (!resolved) return "Selected model unavailable";
    if (thinkingLevel === null) return null;
    if (resolved.kind === "broker") {
      return "Thinking level is not supported by isolated broker models";
    }
    if (thinkingLevel === "auto") {
      return resolved.thinkingEfforts.length > 0
        ? null
        : "Thinking level is not supported by this model";
    }
    return resolved.thinkingEfforts.includes(thinkingLevel)
      ? null
      : "Thinking level is not supported by this model";
  }
}
