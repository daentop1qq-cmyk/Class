import test from "node:test";
import assert from "node:assert/strict";

import {
  formatSchedule,
  scheduleDigest,
  getCurrentSchedule,
} from "../src/schedule.js";

test("formatSchedule: заголовок и строки уроков", () => {
  // 2026-12-21 (понедельник) 09:00 UTC = 14:00 в Екатеринбурге, тот же день
  const schedule = {
    day: "2026-12-21T09:00:00.000Z",
    times: ["08:30-09:20", "09:30-10:20", "10:30-11:20"],
    lessons: [
      [["Математика", ["201"]], ["Русский", "205"]],
      [],
      [["Физика", []]],
    ],
  };
  const text = formatSchedule(schedule);
  const lines = text.split("\n");
  assert.equal(lines[0], "10Т понедельник, 21 декабря");
  assert.equal(lines[1], "08:30-09:20 Математика 201 / Русский 205");
  assert.equal(lines[2], "10:30-11:20 Физика"); // пустой слот пропущен
  assert.equal(lines.length, 3);
});

test("scheduleDigest: одинаковое расписание — одинаковый отпечаток", async () => {
  const base = {
    day: "2026-12-21T09:00:00.000Z",
    times: ["08:30-09:20"],
    lessons: [[["Математика", ["201"]]]],
    lastUpdated: "2026-12-20T10:00:00Z", // без правок не влияет
  };
  const same = { ...base, lastUpdated: "2026-12-21T10:00:00Z" };
  const changed = { ...base, lessons: [[["Алгебра", ["201"]]]] };

  const d1 = await scheduleDigest(base);
  const d2 = await scheduleDigest(same);
  const d3 = await scheduleDigest(changed);
  assert.equal(d1, d2);
  assert.notEqual(d1, d3);
  assert.match(d1, /^[0-9a-f]{64}$/);
});

test("getCurrentSchedule: сегодня > ближайшее будущее > самое новое", () => {
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Yekaterinburg",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const [y, m, d] = today.split("-").map(Number);

  const past = { day: `${y - 1}-01-10T09:00:00.000Z` };
  const now = { day: `${y}-${m}-${d}T09:00:00.000Z` };
  const future = { day: `${y}-${m}-${d + 1}T09:00:00.000Z` };

  assert.equal(getCurrentSchedule([past, now, future]), now);
  assert.equal(getCurrentSchedule([past, future]), future);
  assert.equal(getCurrentSchedule([past]), past);
  assert.equal(getCurrentSchedule([]), null);
});
