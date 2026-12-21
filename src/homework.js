// Домашние задания: разбор «предмет: задание», хранение, очистка старше 14 дней.

import { HOMEWORK_RETENTION_DAYS } from "./config.js";

const HOMEWORK_KEY = "hw:entries";
const MEDIA_PREFIX = "media:";
const MAX_ENTRIES = 1000;
// «предмет» — короткая запись без двоеточия внутри
const SUBJECT_RE = /^[^\s:][^:]{0,49}$/;
const SEPARATOR_RE = /\s*[:—–]\s*|\s+-\s+/;

function basename(path) {
  return String(path).split(/[\\/]/).pop() || "";
}

/** Ключ KV для вложения; путь вида ../ схлопывается в имя файла. */
export function mediaKey(fname) {
  return MEDIA_PREFIX + basename(fname);
}

/** Разбирает «предмет: задание». Возвращает {subject, task} или null. */
export function parseHomework(text) {
  if (!text) return null;
  const raw = text.trim();
  if (raw.length > 2000) return null;
  if (raw.startsWith("/")) return null;

  const match = raw.match(SEPARATOR_RE);
  if (!match) return null;

  const subject = raw.slice(0, match.index).trim().toLowerCase();
  const task = raw.slice(match.index + match[0].length).trim();

  if (!subject || !task) return null;
  if (!SUBJECT_RE.test(subject)) return null;
  // Предмет не должен быть целым предложением
  if (/[.?!…]$/.test(subject) || subject.split(/\s+/).length > 4) return null;
  if (task.length < 2) return null;
  // Вопросы и восклицания — это переписка, а не задание
  if (/[?!…]$/.test(raw)) return null;

  return { subject, task };
}

/** Все задания, новые сверху (сначала чистит просроченные). */
export async function listEntries(store) {
  await purgeExpired(store);
  const entries = (await store.get(HOMEWORK_KEY)) || [];
  return [...entries].reverse();
}

/** Предметы, по которым уже есть задания (по алфавиту). */
export async function listSubjects(store) {
  await purgeExpired(store);
  const entries = (await store.get(HOMEWORK_KEY)) || [];
  return [...new Set(entries.map((e) => e.subject).filter(Boolean))].sort();
}

/** Сохраняет задание (с опциональным фото/файлом) и возвращает запись. */
export async function addHomework(store, { subject, task, author = "", userId = null, chatId = null, media = null }) {
  await purgeExpired(store);
  const entries = (await store.get(HOMEWORK_KEY)) || [];
  const nextId = entries.length ? entries[entries.length - 1].id + 1 : 1;
  const entry = {
    id: nextId,
    subject: subject.trim().toLowerCase(),
    text: task.trim(),
    author: author.trim(),
    user_id: userId,
    chat_id: chatId,
    media,
    created_at: new Date().toISOString(),
  };
  entries.push(entry);
  // Храним только последние записи, чтобы файл не рос бесконечно
  await store.put(HOMEWORK_KEY, entries.slice(-MAX_ENTRIES));
  return entry;
}

/**
 * Удаляет задания старше HOMEWORK_RETENTION_DAYS вместе с их фото/файлами.
 * Возвращает количество удалённых записей.
 */
export async function purgeExpired(store, { days = HOMEWORK_RETENTION_DAYS, now = Date.now() } = {}) {
  const entries = (await store.get(HOMEWORK_KEY)) || [];
  const cutoff = now - days * 86400000;

  const kept = [];
  const removed = [];
  for (const entry of entries) {
    const created = Date.parse(entry.created_at);
    // запись с непонятной датой не трогаем
    if (!Number.isNaN(created) && created < cutoff) removed.push(entry);
    else kept.push(entry);
  }
  if (!removed.length) return 0;

  await store.put(HOMEWORK_KEY, kept);
  for (const entry of removed) {
    const fname = entry.media && entry.media.file;
    if (fname) await store.delete(mediaKey(fname));
  }
  return removed.length;
}
