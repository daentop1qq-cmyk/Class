// Расписание уроков из API: загрузка, форматирование, отправка в чаты.

import {
  SCHEDULE_API_URL,
  SCHEDULE_CLASS,
  SCHEDULE_TIMEZONE,
  RECIPIENTS,
} from "./config.js";

const MONTHS_RU = [
  "января", "февраля", "марта", "апреля", "мая", "июня",
  "июля", "августа", "сентября", "октября", "ноября", "декабря",
];
const STATE_KEY = "schedule:state";
const SCHEDULE_TZ = SCHEDULE_TIMEZONE;

function localParts(dateIso) {
  const date = new Date(String(dateIso).replace("Z", "+00:00"));
  const parts = new Intl.DateTimeFormat("ru-RU", {
    timeZone: SCHEDULE_TZ,
    weekday: "long",
    day: "numeric",
    month: "numeric",
  }).formatToParts(date);
  const get = (t) => parts.find((p) => p.type === t)?.value ?? "";
  return {
    weekday: get("weekday"),
    day: Number(get("day")),
    month: Number(get("month")),
  };
}

/** Загружает последние десять записей расписания (по пять на страницу API). */
export async function fetchLatestSchedules(fetchImpl = fetch) {
  const recordsByDay = new Map();
  for (let page = 1; page <= 2 && recordsByDay.size < 10; page++) {
    const url = new URL(SCHEDULE_API_URL);
    url.searchParams.set("class", SCHEDULE_CLASS);
    url.searchParams.set("page", String(page));
    const res = await fetchImpl(url);
    if (!res.ok) throw new Error(`API расписания: HTTP ${res.status}`);
    const records = await res.json();
    if (!Array.isArray(records) || !records.length) break;
    for (const record of records) {
      if (record && typeof record === "object" && record.day) {
        recordsByDay.set(String(record.day), record);
      }
    }
  }
  return [...recordsByDay.values()]
    .sort((a, b) => String(b.day).localeCompare(String(a.day)))
    .slice(0, 10);
}

/** Форматирует расписание по образцу: дата, время, предмет и кабинет. */
export function formatSchedule(schedule) {
  const { weekday, day, month } = localParts(schedule.day);
  // ru-RU отдаёт «понедельник» и т.п. — сразу берём в текст
  const lines = [`${SCHEDULE_CLASS} ${weekday}, ${day} ${MONTHS_RU[month - 1] || ""}`.trimEnd()];

  const times = schedule.times || [];
  const lessons = schedule.lessons || [];
  times.forEach((timeRange, index) => {
    const slot = lessons[index] || [];
    const descriptions = [];
    for (const lesson of slot || []) {
      if (!Array.isArray(lesson) || !lesson.length) continue;
      const subject = String(lesson[0]).trim();
      let rooms = lesson.length > 1 ? lesson[1] : [];
      if (typeof rooms === "string") rooms = [rooms];
      const roomText = (Array.isArray(rooms) ? rooms : [])
        .map((r) => String(r).trim())
        .filter(Boolean)
        .join(", ");
      if (subject) descriptions.push(`${subject} ${roomText}`.trimEnd());
    }
    if (descriptions.length) lines.push(`${timeRange} ${descriptions.join(" / ")}`);
  });
  return lines.join("\n");
}

/** Отпечаток расписания (lastUpdated меняется без правок — сравниваем сами уроки). */
export async function scheduleDigest(schedule) {
  const content = {
    day: schedule.day ?? null,
    lessons: schedule.lessons ?? null,
    times: schedule.times ?? null,
  };
  const encoded = JSON.stringify(content);
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(encoded)
  );
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function emptyState() {
  return { initialized: false, schedules: {} };
}

export async function loadState(store) {
  const state = await store.get(STATE_KEY);
  if (!state || typeof state !== "object" || typeof state.schedules !== "object") {
    return emptyState();
  }
  return { initialized: Boolean(state.initialized), schedules: state.schedules || {} };
}

export async function saveState(store, state) {
  await store.put(STATE_KEY, state);
}

