// Загружает данные в KV: homework.json, media/*, current.json, queue.json.
//
//   npm run seed             → локальная KV (.wrangler/state) — для wrangler dev
//   npm run seed -- --remote → боевая KV (после создания namespace и вставки id в wrangler.toml)

import { execFileSync } from "node:child_process";
import { readdirSync, existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { contentTypeFor } from "../src/tg.js";

const mode = process.argv.includes("--remote") ? "--remote" : "--local";

// Точка входа wrangler как JS-файл: запуск через node работает и на Windows,
// где execFileSync("npx") падает с ENOENT (npx там — npx.cmd)
const wranglerJs = fileURLToPath(
  new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url)
);

function kvPut(key, { path, metadata } = {}) {
  const args = ["kv", "key", "put", key, "--binding", "STORE", mode];
  if (path) args.push("--path", path);
  if (metadata) args.push("--metadata", JSON.stringify(metadata));
  if (existsSync(wranglerJs)) {
    execFileSync(process.execPath, [wranglerJs, ...args], { stdio: "inherit" });
  } else {
    // Запасной путь: npx, а на Windows — через шелл (там только так видит .cmd)
    execFileSync("npx", ["wrangler", ...args], {
      stdio: "inherit",
      shell: process.platform === "win32",
    });
  }
}

kvPut("hw:entries", { path: "homework.json" });
if (existsSync("queue.json")) kvPut("duty:queue", { path: "queue.json" });
if (existsSync("current.json")) kvPut("duty:current", { path: "current.json" });

if (existsSync("media")) {
  for (const name of readdirSync("media")) {
    const path = join("media", name);
    if (!statSync(path).isFile()) continue;
    kvPut(`media:${name}`, { path, metadata: { contentType: contentTypeFor(name) } });
  }
}

console.log(`\n✅ KV заполнена (${mode}): hw:entries, duty:*, media:*`);
