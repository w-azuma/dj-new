// 曲調（ムード）に合わせた、DJブースの周りの雰囲気。
// 曲のタグから求めたムードの割合（moodVector）と、推定したテンポ（BPM）から、ブースの色・霧・動きの速さを決める。
// 画面の描画（Three.js）には触れない純粋な関数なので、単体でテストできる。

import type { Mood } from "./types";

export interface Ambience {
  id: Mood | "neutral";
  label: string; // 画面に出す名前（「落ち着く（青緑）」など）
  ring1: number; // 背面のリング・照明の1色目
  ring2: number; // 2色目
  bg: number; // 背景色
  fog: number; // 霧の色
  fogDensity: number; // 霧の濃さ（大きいほど、奥が霞む）
  dust: number; // 漂う粒の色
  speed: number; // 動きの速さの倍率（0.5〜1.6）
  glow: number; // 光の強さの倍率
  css: string; // 画面の差し色（CSS）
}

/** ムードなし（タグが少ない曲・曲が選ばれていないとき）。もとのブースの見た目 */
export const NEUTRAL: Ambience = {
  id: "neutral", label: "標準", ring1: 0xff2bd6, ring2: 0x00e5ff, bg: 0x05040c, fog: 0x05040c, fogDensity: 0.011, dust: 0x9fb8ff, speed: 1, glow: 1, css: "#7c5cff",
};

type Palette = Omit<Ambience, "id" | "speed"> & { speed: number };

const P: Record<Mood, Palette> = {
  chill: { label: "落ち着く（青緑）", ring1: 0x2ec4b6, ring2: 0x3a86ff, bg: 0x030a12, fog: 0x061622, fogDensity: 0.014, dust: 0x9fe8ff, speed: 0.6, glow: 0.85, css: "#2ec4b6" },
  energetic: { label: "盛り上がる（赤橙）", ring1: 0xff3d2e, ring2: 0xffb23e, bg: 0x0d0405, fog: 0x14060a, fogDensity: 0.010, dust: 0xffc08a, speed: 1.5, glow: 1.25, css: "#ff5a2e" },
  happy: { label: "明るい（黄とピンク）", ring1: 0xffd23e, ring2: 0xff7ab8, bg: 0x0e0a06, fog: 0x160f0a, fogDensity: 0.010, dust: 0xfff0a0, speed: 1.15, glow: 1.1, css: "#ffc83e" },
  sad: { label: "切ない（藍色）", ring1: 0x5b6cff, ring2: 0x7a8fb8, bg: 0x03040b, fog: 0x070914, fogDensity: 0.016, dust: 0x8aa0d0, speed: 0.55, glow: 0.7, css: "#6a7dff" },
  dark: { label: "ダーク（赤と黒）", ring1: 0xff1a3c, ring2: 0x8a0a2a, bg: 0x060203, fog: 0x12040a, fogDensity: 0.018, dust: 0xff6070, speed: 1.0, glow: 0.9, css: "#ff2a4a" },
  dreamy: { label: "夢見心地（薄紫）", ring1: 0xb388ff, ring2: 0xff9de6, bg: 0x0a0618, fog: 0x120a26, fogDensity: 0.013, dust: 0xe4c8ff, speed: 0.7, glow: 1.0, css: "#b388ff" },
};

const MIN_SHARE = 0.03; // これより小さいと、ムードを表すタグが足りないとして、標準にする
const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x));

/**
 * 雰囲気を決める。
 *   ・いちばん割合の大きいムードの色にする。2番目が1番目の 6割以上あるときは、リングの2色目に、2番目のムードの色を使う
 *   ・動きの速さは、ムードの基準と、テンポ（124 BPM = 1.0、0.6〜1.5 に収める）を半分ずつ混ぜる
 */
export function pickAmbience(vec: Partial<Record<Mood, number>> | undefined, bpm?: number): Ambience {
  const ranked = (Object.entries(vec ?? {}) as [Mood, number][]).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  const top = ranked[0];
  if (!top || top[1] < MIN_SHARE) {
    return bpm ? { ...NEUTRAL, speed: 0.5 * NEUTRAL.speed + 0.5 * clamp(bpm / 124, 0.6, 1.5) } : NEUTRAL;
  }
  const base = P[top[0]];
  const second = ranked[1];
  const mixed = second && second[1] >= 0.6 * top[1] ? P[second[0]] : undefined;
  const tempo = bpm && bpm > 0 ? clamp(bpm / 124, 0.6, 1.5) : base.speed;
  return { id: top[0], ...base, ring2: mixed ? mixed.ring1 : base.ring2, speed: 0.5 * base.speed + 0.5 * tempo };
}

/** 2つの色（0xRRGGBB）を、t（0〜1）の割合で混ぜる */
export function mixHex(a: number, b: number, t: number): number {
  const ch = (x: number, s: number) => (x >> s) & 255;
  const m = (s: number) => Math.round(ch(a, s) + (ch(b, s) - ch(a, s)) * clamp(t, 0, 1));
  return (m(16) << 16) | (m(8) << 8) | m(0);
}

/** 照明の調整。bright・speed は倍率（0〜2、1 = そのまま）、hue は色相のずらし（度、0〜360） */
export interface LightTune { bright: number; speed: number; hue: number }
export const DEFAULT_TUNE: LightTune = { bright: 1, speed: 1, hue: 0 };

/** 保存された値や、画面の入力を、範囲内の調整の値にそろえる（壊れた値は、もとの値にする） */
export function normTune(x: unknown): LightTune {
  const o = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
  const num = (v: unknown, d: number, lo: number, hi: number) => (typeof v === "number" && Number.isFinite(v) ? clamp(v, lo, hi) : d);
  return { bright: num(o.bright, 1, 0, 2), speed: num(o.speed, 1, 0, 2), hue: ((num(o.hue, 0, -3600, 3600) % 360) + 360) % 360 };
}
