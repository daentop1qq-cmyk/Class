// Хранилище поверх Cloudflare KV; для тестов — память.

/** Обёртка над KV-биндингом из env.STORE */
export function createStore(env) {
  const kv = env.STORE;
  if (!kv) throw new Error("нет биндинга STORE");
  return {
    async get(key) {
      const raw = await kv.get(key);
      if (raw == null) return null;
      try {
        return JSON.parse(raw);
      } catch {
        return null;
      }
    },
    async getText(key) {
      return kv.get(key);
    },
    async put(key, value, options = {}) {
      if (typeof value === "string" || value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
        return kv.put(key, value, options);
      }
      return kv.put(key, JSON.stringify(value), options);
    },
    async getWithMeta(key) {
      return kv.get(key, { type: "arrayBuffer", metadata: true });
    },
    async delete(key) {
      return kv.delete(key);
    },
  };
}

/** Хранилище в памяти для юнит-тестов (тот же интерфейс) */
export function memoryStore(initial = {}) {
  const map = new Map();
  const meta = new Map();
  for (const [k, v] of Object.entries(initial)) {
    map.set(k, typeof v === "string" ? v : JSON.stringify(v));
  }
  return {
    async get(key) {
      const raw = map.get(key);
      if (raw == null) return null;
      if (typeof raw !== "string") return raw; // бинарные значения (вложения)
      try {
        return JSON.parse(raw);
      } catch {
        return null;
      }
    },
    async getText(key) {
      const raw = map.get(key);
      if (raw == null) return null;
      if (typeof raw === "string") return raw;
      return String(raw); // бинарное в тексте — как отдал бы настоящий KV
    },
    async put(key, value, options = {}) {
      if (typeof value === "string") {
        map.set(key, value);
      } else if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
        map.set(key, value);
      } else {
        map.set(key, JSON.stringify(value));
      }
      if (options.metadata !== undefined) meta.set(key, options.metadata);
    },
    async getWithMeta(key) {
      if (!map.has(key)) return null;
      return { value: map.get(key), metadata: meta.get(key) ?? null };
    },
    async delete(key) {
      map.delete(key);
      meta.delete(key);
    },
    _map: map,
  };
}
