// DJ用のオーディオエンジン（Web Audio API）。画面の3Dブースの操作を、実際の音に反映する。
//
//   音源（手元の音声ファイル。Spotify の音源は使わない）
//     → スクラッチ用ゲイン → EQ（LOW / MID / HIGH）→ チャンネルフェーダー
//     → [メーター用の分析] → クロスフェーダー（等パワー）→ マスター → スピーカー
//
// スクラッチは「レコードの回転速度 = 再生速度」として実装している。
//   ・通常の再生   : 33⅓回転/分（速度 1.0）。ピッチフェーダーで ±8%
//   ・盤をつかむ   : 指の角速度がそのまま再生速度になる（止めれば無音、戻せば逆再生）
//   ・逆再生       : AudioBufferSourceNode は負の速度に対応しないため、反転した音源を用意して切り替える

import { type AutoMixPlan, type BeatInfo, planAutoMix, smooth } from "./automix";
import { newBands, stepBands } from "./reactive";

export const OMEGA0 = (33.333 / 60) * Math.PI * 2; // 通常再生時の盤の角速度 [rad/s]
export const PITCH_RANGE = 0.08; // ピッチフェーダーの範囲（±8%）

const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x));

/** EQつまみ(0〜1)をデシベルに変換。0.5 = 0dB、0 = カット(-40dB)、1 = +6dB */
export const eqDb = (v: number) => (v <= 0.5 ? -40 + (v / 0.5) * 40 : ((v - 0.5) / 0.5) * 6);

interface Nodes {
  sg: GainNode; // スクラッチの切り替え時のノイズ対策
  eq: [BiquadFilterNode, BiquadFilterNode, BiquadFilterNode]; // LOW, MID, HIGH
  ch: GainNode; // チャンネルフェーダー
  xg: GainNode; // クロスフェーダー
  an: AnalyserNode; // メーター用
}

export class Deck {
  buf: AudioBuffer | null = null;
  rev: AudioBuffer | null = null; // 逆再生用に反転した音源
  src: AudioBufferSourceNode | null = null;
  srcReverse = false;
  nodes: Nodes | null = null;
  td = new Float32Array(1024);

  name = "";
  duration = 0;
  playing = false;
  rate = 0; // いまの再生速度（負なら逆再生）。盤の回転と同じ
  pos = 0; // 再生位置 [秒]
  pitch = 0; // -1〜1（±8%）
  eq: [number, number, number] = [0.5, 0.5, 0.5]; // LOW, MID, HIGH
  fader = 1; // 0〜1
  scratching = false;
  scratchAngle = 0; // 直近のフレームで盤が動いた角度 [rad]
  origin: "none" | "file" | "demo" | "preview" = "none"; // 音源の由来。"file"（自分で読み込んだ音源）は自動では置き換えない
  srcUrl = ""; // 試聴音源のURL（同じ曲を読み込み直さないため）
  loop = false; // 最後まで来たら先頭に戻る（試聴音源・デモ）

  get hasAudio() { return !!this.buf; }
}

export class DjEngine {
  ctx: AudioContext | null = null;
  decks: [Deck, Deck] = [new Deck(), new Deck()];
  cross = 0; // 0 = A、1 = B
  bass = 0; // 低音の強さ（0〜1）。演出用
  mid = 0; // 中音の強さ（0〜1）
  high = 0; // 高音の強さ（0〜1）
  kick = 0; // 低音の立ち上がり（キック）で 1 になり、すぐ減る。ビートに合わせた光らせ方用
  private bands = newBands();
  /** オートミックスの進行状況。null のときは、手動 */
  mix: { from: 0 | 1; to: 0 | 1; t: number; dur: number; c0: number; c1: number; deferred: (() => void)[] } | null = null;
  private tokens: [number, number] = [0, 0]; // 読み込みの順番（古い読み込みを捨てるため）
  private master: AnalyserNode | null = null;
  private bus: GainNode | null = null; // マスターの入口。つなぎのフレーズ（ブリッジ）もここに入れる
  private bridgeSrc: AudioBufferSourceNode | null = null;
  private freq = new Uint8Array(256);

