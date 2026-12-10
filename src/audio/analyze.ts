// 曲のテンポ（BPM）と調（キー）を、試聴音源の波形から推定する。
// 外部の情報資源に頼らず、ブラウザで取得済みの30秒の音源を解析する（Spotify の audio-features は新規アプリでは使えなくなったため）。
// 目的: DJ がミックスするときの目安（BPM差・ハーモニックミキシング）を、推薦に加える。
// 精度: 推定値。ポップス・ダンス系では実用的だが、テンポ変化の多い曲や無拍の曲は外れることがある。

export interface Feature {
  bpm: number; // 推定テンポ（60〜180に正規化）
  bpmConf: number; // 確からしさ（0〜1）
  beatOffset?: number; // 最初の拍の位置 [秒]（0〜1拍の範囲）。ビート合わせに使う
  tonic: number; // 主音 0=C … 11=B
  minor: boolean;
  keyConf: number; // 確からしさ（0〜1）
  camelot: string; // 例 "8A"（キーの相性を見るための番号）
  keyName: string; // 例 "Am"
}

const NOTE = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const yieldUi = () => new Promise<void>((r) => setTimeout(r, 0));

/** Camelot Wheel の番号。長調 C=8B、短調 A=8A（平行調は同じ番号） */
export function camelotOf(tonic: number, minor: boolean): string {
  const majorTonic = minor ? (tonic + 3) % 12 : tonic;
  const n = ((majorTonic * 7) % 12) + 8;
  return `${n > 12 ? n - 12 : n}${minor ? "A" : "B"}`;
}

/* ---------- テンポ ---------- */

/** 音量の立ち上がり（オンセット）の列をつくり、自己相関でテンポを決める */
export async function estimateBpm(x: Float32Array, sr: number): Promise<{ bpm: number; conf: number; offset: number }> {
  const hop = Math.round(sr * 0.01); // 10ms
  const frames = Math.floor(x.length / hop);
  if (frames < 300) return { bpm: 0, conf: 0, offset: 0 };
  // 低音〜中音を強調するため、簡単なローパス（移動平均）をかけて、フレームごとのエネルギーを求める
  const env = new Float32Array(frames);
  let lp = 0;
  for (let f = 0; f < frames; f++) {
    let e = 0;
    for (let i = f * hop; i < (f + 1) * hop; i++) {
      lp += 0.15 * (x[i] - lp);
      e += lp * lp + 0.25 * x[i] * x[i];
    }
    env[f] = Math.log1p(1000 * Math.sqrt(e / hop));
  }
  // オンセット強度: 立ち上がりだけを残し、平均を引く
  const on = new Float32Array(frames);
  for (let f = 1; f < frames; f++) on[f] = Math.max(0, env[f] - env[f - 1]);
  const mean = on.reduce((a, b) => a + b, 0) / frames;
  for (let f = 0; f < frames; f++) on[f] = Math.max(0, on[f] - mean);

  // 自己相関（ラグ = 60〜200BPM に相当する範囲）
  const fps = sr / hop;
  const minLag = Math.floor((fps * 60) / 200), maxLag = Math.ceil((fps * 60) / 60);
  const ac = new Float32Array(maxLag + 1);
  for (let lag = minLag; lag <= maxLag; lag++) {
    let s = 0;
    for (let f = lag; f < frames; f++) s += on[f] * on[f - lag];
    ac[lag] = s / (frames - lag);
  }
  await yieldUi();
  // テンポの事前分布（100〜140BPM 付近を少し優遇）で、倍・半分の取り違えを減らす
  let best = 0, bestV = -1, sum = 0, cnt = 0;
  for (let lag = minLag; lag <= maxLag; lag++) {
    const bpm = (fps * 60) / lag;
    const prior = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 120) / 0.9, 2));
    // 倍のラグ（半分のテンポ）にも拍があれば加点する
    const v = (ac[lag] + 0.5 * (ac[lag * 2] ?? 0)) * prior;
    sum += v; cnt++;
    if (v > bestV) { bestV = v; best = lag; }
  }
  if (best <= minLag || best >= maxLag) return { bpm: 0, conf: 0, offset: 0 };
  // 放物線補間で、ラグの小数部分まで求める
  const a = ac[best - 1], b = ac[best], c = ac[best + 1];
  const d = a - 2 * b + c;
  const lagF = best + (d !== 0 ? (0.5 * (a - c)) / d : 0);
  let bpm = (fps * 60) / lagF;
  while (bpm < 70) bpm *= 2;
  while (bpm > 180) bpm /= 2;
  const conf = Math.max(0, Math.min(1, (bestV / (sum / cnt) - 1) / 6));

  // 拍の位置: 1拍の長さで折りたたんで、オンセットがいちばん集まる位置を「拍の頭」とする
  const period = (fps * 60) / bpm; // 1拍のフレーム数（小数）
  const bins = Math.max(8, Math.round(period));
  const acc = new Float32Array(bins);
  for (let f = 0; f < frames; f++) acc[Math.floor(((f % period) / period) * bins) % bins] += on[f];
  let bi = 0;
  for (let k = 1; k < bins; k++) if (acc[k] > acc[bi]) bi = k;
  const offset = ((bi + 0.5) / bins) * (period / fps);
  return { bpm: Math.round(bpm * 10) / 10, conf, offset };
}

/* ---------- キー ---------- */

// Krumhansl-Schmuckler のキープロファイル
const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

function corr(a: number[], b: number[]): number {
  const n = a.length;
  const ma = a.reduce((s, v) => s + v, 0) / n, mb = b.reduce((s, v) => s + v, 0) / n;
  let sab = 0, saa = 0, sbb = 0;
  for (let i = 0; i < n; i++) { const da = a[i] - ma, db = b[i] - mb; sab += da * db; saa += da * da; sbb += db * db; }
  return saa && sbb ? sab / Math.sqrt(saa * sbb) : 0;
}

