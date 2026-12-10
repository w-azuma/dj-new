// 使う人の記録（お気に入り・履歴・評価・セットリスト・曲の解析結果・出身国）を、SQLite に保存する。
// 保存先: data/mix.db（MIX_DB で変えられる。テストでは一時フォルダに作る）
//
// SQLite は、Node.js に組み込みの node:sqlite を使う（追加のインストール不要。Node.js 22.13 以上）。
// 古い Node.js で使えないときは available=false になり、画面はブラウザ内（localStorage）の保存で動き続ける。
//
// テーブルの考え方:
//   tracks          … 曲の台帳。曲名・アーティスト・ジャケットなどは、ここに1回だけ持つ（正規化）
//   favorites       … お気に入り（曲ごとに1行）
//   history         … 選んだ曲の履歴（曲ごとに1行。最後に選んだ時刻で更新し、新しい順に50曲まで）
//   ratings         … 推薦への評価（「どの曲を起点にした推薦か」と組で1行。好みの学習に使う）
//   setlist         … つないだ順の曲（同じ曲が何度出てもよい）
//   track_features  … 試聴音源から推定した BPM・キー（曲ごとに1行）
// favorites などは tracks を外部キーで参照する。曲の情報が変わっても、1か所を直せばよい。

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { DatabaseSync } from "node:sqlite";
import {
  trackKey, type HistoryEntry, type LibraryData, type LibraryStats, type RatingEntry,
  type RatingParts, type SavedTrack, type SetEntry, type TrackFeature, type Via,
} from "../shared/library";

