// 感情分析（辞書方式）の単体テスト。実行: npx tsx server/sentiment.test.ts
import { applyTone, averageTone, headlineTone, toneBonus, toneLabel } from "../shared/sentiment";

let fail = 0;
const ok = (c: boolean, m: string) => { if (!c) { fail++; console.error("NG", m); } else console.log("OK", m); };

ok(headlineTone("YOASOBI、新曲が1位に初登場") > 0.5, "明るい見出しは正");
ok(headlineTone("人気バンドが解散を発表、活動休止へ") < -0.5, "暗い見出しは負");
ok(headlineTone("新曲の会場の場所について") > 0 && headlineTone("会場の場所について") === 0, "辞書にない語は 0");
ok(headlineTone("Band wins award") > 0 && headlineTone("Singer arrested, tour cancelled") < 0, "英語の見出し");
ok(Math.abs(headlineTone("優勝 受賞 快挙 大ヒット 絶賛")) <= 1, "範囲は -1〜+1");
ok(averageTone([]) === 0 && Math.abs(averageTone([1, -1])) < 1e-9, "平均");
ok(toneLabel(0.4) === "明るい" && toneLabel(-0.4) === "暗い" && toneLabel(0) === "ふつう", "ラベル");
ok(toneBonus("happy", 1) > 0 && toneBonus("sad", 1) < 0 && toneBonus("sad", -1) > 0, "ムードとの相性の向き");
ok(toneBonus(undefined, 1) === 0 && Math.abs(toneBonus("happy", 1)) <= 0.06 + 1e-9, "ムード未指定は 0、最大 0.06");
// 実在の見出し（Web検索で見つけたもの）。辞書方式の限界も、そのまま確かめる
ok(headlineTone("BUMP OF CHICKEN ベース直井が当面活動休止…不倫報道受け") <= -0.99, "実例: 活動休止＋不倫は、最も暗い");
for (const t of ["Daft Punk announces breakup after 28 years", "Electronic music duo Daft Punk announces split after nearly 3 decades", "Daft Punk have split up"])
  ok(headlineTone(t) < 0, `実例（英語）: 解散・分裂は負: ${t}`);
ok(headlineTone("Grammy-winning duo Daft Punk break up after 28 years") === 0, "限界: 「受賞」と「解散」が同じ見出しにあると、打ち消し合って 0 になる");
ok(headlineTone("Twin towers white glove tourist deadline") === 0, "語の途中の一致はしない（deadline、white、twin）");
ok(headlineTone("11位に初登場") > 0 && headlineTone("11位です") === 0, "「1位」は「11位」に一致しない");

// applyTone: 補正の適用
const mk = (artist: string, score: number) => ({ track: { artist }, score, reasons: [{ source: "Last.fm", text: "x" }] });
const base = [mk("A", 0.5), mk("B", 0.5), mk("C", 0.5), mk("D", 0.5)];
const tones = { a: { tone: 0.8, n: 5 }, b: { tone: -0.8, n: 5 }, c: { tone: 0, n: 5 } /* d: 未取得 */ };
const out = applyTone(base, "happy", "楽しい", tones);
ok(out[0].score > 0.5 && out[1].score < 0.5, "楽しいムード: 明るい話題は加点、暗い話題は減点");
ok(out[2].score === 0.5 && out[3].score === 0.5 && out[2].reasons.length === 1, "話題が ふつう / 未取得 のアーティストは、補正も理由も付かない");
ok(out[0].reasons.at(-1)?.source === "ニュース" && /明るい/.test(out[0].reasons.at(-1)!.text), "補正した曲には、出典「ニュース」の理由が付く");
ok(base[0].score === 0.5 && base[0].reasons.length === 1, "元のデータは書き換えない");
ok(applyTone(base, undefined, "", tones) === base, "ムード未指定は、そのまま返す");
const sad = applyTone(base, "sad", "悲しい", tones);
ok(sad[0].score < 0.5 && sad[1].score > 0.5, "悲しいムード: 暗い話題は加点（向きが逆）");
ok(applyTone([mk("A", 0.5)], "happy", "楽しい", { a: { tone: 1, n: 0 } })[0].score === 0.5, "見出しが0件なら補正しない");
ok(applyTone([mk("A", 0.5)], "happy", "楽しい", { a: { tone: 1, n: 5 } })[0].score - 0.5 <= 0.06 + 1e-9, "補正は最大 0.06");

process.exit(fail ? 1 : 0);
