import test from "node:test";
import assert from "node:assert/strict";

import { handleUpdate, isEnabled, setEnabled } from "../src/handlers.js";
import { memoryStore } from "../src/store.js";
import { ADMIN_ID, RECIPIENTS, DUTY_LIST } from "../src/config.js";

const ENV = { WEB_URL: "https://duty.example.workers.dev" };

function mockTg() {
  const calls = [];
  return {
    calls,
    sent: () => calls.filter((c) => c.method === "sendMessage"),
    async sendMessage(chat_id, text, extra = {}) {
      calls.push({ method: "sendMessage", chat_id, text, extra });
      return { message_id: calls.length };
    },
    async editMessageText(chat_id, message_id, text, extra = {}) {
      calls.push({ method: "editMessageText", chat_id, message_id, text, extra });
      return true;
    },
    async answerCallbackQuery(callback_query_id, extra = {}) {
      calls.push({ method: "answerCallbackQuery", callback_query_id, extra });
      return true;
    },
    async download(fileId, name) {
      calls.push({ method: "download", fileId, name });
      return { bytes: new Uint8Array([1, 2, 3]).buffer, contentType: "image/jpeg" };
    },
  };
}

const textMsg = (text, extra = {}) => ({
  message: {
    message_id: 10,
    text,
    chat: { id: 111, type: "private" },
    from: { id: 42, first_name: "Тест", last_name: "Тестов" },
    ...extra,
  },
});

test("/start: показывает постоянную клавиатуру-меню внизу чата", async () => {
  const store = memoryStore();
  const tg = mockTg();
  await handleUpdate(ENV, store, tg, textMsg("/start"));

  assert.equal(tg.sent().length, 1);
  const menu = tg.sent()[0];
  assert.match(menu.text, /Бот дежурств/);
  const kb = menu.extra.reply_markup;
  assert.ok(kb.keyboard, "должна быть reply-клавиатура, а не inline");
  assert.equal(kb.resize_keyboard, true);
  const texts = kb.keyboard.flat().map((b) => b.text);
  assert.deepEqual(texts, [
    "📚 Текущее расписание",
    "📅 Дежурные сегодня",
    "🔄 Заменить 1-го",
    "🔄 Заменить 2-го",
    "📚 Домашние задания",
    "⚙️ Настройки",
  ]);
});

test("кнопка «📚 Домашние задания» отдаёт ссылку на сайт", async () => {
  const store = memoryStore();
  const tg = mockTg();
  await handleUpdate(ENV, store, tg, textMsg("📚 Домашние задания"));
  assert.equal(tg.sent().length, 1);
  assert.match(tg.sent()[0].text, new RegExp(ENV.WEB_URL));
  assert.equal(tg.sent()[0].extra.reply_markup.inline_keyboard[0][0].url, ENV.WEB_URL);
});