const FILE = process.env.MIX_DB || path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "data", "mix.db");
const HISTORY_MAX = 50;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS tracks (
  id          INTEGER PRIMARY KEY,
  track_key   TEXT    NOT NULL UNIQUE,          -- 「アーティスト::曲名」の小文字
  title       TEXT    NOT NULL,
  artist      TEXT    NOT NULL,
  image       TEXT,
  youtube_url TEXT,
  country     TEXT,                              -- 出身国コード（世界一周ミックス用）
  updated_at  INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS favorites (
  track_id INTEGER PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
  added_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS history (
  track_id  INTEGER PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
  via       TEXT    NOT NULL CHECK (via IN ('検索', 'つなぐ')),
  played_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_history_played ON history(played_at DESC);
CREATE TABLE IF NOT EXISTS ratings (
  id            INTEGER PRIMARY KEY,
  track_id      INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,  -- 推薦された曲
  seed_track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,  -- 起点の曲
  mode          TEXT    NOT NULL,                                          -- 推薦方式
  rating        INTEGER NOT NULL CHECK (rating IN (1, -1)),
  m REAL, g REAL, v REAL, p REAL,                                          -- そのときのスコアの成分
  rated_at      INTEGER NOT NULL,
  UNIQUE (track_id, seed_track_id)
);
CREATE INDEX IF NOT EXISTS idx_ratings_mode ON ratings(mode);
CREATE TABLE IF NOT EXISTS setlist (
  id       INTEGER PRIMARY KEY,                  -- つないだ順番（増える一方）
  track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  via      TEXT    NOT NULL CHECK (via IN ('検索', 'つなぐ')),
  score    REAL,
  mode     TEXT,
  reason   TEXT,
  added_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS track_features (
  track_id    INTEGER PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
  bpm         REAL    NOT NULL,
  bpm_conf    REAL    NOT NULL,
  beat_offset REAL,
  tonic       INTEGER NOT NULL,
  minor       INTEGER NOT NULL,                  -- 0 / 1
  key_conf    REAL    NOT NULL,
  camelot     TEXT    NOT NULL,
  key_name    TEXT    NOT NULL,
  analyzed_at INTEGER NOT NULL
);
`;

let db: DatabaseSync | null = null;
/** SQLite が使えないときの理由（使えるときは null） */
export let dbError: string | null = null;

// node:sqlite は、Node.js 22 では「実験的な機能」という警告が出る。動きには関係ないので、その警告だけ出さない
const emitWarning = process.emitWarning.bind(process);
process.emitWarning = ((w: string | Error, ...rest: unknown[]) => {
  if (String(w instanceof Error ? w.message : w).includes("SQLite")) return;
  (emitWarning as (...a: unknown[]) => void)(w, ...rest);
}) as typeof process.emitWarning;

try {
  const { DatabaseSync } = await import("node:sqlite");
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  db = new DatabaseSync(FILE);
  db.exec("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;");
  db.exec(SCHEMA);
} catch (e) {
  db = null;
  dbError = `SQLite を使えません（${(e as Error).message}）。Node.js 22.13 以上にすると使えます。いまは、記録をブラウザ内に保存します`;
}

export const dbAvailable = () => db !== null;
export const dbFile = FILE;

function need(): DatabaseSync {
  if (!db) throw new Error(dbError ?? "SQLite を使えません");
  return db;
}

/** まとめて書き込む。途中で失敗したら、全部なかったことにする */
function tx<T>(fn: (d: DatabaseSync) => T): T {
  const d = need();
  d.exec("BEGIN");
  try { const r = fn(d); d.exec("COMMIT"); return r; } catch (e) { d.exec("ROLLBACK"); throw e; }
}

/* ---------- 入力のチェック（画面から来た値を、そのまま信じない） ---------- */

const str = (v: unknown, max = 300): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const url = (v: unknown): string | null => { const s = str(v, 1000); return s && /^https?:\/\//.test(s) ? s : null; };
const via = (v: unknown): Via => (v === "つなぐ" ? "つなぐ" : "検索");
const time = (v: unknown) => { const n = num(v); return n && n > 0 ? Math.round(n) : Date.now(); };

export class BadInput extends Error {}

type TrackIn = { title?: unknown; artist?: unknown; image?: unknown; youtubeUrl?: unknown };

/** 曲を台帳に登録して id を返す。もうあれば、新しく分かった情報（ジャケットなど）だけ上書きする */
function upsertTrack(d: DatabaseSync, t: TrackIn, country?: string | null): number {
  const title = str(t?.title), artist = str(t?.artist);
  if (!title || !artist) throw new BadInput("曲名とアーティスト名が必要です");
  const key = trackKey({ title, artist });
  d.prepare(`
    INSERT INTO tracks (track_key, title, artist, image, youtube_url, country, updated_at)
    VALUES ($key, $title, $artist, $image, $yt, $country, $now)
    ON CONFLICT(track_key) DO UPDATE SET
      title       = excluded.title,
      artist      = excluded.artist,
      image       = COALESCE(excluded.image, tracks.image),
      youtube_url = COALESCE(excluded.youtube_url, tracks.youtube_url),
      country     = COALESCE(excluded.country, tracks.country),
      updated_at  = excluded.updated_at
  `).run({ $key: key, $title: title, $artist: artist, $image: url(t.image), $yt: url(t.youtubeUrl), $country: country ?? null, $now: Date.now() });
  return (d.prepare("SELECT id FROM tracks WHERE track_key = ?").get(key) as { id: number }).id;
}

const idOfKey = (d: DatabaseSync, key: string) =>
  (d.prepare("SELECT id FROM tracks WHERE track_key = ?").get(key.toLowerCase()) as { id: number } | undefined)?.id;

/* ---------- 読み込み ---------- */

type Row = Record<string, string | number | null>;
const saved = (r: Row): SavedTrack => ({
  title: r.title as string, artist: r.artist as string,
  ...(r.image ? { image: r.image as string } : {}), ...(r.youtube_url ? { youtubeUrl: r.youtube_url as string } : {}),
  at: r.at as number,
});

export function getLibrary(): LibraryData {
  const d = need();
  const favorites = (d.prepare(`
    SELECT t.title, t.artist, t.image, t.youtube_url, f.added_at AS at
    FROM favorites f JOIN tracks t ON t.id = f.track_id ORDER BY f.added_at DESC`).all() as Row[]).map(saved);
  const history = (d.prepare(`
    SELECT t.title, t.artist, t.image, t.youtube_url, h.played_at AS at, h.via
    FROM history h JOIN tracks t ON t.id = h.track_id ORDER BY h.played_at DESC LIMIT ${HISTORY_MAX}`).all() as Row[])
    .map((r): HistoryEntry => ({ ...saved(r), via: via(r.via) }));
  const ratings = (d.prepare(`
    SELECT t.title, t.artist, t.image, t.youtube_url, r.rated_at AS at, r.mode, r.rating, r.m, r.g, r.v, r.p,
           s.title AS seed_title, s.artist AS seed_artist
    FROM ratings r JOIN tracks t ON t.id = r.track_id JOIN tracks s ON s.id = r.seed_track_id
    ORDER BY r.rated_at DESC`).all() as Row[])
    .map((r): RatingEntry => ({
      ...saved(r), seedTitle: r.seed_title as string, seedArtist: r.seed_artist as string,
      mode: r.mode as string, rating: r.rating === 1 ? 1 : -1,
      ...(r.m !== null ? { parts: { M: r.m as number, G: (r.g ?? 0) as number, V: (r.v ?? 0) as number, P: (r.p ?? 0) as number } } : {}),
    }));
  const setlist = (d.prepare(`
    SELECT t.title, t.artist, t.image, t.youtube_url, s.added_at AS at, s.via, s.score, s.mode, s.reason
    FROM setlist s JOIN tracks t ON t.id = s.track_id ORDER BY s.id`).all() as Row[])
    .map((r): SetEntry => ({
      ...saved(r), via: via(r.via),
      ...(r.score !== null ? { score: r.score as number } : {}), ...(r.mode ? { mode: r.mode as string } : {}), ...(r.reason ? { reason: r.reason as string } : {}),
    }));
  const feats: Record<string, TrackFeature> = {};
  for (const r of d.prepare(`SELECT t.track_key, f.* FROM track_features f JOIN tracks t ON t.id = f.track_id`).all() as Row[]) {
    feats[r.track_key as string] = {
      bpm: r.bpm as number, bpmConf: r.bpm_conf as number, ...(r.beat_offset !== null ? { beatOffset: r.beat_offset as number } : {}),
      tonic: r.tonic as number, minor: r.minor === 1, keyConf: r.key_conf as number, camelot: r.camelot as string, keyName: r.key_name as string,
    };
  }
  const countries: Record<string, string> = {};
  for (const r of d.prepare("SELECT track_key, country FROM tracks WHERE country IS NOT NULL").all() as Row[]) countries[r.track_key as string] = r.country as string;
  return { favorites, history, ratings, setlist, feats, countries };
}

/** SQL で集計した、記録のまとめ（推薦方式ごとの「合う」の割合など。レポートの評価に使える） */
export function getStats(): LibraryStats {
  const d = need();
  const byMode = (d.prepare(`
    SELECT mode, COUNT(*) AS total, SUM(CASE WHEN rating = 1 THEN 1 ELSE 0 END) AS good
    FROM ratings GROUP BY mode ORDER BY total DESC`).all() as Row[])
    .map((r) => ({ mode: r.mode as string, total: r.total as number, good: (r.good ?? 0) as number }));
  const topArtists = (d.prepare(`
    SELECT t.artist, COUNT(*) AS count FROM history h JOIN tracks t ON t.id = h.track_id
    GROUP BY t.artist ORDER BY count DESC, MAX(h.played_at) DESC LIMIT 5`).all() as Row[])
    .map((r) => ({ artist: r.artist as string, count: r.count as number }));
  const c = (table: string) => (d.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  return {
    byMode, topArtists,
    totals: { tracks: c("tracks"), favorites: c("favorites"), history: c("history"), ratings: c("ratings"), setlist: c("setlist"), features: c("track_features") },
  };
}

/* ---------- 書き込み ---------- */

export function addFavorite(t: TrackIn & { at?: unknown }) {
  tx((d) => {
    const id = upsertTrack(d, t);
    d.prepare("INSERT INTO favorites (track_id, added_at) VALUES (?, ?) ON CONFLICT(track_id) DO NOTHING").run(id, time(t.at));
  });
}

export function removeFavorite(key: string) {
  const d = need();
  const id = idOfKey(d, key);
  if (id !== undefined) d.prepare("DELETE FROM favorites WHERE track_id = ?").run(id);
}

/** 履歴に足す。同じ曲は1行にまとめ、最後に選んだ時刻にする。新しい順に50曲だけ残す */
export function addHistory(t: TrackIn & { via?: unknown; at?: unknown }) {
  tx((d) => {
    const id = upsertTrack(d, t);
    d.prepare(`
      INSERT INTO history (track_id, via, played_at) VALUES (?, ?, ?)
      ON CONFLICT(track_id) DO UPDATE SET via = excluded.via, played_at = MAX(history.played_at, excluded.played_at)
    `).run(id, via(t.via), time(t.at));
    d.prepare(`DELETE FROM history WHERE track_id NOT IN (SELECT track_id FROM history ORDER BY played_at DESC LIMIT ${HISTORY_MAX})`).run();
  });
}

export const clearHistory = () => { need().exec("DELETE FROM history"); };

export function addSetEntry(e: TrackIn & { via?: unknown; score?: unknown; mode?: unknown; reason?: unknown; at?: unknown }) {
  tx((d) => {
    const id = upsertTrack(d, e);
    // 直前と同じ曲なら足さない（同じ曲を選び直しただけのとき）
    const last = d.prepare("SELECT track_id FROM setlist ORDER BY id DESC LIMIT 1").get() as { track_id: number } | undefined;
    if (last?.track_id === id) return;
    d.prepare("INSERT INTO setlist (track_id, via, score, mode, reason, added_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(id, via(e.via), num(e.score), str(e.mode, 40), str(e.reason, 300), time(e.at));
  });
}

export const clearSetlist = () => { need().exec("DELETE FROM setlist"); };

/** 評価を登録する（同じ「起点の曲 × 推薦された曲」は上書き） */
export function setRating(r: TrackIn & { seedTitle?: unknown; seedArtist?: unknown; mode?: unknown; rating?: unknown; parts?: Partial<RatingParts>; at?: unknown }) {
  const rating = r.rating === 1 || r.rating === -1 ? r.rating : null;
  const mode = str(r.mode, 40);
  if (!rating || !mode) throw new BadInput("評価（1 か -1）と推薦方式が必要です");
  tx((d) => {
    const id = upsertTrack(d, r);
    const seed = upsertTrack(d, { title: r.seedTitle, artist: r.seedArtist });
    const p = r.parts && typeof r.parts === "object" ? r.parts : undefined;
    d.prepare(`
      INSERT INTO ratings (track_id, seed_track_id, mode, rating, m, g, v, p, rated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(track_id, seed_track_id) DO UPDATE SET
        mode = excluded.mode, rating = excluded.rating, m = excluded.m, g = excluded.g, v = excluded.v, p = excluded.p, rated_at = excluded.rated_at
    `).run(id, seed, mode, rating, num(p?.M), num(p?.G), num(p?.V), num(p?.P), time(r.at));
  });
}

export function removeRating(key: string, seedKey: string) {
  const d = need();
  const id = idOfKey(d, key), seed = idOfKey(d, seedKey);
  if (id !== undefined && seed !== undefined) d.prepare("DELETE FROM ratings WHERE track_id = ? AND seed_track_id = ?").run(id, seed);
}

export function setFeature(t: TrackIn, f: Partial<TrackFeature>) {
  const bpm = num(f?.bpm), tonic = num(f?.tonic), camelot = str(f?.camelot, 4), keyName = str(f?.keyName, 8);
  if (!bpm || tonic === null || !camelot || !keyName) throw new BadInput("BPM とキーが必要です");
  tx((d) => {
    const id = upsertTrack(d, t);
    d.prepare(`
      INSERT INTO track_features (track_id, bpm, bpm_conf, beat_offset, tonic, minor, key_conf, camelot, key_name, analyzed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(track_id) DO UPDATE SET
        bpm = excluded.bpm, bpm_conf = excluded.bpm_conf, beat_offset = excluded.beat_offset, tonic = excluded.tonic, minor = excluded.minor,
        key_conf = excluded.key_conf, camelot = excluded.camelot, key_name = excluded.key_name, analyzed_at = excluded.analyzed_at
    `).run(id, bpm, num(f.bpmConf) ?? 0, num(f.beatOffset), Math.round(tonic), f.minor ? 1 : 0, num(f.keyConf) ?? 0, camelot, keyName, Date.now());
  });
}

/** 曲の出身国をまとめて覚える（曲名・アーティストと国コードの組） */
export function setCountries(items: (TrackIn & { country?: unknown })[]) {
  tx((d) => {
    for (const it of items.slice(0, 200)) {
      const c = str(it.country, 3);
      if (c && /^[A-Za-z]{2}$/.test(c)) upsertTrack(d, it, c.toUpperCase());
    }
  });
}

/**
 * これまでブラウザ内（localStorage）にあった記録を、SQLite に取り込む（最初の1回）。
 * すでにある記録は消さずに、足りないものだけ足す（開発用と本番用で、別々に溜まっていた記録もまとめられる）。
 */
export function importLibrary(x: Partial<{
  favorites: SavedTrack[]; history: HistoryEntry[]; ratings: RatingEntry[]; setlist: SetEntry[];
  feats: Record<string, TrackFeature>; countries: Record<string, string>;
}>) {
  const arr = <T>(v: unknown, max: number): T[] => (Array.isArray(v) ? (v.slice(0, max) as T[]) : []);
  const n = { favorites: 0, history: 0, ratings: 0, setlist: 0, feats: 0, countries: 0 };
  const known = new Map<string, TrackIn>(); // trackKey → 曲名・アーティスト（feats・countries はキーしかないので、ほかの記録から引く）
  const note = (t: TrackIn) => { if (typeof t?.title === "string" && typeof t?.artist === "string") known.set(trackKey(t as { title: string; artist: string }), t); };
  tx(() => {
    for (const f of arr<SavedTrack>(x.favorites, 500)) { try { note(f); addFavoriteIn(f); n.favorites++; } catch (e) { if (!(e instanceof BadInput)) throw e; } }
    for (const h of arr<HistoryEntry>(x.history, HISTORY_MAX)) { try { note(h); addHistoryIn(h); n.history++; } catch (e) { if (!(e instanceof BadInput)) throw e; } }
    for (const r of arr<RatingEntry>(x.ratings, 2000)) { try { note(r); setRatingIn(r); n.ratings++; } catch (e) { if (!(e instanceof BadInput)) throw e; } }
    const empty = (need().prepare("SELECT COUNT(*) AS n FROM setlist").get() as { n: number }).n === 0;
    if (empty) for (const s of arr<SetEntry>(x.setlist, 500)) { try { note(s); addSetIn(s); n.setlist++; } catch (e) { if (!(e instanceof BadInput)) throw e; } }
    for (const [k, f] of Object.entries(x.feats && typeof x.feats === "object" ? x.feats : {}).slice(0, 1000)) {
      const t = known.get(k) ?? existing(k) ?? splitKey(k);
      if (t) { try { setFeatureIn(t, f); n.feats++; } catch (e) { if (!(e instanceof BadInput)) throw e; } }
    }
    const cs = Object.entries(x.countries && typeof x.countries === "object" ? x.countries : {}).slice(0, 1000)
      .map(([k, c]) => ({ ...(known.get(k) ?? existing(k) ?? splitKey(k) ?? {}), country: c }));
    for (const it of cs) { try { setCountriesIn(it); n.countries++; } catch (e) { if (!(e instanceof BadInput)) throw e; } }
  });
  return n;
}

// importLibrary は1つのトランザクションの中で動くので、中では tx() を重ねない版を使う
const inner = <A extends unknown[]>(fn: (d: DatabaseSync, ...a: A) => void) => (...a: A) => fn(need(), ...a);
const addFavoriteIn = inner((d, t: SavedTrack) => {
  d.prepare("INSERT INTO favorites (track_id, added_at) VALUES (?, ?) ON CONFLICT(track_id) DO NOTHING").run(upsertTrack(d, t), time(t.at));
});
const addHistoryIn = inner((d, h: HistoryEntry) => {
  d.prepare(`INSERT INTO history (track_id, via, played_at) VALUES (?, ?, ?)
    ON CONFLICT(track_id) DO UPDATE SET played_at = MAX(history.played_at, excluded.played_at)`).run(upsertTrack(d, h), via(h.via), time(h.at));
});
const setRatingIn = inner((d, r: RatingEntry) => {
  const rating = r.rating === 1 || r.rating === -1 ? r.rating : null, mode = str(r.mode, 40);
  if (!rating || !mode) throw new BadInput("評価が不正です");
  const p = r.parts;
  d.prepare(`INSERT INTO ratings (track_id, seed_track_id, mode, rating, m, g, v, p, rated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(track_id, seed_track_id) DO NOTHING`)
    .run(upsertTrack(d, r), upsertTrack(d, { title: r.seedTitle, artist: r.seedArtist }), mode, rating, num(p?.M), num(p?.G), num(p?.V), num(p?.P), time(r.at));
});
const addSetIn = inner((d, s: SetEntry) => {
  d.prepare("INSERT INTO setlist (track_id, via, score, mode, reason, added_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(upsertTrack(d, s), via(s.via), num(s.score), str(s.mode, 40), str(s.reason, 300), time(s.at));
});
const setFeatureIn = inner((d, t: TrackIn, f: TrackFeature) => {
  const bpm = num(f?.bpm), tonic = num(f?.tonic), camelot = str(f?.camelot, 4), keyName = str(f?.keyName, 8);
  if (!bpm || tonic === null || !camelot || !keyName) throw new BadInput("解析結果が不正です");
  d.prepare(`INSERT INTO track_features (track_id, bpm, bpm_conf, beat_offset, tonic, minor, key_conf, camelot, key_name, analyzed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(track_id) DO NOTHING`)
    .run(upsertTrack(d, t), bpm, num(f.bpmConf) ?? 0, num(f.beatOffset), Math.round(tonic), f.minor ? 1 : 0, num(f.keyConf) ?? 0, camelot, keyName, Date.now());
});
const setCountriesIn = inner((d, it: TrackIn & { country?: unknown }) => {
  const c = str(it.country, 3);
  if (!c || !/^[A-Za-z]{2}$/.test(c)) throw new BadInput("国コードが不正です");
  upsertTrack(d, it, c.toUpperCase());
});

/** 台帳にすでにある曲なら、その曲名・アーティスト（大文字・小文字もそのまま）を返す */
function existing(k: string): TrackIn | null {
  return (need().prepare("SELECT title, artist FROM tracks WHERE track_key = ?").get(k.toLowerCase()) as TrackIn | undefined) ?? null;
}

/** 「アーティスト::曲名」のキーから、曲名とアーティストを取り出す（小文字になっているが、ほかに手がかりがないとき用） */
function splitKey(k: string): TrackIn | null {
  const i = k.indexOf("::");
  return i > 0 && i < k.length - 2 ? { artist: k.slice(0, i), title: k.slice(i + 2) } : null;
}