  /** 音を出す準備。ブラウザの仕様で、ユーザーが操作したあとに呼ぶ必要がある */
  ensure() {
    if (!this.ctx) this.build();
    if (this.ctx && this.ctx.state === "suspended") void this.ctx.resume();
  }

  private build() {
    const ctx = new AudioContext();
    this.ctx = ctx;
    const comp = ctx.createDynamicsCompressor(); // 音割れ防止
    comp.threshold.value = -8; comp.ratio.value = 4; comp.attack.value = 0.005; comp.release.value = 0.15;
    const masterGain = ctx.createGain(); masterGain.gain.value = 0.85;
    const an = ctx.createAnalyser(); an.fftSize = 512; an.smoothingTimeConstant = 0.75;
    masterGain.connect(comp); comp.connect(an); an.connect(ctx.destination);
    this.master = an;
    this.bus = masterGain;

    for (const d of this.decks) {
      const sg = ctx.createGain();
      const low = ctx.createBiquadFilter(); low.type = "lowshelf"; low.frequency.value = 120;
      const mid = ctx.createBiquadFilter(); mid.type = "peaking"; mid.frequency.value = 1000; mid.Q.value = 0.9;
      const high = ctx.createBiquadFilter(); high.type = "highshelf"; high.frequency.value = 4000;
      const ch = ctx.createGain();
      const xg = ctx.createGain();
      const a = ctx.createAnalyser(); a.fftSize = 1024;
      sg.connect(low); low.connect(mid); mid.connect(high); high.connect(ch);
      ch.connect(a); ch.connect(xg); xg.connect(masterGain);
      d.nodes = { sg, eq: [low, mid, high], ch, xg, an: a };
      d.eq.forEach((v, b) => { d.nodes!.eq[b].gain.value = eqDb(v); });
      ch.gain.value = d.fader * d.fader;
    }
    this.setCross(this.cross);
  }

  /* ---------- 読み込み ---------- */

  async load(i: 0 | 1, file: File) {
    this.ensure();
    const token = ++this.tokens[i];
    const buf = await this.ctx!.decodeAudioData(await file.arrayBuffer());
    if (token !== this.tokens[i]) return;
    this.setBuffer(i, buf, file.name, "file", false, "");
  }

  /** デモ音源（その場で合成した短いループ）を読み込む。ファイルがなくても、EQ・スクラッチを試せる */
  async loadDemo(i: 0 | 1) {
    this.ensure();
    const token = ++this.tokens[i];
    const buf = await renderDemoLoop(i);
    if (token !== this.tokens[i]) return;
    this.setBuffer(i, buf, i === 0 ? "DEMO LOOP A (124 BPM)" : "DEMO LOOP B (128 BPM)", "demo", true, "");
  }

  /** 試聴音源（サーバー経由で取得した30秒の音声）を読み込む。同じURLなら読み直さない */
  async loadUrl(i: 0 | 1, url: string, name: string, play = false) {
    const d = this.decks[i];
    // オートミックスで音を出している最中のデッキは、終わってから入れ替える（途中で音が切れないように）
    if (this.mix && this.mix.from === i && !(d.srcUrl === url && d.buf)) { this.mix.deferred.push(() => void this.loadUrl(i, url, name, play).catch(() => {})); return; }
    if (d.srcUrl === url && d.buf) { if (play) this.setPlaying(i, true); return; }
    this.ensure();
    const token = ++this.tokens[i];
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buf = await this.ctx!.decodeAudioData(await res.arrayBuffer());
    if (token !== this.tokens[i]) return; // もっと新しい読み込みに置き換えられた
    this.setBuffer(i, buf, name, "preview", true, url);
    if (play) this.setPlaying(i, true);
  }

