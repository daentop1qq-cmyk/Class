import test from "node:test";
import assert from "node:assert/strict";

import { maybeSendDuty } from "../src/jobs.js";
import { RECIPIENTS, DUTY_LIST } from "../src/config.js";
import { memoryStore } from "../src/store.js";

function mockTg() {
  const sent = [];
  return {
    sent,
    async sendMessage(chat_id, text) {
      sent.push({ chat_id, text });
      return { message_id: sent.length };
    },
  };
}

// 05:50 по Москве = 02:50 UTC
const AT_SEND_TIME = new Date("2026-12-22T02:50:00Z"); // вторник
const WEEKEND = new Date("2026-12-26T02:50:00Z"); // суббота

test("maybeSendDuty: не в своё время — ничего не отправляет", async () => {
  const store = memoryStore();
  const tg = mockTg();
  assert.equal(await maybeSendDuty(store, tg, new Date("2026-12-22T02:55:00Z")), false);
  assert.equal(tg.sent.length, 0);
});

test("maybeSendDuty: в 05:50 буднего дня шлёт во все чаты и двигает очередь", async () => {
  const store = memoryStore();
  const tg = mockTg();

  assert.equal(await maybeSendDuty(store, tg, AT_SEND_TIME), true);
  assert.equal(tg.sent.length, RECIPIENTS.length);
  assert.deepEqual(
    tg.sent.map((s) => s.chat_id).sort((a, b) => a - b),
    [...RECIPIENTS].sort((a, b) => a - b)
  );
  assert.match(tg.sent[0].text, /Дежурные на сегодня/);
  assert.match(tg.sent[0].text, /Мамонтов\.Н/);

  // очередь сдвинулась на двоих, день помечен
  const queue = await store.get("duty:queue");
  assert.equal(queue.index, 2);
  assert.equal(await store.getText("duty:last_sent"), "2026-12-22");

  // повторный запуск в тот же день — без дубля
  assert.equal(await maybeSendDuty(store, tg, AT_SEND_TIME), false);
  assert.equal(tg.sent.length, RECIPIENTS.length);
});

test("maybeSendDuty: в выходной не отправляет", async () => {
  const store = memoryStore();
  const tg = mockTg();
  assert.equal(await maybeSendDuty(store, tg, WEEKEND), false);
  assert.equal(tg.sent.length, 0);
  assert.equal(await store.getText("duty:last_sent"), "2026-12-26"); // день всё равно помечен
  assert.equal(await store.get("duty:queue"), null); // очередь не сдвинулась
});

test("maybeSendDuty: выключенный бот пропускает рассылку", async () => {
  const store = memoryStore();
  await store.put("state:enabled", "0");
  const tg = mockTg();
  assert.equal(await maybeSendDuty(store, tg, AT_SEND_TIME), false);
  assert.equal(tg.sent.length, 0);
  assert.deepEqual(DUTY_LIST.slice(0, 2), ["Мамонтов.Н", "Мельников.И"]); // конфиг на месте
});
