// 音に反応する演出用の値。AnalyserNode の周波数データ（0〜255）から、低音・中音・高音の強さと「キック」を求める。
// DOM にも Web Audio にも触れない純粋な関数なので、合成した信号で単体テストできる。
//
// キックの考え方: 低音の強さ b が、「少し前までの平均」より目立って大きく、しかも増えている瞬間に 1 になる。
//   平均との比で見るので、音量が大きくても小さくても働く（固定のしきい値だと、小さい音で反応しない）。
//   一度反応したら、少しのあいだは次を数えない（ひとつのキックで何度も光らないように）。

export interface Bands {
  bass: number; mid: number; high: number; // 0〜1。急に下がらないよう、ゆっくり落ちる
  kick: number; // キックの瞬間に 1、そのあと指数的に減る
  // 内部の状態
  prev: number; avg: number; since: number;
}
export const newBands = (): Bands => ({ bass: 0, mid: 0, high: 0, kick: 0, prev: 0, avg: 0, since: 1 });

export const KICK_RATIO = 1.18; // 平均の何倍を超えたらキックか
export const KICK_MIN = 0.22; // これより小さい低音はキックとみなさない
export const KICK_GAP = 0.2; // 次のキックを数えるまでの最短の間隔 [秒]（300 BPM 相当）

const band = (f: ArrayLike<number>, a: number, z: number) => { let t = 0; for (let k = a; k < z; k++) t += f[k] ?? 0; return t / (z - a) / 255; };

/** 1フレームぶん進める。dt は秒。freq は getByteFrequencyData の結果（fftSize 512 → 256 個、1個あたり約86Hz） */
export function stepBands(s: Bands, freq: ArrayLike<number>, dt: number): void {
  const b = band(freq, 1, 6);
  s.bass = Math.max(b, s.bass * Math.exp(-dt * 6));
  s.mid = Math.max(band(freq, 6, 40), s.mid * Math.exp(-dt * 8));
  s.high = Math.max(band(freq, 40, 120), s.high * Math.exp(-dt * 10));
  s.since += dt;
  // 平均は、上がるときはゆっくり、下がるときは速く追う（キックの山に引きずられないように）
  const tau = b > s.avg ? 0.9 : 0.3;
  s.avg += (b - s.avg) * (1 - Math.exp(-dt / tau));
  const hit = b > KICK_MIN && b > s.avg * KICK_RATIO && b - s.prev > 0.01 && s.since >= KICK_GAP;
  if (hit) { s.kick = 1; s.since = 0; } else s.kick *= Math.exp(-dt * 7);
  s.prev = b;
}
