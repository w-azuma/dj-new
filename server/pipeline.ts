// マッシュアップの本体: 複数の情報資源を順番に呼び出して候補曲の特徴をそろえ、スコアをつける。
//
//   1. Last.fm        類似曲 → 候補。データがない曲は、似たアーティストの人気曲で代用する。
//                     同じアーティストの別の曲も候補に入れる
//   2. （仮のスコアで上位12曲に絞る）
//   3. MusicBrainz    ジャンル・国・年代（1秒に1回の制限があるため、絞ってから）
//   4. （スコアで上位8曲に絞る）
//   5. YouTube        公式MVと再生数（quotaが大きいため最後に）
//   6. Spotify / iTunes  ジャケット画像、30秒の試聴音源
//   → 推薦方式ごとに最終スコアで並べ替え、推薦理由をつけて返す
//
// 「A/B比較」のために、複数の推薦方式（モード）を同じ集めたデータで計算できる。
// どれかの資源が使えない場合は、その項目を飛ばして続行し、warnings に理由を残す。
// Last.fm が使えない場合は、サンプルデータで動く。

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Mode, Mood, RecommendResponse, SearchItem, TrackFeature } from "../shared/types";
import { normTags, recommend, WEIGHTS } from "./recommend";
import * as itunes from "./sources/itunes";
import * as lastfm from "./sources/lastfm";
import * as mb from "./sources/musicbrainz";
import * as spotify from "./sources/spotify";
import * as youtube from "./sources/youtube";

const here = path.dirname(fileURLToPath(import.meta.url));
const makeId = (artist: string, title: string) => `${artist}::${title}`.toLowerCase();

export interface Req { mode: Mode; mood?: Mood; genre?: string }

// ---------- サンプルデータ ----------
const sample: TrackFeature[] = JSON.parse(fs.readFileSync(path.join(here, "..", "data", "sample-tracks.json"), "utf8")).map(
  (s: any): TrackFeature => ({ ...s, id: makeId(s.artist, s.title), source: ["sample"] }),
);

export function searchSample(q: string): SearchItem[] {
  const k = q.trim().toLowerCase();
  return sample
    .filter((t) => !k || t.title.toLowerCase().includes(k) || t.artist.toLowerCase().includes(k))
    .slice(0, 8)
    .map((t) => ({ title: t.title, artist: t.artist }));
}

// ---------- 補助 ----------
async function pMap<T, R>(items: T[], fn: (x: T) => Promise<R>, concurrency = 4): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      while (i < items.length) {
        const n = i++;
        out[n] = await fn(items[n]);
      }
    }),
  );
  return out;
}

const short = (e: unknown) => String((e as Error)?.message ?? e).slice(0, 140);
const uniq = <T extends { id: string }>(xs: T[]) => [...new Map(xs.map((x) => [x.id, x])).values()];

/** 指定した推薦方式すべての上位 n 曲の和集合 */
function topUnion(seed: TrackFeature, cands: TrackFeature[], reqs: Req[], n: number): TrackFeature[] {
  return uniq(reqs.flatMap((r) => recommend(seed, cands, r.mode, r.mood, n, r.genre).map((x) => x.track)));
}

/** シード曲のジャンル候補（ユーザーがジャンルを指定するための選択肢） */
function genreOptions(seed: TrackFeature): string[] {
  const tags = Object.entries(normTags(seed.tags)).sort((a, b) => b[1] - a[1]).map(([k]) => k);
  return [...new Set([...seed.genres.map((g) => g.toLowerCase()), ...tags])].slice(0, 10);
}

/** iTunes から、ジャケット画像・試聴音源・曲ページを補う */
async function attachItunes(tracks: TrackFeature[], warnings: string[]) {
  let stopped = false;
  await pMap(tracks, async (t) => {
    if (stopped || t.previewUrl) return;
    try {
      const f = await itunes.findTrack(lastfm.primaryArtist(t.artist), lastfm.cleanTitle(t.title));
      if (!f) return;
      t.image ??= f.image; t.previewUrl = f.previewUrl; t.itunesUrl = f.url;
    } catch (e) {
      if (!stopped) warnings.push(`iTunes: ${short(e)}（試聴音源なしで続行）`);
      stopped = true;
    }
  }, 2);
}