  /** 音源を外す（曲が変わったのに、前の曲の音が残らないように） */
  unload(i: 0 | 1) {
    if (this.mix && this.mix.from === i) { this.mix.deferred.push(() => this.unload(i)); return; }
    const d = this.decks[i];
    this.tokens[i]++;
    this.stopSource(d);
    Object.assign(d, { buf: null, rev: null, name: "", duration: 0, pos: 0, rate: 0, playing: false, origin: "none", srcUrl: "", loop: false });
  }

  private setBuffer(i: 0 | 1, buf: AudioBuffer, name: string, origin: Deck["origin"], loop: boolean, url: string) {
    const ctx = this.ctx!;
    const d = this.decks[i];
    const rev = ctx.createBuffer(buf.numberOfChannels, buf.length, buf.sampleRate);
    for (let c = 0; c < buf.numberOfChannels; c++) {
      const s = buf.getChannelData(c), r = rev.getChannelData(c), n = s.length;
      for (let k = 0; k < n; k++) r[k] = s[n - 1 - k];
    }
    this.stopSource(d);
    d.buf = buf; d.rev = rev; d.name = name; d.duration = buf.duration;
    d.pos = 0; d.rate = 0; d.playing = false;
    d.origin = origin; d.loop = loop; d.srcUrl = url;
  }

  /* ---------- つまみ・フェーダー ---------- */

  setPlaying(i: 0 | 1, on: boolean) {
    const d = this.decks[i];
    if (d.buf) this.ensure(); // 音源があるときだけ、音を出す準備をする（操作の直後に呼ばれる）
    d.playing = on;
  }

  setEq(i: 0 | 1, band: 0 | 1 | 2, v: number) {
    const d = this.decks[i];
    d.eq[band] = clamp(v, 0, 1);
    if (this.ctx && d.nodes) d.nodes.eq[band].gain.setTargetAtTime(eqDb(d.eq[band]), this.ctx.currentTime, 0.01);
  }

  setFader(i: 0 | 1, v: number) {
    const d = this.decks[i];
    d.fader = clamp(v, 0, 1);
    if (this.ctx && d.nodes) d.nodes.ch.gain.setTargetAtTime(d.fader * d.fader, this.ctx.currentTime, 0.01);
  }

  setPitch(i: 0 | 1, v: number) { this.decks[i].pitch = clamp(v, -1, 1); }

  /** クロスフェーダー。等パワーカーブ（中央で両方 -3dB） */
  setCross(t: number) {
    this.cross = clamp(t, 0, 1);
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    this.decks[0].nodes?.xg.gain.setTargetAtTime(Math.cos(this.cross * Math.PI / 2), now, 0.01);
    this.decks[1].nodes?.xg.gain.setTargetAtTime(Math.sin(this.cross * Math.PI / 2), now, 0.01);
  }

  /* ---------- つなぎのフレーズ（ブリッジ） ---------- */

  /** 作曲したフレーズ（PCM）を、デッキとは別に鳴らす。delay 秒後に始め、前後はなめらかに出入りする。戻り値は止める関数 */
  playBridge(samples: Float32Array, sr: number, vol = 0.5, delay = 0): () => void {
    this.ensure();
    const ctx = this.ctx!;
    this.stopBridge();
    const b = ctx.createBuffer(1, samples.length, sr);
    b.getChannelData(0).set(samples);
    const src = ctx.createBufferSource();
    src.buffer = b;
    const g = ctx.createGain();
    const t0 = ctx.currentTime + Math.max(0, delay), dur = samples.length / sr;
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(vol, t0 + 0.25);
    g.gain.setValueAtTime(vol, t0 + Math.max(0.3, dur - 0.4));
    g.gain.linearRampToValueAtTime(0, t0 + dur);
    src.connect(g); g.connect(this.bus!);
    src.start(t0);
    src.onended = () => { if (this.bridgeSrc === src) this.bridgeSrc = null; };
    this.bridgeSrc = src;
    return () => this.stopBridge();
  }

  stopBridge() {
    if (!this.bridgeSrc) return;
    try { this.bridgeSrc.stop(); } catch { /* すでに止まっている */ }
    this.bridgeSrc = null;
  }