/** Публикует новое расписание или редактирует публикации с изменившимися данными. */
export async function deliverSchedule(tg, schedule, savedRecord, digest) {
  const text = formatSchedule(schedule);
  const oldDigest = savedRecord.hash ?? null;
  const isNew = oldDigest === null;
  const needsUpdate = oldDigest !== digest || Boolean(savedRecord.pending);
  const messageIds = { ...(savedRecord.message_ids || {}) };
  let allDelivered = true;

  if (!isNew && !needsUpdate) return savedRecord;

  for (const chatId of [...new Set(RECIPIENTS)]) {
    const chatKey = String(chatId);
    const messageId = messageIds[chatKey];
    try {
      if (messageId == null) {
        const message = await tg.sendMessage(chatId, text, { reply_markup: scheduleKb() });
        messageIds[chatKey] = message.message_id;
      } else if (oldDigest !== digest || savedRecord.pending) {
        try {
          await tg.editMessageText(chatId, messageId, text, { reply_markup: scheduleKb() });
        } catch (editError) {
          // Если Telegram не даёт изменить старое сообщение — публикуем заново
          if (!String(editError.message).toLowerCase().includes("message is not modified")) {
            const message = await tg.sendMessage(chatId, text, { reply_markup: scheduleKb() });
            messageIds[chatKey] = message.message_id;
          }
        }
      }
    } catch (err) {
      allDelivered = false;
      console.error(`не удалось доставить расписание в чат ${chatId}`, err);
    }
  }

  return {
    ...savedRecord,
    hash: digest,
    message_ids: messageIds,
    pending: !allDelivered,
  };
}

export function scheduleKb() {
  return {
    inline_keyboard: [[{ text: "📚 Текущее расписание", callback_data: "schedule_current" }]],
  };
}

/** Опрос API: новые даты отправляются, изменения редактируют прежние сообщения. */
export async function syncSchedules(tg, store, fetchImpl = fetch) {
  try {
    const schedules = await fetchLatestSchedules(fetchImpl);
    if (!schedules.length) {
      console.warn(`API не вернуло расписания класса ${SCHEDULE_CLASS}`);
      return;
    }

    const state = await loadState(store);
    const saved = state.schedules;
    const firstRun = !state.initialized;

    const newestDay = String(schedules[0].day);
    if (firstRun) {
      // При первом запуске публикуем только самое новое расписание, не всю историю
      for (const schedule of schedules) {
        const dayKey = String(schedule.day);
        const digest = await scheduleDigest(schedule);
        let record = { hash: null, message_ids: {}, pending: false };
        if (dayKey === newestDay) {
          record = await deliverSchedule(tg, schedule, record, digest);
        } else {
          record.hash = digest;
        }
        saved[dayKey] = record;
      }
    } else {
      for (const schedule of [...schedules].sort((a, b) => String(a.day).localeCompare(String(b.day)))) {
        const dayKey = String(schedule.day);
        const digest = await scheduleDigest(schedule);
        const record = saved[dayKey] || { hash: null, message_ids: {}, pending: false };
        saved[dayKey] = await deliverSchedule(tg, schedule, record, digest);
      }
    }

    await saveState(store, { initialized: true, schedules: saved });
  } catch (err) {
    console.error("ошибка проверки расписания через API", err);
  }
}

/** Ближайшее расписание: сегодня, иначе будущее, иначе самое новое. */
export function getCurrentSchedule(schedules) {
  if (!schedules.length) return null;
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: SCHEDULE_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());

  const dated = schedules.map((s) => ({
    date: new Intl.DateTimeFormat("en-CA", {
      timeZone: SCHEDULE_TZ,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(String(s.day).replace("Z", "+00:00"))),
    schedule: s,
  }));

  const sameDay = dated.find((d) => d.date === today);
  if (sameDay) return sameDay.schedule;
  const upcoming = dated.filter((d) => d.date > today).sort((a, b) => a.date.localeCompare(b.date));
  if (upcoming.length) return upcoming[0].schedule;
  return [...dated].sort((a, b) => b.date.localeCompare(a.date))[0].schedule;
}
