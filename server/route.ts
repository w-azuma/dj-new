// ルート探索: 出発の曲からゴールの曲まで、少しずつ変わる曲の「道」を探す。
// 「次の1曲」ではなく、セット全体を設計する。外部APIには触れない（候補の取得は expand として外から渡す）ので、
// 合成したデータで単体テストできる。
//
// 考え方
//   ・曲どうしの距離 = タグの違い（コサイン類似度 + 上位タグの重なり）。近い曲どうしを、つないでいく。
//   ・両側から探す（双方向のビームサーチ）: 出発の曲から前へ、ゴールの曲から後ろへ、それぞれ「類似曲」をたどって
//     道を伸ばし、真ん中で出会う組み合わせのうち、全体の費用がいちばん小さいものを選ぶ。
//       費用 = 隣どうしの距離 + 「盛り上がりの形」とのずれ + 距離のばらつき
//     片側だけでたどると、ゴールが遠いあいだは「どちらに進めばいいか」が分からない（タグの距離がどれも 1 に近い）ので、
//     両側から近づけて、真ん中の一歩の大きさで、道がつながるかを見る。
//   ・盛り上がりの形: タグから推定したエネルギー（0〜1）が、出発とゴールのあいだで、選んだ形（なめらか・山場あり・
//     谷あり・波）に沿うようにする。エネルギーは推定値で、実際のBPMや音量ではない。

import type { TrackFeature } from "../shared/types";
import { cosine, genreSet, jaccard, moodVector, normTags } from "./recommend";

export type Shape = "smooth" | "peak" | "valley" | "wave";
export const SHAPES: Shape[] = ["smooth", "peak", "valley", "wave"];
export const SHAPE_LABEL: Record<Shape, string> = {
  smooth: "なめらか", peak: "山場あり（途中で盛り上げる）", valley: "谷あり（途中で落ち着く）", wave: "波（上下する）",
};

/** 曲どうしの距離（0 = 同じ、1 = まったく違う） */
export function tagDistance(a: TrackFeature, b: TrackFeature): number {
  const cos = cosine(normTags(a.tags), normTags(b.tags));
  const jac = jaccard(genreSet(a), genreSet(b));
  return 1 - (0.7 * cos + 0.3 * jac);
}

/** ムードごとの、エネルギーへの寄与（高いほど、盛り上がる曲） */
const MOOD_ENERGY: Record<string, number> = { energetic: 1, happy: 0.7, dark: 0.6, dreamy: 0.3, sad: 0.2, chill: 0.1 };

/** タグから推定したエネルギー。ムードを表すタグが少ないときは known = false（0.5 を返す） */
export function energyOf(t: TrackFeature): { value: number; known: boolean } {
  const v = moodVector(t.tags);
  let sum = 0, w = 0;
  for (const [m, share] of Object.entries(v)) { sum += (MOOD_ENERGY[m] ?? 0.5) * share; w += share; }
  return w < 0.02 ? { value: 0.5, known: false } : { value: sum / w, known: true };
}

/** 目標のエネルギー曲線。出発（0）とゴール（steps+1）のあいだを直線でつなぎ、形に応じて山や谷を足す。長さは steps + 2 */
export function targetCurve(eStart: number, eGoal: number, steps: number, shape: Shape): number[] {
  const n = steps + 1;
  return Array.from({ length: n + 1 }, (_, i) => {
    const x = i / n, base = eStart + (eGoal - eStart) * x;
    const bump = shape === "peak" ? 0.3 * Math.sin(Math.PI * x)
      : shape === "valley" ? -0.3 * Math.sin(Math.PI * x)
      : shape === "wave" ? 0.25 * Math.sin(2 * Math.PI * x)
      : 0;
    return Math.max(0, Math.min(1, base + bump));
  });
}

const std = (xs: number[]) => { if (xs.length < 2) return 0; const m = xs.reduce((a, b) => a + b, 0) / xs.length; return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length); };

export interface RouteResult {
  tracks: TrackFeature[]; // 出発 + 途中の曲 + ゴール（steps + 2 曲）
  dists: number[]; // 隣どうしの距離（steps + 1 個）
  energy: number[]; // 各曲の推定エネルギー
  energyKnown: boolean[]; // 推定の根拠（ムードのタグ）があったか
  target: number[]; // 目標のエネルギー曲線
  cost: number;
  maxHop: number; // いちばん大きな一歩（大きいときは、途中の曲を増やすと、なめらかになる）
  gapIndex: number; // いちばん大きな一歩の位置（tracks[gapIndex] → tracks[gapIndex + 1]）
}

