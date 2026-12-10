// つなぎのフレーズ（ブリッジ）の自動作曲。
// 2曲の BPM とキー（試聴音源から推定した値）と、Last.fm のタグを材料に、4小節の短い伴奏を作る。
//   ・前半2小節: いまの曲のキーで進行する
//   ・3小節目  : 次の曲のキーの「属和音（ドミナント）」へ移り、緊張をつくる
//   ・4小節目  : 次の曲のキーの主和音へ向かって、ライザー（上昇するノイズ）で盛り上げる
// 音は Web Audio ではなく、波形を直接計算して作る（OfflineAudioContext に頼らず、どの環境でも同じ音になり、テストもできる）。

export interface KeyInfo { tonic: number; minor: boolean }

export type Timbre = "soft" | "bright" | "dark";

export interface BridgePlan {
  bpm: number;
  bars: number;
  chords: { root: number; notes: number[]; label: string }[]; // 1小節に1つ。notes は MIDI ノート番号
  timbre: Timbre;
  kick: boolean; // 四つ打ちのキックを入れるか
  fromKey: string;
  toKey: string;
  summary: string; // 画面に出す説明
}

const NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
export const keyName = (k: KeyInfo) => NAMES[k.tonic] + (k.minor ? "m" : "");

const MAJOR = [0, 2, 4, 5, 7, 9, 11];
const NAT_MINOR = [0, 2, 3, 5, 7, 8, 10];

/** そのキーの n 度の三和音（n は 0 始まり）。ルートは C3 付近（MIDI 48〜59） */
function triad(k: KeyInfo, degree: number): { root: number; notes: number[]; label: string } {
  const scale = k.minor ? NAT_MINOR : MAJOR;
  const at = (d: number) => k.tonic + scale[d % 7] + 12 * Math.floor(d / 7);
  const r = at(degree), third = at(degree + 2), fifth = at(degree + 4);
  const root = 48 + ((r % 12) + 12) % 12;
  const shift = root - r;
  const notes = [r, third, fifth].map((n) => n + shift);
  const rootPc = ((r % 12) + 12) % 12;
  const minorTriad = ((third - r) % 12 + 12) % 12 === 3;
  return { root, notes, label: NAMES[rootPc] + (minorTriad ? "m" : "") };
}

/** 次のキーの属和音（V）。短調でも長三和音にする（和声的短音階の V） */
function dominant(k: KeyInfo): { root: number; notes: number[]; label: string } {
  const root = 48 + ((k.tonic + 7) % 12);
  return { root, notes: [root, root + 4, root + 7], label: NAMES[(k.tonic + 7) % 12] };
}

const has = (tags: string[], re: RegExp) => tags.some((t) => re.test(t.toLowerCase()));

export function planBridge(from: KeyInfo, to: KeyInfo, bpm: number, tags: string[] = []): BridgePlan {
  const chords: BridgePlan["chords"] = from.minor
    ? [triad(from, 0), triad(from, 5), dominant(to), triad(to, 0)] // i – VI – V(次) – i(次)
    : [triad(from, 0), triad(from, 4), dominant(to), triad(to, 0)]; // I – V – V(次) – I(次)
  // 次のキーが長調なら、3小節目の前に、いまのキーの IV を挟むほうが自然（I – IV – V）。短い進行なので、2小節目だけ差し替える
  if (!from.minor) chords[1] = triad(from, 3);
  let timbre: Timbre = "soft";
  if (has(tags, /dark|metal|industrial|goth|ambient|drone/)) timbre = "dark";
  else if (has(tags, /dance|electro|house|techno|edm|synth|pop|disco/)) timbre = "bright";
  const kick = has(tags, /dance|electro|house|techno|edm|disco|club|trance/) || timbre === "bright";
  const fk = keyName(from), tk = keyName(to);
  const close = fk === tk ? "同じキー" : "キーを移りながら";
  return {
    bpm, bars: 4, chords, timbre, kick, fromKey: fk, toKey: tk,
    summary: `${bpm.toFixed(0)} BPM・4小節。${fk} から ${tk} へ（${close}）。和音: ${chords.map((c) => c.label).join(" → ")}。音色: ${{ soft: "やわらかい", bright: "明るい", dark: "暗い" }[timbre]}${kick ? "、四つ打ち" : ""}`,
  };
}

/* ---------- 波形の合成 ---------- */

const midiHz = (m: number) => 440 * Math.pow(2, (m - 69) / 12);

