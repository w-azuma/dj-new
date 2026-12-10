// ルート探索の検証。合成した「曲の世界」（ジャンルの軸 0〜10 の上に、エネルギーの違う曲をばらまく）で、
// Last.fm の「類似曲」を、近い曲8つで真似して、道が正しく作られるかを確かめる。
// 実行: npx tsx server/route.test.ts
import type { TrackFeature } from "../shared/types";
import { SHAPES, type Shape, energyOf, planRoute, tagDistance, targetCurve } from "./route";

let fail = 0;
const ok = (c: boolean, m: string) => { if (!c) { fail++; console.error("NG", m); } else console.log("OK", m); };

function rng(seed: number) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }

interface W { tracks: (TrackFeature & { p: number })[] }
function world(seed: number, n = 120): W {
  const r = rng(seed);
  const tracks = Array.from({ length: n }, (_, i) => {
    const p = r() * 10, e = r();
    const tags: Record<string, number> = { energetic: e, chill: 1 - e };
    for (let k = 0; k <= 10; k++) { const w = Math.exp(-((p - k) ** 2) / 2); if (w > 0.05) tags[`g${k}`] = w * 2.5; }
    return { id: `t${i}`, title: `T${i}`, artist: `A${i}`, tags, genres: [], source: ["sample"], p } as TrackFeature & { p: number };
  });
  return { tracks };
}
const expandOf = (w: W) => async (t: TrackFeature) => {
  const p = (t as any).p as number;
  return w.tracks.filter((x) => x.id !== t.id).sort((a, b) => Math.abs(a.p - p) - Math.abs(b.p - p)).slice(0, 10);
};
const nearest = (w: W, p: number) => [...w.tracks].sort((a, b) => Math.abs(a.p - p) - Math.abs(b.p - p))[0];

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const sd = (xs: number[]) => { const m = mean(xs); return Math.sqrt(mean(xs.map((x) => (x - m) ** 2))); };

// 基本: 20個の世界で、出発 p≈0.2 → ゴール p≈2.8
let good = 0, unique = 0, monotone = 0, smoother = 0, total = 0;
for (let s = 1; s <= 20; s++) {
  const w = world(s), start = nearest(w, 0.2), goal = nearest(w, 2.8);
  const route = await planRoute({ start, goal, steps: 4, shape: "smooth", expand: expandOf(w) });
  total++;
  if (!route) continue;
  if (route.tracks.length === 6 && route.tracks[0].id === start.id && route.tracks[5].id === goal.id) good++;
  if (new Set(route.tracks.map((t) => t.id)).size === route.tracks.length) unique++;
  const prog = route.tracks.map((t) => tagDistance(t, goal));
  if (prog.every((d, i) => i === 0 || d <= prog[i - 1] + 0.05)) monotone++;
  const direct = tagDistance(start, goal);
  if (Math.max(...route.dists) < direct * 0.9 && mean(route.dists) < direct * 0.6) smoother++;
}
ok(good === total, `${total}個の世界すべてで、出発→途中4曲→ゴールの6曲の道ができる（${good}/${total}）`);
ok(unique === total, `同じ曲を2回通らない（${unique}/${total}）`);
ok(monotone >= total * 0.9, `ゴールまでの距離が、ほぼ単調に縮む（${monotone}/${total}）`);
ok(smoother >= total * 0.9, `一歩の大きさが、出発とゴールの距離よりずっと小さい（${smoother}/${total}）`);

// 比較: 「毎回、ゴールにいちばん近い類似曲を選ぶ」だけの貪欲法
let oursMax = 0, smoothMax = 0, greedyMax = 0, oursErr = 0, greedyErr = 0, cnt = 0;
for (let s = 1; s <= 20; s++) {
  const w = world(s), start = nearest(w, 0.2), goal = nearest(w, 2.8), ex = expandOf(w);
  const route = await planRoute({ start, goal, steps: 4, shape: "peak", expand: ex });
  const sm = await planRoute({ start, goal, steps: 4, shape: "smooth", expand: ex });
  if (!route || !sm) continue;
  smoothMax += Math.max(...sm.dists);
  const path = [start]; const used = new Set([start.id, goal.id]);
  for (let i = 0; i < 4; i++) { const c = (await ex(path[path.length - 1])).filter((x) => !used.has(x.id)).sort((a, b) => tagDistance(a, goal) - tagDistance(b, goal))[0]; if (!c) break; path.push(c); used.add(c.id); }
  path.push(goal);
  const gd = path.slice(1).map((t, i) => tagDistance(path[i], t));
  oursMax += Math.max(...route.dists); greedyMax += Math.max(...gd);
  oursErr += mean(route.energy.map((e, i) => Math.abs(e - route.target[i])));
  greedyErr += mean(path.map((t, i) => Math.abs(energyOf(t).value - route.target[i])));
  cnt++;
}
console.log(`  いちばん大きな一歩（小さいほどつなぎやすい）: 探索 ${(oursMax / cnt).toFixed(3)} / 貪欲法 ${(greedyMax / cnt).toFixed(3)}`);
console.log(`  （形が「なめらか」のとき: ${(smoothMax / cnt).toFixed(3)}。山場ありは、形に合わせるぶん、一歩が少し大きくなる）`);
console.log(`  山場ありの目標とのずれ: 探索 ${(oursErr / cnt).toFixed(3)} / 貪欲法 ${(greedyErr / cnt).toFixed(3)}`);
ok(smoothMax <= greedyMax * 1.1, "形が「なめらか」のとき、いちばん大きな一歩は、貪欲法と同じくらいか、より小さい");
ok(oursErr < greedyErr * 0.6, "盛り上がりの形には、貪欲法よりずっと沿う");