  get bridging() { return !!this.bridgeSrc; }

  /* ---------- オートミックス ---------- */

  get mixing() { return !!this.mix; }

  /**
   * from → to へ、ビートを合わせてつなぐ。成功すれば計画を返し、音源がないなどで始められなければ null。
   * beats: クロスフェーダーを動かす長さ（拍）。16拍 = 128BPM で約7.5秒
   */
  startAutoMix(from: 0 | 1, to: 0 | 1, fromInfo: BeatInfo, toInfo: BeatInfo, beats = 16): AutoMixPlan | null {
    const dF = this.decks[from], dT = this.decks[to];
    if (!dF.buf || !dT.buf) return null;
    this.ensure();
    this.finishMix(false);
    const plan = planAutoMix({ info: fromInfo, pos: dF.pos, rate: dF.rate }, { info: toInfo });
    // 次の曲: テンポを合わせ、拍の位置から、慣性なしですぐ始める（慣性があると、立ち上がりの間に拍がずれる）
    dT.pitch = plan.pitch;
    dT.pos = plan.posTo;
    dT.rate = plan.rateTo;
    dT.playing = true;
    this.stopSource(dT);
    dF.playing = true;
    this.setEq(to, 0, 0); // 低音を切った状態で入ってくる
    const rateFrom = dF.rate > 0.5 ? dF.rate : 1;
    this.mix = { from, to, t: 0, dur: (beats * 60) / (fromInfo.bpm * rateFrom), c0: this.cross, c1: to === 1 ? 1 : 0, deferred: [] };
    return plan;
  }

  /** 手でクロスフェーダーなどを動かしたら、自動をやめて、EQを元に戻す */
  cancelMix() { this.finishMix(false); }

  private stepMix(dt: number) {
    const m = this.mix!;
    m.t += dt / m.dur;
    const s = smooth(m.t);
    this.setCross(m.c0 + (m.c1 - m.c0) * s);
    const swap = smooth((m.t - 0.42) / 0.16); // 真ん中で、低音を入れ替える
    this.setEq(m.from, 0, 0.5 * (1 - swap));
    this.setEq(m.to, 0, 0.5 * swap);
    this.setEq(m.from, 2, 0.5 - 0.3 * smooth((m.t - 0.5) / 0.5)); // 出ていく曲の高音も、少しずつ絞る
    if (m.t >= 1) this.finishMix(true);
  }

  private finishMix(completed: boolean) {
    const m = this.mix;
    if (!m) return;
    this.mix = null;
    this.setEq(m.from, 0, 0.5); this.setEq(m.from, 2, 0.5); this.setEq(m.to, 0, 0.5);
    if (completed) { this.setCross(m.c1); this.setPlaying(m.from, false); }
    m.deferred.forEach((f) => f());
  }

  /* ---------- スクラッチ ---------- */

  scratchBegin(i: 0 | 1) { this.ensure(); const d = this.decks[i]; d.scratching = true; d.scratchAngle = 0; }
  scratchAdd(i: 0 | 1, angle: number) { this.decks[i].scratchAngle += angle; }
  scratchEnd(i: 0 | 1) { this.decks[i].scratching = false; }

  /* ---------- 毎フレームの更新 ---------- */

