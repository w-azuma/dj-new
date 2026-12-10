// 推薦スコアの計算。外部APIには触れない純粋な関数だけで書いてあるので、単体でテストできる。
//
//   S = wM・M + wG・G + wV・V + wP・P      （各項目は 0〜1）
//   M: 類似度         Last.fm の類似度 + 共通タグ
//   G: ジャンルの相性  MusicBrainz / Last.fm のジャンル・タグの重なり
//   V: 雰囲気の一致    Last.fm のタグを「ムード」に対応づけて比較
//   P: 人気度         YouTube の再生数（対数で正規化）

import type {
  Mode, Mood, Reason, Recommendation, ScoreParts, TrackFeature,
} from "../shared/types";
import { MOOD_LABEL } from "../shared/types";

/** モードごとの重み [M, G, V, P]（仮の値。試用しながら調整する） */
export const WEIGHTS: Record<Mode, [number, number, number, number]> = {
  similar: [0.4, 0.3, 0.2, 0.1],
  mood: [0.2, 0.2, 0.5, 0.1],
  discover: [0.3, 0.1, 0.3, 0.3],
};

/** ムード → それを表すタグ（手動の対応表） */
export const MOOD_TAGS: Record<Mood, string[]> = {
  chill: ["chill", "chillout", "relax", "relaxing", "mellow", "calm", "ambient", "lounge", "downtempo", "easy listening"],
  energetic: ["energetic", "dance", "party", "upbeat", "club", "house", "edm", "techno", "electronic", "workout", "hard rock", "punk"],
  happy: ["happy", "feel good", "feelgood", "summer", "fun", "cheerful", "sunny", "uplifting"],
  sad: ["sad", "melancholy", "melancholic", "emotional", "heartbreak", "depressing", "melancholia"],
  dark: ["dark", "gothic", "industrial", "doom", "aggressive", "metal", "brooding", "post-punk"],
  dreamy: ["dreamy", "dream pop", "shoegaze", "atmospheric", "ethereal", "chillwave", "psychedelic"],
};
const MOODS = Object.keys(MOOD_TAGS) as Mood[];

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

/** タグ名を小文字にそろえ、最大値が1になるように重みを正規化する */
export function normTags(tags: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  let max = 0;
  for (const [k, v] of Object.entries(tags)) {
    const key = k.trim().toLowerCase();
    if (!key) continue;
    out[key] = Math.max(out[key] ?? 0, v);
    max = Math.max(max, out[key]);
  }
  if (max > 0) for (const k of Object.keys(out)) out[k] /= max;
  return out;
}

export function cosine(a: Record<string, number>, b: Record<string, number>): number {
  let dot = 0, na = 0, nb = 0;
  for (const [k, v] of Object.entries(a)) { na += v * v; if (b[k]) dot += v * b[k]; }
  for (const v of Object.values(b)) nb += v * v;
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

export function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

/** ジャンルの集合 = MusicBrainz のジャンル + Last.fm の上位タグ */
export function genreSet(t: TrackFeature): Set<string> {
  const top = Object.entries(normTags(t.tags)).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k]) => k);
  return new Set([...t.genres.map((g) => g.toLowerCase()), ...top]);
}

/** タグの重みのうち、各ムードのタグが占める割合 */
export function moodVector(tags: Record<string, number>): Record<Mood, number> {
  const n = normTags(tags);
  const total = Object.values(n).reduce((s, v) => s + v, 0) || 1;
  const vec = {} as Record<Mood, number>;
  for (const m of MOODS) {
    let s = 0;
    for (const [k, v] of Object.entries(n)) if (MOOD_TAGS[m].includes(k)) s += v;
    vec[m] = s / total;
  }
  return vec;
}

/** 再生数 → 0〜1。1万回で0、10億回で1（対数） */
export function popularity(views?: number): number | undefined {
  if (!views || views <= 0) return undefined;
  return clamp01((Math.log10(views) - 4) / 5);
}

const decade = (y?: number) => (y ? Math.floor(y / 10) * 10 : undefined);

export function formatViews(v: number): string {
  if (v >= 1e8) return `${(v / 1e8).toFixed(1)}億回`;
  if (v >= 1e4) return `${Math.round(v / 1e4).toLocaleString("ja-JP")}万回`;
  return `${v.toLocaleString("ja-JP")}回`;
}

const lastfmLabel = (t: TrackFeature): Reason["source"] => (t.source.includes("lastfm") ? "Last.fm" : "サンプル");
const mbLabel = (t: TrackFeature): Reason["source"] => (t.source.includes("musicbrainz") ? "MusicBrainz" : "サンプル");

/**
 * 候補曲にスコアをつけて、高い順に並べて返す。
 * 返す各候補には、スコアの内訳(parts)と、情報源つきの推薦理由(reasons)がつく。
 */