/** 4小節ぶんの PCM（モノラル）を作る。ピークは 0.8 に正規化 */
export function renderBridge(plan: BridgePlan, sr = 44100): Float32Array {
  const beat = 60 / plan.bpm, bar = beat * 4;
  const total = Math.round(plan.bars * bar * sr);
  const out = new Float32Array(total);
  const harmonics = plan.timbre === "soft" ? [1, 0.25, 0.06] : plan.timbre === "bright" ? [1, 0.5, 0.33, 0.25, 0.2, 0.16] : [1, 0.6, 0.45, 0.3];
  const cutoff = plan.timbre === "dark" ? 900 : plan.timbre === "soft" ? 2200 : 5200;
  const step = beat / 2; // 8分音符のアルペジオ
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296) * 2 - 1;

  const addTone = (t0: number, dur: number, hz: number, amp: number) => {
    const n0 = Math.floor(t0 * sr), n1 = Math.min(total, Math.floor((t0 + dur) * sr));
    const a = 0.008, rel = Math.min(0.12, dur * 0.4);
    for (let n = n0; n < n1; n++) {
      const t = (n - n0) / sr;
      const env = Math.min(1, t / a) * (t > dur - rel ? Math.max(0, (dur - t) / rel) : 1) * Math.exp(-t * 2.2);
      let v = 0;
      for (let h = 0; h < harmonics.length; h++) {
        const f = hz * (h + 1);
        if (f < cutoff * 2 && f < sr / 2) v += harmonics[h] * Math.sin(2 * Math.PI * f * ((n - n0) / sr));
      }
      out[n] += amp * env * v;
    }
  };

  plan.chords.forEach((c, i) => {
    const t0 = i * bar;
    // 和音（パッド）: 小節いっぱい、ゆっくり
    for (const m of c.notes) addTone(t0, bar * 0.98, midiHz(m + 12), 0.07);
    // ベース: ルートを1オクターブ下で、拍ごとに
    for (let b = 0; b < 4; b++) addTone(t0 + b * beat, beat * 0.9, midiHz(c.root - 12), 0.22);
    // アルペジオ: 8分音符で、和音の構成音を上り下り
    const seq = [c.notes[0], c.notes[1], c.notes[2], c.notes[1] + 12, c.notes[2], c.notes[1], c.notes[0] + 12, c.notes[1]];
    seq.forEach((m, k) => addTone(t0 + k * step, step * 0.95, midiHz(m + 12), 0.1));
  });

  // キック（四つ打ち）とハイハット
  for (let b = 0; b < plan.bars * 4; b++) {
    const t0 = b * beat;
    if (plan.kick) {
      const n0 = Math.floor(t0 * sr), n1 = Math.min(total, n0 + Math.floor(0.22 * sr));
      for (let n = n0; n < n1; n++) {
        const t = (n - n0) / sr;
        out[n] += 0.55 * Math.sin(2 * Math.PI * (52 * t + (80 / 28) * (1 - Math.exp(-28 * t)))) * Math.exp(-t * 16);
      }
    }
    const h0 = Math.floor((t0 + step) * sr), h1 = Math.min(total, h0 + Math.floor(0.04 * sr));
    let prev = 0;
    for (let n = h0; n < h1; n++) {
      const w = rnd(), hp = w - prev; prev = w; // 高音だけ残す
      out[n] += 0.07 * hp * Math.exp(-((n - h0) / sr) * 90);
    }
  }
  // ライザー: 最後の小節で、ノイズが上昇しながら大きくなる
  const r0 = Math.floor((plan.bars - 1) * bar * sr);
  let lp = 0;
  for (let n = r0; n < total; n++) {
    const p = (n - r0) / (total - r0);
    const a = 0.02 + 0.5 * p * p; // ローパスの開き具合
    lp += a * (rnd() - lp);
    out[n] += 0.28 * p * p * lp;
  }
  // 終わりを少し絞り、ピークを 0.8 にそろえる
  let peak = 0;
  for (let n = 0; n < total; n++) peak = Math.max(peak, Math.abs(out[n]));
  const g = peak > 0 ? 0.8 / peak : 1;
  for (let n = 0; n < total; n++) out[n] *= g;
  return out;
}

/** 16bit PCM の WAV（モノラル）にして保存できる形にする */
export function toWav(samples: Float32Array, sr = 44100): Blob {
  const buf = new ArrayBuffer(44 + samples.length * 2), v = new DataView(buf);
  const w = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, "RIFF"); v.setUint32(4, 36 + samples.length * 2, true); w(8, "WAVE"); w(12, "fmt ");
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  w(36, "data"); v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, samples[i])) * 32767, true);
  return new Blob([buf], { type: "audio/wav" });
}
