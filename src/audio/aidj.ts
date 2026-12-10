// AI DJ の「いつ、つなぎを始めるか」の判定。時計と再生位置だけで決まる純粋な関数なので、単体でテストできる。
//
// 考え方: 試聴音源は30秒で、終わると先頭に戻ってしまう（ループ）。つなぎ（オートミックス）が終わる前に
//        曲の終わりが来ると、途中で音が飛ぶ。そこで「つなぎの長さ + 余裕」だけ残したところで始める。
//        テンポが遅くて、16拍のつなぎが長すぎるときは、拍の数を減らして、終わりに間に合わせる。

export const DJ_MAX = 8; // 自動でつなぐ曲数の上限（API の呼び出しを増やしすぎない）
export const MARGIN = 2; // つなぎが終わってから、曲の終わりまでの余裕 [秒]
export const MIN_PLAYED = 6; // 曲を始めてから、最低でもこれだけは聴かせる [秒]

/** つなぎの長さ [秒]。beats 拍を、実際の再生テンポ（BPM × 再生速度）で数える */
export const mixSeconds = (bpm: number, rate: number, beats = 16) => (beats * 60) / (Math.max(40, bpm) * Math.max(0.5, rate));

export interface Decision { mix: boolean; beats: number; wait: number } // wait: 始めるまでの秒数（目安）

export function decideMix(d: { duration: number; pos: number; rate: number; bpm: number }): Decision {
  const rate = Math.max(0.5, d.rate);
  const left = Math.max(0, (d.duration - d.pos) / rate); // 曲の終わりまでの実時間
  // 拍の数は、曲の長さだけで決める（始めるたびに変わらないように）。一曲の中で、つなぎ入る（次の曲の先頭のつなぎ）と
  // つなぎ出る（この曲の終わりのつなぎ）の両方が入る、いちばん長い拍数（16 → 8 → 4）
  let beats = 16;
  while (beats > 4 && 2 * mixSeconds(d.bpm, rate, beats) + MARGIN > d.duration / rate) beats /= 2;
  const lead = mixSeconds(d.bpm, rate, beats) + MARGIN;
  const wait = Math.max(0, left - lead);
  const played = d.pos / rate;
  // 十分に聴かせたあと、残りが lead になったら始める。聴かせる前でも、ぎりぎり（これ以上待てない）なら始める
  const mix = (played >= MIN_PLAYED && left <= lead) || left <= mixSeconds(d.bpm, rate, 4);
  return { mix, beats, wait };
}