test("кнопка «📚 Текущее расписание» запрашивает API", async () => {
  const store = memoryStore();
  const tg = mockTg();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify([
        { day: "2026-12-22T09:00:00.000Z", times: ["08:00-08:40"], lessons: [[["Русский язык", ["21"]]]] },
      ]),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  try {
    await handleUpdate(ENV, store, tg, textMsg("📚 Текущее расписание"));
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(tg.sent().length, 1);
  assert.match(tg.sent()[0].text, /10Т вторник, 22 декабря/);
  assert.match(tg.sent()[0].text, /Русский язык/);
});

test("«предмет: задание» сохраняется и подтверждается", async () => {
  const store = memoryStore();
  const tg = mockTg();
  await handleUpdate(ENV, store, tg, textMsg("русский: параграф 5, упр. 3"));

  const entries = await store.get("hw:entries");
  assert.equal(entries.length, 1);
  assert.equal(entries[0].subject, "русский");
  assert.equal(entries[0].author, "Тест Тестов");

  const reply = tg.sent()[0];
  assert.match(reply.text, /✅ Сохранено · русский/);
  assert.equal(reply.extra.reply_markup.inline_keyboard[0][0].url, ENV.WEB_URL);
  assert.equal(reply.extra.reply_to_message_id, 10);
});

test("обычный текст игнорируется", async () => {
  const store = memoryStore();
  const tg = mockTg();
  await handleUpdate(ENV, store, tg, textMsg("привет, как дела?"));
  assert.equal(tg.calls.length, 0);
  assert.equal(await store.get("hw:entries"), null);
});

test("фото с подписью сохраняется вместе с вложением", async () => {
  const store = memoryStore();
  const tg = mockTg();
  await handleUpdate(ENV, store, tg, {
    message: {
      message_id: 11,
      photo: [{ file_id: "small" }, { file_id: "BIG" }],
      caption: "химия: таблица Менделеева",
      chat: { id: 111, type: "private" },
      from: { id: 42, first_name: "Тест", last_name: "Тестов" },
    },
  });

  const entries = await store.get("hw:entries");
  assert.equal(entries[0].subject, "химия");
  assert.equal(entries[0].media.type, "photo");
  const mediaKey = `media:${entries[0].media.file}`;
  const stored = await store.get(mediaKey);
  assert.ok(stored, "вложение должно лежать в KV");
  assert.match(tg.sent()[0].text, /📷 фото/);
  // скачивали самое крупное фото
  assert.equal(tg.calls.find((c) => c.method === "download").fileId, "BIG");
});

test("фото без подписи: в группе молчит, в личке подсказывает", async () => {
  const groupStore = memoryStore();
  const groupTg = mockTg();
  await handleUpdate(ENV, groupStore, groupTg, {
    message: { message_id: 1, photo: [{ file_id: "x" }], chat: { id: -100, type: "supergroup" }, from: { id: 42 } },
  });
  assert.equal(groupTg.calls.length, 0);

  const dmStore = memoryStore();
  const dmTg = mockTg();
  await handleUpdate(ENV, dmStore, dmTg, {
    message: { message_id: 2, photo: [{ file_id: "x" }], chat: { id: 42, type: "private" }, from: { id: 42 } },
  });
  assert.equal(dmTg.sent().length, 1);
  assert.match(dmTg.sent()[0].text, /подпишите его/);
});

test("замена дежурного: только админ, пара меняется", async () => {
  const store = memoryStore();
  const tg = mockTg();
  const cb = (data, userId) => ({
    callback_query: {
      id: "cb1",
      data,
      from: { id: userId },
      message: { message_id: 7, chat: { id: 111, type: "private" } },
    },
  });

  // не админ — отказ с алертом
  await handleUpdate(ENV, store, tg, cb("menu_replace_0", 999));
  assert.match(tg.calls[0].extra.text, /Только администратор/);
  assert.equal(tg.calls[0].extra.show_alert, true);

  // админ — список кандидатов
  await handleUpdate(ENV, store, tg, cb("menu_replace_0", ADMIN_ID));
  const ask = tg.sent().at(-1);
  assert.match(ask.text, /вместо \*Мамонтов\.Н\*/);
  const candidateBtn = ask.extra.reply_markup.inline_keyboard[0][0];
  assert.match(candidateBtn.callback_data, /^do_0_\d+$/);

  // выполняем замену
  const idx = candidateBtn.callback_data.split("_")[2];
  await handleUpdate(ENV, store, tg, cb(`do_0_${idx}`, ADMIN_ID));
  const current = await store.get("duty:current");
  assert.equal(current.names[0], DUTY_LIST[Number(idx)]);
  assert.notEqual(current.names[0], DUTY_LIST[0]);
  const edit = tg.calls.filter((c) => c.method === "editMessageText").at(-1);
  assert.match(edit.text, /заменён на/);
});

test("настройки: переключение статуса сохраняется", async () => {
  const store = memoryStore();
  const tg = mockTg();
  const cb = {
    callback_query: {
      id: "cb2",
      data: "toggle_bot",
      from: { id: ADMIN_ID },
      message: { message_id: 8, chat: { id: 111, type: "private" } },
    },
  };
  assert.equal(await isEnabled(store), true);
  await handleUpdate(ENV, store, tg, cb);
  assert.equal(await isEnabled(store), false);
  assert.equal(await store.getText("state:enabled"), "0");
  const edit = tg.calls.find((c) => c.method === "editMessageText");
  assert.match(edit.text, /🔴 ВЫКЛ/);
  await setEnabled(store, true);
  assert.equal(await isEnabled(store), true);
});

test("старая кнопка «📅 Дежурные сегодня» шлёт рассылку во все чаты", async () => {
  const store = memoryStore();
  const tg = mockTg();
  await handleUpdate(ENV, store, tg, textMsg("📅 Дежурные сегодня"));
  const recipients = tg.sent().map((c) => c.chat_id).sort((a, b) => a - b);
  assert.deepEqual(recipients, [...RECIPIENTS].sort((a, b) => a - b));
  // и подтверждение админу (from.id = 42 ≠ ADMIN_ID — подтверждения нет)
  assert.equal(tg.sent().length, RECIPIENTS.length);
});
