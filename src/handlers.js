// Обработчики Telegram-апдейтов: команды, кнопки, «предмет: задание», фото/файлы.

import { ADMIN_ID, RECIPIENTS, DUTY_LIST, SCHEDULE_CLASS } from "./config.js";
import { parseHomework, addHomework } from "./homework.js";
import {
  getQueueIndex,
  getCurrentPair,
  saveCurrentPair,
  getCandidates,
  dutyDateLabel,
  dutyText,
} from "./duty.js";
import {
  fetchLatestSchedules,
  formatSchedule,
  getCurrentSchedule,
  scheduleKb,
} from "./schedule.js";

const ENABLED_KEY = "state:enabled";

// --- состояние бота ---

export async function isEnabled(store) {
  const value = await store.getText(ENABLED_KEY);
  return value !== "0"; // по умолчанию включён
}

export async function setEnabled(store, on) {
  await store.put(ENABLED_KEY, on ? "1" : "0");
}

// --- клавиатуры ---

// Постоянная клавиатура внизу чата (у поля ввода). У reply-кнопок нет url,
// поэтому «Домашние задания» по нажатию отдаёт ссылку сообщением.
export function mainReplyKb(env) {
  const rows = [
    [{ text: "📚 Текущее расписание" }],
    [{ text: "📅 Дежурные сегодня" }],
    [
      { text: "🔄 Заменить 1-го" },
      { text: "🔄 Заменить 2-го" },
    ],
  ];
  if (env.WEB_URL) {
    rows.push([{ text: "📚 Домашние задания" }]);
  }
  rows.push([{ text: "⚙️ Настройки" }]);
  return {
    keyboard: rows,
    resize_keyboard: true,
    input_field_placeholder: "«предмет: задание» — сохранить на сайт",
  };
}

function siteKb(env) {
  const kb = { inline_keyboard: [] };
  if (env.WEB_URL) kb.inline_keyboard.push([{ text: "🌐 Открыть сайт", url: env.WEB_URL }]);
  return kb;
}

function settingsKb(enabled) {
  // Без «↩️ В меню»: главное меню теперь постоянно внизу чата
  return {
    inline_keyboard: [
      [{ text: enabled ? "🔴 Выключить" : "🟢 Включить", callback_data: "toggle_bot" }],
    ],
  };
}

function replaceKb(candidates, pos) {
  return {
    inline_keyboard: [
      ...candidates.map((c) => [{ text: `✅ ${c.name}`, callback_data: `do_${pos}_${c.idx}` }]),
      [{ text: "❌ Отмена", callback_data: "cancel" }],
    ],
  };
}

function mainText(enabled) {
  const status = enabled ? "🟢 ВКЛ" : "🔴 ВЫКЛ";
  return `🤖 *Бот дежурств*\n\nСтатус: ${status}\n\nВыберите действие:`;
}

// --- вспомогательное ---

async function safeAnswer(tg, callbackId, extra = {}) {
  try {
    await tg.answerCallbackQuery(callbackId, extra);
  } catch (err) {
    console.error("не удалось ответить на callback", err);
  }
}

function markdown(text) {
  return { parse_mode: "Markdown" };
}

/** Имя автора из raw-формата Telegram (там first_name/last_name, без full_name). */
function fullName(user) {
  if (!user) return "";
  return [user.first_name, user.last_name].filter(Boolean).join(" ") || user.username || "";
}

// --- команды и текстовые сообщения ---

async function onCommand(env, store, tg, msg) {
  const base = msg.text.split(/\s+/)[0].split("@")[0].toLowerCase();
  if (base !== "/start") return;

  // Меню — постоянной клавиатурой внизу чата, рядом с полем ввода
  const enabled = await isEnabled(store);
  await tg.sendMessage(msg.chat.id, mainText(enabled), {
    ...markdown(),
    reply_markup: mainReplyKb(env),
  });
}

/** Сообщение с текущим расписанием (используется и callback'ом, и кнопкой клавиатуры). */
async function sendCurrentSchedule(tg, chatId) {
  try {
    const schedules = await fetchLatestSchedules();
    const schedule = getCurrentSchedule(schedules);
    if (!schedule) {
      await tg.sendMessage(chatId, `В API пока нет расписания для класса ${SCHEDULE_CLASS}.`);
      return;
    }
    await tg.sendMessage(chatId, formatSchedule(schedule), { reply_markup: scheduleKb() });
  } catch (err) {
    console.error("не удалось показать текущее расписание", err);
    await tg.sendMessage(chatId, "Не удалось загрузить расписание. Попробуйте немного позже.");
  }
}

async function sendDutyToAll(store, tg) {
  const { names } = await getCurrentPair(store);
  const text = dutyText(names, dutyDateLabel());
  for (const chatId of [...new Set(RECIPIENTS)]) {
    try {
      await tg.sendMessage(chatId, text, markdown());
    } catch (err) {
      console.error(`ошибка отправки в ${chatId}`, err);
    }
  }
  return names;
}