export interface PlanOptions {
  start: TrackFeature;
  goal: TrackFeature;
  steps: number; // 途中の曲の数（1以上）
  shape: Shape;
  expand: (t: TrackFeature) => Promise<TrackFeature[]>; // 類似曲（タグ付き）。出発側にも、ゴール側にも使う
  beam?: number; // 各段階で残す道の数
}

interface Path { nodes: TrackFeature[]; cost: number } // nodes は、origin を除く。origin から遠くなる順

// 一歩の大きさは、「理想の一歩 H」（出発とゴールの距離 ÷ 歩数）に近いほどよい。小さすぎる一歩（進まない）も、
// 大きすぎる一歩（つなぎにくい）も罰する。距離の合計を最小にすると、小さな一歩ばかりになって、最後に大きな一歩が残る
const hopCost = (d: number, e: number, want: number, H: number) => 3 * (d - H) ** 2 + 0.8 * Math.abs(e - want);

/**
 * origin から depth 曲ぶん、類似曲をたどる。positions[i] は i 曲目の目標エネルギー（i = 0 が origin に隣り合う曲）。
 * 道の順位づけには、「反対側の端への近さ」を少し加える。
 */
async function grow(
  origin: TrackFeature, other: TrackFeature, depth: number, positions: number[], beamW: number, expand: PlanOptions["expand"], H: number,
): Promise<Path[]> {
  let paths: (Path & { f: number })[] = [{ nodes: [], cost: 0, f: 0 }];
  for (let i = 0; i < depth; i++) {
    const next: (Path & { f: number })[] = [];
    for (const p of paths) {
      const last = p.nodes[p.nodes.length - 1] ?? origin;
      const used = new Set([origin.id, other.id, ...p.nodes.map((t) => t.id)]);
      for (const c of await expand(last)) {
        if (used.has(c.id)) continue;
        const cost = p.cost + hopCost(tagDistance(last, c), energyOf(c).value, positions[i], H);
        next.push({ nodes: [...p.nodes, c], cost, f: cost + 1.0 * tagDistance(c, other) }); // 反対側の端に近いほどよい
      }
    }
    if (!next.length) return [];
    next.sort((a, b) => a.f - b.f);
    paths = next.slice(0, beamW);
  }
  return paths;
}

/** 道を探す。道がつながらないときは、null */
export async function planRoute(o: PlanOptions): Promise<RouteResult | null> {
  const { start, goal, steps, shape } = o;
  const beamW = o.beam ?? 4;
  const eS = energyOf(start).value, eG = energyOf(goal).value;
  const target = targetCurve(eS, eG, steps, shape);
  const a = Math.ceil(steps / 2), b = steps - a; // 前から a 曲、後ろから b 曲
  const H = tagDistance(start, goal) / (steps + 1); // 理想の一歩
  const fwd = await grow(start, goal, a, target.slice(1, 1 + a), beamW, o.expand, H);
  if (!fwd.length) return null;
  // 後ろ側: ゴールに隣り合う曲から順に、目標は target[steps], target[steps - 1], ...
  const bwdTargets = Array.from({ length: b }, (_, i) => target[steps - i]);
  const bwd = b ? await grow(goal, start, b, bwdTargets, beamW, o.expand, H) : [{ nodes: [], cost: 0 }];
  if (!bwd.length) return null;

  let best: RouteResult | null = null;
  for (const f of fwd) {
    for (const w of bwd) {
      const mid = [...f.nodes, ...[...w.nodes].reverse()]; // 出発側 → ゴール側の順
      if (new Set(mid.map((t) => t.id)).size !== mid.length) continue; // 同じ曲を2回通らない
      const tracks = [start, ...mid, goal];
      const dists = tracks.slice(1).map((t, i) => tagDistance(tracks[i], t));
      const joint = tagDistance(f.nodes[f.nodes.length - 1] ?? start, w.nodes[w.nodes.length - 1] ?? goal); // 出会う一歩
      const cost = f.cost + w.cost + hopCost(joint, 0, 0, H) + 1.0 * std(dists); // 出会う一歩は、距離だけで見る
      if (!best || cost < best.cost) {
        const en = tracks.map(energyOf);
        const maxHop = Math.max(...dists);
        best = { tracks, dists, energy: en.map((e) => e.value), energyKnown: en.map((e) => e.known), target, cost, maxHop, gapIndex: dists.indexOf(maxHop) };
      }
    }
  }
  return best;
}
