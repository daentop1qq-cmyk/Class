import asyncio
import hashlib
import json
import logging
import os
import uuid
from datetime import datetime
from zoneinfo import ZoneInfo

import truststore

truststore.inject_into_ssl()

import aiohttp
from aiogram import Bot, Dispatcher, types, F
from aiogram.filters import Command
from aiogram.types import (
    InlineKeyboardMarkup, InlineKeyboardButton, ReplyKeyboardRemove
)
from apscheduler.schedulers.asyncio import AsyncIOScheduler

from config import (
    BOT_TOKEN, ADMIN_ID, GROUP_CHAT_ID, RECIPIENTS,
    DUTY_LIST, TIMEZONE, SEND_TIME_HOUR, SEND_TIME_MINUTE,
    SCHEDULE_API_URL, SCHEDULE_CLASS, SCHEDULE_POLL_SECONDS,
    SCHEDULE_TIMEZONE, WEB_URL, HOMEWORK_RETENTION_DAYS
)
from homework import parse_homework, add_homework, purge_expired, MEDIA_DIR
from webapp import start_web, stop_web

logging.basicConfig(level=logging.INFO)

# Прокси не используется: бот подключается напрямую.
bot = Bot(token=BOT_TOKEN)
dp = Dispatcher()
scheduler = AsyncIOScheduler(timezone=TIMEZONE)

# --- ФАЙЛЫ СОСТОЯНИЯ ---
QUEUE_FILE = "queue.json"       # Индекс для авто-рассылки (не меняется логикой расписания)
CURRENT_FILE = "current.json"   # Текущая активная пара (с заменами)
SCHEDULE_STATE_FILE = "schedule_state.json"

IS_ENABLED = True

MONTHS_RU = (
    "января", "февраля", "марта", "апреля", "мая", "июня",
    "июля", "августа", "сентября", "октября", "ноября", "декабря"
)
WEEKDAYS_RU = (
    "понедельник", "вторник", "среда", "четверг", "пятница",
    "суббота", "воскресенье"
)
SCHEDULE_TZ = ZoneInfo(SCHEDULE_TIMEZONE)
SCHEDULE_HTTP_TIMEOUT = aiohttp.ClientTimeout(total=20)

# Все действия находятся в inline-кнопках, поле ввода в чате остаётся свободным.
main_kb = InlineKeyboardMarkup(inline_keyboard=[
    [InlineKeyboardButton(text="📚 Текущее расписание", callback_data="schedule_current")],
    [InlineKeyboardButton(text="📅 Дежурные сегодня", callback_data="menu_duty_today")],
    [
        InlineKeyboardButton(text="🔄 Заменить 1-го", callback_data="menu_replace_0"),
        InlineKeyboardButton(text="🔄 Заменить 2-го", callback_data="menu_replace_1")
    ],
    [InlineKeyboardButton(text="📚 Домашние задания", url=WEB_URL)],
    [InlineKeyboardButton(text="⚙️ Настройки", callback_data="menu_settings")]
])

schedule_kb = InlineKeyboardMarkup(inline_keyboard=[
    [InlineKeyboardButton(text="📚 Текущее расписание", callback_data="schedule_current")]
])

# --- РАБОТА С ФАЙЛАМИ ---

def load_json(path, default):
    if not os.path.exists(path):
        return default
    try:
        with open(path, 'r', encoding='utf-8') as f:
            content = f.read()
            if not content:
                return default
            return json.loads(content)
    except:
        return default

def save_json(path, data):
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False)

def get_queue_index():
    data = load_json(QUEUE_FILE, {"index": 0})
    return data.get("index", 0)

def save_queue_index(idx):
    save_json(QUEUE_FILE, {"index": idx})

