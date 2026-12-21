"""Сайт с домашними заданиями: открывается кнопкой из бота.

Запускается вместе с ботом (см. bot.py) или отдельно:
    python3 webapp.py
"""

import json
import os

from aiohttp import web

from config import WEB_HOST, WEB_PORT, WEB_URL
import homework

INDEX_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "index.html")


async def api_homework(request: web.Request) -> web.Response:
    """JSON: все предметы и задания (можно сузить ?subject=русский)."""
    subject = (request.query.get("subject") or "").strip() or None
    payload = {
        "subjects": homework.list_subjects(),
        "entries": homework.list_homework(subject),
    }
    return web.json_response(
        payload,
        dumps=lambda obj: json.dumps(obj, ensure_ascii=False),
    )


async def index(request: web.Request) -> web.Response:
    with open(INDEX_FILE, "r", encoding="utf-8") as page:
        return web.Response(text=page.read(), content_type="text/html")


async def media_file(request: web.Request) -> web.Response:
    """Отдаёт фото/файлы-вложения; путь вида ../ игнорируется."""
    name = request.match_info["name"]
    if not name or name != os.path.basename(name):
        raise web.HTTPNotFound()
    path = os.path.join(homework.MEDIA_DIR, name)
    if not os.path.isfile(path):
        raise web.HTTPNotFound()
    return web.FileResponse(path)


def build_app() -> web.Application:
    app = web.Application()
    app.router.add_get("/", index)
    app.router.add_get("/api/homework", api_homework)
    app.router.add_get("/media/{name}", media_file)
    return app


_runner: web.AppRunner | None = None


async def start_web() -> None:
    """Поднимает сайт внутри процесса бота."""
    global _runner
    if _runner is not None:
        return
    _runner = web.AppRunner(build_app())
    await _runner.setup()
    site = web.TCPSite(_runner, WEB_HOST, WEB_PORT)
    await site.start()
    print(f"🌐 Сайт с домашними заданиями: {WEB_URL}")


async def stop_web() -> None:
    global _runner
    if _runner is not None:
        await _runner.cleanup()
        _runner = None


def main() -> None:
    """Отдельный запуск сайта без бота (для разработки и проверки)."""
    web.run_app(build_app(), host=WEB_HOST, port=WEB_PORT, print=None)
    print(f"🌐 Сайт: {WEB_URL}")


if __name__ == "__main__":
    main()