async function askReplace(env, store, tg, chatId, pos, { alert = false } = {}) {
  const { names } = await getCurrentPair(store);
  const queueIdx = await getQueueIndex(store);
  const candidates = getCandidates(queueIdx, names);
  if (candidates.length < 2) {
    if (alert) throw new Error("НЕТ_КАНДИДАТОВ"); // caller отвечает алертом
    await tg.sendMessage(chatId, "⚠️ Не удалось найти кандидатов.");
    return;
  }
  await tg.sendMessage(
    chatId,
    `Кого поставить вместо *${names[pos]}*?`,
    { ...markdown(), reply_markup: replaceKb(candidates, pos) }
  );
}

async function onText(env, store, tg, msg) {
  const chatId = msg.chat.id;
  const text = msg.text.trim();

  // Старые кнопки reply-клавиатуры (совместимость)
  if (text === "📅 Дежурные сегодня") {
    await sendDutyToAll(store, tg);
    if (msg.from && msg.from.id === ADMIN_ID) {
      await tg.sendMessage(chatId, "✅ Сообщение отправлено в группу и тебе в личку.");
    }
    return;
  }
  if (text === "🔄 Заменить 1-го" || text === "🔄 Заменить 2-го") {
    if (!msg.from || msg.from.id !== ADMIN_ID) {
      await tg.sendMessage(chatId, "⛔ Только администратор.");
      return;
    }
    await askReplace(env, store, tg, chatId, text.endsWith("1-го") ? 0 : 1);
    return;
  }
  if (text === "⚙️ Настройки") {
    if (!msg.from || msg.from.id !== ADMIN_ID) {
      await tg.sendMessage(chatId, "⛔ Только администратор.");
      return;
    }
    const enabled = await isEnabled(store);
    const status = enabled ? "🟢 ВКЛ" : "🔴 ВЫКЛ";
    await tg.sendMessage(chatId, `Текущий статус: ${status}`, {
      reply_markup: settingsKb(enabled),
    });
    return;
  }
  if (text === "📚 Текущее расписание") {
    await sendCurrentSchedule(tg, chatId);
    return;
  }
  if (text === "📚 Домашние задания") {
    if (env.WEB_URL) {
      await tg.sendMessage(chatId, `📚 Все домашние задания:\n${env.WEB_URL}`, {
        reply_markup: siteKb(env),
      });
    } else {
      await tg.sendMessage(chatId, "Сайт ещё не настроен.");
    }
    return;
  }

  // «предмет: задание» → сохраняем на сайт
  const parsed = parseHomework(text);
  if (!parsed) return;
  const entry = await addHomework(store, {
    subject: parsed.subject,
    task: parsed.task,
    author: fullName(msg.from),
    userId: msg.from?.id ?? null,
    chatId: msg.chat.id,
  });
  const shown = entry.text.length <= 300 ? entry.text : entry.text.slice(0, 300) + "…";
  await tg.sendMessage(
    chatId,
    `✅ Сохранено · ${entry.subject}\n${shown}\n\nВсе задания — на сайте, там же фильтр по предметам.`,
    { reply_markup: siteKb(env), reply_to_message_id: msg.message_id }
  );
}

async function onMedia(env, store, tg, msg) {
  const chatId = msg.chat.id;
  const caption = msg.caption || "";
  const parsed = parseHomework(caption);

  if (!parsed) {
    // В личке подсказываем, в группе молчим, чтобы не мешать переписке
    if (!msg.media_group_id && msg.chat?.type === "private") {
      await tg.sendMessage(
        chatId,
        "Чтобы сохранить фото или файл, подпишите его:\nрусский: параграф 5, упр. 3",
        { reply_to_message_id: msg.message_id }
      );
    }
    return;
  }

  let source;
  let ext;
  let originalName;
  let kind;
  if (Array.isArray(msg.photo) && msg.photo.length) {
    source = msg.photo[msg.photo.length - 1].file_id; // самое крупное разрешение
    ext = ".jpg";
    originalName = "фото";
    kind = "photo";
  } else if (msg.document) {
    source = msg.document.file_id;
    originalName = msg.document.file_name || "файл";
    const dot = originalName.lastIndexOf(".");
    const rawExt = dot >= 0 ? originalName.slice(dot) : "";
    ext = rawExt.replace(/[^A-Za-z0-9.]/g, "").slice(0, 10);
    kind = "file";
  } else {
    return;
  }

  // Скачиваем вложение в KV (имя — случайное, чтобы не перезаписывать)
  let media = null;
  try {
    const fname = crypto.randomUUID().replace(/-/g, "").slice(0, 16) + (ext.startsWith(".") ? ext : "");
    const { bytes, contentType } = await tg.download(source, originalName);
    await store.put(`media:${fname}`, bytes, { metadata: { contentType } });
    media = { type: kind, file: fname, name: originalName };
  } catch (err) {
    console.error(`не удалось скачать вложение ${originalName}`, err);
  }

  const entry = await addHomework(store, {
    subject: parsed.subject,
    task: parsed.task,
    author: fullName(msg.from),
    userId: msg.from?.id ?? null,
    chatId: msg.chat.id,
    media,
  });

  const shown = entry.text.length <= 300 ? entry.text : entry.text.slice(0, 300) + "…";
  const label = media
    ? kind === "photo"
      ? "📷 фото"
      : `📎 ${originalName}`
    : "⚠️ вложение не удалось сохранить";
  await tg.sendMessage(
    chatId,
    `✅ Сохранено · ${entry.subject}\n${shown}\n${label}\n\nВсе задания — на сайте, там же фильтр по предметам.`,
    { reply_markup: siteKb(env), reply_to_message_id: msg.message_id }
  );
}