// ゴールが遠いとき（タグの距離が、どれも 1 に近く、「どちらに進むか」が分かりにくい）: 途中6曲で、p≈0.2 → p≈4.2
{
  let om = 0, gm = 0, c2 = 0, okc = 0;
  for (let s = 1; s <= 20; s++) {
    const w = world(s, 200), start = nearest(w, 0.2), goal = nearest(w, 4.2), ex = expandOf(w);
    const r = await planRoute({ start, goal, steps: 6, shape: "smooth", expand: ex });
    if (!r) continue;
    const path = [start]; const used = new Set([start.id, goal.id]);
    for (let i = 0; i < 6; i++) { const c = (await ex(path[path.length - 1])).filter((x) => !used.has(x.id)).sort((a, b) => tagDistance(a, goal) - tagDistance(b, goal))[0]; if (!c) break; path.push(c); used.add(c.id); }
    path.push(goal);
    const gd = path.slice(1).map((t, i) => tagDistance(path[i], t));
    om += r.maxHop; gm += Math.max(...gd); c2++; if (r.tracks.length === 8) okc++;
  }
  console.log(`  遠いゴール: いちばん大きな一歩 探索 ${(om / c2).toFixed(3)} / 貪欲法 ${(gm / c2).toFixed(3)}`);
  ok(okc === c2 && om <= gm * 1.1, "遠いゴールでも道ができ、いちばん大きな一歩は貪欲法と同じくらいか、より小さい");
}

// 盛り上がりの形: 山場あり → 途中のエネルギーが、両端の平均より高い。谷あり → 低い
for (const [shape, sign] of [["peak", 1], ["valley", -1]] as [Shape, number][]) {
  let hit = 0, tot = 0, errShape = 0, errSmooth = 0;
  for (let s = 1; s <= 20; s++) {
    const w = world(s), start = nearest(w, 0.2), goal = nearest(w, 2.8), ex = expandOf(w);
    const a = await planRoute({ start, goal, steps: 4, shape, expand: ex });
    const b = await planRoute({ start, goal, steps: 4, shape: "smooth", expand: ex });
    if (!a || !b) continue;
    tot++;
    const ends = (a.energy[0] + a.energy[a.energy.length - 1]) / 2, mid = a.energy.slice(1, -1);
    if (sign > 0 ? Math.max(...mid) > ends + 0.1 : Math.min(...mid) < ends - 0.1) hit++;
    const tg = a.target; // 同じ目標曲線に対する、ずれ
    errShape += mean(a.energy.map((e, i) => Math.abs(e - tg[i])));
    errSmooth += mean(b.energy.map((e, i) => Math.abs(e - tg[i])));
  }
  console.log(`  ${shape}: 目標とのずれ（小さいほど沿う）: その形で探索 ${(errShape / tot).toFixed(3)} / なめらかで探索 ${(errSmooth / tot).toFixed(3)}`);
  ok(hit >= tot * 0.8, `形「${shape}」: 途中のエネルギーが、両端より${sign > 0 ? "高く" : "低く"}なる（${hit}/${tot}）`);
  ok(errShape < errSmooth, `形「${shape}」: 目標の曲線に、なめらか探索より沿う`);
}

// 目標曲線と、端の条件
const tc = targetCurve(0.2, 0.8, 4, "peak");
ok(tc.length === 6 && Math.abs(tc[0] - 0.2) < 1e-9 && Math.abs(tc[5] - 0.8) < 1e-9, "目標曲線は、両端が出発とゴールのエネルギーに一致し、長さは steps+2");
ok(tc[2] > (0.2 + (0.8 - 0.2) * 0.4) + 0.1, "山場あり: 途中が直線より高い");
ok(targetCurve(0.9, 0.9, 3, "peak").every((x) => x <= 1) && targetCurve(0.1, 0.1, 3, "valley").every((x) => x >= 0), "0〜1 に収まる");
ok(SHAPES.length === 4, "形は4種類");

// エネルギー推定
const mk = (tags: Record<string, number>): TrackFeature => ({ id: "x", title: "x", artist: "x", tags, genres: [], source: [] });
ok(energyOf(mk({ energetic: 1, dance: 0.8 })).value > 0.8, "energetic / dance のタグ: 高い");
ok(energyOf(mk({ chill: 1, ambient: 0.8 })).value < 0.2, "chill / ambient のタグ: 低い");
ok(!energyOf(mk({ rock: 1, jpop: 0.5 })).known && energyOf(mk({ rock: 1 })).value === 0.5, "ムードのタグがないときは、known=false で 0.5");

// 失敗の扱い
const w1 = world(3);
const none = await planRoute({ start: nearest(w1, 0.2), goal: nearest(w1, 2.8), steps: 3, shape: "smooth", expand: async () => [] });
ok(none === null, "候補がまったく取れないときは null");
for (const steps of [1, 2, 6]) {
  const r = await planRoute({ start: nearest(w1, 0.2), goal: nearest(w1, 2.8), steps, shape: "wave", expand: expandOf(w1) });
  ok(!!r && r.tracks.length === steps + 2, `途中${steps}曲でも道ができる`);
}
process.exit(fail ? 1 : 0);
