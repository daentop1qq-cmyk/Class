// Дежурные: очередь, текущая пара, кандидаты на замену и тексты сообщений.

import { DUTY_LIST, TIMEZONE } from "./config.js";

const QUEUE_KEY = "duty:queue";
const CURRENT_KEY = "duty:current";

export async function getQueueIndex(store) {
  const data = await store.get(QUEUE_KEY);
  return data && typeof data.index === "number" ? data.index : 0;
}

export async function setQueueIndex(store, idx) {
  await store.put(QUEUE_KEY, { index: idx });
}

/** Текущая пара [имя1, имя2] и их индексы; при отсутствии — из очереди. */
export async function getCurrentPair(store) {
  const data = await store.get(CURRENT_KEY);
  if (data && Array.isArray(data.names) && data.names.length === 2 && Array.isArray(data.indices)) {
    return data;
  }
  const idx = await getQueueIndex(store);
  const names = [];
  const indices = [];
  for (let i = 0; i < 2; i++) {
    const cur = (idx + i) % DUTY_LIST.length;
    names.push(DUTY_LIST[cur]);
    indices.push(cur);
  }
  const pair = { names, indices };
  await store.put(CURRENT_KEY, pair);
  return pair;
}

export async function saveCurrentPair(store, pair) {
  await store.put(CURRENT_KEY, pair);
}

/** Авто-рассылка: пара из очереди, очередь сдвигается на двоих. */
export async function advancePair(store) {
  const idx = await getQueueIndex(store);
  const names = [];
  const indices = [];
  for (let i = 0; i < 2; i++) {
    const cur = (idx + i) % DUTY_LIST.length;
    names.push(DUTY_LIST[cur]);
    indices.push(cur);
  }
  await setQueueIndex(store, (idx + 2) % DUTY_LIST.length);
  const pair = { names, indices };
  await saveCurrentPair(store, pair);
  return pair;
}

/** 2 кандидата на замену, которых нет в exclude. */
export function getCandidates(queueIdx, exclude) {
  const candidates = [];
  let tempIdx = (queueIdx + 2) % DUTY_LIST.length;
  let checked = 0;
  while (candidates.length < 2 && checked < DUTY_LIST.length) {
    const name = DUTY_LIST[tempIdx];
    if (!exclude.includes(name)) candidates.push({ name, idx: tempIdx });
    tempIdx = (tempIdx + 1) % DUTY_LIST.length;
    checked += 1;
  }
  return candidates;
}

/** Дата в МСК для подписи рассылки: dd.mm */
export function dutyDateLabel(now = new Date(), timeZone = TIMEZONE) {
  const parts = new Intl.DateTimeFormat("ru-RU", {
    timeZone,
    day: "2-digit",
    month: "2-digit",
  }).formatToParts(now);
  const get = (t) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("day")}.${get("month")}`;
}

/** Текст сообщения о дежурных (Markdown, как в прежней версии). */
export function dutyText(names, dateLabel) {
  return (
    `🔔 *Дежурные на сегодня (${dateLabel})*\n\n` +
    `👥 ${names[0]}\n` +
    `👥 ${names[1]}`
  );
}
