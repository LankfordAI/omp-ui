import { expect, it, onTestFinished } from "vitest";
import type { AgentBinding } from "@omp-ui/core/agents/types";
import { TelegramChannel, validTelegramBinding, type TelegramUpdate } from "./telegram";

const bot = { id: 123456789, is_bot: true };
const token = `${bot.id}:synthetic-fixture-credential-abcdef`;
const sender = { id: 8901234567, is_bot: false, first_name: "untrusted name" };
const chat = { id: -1001234567890, type: "supergroup", title: "untrusted title" };
const binding: AgentBinding = {
  id: "binding", agentId: "owner", kind: "telegram", revision: 2, enabled: true,
  accountId: String(bot.id), recipientId: `${chat.id}.${sender.id}.42`,
};
const message = { message_id: 111, date: 1777777777, from: sender, chat, text: "question", message_thread_id: 42, is_topic_message: true };
const delivery = { bindingId: binding.id, revision: binding.revision, recipientId: binding.recipientId, text: "answer" };
const update = (id: number, fields = {}) => ({ update_id: id, message: { ...message, ...fields } });
const ok = (result: unknown) => Response.json({ ok: true, result });
const refuse = (code: number) => Response.json({ ok: false, error_code: code, description: token }, { status: code });
const ack = { ...message, from: bot, text: delivery.text };

// In-memory HTTP boundary: no listener, environment credentials or network.
// Once the provided batches are consumed, hold the last long poll until abort.
function fixture(options: {
  binding?: AgentBinding;
  token?: string;
  replies?: Record<string, () => Response | Promise<Response>>;
  batches?: unknown[][];
  cursor?: number;
  commit?: (record: TelegramUpdate | null, nextOffset: number) => void;
} = {}) {
  const calls: Array<{ url: string; method: string; redirect?: string; body: Record<string, unknown> }> = [];
  const queue: TelegramUpdate[] = [];
  const controller = new AbortController();
  const drained = Promise.withResolvers<void>();
  const batches = options.batches ?? [[]];
  let index = 0;
  let offset = options.cursor ?? 0;
  let active = true;
  let ready = false;
  onTestFinished(() => controller.abort());
  const channel = new TelegramChannel({
    binding: options.binding ?? binding, token: options.token ?? token,
    loadOffset: () => offset, isActive: () => active, onReady: () => { ready = true; },
    commit(record, next) {
      options.commit?.(record, next);
      if (record) queue.push(record);
      offset = next;
    },
    async fetch(input, init) {
      const url = String(input);
      const method = url.split("/").at(-1)!;
      calls.push({ url, method: init!.method!, redirect: init?.redirect, body: JSON.parse(String(init?.body)) });
      const respond = options.replies?.[method];
      if (respond) return respond();
      if (method === "getMe") return ok(bot);
      if (method === "getWebhookInfo") return ok({ url: "" });
      if (method === "sendMessage") return ok(ack);
      if (method !== "getUpdates") return refuse(404);
      if (index < batches.length) return ok(batches[index++]);
      drained.resolve();
      const signal = init!.signal!;
      const { promise, reject } = Promise.withResolvers<Response>();
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      return promise;
    },
  });
  return {
    channel, queue, calls, get offset() { return offset; }, get ready() { return ready; },
    start: () => channel.start(controller.signal),
    async connect() {
      const polling = channel.start(controller.signal);
      await Promise.race([drained.promise, polling]);
      expect(channel.ready).toBe(true);
      return () => { controller.abort(); return polling; };
    },
    disable: () => { active = false; },
  };
}

it("admits only one canonical, numeric destination per bot", () => {
  for (const recipientId of ["@name.12.0", "-10.12", "-10.12.0.1", "1.2.0", "-10.0.42", "-10.1.03", "-10.2.-1",
    "-10.2.2147483648", "-9007199254740993.2.42", `-10.${bot.id}.42`]) {
    expect(validTelegramBinding({ ...binding, recipientId })).toBe(false);
  }
  expect(validTelegramBinding({ ...binding, accountId: `0${bot.id}` })).toBe(false);
});

it("rejects disabled, mismatched and path-injecting credentials before any HTTP call", async () => {
  for (const f of [fixture({ binding: { ...binding, enabled: false } }), fixture({ token: `${token}/test` }),
    fixture({ token: `999${token}` })]) {
    await expect(f.start()).rejects.toThrow("Invalid Telegram binding");
    expect(f.calls).toEqual([]);
  }
});