// ---------- 本体 ----------
export async function buildRecommendationSets(
  artist: string, title: string, reqs: Req[], limit = 8,
): Promise<RecommendResponse[]> {
  const warnings: string[] = [];
  const used = new Set<string>();
  const finish = (seed: TrackFeature, pool: TrackFeature[]): RecommendResponse[] =>
    reqs.map((r) => ({
      seed, mode: r.mode, mood: r.mood, genre: r.genre, genreOptions: genreOptions(seed), weights: WEIGHTS[r.mode],
      items: recommend(seed, pool, r.mode, r.mood, limit, r.genre), usedSources: [...used], warnings,
    }));

  // Last.fm が使えないときは、サンプルデータだけで動く
  if (!lastfm.lastfmEnabled()) {
    const seed = sample.find((t) => t.id === makeId(artist, title));
    if (!seed) throw new Error("この曲はサンプルデータにありません。Last.fm の API キーを .env に設定すると、どの曲でも推薦できます。");
    warnings.push("Last.fm の API キーが未設定のため、サンプルデータで推薦しています。");
    used.add("サンプル");
    const sets = finish(seed, sample);
    await attachItunes([seed, ...uniq(sets.flatMap((s) => s.items.map((i) => i.track)))], warnings);
    if (seed.previewUrl) used.add("iTunes");
    return sets;
  }

  const pa = lastfm.primaryArtist(artist);
  const ct = lastfm.cleanTitle(title);

  // 1. Last.fm: シードのタグ
  const seed: TrackFeature = { id: makeId(artist, title), title, artist, tags: {}, genres: [], source: ["lastfm"] };
  seed.tags = await lastfm.getTags(pa, ct).catch((e) => { warnings.push(`Last.fm（タグ）: ${short(e)}`); return {}; });
  used.add("Last.fm");

  // 1-a. 類似曲（曲名の表記ゆれを直して、だめなら元の曲名でもう一度）
  let similar: lastfm.SimilarTrack[] = [];
  let simError = "";
  for (const t of [...new Set([ct, title])]) {
    try { similar = await lastfm.getSimilar(pa, t, 30); } catch (e) { simError = short(e); }
    if (similar.length) break;
  }

  const seen = new Set([seed.id]);
  const cands: TrackFeature[] = [];
  const add = (c: { title: string; artist: string; lastfmMatch: number }, kind: "track" | "artist" | "same") => {
    const id = makeId(c.artist, c.title);
    if (seen.has(id)) return;
    seen.add(id);
    cands.push({ ...c, id, tags: {}, genres: [], matchKind: kind, source: ["lastfm"] });
  };
  for (const s of similar.slice(0, 20)) add({ title: s.title, artist: s.artist, lastfmMatch: s.match }, "track");

  // 1-b. 類似曲のデータがない（新しい曲・日本の曲に多い）→ 似たアーティストの人気曲で代用
  if (!similar.length) {
    try {
      const arts = (await lastfm.getSimilarArtists(pa, 8)).slice(0, 6);
      await pMap(arts, async (a) => {
        const tops = await lastfm.getTopTracks(a.name, 3).catch(() => [] as string[]);
        for (const t of tops) add({ title: t, artist: a.name, lastfmMatch: a.match * 0.9 }, "artist");
      }, 3);
      if (cands.length) warnings.push(`Last.fm に「${title}」の類似曲データがないため、似たアーティストの人気曲から候補を作りました。`);
    } catch (e) {
      simError ||= short(e);
    }
  }

  // 1-c. 同じアーティストの別の曲
  try {
    const own = (await lastfm.getTopTracks(pa, 6)).filter((t) => lastfm.cleanTitle(t).toLowerCase() !== ct.toLowerCase()).slice(0, 3);
    const ref = (similar[0]?.match ?? Math.max(0, ...cands.map((c) => c.lastfmMatch ?? 0))) || 0.6;
    for (const t of own) add({ title: t, artist: pa, lastfmMatch: ref * 0.9 }, "same");
  } catch { /* 取れなくても続ける */ }

  if (!cands.length) {
    throw new Error(
      `Last.fm に「${artist} / ${title}」の情報が見つかりませんでした。` +
      "新しい曲や、日本語・別表記の曲では、データがないことがあります。曲名やアーティスト名を英語表記にするか、別の曲で試してください。" +
      (simError ? `（${simError}）` : ""),
    );
  }

  let tagFail = 0;
  await pMap(cands, async (c) => {
    try { c.tags = await lastfm.getTags(c.artist, lastfm.cleanTitle(c.title)); } catch { tagFail++; }
  });
  if (tagFail) warnings.push(`Last.fm（タグ）: ${tagFail}曲で取得に失敗しました。`);

  // 2. 仮のスコアで絞る（MusicBrainz の呼び出し回数を減らすため）。比較のときは、両方の方式の上位をあわせる
  let pool = topUnion(seed, cands, reqs, 12).slice(0, 16);

  // 3. MusicBrainz: シード + 上位曲のアーティスト
  try {
    const artists = [...new Set([seed.artist, ...pool.map((t) => t.artist)])];
    const infos = new Map<string, mb.ArtistInfo>();
    await pMap(artists, async (a) => { infos.set(a, await mb.getArtistInfo(lastfm.primaryArtist(a))); }, 1);
    for (const t of [seed, ...pool]) {
      const info = infos.get(t.artist);
      if (!info) continue;
      t.genres = info.genres; t.country = info.country; t.year = info.year;
      t.source.push("musicbrainz");
    }
    used.add("MusicBrainz");
  } catch (e) {
    warnings.push(`MusicBrainz: ${short(e)}`);
  }

  // 4. 絞り込み
  pool = topUnion(seed, pool, reqs, 8).slice(0, 12);

  // 5. YouTube: 公式MVと再生数（使えなくなったら、残りの曲では呼ばない）
  if (youtube.youtubeEnabled()) {
    let stopped = false;
    await pMap(pool, async (t) => {
      if (stopped) return;
      try {
        const v = await youtube.findVideo(t.artist, t.title);
        t.youtubeUrl = v.url; t.views = v.views;
        if (v.views !== undefined) t.source.push("youtube");
        used.add("YouTube");
      } catch (e) {
        if (!stopped) warnings.push(`YouTube: ${short(e)}`);
        stopped = true;
      }
    }, 2);
  } else {
    warnings.push("YouTube の API キーが未設定のため、人気度（P）とMVは使っていません。");
  }

  // 6. ジャケット画像と試聴音源
  const withArt = [seed, ...pool];
  if (spotify.spotifyEnabled()) {
    let stopped = false;
    await pMap(withArt, async (t) => {
      if (stopped) return;
      try {
        const f = await spotify.findTrack(lastfm.primaryArtist(t.artist), lastfm.cleanTitle(t.title));
        if (f) { t.image = f.image; t.spotifyUrl = f.spotifyUrl; t.source.push("spotify"); used.add("Spotify"); }
      } catch (e) {
        if (!stopped) warnings.push(`Spotify: ${short(e)}（ジャケット画像なしで続行）`);
        stopped = true;
      }
    }, 3);
  }
  await attachItunes(withArt, warnings); // Spotify が使えなくても、ジャケットと試聴音源は iTunes で補う
  if (withArt.some((t) => t.previewUrl)) used.add("iTunes");

  return finish(seed, pool);
}

export async function buildRecommendations(
  artist: string, title: string, mode: Mode, mood?: Mood, genre?: string,
): Promise<RecommendResponse> {
  return (await buildRecommendationSets(artist, title, [{ mode, mood, genre }]))[0];
}
