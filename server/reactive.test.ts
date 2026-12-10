// 音の演出（キック検出）の検証。合成した「低音の強さ」の時系列を、AnalyserNode と同じ平滑化（0.75）に通して使う。
// 実行: npx tsx server/reactive.test.ts
import { KICK_GAP, newBands, stepBands } from "../src/audio/reactive";

let fail = 0;
const ok = (c: boolean, m: string) => { if (!c) { fail++; console.error("NG", m); } else console.log("OK", m); };

/** 低音が b のときの周波数データ（低音域だけ b、ほかは小さな値） */
const frame = (b: number, other = 0.1) => { const f = new Uint8Array(256); for (let k = 0; k < 256; k++) f[k] = Math.round((k >= 1 && k < 6 ? b : other) * 255); return f; };

interface Opt { bpm: number; floor: number; peak: number; fps: number; sec: number; smooth: number; decay?: number }
/** 拍ごとに、低音が floor から peak まで跳ね上がり、すぐ減衰する。返り値: [拍の数, 検出したキックの数, 拍と対応した数] */
function run(o: Opt, detect: (f: Uint8Array, dt: number) => number): [number, number, number] {
  const dt = 1 / o.fps, beat = 60 / o.bpm, decay = o.decay ?? 0.12;
  let sm = 0, kicks = 0, matched = 0, prevK = 0;
  const beats = Math.floor(o.sec / beat);
  const hitBeats = new Set<number>();
  for (let t = 0; t < o.sec; t += dt) {
    const ph = t % beat;
    const raw = o.floor + (o.peak - o.floor) * Math.exp(-ph / decay);
    sm = o.smooth * sm + (1 - o.smooth) * raw; // AnalyserNode の平滑化
    const k = detect(frame(sm), dt);
    if (k > 0.99 && prevK <= 0.99) { kicks++; const idx = Math.round((t - 0.05) / beat); if (Math.abs(t - idx * beat) < 0.15 || Math.abs(t - (idx + 1) * beat) < 0.15) { if (!hitBeats.has(idx)) { hitBeats.add(idx); matched++; } } }
    prevK = k;
  }
  return [beats, kicks, matched];
}
const newDetect = () => { const s = newBands(); return (f: Uint8Array, dt: number) => { stepBands(s, f, dt); return s.kick; }; };
/** 前の方式（固定のしきい値: 1フレームで 0.08 以上増え、0.45 より大きい） */
const oldDetect = () => { let prev = 0, kick = 0; return (f: Uint8Array, dt: number) => { let s = 0; for (let k = 1; k <= 5; k++) s += f[k]; const b = s / 5 / 255; if (b - prev > 0.08 && b > 0.45) kick = 1; else kick *= Math.exp(-dt * 7); prev = b; return kick; }; };

const cases: Opt[] = [
  { bpm: 120, floor: 0.30, peak: 0.95, fps: 60, sec: 12, smooth: 0.75 }, // 大きい音、はっきりしたキック
  { bpm: 128, floor: 0.30, peak: 0.80, fps: 60, sec: 12, smooth: 0.75 },
  { bpm: 100, floor: 0.35, peak: 0.60, fps: 60, sec: 12, smooth: 0.75 }, // 小さめの音
  { bpm: 120, floor: 0.20, peak: 0.45, fps: 60, sec: 12, smooth: 0.75 }, // かなり小さい音
  { bpm: 140, floor: 0.40, peak: 0.70, fps: 60, sec: 12, smooth: 0.75 },
  { bpm: 120, floor: 0.30, peak: 0.85, fps: 30, sec: 12, smooth: 0.75 }, // 画面が重いとき（30fps）
  { bpm: 120, floor: 0.30, peak: 0.85, fps: 144, sec: 12, smooth: 0.75 }, // 高リフレッシュレート
  { bpm: 90, floor: 0.30, peak: 0.80, fps: 60, sec: 12, smooth: 0.6 }, // 平滑化が弱い
];
let oldHit = 0, newHit = 0, total = 0;
for (const c of cases) {
  const [beats, nk, nm] = run(c, newDetect()), [, ok2, om] = run(c, oldDetect());
  total += beats; newHit += nm; oldHit += om;
  const recall = nm / beats, precision = nk ? nm / nk : 1;
  ok(recall >= 0.85 && precision >= 0.9, `${c.bpm} BPM 山${c.peak} 底${c.floor} ${c.fps}fps: 拍${beats}に対し検出${nk}（一致${nm}、再現${(recall * 100).toFixed(0)}%、的中${(precision * 100).toFixed(0)}%） / 前の方式は一致${om}`);
  void ok2;
}
console.log(`  合計: 新方式 ${newHit}/${total}、前の方式 ${oldHit}/${total}`);
ok(newHit > oldHit, "新しい検出は、前の固定しきい値より多くの拍を捉える");

// 誤検出しないこと
const [, sustained] = run({ bpm: 120, floor: 0.7, peak: 0.7, fps: 60, sec: 10, smooth: 0.75 }, newDetect());
ok(sustained <= 1, `一定の低音（キックなし）では光らない（検出${sustained}回。最初の立ち上がり1回は許す）`);
const [, silence] = run({ bpm: 120, floor: 0, peak: 0, fps: 60, sec: 10, smooth: 0.75 }, newDetect());
ok(silence === 0, "無音では光らない");
const [, tiny] = run({ bpm: 120, floor: 0.05, peak: 0.15, fps: 60, sec: 10, smooth: 0.75 }, newDetect());
ok(tiny === 0, "ごく小さい低音は、キックとみなさない");

// 間隔と減衰
{
  const s = newBands(); const f = frame(0.9); let n = 0, prev = 0; s.avg = 0.2; s.prev = 0.2;
  for (let i = 0; i < 60; i++) { stepBands(s, f, 1 / 60); if (s.kick > 0.99 && prev <= 0.99) n++; prev = s.kick; }
  ok(n === 1, `大きな音が続いても、1秒で光るのは 1回（最短間隔 ${KICK_GAP}秒）`);
  const g = newBands(); g.kick = 1; stepBands(g, frame(0), 0.1);
  ok(g.kick < 0.55 && g.kick > 0.4, "光は 0.1秒で約半分に減る");
}
process.exit(fail ? 1 : 0);