it("refuses competing webhook or poller, bad identity and corrupt responses before enabling replies", async () => {
  const cases: Record<string, () => Response>[] = [
    { getMe: () => ok({ ...bot, id: 1 }) }, { getMe: () => ok(sender) },
    { getWebhookInfo: () => ok({ url: `https://example.invalid/${token}` }) },
    { getUpdates: () => refuse(409) }, { getMe: () => refuse(401) },
    { getUpdates: () => ok([update(8), update(7)]) },
    { getUpdates: () => ok([{ update_id: 1.25, message }]) },
    { getUpdates: () => ok([{ update_id: 1, padding: "X".repeat(1024 * 1024) }]) },
    { getUpdates: () => new Response(token) },
  ];
  for (const replies of cases) {
    const f = fixture({ replies });
    await expect(f.start()).rejects.toEqual(new Error("Telegram channel unavailable"));
    expect(f.ready).toBe(false);
    expect(f.offset).toBe(0);
    expect(await f.channel.deliver(delivery)).toBe("blocked");
    expect(f.calls.some(c => /sendMessage|deleteWebhook/.test(c.url))).toBe(false);
  }
});

it("claims before asynchronous setup and releases the bot after abort", async () => {
  const first = fixture();
  const second = fixture({ binding: { ...binding, recipientId: `${chat.id}.55.42` } });
  const starting = first.connect();
  await expect(second.start()).rejects.toThrow(/already in use/);
  expect(second.calls).toEqual([]);
  const stop = await starting;
  await stop();
  expect(first.channel.ready).toBe(false);
  expect(await first.channel.deliver(delivery)).toBe("blocked");
  const finish = await second.connect();
  await finish();
});

it("queues while busy, deduplicates by offset, and never mixes overlapping sender/chat/topic contexts", async () => {
  const f = fixture({ cursor: 10, batches: [
    [update(9), update(10, { text: " \u0007first\u202e\r\nline  " }), update(10),
      update(11, { from: { ...sender, id: 55 } }), update(12, { chat: { ...chat, id: -41 } }),
      update(13, { message_thread_id: 43 }), update(14, { is_topic_message: undefined }),
      update(15, { message_thread_id: undefined, is_topic_message: undefined })],
    [update(16, { reply_to_message: { text: "not evidence" }, text: "second" }), update(17, { from: { ...sender, is_bot: true } })],
  ] });
  const stop = await f.connect();
  expect(f.queue).toEqual([
    { updateId: 10, accountId: binding.accountId, recipientId: binding.recipientId, text: "first\nline" },
    { updateId: 16, accountId: binding.accountId, recipientId: binding.recipientId, text: "second" },
  ]);
  expect(f.calls.filter(c => c.url.endsWith("/getUpdates")).map(c => c.body.offset)).toEqual([10, 16, 18]);
  expect(f.calls.at(-1)?.body).toMatchObject({ timeout: expect.any(Number), allowed_updates: ["message"] });
  expect(Number(f.calls.at(-1)?.body.timeout)).toBeGreaterThan(0);
  await stop();
});

it("durably skips unsupported content, impersonation, foreign credentials and external decisions", async () => {
  const f = fixture({ batches: [[
    update(1, { photo: [{}] }), update(2, { document: {}, caption: "caption", text: undefined }),
    update(3, { sender_chat: chat }), update(4, { business_connection_id: "a" }),
    { update_id: 5, callback_query: { from: sender, data: "approve:decision" } },
    { update_id: 6, edited_message: message }, update(7, { text: token }),
    update(8, { text: "\u202e\u0000" }), update(9, { text: "x".repeat(4097) }), update(10, { via_bot: bot }),
  ]] });
  const stop = await f.connect();
  expect(f.queue).toEqual([]);
  expect(f.offset).toBe(11);
  await stop();
});

it("never acknowledges past failed durable intake; restart resumes at the last committed cursor", async () => {
  const batch = [update(31), update(32), update(33)];
  const f = fixture({ batches: [batch], commit: (_, next) => { if (next === 33) throw new Error(token); } });
  await expect(f.start()).rejects.toEqual(new Error("Telegram channel unavailable"));
  expect(f.offset).toBe(32);
  expect(f.queue.map(m => m.updateId)).toEqual([31]);
  expect(f.calls.filter(c => c.url.endsWith("/getUpdates")).map(c => c.body.offset)).toEqual([0]);
  const restart = fixture({ cursor: f.offset, batches: [batch] });
  const stop = await restart.connect();
  expect(restart.queue.map(m => m.updateId)).toEqual([32, 33]);
  expect(restart.offset).toBe(34);
  await stop();
});

