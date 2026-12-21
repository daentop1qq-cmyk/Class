// Задачи по расписанию: рассылка дежурных, синхронизация расписания, чистка ДЗ.
// Один cron-триггер каждые 5 минут — что именно делать, решаем по времени.

import { DUTY_SEND_LOCAL, TIMEZONE, RECIPIENTS } from "./config.js";
import { purgeExpired } from "./homework.js";
import { syncSchedules } from "./schedule.js";
import { advancePair, dutyDateLabel, dutyText } from "./duty.js";
import { isEnabled } from "./handlers.js";

const DUTY_SENT_KEY = "duty:last_sent";

function mskParts(now) {
  const dateKey = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  const timeParts = new Intl.DateTimeFormat("en-GB", {
    timeZone: TIMEZONE,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const get = (t) => Number(timeParts.find((p) => p.type === t)?.value ?? -1);
  const weekday = new Intl.DateTimeFormat("en-US", {
    timeZone: TIMEZONE,
    weekday: "short",
  }).format(now); // Mon..Sun
  return { dateKey, hour: get("hour"), minute: get("minute"), weekday };
}

/**
 * Авто-рассылка дежурных: 05:50 по Москве, пн–пт, один раз в день.
 * Повторный запуск в тот же день не дублирует рассылку.
 */
export async function maybeSendDuty(store, tg, now = new Date()) {
  const { dateKey, hour, minute, weekday } = mskParts(now);
  if (hour !== DUTY_SEND_LOCAL.hour || minute !== DUTY_SEND_LOCAL.minute) return false;

  const last = await store.getText(DUTY_SENT_KEY);
  if (last === dateKey) return false; // сегодня уже отправляли

  if (weekday === "Sat" || weekday === "Sun") {
    await store.put(DUTY_SENT_KEY, dateKey); // выходной — пропускаем
    return false;
  }

  // Помечаем день до отправки, чтобы сбой или повторный тик не задублировали
  await store.put(DUTY_SENT_KEY, dateKey);

  if (!(await isEnabled(store))) {
    console.log("⏸ Бот выключен, рассылка пропущена.");
    return false;
  }

  const pair = await advancePair(store);
  const text = dutyText(pair.names, dutyDateLabel(now));
  for (const chatId of [...new Set(RECIPIENTS)]) {
    try {
      await tg.sendMessage(chatId, text, { parse_mode: "Markdown" });
      console.log(`✅ Отправлено в чат ${chatId}: ${pair.names.join(", ")}`);
    } catch (err) {
      console.error(`❌ Ошибка отправки в ${chatId}`, err);
    }
  }
  return true;
}

/** Всё, что крутится по cron каждые 5 минут. */
export async function runScheduled(env, store, tg, now = new Date()) {
  await purgeExpired(store); // чистка ДЗ старше 14 дней — идемпотентна
  await syncSchedules(tg, store); // расписание из API — как прежние 300 секунд
  await maybeSendDuty(store, tg, now);
}