  update(dt: number) {
    if (dt <= 0) return;
    if (this.mix) this.stepMix(dt);
    for (const d of this.decks) {
      if (d.scratching) {
        // 盤を動かした角速度 → 再生速度（1.0 = 通常の回転）
        const target = clamp(d.scratchAngle / (dt * OMEGA0), -8, 8);
        d.rate += (target - d.rate) * Math.min(1, dt * 40);
        d.scratchAngle = 0;
      } else {
        // モーターの慣性: 始動は速く、停止はゆっくり
        const target = d.playing ? 1 + d.pitch * PITCH_RANGE : 0;
        d.rate += (target - d.rate) * (1 - Math.exp(-dt / (d.playing ? 0.1 : 0.35)));
        if (!d.playing && Math.abs(d.rate) < 0.003) d.rate = 0;
      }
      if (d.buf) {
        d.pos += d.rate * dt;
        if (d.pos <= 0) { d.pos = 0; if (d.rate < 0) d.rate = 0; }
        else if (d.pos >= d.duration) {
          if (d.loop && d.rate > 0 && !d.scratching) {
            d.pos -= d.duration; // 先頭に戻って続ける
            this.stopSource(d);
          } else {
            d.pos = d.duration;
            if (d.rate > 0) { d.rate = 0; if (!d.scratching) d.playing = false; }
          }
        }
        this.syncSource(d);
      }
    }
    // 演出用: 低音・中音・高音の強さと、キック（計算は reactive.ts。合成した信号でテスト済み）
    if (this.master && this.audible) {
      this.master.getByteFrequencyData(this.freq);
      stepBands(this.bands, this.freq, dt);
    } else {
      this.bands = newBands(); // 音が鳴っていないときは、光らせない
    }
    this.bass = this.bands.bass; this.mid = this.bands.mid; this.high = this.bands.high; this.kick = this.bands.kick;
  }

  /** 再生速度に合わせて音源を鳴らす／止める／向きを切り替える */
  private syncSource(d: Deck) {
    if (!this.ctx || !d.nodes) return;
    const moving = Math.abs(d.rate) > 0.002;
    if (!moving && !d.scratching) { if (d.src) this.stopSource(d); return; }
    const wantRev = d.rate < 0;
    if (!d.src) this.startSource(d, wantRev);
    else if (Math.abs(d.rate) > 0.03 && d.srcReverse !== wantRev) this.startSource(d, wantRev); // 向きが変わった
    // いまの音源の向きと逆に動いているうちは、速度0にして無音にする
    const dirOk = (d.rate >= 0) !== d.srcReverse;
    d.src!.playbackRate.setTargetAtTime(dirOk ? Math.abs(d.rate) : 0, this.ctx.currentTime, 0.012);
  }

  private startSource(d: Deck, reverse: boolean) {
    const ctx = this.ctx!;
    this.stopSource(d);
    const buf = reverse ? d.rev! : d.buf!;
    const offset = clamp(reverse ? d.duration - d.pos : d.pos, 0, Math.max(0, d.duration - 0.001));
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = Math.abs(d.rate);
    src.connect(d.nodes!.sg);
    // 切り替えの瞬間のプチノイズを避けるため、ごく短くフェードイン
    const g = d.nodes!.sg.gain, now = ctx.currentTime;
    g.cancelScheduledValues(now); g.setValueAtTime(0, now); g.linearRampToValueAtTime(1, now + 0.006);
    src.start(0, offset);
    src.onended = () => { if (d.src === src) d.src = null; };
    d.src = src; d.srcReverse = reverse;
  }

  private stopSource(d: Deck) {
    if (!d.src) return;
    try { d.src.stop(); } catch { /* すでに止まっている */ }
    d.src.disconnect();
    d.src = null;
  }

  /* ---------- 表示用 ---------- */

  /** チャンネルのレベル（0〜1）。メーター用 */
  level(i: 0 | 1): number {
    const d = this.decks[i];
    if (!d.nodes || !d.buf) return 0;
    d.nodes.an.getFloatTimeDomainData(d.td);
    let s = 0;
    for (let k = 0; k < d.td.length; k++) s += d.td[k] * d.td[k];
    const rms = Math.sqrt(s / d.td.length);
    return clamp((20 * Math.log10(rms + 1e-6) + 48) / 48, 0, 1);
  }

  /** スペクトラム（0〜255 × 256本）。マスター出力 */
  spectrum(): Uint8Array { return this.freq; }

  /** そのデッキの音が、ミキサーを通ってスピーカーまで届くか（0〜1） */
  audibility(i: 0 | 1): number {
    const d = this.decks[i];
    const x = i === 0 ? Math.cos(this.cross * Math.PI / 2) : Math.sin(this.cross * Math.PI / 2);
    return x * d.fader * d.fader;
  }