it("sends only plain text in the original thread, with no redirect, parsing or previews", async () => {
  const text = "<b>*raw*</b> https://example.invalid";
  const f = fixture({ replies: { sendMessage: () => ok({ ...ack, text }) } });
  const stop = await f.connect();
  expect(await f.channel.deliver({ ...delivery, text: `\u0000${text}\u202e` })).toBe("delivered");
  expect(f.calls.at(-1)).toEqual({ url: `https://api.telegram.org/bot${token}/sendMessage`, method: "POST", redirect: "error",
    body: { chat_id: chat.id, message_thread_id: 42, text, link_preview_options: { is_disabled: true } } });
  await stop();
});

it("does not invent a topic in private chat or accept a threaded message as unthreaded", async () => {
  const privateChat = { type: "private", id: sender.id };
  const fields = { chat: privateChat, message_thread_id: undefined, is_topic_message: undefined };
  const recipientId = `${sender.id}.${sender.id}.0`;
  const f = fixture({ binding: { ...binding, recipientId }, batches: [[update(1, { chat: privateChat }), update(2, fields)]],
    replies: { sendMessage: () => ok({ ...ack, ...fields }) } });
  const stop = await f.connect();
  expect(f.queue.map(m => m.updateId)).toEqual([2]);
  expect(await f.channel.deliver({ ...delivery, recipientId })).toBe("delivered");
  expect(f.calls.at(-1)?.body).toEqual({ chat_id: sender.id, text: delivery.text, link_preview_options: { is_disabled: true } });
  await stop();
});

it("fails closed on stale grants, oversized replies, leaked credentials and revocation", async () => {
  const f = fixture();
  expect(await f.channel.deliver(delivery)).toBe("blocked");
  const stop = await f.connect();
  for (const fields of [{ bindingId: "another" }, { revision: 1 }, { recipientId: `${chat.id}.${sender.id}.0` },
    { text: "x".repeat(4097) }, { text: `secret: ${token}` }, { text: "\t" }]) {
    expect(await f.channel.deliver({ ...delivery, ...fields })).toBe("blocked");
  }
  f.disable();
  expect(await f.channel.deliver(delivery)).toBe("blocked");
  expect(f.calls.some(c => c.url.endsWith("/sendMessage"))).toBe(false);
  await stop();
});

it("does not admit an in-flight batch after revocation or classify an interrupted send as unsent", async () => {
  const poll = Promise.withResolvers<Response>();
  const entered = Promise.withResolvers<void>();
  const f = fixture({ replies: { getUpdates: () => { entered.resolve(); return poll.promise; } } });
  const polling = f.start();
  await entered.promise;
  f.disable();
  poll.resolve(ok([update(9)]));
  await polling;
  expect(f.offset).toBe(0);
  expect(f.queue).toEqual([]);

  const send = Promise.withResolvers<Response>();
  const active = fixture({ replies: { sendMessage: () => send.promise } });
  const stop = await active.connect();
  const outcome = active.channel.deliver(delivery);
  await stop();
  send.resolve(ok(ack));
  expect(await outcome).toBe("unknown");
});

it("does not resend after a lost, malformed or wrong-thread acknowledgement", async () => {
  const responses = [() => { throw new Error(token); }, () => refuse(503), () => ok(null), () => new Response("truncated"),
    () => ok({ ...ack, message_thread_id: 99 }), () => ok({ ...ack, from: sender }), () => ok({ ...ack, chat: { ...chat, id: -1 } })];
  for (const sendMessage of responses) {
    const f = fixture({ replies: { sendMessage } });
    const stop = await f.connect();
    expect(await f.channel.deliver(delivery)).toBe("unknown");
    expect(f.calls.filter(c => c.url.endsWith("/sendMessage"))).toHaveLength(1);
    await stop();
  }
  const f = fixture({ replies: { sendMessage: () => refuse(403) } });
  const stop = await f.connect();
  expect(await f.channel.deliver(delivery)).toBe("blocked");
  await stop();
});
