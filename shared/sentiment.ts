// ニュース見出しの感情分析（辞書方式）。
// 単語ごとの極性（+/-）を足し合わせて、文の極性を決める。
// 形態素解析（Sudachi）は使わず、見出しに語が含まれるかを調べる簡易版。精度は高くない。
// 外部APIに触れない純粋な関数なので、単体でテストできる。

// 辞書の語は正規表現で書く。英語は「語」の単位で一致させる（deadline は dead に、white は hit に一致しない）、
// 日本語は部分一致。数字の前後も見る（「1位」が「11位」に一致しないように）。
const POS: [RegExp, number][] = [
  [/優勝|受賞|快挙|大ヒット|絶賛|感動/, 2], [/(?<![0-9])1位|初登場|首位/, 2], [/記録|好評|人気|話題|注目|新曲|発売|リリース|決定|開催|復活|最高|成功|祝/, 1],
  [/\b(win|wins|won|winner|winning|award|awards|awarded|sold.out|praise|praised|triumph)\b/i, 2], [/\b(best|hit|hits|record|records|love|loved|new album|celebrates|success|comeback)\b/i, 1],
];
const NEG: [RegExp, number][] = [
  [/逮捕|死去|訃報|炎上|不祥事|解散|不倫|事故|訴訟|活動休止|中止/, -2], [/延期|休止|批判|騒動|謝罪|体調不良|離脱|疑惑|問題|トラブル|失速|低迷/, -1],
  [/\b(arrest|arrested|dead|dies|died|death|scandal|lawsuit|sued|cancel|cancels|cancelled|canceled|break.?up|split|disband|disbands|quit|quits)\b/i, -2], [/\b(postpone|postponed|controversy|slam|slams|backlash|feud)\b/i, -1],
];

const CLAMP = (x: number) => Math.max(-1, Math.min(1, x));

/** 見出し1本の極性（-1〜+1）。辞書に当たる語がなければ 0。同じ辞書の行は、何語当たっても1回だけ数える */
export function headlineTone(title: string): number {
  let s = 0;
  for (const [re, v] of POS) if (re.test(title)) s += v;
  for (const [re, v] of NEG) if (re.test(title)) s += v;
  return CLAMP(s / 3);
}

/** 見出しの極性の平均（-1〜+1）。件数が0なら 0 */
export function averageTone(tones: number[]): number {
  return tones.length ? CLAMP(tones.reduce((a, b) => a + b, 0) / tones.length) : 0;
}

export type ToneLabel = "明るい" | "ふつう" | "暗い";
export const toneLabel = (tone: number): ToneLabel => (tone >= 0.15 ? "明るい" : tone <= -0.15 ? "暗い" : "ふつう");

/**
 * ムードと話題の温度の相性（-1〜+1）。
 * 明るいムード（happy / energetic）は、明るい話題と合う。暗いムード（sad / dark）は、暗い話題と合う。
 * どちらでもないムード（chill / dreamy）は、影響を小さくする。
 */
export const MOOD_TONE_SIGN: Record<string, number> = { happy: 1, energetic: 1, chill: 0.3, dreamy: 0.3, sad: -1, dark: -1 };

/** 推薦スコアに足す補正（最大 ±0.06）。ムードを指定したときだけ使う */
export function toneBonus(mood: string | undefined, artistTone: number): number {
  if (!mood) return 0;
  return 0.06 * (MOOD_TONE_SIGN[mood] ?? 0) * artistTone;
}

/** 推薦の1件に、話題の温度の補正をかける（元の配列は変えない）。補正が小さい（0.5点未満）ときは、何もしない */
export function applyTone<T extends { track: { artist: string }; score: number; reasons: { source: string; text: string }[] }>(
  items: T[], mood: string | undefined, moodLabel: string, tones: Record<string, { tone: number; n: number }>,
): T[] {
  if (!mood) return items;
  return items.map((r) => {
    const t = tones[r.track.artist.toLowerCase()];
    const b = t && t.n > 0 ? toneBonus(mood, t.tone) : 0; // 見出しが0件のアーティストは、補正しない
    if (!t || Math.abs(b) < 0.005) return r;
    const text = `最近の話題が${toneLabel(t.tone)}（「${moodLabel}」との相性 ${b > 0 ? "+" : ""}${(b * 100).toFixed(1)}点）`;
    return { ...r, score: r.score + b, reasons: [...r.reasons, { source: "ニュース", text }] };
  });
}
