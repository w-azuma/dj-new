// 曲調に合わせた雰囲気（shared/ambience.ts）の検証。実際のタグの例から、ムードの割合（moodVector）を求め、
// どの雰囲気になるか、テンポで動きの速さがどう変わるかを確かめる。
// 実行: npx tsx server/ambience.test.ts
import { MOOD_LABEL, type Mood } from "../shared/types";
import { DEFAULT_TUNE, NEUTRAL, mixHex, normTune, pickAmbience } from "../shared/ambience";
import { moodVector } from "./recommend";

let fail = 0;
const ok = (c: boolean, m: string) => { if (!c) { fail++; console.error("NG", m); } else console.log("OK", m); };
const of = (tags: Record<string, number>, bpm?: number) => pickAmbience(moodVector(tags), bpm);

const cases: [Mood, Record<string, number>][] = [
  ["chill", { chillout: 100, ambient: 80, electronic: 20, jazz: 10 }],
  ["energetic", { dance: 100, house: 90, party: 70, pop: 30 }],
  ["happy", { "feel good": 100, summer: 80, happy: 70, pop: 20 }],
  ["sad", { melancholy: 100, sad: 80, emotional: 60, indie: 20 }],
  ["dark", { metal: 100, dark: 90, industrial: 60, rock: 20 }],
  ["dreamy", { shoegaze: 100, "dream pop": 90, dreamy: 80, indie: 20 }],
];
for (const [mood, tags] of cases) ok(of(tags).id === mood, `タグ ${Object.keys(tags).slice(0, 3).join("・")} → 「${MOOD_LABEL[mood]}」の雰囲気になる`);

ok(of({ pop: 100, rock: 80, "j-pop": 60 }) === NEUTRAL, "ムードを表すタグがなければ、標準のまま");
ok(pickAmbience(undefined) === NEUTRAL && pickAmbience({}) === NEUTRAL, "ムードの情報がなければ、標準のまま");
ok(of({}).id === "neutral", "タグが空でも、標準");

// 6つの雰囲気は、リングの1色目がすべて違う（見分けがつく）
const ring1 = new Set(cases.map(([, t]) => of(t).ring1));
ok(ring1.size === 6, "6つの雰囲気の色が、すべて違う");
ok(cases.every(([, t]) => of(t).ring1 !== NEUTRAL.ring1), "どの雰囲気も、標準とは違う色");

// テンポ
const fast = of(cases[1][1], 150), slow = of(cases[0][1], 70);
ok(fast.speed > 1.2 && slow.speed < 0.7, `速い曲は速く（${fast.speed.toFixed(2)}）、遅い曲はゆっくり（${slow.speed.toFixed(2)}）`);
ok(of(cases[1][1], 180).speed > of(cases[1][1], 100).speed, "同じムードなら、テンポが速いほど速い");
ok(of(cases[1][1], 400).speed <= 1.6 && of(cases[0][1], 10).speed >= 0.5, "動きの速さは、0.5〜1.6 に収まる");
ok(of(cases[2][1]).speed === 1.15, "テンポが分からないときは、ムードの基準の速さ");
ok(pickAmbience({}, 124).speed === 1 && pickAmbience({}, 180).speed > 1, "ムードがなくても、テンポは反映する");
ok(of(cases[0][1], 0).speed === 0.6, "テンポ 0（解析できなかった）は、分からないものとして扱う");

// 2つのムードが拮抗しているときは、リングの2色目に、2番目の色を使う
const both = of({ chillout: 100, ambient: 40, dreamy: 90, shoegaze: 50 });
ok(both.id === "chill" && both.ring2 === of(cases[5][1]).ring1, "ムードが2つ拮抗していれば、2色目は2番目のムードの色");
const single = of({ chillout: 100, ambient: 40, dreamy: 10 });
ok(single.id === "chill" && single.ring2 === of(cases[0][1]).ring2, "1つが圧倒的なら、そのムードの2色を使う");

// 色の混ぜ方
ok(mixHex(0x000000, 0xffffff, 0) === 0x000000 && mixHex(0x000000, 0xffffff, 1) === 0xffffff, "色を混ぜる: 両端");
ok(mixHex(0xff0000, 0x0000ff, 0.5) === 0x800080, "色を混ぜる: 真ん中（赤と青 → 紫）");
ok(mixHex(0x102030, 0x102030, 0.7) === 0x102030 && mixHex(0, 0xffffff, 5) === 0xffffff, "色を混ぜる: 同じ色、割合の範囲外");

// 照明の調整（明るさ・動きの速さ・色のずらし）の値の整え方
ok(JSON.stringify(normTune(undefined)) === JSON.stringify(DEFAULT_TUNE) && JSON.stringify(normTune("x")) === JSON.stringify(DEFAULT_TUNE), "調整: 保存がない・壊れた値は、もとの値");
const t1 = normTune({ bright: 5, speed: -1, hue: 400 });
ok(t1.bright === 2 && t1.speed === 0 && t1.hue === 40, "調整: 明るさ・速さは 0〜2 に収め、色のずらしは 0〜360 に回す");
ok(normTune({ hue: -30 }).hue === 330, "調整: 負の色のずらしは、一周回して正にする");
ok(normTune({ bright: NaN, speed: "1.5", hue: Infinity }).bright === 1 && normTune({ speed: "1.5" }).speed === 1, "調整: 数でない値は、もとの値");
ok(normTune({ bright: 0.5, speed: 1.5, hue: 90 }).bright === 0.5 && normTune({ bright: 0.5, speed: 1.5, hue: 90 }).speed === 1.5, "調整: 範囲内の値は、そのまま");
process.exit(fail ? 1 : 0);