// --- callback-кнопки ---

async function onCallback(env, store, tg, cb) {
  const data = cb.data || "";
  const chatId = cb.message?.chat?.id;
  const messageId = cb.message?.message_id;
  const isAdmin = cb.from?.id === ADMIN_ID;

  if (data === "schedule_current") {
    await safeAnswer(tg, cb.id, { text: "Загружаю расписание…" });
    await sendCurrentSchedule(tg, chatId);
    return;
  }

  if (data === "menu_duty_today") {
    const { names } = await getCurrentPair(store);
    await tg.sendMessage(chatId, dutyText(names, dutyDateLabel()), markdown());
    await safeAnswer(tg, cb.id);
    return;
  }

  if (data === "menu_replace_0" || data === "menu_replace_1") {
    if (!isAdmin) {
      await safeAnswer(tg, cb.id, { text: "⛔ Только администратор.", show_alert: true });
      return;
    }
    const pos = data.endsWith("0") ? 0 : 1;
    try {
      await askReplace(env, store, tg, chatId, pos, { alert: true });
    } catch (err) {
      if (String(err.message).includes("НЕТ_КАНДИДАТОВ")) {
        await safeAnswer(tg, cb.id, { text: "Не удалось найти кандидатов.", show_alert: true });
        return;
      }
      throw err;
    }
    await safeAnswer(tg, cb.id);
    return;
  }

  if (data.startsWith("do_")) {
    if (!isAdmin) {
      await safeAnswer(tg, cb.id, { text: "⛔ Только администратор.", show_alert: true });
      return;
    }
    const parts = data.split("_");
    const pos = Number(parts[1]);
    const newIdx = Number(parts[2]);
    const { names, indices } = await getCurrentPair(store);
    const oldName = names[pos];
    const newName = DUTY_LIST[newIdx];
    names[pos] = newName;
    indices[pos] = newIdx;
    await saveCurrentPair(store, { names, indices });
    await tg.editMessageText(
      chatId,
      messageId,
      `✅ *${oldName}* заменён на *${newName}*`,
      markdown()
    );
    await safeAnswer(tg, cb.id, { text: `Заменено на ${newName}` });
    return;
  }

  if (data === "cancel") {
    await tg.editMessageText(chatId, messageId, "❌ Замена отменена.");
    await safeAnswer(tg, cb.id);
    return;
  }

  if (data === "menu_settings") {
    if (!isAdmin) {
      await safeAnswer(tg, cb.id, { text: "⛔ Только администратор.", show_alert: true });
      return;
    }
    const enabled = await isEnabled(store);
    const status = enabled ? "🟢 ВКЛ" : "🔴 ВЫКЛ";
    await tg.sendMessage(chatId, `Текущий статус: ${status}`, {
      reply_markup: settingsKb(enabled),
    });
    await safeAnswer(tg, cb.id);
    return;
  }

  if (data === "toggle_bot") {
    if (!isAdmin) {
      await safeAnswer(tg, cb.id, { text: "⛔ Только администратор.", show_alert: true });
      return;
    }
    const enabled = !(await isEnabled(store));
    await setEnabled(store, enabled);
    const status = enabled ? "🟢 ВКЛ" : "🔴 ВЫКЛ";
    await tg.editMessageText(chatId, messageId, `Статус изменён: ${status}`, {
      reply_markup: settingsKb(enabled),
    });
    await safeAnswer(tg, cb.id, { text: "Готово!" });
    return;
  }

  if (data === "main_menu") {
    const enabled = await isEnabled(store);
    // Меню-клавиатура уже внизу чата — инлайн-кнопки не нужны
    await tg.editMessageText(chatId, messageId, mainText(enabled), markdown());
    await safeAnswer(tg, cb.id);
    return;
  }

  await safeAnswer(tg, cb.id, { text: "Неизвестная команда." });
}

// --- вход ---

export async function handleUpdate(env, store, tg, update) {
  try {
    if (update.callback_query) {
      await onCallback(env, store, tg, update.callback_query);
      return;
    }
    const msg = update.message;
    if (!msg) return;
    if (msg.text && msg.text.startsWith("/")) {
      await onCommand(env, store, tg, msg);
      return;
    }
    if (msg.text) {
      await onText(env, store, tg, msg);
      return;
    }
    if (msg.photo || msg.document) {
      await onMedia(env, store, tg, msg);
    }
  } catch (err) {
    console.error("ошибка обработки апдейта", err);
  }
}
