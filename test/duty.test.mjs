import test from "node:test";
import assert from "node:assert/strict";

import {
  getQueueIndex,
  getCurrentPair,
  advancePair,
  getCandidates,
  dutyText,
  dutyDateLabel,
} from "../src/duty.js";
import { DUTY_LIST } from "../src/config.js";
import { memoryStore } from "../src/store.js";

test("getCurrentPair: берёт пару из очереди и сохраняет", async () => {
  const store = memoryStore();
  const pair = await getCurrentPair(store);
  assert.deepEqual(pair.names, [DUTY_LIST[0], DUTY_LIST[1]]);
  assert.deepEqual(pair.indices, [0, 1]);
  // мутация полученного объекта не ломает хранилище (каждый get — новый объект)
  pair.names[0] = "Подмена.Т";
  const again = await getCurrentPair(store);
  assert.equal(again.names[0], DUTY_LIST[0]);
});

test("advancePair: сдвигает очередь на двоих", async () => {
  const store = memoryStore();
  assert.equal(await getQueueIndex(store), 0);
  const pair = await advancePair(store);
  assert.deepEqual(pair.names, [DUTY_LIST[0], DUTY_LIST[1]]);
  assert.equal(await getQueueIndex(store), 2);

  const pair2 = await advancePair(store);
  assert.deepEqual(pair2.names, [DUTY_LIST[2], DUTY_LIST[3]]);
  assert.equal(await getQueueIndex(store), 4);
});

test("advancePair: очередь зациклена по длине списка", async () => {
  const store = memoryStore();
  await store.put("duty:queue", { index: DUTY_LIST.length - 1 });
  const pair = await advancePair(store);
  assert.deepEqual(pair.indices, [DUTY_LIST.length - 1, 0]);
  assert.equal(await getQueueIndex(store), 1);
});

test("getCandidates: два кандидата вне текущей пары", () => {
  const candidates = getCandidates(0, [DUTY_LIST[0], DUTY_LIST[1]]);
  assert.equal(candidates.length, 2);
  const names = candidates.map((c) => c.name);
  assert.ok(!names.includes(DUTY_LIST[0]));
  assert.ok(!names.includes(DUTY_LIST[1]));
  assert.equal(candidates[0].idx, 2); // начинаем с queue+2
});

test("dutyText: формат сообщения", () => {
  assert.equal(
    dutyText(["Мамонтов.Н", "Мельников.И"], "21.12"),
    "🔔 *Дежурные на сегодня (21.12)*\n\n👥 Мамонтов.Н\n👥 Мельников.И"
  );
  assert.match(dutyDateLabel(new Date("2026-12-21T12:00:00Z")), /^\d{2}\.\d{2}$/);
});