export function recommend(
  seed: TrackFeature,
  candidates: TrackFeature[],
  mode: Mode,
  mood?: Mood,
  limit = 10,
  genre?: string, // ユーザーが指定したジャンル（任意）
): Recommendation[] {
  const [wM, wG, wV, wP] = WEIGHTS[mode];
  const seedTags = normTags(seed.tags);
  const seedGenres = genreSet(seed);
  const seedMood = moodVector(seed.tags);
  const maxMatch = Math.max(0, ...candidates.map((c) => c.lastfmMatch ?? 0)) || 1;

  const items: Recommendation[] = [];
  for (const c of candidates) {
    if (c.id === seed.id) continue;
    const reasons: Reason[] = [];
    const cTags = normTags(c.tags);

    // --- M: 類似度 ---
    const tagCos = cosine(seedTags, cTags);
    const match = c.lastfmMatch !== undefined ? c.lastfmMatch / maxMatch : undefined;
    const M = match !== undefined ? 0.7 * match + 0.3 * tagCos : tagCos;
    if (c.lastfmMatch !== undefined) {
      const pct = Math.round(c.lastfmMatch * 100);
      const text = c.matchKind === "same" ? "同じアーティストの別の楽曲"
        : c.matchKind === "artist" ? `似たアーティストの人気曲（${pct}%）`
        : `類似度が高い（${pct}%）`;
      reasons.push({ source: "Last.fm", text });
    }
    const shared = Object.keys(cTags).filter((k) => seedTags[k]).sort((a, b) => cTags[b] - cTags[a]).slice(0, 3);
    if (shared.length) reasons.push({ source: lastfmLabel(c), text: `共通タグ: ${shared.join(", ")}` });

    // --- G: ジャンルの相性（新しい出会いモードでは「近すぎず遠すぎない」+ 国・年代の違い） ---
    const gJ = jaccard(seedGenres, genreSet(c));
    const countryDiff = !!seed.country && !!c.country && seed.country !== c.country;
    const decadeDiff = decade(seed.year) !== undefined && decade(c.year) !== undefined && decade(seed.year) !== decade(c.year);
    let G = gJ;
    let discovery = false;
    if (mode === "discover") {
      const novelty = (countryDiff ? 0.5 : 0) + (decadeDiff ? 0.5 : 0);
      const sweet = 1 - clamp01(Math.abs(gJ - 0.25) / 0.25); // ジャンルがほどよく重なる
      G = 0.5 * sweet + 0.5 * novelty;
      discovery = novelty > 0 && gJ > 0;
    }
    if (genre) { // 指定したジャンルに合うかを、Gに混ぜる
      const want = genre.toLowerCase();
      const has = genreSet(c).has(want) || !!cTags[want];
      G = 0.5 * G + 0.5 * (has ? 1 : 0);
      if (has) reasons.push({ source: lastfmLabel(c), text: `指定したジャンル「${genre}」に関連する曲` });
    }
    const sharedGenres = [...genreSet(c)].filter((g) => seedGenres.has(g)).slice(0, 3);
    if (sharedGenres.length) reasons.push({ source: mbLabel(c), text: `ジャンルが近い（${sharedGenres.join(", ")}）` });
    if (mode === "discover" && countryDiff) reasons.push({ source: mbLabel(c), text: `活動の拠点が違う（${seed.country} → ${c.country}）` });
    if (mode === "discover" && decadeDiff) reasons.push({ source: mbLabel(c), text: `年代が違う（${decade(seed.year)}年代 → ${decade(c.year)}年代）` });

    // --- V: 雰囲気の一致 ---
    const cMood = moodVector(c.tags);
    let V: number;
    if (mood) {
      V = clamp01(cMood[mood] * 3);
      if (cMood[mood] > 0) reasons.push({ source: lastfmLabel(c), text: `「${MOOD_LABEL[mood]}」を表すタグが多い（${Math.round(cMood[mood] * 100)}%）` });
    } else {
      V = cosine(seedMood, cMood);
      if (V > 0.5) reasons.push({ source: lastfmLabel(c), text: "曲の雰囲気が近い" });
    }

    // --- P: 人気度 ---
    const pop = popularity(c.views);
    let P = 0;
    if (pop !== undefined) {
      P = mode === "discover" ? 1 - pop : pop;
      reasons.push({
        source: c.source.includes("youtube") ? "YouTube" : "サンプル",
        text: mode === "discover" && pop < 0.6
          ? `まだあまり知られていない（再生数 ${formatViews(c.views!)}）`
          : `再生数 ${formatViews(c.views!)}`,
      });
    }

    const parts: ScoreParts = { M: clamp01(M), G: clamp01(G), V: clamp01(V), P: clamp01(P) };
    const score = wM * parts.M + wG * parts.G + wV * parts.V + wP * parts.P;
    items.push({ track: c, score, parts, reasons, discovery });
  }

  items.sort((a, b) => b.score - a.score);
  return items.slice(0, limit);
}
