// AI DJ のタイミングの検証。0.4秒ごとの時計で、30秒の試聴音源（終わると先頭に戻る）を8曲つなぐ様子を再現する。
// 実行: npx tsx server/aidj.test.ts
import { DJ_MAX, MARGIN, decideMix, mixSeconds } from "../src/audio/aidj";

let fail = 0;
const ok = (c: boolean, m: string) => { if (!c) { fail++; console.error("NG", m); } else console.log("OK", m); };

const TICK = 0.4, DURATION = 30;
interface Result { transitions: number; interrupted: number; minPlayed: number; maxGap: number; doubleFire: number }

/** bpmOf(i): i曲目の BPM。rateOf(i): そのときの再生速度（ピッチ）。ミックス中の新曲は、位相合わせで 0〜1拍ぶん進んだ位置から始まる */
function simulate(bpmOf: (i: number) => number, rateOf: (i: number) => number, startPhase = 0.3): Result {
  let t = 0, i = 0, pos = 0, mixing: { endsAt: number; fromEndsAt: number } | null = null, count = 0;
  const r: Result = { transitions: 0, interrupted: 0, minPlayed: Infinity, maxGap: 0, doubleFire: 0 };
  let startedAt = 0, lastFire = -1;
  while (count < DJ_MAX && t < 2000) {
    t += TICK;
    const rate = rateOf(i);
    pos += TICK * rate;
    if (pos >= DURATION) { pos -= DURATION; r.interrupted++; /* つなぐ前に曲の終わり = 先頭に戻って音が飛ぶ */ }
    if (mixing) {
      if (t >= mixing.endsAt) mixing = null; // 終わったら、古いデッキは止まる
      continue;
    }
    const dec = decideMix({ duration: DURATION, pos, rate, bpm: bpmOf(i) });
    if (dec.mix) {
      if (lastFire === t) r.doubleFire++;
      lastFire = t;
      const len = mixSeconds(bpmOf(i), rate, dec.beats);
      // ミックスの途中で、いまの曲が終わらないか（残り時間 ≥ つなぎの長さ）
      const left = (DURATION - pos) / rate;
      if (left < len - 1e-6) r.interrupted++;
      r.minPlayed = Math.min(r.minPlayed, (t - startedAt));
      r.maxGap = Math.max(r.maxGap, left - len);
      mixing = { endsAt: t + len, fromEndsAt: t + left };
      count++; r.transitions++;
      i++; pos = startPhase * (60 / bpmOf(i)) * rateOf(i); startedAt = t; // 新しい曲は、先頭ではなく位相合わせの位置から
    }
  }
  return r;
}

for (const bpm of [60, 75, 90, 100, 120, 128, 140, 160, 174, 190]) {
  for (const rate of [0.92, 1, 1.08]) {
    const r = simulate(() => bpm, () => rate);
    ok(r.transitions === DJ_MAX && r.interrupted === 0 && r.doubleFire === 0, `${bpm} BPM ×${rate}: ${DJ_MAX}曲つながり、途中で音が飛ばない（余裕 最大${r.maxGap.toFixed(1)}秒）`);
  }
}
// 曲ごとにテンポが違う（実際のセット）
const mixed = [128, 95, 140, 80, 122, 100, 150, 110, 124];
const r2 = simulate((i) => mixed[i % mixed.length], (i) => 1 + ((i % 3) - 1) * 0.05);
ok(r2.transitions === DJ_MAX && r2.interrupted === 0, `曲ごとにテンポが違っても、途中で音が飛ばない`);

// 個別の判定
const d1 = decideMix({ duration: 30, pos: 2, rate: 1, bpm: 128 });
ok(!d1.mix, "始まって2秒では、つながない");
const mixSec128 = mixSeconds(128, 1);
ok(Math.abs(mixSec128 - 7.5) < 1e-9, "128 BPM の16拍は 7.5秒");
const d2 = decideMix({ duration: 30, pos: 30 - (mixSec128 + MARGIN) - 0.1, rate: 1, bpm: 128 });
ok(!d2.mix && d2.wait > 0 && d2.wait < 0.2, "つなぎの長さ+余裕の、直前までは待つ");
ok(decideMix({ duration: 30, pos: 30 - (mixSec128 + MARGIN) + 0.01, rate: 1, bpm: 128 }).mix, "つなぎの長さ+余裕になったら始める");
const slow = decideMix({ duration: 30, pos: 12, rate: 1, bpm: 50 });
ok(slow.beats < 16, "テンポが遅いときは、拍の数を減らして、終わりに間に合わせる（50 BPM → " + slow.beats + "拍）");
ok(decideMix({ duration: 30, pos: 29.5, rate: 1, bpm: 120 }).mix, "ぎりぎりなら、すぐ始める");
ok(decideMix({ duration: 30, pos: 25, rate: 1.08, bpm: 120 }).mix && !decideMix({ duration: 30, pos: 10, rate: 1.08, bpm: 120 }).mix, "再生速度が速いときも、実時間で数える");
ok(mixSeconds(120, 1.08) < mixSeconds(120, 1), "ピッチを上げると、つなぎは短くなる");
process.exit(fail ? 1 : 0);
