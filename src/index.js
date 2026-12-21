// Точка входа Cloudflare Worker: вебхук Telegram, API сайта, статика, cron.

import { createStore } from "./store.js";
import { createTg, contentTypeFor } from "./tg.js";
import { handleUpdate } from "./handlers.js";
import { runScheduled } from "./jobs.js";
import { listEntries, listSubjects, mediaKey } from "./homework.js";

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

async function handleTelegramWebhook(request, env) {
  const secret = request.headers.get("x-telegram-bot-api-secret-token");
  if (!env.WEBHOOK_SECRET || secret !== env.WEBHOOK_SECRET) {
    return new Response("unauthorized", { status: 401 });
  }
  let update;
  try {
    update = await request.json();
  } catch {
    return new Response("bad json", { status: 400 });
  }
  try {
    const store = createStore(env);
    const tg = createTg(env.BOT_TOKEN);
    await handleUpdate(env, store, tg, update);
  } catch (err) {
    console.error("webhook error", err);
  }
  // Telegram должен всегда получать 200, иначе будет повторять доставку
  return new Response("ok");
}

// Регистрация вебхука и диагностика — выполняются С Cloudflare, а не с машины
// пользователя (api.telegram.org у него может быть заблокирован провайдером).
// Защита: ?secret= должен совпадать с секретом WEBHOOK_SECRET.
async function handleAdminSetup(request, url, env) {
  const secret = url.searchParams.get("secret");
  if (!env.WEBHOOK_SECRET || secret !== env.WEBHOOK_SECRET) {
    return new Response("forbidden", { status: 403 });
  }
  if (!env.BOT_TOKEN) {
    return json({ ok: false, error: "BOT_TOKEN не задан" }, 500);
  }
  const api = `https://api.telegram.org/bot${env.BOT_TOKEN}`;

  try {
    if (url.pathname === "/admin/set-webhook") {
      const origin = `${url.protocol}//${url.host}`;
      const res = await fetch(`${api}/setWebhook`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          url: `${origin}/telegram`,
          secret_token: env.WEBHOOK_SECRET,
          allowed_updates: ["message", "callback_query"],
          drop_pending_updates: true,
        }),
      });
      return new Response(await res.text(), {
        status: res.status,
        headers: { "content-type": "application/json; charset=utf-8" },
      });
    }

    // /admin/webhook-info — что видит Telegram про вебхук
    const res = await fetch(`${api}/getWebhookInfo`);
    return new Response(await res.text(), {
      status: res.status,
      headers: { "content-type": "application/json; charset=utf-8" },
    });
  } catch (err) {
    return json({ ok: false, error: `Telegram API недоступен: ${err.message}` }, 502);
  }
}

async function handleApiHomework(url, env) {
  try {
    const store = createStore(env);
    const subject = (url.searchParams.get("subject") || "").trim().toLowerCase();
    const entries = await listEntries(store);
    const subjects = await listSubjects(store);
    const filtered = subject ? entries.filter((e) => e.subject === subject) : entries;
    return json({ subjects, entries: filtered });
  } catch (err) {
    console.error("api error", err);
    return json({ error: "internal" }, 500);
  }
}

async function handleMedia(pathname, env) {
  let name;
  try {
    name = decodeURIComponent(pathname.slice("/media/".length));
  } catch {
    return new Response("not found", { status: 404 });
  }
  const key = mediaKey(name);
  if (!key.slice("media:".length)) return new Response("not found", { status: 404 });
  try {
    const store = createStore(env);
    const got = await store.getWithMeta(key);
    // KV может вернуть либо {value, metadata}, либо сразу значение
    const wrapped = got && typeof got === "object" && "value" in got;
    const value = wrapped ? got.value : got;
    const metadata = wrapped ? got.metadata : null;
    if (value == null) return new Response("not found", { status: 404 });
    const type = (metadata && metadata.contentType) || contentTypeFor(name);
    return new Response(value, {
      headers: {
        "content-type": type,
        "cache-control": "public, max-age=3600",
      },
    });
  } catch (err) {
    console.error("media error", err);
    return new Response("not found", { status: 404 });
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "POST" && url.pathname === "/telegram") {
      return handleTelegramWebhook(request, env);
    }
    if (request.method === "GET" && url.pathname === "/api/homework") {
      return handleApiHomework(url, env);
    }
    if (request.method === "GET" && url.pathname.startsWith("/media/")) {
      return handleMedia(url.pathname, env);
    }
    if (request.method === "GET" && url.pathname.startsWith("/admin/")) {
      return handleAdminSetup(request, url, env);
    }

    // Остальное (/, index.html, …) — статика сайта
    return env.ASSETS.fetch(request);
  },

  // Один триггер каждые 5 минут: чистка ДЗ, расписание, рассылка дежурных
  async scheduled(_controller, env) {
    try {
      const store = createStore(env);
      const tg = createTg(env.BOT_TOKEN);
      await runScheduled(env, store, tg);
    } catch (err) {
      console.error("scheduled error", err);
    }
  },
};
