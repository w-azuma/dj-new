// お気に入り・履歴・評価・セットリストを、サーバーの SQLite に保存する（API は server/libraryApi.ts）。
// サーバーが SQLite を使えないとき（古い Node.js）は fetchLibrary() が null を返し、画面はブラウザ内の保存で動く。

import type { LibraryData, LibraryStats, RatingEntry, SavedTrack, SetEntry, TrackFeature, HistoryEntry } from "../shared/library";
import { KEYS, load } from "./store";

let onError: (msg: string) => void = () => {};
/** 保存に失敗したときの知らせ方（画面のトースト）を決める */
export const setLibraryErrorHandler = (fn: (msg: string) => void) => { onError = fn; };

let warned = false;
async function send(method: string, url: string, body?: unknown): Promise<boolean> {
  try {
    const r = await fetch(url, {
      method, headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return true;
  } catch (e) {
    console.warn("[library]", method, url, (e as Error).message);
    if (!warned) { warned = true; onError("記録をデータベースに保存できませんでした。サーバーが動いているか確認してください"); setTimeout(() => { warned = false; }, 15000); }
    return false;
  }
}

/** 記録をまとめて読む。SQLite が使えなければ null */
export async function fetchLibrary(): Promise<LibraryData | null> {
  try {
    const r = await fetch("/api/library");
    return r.ok ? ((await r.json()) as LibraryData) : null;
  } catch { return null; }
}

export async function fetchStats(): Promise<LibraryStats | null> {
  try {
    const r = await fetch("/api/library/stats");
    return r.ok ? ((await r.json()) as LibraryStats) : null;
  } catch { return null; }
}

/* ---------- 以前の版がブラウザ内（localStorage）に保存していた記録 ---------- */

const RECORD_KEYS = [KEYS.favorites, KEYS.history, KEYS.ratings, KEYS.setlist, KEYS.feats, KEYS.countries];

export function readLocalRecords(): LibraryData {
  return {
    favorites: load(KEYS.favorites, []), history: load(KEYS.history, []), ratings: load(KEYS.ratings, []),
    setlist: load(KEYS.setlist, []), feats: load(KEYS.feats, {}), countries: load(KEYS.countries, {}),
  };
}

export const hasLocalRecords = () => {
  try { return RECORD_KEYS.some((k) => localStorage.getItem(k) !== null); } catch { return false; }
};

/** ブラウザ内の記録を SQLite に取り込み、成功したらブラウザ内からは消す（二重に取り込まないように） */
export async function importLocalRecords(): Promise<boolean> {
  const ok = await send("POST", "/api/library/import", readLocalRecords());
  if (ok) { try { for (const k of RECORD_KEYS) localStorage.removeItem(k); } catch { /* 消せなくても、取り込みは重複しない */ } }
  return ok;
}

/* ---------- 1件ずつの書き込み ---------- */

type T = { title: string; artist: string; image?: string; youtubeUrl?: string };
const pickT = (t: T) => ({ title: t.title, artist: t.artist, image: t.image, youtubeUrl: t.youtubeUrl });
const key = (t: { title: string; artist: string }) => encodeURIComponent(`${t.artist}::${t.title}`.toLowerCase());

export const lib = {
  addFavorite: (t: SavedTrack) => send("POST", "/api/favorites", { ...pickT(t), at: t.at }),
  removeFavorite: (t: { title: string; artist: string }) => send("DELETE", `/api/favorites/${key(t)}`),
  addHistory: (h: HistoryEntry) => send("POST", "/api/history", { ...pickT(h), via: h.via, at: h.at }),
  clearHistory: () => send("DELETE", "/api/history"),
  addSet: (e: SetEntry) => send("POST", "/api/setlist", { ...pickT(e), via: e.via, score: e.score, mode: e.mode, reason: e.reason, at: e.at }),
  clearSetlist: () => send("DELETE", "/api/setlist"),
  rate: (r: RatingEntry) => send("PUT", "/api/ratings", r),
  unrate: (t: { title: string; artist: string }, seed: { title: string; artist: string }) =>
    send("DELETE", `/api/ratings?key=${key(t)}&seed=${key(seed)}`),
  feature: (t: { title: string; artist: string }, f: TrackFeature) => send("PUT", "/api/features", { track: { title: t.title, artist: t.artist }, feature: f }),
  countries: (items: { title: string; artist: string; country: string }[]) =>
    items.length ? send("PUT", "/api/countries", { items: items.map((x) => ({ title: x.title, artist: x.artist, country: x.country })) }) : Promise.resolve(true),
};
