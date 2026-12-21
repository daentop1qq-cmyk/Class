// Настройки бота — перенос прежнего config.py
// Токен и секрет вебхука хранятся как секреты Cloudflare (BOT_TOKEN, WEBHOOK_SECRET).

export const ADMIN_ID = 5761286276; // личный ID администратора
export const GROUP_CHAT_ID = -1004379721166; // группа для рассылки
export const RECIPIENTS = [ADMIN_ID, GROUP_CHAT_ID];

// Список дежурных по порядку
export const DUTY_LIST = [
  "Мамонтов.Н", "Мельников.И",      // <-- СЕГОДНЯ
  "Окороков.Р", "Окулов.Н",
  "Падерина.Е", "Петрова.К",
  "Платонов.Ф", "Таланцев.Д",
  "Трифонова.Е", "Феофилатов.И",
  "Чипчагов.К", "Шатохина.В",
  "Шестопалов.З", "Бабиков.О",
  "Бенедовский.А", "Бутин.М",
  "Вострецов.А", "Детков.Д",
  "Зарывных.А", "Кадников.А",
  "Клепиков.А", "Кобзев.В",
  "Койнов.Б", "Колтышев.В",
  "Корнева.Э",
  "Лобанов.Д", "Костромина.Д"      // <-- В КОНЦЕ СПИСКА
];

// Рассылка дежурных: 05:50 по Москве (cron каждые 5 минут, время проверяем по МСК)
export const DUTY_SEND_LOCAL = { hour: 5, minute: 50 };
export const TIMEZONE = "Europe/Moscow";

// Расписание уроков из API
export const SCHEDULE_API_URL = "https://schedule.lyceum130.ru/api/list";
export const SCHEDULE_CLASS = "10Т";
export const SCHEDULE_TIMEZONE = "Asia/Yekaterinburg";

// Домашние задания старше этого срока удаляются автоматически
export const HOMEWORK_RETENTION_DAYS = 14;
