// 推薦ロジックの動作確認。APIキーなし・通信なしで動く。  実行: npm test
import fs from "node:fs";
import assert from "node:assert/strict";
import type { Mode, TrackFeature } from "../shared/types";
import { MODE_LABEL } from "../shared/types";
import { recommend, normTags, cosine, popularity, WEIGHTS } from "./recommend";

const raw = JSON.parse(fs.readFileSync(new URL("../data/sample-tracks.json", import.meta.url), "utf8"));
const tracks: TrackFeature[] = raw.map((s: any) => ({
  ...s, id: `${s.artist}::${s.title}`.toLowerCase(), source: ["sample"],
}));
const seed = tracks.find((t) => t.title === "Get Lucky")!;

// --- 部品 ---
assert.equal(cosine(normTags({ a: 1 }), normTags({ a: 5 })), 1);
assert.equal(cosine({ a: 1 }, { b: 1 }), 0);
assert.equal(popularity(undefined), undefined);
assert.ok(popularity(1e9)! >= 0.99 && popularity(1e4)! <= 0.01);
for (const w of Object.values(WEIGHTS)) assert.ok(Math.abs(w.reduce((a, b) => a + b, 0) - 1) < 1e-9, "重みの合計は1");

// --- 3つのモード ---
const tops: Record<string, string> = {};
for (const mode of ["similar", "mood", "discover"] as Mode[]) {
  const items = recommend(seed, tracks, mode, mode === "mood" ? "chill" : undefined, 8);
  assert.ok(items.length > 0, `${mode}: 候補がある`);
  assert.ok(items.every((r) => r.track.id !== seed.id), `${mode}: 自分自身は出ない`);
  for (let i = 1; i < items.length; i++) assert.ok(items[i - 1].score >= items[i].score, `${mode}: スコア順`);
  for (const r of items) {
    for (const v of Object.values(r.parts)) assert.ok(v >= 0 && v <= 1, `${mode}: 各項目は0〜1`);
    assert.ok(r.reasons.length > 0, `${mode}: 推薦理由がある`);
  }
  tops[mode] = items.slice(0, 3).map((r) => `${r.track.artist} - ${r.track.title} (${r.score.toFixed(2)})`).join("\n    ");
}

console.log(`シード曲: ${seed.artist} - ${seed.title}`);
for (const [m, t] of Object.entries(tops)) console.log(`\n  [${MODE_LABEL[m as Mode]}]\n    ${t}`);

const d = recommend(seed, tracks, "discover", undefined, 8);
console.log(`\n発見枠の数（新しい出会いモード）: ${d.filter((r) => r.discovery).length}/${d.length}`);
console.log("\nOK: すべてのテストを通過しました");
