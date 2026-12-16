import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { scanSecrets } from "@omp-ui/core/agents/store";
import type { AgentBinding } from "@omp-ui/core/agents/types";

export interface TelegramUpdate { updateId: number; accountId: string; recipientId: string; text: string }
export interface Delivery { bindingId: string; revision: number; recipientId: string; text: string }
export type DeliveryOutcome = "delivered" | "blocked" | "unknown";
export interface AgentChannel {
  start(signal: AbortSignal): Promise<void>;
  deliver(message: Delivery): Promise<DeliveryOutcome>;
}

interface Options {
  binding: AgentBinding;
  token: string;
  isActive(): boolean;
  loadOffset(): number;
  /** Atomically queue without waiting for inference and save nextOffset. A null
   * update records only the rejection cursor. Throw on any failure to commit. */
  commit(update: TelegramUpdate | null, nextOffset: number): void;
  onReady?(): void;
  fetch?: typeof fetch;
}

// Telegram has one update stream per bot, not per conversation or token.
const owners = new Map<string, AbortSignal>();
const decimalId = /^[1-9]\d{0,15}$/;
const maxId = 2 ** 52 - 1;
const maxMessageId = 2 ** 31 - 1;
const batchSize = 10;
const maxResponse = 1024 * 1024;

// Canonical chat.sender.topic; 0 means *only* the unthreaded destination.
export function validTelegramBinding({ kind, accountId, recipientId }: AgentBinding): boolean {
  if (kind !== "telegram" || !decimalId.test(accountId) || Number(accountId) > maxId ||
      !/^-?[1-9]\d{0,15}\.[1-9]\d{0,15}\.(0|[1-9]\d{0,9})$/.test(recipientId)) return false;
  const [chat, sender, topic] = recipientId.split(".").map(Number);
  return Math.abs(chat) <= maxId && sender <= maxId && sender !== Number(accountId) &&
    (chat < 0 || chat === sender) && topic <= maxMessageId;
}

const positive = z.int().positive();
const user = z.object({ id: positive, is_bot: z.boolean() });
const webhook = z.object({ url: z.literal("") });
const destination = {
  message_id: positive,
  chat: z.object({ id: z.int(), type: z.enum(["private", "group", "supergroup"]), is_direct_messages: z.never().optional() }),
  from: user,
  message_thread_id: positive.optional(),
  is_topic_message: z.literal(true).optional(),
  text: z.string(),
};
// Allow only ordinary user text. Ignore presentation metadata and never follow
// quoted messages or interpret callback data, commands or reply buttons.
const inbound = z.strictObject({
  ...destination, date: z.int().nonnegative(), entities: z.array(z.unknown()).optional(),
  link_preview_options: z.object({}).optional(), reply_to_message: z.object({}).optional(),
  quote: z.object({}).optional(), has_protected_content: z.boolean().optional(),
  message_effect_id: z.string().optional(), sender_boost_count: positive.optional(),
  sender_tag: z.string().optional(),
});
const sent = z.object(destination);
const updates = z.array(z.looseObject({ update_id: z.int().nonnegative().max(maxMessageId) })).max(batchSize);
const rejected = z.object({ ok: z.literal(false), error_code: z.int(), result: z.never().optional(),
  parameters: z.object({ retry_after: positive.optional() }).optional() });
const success = z.object({ ok: z.literal(true), result: z.unknown(), error_code: z.never().optional() });

function inThread(message: z.infer<typeof sent>, chat: number, topic: number): boolean {
  return message.chat.id === chat && (message.chat.type === "private") === (chat > 0) &&
    (message.message_thread_id ?? 0) === topic && !!message.is_topic_message === (topic !== 0) &&
    !(topic && message.chat.type === "group");
}

function plainText(raw: string, token: string): string | null {
  // One atomic send; splitting would make partial sends impossible to reconcile.
  if (raw.length > 8192 || /[\uD800-\uDFFF]/u.test(raw)) return null;
  // eslint-disable-next-line no-control-regex
  const text = raw.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\p{Bidi_Control}]/gu, "").trim();
  if (!text || (text.length > 4096 && Array.from(text).length > 4096) || text.includes(token) ||
      /\d{6,16}:[\w-]{30,}|-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text) || scanSecrets(text)) return null;
  return text;
}

const notSent = Symbol("Telegram refused send");
class ProtocolError extends Error {}
class TemporaryError extends Error {
  constructor(readonly retryAfter = 0) { super(); }
}

async function decode(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new ProtocolError();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    if (Number(response.headers.get("content-length")) > maxResponse) throw new ProtocolError();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maxResponse) throw new ProtocolError();
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, size))); }
  catch { throw new ProtocolError(); }
}

export class TelegramChannel implements AgentChannel {
  readonly #options: Options;
  readonly #chat: number;
  readonly #sender: number;
  readonly #topic: number;
  #session?: AbortSignal;

