// Регистрирует вебхук у Telegram:
//
//   BOT_TOKEN=... WEBHOOK_SECRET=... npm run webhook -- https://your-worker.workers.dev

const base = (process.argv[2] || "").trim().replace(/\/+$/, "");
if (!base) {
  console.error("Укажите URL воркера: npm run webhook -- https://your-worker.workers.dev");
  process.exit(1);
}
const token = process.env.BOT_TOKEN;
if (!token) {
  console.error("Укажите токен: BOT_TOKEN=... npm run webhook -- <url>");
  process.exit(1);
}

const res = await fetch(`https://api.telegram.org/bot${token}/setWebhook`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    url: `${base}/telegram`,
    secret_token: process.env.WEBHOOK_SECRET || undefined,
    allowed_updates: ["message", "callback_query"],
    drop_pending_updates: true,
  }),
});
console.log(await res.text());
