import test from "node:test";
import assert from "node:assert/strict";

import worker from "../src/index.js";

const ENV = {
  WEBHOOK_SECRET: "s3cret",
  BOT_TOKEN: "123:abc",
  ASSETS: { fetch: async () => new Response("static") },
};

test("admin: без секрета —403", async () => {
  const res = await worker.fetch(new Request("https://w/admin/set-webhook"), ENV);
  assert.equal(res.status, 403);
  const res2 = await worker.fetch(
    new Request("https://w/admin/set-webhook?secret=wrong"),
    ENV
  );
  assert.equal(res2.status, 403);
});

test("admin set-webhook: регистрирует вебхук через Telegram API", async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify({ ok: true, result: { url: "https://w/telegram" } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  try {
    const res = await worker.fetch(
      new Request("https://duty.example.workers.dev/admin/set-webhook?secret=s3cret"),
      ENV
    );
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);

    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /\/setWebhook$/);
    const payload = JSON.parse(calls[0].init.body);
    assert.equal(payload.url, "https://duty.example.workers.dev/telegram");
    assert.equal(payload.secret_token, "s3cret");
    assert.deepEqual(payload.allowed_updates, ["message", "callback_query"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("admin webhook-info: отдаёт ответ Telegram как есть", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    assert.match(String(url), /\/getWebhookInfo$/);
    return new Response(JSON.stringify({ ok: true, result: { url: "https://w/telegram", pending_update_count: 0 } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  try {
    const res = await worker.fetch(
      new Request("https://w/admin/webhook-info?secret=s3cret"),
      ENV
    );
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.result.pending_update_count, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
