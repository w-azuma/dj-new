// オートミックスの計画（純粋な計算）。実際の音の操作は DjEngine が行う。
//
// やること（DJ が手でやる「ビートマッチ」と「ベース交換」を、1つのボタンで自動化する）
//   1. テンポ合わせ : 次の曲のピッチを動かして、いまの曲と同じ BPM にする（±8% の範囲で足りるときだけ）
//   2. 拍の位置合わせ: 次の曲を、いまの曲の「拍の途中」と同じ位置から始める（拍の頭がそろう）
//   3. 長さ         : 16拍かけて、クロスフェーダーをゆっくり動かす
//   4. ベース交換   : 真ん中で、いまの曲の低音を切り、同時に次の曲の低音を入れる（低音がぶつからない）

export interface BeatInfo {
  bpm: number; // 曲そのものの BPM（再生速度1.0のとき）
  offset: number; // 最初の拍の位置 [秒]
}

export interface AutoMixPlan {
  synced: boolean; // BPM を合わせられたか（ピッチ±8%の範囲に収まったか）
  pitch: number; // 次の曲に設定するピッチ（-1〜1）
  rateTo: number; // 次の曲の再生速度
  posTo: number; // 次の曲を始める位置 [秒]
  effBpm: number; // 合わせたあとのテンポ
  diffPct: number; // 合わせる前のテンポ差 [%]
  phase: number; // いまの曲の拍の位相（0〜1）
  mult: number; // 次の曲の拍が、いまの曲の拍の何倍の細かさか（通常は1）
}

const frac = (x: number) => x - Math.floor(x);

export function planAutoMix(
  from: { info: BeatInfo; pos: number; rate: number },
  to: { info: BeatInfo },
  range = 0.08,
): AutoMixPlan {
  const rateFrom = from.rate > 0.5 ? from.rate : 1;
  const effFrom = from.info.bpm * rateFrom;
  let ratio = effFrom / to.info.bpm; // 次の曲の再生速度の目標
  while (ratio > 1.41) ratio /= 2; // 倍・半分のテンポは、同じ拍として扱う
  while (ratio < 0.71) ratio *= 2;
  const v = (ratio - 1) / range;
  const synced = Math.abs(v) <= 1;
  const pitch = synced ? v : 0;
  const rateTo = 1 + pitch * range;
  const phase = frac((from.pos - from.info.offset) * (from.info.bpm / 60));
  const periodTo = 60 / to.info.bpm;
  // 倍・半分のテンポのときは、拍の細かさの比（mult）をかけて、拍の頭がそろう位置にする。合わせられないときは、1拍目から始める
  const mult = (to.info.bpm * rateTo) / effFrom;
  const posTo = to.info.offset + (synced ? frac(phase * mult) : 0) * periodTo;
  return { synced, pitch, rateTo, posTo, effBpm: to.info.bpm * rateTo, diffPct: Math.abs(ratio - 1) * 100, phase, mult };
}

/** 動かす量のカーブ（なめらかに始まり、なめらかに終わる） */
export const smooth = (t: number) => { const x = Math.max(0, Math.min(1, t)); return x * x * (3 - 2 * x); };
