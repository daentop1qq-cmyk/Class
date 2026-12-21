"""Хранилище домашних заданий вида «предмет: задание».

Любой текст с двоеточием («русский: параграф 5, упр. 3») сохраняется
здесь и публикуется на сайте, который открывается кнопкой из бота.
"""

import json
import os
import re
from datetime import datetime
from zoneinfo import ZoneInfo

from config import TIMEZONE

HOMEWORK_FILE = "homework.json"
MAX_ENTRIES = 1000

# «предмет» — короткая запись без точки в конце и без знаков вопроса/восклицания
_SUBJECT_RE = re.compile(r"^[^\s:][^:]{0,49}$")
_TZ = ZoneInfo(TIMEZONE)


def _load():
    if not os.path.exists(HOMEWORK_FILE):
        return []
    try:
        with open(HOMEWORK_FILE, "r", encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, list) else []
    except Exception:
        return []


def _save(entries):
    temporary_path = f"{HOMEWORK_FILE}.tmp"
    with open(temporary_path, "w", encoding="utf-8") as f:
        json.dump(entries, f, ensure_ascii=False, indent=2)
    os.replace(temporary_path, HOMEWORK_FILE)


def parse_homework(text):
    """Разбирает «предмет: задание». Возвращает (предмет, задание) или None."""
    if not text:
        return None
    raw = text.strip()
    if len(raw) > 2000:
        return None

    # Делим по первому разделителю: «:», «—», «–» или « - »
    match = re.search(r"\s*[:—–]\s*|\s+-\s+", raw)
    if not match:
        return None

    subject = raw[: match.start()].strip().lower()
    task = raw[match.end():].strip()

    if not subject or not task:
        return None
    if not _SUBJECT_RE.match(subject):
        return None
    # Предмет не должен быть целым предложением
    if subject.endswith((".", "?", "!", "…")) or len(subject.split()) > 4:
        return None
    if len(task) < 2:
        return None
    # Вопросы и восклицания — это переписка, а не задание
    if raw.endswith(("?", "!", "…")):
        return None

    return subject, task


def add_homework(subject, task, author="", user_id=None, chat_id=None):
    """Сохраняет задание и возвращает запись."""
    entries = _load()
    next_id = (entries[-1]["id"] + 1) if entries else 1
    entry = {
        "id": next_id,
        "subject": subject.strip().lower(),
        "text": task.strip(),
        "author": (author or "").strip(),
        "user_id": user_id,
        "chat_id": chat_id,
        "created_at": datetime.now(_TZ).isoformat(timespec="minutes"),
    }
    entries.append(entry)
    # Храним только последние записи, чтобы файл не рос бесконечно
    _save(entries[-MAX_ENTRIES:])
    return entry


def list_homework(subject=None):
    """Все задания (новые сверху), опционально — только по предмету."""
    entries = list(reversed(_load()))
    if subject:
        wanted = subject.strip().lower()
        entries = [e for e in entries if e.get("subject") == wanted]
    return entries


def list_subjects():
    """Предметы, по которым уже есть задания (по алфавиту)."""
    subjects = {e.get("subject") for e in _load() if e.get("subject")}
    return sorted(subjects)
