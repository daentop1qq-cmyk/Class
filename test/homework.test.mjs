import test from "node:test";
import assert from "node:assert/strict";

import { parseHomework, addHomework, listEntries, listSubjects, purgeExpired, mediaKey } from "../src/homework.js";
import { memoryStore } from "../src/store.js";

test("parseHomework: понимает «предмет: задание»", () => {
  assert.deepEqual(parseHomework("русский: параграф 5, упр. 3"), {
    subject: "русский",
    task: "параграф 5, упр. 3",
  });
  assert.deepEqual(parseHomework("Математика: решить задачу №12"), {
    subject: "математика",
    task: "решить задачу №12",
  });
  assert.deepEqual(parseHomework("алгебра и геометрия — упр. 4"), {
    subject: "алгебра и геометрия",
    task: "упр. 4",
  });
  assert.deepEqual(parseHomework("физика - лабораторная работа"), {
    subject: "физика",
    task: "лабораторная работа",
  });
});

test("parseHomework: отклоняет переписку и мусор", () => {
  const rejected = [
    "просто сообщение без двоеточия",
    ": без предмета",
    "предмет:",
    "/start",
    "Привет: как дела?",
    "что задали: вообще непонятно!",
    "",
  ];
  for (const text of rejected) {
    assert.equal(parseHomework(text), null, JSON.stringify(text));
  }
});

test("mediaKey: путь вида ../ схлопывается в имя файла", () => {
  assert.equal(mediaKey("../../etc/passwd"), "media:passwd");
  assert.equal(mediaKey("homework_demo.jpg"), "media:homework_demo.jpg");
});

test("add/list/subjects: порядок и фильтр по предмету", async () => {
  const store = memoryStore();
  await addHomework(store, { subject: "русский", task: "задание 1", author: "Анна" });
  await addHomework(store, { subject: "математика", task: "задание 2", author: "Пётр" });

  const all = await listEntries(store);
  assert.equal(all.length, 2);
  assert.equal(all[0].subject, "математика"); // новые сверху
  assert.equal(all[1].author, "Анна");

  const onlyRu = await listEntries(store);
  assert.equal((await listSubjects(store)).join(","), "математика,русский");
  assert.equal(onlyRu.length, 2);
});

test("purge: записи старше 14 дней удаляются вместе с вложениями", async () => {
  const store = memoryStore();
  const old = new Date(Date.now() - 15 * 86400000).toISOString();
  const fresh = new Date().toISOString();
  await store.put("hw:entries", [
    { id: 1, subject: "русский", text: "старое", created_at: old, media: { type: "photo", file: "old.jpg", name: "фото" } },
    { id: 2, subject: "математика", text: "свежее", created_at: fresh, media: { type: "file", file: "new.jpg", name: "дз.pdf" } },
    { id: 3, subject: "физика", text: "без даты", created_at: "не-дата", media: null },
  ]);
  await store.put("media:old.jpg", "OLD");
  await store.put("media:new.jpg", "NEW");

  const removed = await purgeExpired(store);
  assert.equal(removed, 1);

  const left = await listEntries(store);
  assert.deepEqual(left.map((e) => e.id).sort(), [2, 3]);
  assert.equal(await store.getText("media:old.jpg"), null); // файл удалился
  assert.equal(await store.getText("media:new.jpg"), "NEW"); // свежий остался

  assert.equal(await purgeExpired(store), 0); // идемпотентно
});