  /** 音声が実際に鳴っているか */
  get audible(): boolean {
    return this.decks.some((d) => d.buf && Math.abs(d.rate) > 0.05);
  }
}


/* ---------- デモ音源の合成（OfflineAudioContext） ---------- */

/** 8小節のハウス風ループを合成する。A: 124BPM（Aマイナーのアルペジオ）、B: 128BPM（スタブ） */
async function renderDemoLoop(variant: 0 | 1): Promise<AudioBuffer> {
  const sr = 44100;
  const bpm = variant === 0 ? 124 : 128;
  const beat = 60 / bpm;
  const bars = 8;
  const dur = bars * 4 * beat;
  const oc = new OfflineAudioContext(2, Math.ceil(dur * sr), sr);
  const master = oc.createGain(); master.gain.value = 0.7; master.connect(oc.destination);

  const noise = oc.createBuffer(1, Math.floor(sr * 0.2), sr);
  const nd = noise.getChannelData(0);
  for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;

  const env = (g: GainNode, t: number, peak: number, decay: number) => {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + decay);
  };
  const kick = (t: number) => {
    const o = oc.createOscillator(), g = oc.createGain();
    o.frequency.setValueAtTime(150, t); o.frequency.exponentialRampToValueAtTime(45, t + 0.12);
    env(g, t, 0.95, 0.35);
    o.connect(g); g.connect(master); o.start(t); o.stop(t + 0.4);
  };
  const hat = (t: number, open: boolean) => {
    const n = oc.createBufferSource(); n.buffer = noise;
    const hp = oc.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = 7000;
    const g = oc.createGain(); env(g, t, open ? 0.22 : 0.14, open ? 0.12 : 0.04);
    n.connect(hp); hp.connect(g); g.connect(master); n.start(t); n.stop(t + 0.15);
  };
  const clap = (t: number) => {
    const n = oc.createBufferSource(); n.buffer = noise;
    const bp = oc.createBiquadFilter(); bp.type = "bandpass"; bp.frequency.value = 1500; bp.Q.value = 0.8;
    const g = oc.createGain(); env(g, t, 0.35, 0.16);
    n.connect(bp); bp.connect(g); g.connect(master); n.start(t); n.stop(t + 0.2);
  };
  const tone = (t: number, freq: number, len: number, type: OscillatorType, peak: number, cutoff: number) => {
    const o = oc.createOscillator(), f = oc.createBiquadFilter(), g = oc.createGain();
    o.type = type; o.frequency.value = freq; f.type = "lowpass"; f.frequency.value = cutoff;
    env(g, t, peak, len);
    o.connect(f); f.connect(g); g.connect(master); o.start(t); o.stop(t + len + 0.05);
  };

  // Aマイナー: ルート A, F, G, E（2小節ごと）
  const roots = [55, 43.65, 49, 41.2];
  const scale = [220, 261.63, 293.66, 329.63, 392, 440, 523.25];
  for (let b = 0; b < bars * 4; b++) {
    const t = b * beat;
    kick(t);
    if (b % 2 === 1) clap(t);
    hat(t + beat / 2, true);
    hat(t + beat / 4, false); hat(t + (beat * 3) / 4, false);
    const root = roots[Math.floor(b / 8) % 4];
    tone(t + beat / 2, root, beat * 0.45, "sawtooth", 0.32, 420); // オフビートのベース
    for (let k = 0; k < 4; k++) {
      const n = scale[(b * 3 + k * (variant === 0 ? 2 : 3)) % scale.length];
      if (variant === 0) tone(t + (k * beat) / 4, n, beat * 0.2, "sawtooth", 0.09, 2600); // 16分のアルペジオ
      else if (k % 2 === 0) tone(t + (k * beat) / 4, n * 2, beat * 0.3, "square", 0.07, 1800); // スタブ
    }
  }
  return oc.startRendering();
}
