// ルートDJ の入出力部分: Last.fm の類似曲とタグで候補を広げ（route.ts の探索に渡す）、
// 見つかった道の曲に、MusicBrainz の国・年代と、iTunes の試聴音源・ジャケットを付ける。
// 呼び出しを抑えるため、候補は1曲あたり8つまで、結果は7日間キャッシュする（Last.fm・MusicBrainz は既存のキャッシュ）。

import type { RouteResponse, TrackFeature } from "../shared/types";
import { cached } from "./cache";
import { javaRoute, javaUp } from "./javaBridge";
import { type RouteResult, type Shape, SHAPES, planRoute } from "./route";
import * as itunes from "./sources/itunes";
import * as lastfm from "./sources/lastfm";
import * as mb from "./sources/musicbrainz";

const makeId = (artist: string, title: string) => `${artist}::${title}`.toLowerCase();
const BRANCH = 8; // 1曲あたりの候補の数
const short = (e: unknown) => String((e as Error)?.message ?? e).slice(0, 140);

async function pMap<T, R>(items: T[], fn: (x: T) => Promise<R>, concurrency = 4): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (i < items.length) { const n = i++; out[n] = await fn(items[n]); }
  }));
  return out;
}

async function withTags(artist: string, title: string, extra: Partial<TrackFeature> = {}): Promise<TrackFeature> {
  const tags = await lastfm.getTags(lastfm.primaryArtist(artist), lastfm.cleanTitle(title)).catch(() => ({} as Record<string, number>));
  return { id: makeId(artist, title), title, artist, tags, genres: [], source: ["lastfm"], ...extra };
}

/** 曲の類似曲（タグ付き）。類似曲のデータがない曲は、似たアーティストの人気曲で代用する */
async function expandTrack(t: TrackFeature): Promise<TrackFeature[]> {
  return cached(`route:expand:${t.id}:${BRANCH}`, async () => {
    const pa = lastfm.primaryArtist(t.artist), ct = lastfm.cleanTitle(t.title);
    let list: { title: string; artist: string; match: number }[] = await lastfm.getSimilar(pa, ct, 20).catch(() => []);
    if (!list.length) {
      const arts = (await lastfm.getSimilarArtists(pa, 6).catch(() => [])).slice(0, 5);
      const got = await pMap(arts, async (a) => (await lastfm.getTopTracks(a.name, 2).catch(() => [])).map((title) => ({ title, artist: a.name, match: a.match * 0.9 })), 3);
      list = got.flat();
    }
    const seen = new Set([t.id]);
    const top = list
      .filter((x) => x.title && x.artist && !seen.has(makeId(x.artist, x.title)) && seen.add(makeId(x.artist, x.title)))
      .sort((a, b) => b.match - a.match)
      .slice(0, BRANCH);
    return pMap(top, (x) => withTags(x.artist, x.title, { lastfmMatch: x.match }), 4);
  }, 7 * 24 * 60 * 60 * 1000);
}

export async function buildRoute(
  a: { artist: string; title: string }, b: { artist: string; title: string }, steps: number, shapeIn: string,
): Promise<RouteResponse> {
  if (!lastfm.lastfmEnabled()) throw new Error("ルートDJ には Last.fm の API キーが必要です（.env に LASTFM_API_KEY を設定してください）。");
  const shape = (SHAPES as string[]).includes(shapeIn) ? (shapeIn as Shape) : "smooth";
  steps = Math.max(1, Math.min(6, Math.round(steps) || 4));
  const warnings: string[] = [];

  const [start, goal] = await Promise.all([withTags(a.artist, a.title), withTags(b.artist, b.title)]);
  if (start.id === goal.id) throw new Error("出発の曲とゴールの曲が同じです。");
  if (!Object.keys(start.tags).length || !Object.keys(goal.tags).length) {
    warnings.push("出発かゴールの曲のタグが Last.fm に見つからないため、道の精度が下がります。");
  }

  // 同じ曲の展開は、1回の探索の中で使い回す
  const memo = new Map<string, Promise<TrackFeature[]>>();
  const expand = (t: TrackFeature) => { let p = memo.get(t.id); if (!p) { p = expandTrack(t); memo.set(t.id, p); } return p; };

  // Java が使えるときは Java で探索する（同じアルゴリズムの Java 版）。通信に失敗したときは TypeScript 版に切り替える
  let route: RouteResult | null = null, engine: "java" | "ts" = "ts";
  if (javaUp()) {
    try {
      const j = await javaRoute(start, goal, steps, shape, expand);
      engine = "java";
      if (j) route = { tracks: j.tracks, dists: j.route.dists, energy: j.route.energy, energyKnown: j.route.energyKnown, target: j.route.target, cost: j.route.cost, maxHop: j.route.maxHop, gapIndex: j.route.gapIndex };
    } catch (e) {
      console.warn(`[java] ルート探索に失敗したので、TypeScript 版に切り替えます: ${short(e)}`);
      engine = "ts";
      route = await planRoute({ start, goal, steps, shape, expand });
    }
  } else {
    route = await planRoute({ start, goal, steps, shape, expand });
  }
  if (!route) throw new Error("道が見つかりませんでした。曲の類似データが少ない可能性があります。別の曲か、途中の曲の数を変えて試してください。");
  if (route.maxHop > 0.75) {
    const i = route.gapIndex;
    warnings.push(`「${route.tracks[i].title}」から「${route.tracks[i + 1].title}」への一歩が大きい（距離 ${route.maxHop.toFixed(2)}）ため、つなぎにくいかもしれません。途中の曲を増やすと、なめらかになることがあります。`);
  }
  if (route.energyKnown.filter(Boolean).length < Math.ceil(route.tracks.length / 2)) {
    warnings.push("ムードのタグが少ない曲が多いため、「盛り上がりの形」の推定は、あまり当てになりません。");
  }

  // 国・年代（MusicBrainz、1秒に1回）と、試聴音源・ジャケット（iTunes）
  const tracks = route.tracks.map((t) => ({ ...t }));
  try {
    for (const artist of [...new Set(tracks.map((t) => t.artist))]) {
      const info = await mb.getArtistInfo(lastfm.primaryArtist(artist));
      for (const t of tracks) if (t.artist === artist) { t.genres = info.genres; t.country = info.country; t.year = info.year; t.source = [...t.source, "musicbrainz"]; }
    }
  } catch (e) { warnings.push(`MusicBrainz: ${short(e)}（国の情報なしで続行）`); }
  let stopped = false;
  await pMap(tracks, async (t) => {
    if (stopped) return;
    try {
      const f = await itunes.findTrack(lastfm.primaryArtist(t.artist), lastfm.cleanTitle(t.title));
      if (f) { t.image ??= f.image; t.previewUrl = f.previewUrl; t.itunesUrl = f.url; }
    } catch (e) { if (!stopped) warnings.push(`iTunes: ${short(e)}（試聴音源なしで続行）`); stopped = true; }
  }, 2);
  const noPreview = tracks.filter((t) => !t.previewUrl).length;
  if (noPreview) warnings.push(`${noPreview}曲は試聴音源が見つからないため、AI DJ のオートミックスでは、ふつうのつなぎになります。`);

  return { shape, steps, tracks, dists: route.dists, energy: route.energy, energyKnown: route.energyKnown, target: route.target, maxHop: route.maxHop, gapIndex: route.gapIndex, warnings, engine };
}