/** 音を 11025Hz 程度に落として、各音名のエネルギー（クロマ）を求め、キープロファイルと照らす */
export async function estimateKey(x: Float32Array, sr: number): Promise<{ tonic: number; minor: boolean; conf: number }> {
  const down = Math.max(1, Math.round(sr / 11025));
  const sr2 = sr / down;
  const n2 = Math.floor(x.length / down);
  const y = new Float32Array(n2);
  for (let i = 0; i < n2; i++) { let s = 0; for (let k = 0; k < down; k++) s += x[i * down + k]; y[i] = s / down; }

  const N = 4096, hop = 4096;
  const win = new Float32Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1));
  // 検出する音: C3〜B6（130Hz〜1.9kHz）。ゴーツェル法で、その周波数だけ計算する
  const notes: { pc: number; coef: number }[] = [];
  for (let m = 48; m < 96; m++) { // MIDI 48=C3
    const f = 440 * Math.pow(2, (m - 69) / 12);
    notes.push({ pc: m % 12, coef: 2 * Math.cos((2 * Math.PI * f) / sr2) });
  }
  const chroma = new Array(12).fill(0);
  const seg = new Float32Array(N);
  const frames = Math.floor((n2 - N) / hop);
  for (let f = 0; f < frames; f++) {
    for (let i = 0; i < N; i++) seg[i] = y[f * hop + i] * win[i];
    const frameChroma = new Array(12).fill(0);
    for (const { pc, coef } of notes) {
      let s1 = 0, s2 = 0;
      for (let i = 0; i < N; i++) { const s0 = seg[i] + coef * s1 - s2; s2 = s1; s1 = s0; }
      frameChroma[pc] += Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - coef * s1 * s2));
    }
    const tot = frameChroma.reduce((a, b) => a + b, 0) || 1; // 音量の大きい部分に偏らないよう、フレームごとに正規化
    for (let p = 0; p < 12; p++) chroma[p] += frameChroma[p] / tot;
    if (f % 8 === 7) await yieldUi();
  }
  let best = { tonic: 0, minor: false, r: -2 }, second = -2;
  for (let t = 0; t < 12; t++) {
    const rot = (p: number[]) => p.map((_, i) => p[(i - t + 12) % 12]);
    for (const minor of [false, true]) {
      const r = corr(chroma, rot(minor ? MINOR : MAJOR));
      if (r > best.r) { second = best.r; best = { tonic: t, minor, r }; }
      else if (r > second) second = r;
    }
  }
  return { tonic: best.tonic, minor: best.minor, conf: Math.max(0, Math.min(1, (best.r - second) * 6)) };
}

export async function analyzeSamples(x: Float32Array, sr: number): Promise<Feature> {
  const t = await estimateBpm(x, sr);
  const k = await estimateKey(x, sr);
  return {
    bpm: t.bpm, bpmConf: t.conf, beatOffset: t.offset, tonic: k.tonic, minor: k.minor, keyConf: k.conf,
    camelot: camelotOf(k.tonic, k.minor), keyName: NOTE[k.tonic] + (k.minor ? "m" : ""),
  };
}

/** 試聴音源のURLから、解析結果を求める（取得 → 解凍 → 解析） */
let sharedCtx: AudioContext | null = null;
export async function analyzeUrl(url: string): Promise<Feature> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const data = await r.arrayBuffer();
  sharedCtx ??= new AudioContext();
  const buf = await sharedCtx.decodeAudioData(data);
  const mono = new Float32Array(buf.length);
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const ch = buf.getChannelData(c);
    for (let i = 0; i < buf.length; i++) mono[i] += ch[i] / buf.numberOfChannels;
  }
  return analyzeSamples(mono, buf.sampleRate);
}

/* ---------- ミックスの相性 ---------- */

export interface Compat {
  score: number; // 0〜1。高いほどミックスしやすい
  bpmDiffPct: number; // テンポ差（倍・半分は同じとみなす）
  keyLabel: "同じ" | "隣" | "明暗違い" | "遠い" | "";
  text: string;
}

export function compat(a?: Feature, b?: Feature): Compat | null {
  if (!a || !b || !a.bpm || !b.bpm) return null;
  let ratio = b.bpm / a.bpm;
  while (ratio > 1.41) ratio /= 2;
  while (ratio < 0.71) ratio *= 2;
  const bpmDiffPct = Math.abs(ratio - 1) * 100;
  const bpmScore = Math.max(0, 1 - bpmDiffPct / 8); // ピッチ±8%で合わせられる範囲
  const na = parseInt(a.camelot), nb = parseInt(b.camelot);
  const dist = Math.min((na - nb + 12) % 12, (nb - na + 12) % 12);
  const sameLetter = a.camelot.slice(-1) === b.camelot.slice(-1);
  let keyScore: number, keyLabel: Compat["keyLabel"];
  if (dist === 0 && sameLetter) { keyScore = 1; keyLabel = "同じ"; }
  else if (dist === 0) { keyScore = 0.85; keyLabel = "明暗違い"; }
  else if (dist === 1 && sameLetter) { keyScore = 0.85; keyLabel = "隣"; }
  else if (dist === 2 && sameLetter) { keyScore = 0.5; keyLabel = "遠い"; }
  else { keyScore = Math.max(0, 0.3 - 0.05 * dist); keyLabel = "遠い"; }
  const score = 0.6 * bpmScore + 0.4 * keyScore;
  const text = `テンポ差 ${bpmDiffPct.toFixed(1)}%・キー ${a.camelot}→${b.camelot}（${keyLabel}）`;
  return { score, bpmDiffPct, keyLabel, text };
}
