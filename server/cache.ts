// API の結果を data/cache.json に保存する簡単なキャッシュ。
// 呼び出し回数の制限（特に YouTube と MusicBrainz）を守り、発表中に通信が不安定でも動かすためのもの。

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// テストでは CACHE_FILE で保存先を変え、本物のキャッシュを汚さない
const FILE = process.env.CACHE_FILE || path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "data", "cache.json");
const DAY = 24 * 60 * 60 * 1000;

type Entry = { t: number; v: unknown };
let store: Record<string, Entry> = {};
try {
  store = JSON.parse(fs.readFileSync(FILE, "utf8"));
} catch {
  store = {};
}

let timer: NodeJS.Timeout | undefined;
function scheduleSave() {
  clearTimeout(timer);
  timer = setTimeout(() => fs.writeFile(FILE, JSON.stringify(store), () => {}), 500);
}

/** key の結果があれば返し、なければ fn() を実行して保存する。失敗した結果は保存しない。 */
export async function cached<T>(key: string, fn: () => Promise<T>, ttlMs = 7 * DAY): Promise<T> {
  const hit = store[key];
  if (hit && Date.now() - hit.t < ttlMs) return hit.v as T;
  const v = await fn();
  store[key] = { t: Date.now(), v };
  scheduleSave();
  return v;
}

export async function fetchJson<T = any>(url: string, init: RequestInit = {}, timeoutMs = 10000): Promise<T> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`HTTP ${res.status} ${url.split("?")[0]} ${body.slice(0, 200)}`);
  }
  return (await res.json()) as T;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