def get_current_pair():
    """Возвращает текущую пару [имя1, имя2] и их индексы [idx1, idx2]"""
    data = load_json(CURRENT_FILE, None)
    if data and "names" in data and len(data["names"]) == 2:
        return data["names"], data["indices"]

    # Если файла нет — берём из очереди
    idx = get_queue_index()
    names = []
    indices = []
    for i in range(2):
        cur = (idx + i) % len(DUTY_LIST)
        names.append(DUTY_LIST[cur])
        indices.append(cur)

    save_json(CURRENT_FILE, {"names": names, "indices": indices})
    return names, indices

def save_current_pair(names, indices):
    save_json(CURRENT_FILE, {"names": names, "indices": indices})

def reset_current_pair():
    if os.path.exists(CURRENT_FILE):
        os.remove(CURRENT_FILE)

# --- ПОИСК КАНДИДАТОВ НА ЗАМЕНУ ---

def get_candidates(exclude_names):
    """Возвращает 2 кандидатов на замену, которых нет в exclude_names"""
    queue_idx = get_queue_index()
    candidates = []
    temp_idx = (queue_idx + 2) % len(DUTY_LIST)
    checked = 0

    while len(candidates) < 2 and checked < len(DUTY_LIST):
        name = DUTY_LIST[temp_idx]
        if name not in exclude_names:
            candidates.append((name, temp_idx))
        temp_idx = (temp_idx + 1) % len(DUTY_LIST)
        checked += 1

    return candidates

# --- СИНХРОНИЗАЦИЯ РАСПИСАНИЯ ИЗ API ---

async def fetch_latest_schedules():
    """Загружает последние десять записей расписания (по пять на страницу API)."""
    records_by_day = {}
    async with aiohttp.ClientSession(timeout=SCHEDULE_HTTP_TIMEOUT) as session:
        page = 1
        while len(records_by_day) < 10 and page <= 2:
            async with session.get(
                SCHEDULE_API_URL,
                params={"class": SCHEDULE_CLASS, "page": page}
            ) as response:
                response.raise_for_status()
                records = await response.json(content_type=None)

            if not isinstance(records, list) or not records:
                break
            for record in records:
                if isinstance(record, dict) and record.get("day"):
                    records_by_day[str(record["day"])] = record
            page += 1

    return sorted(records_by_day.values(), key=lambda item: item["day"], reverse=True)[:10]


def schedule_day(schedule):
    day = datetime.fromisoformat(str(schedule["day"]).replace("Z", "+00:00"))
    return day.astimezone(SCHEDULE_TZ)


def format_schedule(schedule):
    """Форматирует расписание по образцу: дата, время, предмет и кабинет."""
    local_day = schedule_day(schedule)
    heading = (
        f"{SCHEDULE_CLASS} {WEEKDAYS_RU[local_day.weekday()]}, "
        f"{local_day.day} {MONTHS_RU[local_day.month - 1]}"
    )
    lines = [heading]
    times = schedule.get("times", [])
    lessons = schedule.get("lessons", [])

    for index, time_range in enumerate(times):
        slot = lessons[index] if index < len(lessons) else []
        descriptions = []
        for lesson in slot or []:
            if not isinstance(lesson, (list, tuple)) or not lesson:
                continue
            subject = str(lesson[0]).strip()
            rooms = lesson[1] if len(lesson) > 1 else []
            if isinstance(rooms, str):
                rooms = [rooms]
            room_text = ", ".join(str(room).strip() for room in (rooms or []) if str(room).strip())
            if subject:
                descriptions.append(f"{subject} {room_text}".rstrip())
        if descriptions:
            lines.append(f"{time_range} {' / '.join(descriptions)}")

    return "\n".join(lines)