  constructor(options: Options) {
    this.#options = { ...options, binding: { ...options.binding } };
    [this.#chat, this.#sender, this.#topic] = options.binding.recipientId.split(".").map(Number);
  }

  get ready(): boolean {
    try { return !!this.#session && !this.#session.aborted && this.#options.isActive(); }
    catch { return false; } // The host store may have closed during shutdown.
  }

  async #post(method: "getMe" | "getWebhookInfo" | "getUpdates" | "sendMessage", body: object, parent: AbortSignal) {
    const signal = AbortSignal.any([parent, AbortSignal.timeout(method === "getUpdates" ? 40_000 : 15_000)]);
    const request = this.#options.fetch ?? fetch;
    const response = await request(`https://api.telegram.org/bot${this.#options.token}/${method}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      signal, redirect: "error", credentials: "omit", cache: "no-store",
    });
    if (response.status >= 500) {
      await response.body?.cancel();
      throw new TemporaryError();
    }
    const envelope = await decode(response);
    signal.throwIfAborted();
    if (response.status === 200) return success.parse(envelope).result;
    const failure = rejected.parse(envelope);
    if (failure.error_code !== response.status || response.status < 400) throw new ProtocolError();
    if (method === "sendMessage") return notSent;
    if (response.status === 429) throw new TemporaryError(failure.parameters?.retry_after);
    throw new ProtocolError(); // Includes a competing poller or webhook (409).
  }

  // Only reads may retry. Never propagate fetch errors, URLs, API descriptions,
  // validation errors or callback diagnostics across the credential boundary.
  async #read(method: "getMe" | "getWebhookInfo" | "getUpdates", signal: AbortSignal, body = {}) {
    let backoff = 1;
    for (;;) {
      signal.throwIfAborted();
      if (!this.#options.isActive()) throw new ProtocolError();
      try { return await this.#post(method, body, signal); }
      catch (error) {
        if (error instanceof ProtocolError || error instanceof z.ZodError) throw error;
        const retry = error instanceof TemporaryError ? error.retryAfter : 0;
        await delay(1000 * Math.max(backoff, Math.min(retry, 86400)), undefined, { signal });
        backoff = Math.min(60, backoff * 2);
      }
    }
  }

  #intake(update: z.infer<typeof updates>[number]): TelegramUpdate | null {
    if (Object.keys(update).length !== 2) return null;
    const parsed = inbound.safeParse(update.message);
    if (!parsed.success) return null;
    const message = parsed.data;
    if (message.from.is_bot || message.from.id !== this.#sender || !inThread(message, this.#chat, this.#topic)) return null;
    const { binding, token } = this.#options;
    const text = plainText(message.text, token);
    return text ? { updateId: update.update_id, accountId: binding.accountId, recipientId: binding.recipientId, text } : null;
  }

  async start(parent: AbortSignal): Promise<void> {
    const { binding, token } = this.#options;
    if (parent.aborted) return;
    if (!binding.enabled || !validTelegramBinding(binding) || !/^[1-9]\d{0,15}:[\w-]{16,128}$/.test(token) ||
        !token.startsWith(`${binding.accountId}:`)) throw new Error("Invalid Telegram binding");
    const owner = owners.get(binding.accountId);
    if (owner && !owner.aborted) throw new Error("Telegram bot already in use");
    const stop = new AbortController();
    const signal = AbortSignal.any([parent, stop.signal]);
    owners.set(binding.accountId, signal);
    try {
      const me = user.parse(await this.#read("getMe", signal));
      if (!me.is_bot || String(me.id) !== binding.accountId) throw new ProtocolError();
      webhook.parse(await this.#read("getWebhookInfo", signal));
      if (signal.aborted || !this.#options.isActive()) return;
      let offset = this.#options.loadOffset();
      if (!Number.isSafeInteger(offset) || offset < 0 || offset > maxMessageId + 1) throw new ProtocolError();
      // Require a successful first poll before draining an existing outbox.
      let first = true;
      while (!signal.aborted && this.#options.isActive()) {
        const batch = updates.parse(await this.#read("getUpdates", signal, {
          offset, timeout: first ? 0 : 25, limit: batchSize, allowed_updates: ["message"],
        }));
        if (signal.aborted || !this.#options.isActive()) return;
        // Never acknowledge a later ID ahead of an earlier item in a malformed response.
        if (batch.some((row, i) => i && row.update_id < batch[i - 1].update_id)) throw new ProtocolError();
        if (first) {
          first = false;
          this.#session = signal;
          this.#options.onReady?.();
        }
        for (const update of batch) {
          if (signal.aborted || !this.#options.isActive()) return;
          if (update.update_id < offset) continue;
          const next = update.update_id + 1;
          this.#options.commit(this.#intake(update), next);
          offset = next;
        }
      }
    } catch {
      if (!parent.aborted) throw new Error("Telegram channel unavailable");
    } finally {
      stop.abort();
      if (this.#session === signal) this.#session = undefined;
      if (owners.get(binding.accountId) === signal) owners.delete(binding.accountId);
    }
  }

  async deliver(message: Delivery): Promise<DeliveryOutcome> {
    const { binding, token } = this.#options;
    const signal = this.#session;
    if (!signal || !this.ready || message.bindingId !== binding.id || message.revision !== binding.revision ||
        message.recipientId !== binding.recipientId) return "blocked";
    const text = plainText(message.text, token);
    if (!text) return "blocked";
    try {
      const result = await this.#post("sendMessage", {
        chat_id: this.#chat, message_thread_id: this.#topic || undefined, text,
        link_preview_options: { is_disabled: true },
      }, signal);
      if (result === notSent) return "blocked";
      const ack = sent.parse(result);
      return ack.from.is_bot && String(ack.from.id) === binding.accountId && ack.text === text &&
        inThread(ack, this.#chat, this.#topic) ? "delivered" : "unknown";
    } catch { return "unknown"; }
  }
}
