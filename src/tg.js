// Клиент Telegram Bot API (fetch-based; в тестах подменяется моком).

const MIME_BY_EXT = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".pdf": "application/pdf",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".ppt": "application/vnd.ms-powerpoint",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".txt": "text/plain; charset=utf-8",
  ".zip": "application/zip",
};

export function contentTypeFor(filePath) {
  const name = String(filePath).toLowerCase();
  const dot = name.lastIndexOf(".");
  const ext = dot >= 0 ? name.slice(dot) : "";
  return MIME_BY_EXT[ext] || "application/octet-stream";
}

export function createTg(token, fetchImpl = fetch) {
  const base = `https://api.telegram.org/bot${token}`;

  async function api(method, payload) {
    const res = await fetchImpl(`${base}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    let data;
    try {
      data = await res.json();
    } catch {
      data = {};
    }
    if (!data.ok) {
      throw new Error(`Telegram ${method}: ${data.description || `HTTP ${res.status}`}`);
    }
    return data.result;
  }

  return {
    api,
    sendMessage: (chat_id, text, extra = {}) =>
      api("sendMessage", { chat_id, text, ...extra }),
    editMessageText: (chat_id, message_id, text, extra = {}) =>
      api("editMessageText", { chat_id, message_id, text, ...extra }),
    answerCallbackQuery: (callback_query_id, extra = {}) =>
      api("answerCallbackQuery", { callback_query_id, ...extra }),

    /** Скачивает вложение: {bytes: ArrayBuffer, contentType} */
    async download(fileId, fileName) {
      const file = await api("getFile", { file_id: fileId });
      const res = await fetchImpl(
        `https://api.telegram.org/file/bot${token}/${file.file_path}`
      );
      if (!res.ok) throw new Error(`скачивание файла: HTTP ${res.status}`);
      return {
        bytes: await res.arrayBuffer(),
        contentType: contentTypeFor(fileName || file.file_path),
      };
    },
  };
}