def schedule_digest(schedule):
    # lastUpdated меняется даже без реальной правки уроков; сравниваем само расписание.
    content = {key: schedule.get(key) for key in ("day", "times", "lessons")}
    encoded = json.dumps(content, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


def save_schedule_state(state):
    temporary_path = f"{SCHEDULE_STATE_FILE}.tmp"
    with open(temporary_path, "w", encoding="utf-8") as state_file:
        json.dump(state, state_file, ensure_ascii=False)
    os.replace(temporary_path, SCHEDULE_STATE_FILE)


def load_schedule_state():
    state = load_json(SCHEDULE_STATE_FILE, {"initialized": False, "schedules": {}})
    if not isinstance(state, dict) or not isinstance(state.get("schedules"), dict):
        return {"initialized": False, "schedules": {}}
    state.setdefault("initialized", False)
    return state


async def deliver_schedule(schedule, saved_record, digest):
    """Публикует новое расписание или редактирует публикации с изменившимися данными."""
    text = format_schedule(schedule)
    old_digest = saved_record.get("hash")
    is_new = old_digest is None
    needs_update = old_digest != digest or saved_record.get("pending", False)
    message_ids = saved_record.setdefault("message_ids", {})
    all_delivered = True

    if not is_new and not needs_update:
        return saved_record

    for chat_id in dict.fromkeys(RECIPIENTS):
        chat_key = str(chat_id)
        message_id = message_ids.get(chat_key)
        try:
            if message_id is None:
                message = await bot.send_message(
                    chat_id=chat_id, text=text, reply_markup=schedule_kb
                )
                message_ids[chat_key] = message.message_id
            elif old_digest != digest or saved_record.get("pending", False):
                try:
                    await bot.edit_message_text(
                        chat_id=chat_id,
                        message_id=message_id,
                        text=text,
                        reply_markup=schedule_kb
                    )
                except Exception as edit_error:
                    if "message is not modified" not in str(edit_error).lower():
                        # Если Telegram не даёт изменить старое сообщение, публикуем актуальную версию.
                        message = await bot.send_message(
                            chat_id=chat_id, text=text, reply_markup=schedule_kb
                        )
                        message_ids[chat_key] = message.message_id
        except Exception:
            all_delivered = False
            logging.exception("Не удалось доставить расписание в чат %s", chat_id)

    saved_record["hash"] = digest
    saved_record["pending"] = not all_delivered
    return saved_record


async def sync_schedules():
    """Опрос API: новые даты отправляются, изменения редактируют прежние сообщения."""
    try:
        schedules = await fetch_latest_schedules()
        if not schedules:
            logging.warning("API не вернуло расписание класса %s", SCHEDULE_CLASS)
            return

        state = load_schedule_state()
        saved_schedules = state["schedules"]
        first_run = not state["initialized"]

        # При первом запуске публикуем только самое новое расписание, не всю историю.
        newest_day = str(schedules[0]["day"])
        if first_run:
            for schedule in schedules:
                day_key = str(schedule["day"])
                record = {"hash": None, "message_ids": {}, "pending": False}
                if day_key == newest_day:
                    record = await deliver_schedule(schedule, record, schedule_digest(schedule))
                else:
                    record["hash"] = schedule_digest(schedule)
                saved_schedules[day_key] = record
        else:
            for schedule in sorted(schedules, key=lambda item: item["day"]):
                day_key = str(schedule["day"])
                digest = schedule_digest(schedule)
                record = saved_schedules.get(
                    day_key, {"hash": None, "message_ids": {}, "pending": False}
                )
                saved_schedules[day_key] = await deliver_schedule(schedule, record, digest)

        state["initialized"] = True
        save_schedule_state(state)
    except Exception:
        logging.exception("Ошибка проверки расписания через API")


def get_current_schedule(schedules):
    """Выбирает расписание на сегодня, иначе ближайшее будущее, иначе самое новое."""
    if not schedules:
        return None
    today = datetime.now(SCHEDULE_TZ).date()
    dated = [(schedule_day(schedule).date(), schedule) for schedule in schedules]
    for day, schedule in dated:
        if day == today:
            return schedule
    upcoming = [(day, schedule) for day, schedule in dated if day > today]
    if upcoming:
        return min(upcoming, key=lambda item: item[0])[1]
    return max(dated, key=lambda item: item[0])[1]


# --- ОТПРАВКА СООБЩЕНИЯ ---

async def send_daily_duty(is_auto=False):
    """Отправляет сообщение о дежурных во все чаты из RECIPIENTS"""
    global IS_ENABLED

    if is_auto:
        if not IS_ENABLED:
            print("⏸ Бот выключен, рассылка пропущена.")
            return

        now = datetime.now()
        if now.weekday() > 4:
            print("📅 Выходной, рассылка пропущена.")
            return

        # Для авто-рассылки: берём из очереди, сдвигаем её
        idx = get_queue_index()
        names = []
        indices = []
        for i in range(2):
            cur = (idx + i) % len(DUTY_LIST)
            names.append(DUTY_LIST[cur])
            indices.append(cur)

        save_queue_index((idx + 2) % len(DUTY_LIST))
        save_current_pair(names, indices)
    else:
        # Для ручной кнопки — берём текущую пару
        names, indices = get_current_pair()

    now = datetime.now()
    text = (
        f"🔔 *Дежурные на сегодня ({now.strftime('%d.%m')})*\n\n"
        f"👥 {names[0]}\n"
        f"👥 {names[1]}"
    )

    for chat_id in RECIPIENTS:
        try:
            await bot.send_message(chat_id=chat_id, text=text, parse_mode="Markdown")
            print(f"✅ Отправлено в чат {chat_id}: {names}")
        except Exception as e:
            print(f"❌ Ошибка отправки в {chat_id}: {e}")

# --- ХЕНДЛЕРЫ КОМАНД ---

@dp.message(Command("start"))
async def cmd_start(message: types.Message):
    # Убираем старую постоянную клавиатуру-ответ, которая мешала печатать в группе.
    await message.answer("Клавиатура убрана — меню теперь под сообщением.", reply_markup=ReplyKeyboardRemove())
    status = "🟢 ВКЛ" if IS_ENABLED else "🔴 ВЫКЛ"
    await message.answer(
        f"🤖 *Бот дежурств*\n\n"
        f"Статус: {status}\n\n"
        f"Выберите действие:",
        reply_markup=main_kb,
        parse_mode="Markdown"
    )


@dp.callback_query(F.data == "schedule_current")
async def current_schedule_callback(callback: types.CallbackQuery):
    await callback.answer("Загружаю расписание…")
    try:
        schedule = get_current_schedule(await fetch_latest_schedules())
        if schedule is None:
            return await callback.message.answer(
                f"В API пока нет расписания для класса {SCHEDULE_CLASS}."
            )
        await callback.message.answer(format_schedule(schedule), reply_markup=schedule_kb)
    except Exception:
        logging.exception("Не удалось показать текущее расписание")
        await callback.message.answer("Не удалось загрузить расписание. Попробуйте немного позже.")


@dp.callback_query(F.data == "menu_duty_today")
async def menu_duty_today(callback: types.CallbackQuery):
    names, _ = get_current_pair()
    now = datetime.now()
    await callback.message.answer(
        f"🔔 *Дежурные на сегодня ({now.strftime('%d.%m')})*\n\n👥 {names[0]}\n👥 {names[1]}",
        parse_mode="Markdown"
    )
    await callback.answer()


@dp.callback_query(F.data.in_({"menu_replace_0", "menu_replace_1"}))
async def menu_replace(callback: types.CallbackQuery):
    if callback.from_user.id != ADMIN_ID:
        return await callback.answer("⛔ Только администратор.", show_alert=True)

    pos = 0 if callback.data == "menu_replace_0" else 1
    names, _ = get_current_pair()
    candidates = get_candidates(names)
    if len(candidates) < 2:
        return await callback.answer("Не удалось найти кандидатов.", show_alert=True)

    kb = InlineKeyboardMarkup(inline_keyboard=[
        [InlineKeyboardButton(text=f"✅ {candidates[0][0]}", callback_data=f"do_{pos}_{candidates[0][1]}")],
        [InlineKeyboardButton(text=f"✅ {candidates[1][0]}", callback_data=f"do_{pos}_{candidates[1][1]}")],
        [InlineKeyboardButton(text="❌ Отмена", callback_data="cancel")]
    ])
    await callback.message.answer(
        f"Кого поставить вместо *{names[pos]}*?", reply_markup=kb, parse_mode="Markdown"
    )
    await callback.answer()


@dp.callback_query(F.data == "menu_settings")
async def menu_settings(callback: types.CallbackQuery):
    if callback.from_user.id != ADMIN_ID:
        return await callback.answer("⛔ Только администратор.", show_alert=True)
    status = "🟢 ВКЛ" if IS_ENABLED else "🔴 ВЫКЛ"
    kb = InlineKeyboardMarkup(inline_keyboard=[
        [InlineKeyboardButton(
            text="🔴 Выключить" if IS_ENABLED else "🟢 Включить",
            callback_data="toggle_bot"
        )],
        [InlineKeyboardButton(text="↩️ В меню", callback_data="main_menu")]
    ])
    await callback.message.answer(f"Текущий статус: {status}", reply_markup=kb)
    await callback.answer()


@dp.callback_query(F.data == "main_menu")
async def back_to_main_menu(callback: types.CallbackQuery):
    status = "🟢 ВКЛ" if IS_ENABLED else "🔴 ВЫКЛ"
    await callback.message.edit_text(
        f"🤖 *Бот дежурств*\n\nСтатус: {status}\n\nВыберите действие:",
        reply_markup=main_kb,
        parse_mode="Markdown"
    )
    await callback.answer()


@dp.message(F.text == "📅 Дежурные сегодня")
async def show_today(message: types.Message):
    """Отправляет дежурных во все чаты"""
    names, indices = get_current_pair()

    now = datetime.now()
    text = (
        f"🔔 *Дежурные на сегодня ({now.strftime('%d.%m')})*\n\n"
        f"👥 {names[0]}\n"
        f"👥 {names[1]}"
    )

    # Отправляем во все чаты
    for chat_id in RECIPIENTS:
        try:
            await bot.send_message(chat_id=chat_id, text=text, parse_mode="Markdown")
        except Exception as e:
            print(f"❌ Ошибка отправки в {chat_id}: {e}")

    # В личку админа — дополнительное сообщение о том, что всё отправлено
    if message.from_user.id == ADMIN_ID:
        await message.answer("✅ Сообщение отправлено в группу и тебе в личку.")

@dp.message(F.text == "🔄 Заменить 1-го")
async def replace_first(message: types.Message):
    """Показывает кандидатов на замену первого дежурного"""
    if message.from_user.id != ADMIN_ID:
        return await message.answer("⛔ Только администратор.")

    names, indices = get_current_pair()
    candidates = get_candidates(names)

    if len(candidates) < 2:
        return await message.answer("⚠️ Не удалось найти кандидатов.")

    kb = InlineKeyboardMarkup(inline_keyboard=[
        [InlineKeyboardButton(
            text=f"✅ {candidates[0][0]}",
            callback_data=f"do_0_{candidates[0][1]}"
        )],
        [InlineKeyboardButton(
            text=f"✅ {candidates[1][0]}",
            callback_data=f"do_0_{candidates[1][1]}"
        )],
        [InlineKeyboardButton(text="❌ Отмена", callback_data="cancel")]
    ])

    await message.answer(
        f"Кого поставить вместо *{names[0]}*?",
        reply_markup=kb,
        parse_mode="Markdown"
    )

@dp.message(F.text == "🔄 Заменить 2-го")
async def replace_second(message: types.Message):
    """Показывает кандидатов на замену второго дежурного"""
    if message.from_user.id != ADMIN_ID:
        return await message.answer("⛔ Только администратор.")

    names, indices = get_current_pair()
    candidates = get_candidates(names)

    if len(candidates) < 2:
        return await message.answer("⚠️ Не удалось найти кандидатов.")

    kb = InlineKeyboardMarkup(inline_keyboard=[
        [InlineKeyboardButton(
            text=f"✅ {candidates[0][0]}",
            callback_data=f"do_1_{candidates[0][1]}"
        )],
        [InlineKeyboardButton(
            text=f"✅ {candidates[1][0]}",
            callback_data=f"do_1_{candidates[1][1]}"
        )],
        [InlineKeyboardButton(text="❌ Отмена", callback_data="cancel")]
    ])

    await message.answer(
        f"Кого поставить вместо *{names[1]}*?",
        reply_markup=kb,
        parse_mode="Markdown"
    )

@dp.message(F.text == "⚙️ Настройки")
async def settings_menu(message: types.Message):
    if message.from_user.id != ADMIN_ID:
        return await message.answer("⛔ Только администратор.")

    status = "🟢 ВКЛ" if IS_ENABLED else "🔴 ВЫКЛ"
    kb = InlineKeyboardMarkup(inline_keyboard=[
        [InlineKeyboardButton(
            text="🔴 Выключить" if IS_ENABLED else "🟢 Включить",
            callback_data="toggle_bot"
        )]
    ])
    await message.answer(f"Текущий статус: {status}", reply_markup=kb)

# --- ОБРАБОТКА INLINE-КНОПОК ---

@dp.callback_query(F.data.startswith("do_"))
async def do_replace(callback: types.CallbackQuery):
    """Выполняет замену"""
    if callback.from_user.id != ADMIN_ID:
        return await callback.answer("⛔ Только администратор.", show_alert=True)

    parts = callback.data.split("_")
    pos = int(parts[1])        # 0 или 1 — кого меняем
    new_idx = int(parts[2])    # индекс нового человека в DUTY_LIST

    names, indices = get_current_pair()
    old_name = names[pos]
    new_name = DUTY_LIST[new_idx]

    # Обновляем текущую пару
    names[pos] = new_name
    indices[pos] = new_idx
    save_current_pair(names, indices)

    # Редактируем сообщение
    await callback.message.edit_text(
        f"✅ *{old_name}* заменён на *{new_name}*",
        parse_mode="Markdown"
    )
    await callback.answer(f"Заменено на {new_name}")

@dp.callback_query(F.data == "cancel")
async def cancel_replace(callback: types.CallbackQuery):
    await callback.message.edit_text("❌ Замена отменена.")
    await callback.answer()

@dp.callback_query(F.data == "toggle_bot")
async def toggle_bot(callback: types.CallbackQuery):
    global IS_ENABLED
    if callback.from_user.id != ADMIN_ID:
        return await callback.answer("⛔ Только администратор.", show_alert=True)

    IS_ENABLED = not IS_ENABLED
    status = "🟢 ВКЛ" if IS_ENABLED else "🔴 ВЫКЛ"
    settings_kb = InlineKeyboardMarkup(inline_keyboard=[
        [InlineKeyboardButton(
            text="🔴 Выключить" if IS_ENABLED else "🟢 Включить",
            callback_data="toggle_bot"
        )],
        [InlineKeyboardButton(text="↩️ В меню", callback_data="main_menu")]
    ])
    await callback.message.edit_text(f"Статус изменён: {status}", reply_markup=settings_kb)
    await callback.answer("Готово!")

# --- ДОМАШНИЕ ЗАДАНИЯ: «предмет: задание» → сайт ---

@dp.message(F.text)
async def save_homework(message: types.Message):
    """Любое сообщение вида «русский: задание такое-то» сохраняется на сайт.

    Обработчик регистрируется последним: пока текст не похож на
    «предмет: задание», сообщение остаётся без внимания.
    """
    parsed = parse_homework(message.text)
    if parsed is None:
        return

    subject, task = parsed
    entry = add_homework(
        subject, task,
        author=message.from_user.full_name,
        user_id=message.from_user.id,
        chat_id=message.chat.id,
    )

    kb = InlineKeyboardMarkup(inline_keyboard=[
        [InlineKeyboardButton(text="🌐 Открыть сайт", url=WEB_URL)]
    ])
    shown = entry["text"] if len(entry["text"]) <= 300 else entry["text"][:300] + "…"
    await message.answer(
        f"✅ Сохранено · {entry['subject']}\n{shown}\n\n"
        f"Все задания — на сайте, там же фильтр по предметам.",
        reply_markup=kb,
        reply_to_message_id=message.message_id
    )


@dp.message(F.photo | F.document)
async def save_homework_media(message: types.Message):
    """Фото или файл с подписью «предмет: задание» сохраняется вместе с вложением.

    Без подписи в группе молчим (чтобы не мешать переписке), в личке — подсказываем.
    """
    parsed = parse_homework(message.caption or "")
    if parsed is None:
        if message.media_group_id is None and message.chat.type == "private":
            await message.answer(
                "Чтобы сохранить фото или файл, подпишите его:\n"
                "русский: параграф 5, упр. 3"
            )
        return

    subject, task = parsed

    if message.photo:
        source = message.photo[-1].file_id   # самое крупное разрешение
        ext, original_name, kind = ".jpg", "фото", "photo"
    else:
        document = message.document
        source = document.file_id
        original_name = document.file_name or "файл"
        ext = os.path.splitext(original_name)[1]
        ext = "".join(ch for ch in ext if ch.isalnum() or ch == ".")[:10]
        kind = "file"

    # Скачиваем вложение в media/ (имя — случайное, чтобы не перезаписывать)
    os.makedirs(MEDIA_DIR, exist_ok=True)
    fname = uuid.uuid4().hex + (ext if ext.startswith(".") else "")
    media = None
    try:
        await bot.download(source, destination=os.path.join(MEDIA_DIR, fname))
        media = {"type": kind, "file": fname, "name": original_name}
    except Exception:
        logging.exception("Не удалось скачать вложение %s", original_name)

    entry = add_homework(
        subject, task,
        author=message.from_user.full_name,
        user_id=message.from_user.id,
        chat_id=message.chat.id,
        media=media,
    )

    kb = InlineKeyboardMarkup(inline_keyboard=[
        [InlineKeyboardButton(text="🌐 Открыть сайт", url=WEB_URL)]
    ])
    shown = entry["text"] if len(entry["text"]) <= 300 else entry["text"][:300] + "…"
    if media:
        label = "📷 фото" if kind == "photo" else f"📎 {original_name}"
    else:
        label = "⚠️ вложение не удалось сохранить"
    await message.answer(
        f"✅ Сохранено · {entry['subject']}\n{shown}\n{label}\n\n"
        f"Все задания — на сайте, там же фильтр по предметам.",
        reply_markup=kb,
        reply_to_message_id=message.message_id
    )

# --- ЗАПУСК ---

def purge_homework_job():
    """Чистка заданий старше HOMEWORK_RETENTION_DAYS дней (вызывается по расписанию)."""
    removed = purge_expired()
    if removed:
        print(f"🧹 Удалено заданий старше {HOMEWORK_RETENTION_DAYS} дней: {removed}")

async def auto_send():
    """Функция для авто-рассылки по расписанию"""
    await send_daily_duty(is_auto=True)

async def main():
    reset_current_pair()

    # Сайт с домашними заданиями живёт в том же процессе, что и бот.
    try:
        await start_web()
    except Exception:
        logging.exception("Не удалось запустить сайт с домашними заданиями")

    # Сразу убираем задания, которым больше двух недель, и повторяем каждый день.
    purge_homework_job()

    # Сразу загружаем актуальные данные, затем регулярно проверяем новые и исправления.
    await sync_schedules()
    scheduler.add_job(
        sync_schedules,
        'interval',
        seconds=SCHEDULE_POLL_SECONDS,
        max_instances=1,
        coalesce=True
    )
    scheduler.add_job(auto_send, 'cron', hour=SEND_TIME_HOUR, minute=SEND_TIME_MINUTE)
    scheduler.add_job(purge_homework_job, 'cron', hour=4, minute=30)
    scheduler.start()

    print("🚀 Бот запущен.")
    print(f"📢 Рассылка пойдёт в: {RECIPIENTS}")
    try:
        await dp.start_polling(bot)
    finally:
        await stop_web()

if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        print("🛑 Стоп.")