// 好みへの自動調整: 👍/👎 の評価から、推薦スコアの重み（類似・ジャンル・雰囲気・人気）と、アーティストごとの加減点を求める。
// 学習といっても単純な規則で、評価が少ないうちは効かせず、増えるほど強める（説明しやすく、暴走しない）。

import type { Recommendation, ScoreParts } from "../shared/types";

export type Weights = [number, number, number, number]; // M, G, V, P の順
const KEYS: (keyof ScoreParts)[] = ["M", "G", "V", "P"];

export interface Rated {
  artist: string;
  rating: 1 | -1;
  parts?: ScoreParts;
}

export interface Profile {
  n: number; // 使った評価の数（成分つき）
  strength: number; // 0〜1。評価が10件で最大
  weights: Weights; // 調整後の重み（合計1）
  artistBias: Record<string, number>; // アーティスト名（小文字）→ 加減点
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/**
 * 合う（+1）と評価された曲の成分が高く、合わない（−1）の成分が低い方向へ、重みを動かす。
 * w'_k = w_k * (1 + 0.8 * s * d_k)   d_k = Σ rating × (parts_k − 0.5) / n   s = min(1, n/10)
 */
export function learn(base: Weights, ratings: Rated[]): Profile {
  const withParts = ratings.filter((r) => r.parts);
  const n = withParts.length;
  const strength = Math.min(1, n / 10);
  const d = [0, 0, 0, 0];
  for (const r of withParts) KEYS.forEach((k, i) => { d[i] += r.rating * (r.parts![k] - 0.5); });
  const raw = base.map((w, i) => Math.max(0.03, w * (1 + 0.8 * strength * (n ? d[i] / n : 0) * 2))) as Weights;
  const sum = raw.reduce((a, b) => a + b, 0);
  const weights = raw.map((w) => w / sum) as Weights;

  const artistBias: Record<string, number> = {};
  for (const r of ratings) {
    const a = r.artist.toLowerCase();
    artistBias[a] = (artistBias[a] ?? 0) + r.rating;
  }
  for (const a of Object.keys(artistBias)) artistBias[a] = clamp(artistBias[a] * 0.03, -0.08, 0.08);
  return { n, strength, weights, artistBias };
}

/** 調整後のスコア。成分に新しい重みをかけ、アーティストの加減点を足す（0〜1に収める） */
export function personalScore(r: Recommendation, p: Profile): number {
  const s = KEYS.reduce((acc, k, i) => acc + p.weights[i] * r.parts[k], 0);
  return clamp(s + (p.artistBias[r.track.artist.toLowerCase()] ?? 0) * p.strength, 0, 1);
}
